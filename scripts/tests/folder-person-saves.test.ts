/**
 * Rapid folder person saves must all persist (sex/DOB on the folder record).
 * Run: npx tsx scripts/tests/folder-person-saves.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { unionMerge } from "../../src/lib/kv-merge";
import {
  applyFolderPerson,
  emptyFolderCloud,
  normalizeFolderCloud,
  type FolderPersonWrite,
} from "../../src/lib/patient-folder-store";

function person(fullName: string, sex: string, dob: string): FolderPersonWrite {
  return {
    fullName,
    dob,
    phone: "818-555-0100",
    email: "",
    address: "",
    sex,
    maritalStatus: "",
    alerts: [],
  };
}

const start = emptyFolderCloud();
const onlyA = applyFolderPerson(structuredClone(start), "pf-cm-patient-138", person("Abu-jaber, Farah", "Male", "1969-09-07"), "2026-11-30T20:31:35.000Z");
const onlyB = applyFolderPerson(structuredClone(start), "pf-cm-patient-75", person("Amin, Chaza", "Female", "1977-10-20"), "2026-11-30T20:33:29.000Z");

// The old race: each click built a full snapshot from the same starting cloud,
// so the later write dropped the earlier patient's sex.
assert.equal(onlyB.people["pf-cm-patient-138"], undefined);
assert.equal(onlyB.people["pf-cm-patient-75"]?.sex, "Female");

// The queue applies each click to the latest snapshot, so both remain.
const queued = applyFolderPerson(
  applyFolderPerson(structuredClone(start), "pf-cm-patient-138", person("Abu-jaber, Farah", "Male", "1969-09-07"), "2026-11-30T20:31:35.000Z"),
  "pf-cm-patient-75",
  person("Amin, Chaza", "Female", "1977-10-20"),
  "2026-11-30T20:33:29.000Z",
);
assert.equal(queued.people["pf-cm-patient-138"]?.sex, "Male");
assert.equal(queued.people["pf-cm-patient-75"]?.sex, "Female");

// A stale full-cloud write still keeps both after union with the latest local copy.
const merged = normalizeFolderCloud(unionMerge(onlyB, queued));
assert.equal(merged.people["pf-cm-patient-138"]?.sex, "Male");
assert.equal(merged.people["pf-cm-patient-75"]?.sex, "Female");

// A later click on the same person updates sex without dropping the other.
applyFolderPerson(queued, "pf-cm-patient-138", person("Abu-jaber, Farah", "Female", "1969-09-07"), "2026-11-30T20:40:00.000Z");
assert.equal(queued.people["pf-cm-patient-138"]?.sex, "Female");
assert.equal(queued.people["pf-cm-patient-75"]?.sex, "Female");

const store = readFileSync(new URL("../../src/lib/patient-folder-store.ts", import.meta.url), "utf8");
assert.match(store, /enqueueFolderCloudMutation/);
assert.match(store, /saveFolderPersonRecord/);
assert.match(store, /Each mutator sees the latest local/);

const runtime = readFileSync(new URL("../../src/lib/patient-folder-runtime.ts", import.meta.url), "utf8");
assert.match(runtime, /saveFolderPersonRecord\(folderId, person\)/);
assert.doesNotMatch(runtime, /const cloud = loadFolderCloud\(\);\s*const previous/);

const mock = readFileSync(new URL("../../src/lib/mock-data.ts", import.meta.url), "utf8");
assert.match(mock, /export async function savePatientDemographicsById/);
assert.match(mock, /lastPersonSave/);
assert.match(mock, /return result\.cloudOk/);

console.log("folder-person-saves tests passed");
