import { painManagementReferralFlag, xrayFindingsFlag } from "@/lib/report-condition-flags";
import { renderDocumentTemplate } from "@/lib/document-templates";
import { encounterVisitFrequency } from "@/lib/report-frequency";
import { patientHasXray } from "@/lib/no-xray";
import { cleanNarrativeReportHtml, markEmptyTemplateTokens, normalizeMultilineText } from "@/lib/report-html-cleanup";
import { isNoMriPatient, patientHasMri } from "@/lib/no-mri";
import { dischargeDateForGuard, hasSpecialistName, isPostDischargeReportName, isPostDischargeVisit } from "@/lib/tits-post-discharge-guard";
import { noteTitsRule } from "@/lib/tits-rule-hits";
import { encounterSections, type EncounterChargeEntry, type EncounterNoteRecord, type EncounterSection } from "@/lib/encounter-notes";

type NarrativeOfficeContext = {
  officeName: string;
  address: string;
  phone: string;
  fax: string;
  email: string;
  doctorName: string;
};

type NarrativePatientContext = {
  firstName: string;
  lastName: string;
  fullName: string;
  dob: string;
  /** Optional: older callers don't pass these; they render blank. */
  sex?: string;
  maritalStatus?: string;
  dateOfLoss: string;
  /** Extra dates of injury on the same record, already formatted (mm/dd/yyyy, "A and B"). Blank when none. */
  additionalDatesOfInjury?: string;
  /** The main date of injury plus the extras. */
  allDatesOfInjury?: string;
  initialExam: string;
  phone: string;
  email: string;
  caseNumber: string;
  attorney: string;
  attorneyPhone: string;
  attorneyFax: string;
  attorneyEmail: string;
  attorneyAddress: string;
  caseStatus: string;
  lienStatus: string;
  priorCare: string;
  patientNotes: string;
  xrayFindings: string;
  mriCtFindings: string;
  specialistRecommendations: string;
  mrMrsMsLastName: string;
  mrMrsMsFullName: string;
  heShe: string;
  hisHer: string;
};

type NarrativeAdditionalContext = {
  dischargeDate: string;
  rbSentDate: string;
  redReqSignedDate: string;
  paidDate: string;
  billedAmount: string;
  paidAmount: string;
  reviewStatus: string;
};

type NarrativeDiagnosisEntry = {
  code: string;
  description: string;
};

type NarrativeImagingEntry = {
  modalityLabel: string;
  sentDate: string;
  center: string;
  regions: string[];
  lateralityByRegion?: Record<string, string>;
  flexExtRegions?: string[];
  scheduledDate?: string;
  doneDate: string;
  reportReceivedDate: string;
  reportReviewedDate: string;
  findings?: string;
  patientRefused?: boolean;
};

type NarrativeSpecialistEntry = {
  /** Set by the post-discharge guard: show only "Referred to X". */
  referredOnly?: boolean;
  specialist: string;
  sentDate: string;
  scheduledDate: string;
  completedDate?: string;
  reportReceivedDate: string;
  reportReviewedDate?: string;
  recommendations?: string;
  /** Findings added with "+ Findings" on the specialist referral card. */
  findings?: string;
};

export interface NarrativeReportBuildInput {
  /** Template name; Discharge reports get the post-discharge specialist guard. */
  reportName?: string;
  office: NarrativeOfficeContext;
  patient: NarrativePatientContext;
  additional: NarrativeAdditionalContext;
  encounters: EncounterNoteRecord[];
  diagnoses: NarrativeDiagnosisEntry[];
  xrayReferrals: NarrativeImagingEntry[];
  mriReferrals: NarrativeImagingEntry[];
  specialistReferrals: NarrativeSpecialistEntry[];
  /** Per-category patient-refused override flags. When the user has
   *  marked the patient as refusing imaging (no entries on file) the
   *  narrative summary swaps the bare "-" placeholder for an
   *  explanatory sentence so the report doesn't read like data is
   *  missing. */
  followUpOverrides?: {
    xrayPatientRefused?: boolean;
    mriPatientRefused?: boolean;
    specialistPatientRefused?: boolean;
    /** "Completed Prior Care" checked on the X-Ray / MRI panel. When set
     *  AND the category has no study on file, the narrative prints
     *  "Completed Prior Care" so the Radiological Exam / MRI section stays
     *  in the report instead of disappearing as if nothing happened. */
    xrayCompletedPriorCare?: boolean;
    /** "No X-Ray" checkbox on the X-Ray panel. */
    xrayNotNeeded?: boolean;
    mriCompletedPriorCare?: boolean;
    /** "No MRI" checked on the MRI / CT panel (mriCt.notNeeded). */
    mriNotNeeded?: boolean;
  };
  /** Raw legacy MRI / CT findings field (matrix.mriCtFindings), before
   *  facility-name cleanup, so an imported "No MRI" status is still seen. */
  legacyMriFindings?: string;
  /** Contact directory, to tell which referred specialist is Pain Management. */
  contacts?: ReadonlyArray<{ name: string; category: string; subCategory?: string }>;
  promptValues?: Record<string, string>;
  /** Set when the report covers one treatment period (MM/DD/YYYY; end may
   *  be "" while the period is open). Adds PERIOD_START_DATE /
   *  PERIOD_END_DATE. Absent for "All visits", which leaves the output
   *  exactly as before. The caller has already limited `encounters`. */
  period?: { startDate: string; endDate: string };
}

/**
 * Sanitise SOAP / macro HTML for embedding into a narrative report template.
 *
 * The template body itself is HTML (from the rich-text editor), so we
 * must NOT flatten SOAP values to plain text — that would destroy bold,
 * underline, and paragraph structure the user set up. Instead we only
 * strip the interactive macro-prompt wrapper spans (keeping their inner
 * answer text) and normalise edge empty paragraphs.
 */
