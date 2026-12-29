/**
 * goat_case_flow / goat_mri_due (read-only): Case Flow rules from the screen
 * (buildFollowUpItems + caseFlowOptions), limited to the shared Case Review
 * patient set (intake and Case Closed left out). Unique-patient counts.
 * Made-up fixtures only.
 * Run: npx tsx scripts/tests/mcp-case-flow.test.ts
 */
import assert from "node:assert/strict";
import { resolveSession, type McpCaller } from "../../src/lib/mcp/session";
import type { AppointmentRowLite, AuditRowInput, EncounterRowLite, McpBackend, McpReader, McpUser, PatientRowLite } from "../../src/lib/mcp/reader";
import { runTool, registeredTools } from "../../src/lib/mcp/server";
import { caseFlowTool, mriDueTool, ageOnOfficeDay, caseFlowCategoryOf } from "../../src/lib/mcp/tools/case-flow-tool";
import { buildFollowUpItems } from "../../src/lib/follow-up-queue";
import { caseFlowOptions } from "../../src/lib/case-flow-options";
import { officeCaseReviewPatients, uniquePatientCount } from "../../src/lib/case-review-set";
import { buildNewPatientIntakeIndex, isInNewPatientIntake } from "../../src/lib/patient-list-intake";
import { normalizeDashboardWorkspaceSettings } from "../../src/lib/dashboard-workspace-settings";
import { buildInitialExamIndex, patientInitialExamIso } from "../../src/lib/initial-exam-date";
import { normalizeOverrides, normalizeClearedIds, toPatientRecord, KEYS } from "../../src/lib/mcp/records";
import type { ToolDef } from "../../src/lib/mcp/tools/shared";

const OWNER = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-16T20:00:00Z"); // 12:00 PM Los Angeles, 12/16/2026
const TODAY = "2026-12-16";

function pat(id: string, full: string, extra: Partial<PatientRowLite> = {}): PatientRowLite {
  return {
    id, full_name: full, dob: "01/02/1990", sex: null, phone: "(555) 010-0000", email: null, address: null,
    attorney: "Lantern Law", case_status: "Active", date_of_loss: "10/01/2026", matrix: { initialExam: "10/05/2026" },
    alerts: null, is_cash_patient: false, location_id: null, related_cases: null, ...extra,
  };
}
const patients: PatientRowLite[] = [
  // MRI sent, no appointment → Appt Not Scheduled
  pat("p1", "Quill, Rosa", { matrix: { initialExam: "10/05/2026", mriSent: "2026-11-02" }, mri_referrals: [{ center: "Maple MRI", regions: ["L-Spine"], sentDate: "11/02/2026" }] }),
  // MRI scheduled, not done → Report Not Received (once past)
  pat("p2", "Quill, Ronan", { matrix: { initialExam: "10/05/2026", mriSent: "2026-10-20", mriScheduled: "2026-11-10" }, mri_referrals: [{ center: "Maple MRI", regions: ["C-Spine"], sentDate: "10/20/2026", scheduledDate: "11/10/2026" }] }),
  // old initial exam, no MRI → Needs Referral
  pat("p3", "Ember, Tobin", { matrix: { initialExam: "09/01/2026" } }),
  // MRI done + report
  pat("p4", "Fable, Nikolay", { matrix: { initialExam: "10/05/2026", mriSent: "2026-10-10", mriScheduled: "2026-10-15", mriDone: "2026-10-15", mriReceived: "2026-10-20", mriReviewed: "2026-10-22" }, mri_referrals: [{ center: "Maple MRI", regions: ["R Knee"], sentDate: "10/10/2026", scheduledDate: "10/15/2026", doneDate: "10/15/2026", reportReceivedDate: "10/20/2026", reportReviewedDate: "10/22/2026" }] }),
  // cash patient: never on Case Flow
  pat("p5", "Cash, Pat", { is_cash_patient: true, attorney: "" }),
  // closed
  pat("p6", "Harbor, Juno", { case_status: "Case Closed", matrix: { initialExam: "08/01/2026" } }),
  // No MRI marked
  pat("p7", "Grove, Mira", { matrix: { initialExam: "09/10/2026" } }),
  // still in New Patient Intake: attorney set, New Patient visit only Scheduled
  pat("p8", "Intake, Nell", { attorney: "Lantern Law", date_of_loss: "12/01/2026", matrix: {} }),
  // Case Closed status used by this office (Subpoena)
  pat("p9", "Closed, Subpoena", { case_status: "Subpoena", matrix: { initialExam: "08/01/2026" } }),
];
const appts: AppointmentRowLite[] = patients.map((p, i) => ({
  id: `a${i}`, patient_id: p.id, patient_name: p.full_name, provider: "Dr. Wren", location: "", appointment_type: "Personal Injury New Patient",
  room: "", date: p.id === "p8" ? "2026-12-16" : "2026-10-05", start_time: "09:00", duration_min: 30, status: p.id === "p8" ? "Scheduled" : "Checked Out",
}));
const kv: Record<string, unknown> = {
  "casemate.office-settings.v1": { officeName: "Test Office" },
  "casemate.mcp-connector.v1": { enabled: true, timezone: "America/Los_Angeles" },
  "casemate.case-statuses.v1": { statuses: [{ name: "Active" }, { name: "Case Closed", isCaseClosed: true }, { name: "Subpoena", isCaseClosed: true }] },
  [KEYS.overrides]: { p7: { patientId: "p7", mriCt: { notNeeded: true } } },
};
const audit: AuditRowInput[] = [];
const writes: string[] = [];
const backend: McpBackend = {
  getUser: async (t) => (t === "tok" ? ({ id: OWNER, email: "o@example.test", email_confirmed_at: "2026-01-01" } as McpUser) : null),
  readerFor: () =>
    new Proxy({
      memberRow: async () => ({ ok: true as const, data: null }),
      profile: async () => ({ ok: true as const, data: { approval_status: "approved", is_admin: false } }),
      kv: async (_w: string, keys: string[]) => ({ ok: true as const, data: new Map(keys.filter((k) => k in kv).map((k) => [k, kv[k]])) }),
      patients: async () => ({ ok: true as const, data: patients }),
      appointments: async () => ({ ok: true as const, data: appts }),
      encounters: async () => ({ ok: true as const, data: [] as EncounterRowLite[] }),
      files: async () => ({ ok: true as const, data: [] }),
      encounterNotesForPatient: async () => ({ ok: true as const, data: [] }),
      encounterNoteById: async () => ({ ok: true as const, data: null }),
    } as unknown as McpReader, {
      get(t, prop) {
        if (!(prop in t)) writes.push(String(prop));
        return (t as Record<string | symbol, unknown>)[prop];
      },
    }) as McpReader,
  auditFor: () => ({ append: async (r: AuditRowInput) => (audit.push(r), true) }),
  writerFor: () => new Proxy({}, { get: (_t, p) => (writes.push("writer." + String(p)), async () => ({ ok: false })) }) as never,
};

