import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingRoot: __dirname,
  // G.O.A.T.+ referral PDF (src/lib/mcp/pdf-render.ts) prints with headless
  // Chromium on the server. Both packages stay plain node_modules, and the
  // Chromium files in @sparticuz/chromium/bin are shipped with the /api/mcp
  // function. #365 failed in production because that bin/ folder was missing.
  serverExternalPackages: ["@sparticuz/chromium", "puppeteer-core", "pdfjs-dist", "jsdom"],
  outputFileTracingIncludes: {
    "/api/mcp": ["./node_modules/@sparticuz/chromium/bin/**"],
    "/api/mcp/route": ["./node_modules/@sparticuz/chromium/bin/**"],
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

export default nextConfig;
