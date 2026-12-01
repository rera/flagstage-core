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

describe("withAlertsScript, where the head really ends", () => {
  const place = (html: string): string => withAlertsScript(Buffer.from(html)).toString();

  it("goes past a </head> in a comment, a script, or an attribute", () => {
    expect(place("<head><!-- </head> --></head><body></body>")).toBe(
      `<head><!-- </head> -->${TAG}</head><body></body>`
    );
    const script = "<script>var h = '</head>';</script>";
    expect(place(`<head>${script}</head><body></body>`)).toBe(
      `<head>${script}${TAG}</head><body></body>`
    );
    expect(place('<head><meta content="</head>"></head>')).toBe(
      `<head><meta content="</head>">${TAG}</head>`
    );
  });

  it("finds an upper-case head, and keeps the bytes of a page that is not UTF-8", () => {
    expect(place("<HEAD></HEAD><BODY></BODY>")).toBe(`<HEAD>${TAG}</HEAD><BODY></BODY>`);
    const page = Buffer.concat([
      Buffer.from("<head><!-- </head> "),
      Buffer.from([0xe9, 0xff]),
      Buffer.from(" --></head><body></body>")
    ]);
    const out = withAlertsScript(page);
    const at = out.indexOf(TAG);
    expect(at).toBe(page.indexOf("</head><body>"));
    expect(Buffer.concat([out.subarray(0, at), out.subarray(at + TAG.length)])).toEqual(page);
  });

  it("finds the head of a page that starts with a UTF-8 byte order mark", () => {
    const bom = Buffer.from([0xef, 0xbb, 0xbf]);
    const page = Buffer.concat([
      bom,
      Buffer.from("<!doctype html><html><head></head><body></body></html>")
    ]);
    const out = withAlertsScript(page);
    expect(out.subarray(0, 3)).toEqual(bom);
    expect(out.toString("utf8", 3)).toBe(
      `<!doctype html><html><head>${TAG}</head><body></body></html>`
    );
    const bare = Buffer.concat([bom, Buffer.from("<p>x</p>")]);
    expect(withAlertsScript(bare).subarray(0, 3)).toEqual(bom);
    expect(withAlertsScript(bare).toString("utf8", 3)).toBe(`<p>x</p>\n${TAG}`);
  });

  it("falls back to the body's real end, then the end of the page, with no head", () => {
    expect(place("<body><!-- </body> -->x</body>")).toBe(`<body><!-- </body> -->x${TAG}</body>`);
    expect(place("<p><!-- </head></body> --></p>")).toBe(`<p><!-- </head></body> --></p>\n${TAG}`);
  });
});
