/**
 * + Case popup: optional fields. A date of injury does not leave intake.
 * Booking the exam does. That date becomes the Initial Exam.
 * Run: npx tsx scripts/tests/case-popup.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { reviewCasePopup } from "../../src/lib/new-patient-intake";
import { isInNewPatientIntake } from "../../src/lib/patient-list-intake";
import { getDefaultAppointmentTypes } from "../../src/lib/schedule-appointment-types";
import { getDefaultScheduleSettings } from "../../src/lib/schedule-settings";
import type { ScheduleAppointmentRecord } from "../../src/lib/schedule-appointments";

const settings = getDefaultScheduleSettings();
const types = getDefaultAppointmentTypes();
const base = { attorney: "", attorneyPhone: "", dateOfLoss: "", evalDate: "", evalTime: "" };

const blank = reviewCasePopup(base, { appointments: [], settings, types });
assert.equal(blank.ok, true);
if (blank.ok) {
  assert.equal(blank.movesToPatientList, false);
  assert.equal(blank.visit, null);
  assert.equal(blank.initialExamIso, "");
  assert.equal(isInNewPatientIntake({ dateOfLoss: blank.dateOfLossIso, isCashPatient: false }), true);
}

const doiOnly = reviewCasePopup({ ...base, dateOfLoss: "02/11/2026", attorney: "Ward Law" }, { appointments: [], settings, types });
assert.equal(doiOnly.ok, true);
if (doiOnly.ok) {
  assert.equal(doiOnly.dateOfLossIso, "2026-02-11");
  assert.equal(doiOnly.movesToPatientList, false, "attorney and a date of injury, with no exam, stay in New Patient");
  assert.equal(doiOnly.visit, null);
  assert.equal(
    isInNewPatientIntake({ id: "p", fullName: "Doe, Jane", attorney: "Ward Law", dateOfLoss: doiOnly.dateOfLossIso, isCashPatient: false }),
    true,
  );
}

const booked = reviewCasePopup(
  { ...base, dateOfLoss: "02/11/2026", evalDate: "11/12/2026", evalTime: "10:00" },
  { appointments: [], settings, types },
);
assert.equal(booked.ok, true);
if (booked.ok) {
  assert.equal(booked.movesToPatientList, true);
  assert.equal(booked.initialExamIso, "2026-11-12");
  assert.equal(booked.visit?.iso, "2026-11-12");
  assert.equal(booked.visit?.time, "10:00");
  assert.equal(booked.visit?.type, "Personal Injury New Patient");
  assert.equal(booked.visit?.override, false);
}

const dateOnly = reviewCasePopup(
  { ...base, evalDate: "11/12/2026" },
  { appointments: [], settings, types },
);
assert.equal(dateOnly.ok, true, "an Initial Exam date with no time saves");
if (dateOnly.ok) {
  assert.equal(dateOnly.visit?.iso, "2026-11-12", "date only still books the New Patient visit");
  assert.equal(dateOnly.visit?.time, "", "with no time attached");
  assert.equal(dateOnly.visit?.type, "Personal Injury New Patient");
  assert.equal(dateOnly.initialExamIso, "2026-11-12");
  assert.equal(dateOnly.movesToPatientList, true);
}

const timeOnly = reviewCasePopup({ ...base, evalTime: "10:00" }, { appointments: [], settings, types });
assert.equal(timeOnly.ok, true, "a time with no date is ignored, not an error");
if (timeOnly.ok) assert.equal(timeOnly.visit, null);

const sunday = reviewCasePopup(
  { ...base, evalDate: "11/15/2026", evalTime: "10:00" },
  { appointments: [], settings, types },
);
assert.equal(sunday.ok, false);
if (!sunday.ok) assert.equal(sunday.conflict?.reason, "outside");

const taken: ScheduleAppointmentRecord[] = Array.from({ length: 4 }, (_, i) => ({
  id: `a${i}`,
  patientId: `p${i}`,
  patientName: "Mock",
  provider: "",
  location: "",
  appointmentType: "Follow-Up Visit",
  caseLabel: "",
  room: "",
  date: "2026-11-12",
  startTime: "10:00",
  durationMin: 60,
  status: "Scheduled",
  note: "",
  overrideOfficeHours: false,
}));
const full = reviewCasePopup(
  { ...base, evalDate: "11/12/2026", evalTime: "10:00" },
  { appointments: taken, settings, types },
);
assert.equal(full.ok, false);
if (!full.ok) assert.equal(full.conflict?.reason, "taken");

const page = readFileSync(new URL("../../src/app/(portal)/patients/page.tsx", import.meta.url), "utf8");
const popup = readFileSync(new URL("../../src/components/new-patient-case-popup.tsx", import.meta.url), "utf8");
const intake = readFileSync(new URL("../../src/components/new-patient-intake-section.tsx", import.meta.url), "utf8");
assert.match(page, /reviewCasePopup/);
assert.match(page, /initialExam: newPatientDraft\.isCashPatient \? "" : reviewed\.initialExamIso/);
assert.match(page, /data-testid="new-patient-add-case"/);
assert.match(page, /intake-add-case|onAddCase/);
assert.match(intake, /data-testid="intake-add-case"/);
for (const id of ["case-attorney-phone", "case-doi", "case-number", "case-exam-date", "case-exam-time", "case-popup-save"]) {
  assert.ok(popup.includes(`data-testid="${id}"`), id);
}
assert.match(popup, /selectTestId="case-attorney"/);
assert.match(popup, /nameTestId="case-attorney-name"/);
assert.match(popup, /formatUsPhoneInput\(match\.phone\)/);
assert.match(popup, /SELF_ATTORNEY_VALUE/);
const picker = readFileSync(new URL("../../src/components/attorney-firm-select.tsx", import.meta.url), "utf8");
assert.match(picker, /data-testid=\{selectTestId\}/);
assert.match(picker, /SELF \(self-represented\)|SELF_ATTORNEY_LABEL/);

console.log("case-popup ok");
