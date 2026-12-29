import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  applyObjectiveMusculatureUpdates,
  contentFingerprint,
  extractObjectiveMusculature,
  htmlToPlainText,
} from "../../src/lib/encounter-copy-forward";
import { getDefaultMacroLibrary, type MacroLibraryConfig } from "../../src/lib/macro-templates";
import { STORAGE_KEY_TREATMENT_PLANS, type TreatmentPlan } from "../../src/lib/treatment-plans";
import { STORAGE_KEY_TREATMENT_PLAN_SETTINGS } from "../../src/lib/treatment-plan-settings";
import { mintConfirmToken } from "../../src/lib/mcp/confirm-token";
import type { McpAppointmentStatusWriter } from "../../src/lib/mcp/appointment-status-writer";
import type { EncounterFullRow, EncounterInsertRow, McpEncounterWriter } from "../../src/lib/mcp/encounter-writer";
import type { AppointmentRowLite, McpReader, PatientRowLite } from "../../src/lib/mcp/reader";
import { mcpInstructions, registeredTools, runTool } from "../../src/lib/mcp/server";
import type { McpCaller } from "../../src/lib/mcp/session";
import { resetRateLimits } from "../../src/lib/mcp/activity";
import { NO_REFERRAL_WRITER } from "../../src/lib/mcp/referral-writer";
import { NO_FILE_WRITER } from "../../src/lib/mcp/file-writer";
import { NO_WRITER } from "../../src/lib/mcp/writer";
import {
  assessEncounterCharges,
  closeAndCheckoutEncountersTool,
  confirmCloseAndCheckoutEncountersTool,
} from "../../src/lib/mcp/tools/bulk-close-checkout-tools";
import {
  confirmFinishTreatmentBlockTool,
  finishTreatmentBlockTool,
} from "../../src/lib/mcp/tools/finish-block-tools";
import { confirmUpdateReexamFindingsTool } from "../../src/lib/mcp/tools/report-fast-path-tools";
import { buildAccess } from "../../src/lib/mcp/access";
import type { ToolDef } from "../../src/lib/mcp/tools/shared";

const NOW = new Date("2026-12-20T22:00:00Z"); // 2:00 PM PST on 2026-12-20
const SECRET = "test-secret-finish-block-and-checkout-32chars!!";
const WORKSPACE = "demo-office-ws";
const FIXTURES = join(__dirname, "fixtures");
const REAL_OBJECTIVE_CHIPS = readFileSync(join(FIXTURES, "reexam-objective-macro-chips.html"), "utf8");

function makeMacroLibrary(): MacroLibraryConfig {
  const baseLib = getDefaultMacroLibrary();
  return {
    ...baseLib,
    saltDefaults: {
      ...baseLib.saltDefaults,
      npObjectiveTrim: {
        enabled: true,
        keep: { musculature: true, rom: true, ortho: false, neuro: false, exam: false, vitals: false },
        romOnlyIfNoMusculature: true,
        copyLeavesOutHistory: true,
      },
    },
    templates: [
      ...baseLib.templates,
      {
        id: "macro-plan-cervical",
        section: "plan",
        buttonName: "Cervical",
        body: "<p><strong>Cervical Plan:</strong> [[treatments]] performed.</p>",
        active: true,
        questions: [
          {
            id: "treatments",
            label: "Treatments Performed",
            options: ["Chiropractic Manipulation", "Hot/Cold Pack", "Electrical Stimulation"],
            multiSelect: true,
            linksCharges: true,
            optionCharges: {
              "Chiropractic Manipulation": { name: "CMT 1-2 Regions", procedureCode: "98940", unitPrice: 75 },
              "Electrical Stimulation": { name: "E-Stim Unattended", procedureCode: "97014", unitPrice: 35 },
            },
          },
        ],
      },
      {
        id: "macro-plan-zero",
        section: "plan",
        buttonName: "Zero Charge Plan",
        body: "<p><strong>Home Exercise:</strong> [[treatments]] reviewed.</p>",
        active: true,
        questions: [
          {
            id: "treatments",
            label: "Treatments Performed",
            options: ["Home Stretching"],
            multiSelect: true,
            linksCharges: false,
          },
        ],
      },
      {
        id: "macro-assess-progress",
        section: "assessment",
        buttonName: "Progress",
        body: "<p>[[progress]]</p>",
        active: true,
        questions: [
          { id: "progress", label: "Progress", options: ["Progress slow but steady."], multiSelect: false },
        ],
      },
    ],
  };
}

interface DemoHarness {
  patients: PatientRowLite[];
  appointments: AppointmentRowLite[];
  encounters: EncounterFullRow[];
  kv: Record<string, unknown>;
  caller: (overrides?: Partial<McpCaller>) => McpCaller;
}

