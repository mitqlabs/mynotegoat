/**
 * G.O.A.T.+ bulk check-in (goat_check_in_scheduled_visits +
 * goat_confirm_check_in_scheduled_visits). Fictional data only; in-memory stand-ins.
 * Run: npx tsx scripts/tests/mcp-bulk-check-in.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveSession, type McpCaller } from "../../src/lib/mcp/session";
import type { AppointmentRowLite, McpBackend, McpReader, McpUser, PatientRowLite } from "../../src/lib/mcp/reader";
import type { McpAppointmentStatusWriter } from "../../src/lib/mcp/appointment-status-writer";
import { registeredTools, runTool, mcpInstructions } from "../../src/lib/mcp/server";
import type { ToolDef } from "../../src/lib/mcp/tools/shared";
import { checkInScheduledVisitsTool, confirmCheckInScheduledVisitsTool, planCheckIn } from "../../src/lib/mcp/tools/bulk-check-in-tools";
import { decideFillVisit } from "../../src/lib/fill-plan-rules";
import { normalizeFillVisitStatus } from "../../src/lib/treatment-plan-fill";

let pass = 0;
const tests: Array<[string, () => unknown]> = [];
const test = (name: string, fn: () => unknown) => tests.push([name, fn]);

const OWNER = "11111111-1111-4111-8111-111111111111";
const STAFF = "33333333-3333-4333-8333-333333333333";
// 2026-12-16 20:00 UTC = 12:00 PM Pacific -> office today 2026-12-16.
const NOW = new Date("2026-12-16T20:00:00Z");
const SECRET = "test-secret-0123456789-abcdefghij";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = Record<string, any>;

let appts: AppointmentRowLite[] = [];
let writes = 0;
/** Simulate someone changing an appointment between the re-read and the guarded write. */
let raceChange: Record<string, string> = {};
let kvSwitch: Record<string, unknown> = { enabled: true, timezone: "America/Los_Angeles", allowWrites: true };

const ap = (id: string, patient: string, date: string, status: string, type = "Personal Injury Office Visit", time = "09:00"): AppointmentRowLite => ({
  id, patient_id: patient, patient_name: "Test", provider: "", location: "", appointment_type: type, room: "", date, start_time: time, duration_min: 30, status,
});

function reset() {
  writes = 0;
  raceChange = {};
  appts = [
    ap("a1", "p1", "2026-12-01", "Scheduled"),
    ap("a2", "p1", "2026-12-03", "Canceled"),
    ap("a3", "p1", "2026-12-05", "No Show"),
    ap("a4", "p1", "2026-12-07", "Reschedule"),
    ap("a5", "p1", "2026-12-08", "Check In"),
    ap("a6", "p1", "2026-12-09", "Check Out"),
    ap("a7", "p1", "2026-12-10", "Scheduled"),
    ap("a8", "p1", "2026-12-16", "Scheduled"),
    ap("a9", "p1", "2026-12-18", "Scheduled"),
    ap("a10", "p1", "2026-12-22", "Scheduled"),
    ap("b1", "p2", "2026-12-02", "Scheduled"),
  ];
}
reset();

const statusWriter: McpAppointmentStatusWriter = {
  async checkInScheduledAppointment(_ws, pid, id) {
    if (raceChange[id]) {
      const r = appts.find((x) => x.id === id);
      if (r) r.status = raceChange[id];
      delete raceChange[id];
    }
    const row = appts.find((x) => x.id === id && x.patient_id === pid);
    if (!row || row.status !== "Scheduled") return { ok: false, error: "no longer Scheduled", conflict: true };
    row.status = "Check In";
    writes += 1;
    return { ok: true };
  },
};

const patients: PatientRowLite[] = [
  { id: "p1", full_name: "Garcia, Ofelia", dob: "01/02/1990", case_status: "Active" },
  { id: "p2", full_name: "Other, Person", dob: "01/02/1980", case_status: "Active" },
  { id: "p3", full_name: "Closed, Case", dob: "01/02/1970", case_status: "Settled" },
] as unknown as PatientRowLite[];

