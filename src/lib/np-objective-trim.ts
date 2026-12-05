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

const PALPATION =
  /palpation\s+of\s+(?:the\s+)?(?:(?:left|right|bilateral|l|r|lt|rt)\s+)?([a-z][a-z\s/-]*?)\s+musculature/gi;
const titleCase = (t: string) => t.trim().toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
const BLANK = "<p><br></p>";
/** Exam macros indent with <blockquote>; treat those as section containers. */
const BLOCK_TAG = "p|div|h[1-6]|blockquote";
const EMPTY_BLOCK =
  /^(?:<(?:p|div|h[1-6]|blockquote)(?:\s[^>]*)?>\s*(?:&nbsp;|&#160;|\u00a0|<br\s*\/?>|\s)*<\/(?:p|div|h[1-6]|blockquote)>|<br\s*\/?>|&nbsp;|&#160;|\u00a0|\s)*$/i;

function isEmptyHtml(html: string): boolean {
  return !stripTags(html) && !/<(img|video|iframe|canvas|input)\b|data-macro-run-id|data-prompt-id/i.test(html);
}

function stripOrphanTags(html: string): string {
  return html
    .replace(/^(?:\s*<\/(?:p|div|h[1-6]|blockquote|li|ul|ol|section)>\s*)+/gi, "")
    .replace(/(?:\s*<\/(?:p|div|h[1-6]|blockquote|li|ul|ol|section)>\s*)+$/gi, "");
}

/** Index just after the matching close tag, or -1 if unclosed. Nest-aware. */
function findMatchingClose(html: string, afterOpen: number, tag: string): number {
  const re = new RegExp(`</?${tag}\\b[^>]*>`, "gi");
  re.lastIndex = afterOpen;
  let depth = 1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (m[0][1] === "/") {
      depth -= 1;
      if (depth === 0) return m.index + m[0].length;
    } else {
      depth += 1;
    }
  }
  return -1;
}

/** Top-level blocks: p/div/h1-6/blockquote (nest-aware), or a leftover inline run. */
function splitBlocks(html: string): string[] {
  const out: string[] = [];
  let i = 0;
  const openRe = new RegExp(`<(${BLOCK_TAG})(?:\\s[^>]*)?>`, "gi");
  while (i < html.length) {
    openRe.lastIndex = i;
    const m = openRe.exec(html);
    if (!m) {
      const tail = stripOrphanTags(html.slice(i)).trim();
      if (tail) out.push(tail);
      break;
    }
    const gap = stripOrphanTags(html.slice(i, m.index)).trim();
    if (gap) out.push(gap);
    const closeAt = findMatchingClose(html, m.index + m[0].length, m[1]);
    if (closeAt < 0) {
      const rest = stripOrphanTags(html.slice(m.index)).trim();
      if (rest) out.push(rest);
      break;
    }
    out.push(html.slice(m.index, closeAt));
    i = closeAt;
  }
  return out;
}

function palpationRegion(text: string): string | null {
  PALPATION.lastIndex = 0;
  const m = PALPATION.exec(text);
  return m ? titleCase(m[1]) : null;
}

function allPalpationRegions(text: string): string[] {
  const out: string[] = [];
  PALPATION.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PALPATION.exec(text))) out.push(titleCase(m[1]));
  return out;
}

