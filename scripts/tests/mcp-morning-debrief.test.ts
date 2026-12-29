/**
 * goat_morning_debrief (read-only): Case Review from office Case Flow rules,
 * Appointment Check, New Patient Intake in its own section, compact text.
 * GEN-08. Made-up fixtures only.
 * Run: npx tsx scripts/tests/mcp-morning-debrief.test.ts
 */
import assert from "node:assert/strict";
import { resolveSession, type McpCaller } from "../../src/lib/mcp/session";
import type { AppointmentRowLite, AuditRowInput, EncounterRowLite, McpBackend, McpReader, McpUser, PatientRowLite } from "../../src/lib/mcp/reader";
import { registeredTools, runTool } from "../../src/lib/mcp/server";
import { morningDebriefTool, reExamTimingFor } from "../../src/lib/mcp/tools/morning-debrief-tool";
import { caseFlowTool } from "../../src/lib/mcp/tools/case-flow-tool";
import { dailyBriefingTool } from "../../src/lib/mcp/tools/office-tools";
import { KEYS } from "../../src/lib/mcp/records";
import type { ToolDef } from "../../src/lib/mcp/tools/shared";

const OWNER = "11111111-1111-4111-8111-111111111111";
const STAFF = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-16T20:00:00Z"); // 12:00 PM Los Angeles, 12/16/2026
const TODAY = "2026-12-16";
/** Case Flow MRI appear days use the server's local today (same as the screen). */
function localIso(daysAgo = 0): string {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() - daysAgo);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const MRI_WAIT_ISO = localIso(10);
const MRI_WAIT_US = `${MRI_WAIT_ISO.slice(5, 7)}/${MRI_WAIT_ISO.slice(8, 10)}/${MRI_WAIT_ISO.slice(0, 4)}`;

function pat(id: string, full: string, extra: Partial<PatientRowLite> = {}): PatientRowLite {
  return {
    id, full_name: full, dob: "01/02/1990", sex: null, phone: "(555) 010-0000", email: null, address: null,
    attorney: "Lantern Law", case_status: "Active", date_of_loss: "10/01/2026", matrix: { initialExam: "10/05/2026" },
    alerts: null, is_cash_patient: false, location_id: null, related_cases: null, ...extra,
  };
}

const patients: PatientRowLite[] = [
  pat("mri-up", "Quill, Rosa", { matrix: { initialExam: "11/10/2026" } }),
  pat("mri-past", "Quill, Ronan", { matrix: { initialExam: "11/01/2026", reExam1: "12/01/2026" } }),
  pat("mri-none", "Ember, Tobin", { matrix: { initialExam: "11/05/2026" } }),
  pat("mri-wait", "Fable, Nikolay", { matrix: { initialExam: MRI_WAIT_US } }),
  pat("xray", "Grove, Mira", {
    matrix: { initialExam: "10/05/2026", xraySent: "2026-12-01" },
    xray_referrals: [{ center: "Cedar Imaging", regions: ["C-Spine"], sentDate: "12/01/2026" }],
  }),
  pat("spec", "Harbor, Juno", {
    matrix: { initialExam: "10/05/2026", mriSent: "2026-10-10", mriScheduled: "2026-10-15", mriDone: "2026-10-15", mriReceived: "2026-10-20", mriReviewed: "2026-10-22", specialistSent: "2026-11-20" },
    mri_referrals: [{ center: "Maple MRI", regions: ["L-Spine"], sentDate: "10/10/2026", scheduledDate: "10/15/2026", doneDate: "10/15/2026", reportReceivedDate: "10/20/2026", reportReviewedDate: "10/22/2026" }],
    specialist_referrals: [{ specialist: "Dr. Pell", sentDate: "11/20/2026" }],
  }),
  pat("lien", "Paper, Only", {
    matrix: { initialExam: "10/05/2026", lien: "Pending", mriReviewed: "10/22/2026", xrayReviewed: "10/12/2026", specialistReport: "11/01/2026" },
    mri_referrals: [{ center: "Maple MRI", regions: ["L-Spine"], sentDate: "10/10/2026", scheduledDate: "10/15/2026", doneDate: "10/15/2026", reportReceivedDate: "10/20/2026", reportReviewedDate: "10/22/2026" }],
    xray_referrals: [{ center: "Cedar Imaging", regions: ["C-Spine"], sentDate: "10/06/2026", doneDate: "10/09/2026", reportReceivedDate: "10/12/2026", reportReviewedDate: "10/12/2026" }],
    specialist_referrals: [{ specialist: "Dr. Pell", sentDate: "10/25/2026", scheduledDate: "10/28/2026", reportReceivedDate: "11/01/2026" }],
  }),
  pat("intake", "Gale, Ivy", { attorney: "Lantern Law", date_of_loss: "12/01/2026", matrix: {} }),
  pat("intake-later", "Later, Nell", { attorney: "Lantern Law", date_of_loss: "12/01/2026", matrix: {} }),
  pat("closed", "Closed, Subpoena", { case_status: "Subpoena", matrix: { initialExam: "08/01/2026" } }),
  pat("closed-idle", "Closed, Idle", { case_status: "Subpoena", matrix: {} }),
  pat("idle", "Idle, Pat", {
    matrix: { initialExam: "10/05/2026", mriReviewed: "10/22/2026", xrayReviewed: "10/12/2026", specialistReport: "11/01/2026", lien: "Received" },
    mri_referrals: [{ center: "Maple MRI", regions: ["L-Spine"], sentDate: "10/10/2026", scheduledDate: "10/15/2026", doneDate: "10/15/2026", reportReceivedDate: "10/20/2026", reportReviewedDate: "10/22/2026" }],
    xray_referrals: [{ center: "Cedar Imaging", regions: ["C-Spine"], sentDate: "10/06/2026", doneDate: "10/09/2026", reportReceivedDate: "10/12/2026", reportReviewedDate: "10/12/2026" }],
    specialist_referrals: [{ specialist: "Dr. Pell", sentDate: "10/25/2026", scheduledDate: "10/28/2026", reportReceivedDate: "11/01/2026" }],
  }),
];

