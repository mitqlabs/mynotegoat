/**
 * G.O.A.T.+ Treatment Plan + Fill Treatment Plan Fast-Path MCP Tools.
 *
 * Covers:
 *  - goat_report_session_plan block detection between Initial Exam -> Re-Exam 1 -> Re-Exam 2 -> Discharge
 *    (with Checked In visits, Canceled exclusion, weekdays_present, existing_treatment_plans, catalog)
 *  - goat_apply_treatment_plan validation (invalid dates/region/modality/weekday), copy_from_day/copy_to_days,
 *    dry-run preview (create/update/skip with exact reason codes), and signed-encounter refusal
 *  - goat_confirm_apply_treatment_plan saving to casemate.treatment-plans.v1 (CAS retry + idempotency),
 *    creating/filling unsigned office visit encounters with NoteGoat's exact Fill Treatment Plan logic
 *    (S/O/A copy, Plan snippets, linked CPT charges), and tamper/staleness/expiry guards on confirm_token
 *  - Write-switch, Demo-only, and role gates
 *
 * Run: npx tsx scripts/tests/mcp-treatment-plan.test.ts
 */
import assert from "node:assert/strict";
import { buildAccess } from "../../src/lib/mcp/access";
import { resetRateLimits } from "../../src/lib/mcp/activity";
import { CONFIRM_TTL_MS } from "../../src/lib/mcp/confirm-token";
import type { EncounterFullRow, EncounterInsertRow, McpEncounterWriter } from "../../src/lib/mcp/encounter-writer";
import { NO_FILE_WRITER } from "../../src/lib/mcp/file-writer";
import type { AppointmentRowLite, McpReader, PatientRowLite } from "../../src/lib/mcp/reader";
import { NO_REFERRAL_WRITER } from "../../src/lib/mcp/referral-writer";
import { mcpInstructions, registeredTools, runTool } from "../../src/lib/mcp/server";
import type { McpCaller } from "../../src/lib/mcp/session";
import type { ToolResult } from "../../src/lib/mcp/tools/shared";
import { reportSessionPlanTool } from "../../src/lib/mcp/tools/report-fast-path-tools";
import {
  applyTreatmentPlanTool,
  confirmApplyTreatmentPlanTool,
  TREATMENT_PLAN_WRITE_TOOLS,
} from "../../src/lib/mcp/tools/treatment-plan-tools";
import { STORAGE_KEY_TREATMENT_PLANS, type TreatmentPlansByPatient } from "../../src/lib/treatment-plans";
import { STORAGE_KEY_TREATMENT_PLAN_SETTINGS } from "../../src/lib/treatment-plan-settings";

const NOW = new Date("2026-10-28T18:00:00Z"); // 11:00 AM America/Los_Angeles
const SECRET = "test-confirm-secret-treatment-plan-only";
const WORKSPACE = "owner-1:main-office";

