/**
 * Medication Names type-ahead (pure, no browser / network).
 *
 * Two sources feed the suggestions:
 *   1. The bundled common-medications list (public/medications/rxterms-names.json,
 *      built by scripts/build-medications.mjs from the NIH RxTerms release).
 *   2. Medication names this office already typed in earlier notes (read from the
 *      saved macro answers; nothing new is stored).
 * Free text is always allowed: suggestions only help, they never restrict.
 * Several medications in one box are separated by commas, semicolons or new lines.
 */

export const MEDICATION_ASSET = "/medications/rxterms-names.json";

/** Macro questions / form questions whose label asks for medications get the type-ahead. */
const MEDICATION_LABEL = /\b(medications?|medicines?|meds?|prescriptions?|prescribed|rx)\b|medicament/i;
export function isMedicationLabel(label: string): boolean {
  return MEDICATION_LABEL.test(label ?? "");
}

export type MedicationSuggestion = { name: string; source: "office" | "list" };

const SEPARATOR = /[,;\n]/;

export interface ActiveToken {
  /** Where the medication being typed starts (after any leading spaces). */
  start: number;
  end: number;
  text: string;
}

/** The medication the caret is in: the text between the nearest separators. */
export function activeToken(value: string, caret: number): ActiveToken {
  const at = Math.max(0, Math.min(caret, value.length));
  let start = at;
  while (start > 0 && !SEPARATOR.test(value[start - 1])) start--;
  let end = at;
  while (end < value.length && !SEPARATOR.test(value[end])) end++;
  let lead = start;
  while (lead < end && /\s/.test(value[lead])) lead++;
  // "Yes - ibu": the answer to the yes / no part is not part of the name.
  const answer = /^(yes|no)\s*[-–:]\s*/i.exec(value.slice(lead, end));
  if (answer) lead += answer[0].length;
  const text = value.slice(lead, end).trimEnd();
  // A bare "Yes" / "No" is the yes / no answer, not a half-typed name.
  return { start: lead, end, text: /^(yes|no)$/i.test(text) ? "" : text };
}

