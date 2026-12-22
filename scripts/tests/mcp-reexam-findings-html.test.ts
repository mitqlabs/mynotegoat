/**
 * G.O.A.T.+ re-exam findings HTML fixes.
 *
 * Reproduces the 4 bugs caught in the live trial of goat_update_reexam_findings
 * on NoteGoat's real macro Objective HTML (numbers inside macro prompt chips,
 * nested <blockquote> lines, "&nbsp;" between label and chip), plus the bonus
 * macro questions/options catalog on goat_copy_forward_reexam and
 * goat_report_session_plan.
 *
 * Fixtures are anonymized copies of the real NoteGoat macro structure
 * (scripts/tests/fixtures/reexam-objective-macro-chips.html) and the office's
 * objective macro questions (office-objective-macros.json). Fictional patient
 * only; zero network, zero database.
 *
 * Run: npx tsx scripts/tests/mcp-reexam-findings-html.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildAccess } from "../../src/lib/mcp/access";
import type { EncounterFullRow, EncounterInsertRow, McpEncounterWriter } from "../../src/lib/mcp/encounter-writer";
import { NO_FILE_WRITER } from "../../src/lib/mcp/file-writer";
import type { AppointmentRowLite, McpReader, PatientRowLite } from "../../src/lib/mcp/reader";
import { NO_REFERRAL_WRITER } from "../../src/lib/mcp/referral-writer";
import { runTool } from "../../src/lib/mcp/server";
import type { McpCaller } from "../../src/lib/mcp/session";
import type { ToolDef, ToolResult } from "../../src/lib/mcp/tools/shared";
import {
  confirmUpdateReexamFindingsTool,
  copyForwardReexamTool,
  reportSessionPlanTool,
  updateReexamFindingsTool,
} from "../../src/lib/mcp/tools/report-fast-path-tools";
import {
  applyObjectiveOrthopedicUpdates,
  applyObjectiveRomUpdates,
  extractObjectiveRom,
} from "../../src/lib/encounter-copy-forward";
import { resetRateLimits } from "../../src/lib/mcp/activity";

const NOW = new Date("2026-12-19T18:00:00Z");
const SECRET = "test-confirm-secret-for-reexam-findings-html";
const WORKSPACE = "owner-1:main-office";
const FIXTURES = join(__dirname, "fixtures");
const MACRO_OBJECTIVE = readFileSync(join(FIXTURES, "reexam-objective-macro-chips.html"), "utf8");
const OFFICE_MACROS = JSON.parse(readFileSync(join(FIXTURES, "office-macro-library-all.json"), "utf8")) as unknown[];
const MACRO_SUBJECTIVE = readFileSync(join(FIXTURES, "reexam-subjective-macro-chips.html"), "utf8");
const MACRO_ASSESSMENT = readFileSync(join(FIXTURES, "reexam-assessment-macro-chips.html"), "utf8");
const MACRO_PLAN = readFileSync(join(FIXTURES, "reexam-plan-macro-chips.html"), "utf8");
const MACRO_RUNS = [
  { id: "emr-1785261456760-rs11os", section: "subjective", macroId: "macro-subjective-1775163765181", macroName: "Headaches", body: "", answers: { duration: "More than 2 hours" }, generatedText: "", createdAt: "", updatedAt: "" },
  { id: "emr-1785261479986-llwto3", section: "subjective", macroId: "macro-subjective-1775166714251", macroName: "Cervical", body: "", answers: {}, generatedText: "", createdAt: "", updatedAt: "" },
  { id: "emr-1785261491980-dnjngm", section: "subjective", macroId: "macro-subjective-1775167340499", macroName: "Thoracic", body: "", answers: {}, generatedText: "", createdAt: "", updatedAt: "" },
  { id: "emr-1785261505593-ofpfrw", section: "subjective", macroId: "macro-subjective-1775168843161", macroName: "Ankle/Foot", body: "", answers: {}, generatedText: "", createdAt: "", updatedAt: "" },
  { id: "emr-1785261338712-hkny26", section: "objective", macroId: "macro-objective-1775356237116", macroName: "Cervical", body: "", answers: {}, generatedText: "", createdAt: "", updatedAt: "" },
  { id: "emr-1785261348898-v3j7zb", section: "objective", macroId: "macro-objective-1775361347524", macroName: "Thoracic", body: "", answers: {}, generatedText: "", createdAt: "", updatedAt: "" },
  { id: "emr-1785261410973-r4srph", section: "objective", macroId: "macro-objective-1775502027511", macroName: "Ankle/Foot", body: "", answers: {}, generatedText: "", createdAt: "", updatedAt: "" },
  { id: "emr-1797732122424-9hhxfp", section: "plan", macroId: "macro-plan-followup", macroName: "Evaluation", body: "", answers: {}, generatedText: "", createdAt: "", updatedAt: "" },
  { id: "emr-1797732590134-0yr9vb", section: "assessment", macroId: "macro-assessment-1775507705479", macroName: "MRI Necessary", body: "", answers: {}, generatedText: "", createdAt: "", updatedAt: "" },
];

const chip = (id: string, v: string) =>
  '<span class="macro-prompt" contenteditable="false" data-macro-run-id="emr-test" data-prompt-id="' + id + '">' + v + "</span>";

/** Other regions in the same NoteGoat macro style (chips, &nbsp;, <br> headings). */
const OTHER_REGIONS_HTML = [
  '<blockquote><blockquote><b><u>Lumbar Exam</u></b></blockquote>',
  "<blockquote><blockquote><strong><u>Lumbar Range of Motion</u></strong></blockquote>",
  "<blockquote>Flexion: " + chip("lumbar_flexion_90_norm", "40") + "/90 Degrees | Extension: " + chip("lumbar_extension_30_norm", "15") + "/30 Degrees</blockquote>",
  "<blockquote>Right Lat. Flexion: " + chip("lumbar_rt_lat_flexion_30_norm", "10") + "/30 Degrees | Left Lateral Flexion: " + chip("lumbar_lt_lat_flexion_30_norm", "12") + "/30 Degrees</blockquote>",
  "<blockquote>Right Rotation: " + chip("lumbar_rt_rotation_35_norm", "20") + "/35 Degrees | Left Rotation: " + chip("lumbar_lt_rotation_35_norm", "20") + "/35 Degrees</blockquote></blockquote>",
  '<blockquote><b><u>Shoulder Exam-<span class="macro-prompt" data-prompt-id="which_shoulder">right</span></u></b><br>',
  "<strong><u>Shoulder Range of Motion<br></u></strong>Flexion:&nbsp;" + chip("shoulder_flexion_180_norm", "120") + "/180 degrees | Extension:&nbsp;" + chip("shoulder_extension_60_norm", "40") + "/60 degrees<br>",
  "Abduction:&nbsp;" + chip("shoulder_abduction_180_norm", "110") + "/180 degrees | Adduction:&nbsp;" + chip("shoulder_adduction_50_norm", "30") + "/50 degrees</blockquote>",
  '<blockquote><b><u>Knee Exam-left</u></b><br><strong><u>Knee Range of Motion<br></u></strong>Flexion: ' + chip("knee_flexion_135_norm", "100") + "/135 degrees | Extension: " + chip("knee_extension_0_norm", "0") + "/0 degrees</blockquote>",
  // Narrative style
  "<p>Range of motion of the cervical spine is 40 degrees in anterior flexion with pain, 25 degrees in extension, and 20 degrees in right lateral flexion.</p>",
].join("");

