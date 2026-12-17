/**
 * G.O.A.T.+ referral status date tools (goat_update_referral_dates +
 * goat_confirm_update_referral_dates). Fictional data only; in-memory stand-ins.
 * Run: npx tsx scripts/tests/mcp-referral-status-dates.test.ts
 */
import assert from "node:assert/strict";
import { resolveSession, type McpCaller } from "../../src/lib/mcp/session";
import type { McpBackend, McpReader, McpUser, PatientRowLite } from "../../src/lib/mcp/reader";
import type { McpReferralWriter, ReferralColumn } from "../../src/lib/mcp/referral-writer";
import { registeredTools, runTool, mcpInstructions } from "../../src/lib/mcp/server";
import type { ToolDef } from "../../src/lib/mcp/tools/shared";
import { confirmUpdateSentDateTool } from "../../src/lib/mcp/tools/referral-write-tools";
import { confirmUpdateReferralDatesTool, updateReferralDatesTool } from "../../src/lib/mcp/tools/referral-status-date-tools";

let pass = 0;
const tests: Array<[string, () => unknown]> = [];
const test = (name: string, fn: () => unknown) => tests.push([name, fn]);

const OWNER = "11111111-1111-4111-8111-111111111111";
const DEMO = "22222222-2222-4222-8222-222222222222";
const STAFF = "33333333-3333-4333-8333-333333333333";
const NOW = new Date("2026-12-16T20:00:00Z");
const SECRET = "test-secret-0123456789-abcdefghij";

type Row = Record<string, unknown> & { id: string };
const rows = new Map<string, { row: Row; v: number }>();
let saves = 0;
let notesRow: { value: unknown; v: number } | null = null;
let autoNotes: unknown = null;
let noteWrites = 0;
let conflictOnce = false;

function reset() {
  rows.clear();
  saves = 0;
  conflictOnce = false;
  notesRow = null;
  autoNotes = null;
  noteWrites = 0;
  const mk = (id: string, full: string, extra: Record<string, unknown> = {}): Row => ({
    id, full_name: full, dob: "01/02/1990", sex: null, phone: "", email: null, address: null, attorney: "Lantern Law", case_status: "Active",
    date_of_loss: "10/01/2026", matrix: { initialExam: "2026-10-05" }, alerts: null, is_cash_patient: false, location_id: null, related_cases: null,
    specialist_referrals: [], mri_referrals: [], xray_referrals: [], ...extra,
  });
  for (const r of [
    mk("p1", "Quill, Rosa"),
    mk("p2", "Quill, Ronan"),
    mk("p3", "Ember, Tobin", {
      attorney: "Self",
      specialist_referrals: [
        { id: "sp-1", specialist: "Dr. Oak", sentDate: "11/01/2026", scheduledDate: "", completedDate: "", reportReceivedDate: "", reportReviewedDate: "", recommendations: "" },
        { id: "sp-2", specialist: "Dr. Oak", sentDate: "12/01/2026", scheduledDate: "", completedDate: "", reportReceivedDate: "", reportReviewedDate: "", recommendations: "" },
      ],
    }),
  ]) rows.set(r.id, { row: r, v: 1 });
}
reset();

const contacts = [
  { id: "c1", name: "Lantern Law", category: "Attorney", phone: "1", email: "intake@lantern.example" },
  { id: "c2", name: "Dr. Oak", category: "Specialist", subCategory: "Pain Management", phone: "1", email: "oak@example.test" },
  { id: "c3", name: "Dr. Pine", category: "Pain Management", phone: "1", email: "pine@example.test" },
  { id: "c4", name: "Cedar Imaging", category: "Imaging Center", phone: "1", email: "cedar@example.test" },
  { id: "c5", name: "Maple MRI", category: "Radiology", phone: "1", email: "maple@example.test" },
  { id: "c6", name: "Cedar Imaging North", category: "Imaging Center", phone: "1", email: "" },
];

let kvSwitch: Record<string, unknown> = { enabled: true, timezone: "America/Los_Angeles", allowWrites: true };

