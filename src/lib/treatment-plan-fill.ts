/**
 * Shared pure Treatment Plan + Fill Treatment Plan engine.
 *
 * Used by both EncounterWorkspace (the UI's "Fill Treatment Plan" button and
 * auto-apply) and the G.O.A.T.+ MCP Treatment Plan tools so both execute
 * NoteGoat's exact rules with zero duplicated logic.
 */
import { noteTitsRule } from "@/lib/tits-rule-hits";
import type { BillingMacroLibraryConfig } from "@/lib/billing-macros";
import { classifyVisitKind, rewriteMacroRunIds } from "@/lib/encounter-copy-forward";
import {
  normalizeCarriedObjective,
  shouldTrimExamObjective,
  trimNpObjective,
  type NpObjectiveTrimConfig,
} from "@/lib/np-objective-trim";
import {
  createEncounterChargeId,
  createEncounterMacroRunId,
  type EncounterChargeEntry,
  type EncounterMacroRunRecord,
  type EncounterSection,
} from "@/lib/encounter-notes";
import { withoutAdjustmentPicks } from "@/lib/tits-adjustment-hold";
import { pairTreatmentsWithCmt } from "@/lib/tits-auto-treatments";
import { decideFillVisit, type FillVisitStatus } from "@/lib/fill-plan-rules";
import { buildProgressAssessment, shouldUseProgressAssessment } from "@/lib/progress-assessment";
import { appendInlineToLastBlock, isSecondRegionDecompressionMacroName } from "@/lib/macro-inline";
import { collapseMirroredHtml } from "@/lib/macro-run-list";
import {
  groupMacrosByFolder,
  renderMacroTemplateWithPromptSpans,
  type MacroAnswerMap,
  type MacroLibraryConfig,
  type MacroLinkedCharge,
  type MacroRenderContext,
  type MacroTemplate,
} from "@/lib/macro-templates";
import {
  planRegionFillGroups,
  pluralizeRegionInHtml,
  removeEmptyPromptSpan,
} from "@/lib/plan-region-lines";
import {
  dateKey,
  priceForMacroOptionCharge,
  toUsDateString,
  type PriceScheduleConfig,
} from "@/lib/price-schedules";
import { normalizeEditorBlocks } from "@/lib/soap-html-normalize";
import type { TreatmentPlanSettings } from "@/lib/treatment-plan-settings";
import { orderDecompressionSegments } from "@/lib/decompression-segments";
import {
  computeDecompressionWeight,
  isDecompressionMacroName,
  type TreatmentPlan,
  type WeekdayRegion,
} from "@/lib/treatment-plans";

export const WEEKDAY_SHORT_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
export const WEEKDAY_FULL_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

export const FILL_OPTIONAL_TYPE = /re-?\s?exam|discharge|new patient|evaluation/i;

export interface PlanCoverage {
  plan: TreatmentPlan;
  weekday: number;
  regions: WeekdayRegion[];
}

export interface PlanSnippet {
  snippetId: string;
  macro: MacroTemplate;
  answers: MacroAnswerMap;
  html: string;
}

export function parseUsDateLocal(value: string): Date | null {
  const trimmed = value.trim();
  const us = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (us) {
    const year = Number(us[3]);
    const month = Number(us[1]);
    const day = Number(us[2]);
    const d = new Date(year, month - 1, day);
    if (d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day) return d;
    return null;
  }
  const iso = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = Number(iso[3]);
    const d = new Date(year, month - 1, day);
    if (d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day) return d;
    return null;
  }
  return null;
}

