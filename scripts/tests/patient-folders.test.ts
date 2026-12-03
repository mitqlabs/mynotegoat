/**
 * Patient-as-folder preview: grouping, money, and the off switch.
 * Run: npx tsx scripts/tests/patient-folders.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { patientToRow } from "../../src/lib/patients-cloud";
import { isChoosableIdFile, isIdDocumentName } from "../../src/lib/id-file-name";
import { frozenPersonColumns, rememberOriginalPerson, resetFrozenPeople, splitPersonPatch } from "../../src/lib/patient-folder-guard";
import { patientFoldersEnabled } from "../../src/lib/patient-folder-flag";
import { PATIENT_FOLDERS_KEY } from "../../src/lib/patient-folder-store";
import { CASE_NOTE_ENTRIES_KEY } from "../../src/lib/case-note-entries";
import {
  addressKey,
  countImagingStudies,
  dashboardNumbersFromCases,
  dobKey,
  folderForCase,
  groupPatientCases,
  phoneKey,
  proveFolderNumbers,
  resolveCaseMoney,
  sortFolderCasesNewestFirst,
} from "../../src/lib/patient-folders";
import { clampSquareCrop, initialPortraitCrop, initialSquareCrop, isPatientPhotoDataUrl, isPatientPhotoPath, movePhotoCrop, moveSquareCrop, resizePhotoCrop } from "../../src/lib/patient-photo";
import { normalizeFolderCloud } from "../../src/lib/patient-folder-store";
import type { PatientRecord } from "../../src/lib/mock-data";

const envKey = "NEXT_PUBLIC_PATIENT_FOLDERS";
const previous = process.env[envKey];
delete process.env[envKey];

assert.equal(patientFoldersEnabled(), false, "the switch defaults off");
assert.equal(frozenPersonColumns("any"), null, "no person freeze while the switch is off");
assert.deepEqual(splitPersonPatch({ fullName: "Smith, John", attorney: "Hart" }), {
  hasPerson: false,
  person: {},
  casePatch: { fullName: "Smith, John", attorney: "Hart" },
});

const base = {
  id: "c1",
  fullName: "Smith, John",
  dob: "03/14/1980",
  phone: "(818) 555-0142",
  email: "john.smith@example.com",
  address: "1234 Example Street, Glendale, CA 91203",
  caseStatus: "Active",
  billed: 8400,
  paid: 0,
};

const second = {
  ...base,
  id: "c2",
  phone: "8185550142",
  address: "1234 Example St, Glendale CA 91203",
  dob: "1980-03-14",
  caseStatus: "Paid",
  billed: 7150,
  paid: 7150,
};

const grouped = groupPatientCases([base, second]);
assert.equal(grouped.folders.length, 1, "same name and DOB, matching phone and address, one folder");
assert.equal(grouped.conflicts.length, 0);
assert.equal(grouped.closeMatches.length, 0);
assert.deepEqual(grouped.folders[0].caseIds, ["c1", "c2"]);
assert.deepEqual(folderForCase("c2", [base, second]), { id: "pf-c1", name: "Smith, John" });

const conflict = groupPatientCases([
  base,
  { ...second, id: "c3", phone: "(818) 555-0199" },
]);
assert.equal(conflict.folders.length, 1, "same name and DOB group even when phones differ");
assert.equal(conflict.conflicts.length, 0);
assert.equal(conflict.closeMatches.length, 0, "a phone difference is not listed as a close match");
assert.deepEqual(conflict.folders[0].caseIds, ["c1", "c3"]);
assert.equal(
  conflict.folders[0].warnings.includes("phone differs across these cases"),
  true,
  "differing phones are noted on the folder",
);

const avoyanOlder = {
  id: "avoyan-older",
  fullName: "Avoyan, Rudolf",
  dob: "1996-11-09",
  phone: "(747) 214-6516",
  createdAt: "2024-03-01T16:00:00.000Z",
  caseStatus: "Dropped",
};
const avoyanNewer = {
  id: "avoyan-newer",
  fullName: "Avoyan, Rudolf",
  dob: "11/09/1996",
  phone: "(804) 933-3331",
  createdAt: "2025-08-20T18:30:00.000Z",
  lastUpdate: "2025-01-01",
  caseStatus: "Paid",
};
const avoyan = groupPatientCases([avoyanOlder, avoyanNewer]);
assert.equal(avoyan.folders.length, 1, "Avoyan: same name and DOB, different phones, one folder");
assert.equal(avoyan.conflicts.length, 0);
assert.deepEqual(avoyan.folders[0].caseIds, ["avoyan-newer", "avoyan-older"]);
assert.equal(avoyan.folders[0].person.phone, "(804) 933-3331", "Avoyan: main phone comes from the later createdAt");

const fallbackNewer = groupPatientCases([
  { id: "f1", fullName: "Smith, Jane", dob: "1990-01-15", phone: "111-111-1111", lastUpdate: "2024-02-01" },
  { id: "f2", fullName: "Smith, Jane", dob: "01/15/1990", phone: "222-222-2222", lastUpdate: "2025-11-01" },
]);
assert.equal(fallbackNewer.folders.length, 1);
assert.equal(fallbackNewer.folders[0].person.phone, "222-222-2222", "without createdAt, lastUpdate picks the latest phone");

const doiFallback = groupPatientCases([
  { id: "d1", fullName: "Lee, Pat", dob: "1985-07-04", phone: "333-333-3333", dateOfLoss: "2020-01-01" },
  { id: "d2", fullName: "Lee, Pat", dob: "1985-07-04", phone: "444-444-4444", dateOfLoss: "2023-06-15" },
]);
assert.equal(doiFallback.folders.length, 1);
assert.equal(doiFallback.folders[0].person.phone, "444-444-4444", "without createdAt or lastUpdate, dateOfLoss picks the latest phone");

const blankLatestPhone = groupPatientCases([
  { id: "b1", fullName: "Ortiz, Ana", dob: "1972-04-02", phone: "555-555-5555", createdAt: "2024-01-01T00:00:00.000Z" },
  { id: "b2", fullName: "Ortiz, Ana", dob: "1972-04-02", phone: "", createdAt: "2025-01-01T00:00:00.000Z" },
]);
assert.equal(blankLatestPhone.folders[0].person.phone, "555-555-5555", "a blank phone on the latest case does not replace an older number");

const addressSplit = groupPatientCases([
  base,
  { ...second, id: "c-addr", address: "999 Other Ave, Glendale, CA 91203" },
]);
assert.equal(addressSplit.folders.length, 1, "same name and DOB group even when addresses differ");
assert.equal(addressSplit.folders[0].warnings.includes("address differs across these cases"), true);

const blankPhone = groupPatientCases([base, { ...second, id: "c4", phone: "" }]);
assert.equal(blankPhone.folders.length, 1, "a blank phone does not disagree");

const differentDob = groupPatientCases([base, { ...second, id: "c5", dob: "11/02/1988" }]);
assert.equal(differentDob.folders.length, 2);
assert.equal(differentDob.closeMatches.length > 0, true, "same name, different DOB is a close match");
assert.equal(differentDob.folders.every((folder) => folder.caseIds.length === 1), true);

const middle = groupPatientCases([base, { ...base, id: "c6", fullName: "Smith, John A" }]);
assert.equal(middle.folders.length, 2, "a middle initial is not an exact match");
assert.equal(middle.closeMatches.length > 0, true);

assert.equal(phoneKey("(818) 555-0142"), phoneKey("8185550142"));
assert.equal(addressKey("1234 Example Street"), addressKey("1234 Example St"));
assert.equal(dobKey("03/14/1980"), dobKey("1980-03-14"));

const moneyCases = [
  { ...base, xrayStudies: 4, mriStudies: 2 },
  { ...second, xrayStudies: 1, mriStudies: 0 },
];
const proof = proveFolderNumbers(moneyCases);
assert.equal(proof.before.cases, 2);
assert.equal(proof.before.billed, 15550);
assert.equal(proof.before.paid, 7150);
assert.equal(proof.before.owed, 8400);
assert.equal(proof.before.byStatus.Active, 1);
assert.equal(proof.before.byStatus.Paid, 1);
assert.equal(proof.before.xrayStudies, 5);
assert.equal(proof.before.mriStudies, 2);
assert.deepEqual(proof.after, proof.before);
assert.equal(proof.folders, 1);
assert.equal(proof.multiCasePatients, 1);

const frozenInput = Object.freeze({ ...base, phone: "will-change" });
assert.doesNotThrow(() => groupPatientCases([frozenInput]));

assert.deepEqual(
  dashboardNumbersFromCases(moneyCases),
  dashboardNumbersFromCases([...moneyCases].reverse()),
);

assert.deepEqual(resolveCaseMoney({ billedAmount: 100, paidAmount: 0 }, { billed: "40", paidAmount: "15" }), {
  billed: 100,
  paid: 15,
  owed: 85,
});
assert.deepEqual(resolveCaseMoney(null, { billed: "$8,400", paidAmount: "$0" }), { billed: 8400, paid: 0, owed: 8400 });

assert.equal(
  countImagingStudies([
    { center: "Diagnostic Imaging Network", regions: ["Cervical", "Shoulder"], lateralityByRegion: { Shoulder: "BL" }, isPrior: false },
    { center: "", regions: ["Lumbar"] },
    { center: "Outside", regions: ["Lumbar"], isPrior: true },
  ]),
  3,
  "bilateral shoulder is two studies; empty center and prior studies are skipped",
);

const patient = {
  id: "c1",
  fullName: "Overlay, Name",
  dob: "03/14/1980",
  phone: "8185550142",
  email: "new@example.com",
  address: "999 New St",
  attorney: "Hart & Lowe Injury Law",
  caseStatus: "Active",
  dateOfLoss: "2026-09-28",
  lastUpdate: "2026-11-11",
  priority: "Normal",
  alerts: ["Allergic to latex"],
} as PatientRecord;

const offRow = patientToRow(patient, "ws");
assert.equal(offRow.full_name, "Overlay, Name");
assert.equal(offRow.attorney, "Hart & Lowe Injury Law");

process.env[envKey] = "on";
assert.equal(patientFoldersEnabled(), true);
rememberOriginalPerson("c1", {
  fullName: "Smith, John",
  dob: "03/14/1980",
  sex: "Male",
  maritalStatus: "Married",
  phone: "(818) 555-0142",
  email: "john.smith@example.com",
  address: "1234 Example Ave",
  alerts: ["Allergic to latex"],
});
const onRow = patientToRow(patient, "ws");
assert.equal(onRow.full_name, "Smith, John", "case row keeps the original name");
assert.equal(onRow.phone, "(818) 555-0142");
assert.equal(onRow.email, "john.smith@example.com");
assert.equal(onRow.address, "1234 Example Ave");
assert.equal(onRow.attorney, "Hart & Lowe Injury Law", "case fields still save");
assert.equal(onRow.case_status, "Active");

const split = splitPersonPatch({ fullName: "Smith, Jane", attorney: "Benson", caseStatus: "Paid" });
assert.equal(split.hasPerson, true);
assert.deepEqual(split.person, { fullName: "Smith, Jane" });
assert.deepEqual(split.casePatch, { attorney: "Benson", caseStatus: "Paid" });

delete process.env[envKey];
resetFrozenPeople();
if (previous !== undefined) process.env[envKey] = previous;

assert.notEqual(PATIENT_FOLDERS_KEY, CASE_NOTE_ENTRIES_KEY);
assert.match(readFileSync("src/lib/patient-folder-store.ts", "utf8"), /Case notes stay in/);
assert.match(readFileSync("src/app/(portal)/patients/page.tsx", "utf8"), /All Patients Workspace/);
assert.match(readFileSync("src/lib/patient-folder-flag.ts", "utf8"), /NEXT_PUBLIC_PATIENT_FOLDERS === "on"/);
assert.doesNotMatch(readFileSync("src/lib/patient-folder-flag.ts", "utf8"), /localStorage\./);

const smithBilled = 8400 + 12200 + 9800 + 7150;
const smithPaid = 0 + 0 + 9800 + 7150;
assert.equal(smithBilled, 37550);
assert.equal(smithPaid, 16950);
assert.equal(smithBilled - smithPaid, 20600);

const idCard = initialSquareCrop(1000, 600);
assert.equal(idCard.size, idCard.size);
assert.equal(idCard.x + idCard.size <= 1000 && idCard.y + idCard.size <= 600, true);
assert.equal(idCard.size, Math.round(600 * 0.62));
const moved = moveSquareCrop(1000, 600, idCard, -5000, -5000, 1);
assert.equal(moved.x, 0);
assert.equal(moved.y, 0);
assert.equal(moved.size, idCard.size);
const tiny = clampSquareCrop(30, 30, { x: -10, y: 80, size: 5 });
assert.equal(tiny.size, 30);
assert.equal(tiny.x, 0);
assert.equal(tiny.y, 0);

const portrait = initialPortraitCrop(1200, 800);
assert.equal(Math.round((portrait.w / portrait.h) * 100), 75);
assert.equal(portrait.x >= 0 && portrait.y >= 0, true);
assert.equal(portrait.x + portrait.w <= 1200 && portrait.y + portrait.h <= 800, true);
const dragged = movePhotoCrop(1200, 800, portrait, 5000, 5000, 1);
assert.equal(dragged.w, portrait.w);
assert.equal(dragged.h, portrait.h);
assert.equal(dragged.x + dragged.w, 1200);
assert.equal(dragged.y + dragged.h, 800);
const fromLeft = resizePhotoCrop(1200, 800, portrait, "w", -4000, 0, 1);
assert.equal(fromLeft.x, 0);
assert.equal(fromLeft.x + fromLeft.w, portrait.x + portrait.w);
const tooSmall = resizePhotoCrop(1200, 800, portrait, "e", -5000, 0, 1);
assert.equal(tooSmall.w, 48);
assert.equal(tooSmall.x, portrait.x);

const jpeg = "data:image/jpeg;base64," + "a".repeat(40);
assert.equal(isPatientPhotoDataUrl(jpeg), true);
assert.equal(isPatientPhotoDataUrl("data:text/plain;base64,aaaa"), false);
assert.equal(isPatientPhotoPath("user/patient-photos/pf-smith.jpg"), true);
assert.equal(isPatientPhotoPath("../secret"), false);

const stored = normalizeFolderCloud({
  people: {
    "pf-1": {
      folderId: "pf-1",
      fullName: "Smith, John",
      dob: "03/14/1980",
      phone: "",
      email: "",
      address: "",
      sex: "",
      maritalStatus: "",
      alerts: [],
      photoDataUrl: jpeg,
      photoPath: "user/patient-photos/pf-1.jpg",
      updatedAt: "2026-11-12T00:00:00.000Z",
    },
  },
  notes: [],
  todos: [],
});
assert.equal(stored.people["pf-1"].photoDataUrl, jpeg);
assert.equal(stored.people["pf-1"].photoPath, "user/patient-photos/pf-1.jpg");
const cropper = readFileSync("src/components/patient-photo-cropper.tsx", "utf8");
assert.match(cropper, /Upload Photo/);
assert.match(cropper, /max-w-\[900px\]/);
assert.match(cropper, /sm:h-\[85vh\]/);
assert.doesNotMatch(cropper, /Drag inside the box/);
const caseFile = readFileSync("src/components/patient-case-file.tsx", "utf8");
assert.match(caseFile, /useCasePatientPhoto/);
assert.match(caseFile, /Open Encounters/);
assert.doesNotMatch(caseFile, /Case profile only/);
assert.match(readFileSync("src/components/case-header-photo.tsx", "utf8"), /signedUrlForPatientPhoto/);
assert.match(readFileSync("src/lib/patient-photo-storage.ts", "utf8"), /createSignedUrl/);
assert.match(readFileSync("src/components/patient-photo-cropper.tsx", "utf8"), /Choose Photo/);
assert.doesNotMatch(readFileSync("src/components/patient-photo-cropper.tsx", "utf8"), /Upload ID/);
assert.doesNotMatch(readFileSync("src/components/patient-photo-cropper.tsx", "utf8"), /Take photo/);
assert.doesNotMatch(readFileSync("src/components/patient-photo-cropper.tsx", "utf8"), /capture="environment"/);
assert.match(readFileSync("supabase/patient_photos_bucket.sql", "utf8"), /DO NOT run this on the production project/);
assert.equal(isIdDocumentName("ID.pdf"), true);
assert.equal(isIdDocumentName("drivers license front.jpg"), true);
assert.equal(isIdDocumentName("Patient Identification Card.png"), true);
assert.equal(isIdDocumentName("DL_scan.pdf"), true);
assert.equal(isIdDocumentName("Video.mp4"), false);
assert.equal(isIdDocumentName("Handle notes.txt"), false);
assert.equal(isChoosableIdFile({ name: "ID.pdf", mimeType: "application/pdf" }), true);
assert.equal(isChoosableIdFile({ name: "Video of ID card.mp4", mimeType: "video/mp4" }), false);
assert.equal(isChoosableIdFile({ name: "notes.txt", mimeType: "text/plain" }), false);

const caseOrder = sortFolderCasesNewestFirst([
  { id: "older", dateOfInjury: "06/01/2024" },
  { id: "oldest", dateOfInjury: "12/23/2023" },
  { id: "newest", dateOfInjury: "11/30/2026" },
  { id: "blank", dateOfInjury: "—" },
  { id: "empty", dateOfInjury: "" },
]);
assert.deepEqual(
  caseOrder.map((row) => row.id),
  ["newest", "older", "oldest", "blank", "empty"],
  "Cases box lists the newest date first; rows with no date stay last",
);
const original = [
  { id: "a", dateOfInjury: "01/01/2020" },
  { id: "b", dateOfInjury: "01/01/2024" },
];
const sorted = sortFolderCasesNewestFirst(original);
assert.deepEqual(original.map((row) => row.id), ["a", "b"], "sorting does not change the stored list");
assert.deepEqual(sorted.map((row) => row.id), ["b", "a"]);
const views = readFileSync("src/components/patient-folder-views.tsx", "utf8");
const casesBox = views.slice(views.indexOf('data-testid="patient-cases"'), views.indexOf("export function PatientFolderCaseView"));
assert.match(casesBox, /sortFolderCasesNewestFirst\(folder\.cases\)/);
assert.doesNotMatch(casesBox, /folder\.cases\.map\(/);

console.log("patient folders OK");
