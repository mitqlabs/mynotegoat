/**
 * Shared search matching for every search box in the app.
 *
 * A row matches when every query word appears in its searchable text, in any
 * order. Text is lowercased, punctuation (commas, periods, hyphens, and the
 * like) is treated as a separator, and spaces are collapsed. Phone numbers
 * also match by digits alone, so 7472965447 finds 747-296-5447.
 * A blank query matches every row.
 */

/** Letters and digits stay; everything else is a word break. */
const SEARCH_SEPARATORS = /[^a-z0-9]+/g;

export function normalizeSearchText(value: string): string {
  return value.toLowerCase().replace(SEARCH_SEPARATORS, " ").replace(/\s+/g, " ").trim();
}

export function searchDigits(value: string): string {
  return value.replace(/\D/g, "");
}

export function searchQueryWords(query: string): string[] {
  return normalizeSearchText(query).split(" ").filter(Boolean);
}

export function matchesSearchQuery(query: string, fields: Array<string | null | undefined>): boolean {
  const words = searchQueryWords(query);
  if (!words.length) return true;
  const joined = fields.map((field) => field ?? "").join(" ");
  const haystack = normalizeSearchText(joined);
  const compact = joined.toLowerCase().replace(SEARCH_SEPARATORS, "");
  const digits = searchDigits(joined);
  return words.every((word) => {
    if (haystack.includes(word) || compact.includes(word)) return true;
    const wordDigits = searchDigits(word);
    return Boolean(wordDigits) && digits.includes(wordDigits);
  });
}
