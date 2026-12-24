/**
 * Chief Complaints quick glance (Patient Page) + goat_patient_snapshot.
 * Made-up fixtures only. Run: npx tsx scripts/tests/chief-complaints-glance.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { caseChiefComplaints, extractChiefComplaints, extractChiefComplaintsFromSoap, sortComplaintsTopDown, titleCaseComplaint } from "../../src/lib/chief-complaints";
import { resolveSession, type McpCaller } from "../../src/lib/mcp/session";
import type { EncounterNoteTextRow, McpBackend, McpReader, McpUser, PatientRowLite } from "../../src/lib/mcp/reader";
import { runTool } from "../../src/lib/mcp/server";
import { patientSnapshotTool } from "../../src/lib/mcp/tools/snapshot-tool";
import type { ToolDef } from "../../src/lib/mcp/tools/shared";

const MACRO = (list: string) =>
  `<blockquote><span style="font-weight: bolder;"><u>Chief Complaints</u></span></blockquote><blockquote>Mr. Test stated their chief complaints as the following: ${list}.</blockquote><blockquote><b><u>Cervical Exam</u></b></blockquote><blockquote>Abrasions: Unremarkable</blockquote>`;

let pass = 0, fail = 0;
const tests: Array<[string, () => unknown]> = [];
const test = (n: string, f: () => unknown) => tests.push([n, f]);

test("macro: multiple complaints, HTML stripped", () => {
  const hit = extractChiefComplaints(MACRO("neck, upper back, low back, and right shoulder"));
  assert.ok(hit);
  assert.deepEqual(hit!.complaints, ["Neck", "Upper Back", "Low Back", "Right Shoulder"]);
  assert.ok(!/[<>]/.test(hit!.text));
  assert.ok(!/Cervical Exam|Abrasions/.test(hit!.text), "stops at the next section heading");
});

test("macro: single complaint", () => {
  assert.deepEqual(extractChiefComplaints(MACRO("low back"))!.complaints, ["Low Back"]);
});

test("macro body straight from the office macro library fixture", () => {
  const lib = JSON.parse(readFileSync("scripts/tests/fixtures/office-macro-library-all.json", "utf8")) as Array<{ buttonName?: string; body?: string }>;
  const macro = lib.find((m) => m.buttonName === "Chief Complaints");
  assert.ok(macro?.body, "Chief Complaints macro exists");
  const html = macro!.body!.replace("{{MR_MRS_MS_LAST_NAME}}", "Ms. Sample").replace("[[what_are_your_chief_complaints]]", "headaches, neck, left knee");
  assert.deepEqual(extractChiefComplaints(html)!.complaints, ["Headaches", "Neck", "Left Knee"]);
  const unfilled = macro!.body!.replace("{{MR_MRS_MS_LAST_NAME}}", "Ms. Sample");
  assert.equal(extractChiefComplaints(unfilled), null, "an unanswered placeholder is not a complaint");
});

test("bullet and one-per-line formats", () => {
  const bullets = "<p><strong><u>Chief Complaints</u></strong></p><ul><li>neck</li><li>low back</li><li>right knee</li></ul><p><u>Head Exam</u></p>";
  assert.deepEqual(extractChiefComplaints(bullets)!.complaints, ["Neck", "Low Back", "Right Knee"]);
  const lines = "<p><u>Chief Complaints</u></p><p>- neck</p><p>- low back</p><p><b>Cervical Exam</b></p>";
  assert.deepEqual(extractChiefComplaints(lines)!.complaints, ["Neck", "Low Back"]);
});

test("inline 'Chief Complaints:' line and comma list", () => {
  assert.deepEqual(extractChiefComplaints("<p>Chief Complaints: neck, mid-back, left hip</p>")!.complaints, ["Neck", "Mid-Back", "Left Hip"]);
});

test("entities decoded, nbsp cleaned", () => {
  assert.deepEqual(extractChiefComplaints("<p><u>Chief Complaints</u></p><p>neck,&nbsp;low back</p>")!.complaints, ["Neck", "Low Back"]);
});

test("no Chief Complaints macro → null / empty", () => {
  assert.equal(extractChiefComplaints("<p>Cervical rotation is limited. Tender at C5-C6.</p>"), null);
  assert.equal(extractChiefComplaints(""), null);
  assert.equal(extractChiefComplaintsFromSoap({ subjective: "<p>Pain 6/10</p>", objective: "<p>Normal</p>" }), null);
  assert.equal(caseChiefComplaints([]), null);
  assert.equal(caseChiefComplaints([{ id: "a", encounterDate: "01/02/2026", appointmentType: "Personal Injury New Patient", soap: { objective: "Normal" } }]), null);
});

test("Subjective fallback when Objective has no section", () => {
  const hit = extractChiefComplaintsFromSoap({ objective: "<p>Normal</p>", subjective: "<p>Chief Complaints: neck, low back</p>" });
  assert.equal(hit?.section, "subjective");
  assert.deepEqual(hit?.complaints, ["Neck", "Low Back"]);
});

const notes = [
  { id: "re1", encounterDate: "02/10/2026", appointmentType: "Personal Injury Re-Exam", soap: { objective: MACRO("neck") } },
  { id: "np", encounterDate: "01/05/2026", appointmentType: "Personal Injury New Patient", soap: { objective: MACRO("neck, low back, right shoulder") } },
  { id: "tx", encounterDate: "01/07/2026", appointmentType: "Treatment", soap: { objective: "<p>Normal</p>" } },
];

test("case: prefers the Initial Exam / New Patient note", () => {
  const picked = caseChiefComplaints(notes, "01/05/2026");
  assert.equal(picked?.noteId, "np");
  assert.equal(picked?.fallback, false);
  assert.deepEqual(picked?.complaints, ["Neck", "Low Back", "Right Shoulder"]);
});

test("case: falls back to another note when the Initial Exam has no section", () => {
  const n = notes.map((x) => (x.id === "np" ? { ...x, soap: { objective: "<p>Normal</p>" } } : x));
  const picked = caseChiefComplaints(n, "01/05/2026");
  assert.equal(picked?.noteId, "re1");
  assert.equal(picked?.fallback, true);
});

test("case: notes whose SOAP isn't loaded yet are skipped", () => {
  assert.equal(caseChiefComplaints(notes.map((n) => ({ ...n, soap: {}, hydrated: false })), "01/05/2026"), null);
});

test("Patient Page and snapshot share the same helper", () => {
  const ui = readFileSync("src/components/patient-case-file.tsx", "utf8");
  const mcp = readFileSync("src/lib/mcp/chief-complaints.ts", "utf8");
  assert.match(ui, /from "@\/lib\/chief-complaints"/);
  assert.match(mcp, /from "@\/lib\/chief-complaints"/);
  const glance = readFileSync("src/components/quick-glance.tsx", "utf8");
  assert.match(glance, /data-testid="case-chief-complaints"/);
  assert.match(glance, />Chief Complaints</);
  assert.match(glance, /\(chiefComplaints \?\? \[\]\)\.length > 0 &&/, "hidden when empty");
});

// ── goat_patient_snapshot ──
const OWNER = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-16T20:00:00Z");
function pat(id: string, full: string): PatientRowLite {
  return {
    id, full_name: full, dob: "01/02/1990", sex: "Male", phone: "(555) 010-0000", email: null, address: null,
    attorney: "Lantern Law", case_status: "Active", date_of_loss: "01/01/2026", matrix: { initialExam: "01/05/2026" },
    alerts: null, is_cash_patient: false, location_id: null, related_cases: null,
  } as PatientRowLite;
}
const patients = [pat("p1", "Sample, Sam"), pat("p2", "Empty, Eve")];
function note(id: string, pid: string, date: string, type: string, soap: Record<string, string>): EncounterNoteTextRow {
  return { id, patient_id: pid, patient_name: "", provider: "Dr. Wren", appointment_type: type, encounter_date: date, start_time: "09:00", diagnoses: [], charges: [], signed: true, signed_at: null, soap };
}
const noteRows = [
  note("n1", "p1", "01/05/2026", "Personal Injury New Patient", { objective: MACRO("neck, low back, and right shoulder") }),
  note("n2", "p1", "02/10/2026", "Personal Injury Re-Exam", { objective: "<p>Improved</p>" }),
  note("n3", "p2", "01/05/2026", "Personal Injury New Patient", { objective: "<p>Normal</p>" }),
];
let noteReads = 0;
function backend(): McpBackend {
  return {
    getUser: async (t) => (t === "owner" ? ({ id: OWNER, email: "o@example.test", email_confirmed_at: "2026-01-01" } as McpUser) : null),
    readerFor: () =>
      ({
        memberRow: async () => ({ ok: true as const, data: null }),
        profile: async () => ({ ok: true as const, data: { approval_status: "approved", is_admin: false } }),
        kv: async (_w: string, keys: string[]) => { void keys; return { ok: true as const, data: new Map([["casemate.mcp-connector.v1", { enabled: true, timezone: "America/Los_Angeles" }]]) }; },
        patients: async () => ({ ok: true as const, data: patients }),
        appointments: async () => ({ ok: true as const, data: [] }),
        encounters: async () => ({ ok: true as const, data: [] }),
        files: async () => ({ ok: true as const, data: [] }),
        encounterNotesForPatient: async (_w: string, pid: string) => { noteReads++; return { ok: true as const, data: noteRows.filter((n) => n.patient_id === pid) }; },
        encounterNoteById: async () => ({ ok: true as const, data: null }),
      }) as unknown as McpReader,
    auditFor: () => ({ append: async () => true }),
    writerFor: () => ({}) as never,
  };
}
async function caller(): Promise<McpCaller> {
  const r = await resolveSession("owner", backend(), { demoOnly: false });
  assert.ok(r.ok, !r.ok ? r.message : "");
  return (r as { ok: true; caller: McpCaller }).caller;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function snap(patient: string): Promise<Record<string, any>> {
  const r = await runTool(patientSnapshotTool as unknown as ToolDef, await caller(), { patient }, NOW);
  assert.ok(r.ok, `refused: ${!r.ok ? r.refusal : ""}`);
  return (r as { ok: true; data: Record<string, unknown> }).data;
}

test("snapshot: chief_complaints from the Initial Exam macro", async () => {
  noteReads = 0;
  const d = await snap("Sam Sample");
  assert.equal(d.chief_complaints.available, true);
  assert.equal(d.chief_complaints.found, true);
  assert.deepEqual(d.chief_complaints.complaints, ["Neck", "Low Back", "Right Shoulder"]);
  assert.equal(d.chief_complaints.encounter_id, "n1");
  assert.ok(noteReads <= 1, "reads the patient's notes at most once");
  const ui = caseChiefComplaints(noteRows.filter((n) => n.patient_id === "p1").map((n) => ({ id: n.id, encounterDate: n.encounter_date, appointmentType: n.appointment_type, soap: n.soap })), "01/05/2026");
  assert.deepEqual(ui?.complaints, d.chief_complaints.complaints, "same list the Patient Page shows");
});

test("snapshot: no Chief Complaints → found false, empty", async () => {
  const d = await snap("Eve Empty");
  assert.equal(d.chief_complaints.found, false);
  assert.equal(d.chief_complaints.complaints, undefined);
});


test("sorts top-down anatomically and Title Cases (Mike's example)", () => {
  assert.deepEqual(extractChiefComplaints(MACRO("neck, low back, right shoulder, headaches"))!.complaints, ["Headaches", "Neck", "Low Back", "Right Shoulder"]);
});

test("full top-down order: head, neck, upper/mid back, low back, shoulder, elbow/arm, wrist/hand, hip, knee, ankle/foot; others last", () => {
  const input = "dizziness, left foot, right knee, left shoulder, low back, right wrist, mid-back, neck, right hip, left elbow, headaches, right shoulder";
  assert.deepEqual(
    extractChiefComplaints(MACRO(input))!.complaints,
    ["Headaches", "Neck", "Mid-Back", "Low Back", "Left Shoulder", "Right Shoulder", "Left Elbow", "Right Wrist", "Right Hip", "Right Knee", "Left Foot", "Dizziness"],
  );
});

test("same-region Right/Left keep original order; unrecognized keep original order at the end", () => {
  assert.deepEqual(sortComplaintsTopDown(["left knee", "right knee", "numbness", "tingling"]), ["left knee", "right knee", "numbness", "tingling"]);
  assert.deepEqual(sortComplaintsTopDown(["right knee", "left knee", "neck"]), ["neck", "right knee", "left knee"]);
});

test("Title Case keeps acronyms like TMJ and handles hyphens / slashes", () => {
  assert.equal(titleCaseComplaint("tmj"), "TMJ");
  assert.equal(titleCaseComplaint("TMJ"), "TMJ");
  assert.equal(titleCaseComplaint("MID-BACK"), "MID-BACK");
  assert.equal(titleCaseComplaint("mid-back"), "Mid-Back");
  assert.equal(titleCaseComplaint("right arm/forearm"), "Right Arm/Forearm");
  assert.equal(titleCaseComplaint("pain in the neck"), "Pain in the Neck");
});

(async () => {
for (const [n, f] of tests) {
  try { await f(); pass++; console.log("ok  " + n); }
  catch (e) { fail++; console.log("FAIL " + n + "\n" + (e as Error).message); }
}
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
})();
