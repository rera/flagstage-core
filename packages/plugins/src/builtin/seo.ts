import { isHtmlPath, publicUrl } from "../facts";
import { registerPlugin } from "../registry";
import {
  PageSeoError,
  SEO_PLUGIN_ID,
  enhanceHtml,
  hostOf,
  readFacts,
  readPageSeo,
  robotsFile,
  seoSettingsSchema,
  setPageSeo,
  sitemapFiles,
  type PageSeo,
  type SeoFacts,
  type SeoSettings
} from "../seo";
import { canonicalOf } from "../seo/html";
import type { Claim, EdgeRule, GeneratedFile } from "../types";

export { SEO_PLUGIN_ID, type SeoFacts };

type Settings = SeoSettings;

function productionHosts(settings: Settings): string[] {
  const own = hostOf(settings.origin);
  return [
    ...new Set([...(own ? [own] : []), ...settings.productionHosts.map((h) => h.toLowerCase())])
  ];
}

function discoverOrigin(
  page: { path: string; html: string; url?: string },
  sourceUrl?: string
): Array<{ confidence: number; config: Record<string, unknown>; evidence: string; label: string }> {
  const claims = [];
  const depth = page.path
    .replace(/(?:^|\/)index\.html?$/i, "")
    .split("/")
    .filter(Boolean).length;
  if (depth > 1) return [];
  const canonical = canonicalOf(page.html);
  if (/^https?:\/\//i.test(canonical)) {
    try {
      const origin = new URL(canonical).origin;
      claims.push({
        confidence: 0.8,
        config: { origin },
        evidence: `${page.path} names ${origin} as its canonical address.`,
        label: "canonical"
      });
    } catch {
      // A canonical link that does not parse says nothing about the origin.
    }
  }
  if (page.path === "index.html" && sourceUrl) {
    try {
      const origin = new URL(sourceUrl).origin;
      claims.push({
        confidence: 0.6,
        config: { origin },
        evidence: `The site was imported from ${origin}.`,
        label: "source address"
      });
    } catch {
      // No usable source address.
    }
  }
  return claims;
}

/**
 * The home page's canonical origin, else the one most canonical links name,
 * else the address the site was imported from. One page that names another
 * site as canonical, such as a syndicated story, does not decide it.
 */
function chooseOrigin(claims: Claim[]): string | undefined {
  const origins = (list: Claim[]) =>
    list
      .map((claim) => claim.config?.origin)
      .filter((value): value is string => typeof value === "string");
  const canonical = claims.filter((claim) => claim.label === "canonical");
  const home = origins(canonical.filter((claim) => claim.page === "index.html"))[0];
  if (home) return home;
  const votes = new Map<string, number>();
  for (const origin of origins(canonical)) votes.set(origin, (votes.get(origin) ?? 0) + 1);
  let best: string | undefined;
  for (const [origin, count] of votes) if (count > (votes.get(best ?? "") ?? 0)) best = origin;
  return best ?? origins(claims)[0];
}

const PAGE_FIELDS = ["title", "description", "image", "canonical", "noindex"] as const;

function pagePath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const path = value.replace(/^\/+/, "");
  if (path === "" || path.includes("..") || !isHtmlPath(path)) return null;
  return path;
}

/**
 * SEO runs in core for every site: this entry gives a site its settings and
 * page, hands discovery the live address of an imported site, and gives the
 * editor tools for one page's tags. The work itself is in `../seo`, which an
 * import and a publish both use, so it does not depend on this entry being
 * registered or on a site having an entry in its plugin config.
 * `enabled: false` turns SEO off for a site.
 */
