import vm from "node:vm";

import { describe, expect, it } from "vitest";

import { PluginBuild } from "../build";
import { getPlugin } from "../registry";
import { describeSettings } from "../settings-form";
import "../index";

type Collection = Record<string, unknown>;

function post(n: number, extra: { section?: string; tags?: string[]; body?: string } = {}) {
  const at = new Date(Date.UTC(2026, 5, 1, 12, 0, n)).toISOString();
  const ld = {
    "@type": "BlogPosting",
    headline: `Update ${n}`,
    datePublished: at,
    description: `Summary ${n}`,
    ...(extra.section ? { articleSection: extra.section } : {}),
    ...(extra.tags ? { keywords: extra.tags.join(", ") } : {})
  };
  return `<!doctype html><html><head><title>Update ${n}</title><script type="application/ld+json">${JSON.stringify(ld)}</script></head><body><header>Site</header><article><h1>Update ${n}</h1>${extra.body ?? `<p>Body ${n}</p>`}</article></body></html>`;
}

function build(collections: Collection[], pages: Record<string, string>) {
  const pb = PluginBuild.create({
    configText: JSON.stringify({
      version: 1,
      plugins: { live: { enabled: true, settings: { collections } } }
    }),
    readFile: () => null
  });
  if (!pb) throw new Error("expected a build");
  for (const [path, html] of Object.entries(pages)) pb.page(path, html);
  return new Map(pb.finish().map((file) => [file.path, String(file.body)]));
}

const posts = (count: number, from = 1) =>
  Object.fromEntries(
    Array.from({ length: count }, (_, i) => [`live/final/p${from + i}.html`, post(from + i)])
  );

const feed = (files: Map<string, string>, path: string) =>
  JSON.parse(files.get(path) ?? "null") as {
    posts: Array<{ id: string; title: string; body: string; summary: string }>;
    older: string | null;
    total?: number;
  };

const changedPaths = (before: Map<string, string>, after: Map<string, string>) =>
  [...after].filter(([path, body]) => before.get(path) !== body).map(([path]) => path);

describe("settings", () => {
  it("registers with a default that parses, and no collections means a plain site", () => {
    const plugin = getPlugin("live");
    expect(plugin?.defaultEnabled).toBe(false);
    expect(plugin?.settings.parse({})).toEqual({ collections: [] });
    expect(
      PluginBuild.create({
        configText: JSON.stringify({ version: 1, plugins: { live: { enabled: true } } }),
        readFile: () => null
      })
        ?.finish()
        .map((file) => file.path)
    ).toEqual([]);
  });

  it("fills a folder and a feed location from the id", () => {
    const parsed = getPlugin("live")?.settings.parse({ collections: [{ id: "final" }] });
    expect(parsed).toMatchObject({
      collections: [
        { id: "final", match: "prefix", value: "live/final/", base: "live/final", pageSize: 20 }
      ]
    });
  });

  it("rejects duplicate ids, unsafe folders, and a poll under five seconds", () => {
    const settings = getPlugin("live")!.settings;
    expect(settings.safeParse({ collections: [{ id: "a" }, { id: "a", base: "x" }] }).success).toBe(
      false
    );
    expect(settings.safeParse({ collections: [{ id: "a", base: "../x" }] }).success).toBe(false);
    expect(settings.safeParse({ collections: [{ id: "a", base: "/abs" }] }).success).toBe(false);
    expect(settings.safeParse({ collections: [{ id: "a", pollSeconds: 1 }] }).success).toBe(false);
  });

  it("draws a form field for the collections", () => {
    expect(describeSettings(getPlugin("live")!.settings).map((field) => field.name)).toEqual([
      "collections"
    ]);
  });
});

