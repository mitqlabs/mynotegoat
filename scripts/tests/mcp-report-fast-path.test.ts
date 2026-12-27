/**
 * G.O.A.T.+ Report-Writing Fast-Path MCP Tools (GOA-138).
 *
 * Tests every tool, gate, copy-forward rule, side-by-side ROM & Musculature
 * diff, "MRIs reviewed" macro expansion, effective-date MRI evaluation charge,
 * duplicate protection, signed-encounter guard, CAS retry, idempotency, and
 * confirm-token security. Fictional fixtures only (zero real patient data,
 * zero network, zero database).
 *
 * Run: npx tsx scripts/tests/mcp-report-fast-path.test.ts
 */
import assert from "node:assert/strict";
import { buildAccess } from "../../src/lib/mcp/access";
import { CONFIRM_TTL_MS } from "../../src/lib/mcp/confirm-token";
import type { EncounterFullRow, EncounterInsertRow, McpEncounterWriter } from "../../src/lib/mcp/encounter-writer";
import { NO_FILE_WRITER } from "../../src/lib/mcp/file-writer";
import type { AppointmentRowLite, McpReader, PatientRowLite } from "../../src/lib/mcp/reader";
import { NO_REFERRAL_WRITER } from "../../src/lib/mcp/referral-writer";
import { mcpInstructions, registeredTools, runTool } from "../../src/lib/mcp/server";
import type { McpCaller } from "../../src/lib/mcp/session";
import type { ToolDef, ToolResult } from "../../src/lib/mcp/tools/shared";
import {
  applyMriReviewedTool,
  confirmApplyMriReviewedTool,
  applySpecialistSentMacroTool,
  confirmApplySpecialistSentMacroTool,
  confirmCopyForwardReexamTool,
  confirmUpdateReexamFindingsTool,
  copyForwardReexamTool,
  REPORT_FAST_PATH_READ_TOOLS,
  REPORT_FAST_PATH_WRITE_TOOLS,
  reportSessionPlanTool,
  updateReexamFindingsTool,
} from "../../src/lib/mcp/tools/report-fast-path-tools";
import { suggestRomProgression } from "../../src/lib/encounter-copy-forward";
import { resetRateLimits } from "../../src/lib/mcp/activity";

const NOW = new Date("2026-12-18T18:00:00Z"); // 10:00 AM America/Los_Angeles
const SECRET = "test-confirm-secret-for-report-fast-path-only";
const WORKSPACE = "owner-1:main-office";

const INITIAL_OBJECTIVE_HTML = [
  "<p><strong>History:</strong> Patient was involved in an MVC on 10/01/2026.</p>",
  "<p><strong>Cervical Spine</strong></p>",
  "<p><strong>Range of Motion:</strong> Flexion: 30/50°, Extension: 35/60° with pain, Right Rotation: 55/80°.</p>",
  "<p><strong>Musculature:</strong> Palpation of the cervical musculature revealed tenderness of the bilateral upper trapezius muscles. Spasms were felt in the right levator scapulae muscles.</p>",
  "<p><strong>Lumbar Spine</strong></p>",
  "<p><strong>Range of Motion:</strong> Flexion: 40/60° with pain, Extension: 15/25° with pain.</p>",
  "<p><strong>Musculature:</strong> Palpation of the lumbar musculature revealed tenderness of the bilateral lumbar paraspinal muscles. Trigger points were identified in the left quadratus lumborum muscles.</p>",
].join("\n");

const INITIAL_PLAN_HTML = "<p>CMT 3-4 regions, EMS, therapeutic exercises 3x/week for 4 weeks.</p>";

function makePatient(): PatientRowLite {
  return {
    id: "pt-john",
    full_name: "Smith, John",
    dob: "04/15/1988",
    sex: "Male",
    phone: "(555) 010-1234",
    email: "john.smith@example.test",
    address: "100 Main St",
    attorney: "Harbor Law",
    case_status: "Active",
    date_of_loss: "10/01/2026",
    matrix: { initialExam: "10/05/2026", reExam1: "11/05/2026" },
    alerts: null,
    is_cash_patient: false,
    location_id: "loc-1",
    related_cases: null,
    specialist_referrals: [
      {
        id: "spec-1",
        specialist: "Dr. Oak",
        specialty: "Pain Management",
        sentDate: "11/05/2026",
        regions: ["Lumbar Spine"],
      },
    ],
    mri_referrals: [
      {
        id: "mri-1",
        center: "Maple Imaging",
        regions: ["Cervical Spine", "Lumbar Spine"],
        sentDate: "10/10/2026",
        scheduledDate: "10/20/2026",
        doneDate: "10/20/2026",
        reportReceivedDate: "10/24/2026",
      },
    ],
  };
}

function makeInitialEnc(): EncounterFullRow {
  return {
    id: "enc-ie-1",
    workspace_id: WORKSPACE,
    patient_id: "pt-john",
    patient_name: "Smith, John",
    provider: "Dr. Demo",
    appointment_type: "PI New Patient",
    encounter_date: "10/05/2026",
    start_time: "09:00",
    soap: {
      subjective: "<p>Patient reports neck and low back pain 7/10.</p>",
      objective: INITIAL_OBJECTIVE_HTML,
      assessment: "<p>Cervical and lumbar sprain/strain.</p>",
      plan: INITIAL_PLAN_HTML,
    },
    macro_runs: [
      {
        id: "run-orig-1",
        section: "subjective",
        macroId: "m-subj-1",
        macroName: "Pain Scale",
        body: "Pain [[q1]]/10",
        answers: { q1: "7" },
        generatedText: '<span data-macro-run-id="run-orig-1">7</span>',
        createdAt: "2026-10-05T16:00:00Z",
        updatedAt: "2026-10-05T16:00:00Z",
      },
    ],
    diagnoses: [{ id: "dx-1", code: "S13.4XXA", description: "Cervical sprain", source: "manual" }],
    charges: [],
    signed: true,
    signed_at: "2026-10-05T17:00:00Z",
    created_at_record: "2026-10-05T16:00:00Z",
    updated_at_record: "2026-10-05T17:00:00Z",
    updated_at: "2026-10-05T17:00:00Z",
  };
}

function makeReExamDraftEnc(): EncounterFullRow {
  return {
    id: "enc-re-1",
    workspace_id: WORKSPACE,
    patient_id: "pt-john",
    patient_name: "Smith, John",
    provider: "Dr. Demo",
    appointment_type: "Personal Injury Re-Exam",
    encounter_date: "11/05/2026",
    start_time: "10:00",
    soap: {
      subjective: "",
      objective: "",
      assessment: "",
      plan: "<p>Active Treatment Plan: CMT + EMS + Traction</p>",
    },
    macro_runs: [],
    diagnoses: [],
    charges: [],
    signed: false,
    signed_at: "",
    created_at_record: "2026-11-05T17:00:00Z",
    updated_at_record: "2026-11-05T17:00:00Z",
    updated_at: "v1",
  };
}

