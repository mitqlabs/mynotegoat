/**
 * Live NoteGoat macro pop-up choices (questions / options) for the orthopedic
 * tests and musculature fields written on an exam's Objective.
 *
 * Used by goat_report_session_plan and goat_copy_forward_reexam so G.O.A.T.+
 * can show Mike the exact choices NoteGoat's macro pop-up offers. Options are
 * read from the office's macro library (workspace custom / edited macros),
 * which falls back to NoteGoat's built-in macros when the office has none.
 *
 * Pure, zero I/O.
 */
import type { MacroLibraryConfig, MacroQuestion, MacroTemplate } from "@/lib/macro-templates";
import { indexHtmlText } from "@/lib/objective-rom-html";

export interface MacroChoiceField {
  /** Macro question id (same as the data-prompt-id chip in the note). */
  id: string;
  label: string;
  kind: "orthopedic" | "musculature";
  /** Exact pop-up choices, in NoteGoat's order. */
  options: string[];
  multi_select: boolean;
  /** Answer currently written in the note, when it can be read. */
  current?: string | string[];
}

export interface MacroChoiceRegion {
  region: string;
  macro_id: string;
  fields: MacroChoiceField[];
}

export interface MacroChoicesCatalog {
  /** "office" = the office's saved macro library; "built_in" = NoteGoat's built-in macros. */
  source: "office" | "built_in";
  regions: MacroChoiceRegion[];
}

const MUSC_FIELD = /\b(?:muscle|muscles|musculature|tenderness|trigger|spasm|spasms)\b/i;
const NOT_FIELD = /\b(?:dermatome|which|flexion|extension|rotation|abduction|adduction|norm)\b/i;

function fieldKind(q: MacroQuestion): MacroChoiceField["kind"] | null {
  if (!q.options || !q.options.length) return null;
  const text = q.id.replace(/_/g, " ") + " " + q.label;
  if (MUSC_FIELD.test(text)) return "musculature";
  if (NOT_FIELD.test(text)) return null;
  return "orthopedic";
}

function decode(s: string): string {
  return s
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/** Answers written inside macro chips, keyed by prompt id. */
function chipAnswers(html: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = /<span\b[^>]*\bdata-prompt-id="([^"]+)"[^>]*>([\s\S]*?)<\/span>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (!out.has(m[1])) out.set(m[1], decode(m[2].replace(/<[^>]*>/g, "")));
  }
  return out;
}

function escapeRegExp(v: string): string {
  return v.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g, "\\$&");
}

/** Label words of a question, e.g. "cervical_distraction" / "Cervical Distraction" -> "distraction". */
function labelPattern(q: MacroQuestion): RegExp | null {
  const words = q.label
    .replace(/\(.*?\)/g, " ")
    .replace(/[^A-Za-z' ]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return null;
  return new RegExp("\\b" + words.map((w) => escapeRegExp(w).replace(/'?s$/i, "'?s?")).join("[\\s']*") + "\\b", "i");
}

function splitCurrent(value: string): string[] {
  return value
    .split(/\s*,\s*|\s+and\s+/i)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Build the catalog for one exam Objective. Only fields present on that exam
 * are returned: either the field's macro chip is in the HTML, or (when the
 * chips were lost by later editing) the field's test / musculature label is
 * written in the text.
 */
export function buildMacroChoicesForObjective(
  objectiveHtml: string,
  library: MacroLibraryConfig,
  source: "office" | "built_in",
): MacroChoicesCatalog {
  const html = objectiveHtml ?? "";
  const chips = chipAnswers(html);
  const plain = indexHtmlText(html).plain.replace(/\s+/g, " ");
  const regions: MacroChoiceRegion[] = [];
  const templates: MacroTemplate[] = (library.templates ?? []).filter((t) => t.section === "objective" && t.active !== false);
  for (const t of templates) {
    const fields: MacroChoiceField[] = [];
    for (const q of t.questions ?? []) {
      const kind = fieldKind(q);
      if (!kind) continue;
      let present = chips.has(q.id);
      let current: string | undefined = chips.get(q.id);
      if (!present) {
        const lp = labelPattern(q);
        if (lp && lp.test(plain)) {
          present = true;
          if (kind === "orthopedic") {
            const after = new RegExp(lp.source + "\\s*(?:test)?\\s*:\\s*([^.<\\n]+?)\\s*(?:\\.|$)", "i").exec(plain);
            if (after) current = after[1].trim();
          }
        }
      }
      if (!present) continue;
      const field: MacroChoiceField = {
        id: q.id,
        label: q.label,
        kind,
        options: [...q.options],
        multi_select: q.multiSelect === true,
      };
      if (current) field.current = field.multi_select ? splitCurrent(current) : current;
      fields.push(field);
    }
    if (fields.length) regions.push({ region: t.buttonName, macro_id: t.id, fields });
  }
  return { source, regions };
}
