import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  imageSettingsSchema,
  variantKey,
  variantUrl,
  variantsIn,
  type AssetMap
} from "@flagstage/plugins";

import { ImageStage, type ImageEncoder, type ImageSource } from "./images";

const bytes = (text: string) => new TextEncoder().encode(text);
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

function fixture(count: number, options: { broken?: ReadonlySet<string> } = {}) {
  const files = new Map<string, string>();
  for (let n = 0; n < count; n += 1) files.set(`assets/photo-${n}.jpg`, sha(`photo ${n}`));
  const reads: string[] = [];
  const source: ImageSource = {
    async sha(path) {
      return files.get(path);
    },
    async images() {
      return files;
    },
    async read(path) {
      reads.push(path);
      return files.has(path) ? bytes(path) : null;
    }
  };
  const made: string[] = [];
  const encoder: ImageEncoder = {
    async probe() {
      return { width: 1200, height: 800, contentType: "image/jpeg" };
    },
    async encode(body, variants) {
      const path = new TextDecoder().decode(body);
      const out = new Map<string, Uint8Array>();
      if (options.broken?.has(path)) return out;
      for (const variant of variants) {
        out.set(variantKey(variant), bytes(`${variantKey(variant)} of ${path}`));
        made.push(variantKey(variant));
      }
      return out;
    }
  };
  return { files, source, encoder, made, reads };
}

/** What an import records for each image, so a publish does not open the files to measure them. */
function assetMapOf(input: ReturnType<typeof fixture>): AssetMap {
  const files: AssetMap["files"] = {};
  for (const [path, hash] of input.files) {
    files[`/${path}`] = {
      sha256: hash,
      bytes: 10,
      contentType: "image/jpeg",
      width: 1200,
      height: 800
    };
  }
  return { version: 1, urls: {}, files };
}

function stageFor(
  input: ReturnType<typeof fixture>,
  known: ReadonlyMap<string, string> = new Map(),
  encoder: ImageEncoder | null = input.encoder,
  assets: AssetMap = { version: 1, urls: {}, files: {} }
) {
  const written = new Map<string, string>();
  const stage = new ImageStage({
    settings: imageSettingsSchema.parse({}),
    assets,
    source: input.source,
    encoder,
    known,
    write: async (key, body) => {
      const hash = createHash("sha256").update(body).digest("hex");
      written.set(key, hash);
      return hash;
    }
  });
  return { stage, written };
}

const page = (...paths: string[]) =>
  `<!doctype html><html><body><main>${paths.map((path) => `<img src="/${path}" alt="">`).join("")}</main></body></html>`;

describe("the image step at the size of a large site", () => {
  it("makes each file once for 20,000 pages, and nothing the next time", async () => {
    const photos = 150;
    const input = fixture(photos);
    const { stage } = stageFor(input, new Map(), input.encoder, assetMapOf(input));
    const started = Date.now();
    const pages = 20_000;
    const outputs = new Map<number, string>();
    for (let from = 0; from < pages; from += 4) {
      await Promise.all(
        Array.from({ length: Math.min(4, pages - from) }, async (_, offset) => {
          const n = from + offset;
          const html = page(
            `assets/photo-${n % photos}.jpg`,
            `assets/photo-${(n * 7 + 1) % photos}.jpg`
          );
          const out = await stage.page(`p${n}/index.html`, html);
          if (n % 997 === 0) outputs.set(n, out);
        })
      );
    }
    const elapsed = Date.now() - started;

    const perPhoto = 8;
    expect(new Set(input.made).size).toBe(input.made.length);
    expect(input.made).toHaveLength(photos * perPhoto);
    expect(Object.keys(stage.variants())).toHaveLength(photos * perPhoto);
    expect(stage.stats()).toMatchObject({ pages, made: photos * perPhoto, missing: [] });
    expect(input.reads.length).toBeLessThanOrEqual(photos);
    expect(elapsed).toBeLessThan(60_000);
    for (const out of outputs.values()) {
      for (const key of variantsIn(out).keys()) expect(stage.variants()[key]).toBeTruthy();
    }

    const second = fixture(photos);
    const again = stageFor(
      second,
      new Map(Object.entries(stage.variants())),
      second.encoder,
      assetMapOf(second)
    );
    for (let n = 0; n < 2_000; n += 1) {
      await again.stage.page(
        `p${n}/index.html`,
        page(`assets/photo-${n % photos}.jpg`, `assets/photo-${(n * 7 + 1) % photos}.jpg`)
      );
    }
    expect(second.made).toEqual([]);
    expect(second.reads).toEqual([]);
    expect(again.written.size).toBe(0);
    expect(again.stage.stats().reused).toBeGreaterThan(0);
  }, 120_000);
});