const writer: McpReferralWriter = {
  async caseForUpdate(_ws, pid) {
    const r = rows.get(pid);
    return { ok: true, data: r ? { row: structuredClone(r.row), updatedAt: "v" + r.v } : null };
  },
  async updateCaseReferrals(_ws, pid, expected, patch) {
    const r = rows.get(pid);
    if (!r) return { ok: false, error: "missing" };
    if (conflictOnce) {
      conflictOnce = false;
      r.v += 1; // someone else saved meanwhile
    }
    if ("v" + r.v !== expected) return { ok: false, error: "changed", conflict: true };
    r.row = { ...r.row, [patch.column]: structuredClone(patch.referrals), matrix: structuredClone(patch.matrix), last_update: patch.last_update } as Row;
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
    noteWrites += 1;
    return { ok: true as const };
  },
};
const notes = () => ((notesRow?.value ?? []) as Loose[]);
const rulesOn = (...ids: string[]) => ({ events: Object.fromEntries(ids.map((id) => [id, { on: true }])) });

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
      const all: Record<string, unknown> = { "casemate.role-settings.v1": { rolePages: { staff: { patients: "view" } } }, "casemate.mcp-connector.v1": kvSwitch, "casemate.contact-directory.v1": contacts, "casemate.office-settings.v1": { officeName: "Test" }, ...(autoNotes ? { "casemate.auto-notes.v1": autoNotes } : {}) };
      const m = new Map<string, unknown>();
      for (const k of keys) if (k in all) m.set(k, all[k]);
      return { ok: true as const, data: m };
    },
    async patients() {
      return { ok: true as const, data: [...rows.values()].map((r) => structuredClone(r.row) as unknown as PatientRowLite) };
    },
  } as unknown as McpReader;
  return {
    getUser: async (t: string) => users[t] ?? null,
    readerFor: () => reader,
    writerFor: () => ({ insertPatient: async () => ({ ok: false as const, error: "no" }), insertAppointment: async () => ({ ok: false as const, error: "no" }) }),
    referralsFor: () => writer,
    auditFor: () => ({ append: async () => true }),
  } as McpBackend;
}

async function caller(token = "tok-owner", o: { demoOnly?: boolean; referralWrites?: boolean } = {}): Promise<McpCaller> {
  const r = await resolveSession(token, backend(), { demoOnly: o.demoOnly ?? false, confirmSecret: SECRET, referralWrites: o.referralWrites ?? true });
  assert.ok(r.ok, "caller");
  return (r as { ok: true; caller: McpCaller }).caller;
}
type Loose = Record<string, any>;
async function run(tool: unknown, c: McpCaller, args: unknown): Promise<{ ok: boolean; data?: Loose; refusal?: string; reason?: string }> {
  return (await runTool(tool as ToolDef, c, args, NOW)) as never;
}
const list = (pid: string, col: ReferralColumn) => (rows.get(pid)!.row[col] ?? []) as Loose[];

const matrix = (pid: string) => rows.get(pid)!.row.matrix as Loose;
const entry = (pid: string, col: ReferralColumn, id: string) => list(pid, col).find((e) => e.id === id)!;

function seed() {
  reset();
  kvSwitch = { enabled: true, timezone: "America/Los_Angeles", allowWrites: true };
  autoNotes = null;
  const p4 = rows.get("p1")!.row;
  p4.full_name = "Quill, Rosa";
  rows.set("p4", { v: 1, row: {
    ...structuredClone(p4), id: "p4", full_name: "Saroyan, Test",
    mri_referrals: [
      { id: "mr-1", center: "Maple MRI", modalityLabel: "MRI", regions: ["Lumbar"], sentDate: "12/01/2026", scheduledDate: "", doneDate: "", reportReceivedDate: "", reportReviewedDate: "", findings: "keep" },
      { id: "mr-2", center: "Cedar Imaging", modalityLabel: "CT", isCt: true, regions: ["Cervical"], sentDate: "12/05/2026", scheduledDate: "12/10/2026", doneDate: "", reportReceivedDate: "", reportReviewedDate: "" },
      { id: "mr-3", center: "Cedar Imaging", modalityLabel: "MRI", regions: ["Knee"], sentDate: "12/08/2026", scheduledDate: "", doneDate: "", reportReceivedDate: "", reportReviewedDate: "" },
      { id: "mr-p", center: "Old Place", isPrior: true, regions: ["Brain"], sentDate: "", doneDate: "01/01/2020" },
    ],
    xray_referrals: [
      { id: "xr-1", center: "Cedar Imaging", regions: ["Cervical"], sentDate: "12/02/2026", scheduledDate: "", doneDate: "", reportReceivedDate: "", reportReviewedDate: "" },
    ],
    specialist_referrals: [
      { id: "sp-9", specialist: "Dr. Pine", sentDate: "12/03/2026", scheduledDate: "", completedDate: "", reportReceivedDate: "", reportReviewedDate: "", recommendations: "keep recs" },
    ],
  } });
  rows.set("p3", { v: 1, row: { ...rows.get("p3")!.row } });
}

