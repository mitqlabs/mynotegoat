/** X-Ray reviews (xray_reviews) in goat_advance_report_phase / goat_confirm_advance_report_phase. */
import assert from "node:assert/strict";
import {
  applyObjectiveRomUpdates,
  extractObjectiveOrthopedic,
  extractObjectiveRom,
} from "../../src/lib/encounter-copy-forward";
import { findRomMeasuresInHtml, matchRomMeasure } from "../../src/lib/objective-rom-html";
import { analyzeMriFindings } from "../../src/lib/mcp/diagnosis-rules";
import { buildAccess } from "../../src/lib/mcp/access";
import type { EncounterFullRow, EncounterInsertRow, McpEncounterWriter } from "../../src/lib/mcp/encounter-writer";
import type { AppointmentRowLite, McpReader, PatientRowLite } from "../../src/lib/mcp/reader";
import type { McpCaller } from "../../src/lib/mcp/session";
import { NO_REFERRAL_WRITER } from "../../src/lib/mcp/referral-writer";
import { CASE_TOOLS } from "../../src/lib/mcp/tools/case-tools";
import { OFFICE_TOOLS } from "../../src/lib/mcp/tools/office-tools";
import {
  applyMriReviewedTool,
  confirmApplyMriReviewedTool,
  confirmCopyForwardReexamTool,
  copyForwardReexamTool,
  reportSessionPlanTool,
  updateReexamFindingsTool,
} from "../../src/lib/mcp/tools/report-fast-path-tools";
import {
  advanceReportPhaseTool,
  confirmAdvanceReportPhaseTool,
} from "../../src/lib/mcp/tools/advance-report-phase-tools";
import type { ToolDef, ToolResult } from "../../src/lib/mcp/tools/shared";

const WORKSPACE = "ws-tits-test";
const SECRET = "test-secret-key-for-hmac-32-bytes-minimum";
const NOW = new Date("2026-10-01T18:00:00Z");

const tests: Array<{ name: string; fn: () => Promise<void> | void }> = [];
function test(name: string, fn: () => Promise<void> | void) {
  tests.push({ name, fn });
}

async function runTool(tool: ToolDef, caller: McpCaller, args: Record<string, unknown>): Promise<ToolResult> {
  const parsed = tool.input.safeParse(args);
  assert.equal(parsed.success, true, `Schema error on ${tool.name}: ${!parsed.success ? parsed.error.message : ""}`);
  return tool.run(caller, parsed.data as Record<string, unknown>, NOW);
}

function unwrapData(res: ToolResult): Record<string, unknown> {
  assert.equal(res.ok, true, res.ok ? "" : `Tool failed: ${res.refusal}`);
  return (res as { ok: true; data: Record<string, unknown> }).data;
}

// ============================================================================
// 1. Bilateral Extremity ROM Side-Tracking (all 5 extremities)
// ============================================================================

const EXTREMITY_CASES = [
  { label: "Knee", heading: "Knee Exam", romHeading: "Knee Range of Motion", motion: "Flexion", normal: 135, rInit: 110, lInit: 105, rNext: 120, lNext: 115 },
  { label: "Shoulder", heading: "Shoulder Exam", romHeading: "Shoulder Range of Motion", motion: "Abduction", normal: 180, rInit: 120, lInit: 130, rNext: 145, lNext: 155 },
  { label: "Elbow", heading: "Elbow Exam", romHeading: "Elbow Range of Motion", motion: "Flexion", normal: 150, rInit: 125, lInit: 130, rNext: 135, lNext: 140 },
  { label: "Wrist", heading: "Wrist/Hand Exam", romHeading: "Wrist Range of Motion", motion: "Flexion", normal: 80, rInit: 50, lInit: 55, rNext: 65, lNext: 70 },
  { label: "Ankle", heading: "Ankle/Foot Exam", romHeading: "Ankle Range of Motion", motion: "Dorsiflexion", normal: 20, rInit: 10, lInit: 12, rNext: 15, lNext: 18 },
];

