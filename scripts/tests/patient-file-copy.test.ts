import assert from "node:assert/strict";
import { copiedFileName, copyToCaseLabel } from "../../src/lib/patient-file-copy";

const john = { caseNumber: "071826SMJO", fullName: "Smith, John" };
const johnNew = { caseNumber: "120126SMJO", fullName: "Smith, John" };

// Old case prefix swapped for the new case's prefix; extension kept.
assert.equal(copiedFileName("071826SMJO Smith, John - ID Card.pdf", john, johnNew), "120126SMJO Smith, John - ID Card.pdf");
// No prefix on the source: destination prefix added like a fresh upload.
assert.equal(copiedFileName("ID Card.jpg", john, johnNew), "120126SMJO Smith, John - ID Card.jpg");
// Same case number prefix is not doubled.
assert.equal(copiedFileName("071826SMJO Smith, John - ID.pdf", john, john), "071826SMJO Smith, John - ID.pdf");

const sibs = [
  { id: "a", fullName: "Smith, John", isCashPatient: false },
  { id: "b", fullName: "Smith, John", isCashPatient: true },
];
assert.equal(copyToCaseLabel(sibs[0], sibs, "071826SMJO"), "071826SMJO");
assert.equal(copyToCaseLabel(sibs[1], sibs, ""), "Cash");
console.log("patient-file-copy ok");
