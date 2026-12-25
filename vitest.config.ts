import { defineConfig } from "vitest/config";

export default defineConfig({
  esbuild: { jsx: "automatic" },
  test: {
    environment: "node",
    include: ["packages/**/*.test.ts", "apps/**/*.test.ts", "script/**/*.test.ts"],
    exclude: ["**/.next/**", "**/node_modules/**", "**/dist/**", "**/*.node-test.ts"],
    // Publishing a site that embeds a video asks the video service about it. Pointing
    // that at a loopback address the public-address guard refuses keeps every unit
    // test offline. A test of the lookups themselves supplies its own service.
    env: { FLAGSTAGE_OEMBED_API_BASE: "http://127.0.0.1:9" },
    testTimeout: 30_000,
    hookTimeout: 30_000
  }
});