// Real Re-Exam Objective structure (no patient identifiers).
const REEXAM_OBJECTIVE_HTML = "<blockquote><b><u>Cervical Exam</u></b></blockquote><blockquote><blockquote><strong><u>Neurological Assessment</u></strong></blockquote><blockquote><i>Sensory</i>: evaluations performed bilaterally with&nbsp;<span class=\"macro-prompt\" contenteditable=\"false\" data-macro-run-id=\"emr-1797732122424-wtq2px\" data-prompt-id=\"cervical_dermatome\">normal dermatomal findings</span>.<strong><u></u></strong></blockquote><blockquote><blockquote><i>Deep Tendon Reflexes</i><strong>&nbsp;</strong>(normal 2+):<br>Biceps: Left 2+, Right 2+&nbsp; | &nbsp;Triceps: Left&nbsp;2+, Right&nbsp;2+&nbsp; | &nbsp;Brachioradialis: Left&nbsp;2+, Right&nbsp;2+</blockquote><blockquote><br></blockquote><blockquote><p><i>Upper extremity resistive isometric motor testing<strong>&nbsp;</strong></i>(normal 5/5):</p></blockquote></blockquote><blockquote><blockquote>Shoulder Elevation:<i>&nbsp;</i>Left:&nbsp;5/5&nbsp;Right:&nbsp;5/5 | Deltoid:<i> </i>Left: &nbsp;5/5&nbsp;Right:&nbsp;5/5 | Biceps: Left:&nbsp;5/5 Right:&nbsp;&nbsp;5/5<br>Triceps: Left: 5/5&nbsp;Right: 5/5 | Wrist Flexors: Left:&nbsp;5/5&nbsp;Right: 5/5 | Wrist Extensors: Left:&nbsp;5/5&nbsp;Right: 5/5</blockquote><blockquote><br></blockquote><blockquote><blockquote><strong><u>Cervical Range of Motion</u></strong></blockquote><blockquote>Flexion: 30/60 Degrees | Extension: 20/50 Degrees</blockquote><blockquote>Right Lat. Flexion: 20/45 Degrees | Left Lat. Flexion: 20/45 Degrees</blockquote><blockquote>Right Rotation: 40/80 Degrees | Left Rotation: 40/80 Degrees</blockquote><blockquote><p><i>Cervical Spine: Palpation of the cervical spine elicited pain along multiple levels. Range of motion testing further provoked the symptoms, causing a radiating pain.</i></p><blockquote><strong><u>Orthopedic Assessment<br></u></strong><i><strong>Foraminal Compression Test:</strong></i>&nbsp;<span class=\"macro-prompt\" contenteditable=\"false\" data-macro-run-id=\"emr-1797732122424-wtq2px\" data-prompt-id=\"foraminal_compression\">Positive w/radiation</span>. Positive findings may indicate cervical fracture and/or nerve root encroachment.</blockquote><strong><i>Cervical Distraction Test: Relief of cervical pain. Positive findings (such as relief of pain/radiating pain) may indicate nerve root encroachment.</i></strong><br><blockquote>Spurling's Test: Positive w/radiation. Positive findings may indicate cervical fracture and/or nerve root encroachment.</blockquote><blockquote><i><strong>Soto Hall Test:</strong></i>&nbsp;<span class=\"macro-prompt\" contenteditable=\"false\" data-macro-run-id=\"emr-1797732122424-wtq2px\" data-prompt-id=\"soto_hall_test\">Positive w/radiation</span>. Positive findings indicate cervical strain, sprain or fracture.</blockquote><blockquote><i><strong>Shoulder Depression:&nbsp;</strong></i><span class=\"macro-prompt\" contenteditable=\"false\" data-macro-run-id=\"emr-1797732122424-wtq2px\" data-prompt-id=\"shoulder_depression\">Positive- equally bilateral</span>. Positive findings indicate adhesions of the dural sleeve or nerve roots.&nbsp;</blockquote><blockquote><i><strong>Max Foraminal Compression: </strong></i><span class=\"macro-prompt\" contenteditable=\"false\" data-macro-run-id=\"emr-1797732122424-wtq2px\" data-prompt-id=\"max_foraminal_compression\">Positive- equally bilateral</span>. Positive findings may indicate cervical nerve root encroachment.&nbsp;</blockquote><blockquote><br></blockquote><blockquote><span style=\"font-weight: bolder;\"><u>Musculature</u></span></blockquote><blockquote>Palpation of the cervical musculature revealed tenderness of the <span class=\"macro-prompt\" contenteditable=\"false\" data-macro-run-id=\"emr-1797732122424-wtq2px\" data-prompt-id=\"cervical_muscle_tenderness\">suboccipital, sternocleidomastoid, levator scapulae, and cervical paraspinal</span> muscles. Trigger points were identified in the <span class=\"macro-prompt\" contenteditable=\"false\" data-macro-run-id=\"emr-1797732122424-wtq2px\" data-prompt-id=\"cervical_muscle_trigger_points\">suboccipital, sternocleidomastoid, levator scapulae, and cervical paraspinal</span> muscles. Spasms were felt in the <span class=\"macro-prompt\" contenteditable=\"false\" data-macro-run-id=\"emr-1797732122424-wtq2px\" data-prompt-id=\"cervical_muscle_spasms\">suboccipital, sternocleidomastoid, levator scapulae, and cervical paraspinal</span> muscles.</blockquote><blockquote><br></blockquote><blockquote><blockquote><b><u>Thoracic Exam</u></b></blockquote><blockquote><blockquote><blockquote><blockquote><span style=\"font-weight: bolder;\"><u>Musculature</u></span></blockquote><blockquote>Palpation of the thoracic musculature revealed tenderness of the <span class=\"macro-prompt\" contenteditable=\"false\" data-macro-run-id=\"emr-1797732122424-4t1mkf\" data-prompt-id=\"thoracic_muscle_tenderness\">upper trapezius, rhomboid, and thoracic paraspinal</span> muscles. Trigger points were identified in the <span class=\"macro-prompt\" contenteditable=\"false\" data-macro-run-id=\"emr-1797732122424-4t1mkf\" data-prompt-id=\"thoracic_muscle_trigger_points\">upper trapezius, rhomboid, and thoracic paraspinal</span> muscles. Spasms were felt in the <span class=\"macro-prompt\" contenteditable=\"false\" data-macro-run-id=\"emr-1797732122424-4t1mkf\" data-prompt-id=\"thoracic_muscle_spasms\">upper trapezius, rhomboid, and thoracic paraspinal</span> muscles.</blockquote><blockquote><br></blockquote><blockquote><blockquote><blockquote><blockquote><blockquote><b><u>Ankle/Foot Exam-<span class=\"macro-prompt\" contenteditable=\"false\" data-macro-run-id=\"emr-1797732122424-5znm7g\" data-prompt-id=\"which_ankle_foot\">left</span> </u></b><strong><u><br></u></strong><br>&nbsp;<br><strong><u>Ankle Range of Motion<br></u></strong>Flexion: 20/50 degrees  |  Extension: 20/20 degrees</blockquote><blockquote>&nbsp;<br><strong><u>Orthopedic Assessment<br></u></strong><i><strong>Anterior Drawer Test:&nbsp;</strong></i><span class=\"macro-prompt\" contenteditable=\"false\" data-macro-run-id=\"emr-1797732122424-5znm7g\" data-prompt-id=\"anterior_drawer_test_ankle\">Positive</span>. Positive findings indicate an anterior talofibular problem.</blockquote><blockquote><i><strong>Posterior Drawer Test:&nbsp;</strong></i><span class=\"macro-prompt\" contenteditable=\"false\" data-macro-run-id=\"emr-1797732122424-5znm7g\" data-prompt-id=\"posterior_drawer_test_ankle\">Positive</span>. Positive findings indicate a posterior talofibular problem.</blockquote><blockquote><i><strong>Medial Stability Test Test:&nbsp;</strong></i><span class=\"macro-prompt\" contenteditable=\"false\" data-macro-run-id=\"emr-1797732122424-5znm7g\" data-prompt-id=\"medial_stability_test\">Negative</span>. Positive findings indicate a possible deltoid ligament injury.</blockquote><blockquote><i><strong>Lateral Stability Test:&nbsp;</strong></i><span class=\"macro-prompt\" contenteditable=\"false\" data-macro-run-id=\"emr-1797732122424-5znm7g\" data-prompt-id=\"lateral_stability_test\">Negative</span>. Positive findings indicate a possible calcaneofibular ligament injury.</blockquote></blockquote></blockquote></blockquote></blockquote></blockquote></blockquote></blockquote></blockquote></blockquote></blockquote></blockquote></blockquote>";

function makePatient(): PatientRowLite {
  return {
    id: "pt-jane",
    full_name: "Doe, Jane",
    dob: "05/12/1990",
    sex: "Female",
    phone: "(555) 010-5678",
    date_of_loss: "07/15/2026",
    attorney: "Test Law Group",
    case_status: "Active",
    matrix: {},
    xray_referrals: [],
    mri_referrals: [],
    specialist_referrals: [],
  } as unknown as PatientRowLite;
}

const MACRO_LIBRARY = {
  folders: [{ id: "fld-plan", name: "Plan Regions", section: "plan" }],
  templates: [
    {
      id: "mac-cervical",
      section: "plan",
      folderId: "fld-plan",
      buttonName: "Cervical",
      active: true,
      body: "<p>Cervical Spine: [[q-cerv-tx]]</p>",
      questions: [
        {
          id: "q-cerv-tx",
          key: "treatments",
          label: "Treatments Performed",
          type: "multi",
          options: ["ADJ (1-2)", "ADJ (3-4)", "EMS", "TPT", "Therapeutic Exercise", "Manual Traction"],
          linksCharges: true,
          optionCharges: {
            "ADJ (3-4)": { procedureCode: "98941", name: "CMT 3-4 Regions", unitPrice: 85 },
            EMS: { procedureCode: "97014", name: "Electrical Stimulation", unitPrice: 45 },
            TPT: { procedureCode: "97140", name: "Manual Therapy / TPT", unitPrice: 60 },
          },
        },
      ],
    },
    {
      id: "mac-lumbar",
      section: "plan",
      folderId: "fld-plan",
      buttonName: "Lumbar",
      active: true,
      body: "<p>Lumbar Spine: [[q-lumb-tx]]</p>",
      questions: [
        {
          id: "q-lumb-tx",
          key: "treatments",
          label: "Treatments Performed",
          type: "multi",
          options: ["ADJ (1-2)", "ADJ (3-4)", "EMS", "IST", "Cryotherapy", "Therapeutic Massage"],
          linksCharges: true,
          optionCharges: {
            "ADJ (3-4)": { procedureCode: "98941", name: "CMT 3-4 Regions", unitPrice: 85 },
            EMS: { procedureCode: "97014", name: "Electrical Stimulation", unitPrice: 45 },
            IST: { procedureCode: "97012", name: "Intersegmental Traction", unitPrice: 35 },
          },
        },
      ],
    },
  ],
};

