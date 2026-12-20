/**
 * Objective HTML text index + in-place Range of Motion (ROM) editing.
 *
 * NoteGoat's exam macros write ROM as labelled lines inside nested
 * <blockquote> blocks, with each measured number inside a macro prompt chip:
 *
 *   <blockquote><blockquote><strong><u>Cervical Range of Motion</u></strong></blockquote>
 *   <blockquote>Flexion: <span class="macro-prompt" ...>20</span>/60 Degrees | Extension: <span ...>10</span>/50 Degrees</blockquote>
 *   <blockquote>Right Lat. Flexion: <span ...>10</span>/45 Degrees | Left Lat. Flexion: <span ...>10</span>/45 Degrees</blockquote>
 *
 *   <strong><u>Ankle Range of Motion<br></u></strong>Flexion:  <span ...>0</span>/50 degrees  |  Extension:&nbsp;<span ...>20</span>/20 degrees
 *
 * A plain regex over the raw HTML cannot see "Flexion: 20/60" because tags and
 * entities sit between the label and the number. This module builds a plain
 * text view of the HTML with a map back to HTML offsets, finds each ROM
 * measurement (region + full movement label + value + "/normal"), and rewrites
 * ONLY the measured number (and the normal, when the caller gives one) in
 * place, keeping the macro chip, "/normal", units and punctuation.
 *
 * Pure, zero I/O.
 */

export interface HtmlTextIndex {
  /** Plain text (tags removed, <br> / block ends -> "\n", entities decoded). */
  plain: string;
  /** For each plain character: HTML offset where it starts. */
  start: number[];
  /** For each plain character: HTML offset just after it. */
  end: number[];
}

const BLOCK_END = /^<\/(?:p|div|li|h[1-6]|blockquote|tr|ul|ol|table|section|article)\b/i;
const BLOCK_START = /^<(?:p|div|li|h[1-6]|blockquote|tr|ul|ol|table|section|article)\b/i;

function decodeEntity(ent: string): string | null {
  const named: Record<string, string> = {
    "&nbsp;": " ",
    "&amp;": "&",
    "&lt;": "<",
    "&gt;": ">",
    "&quot;": '"',
    "&apos;": "'",
    "&deg;": "°",
    "&#39;": "'",
  };
  const lower = ent.toLowerCase();
  if (named[lower] !== undefined) return named[lower];
  let m = /^&#(\d+);$/.exec(ent);
  if (m) return String.fromCodePoint(Number(m[1]));
  m = /^&#x([0-9a-f]+);$/i.exec(ent);
  if (m) return String.fromCodePoint(parseInt(m[1], 16));
  return null;
}

/** Build the plain-text view of HTML plus the offset map back into the HTML. */
export function indexHtmlText(html: string): HtmlTextIndex {
  const src = html ?? "";
  let plain = "";
  const start: number[] = [];
  const end: number[] = [];
  const push = (ch: string, s: number, e: number) => {
    for (const c of ch) {
      plain += c;
      start.push(s);
      end.push(e);
    }
  };
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === "<") {
      const close = src.indexOf(">", i + 1);
      if (close === -1) {
        push(c, i, i + 1);
        i += 1;
        continue;
      }
      const tag = src.slice(i, close + 1);
      if (/^<br\b/i.test(tag) || BLOCK_END.test(tag) || BLOCK_START.test(tag)) {
        if (plain && !plain.endsWith("\n")) push("\n", i, close + 1);
      }
      i = close + 1;
      continue;
    }
    if (c === "&") {
      const semi = src.indexOf(";", i + 1);
      if (semi !== -1 && semi - i <= 10) {
        const decoded = decodeEntity(src.slice(i, semi + 1));
        if (decoded !== null) {
          push(decoded === "\u00a0" ? " " : decoded, i, semi + 1);
          i = semi + 1;
          continue;
        }
      }
    }
    push(c, i, i + 1);
    i += 1;
  }
  return { plain, start, end };
}

