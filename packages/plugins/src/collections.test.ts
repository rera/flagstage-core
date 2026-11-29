import { createHash } from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { PluginBuild, PluginBuildError } from "./build";
import { COLLECTIONS_PATH, CollectionsError, parseCollectionsFile } from "./collections";
import { registerPlugin, unregisterPlugin } from "./registry";

afterEach(() => {
  unregisterPlugin("picks");
  unregisterPlugin("picks-too");
});

const story = (title: string, date: string, extra = "", ld: Record<string, unknown> = {}) =>
  `<!doctype html><html><head><title>${title}</title>
<script type="application/ld+json">${JSON.stringify({
    "@type": "NewsArticle",
    headline: title,
    datePublished: date,
    ...ld
  })}</script>${extra}</head><body><h1>${title}</h1></body></html>`;

const hub = (body: string) =>
  `<!doctype html><html><head><title>Hub</title></head><body>${body}</body></html>`;

const SITE: Record<string, string> = {
  "news/a.html": story("Alpha", "2026-01-01", "", { articleSection: "News", author: "Ada" }),
  "news/b.html": story("Bravo", "2026-02-01", "", { articleSection: "News", author: "Bo" }),
  "news/c.html": story("Charlie", "2026-03-01", "", { articleSection: "Tips", author: "Ada" }),
  "about.html": "<title>About</title>",
  "undated.html": story("Zulu", "", "", { articleSection: "News" })
};

const config = (collections: Record<string, Record<string, unknown>>) =>
  JSON.stringify({ version: 1, collections });

function run(
  files: Record<string, string>,
  pages: Record<string, string>,
  collections: Record<string, Record<string, unknown>> = {}
) {
  const all: Record<string, string> = { ...files, [COLLECTIONS_PATH]: config(collections) };
  const build = PluginBuild.create({ configText: null, readFile: (path) => all[path] ?? null });
  if (!build) throw new Error("expected a build");
  for (const [path, html] of Object.entries(pages)) build.page(path, html);
  const out = new Map(build.finish().map((file) => [file.path, file.body as string]));
  return { build, out };
}

