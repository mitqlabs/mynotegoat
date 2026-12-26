/**
 * Narrative Template Creator helpers: nothing from the old creator is lost,
 * rules render correctly, and the Live Preview uses the real report builder.
 * Made-up data only. Run: npx tsx scripts/tests/report-template-creator.test.ts
 */
import assert from "node:assert/strict";
import { renderDocumentTemplate } from "../../src/lib/document-templates";
import { buildNarrativeReportContext } from "../../src/lib/report-generator";
import { painManagementReferralFlag, xrayFindingsFlag } from "../../src/lib/report-condition-flags";
import {
  ANY_VISIT,
  conditionPresets,
  examToken,
  fieldGroups,
  searchCatalog,
  tokenLabel,
} from "../../src/lib/report-template-catalog";
import { readTemplateDrafts, writeTemplateDraft } from "../../src/lib/report-template-drafts";
import {
  addPromptToTemplate,
  buildRuleHtml,
  copyTemplate,
  isTemplateNameTaken,
  movePromptInTemplate,
  removePromptFromTemplate,
  scanTemplateBody,
  updatePromptInTemplate,
} from "../../src/lib/report-template-edit";
import { buildSamplePreview, sampleReportInput } from "../../src/lib/report-template-sample";
import { getDefaultDocumentTemplateLibrary } from "../../src/lib/document-templates";
import { narrativeReportAutoFields, type NarrativeReportTemplate } from "../../src/lib/report-templates";

let pass = 0, fail = 0;
function test(name: string, fn: () => void) {
  try { fn(); pass++; console.log("PASS", name); } catch (e) { fail++; console.log("FAIL", name, e); }
}

const TYPES = ["Personal Injury New Patient", "Personal Injury Office Visit", "Personal Injury Re-Exam"];
const base: NarrativeReportTemplate = {
  id: "report-x", name: "Discharge", body: "<div>Hello {{PATIENT_FULL_NAME}}</div>",
  fontFamily: "Georgia, serif", active: true, prompts: [],
};

test("every auto field is still reachable (fields, exam sections, search, or a rule preset)", () => {
  const reachable = new Set([
    ...searchCatalog(TYPES).map((hit) => hit.token),
    ...conditionPresets.map((preset) => preset.token),
  ]);
  const missing = narrativeReportAutoFields.map((field) => field.token).filter((token) => !reachable.has(token));
  assert.deepEqual(missing, []);
});

test("every button from the old picker is still there", () => {
  const old = "TODAY_DATE OFFICE_NAME OFFICE_ADDRESS OFFICE_PHONE OFFICE_FAX OFFICE_EMAIL DOCTOR_NAME PATIENT_FULL_NAME PATIENT_FIRST_NAME PATIENT_LAST_NAME MR_MRS_MS_LAST_NAME MR_MRS_MS_FULL_NAME HE_SHE HIS_HER PATIENT_DOB PATIENT_SEX MARITAL_STATUS PATIENT_PHONE PATIENT_EMAIL DATE_OF_INJURY ADDITIONAL_DATES_OF_INJURY ALL_DATES_OF_INJURY INITIAL_EXAM CASE_NUMBER CASE_STATUS LIEN_STATUS PRIOR_CARE PATIENT_NOTES XRAY_FINDINGS MRI_CT_FINDINGS HAS_MRI SPECIALIST_RECOMMENDATIONS BILLED_AMOUNT PAID_AMOUNT PERCENTAGE_PAID PAID_DATE TOTAL_CHARGE_AMOUNT DISCHARGE_DATE RB_SENT_DATE REVIEW_STATUS FIRST_ENCOUNTER_DATE LATEST_ENCOUNTER_DATE ENCOUNTER_COUNT ENCOUNTER_TIMELINE DIAGNOSIS_LIST DIAGNOSIS_CODES CHARGE_LEDGER XRAY_SUMMARY XRAY_SENT_DATE XRAY_COMPLETED_DATE XRAY_REVIEWED_DATE MRI_CT_SUMMARY MRI_SENT_DATE MRI_SCHEDULED_DATE MRI_COMPLETED_DATE MRI_REVIEWED_DATE SPECIALIST_SUMMARY SPECIALIST_NAME DECOMPRESSION_SUMMARY".split(" ");
  for (const group of ["FIRST", "LATEST", "ALL", "MACRO"]) for (const s of ["SUBJECTIVE", "OBJECTIVE", "ASSESSMENT", "PLAN"]) old.push(`${group}_${s}`);
  const now = new Set([...searchCatalog(TYPES).map((hit) => hit.token), "HAS_MRI"]);
  assert.deepEqual(old.filter((token) => !now.has(token)), []);
  assert.ok(fieldGroups.every((group) => group.tokens.length > 0));
});