export function usDateToIso(value: string): string {
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const m = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return "";
  return `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
}

export function parseWeekdayInput(raw: string | number): number | null {
  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw >= 0 && raw <= 6 ? raw : null;
  }
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (/^[0-6]$/.test(s)) return Number(s);
  const aliases: Record<string, number> = {
    sun: 0, sunday: 0, su: 0,
    mon: 1, monday: 1, mo: 1, m: 1,
    tue: 2, tues: 2, tuesday: 2, tu: 2,
    wed: 3, weds: 3, wednesday: 3, we: 3, w: 3,
    thu: 4, thur: 4, thurs: 4, thursday: 4, th: 4,
    fri: 5, friday: 5, fr: 5, f: 5,
    sat: 6, saturday: 6, sa: 6,
  };
  return s in aliases ? aliases[s] : null;
}

/**
 * The regions a plan prescribes for one weekday: that weekday's regions plus
 * the plan-wide Spinal Decompression region (applies to every visit).
 */
export function planRegionsForWeekday(plan: TreatmentPlan, weekday: number): WeekdayRegion[] {
  const decompRegion = plan.decompression?.region?.macroId ? plan.decompression.region : null;
  const weekdayRegions = (plan.days[weekday] ?? []).filter(
    (region) => region.macroId && region.macroId !== decompRegion?.macroId,
  );
  return decompRegion ? [...weekdayRegions, decompRegion] : weekdayRegions;
}

/**
 * The active plan whose date range contains this date, whether or not that
 * weekday has regions configured.
 */
export function findActivePlanForDate(
  plans: readonly TreatmentPlan[],
  dateUs: string,
): TreatmentPlan | null {
  const t = parseUsDateLocal(dateUs)?.getTime();
  if (t == null) return null;
  for (const plan of plans) {
    if (!plan.active) continue;
    const start = parseUsDateLocal(plan.startDate)?.getTime();
    const end = parseUsDateLocal(plan.endDate)?.getTime();
    if (start == null || end == null) continue;
    if (t >= start && t <= end) return plan;
  }
  return null;
}

/**
 * Resolve active plan coverage for a specific encounter date (matching
 * encounter-workspace.tsx resolvePlanCoverage).
 */
export function resolvePlanCoverageForDate(
  plans: readonly TreatmentPlan[],
  dateUs: string,
): PlanCoverage | null {
  const d = parseUsDateLocal(dateUs);
  if (!d) return null;
  const t = d.getTime();
  const weekday = d.getDay();
  for (const plan of plans) {
    if (!plan.active) continue;
    const start = parseUsDateLocal(plan.startDate)?.getTime();
    const end = parseUsDateLocal(plan.endDate)?.getTime();
    if (start == null || end == null) continue;
    if (t < start || t > end) continue;
    const regions = planRegionsForWeekday(plan, weekday);
    if (!regions.length) continue;
    return { plan, weekday, regions };
  }
  return null;
}

export function countPriorEncountersInPlanRange(
  encounters: ReadonlyArray<{ patientId: string; encounterDate: string }>,
  plan: TreatmentPlan,
  patientId: string,
  encounterDateUs: string,
): number {
  const startT = parseUsDateLocal(plan.startDate)?.getTime() ?? -Infinity;
  const endT = parseUsDateLocal(plan.endDate)?.getTime() ?? Infinity;
  const curT = parseUsDateLocal(encounterDateUs)?.getTime() ?? 0;
  return encounters.filter((e) => {
    if (e.patientId !== patientId) return false;
    const d = parseUsDateLocal(e.encounterDate);
    if (!d) return false;
    const t = d.getTime();
    return t >= startT && t <= endT && t < curT;
  }).length;
}

function stripBlankWrappers(html: string): string {
  return html
    .replace(
      /^(?:<p>\s*(?:&nbsp;|<br\s*\/?\s*>)?\s*<\/p>\s*|<div>\s*(?:&nbsp;|<br\s*\/?\s*>)?\s*<\/div>\s*)+/gi,
      "",
    )
    .replace(
      /(?:<p>\s*(?:&nbsp;|<br\s*\/?\s*>)?\s*<\/p>\s*|<div>\s*(?:&nbsp;|<br\s*\/?\s*>)?\s*<\/div>\s*)+$/gi,
      "",
    );
}

/**
 * Render a treatment plan's Plan-section snippets for one encounter date:
 * macro HTML plus the answers that drive its linked charges, in Plan macro
 * order, with the decompression weight stepped for this visit.
 */
export function buildPlanSnippetsFromCoverage(input: {
  coverage: PlanCoverage;
  macroLibrary: MacroLibraryConfig;
  macroLibraryById?: Map<string, MacroTemplate>;
  context: MacroRenderContext;
  decompVisitIndex: number;
  createRunId?: () => string;
  /** TREAT-06: leave chiropractic adjustments out of this visit's Plan. */
  holdAdjustments?: boolean;
  /** TREAT-07 (T.I.T.S. block fills): TPT / Manual Traction on an adjusted region use their w/CMT choice. */
  pairWithCmt?: boolean;
}): PlanSnippet[] {
  const { coverage, macroLibrary, context, decompVisitIndex } = input;
  const macroById =
    input.macroLibraryById ??
    new Map(macroLibrary.templates.map((template) => [template.id, template]));
  const createRunId = input.createRunId ?? createEncounterMacroRunId;

  const prepared: PlanSnippet[] = [];
  const planMacroOrder = new Map(
    groupMacrosByFolder(macroLibrary.templates.filter((t) => t.section === "plan"))
      .flatMap((group) => group.macros)
      .map((macro, index) => [macro.id, index]),
  );
  const orderedRegions = [...coverage.regions].sort((a, b) => {
    const ai = planMacroOrder.has(a.macroId)
      ? (planMacroOrder.get(a.macroId) as number)
      : Number.MAX_SAFE_INTEGER;
    const bi = planMacroOrder.has(b.macroId)
      ? (planMacroOrder.get(b.macroId) as number)
      : Number.MAX_SAFE_INTEGER;
    return ai - bi;
  });

  const decompConfig = coverage.plan.decompression;
  const decompRegion = orderedRegions.find((r) => {
    const m = macroById.get(r.macroId);
    return m ? isDecompressionMacroName(m.buttonName) : false;
  });
  let decompWeight: number | null = null;
  if (decompConfig && decompRegion) {
    decompWeight = computeDecompressionWeight(decompConfig, decompVisitIndex);
  }

  for (const region of orderedRegions) {
    const macro = macroById.get(region.macroId);
    if (!macro || !macro.active) continue;
    let fillRegion = region;
    if (input.pairWithCmt && !input.holdAdjustments) {
      const q = macro.questions.find((qq) => qq.linksCharges) ?? macro.questions.find((qq) => (qq.options?.length ?? 0) > 0);
      if (q) {
        fillRegion = pairTreatmentsWithCmt(region, { name: macro.buttonName, options: q.options ?? [], optionCharges: q.optionCharges }).region;
      }
    }
    const fillGroups = planRegionFillGroups(fillRegion, macro.questions);
    for (const group of fillGroups) {
      const answers: MacroAnswerMap = { ...group.answers };
      if (decompRegion && region.macroId === decompRegion.macroId) {
        const weightQ = macro.questions.find((q) => /weight/i.test(q.label));
        const cyclesQ = macro.questions.find((q) => /cycle/i.test(q.label));
        if (weightQ && decompWeight != null) {
          answers[weightQ.id] = [String(Math.round(decompWeight * 100) / 100)];
        }
        if (cyclesQ && decompConfig?.cycles?.trim()) {
          answers[cyclesQ.id] = [decompConfig.cycles.trim()];
        }
      }
      if (input.holdAdjustments) {
        let hadPicks = false;
        let keptPicks = false;
        for (const q of macro.questions) {
          const answer = answers[q.id];
          if (!q.linksCharges || !answer) continue;
          const picks = Array.isArray(answer) ? answer : [answer];
          const kept = withoutAdjustmentPicks(picks, q);
          if (picks.length) hadPicks = true;
          if (kept.length) keptPicks = true;
          answers[q.id] = Array.isArray(answer) ? kept : (kept[0] ?? "");
        }
        // The region had nothing but adjustments: no empty "Cervical:" line.
        if (hadPicks && !keptPicks) continue;
      }
      const snippetId = createRunId();
      const rendered = renderMacroTemplateWithPromptSpans(
        macro.body,
        answers,
        context,
        snippetId,
      );
      const html = stripBlankWrappers(
        group.isBilateral
          ? group.writeBilateralWord
            ? pluralizeRegionInHtml(rendered, macro.buttonName)
            : removeEmptyPromptSpan(
                pluralizeRegionInHtml(rendered, macro.buttonName),
                group.lateralityQuestionId ?? "",
              )
          : rendered,
      );
      if (!html) continue;
      prepared.push({ snippetId, macro, answers, html });
    }
  }
  return prepared;
}

/**
 * Mirrors the charge reconciler: a snippet yields a charge when a picked
 * answer on a charge-linked question maps to a procedure code.
 */
export function snippetsProduceCharges(
  snippets: ReadonlyArray<{ macro: MacroTemplate; answers: MacroAnswerMap }>,
): boolean {
  return snippets.some(({ macro, answers }) =>
    macro.questions.some((q) => {
      if (!q.linksCharges || !q.optionCharges) return false;
      const answer = answers[q.id];
      const picks = Array.isArray(answer) ? answer : answer ? [answer] : [];
      return picks.some((pick) => {
        const link = q.optionCharges?.[pick];
        return Boolean(link?.procedureCode && link?.name);
      });
    }),
  );
}

/**
 * Append rendered Plan snippets to existing Plan HTML using the exact same
 * block-normalization and decompression inline chaining rules as
 * use-encounter-notes.ts appendSoapSection.
 */
export function appendPlanSnippetsToSoap(
  snippets: readonly PlanSnippet[],
  existingPlanHtml = "",
): { planHtml: string; planMacroRuns: EncounterMacroRunRecord[] } {
  let planHtml = normalizeEditorBlocks(existingPlanHtml);
  const planMacroRuns: EncounterMacroRunRecord[] = [];
  snippets.forEach(({ snippetId, macro, answers, html }, index) => {
    const trimmedSnippet = normalizeEditorBlocks(html);
    if (trimmedSnippet) {
      const inlineWithPrevious =
        index > 0 &&
        isDecompressionMacroName(macro.buttonName) &&
        isDecompressionMacroName(snippets[index - 1].macro.buttonName);
      const chained =
        planHtml && inlineWithPrevious
          ? appendInlineToLastBlock(planHtml, trimmedSnippet, {
              unwrapBlockquotes: isSecondRegionDecompressionMacroName(macro.buttonName),
            })
          : null;
      const composed = chained ?? (planHtml ? `${planHtml}${trimmedSnippet}` : trimmedSnippet);
      planHtml = collapseMirroredHtml(normalizeEditorBlocks(composed));
    }
    const stamp = new Date().toISOString();
    planMacroRuns.push({
      id: snippetId,
      section: "plan",
      macroId: macro.id,
      macroName: macro.buttonName,
      body: macro.body,
      answers: { ...answers },
      generatedText: html,
      createdAt: stamp,
      updatedAt: stamp,
    });
  });
  return { planHtml, planMacroRuns };
}

/**
 * Pure equivalent of use-encounter-notes.ts reconcileLinkedCharges so MCP-filled
 * encounters produce the exact same CPT charges and effective-date prices.
 */
export function reconcileLinkedChargesPure(input: {
  existingCharges: readonly EncounterChargeEntry[];
  macroRuns: readonly EncounterMacroRunRecord[];
  macroLibraryById: Map<string, MacroTemplate>;
  visitDateUs: string;
  priceSchedules: PriceScheduleConfig;
  billingLibrary: Pick<BillingMacroLibraryConfig, "treatments">;
  createChargeId?: () => string;
}): { charges: EncounterChargeEntry[]; added: string[]; removed: string[] } {
  const {
    existingCharges,
    macroRuns,
    macroLibraryById,
    visitDateUs,
    priceSchedules,
    billingLibrary,
  } = input;
  const createChargeId = input.createChargeId ?? createEncounterChargeId;
  const added: string[] = [];
  const removed: string[] = [];

  const expected = new Map<string, { link: MacroLinkedCharge; firstRunId: string }>();
  for (const run of macroRuns) {
    const macro = macroLibraryById.get(run.macroId);
    if (!macro) continue;
    for (const question of macro.questions) {
      if (!question.linksCharges || !question.optionCharges) continue;
      const answer = run.answers[question.id];
      const picks = Array.isArray(answer) ? answer : answer ? [answer] : [];
      for (const pick of picks) {
        const link = question.optionCharges[pick];
        if (!link?.procedureCode || !link?.name) continue;
        const code = link.procedureCode.toUpperCase();
        if (!expected.has(code)) {
          expected.set(code, {
            link: { ...link, procedureCode: code },
            firstRunId: run.id,
          });
        }
      }
    }
  }

  const nextCharges: EncounterChargeEntry[] = [];
  const adopted = new Set<string>();
  const emittedCodes = new Set<string>();
  for (const charge of existingCharges) {
    const code = charge.procedureCode.toUpperCase();
    const match = expected.get(code);
    if (match) {
      if (adopted.has(code)) continue;
      adopted.add(code);
      emittedCodes.add(code);
      nextCharges.push(
        charge.linkedMacroRunId ? charge : { ...charge, linkedMacroRunId: match.firstRunId },
      );
      continue;
    }
    if (charge.linkedMacroRunId) {
      removed.push(charge.name);
      continue;
    }
    if (emittedCodes.has(code)) continue;
    emittedCodes.add(code);
    nextCharges.push(charge);
  }

  const hasSchedules = priceSchedules.schedules.length > 0;
  for (const [code, { link, firstRunId }] of expected) {
    if (adopted.has(code)) continue;
    const linkPrice = Math.max(0, Number(link.unitPrice) || 0);
    nextCharges.push({
      id: createChargeId(),
      linkedMacroRunId: firstRunId,
      name: link.name,
      procedureCode: code,
      unitPrice: hasSchedules
        ? priceForMacroOptionCharge(code, visitDateUs, linkPrice, billingLibrary, priceSchedules)
        : linkPrice,
      units: 1,
    });
    added.push(link.name);
  }

  return { charges: nextCharges, added, removed };
}

/**
 * Copy S, O, A sections from a source encounter with freshly rewritten
 * data-macro-run-id attributes and cloned macro runs (exact parity with
 * encounter-workspace.tsx fillTreatmentPlan).
 */
/**
 * NoteGoat's exact Copy SOAP Objective filter for carrying an exam (New
 * Patient / Initial Exam or Re-Exam) into a regular Office Visit: keeps each
 * region's Musculature, plus a region's Range of Motion only when that region
 * has no Musculature (e.g. Ankle Range of Motion), and leaves out Neuro, ROM
 * of regions with Musculature, Orthopedic Assessment, Exam and Vitals —
 * exactly as Copy SOAP / copyForwardSoap do, using the office's
 * npObjectiveTrim setting. Returns the source Objective unchanged for every
 * other case (setting off, non-exam source, exam target, or nothing matched).
 */
export function filterObjectiveForFillTarget(
  objectiveHtml: string,
  sourceAppointmentType: string | null | undefined,
  targetAppointmentType: string | null | undefined,
  npObjectiveTrim: NpObjectiveTrimConfig | null | undefined,
): { html: string; trimmed: boolean } {
  const npTrim = npObjectiveTrim ?? null;
  if (
    !npTrim ||
    !shouldTrimExamObjective(sourceAppointmentType ?? "", targetAppointmentType ?? "", npTrim)
  ) {
    return { html: objectiveHtml, trimmed: false };
  }
  const trimmed = trimNpObjective(objectiveHtml, npTrim);
  if (!trimmed) return { html: objectiveHtml, trimmed: false };
  return { html: trimmed, trimmed: true };
}

export interface CopySourceSoaOptions {
  /** Source encounter's appointment type (exam vs regular visit). */
  sourceAppointmentType?: string | null;
  /** Target Office Visit's appointment type. */
  targetAppointmentType?: string | null;
  /** Office setting macroLibrary.saltDefaults.npObjectiveTrim. */
  npObjectiveTrim?: NpObjectiveTrimConfig | null;
  /**
   * Office macro library. When given, a regular Office Visit whose copied
   * Assessment is an exam-only / imaging Assessment (No Further Imaging, MRI
   * Necessary, MRI Review, ...) gets the office's Progress Assessment macro
   * ("Progress slow but steady.") instead.
   */
  macroLibrary?: MacroLibraryConfig | null;
}

export function copySourceSoaSections(
  sourceSoap: Record<EncounterSection, string>,
  sourceMacroRuns: readonly EncounterMacroRunRecord[],
  options?: CopySourceSoaOptions,
): {
  soap: Pick<Record<EncounterSection, string>, "subjective" | "objective" | "assessment">;
  macroRuns: EncounterMacroRunRecord[];
  /** True when the Assessment was switched to the Progress macro. */
  assessmentProgress: boolean;
} {
  const soap = { subjective: "", objective: "", assessment: "" };
  const macroRuns: EncounterMacroRunRecord[] = [];
  for (const section of ["subjective", "objective", "assessment"] as const) {
    let sourceText = (sourceSoap[section] ?? "").trim();
    if (!sourceText) continue;
    let trimmedObjective = false;
    if (section === "objective" && options) {
      const filtered = filterObjectiveForFillTarget(
        sourceText,
        options.sourceAppointmentType,
        options.targetAppointmentType,
        options.npObjectiveTrim,
      );
      sourceText = filtered.html;
      trimmedObjective = filtered.trimmed;
      if (trimmedObjective) noteTitsRule("NOTE-03");
    }
    const rewritten = rewriteMacroRunIds(sourceText);
    // Same final pass Copy SOAP runs on a trimmed Objective.
    const html = trimmedObjective ? normalizeCarriedObjective(rewritten.html) : rewritten.html;
    const idMap = rewritten.idMap;
    soap[section] = html;
    idMap.forEach((newRunId, oldRunId) => {
      const run = sourceMacroRuns.find((entry) => entry.id === oldRunId);
      if (!run) return;
      const stamp = new Date().toISOString();
      macroRuns.push({
        id: newRunId,
        section,
        macroId: run.macroId,
        macroName: run.macroName,
        body: run.body,
        answers: { ...run.answers },
        generatedText: run.generatedText.replace(
          new RegExp(`data-macro-run-id=["']${oldRunId}["']`, "g"),
          `data-macro-run-id="${newRunId}"`,
        ),
        createdAt: run.createdAt || stamp,
        updatedAt: stamp,
      });
    });
  }
  let assessmentProgress = false;
  if (
    options &&
    options.macroLibrary !== undefined &&
    soap.assessment &&
    shouldUseProgressAssessment(soap.assessment, options.targetAppointmentType)
  ) {
    const progress = buildProgressAssessment(options.macroLibrary);
    soap.assessment = progress.html;
    for (let i = macroRuns.length - 1; i >= 0; i--) {
      if (macroRuns[i].section === "assessment") macroRuns.splice(i, 1);
    }
    macroRuns.push(progress.run);
    assessmentProgress = true;
    noteTitsRule("NOTE-04");
  }
  return { soap, macroRuns, assessmentProgress };
}