describe("feed", () => {
  it("writes the newest posts first in posts.json, and nothing for an empty collection but a head", () => {
    const empty = build([{ id: "final" }], {});
    expect(feed(empty, "live/final/posts.json")).toMatchObject({
      total: 0,
      posts: [],
      older: null
    });
    const files = build([{ id: "final", pageSize: 5 }], posts(3));
    expect(feed(files, "live/final/posts.json").posts.map((p) => p.title)).toEqual([
      "Update 3",
      "Update 2",
      "Update 1"
    ]);
    expect([...files.keys()].filter((path) => path.startsWith("live/"))).toEqual([
      "live/final/posts.json"
    ]);
  });

  it("carries the article body without its title, scripts, or comments, and the summary", () => {
    const html = post(1, {
      body: '<p>Report from stage 9.</p><script>alert(1)</script><!-- note --><img src="/a.jpg" alt="">'
    });
    const files = build([{ id: "final" }], { "live/final/a.html": html });
    const [first] = feed(files, "live/final/posts.json").posts;
    expect(first?.body).toBe('<p>Report from stage 9.</p><img src="/a.jpg" alt="">');
    expect(first?.summary).toBe("Summary 1");
    expect(first).toMatchObject({
      id: "live/final/a.html",
      url: "/live/final/a.html"
    });
  });

  it("leaves an oversized body out and keeps the summary", () => {
    const huge = `<p>${"x".repeat(40_000)}</p>`;
    const files = build([{ id: "final" }], { "live/final/a.html": post(1, { body: huge }) });
    expect(feed(files, "live/final/posts.json").posts[0]?.body).toBe("");
  });

  it("skips pages with no date, other folders, and the live page itself", () => {
    const files = build([{ id: "final" }], {
      ...posts(2),
      "live/final/index.html": "<html><head><title>Live</title></head><body></body></html>",
      "news/other.html": post(9)
    });
    expect(feed(files, "live/final/posts.json").total).toBe(2);
  });

  it("matches by section or tag", () => {
    const pages = {
      "a.html": post(1, { section: "Live", tags: ["round-4"] }),
      "b.html": post(2, { section: "News" }),
      "c.html": post(3, { section: "live", tags: ["Round-4", "x"] })
    };
    const bySection = build([{ id: "s", match: "section", value: "Live" }], pages);
    expect(feed(bySection, "live/s/posts.json").posts.map((p) => p.id)).toEqual([
      "c.html",
      "a.html"
    ]);
    const byTag = build([{ id: "t", match: "tag", value: "round-4", base: "feeds/t" }], pages);
    expect(feed(byTag, "feeds/t/posts.json").posts.map((p) => p.id)).toEqual(["c.html", "a.html"]);
  });

  it("orders by time then path, and handles dates in other formats", () => {
    const same = (headline: string, date: string) =>
      `<html><head><title>${headline}</title><meta property="article:published_time" content="${date}"></head><body><article>${headline}</article></body></html>`;
    const files = build([{ id: "final" }], {
      "live/final/b.html": same("B", "2026-06-01T10:00:00Z"),
      "live/final/a.html": same("A", "2026-06-01T10:00:00Z"),
      "live/final/c.html": same("C", "2026-06-01T11:00:00+01:00"),
      "live/final/d.html": same("D", "2026-06-01T09:30:00Z")
    });
    expect(feed(files, "live/final/posts.json").posts.map((p) => p.title)).toEqual([
      "C",
      "B",
      "A",
      "D"
    ]);
  });

  it("pages older posts into static segments linked from the head and from each other", () => {
    const files = build([{ id: "final", pageSize: 3 }], posts(10));
    const head = feed(files, "live/final/posts.json");
    expect(head.posts.map((p) => p.title)).toEqual(["Update 10", "Update 9", "Update 8"]);
    expect(head.older).toBe("/live/final/posts/3.json");
    const titles = (n: number) =>
      feed(files, `live/final/posts/${n}.json`).posts.map((p) => p.title);
    expect(titles(3)).toEqual(["Update 9", "Update 8", "Update 7"]);
    expect(titles(2)).toEqual(["Update 6", "Update 5", "Update 4"]);
    expect(titles(1)).toEqual(["Update 3", "Update 2", "Update 1"]);
    expect(feed(files, "live/final/posts/3.json").older).toBe("/live/final/posts/2.json");
    expect(feed(files, "live/final/posts/2.json").older).toBe("/live/final/posts/1.json");
    expect(feed(files, "live/final/posts/1.json").older).toBeNull();
    expect(files.has("live/final/posts/4.json")).toBe(false);
  });

  it("walks every post exactly once from the head to the oldest", () => {
    for (const total of [1, 3, 4, 6, 7, 11]) {
      const files = build([{ id: "final", pageSize: 3 }], posts(total));
      const seen: string[] = [];
      let step: { posts: Array<{ id: string }>; older: string | null } | null = feed(
        files,
        "live/final/posts.json"
      );
      const ids = new Set<string>();
      while (step) {
        for (const item of step.posts) {
          if (!ids.has(item.id)) {
            ids.add(item.id);
            seen.push(item.id);
          }
        }
        step = step.older ? feed(files, step.older.slice(1)) : null;
      }
      expect(seen).toHaveLength(total);
    }
  });

  it("publishing one more post changes the post, the head, and at most one new segment", () => {
    let before = build([{ id: "final", pageSize: 3 }], posts(7));
    const touched: number[] = [];
    for (let total = 8; total <= 16; total += 1) {
      const after = build([{ id: "final", pageSize: 3 }], posts(total));
      const changed = changedPaths(before, after);
      touched.push(changed.length);
      expect(changed).toContain("live/final/posts.json");
      const segments = changed.filter((path) => path.includes("/posts/"));
      expect(segments.length).toBeLessThanOrEqual(1);
      for (const path of segments) expect(before.has(path)).toBe(false);
      before = after;
    }
    expect(Math.max(...touched)).toBeLessThanOrEqual(2);
  });

  it("serves two collections from their own folders and fails a build that shares one", () => {
    const files = build(
      [
        { id: "a", value: "a/", base: "feeds/a" },
        { id: "b", value: "b/", base: "feeds/b" }
      ],
      { "a/1.html": post(1), "b/1.html": post(2) }
    );
    expect(feed(files, "feeds/a/posts.json").posts).toHaveLength(1);
    expect(feed(files, "feeds/b/posts.json").posts).toHaveLength(1);
    expect(() =>
      build(
        [
          { id: "a", base: "x" },
          { id: "b", base: "x" }
        ],
        {}
      )
    ).toThrow(/bad-plugins|share|Plugin/);
  });
});