let pass = 0;
const tests: Array<[string, () => unknown]> = [];
const test = (n: string, f: () => unknown) => tests.push([n, f]);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = Record<string, any>;

async function caller(): Promise<McpCaller> {
  const r = await resolveSession("tok", backend, { demoOnly: false });
  assert.ok(r.ok, !r.ok ? r.message : "");
  return (r as { ok: true; caller: McpCaller }).caller;
}
async function run(tool: unknown, c: McpCaller, args: unknown): Promise<Loose> {
  const r = await runTool(tool as ToolDef, c, args, NOW);
  assert.ok(r.ok, `refused: ${!r.ok ? r.refusal : ""}`);
  return (r as { ok: true; data: Loose }).data;
}

/** Shared Case Review set: office Case Flow rules, intake and Case Closed left out. */
function reviewRows() {
  const fu = normalizeDashboardWorkspaceSettings(kv[KEYS.dashboard]).patientFollowUp;
  const ids = new Set(appts.filter((a) => a.status !== "Canceled" && a.status !== "No Show").map((a) => a.patient_id));
  const index = buildInitialExamIndex(appts.map((a) => ({ patientId: a.patient_id, patientName: a.patient_name, appointmentType: a.appointment_type, status: a.status, date: a.date })));
  const records = patients.filter((p) => !p.is_cash_patient).map(toPatientRecord);
  const open = officeCaseReviewPatients(records, {
    appointments: appts.map((a) => ({ patientId: a.patient_id, patientName: a.patient_name, appointmentType: a.appointment_type, status: a.status, date: a.date })),
    todayIso: TODAY,
    closedStatuses: ["Case Closed", "Subpoena"],
  });
  return buildFollowUpItems(open, {
    ...caseFlowOptions(fu, ["Case Closed", "Subpoena"], normalizeOverrides(kv[KEYS.overrides])),
    patientIdsWithVisit: ids,
    effectiveInitialExam: (p) => ((p.matrix?.initialExam ?? "").trim() ? p.matrix?.initialExam ?? "" : patientInitialExamIso(p, index)),
    clearedIds: normalizeClearedIds(kv[KEYS.cleared]),
  });
}

const key = (pid: string, cat: string, stage: string) => `${pid}|${cat}|${stage}`;

