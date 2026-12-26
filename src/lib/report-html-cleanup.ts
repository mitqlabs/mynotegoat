import { parseServerHtmlDocument } from "@/lib/server-html-dom";

/**
 * Post-processing for generated narrative reports (patient page →
 * Reports → Generate Narrative).
 *
 * Two layout jobs (the report's words are left alone, apart from the narrow
 * accuracy failsafes near the bottom of this file: unsupported imaging
 * claims, a pasted-twice paragraph and stale re-exam frequencies):
 *
 * 1. Empty sections disappear. When a section heading (a bold line such
 *    as "Spinal Decompression", or a "Label:" line in plain templates)
 *    is followed only by auto-fields that came out empty, the heading
 *    and its blank body are removed, so nobody has to remember to delete
 *    a heading with nothing under it. Sections that contain any real
 *    text — typed into the template or produced by a field — are kept.
 *
 * 2. Spacing is made consistent. Templates built in the rich-text editor
 *    mix several kinds of spacing (empty `<blockquote><br></blockquote>`
 *    spacers, a `<br>` at the start of a block, literal blank lines that
 *    show because the report renders with `white-space: pre-wrap`, and
 *    nothing at all). After cleanup every section heading has exactly
 *    one blank line above it and none below it, and no run of blank
 *    lines is ever longer than one line.
 *
 * Runs in the browser with the browser's DOMParser. On the server (no
 * DOMParser, e.g. G.O.A.T.+ goat_generate_report_pdf) it runs the exact
 * same cleanup on a zero-dependency server HTML document
 * (src/lib/server-html-dom.ts), so G.O.A.T.+ PDFs match the on-site preview.
 */

/** Marks the spot where an auto-field resolved empty. A private-use
 *  character, so it can never collide with real report text. */
export const EMPTY_TOKEN_MARK = "\uE000";

/** Replace every plain `{{TOKEN}}` whose value is missing or blank with
 *  the empty-field marker, so the cleanup can tell "a field was empty
 *  here" apart from "the template author left this blank on purpose".
 *  `{{#if}}` / `{{/if}}` markers are left untouched. */
export function markEmptyTemplateTokens(body: string, context: Record<string, string>): string {
  return body.replace(/\{\{\s*([A-Z0-9_]+)\s*\}\}/g, (match, tokenRaw: string) => {
    const value = context[tokenRaw.toUpperCase()];
    return typeof value === "string" && value.trim().length > 0 ? match : EMPTY_TOKEN_MARK;
  });
}

const BLOCK_TAGS = new Set([
  "ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "CENTER", "DD", "DIV", "DL", "DT", "FIELDSET",
  "FIGCAPTION", "FIGURE", "FOOTER", "FORM", "H1", "H2", "H3", "H4", "H5", "H6", "HEADER", "HR",
  "LI", "MAIN", "NAV", "OL", "P", "PRE", "SECTION", "TABLE", "TBODY", "TD", "TFOOT", "TH",
  "THEAD", "TR", "UL",
]);
const OBJECT_TAGS = new Set(["IMG", "HR", "SVG", "CANVAS", "VIDEO", "IFRAME", "INPUT", "OBJECT", "EMBED"]);
const BOLD_TAGS = new Set(["B", "STRONG", "H1", "H2", "H3", "H4", "H5", "H6"]);
/** Elements that are meaningful even with no text inside. */
const KEEP_WHEN_EMPTY = new Set([
  "BR", "IMG", "HR", "LI", "TD", "TH", "TR", "TABLE", "TBODY", "THEAD", "TFOOT", "COL", "COLGROUP",
  "INPUT", "SVG", "CANVAS", "VIDEO", "IFRAME", "OBJECT", "EMBED",
]);

type Segment = { node: Text; start: number; end: number; bold: boolean };
type Terminator =
  | { kind: "br"; el: Element }
  | { kind: "nl"; node: Text; offset: number }
  | { kind: "soft" };

interface Line {
  segs: Segment[];
  term: Terminator;
  hasObject: boolean;
  inList: boolean;
}

// Invisible characters: whitespace, nbsp, zero-width chars, the marker.
const INVISIBLE_RE = /[\s\u00a0\u200b\u200c\u200d\u2060\ufeff\uE000]/g;

