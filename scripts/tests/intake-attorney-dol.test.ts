/**
 * New Patient Intake shows each case's attorney and date of loss under the phone.
 * Fictional data only.
 * Run: npx tsx scripts/tests/intake-attorney-dol.test.ts
 */
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NewPatientIntakeSection } from "../../src/components/new-patient-intake-section";

const rows = [
  { id: "fake-1", fullName: "Sample, Avery", phone: "555-010-0101", attorney: "Example Law Office", dateOfLoss: "2026-07-16" },
  { id: "fake-2", fullName: "Sample, Blair", phone: "", attorney: "Fictional Firm", dateOfLoss: "7/2/2026" },
  { id: "fake-3", fullName: "Sample, Casey", phone: "555-010-0103", attorney: "Demo Counsel", dateOfLoss: "" },
  { id: "fake-4", fullName: "Sample, Drew", phone: "", attorney: "", dateOfLoss: "2026-08-01" },
  { id: "fake-5", fullName: "Sample, Ellis", phone: "555-010-0105", attorney: "", dateOfLoss: "" },
  { id: "fake-6", fullName: "Sample, Finley", phone: "", attorney: "   ", dateOfLoss: "  " },
  { id: "fake-7", fullName: "Sample, Gray", phone: "", attorney: "Self", dateOfLoss: "" },
  { id: "fake-8", fullName: "Sample, Harper", phone: "", attorney: "Alexandra Example-Fictional Legal and Associates Group", dateOfLoss: "2026-09-09" },
];

const html = renderToStaticMarkup(
  createElement(NewPatientIntakeSection, {
    patients: rows,
    missingInfoFor: (patient) => (patient.id === "fake-5" ? ["attorney", "dateOfInjury"] : []),
  }),
);
const items = html.match(/<li\b[\s\S]*?<\/li>/g) ?? [];
assert.equal(items.length, rows.length, "every patient is still listed once");
const plain = (part: string) => part.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const details = (i: number) => {
  const match = items[i].match(/<div[^>]*data-testid="intake-case-details"[^>]*>(.*?)<\/div>/);
  return match ? match[1] : null;
};
const detailsText = (i: number) => {
  const value = details(i);
  return value === null ? null : plain(value);
};

rows.forEach((row, i) => assert.ok(items[i].includes(row.fullName), "patients keep their order"));

assert.equal(detailsText(0), "Example Law Office · DOL 07/16/2026");
const fullRow = items[0] ?? "";
assert.ok(fullRow.indexOf("Sample, Avery") < fullRow.indexOf("555-010-0101"));
assert.ok(fullRow.indexOf("555-010-0101") < fullRow.indexOf('data-testid="intake-case-details"'), "details are under the phone");

assert.ok(!items[1].includes("<p"), "no phone line when there is no phone");
assert.match(items[1], /<\/a><span class="ml-2 inline-flex align-middle"><\/span><div[^>]*data-testid="intake-case-details"/, "without a phone, details directly follow the name");
assert.equal(detailsText(1), "Fictional Firm · DOL 07/02/2026");

assert.equal(detailsText(2), "Demo Counsel");
assert.ok(!items[2].includes("DOL"));

assert.equal(detailsText(3), "DOL 08/01/2026");

assert.equal(details(4), null, "both missing: no extra line");
assert.equal(details(5), null, "blank values: no extra line");
assert.equal(detailsText(6), "Self", "Self Represented is shown as on the rest of the app");

assert.match(details(7)!, /class="min-w-0 truncate" title="Alexandra Example-Fictional Legal and Associates Group"/);
assert.match(details(7)!, /class="shrink-0">DOL 09\/09\/2026</);
assert.match(items[7], /class="[^"]*text-sm text-\[var\(--text-muted\)\]" data-testid="intake-case-details"/);

assert.equal((html.match(/data-testid="missing-info-chip"/g) ?? []).length, 1, "Missing Info is unchanged");
assert.ok(items[4].includes('data-testid="missing-info-chip"'));

console.log("intake-attorney-dol: ok");
