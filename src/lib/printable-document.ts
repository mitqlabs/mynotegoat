/**
 * The printable page every document template prints through (Imaging Request,
 * Specialist Referral, letters, narratives). Pure string building, so the case
 * page's Generate PDF (browser print) and the G.O.A.T.+ MRI referral (server
 * PDF saved into the patient's file) print the exact same HTML.
 */
import { SOAP_PRINT_CSS } from "@/lib/print-soap";
import { applyLabelValueHangingIndent, stripHtmlIndentation } from "@/lib/document-html-layout";

export function buildDocumentTitle(caseNumber: string, lastName: string, firstName: string, docType: string) {
  const nameStr = [lastName, firstName].filter(Boolean).join(", ");
  const prefix = [caseNumber, nameStr].filter(Boolean).join(" ");
  return prefix ? `${prefix} - ${docType}` : docType;
}

export function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export type PrintableDocumentConfig = {
  title: string;
  headerHtml: string;
  bodyHtml: string;
  headerFontFamily: string;
  fontFamily: string;
  includeLogo: boolean;
  logoDataUrl: string;
  encounterPagesHtml?: string;
  billingPagesHtml?: string;
};

// stripHtmlIndentation and applyLabelValueHangingIndent now live in
// src/lib/document-html-layout.ts so the settings preview and the
// generated PDF both apply the same label/value layout.

