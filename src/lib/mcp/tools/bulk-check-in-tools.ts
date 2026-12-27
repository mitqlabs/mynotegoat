/**
 * G.O.A.T.+ bulk check-in (Mike via G.O.A.T.+ 12/20): patients whose past visits
 * were left "Scheduled" (e.g. Ofelia Garcia) are skipped by Fill Treatment Plan /
 * goat_apply_treatment_plan with "Not checked in yet". These two tools check
 * those visits in, the same way the schedule's Check In button does:
 *
 *   goat_check_in_scheduled_visits          Step 1 of 2: preview which "Scheduled"
 *                                          appointments WILL be marked Checked In.
 *                                          Saves NOTHING.
 *   goat_confirm_check_in_scheduled_visits  Step 2 of 2: marks exactly those
 *                                          appointments Checked In.
 *
 * 1:1 with the UI: checking in only changes schedule_appointments.status to
 * "Check In" (the stored value; the screens show "Checked In"). No encounter is
 * created (the "+ Encounter" button is a separate step), no timestamp column
 * exists, and the room is only asked on the schedule page when the office turned
 * on room selection, so it is left alone here. Fill Treatment Plan treats
 * "Check In" as checked in (normalizeFillVisitStatus), so the newly checked-in
 * visits are then filled normally.
 *
 * Only appointments stored as "Scheduled" are ever changed. Canceled, No Show,
 * Reschedule, Check In, Check Out and anything else stay exactly as they are.
 * By default only "Scheduled" appointments dated today or earlier (office
 * timezone) are included; future ones need include_future: true.
 */
import { checkInQuestion } from "@/lib/mcp/tits-check-in";
import { z } from "zod";
import { roleLabel } from "@/lib/mcp/access";
import { CONFIRM_TTL_MS, TOKEN_REFUSAL, mintConfirmToken, openConfirmToken } from "@/lib/mcp/confirm-token";
import { loadPatientById, loadPatientsForLookup, mapLimit } from "@/lib/mcp/data";
import type { AppointmentRowLite } from "@/lib/mcp/reader";
import type { McpCaller } from "@/lib/mcp/session";
import { MISSING_PATIENT, patientArgOf, patientLookupShape } from "@/lib/mcp/tools/patient-arg";
import { patientSummary } from "@/lib/mcp/tools/read-tools";
import { pickCase } from "@/lib/mcp/tools/referral-write-tools";
import { displayName, isoDateInZone, parseDateInput, time12, usDate, type ToolDef, type ToolResult } from "@/lib/mcp/tools/shared";

const CANT_READ = "G.O.A.T. couldn't read NoteGoat just now. Nothing was saved. Please try again.";
const KIND = "bulk_check_in" as const;
const MAX_TARGETS = 200;

type Gate = ReturnType<NonNullable<ToolDef["gate"]>>;

/** Same switches as the other G.O.A.T.+ saves, plus Schedule edit permission (the Check In button lives on the Schedule / patient page appointments). */
export function checkInGate(caller: McpCaller): Gate {
  if (!caller.referralWrites || !caller.confirmSecret) {
    return { reason: "off", message: "Saving through G.O.A.T.+ isn't switched on, so nothing was saved." };
  }
  if (caller.demoOnly && !caller.demo) {
    return { reason: "demo", message: "G.O.A.T.+ can only save things in the Demo Office right now, so nothing was saved." };
  }
  if (!caller.officeWrites) {
    return { reason: "off", message: "The office owner hasn't turned on G.O.A.T.+ Write (Settings → G.O.A.T. → G.O.A.T.+), so nothing was saved." };
  }
  if (caller.access.access("appointments") !== "edit") {
    return { reason: "role", message: "Your NoteGoat role (" + roleLabel(caller.access.roleTier) + ") can't edit the Schedule in NoteGoat, so G.O.A.T.+ can't check appointments in either. Nothing was saved." };
  }
  return null;
}

// ---- Pure planning (unit-tested) ---------------------------------------------------

/** Stored status → the label the screens show. */
export type StatusLabel = "Scheduled" | "Checked In" | "Checked Out" | "Canceled" | "No Show" | "Rescheduled" | "Other";

