/**
 * G.O.A.T.+ referral tools: lookup (read-only), add referral and update Sent Date
 * (preview + confirm, off by default). Fictional data only.
 * Run: npx tsx scripts/tests/mcp-referral-tools.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveSession, type McpCaller } from "../../src/lib/mcp/session";
import type { McpBackend, McpReader, McpUser, PatientRowLite } from "../../src/lib/mcp/reader";
import type { McpReferralWriter, ReferralColumn } from "../../src/lib/mcp/referral-writer";
import { mcpReferralWritesEnabled } from "../../src/lib/mcp/config";
import { registeredTools, runTool, mcpInstructions } from "../../src/lib/mcp/server";
import type { ToolDef } from "../../src/lib/mcp/tools/shared";
import {
  addReferralTool,
  confirmAddReferralTool,
  confirmUpdateSentDateTool,
  pickRegions,
  referralEmailsTool,
  updateSentDateTool,
} from "../../src/lib/mcp/tools/referral-write-tools";
import { includeImagingFields } from "../../src/lib/specialist-include-imaging";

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

// ---- Registry and gates ---------------------------------------------------------

test("server flag: referral writes need MCP_CONNECTOR_REFERRAL_WRITES_ENABLED and a confirm secret", () => {
  assert.equal(mcpReferralWritesEnabled({}), false);
  assert.equal(mcpReferralWritesEnabled({ MCP_CONNECTOR_REFERRAL_WRITES_ENABLED: "1" }), false);
  assert.equal(mcpReferralWritesEnabled({ MCP_CONNECTOR_REFERRAL_WRITES_ENABLED: "1", MCP_CONFIRM_SECRET: SECRET }), true);
  assert.equal(mcpReferralWritesEnabled({ MCP_CONNECTOR_WRITES_ENABLED: "1", MCP_CONFIRM_SECRET: SECRET }), false);
});

test("registry: lookup always offered; write tools only with the referral flag", () => {
  const off = registeredTools({ writesEnabled: false }).map((t) => t.name);
  assert.ok(off.includes("goat_referral_emails"));
  assert.ok(!off.some((n) => /add_referral|sent_date/.test(n)));
  assert.equal(registeredTools({ writesEnabled: false }).find((t) => t.name === "goat_referral_emails")!.kind, "read");
  const on = registeredTools({ writesEnabled: false, referralWrites: true }).map((t) => t.name);
  for (const n of ["goat_add_referral", "goat_confirm_add_referral", "goat_update_referral_sent_date", "goat_confirm_update_referral_sent_date"]) assert.ok(on.includes(n), n);
  assert.ok(!on.includes("goat_prepare_new_patient"), "Phase 2 writes stay separate");
  assert.match(mcpInstructions(false, true), /goat_add_referral/);
  assert.doesNotMatch(mcpInstructions(false), /goat_add_referral/);
});

test("gates: flag off, office switch off, demo-only, and view-only role all refuse and save nothing", async () => {
  reset();
  kvSwitch = { enabled: true, timezone: "America/Los_Angeles", allowWrites: true };
  let r = await run(addReferralTool, await caller("tok-owner", { referralWrites: false }), { patient: "p1", type: "specialist", contact: "Dr. Oak", sent_date: "12/16/2026" });
  assert.equal(r.ok, false);
  kvSwitch = { enabled: true, timezone: "America/Los_Angeles" };
  r = await run(addReferralTool, await caller(), { patient: "p1", type: "specialist", contact: "Dr. Oak", sent_date: "12/16/2026" });
  assert.equal(r.ok, false);
  assert.match(r.refusal!, /G\.O\.A\.T\.\+ Write/);
  kvSwitch = { enabled: true, timezone: "America/Los_Angeles", allowWrites: true };
  const refusedSession = await resolveSession("tok-owner", backend(), { demoOnly: true, confirmSecret: SECRET, referralWrites: true });
  assert.equal(refusedSession.ok, false, "demo-only: a real office can't even connect");
  r = await run(updateSentDateTool, await caller("tok-staff"), { patient: "p3", type: "specialist", referral_id: "sp-1", new_sent_date: "12/16/2026" });
  assert.equal(r.ok, false);
  assert.equal(saves, 0);
  // Demo Office with the flag and its switch on works.
  const d = await run(addReferralTool, await caller("tok-demo", { demoOnly: true }), { patient: "p1", type: "specialist", contact: "Dr. Oak", sent_date: "12/16/2026" });
  assert.equal(d.ok, true);
  assert.ok(d.data!.confirm_token);
});

// ---- Lookup ---------------------------------------------------------------------

test("lookup: specialist email + attorney email in one call; legacy category maps to Specialist", async () => {
  reset();
  const c = await caller("tok-owner", { referralWrites: false });
  let r = await run(referralEmailsTool, c, { patient: "Rosa Quill", type: "specialist", contact: "dr oak" });
  assert.equal(r.ok, true);
  assert.equal(r.data!.contact.email, "oak@example.test");
  assert.equal(r.data!.attorney.email, "intake@lantern.example");
  assert.equal(r.data!.email_cc, "intake@lantern.example");
  r = await run(referralEmailsTool, c, { patient_id: "p1", type: "specialist", contact: "c3" });
  assert.equal(r.data!.contact.name, "Dr. Pine");
  r = await run(referralEmailsTool, c, { query: "p3", type: "mri_ct", contact: "Maple MRI" });
  assert.equal(r.data!.contact.name, "Maple MRI");
  assert.equal(r.data!.attorney.name, "Self (no attorney)");
  assert.equal(saves, 0);
});

test("lookup: ambiguous contact or patient returns candidates", async () => {
  const c = await caller();
  let r = await run(referralEmailsTool, c, { patient: "p1", type: "mri_ct", contact: "Cedar" });
  assert.equal(r.data!.needs_confirmation, true);
  assert.equal(r.data!.candidates.length, 2);
  r = await run(referralEmailsTool, c, { patient: "Quill", type: "specialist", contact: "Dr. Oak" });
  assert.equal(r.data!.needs_choice, true);
  r = await run(referralEmailsTool, c, { patient: "p1", type: "specialist", contact: "Lantern Law" });
  assert.equal(r.data!.needs_confirmation, true, "an attorney isn't a specialist");
});

// ---- Add referral ---------------------------------------------------------------

test("add specialist: preview saves nothing; confirm saves the page's Add Specialist entry with Include Imaging", async () => {
  reset();
  const c = await caller();
  const p = await run(addReferralTool, c, { patient: "p1", type: "specialist", contact: "Dr. Oak", sent_date: "12/16/2026", include_imaging: true });
  assert.equal(p.ok, true, p.refusal);
  assert.equal(p.data!.nothing_saved_yet, true);
  assert.equal(saves, 0);
  assert.equal(list("p1", "specialist_referrals").length, 0);
  const s = await run(confirmAddReferralTool, c, { confirm_token: p.data!.confirm_token });
  assert.equal(s.ok, true, s.refusal);
  const saved = list("p1", "specialist_referrals");
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0], {
    id: "sp-" + NOW.getTime(),
    specialist: "Dr. Oak",
    sentDate: "12/16/2026",
    scheduledDate: "",
    completedDate: "",
    reportReceivedDate: "",
    reportReviewedDate: "",
    recommendations: "",
    includeImagingFindings: true,
    imagingFindingsMode: "both",
  });
  assert.equal((rows.get("p1")!.row.matrix as Loose).specialistSent, "2026-12-16");
  assert.equal((rows.get("p1")!.row.matrix as Loose).initialExam, "2026-10-05", "other matrix fields kept");
  const again = await run(confirmAddReferralTool, c, { confirm_token: p.data!.confirm_token });
  assert.equal(again.data!.already_saved, true);
  assert.equal(list("p1", "specialist_referrals").length, 1);
});

test("add specialist: include_imaging false saves off; omitted leaves the fields unset like Add Specialist", async () => {
  reset();
  const c = await caller();
  let p = await run(addReferralTool, c, { patient: "p1", type: "specialist", contact: "Dr. Oak", sent_date: "today", include_imaging: false });
  await run(confirmAddReferralTool, c, { confirm_token: p.data!.confirm_token });
  assert.equal(list("p1", "specialist_referrals")[0].imagingFindingsMode, "none");
  assert.equal(list("p1", "specialist_referrals")[0].includeImagingFindings, false);
  p = await run(addReferralTool, c, { patient: "p2", type: "specialist", contact: "Dr. Oak", sent_date: "today" });
  await run(confirmAddReferralTool, c, { confirm_token: p.data!.confirm_token });
  assert.ok(!("imagingFindingsMode" in list("p2", "specialist_referrals")[0]));
  assert.equal(list("p2", "specialist_referrals")[0].sentDate, "12/16/2026");
  assert.deepEqual(includeImagingFields(true), { includeImagingFindings: true, imagingFindingsMode: "both" });
});

test("add MRI: same entry as Add MRI / CT Sent, regions with sides, matrix mriSent", async () => {
  reset();
  const c = await caller();
  const p = await run(addReferralTool, c, { patient: "p1", type: "mri_ct", contact: "Cedar Imaging", sent_date: "12/21/2026", regions: ["cervical", "lumbar", "left shoulder"] });
  assert.equal(p.ok, true, p.refusal);
  const s = await run(confirmAddReferralTool, c, { confirm_token: p.data!.confirm_token });
  assert.equal(s.ok, true, s.refusal);
  assert.deepEqual(list("p1", "mri_referrals")[0], {
    sentDate: "12/21/2026",
    center: "Cedar Imaging",
    isCt: false,
    regions: ["Cervical", "Lumbar", "Shoulder"],
    lateralityByRegion: { Shoulder: "L" },
    flexExtRegions: [],
    scheduledDate: "",
    doneDate: "",
    reportReceivedDate: "",
    reportReviewedDate: "",
    findings: "",
    id: "mri-" + NOW.getTime(),
    modalityLabel: "MRI",
  });
  const m = rows.get("p1")!.row.matrix as Loose;
  assert.equal(m.mriSent, "2026-12-21");
  assert.equal(m.mriScheduled, "");
});

test("add X-Ray: xray entry and matrix; missing regions refused; bad region refused", async () => {
  reset();
  const c = await caller();
  const p = await run(addReferralTool, c, { patient: "p1", type: "xray", contact: "c4", sent_date: "12/16/2026", regions: [{ region: "Lumbar" }, { region: "Knee", side: "Right" }] });
  assert.equal(p.ok, true, p.refusal);
  await run(confirmAddReferralTool, c, { confirm_token: p.data!.confirm_token });
  const e = list("p1", "xray_referrals")[0];
  assert.equal(e.modalityLabel, "X-Ray");
  assert.equal(e.id, "xray-" + NOW.getTime());
  assert.ok(!("isCt" in e));
  assert.deepEqual(e.lateralityByRegion, { Knee: "R" });
  assert.equal((rows.get("p1")!.row.matrix as Loose).xraySent, "2026-12-16");
  let r = await run(addReferralTool, c, { patient: "p2", type: "mri_ct", contact: "Cedar Imaging", sent_date: "today" });
  assert.equal(r.ok, false);
  r = await run(addReferralTool, c, { patient: "p2", type: "mri_ct", contact: "Cedar Imaging", sent_date: "today", regions: ["Humerus"] });
  assert.equal(r.ok, false, "Humerus is X-Ray only");
  assert.equal(pickRegions(["Brain"], "mri").regions[0], "Brain");
});

test("add: ambiguous contact, duplicate, bad token, wrong tool token, conflict retry", async () => {
  reset();
  const c = await caller();
  let r = await run(addReferralTool, c, { patient: "p1", type: "xray", contact: "Cedar", sent_date: "today", regions: ["Lumbar"] });
  assert.equal(r.data!.needs_confirmation, true);
  assert.equal(saves, 0);
  r = await run(addReferralTool, c, { patient: "Quill", type: "specialist", contact: "Dr. Oak", sent_date: "today" });
  assert.equal(r.data!.needs_choice, true);
  const p = await run(addReferralTool, c, { patient: "p1", type: "specialist", contact: "Dr. Oak", sent_date: "12/16/2026" });
  conflictOnce = true;
  const s = await run(confirmAddReferralTool, c, { confirm_token: p.data!.confirm_token });
  assert.equal(s.ok, true, s.refusal);
  assert.equal(list("p1", "specialist_referrals").length, 1);
  const dup = await run(addReferralTool, c, { patient: "p1", type: "specialist", contact: "Dr. Oak", sent_date: "12/16/2026" });
  assert.equal(dup.data!.possible_duplicate, true);
  const bad = await run(confirmAddReferralTool, c, { confirm_token: p.data!.confirm_token + "x" });
  assert.equal(bad.ok, false);
  const wrong = await run(confirmUpdateSentDateTool, c, { confirm_token: p.data!.confirm_token });
  assert.equal(wrong.ok, false);
});

// ---- Update Sent Date -----------------------------------------------------------

test("update sent date: several matches ask; preview saves nothing; confirm changes only the Sent Date", async () => {
  reset();
  const c = await caller();
  let r = await run(updateSentDateTool, c, { patient: "p3", type: "specialist", contact: "Dr. Oak", new_sent_date: "12/10/2026" });
  assert.equal(r.data!.needs_choice, true);
  assert.equal(r.data!.referrals.length, 2);
  r = await run(updateSentDateTool, c, { patient: "p3", type: "specialist", contact: "Dr. Oak", current_sent_date: "11/01/2026", new_sent_date: "12/10/2026" });
  assert.ok(r.data!.confirm_token, JSON.stringify(r));
  assert.equal(saves, 0);
  const s = await run(confirmUpdateSentDateTool, c, { confirm_token: r.data!.confirm_token });
  assert.equal(s.ok, true, s.refusal);
  const l = list("p3", "specialist_referrals");
  assert.equal(l[0].sentDate, "12/10/2026");
  assert.equal(l[1].sentDate, "12/01/2026");
  assert.equal(l[0].recommendations, "");
  assert.equal((rows.get("p3")!.row.matrix as Loose).specialistSent, "2026-12-10");
  const again = await run(confirmUpdateSentDateTool, c, { confirm_token: r.data!.confirm_token });
  assert.equal(again.data!.already_saved, true);
});

test("update sent date: refuses if the Sent Date changed since the preview", async () => {
  reset();
  const c = await caller();
  const p = await run(updateSentDateTool, c, { patient: "p3", type: "specialist", referral_id: "sp-2", new_sent_date: "12/12/2026" });
  const row = rows.get("p3")!;
  (row.row.specialist_referrals as Loose[])[1].sentDate = "12/05/2026";
  const s = await run(confirmUpdateSentDateTool, c, { confirm_token: p.data!.confirm_token });
  assert.equal(s.ok, false);
  assert.equal(saves, 0);
});

test("MRI sent date update writes matrix mriSent like the page's editor", async () => {
  reset();
  const c = await caller();
  const p = await run(addReferralTool, c, { patient: "p1", type: "mri_ct", contact: "Cedar Imaging", sent_date: "12/21/2026", regions: ["Lumbar"] });
  await run(confirmAddReferralTool, c, { confirm_token: p.data!.confirm_token });
  const id = list("p1", "mri_referrals")[0].id;
  const u = await run(updateSentDateTool, c, { patient: "p1", type: "mri_ct", referral_id: id, new_sent_date: "12/22/2026" });
  const s = await run(confirmUpdateSentDateTool, c, { confirm_token: u.data!.confirm_token });
  assert.equal(s.ok, true, s.refusal);
  assert.equal(list("p1", "mri_referrals")[0].sentDate, "12/22/2026");
  assert.equal((rows.get("p1")!.row.matrix as Loose).mriSent, "2026-12-22");
});

test("referral writer only updates one referral column with an updated_at check", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/mcp/referral-writer.ts"), "utf8");
  // Only the Notes log may be inserted (first Auto-Note in an office with no Notes yet), into workspace_kv, key NOTES_KEY.
  assert.doesNotMatch(src, /\.upsert\(|\.delete\(|\.rpc\(/);
  assert.equal((src.match(/\.insert\(/g) ?? []).length, 1);
  assert.match(src, /from\("workspace_kv"\)\.insert\(\{ workspace_id: workspaceId, key: NOTES_KEY, value \}\)/);
  assert.match(src, /\.update\(\{ value \}\)\n\s*\.eq\("workspace_id", workspaceId\)\n\s*\.eq\("key", NOTES_KEY\)/);
  assert.match(src, /\.eq\("updated_at", expectedUpdatedAt\)/);
});

// ---- Auto-Notes (the office's automatic referral "sent" note) ------------------------

test("Auto-Note: rules Off (default) writes no note, same as the page", async () => {
  reset();
  const c = await caller();
  const p = await run(addReferralTool, c, { patient: "p1", type: "specialist", contact: "Dr. Oak", sent_date: "12/16/2026" });
  assert.equal(p.data!.auto_note, null);
  const r = await run(confirmAddReferralTool, c, { confirm_token: p.data!.confirm_token });
  assert.equal(r.ok, true);
  assert.equal(r.data!.auto_note_added, null);
  assert.equal(noteWrites, 0);
});

test("Auto-Note: rule On, preview shows the page's sent note; confirm writes it once with the page's entry shape", async () => {
  reset();
  autoNotes = rulesOn("pmSent", "mriSent");
  const c = await caller();
  const p = await run(addReferralTool, c, { patient: "p1", type: "specialist", contact: "Dr. Oak", sent_date: "12/16/2026" });
  assert.equal(p.data!.auto_note, "PM referral sent to Dr. Oak on 12/16/2026.");
  assert.ok(p.data!.will_save.some((w: string) => w.includes("PM referral sent to Dr. Oak on 12/16/2026.")));
  assert.equal(noteWrites, 0, "preview saves nothing");
  const r = await run(confirmAddReferralTool, c, { confirm_token: p.data!.confirm_token });
  assert.equal(r.ok, true);
  assert.equal(r.data!.auto_note_added, "PM referral sent to Dr. Oak on 12/16/2026.");
  assert.match(r.data!.summary, /Auto-Note added to Notes/);
  assert.equal(notes().length, 1);
  const n = notes()[0];
  assert.equal(n.patientId, "p1");
  assert.equal(n.author, "Auto-Note");
  assert.equal(n.text, "PM referral sent to Dr. Oak on 12/16/2026.");
  assert.equal(n.date, "2026-12-16");
  assert.equal(n.autoKey, "pmSent|p1|" + list("p1", "specialist_referrals")[0].id + ":2026-12-16");
  const again = await run(confirmAddReferralTool, c, { confirm_token: p.data!.confirm_token });
  assert.equal(again.ok, true);
  assert.equal(notes().length, 1, "repeat confirm does not duplicate the note");
  assert.equal(list("p1", "specialist_referrals").length, 1);
  // MRI uses the MRI rule and center name.
  const m = await run(addReferralTool, c, { patient: "p1", type: "mri_ct", contact: "Maple MRI", sent_date: "12/16/2026", regions: ["Cervical"] });
  assert.equal(m.data!.auto_note, "MRI referral sent to Maple MRI on 12/16/2026.");
  const mr = await run(confirmAddReferralTool, c, { confirm_token: m.data!.confirm_token });
  assert.equal(mr.data!.auto_note_added, "MRI referral sent to Maple MRI on 12/16/2026.");
  assert.equal(notes().length, 2);
});

test("Auto-Note: sent date edit writes the sent note for the new date, like the page's editor", async () => {
  reset();
  autoNotes = rulesOn("pmSent");
  notesRow = { value: [{ id: "keep", patientId: "p2", text: "Keep me", date: "2026-12-01", author: "Owner", authorUserId: "", createdAt: "x", updatedAt: "x" }], v: 3 };
  const c = await caller();
  const p = await run(updateSentDateTool, c, { patient: "p3", type: "specialist", referral_id: "sp-1", new_sent_date: "12/18/2026" });
  assert.equal(p.data!.auto_note, "PM referral sent to Dr. Oak on 12/18/2026.");
  const r = await run(confirmUpdateSentDateTool, c, { confirm_token: p.data!.confirm_token });
  assert.equal(r.ok, true);
  assert.equal(r.data!.auto_note_added, "PM referral sent to Dr. Oak on 12/18/2026.");
  assert.equal(notes().length, 2);
  assert.equal(notes()[0].text, "Keep me", "existing notes are kept");
  assert.equal(notes()[1].autoKey, "pmSent|p3|sp-1:2026-12-18");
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