// ============================================================================
// Treatment Plan Catalog (exact regions, modalities & weekday metadata)
// ============================================================================

export interface TreatmentPlanCatalogRegion {
  macro_id: string;
  name: string;
  is_decompression: boolean;
  treatments_label: string;
  modalities: string[];
  other_questions: Array<{
    id: string;
    label: string;
    options: string[];
  }>;
}

export interface TreatmentPlanCatalog {
  weekdays: readonly string[];
  plan_overrides_salt: boolean;
  regions: TreatmentPlanCatalogRegion[];
  all_modalities: string[];
}

/** Read-only catalog listing, in the same order as the Treatment Plan UI. */
export function displayTreatmentPlanCatalog(catalog: TreatmentPlanCatalog): TreatmentPlanCatalog {
  return {
    ...catalog,
    regions: catalog.regions.map((region) =>
      region.is_decompression
        ? { ...region, modalities: orderDecompressionSegments(region.modalities) }
        : region,
    ),
  };
}

export function buildTreatmentPlanCatalog(
  macroLibrary: MacroLibraryConfig,
  settings: TreatmentPlanSettings,
): TreatmentPlanCatalog {
  const activePlanMacros = groupMacrosByFolder(
    macroLibrary.templates.filter((t) => t.section === "plan" && t.active),
  ).flatMap((group) => group.macros);

  const byId = new Map(macroLibrary.templates.map((m) => [m.id, m]));
  const orderedMacros: MacroTemplate[] = [];
  if (settings.regionMacroIds.length > 0) {
    for (const id of settings.regionMacroIds) {
      const macro = byId.get(id);
      if (macro && macro.active) orderedMacros.push(macro);
    }
  } else {
    orderedMacros.push(...activePlanMacros);
  }

  const allModalities = new Set<string>();
  const regions: TreatmentPlanCatalogRegion[] = orderedMacros.map((macro) => {
    const treatmentsQuestion =
      macro.questions.find((qq) => qq.linksCharges) ??
      macro.questions.find((qq) => (qq.options?.length ?? 0) > 0);
    const otherQuestions = macro.questions
      .filter((qq) => qq.id !== treatmentsQuestion?.id && (qq.options?.length ?? 0) > 0)
      .map((qq) => ({
        id: qq.id,
        label: qq.label,
        options: [...(qq.options ?? [])],
      }));
    const modalities = [...(treatmentsQuestion?.options ?? [])];
    for (const mod of modalities) allModalities.add(mod);
    const isDecomp = isDecompressionMacroName(macro.buttonName);
    return {
      macro_id: macro.id,
      name: macro.buttonName,
      is_decompression: isDecomp,
      treatments_label:
        (treatmentsQuestion?.label ?? "").trim() || (isDecomp ? "Region" : "Treatments Performed"),
      modalities,
      other_questions: otherQuestions,
    };
  });

  return {
    weekdays: [...WEEKDAY_SHORT_NAMES],
    plan_overrides_salt: settings.planOverridesSalt,
    regions,
    all_modalities: Array.from(allModalities),
  };
}

