/**
 * Objective exam heading spacing (Mike, 2026-12-20).
 *
 *  - No blank line at the very top, before the first exam heading.
 *  - Exactly ONE blank line BEFORE each later "<Region> Exam" heading
 *    (Thoracic Exam, Lumbar Exam, Shoulder Exam- left, Elbow- right, ...),
 *    separating it from the previous region's last paragraph.
 *  - NO blank line BETWEEN a "<Region> Exam" heading and its first
 *    subheading (Neurological Assessment, Musculature, Range of Motion, ...).
 *
 * Why it is needed: the Objective exam macros put the
 * "Abrasions | Swelling | Bruising" line (plus the blank line under it)
 * directly under the region heading. When that line is removed (Re-Exam /
 * Discharge inspection cleanup), the blank line that sat under it stays and
 * ends up between the heading and the next subheading. And macros are
 * stacked with no separator, so a later region heading can land flush
 * against the previous region's paragraph.
 *
 * The editor shows this HTML with white-space: pre-wrap, so a newline in the
 * HTML source counts as a line break. Pure and idempotent; returns the input
 * unchanged when the Objective has no region exam heading. Parses with the
 * zero-dependency server HTML document so the browser UI and the G.O.A.T.+
 * server produce the exact same HTML.
 */
import { parseServerHtmlDocument } from "@/lib/server-html-dom";

const BLOCK_TAGS = new Set([
  "ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "DD", "DIV", "DL", "DT", "FIELDSET", "FIGCAPTION", "FIGURE",
  "FOOTER", "FORM", "H1", "H2", "H3", "H4", "H5", "H6", "HEADER", "HR", "LI", "MAIN", "NAV", "OL", "P",
  "PRE", "SECTION", "TABLE", "TBODY", "TD", "TFOOT", "TH", "THEAD", "TR", "UL",
]);

const REGION_WORDS =
  "(?:head|neck|cervical|thoracic|chest|ribs?|lumbar|sacral|sacroiliac|shoulder|upper extremity|lower extremity|elbow|wrist|hand|wrist/hand|knee|ankle|foot|ankle/foot|hip|tmj|jaw)";
const SIDE = "(?:(?:left|right|bilateral|both)\\s+)?";
/** "Cervical Exam", "Shoulder Exam- left", "Ankle/Foot Exam-right", "Elbow- right". */
const REGION_HEADING_RE = new RegExp("^" + SIDE + REGION_WORDS + "(?:\\s+exam\\b|\\s*-)", "i");

const norm = (s: string) => s.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();

export function isRegionExamHeadingText(text: string): boolean {
  const t = norm(text);
  if (!t || t.length > 60) return false;
  if (/range of motion|musculature|assessment|palpation/i.test(t)) return false;
  return REGION_HEADING_RE.test(t);
}

type Item =
  | { t: "text"; node: Text; index: number }
  | { t: "break"; kind: "br" | "newline" | "empty" | "boundary"; node?: Node };

interface Line {
  text: string;
  nodes: Text[];
  /** index into seps of the breaks directly above this line */
  sep: number;
}
interface Model {
  items: Item[];
  lines: Line[];
  /** seps[k] = item indices of the breaks lying between line k-1 and line k (seps[0] = before first line) */
  seps: number[][];
}

const isEl = (n: Node): n is Element => n.nodeType === 1;
const isBlank = (l: Line) => norm(l.text) === "";

function isEmptyBlock(el: Element): boolean {
  if (norm(el.textContent ?? "")) return false;
  if (el.querySelector("img, video, iframe, input, canvas, table")) return false;
  return true;
}

function buildModel(body: Element): Model {
  const items: Item[] = [];
  const lines: Line[] = [];
  const seps: number[][] = [[]];
  let curText = "";
  let curNodes: Text[] = [];
  let atStart = true;
  let pending: number[] = [];
  let sepIdx = 0;

  const brk = (item: Item) => {
    items.push(item);
    const idx = items.length - 1;
    if (!atStart) {
      lines.push({ text: curText, nodes: curNodes, sep: sepIdx });
      curText = "";
      curNodes = [];
      atStart = true;
      pending = [idx];
      return;
    }
    if (lines.length > 0 || pending.length > 0 || item.t !== "break" || item.kind !== "boundary") {
      seps.push(pending);
      lines.push({ text: "", nodes: [], sep: seps.length - 1 });
    }
    pending = [...pending, idx];
  };

  const walk = (parent: Node) => {
    for (const child of Array.from(parent.childNodes)) {
      if (child.nodeType === 3) {
        const t = child as Text;
        for (let i = 0; i < t.data.length; i++) {
          const ch = t.data[i];
          if (ch === "\n") {
            brk({ t: "break", kind: "newline", node: t });
            (items[items.length - 1] as { t: "break"; kind: "newline"; node: Text; index?: number }).index = i;
            continue;
          }
          if (atStart) {
            seps.push(pending);
            sepIdx = seps.length - 1;
            pending = [];
            atStart = false;
          }
          items.push({ t: "text", node: t, index: i });
          curText += ch;
          if (!curNodes.includes(t)) curNodes.push(t);
        }
        continue;
      }
      if (!isEl(child)) continue;
      const tag = child.tagName.toUpperCase();
      if (tag === "BR") {
        brk({ t: "break", kind: "br", node: child });
        continue;
      }
      if (BLOCK_TAGS.has(tag)) {
        if (isEmptyBlock(child)) {
          brk({ t: "break", kind: "empty", node: child });
          continue;
        }
        if (!atStart) brk({ t: "break", kind: "boundary" });
        else pending.push(-1);
        walk(child);
        if (!atStart) brk({ t: "break", kind: "boundary" });
        else pending.push(-1);
        continue;
      }
      walk(child);
    }
  };
  walk(body as unknown as Node);
  if (!atStart) lines.push({ text: curText, nodes: curNodes, sep: sepIdx });
  return { items, lines, seps };
}

