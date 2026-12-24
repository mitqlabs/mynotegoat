/**
 * Referral documents (Specialist Referral, Imaging Request): the values and
 * the printable HTML that the case page's Generate PDF prints. Moved here
 * unchanged from patient-case-file.tsx (12/16) so Generate PDF in the
 * browser and the G.O.A.T.+ referral PDF on the server use the SAME code:
 * same template, same tokens, same HTML, same title.
 *
 * Pure: no React, no browser, no network.
 */
import { doiTokens, parseAdditionalDois, serializeAdditionalDois } from "@/lib/additional-dois";
import { compareAttorneyPickerNames, isSelfRepresentedAttorney } from "@/lib/attorney-picker";
import { attorneyContactForCase } from "@/lib/self-represented-contact";
import { renderCaseNumber } from "@/lib/case-number";
import { mainEmailOf } from "@/lib/contact-email";
import { renderDocumentTemplate, type DocumentTemplate, type DocumentTemplateHeader } from "@/lib/document-templates";
import { normalizeReferralDates } from "@/lib/imaging-dates";
import { usableLegacyMriFindings } from "@/lib/legacy-mri";
import { getFormalTitle } from "@/lib/honorifics";
import { normalizeMaritalStatus } from "@/lib/marital-status";
import type { ContactRecord } from "@/lib/mock-data";
import { formatUsPhoneInput } from "@/lib/phone-format";
import { buildPrintableDocumentHtml } from "@/lib/printable-document";
import {
  buildIncludeImagingSection,
  realFindingsText,
  specialistIncludesImaging,
  templateUsesImagingTokens,
} from "@/lib/specialist-include-imaging";

export type DocImagingMode = "xray" | "mri";
export type DocImagingLaterality = "L" | "R" | "BL";

/** The fields of an X-Ray / MRI / CT referral the documents read. */
export type DocImagingReferral = {
  id: string;
  modalityLabel: string;
  center: string;
  sentDate: string;
  doneDate: string;
  reportReceivedDate: string;
  reportReviewedDate: string;
  regions: string[];
  lateralityByRegion: Record<string, DocImagingLaterality>;
  flexExtRegions: string[];
  findings?: string;
  patientRefused?: boolean;
  isPrior?: boolean;
};

/** The fields of a Specialist referral the documents read. */
export type DocSpecialistReferral = {
  id: string;
  specialist: string;
  sentDate: string;
  scheduledDate: string;
  completedDate?: string;
  reportReceivedDate: string;
  reportReviewedDate?: string;
  recommendations?: string;
  findings?: string;
  patientRefused?: boolean;
  includeImagingFindings?: boolean;
  imagingFindingsMode?: "none" | "both" | "mri" | "xray";
};

type ContactLike = Pick<ContactRecord, "name" | "category" | "phone"> & Partial<Pick<ContactRecord, "fax" | "address" | "email" | "emails">>;

export function normalizeLookupValue(value: string) {
  return value.trim().toLowerCase();
}

export const lateralityEnabledRegions = new Set([
  "shoulder",
  "elbow",
  "wrist",
  "hand",
  "hip",
  "knee",
  "ankle",
  "foot",
]);

export function getNames(fullName: string) {
  const [lastName = "", firstName = ""] = fullName.split(",").map((value) => value.trim());
  return { firstName, lastName };
}

export function formatUsDateInput(rawValue: string) {
  const digits = rawValue.replace(/\D/g, "").slice(0, 8);
  if (!digits) {
    return "";
  }
  if (digits.length <= 2) {
    return digits;
  }
  if (digits.length <= 4) {
    return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  }
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
}

export function toUsDate(value: string) {
  const trimmed = value.trim();
  if (!trimmed) {
    return "";
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [year, month, day] = trimmed.split("-");
    return `${month}/${day}/${year}`;
  }

  if (/^\d{2}\/\d{2}\/\d{4}$/.test(trimmed)) {
    return trimmed;
  }

  if (/^\d{2}\/\d{2}\/\d{2}$/.test(trimmed)) {
    const [month, day, year2] = trimmed.split("/");
    return `${month}/${day}/20${year2}`;
  }

  return formatUsDateInput(trimmed);
}

export function getTodayUsDate() {
  const now = new Date();
  const month = `${now.getMonth() + 1}`.padStart(2, "0");
  const day = `${now.getDate()}`.padStart(2, "0");
  const year = now.getFullYear();
  return `${month}/${day}/${year}`;
}