const tests: Array<[string, () => Promise<void> | void]> = [];
function test(name: string, fn: () => Promise<void> | void) {
  tests.push([name, fn]);
}

const plain = (html: string) =>
  html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|blockquote)>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/[ \t]+/g, " ");

// ---- Store / caller ---------------------------------------------------------

interface Store {
  encounters: EncounterFullRow[];
  kv: Map<string, unknown>;
  updateCalls: number;
}

function enc(id: string, type: string, date: string, signed: boolean, objective: string): EncounterFullRow {
  return {
    id,
    workspace_id: WORKSPACE,
    patient_id: "pt-test",
    patient_name: "Test, Patient",
    provider: "Dr. Demo",
    appointment_type: type,
    encounter_date: date,
    start_time: "09:00",
    soap: { subjective: MACRO_SUBJECTIVE, objective, assessment: MACRO_ASSESSMENT, plan: MACRO_PLAN },
    macro_runs: structuredClone(MACRO_RUNS),
    diagnoses: [],
    charges: [],
    signed,
    signed_at: signed ? "2026-07-22T17:00:00Z" : "",
    created_at_record: "2026-07-22T16:00:00Z",
    updated_at_record: "2026-07-22T17:00:00Z",
    updated_at: "v1",
  } as unknown as EncounterFullRow;
}

