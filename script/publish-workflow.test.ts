import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// These tests run the shell of the publish workflow's steps against stub `npm` and `gh`
// commands, so nothing here talks to npm or GitHub.

const workflow = readFileSync(
  fileURLToPath(new URL("../.github/workflows/publish-packages.yml", import.meta.url)),
  "utf8"
);

/** The `run: |` block of the workflow step with this exact name, dedented. */
function stepScript(name: string): string {
  const lines = workflow.split("\n");
  const start = lines.findIndex((line) => line.trim() === `- name: ${name}`);
  if (start < 0) throw new Error(`No step named "${name}"`);
  const next = lines.findIndex((line, i) => i > start && /^\s*- (name|uses):/.test(line));
  const runAt = lines.findIndex(
    (line, i) => i > start && (next < 0 || i < next) && /^\s*run: \|$/.test(line)
  );
  if (runAt < 0) throw new Error(`Step "${name}" has no "run: |" block`);
  const indent = lines[runAt]!.search(/\S/);
  const body: string[] = [];
  for (const line of lines.slice(runAt + 1)) {
    if (line.trim() !== "" && line.search(/\S/) <= indent) break;
    body.push(line);
  }
  const strip = Math.min(...body.filter((l) => l.trim()).map((l) => l.search(/\S/)));
  return body.map((l) => l.slice(strip)).join("\n");
}

// A fake registry on disk: $REGISTRY/<name>/ exists when the package exists, and
// $REGISTRY/<name>/<version> holds the dist.integrity of that published version.
const npmStub = `#!/usr/bin/env bash
set -euo pipefail
case "$1" in
  view)
    spec="$2"
    if [[ "\${spec:1}" == *@* ]]; then name="\${spec%@*}"; version="\${spec##*@}"; else name="$spec"; version=""; fi
    [ -d "$REGISTRY/$name" ] || { echo "npm error code E404" >&2; exit 1; }
    if [ -z "$version" ]; then echo "$name"; exit 0; fi
    [ -f "$REGISTRY/$name/$version" ] || { echo "npm error code E404" >&2; exit 1; }
    cat "$REGISTRY/$name/$version"
    ;;
  publish)
    tar -xzOf "$2" package/package.json | node -e 'console.log(JSON.parse(require("fs").readFileSync(0, "utf8")).name)' >> "$PUBLISHED"
    ;;
  whoami)
    [ "\${WHOAMI_FAILS:-}" = "1" ] && { echo "npm error code E401" >&2; exit 1; }
    echo flagstage-bot
    ;;
  *) echo "unexpected: npm $*" >&2; exit 2 ;;
esac
`;

