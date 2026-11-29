import { describe, expect, it } from "vitest";

import type { DataObject } from "./data";
import { fallbackTemplate, renderTemplate } from "./template";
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
  tags: [{ label: "Golf Tips" }, { label: "News" }],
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
    ).toBe("Maria /assets/a.jpg An image Golf Tips, News a, b");
    expect(renderTemplate("{{cf.missing}}|{{cf.author.missing}}", data)).toBe("|");
  });

  it("repeats rows and nests blocks", () => {
    expect(
      renderTemplate(
        '<ul><!--cf:each tags--><li><a href="/t/{{cf.item.label|slug}}">{{cf.item.label}}</a></li><!--cf:end--></ul>',
        data
      )
    ).toBe(
      '<ul><li><a href="/t/golf-tips">Golf Tips</a></li><li><a href="/t/news">News</a></li></ul>'
    );
    expect(renderTemplate("<!--cf:each words--><b>{{cf.item}}</b><!--cf:end-->", data)).toBe(
      "<b>a</b><b>b</b>"
    );
    expect(
      renderTemplate(
        "<!--cf:each tags--><!--cf:if item.label-->[{{cf.item.label}}]<!--cf:end--><!--cf:end-->",
        data
      )
    ).toBe("[Golf Tips][News]");
  });

  it("drops a block whose value is missing", () => {
    expect(renderTemplate("a<!--cf:if image-->{{cf.image.src}}<!--cf:end-->b", data)).toBe(
      "a/assets/a.jpgb"
    );
    expect(renderTemplate("a<!--cf:if nothing-->x<!--cf:end-->b", data)).toBe("ab");
    expect(renderTemplate("a<!--cf:each nothing-->x<!--cf:end-->b", data)).toBe("ab");
    expect(renderTemplate("a<!--cf:if image-->unclosed", data)).toBe("a<!--cf:if image-->unclosed");
  });

  it("writes JSON strings safe for a script tag", () => {
    expect(renderTemplate('{"h":"{{cf.title|json}}"}', data)).toBe(
      '{"h":"Tom & \\"Jerry\\" \\u003cb>"}'
    );
    expect(() => JSON.parse(renderTemplate('{"h":"{{cf.title|json}}"}', data))).not.toThrow();
  });

  it("builds a plain page from a content type", () => {
    const config = parseContentfulConfig({ spaceId: "56u5qdsjym8c" });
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