describe("collection blocks", () => {
  it("renders two blocks with different filters and item templates on one page", () => {
    const { out } = run(
      {
        "_templates/card.html":
          '<article><a href="{{url}}">{{title}}</a>{{#if author}} by {{author}}{{/if}}</article>\n'
      },
      {
        ...SITE,
        "index.html": hub(
          `<section id="latest"><!--#collection name="latest" -->
<li class="row">{{position}}/{{count}} <a href="{{url}}">{{title}}</a> {{date}}</li>
<!--#collection /--></section>
<section id="tips"><!--#collection name="tips" /--></section>
<section id="plain"><!--#collection where="author=ada" sort="title" /--></section>`
        )
      },
      {
        latest: { where: "type=article,category=news", limit: 2 },
        tips: { where: "category=tips", template: "_templates/card.html" }
      }
    );
    const home = out.get("index.html") ?? "";
    expect(home).toContain('<section id="latest">');
    expect(home).toMatch(
      /<li class="row">1\/2 <a href="\/news\/b.html">Bravo<\/a> 2026-02-01<\/li>\s*<li class="row">2\/2 <a href="\/news\/a.html">Alpha<\/a> 2026-01-01<\/li>/
    );
    expect(home).not.toContain("Charlie</a> 2026-03-01");
    expect(home).toContain(
      '<section id="tips"><article><a href="/news/c.html">Charlie</a> by Ada</article>'
    );
    expect(home).toContain(
      '<section id="plain"><ul class="flagstage-collection" data-collection="collection">'.replace(
        'data-collection="collection"',
        'data-collection="index"'
      )
    );
    expect(home.indexOf("Alpha")).toBeLessThan(home.indexOf('data-collection="index"'));
    expect(home).not.toContain("<!--#collection");
  });

  it("sorts newest first by default, puts undated pages last, and can leave out the page itself", () => {
    const { out } = run(
      {},
      {
        ...SITE,
        "news/a.html": story("Alpha", "2026-01-01", "", { articleSection: "News" }).replace(
          "<h1>Alpha</h1>",
          '<h1>Alpha</h1><!--#collection where="type=article" exclude="self" limit="10" --><i>{{title}}</i><!--#collection /-->'
        )
      }
    );
    const alpha = out.get("news/a.html") ?? "";
    expect(alpha.match(/<i>(.*?)<\/i>/g)).toEqual([
      "<i>Charlie</i>",
      "<i>Bravo</i>",
      "<i>Zulu</i>"
    ]);
  });

  it("filters by author, section, id, and taxonomy values with | for any of", () => {
    const { out } = run(
      {},
      {
        ...SITE,
        "index.html": hub(
          `<!--#collection where="author=Ada|Bo,section=News" sort="path" -->{{title}};<!--#collection /-->` +
            `|<!--#collection where="id=news/b.html" -->{{id}}<!--#collection /-->`
        )
      }
    );
    expect(out.get("index.html")).toContain("Alpha;Bravo;|news/b.html");
  });

  it("renders nothing for an empty block and leaves other pages alone", () => {
    const { out, build } = run(
      {},
      {
        ...SITE,
        "index.html": hub('<p>x</p><!--#collection where="type=nothing" /--><p>y</p>')
      }
    );
    expect(out.get("index.html")).toContain("<p>x</p><p>y</p>");
    expect(out.has("about.html")).toBe(false);
    expect(build.collectionPages()).toEqual(["index.html"]);
  });

  it("reads attributes with entities", () => {
    const { out } = run(
      {},
      {
        "a.html": story("Fish &amp; Chips", "2026-01-01", "", { articleSection: "Food & Drink" }),
        "index.html": hub(
          `<!--#collection where="category=Food &amp; Drink" -->{{title}}<!--#collection /-->`
        )
      }
    );
    expect(out.get("index.html")).toContain("Fish &amp; Chips");
  });

  const failing =
    (html: string, collections: Record<string, Record<string, unknown>> = {}) =>
    () =>
      run({}, { ...SITE, "index.html": hub(html) }, collections);

  it("fails with a message that names the page", () => {
    expect(failing('<!--#collection name="nope" /-->')).toThrow(
      /Collection "nope" is not in \.flagstage\/collections\.json\. \(in index\.html\)/
    );
    expect(failing('<!--#collection name="nope" where="type=article" /-->')).toThrow(
      /Collection "nope" is not in \.flagstage\/collections\.json/
    );
    expect(failing('<!--#collection name="constructor" /-->')).toThrow(
      /Collection "constructor" is not in \.flagstage\/collections\.json/
    );
    expect(failing('<!--#collection source="related" /-->')).toThrow(
      /source "related", and no plugin that is on provides it/
    );
    expect(failing('<!--#collection source="constructor" /-->')).toThrow(
      /source "constructor", and no plugin that is on provides it/
    );
    expect(failing('<!--#collection where="type=a" template="_templates/none.html" /-->')).toThrow(
      /template "_templates\/none.html" does not exist/
    );
    expect(failing('<!--#collection where="type=a" template="../secret.html" /-->')).toThrow(
      /must be a file under _templates/
    );
    expect(
      failing('<!--#collection where="type=a" template=".flagstage/plugins.json" /-->')
    ).toThrow(/must be a file under _templates/);
    expect(failing('<!--#collection where="type=a" limit="0" /-->')).toThrow(/limit must be/);
    expect(failing('<!--#collection where="type=a" sort="author" /-->')).toThrow(/sort "author"/);
    expect(failing('<!--#collection where="oops" /-->')).toThrow(/needs key=value/);
    expect(failing('<!--#collection where="type=a" -->{{title}}')).toThrow(/never closed/);
    expect(failing("<!--#collection /-->")).toThrow(/closes no block/);
    expect(failing('<!--#collection name="x" name="y" /-->')).toThrow(/repeats "name"/);
    expect(
      failing('<!--#collection where="type=article" -->{{#if title}}<!--#collection /-->')
    ).toThrow(CollectionsError);
  });
});

describe("the collections file", () => {
  it("is optional, and reads names with text and number values", () => {
    expect(parseCollectionsFile(null)).toBeNull();
    expect(
      parseCollectionsFile(config({ latest: { limit: 6, where: "type=article", exclude: "self" } }))
    ).toEqual({
      version: 1,
      collections: { latest: { limit: "6", where: "type=article", exclude: "self" } }
    });
  });

  it("rejects what it cannot use", () => {
    expect(() => parseCollectionsFile("{")).toThrow(/not valid JSON/);
    expect(() => parseCollectionsFile("[]")).toThrow(/must be an object/);
    expect(() => parseCollectionsFile(config({ "Bad Name": {} }))).toThrow(/lowercase/);
    expect(() => parseCollectionsFile(config({ ok: { where: ["a"] } }))).toThrow(
      /text or a number/
    );
  });
});

