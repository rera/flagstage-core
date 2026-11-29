import { describe, expect, it } from "vitest";
import type { z } from "zod";

import { emptyAssetMap } from "../assets";
import { imageSettingsFrom, imageSettingsSchema } from "./settings";
import {
  dropVariants,
  localImagePaths,
  optimizeImages,
  type ImageInfo,
  type OptimizeContext
} from "./optimize";
import {
  parseVariantKey,
  plannedWidths,
  variantKey,
  variantsIn,
  variantUrl,
  type VariantRef
} from "./variants";

const HERO = "a".repeat(64);
const WIDE = "b".repeat(64);
const SMALL = "c".repeat(64);
const SHORT = (sha: string) => sha.slice(0, 16);

const FILES: Record<string, ImageInfo> = {
  "/assets/hero.jpg": { sha256: HERO, width: 1200, height: 800, contentType: "image/jpeg" },
  "/assets/wide.png": { sha256: WIDE, width: 3000, height: 1000, contentType: "image/png" },
  "/assets/icon.png": { sha256: SMALL, width: 64, height: 64, contentType: "image/png" },
  "/assets/logo.svg": { sha256: "d".repeat(64), contentType: "image/svg+xml" },
  "/assets/photo.webp": {
    sha256: "e".repeat(64),
    width: 800,
    height: 600,
    contentType: "image/webp"
  },
  "/assets/hero-480.jpg": {
    sha256: "f".repeat(64),
    width: 480,
    height: 320,
    contentType: "image/jpeg"
  },
  "/assets/hero-960.jpg": {
    sha256: "1".repeat(64),
    width: 960,
    height: 640,
    contentType: "image/jpeg"
  }
};

function context(
  patch: Omit<Partial<OptimizeContext>, "settings"> & {
    settings?: z.input<typeof imageSettingsSchema>;
  } = {}
): OptimizeContext {
  const assets = emptyAssetMap();
  assets.urls["https://old.example/hero.jpg"] = "/assets/hero.jpg";
  const { settings, ...rest } = patch;
  return {
    settings: imageSettingsSchema.parse(settings ?? {}),
    pageUrl: "/news/story.html",
    assets,
    lookup: (path) => FILES[path],
    variants: true,
    ...rest
  };
}

const page = (body: string) =>
  `<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`;

const ref = (
  sha: string,
  width: number,
  format: VariantRef["format"],
  quality = 75
): VariantRef => ({ sha16: SHORT(sha), width, quality, format });

describe("variant names", () => {
  it("say which bytes, width, quality, and format, and parse back", () => {
    const value = ref(HERO, 480, "webp");
    expect(variantKey(value)).toBe(`assets/img/${SHORT(HERO)}-480-q75.webp`);
    expect(variantUrl(value)).toBe(`/assets/img/${SHORT(HERO)}-480-q75.webp`);
    expect(parseVariantKey(variantKey(value))).toEqual(value);
    expect(parseVariantKey(variantKey(ref(HERO, 960, "jpeg")))).toEqual(ref(HERO, 960, "jpeg"));
    expect(parseVariantKey("assets/img/not-a-variant.webp")).toBeNull();
    expect(parseVariantKey(`assets/other/${SHORT(HERO)}-480-q75.webp`)).toBeNull();
    expect(parseVariantKey(`assets/img/${SHORT(HERO)}-480-q0.webp`)).toBeNull();
  });

  it("are found wherever a text names them, once each", () => {
    const one = variantUrl(ref(HERO, 480, "avif"));
    const two = variantUrl(ref(HERO, 960, "avif"));
    const found = variantsIn(`<source srcset="${one} 480w, ${two} 960w"><img src="${one}">`);
    expect([...found.keys()]).toEqual([
      variantKey(ref(HERO, 480, "avif")),
      variantKey(ref(HERO, 960, "avif"))
    ]);
    expect(variantsIn("<p>/assets/img/short.avif</p>").size).toBe(0);
  });

  it("plans every breakpoint below the image and then the image's own width", () => {
    expect(plannedWidths([480, 960, 1440], 1200)).toEqual([480, 960, 1200]);
    expect(plannedWidths([480, 960, 1440], 300)).toEqual([300]);
    expect(plannedWidths([960, 480, 480], 960)).toEqual([480, 960]);
  });
});

