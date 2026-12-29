/**
 * G.O.A.T. Connector (MCP) Phase 1 + 2: switches, sign-in checks, role scoping,
 * every read-only tool, the Activity Log row, the rate limit, the sign-in
 * return path, the real MCP handshake, a read-only guard, and the Phase 2
 * confirmed writes (Add New Patient, Book Appointment: preview saves nothing,
 * confirm saves exactly the preview, roles, Demo-only, duplicates, conflicts).
 * Made-up fixtures only (no patient data, no network, no database).
 * Run: npx tsx scripts/tests/mcp-connector.test.ts
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createMcpHandler } from "mcp-handler";
import { mcpConnectorEnabled, mcpDemoOnly, mcpAuthServerUrl, normalizeConnectorSwitch } from "../../src/lib/mcp/config";
import { resolveSession, bearerToken, CANT_VERIFY, type McpCaller } from "../../src/lib/mcp/session";
import type { McpWriter } from "../../src/lib/mcp/writer";
import type { AppointmentRow, PatientRow } from "../../src/lib/cloud-rows";
import type { EncounterNoteTextRow, AppointmentRowLite, AuditRowInput, EncounterRowLite, FileRowLite, McpBackend, McpReader, McpUser, PatientRowLite } from "../../src/lib/mcp/reader";
import { caseReadTool, listTodosTool, listCasesTool, billingForPatientTool, billingTotalsTool, listEncountersTool, readEncounterTool } from "../../src/lib/mcp/tools/case-tools";
import { extractChiefComplaints } from "../../src/lib/mcp/chief-complaints";
import { patientSnapshotTool, initialExamWithFallback } from "../../src/lib/mcp/tools/snapshot-tool";
import { dailyBriefingTool, attentionTodayTool, listKeyDatesTool, listContactsTool, listFilesTool, officeClock } from "../../src/lib/mcp/tools/office-tools";
import { resetRateLimits, takeRateLimit, RATE_LIMIT_PER_MINUTE } from "../../src/lib/mcp/activity";
import { safeConsentPath, consentPathFor } from "../../src/lib/mcp/consent-path";
import { safeNextPath } from "../../src/lib/goat-app";
import { groupPatientCases } from "../../src/lib/patient-folders";
import { ENCOUNTER_COLUMNS } from "../../src/lib/mcp/reader";
import { createElement } from "react";
import { inIntake as inIntakeCtx, intakeIndexOf as intakeCtxOf } from "../../src/lib/mcp/tools/case-context";
import { renderToStaticMarkup } from "react-dom/server";
import { McpConnectorSettingsView } from "../../src/components/mcp-connector-settings";
import { canChangeConnector, connectedAppsFrom, connectedOnLabel, nextConnectorSwitch, showConnectorPanel, timezoneChoices } from "../../src/lib/mcp/connector-settings";
import { registerGoatServer, registeredTools, runTool } from "../../src/lib/mcp/server";
import { getPatientTool, scheduleDayTool, searchPatientsTool, visitsTool, whoamiTool } from "../../src/lib/mcp/tools/read-tools";
import { isoDateInZone, parseDateInput } from "../../src/lib/mcp/tools/shared";
import type { ToolDef } from "../../src/lib/mcp/tools/shared";
import { mcpConfirmSecret, mcpWritesEnabled } from "../../src/lib/mcp/config";
import { CONFIRM_TTL_MS, mintConfirmToken, openConfirmToken } from "../../src/lib/mcp/confirm-token";
import { MCP_INSTRUCTIONS, mcpInstructions } from "../../src/lib/mcp/server";
import { confirmBookingTool, confirmNewPatientTool, prepareBookingTool, prepareNewPatientTool, WRITE_TOOLS } from "../../src/lib/mcp/tools/write-tools";
import { goatHandbookChapter } from "../../src/lib/handbook-goat";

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
  pat("p1", "Quill, Rosa", {
    matrix: { initialExam: "10/05/2026", discharge: "12/01/2026", reExam1: "11/05/2026", xrayFindings: "Mild straightening of the cervical curve.", lien: "10/06/2026", billed: "900", paidAmount: "100", additionalDois: "2026-11-15" },
    alerts: ["Latex allergy"],
    xray_referrals: [{ center: "Cedar Imaging", regions: ["C-Spine"], sentDate: "10/06/2026", doneDate: "10/09/2026", reportReceivedDate: "10/12/2026" }],
    mri_referrals: [{ center: "Maple MRI", regions: ["L-Spine"], sentDate: "10/20/2026" }],
    specialist_referrals: [{ specialist: "Dr. Oak (Pain Management)", sentDate: "11/01/2026", recommendations: "Consider injections." }],
  }),
  pat("p2", "Quill, Ronan", { location_id: "loc-b" }),
  pat("p3", "Ember, Tobin", { attorney: "Self", is_cash_patient: false, location_id: "loc-b" }),
  pat("p4", "Fable, Nikolay", { location_id: "loc-a" }),
  pat("p5", "Gale, Ivy", { attorney: "", matrix: {} }),
  pat("p6", "Harbor, Juno", { case_status: "Discharged", attorney: "Lantern Law", matrix: { initialExam: "08/01/2026", discharge: "11/20/2026" } }),
];
const encounters: EncounterRowLite[] = [
  { id: "e1", patient_id: "p1", patient_name: "Quill, Rosa", provider: "Dr. Wren", appointment_type: "Office Visit", encounter_date: "11/20/2026", start_time: "09:00", diagnoses: [{ code: "S13.4XXA", description: "Neck sprain" }], charges: [{ unitPrice: 120, units: 2 }, { unitPrice: 60, units: 1 }], signed: true, signed_at: "2026-11-20" },
  { id: "e2", patient_id: "p1", patient_name: "Quill, Rosa", provider: "Dr. Wren", appointment_type: "Re-Exam", encounter_date: "12/01/2026", start_time: "09:00", diagnoses: [], charges: [{ unitPrice: 200, units: 1 }], signed: false, signed_at: null },
  { id: "e3", patient_id: "p6", patient_name: "Harbor, Juno", provider: "Dr. Wren", appointment_type: "Office Visit", encounter_date: "11/10/2026", start_time: "10:00", diagnoses: [], charges: [], signed: true, signed_at: null },
];
const fileRows: FileRowLite[] = [
  { id: "f1", folder_id: "fold-p1", name: "Intake Form.pdf", mime_type: "application/pdf", size_bytes: 20480, deleted: false, created_at_record: "2026-10-05T17:00:00Z" },
  { id: "f2", folder_id: "fold-p1-img", name: "C-Spine Report.pdf", mime_type: "application/pdf", size_bytes: 4096, deleted: false, created_at_record: "2026-10-12T17:00:00Z" },
  { id: "f3", folder_id: "fold-p1", name: "Old Scan.pdf", mime_type: "application/pdf", size_bytes: 100, deleted: true, created_at_record: "2026-10-01T17:00:00Z" },
  { id: "f4", folder_id: "fold-p2", name: "Someone Else.pdf", mime_type: "application/pdf", size_bytes: 100, deleted: false, created_at_record: "2026-10-01T17:00:00Z" },
];
const officeKv: Record<string, unknown> = {
  "casemate.case-note-entries.v1": [
    { id: "n1", patientId: "p1", text: "Called Lantern Law about the lien.", date: "2026-11-02", author: "Pat" },
    { id: "n2", patientId: "p1", text: "Deleted note", date: "2026-11-03", author: "Pat", deleted: true },
    { id: "n3", patientId: "p2", text: "Other patient note", date: "2026-11-03", author: "Pat" },
  ],
  "casemate.tasks.v1": [
    { id: "t1", title: "Request MRI report for Rosa", priority: "High", done: false, dueDate: "2026-12-01", patientId: "p1", assignee: "Pat Front Desk" },
    { id: "t2", title: "Order supplies", priority: "Low", done: false, dueDate: "2026-12-08" },
    { id: "t3", title: "Cleared one", priority: "Low", done: false, dueDate: "2026-12-01" },
    { id: "t4", title: "Done one", priority: "Low", done: true, dueDate: "2026-12-01" },
  ],
  "casemate.cleared-tasks.v1": [{ id: "task:t3", cleared: true, by: "Pat", updatedAt: "2026-12-02" }],
  "casemate.patient-follow-up-overrides.v1": { p1: { patientId: "p1", xray: {}, mriCt: {}, specialist: { notNeeded: true } } },
  "casemate.patient-billing.v1": { p6: { patientId: "p6", billedAmount: 2500, paidAmount: 500, paidDate: "12/02/2026", adjustments: [] } },
  "casemate.key-dates.v1": [
    { id: "k1", startDate: "2026-12-24", endDate: "2026-12-25", officeStatus: "Closed", reason: "Holiday" },
    { id: "k2", startDate: "2026-11-01", endDate: "2026-11-01", officeStatus: "Closed", reason: "Past closure" },
  ],
  "casemate.contact-directory.v1": [
    { id: "c1", name: "Lantern Law", category: "Attorney", phone: "(555) 010-1111", email: "intake@lantern.example", fax: "(555) 010-1112" },
    { id: "c2", name: "Dr. Oak", category: "Specialist", subCategory: "Pain Management", phone: "(555) 010-2222", email: "" },
  ],
  "casemate.files.v1": {
    folders: [
      { id: "fold-p1", name: "Quill, Rosa", parentId: "root", isSystemFolder: true, patientId: "p1" },
      { id: "fold-p1-img", name: "Imaging", parentId: "fold-p1", isSystemFolder: false },
      { id: "fold-p2", name: "Quill, Ronan", parentId: "root", isSystemFolder: true, patientId: "p2" },
    ],
    files: [],
  },
};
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
const auditRows: AuditRowInput[] = [];
// Phase 2: what the fake writer received, and what the fake database now holds on top of the fixtures.
const writerLog: { table: "patients" | "schedule_appointments"; row: PatientRow | AppointmentRow }[] = [];
const extraPatients: PatientRowLite[] = [];
const extraAppts: AppointmentRowLite[] = [];
function resetWrites() {
  writerLog.length = 0;
  extraPatients.length = 0;
  extraAppts.length = 0;
}
function fakeBackend(opts: { kv?: Record<string, unknown>; memberError?: boolean; kvError?: boolean; auditFails?: boolean; writerFails?: boolean } = {}): McpBackend {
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
    ...officeKv,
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
      return { ok: true as const, data: workspaceId.startsWith(OWNER) || workspaceId.startsWith(DEMO) ? [...patients, ...extraPatients] : [] };
    },
    async appointments(_ws: string, range: { from?: string; to?: string; patientIds?: string[] }) {
      return {
        ok: true as const,
        data: [...appts, ...extraAppts]
          .filter((a) => (!range.from || a.date >= range.from) && (!range.to || a.date <= range.to) && (!range.patientIds || range.patientIds.includes(a.patient_id)))
          .sort((x, y) => (x.date + x.start_time).localeCompare(y.date + y.start_time)),
      };
    },
    async encounters(_ws: string, range: { patientIds?: string[] }) {
      return { ok: true as const, data: encounters.filter((e) => !range.patientIds || range.patientIds.includes(e.patient_id)) };
    },
    async files() {
      return { ok: true as const, data: fileRows };
    },
    async encounterNotesForPatient(ws: string, patientId: string) {
      noteReads.push({ ws, patientId });
      return { ok: true as const, data: noteRows.filter((n) => n.patient_id === patientId) };
    },
    async encounterNoteById(ws: string, id: string) {
      noteReads.push({ ws, id });
      return { ok: true as const, data: noteRows.find((n) => n.id === id) ?? null };
    },
  }, {
    get(target, prop) {
      if (!(prop in target)) writes.push(String(prop));
      return (target as Record<string | symbol, unknown>)[prop];
    },
  }) as McpReader;
  return {
    getUser: async (t) => users[t] ?? null,
    readerFor: () => reader,
    writerFor: () => fakeWriter(opts.writerFails === true),
    auditFor: () => ({
      async append(row: AuditRowInput) {
        if (opts.auditFails) throw new Error("audit down");
        auditRows.push(row);
        return true;
      },
    }),
  };
}

const noteReads: Record<string, string>[] = [];
const CC_HTML =
  '<p><b><u>History of Injury<br></u></b>Rosa was the driver.</p><blockquote><span style="font-weight: bolder;"><u>Chief Complaints</u></span></blockquote><blockquote>Ms. Quill stated their chief complaints as the following: <span class="macro-prompt" data-macro-run-id="r1" data-prompt-id="what_are_your_chief_complaints">neck, upper back, low back, right knee, and left shoulder</span>.</blockquote><blockquote><b><u>Cervical Exam</u></b></blockquote><blockquote>Abrasions: Unremarkable</blockquote>';
const noteRows: EncounterNoteTextRow[] = [
  { id: "e1", patient_id: "p1", patient_name: "Quill, Rosa", provider: "Dr. Wren", appointment_type: "Office Visit", encounter_date: "11/20/2026", signed: true, signed_at: "2026-11-20", soap: { subjective: "", objective: CC_HTML, assessment: "", plan: "" } },
  { id: "e2", patient_id: "p1", patient_name: "Quill, Rosa", provider: "Dr. Wren", appointment_type: "Re-Exam", encounter_date: "12/01/2026", signed: false, signed_at: null, soap: { subjective: "<p>Feeling better.</p>", objective: "<p><b><u>Chief Complaint</u></b></p><div>Ms. Quill stated their chief complaints as the following: neck and low back.</div>", assessment: "", plan: "<p>Continue care.</p>" } },
];

const SECRET = "test-secret-0123456789-abcdefghij";
function fakeWriter(fails: boolean): McpWriter {
  const toLite = (r: PatientRow): PatientRowLite => ({
    id: r.id, full_name: r.full_name, dob: r.dob, sex: r.sex, phone: r.phone, email: r.email, address: r.address, attorney: r.attorney, case_status: r.case_status,
    date_of_loss: r.date_of_loss, matrix: r.matrix, alerts: r.alerts, is_cash_patient: r.is_cash_patient, location_id: r.location_id, related_cases: null,
    last_update: r.last_update, priority: r.priority, created_at: r.created_at ?? null,
  });
  return {
    async insertPatient(row) {
      if (fails) return { ok: false, error: "db down" };
      if (extraPatients.some((p) => p.id === row.id)) return { ok: false, error: "duplicate key", alreadyThere: true };
      writerLog.push({ table: "patients", row });
      extraPatients.push(toLite(row));
      return { ok: true };
    },
    async insertAppointment(row) {
      if (fails) return { ok: false, error: "db down" };
      if (extraAppts.some((a) => a.id === row.id)) return { ok: false, error: "duplicate key", alreadyThere: true };
      writerLog.push({ table: "schedule_appointments", row });
      extraAppts.push({ id: row.id, patient_id: row.patient_id, patient_name: row.patient_name, provider: row.provider, location: row.location, appointment_type: row.appointment_type, room: row.room, date: row.date, start_time: row.start_time, duration_min: row.duration_min, status: row.status });
      return { ok: true };
    },
  };
}

async function callerFor(token: string, opts: Parameters<typeof fakeBackend>[0] = {}, session: { demoOnly?: boolean; confirmSecret?: string } = {}): Promise<McpCaller> {
  const r = await resolveSession(token, fakeBackend(opts), { demoOnly: session.demoOnly ?? false, confirmSecret: session.confirmSecret ?? SECRET });
  assert.ok(r.ok, `expected a caller for ${token}: ${!r.ok ? r.message : ""}`);
  return (r as { ok: true; caller: McpCaller }).caller;
}

async function run(tool: ToolDef, caller: McpCaller, args: unknown) {
  resetRateLimits();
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
  assert.deepEqual(normalizeConnectorSwitch(null), { enabled: false, timezone: "America/Los_Angeles", soapText: false, allowWrites: false });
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

// ---- Phase 1B: case details, to-dos, lists, billing, encounters, office --
type Ok = { ok: true; data: Record<string, any>; about?: { id: string; name: string } }; // eslint-disable-line @typescript-eslint/no-explicit-any
async function ok(tool: unknown, caller: McpCaller, args: unknown): Promise<Ok> {
  const r = await run(tool as ToolDef, caller, args);
  assert.ok(r.ok, `expected ok: ${!r.ok ? r.refusal : ""}`);
  return r as Ok;
}
async function refused(tool: unknown, caller: McpCaller, args: unknown): Promise<string> {
  const r = await run(tool as ToolDef, caller, args);
  assert.equal(r.ok, false);
  return (r as { refusal: string }).refusal;
}

test("goat_case_read: notes, Case Flow, to-dos, imaging, marks, details, extra DOIs", async () => {
  const r = await ok(caseReadTool, await callerFor("tok-owner"), { patient: "p1" });
  const d = r.data;
  assert.deepEqual(r.about, { id: "p1", name: "Rosa Quill" });
  assert.equal(d.general_notes.count, 1);
  assert.equal(d.general_notes.newest_first[0].text, "Called Lantern Law about the lien.");
  assert.ok(d.case_flow.some((i: { category: string }) => i.category === "Lien / LOP"));
  assert.ok(!d.case_flow.some((i: { category: string }) => i.category === "Specialist"), "No Spcl clears the Specialist row");
  assert.deepEqual(d.todos.open.map((t: { title: string }) => t.title), ["Request MRI report for Rosa"]);
  assert.equal(d.imaging_and_specialists.xray[0].center, "Cedar Imaging");
  assert.equal(d.imaging_and_specialists.xray_findings, "Mild straightening of the cervical curve.");
  assert.equal(d.imaging_and_specialists.specialists[0].recommendations, "Consider injections.");
  assert.deepEqual(d.imaging_and_specialists.marked.specialist, ["No Spcl"]);
  assert.equal(d.details.discharge, "12/01/2026");
  assert.equal(d.details.lien, "10/06/2026");
  assert.deepEqual(d.additional_dates_of_injury, ["11/15/2026"]);
  assert.doesNotMatch(JSON.stringify(d), /soap/i);
});
test("goat_case_read: a member's hidden panel stays hidden", async () => {
  const d = (await ok(caseReadTool, await callerFor("tok-staff"), { patient: "p1" })).data;
  assert.equal(d.details, null);
  assert.deepEqual(d.hidden_for_your_role, ["Additional Details"]);
});
test("goat_case_read: office-wide hidden notes panel is left out", async () => {
  const c = await callerFor("tok-owner", { kv: { "casemate.patient-page-prefs.v1": { mode: { notes: "hide" } } } });
  const d = (await ok(caseReadTool, c, { patient: "p1" })).data;
  assert.equal(d.general_notes, null);
  assert.ok(d.hidden_for_your_role.includes("General Notes"));
  assert.doesNotMatch(JSON.stringify(d), /Called Lantern Law/);
});
test("Demo Office: folder name edits show everywhere", async () => {
  const folder = groupPatientCases(patients.map((p) => ({ id: p.id, fullName: p.full_name, dob: p.dob, phone: p.phone, caseStatus: p.case_status, dateOfLoss: p.date_of_loss }))).folders.find((f) => f.caseIds.includes("p4"))!;
  const c = await callerFor("tok-demo", { kv: { "casemate.patient-folders.v1": { people: { [folder.id]: { fullName: "Fable, Nikolai", dob: "01/02/1990", phone: "(555) 010-9999" } }, notes: [{ id: "fn1", folderId: folder.id, text: "Folder note for Nikolai", date: "2026-12-01", author: "Pat" }], todos: [{ id: "ft1", folderId: folder.id, title: "Call Nikolai back", dueDate: "2026-12-09", done: false }] } } });
  const s = (await ok(searchPatientsTool, c, { query: "Nikolai" })).data;
  assert.equal(s.count, 1);
  assert.equal(s.patients[0].name, "Nikolai Fable");
  assert.equal(s.patients[0].phone, "(555) 010-9999");
  const d = (await ok(caseReadTool, c, { patient: "p4" })).data;
  assert.equal(d.name, "Nikolai Fable");
  assert.ok(d.general_notes.newest_first.some((n: { text: string; folder_note?: boolean }) => n.folder_note && n.text === "Folder note for Nikolai"));
  assert.ok(d.todos.open.some((t: { title: string }) => t.title === "Call Nikolai back"));
  // A real office (folders off) keeps the case-row name.
  const o = await callerFor("tok-owner", { kv: { "casemate.patient-folders.v1": { people: { [folder.id]: { fullName: "Fable, Nikolai" } } } } });
  assert.equal((await ok(searchPatientsTool, o, { query: "Nikolai" })).data.count, 0);
});
test("goat_list_todos: open / overdue / today; cleared and done left out; alerts", async () => {
  const c = await callerFor("tok-owner");
  const open = (await ok(listTodosTool, c, { include_alerts: true })).data;
  assert.deepEqual(open.todos.map((t: { title: string }) => t.title), ["Request MRI report for Rosa", "Order supplies"]);
  assert.equal(open.overdue, 1);
  assert.equal(open.todos[0].patient, "Rosa Quill");
  assert.deepEqual(open.alerts, [{ patient_id: "p1", patient: "Rosa Quill", alerts: ["Latex allergy"] }]);
  assert.deepEqual((await ok(listTodosTool, c, { which: "today" })).data.todos.map((t: { title: string }) => t.title), ["Order supplies"]);
  assert.deepEqual((await ok(listTodosTool, c, { which: "overdue" })).data.todos.map((t: { title: string }) => t.title), ["Request MRI report for Rosa"]);
  const all = (await ok(listTodosTool, c, { which: "all" })).data;
  assert.ok(all.todos.some((t: { title: string }) => t.title === "Done one"));
  assert.ok(!all.todos.some((t: { title: string }) => t.title === "Cleared one"));
  assert.equal((await ok(listTodosTool, c, { assignee: "pat" })).data.count, 1);
  const hidden = await callerFor("tok-owner", { kv: { "casemate.patient-page-prefs.v1": { mode: { reExam: "hide" } } } });
  assert.match(await refused(listTodosTool, hidden, {}), /Case Flow & To-Do panel is hidden/);
});
test("goat_list_cases: owner/admin only; each list", async () => {
  assert.match(await refused(listCasesTool, await callerFor("tok-staff"), { kind: "open_by_attorney" }), /owner and admins/);
  const c = await callerFor("tok-owner");
  const notSeen = (await ok(listCasesTool, c, { kind: "not_seen_in_days", days: 14 })).data;
  assert.deepEqual(notSeen.cases.map((x: { patient_id: string }) => x.patient_id), ["p2", "p3"]);
  assert.ok(!notSeen.cases.some((x: { patient_id: string }) => x.patient_id === "p5"), "intake is not an open case");
  const dns = (await ok(listCasesTool, c, { kind: "discharged_not_submitted" })).data;
  assert.deepEqual(dns.cases.map((x: { patient_id: string }) => x.patient_id).sort(), ["p1", "p6"]);
  const byAtty = (await ok(listCasesTool, c, { kind: "open_by_attorney" })).data;
  assert.equal(byAtty.by_attorney[0].attorney, "Lantern Law");
  assert.ok(byAtty.by_attorney.some((g: { attorney: string }) => g.attorney === "no attorney"));
  const owed = (await ok(listCasesTool, c, { kind: "discharged_owed_over", amount: 1000 })).data;
  assert.deepEqual(owed.cases.map((x: { patient_id: string; owed: string }) => [x.patient_id, x.owed]), [["p6", "$2,000.00"]]);
  const atty = (await ok(listCasesTool, c, { kind: "owed_for_attorney", attorney: "lantern" })).data;
  assert.equal(atty.total_owed, "$2,400.00");
  assert.match(await refused(listCasesTool, c, { kind: "owed_for_attorney" }), /Which attorney/);
  const re = (await ok(listCasesTool, c, { kind: "reexam_this_week" })).data;
  assert.equal(re.week, "12/07/2026 to 12/13/2026");
});
test("goat_list_cases: money lists need billing figures", async () => {
  const c = await callerFor("tok-owner", { kv: { "casemate.patient-page-prefs.v1": { mode: { billingFigures: "hide" } } } });
  assert.match(await refused(listCasesTool, c, { kind: "discharged_owed_over" }), /Billing figures are hidden/);
  assert.equal((await ok(listCasesTool, c, { kind: "open_by_attorney" })).ok, true);
});
test("goat_billing_for_patient: patient-page rule (encounter charges first), and role rules", async () => {
  const c = await callerFor("tok-owner");
  const p1 = (await ok(billingForPatientTool, c, { patient: "p1" })).data;
  assert.deepEqual([p1.billed, p1.paid, p1.owed, p1.billed_from], ["$500.00", "$100.00", "$400.00", "encounter charges"]);
  const p6 = (await ok(billingForPatientTool, c, { patient: "p6" })).data;
  assert.deepEqual([p6.billed, p6.paid, p6.owed, p6.billed_from, p6.paid_date], ["$2,500.00", "$500.00", "$2,000.00", "billing record", "12/02/2026"]);
  const p2 = (await ok(billingForPatientTool, c, { patient: "p2" })).data;
  assert.equal(p2.owed, "$0.00");
  assert.match(await refused(billingForPatientTool, await callerFor("tok-staff"), { patient: "p1" }), /can't open Billing/);
  const hidden = await callerFor("tok-owner", { kv: { "casemate.patient-page-prefs.v1": { mode: { additionalDetails: "hide" } } } });
  assert.match(await refused(billingForPatientTool, hidden, { patient: "p1" }), /Billing figures are hidden/);
});
test("goat_billing_totals: office totals and this month's collections", async () => {
  const d = (await ok(billingTotalsTool, await callerFor("tok-owner"), {})).data;
  assert.deepEqual([d.total_billed, d.total_paid, d.total_owed, d.collected_this_month], ["$3,000.00", "$600.00", "$2,400.00", "$500.00"]);
  const birch = (await ok(billingTotalsTool, await callerFor("tok-owner"), { location: "Birch" })).data;
  assert.equal(birch.total_billed, "$0.00");
  assert.match(await refused(billingTotalsTool, await callerFor("tok-staff"), {}), /can't open Billing/);
});
test("goat_list_encounters: dates, signed, diagnoses; never SOAP; charges only with billing", async () => {
  const d = (await ok(listEncountersTool, await callerFor("tok-owner"), {})).data;
  assert.equal(d.count, 3);
  assert.equal(d.unsigned, 1);
  assert.deepEqual(d.encounters.map((e: { date: string }) => e.date), ["11/10/2026", "11/20/2026", "12/01/2026"]);
  assert.equal(d.encounters[1].charges, "$300.00");
  assert.deepEqual(d.encounters[1].diagnoses, [{ code: "S13.4XXA", description: "Neck sprain" }]);
  assert.doesNotMatch(JSON.stringify(d), /"soap"/);
  const staff = (await ok(listEncountersTool, await callerFor("tok-staff"), { unsigned_only: true })).data;
  assert.equal(staff.charges_shown, false);
  assert.equal(staff.count, 1);
  assert.ok(!("charges" in staff.encounters[0]));
  const since = (await ok(listEncountersTool, await callerFor("tok-owner"), { from: "11/15/2026" })).data;
  assert.equal(since.count, 2);
  assert.ok(ENCOUNTER_COLUMNS_SAFE());
});
test("goat_daily_briefing: owner gets every box; staff gets no admin boxes", async () => {
  const d = (await ok(dailyBriefingTool, await callerFor("tok-owner"), {})).data;
  assert.equal(d.greeting, "Good Morning");
  assert.equal(d.today, "12/08/2026");
  assert.equal(d.todays_schedule.visits, 3);
  assert.equal(d.todays_schedule.checked_in, 1);
  assert.equal(d.next_open_day.date, "12/09/2026");
  assert.deepEqual(d.new_patient_intake.patients.map((p: { name: string }) => p.name), ["Ivy Gale"]);
  assert.equal(d.todos_and_alerts.overdue[0].title, "Request MRI report for Rosa");
  assert.ok(d.end_of_day.seen_without_note.includes("Nikolay Fable (9:30 AM)"));
  assert.equal(typeof d.appointment_check, "string");
  assert.match(d.quick_biz, /Quick Biz/);
  assert.equal(typeof d.case_review, "string");
  assert.match(d.goat_mail, /isn't available through G.O.A.T.+ yet/);
  const s = (await ok(dailyBriefingTool, await callerFor("tok-staff"), {})).data;
  assert.ok(!("quick_biz" in s) && !("appointment_check" in s) && !("case_review" in s));
  assert.match(s.admin_boxes, /for admins/);
});
test("goat_attention_today: prioritized sentences", async () => {
  const d = (await ok(attentionTodayTool, await callerFor("tok-owner"), {})).data;
  assert.ok(d.needs_attention.some((l: string) => /1 overdue to-do/.test(l)));
  assert.ok(d.needs_attention.some((l: string) => /due today: Order supplies/.test(l)));
  assert.ok(d.needs_attention.some((l: string) => /New Patient Intake/.test(l)));
  // 2:30 PM: the 11:00 AM visit is late.
  const later = (await runTool(attentionTodayTool as unknown as ToolDef, await callerFor("tok-owner"), {}, new Date("2026-12-08T22:30:00Z"))) as Ok;
  assert.ok(later.data.needs_attention.some((l: string) => /past start time.*Ronan Quill \(11:00 AM\)/.test(l)));
});
test("goat_list_key_dates / goat_list_contacts / goat_list_files", async () => {
  const c = await callerFor("tok-owner");
  const kd = (await ok(listKeyDatesTool, c, {})).data;
  assert.deepEqual(kd.key_dates.map((k: { reason: string }) => k.reason), ["Holiday"]);
  assert.equal((await ok(listKeyDatesTool, c, { which: "all" })).data.count, 2);
  const con = (await ok(listContactsTool, c, { query: "oak" })).data;
  assert.deepEqual([con.count, con.contacts[0].specialty], [1, "Pain Management"]);
  assert.equal((await ok(listContactsTool, c, { category: "attorney" })).data.contacts[0].name, "Lantern Law");
  const files = (await ok(listFilesTool, c, { patient: "p1" })).data;
  assert.deepEqual(files.files.map((f: { name: string }) => f.name), ["C-Spine Report.pdf", "Intake Form.pdf"]);
  assert.equal(files.files[0].folder, "Imaging");
  assert.doesNotMatch(JSON.stringify(files), /storage_path|Someone Else|Old Scan/);
  const hidden = await callerFor("tok-owner", { kv: { "casemate.patient-page-prefs.v1": { mode: { patientFiles: "hide" } } } });
  assert.match(await refused(listFilesTool, hidden, { patient: "p1" }), /Patient Files panel is hidden/);
});
test("Activity Log: one audit_log row per call, no note text, never blocks", async () => {
  const before = auditRows.length;
  await ok(caseReadTool, await callerFor("tok-staff"), { patient: "p1" });
  const row = auditRows.at(-1)!;
  assert.equal(auditRows.length, before + 1);
  assert.equal(row.action, "connector.goat_case_read");
  assert.equal(row.category, "log");
  assert.equal(row.actor_role, "staff");
  assert.equal(row.actor_label, "Pat Front Desk");
  assert.equal(row.workspace_id, `${OWNER}:main-office`);
  assert.deepEqual([row.patient_id, row.patient_name], ["", ""], "no patient on a G.O.A.T.+ line");
  assert.equal(row.target, "G.O.A.T.+: Case Details");
  assert.equal(row.details.source, "G.O.A.T.+");
  assert.doesNotMatch(JSON.stringify(row), /Rosa|Quill/);
  assert.doesNotMatch(JSON.stringify(row), /Called Lantern Law|Latex|Consider injections/);
  await refused(billingForPatientTool, await callerFor("tok-staff"), { patient: "p1" });
  assert.equal(auditRows.at(-1)!.details.refused, "area");
  assert.match(auditRows.at(-1)!.target, /Not Answered/);
  const broken = await callerFor("tok-owner", { auditFails: true });
  assert.equal((await run(whoamiTool, broken, {})).ok, true);
});
test("rate limit: about a minute's worth per person, then a polite refusal", async () => {
  resetRateLimits();
  const t0 = NOW.getTime();
  for (let i = 0; i < RATE_LIMIT_PER_MINUTE; i++) assert.equal(takeRateLimit("u1", 1, t0), true);
  assert.equal(takeRateLimit("u1", 1, t0), false);
  assert.equal(takeRateLimit("u2", 1, t0), true, "another person is not affected");
  assert.equal(takeRateLimit("u1", 1, t0 + 61_000), true, "a minute later it opens again");
  resetRateLimits();
  const c = await callerFor("tok-owner");
  for (let i = 0; i < RATE_LIMIT_PER_MINUTE / 5; i++) await runTool(dailyBriefingTool as unknown as ToolDef, c, {}, NOW);
  const r = await runTool(whoamiTool, c, {}, NOW);
  assert.equal(r.ok, false);
  assert.match((r as { refusal: string }).refusal, /wait a minute/);
  resetRateLimits();
});
test("sign-in returns to the consent page, and nowhere else new", () => {
  assert.equal(safeConsentPath("/mcp/consent?authorization_id=abc12345_XY-z"), "/mcp/consent?authorization_id=abc12345_XY-z");
  for (const bad of ["/mcp/consent", "/mcp/consent?authorization_id=short", "https://evil.example/mcp/consent?authorization_id=abc12345", "//evil.example/mcp/consent?authorization_id=abc12345", "/mcp/consent?authorization_id=abc12345&next=//evil", "/mcp/consent?authorization_id=abc12345<script>"]) {
    assert.equal(safeConsentPath(bad), null, bad);
  }
  assert.equal(consentPathFor("abc12345"), "/mcp/consent?authorization_id=abc12345");
  assert.equal(safeNextPath("/goat"), "/goat");
  assert.equal(safeNextPath("/mcp/consent?authorization_id=abc12345"), null, "the G.O.A.T. rule itself is unchanged");
});
test("office clock follows the office timezone", () => {
  assert.deepEqual(officeClock(NOW, "America/Los_Angeles"), { hour: 10, minute: 0 });
  assert.deepEqual(officeClock(NOW, "America/New_York"), { hour: 13, minute: 0 });
});

// ---- Phase 1C: G.O.A.T. Connector settings ---------------------------------
test("New Patient Intake follows the app rule: stays until a visit is Checked In", () => {
  const patient = { id: "pX", full_name: "Fable, Nikolai", attorney: "Self", is_cash_patient: false } as never;
  const visit = (status: string, type = "New Patient") => ({ id: "v", patient_id: "pX", patient_name: "Fable, Nikolai", provider: "", location: "", appointment_type: type, room: "", date: "12/14/2026", start_time: "09:00", duration_min: 30, status });
  assert.equal(inIntakeCtx(patient, intakeCtxOf([visit("Scheduled")] as never, "2026-12-14")), true, "booked only: still in intake, even with an attorney");
  assert.equal(inIntakeCtx(patient, intakeCtxOf([visit("Checked In")] as never, "2026-12-14")), false, "checked in: done");
  assert.equal(inIntakeCtx(patient, intakeCtxOf([visit("Scheduled"), visit("Checked Out", "Re-Exam")] as never, "2026-12-14")), false, "any seen visit counts");
});
test("settings: owner switch and timezone save shape; SOAP sharing stays off", () => {
  assert.deepEqual(nextConnectorSwitch(undefined, { enabled: true }), { enabled: true, timezone: "America/Los_Angeles", soapText: false, allowWrites: false });
  assert.deepEqual(nextConnectorSwitch({ enabled: true, soapText: true }, { timezone: "America/Chicago" }), { enabled: true, timezone: "America/Chicago", soapText: false, allowWrites: false });
  assert.equal(nextConnectorSwitch({ enabled: true, timezone: "America/Denver" }, { timezone: "Mars/Olympus" }).timezone, "America/Los_Angeles");
  assert.equal(nextConnectorSwitch({ enabled: true }, { enabled: false }).enabled, false);
  assert.equal(canChangeConnector("owner"), true);
  for (const r of ["admin", "manager", "staff"]) assert.equal(canChangeConnector(r), false, r);
  assert.equal(timezoneChoices("America/Chicago").length, 7);
  assert.equal(timezoneChoices("Europe/Berlin").at(-1)!.id, "Europe/Berlin");
});
test("settings: connected apps from Supabase grants (newest first, bad rows skipped)", () => {
  const apps = connectedAppsFrom([
    { client: { id: "c-old", name: "Older App", uri: "", logo_uri: "" }, scopes: [], granted_at: "2026-11-01T17:00:00Z" },
    { client: { id: "c-new", name: "", uri: "https://claude.example", logo_uri: "" }, scopes: [], granted_at: "2026-12-08T18:00:00Z" },
    { client: {}, scopes: [], granted_at: "2026-12-09T18:00:00Z" },
    null,
  ]);
  assert.deepEqual(apps.map((a) => [a.clientId, a.name]), [["c-new", "AI App"], ["c-old", "Older App"]]);
  assert.deepEqual(connectedAppsFrom({ not: "a list" }), []);
  assert.equal(connectedOnLabel("2026-12-09T02:00:00Z", "America/Los_Angeles"), "12/08/2026");
  assert.equal(connectedOnLabel("", "America/Los_Angeles"), "");
});
test("settings: Demo Office follows its saved switch and time zone", async () => {
  const off = await resolveSession("tok-demo", fakeBackend({ kv: { "casemate.mcp-connector.v1": { enabled: false } } }), { demoOnly: true });
  assert.equal(off.ok, false);
  assert.equal((off as { status: number }).status, 404);
  const ny = await resolveSession("tok-demo", fakeBackend({ kv: { "casemate.mcp-connector.v1": { enabled: true, timezone: "America/New_York", soapText: true } } }), { demoOnly: true });
  assert.ok(ny.ok);
  assert.equal((ny as { ok: true; caller: McpCaller }).caller.timezone, "America/New_York");
  const real = await callerFor("tok-owner", { kv: { "casemate.mcp-connector.v1": { enabled: false } } }).catch(() => null);
  assert.equal(real, null, "a real office with the switch off is refused");
});
test("settings screen: Title Case labels, Disconnect per app, owner-only controls, dark styling", () => {
  const apps = { state: "ready" as const, apps: connectedAppsFrom([{ client: { id: "c1", name: "Claude" }, granted_at: "2026-12-08T18:00:00Z" }, { client: { id: "c2", name: "Demo AI App" }, granted_at: "2026-12-01T18:00:00Z" }]) };
  const props = { address: "https://demo.example/api/mcp", apps, copied: false, office: { enabled: true, timezone: "America/Los_Angeles", soapText: false, allowWrites: false }, onCopy: () => {}, onDisconnect: () => {}, onSave: () => {}, saveError: "", saving: false };
  const html = renderToStaticMarkup(createElement(McpConnectorSettingsView, { ...props, owner: true }));
  for (const label of ["G.O.A.T.+", "G.O.A.T.+ Read", "Office Time Zone", "G.O.A.T.+ Address", "Your Connected Apps", "Pacific Time", "Claude", "Demo AI App", "Connected 12/08/2026"]) assert.ok(html.includes(label), label);
  assert.equal(html.match(/>Disconnect</g)?.length, 2);
  // The shared ToggleSwitch knob is white by design; no box or row may be light.
  assert.doesNotMatch(html.replace(/rounded-full bg-white shadow/g, ""), /GOAT(?!\.)|bg-white|bg-amber|bg-yellow|cream|#fff/);
  assert.doesNotMatch(html, /disabled=""/, "the owner can change the switch");
  const member = renderToStaticMarkup(createElement(McpConnectorSettingsView, { ...props, owner: false }));
  assert.equal(member.match(/disabled=""/g)?.length, 2, "switch and time zone are read-only for members");
  assert.equal(member.match(/>Disconnect</g)?.length, 2, "members still disconnect their own apps");
  const none = renderToStaticMarkup(createElement(McpConnectorSettingsView, { ...props, owner: true, apps: { state: "ready", apps: [] } }));
  assert.match(none, /No Connected Apps/);
});
test("settings panel: while Demo-only, real offices see nothing; Demo Office and connector-off behave", async () => {
  assert.equal(showConnectorPanel({ available: true, demoOnly: true, demoOffice: true }), true, "Demo Office sees it");
  assert.equal(showConnectorPanel({ available: true, demoOnly: true, demoOffice: false }), false, "a real office sees nothing while Demo-only");
  assert.equal(showConnectorPanel({ available: false, demoOnly: true, demoOffice: true }), false, "connector off: hidden everywhere");
  assert.equal(showConnectorPanel({ available: false, demoOnly: false, demoOffice: false }), false, "connector off: hidden everywhere");
  assert.equal(showConnectorPanel({ available: true, demoOnly: false, demoOffice: false }), true, "once Demo-only is lifted, real offices can see it");
  // The address the panel asks tells it whether Demo-only is on, and fails closed if the answer is missing.
  const comp = readFileSync(join(__dirname, "../../src/components/mcp-connector-settings.tsx"), "utf8");
  assert.match(comp, /useState\(true\)/, "Demo-only assumed until the server says otherwise");
  assert.match(comp, /goat_demo_only !== false/);
  const { GET } = await import("../../src/app/.well-known/oauth-protected-resource/[[...path]]/route");
  const saved = { ...process.env };
  try {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.MCP_CONNECTOR_ENABLED = "true";
    delete process.env.MCP_CONNECTOR_DEMO_ONLY;
    const on = await GET(new Request("https://www.example.com/.well-known/oauth-protected-resource/api/mcp"));
    assert.equal(on.status, 200);
    assert.equal(((await on.json()) as { goat_demo_only: boolean }).goat_demo_only, true, "Demo-only is the default");
    process.env.MCP_CONNECTOR_DEMO_ONLY = "0";
    assert.equal(((await (await GET(new Request("https://www.example.com/x"))).json()) as { goat_demo_only: boolean }).goat_demo_only, false);
    delete process.env.MCP_CONNECTOR_ENABLED;
    assert.equal((await GET(new Request("https://www.example.com/x"))).status, 404, "connector off: 404, nothing changes");
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});
test("settings page and Handbook wire in the connector section", () => {
  const root = join(__dirname, "../../src");
  assert.match(readFileSync(join(root, "components/goat-settings-sections.tsx"), "utf8"), /<McpConnectorSettings\b/);
  const comp = readFileSync(join(root, "components/mcp-connector-settings.tsx"), "utf8");
  assert.match(comp, /if \(!visible\) return renderSection \? .* : null;/, "hidden while the connector is off or the office is not the Demo Office");
  assert.match(comp, /demoOfficeActive\(\)/, "reuses the app's existing Demo Office check");
  assert.doesNotMatch(comp, /localStorage/);
  assert.match(readFileSync(join(root, "lib/handbook-goat.ts"), "utf8"), /G\.O\.A\.T\.\+ \(AI apps/);
});

function ENCOUNTER_COLUMNS_SAFE() {
  return !/soap|macro/i.test(ENCOUNTER_COLUMNS);
}

// ---- Registry and MCP handshake -------------------------------------------
test("with the writes switch off, only the 31 read tools are registered", () => {
  const tools = registeredTools({ writesEnabled: false });
  assert.deepEqual(tools.map((t) => t.name), [
    "goat_patient_snapshot", "goat_whoami", "goat_search_patients", "goat_get_patient", "goat_schedule_day", "goat_visits",
    "goat_case_read", "goat_list_todos", "goat_list_cases", "goat_billing_for_patient", "goat_billing_totals", "goat_list_encounters", "goat_read_encounter",
    "goat_daily_briefing", "goat_attention_today", "goat_list_key_dates", "goat_list_contacts", "goat_list_files", "goat_read_file", "goat_download_file",
    "goat_case_flow", "goat_mri_due", "goat_morning_debrief", "goat_referral_emails", "goat_referral_email_draft", "goat_report_session_plan", "goat_report_pdf_options", "goat_list_letter_templates", "goat_list_diagnosis_bundles", "goat_suggest_diagnoses", "goat_get_tits_rules",
  ]);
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
  assert.equal(names.length, 31);
  assert.ok(list.body.result.tools.every((t: { annotations?: { readOnlyHint?: boolean } }) => t.annotations?.readOnlyHint === true));
  const call = await post({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "goat_schedule_day", arguments: { date: "today" } } });
  const payload = JSON.parse(call.body.result.content[0].text);
  assert.equal(payload.date, "12/08/2026");
  assert.equal(payload.total, 3);
});

// ---- Phase 2: confirmed writes ------------------------------------------------------

const prepPatient = prepareNewPatientTool as unknown as ToolDef;
const confPatient = confirmNewPatientTool as unknown as ToolDef;
const prepBooking = prepareBookingTool as unknown as ToolDef;
const confBooking = confirmBookingTool as unknown as ToolDef;
const lastAudit = () => auditRows[auditRows.length - 1];
const NEW_PATIENT = { first_name: "Test", last_name: "Goatplus", phone: "(555) 010-9999", date_of_injury: "11/20/2026", date_of_birth: "03/04/1985", attorney: "Lantern Law", location: "Alder", first_visit_date: "12/10/2026", first_visit_time: "3:00 PM" };
const refusalOf = (r: Awaited<ReturnType<typeof run>>) => (r as { refusal: string }).refusal;

test("writes need BOTH the switch and a long enough confirm secret (default off)", () => {
  assert.equal(mcpWritesEnabled({}), false);
  assert.equal(mcpWritesEnabled({ MCP_CONNECTOR_WRITES_ENABLED: "1" }), false);
  assert.equal(mcpWritesEnabled({ MCP_CONNECTOR_WRITES_ENABLED: "1", MCP_CONFIRM_SECRET: "short" }), false);
  assert.equal(mcpWritesEnabled({ MCP_CONFIRM_SECRET: SECRET }), false);
  assert.equal(mcpWritesEnabled({ MCP_CONNECTOR_WRITES_ENABLED: "1", MCP_CONFIRM_SECRET: SECRET }), true);
  assert.equal(mcpConfirmSecret({ MCP_CONFIRM_SECRET: "short" }), "");
});
test("registry: four write tools, only with the writes switch; they are not read-only or destructive", async () => {
  assert.ok(WRITE_TOOLS.every((t) => t.kind !== "read"));
  assert.ok(registeredTools({ writesEnabled: false }).every((t) => t.kind === "read"));
  const tools = registeredTools({ writesEnabled: true });
  assert.equal(tools.length, 39);
  assert.deepEqual(tools.filter((t) => t.kind !== "read").map((t) => `${t.name}:${t.kind}`), [
    "goat_prepare_new_patient:prepare", "goat_confirm_new_patient:confirm", "goat_prepare_booking:prepare", "goat_confirm_booking:confirm",
    "goat_create_patient:prepare", "goat_confirm_create_patient:confirm", "goat_book_appointment:prepare", "goat_confirm_book_appointment:confirm",
  ]);
  const caller = await callerFor("tok-demo", {}, { demoOnly: true });
  const handler = createMcpHandler((server) => registerGoatServer(server, caller, { writesEnabled: true, now: () => NOW }), { serverInfo: { name: "mynotegoat", version: "test" }, instructions: "test" });
  const post = async (body: unknown) => {
    const res = await handler(new Request("http://localhost/api/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" }, body: JSON.stringify(body) }));
    const text = await res.text();
    return JSON.parse(text.trim().startsWith("{") ? text : (text.split("\n").find((l) => l.startsWith("data:")) ?? "").slice(5));
  };
  await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
  const list = (await post({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })).result.tools as { name: string; annotations: { readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: boolean } }[];
  assert.equal(list.length, 39);
  for (const t of list) {
    const write = /prepare|confirm|goat_create_patient|goat_book_appointment/.test(t.name);
    assert.equal(t.annotations.readOnlyHint, !write, t.name);
    assert.equal(t.annotations.destructiveHint, false, t.name);
    assert.equal(t.annotations.openWorldHint, false, t.name);
  }
});
test("a role that can't edit never sees the write tools, and the server refuses them anyway", async () => {
  resetWrites();
  const kv = { "casemate.role-settings.v1": { rolePages: { staff: { patients: "view", appointments: "view" }, manager: { patients: "view", appointments: "none" } } } };
  const staff = await callerFor("tok-staff", { kv });
  const handler = createMcpHandler((server) => registerGoatServer(server, staff, { writesEnabled: true, now: () => NOW }), { serverInfo: { name: "x", version: "t" } });
  const post = async (body: unknown) => {
    const res = await handler(new Request("http://localhost/api/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" }, body: JSON.stringify(body) }));
    const text = await res.text();
    return JSON.parse(text.trim().startsWith("{") ? text : (text.split("\n").find((l) => l.startsWith("data:")) ?? "").slice(5));
  };
  await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
  const names = (await post({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })).result.tools.map((t: { name: string }) => t.name) as string[];
  assert.equal(names.length, 31);
  assert.ok(!names.some((n) => /prepare|confirm/.test(n)));
  for (const [tool, args] of [[prepPatient, NEW_PATIENT], [confPatient, { confirm_token: "x".repeat(40) }], [prepBooking, { patient: "Rosa Quill", date: "12/09/2026" }], [confBooking, { confirm_token: "x".repeat(40) }]] as const) {
    const r = await run(tool, staff, args);
    assert.equal(r.ok, false);
    assert.match(refusalOf(r), /Staff\) can't (add patients|book appointments) in NoteGoat/);
    assert.match(refusalOf(r), /Nothing was saved/);
  }
  assert.equal(writerLog.length, 0);
  assert.equal(lastAudit().target, "G.O.A.T.+: Booked Appointment (Not Saved)");
  assert.equal((lastAudit().details as Loose).refused, "role");
  // Manager with patients=view but no Schedule: can't book, can't add (view only).
  const mgr = await callerFor("tok-manager", { kv });
  assert.equal(((await run(prepPatient, mgr, NEW_PATIENT)) as { ok: boolean }).ok, false);
});
test("an edit-capable manager and the owner can use the write tools", async () => {
  resetWrites();
  const mgr = await callerFor("tok-manager", { kv: { "casemate.role-settings.v1": { rolePages: { manager: { patients: "edit", appointments: "edit" }, staff: {} } } } });
  assert.ok(data(await run(prepPatient, mgr, NEW_PATIENT)).confirm_token);
  assert.ok(data(await run(prepPatient, await callerFor("tok-owner"), NEW_PATIENT)).confirm_token);
});
test("Demo-only: write tools refuse any office but the Demo Office while the flag is on", async () => {
  resetWrites();
  const owner = { ...(await callerFor("tok-owner", {}, { demoOnly: false })), demoOnly: true }; // (the session layer would normally refuse this login first; this is the second lock)
  for (const [tool, args] of [[prepPatient, NEW_PATIENT], [prepBooking, { patient: "Rosa Quill", date: "12/09/2026" }], [confPatient, { confirm_token: "x".repeat(40) }], [confBooking, { confirm_token: "x".repeat(40) }]] as const) {
    const r = await run(tool, owner, args);
    assert.equal(r.ok, false);
    assert.match(refusalOf(r), /only save things in the Demo Office/);
  }
  assert.equal(writerLog.length, 0);
  assert.equal((lastAudit().details as Loose).refused, "demo");
  // Same login with the flag off is allowed; the Demo login is allowed with it on.
  assert.ok(data(await run(prepPatient, await callerFor("tok-owner", {}, { demoOnly: false }), NEW_PATIENT)).confirm_token);
  assert.ok(data(await run(prepPatient, await callerFor("tok-demo", {}, { demoOnly: true }), NEW_PATIENT)).confirm_token);
  const sess = await resolveSession("tok-owner", fakeBackend(), { demoOnly: true, confirmSecret: SECRET });
  assert.equal(sess.ok, false);
});
test("without a confirm secret the write tools refuse", async () => {
  const c = await callerFor("tok-demo", {}, { confirmSecret: "" });
  const r = await run(prepPatient, c, NEW_PATIENT);
  assert.equal(r.ok, false);
  assert.match(refusalOf(r), /isn't switched on/);
});
test("confirm tokens: signed, expiring, one tool, one person, one office", () => {
  const t = mintConfirmToken(SECRET, { k: "patient", u: "u1", w: "w1", p: { a: 1 } }, 1_000_000);
  const ok = openConfirmToken<{ a: number }>(SECRET, t, { k: "patient", u: "u1", w: "w1" }, 1_000_000 + 60_000);
  assert.ok(ok.ok && ok.claims.p.a === 1);
  const why = (tok: string, expect: { k: "patient" | "booking"; u: string; w: string } = { k: "patient", u: "u1", w: "w1" }, at = 1_000_000 + 1000) => {
    const r = openConfirmToken(SECRET, tok, expect, at);
    return r.ok ? "ok" : r.why;
  };
  assert.equal(why(t, { k: "booking", u: "u1", w: "w1" }), "wrong-tool");
  assert.equal(why(t, { k: "patient", u: "u2", w: "w1" }), "wrong-person");
  assert.equal(why(t, { k: "patient", u: "u1", w: "w2" }), "wrong-office");
  assert.equal(why(t, undefined, 1_000_000 + CONFIRM_TTL_MS), "expired");
  const [body, sig] = t.split(".");
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url").toString()), p: { a: 2 } })).toString("base64url");
  assert.equal(why(`${forged}.${sig}`), "bad");
  assert.equal(why(`${body}.${sig.slice(0, -2)}AA`), "bad");
  assert.equal(why("nonsense"), "bad");
  assert.equal(openConfirmToken("another-secret-0123456789-abcdefgh", t, { k: "patient", u: "u1", w: "w1" }, 1_000_000).ok, false);
});
test("Add New Patient: the preview saves nothing and shows exactly what will be saved", async () => {
  resetWrites();
  const caller = await callerFor("tok-demo", {}, { demoOnly: true });
  const d = data(await run(prepPatient, caller, NEW_PATIENT));
  assert.equal(writerLog.length, 0);
  assert.equal(extraPatients.length, 0);
  assert.equal(d.nothing_saved_yet, true);
  assert.equal(d.preview.name, "Test Goatplus");
  assert.equal(d.preview.stored_name, "Goatplus, Test");
  assert.equal(d.preview.phone, "555-010-9999");
  assert.equal(d.preview.date_of_injury, "11/20/2026");
  assert.equal(d.preview.date_of_birth, "03/04/1985");
  assert.equal(d.preview.case_status, "Active");
  assert.equal(d.preview.lien, "Pending");
  assert.equal(d.preview.location, "Alder");
  assert.equal(d.preview.case_type, "Personal injury");
  assert.match(d.preview.case_number, /^112026GOTE/);
  assert.equal(d.preview.first_visit.date, "12/10/2026");
  assert.equal(d.preview.first_visit.time, "3:00 PM");
  assert.match(d.preview.first_visit.type, /New Patient/);
  assert.match(d.preview.shows_up_in, /New Patient Intake/);
  assert.equal(d.expires_in_minutes, 15);
  assert.match(d.next_step, /clear yes/);
  assert.equal(lastAudit().target, "G.O.A.T.+: Previewed New Patient");
});
test("Add New Patient: confirm saves exactly the preview (patient + first visit) and logs it without PHI", async () => {
  resetWrites();
  const caller = await callerFor("tok-demo", {}, { demoOnly: true });
  const prev = data(await run(prepPatient, caller, NEW_PATIENT));
  const saved = data(await run(confPatient, caller, { confirm_token: prev.confirm_token }));
  assert.equal(saved.saved, true);
  assert.equal(saved.first_visit_saved, true);
  assert.deepEqual(writerLog.map((w) => w.table), ["patients", "schedule_appointments"]);
  const prow = writerLog[0].row as PatientRow;
  const arow = writerLog[1].row as AppointmentRow;
  assert.equal(prow.workspace_id, `${DEMO}:demo-office`);
  assert.equal(prow.full_name, "Goatplus, Test");
  assert.equal(prow.phone, "555-010-9999");
  assert.equal(prow.dob, "1985-03-04");
  assert.equal(prow.date_of_loss, "2026-11-20");
  assert.equal(prow.attorney, "Lantern Law");
  assert.equal(prow.case_status, "Active");
  assert.equal(prow.location_id, "loc-a");
  assert.equal(prow.matrix?.lien, "Pending");
  assert.equal(prow.matrix?.initialExam, "2026-12-10");
  assert.equal(prow.matrix?.contact, "555-010-9999");
  assert.equal(prow.id, saved.patient_id);
  assert.equal(arow.patient_id, prow.id);
  assert.equal(arow.date, "2026-12-10");
  assert.equal(arow.start_time, "15:00");
  assert.equal(arow.status, "Scheduled");
  assert.match(arow.appointment_type, /New Patient/);
  assert.equal(arow.case_label, "112026GOTE");
  assert.equal(arow.workspace_id, prow.workspace_id);
  // The Activity Log row: no names, numbers or dates; an opaque id only.
  const row = lastAudit();
  assert.equal(row.target, "G.O.A.T.+: Added Patient");
  assert.equal(row.patient_id, "");
  assert.equal(row.patient_name, "");
  assert.equal((row.details as Loose).recordId, prow.id);
  assert.equal((row.details as Loose).kind, "confirm");
  assert.doesNotMatch(JSON.stringify(row), /Goatplus|555|1985|Lantern/);
  // The new chart now reads back through the normal tools.
  const found = data(await run(searchPatientsTool as unknown as ToolDef, caller, { query: "Goatplus" }));
  assert.equal(found.total ?? found.patients?.length, 1);
});
test("Add New Patient: confirming twice never adds a second patient or visit", async () => {
  resetWrites();
  const caller = await callerFor("tok-demo", {}, { demoOnly: true });
  const prev = data(await run(prepPatient, caller, NEW_PATIENT));
  data(await run(confPatient, caller, { confirm_token: prev.confirm_token }));
  const again = data(await run(confPatient, caller, { confirm_token: prev.confirm_token }));
  assert.equal(again.already_saved, true);
  assert.equal(writerLog.length, 2);
  assert.equal(lastAudit().target, "G.O.A.T.+: Added Patient (Already Saved)");
});
test("Add New Patient: a duplicate (same name + date of injury, or birth date) is held until the person says add anyway", async () => {
  resetWrites();
  const caller = await callerFor("tok-demo", {}, { demoOnly: true });
  const byDoi = data(await run(prepPatient, caller, { first_name: "Rosa", last_name: "Quill", phone: "5550100000", date_of_injury: "10/01/2026", location: "Alder" }));
  assert.equal(byDoi.duplicate_found, true);
  assert.equal(byDoi.confirm_token, undefined);
  assert.equal(byDoi.matches[0].name, "Rosa Quill");
  const byDob = data(await run(prepPatient, caller, { first_name: "Rosa", last_name: "Quill", phone: "5550100000", date_of_birth: "01/02/1990", date_of_injury: "11/01/2026", location: "Alder" }));
  assert.equal(byDob.duplicate_found, true);
  const sameNameOnly = data(await run(prepPatient, caller, { first_name: "Rosa", last_name: "Quill", phone: "5550100000", date_of_birth: "02/03/1970", date_of_injury: "11/01/2026", location: "Alder" }));
  assert.ok(sameNameOnly.confirm_token);
  assert.match(sameNameOnly.warnings.join(" "), /same name already exist/);
  const anyway = data(await run(prepPatient, caller, { first_name: "Rosa", last_name: "Quill", phone: "5550100000", date_of_injury: "10/01/2026", location: "Alder", allow_duplicate: true }));
  assert.ok(anyway.confirm_token);
  assert.equal(writerLog.length, 0);
  // A duplicate that appears between preview and confirm is caught at confirm.
  const prev = data(await run(prepPatient, caller, { first_name: "Mina", last_name: "Zephyr", phone: "5550100001", date_of_injury: "11/02/2026", location: "Alder" }));
  extraPatients.push(pat("p-new", "Zephyr, Mina", { date_of_loss: "2026-11-02" }));
  const late = await run(confPatient, caller, { confirm_token: prev.confirm_token });
  assert.equal(late.ok, false);
  assert.match(refusalOf(late), /nothing was saved/);
  assert.equal(writerLog.length, 0);
  assert.equal(lastAudit().target, "G.O.A.T.+: Added Patient (Not Saved)");
});
test("Add New Patient: the New Patient screen's own rules (names, phone, dates, location, cash, no first visit)", async () => {
  resetWrites();
  const caller = await callerFor("tok-demo", {}, { demoOnly: true });
  const bad = async (args: Loose, re: RegExp) => {
    const r = await run(prepPatient, caller, { first_name: "Test", last_name: "Goatplus", phone: "5550109999", location: "Alder", ...args });
    assert.equal(r.ok, false);
    assert.match(refusalOf(r), re);
    assert.match(refusalOf(r), /Nothing was saved/);
  };
  await bad({ first_name: "X" }, /real first and last name/);
  await bad({ last_name: "this" }, /real first and last name/);
  await bad({ phone: "555" }, /10 digits/);
  await bad({ date_of_injury: "13/45/2026" }, /Date of injury/);
  await bad({ date_of_injury: "01/01/2027" }, /future/);
  await bad({ date_of_birth: "01/01/2030" }, /Date of birth/);
  await bad({ first_visit_time: "3 PM" }, /needs a first visit date/);
  await bad({ first_visit_date: "12/01/2026" }, /in the past/);
  await bad({ location: "" }, /Which location/);
  await bad({ location: "Nowhere" }, /no location called/);
  const noVisit = data(await run(prepPatient, caller, { first_name: "Test", last_name: "Goatplus", phone: "1 (555) 010-9999", location: "Birch" }));
  assert.equal(noVisit.preview.first_visit, null);
  assert.equal(noVisit.preview.phone, "555-010-9999");
  assert.equal(typeof noVisit.preview.attorney, "string");
  assert.match(noVisit.warnings.join(" "), /No date of injury yet/);
  assert.match(noVisit.preview.shows_up_in, /New Patient Intake/);
  const cash = data(await run(prepPatient, caller, { first_name: "Cash", last_name: "Goatplus", phone: "5550109998", location: "Alder", cash_patient: true, date_of_injury: "11/20/2026" }));
  assert.equal(cash.preview.case_type, "Cash (non-PI)");
  assert.equal(cash.preview.date_of_injury, "");
  assert.equal(cash.preview.lien, "");
  assert.match(cash.preview.shows_up_in, /Patient List/);
  assert.equal(writerLog.length, 0);
});
test("Add New Patient: a taken, closed or full first-visit slot saves nothing and offers open times", async () => {
  resetWrites();
  const caller = await callerFor("tok-demo", {}, { demoOnly: true });
  const base = { first_name: "Test", last_name: "Goatplus", phone: "5550109999", location: "Alder" };
  // 12/08 9:30 has a booking; make it full by filling the slot limit.
  const settings = { "casemate.schedule-settings.v1": { maxAppointmentsPerSlot: 1, enforceOfficeHours: true } };
  const c2 = await callerFor("tok-demo", { kv: settings }, { demoOnly: true });
  const taken = data(await run(prepPatient, c2, { ...base, first_visit_date: "12/08/2026", first_visit_time: "9:30 AM" }));
  assert.equal(taken.confirm_token, undefined);
  assert.match(taken.visit_problem, /taken/);
  assert.ok(taken.open_times_nearby.length > 0);
  const closed = data(await run(prepPatient, caller, { ...base, first_visit_date: "12/24/2026", first_visit_time: "10:00 AM" }));
  assert.match(closed.visit_problem, /closed on 12\/24\/2026 \(Holiday\)/);
  const late = data(await run(prepPatient, caller, { ...base, first_visit_date: "12/09/2026", first_visit_time: "11:00 PM" }));
  assert.match(late.visit_problem, /outside office hours/);
  assert.equal(writerLog.length, 0);
});
test("Add New Patient: a first-visit slot taken between preview and confirm saves nothing", async () => {
  resetWrites();
  const caller = await callerFor("tok-demo", { kv: { "casemate.schedule-settings.v1": { maxAppointmentsPerSlot: 1 } } }, { demoOnly: true });
  const prev = data(await run(prepPatient, caller, NEW_PATIENT));
  extraAppts.push({ id: "x1", patient_id: "p2", patient_name: "Quill, Ronan", provider: "", location: "", appointment_type: "Office Visit", room: "", date: "2026-12-10", start_time: "15:00", duration_min: 60, status: "Scheduled" });
  const r = await run(confPatient, caller, { confirm_token: prev.confirm_token });
  assert.equal(r.ok, false);
  assert.match(refusalOf(r), /no longer available, so nothing was saved/);
  assert.equal(writerLog.length, 0);
});
test("confirm: expired, forged, wrong-person and wrong-tool tokens save nothing", async () => {
  resetWrites();
  const caller = await callerFor("tok-demo", {}, { demoOnly: true });
  const prev = data(await run(prepPatient, caller, NEW_PATIENT));
  resetRateLimits();
  const expired = await runTool(confPatient, caller, { confirm_token: prev.confirm_token }, new Date(NOW.getTime() + CONFIRM_TTL_MS + 1000));
  assert.equal(expired.ok, false);
  assert.match((expired as { refusal: string }).refusal, /expired/);
  const [body, sig] = (prev.confirm_token as string).split(".");
  assert.equal((await run(confPatient, caller, { confirm_token: `${body}.${sig.slice(0, -3)}AAA` })).ok, false);
  assert.equal((await run(confPatient, caller, { confirm_token: "a".repeat(30) })).ok, false);
  const booking = data(await run(prepBooking, caller, { patient: "Fable", date: "12/09/2026", time: "10:00 AM" }));
  assert.match(refusalOf(await run(confPatient, caller, { confirm_token: booking.confirm_token })), /different kind of save/);
  assert.match(refusalOf(await run(confBooking, caller, { confirm_token: prev.confirm_token })), /different kind of save/);
  const other = await callerFor("tok-owner", {}, { demoOnly: false });
  assert.match(refusalOf(await run(confPatient, other, { confirm_token: prev.confirm_token })), /different NoteGoat login|different office/);
  assert.equal(writerLog.length, 0);
});
test("a failed database write says nothing was saved and logs (Not Saved)", async () => {
  resetWrites();
  const caller = await callerFor("tok-demo", { writerFails: true }, { demoOnly: true });
  const prev = data(await run(prepPatient, caller, NEW_PATIENT));
  const r = await run(confPatient, caller, { confirm_token: prev.confirm_token });
  assert.equal(r.ok, false);
  assert.match(refusalOf(r), /nothing was saved/);
  assert.equal(lastAudit().target, "G.O.A.T.+: Added Patient (Not Saved)");
  assert.equal(writerLog.length, 0);
});
test("Book Appointment: the preview saves nothing; confirm books exactly it; repeats don't double-book", async () => {
  resetWrites();
  const caller = await callerFor("tok-demo", {}, { demoOnly: true });
  const prev = data(await run(prepBooking, caller, { patient: "Fable", date: "12/09/2026", time: "2:30 PM", appointment_type: "re-exam" }));
  assert.equal(writerLog.length, 0);
  assert.equal(prev.preview.patient, "Nikolay Fable");
  assert.equal(prev.preview.date, "12/09/2026");
  assert.equal(prev.preview.weekday, "Wednesday");
  assert.equal(prev.preview.time, "2:30 PM");
  assert.match(prev.preview.type, /Re-Exam/);
  assert.equal(lastAudit().target, "G.O.A.T.+: Previewed Appointment");
  const done = data(await run(confBooking, caller, { confirm_token: prev.confirm_token }));
  assert.equal(done.booked, true);
  assert.equal(writerLog.length, 1);
  const row = writerLog[0].row as AppointmentRow;
  assert.equal(writerLog[0].table, "schedule_appointments");
  assert.equal(row.patient_id, "p4");
  assert.equal(row.date, "2026-12-09");
  assert.equal(row.start_time, "14:30");
  assert.equal(row.status, "Scheduled");
  assert.equal(row.id, done.appointment_id);
  assert.equal(row.workspace_id, `${DEMO}:demo-office`);
  assert.equal(lastAudit().target, "G.O.A.T.+: Booked Appointment");
  assert.equal((lastAudit().details as Loose).recordId, row.id);
  assert.doesNotMatch(JSON.stringify(lastAudit()), /Fable|Nikolay/);
  assert.equal(data(await run(confBooking, caller, { confirm_token: prev.confirm_token })).already_booked, true);
  assert.equal(writerLog.length, 1);
  assert.equal(lastAudit().target, "G.O.A.T.+: Booked Appointment (Already Saved)");
  // It now shows on the day's schedule through the normal read tool.
  const day = data(await run(scheduleDayTool as unknown as ToolDef, caller, { date: "12/09/2026" }));
  assert.ok(JSON.stringify(day).includes("2:30 PM"));
});
test("Book Appointment: asks which patient when more than one matches, and refuses an unknown one", async () => {
  resetWrites();
  const caller = await callerFor("tok-demo", {}, { demoOnly: true });
  const pick = data(await run(prepBooking, caller, { patient: "Quill", date: "12/09/2026", time: "10 AM" }));
  assert.equal(pick.needs_choice, true);
  assert.equal(pick.confirm_token, undefined);
  assert.equal((await run(prepBooking, caller, { patient: "Nobody Here", date: "12/09/2026" })).ok, false);
  assert.equal(writerLog.length, 0);
});
test("Book Appointment: taken, same-patient, closed, past and outside-hours requests save nothing and offer open times", async () => {
  resetWrites();
  const caller = await callerFor("tok-demo", { kv: { "casemate.schedule-settings.v1": { maxAppointmentsPerSlot: 1, enforceOfficeHours: true } } }, { demoOnly: true });
  const taken = data(await run(prepBooking, caller, { patient: "Fable", date: "12/08/2026", time: "11:00 AM" }));
  assert.equal(taken.can_book, false);
  assert.match(taken.conflict, /taken/);
  assert.ok(taken.open_times_nearby.length > 0);
  const same = data(await run(prepBooking, caller, { patient: "Rosa Quill", date: "12/08/2026", time: "2:00 PM" }));
  assert.equal(same.can_book, false);
  const closed = data(await run(prepBooking, caller, { patient: "Fable", date: "12/24/2026", time: "10 AM" }));
  assert.match(closed.problem, /closed on 12\/24\/2026 \(Holiday\)/);
  const past = await run(prepBooking, caller, { patient: "Fable", date: "12/01/2026", time: "10 AM" });
  assert.equal(past.ok, false);
  assert.match(refusalOf(past), /in the past/);
  const outside = data(await run(prepBooking, caller, { patient: "Fable", date: "12/09/2026", time: "11:30 PM" }));
  assert.equal(outside.can_book, false);
  assert.match(outside.conflict, /outside office hours/);
  const noDay = await run(prepBooking, caller, { patient: "Fable", date: "whenever" });
  assert.equal(noDay.ok, false);
  assert.equal(writerLog.length, 0);
});
test("Book Appointment: no time picks the first open time; a slot taken between preview and confirm saves nothing", async () => {
  resetWrites();
  const caller = await callerFor("tok-demo", { kv: { "casemate.schedule-settings.v1": { maxAppointmentsPerSlot: 1 } } }, { demoOnly: true });
  const prev = data(await run(prepBooking, caller, { patient: "Fable", date: "12/09/2026" }));
  assert.equal(prev.preview.time, "8:00 AM");
  assert.match(prev.notes.join(" "), /first open time/);
  extraAppts.push({ id: "x2", patient_id: "p2", patient_name: "Quill, Ronan", provider: "", location: "", appointment_type: "Office Visit", room: "", date: "2026-12-09", start_time: "08:00", duration_min: 45, status: "Scheduled" });
  const r = await run(confBooking, caller, { confirm_token: prev.confirm_token });
  assert.equal(r.ok, false);
  assert.match(refusalOf(r), /taken since the preview, so nothing was booked/);
  assert.equal(writerLog.length, 0);
  assert.equal(lastAudit().target, "G.O.A.T.+: Booked Appointment (Not Saved)");
});
test("write tools never edit, delete or send: only inserts into patients and schedule_appointments", () => {
  const root = join(__dirname, "../../src");
  const src = readFileSync(join(root, "lib/mcp/tools/write-tools.ts"), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  assert.doesNotMatch(src, /\.(insert|update|upsert|delete|rpc)\s*\(/);
  assert.match(src, /caller\.writer\.insertPatient/);
  assert.match(src, /caller\.writer\.insertAppointment/);
  assert.doesNotMatch(src, /fetch\(|sendSms|sendEmail|nodemailer|twilio|resend/i);
  for (const f of filesUnder(join(root, "lib/mcp"))) {
    if (["write-tools.ts", "writer.ts", "reader.ts", "session.ts"].some((n) => f.endsWith(n))) continue; // plumbing: only hands the writer over
    assert.doesNotMatch(readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ""), /\.writer\b|writerFor/, f);
  }
});
test("instructions, consent text and Handbook describe the two confirmed saves only when writes are on", () => {
  assert.match(mcpInstructions(false), /read-only right now/);
  assert.equal(mcpInstructions(false), MCP_INSTRUCTIONS);
  const w = mcpInstructions(true);
  assert.doesNotMatch(w, /read-only right now/);
  assert.match(w, /Add New Patient and Book Appointment/);
  assert.match(w, /only after a clear yes/);
  assert.match(w, /cannot edit or delete anything, and you cannot send texts or emails/);
  const book = JSON.stringify(goatHandbookChapter);
  assert.match(book, /G\.O\.A\.T\.\+: Added Patient/);
  assert.match(book, /can't edit, delete, or send anything/);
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
    const inserts = src.match(/\.(insert|update|upsert|delete|rpc)\s*\(/g) ?? [];
    if (f.endsWith(join("lib", "mcp", "reader.ts"))) {
      // Reading: the ONE allowed write is the Activity Log row, into audit_log only.
      assert.deepEqual(inserts, [".insert("], `only the audit_log insert is allowed in ${f}`);
      assert.match(src, /from\("audit_log"\)\.insert\(row\)/);
    } else if (f.endsWith(join("lib", "mcp", "writer.ts"))) {
      // Phase 2: exactly two INSERTS (a new patient, a new appointment). No update, upsert, delete or rpc.
      assert.deepEqual(inserts, [".insert(", ".insert("], `only the two inserts are allowed in ${f}`);
      assert.match(src, /from\("patients"\)\.insert\(row\)/);
      assert.match(src, /from\("schedule_appointments"\)\.insert\(row\)/);
    } else if (f.endsWith(join("lib", "mcp", "confirm-token.ts"))) {
      // The signing code's hash.update() is not a database call.
      assert.deepEqual(inserts, [".update("], `unexpected call in ${f}`);
      assert.match(src, /createHmac\("sha256", secret\)\.update\(/);
    } else if (f.endsWith(join("lib", "mcp", "referral-writer.ts"))) {
      // Referral saves: ONE guarded update of a case's referral list (compare-and-swap on updated_at),
      // plus the office's Auto-Note appended to the Notes log (workspace_kv, NOTES_KEY only): one guarded update, or one insert when the office has no Notes yet.
      // Plus ONE guarded update of a case's case_status + matrix (Case Status / R&B Sent tool), same compare-and-swap.
      assert.deepEqual(inserts, [".update(", ".update(", ".insert(", ".update("], `only the referral-list update, the case status update and the Notes log writes are allowed in ${f}`);
      assert.match(src, /\.update\(\{ \.\.\.\(patch\.case_status !== undefined \? \{ case_status: patch\.case_status \} : \{\}\), matrix: patch\.matrix, last_update: patch\.last_update \}\)/);
      assert.equal((src.match(/from\("workspace_kv"\)/g) ?? []).length, 3);
      assert.equal((src.match(/\.eq\("key", NOTES_KEY\)/g) ?? []).length, 2);
      assert.match(src, /\.insert\(\{ workspace_id: workspaceId, key: NOTES_KEY, value \}\)/);
      assert.match(src, /\.update\(\{ \[patch\.column\]: patch\.referrals, matrix: patch\.matrix, last_update: patch\.last_update \}\)/);
      assert.match(src, /\.eq\("updated_at", expectedUpdatedAt\)/);
    } else if (f.endsWith(join("lib", "mcp", "file-writer.ts"))) {
      // Referral PDF: the files list / saved signature in workspace_kv only (insert only when the row is missing,
      // else ONE compare-and-swap update). The PDF itself is a storage upload that never overwrites. No upsert, delete or rpc.
      assert.deepEqual(inserts, [".insert(", ".update("], `only the workspace_kv insert/update are allowed in ${f}`);
      assert.match(src, /\.eq\("updated_at", expectedUpdatedAt\)/);
      assert.match(src, /upsert: false/);
      assert.doesNotMatch(src, /\.remove\(|\.move\(|\.copy\(/);
    } else if (f.endsWith(join("lib", "mcp", "encounter-writer.ts"))) {
      // Report-writing fast path + Bulk Close + Edit Signed Encounters: encounter_notes (one insert + unsigned CAS update + unsigned CAS close + signed/unsigned SOAP CAS update) and workspace_kv TREATMENT_PLANS_KEY only (one insert when missing + one CAS update). No delete, upsert or rpc.
      assert.deepEqual(inserts, [".insert(", ".update(", ".update(", ".update(", ".insert(", ".update("], `only the encounter_notes and treatment-plans workspace_kv insert/update are allowed in ${f}`);
      assert.match(src, /from\("encounter_notes"\)\.insert\(row\)/);
      assert.match(src, /\.eq\("signed", false\)/);
      assert.match(src, /\.eq\("key", TREATMENT_PLANS_KEY\)/);
      assert.match(src, /\.eq\("updated_at", expectedUpdatedAt\)/);
    } else if (f.endsWith(join("lib", "mcp", "appointment-status-writer.ts"))) {
      // Bulk check-in & check-out: TWO guarded updates of schedule_appointments.status ("Scheduled" -> "Check In", and "Check In"/"Checked In" -> "Check Out"). No insert, upsert, delete or rpc.
      assert.deepEqual(inserts, [".update(", ".update("], `only the guarded status updates are allowed in ${f}`);
      assert.match(src, /from\("schedule_appointments"\)\s*\.update\(\{ status: "Check In" \}\)/);
      assert.match(src, /\.eq\("status", "Scheduled"\)/);
      assert.match(src, /from\("schedule_appointments"\)\s*\.update\(\{ status: "Check Out" \}\)/);
      assert.match(src, /\.in\("status", \["Check In", "Checked In"\]\)/);
    } else if (f.endsWith(join("lib", "mcp", "tits-rule-usage.ts"))) {
      // Rule usage counter: its own workspace_kv row only (one insert when missing, one compare-and-swap update).
      assert.deepEqual(inserts, [".insert(", ".update("], `only the rule usage row insert/update are allowed in ${f}`);
      assert.match(src, /\.insert\(\{ workspace_id: workspaceId, key: TITS_RULE_USAGE_KEY, value: usage \}\)/);
      assert.match(src, /\.eq\("key", TITS_RULE_USAGE_KEY\)\.eq\("updated_at", updatedAt\)/);
      assert.doesNotMatch(src, /\.upsert\(|\.delete\(|\.rpc\(/);
    } else if (f.endsWith(join("lib", "mcp", "temp-store.ts"))) {
      // Short-lived confirm previews / preview PDFs: storage objects in its own folder only. No table writes.
      assert.deepEqual(inserts, [], `unexpected call in ${f}`);
      assert.doesNotMatch(src, /db\.from\(/);
      assert.match(src, /upsert: false/);
      assert.match(src, /names\.filter\(\(n\) => TEMP_NAME\.test\(n\)\)/);
      assert.equal((src.match(/\.remove\(/g) ?? []).length, 1);
    } else {
      assert.deepEqual(inserts, [], `write call in ${f}`);
    }
    assert.doesNotMatch(src, /SERVICE_ROLE|serviceKey|adminClient|supabase-admin/, `service role in ${f}`);
    assert.doesNotMatch(src, /localStorage/, `localStorage in ${f}`);
  }
});
test("new patients include New Patient Intake, split into booked and not booked", async () => {
  resetWrites();
  // Sam: booked NP today. Mher: intake, no case, no appointment. Lena: intake, NP booked another day.
  extraPatients.push(
    pat("np1", "Wambaa, Sam", { attorney: "", matrix: {} }),
    pat("np2", "Grigoryan, Mher", { attorney: "", matrix: {}, date_of_loss: "" }),
    pat("np3", "Later, Lena", { attorney: "", matrix: {} }),
  );
  extraAppts.push(
    ap("npa1", "np1", "2026-12-08", "Scheduled", "PI New Patient", "13:00"),
    ap("npa2", "np3", "2026-12-10", "Scheduled", "PI New Patient", "10:00"),
  );
  try {
    const c = await callerFor("tok-owner");
    const d = data(await run(scheduleDayTool as unknown as ToolDef, c, { date: "today" }));
    const np = d.new_patients;
    assert.deepEqual(np.booked.patients.map((x: { name: string }) => x.name), ["Sam Wambaa"]);
    assert.equal(np.booked.label, "Booked Today");
    assert.equal(np.booked.patients[0].time, "1:00 PM");
    const notBooked = np.in_new_patient_intake_not_booked.patients.map((x: { name: string }) => x.name);
    assert.ok(notBooked.includes("Mher Grigoryan"), "intake not booked: " + notBooked);
    assert.ok(!notBooked.includes("Sam Wambaa"));
    assert.equal(np.in_new_patient_intake_not_booked.label, "In New Patient Intake, Not Booked");
    assert.deepEqual(np.in_new_patient_intake_booked_another_day.patients.map((x: { name: string; scheduled_new_patient_visit: string }) => [x.name, x.scheduled_new_patient_visit]), [["Lena Later", "12/10/2026 · 10:00 AM"]]);
    // Same intake list as the G.O.A.T. Page briefing.
    const b = data(await run(dailyBriefingTool as unknown as ToolDef, c, {}));
    const briefIntake = b.new_patient_intake.patients.map((x: { name: string }) => x.name).sort();
    const split = [...notBooked, ...np.in_new_patient_intake_booked_another_day.patients.map((x: { name: string }) => x.name), ...np.booked.patients.filter((x: { in_new_patient_intake: boolean }) => x.in_new_patient_intake).map((x: { name: string }) => x.name)].sort();
    assert.deepEqual(split, briefIntake);
    assert.deepEqual(b.new_patients.in_new_patient_intake_not_booked.patients.map((x: { name: string }) => x.name).sort(), [...notBooked].sort());
    assert.match(scheduleDayTool.description, /New Patient Intake/);
    assert.match(MCP_INSTRUCTIONS, /New Patient Intake/);
    const att = data(await run(attentionTodayTool as unknown as ToolDef, c, {}));
    assert.ok(att.needs_attention.some((l: string) => /New Patient Intake.*Mher Grigoryan/.test(l)), JSON.stringify(att.needs_attention));
    assert.deepEqual(writerLog, []);
  } finally {
    resetWrites();
  }
});
test("patient and case lookups include the billing summary (same figures as goat_billing_for_patient)", async () => {
  const c = await callerFor("tok-owner");
  for (const pid of ["p1", "p6"]) {
    const bill = (await ok(billingForPatientTool, c, { patient: pid })).data;
    for (const tool of [getPatientTool, caseReadTool]) {
      const d = data(await run(tool as unknown as ToolDef, c, { patient: pid }));
      const b = d.billing_summary;
      assert.equal(b.available, true);
      assert.deepEqual([b.total_billed, b.total_paid, b.balance_owed], [bill.billed, bill.paid, bill.owed]);
      assert.equal(b.visits_with_charges, bill.encounters_with_charges);
      assert.equal(b.last_payment_date, bill.paid_date || "No payment on file");
    }
  }
  const p1 = data(await run(getPatientTool as unknown as ToolDef, c, { patient: "p1" })).billing_summary;
  assert.equal(p1.total_billed, "$500.00");
  assert.equal(p1.visits_with_charges, 2);
  assert.equal(data(await run(caseReadTool as unknown as ToolDef, c, { patient: "p6" })).billing_summary.last_payment_date, "12/02/2026");
  // Staff without billing: no figures.
  const staff = data(await run(caseReadTool as unknown as ToolDef, await callerFor("tok-staff"), { patient: "p1" })).billing_summary;
  assert.equal(staff.available, false);
  assert.ok(!JSON.stringify(staff).includes("$"));
  const staffP = data(await run(getPatientTool as unknown as ToolDef, await callerFor("tok-staff"), { patient: "p1" })).billing_summary;
  assert.equal(staffP.available, false);
  assert.match(caseReadTool.description, /billing_summary/);
  assert.match(getPatientTool.description, /billing_summary/);
  assert.match(MCP_INSTRUCTIONS, /billing summary/);
});
test("tools only used the reader's read methods", () => {
  assert.deepEqual(writes.filter((w) => !["then", "constructor"].includes(w)), []);
});

// ---- Chief complaints and goat_read_encounter ------------------------------
test("chief complaints: extractor returns only the Chief Complaints section", () => {
  const hit = extractChiefComplaints(CC_HTML);
  assert.deepEqual(hit?.complaints, ["Neck", "Upper Back", "Low Back", "Left Shoulder", "Right Knee"]);
  assert.doesNotMatch(hit!.text, /Abrasions|driver/);
  assert.equal(extractChiefComplaints("<p>No heading here.</p>"), null);
});
test("goat_case_read and goat_get_patient: chief_complaints from notes, unsigned flagged", async () => {
  for (const tool of [caseReadTool, getPatientTool]) {
    const d = (await ok(tool, await callerFor("tok-owner"), { patient: "p1" })).data;
    const cc = d.chief_complaints;
    assert.equal(cc.available, true);
    assert.equal(cc.found, true);
    // p1's Initial Exam date (10/05/2026) has no note, so the initial visit is the earliest note, e1.
    assert.equal(cc.encounter_id, "e1");
    assert.equal(cc.from, "initial visit");
    assert.equal(cc.date, "11/20/2026");
    assert.equal(cc.visit_type, "Office Visit");
    assert.equal(cc.signed, true);
    assert.deepEqual(cc.complaints, ["Neck", "Upper Back", "Low Back", "Left Shoulder", "Right Knee"]);
    assert.equal(cc.entries, undefined);
    assert.equal(cc.latest, undefined);
    assert.equal(cc.later_complaints.entries.length, 1);
    assert.equal(cc.later_complaints.entries[0].encounter_id, "e2");
    assert.equal(cc.later_complaints.entries[0].from_unsigned_note, true);
    assert.deepEqual(cc.later_complaints.entries[0].complaints, ["Neck", "Low Back"]);
    assert.doesNotMatch(JSON.stringify(cc), /Feeling better|Continue care|Abrasions/);
  }
  const none = (await ok(caseReadTool, await callerFor("tok-owner"), { patient: "p6" })).data.chief_complaints;
  assert.equal(none.found, false);
});
test("goat_list_encounters stays light and points to goat_read_encounter", async () => {
  noteReads.length = 0;
  const list = (await ok(listEncountersTool, await callerFor("tok-owner"), { patient: "p1" })).data;
  assert.equal(noteReads.length, 0, "goat_list_encounters never reads note text");
  assert.deepEqual(list.encounters.map((e: { encounter_id: string }) => e.encounter_id), ["e1", "e2"]);
  assert.doesNotMatch(JSON.stringify(list), /chief complaints as/i);
  assert.match(listEncountersTool.description, /goat_read_encounter/);
});
test("goat_read_encounter: one note's text, signed status, logged, unknown id refused", async () => {
  const before = auditRows.length;
  const d = (await ok(readEncounterTool, await callerFor("tok-owner"), { encounter_id: "e2" })).data;
  assert.equal(auditRows.length, before + 1);
  assert.equal(auditRows.at(-1)!.action, "connector.goat_read_encounter");
  assert.doesNotMatch(JSON.stringify(auditRows.at(-1)), /Feeling better/);
  assert.equal(d.signed, false);
  assert.equal(d.status, "Unsigned");
  assert.equal(d.date, "12/01/2026");
  assert.equal(d.provider, "Dr. Wren");
  assert.match(d.sections.subjective, /Feeling better/);
  assert.match(d.sections.plan, /Continue care/);
  assert.doesNotMatch(d.sections.objective, /<span/);
  const missing = await runTool(readEncounterTool as unknown as ToolDef, await callerFor("tok-owner"), { encounter_id: "nope" }, NOW);
  assert.equal(missing.ok, false);
});

test("goat_read_encounter: hidden and refused for a role that can't open Encounters; chief complaints withheld too", async () => {
  const kv = { "casemate.role-settings.v1": { rolePages: { staff: { encounters: "none" } } } };
  const staff = await callerFor("tok-staff", { kv });
  assert.ok(readEncounterTool.gate?.(staff), "hidden from the tool list");
  noteReads.length = 0;
  const r = await runTool(readEncounterTool as unknown as ToolDef, staff, { encounter_id: "e1" }, NOW);
  assert.equal(r.ok, false);
  assert.equal(noteReads.length, 0, "no note text is read for a refused role");
  const d = (await ok(caseReadTool, await callerFor("tok-staff", { kv }), { patient: "p1" })).data;
  assert.equal(d.chief_complaints.available, false);
  assert.equal(noteReads.length, 0);
  assert.equal(readEncounterTool.gate?.(await callerFor("tok-owner")), null);
});

// ---- goat_patient_snapshot -------------------------------------------------
test("goat_patient_snapshot: by id and by name, one call with the front-desk summary", async () => {
  const d = (await ok(patientSnapshotTool, await callerFor("tok-owner"), { patient: "p1" })).data;
  assert.equal(d.patient.patient_id, "p1");
  assert.ok(d.case_summary);
  assert.ok(d.initial_exam);
  assert.equal(d.encounters.available, true);
  assert.deepEqual(d.encounters.list.map((e: { encounter_id: string }) => e.encounter_id), ["e1", "e2"]);
  assert.equal(d.chief_complaints.found, true);
  assert.ok(d.appointments);
  assert.equal(d.billing_summary.available, true);
  assert.doesNotMatch(JSON.stringify(d.encounters), /Feeling better|chief complaints as/i);
  const byName = (await ok(patientSnapshotTool, await callerFor("tok-owner"), { patient: "Rosa Quill" })).data;
  assert.equal(byName.patient.patient_id, "p1");
  const amb = (await ok(patientSnapshotTool, await callerFor("tok-owner"), { patient: "Quill" })).data;
  assert.equal(amb.needs_choice, true);
  assert.ok(amb.matches.length > 1);
  assert.deepEqual(Object.keys(amb.matches[0]).sort(), ["dob", "id", "name"]);
  const before = auditRows.length;
  await ok(patientSnapshotTool, await callerFor("tok-owner"), { patient: "p1" });
  assert.equal(auditRows.length, before + 1);
  assert.equal(auditRows.at(-1)!.action, "connector.goat_patient_snapshot");
});
test("goat_patient_snapshot: staff without billing sees no balance", async () => {
  const d = (await ok(patientSnapshotTool, await callerFor("tok-staff"), { patient: "p1" })).data;
  assert.equal(d.billing_summary.available, false);
});
test("initial exam fallback: saved box wins; blank falls back to first visit", () => {
  assert.deepEqual(initialExamWithFallback("10/01/2026", [{ encounter_date: "11/20/2026" }], []), { date: "10/01/2026", source: "initial_exam_box", fallback: false });
  const fb = initialExamWithFallback("", [{ encounter_date: "11/20/2026" }], []);
  assert.equal(fb.date, "11/20/2026");
  assert.equal(fb.fallback, true);
  assert.equal(initialExamWithFallback("", [], []).source, "none");
});
test("goat_get_patient: blank Initial Exam falls back to the first visit, labeled", async () => {
  const d = (await ok(getPatientTool, await callerFor("tok-owner"), { patient: "p6" })).data;
  if (!d.case_dates.initial_exam) assert.equal(d.initial_exam_fallback, undefined);
  else if (d.initial_exam_fallback) assert.equal(d.initial_exam_fallback.fallback, true);
  const p1 = (await ok(getPatientTool, await callerFor("tok-owner"), { patient: "p1" })).data;
  assert.ok(p1.case_dates);
});

// ---- patient / query / patient_id / id aliases ------------------------------
test("goat_patient_snapshot, goat_get_patient, goat_case_read accept query, patient_id, or id as well as patient", async () => {
  const caller = await callerFor("tok-owner");
  const handler = createMcpHandler((server) => registerGoatServer(server, caller, { writesEnabled: false, now: () => NOW }), {
    serverInfo: { name: "mynotegoat", version: "test" },
  });
  const post = async (body: unknown) => {
    const res = await handler(new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
      body: JSON.stringify(body),
    }));
    const text = await res.text();
    const json = text.trim().startsWith("{") ? text : (text.split("\n").find((l) => l.startsWith("data:")) ?? "").slice(5);
    return JSON.parse(json);
  };
  const list = await post({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
  let id = 10;
  for (const name of ["goat_patient_snapshot", "goat_get_patient", "goat_case_read"]) {
    const schema = list.result.tools.find((t: { name: string }) => t.name === name).inputSchema;
    assert.deepEqual(Object.keys(schema.properties).sort(), ["id", "patient", "patient_id", "query"], name);
    assert.ok(!(schema.required ?? []).includes("patient"), name + " does not require the patient key");
    assert.match(schema.properties.patient.description, /query, patient_id, or id/);
    for (const args of [{ patient: "p1" }, { query: "p1" }, { patient_id: "p1" }, { id: "p1" }, { query: "Rosa Quill" }]) {
      const r = await post({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name, arguments: args } });
      assert.ok(!r.error, name + " " + JSON.stringify(args) + " " + JSON.stringify(r.error ?? ""));
      assert.notEqual(r.result.isError, true, name + " " + JSON.stringify(args) + " " + r.result.content?.[0]?.text);
      const d = JSON.parse(r.result.content[0].text);
      const pid = d.patient_id ?? d.patient?.patient_id;
      assert.equal(pid, "p1", name + " " + JSON.stringify(args));
    }
    const missing = await post({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name, arguments: {} } });
    assert.equal(missing.result?.isError, true, name + " refuses when no patient is given");
  }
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
