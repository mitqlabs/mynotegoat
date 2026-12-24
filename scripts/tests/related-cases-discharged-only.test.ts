import assert from "node:assert/strict";
import {
  isDischargedCaseStatus,
  isRelatedCaseSearchable,
  isRelatedCaseSearchableFor,
} from "../../src/lib/patient-name-match";

const ACTIVE = ["Active", "active", " ACTIVE ", "", undefined, null];
const DISCHARGED = ["Discharged", "discharged", " DISCHARGED "];
const OTHER = ["Ready To Submit", "Submitted", "Dropped", "Paid", "Closed"];

// Unchecked (default): exactly the previous active-only rule.
for (const s of [...ACTIVE, ...DISCHARGED, ...OTHER]) {
  assert.equal(isRelatedCaseSearchableFor(s, false), isRelatedCaseSearchable(s), "unchecked " + String(s));
}
for (const s of ACTIVE) assert.equal(isRelatedCaseSearchableFor(s, false), true, "unchecked active " + String(s));
for (const s of [...DISCHARGED, ...OTHER]) assert.equal(isRelatedCaseSearchableFor(s, false), false, "unchecked non-active " + s);

// Checked: only discharged cases.
for (const s of DISCHARGED) assert.equal(isRelatedCaseSearchableFor(s, true), true, "checked discharged " + s);
for (const s of [...ACTIVE, ...OTHER]) assert.equal(isRelatedCaseSearchableFor(s, true), false, "checked not discharged " + String(s));

// Checked and unchecked are complements for discharged cases; active never shows when checked.
for (const s of DISCHARGED) assert.notEqual(isRelatedCaseSearchableFor(s, true), isRelatedCaseSearchableFor(s, false));
for (const s of ACTIVE) assert.equal(isRelatedCaseSearchableFor(s, true), false);

// Discharged predicate edge cases.
assert.equal(isDischargedCaseStatus("Discharge"), false);
assert.equal(isDischargedCaseStatus("Discharged Today"), false);
assert.equal(isDischargedCaseStatus(null), false);
assert.equal(isDischargedCaseStatus(undefined), false);

// List filtering, including empty lists.
type P = { id: string; caseStatus?: string | null };
const patients: P[] = [
  { id: "a", caseStatus: "Active" },
  { id: "b", caseStatus: "" },
  { id: "c", caseStatus: "Discharged" },
  { id: "d", caseStatus: "Paid" },
  { id: "e" },
];
const pick = (list: P[], only: boolean) => list.filter((p) => isRelatedCaseSearchableFor(p.caseStatus, only)).map((p) => p.id);
assert.deepEqual(pick(patients, false), ["a", "b", "e"]);
assert.deepEqual(pick(patients, true), ["c"]);
assert.deepEqual(pick([], false), []);
assert.deepEqual(pick([], true), []);
assert.deepEqual(pick([{ id: "x", caseStatus: "Active" }], true), []);
assert.deepEqual(pick([{ id: "y", caseStatus: "Discharged" }], false), []);

console.log("related-cases-discharged-only: all passed");
