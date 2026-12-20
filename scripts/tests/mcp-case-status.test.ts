/**
 * G.O.A.T.+ case status + R&B Sent tools (goat_update_case_status +
 * goat_confirm_update_case_status). Fictional data only; in-memory stand-ins.
 * Run: npx tsx scripts/tests/mcp-case-status.test.ts
 */
import assert from "node:assert/strict";
import { resolveSession, type McpCaller } from "../../src/lib/mcp/session";
import type { McpBackend, McpReader, McpUser, PatientRowLite } from "../../src/lib/mcp/reader";
import type { McpReferralWriter } from "../../src/lib/mcp/referral-writer";
import { registeredTools, runTool, mcpInstructions } from "../../src/lib/mcp/server";
import type { ToolDef } from "../../src/lib/mcp/tools/shared";
import { confirmUpdateCaseStatusTool, updateCaseStatusTool } from "../../src/lib/mcp/tools/case-status-tools";

let pass = 0;
const tests: Array<[string, () => unknown]> = [];
const test = (name: string, fn: () => unknown) => tests.push([name, fn]);

const OWNER = "11111111-1111-4111-8111-111111111111";
const DEMO = "22222222-2222-4222-8222-222222222222";
const STAFF = "33333333-3333-4333-8333-333333333333";
// 2026-12-16 20:00 UTC = 12:00 PM Pacific.
const NOW = new Date("2026-12-16T20:00:00Z");
const SECRET = "test-secret-0123456789-abcdefghij";

type Row = Record<string, unknown> & { id: string };
type Loose = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const rows = new Map<string, { row: Row; v: number }>();
let saves = 0;
let notesRow: { value: unknown; v: number } | null = null;
let autoNotes: unknown = null;
let caseStatuses: unknown = null;
let conflictOnce = false;
let appts: Loose[] = [];
let encs: Loose[] = [];

function reset() {
  rows.clear();
  saves = 0;
  conflictOnce = false;
  notesRow = null;
  autoNotes = null;
  caseStatuses = null;
  appts = [];
  encs = [];
  const mk = (id: string, full: string, extra: Record<string, unknown> = {}): Row => ({
    id, full_name: full, dob: "01/02/1990", sex: null, phone: "", email: null, address: null, attorney: "Lantern Law", case_status: "Ready To Submit",
    date_of_loss: "10/01/2026", matrix: { initialExam: "2026-10-05", discharge: "2026-12-01", billed: "5000" }, alerts: null, is_cash_patient: false, location_id: null, related_cases: null,
    specialist_referrals: [], mri_referrals: [], xray_referrals: [], last_update: "2026-12-01", ...extra,
  });
  for (const r of [
    mk("p1", "Quill, Rosa"),
    mk("p2", "Quill, Ronan"),
    mk("p3", "Ember, Tobin", { is_cash_patient: true }),
    mk("p4", "Saroyan, Test", { case_status: "Discharged", matrix: { initialExam: "2026-10-05", rbSent: "12/10/2026" } }),
  ]) rows.set(r.id, { row: r, v: 1 });
}
reset();

let kvSwitch: Record<string, unknown> = { enabled: true, timezone: "America/Los_Angeles", allowWrites: true };

