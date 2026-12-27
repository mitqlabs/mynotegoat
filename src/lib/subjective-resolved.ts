/**
 * SUBJ-03: a complaint marked Resolved reads only "Resolved." under its
 * heading (no Pain /10, Duration, Frequency, Location, Provocative, Palliative).
 *
 * Pure string work: only the block holding a Resolved pain prompt changes.
 */
import { noteTitsRule } from "@/lib/tits-rule-hits";

export const RESOLVED_VALUE = /^\s*resolved\.?\s*$/i;

const PAIN_CHIP = /<span\b[^>]*\bdata-prompt-id="pain_scale"[^>]*>([\s\S]*?)<\/span>/gi;
const INLINE_TAGS = /<(\/?)(b|strong|i|em|u|span|font)\b[^>]*>/gi;

/** Tags inside a removed stretch that have no partner there (they belong to the text around it). */
function unpairedTags(cut: string): string {
  const open: Array<{ name: string; tag: string }> = [];
  const strayClosers: string[] = [];
  for (const m of cut.matchAll(INLINE_TAGS)) {
    const name = m[2].toLowerCase();
    if (m[1]) {
      const at = open.map((o) => o.name).lastIndexOf(name);
      if (at >= 0) open.splice(at, 1);
      else strayClosers.push(m[0]);
    } else if (!m[0].endsWith("/>")) {
      open.push({ name, tag: m[0] });
    }
  }
  return strayClosers.join("") + open.map((o) => o.tag).join("");
}

export function collapseResolvedSubjective(html: string): { html: string; collapsed: number } {
  let out = html ?? "";
  let collapsed = 0;
  const chips = [...out.matchAll(PAIN_CHIP)]
    .filter((m) => RESOLVED_VALUE.test(m[1].replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ")))
    .reverse();
  for (const chip of chips) {
    const at = chip.index;
    const before = out.slice(0, at);
    const start = before.search(/Pain(?:\s|&nbsp;|<\/?(?:b|strong|i|em|u|span)\b[^>]*>)*:(?![\s\S]*Pain(?:\s|&nbsp;|<\/?(?:b|strong|i|em|u|span)\b[^>]*>)*:)/i);
    if (start < 0) continue;
    const rest = out.slice(at + chip[0].length);
    // The complaint ends at its block end or at the next underlined heading.
    const stop = rest.search(/<\/(?:p|div|li|blockquote)>|(?:<br\s*\/?>\s*)*(?:<(?:b|strong)>\s*)?<u>/i);
    const end = stop < 0 ? out.length : at + chip[0].length + stop;
    out = out.slice(0, start) + "Resolved." + unpairedTags(out.slice(start, end)) + out.slice(end);
    collapsed += 1;
  }
  if (collapsed) noteTitsRule("SUBJ-03");
  return { html: out, collapsed };
}
