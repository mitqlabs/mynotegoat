import { buildDischargeIndex, patientDischargeInfo } from "@/lib/discharge-date";

/**
 * Attorney case status update email (Settings → Attorney Update Email).
 *
 * The office ticks what goes in the update and writes the email once as a
 * template. Each sentence is only written when its data exists:
 *  - an X-ray / MRI / specialist that was never ordered is left out
 *  - one marked Patient Refused ends with "patient refused"
 *  - a blank date or facility is simply not mentioned
 *
 * Both values are workspace_kv rows (cloud-backed, shared by the office):
 *  - settings: casemate.attorney-update-settings.v1
 *  - "last update sent" per case: casemate.attorney-update-log.v1
 *
 * The builder below is pure (no window, no storage) so it is unit-tested.
 */

export const ATTORNEY_UPDATE_SETTINGS_KEY = "casemate.attorney-update-settings.v1";
export const ATTORNEY_UPDATE_LOG_KEY = "casemate.attorney-update-log.v1";

export const attorneyUpdateIncludeOptions = [
  { key: "lastAppointment", group: "Appointments", label: "Last Appointment Date" },
  { key: "nextAppointment", group: "Appointments", label: "Next Appointment Date" },
  { key: "xrayScheduled", group: "X-Ray", label: "Scheduled Date" },
  { key: "xrayCompleted", group: "X-Ray", label: "Completed Date" },
  { key: "xrayFacility", group: "X-Ray", label: "Facility" },
  { key: "mriScheduled", group: "MRI", label: "Scheduled Date" },
  { key: "mriCompleted", group: "MRI", label: "Completed Date" },
  { key: "mriFacility", group: "MRI", label: "Facility" },
  { key: "specialistScheduled", group: "Specialist", label: "Scheduled Date" },
  { key: "specialistCompleted", group: "Specialist", label: "Completed Date" },
  { key: "specialistName", group: "Specialist", label: "Specialist Referred To" },
  { key: "dischargeDate", group: "Case & Billing", label: "Discharge Date" },
  { key: "rbSent", group: "Case & Billing", label: "Report & Bill Sent" },
] as const;

export type AttorneyUpdateIncludeKey = (typeof attorneyUpdateIncludeOptions)[number]["key"];

export interface AttorneyUpdateSettings {
  include: Record<AttorneyUpdateIncludeKey, boolean>;
  subjectTemplate: string;
  bodyTemplate: string;
}

export const attorneyUpdateFieldLabels = {
  CASE_UPDATE: "All Updates",
  FULL_NAME: "Patient Full Name",
  FIRST_NAME: "Patient First Name",
  LAST_NAME: "Patient Last Name",
  DOB: "Date of Birth",
  INJURY_DATE: "Date of Injury",
  ATTORNEY: "Attorney / Firm",
  OFFICE_NAME: "Office Name",
  TODAY: "Today's Date",
  LAST_APPOINTMENT: "Last Appointment",
  NEXT_APPOINTMENT: "Next Appointment",
  XRAY_UPDATE: "X-Ray Update",
  MRI_UPDATE: "MRI Update",
  SPECIALIST_UPDATE: "Specialist Update",
  DISCHARGE_DATE: "Discharge Date",
  RB_SENT: "Report & Bill Sent",
} as const;

export type AttorneyUpdateField = keyof typeof attorneyUpdateFieldLabels;
export const attorneyUpdateFields = Object.keys(attorneyUpdateFieldLabels) as AttorneyUpdateField[];

export function getDefaultAttorneyUpdateSettings(): AttorneyUpdateSettings {
  const include = {} as Record<AttorneyUpdateIncludeKey, boolean>;
  for (const o of attorneyUpdateIncludeOptions) include[o.key] = true;
  return {
    include,
    subjectTemplate: "Case Status Update: {{FULL_NAME}} (DOI {{INJURY_DATE}})",
    bodyTemplate:
      "Hello,\n\nHere is a case status update for our mutual client {{FULL_NAME}} (DOB {{DOB}}, DOI {{INJURY_DATE}}).\n\n{{CASE_UPDATE}}\n\nPlease let us know if you have any questions.\n\nThank you,\n{{OFFICE_NAME}}",
  };
}

