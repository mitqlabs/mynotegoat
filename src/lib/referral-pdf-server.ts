import { existsSync } from "node:fs";

/**
 * Prints a document's printable HTML (the exact HTML the case page's
 * Generate PDF writes into its print window) to a PDF file on the server,
 * with headless Chromium: the same engine and print CSS (@page Letter,
 * 0.55in margins) as Generate PDF -> Save as PDF.
 *
 * Locked down: JavaScript off, and every request except inline data: URLs
 * (the office logo) is blocked.
 *
 * Vercel: @sparticuz/chromium. Local dev / tests: REFERRAL_PDF_CHROME_PATH,
 * else a Chrome/Chromium binary found on the machine.
 */
export type PdfRenderer = (html: string) => Promise<Uint8Array>;

const LOCAL_CHROME_CANDIDATES = [
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
];

function localChromePath(): string {
  const fromEnv = (process.env.REFERRAL_PDF_CHROME_PATH ?? process.env.MCP_PDF_CHROME_PATH ?? "").trim();
  if (fromEnv) return fromEnv;
  if (process.env.VERCEL) return "";
  return LOCAL_CHROME_CANDIDATES.find((p) => existsSync(p)) ?? "";
}

export const renderReferralPdf: PdfRenderer = async (html) => {
  const puppeteer = (await import("puppeteer-core")).default;
  const localChrome = localChromePath();
  let launch: Parameters<typeof puppeteer.launch>[0];
  if (localChrome) {
    launch = { executablePath: localChrome, headless: true, args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"] };
  } else {
    const chromium = (await import("@sparticuz/chromium")).default;
    launch = { executablePath: await chromium.executablePath(), headless: true, args: chromium.args };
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
    await page.setContent(html, { waitUntil: "load", timeout: 15_000 });
    const pdf = await page.pdf({ format: "letter", preferCSSPageSize: true, printBackground: true, timeout: 20_000 });
    return new Uint8Array(pdf);
  } finally {
    await browser.close().catch(() => undefined);
  }
};
