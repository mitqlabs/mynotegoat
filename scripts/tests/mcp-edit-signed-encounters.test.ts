import assert from "node:assert/strict";
import { normalizeOfficeSettings } from "../../src/lib/office-settings";
import { buildAccess } from "../../src/lib/mcp/access";
import { NO_FILE_WRITER } from "../../src/lib/mcp/file-writer";
import { NO_REFERRAL_WRITER } from "../../src/lib/mcp/referral-writer";
import type { McpWriter } from "../../src/lib/mcp/writer";
import type { McpAppointmentStatusWriter } from "../../src/lib/mcp/appointment-status-writer";
import type { EncounterFullRow, McpEncounterWriter } from "../../src/lib/mcp/encounter-writer";
import type { AppointmentRowLite, McpReader, PatientRowLite } from "../../src/lib/mcp/reader";
import type { McpCaller } from "../../src/lib/mcp/session";
import { mcpInstructions, registeredTools, runTool } from "../../src/lib/mcp/server";
import {
  applyTextReplacementsToHtml,
  confirmEditSignedEncountersTool,
  editSignedEncountersTool,
} from "../../src/lib/mcp/tools/edit-signed-encounter-tools";

const SECRET = "test-secret-edit-signed-encounters-32-chars!!";
const WORKSPACE = "ws-glendale";
const NOW = new Date("2026-12-20T23:45:00.000Z");

let passed = 0;
async function runCase(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed += 1;
  console.log("PASS", name);
}