describe("PluginBuild with the content index", () => {
  const read = (files: Record<string, string>) => (path: string) => files[path] ?? null;

  it("is null for a site with no plugin hooks and no collections file", () => {
    expect(PluginBuild.create({ configText: null, readFile: () => null })).toBeNull();
  });

  it("does not reuse an index written before the expanded PageFacts schema", () => {
    const build = PluginBuild.create({
      configText: null,
      readFile: read({ [COLLECTIONS_PATH]: config({}) })
    });
    const legacyFingerprint = createHash("sha256")
      .update(JSON.stringify([null, {}, []]))
      .digest("hex");
    expect(build?.fingerprint).not.toBe(legacyFingerprint);
  });

  it("returns a page with blocks as a file that replaces it, and records every page", () => {
    const build = PluginBuild.create({
      configText: null,
      readFile: read({ [COLLECTIONS_PATH]: config({}) })
    });
    const text = '<!--#collection where="type=article" -->{{title}}<!--#collection /-->';
    expect(build?.page("index.html", hub(text))).toContain("<!--#collection");
    build?.page("a.html", story("A", "2026-01-01"));
    const files = build?.finish() ?? [];
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ path: "index.html", replaces: true });
    expect(files[0]?.body).toContain("<body>A</body>");
    expect(build?.indexed().map((record) => record.path)).toEqual(["a.html", "index.html"]);
  });

  it("starts from seeded records, and a page fed again replaces only its own", () => {
    const files = { [COLLECTIONS_PATH]: config({}) };
    const first = PluginBuild.create({ configText: null, readFile: read(files) });
    for (const [path, html] of Object.entries(SITE)) first?.page(path, html);
    first?.finish();
    const before = first?.indexed() ?? [];

    const next = PluginBuild.create({ configText: null, readFile: read(files) });
    expect(next?.fingerprint).toBe(first?.fingerprint);
    next?.seed(before);
    expect(next?.indexed()).toEqual(before);

    next?.page(
      "news/b.html",
      story("Bravo, retitled", "2026-02-01", "", { articleSection: "News" })
    );
    const after = next?.indexed() ?? [];
    expect(after).toHaveLength(before.length);
    for (const record of after) {
      const old = before.find((candidate) => candidate.path === record.path);
      if (record.path === "news/b.html") expect(record.title).toBe("Bravo, retitled");
      else expect(record).toBe(old);
    }
  });

  it("gives a plugin's collection source to blocks, with a slot per item", () => {
    registerPlugin({
      id: "picks",
      label: "Picks",
      settings: z.object({ first: z.string().default("news/c.html") }),
      defaultEnabled: true,
      hooks: {
        collections: ({ settings }) => ({
          picks: ({ index, args }) => {
            const page = index.pages.find((candidate) => candidate.path === settings.first);
            return page ? [{ page, slot: args.slot ?? "top" }] : [];
          }
        })
      }
    });
    const { out } = run(
      {},
      {
        ...SITE,
        "index.html": hub(
          '<!--#collection source="picks" slot="lead" -->{{#if slot.lead}}LEAD{{/if}} {{slot}} {{title}}<!--#collection /-->'
        )
      }
    );
    expect(out.get("index.html")).toContain("LEAD lead Charlie");
  });

  it("fails when two plugins provide the same source name", () => {
    for (const id of ["picks", "picks-too"]) {
      registerPlugin({
        id,
        label: id,
        settings: z.object({}),
        defaultEnabled: true,
        hooks: { collections: () => ({ picks: () => [] }) }
      });
    }
    const build = PluginBuild.create({ configText: null, readFile: () => null });
    build?.page("a.html", story("A", "2026-01-01"));
    expect(() => build?.finish()).toThrow(PluginBuildError);
    expect(() => build?.finish()).toThrow(/both provide the collection source "picks"/);
  });

  it("renders blocks in a page a plugin generates", () => {
    registerPlugin({
      id: "picks",
      label: "Picks",
      settings: z.object({}),
      defaultEnabled: true,
      hooks: {
        generate: () => [
          {
            path: "all/index.html",
            body: hub(
              '<!--#collection where="type=article" sort="path" -->{{title}},<!--#collection /-->'
            )
          }
        ]
      }
    });
    const { out } = run({}, SITE);
    expect(out.get("all/index.html")).toContain("Alpha,Bravo,Charlie,Zulu,");
  });
});
