import { isBodyRegionMacroName } from "@/lib/soap-macro-groups";
/**
 * Optional office setting: after a New Patient exam, start the next regular
 * visit's Objective with only the sections the office keeps (by default each
 * region's Musculature, or that region's Range of Motion when the region has
 * no Musculature section). Works on the note's HTML so headings and
 * formatting are kept. Returns null when nothing matches, so the caller falls
 * back to the normal full carry-forward.
 */

export type NpTrimKind = "musculature" | "rom" | "ortho" | "neuro" | "exam" | "vitals";

export const npTrimKindLabels: Record<NpTrimKind, string> = {
  musculature: "Musculature",
  rom: "Range of Motion",
  ortho: "Orthopedic Assessment",
  neuro: "Neurological Assessment",
  exam: "Exam (abrasions/swelling)",
  vitals: "Vitals",
};
export const npTrimKinds = Object.keys(npTrimKindLabels) as NpTrimKind[];

export interface NpObjectiveTrimConfig {
  enabled: boolean;
  keep: Record<NpTrimKind, boolean>;
  /** Keep a region's Range of Motion only when it has no Musculature. */
  romOnlyIfNoMusculature: boolean;
  /** Copy Objective from a New Patient note leaves out the History sections. */
  copyLeavesOutHistory: boolean;
}

export const defaultNpObjectiveTrim: NpObjectiveTrimConfig = {
  enabled: false,
  keep: { musculature: true, rom: true, ortho: false, neuro: false, exam: false, vitals: false },
  romOnlyIfNoMusculature: true,
  copyLeavesOutHistory: true,
};

export function normalizeNpObjectiveTrim(value: unknown): NpObjectiveTrimConfig {
  const row = (value && typeof value === "object" ? value : {}) as Partial<NpObjectiveTrimConfig>;
  const keepIn = (row.keep && typeof row.keep === "object" ? row.keep : {}) as Partial<Record<NpTrimKind, unknown>>;
  const keep = { ...defaultNpObjectiveTrim.keep };
  npTrimKinds.forEach((k) => {
    if (typeof keepIn[k] === "boolean") keep[k] = keepIn[k] as boolean;
  });
  return {
    enabled: row.enabled === true,
    keep,
    romOnlyIfNoMusculature: row.romOnlyIfNoMusculature !== false,
    copyLeavesOutHistory: row.copyLeavesOutHistory !== false,
  };
}

const NEW_PATIENT = /new\s*patient|initial\s*(exam|eval)/i;
const NOT_REGULAR = /re-?\s?exam|discharge|new\s*patient|initial|evaluation|\beval\b/i;

export function isNewPatientExamType(type: string): boolean {
  return NEW_PATIENT.test(type ?? "");
}
const RE_EXAM = /re-?\s?exam/i;
export function isReExamType(type: string): boolean {
  return RE_EXAM.test(type ?? "");
}
export function isExamNoteType(type: string): boolean {
  return isNewPatientExamType(type) || isReExamType(type);
}
export function isRegularVisitType(type: string): boolean {
  return !NOT_REGULAR.test(type ?? "");
}

/** Trim Objective when carrying an exam (NP or Re-Exam) into a regular visit. */
export function shouldTrimExamObjective(
  sourceType: string,
  targetType: string,
  config: NpObjectiveTrimConfig,
): boolean {
  return !!config?.enabled && isExamNoteType(sourceType) && isRegularVisitType(targetType);
}