function makeDemoHarness(): DemoHarness {
  const patients: PatientRowLite[] = [
    {
      id: "demo-pt-1",
      full_name: "Demo, Ofelia",
      dob: "05/14/1988",
      date_of_loss: "12/01/2026",
      phone: "555-0100",
      email: "demo@example.com",
      case_status: "Active",
      attorney: "Demo Law",
      location: "Demo Office",
      matrix: {},
    } as unknown as PatientRowLite,
  ];

  const appointments: AppointmentRowLite[] = [
    { id: "appt-ie", patient_id: "demo-pt-1", date: "2026-12-07", start_time: "09:00", appointment_type: "PI New Patient", status: "Check Out", provider: "Dr. Demo", location: "Demo Office" } as AppointmentRowLite,
    { id: "appt-v1", patient_id: "demo-pt-1", date: "2026-12-09", start_time: "10:00", appointment_type: "Office Visit", status: "Scheduled", provider: "Dr. Demo", location: "Demo Office" } as AppointmentRowLite,
    { id: "appt-v2", patient_id: "demo-pt-1", date: "2026-12-11", start_time: "10:00", appointment_type: "Office Visit", status: "Check In", provider: "Dr. Demo", location: "Demo Office" } as AppointmentRowLite,
    { id: "appt-cancel", patient_id: "demo-pt-1", date: "2026-12-14", start_time: "10:00", appointment_type: "Office Visit", status: "Canceled", provider: "Dr. Demo", location: "Demo Office" } as AppointmentRowLite,
    { id: "appt-noshow", patient_id: "demo-pt-1", date: "2026-12-16", start_time: "10:00", appointment_type: "Office Visit", status: "No Show", provider: "Dr. Demo", location: "Demo Office" } as AppointmentRowLite,
    { id: "appt-v3", patient_id: "demo-pt-1", date: "2026-12-18", start_time: "10:00", appointment_type: "Office Visit", status: "Scheduled", provider: "Dr. Demo", location: "Demo Office" } as AppointmentRowLite,
    { id: "appt-reexam", patient_id: "demo-pt-1", date: "2026-12-21", start_time: "11:00", appointment_type: "Re-Exam", status: "Scheduled", provider: "Dr. Demo", location: "Demo Office" } as AppointmentRowLite,
    { id: "appt-future", patient_id: "demo-pt-1", date: "2026-12-23", start_time: "10:00", appointment_type: "Office Visit", status: "Scheduled", provider: "Dr. Demo", location: "Demo Office" } as AppointmentRowLite,
  ];

  const encounters: EncounterFullRow[] = [
    {
      id: "enc-ie",
      workspace_id: WORKSPACE,
      patient_id: "demo-pt-1",
      patient_name: "Demo, Ofelia",
      provider: "Dr. Demo",
      appointment_type: "PI New Patient",
      encounter_date: "12/07/2026",
      start_time: "09:00",
      soap: {
        subjective: "<p>Patient reports neck pain rated 7/10.</p>",
        objective: REAL_OBJECTIVE_CHIPS,
        assessment: "<p>X-Ray Necessary for cervical spine evaluation.</p>",
        plan: "<p>Initial exam completed.</p>",
      },
      macro_runs: [],
      diagnoses: [{ id: "dx-1", code: "S13.4XXA", description: "Sprain of ligaments of cervical spine", source: "exam" }],
      charges: [{ id: "chg-ie", name: "New Patient Exam", procedureCode: "99203", unitPrice: 175, units: 1 }],
      signed: true,
      signed_at: "2026-12-07T18:00:00.000Z",
      created_at_record: "2026-12-07T17:00:00.000Z",
      updated_at_record: "2026-12-07T18:00:00.000Z",
      updated_at: "2026-12-07T18:00:00.000Z",
    },
    // Pre-existing unsigned shell encounter on 12/11/2026 with empty Plan & $0 charges
    {
      id: "enc-shell-v2",
      workspace_id: WORKSPACE,
      patient_id: "demo-pt-1",
      patient_name: "Demo, Ofelia",
      provider: "Dr. Demo",
      appointment_type: "Office Visit",
      encounter_date: "12/11/2026",
      start_time: "10:00",
      soap: { subjective: "", objective: "", assessment: "", plan: "" },
      macro_runs: [],
      diagnoses: [],
      charges: [],
      signed: false,
      signed_at: "",
      created_at_record: "2026-12-11T18:00:00.000Z",
      updated_at_record: "2026-12-11T18:00:00.000Z",
      updated_at: "2026-12-11T18:00:00.000Z",
    },
  ];

  const plan: TreatmentPlan = {
    id: "tp-demo-1",
    patientId: "demo-pt-1",
    active: true,
    startDate: "12/07/2026",
    endDate: "12/31/2026",
    days: {
      1: [{ macroId: "macro-plan-cervical", treatments: ["Chiropractic Manipulation", "Electrical Stimulation"] }],
      3: [{ macroId: "macro-plan-cervical", treatments: ["Chiropractic Manipulation", "Electrical Stimulation"] }],
      5: [{ macroId: "macro-plan-cervical", treatments: ["Chiropractic Manipulation", "Electrical Stimulation"] }],
    },
    createdAt: "2026-12-07T18:00:00.000Z",
    updatedAt: "2026-12-07T18:00:00.000Z",
  };

  const kv: Record<string, unknown> = {
    "casemate.macro-library.v1": makeMacroLibrary(),
    "casemate.billing-macros.v1": { treatments: [] },
    "casemate.price-schedules.v1": { schedules: [] },
    [STORAGE_KEY_TREATMENT_PLANS]: { "demo-pt-1": [plan] },
    [STORAGE_KEY_TREATMENT_PLAN_SETTINGS]: { planOverridesSalt: true },
  };

  let rev = 1;
  const reader: McpReader = {
    async memberRow() { return { ok: true, data: null }; },
    async profile() { return { ok: true, data: null }; },
    async patients() { return { ok: true, data: patients }; },
    async appointments(_ws, range) {
      const ids = range?.patientIds;
      const list = ids?.length ? appointments.filter((a) => ids.includes(a.patient_id)) : appointments;
      return { ok: true, data: list };
    },
    async encounters() { return { ok: true, data: [] }; },
    async encounterNotesForPatient() { return { ok: true, data: [] }; },
    async encounterNoteById() { return { ok: true, data: null }; },
    async kv(_ws, keys) {
      const out = new Map<string, unknown>();
      for (const k of keys) if (k in kv) out.set(k, kv[k]);
      return { ok: true, data: out };
    },
    async files() { return { ok: true, data: [] }; },
  };

  const encounterWriter: McpEncounterWriter = {
    async encountersForPatient(_ws, pid) {
      return { ok: true, data: encounters.filter((e) => e.patient_id === pid).map((e) => ({ ...e })) };
    },
    async encounterById(_ws, id) {
      const found = encounters.find((e) => e.id === id);
      return { ok: true, data: found ? { ...found } : null };
    },
    async insertEncounter(row: EncounterInsertRow) {
      if (encounters.some((e) => e.id === row.id)) return { ok: false, error: "duplicate", conflict: true };
      encounters.push({ ...row, updated_at: `2026-12-20T22:00:0${rev++}Z` });
      return { ok: true };
    },
    async updateEncounter(_ws, id, expectedUpdatedAt, patch) {
      const idx = encounters.findIndex((e) => e.id === id);
      if (idx < 0) return { ok: false, error: "not found" };
      const cur = encounters[idx];
      if (cur.signed || cur.updated_at !== expectedUpdatedAt) return { ok: false, error: "conflict", conflict: true };
      encounters[idx] = {
        ...cur,
        ...(patch.soap !== undefined ? { soap: patch.soap } : {}),
        ...(patch.macro_runs !== undefined ? { macro_runs: patch.macro_runs } : {}),
        ...(patch.charges !== undefined ? { charges: patch.charges } : {}),
        updated_at_record: patch.updated_at_record,
        updated_at: `2026-12-20T22:01:0${rev++}Z`,
      };
      return { ok: true };
    },
    async closeEncounter(_ws, id, expectedUpdatedAt, signedAtIso) {
      const idx = encounters.findIndex((e) => e.id === id);
      if (idx < 0) return { ok: false, error: "not found" };
      const cur = encounters[idx];
      if (cur.signed || cur.updated_at !== expectedUpdatedAt) return { ok: false, error: "conflict", conflict: true };
      encounters[idx] = {
        ...cur,
        signed: true,
        signed_at: signedAtIso,
        updated_at_record: signedAtIso,
        updated_at: `2026-12-20T22:02:0${rev++}Z`,
      };
      return { ok: true };
    },
  };

  const appointmentStatus: McpAppointmentStatusWriter = {
    async checkInScheduledAppointment(_ws, pid, apptId) {
      const a = appointments.find((x) => x.id === apptId && x.patient_id === pid);
      if (!a || a.status !== "Scheduled") return { ok: false, error: "no longer Scheduled", conflict: true };
      a.status = "Check In";
      return { ok: true };
    },
    async checkOutAppointment(_ws, pid, apptId) {
      const a = appointments.find((x) => x.id === apptId && x.patient_id === pid);
      if (!a || (a.status !== "Check In" && a.status !== "Checked In")) return { ok: false, error: "not Checked In", conflict: true };
      a.status = "Check Out";
      return { ok: true };
    },
  };

  const caller = (overrides?: Partial<McpCaller>): McpCaller => ({
    userId: "user-mike",
    email: "mike@example.com",
    workspaceId: WORKSPACE,
    officeName: "Demo Office",
    demo: true,
    demoOnly: false,
    officeWrites: true,
    writesEnabled: true,
    referralWrites: true,
    confirmSecret: SECRET,
    timezone: "America/Los_Angeles",
    locations: ["Demo Office"],
    closedStatuses: [],
    access: buildAccess({ roleTier: "owner" }),
    reader,
    audit: { async append() { return true; } },
    writer: NO_WRITER,
    referrals: NO_REFERRAL_WRITER,
    files: NO_FILE_WRITER,
    encounters: encounterWriter,
    appointmentStatus,
    ...overrides,
  });

  return { patients, appointments, encounters, kv, caller };
}

