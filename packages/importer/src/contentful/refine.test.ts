import { describe, expect, it } from "vitest";

import { candidatesOf, type DataObject } from "./data";
import type { Sample } from "./derive";
import { refineTemplate } from "./refine";
import { renderTemplate } from "./template";

const origin = "https://site.test";

function refine(html: string, data: DataObject): string {
  const sample: Sample = { url: `${origin}/x`, html, data, candidates: candidatesOf(data) };
  return refineTemplate(html, sample, origin);
}

describe("refining a derived template", () => {
  it("reads a link's address from the field it was copied from", () => {
    const out = refine('<a href="https://example.org/go?a=1&amp;b=2">{{cf.cta.label}}</a>', {
      cta: { label: "Go", link: "https://example.org/go?a=1&b=2" }
    });
    expect(out).toBe('<a href="{{cf.cta.link|href}}">{{cf.cta.label}}</a>');
    expect(renderTemplate(out, { cta: { label: "Go", link: "javascript:alert(1)" } })).toBe(
      '<a href="#">Go</a>'
    );
  });

  it("quotes an unquoted attribute that holds a placeholder, so a value cannot add attributes", () => {
    const out = refine(
      "<a class=more href=/partners/acme>Acme</a><img alt={{cf.caption}} src=/a.jpg>",
      {
        partner: "/partners/acme",
        caption: "Acme"
      }
    );
    expect(out).toBe(
      '<a class=more href="{{cf.partner|href}}">Acme</a><img alt="{{cf.caption}}" src=/a.jpg>'
    );
    expect(
      renderTemplate(out, {
        partner: "/p onfocus=alert(1) autofocus",
        caption: "x onerror=alert(1)"
      })
    ).toBe(
      '<a class=more href="/p onfocus=alert(1) autofocus">Acme</a><img alt="x onerror=alert(1)" src=/a.jpg>'
    );
  });

  it("matches a same-site address written with or without the origin", () => {
    const data = { lead: { title: "A story", url: "/articles/a-story" } };
    expect(refine('<a href="/articles/a-story/">x</a>', data)).toBe(
      '<a href="{{cf.lead.url|href}}">x</a>'
    );
    expect(refine(`<a href="${origin}/articles/a-story">x</a>`, data)).toBe(
      '<a href="{{cf.lead.url|href}}">x</a>'
    );
    expect(refine('<a href="/articles/other">x</a>', data)).toBe('<a href="/articles/other">x</a>');
  });

  it("leaves the page's own address alone", () => {
    expect(refine('<link rel="canonical" href="/x">', { url: "/x" })).toBe(
      '<link rel="canonical" href="/x">'
    );
  });

  it("keeps a taxonomy slug in step with the bound field", () => {
    const out = refine('<p><a href="https://site.test/topics/short-game">{{cf.section}}</a></p>', {
      section: "Short Game"
    });
    expect(out).toContain('href="https://site.test/topics/{{cf.section|slug}}"');
    expect(renderTemplate(out, { section: "Equipment" })).toContain("/topics/equipment");
  });

  it("reads an image address in JSON-LD from the entry's image", () => {
    const image = {
      src: "/assets/a.jpg",
      alt: "",
      title: "",
      description: "",
      width: 1,
      height: 1,
      remote: "https://images.example.test/space/asset9/x/hero.jpg",
      assetId: "asset9"
    };
    const out = refine(
      '<script type="application/ld+json">{"headline":"{{cf.title|json}}","image":"https://images.example.test/space/asset9/x/hero.jpg?w=1200"}</script>',
      { title: "T", image }
    );
    expect(out).toContain('"image":"{{cf.image.remote|json}}"');
    const page = renderTemplate(out, {
      title: "T",
      image: { ...image, remote: "https://images.example.test/space/asset7/y/other.jpg" }
    });
    expect(JSON.parse(/<script[^>]*>([\s\S]*)<\/script>/.exec(page)?.[1] ?? "{}")).toEqual({
      headline: "T",
      image: "https://images.example.test/space/asset7/y/other.jpg"
    });
  });

  it("drops an element that holds only one field when the field is empty", () => {
    const html = '<h1>{{cf.title}}</h1><p class="dek">{{cf.summary}}</p><p>By {{cf.author}}</p>';
    const out = refine(html, { title: "T", summary: "S", author: "A" });
    expect(out).toBe(
      '<h1>{{cf.title}}</h1><!--cf:if summary--><p class="dek">{{cf.summary}}</p><!--cf:end--><p>By {{cf.author}}</p>'
    );
    expect(renderTemplate(out, { title: "T" })).toBe("<h1>T</h1><p>By </p>");
  });

  it("drops a list with its heading when the list is empty, and not when the section holds more", () => {
    const html =
      '<section class="a"><h2>Related</h2><ul><!--cf:each related--><li>{{cf.item.title}}</li><!--cf:end--></ul></section>' +
      '<section class="b"><h2>More</h2><p>Some words</p><ul><!--cf:each more--><li>{{cf.item.title}}</li><!--cf:end--></ul></section>';
    const out = refine(html, { related: [{ title: "x" }], more: [{ title: "y" }] });
    expect(out).toContain('<!--cf:if related--><section class="a">');
    expect(out).toContain('<section class="b"><h2>More</h2><p>Some words</p><!--cf:if more--><ul>');
    expect(renderTemplate(out, { more: [] })).toBe(
      '<section class="b"><h2>More</h2><p>Some words</p></section>'
    );
  });

  it("is a no-op the second time", () => {
    const html =
      "<h1>{{cf.title}}</h1><p>{{cf.summary}}</p><section><h2>Related</h2><ul><!--cf:each related--><li>{{cf.item.title}}</li><!--cf:end--></ul></section>";
    const data = { title: "T", summary: "S", related: [{ title: "x" }] };
    const once = refine(html, data);
    expect(refine(once, data)).toBe(once);
  });

  it("does not wrap an element inside a repeated row", () => {
    const html = "<!--cf:each tags--><p>{{cf.item.label}}</p><!--cf:end-->";
    expect(refine(html, { tags: [{ label: "a" }] })).toBe(html);
  });
});