async function previewThenConfirm(c: McpCaller, args: Loose) {
  const p = await run(updateReferralDatesTool, c, args);
  assert.equal(p.ok, true, p.refusal);
  assert.ok(p.data!.confirm_token, JSON.stringify(p.data));
  const s = await run(confirmUpdateReferralDatesTool, c, { confirm_token: p.data!.confirm_token });
  return { p, s };
}

// ---- Registry and gates ---------------------------------------------------------

test("registry: new tools offered only with the referral writes flag", () => {
  const off = registeredTools({ writesEnabled: false }).map((t) => t.name);
  assert.ok(!off.includes("goat_update_referral_dates"));
  const on = registeredTools({ writesEnabled: false, referralWrites: true }).map((t) => t.name);
  assert.ok(on.includes("goat_update_referral_dates"));
  assert.ok(on.includes("goat_confirm_update_referral_dates"));
  assert.match(mcpInstructions(false, true), /goat_update_referral_dates/);
});

test("gates: flag off, G.O.A.T.+ Write off, view-only role refuse and save nothing", async () => {
  seed();
  let r = await run(updateReferralDatesTool, await caller("tok-owner", { referralWrites: false }), { patient: "p4", type: "mri_ct", referral_id: "mr-1", scheduled_date: "12/24/2026" });
  assert.equal(r.ok, false);
  kvSwitch = { enabled: true, timezone: "America/Los_Angeles" };
  r = await run(updateReferralDatesTool, await caller(), { patient: "p4", type: "mri_ct", referral_id: "mr-1", scheduled_date: "12/24/2026" });
  assert.equal(r.ok, false);
  assert.match(r.refusal!, /G\.O\.A\.T\.\+ Write/);
  kvSwitch = { enabled: true, timezone: "America/Los_Angeles", allowWrites: true };
  r = await run(updateReferralDatesTool, await caller("tok-staff"), { patient: "p4", type: "mri_ct", referral_id: "mr-1", scheduled_date: "12/24/2026" });
  assert.equal(r.ok, false);
  assert.equal(saves, 0);
  assert.equal(entry("p4", "mri_referrals", "mr-1").scheduledDate, "");
});

test("gates: confirm is gated too (Write turned off after preview saves nothing)", async () => {
  seed();
  const p = await run(updateReferralDatesTool, await caller(), { patient: "p4", type: "mri_ct", referral_id: "mr-1", scheduled_date: "12/24/2026" });
  assert.ok(p.data!.confirm_token);
  kvSwitch = { enabled: true, timezone: "America/Los_Angeles" };
  const s = await run(confirmUpdateReferralDatesTool, await caller(), { confirm_token: p.data!.confirm_token });
  assert.equal(s.ok, false);
  assert.equal(saves, 0);
});

// ---- Preview ---------------------------------------------------------------------

test("MRI preview: shows patient, referral, before → after, token; saves nothing", async () => {
  seed();
  const c = await caller();
  const p = await run(updateReferralDatesTool, c, { patient: "Saroyan", type: "mri_ct", referral_id: "mr-1", scheduled_date: "12/24/2026" });
  assert.equal(p.ok, true, p.refusal);
  assert.equal(p.data!.nothing_saved_yet, true);
  assert.equal(p.data!.expires_in_minutes, 15);
  assert.deepEqual(p.data!.preview.changes, [{ date: "scheduled_date", label: "Scheduled Date", before: "", after: "12/24/2026", change: "(blank) → 12/24/2026" }]);
  assert.equal(p.data!.preview.referral.referral_id, "mr-1");
  assert.equal(saves, 0);
  assert.equal(entry("p4", "mri_referrals", "mr-1").scheduledDate, "");
});

