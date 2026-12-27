/**
 * Re-Exam / Discharge Objective cleanup for the "Abrasions | Swelling | Bruising"
 * inspection lines (Mike's rule, wired for G.O.A.T.+ goat_copy_forward_reexam).
 *
 *  - Head Exam: when all three are Unremarkable, delete the entire Head Exam
 *    block (header + inspection line), but only when the block holds nothing
 *    else besides the header and that line.
 *  - Cervical, Thoracic, Ankle/Foot and every other region: when all three are
 *    Unremarkable, delete only that inspection line and keep the region header
 *    and every other finding.
 *  - When any item is Present (or anything other than Unremarkable), keep only
 *    the non-Unremarkable item(s) and drop the Unremarkable ones, keeping the
 *    original pipes / chips / spacing of the kept items.
 *
 * Pure, zero I/O.
 */
import { noteTitsRule } from "@/lib/tits-rule-hits";
import { htmlRangeFor, indexHtmlText } from "@/lib/objective-rom-html";
import { normalizeObjectiveExamHeadingSpacing } from "@/lib/objective-exam-spacing";

export interface InspectionCleanupChange {
  region: string;
  action: "removed_head_exam_block" | "removed_inspection_line" | "kept_present_items_only";
  before: string;
  after: string;
}

export interface InspectionCleanupResult {
  html: string;
  changes: InspectionCleanupChange[];
}

interface Item {
  label: string;
  value: string;
  /** plain offsets of the item (label start .. value end, trailing spaces trimmed) */
  from: number;
  to: number;
  unremarkable: boolean;
}

const LINE_RE = /Abrasions\s*:[^\n|]*\|\s*Swelling\s*:[^\n|]*\|\s*Bruising\s*:[^\n|]*/i;

function regionFor(lines: Array<{ text: string; from: number }>, lineIndex: number, lineText: string): string {
  const own = /(Head|Cervical|Thoracic|Lumbar|(?:Left|Right|Bilateral)?\s*[A-Za-z/]+)\s+Exam\b/i.exec(lineText);
  if (own) return own[0].replace(/\s+/g, " ").trim();
  for (let i = lineIndex; i >= 0; i--) {
    const t = lines[i].text;
    const m = /\b((?:Left|Right|Bilateral)\s+)?([A-Za-z]+(?:\/[A-Za-z]+)?)\s+Exam\b/i.exec(t);
    if (m && t.length < 80) return m[0].replace(/\s+/g, " ").trim();
  }
  return "Objective";
}

function parseItems(line: string, lineFrom: number): Item[] | null {
  const m = LINE_RE.exec(line);
  if (!m) return null;
  const start = m.index;
  const seg = m[0];
  const parts: Item[] = [];
  let cursor = 0;
  const pieces = seg.split("|");
  for (const piece of pieces) {
    const pieceStart = cursor;
    cursor += piece.length + 1;
    const lm = /^(\s*)(Abrasions|Swelling|Bruising)\s*:\s*/i.exec(piece);
    if (!lm) return null;
    const value = piece.slice(lm[0].length).replace(/\s+$/, "");
    const from = lineFrom + start + pieceStart + lm[1].length;
    const to = lineFrom + start + pieceStart + lm[0].length + value.length;
    parts.push({
      label: lm[2],
      value: value.trim(),
      from,
      to,
      unremarkable: /^unremarkable\.?$/i.test(value.trim()),
    });
  }
  return parts.length === 3 ? parts : null;
}

/** Expand [start,end) to the innermost element that fully contains it, if that element holds only this content. */
function enclosingBlockIfExclusive(html: string, start: number, end: number): { start: number; end: number; inner: string } | null {
  const openRe = /<(blockquote|p|div|li)\b[^>]*>/gi;
  let best: { start: number; tag: string } | null = null;
  let m: RegExpExecArray | null;
  while ((m = openRe.exec(html))) {
    if (m.index >= start) break;
    best = { start: m.index, tag: m[1].toLowerCase() };
  }
  if (!best) return null;
  const closeTag = `</${best.tag}>`;
  const closeAt = html.toLowerCase().indexOf(closeTag, end);
  if (closeAt === -1) return null;
  // The nearest open tag must not be closed before our content.
  const between = html.slice(best.start, start).toLowerCase();
  if (between.includes(closeTag)) return null;
  return { start: best.start, end: closeAt + closeTag.length, inner: html.slice(best.start, closeAt + closeTag.length) };
}

