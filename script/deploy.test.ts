import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "deploy.sh");

function deploy(env: Record<string, string>, args: string[] = []) {
  return spawnSync("bash", [script, ...args], {
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin", ...env }
  });
}

describe("deploy.sh without an image", () => {
  it("stops before calling AWS and says how to get an image", () => {
    const result = deploy({});
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("No container image to deploy");
    expect(result.stderr).toContain("./deploy.sh --build");
    expect(result.stderr).toContain("IMAGE_URI=");
  });

  it("needs the Lambda image as well as the web image", () => {
    const result = deploy({
      IMAGE_URI: "registry.example.com/acme:abc1234"
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("LAMBDA_IMAGE_URI=");
  });
});
