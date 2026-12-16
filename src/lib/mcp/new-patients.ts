/**
 * New patients, the way the office means it: new-patient visits booked on the
 * day AND everyone still on the New Patient Intake list (not seen yet),
 * including people with no appointment at all.
 *
 * The intake list comes from the same shared rule the G.O.A.T. Page board and
 * the Patient List use (buildNewPatientIntakeIndex / isInNewPatientIntake),
 * with the same inputs buildGoatPageModel gives it. Read-only.
 */
import { buildNewPatientIntakeIndex, intakeScheduledLabel, isInNewPatientIntake } from "@/lib/patient-list-intake";
import { isNewPatientAppointmentType } from "@/lib/initial-exam-date";
import { apptStatus } from "@/lib/goat-appointments";
import type { McpCaller } from "@/lib/mcp/session";
import type { AppointmentRowLite, PatientRowLite } from "@/lib/mcp/reader";
import { toScheduleRecord } from "@/lib/mcp/records";
import { displayName, inScope, time12, usDate, type LocationScope } from "@/lib/mcp/tools/shared";

export const NEW_PATIENTS_NOTE =
  "New patients means both groups: new-patient visits booked for this day (Booked), and everyone still in New Patient Intake who is not booked. " +
  "People in New Patient Intake are new patients who have not been seen yet, even when they have no case and no appointment. Always mention both groups.";

export interface NewPatientsInput {
  caller: McpCaller;
  scope: LocationScope;
  /** The day being asked about. */
  day: string;
  /** Office today (intake rule). */
  today: string;
  patients: PatientRowLite[];
  /** The full schedule (intake depends on every visit, not just the day). */
  appts: AppointmentRowLite[];
}

export function newPatientsForDay({ caller, scope, day, today, patients, appts }: NewPatientsInput) {
  const scoped = patients.filter((p) => inScope(caller, scope, p.location_id));
  const byId = new Map(patients.map((p) => [p.id, p]));
  const scopedIds = new Set(scoped.map((p) => p.id));
  const inLoc = (a: AppointmentRowLite) => (byId.has(a.patient_id) ? scopedIds.has(a.patient_id) : true);

  // Same inputs as the G.O.A.T. Page board (buildGoatPageModel): full schedule, all live charts.
  const records = appts.map(toScheduleRecord);
  const index = buildNewPatientIntakeIndex(records);
  const intake = scoped.filter((p) => isInNewPatientIntake({ id: p.id, fullName: displayName(p.full_name), attorney: p.attorney, isCashPatient: p.is_cash_patient === true, matrix: p.matrix ?? undefined }, index, today));
  const intakeIds = new Set(intake.map((p) => p.id));

  const bookedRows = appts
    .filter((a) => a.date === day && apptStatus(a.status) !== "Canceled" && isNewPatientAppointmentType(a.appointment_type || "") && inLoc(a))
    .sort((a, b) => (a.start_time || "").localeCompare(b.start_time || ""));
  const bookedIds = new Set(bookedRows.map((a) => a.patient_id));
  const booked = bookedRows.map((a) => {
    const s = apptStatus(a.status);
    return {
      patient_id: a.patient_id,
      name: displayName(byId.get(a.patient_id)?.full_name ?? a.patient_name),
      time: time12(a.start_time),
      type: a.appointment_type || "",
      status: s,
      still_left: s === "Scheduled",
      in_new_patient_intake: intakeIds.has(a.patient_id),
    };
  });

  const notBooked: Record<string, unknown>[] = [];
  const bookedOtherDay: Record<string, unknown>[] = [];
  for (const p of intake) {
    if (bookedIds.has(p.id)) continue;
    const label = intakeScheduledLabel({ id: p.id, fullName: displayName(p.full_name), attorney: p.attorney, isCashPatient: p.is_cash_patient === true, matrix: p.matrix ?? undefined }, index);
    const row = { patient_id: p.id, name: displayName(p.full_name), phone: p.phone?.trim() ? p.phone : "No phone yet", attorney: (p.attorney ?? "").trim() || "No attorney yet" };
    if (label) bookedOtherDay.push({ ...row, scheduled_new_patient_visit: label });
    else notBooked.push(row);
  }

  const leftBooked = booked.filter((b) => b.still_left).length;
  return {
    about: NEW_PATIENTS_NOTE,
    date: usDate(day),
    total_new_patients: booked.length + notBooked.length + bookedOtherDay.length,
    booked: { label: day === today ? "Booked Today" : "Booked", count: booked.length, still_scheduled: leftBooked, patients: booked },
    in_new_patient_intake_not_booked: { label: "In New Patient Intake, Not Booked", count: notBooked.length, patients: notBooked },
    in_new_patient_intake_booked_another_day: { label: "In New Patient Intake, Booked Another Day", count: bookedOtherDay.length, patients: bookedOtherDay },
    new_patient_intake_total: intake.length,
  };
}

