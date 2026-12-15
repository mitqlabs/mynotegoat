/**
 * Prints one document's HTML to a PDF on the server, with headless Chromium:
 * the same engine and the same print CSS (@page Letter, 0.55in margins) as the
 * case page's Generate PDF → Save as PDF, so the saved file matches it.
 *
 * Locked down: JavaScript off, and every request except inline data: URLs
 * (the office logo) is blocked, so a template can never load anything from
 * the network. Loaded only when a G.O.A.T.+ referral is confirmed.
 *
 * Vercel: @sparticuz/chromium. Local dev / tests: set MCP_PDF_CHROME_PATH to a
 * Chrome or Chromium binary.
 */
export type PdfRenderer = (html: string) => Promise<Uint8Array>;

export const renderPdfWithChromium: PdfRenderer = async (html) => {
  const puppeteer = (await import("puppeteer-core")).default;
  const localChrome = (process.env.MCP_PDF_CHROME_PATH ?? "").trim();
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
    await page.setContent(html, { waitUntil: "load", timeout: 15_000 });
    const pdf = await page.pdf({ format: "letter", preferCSSPageSize: true, printBackground: true, timeout: 20_000 });
    return new Uint8Array(pdf);
  } finally {
    await browser.close().catch(() => undefined);
  }
};
