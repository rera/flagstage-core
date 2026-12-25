import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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

describe("deployment template upload", () => {
  const images = {
    IMAGE_URI: "registry.example.com/acme:web",
    LAMBDA_IMAGE_URI: "registry.example.com/acme:worker"
  };

  it("requires a bucket before building or deploying", () => {
    for (const args of [[], ["--build"]]) {
      const result = deploy(images, args);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("CFN_TEMPLATE_BUCKET");
    }
  });

  it.each([false, true])("stages the full template in S3 (build=%s)", (build) => {
    const bin = mkdtempSync(join(tmpdir(), "deploy-"));
    try {
      function stub(name: string, body: string) {
        writeFileSync(join(bin, name), "#!/bin/sh\n" + body + "\n", { mode: 0o755 });
      }
      stub(
        "python3",
        "echo 'DOMAIN=example.org MODEL=model REGION=us-east-1 SES_FROM=admin@example.org'"
      );
      stub("aws", 'echo "$@"');
      stub("git", "echo abc1234");
      stub("docker", 'if [ "$1" = login ]; then cat >/dev/null; fi');
      const result = deploy(
        { ...images, PATH: bin + ":/usr/bin:/bin", CFN_TEMPLATE_BUCKET: "acme-templates" },
        build ? ["--build"] : []
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain(
        "cloudformation deploy --region us-east-1 --stack-name flagstage-core " +
          "--s3-bucket acme-templates --s3-prefix flagstage-core/templates " +
          "--template-file " +
          join(dirname(script), "infra/cloudformation/template.yaml")
      );
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });
});
