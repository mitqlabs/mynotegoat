/**
 * Pure, deterministic encounter copy-forward, ROM/Musculature findings,
 * "MRIs reviewed" macro expansion, and MRI evaluation charge helpers.
 *
 * Shared between the Encounter Workspace UI and the G.O.A.T.+ report-writing
 * fast-path MCP tools so both follow ONE exact source of truth. Zero I/O,
 * zero AI calls.
 */
import type { BillingMacroLibraryConfig, TreatmentMacro } from "@/lib/billing-macros";
import {
  createEncounterChargeId,
  createEncounterMacroRunId,
  encounterSections,
  type EncounterChargeEntry,
  type EncounterMacroRunRecord,
  type EncounterSection,
} from "@/lib/encounter-notes";
import { extractRom, type RomRegion } from "@/lib/goat-rom";
import {
  editRomMeasureInHtml,
  findRomMeasuresInHtml,
  findTextInHtml,
  indexHtmlText,
  matchRomMeasure,
  romBlockInsertPoint,
  romRegionKey,
  type RomChipLookup,
} from "@/lib/objective-rom-html";
import { macroDatePrefills, type MacroDateContext } from "@/lib/macro-date-sources";
import { macroRegionPrefills, regionAnswersForOptions } from "@/lib/macro-region-prefill";
import {
  macroInsertParts,
  renderMacroTemplateWithPromptSpans,
  type MacroAnswerMap,
  type MacroLibraryConfig,
  type MacroRenderContext,
  type MacroTemplate,
} from "@/lib/macro-templates";
import {
  dropNpHistory,
  isNewPatientExamType,
  isReExamType,
  isRegularVisitType,
  normalizeCarriedObjective,
  shouldTrimExamObjective,
  trimNpObjective,
  type NpObjectiveTrimConfig,
} from "@/lib/np-objective-trim";
import { maybePluralizeForLaterality } from "@/lib/plan-region-lines";
import { priceFor, priceListLabelFor, type PriceScheduleConfig } from "@/lib/price-schedules";
import type { TreatmentPlan } from "@/lib/treatment-plans";

// ---------------------------------------------------------------------------
// 1. Copy-forward (exact parity with encounter-workspace.tsx Copy SOAP)
// ---------------------------------------------------------------------------

/**
 * Rewrite every data-macro-run-id inside copied SOAP HTML to a fresh id,
 * returning the rewritten HTML and a map of oldId -> newId so matching
 * macroRuns can be cloned to the destination encounter.
 */
export function rewriteMacroRunIds(html: string): { html: string; idMap: Map<string, string> } {
  const idMap = new Map<string, string>();
  const next = html.replace(
    /data-macro-run-id=["']([^"']+)["']/g,
    (_match, oldId: string) => {
      let newId = idMap.get(oldId);
      if (!newId) {
        newId = createEncounterMacroRunId();
        idMap.set(oldId, newId);
      }
      return `data-macro-run-id="${newId}"`;
    },
  );
  return { html: next, idMap };
}

/**
 * Parse MM/DD/YYYY or YYYY-MM-DD into a local-midnight Date (pure).
 */
export function parseDateToLocal(value: string | null | undefined): Date | null {
  const raw = (value ?? "").trim();
  if (!raw) return null;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(raw);
  if (m) {
    const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return Number.isNaN(dt.getTime()) ? null : dt;
  }
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(raw);
  if (!m) return null;
  const year = m[3].length === 2 ? Number(m[3]) + 2000 : Number(m[3]);
  const dt = new Date(year, Number(m[1]) - 1, Number(m[2]));
  return Number.isNaN(dt.getTime()) ? null : dt;
}

/**
 * True when an active treatment plan covers this encounter date and that
 * weekday has configured regions — matching encounter-workspace.tsx's
 * `resolvePlanCoverage` / `planWins` rule so Copy SOAP preserves Plan.
 */
export function hasActivePlanCoverage(
  plans: readonly TreatmentPlan[],
  encounterDateUs: string,
): boolean {
  const encDate = parseDateToLocal(encounterDateUs);
  if (!encDate) return false;
  const encTime = encDate.getTime();
  const weekday = encDate.getDay();
  for (const plan of plans) {
    if (!plan.active) continue;
    const start = parseDateToLocal(plan.startDate);
    const end = parseDateToLocal(plan.endDate);
    if (!start || !end) continue;
    if (encTime < start.getTime() || encTime > end.getTime()) continue;
    const decompRegion = plan.decompression?.region?.macroId ? plan.decompression.region : null;
    const weekdayRegions = (plan.days?.[weekday] ?? []).filter(
      (r) => r.macroId && r.macroId !== decompRegion?.macroId,
    );
    if (weekdayRegions.length > 0 || decompRegion) return true;
  }
  return false;
}

export type VisitKind = "initial_exam" | "re_exam" | "discharge" | "regular_visit";

export function classifyVisitKind(appointmentType: string): VisitKind {
  const t = appointmentType ?? "";
  if (/discharge/i.test(t)) return "discharge";
  if (isReExamType(t)) return "re_exam";
  if (isNewPatientExamType(t)) return "initial_exam";
  if (isRegularVisitType(t)) return "regular_visit";
  return "regular_visit";
}

export interface CopyForwardSoapInput {
  sourceSoap: Record<EncounterSection, string>;
  sourceMacroRuns: readonly EncounterMacroRunRecord[];
  sourceAppointmentType: string;
  targetSoap: Record<EncounterSection, string>;
  targetMacroRuns: readonly EncounterMacroRunRecord[];
  targetAppointmentType: string;
  npObjectiveTrim?: NpObjectiveTrimConfig | null;
  protectPlan: boolean;
  nowIso?: string;
}

export interface CopyForwardSoapResult {
  nextSoap: Record<EncounterSection, string>;
  nextMacroRuns: EncounterMacroRunRecord[];
  copiedSections: EncounterSection[];
  preservedSections: EncounterSection[];
  copiedMacroCount: number;
  rulesApplied: {
    protectPlan: boolean;
    trimObjective: boolean;
    leaveOutHistory: boolean;
  };
}

/**
 * Exact server-side / pure equivalent of `handleCopyAllSoapFromSelected` in
 * src/components/encounter-workspace.tsx.
 */