for (const ex of EXTREMITY_CASES) {
  test(`bilateral ROM side-tracking: ${ex.label} (Right & Left with unsided child ROM headings)`, () => {
    const html = [
      `<p><strong>${ex.heading}- Right</strong></p>`,
      `<p><strong>${ex.romHeading}</strong></p>`,
      `<p>${ex.motion}: ${ex.rInit}° / ${ex.normal}° (decreased, with pain)</p>`,
      `<p><strong>${ex.heading}- Left</strong></p>`,
      `<p><strong>${ex.romHeading}</strong></p>`,
      `<p>${ex.motion}: ${ex.lInit}° / ${ex.normal}° (decreased, with pain)</p>`,
    ].join("");

    // Extraction preserves side labels on both sides
    const extracted = extractObjectiveRom(html);
    const rightRow = extracted.find((r) => new RegExp(`Right.*${ex.label}`, "i").test(r.region));
    const leftRow = extracted.find((r) => new RegExp(`Left.*${ex.label}`, "i").test(r.region));
    assert.ok(rightRow, `Missing Right ${ex.label} in previous_rom: ${JSON.stringify(extracted)}`);
    assert.ok(leftRow, `Missing Left ${ex.label} in previous_rom: ${JSON.stringify(extracted)}`);
    assert.equal(rightRow!.measures[0]?.degrees, ex.rInit);
    assert.equal(leftRow!.measures[0]?.degrees, ex.lInit);

    // Updating Right and Left independently modifies ONLY the intended side
    const upd = applyObjectiveRomUpdates(html, [
      { region: `Right ${ex.label}`, movement: ex.motion, degrees: ex.rNext, quality: "mildly decreased", pain: "with pain" },
      { region: `Left ${ex.label}`, movement: ex.motion, degrees: ex.lNext, quality: "mildly decreased", pain: "without pain" },
    ]);
    assert.equal(upd.changedCount, 2);
    const after = extractObjectiveRom(upd.html);
    assert.equal(after.find((r) => new RegExp(`Right.*${ex.label}`, "i").test(r.region))?.measures[0]?.degrees, ex.rNext);
    assert.equal(after.find((r) => new RegExp(`Left.*${ex.label}`, "i").test(r.region))?.measures[0]?.degrees, ex.lNext);
  });
}

test("matchRomMeasure: returns ambiguous when side is requested and multiple unsided matches exist", () => {
  const html = [
    "<p><strong>Knee Range of Motion</strong></p>",
    "<p>Flexion: 110° / 135° (decreased)</p>",
    "<p><strong>Knee Range of Motion</strong></p>",
    "<p>Flexion: 105° / 135° (decreased)</p>",
  ].join("");
  const found = findRomMeasuresInHtml(html);
  const res = matchRomMeasure(found.measures, { region: "Right Knee", movement: "Flexion" });
  assert.equal("ambiguous" in res && res.ambiguous, true);
});

// ============================================================================
// 2. Ortho Parser & MRI Decimal Disc-Size Regex
// ============================================================================

test("extractObjectiveOrthopedic: skips explanation sentences (23 real tests = 23, not 46)", () => {
  const lines: string[] = ["<p><strong>Cervical Orthopedic Tests</strong></p>"];
  for (let i = 1; i <= 23; i++) {
    lines.push(`<p>Ortho Test ${i}: Positive bilaterally. Positive findings may indicate nerve root compression or facet irritation.</p>`);
  }
  const testsFound = extractObjectiveOrthopedic(lines.join(""));
  assert.equal(testsFound.length, 23, `Expected 23 tests, got ${testsFound.length}`);
});

test("analyzeMriFindings: preserves decimal MRI disc sizes (2.8 mm, 2.7 mm, 3.8 mm)", () => {
  const mriText = [
    "IMPRESSION:",
    "1. At C4-C5, there is a 2.8 mm central disc protrusion indenting the ventral thecal sac.",
    "2. At C5-C6, there is a 2.7 mm broad-based disc herniation with mild neural foraminal narrowing.",
    "3. At L4-L5, there is a 3.8 mm posterior disc extrusion with nerve root impingement.",
  ].join("\n");
  const analysis = analyzeMriFindings([{ regions: ["Cervical Spine", "Lumbar Spine"], findings: mriText }]);
  const allEvidence = [...analysis.cervical.discQuotes, ...analysis.lumbar.discQuotes].join(" | ");
  assert.match(allEvidence, /2\.8\s*mm/i, `Lost 2.8 mm in: ${allEvidence}`);
  assert.match(allEvidence, /2\.7\s*mm/i, `Lost 2.7 mm in: ${allEvidence}`);
  assert.match(allEvidence, /3\.8\s*mm/i, `Lost 3.8 mm in: ${allEvidence}`);
});

// ============================================================================
// Shared Mock Office Store for MCP Tool Tests
// ============================================================================

