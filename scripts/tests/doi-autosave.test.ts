/**
 * Date of Injury on the case page must autosave like the person boxes.
 * It is a case-row field, so the person-only autosave never watched it:
 * typing a date and leaving dropped it unless Save was pressed.
 * Half-typed dates must not save, fast typing must keep the finished date,
 * and a DOI write must not wipe other saved person fields.
 * Mock data only.
 * Run: npx tsx scripts/tests/doi-autosave.test.ts
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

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

const CASE_ID = "PT-TEST-DOI-1";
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
    attorney: "Sample Law",
    caseStatus: "Active",
    dateOfLoss: "",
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
  const auto = await import("../../src/lib/person-autosave");
  const { flatten, editedPatch } = await import("../../src/lib/field-merge");
  const { toIsoDateFromUsDate } = await import("../../src/lib/referral-document");

  // 1) Fast typing: only a finished MM/DD/YYYY date is ready to save.
  const typed = ["1", "12", "12/3", "12/30", "12/30/2", "12/30/20", "12/30/202", "12/30/2026"];
  for (const value of typed.slice(0, -1)) {
    assert.equal(auto.dateAutosaveReady(value), false, `half-typed DOI ${value} must not autosave`);
  }
  assert.equal(auto.dateAutosaveReady("12/30/2026"), true, "finished DOI autosaves");
  assert.equal(auto.dateAutosaveReady(""), false, "a cleared DOI does not autosave");
  assert.equal(auto.dateAutosaveReady("13/02/2026"), false);
  assert.equal(auto.dateAutosaveReady("02/31/2026"), false, "an impossible date does not autosave");
  assert.equal(auto.dateOfLossForExplicitSave("12/30/2026"), "2026-12-30");
  assert.equal(auto.dateOfLossForExplicitSave(""), "", "Save or Close may persist a cleared DOI");
  assert.equal(auto.dateOfLossForExplicitSave("12/30"), null, "Save or Close must not write a partial DOI");
  assert.equal(toIsoDateFromUsDate("12/30/2026"), "2026-12-30");
  assert.equal(toIsoDateFromUsDate("12/30"), "", "half-typed DOI does not convert");

  // 2) A DOI-only patch never carries person fields.
  const picked = auto.pickDateOfLossPatch({
    dateOfLoss: "2026-12-30",
    dob: "1984-06-18",
    address: "40 Example Ave., Testville, CA 90000",
    attorney: "Sample Law",
    lastUpdate: "2026-12-30",
  });
  assert.deepEqual(picked, { dateOfLoss: "2026-12-30", lastUpdate: "2026-12-30" });
  assert.equal(auto.pickDateOfLossPatch({ attorney: "Sample Law", lastUpdate: "2026-12-30" }), null);
  assert.equal(auto.pickPersonPatch({ dateOfLoss: "2026-12-30", lastUpdate: "2026-12-30" }), null);

  // 3) Field-level merge: changing DOI writes DOI, not the other boxes.
  const loaded = {
    dateOfLoss: "",
    attorney: "Sample Law",
    dob: "1984-06-18",
    address: "40 Example Ave., Testville, CA 90000",
    phone: "(555) 010-0142",
    matrix: { lien: "Pending" },
  };
  const base = flatten(loaded);
  const afterDoi = editedPatch({ ...loaded, dateOfLoss: "2026-12-30", lastUpdate: "2026-12-30" }, base, { always: ["lastUpdate"] });
  assert.deepEqual(afterDoi, { dateOfLoss: "2026-12-30", lastUpdate: "2026-12-30" });
  assert.equal("dob" in (afterDoi ?? {}), false, "DOI save does not rewrite DOB");
  assert.equal("address" in (afterDoi ?? {}), false, "DOI save does not rewrite address");

  // 4) Folder person fields survive a Date of Injury save, including a second rapid DOI edit.
  console.error = () => {};
  const mock = await import("../../src/lib/mock-data");
  const runtime = await import("../../src/lib/patient-folder-runtime");
  writeFolder();
  mock.replacePatientsFromCloud([tableRow() as never]);
  runtime.installFolderPersonOverlay();
  mock.updatePatientRecordById(CASE_ID, { dateOfLoss: "2026-12-30", lastUpdate: "2026-12-30" });
  mock.updatePatientRecordById(CASE_ID, { dateOfLoss: "2026-12-28", lastUpdate: "2026-12-30" });
  await mock.waitForLastPersonSave();
  console.error = origError;
  const shown = mock.getPatientById(CASE_ID)!;
  assert.equal(shown.dateOfLoss, "2026-12-28", "fast DOI edits keep the last finished date");
  assert.equal(shown.attorney, "Sample Law", "DOI save leaves attorney alone");
  const person = readPerson();
  assert.equal(person.dob, "1984-06-18", "DOI save does not wipe folder DOB");
  assert.equal(person.sex, "Female", "DOI save does not wipe folder sex");
  assert.equal(person.maritalStatus, "Married", "DOI save does not wipe folder marital status");
  assert.equal(person.address, "40 Example Ave., Testville, CA 90000", "DOI save does not wipe folder address");
  assert.equal(person.phone, "(555) 010-0142", "DOI save does not wipe folder phone");
  assert.equal(person.email, "riley.sample@example.test", "DOI save does not wipe folder email");
  assert.deepEqual(person.alerts, ["NEEDS INTERPRETER"], "DOI save does not wipe folder alerts");

  // 5) DOI then a person field, typed quickly, both persist.
  console.error = () => {};
  mock.updatePatientRecordById(CASE_ID, { dateOfLoss: "2026-11-02", lastUpdate: "2026-12-30" });
  mock.updatePatientRecordById(CASE_ID, { phone: "(555) 010-0199", lastUpdate: "2026-12-30" } as never);
  await mock.waitForLastPersonSave();
  console.error = origError;
  const afterBoth = mock.getPatientById(CASE_ID)!;
  assert.equal(afterBoth.dateOfLoss, "2026-11-02", "DOI stays after a later person-field save");
  mock.updatePatientRecordById(CASE_ID, { dateOfLoss: "", lastUpdate: "2026-12-30" });
  assert.equal(mock.getPatientById(CASE_ID)!.dateOfLoss, "", "an explicit clear can persist a blank Date of Injury");
  assert.equal(readPerson().dob, "1984-06-18", "clearing Date of Injury does not wipe folder DOB");
  assert.equal(readPerson().address, "40 Example Ave., Testville, CA 90000", "clearing Date of Injury does not wipe folder address");
  assert.equal(readPerson().phone, "(555) 010-0199", "phone save after DOI keeps the new phone");
  assert.equal(readPerson().dob, "1984-06-18", "phone save after DOI still keeps folder DOB");
  assert.equal(readPerson().address, "40 Example Ave., Testville, CA 90000", "phone save after DOI still keeps folder address");

  // 6) Case page wiring: DOI autosave, Save stays, Close flushes then leaves.
  const page = readFileSync("src/components/patient-case-file.tsx", "utf8");
  assert.match(page, /doiOnly: true/, "Date of Injury autosaves on its own");
  assert.match(page, /dateAutosaveReady\(dateOfLoss\)/, "half-typed Date of Injury never autosaves");
  assert.match(page, /\[dateOfLoss, patient\.id\]/, "autosave watches Date of Injury for this case");
  assert.match(page, /flushDoiAutosaveRef/, "leaving the page flushes a pending DOI");
  assert.match(page, /cancelPendingAutosaves\(\)/, "Save and Close cancel pending timers before the full save");
  assert.match(page, /dateOfLossForExplicitSave\(dateOfLoss\) === null/, "Save and Close refuse a partial Date of Injury");
  assert.match(page, /Date of Injury needs a full MM\/DD\/YYYY date/, "a partial Date of Injury is shown as invalid");
  assert.match(page, /opts\.silent && "dateOfLoss"/, "silent saves do not clear Date of Injury");
  assert.match(page, /dateOfLoss: dateOfLossForExplicitSave\(dateOfLoss\) \?\? patient\.dateOfLoss/, "a partial Date of Injury is not written as a blank");
  assert.doesNotMatch(page, /dateOfLoss: toIsoDateFromUsDate\(dateOfLoss\) \|\| patient\.dateOfLoss/, "save does not treat a cleared Date of Injury as the old date");
  assert.match(page, /SaveCloseButtons/, "case page uses the shared Save and Close controls");
  assert.doesNotMatch(page, /Save & Close/, "combined Save & Close is gone from the case page");
  assert.match(page, /const savePatientFile/, "Save stays on the page");
  assert.match(page, /const closePatientFile/, "Close leaves after saving");
  assert.match(page, /panel-card flex flex-wrap items-center justify-between gap-2 p-4/, "Save and Close sit at the action bar's right edge");
  assert.doesNotMatch(page, /pr-\[4\.75rem\]/, "the action bar uses normal panel padding");
  assert.match(page, /space-y-5 pb-20/, "the case page leaves room below the bar so the goat does not cover the icons");

  const pageClient = readFileSync("src/components/patient-file-page-client.tsx", "utf8");
  assert.match(pageClient, /<PatientCaseFile key=\{patient\.id\} patient=\{patient\} \/>/, "opening another case remounts the file so a pending DOI cannot save onto it");
  assert.equal(existsSync("src/app/dev/case-file-preview/page.tsx"), false, "preview route is not shipped");
  assert.equal(existsSync("src/app/dev/case-file-preview/layout.tsx"), false, "preview theme lock is not shipped");

  const buttons = readFileSync("src/components/save-close-buttons.tsx", "utf8");
  assert.match(buttons, /aria-label="Save"/);
  assert.match(buttons, /title="Save"/);
  assert.match(buttons, /aria-label="Close"/);
  assert.match(buttons, /title="Close"/);
  assert.match(buttons, /FloppyIcon/);
  assert.match(buttons, /DoorIcon/);
  assert.doesNotMatch(buttons, />\s*Close\s*</);

  const views = readFileSync("src/components/patient-folder-views.tsx", "utf8");
  assert.match(views, /SaveCloseButtons/, "Patient Page uses the same Save and Close controls");
  assert.match(views, /patient-add-case[\s\S]*SaveCloseButtons/, "Patient Page keeps Save and Close at the right edge");
  assert.match(views, /closeAfterSave/, "Patient Page Close saves before leaving");
  assert.doesNotMatch(views, /Save & Close/);

  console.log("doi-autosave tests passed");
}

main().catch((err) => {
  console.error = origError;
  console.error(err);
  process.exit(1);
});
