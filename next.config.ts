import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingRoot: __dirname,
  // G.O.A.T.+ MRI referral prints its PDF with headless Chromium on the server
  // (src/lib/mcp/pdf.ts). Keep these as plain node_modules so the Chromium
  // binary ships with the /api/mcp function.
  serverExternalPackages: ["@sparticuz/chromium", "puppeteer-core"],
  outputFileTracingIncludes: {
    "/api/mcp": ["./node_modules/@sparticuz/chromium/bin/**"],
  },
  turbopack: {
    root: __dirname,
  },
  async redirects() {
    return [
      { source: "/settings", has: [{ type: "query", key: "section", value: "goat" }], destination: "/settings/goat#chat", permanent: false },
      { source: "/settings", has: [{ type: "query", key: "section", value: "goatPage" }], destination: "/settings/goat#goat-page", permanent: false },
    ];
  },
};

export default nextConfig;
