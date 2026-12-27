/**
 * Everything the Template Creator can put into a report, in plain Title Case:
 * fields, exam sections, and If / Else conditions.
 */
import { appointmentTypeToTokenPrefix } from "@/lib/report-generator";
import { FUTURE_CARE_AMOUNT_TOKEN } from "@/lib/narrative-inputs";
import { narrativeReportAutoFields } from "@/lib/report-templates";

const EXTRA_LABELS: Record<string, string> = {
  DISCHARGE_DATE: "Discharge Date",
  IMAGING_SUMMARY: "Imaging Summary",
};

const autoLabels = new Map(narrativeReportAutoFields.map((field) => [field.token, field.label]));

export const fieldGroups: Array<{ label: string; tokens: string[] }> = [
  { label: "Office", tokens: ["TODAY_DATE", "OFFICE_NAME", "OFFICE_ADDRESS", "OFFICE_PHONE", "OFFICE_FAX", "OFFICE_EMAIL", "DOCTOR_NAME"] },
  { label: "Patient", tokens: ["PATIENT_FULL_NAME", "PATIENT_FIRST_NAME", "PATIENT_LAST_NAME", "MR_MRS_MS_LAST_NAME", "MR_MRS_MS_FULL_NAME", "HE_SHE", "HIS_HER", "PATIENT_DOB", "PATIENT_SEX", "MARITAL_STATUS", "PATIENT_PHONE", "PATIENT_EMAIL"] },
  { label: "Case & Attorney", tokens: ["DATE_OF_INJURY", "ADDITIONAL_DATES_OF_INJURY", "ALL_DATES_OF_INJURY", "INITIAL_EXAM", "CASE_NUMBER", "ATTORNEY_NAME", "ATTORNEY_PHONE", "ATTORNEY_FAX", "ATTORNEY_EMAIL", "ATTORNEY_ADDRESS", "CASE_STATUS", "LIEN_STATUS", "REVIEW_STATUS", "PRIOR_CARE", "PATIENT_NOTES", "DISCHARGE_DATE", "RB_SENT_DATE", "REDREQ_SIGNED_DATE"] },
  { label: "Visits & Diagnosis", tokens: ["FIRST_ENCOUNTER_DATE", "LATEST_ENCOUNTER_DATE", "ENCOUNTER_COUNT", "ENCOUNTER_TIMELINE", "PERIOD_START_DATE", "PERIOD_END_DATE", "DIAGNOSIS_LIST", "DIAGNOSIS_CODES"] },
  { label: "Findings & Imaging", tokens: ["XRAY_FINDINGS", "MRI_CT_FINDINGS", "IMAGING_SUMMARY", "XRAY_SUMMARY", "XRAY_SENT_DATE", "XRAY_COMPLETED_DATE", "XRAY_REVIEWED_DATE", "MRI_CT_SUMMARY", "MRI_SENT_DATE", "MRI_SCHEDULED_DATE", "MRI_COMPLETED_DATE", "MRI_REVIEWED_DATE"] },
  { label: "Referrals & Care", tokens: ["SPECIALIST_NAME", "SPECIALIST_SUMMARY", "SPECIALIST_RECOMMENDATIONS", "DECOMPRESSION_SUMMARY"] },
  { label: "Billing", tokens: ["CHARGE_LEDGER", "TOTAL_CHARGE_AMOUNT", "BILLED_AMOUNT", "PAID_AMOUNT", "PERCENTAGE_PAID", "PAID_DATE"] },
];

export const specialistNumbers = Array.from({ length: 10 }, (_, index) => index + 1);
export const specialistParts = [
  { value: "NAME", label: "Name" },
  { value: "SENT", label: "Sent Date" },
  { value: "COMPLETED", label: "Completed Date" },
  { value: "RECOMMENDATIONS", label: "Recommendations" },
];

export const soapSections = [
  { value: "SUBJECTIVE", label: "Subjective" },
  { value: "OBJECTIVE", label: "Objective" },
  { value: "ASSESSMENT", label: "Assessment" },
  { value: "PLAN", label: "Plan" },
];
const visitSections = [
  ...soapSections,
  { value: "DATE", label: "Date" },
  { value: "TYPE", label: "Appointment Type" },
  { value: "FREQUENCY", label: "Visit Frequency" },
];

/** "Exam" choices that are not one appointment type. */
const summaryExams = [
  { value: "ALL", label: "All Exams" },
  { value: "FIRST", label: "First Exam" },
  { value: "LATEST", label: "Latest Exam" },
  { value: "MACRO", label: "Macro Text" },
];
export const ANY_VISIT = "VISIT";

export interface ExamPick {
  /** "type:<appointment type name>", ANY_VISIT, or ALL / FIRST / LATEST / MACRO. */
  exam: string;
  number: string;
  section: string;
}

export function examOptions(typeNames: string[]) {
  return {
    types: typeNames
      .filter((name) => appointmentTypeToTokenPrefix(name))
      .map((name) => ({ value: `type:${name}`, label: name })),
    overall: [...summaryExams, { value: ANY_VISIT, label: "Any Visit By Number" }],
  };
}