const packageNames = ["@flagstage/core", "@flagstage/db", "flagstage"];
const version = "0.1.0";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "publish-workflow-"));
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin/npm"), npmStub);
  chmodSync(join(dir, "bin/npm"), 0o755);
  mkdirSync(join(dir, "registry"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Packs one fake tarball per package into packs/ and returns each one's integrity. */
function packTarballs(): Record<string, string> {
  const integrity: Record<string, string> = {};
  mkdirSync(join(dir, "packs"));
  for (const name of packageNames) {
    const stage = join(dir, "stage", name, "package");
    mkdirSync(stage, { recursive: true });
    writeFileSync(join(stage, "package.json"), JSON.stringify({ name, version }));
    const file = join(dir, "packs", `${name.replace("@", "").replace("/", "-")}-${version}.tgz`);
    const tar = spawnSync("tar", ["-czf", file, "-C", join(stage, ".."), "package"]);
    if (tar.status !== 0) throw new Error(String(tar.stderr));
    integrity[name] = "sha512-" + createHash("sha512").update(readFileSync(file)).digest("base64");
  }
  return integrity;
}

/** Puts a package on the fake registry, optionally with one published version. */
function onRegistry(name: string, published?: { version: string; integrity: string }) {
  mkdirSync(join(dir, "registry", name), { recursive: true });
  if (published) writeFileSync(join(dir, "registry", name, published.version), published.integrity);
}

function runPublish(env: Record<string, string> = {}) {
  writeFileSync(join(dir, "published.txt"), "");
  const result = spawnSync("bash", ["-c", stepScript("Publish")], {
    cwd: dir,
    encoding: "utf8",
    env: {
      PATH: `${join(dir, "bin")}:${process.env.PATH}`,
      HOME: dir,
      RUNNER_TEMP: dir,
      REGISTRY: join(dir, "registry"),
      PUBLISHED: join(dir, "published.txt"),
      AUTH_MODE: "oidc",
      NODE_AUTH_TOKEN: "",
      DIST_TAG: "latest",
      EXPECTED: String(packageNames.length),
      ...env
    }
  });
  const published = readFileSync(join(dir, "published.txt"), "utf8").split("\n").filter(Boolean);
  return { status: result.status, output: result.stdout + result.stderr, published };
}

describe("publish step, a version that is already on npm", () => {
  it("skips it when npm has the same tarball", () => {
    const integrity = packTarballs();
    for (const name of packageNames) onRegistry(name);
    onRegistry("@flagstage/core", { version, integrity: integrity["@flagstage/core"]! });

    const run = runPublish();

    expect(run.status, run.output).toBe(0);
    expect(run.published).toEqual(["@flagstage/db", "flagstage"]);
  });

  it("fails, publishing nothing, when npm has a different tarball", () => {
    packTarballs();
    for (const name of packageNames) onRegistry(name);
    onRegistry("flagstage", { version, integrity: "sha512-somebodyelse" });

    const run = runPublish();

    expect(run.status).not.toBe(0);
    expect(run.output).toContain("flagstage@0.1.0 is already on npm with a different tarball");
    expect(run.published).toEqual([]);
  });
});

describe("publish step, order and authentication", () => {
  it("publishes the umbrella last once it is on npm", () => {
    packTarballs();
    for (const name of packageNames) onRegistry(name);

    const run = runPublish();

    expect(run.status, run.output).toBe(0);
    expect(run.published).toEqual(["@flagstage/core", "@flagstage/db", "flagstage"]);
  });

  it("publishes the umbrella first on its first release, so a refused name publishes nothing else", () => {
    packTarballs();

    const run = runPublish({ AUTH_MODE: "token", NODE_AUTH_TOKEN: "test-token" });

    expect(run.status, run.output).toBe(0);
    expect(run.published).toEqual(["flagstage", "@flagstage/core", "@flagstage/db"]);
  });

  it("refuses OIDC for a package that is not on npm yet, publishing nothing", () => {
    packTarballs();
    onRegistry("@flagstage/core");
    onRegistry("flagstage");

    const run = runPublish();

    expect(run.status).not.toBe(0);
    expect(run.output).toContain("@flagstage/db is not on npm yet");
    expect(run.published).toEqual([]);
  });

  it("stops before publishing when the token does not authenticate", () => {
    packTarballs();

    const run = runPublish({
      AUTH_MODE: "token",
      NODE_AUTH_TOKEN: "expired-token",
      WHOAMI_FAILS: "1"
    });

    expect(run.status).not.toBe(0);
    expect(run.output).toContain("NPM_TOKEN does not authenticate");
    expect(run.published).toEqual([]);
  });
});

describe("build job, refuse an unsafe run", () => {
  const gitEnv = {
    GIT_AUTHOR_NAME: "test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "test",
    GIT_COMMITTER_EMAIL: "test@example.com"
  };

  function git(...args: string[]) {
    const result = spawnSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, ...gitEnv }
    });
    if (result.status !== 0) throw new Error(result.stderr);
    return result.stdout.trim();
  }

  // A checkout like actions/checkout with fetch-depth 0: main is at origin/main, and HEAD is
  // either that commit or one on a branch that never merged.
  function checkout(onMain: boolean) {
    mkdirSync(join(dir, "script/lib"), { recursive: true });
    writeFileSync(
      join(dir, "script/lib/workspace.mjs"),
      readFileSync(fileURLToPath(new URL("./lib/workspace.mjs", import.meta.url)))
    );
    mkdirSync(join(dir, "packages/core"), { recursive: true });
    writeFileSync(
      join(dir, "packages/core/package.json"),
      JSON.stringify({ name: "@flagstage/core", version })
    );
    git("init", "-q", "-b", "main");
    git("add", "script", "packages");
    git("commit", "-qm", "Version packages");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    if (!onMain) {
      git("checkout", "-q", "-b", "side");
      git("commit", "-q", "--allow-empty", "-m", "Not reviewed");
    }
  }

  function runGuard(env: Record<string, string>) {
    writeFileSync(join(dir, "output.txt"), "");
    const result = spawnSync("bash", ["-c", stepScript("Refuse an unsafe run")], {
      cwd: dir,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        GITHUB_OUTPUT: join(dir, "output.txt"),
        AUTH_MODE: "oidc",
        DIST_TAG_INPUT: "",
        ...env
      }
    });
    return { status: result.status, output: result.stdout + result.stderr };
  }

  it("accepts a release tag on a commit that is on main", () => {
    checkout(true);
    const run = runGuard({ DRY_RUN: "false", REF_TYPE: "tag", REF_NAME: "v0.1.0" });
    expect(run.status, run.output).toBe(0);
  });

  it("refuses a release tag on a commit that is not on main", () => {
    checkout(false);
    const run = runGuard({ DRY_RUN: "false", REF_TYPE: "tag", REF_NAME: "v0.1.0" });
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("is not on main");
  });

  it("still allows a dry run from any branch", () => {
    checkout(false);
    const run = runGuard({ DRY_RUN: "true", REF_TYPE: "branch", REF_NAME: "side" });
    expect(run.status, run.output).toBe(0);
  });
});

