/**
 * Auto-Notes: a fixed list of case events, each with its own note text and
 * an On / Off switch (all Off to start). Only rows that are On write a note,
 * one note per event + case + date, dated with the EVENT's date, filled by the
 * shared {{TOKEN}} filler. The settings and case page use the shared chips and
 * the real hook points. Mock data only.
 * Run:  npx tsx scripts/tests/auto-notes.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  autoNoteEvents,
  autoNoteFields,
  buildAutoNote,
  getDefaultAutoNoteSettings,
  isCompleteUsDate,
  isDischargeCheckOut,
  normalizeAutoNoteSettings,
  referralDateChanges,
  type AutoNoteEventId,
  type AutoNoteEventInput,
  type AutoNoteSettings,
} from "../../src/lib/auto-notes";
import { normalizeEntries } from "../../src/lib/case-note-entries";

const TODAY = "2026-12-13";
const patient = { id: "p1", fullName: "Mock, Pat", dob: "1990-05-12", dateOfLoss: "09/01/2026", attorney: "Mock Law" };
const ev = (over: Partial<AutoNoteEventInput> = {}): AutoNoteEventInput => ({ event: "rbSent", patient, date: "12/05/2026", today: TODAY, officeName: "Mock Chiro", ...over });
const turnOn = (...ids: AutoNoteEventId[]): AutoNoteSettings => {
  const s = getDefaultAutoNoteSettings();
  for (const id of ids) s.events[id] = { ...s.events[id], on: true };
  return s;
};

// The fixed list, in order, Title Case, all Off with default text.
assert.deepEqual(
  autoNoteEvents.map((e) => e.label),
  ["X-Ray Sent", "X-Ray Received", "X-Ray Reviewed", "MRI Sent", "MRI Received", "MRI Reviewed", "PM Sent", "PM Received", "Patient Discharged", "R&B Sent", "RedReq Sent", "Paid", "Send Update Clicked"],
);
const defaults = getDefaultAutoNoteSettings();
for (const e of autoNoteEvents) {
  assert.equal(defaults.events[e.id].on, false, `${e.label} starts Off`);
  assert.match(defaults.events[e.id].text, /\{\{EVENT_DATE\}\}/, `${e.label} uses the event's date`);
}
assert.equal(buildAutoNote(defaults, ev(), []), null, "Off writes nothing");
assert.deepEqual(normalizeAutoNoteSettings(null), defaults);
assert.equal(normalizeAutoNoteSettings({ events: { rbSent: { on: true, text: "x {{EVENT_DATE}}" } } }).events.rbSent.text, "x {{EVENT_DATE}}");
assert.equal(normalizeAutoNoteSettings({ events: { rbSent: { on: true, text: "x" } } }).events.paid.on, false);
// "RedReq Signed" renamed to "RedReq Sent": a saved copy of the old starting text follows the new wording,
// custom text and the On switch are kept, and the stored id stays redReqSigned.
{
  const legacy = normalizeAutoNoteSettings({ events: { redReqSigned: { on: true, text: "RedReq signed on {{EVENT_DATE}}." } } });
  assert.equal(legacy.events.redReqSigned.text, "RedReq sent on {{EVENT_DATE}}.");
  assert.equal(legacy.events.redReqSigned.on, true);
  const custom = normalizeAutoNoteSettings({ events: { redReqSigned: { on: false, text: "Reduction signed {{EVENT_DATE}}" } } });
  assert.equal(custom.events.redReqSigned.text, "Reduction signed {{EVENT_DATE}}");
}

// R&B Sent → one note with the event's date (not today), tokens filled.
const on = turnOn("rbSent", "discharged", "attorneyUpdateSent", "xraySent", "mriReceived", "pmSent");
const rb = buildAutoNote(on, ev(), []);
assert.ok(rb);
assert.equal(rb.text, "R&B sent to Mock Law on 12/05/2026.");
assert.equal(rb.date, "2026-12-05", "the note is dated 12/05, the day it happened, not 12/13");
assert.equal(rb.autoKey, "rbSent|p1|2026-12-05");

// Same event + case + date again → no second note (even if the first was deleted).
assert.equal(buildAutoNote(on, ev(), [{ autoKey: rb.autoKey }]), null);
assert.equal(buildAutoNote(on, ev({ date: "2026-12-05" }), [{ autoKey: rb.autoKey }]), null, "ISO and US dates are the same date");
assert.ok(buildAutoNote(on, ev({ date: "12/06/2026" }), [{ autoKey: rb.autoKey }]), "a different date is a new note");
assert.ok(buildAutoNote(on, ev({ patient: { ...patient, id: "p2" } }), [{ autoKey: rb.autoKey }]), "another case is its own note");
assert.equal(buildAutoNote(on, ev({ date: "12/0" }), []), null, "an unfinished date writes nothing");

// Patient Discharged: a late check-out of a 12/01 visit on 12/13 is a 12/01 note.
const dc = buildAutoNote(on, ev({ event: "discharged", date: "2026-12-01" }), []);
assert.equal(dc?.text, "Patient discharged on 12/01/2026.");
assert.equal(dc?.date, "2026-12-01");
// The Discharge box with the same date is the same discharge.
assert.equal(buildAutoNote(on, ev({ event: "discharged", date: "12/01/2026" }), [{ autoKey: dc!.autoKey }]), null);
assert.equal(isDischargeCheckOut({ status: "Check In", appointmentType: "Personal Injury Discharge Visit" }, { status: "Check Out", appointmentType: "Personal Injury Discharge Visit" }), true);
assert.equal(isDischargeCheckOut({ status: "Check Out", appointmentType: "PI Discharge Visit" }, { status: "Check Out", appointmentType: "PI Discharge Visit" }), false, "already checked out");
assert.equal(isDischargeCheckOut({ status: "Check In", appointmentType: "Personal Injury Re-Exam" }, { status: "Check Out", appointmentType: "Personal Injury Re-Exam" }), false);
assert.equal(isDischargeCheckOut({ status: "Scheduled", appointmentType: "PI Discharge Visit" }, { status: "Canceled", appointmentType: "PI Discharge Visit" }), false);

// Send Update clicked (today).
assert.equal(buildAutoNote(on, ev({ event: "attorneyUpdateSent", date: TODAY }), [])?.text, "Case status update emailed to Mock Law on 12/13/2026.");

// Imaging / PM: {{DETAILS}} and a per-entry key.
const x1 = buildAutoNote(on, ev({ event: "xraySent", details: "Mock Imaging", ref: "xray-1" }), []);
assert.equal(x1?.text, "X-Ray sent to Mock Imaging on 12/05/2026.");
assert.ok(buildAutoNote(on, ev({ event: "xraySent", details: "Mock Imaging", ref: "xray-2" }), [{ autoKey: x1!.autoKey }]));
assert.equal(buildAutoNote(on, ev({ event: "pmSent", details: "Dr. Mock" }), [])?.text, "PM referral sent to Dr. Mock on 12/05/2026.");
const onMri = turnOn("mriSent");
assert.equal(defaults.events.mriSent.text, "MRI referral sent to {{DETAILS}} on {{EVENT_DATE}}.");
assert.equal(buildAutoNote(onMri, ev({ event: "mriSent", details: "Mock MRI" }), [])?.text, "MRI referral sent to Mock MRI on 12/05/2026.");

// Saved settings still holding the old MRI Sent default are upgraded; custom text is kept.
const legacy = normalizeAutoNoteSettings({ events: { mriSent: { on: true, text: "MRI sent to {{DETAILS}} on {{EVENT_DATE}}." }, xraySent: { on: true, text: "X-Ray sent to {{DETAILS}} on {{EVENT_DATE}}." } } });
assert.equal(legacy.events.mriSent.text, "MRI referral sent to {{DETAILS}} on {{EVENT_DATE}}.");
assert.equal(legacy.events.mriSent.on, true, "On / Off is kept");
assert.equal(legacy.events.xraySent.text, "X-Ray sent to {{DETAILS}} on {{EVENT_DATE}}.", "X-Ray default untouched");
const custom = normalizeAutoNoteSettings({ events: { mriSent: { on: true, text: "MRI sent to {{DETAILS}} (custom) on {{EVENT_DATE}}." } } });
assert.equal(custom.events.mriSent.text, "MRI sent to {{DETAILS}} (custom) on {{EVENT_DATE}}.", "custom text untouched");

// A broken / empty text writes nothing odd.
const broken = turnOn("paid");
broken.events.paid.text = "{{NOPE}}";
assert.equal(buildAutoNote(broken, ev({ event: "paid" }), []), null);

// Which referral dates were just filled in or changed.
const fields: Array<[AutoNoteEventId, "sentDate" | "reportReceivedDate" | "reportReviewedDate"]> = [
  ["xraySent", "sentDate"],
  ["xrayReceived", "reportReceivedDate"],
  ["xrayReviewed", "reportReviewedDate"],
];
assert.deepEqual(referralDateChanges(null, { sentDate: "12/01/2026", reportReceivedDate: "", reportReviewedDate: "" }, fields), [{ event: "xraySent", date: "12/01/2026" }]);
assert.deepEqual(
  referralDateChanges(
    { sentDate: "12/01/2026", reportReceivedDate: "", reportReviewedDate: "" },
    { sentDate: "12/01/2026", reportReceivedDate: "12/04/2026", reportReviewedDate: "12/0" },
    fields,
  ),
  [{ event: "xrayReceived", date: "12/04/2026" }],
);
assert.equal(isCompleteUsDate("02/30/2026"), false);
assert.equal(isCompleteUsDate("12/05/2026"), true);

// The note's autoKey survives the Notes log clean-up (cloud merge).
assert.equal(normalizeEntries([{ id: "a", patientId: "p1", text: "x", date: "2026-12-01", createdAt: "", updatedAt: "", autoKey: "k" }])[0].autoKey, "k");
assert.ok(autoNoteFields.includes("EVENT_DATE"));

// Wiring: one shared chip row and filler; real hook points; never on load.
const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const panel = read("src/components/auto-notes-settings-panel.tsx");
const attorneyPanel = read("src/components/attorney-update-settings-panel.tsx");
assert.match(panel, /<TokenChips/);
assert.match(attorneyPanel, /<TokenChips/);
assert.doesNotMatch(attorneyPanel, /attorneyUpdateFields\.map/, "the Attorney panel uses the shared chips, not its own copy");
const caseFile = read("src/components/patient-case-file.tsx");
for (const e of ["rbSent", "discharged", "redReqSigned", "paid"]) assert.match(caseFile, new RegExp(`autoNoteDateBox\\("${e}"\\)`));
assert.equal((caseFile.match(/fireReferralAutoNotes\(/g) ?? []).length, 4, "X-Ray/MRI add, editor save, PM add + edit");
assert.doesNotMatch(caseFile, /useEffect\([^)]*fireAutoNote/, "never fired from an effect");
assert.match(read("src/components/attorney-update-button.tsx"), /fireAutoNote\(\{ event: "attorneyUpdateSent"/);
assert.match(read("src/hooks/use-schedule-appointments.ts"), /isDischargeCheckOut\(before, after\)/);
assert.match(read("src/app/(portal)/settings/page.tsx"), /title="Auto-Notes"/);
assert.match(read("src/lib/settings-search.ts"), /"attorneyEmailTemplates", "patientEmailTemplates", "emailSettings", "attorneyUpdate", "attorneyEmails", "autoNotes", "forms"/); // catalog still lists it (moved inside Attorney Email Templates)
assert.match(read("src/lib/cloud-key-registry.ts"), /"casemate\.auto-notes\.v1": "workspace"/);
const store = read("src/lib/auto-notes-store.ts");
assert.match(store, /saveCaseNoteEntries/);
assert.match(store, /date: note\.date/);

console.log("auto-notes: all checks passed");
