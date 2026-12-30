/**
 * G.O.A.T.+ narrative report PDF generation, Patient Files save, and
 * Outlook attorney email draft (GOA-139).
 *
 *   goat_report_pdf_options         READ-ONLY: returns the office's active
 *                                   narrative report templates, every pop-up
 *                                   question (including "Recommend Decompression?"
 *                                   and its follow-up options), available
 *                                   encounters & billing charges, and the
 *                                   resolved attorney email + R&B template
 *                                   preview.
 *   goat_generate_report_pdf        Step 1 of 2: validates pop-up answers,
 *                                   builds the exact NoteGoat narrative report
 *                                   PDF (reusing src/lib/narrative-document.ts
 *                                   + headless Chromium), prepares the ready-
 *                                   to-send Outlook attorney email draft
 *                                   (filling patient-name blanks like "_____"),
 *                                   and mints a signed SHA-256 confirm_token.
 *                                   Saves NOTHING. Sends NOTHING.
 *   goat_confirm_save_report_pdf    Step 2 of 2: verifies confirm_token and
 *                                   document SHA-256 parity, renders the PDF,
 *                                   and saves it to the patient's Patient Files
 *                                   (with 3-try CAS retry & idempotency).
 *                                   Sends NOTHING.
 */
import { hash } from "node:crypto";
import { attorneyContactForCase } from "@/lib/self-represented-contact";
import { z } from "zod";
import { mainEmailOf } from "@/lib/contact-email";
import { normalizeContactDirectory } from "@/lib/contact-directory";
import { normalizeDocumentTemplateLibrary } from "@/lib/document-templates";
import {
  EMAIL_TEMPLATES_STORAGE_KEY,
  fillEmailTemplate,
  liveEmailTemplates,
  resolveEmailTemplates,
  type EmailTemplate,
} from "@/lib/email-template-core";
import type {
  EncounterChargeEntry,
  EncounterDiagnosisEntry,
  EncounterMacroRunRecord,
  EncounterNoteRecord,
} from "@/lib/encounter-notes";
import { displayFileName } from "@/lib/file-display-name";
import { withCaseNumberPrefix } from "@/lib/file-naming";
import { caseNumberOf } from "@/lib/follow-up-queue";
import { getFormalTitle } from "@/lib/honorifics";
import { normalizeMaritalStatus } from "@/lib/marital-status";
import type { PatientRecord } from "@/lib/mock-data";
import {
  buildNarrativePrintableDocument,
  estimatePdfPageCount,
  fillPatientNameBlanks,
  type BillingStatementForNarrativeConfig,
} from "@/lib/narrative-document";
import {
  applyNarrativeAnswers,
  correctNarrativeAmountTypos,
  FUTURE_CARE_AMOUNT_TOKEN,
  futureCareAutoFillApplies,
  HOW_MANY_TREATMENTS_TOKEN,
  mergeNarrativeInputDefaults,
  resolveAutoFutureCareAmount,
  resolveAutoFutureCareAmountForPrompts,
  narrativePromptVisible,
  promptInputKind,
  RECOMMEND_DECOMPRESSION_TOKEN,
  SPINE_REGION_TOKEN,
  visibleNarrativePrompts,
} from "@/lib/narrative-inputs";
import { normalizeOfficeSettings } from "@/lib/office-settings";
import { PATIENT_DIAGNOSES_STORAGE_KEY } from "@/lib/patient-diagnoses";
import { escapeHtml } from "@/lib/printable-document";
import {
  caseDocValuesFromRow,
  findAttorneyContact,
  toUsDate,
  type CaseRowForDocs,
} from "@/lib/referral-document";
import {
  normalizeLibrary,
  type NarrativeReportPrompt,
  type NarrativeReportTemplate,
} from "@/lib/report-templates";
import { roleLabel } from "@/lib/mcp/access";
import { CONFIRM_TTL_MS, TOKEN_REFUSAL, mintConfirmToken, openConfirmToken } from "@/lib/mcp/confirm-token";
import { loadKv, loadPatientsForLookup } from "@/lib/mcp/data";
import { renderReferralPdf, type PdfRenderer } from "@/lib/mcp/pdf-render";
import type { EncounterNoteTextRow, EncounterRowLite, PatientRowLite } from "@/lib/mcp/reader";
import { KEYS, caseNoteEntriesForCleanup, normalizeCaseNotes } from "@/lib/mcp/records";
import { stripDatedNoteCopies } from "@/lib/legacy-case-notes";
import { OFFICE_SETTINGS_KEY, type McpCaller } from "@/lib/mcp/session";
import { classifyVisitKind } from "@/lib/encounter-copy-forward";
import { isPostDischargeReportName } from "@/lib/tits-post-discharge-guard";
import { resolveDischargeDate } from "@/lib/discharge-date";
import { previewPdfLink } from "@/lib/mcp/confirm-id";
import { noteTitsRule } from "@/lib/tits-rule-hits";
import { MISSING_PATIENT, patientArgOf, patientLookupShape } from "@/lib/mcp/tools/patient-arg";
import { patientSummary } from "@/lib/mcp/tools/read-tools";
import {
  DOCUMENT_TEMPLATES_KEY,
  patientFileNameFor,
  patientFolderForSave,
  patientFolderIdFor,
  pdfFileNameForTitle,
  storagePathFor,
} from "@/lib/mcp/tools/referral-pdf-tools";
import { pickCase, referralWriteGate } from "@/lib/mcp/tools/referral-write-tools";
import {
  displayName,
  isoDateInZone,
  parseDateInput,
  refuseArea,
  usDate,
  type ToolDef,
  type ToolResult,
} from "@/lib/mcp/tools/shared";


export const REPORT_TEMPLATES_KEY = "casemate.report-templates.v1";

const SAVE_TRIES = 3;
const LINK_SECONDS = 15 * 60;
/** Outlook create_draft takes at most 1 MB of attachments; leave room. */
const MAX_INLINE_PDF_BYTES = 750 * 1024;
const CANT_READ = "G.O.A.T. couldn't read NoteGoat just now. Nothing was saved. Please try again.";
const NOTHING_SENT = "NoteGoat did not email, fax or text anything.";

export const OUTLOOK_REPORT_DRAFT_STEPS =
  "Make the attorney email as an Outlook DRAFT ONLY using the Outlook tool create_draft: " +
  "to = [attorney_email_draft.to], cc = attorney_email_draft.cc ? [attorney_email_draft.cc] : undefined, " +
  "subject = attorney_email_draft.subject, body = attorney_email_draft.body_html (bodyType: \"html\"), " +
  "attachments = [{ name: attorney_email_draft.attachment_filename, contentType: \"application/pdf\", base64Content: <the PDF bytes downloaded from report_pdf.download_url, base64-encoded> }]. " +
  "NEVER call send_draft, send_mail, reply, or forward, and never send it any other way: Mike reviews the draft in Outlook and presses Send himself. " +
  "If Mike's R&B (Report and Bills) signature/template lives in Outlook rather than NoteGoat, pass its text in email_template_body so G.O.A.T.+ fills the underline blank (_____) with the patient's full name before creating the Outlook draft.";

/** Tests swap the printer; the server uses headless Chromium. */
let reportPrinter: PdfRenderer = renderReferralPdf;
export function setReportPdfRendererForTests(next: PdfRenderer | null) {
  reportPrinter = next ?? renderReferralPdf;
}

const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const asObj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const sha = (s: string | Uint8Array) => hash("sha256", s, "hex");

// ---- Gates ------------------------------------------------------------------

type Gate = ReturnType<NonNullable<ToolDef["gate"]>>;

/** Report PDF write gates: G.O.A.T.+ Write + Demo-only + encounters view + patients view + myFiles edit. */
export function reportPdfWriteGate(caller: McpCaller): Gate {
  const base = referralWriteGate(caller);
  if (base) return base;
  if (!caller.access.canView("encounters")) {
    return {
      reason: "role",
      message:
        "Your NoteGoat role (" +
        roleLabel(caller.access.roleTier) +
        ") can't view Encounters in NoteGoat, so G.O.A.T.+ can't generate narrative reports. Nothing was saved.",
    };
  }
  if (!caller.access.canView("patients")) {
    return {
      reason: "role",
      message:
        "Your NoteGoat role (" +
        roleLabel(caller.access.roleTier) +
        ") can't view Patient List in NoteGoat, so G.O.A.T.+ can't generate narrative reports. Nothing was saved.",
    };
  }
  if (caller.access.access("myFiles") !== "edit") {
    return {
      reason: "role",
      message:
        "Your NoteGoat role (" +
        roleLabel(caller.access.roleTier) +
        ") can't add files in NoteGoat, so G.O.A.T.+ can't save the report PDF to Patient Files. Nothing was saved.",
    };
  }
  return null;
}

// ---- Encounter, Diagnosis & Date Normalization ------------------------------

function usDateToSortStamp(value: string): number {
  const m = value.trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return 0;
  return Number(`${m[3]}${m[1]}${m[2]}`);
}

function usDateToIso(value: string): string {
  const m = value.trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return "";
  return `${m[3]}-${m[1]}-${m[2]}`;
}

