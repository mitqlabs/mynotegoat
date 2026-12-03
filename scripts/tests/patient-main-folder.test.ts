/**
 * Person-level Main folder: lazy create, stable person key, move only
 * changes folderId, uploads default to Main in All, and existing files stay put.
 * Run: npx tsx scripts/tests/patient-main-folder.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { moveFile, type FileManagerState, type FileRecord } from "../../src/lib/file-manager";
import { withPersonNamePrefix } from "../../src/lib/file-naming";
import { personFolderName, personNameFromFolderName, defaultUploadDest, destIdForFile, ensureMainFolder, findMainFolder, isMainFolder, mainFolderIdForKey, personFileKey } from "../../src/lib/patient-main-folder";
import { fileShowChoices } from "../../src/lib/patient-folders";

function empty(): FileManagerState {
  return { folders: [], files: [] };
}

const person = { fullName: "Gevorgyan, Aram", dob: "1988-04-12" };
const key = personFileKey(person.fullName, person.dob);

assert.equal(key, personFileKey("Gevorgyan,  Aram", "04/12/1988"));
assert.equal(mainFolderIdForKey(key).startsWith("SYSTEM-MAIN-"), true);
assert.notEqual(mainFolderIdForKey(key), "SYSTEM-MAIN-cm-patient-191");

const first = ensureMainFolder(empty(), person, ["PT-new", "cm-patient-191"]);
assert.equal(first.state.folders.length, 1);
assert.equal(first.state.files.length, 0);
assert.equal(isMainFolder(first.state.folders[0]!), true);
assert.equal(first.state.folders[0]!.personKey, key);
assert.equal(first.state.folders[0]!.id, mainFolderIdForKey(key));
assert.equal(first.state.folders[0]!.name, "041288GEAR Gevorgyan, Aram");
assert.equal(personFolderName("Gevorgyan, Aram", ""), "000000GEAR Gevorgyan, Aram");
assert.equal(personNameFromFolderName("041288GEAR Gevorgyan, Aram"), "Gevorgyan, Aram");
assert.equal(personNameFromFolderName("Main — Gevorgyan, Aram"), "Gevorgyan, Aram");

const again = ensureMainFolder(first.state, person, ["some-other-case"]);
assert.equal(again.folderId, first.folderId);
assert.equal(again.state.folders.length, 1);
assert.equal(findMainFolder(again.state, key)?.id, first.folderId);

// A regroup that would have changed "lowest case id" still finds the same folder.
const regrouped = findMainFolder(first.state, personFileKey("Gevorgyan, Aram", "1988-04-12"));
assert.equal(regrouped?.id, first.folderId);

const caseFolder = {
  id: "SYSTEM-PATIENT-PT-1",
  name: "113026GEAR Gevorgyan, Aram",
  parentId: "SYSTEM-YEAR-2026",
  isSystemFolder: true,
  patientId: "PT-1",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};
const existingFile: FileRecord = {
  id: "FILE-1",
  folderId: caseFolder.id,
  name: "113026GEAR Gevorgyan, Aram - DL.pdf",
  storagePath: "user/SYSTEM-PATIENT-PT-1/ts-DL.pdf",
  mimeType: "application/pdf",
  sizeBytes: 638165,
  createdAt: "2026-12-02T20:08:19.325Z",
  updatedAt: "2026-12-02T20:08:19.325Z",
};
const withCase: FileManagerState = { folders: [caseFolder], files: [existingFile] };
const afterMain = ensureMainFolder(withCase, person, ["PT-1"]);
assert.equal(afterMain.state.files.length, 1);
assert.equal(afterMain.state.files[0]!.folderId, caseFolder.id);
assert.equal(afterMain.state.files[0]!.storagePath, existingFile.storagePath);

const moved = moveFile(afterMain.state, existingFile.id, afterMain.folderId);
assert.equal(moved.ok, true);
if (moved.ok) {
  assert.equal(moved.state.files[0]!.folderId, afterMain.folderId);
  assert.equal(moved.state.files[0]!.storagePath, existingFile.storagePath);
  assert.equal(moved.state.files[0]!.name, existingFile.name);
}

assert.equal(defaultUploadDest("all"), "main");
assert.equal(defaultUploadDest("main"), "main");
assert.equal(defaultUploadDest("PT-1"), "PT-1");

const shows = fileShowChoices([
  { id: "old", label: "060124GEAR", kind: "pi" },
  { id: "new", label: "113026GEAR", kind: "pi" },
]);
assert.deepEqual(shows.map((item) => item.id), ["all", "main", "old", "new"]);

assert.equal(destIdForFile(afterMain.state, existingFile, ["PT-1"]), "PT-1");
if (moved.ok) {
  assert.equal(destIdForFile(moved.state, moved.state.files[0]!, ["PT-1"]), "main");
}

assert.equal(withPersonNamePrefix("DL.pdf", "Gevorgyan, Aram"), "Gevorgyan, Aram - DL.pdf");
assert.equal(withPersonNamePrefix("Gevorgyan, Aram - DL.pdf", "Gevorgyan, Aram"), "Gevorgyan, Aram - DL.pdf");

const folderSrc = readFileSync(new URL("../../src/components/patient-folder-files.tsx", import.meta.url), "utf8");
const caseSrc = readFileSync(new URL("../../src/components/patient-case-file.tsx", import.meta.url), "utf8");
const buttons = readFileSync(new URL("../../src/components/patient-file-action-buttons.tsx", import.meta.url), "utf8");
assert.ok(folderSrc.includes('data-testid="patient-files-upload-to"'));
assert.ok(caseSrc.includes('data-testid="case-files-upload-to"'));
assert.ok(buttons.includes('title="Move to"'));
assert.equal(folderSrc.includes("Drop files to upload into the latest record."), false);
assert.ok(folderSrc.includes("MAIN_DEST_ID"));
assert.ok(caseSrc.includes("MAIN_DEST_ID"));
assert.equal(caseSrc.includes("rootFiles: main"), false, "case page must not list Main files in the case table");
assert.ok(folderSrc.includes('label: "Main"'));

console.log("patient-main-folder ok");
