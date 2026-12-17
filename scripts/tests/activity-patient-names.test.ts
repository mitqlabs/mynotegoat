/**
 * Activity Log viewer: patient ids shown as "Last, First" names at display time.
 * Mock data only.
 * Run:  npx tsx scripts/tests/activity-patient-names.test.ts
 */
import assert from "node:assert/strict";
import { activityPatientDisplay, buildActivityPatientNames, lastFirstName } from "../../src/lib/activity-patient-names";
import { groupPatientCases } from "../../src/lib/patient-folders";

const rows = [
  { id: "demo-p-01", fullName: "Alvarez, Maya" },
  { id: "demo-p-02", fullName: "Owen Bennett" },
  { id: "demo-p-03", fullName: "Cho, Hannah" },
];

assert.equal(lastFirstName("Maya Alvarez"), "Alvarez, Maya");
assert.equal(lastFirstName("Alvarez, Maya"), "Alvarez, Maya");
assert.equal(lastFirstName("Cher"), "Cher");

const names = buildActivityPatientNames(rows, {});
assert.equal(names.get("demo-p-01"), "Alvarez, Maya");
assert.equal(names.get("demo-p-02"), "Bennett, Owen");

const folder = groupPatientCases(rows as Parameters<typeof groupPatientCases>[0]).folders.find((f) => f.caseIds.includes("demo-p-03"));
assert.ok(folder && folder.id.startsWith("pf-"));
assert.equal(names.get(folder!.id), "Cho, Hannah");

// Folder person record wins over the case name.
const renamed = buildActivityPatientNames(rows, { [folder!.id]: { fullName: "Cho-Park, Hannah" } });
assert.equal(renamed.get(folder!.id), "Cho-Park, Hannah");

assert.equal(activityPatientDisplay({ patientId: "demo-p-01", patientName: "" }, names), "Alvarez, Maya");
assert.equal(activityPatientDisplay({ patientId: "demo-p-02", patientName: "Stored, Name" }, names), "Stored, Name");
assert.equal(activityPatientDisplay({ patientId: "gone-99", patientName: "" }, names), "gone-99");
assert.equal(activityPatientDisplay({ patientId: "", patientName: "" }, names), "");
console.log("ok - activity patient names");
