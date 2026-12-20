import assert from "node:assert/strict";
import { countScheduledVisitsInRange } from "../../src/lib/treatment-plans";

// Mock data only — no real patients.
const appts = [
  { date: "2026-07-22", status: "Check Out" }, // day before start
  { date: "2026-07-23", status: "Check Out" }, // start date, inclusive
  { date: "2026-07-27", status: "Check In" },
  { date: "2026-07-29", status: "Scheduled" },
  { date: "2026-07-30", status: "Canceled" }, // excluded
  { date: "2026-08-03", status: "No Show" }, // excluded
  { date: "2026-08-05", status: "Reschedule" },
  { date: "2026-08-10", status: "cancelled" }, // excluded (alternate spelling)
  { date: "2026-08-12", status: "No-Show" }, // excluded (alternate spelling)
  { date: "2026-08-19", status: "Check In" }, // end date, inclusive
  { date: "2026-08-20", status: "Check Out" }, // day after end
  { date: "08/01/2026", status: "Scheduled" }, // US-format date also handled
  { date: "bad-date", status: "Scheduled" }, // malformed, ignored
];

assert.equal(countScheduledVisitsInRange(appts, "07/23/2026", "08/19/2026"), 6, "inclusive range, canceled/no-show excluded");
assert.equal(countScheduledVisitsInRange(appts, "07/23/2026", "07/23/2026"), 1, "single-day range on start date");
assert.equal(countScheduledVisitsInRange(appts, "08/19/2026", "08/19/2026"), 1, "single-day range on end date");
assert.equal(countScheduledVisitsInRange(appts, "09/01/2026", "09/30/2026"), 0, "no visits → 0");
assert.equal(countScheduledVisitsInRange([], "07/23/2026", "08/19/2026"), 0, "no appointments → 0");
assert.equal(countScheduledVisitsInRange(appts, "", "08/19/2026"), null, "malformed start → null");
assert.equal(countScheduledVisitsInRange(appts, "07/23/2026", "—"), null, "malformed end → null");
assert.equal(countScheduledVisitsInRange(appts, "2026-07-23", "2026-08-19"), 6, "ISO plan dates accepted");
console.log("treatment-plan-scheduled-visits: ok");
