import { describe, expect, it } from "vitest";

import { ALERTS_SCRIPT_HASH, ALERTS_SCRIPT_PATH, withAlertsScript } from "./alerts-script";
import { buildSite } from "./index";
import { buildIncremental } from "./incremental";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const TAG = '<script src="/_flagstage/alerts.js" defer></script>\n';

describe("withAlertsScript", () => {
  it("goes before the end of the head, and only once", () => {
    const page = Buffer.from("<html><head></head><body></body></html>");
    const once = withAlertsScript(page);
    expect(once.toString()).toBe(`<html><head>${TAG}</head><body></body></html>`);
    expect(withAlertsScript(once)).toBe(once);
  });

  it("keeps every byte of a page that is not UTF-8", () => {
    const latin1 = Buffer.concat([
      Buffer.from("<html><head><title>"),
      Buffer.from([0xe9, 0xe8, 0xff, 0x80]),
      Buffer.from("</title></head><body></body></html>")
    ]);
    const out = withAlertsScript(latin1);
    const at = out.indexOf(TAG);
    expect(Buffer.concat([out.subarray(0, at), out.subarray(at + TAG.length)])).toEqual(latin1);
  });

  it("uses the end of the body, then the end of the page, when there is no head", () => {
    expect(withAlertsScript(Buffer.from("<BODY>x</BODY>")).toString()).toBe(`<BODY>x${TAG}</BODY>`);
    expect(withAlertsScript(Buffer.from("<p>x</p>")).toString()).toBe(`<p>x</p>\n${TAG}`);
  });

  it("leaves a file with no markup, such as a verification file, byte for byte", () => {
    const verification = Buffer.from("site-verification: verify0123456789abcdef.html");
    expect(withAlertsScript(verification)).toBe(verification);
  });
});

describe("the alerts script in a build", () => {
  function write(root: string, rel: string, body: string | Buffer) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  function workspace() {
    const root = mkdtempSync(join(tmpdir(), "sitebuild-alerts-"));
    const src = join(root, "src");
    mkdirSync(src);
    return { src, out: join(root, "out"), cleanup: () => rmSync(root, { recursive: true }) };
  }

  it("is written once and named by the same hash in every build", () => {
    const { src, out, cleanup } = workspace();
    try {
      write(src, "index.html", "<html><head></head><body>Hi</body></html>");
      write(src, "data.json", "{}");
      const built = buildSite({ sourceDir: src, outputDir: out });
      expect(built.index.alertsScript).toBe(ALERTS_SCRIPT_HASH);
      expect(Object.keys(built.manifest.files)).toEqual([
        ALERTS_SCRIPT_PATH,
        "data.json",
        "index.html"
      ]);
      expect(readFileSync(join(out, "index.html"), "utf8")).toContain(TAG);
      expect(readFileSync(join(out, "data.json"), "utf8")).toBe("{}");
      expect(readFileSync(join(out, ALERTS_SCRIPT_PATH), "utf8")).toContain("flagstageAlerts");
    } finally {
      cleanup();
    }
  });

  it("makes an incremental build give up on an index written before the script existed", async () => {
    const { src, out, cleanup } = workspace();
    try {
      write(src, "index.html", "<html><head></head><body>Hi</body></html>");
      write(src, "about.html", "<html><head></head><body>About</body></html>");
      const built = buildSite({ sourceDir: src, outputDir: out });
      const files: Record<string, string> = {
        "index.html": "<html><head></head><body>Hi again</body></html>",
        "about.html": "<html><head></head><body>About</body></html>"
      };
      const run = (index: typeof built.index) =>
        buildIncremental({
          previous: { manifest: built.manifest, index },
          changed: ["index.html"],
          removed: [],
          paths: new Set(Object.keys(files)),
          read: async (path) => (path in files ? Buffer.from(files[path] ?? "") : null)
        });
      const { alertsScript: _gone, ...older } = built.index;
      expect(await run(older)).toBeNull();
      const same = await run(built.index);
      const page = same?.outputs.get("index.html")?.toString() ?? "";
      expect(page).toContain(`${TAG}</head><body>Hi again</body>`);
      expect(page.split(TAG)).toHaveLength(2);
      expect(same?.diff.changed).toEqual(["index.html"]);
    } finally {
      cleanup();
    }
  });
});
