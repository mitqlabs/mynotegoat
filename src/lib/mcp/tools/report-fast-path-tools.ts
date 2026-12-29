/**
 * G.O.A.T.+ Report-Writing Fast-Path MCP Tools (GOA-138).
 *
 *   goat_report_session_plan            Read-only: inspects a patient's case,
 *                                       encounters, appointments, carry-forward
 *                                       settings, per-re-exam ROM & Musculature
 *                                       baselines, MRI referrals, "MRIs reviewed"
 *                                       macro, and MRI evaluation charge.
 *   goat_copy_forward_reexam            Step 1 of 2: previews copying forward a
 *                                       re-exam per NoteGoat's exact Copy SOAP /
 *                                       exam carry-forward rules + returns
 *                                       previous ROM & Musculature baselines.
 *   goat_confirm_copy_forward_reexam    Step 2 of 2: saves the copy-forward with
 *                                       CAS retry, idempotency, and signed guard.
 *   goat_update_reexam_findings         Step 1 of 2: previews side-by-side ROM
 *                                       (previous vs new) and Musculature diff
 *                                       (kept, marked off, modified, added).
 *   goat_confirm_update_reexam_findings Step 2 of 2: saves the findings with CAS
 *                                       retry, concurrent-edit check & idempotency.
 *   goat_apply_mri_reviewed             Step 1 of 2: previews applying NoteGoat's
 *                                       exact "MRIs reviewed" macro (with date &
 *                                       region prefill) + MRI evaluation charge
 *                                       (effective-date price schedule, duplicate
 *                                       protection).
 *   goat_confirm_apply_mri_reviewed     Step 2 of 2: saves macro + charge with
 *                                       CAS retry & idempotency.
 *
 * Zero AI calls, zero service role. Uses the caller's own Supabase token (RLS)
 * and the exact same two-step preview-and-confirm + G.O.A.T.+ Write pattern as
 * the referral fast-path tools.
 */
import { buildProgressAssessment } from "@/lib/progress-assessment";
import { buildReExamCardPlan, type RomAutoValue } from "@/lib/mcp/tits-card-plan";
import { strictRomProgression } from "@/lib/tits-rom-progression";
import { noteTitsRule } from "@/lib/tits-rule-hits";
import { z } from "zod";
import {
  findExamEvaluationCharge,
  buildExamChargeEntry,
  examChargeKindForVisit,
  mriEvaluationSkipReason,
  resolveExamEvaluationCharge,
} from "@/lib/exam-evaluation-charge";
import { buildRomChipLookup } from "@/lib/objective-rom-html";
import { collapseResolvedSubjective } from "@/lib/subjective-resolved";
import { cleanInspectionLines, type InspectionCleanupChange } from "@/lib/report-inspection-cleanup";
import { normalizeBillingMacroLibrary, type BillingMacroLibraryConfig } from "@/lib/billing-macros";
import {
  applyObjectiveMusculatureUpdates,
  applyObjectiveRomUpdates,
  buildChargeEntry,
  classifyVisitKind,
  contentFingerprint,
  copyForwardSoap,
  extractObjectiveMusculature,
  extractObjectiveOrthopedic,
  extractObjectiveRom,
  applyObjectiveOrthopedicUpdates,
  emptyOrthopedicDiff,
  filterOrthopedicToInitial,
  type OrthopedicTest,
  type OrthopedicUpdatesInput,
  findMriEvaluationTreatment,
  findMriReviewedMacro,
  findXrayReviewMacro,
  findSpecialistSentMacro,
  hasActivePlanCoverage,
  htmlToPlainText,
  renderMriReviewedMacro,
  renderSpecialistSentMacro,
  resolveMriEvaluationCharge,
  type MusculatureUpdatesInput,
  type RomUpdateInput,
} from "@/lib/encounter-copy-forward";
import {
  applyMacroPromptUpdates,
  buildMacroChoicesForExam,
  type MacroPromptUpdateInput,
} from "@/lib/mcp/macro-choices";
import {
  createEncounterChargeId,
  encounterSections,
  type EncounterChargeEntry,
  type EncounterMacroRunRecord,
  type EncounterSection,
} from "@/lib/encounter-notes";
import { normalizeReferralList } from "@/lib/imaging-dates";
import type { MacroDateContext } from "@/lib/macro-date-sources";
import {
  normalizeMacroLibrary,
  renderMacroTemplateWithPromptSpans,
  type MacroLibraryConfig,
  type MacroRenderContext,
  type MacroTemplate,
} from "@/lib/macro-templates";
import { macroDatePrefills } from "@/lib/macro-date-sources";
import { macroRegionPrefills } from "@/lib/macro-region-prefill";
import { createEncounterMacroRunId } from "@/lib/encounter-notes";
import { dateKey, normalizePriceSchedules, priceFor, priceListLabelFor, toUsDateString, type PriceScheduleConfig } from "@/lib/price-schedules";
import type { TreatmentPlan } from "@/lib/treatment-plans";
import {
  normalizeTreatmentPlanSettings,
  STORAGE_KEY_TREATMENT_PLAN_SETTINGS,
  type TreatmentPlanSettings,
} from "@/lib/treatment-plan-settings";
import {
  buildTreatmentPlanCatalog,
  displayTreatmentPlanCatalog,
  detectTreatmentPlanBlocks,
  formatTreatmentPlanSummary,
} from "@/lib/treatment-plan-fill";
import { roleLabel } from "@/lib/mcp/access";
import { CONFIRM_TTL_MS, TOKEN_REFUSAL, mintConfirmToken, openConfirmToken } from "@/lib/mcp/confirm-token";
import { loadKv, loadPatientById, loadPatientsForLookup } from "@/lib/mcp/data";
import type { EncounterFullRow, EncounterInsertRow } from "@/lib/mcp/encounter-writer";
import type { AppointmentRowLite, PatientRowLite } from "@/lib/mcp/reader";
import type { McpCaller } from "@/lib/mcp/session";
import { MISSING_PATIENT, patientArgOf, patientLookupShape } from "@/lib/mcp/tools/patient-arg";
import { patientSummary } from "@/lib/mcp/tools/read-tools";
import { pickCase } from "@/lib/mcp/tools/referral-write-tools";
import { displayName, isoDateInZone, parseDateInput, type ToolDef, type ToolResult } from "@/lib/mcp/tools/shared";

const SAVE_TRIES = 3;
const CANT_READ = "G.O.A.T. couldn't read NoteGoat just now. Nothing was saved. Please try again.";
const NOTHING_SENT = "NoteGoat did not email, fax or text anything.";

const MACRO_LIBRARY_KEY = "casemate.macro-library.v1";
const BILLING_MACROS_KEY = "casemate.billing-macros.v1";
const PRICE_SCHEDULES_KEY = "casemate.price-schedules.v1";
const TREATMENT_PLANS_KEY = "casemate.treatment-plans.v1";

type Gate = ReturnType<NonNullable<ToolDef["gate"]>>;


const reportPatientLookupShape = {
  ...patientLookupShape,
  patient_name: z.string().trim().min(1).max(120).optional().describe("Same as patient: a patient name."),
  dob: z.string().trim().min(1).max(40).optional().describe("Optional DOB to disambiguate patients with the same name."),
  date_of_loss: z.string().trim().min(1).max(40).optional().describe("Optional Date of Loss to disambiguate cases."),
};