const MACROS = [
  {
    id: "m-subj-cerv",
    section: "subjective",
    buttonName: "Cervical Spine",
    active: true,
    body: "Neck pain is {{pain}} and occurs {{frequency}}.",
    questions: [
      { id: "pain", label: "Pain", options: ["1/10", "3/10", "5/10", "7/10"], multiSelect: false },
      { id: "frequency", label: "Frequency", options: ["Intermittent", "Frequent", "Constant"], multiSelect: false },
    ],
  },
  {
    id: "m-ass-xray",
    section: "assessment",
    buttonName: "X-Ray Imaging Necessary",
    active: true,
    body: "X-Ray Imaging Necessary. Ordering the following x-rays: cervical spine.",
    questions: [],
  },
  {
    id: "m-ass-mri",
    section: "assessment",
    buttonName: "MRI Necessary",
    active: true,
    body: "MRI Necessary for {{regions}}.",
    questions: [{ id: "regions", label: "MRI Regions", options: ["Cervical Spine", "Lumbar Spine", "Right Knee"], multiSelect: true }],
  },
  {
    id: "m-ass-cont",
    section: "assessment",
    buttonName: "Continue Conservative Care",
    active: true,
    body: "Progress slow but steady. Continue conservative care.",
    questions: [],
  },
  {
    id: "m-ass-progress",
    section: "assessment",
    buttonName: "Progress",
    active: true,
    body: "Patient is progressing as expected.",
    questions: [],
  },
  {
    id: "m-ass-mri-rev",
    section: "assessment",
    buttonName: "MRIs Reviewed",
    active: true,
    body: "MRI of the [[regions]] completed on [[mri_date]] was reviewed with the patient today.",
    questions: [
      { id: "mri_date", label: "MRI Date", options: [], dateInput: true, dateFillFrom: "mri_done" },
      { id: "regions", label: "Regions", options: ["Cervical Spine", "Lumbar Spine", "Right Knee"], multiSelect: true },
    ],
  },
  {
    id: "m-ass-xray-rev",
    section: "assessment",
    buttonName: "X-Ray Review",
    active: true,
    body: "<blockquote><strong><u>Radiological Exam<br></u></strong>I have reviewed the x-ray reports of the [[x_ray_review]]&nbsp;taken on [[date_of_xray]]&nbsp;with the patient.</blockquote>",
    questions: [
      { id: "x_ray_review", label: "X-Ray Review:", options: ["cervical spine", "thoracic spine", "lumbar spine", "chest", "right knee", "left knee"], multiSelect: true },
      { id: "date_of_xray", label: "Date of Xray", options: [], dateInput: true, multiSelect: false, dateFillFrom: "xrayCompleted" },
    ],
  },
  {
    id: "m-plan-done",
    section: "plan",
    buttonName: "Completed Treatment",
    active: true,
    body: "{{MR_MRS_MS_LAST_NAME}} has completed their course of treatment and is discharged today.",
    questions: [],
  },
  {
    id: "m-plan-cmt",
    section: "plan",
    buttonName: "Chiropractic Manipulation 3-4",
    active: true,
    body: "<p><strong>Cervical Plan:</strong> [[treatments]] performed.</p>",
    questions: [
      {
        id: "treatments",
        label: "Treatments Performed",
        options: ["CMT 3-4"],
        multiSelect: true,
        linksCharges: true,
        optionCharges: { "CMT 3-4": { name: "CMT 3-4", procedureCode: "98941", unitPrice: 95 } },
      },
    ],
  },
];

interface MockEnv {
  caller: McpCaller;
  encounters: EncounterFullRow[];
  appointments: AppointmentRowLite[];
  kv: Map<string, unknown>;
  fullPatientsCalls: number;
}

