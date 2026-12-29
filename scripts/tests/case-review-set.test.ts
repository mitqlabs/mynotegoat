/**
 * Shared Case Review patient set: intake and Case Closed left out, cash left
 * out, no calendar-year filter. Made-up names only.
 * Run: npx tsx scripts/tests/case-review-set.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildOfficeCaseReviewItems, officeCaseReviewPatients, uniquePatientCount } from "../../src/lib/case-review-set";
import { getDefaultDashboardWorkspaceSettings } from "../../src/lib/dashboard-workspace-settings";
import type { PatientRecord } from "../../src/lib/mock-data";

const TODAY = "2026-12-16";

const base = (id: string, extra: Partial<PatientRecord> = {}): PatientRecord => ({
  id,
  fullName: "Mock Patient " + id,
  dob: "01/01/1980",
  phone: "555-000-0000",
  attorney: "Lantern Law",
  caseStatus: "Active" as PatientRecord["caseStatus"],
  dateOfLoss: "10/01/2026",
  lastUpdate: "2026-10-01",
  priority: "Normal" as PatientRecord["priority"],
  matrix: { initialExam: "10/05/2026", lien: "Pending" },
  ...extra,
});

const visit = (patientId: string, status: string, date = "2026-10-05") => ({
  patientId,
  patientName: "Mock Patient " + patientId,
  appointmentType: "Personal Injury New Patient",
  status,
  date,
});

const patients = [
  base("open"),
  base("intake", { matrix: {} }),
  base("closed", { caseStatus: "Subpoena" as PatientRecord["caseStatus"] }),
  base("cash", { isCashPatient: true }),
  base("oldYear", { dateOfLoss: "01/15/2025", matrix: { initialExam: "01/20/2025", lien: "Pending" } }),
];
const appointments = [
  visit("open", "Checked Out"),
  visit("intake", "Scheduled", "2026-12-16"),
  visit("closed", "Checked Out"),
  visit("cash", "Checked Out"),
  visit("oldYear", "Checked Out", "2025-01-20"),
];

const open = officeCaseReviewPatients(patients, { appointments, todayIso: TODAY, closedStatuses: ["Subpoena", "RedReq"] });
assert.deepEqual(open.map((p) => p.id).sort(), ["oldYear", "open"]);

const items = buildOfficeCaseReviewItems({
  patients,
  appointments,
  todayIso: TODAY,
  followUp: getDefaultDashboardWorkspaceSettings().patientFollowUp,
  closedStatuses: ["Subpoena", "RedReq"],
  overrides: {},
  clearedIds: new Set(),
});
assert.ok(items.every((i) => i.patientId === "open" || i.patientId === "oldYear"));
assert.ok(items.some((i) => i.patientId === "oldYear"), "no calendar-year filter");
assert.ok(items.some((i) => i.category === "Lien / LOP"), "Lien / LOP stays in the shared Case Review set");
assert.equal(uniquePatientCount(items), 2);

const board = readFileSync(new URL("../../src/components/goat-briefing-board.tsx", import.meta.url), "utf8");
assert.match(board, /buildOfficeCaseReviewItems/);
assert.doesNotMatch(board, /buildFollowUpItems\(patients\)/);
const assistant = readFileSync(new URL("../../src/components/global-goat.tsx", import.meta.url), "utf8");
assert.match(assistant, /buildOfficeCaseReviewItems/);
assert.match(assistant, /officeCaseReviewPatients/);
const screen = readFileSync(new URL("../../src/app/(portal)/patients/page.tsx", import.meta.url), "utf8");
assert.match(screen, /return buildFollowUpItems\(listedPatients, \{/);
assert.doesNotMatch(screen, /buildOfficeCaseReviewItems/);

console.log("case-review-set: all passed");