export function normalizeAttorneyUpdateSettings(value: unknown): AttorneyUpdateSettings {
  const d = getDefaultAttorneyUpdateSettings();
  if (!value || typeof value !== "object") return d;
  const row = value as Partial<AttorneyUpdateSettings>;
  const include = { ...d.include };
  if (row.include && typeof row.include === "object") {
    for (const o of attorneyUpdateIncludeOptions) {
      const v = (row.include as Record<string, unknown>)[o.key];
      if (typeof v === "boolean") include[o.key] = v;
    }
  }
  return {
    include,
    subjectTemplate: typeof row.subjectTemplate === "string" ? row.subjectTemplate : d.subjectTemplate,
    bodyTemplate: typeof row.bodyTemplate === "string" ? row.bodyTemplate : d.bodyTemplate,
  };
}

// ── "Last update sent" log ──────────────────────────────────────────

export interface AttorneyUpdateLogEntry {
  /** ISO timestamp of the last Send Update click. */
  sentAt: string;
  /** Same as sentAt; lets the union merge keep the newer copy. */
  updatedAt: string;
  /** Who clicked (display name), when known. */
  by?: string;
}

export type AttorneyUpdateLog = Record<string, AttorneyUpdateLogEntry>;

export function normalizeAttorneyUpdateLog(value: unknown): AttorneyUpdateLog {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: AttorneyUpdateLog = {};
  for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!id || !raw || typeof raw !== "object") continue;
    const r = raw as Partial<AttorneyUpdateLogEntry>;
    const sentAt = typeof r.sentAt === "string" && !Number.isNaN(Date.parse(r.sentAt)) ? r.sentAt : "";
    if (!sentAt) continue;
    out[id] = {
      sentAt,
      updatedAt: typeof r.updatedAt === "string" ? r.updatedAt : sentAt,
      ...(typeof r.by === "string" && r.by ? { by: r.by } : {}),
    };
  }
  return out;
}

/** Per case, keep whichever send is newer. Nothing on either side is dropped. */
export function mergeAttorneyUpdateLogs(a: AttorneyUpdateLog, b: AttorneyUpdateLog): AttorneyUpdateLog {
  const out: AttorneyUpdateLog = { ...a };
  for (const [id, entry] of Object.entries(b)) {
    const cur = out[id];
    if (!cur || Date.parse(entry.sentAt) > Date.parse(cur.sentAt)) out[id] = entry;
  }
  return out;
}

