/**
 * Patient List sort: A-Z, Z-A, or Recent. Recent puts the patient whose
 * latest Initial Exam is newest first. Patients with no Initial Exam date go
 * to the bottom, A-Z. Display only. Nothing is written to a patient.
 */
export type PatientListSortMode = "az" | "za" | "recent";

export const PATIENT_LIST_SORT_MODES: readonly PatientListSortMode[] = ["recent", "az", "za"];
export const DEFAULT_PATIENT_LIST_SORT_MODE: PatientListSortMode = "recent";
/** Under the "notegoat.sort." prefix the cloud key registry already syncs per user. */
export const PATIENT_LIST_SORT_MODE_KEY = "notegoat.sort.patient-list";

export function parsePatientListSortMode(raw: string | null | undefined): PatientListSortMode | null {
  return raw === "az" || raw === "za" || raw === "recent" ? raw : null;
}

/** The newest YYYY-MM-DD in the list, or "" when none is a real date. */
export function latestIsoDate(dates: readonly (string | undefined | null)[]): string {
  let best = "";
  for (const value of dates) {
    const iso = (value ?? "").trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso) && iso > best) best = iso;
  }
  return best;
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

export function sortPatientListRows<T extends { name: string; latestInitialExam?: string }>(
  rows: readonly T[],
  mode: PatientListSortMode,
): T[] {
  const copy = [...rows];
  if (mode === "az") return copy.sort(byName);
  if (mode === "za") return copy.sort((a, b) => byName(b, a));
  return copy.sort((a, b) => {
    const left = a.latestInitialExam ?? "";
    const right = b.latestInitialExam ?? "";
    if (left && right) return left === right ? byName(a, b) : left < right ? 1 : -1;
    if (left) return -1;
    if (right) return 1;
    return byName(a, b);
  });
}