const BILLING_LIBRARY = {
  treatments: [
    { id: "tx-98941", name: "CMT 3-4 Regions", procedureCode: "98941", defaultPrice: 85, defaultUnits: 1 },
    { id: "tx-97014", name: "Electrical Stimulation", procedureCode: "97014", defaultPrice: 45, defaultUnits: 1 },
    { id: "tx-97012", name: "Intersegmental Traction", procedureCode: "97012", defaultPrice: 35, defaultUnits: 1 },
  ],
};

const PRICE_SCHEDULES = {
  schedules: [
    {
      id: "ps-2026",
      name: "2026 Fee Schedule",
      effectiveFrom: "01/01/2026",
      prices: { "tx-98941": 95, "tx-97014": 50 },
    },
  ],
};

const TP_SETTINGS = {
  regionMacroIds: ["mac-cervical", "mac-lumbar"],
  planOverridesSalt: true,
  saltConfirmsReplace: true,
};

function makeExamEncounter(id: string, dateUs: string, appointmentType: string, signed = true): EncounterFullRow {
  return {
    id,
    workspace_id: WORKSPACE,
    patient_id: "pt-jane",
    patient_name: "Doe, Jane",
    provider: "Dr. Mike",
    appointment_type: appointmentType,
    encounter_date: dateUs,
    start_time: "09:00",
    soap: {
      subjective: `<p>Subjective findings from ${appointmentType} on ${dateUs}.</p>`,
      objective: `<p>Objective exam findings from ${appointmentType} on ${dateUs}.</p>`,
      assessment: "<p>Cervicalgia, Lumbago.</p>",
      plan: "<p>Continue chiropractic care 3x/week.</p>",
    },
    macro_runs: [],
    diagnoses: [{ id: "dx-1", code: "M54.2", description: "Cervicalgia", source: "Manual" }],
    charges: [],
    signed,
    signed_at: signed ? "2026-07-22T18:00:00Z" : "",
    created_at_record: "2026-07-22T17:00:00Z",
    updated_at_record: "2026-07-22T18:00:00Z",
    updated_at: "2026-07-22T18:00:00Z",
  };
}

function makeAppt(id: string, dateIso: string, type: string, status: string): AppointmentRowLite {
  return {
    id,
    workspace_id: WORKSPACE,
    patient_id: "pt-jane",
    patient_name: "Doe, Jane",
    date: dateIso,
    start_time: "10:00",
    end_time: "10:30",
    appointment_type: type,
    status,
    provider: "Dr. Mike",
    location_id: "loc-1",
    notes: "",
  } as unknown as AppointmentRowLite;
}

interface FixtureOpts {
  officeWrites?: boolean;
  referralWrites?: boolean;
  demoOnly?: boolean;
  demo?: boolean;
  encountersAccess?: "edit" | "view" | "none";
  failFirstPlanCas?: boolean;
  extraEncounters?: EncounterFullRow[];
  extraAppointments?: AppointmentRowLite[];
  initialPlans?: TreatmentPlansByPatient;
  npObjectiveTrim?: Record<string, unknown>;
  reexamObjectiveHtml?: string;
  macroLibrary?: unknown;
  regionMacroIds?: string[];
}

