/**
 * New Patient → Add Case offers the patient "Add to Contacts?" prompt once,
 * after the case is saved, and the vCard can include the case number.
 * Fictional names only.
 * Run: npx tsx scripts/tests/patient-add-contact-prompt.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  caseAddContactHref,
  clearPendingPatientContact,
  patientContactOfferPending,
  rememberPendingPatientContact,
} from "../../src/lib/pending-patient-contact";

const store = new Map<string, string>();
(globalThis as { window?: unknown }).window = {
  sessionStorage: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  },
};

rememberPendingPatientContact("pf-PT-1", "PT-1");
assert.equal(patientContactOfferPending(["PT-1"]), true);
assert.equal(patientContactOfferPending(["pf-PT-1"]), true);
assert.equal(patientContactOfferPending(["PT-other"]), false);
assert.equal(caseAddContactHref("PT-9"), "/patients/PT-9?addContact=1");
clearPendingPatientContact();
assert.equal(patientContactOfferPending(["PT-1"]), false);

const profile = readFileSync("src/components/patient-folder-live.tsx", "utf8");
const caseFile = readFileSync("src/components/patient-case-file.tsx", "utf8");
const page = readFileSync("src/app/(portal)/patients/page.tsx", "utf8");
const prompt = readFileSync("src/components/patient-add-to-contacts-prompt.tsx", "utf8");
const registry = readFileSync("src/lib/cloud-key-registry.ts", "utf8");

assert.match(prompt, /Add to Contacts\?/);
assert.match(prompt, /phone or Mac contacts/);
assert.match(prompt, /Case # \$\{caseLabel\} will be included/);
assert.match(profile, /PatientAddToContactsPrompt/);
assert.match(caseFile, /PatientAddToContactsPrompt/);
assert.match(profile, /rememberPendingPatientContact\(folderId\)/);
assert.match(profile, /caseAddContactHref\(created\.id\)/, "Add Case carries the offer to the case page");
assert.match(profile, /note: numberedCase \? `Case #: \$\{numberedCase\}`/);
assert.match(caseFile, /note: caseNumber \? `Case #: \$\{caseNumber\}`/);
assert.match(caseFile, /if \(!caseNumber\) return/);
assert.match(page, /rememberPendingPatientContact/);
assert.match(page, /caseAddContactHref\(intakeId\)/);
assert.match(registry, /"notegoat\.pending-patient-add-contact": "system"/);
assert.doesNotMatch(profile, /ContactGapPrompt/, "attorney contact-gap popup stays off this path");

console.log("patient-add-contact-prompt: ok");