export const seoPlugin = registerPlugin({
  id: SEO_PLUGIN_ID,
  label: "SEO",
  description:
    "Titles, descriptions, Open Graph and Twitter tags, canonical links, structured data, sitemaps, robots.txt, and noindex on every host that is not the live site. On for every site.",
  version: "2",
  settings: seoSettingsSchema,
  defaultEnabled: true,
  hooks: {
    adminPage: {
      description:
        "Set the live address of the site, which is its primary domain. Search engines may index only that host. Every other host sends noindex. A page's own title, description, canonical, and robots tags override the defaults."
    },
    index: ({ path, html }, { settings }) =>
      isHtmlPath(path) ? readFacts(path, html, settings as Settings) : null,
    transform: (html, page, { settings }) =>
      enhanceHtml(html, page.path, settings as Settings, "publish"),
    generate: ({ settings, index, readFile }) => {
      const value = settings as Settings;
      const files: GeneratedFile[] = [];
      const sitemaps = value.origin
        ? sitemapFiles(index, value, Date.now())
        : { files: [], extra: [] };
      const says = value.origin !== "" || value.disallow.length > 0 || value.robots.length > 0;
      if (says && readFile("robots.txt") === null) files.push(robotsFile(value, sitemaps.extra));
      files.push(...sitemaps.files);
      return files;
    },
    edge: ({ settings }): EdgeRule[] => {
      const value = settings as Settings;
      const hosts = productionHosts(value);
      if (!value.noindexOtherHosts || hosts.length === 0) return [];
      return [
        {
          kind: "response-header",
          name: "X-Robots-Tag",
          value: "noindex, nofollow",
          unlessHosts: hosts
        }
      ];
    },
    discover: (page, ctx) => discoverOrigin(page, ctx.sourceUrl),
    importHints(claims: Claim[], ctx) {
      const origin = chooseOrigin(claims);
      if (!origin) return null;
      const host = hostOf(origin);
      return {
        enabled: true,
        settings: {
          ...ctx.existing,
          origin,
          productionHosts: host ? [host] : []
        }
      };
    },
    agentTools: () => [
      {
        name: "get_page",
        description:
          "Read a page's title, description, share image, canonical address, and whether it is kept out of search, with the site's defaults filled in where the page says nothing.",
        input: {
          type: "object",
          properties: {
            path: { type: "string", description: "Page file, such as about/index.html." }
          },
          required: ["path"],
          additionalProperties: false
        },
        run: ({ input, settings, read }) => {
          const path = pagePath((input as { path?: unknown }).path);
          if (!path) return { body: null, error: "Give the path of an HTML page." };
          const html = read(path);
          if (html === null) return { body: null, error: `There is no page ${path}.` };
          return {
            body: { path, url: publicUrl(path), ...readPageSeo(html, path, settings as Settings) }
          };
        }
      },
      {
        name: "set_page",
        description:
          "Set a page's own SEO: title, description, image (share image), canonical, or noindex. These are tags in the page's head, so they override the site's defaults for that page only. An empty string removes a description, image, or canonical, and the default applies again.",
        input: {
          type: "object",
          properties: {
            path: { type: "string", description: "Page file, such as about/index.html." },
            title: { type: "string" },
            description: { type: "string" },
            image: { type: "string", description: "A path starting with / or an https address." },
            canonical: { type: "string", description: "An https address, or empty to remove." },
            noindex: {
              type: "boolean",
              description: "True keeps the page out of search and the sitemap."
            }
          },
          required: ["path"],
          additionalProperties: false
        },
        run: ({ input, settings, read, write }) => {
          const call = input as Record<string, unknown>;
          const path = pagePath(call.path);
          if (!path) return { body: null, error: "Give the path of an HTML page." };
          const html = read(path);
          if (html === null) return { body: null, error: `There is no page ${path}.` };
          const patch: PageSeo = {};
          for (const field of PAGE_FIELDS) {
            const value = call[field];
            if (value === undefined) continue;
            if (field === "noindex" ? typeof value !== "boolean" : typeof value !== "string") {
              return { body: null, error: `${field} has the wrong type.` };
            }
            Object.assign(patch, { [field]: value });
          }
          if (Object.keys(patch).length === 0) {
            return {
              body: null,
              error: "Give at least one of title, description, image, canonical, noindex."
            };
          }
          let next: string;
          try {
            next = setPageSeo(html, patch);
          } catch (error) {
            if (error instanceof PageSeoError) return { body: null, error: error.message };
            throw error;
          }
          if (next !== html) write(path, next);
          return {
            body: { path, ...readPageSeo(next, path, settings as Settings) },
            files: next !== html ? [path] : []
          };
        }
      }
    ],
    skills: () => [
      {
        slug: "seo",
        name: "SEO",
        description:
          "How titles, descriptions, sitemaps, canonical links, and structured data are handled on this site.",
        body: [
          "# SEO",
          "",
          "- Every page gets a title, a description, Open Graph and Twitter tags, a canonical link, and structured data when the site is published, from what the page already says. Do not write them into pages by hand to get the defaults.",
          "- sitemap.xml and robots.txt are built at publish. Change robots.txt in the SEO settings, or add a robots.txt file to the site to replace it.",
          "- To set one page's own title, description, share image, or canonical, use the seo_set_page tool. A tag a page has is never changed by the defaults.",
          '- To keep a page out of search, add `<meta name="robots" content="noindex">` or use seo_set_page with noindex. The sitemap leaves it out.',
          "- The live address in the SEO settings is the site's primary domain. Every other host sends noindex."
        ].join("\n")
      }
    ]
  }
});