/** "12/07/2026" for an ISO timestamp, in the browser's local time. */
export function formatSentDate(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}/${d.getFullYear()}`;
}

// ── Builder ─────────────────────────────────────────────────────────

type ImagingEntry = {
  modalityLabel?: string;
  center?: string;
  regions?: string[];
  lateralityByRegion?: Record<string, string>;
  sentDate?: string;
  scheduledDate?: string;
  doneDate?: string;
  reportReceivedDate?: string;
  reportReviewedDate?: string;
  patientRefused?: boolean;
  isPrior?: boolean;
};

type SpecialistEntry = {
  specialist?: string;
  sentDate?: string;
  scheduledDate?: string;
  completedDate?: string;
  reportReceivedDate?: string;
  reportReviewedDate?: string;
  patientRefused?: boolean;
};

type OverrideFlags = { patientRefused?: boolean; completedPriorCare?: boolean; notNeeded?: boolean };

export interface AttorneyUpdatePatient {
  id: string;
  fullName: string;
  dob?: string;
  dateOfLoss?: string;
  attorney?: string;
  matrix?: Record<string, string | undefined>;
  xrayReferrals?: unknown[];
  mriReferrals?: unknown[];
  specialistReferrals?: unknown[];
}

export interface AttorneyUpdateAppointment {
  patientId?: string;
  patientName?: string;
  date: string; // YYYY-MM-DD
  status: string;
  /** Used for the Discharge Date (a Discharge visit that was attended). */
  appointmentType?: string;
}

export interface AttorneyUpdateInput {
  patient: AttorneyUpdatePatient;
  /** This case's appointments (any extra rows for other patients are ignored). */
  appointments: AttorneyUpdateAppointment[];
  settings: AttorneyUpdateSettings;
  /** Case-level Patient Refused / No X-Ray boxes (Settings → follow-up overrides). */
  overrides?: { xray?: OverrideFlags; mriCt?: OverrideFlags; specialist?: OverrideFlags } | null;
  officeName?: string;
  /** YYYY-MM-DD */
  today: string;
}

export interface AttorneyUpdateEmail {
  subject: string;
  body: string;
  sentences: {
    lastAppointment: string;
    nextAppointment: string;
    xray: string;
    mri: string;
    specialist: string;
    dischargeDate: string;
    rbSent: string;
  };
}

/** MM/DD/YYYY from ISO or US dates; "" for anything that isn't a date. */
export function usDateOf(value: string | undefined): string {
  const s = (value ?? "").trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[2]}/${m[3]}/${m[1]}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(s);
  if (m) return `${m[1].padStart(2, "0")}/${m[2].padStart(2, "0")}/${m[3].length === 2 ? `20${m[3]}` : m[3]}`;
  return "";
}


function displayName(fullName: string): { first: string; last: string; full: string } {
  const raw = (fullName ?? "").trim();
  if (raw.includes(",")) {
    const [last = "", first = ""] = raw.split(",").map((s) => s.trim());
    return { first, last, full: [first, last].filter(Boolean).join(" ") };
  }
  const parts = raw.split(/\s+/).filter(Boolean);
  return { first: parts[0] ?? "", last: parts.slice(1).join(" "), full: raw };
}

const ATTENDED = /^(check in|check out|checked in|checked out)$/i;
const UPCOMING = /^(scheduled)$/i;

function nameKey(s: string | undefined) {
  return (s ?? "").toLowerCase().replace(/[^a-z]/g, "");
}

function appointmentsFor(patient: AttorneyUpdatePatient, list: AttorneyUpdateAppointment[]) {
  const key = nameKey(patient.fullName);
  return list.filter((a) => (a.patientId ? a.patientId === patient.id : nameKey(a.patientName) === key && !!key));
}

function regionLabel(e: ImagingEntry): string {
  const regions = Array.isArray(e.regions) ? e.regions.filter((r) => typeof r === "string" && r.trim()) : [];
  return regions
    .map((r) => {
      const side = e.lateralityByRegion?.[r];
      const s = side === "L" ? "Left " : side === "R" ? "Right " : side === "BL" ? "Bilateral " : "";
      return `${s}${r}`.trim();
    })
    .join(", ");
}

/** Plain-text bullet for the Outlook email: a tab, "• ", a Title-Case label, ": ", details. */
export const ATTORNEY_UPDATE_BULLET_INDENT = "\t";

function bullet(label: string, details: string): string {
  return `${ATTORNEY_UPDATE_BULLET_INDENT}• ${label}: ${details}`;
}

/** "completed 05/30/2026", "reviewed 06/01/2026" … only for dates that exist. */
function statusParts(parts: Array<[string, string]>): string {
  return parts.filter(([, d]) => d).map(([word, d]) => `${word} ${d}`).join(", ");
}

function imagingBullets(
  kind: "xray" | "mri",
  entries: ImagingEntry[],
  include: Record<AttorneyUpdateIncludeKey, boolean>,
  override: OverrideFlags | undefined,
  matrix: Record<string, string | undefined>,
): string {
  const onSched = kind === "xray" ? include.xrayScheduled : include.mriScheduled;
  const onDone = kind === "xray" ? include.xrayCompleted : include.mriCompleted;
  const onFac = kind === "xray" ? include.xrayFacility : include.mriFacility;
  if (!onSched && !onDone && !onFac) return "";
  if (override?.notNeeded) return "";

  let ours = entries.filter((e) => e && typeof e === "object" && !e.isPrior);
  // Older charts kept only the Case Flow dates on the patient row.
  if (!ours.length) {
    const legacy: ImagingEntry =
      kind === "xray"
        ? { sentDate: matrix.xraySent, doneDate: matrix.xrayDone, reportReceivedDate: matrix.xrayReceived, reportReviewedDate: matrix.xrayReviewed }
        : {
            sentDate: matrix.mriSent,
            scheduledDate: matrix.mriScheduled,
            doneDate: matrix.mriDone,
            reportReceivedDate: matrix.mriReceived,
            reportReviewedDate: matrix.mriReviewed,
          };
    if (usDateOf(legacy.sentDate) || usDateOf(legacy.scheduledDate) || usDateOf(legacy.doneDate)) ours = [legacy];
  }

  const caseRefused = Boolean(override?.patientRefused);
  const baseLabel = kind === "xray" ? "X-Ray" : "MRI";
  if (!ours.length) return caseRefused ? bullet(baseLabel, "Patient refused") : "";

  const many = ours.length > 1;
  return ours
    .map((e) => {
      const modality = kind === "mri" && e.modalityLabel === "CT" ? "CT" : baseLabel;
      const regions = many || kind === "mri" ? regionLabel(e) : "";
      const label = regions ? `${modality} (${regions})` : modality;
      const refused = Boolean(e.patientRefused) || caseRefused;
      const fac = onFac && !refused ? (e.center ?? "").trim() : "";
      const sched = onSched ? usDateOf(e.scheduledDate) : "";
      const done = onDone ? usDateOf(e.doneDate) : "";
      const received = onDone ? usDateOf(e.reportReceivedDate) : "";
      const reviewed = onDone ? usDateOf(e.reportReviewedDate) : "";
      const details: string[] = [];
      if (fac) details.push(fac);
      if (refused) details.push("Patient refused");
      else {
        if (sched && (!done || sched !== done)) details.push(`scheduled ${sched}`);
        const rest = statusParts([["completed", done], ["received", received], ["reviewed", reviewed]]);
        if (rest) details.push(rest);
        if (!sched && !rest) details.push("ordered");
      }
      return bullet(label, details.join(", "));
    })
    .join("\n");
}

function specialistBullets(
  entries: SpecialistEntry[],
  include: Record<AttorneyUpdateIncludeKey, boolean>,
  override: OverrideFlags | undefined,
  matrix: Record<string, string | undefined>,
): string {
  if (!include.specialistScheduled && !include.specialistCompleted && !include.specialistName) return "";
  if (override?.notNeeded) return "";
  let list = entries.filter((e) => e && typeof e === "object");
  if (!list.length) {
    const legacy: SpecialistEntry = { sentDate: matrix.specialistSent, scheduledDate: matrix.specialistScheduled };
    if (usDateOf(legacy.sentDate) || usDateOf(legacy.scheduledDate)) list = [legacy];
  }
  const caseRefused = Boolean(override?.patientRefused);
  if (!list.length) return caseRefused ? bullet("Specialist", "Patient refused") : "";
  return list
    .map((e) => {
      const name = include.specialistName ? (e.specialist ?? "").trim() : "";
      const sched = include.specialistScheduled ? usDateOf(e.scheduledDate) : "";
      const done = include.specialistCompleted ? usDateOf(e.completedDate) : "";
      const received = include.specialistCompleted ? usDateOf(e.reportReceivedDate) : "";
      const reviewed = include.specialistCompleted ? usDateOf(e.reportReviewedDate) : "";
      const refused = Boolean(e.patientRefused) || caseRefused;
      const details: string[] = [];
      if (name && !refused) details.push(name);
      if (refused) details.push("Patient refused");
      else {
        if (sched && (!done || sched !== done)) details.push(`scheduled ${sched}`);
        const rest = statusParts([["completed", done], ["received", received], ["reviewed", reviewed]]);
        if (rest) details.push(rest);
        if (!sched && !rest && !name) details.push("referred");
      }
      return bullet("Specialist", details.join(", "));
    })
    .join("\n");
}

const TOKEN_RE = /\{\{\s*([^{}]*?)\s*\}\}/g;
/** "{{OFFICE_NAME" with the closing braces missing (not followed by "}"). */
const UNCLOSED_TOKEN_RE = /\{\{\s*([A-Za-z_]+)(?![^{}]*\}\})/g;

/**
 * Fill {{TOKENS}}. A token with a typo, or one missing its closing braces,
 * never leaks braces into the email: if it clearly matches one known field,
 * that field's value is used; otherwise it is left out.
 */
export function renderAttorneyUpdateTemplate(template: string, values: Partial<Record<AttorneyUpdateField, string>>): string {
  return renderTokenTemplate(template, values);
}

/**
 * The ONE {{TOKEN}} filler, shared by the Attorney Update Email and Auto-Notes
 * (and anything else with chips). Works with any set of field names.
 */
export function renderTokenTemplate(template: string, values: Partial<Record<string, string>>): string {
  const known = values as Record<string, string | undefined>;
  const lookup = (rawKey: string): string => {
    const key = rawKey.trim().toUpperCase();
    if (key in known) return known[key] ?? "";
    const near = Object.keys(known).filter((k) => editDistance(k, key) <= 1);
    return near.length === 1 ? (known[near[0]] ?? "") : "";
  };
  const put = (value: string, before: string, after: string) => {
    if (!value.includes("• ")) return value;
    // A bullet block placed in the middle of a sentence goes on its own lines.
    const lead = before.trim() !== "" && !before.endsWith("\n") ? "\n" : "";
    const tail = after.trim() !== "" && !after.startsWith("\n") ? "\n" : "";
    return `${lead}${value}${tail}`;
  };
  const fill = (line: string) =>
    line
      .replace(TOKEN_RE, (m: string, key: string, offset: number, whole: string) => put(lookup(key), whole.slice(0, offset), whole.slice(offset + m.length)))
      .replace(UNCLOSED_TOKEN_RE, (m: string, key: string, offset: number, whole: string) => put(lookup(key), whole.slice(0, offset), whole.slice(offset + m.length)));
  // A template line that only held empty fields goes away; no runs of blank lines.
  const kept = template.split("\n").flatMap((line) => {
    const out = fill(line);
    return out.trim() === "" && (/\{\{/.test(line)) ? [] : [out];
  });
  const joined = kept.join("\n").replace(/\n{3,}/g, "\n\n");
  // Trim blank space, but keep a leading tab so a first-line bullet stays indented.
  return joined.replace(/^[ \r\n]+/, "").replace(/\s+$/, "");
}

function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return dp[a.length][b.length];
}

/** Broken fields in a template, for a plain warning under the editor. Never changes the template. */
export function findBrokenAttorneyUpdateTokens(template: string): string[] {
  return findBrokenTokens(template, attorneyUpdateFields);
}

/** Broken {{TOKENS}} for any chip set (shared by Auto-Notes). */
export function findBrokenTokens(template: string, fields: readonly string[]): string[] {
  const known = new Set<string>(fields);
  const out: string[] = [];
  const text = template ?? "";
  for (const m of text.matchAll(/\{\{\s*([^{}]*?)\s*\}\}/g)) {
    const key = m[1].trim().toUpperCase();
    if (!known.has(key)) out.push(m[0]);
  }
  for (const m of text.matchAll(UNCLOSED_TOKEN_RE)) out.push(`${m[0].trimEnd()} (missing }})`);
  return [...new Set(out)];
}

export function buildAttorneyUpdateEmail(input: AttorneyUpdateInput): AttorneyUpdateEmail {
  const { values, sentences } = buildAttorneyUpdateValues(input);
  const { settings } = input;
  return {
    subject: renderAttorneyUpdateTemplate(settings.subjectTemplate, values).replace(/\s*\(DOI \)/, "").replace(/\s+/g, " ").trim(),
    body: renderAttorneyUpdateTemplate(settings.bodyTemplate, values),
    sentences,
  };
}

/**
 * Every {{FIELD}} value for one case (All Updates, names, dates, each referral
 * line). The Attorney Update Email and the Attorney Email Templates both fill
 * their wording from this one map.
 */
export function buildAttorneyUpdateValues(input: AttorneyUpdateInput): {
  values: Record<AttorneyUpdateField, string>;
  sentences: AttorneyUpdateEmail["sentences"];
} {
  const { patient, settings, today } = input;
  const inc = settings.include;
  const matrix = (patient.matrix ?? {}) as Record<string, string | undefined>;

  const appts = appointmentsFor(patient, input.appointments ?? []);
  let last = "";
  let next = "";
  for (const a of appts) {
    const d = (a.date ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    if (d <= today && ATTENDED.test((a.status ?? "").trim()) && d > last) last = d;
    if (d >= today && UPCOMING.test((a.status ?? "").trim()) && (!next || d < next)) next = d;
  }
  const lastAppointment = inc.lastAppointment && last ? bullet("Last Appointment", usDateOf(last)) : "";
  const nextAppointment = inc.nextAppointment && next ? bullet("Next Appointment", usDateOf(next)) : "";

  const asList = <T,>(v: unknown) => (Array.isArray(v) ? (v as T[]) : []);
  const xray = imagingBullets("xray", asList<ImagingEntry>(patient.xrayReferrals), inc, input.overrides?.xray, matrix);
  const mri = imagingBullets("mri", asList<ImagingEntry>(patient.mriReferrals), inc, input.overrides?.mriCt, matrix);
  const specialist = specialistBullets(asList<SpecialistEntry>(patient.specialistReferrals), inc, input.overrides?.specialist, matrix);

  // Discharge Date: the same date the case page's Discharge box shows (a saved
  // date, otherwise the latest attended Discharge visit). Nothing is written.
  const discharge = patientDischargeInfo(patient, buildDischargeIndex(appts.map((a) => ({ patientId: a.patientId ?? "", patientName: a.patientName ?? "", appointmentType: a.appointmentType ?? "", status: a.status ?? "", date: a.date ?? "" }))), today).date;
  const dischargeDate = inc.dischargeDate && discharge ? bullet("Discharge Date", usDateOf(discharge)) : "";
  // Report & Bill Sent: the R&B Sent date in the case billing timing.
  const rb = usDateOf(matrix.rbSent);
  const rbSent = inc.rbSent && rb ? bullet("Report & Bill Sent", rb) : "";

  const caseUpdate = [lastAppointment, nextAppointment, xray, mri, specialist, dischargeDate, rbSent].filter(Boolean).join("\n");
  const values: Record<AttorneyUpdateField, string> = {
    CASE_UPDATE: caseUpdate,
    ...patientTokenValues(patient, input.officeName, today),
    LAST_APPOINTMENT: lastAppointment,
    NEXT_APPOINTMENT: nextAppointment,
    XRAY_UPDATE: xray,
    MRI_UPDATE: mri,
    SPECIALIST_UPDATE: specialist,
    DISCHARGE_DATE: dischargeDate,
    RB_SENT: rbSent,
  };
  return {
    values,
    sentences: { lastAppointment, nextAppointment, xray, mri, specialist, dischargeDate, rbSent },
  };
}

/** The patient / office fields every chip set shares (names, DOB, DOI, attorney, office, today). */
export function patientTokenValues(
  patient: Pick<AttorneyUpdatePatient, "fullName" | "dob" | "dateOfLoss" | "attorney">,
  officeName: string | undefined,
  today: string,
): Record<"FULL_NAME" | "FIRST_NAME" | "LAST_NAME" | "DOB" | "INJURY_DATE" | "ATTORNEY" | "OFFICE_NAME" | "TODAY", string> {
  const name = displayName(patient.fullName);
  return {
    FULL_NAME: name.full,
    FIRST_NAME: name.first,
    LAST_NAME: name.last,
    DOB: usDateOf(patient.dob),
    INJURY_DATE: usDateOf(patient.dateOfLoss),
    ATTORNEY: (patient.attorney ?? "").trim(),
    OFFICE_NAME: (officeName ?? "").trim(),
    TODAY: usDateOf(today),
  };
}

/** Active PI cases for the Settings list (not deleted, not cash). */
export function isActiveAttorneyCase(p: { caseStatus?: string; deleted?: boolean; isCashPatient?: boolean }): boolean {
  return !p.deleted && !p.isCashPatient && (p.caseStatus ?? "").trim().toLowerCase() === "active";
}