function makeEnv(opts?: { mriSentDate?: string }): MockEnv {
  const patient: PatientRowLite = {
    id: "pt-solis",
    full_name: "Solis, Erick",
    dob: "04/12/1988",
    sex: "Male",
    phone: "(555) 111-2222",
    email: "erick@example.test",
    address: "123 Main St",
    attorney: "Law Office",
    case_status: "Active",
    date_of_loss: "07/01/2026",
    matrix: { initialExam: "07/05/2026", reExam1: "08/05/2026", reExam2: "09/05/2026" },
    alerts: null,
    is_cash_patient: false,
    location_id: "loc-1",
    related_cases: null,
    specialist_referrals: [],
    xray_referrals: [{ center: "X-Ray Center", regions: ["Cervical", "Lumbar"], doneDate: "07/29/2026" }],
    mri_referrals: opts?.mriSentDate
      ? [{ center: "Open MRI", regions: ["Cervical Spine", "Right Knee"], sentDate: opts.mriSentDate, doneDate: "08/10/2026" }]
      : [{ center: "Open MRI", regions: ["Cervical Spine", "Right Knee"], sentDate: "07/20/2026", doneDate: "08/10/2026" }],
  } as unknown as PatientRowLite;

  const initialExam: EncounterFullRow = {
    id: "enc-ie",
    workspace_id: WORKSPACE,
    patient_id: patient.id,
    patient_name: patient.full_name,
    provider: "Dr. Mike",
    appointment_type: "Personal Injury New Patient",
    encounter_date: "07/05/2026",
    start_time: "09:00",
    soap: {
      subjective: "<p>Neck pain is 7/10 and occurs Constant.</p>",
      objective: [
        "<p><strong>Knee Exam- Right</strong></p>",
        "<p><strong>Knee Range of Motion</strong></p>",
        "<p>Flexion: 100° / 135° (decreased, with pain)</p>",
        "<p><strong>Knee Exam- Left</strong></p>",
        "<p><strong>Knee Range of Motion</strong></p>",
        "<p>Flexion: 105° / 135° (decreased, with pain)</p>",
      ].join(""),
      assessment: "<p>X-Ray Imaging Necessary. Ordering the following x-rays: cervical spine.</p>",
      plan: "<p>An evaluation and examination was performed today with a comprehensive array of medical modalities.</p>",
    },
    macro_runs: [],
    diagnoses: [{ id: "dx-1", code: "S13.4XXA", description: "Cervical sprain" }],
    charges: [{ id: "ch-ie", name: "New Patient Exam", procedureCode: "99203", modifier: "", unitPrice: 200, units: 1, total: 200, serviceDate: "07/05/2026" }],
    signed: true,
    signed_at: "2026-07-05T18:00:00Z",
    created_at_record: "2026-07-05T16:00:00Z",
    updated_at_record: "2026-07-05T18:00:00Z",
    updated_at: "v1",
  } as unknown as EncounterFullRow;

  const dailyNoteBetween: EncounterFullRow = {
    id: "enc-dn-0715",
    workspace_id: WORKSPACE,
    patient_id: patient.id,
    patient_name: patient.full_name,
    provider: "Dr. Mike",
    appointment_type: "Personal Injury Office Visit",
    encounter_date: "07/15/2026",
    start_time: "10:00",
    soap: {
      subjective: "<p>Daily note subjective.</p>",
      objective: "<p><strong>Cervical Musculature</strong></p><p>Tenderness noted.</p>",
      assessment: "<p>Patient is progressing as expected.</p>",
      plan: "<p>CMT 3-4 regions performed.</p>",
    },
    macro_runs: [],
    diagnoses: [],
    charges: [{ id: "ch-dn1", name: "CMT 3-4", procedureCode: "98941", modifier: "", unitPrice: 95, units: 1, total: 95, serviceDate: "07/15/2026" }],
    signed: true,
    signed_at: "2026-07-15T18:00:00Z",
    created_at_record: "2026-07-15T16:00:00Z",
    updated_at_record: "2026-07-15T18:00:00Z",
    updated_at: "v1",
  } as unknown as EncounterFullRow;

  const encounters: EncounterFullRow[] = [initialExam, dailyNoteBetween];

  const appointments: AppointmentRowLite[] = [
    { id: "appt-ie", patient_id: patient.id, patient_name: patient.full_name, provider: "Dr. Mike", location: "Main", appointment_type: "Personal Injury New Patient", room: "1", date: "2026-07-05", start_time: "09:00", duration_min: 45, status: "Check Out" },
    { id: "appt-re1", patient_id: patient.id, patient_name: patient.full_name, provider: "Dr. Mike", location: "Main", appointment_type: "Personal Injury Re-Exam", room: "1", date: "2026-08-05", start_time: "09:00", duration_min: 30, status: "Check In" },
    { id: "appt-ov1", patient_id: patient.id, patient_name: patient.full_name, provider: "Dr. Mike", location: "Main", appointment_type: "Personal Injury Office Visit", room: "1", date: "2026-08-12", start_time: "10:00", duration_min: 20, status: "Scheduled" },
    { id: "appt-ov2", patient_id: patient.id, patient_name: patient.full_name, provider: "Dr. Mike", location: "Main", appointment_type: "Personal Injury Office Visit", room: "1", date: "2026-08-14", start_time: "10:00", duration_min: 20, status: "Scheduled" },
    { id: "appt-re2", patient_id: patient.id, patient_name: patient.full_name, provider: "Dr. Mike", location: "Main", appointment_type: "Personal Injury Re-Exam", room: "1", date: "2026-09-05", start_time: "09:00", duration_min: 30, status: "Scheduled" },
    { id: "appt-dc", patient_id: patient.id, patient_name: patient.full_name, provider: "Dr. Mike", location: "Main", appointment_type: "Personal Injury Discharge", room: "1", date: "2026-09-20", start_time: "09:00", duration_min: 30, status: "Scheduled" },
  ] as unknown as AppointmentRowLite[];

  const kv = new Map<string, unknown>();
  kv.set("casemate.macro-library.v1", { templates: MACROS, saltDefaults: {} });
  kv.set("casemate.billing-macros.v1", {
    treatments: [
      { id: "tx-mri-eval", name: "MRI Evaluation & Review", procedureCode: "76140", modifier: "", unitPrice: 125, defaultUnits: 1, active: true },
      { id: "tx-reeval", name: "Established Patient Re-Evaluation", procedureCode: "99213", modifier: "", unitPrice: 125, defaultUnits: 1, active: true },
      { id: "tx-discharge", name: "Patient Discharge Evaluation", procedureCode: "99213", modifier: "", unitPrice: 250, defaultUnits: 1, active: true },
      { id: "tx-cmt34", name: "CMT 3-4", procedureCode: "98941", modifier: "", unitPrice: 95, defaultUnits: 1, active: true },
    ],
    diagnosisFolders: [],
    diagnoses: [],
    bundles: [],
    packages: [],
  });
  kv.set("casemate.price-schedules.v1", { basePrices: {}, schedules: [] });
  kv.set("casemate.treatment-plans.v1", {
    [patient.id]: [
      {
        id: "tp-1",
        patientId: patient.id,
        active: true,
        startDate: "08/06/2026",
        endDate: "09/04/2026",
        days: {
          1: [{ macroId: "m-plan-cmt", treatments: ["CMT 3-4"] }],
          2: [{ macroId: "m-plan-cmt", treatments: ["CMT 3-4"] }],
          3: [{ macroId: "m-plan-cmt", treatments: ["CMT 3-4"] }],
          4: [{ macroId: "m-plan-cmt", treatments: ["CMT 3-4"] }],
          5: [{ macroId: "m-plan-cmt", treatments: ["CMT 3-4"] }],
        },
        createdAt: "2026-08-05T09:00:00Z",
      },
    ],
  });
  kv.set("casemate.files.v1", {
    folders: [{ id: "fld-solis", patientId: patient.id, name: "Solis, Erick", parentId: null }],
    files: [
      {
        id: "file-kv-report-1",
        folderId: "fld-solis",
        patientId: patient.id,
        name: "Erick_Solis_Final_Report.pdf",
        category: "Reports",
        createdAt: "2026-09-21T16:00:00Z",
        mimeType: "application/pdf",
        sizeBytes: 42000,
      },
    ],
  });

  const env: MockEnv = {
    caller: null as unknown as McpCaller,
    encounters,
    appointments,
    kv,
    fullPatientsCalls: 0,
  };

  const reader: McpReader = {
    async member() { return { ok: true, data: null }; },
    async kv(_ws: string, keys: string[]) {
      const m = new Map<string, unknown>();
      for (const k of keys) if (kv.has(k)) m.set(k, kv.get(k));
      return { ok: true, data: m };
    },
    async patients() { env.fullPatientsCalls++; return { ok: true, data: [patient] }; },
    async patientById(_ws: string, pid: string) { return { ok: true, data: pid === patient.id ? patient : null }; },
    async appointments() { return { ok: true, data: appointments.map((a) => ({ ...a })) }; },
    async encounters() { return { ok: true, data: [] }; },
    async files() {
      return {
        ok: true,
        data: [
          {
            id: "file-sql-1",
            folder_id: "fld-solis",
            name: "Initial_Intake.pdf",
            mime_type: "application/pdf",
            size_bytes: 12000,
            created_at_record: "2026-07-05T16:00:00Z",
            deleted: false,
          },
        ],
      };
    },
    async encounterNotesForPatient() { return { ok: true, data: [] }; },
    async encounterNoteById(_ws: string, id: string) {
      const e = encounters.find((x) => x.id === id);
      if (!e) return { ok: true, data: null };
      return {
        ok: true,
        data: {
          id: e.id,
          patient_id: e.patient_id,
          patient_name: e.patient_name,
          provider: e.provider,
          appointment_type: e.appointment_type,
          encounter_date: e.encounter_date,
          start_time: e.start_time,
          signed: e.signed,
          signed_at: e.signed_at,
          soap: structuredClone(e.soap),
          macro_runs: structuredClone(e.macro_runs),
        },
      };
    },
  } as unknown as McpReader;

  const encounterWriter: McpEncounterWriter = {
    async encountersForPatient(_ws, pid) {
      return { ok: true, data: encounters.filter((e) => e.patient_id === pid).map((e) => structuredClone(e)) };
    },
    async encounterById(_ws, id) {
      const e = encounters.find((x) => x.id === id);
      return { ok: true, data: e ? structuredClone(e) : null };
    },
    async insertEncounter(row: EncounterInsertRow) {
      encounters.push({ ...structuredClone(row), updated_at: "v1" } as EncounterFullRow);
      return { ok: true };
    },
    async updateEncounter(_ws, id, expected, patch) {
      const i = encounters.findIndex((e) => e.id === id);
      if (i < 0 || encounters[i].updated_at !== expected) return { ok: false, error: "changed", conflict: true };
      encounters[i] = {
        ...encounters[i],
        ...(patch.soap ? { soap: structuredClone(patch.soap) } : {}),
        ...(patch.macro_runs ? { macro_runs: structuredClone(patch.macro_runs) } : {}),
        ...(patch.charges ? { charges: structuredClone(patch.charges) } : {}),
        updated_at: encounters[i].updated_at + "-n",
      };
      return { ok: true };
    },
    async closeEncounter(_ws, id, expected, signedAt) {
      const i = encounters.findIndex((e) => e.id === id);
      if (i < 0 || encounters[i].updated_at !== expected) return { ok: false, error: "changed", conflict: true };
      encounters[i] = { ...encounters[i], signed: true, signed_at: signedAt, updated_at: encounters[i].updated_at + "-s" };
      return { ok: true };
    },
  };

  const appointmentStatus = {
    async checkInScheduledAppointment(_ws: string, _pid: string, apptId: string) {
      const a = appointments.find((x) => x.id === apptId);
      if (!a) return { ok: false as const, error: "not found" };
      a.status = "Check In";
      return { ok: true as const };
    },
    async checkOutAppointment(_ws: string, _pid: string, apptId: string) {
      const a = appointments.find((x) => x.id === apptId);
      if (!a) return { ok: false as const, error: "not found" };
      a.status = "Check Out";
      return { ok: true as const };
    },
  };

  const access = buildAccess({ member: null, moduleVisibility: null, adminAccessRow: null, roleSettingsRow: null, patientPagePrefsRow: null });
  env.caller = {
    userId: "owner-1",
    email: "mike@notegoat.test",
    label: "Dr. Mike",
    ownerId: "owner-1",
    workspaceId: WORKSPACE,
    demo: false,
    access,
    office: { officeName: "Prime Spine", multiLocation: false, locations: [] } as unknown as McpCaller["office"],
    timezone: "America/Los_Angeles",
    mainLocationId: "loc-1",
    closedStatuses: [],
    reader,
    audit: { async append() { return true; } },
    writer: { async insertPatient() { return { ok: false, error: "unused" }; }, async insertAppointment() { return { ok: false, error: "unused" }; } },
    demoOnly: false,
    confirmSecret: SECRET,
    referralWrites: true,
    officeWrites: true,
    referrals: NO_REFERRAL_WRITER,
    files: undefined,
    encounters: encounterWriter,
    appointmentStatus,
    clientId: "test-client",
  } as unknown as McpCaller;

  return env;
}