function plainOf(html: string): string {
  // Keep line breaks so text after the inspection line stays a separate line.
  return indexHtmlText(html)
    .plain.split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

function removeTrailingBreak(html: string, at: number): number {
  const m = /^(?:\s*<\/(?:strong|u|b|i|em|span)>)*/i.exec(html.slice(at));
  let p = at + (m ? m[0].length : 0);
  const br = /^\s*<br\s*\/?>/i.exec(html.slice(p));
  if (br) p += br[0].length;
  return br ? p : at;
}

export function cleanInspectionLines(objectiveHtml: string): InspectionCleanupResult {
  let html = objectiveHtml ?? "";
  const changes: InspectionCleanupChange[] = [];
  // Re-scan after every edit (offsets shift).
  for (let guard = 0; guard < 50; guard++) {
    const idx = indexHtmlText(html);
    const lines: Array<{ text: string; from: number }> = [];
    let off = 0;
    for (const line of idx.plain.split("\n")) {
      lines.push({ text: line, from: off });
      off += line.length + 1;
    }
    let edited = false;
    for (let li = 0; li < lines.length && !edited; li++) {
      const line = lines[li];
      if (!/Abrasions\s*:/i.test(line.text)) continue;
      const items = parseItems(line.text, line.from);
      if (!items) continue;
      const unremarkableCount = items.filter((i) => i.unremarkable).length;
      if (unremarkableCount === 0) continue;
      const region = regionFor(lines, li, line.text);
      const before = items.map((i) => `${i.label}: ${i.value}`).join(" | ");
      const lineStart = htmlRangeFor(idx, items[0].from, items[0].from).start;
      const lineEnd = htmlRangeFor(idx, items[2].to, items[2].to).start;

      if (unremarkableCount < 3) {
        // Partial: rebuild the line from the kept items, reusing the original
        // separator HTML (pipes / &nbsp;) and keeping any chips intact.
        const keepIdx = items.map((it, k) => (it.unremarkable ? -1 : k)).filter((k) => k >= 0);
        const hFrom = (plainPos: number) => htmlRangeFor(idx, plainPos, plainPos).start;
        const pieces: string[] = [];
        keepIdx.forEach((k, n) => {
          if (n > 0) {
            const prev = items[keepIdx[n - 1]];
            const sep = html.slice(hFrom(prev.to), hFrom(items[keepIdx[n - 1] + 1].from));
            pieces.push(sep.includes("|") ? sep : " &nbsp;| &nbsp;");
          }
          pieces.push(html.slice(hFrom(items[k].from), hFrom(items[k].to)));
        });
        html = html.slice(0, lineStart) + pieces.join("") + html.slice(lineEnd);
        changes.push({
          region,
          action: "kept_present_items_only",
          before,
          after: keepIdx.map((k) => `${items[k].label}: ${items[k].value}`).join(" | "),
        });
        edited = true;
        break;
      }

      // All three Unremarkable.
      const isHead = /^Head\b/i.test(region);
      if (isHead) {
        const block = enclosingBlockIfExclusive(html, lineStart, lineEnd);
        if (block) {
          const blockPlain = plainOf(block.inner);
          const rest = blockPlain
            .replace(/Head\s+Exam/i, "")
            .replace(LINE_RE, "")
            .replace(/[\s|]+/g, "");
          if (/Head\s+Exam/i.test(blockPlain) && rest === "") {
            // include a wrapper blockquote that only wraps this block
            let s = block.start;
            let e = block.end;
            const outer = enclosingBlockIfExclusive(html, s, e);
            if (outer && plainOf(outer.inner) === blockPlain) {
              s = outer.start;
              e = outer.end;
            }
            html = html.slice(0, s) + html.slice(e);
            changes.push({ region, action: "removed_head_exam_block", before, after: "" });
            edited = true;
            break;
          }
        }
      }

      const block = enclosingBlockIfExclusive(html, lineStart, lineEnd);
      if (block && LINE_RE.test(plainOf(block.inner)) && plainOf(block.inner).replace(LINE_RE, "").replace(/[\s|]+/g, "") === "") {
        html = html.slice(0, block.start) + html.slice(block.end);
      } else {
        // Inline line (e.g. Ankle/Foot, Head with other findings): remove the line and one following <br>.
        const end = removeTrailingBreak(html, lineEnd);
        html = html.slice(0, lineStart) + html.slice(end);
      }
      changes.push({ region, action: "removed_inspection_line", before, after: "" });
      edited = true;
    }
    if (!edited) break;
  }
  // Removing the inspection line leaves the blank line that sat under it,
  // which lands between "<Region> Exam" and its first subheading; and stacked
  // region macros have no separator. Apply Mike's exam heading spacing.
  html = normalizeObjectiveExamHeadingSpacing(html);
  if (changes.length) noteTitsRule("NOTE-01", "NOTE-02");
  return { html, changes };
}
