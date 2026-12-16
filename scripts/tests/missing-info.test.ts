/**
 * Missing Info: must-have patient/case fields still blank. Display only.
 * Mock data only.  Run:  npx tsx scripts/tests/missing-info.test.ts
 */
import assert from "node:assert/strict";
import { missingInfoForRecord, missingInfoKeys, missingInfoLabels } from "../../src/lib/missing-info";

let passed = 0;
const test = (name: string, fn: () => void) => { fn(); passed++; console.log(`ok - ${name}`); };

const full = {
  lastName: "Bodnar", firstName: "Anna", dob: "01/15/1987", phone: "407-717-0593", sex: "Female",
  maritalStatus: "Single", address: "123 Main St, Glendale, CA 91206", attorney: "Lightview Law Group",
  initialExam: "12/14/2026", dateOfInjury: "11/29/2026",
};

test("complete record has nothing missing", () => {
  assert.deepEqual(missingInfoKeys(full), []);
});
test("blank address lists Address 1, City, State, ZIP", () => {
  assert.deepEqual(missingInfoLabels(missingInfoKeys({ ...full, address: "", maritalStatus: "" })), ["Marital Status", "Address 1", "City", "State", "ZIP"]);
});
test("Address 2 never counts", () => {
  assert.deepEqual(missingInfoKeys({ ...full, address: "123 Main St, Unit 4, Glendale, CA 91206" }), []);
});
test("dash marital status counts as missing", () => {
  assert.deepEqual(missingInfoKeys({ ...full, maritalStatus: "—" }), ["maritalStatus"]);
});
test("SELF attorney counts as filled", () => {
  assert.deepEqual(missingInfoKeys({ ...full, attorney: "SELF" }), []);
});
test("cash cases skip Attorney, Initial Exam, Date of Injury", () => {
  assert.deepEqual(missingInfoKeys({ ...full, attorney: "", initialExam: "", dateOfInjury: "", isCashPatient: true }), []);
});
test("list row uses the same list", () => {
  const split = (n: string) => { const [last, first] = n.split(","); return { lastName: (last ?? "").trim(), firstName: (first ?? "").trim() }; };
  assert.deepEqual(missingInfoLabels(missingInfoForRecord({ fullName: "Test, Pat", phone: "", dob: "", attorney: "Firm" }, split, "")),
    ["DOB", "Phone", "Sex", "Marital Status", "Address 1", "City", "State", "ZIP", "Initial Exam", "Date of Injury"]);
});
console.log(`${passed} passed`);
