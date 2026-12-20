/**
 * G.O.A.T.+ report workflow rules (Mike, 2026-12-20):
 *  1. Regular Office Visits filled from an exam get the Progress Assessment
 *     macro instead of an exam-only Assessment (No Further Imaging / MRI Necessary).
 *  2. goat_copy_forward_reexam adds the Re-Evaluation / Discharge Evaluation charge
 *     (duplicate-protected, include_exam_charge opt-out).
 *  3. goat_apply_mri_reviewed skips the MRI Evaluation charge on exam visits or
 *     when an exam evaluation charge is already on the visit.
 *  4. Re-Exam / Discharge copy-forward cleans Abrasions | Swelling | Bruising lines.
 *  5. goat_update_reexam_findings re-wraps plain-text ROM numbers into macro chips.
 *
 * Fictional patients only; in-memory store; zero network, zero database.
 *
 * Run: npx tsx scripts/tests/mcp-report-workflow-rules.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildAccess } from "../../src/lib/mcp/access";
import { resetRateLimits } from "../../src/lib/mcp/activity";
import type { EncounterFullRow, EncounterInsertRow, McpEncounterWriter } from "../../src/lib/mcp/encounter-writer";
import { NO_FILE_WRITER } from "../../src/lib/mcp/file-writer";
import type { AppointmentRowLite, McpReader, PatientRowLite } from "../../src/lib/mcp/reader";
import { NO_REFERRAL_WRITER } from "../../src/lib/mcp/referral-writer";
import { runTool } from "../../src/lib/mcp/server";
import type { McpCaller } from "../../src/lib/mcp/session";
import type { ToolDef, ToolResult } from "../../src/lib/mcp/tools/shared";
import {
  applyMriReviewedTool,
  confirmApplyMriReviewedTool,
  confirmCopyForwardReexamTool,
  confirmUpdateReexamFindingsTool,
  copyForwardReexamTool,
  updateReexamFindingsTool,
} from "../../src/lib/mcp/tools/report-fast-path-tools";
import { cleanInspectionLines } from "../../src/lib/report-inspection-cleanup";
import { copySourceSoaSections } from "../../src/lib/treatment-plan-fill";
import { normalizeMacroLibrary } from "../../src/lib/macro-templates";
import { buildRomChipLookup } from "../../src/lib/objective-rom-html";
import { applyObjectiveRomUpdates } from "../../src/lib/encounter-copy-forward";
import type { EncounterChargeEntry } from "../../src/lib/encounter-notes";

const NOW = new Date("2026-12-19T18:00:00Z");
const SECRET = "test-confirm-secret-for-report-workflow-rules";
const WORKSPACE = "owner-1:main-office";
const FIXTURES = join(__dirname, "fixtures");
const MACRO_OBJECTIVE = readFileSync(join(FIXTURES, "reexam-objective-macro-chips.html"), "utf8");
const OFFICE_MACROS = JSON.parse(readFileSync(join(FIXTURES, "office-macro-library-all.json"), "utf8")) as unknown[];
const MACRO_SUBJECTIVE = readFileSync(join(FIXTURES, "reexam-subjective-macro-chips.html"), "utf8");
const MRI_NECESSARY = readFileSync(join(FIXTURES, "reexam-assessment-macro-chips.html"), "utf8");
const MACRO_PLAN = readFileSync(join(FIXTURES, "reexam-plan-macro-chips.html"), "utf8");
const NO_FURTHER_IMAGING =
  "<blockquote>Patient is responding well to the current treatment plan, with noticeable improvements in symptoms and functional capacity. At this time, based on clinical progress, further imaging is not deemed necessary. Continued care as planned is recommended.</blockquote>";

let passed = 0;
let failed = 0;
const tests: Array<[string, () => Promise<void> | void]> = [];
function test(name: string, fn: () => Promise<void> | void) {
  tests.push([name, fn]);
}
const plain = (html: string) =>
  html.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(?:p|blockquote|div)>/gi, "\n").replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").replace(/[ \t]+/g, " ");

interface Store {
  encounters: EncounterFullRow[];
  kv: Map<string, unknown>;
}

function charge(id: string, name: string, code: string, price = 100): EncounterChargeEntry {
  return { id, name, procedureCode: code, unitPrice: price, units: 1 };
}

function enc(
  id: string,
  type: string,
  date: string,
  signed: boolean,
  opts?: { objective?: string; assessment?: string; charges?: EncounterChargeEntry[] },
): EncounterFullRow {
  return {
    id,
    workspace_id: WORKSPACE,
    patient_id: "pt-test",
    patient_name: "Test, Patient",
    provider: "Dr. Demo",
    appointment_type: type,
    encounter_date: date,
    start_time: "09:00",
    soap: {
      subjective: MACRO_SUBJECTIVE,
      objective: opts?.objective ?? MACRO_OBJECTIVE,
      assessment: opts?.assessment ?? MRI_NECESSARY,
      plan: MACRO_PLAN,
    },
    macro_runs: [],
    diagnoses: [],
    charges: opts?.charges ?? [],
    signed,
    signed_at: signed ? "2026-07-22T17:00:00Z" : "",
    created_at_record: "2026-07-22T16:00:00Z",
    updated_at_record: "2026-07-22T17:00:00Z",
    updated_at: "v1",
  } as unknown as EncounterFullRow;
}

function makeStore(extra: EncounterFullRow[] = []): Store {
  const kv = new Map<string, unknown>();
  kv.set("casemate.macro-library.v1", { templates: OFFICE_MACROS });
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
  kv.set("casemate.price-schedules.v1", {
    basePrices: { "tx-mri-eval": 125, "tx-reeval": 125, "tx-discharge": 250 },
    schedules: [
      {
        id: "sched-2026-09",
        effectiveFrom: "09/01/2026",
        prices: { "tx-reeval": 135 },
        packagePrices: {},
        createdAt: "2026-09-01T00:00:00Z",
        updatedAt: "2026-09-01T00:00:00Z",
      },
    ],
  });
  return {
    encounters: [
      enc("enc-ie", "Personal Injury New Patient", "07/22/2026", true, { assessment: NO_FURTHER_IMAGING }),
      enc("enc-ov1", "Personal Injury Office Visit", "08/10/2026", true),
      ...extra,
    ],
    kv,
  };
}

function makeCaller(store: Store): McpCaller {
  const access = buildAccess({ member: null, moduleVisibility: null, adminAccessRow: null, roleSettingsRow: null, patientPagePrefsRow: null });
  const patient = {
    id: "pt-test",
    full_name: "Test, Patient",
    dob: "01/01/1970",
    sex: "Female",
    phone: "(555) 010-0000",
    email: "",
    address: "",
    attorney: "",
    case_status: "Active",
    date_of_loss: "07/18/2026",
    matrix: { initialExam: "07/22/2026", reExam1: "08/20/2026" },
    alerts: null,
    is_cash_patient: false,
    location_id: "loc-1",
    related_cases: null,
    specialist_referrals: [],
    mri_referrals: [],
  } as unknown as PatientRowLite;
  const appt = (id: string, type: string, date: string) =>
    ({ id, patient_id: "pt-test", patient_name: "Test, Patient", provider: "Dr. Demo", location: "Main", appointment_type: type, room: "1", date, start_time: "09:00", duration_min: 45, status: "Check In" });
  const appts = [
    appt("a1", "Personal Injury New Patient", "2026-07-22"),
    appt("a2", "Personal Injury Re-Exam", "2026-08-20"),
    appt("a3", "Personal Injury Discharge", "2026-09-15"),
    appt("a4", "Personal Injury Office Visit", "2026-08-24"),
  ] as unknown as AppointmentRowLite[];
  const reader = {
    async member() { return { ok: true, data: null }; },
    async kv(_ws: string, keys: string[]) {
      const m = new Map<string, unknown>();
      for (const k of keys) if (store.kv.has(k)) m.set(k, store.kv.get(k));
      return { ok: true, data: m };
    },
    async patients() { return { ok: true, data: [patient] }; },
    async appointments() { return { ok: true, data: appts }; },
    async encounters() { return { ok: true, data: [] }; },
    async files() { return { ok: true, data: [] }; },
    async encounterNotesForPatient() { return { ok: true, data: [] }; },
    async encounterNoteById() { return { ok: true, data: null }; },
  } as unknown as McpReader;
  const encounters: McpEncounterWriter = {
    async encountersForPatient(_ws, pid) { return { ok: true, data: store.encounters.filter((e) => e.patient_id === pid).map((e) => structuredClone(e)) }; },
    async encounterById(_ws, id) { const f = store.encounters.find((e) => e.id === id); return { ok: true, data: f ? structuredClone(f) : null }; },
    async insertEncounter(row: EncounterInsertRow) { store.encounters.push({ ...structuredClone(row), updated_at: "v1" } as EncounterFullRow); return { ok: true }; },
    async updateEncounter(_ws, id, expected, patch) {
      const i = store.encounters.findIndex((e) => e.id === id);
      if (i < 0 || store.encounters[i].updated_at !== expected) return { ok: false, error: "changed", conflict: true };
      store.encounters[i] = {
        ...store.encounters[i],
        ...(patch.soap ? { soap: structuredClone(patch.soap) } : {}),
        ...(patch.macro_runs ? { macro_runs: structuredClone(patch.macro_runs) } : {}),
        ...(patch.charges ? { charges: structuredClone(patch.charges) } : {}),
        updated_at: store.encounters[i].updated_at + "-n",
      };
      return { ok: true };
    },
  };
  return {
    userId: "owner-1",
    email: "owner@example.test",
    label: "Dr. Owner",
    ownerId: "owner-1",
    workspaceId: WORKSPACE,
    demo: false,
    access,
    office: { officeName: "Test Clinic", multiLocation: false, locations: [] } as unknown as McpCaller["office"],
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
    files: NO_FILE_WRITER,
    encounters,
    clientId: "test-client",
  } as unknown as McpCaller;
}

async function run(tool: ToolDef, caller: McpCaller, args: unknown): Promise<ToolResult> {
  resetRateLimits();
  return runTool(tool, caller, args, NOW);
}
function data(r: ToolResult): Record<string, unknown> {
  assert.equal(r.ok, true, r.ok ? "" : (r as { refusal?: string }).refusal);
  return (r as { data: Record<string, unknown> }).data;
}

// ===========================================================================
// Rule 1: Progress Assessment on regular Office Visits
// ===========================================================================
const LIB = normalizeMacroLibrary({ templates: OFFICE_MACROS });
type Soap = EncounterFullRow["soap"];
const soapWith = (assessment: string): Soap => ({ subjective: "<p>s</p>", objective: "<p>o</p>", assessment, plan: "" });

test("rule 1: Office Visit filled from Initial Exam 'No Further Imaging' gets the office Progress macro", () => {
  const r = copySourceSoaSections(soapWith(NO_FURTHER_IMAGING), [], {
    sourceAppointmentType: "Personal Injury New Patient",
    targetAppointmentType: "Personal Injury Office Visit",
    npObjectiveTrim: null,
    macroLibrary: LIB,
  });
  assert.equal(r.assessmentProgress, true);
  assert.match(r.soap.assessment, /data-prompt-id="progress">Progress slow but steady\.<\/span>/);
  assert.doesNotMatch(plain(r.soap.assessment), /further imaging/i);
  assert.equal(r.macroRuns.length, 1);
  assert.equal(r.macroRuns[0].section, "assessment");
  assert.equal(r.macroRuns[0].macroName, "Progress");
  assert.ok(r.soap.assessment.includes(`data-macro-run-id="${r.macroRuns[0].id}"`));
});

test("rule 1: Office Visit filled from Re-Exam 'MRI Necessary' gets Progress", () => {
  const r = copySourceSoaSections(soapWith(MRI_NECESSARY), [], {
    sourceAppointmentType: "Personal Injury Re-Exam",
    targetAppointmentType: "Personal Injury Office Visit",
    npObjectiveTrim: null,
    macroLibrary: LIB,
  });
  assert.equal(r.assessmentProgress, true);
  assert.match(plain(r.soap.assessment), /Progress slow but steady/);
  assert.doesNotMatch(plain(r.soap.assessment), /MRI Necessary/);
});

test("rule 1: Office Visit -> Office Visit keeps a Progress Assessment as usual", () => {
  const src = "<p>Progress slow but steady.</p>";
  const r = copySourceSoaSections(soapWith(src), [], {
    sourceAppointmentType: "Personal Injury Office Visit",
    targetAppointmentType: "Personal Injury Office Visit",
    npObjectiveTrim: null,
    macroLibrary: LIB,
  });
  assert.equal(r.assessmentProgress, false);
  assert.equal(r.soap.assessment, src);
});

test("rule 1: Office Visit carrying an exam-only imaging Assessment is switched to Progress too", () => {
  const r = copySourceSoaSections(soapWith(MRI_NECESSARY), [], {
    sourceAppointmentType: "Personal Injury Office Visit",
    targetAppointmentType: "Personal Injury Office Visit",
    npObjectiveTrim: null,
    macroLibrary: LIB,
  });
  assert.equal(r.assessmentProgress, true);
});

test("rule 1: exam targets keep their exam Assessment; callers without macroLibrary are unchanged", () => {
  const re = copySourceSoaSections(soapWith(MRI_NECESSARY), [], {
    sourceAppointmentType: "Personal Injury Office Visit",
    targetAppointmentType: "Personal Injury Re-Exam",
    npObjectiveTrim: null,
    macroLibrary: LIB,
  });
  assert.equal(re.assessmentProgress, false);
  assert.match(plain(re.soap.assessment), /MRI Necessary/);
  const legacy = copySourceSoaSections(soapWith(MRI_NECESSARY), [], {
    sourceAppointmentType: "Personal Injury Re-Exam",
    targetAppointmentType: "Personal Injury Office Visit",
  });
  assert.match(plain(legacy.soap.assessment), /MRI Necessary/);
});

test("rule 1: built-in Progress fallback when the office has no Progress macro", () => {
  const r = copySourceSoaSections(soapWith(NO_FURTHER_IMAGING), [], {
    sourceAppointmentType: "Personal Injury New Patient",
    targetAppointmentType: "Office Visit",
    macroLibrary: null,
  });
  assert.match(plain(r.soap.assessment), /Progress slow but steady/);
  assert.match(r.soap.assessment, /macro-prompt/);
});

// ===========================================================================
// Rule 4: inspection line cleanup (pure)
// ===========================================================================
const CERV_LINE = "<blockquote>Abrasions: Unremarkable &nbsp;| &nbsp;Swelling: Unremarkable &nbsp;| &nbsp;Bruising: Unremarkable</blockquote><blockquote><br></blockquote><blockquote><strong><u>Neurological";
function withCervical(line: string): string {
  assert.ok(MACRO_OBJECTIVE.includes(CERV_LINE));
  return MACRO_OBJECTIVE.replace(CERV_LINE, "<blockquote>" + line + "</blockquote><blockquote><br></blockquote><blockquote><strong><u>Neurological");
}

test("rule 4: all-Unremarkable -> Head Exam block removed, other regions lose only the inspection line", () => {
  const r = cleanInspectionLines(MACRO_OBJECTIVE);
  assert.equal(r.changes.length, 4);
  assert.deepEqual(r.changes.map((c) => [c.region, c.action]), [
    ["Head Exam", "removed_head_exam_block"],
    ["Cervical Exam", "removed_inspection_line"],
    ["Thoracic Exam", "removed_inspection_line"],
    ["Ankle/Foot Exam", "removed_inspection_line"],
  ]);
  assert.doesNotMatch(r.html, /Abrasions|Swelling:|Bruising/);
  assert.doesNotMatch(r.html, /Head Exam/);
  assert.match(r.html, /Cervical Exam/);
  assert.match(r.html, /Thoracic Exam/);
  assert.match(r.html, /Ankle\/Foot Exam/);
  assert.match(r.html, /Neurological Assessment/);
  assert.match(r.html, /Ankle Range of Motion/);
  assert.equal((r.html.match(/macro-prompt/g) ?? []).length, (MACRO_OBJECTIVE.match(/macro-prompt/g) ?? []).length);
  // idempotent
  assert.equal(cleanInspectionLines(r.html).changes.length, 0);
});

test("rule 4: partial Present keeps only the non-Unremarkable items", () => {
  const cases: Array<[string, string]> = [
    ["Abrasions: Present &nbsp;| &nbsp;Swelling: Unremarkable &nbsp;| &nbsp;Bruising: Unremarkable", "Abrasions: Present"],
    ["Abrasions: Unremarkable &nbsp;| &nbsp;Swelling: Present &nbsp;| &nbsp;Bruising: Unremarkable", "Swelling: Present"],
    ["Abrasions: Unremarkable &nbsp;| &nbsp;Swelling: Unremarkable &nbsp;| &nbsp;Bruising: Present", "Bruising: Present"],
    ["Abrasions: Present &nbsp;| &nbsp;Swelling: Unremarkable &nbsp;| &nbsp;Bruising: Mild", "Abrasions: Present &nbsp;| &nbsp;Bruising: Mild"],
    ["Abrasions: <span class=\"macro-prompt\" data-prompt-id=\"abrasions\">Unremarkable</span> &nbsp;| &nbsp;Swelling: <span class=\"macro-prompt\" data-prompt-id=\"swelling\">Present</span> &nbsp;| &nbsp;Bruising: Unremarkable", "Swelling: <span class=\"macro-prompt\" data-prompt-id=\"swelling\">Present</span>"],
  ];
  for (const [line, want] of cases) {
    const r = cleanInspectionLines(withCervical(line));
    const cerv = r.changes.find((c) => c.region === "Cervical Exam");
    assert.equal(cerv?.action, "kept_present_items_only", line);
    assert.ok(r.html.includes("<blockquote>" + want + "</blockquote>"), line + "\n" + r.html.slice(r.html.indexOf("Cervical Exam"), r.html.indexOf("Cervical Exam") + 300));
  }
});

test("rule 4: Head Exam with a Present item keeps the Head Exam block and only the Present item", () => {
  const head = MACRO_OBJECTIVE.replace(
    "Bruising: Unremarkable</blockquote><blockquote><br></blockquote><blockquote><blockquote><b><u>Cervical",
    "Bruising: Present</blockquote><blockquote><br></blockquote><blockquote><blockquote><b><u>Cervical",
  );
  assert.notEqual(head, MACRO_OBJECTIVE);
  const r = cleanInspectionLines(head);
  assert.equal(r.changes[0].action, "kept_present_items_only");
  assert.match(r.html, /Head Exam<br><\/u><\/strong>Bruising: Present/);
});

test("rule 4: Head Exam with other findings keeps the block and removes only the line", () => {
  const head = MACRO_OBJECTIVE.replace(
    "Bruising: Unremarkable</blockquote><blockquote><br></blockquote><blockquote><blockquote><b><u>Cervical",
    "Bruising: Unremarkable<br>Pupils equal and reactive</blockquote><blockquote><br></blockquote><blockquote><blockquote><b><u>Cervical",
  );
  const r = cleanInspectionLines(head);
  assert.equal(r.changes[0].action, "removed_inspection_line");
  assert.match(r.html, /Head Exam/);
  assert.match(r.html, /Pupils equal and reactive/);
});

// ===========================================================================
// Rule 2 + 4: copy-forward re-exam / discharge
// ===========================================================================
test("rule 2+4: copy-forward into an existing Re-Exam previews + saves Re-Evaluation charge and cleans inspection lines", async () => {
  const store = makeStore([enc("enc-re", "Personal Injury Re-Exam", "08/20/2026", false, { objective: "" })]);
  const caller = makeCaller(store);
  const prev = data(await run(copyForwardReexamTool, caller, { patient_id: "pt-test", encounter_id: "enc-re" }));
  const cp = prev.exam_charge_preview as Record<string, unknown>;
  assert.equal(cp.will_add, true);
  assert.equal(cp.name, "Established Patient Re-Evaluation");
  assert.equal(cp.procedure_code, "99213");
  assert.equal(cp.unit_price, 125);
  assert.equal((prev.inspection_cleanup as unknown[]).length, 4);
  assert.equal(store.encounters.find((e) => e.id === "enc-re")!.charges.length, 0, "preview saves nothing");

  const conf = data(await run(confirmCopyForwardReexamTool, caller, { confirm_token: prev.confirm_token }));
  assert.equal(conf.saved, true);
  const saved = store.encounters.find((e) => e.id === "enc-re")!;
  assert.equal(saved.charges.length, 1);
  assert.equal(saved.charges[0].name, "Established Patient Re-Evaluation");
  assert.equal(saved.charges[0].treatmentMacroId, "tx-reeval");
  assert.doesNotMatch(saved.soap.objective, /Abrasions/);
  assert.doesNotMatch(saved.soap.objective, /Head Exam/);
  assert.match(saved.soap.objective, /Cervical Exam/);

  // Second preview: charge already there -> duplicate guard.
  const again = data(await run(copyForwardReexamTool, caller, { patient_id: "pt-test", encounter_id: "enc-re" }));
  const cp2 = again.exam_charge_preview as Record<string, unknown>;
  assert.equal(cp2.will_add, false);
  assert.equal(cp2.already_present, true);
});

test("rule 2: new Re-Exam encounter created by copy-forward gets the Re-Evaluation charge (effective-date price)", async () => {
  const store = makeStore();
  const caller = makeCaller(store);
  const prev = data(await run(copyForwardReexamTool, caller, { patient_id: "pt-test", visit_date: "08/20/2026" }));
  assert.equal((prev.exam_charge_preview as Record<string, unknown>).will_add, true);
  data(await run(confirmCopyForwardReexamTool, caller, { confirm_token: prev.confirm_token }));
  const created = store.encounters.find((e) => e.encounter_date === "08/20/2026")!;
  assert.ok(created);
  assert.deepEqual(created.charges.map((c) => c.name), ["Established Patient Re-Evaluation"]);
});

test("rule 2: effective-date pricing for Re-Evaluation after the schedule cutover", async () => {
  const store = makeStore([enc("enc-re2", "Personal Injury Re-Exam", "09/15/2026", false, { objective: "" })]);
  const caller = makeCaller(store);
  const prev = data(await run(copyForwardReexamTool, caller, { patient_id: "pt-test", encounter_id: "enc-re2" }));
  assert.equal((prev.exam_charge_preview as Record<string, unknown>).unit_price, 135);
});

test("rule 2: duplicate guard when the Re-Exam already has an E&M exam charge", async () => {
  const store = makeStore([enc("enc-re", "Personal Injury Re-Exam", "08/20/2026", false, { objective: "", charges: [charge("c1", "Office Visit E&M", "99213")] })]);
  const caller = makeCaller(store);
  const prev = data(await run(copyForwardReexamTool, caller, { patient_id: "pt-test", encounter_id: "enc-re" }));
  assert.equal((prev.exam_charge_preview as Record<string, unknown>).already_present, true);
  data(await run(confirmCopyForwardReexamTool, caller, { confirm_token: prev.confirm_token }));
  assert.equal(store.encounters.find((e) => e.id === "enc-re")!.charges.length, 1);
});

test("rule 2: include_exam_charge: false opts out", async () => {
  const store = makeStore([enc("enc-re", "Personal Injury Re-Exam", "08/20/2026", false, { objective: "" })]);
  const caller = makeCaller(store);
  const prev = data(await run(copyForwardReexamTool, caller, { patient_id: "pt-test", encounter_id: "enc-re", include_exam_charge: false }));
  assert.equal((prev.exam_charge_preview as Record<string, unknown>).will_add, false);
  data(await run(confirmCopyForwardReexamTool, caller, { confirm_token: prev.confirm_token }));
  assert.equal(store.encounters.find((e) => e.id === "enc-re")!.charges.length, 0);
});

test("rule 2: Discharge target gets Patient Discharge Evaluation", async () => {
  const store = makeStore([enc("enc-dc", "Personal Injury Discharge", "09/15/2026", false, { objective: "" })]);
  const caller = makeCaller(store);
  const prev = data(await run(copyForwardReexamTool, caller, { patient_id: "pt-test", encounter_id: "enc-dc" }));
  const cp = prev.exam_charge_preview as Record<string, unknown>;
  assert.equal(cp.will_add, true);
  assert.equal(cp.name, "Patient Discharge Evaluation");
  assert.equal(cp.unit_price, 250);
  data(await run(confirmCopyForwardReexamTool, caller, { confirm_token: prev.confirm_token }));
  const saved = store.encounters.find((e) => e.id === "enc-dc")!;
  assert.deepEqual(saved.charges.map((c) => c.name), ["Patient Discharge Evaluation"]);
  assert.doesNotMatch(saved.soap.objective, /Abrasions/);
});

test("rule 2: regular Office Visit target gets no exam charge preview and no inspection cleanup", async () => {
  const store = makeStore([enc("enc-ov2", "Personal Injury Office Visit", "08/24/2026", false, { objective: "" })]);
  const caller = makeCaller(store);
  const prev = data(await run(copyForwardReexamTool, caller, { patient_id: "pt-test", encounter_id: "enc-ov2" }));
  assert.equal(prev.exam_charge_preview, null);
});

// ===========================================================================
// Rule 3: MRI Evaluation charge guard
// ===========================================================================
test("rule 3: MRI Review on a Re-Exam skips the MRI Evaluation charge but still adds MRIs Reviewed", async () => {
  const store = makeStore([
    enc("enc-re", "Personal Injury Re-Exam", "08/20/2026", false, { charges: [charge("c1", "Established Patient Re-Evaluation", "99213", 125)] }),
  ]);
  const caller = makeCaller(store);
  const prev = data(await run(applyMriReviewedTool, caller, { patient_id: "pt-test", mri_date: "08/18/2026", encounter_id: "enc-re", section: "assessment" }));
  assert.match(String(prev.charge_skipped_reason), /Skipped MRI Evaluation charge because this visit is a Re-Exam \(keeping the Established Patient Re-Evaluation charge only\)/);
  assert.equal((prev.charge_preview as Record<string, unknown>).will_add, false);
  assert.equal((prev.macro_preview as Record<string, unknown>).will_apply, true);
  const conf = data(await run(confirmApplyMriReviewedTool, caller, { confirm_token: prev.confirm_token }));
  assert.equal(conf.macro_applied, true);
  assert.equal(conf.charge_added, false);
  assert.ok(conf.charge_skipped_reason);
  const saved = store.encounters.find((e) => e.id === "enc-re")!;
  assert.deepEqual(saved.charges.map((c) => c.procedureCode), ["99213"]);
  assert.match(plain(saved.soap.assessment), /08\/18\/2026/);
});

test("rule 3: MRI Review on Discharge and Initial Exam skips the MRI Evaluation charge", async () => {
  for (const [id, type] of [["enc-dc", "Personal Injury Discharge"], ["enc-ie2", "Personal Injury New Patient"]] as const) {
    const store = makeStore([enc(id, type, "09/15/2026", false)]);
    const caller = makeCaller(store);
    const prev = data(await run(applyMriReviewedTool, caller, { patient_id: "pt-test", mri_date: "09/10/2026", encounter_id: id }));
    assert.match(String(prev.charge_skipped_reason), /Skipped MRI Evaluation charge/);
    data(await run(confirmApplyMriReviewedTool, caller, { confirm_token: prev.confirm_token }));
    assert.equal(store.encounters.find((e) => e.id === id)!.charges.length, 0, type);
  }
});

test("rule 3: regular Office Visit that already has an exam evaluation charge skips MRI Evaluation", async () => {
  const store = makeStore([enc("enc-ov2", "Personal Injury Office Visit", "08/24/2026", false, { charges: [charge("c1", "Established Patient Re-Evaluation", "99213", 125)] })]);
  const caller = makeCaller(store);
  const prev = data(await run(applyMriReviewedTool, caller, { patient_id: "pt-test", mri_date: "08/18/2026", encounter_id: "enc-ov2" }));
  assert.match(String(prev.charge_skipped_reason), /already has an exam evaluation charge/);
});

test("rule 3: regular Office Visit without exam charge still gets the MRI Evaluation charge", async () => {
  const store = makeStore([enc("enc-ov2", "Personal Injury Office Visit", "08/24/2026", false, { charges: [charge("c0", "CMT 3-4", "98941", 95)] })]);
  const caller = makeCaller(store);
  const prev = data(await run(applyMriReviewedTool, caller, { patient_id: "pt-test", mri_date: "08/18/2026", encounter_id: "enc-ov2" }));
  assert.equal(prev.charge_skipped_reason, undefined);
  assert.equal((prev.charge_preview as Record<string, unknown>).will_add, true);
  data(await run(confirmApplyMriReviewedTool, caller, { confirm_token: prev.confirm_token }));
  assert.deepEqual(store.encounters.find((e) => e.id === "enc-ov2")!.charges.map((c) => c.procedureCode), ["98941", "76140"]);
});

// ===========================================================================
// Rule 5: plain-text ROM -> macro chips
// ===========================================================================
const PLAIN_ROM = MACRO_OBJECTIVE.replace(
  /<span class="macro-prompt"[^>]*data-prompt-id="[a-z0-9_]*norm"[^>]*>(\d+)<\/span>/g,
  "$1",
);

test("rule 5: plain-text ROM numbers are re-wrapped into real macro-prompt chips", () => {
  assert.equal((PLAIN_ROM.match(/_norm/g) ?? []).length, 0);
  const lookup = buildRomChipLookup(LIB.templates);
  const r = applyObjectiveRomUpdates(
    PLAIN_ROM,
    [
      { region: "Cervical", movement: "Flexion", degrees: 30 },
      { region: "Cervical", movement: "Right Lat. Flexion", degrees: 20 },
      { region: "Ankle", movement: "Flexion", degrees: 20 },
      { region: "Ankle", movement: "Extension", degrees: 25 },
    ],
    lookup,
  );
  assert.match(r.html, /data-macro-run-id="[^"]+" data-prompt-id="cervical_flexion_60_norm">30<\/span>\/60/);
  assert.match(r.html, /data-prompt-id="cervical_rt_lat_flexion_45_norm">20<\/span>\/45/);
  assert.match(r.html, /data-prompt-id="ankle_dorsiflexion_20_norm">20<\/span>\/50/);
  assert.match(r.html, /data-prompt-id="ankle_plantar_flexion_50_norm">25<\/span>\/20/);
  assert.doesNotMatch(r.html, /\/50\/50/);
});

test("rule 5: existing chips stay intact (no nested chips)", () => {
  const lookup = buildRomChipLookup(LIB.templates);
  const r = applyObjectiveRomUpdates(MACRO_OBJECTIVE, [{ region: "Cervical", movement: "Flexion", degrees: 30 }], lookup);
  assert.match(r.html, /data-prompt-id="cervical_flexion_60_norm">30<\/span>\/60/);
  assert.equal((r.html.match(/macro-prompt/g) ?? []).length, (MACRO_OBJECTIVE.match(/macro-prompt/g) ?? []).length);
});

test("rule 5: goat_update_reexam_findings preview + confirm save re-wrapped chips", async () => {
  const store = makeStore([enc("enc-re", "Personal Injury Re-Exam", "08/20/2026", false, { objective: PLAIN_ROM })]);
  const caller = makeCaller(store);
  const prev = data(await run(updateReexamFindingsTool, caller, {
    patient_id: "pt-test",
    encounter_id: "enc-re",
    rom_updates: [{ region: "Cervical", movement: "Extension", degrees: 20 }],
  }));
  data(await run(confirmUpdateReexamFindingsTool, caller, { confirm_token: prev.confirm_token }));
  const saved = store.encounters.find((e) => e.id === "enc-re")!.soap.objective;
  assert.match(saved, /class="macro-prompt"[^>]*data-prompt-id="cervical_extension_50_norm">20<\/span>\/50/);
});

(async () => {
  for (const [name, fn] of tests) {
    try {
      await fn();
      passed++;
      console.log("PASS", name);
    } catch (err) {
      failed++;
      console.log("FAIL", name);
      console.log(err);
    }
  }
  console.log(`${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
})();