function segText(seg: Segment) {
  return seg.node.data.slice(seg.start, seg.end);
}
function lineText(line: Line) {
  return line.segs.map(segText).join("");
}
function visibleText(text: string) {
  return text.replace(INVISIBLE_RE, "");
}
function lineHasContent(line: Line) {
  return line.hasObject || visibleText(lineText(line)).length > 0;
}
function lineHasMark(line: Line) {
  return lineText(line).includes(EMPTY_TOKEN_MARK);
}
/** A visible empty line: a forced break (br / newline) with nothing on
 *  it, or a block whose only text is spaces / &nbsp;. Empty block
 *  boundaries take no height and are never recorded as lines. */
function lineIsBlank(line: Line) {
  if (lineHasContent(line) || lineHasMark(line)) return false;
  return line.term.kind !== "soft" || line.segs.some((seg) => seg.end > seg.start);
}
function headingText(line: Line) {
  return lineText(line).replace(INVISIBLE_RE, " ").replace(/\s+/g, " ").trim();
}
function lineIsAllBold(line: Line) {
  const visible = line.segs.filter((seg) => visibleText(segText(seg)).length > 0);
  return visible.length > 0 && visible.every((seg) => seg.bold);
}
function isBoldHeading(line: Line) {
  // Specialist recommendation headings ("Cervical", "Alternatives") are card-style
  // labels inside their own block, not section headings: no extra spacing around them.
  if (line.segs[0]?.node.parentElement?.closest("[data-rec-block]")) return false;
  if (line.inList || line.hasObject || lineHasMark(line) || !lineIsAllBold(line)) return false;
  const text = headingText(line);
  // Dates / numbered rows ("01/02/2026 (Re-Exam)") are row labels, not headings.
  return text.length > 0 && text.length <= 100 && !/^\d/.test(text);
}
/** Headings that get the "one blank line above" treatment. Bold lines
 *  ending in ":" are inline lead-ins ("Cervical:", "Research title:"),
 *  so their spacing is left exactly as written. */
function isSpacingHeading(line: Line) {
  return isBoldHeading(line) && headingText(line).length <= 80 && !/:$/.test(headingText(line));
}
/** Headings whose section may be removed when empty: bold headings, or
 *  a short "Label:" line on its own (plain-text templates). */
function isRemovableHeading(line: Line) {
  if (isBoldHeading(line)) return true;
  if (line.inList || line.hasObject || lineHasMark(line) || !lineHasContent(line)) return false;
  const text = headingText(line);
  return text.length <= 60 && /^[A-Za-z]/.test(text) && /:$/.test(text);
}

function isBoldElement(el: Element) {
  if (BOLD_TAGS.has(el.tagName)) return true;
  const weight = (el as HTMLElement).style?.fontWeight ?? "";
  return weight === "bold" || weight === "bolder" || Number(weight) >= 600;
}

