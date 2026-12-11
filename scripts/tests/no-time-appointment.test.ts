/**
 * No-time appointments (date only, booked from + Case): "" survives the
 * local/cloud load, and displays as "No time" instead of blank or 12:00 AM.
 * Run: npx tsx scripts/tests/no-time-appointment.test.ts
 */
import assert from "node:assert/strict";
import { formatTimeLabel, normalizeScheduleAppointments } from "../../src/lib/schedule-appointments";
import { to12h } from "../../src/lib/reminder-automation";
import { buildInitialExamIndex, patientInitialExamInfo } from "../../src/lib/initial-exam-date";
import { isInNewPatientIntake } from "../../src/lib/patient-list-intake";

const base = {
  id: "a1",
  patientId: "p1",
  patientName: "Doe, Jane",
  provider: "",
  location: "",
  appointmentType: "Personal Injury New Patient",
  caseLabel: "",
  room: "",
  date: "2026-11-12",
  durationMin: 30,
  status: "Scheduled",
  note: "",
  overrideOfficeHours: false,
};
const loaded = normalizeScheduleAppointments([
  { ...base, startTime: "" },
  { ...base, id: "a2", startTime: "09:30" },
  { ...base, id: "a3" },
]);
assert.equal(loaded.find((a) => a.id === "a1")?.startTime, "", "a stored no-time appointment stays no-time after reload");
assert.equal(loaded.find((a) => a.id === "a2")?.startTime, "09:30");
assert.equal(loaded.find((a) => a.id === "a3")?.startTime, "08:00", "a missing time still falls back to 08:00");

assert.equal(formatTimeLabel(""), "No time");
assert.equal(formatTimeLabel("13:05"), "01:05 PM");
assert.equal(to12h(""), "No time");
assert.equal(to12h("13:05"), "1:05 PM");

// A no-time New Patient visit still counts as the Initial Exam.
const index = buildInitialExamIndex(loaded.filter((a) => a.id === "a1").map((a) => ({ ...a })));
const patient = { id: "p1", fullName: "Doe, Jane", attorney: "Ward Law", matrix: {} };
assert.equal(patientInitialExamInfo(patient, index, "2026-12-07").date, "11/12/2026");
assert.equal(isInNewPatientIntake(patient, [loaded.find((a) => a.id === "a1")!], "2026-11-13"), true, "attorney + no-time New Patient visit not checked in stays in New Patient Intake");

console.log("no-time-appointment ok");
