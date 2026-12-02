import type { NextConfig } from "next";
import { parseAllowIndexing, securityHeaderRules } from "./src/lib/security-headers";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  async headers() {
    return securityHeaderRules({
      dev: process.env.NODE_ENV === "development",
      allowIndexing: parseAllowIndexing(process.env.ALLOW_INDEXING),
    });
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