function normalizeCharges(raw: unknown): EncounterChargeEntry[] {
  const out: EncounterChargeEntry[] = [];
  for (const item of asList(raw)) {
    const r = asObj(item);
    const name = str(r.name).trim();
    const procedureCode = str(r.procedureCode).trim();
    const unitPrice = num(r.unitPrice);
    const units = num(r.units) || 1;
    if (!name && !procedureCode) continue;
    out.push({
      id: str(r.id) || `ch-${out.length + 1}`,
      name,
      procedureCode,
      unitPrice,
      units,
    });
  }
  return out;
}

function normalizeEncounterDiagnoses(raw: unknown): EncounterDiagnosisEntry[] {
  const out: EncounterDiagnosisEntry[] = [];
  for (const item of asList(raw)) {
    const r = asObj(item);
    const code = str(r.code).trim().toUpperCase();
    const description = str(r.description).trim();
    if (!code && !description) continue;
    out.push({
      id: str(r.id) || `dx-${out.length + 1}`,
      code,
      description,
      source: str(r.source).trim() || "Encounter",
    });
  }
  return out;
}

function normalizeMacroRuns(raw: unknown): EncounterMacroRunRecord[] {
  const out: EncounterMacroRunRecord[] = [];
  for (const item of asList(raw)) {
    const r = asObj(item);
    const macroName = str(r.macroName).trim();
    if (!macroName) continue;
    const sectionRaw = str(r.section).toLowerCase();
    const section =
      sectionRaw === "subjective" ||
      sectionRaw === "objective" ||
      sectionRaw === "assessment" ||
      sectionRaw === "plan"
        ? sectionRaw
        : "plan";
    const answersRaw = asObj(r.answers);
    const answers: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(answersRaw)) {
      if (Array.isArray(v)) answers[k] = v.map((x) => str(x)).filter(Boolean);
      else if (typeof v === "string" && v.trim()) answers[k] = [v.trim()];
    }
    out.push({
      id: str(r.id) || `mr-${out.length + 1}`,
      section,
      macroId: str(r.macroId),
      macroName,
      body: str(r.body),
      answers,
      generatedText: str(r.generatedText),
      createdAt: str(r.createdAt),
      updatedAt: str(r.updatedAt),
    });
  }
  return out;
}

function mergeEncounters(
  liteRows: EncounterRowLite[],
  textRows: EncounterNoteTextRow[],
  patientId: string,
): EncounterNoteRecord[] {
  const liteById = new Map<string, EncounterRowLite>();
  for (const row of liteRows) {
    if (row.patient_id === patientId) liteById.set(row.id, row);
  }
  const seen = new Set<string>();
  const merged: EncounterNoteRecord[] = [];

  for (const t of textRows) {
    if (t.patient_id !== patientId) continue;
    seen.add(t.id);
    const lite = liteById.get(t.id);
    const soapRaw = asObj(t.soap);
    merged.push({
      id: t.id,
      patientId: t.patient_id,
      patientName: t.patient_name,
      provider: t.provider || lite?.provider || "",
      appointmentType: t.appointment_type || lite?.appointment_type || "",
      encounterDate: toUsDate(t.encounter_date || lite?.encounter_date || ""),
      startTime: lite?.start_time ?? "",
      soap: {
        subjective: str(soapRaw.subjective),
        objective: str(soapRaw.objective),
        assessment: str(soapRaw.assessment),
        plan: str(soapRaw.plan),
      },
      macroRuns: normalizeMacroRuns(t.macro_runs),
      diagnoses: normalizeEncounterDiagnoses(lite?.diagnoses),
      charges: normalizeCharges(lite?.charges),
      signed: t.signed === true || lite?.signed === true,
      signedAt: t.signed_at ?? lite?.signed_at ?? "",
      createdAt: t.signed_at ?? "",
      updatedAt: t.signed_at ?? "",
    });
  }

  for (const lite of liteById.values()) {
    if (seen.has(lite.id)) continue;
    merged.push({
      id: lite.id,
      patientId: lite.patient_id,
      patientName: lite.patient_name,
      provider: lite.provider,
      appointmentType: lite.appointment_type,
      encounterDate: toUsDate(lite.encounter_date),
      startTime: lite.start_time,
      soap: { subjective: "", objective: "", assessment: "", plan: "" },
      macroRuns: [],
      diagnoses: normalizeEncounterDiagnoses(lite.diagnoses),
      charges: normalizeCharges(lite.charges),
      signed: lite.signed === true,
      signedAt: lite.signed_at ?? "",
      createdAt: lite.signed_at ?? "",
      updatedAt: lite.signed_at ?? "",
    });
  }

  merged.sort((a, b) => usDateToSortStamp(a.encounterDate) - usDateToSortStamp(b.encounterDate));
  return merged;
}