export function statusLabel(raw: string): StatusLabel {
  const s = (raw ?? "").trim().toLowerCase().replace(/[-_]+/g, " ").replace(/\s+/g, " ");
  if (s === "" || s === "scheduled") return "Scheduled";
  if (s === "check in" || s === "checked in") return "Checked In";
  if (s === "check out" || s === "checked out" || s === "seen") return "Checked Out";
  if (s === "canceled" || s === "cancelled" || s === "cancel") return "Canceled";
  if (s === "no show" || s === "noshow") return "No Show";
  if (s === "reschedule" || s === "rescheduled") return "Rescheduled";
  return "Other";
}

/** Only a row stored exactly as "Scheduled" (the DB default) can be checked in by the guarded write. */
export function isStoredScheduled(raw: string): boolean {
  return (raw ?? "").trim() === "Scheduled";
}

/** Appointment dates are stored YYYY-MM-DD; tolerate MM/DD/YYYY. "" when unreadable. */
export function apptDateIso(raw: string): string {
  const t = (raw ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t);
  return m ? m[3] + "-" + m[1].padStart(2, "0") + "-" + m[2].padStart(2, "0") : "";
}

export interface CheckInFilters {
  todayIso: string;
  startIso?: string;
  endIso?: string;
  appointmentIds?: string[];
  includeFuture: boolean;
}

export interface PlannedAppt {
  appointment_id: string;
  date: string;
  date_iso: string;
  time: string;
  visit: string;
  current_status: string;
}

export interface CheckInPlan {
  targets: Array<PlannedAppt & { stored_status: string }>;
  skipped: Record<string, number>;
  futureScheduledSkipped: number;
  notFoundIds: string[];
  notScheduledIds: Array<{ appointment_id: string; current_status: string }>;
}

const pub = (a: PlannedAppt & { stored_status: string }): PlannedAppt => ({
  appointment_id: a.appointment_id,
  date: a.date,
  date_iso: a.date_iso,
  time: a.time,
  visit: a.visit,
  current_status: a.current_status,
});

export function planCheckIn(appointments: AppointmentRowLite[], patientId: string, f: CheckInFilters): CheckInPlan {
  const ids = f.appointmentIds?.length ? new Set(f.appointmentIds) : null;
  const mine = appointments.filter((a) => a.patient_id === patientId && (!ids || ids.has(a.id)));
  const plan: CheckInPlan = { targets: [], skipped: {}, futureScheduledSkipped: 0, notFoundIds: [], notScheduledIds: [] };
  const bump = (k: string) => (plan.skipped[k] = (plan.skipped[k] ?? 0) + 1);
  const sorted = [...mine].sort((a, b) => (apptDateIso(a.date) + a.start_time + a.id).localeCompare(apptDateIso(b.date) + b.start_time + b.id));
  for (const a of sorted) {
    const dateIso = apptDateIso(a.date);
    if (f.startIso && (!dateIso || dateIso < f.startIso)) continue;
    if (f.endIso && (!dateIso || dateIso > f.endIso)) continue;
    const label = statusLabel(a.status);
    const view = {
      appointment_id: a.id,
      date: dateIso ? usDate(dateIso) : a.date,
      date_iso: dateIso,
      time: time12(a.start_time),
      visit: a.appointment_type || "Appointment",
      current_status: label === "Other" ? a.status : label,
      stored_status: a.status,
    };
    if (label !== "Scheduled" || !isStoredScheduled(a.status)) {
      bump(label === "Scheduled" ? "Other" : label);
      if (ids) plan.notScheduledIds.push({ appointment_id: a.id, current_status: view.current_status });
      continue;
    }
    if (!dateIso) {
      bump("Unreadable Date");
      continue;
    }
    if (dateIso > f.todayIso && !f.includeFuture) {
      plan.futureScheduledSkipped += 1;
      bump("Future Scheduled");
      continue;
    }
    plan.targets.push(view);
  }
  if (ids) {
    const have = new Set(mine.map((a) => a.id));
    plan.notFoundIds = [...ids].filter((id) => !have.has(id));
  }
  return plan;
}

// ---- Step 1: preview -------------------------------------------------------------

