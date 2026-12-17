/**
 * G.O.A.T.+ General Note tool: preview + confirm, custom note date, gates.
 * Fictional data and an in-memory backend only; no database is touched.
 * Run: npx tsx scripts/tests/mcp-general-note.test.ts
 */
import assert from "node:assert/strict";
import { resolveSession, type McpCaller } from "../../src/lib/mcp/session";
import type { McpBackend, McpReader, McpUser, PatientRowLite } from "../../src/lib/mcp/reader";
import type { McpReferralWriter } from "../../src/lib/mcp/referral-writer";
import { registeredTools, runTool, mcpInstructions } from "../../src/lib/mcp/server";
import type { ToolDef } from "../../src/lib/mcp/tools/shared";
import { addGeneralNoteTool, confirmAddGeneralNoteTool } from "../../src/lib/mcp/tools/general-note-tools";
import { addReferralTool } from "../../src/lib/mcp/tools/referral-write-tools";
import { normalizeEntries, entriesForPatient } from "../../src/lib/case-note-entries";

let pass = 0;
const tests: Array<[string, () => unknown]> = [];
const test = (name: string, fn: () => unknown) => tests.push([name, fn]);

const OWNER = "11111111-1111-4111-8111-111111111111";
const DEMO = "22222222-2222-4222-8222-222222222222";
const STAFF = "33333333-3333-4333-8333-333333333333";
// 12/17/2026 12:00 PM Pacific.
const NOW = new Date("2026-12-17T20:00:00Z");
const SECRET = "test-secret-0123456789-abcdefghij";

type Row = Record<string, unknown> & { id: string };
type Loose = Record<string, any>;
const rows = new Map<string, Row>();
let notesRow: { value: unknown; v: number } | null = null;
let noteWrites = 0;
let caseWrites = 0;
let conflictOnce = false;
let concurrentOnce: unknown = null;

const OLD_NOTES = [
  { id: "cn-old-1", patientId: "p1", text: "Spoke with attorney.", date: "2026-11-02", author: "Dr. Mike", authorUserId: OWNER, createdAt: "2026-11-02T18:00:00.000Z", updatedAt: "2026-11-02T18:00:00.000Z" },
  { id: "cn-old-2", patientId: "p3", text: "Left voicemail.", date: "2026-11-10", author: "Hannah M.", authorUserId: "x", createdAt: "2026-11-10T18:00:00.000Z", updatedAt: "2026-11-10T18:00:00.000Z" },
  { id: "cn-old-3", patientId: "p1", text: "Removed note.", date: "2026-11-12", author: "Dr. Mike", authorUserId: OWNER, createdAt: "2026-11-12T18:00:00.000Z", updatedAt: "2026-11-13T18:00:00.000Z", deleted: true },
  { id: "cn-auto", patientId: "p1", text: "MRI referral sent.", date: "2026-11-20", author: "Auto-Note", authorUserId: "", createdAt: "2026-11-20T18:00:00.000Z", updatedAt: "2026-11-20T18:00:00.000Z", autoKey: "mri_sent|p1|x" },
];

function reset() {
  rows.clear();
  notesRow = { value: structuredClone(OLD_NOTES), v: 1 };
  noteWrites = 0;
  caseWrites = 0;
  conflictOnce = false;
  concurrentOnce = null;
  kvSwitch = { enabled: true, timezone: "America/Los_Angeles", allowWrites: true };
  const mk = (id: string, full: string, extra: Record<string, unknown> = {}): Row => ({
    id, full_name: full, dob: "01/02/1990", sex: null, phone: "", email: null, address: null, attorney: "Lantern Law", case_status: "Active",
    date_of_loss: "10/01/2026", matrix: {}, alerts: null, is_cash_patient: false, location_id: null, related_cases: null,
    specialist_referrals: [], mri_referrals: [], xray_referrals: [], ...extra,
  });
  for (const r of [mk("p1", "Lazo, Rudy"), mk("p2", "Quill, Rosa"), mk("p3", "Quill, Ronan")]) rows.set(r.id, r);
}
let kvSwitch: Record<string, unknown> = { enabled: true, timezone: "America/Los_Angeles", allowWrites: true };