describe("publish job, release environment check", () => {
  // `gh api` prints $ENVIRONMENT_JSON, or fails like a 404 when it is unset.
  const ghStub = `#!/usr/bin/env bash
[ "$1 $2" = "api repos/rera/flagstage-core/environments/release" ] || { echo "unexpected: gh $*" >&2; exit 2; }
[ -n "\${ENVIRONMENT_JSON:-}" ] || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }
printf '%s' "$ENVIRONMENT_JSON"
`;

  function runCheck(environment?: object) {
    writeFileSync(join(dir, "bin/gh"), ghStub);
    chmodSync(join(dir, "bin/gh"), 0o755);
    const result = spawnSync(
      "bash",
      ["-c", stepScript("Require a reviewer on the release environment")],
      {
        cwd: dir,
        encoding: "utf8",
        env: {
          PATH: `${join(dir, "bin")}:${process.env.PATH}`,
          GITHUB_REPOSITORY: "rera/flagstage-core",
          ...(environment ? { ENVIRONMENT_JSON: JSON.stringify(environment) } : {})
        }
      }
    );
    return { status: result.status, output: result.stdout + result.stderr };
  }

  const reviewer = { type: "User", reviewer: { login: "maintainer" } };

  it("passes when the environment has a required reviewer", () => {
    const run = runCheck({
      name: "release",
      protection_rules: [
        { type: "wait_timer", wait_timer: 0 },
        { type: "required_reviewers", prevent_self_review: true, reviewers: [reviewer] }
      ]
    });
    expect(run.status, run.output).toBe(0);
  });

  it("fails when GitHub created the environment without protection", () => {
    const run = runCheck({ name: "release", protection_rules: [] });
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("has no required reviewer");
  });

  it("fails when the reviewer rule lists nobody", () => {
    const run = runCheck({
      name: "release",
      protection_rules: [{ type: "required_reviewers", reviewers: [] }]
    });
    expect(run.status).not.toBe(0);
  });

  it("fails when the environment cannot be read", () => {
    const run = runCheck();
    expect(run.status).not.toBe(0);
  });
});
