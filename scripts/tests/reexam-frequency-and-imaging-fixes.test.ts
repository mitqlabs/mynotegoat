/**
 * Re-exam Visit Frequency field + HAS_XRAY + no-imaging report failsafes.
 * Made-up patient data only; the HTML fixture is report-template wording.
 * Run: npx tsx scripts/tests/reexam-frequency-and-imaging-fixes.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { encounterVisitFrequency } from "../../src/lib/report-frequency";
import { isNoXrayPatient, patientHasXray } from "../../src/lib/no-xray";
import { cleanNarrativeReportHtml } from "../../src/lib/report-html-cleanup";
import { buildNarrativeReportContext, renderNarrativeReportBody, type NarrativeReportBuildInput } from "../../src/lib/report-generator";
import { sampleReportInput, buildSamplePreview } from "../../src/lib/report-template-sample";
import { conditionPresets, examToken, examSectionChoices, tokenLabel } from "../../src/lib/report-template-catalog";
import { getDefaultDocumentTemplateLibrary } from "../../src/lib/document-templates";
import type { NarrativeReportTemplate } from "../../src/lib/report-templates";

let pass = 0, fail = 0;
function test(name: string, fn: () => void) {
  try { fn(); pass++; console.log("PASS", name); } catch (e) { fail++; console.log("FAIL", name, e); }
}
const flat = (html: string) => html.replace(/<[^>]*>/g, "").replace(/&nbsp;|\u00a0/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");
const count = (text: string, part: string) => text.split(part).length - 1;

// ── Frequency extraction ──
const plan = (html: string, answer?: string) =>
  encounterVisitFrequency({
    soap: { plan: html },
    macroRuns: answer ? [{ macroId: "macro-plan-followup", answers: { treatment_frequency: answer } }] : [],
  });
for (const [text, expected] of [
  ["<blockquote>return for treatment 2-3 time(s) per week for&nbsp;3-4&nbsp;weeks.</blockquote>", "2-3"],
  ["continue therapy 1-2 times per week", "1-2"],
  ["2-3x/week", "2-3"],
  ["2-3x/wk for 4 weeks", "2-3"],
  ["2 &ndash; 3 times a week", "2-3"],
  ["<b>2 to 3</b> times a week", "2-3"],
  ["3 times per week", "3"],
  ["with 2 visits per week for 6 weeks", "2"],
  ["1-2&nbsp;time(s)&nbsp;per&nbsp;week", "1-2"],
  ["Home exercises 3 times per week.", ""],
  ["Perform stretches 5x/week. Return 1-2 times per week.", "1-2"],
  ["Re-evaluate in 3-4 weeks.", ""],
  ["Ice 2 times per day.", ""],
  ["", ""],
] as const) {
  test(`frequency "${text}" -> "${expected}"`, () => assert.equal(plan(text), expected));
}
test("macro answer is used when the Plan has no words for it", () => assert.equal(plan("", "2-3"), "2-3"));
test("Plan words beat a stale macro answer", () => assert.equal(plan("Return 1-2 times per week.", "2-3"), "1-2"));
test("two frequencies: macro answer settles it, else blank", () => {
  assert.equal(plan("Reduce from 3x/week to 1-2x/week.", "1-2"), "1-2");
  assert.equal(plan("Reduce from 3x/week to 1-2x/week."), "");
});
test("no plan at all -> blank", () => assert.equal(encounterVisitFrequency({}), ""));

// ── HAS_XRAY ──
test("No X-Ray / Patient Refused / empty -> no X-Ray", () => {
  assert.equal(isNoXrayPatient({ xrayNotNeeded: true }), true);
  assert.equal(isNoXrayPatient({ xrayPatientRefused: true, xrayFindings: "-" }), true);
  assert.equal(isNoXrayPatient({ xrayFindings: "NO X-RAY" }), true);
  for (const input of [{}, { xrayFindings: "-" }, { xrayFindings: "Patient refused" }, { xrayFindings: "Cervical, Lumbar: Patient refused" },
    { xrayFindings: "BROADWAY IMAGING CENTER" }, { xrayReferrals: [{ patientRefused: true }], xrayFindings: "Cervical: Patient refused" }]) {
    assert.equal(patientHasXray(input), false, JSON.stringify(input));
  }
});
test("real X-Ray referral / findings / completed imaging always wins", () => {
  for (const input of [{ xrayReferrals: [{}] }, { xrayFindings: "Loss of cervical lordosis." }, { xrayCompletedPriorCare: true },
    { xrayReferrals: [{ patientRefused: true, doneDate: "05/01/2026" }] }, { xrayFindings: "Cervical: Patient refused\n\nLumbar: Mild scoliosis." }]) {
    assert.equal(patientHasXray({ ...input, xrayNotNeeded: true, xrayPatientRefused: true }), true, JSON.stringify(input));
  }
});

// ── Tokens + the whole render ──
const excerpt = readFileSync(new URL("./fixtures/pi-discharge-imaging-excerpt.html", import.meta.url), "utf8");
const TYPES = ["Personal Injury New Patient", "Personal Injury Re-Exam", "Personal Injury Discharge"];
const visit = (type: string, date: string, planText: string) => ({
  id: date, patientId: "p", patientName: "Sample Patient", provider: "Dr. Demo", appointmentType: type, encounterDate: date,
  soap: { subjective: "", objective: "", assessment: "", plan: planText }, macroRuns: [], diagnoses: [], charges: [], signed: true,
  createdAt: "", updatedAt: "",
});
const recommended = (n: string) => `<blockquote>It is recommended that he return for treatment ${n} time(s) per week for&nbsp;3-4&nbsp;weeks.</blockquote>`;
function caseInput(imaging: boolean): NarrativeReportBuildInput {
  const base = sampleReportInput(TYPES, imaging);
  return {
    ...base,
    encounters: [
      visit(TYPES[0], "04/20/2026", recommended("3")),
      visit(TYPES[1], "05/20/2026", recommended("2-3")),
      visit(TYPES[1], "06/18/2026", recommended("1-2")),
      visit(TYPES[1], "07/15/2026", recommended("1-2")),
      visit(TYPES[2], "08/17/2026", ""),
    ] as unknown as NarrativeReportBuildInput["encounters"],
    ...(imaging ? {} : {
      patient: { ...base.patient, xrayFindings: "-", mriCtFindings: "-" },
      xrayReferrals: [], mriReferrals: [], legacyMriFindings: "",
      followUpOverrides: { xrayPatientRefused: true, mriPatientRefused: true },
    }),
  };
}
const render = (input: NarrativeReportBuildInput, body = excerpt) => {
  const { context, rawHtmlTokens } = buildNarrativeReportContext(input);
  return { context, html: renderNarrativeReportBody(body, context, rawHtmlTokens) };
};

test("FREQUENCY tokens, plain text, and #if", () => {
  const { context, html } = render(caseInput(true),
    "{{PERSONAL_INJURY_RE_EXAM_1_FREQUENCY}}|{{PERSONAL_INJURY_RE_EXAM_2_FREQUENCY}}|{{ENCOUNTER_2_FREQUENCY}}|{{#if PERSONAL_INJURY_RE_EXAM_1_FREQUENCY}}yes{{/if}}{{#if PERSONAL_INJURY_DISCHARGE_1_FREQUENCY}}no{{/if}}");
  assert.equal(context.PERSONAL_INJURY_RE_EXAM_3_FREQUENCY, "1-2");
  assert.equal(context.ENCOUNTER_5_FREQUENCY, "");
  assert.equal(context.ENCOUNTER_20_FREQUENCY, "");
  assert.equal(flat(html).trim(), "2-3|1-2|2-3|yes");
});

test("hardcoded 1-2: only the 2-3 re-exam changes", () => {
  const text = flat(render(caseInput(true)).html);
  assert.match(text, /A re-evaluation was performed on 05\/20\/2026\. Patient was instructed to continue therapy 2-3 times per week/);
  assert.match(text, /A second re-evaluation was performed on 06\/18\/2026\. Patient was instructed to continue therapy 1-2 times per week/);
  assert.match(text, /A third re-evaluation was performed on 07\/15\/2026\. Patient was instructed to continue therapy 1-2 times per week/);
});
test("template that uses the FREQUENCY field: sync is a no-op", () => {
  const body = "A re-evaluation was performed on {{PERSONAL_INJURY_RE_EXAM_1_DATE}}. Patient was instructed to continue therapy {{PERSONAL_INJURY_RE_EXAM_1_FREQUENCY}} times per week.";
  assert.equal(flat(render(caseInput(true), body).html).trim(), "A re-evaluation was performed on 05/20/2026. Patient was instructed to continue therapy 2-3 times per week.");
});
test("unknown frequency or other date leaves the sentence alone", () => {
  const html = "A re-evaluation was performed on 05/20/2026. Patient was instructed to continue therapy 1-2 times per week.";
  assert.equal(cleanNarrativeReportHtml(html, { reexamFrequencies: { "05/20/2026": "" } }), html);
  assert.equal(cleanNarrativeReportHtml(html, { reexamFrequencies: { "05/21/2026": "3" } }), html);
  assert.match(cleanNarrativeReportHtml(html, { reexamFrequencies: { "05/20/2026": "1" } }), /therapy 1 time per week/);
});

const DUP = "According to Manchikanti et al. (2004)";
const RATIONALE = "An accurate diagnosis requires x-rays";
// Cited research, not a claim about this patient's films: it always prints.
const LORDOSIS = "Loss or reversal of cervical lordosis - my patient's 50% loss from normal cervical lordosis place him at greater risk of long term whiplash injury. (Ettlin T,";
test("no X-Ray and no MRI: both removals on the real template wording, research kept", () => {
  const { html, context } = render(caseInput(false));
  const text = flat(html);
  assert.equal(context.HAS_XRAY, "");
  assert.equal(context.HAS_MRI, "");
  assert.doesNotMatch(text, /cercertainly|Discogenic Pain Causes|is suffering from an injury|O'Neill|IDET/);
  assert.doesNotMatch(text, /accurate diagnosis|certainly true in this case|our rational/);
  assert.equal(count(text, DUP), 1);
  assert.ok(text.includes(LORDOSIS) && text.includes("1992.)"), "lordosis research sentence");
  assert.match(text, /A summary of research studies on outcomes of whiplash injury/);
  assert.match(text, /facet joint syndrome falls into that category\. ?\*Manchikanti, L\./);
  assert.match(text, /Disc Bulge & Pain/);
  assert.match(text, /Edgar, M\. A\. \(2007\)/);
  assert.match(text, /Disc Treatment Duration/);
  assert.doesNotMatch(html, /<(b|i|div)><\/\1>/);
  assert.doesNotMatch(html, /\n\s*\n\s*\n/);
});
test("with X-Ray and MRI: only the duplicate and typo go", () => {
  const text = flat(render(caseInput(true)).html);
  assert.equal(count(text, DUP), 1);
  assert.equal(count(text, RATIONALE), 1);
  assert.doesNotMatch(text, /cercertainly/);
  assert.match(text, /This is certainly true in this case, and our rational for ordering these tests\. ?\*Manchikanti/);
  for (const kept of [LORDOSIS, "1992.)", "Discogenic Pain Causes Extremity Symptoms", "is suffering from an injury", "2776-2781"]) assert.ok(text.includes(kept), kept);
});
test("one kind of imaging on file keeps the rationale", () => {
  const xrayOnly = caseInput(true);
  const text = flat(render({ ...xrayOnly, mriReferrals: [], patient: { ...xrayOnly.patient, mriCtFindings: "-" }, followUpOverrides: { mriNotNeeded: true }, legacyMriFindings: "" }).html);
  assert.ok(text.includes(RATIONALE) && text.includes(LORDOSIS));
  assert.doesNotMatch(text, /Discogenic Pain Causes/);
});
test("MRI completed in prior care keeps the disc wording", () => {
  const input = caseInput(false);
  assert.match(flat(render({ ...input, followUpOverrides: { mriCompletedPriorCare: true } }).html), /Discogenic Pain Causes/);
});
test("&nbsp;, tags and line breaks inside the sentences", () => {
  const html = "<div>Loss&nbsp;or reversal of <b>cervical lordosis</b> \u2013 my patient\u2019s 50% loss from\nnormal cervical lordosis place her at risk. (Ettlin T: x. 1992.)&nbsp;Kept.</div><div><b>Discogenic&nbsp;Pain Causes<br>Extremity Symptoms</b><br>Claim.<br><i>*O\u2019Neill, C. W. Spine, 27(24), 2776-2781</i></div><div>Next.</div>";
  const out = cleanNarrativeReportHtml(html, { noXray: true, noMriImaging: true });
  assert.ok(out.startsWith(html.slice(0, html.indexOf("<div><b>Discogenic")).replace(/\u00a0/g, "&nbsp;")), out);
  assert.match(flat(out), /place her at risk\. \(Ettlin T: x\. 1992\.\) Kept\.Next\./);
  assert.doesNotMatch(flat(out), /Discogenic|Claim|Neill/);
  assert.doesNotMatch(out, /<(b|i|div)><\/\1>/);
});
test("lordosis research sentence is preserved under every imaging combination", () => {
  const html = `<div>${LORDOSIS} x. 1992.) Next.</div>`;
  for (const noXray of [false, true]) for (const noMriImaging of [false, true]) {
    assert.equal(cleanNarrativeReportHtml(html, { noXray, noMriImaging }), html);
  }
});
test("no options: other callers are untouched", () => {
  const html = "<div>An accurate diagnosis requires x-rays and often MRI's in conjunction, to rule out additional pathology.</div>";
  assert.equal(cleanNarrativeReportHtml(html), html);
});

// ── Template Creator ──
test("Visit Frequency section, label, preset and preview samples", () => {
  const exam = "type:Personal Injury Re-Exam";
  assert.ok(examSectionChoices(exam).some((s) => s.value === "FREQUENCY" && s.label === "Visit Frequency"));
  assert.ok(!examSectionChoices("ALL").some((s) => s.value === "FREQUENCY"));
  const token = examToken({ exam, number: "1", section: "FREQUENCY" });
  assert.equal(token, "PERSONAL_INJURY_RE_EXAM_1_FREQUENCY");
  assert.equal(tokenLabel(token, TYPES), "Personal Injury Re-Exam #1 \u00b7 Visit Frequency");
  assert.equal(conditionPresets.find((p) => p.token === "HAS_XRAY")?.short, "Has X-Ray / No X-Ray");
  const template = { id: "t", name: "T", active: true, prompts: [], body: "{{PERSONAL_INJURY_RE_EXAM_1_FREQUENCY}}/{{PERSONAL_INJURY_RE_EXAM_2_FREQUENCY}} {{#if HAS_XRAY}}X{{else}}NoX{{/if}}" } as unknown as NarrativeReportTemplate;
  const out = buildSamplePreview({ template, documentHeader: getDefaultDocumentTemplateLibrary().header, logoDataUrl: "", typeNames: TYPES, withMri: true }).bodyHtml;
  assert.equal(flat(out).trim(), "2-3/1-2 X");
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