// ============================================================================
// X-Ray reviews inside the combined block fill
// ============================================================================

const plain = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

function encOn(env: MockEnv, dateUs: string): EncounterFullRow {
  const e = env.encounters.find((x) => x.encounter_date === dateUs);
  assert.ok(e, "missing encounter on " + dateUs);
  return e!;
}

async function makeReexam(env: MockEnv) {
  const p0 = unwrapData(await runTool(copyForwardReexamTool, env.caller, { patient_id: "pt-solis", visit_date: "08/05/2026" }));
  const c0 = unwrapData(await runTool(confirmCopyForwardReexamTool, env.caller, { confirm_token: String(p0.confirm_token) }));
  return String(c0.encounter_id);
}

test("schema: goat_advance_report_phase accepts treatment_block.xray_reviews", () => {
  const parsed = advanceReportPhaseTool.input.safeParse({
    patient_id: "pt-solis",
    treatment_block: { start_date: "08/06/2026", end_date: "09/04/2026", xray_reviews: [{ visit_date: "08/12/2026", xray_completed_date: "07/29/2026" }] },
  });
  assert.equal(parsed.success, true);
  const tb = (parsed as { success: true; data: { treatment_block?: { xray_reviews?: unknown[] } } }).data.treatment_block;
  assert.equal(tb?.xray_reviews?.length, 1, "xray_reviews must not be stripped by the schema");
  assert.match(advanceReportPhaseTool.description, /X-Ray reviews/);
});

