/**
 * Optional phone on new patients + G.O.A.T.+ fast-path names
 * goat_create_patient / goat_confirm_create_patient and
 * goat_book_appointment / goat_confirm_book_appointment.
 * Fictional data only; in-memory stand-ins (no network, no database).
 * Run: npx tsx scripts/tests/optional-phone-fast-new-patient.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hasPatientPhone, optionalPatientPhoneProblem } from "../../src/lib/phone-format";
import { buildNewPatientRecord } from "../../src/lib/new-patient-record";
import { resolveSession, type McpCaller } from "../../src/lib/mcp/session";
import type { McpWriter } from "../../src/lib/mcp/writer";
import type { AppointmentRow, PatientRow } from "../../src/lib/cloud-rows";
import type { AppointmentRowLite, AuditRowInput, McpBackend, McpReader, McpUser, PatientRowLite } from "../../src/lib/mcp/reader";
import { registeredTools, runTool } from "../../src/lib/mcp/server";
import type { ToolDef } from "../../src/lib/mcp/tools/shared";
import {
  bookAppointmentTool,
  confirmBookAppointmentTool,
  confirmBookingTool,
  confirmCreatePatientTool,
  confirmNewPatientTool,
  createPatientTool,
  prepareBookingTool,
  prepareNewPatientTool,
} from "../../src/lib/mcp/tools/write-tools";

let pass = 0;
const tests: Array<[string, () => unknown]> = [];
const test = (name: string, fn: () => unknown) => tests.push([name, fn]);

// ---- Optional phone rule ---------------------------------------------------
test("optional phone: blank allowed, 10 digits ok, partial rejected", () => {
  for (const blank of ["", "   ", "-", undefined, null, "()"]) assert.equal(optionalPatientPhoneProblem(blank), null, String(blank));
  assert.equal(optionalPatientPhoneProblem("818-555-0123"), null);
  assert.equal(optionalPatientPhoneProblem("(818) 555-0123"), null);
  assert.equal(optionalPatientPhoneProblem("1 818 555 0123"), null);
  for (const bad of ["818", "818-555", "555-012", "818555012"]) assert.match(optionalPatientPhoneProblem(bad) ?? "", /10 digits/, bad);
});
test("blank stored phone ('-' or '') is not a phone for display", () => {
  assert.equal(hasPatientPhone("-"), false);
  assert.equal(hasPatientPhone(""), false);
  assert.equal(hasPatientPhone(undefined), false);
  assert.equal(hasPatientPhone("818-555-0123"), true);
});
test("record builder: no phone stores the same '-' blank marker the patient page saves", () => {
  const rec = buildNewPatientRecord(
    { firstName: "No", lastName: "Phone", dateOfLoss: "" },
    { id: "PT-1-001", createdAtIso: "2026-12-08T18:00:00Z", todayIso: "2026-12-08", caseNumberFormat: "", existingCaseSeqs: [] },
  );
  assert.ok(rec);
  assert.equal(rec!.phone, "-");
  assert.equal(rec!.matrix?.contact, undefined);
});
test("new-patient forms no longer require a phone", () => {
  const files = ["src/app/(portal)/patients/page.tsx", "src/app/(portal)/appointments/page.tsx", "src/components/new-appointment-modal.tsx"];
  for (const f of files) {
    const s = readFileSync(f, "utf8");
    assert.doesNotMatch(s, /phone number \(10 digits\)\."/, f);
    assert.match(s, /optionalPatientPhoneProblem/, f);
  }
});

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
async function run(tool: ToolDef, caller: McpCaller, args: unknown) {
  return runTool(tool, caller, args, NOW);
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = Record<string, any>;
function data(r: Awaited<ReturnType<typeof run>>): Loose {
  assert.ok(r.ok, "expected ok, got refusal: " + (!r.ok ? r.refusal : ""));
  return (r as { ok: true; data: Loose }).data;
}

const T = (t: unknown) => t as ToolDef;

// ---- Registry --------------------------------------------------------------
test("registry: the four new names are listed with the writes switch", () => {
  const names = registeredTools({ writesEnabled: true }).map((t) => t.name);
  for (const n of ["goat_create_patient", "goat_confirm_create_patient", "goat_book_appointment", "goat_confirm_book_appointment"]) assert.ok(names.includes(n), n);
  assert.ok(!registeredTools({ writesEnabled: false }).some((t) => /create_patient|book_appointment/.test(t.name)));
});

// ---- Create patient --------------------------------------------------------
test("goat_create_patient: no phone previews, saves nothing, confirm saves the UI's blank-phone record", async () => {
  resetWrites();
  const caller = await demoCaller();
  const d = data(await run(T(createPatientTool), caller, { first_name: "Texty", last_name: "Nopho", location: "Alder" }));
  assert.equal(writerLog.length, 0);
  assert.equal(d.nothing_saved_yet, true);
  assert.equal(d.preview.phone, "No phone");
  assert.equal(d.preview.stored_name, "Nopho, Texty");
  assert.ok(d.confirm_token);
  const saved = data(await run(T(confirmCreatePatientTool), caller, { confirm_token: d.confirm_token }));
  assert.equal(saved.saved, true);
  assert.match(saved.patient_id, /^PT-\d+-\d{3}$/);
  assert.equal(saved.patient_url, "/patients/" + saved.patient_id);
  const row = writerLog[0].row as PatientRow;
  assert.equal(writerLog.length, 1);
  assert.equal(row.full_name, "Nopho, Texty");
  assert.equal(row.phone, "-");
  assert.equal(row.attorney, "Self");
  assert.equal(row.case_status, "Active");
  assert.equal(row.location_id, "loc-a");
  assert.equal(row.priority, "Normal");
  assert.equal((row.matrix as Record<string, string> | null)?.lien, "Pending");
  assert.equal((row.matrix as Record<string, string> | null)?.contact, undefined);
});
test("goat_create_patient: blank phone string and phone omitted behave the same; 10-digit phone formatted; partial refused", async () => {
  resetWrites();
  const caller = await demoCaller();
  const blank = data(await run(T(createPatientTool), caller, { first_name: "Texty", last_name: "Nopho", phone: "", location: "Alder" }));
  assert.equal(blank.preview.phone, "No phone");
  const withPhone = data(await run(T(createPatientTool), caller, { first_name: "Texty", last_name: "Withph", phone: "(818) 555-0123", location: "Alder" }));
  assert.equal(withPhone.preview.phone, "818-555-0123");
  const saved = data(await run(T(confirmCreatePatientTool), caller, { confirm_token: withPhone.confirm_token }));
  const row = writerLog.find((w) => w.table === "patients" && (w.row as PatientRow).id === saved.patient_id)!.row as PatientRow;
  assert.equal(row.phone, "818-555-0123");
  assert.equal((row.matrix as Record<string, string>).contact, "818-555-0123");
  const partial = await run(T(createPatientTool), caller, { first_name: "Texty", last_name: "Part", phone: "818-55", location: "Alder" });
  assert.equal(partial.ok, false);
  assert.match(!partial.ok ? partial.refusal : "", /10 digits/);
});
test("goat_create_patient: same record as the original goat_prepare_new_patient for the same input", async () => {
  resetWrites();
  const caller = await demoCaller();
  const args = { first_name: "Same", last_name: "Record", phone: "8185550123", date_of_birth: "03/04/1985", date_of_injury: "11/20/2026", attorney: "Lantern Law", location: "Birch", sex: "Female" };
  const a = data(await run(T(createPatientTool), caller, args));
  const b = data(await run(T(prepareNewPatientTool), caller, args));
  assert.deepEqual(a.preview, b.preview);
  // A token from either preview name confirms with either confirm name.
  const saved = data(await run(T(confirmNewPatientTool), caller, { confirm_token: a.confirm_token }));
  assert.equal(saved.saved, true);
});
test("goat_create_patient: address parts, marital status, date_of_loss and case_type", async () => {
  resetWrites();
  const caller = await demoCaller();
  const d = data(await run(T(createPatientTool), caller, {
    first_name: "Addr", last_name: "Parts", location: "Alder", street: "12 Main St", unit: "Apt 4", city: "Glendale", state: "ca", zip: "91203",
    marital_status: "Married", date_of_loss: "11/02/2026",
  }));
  assert.equal(d.preview.address, "12 Main St, Apt 4, Glendale, CA 91203");
  assert.equal(d.preview.marital_status, "Married");
  assert.equal(d.preview.date_of_injury, "11/02/2026");
  const saved = data(await run(T(confirmCreatePatientTool), caller, { confirm_token: d.confirm_token }));
  const row = writerLog[0].row as PatientRow;
  assert.equal(saved.saved, true);
  assert.equal(row.address, "12 Main St, Apt 4, Glendale, CA 91203");
  assert.equal(row.marital_status, "Married");
  const cash = data(await run(T(createPatientTool), caller, { first_name: "Cash", last_name: "Person", location: "Alder", case_type: "Cash" }));
  assert.equal(cash.preview.case_type, "Cash (non-PI)");
  const bad = await run(T(createPatientTool), caller, { first_name: "Bad", last_name: "Type", location: "Alder", case_type: "Weird" });
  assert.equal(bad.ok, false);
});
test("goat_create_patient: duplicate (same name + DOB) warns with the existing chart and saves nothing", async () => {
  resetWrites();
  const caller = await demoCaller();
  const d = data(await run(T(createPatientTool), caller, { first_name: "Rosa", last_name: "Quill", date_of_birth: "01/02/1990", location: "Alder" }));
  assert.equal(d.duplicate_found, true);
  assert.equal(d.matches[0].patient_id, "p1");
  assert.equal(d.matches[0].date_of_birth, "01/02/1990");
  assert.equal(d.confirm_token, undefined);
  assert.equal(writerLog.length, 0);
  const anyway = data(await run(T(createPatientTool), caller, { first_name: "Rosa", last_name: "Quill", date_of_birth: "01/02/1990", location: "Alder", allow_duplicate: true }));
  assert.ok(anyway.confirm_token);
  assert.ok(anyway.warnings.some((w: string) => /anyway/.test(w)));
});
test("goat_create_patient: confirming twice never adds a second patient; tampered token refused", async () => {
  resetWrites();
  const caller = await demoCaller();
  const d = data(await run(T(createPatientTool), caller, { first_name: "Twice", last_name: "Only", location: "Alder" }));
  data(await run(T(confirmCreatePatientTool), caller, { confirm_token: d.confirm_token }));
  const again = data(await run(T(confirmCreatePatientTool), caller, { confirm_token: d.confirm_token }));
  assert.equal(again.already_saved, true);
  assert.equal(writerLog.length, 1);
  const bad = await run(T(confirmCreatePatientTool), caller, { confirm_token: d.confirm_token.slice(0, -2) + "xx" });
  assert.equal(bad.ok, false);
});
test("goat_create_patient + first visit, then book: created patient can be booked with goat_book_appointment", async () => {
  resetWrites();
  const caller = await demoCaller();
  const d = data(await run(T(createPatientTool), caller, { first_name: "Book", last_name: "Me", location: "Alder" }));
  const saved = data(await run(T(confirmCreatePatientTool), caller, { confirm_token: d.confirm_token }));
  const b = data(await run(T(bookAppointmentTool), caller, { patient: saved.patient_id, date: "12/15/2026", time: "2:00 PM" }));
  assert.equal(b.nothing_saved_yet, true);
  assert.equal(b.preview.patient_id, saved.patient_id);
  assert.equal(b.preview.time, "2:00 PM");
  const booked = data(await run(T(confirmBookAppointmentTool), caller, { confirm_token: b.confirm_token }));
  assert.equal(booked.booked, true);
  assert.equal(booked.patient_url, "/patients/" + saved.patient_id);
});

// ---- Book appointment ------------------------------------------------------
test("goat_book_appointment: preview resolves type, duration, provider, status; saves nothing", async () => {
  resetWrites();
  const caller = await demoCaller();
  const d = data(await run(T(bookAppointmentTool), caller, { patient: "p1", date: "next Tuesday", time: "11:00 AM", appointment_type: "Re-Exam" }));
  assert.equal(writerLog.length, 0);
  assert.equal(d.preview.patient_id, "p1");
  assert.equal(d.preview.date, "12/15/2026");
  assert.equal(d.preview.weekday, "Tuesday");
  assert.equal(d.preview.time, "11:00 AM");
  assert.equal(d.preview.type, "Re-Exam");
  assert.equal(d.preview.minutes, 45);
  assert.equal(d.preview.provider, "Dr. Wren");
  assert.equal(d.preview.status, "Scheduled");
  const old = data(await run(T(prepareBookingTool), caller, { patient: "p1", date: "next Tuesday", time: "11:00 AM", appointment_type: "Re-Exam" }));
  assert.deepEqual(d.preview, old.preview);
});
test("goat_book_appointment: default type repeats last visit; conflict is refused with nearby open times", async () => {
  resetWrites();
  const caller = await demoCaller();
  const d = data(await run(T(bookAppointmentTool), caller, { patient: "p1", date: "12/16/2026", time: "9:00 AM" }));
  assert.equal(d.preview.type, "Office Visit");
  assert.equal(d.preview.minutes, 15);
  const clash = data(await run(T(bookAppointmentTool), caller, { patient: "p1", date: "12/16/2026", time: "2:00 PM" }));
  assert.equal(clash.can_book, false);
  assert.match(clash.conflict, /taken/);
  assert.ok(Array.isArray(clash.open_times_nearby));
  assert.equal(clash.confirm_token, undefined);
  // One other appointment in the slot (slot not full): still bookable, but the preview warns.
  const overlap = data(await run(T(bookAppointmentTool), caller, { patient: "p1", date: "12/15/2026", time: "11:00 AM" }));
  assert.ok(overlap.confirm_token);
  assert.ok(overlap.warnings.some((w: string) => /already booked in that slot/.test(w)), JSON.stringify(overlap.warnings));
  const clear = data(await run(T(bookAppointmentTool), caller, { patient: "p1", date: "12/15/2026", time: "3:00 PM" }));
  assert.ok(!clear.warnings.some((w: string) => /already booked in that slot/.test(w)));
  assert.equal(writerLog.length, 0);
});
test("goat_book_appointment: confirm saves exactly the preview once (idempotent), same row the old confirm saves", async () => {
  resetWrites();
  const caller = await demoCaller();
  const d = data(await run(T(bookAppointmentTool), caller, { patient: "p1", date: "12/16/2026", time: "9:00 AM" }));
  const booked = data(await run(T(confirmBookAppointmentTool), caller, { confirm_token: d.confirm_token }));
  assert.equal(booked.booked, true);
  assert.ok(booked.appointment_id);
  assert.equal(booked.patient_url, "/patients/p1");
  const row = writerLog[0].row as AppointmentRow;
  assert.equal(row.patient_id, "p1");
  assert.equal(row.date, "2026-12-16");
  assert.equal(row.start_time, "09:00");
  assert.equal(row.status, "Scheduled");
  assert.equal(row.appointment_type, "Office Visit");
  const again = data(await run(T(confirmBookingTool), caller, { confirm_token: d.confirm_token }));
  assert.equal(again.already_booked, true);
  assert.equal(writerLog.length, 1);
});

(async () => {
  for (const [name, fn] of tests) {
    await fn();
    pass++;
    console.log("PASS", name);
  }
  console.log("\n" + pass + " passed");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
