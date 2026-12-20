/**
 * G.O.A.T.+ fast phone-call lookups (read-only): goat_patient_snapshot as the
 * one-call lookup, Checked In counted as attended, goat_visits summary,
 * goat_case_flow attorney / referred_to filters, goat_schedule_day next_up.
 * Made-up fixtures only. Run: npx tsx scripts/tests/mcp-fast-phone-lookups.test.ts
 */
import assert from "node:assert/strict";
import { resolveSession, type McpCaller } from "../../src/lib/mcp/session";
import type { AppointmentRowLite, AuditRowInput, EncounterNoteTextRow, EncounterRowLite, FileRowLite, McpBackend, McpReader, McpUser, PatientRowLite } from "../../src/lib/mcp/reader";
import { runTool } from "../../src/lib/mcp/server";
import { patientSnapshotTool } from "../../src/lib/mcp/tools/snapshot-tool";
import { visitsTool, scheduleDayTool } from "../../src/lib/mcp/tools/read-tools";
import { caseReadTool } from "../../src/lib/mcp/tools/case-tools";
import { caseFlowTool } from "../../src/lib/mcp/tools/case-flow-tool";
import { KEYS } from "../../src/lib/mcp/records";
import type { ToolDef } from "../../src/lib/mcp/tools/shared";

const OWNER = "11111111-1111-4111-8111-111111111111";
const STAFF = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-16T20:00:00Z"); // 12:00 PM Los Angeles
const TODAY = "2026-12-16";
void TODAY;

function pat(id: string, full: string, extra: Partial<PatientRowLite> = {}): PatientRowLite {
  return {
    id, full_name: full, dob: "01/02/1990", sex: "Male", phone: "(555) 010-0000", email: null, address: null,
    attorney: "Lantern Law", case_status: "Active", date_of_loss: "10/01/2026", matrix: { initialExam: "10/05/2026" },
    alerts: null, is_cash_patient: false, location_id: null, related_cases: null, ...extra,
  };
}
const patients: PatientRowLite[] = [
  pat("r1", "Lazo, Rudy", {
    attorney: "Minasian Law Firm",
    matrix: { initialExam: "10/05/2026", lien: "Lien signed 10/06/2026", rbSent: "", priorCare: "None", mriSent: "2026-10-20", specialistSent: "2026-11-20" },
    mri_referrals: [{ center: "Insight Imaging", regions: ["L-Spine"], sentDate: "10/20/2026", scheduledDate: "11/10/2026" }],
    specialist_referrals: [{ specialist: "Dr. Armen Haroutunian", sentDate: "11/20/2026" }],
  }),
  pat("r2", "Minasian, Andre", { attorney: "Minasian Law Firm", matrix: { initialExam: "10/05/2026", discharge: "12/01/2026" } }),
  pat("r3", "Other, Otto", { attorney: "Lantern Law" }),
];
function ap(id: string, pid: string, date: string, time: string, status: string, type = "Treatment"): AppointmentRowLite {
  const p = patients.find((x) => x.id === pid);
  return { id, patient_id: pid, patient_name: p?.full_name ?? "", provider: "Dr. Wren", location: "", appointment_type: type, room: "", date, start_time: time, duration_min: 30, status };
}
const appts: AppointmentRowLite[] = [
  ap("a1", "r1", "2026-10-05", "09:00", "Checked In", "Personal Injury New Patient"),
  ap("a2", "r1", "2026-10-07", "09:00", "Checked In"),
  ap("a3", "r1", "2026-10-09", "09:00", "Checked Out"),
  ap("a4", "r1", "2026-10-12", "09:00", "No Show"),
  ap("a5", "r1", "2026-10-14", "09:00", "Canceled"),
  ap("a6", "r1", "2026-12-10", "09:00", "Scheduled"), // past, never checked in
  ap("a7", "r1", "2026-12-16", "14:00", "Scheduled"),
  ap("a8", "r1", "2026-12-18", "10:00", "Scheduled"),
  ap("a9", "r2", "2026-12-16", "09:00", "Checked In"),
  ap("a10", "r3", "2026-12-16", "15:30", "Scheduled"),
  // saved without a patient id: matched by name
  { ...ap("a11", "r1", "2026-10-16", "09:00", "Checked In"), patient_id: "" },
];
const noteRows: EncounterNoteTextRow[] = [
  { id: "e1", patient_id: "r1", patient_name: "Lazo, Rudy", provider: "Dr. Wren", appointment_type: "Personal Injury New Patient", encounter_date: "10/05/2026", start_time: "09:00", diagnoses: [{ code: "M54.5", description: "Low back pain" }], charges: [{ unitPrice: 250, units: 1 }], signed: true, signed_at: null, soap: { objective: "<p><u>Chief Complaints</u></p><p>neck, low back</p>" } },
];
const encounters: EncounterRowLite[] = noteRows.map((n) => ({ id: n.id, patient_id: n.patient_id, patient_name: n.patient_name, provider: n.provider, appointment_type: n.appointment_type, encounter_date: n.encounter_date, start_time: n.start_time ?? "", diagnoses: n.diagnoses ?? null, charges: n.charges ?? null, signed: n.signed, signed_at: n.signed_at }));
const fileRows: FileRowLite[] = [
  { id: "f1", folder_id: "fold-r1", name: "MRI Report.pdf", mime_type: "application/pdf", size_bytes: 2048, deleted: false, created_at_record: "2026-11-12T10:00:00Z" },
  { id: "f2", folder_id: "fold-r2", name: "Other.pdf", mime_type: "application/pdf", size_bytes: 2048, deleted: false, created_at_record: "2026-11-12T10:00:00Z" },
];
const kv: Record<string, unknown> = {
  "casemate.office-settings.v1": { officeName: "Test Office" },
  "casemate.mcp-connector.v1": { enabled: true, timezone: "America/Los_Angeles" },
  [KEYS.files]: { folders: [{ id: "fold-r1", name: "Lazo, Rudy", parentId: "", patientId: "r1" }, { id: "fold-r2", name: "Minasian, Andre", parentId: "", patientId: "r2" }] },
  [KEYS.caseNotes]: [{ id: "n1", patientId: "r1", text: "Attorney called", date: "2026-12-01", author: "Front Desk", updatedAt: "" }, { id: "n2", patientId: "r1", text: "MRI scheduled", date: "2026-12-05", author: "Front Desk", updatedAt: "" }],
  [KEYS.billing]: {},
};
const members: Record<string, { workspace_owner_id: string; label: string; permissions: unknown } | null> = {
  [OWNER]: null,
  [STAFF]: { workspace_owner_id: OWNER, label: "Staff", permissions: { roleTier: "staff", hiddenSections: ["patientFiles", "notes", "additionalDetails"] } },
};

