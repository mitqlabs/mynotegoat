/**
 * Patient Notes month grouping (display only). Mock data only.
 * Run:  npx tsx scripts/tests/case-note-month-groups.test.ts
 */
import assert from "node:assert/strict";
import { defaultMonthOpen, groupNotesByMonth, monthGroupLabel, noteMonthKey, UNDATED_MONTH_KEY } from "../../src/lib/case-note-month-groups";

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n++; console.log(`ok - ${name}`); };

t("parses ISO, MM/DD/YY, MM/DD/YYYY and ISO timestamps", () => {
  assert.equal(noteMonthKey("2026-07-23"), "2026-07");
  assert.equal(noteMonthKey("07/23/26"), "2026-07");
  assert.equal(noteMonthKey("7/5/2026"), "2026-07");
  assert.equal(noteMonthKey("11/19/2026"), "2026-11");
  assert.equal(noteMonthKey("2026-09-18T10:00:00Z"), "2026-09");
  assert.equal(noteMonthKey("2026-1-05"), "2026-01");
});

t("unreadable dates return null", () => {
  for (const bad of ["", "   ", "Canceled", "13/01/26", "02/30/26", "2026-00-10", "2026-13-01"]) assert.equal(noteMonthKey(bad), null, bad);
  assert.equal(noteMonthKey(undefined), null);
});

t("labels are Title Case Month + Year", () => {
  assert.equal(monthGroupLabel("2026-07"), "July 2026");
  assert.equal(monthGroupLabel("2025-12"), "December 2025");
  assert.equal(monthGroupLabel(UNDATED_MONTH_KEY), "Undated");
});

t("groups Mike's list by month, newest month first, order kept inside a month", () => {
  const notes = [
    { id: "a", date: "2026-11-19" },
    { id: "b", date: "2026-09-18" },
    { id: "c", date: "2026-09-17" },
    { id: "d", date: "2026-08-15" },
    { id: "e", date: "2026-07-23" },
    { id: "f", date: "2026-07-20" },
    { id: "g", date: "2026-07-18" },
    { id: "h", date: "2026-07-16" },
    { id: "i", date: "2026-07-15" },
  ];
  const g = groupNotesByMonth(notes);
  assert.deepEqual(g.map((x) => x.label), ["November 2026", "September 2026", "August 2026", "July 2026"]);
  assert.deepEqual(g.map((x) => x.notes.length), [1, 2, 1, 5]);
  assert.deepEqual(g[3].notes.map((x) => x.id), ["e", "f", "g", "h", "i"]);
  assert.equal(notes.length, 9);
  assert.equal(notes[0].date, "2026-11-19");
});

t("mixed stored formats land in the same month", () => {
  const g = groupNotesByMonth([{ date: "07/23/26" }, { date: "2026-07-20" }, { date: "07/15/2026" }]);
  assert.equal(g.length, 1);
  assert.equal(g[0].notes.length, 3);
});

t("sorts across years", () => {
  const g = groupNotesByMonth([{ date: "2025-12-30" }, { date: "2026-01-02" }, { date: "2025-11-01" }]);
  assert.deepEqual(g.map((x) => x.label), ["January 2026", "December 2025", "November 2025"]);
});

t("undated notes go to a final Undated group", () => {
  const g = groupNotesByMonth([{ date: "" }, { date: "2026-07-01" }, { date: "??" }]);
  assert.deepEqual(g.map((x) => x.label), ["July 2026", "Undated"]);
  assert.equal(g[1].notes.length, 2);
  assert.deepEqual(groupNotesByMonth([]), []);
});

t("default open: all open with <= 2 months, else newest only", () => {
  assert.equal(defaultMonthOpen(0, 1), true);
  assert.equal(defaultMonthOpen(1, 2), true);
  assert.equal(defaultMonthOpen(0, 4), true);
  assert.equal(defaultMonthOpen(1, 4), false);
  assert.equal(defaultMonthOpen(3, 4), false);
});

console.log(`\n${n} passed`);