test("registered as read tools", () => {
  const names = registeredTools({ writesEnabled: false }).map((t) => t.name);
  assert.ok(names.includes("goat_case_flow") && names.includes("goat_mri_due"));
  assert.equal(caseFlowTool.kind, "read");
  assert.equal(mriDueTool.kind, "read");
});

test("goat_case_flow returns the shared Case Review rows", async () => {
  const c = await caller();
  const d = await run(caseFlowTool, c, {});
  const screen = reviewRows();
  assert.deepEqual(
    d.rows.map((r: Loose) => key(r.patient_id, r.category, r.follow_up)).sort(),
    screen.map((i) => key(i.patientId, i.category, i.stage)).sort(),
  );
  assert.ok(!d.rows.some((r: Loose) => r.patient_id === "p5"), "cash patient left out");
  assert.ok(!d.rows.some((r: Loose) => r.patient_id === "p8"), "New Patient Intake left out");
  assert.ok(!d.rows.some((r: Loose) => r.patient_id === "p6" || r.patient_id === "p9"), "Case Closed statuses left out");
  assert.equal(d.count, uniquePatientCount(screen));
  assert.equal(d.row_count, screen.length);
  for (const r of d.rows) {
    const s = screen.find((i) => i.patientId === r.patient_id && i.category === r.category)!;
    assert.equal(r.case_number, s.caseNumber || "");
    assert.equal(r.note, s.note || "");
    if (r.age_days !== null) assert.equal(r.age_days, ageOnOfficeDay(s.anchorDate, TODAY));
  }
});

test("MRI-CT filter and goat_mri_due match the shared Case Review MRI / CT rows", async () => {
  const c = await caller();
  const want = reviewRows().filter((i) => i.category === "MRI / CT").map((i) => key(i.patientId, i.category, i.stage)).sort();
  const a = await run(caseFlowTool, c, { category: "MRI-CT" });
  const b = await run(mriDueTool, c, {});
  const listA = await run(caseFlowTool, c, { category: ["mri"] });
  for (const d of [a, b, listA]) {
    assert.deepEqual(d.rows.map((r: Loose) => key(r.patient_id, r.category, r.follow_up)).sort(), want);
    assert.ok(d.rows.every((r: Loose) => r.category === "MRI / CT"));
  }
  assert.ok(!want.some((k) => k.startsWith("p7|")), "No MRI case is not on the MRI list");
  console.log("   MRI / CT rows:", b.rows.map((r: Loose) => `${r.patient}: ${r.follow_up} (${r.age})`).join("; "));
});

test("follow_up filter, min_age_days, sort oldest first", async () => {
  const c = await caller();
  const d = await run(caseFlowTool, c, { category: "MRI-CT", follow_up: "needs referral" });
  assert.ok(d.rows.length > 0 && d.rows.every((r: Loose) => r.follow_up === "Needs Referral"));
  const all = await run(caseFlowTool, c, {});
  const intakeIndex = buildNewPatientIntakeIndex(appts.map((a) => ({ patientId: a.patient_id, patientName: a.patient_name, appointmentType: a.appointment_type, status: a.status, date: a.date })));
  assert.equal(isInNewPatientIntake(toPatientRecord(patients.find((p) => p.id === "p8")!), intakeIndex, TODAY), true);
  const ages = all.rows.map((r: Loose) => r.age_days ?? -Infinity);
  assert.deepEqual(ages, [...ages].sort((x, y) => y - x));
  const old = await run(caseFlowTool, c, { min_age_days: 60 });
  assert.ok(old.rows.every((r: Loose) => r.age_days >= 60));
});

test("unknown category is refused; bad input refused", async () => {
  const c = await caller();
  const r = await runTool(caseFlowTool as unknown as ToolDef, c, { category: "Surgery" }, NOW);
  assert.equal(r.ok, false);
});

test("category aliases", () => {
  assert.equal(caseFlowCategoryOf("MRI-CT"), "MRI / CT");
  assert.equal(caseFlowCategoryOf("Lien"), "Lien / LOP");
  assert.equal(caseFlowCategoryOf("xray"), "X-Ray");
  assert.equal(caseFlowCategoryOf("Initial Visit"), "Initial Visit");
  assert.equal(caseFlowCategoryOf("nope"), null);
});

test("read-only: no writes and logged in the Activity Log", async () => {
  assert.deepEqual(writes, []);
  assert.ok(audit.some((a) => a.action === "connector.goat_case_flow"));
  assert.ok(audit.some((a) => a.action === "connector.goat_mri_due"));
});

(async () => {
  let fail = 0;
  for (const [n, f] of tests) {
    try {
      await f();
      pass++;
      console.log("ok  " + n);
    } catch (e) {
      fail++;
      console.log("FAIL " + n + "\n", e);
    }
  }
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
