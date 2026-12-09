/**
 * Email templates (Settings → Attorney Email Templates / Patient Email Templates).
 * Pure (no "use client", no storage), so the picker, the Settings editor and the
 * tests all fill an email the same way.
 *
 * Saved in the cloud key casemate.email-templates.v1 (a workspace_kv row, the
 * same place the text templates live; no database migration). One list holds
 * both kinds; each template says which list it belongs to.
 *
 * Nothing here sends anything. The result is only the subject and body that a
 * mailto: link hands to the person's own mail app.
 */
import {
  attorneyUpdateFieldLabels,
  buildAttorneyUpdateEmail,
  buildAttorneyUpdateValues,
  renderTokenTemplate,
  usDateOf,
  type AttorneyUpdateAppointment,
  type AttorneyUpdateField,
  type AttorneyUpdatePatient,
  type AttorneyUpdateSettings,
} from "@/lib/attorney-update";

export const EMAIL_TEMPLATES_STORAGE_KEY = "casemate.email-templates.v1";

export type EmailTemplateKind = "attorney" | "patient";

export const EMAIL_KIND_TITLES: Record<EmailTemplateKind, string> = {
  attorney: "Attorney Email Templates",
  patient: "Patient Email Templates",
};

export interface EmailTemplate {
  id: string;
  kind: EmailTemplateKind;
  name: string;
  subject: string;
  body: string;
  createdAt: string;
  updatedAt: string;
  /** Deleted templates stay as a marker so the delete syncs to every computer. Never shown. */
  deleted?: boolean;
}

/**
 * The status email is the Attorney Update Template (Settings). It is the first
 * choice in the attorney picker and is not stored in this list, so its wording
 * lives in exactly one place.
 */
export const ATTORNEY_STATUS_CHOICE_ID = "EMAIL-attorney-update-status";
export const ATTORNEY_STATUS_CHOICE_NAME = "Update / Status";

// ── Words staff can drop into a template ─────────────────────────────

export const ATTORNEY_EMAIL_FIELD_LABELS = {
  ...attorneyUpdateFieldLabels,
  DOCTOR_NAME: "Doctor Name",
  OFFICE_PHONE: "Office Phone",
} as const;
export type AttorneyEmailField = keyof typeof ATTORNEY_EMAIL_FIELD_LABELS;
export const ATTORNEY_EMAIL_FIELDS = Object.keys(ATTORNEY_EMAIL_FIELD_LABELS) as AttorneyEmailField[];

export const PATIENT_EMAIL_FIELD_LABELS = {
  FIRST_NAME: "First Name",
  LAST_NAME: "Last Name",
  FULL_NAME: "Full Name",
  DOB: "Date of Birth",
  OFFICE_NAME: "Office Name",
  DOCTOR_NAME: "Doctor Name",
  OFFICE_PHONE: "Office Phone",
  TODAY: "Today's Date",
} as const;
export type PatientEmailField = keyof typeof PATIENT_EMAIL_FIELD_LABELS;
export const PATIENT_EMAIL_FIELDS = Object.keys(PATIENT_EMAIL_FIELD_LABELS) as PatientEmailField[];

export function emailFieldsFor(kind: EmailTemplateKind): { fields: readonly string[]; labels: Record<string, string> } {
  return kind === "attorney"
    ? { fields: ATTORNEY_EMAIL_FIELDS, labels: ATTORNEY_EMAIL_FIELD_LABELS }
    : { fields: PATIENT_EMAIL_FIELDS, labels: PATIENT_EMAIL_FIELD_LABELS };
}

// ── Saved list ───────────────────────────────────────────────────────

const SEED_STAMP = "2026-12-09T00:00:00.000Z";

/**
 * Starter templates. Fixed ids and times so two computers that both start from
 * the starters end up with ONE copy of each. Plain wording the office edits.
 */
