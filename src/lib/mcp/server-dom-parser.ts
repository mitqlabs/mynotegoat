/**
 * Server-side DOMParser for narrative report cleanup.
 *
 * The narrative report cleanup (src/lib/report-html-cleanup.ts) removes empty
 * sections and normalizes spacing (one blank line between sections, never
 * more) with the browser's DOMParser. On the server (G.O.A.T.+
 * goat_generate_report_pdf) there is no DOMParser, so the cleanup used to be
 * skipped and G.O.A.T.+ PDFs kept the template's leftover blank lines, e.g.
 * the 3-4 blank lines between "Future Care" and "Future Non-Surgical Spinal
 * Decompression" left behind when the empty Spinal Decompression conditional
 * block is dropped. jsdom provides a DOMParser whose cleanup output is
 * identical to Chrome's, so the PDF gets the same spacing as the on-site
 * preview.
 *
 * Never overrides a real (browser) DOMParser.
 */
import { JSDOM } from "jsdom";

export function installServerDomParser(): void {
  const g = globalThis as { DOMParser?: unknown };
  if (typeof g.DOMParser === "undefined") {
    g.DOMParser = new JSDOM("").window.DOMParser;
  }
}