export function copyForwardSoap(input: CopyForwardSoapInput): CopyForwardSoapResult {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const targetSections: EncounterSection[] = input.protectPlan
    ? encounterSections.filter((s) => s !== "plan")
    : [...encounterSections];

  const sectionsWithText = targetSections.filter(
    (section) => (input.sourceSoap[section] ?? "").trim().length > 0,
  );

  const npTrim = input.npObjectiveTrim ?? null;
  const sourceType = input.sourceAppointmentType ?? "";
  const targetType = input.targetAppointmentType ?? "";
  const trimObjective =
    !!npTrim && shouldTrimExamObjective(sourceType, targetType, npTrim);
  const leaveOutHistory =
    !trimObjective &&
    !!npTrim?.enabled &&
    npTrim.copyLeavesOutHistory &&
    isNewPatientExamType(sourceType);

  const nextSoap: Record<EncounterSection, string> = {
    subjective: input.targetSoap.subjective ?? "",
    objective: input.targetSoap.objective ?? "",
    assessment: input.targetSoap.assessment ?? "",
    plan: input.targetSoap.plan ?? "",
  };

  // Replace macroRuns for sections we are copying; keep runs for preserved sections.
  const copiedSet = new Set<EncounterSection>(sectionsWithText);
  const nextMacroRuns: EncounterMacroRunRecord[] = input.targetMacroRuns.filter(
    (run) => !copiedSet.has(run.section),
  );

  let copiedMacroCount = 0;

  for (const section of sectionsWithText) {
    let sourceText = (input.sourceSoap[section] ?? "").trim();
    if (section === "objective" && trimObjective && npTrim) {
      const trimmed = trimNpObjective(sourceText, npTrim);
      if (trimmed) sourceText = trimmed;
    } else if (section === "objective" && leaveOutHistory) {
      const withoutHistory = dropNpHistory(sourceText);
      if (withoutHistory) sourceText = withoutHistory;
    }

    const rewritten = rewriteMacroRunIds(sourceText);
    const rewrittenText =
      section === "objective" && trimObjective
        ? normalizeCarriedObjective(rewritten.html)
        : rewritten.html;

    nextSoap[section] = rewrittenText;

    rewritten.idMap.forEach((newId, oldId) => {
      const sourceRun = input.sourceMacroRuns.find((entry) => entry.id === oldId);
      if (!sourceRun) return;
      nextMacroRuns.push({
        id: newId,
        section,
        macroId: sourceRun.macroId,
        macroName: sourceRun.macroName,
        body: sourceRun.body,
        answers: { ...sourceRun.answers },
        generatedText: sourceRun.generatedText.replace(
          new RegExp(`data-macro-run-id=["']${escapeRegExp(oldId)}["']`, "g"),
          `data-macro-run-id="${newId}"`,
        ),
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      copiedMacroCount += 1;
    });
  }

  const preservedSections = encounterSections.filter((s) => !copiedSet.has(s));

  return {
    nextSoap,
    nextMacroRuns,
    copiedSections: sectionsWithText,
    preservedSections,
    copiedMacroCount,
    rulesApplied: {
      protectPlan: input.protectPlan,
      trimObjective,
      leaveOutHistory,
    },
  };
}

// ---------------------------------------------------------------------------
// 2. Plain text & HTML utilities
// ---------------------------------------------------------------------------

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function htmlToPlainText(html: string): string {
  return (html ?? "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|blockquote|tr)>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;|&#160;|\u00a0/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ---------------------------------------------------------------------------
// 3. Range of Motion (ROM) extraction & side-by-side updates
// ---------------------------------------------------------------------------

export interface RomUpdateInput {
  region: string;
  movement: string;
  degrees?: number;
  normal?: number;
  quality?: string;
  pain?: "with pain" | "without pain" | "pain-limited";
  notes?: string;
}

export interface RomValueSnapshot {
  degrees?: number;
  normal?: number;
  quality?: string;
  pain?: string;
  display: string;
}

export interface RomComparisonRow {
  region: string;
  movement: string;
  previous: RomValueSnapshot | null;
  next: RomValueSnapshot;
  changed: boolean;
}

function normKey(value: string): string {
  return value
    .toLowerCase()
    .replace(/\bspine\b/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function formatRomDisplay(v: { degrees?: number; normal?: number; quality?: string; pain?: string; notes?: string }): string {
  const parts: string[] = [];
  if (typeof v.degrees === "number") {
    parts.push(typeof v.normal === "number" ? `${v.degrees}°/${v.normal}°` : `${v.degrees}°`);
  } else if (v.quality) {
    parts.push(v.quality);
  }
  if (v.pain) parts.push(v.pain);
  if (v.notes) parts.push(v.notes);
  return parts.join(" ").trim() || "(unspecified)";
}

/**
 * Extract structured ROM grouped by region from an encounter's Objective HTML.
 *
 * Labelled NoteGoat ROM lines ("Right Lat. Flexion: 10/45 Degrees") are read
 * with their FULL movement label, so "Right Lat. Flexion" is never reported as
 * plain "Flexion". Narrative sentences ("40 degrees in anterior flexion") fall
 * back to the report ROM reader.
 */
export function extractObjectiveRom(objectiveHtml: string): RomRegion[] {
  const { measures } = findRomMeasuresInHtml(objectiveHtml ?? "");
  const out: RomRegion[] = [];
  const covered = new Set<string>();
  for (const m of measures) {
    const region = m.region || "";
    let bucket = out.find((r) => r.region === region);
    if (!bucket) {
      const key = romRegionKey(region);
      const body = (["Cervical", "Thoracic", "Lumbar", "Shoulder", "Elbow", "Wrist", "Hip", "Knee", "Ankle"] as const).find(
        (b) => b.toLowerCase() === key,
      );
      bucket = { region, body: (body ?? null) as RomRegion["body"], measures: [], quotes: [] };
      out.push(bucket);
    }
    covered.add(romRegionKey(region));
    bucket.measures.push({
      movement: m.movement.toLowerCase(),
      degrees: m.degrees,
      ...(typeof m.normal === "number" ? { normal: m.normal } : {}),
      ...(m.pain ? { pain: m.pain } : {}),
    });
  }
  // Narrative ROM (no labelled lines) for regions the labelled reader did not find.
  const plain = htmlToPlainText(objectiveHtml);
  if (plain) {
    const lines = plain
      .split(/\n+/)
      .map((line) => line.trim())
      .filter(Boolean);
    let currentRegion: string | null = null;
    const units = lines.map((text) => {
      const heading = text.length < 70 && !/[.!?]$/.test(text);
      const regionMatch = REGION_WORDS.exec(text);
      if (heading && regionMatch) {
        currentRegion = toTitleRegion(regionMatch[1]);
      }
      return { text, contextRegion: currentRegion, heading };
    });
    for (const r of extractRom(units)) {
      if (covered.has(romRegionKey(r.region))) continue;
      out.push(r);
    }
  }
  return out;
}

/** Parse a ROM update whose value may arrive as "20/50" text (degrees / normal). */
function normalizeRomUpdate(u: RomUpdateInput): RomUpdateInput {
  const raw = u as RomUpdateInput & { degrees?: unknown; normal?: unknown; value?: unknown };
  const out: RomUpdateInput = { ...u };
  const split = (v: unknown): { degrees?: number; normal?: number } => {
    if (typeof v === "number") return { degrees: v };
    if (typeof v !== "string") return {};
    const m = /^\s*(\d{1,3}(?:\.\d+)?)\s*(?:°|degrees?)?\s*(?:\/\s*(\d{1,3})\s*(?:°|degrees?)?)?\s*(?:degrees?)?\s*$/i.exec(v);
    if (!m) return {};
    return { degrees: Number(m[1]), ...(m[2] !== undefined ? { normal: Number(m[2]) } : {}) };
  };
  const d = split(raw.degrees ?? raw.value);
  if (d.degrees !== undefined) out.degrees = d.degrees;
  else if (typeof raw.degrees === "string") delete (out as { degrees?: number }).degrees;
  if (d.normal !== undefined && typeof out.normal !== "number") out.normal = d.normal;
  if (typeof raw.normal === "string") {
    const n = split(raw.normal);
    if (n.degrees !== undefined) out.normal = n.degrees;
  }
  return out;
}

function snapshotFromMeasure(m: { degrees: number; normal?: number; pain?: string }): RomValueSnapshot {
  return {
    degrees: m.degrees,
    ...(typeof m.normal === "number" ? { normal: m.normal } : {}),
    ...(m.pain ? { pain: m.pain } : {}),
    display: formatRomDisplay(m),
  };
}

/**
 * Apply structured ROM updates to an encounter's Objective HTML and return
 * the full side-by-side comparison (previous vs new) for every updated motion.
 *
 * Existing measurements are edited IN PLACE (only the number changes; the
 * macro chip, "/normal", units and layout stay). The comparison's "previous"
 * is read from the same measurement that is edited, and "changed" is true
 * only when the HTML really changed. A measurement that is not written yet is
 * added as a new line inside that region's Range of Motion block; only when
 * the region has no ROM block at all is a short summary line appended.
 */
export function applyObjectiveRomUpdates(
  objectiveHtml: string,
  updates: readonly RomUpdateInput[],
  chipLookup?: RomChipLookup | null,
): { html: string; comparison: RomComparisonRow[]; changedCount: number } {
  const comparison: RomComparisonRow[] = [];
  let html = objectiveHtml ?? "";
  let changedCount = 0;
  const pendingAppends: RomComparisonRow[] = [];
  const toAppendByRegion = new Map<string, string[]>();

  for (const rawUpd of updates) {
    const upd = normalizeRomUpdate(rawUpd);
    const before = html;
    const edit = editRomMeasureInHtml(html, upd, chipLookup);
    const found = findRomMeasuresInHtml(html);
    const matched = matchRomMeasure(found.measures, upd).match;

    const previous = matched ? snapshotFromMeasure(matched) : null;
    // Keep the note's normal when the caller only gives degrees.
    const nextNormal = typeof upd.normal === "number" ? upd.normal : matched?.normal;
    const nextDegrees = typeof upd.degrees === "number" ? upd.degrees : matched?.degrees;
    const nextPain = upd.pain ?? matched?.pain;

    if (edit.applied) {
      html = edit.html;
    } else if (!edit.ambiguous && (typeof upd.degrees === "number" || upd.quality)) {
      const line = `${upd.movement.trim()}: ${formatRomClause(upd).slice(upd.movement.trim().length).trim()}`;
      const point = romBlockInsertPoint(html, upd.region);
      if (point) {
        const text = escapeHtml(line.replace(/\s+degrees$/i, " degrees"));
        const insert =
          point.blockTag === "blockquote"
            ? `</blockquote><blockquote>${text}</blockquote>`
            : point.blockTag === "p"
              ? `<br>${text}`
              : `<br>${text}`;
        html = html.slice(0, point.offset) + insert + html.slice(point.offset);
      } else {
        const regionLabel = upd.region.trim();
        const list = toAppendByRegion.get(regionLabel) ?? [];
        list.push(formatRomClause(upd));
        toAppendByRegion.set(regionLabel, list);
      }
    }

    const next: RomValueSnapshot = {
      ...(typeof nextDegrees === "number" ? { degrees: nextDegrees } : {}),
      ...(typeof nextNormal === "number" ? { normal: nextNormal } : {}),
      ...(upd.quality && typeof nextDegrees !== "number" ? { quality: upd.quality } : {}),
      ...(nextPain ? { pain: nextPain } : {}),
      display: "",
    };
    next.display = formatRomDisplay(next);
    const row: RomComparisonRow = {
      region: upd.region.trim(),
      movement: upd.movement.trim(),
      previous,
      next,
      changed: html !== before,
    };
    if (!edit.applied && !matched && toAppendByRegion.has(upd.region.trim()) && html === before) pendingAppends.push(row);
    comparison.push(row);
  }

  for (const row of pendingAppends) row.changed = true;
  for (const row of comparison) if (row.changed) changedCount += 1;

  for (const [regionLabel, phrases] of toAppendByRegion.entries()) {
    const sentence = `<p><strong>${escapeHtml(regionLabel)} Range of Motion:</strong> ${escapeHtml(phrases.join(", "))}.</p>`;
    html = html.trim() ? `${html.trim()}\n${sentence}` : sentence;
  }

  return { html, comparison, changedCount };
}

function formatRomClause(u: RomUpdateInput): string {
  const parts: string[] = [u.movement.trim()];
  if (typeof u.degrees === "number") {
    parts.push(typeof u.normal === "number" ? `${u.degrees}/${u.normal} degrees` : `${u.degrees} degrees`);
  } else if (u.quality) {
    parts.push(u.quality.trim());
  }
  if (u.pain) parts.push(u.pain);
  if (u.notes) parts.push(`(${u.notes.trim()})`);
  return parts.join(" ");
}

// ---------------------------------------------------------------------------
// 4. Musculature / Palpation extraction & structured diff updates
// ---------------------------------------------------------------------------

export type MusculatureCategory =
  | "tenderness"
  | "trigger_points"
  | "spasms"
  | "hypertonicity"
  | "tightness"
  | "other";

export interface MusculatureFinding {
  id: string;
  region: string;
  category: MusculatureCategory;
  text: string;
}

export interface MusculatureUpdatesInput {
  keep?: string[];
  mark_off?: Array<{ region?: string; match: string; reason?: string }>;
  modify?: Array<{ region?: string; from: string; to: string }>;
  add?: Array<{ region: string; text: string }>;
}

export interface MusculatureDiff {
  previous: MusculatureFinding[];
  kept: MusculatureFinding[];
  marked_off: Array<{ region: string; text: string; reason?: string }>;
  modified: Array<{ region: string; before: string; after: string }>;
  added: Array<{ region: string; text: string }>;
  resolved_regions?: string[];
}

function classifyMusculatureCategory(text: string): MusculatureCategory {
  const lower = text.toLowerCase();
  if (/trigger\s*point/i.test(lower)) return "trigger_points";
  if (/spasm/i.test(lower)) return "spasms";
  if (/hypertonic/i.test(lower)) return "hypertonicity";
  if (/tightness|tight\b|tension/i.test(lower)) return "tightness";
  if (/tender/i.test(lower)) return "tenderness";
  return "other";
}

const REGION_WORDS =
  /(cervical|thoracic|lumbar|lumbosacral|sacroiliac|left\s+shoulder|right\s+shoulder|bilateral\s+shoulders?|shoulder|left\s+knee|right\s+knee|bilateral\s+knees?|knee|hip|ankle|wrist|elbow|upper\s+extremit(?:y|ies)|lower\s+extremit(?:y|ies))/i;

const MUSC_KEYWORDS =
  /\b(musculature|palpation|muscle|muscles|tenderness|tender|spasm|spasms|trigger\s*points?|hypertonicity|hypertonic|myofascial|tightness|paraspinal|trapezius|levator|rhomboid|scalene|piriformis|quadratus)\b/i;

/**
 * Extract structured Musculature / Palpation findings grouped by body region
 * from an encounter's Objective HTML.
 */
export function extractObjectiveMusculature(objectiveHtml: string): MusculatureFinding[] {
  const plain = htmlToPlainText(objectiveHtml);
  if (!plain) return [];

  const lines = plain
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);

  let currentRegion = "General";
  let inMusculatureBlock = false;
  const findings: MusculatureFinding[] = [];
  let seq = 0;

  for (const line of lines) {
    const regionMatch = REGION_WORDS.exec(line);
    if (regionMatch && (line.length < 70 || /palpation|musculature|exam|range of motion/i.test(line))) {
      currentRegion = toTitleRegion(regionMatch[1]);
    }
    if (/^musculature\b|^palpation\b/i.test(line) || /palpation of the .* musculature/i.test(line)) {
      inMusculatureBlock = true;
    } else if (/^(range of motion|orthopedic|neurological|vitals|history|exam|impression|diagnosis)\b/i.test(line)) {
      inMusculatureBlock = false;
      continue;
    }

    if (!inMusculatureBlock && !MUSC_KEYWORDS.test(line)) continue;
    if (!inMusculatureBlock && /\bspine:\s*palpation of the .* spine elicited pain/i.test(line)) continue;
    // Skip bare headings like "Musculature:" with no finding body.
    const body = /^(?:[A-Za-z\s]+)?(?:Musculature|Palpation)\s*$/i.test(line)
      ? ""
      : line.replace(/^(?:[A-Za-z\s]+)?(?:Musculature|Palpation)\s*:\s*/i, "").trim();
    if (!body) continue;

    // Split into individual sentences so each finding can be kept, modified, or marked off.
    const sentences = body
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 2 && MUSC_KEYWORDS.test(s));

    for (const sentence of sentences) {
      seq += 1;
      findings.push({
        id: `musc-${seq}`,
        region: currentRegion,
        category: classifyMusculatureCategory(sentence),
        text: sentence,
      });
    }
  }

  return findings;
}

function toTitleRegion(raw: string): string {
  return raw
    .trim()
    .split(/\s+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}

/**
 * Apply musculature updates (keep, mark_off/remove, modify, add) to an
 * encounter's Objective HTML and return a complete structured diff.
 */
const INLINE_TAG_GAP = String.raw`(?:<\/?(?:span|u|b|i|strong|em|font)\b[^>]*>)*`;

/**
 * Build a regex that matches a plain-text finding inside NoteGoat HTML even
 * when inline formatting or <span class="macro-prompt"> chips wrap words
 * inside the sentence.
 */
function buildHtmlTextRegex(plainNeedle: string, leadingSpace = false): RegExp | null {
  const words = plainNeedle.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const parts = words.map((w) => {
    // Allow inline tags right before/after punctuation attached to a word (e.g. "muscles." or "paraspinal</span> muscles.")
    const sub = w.match(/[A-Za-z0-9]+|[^A-Za-z0-9]+/g) ?? [w];
    return sub.map((tok) => escapeRegExp(tok)).join(INLINE_TAG_GAP);
  });
  const body = parts.join(`(?:${INLINE_TAG_GAP}(?:\\s|&nbsp;|&#160;|\u00a0)+${INLINE_TAG_GAP})`);
  return new RegExp(`${leadingSpace ? "(?:\\s|&nbsp;|&#160;|\\u00a0)*" : ""}${INLINE_TAG_GAP}${body}${INLINE_TAG_GAP}`, "i");
}

const MUSC_LEAD_IN_RE = /^(Palpation of the [a-z\s]+? musculature revealed)(?:\s|&nbsp;)+/i;
const MUSC_SHORTEN_NEXT: Array<{ re: RegExp; shortLead: string }> = [
  { re: /^(\s|&nbsp;)*Trigger points were identified in the\b/i, shortLead: " trigger points in the" },
  { re: /^(\s|&nbsp;)*Spasms were felt in the\b/i, shortLead: " spasms in the" },
  { re: /^(\s|&nbsp;)*Tenderness was noted in the\b/i, shortLead: " tenderness in the" },
];

const RESOLVED_PLACEHOLDER = "___NG_MUSC_RESOLVED___";

/**
 * Remove a musculature finding sentence from HTML, supporting both plain HTML
 * and NoteGoat macro-chip HTML (<span class="macro-prompt">...</span>).
 * When the removed sentence carried the lead-in ("Palpation of the cervical
 * musculature revealed tenderness...") and another musculature sentence still
 * follows in the same block, keeps the lead-in and shortens the next sentence
 * to match macro-drop-blank.ts 1:1.
 * When `markResolvedIfEmpty` is true and removing the sentence empties its
 * containing block (or inline Musculature: line), leaves a placeholder token
 * so the caller can write "Resolved." in the exact right spot.
 */
function removeMuscSentenceFromHtml(
  html: string,
  needle: string,
  opts?: { markResolvedIfEmpty?: boolean },
): string {
  const trimmed = needle.trim();
  if (!trimmed) return html;
  const re = buildHtmlTextRegex(trimmed, true);
  if (!re) return html;
  const match = re.exec(html);
  if (!match) return html;

  const start = match.index;
  const end = start + match[0].length;
  const before = html.slice(0, start);
  const after = html.slice(end);

  // If the removed sentence had the "Palpation of the <region> musculature revealed"
  // lead-in and another finding sentence immediately follows in the same block,
  // preserve the lead-in and shorten the following sentence (matching UI drop-blank).
  const leadMatch = !opts?.markResolvedIfEmpty ? MUSC_LEAD_IN_RE.exec(trimmed) : null;
  if (leadMatch) {
    for (const rule of MUSC_SHORTEN_NEXT) {
      if (rule.re.test(after)) {
        const shortenedAfter = after.replace(rule.re, rule.shortLead);
        return (before + leadMatch[1] + shortenedAfter).trim();
      }
    }
  }

  let next = before + after;

  if (opts?.markResolvedIfEmpty) {
    // Case A: Block is now empty (e.g. <blockquote></blockquote> under Musculature heading).
    const emptyBlockRe = /<(blockquote|p|div)(\s[^>]*)?>(?:\s|&nbsp;|&#160;|<br\s*\/?>)*<\/\1>/gi;
    // Check if the block surrounding `start` became empty.
    const openMatch = /<(blockquote|p|div)(\s[^>]*)?>(?:\s|&nbsp;|&#160;|<br\s*\/?>)*$/i.exec(before);
    const closeMatch = /^(?:\s|&nbsp;|&#160;|<br\s*\/?>)*<\/(blockquote|p|div)>/i.exec(after);
    if (openMatch && closeMatch && openMatch[1].toLowerCase() === closeMatch[1].toLowerCase()) {
      const tag = openMatch[1];
      const attrs = openMatch[2] ?? "";
      return (
        before.slice(0, openMatch.index) +
        `<${tag}${attrs}>${RESOLVED_PLACEHOLDER}</${tag}>` +
        after.slice(closeMatch[0].length)
      ).trim();
    }
    // Case B: Inline Musculature heading in the same block (Shoulder / "<p><strong>Cervical Musculature:</strong> ...")
    const sameBlockHeading = /(Musculature\s*:?\s*(?:<\/(?:u|b|strong|span)>\s*)*(?:<br\s*\/?>|\s|&nbsp;)*)$/i.exec(before);
    if (sameBlockHeading && closeMatch) {
      const sep = /<br\s*\/?>\s*$/i.test(before) || /\s$/.test(before) ? "" : " ";
      return (before + sep + RESOLVED_PLACEHOLDER + after).trim();
    }
    void emptyBlockRe;
  }

  next = next.replace(/<p>\s*<\/p>/gi, "").replace(/<blockquote>\s*<\/blockquote>/gi, "").trim();
  return next;
}

export function applyObjectiveMusculatureUpdates(
  objectiveHtml: string,
  updates: MusculatureUpdatesInput,
): { html: string; diff: MusculatureDiff; changedCount: number } {
  const previous = extractObjectiveMusculature(objectiveHtml);
  let html = objectiveHtml ?? "";
  let changedCount = 0;

  const markedOff: MusculatureDiff["marked_off"] = [];
  const modified: MusculatureDiff["modified"] = [];
  const added: MusculatureDiff["added"] = [];
  const touchedIds = new Set<string>();
  const modifiedRegions = new Set<string>();
  const addedRegions = new Set<string>();
  const markedOffRegions = new Map<string, string>(); // normKey -> display region

  // Pre-compute which regions will have ALL of their previous findings marked off
  // (and no modify/add for that region), so removing the final finding writes "Resolved."
  const markedIdsPreview = new Set<string>();
  for (const item of updates.mark_off ?? []) {
    const needle = item.match.trim();
    if (!needle) continue;
    const matched = findMatchingMuscFinding(previous, needle, item.region);
    if (matched) markedIdsPreview.add(matched.id);
  }
  const modRegionsPreview = new Set<string>();
  for (const item of updates.modify ?? []) {
    if (item.region?.trim()) modRegionsPreview.add(normKey(item.region));
    const matched = findMatchingMuscFinding(previous, item.from.trim(), item.region);
    if (matched) modRegionsPreview.add(normKey(matched.region));
  }
  for (const item of updates.add ?? []) {
    if (item.region?.trim()) modRegionsPreview.add(normKey(item.region));
  }
  const regionsBecomingResolved = new Set<string>();
  const prevByRegion = new Map<string, MusculatureFinding[]>();
  for (const f of previous) {
    const rk = normKey(f.region);
    const list = prevByRegion.get(rk) ?? [];
    list.push(f);
    prevByRegion.set(rk, list);
  }
  for (const [rk, list] of prevByRegion) {
    const core = list.filter((f) => f.category !== "other");
    const targetList = core.length > 0 ? core : list;
    if (targetList.length > 0 && targetList.every((f) => markedIdsPreview.has(f.id)) && !modRegionsPreview.has(rk)) {
      regionsBecomingResolved.add(rk);
    }
  }

  // 1. Mark off (remove / resolve)
  for (const item of updates.mark_off ?? []) {
    const needle = item.match.trim();
    if (!needle) continue;
    const matched = findMatchingMuscFinding(previous, needle, item.region);
    if (matched) touchedIds.add(matched.id);

    const regionDisplay = item.region?.trim() || matched?.region || "General";
    const rk = normKey(regionDisplay);
    markedOffRegions.set(rk, regionDisplay);

    const targetText = matched?.text ?? needle;
    const markResolvedIfEmpty = regionsBecomingResolved.has(rk);
    const removedHtml = removeMuscSentenceFromHtml(html, targetText, { markResolvedIfEmpty });
    if (removedHtml !== html) {
      html = removedHtml;
      changedCount += 1;
    } else if (needle !== targetText) {
      const fallback = removeMuscSentenceFromHtml(html, needle, { markResolvedIfEmpty });
      if (fallback !== html) {
        html = fallback;
        changedCount += 1;
      }
    }
    markedOff.push({
      region: regionDisplay,
      text: targetText,
      ...(item.reason ? { reason: item.reason.trim() } : {}),
    });
  }

  // 2. Modify (replace old finding text with new finding text)
  for (const item of updates.modify ?? []) {
    const fromText = item.from.trim();
    const toText = item.to.trim();
    if (!fromText || !toText) continue;
    const matched = findMatchingMuscFinding(previous, fromText, item.region);
    if (matched) touchedIds.add(matched.id);

    const regionDisplay = item.region?.trim() || matched?.region || "General";
    modifiedRegions.add(normKey(regionDisplay));

    const replacedHtml = replaceTextInHtml(html, fromText, toText);
    if (replacedHtml !== html) {
      html = replacedHtml;
      changedCount += 1;
    } else if (matched && matched.text !== fromText) {
      const replacedFull = replaceTextInHtml(html, matched.text, toText);
      if (replacedFull !== html) {
        html = replacedFull;
        changedCount += 1;
      }
    }
    modified.push({
      region: regionDisplay,
      before: fromText,
      after: toText,
    });
  }

  // 3. Add new musculature findings
  for (const item of updates.add ?? []) {
    const region = item.region.trim() || "General";
    const text = item.text.trim();
    if (!text) continue;
    addedRegions.add(normKey(region));
    const sentence = /[.!?]$/.test(text) ? text : `${text}.`;
    const block = `<p><strong>${escapeHtml(region)} Musculature:</strong> ${escapeHtml(sentence)}</p>`;
    html = html.trim() ? `${html.trim()}\n${block}` : block;
    changedCount += 1;
    added.push({ region, text: sentence });
  }

  // 4. Kept = all previous findings that were not marked off or modified
  const kept = previous.filter((f) => !touchedIds.has(f.id));

  // 5. Musculature "Resolved." rule: when ALL musculature findings (tenderness,
  // trigger points, spasms) for a region were marked off with none kept,
  // modified, or added, replace the placeholder (or append a Resolved line)
  // so NoteGoat matches the UI drop-blank Resolved. rule 1:1.
  const resolvedRegions: string[] = [];
  for (const [rk, regionDisplay] of markedOffRegions) {
    const prevList = prevByRegion.get(rk) ?? [];
    const core = prevList.filter((f) => f.category !== "other");
    const checkList = core.length > 0 ? core : prevList;
    const stillHasKept = kept.some((f) => normKey(f.region) === rk && (core.length === 0 || f.category !== "other"));
    if (checkList.length > 0 && !stillHasKept && !modifiedRegions.has(rk) && !addedRegions.has(rk)) {
      resolvedRegions.push(regionDisplay);
    }
  }
  if (html.includes(RESOLVED_PLACEHOLDER)) {
    html = html.replaceAll(RESOLVED_PLACEHOLDER, "Resolved.");
  } else if (resolvedRegions.length > 0) {
    // Fallback if the removed text wasn't inside an emptied block/heading:
    // append a clean "<Region> Musculature: Resolved." line if not already present.
    for (const regionDisplay of resolvedRegions) {
      const resolvedBlock = `<p><strong>${escapeHtml(regionDisplay)} Musculature:</strong> Resolved.</p>`;
      html = html.trim() ? `${html.trim()}\n${resolvedBlock}` : resolvedBlock;
    }
  }

  return {
    html,
    diff: {
      previous,
      kept,
      marked_off: markedOff,
      modified,
      added,
      ...(resolvedRegions.length ? { resolved_regions: resolvedRegions } : {}),
    },
    changedCount,
  };
}

function findMatchingMuscFinding(
  findings: readonly MusculatureFinding[],
  needle: string,
  region?: string,
): MusculatureFinding | undefined {
  const n = needle.toLowerCase();
  const rKey = region ? normKey(region) : "";
  const inRegion = rKey
    ? findings.filter((f) => normKey(f.region) === rKey)
    : findings;
  const pool = inRegion.length ? inRegion : findings;
  return (
    pool.find((f) => f.id.toLowerCase() === n) ??
    pool.find((f) => f.text.toLowerCase() === n) ??
    pool.find((f) => f.text.toLowerCase().includes(n))
  );
}

function removeTextFromHtml(html: string, needle: string): string {
  return removeMuscSentenceFromHtml(html, needle);
}

function replaceTextInHtml(html: string, fromText: string, toText: string): string {
  const re = buildHtmlTextRegex(fromText.trim(), false);
  if (!re || !re.test(html)) return html;
  return html.replace(re, escapeHtml(toText.trim()));
}

// ---------------------------------------------------------------------------
// 5. "MRIs reviewed" macro resolution, rendering & duplicate protection
// ---------------------------------------------------------------------------

export interface ResolvedMriReviewedMacro {
  source: "workspace" | "built_in_fallback";
  macro: MacroTemplate | null;
  macroId: string;
  buttonName: string;
  section: EncounterSection;
}

/**
 * Find the office's "MRIs reviewed" macro in its Macro Library (active only).
 * Falls back to a deterministic built-in template when the workspace hasn't
 * created one yet.
 */
export function findMriReviewedMacro(library: MacroLibraryConfig): ResolvedMriReviewedMacro {
  const active = library.templates.filter((t) => t.active);
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

  const exact = active.find(
    (t) =>
      norm(t.buttonName) === "mris reviewed" ||
      norm(t.buttonName) === "mri reviewed",
  );
  const fuzzy =
    exact ??
    active.find(
      (t) =>
        /\bmris?\b/.test(norm(t.buttonName)) && /\breview/.test(norm(t.buttonName)),
    );

  if (fuzzy) {
    return {
      source: "workspace",
      macro: fuzzy,
      macroId: fuzzy.id,
      buttonName: fuzzy.buttonName,
      section: fuzzy.section,
    };
  }

  return {
    source: "built_in_fallback",
    macro: null,
    macroId: "built-in-mris-reviewed",
    buttonName: "MRIs Reviewed",
    section: "objective",
  };
}

export interface RenderMriReviewedResult {
  source: "workspace" | "built_in_fallback";
  macroId: string;
  buttonName: string;
  section: EncounterSection;
  runId: string;
  html: string;
  plainText: string;
  answers: MacroAnswerMap;
  regionsUsed: string[];
  mriDateUs: string;
  alreadyApplied: boolean;
}

/**
 * Render NoteGoat's exact "MRIs reviewed" macro for a given MRI date and
 * regions, applying NoteGoat's date prefills, region prefills, show-if rules,
 * drop-blank findings, prompt spans, and bilateral pluralization.
 */
export function renderMriReviewedMacro(input: {
  library: MacroLibraryConfig;
  mriDateUs: string;
  regions: string[];
  renderContext: MacroRenderContext;
  dateContext: MacroDateContext;
  existingSectionHtml: string;
  existingMacroRuns: readonly EncounterMacroRunRecord[];
  sectionOverride?: EncounterSection;
}): RenderMriReviewedResult {
  const resolved = findMriReviewedMacro(input.library);
  const section = input.sectionOverride ?? resolved.section;
  const runId = createEncounterMacroRunId();
  const cleanRegions = input.regions.map((r) => r.trim()).filter(Boolean);

  if (resolved.macro) {
    const macro = resolved.macro;
    const answers: MacroAnswerMap = {};
    for (const q of macro.questions) {
      answers[q.id] = q.multiSelect ? [] : (q.options[0] ?? "");
    }
    // NoteGoat's exact prefill order: dateFillFrom first, then region prefill.
    Object.assign(answers, macroDatePrefills(macro.questions, input.dateContext));
    Object.assign(answers, macroRegionPrefills(macro.questions, input.dateContext));

    // Apply Mike's explicit MRI date & regions to matching prompts.
    for (const q of macro.questions) {
      const label = q.label.toLowerCase();
      if (q.dateInput || q.dateFillFrom || /\bdate\b/.test(label)) {
        answers[q.id] = input.mriDateUs;
      } else if (
        cleanRegions.length > 0 &&
        (q.multiSelect || /region|area|spine|body\s*part/i.test(label))
      ) {
        answers[q.id] = q.multiSelect ? cleanRegions : cleanRegions.join(", ");
      }
    }

    const dropBlank = input.library.saltDefaults.dropBlankFindings === true;
    const insertParts = macroInsertParts(macro.body, macro.questions, answers, { dropBlank });
    let html = renderMacroTemplateWithPromptSpans(
      insertParts.template,
      insertParts.answers,
      input.renderContext,
      runId,
    );
    html = maybePluralizeForLaterality(html, insertParts.answers, macro.questions, macro.buttonName);
    const plainText = htmlToPlainText(html);

    const alreadyApplied = isMriMacroAlreadyApplied(
      input.existingSectionHtml,
      input.existingMacroRuns,
      macro.id,
      input.mriDateUs,
      plainText,
    );

    return {
      source: "workspace",
      macroId: macro.id,
      buttonName: resolved.buttonName,
      section,
      runId,
      html,
      plainText,
      answers,
      regionsUsed: cleanRegions,
      mriDateUs: input.mriDateUs,
      alreadyApplied,
    };
  }

  // Built-in fallback when workspace has no custom "MRIs reviewed" macro.
  const regionPhrase = cleanRegions.length > 0 ? ` of the ${cleanRegions.join(", ")}` : "";
  const plainText = `MRI${regionPhrase} performed on ${input.mriDateUs} was reviewed with the patient.`;
  const html = `<p>${escapeHtml(plainText)}</p>`;
  const alreadyApplied = isMriMacroAlreadyApplied(
    input.existingSectionHtml,
    input.existingMacroRuns,
    resolved.macroId,
    input.mriDateUs,
    plainText,
  );

  return {
    source: "built_in_fallback",
    macroId: resolved.macroId,
    buttonName: resolved.buttonName,
    section,
    runId,
    html,
    plainText,
    answers: { mri_date: input.mriDateUs, ...(cleanRegions.length ? { regions: cleanRegions } : {}) },
    regionsUsed: cleanRegions,
    mriDateUs: input.mriDateUs,
    alreadyApplied,
  };
}

function isMriMacroAlreadyApplied(
  existingSectionHtml: string,
  existingMacroRuns: readonly EncounterMacroRunRecord[],
  macroId: string,
  mriDateUs: string,
  renderedPlain: string,
): boolean {
  const plainExisting = htmlToPlainText(existingSectionHtml).toLowerCase();
  if (renderedPlain && plainExisting.includes(renderedPlain.toLowerCase())) return true;
  if (
    existingMacroRuns.some(
      (r) =>
        r.macroId === macroId &&
        (htmlToPlainText(r.generatedText).includes(mriDateUs) ||
          Object.values(r.answers).some((v) =>
            Array.isArray(v) ? v.includes(mriDateUs) : v === mriDateUs,
          )),
    )
  ) {
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// 6. MRI evaluation charge lookup & effective-date price schedule
// ---------------------------------------------------------------------------

export interface ResolvedMriCharge {
  found: boolean;
  treatmentId?: string;
  name: string;
  procedureCode: string;
  unitPrice: number;
  units: number;
  serviceDateUs: string;
  priceListLabel: string;
  alreadyPresent: boolean;
  existingChargeId?: string;
}

/**
 * Find the office's MRI evaluation / MRI review treatment in Billing Macros.
 */
export function findMriEvaluationTreatment(
  library: BillingMacroLibraryConfig,
  chargeCodeOverride?: string,
): TreatmentMacro | null {
  const active = library.treatments.filter((t) => t.active);
  if (chargeCodeOverride?.trim()) {
    const code = chargeCodeOverride.trim().toLowerCase();
    return (
      active.find((t) => t.procedureCode.trim().toLowerCase() === code) ??
      active.find((t) => t.id.trim().toLowerCase() === code) ??
      active.find((t) => t.name.trim().toLowerCase() === code) ??
      null
    );
  }
  // Prefer explicit "MRI Eval..." / "MRI Review..." treatment macros.
  const exact = active.find(
    (t) => /\bmri\b/i.test(t.name) && /eval|review|interp|read/i.test(t.name),
  );
  if (exact) return exact;
  // Next: any active treatment mentioning MRI in its name.
  const anyMri = active.find((t) => /\bmri\b/i.test(t.name));
  if (anyMri) return anyMri;
  // Standard CPT 76140 (Consultation on X-ray/MRI examination made elsewhere) if configured.
  const cpt76140 = active.find((t) => t.procedureCode.trim() === "76140");
  return cpt76140 ?? null;
}

/**
 * Resolve the exact MRI evaluation charge for a service date using the
 * office's effective-date Price Schedules, plus duplicate-charge protection.
 */
export function resolveMriEvaluationCharge(input: {
  billingLibrary: BillingMacroLibraryConfig;
  priceSchedules: PriceScheduleConfig;
  serviceDateUs: string;
  existingCharges: readonly EncounterChargeEntry[];
  chargeCodeOverride?: string;
  now?: Date;
}): ResolvedMriCharge {
  const treatment = findMriEvaluationTreatment(input.billingLibrary, input.chargeCodeOverride);
  const priceListLabel = priceListLabelFor(input.serviceDateUs, input.priceSchedules);

  if (!treatment) {
    return {
      found: false,
      name: "",
      procedureCode: input.chargeCodeOverride?.trim() ?? "",
      unitPrice: 0,
      units: 1,
      serviceDateUs: input.serviceDateUs,
      priceListLabel,
      alreadyPresent: false,
    };
  }

  const unitPrice =
    priceFor(
      treatment.id,
      input.serviceDateUs,
      input.billingLibrary,
      input.priceSchedules,
      input.now,
    ) ?? treatment.unitPrice;

  const existing = input.existingCharges.find(
    (c) =>
      (c.treatmentMacroId && c.treatmentMacroId === treatment.id) ||
      (treatment.procedureCode &&
        c.procedureCode.trim().toUpperCase() === treatment.procedureCode.trim().toUpperCase()) ||
      (/\bmri\b/i.test(c.name) && /eval|review/i.test(c.name)),
  );

  return {
    found: true,
    treatmentId: treatment.id,
    name: treatment.name,
    procedureCode: treatment.procedureCode,
    unitPrice,
    units: treatment.defaultUnits > 0 ? treatment.defaultUnits : 1,
    serviceDateUs: input.serviceDateUs,
    priceListLabel,
    alreadyPresent: Boolean(existing),
    ...(existing ? { existingChargeId: existing.id } : {}),
  };
}

export function buildChargeEntry(resolved: ResolvedMriCharge): EncounterChargeEntry {
  return {
    id: createEncounterChargeId(),
    ...(resolved.treatmentId ? { treatmentMacroId: resolved.treatmentId } : {}),
    name: resolved.name,
    procedureCode: resolved.procedureCode,
    unitPrice: resolved.unitPrice,
    units: resolved.units,
  };
}


/** Deterministic, browser-safe content fingerprint (FNV-1a 64-bit pair) for optimistic concurrency checks. */
export function contentFingerprint(value: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= c ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0") + "-" + value.length.toString(16);
}


// ---------------------------------------------------------------------------
// 7. Specialist Sent macro resolution, rendering & duplicate protection
// ---------------------------------------------------------------------------

export interface ResolvedSpecialistSentMacro {
  source: "workspace" | "built_in_fallback";
  macro: MacroTemplate | null;
  macroId: string;
  buttonName: string;
  section: EncounterSection;
  usesSpecialistPicker: boolean;
}

/**
 * Find the office's Specialist Referral / Sent macro in its Macro Library
 * (active only). Matches exact button names first, then any macro using
 * {{SPECIALIST_REFERRED}}, then fuzzy specialist+referral/sent button names.
 * Falls back to a deterministic built-in Plan template when none is saved.
 */
export function findSpecialistSentMacro(library: MacroLibraryConfig): ResolvedSpecialistSentMacro {
  const active = library.templates.filter((t) => t.active);
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

  const exactNames = new Set([
    "referral to specialist",
    "sent for specialist",
    "referred to specialist",
    "specialist referral",
    "specialist sent",
  ]);

  const exact = active.find((t) => exactNames.has(norm(t.buttonName)));
  const byToken =
    exact ??
    active.find((t) => /\{\{\s*SPECIALIST_REFERRED\s*\}\}/.test(t.body));
  const fuzzy =
    byToken ??
    active.find(
      (t) =>
        /\bspecialist\b/.test(norm(t.buttonName)) &&
        /\b(referral|refer|referred|sent)\b/.test(norm(t.buttonName)),
    );

  if (fuzzy) {
    return {
      source: "workspace",
      macro: fuzzy,
      macroId: fuzzy.id,
      buttonName: fuzzy.buttonName,
      section: fuzzy.section,
      usesSpecialistPicker: /\{\{\s*SPECIALIST_REFERRED\s*\}\}/.test(fuzzy.body),
    };
  }

  return {
    source: "built_in_fallback",
    macro: null,
    macroId: "built-in-referral-to-specialist",
    buttonName: "Referral to Specialist",
    section: "plan",
    usesSpecialistPicker: false,
  };
}

export interface RenderSpecialistSentResult {
  source: "workspace" | "built_in_fallback";
  macroId: string;
  buttonName: string;
  section: EncounterSection;
  runId: string;
  html: string;
  plainText: string;
  answers: MacroAnswerMap;
  specialistDisplay: string;
  sentDateUs: string;
  regionsUsed: string[];
  alreadyApplied: boolean;
}

/**
 * Render NoteGoat's exact Specialist Sent / Referral macro for a given
 * specialist and Sent Date, injecting {{SPECIALIST_REFERRED}}, date prefills,
 * region prefills, show-if rules, drop-blank findings, and prompt spans.
 */
export function renderSpecialistSentMacro(input: {
  library: MacroLibraryConfig;
  sentDateUs: string;
  specialistName: string;
  specialty?: string;
  regions?: string[];
  renderContext: MacroRenderContext;
  dateContext: MacroDateContext;
  existingSectionHtml: string;
  existingMacroRuns: readonly EncounterMacroRunRecord[];
  sectionOverride?: EncounterSection;
}): RenderSpecialistSentResult {
  const resolved = findSpecialistSentMacro(input.library);
  const section = input.sectionOverride ?? resolved.section;
  const runId = createEncounterMacroRunId();
  const cleanName = input.specialistName.trim();
  const cleanSpec = (input.specialty ?? "").trim();
  const specialistDisplay =
    cleanSpec && !cleanName.toLowerCase().includes(cleanSpec.toLowerCase())
      ? `${cleanName} (${cleanSpec})`
      : cleanName;
  const cleanRegions = (input.regions ?? []).map((r) => r.trim()).filter(Boolean);

  if (resolved.macro) {
    const macro = resolved.macro;
    const answers: MacroAnswerMap = {};
    for (const q of macro.questions) {
      answers[q.id] = q.multiSelect ? [] : (q.options[0] ?? "");
    }
    Object.assign(answers, macroDatePrefills(macro.questions, input.dateContext));
    Object.assign(answers, macroRegionPrefills(macro.questions, input.dateContext));

    for (const q of macro.questions) {
      const label = q.label.toLowerCase();
      if (q.dateInput || q.dateFillFrom || /\bdate\b/.test(label)) {
        answers[q.id] = input.sentDateUs;
      } else if (
        cleanRegions.length > 0 &&
        (q.multiSelect || /region|area|spine|body\s*part/i.test(label))
      ) {
        answers[q.id] = q.multiSelect ? cleanRegions : cleanRegions.join(", ");
      } else if (/specialist|doctor|provider|referred\s*to/i.test(label) && specialistDisplay) {
        answers[q.id] = specialistDisplay;
      }
    }

    const context: MacroRenderContext = { ...input.renderContext };
    if (specialistDisplay) {
      answers.__specialist_referred__ = specialistDisplay;
      context.SPECIALIST_REFERRED = specialistDisplay;
    }

    const dropBlank = input.library.saltDefaults.dropBlankFindings === true;
    const insertParts = macroInsertParts(macro.body, macro.questions, answers, { dropBlank });
    let html = renderMacroTemplateWithPromptSpans(
      insertParts.template,
      insertParts.answers,
      context,
      runId,
    );
    html = maybePluralizeForLaterality(html, insertParts.answers, macro.questions, macro.buttonName);
    const plainText = htmlToPlainText(html);

    const alreadyApplied = isSpecialistMacroAlreadyApplied(
      input.existingSectionHtml,
      input.existingMacroRuns,
      macro.id,
      cleanName,
      input.sentDateUs,
      plainText,
    );

    return {
      source: "workspace",
      macroId: macro.id,
      buttonName: resolved.buttonName,
      section,
      runId,
      html,
      plainText,
      answers,
      specialistDisplay,
      sentDateUs: input.sentDateUs,
      regionsUsed: cleanRegions,
      alreadyApplied,
    };
  }

  // Built-in fallback when workspace has no custom specialist referral macro.
  const regionPart = cleanRegions.length ? ` regarding the ${cleanRegions.join(", ")}` : "";
  const targetPart = specialistDisplay ? `to ${specialistDisplay}` : "to a specialist";
  const plainText = `Patient was referred ${targetPart} on ${input.sentDateUs}${regionPart} for further evaluation and management.`;
  const html = `<p>${escapeHtml(plainText)}</p>`;
  const alreadyApplied = isSpecialistMacroAlreadyApplied(
    input.existingSectionHtml,
    input.existingMacroRuns,
    resolved.macroId,
    cleanName,
    input.sentDateUs,
    plainText,
  );

  return {
    source: "built_in_fallback",
    macroId: resolved.macroId,
    buttonName: resolved.buttonName,
    section,
    runId,
    html,
    plainText,
    answers: {
      __specialist_referred__: specialistDisplay,
      sent_date: input.sentDateUs,
      ...(cleanRegions.length ? { regions: cleanRegions } : {}),
    },
    specialistDisplay,
    sentDateUs: input.sentDateUs,
    regionsUsed: cleanRegions,
    alreadyApplied,
  };
}

function isSpecialistMacroAlreadyApplied(
  existingSectionHtml: string,
  existingMacroRuns: readonly EncounterMacroRunRecord[],
  macroId: string,
  specialistName: string,
  sentDateUs: string,
  renderedPlain: string,
): boolean {
  const plainExisting = htmlToPlainText(existingSectionHtml).toLowerCase();
  if (renderedPlain && plainExisting.includes(renderedPlain.toLowerCase())) return true;
  const specLower = specialistName.toLowerCase();
  return existingMacroRuns.some((r) => {
    if (r.macroId !== macroId) return false;
    const textLower = htmlToPlainText(r.generatedText).toLowerCase();
    const sameSpec = !specLower || textLower.includes(specLower) || String(r.answers.__specialist_referred__ ?? "").toLowerCase().includes(specLower);
    const sameDate = !sentDateUs || textLower.includes(sentDateUs) || Object.values(r.answers).some((v) => (Array.isArray(v) ? v.includes(sentDateUs) : v === sentDateUs));
    return sameSpec && sameDate;
  });
}


// ---------------------------------------------------------------------------
// 8. Orthopedic tests (only the tests actually written in the note)
// ---------------------------------------------------------------------------

export type OrthopedicResult = "positive" | "negative" | "equivocal" | "unspecified";

export interface OrthopedicTest {
  id: string;
  region: string;
  /** Canonical test name, e.g. "Spurling's", "Straight Leg Raise". */
  test: string;
  side: "left" | "right" | "bilateral" | "";
  result: OrthopedicResult;
  /** Result exactly as written (e.g. "positive on the right"), or "" when none. */
  result_text: string;
  /** The whole sentence as written in the note. */
  text: string;
}

export interface OrthopedicUpdatesInput {
  keep?: string[];
  mark_negative?: Array<{ region?: string; match: string; result_text?: string }>;
  mark_off?: Array<{ region?: string; match: string; reason?: string }>;
  remove?: Array<{ region?: string; match: string; reason?: string }>;
  modify?: Array<{ region?: string; match?: string; from?: string; to: string }>;
  add?: Array<{ region?: string; text: string }>;
}

export interface OrthopedicDiff {
  previous: OrthopedicTest[];
  kept: OrthopedicTest[];
  marked_off: Array<{ region: string; test: string; text: string; reason?: string; changed_to?: string; mode: "negative" | "removed" }>;
  modified: Array<{ region: string; test: string; before: string; after: string }>;
  added: Array<{ region: string; text: string }>;
  /** Requested changes that could not be matched to a test in the note (nothing was changed for these). */
  not_found: string[];
  /** Tests Mike asked to add that are not in the Initial Exam (still previewed, flagged for him). */
  not_in_initial_exam: string[];
}

/** Known orthopedic / provocative tests, matched by the words Mike wrote. */
const ORTHO_TEST_PATTERNS: Array<[string, RegExp]> = [
  ["Foraminal Compression", /\bforaminal\s+compression(?:\s+test)?/i],
  ["Cervical Compression", /\bcervical\s+compression(?:\s+test)?/i],
  ["Jackson's", /\bjackson'?s?(?:\s+compression)?(?:\s+test)?/i],
  ["Maximum Cervical Compression", /\bmaximum\s+cervical\s+compression(?:\s+test)?/i],
  ["Shoulder Depression", /\bshoulder\s+depression(?:\s+test)?/i],
  ["Cervical Distraction", /\b(?:cervical\s+)?distraction(?:\s+test)?/i],
  ["Spurling's", /\bspurling'?s?(?:\s+test)?/i],
  ["Soto-Hall", /\bsoto[\s-]?hall(?:\s+test)?/i],
  ["Lhermitte's", /\blhermitte'?s?(?:\s+sign|\s+test)?/i],
  ["Valsalva", /\bvalsalva(?:'?s)?(?:\s+(?:test|maneuver|manoeuvre))?/i],
  ["Kemp's", /\bkemp'?s?(?:\s+test)?/i],
  ["Straight Leg Raise", /\b(?:straight\s+leg\s+rais\w*|s\.?l\.?r\.?)(?:\s+test)?/i],
  ["Braggard's", /\bbragg?ard'?s?(?:\s+test)?/i],
  ["Well Leg Raise", /\b(?:well|crossed)\s+(?:straight\s+)?leg\s+rais\w*/i],
  ["Lasegue's", /\blas[eè]gue'?s?(?:\s+test|\s+sign)?/i],
  ["Bowstring", /\bbowstring(?:\s+test|\s+sign)?/i],
  ["Slump", /\bslump\s+test/i],
  ["Fabere/Patrick", /\b(?:fabere?|patrick'?s?)(?:\s+(?:test|sign))?\b/i],
  ["Gaenslen's", /\bgaenslen'?s?(?:\s+test)?/i],
  ["Yeoman's", /\byeoman'?s?(?:\s+test)?/i],
  ["Nachlas", /\bnachlas(?:\s+test)?/i],
  ["Ely's", /\bely'?s(?:\s+test)?/i],
  ["Thomas", /\bthomas\s+test/i],
  ["Milgram's", /\bmilgram'?s?(?:\s+test)?/i],
  ["Adam's", /\badam'?s\s+(?:test|forward)/i],
  ["Bechterew's", /\bbechterew'?s?(?:\s+test)?/i],
  ["Minor's", /\bminor'?s\s+sign/i],
  ["Neer's", /\bneer'?s?(?:\s+(?:test|sign|impingement))?/i],
  ["Hawkins-Kennedy", /\bhawkins(?:[\s-]?kennedy)?(?:'?s)?(?:\s+(?:test|sign|impingement))?/i],
  ["Empty Can", /\bempty\s+can(?:\s+test)?/i],
  ["Drop Arm", /\bdrop[\s-]?arm(?:\s+test)?/i],
  ["Speed's", /\bspeed'?s\s+(?:test|sign)/i],
  ["Yergason's", /\byergason'?s?(?:\s+test)?/i],
  ["Apprehension", /\bapprehension\s+test/i],
  ["Apley's", /\bapley'?s?(?:\s+(?:test|scratch|compression|distraction))?/i],
  ["McMurray's", /\bmcmurray'?s?(?:\s+test)?/i],
  ["Lachman's", /\blachman'?s?(?:\s+test)?/i],
  ["Anterior Drawer", /\banterior\s+drawer(?:\s+test)?/i],
  ["Posterior Drawer", /\bposterior\s+drawer(?:\s+test)?/i],
  ["Valgus Stress", /\bvalgus\s+stress(?:\s+test)?/i],
  ["Varus Stress", /\bvarus\s+stress(?:\s+test)?/i],
  ["Compression Test", /\bcompression\s+test/i],
];

const ORTHO_HEADING = /^(?:[a-z][a-z\s/-]*\s+)?orthop(?:a)?edic(?:\s+(?:assessment|tests?|exam(?:ination)?|findings))?\s*:?\s*/i;
/** "Orthopedic tests:" / "Orthopedic Assessment:" wherever it starts on a line (NoteGoat's own sample writes it mid-paragraph). */
const ORTHO_HEADING_ANY = /(?:^|(?<=[.\s]))(?:[a-z]+\s+)?orthop(?:a)?edic(?:\s+(?:assessment|tests?|exam(?:ination)?|findings))?\s*:/i;
const OTHER_SECTION_PREFIX = /^(?:(?:[a-z][a-z\s/-]*\s+)?(?:musculature|range\s+of\s+motion|rom|neurological(?:\s+assessment)?|vitals|history|impression|diagnos[ie]s|palpation|plan))\b\s*:?\s*/i;
const OTHER_SECTION_SENTENCE = /^(?:(?:[a-z][a-z\s/-]*\s+)?(?:musculature|range\s+of\s+motion|rom|neurological|vitals|history|impression|diagnos[ie]s|palpation|plan))\b/i;

function orthoTestName(sentence: string): string | null {
  let best: { name: string; at: number } | null = null;
  for (const [name, re] of ORTHO_TEST_PATTERNS) {
    const m = re.exec(sentence);
    if (m && (!best || m.index < best.at)) best = { name, at: m.index };
  }
  return best?.name ?? null;
}

/** Result marker as written: words, "(+)" / "(-)" (NoteGoat's sample style), or a bare + / -. */
const ORTHO_RESULT_RE = /\b(?:negative|positive|equivocal)\b|\(\s*[+-]\s*\)|(?<![\w(])[+-](?=\s|$|[.,;)])/i;

export function orthopedicResultOf(text: string): { result: OrthopedicResult; result_text: string } {
  const m = ORTHO_RESULT_RE.exec(text);
  if (!m) return { result: "unspecified", result_text: "" };
  const word = m[0].toLowerCase();
  const result: OrthopedicResult = /neg/.test(word) || /-/.test(word) ? "negative" : /pos/.test(word) || /\+/.test(word) ? "positive" : "equivocal";
  const tail = text.slice(m.index).replace(/[.\s]+$/, "");
  return { result, result_text: tail };
}

function orthoSide(text: string): OrthopedicTest["side"] {
  const lower = text.toLowerCase();
  if (/\bbilateral(?:ly)?\b|\bb\/l\b|\bboth\b/.test(lower)) return "bilateral";
  const left = /\bleft\b|\blt\.?\b/.test(lower);
  const right = /\bright\b|\brt\.?\b/.test(lower);
  if (left && right) return "bilateral";
  if (left) return "left";
  if (right) return "right";
  return "";
}

/**
 * Split one orthopedic sentence into one piece per test when several tests are
 * listed together, e.g. "Cervical compression (+) right, Jackson's (+) right."
 * Pieces that name no test ("with pain") stay attached to the test before them.
 */
function splitOrthoList(sentence: string): string[] {
  const parts = sentence.split(/\s*[,;]\s*|\s+and\s+(?=[A-Z])/).map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return [sentence];
  const groups: string[] = [];
  for (const part of parts) {
    if (!groups.length || orthoTestName(part)) groups.push(part);
    else groups[groups.length - 1] = groups[groups.length - 1] + ", " + part;
  }
  return groups.filter((g) => orthoTestName(g)).length >= 2 ? groups : [sentence];
}

/**
 * Extract the orthopedic tests actually written in an encounter's Objective.
 * Sentences under an "Orthopedic Assessment" / "Orthopedic tests:" style heading
 * count, as do sentences anywhere that name a known orthopedic test. Comma lists
 * of tests become one entry per test. Nothing is invented.
 */
export function extractObjectiveOrthopedic(objectiveHtml: string): OrthopedicTest[] {
  const plain = htmlToPlainText(objectiveHtml);
  if (!plain) return [];
  const rawLines = plain.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  // Pull a mid-line "Orthopedic tests:" heading onto its own piece so the text before it is not read as tests.
  const lines: string[] = [];
  for (const line of rawLines) {
    const h = ORTHO_HEADING_ANY.exec(line);
    if (h && h.index > 0) {
      lines.push(line.slice(0, h.index).trim());
      lines.push(line.slice(h.index).trim());
    } else lines.push(line);
  }
  let currentRegion = "General";
  let inOrtho = false;
  const out: OrthopedicTest[] = [];
  let seq = 0;
  for (const line of lines) {
    if (!line) continue;
    const regionMatch = REGION_WORDS.exec(line);
    const heading = line.length < 70 && !/[.!?]$/.test(line);
    if (regionMatch && (heading || /orthop|assessment|exam|rom\b|range of motion/i.test(line))) currentRegion = toTitleRegion(regionMatch[1]);
    let body = line;
    // Any other section heading ("Neurological Assessment: ...", "Musculature: ...") ends the orthopedic block.
    const otherSection = OTHER_SECTION_PREFIX.exec(line);
    const orthoHeading = ORTHO_HEADING.exec(line);
    if (orthoHeading && (heading || orthoHeading[0].includes(":"))) {
      inOrtho = true;
      body = line.slice(orthoHeading[0].length).trim();
      if (!body) continue;
    } else if (otherSection) {
      inOrtho = false;
      body = line.slice(otherSection[0].length).trim();
      if (!body) continue;
    } else if (heading && !orthoTestName(line)) {
      // A bare heading such as "Lumbar Spine" is never a test.
      continue;
    }
    const sentences = body.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.length > 2);
    for (const sentence of sentences) {
      if (inOrtho && OTHER_SECTION_SENTENCE.test(sentence)) {
        inOrtho = false;
        continue;
      }
      const sentenceName = orthoTestName(sentence);
      if (!sentenceName && !inOrtho) continue;
      if (
        !sentenceName &&
        /^(?:positive|negative)\s+findings?\b[\s\S]*\b(?:may\s+indicat(?:e|es)|indicat(?:e|es)|suggest(?:s)?|rule\s+out|patholog(?:y|ies))\b/i.test(
          sentence,
        )
      ) {
        continue;
      }
      if (!sentenceName && /\b(flex|exten|rotation|bending|degrees|°)/i.test(sentence)) continue;
      if (!sentenceName && MUSC_KEYWORDS.test(sentence) && !/\btest/i.test(sentence)) continue;
      for (const piece of splitOrthoList(sentence)) {
        const name = orthoTestName(piece) ?? sentenceName;
        seq += 1;
        const r = orthopedicResultOf(piece);
        out.push({
          id: "ortho-" + seq,
          region: currentRegion,
          test: name ?? piece.replace(/\s+(?:is|was|were|are)\b.*$/i, "").replace(/[.]+$/, "").slice(0, 60),
          side: orthoSide(piece),
          result: r.result,
          result_text: r.result_text,
          text: piece,
        });
      }
    }
  }
  return out;
}

/**
 * Keep only tests that are in the Initial Exam (same test, same side when the
 * initial one names a side). Used for per-re-exam previous/current baselines.
 */
export function filterOrthopedicToInitial(tests: readonly OrthopedicTest[], initial: readonly OrthopedicTest[]): OrthopedicTest[] {
  return tests.filter((t) =>
    initial.some((i) => normKey(i.test) === normKey(t.test) && (!i.side || i.side === "bilateral" || !t.side || t.side === i.side || t.side === "bilateral")),
  );
}

function findOrthoMatch(tests: readonly OrthopedicTest[], needle: string, region?: string): OrthopedicTest | undefined {
  const n = needle.trim().toLowerCase();
  if (!n) return undefined;
  const rKey = region ? normKey(region) : "";
  const inRegion = rKey ? tests.filter((t) => normKey(t.region) === rKey) : tests;
  const pool = inRegion.length ? inRegion : tests;
  const byName = orthoTestName(needle);
  return (
    pool.find((t) => t.id.toLowerCase() === n) ??
    pool.find((t) => t.text.toLowerCase() === n) ??
    pool.find((t) => t.test.toLowerCase() === n) ??
    pool.find((t) => t.text.toLowerCase().includes(n)) ??
    (byName ? pool.find((t) => t.test === byName) : undefined)
  );
}

/** Rewrite one test's result to negative, keeping the test's own wording style. */
function negativeText(sentence: string, resultText?: string): string {
  const end = /[.!?]$/.test(sentence) ? sentence.slice(-1) : "";
  const core = end ? sentence.slice(0, -1) : sentence;
  const given = (resultText ?? "").trim();
  const m = ORTHO_RESULT_RE.exec(core);
  if (m) {
    const marker = m[0];
    if (/\(\s*\+\s*\)/.test(marker)) {
      // "(+)" style: flip to "(-)" and keep the side wording after it.
      return core.slice(0, m.index) + (given || "(-)") + core.slice(m.index + marker.length) + end;
    }
    if (marker === "+") return core.slice(0, m.index) + (given || "-") + core.slice(m.index + 1) + end;
    if (/^negative$/i.test(marker) || /\(\s*-\s*\)/.test(marker) || marker === "-") {
      return given ? core.slice(0, m.index) + given + core.slice(m.index + marker.length) + end : sentence;
    }
    // Word style ("positive on the right") -> "negative".
    return core.slice(0, m.index) + (given || "negative") + end;
  }
  return core.replace(/\s+$/, "") + " " + (given || "negative") + (end || ".");
}

/**
 * Replace one extracted test piece inside the Objective HTML (never a
 * neighbouring test). The piece is plain text, but NoteGoat's macros split it
 * with inline tags and chips, e.g.
 *   <i><strong>Cervical Distraction Test:</strong></i><strong>&nbsp;</strong><span class="macro-prompt" ...>Increase of cervical pain</span>.
 * so the lookup goes through the plain-text index. Only the part that really
 * differs is rewritten, so surrounding tags / chips stay in place.
 */
function replaceOrthoPiece(html: string, piece: string, replacement: string, scope?: string): string {
  const oldText = piece.trim();
  const newText = replacement.trim();
  if (!oldText) return html;
  // Fast path: contiguous in the raw HTML. Only when the piece is the whole
  // test sentence; a short partial "from" (e.g. "positive") must be replaced
  // INSIDE its own test sentence, never at the first occurrence in the note.
  const partialPiece = Boolean(scope && scope.trim() && scope.trim().toLowerCase() !== oldText.toLowerCase());
  const re = new RegExp(escapeRegExp(oldText), "i");
  if (!partialPiece && re.test(html)) return html.replace(re, () => escapeHtml(newText));

  // Locate the test sentence (scope) first so the same words elsewhere are never touched.
  let within: { from: number; to: number } | undefined;
  if (scope && scope.trim() && scope.trim().toLowerCase() !== oldText.toLowerCase()) {
    const s = findTextInHtml(html, scope);
    if (s) within = { from: s.plainFrom, to: s.plainTo };
  }
  let hit = findTextInHtml(html, oldText, within);
  if (!hit && within) hit = findTextInHtml(html, oldText);
  if (!hit && /[.!?]$/.test(oldText)) hit = findTextInHtml(html, oldText.slice(0, -1), within);
  if (!hit) return html;

  // Narrow to the differing middle (common prefix / suffix stay untouched).
  const idx = indexHtmlText(html);
  const foundText = idx.plain.slice(hit.plainFrom, hit.plainTo);
  let a = 0;
  const maxPre = Math.min(foundText.length, newText.length);
  while (a < maxPre && foundText[a].toLowerCase() === newText[a].toLowerCase()) a += 1;
  let b = 0;
  while (
    b < Math.min(foundText.length, newText.length) - a &&
    foundText[foundText.length - 1 - b].toLowerCase() === newText[newText.length - 1 - b].toLowerCase()
  )
    b += 1;
  const midOldFrom = hit.plainFrom + a;
  const midOldTo = hit.plainTo - b;
  const midNew = newText.slice(a, newText.length - b);
  if (midOldFrom >= midOldTo && !midNew) return html;
  let start: number;
  let end: number;
  if (midOldFrom < midOldTo) {
    start = idx.start[midOldFrom];
    end = idx.end[midOldTo - 1];
  } else {
    start = idx.end[midOldFrom - 1] ?? idx.start[midOldFrom] ?? hit.end;
    end = start;
  }
  // Keep a macro chip wrapped around the replaced words: if the range starts
  // right after a chip opens and ends right before it closes, fine; if the
  // range swallowed the chip's closing tag, put it back.
  let removed = html.slice(start, end);
  const lead = /^\s*(?:<[^>]+>\s*)*/.exec(removed)?.[0] ?? "";
  const trail = /(?:\s*<\/[^>]+>)*\s*$/.exec(removed)?.[0] ?? "";
  if (lead.length + trail.length <= removed.length) removed = lead + trail;
  return html.slice(0, start) + lead + escapeHtml(midNew) + trail + html.slice(end);
}

/**
 * Remove one extracted test piece, together with its list separator, so
 * "Orthopedic tests: Kemp's (+), SLR (+) right." -> "Orthopedic tests: SLR (+) right."
 * and "... right, Jackson's (+) right." -> "... right."
 */
function removeOrthoPiece(html: string, piece: string): string {
  const trimmed = piece.trim();
  if (!trimmed) return html;
  const esc = escapeRegExp(trimmed);
  const hadEnd = /[.!?]$/.test(trimmed);
  // Followed by a comma/semicolon separator: drop the piece and that separator.
  let re = new RegExp(esc + "\\s*[,;]\\s*", "i");
  if (!hadEnd && re.test(html)) return html.replace(re, "").replace(/<p>\s*<\/p>/gi, "").trim();
  // Preceded by a comma/semicolon separator: drop that separator and the piece (keep its final period).
  re = new RegExp("\\s*[,;]\\s*" + esc, "i");
  if (re.test(html)) {
    // The last item carries the sentence's final period; keep it so the next sentence stays separate.
    const keepEnd = hadEnd ? trimmed.slice(-1) : "";
    return html.replace(re, keepEnd).replace(/<p>\s*<\/p>/gi, "").trim();
  }
  const direct = removeTextFromHtml(html, trimmed);
  if (direct !== html) return direct;

  // Tag-split piece (NoteGoat macro chips / bold labels): remove it through the plain-text index.
  const hit = findTextInHtml(html, trimmed) ?? (/[.!?]$/.test(trimmed) ? findTextInHtml(html, trimmed.slice(0, -1)) : null);
  if (!hit) return html;
  const idx = indexHtmlText(html);
  // Extend to the whole line / blockquote that holds only this test, so no empty block is left behind.
  let lineFrom = hit.plainFrom;
  while (lineFrom > 0 && idx.plain[lineFrom - 1] !== "\n") lineFrom -= 1;
  let lineTo = hit.plainTo;
  while (lineTo < idx.plain.length && idx.plain[lineTo] !== "\n") lineTo += 1;
  const before = idx.plain.slice(lineFrom, hit.plainFrom).trim();
  const after = idx.plain.slice(hit.plainTo, lineTo).trim();
  if (!before && !after) {
    let start = idx.start[lineFrom] ?? hit.start;
    let end = lineTo > lineFrom ? idx.end[lineTo - 1] : hit.end;
    // Include the enclosing <blockquote> ... </blockquote> when it holds only this line.
    const openIdx = html.lastIndexOf("<blockquote", start);
    const prevClose = html.lastIndexOf("</blockquote>", start);
    if (openIdx > prevClose) {
      const openEnd = html.indexOf(">", openIdx) + 1;
      if (!html.slice(openEnd, start).trim()) {
        const close = /^\s*<\/blockquote>/i.exec(html.slice(end));
        if (close) {
          start = openIdx;
          end = end + close[0].length;
        }
      }
    }
    return html.slice(0, start) + html.slice(end);
  }
  // Otherwise drop just the piece plus one neighbouring separator.
  let from = hit.plainFrom;
  let to = hit.plainTo;
  const tail = idx.plain.slice(to, lineTo);
  const head = idx.plain.slice(lineFrom, from);
  const sepAfter = /^\s*[,;]\s*/.exec(tail);
  const sepBefore = /\s*[,;]\s*$/.exec(head);
  if (sepAfter && !hadEnd) to += sepAfter[0].length;
  else if (sepBefore) from -= sepBefore[0].length;
  const start = idx.start[from];
  const end = idx.end[to - 1];
  return html.slice(0, start) + html.slice(end);
}

/**
 * Apply orthopedic test updates (keep, mark_negative, mark_off/remove, modify,
 * add) to an encounter's Objective HTML and return a structured diff.
 */
export function applyObjectiveOrthopedicUpdates(
  objectiveHtml: string,
  updates: OrthopedicUpdatesInput,
  initialTests?: readonly OrthopedicTest[],
): { html: string; diff: OrthopedicDiff; changedCount: number } {
  const previous = extractObjectiveOrthopedic(objectiveHtml);
  let html = objectiveHtml ?? "";
  let changedCount = 0;
  const markedOff: OrthopedicDiff["marked_off"] = [];
  const modified: OrthopedicDiff["modified"] = [];
  const added: OrthopedicDiff["added"] = [];
  const notFound: string[] = [];
  const notInInitial: string[] = [];
  const touched = new Set<string>();

  for (const item of updates.mark_negative ?? []) {
    const matched = findOrthoMatch(previous, item.match, item.region);
    if (!matched) {
      notFound.push(item.match);
      continue;
    }
    touched.add(matched.id);
    const after = negativeText(matched.text, item.result_text);
    if (matched.result !== "negative") {
      const next = replaceOrthoPiece(html, matched.text, after);
      if (next === html) {
        // Never report a change that was not actually applied to the HTML.
        notFound.push(item.match);
        continue;
      }
      html = next;
      changedCount += 1;
    }
    markedOff.push({ region: matched.region, test: matched.test, text: matched.text, changed_to: after, mode: "negative" });
  }

  const removals = [...(updates.mark_off ?? []), ...(updates.remove ?? [])];
  for (const item of removals) {
    const matched = findOrthoMatch(previous, item.match, item.region);
    if (!matched) {
      notFound.push(item.match);
      continue;
    }
    touched.add(matched.id);
    const next = removeOrthoPiece(html, matched.text);
    if (next === html) {
      notFound.push(item.match);
      continue;
    }
    html = next;
    changedCount += 1;
    markedOff.push({ region: matched.region, test: matched.test, text: matched.text, mode: "removed", ...(item.reason ? { reason: item.reason.trim() } : {}) });
  }

  for (const item of updates.modify ?? []) {
    const needle = (item.match ?? item.from ?? "").trim();
    const toText = item.to.trim();
    if (!needle || !toText) continue;
    const matched = findOrthoMatch(previous, needle, item.region);
    if (!matched) {
      notFound.push(needle);
      continue;
    }
    touched.add(matched.id);
    const fromPart = item.from?.trim() ?? "";
    const partial = Boolean(fromPart) && fromPart.toLowerCase() !== matched.text.toLowerCase() && matched.text.toLowerCase().includes(fromPart.toLowerCase());
    const fromText = partial ? fromPart : matched.text;
    // Replace only inside the matched test sentence, so a short "from" (e.g. "positive") never hits another test.
    const afterSentence = partial
      ? matched.text.replace(new RegExp(escapeRegExp(fromPart), "i"), escapeHtml(toText))
      : /[.!?]$/.test(matched.text) && !/[.!?]$/.test(toText)
        ? `${toText}${matched.text.slice(-1)}`
        : toText;
    const next = replaceOrthoPiece(html, partial ? fromPart : matched.text, partial ? toText : afterSentence, matched.text);
    if (next === html) {
      // Already written that way: nothing to change. Otherwise the edit could not be applied.
      const already = (partial ? toText : afterSentence).trim().toLowerCase() === (partial ? fromPart : matched.text).trim().toLowerCase();
      if (!already) notFound.push(needle);
      continue;
    }
    html = next;
    changedCount += 1;
    modified.push({ region: matched.region, test: matched.test, before: fromText, after: partial ? toText : afterSentence });
  }

  for (const item of updates.add ?? []) {
    const text = item.text.trim();
    if (!text) continue;
    const region = (item.region ?? "").trim();
    const sentence = /[.!?]$/.test(text) ? text : `${text}.`;
    const label = region ? `${region} Orthopedic Assessment:` : "Orthopedic Assessment:";
    const block = `<p><strong>${escapeHtml(label)}</strong> ${escapeHtml(sentence)}</p>`;
    html = html.trim() ? `${html.trim()}\n${block}` : block;
    changedCount += 1;
    added.push({ region: region || "General", text: sentence });
    if (initialTests) {
      const name = orthoTestName(sentence);
      const side = orthoSide(sentence);
      const inInitial = initialTests.some((i) => (name ? i.test === name : normKey(i.text) === normKey(sentence)) && (!i.side || i.side === "bilateral" || !side || side === i.side));
      if (!inInitial) notInInitial.push(sentence);
    }
  }

  const keepNeedles = (updates.keep ?? []).map((k) => k.trim().toLowerCase()).filter(Boolean);
  void keepNeedles;
  const kept = previous.filter((t) => !touched.has(t.id));
  return {
    html,
    diff: { previous, kept, marked_off: markedOff, modified, added, not_found: notFound, not_in_initial_exam: notInInitial },
    changedCount,
  };
}

export function emptyOrthopedicDiff(objectiveHtml: string): OrthopedicDiff {
  const previous = extractObjectiveOrthopedic(objectiveHtml);
  return { previous, kept: previous, marked_off: [], modified: [], added: [], not_found: [], not_in_initial_exam: [] };
}

// ---------------------------------------------------------------------------
// 9. Optional ROM progression suggestions (Initial -> Re-Exams -> Final)
// ---------------------------------------------------------------------------

/**
 * Suggest evenly stepped ROM values for the re-exams between an Initial Exam
 * value and a Final Exam target. Intermediate values are rounded to the
 * nearest 5°, kept monotonic toward the target, and never overshoot it.
 * Returns ONLY the re-exam suggestions (length = reExamCount).
 * Examples: 40 -> [55] -> 70; 40 -> [50, 60] -> 70; 40 -> [50, 55, 65] -> 70.
 */
export function suggestRomProgression(initialDegrees: number, finalDegrees: number, reExamCount: number): number[] {
  const n = Math.max(0, Math.floor(reExamCount));
  if (n === 0) return [];
  const dir = Math.sign(finalDegrees - initialDegrees);
  const lo = Math.min(initialDegrees, finalDegrees);
  const hi = Math.max(initialDegrees, finalDegrees);
  const out: number[] = [];
  let prev = initialDegrees;
  for (let k = 1; k <= n; k++) {
    let v = initialDegrees + ((finalDegrees - initialDegrees) * k) / (n + 1);
    v = Math.round(v / 5) * 5;
    v = Math.min(hi, Math.max(lo, v));
    if (dir > 0) v = Math.max(prev, v);
    else if (dir < 0) v = Math.min(prev, v);
    else v = initialDegrees;
    out.push(v);
    prev = v;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 7. "X-Ray Review" macro resolution & rendering (macro only — never a charge)
// ---------------------------------------------------------------------------

export interface ResolvedXrayReviewMacro {
  source: "workspace" | "built_in_fallback";
  macro: MacroTemplate | null;
  macroId: string;
  buttonName: string;
  section: EncounterSection;
}

/** Find the office's "X-Ray Review" macro in its Macro Library (active only). */
export function findXrayReviewMacro(library: MacroLibraryConfig): ResolvedXrayReviewMacro {
  const active = library.templates.filter((t) => t.active);
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const exact = active.find((t) => {
    const n = norm(t.buttonName);
    return n === "x ray review" || n === "xray review" || n === "x rays reviewed" || n === "x ray reviewed";
  });
  const fuzzy =
    exact ??
    active.find((t) => {
      const n = norm(t.buttonName);
      return /\bx ?rays?\b/.test(n) && /\breview/.test(n) && !/necess|order|refus|declin/.test(n);
    });
  if (fuzzy) {
    return { source: "workspace", macro: fuzzy, macroId: fuzzy.id, buttonName: fuzzy.buttonName, section: fuzzy.section };
  }
  return {
    source: "built_in_fallback",
    macro: null,
    macroId: "built-in-xray-review",
    buttonName: "X-Ray Review",
    section: "assessment",
  };
}

export interface RenderXrayReviewResult {
  source: "workspace" | "built_in_fallback";
  macroId: string;
  buttonName: string;
  section: EncounterSection;
  runId: string;
  html: string;
  plainText: string;
  answers: MacroAnswerMap;
  regionsUsed: string[];
  xrayDateUs: string;
  alreadyApplied: boolean;
}

function isXrayDateQuestion(q: { label: string; dateInput?: boolean; dateFillFrom?: unknown }): boolean {
  return Boolean(q.dateInput || q.dateFillFrom) || /\bdate\b/.test(q.label.toLowerCase());
}

/**
 * Render NoteGoat's exact "X-Ray Review" macro the same way the encounter page's
 * macro button does: default first options, date Fill From prefills, region
 * prefills from the same X-Ray referral as the date, then the explicit X-Ray
 * date / regions, show-if rules, drop-blank findings, prompt spans and
 * bilateral pluralization. Never adds a billing charge.
 */
export function renderXrayReviewMacro(input: {
  library: MacroLibraryConfig;
  /** X-Ray completed/taken date; "" = use NoteGoat's own Fill From prefill. */
  xrayDateUs: string;
  /** Explicit regions; empty = use NoteGoat's own region prefill. */
  regions: string[];
  renderContext: MacroRenderContext;
  dateContext: MacroDateContext;
  existingSectionHtml: string;
  existingMacroRuns: readonly EncounterMacroRunRecord[];
  sectionOverride?: EncounterSection;
}): RenderXrayReviewResult {
  const resolved = findXrayReviewMacro(input.library);
  const section = input.sectionOverride ?? resolved.section;
  const runId = createEncounterMacroRunId();
  const cleanRegions = input.regions.map((r) => r.trim()).filter(Boolean);

  if (resolved.macro) {
    const macro = resolved.macro;
    const answers: MacroAnswerMap = {};
    for (const q of macro.questions) {
      answers[q.id] = q.multiSelect ? [] : (q.options[0] ?? "");
    }
    // NoteGoat's exact prefill order: dateFillFrom first, then region prefill.
    Object.assign(answers, macroDatePrefills(macro.questions, input.dateContext));
    Object.assign(answers, macroRegionPrefills(macro.questions, input.dateContext));

    for (const q of macro.questions) {
      const label = q.label.toLowerCase();
      if (isXrayDateQuestion(q)) {
        if (input.xrayDateUs) answers[q.id] = input.xrayDateUs;
      } else if (cleanRegions.length > 0 && (q.multiSelect || /region|area|spine|body\s*part|review/i.test(label))) {
        // Map caller regions ("Cervical", "Right Knee") onto the macro's own
        // checkbox options ("cervical spine", "right knee") like the UI prefill.
        const mapped = q.multiSelect ? regionAnswersForOptions({ regions: cleanRegions }, q.options) : cleanRegions;
        answers[q.id] = q.multiSelect ? (mapped.length ? mapped : cleanRegions) : cleanRegions.join(", ");
      }
    }

    const dropBlank = input.library.saltDefaults.dropBlankFindings === true;
    const insertParts = macroInsertParts(macro.body, macro.questions, answers, { dropBlank });
    let html = renderMacroTemplateWithPromptSpans(insertParts.template, insertParts.answers, input.renderContext, runId);
    html = maybePluralizeForLaterality(html, insertParts.answers, macro.questions, macro.buttonName);
    const plainText = htmlToPlainText(html);
    const dateUsed =
      input.xrayDateUs ||
      macro.questions
        .filter((q) => isXrayDateQuestion(q))
        .map((q) => answers[q.id])
        .find((v): v is string => typeof v === "string" && !!v.trim()) ||
      "";
    const regionsUsed = cleanRegions.length
      ? cleanRegions
      : macro.questions
          .filter((q) => q.multiSelect)
          .flatMap((q) => (Array.isArray(answers[q.id]) ? (answers[q.id] as string[]) : []));

    return {
      source: "workspace",
      macroId: macro.id,
      buttonName: resolved.buttonName,
      section,
      runId,
      html,
      plainText,
      answers,
      regionsUsed,
      xrayDateUs: dateUsed,
      alreadyApplied: isXrayMacroAlreadyApplied(input.existingSectionHtml, input.existingMacroRuns, macro.id, dateUsed, plainText),
    };
  }

  const regionPhrase = cleanRegions.length > 0 ? " of the " + cleanRegions.join(", ") : "";
  const html =
    "<blockquote><strong><u>Radiological Exam<br></u></strong>I have reviewed the x-ray reports" +
    escapeHtml(regionPhrase) +
    "&nbsp;taken on " +
    escapeHtml(input.xrayDateUs) +
    "&nbsp;with the patient.</blockquote>";
  const plainText = htmlToPlainText(html);
  return {
    source: "built_in_fallback",
    macroId: resolved.macroId,
    buttonName: resolved.buttonName,
    section,
    runId,
    html,
    plainText,
    answers: { xray_date: input.xrayDateUs, ...(cleanRegions.length ? { regions: cleanRegions } : {}) },
    regionsUsed: cleanRegions,
    xrayDateUs: input.xrayDateUs,
    alreadyApplied: isXrayMacroAlreadyApplied(input.existingSectionHtml, input.existingMacroRuns, resolved.macroId, input.xrayDateUs, plainText),
  };
}

function isXrayMacroAlreadyApplied(
  existingSectionHtml: string,
  existingMacroRuns: readonly EncounterMacroRunRecord[],
  macroId: string,
  xrayDateUs: string,
  renderedPlain: string,
): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  if (renderedPlain && norm(htmlToPlainText(existingSectionHtml)).includes(norm(renderedPlain))) return true;
  return existingMacroRuns.some(
    (r) => r.macroId === macroId && (!xrayDateUs || htmlToPlainText(r.generatedText).includes(xrayDateUs)),
  );
}