test("patient aliases query / patient_id / id work; missing patient refused", async () => {
  seed();
  const c = await caller();
  for (const k of ["query", "patient_id", "id"]) {
    const p = await run(updateReferralDatesTool, c, { [k]: "p4", type: "xray", scheduled_date: "12/24/2026" });
    assert.ok(p.data!.confirm_token, k);
  }
  const r = await run(updateReferralDatesTool, c, { type: "xray", scheduled_date: "12/24/2026" });
  assert.equal(r.ok, false);
});

test("date formats: MM/DD/YYYY, YYYY-MM-DD, today, yesterday; invalid refused", async () => {
  seed();
  const c = await caller();
  const after = async (d: string) => (await run(updateReferralDatesTool, c, { patient: "p4", type: "xray", completed_date: d })).data!.preview.changes[0].after;
  assert.equal(await after("12/24/2026"), "12/24/2026");
  assert.equal(await after("2026-12-24"), "12/24/2026");
  assert.equal(await after("today"), "12/16/2026");
  assert.equal(await after("yesterday"), "12/15/2026");
  for (const bad of ["next week", "02/30/2026", "12/24/2026 3pm", "24/12/2026x"]) {
    const r = await run(updateReferralDatesTool, c, { patient: "p4", type: "xray", completed_date: bad });
    assert.equal(r.ok, false, bad);
  }
  const none = await run(updateReferralDatesTool, c, { patient: "p4", type: "xray" });
  assert.equal(none.ok, false);
  assert.equal(saves, 0);
});

test("no change: date already set returns no_change and no token", async () => {
  seed();
  const p = await run(updateReferralDatesTool, await caller(), { patient: "p4", type: "mri_ct", referral_id: "mr-2", scheduled_date: "2026-12-10" });
  assert.equal(p.data!.no_change, true);
  assert.ok(!p.data!.confirm_token);
});

// ---- Confirm: all three types ------------------------------------------------------

test("MRI/CT: scheduled + completed + received + reviewed saved; Case Flow dates updated; other fields kept", async () => {
  seed();
  const c = await caller();
  const { p, s } = await previewThenConfirm(c, { patient: "p4", type: "mri_ct", referral_id: "mr-1", scheduled_date: "12/24/2026", completed_date: "12/24/2026", received_date: "12/26/2026", reviewed_date: "12/27/2026" });
  assert.equal(p.data!.preview.changes.length, 4);
  assert.equal(s.ok, true, s.refusal);
  const e = entry("p4", "mri_referrals", "mr-1");
  assert.equal(e.scheduledDate, "12/24/2026");
  assert.equal(e.doneDate, "12/24/2026");
  assert.equal(e.reportReceivedDate, "12/26/2026");
  assert.equal(e.reportReviewedDate, "12/27/2026");
  assert.equal(e.findings, "keep");
  assert.equal(e.sentDate, "12/01/2026");
  assert.deepEqual([matrix("p4").mriScheduled, matrix("p4").mriDone, matrix("p4").mriReceived, matrix("p4").mriReviewed, matrix("p4").mriSent], ["2026-12-24", "2026-12-24", "2026-12-26", "2026-12-27", "2026-12-01"]);
  assert.equal(matrix("p4").initialExam, "2026-10-05");
  assert.equal(entry("p4", "mri_referrals", "mr-2").scheduledDate, "12/10/2026", "other referrals untouched");
});

test("X-Ray: completed goes to doneDate; scheduled saved; matrix xray dates updated", async () => {
  seed();
  const { s } = await previewThenConfirm(await caller(), { patient: "p4", type: "xray", contact: "Cedar Imaging", completed_date: "12/20/2026", reviewed_date: "12/21/2026" });
  assert.equal(s.ok, true, s.refusal);
  const e = entry("p4", "xray_referrals", "xr-1");
  assert.equal(e.doneDate, "12/20/2026");
  assert.equal(e.reportReviewedDate, "12/21/2026");
  assert.equal(matrix("p4").xrayDone, "2026-12-20");
  assert.equal(matrix("p4").xrayReviewed, "2026-12-21");
});