/** Names already in the box (other than the one being typed), lower-cased. */
export function namesAlreadyEntered(value: string, token: ActiveToken): Set<string> {
  const rest = value.slice(0, token.start) + "," + value.slice(token.end);
  return new Set(
    rest
      .split(SEPARATOR)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}

/** Put a picked name in place of the half-typed one. A comma and space follow it when it was the last. */
export function applyMedication(value: string, token: ActiveToken, name: string): { value: string; caret: number } {
  const atEnd = token.end >= value.length;
  const tail = atEnd ? ", " : "";
  const next = value.slice(0, token.start) + name + tail + value.slice(token.end);
  return { value: next, caret: token.start + name.length + tail.length };
}

/** A trailing comma left by a pick is tidied away when the box loses focus. */
export function tidyMedicationValue(value: string): string {
  return /[\s,;]+$/.test(value) ? value.replace(/[\s,;]+$/, "") : value;
}

/**
 * Best matches first: names starting with what was typed, then names with a word
 * that starts with it, then (3+ letters) names containing it. This office's own
 * names beat the bundled list within each group. Never suggests what is already in the box.
 */
export function suggestMedications(
  query: string,
  sources: { office?: readonly string[]; list?: readonly string[]; exclude?: ReadonlySet<string> },
  limit = 8,
): MedicationSuggestion[] {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  const buckets: MedicationSuggestion[][] = [[], [], [], [], [], []];
  const seen = new Set<string>();
  const place = (name: string, source: "office" | "list") => {
    const lower = name.toLowerCase();
    if (seen.has(lower) || sources.exclude?.has(lower)) return;
    let group = -1;
    if (lower.startsWith(q)) group = source === "office" ? 0 : 1;
    else if (lower.split(/[\s/(),-]+/).some((w) => w.startsWith(q))) group = source === "office" ? 2 : 3;
    else if (q.length >= 3 && lower.includes(q)) group = source === "office" ? 4 : 5;
    if (group < 0) return;
    // Only the first `limit` of each group can ever be shown.
    if (buckets[group].length >= limit) return;
    buckets[group].push({ name, source });
  };
  for (const n of sources.office ?? []) place(n, "office");
  // The same name in both sources shows once, tagged as this office's.
  const officeLower = new Set((sources.office ?? []).map((n) => n.toLowerCase()));
  for (const n of sources.list ?? []) if (!officeLower.has(n.toLowerCase())) place(n, "list");
  const out: MedicationSuggestion[] = [];
  for (const b of buckets) for (const s of b) {
    if (out.length < limit && !out.some((o) => o.name.toLowerCase() === s.name.toLowerCase())) out.push(s);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Names this office already entered (read from saved macro answers)
// ---------------------------------------------------------------------------

const NOT_A_NAME = /^(none|n\/?a|na|no|yes|nka|nkda|nil|unknown|not sure|unsure|denies|denied|no medications?|none reported|see above|other|none known|no known)\b\.?$/i;

/** One answer ("Yes - ibuprofen, Flexeril.") → the medication names in it. */
export function medicationNamesFromAnswer(answer: string): string[] {
  const out: string[] = [];
  for (const raw of answer.split(/[,;\n]| and /i)) {
    const n = raw.replace(/^\s*(yes|no)\s*[-–:]\s*/i, "").replace(/[.\s]+$/g, "").replace(/\s+/g, " ").trim();
    if (n.length < 3 || n.length > 60 || NOT_A_NAME.test(n) || !/^[a-z]/i.test(n) || /_{2,}/.test(n)) continue;
    out.push(n);
  }
  return out;
}

export interface MedicationNoteLike {
  macroRuns?: ReadonlyArray<{ macroId: string; answers?: Record<string, string | string[] | undefined> }>;
}
export interface MedicationMacroLike {
  id: string;
  questions: ReadonlyArray<{ id: string; label: string }>;
}

/**
 * Medication names found in the answers of every saved macro question whose label
 * asks for medications. Most-used first; spelling kept as the office typed it
 * (the most common spelling wins). Reads only; changes nothing.
 */
export function collectOfficeMedicationNames(notes: ReadonlyArray<MedicationNoteLike>, macros: ReadonlyArray<MedicationMacroLike>, cap = 400): string[] {
  const medQuestionsByMacro = new Map<string, Set<string>>();
  for (const m of macros) {
    const ids = m.questions.filter((q) => isMedicationLabel(q.label)).map((q) => q.id);
    if (ids.length) medQuestionsByMacro.set(m.id, new Set(ids));
  }
  if (!medQuestionsByMacro.size) return [];
  const tally = new Map<string, { total: number; spellings: Map<string, number> }>();
  for (const note of notes) {
    for (const run of note.macroRuns ?? []) {
      const ids = medQuestionsByMacro.get(run.macroId);
      if (!ids || !run.answers) continue;
      for (const id of ids) {
        const v = run.answers[id];
        const text = Array.isArray(v) ? v.join(", ") : typeof v === "string" ? v : "";
        for (const name of medicationNamesFromAnswer(text)) {
          const key = name.toLowerCase();
          const t = tally.get(key) ?? { total: 0, spellings: new Map() };
          t.total++;
          t.spellings.set(name, (t.spellings.get(name) ?? 0) + 1);
          tally.set(key, t);
        }
      }
    }
  }
  return [...tally.values()]
    .sort((a, b) => b.total - a.total)
    .slice(0, cap)
    .map((t) => [...t.spellings.entries()].sort((a, b) => b[1] - a[1])[0][0]);
}

/** Checks the shape of the bundled file before it is trusted. */
export function parseMedicationAsset(raw: unknown): string[] {
  const names = (raw as { names?: unknown } | null)?.names;
  return Array.isArray(names) ? names.filter((n): n is string => typeof n === "string" && n.length > 0) : [];
}
