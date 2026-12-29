/**
 * New Patient Intake: a patient stays, with or without a case, until their
 * New Patient visit is Checked In (or any visit is Checked In / Checked Out).
 * Attorney alone does not move them. Nothing is written to the patient row.
 * Delete is permanent, and only for a chart still on that list with no notes or appointments.
 * Run: npx tsx scripts/tests/patient-list-intake.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { intakePatientHasNotes } from "../../src/lib/intake-delete";
import { createPatientRecord, patients, updatePatientRecordById } from "../../src/lib/mock-data";
import { attorneyInfoIsSet, intakeDeleteReason, intakeScheduledLabel, isInNewPatientIntake, lacksCaseInfo } from "../../src/lib/patient-list-intake";
import { intakePatientHasCase } from "../../src/components/new-patient-intake-section";

const visit = (over: { patientId?: string; appointmentType?: string; status?: string; date?: string }) => ({
  patientId: "p1",
  patientName: "Testpatient, Kara",
  appointmentType: "Personal Injury New Patient",
  status: "Scheduled",
  date: "2026-11-12",
  ...over,
});

const pi = { id: "p1", fullName: "Testpatient, Kara", attorney: "", dateOfLoss: "", isCashPatient: false };
assert.equal(lacksCaseInfo(pi), true);
assert.equal(attorneyInfoIsSet(""), false);
assert.equal(attorneyInfoIsSet("  "), false);
assert.equal(attorneyInfoIsSet("Self"), true);
assert.equal(attorneyInfoIsSet("SELF"), true);
const TODAY = "2026-12-10";
const inIntake = (patient: Parameters<typeof isInNewPatientIntake>[0], visits: Parameters<typeof isInNewPatientIntake>[1] = []) =>
  isInNewPatientIntake(patient, visits, TODAY);

assert.equal(inIntake(pi), true, "no case: stays in New Patient Intake");
assert.equal(inIntake({ ...pi, onPatientList: true }), true, "the stored onPatientList flag is not read");
assert.equal(lacksCaseInfo({ dateOfLoss: "2026-02-11", isCashPatient: false }), false);
assert.equal(inIntake({ ...pi, dateOfLoss: "2026-02-11", attorney: "Ward Law" }), true, "case added (attorney + date of injury), not checked in: stays");
assert.equal(inIntake({ ...pi, attorney: "SELF" }), true, "SELF, not checked in: stays");
assert.equal(inIntake({ ...pi, attorney: "Ward Law" }, [visit({ date: "2026-12-09" })]), true, "case added + New Patient visit booked but not checked in: stays");
assert.equal(inIntake({ ...pi, attorney: "Ward Law", matrix: { initialExam: "2026-12-09" } }, [visit({ date: "2026-12-09" })]), true, "booked yesterday, never checked in: stays");
assert.equal(inIntake({ ...pi, attorney: "Ward Law" }, [visit({ date: "2026-12-15" })]), true, "upcoming New Patient visit: stays");
assert.equal(inIntake({ ...pi, attorney: "Ward Law" }, [visit({ status: "Check In" })]), false, "New Patient visit Checked In: leaves");
assert.equal(inIntake({ ...pi, attorney: "Ward Law" }, [visit({ status: "Checked In" })]), false, "display label Checked In: leaves");
assert.equal(inIntake({ ...pi, attorney: "Ward Law" }, [visit({ status: "Check Out" })]), false, "Checked Out: leaves");
assert.equal(inIntake({ ...pi, attorney: "Ward Law" }, [visit({ appointmentType: "Follow-Up Visit", status: "Check Out" })]), false, "seen on another visit type: leaves");
assert.equal(inIntake({ ...pi, attorney: "Ward Law" }, [visit({ status: "Reschedule", date: "2026-12-11" })]), true, "Reschedule, not checked in: stays");
assert.equal(inIntake({ ...pi, attorney: "Ward Law" }, [visit({ status: "Canceled" })]), true, "a canceled New Patient visit is not a booked visit");
assert.equal(inIntake({ ...pi, attorney: "Ward Law" }, [visit({ status: "No Show" })]), true, "a no-show is not a booked visit");
assert.equal(inIntake({ ...pi, attorney: "Ward Law" }, [visit({ patientId: "someone-else" })]), true, "someone else's visit does not count");
// Guards against old charts flooding the list.
assert.equal(inIntake({ ...pi, attorney: "Ward Law", matrix: { initialExam: "03/02/2025" } }), false, "old patient: saved Initial Exam in the past, no New Patient visit: does not show");
assert.equal(inIntake({ ...pi, attorney: "Ward Law" }, [visit({ date: "2025-11-05" })]), false, "old leftover Scheduled New Patient visit (over 90 days ago): does not show");
assert.equal(inIntake({ ...pi, attorney: "Ward Law" }, [visit({ date: "0000-00-00" })]), true, "undated New Patient visit is not a booked visit");
assert.equal(inIntake({ ...pi, attorney: "Ward Law", matrix: { initialExam: "2025-11-05" } }, [visit({ date: "0000-00-00" })]), false, "undated visit + past Initial Exam: old, does not show");
assert.equal(inIntake({ ...pi, matrix: { initialExam: "12/20/2026" } }), true, "future Initial Exam date, not seen: stays");
assert.equal(isInNewPatientIntake({ dateOfLoss: "", isCashPatient: true }), false);
assert.equal(isInNewPatientIntake({ dateOfLoss: "", deleted: true }), false);
assert.equal(isInNewPatientIntake(pi), true, "a new chart with no attorney stays in intake");

const savedWithoutCase = createPatientRecord({
  firstName: "Kara",
  lastName: "Testpatient",
  phone: "818-555-0142",
  dateOfLoss: "",
});
assert.ok(savedWithoutCase);
assert.equal(savedWithoutCase.onPatientList, undefined);
assert.equal(savedWithoutCase.attorney, "Self", "a blank attorney is stored as Self, and Self counts");
const savedRow = () => patients.find((row) => row.id === savedWithoutCase.id)!;
assert.equal(inIntake(savedRow()), true);
updatePatientRecordById(savedWithoutCase.id, { dateOfLoss: "2026-02-11" });
assert.equal(inIntake(savedRow()), true, "adding a date of injury does not leave New Patient");
updatePatientRecordById(savedWithoutCase.id, { attorney: "Ward Law" });
assert.equal(inIntake(savedRow()), true, "attorney alone does not leave New Patient");
updatePatientRecordById(savedWithoutCase.id, { matrix: { initialExam: "2026-03-01" } });
assert.equal(inIntake(savedRow()), false, "past Initial Exam and never booked: old, leaves New Patient");
assert.equal(savedRow().onPatientList, undefined, "leaving the list does not write onPatientList");
const pageSave = readFileSync(new URL("../../src/app/(portal)/patients/page.tsx", import.meta.url), "utf8");
assert.doesNotMatch(pageSave.slice(pageSave.indexOf("const createdPatient"), pageSave.indexOf("const createdPatient") + 800), /onPatientList:\s*true/);

assert.equal(intakeDeleteReason({ inIntake: true, hasNotes: false, appointmentCount: 0 }), null);
assert.equal(intakeDeleteReason({ inIntake: false, hasNotes: false, appointmentCount: 0 }), "Only a patient still on the New Patient list can be deleted here.");
assert.equal(intakeDeleteReason({ inIntake: true, hasNotes: true, appointmentCount: 0 }), "This patient has notes.");
assert.equal(intakeDeleteReason({ inIntake: true, hasNotes: false, appointmentCount: 2 }), "This patient has appointments.");
assert.equal(intakeDeleteReason({ inIntake: true, hasNotes: true, appointmentCount: 1 }), "This patient has notes and appointments.");
assert.equal(intakePatientHasNotes("preview-only", "Added from G.O.A.T. Mail."), false);
assert.equal(intakePatientHasNotes("preview-only", "Added from G.O.A.T. Mail. Missing: phone, date of injury."), false);
assert.equal(intakePatientHasNotes("preview-only", "Spoke with the attorney."), true);

const page = readFileSync(new URL("../../src/app/(portal)/patients/page.tsx", import.meta.url), "utf8");
assert.match(page, /NewPatientIntakeSection/);
assert.match(page, /listedPatients/);
assert.match(page, /isInNewPatientIntake\(patient, intakeVisitIndex\)/);
const dashboard = readFileSync(new URL("../../src/app/(portal)/dashboard/page.tsx", import.meta.url), "utf8");
assert.match(dashboard, /isInNewPatientIntake\(patient, intakeVisitIndex\)/);
const model = readFileSync(new URL("../../src/lib/goat-page-model.ts", import.meta.url), "utf8");
assert.match(model, /isInNewPatientIntake\(p, intakeIndex\)/);
assert.doesNotMatch(page, /deletePatientRecord/);
const section0 = readFileSync(new URL("../../src/components/new-patient-intake-section.tsx", import.meta.url), "utf8");
const section = readFileSync(new URL("../../src/components/new-patient-intake-section.tsx", import.meta.url), "utf8");
assert.doesNotMatch(section, /Self counts/, "the explainer subtitle is gone");
assert.match(section, />\s*Delete\s*</);
assert.match(section, /Delete this patient\? This can't be undone\./);
assert.match(section, /<SmsSendMenu/);
assert.match(section, /phone=\{patient\.phone\}/);
assert.match(section, /data-testid="intake-case-details"/);
assert.doesNotMatch(section, /text-xs text-\[var\(--text-muted\)\]">\{patient\.phone/);
assert.doesNotMatch(section, /No phone/);
assert.match(section, /disabled=\{Boolean\(reason\)\}/);
assert.match(section, /title=\{reason \?\? undefined\}/);
assert.match(section, /deleteIntakePatient/);
assert.doesNotMatch(section, /Move Patient to Patient List/);
assert.doesNotMatch(section, />\s*Remove\s*</);
const board = readFileSync(new URL("../../src/components/goat-briefing-board.tsx", import.meta.url), "utf8");
assert.match(board, /isInNewPatientIntake\(patient, intakeIndex\)/);
assert.match(board, /IntakeDeleteButton/);
assert.doesNotMatch(board, /Move Patient to Patient List/);
assert.doesNotMatch(board, />\s*Remove\s*</);
const guard = readFileSync(new URL("../../src/lib/intake-delete.ts", import.meta.url), "utf8");
assert.match(guard, /if \(intakeDeleteBlock\(patientId\)\) return false/);
assert.match(guard, /permanentlyDeletePatientRecord/);
assert.doesNotMatch(guard, /deletePatientRecord/);
const cloud = readFileSync(new URL("../../src/lib/patients-cloud.ts", import.meta.url), "utf8");
assert.match(cloud, /on_patient_list/);

// Anna-style case: new patient + case (attorney, date of injury) + Initial Exam 12/14/2026, today 12/10/2026.
const anna = { id: "anna", fullName: "Bodnar, Anna", attorney: "Sample Law Group", dateOfLoss: "2026-11-29", isCashPatient: false, matrix: { initialExam: "2026-12-14" } };
const annaVisit = { patientId: "anna", patientName: "Bodnar, Anna", appointmentType: "Personal Injury New Patient", status: "Scheduled", date: "2026-12-14" };
assert.equal(inIntake(anna, [annaVisit]), true, "future Initial Exam with a case attached, NP visit Scheduled: stays in New Patient Intake");
assert.equal(inIntake(anna, []), true, "future Initial Exam with a case attached, no visit loaded: stays");
assert.equal(inIntake(anna, [{ ...annaVisit, status: "Check In" }]), false, "that NP visit Checked In: leaves");
assert.equal(inIntake(anna, [{ ...annaVisit, status: "Check Out" }]), false, "that NP visit Checked Out: leaves");
assert.equal(inIntake({ ...anna, matrix: { initialExam: "2026-12-10" } }, [{ ...annaVisit, date: "2026-12-10" }]), true, "Initial Exam today, not checked in: stays");
assert.equal(inIntake({ ...anna, matrix: { initialExam: "2026-12-09" } }, [{ ...annaVisit, date: "2026-12-09" }]), true, "Initial Exam yesterday, never checked in: stays");

// + Case becomes Open Case once a case (with a date) is attached.
assert.equal(intakePatientHasCase(anna), true, "case with a date of injury and Initial Exam: Open Case");
assert.equal(intakePatientHasCase({ dateOfLoss: "", attorney: "Self", matrix: {} }), false, "no case dates (attorney Self): + Case");
assert.equal(intakePatientHasCase({ dateOfLoss: "", matrix: { initialExam: "2026-12-14" } }), true, "Initial Exam date alone: Open Case");
assert.match(section0, /data-testid="intake-open-case"[\s\S]{0,80}href=\{`\/patients\/\$\{patient\.id\}`\}/, "Open Case opens the patient's case file");
assert.match(section0, />\s*Open Case\s*</);

// Open Case (a link) and + Case (a button) share the one shared button style.
const sectionSrc = readFileSync(new URL("../../src/components/new-patient-intake-section.tsx", import.meta.url), "utf8");
const caseButton = sectionSrc.slice(sectionSrc.indexOf("export function IntakeCaseButton"), sectionSrc.indexOf("/** New patients not seen yet"));
assert.match(caseButton, /<ButtonLink[^>]*size="sm" variant="secondary"/, "Open Case uses the shared ButtonLink");
assert.match(caseButton, /<Button[^>]*size="sm" variant="secondary"/, "+ Case uses the shared Button");
assert.doesNotMatch(caseButton, /className=/, "no one-off classes on the case buttons");
const globals = readFileSync(new URL("../../src/app/globals.css", import.meta.url), "utf8");
assert.match(globals, /\na\.btn \{\n\s*font: inherit;/, "links styled as buttons inherit the font like real buttons");

// Scheduled date on the Intake row: NP visit date + time, else Initial Exam date, else nothing.
assert.equal(intakeScheduledLabel(anna, [{ ...annaVisit, startTime: "13:00" }]), "12/14/2026 · 1:00 PM", "Anna: NP visit 12/14/2026 at 1:00 PM");
assert.equal(intakeScheduledLabel(anna, [annaVisit]), "12/14/2026", "no time on the visit: date only");
assert.equal(intakeScheduledLabel(anna, []), "12/14/2026", "no NP appointment: falls back to the Initial Exam date");
assert.equal(intakeScheduledLabel({ ...anna, matrix: { initialExam: "12/14/26" } }, []), "12/14/2026", "Initial Exam shown as MM/DD/YYYY");
assert.equal(intakeScheduledLabel({ ...anna, matrix: {} }, [{ ...annaVisit, status: "Canceled" }]), "", "canceled NP visit and no Initial Exam: nothing");
assert.equal(intakeScheduledLabel({ ...pi }, []), "", "no date at all: nothing");
assert.equal(
  intakeScheduledLabel(anna, [{ ...annaVisit, date: "2026-12-20", startTime: "09:00" }, { ...annaVisit, startTime: "13:00" }]),
  "12/14/2026 · 1:00 PM",
  "earliest New Patient visit wins",
);
assert.match(sectionSrc, /data-testid="intake-scheduled"/, "the Intake row shows the scheduled date");

console.log("patient-list-intake ok");