describe("settings", () => {
  it("are on with defaults for a site with no entry, and off when the entry says so", () => {
    expect(imageSettingsFrom(null)).toMatchObject({ quality: 75, formats: ["avif", "webp"] });
    expect(
      imageSettingsFrom(
        '{"version":1,"plugins":{"images":{"settings":{"quality":60,"widths":[400]}}}}'
      )
    ).toMatchObject({ quality: 60, widths: [400] });
    expect(imageSettingsFrom('{"version":1,"plugins":{"images":{"enabled":false}}}')).toBeNull();
    expect(() =>
      imageSettingsFrom('{"version":1,"plugins":{"images":{"settings":{"quality":500}}}}')
    ).toThrow(/Image settings are not valid/);
  });
});

describe("a plain image", () => {
  it("gets dimensions, a srcset and sizes, modern sources in a picture, and keeps what it said", () => {
    const out = optimizeImages(
      page(
        '<figure><img src="/assets/hero.jpg" alt="A \\"quoted\\" photo" class="hero"><figcaption>Photo box</figcaption></figure>'
      ),
      context()
    );
    const w = (width: number, format: VariantRef["format"]) => variantUrl(ref(HERO, width, format));
    expect(out).toContain(
      `<picture><source type="image/avif" srcset="${w(480, "avif")} 480w, ${w(960, "avif")} 960w, ${w(1200, "avif")} 1200w" sizes="(min-width: 960px) 960px, 100vw">` +
        `<source type="image/webp" srcset="${w(480, "webp")} 480w, ${w(960, "webp")} 960w, ${w(1200, "webp")} 1200w" sizes="(min-width: 960px) 960px, 100vw">` +
        `<img src="/assets/hero.jpg" alt="A \\"quoted\\" photo" class="hero" width="1200" height="800" ` +
        `srcset="${w(480, "jpeg")} 480w, ${w(960, "jpeg")} 960w, /assets/hero.jpg 1200w" sizes="(min-width: 960px) 960px, 100vw"></picture>`
    );
    expect(out).toContain("<figcaption>Photo box</figcaption>");
  });

  it("finds a stored file by an old address and by a relative path", () => {
    const out = optimizeImages(
      page('<img src="https://old.example/hero.jpg" alt=""><img src="../assets/hero.jpg" alt="">'),
      context({ settings: { eager: 5 } })
    );
    expect(out.match(/width="1200" height="800"/g)).toHaveLength(2);
    expect(out.match(/<picture>/g)).toHaveLength(2);
  });

  it("offers only the sizes an image is wide enough for, and never enlarges it", () => {
    const small = optimizeImages(page('<img src="/assets/photo.webp" alt="">'), context());
    expect(small).not.toContain("960w");
    expect(small).toContain("800w");
    const wide = optimizeImages(page('<img src="/assets/wide.png" alt="">'), context());
    expect(wide).toContain("3000w");
    expect(wide).toContain(
      `${variantUrl(ref(WIDE, 2560, "avif"))} 3000w`.replace(" 3000w", " 2560w")
    );
    expect(wide).toContain(variantUrl(ref(WIDE, 1440, "png")));
  });

  it("makes no copy of the format the image already has, and none of SVG or tiny images", () => {
    const webp = optimizeImages(page('<img src="/assets/photo.webp" alt="">'), context());
    expect(webp).toContain('type="image/avif"');
    expect(webp).not.toContain('type="image/webp"');
    const svg = optimizeImages(page('<img src="/assets/logo.svg" alt="">'), context());
    expect(svg).not.toContain("<picture>");
    expect(svg).not.toContain("srcset");
    const icon = optimizeImages(page('<img src="/assets/icon.png" alt="">'), context());
    expect(icon).toContain('width="64" height="64"');
    expect(icon).not.toContain("<picture>");
  });

  it("uses the width the page declares for sizes, and the page's own sizes when it has them", () => {
    const declared = optimizeImages(
      page('<img src="/assets/hero.jpg" width="300" alt="">'),
      context()
    );
    expect(declared).toContain('height="200"');
    expect(declared).toContain('sizes="(max-width: 300px) 100vw, 300px"');
    const own = optimizeImages(page('<img src="/assets/hero.jpg" sizes="50vw" alt="">'), context());
    expect(own).toContain('sizes="50vw"');
    expect(own).not.toContain("(min-width: 960px)");
  });

  it("honors the formats and breakpoints a site chose", () => {
    const out = optimizeImages(
      page('<img src="/assets/hero.jpg" alt="">'),
      context({ settings: { formats: ["webp"], widths: [600], quality: 60 } })
    );
    expect(out).toContain('type="image/webp"');
    expect(out).not.toContain('type="image/avif"');
    expect(out).toContain(`${variantUrl(ref(HERO, 600, "webp", 60))} 600w`);
    expect(out).not.toContain("480w");
  });

  it("does nothing to the sources when copies cannot be made, and still adds sizes and loading", () => {
    const out = optimizeImages(
      page('<img src="/assets/hero.jpg" alt="" ><img src="/assets/hero.jpg" alt="">'),
      context({ variants: false })
    );
    expect(out).not.toContain("<picture>");
    expect(out).not.toContain("srcset");
    expect(out).toContain('width="1200" height="800"');
    expect(out).toContain('loading="lazy"');
  });

  it("leaves an image with no known size alone apart from loading", () => {
    const html = page(
      '<img src="/uploads/unknown.jpg" alt=""><img src="/uploads/unknown.jpg" alt="">'
    );
    const out = optimizeImages(html, context());
    expect(out).not.toContain("srcset");
    expect(out).not.toContain("width=");
    expect(out.match(/loading="lazy"/g)).toHaveLength(1);
  });

  it("completes a lone width or height from the shape of the image", () => {
    const out = optimizeImages(
      page(
        '<img src="/assets/hero.jpg" width="600" alt=""><img src="/assets/hero.jpg" height="400" alt="">'
      ),
      context()
    );
    const [wide, tall] = out.match(/<img\b[^>]*>/g) ?? [];
    expect(wide).toContain('width="600"');
    expect(wide).toContain('height="400"');
    expect(tall).toContain('width="600"');
    expect(tall).toContain('height="400"');
  });

  it("adds no pixel height to a width given as a percentage", () => {
    const out = optimizeImages(page('<img src="/assets/hero.jpg" width="100%" alt="">'), context());
    const [img] = out.match(/<img\b[^>]*>/g) ?? [];
    expect(img).toContain('width="100%"');
    expect(img).not.toContain("height=");
  });

  it("is a no-op for a page with no images, and for data URIs", () => {
    expect(optimizeImages(page("<p>none</p>"), context())).toBe(page("<p>none</p>"));
    const data = page('<img src="data:image/gif;base64,R0lGOD" alt="">');
    expect(optimizeImages(data, context())).toBe(data);
  });

  it("skips images in scripts, comments, templates, and noscript", () => {
    const hidden =
      '<script>var t = \'<img src="/assets/hero.jpg">\';</script><!-- <img src="/assets/hero.jpg"> --><noscript><img src="/assets/hero.jpg"></noscript><template><img src="/assets/hero.jpg"></template>';
    expect(optimizeImages(page(hidden), context())).toBe(page(hidden));
  });

  it("leaves an image the page opted out alone, and counts it as the first body image", () => {
    const off = '<img src="/assets/hero.jpg" data-flagstage-image="off" alt="">';
    const out = optimizeImages(page(`${off}<img src="/assets/hero.jpg" alt="">`), context());
    expect(out).toContain(off);
    expect(out.match(/loading="lazy"/g)).toHaveLength(1);
    const picture =
      '<picture data-flagstage-image="off"><img src="/assets/hero.jpg" alt=""></picture>';
    expect(optimizeImages(page(picture), context())).toBe(page(picture));
    const inner =
      '<picture><source srcset="/assets/hero-960.jpg" media="(min-width: 800px)"><img src="/assets/hero.jpg" data-flagstage-image="off" alt=""></picture>';
    expect(optimizeImages(page(inner), context())).toBe(page(inner));
  });

  it("leaves images a lazy-loading script fills in alone", () => {
    const scripted = [
      '<img class="lazyload" src="/assets/hero-480.jpg" data-src="/assets/hero.jpg" alt="">',
      '<img src="/assets/icon.png" data-srcset="/assets/hero-480.jpg 480w, /assets/hero.jpg 1200w" alt="">',
      '<img src="/assets/icon.png" data-lazy-src="/assets/hero.jpg" alt="">',
      '<picture><source data-srcset="/assets/hero-960.jpg" media="(min-width: 800px)"><img data-src="/assets/hero.jpg" src="/assets/hero-480.jpg" alt=""></picture>'
    ].join("");
    expect(optimizeImages(page(`<main>${scripted}</main>`), context())).toBe(
      page(`<main>${scripted}</main>`)
    );
  });

  it("does not turn a source with a comma or a space into a srcset", () => {
    const html = page('<img src="/assets/hero.jpg?a=1,2" alt="">');
    const out = optimizeImages(html, context());
    expect(out).not.toContain("srcset");
  });

  it("is the same markup when run again", () => {
    const html = page(
      '<header><img src="/assets/hero.jpg" alt="Logo"></header><main><img src="/assets/hero.jpg" alt=""><img src="/assets/wide.png" alt=""><picture><source srcset="/assets/hero-480.jpg 480w, /assets/hero-960.jpg 960w" type="image/jpeg"><img src="/assets/hero.jpg" alt=""></picture></main><footer><img src="/assets/hero.jpg" alt=""></footer>'
    );
    const once = optimizeImages(html, context());
    expect(optimizeImages(once, context())).toBe(once);
  });
});

