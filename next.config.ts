import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingRoot: __dirname,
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