function makeFixture() {
  const patients: PatientRowLite[] = [
    {
      id: "pt-ofelia",
      full_name: "Garcia, Ofelia",
      case_status: "Active",
      location: "loc-1",
      room: "",
      duration_min: 15,
      attorney: "Smith Law",
      dob: "1985-04-12",
      phone: "818-555-0101",
      email: "ofelia@example.com",
      date_of_loss: "2026-09-10",
      intake_status: "active",
      intake_complete: true,
      matrix: {},
    } as unknown as PatientRowLite,
  ];

  const appointments: AppointmentRowLite[] = [
    {
      id: "appt-1007",
      patient_id: "pt-ofelia",
      patient_name: "Garcia, Ofelia",
      provider: "Dr. Mike",
      appointment_type: "Office Visit",
      date: "2026-10-07",
      start_time: "10:00",
      status: "Check Out",
      location: "loc-1",
      room: "",
      duration_min: 15,
    },
    {
      id: "appt-1015",
      patient_id: "pt-ofelia",
      patient_name: "Garcia, Ofelia",
      provider: "Dr. Mike",
      appointment_type: "Office Visit",
      date: "2026-10-15",
      start_time: "10:00",
      status: "Check Out",
      location: "loc-1",
      room: "",
      duration_min: 15,
    },
    {
      id: "appt-1021",
      patient_id: "pt-ofelia",
      patient_name: "Garcia, Ofelia",
      provider: "Dr. Mike",
      appointment_type: "Office Visit",
      date: "2026-10-21",
      start_time: "10:00",
      status: "Check In", // Stuck on Check In — should be restored to Check Out when resign + preserve_checkout!
      location: "loc-1",
      room: "",
      duration_min: 15,
    },
  ];

  const baseCharges = [
    { id: "chg-1", code: "98941", description: "CMT 3-4 Regions", amount: 95, units: 1 },
    { id: "chg-2", code: "97014", description: "Electrical Stimulation", amount: 45, units: 1 },
  ];
  const baseDiagnoses = [
    { id: "dx-1", code: "M25.512", description: "Pain in left shoulder" },
  ];
  const baseMacroRuns = [
    { id: "mr-1", section: "plan" as const, macroId: "macro-shoulders", macroName: "Shoulders", timestamp: "2026-10-07T18:00:00.000Z" },
  ];

  const encounters: EncounterFullRow[] = [
    {
      id: "enc-1007",
      workspace_id: WORKSPACE,
      patient_id: "pt-ofelia",
      patient_name: "Garcia, Ofelia",
      provider: "Dr. Mike",
      appointment_type: "Office Visit",
      encounter_date: "10/07/2026",
      start_time: "10:00",
      soap: {
        subjective: "<p>Patient reports left shoulder stiffness.</p>",
        objective: "<p><strong>Musculature:</strong> Left supraspinatus tenderness.</p>",
        assessment: "<p>Patient is progressing well.</p>",
        plan: '<p><span data-macro-run-id="mr-1"><strong>Shoulders:</strong> Chiropractic Manipulation, Hot/Cold Pack, Electrical Stimulation performed.</span></p>',
      },
      macro_runs: structuredClone(baseMacroRuns) as unknown as EncounterFullRow["macro_runs"],
      diagnoses: structuredClone(baseDiagnoses) as unknown as EncounterFullRow["diagnoses"],
      charges: structuredClone(baseCharges) as unknown as EncounterFullRow["charges"],
      signed: true,
      signed_at: "2026-10-07T18:30:00.000Z",
      created_at_record: "2026-10-07T18:00:00.000Z",
      updated_at_record: "2026-10-07T18:30:00.000Z",
      updated_at: "2026-10-07T18:30:00.000Z",
    },
    {
      id: "enc-1015",
      workspace_id: WORKSPACE,
      patient_id: "pt-ofelia",
      patient_name: "Garcia, Ofelia",
      provider: "Dr. Mike",
      appointment_type: "Office Visit",
      encounter_date: "10/15/2026",
      start_time: "10:00",
      soap: {
        subjective: "<p>Patient reports improving shoulder pain.</p>",
        objective: "<p><strong>Musculature:</strong> Mild tenderness.</p>",
        assessment: "<p>Continued improvement.</p>",
        plan: "<p><strong>Shoulders:</strong> Chiropractic Manipulation, Electrical Stimulation performed.</p>",
      },
      macro_runs: structuredClone(baseMacroRuns) as unknown as EncounterFullRow["macro_runs"],
      diagnoses: structuredClone(baseDiagnoses) as unknown as EncounterFullRow["diagnoses"],
      charges: structuredClone(baseCharges) as unknown as EncounterFullRow["charges"],
      signed: true,
      signed_at: "2026-10-15T18:30:00.000Z",
      created_at_record: "2026-10-15T18:00:00.000Z",
      updated_at_record: "2026-10-15T18:30:00.000Z",
      updated_at: "2026-10-15T18:30:00.000Z",
    },
    {
      id: "enc-1021",
      workspace_id: WORKSPACE,
      patient_id: "pt-ofelia",
      patient_name: "Garcia, Ofelia",
      provider: "Dr. Mike",
      appointment_type: "Office Visit",
      encounter_date: "10/21/2026",
      start_time: "10:00",
      soap: {
        subjective: "<p>Left shoulder feels better today.</p>",
        objective: "<p><strong>Musculature:</strong> Minimal spasm.</p>",
        assessment: "<p>Responding well to care.</p>",
        plan: "<p><strong>Shoulders</strong>:&nbsp;Hot/Cold Pack, Electrical Stimulation performed.</p>",
      },
      macro_runs: structuredClone(baseMacroRuns) as unknown as EncounterFullRow["macro_runs"],
      diagnoses: structuredClone(baseDiagnoses) as unknown as EncounterFullRow["diagnoses"],
      charges: structuredClone(baseCharges) as unknown as EncounterFullRow["charges"],
      signed: true,
      signed_at: "2026-10-21T18:30:00.000Z",
      created_at_record: "2026-10-21T18:00:00.000Z",
      updated_at_record: "2026-10-21T18:30:00.000Z",
      updated_at: "2026-10-21T18:30:00.000Z",
    },
  ];

  let rev = 1;
  const reader: McpReader = {
    async memberRow() { return { ok: true, data: null }; },
    async profile() { return { ok: true, data: null }; },
    async patients() { return { ok: true, data: patients }; },
    async appointments(_ws, range) {
      const ids = range?.patientIds;
      const list = ids?.length ? appointments.filter((a) => ids.includes(a.patient_id)) : appointments;
      return { ok: true, data: list.map((a) => ({ ...a })) };
    },
    async encounters() { return { ok: true, data: [] }; },
    async encounterNotesForPatient() { return { ok: true, data: [] }; },
    async encounterNoteById() { return { ok: true, data: null }; },
    async kv() { return { ok: true, data: new Map() }; },
    async files() { return { ok: true, data: [] }; },
  };

  const encounterWriter: McpEncounterWriter = {
    async encountersForPatient(_ws, pid) {
      return { ok: true, data: encounters.filter((e) => e.patient_id === pid).map((e) => structuredClone(e)) };
    },
    async encounterById(_ws, id) {
      const found = encounters.find((e) => e.id === id);
      return { ok: true, data: found ? structuredClone(found) : null };
    },
    async insertEncounter() { return { ok: false, error: "unused" }; },
    async updateEncounter() { return { ok: false, error: "unused" }; },
    async updateEncounterAllowSigned(_ws, id, expectedUpdatedAt, patch) {
      const idx = encounters.findIndex((e) => e.id === id);
      if (idx < 0) return { ok: false, error: "not found" };
      const cur = encounters[idx];
      if (cur.updated_at !== expectedUpdatedAt) return { ok: false, error: "conflict", conflict: true };
      encounters[idx] = {
        ...cur,
        soap: structuredClone(patch.soap),
        signed: patch.signed,
        signed_at: patch.signed_at,
        updated_at_record: patch.updated_at_record,
        updated_at: `2026-12-20T23:50:0${rev++}Z`,
      };
      return { ok: true };
    },
  };

  const appointmentStatus: McpAppointmentStatusWriter = {
    async checkInScheduledAppointment() { return { ok: false, error: "unused" }; },
    async checkOutAppointment(_ws, pid, apptId) {
      const a = appointments.find((x) => x.id === apptId && x.patient_id === pid);
      if (!a || (a.status !== "Check In" && a.status !== "Checked In")) {
        return { ok: false, error: "not Checked In", conflict: true };
      }
      a.status = "Check Out";
      return { ok: true };
    },
  };

  const office = normalizeOfficeSettings({ officeName: "Glendale" });
  const caller = (overrides?: Partial<McpCaller>): McpCaller => ({
    userId: "user-mike",
    email: "mike@example.com",
    label: "Dr. Mike",
    ownerId: "user-mike",
    workspaceId: WORKSPACE,
    demo: false,
    demoOnly: false,
    office,
    timezone: "America/Los_Angeles",
    mainLocationId: "loc-1",
    closedStatuses: [],
    access: buildAccess({ member: null, moduleVisibility: null, adminAccessRow: null, roleSettingsRow: null, patientPagePrefsRow: null }),
    reader,
    audit: { async append() { return true; } },
    writer: { async insertPatient() { return { ok: false, error: "off" }; }, async insertAppointment() { return { ok: false, error: "off" }; } } as unknown as McpWriter,
    confirmSecret: SECRET,
    referralWrites: true,
    officeWrites: true,
    referrals: NO_REFERRAL_WRITER,
    files: NO_FILE_WRITER,
    encounters: encounterWriter,
    appointmentStatus,
    clientId: "test-client",
    ...overrides,
  });

  return { encounters, appointments, caller };
}

