/**
 * Pending holidays wait for approval, dismissed dates stay gone, and a
 * year-spanning range belongs to both years. Mock data only.
 * Run: npx tsx scripts/tests/key-dates-holiday-approval.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { closedDateHit } from "../../src/lib/closed-date-booking";
import { closedDates } from "../../src/lib/reminder-server";
import {
  activeKeyDates,
  findClosedKeyDateForDate,
  findOpenKeyDateForDate,
  isPendingKeyDate,
  keyDateOverlapsYear,
  keyDateYears,
  looksLikeAutoAddedHoliday,
  normalizeKeyDates,
  upcomingClosedBookings,
  type KeyDateRecord,
} from "../../src/lib/key-dates";

const pending: KeyDateRecord = {
  id: "KD-pending",
  startDate: "2027-02-15",
  endDate: "2027-02-15",
  officeStatus: "Pending",
  reason: "Presidents Day",
  suggestedOfficeStatus: "Closed",
};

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

const rows = normalizeKeyDates([pending, approvedClosed, approvedOpen, spanning]);
assert.equal(rows.find((row) => row.id === "KD-pending")?.officeStatus, "Pending");
assert.equal(rows.find((row) => row.id === "KD-pending")?.suggestedOfficeStatus, "Closed");
assert.equal(isPendingKeyDate(pending), true);
assert.deepEqual(
  activeKeyDates(rows).map((row) => row.id).sort(),
  ["KD-closed", "KD-open", "KD-span"],
);

assert.equal(findClosedKeyDateForDate(rows, "2027-02-15"), null, "pending holiday does not close the office");
assert.equal(findOpenKeyDateForDate(rows, "2027-02-15"), null);
assert.equal(closedDateHit(rows, "2027-02-15"), null, "booking ignores a pending holiday");
assert.equal(findClosedKeyDateForDate(rows, "2026-11-26")?.reason, "Thanksgiving");
assert.equal(closedDates(rows).has("2027-02-15"), false, "reminders ignore a pending holiday");
assert.equal(closedDates(rows).has("2026-11-26"), true);

const stillBooked = upcomingClosedBookings(
  rows,
  [{ id: "a1", date: "2027-02-15", status: "Scheduled" }],
  "2026-12-29",
);
assert.equal(stillBooked.has("KD-pending"), false, "pending holiday is not a Closed warning");

assert.equal(keyDateOverlapsYear(spanning, 2026), true);
assert.equal(keyDateOverlapsYear(spanning, 2027), true);
assert.equal(keyDateOverlapsYear(approvedClosed, 2027), false);
assert.deepEqual(keyDateYears([approvedClosed, spanning, approvedOpen], 2026), [2027, 2026]);

assert.equal(looksLikeAutoAddedHoliday(approvedClosed), true);
assert.equal(looksLikeAutoAddedHoliday(approvedOpen), true);
assert.equal(looksLikeAutoAddedHoliday(spanning), false, "a manual range is not an auto-added holiday");
assert.equal(
  looksLikeAutoAddedHoliday({ startDate: "2026-10-29", endDate: "2026-10-29", officeStatus: "Closed", reason: "Texas" }),
  false,
);

const existing = normalizeKeyDates([
  { id: "keep-closed", startDate: "2027-02-15", endDate: "2027-02-15", officeStatus: "Closed", reason: "Presidents Day" },
]);
assert.equal(existing[0].officeStatus, "Closed", "existing saved holidays stay Closed");
assert.equal(existing[0].suggestedOfficeStatus, undefined);

const page = readFileSync("src/app/(portal)/key-dates/page.tsx", "utf8");
assert.ok(page.includes("Pending Holidays"));
assert.ok(page.includes("Approve Closed"));
assert.ok(page.includes("Mark Open"));
assert.ok(page.includes("Dismiss"));
assert.ok(page.includes("All Years"));
assert.ok(page.includes("keyDateOverlapsYear"));
assert.ok(page.includes("dismissHolidayDate"));

const booking = readFileSync("src/components/new-appointment-modal.tsx", "utf8");
assert.ok(booking.includes('officeStatus: "Pending"'));
assert.ok(booking.includes("suggestedOfficeStatus"));
assert.ok(booking.includes("loadDismissedHolidayDates"));
assert.ok(!/holidayKeyDatesOnSave\.closed[\s\S]{0,200}officeStatus: "Closed"/.test(booking), "booking no longer writes Closed holidays");

const mcp = readFileSync("src/lib/mcp/tools/office-tools.ts", "utf8");
assert.ok(mcp.includes("activeKeyDates(normalizeKeyDates"));

console.log("key-dates-holiday-approval: OK");
