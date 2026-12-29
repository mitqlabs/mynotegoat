/**
 * Pending holidays wait for approval, dismissed dates stay gone, and a
 * year-spanning range belongs to both years. Mock data only.
 * Run: npx tsx scripts/tests/key-dates-holiday-approval.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { closedDateHit } from "../../src/lib/closed-date-booking";
import { closedDates } from "../../src/lib/reminder-server";
import { defaultAdminAccess, pageAccessFor } from "../../src/lib/admin-access";
import {
  findClosedKeyDateForDate,
  findOpenKeyDateForDate,
  keyDateOverlapsYear,
  keyDateYears,
  looksLikeAutoAddedHoliday,
  normalizeKeyDates,
  type KeyDateRecord,
} from "../../src/lib/key-dates";
import {
  normalizePendingHolidays,
  suggestPendingHolidays,
  type PendingHolidayRecord,
} from "../../src/lib/pending-holiday-key-dates";
import { nextOpenOfficeDay } from "../../src/lib/goat-board";
import { getDefaultScheduleSettings } from "../../src/lib/schedule-settings";

/** Production normalize: anything other than Covered/Open becomes Closed. */
function productionOfficeStatus(value: unknown): "Closed" | "Covered" | "Open" {
  if (value === "Covered") return "Covered";
  if (value === "Open") return "Open";
  return "Closed";
}

const approvedClosed: KeyDateRecord = {
  id: "KD-closed",
  startDate: "2026-11-26",
  endDate: "2026-11-26",
  officeStatus: "Closed",
  reason: "Thanksgiving",
};

const approvedOpen: KeyDateRecord = {
  id: "KD-open",
  startDate: "2027-01-18",
  endDate: "2027-01-18",
  officeStatus: "Open",
  reason: "MLK Day",
};

const spanning: KeyDateRecord = {
  id: "KD-span",
  startDate: "2026-12-23",
  endDate: "2027-01-03",
  officeStatus: "Closed",
  reason: "Year End Break",
};

const pending: PendingHolidayRecord = {
  id: "PH-1",
  date: "2027-02-15",
  reason: "Presidents Day",
};

// An older tab would turn officeStatus "Pending" into Closed. Pending holidays
// therefore must not be stored in the main key-dates list.
assert.equal(productionOfficeStatus("Pending"), "Closed");
const approvedOnly = normalizeKeyDates([approvedClosed, approvedOpen, spanning]);
assert.equal(approvedOnly.some((row) => row.startDate === pending.date), false);
assert.equal(findClosedKeyDateForDate(approvedOnly, pending.date), null, "pending holiday does not close the office");
assert.equal(findOpenKeyDateForDate(approvedOnly, pending.date), null);
assert.equal(closedDateHit(approvedOnly, pending.date), null, "booking ignores a pending holiday");
assert.equal(closedDates(approvedOnly).has(pending.date), false, "reminders ignore a pending holiday");
assert.equal(findClosedKeyDateForDate(approvedOnly, "2026-11-26")?.reason, "Thanksgiving");

const openWeek = getDefaultScheduleSettings();
openWeek.officeHours = openWeek.officeHours.map((row) => ({ ...row, enabled: row.dayOfWeek !== 0 && row.dayOfWeek !== 6 }));
assert.equal(nextOpenOfficeDay("2027-02-14", openWeek, approvedOnly).date, "2027-02-15", "G.O.A.T. does not skip a pending holiday");

assert.equal(keyDateOverlapsYear(spanning, 2026), true);
assert.equal(keyDateOverlapsYear(spanning, 2027), true);
assert.equal(keyDateOverlapsYear(approvedClosed, 2027), false);
assert.deepEqual(keyDateYears([approvedClosed, spanning, approvedOpen], 2026), [2027, 2026]);

assert.equal(looksLikeAutoAddedHoliday(approvedClosed), true);
assert.equal(looksLikeAutoAddedHoliday(spanning), false);

const existing = normalizeKeyDates([
  { id: "keep-closed", startDate: "2027-02-15", endDate: "2027-02-15", officeStatus: "Closed", reason: "Presidents Day" },
]);
assert.equal(existing[0].officeStatus, "Closed", "existing saved holidays stay Closed");

// Isolated fake cloud for one office. No production project is touched.
const fakeCloud = {
  keyDates: [...approvedOnly],
  pending: normalizePendingHolidays([pending]),
  dismissals: new Set<string>(),
};

function staffCanDecide(level: "none" | "view" | "edit") {
  return level === "edit";
}

