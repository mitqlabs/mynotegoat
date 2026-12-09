/**
 * Live patient name for display.
 *
 * Encounters and appointments keep a copy of the patient's name from the day
 * they were made (encounter_notes.patient_name / schedule_appointments.patient_name).
 * If the patient's name is corrected later on the patient file, that copy goes
 * stale (e.g. the encounter header said "Danielyan, Nikolai" while the patient
 * file said "Danielyan, Nikolay").
 *
 * Screens should SHOW the name on the live patient record, and only fall back
 * to the stored copy when the patient record is missing. This is display-only:
 * nothing here writes or rewrites stored rows.
 */

export type PatientNameLookup = { id: string; fullName?: string | null };

/** Live name from the patient record, else the stored copy, else "". */
export function livePatientName(
  patientId: string | null | undefined,
  storedName: string | null | undefined,
  patientList: ReadonlyArray<PatientNameLookup>,
): string {
  const id = (patientId ?? "").trim();
  if (id) {
    const live = patientList.find((entry) => entry.id === id)?.fullName;
    if (typeof live === "string" && live.trim()) return live.trim();
  }
  return (storedName ?? "").trim();
}