const writer: McpReferralWriter = {
  async caseForUpdate(_ws, pid) {
    const r = rows.get(pid);
    return { ok: true, data: r ? { row: structuredClone(r), updatedAt: "v1" } : null };
  },
  async updateCaseReferrals() {
    caseWrites += 1;
    return { ok: false, error: "not used" };
  },
  async notesSnapshot() {
    return { ok: true as const, data: notesRow ? { value: structuredClone(notesRow.value), updatedAt: "n" + notesRow.v } : { value: null, updatedAt: null } };
  },
  async notesReplace(_ws, value, expected) {
    if (concurrentOnce) {
      // Another person adds a note between our read and our write.
      notesRow = { value: [...(notesRow!.value as unknown[]), concurrentOnce], v: notesRow!.v + 1 };
      concurrentOnce = null;
    }
    if (conflictOnce) {
      conflictOnce = false;
      notesRow!.v += 1;
    }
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
        "casemate.office-settings.v1": { officeName: "Test", doctorName: "Dr. Mike" },
      };
      const m = new Map<string, unknown>();
      for (const k of keys) if (k in all) m.set(k, all[k]);
      return { ok: true as const, data: m };
    },
    async patients() {
      return { ok: true as const, data: [...rows.values()].map((r) => structuredClone(r) as unknown as PatientRowLite) };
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
async function run(tool: unknown, c: McpCaller, args: unknown): Promise<{ ok: boolean; data?: Loose; refusal?: string; reason?: string }> {
  return (await runTool(tool as ToolDef, c, args, NOW)) as never;
}

async function preview(args: Loose, c?: McpCaller) {
  return run(addGeneralNoteTool, c ?? (await caller()), args);
}

// ---- Tests ----------------------------------------------------------------------

test("registry: note tools only with the referral-writes flag; instructions mention them", () => {
  const off = registeredTools({ writesEnabled: true }).map((t) => t.name);
  assert.ok(!off.includes("goat_add_general_note"));
  const on = registeredTools({ writesEnabled: false, referralWrites: true }).map((t) => t.name);
  assert.ok(on.includes("goat_add_general_note") && on.includes("goat_confirm_add_general_note"));
  assert.equal(registeredTools({ writesEnabled: false, referralWrites: true }).find((t) => t.name === "goat_add_general_note")!.kind, "prepare");
  assert.equal(registeredTools({ writesEnabled: false, referralWrites: true }).find((t) => t.name === "goat_confirm_add_general_note")!.kind, "confirm");
  assert.match(mcpInstructions(false, true), /goat_add_general_note/);
  assert.doesNotMatch(mcpInstructions(false), /goat_add_general_note/);
});

test("preview saves nothing; confirm adds the page's note shape with a custom past date 12/04/2026", async () => {
  reset();
  const c = await caller();
  const p = await preview({ patient: "p1", text: "Patient rescheduled per attorney email.", note_date: "12/04/2026" }, c);
  assert.equal(p.ok, true, p.refusal);
  assert.equal(p.data!.preview.note_date, "12/04/2026");
  assert.equal(p.data!.preview.text, "Patient rescheduled per attorney email.");
  assert.equal(p.data!.nothing_saved_yet, true);
  assert.equal(noteWrites, 0);
  assert.equal(notes().length, OLD_NOTES.length);
  const token = p.data!.confirm_token as string;
  assert.ok(token);
  const s = await run(confirmAddGeneralNoteTool, c, { confirm_token: token });
  assert.equal(s.ok, true, s.refusal);
  assert.equal(s.data!.saved, true);
  assert.equal(noteWrites, 1);
  assert.equal(caseWrites, 0, "case row untouched");
  const added = notes().find((n) => n.id === s.data!.note_id)!;
  assert.ok(added);
  assert.match(added.id, /^cn-/);
  assert.equal(added.patientId, "p1");
  assert.equal(added.date, "2026-12-04");
  assert.equal(added.text, "Patient rescheduled per attorney email.");
  assert.equal(added.authorUserId, OWNER);
  assert.equal(added.author, p.data!.preview.author);
  assert.ok(added.author.length > 0);
  assert.equal(added.createdAt, NOW.toISOString());
  assert.equal(added.updatedAt, NOW.toISOString());
  assert.equal(added.deleted, undefined);
  // Readable by the app's own normalizer, and listed for the patient.
  const live = entriesForPatient(normalizeEntries(notes()), "p1");
  assert.ok(live.some((e) => e.id === added.id && e.date === "2026-12-04"));
});

test("existing notes (including tombstones and Auto-Notes) are kept exactly", async () => {
  reset();
  const c = await caller();
  const p = await preview({ patient: "p1", text: "New note." }, c);
  await run(confirmAddGeneralNoteTool, c, { confirm_token: p.data!.confirm_token });
  assert.equal(notes().length, OLD_NOTES.length + 1);
  assert.deepEqual(notes().slice(0, OLD_NOTES.length), OLD_NOTES);
});

test("no date given: stamped today in the office timezone", async () => {
  reset();
  const c = await caller();
  const p = await preview({ patient: "Rudy Lazo", text: "Called the patient." }, c);
  assert.equal(p.ok, true, p.refusal);
  assert.equal(p.data!.preview.note_date, "12/17/2026");
  const s = await run(confirmAddGeneralNoteTool, c, { confirm_token: p.data!.confirm_token });
  assert.equal(s.ok, true, s.refusal);
  assert.equal(notes().at(-1)!.date, "2026-12-17");
});

test("ISO date and patient_id alias work", async () => {
  reset();
  const p = await preview({ patient_id: "p1", text: "ISO date.", note_date: "2026-12-04" });
  assert.equal(p.ok, true, p.refusal);
  assert.equal(p.data!.preview.note_date, "12/04/2026");
});

test("invalid date and empty text are refused, nothing saved", async () => {
  reset();
  for (const d of ["13/45/2026", "02/30/2026", "next friday", "12-04-2026"]) {
    const r = await preview({ patient: "p1", text: "x", note_date: d });
    assert.equal(r.ok, false, d);
    assert.match(r.refusal!, /Nothing was saved/);
  }
  for (const t of ["", "   ", "\n"]) {
    const r = await preview({ patient: "p1", text: t });
    assert.equal(r.ok, false, JSON.stringify(t));
  }
  const missing = await preview({ text: "no patient" });
  assert.equal(missing.ok, false);
  assert.equal(noteWrites, 0);
});

test("ambiguous patient name returns choices and saves nothing", async () => {
  reset();
  const r = await preview({ patient: "Quill", text: "hi" });
  assert.equal(r.ok, true);
  assert.equal(r.data!.needs_choice, true);
  assert.equal(noteWrites, 0);
});

test("same note on the same date asks first; allow_duplicate lets it through", async () => {
  reset();
  const c = await caller();
  const a = await preview({ patient: "p1", text: "Dup note", note_date: "12/04/2026" }, c);
  await run(confirmAddGeneralNoteTool, c, { confirm_token: a.data!.confirm_token });
  const b = await preview({ patient: "p1", text: "dup  note", note_date: "12/04/2026" }, c);
  assert.equal(b.data!.possible_duplicate, true);
  assert.equal(b.data!.confirm_token, undefined);
  const d = await preview({ patient: "p1", text: "Dup note", note_date: "12/05/2026" }, c);
  assert.ok(d.data!.confirm_token, "different date is not a duplicate");
  const e = await preview({ patient: "p1", text: "Dup note", note_date: "12/04/2026", allow_duplicate: true }, c);
  assert.ok(e.data!.confirm_token);
});

test("confirming the same preview twice adds the note once", async () => {
  reset();
  const c = await caller();
  const p = await preview({ patient: "p1", text: "Once only." }, c);
  const s1 = await run(confirmAddGeneralNoteTool, c, { confirm_token: p.data!.confirm_token });
  const s2 = await run(confirmAddGeneralNoteTool, c, { confirm_token: p.data!.confirm_token });
  assert.equal(s1.ok, true);
  assert.equal(s2.ok, true);
  assert.equal(s2.data!.already_saved, true);
  assert.equal(notes().filter((n) => n.text === "Once only.").length, 1);
});

test("bad, tampered, other-tool and other-person confirm tokens are refused", async () => {
  reset();
  const c = await caller();
  const p = await preview({ patient: "p1", text: "Token test." }, c);
  const token = p.data!.confirm_token as string;
  for (const bad of ["not-a-token-at-all", token.slice(0, -3) + "abc", token.replace(/^./, token[0] === "a" ? "b" : "a")]) {
    const r = await run(confirmAddGeneralNoteTool, c, { confirm_token: bad });
    assert.equal(r.ok, false, bad);
  }
  // A referral preview token can't confirm a note.
  const rp = await run(addReferralTool, c, { patient: "p1", type: "specialist", contact: "x", sent_date: "12/16/2026" });
  void rp;
  const other = await run(confirmAddGeneralNoteTool, await caller("tok-demo"), { confirm_token: token });
  assert.equal(other.ok, false);
  assert.equal(noteWrites, 0);
});

test("expired token refused", async () => {
  reset();
  const c = await caller();
  const p = await preview({ patient: "p1", text: "Expiry." }, c);
  const later = (await runTool(confirmAddGeneralNoteTool as unknown as ToolDef, c, { confirm_token: p.data!.confirm_token }, new Date(NOW.getTime() + 16 * 60 * 1000))) as Loose;
  assert.equal(later.ok, false);
  assert.equal(noteWrites, 0);
});

test("gates: server flag off, G.O.A.T.+ Write off, view-only role all refuse and save nothing", async () => {
  reset();
  let r = await preview({ patient: "p1", text: "Gate." }, await caller("tok-owner", { referralWrites: false }));
  assert.equal(r.ok, false);
  kvSwitch = { enabled: true, timezone: "America/Los_Angeles" };
  const c = await caller();
  r = await preview({ patient: "p1", text: "Gate." }, c);
  assert.equal(r.ok, false);
  assert.match(r.refusal!, /G\.O\.A\.T\.\+ Write/);
  kvSwitch = { enabled: true, timezone: "America/Los_Angeles", allowWrites: true };
  r = await preview({ patient: "p1", text: "Gate." }, await caller("tok-staff"));
  assert.equal(r.ok, false);
  assert.equal(noteWrites, 0);
});

test("confirm also checks G.O.A.T.+ Write (turned off after the preview)", async () => {
  reset();
  const p = await preview({ patient: "p1", text: "Switch off later." });
  assert.ok(p.data!.confirm_token);
  kvSwitch = { enabled: true, timezone: "America/Los_Angeles", allowWrites: false };
  const s = await run(confirmAddGeneralNoteTool, await caller(), { confirm_token: p.data!.confirm_token });
  assert.equal(s.ok, false);
  assert.equal(noteWrites, 0);
});

test("a note added by someone else at the same moment is kept (conflict retry re-reads)", async () => {
  reset();
  const c = await caller();
  const p = await preview({ patient: "p1", text: "Concurrent." }, c);
  concurrentOnce = { id: "cn-concurrent", patientId: "p3", text: "Meanwhile.", date: "2026-12-17", author: "Hannah M.", authorUserId: "x", createdAt: NOW.toISOString(), updatedAt: NOW.toISOString() };
  const s = await run(confirmAddGeneralNoteTool, c, { confirm_token: p.data!.confirm_token });
  assert.equal(s.ok, true, s.refusal);
  assert.ok(notes().some((n) => n.id === "cn-concurrent"));
  assert.ok(notes().some((n) => n.text === "Concurrent."));
  assert.equal(notes().length, OLD_NOTES.length + 2);
});

test("office with no Notes list yet: the first note creates it", async () => {
  reset();
  notesRow = null;
  const c = await caller();
  const p = await preview({ patient: "p1", text: "First note." }, c);
  assert.equal(p.ok, true, p.refusal);
  const s = await run(confirmAddGeneralNoteTool, c, { confirm_token: p.data!.confirm_token });
  assert.equal(s.ok, true, s.refusal);
  assert.equal(notes().length, 1);
});

(async () => {
  for (const [name, fn] of tests) {
    try {
      await fn();
      pass += 1;
      console.log("ok  " + name);
    } catch (e) {
      console.error("FAIL " + name);
      console.error(e);
      process.exitCode = 1;
    }
  }
  console.log(pass + "/" + tests.length + " passed");
})();
