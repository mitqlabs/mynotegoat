/**
 * G.O.A.T.+ Add Patient / + Case fast path: goat_create_patient (Step 1 preview,
 * saves nothing) and goat_confirm_create_patient (Step 2 confirmed write).
 * Fictional data only; in-memory stand-ins (no network, no database).
 * Run: npx tsx scripts/tests/mcp-create-patient.test.ts
 */
import assert from "node:assert/strict";
import { resolveSession, type McpCaller } from "../../src/lib/mcp/session";
import type { McpWriter } from "../../src/lib/mcp/writer";
import type { AppointmentRow, PatientRow } from "../../src/lib/cloud-rows";
import type { AppointmentRowLite, AuditRowInput, McpBackend, McpReader, McpUser, PatientRowLite } from "../../src/lib/mcp/reader";
import { registeredTools, runTool } from "../../src/lib/mcp/server";
import type { ToolDef } from "../../src/lib/mcp/tools/shared";
import { confirmCreatePatientTool, createPatientTool } from "../../src/lib/mcp/tools/write-tools";

let pass = 0;
const tests: Array<[string, () => unknown]> = [];
const test = (name: string, fn: () => unknown) => tests.push([name, fn]);
// ---- MCP fixtures (fictional) ----------------------------------------------
const OWNER = "11111111-1111-4111-8111-111111111111";
const DEMO = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-08T18:00:00Z"); // Tue 12/08/2026, 10:00 AM LA
const SECRET = "test-secret-0123456789-abcdefghij";
const office = {
  officeName: "Sunny Spine Demo",
  doctorName: "Dr. Wren",
  multiLocation: true,
  locations: [
    { id: "loc-a", name: "Sunny Spine Alder", nickname: "Alder", city: "Alder" },
    { id: "loc-b", name: "Sunny Spine Birch", nickname: "Birch", city: "Birch" },
  ],
};
function pat(id: string, full: string, extra: Partial<PatientRowLite> = {}): PatientRowLite {
  return {
    id, full_name: full, dob: "01/02/1990", sex: null, phone: "(555) 010-0000", email: null, address: null,
    attorney: "Lantern Law", case_status: "Active", date_of_loss: "10/01/2026", matrix: { initialExam: "10/05/2026" },
    alerts: null, is_cash_patient: false, location_id: "loc-a", related_cases: null, ...extra,
  };
}
const patients: PatientRowLite[] = [pat("p1", "Quill, Rosa"), pat("p2", "Quill, Ronan", { location_id: "loc-b" })];
function ap(id: string, pid: string, date: string, status: string, type = "Office Visit", time = "09:00"): AppointmentRowLite {
  return { id, patient_id: pid, patient_name: "", provider: "Dr. Wren", location: "", appointment_type: type, room: "", date, start_time: time, duration_min: 15, status };
}
const appts: AppointmentRowLite[] = [
  ap("a1", "p1", "2026-11-20", "Check Out"),
  ap("a8", "p2", "2026-12-15", "Scheduled", "Office Visit", "11:00"),
];
for (let i = 0; i < 3; i++) appts.push(ap("full" + i, "p2", "2026-12-16", "Scheduled", "Office Visit", "14:00"));
appts.push(ap("full3", "p2", "2026-12-16", "Scheduled", "Office Visit", "14:00"));
const officeKv: Record<string, unknown> = {
  "casemate.office-settings.v1": office,
  "casemate.mcp-connector.v1": { enabled: true, timezone: "America/Los_Angeles" },
  "casemate.contact-directory.v1": [
    { id: "c1", name: "Lantern Law", category: "Attorney", phone: "8185550199", email: "" },
    { id: "c2", name: "Harbor Injury Group", category: "Attorney", phone: "", email: "" },
    { id: "c3", name: "Lantern Imaging", category: "Imaging", phone: "", email: "" },
  ],
  "casemate.key-dates.v1": [{ id: "k1", startDate: "2026-12-24", endDate: "2026-12-25", officeStatus: "Closed", reason: "Holiday" }],
  "casemate.schedule-appointment-types.v1": [
    { name: "New Patient", durationMin: 30 },
    { name: "Office Visit", durationMin: 15 },
    { name: "Re-Exam", durationMin: 45 },
  ],
};

