/**
 * G.O.A.T.+ Bulk Close + Check Out (Mike 12/20):
 *
 *   goat_close_and_checkout_encounters          Step 1 of 2 (preview, saves nothing):
 *                                               lists eligible visits that will be
 *                                               closed (signed) & checked out, and
 *                                               explicitly blocks any visit missing
 *                                               charges ($0 or 0 charge items).
 *   goat_confirm_close_and_checkout_encounters  Step 2 of 2 (confirm):
 *                                               re-checks the charge guard from
 *                                               fresh DB rows, closes each encounter
 *                                               with CAS on updated_at (1:1 with UI
 *                                               Close + Check Out), and ONLY after
 *                                               close succeeds marks its linked
 *                                               appointment "Check Out".
 *
 * Hard Missing-Charge Guard: never closes or checks out any encounter with
 * 0 charges or <= $0 total. Never touches Canceled, No Show, Rescheduled, or
 * Scheduled (not yet checked in) appointments.
 */
import { z } from "zod";
import { findLinkedAppointment } from "@/lib/encounter-link";
import type { EncounterChargeEntry } from "@/lib/encounter-notes";
import { toUsDateString } from "@/lib/price-schedules";
import { roleLabel } from "@/lib/mcp/access";
import { CONFIRM_TTL_MS, TOKEN_REFUSAL, mintConfirmToken, openConfirmToken } from "@/lib/mcp/confirm-token";
import { loadPatientsForLookup, mapLimit } from "@/lib/mcp/data";
import type { EncounterFullRow } from "@/lib/mcp/encounter-writer";
import type { AppointmentRowLite } from "@/lib/mcp/reader";
import type { McpCaller } from "@/lib/mcp/session";
import { statusLabel } from "@/lib/mcp/tools/bulk-check-in-tools";
import { MISSING_PATIENT, patientArgOf, patientLookupShape } from "@/lib/mcp/tools/patient-arg";
import { pickCase } from "@/lib/mcp/tools/referral-write-tools";
import { displayName, isoDateInZone, parseDateInput, usDate, type ToolDef, type ToolResult } from "@/lib/mcp/tools/shared";

const CANT_READ = "G.O.A.T. couldn't read NoteGoat just now. Nothing was saved. Please try again.";
const KIND = "bulk_close_and_checkout" as const;
const MAX_TARGETS = 200;

type Gate = ReturnType<NonNullable<ToolDef["gate"]>>;

/** Same write switches as other G.O.A.T.+ saves, plus Encounters + Schedule edit permissions. */
export function closeCheckoutGate(caller: McpCaller): Gate {
  if (!caller.referralWrites || !caller.confirmSecret) {
    return { reason: "off", message: "Saving through G.O.A.T.+ isn't switched on, so nothing was saved." };
  }
  if (caller.demoOnly && !caller.demo) {
    return { reason: "demo", message: "G.O.A.T.+ can only save things in the Demo Office right now, so nothing was saved." };
  }
  if (!caller.officeWrites) {
    return { reason: "off", message: "The office owner hasn't turned on G.O.A.T.+ Write (Settings → G.O.A.T. → G.O.A.T.+), so nothing was saved." };
  }
  if (caller.access.access("encounters") !== "edit") {
    return { reason: "role", message: "Your NoteGoat role (" + roleLabel(caller.access.roleTier) + ") can't edit Encounters in NoteGoat, so G.O.A.T.+ can't close notes either. Nothing was saved." };
  }
  if (caller.access.access("appointments") !== "edit") {
    return { reason: "role", message: "Your NoteGoat role (" + roleLabel(caller.access.roleTier) + ") can't edit the Schedule in NoteGoat, so G.O.A.T.+ can't check appointments out either. Nothing was saved." };
  }
  return null;
}

// ---- Hard Missing-Charge Guard (pure, unit-tested) --------------------------------

export interface ChargeGuardAssessment {
  hasValidCharges: boolean;
  chargeCount: number;
  totalAmount: number;
  reason?: string;
}

