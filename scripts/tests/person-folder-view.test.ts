/**
 * My Files: every patient gets one person folder ("<MMDDYY><LA><FI> Last, First")
 * that is also the Main folder and holds each case folder. Display only.
 * Run: npx tsx scripts/tests/person-folder-view.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PATIENT_FOLDERS_ROOT_ID, getFoldersInParent, type FileFolder, type FileManagerState } from "../../src/lib/file-manager";
import { groupPersonFoldersForDisplay, isPersonFolderId, personFolderIndex } from "../../src/lib/person-folder-view";
import { ensureMainFolder, mainFolderIdForKey, personFileKey, personFolderName } from "../../src/lib/patient-main-folder";

const t = "2026-01-01T00:00:00.000Z";
const sys = (id: string, name: string, parentId: string | null, patientId?: string): FileFolder => ({
  id, name, parentId, isSystemFolder: true, patientId, createdAt: t, updatedAt: t,
});
const patients = [
  { id: "p1", fullName: "Gevorgyan, Aram", dob: "1989-09-04" },
  { id: "p2", fullName: "Gevorgyan, Aram", dob: "09/04/1989" },
  { id: "p3", fullName: "Gevorgyan, Aram", dob: "1989-09-04" },
  { id: "p4", fullName: "Solo, Sam", dob: "1990-01-01" },
  { id: "p5", fullName: "Nodob, Pat", dob: "" },
  { id: "p6", fullName: "Gone, Gil", dob: "1970-01-01", deleted: true },
  { id: "p7", fullName: "Smith, John", dob: "1980-02-02" },
  { id: "p8", fullName: "Smyth, Joel", dob: "1980-02-02" },
  { id: "p9", fullName: "Cash, Cathy", dob: "1975-05-05" },
];
const base: FileManagerState = {
  folders: [
    sys(PATIENT_FOLDERS_ROOT_ID, "Patient Folders", null),
    sys("SYSTEM-YEAR-2024", "2024", PATIENT_FOLDERS_ROOT_ID),
    sys("SYSTEM-STATUS-2024-DROPPED", "Dropped", "SYSTEM-YEAR-2024"),
    sys("SYSTEM-YEAR-2026", "2026", PATIENT_FOLDERS_ROOT_ID),
    sys("SYSTEM-PATIENT-p1", "060124GEAR Gevorgyan, Aram", "SYSTEM-STATUS-2024-DROPPED", "p1"),
    sys("SYSTEM-PATIENT-p2", "122323GEAR Gevorgyan, Aram", "SYSTEM-YEAR-2026", "p2"),
    sys("SYSTEM-PATIENT-p3", "113026GEAR Gevorgyan, Aram", "SYSTEM-YEAR-2026", "p3"),
    sys("SYSTEM-PATIENT-p4", "010190SOSA Solo, Sam", "SYSTEM-YEAR-2026", "p4"),
  ],
  files: [{
    id: "F1", folderId: "SYSTEM-PATIENT-p3", name: "DL.pdf", storagePath: "u/SYSTEM-PATIENT-p3/1-DL.pdf",
    mimeType: "application/pdf", sizeBytes: 1, createdAt: t, updatedAt: t,
  }],
};
const before = JSON.stringify(base);

// Names: birthday + 2 letters of last + 2 of first, then Last, First.
assert.equal(personFolderName("Gevorgyan, Aram", "1989-09-04"), "090489GEAR Gevorgyan, Aram");
assert.equal(personFolderName("Gevorgyan, Aram", "09/04/1989"), "090489GEAR Gevorgyan, Aram");
assert.equal(personFolderName("Nodob, Pat", ""), "000000NOPA Nodob, Pat");
assert.equal(personFolderName("Ng, Al", "2001-12-31"), "123101NGAL Ng, Al");

const people = personFolderIndex(patients);
assert.equal(people.size, 6, "one folder per person: Aram, Solo, Nodob, Smith, Smyth, Cash (deleted skipped)");
const aram = people.get(mainFolderIdForKey(personFileKey("Gevorgyan, Aram", "1989-09-04")))!;
assert.equal(aram.caseIds.length, 3);
assert.equal(aram.name, "090489GEAR Gevorgyan, Aram");

// Two different people can share the code, never the folder: names carry the full name.
const names = [...people.values()].map((p) => p.name);
assert.equal(new Set(names).size, names.length);
assert.ok(names.includes("020280SMJO Smith, John") && names.includes("020280SMJO Smyth, Joel"));

// Same displayed name for two different keys gets a suffix.
const dup = personFolderIndex([
  { id: "a", fullName: "Lee, Kim", dob: "1990-01-01" },
  { id: "b", fullName: "Lee,  Kim", dob: "1990-01-01 " },
  { id: "c", fullName: "Lee, Kim.", dob: "1990-01-01" },
]);
assert.equal(new Set([...dup.values()].map((p) => p.name)).size, dup.size);

const view = groupPersonFoldersForDisplay(base, patients);
assert.equal(JSON.stringify(base), before, "stored state is never changed");
const personFolders = getFoldersInParent(view, PATIENT_FOLDERS_ROOT_ID);
assert.ok(personFolders.every((f) => isPersonFolderId(f.id)), "only person folders at the top; emptied year/status folders are hidden");
const arams = personFolders.find((f) => f.name === "090489GEAR Gevorgyan, Aram")!;
assert.deepEqual(
  getFoldersInParent(view, arams.id).map((f) => f.name).sort(),
  ["060124GEAR Gevorgyan, Aram", "113026GEAR Gevorgyan, Aram", "122323GEAR Gevorgyan, Aram"],
);
assert.equal(view.folders.find((f) => f.id === "SYSTEM-PATIENT-p4")!.parentId, mainFolderIdForKey(personFileKey("Solo, Sam", "1990-01-01")), "single-case people get a person folder too");
assert.deepEqual(view.files, base.files);

// Real Main folder is the same folder: files can sit directly in it.
const withMain = ensureMainFolder(base, { fullName: "Gevorgyan, Aram", dob: "1989-09-04" }, ["p3"]);
assert.equal(withMain.folderId, arams.id, "person folder id == Main folder id");
const viewMain = groupPersonFoldersForDisplay(
  { ...withMain.state, files: [...withMain.state.files, { ...base.files[0]!, id: "F2", folderId: withMain.folderId }] },
  patients,
);
assert.equal(viewMain.folders.filter((f) => f.id === arams.id).length, 1, "no duplicate person folder");
assert.equal(viewMain.folders.find((f) => f.id === arams.id)!.name, "090489GEAR Gevorgyan, Aram");

// Status change (stored parent moves): the case folder stays inside the person folder.
const moved: FileManagerState = {
  ...base,
  folders: base.folders.map((f) => (f.id === "SYSTEM-PATIENT-p3" ? { ...f, parentId: "SYSTEM-STATUS-2024-DROPPED" } : f)),
};
assert.equal(groupPersonFoldersForDisplay(moved, patients).folders.find((f) => f.id === "SYSTEM-PATIENT-p3")!.parentId, arams.id);

// A year/status folder that still has a file or a non-patient folder stays visible.
const kept = groupPersonFoldersForDisplay(
  { ...base, folders: [...base.folders, sys("USER-1", "Extra", "SYSTEM-YEAR-2024")] },
  patients,
);
assert.ok(kept.folders.some((f) => f.id === "SYSTEM-YEAR-2024"));

assert.equal(groupPersonFoldersForDisplay(base, []), base);

const page = readFileSync(new URL("../../src/app/(portal)/my-files/page.tsx", import.meta.url), "utf8");
assert.ok(page.includes("groupPersonFoldersForDisplay(storedState, patients)"));
assert.ok(page.includes("ensurePersonFolder("), "person folder is created on first upload only");
assert.ok(page.includes("storedState.folders.filter"));
const sync = readFileSync(new URL("../../src/lib/file-manager.ts", import.meta.url), "utf8");
assert.equal(sync.includes("person-folder-view"), false, "stored folder sync is unchanged");

console.log("person-folder-view ok");