function normalizePatientDiagnosesForCase(
  kvValue: unknown,
  patientId: string,
  encounters: EncounterNoteRecord[],
): Array<{ code: string; description: string }> {
  const map = asObj(kvValue);
  const rawList = asList(map[patientId]);
  const out: Array<{ code: string; description: string }> = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    const r = asObj(item);
    const code = str(r.code).trim().toUpperCase();
    const description = str(r.description).trim();
    if (!code || !description) continue;
    const key = `${code}|${description.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ code, description });
  }
  if (!out.length) {
    for (const enc of encounters) {
      for (const dx of enc.diagnoses) {
        const key = `${dx.code.toUpperCase()}|${dx.description.toLowerCase()}`;
        if (!dx.code || !dx.description || seen.has(key)) continue;
        seen.add(key);
        out.push({ code: dx.code.toUpperCase(), description: dx.description });
      }
    }
  }
  return out;
}

// ---- Template & Prompt Helpers ----------------------------------------------

function activeTemplatesFromKv(kvValue: unknown): NarrativeReportTemplate[] {
  const lib = mergeNarrativeInputDefaults(normalizeLibrary(kvValue));
  const active = lib.templates.filter((t) => t.active);
  return active.length ? active : lib.templates;
}

function selectTemplate(
  templates: NarrativeReportTemplate[],
  selector?: { template_id?: string; template_name?: string; report_type?: string },
): { template: NarrativeReportTemplate | null; candidates?: NarrativeReportTemplate[] } {
  if (!templates.length) return { template: null };
  const byId = selector?.template_id?.trim();
  if (byId) {
    const hit = templates.find((t) => t.id === byId);
    return { template: hit ?? null };
  }
  const query = (selector?.template_name ?? selector?.report_type ?? "").trim().toLowerCase();
  if (!query) {
    // Prefer a Personal Injury Discharge template if one exists, else the first active template.
    const pi = templates.find((t) => /personal injury discharge/i.test(t.name));
    return { template: pi ?? templates[0] };
  }
  const exact = templates.find((t) => t.name.toLowerCase() === query);
  if (exact) return { template: exact };
  const partial = templates.filter((t) => t.name.toLowerCase().includes(query));
  if (partial.length === 1) return { template: partial[0] };
  if (partial.length > 1) return { template: null, candidates: partial };
  return { template: null };
}

/** Merge shorthand fields and prompt_answers (accepts either prompt token or prompt label). */
function resolvePromptValues(
  template: NarrativeReportTemplate,
  input: {
    prompt_answers?: Record<string, string>;
    recommend_decompression?: boolean;
    future_care_amount?: string;
    how_many_treatments?: string;
    spine_region?: string;
  },
): Record<string, string> {
  const values: Record<string, string> = {};
  const byTokenLower = new Map<string, string>();
  const byLabelLower = new Map<string, string>();
  for (const p of template.prompts) {
    byTokenLower.set(p.token.toLowerCase(), p.token);
    byLabelLower.set(p.label.trim().toLowerCase(), p.token);
  }
  for (const [k, v] of Object.entries(input.prompt_answers ?? {})) {
    const keyLower = k.trim().toLowerCase();
    const token = byTokenLower.get(keyLower) ?? byLabelLower.get(keyLower) ?? k.trim().toUpperCase();
    values[token] = correctNarrativeAmountTypos(v.trim());
  }
  if (typeof input.recommend_decompression === "boolean") {
    values[RECOMMEND_DECOMPRESSION_TOKEN] = input.recommend_decompression ? "Yes" : "No";
  }
  if (typeof input.future_care_amount === "string" && input.future_care_amount.trim()) {
    values[FUTURE_CARE_AMOUNT_TOKEN] = correctNarrativeAmountTypos(input.future_care_amount.trim());
  }
  if (typeof input.how_many_treatments === "string" && input.how_many_treatments.trim()) {
    values[HOW_MANY_TREATMENTS_TOKEN] = input.how_many_treatments.trim();
  }
  if (typeof input.spine_region === "string" && input.spine_region.trim()) {
    values[SPINE_REGION_TOKEN] = input.spine_region.trim();
  }
  // Future Care Amount auto-link: when Recommend Decompression is Yes and the
  // caller did not give an amount, fill it from Region + Treatments using the
  // office's saved amount choices. An explicit caller amount always wins.
  const amountPrompt = template.prompts.find((p) => p.token === FUTURE_CARE_AMOUNT_TOKEN);
  const explicitAmount = Boolean((values[FUTURE_CARE_AMOUNT_TOKEN] ?? "").trim());
  const decompressionYes =
    (values[RECOMMEND_DECOMPRESSION_TOKEN] ?? "").trim().toLowerCase() === "yes";
  if (
    amountPrompt &&
    !explicitAmount &&
    decompressionYes &&
    futureCareAutoFillApplies(template.prompts, values)
  ) {
    const auto = resolveAutoFutureCareAmountForPrompts(template.prompts, values);
    if (auto) values[FUTURE_CARE_AMOUNT_TOKEN] = auto;
  }
  return values;
}

/** Metadata telling G.O.A.T.+ that Future Care Amount is auto-filled from Region + Treatments. */
function futureCareAutoAmountInfo(template: NarrativeReportTemplate) {
  const amount = template.prompts.find((p) => p.token === FUTURE_CARE_AMOUNT_TOKEN);
  const region = template.prompts.find((p) => p.token === SPINE_REGION_TOKEN);
  const treatments = template.prompts.find((p) => p.token === HOW_MANY_TREATMENTS_TOKEN);
  if (!amount || !region || !treatments) return null;
  const mapping: Array<Record<string, string | number | null>> = [];
  for (const regionCount of [1, 2] as const) {
    for (let tier = 0; tier < 3; tier++) {
      const regionAnswer = regionCount === 1 ? "cervical" : "cervical and lumbar";
      const treatmentAnswer = treatments.options[tier] ?? ["six to eight", "ten to twelve", "fifteen to twenty"][tier];
      mapping.push({
        regions: regionCount,
        tier,
        treatments: treatmentAnswer,
        future_care_amount: resolveAutoFutureCareAmount({
          region: regionAnswer,
          treatments: treatmentAnswer,
          amountChoices: amount.options,
          treatmentChoices: treatments.options,
        }),
      });
    }
  }
  return {
    auto_filled_from: [SPINE_REGION_TOKEN, HOW_MANY_TREATMENTS_TOKEN],
    auto_fill_when: "Recommend Decompression = Yes and no Future Care Amount was given",
    explicit_value_wins: true,
    ask_user: false,
    note:
      "Do not ask Mike for Future Care Amount when Region is one or two spine regions and Treatments matches a saved tier; it is filled automatically from the office's saved amounts. Ask only if he wants a custom amount or the Region/Treatments are custom.",
    auto_amount_mapping: mapping,
  };
}

function serializePrompt(
  prompt: NarrativeReportPrompt,
  allPrompts: NarrativeReportPrompt[],
  values: Record<string, string>,
) {
  const parent = prompt.showWhen?.promptId
    ? allPrompts.find((p) => p.id === prompt.showWhen?.promptId)
    : undefined;
  return {
    id: prompt.id,
    label: prompt.label,
    token: prompt.token,
    input: promptInputKind(prompt),
    options: prompt.options.map((opt) => correctNarrativeAmountTypos(opt)),
    required: prompt.required,
    visible: narrativePromptVisible(prompt, allPrompts, values),
    is_decompression_question: prompt.token === RECOMMEND_DECOMPRESSION_TOKEN,
    ...(parent && prompt.showWhen
      ? {
          show_when: {
            parent_token: parent.token,
            parent_label: parent.label,
            answers: prompt.showWhen.answers,
          },
        }
      : {}),
  };
}

// ---- Attorney Email & R&B Template Resolution -------------------------------

function pickAttorneyReportEmailTemplate(
  templates: EmailTemplate[],
  requestedName?: string,
): EmailTemplate | null {
  const live = liveEmailTemplates(templates, "attorney");
  if (!live.length) return null;
  const q = requestedName?.trim().toLowerCase();
  if (q) {
    return (
      live.find((t) => t.name.toLowerCase() === q) ??
      live.find((t) => t.name.toLowerCase().includes(q)) ??
      null
    );
  }
  return (
    live.find((t) => /r\s*&\s*b|report\s*(?:&|and)\s*bill/i.test(t.name)) ??
    live.find((t) => /bill\s*\/\s*records\s*sent/i.test(t.name)) ??
    live.find((t) => /report|bill|records/i.test(t.name)) ??
    live[0]
  );
}

function plainTextToHtml(text: string): string {
  if (!text.trim()) return "";
  if (/<[a-z][\s\S]*>/i.test(text)) return text;
  return text
    .split(/\r?\n\r?\n/)
    .map((para) => "<p>" + escapeHtml(para).replace(/\r?\n/g, "<br />") + "</p>")
    .join("");
}

function buildAttorneyEmailDraftPayload(params: {
  person: PatientRowLite;
  patientFullName: string;
  patientFirstName: string;
  patientLastName: string;
  patientDob: string;
  dateOfLoss: string;
  attorneyName: string;
  attorneyEmail: string;
  officeName: string;
  doctorName: string;
  officePhone: string;
  todayUs: string;
  attachmentFilename: string;
  reportTitle: string;
  savedTemplates: EmailTemplate[];
  emailTemplateName?: string;
  emailTemplateSubject?: string;
  emailTemplateBody?: string;
}) {
  const notes: string[] = [];
  if (!params.attorneyName) {
    notes.push("This case has no attorney on file. Ask Mike who should receive the report before creating the Outlook draft.");
  } else if (!params.attorneyEmail) {
    notes.push(
      `The attorney (${params.attorneyName}) has no email address in Contacts. Ask Mike for the email address (or to add it in Contacts) before creating the Outlook draft.`,
    );
  }

  const tokenValues: Record<string, string> = {
    FULL_NAME: params.patientFullName,
    PATIENT_NAME: params.patientFullName,
    PATIENT_FULL_NAME: params.patientFullName,
    FIRST_NAME: params.patientFirstName,
    LAST_NAME: params.patientLastName,
    DOB: params.patientDob,
    INJURY_DATE: params.dateOfLoss,
    DATE_OF_INJURY: params.dateOfLoss,
    ATTORNEY: params.attorneyName,
    OFFICE_NAME: params.officeName,
    DOCTOR_NAME: params.doctorName,
    OFFICE_PHONE: params.officePhone,
    TODAY: params.todayUs,
  };

  let subject = "";
  let body = "";
  let templateUsed = "";

  if (params.emailTemplateBody?.trim()) {
    const rawSubject =
      params.emailTemplateSubject?.trim() ||
      `Report & Bill: ${params.patientFullName}${params.dateOfLoss ? ` (DOI ${params.dateOfLoss})` : ""}`;
    const filled = fillEmailTemplate(
      { subject: rawSubject, body: params.emailTemplateBody },
      tokenValues,
    );
    subject = fillPatientNameBlanks(filled.subject, params.patientFullName);
    body = fillPatientNameBlanks(filled.body, params.patientFullName);
    templateUsed = "Custom / Outlook R&B Template";
  } else {
    const matched = pickAttorneyReportEmailTemplate(params.savedTemplates, params.emailTemplateName);
    if (matched) {
      const filled = fillEmailTemplate(
        {
          subject: params.emailTemplateSubject?.trim() || matched.subject,
          body: matched.body,
        },
        tokenValues,
      );
      subject = fillPatientNameBlanks(filled.subject, params.patientFullName);
      body = fillPatientNameBlanks(filled.body, params.patientFullName);
      templateUsed = matched.name;
    } else {
      subject =
        params.emailTemplateSubject?.trim() ||
        `${params.reportTitle}: ${params.patientFullName}${params.dateOfLoss ? ` (DOI ${params.dateOfLoss})` : ""}`;
      body = `Hello,\n\nPlease find the report for our mutual client ${params.patientFullName}${params.patientDob ? ` (DOB ${params.patientDob}` : ""}${params.dateOfLoss ? `, DOI ${params.dateOfLoss})` : params.patientDob ? ")" : ""} attached. Please let us know you received it, and reach out with any questions.\n\nThank you,\n${params.officeName}`;
      templateUsed = "Default Report Email";
    }
    if (!params.emailTemplateBody) {
      notes.push(
        "If Mike wants to use his Outlook R&B (Report and Bills) signature/template with underline blanks (_____), pass its text in email_template_body so G.O.A.T.+ fills the patient's name cleanly before creating the Outlook draft.",
      );
    }
  }

  return {
    to: params.attorneyEmail,
    to_name: params.attorneyName,
    cc: "",
    subject,
    body,
    body_html: plainTextToHtml(body),
    attachment_filename: params.attachmentFilename,
    template_used: templateUsed,
    notes,
    draft_only: OUTLOOK_REPORT_DRAFT_STEPS,
  };
}

// ---- Shared Case & Report Context Loader ------------------------------------

interface LoadedCaseForReport {
  person: PatientRowLite;
  row: Record<string, unknown>;
  templates: NarrativeReportTemplate[];
  template: NarrativeReportTemplate;
  office: ReturnType<typeof normalizeOfficeSettings>;
  documentHeader: ReturnType<typeof normalizeDocumentTemplateLibrary>["header"];
  emailTemplates: EmailTemplate[];
  encounters: EncounterNoteRecord[];
  diagnoses: Array<{ code: string; description: string }>;
  attorneyName: string;
  attorneyEmail: string;
  attorneyPhone: string;
  firstName: string;
  lastName: string;
  fullName: string;
  caseNumber: string;
  patientDob: string;
  dateOfLoss: string;
  todayUs: string;
  folderId: string;
  existingFiles: Array<{ id: string; name: string }>;
  buildPrintable: (opts: {
    promptValues: Record<string, string>;
    attachBilling: boolean;
    attachAllEncounters: boolean;
    attachEncounterIds: string[];
    excludeDiagnosisCodes: string[];
    periodStartIso: string;
    periodEndIso: string;
  }) => ReturnType<typeof buildNarrativePrintableDocument>;
}

type LoadCaseResult = { ok: true; loaded: LoadedCaseForReport } | { ok: false; result: ToolResult };

async function loadCaseForReport(
  caller: McpCaller,
  args: Parameters<typeof patientArgOf>[0] & {
    template_id?: string;
    template_name?: string;
    report_type?: string;
  },
  now: Date,
): Promise<LoadCaseResult> {
  const who = patientArgOf(args);
  if (!who) {
    return {
      ok: false,
      result: { ok: false, reason: "input", refusal: MISSING_PATIENT + " Nothing was saved." },
    };
  }

  const [patients, kv] = await Promise.all([
    loadPatientsForLookup(caller, who, { isExplicitId: Boolean(args.patient_id) }),
    loadKv(caller, [
      KEYS.contacts,
      KEYS.files,
      KEYS.caseNotes,
      KEYS.legacyCaseNotes,
      KEYS.overrides,
      OFFICE_SETTINGS_KEY,
      DOCUMENT_TEMPLATES_KEY,
      REPORT_TEMPLATES_KEY,
      EMAIL_TEMPLATES_STORAGE_KEY,
      PATIENT_DIAGNOSES_STORAGE_KEY,
    ]),
  ]);
  if (!patients || !kv) {
    return { ok: false, result: { ok: false, reason: "error", refusal: CANT_READ } };
  }

  const picked = pickCase(caller, patients, who);
  if (!("patient" in picked)) {
    return {
      ok: false,
      result: picked.ok ? { ok: true, data: { ...picked.data, nothing_saved: true } } : picked,
    };
  }
  const person = picked.patient;

  const [encLiteRes, encTextRes, apptRes] = await Promise.all([
    caller.reader.encounters(caller.workspaceId, { patientIds: [person.id] }),
    caller.reader.encounterNotesForPatient(caller.workspaceId, person.id),
    caller.reader.appointments(caller.workspaceId, { patientIds: [person.id] }),
  ]);
  if (!encLiteRes.ok || !encTextRes.ok || !apptRes.ok) {
    return { ok: false, result: { ok: false, reason: "error", refusal: CANT_READ } };
  }

  const templates = activeTemplatesFromKv(kv.get(REPORT_TEMPLATES_KEY));
  const selected = selectTemplate(templates, args);
  if (!selected.template) {
    if (selected.candidates?.length) {
      return {
        ok: false,
        result: {
          ok: true,
          data: {
            needs_choice: true,
            question: "More than one narrative report template matched. Ask Mike which one to use.",
            templates: selected.candidates.map((t) => ({ id: t.id, name: t.name })),
            nothing_saved: true,
          },
        },
      };
    }
    return {
      ok: false,
      result: {
        ok: false,
        reason: "other",
        refusal:
          "No matching active narrative report template was found in Settings → Narrative Reports. Nothing was saved.",
      },
    };
  }

  const template = selected.template;
  const contacts = normalizeContactDirectory(kv.get(KEYS.contacts));
  const office = normalizeOfficeSettings(kv.get(OFFICE_SETTINGS_KEY));
  const docLibrary = normalizeDocumentTemplateLibrary(kv.get(DOCUMENT_TEMPLATES_KEY));
  const emailTemplates = resolveEmailTemplates(kv.get(EMAIL_TEMPLATES_STORAGE_KEY));

  const todayIso = isoDateInZone(now, caller.timezone);
  const todayUs = usDate(todayIso);
  const row = person as unknown as Record<string, unknown>;
  const values = caseDocValuesFromRow(row as CaseRowForDocs, contacts, todayUs, office);

  const allEncounters = mergeEncounters(encLiteRes.data, encTextRes.data, person.id);
  const allDiagnoses = normalizePatientDiagnosesForCase(
    kv.get(PATIENT_DIAGNOSES_STORAGE_KEY),
    person.id,
    allEncounters,
  );

  const datedNotes = normalizeCaseNotes(kv.get(KEYS.caseNotes))
    .filter((n) => n.patientId === person.id)
    .map((n) => (n.date ? `${toUsDate(n.date) || n.date}: ${n.text}` : n.text));
  const matrixForNotes = asObj(person.matrix);
  const legacyMap = kv.get(KEYS.legacyCaseNotes);
  const legacyStored = legacyMap && typeof legacyMap === "object" && !Array.isArray(legacyMap) && Object.prototype.hasOwnProperty.call(legacyMap, person.id)
    ? String((legacyMap as Record<string, unknown>)[person.id] ?? "")
    : null;
  const earlier = stripDatedNoteCopies(
    legacyStored !== null ? legacyStored : String(matrixForNotes.notes ?? ""),
    caseNoteEntriesForCleanup(kv.get(KEYS.caseNotes)),
    person.id,
  ).trim();
  const caseNotes = [...datedNotes, ...(earlier ? [earlier] : [])].join("\n");

  const overridesMap = asObj(kv.get(KEYS.overrides));
  const patientOverride = asObj(overridesMap[person.id]);

  const attorneyContact = attorneyContactForCase(person.attorney ?? "", findAttorneyContact(contacts, person.attorney ?? ""), person.matrix);
  const attorneyEmail = attorneyContact ? mainEmailOf(attorneyContact) : "";
  const attorneyPhone = attorneyContact?.phone ?? "";
  const attorneyName = (person.attorney ?? "").trim();

  const filesObj = asObj(kv.get(KEYS.files));
  const folderId = patientFolderIdFor(asList(filesObj.folders), person.id);
  const existingFiles = asList(filesObj.files)
    .map(asObj)
    .filter((f) => str(f.folderId) === folderId && f.deleted !== true)
    .map((f) => ({ id: str(f.id), name: str(f.name) }));

  const matrix = person.matrix ?? {};
  const patientSex = (person.sex ?? "").trim();
  const maritalStatus = normalizeMaritalStatus(matrix.maritalStatus ?? "");
  const fullName = `${values.firstName} ${values.lastName}`.trim() || displayName(person.full_name);

  const billedFromEncounters = allEncounters.reduce(
    (sum, enc) => sum + enc.charges.reduce((s, c) => s + c.unitPrice * c.units, 0),
    0,
  );
  const billedAmount =
    billedFromEncounters > 0
      ? billedFromEncounters.toFixed(2)
      : (matrix.billed ?? "0.00").trim() || "0.00";

  // Same Discharge date the patient page shows: the saved date, else the
  // latest attended Discharge visit on the schedule.
  const effectiveDischarge = resolveDischargeDate(
    matrix.discharge ?? "",
    apptRes.data.map((x) => ({ appointmentType: x.appointment_type, date: x.date, status: x.status })),
    todayIso,
  ).date;

  const buildPrintable: LoadedCaseForReport["buildPrintable"] = (opts) => {
    const filteredEncounters =
      opts.periodStartIso || opts.periodEndIso
        ? allEncounters.filter((enc) => {
            const iso = usDateToIso(enc.encounterDate);
            if (!iso) return true;
            if (opts.periodStartIso && iso < opts.periodStartIso) return false;
            if (opts.periodEndIso && iso > opts.periodEndIso) return false;
            return true;
          })
        : allEncounters;

    let reportDischargeDate = effectiveDischarge;
    if (opts.periodStartIso || opts.periodEndIso) {
      const inPeriod = (iso: string) =>
        Boolean(iso) && (!opts.periodStartIso || iso >= opts.periodStartIso) && (!opts.periodEndIso || iso <= opts.periodEndIso);
      const periodDischarge = filteredEncounters
        .filter((e) => classifyVisitKind(e.appointmentType ?? "") === "discharge")
        .map((e) => usDateToIso(e.encounterDate))
        .filter(Boolean)
        .sort()
        .at(-1);
      reportDischargeDate = periodDischarge
        ? usDate(periodDischarge)
        : inPeriod(usDateToIso(effectiveDischarge))
          ? effectiveDischarge
          : "";
    }

    const excludeSet = new Set(opts.excludeDiagnosisCodes.map((c) => c.trim().toUpperCase()).filter(Boolean));
    const filteredDiagnoses = excludeSet.size
      ? allDiagnoses.filter((d) => !excludeSet.has(d.code.toUpperCase()))
      : allDiagnoses;

    const attachSet = new Set(opts.attachEncounterIds);
    const attachedEncounters = opts.attachAllEncounters
      ? filteredEncounters
      : attachSet.size
        ? filteredEncounters.filter((e) => attachSet.has(e.id))
        : [];

    const billingCharges: BillingStatementForNarrativeConfig["charges"] = filteredEncounters.flatMap(
      (enc) =>
        enc.charges.map((ch) => ({
          encounterDate: enc.encounterDate,
          procedureCode: ch.procedureCode,
          description: ch.name,
          units: ch.units,
          lineTotal: ch.unitPrice * ch.units,
        })),
    );

    const prefix = getFormalTitle(patientSex, maritalStatus);
    return buildNarrativePrintableDocument({
      template,
      documentHeader: docLibrary.header,
      logoDataUrl: office.logoDataUrl,
      promptValues: opts.promptValues,
      attachEncounters: attachedEncounters.map((entry) => ({
        encounterDate: entry.encounterDate,
        provider: entry.provider,
        appointmentType: entry.appointmentType,
        signed: entry.signed,
        soap: entry.soap,
      })),
      attachBilling: opts.attachBilling,
      billingCharges,
      reportInput: {
        office: {
          officeName: office.officeName,
          address: office.address,
          phone: office.phone,
          fax: office.fax,
          email: office.email,
          doctorName: office.doctorName,
        },
        patient: {
          firstName: values.firstName,
          lastName: values.lastName,
          fullName,
          dob: toUsDate(person.dob ?? ""),
          sex: patientSex,
          maritalStatus,
          dateOfLoss: toUsDate(person.date_of_loss ?? ""),
          additionalDatesOfInjury: values.common.ADDITIONAL_DATES_OF_INJURY ?? "",
          allDatesOfInjury: values.common.ALL_DATES_OF_INJURY ?? "",
          initialExam: toUsDate(matrix.initialExam ?? ""),
          phone: person.phone ?? "",
          email: person.email ?? "",
          caseNumber: values.caseNumber,
          attorney: attorneyName,
          attorneyPhone,
          attorneyFax: attorneyContact?.fax ?? "",
          attorneyEmail,
          attorneyAddress: attorneyContact?.address ?? "",
          caseStatus: person.case_status ?? "",
          lienStatus: matrix.lien ?? "",
          priorCare: matrix.priorCare ?? "",
          patientNotes: caseNotes,
          xrayFindings: values.common.XRAY_FINDINGS ?? "",
          mriCtFindings: values.common.MRI_CT_FINDINGS ?? "",
          specialistRecommendations: values.common.SPECIALIST_RECOMMENDATIONS ?? "",
          mrMrsMsLastName: values.lastName ? `${prefix} ${values.lastName}` : prefix,
          mrMrsMsFullName: fullName ? `${prefix} ${fullName}` : prefix,
          heShe:
            patientSex.toLowerCase() === "male"
              ? "He"
              : patientSex.toLowerCase() === "female"
                ? "She"
                : "They",
          hisHer:
            patientSex.toLowerCase() === "male"
              ? "His"
              : patientSex.toLowerCase() === "female"
                ? "Her"
                : "Their",
        },
        additional: {
          dischargeDate: reportDischargeDate,
          rbSentDate: toUsDate(matrix.rbSent ?? ""),
          redReqSignedDate: toUsDate(matrix.redReqSigned ?? ""),
          paidDate: toUsDate(matrix.paid ?? ""),
          billedAmount,
          paidAmount: matrix.paidAmount ?? "",
          reviewStatus: matrix.reviewStatus ?? "",
        },
        encounters: filteredEncounters,
        diagnoses: filteredDiagnoses,
        xrayReferrals: values.xrayReferrals.map((entry) => ({
          patientRefused: entry.patientRefused,
          modalityLabel: entry.modalityLabel,
          sentDate: entry.sentDate,
          center: entry.center,
          regions: entry.regions,
          lateralityByRegion: entry.lateralityByRegion,
          flexExtRegions: entry.flexExtRegions,
          doneDate: entry.doneDate,
          reportReceivedDate: entry.reportReceivedDate,
          reportReviewedDate: entry.reportReviewedDate,
          findings: entry.findings,
        })),
        mriReferrals: values.mriReferrals.map((entry) => ({
          modalityLabel: entry.modalityLabel,
          sentDate: entry.sentDate,
          center: entry.center,
          regions: entry.regions,
          lateralityByRegion: entry.lateralityByRegion,
          flexExtRegions: entry.flexExtRegions,
          doneDate: entry.doneDate,
          reportReceivedDate: entry.reportReceivedDate,
          reportReviewedDate: entry.reportReviewedDate,
          findings: entry.findings,
        })),
        specialistReferrals: values.specialistReferrals.map((entry) => ({
          specialist: entry.specialist,
          sentDate: entry.sentDate,
          scheduledDate: entry.scheduledDate,
          completedDate: entry.completedDate,
          reportReceivedDate: entry.reportReceivedDate,
          reportReviewedDate: entry.reportReviewedDate,
          recommendations: entry.recommendations,
          findings: entry.findings,
        })),
        followUpOverrides: {
          xrayPatientRefused: asObj(patientOverride.xray).patientRefused === true,
          mriPatientRefused: asObj(patientOverride.mriCt).patientRefused === true,
          specialistPatientRefused: asObj(patientOverride.specialist).patientRefused === true,
          xrayCompletedPriorCare: asObj(patientOverride.xray).completedPriorCare === true,
          xrayNotNeeded: asObj(patientOverride.xray).notNeeded === true,
          mriCompletedPriorCare: asObj(patientOverride.mriCt).completedPriorCare === true,
          mriNotNeeded: asObj(patientOverride.mriCt).notNeeded === true,
        },
        legacyMriFindings: typeof matrix.mriCtFindings === "string" ? matrix.mriCtFindings : "",
        contacts,
        ...(opts.periodStartIso || opts.periodEndIso
          ? {
              period: {
                startDate: opts.periodStartIso ? usDate(opts.periodStartIso) : "",
                endDate: opts.periodEndIso ? usDate(opts.periodEndIso) : "",
              },
            }
          : {}),
      },
    });
  };

  return {
    ok: true,
    loaded: {
      person,
      row,
      templates,
      template,
      office,
      documentHeader: docLibrary.header,
      emailTemplates,
      encounters: allEncounters,
      diagnoses: allDiagnoses,
      attorneyName,
      attorneyEmail,
      attorneyPhone,
      firstName: values.firstName,
      lastName: values.lastName,
      fullName,
      caseNumber: values.caseNumber,
      patientDob: toUsDate(person.dob ?? ""),
      dateOfLoss: toUsDate(person.date_of_loss ?? ""),
      todayUs,
      folderId,
      existingFiles,
      buildPrintable,
    },
  };
}

function resolveReportFileName(
  title: string,
  person: PatientRowLite,
  override?: string,
): string {
  const patientForName: Pick<PatientRecord, "dateOfLoss" | "fullName" | "matrix"> = {
    dateOfLoss: person.date_of_loss ?? "",
    fullName: person.full_name,
    matrix: person.matrix ?? {},
  };
  const custom = override?.trim();
  if (!custom) {
    return patientFileNameFor(title, patientForName);
  }
  const stripped = custom.replace(/\.pdf$/i, "");
  return withCaseNumberPrefix(
    pdfFileNameForTitle(stripped),
    caseNumberOf(patientForName),
    patientForName.fullName,
  );
}

// ---- Tool 1: goat_report_pdf_options (read-only) ----------------------------

const optionsInput = z.object({
  ...patientLookupShape,
  report_type: z
    .string()
    .max(120)
    .optional()
    .describe("Optional report template name or type (e.g. 'Personal Injury Discharge', 'Narrative Report'). Defaults to Personal Injury Discharge or the first active template."),
  template_id: z.string().max(120).optional().describe("Optional exact narrative report template id."),
  template_name: z.string().max(120).optional().describe("Optional narrative report template name."),
  prompt_answers: z
    .record(z.string().max(80), z.string().max(500))
    .optional()
    .describe("Optional current answers (keyed by prompt token or label) to preview which conditional follow-up questions become visible."),
});

async function runReportPdfOptions(
  caller: McpCaller,
  a: z.infer<typeof optionsInput>,
  now: Date,
): Promise<ToolResult> {
  if (!caller.access.canView("patients")) return refuseArea(caller, "patients");
  const res = await loadCaseForReport(caller, a, now);
  if (!res.ok) return res.result;
  const loaded = res.loaded;

  const currentValues = resolvePromptValues(loaded.template, { prompt_answers: a.prompt_answers });
  const futureCareAuto = futureCareAutoAmountInfo(loaded.template);
  const serializedPrompts = loaded.template.prompts.map((p) => ({
    ...serializePrompt(p, loaded.template.prompts, currentValues),
    ...(futureCareAuto && p.token === FUTURE_CARE_AMOUNT_TOKEN ? { future_care_auto_amount: futureCareAuto } : {}),
  }));
  const chargeCount = loaded.encounters.reduce((sum, e) => sum + e.charges.length, 0);
  const defaultTitle =
    (loaded.caseNumber ? loaded.caseNumber + " - " : "") +
    loaded.lastName +
    ", " +
    loaded.firstName +
    " - " +
    loaded.template.name;
  const defaultFilename = resolveReportFileName(defaultTitle.trim(), loaded.person);

  const emailPreview = buildAttorneyEmailDraftPayload({
    person: loaded.person,
    patientFullName: loaded.fullName,
    patientFirstName: loaded.firstName,
    patientLastName: loaded.lastName,
    patientDob: loaded.patientDob,
    dateOfLoss: loaded.dateOfLoss,
    attorneyName: loaded.attorneyName,
    attorneyEmail: loaded.attorneyEmail,
    officeName: loaded.office.officeName,
    doctorName: loaded.office.doctorName,
    officePhone: loaded.office.phone,
    todayUs: loaded.todayUs,
    attachmentFilename: defaultFilename,
    reportTitle: loaded.template.name,
    savedTemplates: loaded.emailTemplates,
  });

  const hasDecompPrompt = serializedPrompts.some((p) => p.is_decompression_question);

  return {
    ok: true,
    about: { id: loaded.person.id, name: loaded.person.full_name },
    data: {
      patient: patientSummary(caller, loaded.person),
      case_number: loaded.caseNumber,
      available_templates: loaded.templates.map((t) => ({
        id: t.id,
        name: t.name,
        prompt_count: t.prompts.length,
      })),
      selected_template: {
        id: loaded.template.id,
        name: loaded.template.name,
      },
      prompts: serializedPrompts,
      has_decompression_prompt: hasDecompPrompt,
      options: {
        attach_billing_available: chargeCount > 0,
        charge_count: chargeCount,
        encounters: loaded.encounters.map((e) => ({
          id: e.id,
          date: e.encounterDate,
          type: e.appointmentType,
          provider: e.provider,
          signed: e.signed,
        })),
        diagnoses: loaded.diagnoses,
      },
      attorney_email: {
        attorney_name: loaded.attorneyName,
        to: loaded.attorneyEmail,
        has_email: Boolean(loaded.attorneyEmail),
        template_name: emailPreview.template_used,
        subject_preview: emailPreview.subject,
        body_preview: emailPreview.body,
        notes: emailPreview.notes,
      },
      next_step:
        (hasDecompPrompt
          ? (futureCareAuto
              ? "Ask Mike whether to recommend Spinal Decompression (and if Yes, which spine region and how many treatments; Future Care Amount is filled automatically from those two answers unless Mike wants a custom amount)"
              : "Ask Mike whether to recommend Spinal Decompression (and if Yes, which follow-up options such as Future Care Amount, treatments, and spine region to include)")
          : "Ask Mike for any Narrative Input prompt answers on this template") +
        ", whether to attach the Billing Statement or any encounter notes, and then call goat_generate_report_pdf to preview the PDF and Outlook draft.",
      nothing_sent: NOTHING_SENT,
    },
  };
}

export const reportPdfOptionsTool: ToolDef<typeof optionsInput> = {
  name: "goat_report_pdf_options",
  title: "Report PDF Options",
  description:
    "READ-ONLY. Returns the office's active narrative report templates, every pop-up question (including 'Recommend Decompression?' and its conditional follow-ups like Future Care Amount, How Many Treatments, Which Region of the Spine, plus any custom office prompts), available encounters and billing statement charges, and the resolved attorney email + R&B template preview. Call this FIRST before generating a report so you can ask Mike the exact pop-up questions.",
  kind: "read",
  area: "encounters",
  input: optionsInput,
  run: runReportPdfOptions,
};

// ---- Tool 2: goat_generate_report_pdf (Step 1: preview, saves nothing) ------

const generateInput = z.object({
  ...patientLookupShape,
  report_type: z
    .string()
    .max(120)
    .optional()
    .describe("Optional report template name or type (e.g. 'Personal Injury Discharge')."),
  template_id: z.string().max(120).optional().describe("Optional exact narrative report template id."),
  template_name: z.string().max(120).optional().describe("Optional narrative report template name."),
  prompt_answers: z
    .record(z.string().max(80), z.string().max(1000))
    .optional()
    .describe("Answers to the template's Narrative Inputs pop-up questions (keyed by prompt token or label)."),
  recommend_decompression: z
    .boolean()
    .optional()
    .describe("Shorthand for the 'Recommend Decompression?' pop-up question (true = 'Yes', false = 'No')."),
  future_care_amount: z
    .string()
    .max(120)
    .optional()
    .describe("Shorthand for the 'Future Care Amount' follow-up when Recommend Decompression is Yes."),
  how_many_treatments: z
    .string()
    .max(120)
    .optional()
    .describe("Shorthand for the 'How Many Treatments' prompt."),
  spine_region: z
    .string()
    .max(160)
    .optional()
    .describe("Shorthand for the 'Which Region of the Spine' prompt."),
  attach_billing: z
    .boolean()
    .optional()
    .describe("Attach the Statement for Reimbursement (Billing Statement) to the report PDF. Default false."),
  attach_all_encounters: z
    .boolean()
    .optional()
    .describe("Attach all encounter SOAP notes to the report PDF. Default false."),
  attach_encounter_ids: z
    .array(z.string().max(80))
    .max(200)
    .optional()
    .describe("Specific encounter ids to attach to the report PDF."),
  exclude_diagnosis_codes: z
    .array(z.string().max(40))
    .max(100)
    .optional()
    .describe("Optional ICD-10 diagnosis codes to exclude from this report."),
  period_start_date: z
    .string()
    .max(20)
    .optional()
    .describe("Optional treatment period start date (MM/DD/YYYY or YYYY-MM-DD). Omit for All Visits."),
  period_end_date: z
    .string()
    .max(20)
    .optional()
    .describe("Optional treatment period end date (MM/DD/YYYY or YYYY-MM-DD). Omit for All Visits."),
  save_to_patient_files: z
    .boolean()
    .optional()
    .describe("Whether to prepare a confirm_token for saving the PDF to Patient Files (default true)."),
  include_pdf_base64: z
    .boolean()
    .optional()
    .describe("Default false. Only when true is the PDF also sent inline as pdf_base64; normally use download_url."),
  prepare_attorney_draft: z
    .boolean()
    .optional()
    .describe("Whether to include the ready-to-use Outlook attorney email draft payload (default true)."),
  filename: z
    .string()
    .max(180)
    .optional()
    .describe("Optional custom PDF filename (case-number prefix is added automatically if missing)."),
  email_template_name: z
    .string()
    .max(120)
    .optional()
    .describe("Optional NoteGoat attorney email template name (defaults to the office's R&B / Bill & Records Sent template)."),
  email_template_subject: z
    .string()
    .max(240)
    .optional()
    .describe("Optional custom subject line for the Outlook attorney draft."),
  email_template_body: z
    .string()
    .max(20000)
    .optional()
    .describe("Optional custom email body / Mike's Outlook R&B signature template text. Underline blanks (_____) and {{PATIENT_NAME}} placeholders are automatically filled with the patient's full name."),
});

interface SaveReportPdfClaims {
  pid: string;
  templateId: string;
  promptValues: Record<string, string>;
  attachBilling: boolean;
  attachAllEncounters: boolean;
  attachEncounterIds: string[];
  excludeDiagnosisCodes: string[];
  periodStartIso: string;
  periodEndIso: string;
  fileName: string;
  fid: string;
  ms: number;
  htmlHash: string;
}

function inlinePdf(bytes: Uint8Array, wanted: boolean | undefined): Record<string, string> {
  if (wanted !== true) return {};
  return bytes.byteLength <= MAX_INLINE_PDF_BYTES
    ? { pdf_base64: Buffer.from(bytes).toString("base64") }
    : { pdf_base64_omitted: "Too large to send inline; use download_url." };
}

export type GenerateReportPdfArgs = z.infer<typeof generateInput>;

/** Check the Discharge template and its required answers without printing a PDF. */
export async function checkDischargeReportInputs(
  caller: McpCaller,
  a: GenerateReportPdfArgs,
  now: Date,
): Promise<{ ok: true; templateId: string; templateName: string; diagnosisCount: number; applied: Record<string, string> } | { ok: false; result: ToolResult }> {
  const res = await loadCaseForReport(caller, a, now);
  if (!res.ok) return res;
  const { loaded } = res;
  if (!isPostDischargeReportName(loaded.template.name)) {
    return {
      ok: false,
      result: {
        ok: false,
        reason: "input",
        refusal: `"${loaded.template.name}" isn't a Discharge report. Pass the Discharge template's template_id or template_name. Nothing was saved.`,
      },
    };
  }
  const promptValues = resolvePromptValues(loaded.template, a);
  const missing = missingReportPrompts(loaded.template, promptValues);
  if (missing.length) return { ok: false, result: needsReportInputs(loaded, missing, promptValues) };
  return {
    ok: true,
    templateId: loaded.template.id,
    templateName: loaded.template.name,
    diagnosisCount: loaded.diagnoses.length,
    applied: applyNarrativeAnswers(loaded.template.prompts, promptValues),
  };
}

function missingReportPrompts(template: NarrativeReportTemplate, promptValues: Record<string, string>) {
  return visibleNarrativePrompts(template.prompts, promptValues).filter((p) => {
    const val = (promptValues[p.token] ?? "").trim();
    if (p.token === RECOMMEND_DECOMPRESSION_TOKEN && !val) return true;
    if (p.required && !val) return true;
    return false;
  });
}

function needsReportInputs(
  loaded: LoadedCaseForReport,
  missingPrompts: ReturnType<typeof missingReportPrompts>,
  promptValues: Record<string, string>,
): ToolResult {
  return {
    ok: true,
    about: { id: loaded.person.id, name: loaded.person.full_name },
    data: {
      status: "needs_inputs",
      saved: false,
      question:
        "Before generating the report PDF, ask Mike to answer: " +
        missingPrompts.map((p) => '"' + p.label + '"').join(", ") +
        ". Nothing was saved.",
      missing_prompts: missingPrompts.map((p) =>
        serializePrompt(p, loaded.template.prompts, promptValues),
      ),
      all_prompts: loaded.template.prompts.map((p) =>
        serializePrompt(p, loaded.template.prompts, promptValues),
      ),
      nothing_sent: NOTHING_SENT,
    },
  };
}

/**
 * For goat_confirm_finish_discharge: the same goat_generate_report_pdf checks
 * and the same goat_confirm_save_report_pdf save, printing the PDF once.
 */
export async function generateAndSaveReportPdf(caller: McpCaller, a: GenerateReportPdfArgs, now: Date): Promise<ToolResult> {
  let prepared: ToolResult | undefined;
  const preview = await runGenerateReportPdf(caller, { ...a, save_to_patient_files: true, include_pdf_base64: false }, now, async (token, bytes) => {
    prepared = await runConfirmSaveReportPdf(caller, { confirm_token: token }, now, bytes);
  });
  if (!prepared) return preview;
  if (!prepared.ok || !preview.ok) return prepared;
  const draft = preview.data.attorney_email_draft;
  const meta = asObj(preview.data.report_pdf);
  return {
    ...prepared,
    data: {
      ...prepared.data,
      report_pdf: {
        ...asObj(prepared.data.report_pdf),
        template_name: meta.template_name,
        included_sections: meta.included_sections,
        attached_billing: meta.attached_billing,
        attached_encounters_count: meta.attached_encounters_count,
      },
      ...(draft ? { attorney_email_draft: draft } : {}),
    },
  };
}

async function runGenerateReportPdf(
  caller: McpCaller,
  a: z.infer<typeof generateInput>,
  now: Date,
  saveNow?: (token: string, bytes: Uint8Array) => Promise<void>,
): Promise<ToolResult> {
  const res = await loadCaseForReport(caller, a, now);
  if (!res.ok) return res.result;
  const loaded = res.loaded;

  const todayIso = isoDateInZone(now, caller.timezone);
  const periodStartIso = a.period_start_date ? (parseDateInput(a.period_start_date, todayIso) ?? "") : "";
  const periodEndIso = a.period_end_date ? (parseDateInput(a.period_end_date, todayIso) ?? "") : "";
  if ((a.period_start_date && !periodStartIso) || (a.period_end_date && !periodEndIso)) {
    return {
      ok: false,
      reason: "input",
      refusal: "Treatment period dates must be MM/DD/YYYY or YYYY-MM-DD. Nothing was saved.",
    };
  }
  if (periodStartIso && periodEndIso && periodStartIso > periodEndIso) {
    return {
      ok: false,
      reason: "input",
      refusal: "The treatment period start date is after the end date. Nothing was saved.",
    };
  }

  const promptValues = resolvePromptValues(loaded.template, a);
  const missingPrompts = missingReportPrompts(loaded.template, promptValues);

  if (missingPrompts.length > 0) return needsReportInputs(loaded, missingPrompts, promptValues);

  const applied = applyNarrativeAnswers(loaded.template.prompts, promptValues);
  // RPT-03: a PI Discharge report always carries the Initial Exam, the Discharge
  // visit and the Billing Statement.
  const isDischargeReport = isPostDischargeReportName(loaded.template.name);
  const attachBilling = isDischargeReport || a.attach_billing === true;
  const attachAllEncounters = a.attach_all_encounters === true;
  const requiredIds = isDischargeReport
    ? loaded.encounters
        .filter((e) => ["initial_exam", "discharge"].includes(classifyVisitKind(e.appointmentType ?? "")))
        .map((e) => e.id)
    : [];
  const attachEncounterIds = [...new Set([...(a.attach_encounter_ids ?? []), ...requiredIds])];
  const excludeDiagnosisCodes = a.exclude_diagnosis_codes ?? [];

  // DX-01: a report can't be finished without the diagnosis codes.
  if (isDischargeReport) {
    const excluded = new Set(excludeDiagnosisCodes.map((c) => c.trim().toUpperCase()));
    if (!loaded.diagnoses.some((d) => !excluded.has(d.code.trim().toUpperCase()))) {
      noteTitsRule("DX-01");
      return {
        ok: false,
        reason: "input",
        refusal: "There are no ICD-10 diagnosis codes on this chart yet, so the Discharge report can't be finished. Add the codes first (goat_apply_patient_diagnoses), then generate again. Nothing was saved.",
      };
    }
    noteTitsRule("RPT-03");
  }
  noteTitsRule("RPT-02");
  if (loaded.template.prompts.some((p) => p.token === RECOMMEND_DECOMPRESSION_TOKEN)) noteTitsRule("RPT-07");

  const doc = loaded.buildPrintable({
    promptValues: applied,
    attachBilling,
    attachAllEncounters,
    attachEncounterIds,
    excludeDiagnosisCodes,
    periodStartIso,
    periodEndIso,
  });

  const fileName = resolveReportFileName(doc.title, loaded.person, a.filename);

  let pdfBytes: Uint8Array;
  try {
    pdfBytes = await reportPrinter(doc.html);
  } catch {
    return {
      ok: false,
      reason: "error",
      refusal:
        "G.O.A.T.+ couldn't render the report PDF just now. Nothing was saved. Please try again, or generate it from the patient page.",
    };
  }

  const pdfSha256 = sha(pdfBytes);
  const htmlHash = sha(doc.html);
  const pageCount = estimatePdfPageCount(pdfBytes);
  const previewLink = saveNow ? null : await previewPdfLink(caller, pdfBytes, fileName, LINK_SECONDS, now.getTime());
  const existingMatching = loaded.existingFiles.filter(
    (f) => f.name.toLowerCase() === fileName.toLowerCase(),
  );

  const saveToFiles = a.save_to_patient_files !== false;
  let confirmToken: string | undefined;
  if (saveToFiles) {
    const ms = now.getTime();
    const fid =
      "FILE-RPT-" +
      sha(loaded.person.id + "|" + loaded.template.id + "|" + fileName + "|" + ms).slice(0, 14);
    const claims: SaveReportPdfClaims = {
      pid: loaded.person.id,
      templateId: loaded.template.id,
      promptValues: applied,
      attachBilling,
      attachAllEncounters,
      attachEncounterIds,
      excludeDiagnosisCodes,
      periodStartIso,
      periodEndIso,
      fileName,
      fid,
      ms,
      htmlHash,
    };
    if (!caller.confirmSecret) {
      return {
        ok: false,
        reason: "other",
        refusal: "This server isn't configured to confirm report saves yet. Nothing was saved.",
      };
    }
    confirmToken = mintConfirmToken(
      caller.confirmSecret,
      { k: "report_pdf", u: caller.userId, w: caller.workspaceId, p: claims },
      ms,
    );
  }

  const attorneyDraft =
    a.prepare_attorney_draft !== false
      ? buildAttorneyEmailDraftPayload({
          person: loaded.person,
          patientFullName: loaded.fullName,
          patientFirstName: loaded.firstName,
          patientLastName: loaded.lastName,
          patientDob: loaded.patientDob,
          dateOfLoss: loaded.dateOfLoss,
          attorneyName: loaded.attorneyName,
          attorneyEmail: loaded.attorneyEmail,
          officeName: loaded.office.officeName,
          doctorName: loaded.office.doctorName,
          officePhone: loaded.office.phone,
          todayUs: loaded.todayUs,
          attachmentFilename: fileName,
          reportTitle: loaded.template.name,
          savedTemplates: loaded.emailTemplates,
          emailTemplateName: a.email_template_name,
          emailTemplateSubject: a.email_template_subject,
          emailTemplateBody: a.email_template_body,
        })
      : undefined;

  if (saveNow && confirmToken) await saveNow(confirmToken, pdfBytes);

  return {
    ok: true,
    about: { id: loaded.person.id, name: loaded.person.full_name },
    data: {
      preview: true,
      saved: false,
      summary:
        "Generated " +
        loaded.template.name +
        ' PDF preview ("' +
        displayFileName(fileName) +
        '", ' +
        pageCount +
        " " +
        (pageCount === 1 ? "page" : "pages") +
        ", " +
        Math.max(1, Math.round(pdfBytes.byteLength / 1024)) +
        " KB) for " +
        loaded.fullName +
        ". Nothing has been saved or sent yet.",
      report_pdf: {
        filename: fileName,
        display_name: displayFileName(fileName),
        template_id: loaded.template.id,
        template_name: loaded.template.name,
        content_type: "application/pdf",
        page_count: pageCount,
        size_bytes: pdfBytes.byteLength,
        sha256: pdfSha256,
        included_sections: doc.includedSections,
        prompt_answers_applied: doc.appliedAnswers,
        attached_billing: doc.attachedBilling,
        attached_encounters_count: doc.attachedEncountersCount,
        download_url: previewLink ?? "",
        link_expires_in_minutes: previewLink ? LINK_SECONDS / 60 : 0,
        ...(previewLink ? {} : { download_url_note: "No preview link could be made just now; confirm saving to Patient Files to get a download_url." }),
        ...inlinePdf(pdfBytes, a.include_pdf_base64),
      },
      ...(existingMatching.length
        ? {
            possible_duplicate: true,
            existing_matching_files: existingMatching,
          }
        : {}),
      ...(attorneyDraft ? { attorney_email_draft: attorneyDraft } : {}),
      ...(confirmToken
        ? {
            confirm_token: confirmToken,
            expires_in_minutes: CONFIRM_TTL_MS / 60_000,
          }
        : {}),
      next_step:
        "Show Mike the report summary, applied answers (including Spinal Decompression), and the attorney email draft preview. " +
        "Only after a clear yes: (1) call goat_confirm_save_report_pdf with confirm_token to save the PDF to Patient Files, and " +
        "(2) create an Outlook DRAFT ONLY (create_draft) with the PDF attached — NEVER send the email automatically.",
      nothing_sent: NOTHING_SENT,
    },
  };
}

export const generateReportPdfTool: ToolDef<typeof generateInput> = {
  name: "goat_generate_report_pdf",
  title: "Preview Report PDF & Attorney Draft",
  description:
    "Step 1 of 2: Generates the real NoteGoat narrative report PDF (with Mike's chosen Spinal Decompression & Narrative Inputs answers, optional Billing Statement, and optional attached encounters) and prepares the Outlook attorney email draft payload (filling patient-name blanks like '_____'). Returns a 15-minute download_url (pdf_base64 only with include_pdf_base64: true). Saves NOTHING and sends NOTHING. Show the summary to Mike and ask for confirmation; only after a clear yes call goat_confirm_save_report_pdf.",
  kind: "prepare",
  area: "encounters",
  heavy: true,
  input: generateInput,
  logTitle: "Previewed Report PDF",
  gate: reportPdfWriteGate,
  run: runGenerateReportPdf,
};

// ---- Tool 3: goat_confirm_save_report_pdf (Step 2: save to Patient Files) ---

const confirmInput = z.object({
  confirm_token: z
    .string()
    .min(1)
    .max(6000)
    .describe("The confirm_token from goat_generate_report_pdf, passed back unchanged."),
  include_pdf_base64: z
    .boolean()
    .optional()
    .describe("Default false. Only when true is the PDF also sent inline as pdf_base64; normally use download_url."),
});

async function runConfirmSaveReportPdf(
  caller: McpCaller,
  a: z.infer<typeof confirmInput>,
  now: Date,
  rendered?: Uint8Array,
): Promise<ToolResult> {
  const check = openConfirmToken<SaveReportPdfClaims>(
    caller.confirmSecret,
    a.confirm_token,
    { k: "report_pdf", u: caller.userId, w: caller.workspaceId },
    now.getTime(),
  );
  if (!check.ok) {
    return {
      ok: false,
      reason: check.why === "expired" ? "expired" : "other",
      refusal: TOKEN_REFUSAL[check.why],
    };
  }

  const c = check.claims.p;
  const res = await loadCaseForReport(
    caller,
    { patient: c.pid, template_id: c.templateId },
    new Date(check.claims.iat),
  );
  if (!res.ok) {
    return res.result.ok
      ? {
          ok: false,
          reason: "conflict",
          refusal: "The case changed since the preview, so nothing was saved. Ask for a new preview.",
        }
      : res.result;
  }
  const loaded = res.loaded;

  const doc = loaded.buildPrintable({
    promptValues: c.promptValues,
    attachBilling: c.attachBilling,
    attachAllEncounters: c.attachAllEncounters,
    attachEncounterIds: c.attachEncounterIds,
    excludeDiagnosisCodes: c.excludeDiagnosisCodes,
    periodStartIso: c.periodStartIso,
    periodEndIso: c.periodEndIso,
  });

  if (sha(doc.html) !== c.htmlHash) {
    return {
      ok: false,
      reason: "conflict",
      refusal:
        "The case, encounters, or report template changed since the preview, so the PDF would not match it. Nothing was saved. Ask for a new preview.",
    };
  }

  const storagePath = storagePathFor(caller.userId, loaded.folderId, c.fileName, c.ms);

  const firstSnap = await caller.files.kvSnapshot(caller.workspaceId, KEYS.files);
  if (!firstSnap.ok) return { ok: false, reason: "error", refusal: CANT_READ };
  const already = asList(asObj(firstSnap.data.value).files)
    .map(asObj)
    .find((f) => str(f.id) === c.fid);

  let bytes: Uint8Array;
  try {
    bytes = rendered ?? (await reportPrinter(doc.html));
  } catch {
    return {
      ok: false,
      reason: "error",
      refusal:
        "G.O.A.T.+ couldn't render the report PDF just now. Nothing was saved. Please try again, or generate it from the patient page.",
    };
  }

  if (!already) {
    const up = await caller.files.uploadPdf(storagePath, bytes);
    if (!up.ok && !/exist/i.test(up.error)) {
      return {
        ok: false,
        reason: "error",
        refusal:
          "G.O.A.T.+ couldn't save the report PDF to Patient Files just now. Nothing was saved. Please try again.",
      };
    }

    let listed = false;
    let snap = firstSnap.data;
    for (let i = 0; i < SAVE_TRIES && !listed; i += 1) {
      if (i > 0) {
        const again = await caller.files.kvSnapshot(caller.workspaceId, KEYS.files);
        if (!again.ok) break;
        snap = again.data;
      }
      const raw = asObj(snap.value);
      const files = asList(raw.files);
      if (files.map(asObj).some((f) => str(f.id) === c.fid)) {
        listed = true;
        break;
      }
      const stamp = now.toISOString();
      const record = {
        id: c.fid,
        folderId: loaded.folderId,
        name: c.fileName,
        storagePath,
        mimeType: "application/pdf",
        sizeBytes: bytes.byteLength,
        createdAt: stamp,
        updatedAt: stamp,
      };
      const placed = patientFolderForSave(asList(raw.folders), loaded.person, loaded.folderId, stamp);
      const next = { ...raw, folders: placed.folders, files: [...files, { ...record, folderId: placed.folderId }] };
      const saved = await caller.files.kvReplace(caller.workspaceId, KEYS.files, next, snap.updatedAt);
      if (saved.ok) listed = true;
      else if (!saved.conflict) break;
    }

    if (!listed) {
      return {
        ok: false,
        reason: "conflict",
        refusal:
          "G.O.A.T.+ made the PDF but couldn't list it in Patient Files because files were changing at the same moment. Please try again in a minute.",
      };
    }
  }

  const link = await caller.files.signedUrl(storagePath, LINK_SECONDS, c.fileName);
  const pageCount = estimatePdfPageCount(bytes);

  return {
    ok: true,
    recordId: c.fid,
    repeat: Boolean(already),
    about: { id: loaded.person.id, name: loaded.person.full_name },
    data: {
      saved: true,
      summary: 'Saved "' + displayFileName(c.fileName) + '" in ' + loaded.fullName + "'s Patient Files.",
      report_pdf: {
        file_id: c.fid,
        file_name: c.fileName,
        display_name: displayFileName(c.fileName),
        content_type: "application/pdf",
        page_count: pageCount,
        size_bytes: bytes.byteLength,
        sha256: sha(bytes),
        saved_to: "Patient Files",
        download_url: link ?? "",
        link_expires_in_minutes: link ? LINK_SECONDS / 60 : 0,
        ...inlinePdf(bytes, a.include_pdf_base64),
      },
      next_step:
        "Now create an Outlook DRAFT ONLY (create_draft) to the attorney using the attorney_email_draft from goat_generate_report_pdf with this PDF attached. NEVER send the email automatically — tell Mike the draft is ready in his Outlook Drafts folder.",
      nothing_sent: NOTHING_SENT,
    },
  };
}

export const confirmSaveReportPdfTool: ToolDef<typeof confirmInput> = {
  name: "goat_confirm_save_report_pdf",
  title: "Save Report PDF to Patient Files",
  description:
    "Step 2 of 2: Verifies the confirm_token and saves the exact report PDF previewed by goat_generate_report_pdf into the patient's Patient Files and returns a 15-minute download_url (pdf_base64 only with include_pdf_base64: true). Call ONLY after Mike clearly confirmed. Sends nothing.",
  kind: "confirm",
  area: "encounters",
  heavy: true,
  input: confirmInput,
  logTitle: "Saved Report PDF",
  gate: reportPdfWriteGate,
  run: runConfirmSaveReportPdf,
};

/** Report PDF write tools (gated by MCP_CONNECTOR_REFERRAL_WRITES_ENABLED + G.O.A.T.+ Write). */
export const REPORT_PDF_WRITE_TOOLS: ToolDef[] = [
  generateReportPdfTool as unknown as ToolDef,
  confirmSaveReportPdfTool as unknown as ToolDef,
];
