/**
 * G.O.A.T. Connector (MCP) Phase 1A: switches, sign-in checks, role scoping,
 * the first read-only tools, the real MCP handshake, and a read-only guard.
 * Made-up fixtures only (no patient data, no network, no database).
 * Run: npx tsx scripts/tests/mcp-connector.test.ts
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createMcpHandler } from "mcp-handler";
import { mcpConnectorEnabled, mcpDemoOnly, mcpAuthServerUrl, normalizeConnectorSwitch } from "../../src/lib/mcp/config";
import { resolveSession, bearerToken, CANT_VERIFY, type McpCaller } from "../../src/lib/mcp/session";
import type { AppointmentRowLite, McpBackend, McpReader, McpUser, PatientRowLite } from "../../src/lib/mcp/reader";
import { registerGoatServer, registeredTools, runTool } from "../../src/lib/mcp/server";
import { getPatientTool, scheduleDayTool, searchPatientsTool, visitsTool, whoamiTool } from "../../src/lib/mcp/tools/read-tools";
import { isoDateInZone, parseDateInput } from "../../src/lib/mcp/tools/shared";
import type { ToolDef } from "../../src/lib/mcp/tools/shared";

let pass = 0;
const tests: Array<[string, () => unknown]> = [];
function test(name: string, fn: () => unknown) {
  tests.push([name, fn]);
}

// ---- Fixtures (fictional) -------------------------------------------------
const OWNER = "11111111-1111-4111-8111-111111111111";
const DEMO = "22222222-2222-4222-8222-222222222222";
const STAFF = "33333333-3333-4333-8333-333333333333";
const MANAGER = "44444444-4444-4444-8444-444444444444";
const OFF_MEMBER = "55555555-5555-4555-8555-555555555555";
const STRANGER = "66666666-6666-4666-8666-666666666666";
const NOW = new Date("2026-12-08T18:00:00Z"); // 10:00 AM in Los Angeles, Tue 12/08/2026

const office = {
  officeName: "Sunny Spine Demo",
  multiLocation: true,
  locations: [
    { id: "loc-a", name: "Sunny Spine Alder", nickname: "Alder", city: "Alder" },
    { id: "loc-b", name: "Sunny Spine Birch", nickname: "Birch", city: "Birch" },
  ],
  deletePassword: "never-returned",
};

function pat(id: string, full: string, extra: Partial<PatientRowLite> = {}): PatientRowLite {
  return {
    id, full_name: full, dob: "01/02/1990", sex: null, phone: "(555) 010-0000", email: null, address: null,
    attorney: "Lantern Law", case_status: "Active", date_of_loss: "10/01/2026", matrix: { initialExam: "10/05/2026" },
    alerts: null, is_cash_patient: false, location_id: "loc-a", related_cases: null, ...extra,
  };
}
const patients: PatientRowLite[] = [
  pat("p1", "Quill, Rosa", { matrix: { initialExam: "10/05/2026", discharge: "12/01/2026", reExam1: "11/05/2026" }, alerts: ["Latex allergy"] }),
  pat("p2", "Quill, Ronan", { location_id: "loc-b" }),
  pat("p3", "Ember, Tobin", { attorney: "Self", is_cash_patient: false, location_id: "loc-b" }),
  pat("p4", "Fable, Nikolay", { location_id: "loc-a" }),
  pat("p5", "Gale, Ivy", { attorney: "", matrix: {} }),
];
function ap(id: string, pid: string, date: string, status: string, type = "Office Visit", time = "09:00", storedName = ""): AppointmentRowLite {
  return { id, patient_id: pid, patient_name: storedName, provider: "Dr. Wren", location: "", appointment_type: type, room: "", date, start_time: time, duration_min: 15, status };
}
const appts: AppointmentRowLite[] = [
  ap("a1", "p1", "2026-11-20", "Check Out"),
  ap("a2", "p1", "2026-12-01", "Check Out", "Re-Exam"),
  ap("a3", "p1", "2026-12-03", "No Show"),
  ap("a4", "p1", "2026-12-08", "Scheduled", "Office Visit", "14:00"),
  ap("a5", "p1", "2026-12-10", "Scheduled", "Spinal Decompression - L/S"),
  ap("a6", "p1", "2026-12-12", "Canceled"),
  ap("a7", "p4", "2026-12-08", "Check In", "Office Visit", "09:30", "Fable, Nikolai"),
  ap("a8", "p2", "2026-12-08", "Scheduled", "Office Visit", "11:00"),
  ap("a9", "p1", "2026-12-02", "Scheduled"),
];

type Members = Record<string, { workspace_owner_id: string; label: string; permissions: unknown } | "error">;
const members: Members = {
  [STAFF]: { workspace_owner_id: OWNER, label: "Pat Front Desk", permissions: { roleTier: "staff", hiddenSections: ["additionalDetails"] } },
  [MANAGER]: { workspace_owner_id: OWNER, label: "Morgan Manager", permissions: { roleTier: "manager" } },
  [OFF_MEMBER]: { workspace_owner_id: OWNER, label: "Gone", permissions: { roleTier: "staff", disabled: true } },
};

const writes: string[] = [];
function fakeBackend(opts: { kv?: Record<string, unknown>; memberError?: boolean; kvError?: boolean } = {}): McpBackend {
  const users: Record<string, McpUser> = {
    "tok-owner": { id: OWNER, email: "owner@example.test", email_confirmed_at: "2026-01-01" },
    "tok-demo": { id: DEMO, email: "demo@example.test", app_metadata: { demo_office: true }, email_confirmed_at: "2026-01-01" },
    "tok-staff": { id: STAFF, email: "staff@example.test", email_confirmed_at: "2026-01-01" },
    "tok-manager": { id: MANAGER, email: "mgr@example.test", email_confirmed_at: "2026-01-01" },
    "tok-off": { id: OFF_MEMBER, email: "off@example.test", email_confirmed_at: "2026-01-01" },
    "tok-stranger": { id: STRANGER, email: "x@example.test", email_confirmed_at: "2026-01-01" },
  };
  const kvBase: Record<string, unknown> = {
    "casemate.office-settings.v1": office,
    "casemate.mcp-connector.v1": { enabled: true, timezone: "America/Los_Angeles" },
    ...(opts.kv ?? {}),
  };
  const reader: McpReader = new Proxy({
    async memberRow(userId: string) {
      if (opts.memberError) return { ok: false as const, error: "boom" };
      const m = members[userId];
      if (m === "error") return { ok: false as const, error: "boom" };
      return { ok: true as const, data: m ?? null };
    },
    async profile(userId: string) {
      return { ok: true as const, data: userId === STRANGER ? { approval_status: "pending", is_admin: false } : { approval_status: "approved", is_admin: false } };
    },
    async kv(workspaceId: string, keys: string[]) {
      if (opts.kvError) return { ok: false as const, error: "boom" };
      const map = new Map<string, unknown>();
      if (workspaceId === `${OWNER}:main-office` || workspaceId === `${DEMO}:demo-office`) {
        for (const k of keys) if (k in kvBase) map.set(k, kvBase[k]);
      }
      return { ok: true as const, data: map };
    },
    async patients(workspaceId: string) {
      return { ok: true as const, data: workspaceId.startsWith(OWNER) || workspaceId.startsWith(DEMO) ? patients : [] };
    },
    async appointments(_ws: string, range: { from?: string; to?: string; patientIds?: string[] }) {
      return {
        ok: true as const,
        data: appts
          .filter((a) => (!range.from || a.date >= range.from) && (!range.to || a.date <= range.to) && (!range.patientIds || range.patientIds.includes(a.patient_id)))
          .sort((x, y) => (x.date + x.start_time).localeCompare(y.date + y.start_time)),
      };
    },
  }, {
    get(target, prop) {
      if (!(prop in target)) writes.push(String(prop));
      return (target as Record<string | symbol, unknown>)[prop];
    },
  }) as McpReader;
  return { getUser: async (t) => users[t] ?? null, readerFor: () => reader };
}

async function callerFor(token: string, opts: Parameters<typeof fakeBackend>[0] = {}): Promise<McpCaller> {
  const r = await resolveSession(token, fakeBackend(opts), { demoOnly: false });
  assert.ok(r.ok, `expected a caller for ${token}: ${!r.ok ? r.message : ""}`);
  return (r as { ok: true; caller: McpCaller }).caller;
}

async function run(tool: ToolDef, caller: McpCaller, args: unknown) {
  return runTool(tool as unknown as ToolDef, caller, args, NOW);
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = Record<string, any>;
function data(r: Awaited<ReturnType<typeof run>>): Loose {
  assert.ok(r.ok, `expected ok, got refusal: ${!r.ok ? r.refusal : ""}`);
  return (r as { ok: true; data: Loose }).data;
}

// ---- Switches --------------------------------------------------------------
test("connector is OFF unless MCP_CONNECTOR_ENABLED is on", () => {
  assert.equal(mcpConnectorEnabled({}), false);
  assert.equal(mcpConnectorEnabled({ MCP_CONNECTOR_ENABLED: "" }), false);
  assert.equal(mcpConnectorEnabled({ MCP_CONNECTOR_ENABLED: "maybe" }), false);
  assert.equal(mcpConnectorEnabled({ MCP_CONNECTOR_ENABLED: "1" }), true);
});
test("demo-only is ON unless explicitly turned off", () => {
  assert.equal(mcpDemoOnly({}), true);
  assert.equal(mcpDemoOnly({ MCP_CONNECTOR_DEMO_ONLY: "yes" }), true);
  assert.equal(mcpDemoOnly({ MCP_CONNECTOR_DEMO_ONLY: "0" }), false);
});
test("sign-in server is Supabase Auth on the same project", () => {
  assert.equal(mcpAuthServerUrl({ NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co/" }), "https://abc.supabase.co/auth/v1");
});
test("office switch defaults off; SOAP text can't be on while the switch is off", () => {
  assert.deepEqual(normalizeConnectorSwitch(null), { enabled: false, timezone: "America/Los_Angeles", soapText: false });
  assert.equal(normalizeConnectorSwitch({ enabled: false, soapText: true }).soapText, false);
  assert.equal(normalizeConnectorSwitch({ enabled: true, timezone: "Not/AZone" }).timezone, "America/Los_Angeles");
});
test("bearer token parsing", () => {
  assert.equal(bearerToken("Bearer abc.def"), "abc.def");
  assert.equal(bearerToken("bearer   xyz"), "xyz");
  assert.equal(bearerToken("Basic abc"), null);
  assert.equal(bearerToken(null), null);
});

// ---- Sign-in and scoping ---------------------------------------------------
test("no token / bad token → 401", async () => {
  assert.equal(((await resolveSession(null, fakeBackend(), { demoOnly: false })) as { status: number }).status, 401);
  assert.equal(((await resolveSession("nope", fakeBackend(), { demoOnly: false })) as { status: number }).status, 401);
});
test("demo-only: a real office login is refused, the Demo Office works", async () => {
  const real = await resolveSession("tok-owner", fakeBackend(), { demoOnly: true });
  assert.equal(real.ok, false);
  assert.equal((real as { status: number }).status, 403);
  const demo = await resolveSession("tok-demo", fakeBackend(), { demoOnly: true });
  assert.ok(demo.ok);
  const c = (demo as { caller: McpCaller }).caller;
  assert.equal(c.workspaceId, `${DEMO}:demo-office`);
  assert.equal(c.access.roleTier, "owner");
  assert.equal(c.demo, true);
});
test("membership lookup error fails CLOSED (never owner)", async () => {
  const r = await resolveSession("tok-staff", fakeBackend({ memberError: true }), { demoOnly: false });
  assert.equal(r.ok, false);
  assert.equal((r as { message: string }).message, CANT_VERIFY);
});
test("settings lookup error fails closed", async () => {
  const r = await resolveSession("tok-owner", fakeBackend({ kvError: true }), { demoOnly: false });
  assert.equal(r.ok, false);
  assert.equal((r as { message: string }).message, CANT_VERIFY);
});
test("disabled member and unapproved account are refused", async () => {
  assert.equal((await resolveSession("tok-off", fakeBackend(), { demoOnly: false })).ok, false);
  assert.equal((await resolveSession("tok-stranger", fakeBackend(), { demoOnly: false })).ok, false);
});
test("office switch off → 404 for that office", async () => {
  const r = await resolveSession("tok-owner", fakeBackend({ kv: { "casemate.mcp-connector.v1": { enabled: false } } }), { demoOnly: false });
  assert.equal((r as { status: number }).status, 404);
});
test("a member works inside the owner's workspace; the delete password is never carried", async () => {
  const c = await callerFor("tok-staff");
  assert.equal(c.workspaceId, `${OWNER}:main-office`);
  assert.equal(c.label, "Pat Front Desk");
  assert.equal((c.office as Record<string, unknown>).deletePassword, undefined);
});
test("Staff default grid: no Billing, no Statistics, no Settings", async () => {
  const c = await callerFor("tok-staff");
  assert.equal(c.access.roleTier, "staff");
  assert.equal(c.access.canView("billing"), false);
  assert.equal(c.access.canView("statistics"), false);
  assert.equal(c.access.canView("settings"), false);
  assert.equal(c.access.canView("appointments"), true);
  assert.equal(c.access.sectionHidden("additionalDetails"), true);
});
test("a customized role grid is followed (Manager without the Schedule)", async () => {
  const kv = { "casemate.role-settings.v1": { rolePages: { manager: { patients: "view", appointments: "none" }, staff: {} } } };
  const c = await callerFor("tok-manager", { kv });
  assert.equal(c.access.canView("appointments"), false);
  const r = await run(scheduleDayTool as unknown as ToolDef, c, {});
  assert.equal(r.ok, false);
  assert.match((r as { refusal: string }).refusal, /can't open the Schedule/);
  const v = await run(visitsTool as unknown as ToolDef, c, { patient: "p1", kind: "left" });
  assert.equal(v.ok, false);
});
test("an office-hidden module is off for the owner too", async () => {
  const c = await callerFor("tok-owner", { kv: { "casemate.module-visibility.v1": { appointments: false } } });
  assert.equal(c.access.canView("appointments"), false);
  const p = data(await run(getPatientTool as unknown as ToolDef, c, { patient: "p1" }));
  assert.equal(p.visits.available, false);
});

// ---- Tools -----------------------------------------------------------------
test("dates follow the office timezone", () => {
  assert.equal(isoDateInZone(new Date("2026-12-09T05:00:00Z"), "America/Los_Angeles"), "2026-12-08");
  assert.equal(parseDateInput("12/14/26", "2026-12-08"), "2026-12-14");
  assert.equal(parseDateInput("tomorrow", "2026-12-08"), "2026-12-09");
  assert.equal(parseDateInput("someday", "2026-12-08"), null);
});
test("goat_whoami: role, office, locations, today, areas", async () => {
  const d = data(await run(whoamiTool, await callerFor("tok-staff"), {}));
  assert.equal(d.role, "Staff");
  assert.equal(d.office, "Sunny Spine Demo");
  assert.equal(d.today, "12/08/2026");
  assert.equal(d.today_weekday, "Tuesday");
  assert.deepEqual(d.locations.map((l: { nickname: string }) => l.nickname), ["Alder", "Birch"]);
  assert.ok(d.cannot_open.includes("Billing"));
  assert.ok(d.can_open.includes("Schedule"));
  assert.equal(d.read_only, true);
  assert.ok(!JSON.stringify(d).includes("never-returned"));
});
test("goat_search_patients: two matches come back as a question", async () => {
  const d = data(await run(searchPatientsTool as unknown as ToolDef, await callerFor("tok-owner"), { query: "quill" }));
  assert.equal(d.count, 2);
  assert.equal(d.needs_choice, true);
  assert.equal(d.location_scope, "all 2 locations");
});
test("goat_search_patients: first-name-first order and location scope", async () => {
  const c = await callerFor("tok-owner");
  const d = data(await run(searchPatientsTool as unknown as ToolDef, c, { query: "Rosa Quill" }));
  assert.equal(d.count, 1);
  assert.equal(d.patients[0].name, "Rosa Quill");
  const b = data(await run(searchPatientsTool as unknown as ToolDef, c, { query: "quill", location: "birch" }));
  assert.equal(b.count, 1);
  assert.equal(b.location_scope, "Birch only");
  const bad = await run(searchPatientsTool as unknown as ToolDef, c, { query: "quill", location: "Mars" });
  assert.equal(bad.ok, false);
});
test("goat_get_patient: Self is no attorney; ambiguous name asks", async () => {
  const c = await callerFor("tok-owner");
  const d = data(await run(getPatientTool as unknown as ToolDef, c, { patient: "Tobin Ember" }));
  assert.equal(d.attorney, "no attorney");
  const amb = data(await run(getPatientTool as unknown as ToolDef, c, { patient: "Quill" }));
  assert.equal(amb.needs_choice, true);
});
test("goat_get_patient: last checked-out and next scheduled visit, alerts, intake", async () => {
  const d = data(await run(getPatientTool as unknown as ToolDef, await callerFor("tok-owner"), { patient: "p1" }));
  assert.equal(d.visits.last_checked_out.date, "12/01/2026");
  assert.equal(d.visits.next_scheduled.date, "12/08/2026");
  assert.deepEqual(d.alerts, ["Latex allergy"]);
  assert.equal(d.in_new_patient_intake, false);
  assert.equal(d.case_dates.discharge, "12/01/2026");
  assert.equal(d.case_number, "100126QURO");
  const gale = data(await run(getPatientTool as unknown as ToolDef, await callerFor("tok-owner"), { patient: "p5" }));
  assert.equal(gale.in_new_patient_intake, true);
});
test("goat_get_patient: a member's hidden panel is left out", async () => {
  const d = data(await run(getPatientTool as unknown as ToolDef, await callerFor("tok-staff"), { patient: "p1" }));
  assert.equal(d.case_dates.discharge, undefined);
  assert.equal(d.case_dates.re_exam_1, "11/05/2026");
});
test("goat_schedule_day: today, names from the patient's file, statuses", async () => {
  const d = data(await run(scheduleDayTool as unknown as ToolDef, await callerFor("tok-owner"), {}));
  assert.equal(d.date, "12/08/2026");
  assert.equal(d.is_today, true);
  assert.equal(d.total, 3);
  const fable = d.visits.find((v: { patient_id: string }) => v.patient_id === "p4");
  assert.equal(fable.patient, "Nikolay Fable"); // not the old copy on the visit
  assert.equal(fable.status, "Checked In");
  assert.equal(fable.time, "9:30 AM");
  const unchecked = data(await run(scheduleDayTool as unknown as ToolDef, await callerFor("tok-owner"), { unchecked_in_only: true }));
  assert.equal(unchecked.total, 2);
  const alder = data(await run(scheduleDayTool as unknown as ToolDef, await callerFor("tok-owner"), { location: "Alder" }));
  assert.equal(alder.total, 2);
  assert.equal(alder.location_scope, "Alder only");
});
test("goat_visits: left / last / next / completed / missed / range", async () => {
  const c = await callerFor("tok-owner");
  const left = data(await run(visitsTool as unknown as ToolDef, c, { patient: "p1", kind: "left" }));
  assert.equal(left.count, 2);
  assert.deepEqual(left.by_type, { "Office Visit": 1, "Spinal Decompression - L/S": 1 });
  assert.match(left.definition, /still marked Scheduled/);
  const last = data(await run(visitsTool as unknown as ToolDef, c, { patient: "p1", kind: "last" }));
  assert.equal(last.visit.date, "12/01/2026");
  assert.equal(last.visit.status_words, "checked out");
  const next = data(await run(visitsTool as unknown as ToolDef, c, { patient: "p1", kind: "next" }));
  assert.equal(next.visit.date, "12/08/2026");
  assert.equal(next.visit.time, "2:00 PM");
  assert.equal(data(await run(visitsTool as unknown as ToolDef, c, { patient: "p1", kind: "completed" })).count, 2);
  assert.equal(data(await run(visitsTool as unknown as ToolDef, c, { patient: "p1", kind: "missed" })).count, 1);
  const nov = data(await run(visitsTool as unknown as ToolDef, c, { patient: "p1", kind: "range", date_from: "12/01/2026", date_to: "12/05/2026" }));
  assert.equal(nov.count, 3);
  const past = nov.visits.find((v: { appointment_id: string }) => v.appointment_id === "a9");
  assert.equal(past.status_words, "never checked in");
  const noRange = await run(visitsTool as unknown as ToolDef, c, { patient: "p1", kind: "range" });
  assert.equal(noRange.ok, false);
  const typed = data(await run(visitsTool as unknown as ToolDef, c, { patient: "p1", kind: "left", type_query: "decompression" }));
  assert.equal(typed.count, 1);
});
test("bad input is a sentence, not a crash", async () => {
  const r = await run(visitsTool as unknown as ToolDef, await callerFor("tok-owner"), { patient: "p1", kind: "everything" });
  assert.equal(r.ok, false);
});

// ---- Registry and MCP handshake -------------------------------------------
test("Phase 1 registers only read tools", () => {
  const tools = registeredTools({ writesEnabled: false });
  assert.deepEqual(tools.map((t) => t.name), ["goat_whoami", "goat_search_patients", "goat_get_patient", "goat_schedule_day", "goat_visits"]);
  assert.ok(tools.every((t) => t.kind === "read"));
});
test("real MCP handshake: initialize, tools/list, tools/call", async () => {
  const caller = await callerFor("tok-demo");
  const handler = createMcpHandler((server) => registerGoatServer(server, caller, { writesEnabled: false, now: () => NOW }), {
    serverInfo: { name: "mynotegoat", version: "test" },
    instructions: "test",
  });
  const post = async (body: unknown) => {
    const res = await handler(new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
      body: JSON.stringify(body),
    }));
    const text = await res.text();
    const json = text.trim().startsWith("{") ? text : (text.split("\n").find((l) => l.startsWith("data:")) ?? "").slice(5);
    return { status: res.status, body: JSON.parse(json) };
  };
  const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
  assert.equal(init.status, 200);
  assert.equal(init.body.result.serverInfo.name, "mynotegoat");
  const list = await post({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
  const names = list.body.result.tools.map((t: { name: string }) => t.name);
  assert.equal(names.length, 5);
  assert.ok(list.body.result.tools.every((t: { annotations?: { readOnlyHint?: boolean } }) => t.annotations?.readOnlyHint === true));
  const call = await post({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "goat_schedule_day", arguments: { date: "today" } } });
  const payload = JSON.parse(call.body.result.content[0].text);
  assert.equal(payload.date, "12/08/2026");
  assert.equal(payload.total, 3);
});

// ---- Read-only guard -------------------------------------------------------
function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...filesUnder(p));
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}
test("no write calls and no service-role key in connector code", () => {
  const root = join(__dirname, "../../src");
  const files = [
    ...filesUnder(join(root, "lib/mcp")),
    ...filesUnder(join(root, "app/api/mcp")),
    ...filesUnder(join(root, "app/.well-known")),
    ...filesUnder(join(root, "app/mcp")),
  ];
  assert.ok(files.length >= 8);
  for (const f of files) {
    const src = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    assert.doesNotMatch(src, /\.(insert|update|upsert|delete|rpc)\s*\(/, `write call in ${f}`);
    assert.doesNotMatch(src, /SERVICE_ROLE|serviceKey|adminClient|supabase-admin/, `service role in ${f}`);
    assert.doesNotMatch(src, /localStorage/, `localStorage in ${f}`);
  }
});
test("tools only used the reader's read methods", () => {
  assert.deepEqual(writes.filter((w) => !["then", "constructor"].includes(w)), []);
});

(async () => {
  for (const [name, fn] of tests) {
    await fn();
    pass++;
    console.log("PASS", name);
  }
  console.log(`\n${pass} passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
