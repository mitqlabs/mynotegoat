/**
 * Patient-page uploads: one case goes straight in; two or more cases ask first.
 * Cancel uploads nothing. The file uses the same casemate.files.v1 row and
 * user-files path as an upload from that case's page.
 * Run: npx tsx scripts/tests/patient-page-upload.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { planPatientPageUpload, patientFilesDropHint } from "../../src/lib/patient-page-upload";

const ids = ["case-a", "case-b", "case-c"];
assert.deepEqual(planPatientPageUpload([], "all"), { action: "none" });
assert.deepEqual(planPatientPageUpload(["case-a"], "all"), { action: "direct", caseId: "case-a" });
assert.deepEqual(planPatientPageUpload(["case-a"], "case-a"), { action: "direct", caseId: "case-a" });
assert.deepEqual(planPatientPageUpload(ids, "all"), { action: "ask", preselect: "" });
assert.deepEqual(planPatientPageUpload(ids, "case-b"), { action: "ask", preselect: "case-b" });
assert.deepEqual(planPatientPageUpload(ids, "missing"), { action: "ask", preselect: "" });

assert.equal(patientFilesDropHint({ caseCount: 0 }), "This patient has no case to upload into.");
assert.equal(patientFilesDropHint({ caseCount: 1, onlyLabel: "#1042" }), "Drop files to upload into #1042.");
assert.equal(patientFilesDropHint({ caseCount: 3 }), "Drop files, then pick which case to upload into.");
assert.equal(patientFilesDropHint({ caseCount: 3, dragging: true }), "Drop files here to upload");
assert.equal(patientFilesDropHint({ caseCount: 1, onlyLabel: "Cash", dragging: false }).includes("latest"), false);

const picker = readFileSync("src/components/patient-case-picker.tsx", "utf8");
// The case picker now lives in the shared patient-case-picker.tsx (also used by Copy To).
const files = readFileSync("src/components/patient-case-picker.tsx", "utf8") + "\n" + readFileSync("src/components/patient-folder-files.tsx", "utf8");
assert.ok(files.includes("planPatientPageUpload") && files.includes("PatientCasePicker"));
assert.ok(files.includes("data-testid={`${testIdPrefix}-picker`}") && files.includes('testIdPrefix = "patient-upload-case"'));
assert.ok(files.includes("Upload to which case?"));
assert.ok(files.includes("CaseTypeBadge") && files.includes("row.date") && files.includes("row.firm"));
assert.ok(files.includes("uploadFileToStorage(folderId, file)") && files.includes("addFileRecord"));
assert.ok(files.includes('uploadFileToStorage(folderId, file)'), "same storage helper as the case page");
assert.ok(files.includes("ensureFolder(caseId)"), "uploads still go through that case's system folder");
assert.equal(files.includes("latest record"), false, "no longer promises the latest record");
assert.equal(files.includes("const uploadCaseId = filter === \"all\" ? latestCaseId"), false, "All no longer silently uploads to the latest case");
assert.ok(files.includes("panel-card") && files.includes("bg-[var(--bg-panel)]"));
assert.equal(/PatientCasePicker[\s\S]*bg-white/.test(picker), false, "picker is not a light box");
assert.equal(/PatientCasePicker[\s\S]*bg-blue-50/.test(picker), false, "picker is not a cream or blue panel");
assert.ok(files.includes("onCancel={cancelPending}"), "Cancel closes the picker without uploading");
assert.ok(files.includes("begin({ kind: \"files\", files })"), "a drop uses the same ask-or-direct path");
assert.ok(files.includes('begin({ kind: "scan" })'), "Scan asks first when there are several cases");
assert.ok(files.includes("void uploadFiles(next.files, caseId)") && files.includes("void uploadFiles(input.files, caseId)"));

const views = readFileSync("src/components/patient-folder-views.tsx", "utf8");
assert.ok(views.includes("date: row.dateOfInjury") && views.includes("firm: row.attorney"));

console.log("patient page upload ok");
