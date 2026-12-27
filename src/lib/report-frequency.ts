/**
 * Visit frequency ("2-3 times per week") of one encounter's Plan, for the
 * {{..._FREQUENCY}} report fields. Browser Reports and G.O.A.T.+
 * goat_generate_report_pdf both get it from here. It never guesses: no
 * frequency on the encounter means "".
 */
import type { EncounterMacroRunRecord } from "@/lib/encounter-notes";

const PLAN_MACRO_ID = "macro-plan-followup";

const NUMBERS = "([1-7])(?:\\s*(?:-|\\u2013|\\u2014|to)\\s*([1-7]))?";
const FREQUENCY_RE = new RegExp(
  "(?<![\\d./\\u2013-])" + NUMBERS +
    "\\s*(?:(?:x|\\u00d7|times?\\(s\\)|times?|visits?|visit\\(s\\))\\s*(?:(?:\\/|per\\b|a\\b|each\\b|every\\b)\\s*(?:week|wk)\\b|weekly\\b))",
  "gi",
);
/** A home-exercise schedule is not the visit frequency. */
const HOME_CARE_RE = /\b(home|at-home|stretch\w*)\b/i;

function plainText(html: string): string {
  return html
    .replace(/<\/(p|div|li|blockquote|h[1-6]|tr)>|<br\s*\/?>/gi, ". ")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;|&#160;|\u00a0|\u200b/gi, " ")
    .replace(/&ndash;|&#8211;/gi, "-")
    .replace(/&mdash;|&#8212;/gi, "-")
    .replace(/\s+/g, " ");
}

function join(low: string, high?: string): string {
  return high && high !== low ? `${low}-${high}` : low;
}

/** Every different frequency written in the Plan text. */
function frequenciesInText(html: string): string[] {
  const text = plainText(html);
  const found = new Set<string>();
  for (const match of text.matchAll(FREQUENCY_RE)) {
    const sentenceSoFar = text.slice(0, match.index).split(/[.!?;]/).at(-1) ?? "";
    if (HOME_CARE_RE.test(sentenceSoFar)) continue;
    found.add(join(match[1], match[2]));
  }
  return [...found];
}

/** The answer given to the Plan macro's frequency question. */
function frequencyFromMacroRuns(runs: ReadonlyArray<Pick<EncounterMacroRunRecord, "macroId" | "answers">>): string {
  for (let i = runs.length - 1; i >= 0; i--) {
    if (runs[i].macroId !== PLAN_MACRO_ID) continue;
    const raw: unknown = runs[i].answers?.treatment_frequency;
    const value = (Array.isArray(raw) ? raw.join(",") : typeof raw === "string" ? raw : "").trim();
    const match = new RegExp("^" + NUMBERS + "$", "i").exec(value) ?? [...value.matchAll(FREQUENCY_RE)][0];
    if (match) return join(match[1], match[2]);
  }
  return "";
}

/**
 * The Plan's words win (they are what the chart says today, even if edited
 * after the macro ran). The macro answer settles a Plan that names more than
 * one frequency, or stands in when the words have none.
 */
export function encounterVisitFrequency(encounter: {
  soap?: { plan?: string };
  macroRuns?: ReadonlyArray<Pick<EncounterMacroRunRecord, "macroId" | "answers">>;
}): string {
  const written = frequenciesInText(encounter.soap?.plan ?? "");
  const answered = frequencyFromMacroRuns(encounter.macroRuns ?? []);
  if (written.length === 1) return written[0];
  if (written.length > 1) return written.includes(answered) ? answered : "";
  return answered;
}
