/**
 * Folder-page Patient Files uses the same rename, email, share, and delete
 * actions as the case-page Patient Files table.
 * Run: npx tsx scripts/tests/patient-folder-file-actions.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const folder = readFileSync(
  new URL("../../src/components/patient-folder-files.tsx", import.meta.url),
  "utf8",
);
const caseFile = readFileSync(
  new URL("../../src/components/patient-case-file.tsx", import.meta.url),
  "utf8",
);
const hook = readFileSync(
  new URL("../../src/hooks/use-patient-file-actions.ts", import.meta.url),
  "utf8",
);
const buttons = readFileSync(
  new URL("../../src/components/patient-file-action-buttons.tsx", import.meta.url),
  "utf8",
);

assert.ok(folder.includes("PatientFileActionButtons"), "folder box uses the shared action buttons");
assert.ok(caseFile.includes("PatientFileActionButtons"), "case-page table uses the shared action buttons");
assert.ok(folder.includes("usePatientFileActions"), "folder box uses the shared handlers");
assert.ok(caseFile.includes("usePatientFileActions"), "case-page table uses the shared handlers");

for (const title of ['title="Rename"', 'title="Download"', 'title="Email (download + open email)"', 'title="Share"', 'title="Delete"', 'title="Preview"']) {
  assert.ok(buttons.includes(title), `shared buttons include ${title}`);
}
assert.ok(buttons.includes("text-blue-600"), "view/rename/download/email stay blue");
assert.ok(buttons.includes("text-purple-600"), "share stays purple");
assert.ok(buttons.includes("text-red-500"), "delete stays red");

assert.ok(hook.includes("Permanently delete"), "delete keeps the existing confirmation");
assert.ok(hook.includes("appConfirm"), "delete still asks before removing the file");
assert.ok(hook.includes("mailto:"), "email opens a compose window");
assert.equal(hook.includes("gmail.googleapis"), false, "email does not send through Gmail on its own");
assert.equal(/sendEmail|sendMail\(/.test(hook), false, "email does not auto-send");
assert.ok(hook.includes("Never send on its own") || hook.includes("Compose only"), "email is documented as compose-only");
assert.ok(hook.includes("navigator.share"), "share uses the same share sheet");
assert.ok(hook.includes("renameFileRecord"), "rename writes through the existing file record helper");
assert.ok(hook.includes("saveFileManagerState"), "edits are saved the same way as the case page");
assert.ok(hook.includes("dualWriteKv") === false); // save goes through saveFileManagerState, not a new store

assert.equal(folder.includes("it does not move, rename, or delete them"), false, "folder box is no longer view/download only");

console.log("patient-folder-file-actions ok");