// ============================================================================
// Block Detection (regular office visits between exams)
// ============================================================================

export interface BlockEncounterLike {
  id: string;
  encounter_date: string;
  appointment_type: string;
  signed: boolean;
  start_time?: string;
}

export interface BlockAppointmentLike {
  id: string;
  date: string;
  appointment_type: string;
  status: string;
  start_time?: string;
  provider?: string;
}

export interface TreatmentPlanBlockVisit {
  date: string;
  weekday: string;
  appointment_id: string | null;
  appointment_type: string;
  status: string;
  attended: boolean;
  encounter_id: string | null;
  has_encounter: boolean;
  signed: boolean;
}

export interface TreatmentPlanBlock {
  block_index: number;
  start_date: string;
  end_date: string;
  after_exam_date: string | null;
  after_exam_type: string | null;
  before_exam_date: string | null;
  before_exam_type: string | null;
  source_encounter_id: string | null;
  visit_count: number;
  visit_dates: TreatmentPlanBlockVisit[];
  weekdays_present: string[];
  has_overlapping_plan: boolean;
  overlapping_plan_ids: string[];
}

export function isAttendedStatus(status: string): boolean {
  const s = status.trim().toLowerCase();
  return s === "check in" || s === "checked in" || s === "check out" || s === "checked out";
}