function makeAppointments(): AppointmentRowLite[] {
  return [
    {
      id: "appt-ie",
      patient_id: "pt-john",
      patient_name: "Smith, John",
      provider: "Dr. Demo",
      location: "Main",
      appointment_type: "PI New Patient",
      room: "1",
      date: "2026-10-05",
      start_time: "09:00",
      duration_min: 60,
      status: "Check Out",
    },
    {
      id: "appt-re1",
      patient_id: "pt-john",
      patient_name: "Smith, John",
      provider: "Dr. Demo",
      location: "Main",
      appointment_type: "Personal Injury Re-Exam",
      room: "1",
      date: "2026-11-05",
      start_time: "10:00",
      duration_min: 45,
      status: "Check In",
    },
    {
      id: "appt-re2",
      patient_id: "pt-john",
      patient_name: "Smith, John",
      provider: "Dr. Demo",
      location: "Main",
      appointment_type: "Personal Injury Re-Exam",
      room: "1",
      date: "2026-12-03",
      start_time: "10:30",
      duration_min: 45,
      status: "Check In",
    },
  ];
}

interface Store {
  patients: PatientRowLite[];
  encounters: EncounterFullRow[];
  appointments: AppointmentRowLite[];
  kv: Map<string, unknown>;
  conflictOnceOnUpdate: boolean;
  updateCalls: number;
  insertCalls: number;
}

function makeStore(opts?: {
  includeCustomMriMacro?: boolean;
  includeCustomSpecialistMacro?: boolean;
  includePlanCoverage?: boolean;
  npTrimEnabled?: boolean;
}): Store {
  const kv = new Map<string, unknown>();

  const templates: unknown[] = [];
  if (opts?.includeCustomMriMacro !== false) {
    templates.push({
      id: "macro-mris-reviewed",
      section: "objective",
      buttonName: "MRIs Reviewed",
      setName: "PI Macros",
      body: "<p>MRIs of the [[regions]] taken on [[mri_date]] were reviewed with {{FULL_NAME}}.</p>",
      questions: [
        { id: "regions", label: "MRI Regions", options: ["Cervical Spine", "Thoracic Spine", "Lumbar Spine"], multiSelect: true },
        { id: "mri_date", label: "MRI Date", options: [], dateInput: true, dateFillFrom: "mriDone" },
      ],
      active: true,
    });
  }

  if (opts?.includeCustomSpecialistMacro !== false) {
    templates.push({
      id: "macro-referral-specialist",
      section: "plan",
      buttonName: "Referral to Specialist",
      setName: "PI Macros",
      body: "<p>Patient was referred to {{SPECIALIST_REFERRED}} on [[sent_date]] for [[regions]].</p>",
      questions: [
        { id: "sent_date", label: "Sent Date", options: [], dateInput: true, dateFillFrom: "pmSent" },
        { id: "regions", label: "Regions", options: ["Cervical Spine", "Lumbar Spine"], multiSelect: true },
      ],
      active: true,
    });
  }

  kv.set("casemate.macro-library.v1", {
    templates,
    saltDefaults: {
      dropBlankFindings: true,
      npObjectiveTrim: {
        enabled: opts?.npTrimEnabled ?? true,
        keep: { musculature: true, rom: true, ortho: false, neuro: false, exam: false, vitals: false },
        romOnlyIfNoMusculature: true,
        copyLeavesOutHistory: true,
      },
    },
  });

  kv.set("casemate.billing-macros.v1", {
    treatments: [
      { id: "tx-mri-eval", name: "MRI Evaluation & Review", procedureCode: "76140", modifier: "", unitPrice: 125, defaultUnits: 1, active: true },
      { id: "tx-cmt34", name: "CMT 3-4", procedureCode: "98941", modifier: "", unitPrice: 95, defaultUnits: 1, active: true },
    ],
    diagnosisFolders: [],
    diagnoses: [],
    bundles: [],
    packages: [],
  });

  kv.set("casemate.price-schedules.v1", {
    basePrices: { "tx-mri-eval": 125 },
    schedules: [
      {
        id: "sched-2026-11",
        effectiveFrom: "11/01/2026",
        prices: { "tx-mri-eval": 175 },
        packagePrices: {},
        createdAt: "2026-11-01T00:00:00Z",
        updatedAt: "2026-11-01T00:00:00Z",
      },
    ],
  });

  if (opts?.includePlanCoverage !== false) {
    // 11/05/2026 is a Thursday (weekday 4)
    kv.set("casemate.treatment-plans.v1", {
      "pt-john": [
        {
          id: "plan-1",
          patientId: "pt-john",
          active: true,
          startDate: "10/05/2026",
          endDate: "12/31/2026",
          days: {
            4: [{ macroId: "m-plan-1", label: "Cervical/Lumbar", treatments: ["CMT 3-4"] }],
          },
        },
      ],
    });
  }

  return {
    patients: [makePatient()],
    encounters: [makeInitialEnc(), makeReExamDraftEnc()],
    appointments: makeAppointments(),
    kv,
    conflictOnceOnUpdate: false,
    updateCalls: 0,
    insertCalls: 0,
  };
}