test("xray_reviews: applies exact UI X-Ray Review macro, zero charges, BEFORE close/checkout", async () => {
  const env = makeEnv();
  const re1Id = await makeReexam(env);

  const prev = unwrapData(
    await runTool(advanceReportPhaseTool, env.caller, {
      patient_id: "pt-solis",
      current_reexam: { encounter_id: re1Id, close_and_checkout: true },
      treatment_block: {
        start_date: "08/06/2026",
        end_date: "09/04/2026",
        xray_reviews: [{ visit_date: "08/12/2026", xray_completed_date: "07/29/2026", regions: ["Cervical", "Lumbar"] }],
      },
      next_reexam: { visit_date: "09/05/2026" },
    }),
  );
  assert.equal(prev.saved, false);
  const pv = (prev.preview as Record<string, Record<string, unknown>>).treatment_block;
  const pxr = pv.xray_reviews as Array<Record<string, unknown>>;
  assert.equal(pxr.length, 1);
  assert.equal(pxr[0].charge_added, false);
  assert.equal(pxr[0].visit_in_block_fill, true);
  assert.equal(pxr[0].button_name, "X-Ray Review");
  assert.match(String(pxr[0].rendered_text), /Radiological Exam\n? ?I have reviewed the x-ray reports of the cervical spine and lumbar spine taken on 07\/29\/2026 with the patient\./);
  assert.equal(env.encounters.some((e) => e.encounter_date === "08/12/2026"), false, "preview must save nothing");

  const conf = unwrapData(await runTool(confirmAdvanceReportPhaseTool, env.caller, { confirm_token: String(prev.confirm_token) }));
  assert.equal(conf.saved, true);
  const tb = conf.treatment_block as Record<string, unknown>;
  const applied = tb.xray_reviews_applied as Array<Record<string, unknown>>;
  assert.equal(applied.length, 1, JSON.stringify(tb));
  assert.equal(applied[0].visit_date, "08/12/2026");
  assert.equal(applied[0].xray_completed_date, "07/29/2026");
  assert.equal(applied[0].charge_added, false);
  assert.deepEqual(tb.xray_reviews_not_applied, []);

  const x = encOn(env, "08/12/2026");
  const assess = plain(x.soap.assessment);
  assert.match(assess, /Radiological Exam\n? ?I have reviewed the x-ray reports of the cervical spine and lumbar spine taken on 07\/29\/2026 with the patient\./, assess);
  assert.ok(x.macro_runs.some((r) => r.macroId === "m-ass-xray-rev" && r.section === "assessment" && r.macroName === "X-Ray Review"));
  // Zero billing charges added by the X-Ray review: only the plan's own CMT charge.
  assert.deepEqual(x.charges.map((c) => c.procedureCode), ["98941"], JSON.stringify(x.charges));
  // Applied BEFORE close: the visit is closed and still carries the X-Ray review.
  assert.equal(x.signed, true, "X-Ray review visit should be closed with the block");
  assert.equal(tb.closed_and_checked_out_count, 2);

  // Other block visit untouched by X-Ray review.
  const other = encOn(env, "08/14/2026");
  assert.doesNotMatch(plain(other.soap.assessment), /Radiological Exam/);
  assert.deepEqual(other.charges.map((c) => c.procedureCode), ["98941"]);
});