/** HTML offset range covering plain characters [from, to). */
export function htmlRangeFor(idx: HtmlTextIndex, from: number, to: number): { start: number; end: number } {
  const s = idx.start[from] ?? (idx.end.length ? idx.end[idx.end.length - 1] : 0);
  const e = to > from ? idx.end[to - 1] : s;
  return { start: s, end: e };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g, "\\$&");
}

/**
 * Find "needle" in the HTML even when inline tags / entities split it, and
 * return the HTML range of the match. Whitespace in the needle matches any
 * whitespace run. "within" limits the plain-text search window.
 */
export function findTextInHtml(
  html: string,
  needle: string,
  within?: { from: number; to: number },
): { start: number; end: number; plainFrom: number; plainTo: number } | null {
  const n = needle.trim();
  if (!n) return null;
  const idx = indexHtmlText(html);
  const pattern = n
    .split(/\s+/)
    .map(escapeRegExp)
    .join("[\\s]+");
  const re = new RegExp(pattern, "i");
  const from = within?.from ?? 0;
  const to = within?.to ?? idx.plain.length;
  const window = idx.plain.slice(from, to);
  const m = re.exec(window);
  if (!m) return null;
  const plainFrom = from + m.index;
  const plainTo = plainFrom + m[0].length;
  const r = htmlRangeFor(idx, plainFrom, plainTo);
  return { ...r, plainFrom, plainTo };
}

// ---------------------------------------------------------------------------
// ROM measurements
// ---------------------------------------------------------------------------

export interface RomHtmlMeasure {
  /** Region label, e.g. "Cervical", "Ankle", "Left Shoulder" ("" when unknown). */
  region: string;
  /** Movement exactly as written, e.g. "Right Lat. Flexion". */
  movement: string;
  degrees: number;
  normal?: number;
  pain?: "with pain" | "without pain" | "pain-limited";
  /** Plain-text offsets of the measured number. */
  valueFrom: number;
  valueTo: number;
  /** Plain-text offsets of the "/normal" denominator number, when written. */
  normalFrom?: number;
  normalTo?: number;
  /** Plain offset of the start of the movement label. */
  labelFrom: number;
  /** True for "40 degrees in anterior flexion" narrative wording. */
  narrative?: boolean;
}

const SIDE = "(?:right|left|rt\\.?|lt\\.?|bilateral|b\\/l)";
const MOVE_WORD =
  "(?:dorsi[\\s-]?flexion|plantar[\\s-]?flexion|hyper[\\s-]?extension|flexion|extension|rotation|bending|abduction|adduction|inversion|eversion|pronation|supination|deviation|tilt|elevation|depression)";
const MODIFIER =
  "(?:(?:lateral|lat\\.?|side|anterior|posterior|forward|backward|internal|external|medial|radial|ulnar)[\\s-]+)?";
/** Full movement label: optional side + optional modifier + movement (+ trailing side). */
const LABEL = "(?:(" + SIDE + ")\\s+)?(" + MODIFIER + MOVE_WORD + ")(?:\\s+(?:to\\s+the\\s+)?(" + SIDE + ")(?![a-z]))?";
const UNIT = "(?:°|º|degrees?|degs?\\.?)";
const LABELLED_VALUE = new RegExp(
  "(?<![a-z])" + LABEL + "\\s*(?::|=|-|–)?\\s*(\\d{1,3}(?:\\.\\d+)?)\\s*" + UNIT + "?\\s*(?:\\/\\s*(\\d{1,3})\\s*" + UNIT + "?)?",
  "gi",
);
/** Narrative: "40 degrees in anterior flexion", "25° of left lateral rotation". */
const VALUE_FIRST = new RegExp(
  "(?<![\\d\\/])(\\d{1,3}(?:\\.\\d+)?)\\s*" + UNIT + "\\s+(?:in|of|into)\\s+(?:the\\s+)?" + LABEL + "(?![a-z])",
  "gi",
);
const PAIN_AFTER = /^\s*(?:\(|,)?\s*(without pain|with no pain|pain[- ]limited|limited by pain|with pain|painful)\b/i;

const REGION_WORDS_RE =
  /\b((?:left|right|bilateral)\s+)?(cervical|thoracic|thoracolumbar|lumbar|lumbosacral|sacroiliac|shoulders?|knees?|hips?|ankles?(?:\s*\/\s*foot)?|wrists?(?:\s*\/\s*hand)?|elbows?)\b/i;

const ROM_HEADING = /\b(?:range\s+of\s+motion|rom)\b/i;
const OTHER_HEADING =
  /\b(?:orthop(?:a)?edic|musculature|palpation|neurological|vitals|history|impression|diagnos[ie]s|assessment|exam)\b/i;

function titleCase(s: string): string {
  return s
    .trim()
    .replace(/\s+/g, " ")
    .split(" ")
    .map((w) =>
      w.includes("/")
        ? w
            .split("/")
            .map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase())
            .join("/")
        : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase(),
    )
    .join(" ");
}