describe("loading", () => {
  const four =
    '<img src="/assets/hero.jpg" alt=""><img src="/assets/hero.jpg" alt=""><img src="/assets/hero.jpg" alt=""><img src="/assets/hero.jpg" alt="">';
  const loadings = (html: string) =>
    (html.match(/<img\b[^>]*>/g) ?? []).map((tag) => /loading="(\w+)"/.exec(tag)?.[1] ?? "eager");

  it("leaves the first body image eager and makes the rest lazy and async", () => {
    const out = optimizeImages(page(four), context({ variants: false }));
    expect(loadings(out)).toEqual(["eager", "lazy", "lazy", "lazy"]);
    expect(out.match(/decoding="async"/g)).toHaveLength(3);
  });

  it("keeps header and navigation images eager without using up the first body image", () => {
    const html = page(
      `<header><img src="/assets/hero.jpg" alt="Logo"></header><nav><img src="/assets/hero.jpg" alt=""></nav><main>${four}</main>`
    );
    expect(loadings(optimizeImages(html, context({ variants: false })))).toEqual([
      "eager",
      "eager",
      "eager",
      "lazy",
      "lazy",
      "lazy"
    ]);
  });

  it("treats a header inside an article as content, not as page chrome", () => {
    const html = page(
      `<article><header><img src="/assets/hero.jpg" alt=""></header><img src="/assets/hero.jpg" alt=""></article>`
    );
    expect(loadings(optimizeImages(html, context({ variants: false })))).toEqual(["eager", "lazy"]);
  });

  it("always lazy-loads footer images, whatever else is on the page", () => {
    const html = page('<footer><img src="/assets/hero.jpg" alt=""></footer>');
    expect(loadings(optimizeImages(html, context({ variants: false })))).toEqual(["lazy"]);
  });

  it("skips tracking pixels when it picks the first image, and respects loading the page set", () => {
    const html = page(
      '<img src="/p.gif" width="1" height="1" alt=""><img src="/assets/hero.jpg" alt=""><img src="/assets/hero.jpg" alt="" loading="eager"><img src="/assets/hero.jpg" alt="">'
    );
    expect(loadings(optimizeImages(html, context({ variants: false })))).toEqual([
      "eager",
      "eager",
      "eager",
      "lazy"
    ]);
  });

  it("lets a site choose how many body images load right away", () => {
    const out = optimizeImages(page(four), context({ variants: false, settings: { eager: 3 } }));
    expect(loadings(out)).toEqual(["eager", "eager", "eager", "lazy"]);
    const none = optimizeImages(page(four), context({ variants: false, settings: { eager: 0 } }));
    expect(loadings(none)).toEqual(["lazy", "lazy", "lazy", "lazy"]);
  });

  it("gives the same header and footer the same markup on every page", () => {
    const chrome = '<header><img src="/assets/hero.jpg" alt="Logo"></header>';
    const foot = '<footer><img src="/assets/wide.png" alt=""></footer>';
    const a = optimizeImages(
      page(`${chrome}<main><img src="/assets/hero.jpg" alt=""></main>${foot}`),
      context()
    );
    const b = optimizeImages(page(`${chrome}<main><p>text</p></main>${foot}`), context());
    expect(a).toContain(b.slice(b.indexOf("<header>"), b.indexOf("</header>")));
    expect(a).toContain(b.slice(b.indexOf("<footer>"), b.indexOf("</footer>")));
  });
});