export function isInactiveStatus(status: string): boolean {
  const s = status.trim().toLowerCase();
  return s === "canceled" || s === "cancelled" || s === "no show" || s === "no-show";
}

export function normalizeFillVisitStatus(status: string): FillVisitStatus {
  const s = status.trim().toLowerCase();
  if (s === "check in" || s === "checked in") return "Check In";
  if (s === "check out" || s === "checked out") return "Check Out";
  if (s === "canceled" || s === "cancelled") return "Canceled";
  if (s === "no show" || s === "no-show") return "No Show";
  return status;
}

function isExamVisitType(appointmentType: string): boolean {
  const kind = classifyVisitKind(appointmentType);
  return kind !== "regular_visit" || FILL_OPTIONAL_TYPE.test(appointmentType);
}

function rangesOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  const a1 = dateKey(aStart);
  const a2 = dateKey(aEnd);
  const b1 = dateKey(bStart);
  const b2 = dateKey(bEnd);
  if (a1 == null || a2 == null || b1 == null || b2 == null) return false;
  return a1 <= b2 && b1 <= a2;
}

/**
 * Automatically detect each block of regular office visits between exams
 * (e.g. Initial Exam -> Re-Exam 1, Re-Exam 1 -> Re-Exam 2, Re-Exam 2 -> Discharge).
 * Excludes Canceled / No Show appointments and counts Checked In as attended.
 */
