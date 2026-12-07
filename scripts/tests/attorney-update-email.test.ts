/**
 * Attorney case status update email: only filled-in items are written,
 * Patient Refused finishes the sentence, never-ordered items are left out,
 * and one shared Send Update component is used on the case and in Settings.
 * Mock data only.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  attorneyUpdateIncludeOptions,
  buildAttorneyUpdateEmail,
  getDefaultAttorneyUpdateSettings,
  mergeAttorneyUpdateLogs,
  normalizeAttorneyUpdateLog,
  normalizeAttorneyUpdateSettings,
  renderAttorneyUpdateTemplate,
  attorneyUpdateFieldLabels,
  findBrokenAttorneyUpdateTokens,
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

const T = "\t• ";

// Appointments: last attended and next booked; other patients ignored.
{
  const e = build({});
  assert.equal(e.sentences.lastAppointment, `${T}Last Appointment: 12/01/2026`);
  assert.equal(e.sentences.nextAppointment, `${T}Next Appointment: 12/10/2026`);
  assert.equal(e.subject, "Case Status Update: Pat Mock (DOI 09/01/2026)");
  assert.match(e.body, /our mutual client Pat Mock \(DOB 05\/12\/1990, DOI 09\/01\/2026\)/);
  assert.match(e.body, /\n\n\t• Last Appointment: 12\/01\/2026\n\t• Next Appointment: 12\/10\/2026\n\n/);
  assert.match(e.body, /Thank you,\nMock Chiro$/);
}

// Never ordered = left out completely.
{
  const e = build({});
  assert.equal(e.sentences.xray, "");
  assert.equal(e.sentences.mri, "");
  assert.equal(e.sentences.specialist, "");
  assert.doesNotMatch(e.body, /X-Ray|MRI|Specialist/);
  assert.doesNotMatch(e.body, /\n\n\n/);
}

// Completed, scheduled, facility, reviewed: one bullet each.
{
  const e = build({
    xrayReferrals: [{ center: "Mock Imaging", sentDate: "11/01/2026", scheduledDate: "11/03/2026", doneDate: "11/03/2026" }],
    mriReferrals: [{ modalityLabel: "MRI", center: "Mock MRI (Glendale)", regions: ["Lumbar"], sentDate: "11/20/2026", doneDate: "11/30/2026", reportReviewedDate: "12/01/2026" }],
    specialistReferrals: [{ specialist: "Dr. Mock (Ortho)", sentDate: "11/25/2026", scheduledDate: "12/12/2026" }],
  });
  assert.equal(e.sentences.xray, `${T}X-Ray: Mock Imaging, completed 11/03/2026`);
  assert.equal(e.sentences.mri, `${T}MRI (Lumbar): Mock MRI (Glendale), completed 11/30/2026, reviewed 12/01/2026`);
  assert.equal(e.sentences.specialist, `${T}Specialist: Dr. Mock (Ortho), scheduled 12/12/2026`);
  const caseUpdate = e.body.split("\n").filter((l) => l.startsWith(T));
  assert.equal(caseUpdate.length, 5, "one bullet per line");
}

// Patient refused (per referral, or the case-level box).
{
  assert.equal(build({ xrayReferrals: [{ center: "Mock Imaging", sentDate: "11/01/2026", patientRefused: true }] }).sentences.xray, `${T}X-Ray: Patient refused`);
  assert.equal(build({}, settings, { mriCt: { patientRefused: true } }).sentences.mri, `${T}MRI: Patient refused`);
  assert.equal(build({ specialistReferrals: [{ specialist: "Dr. Mock", sentDate: "11/25/2026", patientRefused: true }] }).sentences.specialist, `${T}Specialist: Patient refused`);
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
  assert.equal(e.sentences.xray, `${T}X-Ray: completed 11/03/2026`);
  assert.equal(e.sentences.mri, "");
  assert.equal(e.sentences.nextAppointment, "");
}

// Older charts with Case Flow dates only.
assert.equal(build({ matrix: { mriSent: "11/01/2026", mriDone: "11/15/2026" } }).sentences.mri, `${T}MRI: completed 11/15/2026`);

// Saved templates keep working: tokens are unchanged, only chip text changed.
assert.deepEqual(Object.keys(attorneyUpdateFieldLabels), ["CASE_UPDATE", "FULL_NAME", "FIRST_NAME", "LAST_NAME", "DOB", "INJURY_DATE", "ATTORNEY", "OFFICE_NAME", "TODAY", "LAST_APPOINTMENT", "NEXT_APPOINTMENT", "XRAY_UPDATE", "MRI_UPDATE", "SPECIALIST_UPDATE", "DISCHARGE_DATE", "RB_SENT"]);
assert.equal(attorneyUpdateFieldLabels.DISCHARGE_DATE, "Discharge Date");
assert.equal(attorneyUpdateFieldLabels.RB_SENT, "Report & Bill Sent");
assert.deepEqual(attorneyUpdateIncludeOptions.filter((o) => o.group === "Case & Billing").map((o) => o.label), ["Discharge Date", "Report & Bill Sent"]);

// Discharge Date (saved Discharge box, else latest attended Discharge visit)
// and Report & Bill Sent (R&B Sent date): "• Label: date" inside {{CASE_UPDATE}},
// own chips, left out when blank.
{
  const base = getDefaultAttorneyUpdateSettings();
  const p = { id: "d1", fullName: "Dishigrikyan, Mkrtich", dob: "12/24/1959", dateOfLoss: "04/04/2026", matrix: { discharge: "07/06/2026", rbSent: "2026-07-20" } };
  const appts = [
    { patientId: "d1", date: "2026-07-06", status: "Check Out", appointmentType: "Discharge" },
    { patientId: "d1", date: "2026-07-10", status: "Scheduled", appointmentType: "Discharge" },
  ];
  const e = buildAttorneyUpdateEmail({ patient: p, appointments: appts, settings: base, today: "2026-12-07" });
  assert.match(e.body, /\t• Last Appointment: 07\/06\/2026\n\t• Discharge Date: 07\/06\/2026\n\t• Report & Bill Sent: 07\/20\/2026/);
  const chip = buildAttorneyUpdateEmail({ patient: p, appointments: appts, settings: { ...base, bodyTemplate: "{{DISCHARGE_DATE}}\n{{RB_SENT}}" }, today: "2026-12-07" });
  assert.equal(chip.body, "\t• Discharge Date: 07/06/2026\n\t• Report & Bill Sent: 07/20/2026");
  // Derived from the attended Discharge visit when the box is blank; a Scheduled one never counts.
  const derived = buildAttorneyUpdateEmail({ patient: { ...p, matrix: {} }, appointments: appts, settings: base, today: "2026-12-07" });
  assert.match(derived.body, /\t• Discharge Date: 07\/06\/2026/);
  assert.doesNotMatch(derived.body, /Report & Bill Sent/);
  const scheduledOnly = buildAttorneyUpdateEmail({ patient: { ...p, matrix: {} }, appointments: [appts[1]], settings: base, today: "2026-12-07" });
  assert.doesNotMatch(scheduledOnly.body, /Discharge Date/);
  // Unchecked → left out.
  const off = normalizeAttorneyUpdateSettings({ include: { dischargeDate: false, rbSent: false } });
  const e2 = buildAttorneyUpdateEmail({ patient: p, appointments: appts, settings: off, today: "2026-12-07" });
  assert.doesNotMatch(e2.body, /Discharge Date|Report & Bill Sent/);
  // Saved settings from before these options existed → on by default.
  assert.equal(normalizeAttorneyUpdateSettings({ include: { mriFacility: false } }).include.dischargeDate, true);
}
assert.equal(attorneyUpdateFieldLabels.CASE_UPDATE, "All Updates");
assert.equal(attorneyUpdateFieldLabels.ATTORNEY, "Attorney / Firm");
assert.equal(attorneyUpdateFieldLabels.MRI_UPDATE, "MRI Update");

// Mike's damaged template: a missing "}}" and a bullet block mid-sentence never break the email.
{
  const s2 = { ...settings, bodyTemplate: "Hello,\n\nour mutual patient/{{CASE_UPDATE}}client {{FULL_NAME}}.\n\nThank you,\n{{OFFICE_NAME" };
  const e = build({ xrayReferrals: [{ patientRefused: true }] }, s2);
  assert.doesNotMatch(e.body, /\{\{|\}\}/);
  assert.match(e.body, /Thank you,\nMock Chiro$/);
  assert.match(e.body, /patient\/\n\t• Last Appointment: 12\/01\/2026\n/);
  assert.match(e.body, /\t• X-Ray: Patient refused\nclient Pat Mock\./);
  assert.deepEqual(findBrokenAttorneyUpdateTokens(s2.bodyTemplate), ["{{OFFICE_NAME (missing }})"]);
  assert.deepEqual(findBrokenAttorneyUpdateTokens("{{NOPE}} {{FULL_NAME}}"), ["{{NOPE}}"]);
  assert.equal(renderAttorneyUpdateTemplate("Hi {{NOPE}} {{FULL_NAM}}", { FULL_NAME: "Pat" }), "Hi  Pat");
}

// Template: a line whose fields are all empty disappears.
assert.equal(renderAttorneyUpdateTemplate("A\n\n{{XRAY_UPDATE}}\n\n{{MRI_UPDATE}}\n\nB", { MRI_UPDATE: "M." }), "A\n\nM.\n\nB");

assert.equal(renderAttorneyUpdateTemplate("A\n\n{{CASE_UPDATE}}\n\nB", { CASE_UPDATE: "\t• X: 1\n\t• M: 2" }), "A\n\n\t• X: 1\n\t• M: 2\n\nB");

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
