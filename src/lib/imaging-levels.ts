/**
 * Imaging findings grouped by region, level by level, in FULL (rules only, no AI).
 *
 * Used by G.O.A.T.'s "MRI results" answer. Unlike spine-findings.ts (which
 * summarizes), every finding keeps its own words, so nothing is cut off:
 *   Cervical
 *     There is loss of normal lordotic curvature of the cervical spine. …
 *     C2-3: There is loss of normal disc signal … There is no significant facet disease.
 *     C3-4: …
 *   Lumbar
 *     L2-3: …
 * Sources (the MRI Section the office filled in, the report's impression and
 * findings) are merged: the same level from two sources shows once, with the
 * most complete wording.
 */
import { normalizeLevel } from "@/lib/spine-findings";

export interface RegionFindings {
  region: string;
  items: string[];
}

const SPINE = ["Cervical", "Thoracic", "Lumbar"];
const OTHER: Array<[string, RegExp]> = [
  ["Shoulder", /\bshoulders?\b/i],
  ["Elbow", /\belbows?\b/i],
  ["Wrist/Hand", /\b(wrists?|hands?)\b/i],
  ["Hip", /\bhips?\b/i],
  ["Knee", /\bknees?\b/i],
  ["Ankle/Foot", /\b(ankles?|feet|foot)\b/i],
  ["Brain", /\bbrain\b/i],
];
const SPINE_WORD: Array<[string, RegExp]> = [
  ["Cervical", /\b(cervical|c[- ]spine)\b/i],
  ["Thoracic", /\b(thoracic|t[- ]spine)\b/i],
  ["Lumbar", /\b(lumbar|lumbosacral|l[- ]spine)\b/i],
];
const HEAD_SPINE: Array<[string, string[]]> = [
  ["Cervical", ["cervical", "c-spine", "c spine"]],
  ["Thoracic", ["thoracic", "t-spine", "t spine"]],
  ["Lumbar", ["lumbar", "lumbosacral", "l-spine", "l spine"]],
];
const HEAD_OTHER: Array<[string, string[]]> = [
  ["Shoulder", ["shoulder", "shoulders"]],
  ["Elbow", ["elbow", "elbows"]],
  ["Wrist/Hand", ["wrist", "wrists", "hand", "hands", "wrist/hand"]],
  ["Hip", ["hip", "hips"]],
  ["Knee", ["knee", "knees"]],
  ["Ankle/Foot", ["ankle", "ankles", "foot", "feet"]],
  ["Brain", ["brain"]],
];
const SIDE = /^(left|right|lt\.?|rt\.?|bilateral|bil\.?)\s+/i;
const sideWord = (s: string) => (/^l/i.test(s) ? "Left" : /^r/i.test(s) ? "Right" : "Bilateral");

/** A region heading line ("Cervical:", "LUMBAR SPINE:", "MRI LEFT SHOULDER WITHOUT CONTRAST", "Left Shoulder:"). */
function regionHeading(line: string): string | null {
  const t = line
    .trim()
    .replace(/[:.]\s*$/, "")
    .replace(/^(?:mri|mr|ct|x-?rays?|radiographs?)\s+(?:of\s+)?(?:the\s+)?/i, "")
    .replace(/\s+(?:spine)?\s*(?:mri|ct|x-?rays?)?\s*(?:with(?:out)?\s+(?:iv\s+)?contrast|w\/?o?\s*contrast)?\s*$/i, "")
    .replace(/\s+spine$/i, "")
    .trim();
  if (!t || t.length > 40) return null;
  const side = SIDE.exec(t);
  const rest = (side ? t.slice(side[0].length) : t).toLowerCase();
  const spine = HEAD_SPINE.find(([, words]) => words.includes(rest));
  if (spine) return spine[0];
  const other = HEAD_OTHER.find(([, words]) => words.includes(rest));
  if (other) return side ? `${sideWord(side[1])} ${other[0]}` : other[0];
  return null;
}

/** "2. C2-3: There is …" → { level: "C2-3", text: "There is …" } */
const LEAD_LEVEL = /^([CTL]\s?\d{1,2}\s*(?:-|–|\/)\s*(?:[CTLS]\s?)?\d{1,2})\b\s*[:.\-–]?\s*/i;
const NUMBER = /^\s*(?:\(?\d{1,2}[.)]|[-•*·])\s+/;

