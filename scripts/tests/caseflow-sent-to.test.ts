/**
 * Case Flow "Specialist / Location" column (sentTo) + one row per open
 * specialist referral. Mock data only.
 * Run: npx tsx scripts/tests/caseflow-sent-to.test.ts
 */
import assert from "node:assert/strict";
import { buildFollowUpItems, specialistRowClearId } from "../../src/lib/follow-up-queue";
import type { PatientRecord } from "../../src/lib/mock-data";

const base = (id: string, extra: Partial<PatientRecord> = {}, matrix: PatientRecord["matrix"] = {}): PatientRecord => ({
  id,
  fullName: "Mock Patient " + id,
  dob: "01/01/1980",
  phone: "555-000-0000",
  attorney: "Mock Law",
  caseStatus: "Active" as PatientRecord["caseStatus"],
  dateOfLoss: "01/01/2026",
  lastUpdate: "2026-10-01",
  priority: "Normal" as PatientRecord["priority"],
  matrix: { initialExam: "01/05/2026", ...matrix },
  ...extra,
});
const rows = (p: PatientRecord, opts: Parameters<typeof buildFollowUpItems>[1] = {}) =>
  buildFollowUpItems([p], { clearedIds: new Set<string>(), ...opts });
const pick = (p: PatientRecord, category: string, opts: Parameters<typeof buildFollowUpItems>[1] = {}) =>
  rows(p, opts).filter((r) => r.category === category);

// --- sentTo: X-Ray waiting for report → center ---
const xray = base("x1", { xrayReferrals: [{ id: "xr1", center: "Demo X-Ray Center", sentDate: "11/02/2026" }] }, { xraySent: "11/02/2026" });
const xrayRows = pick(xray, "X-Ray");
assert.equal(xrayRows.length, 1);
assert.equal(xrayRows[0].stage, "Waiting for Report");
assert.equal(xrayRows[0].sentTo, "Demo X-Ray Center");

// --- sentTo: MRI appt not scheduled / report not received → center(s), unique ---
const mri = base("m1", { mriReferrals: [
  { id: "mr1", center: "Unique Diagnostic Center", sentDate: "11/02/2026" },
  { id: "mr2", center: "unique diagnostic center", sentDate: "11/02/2026" },
  { id: "mr3", center: "Second Imaging", sentDate: "11/02/2026" },
  { id: "mr4", center: "Refused Center", sentDate: "11/02/2026", patientRefused: true },
] }, { mriSent: "11/02/2026" });
const mriRows = pick(mri, "MRI / CT");
assert.equal(mriRows.length, 1);
assert.equal(mriRows[0].stage, "Appt Not Scheduled");
assert.equal(mriRows[0].sentTo, "Unique Diagnostic Center, Second Imaging");

const mriSched = base("m2", { mriReferrals: [{ id: "mr1", center: "Maple MRI", sentDate: "10/20/2026", scheduledDate: "11/10/2026" }] }, { mriSent: "10/20/2026", mriScheduled: "11/10/2026" });
const mriSchedRows = pick(mriSched, "MRI / CT");
assert.equal(mriSchedRows[0].stage, "Report Not Received");
assert.equal(mriSchedRows[0].sentTo, "Maple MRI");

// --- Needs Referral rows and Lien → "" ---
const needs = base("n1");
for (const r of rows(needs)) {
  if (r.stage === "Needs Referral" || r.category === "Lien / LOP" || r.category === "Initial Visit") {
    assert.equal(r.sentTo ?? "", "", r.category + " " + r.stage);
  }
}
assert.ok(pick(needs, "X-Ray").some((r) => r.stage === "Needs Referral"));

