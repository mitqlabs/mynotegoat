/**
 * Additional Details: RedReq Signed date, field order, and
 * "RedReq Signed To Paid" span (dash when either date is missing).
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
const order = ["Discharge", "$ Billed", "$ Paid Amount", "R&B Sent", "RedReq Signed", "Paid Date"].map((label) => fields.indexOf(label));
assert.ok(order.every((n) => n > -1), "every field is in the grid");
assert.deepEqual(
  order,
  [...order].sort((a, b) => a - b),
  "column 1 is Discharge / Billed / Paid Amount, column 2 is R&B Sent / RedReq Signed / Paid Date",
);
assert.ok(fields.includes("sm:grid-cols-2"), "two columns on wider screens");
assert.ok(caseFile.includes("RedReq Signed To Paid:"), "stats line sits in the card");
const rbToPaidAt = caseFile.indexOf("R&amp;B To Paid:");
const redReqToPaidAt = caseFile.indexOf("RedReq Signed To Paid:");
assert.ok(rbToPaidAt > -1 && redReqToPaidAt > rbToPaidAt, "RedReq Signed To Paid is directly under R&B To Paid");

assert.equal(formatMonthDaySpan(monthDaySpan("10/01/2026", "11/04/2026")), "1 month, 3 days");
assert.equal(formatMonthDaySpan(monthDaySpan("", "11/04/2026")), "-");
assert.equal(formatMonthDaySpan(monthDaySpan("10/01/2026", "")), "-");
assert.equal(formatMonthDaySpan(monthDaySpan("", "")), "-");
assert.equal(formatMonthDaySpan(monthDaySpan("11/04/2026", "10/01/2026")), "-", "end before start is a dash, never throws");

assert.ok(patientsPage.includes('{ label: "RedReq Signed", key: "redReqSigned" }'));
assert.ok(patientsPage.includes('{ label: "RedReq Signed To Paid", key: "redReqSignedToPaid" }'));
assert.ok(patientsPage.includes("patient.matrix?.redReqSigned ?? \"\""));

console.log("redreq signed OK");
