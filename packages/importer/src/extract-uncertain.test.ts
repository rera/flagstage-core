import { createHash } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import { extractSharedBlocks, type CapturedFile, type ImportResult } from "./index";

const encoder = new TextEncoder();

function prng(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india"];

function result(pages: CapturedFile[]): ImportResult {
  return {
    pages,
    assets: [],
    redirects: [],
    forms: [],
    report: { forms: [], plugins: [], missingAssets: [], cssBackgrounds: [], uncertain: [] },
    stats: { pages: pages.length, assets: 0 }
  };
}

/**
 * Pages that exercise every path of the shared-block report: headers and
 * footers that are shared, drifted, or near-duplicates, slots with no block on
 * most pages, head tags that are shared and not, and a page that is not UTF-8.
 */
function randomCorpus(seed: number): ImportResult {
  const next = prng(seed);
  const pick = <T>(items: T[]): T => items[Math.floor(next() * items.length)] as T;
  const words = (count: number) => Array.from({ length: count }, () => pick(WORDS)).join(" ");
  const count = 2 + Math.floor(next() * 28);
  const pages: CapturedFile[] = [];
  for (let index = 0; index < count; index += 1) {
    if (next() < 0.03) {
      pages.push({
        path: `bad-${index}.html`,
        body: new Uint8Array([0x3c, 0x68, 0xed, 0xa0, 0x80, 0x3e]),
        contentType: "text/html"
      });
      continue;
    }
    const here = pick(["/", "/a/", "/b/", "/c/"]);
    const nav = ["/", "/a/", "/b/", "/c/"]
      .map(
        (href) =>
          `<li><a href="${href}"${href === here ? ' class="active"' : ""}>Link ${href}</a></li>`
      )
      .join("");
    const head = [
      next() < 0.9 ? '<meta charset="utf-8">' : "",
      next() < 0.7 ? '<link rel="stylesheet" href="/css/site.css">' : "",
      `<meta property="og:type" content="${pick(["website", "website", "article"])}">`,
      `<title>Page ${index}</title>`,
      `<meta name="description" content="${words(4)}">`
    ].join("\n");
    const header =
      next() < 0.7
        ? `<header class="site-header"><a href="/">Acme</a><nav><ul>${nav}</ul></nav></header>`
        : `<header class="site-header v${index % 3}"><a href="/">Acme</a><nav><ul>${nav}</ul></nav></header>`;
    const footer =
      next() < 0.6
        ? `<footer><p>Acme Trails Association. All rights reserved.</p><ul><li><a href="/x/">X</a></li><li><a href="/y/">Y</a></li><li><a href="/z/">Z</a></li></ul></footer>`
        : next() < 0.5
          ? `<footer><p>Acme Trails Association. All rights reserved!</p><ul><li><a href="/x/">X</a></li><li><a href="/y/">Y</a></li><li><a href="/z/">Z</a></li></ul></footer>`
          : "";
    const sidebar =
      next() < 0.5
        ? `<aside class="sidebar"><h3>Latest</h3><ul><li><a href="/n1/">One</a></li><li><a href="/n2/">Two</a></li><li><a href="/n3/">Three</a></li></ul></aside>`
        : "";
    const bands = Array.from(
      { length: 1 + Math.floor(next() * 3) },
      (_, band) =>
        `<section class="band-${band}"><div class="inner"><p>${words(12 + Math.floor(next() * 10))}</p><a href="/s/${band}">S</a><a href="/t/${band}">T</a><a href="/u/${band}">U</a></div></section>`
    ).join("");
    let html = `<!doctype html><html><head>${head}</head><body>${header}<main>${bands}</main>${sidebar}${footer}</body></html>`;
    if (next() < 0.04) html = html.slice(0, Math.floor(html.length * next()));
    pages.push({
      path: `p${index}/index.html`,
      body: encoder.encode(html),
      contentType: "text/html; charset=utf-8"
    });
  }
  return result(pages);
}

afterEach(() => vi.restoreAllMocks());

describe("the shared-block report on random sites", () => {
  it("is the same as it was before pages were read once per pass", () => {
    const hash = createHash("sha256");
    let reported = 0;
    for (let seed = 1; seed <= 400; seed += 1) {
      const out = extractSharedBlocks(randomCorpus(seed));
      reported += out.report.uncertain.length;
      hash.update(JSON.stringify(out.report));
      for (const file of out.pages) hash.update(file.path).update(file.body);
    }
    expect(reported).toBeGreaterThan(500);
    expect(hash.digest("hex")).toBe(
      "2cdac049d4da8f75f32af834182d781b64004f492453619a2a117677a51e54ef"
    );
  });
});

describe("decoding pages for the shared-block report", () => {
  it("decodes a page a bounded number of times however many slots it has", () => {
    const pageCount = 40;
    const slots = 12;
    const pages = Array.from({ length: pageCount }, (_, page) => {
      const sections = Array.from({ length: slots }, (_, slot) => {
        const text = Array.from(
          { length: 30 },
          (_, word) => `w${(word * 7 + page + slot) % 53}`
        ).join(" ");
        return `<section class="s${slot}"><p>${text}</p><a href="/a${slot}">a</a><a href="/b${slot}">b</a><a href="/c${slot}">c</a></section>`;
      }).join("");
      return {
        path: `p${page}/index.html`,
        body: encoder.encode(
          `<!doctype html><html><head><title>P${page}</title></head><body><main>${sections}</main></body></html>`
        ),
        contentType: "text/html"
      };
    });
    const decode = vi.spyOn(TextDecoder.prototype, "decode");
    const out = extractSharedBlocks(result(pages));
    expect(out.report.uncertain.length).toBeGreaterThan(0);
    expect(decode.mock.calls.length).toBeLessThanOrEqual(3 * pageCount);
  });
});
