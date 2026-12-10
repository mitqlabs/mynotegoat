/**
 * Who is still on the New Patient Intake list. This is decided when the
 * screen is drawn. Nothing on the patient row is rewritten to move them.
 *
 * A personal-injury patient stays in New Patient Intake, with or without a
 * case (attorney, date of injury), until they have been SEEN:
 *   - a New Patient visit is Checked In or Checked Out, or
 *   - any other appointment is Checked In or Checked Out.
 *
 * Guards so old charts do not flood the list:
 *   - No New Patient visit on the schedule, and a saved Initial Exam date
 *     before today: they were seen before scheduling existed. Done.
 *   - A New Patient visit that is still only Scheduled, but dated more than
 *     90 days ago: a leftover from an old import, not a new patient. Done.
 *
 * Cash patients stay on the Patient List. Deleted charts are on neither list.
 */

import { isNewPatientAppointmentType } from "@/lib/initial-exam-date";
import { localTodayIso, nameKeys, normalizeName } from "@/lib/discharge-date";
import { toUsDateCanonical } from "@/lib/follow-up-queue";
import { to12hLabel } from "@/lib/time-12h";
/** No date of injury. The New Patient list does not use this. */
export function lacksCaseInfo(patient: {
  isCashPatient?: boolean;
  dateOfLoss?: string;
  deleted?: boolean;
}): boolean {
  if (patient.deleted || patient.isCashPatient) return false;
  return !(patient.dateOfLoss ?? "").trim();
}

/** True when the attorney box has a name. Self counts. Blank does not. */
export function attorneyInfoIsSet(attorney: string | null | undefined): boolean {
  return Boolean((attorney ?? "").trim());
}

export type NewPatientIntakeVisit = {
  patientId?: string;
  patientName?: string;
  appointmentType?: string;
  status?: string;
  date?: string;
  /** 24h "HH:MM", or "" for a no-time visit. */
  startTime?: string;
};

type IntakePatient = {
  id?: string;
  fullName?: string;
  attorney?: string | null;
  isCashPatient?: boolean;
  deleted?: boolean;
  /** Kept so older rows still type-check. The list does not read this. */
  dateOfLoss?: string;
  /** Kept so older rows still type-check. The list does not read this. */
  onPatientList?: boolean;
  matrix?: { initialExam?: string };
};

type VisitLite = { appointmentType: string; status: string; date: string; startTime: string };

/** Every schedule visit per patient (by id, or by name when the visit has no id). */
export type NewPatientIntakeIndex = {
  byId: Map<string, VisitLite[]>;
  byName: Map<string, VisitLite[]>;
};

/** A New Patient visit still only Scheduled this many days ago or more is an old leftover. */
export const STALE_NEW_PATIENT_VISIT_DAYS = 90;

const CHECKED_IN_OR_LATER = /^(check(ed)?[\s-]?in|check(ed)?[\s-]?out|seen|complete[d]?)$/;
const NOT_A_VISIT = /^(cancell?ed|cancel|no[\s-]?show)$/;

/** YYYY-MM-DD / M/D/YYYY / M/D/YY → YYYY-MM-DD, or "" (including 0000-00-00 leftovers). */
function toIso(value: string): string {
  const t = (value ?? "").trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (m) return m[1] === "0000" ? "" : `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})(?!\d)/.exec(t);
  if (m) {
    const year = m[3].length === 2 ? `20${m[3]}` : m[3];
    return `${year}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  }
  return "";
}