function sanitizeSoapHtml(html: string): string {
  if (!html) return "";
  // Strip macro-prompt span wrappers but keep the visible answer text inside
  let text = html.replace(
    /<span\s+class="macro-prompt"[^>]*>([\s\S]*?)<\/span>/gi,
    "$1",
  );
  // Strip leading / trailing empty paragraphs
  text = text
    .replace(/^(?:<p>\s*(?:&nbsp;|<br\s*\/?\s*>)?\s*<\/p>\s*)+/gi, "")
    .replace(/(?:<p>\s*(?:&nbsp;|<br\s*\/?\s*>)?\s*<\/p>\s*)+$/gi, "");
  return text.trim();
}

function parseUsDate(value: string) {
  const match = value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) {
    return null;
  }
  const month = Number(match[1]);
  const day = Number(match[2]);
  const year = Number(match[3]);
  if (!month || !day || !year) {
    return null;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    Number.isNaN(date.getTime()) ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day ||
    date.getUTCFullYear() !== year
  ) {
    return null;
  }
  return date;
}

function toSortStamp(dateText: string) {
  const parsed = parseUsDate(dateText);
  if (!parsed) {
    return 0;
  }
  return parsed.getTime();
}

function formatCurrency(value: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function toTwoDigit(value: number) {
  return `${value}`.padStart(2, "0");
}

function getTodayUsDate() {
  const now = new Date();
  return `${toTwoDigit(now.getMonth() + 1)}/${toTwoDigit(now.getDate())}/${now.getFullYear()}`;
}

function formatSoapRollup(encounters: EncounterNoteRecord[], section: EncounterSection) {
  const rows = encounters
    .map((entry) => ({
      date: entry.encounterDate,
      appointmentType: entry.appointmentType,
      value: sanitizeSoapHtml(entry.soap[section]),
    }))
    .filter((entry) => entry.value);

  // Blank (not "-") so a section built around this field disappears
  // from the report when there's nothing to show.
  if (!rows.length) {
    return "";
  }

  return rows
    .map((entry) => `<b>${toUsDate(entry.date)} (${entry.appointmentType})</b><br>${entry.value}`)
    .join("<br><br>");
}

function formatMacroRollup(encounters: EncounterNoteRecord[], section: EncounterSection) {
  const rows = encounters.flatMap((entry) =>
    entry.macroRuns
      .filter((run) => run.section === section)
      .map((run) => ({
        date: entry.encounterDate,
        macroName: run.macroName,
        value: sanitizeSoapHtml(run.generatedText),
      })),
  );

  const nonEmpty = rows.filter((entry) => entry.value);
  if (!nonEmpty.length) {
    return "";
  }

  return nonEmpty.map((entry) => `<b>${entry.date} • ${entry.macroName}</b><br>${entry.value}`).join("<br><br>");
}

function formatChargeLine(encounterDate: string, charge: EncounterChargeEntry, index: number) {
  const unitPrice = Number.isFinite(charge.unitPrice) ? charge.unitPrice : 0;
  const units = Number.isFinite(charge.units) ? charge.units : 1;
  const total = unitPrice * units;
  return `${index}. ${toUsDate(encounterDate)} | ${charge.procedureCode} | ${charge.name} | ${formatCurrency(unitPrice)} x ${units} = ${formatCurrency(total)}`;
}

function formatDiagnosisList(entries: NarrativeDiagnosisEntry[]) {
  if (!entries.length) {
    return "";
  }
  return entries
    .map((entry, index) => `${index + 1}. ${entry.code} - ${entry.description}`)
    .join("\n");
}

function formatImagingRegions(entry: NarrativeImagingEntry) {
  if (!entry.regions.length) {
    return "-";
  }
  const flexExt = new Set(entry.flexExtRegions ?? []);
  return entry.regions
    .map((region) => {
      const laterality = entry.lateralityByRegion?.[region] ?? "";
      const lateralityLabel = laterality ? ` (${laterality})` : "";
      const flexExtLabel = flexExt.has(region) ? " Flex/Ext" : "";
      return `${region}${lateralityLabel}${flexExtLabel}`;
    })
    .join(", ");
}

/** Case-page label for the X-Ray / MRI "Completed Prior Care" checkbox. */
export const COMPLETED_PRIOR_CARE_TEXT = "Completed Prior Care";

type ImagingRefusalKind = "xray" | "mri";

function imagingRefusalText(kind: ImagingRefusalKind): string {
  return kind === "xray"
    ? "Patient refused radiological imaging due to radiation concerns."
    : "Patient refused MRI's and wanted to continue with conservative chiropractic care.";
}

function formatImagingSummary(
  entries: NarrativeImagingEntry[],
  fallbackLabel: string,
  options: {
    patientRefused?: boolean;
    refusalKind?: ImagingRefusalKind;
    completedPriorCare?: boolean;
  } = {},
) {
  if (!entries.length) {
    // When the user has explicitly marked the patient as refusing this
    // imaging category, replace the bare "-" with the office's stock
    // refusal sentence so the report reads like a deliberate clinical
    // decision rather than missing data.
    if (options.patientRefused && options.refusalKind) {
      return imagingRefusalText(options.refusalKind);
    }
    // "Completed Prior Care" checked with no prior study findings on file:
    // print the case-page status so the section stays in the report.
    if (options.completedPriorCare) {
      return COMPLETED_PRIOR_CARE_TEXT;
    }
    // Blank (not "-") so the report's imaging section disappears when
    // there's no study on file.
    return "";
  }
  let anyFindings = false;
  const blocks = entries.map((entry, index) => {
    const modality = entry.modalityLabel || fallbackLabel;
    const line = `${index + 1}. ${modality} | Completed: ${toUsDate(entry.doneDate || "-")} | Center: ${entry.center || "-"} | Regions: ${formatImagingRegions(entry)}`;
    // Findings are pasted from the radiology report, so they arrive
    // with stray indentation, trailing spaces and stacked blank lines.
    // Trim each line and keep at most one blank line; the words stay
    // as typed.
    const findings = normalizeMultilineText(entry.findings);
    if (!findings) return line;
    anyFindings = true;
    // "Findings:" sits on its own line, flush left like the region
    // labels under it ("Cervical:", "Lumbar:"), so the first region
    // isn't jammed onto the label ("Findings: Cervical:") and the block
    // doesn't start with a lone indented line.
    return `${line}\nFindings:\n${findings}`;
  });
  // With findings, a blank line between studies keeps each one readable.
  return blocks.join(anyFindings ? "\n\n" : "\n");
}

const escapeRecHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

interface RecGroup {
  heading: string;
  items: string[];
}

/**
 * Split a specialist's recommendations text into the G.O.A.T. card's shape: a plain
 * heading line ("Cervical", "Lumbar", "Alternatives") followed by its items. Bullets
 * ("- ", "•", "1.") are stripped. A heading is an un-bulleted, short line with no closing
 * period that has items after it, or a line ending in ":" with nothing after the colon.
 * Text with no headings comes back as one heading-less group.
 */
export function parseRecommendationGroups(
  text: string,
  /**
   * strictHeadings (the Recommendations read view only): a line is a heading only when the
   * very next line is an item line, a "- " / "•" bullet (a blank line in between means it
   * isn't). Short un-bulleted lines like "In 4 weeks" are never bold. Default (reports): unchanged.
   */
  opts: { strictHeadings?: boolean } = {},
): RecGroup[] {
  const raw = text
    .split(opts.strictHeadings ? /\r?\n/ : /\r?\n+/)
    .map((line) => line.trim())
    .filter((line) => opts.strictHeadings || Boolean(line))
    .map((line) => {
      const stripped = line.replace(/^([•\-–*]+|\d+[.)]|[a-z][.)])\s+/i, "").trim();
      return { text: stripped, bulleted: stripped !== line };
    })
    .filter((line) => opts.strictHeadings ? !(line.text.length === 0 && line.bulleted) : line.text.length > 0);
  const groups: RecGroup[] = [];
  raw.forEach((line, i) => {
    if (!line.text) return; // blank line (strict mode only): separates sections, not shown
    const next = raw[i + 1];
    const hasNext = opts.strictHeadings
      ? Boolean(next && next.text && next.bulleted)
      : i < raw.length - 1 && !isHeadingLine(raw[i + 1]);
    if (isHeadingLine(line) && hasNext) {
      groups.push({ heading: line.text.replace(/:\s*$/, ""), items: [] });
      return;
    }
    if (!groups.length) groups.push({ heading: "", items: [] });
    groups[groups.length - 1].items.push(line.text);
  });
  return groups;
}

