/**
 * After Create Patient or + Case / Add Case, a new attorney is offered through
 * the shared Add to Contacts popup. Matching follows the old Attorney-category
 * lookup. Fictional names only.
 * Run: npx tsx scripts/tests/case-attorney-contact-gap.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { attorneyContactGap } from "../../src/components/contact-gap-prompt";

const contacts = [
  { id: "c1", name: "Lantern Law Group", category: "Attorney" },
  { id: "c2", name: "Northstar Imaging", category: "Imaging Center" },
];

assert.equal(attorneyContactGap(contacts, ""), null);
assert.equal(attorneyContactGap(contacts, "SELF"), null);
assert.equal(attorneyContactGap(contacts, "pro se"), null);
assert.equal(attorneyContactGap(contacts, "—"), null);
assert.equal(attorneyContactGap(contacts, "-"), null);
assert.equal(attorneyContactGap(contacts, "  Lantern   Law Group  "), null, "Attorney category and collapsed spaces count as a match");
assert.ok(attorneyContactGap(contacts, "Northstar Imaging"), "a non-attorney contact with the same name is not an attorney match");

const missing = attorneyContactGap(contacts, "  Cedar  Counsel  ", "8185550144");
assert.ok(missing);
assert.equal(missing?.name, "Cedar Counsel");
assert.equal(missing?.categoryHint, "Attorney");
assert.equal(missing?.phone, "8185550144");

const page = readFileSync("src/app/(portal)/patients/page.tsx", "utf8");
const folder = readFileSync("src/components/patient-folder-live.tsx", "utf8");
const caseFile = readFileSync("src/components/patient-case-file.tsx", "utf8");
const prompt = readFileSync("src/components/contact-gap-prompt.tsx", "utf8");

assert.match(prompt, /z-\[60\]/);
assert.doesNotMatch(prompt, /z-\[80\]/);
assert.match(prompt, /onSaved\?\.\(result\.contact\)/);
assert.match(page, /attorneyContactGap\(contacts, attorneyName, attorneyPhone\)/);
assert.match(page, /offerAttorneyContact\(intakeId, attorneyName, draft\.attorneyPhone\)/);
assert.match(page, /offerAttorneyContact\(created\.id, draft\.attorney, draft\.attorneyPhone\)/);
assert.match(page, /updatePatientRecordById\(contactGapCaseIdRef\.current, \{ attorney: savedName \}\)/);
assert.doesNotMatch(page, /rememberAttorney/);
assert.match(folder, /attorneyContactGap\(contacts, draft\.attorney, draft\.attorneyPhone\)/);
assert.match(folder, /dualWriteKvOrThrow\(STORAGE_KEY_CONTACT_DIRECTORY, "contacts", loadContactDirectory\(\)\)/);
assert.match(folder, /waitForLastPatientsPersist\(\)/);
assert.match(folder, /Promise\.allSettled/);
assert.match(folder, /window\.location\.assign\(nextHref\)/);
assert.match(folder, /if \(href\) window\.location\.assign\(href\)/);
assert.doesNotMatch(folder, /savedAttorneyNameRef/);
assert.doesNotMatch(folder, /caseMessage && !addingCase/);
assert.doesNotMatch(page, /savedAttorneyNameRef/);
assert.match(prompt, /savingRef/);
assert.match(prompt, /disabled=\{saving\}/);
assert.match(folder, /updatePatientRecordById\(contactGapCaseIdRef\.current, \{ attorney: savedName \}\)/);
assert.equal((folder.match(/updatePatientRecordById\(contactGapCaseIdRef\.current/g) ?? []).length, 1, "attorney update happens once, in onSaved");
assert.match(page, /updatePatientRecordById\(contactGapCaseIdRef\.current, \{ attorney: savedName \}\)/);
assert.equal((page.match(/updatePatientRecordById\(contactGapCaseIdRef\.current/g) ?? []).length, 1, "list page attorney update happens once");
assert.match(caseFile, /Add New Attorney\?/);
assert.equal(caseFile.includes("attorneyContactGap"), false);
assert.match(folder, /searchParams\.get\("addContact"\) === "1"/);

console.log("case-attorney-contact-gap: ok");