function ap(id: string, pid: string, date: string, status: string, type: string): AppointmentRowLite {
  const p = patients.find((x) => x.id === pid);
  return { id, patient_id: pid, patient_name: p?.full_name ?? "", provider: "Dr. Wren", location: "", appointment_type: type, room: "", date, start_time: "09:00", duration_min: 30, status };
}

const appts: AppointmentRowLite[] = [
  ap("n1", "mri-up", "2026-11-10", "Checked Out", "Personal Injury New Patient"),
  ap("r1", "mri-up", "2026-12-20", "Scheduled", "Personal Injury Re-Exam"),
  ap("n2", "mri-past", "2026-11-01", "Checked Out", "Personal Injury New Patient"),
  ap("r2", "mri-past", "2026-12-01", "Checked Out", "Personal Injury Re-Exam"),
  ap("n3", "mri-none", "2026-11-05", "Checked Out", "Personal Injury New Patient"),
  ap("n4", "mri-wait", MRI_WAIT_ISO, "Checked Out", "Personal Injury New Patient"),
  ap("n5", "xray", "2026-10-05", "Checked Out", "Personal Injury New Patient"),
  ap("n6", "spec", "2026-10-05", "Checked Out", "Personal Injury New Patient"),
  ap("n7", "lien", "2026-10-05", "Checked Out", "Personal Injury New Patient"),
  ap("n8", "intake", "2026-12-16", "Scheduled", "Personal Injury New Patient"),
  ap("n8b", "intake-later", "2026-12-28", "Scheduled", "Personal Injury New Patient"),
  ap("n9", "closed", "2026-08-01", "Checked Out", "Personal Injury New Patient"),
  ap("n10", "idle", "2026-10-05", "Checked Out", "Personal Injury New Patient"),
  ap("n11", "idle", "2026-12-10", "Checked Out", "Personal Injury Office Visit"),
];

const kv: Record<string, unknown> = {
  "casemate.office-settings.v1": { officeName: "Test Office" },
  "casemate.mcp-connector.v1": { enabled: true, timezone: "America/Los_Angeles" },
  "casemate.case-statuses.v1": { statuses: [{ name: "Active" }, { name: "Subpoena", isCaseClosed: true }, { name: "RedReq", isCaseClosed: true }] },
  [KEYS.dashboard]: {
    patientFollowUp: {
      mriAppearMode: "days_from_initial",
      mriAppearDays: 25,
      specialistAppearWhen: "mri_reviewed",
    },
  },
};