const writer: McpReferralWriter = {
  async caseForUpdate(_ws, pid) {
    const r = rows.get(pid);
    return { ok: true, data: r ? { row: structuredClone(r.row), updatedAt: "v" + r.v } : null };
  },
  async updateCaseReferrals() {
    return { ok: false, error: "not used" };
  },
  async updateCaseStatus(_ws, pid, expected, patch) {
    const r = rows.get(pid);
    if (!r) return { ok: false, error: "missing" };
    if (conflictOnce) {
      conflictOnce = false;
      r.v += 1;
    }
    if ("v" + r.v !== expected) return { ok: false, error: "changed", conflict: true };
    r.row = { ...r.row, ...(patch.case_status !== undefined ? { case_status: patch.case_status } : {}), matrix: structuredClone(patch.matrix), last_update: patch.last_update } as Row;
    r.v += 1;
    saves += 1;
    return { ok: true };
  },
  async notesSnapshot() {
    return { ok: true as const, data: notesRow ? { value: structuredClone(notesRow.value), updatedAt: "n" + notesRow.v } : { value: null, updatedAt: null } };
  },
  async notesReplace(_ws, value, expected) {
    if (expected === null) {
      if (notesRow) return { ok: false as const, error: "exists", conflict: true };
      notesRow = { value: structuredClone(value), v: 1 };
    } else {
      if (!notesRow || "n" + notesRow.v !== expected) return { ok: false as const, error: "changed", conflict: true };
      notesRow = { value: structuredClone(value), v: notesRow.v + 1 };
    }
    return { ok: true as const };
  },
};
const notes = () => ((notesRow?.value ?? []) as Loose[]);

function backend(): McpBackend {
  const users: Record<string, McpUser> = {
    "tok-owner": { id: OWNER, email: "o@example.test", email_confirmed_at: "2026-01-01" },
    "tok-demo": { id: DEMO, email: "d@example.test", app_metadata: { demo_office: true }, email_confirmed_at: "2026-01-01" },
    "tok-staff": { id: STAFF, email: "s@example.test", email_confirmed_at: "2026-01-01" },
  };
  const reader = {
    async memberRow(uid: string) {
      return { ok: true as const, data: uid === STAFF ? { workspace_owner_id: OWNER, label: "Staff", permissions: { roleTier: "staff", pages: { patients: "view" } } } : null };
    },
    async profile() {
      return { ok: true as const, data: { approval_status: "approved", is_admin: false } };
    },
    async kv(_ws: string, keys: string[]) {
      const all: Record<string, unknown> = {
        "casemate.role-settings.v1": { rolePages: { staff: { patients: "view" } } },
        "casemate.mcp-connector.v1": kvSwitch,
        "casemate.office-settings.v1": { officeName: "Test" },
        ...(autoNotes ? { "casemate.auto-notes.v1": autoNotes } : {}),
        ...(caseStatuses ? { "casemate.case-statuses.v1": caseStatuses } : {}),
      };
      const m = new Map<string, unknown>();
      for (const k of keys) if (k in all) m.set(k, all[k]);
      return { ok: true as const, data: m };
    },
    async patients() {
      return { ok: true as const, data: [...rows.values()].map((r) => structuredClone(r.row) as unknown as PatientRowLite) };
    },
    async appointments() {
      return { ok: true as const, data: structuredClone(appts) };
    },
  } as unknown as McpReader;
  return {
    getUser: async (t: string) => users[t] ?? null,
    readerFor: () => reader,
    writerFor: () => ({ insertPatient: async () => ({ ok: false as const, error: "no" }), insertAppointment: async () => ({ ok: false as const, error: "no" }) }),
    referralsFor: () => writer,
    encountersFor: () => ({ encountersForPatient: async () => ({ ok: true as const, data: structuredClone(encs) }) }),
    auditFor: () => ({ append: async () => true }),
  } as unknown as McpBackend;
}

async function caller(token = "tok-owner", o: { demoOnly?: boolean; referralWrites?: boolean } = {}): Promise<McpCaller> {
  const r = await resolveSession(token, backend(), { demoOnly: o.demoOnly ?? false, confirmSecret: SECRET, referralWrites: o.referralWrites ?? true });
  assert.ok(r.ok, "caller");
  return (r as { ok: true; caller: McpCaller }).caller;
}
async function run(tool: unknown, c: McpCaller, args: unknown): Promise<{ ok: boolean; data?: Loose; refusal?: string; reason?: string }> {
  return (await runTool(tool as ToolDef, c, args, NOW)) as never;
}
const row = (pid: string) => rows.get(pid)!.row;
const matrix = (pid: string) => rows.get(pid)!.row.matrix as Loose;

