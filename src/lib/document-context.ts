/**
 * The template values every document template can use (office, patient, case,
 * attorney, findings). Pure, so the case page's Generate PDF and the G.O.A.T.+
 * MRI referral fill a template with the exact same values. The per-document
 * values (IMAGING_*, SPECIALIST_*, REFERRAL_*) start blank here and are filled
 * in by the document that needs them.
 */
import { doiTokens } from "@/lib/additional-dois";
import { getFormalTitle } from "@/lib/honorifics";

export interface CommonDocumentInput {
  /** MM/DD/YYYY */
  todayUs: string;
  office: { officeName: string; address: string; phone: string; fax: string; email: string; doctorName: string };
  firstName: string;
  lastName: string;
  sex: string;
  maritalStatus: string;
  /** MM/DD/YYYY or "" */
  dobUs: string;
  /** MM/DD/YYYY or "" */
  dateOfInjuryUs: string;
  /** YYYY-MM-DD of the main date of injury (for the additional-DOI tokens). */
  primaryDoiIso: string;
  /** Serialized additional dates of injury (matrix.additionalDois). */
  additionalDoisRaw: string;
  phone: string;
  email: string;
  caseNumber: string;
  attorney: string;
  attorneyContact: { phone: string; fax: string; email: string; address: string } | null;
  findings: { xray: string; mri: string; specialist: string };
}

export function buildCommonDocumentContext(input: CommonDocumentInput): Record<string, string> {
  const { firstName, lastName } = input;
  const patientFullName = `${firstName} ${lastName}`.trim();
  // {{MR_MRS_MS_*}} tokens. getFormalTitle is the single source of
  // truth — see src/lib/honorifics.ts for the rule table.
  const formalTitle = getFormalTitle(input.sex, input.maritalStatus);
  const titleLast = lastName.trim() ? `${formalTitle} ${lastName.trim()}` : formalTitle;
  const titleFull = patientFullName ? `${formalTitle} ${patientFullName}` : formalTitle;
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
    PATIENT_DOB: input.dobUs,
    PATIENT_SEX: input.sex,
    MARITAL_STATUS: input.maritalStatus,
    DATE_OF_INJURY: input.dateOfInjuryUs,
    ...doiTokens(input.primaryDoiIso, input.additionalDoisRaw),
    PATIENT_PHONE: input.phone,
    PATIENT_EMAIL: input.email,
    CASE_NUMBER: input.caseNumber,
    ATTORNEY_NAME: input.attorney,
    ATTORNEY_PHONE: input.attorneyContact?.phone ?? "",
    ATTORNEY_FAX: input.attorneyContact?.fax ?? "",
    ATTORNEY_EMAIL: input.attorneyContact?.email ?? "",
    ATTORNEY_ADDRESS: input.attorneyContact?.address ?? "",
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
    XRAY_FINDINGS: input.findings.xray,
    MRI_CT_FINDINGS: input.findings.mri,
    SPECIALIST_RECOMMENDATIONS: input.findings.specialist,
  };
}