const audit: AuditRowInput[] = [];
const writes: string[] = [];
let appointmentsOk = true;
const members: Record<string, { workspace_owner_id: string; label: string; permissions: unknown } | null> = {
  [OWNER]: null,
  [STAFF]: { workspace_owner_id: OWNER, label: "Staff", permissions: { roleTier: "staff" } },
};
const backend: McpBackend = {
  getUser: async (t) => (t === "tok" ? ({ id: OWNER, email: "o@example.test", email_confirmed_at: "2026-01-01" } as McpUser) : t === "tok-staff" ? ({ id: STAFF, email: "s@example.test", email_confirmed_at: "2026-01-01" } as McpUser) : null),
  readerFor: () =>
    new Proxy({
      memberRow: async (uid: string) => ({ ok: true as const, data: members[uid] ?? null }),
      profile: async () => ({ ok: true as const, data: { approval_status: "approved", is_admin: false } }),
      kv: async (_w: string, keys: string[]) => ({ ok: true as const, data: new Map(keys.filter((k) => k in kv).map((k) => [k, kv[k]])) }),
      patients: async () => ({ ok: true as const, data: patients }),
      appointments: async () => (appointmentsOk ? { ok: true as const, data: appts } : { ok: false as const, error: "no schedule" }),
      encounters: async () => ({ ok: true as const, data: [] as EncounterRowLite[] }),
      files: async () => ({ ok: true as const, data: [] }),
      encounterNotesForPatient: async () => ({ ok: true as const, data: [] }),
      encounterNoteById: async () => ({ ok: true as const, data: null }),
    } as unknown as McpReader, {
      get(t, prop) {
        if (!(prop in t)) writes.push(String(prop));
        return (t as unknown as Record<string | symbol, unknown>)[prop];
      },
    }) as McpReader,
  auditFor: () => ({ append: async (r: AuditRowInput) => (audit.push(r), true) }),
  writerFor: () => new Proxy({}, { get: (_t, p) => (writes.push("writer." + String(p)), async () => ({ ok: false })) }) as never,
};

let pass = 0;
const tests: Array<[string, () => unknown]> = [];
const test = (n: string, f: () => unknown) => tests.push([n, f]);
type Loose = Record<string, any>;

async function caller(token = "tok"): Promise<McpCaller> {
  const r = await resolveSession(token, backend, { demoOnly: false });
  assert.ok(r.ok, !r.ok ? r.message : "");
  return (r as { ok: true; caller: McpCaller }).caller;
}
async function run(tool: unknown, c: McpCaller, args: unknown = {}): Promise<Loose> {
  const r = await runTool(tool as ToolDef, c, args, NOW);
  assert.ok(r.ok, `refused: ${!r.ok ? r.refusal : ""}`);
  return (r as { ok: true; data: Loose }).data;
}

test("registered as a read tool", () => {
  const names = registeredTools({ writesEnabled: false }).map((t) => t.name);
  assert.ok(names.includes("goat_morning_debrief"));
  assert.equal(morningDebriefTool.kind, "read");
});

test("GEN-08 Case Review: X-Ray, MRI / CT, Specialist only; intake, closed, Lien left out", async () => {
  const d = await run(morningDebriefTool, await caller());
  const cats = d.case_review.categories.map((c: Loose) => c.category);
  assert.ok(cats.every((c: string) => ["X-Ray", "MRI / CT", "Specialist"].includes(c)));
  assert.ok(!d.case_review.categories.some((c: Loose) => c.category === "Lien / LOP" || c.category === "Initial Visit"));
  assert.ok(!JSON.stringify(d.case_review).includes("Gale, Ivy") && !JSON.stringify(d.case_review).includes("Ivy Gale"));
  assert.ok(!JSON.stringify(d.case_review).includes("Subpoena"));
  const mri = d.case_review.categories.find((c: Loose) => c.category === "MRI / CT");
  assert.ok(mri);
  const needs = mri.needs.find((n: Loose) => n.needs === "Needs Referral");
  assert.ok(needs);
  const ids = needs.rows.map((r: Loose) => r.patient_id).sort();
  assert.deepEqual(ids, ["mri-none", "mri-past", "mri-up", "xray"]);
  assert.ok(!ids.includes("mri-wait"), "saved MRI setting of 25 days hides a 10-day case");
  const up = needs.rows.find((r: Loose) => r.patient_id === "mri-up");
  assert.equal(up.re_exam_timing, "upcoming");
  assert.equal(up.re_exam_date, "12/20/2026");
  assert.equal(up.initial_exam_date, "11/10/2026");
  assert.equal(up.days_since_initial_exam, 36);
  const past = needs.rows.find((r: Loose) => r.patient_id === "mri-past");
  assert.equal(past.re_exam_timing, "past");
  assert.match(past.re_exam_label, /Past/);
  const none = needs.rows.find((r: Loose) => r.patient_id === "mri-none");
  assert.equal(none.re_exam_label, "No Re-Exam Scheduled");
  const xray = d.case_review.categories.find((c: Loose) => c.category === "X-Ray");
  assert.ok(xray.needs.some((n: Loose) => n.rows.some((r: Loose) => r.sent_to === "Cedar Imaging")));
  assert.equal(d.case_review.unique_patients, new Set(d.case_review.categories.flatMap((c: Loose) => c.needs.flatMap((n: Loose) => n.rows.map((r: Loose) => r.patient_id)))).size);
});

