import { describe, expect, it } from "vitest";

import type { DataObject } from "./data";
import { fallbackTemplate, renderTemplate, unboundPaths } from "./template";
import { parseContentfulConfig } from "./config";
import { CONTENT_TYPES } from "./fixtures";
import { analyzeType } from "./model";

const data: DataObject = {
  title: 'Tom & "Jerry" <b>',
  date: { iso: "2026-03-09T12:00:00.000Z" },
  body: { html: "<p>Hello</p>", text: "Hello" },
  image: {
    src: "/assets/a.jpg",
    alt: "An image",
    title: "t",
    description: "d",
    width: 10,
    height: 10,
    remote: "https://x/a.jpg",
    assetId: "a"
  },
  author: { name: "Maria" },
  tags: [{ label: "Garden Tips" }, { label: "News" }],
  words: ["a", "b"]
};

describe("template language", () => {
  it("escapes text and leaves marked HTML alone", () => {
    expect(renderTemplate("<h1>{{cf.title}}</h1>{{{cf.body}}}", data)).toBe(
      "<h1>Tom &amp; &quot;Jerry&quot; &lt;b&gt;</h1><p>Hello</p>"
    );
    expect(renderTemplate('<meta content="{{cf.title}}">', data)).toBe(
      '<meta content="Tom &amp; &quot;Jerry&quot; &lt;b&gt;">'
    );
  });

  it("escapes a plain text value in a raw placeholder, such as a Text body", () => {
    expect(renderTemplate("{{{cf.body}}}", { body: "<img src=x onerror=alert(1)> & more" })).toBe(
      "&lt;img src=x onerror=alert(1)&gt; &amp; more"
    );
  });

  it("does not run a value that looks like a placeholder", () => {
    expect(renderTemplate("{{cf.title}}", { title: "{{cf.secret}}", secret: "no" })).toBe(
      "{{cf.secret}}"
    );
  });

  it("formats dates", () => {
    expect(
      renderTemplate(
        "{{cf.date}}|{{cf.date|date:long}}|{{cf.date|date:medium}}|{{cf.date|date:short}}",
        data
      )
    ).toBe("March 9, 2026|March 9, 2026|Mar 9, 2026|3/9/2026");
    expect(renderTemplate("{{cf.date|date:iso}} {{cf.date|date:ymd}}", data)).toBe(
      "2026-03-09T12:00:00.000Z 2026-03-09"
    );
  });

  it("reads nested values, assets, and joins lists", () => {
    expect(
      renderTemplate(
        "{{cf.author.name}} {{cf.image.src}} {{cf.image.alt}} {{cf.tags.label}} {{cf.words}}",
        data
      )
    ).toBe("Maria /assets/a.jpg An image Garden Tips, News a, b");
    expect(renderTemplate("{{cf.missing}}|{{cf.author.missing}}", data)).toBe("|");
  });

  it("repeats rows and nests blocks", () => {
    expect(
      renderTemplate(
        '<ul><!--cf:each tags--><li><a href="/t/{{cf.item.label|slug}}">{{cf.item.label}}</a></li><!--cf:end--></ul>',
        data
      )
    ).toBe(
      '<ul><li><a href="/t/garden-tips">Garden Tips</a></li><li><a href="/t/news">News</a></li></ul>'
    );
    expect(renderTemplate("<!--cf:each words--><b>{{cf.item}}</b><!--cf:end-->", data)).toBe(
      "<b>a</b><b>b</b>"
    );
    expect(
      renderTemplate(
        "<!--cf:each tags--><!--cf:if item.label-->[{{cf.item.label}}]<!--cf:end--><!--cf:end-->",
        data
      )
    ).toBe("[Garden Tips][News]");
  });

  it("drops a block whose value is missing", () => {
    expect(renderTemplate("a<!--cf:if image-->{{cf.image.src}}<!--cf:end-->b", data)).toBe(
      "a/assets/a.jpgb"
    );
    expect(renderTemplate("a<!--cf:if nothing-->x<!--cf:end-->b", data)).toBe("ab");
    expect(renderTemplate("a<!--cf:each nothing-->x<!--cf:end-->b", data)).toBe("ab");
    expect(renderTemplate("a<!--cf:if image-->unclosed", data)).toBe("a<!--cf:if image-->unclosed");
  });

  it("picks a branch with else and unless", () => {
    expect(renderTemplate("<!--cf:if image-->a<!--cf:else-->b<!--cf:end-->", data)).toBe("a");
    expect(renderTemplate("<!--cf:if nothing-->a<!--cf:else-->b<!--cf:end-->", data)).toBe("b");
    expect(renderTemplate("<!--cf:unless nothing-->a<!--cf:end-->", data)).toBe("a");
    expect(renderTemplate("<!--cf:unless image-->a<!--cf:else-->b<!--cf:end-->", data)).toBe("b");
    expect(renderTemplate("<!--cf:each nothing-->x<!--cf:else-->none<!--cf:end-->", data)).toBe(
      "none"
    );
    expect(
      renderTemplate(
        "<!--cf:if image--><!--cf:if nothing-->1<!--cf:else-->2<!--cf:end--><!--cf:else-->3<!--cf:end-->",
        data
      )
    ).toBe("2");
  });

  it("leaves a stray else or end as text", () => {
    expect(renderTemplate("a<!--cf:else-->b<!--cf:end-->c", data)).toBe(
      "a<!--cf:else-->b<!--cf:end-->c"
    );
    expect(renderTemplate("<!--cf:if image-->a<!--cf:else-->b", data)).toBe(
      "<!--cf:if image-->a<!--cf:else-->b"
    );
  });

  it("names the item, limits rows, and numbers them", () => {
    expect(
      renderTemplate(
        "<!--cf:each tags as tag limit=1-->{{cf.tag.label}}/{{cf.loop.index}} of {{cf.loop.count}}<!--cf:end-->",
        data
      )
    ).toBe("Garden Tips/1 of 1");
    expect(
      renderTemplate(
        "<!--cf:each tags--><!--cf:if loop.first-->first <!--cf:end-->{{cf.loop.index}}<!--cf:unless loop.last-->, <!--cf:end--><!--cf:end-->",
        data
      )
    ).toBe("first 1, 2");
    expect(
      renderTemplate(
        "<!--cf:each tags as tag--><!--cf:each words as word-->{{cf.tag.label}}{{cf.word}}{{cf.loop.index}} <!--cf:end--><!--cf:end-->",
        data
      )
    ).toBe("Garden Tipsa1 Garden Tipsb2 Newsa1 Newsb2 ");
  });

  it("only lets safe addresses into a link", () => {
    const links: DataObject = {
      a: "https://example.com/x?y=1&z=2",
      b: "javascript:alert(1)",
      c: "/stories",
      d: 'https://example.com/"onmouseover="x'
    };
    expect(renderTemplate('<a href="{{cf.a|href}}">', links)).toBe(
      '<a href="https://example.com/x?y=1&amp;z=2">'
    );
    expect(renderTemplate('<a href="{{cf.b|href}}">', links)).toBe('<a href="#">');
    expect(renderTemplate('<a href="{{cf.c|href}}">', links)).toBe('<a href="/stories">');
    expect(renderTemplate('<a href="{{cf.d|href}}">', links)).not.toContain('"onmouseover');
  });

  it("lists the placeholders that have no value on a page", () => {
    const template =
      "{{cf.title}}{{cf.summary}}<!--cf:if image-->{{cf.image.src}}<!--cf:end--><!--cf:if nothing-->{{cf.gone}}<!--cf:end--><!--cf:each tags-->{{cf.item.nope}}<!--cf:end--><p>{{cf.author.role}}</p>";
    expect(unboundPaths(template, data)).toEqual(["author.role", "summary"]);
    expect(unboundPaths("{{cf.title}}", data)).toEqual([]);
  });

  it("writes JSON strings safe for a script tag", () => {
    expect(renderTemplate('{"h":"{{cf.title|json}}"}', data)).toBe(
      '{"h":"Tom & \\"Jerry\\" \\u003cb>"}'
    );
    expect(() => JSON.parse(renderTemplate('{"h":"{{cf.title|json}}"}', data))).not.toThrow();
  });

  it("lists plain fields and references in a plain page, and leaves each out when empty", () => {
    const config = parseContentfulConfig({ spaceId: "acmespace001" });
    const event = CONTENT_TYPES.find((type) => type.sys.id === "event");
    if (!event) throw new Error("fixture");
    const template = fallbackTemplate(analyzeType(event, config), "en");
    const full = renderTemplate(template, {
      title: "Open",
      venue: "Lakeside",
      endDate: { iso: "2026-05-17T00:00:00Z" },
      series: { title: "Regional Series" },
      seriesHtml: { html: "<aside>Regional Series</aside>", text: "" }
    });
    expect(full).toContain("<dt>venue</dt><dd>Lakeside</dd>");
    expect(full).toContain("<dt>endDate</dt><dd>May 17, 2026</dd>");
    expect(full).toContain(
      '<section class="cf-references"><h2>Series</h2><aside>Regional Series</aside></section>'
    );
    const bare = renderTemplate(template, { title: "Open" });
    expect(bare).not.toContain("<dt>");
    expect(bare).not.toContain("cf-references");
    expect(unboundPaths(template, { title: "Open" })).toEqual([]);
  });

  it("builds a plain page from a content type", () => {
    const config = parseContentfulConfig({ spaceId: "acmespace001" });
    const story = CONTENT_TYPES.find((type) => type.sys.id === "story");
    if (!story) throw new Error("fixture");
    const html = renderTemplate(fallbackTemplate(analyzeType(story, config), "en-US"), {
      ...data,
      summary: "A summary",
      title: "Hello"
    });
    expect(html).toContain("<h1>Hello</h1>");
    expect(html).toContain('<time datetime="2026-03-09T12:00:00.000Z">March 9, 2026</time>');
    expect(html).toContain('<img src="/assets/a.jpg" alt="An image" loading="lazy">');
    expect(html).toContain('"headline":"Hello"');
    expect(html).toContain("<p>Hello</p>");
    expect(html).toContain('<html lang="en-US">');
  });
});