describe("existing responsive markup", () => {
  it("keeps a srcset as written and adds modern counterparts ahead of it", () => {
    const existing =
      '<img src="/assets/hero.jpg" srcset="/assets/hero-480.jpg 480w, /assets/hero-960.jpg 960w" sizes="50vw" alt="" width="960" height="640" loading="lazy">';
    const out = optimizeImages(page(existing), context());
    expect(out).toContain(existing);
    expect(out).toContain(
      `<picture><source type="image/avif" srcset="${variantUrl(ref("f".repeat(64), 480, "avif"))} 480w, ${variantUrl(ref("1".repeat(64), 960, "avif"))} 960w" sizes="50vw">`
    );
    expect(out).toContain('<source type="image/webp"');
    expect(out.indexOf("<source")).toBeLessThan(out.indexOf("<img"));
  });

  it("leaves a srcset alone when one of its files is not known", () => {
    const existing =
      '<img src="/assets/hero.jpg" srcset="/assets/hero-480.jpg 480w, /elsewhere/x.jpg 960w" alt="" loading="lazy" width="1" height="1">';
    const out = optimizeImages(page(existing), context());
    expect(out).toContain(existing);
    expect(out).not.toContain("<picture>");
  });

  it("keeps remote srcset candidates as they are", () => {
    const existing =
      '<img src="https://cdn.example.net/a.jpg" srcset="https://cdn.example.net/a.jpg?w=480 480w, https://cdn.example.net/a.jpg?w=960 960w" alt="" loading="lazy">';
    expect(optimizeImages(page(existing), context())).toContain(existing);
  });

  it("adds modern sources before each source of a picture, with its media and sizes", () => {
    const picture =
      '<picture><source media="(min-width: 800px)" srcset="/assets/hero-960.jpg" sizes="100vw"><source srcset="/assets/hero-480.jpg"><img src="/assets/hero.jpg" alt=""></picture>';
    const out = optimizeImages(page(picture), context());
    const media = out.indexOf('media="(min-width: 800px)"');
    expect(out.slice(0, media)).toContain('type="image/avif"');
    expect(out).toContain(
      '<source media="(min-width: 800px)" srcset="/assets/hero-960.jpg" sizes="100vw">'
    );
    expect(out).toContain('<source srcset="/assets/hero-480.jpg">');
    const avif = out.match(/<source type="image\/avif"[^>]*>/g) ?? [];
    expect(avif[0]).toContain('media="(min-width: 800px)"');
    expect(avif[0]).toContain(variantUrl(ref("1".repeat(64), 960, "avif")));
    expect(out.match(/<img /g)).toHaveLength(1);
  });

  it("keeps a picture that already has modern sources", () => {
    const picture =
      '<picture><source srcset="/assets/a.avif" type="image/avif"><source srcset="/a.webp" type="image/webp"><img src="/assets/hero.jpg" alt="" loading="lazy" width="1200" height="800"></picture>';
    const eager = optimizeImages(page(`<img src="/assets/hero.jpg" alt="">${picture}`), context());
    expect(eager).toContain(picture);
  });

  it("gives a picture that has only a fallback image modern sources for it", () => {
    const out = optimizeImages(
      page('<picture><img src="/assets/hero.jpg" alt=""></picture>'),
      context()
    );
    expect(out).toContain('<source type="image/avif"');
    expect(out).toContain('<source type="image/webp"');
    expect(out.indexOf("<source")).toBeLessThan(out.indexOf("<img"));
  });

  it("handles uppercase markup", () => {
    const picture =
      '<PICTURE><SOURCE srcset="/a.webp" type="image/webp"><IMG src="/assets/hero.jpg" alt="A"></PICTURE>';
    const out = optimizeImages(page(picture), context());
    expect(out).toContain('alt="A"');
    expect(out).not.toContain('srcset="/assets/img');
  });
});