function buildLines(root: Element): Line[] {
  const lines: Line[] = [];
  const newLine = (inList: boolean): Line => ({ segs: [], term: { kind: "soft" }, hasObject: false, inList });
  let current = newLine(false);
  const flush = (term: Terminator, inList: boolean) => {
    if (term.kind === "soft" && current.segs.length === 0 && !current.hasObject) {
      current = newLine(inList);
      return;
    }
    current.term = term;
    lines.push(current);
    current = newLine(inList);
  };

  const walk = (node: Node, bold: boolean, inList: boolean) => {
    if (node.nodeType === 3) {
      const text = node as Text;
      const data = text.data;
      if (inList) current.inList = true;
      let pos = 0;
      for (let idx = data.indexOf("\n"); idx !== -1; idx = data.indexOf("\n", pos)) {
        if (idx > pos) current.segs.push({ node: text, start: pos, end: idx, bold });
        flush({ kind: "nl", node: text, offset: idx }, inList);
        pos = idx + 1;
      }
      if (pos < data.length) current.segs.push({ node: text, start: pos, end: data.length, bold });
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const tag = el.tagName.toUpperCase();
    if (tag === "BR") {
      if (inList) current.inList = true;
      flush({ kind: "br", el }, inList);
      return;
    }
    if (tag === "SCRIPT" || tag === "STYLE" || tag === "TEMPLATE") return;
    const isBlock = BLOCK_TAGS.has(tag);
    const childList = inList || tag === "LI" || tag === "OL" || tag === "UL";
    if (isBlock) flush({ kind: "soft" }, childList);
    if (OBJECT_TAGS.has(tag)) {
      current.hasObject = true;
      if (isBlock) flush({ kind: "soft" }, inList);
      return;
    }
    const childBold = bold || isBoldElement(el);
    el.childNodes.forEach((child) => walk(child, childBold, childList));
    if (isBlock) flush({ kind: "soft" }, inList);
  };

  root.childNodes.forEach((child) => walk(child, false, false));
  flush({ kind: "soft" }, false);
  return lines;
}

/** Collects text deletions so offsets stay valid until they're applied. */
class TextEdits {
  private ranges = new Map<Text, Array<{ start: number; end: number; insert: string }>>();
  private brs: Element[] = [];

  cut(node: Text, start: number, end: number, insert = "") {
    if (end <= start && !insert) return;
    const list = this.ranges.get(node) ?? [];
    list.push({ start, end, insert });
    this.ranges.set(node, list);
  }

  removeLine(line: Line) {
    for (const seg of line.segs) this.cut(seg.node, seg.start, seg.end);
    this.removeTerminator(line);
  }

  removeTerminator(line: Line) {
    if (line.term.kind === "br") this.brs.push(line.term.el);
    else if (line.term.kind === "nl") this.cut(line.term.node, line.term.offset, line.term.offset + 1);
  }

  apply() {
    for (const [node, list] of this.ranges) {
      let data = node.data;
      list
        .sort((a, b) => b.start - a.start)
        .forEach(({ start, end, insert }) => {
          data = data.slice(0, start) + insert + data.slice(end);
        });
      node.data = data;
    }
    for (const br of this.brs) br.remove();
    const changed = this.ranges.size > 0 || this.brs.length > 0;
    this.ranges.clear();
    this.brs = [];
    return changed;
  }
}

/** Remove a heading plus its body when the body holds nothing but
 *  empty auto-fields. Repeats so a parent heading whose sub-sections
 *  all vanished goes too (its body is then only empty-field markers). */
function removeEmptySections(root: Element) {
  for (let pass = 0; pass < 20; pass++) {
    const lines = buildLines(root);
    const edits = new TextEdits();
    let removed = false;
    for (let i = 0; i < lines.length; i++) {
      if (!isRemovableHeading(lines[i])) continue;
      // A bold heading owns everything up to the next heading. A plain
      // "Label:" line (plain-text templates) owns only the lines up to
      // the next blank line, the way those templates separate sections.
      const plainLabel = !isBoldHeading(lines[i]);
      let end = i + 1;
      while (end < lines.length && !isRemovableHeading(lines[end])) {
        if (plainLabel && lineIsBlank(lines[end])) {
          end++; // the blank line separating it from the next section goes with it
          break;
        }
        end++;
      }
      const body = lines.slice(i + 1, end);
      const bodyIsEmpty = body.length > 0 && body.some(lineHasMark) && body.every((line) => !lineHasContent(line));
      if (!bodyIsEmpty) continue;
      // Leave one marker where the heading was so an enclosing heading
      // can see that this spot held an (empty) field.
      const [firstSeg, ...restSegs] = lines[i].segs;
      edits.cut(firstSeg.node, firstSeg.start, firstSeg.end, EMPTY_TOKEN_MARK);
      restSegs.forEach((seg) => edits.cut(seg.node, seg.start, seg.end));
      edits.removeTerminator(lines[i]);
      body.forEach((line) => edits.removeLine(line));
      removed = true;
      i = end - 1;
    }
    edits.apply();
    if (!removed) break;
  }
}

function stripMarks(root: Element) {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
  const texts: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) texts.push(node as Text);
  texts.forEach((text) => {
    if (text.data.includes(EMPTY_TOKEN_MARK)) text.data = text.data.split(EMPTY_TOKEN_MARK).join("");
  });
}

/** Drop elements left with no text and no line breaks / images inside
 *  (e.g. the `<b><u></u></b>` an empty conditional section leaves). */
function removeEmptyElements(root: Element) {
  const all = Array.from(root.querySelectorAll("*")).reverse();
  for (const el of all) {
    if (KEEP_WHEN_EMPTY.has(el.tagName.toUpperCase())) continue;
    if (el.textContent !== "") continue;
    if (el.querySelector("br, img, hr, li, table, input, svg, canvas, video, iframe, object, embed")) continue;
    el.remove();
  }
}