function backend(): McpBackend {
  const users: Record<string, McpUser> = {
    "tok-owner": { id: OWNER, email: "o@example.test", email_confirmed_at: "2026-01-01" },
    "tok-staff": { id: STAFF, email: "s@example.test", email_confirmed_at: "2026-01-01" },
  };
  const reader = {
    async memberRow(uid: string) {
      return { ok: true as const, data: uid === STAFF ? { workspace_owner_id: OWNER, label: "Staff", permissions: { roleTier: "staff", pages: { appointments: "view" } } } : null };
    },
    async profile() {
      return { ok: true as const, data: { approval_status: "approved", is_admin: false } };
    },
    async kv(_ws: string, keys: string[]) {
      const all: Record<string, unknown> = {
        "casemate.role-settings.v1": { rolePages: { staff: { appointments: "view" } } },
        "casemate.mcp-connector.v1": kvSwitch,
        "casemate.office-settings.v1": { officeName: "Test" },
        "casemate.case-statuses.v1": { statuses: [{ name: "Active" }, { name: "Settled", isCaseClosed: true }] },
      };
      const m = new Map<string, unknown>();
      for (const k of keys) if (k in all) m.set(k, all[k]);
      return { ok: true as const, data: m };
    },
    async patients() {
      return { ok: true as const, data: structuredClone(patients) };
    },
    async appointments(_ws: string, range: { patientIds?: string[] }) {
      const list = range.patientIds?.length ? appts.filter((a) => range.patientIds!.includes(a.patient_id)) : appts;
      return { ok: true as const, data: structuredClone(list) };
    },
  } as unknown as McpReader;
  return {
    getUser: async (t: string) => users[t] ?? null,
    readerFor: () => reader,
    writerFor: () => ({ insertPatient: async () => ({ ok: false as const, error: "no" }), insertAppointment: async () => ({ ok: false as const, error: "no" }) }),
    appointmentStatusFor: () => statusWriter,
    auditFor: () => ({ append: async () => true }),
  } as unknown as McpBackend;
}

async function caller(token = "tok-owner", o: { referralWrites?: boolean } = {}): Promise<McpCaller> {
  const r = await resolveSession(token, backend(), { demoOnly: false, confirmSecret: SECRET, referralWrites: o.referralWrites ?? true });
  assert.ok(r.ok, "caller");
  return (r as { ok: true; caller: McpCaller }).caller;
}
async function run(tool: unknown, c: McpCaller, args: unknown): Promise<{ ok: boolean; data?: Loose; refusal?: string; reason?: string }> {
  return (await runTool(tool as ToolDef, c, args, NOW)) as never;
}
const st = (id: string) => appts.find((a) => a.id === id)!.status;
async function preview(c: McpCaller, args: Loose) {
  return run(checkInScheduledVisitsTool, c, args);
}
async function confirmTok(c: McpCaller, tok: string) {
  return run(confirmCheckInScheduledVisitsTool, c, { confirm_token: tok });
}

test("registry: tools offered only with the referral writes flag; instructions mention them", () => {
  const off = registeredTools({ writesEnabled: true }).map((t) => t.name);
  assert.ok(!off.includes("goat_check_in_scheduled_visits"));
  const on = registeredTools({ writesEnabled: false, referralWrites: true }).map((t) => t.name);
  assert.ok(on.includes("goat_check_in_scheduled_visits"));
  assert.ok(on.includes("goat_confirm_check_in_scheduled_visits"));
  assert.match(mcpInstructions(false, true), /goat_confirm_check_in_scheduled_visits/);
});

test("gates: flag off, G.O.A.T.+ Write off, Schedule view-only role refuse and save nothing", async () => {
  reset();
  kvSwitch = { enabled: true, timezone: "America/Los_Angeles", allowWrites: true };
  let r = await preview(await caller("tok-owner", { referralWrites: false }), { patient_id: "p1" });
  assert.equal(r.ok, false);
  kvSwitch = { enabled: true, timezone: "America/Los_Angeles" };
  r = await preview(await caller(), { patient_id: "p1" });
  assert.equal(r.ok, false);
  assert.match(r.refusal!, /G\.O\.A\.T\.\+ Write/);
  kvSwitch = { enabled: true, timezone: "America/Los_Angeles", allowWrites: true };
  r = await preview(await caller("tok-staff"), { patient_id: "p1" });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "role");
  const nonDemo = { ...(await caller()), demoOnly: true, demo: false } as McpCaller;
  r = await preview(nonDemo, { patient_id: "p1" });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "demo");
  assert.equal(writes, 0);
});

