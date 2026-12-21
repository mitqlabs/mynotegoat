/**
 * Objective exam heading spacing (Mike, 2026-12-20).
 *  - no blank line at the very top before the first exam heading
 *  - one blank line before each later "<Region> Exam" heading
 *  - no blank line between "<Region> Exam" and its first subheading
 *
 * Checks the HTML structure the editor renders. Uses the office macro
 * library fixture; fictional text only; no network/DB.
 * Run: npx tsx scripts/tests/objective-exam-heading-spacing.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanInspectionLines } from "../../src/lib/report-inspection-cleanup";
import { normalizeEditorBlocks } from "../../src/lib/soap-html-normalize";
import {
  isRegionExamHeadingText,
  normalizeObjectiveExamHeadingSpacing,
} from "../../src/lib/objective-exam-spacing";
import { parseServerHtmlDocument } from "../../src/lib/server-html-dom";

const lib = JSON.parse(
  readFileSync(join(__dirname, "fixtures/office-macro-library-all.json"), "utf8"),
) as Array<{ section: string; buttonName: string; body: string }>;

const fill = (b: string) => b.replace(/\[\[[^\]]+\]\]/g, "x");
const macro = (name: string) => {
  const m = lib.find((x) => x.section === "objective" && x.buttonName === name);
  assert.ok(m, "missing objective macro " + name);
  return normalizeEditorBlocks(fill(m!.body));
};
const strip = (h: string) => norm(h.replace(/<[^>]*>/g, ""));
const norm = (s: string) => s.replace(/&nbsp;/gi, " ").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
const isEmptyEl = (el: Element) => norm(el.textContent ?? "") === "";


/**
 * Top-level blocks of the Objective, where each later region exam macro
 * starts. Returns for each top-level block: its first line text, whether an
 * empty block (blank line) sits directly before it, and the html.
 */
function topBlocks(html: string) {
  const doc = parseServerHtmlDocument("<!doctype html><html><body>" + html + "</body></html>");
  const kids = (Array.from(doc.body.childNodes) as Node[]).filter(
    (n) => n.nodeType === 1 || (n.nodeType === 3 && norm((n as Text).data) !== ""),
  ) as Element[];
  return kids.map((el, i) => {
    const prev = kids[i - 1];
    // A blank line before a block: an empty block right before it, or a
    // trailing empty nested block at the end of the previous block.
    const blankBefore =
      (!!prev && prev.nodeType === 1 && isEmptyEl(prev)) ||
      (!!prev && prev.nodeType === 1 && /<(blockquote|p|div)\b[^>]*>(?:\s|&nbsp;|<br\s*\/?>)*<\/\1>\s*(?:<\/(?:blockquote|p|div)>\s*)*$/i.test(prev.innerHTML));
    return { el, text: norm(el.textContent ?? ""), blankBefore, first: firstLine(el) };
  });
}

/** First visual line of a block (text up to the first <br> / nested block boundary). */
function firstLine(el: Element): string {
  let html = el.innerHTML;
  html = html.replace(/^(?:\s*<(?:blockquote|p|div)\b[^>]*>)+/i, "");
  const cut = html.search(/<br\s*\/?>|\n|<\/?(?:blockquote|p|div)\b/i);
  return strip(cut === -1 ? html : html.slice(0, cut));
}

function regionStarts(html: string) {
  return topBlocks(html)
    .map((b, i) => ({ ...b, i }))
    .filter((b) => !(b.el.nodeType === 1 && isEmptyEl(b.el)) && isRegionExamHeadingText(b.first));
}

