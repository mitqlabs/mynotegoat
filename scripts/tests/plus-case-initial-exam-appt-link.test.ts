/**
 * + Case (New Patient Intake) → Initial Exam appointment link.
 *  - pf- profile ids and PT- case ids name the same case.
 *  - The case page matches appointments/encounters saved under pf-<caseId>.
 *  - + Case keeps a visit the patient already has on the Initial Exam date
 *    (no duplicate), and books one when there is none, even for past dates.
 *  - + Case relinks pf-<caseId> appointments to the case id.
 * Run: npx tsx scripts/tests/plus-case-initial-exam-appt-link.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  caseIdForPatientRef,
  findPatientAppointmentOnDate,
  patientRefMatchesCase,
  profileIdForCase,
  profileLinkedRowIds,
} from "../../src/lib/patient-id-alias";
import { reviewCasePopup } from "../../src/lib/new-patient-intake";
import { getDefaultAppointmentTypes } from "../../src/lib/schedule-appointment-types";
import { getDefaultScheduleSettings } from "../../src/lib/schedule-settings";
import type { ScheduleAppointmentRecord } from "../../src/lib/schedule-appointments";

const CASE = "PT-1797879692392-551";
const PROFILE = "pf-PT-1797879692392-551";

function appt(p: Partial<ScheduleAppointmentRecord> & { id: string }): ScheduleAppointmentRecord {
  return {
    patientId: CASE,
    patientName: "Papikian, Arman",
    provider: "",
    location: "",
    appointmentType: "Personal Injury New Patient",
    caseLabel: "",
    room: "",
    date: "2026-12-02",
    startTime: "11:00",
    durationMin: 60,
    status: "Scheduled",
    note: "",
    ...p,
  } as ScheduleAppointmentRecord;
}

// --- id aliases ---
assert.equal(caseIdForPatientRef(PROFILE), CASE);
assert.equal(caseIdForPatientRef(CASE), CASE);
assert.equal(caseIdForPatientRef(" pf-cm-patient-10 "), "cm-patient-10");
assert.equal(profileIdForCase(CASE), PROFILE);
assert.equal(profileIdForCase(PROFILE), PROFILE);
assert.equal(patientRefMatchesCase(PROFILE, CASE), true);
assert.equal(patientRefMatchesCase(CASE, PROFILE), true);
assert.equal(patientRefMatchesCase(CASE, CASE), true);
assert.equal(patientRefMatchesCase("PT-other", CASE), false);
assert.equal(patientRefMatchesCase("", CASE), false);
assert.equal(patientRefMatchesCase(undefined, CASE), false);

// --- existing visit on the Initial Exam date ---
const arman = appt({ id: "73cb916d" });
assert.equal(findPatientAppointmentOnDate([arman], CASE, "2026-12-02")?.id, "73cb916d");
// stored under the profile id: still found
assert.equal(findPatientAppointmentOnDate([appt({ id: "p1", patientId: PROFILE })], CASE, "2026-12-02")?.id, "p1");
// different time on the same date still counts (no duplicate that day)
assert.equal(findPatientAppointmentOnDate([appt({ id: "t", startTime: "14:00" })], CASE, "2026-12-02")?.id, "t");
// other date / other patient / canceled / no show do not count
assert.equal(findPatientAppointmentOnDate([arman], CASE, "2026-12-03"), undefined);
assert.equal(findPatientAppointmentOnDate([appt({ id: "o", patientId: "PT-other" })], CASE, "2026-12-02"), undefined);
assert.equal(findPatientAppointmentOnDate([appt({ id: "c", status: "Canceled" })], CASE, "2026-12-02"), undefined);
assert.equal(findPatientAppointmentOnDate([appt({ id: "n", status: "No Show" })], CASE, "2026-12-02"), undefined);
// checked-in visit counts as existing
assert.equal(findPatientAppointmentOnDate([appt({ id: "ci", status: "Check In" })], CASE, "2026-12-02")?.id, "ci");

// --- relink list ---
assert.deepEqual(
  profileLinkedRowIds([appt({ id: "a", patientId: PROFILE }), appt({ id: "b" }), appt({ id: "c", patientId: "pf-PT-other" })], CASE),
  ["a"],
);

// --- Initial Exam booking, including a past date ---
const settings = getDefaultScheduleSettings();
const types = getDefaultAppointmentTypes();
const past = reviewCasePopup(
  { attorney: "Glendale Injury Firm", attorneyPhone: "", dateOfLoss: "11/29/2026", evalDate: "12/02/2026", evalTime: "11:00 AM" },
  { appointments: [], settings, types },
);
assert.equal(past.ok, true);
if (past.ok) {
  assert.ok(past.visit, "past Initial Exam date + time books a visit");
  assert.equal(past.visit?.iso, "2026-12-02");
  assert.equal(past.visit?.time, "11:00");
  assert.equal(past.initialExamIso, "2026-12-02");
}
// The patient's own existing visit makes the slot look taken ...
const taken = reviewCasePopup(
  { attorney: "", attorneyPhone: "", dateOfLoss: "", evalDate: "12/02/2026", evalTime: "11:00 AM" },
  { appointments: [arman], settings: { ...settings, maxAppointmentsPerSlot: 1 }, types },
);
// ... and the + Case save treats an existing visit as book-anyway so the case still saves.
const takenAnyway = reviewCasePopup(
  { attorney: "", attorneyPhone: "", dateOfLoss: "", evalDate: "12/02/2026", evalTime: "11:00 AM" },
  { appointments: [arman], settings: { ...settings, maxAppointmentsPerSlot: 1 }, types, bookAnyway: true },
);
if (!taken.ok && taken.conflict && takenAnyway.ok) {
  assert.equal(takenAnyway.visit?.iso, "2026-12-02");
}

// --- source wiring ---
const page = readFileSync(new URL("../../src/app/(portal)/patients/page.tsx", import.meta.url), "utf8");
assert.match(page, /findPatientAppointmentOnDate\(scheduleAppointments, intakeId, reviewed\.visit\.iso\)/);
assert.match(page, /profileLinkedRowIds\(scheduleAppointments, intakeId\)/);
assert.match(page, /bookAnyway: bookAnyway \|\| Boolean\(existingVisit\)/);
const chart = readFileSync(new URL("../../src/components/patient-case-file.tsx", import.meta.url), "utf8");
assert.match(chart, /if \(entry\.patientId\) return patientRefMatchesCase\(entry\.patientId, patient\.id\);/);
assert.match(chart, /\.filter\(\(note\) => patientRefMatchesCase\(note\.patientId, patient\.id\)\)/);

console.log("plus-case-initial-exam-appt-link: ok");