function isHeadingLine(line: { text: string; bulleted: boolean }) {
  if (line.bulleted) return false;
  const text = line.text.replace(/:\s*$/, "");
  const words = text.split(/\s+/).length;
  if (!text || words > 5 || /[.!?;,]$/.test(text) || /:\s/.test(text)) return false;
  return true;
}

const REC_INDENT = "1.5em";
const REC_ALT_INDENT = "3em";

/**
 * "Specialists" section, laid out like the G.O.A.T. card: the specialist, "Recommendations:",
 * then each region as a bold heading with its recommendation on the line below, and under
 * Alternatives one alternative per line. Returned as HTML (the text is escaped here) so the
 * heading can be bold and wrapped lines stay aligned under their own indent.
 */
export function formatSpecialistSummary(entries: NarrativeSpecialistEntry[]) {
  if (!entries.length) {
    return "";
  }
  // Plain <p> lines with an inline padding-left: the one markup that screen, print / Save as PDF and
  // pasted-into-Word all keep. data-rec-block marks every line so the report cleanup leaves the bold
  // headings tight and the print layout pass (applyLabelValueHangingIndent) never turns
  // "Alternative to ...: text" into a label column. No flex, no negative text-indent.
  const block = (indent: string, html: string) =>
    `<p data-rec-block="1" style="margin:0;padding-left:${indent};text-indent:0">${html}</p>`;
  return entries
    .map((entry, index) => {
      // Sent / Completed dates were dropped per the office's preferred
      // narrative format — the specialist's name and their actual
      // recommendations are what carries weight in the report.
      if (entry.referredOnly) return block("0", `${index + 1}. Referred to ${escapeRecHtml(entry.specialist || "-")}`);
      const header = block("0", `${index + 1}. ${escapeRecHtml(entry.specialist || "-")}`);
      const groups = parseRecommendationGroups(entry.recommendations ?? "");
      if (groups.length === 0) return header;
      const parts: string[] = [header, block(REC_INDENT, "Recommendations:")];
      for (const group of groups) {
        const isAlternatives = /^alternatives?$/i.test(group.heading);
        if (group.heading) parts.push(block(REC_INDENT, `<b>${escapeRecHtml(group.heading)}</b>`));
        for (const item of group.items) {
          parts.push(block(isAlternatives ? REC_ALT_INDENT : REC_INDENT, escapeRecHtml(item)));
        }
      }
      const findings = normalizeMultilineText(entry.findings);
      if (findings) {
        const findingParts: string[] = groups.length === 0 ? [header] : [...parts];
        findingParts.push(block(REC_INDENT, "Findings:"));
        for (const line of findings.split("\n")) {
          if (line.trim()) findingParts.push(block(REC_INDENT, escapeRecHtml(line)));
        }
        return findingParts.join("");
      }
      return parts.join("");
    })
    .join("");
}

