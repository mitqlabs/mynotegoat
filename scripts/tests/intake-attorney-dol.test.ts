/**
 * New Patient Intake shows phone, attorney, and date of loss on one line.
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
  { id: "fake-8", fullName: "Sample, Harper", phone: "555-010-0108", attorney: "Alexandra Example-Fictional Legal and Associates Group", dateOfLoss: "2026-09-09" },
  { id: "fake-9", fullName: "Sample, Indy", phone: "555-010-0109", attorney: "", dateOfLoss: "2026-10-10" },
  { id: "fake-10", fullName: "Sample, Jules", phone: "-", attorney: "—", dateOfLoss: "-" },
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

assert.equal(detailsText(0), "555-010-0101 · Example Law Office · DOL 07/16/2026");
const fullRow = items[0] ?? "";
assert.ok(fullRow.indexOf("Sample, Avery") < fullRow.indexOf("555-010-0101"));
assert.ok(fullRow.indexOf("555-010-0101") < fullRow.indexOf("Example Law Office"));
assert.ok(fullRow.indexOf("Example Law Office") < fullRow.indexOf("DOL 07/16/2026"));
assert.match(fullRow, /<button[^>]*>555-010-0101<\/button>/, "phone stays a clickable SMS button");
assert.ok(!fullRow.includes("<p"), "phone is no longer on its own paragraph");

assert.ok(!items[1].includes("555-"), "no phone number when there is no phone");
assert.match(items[1], /<\/a><span class="ml-2 inline-flex align-middle"><\/span><div[^>]*data-testid="intake-case-details"/, "without a phone, the meta line directly follows the name");
assert.equal(detailsText(1), "Fictional Firm · DOL 07/02/2026");

assert.equal(detailsText(2), "555-010-0103 · Demo Counsel");
assert.ok(!items[2].includes("DOL"));

assert.equal(detailsText(3), "DOL 08/01/2026");

assert.equal(detailsText(4), "555-010-0105");
assert.ok(!details(4)!.includes("·"), "phone alone has no separator");

assert.equal(details(5), null, "blank values: no extra line");
assert.equal(detailsText(6), "Self", "Self Represented is shown as on the rest of the app");

assert.equal(detailsText(7), "555-010-0108 · Alexandra Example-Fictional Legal and Associates Group · DOL 09/09/2026");
assert.match(details(7)!, /class="min-w-0 truncate" title="Alexandra Example-Fictional Legal and Associates Group"/);
assert.match(details(7)!, /class="shrink-0">DOL 09\/09\/2026</);
assert.match(details(7)!, /class="shrink-0"><button[^>]*>555-010-0108<\/button>/);
assert.match(items[7], /class="[^"]*text-sm text-\[var\(--text-muted\)\]" data-testid="intake-case-details"/);
assert.match(items[7], /whitespace-nowrap/);

assert.equal(detailsText(8), "555-010-0109 · DOL 10/10/2026");
assert.equal((details(8)!.match(/·/g) ?? []).length, 1, "phone and date of loss share one separator when attorney is missing");

assert.equal(details(9), null, "placeholder blanks: no extra line");
for (let i = 0; i < rows.length; i += 1) {
  const text = detailsText(i);
  if (text === null) continue;
  assert.ok(!text.startsWith("·") && !text.endsWith("·"), `row ${i}: no dangling separator`);
  assert.ok(!text.includes("· ·"), `row ${i}: no doubled separators`);
}

assert.equal((html.match(/data-testid="missing-info-chip"/g) ?? []).length, 1, "Missing Info is unchanged");
assert.ok(items[4].includes('data-testid="missing-info-chip"'));

console.log("intake-attorney-dol: ok");