test("xray_reviews: omitted date/regions use NoteGoat's own Fill From + region prefills (X-Ray completed 07/29)", async () => {
  const env = makeEnv();
  const prev = unwrapData(
    await runTool(advanceReportPhaseTool, env.caller, {
      patient_id: "pt-solis",
      treatment_block: { start_date: "08/06/2026", end_date: "09/04/2026", xray_reviews: [{ visit_date: "08/14/2026" }] },
    }),
  );
  unwrapData(await runTool(confirmAdvanceReportPhaseTool, env.caller, { confirm_token: String(prev.confirm_token) }));
  const x = encOn(env, "08/14/2026");
  assert.match(plain(x.soap.assessment), /I have reviewed the x-ray reports of the cervical spine and lumbar spine taken on 07\/29\/2026 with the patient\./, plain(x.soap.assessment));
  assert.deepEqual(x.charges.map((c) => c.procedureCode), ["98941"]);
});

test("xray_reviews + mri_reviews in the same block: X-Ray macro only, MRI macro + MRI evaluation charge unchanged", async () => {
  const env = makeEnv();
  const prev = unwrapData(
    await runTool(advanceReportPhaseTool, env.caller, {
      patient_id: "pt-solis",
      treatment_block: {
        start_date: "08/06/2026",
        end_date: "09/04/2026",
        xray_reviews: [{ visit_date: "08/12/2026", xray_completed_date: "07/29/2026", regions: ["Cervical"] }],
        mri_reviews: [{ visit_date: "08/14/2026", mri_completed_date: "08/10/2026", regions: ["Cervical Spine", "Right Knee"] }],
      },
      next_reexam: { visit_date: "09/05/2026" },
    }),
  );
  const conf = unwrapData(await runTool(confirmAdvanceReportPhaseTool, env.caller, { confirm_token: String(prev.confirm_token) }));
  const tb = conf.treatment_block as Record<string, unknown>;
  const mris = tb.mri_reviews_applied as Array<Record<string, unknown>>;
  assert.equal(mris.length, 1);
  assert.equal(mris[0].charge_added, true);
  const xrs = tb.xray_reviews_applied as Array<Record<string, unknown>>;
  assert.equal(xrs.length, 1);

  const x = encOn(env, "08/12/2026");
  assert.match(plain(x.soap.assessment), /Radiological Exam\n? ?I have reviewed the x-ray reports of the cervical spine taken on 07\/29\/2026/);
  assert.deepEqual(x.charges.map((c) => c.procedureCode), ["98941"], "X-Ray day must have no MRI/X-ray evaluation charge");

  const m = encOn(env, "08/14/2026");
  assert.match(plain(m.soap.assessment), /MRI of the .*08\/10\/2026/);
  assert.ok(m.charges.some((c) => c.procedureCode === "76140"), "MRI day keeps MRI evaluation charge");
  assert.equal(x.signed && m.signed, true);
  assert.ok((conf.next_reexam as Record<string, unknown>).macro_choices);
});

test("xray_reviews and mri_reviews on the SAME visit: X-Ray adds no charge, MRI adds its charge once", async () => {
  const env = makeEnv();
  const prev = unwrapData(
    await runTool(advanceReportPhaseTool, env.caller, {
      patient_id: "pt-solis",
      treatment_block: {
        start_date: "08/06/2026",
        end_date: "09/04/2026",
        xray_reviews: [{ visit_date: "08/12/2026", xray_date: "07/29/2026" }],
        mri_reviews: [{ visit_date: "08/12/2026", mri_completed_date: "08/10/2026", regions: ["Cervical Spine"] }],
      },
    }),
  );
  const conf = unwrapData(await runTool(confirmAdvanceReportPhaseTool, env.caller, { confirm_token: String(prev.confirm_token) }));
  const tb = conf.treatment_block as Record<string, unknown>;
  assert.equal((tb.xray_reviews_applied as unknown[]).length, 1);
  assert.equal((tb.mri_reviews_applied as unknown[]).length, 1);
  const v = encOn(env, "08/12/2026");
  const a = plain(v.soap.assessment);
  assert.match(a, /Radiological Exam/);
  assert.match(a, /MRI of the/);
  assert.ok(a.indexOf("Radiological Exam") < a.indexOf("MRI of the"), "X-Ray review precedes MRI review");
  assert.equal(v.charges.filter((c) => c.procedureCode === "76140").length, 1);
});