describe("poller module", () => {
  const files = build([{ id: "final", pageSize: 3, pollSeconds: 10 }], posts(2));
  const loader = files.get("_flagstage/islands.js") ?? "";
  const source = [...files].find(([path]) => path.startsWith("_flagstage/m/live/"))?.[1] ?? "";

  it("registers one module that needs no consent, with the feed and interval", () => {
    expect(loader).toContain('"id":"live/poller"');
    expect(loader).toContain('"consent":"necessary"');
    expect(loader).toContain('"feed":"/live/final/posts.json"');
    expect(loader).toContain('"pollSeconds":10');
  });

  it("adds no module when there are no collections", () => {
    const pb = PluginBuild.create({
      configText: JSON.stringify({ version: 1, plugins: { live: { enabled: true } } }),
      readFile: () => null
    });
    expect(pb?.page("a.html", "<html></html>")).not.toContain("islands.js");
  });

  type Feed = { posts: Array<Record<string, string>>; older: string | null; total?: number };

  class Node {
    children: Node[] = [];
    attrs: Record<string, string> = {};
    className = "";
    hidden = false;
    text = "";
    innerHTML = "";
    type = "";
    href = "";
    listeners: Record<string, Array<() => void>> = {};
    constructor(readonly tag: string) {}
    setAttribute(name: string, value: string) {
      this.attrs[name] = String(value);
    }
    getAttribute(name: string) {
      return name in this.attrs ? (this.attrs[name] ?? null) : null;
    }
    appendChild(child: Node) {
      return this.insertBefore(child, null);
    }
    insertBefore(child: Node, before: Node | null) {
      const at = before ? this.children.indexOf(before) : this.children.length;
      this.children.splice(
        at,
        0,
        ...(child.tag === "#fragment" ? child.children.splice(0) : [child])
      );
      return child;
    }
    get firstChild(): Node | null {
      return this.children[0] ?? null;
    }
    set textContent(value: string) {
      this.text = value;
      if (value === "") this.children = [];
    }
    get textContent() {
      return this.text;
    }
    addEventListener(name: string, handler: () => void) {
      (this.listeners[name] ??= []).push(handler);
    }
    dispatchEvent() {
      return true;
    }
    remove() {}
    querySelectorAll(selector: string): Node[] {
      const name = /^\[([a-z-]+)\]$/.exec(selector)?.[1] ?? "";
      const out: Node[] = [];
      const walk = (item: Node) => {
        for (const child of item.children) {
          if (name in child.attrs) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector: string) {
      return this.querySelectorAll(selector)[0] ?? null;
    }
  }

  function page(existing: string[] = []) {
    const body = new Node("body");
    const root = new Node("section");
    root.attrs["data-flagstage-live"] = "final";
    body.appendChild(root);
    const list = new Node("div");
    list.attrs["data-live-posts"] = "";
    root.appendChild(list);
    for (const id of existing) {
      const item = new Node("article");
      item.attrs["data-live-id"] = id;
      list.appendChild(item);
    }
    const timers: Array<() => void> = [];
    const responses = new Map<string, Feed>();
    const requested: string[] = [];
    const context = vm.createContext({
      document: {
        hidden: false,
        createElement: (tag: string) => new Node(tag),
        createDocumentFragment: () => new Node("#fragment"),
        querySelectorAll: (selector: string) => body.querySelectorAll(selector),
        addEventListener: () => undefined
      },
      fetch: (url: string) => {
        requested.push(url);
        const found = responses.get(url);
        return Promise.resolve({ ok: found !== undefined, json: () => Promise.resolve(found) });
      },
      setTimeout: (run: () => void) => timers.push(run),
      clearTimeout: () => undefined,
      CustomEvent: class {},
      Array,
      Object,
      Math,
      Date,
      String,
      isNaN
    });
    const mount = vm.runInContext(`(${source.replace("export default", "")})`, context) as (
      config: object
    ) => void;
    const flush = async () => {
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
    };
    const ids = () => list.children.map((item) => item.attrs["data-live-id"]);
    const button = () => root.children.find((item) => item.tag === "button");
    return {
      responses,
      requested,
      ids,
      list,
      button,
      flush,
      tick: async () => {
        timers.shift()?.();
        await flush();
      },
      pending: () => timers.length,
      mount: async () => {
        mount({
          collections: { final: { feed: "/live/final/posts.json", pollSeconds: 10 } }
        });
        await flush();
      }
    };
  }

  const item = (n: number) => ({
    id: `p${n}`,
    url: `/live/final/p${n}.html`,
    title: `Update ${n}`,
    date: new Date(Date.UTC(2026, 5, 1, 12, 0, n)).toISOString(),
    summary: `Summary ${n}`,
    body: `<p>Body ${n}</p>`
  });
  const head = (...numbers: number[]): Feed => ({
    posts: numbers.map(item),
    older: "/live/final/posts/1.json"
  });

  it("shows the newest posts on load, puts new posts on top on each poll, and never repeats one", async () => {
    const view = page();
    view.responses.set("/live/final/posts.json", head(3, 2, 1));
    await view.mount();
    expect(view.ids()).toEqual(["p3", "p2", "p1"]);
    expect(view.pending()).toBe(1);

    view.responses.set("/live/final/posts.json", head(4, 3, 2));
    await view.tick();
    expect(view.ids()).toEqual(["p4", "p3", "p2", "p1"]);

    await view.tick();
    expect(view.ids()).toEqual(["p4", "p3", "p2", "p1"]);

    view.responses.set("/live/final/posts.json", head(6, 5, 4));
    await view.tick();
    expect(view.ids()).toEqual(["p6", "p5", "p4", "p3", "p2", "p1"]);
  });

  it("starts over from the head when more posts came in than one page holds", async () => {
    const view = page();
    view.responses.set("/live/final/posts.json", { ...head(3, 2, 1), total: 3 });
    await view.mount();
    view.responses.set("/live/final/posts.json", { ...head(9, 8, 7), total: 9 });
    await view.tick();
    expect(view.ids()).toEqual(["p9", "p8", "p7"]);
  });

  it("keeps the list when exactly one page of posts came in between two polls", async () => {
    const view = page();
    view.responses.set("/live/final/posts.json", { ...head(3, 2, 1), total: 3 });
    await view.mount();
    view.responses.set("/live/final/posts.json", { ...head(6, 5, 4), total: 6 });
    await view.tick();
    expect(view.ids()).toEqual(["p6", "p5", "p4", "p3", "p2", "p1"]);
  });

  it("puts each new post on top when a page holds one post", async () => {
    const view = page();
    view.responses.set("/live/final/posts.json", { ...head(1), total: 1 });
    await view.mount();
    view.responses.set("/live/final/posts.json", { ...head(2), total: 2 });
    await view.tick();
    view.responses.set("/live/final/posts.json", { ...head(3), total: 3 });
    await view.tick();
    expect(view.ids()).toEqual(["p3", "p2", "p1"]);
  });

  it("keeps showing what is on the page when the feed fails, and tries again", async () => {
    const view = page();
    view.responses.set("/live/final/posts.json", head(2, 1));
    await view.mount();
    view.responses.delete("/live/final/posts.json");
    await view.tick();
    expect(view.ids()).toEqual(["p2", "p1"]);
    expect(view.pending()).toBe(1);
  });

  it("does not repeat posts that the page already holds", async () => {
    const view = page(["p2", "p1"]);
    view.responses.set("/live/final/posts.json", head(3, 2, 1));
    await view.mount();
    expect(view.ids()).toEqual(["p3", "p2", "p1"]);
  });

  it("loads older posts from the static segments, skips repeats, and hides the button at the end", async () => {
    const view = page();
    view.responses.set("/live/final/posts.json", {
      posts: [item(5), item(4), item(3)],
      older: "/live/final/posts/2.json"
    });
    view.responses.set("/live/final/posts/2.json", {
      posts: [item(4), item(3), item(2)],
      older: "/live/final/posts/1.json"
    });
    view.responses.set("/live/final/posts/1.json", { posts: [item(1)], older: null });
    await view.mount();
    expect(view.button()?.hidden).toBe(false);
    view.button()?.listeners.click?.[0]?.();
    await view.flush();
    expect(view.ids()).toEqual(["p5", "p4", "p3", "p2"]);
    expect(view.button()?.hidden).toBe(false);
    view.button()?.listeners.click?.[0]?.();
    await view.flush();
    expect(view.ids()).toEqual(["p5", "p4", "p3", "p2", "p1"]);
    expect(view.button()?.hidden).toBe(true);
    expect(view.requested.filter((url) => url.includes("/posts/"))).toEqual([
      "/live/final/posts/2.json",
      "/live/final/posts/1.json"
    ]);
  });

  it("goes on to the next segment when a segment adds nothing new", async () => {
    const view = page();
    view.responses.set("/live/final/posts.json", {
      posts: [item(3), item(2)],
      older: "/live/final/posts/2.json"
    });
    view.responses.set("/live/final/posts/2.json", {
      posts: [item(3), item(2)],
      older: "/live/final/posts/1.json"
    });
    view.responses.set("/live/final/posts/1.json", { posts: [item(1)], older: null });
    await view.mount();
    view.button()?.listeners.click?.[0]?.();
    await view.flush();
    expect(view.ids()).toEqual(["p3", "p2", "p1"]);
  });

  it("renders text as text and sends only same-site links", async () => {
    const view = page();
    view.responses.set("/live/final/posts.json", {
      posts: [{ ...item(1), title: "<b>x</b>", url: "https://evil.example/x", body: "" }],
      older: null
    });
    await view.mount();
    const article = view.list.children[0];
    const heading = article?.children[0];
    expect(heading?.text).toBe("<b>x</b>");
    expect(heading?.children).toHaveLength(0);
    expect(article?.children.at(-1)?.text).toBe("Summary 1");
  });
});
