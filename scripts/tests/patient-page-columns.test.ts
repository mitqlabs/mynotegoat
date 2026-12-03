/**
 * Patient page: three equal columns. Patient Info over Alerts (about 75/25),
 * Notes over To-Do (50/50, each with an All-or-one-case dropdown), Patient
 * Files at full height, and Cases as its own full-width row below.
 * The Case List and Patient List show the same small patient avatar.
 * Run: npx tsx scripts/tests/patient-page-columns.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { photoInitials } from "../../src/components/patient-avatar";
import {
  DEFAULT_PATIENT_LIST_SORT_MODE,
  PATIENT_LIST_SORT_MODE_KEY,
  latestIsoDate,
  parsePatientListSortMode,
  sortPatientListRows,
} from "../../src/lib/patient-folder-list-sort";
import { isMirroredUserKey } from "../../src/lib/cloud-key-registry";

const views = readFileSync("src/components/patient-folder-views.tsx", "utf8");
const files = readFileSync("src/components/patient-folder-files.tsx", "utf8");
const live = readFileSync("src/components/patient-folder-live.tsx", "utf8");
const list = readFileSync("src/app/(portal)/patients/page.tsx", "utf8");

assert.ok(views.includes('data-testid="patient-top-row"'));
assert.ok(views.includes("md:grid-cols-2 xl:grid-cols-3"), "three equal columns on desktop, two on tablet, one on mobile");
assert.ok(views.includes("md:grid-rows-[minmax(0,3fr)_minmax(0,1fr)]"), "Patient Info 75% over Alerts 25%");
assert.ok(views.includes("md:grid-rows-[minmax(0,1fr)_minmax(0,1fr)]"), "Notes 50% over To-Do 50%");
const order = ["patient-col-info", "patient-col-notes", "patient-col-files", 'data-testid="patient-cases"'].map((id) => views.indexOf(id));
assert.ok(order.every((n) => n > 0) && order.every((n, i) => i === 0 || n > order[i - 1]), "Info, Notes/To-Do, Files, then Cases");
assert.equal((views.match(/<CaseFilter/g) ?? []).length, 2, "Notes and To-Do each get one");
assert.ok(views.includes("const ALL_CASES"), "default is All");
assert.ok(views.includes("bg-[var(--field-bg)]") && !/CaseFilter[\s\S]{0,400}bg-white/.test(views), "dropdown is dark");
assert.ok(views.includes("entry.caseId === notesCase") && views.includes("item.caseId === todoCase"));
assert.ok(live.includes("caseId: task.patientId && caseIds.has(task.patientId)"), "to-dos carry their existing case link");
assert.ok(files.includes("className?: string") && files.includes("flex-1 overflow-y-auto"), "Patient Files fills the column");
const bottom = views.slice(views.indexOf('data-testid="patient-cases"') - 200, views.indexOf("export function PatientFolderCaseView"));
assert.ok(!bottom.includes("<PatientFolderFiles"), "Files are not in the Cases row");
assert.ok(!bottom.includes("xl:col-span-2") && !bottom.includes("xl:grid-cols-3"), "Cases row is full width");

assert.equal(photoInitials("Minasian, Andre"), "AM");
assert.equal(photoInitials("Cher"), "C");
assert.ok(list.includes("<PatientAvatar") && list.includes("useCasePhotoMap"), "Case List rows show the avatar");
assert.ok(views.includes("<PatientAvatar"), "Patient List rows use the same avatar");

// Patient List sort: Recent (default), A-Z, Z-A.
const people = [
  { name: "Zed, Zoe", latestInitialExam: "" },
  { name: "Adams, Al", latestInitialExam: "2026-10-01" },
  { name: "Baker, Bo", latestInitialExam: "2026-11-20" },
  { name: "Cruz, Cy" },
  { name: "Young, Yu", latestInitialExam: "2026-11-20" },
];
assert.equal(DEFAULT_PATIENT_LIST_SORT_MODE, "recent");
assert.deepEqual(sortPatientListRows(people, "recent").map((r) => r.name), ["Baker, Bo", "Young, Yu", "Adams, Al", "Cruz, Cy", "Zed, Zoe"]);
assert.deepEqual(sortPatientListRows(people, "az").map((r) => r.name), ["Adams, Al", "Baker, Bo", "Cruz, Cy", "Young, Yu", "Zed, Zoe"]);
assert.deepEqual(sortPatientListRows(people, "za").map((r) => r.name), ["Zed, Zoe", "Young, Yu", "Cruz, Cy", "Baker, Bo", "Adams, Al"]);
assert.equal(people[0].name, "Zed, Zoe", "sorting does not change the stored list");
assert.equal(latestIsoDate(["2026-01-05", "", "2026-03-09", "junk", undefined]), "2026-03-09");
assert.equal(latestIsoDate([]), "");
assert.equal(parsePatientListSortMode("za"), "za");
assert.equal(parsePatientListSortMode("nope"), null);
assert.equal(isMirroredUserKey(PATIENT_LIST_SORT_MODE_KEY), true, "the saved choice syncs per user like the Date arrow sort");
assert.ok(views.includes('data-testid="patient-list-sort"') && views.includes("usePatientListSortMode"));
assert.ok(live.includes("latestInitialExam: latestIsoDate"));

console.log("patient page columns ok");