function normalizeSpacing(root: Element) {
  // Pass 1: trim runs of blank lines.
  {
    const lines = buildLines(root);
    const edits = new TextEdits();
    let i = 0;
    while (i < lines.length) {
      if (!lineIsBlank(lines[i])) {
        i++;
        continue;
      }
      let end = i;
      while (end < lines.length && lineIsBlank(lines[end])) end++;
      const prev = lines.slice(0, i).reverse().find(lineHasContent);
      const next = lines.slice(end).find(lineHasContent);
      const keep = !prev || !next ? 0 : isSpacingHeading(next) ? 1 : isSpacingHeading(prev) ? 0 : 1;
      for (let k = i; k < end - keep; k++) edits.removeLine(lines[k]);
      i = end;
    }
    edits.apply();
    removeEmptyElements(root);
  }
  // Pass 2: give every heading that has no blank line above it one.
  {
    const lines = buildLines(root);
    const doc = root.ownerDocument;
    const needsGap: Segment[] = [];
    let sawContent = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!lineHasContent(line)) continue;
      if (sawContent && isSpacingHeading(line) && !lineIsBlank(lines[i - 1])) needsGap.push(line.segs[0]);
      sawContent = true;
    }
    // Insert back to front so splitting a text node never shifts the
    // offsets of a heading still waiting earlier in the same node.
    needsGap.reverse().forEach((seg) => {
      const target = seg.start > 0 ? seg.node.splitText(seg.start) : seg.node;
      target.parentNode?.insertBefore(doc.createElement("br"), target);
    });
  }
}

/**
 * PI Discharge Discussion: "MRI report returned positive findings. Patient was
 * referred to {{SPECIALIST_NAME}}." When there is no specialist / pain
 * management referral, SPECIALIST_NAME renders as "-" (or blank, "—", "N/A",
 * "none"), which printed "Patient was referred to -.". Drop that referral
 * sentence entirely in that case; with a real doctor name it is untouched.
 */
const BLANK_REFERRAL_SENTENCE = /[ \t\u00a0]*\bPatient was referred to[ \t\u00a0]*(?:[-\u2010-\u2015\u2212]|n\s*\/\s*a|none)?[ \t\u00a0]*\.(?!\S)/gi;
const BLANK_NAMES = new Set(["", "-", "n/a", "na", "none"]);

function isBlankReferralName(name: string): boolean {
  const n = name.replace(/[\u00a0\u200b\uE000]/g, " ").replace(/[\u2010-\u2015\u2212]/g, "-").replace(/\s+/g, " ").trim().toLowerCase();
  return BLANK_NAMES.has(n) || /^-+$/.test(n);
}

function omitBlankSpecialistReferralInRoot(root: Element): void {
  if (!/referred to/i.test(root.textContent ?? "")) return;
  const doc = root.ownerDocument;
  const before = root.textContent ?? "";
  const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
  const texts: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) texts.push(node as Text);
  // Sentence inside one text node (the normal case).
  for (const t of texts) {
    if (/referred to/i.test(t.data)) t.data = t.data.replace(BLANK_REFERRAL_SENTENCE, "");
  }
  // Sentence split across inline tags (e.g. the "-" inside its own <span>):
  // work on each block's combined text.
  const blocks = [root, ...Array.from(root.querySelectorAll("*")).filter((el) => BLOCK_TAGS.has(el.tagName.toUpperCase()))];
  for (const block of blocks) {
    const nodes: Text[] = [];
    const w = doc.createTreeWalker(block, 4);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      // Only text that belongs directly to this block (not nested blocks).
      let owner: Element | null = (n as Text).parentElement;
      while (owner && owner !== block && !BLOCK_TAGS.has(owner.tagName.toUpperCase())) owner = owner.parentElement;
      if (owner === block) nodes.push(n as Text);
    }
    if (nodes.length < 2) continue;
    let joined = "";
    const spans = nodes.map((n) => {
      const start = joined.length;
      joined += n.data;
      return { n, start, end: joined.length };
    });
    const re = /[ \t\u00a0]*\bPatient was referred to\b([^.]*?)\./gi;
    const cuts: Array<{ start: number; end: number }> = [];
    for (let m = re.exec(joined); m; m = re.exec(joined)) {
      if (isBlankReferralName(m[1])) cuts.push({ start: m.index, end: m.index + m[0].length });
    }
    for (const c of cuts.reverse()) {
      for (const sp of spans) {
        const a = Math.max(c.start, sp.start);
        const b = Math.min(c.end, sp.end);
        if (b > a) sp.n.data = sp.n.data.slice(0, a - sp.start) + sp.n.data.slice(b - sp.start);
      }
    }
  }
  if ((root.textContent ?? "") !== before) tidyAfterReferralRemoval(root);
}