function makeCaller(
  store: Store,
  opts?: {
    userId?: string;
    role?: "owner" | "staff_no_billing" | "staff_view_only";
    officeWrites?: boolean;
    referralWrites?: boolean;
    demoOnly?: boolean;
    demo?: boolean;
  },
): McpCaller {
  const role = opts?.role ?? "owner";
  const member =
    role === "owner"
      ? null
      : role === "staff_no_billing"
        ? { permissions: { encounters: "edit", patients: "edit", billing: "none" } }
        : { permissions: { encounters: "view", patients: "view", billing: "none" } };

  const adminAccessRow =
    role === "staff_no_billing"
      ? { rolePages: { staff: { encounters: "edit", patients: "edit", billing: "none" } } }
      : role === "staff_view_only"
        ? { rolePages: { staff: { encounters: "view", patients: "view", billing: "none" } } }
        : null;

  const access = buildAccess({
    member,
    moduleVisibility: null,
    adminAccessRow,
    roleSettingsRow: null,
    patientPagePrefsRow: null,
  });

  const reader: McpReader = {
    async member() { return { ok: true, data: null }; },
    async kv(_ws, keys) {
      const m = new Map<string, unknown>();
      for (const k of keys) if (store.kv.has(k)) m.set(k, store.kv.get(k));
      return { ok: true, data: m };
    },
    async patients() { return { ok: true, data: store.patients }; },
    async appointments(_ws, filter) {
      let list = [...store.appointments];
      if (filter?.patientIds) list = list.filter((a) => filter.patientIds!.includes(a.patient_id));
      return { ok: true, data: list };
    },
    async encounters() { return { ok: true, data: [] }; },
    async files() { return { ok: true, data: [] }; },
    async encounterNotesForPatient() { return { ok: true, data: [] }; },
    async encounterNoteById() { return { ok: true, data: null }; },
  };

  const encountersWriter: McpEncounterWriter = {
    async encountersForPatient(_ws, patientId) {
      return { ok: true, data: store.encounters.filter((e) => e.patient_id === patientId).map((e) => structuredClone(e)) };
    },
    async encounterById(_ws, encounterId) {
      const found = store.encounters.find((e) => e.id === encounterId);
      return { ok: true, data: found ? structuredClone(found) : null };
    },
    async insertEncounter(row: EncounterInsertRow) {
      store.insertCalls += 1;
      if (store.encounters.some((e) => e.id === row.id)) {
        return { ok: false, error: "duplicate key", conflict: true };
      }
      store.encounters.push({ ...structuredClone(row), updated_at: "v1" });
      return { ok: true };
    },
    async updateEncounter(_ws, encounterId, expectedUpdatedAt, patch) {
      store.updateCalls += 1;
      const idx = store.encounters.findIndex((e) => e.id === encounterId);
      if (idx < 0) return { ok: false, error: "not found", conflict: true };
      const cur = store.encounters[idx];
      if (cur.signed) return { ok: false, error: "signed", conflict: true };
      if (store.conflictOnceOnUpdate) {
        store.conflictOnceOnUpdate = false;
        cur.updated_at = cur.updated_at + "-bumped";
        return { ok: false, error: "changed since read", conflict: true };
      }
      if (cur.updated_at !== expectedUpdatedAt) {
        return { ok: false, error: "changed since read", conflict: true };
      }
      store.encounters[idx] = {
        ...cur,
        ...(patch.soap ? { soap: structuredClone(patch.soap) } : {}),
        ...(patch.macro_runs ? { macro_runs: structuredClone(patch.macro_runs) } : {}),
        ...(patch.charges ? { charges: structuredClone(patch.charges) } : {}),
        updated_at_record: patch.updated_at_record,
        updated_at: `${cur.updated_at}-next`,
      };
      return { ok: true };
    },
  };

  return {
    userId: opts?.userId ?? "owner-1",
    email: "owner@example.test",
    label: "Dr. Owner",
    ownerId: "owner-1",
    workspaceId: WORKSPACE,
    demo: opts?.demo ?? false,
    access,
    office: {
      officeName: "Test Spine Clinic",
      multiLocation: false,
      locations: [{ id: "loc-1", name: "Main", nickname: "Main", city: "Glendale" }],
    } as McpCaller["office"],
    timezone: "America/Los_Angeles",
    mainLocationId: "loc-1",
    closedStatuses: ["Discharged", "Dropped", "Paid"],
    reader,
    audit: { async append() { return true; } },
    writer: {
      async insertPatient() { return { ok: false, error: "unused" }; },
      async insertAppointment() { return { ok: false, error: "unused" }; },
    },
    demoOnly: opts?.demoOnly ?? false,
    confirmSecret: SECRET,
    referralWrites: opts?.referralWrites ?? true,
    officeWrites: opts?.officeWrites ?? true,
    referrals: NO_REFERRAL_WRITER,
    files: NO_FILE_WRITER,
    encounters: encountersWriter,
    clientId: "test-client",
  };
}

async function run(tool: ToolDef, caller: McpCaller, args: unknown, now = NOW): Promise<ToolResult> {
  resetRateLimits();
  return runTool(tool, caller, args, now);
}

const tests: Array<[string, () => Promise<void> | void]> = [];
function test(name: string, fn: () => Promise<void> | void) {
  tests.push([name, fn]);
}

// ---- 1. Registration & Instructions ----------------------------------------
test("registry & instructions: read tool always registered; 6 write tools gated by referralWrites", () => {
  const readOnly = registeredTools({ writesEnabled: false, referralWrites: false }).map((t) => t.name);
  assert.ok(readOnly.includes("goat_report_session_plan"));
  for (const w of REPORT_FAST_PATH_WRITE_TOOLS) assert.ok(!readOnly.includes(w.name));

  const withRef = registeredTools({ writesEnabled: false, referralWrites: true }).map((t) => t.name);
  for (const r of REPORT_FAST_PATH_READ_TOOLS) assert.ok(withRef.includes(r.name));
  for (const w of REPORT_FAST_PATH_WRITE_TOOLS) assert.ok(withRef.includes(w.name));

  const instr = mcpInstructions(false, true);
  assert.match(instr, /goat_report_session_plan/);
  assert.match(instr, /goat_copy_forward_reexam/);
  assert.match(instr, /goat_update_reexam_findings/);
  assert.match(instr, /goat_apply_mri_reviewed/);
  assert.match(instr, /goat_apply_specialist_sent_macro/);
});

// ---- 2. goat_report_session_plan -------------------------------------------
test("goat_report_session_plan returns timeline, carry-forward settings, ROM/Musculature baselines, MRI macro & charge", async () => {
  const store = makeStore();
  const caller = makeCaller(store);
  const res = await run(reportSessionPlanTool, caller, { patient_name: "John Smith" });
  assert.equal(res.ok, true);
  const d = res.data as Record<string, unknown>;
  const timeline = d.timeline as Array<Record<string, unknown>>;
  assert.equal(timeline.length, 3);
  assert.equal(timeline[0].visit_kind, "initial_exam");
  assert.equal(timeline[0].signed, true);
  assert.equal(timeline[1].visit_kind, "re_exam");
  assert.equal(timeline[1].has_encounter, true);
  assert.equal(timeline[2].visit_kind, "re_exam");
  assert.equal(timeline[2].needs_encounter, true);

  const reExams = d.re_exams as Array<Record<string, unknown>>;
  assert.equal(reExams.length, 2);
  assert.equal(reExams[0].protect_plan, true);
  assert.ok((reExams[0].previous_rom as unknown[]).length >= 2);
  assert.ok((reExams[0].previous_musculature as unknown[]).length >= 3);

  const mriSummary = d.mri_summary as Record<string, unknown>;
  const macro = mriSummary.mri_reviewed_macro as Record<string, unknown>;
  assert.equal(macro.source, "workspace");
  assert.equal(macro.button_name, "MRIs Reviewed");
  const charge = mriSummary.mri_evaluation_charge as Record<string, unknown>;
  assert.equal(charge.found, true);
  assert.equal(charge.procedure_code, "76140");
  assert.equal(charge.effective_unit_price, 175); // 12/18/2026 uses 11/01/2026 schedule!

  const specSummary = d.specialist_sent_summary as Record<string, unknown>;
  const specRefs = specSummary.referrals_with_sent_date as Array<Record<string, unknown>>;
  assert.equal(specRefs.length, 1);
  assert.equal(specRefs[0].specialist, "Dr. Oak");
  assert.equal(specRefs[0].sent_date, "11/05/2026");
  assert.equal((specRefs[0].matched_encounter as Record<string, unknown>).encounter_id, "enc-re-1");
  const specMacro = specSummary.specialist_sent_macro as Record<string, unknown>;
  assert.equal(specMacro.source, "workspace");
  assert.equal(specMacro.uses_specialist_picker, true);
});