const previewInput = z.object({
  ...patientLookupShape,
  start_date: z.string().max(20).optional().describe("Optional first date to include (YYYY-MM-DD or MM/DD/YYYY)."),
  end_date: z.string().max(20).optional().describe("Optional last date to include (YYYY-MM-DD or MM/DD/YYYY). A future end_date still leaves future Scheduled appointments out unless include_future is true."),
  appointment_ids: z.array(z.string().min(1).max(120)).max(MAX_TARGETS).optional().describe("Optional: only these appointment ids (from goat_visits)."),
  include_future: z.boolean().optional().describe("Default false: only Scheduled appointments dated today or earlier (office timezone) are checked in, so upcoming appointments aren't checked in by accident. true = also include future Scheduled appointments (within the date range, if given)."),
});

function dateArg(raw: string | undefined, today: string, label: string): { ok: true; iso?: string } | { ok: false; refusal: string } {
  if (typeof raw !== "string" || !raw.trim()) return { ok: true };
  const iso = parseDateInput(raw, today);
  const d = iso ? new Date(iso + "T12:00:00Z") : null;
  if (!iso || !d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso) {
    return { ok: false, refusal: 'Nothing was saved. The ' + label + ' "' + raw + '" must be a real date like 2026-12-20.' };
  }
  return { ok: true, iso };
}

interface Claims {
  pid: string;
  ids: string[];
}

async function prepare(caller: McpCaller, a: z.infer<typeof previewInput>, now: Date): Promise<ToolResult> {
  const today = isoDateInZone(now, caller.timezone);
  const s = dateArg(a.start_date, today, "start_date");
  if (!s.ok) return { ok: false, reason: "input", refusal: s.refusal };
  const e = dateArg(a.end_date, today, "end_date");
  if (!e.ok) return { ok: false, reason: "input", refusal: e.refusal };
  if (s.iso && e.iso && s.iso > e.iso) return { ok: false, reason: "input", refusal: "Nothing was saved. start_date is after end_date." };

  const who = patientArgOf(a);
  if (!who) return { ok: false, reason: "input", refusal: MISSING_PATIENT + " Nothing was saved." };
  const patients = await loadPatientsForLookup(caller, who, { isExplicitId: Boolean(a.patient_id) });
  if (!patients) return { ok: false, reason: "error", refusal: CANT_READ };
  const picked = pickCase(caller, patients, who);
  if (!("patient" in picked)) return picked.ok ? { ok: true, data: { ...picked.data, nothing_saved: true } } : picked;
  const person = picked.patient;

  const apptRes = await caller.reader.appointments(caller.workspaceId, { patientIds: [person.id] });
  if (!apptRes.ok) return { ok: false, reason: "error", refusal: CANT_READ };
  const includeFuture = a.include_future === true;
  const plan = planCheckIn(apptRes.data, person.id, { todayIso: today, startIso: s.iso, endIso: e.iso, appointmentIds: a.appointment_ids, includeFuture });
  const name = displayName(person.full_name);

  const warnings: string[] = [];
  if (caller.closedStatuses.some((c) => c.trim().toLowerCase() === (person.case_status || "").trim().toLowerCase())) {
    warnings.push("This case's status is " + person.case_status + ", which counts as closed. On the patient page the Appointments panel is locked for a closed case until it is unlocked.");
  }
  if (plan.futureScheduledSkipped) {
    warnings.push(plan.futureScheduledSkipped + " future Scheduled appointment" + (plan.futureScheduledSkipped === 1 ? " is" : "s are") + " left out (dated after today, " + usDate(today) + "). Pass include_future: true only if those upcoming appointments should be checked in too.");
  }
  if (e.iso && e.iso > today && !includeFuture) {
    warnings.push("end_date " + usDate(e.iso) + " is after today, but future Scheduled appointments are still left out because include_future isn't true.");
  }
  if (plan.notFoundIds.length) warnings.push("Not this patient's appointments (ignored): " + plan.notFoundIds.join(", ") + ".");
  if (plan.notScheduledIds.length) warnings.push("Requested appointments that aren't Scheduled (left untouched): " + plan.notScheduledIds.map((x) => x.appointment_id + " (" + x.current_status + ")").join(", ") + ".");

  if (!plan.targets.length) {
    return {
      ok: true,
      about: { id: person.id, name: person.full_name },
      data: { no_change: true, message: "No Scheduled appointments to check in for " + name + " in that range. Nothing to change.", skipped_by_status: plan.skipped, future_scheduled_skipped: plan.futureScheduledSkipped, warnings, nothing_saved: true },
    };
  }
  if (plan.targets.length > MAX_TARGETS) {
    return { ok: false, reason: "input", refusal: "Nothing was saved. That would check in " + plan.targets.length + " appointments at once (limit " + MAX_TARGETS + "). Narrow it with start_date / end_date or appointment_ids." };
  }

  const token = mintConfirmToken(caller.confirmSecret, { k: KIND, u: caller.userId, w: caller.workspaceId, p: { pid: person.id, ids: plan.targets.map((t) => t.appointment_id) } satisfies Claims }, now.getTime());
  const n = plan.targets.length;
  return {
    ok: true,
    about: { id: person.id, name: person.full_name },
    data: {
      preview: {
        patient: patientSummary(caller, person),
        today: usDate(today),
        will_check_in: plan.targets.map(pub),
        will_check_in_count: n,
        skipped_by_status: plan.skipped,
        future_scheduled_skipped: plan.futureScheduledSkipped,
        include_future: includeFuture,
      },
      will_save: [
        "Mark " + n + " Scheduled appointment" + (n === 1 ? "" : "s") + " for " + name + " as Checked In (" + plan.targets.map((t) => t.date).join(", ") + "), exactly like pressing Check In on each one.",
        "Canceled, No Show, Rescheduled, already Checked In and Checked Out appointments stay exactly as they are. No encounters or notes are created or changed.",
      ],
      warnings,
      nothing_saved_yet: true,
      check_in_question: checkInQuestion(n, Object.keys(plan.skipped).some((k) => /cancel/i.test(k))),
      confirm_token: token,
      expires_in_minutes: Math.round(CONFIRM_TTL_MS / 60000),
      next_step: "Read this back to the person in plain words and ask if it's right. Only after a clear yes, call goat_confirm_check_in_scheduled_visits with this confirm_token unchanged.",
    },
  };
}