/** After dropping a blank referral sentence: collapse doubled spaces and
 *  drop spaces left at the start of a paragraph / line. */
function tidyAfterReferralRemoval(root: Element): void {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, 4);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n as Text;
    t.data = t.data.replace(/([^\s\u00a0])[ \t\u00a0]{2,}(?=\S)/g, "$1 ");
    // Start of a block, or right after a <br>: no leading spaces.
    const parent = t.parentElement;
    // (previousSibling is not implemented by the server DOM parser.)
    const sibs: Node[] = parent ? Array.from(parent.childNodes) : [];
    let prevIdx = sibs.indexOf(t) - 1;
    let prev: Node | null = prevIdx >= 0 ? sibs[prevIdx] : null;
    // Skip emptied inline wrappers (e.g. the <b></b> that held the "-").
    while (prev && prev.nodeType === 1 && !BLOCK_TAGS.has((prev as Element).tagName.toUpperCase()) && (prev as Element).tagName.toUpperCase() !== "BR" && ((prev as Element).textContent ?? "") === "") {
      prevIdx--;
      prev = prevIdx >= 0 ? sibs[prevIdx] : null;
    }
    const atBlockStart = !prev && !!parent && (parent === root || BLOCK_TAGS.has(parent.tagName.toUpperCase()) || parent.tagName.toUpperCase() === "BODY");
    const afterBr = !!prev && prev.nodeType === 1 && (prev as Element).tagName.toUpperCase() === "BR";
    if ((atBlockStart || afterBr) && /^[ \t\u00a0]+\S/.test(t.data)) t.data = t.data.replace(/^[ \t\u00a0]+/, "");
  }
}



/**
 * NO MRI failsafe. PI Discharge Discussion templates hardcode
 * "At this time, patient was referred for further imaging to rule out disc
 * and other musculoskeletal injuries. MRI report returned positive findings."
 * On a case marked NO MRI that line is false, so drop it (either sentence,
 * together or alone) even when the template was never wrapped in a
 * {{#if HAS_MRI}} condition. Surrounding sentences are untouched.
 */
const SP = "(?:\\s|\\u00a0|&nbsp;)*";
const MRI_REFERRAL_SENTENCE = "At this time," + SP + "(?:the" + SP + ")?patient was referred for further imaging to rule out disc and other musculoskeletal injuries" + SP + "\\.?";
const MRI_POSITIVE_SENTENCE = "MRI(?:" + SP + "\\/" + SP + "CT)?" + SP + "reports?" + SP + "returned" + SP + "positive" + SP + "findings" + SP + "\\.?";
const NO_MRI_SENTENCES = new RegExp(
  "[ \\t\\u00a0]*(?:" + MRI_REFERRAL_SENTENCE + "(?:" + SP + MRI_POSITIVE_SENTENCE + ")?|" + MRI_POSITIVE_SENTENCE + ")",
  "gi",
);

function directBlockTexts(root: Element, block: Element): Text[] {
  const nodes: Text[] = [];
  const w = root.ownerDocument.createTreeWalker(block, 4);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    let owner: Element | null = (n as Text).parentElement;
    while (owner && owner !== block && !BLOCK_TAGS.has(owner.tagName.toUpperCase())) owner = owner.parentElement;
    if (owner === block) nodes.push(n as Text);
  }
  return nodes;
}