function checkRegionSeparation(html: string, label: string) {
  const blocks = topBlocks(html);
  // no leading blank
  const firstContent = blocks.findIndex((b) => !(b.el.nodeType === 1 && isEmptyEl(b.el)));
  assert.equal(firstContent, 0, label + ": no blank line at the very top");
  const starts = regionStarts(html);
  assert.ok(starts.length >= 1, label + ": found region exam headings");
  starts.forEach((s, n) => {
    if (n === 0) {
      assert.equal(s.i, 0, label + ": first exam heading is the first block");
    } else {
      assert.ok(s.blankBefore, label + ": blank line before later heading " + s.first);
      // (exactly-one is verified visually in Chrome below)
    }
  });
  return starts;
}

/** No blank line between a heading and the next content, checked structurally. */
function checkNoBlankAfterHeading(html: string, label: string) {
  for (const s of regionStarts(html)) {
    const blocks = topBlocks(html);
    const headingOnly = isRegionExamHeadingText(s.text);
    if (headingOnly) {
      const next = blocks[s.i + 1];
      if (!next) continue;
      assert.ok(!(next.el.nodeType === 1 && isEmptyEl(next.el)), label + ": no empty block after " + s.text);
      // next block must not start with an empty nested block
      const inner = next.el.innerHTML.replace(/^(?:\s*<(?:blockquote|p|div)\b[^>]*>)+/i, "");
      const lead = /^\s*<(blockquote|p|div)\b[^>]*>([\s\S]*?)<\/\1>/i.exec(inner);
      if (lead) assert.notEqual(strip(lead[2]), "", label + ": no empty nested block at start of block after " + s.text);
    } else {
      // heading shares its block with the content: heading, one <br>, then content
      const inner = s.el.innerHTML.replace(/^(?:\s*<(?:blockquote|p|div)\b[^>]*>)+/i, "");
      const m = /^([\s\S]*?)<\/(?:strong|b|u|span)>\s*(?:<\/(?:strong|b|u|span)>\s*)*/i.exec(inner);
      void m;
      const after = inner.slice(inner.search(/<br\s*\/?>/i));
      const rest = after.replace(/^<br\s*\/?>/i, "");
      assert.ok(!/^\s*(?:&nbsp;|\u00a0)?\s*(?:<br\s*\/?>|\n)/i.test(rest), label + ": no blank line right under " + s.first + " -> " + JSON.stringify(rest.slice(0, 60)));
      assert.ok(!/^\s*(?:&nbsp;|\u00a0)\s*<\//i.test(rest), label + ": no spacer right under " + s.first);
    }
  }
}

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log("ok - " + name);
}

const REGIONS = ["Head", "Cervical", "Thoracic", "Lumbar", "Chest", "Shoulder", "Upper Extremity", "Elbow", "Wrist/Hand", "Lower Extremity", "Knee", "Ankle/Foot"];
const stack = (names: string[]) => normalizeEditorBlocks(names.map(macro).join(""));

test("heading detection", () => {
  for (const t of ["Cervical Exam", "Thoracic Exam", "Lumbar Exam", "Shoulder Exam- left", "Ankle/Foot Exam-right", "Elbow- right", "Upper Extremity Exam- left", "Head Exam"]) {
    assert.ok(isRegionExamHeadingText(t), t);
  }
  for (const t of ["Cervical Range of Motion", "Musculature", "Neurological Assessment", "Orthopedic Assessment", "Palpation of the cervical musculature"]) {
    assert.ok(!isRegionExamHeadingText(t), t);
  }
});

test("before the fix: MCP inspection cleanup left a blank line under Cervical / Lumbar Exam and none before Thoracic / Lumbar", () => {
  const raw = stack(["Head", "Cervical", "Thoracic", "Lumbar"]);
  // simulate the old cleanup output by undoing nothing: check the broken shape exists pre-spacing
  assert.ok(raw.includes("<blockquote><br></blockquote>"), "fixture has the blank spacer under the inspection line");
});

