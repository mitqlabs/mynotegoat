/**
 * Regression (12/17, Markosyan, Vahram): DOB, Sex, Marital Status and Address
 * typed on a brand-new patient never reached the database. Those boxes only
 * saved on Save & Close (case page, at the bottom) or the Patient Info Save
 * button (Patient Page); opening a case, going back or refreshing dropped
 * them silently, and the State / ZIP placeholders ("CA", "91206") looked like
 * real values. Mock data only.
 * Run: npx tsx scripts/tests/person-autosave.test.ts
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

async function main() {
  const auto = await import("../../src/lib/person-autosave");

  // 1) Half-typed DOB never auto-saves; blank and full dates do.
  assert.equal(auto.personAutosaveReady(""), true);
  assert.equal(auto.personAutosaveReady("01/02/1980"), true);
  assert.equal(auto.personAutosaveReady("01/0"), false);
  assert.equal(auto.personAutosaveReady("01/02/19"), false);
  assert.equal(auto.personAutosaveReady("13/02/1980"), false);

  // 2) Person-only patch keeps person boxes and drops case fields.
  const picked = auto.pickPersonPatch({ dob: "1980-01-02", address: "1 A St., Glendale, CA 91206", attorney: "X", matrix: { lien: "Sent" }, lastUpdate: "2026-12-17" });
  assert.deepEqual(picked, { dob: "1980-01-02", address: "1 A St., Glendale, CA 91206", lastUpdate: "2026-12-17" });
  assert.equal(auto.pickPersonPatch({ attorney: "X", lastUpdate: "2026-12-17" }), null);
  assert.equal(auto.personDraftKey({ a: 1, b: 2 }), auto.personDraftKey({ b: 2, a: 1 }));

  // 3) Brand-new patient (no folder record yet): a person save lands on the folder.
  console.error = () => {};
  const mock = await import("../../src/lib/mock-data");
  const runtime = await import("../../src/lib/patient-folder-runtime");
  mock.replacePatientsFromCloud([]);
  runtime.installFolderPersonOverlay();
  const created = mock.createPatientRecord({ firstName: "Test", lastName: "Newpatient", dateOfLoss: "2026-11-18", phone: "555-010-0000", attorney: "Self" } as never)!;
  runtime.installFolderPersonOverlay();
  mock.updatePatientRecordById(created.id, {
    dob: "1980-01-02",
    sex: "Male",
    maritalStatus: "Married",
    address: "1 Test St., Glendale, CA 91206",
    lastUpdate: "2026-12-17",
  } as never);
  const result = await mock.waitForLastPersonSave();
  console.error = origError;
  assert.equal(typeof result.cloudOk, "boolean", "the case page can wait on the folder person write");
  const folders = JSON.parse(store.get("casemate.patient-folders.v1") ?? "{}");
  const person = folders.people?.[`pf-${created.id}`];
  assert.ok(person, "new patient gets a folder person record");
  assert.equal(person.dob, "1980-01-02");
  assert.equal(person.sex, "Male");
  assert.equal(person.maritalStatus, "Married");
  assert.equal(person.address, "1 Test St., Glendale, CA 91206");
  const shown = mock.getPatientById(created.id)!;
  assert.equal(shown.address, "1 Test St., Glendale, CA 91206", "case shows the saved address");

  // 4) Case page wiring: person boxes auto-save, flush on leave, and Saved waits for the folder write.
  const page = readFileSync("src/components/patient-case-file.tsx", "utf8");
  assert.match(page, /personOnly: true/, "case page auto-saves person fields only");
  assert.match(page, /\[lastName, firstName, patientDob, patientPhone, patientSex, maritalStatus, patientEmail, patientAddress\]/, "auto-save watches every person box");
  assert.match(page, /addEventListener\("pagehide"/, "case page saves on refresh / tab close");
  assert.match(page, /waitForLastPersonSave\(\)/, "Saved only after the folder person write finished");
  assert.match(page, /personAutosaveReady\(patientDob\)/, "half-typed DOB never auto-saves");
  assert.match(page, /doiOnly: true/, "case page auto-saves Date of Injury on its own");
  assert.match(page, /dateAutosaveReady\(dateOfLoss\)/, "half-typed Date of Injury never auto-saves");
  assert.match(page, /\[dateOfLoss, patient\.id\]/, "auto-save watches Date of Injury");

  // 5) Patient Page wiring: auto-save and save before opening a case / going back / adding a case.
  const views = readFileSync("src/components/patient-folder-views.tsx", "utf8");
  assert.match(views, /leaveAfterSave\(\(\) => onOpenCase\(row\.id\)\)/, "opening a case saves Patient Info first");
  assert.match(views, /leaveAfterSave\(onBack\)/, "back saves Patient Info first");
  assert.match(views, /leaveAfterSave\(onAddCase\)/, "Add Case saves Patient Info first");
  assert.match(views, /PERSON_AUTOSAVE_DELAY_MS/, "Patient Info auto-saves");

  // 6) Placeholders must not look like a real State / ZIP.
  const addr = readFileSync("src/components/address-field-group.tsx", "utf8");
  assert.doesNotMatch(addr, /placeholder="CA"|placeholder="91206"/);
  assert.match(addr, /placeholder="State"/);
  assert.match(addr, /placeholder="ZIP"/);

  console.log("person-autosave tests passed");
}

main().catch((err) => {
  console.error = origError;
  console.error(err);
  process.exit(1);
});