// ---- 3. Copy forward existing re-exam (Plan protection + dropNpHistory) ----
test("goat_copy_forward_reexam: preview saves nothing, applies exact Copy SOAP rules, confirm saves with CAS retry & idempotency", async () => {
  const store = makeStore({ includePlanCoverage: true, npTrimEnabled: true });
  store.conflictOnceOnUpdate = true;
  const caller = makeCaller(store);

  const prev = await run(copyForwardReexamTool, caller, { patient_name: "John Smith", visit_date: "11/05/2026" });
  assert.equal(prev.ok, true);
  assert.equal(store.updateCalls, 0);
  const pd = prev.data as Record<string, unknown>;
  assert.equal(pd.saved, false);
  const plan = pd.copy_plan as Record<string, unknown>;
  assert.deepEqual(plan.sections_copied, ["subjective", "objective", "assessment"]);
  assert.deepEqual(plan.sections_preserved, ["plan"]);
  const rules = plan.rules_applied as Record<string, unknown>;
  assert.equal(rules.protectPlan, true);
  assert.equal(rules.leaveOutHistory, true);
  assert.equal(rules.trimObjective, false); // Re-Exam is NOT a regular visit -> no trim!
  assert.ok((pd.previous_rom as unknown[]).length >= 2);
  assert.ok((pd.previous_musculature as unknown[]).length >= 3);

  const token = String(pd.confirm_token);
  const conf = await run(confirmCopyForwardReexamTool, caller, { confirm_token: token });
  assert.equal(conf.ok, true);
  assert.equal(store.updateCalls, 2); // 1st conflicted, 2nd succeeded via CAS retry!
  const updated = store.encounters.find((e) => e.id === "enc-re-1")!;
  assert.match(updated.soap.subjective, /neck and low back pain/i);
  assert.match(updated.soap.objective, /Cervical Spine/i);
  assert.doesNotMatch(updated.soap.objective, /History:/i); // dropNpHistory applied!
  assert.match(updated.soap.plan, /Active Treatment Plan/); // Plan preserved!

  // Confirming twice is idempotent
  const conf2 = await run(confirmCopyForwardReexamTool, caller, { confirm_token: token });
  assert.equal(conf2.ok, true);
  assert.equal((conf2.data as Record<string, unknown>).already_saved, true);
});

// ---- 4. Copy forward creating a NEW encounter from re-exam appointment -----
test("goat_copy_forward_reexam creates a new unsigned encounter when re-exam appointment has none yet", async () => {
  const store = makeStore();
  const caller = makeCaller(store);

  const prev = await run(copyForwardReexamTool, caller, { patient_name: "John Smith", visit_date: "12/03/2026" });
  assert.equal(prev.ok, true);
  const pd = prev.data as Record<string, unknown>;
  assert.equal((pd.target as Record<string, unknown>).creating_new_encounter, true);
  assert.equal(store.insertCalls, 0);

  const conf = await run(confirmCopyForwardReexamTool, caller, { confirm_token: String(pd.confirm_token) });
  assert.equal(conf.ok, true);
  assert.equal(store.insertCalls, 1);
  assert.equal((conf.data as Record<string, unknown>).created_new_encounter, true);
  assert.equal(store.encounters.length, 3);
  assert.equal(store.encounters[2].signed, false);
});