export function parseUsDate(value: string) {
  const formatted = toUsDate(value);
  const match = formatted.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) {
    return null;
  }
  const month = Number(match[1]);
  const day = Number(match[2]);
  const year = Number(match[3]);
  if (
    !Number.isFinite(month) ||
    !Number.isFinite(day) ||
    !Number.isFinite(year) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    Number.isNaN(date.getTime()) ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

export function toIsoDateFromUsDate(value: string) {
  const parsed = parseUsDate(value);
  if (!parsed) {
    return "";
  }
  const year = parsed.getUTCFullYear();
  const month = `${parsed.getUTCMonth() + 1}`.padStart(2, "0");
  const day = `${parsed.getUTCDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function supportsRegionLaterality(region: string) {
  return lateralityEnabledRegions.has(normalizeLookupValue(region));
}

export function formatRegionLabel(region: string, lateralityByRegion: Record<string, DocImagingLaterality>) {
  if (!supportsRegionLaterality(region)) {
    return region;
  }
  const laterality = lateralityByRegion[region];
  return laterality ? `${region} (${laterality})` : region;
}

export function formatImagingRegionsSummary(entry: Pick<DocImagingReferral, "regions" | "lateralityByRegion" | "flexExtRegions">, mode: DocImagingMode) {
  if (!entry.regions.length) {
    return "No regions selected";
  }
  return entry.regions
    .map((region) => {
      const baseLabel = formatRegionLabel(region, entry.lateralityByRegion);
      const hasFlexExt = mode === "xray" && entry.flexExtRegions.includes(region);
      return hasFlexExt ? `${baseLabel} (Flex/Ext)` : baseLabel;
    })
    .join(", ");
}

export function buildCaseNumber(dateOfLoss: string, lastName: string, firstName: string) {
  const formattedDate = toUsDate(dateOfLoss);
  const dateMatch = formattedDate.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!dateMatch) {
    return "";
  }

  const month = dateMatch[1];
  const day = dateMatch[2];
  const year = dateMatch[3].slice(-2);
  const cleanLast = lastName.replace(/[^a-zA-Z]/g, "").toUpperCase().slice(0, 2);
  const cleanFirst = firstName.replace(/[^a-zA-Z]/g, "").toUpperCase().slice(0, 2);

  return `${month}${day}${year}${cleanLast}${cleanFirst}`;
}

export function buildDocumentTitle(caseNumber: string, lastName: string, firstName: string, docType: string) {
  const nameStr = [lastName, firstName].filter(Boolean).join(", ");
  const prefix = [caseNumber, nameStr].filter(Boolean).join(" ");
  return prefix ? `${prefix} - ${docType}` : docType;
}


// ---- Values the case page derives from the case -----------------------------

/** Case # shown on the case page (custom format if the case was stamped with one). */
export function caseNumberFor(input: { dateOfLoss: string; lastName: string; firstName: string; stampedFormat?: string; stampedSeq?: string }): string {
  if (input.stampedFormat) {
    const m = toUsDate(input.dateOfLoss).match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    return renderCaseNumber(input.stampedFormat, {
      mm: m?.[1],
      dd: m?.[2],
      yyyy: m?.[3],
      lastName: input.lastName,
      firstName: input.firstName,
      seq: parseInt(input.stampedSeq ?? "", 10) || undefined,
    });
  }
  return buildCaseNumber(input.dateOfLoss, input.lastName, input.firstName);
}

// FINDINGS tokens are intended to be just the radiologist's prose
// for the letter body — no dates, no modality prefix. Per referral: findings
// text as-is, "[Region(s)]: Patient refused" when refused, else skipped.
// Blocks are separated by blank lines.
export function buildFindingsString(referrals: ReadonlyArray<Pick<DocImagingReferral, "findings" | "patientRefused" | "regions" | "lateralityByRegion" | "modalityLabel">>): string {
  const blocks: string[] = [];
  for (const referral of referrals) {
    const text = referral.findings?.trim();
    if (text) {
      blocks.push(text);
      continue;
    }
    if (referral.patientRefused) {
      const regions =
        referral.regions.length > 0
          ? referral.regions
              .map((region) => formatRegionLabel(region, referral.lateralityByRegion))
              .join(", ")
          : referral.modalityLabel;
      blocks.push(`${regions}: Patient refused`);
    }
  }
  return blocks.join("\n\n");
}

/** {{XRAY_FINDINGS}}: per-referral findings, else the old single findings field, else "-". */
export function xrayFindingsForTemplates(xrayReferrals: Parameters<typeof buildFindingsString>[0], legacyXrayFindings: string): string {
  const built = buildFindingsString(xrayReferrals);
  if (built) return built;
  const legacy = legacyXrayFindings.trim();
  if (legacy) return legacy;
  return "-";
}

/** {{MRI_CT_FINDINGS}}: same, ignoring an old import's facility name in the findings field. */
export function mriFindingsForTemplates(mriReferrals: ReadonlyArray<Parameters<typeof buildFindingsString>[0][number] & { center?: string }>, legacyMriFindings: string): string {
  const built = buildFindingsString(mriReferrals);
  if (built) return built;
  const legacy = usableLegacyMriFindings(legacyMriFindings, mriReferrals.map((r) => r.center ?? ""));
  if (legacy) return legacy;
  return "-";
}

/** {{SPECIALIST_RECOMMENDATIONS}} */
export function specialistRecommendationsForTemplates(specialistReferrals: ReadonlyArray<Pick<DocSpecialistReferral, "specialist" | "recommendations">>, legacy: string): string {
  const perSpec = specialistReferrals
    .filter((s) => s.recommendations?.trim())
    .map((s) => `${s.specialist}: ${s.recommendations!.trim()}`)
    .join("\n\n");
  if (perSpec) return perSpec;
  return legacy.trim() || "-";
}

/** Specialist referral entries exactly as the case page loads them. */
export function normalizeSpecialistReferralsForCase(value: unknown): DocSpecialistReferral[] {
  if (!Array.isArray(value)) return [];
  return (value as Record<string, unknown>[]).map((raw) => normalizeReferralDates({
    id: typeof raw.id === "string" && raw.id ? raw.id : crypto.randomUUID(),
    specialist: typeof raw.specialist === "string" ? raw.specialist : "",
    sentDate: typeof raw.sentDate === "string" ? raw.sentDate : "",
    scheduledDate: typeof raw.scheduledDate === "string" ? raw.scheduledDate : "",
    completedDate: typeof raw.completedDate === "string" ? raw.completedDate : "",
    reportReceivedDate: typeof raw.reportReceivedDate === "string" ? raw.reportReceivedDate : "",
    reportReviewedDate: typeof raw.reportReviewedDate === "string" ? raw.reportReviewedDate : "",
    recommendations: typeof raw.recommendations === "string" ? raw.recommendations : "",
    findings: typeof raw.findings === "string" ? raw.findings : "",
    patientRefused: raw.patientRefused === true,
    includeImagingFindings: raw.includeImagingFindings === true,
    imagingFindingsMode:
      raw.imagingFindingsMode === "both" ||
      raw.imagingFindingsMode === "mri" ||
      raw.imagingFindingsMode === "xray"
        ? raw.imagingFindingsMode
        : raw.includeImagingFindings === true
          ? "both"
          : "none",
  }));
}

/** X-Ray / MRI / CT entries exactly as the case page loads them. */
export function normalizeImagingReferralsForCase<T extends DocImagingReferral = DocImagingReferral>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as T[]).map((r) => normalizeReferralDates({ ...r, findings: r.findings ?? "" }))
    : [];
}

// ---- Contacts (same matching as the case page) --------------------------------

/** The case's attorney in Contacts (never for a self-represented patient). */
export function findAttorneyContact<C extends ContactLike>(contacts: readonly C[], attorney: string): C | null {
  if (isSelfRepresentedAttorney(attorney)) return null;
  const attorneyContacts = contacts
    .filter((contact) => normalizeLookupValue(contact.category) === "attorney")
    .sort((a, b) => compareAttorneyPickerNames(a.name, b.name));
  return attorneyContacts.find((contact) => normalizeLookupValue(contact.name) === normalizeLookupValue(attorney)) ?? null;
}

/** The specialist in Contacts (Specialist category), by name. */
export function findSpecialistContact<C extends ContactLike>(contacts: readonly C[], specialist: string): C | null {
  const directory = contacts
    .filter((contact) => normalizeLookupValue(contact.category) === "specialist")
    .sort((a, b) => a.name.localeCompare(b.name));
  return directory.find((contact) => normalizeLookupValue(contact.name) === normalizeLookupValue(specialist)) ?? null;
}

/** The imaging center in Contacts (Imaging Center category), by name. */
export function findImagingCenterContact<C extends ContactLike>(contacts: readonly C[], center: string): C | null {
  const map = new Map<string, C>();
  for (const contact of contacts
    .filter((c) => normalizeLookupValue(c.category) === "imaging center")
    .sort((a, b) => a.name.localeCompare(b.name))) {
    map.set(contact.name.trim().toLowerCase(), contact);
  }
  return map.get(center.trim().toLowerCase()) ?? null;
}

// ---- Template values ----------------------------------------------------------

export interface CommonDocumentInput {
  todayUs: string;
  office: { officeName: string; address: string; phone: string; fax: string; email: string; doctorName: string };
  firstName: string;
  lastName: string;
  patientSex: string;
  maritalStatus: string;
  /** As shown on the case page (MM/DD/YYYY). */
  patientDob: string;
  dateOfLoss: string;
  /** The case's stored date of loss (fallback for the additional-DOI tokens). */
  storedDateOfLoss: string;
  additionalDois: string[];
  patientPhone: string;
  patientEmail: string;
  caseNumber: string;
  attorney: string;
  attorneyContact: ContactLike | null;
  xrayFindings: string;
  mriFindings: string;
  specialistRecommendations: string;
}

export function buildCommonDocumentContext(input: CommonDocumentInput): Record<string, string> {
  const { firstName, lastName } = input;
  const patientFullName = `${firstName} ${lastName}`.trim();
  // {{MR_MRS_MS_*}} tokens. getFormalTitle is the single source of
  // truth — see src/lib/honorifics.ts for the rule table.
  const formalTitle = getFormalTitle(input.patientSex as Parameters<typeof getFormalTitle>[0], input.maritalStatus as Parameters<typeof getFormalTitle>[1]);
  const titleLast = lastName.trim() ? `${formalTitle} ${lastName.trim()}` : formalTitle;
  const titleFull = patientFullName ? `${formalTitle} ${patientFullName}` : formalTitle;
  const attorneyContact = input.attorneyContact;
  return {
    TODAY_DATE: input.todayUs,
    OFFICE_NAME: input.office.officeName,
    OFFICE_ADDRESS: input.office.address,
    OFFICE_PHONE: input.office.phone,
    OFFICE_FAX: input.office.fax,
    OFFICE_EMAIL: input.office.email,
    DOCTOR_NAME: input.office.doctorName,
    PATIENT_FULL_NAME: patientFullName,
    PATIENT_FIRST_NAME: firstName,
    PATIENT_LAST_NAME: lastName,
    MR_MRS_MS_LAST_NAME: titleLast,
    MR_MRS_MS_FULL_NAME: titleFull,
    PATIENT_DOB: toUsDate(input.patientDob),
    PATIENT_SEX: input.patientSex,
    MARITAL_STATUS: input.maritalStatus,
    DATE_OF_INJURY: toUsDate(input.dateOfLoss),
    ...doiTokens(toIsoDateFromUsDate(input.dateOfLoss) || input.storedDateOfLoss, serializeAdditionalDois(input.additionalDois)),
    PATIENT_PHONE: input.patientPhone,
    PATIENT_EMAIL: input.patientEmail,
    CASE_NUMBER: input.caseNumber,
    ATTORNEY_NAME: input.attorney,
    ATTORNEY_PHONE: attorneyContact?.phone ?? "",
    ATTORNEY_FAX: attorneyContact?.fax ?? "",
    ATTORNEY_EMAIL: (attorneyContact ? mainEmailOf(attorneyContact) : ""),
    ATTORNEY_ADDRESS: attorneyContact?.address ?? "",
    SPECIALIST_NAME: "",
    SPECIALIST_PHONE: "",
    SPECIALIST_FAX: "",
    SPECIALIST_EMAIL: "",
    SPECIALIST_ADDRESS: "",
    REFERRAL_SENT_DATE: "",
    REFERRAL_SCHEDULED_DATE: "",
    IMAGING_TYPE: "",
    IMAGING_CENTER: "",
    IMAGING_PHONE: "",
    IMAGING_FAX: "",
    IMAGING_EMAIL: "",
    IMAGING_ADDRESS: "",
    IMAGING_REGIONS: "",
    IMAGING_SENT_DATE: "",
    IMAGING_DONE_DATE: "",
    IMAGING_REPORT_RECEIVED_DATE: "",
    IMAGING_REPORT_REVIEWED_DATE: "",
    XRAY_FINDINGS: input.xrayFindings,
    MRI_CT_FINDINGS: input.mriFindings,
    SPECIALIST_RECOMMENDATIONS: input.specialistRecommendations,
  };
}

// ---- The documents ------------------------------------------------------------

export interface ReferralDocument {
  /** The print window's title: Chrome's "Save as PDF" suggests it as the file name. */
  title: string;
  html: string;
  templateName: string;
}

interface DocCommon {
  common: Record<string, string>;
  caseNumber: string;
  firstName: string;
  lastName: string;
  header: DocumentTemplateHeader;
  logoDataUrl: string;
  promptAnswers?: Record<string, string>;
}

function printable(d: DocCommon, template: DocumentTemplate, title: string, renderedHeader: string, renderedBody: string): ReferralDocument {
  const html = buildPrintableDocumentHtml({
    title,
    headerHtml: renderedHeader,
    bodyHtml: renderedBody,
    headerFontFamily: d.header.fontFamily,
    fontFamily: template.fontFamily,
    includeLogo: d.header.active ? d.header.showOfficeLogo : template.showOfficeLogo,
    logoDataUrl: d.logoDataUrl,
  });
  return { title, html, templateName: template.name };
}

/** The Specialist Referral the case page's Generate PDF prints for one referral. */
export function buildSpecialistReferralDocument(
  d: DocCommon & {
    template: DocumentTemplate;
    entry: DocSpecialistReferral;
    specialistContact: ContactLike | null;
    xrayFindings: string;
    mriFindings: string;
  },
): ReferralDocument {
  const { entry, specialistContact, template, header, promptAnswers } = d;
  const context: Record<string, string> = {
    ...d.common,
    SPECIALIST_NAME: entry.specialist,
    SPECIALIST_PHONE: specialistContact?.phone ?? "",
    SPECIALIST_FAX: specialistContact?.fax ?? "",
    SPECIALIST_EMAIL: (specialistContact ? mainEmailOf(specialistContact) : ""),
    SPECIALIST_ADDRESS: specialistContact?.address ?? "",
    REFERRAL_SENT_DATE: toUsDate(entry.sentDate),
    REFERRAL_SCHEDULED_DATE: toUsDate(entry.scheduledDate),
    REFERRAL_COMPLETED_DATE: toUsDate(entry.completedDate ?? ""),
    REFERRAL_RECEIVED_DATE: toUsDate(entry.reportReceivedDate),
    REFERRAL_REVIEWED_DATE: toUsDate(entry.reportReviewedDate ?? ""),
  };
  // "Include Imaging" (one checkbox per specialist referral). Any old
  // chip choice (XR/MR, MR, XR) reads as on. When on, add only the
  // imaging findings that exist; when off, everything is blank, as before.
  const includeImaging = specialistIncludesImaging(entry);
  const xrayReal = includeImaging ? realFindingsText(d.xrayFindings) : "";
  const mriReal = includeImaging ? realFindingsText(d.mriFindings) : "";
  context.INCLUDE_IMAGING_FINDINGS = xrayReal || mriReal ? "yes" : "";
  context.XRAY_FINDINGS = xrayReal;
  context.MRI_CT_FINDINGS = mriReal;
  const imagingSection = includeImaging ? buildIncludeImagingSection(d.xrayFindings, d.mriFindings) : "";
  context.IMAGING_FINDINGS = imagingSection;

  const renderedHeader = header.active ? renderDocumentTemplate(header.body, context, undefined, promptAnswers) : "";
  let renderedBody = renderDocumentTemplate(template.body, context, undefined, promptAnswers);
  // If the template doesn't place imaging findings itself, add the
  // section at the end so Include Imaging still shows in the PDF.
  if (imagingSection && !templateUsesImagingTokens(template.body, header.active ? header.body : "")) {
    renderedBody = `${renderedBody.replace(/\s+$/, "")}

${imagingSection}`;
  }
  const title = buildDocumentTitle(d.caseNumber, d.lastName, d.firstName, `${template.name} - ${entry.specialist}`);
  return printable(d, template, title, renderedHeader, renderedBody);
}

/** The Imaging Request the case page's Generate PDF prints for one X-Ray or MRI / CT referral. */
export function buildImagingRequestDocument(
  d: DocCommon & {
    template: DocumentTemplate;
    mode: DocImagingMode;
    entry: DocImagingReferral;
    imagingCenterContact: ContactLike | null;
  },
): ReferralDocument {
  const { entry, imagingCenterContact, template, header, promptAnswers, mode } = d;
  const context: Record<string, string> = {
    ...d.common,
    IMAGING_TYPE: entry.modalityLabel,
    IMAGING_CENTER: entry.center,
    IMAGING_PHONE: imagingCenterContact?.phone ?? "",
    IMAGING_FAX: imagingCenterContact?.fax ?? "",
    IMAGING_EMAIL: (imagingCenterContact ? mainEmailOf(imagingCenterContact) : ""),
    IMAGING_ADDRESS: imagingCenterContact?.address ?? "",
    IMAGING_REGIONS: formatImagingRegionsSummary(entry, mode),
    IMAGING_SENT_DATE: toUsDate(entry.sentDate),
    IMAGING_DONE_DATE: toUsDate(entry.doneDate),
    IMAGING_REPORT_RECEIVED_DATE: toUsDate(entry.reportReceivedDate),
    IMAGING_REPORT_REVIEWED_DATE: toUsDate(entry.reportReviewedDate),
    REFERRAL_SENT_DATE: toUsDate(entry.sentDate),
  };
  const renderedHeader = header.active ? renderDocumentTemplate(header.body, context, undefined, promptAnswers) : "";
  const renderedBody = renderDocumentTemplate(template.body, context, undefined, promptAnswers);
  const title = buildDocumentTitle(d.caseNumber, d.lastName, d.firstName, `${template.name} - ${entry.modalityLabel}`);
  return printable(d, template, title, renderedHeader, renderedBody);
}

/** The template Generate PDF uses for a scope: the active one, else the first. */
export function referralTemplateFor(templates: readonly DocumentTemplate[], scope: "specialistReferral" | "imagingRequest"): DocumentTemplate | null {
  const list = templates.filter((template) => template.scope === scope);
  return list.find((template) => template.active) ?? list[0] ?? null;
}

// ---- Server side: the same values, from the saved case ------------------------

/** The saved case row fields the documents need (patients table). */
export interface CaseRowForDocs {
  full_name?: string | null;
  dob?: string | null;
  sex?: string | null;
  marital_status?: string | null;
  phone?: string | null;
  email?: string | null;
  attorney?: string | null;
  date_of_loss?: string | null;
  matrix?: Record<string, unknown> | null;
  xray_referrals?: unknown;
  mri_referrals?: unknown;
  specialist_referrals?: unknown;
}

/**
 * What the case page holds right after it opens this case (its useState
 * starting values), from the saved row. The server builds the document from
 * these, so it prints what Generate PDF prints for the saved case.
 */
export function caseDocValuesFromRow(row: CaseRowForDocs, contacts: readonly ContactLike[], todayUs: string, office: CommonDocumentInput["office"]) {
  const fullName = row.full_name ?? "";
  const { firstName, lastName } = getNames(fullName);
  const matrix = (row.matrix ?? {}) as Record<string, string | undefined>;
  const dateOfLoss = toUsDate(row.date_of_loss ?? "");
  const attorney = row.attorney ?? "";
  const xrayReferrals = normalizeImagingReferralsForCase(row.xray_referrals);
  const mriReferrals = normalizeImagingReferralsForCase(row.mri_referrals);
  const specialistReferrals = normalizeSpecialistReferralsForCase(row.specialist_referrals);
  const xrayFindings = xrayFindingsForTemplates(xrayReferrals, matrix.xrayFindings ?? "");
  const mriFindings = mriFindingsForTemplates(mriReferrals, matrix.mriCtFindings ?? "");
  const caseNumber = caseNumberFor({ dateOfLoss, lastName, firstName, stampedFormat: matrix.caseNumberFormat, stampedSeq: matrix.caseSeq });
  const common = buildCommonDocumentContext({
    todayUs,
    office,
    firstName,
    lastName,
    patientSex: row.sex ?? "",
    maritalStatus: normalizeMaritalStatus(row.marital_status) ?? "",
    patientDob: toUsDate(row.dob ?? ""),
    dateOfLoss,
    storedDateOfLoss: row.date_of_loss ?? "",
    additionalDois: parseAdditionalDois(matrix.additionalDois),
    patientPhone: formatUsPhoneInput(row.phone ?? ""),
    patientEmail: row.email ?? "",
    caseNumber,
    attorney,
    attorneyContact: attorneyContactForCase(attorney, findAttorneyContact(contacts, attorney), matrix),
    xrayFindings,
    mriFindings,
    specialistRecommendations: specialistRecommendationsForTemplates(specialistReferrals, matrix.specialistRecommendations ?? ""),
  });
  return { firstName, lastName, fullName, caseNumber, common, xrayFindings, mriFindings, xrayReferrals, mriReferrals, specialistReferrals, attorney };
}