export function detectTreatmentPlanBlocks(input: {
  encounters: readonly BlockEncounterLike[];
  appointments: readonly BlockAppointmentLike[];
  plans: readonly TreatmentPlan[];
}): TreatmentPlanBlock[] {
  type MergedVisit = {
    dateUs: string;
    key: number;
    weekdayIndex: number;
    weekday: string;
    startTime: string;
    appointmentId: string | null;
    appointmentType: string;
    status: string;
    attended: boolean;
    encounterId: string | null;
    signed: boolean;
    isExam: boolean;
  };

  const activeAppts = input.appointments.filter((a) => !isInactiveStatus(a.status));
  const usedEncIds = new Set<string>();
  const merged: MergedVisit[] = [];

  for (const a of activeAppts) {
    const dateUs = toUsDateString(a.date) || a.date;
    const key = dateKey(dateUs);
    if (key == null) continue;
    const matchedEnc =
      input.encounters.find(
        (e) =>
          !usedEncIds.has(e.id) &&
          toUsDateString(e.encounter_date) === dateUs &&
          e.appointment_type.toLowerCase() === a.appointment_type.toLowerCase(),
      ) ??
      input.encounters.find(
        (e) => !usedEncIds.has(e.id) && toUsDateString(e.encounter_date) === dateUs,
      ) ??
      null;
    if (matchedEnc) usedEncIds.add(matchedEnc.id);
    const d = parseUsDateLocal(dateUs);
    const weekdayIndex = d ? d.getDay() : 0;
    const apptType = matchedEnc?.appointment_type || a.appointment_type;
    merged.push({
      dateUs,
      key,
      weekdayIndex,
      weekday: WEEKDAY_SHORT_NAMES[weekdayIndex],
      startTime: a.start_time || matchedEnc?.start_time || "",
      appointmentId: a.id,
      appointmentType: apptType,
      status: a.status,
      attended: isAttendedStatus(a.status) || Boolean(matchedEnc),
      encounterId: matchedEnc?.id ?? null,
      signed: Boolean(matchedEnc?.signed),
      isExam: isExamVisitType(apptType),
    });
  }

  // Include encounters that have no matching appointment row.
  for (const e of input.encounters) {
    if (usedEncIds.has(e.id)) continue;
    const dateUs = toUsDateString(e.encounter_date) || e.encounter_date;
    const key = dateKey(dateUs);
    if (key == null) continue;
    const d = parseUsDateLocal(dateUs);
    const weekdayIndex = d ? d.getDay() : 0;
    merged.push({
      dateUs,
      key,
      weekdayIndex,
      weekday: WEEKDAY_SHORT_NAMES[weekdayIndex],
      startTime: e.start_time || "",
      appointmentId: null,
      appointmentType: e.appointment_type,
      status: e.signed ? "Check Out" : "Check In",
      attended: true,
      encounterId: e.id,
      signed: e.signed,
      isExam: isExamVisitType(e.appointment_type),
    });
  }

  merged.sort((a, b) => a.key - b.key || a.startTime.localeCompare(b.startTime));

  const blocks: TreatmentPlanBlock[] = [];
  let lastExam: MergedVisit | null = null;
  let currentVisits: MergedVisit[] = [];

  const flushBlock = (nextExam: MergedVisit | null) => {
    if (!currentVisits.length) return;
    const startDate = currentVisits[0].dateUs;
    const endDate = currentVisits[currentVisits.length - 1].dateUs;
    const weekdaySet = new Set<number>();
    for (const v of currentVisits) weekdaySet.add(v.weekdayIndex);
    const weekdaysPresent = Array.from(weekdaySet)
      .sort((a, b) => a - b)
      .map((w) => WEEKDAY_SHORT_NAMES[w]);

    const overlappingPlanIds = input.plans
      .filter((p) => p.active && rangesOverlap(p.startDate, p.endDate, startDate, endDate))
      .map((p) => p.id);

    blocks.push({
      block_index: blocks.length + 1,
      start_date: startDate,
      end_date: endDate,
      after_exam_date: lastExam?.dateUs ?? null,
      after_exam_type: lastExam?.appointmentType ?? null,
      before_exam_date: nextExam?.dateUs ?? null,
      before_exam_type: nextExam?.appointmentType ?? null,
      source_encounter_id: lastExam?.encounterId ?? null,
      visit_count: currentVisits.length,
      visit_dates: currentVisits.map((v) => ({
        date: v.dateUs,
        weekday: v.weekday,
        appointment_id: v.appointmentId,
        appointment_type: v.appointmentType,
        status: v.status,
        attended: v.attended,
        encounter_id: v.encounterId,
        has_encounter: Boolean(v.encounterId),
        signed: v.signed,
      })),
      weekdays_present: weekdaysPresent,
      has_overlapping_plan: overlappingPlanIds.length > 0,
      overlapping_plan_ids: overlappingPlanIds,
    });
    currentVisits = [];
  };

  for (const visit of merged) {
    if (visit.isExam) {
      flushBlock(visit);
      lastExam = visit;
    } else {
      currentVisits.push(visit);
    }
  }
  flushBlock(null);

  return blocks;
}