export function buildPrintableDocumentHtml(config: PrintableDocumentConfig) {
  const { title, headerHtml, fontFamily, includeLogo, logoDataUrl } = config;
  const bodyHtml = applyLabelValueHangingIndent(stripHtmlIndentation(config.bodyHtml));
  const encounterPagesHtml = config.encounterPagesHtml ?? "";
  const billingPagesHtml = config.billingPagesHtml ?? "";
  const headerFontFamily = config.headerFontFamily;
  const safeTitle = escapeHtml(title);
  const safeHeaderFontFamily = escapeHtml(headerFontFamily || "Georgia, 'Times New Roman', serif");
  const safeFontFamily = escapeHtml(fontFamily || "Georgia, 'Times New Roman', serif");
  const safeLogoDataUrl = escapeHtml(logoDataUrl || "");
  const logoMarkup =
    includeLogo && safeLogoDataUrl
      ? `<img alt="Office Logo" src="${safeLogoDataUrl}" class="office-logo" />`
      : "";
  const headerTopMarkup = (logoMarkup || headerHtml.trim())
    ? `<div class="header-top">${headerHtml.trim() ? `<div class="header">${headerHtml}</div>` : ""}${logoMarkup}</div>`
    : "";
  const headerMarkup = "";

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${safeTitle}</title>
    <style>
      *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
      :root { color-scheme: light; }
      body {
        margin: 0;
        padding: 0;
        background: #fff;
        color: #13293d;
        font-family: ${safeFontFamily};
        font-size: 14px;
        line-height: 1.6;
      }
      /* Reset most structural elements inside .content, BUT NOT our
         own .kv / .kv-cont divs (they depend on padding/margin rules
         defined further down). */
      .content section, .content article, .content aside,
      .content details, .content summary, .content figure, .content figcaption,
      .content dl, .content dt, .content dd, .content blockquote, .content pre,
      .content fieldset, .content legend, .content nav, .content footer, .content header,
      .content div:not(.kv):not(.kv-cont) {
        margin: 0 !important; padding: 0 !important; border: 0 !important; text-indent: 0 !important;
        margin-left: 0 !important; padding-left: 0 !important;
      }
      /* Never let one over-wide line shrink the whole printout. Chrome scales
         the entire document down (tiny text, wide page) when anything
         overflows the page width, so force every inline run to be breakable
         and every box to stay inside the page. */
      .content, .content * { max-width: 100%; overflow-wrap: anywhere; }
      .content *:not(.kv-label) { white-space: pre-wrap !important; }
      .content img, .content table, .content svg, .content video { max-width: 100% !important; height: auto; }
      h1, h2, h3, h4, h5, h6 { margin: 14px 0 4px 0; text-indent: 0; }
      p { margin: 0 0 6px 0; text-indent: 0; }
      ul, ol { margin: 0 0 6px 0; padding-left: 20px; text-indent: 0; }
      li { margin: 0 0 2px 0; text-indent: 0; }
      dd { margin-left: 0; }
      blockquote { margin: 0 0 6px 0; padding-left: 12px; border-left: 3px solid #ccc; }
      table { border-collapse: collapse; width: 100%; margin: 0 0 8px 0; }
      td, th { padding: 3px 6px; text-align: left; font-size: 13px; }
      .wrapper {
        width: 100%;
        margin: 0;
        padding: 0;
      }
      .content {
        margin: 0;
        white-space: pre-wrap;
        /* overflow-wrap only breaks words that literally can't fit on
           a line. word-break: normal keeps whole words together. And
           hyphens: none stops &shy; soft-hyphens that get pasted in
           from PDFs from breaking words mid-character. */
        overflow-wrap: break-word;
        word-break: normal;
        hyphens: none;
        -webkit-hyphens: none;
        font-family: ${safeFontFamily};
        font-size: 14px;
        line-height: 1.6;
      }
      /* Label + value rows. applyLabelValueHangingIndent converts:
           <p>Label:   value</p>
         into:
           <div class="kv"><span class="kv-label">Label:</span><span class="kv-value">value</span></div>
         and subsequent orphan paragraphs into <div class="kv-cont">.

         Layout approach: FIXED label column (170px) with hanging
         indent, so every row's value starts at the same x-position
         and wrapped value lines sit under themselves. No grid —
         grids stack rows independently and can't align multi-line
         continuations with the first row's label column. */
      .content .kv,
      .content .kv-cont {
        margin: 0 0 4px 0;
        padding: 0 0 0 170px;
        white-space: pre-wrap;
        overflow-wrap: break-word;
        word-break: normal;
        hyphens: none;
        -webkit-hyphens: none;
      }
      .content .kv {
        /* Pull line 1 back by the label-column width so the label
           appears at x=0. Wrapped value lines stay at 170px. */
        text-indent: -170px;
      }
      .content .kv-cont {
        /* Continuation lines are fully in the value column (no pull-back). */
        text-indent: 0;
      }
      .content .kv-label {
        display: inline-block;
        width: 170px;
        vertical-align: top;
        font-weight: inherit;
        text-indent: 0;
      }
      .content .kv-value {
        /* Inline — wraps inside the available width after the label. */
        text-indent: 0;
      }
      .header {
        flex: 1;
        text-align: left;
        white-space: pre-wrap;
        overflow-wrap: break-word;
        word-break: normal;
        font-family: ${safeHeaderFontFamily};
        font-size: 13px;
        line-height: 1.5;
      }
      .header-top {
        display: flex !important;
        justify-content: space-between !important;
        align-items: flex-start !important;
        margin: 0 0 12px 0 !important;
        gap: 16px !important;
      }
      .office-logo {
        max-height: 100px;
        min-height: 60px;
        width: auto;
        max-width: 300px;
        min-width: 120px;
        object-fit: contain;
        display: block;
      }

      /* ── Attached SOAP encounter pages ──
         Use "all: initial" to completely isolate from the narrative
         document's CSS (its global p, *, body rules were leaking in
         and causing visible paragraph-indent / tab artefacts).
         The note layout itself lives in src/lib/print-soap.ts so this
         attachment and Print Encounters break the same way.          */
      .soap-pages {
        all: initial !important;
        display: block !important;
        box-sizing: border-box !important;
        font-family: "Helvetica Neue", Helvetica, Arial, sans-serif !important;
        font-size: 12px !important;
        line-height: 1.45 !important;
        color: #111 !important;
        white-space: normal !important;
        background: #fff !important;
      }
      /* Reset every child element to inherit from .soap-pages, not from body/global */
      .soap-pages * {
        all: unset;
        display: revert;
        box-sizing: border-box;
        white-space: normal !important;
        text-indent: 0 !important;
        font-family: inherit;
        font-size: inherit;
        line-height: inherit;
        color: inherit;
      }
      ${SOAP_PRINT_CSS}

      /* ── Attached Billing Statement pages ── */
      .billing-pages {
        font-family: "Helvetica Neue", Helvetica, Arial, sans-serif;
        font-size: 11px;
        line-height: 1.4;
        color: #121a27;
        white-space: normal !important;
      }
      .billing-pages, .billing-pages * { white-space: normal !important; }
      .billing-pages .bill-letterhead {
        display: flex;
        align-items: flex-start;
        gap: 12px;
        padding-bottom: 6px;
        border-bottom: 2px solid #0d79bf;
        margin-bottom: 8px;
      }
      .billing-pages .bill-logo {
        height: 60px;
        width: auto;
        max-width: 160px;
        object-fit: contain;
        flex-shrink: 0;
      }
      .billing-pages .bill-office-info { flex: 1; text-align: right; }
      .billing-pages .bill-office-name { font-size: 14px; font-weight: 700; color: #0d79bf; margin: 0; line-height: 1.2; }
      .billing-pages .bill-office-detail { font-size: 10px; color: #444; line-height: 1.4; margin: 0; }
      .billing-pages .bill-title { text-align: center; font-size: 16px; font-weight: 700; margin: 10px 0 8px 0; color: #0d79bf; }
      .billing-pages .bill-meta-row {
        border-top: 1px solid #d0dfe9;
        padding-top: 6px;
        margin-bottom: 8px;
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
        gap: 8px;
        font-size: 10px;
      }
      .billing-pages .bill-section { margin-top: 8px; }
      .billing-pages .bill-section h3 { margin: 0 0 4px 0; font-size: 12px; font-weight: 700; color: #0d79bf; }
      .billing-pages table { width: 100%; border-collapse: collapse; }
      .billing-pages th, .billing-pages td {
        border: 1px solid #d0dfe9;
        padding: 3px 6px;
        font-size: 10px;
        vertical-align: top;
        text-align: left;
      }
      .billing-pages th {
        background: #f0f6fb;
        font-size: 9px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.03em;
        color: #5a7a8f;
      }
      .billing-pages .bill-totals { margin-top: 8px; display: flex; justify-content: flex-end; }
      .billing-pages .bill-total-box {
        background: #0d79bf !important;
        color: #fff !important;
        padding: 8px 18px;
        font-size: 14px;
        font-weight: 700;
        border-radius: 4px;
        -webkit-print-color-adjust: exact;
        print-color-adjust: exact;
      }

      @page {
        size: Letter;
        margin: 0.55in;
      }
    </style>
  </head>
  <body>
    ${encounterPagesHtml}
    <main class="wrapper"${encounterPagesHtml ? ' style="page-break-before: always;"' : ""}>
      ${headerTopMarkup}
      ${headerMarkup}
      <div class="content">${bodyHtml}</div>
    </main>
    ${billingPagesHtml}
  </body>
</html>`;
}