export function debugItems(html: string) { const doc = parseServerHtmlDocument("<!doctype html><html><body>" + html + "</body></html>"); return buildModel(doc.body as unknown as Element).items.slice(10, 16); }

export function debugModel(html: string): string[] {
  const doc = parseServerHtmlDocument("<!doctype html><html><body>" + html + "</body></html>");
  const m = buildModel(doc.body as unknown as Element);
  return m.lines.map((l, i) => i + " above=[" + (m.seps[l.sep] ?? []).join(",") + "] " + JSON.stringify(norm(l.text).slice(0, 50)));
}

function breakItem(m: Model, idx: number): Extract<Item, { t: "break" }> | null {
  if (idx < 0) return null;
  const it = m.items[idx];
  return it && it.t === "break" ? it : null;
}

/** Break item indices that sit between line a and line b (exclusive), in order. */
function breaksBetween(m: Model, a: number, b: number): number[] {
  const out: number[] = [];
  for (let k = a + 1; k <= b; k++) for (const idx of m.seps[m.lines[k].sep] ?? []) if (idx >= 0 && !out.includes(idx)) out.push(idx);
  return out;
}

function removeBreak(m: Model, idx: number): boolean {
  const it = breakItem(m, idx);
  if (!it || it.kind === "boundary" || !it.node) return false;
  if (it.kind === "newline") {
    const t = it.node as Text;
    const at = (it as { index?: number }).index ?? -1;
    if (at < 0 || t.data[at] !== "\n") return false;
    t.data = t.data.slice(0, at) + t.data.slice(at + 1);
    return true;
  }
  (it.node as Element).remove();
  return true;
}

function removable(m: Model, idxs: number[]): number[] {
  return idxs.filter((i) => {
    const it = breakItem(m, i);
    return !!it && it.kind !== "boundary";
  });
}

function firstTextNodeOfLine(line: Line): Text | null {
  for (const n of line.nodes) if (norm(n.data)) return n;
  return line.nodes[0] ?? null;
}

function topLevelAncestor(node: Node, body: Node): Node | null {
  let n: Node | null = node;
  while (n && n.parentNode && n.parentNode !== body) n = n.parentNode;
  return n && n.parentNode === body ? n : null;
}

function makeBlankParagraph(doc: Document): Node {
  const p = doc.createElement("p");
  p.appendChild(doc.createElement("br"));
  return p as unknown as Node;
}

export function normalizeObjectiveExamHeadingSpacing(html: string): string {
  const source = html ?? "";
  if (!source.trim()) return source;
  const doc = parseServerHtmlDocument("<!doctype html><html><body>" + source + "</body></html>");
  const body = doc.body as unknown as Element;
  let everChanged = false;

  for (let guard = 0; guard < 300; guard++) {
    const m = buildModel(body);
    const content = m.lines.map((l, i) => (isBlank(l) ? -1 : i)).filter((i) => i >= 0);
    if (!content.some((i) => isRegionExamHeadingText(m.lines[i].text))) return everChanged ? body.innerHTML : source;
    let changed = false;

    // 1. No blank line at the very top.
    if (m.lines.length > 0 && isBlank(m.lines[0])) {
      const parts = removable(m, breaksBetween(m, -1, 1));
      for (const p of parts) if (removeBreak(m, p)) { changed = true; break; }
      if (changed) { everChanged = true; continue; }
    }

    for (let c = 0; c < content.length && !changed; c++) {
      const i = content[c];
      if (!isRegionExamHeadingText(m.lines[i].text)) continue;
      const prev = c > 0 ? content[c - 1] : -1;
      const next = c + 1 < content.length ? content[c + 1] : -1;

      // 2. Exactly one blank line before each later region exam heading.
      if (prev !== -1) {
        const blanks = i - prev - 1;
        if (blanks === 0) {
          const tn = firstTextNodeOfLine(m.lines[i]);
          const anchor = tn ? topLevelAncestor(tn as unknown as Node, body as unknown as Node) : null;
          if (anchor && anchor.parentNode) {
            anchor.parentNode.insertBefore(makeBlankParagraph(doc), anchor);
            changed = true;
            break;
          }
        } else if (blanks > 1) {
          const parts = removable(m, breaksBetween(m, i - 2, i));
          for (const p of parts.reverse()) if (removeBreak(m, p)) { changed = true; break; }
          if (changed) break;
        }
      }

      // 3. No blank line between the heading and its first subheading.
      if (next !== -1 && next - i - 1 > 0 && !isRegionExamHeadingText(m.lines[next].text)) {
        const parts = removable(m, breaksBetween(m, i, i + 2));
        // Keep exactly one break between heading and subheading: drop the first real break.
        for (const p of parts) if (removeBreak(m, p)) { changed = true; break; }
        if (changed) break;
      }
    }
    if (!changed) break;
    everChanged = true;
  }
  return everChanged ? body.innerHTML : source;
}
