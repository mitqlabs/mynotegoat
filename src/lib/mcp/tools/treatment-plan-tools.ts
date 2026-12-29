/**
 * G.O.A.T.+ Treatment Plan + Fill Treatment Plan Fast-Path MCP Tools.
 *
 *   goat_apply_treatment_plan          Step 1 of 2 (preview, saves nothing):
 *                                      validates weekdays/regions/modalities
 *                                      against NoteGoat's exact Treatment Plan
 *                                      catalog, builds the Treatment Plan record,
 *                                      dry-runs NoteGoat's Fill Treatment Plan
 *                                      rules against visits in the block, and
 *                                      mints a compact HMAC-SHA256 confirm_token.
 *   goat_confirm_apply_treatment_plan  Step 2 of 2 (confirm):
 *                                      verifies confirm_token & state parity,
 *                                      saves to casemate.treatment-plans.v1 with
 *                                      3-try CAS retry & idempotency, and creates/
 *                                      updates every eligible unsigned office
 *                                      visit encounter in the block.
 *
 * Zero AI calls, zero service role. Never touches signed encounters.
 */
import { applyMriSentAssessment } from "@/lib/mcp/tits-mri-sent";
import { findShockwaveEmsConflict, shockwaveEmsPlanRefusal } from "@/lib/tits-shockwave-ems";
import {
  applyAutoTreatmentRules,
  AUTO_ADJ,
  isGenericAdjustment,
  offersAdjustmentChoices,
  type AutoTreatmentChange,
  type TreatmentChoices,
} from "@/lib/tits-auto-treatments";
import { z } from "zod";
import { normalizeBillingMacroLibrary } from "@/lib/billing-macros";
import { contentFingerprint } from "@/lib/encounter-copy-forward";
import { orderDecompressionSegments } from "@/lib/decompression-segments";
import { createEncounterId, encounterSections, type EncounterMacroRunRecord } from "@/lib/encounter-notes";
import { normalizeMacroLibrary, type MacroLibraryConfig, type MacroRenderContext } from "@/lib/macro-templates";
import { dateKey, normalizePriceSchedules, toUsDateString } from "@/lib/price-schedules";
import {
  appendPlanSnippetsToSoap,
  buildPlanSnippetsFromCoverage,
  buildTreatmentPlanCatalog,
  copySourceSoaSections,
  countPriorEncountersInPlanRange,
  formatTreatmentPlanSummary,
  parseWeekdayInput,
  planFillVisitsForBlock,
  reconcileLinkedChargesPure,
  resolvePlanCoverageForDate,
  WEEKDAY_FULL_NAMES,
  WEEKDAY_SHORT_NAMES,
  type PlannedFillVisit,
  type TreatmentPlanCatalog,
} from "@/lib/treatment-plan-fill";
import {
  normalizeTreatmentPlanSettings,
  STORAGE_KEY_TREATMENT_PLAN_SETTINGS,
} from "@/lib/treatment-plan-settings";
import {
  copyPlanDayRegions,
  createTreatmentPlanId,
  STORAGE_KEY_TREATMENT_PLANS,
  type DecompressionProgression,
  type TreatmentPlan,
  type TreatmentPlansByPatient,
  type WeekdayRegion,
} from "@/lib/treatment-plans";
import { CONFIRM_TTL_MS, TOKEN_REFUSAL, mintConfirmToken, openConfirmToken } from "@/lib/mcp/confirm-token";
import { loadKv, loadPatients } from "@/lib/mcp/data";
import type { EncounterFullRow, EncounterInsertRow } from "@/lib/mcp/encounter-writer";
import type { PatientRowLite } from "@/lib/mcp/reader";
import { MISSING_PATIENT, patientArgOf, patientLookupShape } from "@/lib/mcp/tools/patient-arg";
import { patientSummary } from "@/lib/mcp/tools/read-tools";
import { pickCase } from "@/lib/mcp/tools/referral-write-tools";
import { encounterWriteGate } from "@/lib/mcp/tools/report-fast-path-tools";
import { displayName, isoDateInZone, parseDateInput, type ToolDef, type ToolResult } from "@/lib/mcp/tools/shared";

const SAVE_TRIES = 3;
const CANT_READ = "G.O.A.T. couldn't read NoteGoat just now. Nothing was saved. Please try again.";
const MACRO_LIBRARY_KEY = "casemate.macro-library.v1";
const BILLING_MACROS_KEY = "casemate.billing-macros.v1";
const PRICE_SCHEDULES_KEY = "casemate.price-schedules.v1";

const tpPatientLookupShape = {
  ...patientLookupShape,
  patient_name: z.string().trim().min(1).max(120).optional().describe("Same as patient: a patient name."),
  dob: z.string().trim().min(1).max(40).optional().describe("Optional DOB to disambiguate patients with the same name."),
  date_of_loss: z.string().trim().min(1).max(40).optional().describe("Optional Date of Loss to disambiguate cases."),
};

function tpPatientArgOf(args: Record<string, unknown>): string {
  const base = patientArgOf(args);
  if (base) return base;
  return typeof args.patient_name === "string" ? args.patient_name.trim() : "";
}

function normKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function hasAnySoaText(enc: Pick<EncounterFullRow, "soap">): boolean {
  return (["subjective", "objective", "assessment"] as const).some(
    (section) => (enc.soap[section] ?? "").trim().length > 0,
  );
}

function buildRenderContext(patient: PatientRowLite, visitDateUs: string): MacroRenderContext {
  const full = displayName(patient.full_name);
  const parts = full.split(/\s+/).filter(Boolean);
  const first = parts[0] ?? "";
  const last = parts.length > 1 ? parts[parts.length - 1] : "";
  const sex = (patient.sex ?? "").trim().toLowerCase();
  const heShe = sex === "male" ? "he" : sex === "female" ? "she" : full;
  const himHer = sex === "male" ? "him" : sex === "female" ? "her" : full;
  const hisHer = sex === "male" ? "his" : sex === "female" ? "her" : `${full}'s`;
  const title = sex === "male" ? "Mr." : sex === "female" ? "Ms." : "";
  return {
    FIRST_NAME: first,
    LAST_NAME: last,
    FULL_NAME: full,
    DOB: toUsDateString(patient.dob ?? ""),
    INJURY_DATE: toUsDateString(patient.date_of_loss ?? ""),
    ATTORNEY: patient.attorney ?? "",
    SEX: patient.sex ?? "",
    HE_SHE: heShe,
    HIM_HER: himHer,
    HIS_HER: hisHer,
    MR_MRS_MS_LAST_NAME: title && last ? `${title} ${last}` : full,
    MR_MRS_MS_FULL_NAME: title && full ? `${title} ${full}` : full,
    VISIT_DATE: visitDateUs,
  };
}