export function reportPatientArgOf(args: Record<string, unknown>): string {
  const base = patientArgOf(args);
  if (base) return base;
  return typeof args.patient_name === "string" ? args.patient_name.trim() : "";
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

function normMotionKey(value: string): string {
  return value.toLowerCase().replace(/\bspine\b/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

function findInitialExam(encounters: readonly EncounterFullRow[]): EncounterFullRow | null {
  return encounters.find((e) => classifyVisitKind(e.appointment_type) === "initial_exam") ?? null;
}

function sha256(value: string): string {
  return contentFingerprint(value);
}

// ---- Gates ------------------------------------------------------------------

export function encounterWriteGate(caller: McpCaller): Gate {
  if (!caller.referralWrites || !caller.confirmSecret) {
    return { reason: "off", message: "Saving encounters through G.O.A.T.+ isn't switched on, so nothing was saved." };
  }
  if (caller.demoOnly && !caller.demo) {
    return { reason: "demo", message: "G.O.A.T.+ can only save things in the Demo Office right now, so nothing was saved." };
  }
  if (!caller.officeWrites) {
    return {
      reason: "off",
      message: "The office owner hasn't turned on G.O.A.T.+ Write (Settings → G.O.A.T. → G.O.A.T.+), so nothing was saved.",
    };
  }
  if (caller.access.access("encounters") !== "edit") {
    return {
      reason: "role",
      message: `Your NoteGoat role (${roleLabel(caller.access.roleTier)}) can't edit Encounters, so nothing was saved.`,
    };
  }
  return null;
}

export function mriBillingGateError(caller: McpCaller): ToolResult | null {
  if (caller.access.access("billing") !== "edit") {
    return {
      ok: false,
      reason: "role",
      refusal: `Your NoteGoat role (${roleLabel(caller.access.roleTier)}) can't edit Billing to add the MRI evaluation charge. Ask an admin or pass add_charge: false to apply only the macro.`,
    };
  }
  return null;
}

// ---- Shared loaders & helpers ----------------------------------------------

export interface OfficeReportConfig {
  macroLibrary: MacroLibraryConfig;
  billingLibrary: BillingMacroLibraryConfig;
  priceSchedules: PriceScheduleConfig;
  treatmentPlansByPatient: Record<string, TreatmentPlan[]>;
  treatmentPlanSettings: TreatmentPlanSettings;
  /** "office" when the office saved its own macro library, else NoteGoat's built-in macros. */
  macroLibrarySource: "office" | "built_in";
}

export async function loadOfficeReportConfig(caller: McpCaller): Promise<OfficeReportConfig | null> {
  const kv = await loadKv(caller, [
    MACRO_LIBRARY_KEY,
    BILLING_MACROS_KEY,
    PRICE_SCHEDULES_KEY,
    TREATMENT_PLANS_KEY,
    STORAGE_KEY_TREATMENT_PLAN_SETTINGS,
  ]);
  if (!kv) return null;

  const rawMacroLibrary = kv.get(MACRO_LIBRARY_KEY) as { templates?: unknown } | undefined;
  const macroLibrarySource: "office" | "built_in" =
    rawMacroLibrary && Array.isArray(rawMacroLibrary.templates) && rawMacroLibrary.templates.length ? "office" : "built_in";
  const macroLibrary = normalizeMacroLibrary(rawMacroLibrary);
  const billingLibrary = normalizeBillingMacroLibrary(kv.get(BILLING_MACROS_KEY));
  const priceSchedules = normalizePriceSchedules(kv.get(PRICE_SCHEDULES_KEY));
  const treatmentPlanSettings = normalizeTreatmentPlanSettings(kv.get(STORAGE_KEY_TREATMENT_PLAN_SETTINGS));

  const rawPlans = kv.get(TREATMENT_PLANS_KEY);
  const treatmentPlansByPatient: Record<string, TreatmentPlan[]> = {};
  if (rawPlans && typeof rawPlans === "object" && !Array.isArray(rawPlans)) {
    for (const [pid, list] of Object.entries(rawPlans as Record<string, unknown>)) {
      if (Array.isArray(list)) treatmentPlansByPatient[pid] = list as TreatmentPlan[];
    }
  }

  return { macroLibrary, macroLibrarySource, billingLibrary, priceSchedules, treatmentPlansByPatient, treatmentPlanSettings };
}

export function hasAnySoapText(enc: Pick<EncounterFullRow, "soap">): boolean {
  return encounterSections.some((s) => (enc.soap[s] ?? "").trim().length > 0);
}

export function sortEncountersChrono(list: readonly EncounterFullRow[]): EncounterFullRow[] {
  return [...list].sort((a, b) => {
    const da = dateKey(a.encounter_date) ?? 0;
    const db = dateKey(b.encounter_date) ?? 0;
    if (da !== db) return da - db;
    return (a.start_time ?? "").localeCompare(b.start_time ?? "");
  });
}

function sortAppointmentsChrono(list: readonly AppointmentRowLite[]): AppointmentRowLite[] {
  return [...list].sort((a, b) => {
    const da = dateKey(a.date) ?? 0;
    const db = dateKey(b.date) ?? 0;
    if (da !== db) return da - db;
    return (a.start_time ?? "").localeCompare(b.start_time ?? "");
  });
}

/** Match NoteGoat's exact default saltSourceEncounter: most recent prior encounter with SOAP content. */
export function pickDefaultSourceEncounter(
  allEncounters: readonly EncounterFullRow[],
  targetDateUs: string,
  excludeEncounterId?: string,
  opts?: { preferExam?: boolean },
): EncounterFullRow | null {
  const targetKey = dateKey(targetDateUs) ?? Number.MAX_SAFE_INTEGER;
  const prior = sortEncountersChrono(allEncounters)
    .filter((e) => e.id !== excludeEncounterId && (dateKey(e.encounter_date) ?? 0) < targetKey)
    .reverse();
  if (opts?.preferExam !== false) {
    const priorExam = prior.find(
      (e) => classifyVisitKind(e.appointment_type) !== "regular_visit" && hasAnySoapText(e),
    );
    if (priorExam) return priorExam;
  }
  return prior.find((e) => hasAnySoapText(e)) ?? prior[0] ?? null;
}

export function normalizeDateToUs(raw: string | undefined, todayIso: string): string | null {
  if (!raw?.trim()) return null;
  const iso = parseDateInput(raw.trim(), todayIso);
  if (!iso) return null;
  return toUsDateString(iso);
}

export function buildRenderContext(patient: PatientRowLite, visitDateUs: string): MacroRenderContext {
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


interface MriRefLike {
  center?: string;
  regions?: string[];
  sentDate?: string;
  scheduledDate?: string;
  doneDate?: string;
  reportReceivedDate?: string;
  reportReviewedDate?: string;
}

export function asMriReferrals(raw: unknown): MriRefLike[] {
  const arr = Array.isArray(raw) ? raw.filter((x): x is object => Boolean(x) && typeof x === "object") : [];
  return normalizeReferralList(arr) as MriRefLike[];
}


interface SpecialistRefLike {
  specialist?: string;
  name?: string;
  provider?: string;
  specialty?: string;
  sentDate?: string;
  scheduledDate?: string;
  completedDate?: string;
  regions?: string[];
}

function asSpecialistReferralsWithSent(patient: PatientRowLite): Array<{
  specialist: string;
  specialty: string;
  sentDateUs: string;
  regions: string[];
}> {
  const rawList = Array.isArray(patient.specialist_referrals)
    ? patient.specialist_referrals.filter((x): x is object => Boolean(x) && typeof x === "object")
    : [];
  const normalized = normalizeReferralList(rawList) as SpecialistRefLike[];
  const out: Array<{ specialist: string; specialty: string; sentDateUs: string; regions: string[] }> = [];
  for (const r of normalized) {
    const sentDateUs = toUsDateString(str(r.sentDate));
    if (!sentDateUs) continue;
    const specialist = str(r.specialist) || str(r.name) || str(r.provider);
    const regions = Array.isArray(r.regions) ? r.regions.map((x) => str(x).trim()).filter(Boolean) : [];
    out.push({ specialist, specialty: str(r.specialty), sentDateUs, regions });
  }
  if (!out.length) {
    const matrix = (patient.matrix && typeof patient.matrix === "object"
      ? patient.matrix
      : {}) as Record<string, unknown>;
    const legacyRaw = str(matrix.specialistSent).trim();
    const dateMatch = /(\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2})/.exec(legacyRaw);
    if (dateMatch) {
      const sentDateUs = toUsDateString(dateMatch[1]);
      if (sentDateUs) {
        const rest = legacyRaw.replace(dateMatch[0], "").replace(/^[-\s:,]+/, "").trim();
        out.push({ specialist: rest, specialty: "", sentDateUs, regions: [] });
      }
    }
  }
  return out;
}

export function extractMriRegionsFromPatient(patient: PatientRowLite, mriDateUs?: string): string[] {
  const refs = asMriReferrals(patient.mri_referrals);
  if (!refs.length) return [];
  // Prefer a referral whose doneDate/scheduledDate/reportReviewedDate matches mriDateUs.
  const targetKey = mriDateUs ? dateKey(mriDateUs) : null;
  if (targetKey !== null) {
    const matched = refs.find(
      (r) =>
        dateKey(r.doneDate) === targetKey ||
        dateKey(r.scheduledDate) === targetKey ||
        dateKey(r.reportReviewedDate) === targetKey ||
        dateKey(r.sentDate) === targetKey,
    );
    if (matched?.regions?.length) return matched.regions;
  }
  const regions = new Set<string>();
  for (const r of refs) {
    for (const reg of r.regions ?? []) {
      if (reg.trim()) regions.add(reg.trim());
    }
  }
  return Array.from(regions);
}

export function buildMacroDateContext(patient: PatientRowLite, visitDateUs: string): MacroDateContext {
  const matrix = (patient.matrix && typeof patient.matrix === "object"
    ? patient.matrix
    : {}) as Record<string, unknown>;
  return {
    visitDate: visitDateUs,
    dateOfInjury: patient.date_of_loss ?? "",
    initialExam: str(matrix.initialExam),
    discharge: str(matrix.discharge),
    rbSent: str(matrix.rbSent),
    redReqSigned: str(matrix.redReqSigned),
    xrayReferrals: patient.xray_referrals ?? [],
    mriReferrals: patient.mri_referrals ?? [],
    specialistReferrals: patient.specialist_referrals ?? [],
    legacyReviewed: { xray: str(matrix.xrayReviewed), mri: str(matrix.mriReviewed) },
  };
}

// ============================================================================
// TOOL 1: goat_report_session_plan (read-only)
// ============================================================================

export const reportSessionPlanTool: ToolDef = {
  name: "goat_report_session_plan",
  title: "Report Writing Session Plan",
  logTitle: "Planned report-writing session",
  kind: "read",
  area: "encounters",
  description:
    "Read-only. Call this first when the user says they are working on a patient's report ('today we're working on John Smith's report, you do your end'). Returns the patient's chronological encounters & appointments (marking Initial Exam, Re-Exams, Regular Visits, signed vs draft, and re-exam appointments without encounters yet), the office's exact exam carry-forward setting, per-re-exam previous ROM, Musculature and Orthopedic test baselines (only the orthopedic tests written in the Initial Exam), MRI referrals/dates, the resolved 'MRIs reviewed' macro, and the office's MRI evaluation charge + effective-date price.",
  input: z.object({
    ...reportPatientLookupShape,
    rom_targets: z
      .array(
        z.object({
          region: z.string().trim().min(1).max(60),
          movement: z.string().trim().min(1).max(80),
          final_degrees: z.number().min(0).max(360),
        }),
      )
      .max(40)
      .optional()
      .describe("ROM-02: ending (Discharge) ROM values Mike gives. Each later exam steps by exactly 5° or 10°, holds at the target, and those movements get no card (see card_plan.auto_rom_updates). Pass them again every session."),
    final_exam_date: z.string().trim().min(1).max(40).optional().describe("Optional Final Exam date (MM/DD/YYYY or YYYY-MM-DD). Defaults to the latest Final / Discharge exam encounter or appointment, else the last re-exam."),
  }),
  async run(caller, rawArgs, now): Promise<ToolResult> {
    if (!caller.access.canView("patients")) {
      return { ok: false, reason: "role", refusal: "Your NoteGoat role can't view Patients." };
    }
    const arg = reportPatientArgOf(rawArgs as Record<string, unknown>);
    if (!arg) return { ok: false, reason: "input", refusal: MISSING_PATIENT };

    const patients = await loadPatientsForLookup(caller, arg, { isExplicitId: Boolean((rawArgs as Record<string, unknown>).patient_id) });
    if (!patients) return { ok: false, reason: "error", refusal: CANT_READ };
    const picked = pickCase(caller, patients, arg);
    if (!("patient" in picked)) return picked;
    const patient = picked.patient;
    const [encRes, apptRes, cfg] = await Promise.all([
      caller.encounters.encountersForPatient(caller.workspaceId, patient.id),
      caller.reader.appointments(caller.workspaceId, { patientIds: [patient.id] }),
      loadOfficeReportConfig(caller),
    ]);
    if (!encRes.ok || !apptRes.ok || !cfg) {
      return { ok: false, reason: "error", refusal: CANT_READ };
    }

    const encounters = sortEncountersChrono(encRes.data);
    const appointments = sortAppointmentsChrono(apptRes.data).filter(
      (a) => a.status !== "Canceled" && a.status !== "No Show",
    );
    const patientPlans = cfg.treatmentPlansByPatient[patient.id] ?? [];

    // Build chronological timeline merging encounters + un-encountered appointments.
    const encByDate = new Map<string, EncounterFullRow[]>();
    for (const e of encounters) {
      const k = toUsDateString(e.encounter_date);
      const list = encByDate.get(k) ?? [];
      list.push(e);
      encByDate.set(k, list);
    }

    const timeline: Array<Record<string, unknown>> = encounters.map((e) => ({
      date: toUsDateString(e.encounter_date) || e.encounter_date,
      visit_kind: classifyVisitKind(e.appointment_type),
      appointment_type: e.appointment_type,
      encounter_id: e.id,
      has_encounter: true,
      needs_encounter: false,
      signed: e.signed,
      has_soap_text: hasAnySoapText(e),
      charge_count: e.charges.length,
      provider: e.provider,
    }));

    const unencounteredReExams: AppointmentRowLite[] = [];
    for (const a of appointments) {
      const dateUs = toUsDateString(a.date);
      const existing = encByDate.get(dateUs) ?? [];
      if (existing.length > 0) continue;
      const kind = classifyVisitKind(a.appointment_type);
      if (kind === "re_exam" || kind === "discharge") unencounteredReExams.push(a);
      timeline.push({
        date: dateUs || a.date,
        visit_kind: kind,
        appointment_type: a.appointment_type,
        appointment_id: a.id,
        status: a.status,
        has_encounter: false,
        needs_encounter: true,
        signed: false,
        has_soap_text: false,
        charge_count: 0,
        provider: a.provider,
      });
    }
    timeline.sort((a, b) => (dateKey(String(a.date)) ?? 0) - (dateKey(String(b.date)) ?? 0));

    const initialExam = encounters.find((e) => classifyVisitKind(e.appointment_type) === "initial_exam") ?? null;
    const initialOrthopedic: OrthopedicTest[] = initialExam ? extractObjectiveOrthopedic(initialExam.soap.objective) : [];
    const baselineOrthopedic = (html: string) =>
      initialExam ? filterOrthopedicToInitial(extractObjectiveOrthopedic(html), initialOrthopedic) : extractObjectiveOrthopedic(html);

    // Per-re-exam planning with prior ROM & Musculature baselines.
    const reExams: Array<Record<string, unknown>> = [];
    for (const e of encounters) {
      const ek = classifyVisitKind(e.appointment_type);
      if (ek !== "re_exam" && ek !== "discharge") continue;
      const dateUs = toUsDateString(e.encounter_date) || e.encounter_date;
      const source = pickDefaultSourceEncounter(encounters, dateUs, e.id);
      const baselineObj = source?.soap.objective || e.soap.objective || "";
      reExams.push({
        encounter_id: e.id,
        date: dateUs,
        appointment_type: e.appointment_type,
        has_encounter: true,
        signed: e.signed,
        can_copy_forward: !e.signed && Boolean(source),
        protect_plan: hasActivePlanCoverage(patientPlans, dateUs),
        source_encounter: source
          ? {
              encounter_id: source.id,
              date: toUsDateString(source.encounter_date) || source.encounter_date,
              appointment_type: source.appointment_type,
              visit_kind: classifyVisitKind(source.appointment_type),
            }
          : null,
        previous_rom: extractObjectiveRom(baselineObj),
        previous_musculature: extractObjectiveMusculature(baselineObj),
        previous_orthopedic_tests: baselineOrthopedic(baselineObj),
        macro_choices: buildMacroChoicesForExam(
          [
            { soap: e.soap, macroRuns: e.macro_runs },
            ...(source ? [{ soap: source.soap, macroRuns: source.macro_runs }] : []),
          ],
          cfg.macroLibrary,
          cfg.macroLibrarySource,
          { includeSubjectiveFallback: true },
        ),
        current_rom: extractObjectiveRom(e.soap.objective),
        current_musculature: extractObjectiveMusculature(e.soap.objective),
        current_orthopedic_tests: baselineOrthopedic(e.soap.objective),
      });
    }

    for (const a of unencounteredReExams) {
      const dateUs = toUsDateString(a.date) || a.date;
      const source = pickDefaultSourceEncounter(encounters, dateUs);
      const baselineObj = source?.soap.objective || "";
      reExams.push({
        encounter_id: null,
        appointment_id: a.id,
        date: dateUs,
        appointment_type: a.appointment_type,
        appointment_status: a.status,
        has_encounter: false,
        signed: false,
        can_copy_forward: Boolean(source),
        protect_plan: hasActivePlanCoverage(patientPlans, dateUs),
        source_encounter: source
          ? {
              encounter_id: source.id,
              date: toUsDateString(source.encounter_date) || source.encounter_date,
              appointment_type: source.appointment_type,
              visit_kind: classifyVisitKind(source.appointment_type),
            }
          : null,
        previous_rom: extractObjectiveRom(baselineObj),
        previous_musculature: extractObjectiveMusculature(baselineObj),
        previous_orthopedic_tests: baselineOrthopedic(baselineObj),
        macro_choices: buildMacroChoicesForExam(
          source ? [{ soap: source.soap, macroRuns: source.macro_runs }] : [],
          cfg.macroLibrary,
          cfg.macroLibrarySource,
          { includeSubjectiveFallback: true },
        ),
      });
    }
    reExams.sort((a, b) => (dateKey(String(a.date)) ?? 0) - (dateKey(String(b.date)) ?? 0));

    // MRI referrals, macro & charge resolution
    const mriReferrals = asMriReferrals(patient.mri_referrals);
    const mriMacro = findMriReviewedMacro(cfg.macroLibrary);
    const specMacro = findSpecialistSentMacro(cfg.macroLibrary);
    const specSentRefs = asSpecialistReferralsWithSent(patient).map((r) => {
      const sentKey = dateKey(r.sentDateUs);
      const matchedEnc = encounters.find((e) => dateKey(e.encounter_date) === sentKey) ?? null;
      const preview = matchedEnc
        ? renderSpecialistSentMacro({
            library: cfg.macroLibrary,
            sentDateUs: r.sentDateUs,
            specialistName: r.specialist,
            specialty: r.specialty,
            regions: r.regions,
            renderContext: buildRenderContext(patient, r.sentDateUs),
            dateContext: buildMacroDateContext(patient, r.sentDateUs),
            existingSectionHtml: matchedEnc.soap[specMacro.section] ?? "",
            existingMacroRuns: matchedEnc.macro_runs,
          })
        : null;
      return {
        specialist: r.specialist,
        specialty: r.specialty,
        sent_date: r.sentDateUs,
        regions: r.regions,
        matched_encounter: matchedEnc
          ? {
              encounter_id: matchedEnc.id,
              visit_date: toUsDateString(matchedEnc.encounter_date) || matchedEnc.encounter_date,
              appointment_type: matchedEnc.appointment_type,
              signed: matchedEnc.signed,
              macro_already_applied: preview?.alreadyApplied ?? false,
            }
          : null,
      };
    });
    const xrayReferrals = asMriReferrals(patient.xray_referrals);
    const xrayMacro = findXrayReviewMacro(cfg.macroLibrary);
    const mriTreatment = findMriEvaluationTreatment(cfg.billingLibrary);
    const todayUs = toUsDateString(now.toISOString().slice(0, 10));
    const mriEvalPrice = mriTreatment
      ? (priceFor(mriTreatment.id, todayUs, cfg.billingLibrary, cfg.priceSchedules, now) ?? mriTreatment.unitPrice)
      : null;

    // ---- ROM-02 strict progression + the card plan for each exam still to be done ----
    const romTargets = (Array.isArray((rawArgs as Record<string, unknown>).rom_targets)
      ? ((rawArgs as Record<string, unknown>).rom_targets as Array<{ region: string; movement: string; final_degrees: number }>)
      : []);
    const pending = reExams.filter((r) => r.signed !== true);
    const signedExams = encounters.filter((e) => e.signed && classifyVisitKind(e.appointment_type) !== "regular_visit");
    const startExams = [...signedExams, ...(initialExam && !signedExams.includes(initialExam) ? [initialExam] : [])];
    const startExam = sortEncountersChrono(startExams).at(-1) ?? null;
    const hasDischarge = pending.some((r) => classifyVisitKind(String(r.appointment_type)) === "discharge");
    // Without a booked Discharge the target still belongs to the Discharge, one step later.
    const stepCount = pending.length + (hasDischarge ? 0 : 1);
    const autoRomByExam: RomAutoValue[][] = pending.map(() => []);
    let suggestedProgression: Record<string, unknown> | null = null;
    if (romTargets.length) {
      const startRom = extractObjectiveRom(startExam?.soap.objective ?? "");
      const finalDate =
        normalizeDateToUs(str((rawArgs as Record<string, unknown>).final_exam_date), isoDateInZone(now, caller.timezone)) ??
        (hasDischarge ? String(pending.find((r) => classifyVisitKind(String(r.appointment_type)) === "discharge")?.date) : null);

      const motions = romTargets.map((t) => {
        const rk = normMotionKey(t.region);
        const mk = normMotionKey(t.movement);
        const region = startRom.find((r) => normMotionKey(r.region) === rk || (r.body && normMotionKey(r.body) === rk));
        const measure =
          region?.measures.find((m) => normMotionKey(m.movement) === mk) ??
          region?.measures.find((m) => normMotionKey(m.movement).includes(mk));
        const startDegrees = typeof measure?.degrees === "number" ? measure.degrees : null;
        const base = { region: region?.region ?? t.region, movement: measure?.movement ?? t.movement, initial: startDegrees, final_target: t.final_degrees };
        if (startDegrees === null) {
          return { ...base, re_exams: [], note: `No numeric ${t.movement} value was found for ${t.region}, so it stays a manual card.` };
        }
        const target = typeof measure?.normal === "number" ? Math.min(t.final_degrees, measure.normal) : t.final_degrees;
        const progression = strictRomProgression(startDegrees, target, stepCount);
        if (!progression.ok) return { ...base, re_exams: [], note: `${progression.reason} It stays a manual card.` };
        noteTitsRule("ROM-02");
        pending.forEach((_r, i) => autoRomByExam[i].push({ region: base.region, movement: base.movement, degrees: progression.values[i] }));
        return {
          ...base,
          ...(target < t.final_degrees ? { note: `Capped at Normal (${target}°).` } : {}),
          re_exams: pending.map((r, i) => ({ date: String(r.date), encounter_id: (r.encounter_id as string | null) ?? null, suggested_degrees: progression.values[i] })),
          final_exam_date: finalDate,
        };
      });
      suggestedProgression = {
        rule: "ROM-02",
        editable_suggestion: true,
        saved: false,
        label: "Strict 5° / 10° steps to the Discharge target. Nothing is saved until an exam is previewed and confirmed; send each exam's card_plan.auto_rom_updates as rom_updates.",
        initial_exam_date: initialExam ? toUsDateString(initialExam.encounter_date) || initialExam.encounter_date : null,
        final_exam_date: finalDate,
        re_exam_dates: pending.map((r) => String(r.date)),
        motions,
      };
    }

    const catalogOf = (list: readonly EncounterFullRow[]) =>
      list.map((e) => buildMacroChoicesForExam([{ soap: e.soap, macroRuns: e.macro_runs }], cfg.macroLibrary, cfg.macroLibrarySource));
    const initialCatalog = initialExam ? catalogOf([initialExam])[0] : null;
    pending.forEach((entry, i) => {
      const kind = classifyVisitKind(String(entry.appointment_type));
      if (kind !== "re_exam" && kind !== "discharge") return;
      const source = pickDefaultSourceEncounter(encounters, String(entry.date), (entry.encounter_id as string | null) ?? undefined);
      if (!source) return;
      const earlier = sortEncountersChrono(
        encounters.filter((e) => e.id !== entry.encounter_id && classifyVisitKind(e.appointment_type) !== "regular_visit" && (dateKey(e.encounter_date) ?? 0) < (dateKey(String(entry.date)) ?? 0)),
      );
      entry.card_plan = buildReExamCardPlan({
        previous: catalogOf([source])[0],
        previousObjectiveHtml: source.soap.objective ?? "",
        history: catalogOf(earlier),
        initial: initialCatalog,
        visitKind: kind,
        library: cfg.macroLibrary,
        autoRom: autoRomByExam[i],
      });
    });

    return {
      ok: true,
      recordId: patient.id,
      data: {
        patient: patientSummary(caller, patient),
        initial_exam: initialExam
          ? { encounter_id: initialExam.id, date: toUsDateString(initialExam.encounter_date) || initialExam.encounter_date, appointment_type: initialExam.appointment_type }
          : null,
        initial_orthopedic_tests: initialOrthopedic,
        ...(suggestedProgression ? { suggested_rom_progression: suggestedProgression } : {}),
        carry_forward_settings: {
          np_objective_trim: cfg.macroLibrary.saltDefaults.npObjectiveTrim ?? null,
          drop_blank_findings: cfg.macroLibrary.saltDefaults.dropBlankFindings === true,
          active_treatment_plans: patientPlans.filter((p) => p.active).length,
        },
        treatment_plan_blocks: detectTreatmentPlanBlocks({
          encounters,
          appointments: apptRes.data,
          plans: patientPlans,
        }),
        existing_treatment_plans: patientPlans.map((plan) =>
          formatTreatmentPlanSummary(plan, cfg.macroLibrary),
        ),
        treatment_plan_catalog: displayTreatmentPlanCatalog(
          buildTreatmentPlanCatalog(cfg.macroLibrary, cfg.treatmentPlanSettings),
        ),
        timeline,
        re_exams: reExams,
        mri_summary: {
          referrals: mriReferrals.map((r) => ({
            center: r.center,
            regions: r.regions,
            sent_date: r.sentDate,
            scheduled_date: r.scheduledDate,
            completed_date: r.doneDate,
            report_received_date: r.reportReceivedDate,
            report_reviewed_date: r.reportReviewedDate,
          })),
          mri_reviewed_macro: {
            source: mriMacro.source,
            macro_id: mriMacro.macroId,
            button_name: mriMacro.buttonName,
            section: mriMacro.section,
          },
          mri_evaluation_charge: mriTreatment
            ? {
                found: true,
                treatment_id: mriTreatment.id,
                name: mriTreatment.name,
                procedure_code: mriTreatment.procedureCode,
                effective_unit_price: mriEvalPrice,
                default_units: mriTreatment.defaultUnits,
                price_list_label: priceListLabelFor(todayUs, cfg.priceSchedules),
              }
            : { found: false },
        },
        xray_summary: {
          referrals: xrayReferrals.map((r) => ({
            center: r.center,
            regions: r.regions,
            sent_date: r.sentDate,
            scheduled_date: r.scheduledDate,
            completed_date: r.doneDate,
            report_received_date: r.reportReceivedDate,
            report_reviewed_date: r.reportReviewedDate,
          })),
          xray_review_macro: {
            source: xrayMacro.source,
            macro_id: xrayMacro.macroId,
            button_name: xrayMacro.buttonName,
            section: xrayMacro.section,
          },
          charge: "none",
          hint: "For an X-Ray review day inside a treatment block, pass treatment_block.xray_reviews: [{ visit_date, xray_completed_date?, regions? }] to goat_advance_report_phase. It applies only the X-Ray Review macro before close/checkout and adds no billing charge.",
        },
        specialist_sent_summary: {
          referrals_with_sent_date: specSentRefs,
          specialist_sent_macro: {
            source: specMacro.source,
            macro_id: specMacro.macroId,
            button_name: specMacro.buttonName,
            section: specMacro.section,
            uses_specialist_picker: specMacro.usesSpecialistPicker,
          },
        },
      },
    };
  },
};

// ---- Re-Exam / Discharge exam evaluation charge -----------------------------

interface ExamChargePreview {
  charge: EncounterChargeEntry | null;
  preview: Record<string, unknown> | null;
}

export function previewExamCharge(input: {
  appointmentType: string;
  include: boolean;
  canBill: boolean;
  cfg: OfficeReportConfig;
  visitDateUs: string;
  existingCharges: readonly EncounterChargeEntry[];
  now: Date;
}): ExamChargePreview {
  const kind = examChargeKindForVisit(input.appointmentType);
  if (!kind) return { charge: null, preview: null };
  const label = kind === "discharge" ? "Discharge Evaluation" : "Re-Evaluation";
  if (!input.include) {
    return { charge: null, preview: { will_add: false, kind, status: `Not adding the ${label} charge (include_exam_charge: false).` } };
  }
  const resolved = resolveExamEvaluationCharge({
    kind,
    billingLibrary: input.cfg.billingLibrary,
    priceSchedules: input.cfg.priceSchedules,
    serviceDateUs: input.visitDateUs,
    existingCharges: input.existingCharges,
    now: input.now,
  });
  const base = {
    kind,
    name: resolved.name,
    procedure_code: resolved.procedureCode,
    unit_price: resolved.unitPrice,
    units: resolved.units,
    service_date: resolved.serviceDateUs,
    price_list_label: resolved.priceListLabel,
  };
  if (resolved.alreadyPresent) {
    const ex = resolved.existing;
    return {
      charge: null,
      preview: { ...base, will_add: false, already_present: true, existing_charge: ex ?? null, status: `Exam evaluation charge already on this visit${ex ? ` (${ex.name}${ex.procedureCode ? " " + ex.procedureCode : ""})` : ""}; not adding another.` },
    };
  }
  if (!resolved.found) {
    return { charge: null, preview: { ...base, will_add: false, status: `No active ${label} treatment was found in this office's Billing Macros (Settings -> Billing).` } };
  }
  if (!input.canBill) {
    return { charge: null, preview: { ...base, will_add: false, status: `Your NoteGoat role can't edit Billing, so the ${resolved.name} charge won't be added.` } };
  }
  noteTitsRule("BILL-01");
  return {
    charge: buildExamChargeEntry(resolved, createEncounterChargeId()),
    preview: { ...base, will_add: true, already_present: false, status: `Will add ${resolved.name} (${resolved.procedureCode}) $${resolved.unitPrice} x ${resolved.units}.` },
  };
}

export function applyReexamObjectiveCleanup(soap: Record<EncounterSection, string>, appointmentType: string): void {
  const kind = classifyVisitKind(appointmentType ?? "");
  if ((kind === "re_exam" || kind === "discharge") && soap.objective) {
    soap.objective = cleanInspectionLines(soap.objective).html;
  }
  if ((kind === "re_exam" || kind === "discharge") && soap.subjective) {
    soap.subjective = collapseResolvedSubjective(soap.subjective).html;
  }
}

export interface ReexamSectionOverrides {
  assessment_macro?: string;
  assessment_regions?: string[];
  assessment_text?: string;
  plan_macro?: string;
  plan_text?: string;
}

function findMacroByNameOrId(library: MacroLibraryConfig, section: EncounterSection, query: string): MacroTemplate | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const pool = (library.templates ?? []).filter((t) => t.active !== false && t.section === section);
  return (
    pool.find((t) => t.id.toLowerCase() === q) ??
    pool.find((t) => t.buttonName.trim().toLowerCase() === q) ??
    pool.find((t) => t.buttonName.trim().toLowerCase().includes(q)) ??
    null
  );
}

export function renderOfficeMacroForSection(input: {
  template: MacroTemplate;
  section: EncounterSection;
  patient: PatientRowLite;
  visitDateUs: string;
  regions?: string[];
  nowIso: string;
}): { html: string; run: EncounterMacroRunRecord } {
  const ctx = buildRenderContext(input.patient, input.visitDateUs);
  const dateCtx = buildMacroDateContext(input.patient, input.visitDateUs);
  const runId = createEncounterMacroRunId();
  const questions = input.template.questions ?? [];
  const answers: Record<string, string | string[]> = {
    ...macroDatePrefills(questions, dateCtx),
    ...macroRegionPrefills(questions, dateCtx),
  };
  for (const q of questions) {
    if (input.regions?.length && /mri|x_?ray|region|body|area/i.test(q.id + " " + q.label)) {
      answers[q.id] = q.multiSelect ? input.regions : input.regions.join(", ");
      continue;
    }
    if (answers[q.id]) continue;
    if (q.options?.length && !q.multiSelect) {
      answers[q.id] = q.options[0];
    }
  }
  const html = renderMacroTemplateWithPromptSpans(input.template.body, answers, ctx, runId);
  const run: EncounterMacroRunRecord = {
    id: runId,
    section: input.section,
    macroId: input.template.id,
    macroName: input.template.buttonName,
    body: input.template.body,
    answers,
    generatedText: html,
    createdAt: input.nowIso,
    updatedAt: input.nowIso,
  };
  return { html, run };
}

function escapeSimpleHtml(v: string): string {
  return v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function asParagraphHtml(text: string): string {
  const t = text.trim();
  if (!t) return "";
  if (/^<[a-z]/i.test(t)) return t;
  return "<p>" + escapeSimpleHtml(t) + "</p>";
}


export interface PriorEncounterLike {
  id?: string;
  encounter_date: string;
  appointment_type?: string;
  soap?: { assessment?: string } | null;
  macro_runs?: Array<{ section?: string; macroName?: string }> | null;
}

const MRI_ORDERED_ASSESSMENT = /\bMRI(?:'s|s)?\s+Necessary\b|advanced imaging is being ordered/i;

/**
 * EXAM-02: true when an MRI was already ordered or completed for this patient
 * BEFORE visitDateUs. X-Ray entries never count. Evidence:
 *  - an MRI (not CT) entry in mri_referrals with a sent / scheduled / done /
 *    report received / report reviewed date before the visit, or MRI findings on file;
 *  - legacy matrix MRI dates (mriSent, mriScheduled, mriDone, mriReviewed) before the visit;
 *  - an earlier encounter whose Assessment ordered an MRI ("MRI Necessary").
 */
export function mriOrderedOrCompletedBefore(
  patient: PatientRowLite,
  visitDateUs: string,
  priorEncounters: PriorEncounterLike[] = [],
): boolean {
  const visitKey = dateKey(visitDateUs);
  if (visitKey === null) return false;
  const before = (v: unknown) => {
    const k = typeof v === "string" ? dateKey(v) : null;
    return k !== null && k < visitKey;
  };
  for (const r of asMriReferrals(patient.mri_referrals) as Array<MriRefLike & Record<string, unknown>>) {
    if (r.isCt === true || /^ct$/i.test(String(r.modalityLabel ?? ""))) continue;
    if ([r.sentDate, r.scheduledDate, r.doneDate, r.reportReceivedDate, r.reportReviewedDate].some(before)) return true;
    const findings = typeof r.findings === "string" ? r.findings.trim() : "";
    const anyDate = [r.sentDate, r.scheduledDate, r.doneDate, r.reportReceivedDate, r.reportReviewedDate].some(
      (d) => typeof d === "string" && dateKey(d) !== null,
    );
    if (findings && !anyDate) return true;
  }
  const matrix = (patient.matrix && typeof patient.matrix === "object" ? patient.matrix : {}) as Record<string, unknown>;
  if (["mriSent", "mriScheduled", "mriDone", "mriReviewed"].some((k) => before(matrix[k]))) return true;
  for (const e of priorEncounters) {
    const k = dateKey(e.encounter_date);
    if (k === null || k >= visitKey) continue;
    const plain = htmlToPlainText(e.soap?.assessment ?? "");
    if (MRI_ORDERED_ASSESSMENT.test(plain)) return true;
    if ((e.macro_runs ?? []).some((m) => m.section === "assessment" && /^mri necessary$/i.test((m.macroName ?? "").trim()))) return true;
  }
  return false;
}

/**
 * Re-Exam / Discharge Assessment & Plan auto-selection + optional explicit overrides.
 * Never blindly leaves Initial Exam "X-Ray Imaging Necessary" Assessment or New Patient
 * Plan on a Re-Exam or Discharge.
 */
export function applyReexamAssessmentAndPlanRules(input: {
  soap: Record<EncounterSection, string>;
  macroRuns: EncounterMacroRunRecord[];
  targetAppointmentType: string;
  sourceAppointmentType: string;
  visitDateUs: string;
  patient: PatientRowLite;
  macroLibrary: MacroLibraryConfig;
  protectPlan: boolean;
  nowIso: string;
  overrides?: ReexamSectionOverrides;
  /** EXAM-02: the patient's chart encounters, to see whether an earlier visit ordered an MRI. */
  priorEncounters?: PriorEncounterLike[];
}): { assessmentAutoSelected: string | null; planAutoSelected: string | null } {
  const targetKind = classifyVisitKind(input.targetAppointmentType);
  const sourceKind = classifyVisitKind(input.sourceAppointmentType);
  let assessmentAutoSelected: string | null = null;
  let planAutoSelected: string | null = null;
  const ov = input.overrides ?? {};

  const replaceSectionRuns = (section: EncounterSection, nextRun?: EncounterMacroRunRecord) => {
    for (let i = input.macroRuns.length - 1; i >= 0; i--) {
      if (input.macroRuns[i].section === section) input.macroRuns.splice(i, 1);
    }
    if (nextRun) input.macroRuns.push(nextRun);
  };

  // ---- Assessment ----
  if (ov.assessment_macro?.trim()) {
    const tmpl = findMacroByNameOrId(input.macroLibrary, "assessment", ov.assessment_macro);
    if (tmpl) {
      const rendered = renderOfficeMacroForSection({
        template: tmpl,
        section: "assessment",
        patient: input.patient,
        visitDateUs: input.visitDateUs,
        regions: ov.assessment_regions,
        nowIso: input.nowIso,
      });
      input.soap.assessment = rendered.html;
      replaceSectionRuns("assessment", rendered.run);
      assessmentAutoSelected = "Explicit macro: " + tmpl.buttonName;
    }
  } else if (ov.assessment_text?.trim()) {
    input.soap.assessment = asParagraphHtml(ov.assessment_text);
    replaceSectionRuns("assessment");
    assessmentAutoSelected = "Explicit assessment text";
  } else if (targetKind === "re_exam" || targetKind === "discharge") {
    const targetKey = dateKey(input.visitDateUs);
    const mriRefs = asMriReferrals(input.patient.mri_referrals);
    const mriSentToday = targetKey
      ? mriRefs.filter((r) => r.sentDate && dateKey(r.sentDate) === targetKey)
      : [];
    const assessmentPlain = htmlToPlainText(input.soap.assessment ?? "");
    const isInitialXrayAssessment =
      /x-?ray\s+imaging\s+necessary|ordering\s+the\s+following\s+x-?rays/i.test(assessmentPlain);

    if (mriSentToday.length > 0) {
      const mriMacro = findMacroByNameOrId(input.macroLibrary, "assessment", "MRI Necessary");
      const regions = [...new Set(mriSentToday.flatMap((r) => r.regions ?? []).filter(Boolean))];
      if (mriMacro) {
        const rendered = renderOfficeMacroForSection({
          template: mriMacro,
          section: "assessment",
          patient: input.patient,
          visitDateUs: input.visitDateUs,
          regions,
          nowIso: input.nowIso,
        });
        input.soap.assessment = rendered.html;
        replaceSectionRuns("assessment", rendered.run);
        noteTitsRule("EXAM-01", "EXAM-05");
        assessmentAutoSelected = "MRI Necessary (matched MR Sent date " + input.visitDateUs + ")";
      }
    } else if (targetKind === "discharge") {
      // EXAM-03: Discharge Assessment is always Progress (slow but steady).
      noteTitsRule("EXAM-03", "EXAM-05");
      if (!/progress slow but steady/i.test(assessmentPlain)) {
        const progress = buildProgressAssessment(input.macroLibrary, input.nowIso);
        input.soap.assessment = progress.html;
        replaceSectionRuns("assessment", progress.run);
        assessmentAutoSelected = progress.macroName + " (Discharge)";
      }
    } else if (targetKind === "re_exam") {
      // EXAM-02: no MRI sent on this date. If an MRI was already ordered or
      // completed before this Re-Exam -> Progress slow but steady; otherwise
      // -> Continue Conservative Care.
      const priorMri = mriOrderedOrCompletedBefore(input.patient, input.visitDateUs, input.priorEncounters ?? []);
      const ccc = priorMri ? null : findMacroByNameOrId(input.macroLibrary, "assessment", "Continue Conservative Care");
      if (priorMri) {
        noteTitsRule("EXAM-02", "EXAM-05");
        const progress = buildProgressAssessment(input.macroLibrary, input.nowIso);
        input.soap.assessment = progress.html;
        replaceSectionRuns("assessment", progress.run);
        assessmentAutoSelected = progress.answer + " (Re-Exam, MRI already ordered or completed)";
      } else {
        const tmpl = ccc ?? (isInitialXrayAssessment ? findMacroByNameOrId(input.macroLibrary, "assessment", "Progress") : null);
        if (tmpl) {
          noteTitsRule("EXAM-02", "EXAM-05");
          const rendered = renderOfficeMacroForSection({
            template: tmpl,
            section: "assessment",
            patient: input.patient,
            visitDateUs: input.visitDateUs,
            nowIso: input.nowIso,
          });
          input.soap.assessment = rendered.html;
          replaceSectionRuns("assessment", rendered.run);
          assessmentAutoSelected = tmpl.buttonName + (isInitialXrayAssessment ? " (replaced Initial Exam X-Ray Assessment)" : " (Re-Exam, no MRI sent this date)");
        } else if (isInitialXrayAssessment) {
          input.soap.assessment =
            "<p>Progress slow but steady. Continue conservative chiropractic care.</p>";
          replaceSectionRuns("assessment");
          assessmentAutoSelected = "Clean Re-Exam Assessment (replaced Initial Exam X-Ray Assessment)";
        }
      }
    }
  }

  // ---- Plan (only when not protected by an active Treatment Plan) ----
  if (!input.protectPlan) {
    const ctx = buildRenderContext(input.patient, input.visitDateUs);
    const mrLast = ctx.MR_MRS_MS_LAST_NAME || ctx.FULL_NAME || "Patient";
    if (ov.plan_macro?.trim()) {
      const tmpl = findMacroByNameOrId(input.macroLibrary, "plan", ov.plan_macro);
      if (tmpl) {
        const rendered = renderOfficeMacroForSection({
          template: tmpl,
          section: "plan",
          patient: input.patient,
          visitDateUs: input.visitDateUs,
          nowIso: input.nowIso,
        });
        input.soap.plan = rendered.html;
        replaceSectionRuns("plan", rendered.run);
        planAutoSelected = "Explicit macro: " + tmpl.buttonName;
      }
    } else if (ov.plan_text?.trim()) {
      input.soap.plan = asParagraphHtml(ov.plan_text);
      replaceSectionRuns("plan");
      planAutoSelected = "Explicit plan text";
    } else if (targetKind === "discharge") {
      const tmpl = findMacroByNameOrId(input.macroLibrary, "plan", "Completed Treatment");
      if (tmpl) {
        const rendered = renderOfficeMacroForSection({
          template: tmpl,
          section: "plan",
          patient: input.patient,
          visitDateUs: input.visitDateUs,
          nowIso: input.nowIso,
        });
        input.soap.plan = rendered.html;
        replaceSectionRuns("plan", rendered.run);
        noteTitsRule("EXAM-04", "EXAM-05");
        planAutoSelected = tmpl.buttonName + " (Discharge)";
      } else {
        input.soap.plan =
          "<p>" + escapeSimpleHtml(mrLast) + " has completed their course of treatment. They are officially discharged from our care as of today.</p>";
        replaceSectionRuns("plan");
        noteTitsRule("EXAM-04", "EXAM-05");
        planAutoSelected = "Completed Treatment (Discharge)";
      }
    } else if (targetKind === "re_exam") {
      const planPlain = htmlToPlainText(input.soap.plan ?? "");
      const looksLikeNewPatientPlan =
        sourceKind === "initial_exam" &&
        /an evaluation and examination was performed|comprehensive array of medical modalities|initial evaluation/i.test(
          planPlain,
        );
      if (looksLikeNewPatientPlan) {
        const tmpl = findMacroByNameOrId(input.macroLibrary, "plan", "Re-Exam");
        if (tmpl) {
          const rendered = renderOfficeMacroForSection({
            template: tmpl,
            section: "plan",
            patient: input.patient,
            visitDateUs: input.visitDateUs,
            nowIso: input.nowIso,
          });
          input.soap.plan = rendered.html;
          replaceSectionRuns("plan", rendered.run);
          planAutoSelected = tmpl.buttonName + " (replaced New Patient Plan)";
        } else {
          input.soap.plan =
            "<p>A re-evaluation and examination was performed on " +
            escapeSimpleHtml(mrLast) +
            " today. Treatment will continue as per the re-examination findings.</p>";
          replaceSectionRuns("plan");
          planAutoSelected = "Clean Re-Exam Plan (replaced New Patient Plan)";
        }
      }
    }
  }

  return { assessmentAutoSelected, planAutoSelected };
}

export function examChargeAlreadyOn(charges: readonly EncounterChargeEntry[], charge: EncounterChargeEntry): boolean {
  if (charges.some((c) => c.id === charge.id)) return true;
  if (findExamEvaluationCharge(charges)) return true;
  return charges.some(
    (c) =>
      (Boolean(charge.treatmentMacroId) && c.treatmentMacroId === charge.treatmentMacroId) ||
      c.name.trim().toLowerCase() === charge.name.trim().toLowerCase(),
  );
}

// ============================================================================
// TOOL 2 & 3: goat_copy_forward_reexam + goat_confirm_copy_forward_reexam
// ============================================================================

interface CopyForwardPayload {
  patient_id: string;
  target_encounter_id: string | null;
  create_new: boolean;
  new_encounter_id: string;
  visit_date: string;
  appointment_type: string;
  provider: string;
  start_time: string;
  source_encounter_id: string;
  source_date: string;
  expected_target_hash: string;
  protect_plan: boolean;
  /** Exam evaluation charge to add on confirm (null = none). */
  exam_charge?: EncounterChargeEntry | null;
  section_overrides?: ReexamSectionOverrides;
}

export const copyForwardReexamTool: ToolDef = {
  name: "goat_copy_forward_reexam",
  title: "Copy Forward Re-Exam (Preview)",
  logTitle: "Previewed copy-forward re-exam",
  kind: "prepare",
  area: "encounters",
  gate: encounterWriteGate,
  description:
    "Step 1 of 2 (saves NOTHING). Previews copying forward a re-exam from the preceding encounter using NoteGoat's exact Copy SOAP / exam carry-forward rules (including Plan protection when an active treatment plan covers the date, and New Patient objective trim / history drop when enabled). Refuses to overwrite signed encounters. Returns what will be copied plus structured previous_rom and previous_musculature baselines for side-by-side review, and a confirm_token for goat_confirm_copy_forward_reexam.",
  input: z.object({
    ...reportPatientLookupShape,
    encounter_id: z.string().trim().min(1).max(120).optional().describe("Target re-exam encounter id (if already created)."),
    visit_date: z.string().trim().min(1).max(40).optional().describe("Target re-exam date (MM/DD/YYYY or YYYY-MM-DD). Used to locate the encounter or create one from a scheduled re-exam appointment."),
    source_encounter_id: z.string().trim().min(1).max(120).optional().describe("Optional prior encounter id to copy from. Defaults to the most recent prior EXAM (Initial Exam or prior Re-Exam), never a Daily Note."),
    include_exam_charge: z.boolean().optional().describe("Re-Exam / Discharge targets: also add the office's exam evaluation charge (Established Patient Re-Evaluation / Patient Discharge Evaluation) unless one is already on the visit (default: true)."),
    assessment_macro: z.string().trim().min(1).max(120).optional().describe('Optional Assessment macro name or id (e.g. "MRI Necessary", "Continue Conservative Care", "No Further Imaging", "Progress").'),
    assessment_regions: z.array(z.string().trim().min(1).max(80)).max(12).optional().describe("Optional body regions for assessment_macro (e.g. MRI Necessary)."),
    assessment_text: z.string().trim().min(1).max(4000).optional().describe("Optional explicit Assessment text/HTML override."),
    plan_macro: z.string().trim().min(1).max(120).optional().describe('Optional Plan macro name or id (e.g. "Completed Treatment").'),
    plan_text: z.string().trim().min(1).max(4000).optional().describe("Optional explicit Plan text/HTML override."),
  }),
  async run(caller, rawArgs, now): Promise<ToolResult> {
    const args = rawArgs as Record<string, unknown>;
    const arg = reportPatientArgOf(args);
    if (!arg) return { ok: false, reason: "input", refusal: MISSING_PATIENT };

    const patients = await loadPatientsForLookup(caller, arg, { isExplicitId: Boolean(args.patient_id) });
    if (!patients) return { ok: false, reason: "error", refusal: CANT_READ };
    const picked = pickCase(caller, patients, arg);
    if (!("patient" in picked)) return picked;
    const patient = picked.patient;
    const [encRes, apptRes, cfg] = await Promise.all([
      caller.encounters.encountersForPatient(caller.workspaceId, patient.id),
      caller.reader.appointments(caller.workspaceId, { patientIds: [patient.id] }),
      loadOfficeReportConfig(caller),
    ]);
    if (!encRes.ok || !apptRes.ok || !cfg) {
      return { ok: false, reason: "error", refusal: CANT_READ };
    }

    const encounters = sortEncountersChrono(encRes.data);
    const encIdArg = str(args.encounter_id).trim();
    const visitDateUs = normalizeDateToUs(str(args.visit_date), isoDateInZone(now, caller.timezone));
    if (!encIdArg && !visitDateUs) {
      return { ok: false, reason: "input", refusal: "Please provide either encounter_id or visit_date for the re-exam." };
    }

    let targetEnc: EncounterFullRow | null = null;
    if (encIdArg) {
      targetEnc = encounters.find((e) => e.id === encIdArg) ?? null;
      if (!targetEnc) return { ok: false, reason: "other", refusal: `I couldn't find encounter "${encIdArg}" for ${displayName(patient.full_name)}.` };
    } else if (visitDateUs) {
      const targetKey = dateKey(visitDateUs);
      targetEnc = encounters.find((e) => dateKey(e.encounter_date) === targetKey) ?? null;
    }

    if (targetEnc?.signed) {
      return {
        ok: false,
        reason: "conflict",
        refusal: `The encounter on ${toUsDateString(targetEnc.encounter_date) || targetEnc.encounter_date} is closed (signed). NoteGoat never overwrites a signed encounter — reopen it in the app first if you want to copy SOAP into it.`,
      };
    }

    let resolvedDateUs = targetEnc ? (toUsDateString(targetEnc.encounter_date) || targetEnc.encounter_date) : (visitDateUs ?? "");
    let appointmentType = targetEnc?.appointment_type ?? "";
    let provider = targetEnc?.provider ?? "";
    let startTime = targetEnc?.start_time ?? "";

    if (!targetEnc) {
      const targetKey = dateKey(resolvedDateUs);
      const appt = apptRes.data.find(
        (a) => dateKey(a.date) === targetKey && a.status !== "Canceled" && a.status !== "No Show",
      );
      if (!appt) {
        return {
          ok: false,
          reason: "other",
          refusal: `I couldn't find an encounter or scheduled appointment on ${resolvedDateUs} for ${displayName(patient.full_name)}.`,
        };
      }
      resolvedDateUs = toUsDateString(appt.date) || resolvedDateUs;
      appointmentType = appt.appointment_type;
      provider = appt.provider;
      startTime = appt.start_time;
    }

    const sourceIdArg = str(args.source_encounter_id).trim();
    const sourceEnc = sourceIdArg
      ? (encounters.find((e) => e.id === sourceIdArg) ?? null)
      : pickDefaultSourceEncounter(encounters, resolvedDateUs, targetEnc?.id);

    if (!sourceEnc) {
      return {
        ok: false,
        reason: "other",
        refusal: `No prior encounter with SOAP notes was found before ${resolvedDateUs} to copy forward from.`,
      };
    }
    if (!hasAnySoapText(sourceEnc)) {
      return {
        ok: false,
        reason: "input",
        refusal: `The prior encounter on ${toUsDateString(sourceEnc.encounter_date) || sourceEnc.encounter_date} has no SOAP text to copy forward.`,
      };
    }

    const patientPlans = cfg.treatmentPlansByPatient[patient.id] ?? [];
    const protectPlan = hasActivePlanCoverage(patientPlans, resolvedDateUs);

    const previewCopy = copyForwardSoap({
      sourceSoap: sourceEnc.soap,
      sourceMacroRuns: sourceEnc.macro_runs,
      sourceAppointmentType: sourceEnc.appointment_type,
      targetSoap: targetEnc?.soap ?? { subjective: "", objective: "", assessment: "", plan: "" },
      targetMacroRuns: targetEnc?.macro_runs ?? [],
      targetAppointmentType: appointmentType,
      npObjectiveTrim: cfg.macroLibrary.saltDefaults.npObjectiveTrim ?? null,
      protectPlan,
      nowIso: now.toISOString(),
    });

    // Rule: Re-Exam / Discharge copy-forward cleans Abrasions | Swelling | Bruising inspection lines.
    const targetKind = classifyVisitKind(appointmentType);
    let inspectionCleanup: InspectionCleanupChange[] = [];
    if ((targetKind === "re_exam" || targetKind === "discharge") && previewCopy.nextSoap.objective) {
      const cleaned = cleanInspectionLines(previewCopy.nextSoap.objective);
      previewCopy.nextSoap.objective = cleaned.html;
      inspectionCleanup = cleaned.changes;
    }
    const sectionOverrides: ReexamSectionOverrides = {
      ...(str(args.assessment_macro).trim() ? { assessment_macro: str(args.assessment_macro).trim() } : {}),
      ...(Array.isArray(args.assessment_regions) ? { assessment_regions: args.assessment_regions.map(String) } : {}),
      ...(str(args.assessment_text).trim() ? { assessment_text: str(args.assessment_text).trim() } : {}),
      ...(str(args.plan_macro).trim() ? { plan_macro: str(args.plan_macro).trim() } : {}),
      ...(str(args.plan_text).trim() ? { plan_text: str(args.plan_text).trim() } : {}),
    };
    const autoSections = applyReexamAssessmentAndPlanRules({
      soap: previewCopy.nextSoap,
      macroRuns: previewCopy.nextMacroRuns,
      targetAppointmentType: appointmentType,
      sourceAppointmentType: sourceEnc.appointment_type,
      visitDateUs: resolvedDateUs,
      patient,
      macroLibrary: cfg.macroLibrary,
      protectPlan,
      nowIso: now.toISOString(),
      overrides: sectionOverrides,
      priorEncounters: encounters,
    });
    const examChargePreview = previewExamCharge({
      appointmentType,
      include: args.include_exam_charge !== false,
      canBill: caller.access.access("billing") === "edit",
      cfg,
      visitDateUs: resolvedDateUs,
      existingCharges: targetEnc?.charges ?? [],
      now,
    });

    const newEncounterId = targetEnc?.id ?? `enc-goat-${sha256(`${patient.id}:${resolvedDateUs}:${sourceEnc.id}`).slice(0, 12)}`;
    const expectedTargetHash = targetEnc ? sha256(JSON.stringify(targetEnc.soap)) : "new";

    const payload: CopyForwardPayload = {
      patient_id: patient.id,
      target_encounter_id: targetEnc?.id ?? null,
      create_new: !targetEnc,
      new_encounter_id: newEncounterId,
      visit_date: resolvedDateUs,
      appointment_type: appointmentType,
      provider,
      start_time: startTime,
      source_encounter_id: sourceEnc.id,
      source_date: toUsDateString(sourceEnc.encounter_date) || sourceEnc.encounter_date,
      expected_target_hash: expectedTargetHash,
      protect_plan: protectPlan,
      exam_charge: examChargePreview.charge,
      ...(Object.keys(sectionOverrides).length ? { section_overrides: sectionOverrides } : {}),
    };

    const confirm_token = mintConfirmToken(
      caller.confirmSecret,
      { k: "copy_forward_reexam", u: caller.userId, w: caller.workspaceId, p: payload },
      now.getTime(),
    );

    const copyInitialExam = findInitialExam(encounters);
    const copyInitialOrthopedic: OrthopedicTest[] = copyInitialExam ? extractObjectiveOrthopedic(copyInitialExam.soap.objective) : [];
    const sourceDateUs = toUsDateString(sourceEnc.encounter_date) || sourceEnc.encounter_date;
    const previousRom = extractObjectiveRom(sourceEnc.soap.objective);
    const previousMusculature = extractObjectiveMusculature(sourceEnc.soap.objective);

    return {
      ok: true,
      recordId: targetEnc?.id ?? newEncounterId,
      data: {
        saved: false,
        patient: patientSummary(caller, patient),
        target: {
          encounter_id: targetEnc?.id ?? newEncounterId,
          creating_new_encounter: !targetEnc,
          visit_date: resolvedDateUs,
          appointment_type: appointmentType,
          provider,
        },
        source: {
          encounter_id: sourceEnc.id,
          visit_date: sourceDateUs,
          appointment_type: sourceEnc.appointment_type,
        },
        copy_plan: {
          sections_copied: previewCopy.copiedSections,
          sections_preserved: previewCopy.preservedSections,
          macros_copied: previewCopy.copiedMacroCount,
          rules_applied: previewCopy.rulesApplied,
        },
        previous_rom: previousRom,
        previous_musculature: previousMusculature,
        macro_choices: buildMacroChoicesForExam(
          [
            { soap: previewCopy.nextSoap ?? sourceEnc.soap, macroRuns: previewCopy.nextMacroRuns ?? sourceEnc.macro_runs },
            { soap: sourceEnc.soap, macroRuns: sourceEnc.macro_runs },
            ...(targetEnc ? [{ soap: targetEnc.soap, macroRuns: targetEnc.macro_runs }] : []),
          ],
          cfg.macroLibrary,
          cfg.macroLibrarySource,
        ),
        inspection_cleanup: inspectionCleanup,
        assessment_auto_selected: autoSections.assessmentAutoSelected,
        plan_auto_selected: autoSections.planAutoSelected,
        exam_charge_preview: examChargePreview.preview,
        initial_orthopedic_tests: copyInitialOrthopedic,
        previous_orthopedic_tests: copyInitialExam
          ? filterOrthopedicToInitial(extractObjectiveOrthopedic(sourceEnc.soap.objective), copyInitialOrthopedic)
          : extractObjectiveOrthopedic(sourceEnc.soap.objective),
        confirm_token,
        expires_in_minutes: Math.round(CONFIRM_TTL_MS / 60_000),
        next_step:
          "Show Mike what will be copied forward (and the previous ROM & Musculature baselines). Only after a clear yes, call goat_confirm_copy_forward_reexam with this confirm_token unchanged.",
        note: NOTHING_SENT,
      },
    };
  },
};

export const confirmCopyForwardReexamTool: ToolDef = {
  name: "goat_confirm_copy_forward_reexam",
  title: "Copy Forward Re-Exam (Confirm & Save)",
  logTitle: "Copied forward re-exam",
  kind: "confirm",
  area: "encounters",
  gate: encounterWriteGate,
  description:
    "Step 2 of 2. Saves the exact re-exam copy-forward previewed by goat_copy_forward_reexam. Call ONLY after the human explicitly confirms.",
  input: z.object({ confirm_token: z.string().trim().min(10).max(500_000) }),
  async run(caller, rawArgs, now): Promise<ToolResult> {
    const { confirm_token } = rawArgs as { confirm_token: string };
    const opened = openConfirmToken<CopyForwardPayload>(
      caller.confirmSecret,
      confirm_token,
      { k: "copy_forward_reexam", u: caller.userId, w: caller.workspaceId },
      now.getTime(),
    );
    if (!opened.ok) return { ok: false, reason: opened.why === "expired" ? "expired" : "input", refusal: TOKEN_REFUSAL[opened.why] };
    const p = opened.claims.p;

    const [cfg, patient] = await Promise.all([loadOfficeReportConfig(caller), loadPatientById(caller, p.patient_id)]);
    if (!cfg || patient === undefined) return { ok: false, reason: "error", refusal: CANT_READ };
    if (!patient) return { ok: false, reason: "other", refusal: "That patient no longer exists. Nothing was saved." };

    for (let attempt = 0; attempt < SAVE_TRIES; attempt++) {
      const sourceRes = await caller.encounters.encounterById(caller.workspaceId, p.source_encounter_id);
      if (!sourceRes.ok) return { ok: false, reason: "error", refusal: CANT_READ };
      const sourceEnc = sourceRes.data;
      if (!sourceEnc) return { ok: false, reason: "other", refusal: "The source encounter no longer exists. Nothing was saved." };
      // Only the orthopedic tests written in the patient's Initial Exam (same rule as the preview).
      const patientEncRes = await caller.encounters.encountersForPatient(caller.workspaceId, patient.id);
      const confirmInitial = patientEncRes.ok ? findInitialExam(patientEncRes.data) : null;
      const confirmInitialOrthopedic = confirmInitial ? extractObjectiveOrthopedic(confirmInitial.soap.objective) : [];
      const confirmPreviousOrthopedic = (html: string) =>
        confirmInitial
          ? filterOrthopedicToInitial(extractObjectiveOrthopedic(html), confirmInitialOrthopedic)
          : extractObjectiveOrthopedic(html);

      if (p.create_new) {
        const existingRes = await caller.encounters.encounterById(caller.workspaceId, p.new_encounter_id);
        if (!existingRes.ok) return { ok: false, reason: "error", refusal: CANT_READ };
        if (existingRes.data) {
          return {
            ok: true,
            repeat: true,
            recordId: existingRes.data.id,
            data: {
              saved: true,
              already_saved: true,
              encounter_id: existingRes.data.id,
              visit_date: p.visit_date,
              previous_rom: extractObjectiveRom(sourceEnc.soap.objective),
              previous_musculature: extractObjectiveMusculature(sourceEnc.soap.objective),
              previous_orthopedic_tests: confirmPreviousOrthopedic(sourceEnc.soap.objective),
              note: NOTHING_SENT,
            },
          };
        }

        const nowIso = now.toISOString();
        const copied = copyForwardSoap({
          sourceSoap: sourceEnc.soap,
          sourceMacroRuns: sourceEnc.macro_runs,
          sourceAppointmentType: sourceEnc.appointment_type,
          targetSoap: { subjective: "", objective: "", assessment: "", plan: "" },
          targetMacroRuns: [],
          targetAppointmentType: p.appointment_type,
          npObjectiveTrim: cfg.macroLibrary.saltDefaults.npObjectiveTrim ?? null,
          protectPlan: p.protect_plan,
          nowIso,
        });

        applyReexamObjectiveCleanup(copied.nextSoap, p.appointment_type);
        const autoSections = applyReexamAssessmentAndPlanRules({
          soap: copied.nextSoap,
          macroRuns: copied.nextMacroRuns,
          targetAppointmentType: p.appointment_type,
          sourceAppointmentType: sourceEnc.appointment_type,
          visitDateUs: p.visit_date,
          patient,
          macroLibrary: cfg.macroLibrary,
          protectPlan: p.protect_plan,
          nowIso,
          overrides: p.section_overrides,
          priorEncounters: patientEncRes.ok ? patientEncRes.data : [],
        });
        const examChargeToAdd = p.exam_charge ?? null;
        const row: EncounterInsertRow = {
          id: p.new_encounter_id,
          workspace_id: caller.workspaceId,
          patient_id: patient.id,
          patient_name: patient.full_name,
          provider: p.provider,
          appointment_type: p.appointment_type,
          encounter_date: p.visit_date,
          start_time: p.start_time,
          soap: copied.nextSoap,
          macro_runs: copied.nextMacroRuns,
          diagnoses: [...sourceEnc.diagnoses],
          charges: examChargeToAdd ? [examChargeToAdd] : [],
          signed: false,
          signed_at: "",
          created_at_record: nowIso,
          updated_at_record: nowIso,
        };
        const ins = await caller.encounters.insertEncounter(row);
        if (ins.ok) {
          return {
            ok: true,
            recordId: row.id,
            data: {
              saved: true,
              created_new_encounter: true,
              encounter_id: row.id,
              visit_date: p.visit_date,
              sections_copied: copied.copiedSections,
              sections_preserved: copied.preservedSections,
              macros_copied: copied.copiedMacroCount,
              rules_applied: copied.rulesApplied,
              assessment_auto_selected: autoSections.assessmentAutoSelected,
              plan_auto_selected: autoSections.planAutoSelected,
              exam_charge_added: examChargeToAdd,
              previous_rom: extractObjectiveRom(sourceEnc.soap.objective),
              previous_musculature: extractObjectiveMusculature(sourceEnc.soap.objective),
              previous_orthopedic_tests: confirmPreviousOrthopedic(sourceEnc.soap.objective),
              macro_choices: buildMacroChoicesForExam(
                [
                  { soap: copied.nextSoap, macroRuns: copied.nextMacroRuns },
                  { soap: sourceEnc.soap, macroRuns: sourceEnc.macro_runs },
                ],
                cfg.macroLibrary,
                cfg.macroLibrarySource,
                { includeSubjectiveFallback: true },
              ),
              note: NOTHING_SENT,
            },
          };
        }
        if (ins.conflict) continue;
        return { ok: false, reason: "error", refusal: `Couldn't save the new encounter (${ins.error}). Nothing was saved.` };
      }

      // Update existing unsigned encounter
      const targetId = p.target_encounter_id!;
      const targetRes = await caller.encounters.encounterById(caller.workspaceId, targetId);
      if (!targetRes.ok) return { ok: false, reason: "error", refusal: CANT_READ };
      const targetEnc = targetRes.data;
      if (!targetEnc) return { ok: false, reason: "other", refusal: "That encounter no longer exists. Nothing was saved." };
      if (targetEnc.signed) {
        return { ok: false, reason: "conflict", refusal: "That encounter was closed (signed) since the preview. Nothing was saved." };
      }

      const nowIso = now.toISOString();
      const copied = copyForwardSoap({
        sourceSoap: sourceEnc.soap,
        sourceMacroRuns: sourceEnc.macro_runs,
        sourceAppointmentType: sourceEnc.appointment_type,
        targetSoap: targetEnc.soap,
        targetMacroRuns: targetEnc.macro_runs,
        targetAppointmentType: targetEnc.appointment_type,
        npObjectiveTrim: cfg.macroLibrary.saltDefaults.npObjectiveTrim ?? null,
        protectPlan: p.protect_plan,
        nowIso,
      });

      applyReexamObjectiveCleanup(copied.nextSoap, targetEnc.appointment_type);
      const autoSections = applyReexamAssessmentAndPlanRules({
        soap: copied.nextSoap,
        macroRuns: copied.nextMacroRuns,
        targetAppointmentType: targetEnc.appointment_type,
        sourceAppointmentType: sourceEnc.appointment_type,
        visitDateUs: p.visit_date,
        patient,
        macroLibrary: cfg.macroLibrary,
        protectPlan: p.protect_plan,
        nowIso,
        overrides: p.section_overrides,
        priorEncounters: patientEncRes.ok ? patientEncRes.data : [],
      });
      const examChargeToAdd =
        p.exam_charge && !examChargeAlreadyOn(targetEnc.charges, p.exam_charge) ? p.exam_charge : null;
      // Idempotency: if the target already has identical plain text for every copied section
      const alreadySame = copied.copiedSections.every(
        (s) => htmlToPlainText(targetEnc.soap[s]) === htmlToPlainText(copied.nextSoap[s]),
      );
      if (alreadySame && !examChargeToAdd && sha256(JSON.stringify(targetEnc.soap)) !== p.expected_target_hash) {
        return {
          ok: true,
          repeat: true,
          recordId: targetEnc.id,
          data: {
            saved: true,
            already_saved: true,
            encounter_id: targetEnc.id,
            visit_date: p.visit_date,
            previous_rom: extractObjectiveRom(sourceEnc.soap.objective),
            previous_musculature: extractObjectiveMusculature(sourceEnc.soap.objective),
              previous_orthopedic_tests: confirmPreviousOrthopedic(sourceEnc.soap.objective),
            note: NOTHING_SENT,
          },
        };
      }

      // Concurrent edit protection
      if (sha256(JSON.stringify(targetEnc.soap)) !== p.expected_target_hash) {
        return {
          ok: false,
          reason: "conflict",
          refusal: "That encounter was edited in NoteGoat since the preview was made. Please run goat_copy_forward_reexam again to review the latest version.",
        };
      }

      const upd = await caller.encounters.updateEncounter(
        caller.workspaceId,
        targetEnc.id,
        targetEnc.updated_at,
        {
          soap: copied.nextSoap,
          macro_runs: copied.nextMacroRuns,
          ...(examChargeToAdd ? { charges: [...targetEnc.charges, examChargeToAdd] } : {}),
          updated_at_record: nowIso,
        },
      );
      if (upd.ok) {
        return {
          ok: true,
          recordId: targetEnc.id,
          data: {
            saved: true,
            encounter_id: targetEnc.id,
            visit_date: p.visit_date,
            sections_copied: copied.copiedSections,
            sections_preserved: copied.preservedSections,
            macros_copied: copied.copiedMacroCount,
            rules_applied: copied.rulesApplied,
            assessment_auto_selected: autoSections.assessmentAutoSelected,
            plan_auto_selected: autoSections.planAutoSelected,
            exam_charge_added: examChargeToAdd,
            previous_rom: extractObjectiveRom(sourceEnc.soap.objective),
            previous_musculature: extractObjectiveMusculature(sourceEnc.soap.objective),
            previous_orthopedic_tests: confirmPreviousOrthopedic(sourceEnc.soap.objective),
            macro_choices: buildMacroChoicesForExam(
              [
                { soap: copied.nextSoap, macroRuns: copied.nextMacroRuns },
                { soap: sourceEnc.soap, macroRuns: sourceEnc.macro_runs },
              ],
              cfg.macroLibrary,
              cfg.macroLibrarySource,
              { includeSubjectiveFallback: true },
            ),
            note: NOTHING_SENT,
          },
        };
      }
      if (!upd.conflict) {
        return { ok: false, reason: "error", refusal: `Couldn't save the copied encounter (${upd.error}). Nothing was saved.` };
      }
    }

    return {
      ok: false,
      reason: "conflict",
      refusal: "Someone else updated that encounter at the same time. Please preview again and confirm.",
    };
  },
};

// ============================================================================
// TOOL 4 & 5: goat_update_reexam_findings + goat_confirm_update_reexam_findings
// ============================================================================

export const romUpdateSchema = z.object({
  region: z.string().trim().min(1).max(60),
  movement: z.string().trim().min(1).max(80),
  degrees: z
    .union([z.number().min(0).max(360), z.string().trim().min(1).max(20)])
    .optional()
    .describe('New degrees, e.g. 30. "30/60" is also accepted; the "/60" normal stays as written unless normal is given.'),
  normal: z.number().min(0).max(360).optional(),
  quality: z.string().trim().min(1).max(80).optional(),
  pain: z.enum(["with pain", "without pain", "pain-limited"]).optional(),
  notes: z.string().trim().max(200).optional(),
});

export const musculatureUpdatesSchema = z.object({
  keep: z.array(z.string().trim().min(1).max(300)).max(50).optional(),
  mark_off: z
    .array(
      z.object({
        region: z.string().trim().max(60).optional(),
        match: z.string().trim().min(1).max(300),
        reason: z.string().trim().max(160).optional(),
      }),
    )
    .max(50)
    .optional(),
  modify: z
    .array(
      z.object({
        region: z.string().trim().max(60).optional(),
        from: z.string().trim().min(1).max(300),
        to: z.string().trim().min(1).max(400),
      }),
    )
    .max(50)
    .optional(),
  add: z
    .array(
      z.object({
        region: z.string().trim().min(1).max(60),
        text: z.string().trim().min(1).max(400),
      }),
    )
    .max(50)
    .optional(),
});

const orthoRefSchema = z.object({
  region: z.string().trim().max(60).optional(),
  match: z.string().trim().min(1).max(300),
  reason: z.string().trim().max(160).optional(),
});

export const orthopedicUpdatesSchema = z.object({
  keep: z.array(z.string().trim().min(1).max(300)).max(50).optional(),
  mark_negative: z
    .array(z.object({ region: z.string().trim().max(60).optional(), match: z.string().trim().min(1).max(300), result_text: z.string().trim().max(120).optional() }))
    .max(50)
    .optional(),
  mark_off: z.array(orthoRefSchema).max(50).optional(),
  remove: z.array(orthoRefSchema).max(50).optional(),
  modify: z
    .array(
      z.object({
        region: z.string().trim().max(60).optional(),
        match: z.string().trim().min(1).max(300).optional().describe("Which test to change (test name like \"Spurling's\", its id, or its sentence)."),
        from: z.string().trim().min(1).max(300).optional().describe("Old text (or part of it) to replace. Defaults to the whole matched test sentence."),
        to: z.string().trim().min(1).max(400),
      }),
    )
    .max(50)
    .optional(),
  add: z.array(z.object({ region: z.string().trim().max(60).optional(), text: z.string().trim().min(1).max(400) })).max(50).optional(),
});

export const promptUpdatesSchema = z
  .array(
    z.object({
      section: z.enum(["subjective", "objective", "assessment", "plan"]).optional().describe("SOAP section of the prompt. Optional when the prompt is unambiguous."),
      region: z.string().trim().max(60).optional().describe('Region / macro name from macro_choices, e.g. "Headaches", "Cervical", "Left Ankle/Foot".'),
      prompt_id: z.string().trim().max(120).optional().describe('Macro question id from macro_choices, e.g. "duration", "frequency", "palliative".'),
      label: z.string().trim().max(120).optional().describe('Macro question label, e.g. "Duration", "Provocative". Used when prompt_id is omitted.'),
      run_id: z.string().trim().max(120).optional().describe("run_id from macro_choices to target one exact macro."),
      to: z.union([z.string().trim().min(1).max(400), z.array(z.string().trim().min(1).max(200)).min(1).max(30)]).describe("New value: one exact option, or several exact options for a multi-select prompt."),
    }),
  )
  .max(60);

interface UpdateFindingsPayload {
  patient_id: string;
  encounter_id: string;
  visit_date: string;
  expected_objective_hash: string;
  next_objective_html: string;
  next_objective_hash: string;
  /** Other SOAP sections changed by prompt_updates (Subjective / Assessment / Plan). */
  section_updates?: Array<{ section: "subjective" | "assessment" | "plan"; expected_hash: string; next_html: string; next_hash: string }>;
  next_macro_runs?: unknown[] | null;
  expected_macro_runs_hash?: string;
  prompt_changed?: number;
  rom_changed: number;
  musculature_changed: number;
  orthopedic_changed: number;
}

export const updateReexamFindingsTool: ToolDef = {
  name: "goat_update_reexam_findings",
  title: "Update Re-Exam ROM, Musculature & Orthopedic Tests (Preview)",
  logTitle: "Previewed re-exam ROM & musculature updates",
  kind: "prepare",
  area: "encounters",
  gate: encounterWriteGate,
  description:
    "Step 1 of 2 (saves NOTHING). Previews updating Range of Motion (ROM), Musculature findings and/or Orthopedic tests on an unsigned re-exam encounter. Returns a side-by-side ROM comparison (previous vs new for every motion), a full Musculature diff (what it was, kept, marked off, modified, added), an Orthopedic test diff (previous, kept, marked off/negative, modified, added) plus the Initial Exam's orthopedic tests, and a confirm_token for goat_confirm_update_reexam_findings.",
  input: z.object({
    ...reportPatientLookupShape,
    encounter_id: z.string().trim().min(1).max(120).optional(),
    visit_date: z.string().trim().min(1).max(40).optional(),
    rom_updates: z.array(romUpdateSchema).max(60).optional(),
    musculature_updates: musculatureUpdatesSchema.optional(),
    orthopedic_updates: orthopedicUpdatesSchema.optional().describe("Orthopedic test changes: keep, mark_negative, mark_off / remove, modify (old -> new), add."),
    ortho_updates: orthopedicUpdatesSchema.optional().describe("Alias for orthopedic_updates."),
    prompt_updates: promptUpdatesSchema.optional().describe("Change any macro prompt chip in place (Subjective Pain, Duration, Frequency, Location, Provocative, Palliative, ...; Objective orthopedic / musculature / other prompts; Assessment / Plan prompts). Values must be exact NoteGoat macro options. The macro prompt chip is kept."),
  }),
  async run(caller, rawArgs, now): Promise<ToolResult> {
    const args = rawArgs as Record<string, unknown>;
    const arg = reportPatientArgOf(args);
    if (!arg) return { ok: false, reason: "input", refusal: MISSING_PATIENT };

    const romUpdates = (args.rom_updates as RomUpdateInput[] | undefined) ?? [];
    const muscUpdates = args.musculature_updates as MusculatureUpdatesInput | undefined;
    const hasMusc =
      Boolean(muscUpdates?.mark_off?.length) ||
      Boolean(muscUpdates?.modify?.length) ||
      Boolean(muscUpdates?.add?.length) ||
      Boolean(muscUpdates?.keep?.length);
    const orthoUpdates = (args.orthopedic_updates ?? args.ortho_updates) as OrthopedicUpdatesInput | undefined;
    const hasOrtho =
      Boolean(orthoUpdates?.mark_negative?.length) ||
      Boolean(orthoUpdates?.mark_off?.length) ||
      Boolean(orthoUpdates?.remove?.length) ||
      Boolean(orthoUpdates?.modify?.length) ||
      Boolean(orthoUpdates?.add?.length) ||
      Boolean(orthoUpdates?.keep?.length);
    const promptUpdates = (args.prompt_updates as MacroPromptUpdateInput[] | undefined) ?? [];
    if (!romUpdates.length && !hasMusc && !hasOrtho && !promptUpdates.length) {
      return { ok: false, reason: "input", refusal: "Please provide rom_updates, musculature_updates, orthopedic_updates and/or prompt_updates to preview." };
    }

    const patients = await loadPatientsForLookup(caller, arg, { isExplicitId: Boolean(args.patient_id) });
    if (!patients) return { ok: false, reason: "error", refusal: CANT_READ };
    const picked = pickCase(caller, patients, arg);
    if (!("patient" in picked)) return picked;
    const patient = picked.patient;
    const [encRes, officeCfg] = await Promise.all([
      caller.encounters.encountersForPatient(caller.workspaceId, patient.id),
      loadOfficeReportConfig(caller),
    ]);
    if (!encRes.ok) return { ok: false, reason: "error", refusal: CANT_READ };

    const encIdArg = str(args.encounter_id).trim();
    const visitDateUs = normalizeDateToUs(str(args.visit_date), isoDateInZone(now, caller.timezone));
    const targetEnc = encIdArg
      ? (encRes.data.find((e) => e.id === encIdArg) ?? null)
      : visitDateUs
        ? (encRes.data.find((e) => dateKey(e.encounter_date) === dateKey(visitDateUs)) ?? null)
        : null;

    if (!targetEnc) {
      return { ok: false, reason: "other", refusal: "I couldn't find that re-exam encounter. Provide encounter_id or visit_date." };
    }
    if (targetEnc.signed) {
      return {
        ok: false,
        reason: "conflict",
        refusal: `The encounter on ${toUsDateString(targetEnc.encounter_date) || targetEnc.encounter_date} is closed (signed). Reopen it in NoteGoat first before editing findings.`,
      };
    }

    let nextHtml = targetEnc.soap.objective ?? "";
    const romCfg = romUpdates.length ? officeCfg : null;
    const romRes = romUpdates.length
      ? applyObjectiveRomUpdates(
          nextHtml,
          romUpdates,
          buildRomChipLookup(
            romCfg?.macroLibrary.templates,
            targetEnc.macro_runs.find((r) => r.section === "objective")?.id ?? null,
          ),
        )
      : { html: nextHtml, comparison: [], changedCount: 0 };
    nextHtml = romRes.html;

    const muscRes = muscUpdates
      ? applyObjectiveMusculatureUpdates(nextHtml, muscUpdates)
      : {
          html: nextHtml,
          diff: {
            previous: extractObjectiveMusculature(nextHtml),
            kept: extractObjectiveMusculature(nextHtml),
            marked_off: [],
            modified: [],
            added: [],
          },
          changedCount: 0,
        };
    nextHtml = muscRes.html;

    const findingsInitial = findInitialExam(encRes.data);
    const initialOrthopedic: OrthopedicTest[] = findingsInitial ? extractObjectiveOrthopedic(findingsInitial.soap.objective) : [];
    const orthoRes = orthoUpdates && hasOrtho
      ? applyObjectiveOrthopedicUpdates(nextHtml, orthoUpdates, findingsInitial ? initialOrthopedic : undefined)
      : { html: nextHtml, diff: emptyOrthopedicDiff(nextHtml), changedCount: 0 };
    nextHtml = orthoRes.html;

    let promptRes: ReturnType<typeof applyMacroPromptUpdates> | null = null;
    let promptCfg: OfficeReportConfig | null = null;
    if (promptUpdates.length) {
      promptCfg = officeCfg;
      if (!promptCfg) return { ok: false, reason: "error", refusal: CANT_READ };
      promptRes = applyMacroPromptUpdates(
        { ...targetEnc.soap, objective: nextHtml },
        targetEnc.macro_runs,
        promptUpdates,
        promptCfg.macroLibrary,
      );
      nextHtml = promptRes.soap.objective;
    }

    const targetDateUs = toUsDateString(targetEnc.encounter_date) || targetEnc.encounter_date;
    const expectedHash = sha256(targetEnc.soap.objective ?? "");
    const nextHash = sha256(nextHtml);
    const sectionUpdates: NonNullable<UpdateFindingsPayload["section_updates"]> = [];
    if (promptRes) {
      for (const sec of ["subjective", "assessment", "plan"] as const) {
        const before = targetEnc.soap[sec] ?? "";
        const after = promptRes.soap[sec] ?? "";
        if (before !== after) sectionUpdates.push({ section: sec, expected_hash: sha256(before), next_html: after, next_hash: sha256(after) });
      }
    }
    const runsChanged = Boolean(promptRes && promptRes.changedCount && JSON.stringify(promptRes.macroRuns ?? null) !== JSON.stringify(targetEnc.macro_runs ?? null));

    const payload: UpdateFindingsPayload = {
      patient_id: patient.id,
      encounter_id: targetEnc.id,
      visit_date: targetDateUs,
      expected_objective_hash: expectedHash,
      next_objective_html: nextHtml,
      next_objective_hash: nextHash,
      rom_changed: romRes.changedCount,
      musculature_changed: muscRes.changedCount,
      orthopedic_changed: orthoRes.changedCount,
      ...(sectionUpdates.length ? { section_updates: sectionUpdates } : {}),
      ...(runsChanged ? { next_macro_runs: promptRes!.macroRuns, expected_macro_runs_hash: sha256(JSON.stringify(targetEnc.macro_runs ?? null)) } : {}),
      ...(promptRes ? { prompt_changed: promptRes.changedCount } : {}),
    };

    const confirm_token = mintConfirmToken(
      caller.confirmSecret,
      { k: "reexam_findings", u: caller.userId, w: caller.workspaceId, p: payload },
      now.getTime(),
    );

    return {
      ok: true,
      recordId: targetEnc.id,
      data: {
        saved: false,
        patient: patientSummary(caller, patient),
        encounter: {
          encounter_id: targetEnc.id,
          visit_date: targetDateUs,
          appointment_type: targetEnc.appointment_type,
        },
        rom_comparison: romRes.comparison,
        musculature_diff: muscRes.diff,
        orthopedic_diff: orthoRes.diff,
        initial_orthopedic_tests: initialOrthopedic,
        current_orthopedic_tests: extractObjectiveOrthopedic(targetEnc.soap.objective),
        ...(officeCfg
          ? {
              macro_choices: buildMacroChoicesForExam(
                [
                  {
                    soap: {
                      ...targetEnc.soap,
                      ...(promptRes ? promptRes.soap : {}),
                      objective: nextHtml,
                    },
                    macroRuns: promptRes?.macroRuns ?? targetEnc.macro_runs,
                  },
                ],
                officeCfg.macroLibrary,
                officeCfg.macroLibrarySource,
                { includeSubjectiveFallback: true },
              ),
            }
          : {}),
        objective_preview: htmlToPlainText(nextHtml).slice(0, 2000),
        ...(promptRes
          ? {
              prompt_changes: promptRes.changes,
              prompt_not_applied: promptRes.notApplied,
              ...(sectionUpdates.some((x) => x.section === "subjective")
                ? { subjective_preview: htmlToPlainText(promptRes.soap.subjective).slice(0, 2000) }
                : {}),
            }
          : {}),
        confirm_token,
        expires_in_minutes: Math.round(CONFIRM_TTL_MS / 60_000),
        next_step:
          "Show Mike the side-by-side ROM comparison, Musculature diff, and Orthopedic test diff (only tests from the Initial Exam unless Mike adds one). Only after a clear yes, call goat_confirm_update_reexam_findings with this confirm_token unchanged.",
        note: NOTHING_SENT,
      },
    };
  },
};

export const confirmUpdateReexamFindingsTool: ToolDef = {
  name: "goat_confirm_update_reexam_findings",
  title: "Update Re-Exam ROM, Musculature & Orthopedic Tests (Confirm & Save)",
  logTitle: "Updated re-exam ROM & musculature",
  kind: "confirm",
  area: "encounters",
  gate: encounterWriteGate,
  description:
    "Step 2 of 2. Saves the exact ROM and Musculature findings previewed by goat_update_reexam_findings. Call ONLY after the human explicitly confirms.",
  input: z.object({ confirm_token: z.string().trim().min(10).max(500_000) }),
  async run(caller, rawArgs, now): Promise<ToolResult> {
    const { confirm_token } = rawArgs as { confirm_token: string };
    const opened = openConfirmToken<UpdateFindingsPayload>(
      caller.confirmSecret,
      confirm_token,
      { k: "reexam_findings", u: caller.userId, w: caller.workspaceId },
      now.getTime(),
    );
    if (!opened.ok) return { ok: false, reason: opened.why === "expired" ? "expired" : "input", refusal: TOKEN_REFUSAL[opened.why] };
    const p = opened.claims.p;

    for (let attempt = 0; attempt < SAVE_TRIES; attempt++) {
      const encRes = await caller.encounters.encounterById(caller.workspaceId, p.encounter_id);
      if (!encRes.ok) return { ok: false, reason: "error", refusal: CANT_READ };
      const enc = encRes.data;
      if (!enc) return { ok: false, reason: "other", refusal: "That encounter no longer exists. Nothing was saved." };
      if (enc.signed) return { ok: false, reason: "conflict", refusal: "That encounter was closed (signed) since the preview. Nothing was saved." };

      const currentHash = sha256(enc.soap.objective ?? "");
      const sectionsDone = (p.section_updates ?? []).every((x) => sha256(enc.soap[x.section] ?? "") === x.next_hash);
      const sectionsUnchanged = (p.section_updates ?? []).every((x) => {
        const h = sha256(enc.soap[x.section] ?? "");
        return h === x.expected_hash || h === x.next_hash;
      });
      if (currentHash === p.next_objective_hash && sectionsDone) {
        return {
          ok: true,
          repeat: true,
          recordId: enc.id,
          data: {
            saved: true,
            already_saved: true,
            encounter_id: enc.id,
            visit_date: p.visit_date,
            rom_changed: p.rom_changed,
            musculature_changed: p.musculature_changed,
            orthopedic_changed: p.orthopedic_changed ?? 0,
            ...(p.prompt_changed !== undefined ? { prompt_changed: p.prompt_changed } : {}),
            note: NOTHING_SENT,
          },
        };
      }
      if (currentHash !== p.expected_objective_hash || !sectionsUnchanged) {
        return {
          ok: false,
          reason: "conflict",
          refusal: "That encounter's Objective section was edited in NoteGoat since the preview. Please preview again so nothing is overwritten.",
        };
      }

      const nowIso = now.toISOString();
      const upd = await caller.encounters.updateEncounter(
        caller.workspaceId,
        enc.id,
        enc.updated_at,
        {
          soap: {
            ...enc.soap,
            objective: p.next_objective_html,
            ...Object.fromEntries((p.section_updates ?? []).map((x) => [x.section, x.next_html])),
          },
          ...(p.next_macro_runs && p.expected_macro_runs_hash === sha256(JSON.stringify(enc.macro_runs ?? null))
            ? { macro_runs: p.next_macro_runs as typeof enc.macro_runs }
            : {}),
          updated_at_record: nowIso,
        },
      );
      if (upd.ok) {
        return {
          ok: true,
          recordId: enc.id,
          data: {
            saved: true,
            encounter_id: enc.id,
            visit_date: p.visit_date,
            rom_changed: p.rom_changed,
            musculature_changed: p.musculature_changed,
            orthopedic_changed: p.orthopedic_changed ?? 0,
            ...(p.prompt_changed !== undefined ? { prompt_changed: p.prompt_changed } : {}),
            note: NOTHING_SENT,
          },
        };
      }
      if (!upd.conflict) {
        return { ok: false, reason: "error", refusal: `Couldn't save the findings (${upd.error}). Nothing was saved.` };
      }
    }

    return {
      ok: false,
      reason: "conflict",
      refusal: "Someone else updated that encounter at the same time. Please preview again and confirm.",
    };
  },
};

// ============================================================================
// TOOL 6 & 7: goat_apply_mri_reviewed + goat_confirm_apply_mri_reviewed
// ============================================================================

interface ApplyMriReviewedPayload {
  patient_id: string;
  encounter_id: string;
  visit_date: string;
  mri_date: string;
  section: EncounterSection;
  apply_macro: boolean;
  macro_id: string;
  macro_name: string;
  macro_run_id: string;
  macro_html: string;
  macro_plain: string;
  macro_answers: Record<string, string | string[]>;
  add_charge: boolean;
  charge: EncounterChargeEntry | null;
  expected_section_hash: string;
  expected_charge_count: number;
  /** Why the MRI Evaluation charge was skipped (exam visit / exam charge present). */
  charge_skipped_reason?: string | null;
}

export const applyMriReviewedTool: ToolDef = {
  name: "goat_apply_mri_reviewed",
  title: "Apply MRIs Reviewed Macro & MRI Evaluation Charge (Preview)",
  logTitle: "Previewed MRIs Reviewed macro & charge",
  kind: "prepare",
  area: "encounters",
  gate: encounterWriteGate,
  description:
    "Step 1 of 2 (saves NOTHING). Auto-expands NoteGoat's exact 'MRIs reviewed' macro (checking workspace custom macros first, filling the MRI date and regions from the patient's MRI referrals if omitted, applying drop-blank rules) AND resolves the office's exact MRI evaluation charge using the effective-date Price Schedule for that visit date — with duplicate-macro and duplicate-charge protection. Returns a confirm_token for goat_confirm_apply_mri_reviewed.",
  input: z.object({
    ...reportPatientLookupShape,
    mri_completed_date: z.string().trim().min(1).max(40).optional().describe("The date the MRI was completed/taken (MM/DD/YYYY or YYYY-MM-DD) — NOT the review visit date. Preferred over mri_date."),
    mri_date: z.string().trim().min(1).max(40).optional().describe("Backward-compatible alias for mri_completed_date: the date the MRI was completed/taken (MM/DD/YYYY or YYYY-MM-DD), NOT the review visit date."),
    encounter_id: z.string().trim().min(1).max(120).optional().describe("Optional target encounter id. If omitted, resolves by visit_date, then encounter on mri_date, then latest unsigned encounter on/after mri_date."),
    visit_date: z.string().trim().min(1).max(40).optional().describe("Optional visit date of the encounter where the MRI review is documented."),
    regions: z.array(z.string().trim().min(1).max(80)).max(12).optional().describe("Optional MRI body regions (auto-prefilled from the patient's MRI referrals on file if omitted)."),
    add_charge: z.boolean().optional().describe("Whether to also add the office's MRI evaluation charge (default: true). Requires Billing edit permission."),
    charge_code: z.string().trim().min(1).max(40).optional().describe("Optional CPT code or treatment name override for the MRI evaluation charge."),
    section: z.enum(["subjective", "objective", "assessment", "plan"]).optional().describe("Optional SOAP section override (defaults to the macro's configured section)."),
  }),
  async run(caller, rawArgs, now): Promise<ToolResult> {
    const args = rawArgs as Record<string, unknown>;
    const arg = reportPatientArgOf(args);
    if (!arg) return { ok: false, reason: "input", refusal: MISSING_PATIENT };

    const addCharge = args.add_charge !== false;
    const billingErrEarly = addCharge ? mriBillingGateError(caller) : null;

    const rawMriDate = str(args.mri_completed_date).trim() || str(args.mri_date).trim();
    const mriDateUs = normalizeDateToUs(rawMriDate, isoDateInZone(now, caller.timezone));
    if (!mriDateUs) {
      return { ok: false, reason: "input", refusal: "Please provide a valid mri_completed_date (or mri_date) in MM/DD/YYYY or YYYY-MM-DD format (the date the MRI was taken/completed, not the review date)." };
    }

    const patients = await loadPatientsForLookup(caller, arg, { isExplicitId: Boolean(args.patient_id) });
    if (!patients) return { ok: false, reason: "error", refusal: CANT_READ };
    const picked = pickCase(caller, patients, arg);
    if (!("patient" in picked)) return picked;
    const patient = picked.patient;
    const [encRes, cfg] = await Promise.all([
      caller.encounters.encountersForPatient(caller.workspaceId, patient.id),
      loadOfficeReportConfig(caller),
    ]);
    if (!encRes.ok || !cfg) return { ok: false, reason: "error", refusal: CANT_READ };

    const encounters = sortEncountersChrono(encRes.data);
    const encIdArg = str(args.encounter_id).trim();
    const visitDateUs = normalizeDateToUs(str(args.visit_date), isoDateInZone(now, caller.timezone));
    const mriKey = dateKey(mriDateUs) ?? 0;

    let targetEnc: EncounterFullRow | null = null;
    if (encIdArg) {
      targetEnc = encounters.find((e) => e.id === encIdArg) ?? null;
    } else if (visitDateUs) {
      const vk = dateKey(visitDateUs);
      targetEnc = encounters.find((e) => dateKey(e.encounter_date) === vk) ?? null;
    } else {
      targetEnc =
        encounters.find((e) => dateKey(e.encounter_date) === mriKey) ??
        [...encounters].reverse().find((e) => !e.signed && (dateKey(e.encounter_date) ?? 0) >= mriKey) ??
        null;
    }

    if (!targetEnc) {
      return {
        ok: false,
        reason: "other",
        refusal: `I couldn't find an unsigned encounter for ${displayName(patient.full_name)} on or after ${mriDateUs}. Provide encounter_id or visit_date.`,
      };
    }
    if (targetEnc.signed) {
      return {
        ok: false,
        reason: "conflict",
        refusal: `The encounter on ${toUsDateString(targetEnc.encounter_date) || targetEnc.encounter_date} is closed (signed). Reopen it in NoteGoat first before applying the MRIs Reviewed macro or charge.`,
      };
    }

    const resolvedVisitDateUs = toUsDateString(targetEnc.encounter_date) || targetEnc.encounter_date;
    const explicitRegions = Array.isArray(args.regions) ? (args.regions as string[]) : [];
    const regions = explicitRegions.length ? explicitRegions : extractMriRegionsFromPatient(patient, mriDateUs);
    const sectionOverride = args.section as EncounterSection | undefined;

    const macroRes = renderMriReviewedMacro({
      library: cfg.macroLibrary,
      mriDateUs,
      regions,
      renderContext: buildRenderContext(patient, resolvedVisitDateUs),
      dateContext: buildMacroDateContext(patient, resolvedVisitDateUs),
      existingSectionHtml: targetEnc.soap[sectionOverride ?? findMriReviewedMacro(cfg.macroLibrary).section] ?? "",
      existingMacroRuns: targetEnc.macro_runs,
      sectionOverride,
    });

    // Rule: never add the MRI Evaluation charge on an exam visit (Re-Exam,
    // Discharge / Final Exam, Initial Exam) or when an E&M exam evaluation
    // charge is already on the visit.
    const mriChargeSkipReason = addCharge ? mriEvaluationSkipReason(targetEnc.appointment_type, targetEnc.charges) : null;
    if (addCharge && !mriChargeSkipReason && billingErrEarly) return billingErrEarly;
    const chargeRes = addCharge
      ? resolveMriEvaluationCharge({
          billingLibrary: cfg.billingLibrary,
          priceSchedules: cfg.priceSchedules,
          serviceDateUs: resolvedVisitDateUs,
          existingCharges: targetEnc.charges,
          chargeCodeOverride: str(args.charge_code) || undefined,
          now,
        })
      : null;

    if (addCharge && !mriChargeSkipReason && chargeRes && !chargeRes.found) {
      return {
        ok: false,
        reason: "other",
        refusal:
          "No active MRI evaluation treatment macro was found in this office's Billing Macros (Settings → Billing). Add it there, pass a charge_code override, or pass add_charge: false to apply only the macro.",
      };
    }

    const willApplyMacro = !macroRes.alreadyApplied;
    const willAddCharge = Boolean(addCharge && !mriChargeSkipReason && chargeRes?.found && !chargeRes.alreadyPresent);

    if (!willApplyMacro && !willAddCharge) {
      return {
        ok: true,
        recordId: targetEnc.id,
        data: {
          saved: false,
          already_complete: true,
          message: mriChargeSkipReason
            ? `The MRIs Reviewed note for ${mriDateUs} is already on the ${resolvedVisitDateUs} encounter. ${mriChargeSkipReason}. Nothing to change.`
            : `Both the MRIs Reviewed note for ${mriDateUs} and the MRI evaluation charge are already on the ${resolvedVisitDateUs} encounter. Nothing to change.`,
          ...(mriChargeSkipReason ? { charge_skipped_reason: mriChargeSkipReason } : {}),
          encounter: {
            encounter_id: targetEnc.id,
            visit_date: resolvedVisitDateUs,
            appointment_type: targetEnc.appointment_type,
          },
          macro_preview: {
            source: macroRes.source,
            button_name: macroRes.buttonName,
            section: macroRes.section,
            rendered_text: macroRes.plainText,
            already_applied: true,
          },
          charge_preview: chargeRes
            ? {
                name: chargeRes.name,
                procedure_code: chargeRes.procedureCode,
                unit_price: chargeRes.unitPrice,
                units: chargeRes.units,
                service_date: chargeRes.serviceDateUs,
                price_list_label: chargeRes.priceListLabel,
                already_present: true,
              }
            : null,
          note: NOTHING_SENT,
        },
      };
    }

    const newCharge = willAddCharge && chargeRes ? buildChargeEntry(chargeRes) : null;
    const payload: ApplyMriReviewedPayload = {
      patient_id: patient.id,
      encounter_id: targetEnc.id,
      visit_date: resolvedVisitDateUs,
      mri_date: mriDateUs,
      section: macroRes.section,
      apply_macro: willApplyMacro,
      macro_id: macroRes.macroId,
      macro_name: macroRes.buttonName,
      macro_run_id: macroRes.runId,
      macro_html: macroRes.html,
      macro_plain: macroRes.plainText,
      macro_answers: macroRes.answers,
      add_charge: willAddCharge,
      charge: newCharge,
      expected_section_hash: sha256(targetEnc.soap[macroRes.section] ?? ""),
      expected_charge_count: targetEnc.charges.length,
      charge_skipped_reason: mriChargeSkipReason,
    };

    const confirm_token = mintConfirmToken(
      caller.confirmSecret,
      { k: "mri_reviewed", u: caller.userId, w: caller.workspaceId, p: payload },
      now.getTime(),
    );

    return {
      ok: true,
      recordId: targetEnc.id,
      data: {
        saved: false,
        patient: patientSummary(caller, patient),
        encounter: {
          encounter_id: targetEnc.id,
          visit_date: resolvedVisitDateUs,
          appointment_type: targetEnc.appointment_type,
        },
        macro_preview: {
          will_apply: willApplyMacro,
          already_applied: macroRes.alreadyApplied,
          source: macroRes.source,
          macro_id: macroRes.macroId,
          button_name: macroRes.buttonName,
          section: macroRes.section,
          mri_completed_date: mriDateUs,
          mri_date: mriDateUs,
          regions: macroRes.regionsUsed,
          rendered_text: macroRes.plainText,
        },
        ...(mriChargeSkipReason ? { charge_skipped_reason: mriChargeSkipReason } : {}),
        charge_preview: mriChargeSkipReason
          ? { will_add: false, skipped: true, skipped_reason: mriChargeSkipReason }
          : chargeRes
          ? {
              will_add: willAddCharge,
              already_present: chargeRes.alreadyPresent,
              name: chargeRes.name,
              procedure_code: chargeRes.procedureCode,
              unit_price: chargeRes.unitPrice,
              units: chargeRes.units,
              service_date: chargeRes.serviceDateUs,
              price_list_label: chargeRes.priceListLabel,
            }
          : null,
        confirm_token,
        expires_in_minutes: Math.round(CONFIRM_TTL_MS / 60_000),
        next_step:
          "Show Mike the exact MRIs Reviewed text and MRI evaluation charge (code, date, price). Only after a clear yes, call goat_confirm_apply_mri_reviewed with this confirm_token unchanged.",
        note: NOTHING_SENT,
      },
    };
  },
};

export const confirmApplyMriReviewedTool: ToolDef = {
  name: "goat_confirm_apply_mri_reviewed",
  title: "Apply MRIs Reviewed Macro & MRI Evaluation Charge (Confirm & Save)",
  logTitle: "Applied MRIs Reviewed macro & charge",
  kind: "confirm",
  area: "encounters",
  gate: encounterWriteGate,
  description:
    "Step 2 of 2. Saves the exact MRIs Reviewed macro and/or MRI evaluation charge previewed by goat_apply_mri_reviewed. Call ONLY after the human explicitly confirms.",
  input: z.object({ confirm_token: z.string().trim().min(10).max(500_000) }),
  async run(caller, rawArgs, now): Promise<ToolResult> {
    const { confirm_token } = rawArgs as { confirm_token: string };
    const opened = openConfirmToken<ApplyMriReviewedPayload>(
      caller.confirmSecret,
      confirm_token,
      { k: "mri_reviewed", u: caller.userId, w: caller.workspaceId },
      now.getTime(),
    );
    if (!opened.ok) return { ok: false, reason: opened.why === "expired" ? "expired" : "input", refusal: TOKEN_REFUSAL[opened.why] };
    const p = opened.claims.p;

    if (p.add_charge) {
      const billingErr = mriBillingGateError(caller);
      if (billingErr) return billingErr;
    }

    for (let attempt = 0; attempt < SAVE_TRIES; attempt++) {
      const encRes = await caller.encounters.encounterById(caller.workspaceId, p.encounter_id);
      if (!encRes.ok) return { ok: false, reason: "error", refusal: CANT_READ };
      const enc = encRes.data;
      if (!enc) return { ok: false, reason: "other", refusal: "That encounter no longer exists. Nothing was saved." };
      if (enc.signed) return { ok: false, reason: "conflict", refusal: "That encounter was closed (signed) since the preview. Nothing was saved." };

      const currentSectionHtml = enc.soap[p.section] ?? "";
      const macroAlreadyThere =
        !p.apply_macro ||
        htmlToPlainText(currentSectionHtml).toLowerCase().includes(p.macro_plain.toLowerCase()) ||
        enc.macro_runs.some((r) => r.id === p.macro_run_id);

      const chargeAlreadyThere =
        !p.add_charge ||
        !p.charge ||
        enc.charges.some(
          (c) =>
            c.id === p.charge!.id ||
            (p.charge!.treatmentMacroId && c.treatmentMacroId === p.charge!.treatmentMacroId) ||
            (p.charge!.procedureCode &&
              c.procedureCode.trim().toUpperCase() === p.charge!.procedureCode.trim().toUpperCase()),
        );

      if (macroAlreadyThere && chargeAlreadyThere) {
        return {
          ok: true,
          repeat: true,
          recordId: enc.id,
          data: {
            saved: true,
            already_saved: true,
            encounter_id: enc.id,
            visit_date: p.visit_date,
            mri_completed_date: p.mri_date,
            mri_date: p.mri_date,
            macro_applied: false,
            charge_added: false,
            note: NOTHING_SENT,
          },
        };
      }

      if (p.apply_macro && sha256(currentSectionHtml) !== p.expected_section_hash) {
        return {
          ok: false,
          reason: "conflict",
          refusal: `That encounter's ${p.section} section was edited in NoteGoat since the preview. Please preview again before saving.`,
        };
      }

      const nowIso = now.toISOString();
      const nextSoap = { ...enc.soap };
      const nextMacroRuns: EncounterMacroRunRecord[] = [...enc.macro_runs];
      const nextCharges: EncounterChargeEntry[] = [...enc.charges];

      let appliedMacroNow = false;
      if (p.apply_macro && !macroAlreadyThere) {
        nextSoap[p.section] = currentSectionHtml.trim()
          ? `${currentSectionHtml.trim()}\n${p.macro_html}`
          : p.macro_html;
        nextMacroRuns.push({
          id: p.macro_run_id,
          section: p.section,
          macroId: p.macro_id,
          macroName: p.macro_name,
          body: p.macro_html,
          answers: p.macro_answers,
          generatedText: p.macro_html,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        appliedMacroNow = true;
      }

      let addedChargeNow = false;
      // Re-check the exam guard at save time (visit type / charges may have changed since preview).
      const confirmSkipReason = p.add_charge ? mriEvaluationSkipReason(enc.appointment_type, enc.charges) : null;
      if (p.add_charge && p.charge && !chargeAlreadyThere && !confirmSkipReason) {
        nextCharges.push(p.charge);
        addedChargeNow = true;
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
        noteTitsRule("BILL-02");
        return {
          ok: true,
          recordId: enc.id,
          data: {
            saved: true,
            encounter_id: enc.id,
            visit_date: p.visit_date,
            mri_completed_date: p.mri_date,
            mri_date: p.mri_date,
            section: p.section,
            macro_applied: appliedMacroNow,
            charge_added: addedChargeNow,
            charge: addedChargeNow ? p.charge : null,
            ...(p.charge_skipped_reason || confirmSkipReason
              ? { charge_skipped_reason: confirmSkipReason ?? p.charge_skipped_reason }
              : {}),
            note: NOTHING_SENT,
          },
        };
      }
      if (!upd.conflict) {
        return { ok: false, reason: "error", refusal: `Couldn't save the MRIs Reviewed update (${upd.error}). Nothing was saved.` };
      }
    }

    return {
      ok: false,
      reason: "conflict",
      refusal: "Someone else updated that encounter at the same time. Please preview again and confirm.",
    };
  },
};


// ============================================================================
// TOOL 8 & 9: goat_apply_specialist_sent_macro + goat_confirm_apply_specialist_sent_macro
// ============================================================================

interface ApplySpecialistSentPayload {
  patient_id: string;
  encounter_id: string;
  visit_date: string;
  sent_date: string;
  specialist_display: string;
  section: EncounterSection;
  macro_id: string;
  macro_name: string;
  macro_run_id: string;
  macro_html: string;
  macro_plain: string;
  macro_answers: Record<string, string | string[]>;
  expected_section_hash: string;
}

export const applySpecialistSentMacroTool: ToolDef = {
  name: "goat_apply_specialist_sent_macro",
  title: "Apply Specialist Sent Macro (Preview)",
  logTitle: "Previewed Specialist Sent macro",
  kind: "prepare",
  area: "encounters",
  gate: encounterWriteGate,
  description:
    "Step 1 of 2 (saves NOTHING). Whenever a patient's specialist referral is marked Sent on a date, previews applying NoteGoat's exact specialist-referral macro (checking workspace custom macros with {{SPECIALIST_REFERRED}} first, then built-in fallback) into the encounter on that Sent Date. Refuses signed encounters and prevents duplicate macros. Returns a confirm_token for goat_confirm_apply_specialist_sent_macro.",
  input: z.object({
    ...reportPatientLookupShape,
    sent_date: z.string().trim().min(1).max(40).optional().describe("The Specialist Sent Date (MM/DD/YYYY or YYYY-MM-DD). Auto-resolved from the patient's specialist referrals if omitted and unambiguous."),
    specialist_name: z.string().trim().min(1).max(160).optional().describe("Optional specialist name (auto-resolved from the matching specialist referral on sent_date if omitted)."),
    specialty: z.string().trim().min(1).max(120).optional().describe("Optional specialty (e.g. Pain Management, Orthopedic Surgery)."),
    regions: z.array(z.string().trim().min(1).max(80)).max(12).optional().describe("Optional body regions."),
    encounter_id: z.string().trim().min(1).max(120).optional().describe("Optional target encounter id (defaults to the encounter on sent_date)."),
    visit_date: z.string().trim().min(1).max(40).optional().describe("Optional target visit date override (defaults to sent_date)."),
    section: z.enum(["subjective", "objective", "assessment", "plan"]).optional().describe("Optional SOAP section override (defaults to the macro's configured section, e.g. plan)."),
  }),
  async run(caller, rawArgs, now): Promise<ToolResult> {
    const args = rawArgs as Record<string, unknown>;
    const arg = reportPatientArgOf(args);
    if (!arg) return { ok: false, reason: "input", refusal: MISSING_PATIENT };

    const patients = await loadPatientsForLookup(caller, arg, { isExplicitId: Boolean(args.patient_id) });
    if (!patients) return { ok: false, reason: "error", refusal: CANT_READ };
    const picked = pickCase(caller, patients, arg);
    if (!("patient" in picked)) return picked;
    const patient = picked.patient;

    const [encRes, cfg] = await Promise.all([
      caller.encounters.encountersForPatient(caller.workspaceId, patient.id),
      loadOfficeReportConfig(caller),
    ]);
    if (!encRes.ok || !cfg) return { ok: false, reason: "error", refusal: CANT_READ };

    const todayIso = isoDateInZone(now, caller.timezone);
    const specRefs = asSpecialistReferralsWithSent(patient);
    let sentDateUs = normalizeDateToUs(str(args.sent_date), todayIso);
    let specialistName = str(args.specialist_name).trim();
    let specialty = str(args.specialty).trim();
    let regions = Array.isArray(args.regions) ? (args.regions as string[]) : [];

    if (!sentDateUs) {
      if (specRefs.length === 0) {
        return {
          ok: false,
          reason: "input",
          refusal: `No specialist referral with a Sent Date was found for ${displayName(patient.full_name)}. Provide sent_date explicitly.`,
        };
      }
      if (specRefs.length > 1) {
        return {
          ok: true,
          data: {
            needs_choice: true,
            message: "More than one specialist referral has a Sent Date. Ask Mike which one to apply.",
            candidates: specRefs.map((r) => ({
              specialist: r.specialist,
              specialty: r.specialty,
              sent_date: r.sentDateUs,
              regions: r.regions,
            })),
          },
        };
      }
      sentDateUs = specRefs[0].sentDateUs;
    }

    // Fill specialist details from the matching referral on sentDateUs when omitted.
    const sentKey = dateKey(sentDateUs);
    const matchedRef =
      specRefs.find((r) => dateKey(r.sentDateUs) === sentKey) ??
      (specRefs.length === 1 ? specRefs[0] : null);
    if (!specialistName && matchedRef?.specialist) specialistName = matchedRef.specialist;
    if (!specialty && matchedRef?.specialty) specialty = matchedRef.specialty;
    if (!regions.length && matchedRef?.regions?.length) regions = matchedRef.regions;

    const encounters = sortEncountersChrono(encRes.data);
    const encIdArg = str(args.encounter_id).trim();
    const visitDateOverrideUs = normalizeDateToUs(str(args.visit_date), todayIso);
    const targetDateKey = dateKey(visitDateOverrideUs ?? sentDateUs);

    const targetEnc = encIdArg
      ? (encounters.find((e) => e.id === encIdArg) ?? null)
      : (encounters.find((e) => dateKey(e.encounter_date) === targetDateKey) ?? null);

    if (!targetEnc) {
      return {
        ok: false,
        reason: "other",
        refusal: `I couldn't find an encounter on ${visitDateOverrideUs ?? sentDateUs} for ${displayName(patient.full_name)}. Create or copy forward that visit first, or pass encounter_id / visit_date.`,
      };
    }
    if (targetEnc.signed) {
      return {
        ok: false,
        reason: "conflict",
        refusal: `The encounter on ${toUsDateString(targetEnc.encounter_date) || targetEnc.encounter_date} is closed (signed). Reopen it in NoteGoat first before applying the Specialist Sent macro.`,
      };
    }

    const resolvedVisitDateUs = toUsDateString(targetEnc.encounter_date) || targetEnc.encounter_date;
    const sectionOverride = args.section as EncounterSection | undefined;
    const defaultSection = findSpecialistSentMacro(cfg.macroLibrary).section;

    const macroRes = renderSpecialistSentMacro({
      library: cfg.macroLibrary,
      sentDateUs,
      specialistName,
      specialty,
      regions,
      renderContext: buildRenderContext(patient, resolvedVisitDateUs),
      dateContext: buildMacroDateContext(patient, resolvedVisitDateUs),
      existingSectionHtml: targetEnc.soap[sectionOverride ?? defaultSection] ?? "",
      existingMacroRuns: targetEnc.macro_runs,
      sectionOverride,
    });

    if (macroRes.alreadyApplied) {
      return {
        ok: true,
        recordId: targetEnc.id,
        data: {
          saved: false,
          already_complete: true,
          message: `The Specialist Sent macro for ${macroRes.specialistDisplay || "this referral"} on ${sentDateUs} is already on the ${resolvedVisitDateUs} encounter. Nothing to change.`,
          encounter: {
            encounter_id: targetEnc.id,
            visit_date: resolvedVisitDateUs,
            appointment_type: targetEnc.appointment_type,
          },
          macro_preview: {
            source: macroRes.source,
            button_name: macroRes.buttonName,
            section: macroRes.section,
            rendered_text: macroRes.plainText,
            already_applied: true,
          },
          note: NOTHING_SENT,
        },
      };
    }

    const payload: ApplySpecialistSentPayload = {
      patient_id: patient.id,
      encounter_id: targetEnc.id,
      visit_date: resolvedVisitDateUs,
      sent_date: sentDateUs,
      specialist_display: macroRes.specialistDisplay,
      section: macroRes.section,
      macro_id: macroRes.macroId,
      macro_name: macroRes.buttonName,
      macro_run_id: macroRes.runId,
      macro_html: macroRes.html,
      macro_plain: macroRes.plainText,
      macro_answers: macroRes.answers,
      expected_section_hash: sha256(targetEnc.soap[macroRes.section] ?? ""),
    };

    const confirm_token = mintConfirmToken(
      caller.confirmSecret,
      { k: "specialist_sent_macro", u: caller.userId, w: caller.workspaceId, p: payload },
      now.getTime(),
    );

    return {
      ok: true,
      recordId: targetEnc.id,
      data: {
        saved: false,
        patient: patientSummary(caller, patient),
        encounter: {
          encounter_id: targetEnc.id,
          visit_date: resolvedVisitDateUs,
          appointment_type: targetEnc.appointment_type,
        },
        macro_preview: {
          will_apply: true,
          already_applied: false,
          source: macroRes.source,
          macro_id: macroRes.macroId,
          button_name: macroRes.buttonName,
          section: macroRes.section,
          sent_date: sentDateUs,
          specialist: macroRes.specialistDisplay,
          regions: macroRes.regionsUsed,
          rendered_text: macroRes.plainText,
        },
        confirm_token,
        expires_in_minutes: Math.round(CONFIRM_TTL_MS / 60_000),
        next_step:
          "Show Mike the exact Specialist Sent macro text and target encounter date/section. Only after a clear yes, call goat_confirm_apply_specialist_sent_macro with this confirm_token unchanged.",
        note: NOTHING_SENT,
      },
    };
  },
};

export const confirmApplySpecialistSentMacroTool: ToolDef = {
  name: "goat_confirm_apply_specialist_sent_macro",
  title: "Apply Specialist Sent Macro (Confirm & Save)",
  logTitle: "Applied Specialist Sent macro",
  kind: "confirm",
  area: "encounters",
  gate: encounterWriteGate,
  description:
    "Step 2 of 2. Saves the exact Specialist Sent macro previewed by goat_apply_specialist_sent_macro. Call ONLY after the human explicitly confirms.",
  input: z.object({ confirm_token: z.string().trim().min(10).max(500_000) }),
  async run(caller, rawArgs, now): Promise<ToolResult> {
    const { confirm_token } = rawArgs as { confirm_token: string };
    const opened = openConfirmToken<ApplySpecialistSentPayload>(
      caller.confirmSecret,
      confirm_token,
      { k: "specialist_sent_macro", u: caller.userId, w: caller.workspaceId },
      now.getTime(),
    );
    if (!opened.ok) {
      return {
        ok: false,
        reason: opened.why === "expired" ? "expired" : "input",
        refusal: TOKEN_REFUSAL[opened.why],
      };
    }
    const p = opened.claims.p;

    for (let attempt = 0; attempt < SAVE_TRIES; attempt++) {
      const encRes = await caller.encounters.encounterById(caller.workspaceId, p.encounter_id);
      if (!encRes.ok) return { ok: false, reason: "error", refusal: CANT_READ };
      const enc = encRes.data;
      if (!enc) return { ok: false, reason: "other", refusal: "That encounter no longer exists. Nothing was saved." };
      if (enc.signed) return { ok: false, reason: "conflict", refusal: "That encounter was closed (signed) since the preview. Nothing was saved." };

      const currentSectionHtml = enc.soap[p.section] ?? "";
      const alreadyThere =
        htmlToPlainText(currentSectionHtml).toLowerCase().includes(p.macro_plain.toLowerCase()) ||
        enc.macro_runs.some((r) => r.id === p.macro_run_id);

      if (alreadyThere) {
        return {
          ok: true,
          repeat: true,
          recordId: enc.id,
          data: {
            saved: true,
            already_saved: true,
            encounter_id: enc.id,
            visit_date: p.visit_date,
            sent_date: p.sent_date,
            section: p.section,
            note: NOTHING_SENT,
          },
        };
      }

      if (sha256(currentSectionHtml) !== p.expected_section_hash) {
        return {
          ok: false,
          reason: "conflict",
          refusal: `That encounter's ${p.section} section was edited in NoteGoat since the preview. Please preview again before saving.`,
        };
      }

      const nowIso = now.toISOString();
      const nextSoap = {
        ...enc.soap,
        [p.section]: currentSectionHtml.trim()
          ? `${currentSectionHtml.trim()}\n${p.macro_html}`
          : p.macro_html,
      };
      const nextMacroRuns: EncounterMacroRunRecord[] = [
        ...enc.macro_runs,
        {
          id: p.macro_run_id,
          section: p.section,
          macroId: p.macro_id,
          macroName: p.macro_name,
          body: p.macro_html,
          answers: p.macro_answers,
          generatedText: p.macro_html,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      ];

      const upd = await caller.encounters.updateEncounter(
        caller.workspaceId,
        enc.id,
        enc.updated_at,
        {
          soap: nextSoap,
          macro_runs: nextMacroRuns,
          updated_at_record: nowIso,
        },
      );
      if (upd.ok) {
        return {
          ok: true,
          recordId: enc.id,
          data: {
            saved: true,
            encounter_id: enc.id,
            visit_date: p.visit_date,
            sent_date: p.sent_date,
            specialist: p.specialist_display,
            section: p.section,
            macro_applied: true,
            note: NOTHING_SENT,
          },
        };
      }
      if (!upd.conflict) {
        return { ok: false, reason: "error", refusal: `Couldn't save the Specialist Sent macro (${upd.error}). Nothing was saved.` };
      }
    }

    return {
      ok: false,
      reason: "conflict",
      refusal: "Someone else updated that encounter at the same time. Please preview again and confirm.",
    };
  },
};

export const REPORT_FAST_PATH_READ_TOOLS: ToolDef[] = [reportSessionPlanTool];

export const REPORT_FAST_PATH_WRITE_TOOLS: ToolDef[] = [
  copyForwardReexamTool,
  confirmCopyForwardReexamTool,
  updateReexamFindingsTool,
  confirmUpdateReexamFindingsTool,
  applyMriReviewedTool,
  confirmApplyMriReviewedTool,
  applySpecialistSentMacroTool,
  confirmApplySpecialistSentMacroTool,
];