function omitNoMriSentencesInRoot(root: Element): void {
  if (!/further imaging|positive findings/i.test(root.textContent ?? "")) return;
  const before = root.textContent ?? "";
  const blocks = [root, ...Array.from(root.querySelectorAll("*")).filter((el) => BLOCK_TAGS.has(el.tagName.toUpperCase()))];
  for (const block of blocks) {
    const nodes = directBlockTexts(root, block);
    if (!nodes.length) continue;
    let joined = "";
    const spans = nodes.map((n) => {
      const start = joined.length;
      joined += n.data;
      return { n, start, end: joined.length };
    });
    const cuts: Array<{ start: number; end: number }> = [];
    const re = new RegExp(NO_MRI_SENTENCES.source, "gi");
    for (let m = re.exec(joined); m; m = re.exec(joined)) {
      if (!m[0].trim()) { re.lastIndex++; continue; }
      cuts.push({ start: m.index, end: m.index + m[0].length });
    }
    for (const c of cuts.reverse()) {
      for (const sp of spans) {
        const a = Math.max(c.start, sp.start);
        const b = Math.min(c.end, sp.end);
        if (b > a) sp.n.data = sp.n.data.slice(0, a - sp.start) + sp.n.data.slice(b - sp.start);
      }
    }
  }
  if ((root.textContent ?? "") !== before) tidyAfterReferralRemoval(root);
}

/** Cut ranges out of the report's text, even when a sentence is split
 *  across tags. `find` sees all the text joined together. */
function editText(root: Element, find: (text: string) => Array<{ start: number; end: number; insert?: string }>): boolean {
  const walker = root.ownerDocument.createTreeWalker(root, 4);
  const spans: Array<{ n: Text; start: number; end: number }> = [];
  let joined = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const n = node as Text;
    spans.push({ n, start: joined.length, end: joined.length + n.data.length });
    joined += n.data;
  }
  const edits = find(joined).sort((left, right) => right.start - left.start);
  for (const edit of edits) {
    let insert = edit.insert ?? "";
    for (const sp of spans) {
      const a = Math.max(edit.start, sp.start);
      const b = Math.min(edit.end, sp.end);
      if (b <= a) continue;
      sp.n.data = sp.n.data.slice(0, a - sp.start) + insert + sp.n.data.slice(b - sp.start);
      insert = "";
    }
  }
  return edits.length > 0;
}

/** Text ranges to remove; a removed sentence takes the spaces after it too
 *  (or before it, when it ended its paragraph). */
function sentenceCuts(text: string, pattern: RegExp) {
  return Array.from(text.matchAll(pattern), (m) => ({ start: m.index, end: m.index + m[0].length })).map((cut) => {
    const after = /^[ \t\u00a0]+/.exec(text.slice(cut.end));
    return after && /(^|[\s\u00a0.!?)])$/.test(text.slice(0, cut.start))
      ? { start: cut.start, end: cut.end + after[0].length }
      : cut;
  });
}

/** Phrase -> pattern that tolerates any spacing (&nbsp;, newlines, tags). */
function loose(phrase: string): string {
  return phrase
    .split(" ")
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/'/g, "['\u2019]"))
    .join("\\s*");
}

/**
 * Re-evaluation sentences that hardcode "continue therapy 1-2 times per
 * week": use the frequency actually on that dated re-exam's Plan.
 */
function syncReexamFrequencies(root: Element, frequencies: Record<string, string>): void {
  const re = new RegExp(
    "re-?\\s*evaluation\\s*was\\s*performed\\s*on\\s*(\\d{1,2}/\\d{1,2}/\\d{4})\\s*\\.\\s*" +
      loose("Patient was instructed to continue therapy") +
      "\\s*(1\\s*[-\\u2013]\\s*2\\s*times?(?:\\(s\\))?)\\s*per\\s*week",
    "gid",
  );
  editText(root, (text) =>
    Array.from(text.matchAll(re)).flatMap((m) => {
      const actual = frequencies[m[1]];
      const range = m.indices?.[2];
      if (!actual || actual === "1-2" || !range) return [];
      return [{ start: range[0], end: range[1], insert: `${actual} ${actual === "1" ? "time" : "times"}` }];
    }),
  );
}

/** No X-Ray: the research line claiming a measured loss of cervical lordosis. */
const LORDOSIS_CLAIM = new RegExp(
  loose("Loss or reversal of cervical lordosis") +
    "\\s*[-\\u2013\\u2014]\\s*" +
    loose("my patient's 50% loss from normal cervical lordosis") +
    "[^.]*\\.(?:\\s*\\(\\s*Ettlin[\\s\\S]{0,600}?1992\\s*\\.?\\s*\\))?",
  "gi",
);

/** No X-Ray and no MRI: "we ordered these tests" wording. */
const IMAGING_RATIONALE = new RegExp(
  loose("An accurate diagnosis requires x-rays and often MRI's in conjunction, to rule out additional pathology.") +
    "(?:\\s*This\\s*is\\s*(?:cer)?certainly\\s*true\\s*in\\s*this\\s*case(?:\\s*,\\s*and\\s*our\\s*rationale?\\s*for\\s*ordering\\s*these\\s*tests)?\\s*\\.)?",
  "gi",
);

