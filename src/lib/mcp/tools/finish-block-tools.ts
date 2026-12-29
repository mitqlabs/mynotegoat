/**
 * G.O.A.T.+ One-Shot "Finish Block" MCP Tools (Mike 12/20):
 *
 *   goat_finish_treatment_block          Step 1 of 2 (preview, saves NOTHING):
 *                                        plans the entire post-exam block in one
 *                                        call — (1) Check In remaining Scheduled
 *                                        visits, (2) Apply Treatment Plan with
 *                                        NoteGoat's built-in post-exam rules
 *                                        (musculature-only Objective, Progress
 *                                        Assessment, Plan & Charges), and
 *                                        (3) Close & Check Out every visit with
 *                                        verified charges (> $0).
 *   goat_confirm_finish_treatment_block  Step 2 of 2 (confirmed write):
 *                                        executes all 3 steps inside NoteGoat's
 *                                        server in one ~2-second call with CAS
 *                                        safety and the hard missing-charge guard.
 *
 * Strictly leaves Canceled, No Show, Rescheduled, already-signed encounters,
 * already-Checked-Out appointments, and Re-Exam / Discharge exams untouched.
 */
import { asMriReferrals } from "@/lib/mcp/tools/report-fast-path-tools";
import { adjustmentHoldShape, hasAdjustment, isAdjustmentHeld, noteAdjustmentHeld, resolveAdjustmentHold, stripAdjustmentCharges, treatmentVisitDatesOf, type AdjustmentHold } from "@/lib/tits-adjustment-hold";
import { noteTitsRule } from "@/lib/tits-rule-hits";
import { findShockwaveEmsConflict, shockwaveEmsBlockRefusal, type ShockwaveEmsVisitConflict } from "@/lib/tits-shockwave-ems";
import { checkInQuestion } from "@/lib/mcp/tits-check-in";
import { applyMriSentAssessment } from "@/lib/mcp/tits-mri-sent";
import { z } from "zod";
import { normalizeBillingMacroLibrary } from "@/lib/billing-macros";
import { classifyVisitKind } from "@/lib/encounter-copy-forward";
import { findLinkedAppointment } from "@/lib/encounter-link";
import { createEncounterId, type EncounterMacroRunRecord } from "@/lib/encounter-notes";
import { normalizeMacroLibrary, type MacroLibraryConfig, type MacroRenderContext } from "@/lib/macro-templates";
import { normalizePriceSchedules, toUsDateString, type PriceScheduleConfig } from "@/lib/price-schedules";
import {
  countPriorEncountersInPlanRange,
  appendPlanSnippetsToSoap,
  buildPlanSnippetsFromCoverage,
  copySourceSoaSections,
  formatTreatmentPlanSummary,
  reconcileLinkedChargesPure,
  resolvePlanCoverageForDate,
} from "@/lib/treatment-plan-fill";
import {
  normalizeTreatmentPlanSettings,
  STORAGE_KEY_TREATMENT_PLAN_SETTINGS,
  type TreatmentPlanSettings,
} from "@/lib/treatment-plan-settings";
import {
  STORAGE_KEY_TREATMENT_PLANS,
  type TreatmentPlan,
  type TreatmentPlansByPatient,
} from "@/lib/treatment-plans";
import { CONFIRM_TTL_MS, TOKEN_REFUSAL, mintConfirmToken, openConfirmToken } from "@/lib/mcp/confirm-token";
import { loadKv, loadPatientById, loadPatientsForLookup, mapLimit } from "@/lib/mcp/data";
import type { EncounterFullRow, EncounterInsertRow } from "@/lib/mcp/encounter-writer";
import type { AppointmentRowLite, PatientRowLite } from "@/lib/mcp/reader";
import { closeBlockVisits, writeBlockVisits, type BlockWriteJob } from "@/lib/mcp/tools/block-fill-writes";
import { statusLabel } from "@/lib/mcp/tools/bulk-check-in-tools";
import {
  assessEncounterCharges,
  closeCheckoutGate,
  type BlockedMissingChargeVisit,
} from "@/lib/mcp/tools/bulk-close-checkout-tools";
import { MISSING_PATIENT, patientArgOf, patientLookupShape } from "@/lib/mcp/tools/patient-arg";
import { pickCase } from "@/lib/mcp/tools/referral-write-tools";
import { displayName, isoDateInZone, parseDateInput, usDate, type ToolDef, type ToolResult } from "@/lib/mcp/tools/shared";

const CANT_READ = "G.O.A.T. couldn't read NoteGoat just now. Nothing was saved. Please try again.";
const KIND = "finish_treatment_block" as const;
const MAX_VISITS = 200;
const MACRO_LIBRARY_KEY = "casemate.macro-library.v1";
const BILLING_MACROS_KEY = "casemate.billing-macros.v1";
const PRICE_SCHEDULES_KEY = "casemate.price-schedules.v1";

export const finishBlockGate = closeCheckoutGate;