function shiftDays(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

function push(map: Map<string, VisitLite[]>, key: string, value: VisitLite) {
  const list = map.get(key) ?? [];
  list.push(value);
  map.set(key, list);
}

/** Index every schedule visit once per page. Pass the full schedule, not the Initial Exam index. */
export function buildNewPatientIntakeIndex(visits: NewPatientIntakeVisit[]): NewPatientIntakeIndex {
  const byId = new Map<string, VisitLite[]>();
  const byName = new Map<string, VisitLite[]>();
  for (const visit of visits ?? []) {
    const entry = {
      appointmentType: visit.appointmentType ?? "",
      status: visit.status ?? "",
      date: visit.date ?? "",
      startTime: visit.startTime ?? "",
    };
    if (visit.patientId) push(byId, visit.patientId, entry);
    else {
      const key = normalizeName(visit.patientName ?? "");
      if (key) push(byName, key, entry);
    }
  }
  return { byId, byName };
}

function visitsFor(patient: IntakePatient, index: NewPatientIntakeIndex): VisitLite[] {
  const list = [...(index.byId.get(patient.id ?? "") ?? [])];
  if (index.byName.size) {
    for (const key of nameKeys(patient.fullName ?? "")) list.push(...(index.byName.get(key) ?? []));
  }
  return list;
}

/**
 * True while this chart belongs in New Patient Intake (above the Patient List).
 * Pass the full schedule (or an index built with buildNewPatientIntakeIndex)
 * so a checked-in visit of any type counts as seen.
 */
export function isInNewPatientIntake(
  patient: IntakePatient,
  visits: NewPatientIntakeVisit[] | NewPatientIntakeIndex = [],
  todayIso: string = localTodayIso(),
): boolean {
  if (patient.deleted || patient.isCashPatient) return false;
  const index = Array.isArray(visits) ? buildNewPatientIntakeIndex(visits) : visits;
  const own = visitsFor(patient, index);

  let openNewPatientVisit = false;
  let recentOpenNewPatientVisit = false;
  const staleBefore = shiftDays(todayIso, -STALE_NEW_PATIENT_VISIT_DAYS);
  for (const visit of own) {
    const status = visit.status.trim().toLowerCase();
    if (CHECKED_IN_OR_LATER.test(status)) return false; // seen
    if (!isNewPatientAppointmentType(visit.appointmentType)) continue;
    if (NOT_A_VISIT.test(status)) continue;
    const iso = toIso(visit.date);
    if (!iso) continue; // undated leftover, not a real booked visit
    openNewPatientVisit = true;
    if (iso >= staleBefore) recentOpenNewPatientVisit = true;
  }

  if (openNewPatientVisit) return recentOpenNewPatientVisit;
  const manual = toIso(patient.matrix?.initialExam ?? "");
  if (manual && manual < todayIso) return false; // seen before scheduling existed
  return true;
}

/**
 * The scheduled New Patient visit to show on a New Patient Intake row:
 * the earliest New Patient appointment that is not Canceled / No Show and has
 * a real date. Returns null when there is none.
 */
function scheduledNewPatientVisit(patient: IntakePatient, index: NewPatientIntakeIndex): { date: string; time: string } | null {
  let best: { date: string; time: string } | null = null;
  for (const visit of visitsFor(patient, index)) {
    if (!isNewPatientAppointmentType(visit.appointmentType)) continue;
    if (NOT_A_VISIT.test(visit.status.trim().toLowerCase())) continue;
    const iso = toIso(visit.date);
    if (!iso) continue;
    const time = (visit.startTime ?? "").trim();
    if (!best || iso < best.date || (iso === best.date && !best.time && time)) best = { date: iso, time };
  }
  return best;
}

/**
 * The date (and time, when known) shown on a New Patient Intake row:
 * "MM/DD/YYYY" or "MM/DD/YYYY · 1:00 PM". The scheduled New Patient visit
 * wins; otherwise the saved Initial Exam date; otherwise "" (show nothing).
 */
export function intakeScheduledLabel(
  patient: IntakePatient,
  visits: NewPatientIntakeVisit[] | NewPatientIntakeIndex = [],
): string {
  const index = Array.isArray(visits) ? buildNewPatientIntakeIndex(visits) : visits;
  const visit = scheduledNewPatientVisit(patient, index);
  if (visit) {
    const date = toUsDateCanonical(visit.date);
    const time = visit.time ? to12hLabel(visit.time) : "";
    return time ? `${date} · ${time}` : date;
  }
  const manual = toIso(patient.matrix?.initialExam ?? "");
  return manual ? toUsDateCanonical(manual) : "";
}

/**
 * Why Delete is unavailable, or null when this intake chart can be removed
 * for good. Leaving the New Patient list, notes, and appointments each block it.
 */
export function intakeDeleteReason(input: {
  inIntake: boolean;
  hasNotes: boolean;
  appointmentCount: number;
}): string | null {
  if (!input.inIntake) return "Only a patient still on the New Patient list can be deleted here.";
  const notes = input.hasNotes;
  const appointments = input.appointmentCount > 0;
  if (notes && appointments) return "This patient has notes and appointments.";
  if (notes) return "This patient has notes.";
  if (appointments) return "This patient has appointments.";
  return null;
}
