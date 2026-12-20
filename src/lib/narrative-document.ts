/**
 * Shared narrative report printable HTML builder (moved from
 * patient-case-file.tsx so the browser print preview and G.O.A.T.+
 * server-side report PDF generation use the EXACT same code).
 *
 * Pure: no React, no browser, no network.
 */
import { renderDocumentTemplate, type DocumentTemplateHeader } from "@/lib/document-templates";
import { applyNarrativeAnswers, omitInactivePromptSentences } from "@/lib/narrative-inputs";
import { buildSoapPrintFragment } from "@/lib/print-soap";
import { buildPrintableDocumentHtml, escapeHtml } from "@/lib/printable-document";
import { buildDocumentTitle } from "@/lib/referral-document";
import {
  buildNarrativeReportContext,
  renderNarrativeReportBody,
  type NarrativeReportBuildInput,
} from "@/lib/report-generator";
import type { NarrativeReportTemplate } from "@/lib/report-templates";

export interface BillingStatementForNarrativeConfig {
  officeName: string;
  officeAddress: string;
  officePhone: string;
  officeFax: string;
  officeEmail: string;
  logoDataUrl: string;
  patientName: string;
  patientDob: string;
  patientDoi: string;
  caseNumber: string;
  attorneyName: string;
  attorneyPhone: string;
  providerName: string;
  diagnoses: Array<{ code: string; description: string }>;
  charges: Array<{
    encounterDate: string;
    procedureCode: string;
    description: string;
    units: number;
    lineTotal: number;
  }>;
  total: number;
}

/**
 * Build a billing statement HTML fragment for attaching to the narrative PDF.
 * Uses the same compact professional layout as the billing page print.
 */
export function buildBillingStatementHtmlForNarrative(config: BillingStatementForNarrativeConfig): string {
  if (!config.charges.length) return "";

  const fmtMoney = (v: number) =>
    new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(v);

  const logoMarkup = config.logoDataUrl.trim()
    ? `<img alt="Office Logo" src="${escapeHtml(config.logoDataUrl)}" class="bill-logo" />`
    : "";

  const diagnosisRows = config.diagnoses
    .map(
      (d, i) => `<tr><td>${i + 1}</td><td>${escapeHtml(d.code)}</td><td>${escapeHtml(d.description)}</td></tr>`,
    )
    .join("");

  const diagnosisSection = config.diagnoses.length
    ? `<section class="bill-section">
        <h3>Diagnoses</h3>
        <table><thead><tr><th>#</th><th>Code</th><th>Description</th></tr></thead>
        <tbody>${diagnosisRows}</tbody></table>
      </section>`
    : "";

  const chargeRows = config.charges
    .map(
      (c, i) => `<tr>
        <td>${i + 1}</td>
        <td>${escapeHtml(c.encounterDate)}</td>
        <td>${escapeHtml(`${c.procedureCode} - ${c.description}`)}</td>
        <td>11</td>
        <td>${c.units}</td>
        <td>${escapeHtml(fmtMoney(c.lineTotal))}</td>
        <td>${escapeHtml(fmtMoney(0))}</td>
      </tr>`,
    )
    .join("");

  return `<div class="billing-pages" style="page-break-before: always;">
    <header class="bill-letterhead">
      ${logoMarkup}
      <div class="bill-office-info">
        <p class="bill-office-name">${escapeHtml(config.officeName)}</p>
        <p class="bill-office-detail">
          ${escapeHtml(config.officeAddress)}<br />
          T: ${escapeHtml(config.officePhone)}${config.officeFax.trim() ? ` | F: ${escapeHtml(config.officeFax)}` : ""}<br />
          ${escapeHtml(config.officeEmail)}
        </p>
      </div>
    </header>
    <div class="bill-title">Statement for Reimbursement</div>
    <div class="bill-meta-row">
      <div>
        <strong>Patient:</strong> ${escapeHtml(config.patientName)}${config.caseNumber ? ` (${escapeHtml(config.caseNumber)})` : ""}<br />
        <strong>DOB:</strong> ${escapeHtml(config.patientDob || "-")}<br />
        <strong>Date of Injury:</strong> ${escapeHtml(config.patientDoi || "-")}
      </div>
      <div style="text-align:right">
        <strong>Attorney:</strong> ${escapeHtml(config.attorneyName || "-")}<br />
        <strong>Attorney Phone:</strong> ${escapeHtml(config.attorneyPhone || "-")}<br />
        <strong>Provider:</strong> ${escapeHtml(config.providerName || "-")}
      </div>
    </div>
    ${diagnosisSection}
    <section class="bill-section">
      <h3>Procedures</h3>
      <table>
        <thead><tr><th>ID</th><th>Date</th><th>Service</th><th>POS</th><th>Un</th><th>Charge</th><th>Tax</th></tr></thead>
        <tbody>${chargeRows}</tbody>
      </table>
    </section>
    <div class="bill-totals">
      <div class="bill-total-box">Total: ${escapeHtml(fmtMoney(config.total))}</div>
    </div>
  </div>`;
}

export interface NarrativePrintableDocumentInput {
  template: NarrativeReportTemplate;
  documentHeader: DocumentTemplateHeader;
  logoDataUrl: string;
  reportInput: NarrativeReportBuildInput;
  promptValues: Record<string, string>;
  attachEncounters?: Array<{
    encounterDate: string;
    provider: string;
    appointmentType: string;
    signed: boolean;
    soap: Record<string, string>;
  }>;
  attachBilling?: boolean;
  billingCharges?: BillingStatementForNarrativeConfig["charges"];
}

