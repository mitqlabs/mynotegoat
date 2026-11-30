/**
 * Sex and age buckets for Statistics → Patient Demographics.
 * Run: npx tsx scripts/tests/patient-demographics.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ageBandLabel,
  dobInputToIso,
  noDobPatients,
  rowsWithFixesToShow,
  sexNotSetPatients,
  withSavedDemographics,
  sectionsOpenedByLocationHash,
  sexLabel,
  summarizeAge,
  summarizeSex,
  type DemographicPatient,
} from "../../src/lib/patient-demographics";

const AS_OF = "2026-11-23";

assert.equal(sexLabel("Male"), "Male");
assert.equal(sexLabel(" Female "), "Female");
assert.equal(sexLabel(""), "Not set");
assert.equal(sexLabel(undefined), "Not set");
assert.equal(sexLabel(null), "Not set");
assert.equal(sexLabel("Other"), "Not set");
assert.equal(sexLabel("male"), "Not set");

const sexPatients: DemographicPatient[] = [
  { sex: "Male" },
  { sex: "Male" },
  { sex: "Female" },
  { sex: "" },
  { sex: "Other" },
  { sex: "Female", deleted: true },
];
const sex = summarizeSex(sexPatients);
assert.equal(sex.total, 5);
assert.deepEqual(
  sex.rows.map((row) => [row.label, row.count, row.percent]),
  [
    ["Male", 2, 40],
    ["Female", 1, 20],
    ["Not set", 2, 40],
  ],
);
assert.equal(summarizeSex([]).total, 0);
assert.equal(summarizeSex([]).rows[0].percent, 0);

assert.equal(ageBandLabel("2010-11-23", AS_OF), "Under 18");
assert.equal(ageBandLabel("2008-11-24", AS_OF), "Under 18"); // turns 18 tomorrow
assert.equal(ageBandLabel("2008-11-23", AS_OF), "18-29");
assert.equal(ageBandLabel("11/24/1996", AS_OF), "18-29"); // 29 until tomorrow
assert.equal(ageBandLabel("1996-11-23", AS_OF), "30-39");
assert.equal(ageBandLabel("1986-01-01", AS_OF), "40-49");
assert.equal(ageBandLabel("1976-06-15", AS_OF), "50-59");
assert.equal(ageBandLabel("11/24/1956", AS_OF), "60-69");
assert.equal(ageBandLabel("1956-11-23", AS_OF), "70+");
assert.equal(ageBandLabel("1940-01-01", AS_OF), "70+");
assert.equal(ageBandLabel("", AS_OF), "No DOB");
assert.equal(ageBandLabel(undefined, AS_OF), "No DOB");
assert.equal(ageBandLabel("02/31/2000", AS_OF), "No DOB");
assert.equal(ageBandLabel("2030-01-01", AS_OF), "No DOB");
assert.equal(ageBandLabel("2026-11-23", AS_OF), "Under 18");

const agePatients: DemographicPatient[] = [
  { dob: "2015-01-01" },
  { dob: "2000-01-01" },
  { dob: "2000-05-01" },
  { dob: "1990-01-01" },
  { dob: "1982-01-01" },
  { dob: "1972-01-01" },
  { dob: "1962-01-01" },
  { dob: "1948-01-01" },
  { dob: "" },
  { dob: "not-a-date" },
  { dob: "2010-01-01", deleted: true },
];
const age = summarizeAge(agePatients, AS_OF);
assert.equal(age.total, 10);
assert.deepEqual(
  age.rows.map((row) => [row.label, row.count]),
  [
    ["Under 18", 1],
    ["18-29", 2],
    ["30-39", 1],
    ["40-49", 1],
    ["50-59", 1],
    ["60-69", 1],
    ["70+", 1],
    ["No DOB", 2],
  ],
);
assert.equal(age.rows[1].percent, 20);
assert.equal(age.rows[7].percent, 20);

assert.deepEqual(sectionsOpenedByLocationHash("#patients-by-location"), ["patientDemographics", "demographicsLocation"]);
assert.deepEqual(sectionsOpenedByLocationHash("#other"), []);

const registry = readFileSync(new URL("../../src/lib/cloud-key-registry.ts", import.meta.url), "utf8");
assert.match(registry, /"casemate\.dashboard\.sections-open\.v1": "user"/);
const remembered = readFileSync(new URL("../../src/components/remembered-open.tsx", import.meta.url), "utf8");
assert.match(remembered, /casemate\.dashboard\.sections-open\.v1/);
assert.match(remembered, /!== false/);
const section = readFileSync(new URL("../../src/components/patient-demographics-section.tsx", import.meta.url), "utf8");
assert.match(section, /id="patients-by-location"|PatientsByLocationCard/);
assert.match(section, /Male\/Female/);
assert.match(section, /title="Age"/);
const page = readFileSync(new URL("../../src/app/(portal)/dashboard/page.tsx", import.meta.url), "utf8");
assert.match(page, /PatientDemographicsSection/);
assert.match(page, /ATTORNEY_PERFORMANCE_SECTION/);
assert.match(page, />Attorney Performance</);

// Not set / No DOB lists (clickable rows on Statistics, like No address under Location).
const fixPeople = [
  { id: "b", fullName: "Brown, Ann", sex: "", dob: "" },
  { id: "a", fullName: "Adams, Joe", sex: "Other", dob: "1990-01-01" },
  { id: "c", fullName: "Cole, Sam", sex: "Male", dob: "not-a-date" },
  { id: "d", fullName: "Diaz, Eva", sex: "", dob: "", deleted: true },
];
assert.deepEqual(sexNotSetPatients(fixPeople).map((p) => p.id), ["a", "b"]);
assert.deepEqual(noDobPatients(fixPeople, AS_OF).map((p) => p.id), ["b", "c"]);
assert.equal(dobInputToIso("01/26/1990", AS_OF), "1990-01-26");
assert.equal(dobInputToIso("02/31/1990", AS_OF), "");
assert.equal(dobInputToIso("01/26/2030", AS_OF), "");
assert.equal(dobInputToIso("01/26/1850", AS_OF), "");
assert.equal(dobInputToIso("0126199", AS_OF), "");
const afterSave = withSavedDemographics(fixPeople, { b: { sex: "Female", dob: "1980-05-05" }, c: { dob: "2001-02-03" } });
assert.equal(summarizeSex(afterSave).rows.find((r) => r.key === "Not set")?.count, 1);
assert.equal(summarizeAge(afterSave, AS_OF).rows.find((r) => r.key === "No DOB")?.count, 0);
assert.equal(withSavedDemographics(fixPeople, {}), fixPeople);

// Not set / No DOB disappear when there is nobody left to fix. Male/Female and age bands stay.
const allSet = [
  { sex: "Male" as const, dob: "1990-01-01" },
  { sex: "Female" as const, dob: "1980-01-01" },
];
assert.deepEqual(
  rowsWithFixesToShow(summarizeSex(allSet).rows).map((row) => [row.label, row.count]),
  [
    ["Male", 1],
    ["Female", 1],
  ],
);
assert.deepEqual(
  rowsWithFixesToShow(summarizeAge(allSet, AS_OF).rows).map((row) => row.label),
  ["Under 18", "18-29", "30-39", "40-49", "50-59", "60-69", "70+"],
);
assert.ok(rowsWithFixesToShow(summarizeSex(fixPeople).rows).some((row) => row.key === "Not set" && row.count === 2));
assert.ok(rowsWithFixesToShow(summarizeAge(fixPeople, AS_OF).rows).some((row) => row.key === "No DOB" && row.count === 2));
assert.match(section, /rowsWithFixesToShow/);
assert.match(section, /row.count > 0/);
assert.doesNotMatch(section, /list doesn't vanish when the last one is fixed/);
assert.match(section, /savePatientDemographicsById\(id, \{ sex \}\)/);
assert.match(section, /savePatientDemographicsById\(id, \{ dob \}\)/);
assert.match(section, /function useLivePersonFields/);
assert.match(section, /PATIENTS_STORAGE_KEY/);
assert.match(section, /PATIENT_FOLDERS_KEY/);
assert.doesNotMatch(section, /localStorage/);
// Male | Female switch per row, DOB saves on Enter or blur, rows stay put after a save.
// The checkmark waits for the cloud write; a failed save shows Retry.
assert.match(section, /role="radiogroup"/);
assert.match(section, /onBlur=\{\(\) => void save\(\)\}/);
assert.match(section, /function useFrozenList/);
assert.match(section, />\s*Retry\s*</);
assert.match(section, /rowStatus === "saved"/);

console.log("patient-demographics tests passed");