const calls: string[] = [];
const apptRanges: Record<string, unknown>[] = [];
function backend(): McpBackend {
  return {
    getUser: async (t) => (t === "owner" ? ({ id: OWNER, email: "o@example.test", email_confirmed_at: "2026-01-01" } as McpUser) : t === "staff" ? ({ id: STAFF, email: "s@example.test", email_confirmed_at: "2026-01-01" } as McpUser) : null),
    readerFor: () =>
      ({
        memberRow: async (u: string) => ({ ok: true as const, data: members[u] ?? null }),
        profile: async () => ({ ok: true as const, data: { approval_status: "approved", is_admin: false } }),
        kv: async (_w: string, keys: string[]) => { calls.push("kv"); return { ok: true as const, data: new Map(keys.filter((k) => k in kv).map((k) => [k, kv[k]])) }; },
        patients: async () => { calls.push("patients"); return { ok: true as const, data: patients }; },
        appointments: async (_w: string, range: { from?: string; to?: string; patientIds?: string[]; includeUnlinked?: boolean }) => {
          calls.push("appointments");
          apptRanges.push({ ...range });
          return {
            ok: true as const,
            data: appts.filter((a) => (!range.from || a.date >= range.from) && (!range.to || a.date <= range.to) && (!range.patientIds || range.patientIds.includes(a.patient_id) || (range.includeUnlinked === true && !a.patient_id))),
          };
        },
        encounters: async (_w: string, range: { patientIds?: string[] }) => { calls.push("encounters"); return { ok: true as const, data: encounters.filter((e) => !range.patientIds || range.patientIds.includes(e.patient_id)) }; },
        files: async () => { calls.push("files"); return { ok: true as const, data: fileRows }; },
        encounterNotesForPatient: async (_w: string, pid: string) => { calls.push("notes"); return { ok: true as const, data: noteRows.filter((n) => n.patient_id === pid) }; },
        encounterNoteById: async () => ({ ok: true as const, data: null }),
      }) as unknown as McpReader,
    auditFor: () => ({ append: async () => true }),
    writerFor: () => ({}) as never,
  };
}
async function caller(tok = "owner"): Promise<McpCaller> {
  const r = await resolveSession(tok, backend(), { demoOnly: false });
  assert.ok(r.ok, !r.ok ? r.message : "");
  return (r as { ok: true; caller: McpCaller }).caller;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = Record<string, any>;
async function run(tool: unknown, c: McpCaller, args: unknown): Promise<Loose> {
  const r = await runTool(tool as ToolDef, c, args, NOW);
  assert.ok(r.ok, `refused: ${!r.ok ? r.refusal : ""}`);
  return (r as { ok: true; data: Loose }).data;
}

let pass = 0, fail = 0;
const tests: Array<[string, () => unknown]> = [];
const test = (n: string, f: () => unknown) => tests.push([n, f]);

test("snapshot: visit counts treat Checked In as attended, kept separate from Checked Out", async () => {
  const d = await run(patientSnapshotTool, await caller(), { patient: "Rudy Lazo" });
  const c = d.visits.counts;
  assert.equal(d.visits.available, true);
  assert.equal(c.checked_in, 3, "two linked + one unlinked checked-in visit");
  assert.equal(c.checked_out, 1);
  assert.equal(c.attended, 4);
  assert.equal(c.upcoming, 2);
  assert.equal(c.never_checked_in, 1);
  assert.equal(c.no_show, 1);
  assert.equal(c.canceled, 1);
  assert.equal(c.total_non_canceled, 8);
  assert.equal(d.visits.last_attended.date, "10/16/2026");
  assert.equal(d.visits.last_checked_out.date, "10/09/2026");
  assert.equal(d.appointments.last_checked_out.date, "10/09/2026", "backwards compatible");
  assert.equal(d.appointments.last_attended.date, "10/16/2026");
  assert.equal(d.visits.next_scheduled.date, "12/16/2026");
  assert.deepEqual(d.visits.upcoming_list.map((v: Loose) => v.date), ["12/16/2026", "12/18/2026"]);
});

test("snapshot: referrals, files, notes, case flow, to-dos, details in the same call", async () => {
  const d = await run(patientSnapshotTool, await caller(), { patient: "r1" });
  assert.equal(d.imaging_and_specialists.mri_ct[0].center, "Insight Imaging");
  assert.equal(d.imaging_and_specialists.specialists[0].name, "Dr. Armen Haroutunian");
  assert.equal(d.patient_files.available, true);
  assert.deepEqual(d.patient_files.files.map((f: Loose) => f.name), ["MRI Report.pdf"]);
  assert.equal(d.general_notes.count, 2);
  assert.equal(d.general_notes.newest_first[0].text, "MRI scheduled");
  assert.ok(Array.isArray(d.case_flow));
  assert.ok(Array.isArray(d.todos.open));
  assert.equal(d.details.lien, "Lien signed 10/06/2026");
  assert.equal(d.details.prior_care, "None");
  assert.ok("review" in d.details && "discharge" in d.details && "rb_sent" in d.details);
  assert.equal(d.encounters.count, 1);
  assert.equal(d.encounters.list[0].diagnoses[0].code, "M54.5");
  assert.equal(d.chief_complaints.found, true);
  assert.equal(d.billing_summary.available, true);
  assert.equal(d.billing_summary.total_billed, "$250.00");
});

test("snapshot: details discharge falls back to the Discharge box like goat_case_read", async () => {
  const c = await caller();
  const s = await run(patientSnapshotTool, c, { patient: "r2" });
  const r = await run(caseReadTool, c, { patient: "r2" });
  assert.equal(s.details.discharge, r.details.discharge);
  assert.equal(s.details.discharge, "12/01/2026");
});

test("snapshot: imaging matches goat_case_read exactly", async () => {
  const c = await caller();
  const s = await run(patientSnapshotTool, c, { patient: "r1" });
  const r = await run(caseReadTool, c, { patient: "r1" });
  assert.deepEqual(s.imaging_and_specialists, r.imaging_and_specialists);
  assert.deepEqual(s.todos, r.todos);
});

test("snapshot: the patient's encounters are read once", async () => {
  const c = await caller();
  calls.length = 0;
  await run(patientSnapshotTool, c, { patient: "r1" });
  assert.equal(calls.filter((x) => x === "notes").length, 1);
  assert.equal(calls.filter((x) => x === "encounters").length, 0, "no second encounter list read");
  assert.equal(calls.filter((x) => x === "patients").length, 1, "patient list read once");
  assert.equal(calls.filter((x) => x === "appointments").length, 1);
});

test("goat_case_read: reads only this patient's visits (plus unlinked), not the whole schedule", async () => {
  const c = await caller();
  apptRanges.length = 0;
  await run(caseReadTool, c, { patient: "r1" });
  assert.equal(apptRanges.length, 1);
  assert.deepEqual(apptRanges[0].patientIds, ["r1"]);
  assert.equal(apptRanges[0].includeUnlinked, true);
});

test("role hiding: staff with hidden Patient Files / Notes sees neither", async () => {
  const d = await run(patientSnapshotTool, await caller("staff"), { patient: "r1" });
  assert.equal(d.patient_files.available, false);
  assert.equal(d.general_notes.available, false);
  assert.equal(d.billing_summary.available, false, "staff can't see billing");
});

test("goat_visits: completed, last and summary count Checked In as attended", async () => {
  const c = await caller();
  const done = await run(visitsTool, c, { patient: "r1", kind: "completed" });
  assert.equal(done.count, 4);
  assert.equal(done.checked_in, 3);
  assert.equal(done.checked_out, 1);
  const last = await run(visitsTool, c, { patient: "r1", kind: "last" });
  assert.equal(last.visit.date, "10/16/2026");
  const sum = await run(visitsTool, c, { patient: "r1", kind: "summary" });
  assert.equal(sum.counts.attended, 4);
  assert.equal(sum.counts.upcoming, 2);
  assert.equal(sum.upcoming_list.length, 2);
  assert.equal(sum.last_attended.date, "10/16/2026");
});

test("goat_case_flow: sent_to on rows, attorney and referred_to filters, per-patient summary", async () => {
  const c = await caller();
  const all = await run(caseFlowTool, c, {});
  assert.ok(all.rows.every((r: Loose) => "sent_to" in r));
  assert.equal(all.patients, undefined, "no summary without a group filter");
  const byAtty = await run(caseFlowTool, c, { attorney: "minasian law" });
  assert.ok(byAtty.rows.length > 0);
  assert.ok(byAtty.rows.every((r: Loose) => /minasian/i.test(r.attorney)));
  assert.ok(Array.isArray(byAtty.patients) && byAtty.patients.length > 0);
  for (const p of byAtty.patients) assert.ok("attended_visits" in p && "discharge" in p && "rb_sent" in p && "status" in p);
  const rudy = byAtty.patients.find((p: Loose) => p.patient_id === "r1");
  if (rudy) assert.equal(rudy.attended_visits, 4);
  const ref = await run(caseFlowTool, c, { referred_to: "insight" });
  assert.ok(ref.rows.length > 0, "Insight Imaging rows found");
  assert.ok(ref.rows.every((r: Loose) => /insight/i.test(r.sent_to)));
  const sp = await run(caseFlowTool, c, { referred_to: "ARMEN" });
  assert.ok(sp.rows.length > 0 && sp.rows.every((r: Loose) => /armen/i.test(r.sent_to)));
});

test("goat_schedule_day: next_up and one schedule read", async () => {
  const c = await caller();
  calls.length = 0;
  apptRanges.length = 0;
  const d = await run(scheduleDayTool, c, { date: "today" });
  assert.equal(calls.filter((x) => x === "appointments").length, 1, "whole schedule read once");
  assert.equal(d.total, 3);
  // 12:00 PM office time: 09:00 is checked in, 14:00 is next.
  assert.equal(d.next_up.time, "2:00 PM");
  assert.equal(d.next_up.patient, "Rudy Lazo");
  assert.ok(d.new_patients && d.new_patients.booked, "new patients still included");
});

(async () => {
  for (const [n, f] of tests) {
    try {
      await f();
      pass++;
      console.log("ok  " + n);
    } catch (e) {
      fail++;
      console.log("FAIL " + n + "\n   " + (e instanceof Error ? e.stack : String(e)));
    }
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
})();