describe("an outside resizer and image hosts", () => {
  it("builds a srcset for a stored image from a resizer, and skips images it cannot resize", () => {
    const out = optimizeImages(
      page(
        '<img src="/assets/hero.jpg" alt=""><img src="/assets/logo.svg" alt=""><img src="/other.gif" alt="">'
      ),
      context({ settings: { resizer: "https://img.example.com/{width}{src}", eager: 5 } })
    );
    const [jpg, svg, gif] = out.match(/<img[^>]*>/g) ?? [];
    expect(jpg).toContain(
      'srcset="https://img.example.com/480/assets/hero.jpg 480w, https://img.example.com/960/assets/hero.jpg 960w, /assets/hero.jpg 1200w"'
    );
    expect(jpg).not.toContain("1440w");
    expect(svg).not.toContain("srcset");
    expect(gif).not.toContain("srcset");
    expect(out).not.toContain("<picture>");
  });

  it("builds a srcset from a provider's width parameter without going over the image's own width", () => {
    const settings = { providers: [{ host: "images.example.net", param: "w" }], eager: 5 };
    const out = optimizeImages(
      page('<img src="https://images.example.net/x/y.jpg?fit=crop" alt="Y">'),
      context({ settings })
    );
    expect(out).toContain(
      'srcset="https://images.example.net/x/y.jpg?fit=crop&amp;w=480 480w, https://images.example.net/x/y.jpg?fit=crop&amp;w=960 960w, https://images.example.net/x/y.jpg?fit=crop&amp;w=1440 1440w"'
    );
    expect(out).toContain('sizes="(min-width: 960px) 960px, 100vw"');
  });
});

