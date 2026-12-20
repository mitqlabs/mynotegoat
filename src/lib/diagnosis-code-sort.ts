/**
 * Shared order for diagnosis codes listed inside a Diagnosis Code folder
 * or a Diagnosis Bundle: S codes first, then M codes, then every other
 * code (G, R, V, ...). Within each group, codes sort naturally
 * (case-insensitive, numbers compared as numbers).
 *
 * Library/display order only. The patient-level diagnosis list
 * (casemate.patient-diagnoses.v1) keeps its own drag order, and the
 * G.O.A.T.+ rules keep V43.52XA / V43.62XA #1 and G44.309 #2.
 */

const NATURAL: Intl.CollatorOptions = { numeric: true, sensitivity: "base" };

function groupRank(code: string): number {
  const c = (code ?? "").trim().toUpperCase();
  if (c.startsWith("S")) return 0;
  if (c.startsWith("M")) return 1;
  return 2;
}

/** Comparator: S codes, then M codes, then all others; natural order inside each group. */
export function compareDiagnosisCodesSThenM(a: string, b: string): number {
  const byGroup = groupRank(a) - groupRank(b);
  if (byGroup !== 0) return byGroup;
  return (a ?? "").trim().localeCompare((b ?? "").trim(), undefined, NATURAL);
}

/** New array of entries with a `code` field, sorted S, then M, then others. */
export function sortDiagnosisEntriesSThenM<T extends { code: string }>(entries: readonly T[]): T[] {
  return [...entries].sort((a, b) => compareDiagnosisCodesSThenM(a.code, b.code));
}

/**
 * New array of bundle diagnosis ids ordered by their code (S, then M, then
 * others). Ids that no longer match a library code keep their relative
 * order at the end.
 */
export function sortBundleDiagnosisIdsSThenM(
  ids: readonly string[],
  diagnoses: readonly { id: string; code: string }[],
): string[] {
  const codeById = new Map(diagnoses.map((d) => [d.id, d.code] as const));
  const known = ids.filter((id) => codeById.has(id));
  const unknown = ids.filter((id) => !codeById.has(id));
  known.sort((a, b) => compareDiagnosisCodesSThenM(codeById.get(a) ?? "", codeById.get(b) ?? ""));
  return [...known, ...unknown];
}
