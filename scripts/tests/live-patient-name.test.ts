/**
 * Encounter / appointment screens show the LIVE patient-file name, and only
 * fall back to the name copy stored on the encounter or appointment when the
 * patient record is missing. Display-only: stored rows are not rewritten.
 * Synthetic fixtures only (no patient data).
 * Run: npx tsx scripts/tests/live-patient-name.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { livePatientName } from "../../src/lib/live-patient-name";

let pass = 0;
function test(name: string, fn: () => void) {
  fn();
  pass++;
  console.log("PASS", name);
}

const directory = [
  { id: "p1", fullName: "Example, Nikolay" },
  { id: "p2", fullName: "  " },
];

test("renamed patient: live patient-file name wins over the stored copy", () => {
  assert.equal(livePatientName("p1", "Example, Nikolai", directory), "Example, Nikolay");
});

test("patient record missing: falls back to the stored copy", () => {
  assert.equal(livePatientName("gone", "Example, Nikolai", directory), "Example, Nikolai");
});

test("blank live name: falls back to the stored copy", () => {
  assert.equal(livePatientName("p2", "Stored, Name", directory), "Stored, Name");
});

test("no patient id: uses the stored copy", () => {
  assert.equal(livePatientName("", "Stored, Name", directory), "Stored, Name");
  assert.equal(livePatientName(null, undefined, directory), "");
});

test("encounter header and Patient box use the live name", () => {
  const src = readFileSync("src/components/encounter-workspace.tsx", "utf8");
  assert.match(
    src,
    /<h3 className="truncate text-lg font-semibold leading-tight">\{livePatientName\(selectedEncounter\.patientId, selectedEncounter\.patientName, patients\)\}<\/h3>/,
  );
  assert.doesNotMatch(src, /setEncounterSearch\(appointment\.patientName\)/);
});

test("schedule cards and appointment pop-up use the live name", () => {
  const src = readFileSync("src/app/(portal)/appointments/page.tsx", "utf8");
  assert.doesNotMatch(src, />\{appointment\.patientName\}\{noOfficeTag/);
  assert.doesNotMatch(src, /<h4 className="text-xl font-semibold">\{selectedAppointment\.patientName\}<\/h4>/);
});

console.log(`\n${pass} passed`);