export function examNumberChoices(exam: string): number[] {
  if (exam.startsWith("type:")) return Array.from({ length: 10 }, (_, index) => index + 1);
  if (exam === ANY_VISIT) return Array.from({ length: 20 }, (_, index) => index + 1);
  return [];
}

export function examSectionChoices(exam: string) {
  return examNumberChoices(exam).length ? visitSections : soapSections;
}

/** Keep number and section valid after the exam changes. */
export function normalizeExamPick(pick: ExamPick): ExamPick {
  const numbers = examNumberChoices(pick.exam);
  const sections = examSectionChoices(pick.exam);
  return {
    exam: pick.exam,
    number: numbers.includes(Number(pick.number)) ? pick.number : "1",
    section: sections.some((entry) => entry.value === pick.section) ? pick.section : sections[0].value,
  };
}

export function examToken(pick: ExamPick): string {
  const { exam, number, section } = normalizeExamPick(pick);
  if (exam.startsWith("type:")) return `${appointmentTypeToTokenPrefix(exam.slice(5))}_${number}_${section}`;
  if (exam === ANY_VISIT) return `ENCOUNTER_${number}_${section}`;
  return `${exam}_${section}`;
}

function titleCase(value: string) {
  return value.toLowerCase().replace(/(^|[\s_])([a-z])/g, (_m, gap: string, ch: string) => `${gap ? " " : ""}${ch.toUpperCase()}`);
}

/** Plain-English name for any token, including questions and exam sections. */
export function tokenLabel(
  token: string,
  typeNames: string[] = [],
  prompts: ReadonlyArray<{ token: string; label: string }> = [],
): string {
  const prompt = prompts.find((entry) => entry.token === token);
  if (prompt) return prompt.label;
  const condition = conditionPresets.find((entry) => entry.token === token);
  if (condition) return condition.label;
  const summary = /^(ALL|FIRST|LATEST|MACRO)_(SUBJECTIVE|OBJECTIVE|ASSESSMENT|PLAN)$/.exec(token);
  if (summary) {
    return `${summaryExams.find((entry) => entry.value === summary[1])?.label} · ${titleCase(summary[2])}`;
  }
  const visit = /^(.+?)_(\d+)_(SUBJECTIVE|OBJECTIVE|ASSESSMENT|PLAN|DATE|TYPE|FREQUENCY)$/.exec(token);
  if (visit) {
    const [, prefix, number, section] = visit;
    const exam =
      prefix === "ENCOUNTER"
        ? "Visit"
        : (typeNames.find((name) => appointmentTypeToTokenPrefix(name) === prefix) ?? titleCase(prefix));
    return `${exam} #${number} · ${section === "TYPE" ? "Appointment Type" : section === "FREQUENCY" ? "Visit Frequency" : titleCase(section)}`;
  }
  return autoLabels.get(token) ?? EXTRA_LABELS[token] ?? titleCase(token);
}

export interface ConditionPreset {
  token: string;
  label: string;
  short: string;
  /** Only usable when the template has this question. */
  needsPrompt?: boolean;
}

export const conditionPresets: ConditionPreset[] = [
  { token: "HAS_MRI", label: "Patient Has MRI", short: "Has MRI / No MRI" },
  { token: "HAS_XRAY", label: "Patient Has X-Ray", short: "Has X-Ray / No X-Ray" },
  { token: "HAS_PM_REFERRAL", label: "Has Pain Management Referral", short: "Has Pain Management Referral" },
  { token: "HAS_XRAY_FINDINGS", label: "Has X-Ray Findings", short: "Has X-Ray Findings" },
  { token: FUTURE_CARE_AMOUNT_TOKEN, label: "Has Future Care", short: "Has Future Care", needsPrompt: true },
  { token: "DECOMPRESSION_SUMMARY", label: "Had Decompression Treatment", short: "Had Decompression" },
  { token: "ADDITIONAL_DATES_OF_INJURY", label: "Has Additional Dates Of Injury", short: "Has Additional Injury Dates" },
];

export interface SearchHit {
  token: string;
  label: string;
  group: string;
}

/** Every insertable item, for the one search box. Questions are added by the caller. */
export function searchCatalog(typeNames: string[]): SearchHit[] {
  const hits: SearchHit[] = [];
  for (const group of fieldGroups) {
    for (const token of group.tokens) hits.push({ token, label: tokenLabel(token), group: group.label });
  }
  for (const n of specialistNumbers) {
    for (const part of specialistParts) {
      const token = `SPECIALIST_${n}_${part.value}`;
      hits.push({ token, label: tokenLabel(token), group: "Referrals & Care" });
    }
  }
  const { types, overall } = examOptions(typeNames);
  for (const exam of [...overall, ...types]) {
    const numbers = examNumberChoices(exam.value);
    for (const number of numbers.length ? numbers : [1]) {
      for (const section of examSectionChoices(exam.value)) {
        const token = examToken({ exam: exam.value, number: String(number), section: section.value });
        hits.push({ token, label: tokenLabel(token, typeNames), group: "Exam Sections" });
      }
    }
  }
  return hits;
}
