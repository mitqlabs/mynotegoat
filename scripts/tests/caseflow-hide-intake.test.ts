/**
 * Case Flow leaves out patients still in New Patient Intake, using the same
 * split as the Patient List. Mock data only.
 * Run: npx tsx scripts/tests/caseflow-hide-intake.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildFollowUpItems } from "../../src/lib/follow-up-queue";
import type { PatientRecord } from "../../src/lib/mock-data";
import { buildNewPatientIntakeIndex, isInNewPatientIntake, type NewPatientIntakeVisit } from "../../src/lib/patient-list-intake";

const base = (id: string, extra: Partial<PatientRecord> = {}): PatientRecord => ({
  id,
  fullName: "Mock Patient " + id,
  dob: "01/01/1980",
  phone: "555-000-0000",
  attorney: "Mock Law",
  caseStatus: "Active" as PatientRecord["caseStatus"],
  dateOfLoss: "12/01/2026",
  lastUpdate: "2026-12-01",
  priority: "Normal" as PatientRecord["priority"],
  matrix: { lien: "Pending" },
  ...extra,
});

const visit = (patientId: string, status: string, date = "2026-12-28", appointmentType = "Personal Injury New Patient"): NewPatientIntakeVisit => ({
  patientId,
  patientName: "Mock Patient " + patientId,
  appointmentType,
  status,
  date,
});

const page = readFileSync(new URL("../../src/app/(portal)/patients/page.tsx", import.meta.url), "utf8");

// Case Flow, its counts and its printout all read from the same list as the Patient List.
assert.match(page, /const listedPatients = useMemo\(\s*\(\) => filteredPatients\.filter\(\(patient\) => !isInNewPatientIntake\(patient, intakeVisitIndex\)\)/);
const start = page.indexOf("const followUpItems = useMemo");
const end = page.indexOf("const followUpCounts = useMemo", start);
assert.ok(start > 0 && end > start);
const caseFlow = page.slice(start, end);
assert.match(caseFlow, /return buildFollowUpItems\(listedPatients, \{/);
assert.match(caseFlow, /^\s+listedPatients,$/m);
assert.doesNotMatch(caseFlow, /filteredPatients/);

const today = "2026-12-29";
const rows: PatientRecord[] = [
  base("noCase", { attorney: "Self", dateOfLoss: "" }),
  base("attorneyOnly"),
  base("booked"),
  base("canceled"),
  base("checkedIn", { matrix: { lien: "Pending" } }),
  base("checkedOut"),
  base("otherVisit"),
  base("legacy", { matrix: { initialExam: "11/02/2026", lien: "Pending" } }),
  base("returningOld", { fullName: "Mock Patient attorneyOnly", matrix: { initialExam: "10/01/2025", lien: "Pending" } }),
  base("closed", { caseStatus: "Case Closed" as PatientRecord["caseStatus"], matrix: { initialExam: "11/02/2026", lien: "Pending" } }),
  base("cash", { isCashPatient: true }),
];
const visits: NewPatientIntakeVisit[] = [
  visit("booked", "Scheduled"),
  visit("canceled", "Canceled"),
  visit("checkedIn", "Check In"),
  visit("checkedOut", "Check Out"),
  visit("otherVisit", "Check In", "2026-12-28", "Follow-Up Visit"),
];

function caseFlowFor(schedule: NewPatientIntakeVisit[], clearedIds = new Set<string>()) {
  const index = buildNewPatientIntakeIndex(schedule);
  const intake = rows.filter((p) => isInNewPatientIntake(p, index, today));
  const listed = rows.filter((p) => !isInNewPatientIntake(p, index, today));
  const items = buildFollowUpItems(listed, {
    patientIdsWithVisit: new Set(schedule.filter((v) => v.status !== "Canceled").map((v) => v.patientId ?? "")),
    effectiveInitialExam: (p) => p.matrix?.initialExam ?? "",
    closedCaseStatuses: ["Case Closed"],
    clearedIds,
  });
  return { intake: intake.map((p) => p.id), items, ids: [...new Set(items.map((i) => i.patientId))].sort() };
}

const before = JSON.stringify(rows);
const initial = caseFlowFor(visits);
assert.deepEqual(initial.intake.sort(), ["attorneyOnly", "booked", "canceled", "noCase"]);
assert.deepEqual(initial.ids, ["checkedIn", "checkedOut", "legacy", "otherVisit", "returningOld"]);
assert.ok(initial.items.some((i) => i.patientId === "checkedIn" && i.category === "Initial Visit"));
assert.ok(initial.items.some((i) => i.patientId === "legacy" && i.category === "Lien / LOP"));

// A booked patient enters Case Flow as soon as they are checked in.
const afterCheckIn = caseFlowFor(visits.map((v) => (v.patientId === "booked" ? { ...v, status: "Check In" } : v)));
assert.ok(afterCheckIn.ids.includes("booked"));

// Cleared tasks stay cleared.
const lien = initial.items.find((i) => i.patientId === "legacy" && i.category === "Lien / LOP")!;
const cleared = caseFlowFor(visits, new Set(["fu:legacy|Lien / LOP"]));
assert.ok(!cleared.items.some((i) => i.id === lien.id));
assert.equal(JSON.stringify(rows), before, "filtering never changes patient records");

console.log("caseflow-hide-intake: all passed");
