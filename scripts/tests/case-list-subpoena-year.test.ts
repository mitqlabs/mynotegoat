/**
 * Case List: subpoena statuses switch the Year filter to "ALL".
 * Run: npx tsx scripts/tests/case-list-subpoena-year.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CASE_LIST_ALL_YEARS,
  isSubpoenaCaseStatus,
  yearForSelectedStatus,
} from "../../src/lib/case-list-subpoena-year";

assert.equal(CASE_LIST_ALL_YEARS, "ALL");

// Every subpoena-related status switches Year to ALL, case-insensitively.
const subpoenaStatuses = [
  "Subpoena Received",
  "Subpoena Invoice Sent",
  "Subpoena Invoiced Sent",
  "Subpoena Paid",
  "Subpoena Completed",
  "SUBPOENA RECEIVED",
  "subpoena invoice sent",
  "  Subpoena Paid  ",
  "Records Subpoena",
];
for (const s of subpoenaStatuses) {
  assert.equal(isSubpoenaCaseStatus(s), true, s);
  assert.equal(yearForSelectedStatus(s, "2026"), "ALL", s);
  assert.equal(yearForSelectedStatus(s, "2027"), "ALL", s);
  assert.equal(yearForSelectedStatus(s, "ALL"), "ALL", s);
}

// A renamed display label that mentions subpoena counts too.
const renamed = [{ name: "Records Request", label: "Subpoena Received" }];
assert.equal(yearForSelectedStatus("Records Request", "2026", renamed), "ALL");
assert.equal(yearForSelectedStatus("records request", "2026", renamed), "ALL");

// Non-subpoena statuses keep the selected/current Year untouched.
for (const s of ["ALL", "Active", "Discharged", "Ready to Submit", "Submitted", "Dropped", "Paid", "", "  "]) {
  assert.equal(isSubpoenaCaseStatus(s), false, s);
  assert.equal(yearForSelectedStatus(s, "2026"), "2026", s);
  assert.equal(yearForSelectedStatus(s, "2025"), "2025", s);
  assert.equal(yearForSelectedStatus(s, "ALL"), "ALL", s);
}
assert.equal(yearForSelectedStatus("Active", "2026", renamed), "2026");

// Manual Year selection after picking a subpoena status is honored: the
// helper is only applied when the Status dropdown changes, never on render
// or when the Year dropdown changes.
const page = readFileSync("src/app/(portal)/patients/page.tsx", "utf8");
assert.equal((page.match(/yearForSelectedStatus\(/g) ?? []).length, 1, "helper used exactly once");
const statusOnChange = page.slice(page.indexOf("const nextStatus = event.target.value;"));
assert.ok(statusOnChange.startsWith("const nextStatus"), "status change handler present");
assert.ok(!/useEffect\([^)]*yearForSelectedStatus/.test(page), "no effect re-applying the year");
const yearSelect = page.slice(page.indexOf("setYearDraft(event.target.value);"), page.indexOf("setYearDraft(event.target.value);") + 300);
assert.ok(!yearSelect.includes("yearForSelectedStatus"), "Year dropdown is not overridden");

console.log("case-list-subpoena-year: all checks passed");