test("preview saves nothing and lists only Scheduled on/before today, with skipped counts", async () => {
  reset();
  const c = await caller();
  const p = await preview(c, { patient_id: "p1" });
  assert.equal(p.ok, true, p.refusal);
  assert.equal(writes, 0);
  assert.deepEqual(p.data!.preview.will_check_in.map((x: Loose) => x.appointment_id), ["a1", "a7", "a8"]);
  assert.deepEqual(p.data!.preview.will_check_in[0], { appointment_id: "a1", date: "12/01/2026", date_iso: "2026-12-01", time: "9:00 AM", visit: "Personal Injury Office Visit", current_status: "Scheduled" });
  assert.deepEqual(p.data!.preview.skipped_by_status, { Canceled: 1, "No Show": 1, Rescheduled: 1, "Checked In": 1, "Checked Out": 1, "Future Scheduled": 2 });
  assert.equal(p.data!.preview.future_scheduled_skipped, 2);
  assert.ok(p.data!.warnings.some((w: string) => /future Scheduled/.test(w)));
  assert.ok(p.data!.confirm_token);
  assert.equal(st("a1"), "Scheduled");
});

test("confirm: Scheduled -> Check In (the UI's stored value); every other status untouched; other patients untouched", async () => {
  reset();
  const c = await caller();
  const p = await preview(c, { patient: "Ofelia Garcia" });
  const s = await confirmTok(c, p.data!.confirm_token);
  assert.equal(s.ok, true, s.refusal);
  assert.equal(s.data!.checked_in_count, 3);
  assert.deepEqual([st("a1"), st("a7"), st("a8")], ["Check In", "Check In", "Check In"]);
  assert.deepEqual([st("a2"), st("a3"), st("a4"), st("a5"), st("a6"), st("a9"), st("a10"), st("b1")], ["Canceled", "No Show", "Reschedule", "Check In", "Check Out", "Scheduled", "Scheduled", "Scheduled"]);
  assert.equal(writes, 3);
  // Confirming twice saves nothing new.
  const again = await confirmTok(c, p.data!.confirm_token);
  assert.equal(again.ok, true);
  assert.equal(again.data!.checked_in_count, 0);
  assert.equal(again.data!.already_checked_in.length, 3);
  assert.equal(writes, 3);
});

test("compatibility: after check-in, Fill Treatment Plan no longer says 'Not checked in yet'", async () => {
  reset();
  const c = await caller();
  const before = decideFillVisit({ dateIso: "2026-12-10", sourceIso: "2026-12-01", todayIso: "2026-12-16", status: normalizeFillVisitStatus(st("a7")), note: null });
  assert.equal(before && before.action === "skip" ? before.reason : "", "Not checked in yet");
  const p = await preview(c, { patient_id: "p1" });
  await confirmTok(c, p.data!.confirm_token);
  const after = decideFillVisit({ dateIso: "2026-12-10", sourceIso: "2026-12-01", todayIso: "2026-12-16", status: normalizeFillVisitStatus(st("a7")), note: null });
  assert.notEqual(after && after.action === "skip" ? after.kind : "", "notCheckedIn");
  // The UI writes "Check In"; our write uses the same stored value.
  const src = readFileSync(join(__dirname, "../../src/lib/mcp/appointment-status-writer.ts"), "utf8");
  assert.match(src, /\.update\(\{ status: "Check In" \}\)/);
  assert.match(src, /\.eq\("status", "Scheduled"\)/);
});

test("date range filtering (start_date / end_date)", async () => {
  reset();
  const c = await caller();
  let p = await preview(c, { patient_id: "p1", start_date: "2026-12-02", end_date: "12/10/2026" });
  assert.deepEqual(p.data!.preview.will_check_in.map((x: Loose) => x.appointment_id), ["a7"]);
  p = await preview(c, { patient_id: "p1", end_date: "2026-12-01" });
  assert.deepEqual(p.data!.preview.will_check_in.map((x: Loose) => x.appointment_id), ["a1"]);
  p = await preview(c, { patient_id: "p1", start_date: "2026-12-10", end_date: "2026-12-01" });
  assert.equal(p.ok, false);
  p = await preview(c, { patient_id: "p1", start_date: "2026-13-40" });
  assert.equal(p.ok, false);
});