test("Appointment Check keeps intake out of the other groups and lists New Patient Intake separately", async () => {
  const d = await run(morningDebriefTool, await caller());
  const bookedIds = [...d.appointment_check.no_appointments_booked, ...d.appointment_check.running_out_this_week].map((r: Loose) => r.patient_id);
  assert.ok(!bookedIds.includes("intake"));
  assert.ok(d.new_patient_intake.patients.some((p: Loose) => p.patient_id === "intake"), "intake patient running out this week");
  assert.equal(d.new_patient_intake.patients.filter((p: Loose) => p.patient_id === "intake").length, 1);
  assert.ok(!d.new_patient_intake.patients.some((p: Loose) => p.patient_id === "intake-later"), "intake with a later booking stays out");
  assert.ok(!d.new_patient_intake.patients.some((p: Loose) => p.patient_id === "closed" || p.patient_id === "closed-idle"), "closed cases cannot land in New Patient Intake");
  assert.ok(!bookedIds.includes("closed-idle"));
  assert.ok(d.appointment_check.no_appointments_booked.some((r: Loose) => r.patient_id === "idle"), "active patient with no future visits");
  const brief = await run(dailyBriefingTool, await caller());
  for (const row of [...d.appointment_check.no_appointments_booked, ...d.appointment_check.running_out_this_week, ...d.new_patient_intake.patients]) {
    assert.match(brief.appointment_check, new RegExp(row.patient.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
});

test("text debrief is compact and uses G.O.A.T. Title Case labels", async () => {
  const d = await run(morningDebriefTool, await caller());
  assert.match(d.text, /^Morning Debrief — Wednesday, 12\/16\/2026/);
  assert.match(d.text, /Case Review — \d+ Patients?\n/);
  assert.doesNotMatch(d.text, /Case Review — .*\(.*Rows\)/);
  assert.match(d.text, /Appointment Check/);
  assert.match(d.text, /New Patient Intake/);
  assert.match(d.text, /No Re-Exam Scheduled/);
  assert.match(d.text, /Rosa Quill · Stale/);
  assert.doesNotMatch(d.text, /100126/);
  assert.doesNotMatch(d.text, /Initial Exam/);
  assert.doesNotMatch(d.text, /^the office$/m);
  assert.doesNotMatch(d.text, /\bGOAT\b/);
  assert.doesNotMatch(d.text, /Lien \/ LOP/);
  assert.doesNotMatch(d.text, /Initial Visit/);
  const mri = d.case_review.categories.find((c: Loose) => c.category === "MRI / CT");
  assert.ok(mri.needs[0].rows[0].case_number);
  assert.ok(mri.needs[0].rows[0].needs);
  assert.ok(mri.needs[0].rows[0].initial_exam_date);
});

test("missing schedule says Appointment Check is unavailable", async () => {
  appointmentsOk = false;
  try {
    const d = await run(morningDebriefTool, await caller());
    assert.equal(d.schedule_known, false);
    assert.equal(d.appointment_check.available, false);
    assert.match(d.text, /Appointment Check is unavailable/);
    assert.doesNotMatch(d.text, /No Appointments Booked \(0\)/);
  } finally {
    appointmentsOk = true;
  }
});

test("goat_case_flow and goat_daily_briefing share the same Case Review exclusions", async () => {
  const c = await caller();
  const flow = await run(caseFlowTool, c, {});
  assert.ok(!flow.rows.some((r: Loose) => r.patient_id === "intake" || r.patient_id === "closed"));
  assert.ok(flow.rows.some((r: Loose) => r.category === "Lien / LOP"), "Lien stays on goat_case_flow");
  assert.equal(flow.count, new Set(flow.rows.map((r: Loose) => r.patient_id)).size);
  const brief = await run(dailyBriefingTool, c, {});
  assert.doesNotMatch(brief.case_review, /Ivy Gale/);
  assert.doesNotMatch(brief.case_review, /Closed, Subpoena|Subpoena Closed/);
});

test("reExamTimingFor prefers the next booked Re-Exam, then past, then none", () => {
  const p = patients.find((x) => x.id === "mri-up")!;
  assert.equal(reExamTimingFor(p, appts, TODAY).re_exam_timing, "upcoming");
  assert.equal(reExamTimingFor(patients.find((x) => x.id === "mri-none")!, appts, TODAY).re_exam_label, "No Re-Exam Scheduled");
});

test("staff refused; read-only; logged", async () => {
  const staff = await runTool(morningDebriefTool as unknown as ToolDef, await caller("tok-staff"), {}, NOW);
  assert.equal(staff.ok, false);
  assert.deepEqual(writes, []);
  assert.ok(audit.some((a) => a.action === "connector.goat_morning_debrief"));
});

(async () => {
  let fail = 0;
  for (const [n, f] of tests) {
    try {
      await f();
      pass++;
      console.log("ok  " + n);
    } catch (e) {
      fail++;
      console.log("FAIL " + n + "\n", e);
    }
  }
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
