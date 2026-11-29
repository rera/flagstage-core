import { describe, expect, it } from "vitest";

import { PluginBuild } from "../build";
import "../index";

const article = (n: number, ld: Record<string, unknown>) =>
  `<!doctype html><html><head><title>Story ${n}</title><script type="application/ld+json">${JSON.stringify(
    {
      "@type": "NewsArticle",
      headline: `Story ${n}`,
      datePublished: `2024-01-0${n}`,
      ...ld
    }
  )}</script></head><body></body></html>`;

describe("field-aware item rows in a list page", () => {
  it("lets a listing template use typed fields and conditionals beside the older placeholders", () => {
    const template = `<!doctype html><title>{{pageTitle}}</title><h1>{{title}}</h1>
<!--#listing item -->
<li><a href="{{url}}">{{headline}}</a>{{#if author}} by {{author}}{{/if}} ({{category}}){{#if image}} <img src="{{image}}" alt="{{image.alt}}">{{/if}} {{title}} {{path}}</li>
<!--#listing /item -->`;
    const pb = PluginBuild.create({
      configText: JSON.stringify({
        version: 1,
        plugins: {
          pagination: {
            enabled: true,
            settings: { groups: [{ id: "news", title: "News", match: "all", base: "/news" }] }
          }
        }
      }),
      readFile: (path) => (path === "_templates/listing.html" ? template : null)
    });
    pb?.page(
      "s1.html",
      article(1, {
        author: "Ada",
        articleSection: "News",
        image: { url: "/a.jpg", caption: "Alt A" }
      })
    );
    pb?.page("s2.html", article(2, {}));
    const out = new Map((pb?.finish() ?? []).map((file) => [file.path, String(file.body)]));
    const list = out.get("news/index.html") ?? "";
    expect(list).toContain('<li><a href="/s2.html">Story 2</a> () News /news</li>');
    expect(list).toContain(
      '<li><a href="/s1.html">Story 1</a> by Ada (News) <img src="/a.jpg" alt="Alt A"> News /news</li>'
    );
  });
});