export function assessEncounterCharges(charges: readonly EncounterChargeEntry[] | null | undefined): ChargeGuardAssessment {
  const list = Array.isArray(charges) ? charges : [];
  if (list.length === 0) {
    return {
      hasValidCharges: false,
      chargeCount: 0,
      totalAmount: 0,
      reason: "Encounter has no charges — apply Treatment Plan or charges before closing & checking out.",
    };
  }
  let total = 0;
  for (const c of list) {
    const unitPrice = Number(c?.unitPrice) || 0;
    const units = Number(c?.units) || 0;
    if (unitPrice > 0 && units > 0) total += unitPrice * units;
  }
  const rounded = Math.round(total * 100) / 100;
  if (rounded <= 0) {
    return {
      hasValidCharges: false,
      chargeCount: list.length,
      totalAmount: 0,
      reason: "Encounter charges total $0.00 — apply valid charges (> $0) before closing & checking out.",
    };
  }
  return {
    hasValidCharges: true,
    chargeCount: list.length,
    totalAmount: rounded,
  };
}

// ---- Pure planning (unit-tested) --------------------------------------------------

export type CloseCheckoutAction = "close_and_checkout" | "close_only" | "checkout_only";

export interface PlannedCloseCheckoutTarget {
  encounter_id: string;
  date_iso: string;
  date_us: string;
  appointment_type: string;
  appointment_id: string | null;
  appointment_status_before: string | null;
  action: CloseCheckoutAction;
  charge_count: number;
  total_amount: number;
}

export interface BlockedMissingChargeVisit {
  encounter_id: string;
  date_iso: string;
  date_us: string;
  appointment_type: string;
  appointment_id: string | null;
  charge_count: number;
  total_amount: number;
  reason: string;
}

export interface SkippedCloseCheckoutVisit {
  encounter_id: string;
  date_iso: string;
  date_us: string;
  appointment_type: string;
  appointment_id: string | null;
  reason: string;
}

export interface CloseCheckoutPlan {
  targets: PlannedCloseCheckoutTarget[];
  blocked_missing_charges: BlockedMissingChargeVisit[];
  skipped: SkippedCloseCheckoutVisit[];
  already_done_count: number;
  unmatched_encounter_ids: string[];
}