function stateFingerprint(input: {
  patientPlans: readonly TreatmentPlan[];
  sourceEncounter: EncounterFullRow | null;
  rangeEncounters: readonly EncounterFullRow[];
}): string {
  return contentFingerprint(
    JSON.stringify({
      plans: input.patientPlans.map((p) => ({
        id: p.id,
        start: p.startDate,
        end: p.endDate,
        active: p.active,
        updated: p.updatedAt,
        days: p.days,
        decomp: p.decompression ?? null,
      })),
      source: input.sourceEncounter
        ? { id: input.sourceEncounter.id, updated_at: input.sourceEncounter.updated_at }
        : null,
      encounters: input.rangeEncounters
        .map((e) => ({ id: e.id, date: e.encounter_date, signed: e.signed, updated_at: e.updated_at }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    }),
  );
}

// ---- Input schemas ----------------------------------------------------------

const modalitiesSchema = z
  .array(z.string().trim().min(1).max(80))
  .max(30)
  .default([])
  .describe("Modalities from this office's Treatment Plan catalog. Generic 'ADJ' / 'Adjustment' is accepted and auto-resolved (TREAT-08): ADJ (1-2) or ADJ (3-4) by how many of Cervical, Thoracic, Lumbar and Hip are adjusted that day, ADJ (Extremity) for every other region. TPT / Manual Traction on an adjusted region become TPT w/CMT / Manual Traction w/CMT (TREAT-07).");

const regionEntrySchema = z.object({
  region: z.string().trim().min(1).max(80).describe("Region name (e.g. 'Cervical', 'Lumbar') or Plan macro id."),
  modalities: modalitiesSchema,
  answers: z.record(z.string(), z.array(z.string())).optional(),
  side_treatments: z
    .object({
      left: modalitiesSchema,
      right: modalitiesSchema,
    })
    .optional(),
});

const dayShorthandSchema = z.object({
  regions: z.array(z.string().trim().min(1).max(80)).min(1).max(20),
  modalities: modalitiesSchema,
  answers: z.record(z.string(), z.array(z.string())).optional(),
});

const dayValueSchema = z.union([z.array(regionEntrySchema), dayShorthandSchema]);

const decompressionInputSchema = z.object({
  region: z.string().trim().min(1).max(80).optional(),
  segment: z.string().trim().min(1).max(80).optional(),
  program: z.string().trim().min(1).max(80).optional(),
  start_weight: z.string().trim().max(20).default(""),
  increase: z.string().trim().max(20).default(""),
  cycles: z.string().trim().max(20).default(""),
  max_weight: z.string().trim().max(20).optional(),
});

type DayValueInput = z.infer<typeof dayValueSchema>;
type DecompressionInput = z.infer<typeof decompressionInputSchema>;

function matchCatalogRegion(catalog: TreatmentPlanCatalog, query: string) {
  const exact = catalog.regions.find(
    (r) => r.macro_id === query || r.name.toLowerCase() === query.trim().toLowerCase(),
  );
  if (exact) return exact;
  const qk = normKey(query);
  return catalog.regions.find((r) => normKey(r.name) === qk) ?? null;
}

function matchCatalogOption(options: readonly string[], query: string): string | null {
  const exact = options.find((o) => o.toLowerCase() === query.trim().toLowerCase());
  if (exact) return exact;
  const qk = normKey(query);
  return options.find((o) => normKey(o) === qk) ?? null;
}

function buildValidatedPlanDays(input: {
  rawSchedule: Record<string, DayValueInput>;
  copyFromDay?: string;
  copyToDays?: string[];
  catalog: TreatmentPlanCatalog;
  choicesFor: (macroId: string) => TreatmentChoices | null;
}): { ok: true; days: Record<number, WeekdayRegion[]>; autoChanges: Array<AutoTreatmentChange & { day: string }> } | { ok: false; error: string } {
  let days: Record<number, WeekdayRegion[]> = {};
  const autoChanges: Array<AutoTreatmentChange & { day: string }> = [];
  const validRegionsList = input.catalog.regions.map((r) => r.name).join(", ") || "(none configured)";

  for (const [rawDay, dayVal] of Object.entries(input.rawSchedule)) {
    const weekday = parseWeekdayInput(rawDay);
    if (weekday === null) {
      return {
        ok: false,
        error: `Unrecognized weekday "${rawDay}". Use Sun, Mon, Tue, Wed, Thu, Fri, or Sat.`,
      };
    }

    const entries = Array.isArray(dayVal)
      ? dayVal
      : dayVal.regions.map((region) => ({
          region,
          modalities: dayVal.modalities,
          answers: dayVal.answers,
          side_treatments: undefined,
        }));

    const resolvedRegions: WeekdayRegion[] = [];
    for (const entry of entries) {
      const catRegion = matchCatalogRegion(input.catalog, entry.region);
      if (!catRegion) {
        return {
          ok: false,
          error: `Unrecognized body region "${entry.region}" on ${WEEKDAY_SHORT_NAMES[weekday]}. Valid NoteGoat regions for this office: ${validRegionsList}.`,
        };
      }

      const choices = input.choicesFor(catRegion.macro_id);
      const autoAdj = Boolean(choices && offersAdjustmentChoices(choices));
      const resolveMods = (mods: readonly string[]): { ok: true; list: string[] } | { ok: false; error: string } => {
        const out: string[] = [];
        for (const mod of mods) {
          // TREAT-08: a generic adjustment is resolved once the whole day is known.
          const matched = autoAdj && isGenericAdjustment(mod) ? AUTO_ADJ : matchCatalogOption(catRegion.modalities, mod);
          if (!matched) {
            return {
              ok: false,
              error: `Unrecognized modality "${mod}" for region "${catRegion.name}" on ${WEEKDAY_SHORT_NAMES[weekday]}. Valid modalities for ${catRegion.name}: ${catRegion.modalities.join(", ") || "(none)"}.`,
            };
          }
          if (!out.includes(matched)) out.push(matched);
        }
        return { ok: true, list: out };
      };

      const shared = resolveMods(entry.modalities ?? []);
      if (!shared.ok) return shared;

      let sideTreatments: { left: string[]; right: string[] } | undefined;
      if (entry.side_treatments) {
        const left = resolveMods(entry.side_treatments.left ?? []);
        if (!left.ok) return left;
        const right = resolveMods(entry.side_treatments.right ?? []);
        if (!right.ok) return right;
        if (left.list.length || right.list.length) {
          sideTreatments = { left: left.list, right: right.list };
        }
      }

      if (!shared.list.length && !sideTreatments) {
        return {
          ok: false,
          error: `Region "${catRegion.name}" on ${WEEKDAY_SHORT_NAMES[weekday]} has no modalities selected.`,
        };
      }

      const resolvedAnswers: Record<string, string[]> = {};
      if (entry.answers) {
        for (const [qKey, qVals] of Object.entries(entry.answers)) {
          const q = catRegion.other_questions.find(
            (oq) => oq.id === qKey || normKey(oq.label) === normKey(qKey),
          );
          if (!q) {
            return {
              ok: false,
              error: `Unrecognized question "${qKey}" for region "${catRegion.name}".`,
            };
          }
          const matchedVals: string[] = [];
          for (const v of qVals) {
            const mv = matchCatalogOption(q.options, v);
            if (!mv) {
              return {
                ok: false,
                error: `Unrecognized option "${v}" for "${q.label}" on "${catRegion.name}". Valid options: ${q.options.join(", ")}.`,
              };
            }
            if (!matchedVals.includes(mv)) matchedVals.push(mv);
          }
          if (matchedVals.length) resolvedAnswers[q.id] = matchedVals;
        }
      }

      resolvedRegions.push({
        macroId: catRegion.macro_id,
        treatments: shared.list,
        ...(Object.keys(resolvedAnswers).length ? { answers: resolvedAnswers } : {}),
        ...(sideTreatments ? { sideTreatments } : {}),
      });
    }

    if (resolvedRegions.length) {
      const auto = applyAutoTreatmentRules(resolvedRegions, input.choicesFor);
      if (!auto.ok) return { ok: false, error: `${WEEKDAY_SHORT_NAMES[weekday]}: ${auto.error}` };
      days[weekday] = auto.regions;
      for (const change of auto.changes) autoChanges.push({ day: WEEKDAY_SHORT_NAMES[weekday], ...change });
    }
  }

  if (input.copyFromDay || (input.copyToDays && input.copyToDays.length > 0)) {
    if (!input.copyFromDay || !input.copyToDays?.length) {
      return {
        ok: false,
        error: "Both copy_from_day and copy_to_days are required when copying one day to other days.",
      };
    }
    const fromIdx = parseWeekdayInput(input.copyFromDay);
    if (fromIdx === null) {
      return {
        ok: false,
        error: `Unrecognized copy_from_day "${input.copyFromDay}". Use Sun, Mon, Tue, Wed, Thu, Fri, or Sat.`,
      };
    }
    if (!days[fromIdx]?.length) {
      return {
        ok: false,
        error: `copy_from_day "${WEEKDAY_SHORT_NAMES[fromIdx]}" has no configured regions to copy.`,
      };
    }
    for (const targetRaw of input.copyToDays) {
      const toIdx = parseWeekdayInput(targetRaw);
      if (toIdx === null) {
        return {
          ok: false,
          error: `Unrecognized weekday "${targetRaw}" in copy_to_days. Use Sun, Mon, Tue, Wed, Thu, Fri, or Sat.`,
        };
      }
      days = copyPlanDayRegions(days, fromIdx, toIdx);
    }
  }

  return { ok: true, days, autoChanges };
}

/** TREAT-09: the first weekday of a plan with conflicting modalities from the same group on the same region, as a refusal. */
function planShockwaveEmsRefusal(days: Record<number, WeekdayRegion[]>, macroLibrary: MacroLibraryConfig): string | null {
  const byId = new Map(macroLibrary.templates.map((m) => [m.id, m]));
  for (const [day, regions] of Object.entries(days ?? {})) {
    const conflict = findShockwaveEmsConflict(regions ?? [], (id) => byId.get(id));
    if (conflict) return shockwaveEmsPlanRefusal(WEEKDAY_FULL_NAMES[Number(day)] ?? day, conflict);
  }
  return null;
}

function buildValidatedDecompression(
  input: DecompressionInput | undefined,
  catalog: TreatmentPlanCatalog,
): { ok: true; decompression?: DecompressionProgression } | { ok: false; error: string } {
  if (!input) return { ok: true };
  const decompRegionCat =
    (input.region ? matchCatalogRegion(catalog, input.region) : null) ??
    catalog.regions.find((r) => r.is_decompression) ??
    null;
  if (!decompRegionCat) {
    return {
      ok: false,
      error: "No Spinal Decompression region macro is configured in this office's Treatment Plan Settings.",
    };
  }
  const treatments: string[] = [];
  if (input.segment) {
    const matchedSeg = matchCatalogOption(decompRegionCat.modalities, input.segment);
    if (!matchedSeg) {
      return {
        ok: false,
        error: `Unrecognized Spinal Decompression segment "${input.segment}". Valid options: ${(decompRegionCat.is_decompression ? orderDecompressionSegments(decompRegionCat.modalities) : decompRegionCat.modalities).join(", ")}.`,
      };
    }
    treatments.push(matchedSeg);
  }
  const answers: Record<string, string[]> = {};
  if (input.program) {
    const progQ = decompRegionCat.other_questions.find((q) => /program/i.test(q.label));
    if (progQ) {
      const matchedProg = matchCatalogOption(progQ.options, input.program);
      if (!matchedProg) {
        return {
          ok: false,
          error: `Unrecognized Spinal Decompression program "${input.program}". Valid options: ${progQ.options.join(", ")}.`,
        };
      }
      answers[progQ.id] = [matchedProg];
    }
  }
  return {
    ok: true,
    decompression: {
      startWeight: input.start_weight,
      increase: input.increase,
      cycles: input.cycles,
      ...(input.max_weight ? { maxWeight: input.max_weight } : {}),
      region: {
        macroId: decompRegionCat.macro_id,
        treatments,
        ...(Object.keys(answers).length ? { answers } : {}),
      },
    },
  };
}

// ============================================================================
// Confirm Token Payload
// ============================================================================

interface PlannedCreateTarget {
  new_encounter_id: string;
  date: string;
  appointment_id: string | null;
  appointment_type: string;
  provider: string;
  start_time: string;
}

interface PlannedUpdateTarget {
  encounter_id: string;
  date: string;
  expected_updated_at: string;
}

interface ApplyTreatmentPlanPayload {
  patient_id: string;
  plan: TreatmentPlan;
  is_update: boolean;
  fill_visits: boolean;
  source_encounter_id: string | null;
  source_date: string | null;
  expected_state_hash: string;
  create_targets: PlannedCreateTarget[];
  update_targets: PlannedUpdateTarget[];
}

// ============================================================================
// TOOL: goat_apply_treatment_plan (Step 1 preview, saves nothing)
// ============================================================================

export const applyTreatmentPlanTool: ToolDef = {
  name: "goat_apply_treatment_plan",
  title: "Apply Treatment Plan & Fill Visits (Preview)",
  logTitle: "Previewed treatment plan & fill",
  kind: "prepare",
  area: "encounters",
  gate: encounterWriteGate,
  description:
    "Step 1 of 2 (saves nothing). Validates a patient's Treatment Plan (start/end dates, weekdays, body regions, modalities, optional copy_from_day/copy_to_days and spinal decompression) against NoteGoat's exact Treatment Plan Settings, dry-runs NoteGoat's Fill Treatment Plan rules to show every visit that will be created, updated, or skipped (never touching signed encounters), and returns a confirm_token. A generic 'ADJ' / 'Adjustment' modality is auto-resolved (TREAT-08): only Cervical, Thoracic, Lumbar and Hip count, 1-2 of them that day = ADJ (1-2), 3-4 = ADJ (3-4); every other region gets ADJ (Extremity). TPT / Manual Traction on an adjusted region become TPT w/CMT / Manual Traction w/CMT (TREAT-07). Two or more modalities from the same restricted group are refused on the same region on the same day (TREAT-09). Group A: Shockwave, EMS, and Ultrasound. Group B: LLLT (Low Level Laser Therapy) and Infrared. Different regions on the same day and combinations across groups are allowed; Left and Right are different regions, while bilateral or unsided regions include both sides. Show the preview to the user and ONLY call goat_confirm_apply_treatment_plan after a clear yes.",
  input: z.object({
    ...tpPatientLookupShape,
    start_date: z.string().trim().min(1).max(40).describe("Plan start date (MM/DD/YYYY or YYYY-MM-DD, inclusive)."),
    end_date: z.string().trim().min(1).max(40).describe("Plan end date (MM/DD/YYYY or YYYY-MM-DD, inclusive)."),
    days: z
      .record(z.string(), dayValueSchema)
      .optional()
      .describe(
        "Map of weekday (e.g. 'Mon', 'Wed', 'Thu') to either an array of { region, modalities, answers?, side_treatments? } or shorthand { regions, modalities }.",
      ),
    schedule: z
      .record(z.string(), dayValueSchema)
      .optional()
      .describe("Alias for days: map of weekday to regions/modalities."),
    copy_from_day: z
      .string()
      .trim()
      .min(1)
      .max(20)
      .optional()
      .describe("Optional weekday (e.g. 'Mon') whose configured regions/modalities should be copied to copy_to_days."),
    copy_to_days: z
      .array(z.string().trim().min(1).max(20))
      .max(7)
      .optional()
      .describe("Optional list of weekdays (e.g. ['Wed', 'Thu']) to copy copy_from_day onto."),
    decompression: decompressionInputSchema.optional().describe("Optional plan-wide Spinal Decompression progression."),
    source_encounter_id: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .optional()
      .describe("Optional exam/anchor encounter id to copy S/O/A from when filling visits. Defaults to the preceding exam before start_date."),
    fill_visits: z
      .boolean()
      .default(true)
      .describe("When true (default), dry-runs and queues NoteGoat's Fill Treatment Plan logic for regular office visits in the block."),
    existing_plan_id: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .optional()
      .describe("Optional existing Treatment Plan id to update instead of creating a duplicate."),
  }),
  async run(caller, rawArgs, now): Promise<ToolResult> {
    if (!caller.access.canView("patients")) {
      return { ok: false, reason: "role", refusal: "Your NoteGoat role can't view Patients." };
    }
    const args = rawArgs as {
      start_date: string;
      end_date: string;
      days?: Record<string, DayValueInput>;
      schedule?: Record<string, DayValueInput>;
      copy_from_day?: string;
      copy_to_days?: string[];
      decompression?: DecompressionInput;
      source_encounter_id?: string;
      fill_visits: boolean;
      existing_plan_id?: string;
    } & Record<string, unknown>;

    const arg = tpPatientArgOf(args);
    if (!arg) return { ok: false, reason: "input", refusal: MISSING_PATIENT };

    const todayIso = isoDateInZone(now, caller.timezone);
    const startIso = parseDateInput(args.start_date, todayIso);
    const endIso = parseDateInput(args.end_date, todayIso);
    if (!startIso || !endIso) {
      return {
        ok: false,
        reason: "input",
        refusal: "Both start_date and end_date must be valid dates (MM/DD/YYYY or YYYY-MM-DD).",
      };
    }
    if (startIso > endIso) {
      return {
        ok: false,
        reason: "input",
        refusal: `start_date (${toUsDateString(startIso)}) must be on or before end_date (${toUsDateString(endIso)}).`,
      };
    }
    const startUs = toUsDateString(startIso);
    const endUs = toUsDateString(endIso);

    const patients = await loadPatients(caller);
    if (!patients) return { ok: false, reason: "error", refusal: CANT_READ };
    const picked = pickCase(caller, patients, arg);
    if (!("patient" in picked)) return picked;
    const patient = picked.patient;

    const [kv, encRes, apptRes] = await Promise.all([
      loadKv(caller, [
        MACRO_LIBRARY_KEY,
        BILLING_MACROS_KEY,
        PRICE_SCHEDULES_KEY,
        STORAGE_KEY_TREATMENT_PLANS,
        STORAGE_KEY_TREATMENT_PLAN_SETTINGS,
      ]),
      caller.encounters.encountersForPatient(caller.workspaceId, patient.id),
      caller.reader.appointments(caller.workspaceId, { patientIds: [patient.id] }),
    ]);
    if (!kv || !encRes.ok || !apptRes.ok) {
      return { ok: false, reason: "error", refusal: CANT_READ };
    }

    const macroLibrary = normalizeMacroLibrary(kv.get(MACRO_LIBRARY_KEY));
    const tpSettings = normalizeTreatmentPlanSettings(kv.get(STORAGE_KEY_TREATMENT_PLAN_SETTINGS));
    const catalog = buildTreatmentPlanCatalog(macroLibrary, tpSettings);

    const rawPlansMap = (kv.get(STORAGE_KEY_TREATMENT_PLANS) ?? {}) as TreatmentPlansByPatient;
    const patientPlans = Array.isArray(rawPlansMap[patient.id]) ? rawPlansMap[patient.id] : [];

    const existingPlan = args.existing_plan_id
      ? patientPlans.find((p) => p.id === args.existing_plan_id) ?? null
      : null;
    if (args.existing_plan_id && !existingPlan) {
      return {
        ok: false,
        reason: "input",
        refusal: `No existing treatment plan with id "${args.existing_plan_id}" was found for ${displayName(patient.full_name)}.`,
      };
    }

    const rawSchedule = args.days ?? args.schedule ?? {};
    const choicesById = new Map<string, TreatmentChoices>();
    for (const region of catalog.regions) {
      const macro = macroLibrary.templates.find((m) => m.id === region.macro_id);
      const question =
        macro?.questions.find((q) => q.linksCharges) ?? macro?.questions.find((q) => (q.options?.length ?? 0) > 0);
      choicesById.set(region.macro_id, { name: region.name, options: region.modalities, optionCharges: question?.optionCharges });
    }
    const validatedDays = buildValidatedPlanDays({
      rawSchedule,
      copyFromDay: args.copy_from_day,
      copyToDays: args.copy_to_days,
      catalog,
      choicesFor: (id) => choicesById.get(id) ?? null,
    });
    if (!validatedDays.ok) {
      return { ok: false, reason: "input", refusal: validatedDays.error };
    }
    const conflictRefusal = planShockwaveEmsRefusal(validatedDays.days, macroLibrary);
    if (conflictRefusal) return { ok: false, reason: "input", refusal: conflictRefusal };

    const validatedDecomp = buildValidatedDecompression(args.decompression, catalog);
    if (!validatedDecomp.ok) {
      return { ok: false, reason: "input", refusal: validatedDecomp.error };
    }

    const hasAnyDays = Object.values(validatedDays.days).some((list) => list.length > 0);
    if (!hasAnyDays && !validatedDecomp.decompression?.region) {
      return {
        ok: false,
        reason: "input",
        refusal: "Configure at least one weekday with regions and modalities (or spinal decompression) before applying a treatment plan.",
      };
    }

    const nowIso = now.toISOString();
    const plan: TreatmentPlan = {
      id: existingPlan?.id ?? createTreatmentPlanId(),
      patientId: patient.id,
      startDate: startUs,
      endDate: endUs,
      days: validatedDays.days,
      ...(validatedDecomp.decompression ? { decompression: validatedDecomp.decompression } : {}),
      active: true,
      createdAt: existingPlan?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };

    const encounters = [...encRes.data].sort(
      (a, b) => (dateKey(a.encounter_date) ?? 0) - (dateKey(b.encounter_date) ?? 0),
    );
    const startKey = dateKey(startUs) ?? 0;
    const endKey = dateKey(endUs) ?? Number.MAX_SAFE_INTEGER;

    // Resolve source encounter when fill_visits is true.
    let sourceEncounter: EncounterFullRow | null = null;
    if (args.fill_visits) {
      if (args.source_encounter_id) {
        sourceEncounter = encounters.find((e) => e.id === args.source_encounter_id) ?? null;
        if (!sourceEncounter) {
          return {
            ok: false,
            reason: "input",
            refusal: `Source encounter "${args.source_encounter_id}" was not found for ${displayName(patient.full_name)}.`,
          };
        }
        if (!hasAnySoaText(sourceEncounter)) {
          return {
            ok: false,
            reason: "input",
            refusal: `Source encounter on ${toUsDateString(sourceEncounter.encounter_date)} has no Subjective, Objective, or Assessment text to copy.`,
          };
        }
      } else {
        const priorWithSoa = encounters
          .filter((e) => (dateKey(e.encounter_date) ?? Number.MAX_SAFE_INTEGER) < startKey && hasAnySoaText(e))
          .reverse();
        sourceEncounter = priorWithSoa[0] ?? null;
        if (!sourceEncounter) {
          return {
            ok: false,
            reason: "input",
            refusal: `No prior exam/encounter with SOAP notes was found before ${startUs} to copy S/O/A from. Pass source_encounter_id, or pass fill_visits: false to save only the Treatment Plan.`,
          };
        }
      }
    }

    const sourceDateUs = sourceEncounter
      ? toUsDateString(sourceEncounter.encounter_date) || sourceEncounter.encounter_date
      : null;

    let plannedVisits: PlannedFillVisit[] = [];
    if (args.fill_visits && sourceDateUs) {
      plannedVisits = planFillVisitsForBlock({
        plan,
        sourceDateUs,
        todayIso,
        appointments: apptRes.data,
        encounters,
        macroLibrary,
      });
    }

    const visitsToCreate = plannedVisits.filter((v) => v.action === "create");
    const visitsToUpdate = plannedVisits.filter((v) => v.action === "update");
    const visitsSkipped = plannedVisits.filter((v) => v.action === "skip");

    const rangeEncounters = encounters.filter((e) => {
      const k = dateKey(e.encounter_date);
      return k != null && k >= startKey && k <= endKey;
    });

    const createTargets: PlannedCreateTarget[] = visitsToCreate.map((v) => ({
      new_encounter_id: createEncounterId(),
      date: v.date,
      appointment_id: v.appointment_id,
      appointment_type: v.appointment_type,
      provider: v.provider || sourceEncounter?.provider || caller.office.doctorName || "Provider",
      start_time: v.start_time,
    }));

    const updateTargets: PlannedUpdateTarget[] = visitsToUpdate
      .map((v) => {
        const enc = v.encounter_id ? encounters.find((e) => e.id === v.encounter_id) : null;
        if (!enc || enc.signed) return null;
        return {
          encounter_id: enc.id,
          date: v.date,
          expected_updated_at: enc.updated_at,
        };
      })
      .filter((x): x is PlannedUpdateTarget => Boolean(x));

    const expectedStateHash = stateFingerprint({
      patientPlans,
      sourceEncounter,
      rangeEncounters,
    });

    const payload: ApplyTreatmentPlanPayload = {
      patient_id: patient.id,
      plan,
      is_update: Boolean(existingPlan),
      fill_visits: args.fill_visits,
      source_encounter_id: sourceEncounter?.id ?? null,
      source_date: sourceDateUs,
      expected_state_hash: expectedStateHash,
      create_targets: createTargets,
      update_targets: updateTargets,
    };

    const confirmToken = mintConfirmToken(
      caller.confirmSecret,
      { k: "treatment_plan", u: caller.userId, w: caller.workspaceId, p: payload },
      now.getTime(),
    );

    return {
      ok: true,
      data: {
        preview: true,
        saved: false,
        patient: patientSummary(caller, patient),
        action: existingPlan ? "update_treatment_plan" : "create_treatment_plan",
        fill_visits: args.fill_visits,
        plan_overrides_salt: tpSettings.planOverridesSalt,
        treatment_plan: formatTreatmentPlanSummary(plan, macroLibrary),
        ...(validatedDays.autoChanges.length ? { auto_treatment_rules: validatedDays.autoChanges } : {}),
        source_encounter: sourceEncounter
          ? {
              encounter_id: sourceEncounter.id,
              date: sourceDateUs,
              appointment_type: sourceEncounter.appointment_type,
            }
          : null,
        fill_summary: {
          to_create_count: visitsToCreate.length,
          to_update_count: visitsToUpdate.length,
          skipped_count: visitsSkipped.length,
          visits_to_create: visitsToCreate,
          visits_to_update: visitsToUpdate,
          visits_skipped: visitsSkipped,
        },
        confirm_token: confirmToken,
        expires_in_minutes: Math.round(CONFIRM_TTL_MS / 60_000),
        next_step:
          "Show Mike this Treatment Plan and visit fill summary. ONLY after he says yes, call goat_confirm_apply_treatment_plan with this exact confirm_token.",
      },
    };
  },
};

// ============================================================================
// TOOL: goat_confirm_apply_treatment_plan (Step 2 confirm)
// ============================================================================

export const confirmApplyTreatmentPlanTool: ToolDef = {
  name: "goat_confirm_apply_treatment_plan",
  title: "Confirm Apply Treatment Plan & Fill Visits",
  logTitle: "Applied treatment plan & filled visits",
  kind: "confirm",
  area: "encounters",
  gate: encounterWriteGate,
  description:
    "Step 2 of 2 (writes to NoteGoat). Call ONLY after showing the goat_apply_treatment_plan preview and getting a clear yes. Saves the Treatment Plan to casemate.treatment-plans.v1 (with 3-try CAS retry & idempotency) and, when fill_visits is true, creates/updates every eligible unsigned office visit encounter using NoteGoat's exact Fill Treatment Plan logic. Never touches signed encounters.",
  input: z.object({
    confirm_token: z.string().trim().min(10).max(32_000).describe("The exact confirm_token from goat_apply_treatment_plan."),
  }),
  async run(caller, rawArgs, now): Promise<ToolResult> {
    if (!caller.access.canView("patients")) {
      return { ok: false, reason: "role", refusal: "Your NoteGoat role can't view Patients." };
    }
    const { confirm_token } = rawArgs as { confirm_token: string };
    const checked = openConfirmToken<ApplyTreatmentPlanPayload>(
      caller.confirmSecret,
      confirm_token,
      { k: "treatment_plan", u: caller.userId, w: caller.workspaceId },
      now.getTime(),
    );
    if (!checked.ok) return { ok: false, reason: checked.why === "expired" ? "expired" : "input", refusal: TOKEN_REFUSAL[checked.why] };

    const p = checked.claims.p;
    if (!caller.encounters.treatmentPlansSnapshot || !caller.encounters.treatmentPlansReplace) {
      return { ok: false, reason: "other", refusal: "Saving treatment plans through G.O.A.T.+ isn't available right now." };
    }

    const [patients, kv, encRes] = await Promise.all([
      loadPatients(caller),
      loadKv(caller, [
        MACRO_LIBRARY_KEY,
        BILLING_MACROS_KEY,
        PRICE_SCHEDULES_KEY,
        STORAGE_KEY_TREATMENT_PLAN_SETTINGS,
      ]),
      caller.encounters.encountersForPatient(caller.workspaceId, p.patient_id),
    ]);
    if (!patients || !kv || !encRes.ok) {
      return { ok: false, reason: "error", refusal: CANT_READ };
    }
    const patient = patients.find((row) => row.id === p.patient_id);
    if (!patient) {
      return { ok: false, reason: "other", refusal: "That patient could not be found, so nothing was saved." };
    }

    const snap0 = await caller.encounters.treatmentPlansSnapshot(caller.workspaceId);
    if (!snap0.ok) return { ok: false, reason: "error", refusal: CANT_READ };

    const currentPlansMap = (
      snap0.data.value && typeof snap0.data.value === "object" && !Array.isArray(snap0.data.value)
        ? snap0.data.value
        : {}
    ) as TreatmentPlansByPatient;
    const currentPatientPlans = Array.isArray(currentPlansMap[p.patient_id])
      ? currentPlansMap[p.patient_id]
      : [];

    const encounters = encRes.data;
    const startKey = dateKey(p.plan.startDate) ?? 0;
    const endKey = dateKey(p.plan.endDate) ?? Number.MAX_SAFE_INTEGER;
    const rangeEncounters = encounters.filter((e) => {
      const k = dateKey(e.encounter_date);
      return k != null && k >= startKey && k <= endKey;
    });
    const sourceEncounter = p.source_encounter_id
      ? encounters.find((e) => e.id === p.source_encounter_id) ?? null
      : null;

    // Idempotent retry detection: if this exact plan id is already saved AND all
    // planned new encounters already exist, return clean already_saved result.
    const alreadySavedPlan = currentPatientPlans.find(
      (existing) => existing.id === p.plan.id && existing.updatedAt === p.plan.updatedAt,
    );
    const existingIds = new Set(encounters.map((e) => e.id));
    const allCreatesExist = p.create_targets.every((t) => existingIds.has(t.new_encounter_id));
    if (alreadySavedPlan && (!p.fill_visits || allCreatesExist)) {
      const macroLibrary = normalizeMacroLibrary(kv.get(MACRO_LIBRARY_KEY));
      return {
        ok: true,
        recordId: p.plan.id,
        repeat: true,
        data: {
          saved: true,
          already_saved: true,
          plan_id: p.plan.id,
          saved_plan: formatTreatmentPlanSummary(alreadySavedPlan, macroLibrary),
          created_encounters: p.create_targets.map((t) => ({ encounter_id: t.new_encounter_id, date: t.date, already_existed: true })),
          updated_encounters: p.update_targets.map((t) => ({ encounter_id: t.encounter_id, date: t.date, already_existed: true })),
          skipped_visits: [],
        },
      };
    }

    // State-parity check: refuse if plans, source encounter, or range encounters changed since preview.
    const liveHash = stateFingerprint({
      patientPlans: currentPatientPlans,
      sourceEncounter,
      rangeEncounters,
    });
    if (liveHash !== p.expected_state_hash) {
      return {
        ok: false,
        reason: "conflict",
        refusal:
          "This patient's treatment plan or encounters changed since the preview, so nothing was saved. Run goat_apply_treatment_plan again for a fresh preview.",
      };
    }

    if (p.fill_visits && !sourceEncounter) {
      return {
        ok: false,
        reason: "conflict",
        refusal: "The source encounter is no longer available, so nothing was saved. Run a fresh preview.",
      };
    }

    const conflictRefusal = planShockwaveEmsRefusal(p.plan.days, normalizeMacroLibrary(kv.get(MACRO_LIBRARY_KEY)));
    if (conflictRefusal) return { ok: false, reason: "input", refusal: conflictRefusal };

    // 1. Save Treatment Plan to casemate.treatment-plans.v1 with 3-try CAS retry & idempotency.
    let planSaved = false;
    for (let attempt = 0; attempt < SAVE_TRIES; attempt++) {
      const snap = attempt === 0 ? snap0 : await caller.encounters.treatmentPlansSnapshot(caller.workspaceId);
      if (!snap.ok) return { ok: false, reason: "error", refusal: CANT_READ };
      const map: TreatmentPlansByPatient =
        snap.data.value && typeof snap.data.value === "object" && !Array.isArray(snap.data.value)
          ? { ...(snap.data.value as TreatmentPlansByPatient) }
          : {};
      const list = Array.isArray(map[p.patient_id]) ? [...map[p.patient_id]] : [];
      const existingIdx = list.findIndex((item) => item.id === p.plan.id);
      if (existingIdx >= 0 && list[existingIdx].updatedAt === p.plan.updatedAt) {
        planSaved = true;
        break;
      }
      if (existingIdx >= 0) {
        list[existingIdx] = p.plan;
      } else {
        list.push(p.plan);
      }
      map[p.patient_id] = list;

      const writeRes = await caller.encounters.treatmentPlansReplace(
        caller.workspaceId,
        snap.data.updatedAt,
        map,
      );
      if (writeRes.ok) {
        planSaved = true;
        break;
      }
      if (!writeRes.conflict) {
        return { ok: false, reason: "error", refusal: "Could not save the Treatment Plan right now. Please try again." };
      }
    }
    if (!planSaved) {
      return {
        ok: false,
        reason: "conflict",
        refusal: "Another save updated Treatment Plans at the same time. Please run a fresh preview and try again.",
      };
    }

    const macroLibrary = normalizeMacroLibrary(kv.get(MACRO_LIBRARY_KEY));
    const macroLibraryById = new Map(macroLibrary.templates.map((t) => [t.id, t]));
    const billingLibrary = normalizeBillingMacroLibrary(kv.get(BILLING_MACROS_KEY));
    const priceSchedules = normalizePriceSchedules(kv.get(PRICE_SCHEDULES_KEY));
    const tpSettings = normalizeTreatmentPlanSettings(kv.get(STORAGE_KEY_TREATMENT_PLAN_SETTINGS));

    const createdEncounters: Array<Record<string, unknown>> = [];
    const updatedEncounters: Array<Record<string, unknown>> = [];
    const skippedVisits: Array<Record<string, unknown>> = [];

    if (p.fill_visits && sourceEncounter) {
      const allPlansForFill = [
        p.plan,
        ...currentPatientPlans.filter((existing) => existing.id !== p.plan.id),
      ];
      const knownForDecomp = encounters.map((e) => ({
        patientId: e.patient_id,
        encounterDate: toUsDateString(e.encounter_date) || e.encounter_date,
      }));
      const nowIso = now.toISOString();

      // 2a. Create new unsigned encounters for eligible visits.
      for (const target of p.create_targets) {
        if (existingIds.has(target.new_encounter_id)) {
          createdEncounters.push({
            encounter_id: target.new_encounter_id,
            date: target.date,
            already_existed: true,
          });
          continue;
        }
        // Double-check no signed encounter exists on that date.
        const existingOnDate = encounters.find(
          (e) =>
            (toUsDateString(e.encounter_date) || e.encounter_date) === target.date &&
            e.appointment_type.toLowerCase() === target.appointment_type.toLowerCase(),
        );
        if (existingOnDate) {
          skippedVisits.push({
            date: target.date,
            appointment_id: target.appointment_id,
            encounter_id: existingOnDate.id,
            reason_code: existingOnDate.signed ? "already_signed" : "already_exists",
            reason: existingOnDate.signed
              ? "Signed encounter already exists on this date — untouched"
              : "Encounter already exists on this date",
          });
          continue;
        }

        const coverage = resolvePlanCoverageForDate(allPlansForFill, target.date);
        if (!coverage) {
          skippedVisits.push({
            date: target.date,
            appointment_id: target.appointment_id,
            reason_code: "outside_plan_weekdays",
            reason: "No active treatment plan regions cover this weekday",
          });
          continue;
        }

        const copied = copySourceSoaSections(sourceEncounter.soap, sourceEncounter.macro_runs, {
          sourceAppointmentType: sourceEncounter.appointment_type,
          targetAppointmentType: target.appointment_type,
          npObjectiveTrim: macroLibrary.saltDefaults.npObjectiveTrim ?? null,
          macroLibrary,
        });
        applyMriSentAssessment(copied, { patient, visitDateUs: target.date, targetAppointmentType: target.appointment_type, macroLibrary });
        const decompIndex = countPriorEncountersInPlanRange(
          knownForDecomp,
          coverage.plan,
          patient.id,
          target.date,
        );
        const snippets = buildPlanSnippetsFromCoverage({
          coverage,
          macroLibrary,
          macroLibraryById,
          context: buildRenderContext(patient, target.date),
          decompVisitIndex: decompIndex,
          pairWithCmt: true,
        });
        const { planHtml, planMacroRuns } = appendPlanSnippetsToSoap(snippets);
        const allRuns: EncounterMacroRunRecord[] = [...copied.macroRuns, ...planMacroRuns];
        const { charges } = reconcileLinkedChargesPure({
          existingCharges: [],
          macroRuns: allRuns,
          macroLibraryById,
          visitDateUs: target.date,
          priceSchedules,
          billingLibrary,
        });

        const row: EncounterInsertRow = {
          id: target.new_encounter_id,
          workspace_id: caller.workspaceId,
          patient_id: patient.id,
          patient_name: patient.full_name,
          provider: target.provider,
          appointment_type: target.appointment_type,
          encounter_date: target.date,
          start_time: target.start_time,
          soap: {
            subjective: copied.soap.subjective,
            objective: copied.soap.objective,
            assessment: copied.soap.assessment,
            plan: planHtml,
          },
          macro_runs: allRuns,
          diagnoses: [...sourceEncounter.diagnoses],
          charges,
          signed: false,
          signed_at: "",
          created_at_record: nowIso,
          updated_at_record: nowIso,
        };

        const ins = await caller.encounters.insertEncounter(row);
        if (ins.ok) {
          knownForDecomp.push({ patientId: patient.id, encounterDate: target.date });
          createdEncounters.push({
            encounter_id: row.id,
            date: target.date,
            appointment_type: target.appointment_type,
            regions_applied: snippets.length,
            charge_count: charges.length,
            signed: false,
          });
        } else if (ins.conflict) {
          createdEncounters.push({
            encounter_id: row.id,
            date: target.date,
            already_existed: true,
          });
        } else {
          skippedVisits.push({
            date: target.date,
            appointment_id: target.appointment_id,
            reason_code: "save_failed",
            reason: ins.error || "Could not insert encounter",
          });
        }
      }

      // 2b. Update eligible unsigned encounters (never touching signed encounters).
      for (const target of p.update_targets) {
        let updated = false;
        let skipReason: { code: string; reason: string } | null = null;

        for (let attempt = 0; attempt < SAVE_TRIES; attempt++) {
          const fresh = await caller.encounters.encounterById(caller.workspaceId, target.encounter_id);
          if (!fresh.ok || !fresh.data) {
            skipReason = { code: "not_found", reason: "Encounter could not be read for update" };
            break;
          }
          const enc = fresh.data;
          if (enc.signed) {
            skipReason = { code: "already_signed", reason: "Encounter was signed — left untouched" };
            break;
          }

          const copied = copySourceSoaSections(sourceEncounter.soap, sourceEncounter.macro_runs, {
            sourceAppointmentType: sourceEncounter.appointment_type,
            targetAppointmentType: enc.appointment_type,
            npObjectiveTrim: macroLibrary.saltDefaults.npObjectiveTrim ?? null,
            macroLibrary,
          });
          applyMriSentAssessment(copied, { patient, visitDateUs: enc.encounter_date, targetAppointmentType: enc.appointment_type, macroLibrary });
          const dateUs = toUsDateString(enc.encounter_date) || enc.encounter_date;
          const coverage = resolvePlanCoverageForDate(allPlansForFill, dateUs);
          const existingPlanRuns = enc.macro_runs.filter((r) => r.section === "plan");
          const planIsEmpty = !(enc.soap.plan ?? "").trim();

          let nextPlanHtml = enc.soap.plan;
          let nextPlanRuns = existingPlanRuns;
          let nextCharges = enc.charges;

          if (coverage && (planIsEmpty || tpSettings.planOverridesSalt)) {
            const decompIndex = countPriorEncountersInPlanRange(
              knownForDecomp,
              coverage.plan,
              patient.id,
              dateUs,
            );
            const snippets = buildPlanSnippetsFromCoverage({
              coverage,
              macroLibrary,
              macroLibraryById,
              context: buildRenderContext(patient, dateUs),
              decompVisitIndex: decompIndex,
              pairWithCmt: true,
            });
            const built = appendPlanSnippetsToSoap(snippets);
            nextPlanHtml = built.planHtml;
            nextPlanRuns = built.planMacroRuns;
          }

          const nextMacroRuns: EncounterMacroRunRecord[] = [...copied.macroRuns, ...nextPlanRuns];
          const reconciled = reconcileLinkedChargesPure({
            existingCharges: enc.charges,
            macroRuns: nextMacroRuns,
            macroLibraryById,
            visitDateUs: dateUs,
            priceSchedules,
            billingLibrary,
          });
          nextCharges = reconciled.charges;

          const nextSoap = {
            subjective: copied.soap.subjective,
            objective: copied.soap.objective,
            assessment: copied.soap.assessment,
            plan: nextPlanHtml,
          };
          // Ensure every SOAP section key is a string
          for (const sec of encounterSections) {
            if (typeof nextSoap[sec] !== "string") nextSoap[sec] = "";
          }

          const upd = await caller.encounters.updateEncounter(
            caller.workspaceId,
            enc.id,
            enc.updated_at,
            {
              soap: nextSoap,
              macro_runs: nextMacroRuns,
              charges: nextCharges,
              updated_at_record: nowIso,
            },
          );
          if (upd.ok) {
            updated = true;
            updatedEncounters.push({
              encounter_id: enc.id,
              date: dateUs,
              charge_count: nextCharges.length,
              signed: false,
            });
            break;
          }
          if (!upd.conflict) {
            skipReason = { code: "save_failed", reason: upd.error || "Could not update encounter" };
            break;
          }
        }

        if (!updated && skipReason) {
          skippedVisits.push({
            date: target.date,
            encounter_id: target.encounter_id,
            reason_code: skipReason.code,
            reason: skipReason.reason,
          });
        }
      }
    }

    return {
      ok: true,
      recordId: p.plan.id,
      data: {
        saved: true,
        already_saved: false,
        plan_id: p.plan.id,
        saved_plan: formatTreatmentPlanSummary(p.plan, macroLibrary),
        created_encounters: createdEncounters,
        updated_encounters: updatedEncounters,
        skipped_visits: skippedVisits,
      },
    };
  },
};

export const TREATMENT_PLAN_WRITE_TOOLS: ToolDef[] = [
  applyTreatmentPlanTool,
  confirmApplyTreatmentPlanTool,
];