// --- Specialist: two specialists → two separate rows ---
const two = base("s1", { specialistReferrals: [
  { id: "sp-neuro", specialist: "Dr. Neuro (Neurology)", sentDate: "11/20/2026", scheduledDate: "", reportReceivedDate: "" },
  { id: "sp-pm", specialist: "Dr. Pain (PM)", sentDate: "11/25/2026", scheduledDate: "12/01/2026", reportReceivedDate: "" },
] }, { specialistSent: "11/25/2026", specialistScheduled: "12/01/2026" });
const twoRows = pick(two, "Specialist");
assert.equal(twoRows.length, 2, JSON.stringify(twoRows));
const neuro = twoRows.find((r) => r.sentTo === "Dr. Neuro (Neurology)");
const pm = twoRows.find((r) => r.sentTo === "Dr. Pain (PM)");
assert.ok(neuro && pm);
assert.equal(neuro!.stage, "Appt Not Scheduled");
assert.equal(neuro!.anchorDate, "11/20/2026");
assert.equal(pm!.stage, "Report Not Received");
assert.equal(pm!.anchorDate, "12/01/2026");
assert.notEqual(neuro!.id, pm!.id);
assert.equal(neuro!.clearId, specialistRowClearId("s1", "sp-neuro"));

// --- One specialist's received report does not hide the other ---
const oneDone = base("s2", { specialistReferrals: [
  { id: "sp-neuro", specialist: "Dr. Neuro (Neurology)", sentDate: "11/20/2026", scheduledDate: "" },
  { id: "sp-pm", specialist: "Dr. Pain (PM)", sentDate: "11/01/2026", scheduledDate: "11/10/2026", reportReceivedDate: "11/15/2026" },
] }, { specialistSent: "11/20/2026", specialistScheduled: "11/10/2026", specialistReport: "11/15/2026" });
const oneDoneRows = pick(oneDone, "Specialist").filter((r) => r.stage !== "Needs Referral");
assert.deepEqual(oneDoneRows.map((r) => [r.sentTo, r.stage]), [["Dr. Neuro (Neurology)", "Appt Not Scheduled"]]);

// Refused specialist entry is skipped.
const refused = base("s3", { specialistReferrals: [
  { id: "a", specialist: "Dr. A", sentDate: "11/20/2026" },
  { id: "b", specialist: "Dr. B", sentDate: "11/20/2026", patientRefused: true },
] }, { specialistSent: "11/20/2026" });
assert.deepEqual(pick(refused, "Specialist").filter((r) => r.stage !== "Needs Referral").map((r) => r.sentTo), ["Dr. A"]);

// Patient-level override still clears the whole patient.
assert.equal(pick(two, "Specialist", { followUpOverrides: { s1: { specialist: { patientRefused: false, completedPriorCare: false, notNeeded: true } } } as never }).length, 0);

// --- Clear task: per-specialist clear hides only that row; legacy clear hides all ---
const clearedOne = pick(two, "Specialist", { clearedIds: new Set([specialistRowClearId("s1", "sp-pm")]) });
assert.deepEqual(clearedOne.map((r) => r.sentTo), ["Dr. Neuro (Neurology)"]);
const clearedLegacy = pick(two, "Specialist", { clearedIds: new Set(["fu:s1|Specialist"]) });
assert.equal(clearedLegacy.length, 0);

// --- Pre-MRI specialist in flight + post-MRI Needs Referral still both appear ---
const preMri = base("s4", { specialistReferrals: [
  { id: "sp-neuro", specialist: "Dr. Neuro (Neurology)", sentDate: "11/20/2026" },
] }, { specialistSent: "11/20/2026", mriSent: "11/25/2026", mriDone: "12/01/2026", mriReceived: "12/02/2026" , mriReviewed: "12/03/2026" }, );
const preRows = pick({ ...preMri, mriReferrals: [{ id: "mr", center: "Maple MRI", sentDate: "11/25/2026" }] }, "Specialist", { specialistAppearWhen: "mri_reviewed" });
assert.ok(preRows.some((r) => r.stage === "Needs Referral"), JSON.stringify(preRows));
assert.ok(preRows.some((r) => r.stage === "Appt Not Scheduled" && r.sentTo === "Dr. Neuro (Neurology)"), JSON.stringify(preRows));

// --- Legacy specialist (matrix only, no structured entries) keeps one row ---
const legacy = base("s5", {}, { specialistSent: "11/20/2026" });
const legacyRows = pick(legacy, "Specialist");
assert.equal(legacyRows.length, 1);
assert.equal(legacyRows[0].id, "s5-specialist-scheduled");

console.log("caseflow sent-to + per-specialist rows OK");