describe("local image paths", () => {
  it("lists the stored files a page names in its images and sources, once", () => {
    const html = page(
      '<img src="/assets/a.jpg"><img src="../assets/b.png"><img src="https://x.example/c.jpg"><picture><source srcset="/assets/d.jpg 1x, /assets/e.jpg 2x"><img src="/assets/a.jpg"></picture><!-- <img src="/assets/f.jpg"> -->'
    );
    expect(localImagePaths(html, "/news/story.html", emptyAssetMap())).toEqual([
      "/assets/a.jpg",
      "/assets/b.png",
      "/assets/d.jpg",
      "/assets/e.jpg"
    ]);
  });
});

describe("dropping variants that do not exist", () => {
  const gone = variantUrl(ref(HERO, 480, "avif"));
  const kept = variantUrl(ref(HERO, 960, "avif"));
  const jpg = variantUrl(ref(HERO, 480, "jpeg"));

  it("removes a source that names one and trims a srcset, and keeps the image", () => {
    const html =
      `<picture><source type="image/avif" srcset="${gone} 480w"><source type="image/webp" srcset="${kept} 960w">` +
      `<img src="/assets/hero.jpg" alt="x" srcset="${jpg} 480w, /assets/hero.jpg 1200w" sizes="100vw"></picture>`;
    const out = dropVariants(
      html,
      new Set([variantKey(ref(HERO, 480, "avif")), variantKey(ref(HERO, 480, "jpeg"))])
    );
    expect(out).not.toContain(gone);
    expect(out).not.toContain(jpg);
    expect(out).toContain(`<source type="image/webp" srcset="${kept} 960w">`);
    expect(out).toContain('srcset="/assets/hero.jpg 1200w" sizes="100vw"');
    expect(out).toContain('alt="x"');
  });

  it("removes a srcset that has nothing left, and leaves a page that names nothing missing alone", () => {
    expect(
      dropVariants(
        `<img src="/a.jpg" srcset="${jpg} 480w">`,
        new Set([variantKey(ref(HERO, 480, "jpeg"))])
      )
    ).toBe('<img src="/a.jpg">');
    const html = `<img src="/a.jpg" srcset="${kept} 960w">`;
    expect(dropVariants(html, new Set())).toBe(html);
    expect(dropVariants(html, new Set([variantKey(ref(HERO, 480, "avif"))]))).toBe(html);
  });
});