async function main() {
  await runCase("Tool registration & instructions", () => {
    const off = registeredTools({ writesEnabled: true, referralWrites: false }).map((t) => t.name);
    const on = registeredTools({ writesEnabled: true, referralWrites: true }).map((t) => t.name);
    assert.ok(!off.includes("goat_edit_signed_encounters"));
    assert.ok(!off.includes("goat_confirm_edit_signed_encounters"));
    assert.ok(on.includes("goat_edit_signed_encounters"));
    assert.ok(on.includes("goat_confirm_edit_signed_encounters"));
    const inst = mcpInstructions(true, true);
    assert.ok(inst.includes("goat_edit_signed_encounters"));
    assert.ok(inst.includes("goat_confirm_edit_signed_encounters"));
  });

  await runCase("applyTextReplacementsToHtml: preserves <p>, <strong>, macro chips, attributes, and handles cross-tag & nbsp", () => {
    const html = '<p><span data-macro-run-id="Shoulders:"><strong>Shoulders:</strong>&nbsp;Chiropractic Manipulation performed.</span></p><p><strong>Shoulders</strong>: Hot/Cold Pack.</p>';
    const res = applyTextReplacementsToHtml(html, [{ find: "Shoulders:", replace: "Left Shoulder:" }]);
    assert.equal(res.changed, true);
    assert.equal(res.totalMatches, 2);
    // Attribute data-macro-run-id must NOT be corrupted!
    assert.ok(res.html.includes('data-macro-run-id="Shoulders:"'));
    // Both visible text matches replaced cleanly while preserving tags!
    assert.ok(res.html.includes("<strong>Left Shoulder:</strong>"));
    assert.ok(res.html.includes("<strong>Left Shoulder:</strong> Hot/Cold Pack."));
    assert.ok(!res.html.includes(">Shoulders:<"));
  });

  await runCase("Multi-encounter find & replace (Ofelia Garcia 3 signed October visits): preserves HTML, charges, diagnoses, macro_runs, re-signs & ensures Check Out", async () => {
    const fx = makeFixture();
    const preview = await runTool(
      editSignedEncountersTool,
      fx.caller(),
      {
        patient_id: "pt-ofelia",
        encounter_ids: ["enc-1007", "enc-1015", "enc-1021"],
        replacements: [{ section: "plan", find: "Shoulders:", replace: "Left Shoulder:" }],
      },
      NOW,
    );
    assert.equal(preview.ok, true);
    if (!preview.ok) return;
    const pData = preview.data as Record<string, unknown>;
    assert.equal(pData.preview, true);
    assert.equal(pData.saved, false);
    assert.equal(pData.will_edit_count, 3);
    assert.equal(typeof pData.confirm_token, "string");

    // Verify preview did NOT mutate DB
    assert.ok(fx.encounters[0].soap.plan.includes("Shoulders:"));
    assert.equal(fx.appointments[2].status, "Check In");

    // Confirm
    const confirm = await runTool(
      confirmEditSignedEncountersTool,
      fx.caller(),
      { confirm_token: pData.confirm_token },
      NOW,
    );
    assert.equal(confirm.ok, true);
    if (!confirm.ok) return;
    const cData = confirm.data as Record<string, unknown>;
    assert.equal(cData.saved, true);
    assert.equal(cData.updated_count, 3);
    assert.equal(cData.failed_count, 0);

    for (const enc of fx.encounters) {
      assert.ok(enc.soap.plan.includes("<strong>Left Shoulder:</strong>"), `expected Left Shoulder in ${enc.id}: ${enc.soap.plan}`);
      assert.ok(!enc.soap.plan.includes("Shoulders:"));
      assert.equal(enc.signed, true);
      assert.equal(enc.signed_at, NOW.toISOString());
      // Charges, diagnoses, macro_runs untouched!
      assert.equal(enc.charges.length, 2);
      assert.equal(enc.diagnoses.length, 1);
      assert.equal(enc.macro_runs.length, 1);
    }
    // Macro chip preserved on enc-1007
    assert.ok(fx.encounters[0].soap.plan.includes('data-macro-run-id="mr-1"'));
    // Untouched SOAP sections preserved
    assert.equal(fx.encounters[0].soap.subjective, "<p>Patient reports left shoulder stiffness.</p>");
    // All 3 appointments are Check Out (10/07 & 10/15 stayed Check Out, 10/21 restored from Check In -> Check Out)
    assert.equal(fx.appointments[0].status, "Check Out");
    assert.equal(fx.appointments[1].status, "Check Out");
    assert.equal(fx.appointments[2].status, "Check Out");
  });

  await runCase("No-match guard: does not silently claim a change or issue confirm_token if find was not found", async () => {
    const fx = makeFixture();
    const preview = await runTool(
      editSignedEncountersTool,
      fx.caller(),
      {
        patient_id: "pt-ofelia",
        encounter_ids: ["enc-1007", "enc-1015"],
        replacements: [{ section: "plan", find: "Right Knee:", replace: "Left Knee:" }],
      },
      NOW,
    );
    assert.equal(preview.ok, true);
    if (!preview.ok) return;
    const pData = preview.data as Record<string, unknown>;
    assert.equal(pData.no_change, true);
    assert.equal(pData.saved, false);
    assert.equal(pData.confirm_token, undefined);
    const noMatch = pData.no_match_encounters as Array<{ encounter_id: string; unmatched_replacements: unknown[] }>;
    assert.equal(noMatch.length, 2);
    assert.equal(noMatch[0].unmatched_replacements.length, 1);
  });

  await runCase("Full section override + resign: false leaves encounter reopened/unsigned without checking out appointment", async () => {
    const fx = makeFixture();
    const preview = await runTool(
      editSignedEncountersTool,
      fx.caller(),
      {
        patient_id: "pt-ofelia",
        encounter_ids: ["enc-1021"],
        section_overrides: { assessment: "<p><strong>Assessment:</strong> Reopened for addendum.</p>" },
        resign: false,
      },
      NOW,
    );
    assert.equal(preview.ok, true);
    if (!preview.ok) return;
    const pData = preview.data as Record<string, unknown>;
    assert.equal(pData.will_edit_count, 1);

    const confirm = await runTool(
      confirmEditSignedEncountersTool,
      fx.caller(),
      { confirm_token: pData.confirm_token },
      NOW,
    );
    assert.equal(confirm.ok, true);
    if (!confirm.ok) return;
    const enc = fx.encounters.find((e) => e.id === "enc-1021")!;
    assert.equal(enc.soap.assessment, "<p><strong>Assessment:</strong> Reopened for addendum.</p>");
    assert.equal(enc.signed, false);
    assert.equal(enc.signed_at, "");
    // Other sections & charges/diagnoses untouched
    assert.ok(enc.soap.plan.includes("Shoulders"));
    assert.equal(enc.charges.length, 2);
    assert.equal(enc.diagnoses.length, 1);
    // Appointment was NOT checked out since resign is false
    assert.equal(fx.appointments[2].status, "Check In");
  });

  await runCase("Preview -> confirm token guards: tamper, wrong user, and CAS conflict protection", async () => {
    const fx = makeFixture();
    const preview = await runTool(
      editSignedEncountersTool,
      fx.caller(),
      {
        patient_id: "pt-ofelia",
        encounter_ids: ["enc-1007"],
        replacements: [{ section: "plan", find: "Shoulders:", replace: "Left Shoulder:" }],
      },
      NOW,
    );
    assert.equal(preview.ok, true);
    if (!preview.ok) return;
    const token = (preview.data as { confirm_token: string }).confirm_token;

    // 1. Tampered token refused
    const tampered = await runTool(
      confirmEditSignedEncountersTool,
      fx.caller(),
      { confirm_token: token.slice(0, -3) + "xxx" },
      NOW,
    );
    assert.equal(tampered.ok, false);

    // 2. Wrong user refused
    const wrongUser = await runTool(
      confirmEditSignedEncountersTool,
      fx.caller({ userId: "user-other" }),
      { confirm_token: token },
      NOW,
    );
    assert.equal(wrongUser.ok, false);

    // 3. Concurrent edit (updated_at changed) blocked by CAS
    fx.encounters[0].updated_at = "2026-12-20T23:44:59.000Z";
    const conflict = await runTool(
      confirmEditSignedEncountersTool,
      fx.caller(),
      { confirm_token: token },
      NOW,
    );
    assert.equal(conflict.ok, true);
    if (conflict.ok) {
      const cData = conflict.data as { updated_count: number; failed_count: number; saved: boolean };
      assert.equal(cData.saved, false);
      assert.equal(cData.updated_count, 0);
      assert.equal(cData.failed_count, 1);
    }
    // Original plan remains untouched!
    assert.ok(fx.encounters[0].soap.plan.includes("Shoulders:"));
  });

  console.log(`\n${passed}/${passed} mcp-edit-signed-encounters tests passed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
