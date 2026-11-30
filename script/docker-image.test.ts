import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dockerfile = readFileSync(join(root, "docker/Dockerfile"), "utf8");

function stage(name: string): string {
  const parts = dockerfile.split(/^FROM /m).slice(1);
  const found = parts.find((part) => new RegExp(`^\\S+ AS ${name}[ \\t]*\\n`).test(part));
  if (!found) throw new Error(`No ${name} stage in docker/Dockerfile.`);
  return found;
}

describe("docker image", () => {
  it("installs the Playwright version the importer depends on", () => {
    const pinned = /^ARG PLAYWRIGHT_VERSION=(\S+)$/m.exec(dockerfile)?.[1];
    const manifest = JSON.parse(
      readFileSync(join(root, "packages/importer/package.json"), "utf8")
    ) as { dependencies: Record<string, string> };
    expect(pinned).toBeTruthy();
    expect(manifest.dependencies["playwright-core"]).toBe(pinned);
  });

  it("puts Chromium in the default target and keeps it out of the chat Lambda", () => {
    const stages = dockerfile.split(/^FROM /m).slice(1);
    const last = stages[stages.length - 1] ?? "";
    expect(last).toMatch(/^runtime\b/);
    expect(last).toContain("playwright-core/cli.js install chromium-headless-shell");
    expect(last).toContain("IMPORT_RENDER_NO_SANDBOX=1");
    expect(stage("runtime")).not.toContain("chromium");
    expect(stage("lambda")).not.toContain("chromium");
  });
});