function buildFixture(opts: FixtureOpts = {}) {
  const patient = makePatient();
  const encounters: EncounterFullRow[] = [
    makeExamEncounter("enc-init", "07/22/2026", "PI New Patient", true),
    makeExamEncounter("enc-re1", "08/20/2026", "PI Re-Exam", true),
    makeExamEncounter("enc-re2", "09/23/2026", "PI Re-Exam", true),
    ...(opts.extraEncounters ?? []),
  ];

  if (opts.reexamObjectiveHtml) {
    const re1 = encounters.find((e) => e.id === "enc-re1")!;
    re1.soap = { ...re1.soap, objective: opts.reexamObjectiveHtml };
  }

  // Block 1: 07/23 (Thu), 07/27 (Mon), 07/29 (Wed), 07/30 (Thu), 08/03 (Mon - Canceled), 08/19 (Wed)
  // Block 2: 08/24 (Mon), 08/26 (Wed), 09/21 (Mon)
  // Block 3: 09/28 (Mon), 10/19 (Mon) -> Discharge 10/26 (Mon)
  const appointments: AppointmentRowLite[] = [
    makeAppt("ap-init", "2026-07-22", "PI New Patient", "Check Out"),
    makeAppt("ap-b1-1", "2026-07-23", "Personal Injury Office Visit", "Checked In"),
    makeAppt("ap-b1-2", "2026-07-27", "Personal Injury Office Visit", "Check In"),
    makeAppt("ap-b1-3", "2026-07-29", "Personal Injury Office Visit", "Check In"),
    makeAppt("ap-b1-4", "2026-07-30", "Personal Injury Office Visit", "Check In"),
    makeAppt("ap-b1-canc", "2026-08-03", "Personal Injury Office Visit", "Canceled"),
    makeAppt("ap-b1-5", "2026-08-19", "Personal Injury Office Visit", "Check In"),
    makeAppt("ap-re1", "2026-08-20", "PI Re-Exam", "Check Out"),
    makeAppt("ap-b2-1", "2026-08-24", "Personal Injury Office Visit", "Check In"),
    makeAppt("ap-b2-2", "2026-08-26", "Personal Injury Office Visit", "Check In"),
    makeAppt("ap-b2-3", "2026-09-21", "Personal Injury Office Visit", "Check In"),
    makeAppt("ap-re2", "2026-09-23", "PI Re-Exam", "Check Out"),
    makeAppt("ap-b3-1", "2026-09-28", "Personal Injury Office Visit", "Check In"),
    makeAppt("ap-b3-2", "2026-10-19", "Personal Injury Office Visit", "Check In"),
    makeAppt("ap-disch", "2026-10-26", "PI Discharge", "Check In"),
    ...(opts.extraAppointments ?? []),
  ];

  let plansBlob: TreatmentPlansByPatient = structuredClone(opts.initialPlans ?? {});
  let plansUpdatedAt: string | null = opts.initialPlans ? "2026-07-22T12:00:00Z" : null;
  let planCasFailuresRemaining = opts.failFirstPlanCas ? 1 : 0;
  let planWriteCalls = 0;

  const reader: McpReader = {
    async profile() {
      return { ok: true, data: null };
    },
    async memberRow() {
      return { ok: true, data: null };
    },
    async kv(_ws, keys) {
      const m = new Map<string, unknown>();
      for (const k of keys) {
        if (k === "casemate.macro-library.v1")
          m.set(k, opts.macroLibrary ?? (opts.npObjectiveTrim ? { ...MACRO_LIBRARY, saltDefaults: { npObjectiveTrim: opts.npObjectiveTrim } } : MACRO_LIBRARY));
        if (k === "casemate.billing-macros.v1") m.set(k, BILLING_LIBRARY);
        if (k === "casemate.price-schedules.v1") m.set(k, PRICE_SCHEDULES);
        if (k === STORAGE_KEY_TREATMENT_PLANS) m.set(k, plansBlob);
        if (k === STORAGE_KEY_TREATMENT_PLAN_SETTINGS) m.set(k, opts.regionMacroIds ? { ...TP_SETTINGS, regionMacroIds: opts.regionMacroIds } : TP_SETTINGS);
      }
      return { ok: true, data: m };
    },
    async patients() {
      return { ok: true, data: [patient] };
    },
    async appointments() {
      return { ok: true, data: appointments };
    },
    async encounters() {
      return { ok: true, data: [] };
    },
    async encounterCounts() {
      return { ok: true, data: new Map() };
    },
    async charges() {
      return { ok: true, data: [] };
    },
    async payments() {
      return { ok: true, data: [] };
    },
  } as unknown as McpReader;

  const encountersWriter: McpEncounterWriter = {
    async encountersForPatient(_ws, pid) {
      return { ok: true, data: encounters.filter((e) => e.patient_id === pid).map((e) => structuredClone(e)) };
    },
    async encounterById(_ws, id) {
      const found = encounters.find((e) => e.id === id) ?? null;
      return { ok: true, data: found ? structuredClone(found) : null };
    },
    async insertEncounter(row: EncounterInsertRow) {
      if (encounters.some((e) => e.id === row.id)) {
        return { ok: false, error: "duplicate id", conflict: true };
      }
      encounters.push({ ...structuredClone(row), updated_at: NOW.toISOString() });
      return { ok: true };
    },
    async updateEncounter(_ws, id, expectedUpdatedAt, patch) {
      const idx = encounters.findIndex((e) => e.id === id);
      if (idx === -1) return { ok: false, error: "not found" };
      const cur = encounters[idx];
      if (cur.signed || cur.updated_at !== expectedUpdatedAt) {
        return { ok: false, error: "changed or signed", conflict: true };
      }
      encounters[idx] = {
        ...cur,
        soap: patch.soap ?? cur.soap,
        macro_runs: patch.macro_runs ?? cur.macro_runs,
        charges: patch.charges ?? cur.charges,
        updated_at_record: patch.updated_at_record,
        updated_at: new Date(NOW.getTime() + 1000).toISOString(),
      };
      return { ok: true };
    },
    async treatmentPlansSnapshot() {
      return {
        ok: true,
        data: {
          value: plansUpdatedAt === null ? null : structuredClone(plansBlob),
          updatedAt: plansUpdatedAt,
        },
      };
    },
    async treatmentPlansReplace(_ws, expectedUpdatedAt, value) {
      planWriteCalls += 1;
      if (planCasFailuresRemaining > 0) {
        planCasFailuresRemaining -= 1;
        plansUpdatedAt = "2026-10-28T17:59:59Z";
        return { ok: false, error: "concurrent edit", conflict: true };
      }
      if (expectedUpdatedAt !== plansUpdatedAt) {
        return { ok: false, error: "stale updated_at", conflict: true };
      }
      plansBlob = structuredClone(value as TreatmentPlansByPatient);
      plansUpdatedAt = new Date(NOW.getTime() + planWriteCalls * 1000).toISOString();
      return { ok: true };
    },
  };

  const encAccess = opts.encountersAccess ?? "edit";
  const access =
    encAccess === "edit"
      ? buildAccess({ member: null })
      : buildAccess({
          member: { permissions: { role: "staff" } },
          moduleVisibility: null,
          adminAccessRow: {
            rolePages: { staff: { patients: "view", encounters: encAccess, billing: "none" } },
          },
          roleSettingsRow: null,
          patientPagePrefsRow: null,
        });

  const caller: McpCaller = {
    userId: "user-1",
    email: "mike@notegoat.test",
    label: "Dr. Mike",
    ownerId: "owner-1",
    workspaceId: WORKSPACE,
    demo: opts.demo ?? true,
    access,
    office: { doctorName: "Dr. Mike", officeName: "Test Spine" } as McpCaller["office"],
    timezone: "America/Los_Angeles",
    mainLocationId: "loc-1",
    closedStatuses: ["Closed"],
    reader,
    audit: { async write() {} },
    writer: {} as McpCaller["writer"],
    demoOnly: opts.demoOnly ?? false,
    confirmSecret: SECRET,
    referralWrites: opts.referralWrites ?? true,
    officeWrites: opts.officeWrites ?? true,
    referrals: NO_REFERRAL_WRITER,
    files: NO_FILE_WRITER,
    encounters: encountersWriter,
    clientId: "test-client",
  };

  return {
    caller,
    encounters,
    appointments,
    getPlans: () => plansBlob,
    getPlanWriteCalls: () => planWriteCalls,
  };
}

function okData(res: ToolResult): Record<string, unknown> {
  assert.equal(res.ok, true, res.ok ? "" : `Expected ok=true, got refusal: ${res.refusal}`);
  return res.data as Record<string, unknown>;
}

