import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";

import { ASSET_MAP_PATH, PLUGINS_PATH, variantsIn } from "@flagstage/plugins";
import {
  CountingBlobStore,
  MemoryBlobStore,
  cacheControlForKey,
  commitSourceDelta,
  commitSourceTree,
  contentTypeForKey,
  hashBytes,
  outputObjectKey,
  readOutputManifest,
  snapshotPrefix,
  type SourceManifest
} from "@flagstage/storage";

import { materializeOutput } from "./materialize";

const SITE = "site-images";
const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function photo(width: number, height: number, shade: number): Promise<Uint8Array> {
  const pixels = Buffer.alloc(width * height * 3);
  for (let at = 0; at < pixels.length; at += 3) {
    pixels[at] = (shade + at) % 251;
    pixels[at + 1] = (shade * 3 + (at >> 3)) % 241;
    pixels[at + 2] = (shade * 7) % 233;
  }
  return sharp(pixels, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 90 })
    .toBuffer();
}

const page = (body: string, title = "Page") =>
  `<!doctype html><html><head><title>${title}</title></head><body><main>${body}</main></body></html>`;

type Files = Record<string, string | Uint8Array>;

function tree(files: Files): Map<string, Uint8Array> {
  return new Map(
    Object.entries(files).map(([path, body]) => [
      path,
      typeof body === "string" ? encoder.encode(body) : body
    ])
  );
}

let hero: Uint8Array;
let heroCopy: Uint8Array;
let banner: Uint8Array;

beforeAll(async () => {
  hero = await photo(1200, 800, 3);
  heroCopy = new Uint8Array(hero);
  banner = await photo(700, 300, 9);
});

async function publish(
  store: CountingBlobStore,
  id: string,
  files: Files,
  parent?: { manifest: SourceManifest; prefix: string }
) {
  const prefix = snapshotPrefix(SITE, id);
  const committed = parent
    ? await commitSourceTree(store, {
        siteId: SITE,
        storagePrefix: prefix,
        parent: parent.manifest,
        files: tree(files)
      })
    : await commitSourceTree(store, {
        siteId: SITE,
        storagePrefix: prefix,
        parent: null,
        files: tree(files)
      });
  const built = await materializeOutput({
    store,
    siteId: SITE,
    storagePrefix: prefix,
    previousStoragePrefix: parent?.prefix ?? null
  });
  const manifest = await readOutputManifest(store, prefix);
  if (!manifest) throw new Error("No output manifest.");
  const read = async (key: string) => {
    const object = await store.get(outputObjectKey(prefix, manifest, key));
    return object ? object.body : null;
  };
  const text = async (key: string) => decoder.decode((await read(key)) ?? new Uint8Array());
  return { built, manifest, prefix, source: committed.manifest, read, text };
}

const variantsOf = (files: Record<string, string>) =>
  Object.keys(files).filter((key) => key.startsWith("assets/img/"));

const ALERTS_TAG = '<script src="/_flagstage/alerts.js" defer></script>\n';

