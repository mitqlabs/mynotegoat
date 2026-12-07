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
  { key: "lastAppointment", group: "Appointments", label: "Last appointment date" },
  { key: "nextAppointment", group: "Appointments", label: "Next appointment date" },
  { key: "xrayScheduled", group: "X-Ray", label: "Scheduled date" },
  { key: "xrayCompleted", group: "X-Ray", label: "Completed date" },
  { key: "xrayFacility", group: "X-Ray", label: "Facility" },
  { key: "mriScheduled", group: "MRI", label: "Scheduled date" },
  { key: "mriCompleted", group: "MRI", label: "Completed date" },
  { key: "mriFacility", group: "MRI", label: "Facility" },
  { key: "specialistScheduled", group: "Specialist", label: "Scheduled date" },
  { key: "specialistCompleted", group: "Specialist", label: "Completed date" },
  { key: "specialistName", group: "Specialist", label: "Specialist referred to" },
] as const;

export type AttorneyUpdateIncludeKey = (typeof attorneyUpdateIncludeOptions)[number]["key"];

export interface AttorneyUpdateSettings {
  include: Record<AttorneyUpdateIncludeKey, boolean>;
  subjectTemplate: string;
  bodyTemplate: string;
}

export const attorneyUpdateFieldLabels = {
  CASE_UPDATE: "All update sentences",
  FULL_NAME: "Patient full name",
  FIRST_NAME: "Patient first name",
  LAST_NAME: "Patient last name",
  DOB: "Date of birth",
  INJURY_DATE: "Date of injury",
  ATTORNEY: "Attorney / firm",
  OFFICE_NAME: "Office name",
  TODAY: "Today's date",
  LAST_APPOINTMENT: "Last appointment sentence",
  NEXT_APPOINTMENT: "Next appointment sentence",
  XRAY_UPDATE: "X-Ray sentence",
  MRI_UPDATE: "MRI sentence",
  SPECIALIST_UPDATE: "Specialist sentence",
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
  patientRefused?: boolean;
  isPrior?: boolean;
};