export function getDefaultEmailTemplates(): EmailTemplate[] {
  const mk = (id: string, kind: EmailTemplateKind, name: string, subject: string, body: string): EmailTemplate => ({
    id: `EMAIL-${id}`,
    kind,
    name,
    subject,
    body,
    createdAt: SEED_STAMP,
    updatedAt: SEED_STAMP,
  });
  return [
    mk(
      "attorney-records-request",
      "attorney",
      "Records Request",
      "Records Request: {{FULL_NAME}} (DOI {{INJURY_DATE}})",
      "Hello,\n\nWe are treating our mutual client {{FULL_NAME}} (DOB {{DOB}}, DOI {{INJURY_DATE}}). Please send us the records we are missing for this case, such as the police report, claim number and insurance information.\n\nThank you,\n{{OFFICE_NAME}}",
    ),
    mk(
      "attorney-bill-records-sent",
      "attorney",
      "Bill / Records Sent",
      "Report & Bill: {{FULL_NAME}} (DOI {{INJURY_DATE}})",
      "Hello,\n\nPlease find the report and bill for our mutual client {{FULL_NAME}} (DOB {{DOB}}, DOI {{INJURY_DATE}}) attached. Please let us know you received them, and reach out with any questions.\n\nThank you,\n{{OFFICE_NAME}}",
    ),
    mk(
      "attorney-case-check-in",
      "attorney",
      "Case Check-In",
      "Case Check-In: {{FULL_NAME}} (DOI {{INJURY_DATE}})",
      "Hello,\n\nWe are checking in on our mutual client {{FULL_NAME}} (DOI {{INJURY_DATE}}). Please let us know if there is any news on the case, or anything you need from our office.\n\nThank you,\n{{OFFICE_NAME}}",
    ),
    mk(
      "patient-welcome",
      "patient",
      "Welcome",
      "Welcome To {{OFFICE_NAME}}",
      "Hello {{FIRST_NAME}},\n\nThank you for choosing {{OFFICE_NAME}}. If you have any questions before your visit, just reply to this email.\n\nSee you soon,\n{{DOCTOR_NAME}}",
    ),
    mk(
      "patient-follow-up",
      "patient",
      "Follow-Up",
      "Checking In, {{FIRST_NAME}}",
      "Hello {{FIRST_NAME}},\n\nI wanted to check in and see how you are feeling since your last visit. Please reply here or call the office to set up your next appointment.\n\nThank you,\n{{DOCTOR_NAME}}\n{{OFFICE_NAME}}",
    ),
  ];
}

function text(value: unknown, fallback = "") {
  return typeof value === "string" ? value : fallback;
}

export function normalizeEmailTemplates(value: unknown): EmailTemplate[] {
  if (!Array.isArray(value)) return [];
  const out: EmailTemplate[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Partial<EmailTemplate>;
    const id = text(row.id).trim();
    const name = text(row.name).trim();
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    const kind: EmailTemplateKind = row.kind === "patient" ? "patient" : "attorney";
    const createdAt = text(row.createdAt) || SEED_STAMP;
    const base = { id, kind, name, subject: text(row.subject), body: text(row.body), createdAt, updatedAt: text(row.updatedAt) || createdAt };
    out.push(row.deleted === true ? { ...base, deleted: true } : base);
  }
  return out;
}

/** What is saved, or the starters when nothing was ever saved. */
export function resolveEmailTemplates(saved: unknown): EmailTemplate[] {
  if (saved === null || saved === undefined) return getDefaultEmailTemplates();
  return normalizeEmailTemplates(saved);
}

export function liveEmailTemplates(all: EmailTemplate[], kind?: EmailTemplateKind): EmailTemplate[] {
  return all.filter((t) => !t.deleted && (!kind || t.kind === kind));
}

/**
 * Turn the edited list of visible templates back into the full saved list:
 * anything that disappeared becomes a delete marker (so it syncs), anything new
 * is added, and a template whose marker is there but comes back is revived.
 */