describe("publish makes responsive, modern images for every site", () => {
  it("rewrites a plain image in a site with no image settings, and stores real sized files", async () => {
    const store = new CountingBlobStore(new MemoryBlobStore());
    const out = await publish(store, "a", {
      "index.html": page('<img src="/assets/hero.jpg" alt="Hero">'),
      "assets/hero.jpg": hero
    });
    expect(out.built.incremental).toBe(false);
    const html = await out.text("index.html");
    expect(html).toContain('<picture><source type="image/avif" srcset="');
    expect(html).toContain('<source type="image/webp" srcset="');
    expect(html).toContain('width="1200" height="800"');
    expect(html).toContain('sizes="(min-width: 960px) 960px, 100vw"');
    expect(html).toMatch(
      /<img src="\/assets\/hero.jpg" alt="Hero" width="1200" height="800" srcset="/
    );

    const keys = variantsOf(out.manifest.files);
    expect(keys).toHaveLength(8);
    for (const key of variantsOf(out.manifest.files)) {
      expect([...variantsIn(html).keys()]).toContain(key);
      expect(cacheControlForKey(key)).toBe("public, max-age=31536000, immutable");
    }
    const avif = keys.find((key) => key.endsWith("-480-q75.avif"));
    const webp = keys.find((key) => key.endsWith("-960-q75.webp"));
    const jpeg = keys.find((key) => key.endsWith("-480-q75.jpg"));
    expect(avif && contentTypeForKey(avif)).toBe("image/avif");
    const meta = async (key: string | undefined) =>
      sharp(Buffer.from((await out.read(key ?? "")) ?? new Uint8Array())).metadata();
    expect(await meta(avif)).toMatchObject({ width: 480, height: 320, format: "heif" });
    expect(await meta(webp)).toMatchObject({ width: 960, height: 640, format: "webp" });
    expect(await meta(jpeg)).toMatchObject({ width: 480, height: 320, format: "jpeg" });
    expect(Object.keys(out.manifest.files)).toEqual(Object.keys(out.manifest.files).sort());
    expect(out.built.diff.changed).toEqual(Object.keys(out.manifest.files).sort());
  });

  it("stores the same bytes once, however many pages and paths use them", async () => {
    const store = new CountingBlobStore(new MemoryBlobStore());
    const pages: Files = {};
    for (let n = 0; n < 12; n += 1) {
      pages[`p${n}/index.html`] = page(
        `<img src="/assets/${n % 2 === 0 ? "hero" : "copy"}.jpg" alt="">`,
        `P${n}`
      );
    }
    const out = await publish(store, "dedupe", {
      ...pages,
      "assets/hero.jpg": hero,
      "assets/copy.jpg": heroCopy
    });
    expect(variantsOf(out.manifest.files)).toHaveLength(8);
    const variantPuts = store.puts.filter(
      (key) => !key.includes("/.flagstage/") && key.startsWith("blobs/")
    );
    expect(new Set(variantPuts).size).toBe(variantPuts.length);
    expect(await out.text("p0/index.html")).toContain("-480-q75.avif 480w");
    expect(await out.text("p1/index.html")).toContain("-480-q75.avif 480w");
  });

  it("makes only what an edit needs: nothing for a text edit, and only new files for a new image", async () => {
    const store = new CountingBlobStore(new MemoryBlobStore());
    const first = await publish(store, "one", {
      "index.html": page('<img src="/assets/hero.jpg" alt="">'),
      "about/index.html": page("<p>About</p>", "About"),
      "assets/hero.jpg": hero
    });
    const variants = variantsOf(first.manifest.files);

    store.reset();
    const edited = await publish(
      store,
      "two",
      {
        "index.html": page('<img src="/assets/hero.jpg" alt="">'),
        "about/index.html": page("<p>About, edited</p>", "About"),
        "assets/hero.jpg": hero
      },
      { manifest: first.source, prefix: first.prefix }
    );
    expect(edited.built.incremental).toBe(true);
    expect(edited.built.diff.changed).toEqual(["about/index.html"]);
    expect(variantsOf(edited.manifest.files)).toEqual(variants);
    expect(edited.manifest.files["index.html"]).toBe(first.manifest.files["index.html"]);
    // The edited page's source, and the page built from it, which carries the alerts script. No image file is made again.
    expect(store.puts.filter((key) => key.startsWith("blobs/"))).toHaveLength(2);

    store.reset();
    const added = await publish(
      store,
      "three",
      {
        "index.html": page('<img src="/assets/hero.jpg" alt="">'),
        "about/index.html": page('<img src="/assets/banner.jpg" alt="">', "About"),
        "assets/hero.jpg": hero,
        "assets/banner.jpg": banner
      },
      { manifest: edited.source, prefix: edited.prefix }
    );
    expect(added.built.incremental).toBe(true);
    expect(added.built.diff.changed.filter((key) => !key.startsWith("assets/img/"))).toEqual([
      "about/index.html",
      "assets/banner.jpg"
    ]);
    const created = variantsOf(added.manifest.files).filter((key) => !variants.includes(key));
    expect(created.length).toBeGreaterThan(0);
    expect(created.length).toBeLessThan(8);
    expect(await added.text("about/index.html")).toContain('width="700" height="300"');
    expect(added.manifest.files["index.html"]).toBe(first.manifest.files["index.html"]);
  });

  it("builds the pages again when an image is replaced under the same name", async () => {
    const store = new CountingBlobStore(new MemoryBlobStore());
    const files = {
      "index.html": page('<img src="/assets/hero.jpg" alt="">'),
      "assets/hero.jpg": hero
    };
    const first = await publish(store, "one", files);
    const smaller = await photo(800, 600, 5);
    const second = await publish(
      store,
      "two",
      { ...files, "assets/hero.jpg": smaller },
      { manifest: first.source, prefix: first.prefix }
    );
    expect(second.built.incremental).toBe(false);
    const html = await second.text("index.html");
    expect(html).toContain('width="800" height="600"');
    expect(html).not.toContain("-1200-q75");
    expect(
      variantsOf(second.manifest.files).some((key) =>
        variantsOf(first.manifest.files).includes(key)
      )
    ).toBe(false);
  });

  it("builds the whole site when the image settings change, and uses the new breakpoints and quality", async () => {
    const store = new CountingBlobStore(new MemoryBlobStore());
    const files = {
      "index.html": page('<img src="/assets/hero.jpg" alt="">'),
      "assets/hero.jpg": hero
    };
    const first = await publish(store, "one", files);
    const settings = JSON.stringify({
      version: 1,
      plugins: { images: { settings: { widths: [600], quality: 60, formats: ["webp"] } } }
    });
    const second = await publish(
      store,
      "two",
      { ...files, [PLUGINS_PATH]: settings },
      { manifest: first.source, prefix: first.prefix }
    );
    expect(second.built.incremental).toBe(false);
    const html = await second.text("index.html");
    expect(html).toContain("-600-q60.webp 600w");
    expect(html).not.toContain("avif");
    expect(variantsOf(second.manifest.files).every((key) => /-(?:600|1200)-q60\./.test(key))).toBe(
      true
    );
  });

  it("leaves a site alone when it turns images off", async () => {
    const store = new CountingBlobStore(new MemoryBlobStore());
    const source = page('<img src="/assets/hero.jpg" alt="">');
    const out = await publish(store, "off", {
      "index.html": source,
      "assets/hero.jpg": hero,
      [PLUGINS_PATH]: JSON.stringify({
        version: 1,
        plugins: { images: { enabled: false }, seo: { enabled: false } }
      })
    });
    expect((await out.text("index.html")).replace(ALERTS_TAG, "")).toBe(source);
    expect(variantsOf(out.manifest.files)).toEqual([]);
  });

  it("keeps serving the files an imported page names after the site turns images off", async () => {
    const store = new CountingBlobStore(new MemoryBlobStore());
    const first = await publish(store, "on", {
      "index.html": page('<img src="/assets/hero.jpg" alt="">'),
      "assets/hero.jpg": hero
    });
    const written = await first.text("index.html");
    const named = [...variantsIn(written).keys()];
    expect(named).toHaveLength(8);
    const off = {
      "index.html": written,
      "assets/hero.jpg": hero,
      [PLUGINS_PATH]: JSON.stringify({ version: 1, plugins: { images: { enabled: false } } })
    };
    const later = await publish(store, "off-later", off, {
      manifest: first.source,
      prefix: first.prefix
    });
    expect(await later.text("index.html")).toBe(written);
    for (const key of named) expect(later.manifest.files[key]).toBeTruthy();

    const fresh = await publish(new CountingBlobStore(new MemoryBlobStore()), "off-fresh", off);
    expect(await fresh.text("index.html")).toBe(written);
    for (const key of named) expect(await fresh.read(key)).toBeTruthy();
  });

  it("makes no still copies of an animated image", async () => {
    const store = new CountingBlobStore(new MemoryBlobStore());
    const frame = (shade: number) =>
      sharp({
        create: { width: 600, height: 400, channels: 3, background: { r: shade, g: 40, b: 90 } }
      })
        .png()
        .toBuffer();
    const animated = await sharp([await frame(10), await frame(200)], { join: { animated: true } })
      .webp()
      .toBuffer();
    const out = await publish(store, "animated", {
      "index.html": page('<img src="/assets/spin.webp" alt="">'),
      "assets/spin.webp": animated
    });
    const html = await out.text("index.html");
    expect(html).toContain('width="600" height="400"');
    expect(html).not.toContain("<source");
    expect(variantsOf(out.manifest.files)).toEqual([]);
  });

  it("keeps an opted-out image exactly as written", async () => {
    const store = new CountingBlobStore(new MemoryBlobStore());
    const image = '<img src="/assets/hero.jpg" data-flagstage-image="off" alt="">';
    const out = await publish(store, "optout", {
      "index.html": page(image),
      "assets/hero.jpg": hero
    });
    expect(await out.text("index.html")).toContain(image);
    expect(variantsOf(out.manifest.files)).toEqual([]);
  });

  it("keeps existing responsive markup and makes modern files for its sources", async () => {
    const store = new CountingBlobStore(new MemoryBlobStore());
    const small = await photo(480, 320, 11);
    const medium = await photo(960, 640, 12);
    const existing =
      '<img src="/assets/m.jpg" srcset="/assets/s.jpg 480w, /assets/m.jpg 960w" sizes="50vw" alt="Twice" width="960" height="640" loading="lazy">';
    const out = await publish(store, "responsive", {
      "index.html": page(existing),
      "assets/s.jpg": small,
      "assets/m.jpg": medium
    });
    const html = await out.text("index.html");
    expect(html).toContain(existing);
    expect(html).toContain('<source type="image/avif" srcset="');
    const names = [...variantsIn(html).keys()];
    expect(names.length).toBeGreaterThan(0);
    for (const key of names) expect(out.manifest.files[key]).toBeTruthy();
  });

  it("names no file it cannot make when an image is not an image", async () => {
    const store = new CountingBlobStore(new MemoryBlobStore());
    const out = await publish(store, "broken", {
      "index.html": page(
        '<img src="/assets/broken.jpg" alt=""><img src="/assets/hero.jpg" alt="">'
      ),
      "assets/broken.jpg": encoder.encode("not an image at all"),
      "assets/hero.jpg": hero,
      [ASSET_MAP_PATH]: JSON.stringify({
        version: 1,
        urls: {},
        files: {
          "/assets/broken.jpg": {
            sha256: hashBytes(encoder.encode("not an image at all")),
            bytes: 19,
            contentType: "image/jpeg",
            width: 1200,
            height: 800
          }
        }
      })
    });
    const html = await out.text("index.html");
    for (const key of variantsIn(html).keys()) expect(out.manifest.files[key]).toBeTruthy();
    expect(html).toContain('<img src="/assets/broken.jpg" alt=""');
    expect(html).toContain("-480-q75.avif");
  });

  it("is the same output when the same snapshot is built twice", async () => {
    const store = new CountingBlobStore(new MemoryBlobStore());
    const out = await publish(store, "twice", {
      "index.html": page('<img src="/assets/hero.jpg" alt="">'),
      "assets/hero.jpg": hero
    });
    const again = await materializeOutput({ store, siteId: SITE, storagePrefix: out.prefix });
    expect(again.manifest.files).toEqual(out.manifest.files);
  });

  it("uses a delta commit's source for the next incremental publish", async () => {
    const store = new CountingBlobStore(new MemoryBlobStore());
    const first = await publish(store, "d1", {
      "index.html": page('<img src="/assets/hero.jpg" alt="">'),
      "assets/hero.jpg": hero
    });
    const prefix = snapshotPrefix(SITE, "d2");
    await commitSourceDelta(store, {
      siteId: SITE,
      storagePrefix: prefix,
      parent: first.source,
      upserts: tree({ "new/index.html": page("<p>New</p>", "New") })
    });
    const built = await materializeOutput({
      store,
      siteId: SITE,
      storagePrefix: prefix,
      previousStoragePrefix: first.prefix
    });
    expect(built.incremental).toBe(true);
    expect(built.diff.changed).toEqual(["new/index.html"]);
  });
});