test("Specialist: completed goes to completedDate; Case Flow specialist dates updated; recommendations kept", async () => {
  seed();
  const { s } = await previewThenConfirm(await caller(), { patient: "p4", type: "specialist", scheduled_date: "12/24/2026", completed_date: "12/24/2026", received_date: "12/30/2026" });
  assert.equal(s.ok, true, s.refusal);
  const e = entry("p4", "specialist_referrals", "sp-9");
  assert.equal(e.scheduledDate, "12/24/2026");
  assert.equal(e.completedDate, "12/24/2026");
  assert.equal(e.reportReceivedDate, "12/30/2026");
  assert.ok(!("doneDate" in e));
  assert.equal(e.recommendations, "keep recs");
  assert.equal(matrix("p4").specialistScheduled, "2026-12-24");
  assert.equal(matrix("p4").specialistReport, "2026-12-30");
});

// ---- Disambiguation ----------------------------------------------------------------

test("ambiguous referral: returns matching referrals with dates and saves nothing", async () => {
  seed();
  const c = await caller();
  let p = await run(updateReferralDatesTool, c, { patient: "p4", type: "mri_ct", scheduled_date: "12/24/2026" });
  assert.equal(p.data!.needs_choice, true);
  assert.equal(p.data!.referrals.length, 3, "prior study not offered");
  assert.ok("scheduled_date" in p.data!.referrals[0]);
  assert.ok(!p.data!.confirm_token);
  p = await run(updateReferralDatesTool, c, { patient: "p4", type: "mri_ct", contact: "Cedar Imaging", scheduled_date: "12/24/2026" });
  assert.equal(p.data!.needs_choice, true);
  assert.equal(p.data!.referrals.length, 2);
  p = await run(updateReferralDatesTool, c, { patient: "p4", type: "mri_ct", contact: "Cedar Imaging", current_sent_date: "12/08/2026", scheduled_date: "12/24/2026" });
  assert.equal(p.data!.preview.referral.referral_id, "mr-3");
  p = await run(updateReferralDatesTool, c, { patient: "p3", type: "specialist", contact: "Dr. Oak", scheduled_date: "12/24/2026" });
  assert.equal(p.data!.needs_choice, true);
  p = await run(updateReferralDatesTool, c, { patient: "p4", type: "xray", referral_id: "nope", scheduled_date: "12/24/2026" });
  assert.equal(p.data!.needs_choice, true);
  assert.equal(saves, 0);
});

// ---- Tokens, idempotency, concurrency ----------------------------------------------

test("bad, tampered, expired, or other-tool confirm token refused", async () => {
  seed();
  const c = await caller();
  let s = await run(confirmUpdateReferralDatesTool, c, { confirm_token: "not-a-real-token-at-all" });
  assert.equal(s.ok, false);
  const p = await run(updateReferralDatesTool, c, { patient: "p4", type: "mri_ct", referral_id: "mr-1", scheduled_date: "12/24/2026" });
  const tok: string = p.data!.confirm_token;
  s = await run(confirmUpdateReferralDatesTool, c, { confirm_token: tok.slice(0, -3) + "xyz" });
  assert.equal(s.ok, false);
  s = await run(confirmUpdateSentDateTool, c, { confirm_token: tok });
  assert.equal(s.ok, false, "a status-dates token can't be used by the Sent Date confirm");
  const later = (await runTool(confirmUpdateReferralDatesTool as unknown as ToolDef, c, { confirm_token: tok }, new Date(NOW.getTime() + 16 * 60000))) as Loose;
  assert.equal(later.ok, false);
  assert.equal(later.reason, "expired");
  const other = await run(confirmUpdateReferralDatesTool, await caller("tok-demo"), { confirm_token: tok });
  assert.equal(other.ok, false, "another login can't confirm");
  assert.equal(saves, 0);
});