/** Split one source into item lines: numbered items, level items, and their wrapped continuations. */
function itemLines(text: string): string[] {
  const out: string[] = [];
  // An item that runs into the next one on the same line ("… no significant 4. C4-5: …").
  const prepared = text
    .replace(/\r/g, "")
    .replace(/([.;]|\bsignificant|\bthe)\s+(?=\d{1,2}[.)]\s+[A-Z])/g, "$1\n")
    .replace(/([^\d\s][.;])\s+(?=[CTL]\d{1,2}\s*(?:-|–|\/)\s*(?:[CTLS])?\d{1,2}\s*:)/gi, "$1\n");
  for (const raw of prepared.split("\n")) {
    const line = raw.replace(/\s+/g, " ").trim();
    if (!line) continue;
    const prev = out[out.length - 1];
    const startsNew = NUMBER.test(line) || LEAD_LEVEL.test(line) || !!regionHeading(line) || /^[A-Z][A-Za-z /&-]{1,40}:\s/.test(line);
    if (prev !== undefined && !startsNew && !regionHeading(prev) && (/^[a-z(]/.test(line) || !/[.!?;:]$/.test(prev))) out[out.length - 1] = `${prev} ${line}`;
    else out.push(line);
  }
  return out;
}

interface Entry { key: string; level: string | null; text: string; order: number }

const LEVEL_ORDER = (lv: string) => {
  const m = /^([CTL])(\d+)/.exec(lv);
  if (!m) return 999;
  return ({ C: 0, T: 100, L: 200 } as Record<string, number>)[m[1]] + Number(m[2]);
};
const normText = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const ends = (s: string) => /[.!?)]$/.test(s.trim());
/** The more complete of two wordings of the same finding. */
const better = (a: string, b: string) => {
  if (ends(a) !== ends(b)) return ends(a) ? a : b;
  return b.length > a.length ? b : a;
};

/**
 * Merge findings from several sources (first = preferred order) into regions, every level in full.
 * `fallbackRegions`: when a source names exactly one region, its level-less lines belong there.
 */
export function regionLevelFindings(sources: Array<string | string[]>, fallbackRegions: string[] = []): RegionFindings[] {
  const regions = new Map<string, Entry[]>();
  let order = 0;
  const add = (region: string, e: Omit<Entry, "order">) => {
    const list = regions.get(region) ?? [];
    if (!regions.has(region)) regions.set(region, list);
    const same = list.find((x) => x.key === e.key) ?? (e.level ? undefined : list.find((x) => !x.level && (normText(x.text).includes(normText(e.text)) || normText(e.text).includes(normText(x.text)))));
    if (same) {
      same.text = better(same.text, e.text);
      return;
    }
    list.push({ ...e, order: order++ });
  };
  for (const src of sources) {
    const lines = Array.isArray(src) ? src.flatMap((s) => itemLines(s)) : itemLines(src);
    let current: string | null = fallbackRegions.length === 1 ? fallbackRegions[0] : null;
    for (const raw of lines) {
      const heading = regionHeading(raw);
      if (heading) {
        current = heading;
        continue;
      }
      let line = raw.replace(NUMBER, "").trim();
      // "Cervical: 1. …" / "LUMBAR SPINE: L4-5 …" on one line.
      const lead = /^([A-Za-z ]{3,40}):\s*(.+)$/.exec(line);
      if (lead && regionHeading(lead[1])) {
        current = regionHeading(lead[1]);
        line = lead[2].replace(NUMBER, "").trim();
      }
      if (!line || /^none\.?$/i.test(line)) continue;
      const lm = LEAD_LEVEL.exec(line);
      const level = lm ? normalizeLevel(lm[1]) : null;
      if (level) {
        const body = line.slice(lm![0].length).trim();
        const region = level.startsWith("C") ? "Cervical" : level.startsWith("T") ? "Thoracic" : "Lumbar";
        current = current && !SPINE.includes(current) ? current : region;
        if (body) add(region, { key: level, level, text: body });
        continue;
      }
      // A line that names its spine region ("… of the lumbar spine") goes there, even right after cervical levels.
      const spineNamed = SPINE_WORD.find(([, re]) => re.test(line))?.[0];
      const otherNamed = OTHER.find(([, re]) => re.test(line))?.[0];
      const region = (current && !SPINE.includes(current) ? current : spineNamed) ?? current ?? otherNamed ?? "General";
      if (SPINE.includes(region)) current = region;
      add(region, { key: `g:${normText(line).slice(0, 60)}`, level: null, text: line });
    }
  }
  const rank = (r: string) => {
    const base = r.replace(SIDE, "");
    const s = SPINE.indexOf(base);
    if (s >= 0) return s;
    const o = OTHER.findIndex(([n]) => n === base);
    return o >= 0 ? 10 + o : r === "General" ? 99 : 50;
  };
  return [...regions.entries()]
    .filter(([, list]) => list.length)
    .sort((a, b) => rank(a[0]) - rank(b[0]))
    .map(([region, list]) => ({
      region,
      items: [...list]
        .sort((a, b) => (a.level ? 1 : 0) - (b.level ? 1 : 0) || (a.level && b.level ? LEVEL_ORDER(a.level) - LEVEL_ORDER(b.level) : a.order - b.order))
        .map((e) => (e.level ? `${e.level}: ${e.text}` : e.text)),
    }));
}
