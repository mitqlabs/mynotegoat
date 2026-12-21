/**
 * Patient profile folders use the id "pf-" + case id (e.g. pf-PT-123-456 is the
 * profile of case PT-123-456). Appointments / encounters should always carry the
 * case id, but any row that was ever saved with the profile id must still count
 * as that case's row, so the case page (/patients/PT-...) shows it.
 */

const PROFILE_PREFIX = "pf-";

/** "pf-PT-123" -> "PT-123"; anything else unchanged (trimmed). */
export function caseIdForPatientRef(id: string | null | undefined): string {
  const value = (id ?? "").trim();
  return value.startsWith(PROFILE_PREFIX) ? value.slice(PROFILE_PREFIX.length) : value;
}

/** The profile-folder id for a case id ("PT-123" -> "pf-PT-123"). */
export function profileIdForCase(caseId: string): string {
  return `${PROFILE_PREFIX}${caseIdForPatientRef(caseId)}`;
}

/** True when a row's patient id names this case, either directly or as its pf- profile id. */
export function patientRefMatchesCase(rowPatientId: string | null | undefined, caseId: string | null | undefined): boolean {
  const row = caseIdForPatientRef(rowPatientId);
  const target = caseIdForPatientRef(caseId);
  return Boolean(row) && Boolean(target) && row === target;
}

type ApptLite = { patientId?: string; date: string; status: string };

/**
 * The patient's live (not canceled / no-show) appointment on an ISO date, if any.
 * Used by + Case so an Initial Exam date that is already booked for this patient
 * never gets a second New Patient visit.
 */
export function findPatientAppointmentOnDate<T extends ApptLite>(
  appointments: readonly T[],
  caseId: string,
  isoDate: string,
): T | undefined {
  if (!isoDate) return undefined;
  return appointments.find((entry) => {
    if (!patientRefMatchesCase(entry.patientId, caseId)) return false;
    if (entry.date !== isoDate) return false;
    const status = (entry.status ?? "").trim().toLowerCase();
    return status !== "canceled" && status !== "cancelled" && status !== "no show";
  });
}

/**
 * Rows saved under this case's profile id (pf-<caseId>) that should be moved to
 * the case id. Returns the ids of rows that need relinking.
 */
export function profileLinkedRowIds<T extends { id: string; patientId?: string }>(
  rows: readonly T[],
  caseId: string,
): string[] {
  const target = caseIdForPatientRef(caseId);
  if (!target) return [];
  const profile = `${PROFILE_PREFIX}${target}`;
  return rows.filter((row) => (row.patientId ?? "").trim() === profile).map((row) => row.id);
}
