import { describe, expect, it } from "vitest";

import { MemoryBlobStore, blobKey, blobPrefix, hashBytes, manifestKey } from "@flagstage/storage";

import { servePreview } from "./edge-serve";

const encoder = new TextEncoder();

async function snapshot(files: Record<string, string>, prefix: string) {
  const store = new MemoryBlobStore();
  const pool = blobPrefix("site");
  const manifest: Record<string, string> = {};
  for (const [path, text] of Object.entries(files)) {
    const body = encoder.encode(text);
    const hash = hashBytes(body);
    await store.put(blobKey(pool, hash), body, "application/octet-stream");
    manifest[path] = hash;
  }
  await store.put(
    manifestKey(prefix),
    encoder.encode(JSON.stringify({ blobs: pool, files: manifest })),
    "application/json"
  );
  return store;
}

const edge = JSON.stringify({
  version: 1,
  rules: [
    { kind: "redirect", from: "/old/*", to: "/new/$1", keepQuery: true },
    { kind: "redirect", from: "/away", to: "https://other.example/x" },
    { kind: "gone", from: "/retired" },
    { kind: "response-header", name: "X-Robots-Tag", value: "noindex", unlessHosts: ["live.test"] }
  ]
});

async function serve(prefix: string, path: string, files: Record<string, string>) {
  const store = await snapshot(files, prefix);
  return servePreview({
    store,
    storagePrefix: prefix,
    request: new Request(`https://app.test/preview/tok${path}`),
    requestPath: path.split("?")[0] ?? "/",
    base: "/preview/tok"
  });
}

describe("servePreview", () => {
  const files = {
    "index.html": "<p>home</p>",
    "404.html": "<p>custom missing</p>",
    "410.html": "<p>custom gone</p>",
    "_flagstage/edge.json": edge
  };

  it("serves a page, with noindex because a preview is never a production host", async () => {
    const response = await serve("snap/a/", "/", files);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("<p>home</p>");
    expect(response.headers.get("x-robots-tag")).toBe("noindex");
  });

  it("sends noindex from a preview even when the site has no rule for it yet", async () => {
    const response = await serve("snap/z/", "/", { "index.html": "<p>home</p>" });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });

  it("answers a missing path with the site's 404 page and a 404 status", async () => {
    const response = await serve("snap/b/", "/nope", files);
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("<p>custom missing</p>");
    expect(response.headers.get("content-type")).toContain("text/html");
  });

  it("answers a gone path with the site's 410 page", async () => {
    const response = await serve("snap/c/", "/retired", files);
    expect(response.status).toBe(410);
    expect(await response.text()).toBe("<p>custom gone</p>");
  });

  it("falls back to plain text when the site has no error pages", async () => {
    const bare = { "_flagstage/edge.json": edge };
    const missing = await serve("snap/d/", "/nope", bare);
    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe("Not found");
    expect((await serve("snap/e/", "/retired", bare)).status).toBe(410);
  });

  it("redirects inside the preview, and to another site as it is", async () => {
    const inside = await serve("snap/f/", "/old/a/b", files);
    expect(inside.status).toBe(301);
    expect(inside.headers.get("location")).toBe("https://app.test/preview/tok/new/a/b");
    const away = await serve("snap/g/", "/away", files);
    expect(away.headers.get("location")).toBe("https://other.example/x");
  });
});
