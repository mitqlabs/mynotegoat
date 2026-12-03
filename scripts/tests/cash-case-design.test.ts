/**
 * Cash cases are case rows. The chooser sets the type. New cash rows
 * do not invent an attorney or a date of injury.
 * Run: npx tsx scripts/tests/cash-case-design.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cashCaseSummary, fileShowChoices } from "../../src/lib/patient-folders";
import { createPatientRecord } from "../../src/lib/mock-data";

const read = (path: string) => readFileSync(path, "utf8");

assert.equal(
  cashCaseSummary({ visitsUsed: 8, visitsTotal: 12, lastVisit: "10/28/26", paid: 640 }),
  "8 of 12 used · 4 remaining · 10/28/26 · $640 paid",
);
assert.equal(
  cashCaseSummary({ visitsUsed: 0, visitsTotal: 0, lastVisit: "", paid: 0 }),
  "$0 paid",
);

const shows = fileShowChoices([
  { id: "c1", label: "102826SMJO", kind: "cash" },
  { id: "p1", label: "090126NGLE", kind: "pi" },
  { id: "p2", label: "010125NGLE", kind: "pi" },
]);
assert.deepEqual(shows.map((item) => item.label), ["All", "Main", "Cash", "090126NGLE", "010125NGLE"]);
assert.equal(shows[2].id, "c1");

const cash = createPatientRecord({
  lastName: "Preview",
  firstName: "Cash",
  phone: "818-555-0191",
  dateOfLoss: "",
  isCashPatient: true,
})!;
assert.equal(cash.isCashPatient, true);
assert.equal(cash.dateOfLoss, "");
assert.equal(cash.attorney, "");

const pi = createPatientRecord({
  lastName: "Preview",
  firstName: "Injury",
  phone: "818-555-0192",
  dateOfLoss: "",
})!;
assert.equal(pi.isCashPatient, undefined);
assert.equal(pi.attorney, "Self");

const patientsPage = read("src/app/(portal)/patients/page.tsx");
assert.equal(patientsPage.includes("isCashPatient: base.isCashPatient"), false);
assert.match(patientsPage, /askKind=\{casePopup\.source === "add"\}/);
assert.match(patientsPage, /const cash = draft\.kind === "cash"/);
assert.doesNotMatch(patientsPage, /mode === "cases" && patient\.isCashPatient/);
assert.match(patientsPage, /isNonPiPatient\(patient\)/);
assert.match(patientsPage, /data-testid="case-list-non-pi-tab"/);
assert.match(patientsPage, /NON_PI_LABEL/);
assert.match(patientsPage, /data-testid="patient-list-type-filter"/);
assert.match(patientsPage, /new-patient-kind/);

const popup = read("src/components/new-patient-case-popup.tsx");
assert.match(popup, /data-testid="case-kind-chooser"/);
assert.match(popup, /Choose PI case or Cash case/);
assert.match(popup, /showPiFields/);

const header = read("src/components/patient-file-header.tsx");
assert.match(header, /Patient List/);
assert.match(header, /recordLabel/);
assert.equal(header.includes("/ Case"), false);

const caseFile = read("src/components/patient-case-file.tsx");
assert.match(caseFile, /recordLabel=\{isCashPatient \? "Cash" : caseNumber \|\| "Case"\}/);
assert.match(caseFile, /isCashPatient \? attorney\.trim\(\)/);
assert.match(caseFile, /\{isCashPatient \? "To-Do" : "Case Flow \/ To-Do"\}/);
assert.equal(caseFile.includes("Non-PI Patient"), false);

const folder = read("src/components/patient-folder-live.tsx");
assert.equal(folder.includes('attorney: draft.attorney || "Self"'), false);
assert.match(folder, /askKind/);
assert.match(folder, /isCashPatient: cash/);

const dashboard = read("src/app/(portal)/dashboard/page.tsx");
assert.match(dashboard, /if \(patient\.isCashPatient\) return false/);

const page = read("src/components/patient-folder-views.tsx");
assert.match(page, /data-testid="patient-page"/);
assert.match(page, /data-testid="patient-add-case"/);
assert.match(page, /data-testid="patient-cases"/);
assert.match(read("src/components/patient-person-fields.tsx"), /pairStreet/);

console.log("cash case design OK");
