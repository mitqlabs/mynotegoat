/**
 * Deleting, creating, or reopening a note should put a Checked Out
 * appointment back to Check In — never Canceled or No Show.
 * Fill Treatment Plan should treat a Checked Out visit with no note
 * as fillable. Fixtures only (fictional names).
 *
 * Run: npx tsx scripts/tests/encounter-checkout-revert.test.ts
 */
import assert from "node:assert/strict";
import {
  appointmentToCheckInAfterDelete,
  appointmentToCheckInForOpenNote,
  statusAfterEncounterRemoved,
  statusAfterOpenOrReopenedEncounter,
  type LinkAppointment,
  type LinkNote,
} from "../../src/lib/encounter-link";
import { decideFillVisit } from "../../src/lib/fill-plan-rules";

let pass = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    pass++;
    console.log("PASS", name);
  } catch (e) {
    console.log("FAIL", name);
    throw e;
  }
}

test("only Check Out reverts to Check In on delete", () => {
  assert.equal(statusAfterEncounterRemoved("Check Out"), "Check In");
  assert.equal(statusAfterEncounterRemoved("Checked Out"), "Check In");
  assert.equal(statusAfterEncounterRemoved("Check In"), null);
  assert.equal(statusAfterEncounterRemoved("Scheduled"), null);
  assert.equal(statusAfterEncounterRemoved("Canceled"), null);
  assert.equal(statusAfterEncounterRemoved("No Show"), null);
  assert.equal(statusAfterEncounterRemoved("Reschedule"), null);
});

test("create / reopen of an open note also reverts only Check Out", () => {
  assert.equal(statusAfterOpenOrReopenedEncounter("Check Out"), "Check In");
  assert.equal(statusAfterOpenOrReopenedEncounter("Checked Out"), "Check In");
  assert.equal(statusAfterOpenOrReopenedEncounter("Canceled"), null);
  assert.equal(statusAfterOpenOrReopenedEncounter("No Show"), null);
  assert.equal(statusAfterOpenOrReopenedEncounter("Check In"), null);
});

const patientId = "pt-rivera";
const appts: LinkAppointment[] = [
  { id: "ap-0406", patientId, date: "2026-04-06", appointmentType: "Personal Injury Office Visit", status: "Check Out" },
  { id: "ap-0409", patientId, date: "2026-04-09", appointmentType: "Personal Injury Office Visit", status: "Check Out" },
  { id: "ap-0413", patientId, date: "2026-04-13", appointmentType: "Personal Injury Office Visit", status: "Check Out" },
  { id: "ap-cancel", patientId, date: "2026-04-20", appointmentType: "Personal Injury Office Visit", status: "Canceled" },
  { id: "ap-noshow", patientId, date: "2026-04-21", appointmentType: "Personal Injury Office Visit", status: "No Show" },
];

const note = (id: string, date: string, appointmentId?: string, type = "Personal Injury Office Visit"): LinkNote => ({
  id,
  patientId,
  encounterDate: date,
  appointmentType: type,
  appointmentId,
});

test("deleting the only note on a Checked Out visit selects that appointment", () => {
  const deleted = note("enc-0409", "04/09/2026", "ap-0409");
  const target = appointmentToCheckInAfterDelete(deleted, [], appts);
  assert.equal(target?.id, "ap-0409");
});

test("deleting a note does not change a Canceled or No Show appointment", () => {
  assert.equal(
    appointmentToCheckInAfterDelete(note("enc-c", "04/20/2026", "ap-cancel"), [], appts),
    null,
  );
  assert.equal(
    appointmentToCheckInAfterDelete(note("enc-n", "04/21/2026", "ap-noshow"), [], appts),
    null,
  );
});

test("deleting one of two notes on the same appointment does not revert", () => {
  const deleted = note("enc-a", "04/06/2026", "ap-0406");
  const kept = note("enc-b", "04/06/2026", "ap-0406");
  assert.equal(appointmentToCheckInAfterDelete(deleted, [kept], appts), null);
});

test("creating or reopening an open note on a Checked Out visit checks in", () => {
  const open = note("enc-new", "04/06/2026", "ap-0406");
  assert.equal(appointmentToCheckInForOpenNote(open, appts)?.id, "ap-0406");
});

test("linking falls back to same-day same-type when appointmentId is missing", () => {
  const deleted = note("enc-0413", "04/13/2026");
  assert.equal(appointmentToCheckInAfterDelete(deleted, [], appts)?.id, "ap-0413");
});

// Same shape as: open 04/06 note, later Office Visits still Checked Out with no note.
test("Fill includes later Checked Out visits that have no encounter", () => {
  const later = decideFillVisit({
    dateIso: "2026-04-09",
    sourceIso: "2026-04-06",
    todayIso: "2026-04-06",
    status: "Check Out",
    note: null,
  });
  assert.deepEqual(later, { action: "fill" });

  const sourceDay = decideFillVisit({
    dateIso: "2026-04-06",
    sourceIso: "2026-04-06",
    todayIso: "2026-04-06",
    status: "Check Out",
    note: { signed: false },
  });
  assert.equal(sourceDay, null);

  const closed = decideFillVisit({
    dateIso: "2026-04-13",
    sourceIso: "2026-04-06",
    todayIso: "2026-04-06",
    status: "Check Out",
    note: { signed: true },
  });
  assert.equal(closed && "kind" in closed ? closed.kind : null, "done");
});

console.log(`\n${pass} passed`);
