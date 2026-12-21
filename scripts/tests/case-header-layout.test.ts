/**
 * Case file header: three tight rows, alert under the name, age beside the name.
 * Top row: Patient Info | Case Info | Quick Glance | Related Cases over Letters
 * (four columns on a wide page, two below that); fields reflow by box width.
 * Run: npx tsx scripts/tests/case-header-layout.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ageOn } from "../../src/lib/age";

const header = readFileSync("src/components/patient-file-header.tsx", "utf8");
const fields = readFileSync("src/components/patient-person-fields.tsx", "utf8");
const css = readFileSync("src/app/globals.css", "utf8");
const caseFile = readFileSync("src/components/patient-case-file.tsx", "utf8");

assert.equal(ageOn("03/15/1978", "2026-11-25"), 48);
assert.ok(caseFile.includes("<PatientFileHeader"));
assert.ok(!caseFile.includes("case-header-actions"));

assert.ok(caseFile.includes('data-testid="case-page-top"'));
assert.ok(caseFile.includes("grid items-start gap-5 lg:grid-cols-2"));
assert.ok(caseFile.includes("@min-[92rem]:grid-cols-[minmax(0,1.2fr)_minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,0.85fr)]"), "four columns once the page is wide");
assert.ok(
  caseFile.includes("panel-card @container min-w-0 overflow-hidden"),
  "case box is a container so its fields reflow to the narrower column",
);
assert.ok(caseFile.includes("p-4 @min-[21rem]:grid-cols-2 [&>*]:min-w-0"), "case card top: always two equal columns");
assert.ok(!caseFile.includes("@min-[21rem]:grid-cols-2 @3xl:grid-cols-3"), "case card top never splits into three columns");
assert.ok(
  !caseFile.includes("xl:grid-cols-[minmax(0,0.85fr)_minmax(0,1.1fr)_minmax(0,0.95fr)_minmax(0,1.5fr)_minmax(0,1.2fr)_minmax(0,0.9fr)]"),
  "case fields no longer stretch into six viewport columns",
);
const topAt = caseFile.indexOf('data-testid="case-page-top"');
const patientBoxAt = caseFile.indexOf("<PatientFileHeader", topAt);
const caseBoxAt = caseFile.indexOf('data-goat-section="info"', topAt);
const topCloseAt = caseFile.indexOf("<QuestionnaireReviewCards", topAt);
assert.ok(topAt > -1 && patientBoxAt > topAt && caseBoxAt > patientBoxAt && topCloseAt > caseBoxAt, "the two boxes sit together above the rest of the page");
const quickGlanceAt = caseFile.indexOf("<CaseQuickGlance", topAt);
const relatedAt = caseFile.indexOf('data-testid="case-related-cases"', topAt);
const lettersAt = caseFile.indexOf('data-testid="case-letters"', topAt);
assert.ok(
  quickGlanceAt > caseBoxAt && relatedAt > quickGlanceAt && lettersAt > relatedAt && topCloseAt > lettersAt,
  "Quick Glance, then Related Cases over Letters, complete the top row",
);
assert.ok(!caseFile.includes("toggleSectionPanel(\"relatedCases\")"), "Related Cases is always open");
assert.ok(!caseFile.includes("toggleSectionPanel(\"letters\")"), "Letters is always open");
const cashStackAt = caseFile.indexOf('data-testid="cash-payments-stack"');
const notesRowAt = caseFile.indexOf('data-goat-section="notes"');
const caseFlowAt = caseFile.indexOf('data-testid="case-flow-panel"');
const goatAt = caseFile.indexOf("<GoatPanel alwaysOpen", caseFlowAt);
const xrayAt = caseFile.indexOf('data-goat-section="xray"');
assert.ok(notesRowAt > topCloseAt && caseFlowAt > notesRowAt && goatAt > caseFlowAt && xrayAt > goatAt, "Notes | Case Flow / To-Do | G.O.A.T. above X-Ray | MRI | Specialist");
assert.ok(
  cashStackAt > lettersAt && cashStackAt < notesRowAt,
  "cash Payments and Treatment Packages sit full width under the top row, before Notes",
);
assert.ok(caseFile.includes("<CashPaymentsSection") && caseFile.indexOf("<CashPaymentsSection") > cashStackAt);
assert.ok(caseFile.indexOf("<PatientPackagesSection") > caseFile.indexOf("<CashPaymentsSection"));
assert.ok(
  !caseFile.includes("@4xl:grid-cols-2 @4xl:items-start"),
  "Payments and Treatment Packages are no longer side by side inside Case Info",
);

const cssBlock = css.slice(css.indexOf(".case-header {"), css.indexOf(".case-header {") + 1200);
assert.ok(cssBlock.includes('"photo name"'));
assert.ok(cssBlock.includes('"photo alerts"'));
assert.ok(cssBlock.includes('"info info"'));
assert.ok(!css.includes("minmax(24rem, 30rem)"), "alert column no longer reserves a side strip");

assert.ok(header.includes("data-patient-age"));
assert.ok(header.includes('{" · "}'));
assert.ok(header.includes("case-header-alerts"));
const nameAt = header.indexOf("case-header-name");
const alertAt = header.indexOf("+ Alert");
const infoAt = header.indexOf("case-header-info");
assert.ok(nameAt > -1 && nameAt < alertAt && alertAt < infoAt, "alert sits under the name, above the fields");

const rows = fields.slice(fields.indexOf("export function PatientCaseHeaderFields"));
const labels = [...rows.matchAll(/>(Last Name|First Name|DOB|Phone|Sex|Marital Status|Email|Address 1)</g)].map((match) => match[1]);
assert.deepEqual(labels.slice(0, 7), ["Last Name", "First Name", "DOB", "Phone", "Sex", "Marital Status", "Email"]);
assert.ok(!rows.includes("Age {age}"), "age is only on the title, not beside DOB");
assert.ok(!rows.includes("data-dob-age"));
assert.ok(rows.includes("No reminder texts"));
assert.ok(rows.includes('ariaLabel="Text this patient"'));
assert.ok(rows.includes('aria-label="Add to Contacts"'));
assert.ok(rows.includes("embedded"));
assert.ok(!fields.includes("Age {age}"), "the DOB row does not repeat the age");
assert.ok(header.includes("case-header-info @container"));
assert.ok(rows.includes("@xl:grid-cols-3"));
assert.ok(rows.includes("@2xl:grid-cols-[minmax(0,1.55fr)_minmax(6.25rem,0.7fr)_minmax(8rem,0.85fr)]"));
assert.ok(!rows.includes("sm:grid-cols-3"), "name row follows the box width, not the viewport");
assert.ok(!rows.includes("min-[720px]:grid-cols-"));
assert.ok(!header.includes("bg-white"));
assert.ok(!rows.includes("bg-blue"));


const glance = readFileSync("src/components/quick-glance.tsx", "utf8");
const caseGlance = glance.slice(glance.indexOf("export function CaseQuickGlance"));
assert.ok(caseGlance.includes('data-quick-glance="key-dates"'));
assert.ok(caseGlance.includes("flex min-w-0 flex-nowrap items-start justify-between"), "DOI, IE, DC and Billed sit on one line");
assert.ok(caseGlance.includes("grid grid-cols-1 items-stretch gap-2 text-xs @min-[26rem]:grid-cols-2"), "XR and MR sit side by side once the card is wide enough");
assert.ok(caseGlance.includes('data-quick-glance="imaging"'), "XR and MR share the imaging row");
assert.ok(caseGlance.includes("{groups.slice(0, 2).map(renderGroup)}"), "the imaging row holds XR and MR");
assert.ok(caseGlance.includes("{groups.slice(2).map(renderGroup)}"), "PM stays on its own row below");
assert.ok(!caseGlance.includes("@lg:grid-cols-3") && !caseGlance.includes("grid-cols-3"), "Quick Glance never splits XR/MR/PM into three columns");
assert.ok(!caseGlance.includes("grid grid-cols-2 gap-x-3"), "key dates are no longer a 2x2");
assert.ok(glance.includes("export function QuickGlance"), "the Encounters Quick Glance is unchanged");

console.log("case header layout OK");
