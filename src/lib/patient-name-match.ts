/**
 * Shared name matching for patient search boxes and G.O.A.T.
 * All search boxes now use the same matcher: lowercase, strip punctuation,
 * collapse spaces, and every query word must appear, in any order.
 * Phone digits match ignoring formatting.
 */
import { matchesSearchQuery, searchQueryWords } from "@/lib/search-match";

export { matchesSearchQuery } from "@/lib/search-match";

/** @deprecated Use searchQueryWords. Kept so older tests can import it. */
export function searchWords(rawQuery: string): Array<{ word: string; whole: boolean }> {
  const words = searchQueryWords(rawQuery);
  return words.map((word) => ({ word, whole: false }));
}

/** True when every typed word is in the text, in any order. */
export function nameSearchMatches(text: string, rawQuery: string): boolean {
  return matchesSearchQuery(rawQuery, [text]);
}

/**
 * Patient List, Case List, and every other box that already imported this.
 * Same rules as matchesSearchQuery: split on spaces and punctuation, then
 * every word must hit the joined fields (name, and DOB / phone / case number
 * / attorney when that box searches them). A blank query matches every row.
 */
export function matchesPatientListQuery(query: string, fields: Array<string | null | undefined>): boolean {
  return matchesSearchQuery(query, fields);
}

/** Active cases first; the rest only when no active one matches (else behind "show inactive"). */
export function activeFirst<T>(list: T[], isActive: (x: T) => boolean): { shown: T[]; hidden: T[] } {
  const active = list.filter(isActive);
  if (!active.length) return { shown: list, hidden: [] };
  return { shown: active, hidden: list.filter((x) => !isActive(x)) };
}

export const isActiveCase = (status: string | undefined) => !status || status === "Active";
