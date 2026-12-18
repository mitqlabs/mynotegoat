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
import { extractRom, type RomMeasure, type RomRegion } from "@/lib/goat-rom";
import { macroDatePrefills, type MacroDateContext } from "@/lib/macro-date-sources";
import { macroRegionPrefills } from "@/lib/macro-region-prefill";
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

function measureToSnapshot(m: RomMeasure): RomValueSnapshot {
  return {
    ...(typeof m.degrees === "number" ? { degrees: m.degrees } : {}),
    ...(typeof m.normal === "number" ? { normal: m.normal } : {}),
    ...(m.quality ? { quality: m.quality } : {}),
    ...(m.pain ? { pain: m.pain } : {}),
    display: formatRomDisplay(m),
  };
}

/** Extract structured ROM grouped by region from an encounter's Objective HTML. */
export function extractObjectiveRom(objectiveHtml: string): RomRegion[] {
  const plain = htmlToPlainText(objectiveHtml);
  if (!plain) return [];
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
    return {
      text,
      contextRegion: currentRegion,
      heading,
    };
  });
  return extractRom(units);
}

/**
 * Apply structured ROM updates to an encounter's Objective HTML and return
 * the full side-by-side comparison (previous vs new) for every updated motion.
 */
export function applyObjectiveRomUpdates(
  objectiveHtml: string,
  updates: readonly RomUpdateInput[],
): { html: string; comparison: RomComparisonRow[]; changedCount: number } {
  const existingRegions = extractObjectiveRom(objectiveHtml);
  const comparison: RomComparisonRow[] = [];
  let html = objectiveHtml ?? "";
  let changedCount = 0;

  // Group newly added ROM lines by region when not matched in place.
  const toAppendByRegion = new Map<string, string[]>();

  for (const upd of updates) {
    const regionKey = normKey(upd.region);
    const moveKey = normKey(upd.movement);

    const matchedRegion = existingRegions.find(
      (r) => normKey(r.region) === regionKey || (r.body && normKey(r.body) === regionKey),
    );
    const matchedMeasure = matchedRegion?.measures.find((m) => {
      const mk = normKey(m.movement);
      return mk === moveKey || mk.includes(moveKey) || moveKey.includes(mk);
    });

    const previous = matchedMeasure ? measureToSnapshot(matchedMeasure) : null;
    const next: RomValueSnapshot = {
      ...(typeof upd.degrees === "number" ? { degrees: upd.degrees } : {}),
      ...(typeof upd.normal === "number" ? { normal: upd.normal } : {}),
      ...(upd.quality ? { quality: upd.quality } : {}),
      ...(upd.pain ? { pain: upd.pain } : {}),
      display: formatRomDisplay(upd),
    };

    const changed =
      !previous ||
      previous.degrees !== next.degrees ||
      previous.normal !== next.normal ||
      (previous.quality ?? "") !== (next.quality ?? "") ||
      (previous.pain ?? "") !== (next.pain ?? "");

    comparison.push({
      region: upd.region.trim(),
      movement: upd.movement.trim(),
      previous,
      next,
      changed,
    });

    if (changed) changedCount += 1;

    // Try targeted in-place update inside the existing HTML first.
    const replaced = tryReplaceRomMeasureInHtml(html, upd);
    if (replaced !== null) {
      html = replaced;
    } else {
      const regionLabel = upd.region.trim();
      const phrase = formatRomClause(upd);
      const list = toAppendByRegion.get(regionLabel) ?? [];
      list.push(phrase);
      toAppendByRegion.set(regionLabel, list);
    }
  }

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

function tryReplaceRomMeasureInHtml(html: string, u: RomUpdateInput): string | null {
  if (!html) return null;
  const movePattern = escapeRegExp(u.movement.trim()).replace(/\s+/g, "\\s+");
  const valStr =
    typeof u.degrees === "number"
      ? typeof u.normal === "number"
        ? `${u.degrees}/${u.normal}`
        : `${u.degrees}`
      : u.quality?.trim() ?? "";
  if (!valStr) return null;

  // Locate the region slice if region is named in the HTML so Cervical flexion
  // doesn't accidentally replace Lumbar flexion.
  const regionWord = u.region.trim().split(/\s+/)[0] ?? "";
  const regionRe = regionWord ? new RegExp(`\\b${escapeRegExp(regionWord)}\\b`, "i") : null;
  let searchStart = 0;
  let searchEnd = html.length;
  if (regionRe) {
    const m = regionRe.exec(html);
    if (m) {
      searchStart = m.index;
      // Stop at next major region heading if present.
      const rest = html.slice(searchStart + m[0].length);
      const nextRegion = /<(?:strong|b|u|h[1-6])\b[^>]*>\s*(?:cervical|thoracic|lumbar|lumbosacral|left|right|bilateral)\b/i.exec(rest);
      if (nextRegion) {
        searchEnd = searchStart + m[0].length + nextRegion.index;
      }
    }
  }

  const slice = html.slice(searchStart, searchEnd);
  const painSuffix = u.pain ? ` ${u.pain}` : "";

  // Pattern A: "40 degrees in anterior flexion [with pain]"
  const patA = new RegExp(
    `(\\d{1,3})(\\s*(?:°|degrees?)\\s+(?:in|of)\\s+${movePattern})(?:\\s+(?:with pain|without pain|pain-limited))?`,
    "i",
  );
  if (typeof u.degrees === "number" && patA.test(slice)) {
    const updated = slice.replace(patA, `${u.degrees}$2${painSuffix}`);
    return html.slice(0, searchStart) + updated + html.slice(searchEnd);
  }

  // Pattern B: "Flexion: 30/50" or "Flexion 30° [with pain]" or "Flexion: 30 degrees"
  const patB = new RegExp(
    `(${movePattern}\\s*[:\-]?\\s*)(?:<span[^>]*data-macro-run-id=[^>]*>)?(\\d{1,3}(?:\\s*\/\\s*\\d{1,3})?)(?:<\/span>)?(\\s*(?:°|degrees?))?(?:\\s+(?:with pain|without pain|pain-limited))?`,
    "i",
  );
  if (patB.test(slice)) {
    const updated = slice.replace(patB, (_m, lead: string, _oldVal: string, unit: string | undefined) => {
      const unitOut = unit ?? (typeof u.normal === "number" ? "" : "°");
      return `${lead}${valStr}${unitOut}${painSuffix}`;
    });
    return html.slice(0, searchStart) + updated + html.slice(searchEnd);
  }

  return null;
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
    // Skip bare headings like "Musculature:" with no finding body.
    const body = line.replace(/^(?:[A-Za-z\s]+)?(?:Musculature|Palpation)\s*:?\s*/i, "").trim();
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

  // 1. Mark off (remove / resolve)
  for (const item of updates.mark_off ?? []) {
    const needle = item.match.trim();
    if (!needle) continue;
    const matched = findMatchingMuscFinding(previous, needle, item.region);
    if (matched) touchedIds.add(matched.id);

    const targetText = matched?.text ?? needle;
    const removedHtml = removeTextFromHtml(html, targetText);
    if (removedHtml !== html) {
      html = removedHtml;
      changedCount += 1;
    } else if (needle !== targetText) {
      const fallback = removeTextFromHtml(html, needle);
      if (fallback !== html) {
        html = fallback;
        changedCount += 1;
      }
    }
    markedOff.push({
      region: item.region?.trim() || matched?.region || "General",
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
      region: item.region?.trim() || matched?.region || "General",
      before: fromText,
      after: toText,
    });
  }

  // 3. Add new musculature findings
  for (const item of updates.add ?? []) {
    const region = item.region.trim() || "General";
    const text = item.text.trim();
    if (!text) continue;
    const sentence = /[.!?]$/.test(text) ? text : `${text}.`;
    const block = `<p><strong>${escapeHtml(region)} Musculature:</strong> ${escapeHtml(sentence)}</p>`;
    html = html.trim() ? `${html.trim()}\n${block}` : block;
    changedCount += 1;
    added.push({ region, text: sentence });
  }

  // 4. Kept = all previous findings that were not marked off or modified
  const kept = previous.filter((f) => !touchedIds.has(f.id));

  return {
    html,
    diff: { previous, kept, marked_off: markedOff, modified, added },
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
  const trimmed = needle.trim();
  if (!trimmed) return html;
  // Exact match (case-insensitive), allowing optional whitespace/inline tags around punctuation.
  const re = new RegExp(`\\s*${escapeRegExp(trimmed)}`, "i");
  const next = html.replace(re, "").replace(/<p>\s*<\/p>/gi, "").trim();
  return next;
}

function replaceTextInHtml(html: string, fromText: string, toText: string): string {
  const re = new RegExp(escapeRegExp(fromText.trim()), "i");
  if (!re.test(html)) return html;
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
