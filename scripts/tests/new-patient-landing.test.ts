/**
 * Create Patient lands on the Patient Profile (/patients/pf-...) when patient
 * folders are on, and still carries ?addContact=1.
 * Run: npx tsx scripts/tests/new-patient-landing.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { newPatientLandingHref } from "../../src/lib/new-patient-landing";

const list = [
  { id: "PT-100-1", fullName: "Older, Pat", dob: "1980-01-01" },
  { id: "PT-200-2", fullName: "Wambaa, Sam", dob: "" },
];

assert.equal(newPatientLandingHref("PT-200-2", list, true), "/patients/pf-PT-200-2?addContact=1", "folders on: profile");
assert.equal(newPatientLandingHref("PT-200-2", list, false), "/patients/PT-200-2?addContact=1", "folders off: old case page");

// Same person (name + DOB) already has an older case: land on that person's folder.
const returning = [
  { id: "PT-300-3", fullName: "Repeat, Rita", dob: "1990-05-05" },
  { id: "PT-400-4", fullName: "Repeat, Rita", dob: "1990-05-05" },
];
assert.equal(newPatientLandingHref("PT-400-4", returning, true), "/patients/pf-PT-300-3?addContact=1", "joins existing folder");

// Unknown id still opens a profile-shaped route rather than crashing.
assert.equal(newPatientLandingHref("PT-999-9", list, true), "/patients/pf-PT-999-9?addContact=1");

const page = readFileSync("src/app/(portal)/patients/page.tsx", "utf8");
assert.match(page, /newPatientLandingHref\(createdPatient\.id, patients, patientFoldersEnabled\(\)\)/, "Create Patient uses the landing helper");
assert.match(page, /router\.push\(landingHref\)/, "Create Patient still lands on that href");
const profile = readFileSync("src/components/patient-folder-live.tsx", "utf8");
assert.match(profile, /url\.searchParams\.get\("addContact"\) !== "1"/, "profile keeps the Add to Contacts offer");
assert.match(profile, /caseAddContactHref\(created\.id\)/, "profile Add Case opens the case with the contact offer");
assert.match(profile, /window\.addEventListener\("storage", onStorage\)/, "profile re-reads cases saved in another tab");

console.log("new-patient-landing: ok");
