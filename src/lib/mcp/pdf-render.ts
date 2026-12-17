/**
 * Prints a referral's printable HTML (the exact HTML the case page's Generate
 * PDF writes into its print window, from src/lib/referral-document.ts) to a
 * PDF on the server, with headless Chromium: the same engine and the same
 * print settings as Chrome's print dialog → Save as PDF with Headers and
 * Footers off (Letter, the document's own @page margins, scale 100%,
 * Background Graphics off).
 *
 * The only addition: @font-face stand-ins for the Mac / Windows fonts the
 * templates name, which the server doesn't have (see pdf-fonts.ts).
 *
 * Locked down: JavaScript off, and every request except inline data: URLs
 * (the office logo, the fonts) is blocked, so a template can never load
 * anything from the network.
 *
 * Vercel: @sparticuz/chromium. It MUST stay in serverExternalPackages and its
 * bin/ folder MUST be traced into the /api/mcp function (next.config.ts):
 * #365 failed in production with 'The input directory
 * "/var/task/node_modules/@sparticuz/chromium/bin" does not exist' because
 * the bin/ files were not shipped. Local dev and tests: REFERRAL_PDF_CHROME_PATH,
 * else a Chrome found on the machine.
 */
import { existsSync } from "node:fs";
import { referralPdfFontCss } from "@/lib/mcp/pdf-fonts";

export type PdfRenderer = (html: string) => Promise<Uint8Array>;

const LOCAL_CHROME_CANDIDATES = [
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];

function localChromePath(): string {
  const fromEnv = (process.env.REFERRAL_PDF_CHROME_PATH ?? "").trim();
  if (fromEnv) return fromEnv;
  if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) return "";
  return LOCAL_CHROME_CANDIDATES.find((p) => existsSync(p)) ?? "";
}

/** The printable HTML plus the font stand-ins (added at the end of <head>, nothing else changes). */
export function withServerFonts(html: string): string {
  const style = "<style data-goat-pdf-fonts>" + referralPdfFontCss() + "</style>";
  return /<\/head>/i.test(html) ? html.replace(/<\/head>/i, style + "</head>") : style + html;
}

export const renderReferralPdf: PdfRenderer = async (html) => {
  const puppeteer = (await import("puppeteer-core")).default;
  const localChrome = localChromePath();
  let launch: Parameters<typeof puppeteer.launch>[0];
  if (localChrome) {
    launch = { executablePath: localChrome, headless: true, args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"] };
  } else {
    const chromium = (await import("@sparticuz/chromium")).default;
    launch = { executablePath: await chromium.executablePath(), headless: "shell", args: [...chromium.args] };
  }
  const browser = await puppeteer.launch(launch);
  try {
    const page = await browser.newPage();
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on("request", (req) => {
      const url = req.url();
      if (url.startsWith("data:") || url === "about:blank") void req.continue();
      else void req.abort();
    });
    await page.emulateMediaType("print");
    await page.setContent(withServerFonts(html), { waitUntil: "load", timeout: 15_000 });
    const pdf = await page.pdf({
      format: "letter",
      preferCSSPageSize: true,
      printBackground: false,
      displayHeaderFooter: false,
      scale: 1,
      timeout: 20_000,
    });
    return new Uint8Array(pdf);
  } finally {
    await browser.close().catch(() => undefined);
  }
};
