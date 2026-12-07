/**
 * Attorney case status update email: only filled-in items are written,
 * Patient Refused finishes the sentence, never-ordered items are left out,
 * and one shared Send Update component is used on the case and in Settings.
 * Mock data only.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildAttorneyUpdateEmail,
  getDefaultAttorneyUpdateSettings,
  mergeAttorneyUpdateLogs,
  normalizeAttorneyUpdateLog,
  normalizeAttorneyUpdateSettings,
  renderAttorneyUpdateTemplate,
} from "../../src/lib/attorney-update";
import { mailtoHref } from "../../src/lib/contact-email";

const TODAY = "2026-12-07";
const settings = getDefaultAttorneyUpdateSettings();
const base = { id: "p1", fullName: "Mock, Pat", dob: "1990-05-12", dateOfLoss: "09/01/2026", attorney: "Mock Law" };
const appts = [
  { patientId: "p1", date: "2026-12-01", status: "Check Out" },
  { patientId: "p1", date: "2026-12-04", status: "Canceled" },
  { patientId: "p1", date: "2026-12-10", status: "Scheduled" },
  { patientId: "p1", date: "2026-12-14", status: "Scheduled" },
  { patientId: "p2", date: "2026-12-06", status: "Check Out" },
];
const build = (patient: object, s = settings, overrides?: object) =>
  buildAttorneyUpdateEmail({ patient: { ...base, ...patient }, appointments: appts, settings: s, overrides: overrides as never, officeName: "Mock Chiro", today: TODAY });

// Appointments: last attended and next booked; other patients ignored.
{
  const e = build({});
  assert.equal(e.sentences.lastAppointment, "The patient was last seen on 12/01/2026.");
  assert.equal(e.sentences.nextAppointment, "The next appointment is scheduled for 12/10/2026.");
  assert.equal(e.subject, "Case Status Update: Pat Mock (DOI 09/01/2026)");
  assert.match(e.body, /our mutual client Pat Mock \(DOB 05\/12\/1990, DOI 09\/01\/2026\)/);
  assert.match(e.body, /Thank you,\nMock Chiro$/);
}

// Never ordered = left out completely.
{
  const e = build({});
  assert.equal(e.sentences.xray, "");
  assert.equal(e.sentences.mri, "");
  assert.equal(e.sentences.specialist, "");
  assert.doesNotMatch(e.body, /X-ray|MRI|specialist/i);
  assert.doesNotMatch(e.body, /\n\n\n/);
}

// Completed, scheduled, facility.
{
  const e = build({
    xrayReferrals: [{ center: "Mock Imaging", sentDate: "11/01/2026", scheduledDate: "11/03/2026", doneDate: "11/03/2026" }],
    mriReferrals: [{ modalityLabel: "MRI", center: "Mock MRI", regions: ["Lumbar"], sentDate: "11/20/2026", scheduledDate: "12/12/2026" }],
    specialistReferrals: [{ specialist: "Dr. Mock (Ortho)", sentDate: "11/25/2026", scheduledDate: "11/30/2026", completedDate: "12/02/2026" }],
  });
  assert.equal(e.sentences.xray, "X-rays were completed on 11/03/2026 at Mock Imaging.");
  assert.equal(e.sentences.mri, "The Lumbar MRI is scheduled for 12/12/2026 at Mock MRI.");
  assert.equal(e.sentences.specialist, "The patient was referred to Dr. Mock (Ortho); the visit was scheduled for 11/30/2026 and completed on 12/02/2026.");
}

// Patient refused finishes the sentence (per referral, or the case-level box).
{
  const e = build({ xrayReferrals: [{ center: "Mock Imaging", sentDate: "11/01/2026", patientRefused: true }] });
  assert.equal(e.sentences.xray, "X-rays were sent to Mock Imaging; patient refused.");
  const c = build({}, settings, { mriCt: { patientRefused: true } });
  assert.equal(c.sentences.mri, "An MRI was recommended; patient refused.");
  const s = build({ specialistReferrals: [{ specialist: "Dr. Mock", sentDate: "11/25/2026", patientRefused: true }] });
  assert.equal(s.sentences.specialist, "The patient was referred to Dr. Mock; patient refused.");
}

// Prior/outside studies and "No X-Ray" are not ours to report.
{
  assert.equal(build({ xrayReferrals: [{ isPrior: true, doneDate: "01/01/2026" }] }).sentences.xray, "");
  assert.equal(build({ xrayReferrals: [{ doneDate: "11/03/2026" }] }, settings, { xray: { notNeeded: true } }).sentences.xray, "");
}

// Unticked items stay out; a group with nothing ticked stays out entirely.
{
  const off = normalizeAttorneyUpdateSettings({ include: { xrayFacility: false, mriScheduled: false, mriCompleted: false, mriFacility: false, nextAppointment: false } });
  const e = build({
    xrayReferrals: [{ center: "Mock Imaging", doneDate: "11/03/2026" }],
    mriReferrals: [{ center: "Mock MRI", doneDate: "11/10/2026" }],
  }, off);
  assert.equal(e.sentences.xray, "X-rays were completed on 11/03/2026.");
  assert.equal(e.sentences.mri, "");
  assert.equal(e.sentences.nextAppointment, "");
}

// Older charts with Case Flow dates only.
assert.equal(build({ matrix: { mriSent: "11/01/2026", mriDone: "11/15/2026" } }).sentences.mri, "The MRI was completed on 11/15/2026.");

// Template: a line whose fields are all empty disappears.
assert.equal(renderAttorneyUpdateTemplate("A\n\n{{XRAY_UPDATE}}\n\n{{MRI_UPDATE}}\n\nB", { MRI_UPDATE: "M." }), "A\n\nM.\n\nB");

assert.equal(renderAttorneyUpdateTemplate("A\n\n{{CASE_UPDATE}}\n\nB", { CASE_UPDATE: "X.\n\nM." }), "A\n\nX.\n\nM.\n\nB");

// mailto keeps line breaks and the address.
assert.equal(mailtoHref("a@b.com", { subject: "S 1", body: "x\ny" }), "mailto:a@b.com?subject=S%201&body=x%0D%0Ay");
assert.equal(mailtoHref("a@b.com"), "mailto:a@b.com");

// Last-sent log: newest per case wins; nothing dropped.
{
  const a = normalizeAttorneyUpdateLog({ p1: { sentAt: "2026-12-01T10:00:00Z" }, p2: { sentAt: "2026-12-02T10:00:00Z" } });
  const b = normalizeAttorneyUpdateLog({ p1: { sentAt: "2026-12-05T10:00:00Z" }, bad: { sentAt: "nope" } });
  const m = mergeAttorneyUpdateLogs(a, b);
  assert.equal(m.p1.sentAt, "2026-12-05T10:00:00Z");
  assert.equal(m.p2.sentAt, "2026-12-02T10:00:00Z");
  assert.equal(m.bad, undefined);
}

// One universal Send Update component, used on the case AND in Settings.
{
  const caseFile = readFileSync("src/components/patient-case-file.tsx", "utf8");
  const panel = readFileSync("src/components/attorney-update-settings-panel.tsx", "utf8");
  assert.match(caseFile, /<AttorneyUpdateButton/);
  assert.match(panel, /<AttorneyUpdateButton/);
  assert.doesNotMatch(panel, /mailtoHref|mailto:/, "the list must not build its own email button");
  const reg = readFileSync("src/lib/cloud-key-registry.ts", "utf8");
  assert.match(reg, /"casemate\.attorney-update-settings\.v1": "workspace"/);
  assert.match(reg, /"casemate\.attorney-update-log\.v1": "workspace"/);
}

console.log("attorney-update-email: ok");