// ---- Step 2: confirm -------------------------------------------------------------

const confirmInput = z.object({
  confirm_token: z.string().min(10).max(40000).describe("The confirm_token from goat_check_in_scheduled_visits, unchanged."),
});

async function confirm(caller: McpCaller, a: z.infer<typeof confirmInput>, now: Date): Promise<ToolResult> {
  void now;
  const check = openConfirmToken<Claims>(caller.confirmSecret, a.confirm_token, { k: KIND, u: caller.userId, w: caller.workspaceId }, now.getTime());
  if (!check.ok) return { ok: false, reason: check.why === "expired" ? "expired" : "other", refusal: TOKEN_REFUSAL[check.why] };
  const { pid, ids } = check.claims.p;
  const [person, apptsRes] = await Promise.all([
    loadPatientById(caller, pid),
    caller.reader.appointments(caller.workspaceId, { patientIds: [pid] }),
  ]);
  if (person === undefined) return { ok: false, reason: "error", refusal: CANT_READ };
  if (!person) return { ok: false, reason: "other", refusal: "That case isn't in NoteGoat anymore, so nothing was saved." };

  const checkedIn: Array<{ appointment_id: string; date: string; time: string; visit: string }> = [];
  const already: typeof checkedIn = [];
  const skipped: Array<{ appointment_id: string; date: string; current_status: string; reason: string }> = [];
  let failed = 0;

  if (!apptsRes.ok) {
    for (const id of ids) {
      skipped.push({ appointment_id: id, date: "", current_status: "", reason: "Couldn't re-read the appointment, left untouched" });
      failed += 1;
    }
  } else {
    const byId = new Map(apptsRes.data.filter((x) => x.patient_id === pid).map((x) => [x.id, x]));
    const toWrite: Array<{ id: string; view: { appointment_id: string; date: string; time: string; visit: string } }> = [];
    for (const id of ids) {
      const row = byId.get(id);
      const dateIso = row ? apptDateIso(row.date) : "";
      const date = dateIso ? usDate(dateIso) : row?.date ?? "";
      if (!row) {
        skipped.push({ appointment_id: id, date: "", current_status: "", reason: "Appointment no longer exists" });
        continue;
      }
      const view = { appointment_id: id, date, time: time12(row.start_time), visit: row.appointment_type || "Appointment" };
      const label = statusLabel(row.status);
      if (label === "Checked In") {
        already.push(view);
        continue;
      }
      if (!isStoredScheduled(row.status)) {
        skipped.push({ ...view, current_status: label === "Other" ? row.status : label, reason: "Changed since the preview, left untouched" });
        continue;
      }
      toWrite.push({ id, view });
    }
    const results = await mapLimit(toWrite, 6, async ({ id, view }) => ({
      view,
      w: await caller.appointmentStatus.checkInScheduledAppointment(caller.workspaceId, pid, id),
    }));
    for (const { view, w } of results) {
      if (w.ok) {
        checkedIn.push(view);
      } else if (w.conflict) {
        skipped.push({ ...view, current_status: "", reason: "Changed right before saving, left untouched" });
      } else {
        failed += 1;
        skipped.push({ ...view, current_status: "Scheduled", reason: "Couldn't save: " + w.error });
      }
    }
  }

  const name = displayName(person.full_name);
  const parts = [
    checkedIn.length + " appointment" + (checkedIn.length === 1 ? "" : "s") + " marked Checked In" + (checkedIn.length ? " (" + checkedIn.map((x) => x.date).join(", ") + ")" : ""),
  ];
  if (already.length) parts.push(already.length + " already Checked In (nothing new saved)");
  if (skipped.length) parts.push(skipped.length + " left untouched");
  return {
    ok: true,
    about: { id: person.id, name: person.full_name },
    recordId: pid,
    repeat: checkedIn.length === 0 && already.length > 0 && skipped.length === 0,
    data: {
      patient: name,
      summary: parts.join("; ") + ".",
      checked_in_count: checkedIn.length,
      checked_in: checkedIn,
      already_checked_in: already,
      skipped,
      save_failures: failed,
      next_step: checkedIn.length || already.length ? "goat_apply_treatment_plan can now fill these Checked In visits (they are no longer skipped as \"Not checked in yet\")." : undefined,
    },
  };
}

