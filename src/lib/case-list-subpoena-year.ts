/**
 * Case List: picking any subpoena-related Case Status switches the
 * Initial Exam Year filter to "ALL" (All years), because subpoenas are
 * usually for cases from a year or two earlier and the list otherwise
 * opens on the current year, hiding them.
 *
 * This only runs at the moment a status is picked, so a Year chosen by
 * hand afterwards while staying on that subpoena status is kept.
 */

/** Sentinel the Year filter uses for "All years". */
export const CASE_LIST_ALL_YEARS = "ALL";

type StatusLike = { name: string; label?: string };

/** True when the status (stored name or its display label) mentions "subpoena". */
export function isSubpoenaCaseStatus(
  status: string | null | undefined,
  statuses: ReadonlyArray<StatusLike> = [],
): boolean {
  const value = (status ?? "").trim();
  if (!value || value.toUpperCase() === "ALL") return false;
  if (/subpoena/i.test(value)) return true;
  const key = value.toLowerCase();
  const match = statuses.find((s) => s.name.trim().toLowerCase() === key);
  return Boolean(match?.label && /subpoena/i.test(match.label));
}

/**
 * Year to use right after the user picks `nextStatus`.
 * Subpoena status -> "ALL"; any other status -> the current Year unchanged.
 */
export function yearForSelectedStatus(
  nextStatus: string,
  currentYear: string,
  statuses: ReadonlyArray<StatusLike> = [],
): string {
  return isSubpoenaCaseStatus(nextStatus, statuses) ? CASE_LIST_ALL_YEARS : currentYear;
}