// ============================================================================
// Dry-run & Fill Visit Planner (exact parity with encounter-workspace.tsx)
// ============================================================================

export type FillSkipReasonCode =
  | "already_signed"
  | "already_checked_out"
  | "not_eligible_visit_type"
  | "outside_plan_weekdays"
  | "not_checked_in"
  | "canceled_or_no_show"
  | "past_visit_has_note"
  | "on_or_before_source"
  | "duplicate_same_day";

export interface PlannedFillVisit {
  action: "create" | "update" | "skip";
  date: string;
  date_iso: string;
  weekday: string;
  appointment_id: string | null;
  appointment_type: string;
  status: string;
  provider: string;
  start_time: string;
  encounter_id: string | null;
  past_visit: boolean;
  reason_code?: FillSkipReasonCode;
  reason: string;
  regions?: string[];
  modalities?: string[];
}

export function planFillVisitsForBlock(input: {
  plan: TreatmentPlan;
  sourceDateUs: string;
  todayIso: string;
  appointments: readonly BlockAppointmentLike[];
  encounters: readonly BlockEncounterLike[];
  macroLibrary: MacroLibraryConfig;
}): PlannedFillVisit[] {
  const startIso = usDateToIso(input.plan.startDate);
  const endIso = usDateToIso(input.plan.endDate);
  const sourceIso = usDateToIso(input.sourceDateUs);
  if (!startIso || !endIso || !sourceIso) return [];

  const macroById = new Map(input.macroLibrary.templates.map((m) => [m.id, m]));
  const claimedDayType = new Set<string>();
  const out: PlannedFillVisit[] = [];

  const inRangeAppts = input.appointments
    .filter((a) => {
      const iso = usDateToIso(a.date);
      return Boolean(iso && iso >= startIso && iso <= endIso);
    })
    .sort((a, b) => usDateToIso(a.date).localeCompare(usDateToIso(b.date)) || (a.start_time ?? "").localeCompare(b.start_time ?? ""));

  const matchedEncIds = new Set<string>();

  for (const a of inRangeAppts) {
    const dateIso = usDateToIso(a.date);
    const dateUs = toUsDateString(dateIso);
    const d = parseUsDateLocal(dateUs);
    const weekdayIndex = d ? d.getDay() : 0;
    const weekday = WEEKDAY_SHORT_NAMES[weekdayIndex];

    const existing =
      input.encounters.find(
        (e) =>
          toUsDateString(e.encounter_date) === dateUs &&
          e.appointment_type.toLowerCase() === a.appointment_type.toLowerCase(),
      ) ??
      input.encounters.find((e) => toUsDateString(e.encounter_date) === dateUs) ??
      null;
    if (existing) matchedEncIds.add(existing.id);

    const base = {
      date: dateUs,
      date_iso: dateIso,
      weekday,
      appointment_id: a.id,
      appointment_type: a.appointment_type,
      status: a.status,
      provider: a.provider ?? "",
      start_time: a.start_time ?? "",
      encounter_id: existing?.id ?? null,
    };

    if (FILL_OPTIONAL_TYPE.test(a.appointment_type)) {
      out.push({
        ...base,
        action: "skip",
        past_visit: dateIso < input.todayIso,
        reason_code: "not_eligible_visit_type",
        reason: `Exam/non-regular visit (${a.appointment_type}) — Fill Treatment Plan skips exams`,
      });
      continue;
    }

    const normalizedStatus = normalizeFillVisitStatus(a.status);
    const decision = decideFillVisit({
      dateIso,
      sourceIso,
      todayIso: input.todayIso,
      status: normalizedStatus,
      note: existing ? { signed: Boolean(existing.signed) } : null,
    });

    if (!decision) {
      out.push({
        ...base,
        action: "skip",
        past_visit: dateIso < input.todayIso,
        reason_code: "on_or_before_source",
        reason: `On or before source encounter (${input.sourceDateUs})`,
      });
      continue;
    }

    if (decision.action === "skip") {
      let reasonCode: FillSkipReasonCode = "not_checked_in";
      if (existing?.signed) reasonCode = "already_signed";
      else if (decision.kind === "done") reasonCode = "already_checked_out";
      else if (decision.kind === "inactive") reasonCode = "canceled_or_no_show";
      else if (decision.kind === "past") reasonCode = "past_visit_has_note";
      else if (decision.kind === "notCheckedIn") reasonCode = "not_checked_in";
      out.push({
        ...base,
        action: "skip",
        past_visit: dateIso < input.todayIso,
        reason_code: reasonCode,
        reason: decision.reason,
      });
      continue;
    }

    const dayTypeKey = `${dateIso}|${a.appointment_type.toLowerCase()}`;
    if (claimedDayType.has(dayTypeKey)) {
      out.push({
        ...base,
        action: "skip",
        past_visit: dateIso < input.todayIso,
        reason_code: "duplicate_same_day",
        reason: "Second visit of this type the same day",
      });
      continue;
    }
    claimedDayType.add(dayTypeKey);

    const regions = planRegionsForWeekday(input.plan, weekdayIndex);
    if (!regions.length) {
      out.push({
        ...base,
        action: "skip",
        past_visit: dateIso < input.todayIso,
        reason_code: "outside_plan_weekdays",
        reason: `No treatment plan configured for ${weekday}`,
      });
      continue;
    }

    const regionNames = regions
      .map((r) => macroById.get(r.macroId)?.buttonName || r.macroId)
      .filter(Boolean);
    const modalities = Array.from(
      new Set(
        regions.flatMap((r) => [
          ...r.treatments,
          ...(r.sideTreatments?.left ?? []),
          ...(r.sideTreatments?.right ?? []),
        ]),
      ),
    );

    if (decision.action === "refresh" && existing) {
      if (existing.signed) {
        out.push({
          ...base,
          action: "skip",
          past_visit: dateIso < input.todayIso,
          reason_code: "already_signed",
          reason: "Note is closed — that day is done",
        });
        continue;
      }
      out.push({
        ...base,
        action: "update",
        past_visit: false,
        reason: "Open note on Checked In visit — refresh S/O/A from source and apply plan",
        regions: regionNames,
        modalities,
      });
      continue;
    }

    out.push({
      ...base,
      action: "create",
      past_visit: decision.action === "fillPast",
      reason:
        decision.action === "fillPast"
          ? "Past attended visit with no note — create and fill from treatment plan"
          : "Checked In visit with no note — create and fill from treatment plan",
      regions: regionNames,
      modalities,
    });
  }

  return out;
}

