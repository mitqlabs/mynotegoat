/**
 * Print layout for a case's SOAP notes.
 *
 * Used by Print Encounters and by narratives that attach the same notes.
 * Each visit starts on its own page. A long visit may continue onto later
 * pages. The printed page is black text on white, with no card borders that
 * would slice in half at a page break.
 */

export type SoapPrintSection = "subjective" | "objective" | "assessment" | "plan";

export type SoapPrintEncounter = {
  encounterDate: string;
  provider: string;
  appointmentType: string;
  soap: Partial<Record<SoapPrintSection, string>>;
};

export type SoapPrintOffice = {
  officeName: string;
  officeAddress: string;
  officePhone: string;
  officeFax: string;
  officeEmail: string;
  logoDataUrl: string;
  patientName: string;
  documentTitle?: string;
};

const SECTIONS: Array<{ key: SoapPrintSection; label: string }> = [
  { key: "subjective", label: "Subjective" },
  { key: "objective", label: "Objective" },
  { key: "assessment", label: "Assessment" },
  { key: "plan", label: "Plan" },
];

/** A region line or short paragraph. Taller blocks stay breakable so Chrome
 *  does not shrink the whole printout to fit one unbreakable box. */
const KEEP_TOGETHER_CHARS = 900;

export function escapePrintHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function visibleText(html: string) {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function stripPrintChrome(html: string) {
  return html
    .replace(/<span\b[^>]*\bclass\s*=\s*["'][^"']*\bmacro-prompt\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/gi, "$1")
    .replace(/<button\b[^>]*>[\s\S]*?<\/button>/gi, "")
    .replace(/\sstyle\s*=\s*("[^"]*"|'[^']*')/gi, "")
    .replace(/\scontenteditable\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\t/g, "")
    .replace(/&(emsp|ensp|Tab|#9|#x9);/gi, "")
    .replace(/^[ \t]+/gm, "");
}

function isHeadingLine(text: string, inner: string) {
  if (text.length < 2 || text.length > 48 || /^\d/.test(text)) return false;
  if (/:\s*$/.test(text) && !/[.!?]/.test(text.slice(0, -1))) return true;
  const only = inner.replace(/&nbsp;|&#160;/gi, " ").trim();
  return /^<(strong|b)\b[^>]*>[\s\S]*<\/\1>$/i.test(only);
}

/**
 * An empty spacer line the editor stores between note sections:
 * `<blockquote><br></blockquote>`, `<p><br></p>`, `<div><br></div>`, or a
 * block holding only `&nbsp;` / whitespace. These used to be dropped, so
 * printed notes lost the blank line between sections (Chief Complaints,
 * Head Exam, Cervical Exam, ...).
 */
function isBlankSpacer(body: string) {
  if (/<(img|table|hr)\b/i.test(body)) return false;
  const rest = body
    .replace(/<\/?(?:br|span|b|strong|u|i|em|font)\b[^>]*>/gi, "")
    .replace(/&nbsp;|&#160;/gi, " ")
    .trim();
  return rest.length === 0;
}

function blankSpacer(tag: string) {
  const t = tag === "li" ? "p" : tag;
  return `<${t} class="soap-blank"><br></${t}>`;
}

function decorateBlock(tag: string, inner: string, balanced?: string) {
  const trimmed = inner.trim();
  const body = balanced ?? closeOpenInline(trimmed);
  const text = visibleText(body);
  // Heading detection looks at the line as stored, before carried
  // formatting is reopened around it, so layout classes stay the same.
  if (!text) return isBlankSpacer(body) ? blankSpacer(tag) : "";
  const classes: string[] = [];
  const hasImage = /<img\b/i.test(body);
  if (!hasImage && text.length <= KEEP_TOGETHER_CHARS) classes.push("soap-keep");
  if (isHeadingLine(visibleText(trimmed), trimmed)) classes.push("soap-heading");
  const classAttr = classes.length ? ` class="${classes.join(" ")}"` : "";
  return `<${tag}${classAttr}>${body}</${tag}>`;
}

const BLANK_PIECE = "@@SOAP_BLANK@@";

const INLINE_TAG_NAMES = "span|b|strong|u|i|em|font";

/**
 * A line break that the editor wrapped in formatting of its own, e.g.
 * `<strong><u><br></u></strong>` right after a bold + underlined exam
 * heading. The wrappers hold no text, so they are removed and the break
 * is left bare. Left in place, splitting at the `<br>` strands the
 * opening `<strong><u>` at the end of one line, and bold + underline can
 * bleed into every following line. Formatting that spans a `<br>` with
 * real text on either side (`<strong>a<br>b</strong>`) is untouched.
 */
function unwrapEmptyBreakWrappers(html: string) {
  const open = `<(?:${INLINE_TAG_NAMES})\\b[^>]*>`;
  const close = `<\/(?:${INLINE_TAG_NAMES})\\s*>`;
  const pair = new RegExp(
    `(?:${open}(?:\\s|&nbsp;|&#160;)*)+<br\\s*\/?\\s*>(?:(?:\\s|&nbsp;|&#160;)*${close})+`,
    "gi",
  );
  let prev = html;
  for (let i = 0; i < 10; i++) {
    const next = prev.replace(pair, "<br>");
    if (next === prev) break;
    prev = next;
  }
  return prev;
}

type InlineFrame = { name: string; open: string };

const INLINE_TAG = new RegExp(`<(\/)?(${INLINE_TAG_NAMES})\\b[^>]*>`, "gi");

/** Remove formatting pairs left empty by balancing, e.g. <strong><u></u></strong>. */
function dropEmptyInlinePairs(html: string) {
  const pair = new RegExp("<(" + INLINE_TAG_NAMES + ")>\\s*</\\1\\s*>", "gi");
  let prev = html;
  for (let i = 0; i < 10; i++) {
    const next = prev.replace(pair, "");
    if (next === prev) break;
    prev = next;
  }
  return prev;
}

/**
 * Balance inline formatting in each line produced by splitting at `<br>`.
 * Formatting still open at the end of a line is closed there and reopened
 * at the start of the next text line, so a bold / underlined block that
 * runs across lines looks the same, but no line can leave a tag open that
 * spills into later lines or sections. Closing tags with no matching open
 * tag in the same line are dropped.
 */
type BalancedPiece = { raw: string; html: string };

function balanceInlinePieces(pieces: string[]): BalancedPiece[] {
  let carried: InlineFrame[] = [];
  return pieces.map((piece) => {
    if (piece === BLANK_PIECE) return { raw: piece, html: piece };
    const stack: InlineFrame[] = carried.map((f) => ({ ...f }));
    let out = stack.map((f) => f.open).join("");
    let last = 0;
    for (const m of piece.matchAll(INLINE_TAG)) {
      const index = m.index ?? 0;
      out += piece.slice(last, index);
      last = index + m[0].length;
      const name = m[2].toLowerCase();
      if (!m[1]) {
        out += m[0];
        stack.push({ name, open: m[0] });
        continue;
      }
      let at = -1;
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].name === name) {
          at = i;
          break;
        }
      }
      if (at === -1) continue; // stray closing tag
      // Close (and later reopen) any tags opened inside this one.
      const inner = stack.slice(at + 1);
      for (let i = stack.length - 1; i >= at; i--) out += `</${stack[i].name}>`;
      stack.length = at;
      for (const f of inner) {
        out += f.open;
        stack.push(f);
      }
    }
    out += piece.slice(last);
    carried = stack.map((f) => ({ ...f }));
    for (let i = stack.length - 1; i >= 0; i--) out += `</${stack[i].name}>`;
    return { raw: piece, html: dropEmptyInlinePairs(out) };
  });
}

function splitOnBreaks(source: string) {
  return splitLinesOnBreaks(unwrapEmptyBreakWrappers(source));
}

function splitLinesOnBreaks(inner: string) {
  const parts = inner
    .split(/<br\s*\/?\s*>/gi)
    .map((part) => part.trim());
  // Keep interior blank lines (`a<br><br>b`); drop leading / trailing
  // `<br>`s and pieces that are only closing tags.
  const kept = parts.filter((part) => visibleText(part).length > 0);
  // A single text line split off from tag-only pieces (e.g.
  // `<strong><br>Bold</strong>`) still goes through the carry logic so
  // those tags are not lost.
  if (parts.length <= 1 || kept.length === 0) return kept;
  const out: string[] = [];
  let started = false;
  let pendingBlank = false;
  // Inline tags stranded in a dropped piece (e.g.
  // `<strong><u><br></u></strong>` splits into `<strong><u>`,
  // `</u></strong>`) must not be lost: a lost `</u></strong>` leaves
  // bold + underline open, which then bleeds into the rest of the
  // printed note and the narrative report after the attached notes.
  let carry = "";
  parts.forEach((part, index) => {
    if (visibleText(part).length > 0) {
      if (started && pendingBlank) out.push(BLANK_PIECE);
      out.push(carry + part);
      carry = "";
      started = true;
      pendingBlank = false;
      return;
    }
    const tags = inlineTagsOf(part);
    if (!started) {
      // Leading piece: keep its tags for the first text piece.
      carry += tags;
      return;
    }
    const trailing = parts.slice(index + 1).every((rest) => visibleText(rest).length === 0);
    if (trailing) {
      // Trailing piece: its tags close the previous text piece.
      if (tags && out.length) out[out.length - 1] += tags;
      return;
    }
    if (isBlankSpacer(part)) pendingBlank = true;
    carry += tags;
  });
  if (carry && out.length) {
    // Tags carried past the last text piece close it.
    const last = out.length - 1;
    if (out[last] !== BLANK_PIECE) out[last] += carry;
  }
  return out;
}

/** Opening / closing inline formatting tags inside a piece, in order. */
function inlineTagsOf(part: string) {
  return (part.match(/<\/?(?:span|b|strong|u|i|em|font)\b[^>]*>/gi) ?? []).join("");
}

function renderPiece(tag: string, piece: BalancedPiece) {
  return piece.html === BLANK_PIECE ? blankSpacer(tag) : decorateBlock(tag, piece.raw, piece.html);
}

/** Inline formatting left open at the end of a whole block is closed there. */
function closeOpenInline(html: string) {
  return balanceInlinePieces([html])[0].html;
}

function paragraphsFrom(inner: string) {
  const pieces = splitOnBreaks(inner);
  const source = pieces.length ? pieces : [inner];
  return balanceInlinePieces(source).map((piece) => renderPiece("p", piece)).join("");
}

function rewriteList(html: string) {
  return html.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_match, inner: string) => {
    const pieces = splitOnBreaks(inner);
    if (pieces.length <= 1) return decorateBlock("li", inner);
    return balanceInlinePieces(pieces).map((piece) => renderPiece("li", piece)).join("");
  });
}

const TOP_LEVEL_SOURCE =
  "<(p|div|li|h[1-6]|blockquote)\\b[^>]*>[\\s\\S]*?<\\/\\1>|<ul\\b[^>]*>[\\s\\S]*?<\\/ul>|<ol\\b[^>]*>[\\s\\S]*?<\\/ol>|<table\\b[^>]*>[\\s\\S]*?<\\/table>";

function rewriteTopLevel(html: string): string {
  const re = new RegExp(TOP_LEVEL_SOURCE, "gi");
  let out = "";
  let last = 0;
  for (const match of html.matchAll(re)) {
    const index = match.index ?? 0;
    const before = html.slice(last, index);
    if (visibleText(before)) out += paragraphsFrom(before);
    const full = match[0];
    const tag = (match[1] || "").toLowerCase();
    if (!tag) {
      out += /<li\b/i.test(full) ? rewriteList(full) : full;
    } else {
      const inner = full.replace(/^<[^>]+>/, "").replace(new RegExp(`</${tag}>$`, "i"), "");
      if (/<(p|div|ul|ol|table|li|h[1-6]|blockquote)\b/i.test(inner)) {
        out += `<${tag}>${rewriteTopLevel(inner)}</${tag}>`;
      } else {
        const pieces = splitOnBreaks(inner);
        if (pieces.length <= 1) out += decorateBlock(tag, inner);
        else
          out += balanceInlinePieces(pieces)
            .map((piece) => renderPiece(tag === "li" ? "li" : "p", piece))
            .join("");
      }
    }
    last = index + full.length;
  }
  const tail = html.slice(last);
  if (visibleText(tail)) out += paragraphsFrom(tail);
  return out;
}

/** Turn stored note HTML into print HTML. Short region lines stay whole. */
export function prepareSoapPrintHtml(html: string | undefined | null) {
  const cleaned = stripPrintChrome(html ?? "").trim();
  if (!visibleText(cleaned)) return '<p class="soap-keep">-</p>';
  const prepared = rewriteTopLevel(cleaned);
  return visibleText(prepared) ? prepared : '<p class="soap-keep">-</p>';
}

function officeBlock(config: SoapPrintOffice) {
  const logo = config.logoDataUrl.trim()
    ? `<img alt="Office logo" src="${escapePrintHtml(config.logoDataUrl)}" class="logo" />`
    : "";
  const fax = config.officeFax.trim() ? ` &nbsp;|&nbsp; F: ${escapePrintHtml(config.officeFax)}` : "";
  return `<header class="letterhead">
      ${logo}
      <div class="office-info">
        <p class="office-name">${escapePrintHtml(config.officeName)}</p>
        <p class="office-detail">${escapePrintHtml(config.officeAddress)}<br />T: ${escapePrintHtml(config.officePhone)}${fax}<br />${escapePrintHtml(config.officeEmail)}</p>
      </div>
    </header>
    <div class="patient-banner">
      <div>
        <p class="label">Patient</p>
        <p class="name">${escapePrintHtml(config.patientName)}</p>
      </div>
      <p class="doc-title">Clinical SOAP Notes</p>
    </div>`;
}

export function buildSoapEncounterMarkup(encounters: SoapPrintEncounter[]) {
  return encounters
    .map((encounter, index) => {
      const pageClass = index === 0 ? "encounter" : "encounter encounter-new-page";
      const sections = SECTIONS.map(
        (section) => `<section class="soap-section">
      <div class="soap-label">${section.label}</div>
      <div class="soap-content">${prepareSoapPrintHtml(encounter.soap[section.key])}</div>
    </section>`,
      ).join("");
      return `<article class="${pageClass}">
    <header class="visit-header">
      <div class="visit-title">
        <p class="visit-date">${escapePrintHtml(encounter.encounterDate)}</p>
        <p class="visit-type">${escapePrintHtml(encounter.appointmentType)}</p>
      </div>
      <p class="visit-provider">Provider: <strong>${escapePrintHtml(encounter.provider)}</strong></p>
    </header>
    ${sections}
  </article>`;
    })
    .join("");
}

function notesFooter(officeName: string) {
  return `<p class="print-footer">${escapePrintHtml(officeName)} &bull; Confidential Medical Record</p>`;
}

/** Encounter pages that precede a narrative or billing statement. */
export function buildSoapPrintFragment(config: SoapPrintOffice & { encounters: SoapPrintEncounter[] }) {
  if (!config.encounters.length) return "";
  return `<div class="soap-pages soap-print">
    ${officeBlock(config)}
    ${buildSoapEncounterMarkup(config.encounters)}
    ${notesFooter(config.officeName)}
  </div>`;
}

/** Standalone Print Encounters document. */
export function buildSoapPrintDocument(config: SoapPrintOffice & { encounters: SoapPrintEncounter[] }) {
  const title = config.documentTitle?.trim() || `SOAP Notes - ${config.patientName}`;
  const encounters = config.encounters.length
    ? buildSoapEncounterMarkup(config.encounters)
    : '<p class="empty-notes">No encounters found for this patient.</p>';
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${escapePrintHtml(title)}</title>
    <style>
      ${SOAP_PRINT_PAGE_CSS}
      ${SOAP_PRINT_BASE_CSS}
      ${SOAP_PRINT_CSS}
    </style>
  </head>
  <body class="soap-print">
    <main>
      ${officeBlock(config)}
      ${encounters}
      ${notesFooter(config.officeName)}
    </main>
  </body>
</html>`;
}

/** Page box for the standalone notes. Narratives keep their own @page. */
export const SOAP_PRINT_PAGE_CSS = `
@page {
  size: Letter;
  margin: 0.7in;
}
`;

const SOAP_PRINT_BASE_CSS = `
*, *::before, *::after { box-sizing: border-box; }
html, body.soap-print {
  margin: 0;
  padding: 0;
  background: #fff;
  color: #111;
}
body.soap-print {
  font-family: "Helvetica Neue", Helvetica, Arial, sans-serif;
  font-size: 12px;
  line-height: 1.45;
}
`;

/**
 * Rules for `.soap-print`. Safe inside the narrative document after its
 * `.soap-pages * { all: unset }` reset: every property the notes need is
 * set again here. Page breaks use !important so a later reset cannot stack
 * the next visit under the previous one.
 */
export const SOAP_PRINT_CSS = `
.soap-print {
  display: block;
  background: #fff;
  color: #111;
  font-family: "Helvetica Neue", Helvetica, Arial, sans-serif;
  font-size: 12px;
  line-height: 1.45;
}
.soap-print, .soap-print * {
  overflow-wrap: anywhere;
  max-width: 100%;
}
.soap-print button,
.soap-print input,
.soap-print select,
.soap-print textarea,
.soap-print nav,
.soap-print .no-print {
  display: none !important;
}
.soap-print .letterhead {
  display: flex;
  align-items: flex-start;
  gap: 16px;
  margin: 0 0 12px 0;
  padding: 0 0 8px 0;
  border: 0;
  border-bottom: 1.5pt solid #111;
  background: transparent;
  break-inside: avoid;
  page-break-inside: avoid;
}
.soap-print .logo {
  display: block;
  height: 64px;
  width: auto;
  max-width: 180px;
  object-fit: contain;
  flex-shrink: 0;
}
.soap-print .office-info { flex: 1; text-align: right; margin: 0; padding: 0; }
.soap-print .office-name {
  display: block;
  margin: 0;
  padding: 0;
  font-size: 15px;
  font-weight: 700;
  line-height: 1.2;
  color: #111;
}
.soap-print .office-detail {
  display: block;
  margin: 2px 0 0 0;
  padding: 0;
  font-size: 11px;
  line-height: 1.45;
  color: #111;
}
.soap-print .patient-banner {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  gap: 16px;
  margin: 0 0 16px 0;
  padding: 0 0 8px 0;
  border: 0;
  border-bottom: 1pt solid #111;
  border-radius: 0;
  background: transparent;
  break-inside: avoid;
  page-break-inside: avoid;
  break-after: avoid;
  page-break-after: avoid;
}
.soap-print .patient-banner .label {
  display: block;
  margin: 0;
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #111;
}
.soap-print .patient-banner .name {
  display: block;
  margin: 1px 0 0 0;
  font-size: 14px;
  font-weight: 700;
  color: #111;
}
.soap-print .patient-banner .doc-title {
  display: block;
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #111;
}
.soap-print .encounter {
  display: block;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  break-inside: auto;
  page-break-inside: auto;
}
.soap-print .encounter-new-page {
  break-before: page !important;
  page-break-before: always !important;
}
.soap-print .visit-header {
  display: block;
  margin: 0 0 12px 0;
  padding: 0 0 6px 0;
  border: 0;
  border-bottom: 1.25pt solid #111;
  background: transparent;
  break-inside: avoid !important;
  page-break-inside: avoid !important;
  break-after: avoid !important;
  page-break-after: avoid !important;
}
.soap-print .visit-title {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 16px;
}
.soap-print .visit-date,
.soap-print .visit-type,
.soap-print .visit-provider {
  display: block;
  margin: 0;
  padding: 0;
  color: #111;
  background: transparent;
}
.soap-print .visit-date { font-size: 14px; font-weight: 700; }
.soap-print .visit-type { font-size: 12px; font-weight: 700; text-align: right; }
.soap-print .visit-provider { margin-top: 3px; font-size: 12px; }
.soap-print .soap-section {
  display: block;
  margin: 0 0 12px 0;
  padding: 0;
  border: 0;
  background: transparent;
  break-inside: auto;
  page-break-inside: auto;
}
.soap-print .soap-label {
  display: block;
  margin: 0 0 4px 0;
  padding: 0 0 2px 0;
  border: 0;
  border-bottom: 0.6pt solid #111;
  background: transparent;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #111;
  break-inside: avoid !important;
  page-break-inside: avoid !important;
  break-after: avoid !important;
  page-break-after: avoid !important;
}
.soap-print .soap-label + .soap-content {
  break-before: avoid;
  page-break-before: avoid;
}
.soap-print .soap-content {
  display: block;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  font-size: 12px;
  line-height: 1.45;
  color: #111;
  break-inside: auto;
  page-break-inside: auto;
  orphans: 2;
  widows: 2;
}
.soap-print .soap-content p,
.soap-print .soap-content div,
.soap-print .soap-content li {
  display: block;
  margin: 0 0 3px 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: #111;
  text-indent: 0;
}
.soap-print .soap-content li { display: list-item; margin-left: 18px; }
.soap-print .soap-keep {
  break-inside: avoid !important;
  page-break-inside: avoid !important;
}
.soap-print .soap-heading {
  font-weight: 700;
  break-inside: avoid !important;
  page-break-inside: avoid !important;
  break-after: avoid !important;
  page-break-after: avoid !important;
}
.soap-print strong, .soap-print b { font-weight: 700; }
.soap-print em, .soap-print i { font-style: italic; }
.soap-print u { text-decoration: underline; }
.soap-print s, .soap-print strike, .soap-print del { text-decoration: line-through; }
.soap-print sub { vertical-align: sub; font-size: smaller; }
.soap-print sup { vertical-align: super; font-size: smaller; }
.soap-print br { display: block; }
.soap-print a { color: #111; }
.soap-print .print-footer {
  display: block;
  margin: 16px 0 0 0;
  padding: 6px 0 0 0;
  border: 0;
  border-top: 0.6pt solid #111;
  background: transparent;
  font-size: 9px;
  color: #111;
  text-align: center;
  break-inside: avoid;
  page-break-inside: avoid;
}
.soap-print .empty-notes { margin: 0; color: #111; }
`;