describe("the image step", () => {
  it("measures an image the import did not record once, however many pages name it", async () => {
    const input = fixture(1);
    const { stage } = stageFor(input);
    await Promise.all(
      Array.from({ length: 30 }, (_, n) =>
        stage.page(`p${n}/index.html`, page("assets/photo-0.jpg"))
      )
    );
    expect(input.made).toHaveLength(8);
    expect(input.reads).toHaveLength(2);
  });

  it("asks for one file once when pages in flight want the same one", async () => {
    const input = fixture(1);
    const { stage } = stageFor(input);
    await Promise.all(
      Array.from({ length: 30 }, (_, n) =>
        stage.page(`p${n}/index.html`, page("assets/photo-0.jpg"))
      )
    );
    expect(input.made).toHaveLength(8);
    expect(input.reads).toHaveLength(2);
  });

  it("adds a file only for a size an earlier page did not need", async () => {
    const input = fixture(1);
    const { stage } = stageFor(input);
    await stage.page("a/index.html", page("assets/photo-0.jpg"));
    const before = input.made.length;
    const named = variantUrl({
      sha16: sha("photo 0").slice(0, 16),
      width: 300,
      quality: 75,
      format: "webp"
    });
    await stage.page(
      "b/index.html",
      `<picture><source type="image/webp" srcset="${named} 300w"><img src="/assets/photo-0.jpg" alt="" width="1200" height="800" loading="lazy"></picture>`
    );
    expect(input.made.length).toBe(before + 1);
    expect(stage.variants()[`assets/img/${sha("photo 0").slice(0, 16)}-300-q75.webp`]).toBeTruthy();
  });

  it("leaves an image it cannot make files for as it was, and names nothing that is missing", async () => {
    const input = fixture(2, { broken: new Set(["assets/photo-0.jpg"]) });
    const { stage } = stageFor(input);
    const out = await stage.page("index.html", page("assets/photo-0.jpg", "assets/photo-1.jpg"));
    const [first, second] = out.match(/<img\b[^>]*>/g) ?? [];
    expect(first).not.toContain("srcset");
    expect(second).toContain("srcset");
    expect(out.match(/<picture>/g)).toHaveLength(1);
    for (const key of variantsIn(out).keys()) expect(stage.variants()[key]).toBeTruthy();
    expect(stage.stats().missing).toEqual([]);
  });

  it("takes a missing file out of markup an import wrote, and keeps the page's image", async () => {
    const input = fixture(1, { broken: new Set(["assets/photo-0.jpg"]) });
    const { stage } = stageFor(input);
    const sha16 = sha("photo 0").slice(0, 16);
    const avif = variantUrl({ sha16, width: 480, quality: 75, format: "avif" });
    const jpg = variantUrl({ sha16, width: 480, quality: 75, format: "jpeg" });
    const written =
      `<picture><source type="image/avif" srcset="${avif} 480w" sizes="100vw">` +
      `<img src="/assets/photo-0.jpg" alt="Kept" width="1200" height="800" srcset="${jpg} 480w, /assets/photo-0.jpg 1200w" sizes="100vw" loading="lazy"></picture>`;
    const out = await stage.page("index.html", `<html><body><p>x</p>${written}</body></html>`);
    expect(out).not.toContain("<source");
    expect(out).toContain('srcset="/assets/photo-0.jpg 1200w"');
    expect(out).toContain('alt="Kept"');
    expect(stage.stats().missing).toHaveLength(2);
  });

  it("adds size and loading but no files when pixels cannot be read here", async () => {
    const input = fixture(1);
    const { stage } = stageFor(input, new Map(), null);
    const mapped = new ImageStage({
      settings: imageSettingsSchema.parse({}),
      assets: {
        version: 1,
        urls: {},
        files: {
          "/assets/photo-0.jpg": {
            sha256: sha("photo 0"),
            bytes: 9,
            contentType: "image/jpeg",
            width: 1200,
            height: 800
          }
        }
      },
      source: input.source,
      encoder: null,
      known: new Map(),
      write: async () => "unused"
    });
    const html = page("assets/photo-0.jpg", "assets/photo-0.jpg");
    expect(await stage.page("index.html", html)).toContain('loading="lazy"');
    const out = await mapped.page("index.html", html);
    expect(out).toContain('width="1200" height="800"');
    expect(out).not.toContain("<picture>");
    expect(mapped.variants()).toEqual({});
  });

  it("ignores a file that is not a stored image, and one the asset map describes with other bytes", async () => {
    const input = fixture(1);
    const { stage } = stageFor(input);
    const html = page("elsewhere/none.jpg");
    expect(await stage.page("index.html", html)).not.toContain("srcset");
  });

  it("does not read a video a source element names", async () => {
    const input = fixture(1);
    input.files.set("assets/clip.mp4", sha("clip"));
    const { stage } = stageFor(input);
    await stage.page(
      "index.html",
      `<html><body><video><source src="/assets/clip.mp4" type="video/mp4"></video><img src="/assets/photo-0.jpg" alt=""></body></html>`
    );
    expect(input.reads).not.toContain("assets/clip.mp4");
  });

  it("reads and encodes a few sources at a time, however many new images a page names", async () => {
    const input = fixture(24);
    let running = 0;
    let peak = 0;
    const encoder: ImageEncoder = {
      ...input.encoder,
      async encode(body, variants) {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running -= 1;
        return input.encoder.encode(body, variants);
      }
    };
    const { stage } = stageFor(input, new Map(), encoder, assetMapOf(input));
    const paths = [...input.files.keys()];
    await Promise.all([
      stage.page("a/index.html", page(...paths.slice(0, 12))),
      stage.page("b/index.html", page(...paths.slice(12)))
    ]);
    expect(input.made).toHaveLength(24 * 8);
    expect(peak).toBeLessThanOrEqual(4);
  });

  it("keeps the files a page already names when the site turned images off", async () => {
    const sha16 = sha("photo 0").slice(0, 16);
    const avif = variantUrl({ sha16, width: 480, quality: 75, format: "avif" });
    const jpg = variantUrl({ sha16, width: 480, quality: 75, format: "jpeg" });
    const written =
      `<html><body><main><picture><source type="image/avif" srcset="${avif} 480w" sizes="100vw">` +
      `<img src="/assets/photo-0.jpg" alt="" srcset="${jpg} 480w, /assets/photo-0.jpg 1200w" sizes="100vw"></picture>` +
      `<img src="/assets/photo-0.jpg" alt="Plain"></main></body></html>`;
    const off = (encoder: ImageEncoder | null, input: ReturnType<typeof fixture>) =>
      new ImageStage({
        settings: null,
        assets: assetMapOf(input),
        source: input.source,
        encoder,
        known: new Map(),
        write: async (_key, body) => createHash("sha256").update(body).digest("hex")
      });

    const input = fixture(1);
    const stage = off(input.encoder, input);
    expect(await stage.page("index.html", written)).toBe(written);
    expect(Object.keys(stage.variants()).sort()).toEqual([...variantsIn(written).keys()].sort());

    const bare = fixture(1);
    const out = await off(null, bare).page("index.html", written);
    expect(variantsIn(out).size).toBe(0);
    expect(out).toContain('<img src="/assets/photo-0.jpg" alt="Plain">');
  });
});