// Tags that start or end a line.
const BOUNDARY = /<\/?(p|div|li|ul|ol|h[1-6]|blockquote|table|tr|td)\b[^>]*>|<br\s*\/?>|\n/gi;
const HEADING_OPEN =
  /<(b|strong|u)\b[^>]*>|<span\b[^>]*style=["'][^"']*(font-weight:\s*(bold|[6-9]00)|text-decoration[^;"']*underline)[^"']*["'][^>]*>/gi;

function stripTags(html: string): string {
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;|&#160;|\u00a0/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}

interface Section {
  start: number;
  label: string;
}

/** Find bold/underlined headings that begin a line, with the cut point before each. */
function findSections(html: string): Section[] {
  const boundaries: { index: number; end: number; opening: boolean }[] = [];
  for (const m of html.matchAll(BOUNDARY)) {
    const tag = m[0];
    const opening = /^<(p|div|li|h[1-6]|blockquote|td)\b/i.test(tag);
    boundaries.push({ index: m.index!, end: m.index! + tag.length, opening });
  }
  const out: Section[] = [];
  for (const m of html.matchAll(HEADING_OPEN)) {
    const at = m.index!;
    // Last boundary before the heading; only whitespace/tags may sit between.
    let prev: (typeof boundaries)[number] | null = null;
    for (const b of boundaries) {
      if (b.end <= at) prev = b;
      else break;
    }
    const lineStart = prev ? prev.end : 0;
    if (stripTags(html.slice(lineStart, at)) !== "") continue;
    // Heading text = the emphasised run up to its first closing tag.
    const rest = html.slice(at + m[0].length);
    const close = rest.search(/<\//);
    const label = stripTags(close >= 0 ? rest.slice(0, close) : rest).replace(/[:\-–\s]+$/, "");
    if (!label || label.length > 60) continue;
    let cut = lineStart;
    if (prev && prev.opening) cut = prev.index;
    if (out.length && out[out.length - 1].start === cut) continue; // nested <b><u>
    out.push({ start: cut, label });
  }
  return out;
}

const SIDE_WORDS = /\b(left|right|bilateral|l|r|lt|rt)\b/gi;
function regionOf(label: string, marker: RegExp): string {
  const m = marker.exec(label);
  const before = m ? label.slice(0, m.index) : label;
  return before.replace(SIDE_WORDS, " ").replace(/[^a-z0-9 ]/gi, " ").replace(/\s+/g, " ").trim().toLowerCase();
}

const KIND_RE: [NpTrimKind, RegExp][] = [
  ["musculature", /musculature/i],
  ["rom", /range\s+of\s+motion|\brom\b/i],
  ["ortho", /orthop(a)?edic/i],
  ["neuro", /neuro/i],
  ["vitals", /vital/i],
  ["exam", /\bexam\b|abrasion|swelling/i],
];

const PALPATION = /palpation\s+of\s+the\s+(?:(?:left|right|bilateral|l|r)\s+)?([a-z][a-z\s/-]*?)\s+musculature/i;
const titleCase = (t: string) => t.trim().toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

/** Split a generic "Musculature" block into one titled section per palpation paragraph. */
function splitGenericMusculature(chunk: string, label: string): { html: string; regions: string[] } | null {
  const at = chunk.indexOf(label);
  if (at < 0) return null;
  const afterLabel = chunk.slice(at + label.length);
  const lineEnd = afterLabel.search(/<\/(p|div|h[1-6])>|<br\s*\/?>/i);
  if (lineEnd < 0) return null;
  const endTag = /^<\/(p|div|h[1-6])>|^<br\s*\/?>/i.exec(afterLabel.slice(lineEnd))![0];
  const headPrefix = chunk.slice(0, at);
  const headSuffix = (afterLabel.slice(0, lineEnd).match(/<[^>]+>/g) ?? []).join("") + endTag;
  const body = afterLabel.slice(lineEnd + endTag.length);
  const paras = /<(p|div)\b/i.test(body)
    ? body.match(/<(p|div)\b[^>]*>[\s\S]*?<\/\1>/gi) ?? []
    : body.split(/<br\s*\/?>/i).map((x) => x.trim()).filter((x) => stripTags(x)).map((x) => `<p>${x}</p>`);
  const regions: string[] = [];
  const parts: string[] = [];
  let leftover = "";
  for (const para of paras) {
    if (!stripTags(para)) continue;
    const m = PALPATION.exec(stripTags(para));
    if (!m) {
      leftover += para;
      continue;
    }
    const region = titleCase(m[1]);
    regions.push(region.toLowerCase());
    let heading = `${headPrefix}${region} Musculature${headSuffix}`;
    if (!/^\s*<(p|div|h[1-6])\b/i.test(heading)) heading = `<p>${heading.replace(/<br\s*\/?>$/i, "")}</p>`;
    parts.push(heading + para);
  }
  if (!parts.length) return null;
  if (leftover) parts.unshift(chunk.slice(0, at + label.length + lineEnd + endTag.length) + leftover);
  return { html: parts.join(BLANK), regions };
}

const BLANK = "<p><br></p>";

export function trimNpObjective(html: string, config: NpObjectiveTrimConfig): string | null {
  if (!html || !html.trim()) return null;
  if (!npTrimKinds.some((k) => config.keep[k])) return null;
  const sections = findSections(html);
  if (!sections.length) return null;

  const rows = sections.map((s, i) => {
    const end = i + 1 < sections.length ? sections[i + 1].start : html.length;
    const hit = KIND_RE.find(([, re]) => re.test(s.label));
    const kind = hit ? hit[0] : null;
    const region = hit ? regionOf(s.label, hit[1]) : "";
    return { ...s, end, kind, region };
  });

  const split = new Map<number, string>();
  const muscRegions = new Set(rows.filter((r) => r.kind === "musculature" && r.region).map((r) => r.region));
  rows.forEach((r, i) => {
    if (r.kind !== "musculature" || r.region) return;
    const res = splitGenericMusculature(html.slice(r.start, r.end), r.label);
    if (!res) return;
    split.set(i, res.html);
    res.regions.forEach((g) => muscRegions.add(g));
  });
  const keep = rows.map((r, i) => ({ ...r, i })).filter((r) => {
    if (!r.kind || !config.keep[r.kind]) return false;
    // A bare generic "Musculature" heading with no paragraph of its own is
    // dropped when region-specific Musculature sections follow.
    if (r.kind === "musculature" && !r.region && !split.has(r.i) && muscRegions.size > 0) {
      const own = stripTags(html.slice(r.start, r.end)).replace(/[:\s]+$/, "");
      if (own === r.label) return false;
    }
    if (r.kind === "rom" && config.keep.musculature && config.romOnlyIfNoMusculature) {
      return !!r.region && !muscRegions.has(r.region);
    }
    return true;
  });
  // A lone generic heading with nothing under it is not worth keeping.
  const meaningful = keep.filter((r) => r.region || stripTags(html.slice(r.start, r.end)).length > r.label.length + 2);
  if (!meaningful.length) return null;

  const chunks = keep
    .map((r) => ({ label: r.label, html: (split.get(r.i) ?? html.slice(r.start, r.end)).trim() }))
    .map((c) => ({ ...c, html: c.html.replace(/^(\s*<\/[^>]+>)+/, "").replace(/(<p><br\s*\/?><\/p>\s*)+$/i, "").trim() }))
    .filter((c) => stripTags(c.html));
  // A bare heading (e.g. "Musculature") sits right on top of what follows.
  const out = chunks
    .map((c, i) => (i === 0 ? "" : stripTags(chunks[i - 1].html).replace(/[:\s]+$/, "") === chunks[i - 1].label ? "" : BLANK) + c.html)
    .join("");
  const cleaned = out.replace(/^(\s*<\/[^>]+>)+/, "").trim();
  return stripTags(cleaned) ? cleaned : null;
}

/**
 * Copy Objective from a New Patient note: leave out the History sections
 * (what the SOAP macros' History group inserts) and keep the body-region
 * Exam sections. Uses the same body-region test as the macro groups: the
 * copy starts at the first heading that names a body region (Head Exam,
 * Cervical Exam, ...). Returns null when no such heading is found.
 */
export function dropNpHistory(html: string): string | null {
  if (!html || !html.trim()) return null;
  const sections = findSections(html);
  const first = sections.find((s) => isBodyRegionMacroName(s.label));
  if (!first || first.start === 0) return first ? html : null;
  const out = html.slice(first.start).replace(/^(\s*<\/[^>]+>)+/, "").trim();
  return stripTags(out) ? out : null;
}