function encDateIso(raw: string): string {
  const s = (raw ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return parseDateInput(s, "2026-01-01") ?? s;
}

function planDateIso(raw: string): string {
  const s = (raw ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return parseDateInput(s, "2026-01-01") ?? s;
}

function hasAnySoaText(enc: Pick<EncounterFullRow, "soap">): boolean {
  return (["subjective", "objective", "assessment"] as const).some(
    (s) => (enc.soap[s] ?? "").trim().length > 0,
  );
}

function buildRenderContext(patient: PatientRowLite, visitDateUs: string): MacroRenderContext {
  const name = displayName(patient.full_name);
  const parts = name.split(/\s+/).filter(Boolean);
  return {
    patientName: name,
    patientFirstName: parts[0] ?? "",
    patientLastName: parts.slice(1).join(" "),
    patientDob: patient.dob ?? "",
    dateOfInjury: patient.date_of_loss ?? "",
    visitDate: visitDateUs,
  };
}

// ---- Pure planning (unit-tested) --------------------------------------------------

export interface PlannedBlockCheckIn {
  appointment_id: string;
  date_iso: string;
  date_us: string;
  appointment_type: string;
  start_time: string;
}

export interface PlannedBlockVisit {
  appointment_id: string;
  date_iso: string;
  date_us: string;
  appointment_type: string;
  provider: string;
  start_time: string;
  needs_check_in: boolean;
  action: "create" | "update";
  existing_encounter_id: string | null;
  objective_trimmed_to_musculature: boolean;
  assessment_swapped_to_progress: boolean;
  plan_regions_count: number;
  charge_count: number;
  total_amount: number;
  will_close_and_checkout: boolean;
}

export interface SkippedBlockVisit {
  appointment_id: string;
  date_iso: string;
  date_us: string;
  appointment_type: string;
  status: string;
  reason_code:
    | "exam_visit"
    | "canceled_or_no_show"
    | "already_done"
    | "already_signed"
    | "future_scheduled"
    | "outside_plan_weekdays"
    | "other_status";
  reason: string;
}

export interface FinishBlockPlanResult {
  start_date_iso: string;
  end_date_iso: string;
  check_ins: PlannedBlockCheckIn[];
  visits: PlannedBlockVisit[];
  blocked_missing_charges: BlockedMissingChargeVisit[];
  skipped: SkippedBlockVisit[];
  /** TREAT-09: visits whose Treatment Plan day has conflicting modalities from the same group on the same region. Callers refuse the block. */
  shockwave_ems_conflicts: ShockwaveEmsVisitConflict[];
  untouched_counts: {
    canceled: number;
    no_show: number;
    rescheduled: number;
    exam_visits: number;
    already_done: number;
    future_scheduled: number;
  };
}

export function resolveBlockSourceEncounter(
  encounters: readonly EncounterFullRow[],
  opts: { sourceEncounterId?: string; startDateIso?: string | null; planStartIso: string; planEndIso: string },
): { ok: true; encounter: EncounterFullRow } | { ok: false; refusal: string } {
  const withSoa = encounters.filter((e) => hasAnySoaText(e));
  if (opts.sourceEncounterId) {
    const found = encounters.find((e) => e.id === opts.sourceEncounterId);
    if (!found) return { ok: false, refusal: `Source encounter "${opts.sourceEncounterId}" was not found for this patient.` };
    if (!hasAnySoaText(found)) return { ok: false, refusal: `Source encounter "${opts.sourceEncounterId}" has no Subjective, Objective, or Assessment text to copy forward.` };
    return { ok: true, encounter: found };
  }
  if (!withSoa.length) {
    return { ok: false, refusal: "This patient has no encounter with SOAP notes yet. Complete the Initial Exam or Re-Exam first." };
  }
  const sorted = [...withSoa].sort((a, b) => encDateIso(a.encounter_date).localeCompare(encDateIso(b.encounter_date)));
  const anchor = opts.startDateIso || opts.planStartIso;
  // Prefer an exam (Initial Exam or Re-Exam) on or right before the block start,
  // else the latest exam within the plan, else the latest encounter with SOAP on/before anchor.
  const exams = sorted.filter((e) => classifyVisitKind(e.appointment_type) !== "regular_visit");
  const examOnOrBeforeAnchor = [...exams].reverse().find((e) => encDateIso(e.encounter_date) <= anchor);
  if (examOnOrBeforeAnchor) return { ok: true, encounter: examOnOrBeforeAnchor };
  const examInPlan = exams.find((e) => {
    const d = encDateIso(e.encounter_date);
    return d >= opts.planStartIso && d <= opts.planEndIso;
  });
  if (examInPlan) return { ok: true, encounter: examInPlan };
  const anyBeforeAnchor = [...sorted].reverse().find((e) => encDateIso(e.encounter_date) <= anchor);
  return { ok: true, encounter: anyBeforeAnchor ?? sorted[0] };
}

export function resolveBlockTreatmentPlan(
  patientPlans: readonly TreatmentPlan[],
  opts: { treatmentPlanId?: string; anchorDateIso?: string | null },
): { ok: true; plan: TreatmentPlan } | { ok: false; refusal: string } {
  if (!patientPlans.length) {
    return { ok: false, refusal: "This patient has no Treatment Plan yet. Create one first with goat_apply_treatment_plan." };
  }
  if (opts.treatmentPlanId) {
    const found = patientPlans.find((p) => p.id === opts.treatmentPlanId);
    if (!found) {
      return {
        ok: false,
        refusal:
          `Treatment Plan "${opts.treatmentPlanId}" was not found for this patient. Available plans: ` +
          patientPlans.map((p) => `${p.id} (${p.startDate}–${p.endDate})`).join(", "),
      };
    }
    return { ok: true, plan: found };
  }
  if (patientPlans.length === 1) return { ok: true, plan: patientPlans[0] };
  if (opts.anchorDateIso) {
    const matching = patientPlans.filter((p) => {
      const s = planDateIso(p.startDate);
      const e = planDateIso(p.endDate);
      return opts.anchorDateIso! >= s && opts.anchorDateIso! <= e;
    });
    if (matching.length === 1) return { ok: true, plan: matching[0] };
  }
  return {
    ok: false,
    refusal:
      `This patient has ${patientPlans.length} Treatment Plans. Pass treatment_plan_id to pick one: ` +
      patientPlans.map((p) => `${p.id} (${p.startDate}–${p.endDate})`).join("; "),
  };
}

export function planFinishBlock(input: {
  /** TREAT-06, resolved by resolveAdjustmentHold. */
  adjustmentHold?: AdjustmentHold | null;
  patient: PatientRowLite;
  plan: TreatmentPlan;
  allPatientPlans: readonly TreatmentPlan[];
  sourceEncounter: EncounterFullRow;
  encounters: readonly EncounterFullRow[];
  appointments: readonly AppointmentRowLite[];
  macroLibrary: MacroLibraryConfig;
  billingLibrary: ReturnType<typeof normalizeBillingMacroLibrary>;
  priceSchedules: PriceScheduleConfig;
  tpSettings: TreatmentPlanSettings;
  todayIso: string;
  startDateIso?: string | null;
  endDateIso?: string | null;
  closeAndCheckout: boolean;
  includeFuture: boolean;
}): FinishBlockPlanResult {
  const {
    patient,
    plan,
    allPatientPlans,
    sourceEncounter,
    encounters,
    appointments,
    macroLibrary,
    billingLibrary,
    priceSchedules,
    tpSettings,
    todayIso,
    closeAndCheckout,
    includeFuture,
  } = input;

  const sourceDateIso = encDateIso(sourceEncounter.encounter_date);
  const planStartIso = planDateIso(plan.startDate);
  const planEndIso = planDateIso(plan.endDate);

  const startIso = input.startDateIso || (sourceDateIso >= planStartIso ? sourceDateIso : planStartIso);

  // If end_date is omitted, stop cleanly before the next Re-Exam or Discharge
  // exam after the source encounter (so Finish Block only fills THIS block).
  let autoEndIso = planEndIso;
  if (!input.endDateIso) {
    const nextExamAppt = [...appointments]
      .filter((a) => a.patient_id === patient.id)
      .filter((a) => {
        const lbl = statusLabel(a.status);
        return lbl !== "Canceled" && lbl !== "No Show" && lbl !== "Rescheduled";
      })
      .filter((a) => a.date > sourceDateIso && a.date <= planEndIso)
      .filter((a) => classifyVisitKind(a.appointment_type) !== "regular_visit")
      .sort((a, b) => a.date.localeCompare(b.date))[0];
    if (nextExamAppt) {
      // Exclusive of the next exam date: strictly < nextExamAppt.date
      const d = new Date(`${nextExamAppt.date}T12:00:00Z`);
      d.setUTCDate(d.getUTCDate() - 1);
      const dayBefore = d.toISOString().slice(0, 10);
      if (dayBefore < autoEndIso) autoEndIso = dayBefore;
    }
    if (!includeFuture && todayIso < autoEndIso) {
      autoEndIso = todayIso;
    }
  }
  const endIso = input.endDateIso || autoEndIso;

  const sortedAppts = [...appointments]
    .filter((a) => a.patient_id === patient.id)
    .filter((a) => a.date >= startIso && a.date <= endIso)
    .sort((a, b) => a.date.localeCompare(b.date) || (a.start_time ?? "").localeCompare(b.start_time ?? "") || a.id.localeCompare(b.id));

  const linkAppointments = sortedAppts.map((a) => ({
    id: a.id,
    patientId: a.patient_id,
    date: a.date,
    appointmentType: a.appointment_type,
    status: a.status,
  }));

  const encByApptId = new Map<string, EncounterFullRow>();
  for (const enc of encounters) {
    if (enc.patient_id !== patient.id) continue;
    const dateUs = toUsDateString(enc.encounter_date) || usDate(encDateIso(enc.encounter_date));
    const linked = findLinkedAppointment(
      { id: enc.id, patientId: enc.patient_id, encounterDate: dateUs, appointmentType: enc.appointment_type },
      linkAppointments,
    );
    if (linked && !encByApptId.has(linked.id)) {
      encByApptId.set(linked.id, enc);
    }
  }

  const macroLibraryById = new Map(macroLibrary.templates.map((t) => [t.id, t]));
  const plansForCoverage = [plan, ...allPatientPlans.filter((p) => p.id !== plan.id)];
  const knownForDecomp = encounters.map((e) => ({
    patientId: e.patient_id,
    encounterDate: toUsDateString(e.encounter_date) || e.encounter_date,
  }));

  const checkIns: PlannedBlockCheckIn[] = [];
  const visits: PlannedBlockVisit[] = [];
  const blockedMissingCharges: BlockedMissingChargeVisit[] = [];
  const skipped: SkippedBlockVisit[] = [];
  const shockwaveEmsConflicts: ShockwaveEmsVisitConflict[] = [];
  const untouchedCounts = {
    canceled: 0,
    no_show: 0,
    rescheduled: 0,
    exam_visits: 0,
    already_done: 0,
    future_scheduled: 0,
  };

  for (const appt of sortedAppts) {
    const dateUs = usDate(appt.date);
    const label = statusLabel(appt.status);

    // Never touch Canceled / No Show / Rescheduled
    if (label === "Canceled" || label === "No Show" || label === "Rescheduled") {
      if (label === "Canceled") untouchedCounts.canceled += 1;
      else if (label === "No Show") untouchedCounts.no_show += 1;
      else untouchedCounts.rescheduled += 1;
      skipped.push({
        appointment_id: appt.id,
        date_iso: appt.date,
        date_us: dateUs,
        appointment_type: appt.appointment_type,
        status: label,
        reason_code: "canceled_or_no_show",
        reason: `Appointment is ${label} — left untouched.`,
      });
      continue;
    }

    // Never overwrite exam visits (Initial Exam, Re-Exam, Discharge)
    if (classifyVisitKind(appt.appointment_type) !== "regular_visit") {
      untouchedCounts.exam_visits += 1;
      skipped.push({
        appointment_id: appt.id,
        date_iso: appt.date,
        date_us: dateUs,
        appointment_type: appt.appointment_type,
        status: label,
        reason_code: "exam_visit",
        reason: `${appt.appointment_type} is an exam visit — never overwritten by Finish Block.`,
      });
      continue;
    }

    // Already Checked Out
    if (label === "Checked Out") {
      untouchedCounts.already_done += 1;
      skipped.push({
        appointment_id: appt.id,
        date_iso: appt.date,
        date_us: dateUs,
        appointment_type: appt.appointment_type,
        status: label,
        reason_code: "already_done",
        reason: "Appointment is already Checked Out — left untouched.",
      });
      continue;
    }

    // Future Scheduled guard
    if (label === "Scheduled" && !includeFuture && appt.date > todayIso) {
      untouchedCounts.future_scheduled += 1;
      skipped.push({
        appointment_id: appt.id,
        date_iso: appt.date,
        date_us: dateUs,
        appointment_type: appt.appointment_type,
        status: label,
        reason_code: "future_scheduled",
        reason: "Future Scheduled appointment — skipped unless include_future is true.",
      });
      continue;
    }

    if (label !== "Scheduled" && label !== "Checked In") {
      skipped.push({
        appointment_id: appt.id,
        date_iso: appt.date,
        date_us: dateUs,
        appointment_type: appt.appointment_type,
        status: appt.status,
        reason_code: "other_status",
        reason: `Status "${appt.status}" is not Scheduled or Checked In.`,
      });
      continue;
    }

    const existingEnc = encByApptId.get(appt.id) ?? null;
    if (existingEnc?.signed) {
      untouchedCounts.already_done += 1;
      skipped.push({
        appointment_id: appt.id,
        date_iso: appt.date,
        date_us: dateUs,
        appointment_type: appt.appointment_type,
        status: label,
        reason_code: "already_signed",
        reason: "Encounter is already closed/signed — left untouched.",
      });
      continue;
    }

    const coverage = resolvePlanCoverageForDate(plansForCoverage, dateUs);
    if (!coverage) {
      skipped.push({
        appointment_id: appt.id,
        date_iso: appt.date,
        date_us: dateUs,
        appointment_type: appt.appointment_type,
        status: label,
        reason_code: "outside_plan_weekdays",
        reason: "No Treatment Plan regions cover this weekday.",
      });
      continue;
    }

    // Dry-run copy-forward + Treatment Plan + charges to produce exact preview!
    const copied = copySourceSoaSections(sourceEncounter.soap, sourceEncounter.macro_runs, {
      sourceAppointmentType: sourceEncounter.appointment_type,
      targetAppointmentType: appt.appointment_type,
      npObjectiveTrim: macroLibrary.saltDefaults.npObjectiveTrim ?? null,
      macroLibrary,
    });
    applyMriSentAssessment(copied, { patient, visitDateUs: dateUs, targetAppointmentType: appt.appointment_type, macroLibrary });
    const objectiveTrimmed = copied.soap.objective !== (sourceEncounter.soap.objective ?? "").trim() &&
      copied.soap.objective.length < (sourceEncounter.soap.objective ?? "").trim().length;

    const existingPlanEmpty = !existingEnc || !(existingEnc.soap.plan ?? "").trim();
    const existingChargeGuard = existingEnc ? assessEncounterCharges(existingEnc.charges) : null;
    const held = isAdjustmentHeld(input.adjustmentHold, dateUs);
    if (held) noteAdjustmentHeld();
    const applyPlanSnippets =
      (held && Boolean(existingEnc && hasAdjustment(existingEnc))) ||
      !existingEnc ||
      existingPlanEmpty ||
      !existingChargeGuard?.hasValidCharges ||
      tpSettings.planOverridesSalt;

    let planRegionsCount = 0;
    let nextRuns: EncounterMacroRunRecord[] = [...copied.macroRuns];
    if (applyPlanSnippets) {
      const conflict = findShockwaveEmsConflict(coverage.regions, (id) => {
        const macro = macroLibraryById.get(id);
        return macro?.active ? macro : null;
      });
      if (conflict) shockwaveEmsConflicts.push({ date_us: dateUs, conflict });
      const decompIndex = countPriorEncountersInPlanRange(knownForDecomp, coverage.plan, patient.id, dateUs);
      const snippets = buildPlanSnippetsFromCoverage({
        coverage,
        macroLibrary,
        macroLibraryById,
        context: buildRenderContext(patient, dateUs),
        decompVisitIndex: decompIndex,
        holdAdjustments: held,
        pairWithCmt: true,
      });
      planRegionsCount = snippets.length;
      const { planMacroRuns } = appendPlanSnippetsToSoap(snippets);
      nextRuns = [...copied.macroRuns, ...planMacroRuns];
    } else if (existingEnc) {
      nextRuns = [...copied.macroRuns, ...existingEnc.macro_runs.filter((r) => r.section === "plan")];
      planRegionsCount = existingEnc.macro_runs.filter((r) => r.section === "plan").length;
    }

    const reconciled = reconcileLinkedChargesPure({
      existingCharges: existingEnc?.charges ?? [],
      macroRuns: nextRuns,
      macroLibraryById,
      visitDateUs: dateUs,
      priceSchedules,
      billingLibrary,
    }).charges;
    const charges = held ? stripAdjustmentCharges(reconciled) : reconciled;

    const chargeGuard = assessEncounterCharges(charges);
    const willCloseAndCheckout = closeAndCheckout && chargeGuard.hasValidCharges;

    if (closeAndCheckout && !chargeGuard.hasValidCharges) {
      blockedMissingCharges.push({
        encounter_id: existingEnc?.id ?? "(will create open)",
        date_iso: appt.date,
        date_us: dateUs,
        appointment_type: appt.appointment_type,
        appointment_id: appt.id,
        charge_count: chargeGuard.chargeCount,
        total_amount: chargeGuard.totalAmount,
        reason: chargeGuard.reason!,
      });
    }

    const needsCheckIn = label === "Scheduled";
    if (needsCheckIn) {
      checkIns.push({
        appointment_id: appt.id,
        date_iso: appt.date,
        date_us: dateUs,
        appointment_type: appt.appointment_type,
        start_time: appt.start_time ?? "",
      });
    }

    if (!existingEnc) {
      knownForDecomp.push({ patientId: patient.id, encounterDate: dateUs });
    }

    visits.push({
      appointment_id: appt.id,
      date_iso: appt.date,
      date_us: dateUs,
      appointment_type: appt.appointment_type,
      provider: appt.provider || sourceEncounter.provider || "",
      start_time: appt.start_time ?? "",
      needs_check_in: needsCheckIn,
      action: existingEnc ? "update" : "create",
      existing_encounter_id: existingEnc?.id ?? null,
      objective_trimmed_to_musculature: objectiveTrimmed,
      assessment_swapped_to_progress: copied.assessmentProgress,
      plan_regions_count: planRegionsCount,
      charge_count: chargeGuard.chargeCount,
      total_amount: chargeGuard.totalAmount,
      will_close_and_checkout: willCloseAndCheckout,
    });
  }

  return {
    start_date_iso: startIso,
    end_date_iso: endIso,
    check_ins: checkIns,
    visits,
    blocked_missing_charges: blockedMissingCharges,
    skipped,
    shockwave_ems_conflicts: shockwaveEmsConflicts,
    untouched_counts: untouchedCounts,
  };
}

// ---- Compact confirm token payload (IDs only) -------------------------------------

interface FinishBlockClaims {
  patient_id: string;
  patient_name: string;
  treatment_plan_id: string;
  source_encounter_id: string;
  close_and_checkout: boolean;
  check_in_ids: string[];
  adjustment_hold?: AdjustmentHold | null;
  visits: Array<{
    appointment_id: string;
    date_iso: string;
    date_us: string;
    appointment_type: string;
    provider: string;
    start_time: string;
    action: "create" | "update";
    existing_encounter_id: string | null;
    new_encounter_id: string;
  }>;
}

// ---- Tool 1: Preview --------------------------------------------------------------

const prepareInput = z.object({
  ...patientLookupShape,
  treatment_plan_id: z
    .string()
    .trim()
    .max(120)
    .optional()
    .describe("Optional Treatment Plan ID. Auto-selected if the patient has one matching plan."),
  source_encounter_id: z
    .string()
    .trim()
    .max(120)
    .optional()
    .describe("Optional Initial Exam or Re-Exam encounter ID to copy forward from. Auto-resolved if omitted."),
  start_date: z
    .string()
    .trim()
    .max(40)
    .optional()
    .describe("Optional start date (YYYY-MM-DD or MM/DD/YYYY). Defaults to the source encounter date."),
  end_date: z
    .string()
    .trim()
    .max(40)
    .optional()
    .describe("Optional end date (YYYY-MM-DD or MM/DD/YYYY). Defaults to the day before the next Re-Exam/Discharge (capped at plan end & today)."),
  close_and_checkout: z
    .boolean()
    .optional()
    .default(true)
    .describe("Default true: close/sign every filled visit and mark its appointment Check Out once charges (> $0) are verified."),
  include_future: z
    .boolean()
    .optional()
    .default(false)
    .describe("Default false: skip Scheduled appointments dated after today (office timezone)."),
  ...adjustmentHoldShape,
});

export const finishTreatmentBlockTool: ToolDef = {
  name: "goat_finish_treatment_block",
  title: "Preview One-Shot Finish Treatment Block",
  description:
    "Step 1 of 2 (preview — saves NOTHING). Plans an entire post-exam treatment block in ONE call: (1) checks in remaining Scheduled visits (leaving Canceled/No Show/Rescheduled untouched), (2) applies the Treatment Plan using NoteGoat's built-in post-exam rules (musculature-only Objective, Progress Assessment, Plan & Charges) to every regular office visit while never touching Re-Exams/Discharge exams, and (3) closes & checks out every visit with verified charges (> $0). Returns a full preview + confirm_token for goat_confirm_finish_treatment_block.",
  area: "encounters",
  kind: "prepare",
  gate: finishBlockGate,
  input: prepareInput,
  async run(caller, rawArgs, now): Promise<ToolResult> {
    const args = prepareInput.parse(rawArgs);
    const patientQuery = patientArgOf(args);
    if (!patientQuery) return { ok: false, reason: "input", refusal: MISSING_PATIENT };

    const todayIso = isoDateInZone(now, caller.timezone);
    let startIso: string | null = null;
    if (args.start_date) {
      startIso = parseDateInput(args.start_date, todayIso);
      if (!startIso) return { ok: false, reason: "input", refusal: `I couldn't read start_date "${args.start_date}". Use YYYY-MM-DD or MM/DD/YYYY.` };
    }
    let endIso: string | null = null;
    if (args.end_date) {
      endIso = parseDateInput(args.end_date, todayIso);
      if (!endIso) return { ok: false, reason: "input", refusal: `I couldn't read end_date "${args.end_date}". Use YYYY-MM-DD or MM/DD/YYYY.` };
    }
    if (startIso && endIso && startIso > endIso) {
      return { ok: false, reason: "input", refusal: `start_date (${startIso}) is after end_date (${endIso}).` };
    }

    const patients = await loadPatientsForLookup(caller, patientQuery, { isExplicitId: Boolean(args.patient_id) });
    if (!patients) return { ok: false, reason: "error", refusal: CANT_READ };
    const picked = pickCase(caller, patients, patientQuery);
    if (!("patient" in picked)) return picked.ok ? { ok: true, data: { ...picked.data, saved: false } } : picked;
    const patient = picked.patient;

    const [encRes, apptRes, kv] = await Promise.all([
      caller.encounters.encountersForPatient(caller.workspaceId, patient.id),
      caller.reader.appointments(caller.workspaceId, { patientIds: [patient.id] }),
      loadKv(caller, [
        STORAGE_KEY_TREATMENT_PLANS,
        STORAGE_KEY_TREATMENT_PLAN_SETTINGS,
        MACRO_LIBRARY_KEY,
        BILLING_MACROS_KEY,
        PRICE_SCHEDULES_KEY,
      ]),
    ]);
    if (!encRes.ok || !apptRes.ok || !kv) return { ok: false, reason: "error", refusal: CANT_READ };

    const allPlansByPatient = (kv.get(STORAGE_KEY_TREATMENT_PLANS) ?? {}) as TreatmentPlansByPatient;
    const patientPlans: TreatmentPlan[] = Array.isArray(allPlansByPatient[patient.id]) ? allPlansByPatient[patient.id] : [];

    const planPick = resolveBlockTreatmentPlan(patientPlans, {
      treatmentPlanId: args.treatment_plan_id,
      anchorDateIso: startIso,
    });
    if (!planPick.ok) return { ok: false, reason: "input", refusal: planPick.refusal };
    const plan = planPick.plan;

    const srcPick = resolveBlockSourceEncounter(encRes.data, {
      sourceEncounterId: args.source_encounter_id,
      startDateIso: startIso,
      planStartIso: planDateIso(plan.startDate),
      planEndIso: planDateIso(plan.endDate),
    });
    if (!srcPick.ok) return { ok: false, reason: "input", refusal: srcPick.refusal };
    const sourceEncounter = srcPick.encounter;

    const macroLibrary = normalizeMacroLibrary(kv.get(MACRO_LIBRARY_KEY));
    const billingLibrary = normalizeBillingMacroLibrary(kv.get(BILLING_MACROS_KEY));
    const priceSchedules = normalizePriceSchedules(kv.get(PRICE_SCHEDULES_KEY));
    const tpSettings = normalizeTreatmentPlanSettings(kv.get(STORAGE_KEY_TREATMENT_PLAN_SETTINGS));
    const holdPick = resolveAdjustmentHold({
      request: args,
      treatmentVisitDates: treatmentVisitDatesOf(encRes.data, apptRes.data),
      xrayReviewDates: [asMriReferrals(patient.xray_referrals).map((r) => r.reportReviewedDate ?? "")],
    });
    if (!holdPick.ok) return { ok: false, reason: "input", refusal: holdPick.refusal };
    const planned = planFinishBlock({
      adjustmentHold: holdPick.hold,
      patient,
      plan,
      allPatientPlans: patientPlans,
      sourceEncounter,
      encounters: encRes.data,
      appointments: apptRes.data,
      macroLibrary,
      billingLibrary,
      priceSchedules,
      tpSettings,
      todayIso,
      startDateIso: startIso,
      endDateIso: endIso,
      closeAndCheckout: args.close_and_checkout,
      includeFuture: args.include_future,
    });

    if (planned.shockwave_ems_conflicts.length) {
      return { ok: false, reason: "input", refusal: shockwaveEmsBlockRefusal(planned.shockwave_ems_conflicts) };
    }

    if (planned.visits.length > MAX_VISITS) {
      return {
        ok: false,
        reason: "input",
        refusal: `That matched ${planned.visits.length} visits (limit ${MAX_VISITS}). Narrow with start_date / end_date.`,
      };
    }

    const pName = displayName(patient.full_name);

    if (planned.visits.length === 0 && planned.check_ins.length === 0) {
      return {
        ok: true,
        data: {
          no_change: true,
          patient: { id: patient.id, name: pName },
          treatment_plan: { id: plan.id, start_date: plan.startDate, end_date: plan.endDate, summary: formatTreatmentPlanSummary(plan, macroLibrary) },
          source_encounter: { id: sourceEncounter.id, date: sourceEncounter.encounter_date, appointment_type: sourceEncounter.appointment_type },
          date_range: { start_date: planned.start_date_iso, end_date: planned.end_date_iso },
          untouched_counts: planned.untouched_counts,
          skipped_visits: planned.skipped,
          summary: `Nothing to fill, check in, or close for ${pName} between ${usDate(planned.start_date_iso)} and ${usDate(planned.end_date_iso)}.`,
        },
      };
    }

    const claims: FinishBlockClaims = {
      patient_id: patient.id,
      patient_name: pName,
      treatment_plan_id: plan.id,
      source_encounter_id: sourceEncounter.id,
      close_and_checkout: args.close_and_checkout,
      check_in_ids: planned.check_ins.map((c) => c.appointment_id),
      adjustment_hold: holdPick.hold,
      visits: planned.visits.map((v) => ({
        appointment_id: v.appointment_id,
        date_iso: v.date_iso,
        date_us: v.date_us,
        appointment_type: v.appointment_type,
        provider: v.provider,
        start_time: v.start_time,
        action: v.action,
        existing_encounter_id: v.existing_encounter_id,
        new_encounter_id: v.existing_encounter_id ?? createEncounterId(),
      })),
    };

    const confirmToken = mintConfirmToken(
      caller.confirmSecret,
      { k: KIND, u: caller.userId, w: caller.workspaceId, p: claims },
      now.getTime(),
    );

    const willCloseCount = planned.visits.filter((v) => v.will_close_and_checkout).length;
    const totalChargesAmount = Math.round(planned.visits.reduce((sum, v) => sum + v.total_amount, 0) * 100) / 100;

    return {
      ok: true,
      data: {
        preview: true,
        saved: false,
        patient: { id: patient.id, name: pName },
        treatment_plan: {
          id: plan.id,
          start_date: plan.startDate,
          end_date: plan.endDate,
          summary: formatTreatmentPlanSummary(plan, macroLibrary),
        },
        source_encounter: {
          id: sourceEncounter.id,
          date: sourceEncounter.encounter_date,
          appointment_type: sourceEncounter.appointment_type,
        },
        date_range: { start_date: planned.start_date_iso, end_date: planned.end_date_iso },
        step1_check_in: {
          count: planned.check_ins.length,
          appointments: planned.check_ins,
          untouched_counts: planned.untouched_counts,
        },
        ...(planned.check_ins.length
          ? { check_in_question: checkInQuestion(planned.check_ins.length, planned.untouched_counts.canceled > 0) }
          : {}),
        ...(holdPick.hold
          ? { adjustment_hold: { rule: "TREAT-06", ...holdPick.hold, visits_without_adjustments: planned.visits.filter((v) => isAdjustmentHeld(holdPick.hold, v.date_us)).map((v) => v.date_us) } }
          : {}),
        step2_fill_visits: {
          count: planned.visits.length,
          create_count: planned.visits.filter((v) => v.action === "create").length,
          update_count: planned.visits.filter((v) => v.action === "update").length,
          total_charges_amount: totalChargesAmount,
          visits: planned.visits,
        },
        step3_close_and_checkout: {
          enabled: args.close_and_checkout,
          will_close_and_checkout_count: willCloseCount,
          blocked_missing_charges: planned.blocked_missing_charges,
        },
        skipped_visits: planned.skipped,
        confirm_token: confirmToken,
        expires_in_minutes: Math.round(CONFIRM_TTL_MS / 60_000),
        summary:
          `Ready to finish block for ${pName} (${usDate(planned.start_date_iso)}–${usDate(planned.end_date_iso)}): ` +
          `check in ${planned.check_ins.length} Scheduled visit(s), ` +
          `fill ${planned.visits.length} regular visit(s) ($${totalChargesAmount.toFixed(2)} in charges)` +
          (args.close_and_checkout
            ? `, and close & check out ${willCloseCount} visit(s)`
            : " (leaving notes open)") +
          (planned.blocked_missing_charges.length
            ? `; ${planned.blocked_missing_charges.length} visit(s) will stay open due to missing/$0 charges`
            : "") +
          `. Nothing saved yet — confirm with goat_confirm_finish_treatment_block.`,
      },
    };
  },
};

// ---- Tool 2: Confirm --------------------------------------------------------------

const confirmInput = z.object({
  confirm_token: z
    .string()
    .trim()
    .min(10)
    .max(500_000)
    .describe("The exact confirm_token returned by goat_finish_treatment_block."),
});

export const confirmFinishTreatmentBlockTool: ToolDef = {
  name: "goat_confirm_finish_treatment_block",
  title: "Confirm One-Shot Finish Treatment Block",
  description:
    "Step 2 of 2 (confirmed write). Runs the entire post-exam block inside NoteGoat's server in one call: (1) marks previewed Scheduled visits Check In, (2) creates/updates each regular office visit with post-exam Objective/Assessment rules + Treatment Plan & Charges, and (3) closes & checks out every visit whose charges (> $0) pass the missing-charge guard.",
  area: "encounters",
  kind: "confirm",
  gate: finishBlockGate,
  input: confirmInput,
  async run(caller, rawArgs, now): Promise<ToolResult> {
    const args = confirmInput.parse(rawArgs);
    const opened = openConfirmToken<FinishBlockClaims>(
      caller.confirmSecret,
      args.confirm_token,
      { k: KIND, u: caller.userId, w: caller.workspaceId },
      now.getTime(),
    );
    if (!opened.ok) return { ok: false, reason: "input", refusal: TOKEN_REFUSAL[opened.why] };

    const p = opened.claims.p;
    const nowIso = now.toISOString();

    const [patient, encRes, kv] = await Promise.all([
      loadPatientById(caller, p.patient_id),
      caller.encounters.encountersForPatient(caller.workspaceId, p.patient_id),
      loadKv(caller, [
        STORAGE_KEY_TREATMENT_PLANS,
        STORAGE_KEY_TREATMENT_PLAN_SETTINGS,
        MACRO_LIBRARY_KEY,
        BILLING_MACROS_KEY,
        PRICE_SCHEDULES_KEY,
      ]),
    ]);
    if (patient === undefined || !encRes.ok || !kv) return { ok: false, reason: "error", refusal: CANT_READ };
    if (!patient) return { ok: false, reason: "other", refusal: "Patient no longer found." };

    const allPlansByPatient = (kv.get(STORAGE_KEY_TREATMENT_PLANS) ?? {}) as TreatmentPlansByPatient;
    const patientPlans: TreatmentPlan[] = Array.isArray(allPlansByPatient[p.patient_id]) ? allPlansByPatient[p.patient_id] : [];
    const plan = patientPlans.find((pl) => pl.id === p.treatment_plan_id);
    if (!plan) return { ok: false, reason: "other", refusal: `Treatment Plan "${p.treatment_plan_id}" no longer exists.` };

    const sourceEncounter = encRes.data.find((e) => e.id === p.source_encounter_id);
    if (!sourceEncounter) return { ok: false, reason: "other", refusal: `Source encounter "${p.source_encounter_id}" no longer exists.` };

    const macroLibrary = normalizeMacroLibrary(kv.get(MACRO_LIBRARY_KEY));
    const macroLibraryById = new Map(macroLibrary.templates.map((t) => [t.id, t]));
    const billingLibrary = normalizeBillingMacroLibrary(kv.get(BILLING_MACROS_KEY));
    const priceSchedules = normalizePriceSchedules(kv.get(PRICE_SCHEDULES_KEY));
    const tpSettings = normalizeTreatmentPlanSettings(kv.get(STORAGE_KEY_TREATMENT_PLAN_SETTINGS));
    const plansForCoverage = [plan, ...patientPlans.filter((pl) => pl.id !== plan.id)];

    // TREAT-09: re-check before anything is written, in case the plan changed since the preview.
    const conflicts: ShockwaveEmsVisitConflict[] = [];
    for (const v of p.visits) {
      const coverage = resolvePlanCoverageForDate(plansForCoverage, v.date_us);
      if (!coverage) continue;
      if (v.action === "update") {
        const enc = encRes.data.find((e) => e.id === v.existing_encounter_id);
        if (!enc || enc.signed) continue;
        const held = isAdjustmentHeld(p.adjustment_hold, v.date_us);
        const applyPlan = (held && hasAdjustment(enc)) || !(enc.soap.plan ?? "").trim() || !assessEncounterCharges(enc.charges).hasValidCharges || tpSettings.planOverridesSalt;
        if (!applyPlan) continue;
      }
      const conflict = findShockwaveEmsConflict(coverage.regions, (id) => {
        const macro = macroLibraryById.get(id);
        return macro?.active ? macro : null;
      });
      if (conflict) conflicts.push({ date_us: v.date_us, conflict });
    }
    if (conflicts.length) return { ok: false, reason: "conflict", refusal: shockwaveEmsBlockRefusal(conflicts) };

    // ---- Step 1: Bulk Check In Scheduled visits (parallel CAS updates, alongside the fill) ----
    const checkedInIds: string[] = [];
    const checkInSkipped: Array<{ appointment_id: string; reason: string }> = [];
    const checkIns = mapLimit(p.check_in_ids, 6, async (apptId) => ({
      apptId,
      res: await caller.appointmentStatus.checkInScheduledAppointment(caller.workspaceId, p.patient_id, apptId),
    }));

    // ---- Step 2: Fill Treatment Plan + Post-Exam Rules ----
    const knownForDecomp = encRes.data.map((e) => ({
      patientId: e.patient_id,
      encounterDate: toUsDateString(e.encounter_date) || e.encounter_date,
    }));

    const filledVisits: Array<{
      encounter_id: string;
      appointment_id: string;
      date_us: string;
      action: "created" | "updated";
      charge_count: number;
      total_amount: number;
      assessment_swapped_to_progress: boolean;
    }> = [];
    const fillSkipped: Array<{ appointment_id: string; date_us: string; reason: string }> = [];

    // Draft every visit in order, then save them a few at a time.
    type FillMeta = { charge_count: number; total_amount: number; assessment_swapped_to_progress: boolean };
    const fillMeta = (charges: Parameters<typeof assessEncounterCharges>[0], swapped: boolean): FillMeta => {
      const guard = assessEncounterCharges(charges);
      return { charge_count: guard.chargeCount, total_amount: guard.totalAmount, assessment_swapped_to_progress: swapped };
    };
    const jobs: BlockWriteJob<FillMeta>[] = [];
    // One entry per visit we report on, in order; job is null when no plan covers the day.
    const queued: Array<{ v: (typeof p.visits)[number]; job: number | null }> = [];
    for (const v of p.visits) {
      const held = isAdjustmentHeld(p.adjustment_hold, v.date_us);
      if (held) noteAdjustmentHeld();
      const coverage = resolvePlanCoverageForDate(plansForCoverage, v.date_us);
      if (!coverage) {
        queued.push({ v, job: null });
        continue;
      }

      if (v.action === "create") {
        queued.push({ v, job: jobs.length });
        jobs.push({
          kind: "create",
          dateUs: v.date_us,
          plan: coverage.plan,
          draft: (decompIndex) => {
            const copied = copySourceSoaSections(sourceEncounter.soap, sourceEncounter.macro_runs, {
              sourceAppointmentType: sourceEncounter.appointment_type,
              targetAppointmentType: v.appointment_type,
              npObjectiveTrim: macroLibrary.saltDefaults.npObjectiveTrim ?? null,
              macroLibrary,
            });
            applyMriSentAssessment(copied, { patient, visitDateUs: v.date_us, targetAppointmentType: v.appointment_type, macroLibrary });
            const snippets = buildPlanSnippetsFromCoverage({
              coverage,
              macroLibrary,
              macroLibraryById,
              context: buildRenderContext(patient, v.date_us),
              decompVisitIndex: decompIndex(),
              holdAdjustments: held,
              pairWithCmt: true,
            });
            const { planHtml, planMacroRuns } = appendPlanSnippetsToSoap(snippets);
            const allRuns: EncounterMacroRunRecord[] = [...copied.macroRuns, ...planMacroRuns];
            const { charges: linked } = reconcileLinkedChargesPure({
              existingCharges: [],
              macroRuns: allRuns,
              macroLibraryById,
              visitDateUs: v.date_us,
              priceSchedules,
              billingLibrary,
            });

            const charges = held ? stripAdjustmentCharges(linked) : linked;

            const row: EncounterInsertRow = {
              id: v.new_encounter_id,
              workspace_id: caller.workspaceId,
              patient_id: p.patient_id,
              patient_name: patient.full_name,
              provider: v.provider || sourceEncounter.provider,
              appointment_type: v.appointment_type,
              encounter_date: v.date_us,
              start_time: v.start_time,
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

            return { row, meta: fillMeta(charges, copied.assessmentProgress) };
          },
        });
      } else if (v.existing_encounter_id) {
        queued.push({ v, job: jobs.length });
        jobs.push({
          kind: "update",
          dateUs: v.date_us,
          plan: coverage.plan,
          encounterId: v.existing_encounter_id,
          draft: (enc, decompIndex) => {
            const copied = copySourceSoaSections(sourceEncounter.soap, sourceEncounter.macro_runs, {
              sourceAppointmentType: sourceEncounter.appointment_type,
              targetAppointmentType: enc.appointment_type,
              npObjectiveTrim: macroLibrary.saltDefaults.npObjectiveTrim ?? null,
              macroLibrary,
            });
            applyMriSentAssessment(copied, { patient, visitDateUs: v.date_us, targetAppointmentType: enc.appointment_type, macroLibrary });
            const existingPlanEmpty = !(enc.soap.plan ?? "").trim();
            const existingChargeGuard = assessEncounterCharges(enc.charges);
            const applyPlan = (held && hasAdjustment(enc)) || existingPlanEmpty || !existingChargeGuard.hasValidCharges || tpSettings.planOverridesSalt;

            let nextPlanHtml = enc.soap.plan;
            let nextPlanRuns = enc.macro_runs.filter((r) => r.section === "plan");
            if (applyPlan) {
              const snippets = buildPlanSnippetsFromCoverage({
                coverage,
                macroLibrary,
                macroLibraryById,
                context: buildRenderContext(patient, v.date_us),
                decompVisitIndex: decompIndex(),
                holdAdjustments: held,
                pairWithCmt: true,
              });
              const built = appendPlanSnippetsToSoap(snippets);
              nextPlanHtml = built.planHtml;
              nextPlanRuns = built.planMacroRuns;
            }

            const nextMacroRuns: EncounterMacroRunRecord[] = [...copied.macroRuns, ...nextPlanRuns];
            const { charges: linked } = reconcileLinkedChargesPure({
              existingCharges: enc.charges,
              macroRuns: nextMacroRuns,
              macroLibraryById,
              visitDateUs: v.date_us,
              priceSchedules,
              billingLibrary,
            });

            const charges = held ? stripAdjustmentCharges(linked) : linked;

            return {
              patch: {
                soap: {
                  subjective: copied.soap.subjective,
                  objective: copied.soap.objective,
                  assessment: copied.soap.assessment,
                  plan: nextPlanHtml,
                },
                macro_runs: nextMacroRuns,
                charges,
              },
              meta: fillMeta(charges, copied.assessmentProgress),
            };
          },
        });
      }
    }

    const [checkInResults, filled] = await Promise.all([
      checkIns,
      writeBlockVisits({
        caller,
        patientId: p.patient_id,
        jobs,
        known: knownForDecomp,
        chart: encRes.data,
        nowIso,
      }),
    ]);
    for (const { apptId, res } of checkInResults) {
      if (res.ok) checkedInIds.push(apptId);
      else checkInSkipped.push({ appointment_id: apptId, reason: res.error || "check-in failed" });
    }

    for (const { v, job } of queued) {
      if (job === null) {
        fillSkipped.push({ appointment_id: v.appointment_id, date_us: v.date_us, reason: "No Treatment Plan regions cover this weekday." });
        continue;
      }
      const res = filled.results[job];
      if (res.ok) {
        filledVisits.push({
          encounter_id: res.encounterId,
          appointment_id: v.appointment_id,
          date_us: v.date_us,
          action: v.action === "create" ? "created" : "updated",
          ...res.meta,
        });
        continue;
      }
      const reason =
        res.why === "insert"
          ? res.error || "Could not create encounter."
          : res.why === "unreadable"
            ? "Encounter could not be read for update."
            : res.why === "signed"
              ? "Encounter was signed concurrently — left untouched."
              : res.error || "Could not update encounter.";
      fillSkipped.push({ appointment_id: v.appointment_id, date_us: v.date_us, reason });
    }

    // ---- Step 3: Close & Check Out (with Hard Missing-Charge Guard) ----
    const closedAndCheckedOut: Array<{
      encounter_id: string;
      appointment_id: string | null;
      date_us: string;
      encounter_closed: boolean;
      appointment_checked_out: boolean;
      charge_count: number;
      total_amount: number;
    }> = [];
    const blockedMissingCharges: Array<{
      encounter_id: string;
      appointment_id: string | null;
      date_us: string;
      charge_count: number;
      total_amount: number;
      reason: string;
    }> = [];
    const closeSkipped: Array<{ encounter_id: string; date_us: string; reason: string }> = [];

    if (p.close_and_checkout) {
      const closeResults = await closeBlockVisits(caller, p.patient_id, filledVisits, nowIso);
      for (const res of closeResults) {
        if (res.status === "ok") {
          closedAndCheckedOut.push({
            encounter_id: res.encounter_id,
            appointment_id: res.appointment_id,
            date_us: res.date_us,
            encounter_closed: res.encounter_closed,
            appointment_checked_out: res.appointment_checked_out,
            charge_count: res.charge_count,
            total_amount: res.total_amount,
          });
        } else if (res.status === "blocked_missing_charges") {
          blockedMissingCharges.push({
            encounter_id: res.encounter_id,
            appointment_id: res.appointment_id,
            date_us: res.date_us,
            charge_count: res.charge_count,
            total_amount: res.total_amount,
            reason: res.reason,
          });
        } else {
          closeSkipped.push({ encounter_id: res.encounter_id, date_us: res.date_us, reason: res.reason });
        }
      }
    }

    const totalDollars = Math.round(filledVisits.reduce((s, v) => s + v.total_amount, 0) * 100) / 100;

    return {
      ok: true,
      recordId: p.patient_id,
      data: {
        saved: true,
        patient: { id: p.patient_id, name: p.patient_name },
        treatment_plan_id: p.treatment_plan_id,
        checked_in_count: checkedInIds.length,
        checked_in_appointment_ids: checkedInIds,
        check_in_skipped: checkInSkipped,
        filled_count: filledVisits.length,
        total_charges_amount: totalDollars,
        filled_visits: filledVisits,
        fill_skipped: fillSkipped,
        ...(filled.warnings.length ? { warnings: filled.warnings } : {}),
        closed_count: (noteTitsRule("TREAT-03"), closedAndCheckedOut.filter((c) => c.encounter_closed).length),
        checked_out_count: closedAndCheckedOut.filter((c) => c.appointment_checked_out).length,
        closed_and_checked_out: closedAndCheckedOut,
        blocked_missing_charges: blockedMissingCharges,
        close_skipped: closeSkipped,
        summary:
          `Finished block for ${p.patient_name}: checked in ${checkedInIds.length}, ` +
          `filled ${filledVisits.length} visit(s) ($${totalDollars.toFixed(2)} in charges)` +
          (p.close_and_checkout
            ? `, closed ${closedAndCheckedOut.filter((c) => c.encounter_closed).length} & checked out ${closedAndCheckedOut.filter((c) => c.appointment_checked_out).length}`
            : " (left open)") +
          (blockedMissingCharges.length
            ? `; ${blockedMissingCharges.length} visit(s) blocked from closing for missing/$0 charges`
            : "") +
          ".",
      },
    };
  },
};

export const FINISH_BLOCK_WRITE_TOOLS: ToolDef[] = [
  finishTreatmentBlockTool,
  confirmFinishTreatmentBlockTool,
];
