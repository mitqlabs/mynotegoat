/**
 * Cash case page: Payments is full width under the top row, Treatment
 * Packages sits under it, summary pills stay readable on NoteGoat Blue
 * dark, and "No visits yet" does not flash while notes are still loading.
 * Run: npx tsx scripts/tests/cash-payments-layout.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const caseFile = readFileSync("src/components/patient-case-file.tsx", "utf8");
const payments = readFileSync("src/components/cash-payments-section.tsx", "utf8");
const packages = readFileSync("src/components/patient-packages-section.tsx", "utf8");
const glance = readFileSync("src/components/quick-glance.tsx", "utf8");

const stackAt = caseFile.indexOf('data-testid="cash-payments-stack"');
const topAt = caseFile.indexOf('data-testid="case-page-top"');
const lettersAt = caseFile.indexOf('data-testid="case-letters"', topAt);
const notesAt = caseFile.indexOf('data-goat-section="notes"');
const paymentsCallAt = caseFile.indexOf("<CashPaymentsSection");
const packagesCallAt = caseFile.indexOf("<PatientPackagesSection");
assert.ok(stackAt > lettersAt && stackAt < notesAt, "the cash stack sits under the top row, before Notes");
assert.ok(caseFile.includes('className="flex flex-col gap-5"'), "Payments and Treatment Packages stack vertically");
assert.ok(paymentsCallAt > stackAt && packagesCallAt > paymentsCallAt, "Treatment Packages is directly under Payments");
assert.ok(caseFile.includes("encounters={patientEncounterRecords}"), "Payments uses the fast per-patient notes list");
assert.ok(caseFile.includes("encountersReady={patientNotesReady}"), "Payments knows when that fetch has settled");
assert.ok(caseFile.includes("setPatientNotesReady(false)"), "the ready flag resets while a patient's notes load");
assert.ok(caseFile.includes("if (!cancelled) setPatientNotesReady(true)"), "the ready flag flips on after the fetch settles");
assert.ok(
  !caseFile.includes("@4xl:grid-cols-2 @4xl:items-start"),
  "Payments is not a small box beside Treatment Packages inside Case Info",
);
assert.ok(caseFile.includes("<CaseQuickGlance"), "the rest of the case page layout stays in place");

assert.ok(payments.includes('data-testid="cash-payments"'));
assert.ok(payments.includes("panel-card"), "Payments uses the themed panel, not a light box");
assert.ok(payments.includes("tone-info"), "Owed pill uses the themed info tone");
assert.ok(payments.includes("PAID_GREEN.header"), "Paid pill stays a readable dark green");
assert.ok(payments.includes("tone-warn"), "Discounts pill uses the themed warning tone");
assert.ok(payments.includes("tone-neutral"), "Balance pill uses the themed neutral tone");
assert.ok(!payments.includes("bg-blue-50"), "Owed is not blue-on-blue");
assert.ok(!payments.includes("text-blue-800"));
assert.ok(!payments.includes("bg-emerald-50"), "Paid is not a light mint box");
assert.ok(!payments.includes("bg-amber-50"), "Discounts is not a cream box");
assert.ok(payments.includes('data-testid="payments-loading"'), "quiet loading state while notes are in flight");
assert.ok(
  payments.includes("encounterRows.length === 0 && !encountersReady"),
  "loading state shows only before notes are ready and only when there are no rows yet",
);
assert.ok(
  payments.includes("encounterRows.length === 0 && encountersReady"),
  "the empty message waits until notes have loaded",
);
assert.ok(payments.includes("No visits yet. Once you create an encounter with charges, it shows up here automatically."));
assert.ok(!payments.includes("useEncounterNotes"), "Payments does not wait on the full encounter table by itself");

assert.ok(packages.includes('data-testid="treatment-packages"'));
assert.ok(packages.includes("panel-card"), "Treatment Packages uses the themed panel, not a light box");
assert.ok(packages.includes("Treatment Packages"));

const caseGlance = glance.slice(glance.indexOf("export function CaseQuickGlance"));
assert.ok(caseGlance.includes("grid grid-cols-1 items-stretch gap-2 text-xs @min-[26rem]:grid-cols-2"), "XR and MR sit side by side once the card is wide enough");
assert.ok(!caseGlance.includes("@lg:grid-cols-3") && !caseGlance.includes("grid-cols-3"), "Quick Glance was not undone");

console.log("cash payments layout OK");
