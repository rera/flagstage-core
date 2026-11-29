import { z } from "zod";

import { registerPlugin } from "../registry";
import type { ClientModule, GeneratedFile, PageFacts, SiteIndex } from "../types";

export const LIVE_PLUGIN_ID = "live";

const SEGMENT = /^[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)*$/i;
const MAX_BODY = 32_000;

const collectionSchema = z
  .object({
    id: z
      .string()
      .regex(/^[a-z][a-z0-9-]{0,39}$/, "Lowercase letters, digits, and dashes.")
      .describe("Names the collection. A page marks where it shows with data-flagstage-live."),
    title: z.string().default(""),
    match: z
      .enum(["prefix", "section", "tag"])
      .default("prefix")
      .describe("What makes a dated page a post: its folder, its section, or a tag."),
    value: z.string().default(""),
    base: z.string().regex(SEGMENT, "A folder path such as live/final-round.").optional(),
    pageSize: z.number().int().min(1).max(100).default(20),
    pollSeconds: z.number().int().min(5).max(3600).default(30)
  })
  .transform((entry) => ({
    ...entry,
    value: entry.value.trim() || (entry.match === "prefix" ? `live/${entry.id}/` : entry.id),
    base: entry.base ?? `live/${entry.id}`
  }));

const settingsSchema = z
  .object({
    collections: z
      .array(collectionSchema)
      .default([])
      .describe(
        "Each collection is a newest-first feed. Fields: id, match (prefix, section, tag), value, base, pageSize, pollSeconds."
      )
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    for (const [position, entry] of value.collections.entries()) {
      for (const key of [`id:${entry.id}`, `base:${entry.base}`]) {
        if (seen.has(key)) {
          ctx.addIssue({
            code: "custom",
            path: ["collections", position],
            message: `Two collections share the same ${key.replace(":", " ")}.`
          });
        }
        seen.add(key);
      }
    }
  });

type Settings = z.output<typeof settingsSchema>;
type Collection = Settings["collections"][number];

type Post = {
  id: string;
  url: string;
  title: string;
  date: string;
  summary: string;
  image: string;
  body: string;
  time: number;
};

function parseTime(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  let parsed: number;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) parsed = Date.parse(`${trimmed}T00:00:00Z`);
  else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(trimmed)) {
    parsed = Date.parse(`${trimmed}Z`);
  } else parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function token(value: string): string {
  return value.trim().toLowerCase();
}

function belongs(entry: Collection, page: Pick<PageFacts, "path" | "section" | "tags">): boolean {
  if (entry.match === "prefix") {
    const prefix = entry.value.replace(/^\/+/, "");
    return page.path.startsWith(prefix.endsWith("/") || prefix === "" ? prefix : `${prefix}/`);
  }
  if (entry.match === "section") return token(page.section) === token(entry.value);
  return page.tags.some((tag) => token(tag) === token(entry.value));
}

/**
 * The part of a post page worth sending to a poller: the inside of the first
 * `<article>`, else `<main>`. The title, scripts, styles, and comments go.
 * A body past the limit is left out and the poller shows the summary and a link.
 */