function headingChrome(chunk: string, label: string): { prefix: string; suffix: string; afterHeading: string } | null {
  const at = chunk.toLowerCase().indexOf(label.toLowerCase());
  if (at < 0) return null;
  const prefix = chunk.slice(0, at);
  const after = chunk.slice(at + label.length);
  // Closing emphasis tags, a trailing colon, then the rest is the body.
  const close = after.match(/^(?:\s*(?:<\/(?:u|b|strong|em|i|span|font)>|:|&nbsp;|&#160;|\u00a0))*/i);
  const consumed = close?.[0] ?? "";
  const suffix = consumed.replace(/[:\s\u00a0]+$/g, "").replace(/&nbsp;|&#160;/gi, "");
  return { prefix, suffix, afterHeading: after.slice(consumed.length) };
}

function wrapP(inner: string): string {
  const t = inner.trim();
  if (!t) return "";
  if (/^<blockquote\b/i.test(t)) return wrapP(innerOf(t));
  if (/^<(p|div|h[1-6])\b/i.test(t)) return t;
  return `<p>${t.replace(/^<br\s*\/?>/i, "").replace(/<br\s*\/?>$/i, "").replace(/<\/p>$/i, "").trim()}</p>`;
}

function closeOpenP(heading: string): string {
  const opens = (heading.match(/<p\b/gi) ?? []).length;
  const closes = (heading.match(/<\/p>/gi) ?? []).length;
  if (opens > closes) return `${heading}</p>`;
  return heading;
}

function bodyUnits(afterHeading: string): string[] {
  let rest = afterHeading.replace(/^(?:\s*<\/(?:p|div|h[1-6]|blockquote)>)+/i, "");
  // Soft breaks inside the leftover of the heading's paragraph.
  const units: string[] = [];
  for (const block of splitBlocks(rest)) {
    if (new RegExp(`^<(${BLOCK_TAG})\\b`, "i").test(block)) {
      if (!isEmptyHtml(block) && !EMPTY_BLOCK.test(block)) units.push(block);
      continue;
    }
    for (const piece of block.split(/<br\s*\/?>/i)) {
      const t = piece.replace(/<\/(?:p|div|h[1-6]|blockquote)>/gi, "").trim();
      if (t && !isEmptyHtml(t)) units.push(wrapP(t));
    }
  }
  return units;
}

/** Split a generic "Musculature" block into one titled section per palpation paragraph. */
function splitGenericMusculature(chunk: string, label: string): { html: string; regions: string[] } | null {
  const chrome = headingChrome(chunk, label);
  if (!chrome) return null;
  const units = bodyUnits(chrome.afterHeading);
  const regions: string[] = [];
  const parts: string[] = [];
  const leftover: string[] = [];
  for (const unit of units) {
    const region = palpationRegion(stripTags(unit));
    if (!region) {
      leftover.push(unit);
      continue;
    }
    regions.push(region.toLowerCase());
    const heading = wrapP(closeOpenP(`${chrome.prefix}${region} Musculature${chrome.suffix}`));
    parts.push(heading + wrapP(unit));
  }
  if (!parts.length) return null;
  if (leftover.length) {
    const heading = wrapP(closeOpenP(`${chrome.prefix}${label}${chrome.suffix}`));
    parts.unshift(heading + leftover.join(""));
  }
  return { html: parts.join(BLANK), regions };
}

function stripEdgeBreaks(html: string): string {
  return html
    .replace(/^(?:<br\s*\/?>|&nbsp;|&#160;|\u00a0|\s)+/gi, "")
    .replace(/(?:<br\s*\/?>|&nbsp;|&#160;|\u00a0|\s)+$/gi, "")
    .trim();
}

function innerOf(block: string): string {
  let t = block.trim();
  t = t.replace(new RegExp(`^<(${BLOCK_TAG})(?:\\s[^>]*)?>`, "i"), "").replace(new RegExp(`</(?:${BLOCK_TAG})>\\s*$`, "i"), "");
  return stripEdgeBreaks(t);
}

/** Unwrap nested p/div and drop empty blocks, leaving heading/body inners. */
function flattenInners(html: string): string[] {
  const out: string[] = [];
  for (const block of splitBlocks(html)) {
    if (isEmptyHtml(block) || EMPTY_BLOCK.test(block)) continue;
    const inner = innerOf(block);
    if (!inner) continue;
    if (new RegExp(`<(${BLOCK_TAG})\\b`, "i").test(inner)) {
      out.push(...flattenInners(inner));
      continue;
    }
    for (const piece of inner.split(/<br\s*\/?>/i)) {
      const t = stripEdgeBreaks(piece).replace(/<\/?(?:blockquote)(?:\s[^>]*)?>/gi, "").trim();
      if (t && !isEmptyHtml(t) && !EMPTY_BLOCK.test(t)) out.push(t);
    }
  }
  return out;
}

/**
 * One <p>: heading, a single <br>, then the text. That is how a hand-typed
 * note looks in the editor (bold/underline heading, Shift+Enter, body) —
 * no gap under the heading. Empty <p>/<br>/&nbsp; between heading and
 * body are dropped. Sections are joined with exactly one <p><br></p>.
 */
function tightSection(html: string): string {
  const pieces = flattenInners(html);
  if (!pieces.length) return "";
  if (pieces.length === 1) return `<p>${pieces[0]}</p>`;
  return `<p>${pieces[0]}<br>${pieces.slice(1).join("<br>")}</p>`;
}

function joinSections(chunks: string[]): string {
  const cleaned = chunks.map(tightSection).filter((c) => stripTags(c));
  return normalizeCarriedObjective(cleaned.join(BLANK));
}

function isVisuallyEmptyBlock(html: string): boolean {
  return !stripTags(html) && !/<(img|video|iframe|canvas|input)\b/i.test(html);
}

function isHeadingOnlyInner(inner: string): boolean {
  const afterBr = inner.split(/<br\s*\/?>/i).map((p) => stripEdgeBreaks(p)).filter((p) => p && !isVisuallyEmptyBlock(p));
  if (afterBr.length !== 1) return false;
  const text = stripTags(afterBr[0]);
  if (!text || text.length > 60 || /^palpation\b/i.test(text)) return false;
  // The whole text is a section title, not a sentence that happens to mention one.
  return /^(?:[a-z][a-z\s/-]*\s+)?(?:musculature|range\s+of\s+motion|rom)$/i.test(text)
    || /^(?:head\s+)?exam\b/i.test(text)
    || /^(?:orthop(a)?edic|neurological)\s+assessment$/i.test(text)
    || /^vitals$/i.test(text);
}

/** Lift wrapper divs so every top-level p/div is its own block, including empties. */
function liftedBlocks(html: string): string[] {
  const raw = splitBlocks(stripOrphanTags(html.replace(/^(\s*<\/[^>]+>)+/, "")));
  const out: string[] = [];
  for (const block of raw) {
    const inner = innerOf(block);
    if (/^<(div|section|blockquote)(?:\s[^>]*)?>/i.test(block.trim()) && new RegExp(`<(${BLOCK_TAG})\\b`, "i").test(inner)) {
      out.push(...liftedBlocks(inner));
    } else {
      out.push(block);
    }
  }
  return out;
}

/**
 * Final pass used right before the trimmed Objective is inserted (auto
 * carry-forward, Copy SOAP, Copy Objective). No empty line at the start
 * or end. Exactly one <p><br></p> between sections. Every heading,
 * including the first, shares a <p> with its paragraph via a single <br>.
 */
export function normalizeCarriedObjective(html: string): string {
  if (!html || !html.trim()) return html;
  const blocks = liftedBlocks(html);
  type Item = { empty: boolean; html: string };
  const items: Item[] = blocks.map((b) => ({ empty: isVisuallyEmptyBlock(b) || EMPTY_BLOCK.test(b), html: b }));

  const sections: string[] = [];
  let i = 0;
  while (i < items.length && items[i].empty) i += 1; // drop leading empties
  while (i < items.length) {
    if (items[i].empty) {
      i += 1;
      continue;
    }
    const parts = [items[i].html];
    const firstInner = innerOf(items[i].html);
    i += 1;
    // Heading in its own block, maybe with empty lines under it: attach the
    // following paragraph and drop those empties so the first section is
    // as tight as the later ones.
    if (isHeadingOnlyInner(firstInner)) {
      while (i < items.length && items[i].empty) i += 1;
      if (i < items.length && !items[i].empty && !isHeadingOnlyInner(innerOf(items[i].html))) {
        parts.push(items[i].html);
        i += 1;
      }
    }
    const tight = tightSection(parts.join(""));
    if (tight) sections.push(tight);
    while (i < items.length && items[i].empty) i += 1; // trailing empties of this section dropped; a single blank is added on join
  }
  return sections.join(BLANK);
}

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
    const chunk = html.slice(r.start, r.end);
    const res = splitGenericMusculature(chunk, r.label);
    if (res) {
      split.set(i, res.html);
      res.regions.forEach((g) => muscRegions.add(g));
      return;
    }
    // Even if retitling fails, a palpation paragraph still means this region has musculature.
    allPalpationRegions(stripTags(chunk)).forEach((g) => muscRegions.add(g.toLowerCase()));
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
  const meaningful = keep.filter((r) => r.region || split.has(r.i) || stripTags(html.slice(r.start, r.end)).length > r.label.length + 2);
  if (!meaningful.length) return null;

  const out = joinSections(keep.map((r) => split.get(r.i) ?? html.slice(r.start, r.end)));
  const normalized = normalizeCarriedObjective(out);
  return stripTags(normalized) ? normalized : null;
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