export function applyEmailLiveEdit(full: EmailTemplate[], nextLive: EmailTemplate[], nowIso: string): EmailTemplate[] {
  const nextById = new Map(nextLive.map((t) => [t.id, t]));
  const out: EmailTemplate[] = [];
  const seen = new Set<string>();
  for (const old of full) {
    seen.add(old.id);
    const kept = nextById.get(old.id);
    if (kept) {
      const { deleted: _deleted, ...rest } = kept;
      void _deleted;
      out.push(rest);
    } else if (old.deleted) out.push(old);
    else out.push({ ...old, deleted: true, updatedAt: nowIso });
  }
  for (const t of nextLive) {
    if (seen.has(t.id)) continue;
    const { deleted: _deleted, ...rest } = t;
    void _deleted;
    out.push(rest);
  }
  return out;
}

export function createEmailTemplate(kind: EmailTemplateKind, name = "New Template"): EmailTemplate {
  const now = new Date().toISOString();
  return {
    id: `EMAIL-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    kind,
    name: name.trim() || "Untitled",
    subject: "",
    body: "",
    createdAt: now,
    updatedAt: now,
  };
}

// ── Filling an email ─────────────────────────────────────────────────

export interface EmailOffice {
  officeName?: string;
  doctorName?: string;
  phone?: string;
}

export interface PatientEmailInput {
  firstName?: string;
  lastName?: string;
  fullName?: string;
  dob?: string;
}

export interface AttorneyEmailInput {
  patient: AttorneyUpdatePatient;
  appointments: AttorneyUpdateAppointment[];
  overrides?: Parameters<typeof buildAttorneyUpdateEmail>[0]["overrides"];
  /** Settings → Attorney Update Template (what "Update / Status" says and includes). */
  settings: AttorneyUpdateSettings;
}

export function localTodayIso(now: Date = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function patientEmailValues(patient: PatientEmailInput, office: EmailOffice, today: string): Record<PatientEmailField, string> {
  const first = (patient.firstName ?? "").trim();
  const last = (patient.lastName ?? "").trim();
  return {
    FIRST_NAME: first,
    LAST_NAME: last,
    FULL_NAME: (patient.fullName ?? "").trim() || [first, last].filter(Boolean).join(" "),
    DOB: usDateOf(patient.dob),
    OFFICE_NAME: (office.officeName ?? "").trim(),
    DOCTOR_NAME: (office.doctorName ?? "").trim(),
    OFFICE_PHONE: (office.phone ?? "").trim(),
    TODAY: usDateOf(today),
  };
}

/** Fills {{FIELD}} in a subject and body. A field with no value is left out, never printed as braces. */
export function fillEmailTemplate(template: { subject: string; body: string }, values: Partial<Record<string, string>>): { subject: string; body: string } {
  return {
    // "(DOI )" with nothing after it is dropped, like the Attorney Update subject.
    subject: renderTokenTemplate(template.subject, values)
      .replace(/\s*\((?:DOI|DOB)\s*\)/g, "")
      .replace(/\s+/g, " ")
      .trim(),
    body: renderTokenTemplate(template.body, values),
  };
}

export interface EmailChoice {
  id: string;
  name: string;
  /** Attorney only: the built-in status email that follows the Attorney Update Template. */
  isStatus?: boolean;
}

/** The picker rows for one list, in order. The attorney list starts with Update / Status. */
export function emailChoices(kind: EmailTemplateKind, templates: EmailTemplate[]): EmailChoice[] {
  const rows = liveEmailTemplates(templates, kind).map((t) => ({ id: t.id, name: t.name }));
  return kind === "attorney" ? [{ id: ATTORNEY_STATUS_CHOICE_ID, name: ATTORNEY_STATUS_CHOICE_NAME, isStatus: true }, ...rows] : rows;
}

export type EmailSource =
  | { kind: "attorney"; attorney?: AttorneyEmailInput | null }
  | { kind: "patient"; patient?: PatientEmailInput | null };

export interface ComposedEmail {
  subject: string;
  body: string;
  /** True when the email carries the case update (so "last update sent" is stamped). */
  isCaseUpdate: boolean;
}

/**
 * The subject and body for one picked choice. `choiceId` null means Blank Email.
 * Attorney emails fill from the case (all the Attorney Update fields); patient
 * emails fill from the patient and the office.
 */
export function composeEmail(args: {
  choiceId: string | null;
  templates: EmailTemplate[];
  source: EmailSource;
  office: EmailOffice;
  today: string;
}): ComposedEmail {
  const { choiceId, templates, source, office, today } = args;
  if (!choiceId) return { subject: "", body: "", isCaseUpdate: false };

  if (source.kind === "patient") {
    const template = liveEmailTemplates(templates, "patient").find((t) => t.id === choiceId);
    if (!template) return { subject: "", body: "", isCaseUpdate: false };
    const filled = fillEmailTemplate(template, patientEmailValues(source.patient ?? {}, office, today));
    return { ...filled, isCaseUpdate: false };
  }

  const input = source.attorney;
  if (choiceId === ATTORNEY_STATUS_CHOICE_ID) {
    if (!input) return { subject: "", body: "", isCaseUpdate: false };
    const built = buildAttorneyUpdateEmail({
      patient: input.patient,
      appointments: input.appointments,
      settings: input.settings,
      overrides: input.overrides,
      officeName: office.officeName,
      today,
    });
    return { subject: built.subject, body: built.body, isCaseUpdate: true };
  }
  const template = liveEmailTemplates(templates, "attorney").find((t) => t.id === choiceId);
  if (!template) return { subject: "", body: "", isCaseUpdate: false };
  const values: Partial<Record<string, string>> = input
    ? {
        ...buildAttorneyUpdateValues({
          patient: input.patient,
          appointments: input.appointments,
          settings: input.settings,
          overrides: input.overrides,
          officeName: office.officeName,
          today,
        }).values,
      }
    : {};
  values.DOCTOR_NAME = (office.doctorName ?? "").trim();
  values.OFFICE_PHONE = (office.phone ?? "").trim();
  if (!input) values.OFFICE_NAME = (office.officeName ?? "").trim();
  const filled = fillEmailTemplate(template, values);
  return { ...filled, isCaseUpdate: /\{\{\s*CASE_UPDATE\s*\}\}/i.test(`${template.subject} ${template.body}`) };
}

/** Fictional example case for the Settings preview. */
export const EXAMPLE_ATTORNEY_VALUES: Partial<Record<AttorneyUpdateField | "DOCTOR_NAME" | "OFFICE_PHONE", string>> = {
  CASE_UPDATE: "• Last Appointment: 12/01/2026\n• Next Appointment: 12/10/2026",
  FULL_NAME: "John Doe",
  FIRST_NAME: "John",
  LAST_NAME: "Doe",
  DOB: "05/12/1990",
  INJURY_DATE: "09/01/2026",
  ATTORNEY: "Example Law Group",
  OFFICE_NAME: "Your Office",
  TODAY: "12/09/2026",
  LAST_APPOINTMENT: "• Last Appointment: 12/01/2026",
  NEXT_APPOINTMENT: "• Next Appointment: 12/10/2026",
  XRAY_UPDATE: "",
  MRI_UPDATE: "",
  SPECIALIST_UPDATE: "",
  DISCHARGE_DATE: "",
  RB_SENT: "",
  DOCTOR_NAME: "Dr. Smith",
  OFFICE_PHONE: "(555) 555-0100",
};

export const EXAMPLE_PATIENT_VALUES: Record<PatientEmailField, string> = {
  FIRST_NAME: "John",
  LAST_NAME: "Doe",
  FULL_NAME: "John Doe",
  DOB: "05/12/1990",
  OFFICE_NAME: "Your Office",
  DOCTOR_NAME: "Dr. Smith",
  OFFICE_PHONE: "(555) 555-0100",
  TODAY: "12/09/2026",
};