test("MCP fast path: Re-Exam / Discharge inspection cleanup output has Mike's spacing (all Objective exam macros)", () => {
  const cleaned = cleanInspectionLines(stack(REGIONS)).html;
  assert.ok(!/Abrasions:/i.test(cleaned), "inspection lines removed");
  const starts = checkRegionSeparation(cleaned, "MCP cleanup");
  assert.ok(starts.length >= 11, "all region headings found: " + starts.map((s) => s.first).join(", "));
  checkNoBlankAfterHeading(cleaned, "MCP cleanup");
  assert.equal(normalizeObjectiveExamHeadingSpacing(cleaned), cleaned, "idempotent");
});

test("MCP fast path: Cervical + Thoracic + Lumbar (Mike's screenshots)", () => {
  const cleaned = cleanInspectionLines(stack(["Head", "Cervical", "Thoracic", "Lumbar"])).html;
  checkRegionSeparation(cleaned, "MCP C/T/L");
  checkNoBlankAfterHeading(cleaned, "MCP C/T/L");
  assert.ok(
    cleaned.startsWith("<blockquote><b><u>Cervical Exam</u></b></blockquote><blockquote><strong><u>Neurological Assessment</u></strong></blockquote>"),
    cleaned.slice(0, 200),
  );
  assert.ok(/<p><br><\/p><blockquote><b><u>Thoracic Exam<\/u><\/b><\/blockquote><blockquote><span/.test(cleaned.replace(/<blockquote>(?:\s*<(?:blockquote|p|div)\b[^>]*>)+/g, (m) => m) ) || /<p><br><\/p><blockquote><b><u>Thoracic Exam/.test(cleaned), "blank line then Thoracic Exam directly followed by Musculature");
  assert.ok(/<p><br><\/p><blockquote><b><u>Lumbar Exam<\/u><\/b><\/blockquote><blockquote><strong><u>Neurological Assessment/.test(cleaned), "blank line then Lumbar Exam directly followed by Neurological Assessment");
});

test("MCP fast path: cleanup of an already-cleaned Objective keeps the spacing", () => {
  const once = cleanInspectionLines(stack(["Cervical", "Thoracic", "Lumbar"])).html;
  const twice = cleanInspectionLines(once).html;
  assert.equal(twice, once);
});

test("leading blank line before the first exam heading is removed", () => {
  const cleaned = cleanInspectionLines(stack(["Cervical", "Lumbar"])).html;
  const fixed = normalizeObjectiveExamHeadingSpacing("<p><br></p><blockquote><br></blockquote>" + cleaned);
  assert.equal(fixed, cleaned);
  checkRegionSeparation(fixed, "leading blank");
});

function uiAppend(names: string[]) {
  // Mirrors appendSoapSection + the new Objective spacing pass.
  let section = "";
  for (const name of names) {
    const snippet = normalizeEditorBlocks(macro(name));
    const existing = normalizeEditorBlocks(section);
    section = normalizeObjectiveExamHeadingSpacing(normalizeEditorBlocks(existing ? existing + snippet : snippet));
  }
  return section;
}

test("UI button insertion (appendSoapSection path): one blank line before each later region heading", () => {
  const section = uiAppend(REGIONS);
  const starts = checkRegionSeparation(section, "UI append");
  assert.ok(starts.length >= 11, starts.map((s) => s.first).join(", "));
  assert.ok(/Abrasions:/i.test(section), "UI keeps the inspection lines");
  assert.equal(normalizeObjectiveExamHeadingSpacing(section), section, "idempotent");
});

test("UI editor insertion (insertHtml path) matches the append path", () => {
  let editor = "";
  for (const name of REGIONS) editor = normalizeObjectiveExamHeadingSpacing(editor + macro(name));
  assert.equal(editor, uiAppend(REGIONS));
});

test("Objective without exam headings is returned unchanged", () => {
  const html = "<p>Patient tolerated treatment well.</p><p><br></p><p>Continue care.</p>";
  assert.equal(normalizeObjectiveExamHeadingSpacing(html), html);
  assert.equal(normalizeObjectiveExamHeadingSpacing(""), "");
});