test("goat_report_session_plan surfaces xray_summary hint (non-breaking)", async () => {
  const env = makeEnv();
  const d = unwrapData(await runTool(reportSessionPlanTool, env.caller, { patient_id: "pt-solis" }));
  const xs = d.xray_summary as Record<string, unknown>;
  assert.ok(xs, "xray_summary missing");
  assert.equal((xs.xray_review_macro as Record<string, unknown>).button_name, "X-Ray Review");
  assert.match(String(xs.hint), /xray_reviews/);
  assert.ok(d.mri_summary, "mri_summary must remain");
});

test("TREAT-09 advance report phase: restricted modalities on the same region are refused before anything is saved", async () => {
  const env = makeEnv();
  const re1Id = await makeReexam(env);
  type TestMacro = { id: string; buttonName: string; body: string; questions: Array<{ id: string; label: string; options: string[] }> };
  const macros = structuredClone(MACROS) as unknown as TestMacro[];
  const base = macros.find((m) => m.id === "m-plan-cmt")!;
  base.questions[0].options.push("Shockwave", "EMS", "Ultrasound", "LLLT", "Infrared", "IST");
  for (const name of ["Cervical", "Lumbar", "Shoulder"]) {
    const copy = structuredClone(base);
    copy.id = "m-plan-" + name.toLowerCase();
    copy.buttonName = name;
    copy.body = "<p><strong>" + name + ":</strong> [[treatments]] performed.</p>";
    if (name === "Shoulder") copy.questions.unshift({ id: "left_right", label: "Left/Right", options: ["Left", "Right"] });
    macros.push(copy);
  }
  env.kv.set("casemate.macro-library.v1", { templates: macros, saltDefaults: {} });
  const args = {
    patient_id: "pt-solis",
    current_reexam: { encounter_id: re1Id, close_and_checkout: true },
    treatment_block: { start_date: "08/06/2026", end_date: "09/04/2026" },
  };
  type Region = { macroId: string; treatments: string[]; answers?: Record<string, string[]> };
  const plans = env.kv.get("casemate.treatment-plans.v1") as Record<string, Array<{ days: Record<number, Region[]> }>>;
  const original = structuredClone(plans["pt-solis"][0].days[3]);
  const allowedDays: Region[][] = [
    [
      { macroId: "m-plan-shoulder", treatments: ["Shockwave"], answers: { left_right: ["Right"] } },
      { macroId: "m-plan-cervical", treatments: ["EMS"] },
      { macroId: "m-plan-lumbar", treatments: ["Ultrasound"] },
    ],
    [
      { macroId: "m-plan-cervical", treatments: ["LLLT", "EMS"] },
      { macroId: "m-plan-lumbar", treatments: ["Infrared"] },
    ],
    [{ macroId: "m-plan-cervical", treatments: ["Shockwave", "IST"] }],
  ];
  for (const day of allowedDays) {
    plans["pt-solis"][0].days[3] = day;
    unwrapData(await runTool(advanceReportPhaseTool, env.caller, args));
  }
  plans["pt-solis"][0].days[3] = original;
  const good = unwrapData(await runTool(advanceReportPhaseTool, env.caller, args));
  const before = JSON.stringify([env.encounters, env.appointments]);
  for (const [a, b] of [["Shockwave", "EMS"], ["Ultrasound", "EMS"], ["Ultrasound", "Shockwave"], ["LLLT", "Infrared"]]) {
    plans["pt-solis"][0].days[3] = [{ macroId: "m-plan-cervical", treatments: ["CMT 3-4", a, b] }];
    const prev = await runTool(advanceReportPhaseTool, env.caller, args);
    const conf = await runTool(confirmAdvanceReportPhaseTool, env.caller, { confirm_token: String(good.confirm_token) });
    for (const result of [prev, conf]) {
      assert.equal(result.ok, false, a + " + " + b);
      if (!result.ok) {
        assert.match(result.refusal, /TREAT-09/);
        assert.ok(result.refusal.includes(a + " on Cervical") && result.refusal.includes(b + " on Cervical"), result.refusal);
      }
    }
    assert.equal(JSON.stringify([env.encounters, env.appointments]), before, "the Re-Exam was not saved either");
  }
});

async function main() {
  let passed = 0;
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log("PASS", t.name);
      passed++;
    } catch (err) {
      console.error("FAIL", t.name);
      console.error(err);
      failed++;
    }
  }
  console.log(passed + " passed, " + failed + " failed");
  if (failed > 0) process.exit(1);
}

main();
