import { describe, expect, it } from "vitest";

import { extractPageFacts } from "./facts";
import { TemplateError, factsContext, renderFields } from "./fields";

const ARTICLE = `<!doctype html><html><head><title>t</title>
<script type="application/ld+json">${JSON.stringify({
  "@context": "https://schema.org",
  "@type": "NewsArticle",
  headline: "Short <game> & more",
  datePublished: "2026-03-01",
  author: [
    { "@type": "Person", name: "Ada Park" },
    { "@type": "Person", name: "Bo Lee" }
  ],
  articleSection: ["News", "Instruction"],
  keywords: "putting, chipping",
  isPartOf: { "@type": "CreativeWorkSeries", name: "Short game school" },
  image: {
    "@type": "ImageObject",
    url: "/img/a.jpg",
    caption: "A chip shot",
    width: 1200,
    height: "630"
  }
})}</script></head><body></body></html>`;

describe("renderFields", () => {
  it("fills typed fields and escapes them", () => {
    const facts = extractPageFacts("news/a.html", ARTICLE);
    const out = renderFields(
      '<a href="{{url}}">{{title}}</a> by {{author}} in {{category}} / {{series}}',
      factsContext(facts)
    );
    expect(out).toBe(
      '<a href="/news/a.html">Short &lt;game&gt; &amp; more</a> by Ada Park, Bo Lee in News / Short game school'
    );
  });

  it("reads image alt and size, and lists", () => {
    const context = factsContext(extractPageFacts("news/a.html", ARTICLE));
    expect(
      renderFields(
        '<img src="{{image}}" alt="{{image.alt}}" width="{{image.width}}" height="{{image.height}}">',
        context
      )
    ).toBe('<img src="/img/a.jpg" alt="A chip shot" width="1200" height="630">');
    expect(renderFields("{{#each tags}}[{{@index}}:{{this}}]{{/each}}", context)).toBe(
      "[0:putting][1:chipping]"
    );
    expect(renderFields("{{tags}}|{{taxonomy.category}}", context)).toBe(
      "putting, chipping|News, Instruction"
    );
  });

  it("branches on whether a field has a value", () => {
    const template =
      '{{#if image}}<img src="{{image}}">{{else}}no image{{/if}}{{#unless author}} (staff){{/unless}}';
    const bare = factsContext(extractPageFacts("a.html", "<title>x</title>"));
    expect(renderFields(template, bare)).toBe("no image (staff)");
    const full = factsContext(extractPageFacts("a.html", ARTICLE));
    expect(renderFields(template, full)).toBe('<img src="/img/a.jpg">');
  });

  it("treats zero sizes and empty lists as empty", () => {
    const bare = factsContext(extractPageFacts("a.html", "<title>x</title>"));
    expect(
      renderFields("{{#if image.width}}w{{/if}}{{#if tags}}t{{/if}}{{image.width}}", bare)
    ).toBe("");
  });

  it("nests blocks", () => {
    const out = renderFields(
      "{{#each list}}{{#if @first}}first:{{else}}then:{{/if}}{{name}};{{/each}}",
      { list: [{ name: "a" }, { name: "b" }] }
    );
    expect(out).toBe("first:a;then:b;");
  });

  it("does not read inherited properties", () => {
    expect(renderFields("{{constructor}}|{{__proto__.x}}", {})).toBe("|");
  });

  it("drops an unknown name, or keeps it when lenient", () => {
    expect(renderFields("a{{nope}}b", {})).toBe("ab");
    expect(renderFields("a{{nope}}b{{yes}}", { yes: "!" }, { lenient: true })).toBe("a{{nope}}b!");
  });

  it("leaves text that only looks like a tag", () => {
    expect(renderFields("{{ not a field }} {{{raw}}}", {})).toBe("{{ not a field }} {{{raw}}}");
  });

  it("rejects blocks that are not closed", () => {
    expect(() => renderFields("{{#if a}}x", {})).toThrow(TemplateError);
    expect(() => renderFields("x{{/if}}", {})).toThrow(TemplateError);
    expect(() => renderFields("{{#each a}}x{{/if}}", {})).toThrow(TemplateError);
    expect(() => renderFields("{{#if a}}x{{/unless}}", {})).toThrow(TemplateError);
    expect(() => renderFields("{{#unless a}}x{{/if}}", {})).toThrow(TemplateError);
    expect(() => renderFields("{{else}}", {})).toThrow(TemplateError);
  });
});

describe("the index record", () => {
  it("builds id, type, author, taxonomy, refs, and image from JSON-LD", () => {
    const facts = extractPageFacts("news/a.html", ARTICLE);
    expect(facts).toMatchObject({
      id: "news/a.html",
      type: "article",
      path: "news/a.html",
      title: "Short <game> & more",
      date: "2026-03-01",
      author: "Ada Park, Bo Lee",
      section: "News",
      tags: ["putting", "chipping"],
      taxonomy: {
        category: ["News", "Instruction"],
        series: ["Short game school"],
        tags: ["putting", "chipping"]
      },
      refs: [],
      image: "/img/a.jpg",
      imageAlt: "A chip shot",
      imageWidth: 1200,
      imageHeight: 630
    });
  });

  it("reads Open Graph and flagstage meta tags when there is no JSON-LD", () => {
    const html = `<html><head><title>Plain</title>
<meta property="og:type" content="video.other">
<meta name="author" content="Cy Moore">
<meta property="article:section" content="Video">
<meta property="article:tag" content="swing">
<meta property="og:image" content="/v.jpg">
<meta property="og:image:alt" content="A swing">
<meta property="og:image:width" content="640">
<meta name="flagstage:id" content="vid-9">
<meta name="flagstage:type" content="Video">
<meta name="flagstage:taxonomy:topic" content="Drills">
<meta name="flagstage:taxonomy:series" content="Swing school">
<meta name="flagstage:ref" content="vid-1">
<meta name="flagstage:ref" content="/news/a">
</head></html>`;
    expect(extractPageFacts("v.html", html)).toMatchObject({
      id: "vid-9",
      type: "video",
      author: "Cy Moore",
      taxonomy: {
        category: ["Video"],
        series: ["Swing school"],
        tags: ["swing"],
        topic: ["Drills"]
      },
      refs: ["vid-1", "/news/a"],
      image: "/v.jpg",
      imageAlt: "A swing",
      imageWidth: 640,
      imageHeight: 0
    });
  });

  it("does not put an active URL scheme from imported image metadata into templates", () => {
    const jsonLd = `<script type="application/ld+json">${JSON.stringify({
      "@type": "Article",
      image: "javascript:alert(document.domain)"
    })}</script>`;
    const openGraph = '<meta property="og:image" content="data:text/html,&lt;script&gt;">';
    expect(extractPageFacts("json.html", jsonLd).image).toBe("");
    expect(extractPageFacts("meta.html", openGraph).image).toBe("");
  });

  it("falls back to a page type, and keeps the old facts the same", () => {
    const facts = extractPageFacts("about/index.html", "<title>About</title>");
    expect(facts).toMatchObject({
      id: "about/index.html",
      type: "page",
      url: "/about/",
      title: "About",
      author: "",
      taxonomy: {},
      refs: [],
      image: "",
      imageWidth: 0
    });
  });
});