function encounterDateToIso(raw: string): string {
  const trimmed = (raw ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parsed = parseDateInput(trimmed, "2026-01-01");
  return parsed ?? trimmed;
}

export function planBulkCloseAndCheckout(input: {
  encounters: readonly EncounterFullRow[];
  appointments: readonly AppointmentRowLite[];
  patientId: string;
  startDateIso?: string | null;
  endDateIso?: string | null;
  encounterIds?: readonly string[];
}): CloseCheckoutPlan {
  const { encounters, appointments, patientId, startDateIso, endDateIso, encounterIds } = input;
  const wantedIds = encounterIds?.length ? new Set(encounterIds) : null;
  const seenIds = new Set<string>();

  const linkAppointments = appointments.map((a) => ({
    id: a.id,
    patientId: a.patient_id,
    date: a.date,
    appointmentType: a.appointment_type,
    status: a.status,
  }));

  const sorted = [...encounters].sort((a, b) => {
    const da = encounterDateToIso(a.encounter_date);
    const db = encounterDateToIso(b.encounter_date);
    return da.localeCompare(db) || (a.start_time ?? "").localeCompare(b.start_time ?? "") || a.id.localeCompare(b.id);
  });

  const targets: PlannedCloseCheckoutTarget[] = [];
  const blocked: BlockedMissingChargeVisit[] = [];
  const skipped: SkippedCloseCheckoutVisit[] = [];
  let alreadyDoneCount = 0;

  for (const enc of sorted) {
    if (enc.patient_id !== patientId) continue;
    if (wantedIds) {
      if (!wantedIds.has(enc.id)) continue;
      seenIds.add(enc.id);
    }
    const dateIso = encounterDateToIso(enc.encounter_date);
    const dateUs = toUsDateString(enc.encounter_date) || usDate(dateIso) || enc.encounter_date;

    if (!wantedIds) {
      if (startDateIso && dateIso < startDateIso) continue;
      if (endDateIso && dateIso > endDateIso) continue;
    }

    const linked = findLinkedAppointment(
      {
        id: enc.id,
        patientId: enc.patient_id,
        encounterDate: dateUs,
        appointmentType: enc.appointment_type,
      },
      linkAppointments,
    );
    const linkedLabel = linked ? statusLabel(linked.status ?? "") : null;

    // Never touch Canceled, No Show, or Rescheduled appointments.
    if (linkedLabel === "Canceled" || linkedLabel === "No Show" || linkedLabel === "Rescheduled") {
      skipped.push({
        encounter_id: enc.id,
        date_iso: dateIso,
        date_us: dateUs,
        appointment_type: enc.appointment_type,
        appointment_id: linked?.id ?? null,
        reason: `Linked appointment is ${linkedLabel} — left untouched.`,
      });
      continue;
    }

    // Already signed & already Checked Out (or no linked appointment needing checkout).
    if (enc.signed) {
      if (!linked || linkedLabel === "Checked Out") {
        alreadyDoneCount += 1;
        continue;
      }
      if (linkedLabel === "Scheduled") {
        skipped.push({
          encounter_id: enc.id,
          date_iso: dateIso,
          date_us: dateUs,
          appointment_type: enc.appointment_type,
          appointment_id: linked.id,
          reason: "Linked appointment is still Scheduled (not Checked In yet) — check in first.",
        });
        continue;
      }
      // Signed encounter whose appointment is still Checked In: still enforce charge guard!
      const guard = assessEncounterCharges(enc.charges);
      if (!guard.hasValidCharges) {
        blocked.push({
          encounter_id: enc.id,
          date_iso: dateIso,
          date_us: dateUs,
          appointment_type: enc.appointment_type,
          appointment_id: linked.id,
          charge_count: guard.chargeCount,
          total_amount: guard.totalAmount,
          reason: guard.reason!,
        });
        continue;
      }
      if (linkedLabel === "Checked In") {
        targets.push({
          encounter_id: enc.id,
          date_iso: dateIso,
          date_us: dateUs,
          appointment_type: enc.appointment_type,
          appointment_id: linked.id,
          appointment_status_before: linked.status ?? "Check In",
          action: "checkout_only",
          charge_count: guard.chargeCount,
          total_amount: guard.totalAmount,
        });
        continue;
      }
      skipped.push({
        encounter_id: enc.id,
        date_iso: dateIso,
        date_us: dateUs,
        appointment_type: enc.appointment_type,
        appointment_id: linked.id,
        reason: `Linked appointment status "${linked.status ?? ""}" cannot be checked out.`,
      });
      continue;
    }

    // Unsigned encounter: enforce Hard Missing-Charge Guard first!
    const guard = assessEncounterCharges(enc.charges);
    if (!guard.hasValidCharges) {
      blocked.push({
        encounter_id: enc.id,
        date_iso: dateIso,
        date_us: dateUs,
        appointment_type: enc.appointment_type,
        appointment_id: linked?.id ?? null,
        charge_count: guard.chargeCount,
        total_amount: guard.totalAmount,
        reason: guard.reason!,
      });
      continue;
    }

    if (linked && linkedLabel === "Scheduled") {
      skipped.push({
        encounter_id: enc.id,
        date_iso: dateIso,
        date_us: dateUs,
        appointment_type: enc.appointment_type,
        appointment_id: linked.id,
        reason: "Appointment is still Scheduled (not Checked In yet) — check in first or use goat_finish_treatment_block.",
      });
      continue;
    }

    const action: CloseCheckoutAction =
      linked && linkedLabel === "Checked In" ? "close_and_checkout" : "close_only";

    targets.push({
      encounter_id: enc.id,
      date_iso: dateIso,
      date_us: dateUs,
      appointment_type: enc.appointment_type,
      appointment_id: linked?.id ?? null,
      appointment_status_before: linked?.status ?? null,
      action,
      charge_count: guard.chargeCount,
      total_amount: guard.totalAmount,
    });
  }

  const unmatchedEncounterIds = wantedIds
    ? [...wantedIds].filter((id) => !seenIds.has(id))
    : [];

  return {
    targets,
    blocked_missing_charges: blocked,
    skipped,
    already_done_count: alreadyDoneCount,
    unmatched_encounter_ids: unmatchedEncounterIds,
  };
}

// ---- Reusable execution helper (shared with Finish Block) -------------------------

export type ExecuteCloseCheckoutResult =
  | {
      status: "ok";
      encounter_id: string;
      date_us: string;
      appointment_id: string | null;
      encounter_closed: boolean;
      appointment_checked_out: boolean;
      charge_count: number;
      total_amount: number;
      note?: string;
    }
  | {
      status: "blocked_missing_charges";
      encounter_id: string;
      date_us: string;
      appointment_id: string | null;
      charge_count: number;
      total_amount: number;
      reason: string;
    }
  | {
      status: "skipped";
      encounter_id: string;
      date_us: string;
      appointment_id: string | null;
      reason: string;
    };

export async function executeCloseAndCheckoutTarget(
  caller: McpCaller,
  target: {
    encounter_id: string;
    patient_id: string;
    date_us: string;
    appointment_id: string | null;
    action: CloseCheckoutAction;
  },
  nowIso: string,
  /** Row from a chart read a moment ago; skips the per-visit read when it is safe to close. */
  justRead?: EncounterFullRow,
): Promise<ExecuteCloseCheckoutResult> {
  if (!caller.encounters.closeEncounter || !caller.appointmentStatus.checkOutAppointment) {
    return {
      status: "skipped",
      encounter_id: target.encounter_id,
      date_us: target.date_us,
      appointment_id: target.appointment_id,
      reason: "Closing encounters or checking out appointments is not enabled on this backend.",
    };
  }

  const usable =
    justRead && justRead.patient_id === target.patient_id && assessEncounterCharges(justRead.charges).hasValidCharges
      ? justRead
      : null;
  let enc: EncounterFullRow;
  if (usable) {
    enc = usable;
  } else {
    const fresh = await caller.encounters.encounterById(caller.workspaceId, target.encounter_id);
    if (!fresh.ok || !fresh.data) {
      return {
        status: "skipped",
        encounter_id: target.encounter_id,
        date_us: target.date_us,
        appointment_id: target.appointment_id,
        reason: "Encounter could not be read before closing.",
      };
    }
    enc = fresh.data;
  }
  if (enc.patient_id !== target.patient_id) {
    return {
      status: "skipped",
      encounter_id: target.encounter_id,
      date_us: target.date_us,
      appointment_id: target.appointment_id,
      reason: "Encounter belongs to a different patient.",
    };
  }

  // Re-verify Hard Missing-Charge Guard from fresh DB row!
  const guard = assessEncounterCharges(enc.charges);
  if (!guard.hasValidCharges) {
    return {
      status: "blocked_missing_charges",
      encounter_id: enc.id,
      date_us: target.date_us,
      appointment_id: target.appointment_id,
      charge_count: guard.chargeCount,
      total_amount: guard.totalAmount,
      reason: guard.reason!,
    };
  }

  let encounterClosed = false;
  if (!enc.signed) {
    const closeRes = await caller.encounters.closeEncounter(
      caller.workspaceId,
      enc.id,
      enc.updated_at,
      nowIso,
    );
    // Edited or signed since the chart read: start over from a fresh read.
    if (!closeRes.ok && closeRes.conflict && usable) return executeCloseAndCheckoutTarget(caller, target, nowIso);
    if (!closeRes.ok) {
      return {
        status: "skipped",
        encounter_id: enc.id,
        date_us: target.date_us,
        appointment_id: target.appointment_id,
        reason: closeRes.conflict
          ? "Encounter was edited or already signed concurrently — appointment left unchanged."
          : closeRes.error || "Could not close encounter — appointment left unchanged.",
      };
    }
    encounterClosed = true;
  }

  // ONLY check out the linked appointment after the encounter is confirmed signed.
  let appointmentCheckedOut = false;
  let note: string | undefined;
  if (target.appointment_id && (target.action === "close_and_checkout" || target.action === "checkout_only")) {
    const coRes = await caller.appointmentStatus.checkOutAppointment(
      caller.workspaceId,
      target.patient_id,
      target.appointment_id,
    );
    if (coRes.ok) {
      appointmentCheckedOut = true;
    } else if (coRes.conflict) {
      note = "Encounter closed; linked appointment was no longer Checked In so its status was left unchanged.";
    } else {
      note = `Encounter closed; linked appointment check-out failed (${coRes.error || "save failed"}).`;
    }
  }

  return {
    status: "ok",
    encounter_id: enc.id,
    date_us: target.date_us,
    appointment_id: target.appointment_id,
    encounter_closed: encounterClosed,
    appointment_checked_out: appointmentCheckedOut,
    charge_count: guard.chargeCount,
    total_amount: guard.totalAmount,
    ...(note ? { note } : {}),
  };
}

// ---- Confirm token payload (compact IDs only) -------------------------------------

interface BulkCloseCheckoutClaims {
  patient_id: string;
  patient_name: string;
  targets: Array<{
    encounter_id: string;
    date_us: string;
    appointment_id: string | null;
    action: CloseCheckoutAction;
  }>;
}

// ---- Tool 1: Preview --------------------------------------------------------------

const prepareInput = z.object({
  ...patientLookupShape,
  start_date: z.string().trim().max(40).optional().describe("Optional earliest visit date (YYYY-MM-DD or MM/DD/YYYY)."),
  end_date: z.string().trim().max(40).optional().describe("Optional latest visit date (YYYY-MM-DD or MM/DD/YYYY)."),
  encounter_ids: z
    .array(z.string().trim().min(1).max(120))
    .max(MAX_TARGETS)
    .optional()
    .describe("Optional explicit encounter IDs to close and check out."),
});

export const closeAndCheckoutEncountersTool: ToolDef = {
  name: "goat_close_and_checkout_encounters",
  title: "Preview Bulk Close + Check Out Encounters",
  description:
    "Step 1 of 2 (preview — saves NOTHING). Checks a patient's encounters and linked appointments, enforces NoteGoat's hard missing-charge guard (blocks any visit with 0 charges or $0 total), and returns a preview + confirm_token for goat_confirm_close_and_checkout_encounters. Strictly leaves Canceled, No Show, Rescheduled, and Scheduled appointments untouched.",
  area: "encounters",
  kind: "prepare",
  gate: closeCheckoutGate,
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

    const [encRes, apptRes] = await Promise.all([
      caller.encounters.encountersForPatient(caller.workspaceId, patient.id),
      caller.reader.appointments(caller.workspaceId, { patientIds: [patient.id] }),
    ]);
    if (!encRes.ok || !apptRes.ok) return { ok: false, reason: "error", refusal: CANT_READ };

    const plan = planBulkCloseAndCheckout({
      encounters: encRes.data,
      appointments: apptRes.data,
      patientId: patient.id,
      startDateIso: startIso,
      endDateIso: endIso,
      encounterIds: args.encounter_ids,
    });

    if (plan.targets.length > MAX_TARGETS) {
      return {
        ok: false,
        reason: "input",
        refusal: `That matched ${plan.targets.length} visits (limit ${MAX_TARGETS}). Narrow with start_date / end_date.`,
      };
    }

    const pName = displayName(patient.full_name);

    if (plan.targets.length === 0) {
      return {
        ok: true,
        data: {
          no_change: true,
          patient: { id: patient.id, name: pName },
          will_close_and_checkout: [],
          blocked_missing_charges: plan.blocked_missing_charges,
          skipped: plan.skipped,
          already_done_count: plan.already_done_count,
          ...(plan.unmatched_encounter_ids.length ? { unmatched_encounter_ids: plan.unmatched_encounter_ids } : {}),
          summary: plan.blocked_missing_charges.length
            ? `0 visits ready to close/check out for ${pName}; ${plan.blocked_missing_charges.length} visit(s) blocked for missing or $0 charges.`
            : `Nothing to close or check out for ${pName} (${plan.already_done_count} already closed/checked out).`,
        },
      };
    }

    const claims: BulkCloseCheckoutClaims = {
      patient_id: patient.id,
      patient_name: pName,
      targets: plan.targets.map((t) => ({
        encounter_id: t.encounter_id,
        date_us: t.date_us,
        appointment_id: t.appointment_id,
        action: t.action,
      })),
    };
    const confirmToken = mintConfirmToken(
      caller.confirmSecret,
      { k: KIND, u: caller.userId, w: caller.workspaceId, p: claims },
      now.getTime(),
    );

    const totalDollars = Math.round(plan.targets.reduce((sum, t) => sum + t.total_amount, 0) * 100) / 100;

    return {
      ok: true,
      data: {
        preview: true,
        saved: false,
        patient: { id: patient.id, name: pName },
        will_close_and_checkout_count: plan.targets.length,
        total_charges_amount: totalDollars,
        will_close_and_checkout: plan.targets,
        blocked_missing_charges: plan.blocked_missing_charges,
        skipped: plan.skipped,
        already_done_count: plan.already_done_count,
        ...(plan.unmatched_encounter_ids.length ? { unmatched_encounter_ids: plan.unmatched_encounter_ids } : {}),
        confirm_token: confirmToken,
        expires_in_minutes: Math.round(CONFIRM_TTL_MS / 60_000),
        summary:
          `Ready to close & check out ${plan.targets.length} visit${plan.targets.length === 1 ? "" : "s"} for ${pName} ($${totalDollars.toFixed(2)} in verified charges)` +
          (plan.blocked_missing_charges.length
            ? `; ${plan.blocked_missing_charges.length} blocked for missing/$0 charges`
            : "") +
          `. Nothing saved yet — confirm with goat_confirm_close_and_checkout_encounters.`,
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
    .describe("The exact confirm_token returned by goat_close_and_checkout_encounters."),
});

export const confirmCloseAndCheckoutEncountersTool: ToolDef = {
  name: "goat_confirm_close_and_checkout_encounters",
  title: "Confirm Bulk Close + Check Out Encounters",
  description:
    "Step 2 of 2 (confirmed write). Re-verifies NoteGoat's hard missing-charge guard from fresh encounter rows, closes each unsigned encounter (signed = true, signed_at = now), and marks each linked Checked In appointment as Check Out. Never closes or checks out any visit with missing or $0 charges.",
  area: "encounters",
  kind: "confirm",
  gate: closeCheckoutGate,
  input: confirmInput,
  async run(caller, rawArgs, now): Promise<ToolResult> {
    const args = confirmInput.parse(rawArgs);
    const opened = openConfirmToken<BulkCloseCheckoutClaims>(
      caller.confirmSecret,
      args.confirm_token,
      { k: KIND, u: caller.userId, w: caller.workspaceId },
      now.getTime(),
    );
    if (!opened.ok) return { ok: false, reason: "input", refusal: TOKEN_REFUSAL[opened.why] };

    const p = opened.claims.p;
    const nowIso = now.toISOString();

    const completed: Array<Extract<ExecuteCloseCheckoutResult, { status: "ok" }>> = [];
    const blockedMissingCharges: Array<Extract<ExecuteCloseCheckoutResult, { status: "blocked_missing_charges" }>> = [];
    const skipped: Array<Extract<ExecuteCloseCheckoutResult, { status: "skipped" }>> = [];

    const results = await mapLimit(p.targets, 6, (target) =>
      executeCloseAndCheckoutTarget(
        caller,
        {
          encounter_id: target.encounter_id,
          patient_id: p.patient_id,
          date_us: target.date_us,
          appointment_id: target.appointment_id,
          action: target.action,
        },
        nowIso,
      ),
    );
    for (const res of results) {
      if (res.status === "ok") completed.push(res);
      else if (res.status === "blocked_missing_charges") blockedMissingCharges.push(res);
      else skipped.push(res);
    }

    const closedCount = completed.filter((c) => c.encounter_closed).length;
    const checkedOutCount = completed.filter((c) => c.appointment_checked_out).length;

    return {
      ok: true,
      recordId: p.patient_id,
      data: {
        saved: true,
        patient: { id: p.patient_id, name: p.patient_name },
        closed_count: closedCount,
        checked_out_count: checkedOutCount,
        completed,
        blocked_missing_charges: blockedMissingCharges,
        skipped,
        summary:
          `Closed ${closedCount} encounter${closedCount === 1 ? "" : "s"} and checked out ${checkedOutCount} appointment${checkedOutCount === 1 ? "" : "s"} for ${p.patient_name}` +
          (blockedMissingCharges.length
            ? `; ${blockedMissingCharges.length} visit(s) blocked for missing/$0 charges`
            : "") +
          (skipped.length ? `; ${skipped.length} skipped` : "") +
          ".",
      },
    };
  },
};

export const BULK_CLOSE_CHECKOUT_WRITE_TOOLS: ToolDef[] = [
  closeAndCheckoutEncountersTool,
  confirmCloseAndCheckoutEncountersTool,
];