const writerLog: { table: "patients" | "schedule_appointments"; row: PatientRow | AppointmentRow }[] = [];
const extraPatients: PatientRowLite[] = [];
const extraAppts: AppointmentRowLite[] = [];
const auditRows: AuditRowInput[] = [];
function resetWrites() {
  writerLog.length = 0;
  extraPatients.length = 0;
  extraAppts.length = 0;
}
function fakeWriter(): McpWriter {
  return {
    async insertPatient(row) {
      if (extraPatients.some((p) => p.id === row.id)) return { ok: false, error: "duplicate key", alreadyThere: true };
      writerLog.push({ table: "patients", row });
      extraPatients.push({
        id: row.id, full_name: row.full_name, dob: row.dob, sex: row.sex, phone: row.phone, email: row.email, address: row.address, attorney: row.attorney, case_status: row.case_status,
        date_of_loss: row.date_of_loss, matrix: row.matrix, alerts: row.alerts, is_cash_patient: row.is_cash_patient, location_id: row.location_id, related_cases: null,
      });
      return { ok: true };
    },
    async insertAppointment(row) {
      if (extraAppts.some((a) => a.id === row.id)) return { ok: false, error: "duplicate key", alreadyThere: true };
      writerLog.push({ table: "schedule_appointments", row });
      extraAppts.push({ id: row.id, patient_id: row.patient_id, patient_name: row.patient_name, provider: row.provider, location: row.location, appointment_type: row.appointment_type, room: row.room, date: row.date, start_time: row.start_time, duration_min: row.duration_min, status: row.status });
      return { ok: true };
    },
  } as McpWriter;
}
function fakeBackend(): McpBackend {
  const users: Record<string, McpUser> = { "tok-demo": { id: DEMO, email: "demo@example.test", app_metadata: { demo_office: true }, email_confirmed_at: "2026-01-01" } };
  const reader = {
    async memberRow() { return { ok: true as const, data: null }; },
    async profile() { return { ok: true as const, data: { approval_status: "approved", is_admin: false } }; },
    async kv(_ws: string, keys: string[]) {
      const map = new Map<string, unknown>();
      for (const k of keys) if (k in officeKv) map.set(k, officeKv[k]);
      return { ok: true as const, data: map };
    },
    async patients() { return { ok: true as const, data: [...patients, ...extraPatients] }; },
    async appointments(_ws: string, range: { from?: string; to?: string; patientIds?: string[] }) {
      return {
        ok: true as const,
        data: [...appts, ...extraAppts].filter((a) => (!range.from || a.date >= range.from) && (!range.to || a.date <= range.to) && (!range.patientIds || range.patientIds.includes(a.patient_id))),
      };
    },
    async encounters() { return { ok: true as const, data: [] }; },
    async files() { return { ok: true as const, data: [] }; },
  } as unknown as McpReader;
  return {
    getUser: async (t: string) => users[t] ?? null,
    readerFor: () => reader,
    writerFor: () => fakeWriter(),
    auditFor: () => ({ async append(row: AuditRowInput) { auditRows.push(row); return true; } }),
  } as unknown as McpBackend;
}
async function demoCaller(): Promise<McpCaller> {
  const r = await resolveSession("tok-demo", fakeBackend(), { demoOnly: true, confirmSecret: SECRET });
  assert.ok(r.ok, "demo caller");
  return (r as { ok: true; caller: McpCaller }).caller;
}
async function run(tool: ToolDef, caller: McpCaller, args: unknown) { return runTool(tool, caller, args, NOW);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = Record<string, any>;
function data(r: Awaited<ReturnType<typeof run>>): Loose {
  assert.ok(r.ok, "expected ok, got refusal: " + (!r.ok ? r.refusal : ""));
  return (r as { ok: true; data: Loose }).data;
}
const T = (t: unknown) => t as ToolDef;

test("registry: offered with the G.O.A.T.+ save switch even when the Phase 2 writes switch is off; never twice", () => {
  const a = registeredTools({ writesEnabled: false, referralWrites: true }).map((t) => t.name);
  assert.ok(a.includes("goat_create_patient"));
  assert.ok(a.includes("goat_confirm_create_patient"));
  const b = registeredTools({ writesEnabled: true, referralWrites: true }).map((t) => t.name);
  assert.equal(b.filter((n) => n === "goat_create_patient").length, 1);
  const c = registeredTools({ writesEnabled: false, referralWrites: false }).map((t) => t.name);
  assert.ok(!c.includes("goat_create_patient"));
});

test("preview: validates names, saves nothing, auto Case # = MMDDYY + last2 + first2 like + Case", async () => {
  resetWrites();
  const caller = await demoCaller();
  const none = await run(T(createPatientTool), caller, { location: "Alder" });
  assert.equal(none.ok, false);
  const d = data(await run(T(createPatientTool), caller, { first_name: "Leslie", last_name: "Velasquez", doi: "07/18/2026", phone: "(818) 555-0123", location_id: "loc-a" }));
  assert.equal(writerLog.length, 0);
  assert.equal(d.nothing_saved_yet, true);
  assert.equal(d.preview.stored_name, "Velasquez, Leslie");
  assert.equal(d.preview.case_number, "071826VELE");
  assert.equal(d.preview.date_of_injury, "07/18/2026");
  assert.equal(d.preview.phone, "818-555-0123");
  assert.equal(d.preview.case_status, "Active");
  assert.equal(d.preview.attorney, "no attorney");
  assert.ok(d.confirm_token);
  assert.deepEqual(d.potential_duplicates, []);
});

test("preview: full_name parsed (First Last and Last, First); dob alias", async () => {
  resetWrites();
  const caller = await demoCaller();
  const a = data(await run(T(createPatientTool), caller, { full_name: "Aksel Galstian", location: "Alder" }));
  assert.equal(a.preview.stored_name, "Galstian, Aksel");
  const b = data(await run(T(createPatientTool), caller, { full_name: "Galstian, Aksel", dob: "03/04/1985", location: "Alder" }));
  assert.equal(b.preview.stored_name, "Galstian, Aksel");
  assert.equal(b.preview.date_of_birth, "03/04/1985");
  assert.equal(writerLog.length, 0);
});

test("preview: bad phone / bad DOI / future DOI / non-default case status refused", async () => {
  resetWrites();
  const caller = await demoCaller();
  for (const args of [
    { first_name: "Ann", last_name: "Bee", phone: "818-55", location: "Alder" },
    { first_name: "Ann", last_name: "Bee", date_of_injury: "13/40/2026", location: "Alder" },
    { first_name: "Ann", last_name: "Bee", date_of_injury: "12/20/2026", location: "Alder" },
    { first_name: "Ann", last_name: "Bee", location: "Alder", case_status: "Discharged" },
  ]) {
    const r = await run(T(createPatientTool), caller, args);
    assert.equal(r.ok, false, JSON.stringify(args));
  }
  assert.equal(writerLog.length, 0);
});

test("preview: case_number must match NoteGoat's own Case #", async () => {
  const caller = await demoCaller();
  const ok = data(await run(T(createPatientTool), caller, { first_name: "Leslie", last_name: "Velasquez", doi: "07/18/2026", case_number: "071826VELE", location: "Alder" }));
  assert.equal(ok.preview.case_number, "071826VELE");
  const bad = await run(T(createPatientTool), caller, { first_name: "Leslie", last_name: "Velasquez", doi: "07/18/2026", case_number: "ABC123", location: "Alder" });
  assert.equal(bad.ok, false);
});

test("preview: attorney matched against Contacts; unknown attorney kept as typed; SELF = Self", async () => {
  const caller = await demoCaller();
  const m = data(await run(T(createPatientTool), caller, { first_name: "Ann", last_name: "Bee", attorney: "lantern law firm", location: "Alder" }));
  assert.equal(m.preview.attorney, "Lantern Law");
  assert.equal(m.attorney_match.matched, true);
  assert.equal(m.attorney_match.contact_phone, "818-555-0199");
  const u = data(await run(T(createPatientTool), caller, { first_name: "Ann", last_name: "Bee", attorney: "Brand New Law", location: "Alder" }));
  assert.equal(u.preview.attorney, "Brand New Law");
  assert.equal(u.attorney_match.matched, false);
  const s = data(await run(T(createPatientTool), caller, { first_name: "Ann", last_name: "Bee", attorney: "SELF", location: "Alder" }));
  assert.equal(s.preview.attorney, "no attorney");
});

test("preview: potential duplicates surfaced (same name; exact name+DOI asks before adding)", async () => {
  resetWrites();
  const caller = await demoCaller();
  const same = data(await run(T(createPatientTool), caller, { first_name: "Rosa", last_name: "Quill", location: "Alder" }));
  assert.ok(same.confirm_token, "same name alone does not block");
  assert.equal(same.potential_duplicates[0].patient_id, "p1");
  const exact = data(await run(T(createPatientTool), caller, { first_name: "Rosa", last_name: "Quill", date_of_injury: "10/01/2026", location: "Alder" }));
  assert.equal(exact.duplicate_found, true);
  assert.equal(exact.potential_duplicates[0].patient_id, "p1");
  const phone = data(await run(T(createPatientTool), caller, { first_name: "Rosa", last_name: "Quill", phone: "555-010-0000", date_of_injury: "10/01/2026", location: "Alder", allow_duplicate: true }));
  assert.ok(phone.potential_duplicates.some((p: Loose) => p.patient_id === "p1"));
  assert.equal(writerLog.length, 0);
});

test("confirm: saves the UI-shaped record, returns id / case # / URL; idempotent on retry", async () => {
  resetWrites();
  const caller = await demoCaller();
  const d = data(await run(T(createPatientTool), caller, {
    full_name: "Leslie Velasquez", phone: "8185550123", doi: "7/18/2026", attorney: "Lantern Law", dob: "01/02/1990",
    email: "leslie@example.test", sex: "Female", address: "1 Main St", notes: "Called by attorney", location: "Alder",
  }));
  assert.equal(writerLog.length, 0);
  const s = data(await run(T(confirmCreatePatientTool), caller, { confirm_token: d.confirm_token }));
  assert.equal(s.saved, true);
  assert.match(s.patient_id, /^PT-\d+-\d{3}$/);
  assert.equal(s.case_number, "071826VELE");
  assert.equal(s.full_name, "Leslie Velasquez");
  assert.equal(s.phone, "818-555-0123");
  assert.equal(s.date_of_injury, "07/18/2026");
  assert.equal(s.case_status, "Active");
  assert.equal(s.patient_page_url, "https://www.mynotegoat.com/patients/" + s.patient_id);
  const row = writerLog[0].row as PatientRow;
  assert.equal(writerLog.length, 1);
  assert.equal(row.full_name, "Velasquez, Leslie");
  assert.equal(row.attorney, "Lantern Law");
  assert.equal(row.dob, "1990-01-02");
  assert.equal(row.date_of_loss, "2026-07-18");
  assert.equal(row.email, "leslie@example.test");
  assert.equal(row.sex, "Female");
  assert.equal(row.address, "1 Main St");
  assert.equal(row.case_status, "Active");
  assert.equal(row.location_id, "loc-a");
  assert.equal((row.matrix as Record<string, string>).notes, "Called by attorney");
  assert.equal((row.matrix as Record<string, string>).lien, "Pending");
  const again = data(await run(T(confirmCreatePatientTool), caller, { confirm_token: d.confirm_token }));
  assert.equal(again.already_saved, true);
  assert.equal(writerLog.length, 1);
  const tampered = await run(T(confirmCreatePatientTool), caller, { confirm_token: d.confirm_token.slice(0, -2) + "zz" });
  assert.equal(tampered.ok, false);
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); pass++; console.log("PASS", name); } catch (e) { failed++; console.log("FAIL", name); console.log(e); }
  }
  console.log(pass + "/" + tests.length + " mcp-create-patient tests passed");
  if (failed) process.exit(1);
})();