test("repeat confirm is idempotent", async () => {
  seed();
  const c = await caller();
  const { p, s } = await previewThenConfirm(c, { patient: "p4", type: "mri_ct", referral_id: "mr-1", scheduled_date: "12/24/2026" });
  assert.equal(s.ok, true);
  const before = saves;
  const again = await run(confirmUpdateReferralDatesTool, c, { confirm_token: p.data!.confirm_token });
  assert.equal(again.ok, true);
  assert.equal(again.data!.already_saved, true);
  assert.equal(saves, before);
  assert.equal(entry("p4", "mri_referrals", "mr-1").scheduledDate, "12/24/2026");
});

test("concurrent edit: date changed since preview refuses; unrelated change is kept (compare-and-swap retry)", async () => {
  seed();
  const c = await caller();
  let p = await run(updateReferralDatesTool, c, { patient: "p4", type: "mri_ct", referral_id: "mr-1", scheduled_date: "12/24/2026" });
  entry("p4", "mri_referrals", "mr-1").scheduledDate = "12/22/2026";
  rows.get("p4")!.v += 1;
  let s = await run(confirmUpdateReferralDatesTool, c, { confirm_token: p.data!.confirm_token });
  assert.equal(s.ok, false);
  assert.match(s.refusal!, /changed since the preview/);
  assert.equal(entry("p4", "mri_referrals", "mr-1").scheduledDate, "12/22/2026");

  p = await run(updateReferralDatesTool, c, { patient: "p4", type: "mri_ct", referral_id: "mr-1", received_date: "12/26/2026" });
  conflictOnce = true; // someone else saves between read and write
  entry("p4", "mri_referrals", "mr-1").findings = "edited by staff";
  s = await run(confirmUpdateReferralDatesTool, c, { confirm_token: p.data!.confirm_token });
  assert.equal(s.ok, true, s.refusal);
  assert.equal(entry("p4", "mri_referrals", "mr-1").reportReceivedDate, "12/26/2026");
  assert.equal(entry("p4", "mri_referrals", "mr-1").findings, "edited by staff", "concurrent edit not clobbered");
});

// ---- Auto-Notes --------------------------------------------------------------------

test("Auto-Notes: Report Received / Reviewed write the page's notes when rules are On; Scheduled/Completed write none", async () => {
  seed();
  autoNotes = rulesOn("mriReceived", "mriReviewed", "xrayReceived", "pmReceived");
  notesRow = { value: [{ id: "keep", patientId: "p4", text: "Keep me", date: "2026-12-01", author: "Owner", authorUserId: "", createdAt: "x", updatedAt: "x" }], v: 3 };
  const c = await caller();
  let { p, s } = await previewThenConfirm(c, { patient: "p4", type: "mri_ct", referral_id: "mr-1", scheduled_date: "12/24/2026" });
  assert.deepEqual(p.data!.auto_notes, []);
  assert.equal(notes().length, 1);
  ({ p, s } = await previewThenConfirm(c, { patient: "p4", type: "mri_ct", referral_id: "mr-1", received_date: "12/26/2026", reviewed_date: "12/27/2026" }));
  assert.deepEqual(p.data!.auto_notes, ["MRI report received on 12/26/2026.", "MRI report reviewed on 12/27/2026."]);
  assert.deepEqual(s.data!.auto_notes_added, ["MRI report received on 12/26/2026.", "MRI report reviewed on 12/27/2026."]);
  assert.equal(notes().length, 3);
  assert.equal(notes()[0].text, "Keep me");
  await run(confirmUpdateReferralDatesTool, c, { confirm_token: p.data!.confirm_token });
  assert.equal(notes().length, 3, "repeat confirm doesn't duplicate notes");
  ({ s } = await previewThenConfirm(c, { patient: "p4", type: "specialist", received_date: "12/30/2026", reviewed_date: "12/31/2026" }));
  assert.deepEqual(s.data!.auto_notes_added, ["PM report received from Dr. Pine on 12/30/2026."], "no Specialist Reviewed rule");
});

(async () => {
  let fail = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      pass += 1;
      console.log("PASS", name);
    } catch (e) {
      fail += 1;
      console.log("FAIL", name, e instanceof Error ? e.stack : e);
    }
  }
  console.log(pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})();