export const checkInScheduledVisitsTool: ToolDef<typeof previewInput> = {
  name: "goat_check_in_scheduled_visits",
  title: "Preview Bulk Check In Scheduled Visits",
  description:
    "Step 1 of 2 to bulk-mark ONE patient's \"Scheduled\" appointments as \"Checked In\" (e.g. past visits left Scheduled, which Fill Treatment Plan / goat_apply_treatment_plan skip with \"Not checked in yet\"). Saves NOTHING. " +
    "Give the patient (patient, patient_id or a name), optionally start_date / end_date (YYYY-MM-DD or MM/DD/YYYY) and optionally appointment_ids. " +
    "By default (include_future false) only Scheduled appointments dated today or earlier in the office timezone are included; future Scheduled appointments are left out and counted in the preview. Pass include_future: true only when upcoming appointments should be checked in too. " +
    "Only appointments stored as Scheduled are included; Canceled, No Show, Rescheduled, Checked In and Checked Out are never touched. Checking in does exactly what the Check In button does (status only; no encounter is created). " +
    "Read the preview back and ask if it's right. Only after a clear yes, call goat_confirm_check_in_scheduled_visits with the confirm_token unchanged.",
  kind: "prepare",
  area: "appointments",
  input: previewInput,
  logTitle: "Previewed Bulk Check In",
  gate: checkInGate,
  run: prepare,
};

export const confirmCheckInScheduledVisitsTool: ToolDef<typeof confirmInput> = {
  name: "goat_confirm_check_in_scheduled_visits",
  title: "Bulk Check In Scheduled Visits",
  description:
    "Step 2 of 2: marks exactly the Scheduled appointments shown by goat_check_in_scheduled_visits as Checked In. Call it ONLY after you read that preview back and the person clearly said yes. Each appointment is re-checked right before saving and is changed only if it is still Scheduled; anything that changed to Canceled, No Show, Rescheduled, Checked Out, etc. is left untouched. Confirming twice saves nothing new.",
  kind: "confirm",
  area: "appointments",
  input: confirmInput,
  logTitle: "Bulk Checked In Appointments",
  gate: checkInGate,
  run: confirm,
};

export const BULK_CHECK_IN_WRITE_TOOLS: ToolDef[] = [checkInScheduledVisitsTool as unknown as ToolDef, confirmCheckInScheduledVisitsTool as unknown as ToolDef];