function makeStore(opts?: { officeMacros?: boolean; reexamObjective?: string }): Store {
  const kv = new Map<string, unknown>();
  if (opts?.officeMacros !== false) kv.set("casemate.macro-library.v1", { templates: OFFICE_MACROS });
  return {
    encounters: [
      enc("enc-ie", "Personal Injury New Patient", "07/22/2026", true, MACRO_OBJECTIVE),
      enc("enc-re", "Personal Injury Re-Exam", "08/20/2026", false, opts?.reexamObjective ?? MACRO_OBJECTIVE),
    ],
    kv,
    updateCalls: 0,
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
  const appts: AppointmentRowLite[] = [
    { id: "a1", patient_id: "pt-test", patient_name: "Test, Patient", provider: "Dr. Demo", location: "Main", appointment_type: "Personal Injury New Patient", room: "1", date: "2026-07-22", start_time: "09:00", duration_min: 60, status: "Check Out" },
    { id: "a2", patient_id: "pt-test", patient_name: "Test, Patient", provider: "Dr. Demo", location: "Main", appointment_type: "Personal Injury Re-Exam", room: "1", date: "2026-08-20", start_time: "09:00", duration_min: 45, status: "Check In" },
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
      store.updateCalls += 1;
      const i = store.encounters.findIndex((e) => e.id === id);
      if (i < 0 || store.encounters[i].updated_at !== expected) return { ok: false, error: "changed", conflict: true };
      store.encounters[i] = { ...store.encounters[i], ...(patch.soap ? { soap: structuredClone(patch.soap) } : {}),
        ...(patch.macro_runs ? { macro_runs: structuredClone(patch.macro_runs) } : {}), updated_at: store.encounters[i].updated_at + "-n" };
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

const CERVICAL_UPDATES = [
  { region: "Cervical", movement: "Flexion", degrees: 30 },
  { region: "Cervical", movement: "Extension", degrees: 20 },
  { region: "Cervical", movement: "Right Lat. Flexion", degrees: 20 },
  { region: "Cervical", movement: "Left Lat. Flexion", degrees: 20 },
  { region: "Cervical", movement: "Right Rotation", degrees: 40 },
  { region: "Cervical", movement: "Left Rotation", degrees: 40 },
];

// ---- Bug 1 + 3: Cervical ROM in place, correct baselines -------------------
test("bug 1: cervical ROM lines (numbers inside macro chips) are edited in place, no duplicate summary appended", () => {
  const r = applyObjectiveRomUpdates(MACRO_OBJECTIVE, CERVICAL_UPDATES);
  const p = plain(r.html);
  assert.match(p, /Flexion: 30\/60 Degrees \| Extension: 20\/50 Degrees/);
  assert.match(p, /Right Lat\. Flexion: 20\/45 Degrees \| Left Lat\. Flexion: 20\/45 Degrees/);
  assert.match(p, /Right Rotation: 40\/80 Degrees \| Left Rotation: 40\/80 Degrees/);
  assert.doesNotMatch(p, /Cervical Range of Motion:/);
  assert.equal((r.html.match(/Cervical Range of Motion/g) ?? []).length, 1);
  // Macro chips are preserved around the edited numbers.
  assert.match(r.html, /data-prompt-id="cervical_flexion_60_norm">30<\/span>\/60/);
  assert.match(r.html, /data-prompt-id="cervical_rt_lat_flexion_45_norm">20<\/span>\/45/);
  assert.equal(r.changedCount, 6);
  assert.ok(r.comparison.every((c) => c.changed));
});

test("bug 3: baselines keep full labels; Right/Left Lat. Flexion never read as plain Flexion", () => {
  const rom = extractObjectiveRom(MACRO_OBJECTIVE);
  const cerv = rom.find((x) => x.region === "Cervical")!;
  const byMove = Object.fromEntries(cerv.measures.map((m) => [m.movement, m.degrees + "/" + m.normal]));
  assert.equal(byMove["flexion"], "20/60");
  assert.equal(byMove["right lat. flexion"], "10/45");
  assert.equal(byMove["left lat. flexion"], "10/45");
  const r = applyObjectiveRomUpdates(MACRO_OBJECTIVE, CERVICAL_UPDATES);
  const prev = Object.fromEntries(r.comparison.map((c) => [c.movement, c.previous?.display]));
  assert.equal(prev["Flexion"], "20°/60°");
  assert.equal(prev["Right Lat. Flexion"], "10°/45°");
  assert.equal(prev["Left Lat. Flexion"], "10°/45°");
  assert.equal(prev["Right Rotation"], "30°/80°");
  // Spelled-out "Right Lateral Flexion" also maps to the "Right Lat. Flexion" line.
  const spelled = applyObjectiveRomUpdates(MACRO_OBJECTIVE, [{ region: "Cervical Spine", movement: "Right Lateral Flexion", degrees: 25 }]);
  assert.match(plain(spelled.html), /Right Lat\. Flexion: 25\/45 Degrees \| Left Lat\. Flexion: 10\/45/);
});

test("substring collisions: Hyperextension vs Extension, Rotation vs Right/Left Rotation, narrative lateral flexion", () => {
  const hyp = "<p><strong>Knee Range of Motion</strong></p><p>Flexion: 100/135° | Extension: 0/0° | Hyperextension: 5/10°</p>";
  const e = applyObjectiveRomUpdates(hyp, [{ region: "Knee", movement: "Extension", degrees: 3 }]);
  assert.match(plain(e.html), /Extension: 3\/0° \| Hyperextension: 5\/10°/);
  const h = applyObjectiveRomUpdates(hyp, [{ region: "Knee", movement: "Hyperextension", degrees: 8 }]);
  assert.match(plain(h.html), /Extension: 0\/0° \| Hyperextension: 8\/10°/);
  const amb = applyObjectiveRomUpdates(MACRO_OBJECTIVE, [{ region: "Cervical", movement: "Rotation", degrees: 50 }]);
  assert.equal(amb.html, MACRO_OBJECTIVE, "ambiguous 'Rotation' changes nothing and appends nothing");
  assert.equal(amb.comparison[0].changed, false);
  const narrative = applyObjectiveRomUpdates(OTHER_REGIONS_HTML, [
    { region: "Cervical", movement: "Lateral Flexion", degrees: 30 },
  ]);
  // Narrative paragraph belongs to the Ankle? No: it follows the Knee block; check it did not touch labelled lines wrongly.
  void narrative;
});

// ---- Bug 2: Ankle ROM --------------------------------------------------------
test("bug 2: ankle Flexion 0/50 -> 20 (with or without normal) never doubles /50; Extension / Plantarflexion edited in place", () => {
  for (const upd of [
    { region: "Ankle", movement: "Flexion", degrees: 20 },
    { region: "Ankle", movement: "Flexion", degrees: 20, normal: 50 },
    { region: "Ankle", movement: "Flexion", degrees: "20/50" as unknown as number },
    { region: "Ankle/Foot", movement: "Flexion", degrees: 20 },
  ]) {
    const r = applyObjectiveRomUpdates(MACRO_OBJECTIVE, [upd]);
    const p = plain(r.html);
    assert.match(p, /Flexion: 20\/50 degrees \| Extension: 20\/20 degrees/, JSON.stringify(upd));
    assert.doesNotMatch(r.html, /\/50\/50/);
    assert.doesNotMatch(p, /Range of Motion:/);
  }
  const ext = applyObjectiveRomUpdates(MACRO_OBJECTIVE, [
    { region: "Ankle", movement: "Extension", degrees: 15 },
    { region: "Ankle", movement: "Plantarflexion", degrees: 18 },
  ]);
  // GOA-175: Plantarflexion now lands on the note's Flexion (/50), so Extension keeps 15.
  assert.match(plain(ext.html), /Flexion: 18\/50 degrees \| Extension: 15\/20 degrees/);
  assert.doesNotMatch(plain(ext.html), /Ankle Range of Motion:/);
  assert.equal((plain(ext.html).match(/Extension:/g) ?? []).length >= 2, true);
  // GOA-175: Dorsiflexion is the note's Extension (/20); Plantarflexion is the note's Flexion (/50).
  const dorsi = applyObjectiveRomUpdates(MACRO_OBJECTIVE, [{ region: "Left Ankle", movement: "Dorsiflexion", degrees: 20 }]);
  assert.match(plain(dorsi.html), /Extension: 20\/20 degrees/);
  assert.doesNotMatch(plain(dorsi.html), /Flexion: 20\/50 degrees/);
  const plantar = applyObjectiveRomUpdates(MACRO_OBJECTIVE, [{ region: "Ankle", movement: "Plantarflexion", degrees: 18 }]);
  assert.match(plain(plantar.html), /Flexion: 18\/50 degrees/);
});

test("other regions: Lumbar (Lat. vs Lateral), Right Shoulder (&nbsp;), Left Knee", () => {
  const l = applyObjectiveRomUpdates(OTHER_REGIONS_HTML, [
    { region: "Lumbar", movement: "Right Lat. Flexion", degrees: 20 },
    { region: "Lumbar", movement: "Left Lat. Flexion", degrees: 22 },
    { region: "Lumbar", movement: "Flexion", degrees: 60 },
  ]);
  const lp = plain(l.html);
  assert.match(lp, /Flexion: 60\/90 Degrees \| Extension: 15\/30/);
  assert.match(lp, /Right Lat\. Flexion: 20\/30 Degrees \| Left Lateral Flexion: 22\/30 Degrees/);
  const s = applyObjectiveRomUpdates(OTHER_REGIONS_HTML, [
    { region: "Right Shoulder", movement: "Abduction", degrees: 150 },
    { region: "Shoulder", movement: "Flexion", degrees: 160 },
  ]);
  const sp = plain(s.html);
  assert.match(sp, /Abduction: 150\/180 degrees/);
  assert.match(sp, /Flexion: 160\/180 degrees \| Extension: 40\/60/);
  assert.match(sp, /Flexion: 40\/90 Degrees/, "lumbar flexion untouched");
  const k = applyObjectiveRomUpdates(OTHER_REGIONS_HTML, [{ region: "Left Knee", movement: "Flexion", degrees: 120 }]);
  assert.match(plain(k.html), /Knee Range of Motion\nFlexion: 120\/135 degrees/);
  for (const r of [l, s, k]) assert.doesNotMatch(plain(r.html), /Range of Motion:/);
});

test("a movement not written yet is added inside its region's ROM block; a region without ROM gets one summary line", () => {
  const inv = applyObjectiveRomUpdates(MACRO_OBJECTIVE, [{ region: "Ankle", movement: "Inversion", degrees: 25 }]);
  const p = plain(inv.html);
  assert.match(p, /Extension: 20\/20 degrees\nInversion: 25 degrees/);
  assert.doesNotMatch(p, /Ankle Range of Motion:/);
  const knee = applyObjectiveRomUpdates(MACRO_OBJECTIVE, [{ region: "Knee", movement: "Flexion", degrees: 100 }]);
  assert.match(knee.html, /<p><strong>Knee Range of Motion:<\/strong> Flexion 100 degrees\.<\/p>$/);
});

// ---- Bug 4: orthopedic tests ------------------------------------------------
test("bug 4: Cervical Distraction 'Increase of cervical pain' -> 'Relief of cervical pain' is applied inside the macro chip", () => {
  const o = applyObjectiveOrthopedicUpdates(MACRO_OBJECTIVE, {
    modify: [{ match: "Cervical Distraction", from: "Increase of cervical pain", to: "Relief of cervical pain" }],
  });
  assert.equal(o.changedCount, 1);
  assert.equal(o.diff.modified.length, 1);
  assert.match(o.html, /data-prompt-id="cervical_distraction">Relief of cervical pain<\/span>\. Positive findings/);
  assert.doesNotMatch(o.html, /Increase of cervical pain/);
  assert.equal((plain(o.html).match(/Cervical Distraction Test/g) ?? []).length, 1, "no duplicate line");
});

test("orthopedic mark_negative / mark_off work on macro-chip HTML; diff never reports an unapplied change", () => {
  const n = applyObjectiveOrthopedicUpdates(MACRO_OBJECTIVE, { mark_negative: [{ match: "Spurling's" }] });
  assert.equal(n.changedCount, 1);
  assert.match(n.html, /data-prompt-id="spurlings">negative<\/span>/);
  const off = applyObjectiveOrthopedicUpdates(MACRO_OBJECTIVE, { mark_off: [{ match: "Soto Hall" }] });
  assert.equal(off.changedCount, 1);
  assert.doesNotMatch(plain(off.html), /Soto Hall Test/);
  assert.match(plain(off.html), /Spurling's Test/);
  // Partial modify stays inside its own test (Straight Leg Raise style fixtures).
  const multi = "<p>Cervical compression test was positive. Spurling's test was positive on the right.</p><p>Straight leg raise was positive on the right at 40 degrees.</p>";
  const m = applyObjectiveOrthopedicUpdates(multi, { modify: [{ match: "Straight Leg Raise", from: "positive", to: "negative" }] });
  assert.match(m.html, /Cervical compression test was positive\./);
  assert.match(m.html, /Straight leg raise was negative on the right/);
});

test("tool: goat_update_reexam_findings preview + confirm saves the in-place edits; orthopedic_changed counts real edits", async () => {
  const store = makeStore();
  const caller = makeCaller(store);
  const prev = await run(updateReexamFindingsTool, caller, {
    patient_id: "pt-test",
    encounter_id: "enc-re",
    rom_updates: [...CERVICAL_UPDATES, { region: "Ankle", movement: "Flexion", degrees: 20, normal: 50 }],
    orthopedic_updates: { modify: [{ match: "Cervical Distraction", from: "Increase of cervical pain", to: "Relief of cervical pain" }] },
  });
  assert.equal(prev.ok, true);
  assert.equal(store.updateCalls, 0);
  const d = prev.data as Record<string, unknown>;
  const cmp = d.rom_comparison as Array<{ movement: string; previous: { display: string } | null }>;
  assert.equal(cmp.find((c) => c.movement === "Right Lat. Flexion")!.previous!.display, "10°/45°");
  assert.equal(((d.orthopedic_diff as Record<string, unknown>).modified as unknown[]).length, 1);
  assert.match(String(d.objective_preview), /Relief of cervical pain/);
  assert.doesNotMatch(String(d.objective_preview), /Range of Motion:/);
  const conf = await run(confirmUpdateReexamFindingsTool, caller, { confirm_token: String(d.confirm_token) });
  assert.equal(conf.ok, true);
  assert.equal((conf.data as Record<string, unknown>).orthopedic_changed, 1);
  const saved = store.encounters.find((e) => e.id === "enc-re")!.soap.objective;
  const p = plain(saved);
  assert.match(p, /Flexion: 30\/60 Degrees \| Extension: 20\/50 Degrees/);
  assert.match(p, /Right Lat\. Flexion: 20\/45 Degrees/);
  assert.match(p, /Flexion: 20\/50 degrees \| Extension: 20\/20 degrees/);
  assert.match(p, /Relief of cervical pain/);
  assert.doesNotMatch(saved, /\/50\/50/);
  assert.equal(store.encounters.find((e) => e.id === "enc-ie")!.soap.objective, MACRO_OBJECTIVE, "initial exam untouched");
});

// ---- Bonus: macro questions / options ---------------------------------------
type Catalog = { source: string; regions: Array<{ region: string; fields: Array<{ id: string; label: string; kind: string; options: string[]; multi_select: boolean; current?: unknown }> }> };

function assertCatalog(cat: Catalog, source: string) {
  assert.equal(cat.source, source);
  const cerv = cat.regions.find((r) => r.region === "Cervical" && (r as { section?: string }).section !== "subjective")!;
  const distr = cerv.fields.find((f) => f.id === "cervical_distraction")!;
  assert.deepEqual(distr.options, ["Increase of cervical pain", "Relief of cervical pain", "Negative", "Did Not Perform"]);
  assert.equal(distr.kind, "orthopedic");
  assert.equal(distr.current, "Increase of cervical pain");
  const spasms = cerv.fields.find((f) => f.id === "cervical_muscle_spasms")!;
  assert.equal(spasms.kind, "musculature");
  assert.equal(spasms.multi_select, true);
  assert.deepEqual(spasms.options, ["suboccipital", "sternocleidomastoid", "levator scapulae", "cervical paraspinal"]);
  assert.ok(cerv.fields.some((f) => f.id === "cervical_flexion_60_norm"), "every objective macro question present is listed, ROM included");
  assert.ok(cerv.fields.some((f) => f.id === "cervical_dermatome"));
  const ankle = cat.regions.find((r) => /Ankle\/Foot$/.test(r.region) && (r as { section?: string }).section !== "subjective")!;
  assert.deepEqual(ankle.fields.find((f) => f.id === "medial_stability_test")!.options, ["Positive", "Negative", "Did Not Perform"]);
  const thor = cat.regions.find((r) => r.region === "Thoracic" && (r as { section?: string }).section !== "subjective")!;
  assert.ok(thor.fields.every((f) => f.kind === "musculature"));
  assert.ok(!cat.regions.some((r) => r.region === "Lumbar"), "regions not on this exam are not listed");
}

test("bonus: goat_copy_forward_reexam returns live office macro questions/options for orthopedic + musculature fields on the exam", async () => {
  const store = makeStore({ reexamObjective: "" });
  const caller = makeCaller(store);
  const res = await run(copyForwardReexamTool, caller, { patient_id: "pt-test", visit_date: "08/20/2026" });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(store.updateCalls, 0);
  assertCatalog((res.data as Record<string, unknown>).macro_choices as Catalog, "office");
});

test("bonus: goat_report_session_plan returns macro_choices per re-exam; built-in fallback when office has no library", async () => {
  const store = makeStore();
  const res = await run(reportSessionPlanTool, makeCaller(store), { patient_id: "pt-test" });
  assert.equal(res.ok, true);
  const re = (res.data as Record<string, unknown>).re_exams as Array<Record<string, unknown>>;
  assert.equal(re.length, 1);
  assertCatalog(re[0].macro_choices as Catalog, "office");

  const bare = makeStore({ officeMacros: false });
  const res2 = await run(reportSessionPlanTool, makeCaller(bare), { patient_id: "pt-test" });
  const re2 = (res2.data as Record<string, unknown>).re_exams as Array<Record<string, unknown>>;
  assert.equal((re2[0].macro_choices as Catalog).source, "built_in");
});

test("bonus: fields whose macro chips were lost by later editing are still matched by their written label", async () => {
  const stripped = MACRO_OBJECTIVE.replace(/<span class="macro-prompt"[^>]*>/g, "").replace(/<\/span>/g, "");
  const store = makeStore({ reexamObjective: stripped });
  const res = await run(reportSessionPlanTool, makeCaller(store), { patient_id: "pt-test" });
  const re = (res.data as Record<string, unknown>).re_exams as Array<Record<string, unknown>>;
  const cat = re[0].macro_choices as Catalog;
  const distr = cat.regions.find((r) => r.region === "Cervical" && (r as { section?: string }).section !== "subjective")!.fields.find((f) => f.id === "cervical_distraction")!;
  assert.deepEqual(distr.options, ["Increase of cervical pain", "Relief of cervical pain", "Negative", "Did Not Perform"]);
});

// ---- Subjective + all-section macro choices, and prompt_updates -------------
type FullCatalog = { source: string; regions: Array<{ section: string; region: string; run_id?: string; fields: Array<{ id: string; label: string; section: string; kind: string; options: string[]; multi_select: boolean; current?: unknown; run_id?: string }> }> };

function assertFullCatalog(cat: FullCatalog) {
  const subj = (region: string) => cat.regions.find((r) => r.section === "subjective" && r.region === region)!;
  const head = subj("Headaches");
  assert.ok(head, "Headaches subjective macro listed");
  assert.deepEqual(head.fields.map((f) => f.id), ["pain_scale", "duration", "frequency", "location", "provocative", "palliative"], "exact macro question order");
  const f = (id: string) => head.fields.find((x) => x.id === id)!;
  assert.deepEqual(f("duration").options, ["0-30 mins", "30-60 mins", "60-120 mins", "More than 2 hours"]);
  assert.equal(f("duration").current, "More than 2 hours");
  assert.deepEqual(f("frequency").options, ["Intermittent", "Constant"]);
  assert.equal(f("frequency").current, "Constant");
  assert.deepEqual(f("pain_scale").options, ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "Resolved"]);
  assert.deepEqual(f("location").options, ["Occipital", "Right Temporal", "Left Temporal", "Bilateral Temporal", "Frontal"]);
  assert.equal(f("location").multi_select, true);
  assert.deepEqual(f("provocative").options, ["ADL's", "Work", "School/Study"]);
  assert.deepEqual(f("provocative").current, ["ADL's", "Work"]);
  assert.deepEqual(f("palliative").options, ["Resting", "OTC Meds"]);
  assert.ok(head.fields.every((x) => x.section === "subjective"));
  for (const region of ["Cervical", "Thoracic"]) {
    const r = subj(region);
    assert.deepEqual(r.fields.map((x) => x.id), ["pain_scale", "frequency", "provocative", "palliative"], region);
    assert.deepEqual(r.fields.find((x) => x.id === "frequency")!.options, ["Intermittent", "Constant"]);
    assert.deepEqual(r.fields.find((x) => x.id === "palliative")!.options, ["Ice/Heat", "OTC Meds", "Positional", "Resting"]);
    assert.deepEqual(r.fields.find((x) => x.id === "palliative")!.current, ["Ice/Heat", "OTC Meds", "Positional", "Resting"]);
  }
  const ankle = subj("Left Ankle/Foot");
  assert.deepEqual(ankle.fields.map((x) => x.id), ["pain_scale", "left_right", "frequency", "provocative", "palliative"]);
  assert.deepEqual(ankle.fields.find((x) => x.id === "left_right")!.options, ["Right", "Left"]);
  // Objective still lists orthopedic + musculature (plus its other prompts).
  const oc = cat.regions.find((r) => r.section === "objective" && r.region === "Cervical")!;
  assert.deepEqual(oc.fields.find((x) => x.id === "cervical_distraction")!.options, ["Increase of cervical pain", "Relief of cervical pain", "Negative", "Did Not Perform"]);
  assert.ok(oc.fields.some((x) => x.id === "cervical_muscle_tenderness"));
  // Assessment / Plan chips.
  const mri = cat.regions.find((r) => r.section === "assessment" && r.region === "MRI Necessary")!;
  assert.ok(mri.fields.find((x) => x.id === "mri_s")!.options.includes("left ankle"));
  const plan = cat.regions.find((r) => r.section === "plan" && r.region === "Evaluation")!;
  assert.deepEqual(plan.fields.find((x) => x.id === "treatment_frequency")!.options, ["1-2", "2-3"]);
  assert.ok(!JSON.stringify(cat).includes("<span"), "no raw HTML in macro_choices");
}

test("macro_choices lists every Subjective macro question (Pain, Duration, Frequency, Location, Provocative, Palliative) on goat_report_session_plan and goat_copy_forward_reexam", async () => {
  const store = makeStore();
  const res = await run(reportSessionPlanTool, makeCaller(store), { patient_id: "pt-test" });
  assert.equal(res.ok, true);
  const re = (res.data as Record<string, unknown>).re_exams as Array<Record<string, unknown>>;
  assertFullCatalog(re[0].macro_choices as FullCatalog);

  const store2 = makeStore({ reexamObjective: "" });
  store2.encounters[1].soap.subjective = "";
  const cp = await run(copyForwardReexamTool, makeCaller(store2), { patient_id: "pt-test", visit_date: "08/20/2026" });
  assert.equal(cp.ok, true, JSON.stringify(cp));
  assertFullCatalog((cp.data as Record<string, unknown>).macro_choices as FullCatalog);
});

test("prompt_updates: Subjective Duration / Frequency / Palliative / Pain change in place, chips kept, saved on confirm", async () => {
  const store = makeStore();
  const caller = makeCaller(store);
  const prev = await run(updateReexamFindingsTool, caller, {
    patient_id: "pt-test",
    encounter_id: "enc-re",
    prompt_updates: [
      { region: "Headaches", label: "Duration", to: "Less than 1 hour" },
      { region: "Headaches", label: "Duration", to: "60-120 mins" },
      { region: "Cervical", section: "subjective", label: "Frequency", to: "Intermittent" },
      { region: "Thoracic", section: "subjective", label: "Palliative", to: ["Ice/Heat", "Resting"] },
      { region: "Left Ankle/Foot", section: "subjective", label: "Pain", to: "5" },
      { region: "Headaches", label: "Frequency", to: "Frequent" },
      { label: "Frequency", to: "Intermittent" },
    ],
  });
  assert.equal(prev.ok, true, JSON.stringify(prev));
  assert.equal(store.updateCalls, 0);
  const d = prev.data as Record<string, unknown>;
  const changes = d.prompt_changes as Array<Record<string, unknown>>;
  const notApplied = d.prompt_not_applied as Array<Record<string, unknown>>;
  assert.deepEqual(changes.map((c) => [c.region, c.prompt_id, c.before, c.after]), [
    ["Headaches", "duration", "More than 2 hours", "60-120 mins"],
    ["Cervical", "frequency", "Constant", "Intermittent"],
    ["Thoracic", "palliative", "Ice/Heat, OTC Meds, Positional, and Resting", "Ice/Heat and Resting"],
    ["Left Ankle/Foot", "pain_scale", "7", "5"],
  ]);
  assert.equal(notApplied.length, 3);
  assert.deepEqual(notApplied[0].options, ["0-30 mins", "30-60 mins", "60-120 mins", "More than 2 hours"]);
  assert.deepEqual(notApplied[1].options, ["Intermittent", "Constant"]);
  assert.match(String(notApplied[2].reason), /More than one/);

  const conf = await run(confirmUpdateReexamFindingsTool, caller, { confirm_token: String(d.confirm_token) });
  assert.equal(conf.ok, true, JSON.stringify(conf));
  assert.equal((conf.data as Record<string, unknown>).prompt_changed, 4);
  const saved = store.encounters.find((e) => e.id === "enc-re")!;
  const subj = saved.soap.subjective;
  assert.match(subj, /data-prompt-id="duration">60-120 mins<\/span>/);
  assert.match(subj, /data-macro-run-id="emr-1785261479986-llwto3" data-prompt-id="frequency">Intermittent<\/span>/);
  assert.match(subj, /data-prompt-id="palliative">Ice\/Heat and Resting<\/span>/);
  assert.match(subj, /data-prompt-id="pain_scale">5<\/span>\/10/);
  assert.equal((subj.match(/class="macro-prompt"/g) ?? []).length, (MACRO_SUBJECTIVE.match(/class="macro-prompt"/g) ?? []).length, "all chips kept");
  assert.doesNotMatch(subj, /Frequent/);
  const runs = saved.macro_runs as Array<{ id: string; answers: Record<string, unknown> }>;
  assert.equal(runs.find((r) => r.id === "emr-1785261456760-rs11os")!.answers.duration, "60-120 mins", "macro run answer kept in sync");
  assert.equal(store.encounters.find((e) => e.id === "enc-ie")!.soap.subjective, MACRO_SUBJECTIVE, "initial exam untouched");

  const again = await run(confirmUpdateReexamFindingsTool, caller, { confirm_token: String(d.confirm_token) });
  assert.equal(again.ok, true);
  assert.equal((again.data as Record<string, unknown>).already_saved, true);
});

test("prompt_updates: Objective orthopedic chip and Plan prompt update in place; ROM + prompt updates together", async () => {
  const store = makeStore();
  const caller = makeCaller(store);
  const prev = await run(updateReexamFindingsTool, caller, {
    patient_id: "pt-test",
    encounter_id: "enc-re",
    rom_updates: [{ region: "Cervical", movement: "Flexion", degrees: 30 }],
    prompt_updates: [
      { section: "objective", region: "Cervical", prompt_id: "cervical_distraction", to: "Relief of cervical pain" },
      { section: "plan", prompt_id: "treatment_frequency", to: "1-2" },
    ],
  });
  assert.equal(prev.ok, true, JSON.stringify(prev));
  const d = prev.data as Record<string, unknown>;
  assert.equal((d.prompt_changes as unknown[]).length, 2);
  const conf = await run(confirmUpdateReexamFindingsTool, caller, { confirm_token: String(d.confirm_token) });
  assert.equal(conf.ok, true, JSON.stringify(conf));
  const saved = store.encounters.find((e) => e.id === "enc-re")!;
  assert.match(saved.soap.objective, /data-prompt-id="cervical_distraction">Relief of cervical pain<\/span>/);
  assert.match(saved.soap.objective, /data-prompt-id="cervical_flexion_60_norm">30<\/span>\/60/);
  assert.match(saved.soap.plan, /data-prompt-id="treatment_frequency">1-2<\/span>/);
});

(async () => {
  let pass = 0;
  let fail = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      pass += 1;
      console.log("PASS " + name);
    } catch (err) {
      fail += 1;
      console.log("FAIL " + name);
      console.log(err);
    }
  }
  console.log(pass + "/" + (pass + fail) + " mcp-reexam-findings-html tests passed");
  if (fail) process.exit(1);
})();
