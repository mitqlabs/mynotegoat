import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingRoot: __dirname,
  // The referral "Email" button prints its PDF with headless Chromium on the
  // server (src/lib/referral-pdf-server.ts). Keep these as plain node_modules
  // so the Chromium binary ships with the /api/referral-pdf function.
  serverExternalPackages: ["@sparticuz/chromium", "puppeteer-core"],
  outputFileTracingIncludes: {
    "/api/referral-pdf": ["./node_modules/@sparticuz/chromium/bin/**"],
  },
  turbopack: {
    root: __dirname,
  },
  async redirects() {
    return [
      { source: "/settings", has: [{ type: "query", key: "section", value: "goat" }], destination: "/settings?tab=goat#chat", permanent: false },
      { source: "/settings", has: [{ type: "query", key: "section", value: "goatPage" }], destination: "/settings?tab=goat#goat-page", permanent: false },
    ];
  },
};