/** Canonical region key: "Left Ankle/Foot" -> "ankle", "Cervical Spine" -> "cervical". */
export function romRegionKey(region: string): string {
  const t = (region ?? "").toLowerCase();
  if (/cervical|neck|c-?spine/.test(t)) return "cervical";
  if (/thoracolumbar/.test(t)) return "thoracolumbar";
  if (/thoracic|mid-?back|t-?spine/.test(t)) return "thoracic";
  if (/lumbar|low(?:er)?\s*back|l-?spine/.test(t)) return "lumbar";
  if (/ankle|foot/.test(t)) return "ankle";
  if (/shoulder/.test(t)) return "shoulder";
  if (/knee/.test(t)) return "knee";
  if (/hip/.test(t)) return "hip";
  if (/elbow/.test(t)) return "elbow";
  if (/wrist|hand/.test(t)) return "wrist";
  if (/sacroiliac|si joint/.test(t)) return "sacroiliac";
  return t.replace(/\b(?:left|right|bilateral|spine)\b/g, "").replace(/[^a-z]+/g, " ").trim();
}

function sideOf(region: string): string {
  const m = /\b(left|right|bilateral)\b/i.exec(region ?? "");
  return m ? m[1].toLowerCase() : "";
}

/** Canonical movement key: "Rt. Lat. Flexion" -> "right lateral flexion". */
export function romMovementKey(movement: string): string {
  return (movement ?? "")
    .toLowerCase()
    .replace(/\brt\.?(?=\s|$)/g, "right")
    .replace(/\blt\.?(?=\s|$)/g, "left")
    .replace(/\bb\/l\b/g, "bilateral")
    .replace(/\blat\b\.?/g, "lateral")
    .replace(/\bside[\s-]*bending\b/g, "lateral flexion")
    .replace(/\blateral bending\b/g, "lateral flexion")
    .replace(/\bdorsi[\s-]?flexion\b/g, "dorsiflexion")
    .replace(/\bplantar[\s-]?flexion\b/g, "plantarflexion")
    .replace(/\bhyper[\s-]?extension\b/g, "hyperextension")
    .replace(/\b(?:forward|anterior)\s+flexion\b/g, "flexion")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Move a trailing side in front: "lateral flexion left" -> "left lateral flexion". */
function normalizeSideOrder(key: string): string {
  const m = /^(.*\S)\s+(right|left)$/.exec(key);
  if (m && !/^(right|left|bilateral)\b/.test(m[1])) return m[2] + " " + m[1];
  return key;
}

function painOf(text: string): RomHtmlMeasure["pain"] | undefined {
  const m = PAIN_AFTER.exec(text);
  if (!m) return undefined;
  const w = m[1].toLowerCase();
  if (/without|no pain/.test(w)) return "without pain";
  if (/limit/.test(w)) return "pain-limited";
  return "with pain";
}

function labelOf(side: string | undefined, core: string, trailing: string | undefined): string {
  return [side, core, trailing]
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Find every ROM measurement written in Objective HTML, with exact offsets.
 * Region comes from the nearest preceding heading that names a region
 * ("Cervical Range of Motion", "Ankle/Foot Exam- left", "Lumbar Spine").
 */
export function findRomMeasuresInHtml(html: string): { idx: HtmlTextIndex; measures: RomHtmlMeasure[] } {
  const idx = indexHtmlText(html);
  const plain = idx.plain;
  const measures: RomHtmlMeasure[] = [];
  const lines = plain.split("\n");
  let offset = 0;
  let currentRegion = "";
  let currentSide = "";
  for (const line of lines) {
    const trimmed = line.trim();
    const regionMatch = REGION_WORDS_RE.exec(trimmed);
    const isHeadingLike =
      trimmed.length > 0 &&
      trimmed.length < 80 &&
      (ROM_HEADING.test(trimmed) ||
        OTHER_HEADING.test(trimmed) ||
        (!/\d/.test(trimmed) && !/[.!?]\s*$/.test(trimmed) && trimmed.split(/\s+/).length <= 6));
    if (regionMatch && isHeadingLike) {
      currentRegion = titleCase(regionMatch[2]);
      currentSide = (regionMatch[1] ?? "").trim().toLowerCase() || sideOf(trimmed.slice(regionMatch.index + regionMatch[0].length));
    }
    // A narrative sentence that names its own region ("Range of motion of the
    // cervical spine is 40 degrees in anterior flexion ...") uses that region.
    const sentenceRegion = regionMatch && !isHeadingLike ? titleCase(regionMatch[2]) : "";
    const regionLabel = sentenceRegion
      ? sentenceRegion
      : currentRegion
        ? currentSide
          ? titleCase(currentSide) + " " + currentRegion
          : currentRegion
        : "";

    const taken: Array<[number, number]> = [];
    const overlaps = (a: number, b: number) => taken.some(([x, y]) => a < y && b > x);

    LABELLED_VALUE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = LABELLED_VALUE.exec(line))) {
      const [full, side, core, trailing, value, normal] = m;
      const from = m.index;
      const to = from + full.length;
      if (overlaps(from, to)) continue;
      taken.push([from, to]);
      // Position of the measured number: first number after the label.
      const labelEnd = full.search(/\d/);
      const vFrom = offset + from + labelEnd;
      const vTo = vFrom + value.length;
      const meas: RomHtmlMeasure = {
        region: regionLabel,
        movement: labelOf(side, core, trailing),
        degrees: Number(value),
        valueFrom: vFrom,
        valueTo: vTo,
        labelFrom: offset + from,
      };
      if (normal !== undefined) {
        meas.normal = Number(normal);
        const slash = plain.indexOf("/", vTo);
        const nFrom = plain.indexOf(normal, slash + 1);
        meas.normalFrom = nFrom;
        meas.normalTo = nFrom + normal.length;
      }
      const pain = painOf(line.slice(to));
      if (pain) meas.pain = pain;
      measures.push(meas);
    }

    VALUE_FIRST.lastIndex = 0;
    while ((m = VALUE_FIRST.exec(line))) {
      const [full, value, side, core, trailing] = m;
      const from = m.index;
      const to = from + full.length;
      if (overlaps(from, to)) continue;
      taken.push([from, to]);
      const vFrom = offset + from;
      const meas: RomHtmlMeasure = {
        region: regionLabel,
        movement: labelOf(side, core, trailing),
        degrees: Number(value),
        valueFrom: vFrom,
        valueTo: vFrom + value.length,
        labelFrom: offset + from + full.indexOf(core),
      };
      const normalAfter = /^\s*\(?\s*normal\s*(?:is|=|:)?\s*(\d{1,3})/i.exec(line.slice(to));
      if (normalAfter) meas.normal = Number(normalAfter[1]);
      const pain = painOf(line.slice(to));
      if (pain) meas.pain = pain;
      meas.narrative = true;
      measures.push(meas);
    }
    offset += line.length + 1;
  }
  measures.sort((a, b) => a.valueFrom - b.valueFrom);
  return { idx, measures };
}

export interface RomHtmlUpdate {
  region: string;
  movement: string;
  degrees?: number;
  normal?: number;
  pain?: "with pain" | "without pain" | "pain-limited";
}

export interface RomHtmlEditResult {
  html: string;
  applied: boolean;
  /** The measurement as it was before the edit (when found). */
  before?: RomHtmlMeasure;
  /** True when the movement exists in the note but the request was ambiguous (e.g. "Rotation" with both Right and Left Rotation). */
  ambiguous?: boolean;
  /** True when the region has ROM written in the note. */
  regionPresent?: boolean;
}

function ankleAlias(key: string): string | null {
  if (key === "flexion") return "dorsiflexion";
  if (key === "dorsiflexion") return "flexion";
  if (key === "extension") return "plantarflexion";
  if (key === "plantarflexion") return "extension";
  return null;
}

/**
 * Pick the measurement an update refers to. Exact canonical label match only
 * (so "Right Lat. Flexion" never matches plain "Flexion"); ankle Flexion /
 * Dorsiflexion and Extension / Plantarflexion are treated as the same motion.
 */
export function matchRomMeasure(
  measures: readonly RomHtmlMeasure[],
  update: { region: string; movement: string },
): { match?: RomHtmlMeasure; ambiguous?: boolean; regionPresent: boolean } {
  const rKey = romRegionKey(update.region);
  const wantSide = sideOf(update.region);
  const inRegion = measures.filter((m) => romRegionKey(m.region) === rKey);
  const sided = wantSide
    ? inRegion.filter((m) => !sideOf(m.region) || sideOf(m.region) === wantSide || sideOf(m.region) === "bilateral")
    : inRegion;
  const pool = sided.length ? sided : inRegion;
  const regionPresent = inRegion.length > 0;
  const want = normalizeSideOrder(romMovementKey(update.movement));
  let hits = pool.filter((m) => normalizeSideOrder(romMovementKey(m.movement)) === want);
  if (!hits.length && rKey === "ankle") {
    const alias = ankleAlias(want);
    if (alias) hits = pool.filter((m) => normalizeSideOrder(romMovementKey(m.movement)) === alias);
  }
  if (!hits.length && wantSide && !/^(right|left)\b/.test(want)) {
    // Region carries the side ("Right Shoulder", "External Rotation").
  }
  if (!hits.length && !/^(?:right|left)\b/.test(want)) {
    // "Rotation" / "Lateral Flexion" without a side: match only when the note has exactly one such motion.
    const loose = pool.filter(
      (m) => normalizeSideOrder(romMovementKey(m.movement)).replace(/^(?:right|left|bilateral)\s+/, "") === want,
    );
    if (loose.length === 1) hits = loose;
    else if (loose.length > 1) return { ambiguous: true, regionPresent };
  }
  if (hits.length > 1 && wantSide) {
    const exactSide = hits.filter((m) => sideOf(m.region) === wantSide);
    if (exactSide.length) hits = exactSide;
  }
  if (!hits.length) return { regionPresent };
  return { match: hits[0], regionPresent };
}

/**
 * Edit one ROM measurement in place. Returns applied=false when the
 * measurement is not written in the note.
 */
export function editRomMeasureInHtml(html: string, update: RomHtmlUpdate): RomHtmlEditResult {
  const { idx, measures } = findRomMeasuresInHtml(html);
  const { match, ambiguous, regionPresent } = matchRomMeasure(measures, update);
  if (!match) return { html, applied: false, regionPresent, ...(ambiguous ? { ambiguous } : {}) };

  const edits: Array<{ from: number; to: number; text: string }> = [];
  if (typeof update.degrees === "number") {
    const v = htmlRangeFor(idx, match.valueFrom, match.valueTo);
    edits.push({ from: v.start, to: v.end, text: String(update.degrees) });
  }
  if (typeof update.normal === "number") {
    if (match.normalFrom !== undefined && match.normalTo !== undefined) {
      const n = htmlRangeFor(idx, match.normalFrom, match.normalTo);
      edits.push({ from: n.start, to: n.end, text: String(update.normal) });
    } else {
      const v = htmlRangeFor(idx, match.valueFrom, match.valueTo);
      let at = v.end;
      const chipClose = /^<\/span>/i.exec(html.slice(at));
      if (chipClose) {
        const chipStart = html.lastIndexOf("<span", v.start);
        if (chipStart !== -1 && /macro-prompt/.test(html.slice(chipStart, v.start))) at += chipClose[0].length;
      }
      const unit = new RegExp("^\\s*" + UNIT, "i").exec(html.slice(at));
      if (unit) at += unit[0].length;
      edits.push({ from: at, to: at, text: "/" + update.normal });
    }
  }
  if (update.pain) {
    const tailFrom = match.normalTo ?? match.valueTo;
    const tail = idx.plain.slice(tailFrom, tailFrom + 40);
    const pm = /^[^\n|]*?\b(without pain|with no pain|pain[- ]limited|limited by pain|with pain)\b/i.exec(tail);
    if (pm) {
      const pFrom = tailFrom + pm.index + pm[0].length - pm[1].length;
      const r = htmlRangeFor(idx, pFrom, pFrom + pm[1].length);
      edits.push({ from: r.start, to: r.end, text: update.pain });
    }
  }
  if (!edits.length) return { html, applied: true, before: match, regionPresent };

  edits.sort((a, b) => b.from - a.from || b.to - a.to);
  let out = html;
  for (const e of edits) out = out.slice(0, e.from) + e.text + out.slice(e.to);
  return { html: out, applied: true, before: match, regionPresent };
}

/**
 * Where to insert a ROM line for a measurement that is not written yet:
 * right after the last line of that region's Range of Motion block.
 * Returns an HTML offset, or null when the region has no ROM block.
 */
export function romBlockInsertPoint(
  html: string,
  region: string,
): { offset: number; blockTag: "blockquote" | "p" | "br" } | null {
  const { idx, measures } = findRomMeasuresInHtml(html);
  const rKey = romRegionKey(region);
  const lines: Array<{ text: string; from: number; to: number }> = [];
  let off = 0;
  for (const line of idx.plain.split("\n")) {
    lines.push({ text: line.trim(), from: off, to: off + line.length });
    off += line.length + 1;
  }
  let currentRegion = "";
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].text;
    const rm = REGION_WORDS_RE.exec(t);
    if (rm && t.length < 80) currentRegion = rm[2];
    const headingRegion = ROM_HEADING.test(t) && rm ? rm[2] : currentRegion;
    const isHeading = ROM_HEADING.test(t) && t.length < 80 && !/[.!?]\s*\S/.test(t) && !/\d/.test(t);
    if (!isHeading || romRegionKey(headingRegion) !== rKey) continue;
    let last = i;
    for (let j = i + 1; j < lines.length; j++) {
      const lt = lines[j].text;
      if (!lt) continue;
      if (ROM_HEADING.test(lt) || OTHER_HEADING.test(lt) || (REGION_WORDS_RE.test(lt) && !/\d/.test(lt))) break;
      const hasMeasure = measures.some((mm) => mm.labelFrom >= lines[j].from && mm.labelFrom <= lines[j].to);
      const headingHasMeasure = j === i;
      void headingHasMeasure;
      if (!hasMeasure) break;
      last = j;
    }
    const endPlain = Math.max(lines[last].from, lines[last].to);
    const lineEnd = endPlain > lines[last].from ? idx.end[endPlain - 1] : idx.start[lines[last].from] ?? html.length;
    const rest = html.slice(lineEnd);
    const close = /^\s*<\/(blockquote|p|div|li)>/i.exec(rest);
    if (close) {
      const tag = close[1].toLowerCase();
      const at = lineEnd + close[0].length - ("</" + close[1] + ">").length;
      return { offset: at, blockTag: tag === "blockquote" ? "blockquote" : "p" };
    }
    return { offset: lineEnd, blockTag: "br" };
  }
  return null;
}