export function appointmentTypeToTokenPrefix(typeName: string) {
  return typeName
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function formatAmount(value: string) {
  const numeric = Number.parseFloat(value);
  if (!Number.isFinite(numeric)) {
    return "";
  }
  return numeric.toFixed(2);
}

// ---------------------------------------------------------------------------
// Decompression Treatment Summary builder
// ---------------------------------------------------------------------------

interface DecompressionGroup {
  typeName: string;          // e.g. "cervical spinal decompression"
  count: number;
  segments: string[];        // deduplicated, ordered
  weights: number[];         // chronological (first encounter → last)
}

function toSentenceCase(text: string) {
  const lower = text.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

/**
 * Extracts unique segment values from all macro runs in a single encounter.
 * Handles both single-string and string-array answer values for the
 * `targeted_segment` key (case-insensitive key match).
 */
function extractSegments(encounter: EncounterNoteRecord): string[] {
  const segments: string[] = [];
  for (const run of encounter.macroRuns) {
    for (const [key, value] of Object.entries(run.answers)) {
      if (key.toLowerCase().replace(/[\s_-]+/g, "") !== "targetedsegment") continue;
      if (typeof value === "string" && value.trim()) {
        segments.push(value.trim());
      } else if (Array.isArray(value)) {
        for (const v of value) {
          if (typeof v === "string" && v.trim()) segments.push(v.trim());
        }
      }
    }
  }
  return segments;
}

/**
 * Extracts the decompression/traction weight from an encounter's macro runs.
 * Only looks at macro runs whose name contains "decompression" or "traction"
 * to avoid picking up the patient's body weight from general exam macros.
 * Returns the numeric weight or null if not found.
 */
function extractWeight(encounter: EncounterNoteRecord): number | null {
  // First pass: only look at decompression/traction-related macros
  for (const run of encounter.macroRuns) {
    const macroNameNorm = run.macroName.toLowerCase();
    if (!/decompression|traction/i.test(macroNameNorm)) continue;
    for (const [key, value] of Object.entries(run.answers)) {
      if (key.toLowerCase().replace(/[\s_-]+/g, "") !== "weight") continue;
      const str = typeof value === "string" ? value : Array.isArray(value) ? value[0] : null;
      if (!str) continue;
      const num = parseFloat(str);
      if (Number.isFinite(num) && num > 0) return num;
    }
  }
  // Second pass: look for keys that explicitly mention decompression/traction weight
  for (const run of encounter.macroRuns) {
    for (const [key, value] of Object.entries(run.answers)) {
      const normKey = key.toLowerCase().replace(/[\s_-]+/g, "");
      if (
        normKey === "decompressionweight" ||
        normKey === "tractionweight" ||
        normKey === "treatmentweight" ||
        normKey === "pullingweight"
      ) {
        const str = typeof value === "string" ? value : Array.isArray(value) ? value[0] : null;
        if (!str) continue;
        const num = parseFloat(str);
        if (Number.isFinite(num) && num > 0) return num;
      }
    }
  }
  return null;
}

function toTitleCase(value: string): string {
  return value
    .split(/(\s+|-|')/)
    .map((part) => {
      if (!part || /^(\s+|-|')$/.test(part)) return part;
      return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
    })
    .join("");
}

function buildDecompressionSummary(
  encountersAsc: EncounterNoteRecord[],
  patientFullName: string,
  mrMrsMsLastName: string,
): string {
  // Only closed encounters with "decompression" in appointment type
  const decomp = encountersAsc.filter(
    (e) => e.signed && /decompression/i.test(e.appointmentType),
  );

  // Blank (not "-"): the report's "Spinal Decompression" section is
  // removed when the patient had no decompression visits.
  if (!decomp.length) return "";

  // Group by appointment type (case-insensitive normalized key)
  const groupMap = new Map<string, EncounterNoteRecord[]>();
  for (const enc of decomp) {
    const key = enc.appointmentType.trim().toLowerCase();
    const list = groupMap.get(key) ?? [];
    list.push(enc);
    groupMap.set(key, list);
  }

  const groups: DecompressionGroup[] = [];
  for (const [, encounters] of groupMap) {
    // Use the first encounter's appointmentType for display (preserves original casing)
    const typeName = encounters[0].appointmentType;

    // Deduplicate segments across all encounters in this group
    const allSegments: string[] = [];
    for (const enc of encounters) {
      allSegments.push(...extractSegments(enc));
    }
    const uniqueSegments = [...new Set(allSegments)];

    // Collect weights chronologically (encounters are already sorted asc)
    const weights: number[] = [];
    for (const enc of encounters) {
      const w = extractWeight(enc);
      if (w !== null) weights.push(w);
    }

    groups.push({
      typeName,
      count: encounters.length,
      segments: uniqueSegments,
      weights,
    });
  }

  // Use the proper honorific + Title-Cased last name ("Mr. Smith") rather
  // than the raw stored fullName, which is often "SMITH, JOHN" all-caps
  // and reads strangely in a narrative paragraph. Fall back to the full
  // name only when no honorific was supplied.
  const subject = mrMrsMsLastName.trim()
    ? toTitleCase(mrMrsMsLastName.trim())
    : toTitleCase(patientFullName.trim());

  // Suppress an obvious lint warning if patientFullName is unused after
  // this refactor (kept as the safety-net fallback above).
  void patientFullName;

  const sentences: string[] = [];
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    const prefix = i === 0
      ? `${subject} completed`
      : `${subject} also completed`;

    const typeLabel = toSentenceCase(g.typeName);

    // Segments clause
    const segmentClause = g.segments.length
      ? `, targeting the ${g.segments.join(", ")} segment${g.segments.length > 1 ? "s" : ""}`
      : "";

    // Weight clause
    let weightClause = "";
    if (g.weights.length > 0) {
      const firstWeight = g.weights[0];
      const lastWeight = g.weights[g.weights.length - 1];
      if (firstWeight === lastWeight || g.weights.length === 1) {
        weightClause = ` at ${firstWeight} pounds`;
      } else {
        weightClause = `. Treatment began with ${firstWeight} pounds and ended with ${lastWeight} pounds`;
      }
    }

    const sentence = `${prefix} ${g.count} treatment${g.count !== 1 ? "s" : ""} of ${typeLabel}${segmentClause}${weightClause}.`;
    sentences.push(sentence);
  }

  return sentences.join(" ");
}

/** Convert ISO YYYY-MM-DD to US MM/DD/YYYY; pass through if already US format or empty. */
function toUsDate(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [y, m, d] = trimmed.split("-");
    return `${m}/${d}/${y}`;
  }
  return trimmed;
}

/**
 * RPT-05: on a Discharge report, a specialist visit dated after Discharge is
 * reduced to "Referred to X" everywhere specialist text can come from.
 */
function guardPostDischargeSpecialists(input: NarrativeReportBuildInput): NarrativeReportBuildInput {
  if (!isPostDischargeReportName(input.reportName)) return input;
  const discharge = dischargeDateForGuard(input.additional.dischargeDate, input.encounters);
  if (!input.specialistReferrals.some((entry) => isPostDischargeVisit(entry, discharge))) return input;
  noteTitsRule("RPT-05");
  const specialistReferrals = input.specialistReferrals
    .filter((entry) => !isPostDischargeVisit(entry, discharge) || hasSpecialistName(entry.specialist))
    .map((entry) =>
    isPostDischargeVisit(entry, discharge)
      ? { ...entry, completedDate: "", scheduledDate: "", reportReceivedDate: "", reportReviewedDate: "", recommendations: "", findings: "", referredOnly: true }
      : entry,
  );
  const specialistRecommendations = specialistReferrals
    .map((entry) =>
      "referredOnly" in entry && entry.referredOnly
        ? `Referred to ${entry.specialist}`
        : entry.recommendations?.trim()
          ? `${entry.specialist}: ${entry.recommendations.trim()}`
          : "",
    )
    .filter(Boolean)
    .join("\n\n");
  return { ...input, specialistReferrals, patient: { ...input.patient, specialistRecommendations } };
}

export function buildNarrativeReportContext(rawInput: NarrativeReportBuildInput) {
  const input = guardPostDischargeSpecialists(rawInput);
  const encountersAsc = [...input.encounters].sort(
    (left, right) => toSortStamp(left.encounterDate) - toSortStamp(right.encounterDate),
  );
  const firstEncounter = encountersAsc[0] ?? null;
  const latestEncounter = encountersAsc.at(-1) ?? null;

  const allCharges = encountersAsc.flatMap((entry) =>
    entry.charges.map((charge) => ({ encounterDate: entry.encounterDate, charge })),
  );

  const chargeLedger = allCharges.length
    ? allCharges.map((entry, index) => formatChargeLine(entry.encounterDate, entry.charge, index + 1)).join("\n")
    : "";

  const totalChargeAmount = allCharges.reduce((total, entry) => {
    const unitPrice = Number.isFinite(entry.charge.unitPrice) ? entry.charge.unitPrice : 0;
    const units = Number.isFinite(entry.charge.units) ? entry.charge.units : 1;
    return total + unitPrice * units;
  }, 0);

  const billedAmountValue = Number.parseFloat(input.additional.billedAmount);
  const paidAmountValue = Number.parseFloat(input.additional.paidAmount);
  const percentagePaid =
    Number.isFinite(billedAmountValue) &&
    billedAmountValue > 0 &&
    Number.isFinite(paidAmountValue) &&
    paidAmountValue >= 0
      ? `${((paidAmountValue / billedAmountValue) * 100).toFixed(1)}%`
      : "-";

  const encounterTimeline = encountersAsc.length
    ? encountersAsc
        .map(
          (entry, index) =>
            `${index + 1}. ${toUsDate(entry.encounterDate)} | ${entry.appointmentType} | ${entry.provider} | ${
              entry.signed ? "Closed" : "Open"
            }`,
        )
        .join("\n")
    : "";

  // Tokens whose values are sanitised HTML and must NOT be escaped by
  // renderDocumentTemplate — they keep <b>, <u>, <p> etc. intact.
  const rawHtmlTokens = new Set<string>(["SPECIALIST_SUMMARY"]);

  const context: Record<string, string> = {
    TODAY_DATE: getTodayUsDate(),
    OFFICE_NAME: input.office.officeName,
    OFFICE_ADDRESS: input.office.address,
    OFFICE_PHONE: input.office.phone,
    OFFICE_FAX: input.office.fax,
    OFFICE_EMAIL: input.office.email,
    DOCTOR_NAME: input.office.doctorName,

    PATIENT_FULL_NAME: input.patient.fullName,
    PATIENT_FIRST_NAME: input.patient.firstName,
    PATIENT_LAST_NAME: input.patient.lastName,
    PATIENT_DOB: toUsDate(input.patient.dob),
    PATIENT_SEX: input.patient.sex ?? "",
    MARITAL_STATUS: input.patient.maritalStatus ?? "",
    PATIENT_PHONE: input.patient.phone,
    PATIENT_EMAIL: input.patient.email,
    DATE_OF_INJURY: toUsDate(input.patient.dateOfLoss),
    ADDITIONAL_DATES_OF_INJURY: input.patient.additionalDatesOfInjury ?? "",
    ALL_DATES_OF_INJURY: input.patient.allDatesOfInjury ?? toUsDate(input.patient.dateOfLoss),
    INITIAL_EXAM: toUsDate(input.patient.initialExam),
    CASE_NUMBER: input.patient.caseNumber,
    ATTORNEY_NAME: input.patient.attorney,
    ATTORNEY_PHONE: input.patient.attorneyPhone,
    ATTORNEY_FAX: input.patient.attorneyFax,
    ATTORNEY_EMAIL: input.patient.attorneyEmail,
    ATTORNEY_ADDRESS: input.patient.attorneyAddress,
    CASE_STATUS: input.patient.caseStatus,
    LIEN_STATUS: input.patient.lienStatus,
    PRIOR_CARE: input.patient.priorCare,
    PATIENT_NOTES: input.patient.patientNotes,
    XRAY_FINDINGS: input.patient.xrayFindings,
    MRI_CT_FINDINGS: input.patient.mriCtFindings,
    SPECIALIST_RECOMMENDATIONS: input.patient.specialistRecommendations,
    MR_MRS_MS_LAST_NAME: input.patient.mrMrsMsLastName,
    MR_MRS_MS_FULL_NAME: input.patient.mrMrsMsFullName,
    HE_SHE: input.patient.heShe,
    HIS_HER: input.patient.hisHer,

    DISCHARGE_DATE: toUsDate(input.additional.dischargeDate),
    RB_SENT_DATE: toUsDate(input.additional.rbSentDate),
    REDREQ_SIGNED_DATE: toUsDate(input.additional.redReqSignedDate),
    PAID_DATE: toUsDate(input.additional.paidDate),
    BILLED_AMOUNT: formatAmount(input.additional.billedAmount),
    PAID_AMOUNT: formatAmount(input.additional.paidAmount),
    REVIEW_STATUS: input.additional.reviewStatus,
    PERCENTAGE_PAID: percentagePaid,

    ENCOUNTER_COUNT: `${encountersAsc.length}`,
    FIRST_ENCOUNTER_DATE: toUsDate(firstEncounter?.encounterDate ?? "-"),
    LATEST_ENCOUNTER_DATE: toUsDate(latestEncounter?.encounterDate ?? "-"),

    FIRST_SUBJECTIVE: sanitizeSoapHtml(firstEncounter?.soap.subjective ?? "") || "",
    FIRST_OBJECTIVE: sanitizeSoapHtml(firstEncounter?.soap.objective ?? "") || "",
    FIRST_ASSESSMENT: sanitizeSoapHtml(firstEncounter?.soap.assessment ?? "") || "",
    FIRST_PLAN: sanitizeSoapHtml(firstEncounter?.soap.plan ?? "") || "",

    LATEST_SUBJECTIVE: sanitizeSoapHtml(latestEncounter?.soap.subjective ?? "") || "",
    LATEST_OBJECTIVE: sanitizeSoapHtml(latestEncounter?.soap.objective ?? "") || "",
    LATEST_ASSESSMENT: sanitizeSoapHtml(latestEncounter?.soap.assessment ?? "") || "",
    LATEST_PLAN: sanitizeSoapHtml(latestEncounter?.soap.plan ?? "") || "",

    ALL_SUBJECTIVE: formatSoapRollup(encountersAsc, "subjective"),
    ALL_OBJECTIVE: formatSoapRollup(encountersAsc, "objective"),
    ALL_ASSESSMENT: formatSoapRollup(encountersAsc, "assessment"),
    ALL_PLAN: formatSoapRollup(encountersAsc, "plan"),

    MACRO_SUBJECTIVE: formatMacroRollup(encountersAsc, "subjective"),
    MACRO_OBJECTIVE: formatMacroRollup(encountersAsc, "objective"),
    MACRO_ASSESSMENT: formatMacroRollup(encountersAsc, "assessment"),
    MACRO_PLAN: formatMacroRollup(encountersAsc, "plan"),

    ENCOUNTER_TIMELINE: encounterTimeline,
    DIAGNOSIS_LIST: formatDiagnosisList(input.diagnoses),
    DIAGNOSIS_CODES: input.diagnoses.map((entry) => entry.code).join(", "),
    CHARGE_LEDGER: chargeLedger,
    TOTAL_CHARGE_AMOUNT: formatCurrency(totalChargeAmount),

    XRAY_SUMMARY: formatImagingSummary(input.xrayReferrals, "X-Ray", {
      patientRefused: input.followUpOverrides?.xrayPatientRefused,
      completedPriorCare: input.followUpOverrides?.xrayCompletedPriorCare,
      refusalKind: "xray",
    }),
    XRAY_SENT_DATE: toUsDate(input.xrayReferrals[0]?.sentDate || "-"),
    XRAY_COMPLETED_DATE: toUsDate(input.xrayReferrals[0]?.doneDate || "-"),
    XRAY_REVIEWED_DATE: toUsDate(input.xrayReferrals[0]?.reportReviewedDate || "-"),
    MRI_CT_SUMMARY: formatImagingSummary(input.mriReferrals, "MRI/CT", {
      patientRefused: input.followUpOverrides?.mriPatientRefused,
      completedPriorCare: input.followUpOverrides?.mriCompletedPriorCare,
      refusalKind: "mri",
    }),
    MRI_SENT_DATE: toUsDate(input.mriReferrals[0]?.sentDate || "-"),
    MRI_SCHEDULED_DATE: toUsDate(input.mriReferrals[0]?.scheduledDate || "-"),
    MRI_COMPLETED_DATE: toUsDate(input.mriReferrals[0]?.doneDate || "-"),
    MRI_REVIEWED_DATE: toUsDate(input.mriReferrals[0]?.reportReviewedDate || "-"),
    IMAGING_SUMMARY: (() => {
      const xray = formatImagingSummary(input.xrayReferrals, "X-Ray", {
        patientRefused: input.followUpOverrides?.xrayPatientRefused,
        completedPriorCare: input.followUpOverrides?.xrayCompletedPriorCare,
        refusalKind: "xray",
      });
      const mri = formatImagingSummary(input.mriReferrals, "MRI/CT", {
        patientRefused: input.followUpOverrides?.mriPatientRefused,
        completedPriorCare: input.followUpOverrides?.mriCompletedPriorCare,
        refusalKind: "mri",
      });
      // Nothing on file at all → blank, so an "Imaging" section goes away.
      // One side missing still reads "-" under its own label.
      if (!xray && !mri) return "";
      return ["X-Ray:", xray || "-", "", "MRI/CT:", mri || "-"].join("\n");
    })(),
    SPECIALIST_SUMMARY: formatSpecialistSummary(input.specialistReferrals),
    SPECIALIST_NAME: (() => {
      const names = input.specialistReferrals
        .map((s) => s.specialist.trim())
        .filter(Boolean);
      if (!names.length) return "-";
      // Deduplicate (same specialist referred for multiple issues)
      const unique = [...new Set(names)];
      if (unique.length === 1) return unique[0];
      if (unique.length === 2) return `${unique[0]} and ${unique[1]}`;
      return `${unique.slice(0, -1).join(", ")}, and ${unique[unique.length - 1]}`;
    })(),
  };

  // ── Numbered specialist tokens (SPECIALIST_1_NAME … SPECIALIST_10_RECOMMENDATIONS) ──
  for (let i = 0; i < 10; i++) {
    const n = i + 1;
    const sp = input.specialistReferrals[i] ?? null;
    context[`SPECIALIST_${n}_NAME`] = sp?.specialist || "-";
    context[`SPECIALIST_${n}_SENT`] = toUsDate(sp?.sentDate || "-");
    context[`SPECIALIST_${n}_COMPLETED`] = toUsDate(sp?.completedDate || "-");
    context[`SPECIALIST_${n}_RECOMMENDATIONS`] = sp?.recommendations?.trim() || "";
  }

  // ── Numbered encounter tokens (ENCOUNTER_1_SUBJECTIVE … ENCOUNTER_20_PLAN) ──
  for (let i = 0; i < 20; i++) {
    const n = i + 1;
    const enc = encountersAsc[i] ?? null;
    context[`ENCOUNTER_${n}_SUBJECTIVE`] = sanitizeSoapHtml(enc?.soap.subjective ?? "") || "";
    context[`ENCOUNTER_${n}_OBJECTIVE`] = sanitizeSoapHtml(enc?.soap.objective ?? "") || "";
    context[`ENCOUNTER_${n}_ASSESSMENT`] = sanitizeSoapHtml(enc?.soap.assessment ?? "") || "";
    context[`ENCOUNTER_${n}_PLAN`] = sanitizeSoapHtml(enc?.soap.plan ?? "") || "";
    context[`ENCOUNTER_${n}_DATE`] = toUsDate(enc?.encounterDate ?? "-");
    context[`ENCOUNTER_${n}_TYPE`] = enc?.appointmentType ?? "-";
    context[`ENCOUNTER_${n}_FREQUENCY`] = enc ? encounterVisitFrequency(enc) : "";
  }

  // ── Appointment-type encounter tokens (e.g. PERSONAL_INJURY_RE_EXAM_1_SUBJECTIVE) ──
  const encountersByType = new Map<string, typeof encountersAsc>();
  for (const enc of encountersAsc) {
    const key = appointmentTypeToTokenPrefix(enc.appointmentType);
    if (!key) continue;
    const group = encountersByType.get(key) ?? [];
    group.push(enc);
    encountersByType.set(key, group);
  }
  // Re-exam date -> its Plan frequency ("" when two same-day re-exams disagree).
  const reexamFrequencies: Record<string, string> = {};
  for (const [typeKey, group] of encountersByType) {
    for (let i = 0; i < Math.min(group.length, 20); i++) {
      const n = i + 1;
      const enc = group[i];
      context[`${typeKey}_${n}_SUBJECTIVE`] = sanitizeSoapHtml(enc.soap.subjective) || "";
      context[`${typeKey}_${n}_OBJECTIVE`] = sanitizeSoapHtml(enc.soap.objective) || "";
      context[`${typeKey}_${n}_ASSESSMENT`] = sanitizeSoapHtml(enc.soap.assessment) || "";
      context[`${typeKey}_${n}_PLAN`] = sanitizeSoapHtml(enc.soap.plan) || "";
      context[`${typeKey}_${n}_DATE`] = toUsDate(enc.encounterDate);
      context[`${typeKey}_${n}_TYPE`] = enc.appointmentType;
      const frequency = encounterVisitFrequency(enc);
      context[`${typeKey}_${n}_FREQUENCY`] = frequency;
      if (/(^|_)RE_?(EXAM|EVAL)/.test(typeKey)) {
        const date = toUsDate(enc.encounterDate);
        reexamFrequencies[date] = date in reexamFrequencies && reexamFrequencies[date] !== frequency ? "" : frequency;
      }
    }
  }

  // ── Treatment period (only when the report covers one period) ──
  if (input.period) {
    context.PERIOD_START_DATE = toUsDate(input.period.startDate);
    context.PERIOD_END_DATE = toUsDate(input.period.endDate);
  }

  // ── Decompression Treatment Summary ──
  context.DECOMPRESSION_SUMMARY = buildDecompressionSummary(
    encountersAsc,
    input.patient.fullName,
    input.patient.mrMrsMsLastName,
  );

  encounterSections.forEach((section) => {
    context[`FIRST_${section.toUpperCase()}`] =
      sanitizeSoapHtml(firstEncounter?.soap[section] ?? "") || context[`FIRST_${section.toUpperCase()}`] || "";
    context[`LATEST_${section.toUpperCase()}`] =
      sanitizeSoapHtml(latestEncounter?.soap[section] ?? "") || context[`LATEST_${section.toUpperCase()}`] || "";
    context[`ALL_${section.toUpperCase()}`] =
      context[`ALL_${section.toUpperCase()}`] || formatSoapRollup(encountersAsc, section);
    context[`MACRO_${section.toUpperCase()}`] =
      context[`MACRO_${section.toUpperCase()}`] || formatMacroRollup(encountersAsc, section);
  });

  if (input.promptValues) {
    Object.entries(input.promptValues).forEach(([token, value]) => {
      if (!token.trim()) {
        return;
      }
      context[token.trim().toUpperCase()] = value;
    });
  }

  // ── Mark all SOAP-derived tokens as raw HTML ──
  // These contain sanitised HTML from the rich-text editor and must keep
  // their <b>, <u>, <p> formatting when embedded into the (also-HTML)
  // report template body.
  const soapSuffixes = ["SUBJECTIVE", "OBJECTIVE", "ASSESSMENT", "PLAN"];
  for (const s of soapSuffixes) {
    rawHtmlTokens.add(`FIRST_${s}`);
    rawHtmlTokens.add(`LATEST_${s}`);
    rawHtmlTokens.add(`ALL_${s}`);
    rawHtmlTokens.add(`MACRO_${s}`);
    for (let n = 1; n <= 20; n++) {
      rawHtmlTokens.add(`ENCOUNTER_${n}_${s}`);
    }
  }
  for (const [typeKey] of encountersByType) {
    for (let n = 1; n <= 20; n++) {
      for (const s of soapSuffixes) {
        rawHtmlTokens.add(`${typeKey}_${n}_${s}`);
      }
    }
  }

  // ── MRI condition ({{#if HAS_MRI}}...{{else}}...{{/if}}) + NO MRI failsafe ──
  const mriState = {
    mriNotNeeded: input.followUpOverrides?.mriNotNeeded === true,
    mriReferrals: input.mriReferrals,
    legacyMriFindings: input.legacyMriFindings ?? "",
  };
  const noMri = isNoMriPatient(mriState);
  context.HAS_MRI = patientHasMri(mriState) ? "yes" : "";
  context.HAS_XRAY_FINDINGS = xrayFindingsFlag(input.patient.xrayFindings);
  context.HAS_PM_REFERRAL = painManagementReferralFlag(input.specialistReferrals, input.contacts);
  if (noMri && /^\s*(-|n\/?a|none)?\s*$/i.test(context.MRI_CT_FINDINGS ?? "")) {
    // So an existing {{#if MRI_CT_FINDINGS}} block is false on a NO MRI case
    // (the empty-findings placeholder "-" would otherwise count as a value).
    context.MRI_CT_FINDINGS = "";
  }
  if (noMri) context[NO_MRI_CONTEXT_KEY] = "yes";

  // ── X-Ray condition ({{#if HAS_XRAY}}), only used where a template asks ──
  const hasXray = patientHasXray({
    xrayNotNeeded: input.followUpOverrides?.xrayNotNeeded,
    xrayPatientRefused: input.followUpOverrides?.xrayPatientRefused,
    xrayCompletedPriorCare: input.followUpOverrides?.xrayCompletedPriorCare,
    xrayReferrals: input.xrayReferrals,
    xrayFindings: input.patient.xrayFindings,
  });
  context.HAS_XRAY = hasXray ? "yes" : "";
  context[REEXAM_FREQUENCY_CONTEXT_KEY] = JSON.stringify(reexamFrequencies);

  return { context, rawHtmlTokens };
}

/** Internal context flag read by renderNarrativeReportBody (never a template token). */
export const NO_MRI_CONTEXT_KEY = "__NO_MRI_PATIENT";
const REEXAM_FREQUENCY_CONTEXT_KEY = "__REEXAM_FREQUENCY";

/**
 * Render a narrative report template, then tidy it:
 *  - a section whose fields all came out empty (heading included) is
 *    removed, so e.g. "Spinal Decompression" with nothing under it never
 *    reaches the PDF;
 *  - blank-line spacing between sections is made consistent.
 * Only layout changes; the report's text is untouched.
 */
export function renderNarrativeReportBody(
  templateBody: string,
  context: Record<string, string>,
  rawHtmlTokens?: Set<string>,
) {
  const marked = markEmptyTemplateTokens(templateBody, context);
  return cleanNarrativeReportHtml(renderDocumentTemplate(marked, context, rawHtmlTokens), {
    noMri: context[NO_MRI_CONTEXT_KEY] === "yes",
    reexamFrequencies: JSON.parse(context[REEXAM_FREQUENCY_CONTEXT_KEY] || "{}") as Record<string, string>,
  });
}
