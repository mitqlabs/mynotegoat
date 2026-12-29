/**
 * Folder person saves must not wipe other saved fields.
 * Production keeps DOB / phone / sex / marital status / email / address on
 * casemate.patient-folders.v1 while the patients table row can stay blank.
 * Mock data only.
 * Run: npx tsx scripts/tests/person-folder-wipe.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

process.env.NEXT_PUBLIC_PATIENT_FOLDERS = "on";

const store = new Map<string, string>();
const localStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() {
    return store.size;
  },
};
(globalThis as Record<string, unknown>).window = globalThis;
(globalThis as Record<string, unknown>).localStorage = localStorage;
(globalThis as Record<string, unknown>).addEventListener ??= () => {};
(globalThis as Record<string, unknown>).removeEventListener ??= () => {};
const origError = console.error;

const CASE_ID = "PT-TEST-WIPE-1";
const FOLDER_ID = `pf-${CASE_ID}`;

function tableRow(overrides: Record<string, unknown> = {}) {
  return {
    id: CASE_ID,
    fullName: "Sample, Riley",
    dob: "",
    sex: undefined,
    maritalStatus: undefined,
    phone: "(555) 010-0142",
    email: "",
    address: "",
    attorney: "Self",
    caseStatus: "Active",
    dateOfLoss: "2026-11-02",
    lastUpdate: "2026-12-20",
    priority: "Normal",
    ...overrides,
  };
}

function savedPerson() {
  return {
    folderId: FOLDER_ID,
    fullName: "Sample, Riley",
    dob: "1984-06-18",
    phone: "(555) 010-0142",
    email: "riley.sample@example.test",
    address: "40 Example Ave., Testville, CA 90000",
    sex: "Female",
    maritalStatus: "Married",
    alerts: ["NEEDS INTERPRETER"],
    updatedAt: "2026-12-20T18:00:00.000Z",
  };
}

function writeFolder(person = savedPerson()) {
  store.set(
    "casemate.patient-folders.v1",
    JSON.stringify({ people: { [FOLDER_ID]: person }, notes: [], todos: [] }),
  );
}

function readPerson() {
  const folders = JSON.parse(store.get("casemate.patient-folders.v1") ?? "{}");
  return folders.people?.[FOLDER_ID];
}

async function main() {
  const { mergeFolderPersonPatch } = await import("../../src/lib/patient-folder-store");
  const kept = mergeFolderPersonPatch(savedPerson(), { alerts: ["NEEDS INTERPRETER", "CALL FIRST"] });
  assert.equal(kept.dob, "1984-06-18");
  assert.equal(kept.sex, "Female");
  assert.equal(kept.address, "40 Example Ave., Testville, CA 90000");
  const cleared = mergeFolderPersonPatch(savedPerson(), { address: "" });
  assert.equal(cleared.address, "");
  assert.equal(cleared.dob, "1984-06-18");

  console.error = () => {};
  const mock = await import("../../src/lib/mock-data");
  const runtime = await import("../../src/lib/patient-folder-runtime");
  const storeMod = await import("../../src/lib/patient-folder-store");
  storeMod.resetFolderWriteQueue();

  // 1) A patients-table reload brings blank case-row columns. The case page
  // must show the folder values, and a later case-only save must leave them.
  writeFolder();
  mock.replacePatientsFromCloud([tableRow({ phone: "" }) as never]);
  runtime.installFolderPersonOverlay();
  let shown = mock.getPatientById(CASE_ID)!;
  assert.equal(shown.dob, "1984-06-18", "reload paints folder DOB onto the case");
  assert.equal(shown.phone, "(555) 010-0142", "reload paints folder phone");
  assert.equal(shown.sex, "Female", "reload paints folder sex");
  assert.equal(shown.maritalStatus, "Married", "reload paints folder marital status");
  assert.equal(shown.address, "40 Example Ave., Testville, CA 90000", "reload paints folder address");
  mock.updatePatientRecordById(CASE_ID, { lastUpdate: "2026-12-21", attorney: "Self" });
  await mock.waitForLastPersonSave();
  let person = readPerson();
  assert.equal(person.dob, "1984-06-18", "case-only save keeps folder DOB");
  assert.equal(person.phone, "(555) 010-0142", "case-only save keeps folder phone");
  assert.equal(person.address, "40 Example Ave., Testville, CA 90000", "case-only save keeps folder address");
  assert.equal(person.sex, "Female", "case-only save keeps folder sex");
  assert.equal(person.maritalStatus, "Married", "case-only save keeps folder marital status");

  // 2) Adding an alert fills untouched fields from the folder, not the blank row.
  writeFolder();
  mock.replacePatientsFromCloud([tableRow() as never]);
  // Force memory back to the table row, then save only the alert.
  mock.patients.splice(0, mock.patients.length, tableRow() as never);
  mock.updatePatientRecordById(CASE_ID, { alerts: ["NEEDS INTERPRETER", "ALLERGIC TO LATEX"] });
  await mock.waitForLastPersonSave();
  person = readPerson();
  assert.deepEqual(person.alerts, ["NEEDS INTERPRETER", "ALLERGIC TO LATEX"]);
  assert.equal(person.dob, "1984-06-18", "alert save keeps folder DOB");
  assert.equal(person.sex, "Female", "alert save keeps folder sex");
  assert.equal(person.maritalStatus, "Married", "alert save keeps folder marital status");
  assert.equal(person.address, "40 Example Ave., Testville, CA 90000", "alert save keeps folder address");
  assert.equal(person.phone, "(555) 010-0142", "alert save keeps the phone");
  assert.equal(person.email, "riley.sample@example.test", "alert save keeps folder email");

  // 3) Rapid Sex then Marital Status: both persist without waiting.
  writeFolder({ ...savedPerson(), sex: "", maritalStatus: "" });
  mock.replacePatientsFromCloud([tableRow({ phone: "(555) 010-0142" }) as never]);
  runtime.installFolderPersonOverlay();
  mock.updatePatientRecordById(CASE_ID, { sex: "Female" });
  mock.updatePatientRecordById(CASE_ID, { maritalStatus: "Married" });
  await mock.waitForLastPersonSave();
  person = readPerson();
  assert.equal(person.sex, "Female", "rapid sex save is kept");
  assert.equal(person.maritalStatus, "Married", "rapid marital-status save is kept");
  assert.equal(person.dob, "1984-06-18", "rapid edits keep DOB");
  assert.equal(person.address, "40 Example Ave., Testville, CA 90000", "rapid edits keep address");

  // 4) Intentional clear still works.
  mock.updatePatientRecordById(CASE_ID, { address: "" });
  await mock.waitForLastPersonSave();
  person = readPerson();
  assert.equal(person.address, "", "clearing address saves the blank");
  assert.equal(person.dob, "1984-06-18", "clearing address keeps DOB");
  assert.equal(person.sex, "Female", "clearing address keeps sex");

  console.error = origError;

  const page = readFileSync("src/components/patient-case-file.tsx", "utf8");
  assert.match(page, /readSavedPersonForCase\(patient\.id\)/, "case page reads the saved folder person");
  assert.match(page, /subscribeFolderCloud\(takePatient\)/, "case page takes in folder person updates");
  assert.match(page, /openedBlank/, "case page will not autosave blanks it opened with over folder values");

  const mockSrc = readFileSync("src/lib/mock-data.ts", "utf8");
  assert.match(mockSrc, /savePersonPatchForCase/, "person saves send only the touched fields");
  assert.doesNotMatch(mockSrc, /typeof person\.dob === "string" \? person\.dob : existingPatient\.dob/);

  const runtimeSrc = readFileSync("src/lib/patient-folder-runtime.ts", "utf8");
  assert.match(runtimeSrc, /mergeFolderPersonPatch/);
  assert.match(runtimeSrc, /setFolderCloudCacheListener/);

  console.log("person-folder-wipe tests passed");
}

main().catch((err) => {
  console.error = origError;
  console.error(err);
  process.exit(1);
});