function bodyOf(html: string): string {
  const region =
    /<article\b[^>]*>([\s\S]*?)<\/article\s*>/i.exec(html) ??
    /<main\b[^>]*>([\s\S]*?)<\/main\s*>/i.exec(html);
  const inner = (region?.[1] ?? "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style\s*>/gi, "")
    .replace(/<h1\b[\s\S]*?<\/h1\s*>/i, "")
    .trim();
  return inner.length <= MAX_BODY ? inner : "";
}

function posts(entry: Collection, index: SiteIndex): Post[] {
  const out: Post[] = [];
  for (const page of index.pages) {
    if (!belongs(entry, page)) continue;
    const time = parseTime(page.date);
    if (time === null) continue;
    const fields = page.fields[LIVE_PLUGIN_ID] as { body?: string } | undefined;
    out.push({
      id: page.path,
      url: page.url,
      title: page.title,
      date: page.date,
      summary: page.description,
      image: page.image,
      body: fields?.body ?? "",
      time
    });
  }
  return out.sort((a, b) => a.time - b.time || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function publicPost({ time: _time, ...post }: Post) {
  return post;
}

function dir(entry: Collection): string {
  return entry.base.replace(/^\/+|\/+$/g, "");
}

function feedUrl(entry: Collection): string {
  return `/${dir(entry)}/posts.json`;
}

function segmentUrl(entry: Collection, number: number): string {
  return `/${dir(entry)}/posts/${number}.json`;
}

function json(path: string, value: unknown): GeneratedFile {
  return { path, body: JSON.stringify(value), contentType: "application/json" };
}

/**
 * Write one collection's feed.
 *
 * Posts are ordered oldest first and cut into fixed segments of `pageSize`,
 * counted from the oldest, so a full segment never changes when a newer post
 * arrives. `posts.json` is the newest `pageSize` posts, and names the segment
 * that holds the post just before them. The segments it names are written, and
 * each links to the one before it. Publishing one post changes the post page
 * and `posts.json`, and writes at most one segment that did not exist yet.
 */
export function feedFiles(entry: Collection, index: SiteIndex): GeneratedFile[] {
  const ordered = posts(entry, index);
  const size = entry.pageSize;
  const total = ordered.length;
  const base = dir(entry);
  const files: GeneratedFile[] = [];

  const newest = (list: Post[]) => list.map(publicPost).reverse();
  const lastSegment = total > size ? Math.floor((total - size - 1) / size) + 1 : 0;
  files.push(
    json(`${base}/posts.json`, {
      v: 1,
      id: entry.id,
      title: entry.title,
      total,
      pageSize: size,
      posts: newest(ordered.slice(Math.max(0, total - size))),
      older: lastSegment > 0 ? segmentUrl(entry, lastSegment) : null
    })
  );
  for (let number = 1; number <= lastSegment; number += 1) {
    files.push(
      json(`${base}/posts/${number}.json`, {
        v: 1,
        id: entry.id,
        segment: number,
        posts: newest(ordered.slice((number - 1) * size, number * size)),
        older: number > 1 ? segmentUrl(entry, number - 1) : null
      })
    );
  }
  return files;
}

/**
 * Runs in the browser, after the visitor's consent loader. It fills every
 * element marked `data-flagstage-live="{id}"`: the newest posts, a poll on an
 * interval that puts new posts on top, and an "older" button that reads the
 * static segment files. A post is shown once, by its id.
 */
const POLLER_MODULE = `export default function (config) {
  var collections = config.collections || {};
  function text(node, value) { node.textContent = value == null ? "" : String(value); return node; }
  function make(tag, className) { var node = document.createElement(tag); if (className) node.className = className; return node; }
  function fetchJson(url) {
    return fetch(url, { cache: "no-cache", credentials: "same-origin" }).then(function (response) {
      if (!response.ok) throw new Error("feed " + response.status);
      return response.json();
    });
  }
  function render(post) {
    var article = make("article", "fs-live-post");
    article.setAttribute("data-live-id", post.id);
    article.setAttribute("data-live-date", post.date || "");
    var heading = make("h3", "fs-live-title");
    if (typeof post.url === "string" && post.url.charAt(0) === "/" && post.url.charAt(1) !== "/") {
      var link = make("a");
      link.href = post.url;
      text(link, post.title || post.url);
      heading.appendChild(link);
    } else text(heading, post.title);
    article.appendChild(heading);
    var when = new Date(post.date);
    if (!isNaN(when.getTime())) {
      var time = make("time", "fs-live-time");
      time.setAttribute("datetime", post.date);
      text(time, when.toLocaleString());
      article.appendChild(time);
    }
    var body = make("div", "fs-live-body");
    if (post.body) {
      body.innerHTML = post.body;
      Array.prototype.forEach.call(body.querySelectorAll("script"), function (script) { script.remove(); });
    } else text(body, post.summary || "");
    article.appendChild(body);
    return article;
  }
  function start(root, entry) {
    var list = root.querySelector("[data-live-posts]");
    if (!list) { list = make("div", "fs-live-posts"); list.setAttribute("data-live-posts", ""); root.appendChild(list); }
    list.setAttribute("aria-live", "polite");
    var button = root.querySelector("[data-live-older]");
    if (!button) {
      button = make("button", "fs-live-older");
      button.type = "button";
      text(button, "Older posts");
      root.appendChild(button);
    }
    button.hidden = true;
    var shown = {};
    Array.prototype.forEach.call(list.querySelectorAll("[data-live-id]"), function (node) {
      shown[node.getAttribute("data-live-id")] = true;
    });
    var cursor = null;
    var loaded = false;
    var busy = false;
    var total = null;
    function announce(added) {
      try { root.dispatchEvent(new CustomEvent("flagstage:live", { bubbles: true, detail: { added: added } })); } catch (e) {}
    }
    function setCursor(next) { cursor = next || null; button.hidden = !cursor; }
    function poll() {
      return fetchJson(entry.feed).then(function (feed) {
        var fresh = (feed.posts || []).filter(function (post) { return !shown[post.id]; });
        var gap = loaded && fresh.length > 0 && fresh.length === (feed.posts || []).length && Object.keys(shown).length > 0 &&
          !(typeof feed.total === "number" && typeof total === "number" && feed.total - total <= fresh.length);
        if (typeof feed.total === "number") total = feed.total;
        if (!loaded || gap) {
          if (gap) { list.textContent = ""; shown = {}; fresh = feed.posts || []; }
          setCursor(feed.older);
          loaded = true;
        }
        if (fresh.length === 0) return;
        var fragment = document.createDocumentFragment();
        fresh.forEach(function (post) { shown[post.id] = true; fragment.appendChild(render(post)); });
        list.insertBefore(fragment, list.firstChild);
        announce(fresh.length);
      }).catch(function () {});
    }
    function older() {
      if (busy || !cursor) return;
      busy = true;
      (function next() {
        if (!cursor) { busy = false; return; }
        fetchJson(cursor).then(function (segment) {
          var added = (segment.posts || []).filter(function (post) { return !shown[post.id]; });
          added.forEach(function (post) { shown[post.id] = true; list.appendChild(render(post)); });
          setCursor(segment.older);
          if (added.length === 0 && cursor) return next();
          busy = false;
          if (added.length > 0) announce(added.length);
        }).catch(function () { busy = false; });
      })();
    }
    button.addEventListener("click", older);
    var timer = null;
    function tick() {
      timer = null;
      poll().then(schedule);
    }
    function schedule() {
      if (timer || document.hidden) return;
      timer = setTimeout(tick, Math.max(5, entry.pollSeconds || 30) * 1000);
    }
    document.addEventListener("visibilitychange", function () {
      if (document.hidden) { if (timer) { clearTimeout(timer); timer = null; } return; }
      if (!timer) { poll().then(schedule); }
    });
    poll().then(schedule);
  }
  Array.prototype.forEach.call(document.querySelectorAll("[data-flagstage-live]"), function (root) {
    var entry = collections[root.getAttribute("data-flagstage-live")];
    if (entry && !root.getAttribute("data-live-ready")) { root.setAttribute("data-live-ready", "1"); start(root, entry); }
  });
}
`;

export const livePlugin = registerPlugin({
  id: LIVE_PLUGIN_ID,
  label: "Live feed",
  description:
    "A newest-first feed for posts that publish often, such as a live blog, with a poller that shows new posts without a reload.",
  settings: settingsSchema,
  hooks: {
    adminPage: {
      description:
        "Choose which dated pages form a live feed, where its files go, and how often a page checks for new posts."
    },
    index({ html, facts }, { settings }) {
      const { collections } = settings as Settings;
      if (!collections.some((entry) => belongs(entry, facts))) return null;
      const body = bodyOf(html);
      return body ? { body } : null;
    },
    generate: ({ settings, index }) =>
      (settings as Settings).collections.flatMap((entry) => feedFiles(entry, index)),
    client: ({ settings }): ClientModule[] => {
      const { collections } = settings as Settings;
      if (collections.length === 0) return [];
      return [
        {
          id: "poller",
          source: POLLER_MODULE,
          consent: "necessary",
          when: "load",
          config: {
            collections: Object.fromEntries(
              collections.map((entry) => [
                entry.id,
                { feed: feedUrl(entry), pollSeconds: entry.pollSeconds }
              ])
            )
          }
        }
      ];
    },
    skills: () => [
      {
        slug: "live",
        name: "Live feed",
        description: "How a live feed of posts works on this site.",
        body: [
          "# Live feed",
          "",
          "- A post is a dated page in the collection's folder, with `article:published_time` or `datePublished` that includes the time. Its `<article>` is what the feed carries.",
          '- Show a feed by placing `<section data-flagstage-live="collection-id"></section>` on a page. The page fills it with the newest posts, checks for new ones, and has an Older posts button.',
          "- The feed files are `{base}/posts.json` and `{base}/posts/{n}.json`. They are rebuilt on every publish. Do not edit them.",
          "- To post, add one new page in the folder and publish."
        ].join("\n")
      }
    ]
  }
});