export function formatTreatmentPlanSummary(
  plan: TreatmentPlan,
  macroLibrary: MacroLibraryConfig,
): Record<string, unknown> {
  const byId = new Map(macroLibrary.templates.map((m) => [m.id, m]));
  const daysSummary: Record<string, Array<Record<string, unknown>>> = {};
  for (const [dayKey, regions] of Object.entries(plan.days)) {
    const idx = Number(dayKey);
    const label = WEEKDAY_SHORT_NAMES[idx] ?? dayKey;
    if (!Array.isArray(regions) || !regions.length) continue;
    daysSummary[label] = regions.map((r) => ({
      macro_id: r.macroId,
      region: byId.get(r.macroId)?.buttonName ?? r.macroId,
      modalities: [...r.treatments],
      ...(r.sideTreatments
        ? { side_treatments: { left: [...r.sideTreatments.left], right: [...r.sideTreatments.right] } }
        : {}),
      ...(r.answers && Object.keys(r.answers).length ? { answers: r.answers } : {}),
    }));
  }
  return {
    plan_id: plan.id,
    start_date: plan.startDate,
    end_date: plan.endDate,
    active: plan.active,
    days: daysSummary,
    ...(plan.decompression
      ? {
          decompression: {
            start_weight: plan.decompression.startWeight,
            increase: plan.decompression.increase,
            cycles: plan.decompression.cycles,
            ...(plan.decompression.maxWeight ? { max_weight: plan.decompression.maxWeight } : {}),
            ...(plan.decompression.region
              ? {
                  region:
                    byId.get(plan.decompression.region.macroId)?.buttonName ??
                    plan.decompression.region.macroId,
                  treatments: plan.decompression.region.treatments,
                }
              : {}),
          },
        }
      : {}),
  };
}
