/**
 * Additional Details: RedReq Sent date (formerly labeled "RedReq Signed"), field order, and
 * "RedReq Sent To Paid" span (dash when either date is missing).
 * Run: npx tsx scripts/tests/redreq-signed.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { formatMonthDaySpan, monthDaySpan } from "../../src/lib/discharge-date";

const caseFile = readFileSync("src/components/patient-case-file.tsx", "utf8");
const mockData = readFileSync("src/lib/mock-data.ts", "utf8");
const patientsPage = readFileSync("src/app/(portal)/patients/page.tsx", "utf8");

assert.ok(mockData.includes('| "redReqSigned"'), "matrix type includes redReqSigned");
assert.ok(mockData.includes('"redReqSigned"'), "matrix field list keeps redReqSigned on load");
assert.ok(caseFile.includes("patient.matrix?.redReqSigned"), "the card reads the date from the case matrix");
assert.ok(caseFile.includes("redReqSigned: toIsoDateFromUsDate(redReqSignedDate)"), "the date saves on the case matrix like R&B Sent");
assert.ok(!caseFile.includes("localStorage") || !/redReqSigned[\s\S]{0,80}localStorage/.test(caseFile), "RedReq is not stored only in localStorage");

const fieldsAt = caseFile.indexOf('data-testid="additional-details-fields"');
assert.ok(fieldsAt > -1, "fields grid is marked");
const fields = caseFile.slice(fieldsAt - 120, caseFile.indexOf('data-testid="redreq-signed-to-paid"'));
const order = ["Discharge", "$ Billed", "$ Paid Amount", "R&B Sent", "RedReq Sent", "Paid Date"].map((label) => fields.indexOf(label));
assert.ok(order.every((n) => n > -1), "every field is in the grid");
assert.deepEqual(
  order,
  [...order].sort((a, b) => a - b),
  "column 1 is Discharge / Billed / Paid Amount, column 2 is R&B Sent / RedReq Sent / Paid Date",
);
assert.ok(fields.includes("sm:grid-cols-2"), "two columns on wider screens");
assert.ok(caseFile.includes("RedReq Sent To Paid:"), "stats line sits in the card");
const rbToPaidAt = caseFile.indexOf("R&amp;B To Paid:");
const redReqToPaidAt = caseFile.indexOf("RedReq Sent To Paid:");
assert.ok(rbToPaidAt > -1 && redReqToPaidAt > rbToPaidAt, "RedReq Sent To Paid is directly under R&B To Paid");

assert.equal(formatMonthDaySpan(monthDaySpan("10/01/2026", "11/04/2026")), "1 month, 3 days");
assert.equal(formatMonthDaySpan(monthDaySpan("", "11/04/2026")), "-");
assert.equal(formatMonthDaySpan(monthDaySpan("10/01/2026", "")), "-");
assert.equal(formatMonthDaySpan(monthDaySpan("", "")), "-");
assert.equal(formatMonthDaySpan(monthDaySpan("11/04/2026", "10/01/2026")), "-", "end before start is a dash, never throws");

assert.ok(patientsPage.includes('{ label: "RedReq Sent", key: "redReqSigned" }'));
assert.ok(patientsPage.includes('{ label: "RedReq Sent To Paid", key: "redReqSignedToPaid" }'));
assert.ok(patientsPage.includes("patient.matrix?.redReqSigned ?? \"\""));

// The rename only changes labels: stored keys stay, the old "Signed" label is gone from the UI.
assert.ok(!caseFile.includes("RedReq Signed"), "case file no longer shows the old label");
assert.ok(!patientsPage.includes("RedReq Signed"), "patients list no longer shows the old label");
const mergeModal = readFileSync("src/components/merge-patients-modal.tsx", "utf8");
assert.ok(mergeModal.includes('{ key: "redReqSigned", label: "RedReq Sent" }'), "merge keeps the key, shows RedReq Sent");
assert.ok(readFileSync("src/lib/macro-date-sources.ts", "utf8").includes('{ id: "redReqSigned", label: "RedReq Sent" }'), "Fill From keeps the id, shows RedReq Sent");
assert.ok(readFileSync("src/lib/report-templates.ts", "utf8").includes('{ token: "REDREQ_SIGNED_DATE", label: "RedReq Sent Date" }'), "report token unchanged, label RedReq Sent Date");
// Legacy import still reads old "RedReq Signed" spreadsheet columns, plus the new name.
const settings = readFileSync("src/app/(portal)/settings/page.tsx", "utf8");
assert.ok(settings.includes('"redreq signed"') && settings.includes('"redreq sent"'), "legacy import accepts both old and new column names");

console.log("redreq sent OK");
