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
  const keptUndefined = mergeFolderPersonPatch(savedPerson(), { sex: undefined, maritalStatus: undefined, alerts: undefined, dob: undefined });
  assert.equal(keptUndefined.sex, "Female", "undefined sex keeps the saved value");
  assert.equal(keptUndefined.maritalStatus, "Married", "undefined marital status keeps the saved value");
  assert.deepEqual(keptUndefined.alerts, ["NEEDS INTERPRETER"], "undefined alerts keep the saved value");
  assert.equal(keptUndefined.dob, "1984-06-18", "undefined DOB keeps the saved value");

  console.error = () => {};
  const mock = await import("../../src/lib/mock-data");
  const runtime = await import("../../src/lib/patient-folder-runtime");
  const storeMod = await import("../../src/lib/patient-folder-store");
  storeMod.resetFolderWriteQueue();
  storeMod.resetFolderCloudMemoryForTest();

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

  // 5) Two different people can share a name. Blank DOBs and different phones
  // and addresses must stay in separate folders. Name alone never joins them.
  const rileyA = "PT-TEST-NAME-A";
  const rileyB = "PT-TEST-NAME-B";
  const rowA = tableRow({ id: rileyA, phone: "(555) 010-0101", address: "", dob: "" });
  const rowB = tableRow({ id: rileyB, phone: "(555) 010-0202", address: "", dob: "" });
  store.set(
    "casemate.patient-folders.v1",
    JSON.stringify({
      people: {
        [`pf-${rileyA}`]: {
          folderId: `pf-${rileyA}`,
          fullName: "Sample, Riley",
          dob: "1984-06-18",
          phone: "(555) 010-0101",
          email: "riley.a@example.test",
          address: "10 First St., Testville, CA 90000",
          sex: "Female",
          maritalStatus: "Married",
          alerts: [],
          updatedAt: "2026-12-20T18:00:00.000Z",
        },
        [`pf-${rileyB}`]: {
          folderId: `pf-${rileyB}`,
          fullName: "Sample, Riley",
          dob: "1991-02-03",
          phone: "(555) 010-0202",
          email: "riley.b@example.test",
          address: "20 Second St., Testville, CA 90000",
          sex: "Male",
          maritalStatus: "Single",
          alerts: [],
          updatedAt: "2026-12-20T18:00:00.000Z",
        },
      },
      notes: [],
      todos: [],
    }),
  );
  mock.replacePatientsFromCloud([rowA as never, rowB as never]);
  runtime.installFolderPersonOverlay();
  const shownA = mock.getPatientById(rileyA)!;
  const shownB = mock.getPatientById(rileyB)!;
  assert.equal(shownA.dob, "1984-06-18");
  assert.equal(shownA.phone, "(555) 010-0101");
  assert.equal(shownA.address, "10 First St., Testville, CA 90000");
  assert.equal(shownB.dob, "1991-02-03");
  assert.equal(shownB.phone, "(555) 010-0202");
  assert.equal(shownB.address, "20 Second St., Testville, CA 90000");
  assert.equal(shownA.sex, "Female");
  assert.equal(shownB.sex, "Male");
  mock.updatePatientRecordById(rileyA, { alerts: ["CALL FIRST"] });
  await mock.waitForLastPersonSave();
  const foldersAfter = JSON.parse(store.get("casemate.patient-folders.v1") ?? "{}");
  assert.deepEqual(foldersAfter.people[`pf-${rileyA}`].alerts, ["CALL FIRST"]);
  assert.equal(foldersAfter.people[`pf-${rileyA}`].address, "10 First St., Testville, CA 90000");
  assert.equal(foldersAfter.people[`pf-${rileyB}`].address, "20 Second St., Testville, CA 90000");
  assert.equal(foldersAfter.people[`pf-${rileyB}`].phone, "(555) 010-0202");
  assert.equal(foldersAfter.people[`pf-${rileyB}`].dob, "1991-02-03");
  assert.deepEqual(foldersAfter.people[`pf-${rileyB}`].alerts, []);

  // 6) Case-page lookup reuses the folder map. A second read does not regroup.
  const beforeReads = runtime.folderLookupGroupCount;
  assert.equal(runtime.readSavedPersonForCase(rileyA)?.address, "10 First St., Testville, CA 90000");
  assert.equal(runtime.readSavedPersonForCase(rileyB)?.address, "20 Second St., Testville, CA 90000");
  assert.equal(runtime.readSavedPersonForCase(rileyA)?.phone, "(555) 010-0101");
  assert.equal(runtime.folderLookupGroupCount, beforeReads, "repeated case-page reads reuse the folder lookup");

  // 7) Blank-save guard and outside sync, exercised as the case page uses them.
  const { dropStaleBlankPersonFields } = await import("../../src/lib/person-autosave");
  const { flatten, takeExternal, decodeFlat } = await import("../../src/lib/field-merge");
  const saved = savedPerson();
  const openedBlank = flatten({ dob: "", phone: "-", address: "", sex: undefined, maritalStatus: undefined, email: "", fullName: "Sample, Riley" });
  const stale = dropStaleBlankPersonFields(
    { dob: "", phone: "-", address: "", lastUpdate: "2026-12-21" },
    saved as unknown as Record<string, unknown>,
    openedBlank,
    decodeFlat,
  );
  assert.equal("dob" in stale, false, "a blank the page opened with is not saved over the folder DOB");
  assert.equal("address" in stale, false, "a blank the page opened with is not saved over the folder address");
  const openedSaved = flatten({ dob: saved.dob, phone: saved.phone, address: saved.address, sex: saved.sex, maritalStatus: saved.maritalStatus, email: saved.email, fullName: saved.fullName });
  const intentionalClear = dropStaleBlankPersonFields(
    { address: "" },
    saved as unknown as Record<string, unknown>,
    openedSaved,
    decodeFlat,
  );
  assert.equal(intentionalClear.address, "", "clearing a field the page showed still saves the blank");
  const incoming = flatten({ dob: saved.dob, phone: saved.phone, address: saved.address, sex: saved.sex, maritalStatus: saved.maritalStatus, email: saved.email, fullName: saved.fullName });
  const taken = takeExternal(openedBlank, openedBlank, incoming);
  assert.ok(taken.take.includes("dob"), "an untouched blank DOB takes the saved folder value");
  assert.ok(taken.take.includes("address"), "an untouched blank address takes the saved folder value");
  const userEdited = flatten({ dob: "", phone: saved.phone, address: saved.address, sex: saved.sex, maritalStatus: saved.maritalStatus, email: saved.email, fullName: saved.fullName });
  const keptEdit = takeExternal(openedSaved, userEdited, incoming);
  assert.equal(keptEdit.take.includes("dob"), false, "a DOB the user cleared stays cleared");

  // 8) Two saves queued behind a slow cloud write must not put the old value back on screen.
  writeFolder({ ...savedPerson(), sex: "", maritalStatus: "" });
  mock.replacePatientsFromCloud([tableRow() as never]);
  runtime.installFolderPersonOverlay();
  const releaseCloud = storeMod.holdFolderCloudWritesForTest();
  const { markPersonSavePending, clearPersonSavePending, personSavePending } = await import("../../src/lib/patient-folder-guard");
  let screenSex = "Female";
  let screenMarital = "Married";
  const syncScreen = () => {
    const incomingPerson = runtime.readSavedPersonForCase(CASE_ID);
    if (!incomingPerson) return;
    const base = flatten({ sex: screenSex, maritalStatus: screenMarital });
    const current = flatten({ sex: screenSex, maritalStatus: screenMarital });
    const incomingFlat = flatten({ sex: incomingPerson.sex || undefined, maritalStatus: incomingPerson.maritalStatus || undefined });
    const { take } = takeExternal(base, current, incomingFlat);
    for (const key of take) {
      if (personSavePending(CASE_ID, key)) continue;
      const value = decodeFlat(incomingFlat[key]);
      if (key === "sex") screenSex = typeof value === "string" ? value : "";
      if (key === "maritalStatus") screenMarital = typeof value === "string" ? value : "";
    }
  };
  const stopSync = storeMod.subscribeFolderCloud(syncScreen);
  markPersonSavePending(CASE_ID, ["sex"]);
  mock.updatePatientRecordById(CASE_ID, { sex: "Female" });
  markPersonSavePending(CASE_ID, ["maritalStatus"]);
  mock.updatePatientRecordById(CASE_ID, { maritalStatus: "Married" });
  for (let i = 0; i < 40; i += 1) {
    const current = runtime.readSavedPersonForCase(CASE_ID);
    if (current?.sex === "Female" && current.maritalStatus === "Married") break;
    await Promise.resolve();
  }
  syncScreen();
  assert.equal(screenSex, "Female", "queued sex save stays on screen while the cloud write is held");
  assert.equal(screenMarital, "Married", "queued marital-status save stays on screen while the cloud write is held");
  assert.equal(runtime.readSavedPersonForCase(CASE_ID)?.sex, "Female");
  assert.equal(runtime.readSavedPersonForCase(CASE_ID)?.maritalStatus, "Married");
  releaseCloud();
  await mock.waitForLastPersonSave();
  stopSync();
  clearPersonSavePending(CASE_ID, ["sex", "maritalStatus"]);
  person = readPerson();
  assert.equal(person.sex, "Female");
  assert.equal(person.maritalStatus, "Married");

  // 9) A full localStorage must not drop the person save. The in-memory copy
  // still holds it, and that is what the cloud write reads.
  writeFolder();
  storeMod.resetFolderCloudMemoryForTest();
  mock.replacePatientsFromCloud([tableRow() as never]);
  runtime.installFolderPersonOverlay();
  const previousSetItem = localStorage.setItem;
  localStorage.setItem = () => {
    throw new Error("QuotaExceededError");
  };
  mock.updatePatientRecordById(CASE_ID, { sex: "Male", maritalStatus: "Single", alerts: [] });
  await mock.waitForLastPersonSave();
  localStorage.setItem = previousSetItem;
  const memoryPerson = storeMod.loadFolderCloud().people[FOLDER_ID];
  assert.equal(memoryPerson?.sex, "Male", "failed localStorage write still keeps the new sex in memory");
  assert.equal(memoryPerson?.maritalStatus, "Single", "failed localStorage write still keeps marital status in memory");
  assert.deepEqual(memoryPerson?.alerts, [], "failed localStorage write still keeps a cleared alert list in memory");
  assert.equal(memoryPerson?.dob, "1984-06-18", "failed localStorage write keeps the other saved fields");
  storeMod.resetFolderCloudMemoryForTest();

  // 9b) A missing folder key is empty. Old memory must not survive sign-out or a workspace switch.
  writeFolder();
  assert.equal(storeMod.loadFolderCloud().people[FOLDER_ID]?.dob, "1984-06-18");
  const held = storeMod.loadFolderCloud();
  held.people[FOLDER_ID].dob = "mutated";
  assert.equal(storeMod.loadFolderCloud().people[FOLDER_ID]?.dob, "1984-06-18", "load returns a copy, not the cached object");
  store.delete("casemate.patient-folders.v1");
  assert.equal(storeMod.loadFolderCloud().people[FOLDER_ID], undefined, "a missing folder key is empty");
  localStorage.setItem = () => {
    throw new Error("QuotaExceededError");
  };
  writeFolder();
  storeMod.resetFolderCloudMemoryForTest();
  storeMod.loadFolderCloud();
  // Force a dirty memory copy for workspace A, then switch workspace and clear the key.
  store.set("casemate.active-workspace-id.v1", "office-a");
  localStorage.setItem = previousSetItem;
  localStorage.setItem = () => {
    throw new Error("QuotaExceededError");
  };
  mock.updatePatientRecordById(CASE_ID, { phone: "(555) 010-0199" });
  await mock.waitForLastPersonSave();
  assert.equal(storeMod.loadFolderCloud().people[FOLDER_ID]?.phone, "(555) 010-0199");
  store.set("casemate.active-workspace-id.v1", "office-b");
  store.delete("casemate.patient-folders.v1");
  assert.equal(storeMod.loadFolderCloud().people[FOLDER_ID], undefined, "workspace switch does not reuse the other office's folder memory");
  localStorage.setItem = previousSetItem;
  storeMod.dropFolderCloudMemory();
  store.delete("casemate.active-workspace-id.v1");
  storeMod.resetFolderCloudMemoryForTest();

  // 10) Case-page clears send explicit empty values. Undefined still means unchanged.
  const casePage = readFileSync("src/components/patient-case-file.tsx", "utf8");
  assert.match(casePage, /sex: patientSex \|\| undefined/);
  assert.match(casePage, /maritalStatus: maritalStatus \|\| undefined/);
  assert.match(casePage, /alerts: patientAlerts\.length > 0 \? patientAlerts : undefined/);
  assert.match(casePage, /\(patch as Record<string, unknown>\)\.sex = ""/);
  assert.match(casePage, /\(patch as Record<string, unknown>\)\.alerts = \[\]/);
  writeFolder();
  mock.replacePatientsFromCloud([tableRow() as never]);
  runtime.installFolderPersonOverlay();
  mock.updatePatientRecordById(CASE_ID, { sex: "", maritalStatus: "", alerts: [] });
  await mock.waitForLastPersonSave();
  person = readPerson();
  assert.equal(person.sex, "", "case page clear saves a blank sex");
  assert.equal(person.maritalStatus, "", "case page clear saves a blank marital status");
  assert.deepEqual(person.alerts, [], "removing the last alert saves an empty list");
  assert.equal(person.dob, "1984-06-18", "clearing sex keeps DOB");

  console.error = origError;

  const runtimeSrc = readFileSync("src/lib/patient-folder-runtime.ts", "utf8");
  assert.doesNotMatch(runtimeSrc, /nameKey/, "folder overlay never matches cases by name alone");

  console.log("person-folder-wipe tests passed");
}

main().catch((err) => {
  console.error = origError;
  console.error(err);
  process.exit(1);
});