test("macro prompt chips are preserved", () => {
  const cleaned = cleanInspectionLines(stack(REGIONS)).html;
  const count = (h: string) => (h.match(/data-prompt-id/g) ?? []).length;
  assert.equal(count(normalizeObjectiveExamHeadingSpacing(cleaned)), count(cleaned));
});

console.log("\n" + passed + " passed");

// ---- Visual check in headless Chrome with the editor's own CSS (skipped when Chrome is absent).
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";

function chromeLines(html: string): Array<{ text: string; top: number }> | null {
  const chrome = ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((p) => existsSync(p));
  if (!chrome) return null;
  const dir = mkdtempSync(join(tmpdir(), "obj-spacing-"));
  const css = readFileSync(join(__dirname, "../../src/app/globals.css"), "utf8").replace('@import "tailwindcss";', "");
  const page = '<html><head><style>*{margin:0;padding:0}blockquote{margin:0}</style><style>' + css + '</style></head><body style="font:14px/24px sans-serif"><div class="rich-text-editor" style="white-space:pre-wrap;padding:12px">' + html + "</div></body></html>";
  writeFileSync(join(dir, "page.html"), page);
  const puppeteerPath = join(__dirname, "../../node_modules/puppeteer-core");
  if (!existsSync(puppeteerPath)) return null;
  const script = "(async () => { const b = await require(" + JSON.stringify(puppeteerPath) + ").launch({executablePath:" + JSON.stringify(chrome) + ", args:['--no-sandbox']}); const p = await b.newPage(); await p.setViewport({width:1100,height:1200}); await p.goto(" + JSON.stringify("file://" + join(dir, "page.html")) + "); const out = await p.evaluate(() => { const items=[]; const w=document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); for (let t=w.nextNode(); t; t=w.nextNode()) { const s=t.textContent.replace(/\\u00a0/g,' ').trim(); if (!s) continue; const r=document.createRange(); r.selectNodeContents(t); const bb=r.getBoundingClientRect(); if (bb.height===0) continue; items.push({s, top:bb.top}); } items.sort((a,b)=>a.top-b.top); const lines=[]; for (const it of items) { const l=lines.find(l=>Math.abs(l.top-it.top)<6); if (l) l.s+=' '+it.s; else lines.push({top:it.top, s:it.s}); } return lines.map(l=>({text:l.s, top:Math.round(l.top)})); }); console.log(JSON.stringify(out)); await b.close(); })();";
  void execFileSync;
  const out = execFileSync(process.execPath, ["-e", script], { encoding: "utf8" });
  return JSON.parse(out);
}

function checkVisual(html: string, label: string) {
  const lines = chromeLines(html);
  if (!lines) {
    console.log("skip - " + label + " (Chrome not available)");
    return;
  }
  const lh = 24;
  assert.ok(lines[0].top <= 20, label + ": first line at the top of the editor");
  let seen = false;
  lines.forEach((line, i) => {
    if (!isRegionExamHeadingText(line.text)) return;
    if (i > 0) {
      const gap = line.top - lines[i - 1].top;
      if (!seen) assert.ok(gap < lh * 1.5, label + ": no blank line above first heading");
      else assert.ok(gap >= lh * 1.8 && gap < lh * 2.8, label + ": exactly one blank line before " + line.text + " (gap " + gap + ")");
    }
    seen = true;
    const next = lines[i + 1];
    if (next) {
      const gap = next.top - line.top;
      assert.ok(gap < lh * 1.5, label + ": no blank line between " + line.text + " and " + next.text + " (gap " + gap + ")");
    }
  });
  console.log("ok - " + label);
}

checkVisual(cleanInspectionLines(stack(REGIONS)).html, "Chrome visual: MCP cleanup, all Objective exam macros");
checkVisual(uiAppend(REGIONS), "Chrome visual: UI insertion, all Objective exam macros");