// ---- 5. Refuses signed encounters ------------------------------------------
test("refuses to overwrite a signed encounter (preview AND if signed before confirm)", async () => {
  const store = makeStore();
  const caller = makeCaller(store);

  const signedPrev = await run(copyForwardReexamTool, caller, { patient_id: "pt-john", encounter_id: "enc-ie-1" });
  assert.equal(signedPrev.ok, false);
  assert.equal(signedPrev.reason, "conflict");
  assert.match(signedPrev.refusal, /closed \(signed\)/i);

  // Preview on unsigned, then sign before confirm
  const okPrev = await run(copyForwardReexamTool, caller, { patient_id: "pt-john", encounter_id: "enc-re-1" });
  assert.equal(okPrev.ok, true);
  store.encounters.find((e) => e.id === "enc-re-1")!.signed = true;
  const blocked = await run(confirmCopyForwardReexamTool, caller, {
    confirm_token: String((okPrev.data as Record<string, unknown>).confirm_token),
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, "conflict");
});

// ---- 6. ROM side-by-side + Musculature keep/mark_off/modify/add ------------
test("goat_update_reexam_findings: side-by-side ROM + full Musculature diff + concurrent-edit check + idempotency", async () => {
  const store = makeStore();
  // Seed re-exam 1 with copied objective
  store.encounters.find((e) => e.id === "enc-re-1")!.soap.objective = INITIAL_OBJECTIVE_HTML;
  const caller = makeCaller(store);

  const prev = await run(updateReexamFindingsTool, caller, {
    patient_name: "John Smith",
    encounter_id: "enc-re-1",
    rom_updates: [
      { region: "Cervical", movement: "Flexion", degrees: 45, normal: 50, pain: "without pain" },
      { region: "Lumbar", movement: "Flexion", degrees: 50, normal: 60, pain: "with pain" },
    ],
    musculature_updates: {
      mark_off: [{ region: "Cervical", match: "Spasms were felt in the right levator scapulae muscles.", reason: "Resolved" }],
      modify: [
        {
          region: "Cervical",
          from: "tenderness of the bilateral upper trapezius muscles",
          to: "mild tenderness of the right upper trapezius muscles",
        },
      ],
      add: [{ region: "Thoracic", text: "Mild tightness of the bilateral mid-thoracic paraspinals." }],
    },
  });
  assert.equal(prev.ok, true);
  const pd = prev.data as Record<string, unknown>;
  const romCmp = pd.rom_comparison as Array<Record<string, unknown>>;
  assert.equal(romCmp.length, 2);
  assert.equal((romCmp[0].previous as Record<string, unknown>).degrees, 30);
  assert.equal((romCmp[0].next as Record<string, unknown>).degrees, 45);
  assert.equal(romCmp[0].changed, true);
  assert.equal((romCmp[1].previous as Record<string, unknown>).degrees, 40);
  assert.equal((romCmp[1].next as Record<string, unknown>).degrees, 50);

  const muscDiff = pd.musculature_diff as Record<string, unknown>;
  assert.equal((muscDiff.marked_off as unknown[]).length, 1);
  assert.equal((muscDiff.modified as unknown[]).length, 1);
  assert.equal((muscDiff.added as unknown[]).length, 1);
  assert.ok((muscDiff.kept as unknown[]).length >= 2);

  // Confirm saves cleanly
  const token = String(pd.confirm_token);
  const conf = await run(confirmUpdateReexamFindingsTool, caller, { confirm_token: token });
  assert.equal(conf.ok, true);
  const savedObj = store.encounters.find((e) => e.id === "enc-re-1")!.soap.objective;
  // Plain-text ROM numbers are re-wrapped into their real macro prompt chip.
  assert.match(savedObj, /data-prompt-id="cervical_flexion_60_norm">45<\/span>\/50/);
  assert.match(savedObj, /data-prompt-id="lumbar_flexion_90_norm">50<\/span>\/60/);
  assert.match(savedObj, /Extension: 35\/60/);
  assert.match(savedObj, /mild tenderness of the right upper trapezius/i);
  assert.doesNotMatch(savedObj, /right levator scapulae/i);
  assert.match(savedObj, /mid-thoracic paraspinals/i);

  // Confirm again is idempotent
  const conf2 = await run(confirmUpdateReexamFindingsTool, caller, { confirm_token: token });
  assert.equal(conf2.ok, true);
  assert.equal((conf2.data as Record<string, unknown>).already_saved, true);

  // Concurrent edit detection
  const prev2 = await run(updateReexamFindingsTool, caller, {
    patient_id: "pt-john",
    encounter_id: "enc-re-1",
    rom_updates: [{ region: "Cervical", movement: "Extension", degrees: 55, normal: 60 }],
  });
  assert.equal(prev2.ok, true);
  store.encounters.find((e) => e.id === "enc-re-1")!.soap.objective += "<p>Manual doctor edit</p>";
  const conflict = await run(confirmUpdateReexamFindingsTool, caller, {
    confirm_token: String((prev2.data as Record<string, unknown>).confirm_token),
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.reason, "conflict");
});

// ---- 7. MRIs Reviewed macro + MRI evaluation charge + duplicate protection -
test("goat_apply_mri_reviewed: expands workspace macro with date/region prefill, prices by effective date, prevents duplicates", async () => {
  const store = makeStore({ includeCustomMriMacro: true });
  // MRI review on a regular Office Visit (exam visits now skip the MRI Evaluation charge).
  store.encounters.find((e) => e.id === "enc-re-1")!.appointment_type = "Personal Injury Office Visit";
  const caller = makeCaller(store);

  // Target 11/05/2026 -> should use 11/01/2026 price schedule ($175) and auto-prefill regions from mri_referrals!
  const prev = await run(applyMriReviewedTool, caller, {
    patient_name: "John Smith",
    mri_date: "10/20/2026",
    visit_date: "11/05/2026",
  });
  assert.equal(prev.ok, true);
  const pd = prev.data as Record<string, unknown>;
  const mp = pd.macro_preview as Record<string, unknown>;
  assert.equal(mp.source, "workspace");
  assert.equal(mp.will_apply, true);
  assert.match(String(mp.rendered_text), /Cervical Spine/);
  assert.match(String(mp.rendered_text), /Lumbar Spine/);
  assert.match(String(mp.rendered_text), /10\/20\/2026/);
  assert.match(String(mp.rendered_text), /John Smith/);

  const cp = pd.charge_preview as Record<string, unknown>;
  assert.equal(cp.will_add, true);
  assert.equal(cp.procedure_code, "76140");
  assert.equal(cp.unit_price, 175); // Effective 11/01/2026 schedule!

  const token = String(pd.confirm_token);
  const conf = await run(confirmApplyMriReviewedTool, caller, { confirm_token: token });
  assert.equal(conf.ok, true);
  const enc = store.encounters.find((e) => e.id === "enc-re-1")!;
  assert.match(enc.soap.objective, /10\/20\/2026/);
  assert.equal(enc.charges.length, 1);
  assert.equal(enc.charges[0].procedureCode, "76140");
  assert.equal(enc.charges[0].unitPrice, 175);

  // Re-previewing detects BOTH duplicate macro and duplicate charge -> already_complete!
  const dupPrev = await run(applyMriReviewedTool, caller, {
    patient_name: "John Smith",
    mri_date: "10/20/2026",
    visit_date: "11/05/2026",
  });
  assert.equal(dupPrev.ok, true);
  assert.equal((dupPrev.data as Record<string, unknown>).already_complete, true);
  assert.equal(enc.charges.length, 1); // Never double-billed!
});

// ---- 8. Built-in fallback macro + base price schedule on pre-cutover date --
test("goat_apply_mri_reviewed: falls back to built-in macro when workspace has none and uses base price before schedule cutover", async () => {
  const store = makeStore({ includeCustomMriMacro: false });
  // Move re-exam date to 10/25/2026 (before 11/01/2026 schedule cutover -> base price $125!)
  store.encounters.find((e) => e.id === "enc-re-1")!.encounter_date = "10/25/2026";
  store.encounters.find((e) => e.id === "enc-re-1")!.appointment_type = "Personal Injury Office Visit";
  const caller = makeCaller(store);

  const prev = await run(applyMriReviewedTool, caller, {
    patient_id: "pt-john",
    mri_date: "10/20/2026",
    visit_date: "10/25/2026",
  });
  assert.equal(prev.ok, true);
  const pd = prev.data as Record<string, unknown>;
  assert.equal((pd.macro_preview as Record<string, unknown>).source, "built_in_fallback");
  assert.equal((pd.charge_preview as Record<string, unknown>).unit_price, 125); // Base list price!
});

// ---- 9. Role & Write Switch Gates ------------------------------------------
test("gates: G.O.A.T.+ Write off, Demo-only, Encounters view-only, and Billing edit gate for MRI charge", async () => {
  const store = makeStore();

  // G.O.A.T.+ Write off
  const offCaller = makeCaller(store, { officeWrites: false });
  const rOff = await run(copyForwardReexamTool, offCaller, { patient_id: "pt-john", visit_date: "11/05/2026" });
  assert.equal(rOff.ok, false);
  assert.match(rOff.refusal, /G.O.A.T.+ Write/);

  // Demo-only on real office
  const demoGateCaller = makeCaller(store, { demoOnly: true, demo: false });
  const rDemo = await run(copyForwardReexamTool, demoGateCaller, { patient_id: "pt-john", visit_date: "11/05/2026" });
  assert.equal(rDemo.ok, false);
  assert.equal(rDemo.reason, "demo");

  // Encounters view-only role refused for write
  const viewCaller = makeCaller(store, { role: "staff_view_only" });
  const rView = await run(copyForwardReexamTool, viewCaller, { patient_id: "pt-john", visit_date: "11/05/2026" });
  assert.equal(rView.ok, false);
  assert.equal(rView.reason, "role");

  // Encounters edit, NO Billing edit: add_charge=true refused, add_charge=false allowed!
  store.encounters.find((e) => e.id === "enc-re-1")!.appointment_type = "Personal Injury Office Visit";
  const noBillCaller = makeCaller(store, { role: "staff_no_billing" });
  const rNoBill = await run(applyMriReviewedTool, noBillCaller, {
    patient_id: "pt-john",
    mri_date: "10/20/2026",
    visit_date: "11/05/2026",
  });
  assert.equal(rNoBill.ok, false);
  assert.equal(rNoBill.reason, "role");
  assert.match(rNoBill.refusal, /Billing/i);

  const rMacroOnly = await run(applyMriReviewedTool, noBillCaller, {
    patient_id: "pt-john",
    mri_date: "10/20/2026",
    visit_date: "11/05/2026",
    add_charge: false,
  });
  assert.equal(rMacroOnly.ok, true);
  assert.equal((rMacroOnly.data as Record<string, unknown>).charge_preview, null);
});

// ---- 10. Confirm token security --------------------------------------------
test("bad, tampered, expired, wrong-tool, and wrong-person confirm tokens are refused", async () => {
  const store = makeStore();
  const caller = makeCaller(store);
  const otherCaller = makeCaller(store, { userId: "other-user" });

  const prev = await run(copyForwardReexamTool, caller, { patient_id: "pt-john", visit_date: "11/05/2026" });
  assert.equal(prev.ok, true);
  const token = String((prev.data as Record<string, unknown>).confirm_token);

  // Bad token
  const rBad = await run(confirmCopyForwardReexamTool, caller, { confirm_token: "not-a-valid-token-at-all" });
  assert.equal(rBad.ok, false);

  // Tampered token
  const rTamper = await run(confirmCopyForwardReexamTool, caller, { confirm_token: token.slice(0, -3) + "AAA" });
  assert.equal(rTamper.ok, false);

  // Wrong tool
  const rWrongTool = await run(confirmUpdateReexamFindingsTool, caller, { confirm_token: token });
  assert.equal(rWrongTool.ok, false);
  assert.match(rWrongTool.refusal, /different kind of save/i);

  // Wrong person
  const rWrongPerson = await run(confirmCopyForwardReexamTool, otherCaller, { confirm_token: token });
  assert.equal(rWrongPerson.ok, false);
  assert.match(rWrongPerson.refusal, /different NoteGoat login/i);

  // Expired token
  const expiredNow = new Date(NOW.getTime() + CONFIRM_TTL_MS + 1000);
  const rExp = await run(confirmCopyForwardReexamTool, caller, { confirm_token: token }, expiredNow);
  assert.equal(rExp.ok, false);
  assert.equal(rExp.reason, "expired");
});


// ---- 11. Specialist Sent macro (workspace {{SPECIALIST_REFERRED}} + CAS + duplicate) ----
test("goat_apply_specialist_sent_macro: auto-resolves Sent Date & specialist, expands {{SPECIALIST_REFERRED}} macro on that date, prevents duplicates", async () => {
  const store = makeStore({ includeCustomSpecialistMacro: true });
  store.conflictOnceOnUpdate = true;
  const caller = makeCaller(store);

  // Omit sent_date & specialist_name -> auto-resolved from patient's specialist_referrals (11/05/2026 -> enc-re-1)
  const prev = await run(applySpecialistSentMacroTool, caller, { patient_name: "John Smith" });
  assert.equal(prev.ok, true);
  const pd = prev.data as Record<string, unknown>;
  const mp = pd.macro_preview as Record<string, unknown>;
  assert.equal(mp.source, "workspace");
  assert.equal(mp.section, "plan");
  assert.equal(mp.sent_date, "11/05/2026");
  assert.match(String(mp.rendered_text), /Dr\. Oak \(Pain Management\)/);
  assert.match(String(mp.rendered_text), /11\/05\/2026/);
  assert.match(String(mp.rendered_text), /Lumbar Spine/);
  assert.equal(store.updateCalls, 0);

  const token = String(pd.confirm_token);
  const conf = await run(confirmApplySpecialistSentMacroTool, caller, { confirm_token: token });
  assert.equal(conf.ok, true);
  assert.equal(store.updateCalls, 2); // 1st conflicted, 2nd succeeded via CAS retry!
  const enc = store.encounters.find((e) => e.id === "enc-re-1")!;
  assert.match(enc.soap.plan, /Dr\. Oak \(Pain Management\)/);
  assert.equal(enc.macro_runs.some((r) => r.answers.__specialist_referred__ === "Dr. Oak (Pain Management)"), true);

  // Confirm again is idempotent
  const conf2 = await run(confirmApplySpecialistSentMacroTool, caller, { confirm_token: token });
  assert.equal(conf2.ok, true);
  assert.equal((conf2.data as Record<string, unknown>).already_saved, true);

  // Re-preview detects duplicate macro -> already_complete
  const dupPrev = await run(applySpecialistSentMacroTool, caller, { patient_name: "John Smith" });
  assert.equal(dupPrev.ok, true);
  assert.equal((dupPrev.data as Record<string, unknown>).already_complete, true);
});

// ---- 12. Specialist Sent macro built-in fallback + signed guard ------------
test("goat_apply_specialist_sent_macro: falls back to built-in macro when workspace has none and refuses signed encounters", async () => {
  const store = makeStore({ includeCustomSpecialistMacro: false });
  const caller = makeCaller(store);

  const prev = await run(applySpecialistSentMacroTool, caller, {
    patient_id: "pt-john",
    sent_date: "11/05/2026",
  });
  assert.equal(prev.ok, true);
  const pd = prev.data as Record<string, unknown>;
  assert.equal((pd.macro_preview as Record<string, unknown>).source, "built_in_fallback");
  assert.match(String((pd.macro_preview as Record<string, unknown>).rendered_text), /Dr\. Oak \(Pain Management\)/);

  // Refuses signed encounter
  const signedRes = await run(applySpecialistSentMacroTool, caller, {
    patient_id: "pt-john",
    sent_date: "10/05/2026",
    specialist_name: "Dr. Oak",
  });
  assert.equal(signedRes.ok, false);
  assert.equal(signedRes.reason, "conflict");
});


// ---- 13. Orthopedic tests: only the ones in the Initial Exam ----------------
const ORTHO_INITIAL = [
  "<p><strong>History:</strong> Patient was involved in an MVC on 10/01/2026.</p>",
  "<p><strong>Cervical Spine</strong></p>",
  "<p><strong>Range of Motion:</strong> Flexion: 30/50°, Extension: 35/60° with pain.</p>",
  "<p><strong>Orthopedic Assessment:</strong></p>",
  "<p>Cervical compression test was positive. Spurling's test was positive on the right.</p>",
  "<p><strong>Lumbar Spine</strong></p>",
  "<p><strong>Range of Motion:</strong> Flexion: 40/60° with pain, Extension: 15/25° with pain.</p>",
  "<p><strong>Orthopedic Assessment:</strong> Kemp's test was positive on the left. Straight leg raise was positive on the right at 40 degrees.</p>",
  "<p><strong>Neurological Assessment:</strong> Reflexes 2+ bilaterally.</p>",
].join("\n");

function seedOrtho(store: Store) {
  store.encounters.find((e) => e.id === "enc-ie-1")!.soap.objective = ORTHO_INITIAL;
  // Re-exam copy still has the initial tests, plus a test Mike never put in the Initial Exam.
  store.encounters.find((e) => e.id === "enc-re-1")!.soap.objective =
    ORTHO_INITIAL + "\n<p>Fabere/Patrick test was positive on the left.</p>";
}

test("orthopedic tests: session plan + copy-forward return only the Initial Exam's orthopedic tests", async () => {
  const store = makeStore();
  seedOrtho(store);
  const caller = makeCaller(store);

  const plan = await run(reportSessionPlanTool, caller, { patient_name: "John Smith" });
  assert.equal(plan.ok, true);
  const d = plan.data as Record<string, unknown>;
  const initial = d.initial_orthopedic_tests as Array<Record<string, unknown>>;
  assert.deepEqual(initial.map((x) => x.test), ["Cervical Compression", "Spurling's", "Kemp's", "Straight Leg Raise"]);
  assert.equal(initial[1].side, "right");
  assert.equal(initial[1].result, "positive");
  const re = (d.re_exams as Array<Record<string, unknown>>)[0];
  const prev = re.previous_orthopedic_tests as Array<Record<string, unknown>>;
  assert.deepEqual(prev.map((x) => x.test), ["Cervical Compression", "Spurling's", "Kemp's", "Straight Leg Raise"]);
  const cur = re.current_orthopedic_tests as Array<Record<string, unknown>>;
  assert.ok(!cur.some((x) => x.test === "Fabere/Patrick"), "tests not in the Initial Exam are left out");

  const cp = await run(copyForwardReexamTool, caller, { patient_name: "John Smith", visit_date: "11/05/2026" });
  assert.equal(cp.ok, true);
  const cd = cp.data as Record<string, unknown>;
  assert.deepEqual((cd.initial_orthopedic_tests as Array<Record<string, unknown>>).map((x) => x.test), ["Cervical Compression", "Spurling's", "Kemp's", "Straight Leg Raise"]);
  assert.deepEqual((cd.previous_orthopedic_tests as Array<Record<string, unknown>>).map((x) => x.test), ["Cervical Compression", "Spurling's", "Kemp's", "Straight Leg Raise"]);
  assert.equal(store.updateCalls, 0);
});

test("goat_update_reexam_findings: orthopedic_updates keep / mark_negative / mark_off / modify / add, confirm, idempotent", async () => {
  const store = makeStore();
  seedOrtho(store);
  const caller = makeCaller(store);

  const prev = await run(updateReexamFindingsTool, caller, {
    patient_name: "John Smith",
    encounter_id: "enc-re-1",
    orthopedic_updates: {
      keep: ["Cervical Compression"],
      mark_negative: [{ match: "Spurling's" }],
      mark_off: [{ match: "Kemp's", reason: "Resolved" }],
      modify: [{ match: "Straight Leg Raise", from: "positive", to: "negative" }],
      add: [{ region: "Shoulder", text: "Neer's test was negative" }],
    },
  });
  assert.equal(prev.ok, true);
  assert.equal(store.updateCalls, 0);
  const pd = prev.data as Record<string, unknown>;
  const diff = pd.orthopedic_diff as Record<string, unknown>;
  assert.equal((diff.previous as unknown[]).length, 5);
  const off = diff.marked_off as Array<Record<string, unknown>>;
  assert.equal(off.length, 2);
  assert.equal(off.find((x) => x.test === "Spurling's")!.mode, "negative");
  assert.equal(off.find((x) => x.test === "Kemp's")!.mode, "removed");
  assert.equal((diff.modified as Array<Record<string, unknown>>)[0].test, "Straight Leg Raise");
  assert.equal((diff.added as unknown[]).length, 1);
  assert.ok((diff.kept as Array<Record<string, unknown>>).some((x) => x.test === "Cervical Compression"));
  assert.deepEqual(diff.not_in_initial_exam, ["Neer's test was negative."]);
  assert.deepEqual(diff.not_found, []);

  const token = String(pd.confirm_token);
  const conf = await run(confirmUpdateReexamFindingsTool, caller, { confirm_token: token });
  assert.equal(conf.ok, true);
  assert.equal((conf.data as Record<string, unknown>).orthopedic_changed, 4);
  const saved = store.encounters.find((e) => e.id === "enc-re-1")!.soap.objective;
  assert.match(saved, /Cervical compression test was positive\./);
  assert.match(saved, /Spurling's test was negative\./);
  assert.doesNotMatch(saved, /Kemp/);
  assert.match(saved, /Straight leg raise was negative on the right at 40 degrees\./);
  assert.match(saved, /Neer's test was negative\./);

  const again = await run(confirmUpdateReexamFindingsTool, caller, { confirm_token: token });
  assert.equal(again.ok, true);
  assert.equal((again.data as Record<string, unknown>).already_saved, true);
});

test("orthopedic_updates: unmatched test is reported in not_found and changes nothing; signed encounter refused", async () => {
  const store = makeStore();
  seedOrtho(store);
  const caller = makeCaller(store);
  const prev = await run(updateReexamFindingsTool, caller, {
    patient_id: "pt-john",
    encounter_id: "enc-re-1",
    orthopedic_updates: { mark_negative: [{ match: "Yeoman's" }] },
  });
  assert.equal(prev.ok, true);
  assert.deepEqual(((prev.data as Record<string, unknown>).orthopedic_diff as Record<string, unknown>).not_found, ["Yeoman's"]);

  const signed = await run(updateReexamFindingsTool, caller, {
    patient_id: "pt-john",
    encounter_id: "enc-ie-1",
    orthopedic_updates: { mark_negative: [{ match: "Spurling's" }] },
  });
  assert.equal(signed.ok, false);
  assert.equal(signed.reason, "conflict");
});

// ---- 14. ROM progression suggestions ---------------------------------------
test("suggestRomProgression: clean 5° steps, exact endpoints, monotonic, never overshoots", () => {
  assert.deepEqual(suggestRomProgression(40, 70, 1), [55]);
  assert.deepEqual(suggestRomProgression(40, 70, 2), [50, 60]);
  assert.deepEqual(suggestRomProgression(40, 70, 3), [50, 55, 65]);
  assert.deepEqual(suggestRomProgression(70, 40, 2), [60, 50]);
  assert.deepEqual(suggestRomProgression(50, 50, 3), [50, 50, 50]);
  assert.deepEqual(suggestRomProgression(40, 70, 0), []);
  for (const [a, b, n] of [[30, 32, 3], [42, 67, 4], [65, 20, 5], [33, 34, 2]] as const) {
    const steps = suggestRomProgression(a, b, n);
    assert.equal(steps.length, n);
    let prev = a;
    for (const v of steps) {
      // Multiples of 5 unless clamping lands exactly on a non-5 endpoint.
      assert.ok(v % 5 === 0 || v === a || v === b);
      assert.ok(v >= Math.min(a, b) && v <= Math.max(a, b));
      if (b > a) assert.ok(v >= prev);
      if (b < a) assert.ok(v <= prev);
      prev = v;
    }
  }
});

test("goat_report_session_plan rom_targets: editable suggestions mapped to re-exams; nothing saved", async () => {
  const store = makeStore();
  seedOrtho(store);
  const caller = makeCaller(store);
  // Fixture has 2 re-exams (11/05 encounter + 12/03 appointment).
  const plan = await run(reportSessionPlanTool, caller, {
    patient_name: "John Smith",
    rom_targets: [
      { region: "Lumbar", movement: "Flexion", final_degrees: 70 },
      { region: "Thoracic", movement: "Flexion", final_degrees: 40 },
    ],
    final_exam_date: "12/17/2026",
  });
  assert.equal(plan.ok, true);
  const prog = (plan.data as Record<string, unknown>).suggested_rom_progression as Record<string, unknown>;
  assert.equal(prog.editable_suggestion, true);
  assert.equal(prog.saved, false);
  assert.equal(prog.final_exam_date, "12/17/2026");
  assert.deepEqual(prog.re_exam_dates, ["11/05/2026", "12/03/2026"]);
  const motions = prog.motions as Array<Record<string, unknown>>;
  assert.equal(motions[0].initial, 40);
  assert.equal(motions[0].final_target, 70);
  assert.deepEqual((motions[0].re_exams as Array<Record<string, unknown>>).map((r) => r.suggested_degrees), [50, 55]); // ROM-02: 70 capped at Normal 60, reached at Discharge
  // ROM-02 wiring: every unsigned exam gets a card plan, and targeted movements have no card.
  const exams = ((plan.data as Record<string, unknown>).re_exams as Array<Record<string, unknown>>).filter((r) => r.signed !== true);
  for (const exam of exams) {
    const cards = exam.card_plan as { cards: Array<{ questions: Array<{ prompt: string }> }>; auto_rom_updates: Array<{ region: string; degrees: number }> };
    assert.ok(cards, `card_plan on ${exam.date}`);
    assert.deepEqual(cards.auto_rom_updates.map((u) => u.region), ["Lumbar"]);
    assert.ok(!cards.cards.flatMap((c) => c.questions).some((q) => q.prompt.startsWith("Lumbar Flexion")));
  }
  assert.equal(motions[1].initial, null);
  assert.deepEqual(motions[1].re_exams, []);
  assert.equal(store.updateCalls + store.insertCalls, 0);

  // 1 re-exam and 3 re-exams
  const one = makeStore();
  seedOrtho(one);
  one.appointments = one.appointments.filter((a) => a.id !== "appt-re2");
  const p1 = await run(reportSessionPlanTool, makeCaller(one), { patient_id: "pt-john", rom_targets: [{ region: "Lumbar", movement: "Flexion", final_degrees: 70 }] });
  const m1 = ((p1.data as Record<string, unknown>).suggested_rom_progression as Record<string, unknown>).motions as Array<Record<string, unknown>>;
  assert.deepEqual((m1[0].re_exams as Array<Record<string, unknown>>).map((r) => r.suggested_degrees), [50]);

  const three = makeStore();
  seedOrtho(three);
  three.appointments.push({ ...three.appointments[2], id: "appt-re3", date: "2026-12-17" });
  const p3 = await run(reportSessionPlanTool, makeCaller(three), { patient_id: "pt-john", rom_targets: [{ region: "Lumbar", movement: "Flexion", final_degrees: 70 }] });
  const m3 = ((p3.data as Record<string, unknown>).suggested_rom_progression as Record<string, unknown>).motions as Array<Record<string, unknown>>;
  assert.deepEqual((m3[0].re_exams as Array<Record<string, unknown>>).map((r) => r.suggested_degrees), [45, 50, 55]);

  // Without rom_targets, no suggestion block.
  const none = await run(reportSessionPlanTool, caller, { patient_id: "pt-john" });
  assert.equal((none.data as Record<string, unknown>).suggested_rom_progression, undefined);
});

// ---- 15. NoteGoat's own "Orthopedic tests: A (+) right, B (+) right." list style ----
test("orthopedic tests: NoteGoat comma-list style ((+) / (-)) is split per test and updated one test at a time", async () => {
  const store = makeStore();
  store.encounters.find((e) => e.id === "enc-ie-1")!.soap.objective =
    "<p>Cervical ROM: Flexion 35\u00b0 (N:50), Extension 40\u00b0 (N:60). Palpation reveals hypertonicity at C3-C6 paraspinals bilaterally, trigger points trapezius. Orthopedic tests: Cervical compression (+) right, Jackson's (+) right, Spurling's (+) right.</p>";
  store.encounters.find((e) => e.id === "enc-re-1")!.soap.objective =
    "<p>Cervical ROM: Flexion 45\u00b0 (N:50). Orthopedic tests: Cervical compression (+) right, Jackson's (+) right, Spurling's (+) right. Fabere/Patrick (-).</p>";
  const caller = makeCaller(store);

  const plan = await run(reportSessionPlanTool, caller, { patient_name: "John Smith" });
  const d = plan.data as Record<string, unknown>;
  const initial = d.initial_orthopedic_tests as Array<Record<string, unknown>>;
  assert.deepEqual(initial.map((x) => x.test), ["Cervical Compression", "Jackson's", "Spurling's"]);
  assert.deepEqual(initial.map((x) => x.result), ["positive", "positive", "positive"]);
  assert.equal(initial[0].side, "right");
  assert.equal(initial[0].region, "Cervical");
  const re = (d.re_exams as Array<Record<string, unknown>>)[0];
  assert.deepEqual((re.current_orthopedic_tests as Array<Record<string, unknown>>).map((x) => x.test), ["Cervical Compression", "Jackson's", "Spurling's"]);

  const prev = await run(updateReexamFindingsTool, caller, {
    patient_name: "John Smith",
    encounter_id: "enc-re-1",
    orthopedic_updates: { mark_negative: [{ match: "Jackson's" }], mark_off: [{ match: "Spurling's" }] },
  });
  assert.equal(prev.ok, true);
  assert.equal(store.updateCalls, 0);
  const conf = await run(confirmUpdateReexamFindingsTool, caller, { confirm_token: String((prev.data as Record<string, unknown>).confirm_token) });
  assert.equal(conf.ok, true);
  const saved = store.encounters.find((e) => e.id === "enc-re-1")!.soap.objective;
  assert.match(saved, /Orthopedic tests: Cervical compression \(\+\) right, Jackson's \(-\) right\. Fabere/);
  assert.doesNotMatch(saved, /Spurling/);

  // Copy-forward confirm also reports only the Initial Exam's tests.
  const cp = await run(copyForwardReexamTool, caller, { patient_name: "John Smith", visit_date: "11/05/2026" });
  const cc = await run(confirmCopyForwardReexamTool, caller, { confirm_token: String((cp.data as Record<string, unknown>).confirm_token) });
  assert.equal(cc.ok, true);
  const names = ((cc.data as Record<string, unknown>).previous_orthopedic_tests as Array<Record<string, unknown>>).map((x) => x.test);
  assert.ok(!names.includes("Fabere/Patrick"), "copy-forward confirm leaves out tests not in the Initial Exam");
});

test("orthopedic_updates: concurrent edit after preview is refused", async () => {
  const store = makeStore();
  seedOrtho(store);
  const caller = makeCaller(store);
  const prev = await run(updateReexamFindingsTool, caller, {
    patient_id: "pt-john",
    encounter_id: "enc-re-1",
    orthopedic_updates: { mark_negative: [{ match: "Kemp's" }] },
  });
  assert.equal(prev.ok, true);
  store.encounters.find((e) => e.id === "enc-re-1")!.soap.objective += "<p>Manual doctor edit</p>";
  const conflict = await run(confirmUpdateReexamFindingsTool, caller, { confirm_token: String((prev.data as Record<string, unknown>).confirm_token) });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.reason, "conflict");
  assert.equal(store.updateCalls, 0);
});

// ---- Runner ----------------------------------------------------------------
(async () => {
  let passed = 0;
  for (const [name, fn] of tests) {
    await fn();
    console.log(`PASS ${name}`);
    passed += 1;
  }
  console.log(`\n${passed}/${tests.length} passed`);

})();
