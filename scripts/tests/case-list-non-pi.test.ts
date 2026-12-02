/**
 * Case List Non-PI tab: uses isCashPatient, keeps the PI list unchanged,
 * and shows exam/first visit plus package balance without attorney or DOI.
 * Run: npx tsx scripts/tests/case-list-non-pi.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  NON_PI_LABEL,
  earliestOpenVisitDate,
  isNonPiPatient,
  nonPiExamOrFirstVisit,
  nonPiPackageBalance,
} from "../../src/lib/case-kind";
import type { PatientPackage } from "../../src/lib/patient-packages";

assert.equal(NON_PI_LABEL, "Non-PI");
assert.equal(isNonPiPatient({ isCashPatient: true }), true);
assert.equal(isNonPiPatient({ isCashPatient: false }), false);
assert.equal(isNonPiPatient({}), false);
assert.equal(isNonPiPatient(null), false);

const pkg = (over: { price: number; paid: number; status?: PatientPackage["status"] }): PatientPackage => ({
  id: "pkg-1",
  patientId: "p1",
  templateId: "t1",
  purchaseDate: "01/01/2026",
  status: over.status ?? "active",
  visitsUsed: 0,
  countedAppointmentIds: [],
  payments: over.paid ? [{ id: "pay-1", amount: over.paid, date: "01/02/2026" }] : [],
  snapshot: {
    name: "Care",
    totalVisits: 12,
    discountedPrice: over.price,
    items: [],
  },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

assert.equal(nonPiPackageBalance(undefined), null);
assert.equal(nonPiPackageBalance([]), null);
assert.equal(nonPiPackageBalance([pkg({ price: 1200, paid: 400 })]), 800);
assert.equal(nonPiPackageBalance([pkg({ price: 1200, paid: 400 }), pkg({ price: 300, paid: 300 })]), 800);
assert.equal(nonPiPackageBalance([pkg({ price: 500, paid: 100, status: "refunded" })]), null);
assert.equal(nonPiPackageBalance([pkg({ price: 500, paid: 100, status: "refunded" }), pkg({ price: 200, paid: 50 })]), 150);

assert.equal(earliestOpenVisitDate([]), "");
assert.equal(
  earliestOpenVisitDate([
    { date: "2026-03-10", status: "Canceled" },
    { date: "03/02/2026", status: "Checked Out" },
    { date: "2026-03-08", status: "Scheduled" },
  ]),
  "03/02/2026",
);
assert.equal(
  earliestOpenVisitDate([
    { date: "2026-04-01", status: "No Show" },
    { date: "2026-04-02", status: "Cancelled" },
  ]),
  "",
);
assert.equal(nonPiExamOrFirstVisit("11/12/2026", [{ date: "2026-01-01", status: "Checked Out" }]), "11/12/2026");
assert.equal(nonPiExamOrFirstVisit("  ", [{ date: "2026-01-05", status: "Scheduled" }]), "2026-01-05");

const page = readFileSync("src/app/(portal)/patients/page.tsx", "utf8");
assert.match(page, /data-testid="case-list-non-pi-tab"/);
assert.match(page, /\{NON_PI_LABEL\}/);
assert.match(page, /data-testid="case-list-non-pi-table"/);
assert.match(page, /section === "cash"\s*\? matchesPatientListQuery\(searchDraft, \[patient\.fullName, patient\.phone\]\)/);
assert.match(page, /matchesPatientListQuery\(searchDraft, \[patient\.fullName, patient\.attorney\]\)/);
assert.match(page, /if \(section === "pi" && isNonPiPatient\(patient\)\) return false/);
assert.match(page, /if \(section === "cash" && !isNonPiPatient\(patient\)\) return false/);
assert.doesNotMatch(page, /mode === "cases" && patient\.isCashPatient/);
assert.match(page, /mode === "cases" && \(/);
assert.match(page, /setSection\("cash"\)/);
// PI list still has attorney and DOI columns; the Non-PI table does not.
const nonPiTable = page.slice(page.indexOf("data-testid=\"case-list-non-pi-table\""));
const nonPiEnd = nonPiTable.indexOf('activeView === "list" && !(mode === "cases" && section === "cash")');
assert.ok(nonPiEnd > 0, "Non-PI table is followed by the regular list");
const table = nonPiTable.slice(0, nonPiEnd);
assert.match(table, />Patient</);
assert.match(table, />Initial Exam</);
assert.match(table, />Status</);
assert.match(table, />Balance</);
assert.doesNotMatch(table, />Attorney</);
assert.doesNotMatch(table, /dateOfLoss/);
assert.doesNotMatch(table, /Date Of Injury|Date of Injury|Date of Loss/);

const settings = readFileSync("src/app/(portal)/settings/page.tsx", "utf8");
assert.match(settings, /\{NON_PI_LABEL\}/);
assert.equal(settings.includes("\n                          Non-PI\n"), false);

console.log("case-list-non-pi ok");