async function runTests() {
  let passed = 0;
  async function test(name: string, fn: () => Promise<void> | void) {
    resetRateLimits();
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  }

  console.log("Running mcp-treatment-plan.test.ts...");

  await test("1. goat_report_session_plan detects 3 visit blocks between exams (Checked In = attended, Canceled excluded) + catalog", async () => {
    const fx = buildFixture();
    const res = await runTool(reportSessionPlanTool, fx.caller, { patient: "Jane Doe" }, NOW);
    const data = okData(res);

    const blocks = data.treatment_plan_blocks as Array<Record<string, unknown>>;
    assert.equal(blocks.length, 3, "should detect 3 regular visit blocks");

    // Block 1: 07/23/2026 to 08/19/2026 (after 07/22 Initial Exam, before 08/20 Re-Exam)
    assert.equal(blocks[0].block_index, 1);
    assert.equal(blocks[0].start_date, "07/23/2026");
    assert.equal(blocks[0].end_date, "08/19/2026");
    assert.equal(blocks[0].after_exam_date, "07/22/2026");
    assert.equal(blocks[0].before_exam_date, "08/20/2026");
    assert.equal(blocks[0].source_encounter_id, "enc-init");
    assert.equal(blocks[0].visit_count, 5, "Canceled 08/03 visit must be excluded");
    assert.deepEqual(blocks[0].weekdays_present, ["Mon", "Wed", "Thu"]);
    const b1Visits = blocks[0].visit_dates as Array<Record<string, unknown>>;
    assert.equal(b1Visits[0].attended, true, "Checked In visit must count as attended");
    assert.equal(blocks[0].has_overlapping_plan, false);

    // Block 2: 08/24/2026 to 09/21/2026 (after 08/20 Re-Exam, before 09/23 Re-Exam)
    assert.equal(blocks[1].block_index, 2);
    assert.equal(blocks[1].start_date, "08/24/2026");
    assert.equal(blocks[1].end_date, "09/21/2026");
    assert.equal(blocks[1].source_encounter_id, "enc-re1");
    assert.deepEqual(blocks[1].weekdays_present, ["Mon", "Wed"]);

    // Block 3: 09/28/2026 to 10/19/2026 (after 09/23 Re-Exam, before 10/26 Discharge)
    assert.equal(blocks[2].block_index, 3);
    assert.equal(blocks[2].start_date, "09/28/2026");
    assert.equal(blocks[2].end_date, "10/19/2026");
    assert.equal(blocks[2].before_exam_date, "10/26/2026");
    assert.equal(blocks[2].source_encounter_id, "enc-re2");

    // Catalog includes exact regions, modalities, and plan_overrides_salt
    const catalog = data.treatment_plan_catalog as {
      plan_overrides_salt: boolean;
      regions: Array<{ name: string; modalities: string[] }>;
    };
    assert.equal(catalog.plan_overrides_salt, true);
    assert.deepEqual(
      catalog.regions.map((r) => r.name),
      ["Cervical", "Lumbar"],
    );
    assert.ok(catalog.regions[0].modalities.includes("ADJ (3-4)"));
    assert.ok(Array.isArray(data.existing_treatment_plans));
  });

  await test("2. goat_apply_treatment_plan validates dates, regions, modalities, and weekdays", async () => {
    const fx = buildFixture();

    // start_date > end_date
    const badDates = await runTool(
      applyTreatmentPlanTool,
      fx.caller,
      {
        patient: "Jane Doe",
        start_date: "08/19/2026",
        end_date: "07/23/2026",
        days: { Mon: [{ region: "Cervical", modalities: ["EMS"] }] },
      },
      NOW,
    );
    assert.equal(badDates.ok, false);
    assert.match(badDates.refusal, /must be on or before/);

    // Invalid region
    const badRegion = await runTool(
      applyTreatmentPlanTool,
      fx.caller,
      {
        patient: "Jane Doe",
        start_date: "07/23/2026",
        end_date: "08/19/2026",
        days: { Mon: [{ region: "Unicorn Wing", modalities: ["EMS"] }] },
      },
      NOW,
    );
    assert.equal(badRegion.ok, false);
    assert.match(badRegion.refusal, /Unrecognized body region/);
    assert.match(badRegion.refusal, /Cervical, Lumbar/);

    // Invalid modality
    const badMod = await runTool(
      applyTreatmentPlanTool,
      fx.caller,
      {
        patient: "Jane Doe",
        start_date: "07/23/2026",
        end_date: "08/19/2026",
        days: { Mon: [{ region: "Cervical", modalities: ["Laser Beam"] }] },
      },
      NOW,
    );
    assert.equal(badMod.ok, false);
    assert.match(badMod.refusal, /Unrecognized modality/);

    // Invalid weekday
    const badDay = await runTool(
      applyTreatmentPlanTool,
      fx.caller,
      {
        patient: "Jane Doe",
        start_date: "07/23/2026",
        end_date: "08/19/2026",
        days: { Funday: [{ region: "Cervical", modalities: ["EMS"] }] },
      },
      NOW,
    );
    assert.equal(badDay.ok, false);
    assert.match(badDay.refusal, /Unrecognized weekday/);
  });

  await test("3. goat_apply_treatment_plan supports copy_from_day/copy_to_days and dry-runs create/update/skip (never touching signed)", async () => {
    const signedVisit = makeExamEncounter("enc-signed-b1", "07/27/2026", "Personal Injury Office Visit", true);
    const openFutureVisit = makeExamEncounter("enc-open-fut", "10/30/2026", "Personal Injury Office Visit", false);
    const fx = buildFixture({
      extraEncounters: [signedVisit, openFutureVisit],
      extraAppointments: [
        makeAppt("ap-fri-out", "2026-07-31", "Personal Injury Office Visit", "Check In"), // Fri (not in Mon/Wed/Thu)
        makeAppt("ap-sched", "2026-08-05", "Personal Injury Office Visit", "Scheduled"), // Wed, not checked in
        makeAppt("ap-fut-open", "2026-10-30", "Personal Injury Office Visit", "Check In"), // Fri? Wait 10/30/2026 is Fri; let's use 10/29 Thu or add Fri
      ],
    });
    // Use 10/29/2026 (Thu) for open future visit so it matches Mon/Wed/Thu
    fx.encounters[fx.encounters.length - 1].encounter_date = "10/29/2026";
    fx.appointments[fx.appointments.length - 1].date = "2026-10-29";

    const prevRes = await runTool(
      applyTreatmentPlanTool,
      fx.caller,
      {
        patient: "Jane Doe",
        start_date: "07/23/2026",
        end_date: "10/29/2026",
        days: {
          Mon: [
            { region: "Cervical", modalities: ["ADJ (3-4)", "EMS"] },
            { region: "Lumbar", modalities: ["IST"] },
          ],
        },
        copy_from_day: "Mon",
        copy_to_days: ["Wed", "Thu"],
      },
      NOW,
    );
    const preview = okData(prevRes);
    assert.equal(preview.preview, true);
    assert.equal(preview.saved, false);
    assert.equal(fx.getPlanWriteCalls(), 0, "preview must not write anything");

    // Mon copied to Wed & Thu
    const tp = preview.treatment_plan as { days: Record<string, unknown[]> };
    assert.ok(tp.days.Mon && tp.days.Wed && tp.days.Thu, "Mon should be copied to Wed & Thu");

    const summary = preview.fill_summary as {
      visits_to_create: Array<Record<string, unknown>>;
      visits_to_update: Array<Record<string, unknown>>;
      visits_skipped: Array<Record<string, unknown>>;
    };

    // Signed 07/27 must be skipped with already_signed
    const skipSigned = summary.visits_skipped.find((v) => v.date === "07/27/2026");
    assert.ok(skipSigned, "signed 07/27 must be in visits_skipped");
    assert.equal(skipSigned.reason_code, "already_signed");

    // Fri 07/31 must be skipped with outside_plan_weekdays
    const skipFri = summary.visits_skipped.find((v) => v.date === "07/31/2026");
    assert.ok(skipFri);
    assert.equal(skipFri.reason_code, "outside_plan_weekdays");

    // Scheduled 08/05 must be skipped with not_checked_in
    const skipSched = summary.visits_skipped.find((v) => v.date === "08/05/2026");
    assert.ok(skipSched);
    assert.equal(skipSched.reason_code, "not_checked_in");

    // Canceled 08/03 must be skipped with canceled_or_no_show
    const skipCanc = summary.visits_skipped.find((v) => v.date === "08/03/2026");
    assert.ok(skipCanc);
    assert.equal(skipCanc.reason_code, "canceled_or_no_show");

    // Re-Exam 08/20 must be skipped with not_eligible_visit_type
    const skipExam = summary.visits_skipped.find((v) => v.date === "08/20/2026");
    assert.ok(skipExam);
    assert.equal(skipExam.reason_code, "not_eligible_visit_type");

    // Open future 10/29 (Thu) must be in visits_to_update
    assert.ok(summary.visits_to_update.some((v) => v.date === "10/29/2026"));

    // Eligible checked-in visits with no note must be in visits_to_create
    assert.ok(summary.visits_to_create.some((v) => v.date === "07/23/2026"));
    assert.ok(summary.visits_to_create.some((v) => v.date === "07/29/2026"));
  });

  await test("4. goat_confirm_apply_treatment_plan saves with CAS retry, creates/fills unsigned encounters with exact Plan + CPT charges, and is idempotent", async () => {
    const fx = buildFixture({ failFirstPlanCas: true });

    const prevRes = await runTool(
      applyTreatmentPlanTool,
      fx.caller,
      {
        patient: "Jane Doe",
        start_date: "07/23/2026",
        end_date: "08/19/2026",
        days: {
          Mon: [
            { region: "Cervical", modalities: ["ADJ (3-4)", "EMS"] },
            { region: "Lumbar", modalities: ["IST"] },
          ],
        },
        copy_from_day: "Mon",
        copy_to_days: ["Wed", "Thu"],
      },
      NOW,
    );
    const preview = okData(prevRes);
    const token = preview.confirm_token as string;
    const beforeCount = fx.encounters.length;

    // Confirm: CAS fails once, retries and succeeds!
    const confRes = await runTool(
      confirmApplyTreatmentPlanTool,
      fx.caller,
      { confirm_token: token },
      NOW,
    );
    const confirmed = okData(confRes);
    assert.equal(confirmed.saved, true);
    assert.equal(confirmed.already_saved, false);
    assert.equal(fx.getPlanWriteCalls(), 2, "should retry once after CAS conflict");

    // Plan persisted in casemate.treatment-plans.v1
    const savedPlans = fx.getPlans()["pt-jane"] ?? [];
    assert.equal(savedPlans.length, 1);
    assert.equal(savedPlans[0].id, confirmed.plan_id);
    assert.equal(savedPlans[0].startDate, "07/23/2026");
    assert.equal(savedPlans[0].endDate, "08/19/2026");

    // 5 regular office visits created (07/23, 07/27, 07/29, 07/30, 08/19; Canceled 08/03 skipped)
    const created = confirmed.created_encounters as Array<Record<string, unknown>>;
    assert.equal(created.length, 5);
    assert.equal(fx.encounters.length, beforeCount + 5);

    const firstNew = fx.encounters.find((e) => e.id === created[0].encounter_id);
    assert.ok(firstNew);
    assert.equal(firstNew.signed, false, "MCP-filled encounters must remain unsigned for review");
    assert.match(firstNew.soap.subjective, /Subjective findings from PI New Patient/);
    assert.match(firstNew.soap.plan, /Cervical Spine:/);
    assert.match(firstNew.soap.plan, /ADJ \(3-4\)/);
    assert.match(firstNew.soap.plan, /Lumbar Spine:/);
    assert.match(firstNew.soap.plan, /IST/);

    // Verify linked CPT charges & effective-date 2026 Price Schedule pricing (98941 -> $95, 97014 -> $50, 97012 -> $35 default)
    const byCode = new Map(firstNew.charges.map((c) => [c.procedureCode, c]));
    assert.equal(byCode.get("98941")?.unitPrice, 95, "should use 2026 Price Schedule rate for 98941");
    assert.equal(byCode.get("97014")?.unitPrice, 50, "should use 2026 Price Schedule rate for 97014");
    assert.equal(byCode.get("97012")?.unitPrice, 35, "should fall back to macro option price for 97012");

    // Idempotent retry: confirming the exact same token again returns already_saved=true without duplicating
    const retryRes = await runTool(
      confirmApplyTreatmentPlanTool,
      fx.caller,
      { confirm_token: token },
      NOW,
    );
    const retried = okData(retryRes);
    assert.equal(retried.already_saved, true);
    assert.equal((fx.getPlans()["pt-jane"] ?? []).length, 1);
    assert.equal(fx.encounters.length, beforeCount + 5);
  });

  await test("5. confirm_token rejects tampering, expiry, wrong user, and stale state", async () => {
    const fx = buildFixture();
    const prevRes = await runTool(
      applyTreatmentPlanTool,
      fx.caller,
      {
        patient: "Jane Doe",
        start_date: "07/23/2026",
        end_date: "08/19/2026",
        days: { Mon: { regions: ["Cervical"], modalities: ["EMS"] } },
      },
      NOW,
    );
    const token = okData(prevRes).confirm_token as string;

    // Tampered token
    const tampered = await runTool(
      confirmApplyTreatmentPlanTool,
      fx.caller,
      { confirm_token: token.slice(0, -3) + "xxx" },
      NOW,
    );
    assert.equal(tampered.ok, false);

    // Expired token
    const expired = await runTool(
      confirmApplyTreatmentPlanTool,
      fx.caller,
      { confirm_token: token },
      new Date(NOW.getTime() + CONFIRM_TTL_MS + 1000),
    );
    assert.equal(expired.ok, false);
    assert.match(expired.refusal, /expired/i);

    // Wrong user
    const otherUser = { ...fx.caller, userId: "user-other" };
    const wrongUser = await runTool(
      confirmApplyTreatmentPlanTool,
      otherUser,
      { confirm_token: token },
      NOW,
    );
    assert.equal(wrongUser.ok, false);

    // Stale state: source encounter updated after preview
    fx.encounters[0].updated_at = "2026-10-28T18:05:00Z";
    const stale = await runTool(
      confirmApplyTreatmentPlanTool,
      fx.caller,
      { confirm_token: token },
      NOW,
    );
    assert.equal(stale.ok, false);
    assert.match(stale.refusal, /changed since the preview/i);
    assert.equal(fx.getPlanWriteCalls(), 0);
  });

  await test("6. Write-switch, Demo-only, role gates, and server registration are enforced", async () => {
    const readOnly = registeredTools({ writesEnabled: false, referralWrites: false }).map((t) => t.name);
    for (const t of TREATMENT_PLAN_WRITE_TOOLS) {
      assert.ok(!readOnly.includes(t.name), `${t.name} must not appear when referralWrites is off`);
    }
    const withRef = registeredTools({ writesEnabled: false, referralWrites: true }).map((t) => t.name);
    for (const t of TREATMENT_PLAN_WRITE_TOOLS) {
      assert.ok(withRef.includes(t.name), `${t.name} must appear when referralWrites is on`);
    }
    assert.match(mcpInstructions(false, true), /goat_apply_treatment_plan/);

    const baseArgs = {
      patient: "Jane Doe",
      start_date: "07/23/2026",
      end_date: "08/19/2026",
      days: { Mon: [{ region: "Cervical", modalities: ["EMS"] }] },
    };

    // G.O.A.T.+ Write switch off
    const fxOff = buildFixture({ officeWrites: false });
    const rOff = await runTool(applyTreatmentPlanTool, fxOff.caller, baseArgs, NOW);
    assert.equal(rOff.ok, false);
    assert.match(rOff.refusal, /G.O.A.T.+ Write/);

    // Demo-only on non-demo office
    const fxDemo = buildFixture({ demoOnly: true, demo: false });
    const rDemo = await runTool(applyTreatmentPlanTool, fxDemo.caller, baseArgs, NOW);
    assert.equal(rDemo.ok, false);
    assert.match(rDemo.refusal, /Demo Office/);

    // View-only encounters role
    const fxRole = buildFixture({ encountersAccess: "view" });
    const rRole = await runTool(applyTreatmentPlanTool, fxRole.caller, baseArgs, NOW);
    assert.equal(rRole.ok, false);
    assert.match(rRole.refusal, /can't edit Encounters/);
  });


  await test("7. goat_confirm_apply_treatment_plan filling Office Visits from a Re-Exam applies Copy SOAP's Objective filter (Musculature + Ankle ROM, no Neuro/ROM/Ortho)", async () => {
    const trim = {
      enabled: true,
      keep: { musculature: true, rom: true, ortho: false, neuro: false, exam: false, vitals: false },
      romOnlyIfNoMusculature: true,
      copyLeavesOutHistory: true,
    };
    const args = {
      patient: "Jane Doe",
      start_date: "08/21/2026",
      end_date: "09/22/2026",
      source_encounter_id: "enc-re1",
      days: { Mon: [{ region: "Cervical", modalities: ["ADJ (3-4)"] }], Wed: [{ region: "Cervical", modalities: ["ADJ (3-4)"] }] },
    };
    const plain = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ");
    const fx = buildFixture({ npObjectiveTrim: trim, reexamObjectiveHtml: REEXAM_OBJECTIVE_HTML });
    const preview = okData(await runTool(applyTreatmentPlanTool, fx.caller, args, NOW));
    const confirmed = okData(await runTool(confirmApplyTreatmentPlanTool, fx.caller, { confirm_token: preview.confirm_token as string }, NOW));
    const created = confirmed.created_encounters as Array<Record<string, unknown>>;
    assert.equal(created.length, 3, "08/24, 08/26, 09/21 created");
    for (const c of created) {
      const enc = fx.encounters.find((e) => e.id === c.encounter_id)!;
      const t = plain(enc.soap.objective);
      assert.match(t, /Cervical Musculature/, enc.encounter_date + " keeps Cervical Musculature");
      assert.match(t, /Thoracic Musculature/, enc.encounter_date + " keeps Thoracic Musculature");
      assert.match(t, /Ankle Range of Motion/, enc.encounter_date + " keeps Ankle ROM");
      assert.doesNotMatch(t, /Neurological|Cervical Range of Motion|Orthopedic Assessment|Drawer/i, enc.encounter_date + " strips Neuro/ROM/Ortho");
      assert.match(enc.soap.plan, /Cervical Spine:/, "Plan still comes from the treatment plan");
    }

    // Office setting off: full Objective copied, same as Copy SOAP with the setting off.
    const fxOff = buildFixture({ reexamObjectiveHtml: REEXAM_OBJECTIVE_HTML });
    const prevOff = okData(await runTool(applyTreatmentPlanTool, fxOff.caller, args, NOW));
    const confOff = okData(await runTool(confirmApplyTreatmentPlanTool, fxOff.caller, { confirm_token: prevOff.confirm_token as string }, NOW));
    const firstOff = fxOff.encounters.find((e) => e.id === (confOff.created_encounters as Array<Record<string, unknown>>)[0].encounter_id)!;
    assert.match(plain(firstOff.soap.objective), /Neurological Assessment/);
  });

  await test("8. TREAT-07 / TREAT-08: generic ADJ and TPT are auto-resolved in preview and saved the same way", async () => {
    const options = ["ADJ (1-2)", "ADJ (3-4)", "ADJ (Extremity)", "TPT", "TPT w/CMT", "Manual Traction", "Manual Traction w/CMT", "EMS"];
    const codes: Record<string, string> = { "ADJ (1-2)": "98940", "ADJ (3-4)": "98941", "ADJ (Extremity)": "98943", EMS: "97014" };
    const names = ["Cervical", "Lumbar", "Hip", "Knee"];
    const macroLibrary = {
      folders: MACRO_LIBRARY.folders,
      templates: names.map((name) => ({
        id: "mac-" + name.toLowerCase(),
        section: "plan",
        folderId: "fld-plan",
        buttonName: name,
        active: true,
        body: `<p>${name}: [[tx]]</p>`,
        questions: [{
          id: "tx", key: "treatments", label: "Treatments Performed", type: "multi", options, linksCharges: true,
          optionCharges: Object.fromEntries(options.map((o) => [o, { procedureCode: codes[o] ?? "97140", name: o, unitPrice: 50 }])),
        }],
      })),
    };
    const fx = buildFixture({ macroLibrary, regionMacroIds: macroLibrary.templates.map((t) => t.id) });
    const preview = okData(await runTool(applyTreatmentPlanTool, fx.caller, {
      patient: "Jane Doe",
      start_date: "07/23/2026",
      end_date: "08/19/2026",
      days: {
        Mon: { regions: ["Cervical", "Lumbar", "Hip"], modalities: ["ADJ", "TPT"] },
        Wed: [
          { region: "Cervical", modalities: ["Adjustment", "Manual Traction"] },
          { region: "Hip", modalities: ["Chiropractic Adjustment"] },
          { region: "Knee", modalities: ["adj", "TPT"] },
          { region: "Lumbar", modalities: ["TPT", "Manual Traction"] },
        ],
      },
      copy_from_day: "Mon",
      copy_to_days: ["Thu"],
    }, NOW));
    const days = (preview.treatment_plan as { days: Record<string, Array<{ region: string; modalities: string[] }>> }).days;
    const of = (d: string) => Object.fromEntries(days[d].map((r) => [r.region, r.modalities]));
    const mon = { Cervical: ["ADJ (3-4)", "TPT w/CMT"], Lumbar: ["ADJ (3-4)", "TPT w/CMT"], Hip: ["ADJ (3-4)", "TPT w/CMT"] };
    assert.deepEqual(of("Mon"), mon);
    assert.deepEqual(of("Thu"), mon);
    assert.deepEqual(of("Wed"), {
      Cervical: ["ADJ (1-2)", "Manual Traction w/CMT"],
      Hip: ["ADJ (1-2)"],
      Knee: ["ADJ (Extremity)", "TPT w/CMT"],
      Lumbar: ["TPT", "Manual Traction"],
    });
    const rules = new Set((preview.auto_treatment_rules as Array<{ rule: string }>).map((c) => c.rule));
    assert.deepEqual([...rules].sort(), ["TREAT-07", "TREAT-08"]);

    const confirmed = okData(await runTool(confirmApplyTreatmentPlanTool, fx.caller, { confirm_token: preview.confirm_token as string }, NOW));
    const saved = fx.getPlans()["pt-jane"][0];
    assert.deepEqual(saved.days[1].map((r) => r.treatments), Object.values(mon));
    const created = (confirmed.created_encounters as Array<{ encounter_id: string }>).map((c) => fx.encounters.find((e) => e.id === c.encounter_id)!);
    assert.ok(created.some((e) => /ADJ \(3-4\)/.test(e.soap.plan) && /TPT w\/CMT/.test(e.soap.plan)));
    assert.ok(created.some((e) => /ADJ \(Extremity\)/.test(e.soap.plan) && /Manual Traction w\/CMT/.test(e.soap.plan)));
    assert.match(mcpInstructions(true, true), /pass a plain 'ADJ' as the modality/);
  });

  await test("9. TREAT-09: restricted groups are refused on the same region and day; different regions and days are allowed", async () => {
    const options = ["Shockwave", "EMS", "Ultrasound", "LLLT", "Infrared", "IST"];
    const macroLibrary = {
      folders: MACRO_LIBRARY.folders,
      templates: ["Cervical", "Thoracic", "Lumbar", "Shoulder"].map((name) => ({
        id: "mac-" + name.toLowerCase(),
        section: "plan",
        folderId: "fld-plan",
        buttonName: name,
        active: true,
        body: "<p>" + name + ": [[tx]]</p>",
        questions: [
          ...(name === "Shoulder" ? [{ id: "left_right", key: "left_right", label: "Left/Right", type: "single", options: ["Left", "Right", "Bilateral"], linksCharges: false }] : []),
          {
            id: "tx", key: "treatments", label: "Treatments Performed", type: "multi", options, linksCharges: true,
            optionCharges: Object.fromEntries(options.map((o) => [o, { procedureCode: "97000", name: o, unitPrice: 50 }])),
          },
        ],
      })),
    };
    const fx = buildFixture({ macroLibrary, regionMacroIds: macroLibrary.templates.map((t) => t.id) });
    const preview = (days: Record<string, unknown>) =>
      runTool(applyTreatmentPlanTool, fx.caller, { patient: "Jane Doe", start_date: "07/23/2026", end_date: "08/19/2026", days }, NOW);

    for (const [a, b] of [["Shockwave", "EMS"], ["Ultrasound", "EMS"], ["Ultrasound", "Shockwave"], ["LLLT", "Infrared"]]) {
      const sameRegion = await preview({ Mon: [{ region: "Cervical", modalities: [a, b] }] });
      assert.equal(sameRegion.ok, false, a + " + " + b);
      if (!sameRegion.ok) {
        assert.ok(sameRegion.refusal.startsWith("Monday has "), sameRegion.refusal);
        assert.ok(sameRegion.refusal.includes(a + " on Cervical") && sameRegion.refusal.includes(b + " on Cervical"), sameRegion.refusal);
        assert.match(sameRegion.refusal, /TREAT-09.*Nothing was saved/);
      }
      okData(await preview({ Wed: [{ region: "Cervical", modalities: [a] }, { region: "Lumbar", modalities: [b] }] }));
      okData(await preview({ Mon: [{ region: "Cervical", modalities: [a] }], Tue: [{ region: "Cervical", modalities: [b] }] }));
      const shorthand = await preview({ Thu: { regions: ["Cervical", "Lumbar"], modalities: [a, b] } });
      assert.equal(shorthand.ok, false);
    }
    const allThree = await preview({ Mon: [{ region: "Cervical", modalities: ["Shockwave", "EMS", "Ultrasound"] }] });
    assert.equal(allThree.ok, false);
    okData(await preview({ Mon: [
      { region: "Shoulder", modalities: ["Shockwave"], answers: { left_right: ["Right"] } },
      { region: "Shoulder", modalities: ["EMS"], answers: { left_right: ["Left"] } },
    ] }));
    const bilateral = await preview({ Mon: [
      { region: "Shoulder", modalities: ["Shockwave"], answers: { left_right: ["Right"] } },
      { region: "Shoulder", modalities: ["EMS"], answers: { left_right: ["Bilateral"] } },
    ] });
    assert.equal(bilateral.ok, false);
    if (!bilateral.ok) assert.match(bilateral.refusal, /Monday has Shockwave on Right Shoulder and EMS on Shoulder.*TREAT-09/);
    assert.equal(fx.getPlanWriteCalls(), 0);

    const split = okData(await preview({
      Mon: [
        { region: "Shoulder", modalities: ["Shockwave"], answers: { left_right: ["Right"] } },
        { region: "Cervical", modalities: ["EMS"] },
        { region: "Lumbar", modalities: ["Ultrasound"] },
      ],
      Tue: [{ region: "Cervical", modalities: ["LLLT", "EMS"] }],
      Wed: [{ region: "Cervical", modalities: ["Shockwave", "IST"] }],
      Thu: [{ region: "Cervical", modalities: ["LLLT"] }, { region: "Lumbar", modalities: ["Infrared"] }],
      Fri: [{ region: "Cervical", modalities: ["EMS"] }],
    }));
    const confirmed = okData(await runTool(confirmApplyTreatmentPlanTool, fx.caller, { confirm_token: split.confirm_token as string }, NOW));
    assert.equal(confirmed.saved, true);
  });

  console.log(`All ${passed} mcp-treatment-plan tests passed!`);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