export interface NarrativePrintableDocumentResult {
  title: string;
  html: string;
  headerHtml: string;
  bodyHtml: string;
  appliedAnswers: Record<string, string>;
  attachedEncountersCount: number;
  attachedBilling: boolean;
  includedSections: string[];
}

export function buildNarrativePrintableDocument(
  input: NarrativePrintableDocumentInput,
): NarrativePrintableDocumentResult {
  const { template, documentHeader, logoDataUrl, reportInput, promptValues } = input;
  const { context, rawHtmlTokens } = buildNarrativeReportContext({
    ...reportInput,
    promptValues,
  });

  const appliedAnswers = applyNarrativeAnswers(template.prompts, promptValues);
  for (const [token, value] of Object.entries(appliedAnswers)) {
    context[token] = value;
  }

  const headerHtml = documentHeader.active
    ? renderDocumentTemplate(documentHeader.body, context, rawHtmlTokens)
    : "";
  const bodyHtml = renderNarrativeReportBody(
    omitInactivePromptSentences(template.body, template.prompts, appliedAnswers),
    context,
    rawHtmlTokens,
  );

  const attachedEncounters = input.attachEncounters ?? [];
  const encounterPagesHtml = attachedEncounters.length
    ? buildSoapPrintFragment({
        officeName: reportInput.office.officeName,
        officeAddress: reportInput.office.address,
        officePhone: reportInput.office.phone,
        officeFax: reportInput.office.fax,
        officeEmail: reportInput.office.email,
        logoDataUrl,
        patientName: reportInput.patient.fullName,
        encounters: attachedEncounters,
      })
    : "";

  const charges = input.attachBilling ? (input.billingCharges ?? []) : [];
  const billingPagesHtml =
    input.attachBilling && charges.length > 0
      ? buildBillingStatementHtmlForNarrative({
          officeName: reportInput.office.officeName,
          officeAddress: reportInput.office.address,
          officePhone: reportInput.office.phone,
          officeFax: reportInput.office.fax,
          officeEmail: reportInput.office.email,
          logoDataUrl,
          patientName: `${reportInput.patient.lastName}, ${reportInput.patient.firstName}`.trim(),
          patientDob: reportInput.patient.dob,
          patientDoi: reportInput.patient.dateOfLoss,
          caseNumber: reportInput.patient.caseNumber,
          attorneyName: reportInput.patient.attorney,
          attorneyPhone: reportInput.patient.attorneyPhone,
          providerName: reportInput.office.doctorName,
          diagnoses: reportInput.diagnoses,
          charges,
          total: charges.reduce((sum, c) => sum + c.lineTotal, 0),
        })
      : "";

  const title = buildDocumentTitle(
    reportInput.patient.caseNumber,
    reportInput.patient.lastName,
    reportInput.patient.firstName,
    template.name,
  );

  // Same as the case page's narrative preview/print: the document header
  // (office letterhead) is placed at the top of the editable body, joined
  // with <br/>, and printed as body content (not in the .header slot), so
  // G.O.A.T.+ PDFs match the on-site Report Generator 1:1.
  const printableBodyHtml = [headerHtml.trim() ? headerHtml : "", bodyHtml]
    .filter(Boolean)
    .join("<br/>");

  const html = buildPrintableDocumentHtml({
    title,
    headerHtml: "",
    bodyHtml: printableBodyHtml,
    headerFontFamily: documentHeader.fontFamily,
    fontFamily: template.fontFamily,
    includeLogo: documentHeader.active ? documentHeader.showOfficeLogo : true,
    logoDataUrl,
    encounterPagesHtml,
    billingPagesHtml,
  });

  const includedSections: string[] = [template.name];
  if (attachedEncounters.length > 0) {
    includedSections.push(
      `Attached Encounters (${attachedEncounters.length})`,
    );
  }
  if (billingPagesHtml) {
    includedSections.push("Billing Statement");
  }

  return {
    title,
    html,
    headerHtml,
    bodyHtml,
    appliedAnswers,
    attachedEncountersCount: attachedEncounters.length,
    attachedBilling: Boolean(billingPagesHtml),
    includedSections,
  };
}

/**
 * Fill patient-name blanks in an attorney email template / Outlook R&B
 * signature: replaces underline blanks (`_____`, 3+ underscores) as well as
 * standard `{{PATIENT_NAME}}` / `{{PATIENT_FULL_NAME}}` / `{{FULL_NAME}}`
 * and `[Patient Name]` / `<Patient Name>` placeholders with `patientFullName`.
 */
export function fillPatientNameBlanks(templateText: string, patientFullName: string): string {
  const name = patientFullName.trim();
  if (!templateText || !name) return templateText;
  return templateText
    .replace(/\{\{\s*(?:PATIENT_FULL_NAME|PATIENT_NAME|FULL_NAME)\s*\}\}/gi, name)
    .replace(/\[\s*patient(?:'s)?\s*(?:full\s*)?name\s*\]/gi, name)
    .replace(/<\s*patient(?:'s)?\s*(?:full\s*)?name\s*>/gi, name)
    .replace(/_{3,}/g, name);
}

/**
 * Lightweight PDF page counter (scans raw PDF bytes for `/Type /Page` leaf
 * objects, excluding `/Type /Pages`). Always returns at least 1 for non-empty
 * PDF data.
 */
export function estimatePdfPageCount(bytes: Uint8Array): number {
  if (!bytes.byteLength) return 0;
  const text = new TextDecoder("latin1").decode(bytes);
  const matches = text.match(/\/Type\s*\/Page(?![a-zA-Z])/g);
  return matches && matches.length > 0 ? matches.length : 1;
}