test("exam section picker writes the same tokens as before", () => {
  assert.equal(examToken({ exam: "type:Personal Injury Re-Exam", number: "2", section: "DATE" }), "PERSONAL_INJURY_RE_EXAM_2_DATE");
  assert.equal(examToken({ exam: ANY_VISIT, number: "14", section: "PLAN" }), "ENCOUNTER_14_PLAN");
  assert.equal(examToken({ exam: "ALL", number: "3", section: "TYPE" }), "ALL_SUBJECTIVE");
  assert.equal(tokenLabel("PERSONAL_INJURY_RE_EXAM_2_DATE", TYPES), "Personal Injury Re-Exam #2 · Date");
});

test("rule builder writes If / Else, or plain If when Otherwise is blank", () => {
  assert.equal(buildRuleHtml({ token: "HAS_MRI", show: "A <b>", otherwise: "" }), "{{#if HAS_MRI}}A &lt;b&gt;{{/if}}");
  assert.equal(buildRuleHtml({ token: "has_mri", show: "A\nB", otherwise: "No" }), "{{#if HAS_MRI}}A<br>B{{else}}No{{/if}}");
  assert.equal(buildRuleHtml({ token: "HAS_MRI", show: "x", showHtml: "<b>x</b>", otherwise: "" }), "{{#if HAS_MRI}}<b>x</b>{{/if}}");
  assert.equal(renderDocumentTemplate(buildRuleHtml({ token: "HAS_MRI", show: "Yes MRI", otherwise: "No MRI" }), { HAS_MRI: "" }), "No MRI");
});

test("template body scan separates fields from rules", () => {
  assert.deepEqual(scanTemplateBody("{{#if HAS_MRI}}{{ MRI_CT_FINDINGS }}{{else}}x{{/if}}"), { fields: ["MRI_CT_FINDINGS"], rules: ["HAS_MRI"] });
});

test("questions: add, rename choice follows Show Only If, move, remove", () => {
  let t = addPromptToTemplate(base, "Recommend Care?", [], false, "yesno", "a");
  t = addPromptToTemplate(t, "Amount", ["One", "Two"], true, "choices", "b");
  assert.deepEqual(t.prompts.map((p) => p.token), ["PROMPT_RECOMMEND_CARE", "PROMPT_AMOUNT"]);
  t = updatePromptInTemplate(t, "b", { showWhen: { promptId: "a", answers: ["Yes"] } });
  t = updatePromptInTemplate(t, "a", { options: ["Yep", "No"] });
  assert.deepEqual(t.prompts[1].showWhen?.answers, ["Yep"]);
  assert.equal(movePromptInTemplate(t, "b", -1).prompts[0].id, "b");
  assert.equal(removePromptFromTemplate(t, "a").prompts[0].showWhen, undefined);
  assert.equal(base.prompts.length, 0, "saved template untouched");
});

test("duplicate keeps body, font and questions; names must be unique", () => {
  const copy = copyTemplate(addPromptToTemplate(base, "Q", [], false, "text", "q"), "report-y", " Copy ");
  assert.equal(copy.name, "Copy");
  assert.equal(copy.body, base.body);
  assert.equal(copy.prompts.length, 1);
  assert.equal(isTemplateNameTaken([base], " discharge "), true);
  assert.equal(isTemplateNameTaken([base], "discharge", "report-x"), false);
});

