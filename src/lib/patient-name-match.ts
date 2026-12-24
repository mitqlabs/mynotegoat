/**
 * Shared name matching for every patient search box and the G.O.A.T. patient picker.
 *
 * Each typed word must match the START of a searchable word (last, first, middle
 * or nickname; words are split on spaces, commas, hyphens and other punctuation),
 * and different typed words must match DIFFERENT searchable words. So
 * "martirosyan art" finds only "Martirosyan, Artur": "art" is inside
 * "Martirosyan" but does not start it. Order and case do not matter.
 * Phone, DOB and case number keep the old rules: a typed number also matches
 * inside the row's digits ignoring formatting (7472965447 finds 747-296-5447),
 * and a mixed word like "ts020326" matches inside the row with punctuation removed.
 * A blank query matches every row.
 */
import { normalizeSearchText, searchDigits, searchQueryWords } from "@/lib/search-match";

export { matchesSearchQuery } from "@/lib/search-match";

/** @deprecated Use searchQueryWords. Kept so older tests can import it. */
export function searchWords(rawQuery: string): Array<{ word: string; whole: boolean }> {
  const words = searchQueryWords(rawQuery);
  return words.map((word) => ({ word, whole: false }));
}

const SEPARATORS = /[^a-z0-9]+/g;

/** A typed word that is only digits, ignoring punctuation: "555-0199", "11/02/1988", "#1031". */
const isNumberWord = (word: string) => /^[\d\W]+$/.test(word) && /\d/.test(word);

function patientSearchMatches(query: string, fields: Array<string | null | undefined>): boolean {
  const words = searchQueryWords(query);
  if (!words.length) return true;
  const present = fields.map((field) => field ?? "").filter(Boolean);
  const tokens = present.flatMap((field) => normalizeSearchText(field).split(" ").filter(Boolean));
  // Each field on its own, punctuation removed, so "ts020326" finds "TS-020326-3" but nothing spans two fields.
  const compacts = present.map((field) => field.toLowerCase().replace(SEPARATORS, ""));
  const fieldDigits = present.map(searchDigits);

  // Slots a typed word can claim: one per searchable word, plus one "digits" slot per field for
  // number words (phone / DOB / case number contain), plus one "compact" slot per field for mixed words.
  const digitBase = tokens.length;
  const compactBase = digitBase + present.length;
  const candidates = words.map((word) => {
    const slots: number[] = [];
    tokens.forEach((token, i) => {
      if (token.startsWith(word)) slots.push(i);
    });
    if (isNumberWord(word)) {
      const d = searchDigits(word);
      fieldDigits.forEach((fd, i) => {
        if (d && fd.includes(d)) slots.push(digitBase + i);
      });
    } else if (/\d/.test(word)) {
      compacts.forEach((c, i) => {
        if (c.includes(word)) slots.push(compactBase + i);
      });
    }
    return slots;
  });

  // Maximum bipartite matching (Kuhn's algorithm): every typed word gets its own slot.
  const slotOwner = new Map<number, number>();
  const assign = (w: number, seen: Set<number>): boolean => {
    for (const slot of candidates[w]) {
      if (seen.has(slot)) continue;
      seen.add(slot);
      const owner = slotOwner.get(slot);
      if (owner === undefined || assign(owner, seen)) {
        slotOwner.set(slot, w);
        return true;
      }
    }
    return false;
  };
  return words.every((_, w) => assign(w, new Set<number>()));
}

/** True when every typed word starts a different word of the text. */
export function nameSearchMatches(text: string, rawQuery: string): boolean {
  return patientSearchMatches(rawQuery, [text]);
}

/**
 * Patient List, Case List, and every other patient search box and picker.
 * Same rules as nameSearchMatches, over the fields that box searches (name,
 * and DOB / phone / case number / attorney when that box searches them).
 */
export function matchesPatientListQuery(query: string, fields: Array<string | null | undefined>): boolean {
  return patientSearchMatches(query, fields);
}

/** Active cases first; the rest only when no active one matches (else behind "show inactive"). */
export function activeFirst<T>(list: T[], isActive: (x: T) => boolean): { shown: T[]; hidden: T[] } {
  const active = list.filter(isActive);
  if (!active.length) return { shown: list, hidden: [] };
  return { shown: active, hidden: list.filter((x) => !isActive(x)) };
}

export const isActiveCase = (status: string | undefined) => !status || status === "Active";

/**
 * Related Cases search on the patient page: list only active cases (Mike, 12/16:
 * "these i want ONLY ACTIVE CASES for now"). Set to false to list every case again.
 * Active = case status Active or no status, the same as the Patients list / broadcasts.
 */
export const RELATED_CASES_ACTIVE_ONLY = true;

export function isRelatedCaseSearchable(status: string | undefined | null): boolean {
  if (!RELATED_CASES_ACTIVE_ONLY) return true;
  const s = (status ?? "").trim().toLowerCase();
  return s === "" || s === "active";
}

/** Discharged = case status "Discharged" (trimmed, any capitalization). */
export function isDischargedCaseStatus(status: string | undefined | null): boolean {
  return (status ?? "").trim().toLowerCase() === "discharged";
}

/**
 * Related Cases search with the "Discharged Only" checkbox (Mike, 12/24).
 * Unchecked (default): exactly isRelatedCaseSearchable, i.e. active cases only.
 * Checked: ONLY discharged cases (never active ones).
 */
export function isRelatedCaseSearchableFor(status: string | undefined | null, dischargedOnly: boolean): boolean {
  if (dischargedOnly) return isDischargedCaseStatus(status);
  return isRelatedCaseSearchable(status);
}