/** The Facet Pain paragraph was pasted twice: drop the accidental second copy. */
function dedupeFacetPain(root: Element): boolean {
  const copy = new RegExp(
    loose("According to Manchikanti et al. (2004),") +
      "[\\s\\S]{0,900}?This\\s*is\\s*(?:cer)?certainly\\s*true\\s*in\\s*this\\s*case(?:\\s*,\\s*and\\s*our\\s*rationale?\\s*for\\s*ordering\\s*these\\s*tests)?\\s*\\.",
    "gi",
  );
  const same = (value: string) =>
    value.replace(/cercertainly/gi, "certainly").replace(/,\s*and\s*our[\s\S]*$/i, "").replace(/[\s.]+/g, "").toLowerCase();
  const deduped = editText(root, (text) => {
    const found = Array.from(text.matchAll(copy));
    return found.slice(1).flatMap((m) => {
      if (same(m[0]) !== same(found[0][0])) return [];
      let start = m.index;
      while (start > 0 && /[ \t\u00a0]/.test(text[start - 1])) start--;
      return [{ start, end: m.index + m[0].length }];
    });
  });
  const fixed = editText(root, (text) =>
    Array.from(text.matchAll(/cercertainly/gi), (m) => ({ start: m.index, end: m.index + m[0].length, insert: "certainly" })),
  );
  return deduped || fixed;
}

/** No MRI: the whole "Discogenic Pain Causes Extremity Symptoms" block,
 *  heading through its O'Neill citation. */
const DISCOGENIC_BLOCK = new RegExp(
  loose("Discogenic Pain Causes Extremity Symptoms") +
    "[\\s\\S]{0,3000}?(?:\\*\\s*O['\\u2019]Neill,[\\s\\S]{0,300}?2776\\s*[-\\u2013]\\s*2781\\.?|" +
    loose("treatment plan may be prolonged.") + "(?![\\s\\S]{0,40}O['\\u2019]Neill))",
  "gi",
);

export interface NarrativeCleanupOptions {
  noMri?: boolean;
  /** No X-Ray referral, findings or completed study on the case. */
  noXray?: boolean;
  /** No MRI on the case at all (broader than the NO MRI marking). */
  noMriImaging?: boolean;
  /** Re-exam date (MM/DD/YYYY) -> visit frequency from its Plan. */
  reexamFrequencies?: Record<string, string>;
}

/** Drop research wording the case's imaging does not support. */
function fixImagingClaims(root: Element, options: NarrativeCleanupOptions): void {
  let changed = dedupeFacetPain(root);
  const remove = (pattern: RegExp) => {
    changed = editText(root, (text) => sentenceCuts(text, pattern)) || changed;
  };
  if (options.noXray) remove(LORDOSIS_CLAIM);
  if (options.noXray && options.noMriImaging) remove(IMAGING_RATIONALE);
  if (options.noMriImaging) remove(DISCOGENIC_BLOCK);
  if (changed) tidyAfterReferralRemoval(root);
}

/** Clean a rendered narrative report body (see the file comment). */
export function cleanNarrativeReportHtml(html: string, options: NarrativeCleanupOptions = {}): string {
  const doc =
    typeof DOMParser === "undefined"
      ? parseServerHtmlDocument(`<!doctype html><html><body>${html}</body></html>`)
      : new DOMParser().parseFromString(`<!doctype html><html><body>${html}</body></html>`, "text/html");
  const root = doc.body;
  removeEmptySections(root);
  stripMarks(root);
  omitBlankSpecialistReferralInRoot(root);
  if (options.noMri) omitNoMriSentencesInRoot(root);
  if (options.reexamFrequencies) syncReexamFrequencies(root, options.reexamFrequencies);
  fixImagingClaims(root, options);
  removeEmptyElements(root);
  normalizeSpacing(root);
  return root.innerHTML;
}

/** Trim per-line indentation / trailing spaces and collapse blank-line
 *  runs in free text (imaging findings pasted from a radiology report). */
export function normalizeMultilineText(text: string | undefined): string {
  if (!text) return "";
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/^[ \t\u00a0]+|[ \t\u00a0]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
