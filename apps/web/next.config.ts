import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  devIndicators: false,
  transpilePackages: [
    "@flagstage/agent",
    "@flagstage/ai",
    "@flagstage/analytics",
    "@flagstage/auth",
    "@flagstage/config",
    "@flagstage/core",
    "@flagstage/db",
    "@flagstage/domains",
    "@flagstage/forms",
    "@flagstage/importer",
    "@flagstage/jobs",
    "@flagstage/publish",
    "@flagstage/storage",
    "@flagstage/ui"
  ],
  // Browser rendering loads Playwright when an import starts in this process.
  serverExternalPackages: ["playwright-core"],
  poweredByHeader: false
};

export default nextConfig;