type SpecialistEntry = {
  specialist?: string;
  sentDate?: string;
  scheduledDate?: string;
  completedDate?: string;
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

function isoOf(us: string): string {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(us);
  return m ? `${m[3]}-${m[1]}-${m[2]}` : "";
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

function joinSentences(list: string[]): string {
  return list.filter(Boolean).join(" ");
}

function imagingSentences(
  kind: "xray" | "mri",
  entries: ImagingEntry[],
  include: Record<AttorneyUpdateIncludeKey, boolean>,
  override: OverrideFlags | undefined,
  matrix: Record<string, string | undefined>,
  today: string,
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
        ? { sentDate: matrix.xraySent, doneDate: matrix.xrayDone }
        : { sentDate: matrix.mriSent, scheduledDate: matrix.mriScheduled, doneDate: matrix.mriDone };
    if (usDateOf(legacy.sentDate) || usDateOf(legacy.scheduledDate) || usDateOf(legacy.doneDate)) ours = [legacy];
  }

  const caseRefused = Boolean(override?.patientRefused);
  if (!ours.length) {
    return caseRefused ? (kind === "xray" ? "X-rays were recommended; patient refused." : "An MRI was recommended; patient refused.") : "";
  }

  const many = ours.length > 1;
  return joinSentences(
    ours.map((e) => {
      const modality = kind === "xray" ? "X-rays" : (e.modalityLabel === "CT" ? "CT" : "MRI");
      const plural = kind === "xray";
      const regions = regionLabel(e);
      const label = kind === "xray" ? (many && regions ? `${regions} X-rays` : "X-rays") : `The ${regions ? `${regions} ` : ""}${modality}`;
      const was = plural ? "were" : "was";
      const is = plural ? "are" : "is";
      const sched = onSched ? usDateOf(e.scheduledDate) : "";
      const done = onDone ? usDateOf(e.doneDate) : "";
      const fac = onFac ? (e.center ?? "").trim() : "";
      const refused = Boolean(e.patientRefused) || caseRefused;
      const at = fac ? ` at ${fac}` : "";
      let phrase = "";
      if (done && !refused) {
        phrase = sched && sched !== done ? `${was} scheduled for ${sched} and completed on ${done}${at}` : `${was} completed on ${done}${at}`;
      } else if (sched) {
        const future = isoOf(sched) >= today;
        phrase = `${future && !refused ? is : was} scheduled for ${sched}${at}`;
      } else if (fac) {
        phrase = `${was} sent to ${fac}`;
      } else if (usDateOf(e.sentDate) || refused || (e.doneDate && !onDone) || (e.scheduledDate && !onSched)) {
        phrase = `${was} ordered`;
      }
      if (!phrase) return "";
      return refused ? `${label} ${phrase}; patient refused.` : `${label} ${phrase}.`;
    }),
  );
}

function specialistSentences(
  entries: SpecialistEntry[],
  include: Record<AttorneyUpdateIncludeKey, boolean>,
  override: OverrideFlags | undefined,
  matrix: Record<string, string | undefined>,
  today: string,
): string {
  if (!include.specialistScheduled && !include.specialistCompleted && !include.specialistName) return "";
  if (override?.notNeeded) return "";
  let list = entries.filter((e) => e && typeof e === "object");
  if (!list.length) {
    const legacy: SpecialistEntry = { sentDate: matrix.specialistSent, scheduledDate: matrix.specialistScheduled };
    if (usDateOf(legacy.sentDate) || usDateOf(legacy.scheduledDate)) list = [legacy];
  }
  const caseRefused = Boolean(override?.patientRefused);
  if (!list.length) return caseRefused ? "A specialist referral was recommended; patient refused." : "";
  return joinSentences(
    list.map((e) => {
      const name = include.specialistName ? (e.specialist ?? "").trim() : "";
      const sched = include.specialistScheduled ? usDateOf(e.scheduledDate) : "";
      const done = include.specialistCompleted ? usDateOf(e.completedDate) : "";
      const refused = Boolean(e.patientRefused) || caseRefused;
      const lead = `The patient was referred to ${name || "a specialist"}`;
      let tail = "";
      if (done && !refused) tail = sched && sched !== done ? `; the visit was scheduled for ${sched} and completed on ${done}` : `; the visit was completed on ${done}`;
      else if (sched) tail = `; the visit ${isoOf(sched) >= today && !refused ? "is" : "was"} scheduled for ${sched}`;
      const hasAny = name || sched || done || usDateOf(e.sentDate) || refused || e.scheduledDate || e.completedDate;
      if (!hasAny) return "";
      return refused ? `${lead}${tail}; patient refused.` : `${lead}${tail}.`;
    }),
  );
}

export function renderAttorneyUpdateTemplate(template: string, values: Partial<Record<AttorneyUpdateField, string>>): string {
  const fill = (line: string) => line.replace(/\{\{\s*([A-Z_]+)\s*\}\}/g, (_, key: string) => (values as Record<string, string | undefined>)[key] ?? "");
  // A template line that only held empty fields goes away; no runs of blank lines.
  const kept = template.split("\n").flatMap((line) => {
    const out = fill(line);
    return out.trim() === "" && /\{\{\s*[A-Z_]+\s*\}\}/.test(line) ? [] : [out];
  });
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function buildAttorneyUpdateEmail(input: AttorneyUpdateInput): AttorneyUpdateEmail {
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
  const lastAppointment = inc.lastAppointment && last ? `The patient was last seen on ${usDateOf(last)}.` : "";
  const nextAppointment = inc.nextAppointment && next ? `The next appointment is scheduled for ${usDateOf(next)}.` : "";

  const asList = <T,>(v: unknown) => (Array.isArray(v) ? (v as T[]) : []);
  const xray = imagingSentences("xray", asList<ImagingEntry>(patient.xrayReferrals), inc, input.overrides?.xray, matrix, today);
  const mri = imagingSentences("mri", asList<ImagingEntry>(patient.mriReferrals), inc, input.overrides?.mriCt, matrix, today);
  const specialist = specialistSentences(asList<SpecialistEntry>(patient.specialistReferrals), inc, input.overrides?.specialist, matrix, today);

  const name = displayName(patient.fullName);
  const caseUpdate = [joinSentences([lastAppointment, nextAppointment]), xray, mri, specialist].filter(Boolean).join("\n\n");
  const values: Record<AttorneyUpdateField, string> = {
    CASE_UPDATE: caseUpdate,
    FULL_NAME: name.full,
    FIRST_NAME: name.first,
    LAST_NAME: name.last,
    DOB: usDateOf(patient.dob),
    INJURY_DATE: usDateOf(patient.dateOfLoss),
    ATTORNEY: (patient.attorney ?? "").trim(),
    OFFICE_NAME: (input.officeName ?? "").trim(),
    TODAY: usDateOf(today),
    LAST_APPOINTMENT: lastAppointment,
    NEXT_APPOINTMENT: nextAppointment,
    XRAY_UPDATE: xray,
    MRI_UPDATE: mri,
    SPECIALIST_UPDATE: specialist,
  };
  return {
    subject: renderAttorneyUpdateTemplate(settings.subjectTemplate, values).replace(/\s*\(DOI \)/, "").replace(/\s+/g, " ").trim(),
    body: renderAttorneyUpdateTemplate(settings.bodyTemplate, values),
    sentences: { lastAppointment, nextAppointment, xray, mri, specialist },
  };
}

/** Active PI cases for the Settings list (not deleted, not cash). */
export function isActiveAttorneyCase(p: { caseStatus?: string; deleted?: boolean; isCashPatient?: boolean }): boolean {
  return !p.deleted && !p.isCashPatient && (p.caseStatus ?? "").trim().toLowerCase() === "active";
}