const settings = defaultAdminAccess();
assert.equal(pageAccessFor("staff", "keyDates", settings), "edit", "default Staff can edit Key Dates");
assert.equal(staffCanDecide(pageAccessFor("staff", "keyDates", settings)), true);

const viewOnly = defaultAdminAccess();
viewOnly.rolePages.staff.keyDates = "view";
assert.equal(pageAccessFor("staff", "keyDates", viewOnly), "view");
assert.equal(staffCanDecide(pageAccessFor("staff", "keyDates", viewOnly)), false, "Staff cannot approve without Key Dates edit");

// Staff with edit loads pending holidays and dismissals from the fake cloud.
assert.deepEqual(fakeCloud.pending.map((row) => row.date), ["2027-02-15"]);
fakeCloud.pending = suggestPendingHolidays(fakeCloud.pending, [{ date: "2027-02-15", reason: "Presidents Day" }]);
assert.equal(fakeCloud.pending.length, 1, "the same pending holiday is not added twice");

// View-only Staff cannot approve.
assert.equal(staffCanDecide("view"), false);
assert.equal(fakeCloud.keyDates.some((row) => row.startDate === "2027-02-15"), false);

// Staff with edit approves Closed: pending leaves the pending list and becomes a normal key date.
if (staffCanDecide("edit")) {
  const row = fakeCloud.pending.find((entry) => entry.date === "2027-02-15");
  assert.ok(row);
  fakeCloud.keyDates = normalizeKeyDates([
    ...fakeCloud.keyDates,
    { id: "KD-approved", startDate: row!.date, endDate: row!.date, officeStatus: "Closed", reason: row!.reason },
  ]);
  fakeCloud.pending = fakeCloud.pending.filter((entry) => entry.id !== row!.id);
}
assert.equal(fakeCloud.pending.length, 0);
assert.equal(findClosedKeyDateForDate(fakeCloud.keyDates, "2027-02-15")?.reason, "Presidents Day");

// Dismiss saves the date so it is not suggested again.
fakeCloud.pending = suggestPendingHolidays([], [{ date: "2027-05-31", reason: "Memorial Day" }]);
fakeCloud.dismissals.add("2027-05-31");
fakeCloud.pending = fakeCloud.pending.filter((row) => !fakeCloud.dismissals.has(row.date));
const again = suggestPendingHolidays(fakeCloud.pending, [{ date: "2027-05-31", reason: "Memorial Day" }], fakeCloud.dismissals);
assert.equal(again.length, 0, "a dismissed holiday does not come back");

const page = readFileSync("src/app/(portal)/key-dates/page.tsx", "utf8");
assert.ok(page.includes("Pending Holidays"));
assert.ok(page.includes("Approve Closed"));
assert.ok(page.includes("Mark Open"));
assert.ok(page.includes("Dismiss"));
assert.ok(page.includes("All Years"));
assert.ok(page.includes("keyDateOverlapsYear"));
assert.ok(page.includes("canEditKeyDates"));
assert.ok(!page.includes("Suggested"));
assert.ok(!page.includes("src/app/dev/key-dates-preview"));

const booking = readFileSync("src/components/new-appointment-modal.tsx", "utf8");
assert.ok(booking.includes("addPendingHolidaysToCloud"));
assert.ok(booking.includes("regularDayOff"));
assert.ok(!booking.includes("KeepClosedToggle"));
assert.ok(!booking.includes("keepScheduleDates"));

const table = readFileSync("src/components/recurrence-holiday-table.tsx", "utf8");
assert.ok(table.includes("Pending Approval"));
assert.ok(!table.includes("Keep"));

const hook = readFileSync("src/hooks/use-cloud-key-dates.ts", "utf8");
assert.ok(hook.includes("if (!supabase) return [];"));
assert.ok(hook.includes('throw new Error("Supabase not configured")'));
assert.ok(hook.includes('throw new Error("No active workspace")'));
assert.ok(!hook.includes("loadKeyDates()"));
assert.ok(!hook.includes("saveKeyDates("));

const pendingStore = readFileSync("src/lib/pending-holiday-key-dates.ts", "utf8");
assert.ok(pendingStore.includes("casemate.pending-holiday-key-dates.v1"));
assert.ok(pendingStore.includes('throw new Error("Supabase not configured")'));

assert.equal(readFileSync("src/lib/treatment-plan-fill.ts", "utf8").includes("key-dates"), false);
assert.equal(readFileSync("src/lib/goat-board.ts", "utf8").includes("findClosedKeyDateForDate"), true);

console.log("key-dates-holiday-approval: OK");