test("future guard: future end_date without include_future leaves future out; include_future includes them", async () => {
  reset();
  const c = await caller();
  let p = await preview(c, { patient_id: "p1", end_date: "2026-12-31" });
  assert.deepEqual(p.data!.preview.will_check_in.map((x: Loose) => x.appointment_id), ["a1", "a7", "a8"]);
  assert.equal(p.data!.preview.future_scheduled_skipped, 2);
  assert.ok(p.data!.warnings.some((w: string) => /include_future/.test(w)));
  p = await preview(c, { patient_id: "p1", include_future: true });
  assert.deepEqual(p.data!.preview.will_check_in.map((x: Loose) => x.appointment_id), ["a1", "a7", "a8", "a9", "a10"]);
  assert.equal(p.data!.preview.future_scheduled_skipped, 0);
  p = await preview(c, { patient_id: "p1", include_future: true, start_date: "2026-12-17", end_date: "2026-12-20" });
  assert.deepEqual(p.data!.preview.will_check_in.map((x: Loose) => x.appointment_id), ["a9"]);
});

test("appointment_ids targets only those; non-Scheduled or other patient's ids reported and untouched", async () => {
  reset();
  const c = await caller();
  const p = await preview(c, { patient_id: "p1", appointment_ids: ["a7", "a2", "b1", "nope"] });
  assert.deepEqual(p.data!.preview.will_check_in.map((x: Loose) => x.appointment_id), ["a7"]);
  assert.ok(p.data!.warnings.some((w: string) => /a2 \(Canceled\)/.test(w)));
  assert.ok(p.data!.warnings.some((w: string) => /b1/.test(w) && /nope/.test(w)));
  const s = await confirmTok(c, p.data!.confirm_token);
  assert.equal(s.data!.checked_in_count, 1);
  assert.equal(st("a7"), "Check In");
  assert.equal(st("a1"), "Scheduled");
  assert.equal(st("a2"), "Canceled");
  assert.equal(st("b1"), "Scheduled");
});

test("race: an appointment changed after the preview is left untouched on confirm", async () => {
  reset();
  const c = await caller();
  const p = await preview(c, { patient_id: "p1" });
  appts.find((a) => a.id === "a7")!.status = "Canceled";
  appts.find((a) => a.id === "a8")!.status = "No Show";
  const s = await confirmTok(c, p.data!.confirm_token);
  assert.equal(s.data!.checked_in_count, 1);
  assert.equal(st("a1"), "Check In");
  assert.equal(st("a7"), "Canceled");
  assert.equal(st("a8"), "No Show");
  assert.deepEqual(s.data!.skipped.map((x: Loose) => [x.appointment_id, x.current_status]), [["a7", "Canceled"], ["a8", "No Show"]]);
});

test("race: changed between the re-read and the write is caught by the guarded update", async () => {
  reset();
  const c = await caller();
  const p = await preview(c, { patient_id: "p1" });
  raceChange = { a7: "Reschedule" };
  const s = await confirmTok(c, p.data!.confirm_token);
  assert.equal(s.data!.checked_in_count, 2);
  assert.equal(st("a7"), "Reschedule");
  assert.ok(s.data!.skipped.some((x: Loose) => x.appointment_id === "a7" && /right before saving/.test(x.reason)));
});

test("bad / foreign tokens refused; nothing Scheduled -> no_change", async () => {
  reset();
  const c = await caller();
  const s = await confirmTok(c, "not-a-real-token-value");
  assert.equal(s.ok, false);
  assert.equal(writes, 0);
  const p = await preview(c, { patient_id: "p1", start_date: "2026-12-03", end_date: "2026-12-03" });
  assert.equal(p.data!.no_change, true);
  assert.equal(p.data!.confirm_token, undefined);
});

test("pure planner: legacy spellings are never targets; unknown status untouched", () => {
  const list = [ap("x1", "p1", "2026-12-01", "scheduled"), ap("x2", "p1", "2026-12-01", "Checked In"), ap("x3", "p1", "2026-12-01", "cancelled"), ap("x4", "p1", "2026-12-01", "Weird"), ap("x5", "p1", "12/02/2026", "Scheduled")];
  const plan = planCheckIn(list, "p1", { todayIso: "2026-12-16", includeFuture: false });
  assert.deepEqual(plan.targets.map((t) => t.appointment_id), ["x5"]);
  assert.deepEqual(plan.skipped, { "Checked In": 1, Canceled: 1, Other: 2 });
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