async function previewThenConfirm(c: McpCaller, args: Loose) {
  const p = await run(updateCaseStatusTool, c, args);
  assert.equal(p.ok, true, p.refusal);
  assert.ok(p.data!.confirm_token, JSON.stringify(p.data));
  const s = await run(confirmUpdateCaseStatusTool, c, { confirm_token: p.data!.confirm_token });
  return { p, s };
}

// ---- Registry and gates ---------------------------------------------------------

test("registry: tools offered only with the referral writes flag; instructions mention them", () => {
  const off = registeredTools({ writesEnabled: true }).map((t) => t.name);
  assert.ok(!off.includes("goat_update_case_status"));
  const on = registeredTools({ writesEnabled: false, referralWrites: true }).map((t) => t.name);
  assert.ok(on.includes("goat_update_case_status"));
  assert.ok(on.includes("goat_confirm_update_case_status"));
  assert.match(mcpInstructions(false, true), /goat_update_case_status/);
  assert.match(mcpInstructions(false, true), /R&B\) email to the attorney has been sent/);
  assert.doesNotMatch(mcpInstructions(false, false), /goat_update_case_status/);
});

test("gates: flag off, G.O.A.T.+ Write off, view-only role, Demo-only refuse and save nothing", async () => {
  reset();
  kvSwitch = { enabled: true, timezone: "America/Los_Angeles", allowWrites: true };
  let r = await run(updateCaseStatusTool, await caller("tok-owner", { referralWrites: false }), { patient: "p1" });
  assert.equal(r.ok, false);
  kvSwitch = { enabled: true, timezone: "America/Los_Angeles" };
  r = await run(updateCaseStatusTool, await caller(), { patient: "p1" });
  assert.equal(r.ok, false);
  assert.match(r.refusal!, /G\.O\.A\.T\.\+ Write/);
  kvSwitch = { enabled: true, timezone: "America/Los_Angeles", allowWrites: true };
  r = await run(updateCaseStatusTool, await caller("tok-staff"), { patient: "p1" });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "role");
  // Demo-only: a non-Demo login can't even open a session.
  const blocked = await resolveSession("tok-owner", backend(), { demoOnly: true, confirmSecret: SECRET, referralWrites: true });
  assert.equal(blocked.ok, false);
  // ...and the tool gate itself refuses a non-Demo caller while Demo-only is on.
  const nonDemo = { ...(await caller()), demoOnly: true, demo: false } as McpCaller;
  r = await run(updateCaseStatusTool, nonDemo, { patient: "p1" });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "demo");
  assert.equal(saves, 0);
});

// ---- Preview / confirm ------------------------------------------------------------

test("preview saves nothing; Submitted with default = today (office date)", async () => {
  reset();
  const c = await caller();
  const p = await run(updateCaseStatusTool, c, { patient_id: "p1" });
  assert.equal(p.ok, true, p.refusal);
  assert.equal(saves, 0);
  assert.equal(row("p1").case_status, "Ready To Submit");
  assert.deepEqual(p.data!.preview.changes, [
    { field: "case_status", label: "Case Status", before: "Ready To Submit", after: "Submitted" },
    { field: "rb_sent", label: "R&B Sent", before: "(blank)", after: "12/16/2026" },
  ]);
  const s = await run(confirmUpdateCaseStatusTool, c, { confirm_token: p.data!.confirm_token });
  assert.equal(s.ok, true, s.refusal);
  assert.equal(row("p1").case_status, "Submitted");
  // Same fields Save & Close writes: matrix.rbSent as YYYY-MM-DD, last_update = office today.
  assert.equal(matrix("p1").rbSent, "2026-12-16");
  assert.equal(row("p1").last_update, "2026-12-16");
  // Untouched fields stay.
  assert.equal(matrix("p1").discharge, "2026-12-01");
  assert.equal(matrix("p1").billed, "5000");
  assert.equal(s.data!.rb_sent, "12/16/2026");
  assert.equal(s.data!.quick_glance, "R&B 12/16/26");
});

