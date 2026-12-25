import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

  it("needs the Lambda image as well as the import image", () => {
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

  function staged(env: Record<string, string>, build = false) {
    const bin = mkdtempSync(join(tmpdir(), "deploy-"));
    try {
      function stub(name: string, body: string) {
        writeFileSync(join(bin, name), "#!/bin/sh\n" + body + "\n", { mode: 0o755 });
      }
      mkdirSync(join(bin, "script"));
      copyFileSync(script, join(bin, "deploy"));
      writeFileSync(join(bin, "flagstage.config.json"), "{}");
      stub("script/package-web.sh", "echo packaged");
      stub("sha256sum", "echo " + "a".repeat(64));
      stub(
        "python3",
        "echo 'DOMAIN=example.org MODEL=model REGION=us-east-1 SES_FROM=admin@example.org'"
      );
      stub(
        "aws",
        `case "$2" in
        get-bucket-versioning) echo "\${VERSIONING:-Enabled}" ;;
        get-public-access-block) printf "\${BLOCK:-True}\\tTrue\\tTrue\\tTrue" ;;
        head-object) echo "$@" >&2 ;;
        put-object) echo "\${VERSION:-v1}" ;;
        deploy) echo "$@"; exit "\${FAIL:-0}" ;;
        *) echo "$@" ;;
      esac`
      );
      stub("git", "echo abc1234");
      stub("docker", 'if [ "$1" = login ]; then cat >/dev/null; fi');
      return spawnSync("bash", [join(bin, "deploy"), ...(build ? ["--build"] : [])], {
        encoding: "utf8",
        env: {
          ...images,
          PATH: bin + ":/usr/bin:/bin",
          CFN_TEMPLATE_BUCKET: "acme-templates",
          ...env
        }
      });
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  }

  it.each([false, true])(
    "pins the uploaded version and stages the template (build=%s)",
    (build) => {
      const result = staged({}, build);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain(
        "--s3-bucket acme-templates --s3-prefix flagstage-core/templates"
      );
      expect(result.stdout).toContain(
        "WebBucket=acme-templates WebKey=flagstage-core/web/" +
          "a".repeat(64) +
          ".zip WebVersion=v1"
      );
    }
  );

  it.each([
    { VERSIONING: "Suspended" },
    { BLOCK: "False" },
    { VERSION: "None" },
    { WEB_KEY: "missing-version" }
  ])("rejects unsafe deployments %j", (env) => {
    const result = staged(env);
    expect(result.status).toBe(1);
    expect(result.stdout).not.toContain("cloudformation deploy");
  });

  it("rolls back using the exact saved object and propagates stack failure", () => {
    const result = staged({
      WEB_KEY: "flagstage-core/web/" + "b".repeat(64) + ".zip",
      WEB_VERSION: "old",
      FAIL: "1"
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("--version-id old");
    expect(result.stdout).toContain("WebVersion=old");
    expect(result.stdout).not.toMatch(/packaged|describe-stacks/);
  });
});