async function main() {
  let passed = 0;
  const runCase = async (name: string, fn: () => Promise<void> | void) => {
    resetRateLimits();
    await fn();
    passed += 1;
    console.log(`PASS ${name}`);
  };

  // 1. Registry & instructions
  await runCase("registry: 4 new tools offered only with referralWrites; instructions mention them", () => {
    const off = registeredTools({ writesEnabled: true, referralWrites: false }).map((t) => t.name);
    const on = registeredTools({ writesEnabled: true, referralWrites: true }).map((t) => t.name);
    for (const name of [
      "goat_close_and_checkout_encounters",
      "goat_confirm_close_and_checkout_encounters",
      "goat_finish_treatment_block",
      "goat_confirm_finish_treatment_block",
    ]) {
      assert.ok(!off.includes(name), `${name} should not be registered when referralWrites is off`);
      assert.ok(on.includes(name), `${name} should be registered when referralWrites is on`);
    }
    const inst = mcpInstructions(true, true);
    assert.ok(inst.includes("goat_close_and_checkout_encounters"));
    assert.ok(inst.includes("goat_finish_treatment_block"));
  });

  // 2. Bulk Close + Check Out: hard missing-charge guard (empty & $0 blocked; valid visit closed + checked out)
  await runCase("goat_close_and_checkout_encounters: hard missing-charge guard blocks empty & $0, closes & checks out valid visit", async () => {
    const h = makeDemoHarness();
    // Add one valid unsigned Checked In visit (12/18) and one $0-charge unsigned visit (12/09)
    h.appointments.find((a) => a.id === "appt-v3")!.status = "Check In";
    h.appointments.find((a) => a.id === "appt-v1")!.status = "Check In";
    h.encounters.push(
      {
        ...h.encounters[1],
        id: "enc-zero-v1",
        encounter_date: "12/09/2026",
        charges: [{ id: "chg-zero", name: "Free Check", procedureCode: "99024", unitPrice: 0, units: 1 }],
        signed: false,
      },
      {
        ...h.encounters[1],
        id: "enc-valid-v3",
        encounter_date: "12/18/2026",
        charges: [
          { id: "chg-1", name: "CMT 1-2 Regions", procedureCode: "98940", unitPrice: 75, units: 1 },
          { id: "chg-2", name: "E-Stim", procedureCode: "97014", unitPrice: 35, units: 1 },
        ],
        signed: false,
      },
    );

    const c = h.caller();
    const prev = await runTool(closeAndCheckoutEncountersTool as ToolDef, c, { patient_id: "demo-pt-1" }, NOW);
    assert.equal(prev.ok, true, prev.ok ? "" : prev.refusal);
    if (!prev.ok) return;
    const d = prev.data as Record<string, unknown>;
    assert.equal(d.saved, false);
    assert.equal(d.will_close_and_checkout_count, 1);
    assert.equal(d.total_charges_amount, 110);
    const blocked = d.blocked_missing_charges as Array<{ encounter_id: string }>;
    assert.equal(blocked.length, 2, "both empty-charge shell and $0-charge visit must be blocked");
    assert.ok(blocked.some((b) => b.encounter_id === "enc-shell-v2"));
    assert.ok(blocked.some((b) => b.encounter_id === "enc-zero-v1"));

    // Preview saved nothing
    assert.equal(h.encounters.find((e) => e.id === "enc-valid-v3")!.signed, false);
    assert.equal(h.appointments.find((a) => a.id === "appt-v3")!.status, "Check In");

    // Confirm closes & checks out ONLY the valid visit
    const conf = await runTool(
      confirmCloseAndCheckoutEncountersTool as ToolDef,
      c,
      { confirm_token: d.confirm_token as string },
      NOW,
    );
    assert.equal(conf.ok, true, conf.ok ? "" : conf.refusal);
    if (!conf.ok) return;
    const cd = conf.data as Record<string, unknown>;
    assert.equal(cd.closed_count, 1);
    assert.equal(cd.checked_out_count, 1);
    assert.equal(h.encounters.find((e) => e.id === "enc-valid-v3")!.signed, true);
    assert.equal(h.encounters.find((e) => e.id === "enc-valid-v3")!.signed_at, NOW.toISOString());
    assert.equal(h.appointments.find((a) => a.id === "appt-v3")!.status, "Check Out");
    // Blocked visits & Canceled / No Show untouched
    assert.equal(h.encounters.find((e) => e.id === "enc-shell-v2")!.signed, false);
    assert.equal(h.encounters.find((e) => e.id === "enc-zero-v1")!.signed, false);
    assert.equal(h.appointments.find((a) => a.id === "appt-cancel")!.status, "Canceled");
    assert.equal(h.appointments.find((a) => a.id === "appt-noshow")!.status, "No Show");
  });

  // 3. Bulk Close + Check Out: re-checks missing-charge guard at confirm time!
  await runCase("goat_confirm_close_and_checkout_encounters: re-checks missing-charge guard if charges stripped before confirm", async () => {
    const h = makeDemoHarness();
    h.appointments.find((a) => a.id === "appt-v3")!.status = "Check In";
    h.encounters.push({
      ...h.encounters[1],
      id: "enc-v3",
      encounter_date: "12/18/2026",
      charges: [{ id: "chg-1", name: "CMT", procedureCode: "98940", unitPrice: 75, units: 1 }],
      signed: false,
    });
    const c = h.caller();
    const prev = await runTool(closeAndCheckoutEncountersTool as ToolDef, c, { patient_id: "demo-pt-1", encounter_ids: ["enc-v3"] }, NOW);
    assert.equal(prev.ok, true, prev.ok ? "" : prev.refusal);
    if (!prev.ok) return;

    // Charges are removed before confirm!
    h.encounters.find((e) => e.id === "enc-v3")!.charges = [];

    const conf = await runTool(
      confirmCloseAndCheckoutEncountersTool as ToolDef,
      c,
      { confirm_token: (prev.data as Record<string, unknown>).confirm_token as string },
      NOW,
    );
    assert.equal(conf.ok, true, conf.ok ? "" : conf.refusal);
    if (!conf.ok) return;
    const cd = conf.data as Record<string, unknown>;
    assert.equal(cd.closed_count, 0);
    assert.equal(cd.checked_out_count, 0);
    assert.equal((cd.blocked_missing_charges as unknown[]).length, 1);
    assert.equal(h.encounters.find((e) => e.id === "enc-v3")!.signed, false);
    assert.equal(h.appointments.find((a) => a.id === "appt-v3")!.status, "Check In");
  });

  // 4. Demo Office End-to-End One-Shot Finish Block
  await runCase("goat_finish_treatment_block (Demo Office E2E): Scheduled->Check In, musculature-only Objective, Progress Assessment, Plan+Charges, Close+Check Out, Canceled/NoShow/Re-Exam/Future untouched", async () => {
    const h = makeDemoHarness();
    const c = h.caller();

    const prev = await runTool(finishTreatmentBlockTool as ToolDef, c, { patient_id: "demo-pt-1" }, NOW);
    assert.equal(prev.ok, true, prev.ok ? "" : prev.refusal);
    if (!prev.ok) return;
    const pd = prev.data as Record<string, unknown>;
    assert.equal(pd.saved, false);
    const token = pd.confirm_token as string;
    assert.ok(token.length < 4000, `Finish Block confirm_token should be compact (got ${token.length} chars)`);

    const step1 = pd.step1_check_in as { count: number; appointments: Array<{ appointment_id: string }> };
    assert.equal(step1.count, 2, "12/09 and 12/18 Scheduled visits should be checked in");
    assert.deepEqual(step1.appointments.map((a) => a.appointment_id), ["appt-v1", "appt-v3"]);

    const step2 = pd.step2_fill_visits as {
      count: number;
      create_count: number;
      update_count: number;
      total_charges_amount: number;
      visits: Array<{
        date_us: string;
        action: string;
        objective_trimmed_to_musculature: boolean;
        assessment_swapped_to_progress: boolean;
        charge_count: number;
        total_amount: number;
        will_close_and_checkout: boolean;
      }>;
    };
    assert.equal(step2.count, 3, "12/09 (create), 12/11 (update shell), 12/18 (create)");
    assert.equal(step2.create_count, 2);
    assert.equal(step2.update_count, 1);
    assert.equal(step2.total_charges_amount, 330, "3 visits x ($75 + $35) = $330");
    for (const v of step2.visits) {
      assert.equal(v.objective_trimmed_to_musculature, true, `${v.date_us} Objective should be trimmed to musculature`);
      assert.equal(v.assessment_swapped_to_progress, true, `${v.date_us} Assessment should swap X-Ray Necessary -> Progress`);
      assert.equal(v.charge_count, 2);
      assert.equal(v.total_amount, 110);
      assert.equal(v.will_close_and_checkout, true);
    }

    // Confirm executes all 3 steps in one call!
    const conf = await runTool(confirmFinishTreatmentBlockTool as ToolDef, c, { confirm_token: token }, NOW);
    assert.equal(conf.ok, true, conf.ok ? "" : conf.refusal);
    if (!conf.ok) return;
    const cd = conf.data as Record<string, unknown>;
    assert.equal(cd.checked_in_count, 2);
    assert.equal(cd.filled_count, 3);
    assert.equal(cd.closed_count, 3);
    assert.equal(cd.checked_out_count, 3);
    assert.equal(cd.total_charges_amount, 330);
    assert.equal((cd.blocked_missing_charges as unknown[]).length, 0);

    // Verify all 3 regular visits in DB:
    for (const dateUs of ["12/09/2026", "12/11/2026", "12/18/2026"]) {
      const enc = h.encounters.find((e) => e.encounter_date === dateUs);
      assert.ok(enc, `Encounter on ${dateUs} must exist`);
      assert.equal(enc.signed, true, `${dateUs} must be closed/signed`);
      assert.equal(enc.signed_at, NOW.toISOString());
      assert.equal(assessEncounterCharges(enc.charges).totalAmount, 110);
      const objPlain = htmlToPlainText(enc.soap.objective);
      assert.ok(/musculature/i.test(objPlain), `${dateUs} Objective must keep Musculature`);
      assert.ok(!/Neurological Assessment/i.test(objPlain), `${dateUs} Objective must strip Neurological Assessment`);
      assert.ok(!/Orthopedic Assessment/i.test(objPlain), `${dateUs} Objective must strip Orthopedic Assessment`);
      assert.ok(!/Cervical Range of Motion/i.test(objPlain), `${dateUs} Objective must strip Cervical ROM`);
      const assessPlain = htmlToPlainText(enc.soap.assessment);
      assert.ok(/Progress slow but steady/i.test(assessPlain), `${dateUs} Assessment must be Progress`);
      assert.ok(!/X-Ray Necessary/i.test(assessPlain), `${dateUs} Assessment must not keep X-Ray Necessary`);
    }

    // Verify appointment statuses:
    assert.equal(h.appointments.find((a) => a.id === "appt-v1")!.status, "Check Out");
    assert.equal(h.appointments.find((a) => a.id === "appt-v2")!.status, "Check Out");
    assert.equal(h.appointments.find((a) => a.id === "appt-v3")!.status, "Check Out");
    assert.equal(h.appointments.find((a) => a.id === "appt-cancel")!.status, "Canceled");
    assert.equal(h.appointments.find((a) => a.id === "appt-noshow")!.status, "No Show");
    assert.equal(h.appointments.find((a) => a.id === "appt-reexam")!.status, "Scheduled", "Re-Exam untouched");
    assert.equal(h.appointments.find((a) => a.id === "appt-future")!.status, "Scheduled", "Future visit untouched");
    assert.ok(!h.encounters.some((e) => e.encounter_date === "12/21/2026"), "No encounter created for Re-Exam");
  });

  // 5. Finish Block with $0 Treatment Plan: fills open, blocks Close + Check Out
  await runCase("goat_finish_treatment_block: $0 Treatment Plan fills visit as open and blocks Close + Check Out", async () => {
    const h = makeDemoHarness();
    const zeroPlan: TreatmentPlan = {
      id: "tp-zero",
      patientId: "demo-pt-1",
      active: true,
      startDate: "12/07/2026",
      endDate: "12/31/2026",
      days: {
        3: [{ macroId: "macro-plan-zero", treatments: ["Home Stretching"] }],
      },
      createdAt: "2026-12-07T18:00:00.000Z",
      updatedAt: "2026-12-07T18:00:00.000Z",
    };
    h.kv[STORAGE_KEY_TREATMENT_PLANS] = { "demo-pt-1": [zeroPlan] };

    const c = h.caller();
    const prev = await runTool(finishTreatmentBlockTool as ToolDef, c, { patient_id: "demo-pt-1", end_date: "2026-12-10" }, NOW);
    assert.equal(prev.ok, true, prev.ok ? "" : prev.refusal);
    if (!prev.ok) return;
    const pd = prev.data as Record<string, unknown>;
    const step3 = pd.step3_close_and_checkout as { will_close_and_checkout_count: number; blocked_missing_charges: unknown[] };
    assert.equal(step3.will_close_and_checkout_count, 0);
    assert.equal(step3.blocked_missing_charges.length, 1);

    const conf = await runTool(confirmFinishTreatmentBlockTool as ToolDef, c, { confirm_token: pd.confirm_token as string }, NOW);
    assert.equal(conf.ok, true, conf.ok ? "" : conf.refusal);
    if (!conf.ok) return;
    const cd = conf.data as Record<string, unknown>;
    assert.equal(cd.filled_count, 1);
    assert.equal(cd.closed_count, 0);
    assert.equal(cd.checked_out_count, 0);
    assert.equal((cd.blocked_missing_charges as unknown[]).length, 1);
    assert.equal(h.encounters.find((e) => e.encounter_date === "12/09/2026")!.signed, false);
    assert.equal(h.appointments.find((a) => a.id === "appt-v1")!.status, "Check In");
  });

  // 6. Musculature "Resolved." rule on REAL macro-chip HTML
  await runCase("applyObjectiveMusculatureUpdates: removing ALL cervical findings on macro-chip HTML writes Resolved. and keeps thoracic intact", () => {
    const before = extractObjectiveMusculature(REAL_OBJECTIVE_CHIPS);
    const cervicalFindings = before.filter((f) => f.region === "Cervical");
    assert.equal(cervicalFindings.length, 3, "Cervical should have tenderness, trigger points, and spasms");

    const res = applyObjectiveMusculatureUpdates(REAL_OBJECTIVE_CHIPS, {
      mark_off: [
        { region: "Cervical", match: "tenderness", reason: "resolved" },
        { region: "Cervical", match: "trigger points", reason: "resolved" },
        { region: "Cervical", match: "spasms", reason: "resolved" },
      ],
    });
    assert.equal(res.changedCount, 3, "mark_off must match macro-chip HTML (never changedCount: 0)");
    assert.deepEqual(res.diff.resolved_regions, ["Cervical"]);
    assert.ok(
      res.html.includes('<span style="font-weight: bolder;"><u>Musculature</u></span></blockquote><blockquote>Resolved.</blockquote>'),
      "Cervical Musculature block should now say Resolved.",
    );
    assert.ok(!/Palpation of the cervical musculature/i.test(res.html));
    // Thoracic must remain untouched!
    assert.ok(/Palpation of the thoracic musculature revealed tenderness/i.test(res.html));
  });

  // 7. Musculature partial removal on REAL macro-chip HTML keeps remaining findings & does NOT mark resolved
  await runCase("applyObjectiveMusculatureUpdates: removing ONLY tenderness keeps trigger points + spasms with clean lead-in (not Resolved)", () => {
    const res = applyObjectiveMusculatureUpdates(REAL_OBJECTIVE_CHIPS, {
      mark_off: [{ region: "Cervical", match: "tenderness" }],
    });
    assert.equal(res.changedCount, 1);
    assert.equal(res.diff.resolved_regions, undefined);
    const plain = htmlToPlainText(res.html);
    assert.ok(
      /Palpation of the cervical musculature revealed trigger points in the suboccipital/i.test(plain),
      "Should shorten trigger points into the lead-in just like NoteGoat UI macro-drop-blank",
    );
    assert.ok(/Spasms were felt in the suboccipital/i.test(plain));
    assert.ok(!/Resolved./i.test(plain));
  });

  // 8. Large (>64k char) confirm_token on goat_confirm_update_reexam_findings
  await runCase("goat_confirm_update_reexam_findings: accepts >64,000-char confirm_token (5-region Re-Exam fix)", async () => {
    const h = makeDemoHarness();
    const bigHtml = "<p>" + "Cervical musculature and range of motion findings. ".repeat(1500) + "</p>";
    assert.ok(bigHtml.length > 70_000);
    const enc = h.encounters[1];
    enc.soap.objective = "<p>Initial objective</p>";

    const token = mintConfirmToken(
      SECRET,
      {
        k: "reexam_findings",
        u: "user-mike",
        w: WORKSPACE,
        p: {
          patient_id: "demo-pt-1",
          patient_name: "Ofelia Demo",
          encounter_id: enc.id,
          visit_date: enc.encounter_date,
          expected_objective_hash: contentFingerprint(enc.soap.objective),
          next_objective_html: bigHtml,
          next_objective_hash: contentFingerprint(bigHtml),
          rom_changed: 1,
          musculature_changed: 0,
          orthopedic_changed: 0,
        },
      },
      NOW.getTime(),
    );
    assert.ok(token.length > 70_000, `Expected token > 70k chars, got ${token.length}`);

    const conf = await runTool(confirmUpdateReexamFindingsTool as ToolDef, h.caller(), { confirm_token: token }, NOW);
    assert.equal(conf.ok, true, conf.ok ? "" : `Expected ok, got refusal: ${conf.refusal}`);
    assert.equal(h.encounters.find((e) => e.id === enc.id)!.soap.objective, bigHtml);
  });

  // TREAT-06 Adjustment Hold: preview + confirm, create and update paths.
  const holds: Array<[string, Record<string, unknown>, string[]]> = [
    ["first N visits", { no_adjustments_first_n_visits: 2 }, ["12/09/2026", "12/11/2026"]],
    ["before a date", { no_adjustments_before_date: "2026-12-18" }, ["12/09/2026", "12/11/2026"]],
    ["until X-Ray review", { no_adjustments_until_xray_review: true, xray_review_date: "12/11/2026" }, ["12/09/2026"]],
  ];
  for (const [label, hold, heldDates] of holds) {
    await runCase(`TREAT-06 finish block, ${label}: held visits have no adjustment text or 98940, other therapy stays`, async () => {
      const h = makeDemoHarness();
      // 12/11 already carries an adjustment, to prove an existing unsigned visit is rebuilt.
      const shell = h.encounters.find((e) => e.id === "enc-shell-v2")!;
      shell.soap = { ...shell.soap, plan: "<p>Chiropractic Manipulation performed.</p>" };
      shell.charges = [{ id: "chg-old", name: "CMT 1-2 Regions", procedureCode: "98940", unitPrice: 75, units: 1 } as never];
      const c = h.caller();
      const prev = await runTool(finishTreatmentBlockTool as ToolDef, c, { patient_id: "demo-pt-1", ...hold }, NOW);
      assert.equal(prev.ok, true, prev.ok ? "" : prev.refusal);
      if (!prev.ok) return;
      const conf = await runTool(confirmFinishTreatmentBlockTool as ToolDef, c, { confirm_token: (prev.data as Record<string, unknown>).confirm_token as string }, NOW);
      assert.equal(conf.ok, true, conf.ok ? "" : conf.refusal);
      for (const date of ["12/09/2026", "12/11/2026", "12/18/2026"]) {
        const enc = h.encounters.find((e) => e.encounter_date === date)!;
        const codes = enc.charges.map((x) => x.procedureCode);
        const held = heldDates.includes(date);
        assert.equal(codes.includes("98940"), !held, `${date} ${JSON.stringify(codes)}`);
        assert.equal(/Chiropractic Manipulation/.test(enc.soap.plan), !held, `${date} ${enc.soap.plan}`);
        assert.ok(codes.includes("97014"), `${date} keeps E-Stim`);
        assert.match(enc.soap.plan, /Electrical Stimulation/);
      }
    });
  }

  await runCase("TREAT-09 finish block: restricted modalities on the same region and day are refused and nothing is written", async () => {
    const h = makeDemoHarness();
    const lib = h.kv["casemate.macro-library.v1"] as MacroLibraryConfig;
    const cervical = lib.templates.find((t) => t.id === "macro-plan-cervical")!;
    const q = cervical.questions[0];
    q.options = [...(q.options ?? []), "Shockwave", "EMS", "Ultrasound", "LLLT", "Infrared", "IST"];
    for (const name of ["Shoulder", "Lumbar"]) {
      const copy = structuredClone(cervical);
      copy.id = "macro-plan-" + name.toLowerCase();
      copy.buttonName = name;
      copy.body = "<p><strong>" + name + ":</strong> [[treatments]] performed.</p>";
      if (name === "Shoulder") copy.questions.unshift({ id: "left_right", label: "Left/Right", options: ["Left", "Right"], multiSelect: false });
      lib.templates.push(copy);
    }
    const plan = (h.kv[STORAGE_KEY_TREATMENT_PLANS] as Record<string, TreatmentPlan[]>)["demo-pt-1"][0];
    const c = h.caller();
    const good = await runTool(finishTreatmentBlockTool as ToolDef, c, { patient_id: "demo-pt-1" }, NOW);
    assert.equal(good.ok, true, good.ok ? "" : good.refusal);
    if (!good.ok) return;

    const before = JSON.stringify([h.encounters, h.appointments]);
    for (const [a, b] of [["Shockwave", "EMS"], ["Ultrasound", "EMS"], ["Ultrasound", "Shockwave"], ["LLLT", "Infrared"]]) {
      plan.days[3] = [{ macroId: "macro-plan-cervical", treatments: [a, b] }];
      const prev = await runTool(finishTreatmentBlockTool as ToolDef, c, { patient_id: "demo-pt-1" }, NOW);
      const conf = await runTool(confirmFinishTreatmentBlockTool as ToolDef, c, { confirm_token: (good.data as Record<string, unknown>).confirm_token as string }, NOW);
      for (const result of [prev, conf]) {
        assert.equal(result.ok, false, a + " + " + b);
        if (!result.ok) {
          assert.ok(result.refusal.includes(a + " on Cervical") && result.refusal.includes(b + " on Cervical"), result.refusal);
          assert.match(result.refusal, /\d{2}\/\d{2}\/\d{4}.*TREAT-09/);
        }
      }
      assert.equal(JSON.stringify([h.encounters, h.appointments]), before);
    }

    const allowedDays: Array<TreatmentPlan["days"][number]> = [
      [
        { macroId: "macro-plan-shoulder", treatments: ["Shockwave"], answers: { left_right: ["Right"] } },
        { macroId: "macro-plan-cervical", treatments: ["EMS"] },
        { macroId: "macro-plan-lumbar", treatments: ["Ultrasound"] },
      ],
      [{ macroId: "macro-plan-cervical", treatments: ["LLLT"] }, { macroId: "macro-plan-lumbar", treatments: ["Infrared"] }],
      [{ macroId: "macro-plan-cervical", treatments: ["LLLT", "EMS"] }],
      [{ macroId: "macro-plan-cervical", treatments: ["Shockwave", "IST"] }],
    ];
    for (const day of allowedDays) {
      plan.days[3] = day;
      const allowed = await runTool(finishTreatmentBlockTool as ToolDef, c, { patient_id: "demo-pt-1" }, NOW);
      assert.equal(allowed.ok, true, allowed.ok ? "" : allowed.refusal);
    }

    plan.days[3] = [{ macroId: "macro-plan-cervical", treatments: ["Chiropractic Manipulation", "Shockwave"] }];
    plan.days[5] = [{ macroId: "macro-plan-cervical", treatments: ["Chiropractic Manipulation", "EMS"] }];
    const split = await runTool(finishTreatmentBlockTool as ToolDef, c, { patient_id: "demo-pt-1" }, NOW);
    assert.equal(split.ok, true, split.ok ? "" : split.refusal);
  });

  console.log(`
${passed}/${passed} mcp-finish-block-and-checkout tests passed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