test("Submitted with explicit YYYY-MM-DD (and MM/DD/YYYY) date", async () => {
  reset();
  const c = await caller();
  const { s } = await previewThenConfirm(c, { patient: "Quill, Rosa", case_status: "submitted", rb_sent_date: "2026-12-15" });
  assert.equal(s.ok, true, s.refusal);
  assert.equal(row("p1").case_status, "Submitted");
  assert.equal(matrix("p1").rbSent, "2026-12-15");
  reset();
  await previewThenConfirm(c, { patient: "p1", rb_sent_date: "12/14/2026" });
  assert.equal(matrix("p1").rbSent, "2026-12-14");
});

test("another valid status leaves R&B Sent alone unless a date is given; existing US-format date is read", async () => {
  reset();
  const c = await caller();
  const { s } = await previewThenConfirm(c, { patient: "p4", case_status: "Paid" });
  assert.equal(s.ok, true, s.refusal);
  assert.equal(row("p4").case_status, "Paid");
  assert.equal(matrix("p4").rbSent, "12/10/2026");
  reset();
  const p = await run(updateCaseStatusTool, c, { patient: "p4" });
  // p4 already has 12/10/2026 (US format); default today replaces it only after confirm.
  assert.equal(p.data!.preview.changes.find((x: Loose) => x.field === "rb_sent").before, "12/10/2026");
});

test("rejects invalid status, malformed dates, missing patient, cash patients; saves nothing", async () => {
  reset();
  const c = await caller();
  let r = await run(updateCaseStatusTool, c, { patient: "p1", case_status: "Sent To Space" });
  assert.equal(r.ok, false);
  assert.match(r.refusal!, /Valid Case Statuses/);
  for (const bad of ["2026-02-30", "next tuesday", "12/32/2026"]) {
    r = await run(updateCaseStatusTool, c, { patient: "p1", rb_sent_date: bad });
    assert.equal(r.ok, false, bad);
  }
  r = await run(updateCaseStatusTool, c, {});
  assert.equal(r.ok, false);
  r = await run(updateCaseStatusTool, c, { patient: "p3" });
  assert.equal(r.ok, false);
  assert.match(r.refusal!, /cash/);
  r = await run(updateCaseStatusTool, c, { patient: "Quill" });
  assert.equal(r.ok, true);
  assert.ok(!r.data!.confirm_token, "ambiguous name asks, no token");
  assert.equal(saves, 0);
});

test("already Submitted with today's R&B Sent: no change, no token", async () => {
  reset();
  const c = await caller();
  await previewThenConfirm(c, { patient: "p1" });
  const p = await run(updateCaseStatusTool, c, { patient: "p1" });
  assert.equal(p.data!.no_change, true);
  assert.equal(saves, 1);
});

test("bad, tampered or other-tool confirm token refused", async () => {
  reset();
  const c = await caller();
  let r = await run(confirmUpdateCaseStatusTool, c, { confirm_token: "not-a-real-token-value" });
  assert.equal(r.ok, false);
  const p = await run(updateCaseStatusTool, c, { patient: "p1" });
  r = await run(confirmUpdateCaseStatusTool, c, { confirm_token: p.data!.confirm_token.slice(0, -2) + "zz" });
  assert.equal(r.ok, false);
  assert.equal(saves, 0);
});

test("repeat confirm is idempotent", async () => {
  reset();
  const c = await caller();
  const p = await run(updateCaseStatusTool, c, { patient: "p1" });
  const s1 = await run(confirmUpdateCaseStatusTool, c, { confirm_token: p.data!.confirm_token });
  assert.equal(s1.ok, true, s1.refusal);
  const s2 = await run(confirmUpdateCaseStatusTool, c, { confirm_token: p.data!.confirm_token });
  assert.equal(s2.ok, true, s2.refusal);
  assert.equal(s2.data!.already_saved, true);
  assert.equal(saves, 1);
});