test("unsaved drafts are kept per office", () => {
  writeTemplateDraft("office-a", base.id, { template: base, base: "{}" });
  assert.ok(readTemplateDrafts("office-a")[base.id]);
  assert.deepEqual(readTemplateDrafts("office-b"), {});
  writeTemplateDraft("office-a", base.id, null);
  assert.deepEqual(readTemplateDrafts("office-a"), {});
});

test("condition flags: blank placeholders are not data", () => {
  for (const empty of ["", "-", "—", "N/A", "None", undefined]) assert.equal(xrayFindingsFlag(empty), "");
  assert.equal(xrayFindingsFlag("Loss of lordosis."), "yes");
  assert.equal(painManagementReferralFlag([]), "");
  assert.equal(painManagementReferralFlag([{ specialist: "Dr. A (Orthopedic)" }]), "");
  assert.equal(painManagementReferralFlag([{ specialist: "Dr. A (Pain Management)" }]), "yes");
  assert.equal(
    painManagementReferralFlag([{ specialist: "Dr. Jane Roe" }], [{ name: "Jane Roe, MD", category: "Specialist", subCategory: "Pain Management" }]),
    "yes",
  );
  assert.equal(
    painManagementReferralFlag([], [{ name: "Jane Roe", category: "Specialist", subCategory: "Pain Management" }]),
    "",
    "a PM contact the patient was not referred to does not count",
  );
});

test("presets are false on an empty case and true on a full one", () => {
  const full = sampleReportInput(TYPES, true);
  const on = buildNarrativeReportContext(full).context;
  for (const token of ["HAS_MRI", "HAS_PM_REFERRAL", "HAS_XRAY_FINDINGS"]) assert.equal(on[token], "yes", token);
  const empty = buildNarrativeReportContext({
    ...full,
    patient: { ...full.patient, xrayFindings: "-", mriCtFindings: "-" },
    encounters: [], xrayReferrals: [], mriReferrals: [], specialistReferrals: [], followUpOverrides: {},
  }).context;
  for (const preset of conditionPresets) assert.equal((empty[preset.token] ?? "").trim(), "", preset.token);
});

const header = getDefaultDocumentTemplateLibrary().header;
const preview = (body: string, withMri: boolean, prompts: NarrativeReportTemplate["prompts"] = []) =>
  buildSamplePreview({ template: { ...base, body, prompts }, documentHeader: header, logoDataUrl: "", typeNames: TYPES, withMri }).bodyHtml;

test("Live Preview switches with the With MRI / No MRI sample", () => {
  const body = "<div>{{#if HAS_MRI}}MRI Text{{else}}No MRI Text{{/if}}</div><div>{{PERSONAL_INJURY_RE_EXAM_2_PLAN}}</div>";
  assert.match(preview(body, true), />MRI Text/);
  assert.match(preview(body, false), /No MRI Text/);
  assert.match(preview(body, true), /1-2 time\(s\) per week/);
});

test("Has Future Care rule keeps Otherwise when the amount question is answered or hidden", () => {
  let t = addPromptToTemplate(base, "Recommend Care?", [], false, "yesno", "a");
  t = addPromptToTemplate(t, "Future Care Amount", ["$100"], false, "choices", "b");
  const body = "<div>" + buildRuleHtml({ token: "PROMPT_FUTURE_CARE_AMOUNT", show: "Future care: {{PROMPT_FUTURE_CARE_AMOUNT}}.", otherwise: "No future care." }) + "</div>";
  assert.match(preview(body, true, t.prompts), /Future care: \$100\./);
  const hidden = updatePromptInTemplate(t, "b", { showWhen: { promptId: "a", answers: ["No"] } });
  assert.match(preview(body, true, hidden.prompts), /No future care\./);
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