test("changed since preview is refused; concurrent save retries safely (CAS)", async () => {
  reset();
  const c = await caller();
  let p = await run(updateCaseStatusTool, c, { patient: "p1" });
  row("p1").case_status = "Dropped";
  let s = await run(confirmUpdateCaseStatusTool, c, { confirm_token: p.data!.confirm_token });
  assert.equal(s.ok, false);
  assert.equal(s.reason, "conflict");
  assert.equal(saves, 0);
  reset();
  p = await run(updateCaseStatusTool, c, { patient: "p1" });
  conflictOnce = true;
  s = await run(confirmUpdateCaseStatusTool, c, { confirm_token: p.data!.confirm_token });
  assert.equal(s.ok, true, s.refusal);
  assert.equal(row("p1").case_status, "Submitted");
  assert.equal(saves, 1);
});

test("R&B Sent Auto-Note is written when the office rule is On, once", async () => {
  reset();
  autoNotes = { events: { rbSent: { on: true } } };
  const c = await caller();
  const p = await run(updateCaseStatusTool, c, { patient: "p1", rb_sent_date: "2026-12-15" });
  assert.deepEqual(p.data!.auto_notes, ["R&B sent to Lantern Law on 12/15/2026."]);
  const s = await run(confirmUpdateCaseStatusTool, c, { confirm_token: p.data!.confirm_token });
  assert.deepEqual(s.data!.auto_notes_added, ["R&B sent to Lantern Law on 12/15/2026."]);
  assert.equal(notes().length, 1);
  await run(confirmUpdateCaseStatusTool, c, { confirm_token: p.data!.confirm_token });
  assert.equal(notes().length, 1);
});

test("closed status with empty Discharge auto-fills the latest encounter date, like the page", async () => {
  reset();
  encs = [{ id: "e1", encounter_date: "11/20/2026" }, { id: "e2", encounter_date: "12/05/2026" }];
  const c = await caller();
  const { p, s } = await previewThenConfirm(c, { patient: "p4", case_status: "Paid" });
  assert.ok(p.data!.preview.changes.some((x: Loose) => x.field === "discharge" && x.after === "12/05/2026"));
  assert.equal(s.ok, true, s.refusal);
  assert.equal(matrix("p4").discharge, "2026-12-05");
  // An attended Discharge visit gives the date on the page (shown, not saved): no auto-fill.
  reset();
  encs = [{ id: "e2", encounter_date: "12/05/2026" }];
  appts = [{ id: "a1", patient_id: "p4", appointment_type: "Discharge", date: "2026-12-04", status: "Checked Out" }];
  await previewThenConfirm(c, { patient: "p4", case_status: "Paid" });
  assert.equal(matrix("p4").discharge, undefined);
});

test("custom office Case Statuses are honored", async () => {
  reset();
  caseStatuses = { statuses: [
    { name: "Active", label: "Active" },
    { name: "Submitted", label: "Sent to Attorney" },
  ] };
  const c = await caller();
  const { s } = await previewThenConfirm(c, { patient: "p1", case_status: "Sent to Attorney" });
  assert.equal(s.ok, true, s.refusal);
  assert.equal(row("p1").case_status, "Submitted");
  const r = await run(updateCaseStatusTool, c, { patient: "p1", case_status: "Paid" });
  assert.equal(r.ok, false);
});

(async () => {
  for (const [name, fn] of tests) {
    try {
      await fn();
      pass += 1;
      console.log("ok   " + name);
    } catch (e) {
      console.log("FAIL " + name);
      console.log(e);
      process.exitCode = 1;
    }
  }
  console.log(pass + "/" + tests.length + " passed");
})();
