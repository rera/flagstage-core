import { describe, expect, it } from "vitest";

import type { Candidate, DataObject } from "./data";
import { deriveTemplate, type Sample } from "./derive";
import { renderTemplate } from "./template";

const options = {
  bodyPath: undefined,
  looksLikePage: () => false,
  selfPaths: () => "",
  origin: "https://site.test"
};

function sample(html: string, data: DataObject, candidates: Candidate[]): Sample {
  return { url: "https://site.test/x", html, data, candidates };
}

const text = (path: string, value: string, item?: Candidate["item"]): Candidate => ({
  path,
  kind: "text",
  text: value,
  ...(item ? { item } : {})
});

describe("rows of a list", () => {
  it("reads a row's address through the href filter, so an entry's own url field cannot run script", () => {
    const html = `<html><body><main><h1>Partners</h1><ul class="partners"><li><a href="/go/first-partner">First partner name</a></li><li><a href="/go/second-partner">Second partner name</a></li></ul></main></body></html>`;
    const rows = [
      { title: "First partner name", url: "/go/first-partner" },
      { title: "Second partner name", url: "/go/second-partner" }
    ];
    const derived = deriveTemplate(
      [
        sample(html, { title: "Partners", partners: rows }, [
          text("title", "Partners"),
          ...rows.flatMap((row, index) => [
            text("item.title", row.title, { list: "partners", index }),
            text("item.url", row.url, { list: "partners", index })
          ])
        ])
      ],
      options
    );
    const out = renderTemplate(derived?.html ?? "", {
      title: "Partners",
      partners: [{ title: "Bad", url: "javascript:alert(1)" }]
    });
    expect(out).toContain('<a href="#">Bad</a>');
  });

  it("makes a block of sections that differ in markup, and keeps the markup of each", () => {
    const html = `<html><body><main><h1>Page title</h1><section class="cta"><h2>Join the club</h2><p>Sign up now</p></section><figure class="quote"><blockquote>Great place to play</blockquote><figcaption>Sam Reed</figcaption></figure><div class="faq"><h2>Questions about us</h2></div></main></body></html>`;
    const derived = deriveTemplate(
      [
        sample(html, { title: "Page title" }, [
          text("title", "Page title"),
          text("item.title", "Join the club", { list: "sections", index: 0 }),
          text("item.name", "Sam Reed", { list: "sections", index: 1 }),
          text("item.title", "Questions about us", { list: "sections", index: 2 })
        ])
      ],
      options
    );
    expect(derived?.html).toContain("{{{cf.sectionsHtml}}}");
    expect(derived?.html).not.toContain("Join the club");
    const rows = derived?.blocks[0]?.rows ?? [];
    expect(rows.map((row) => row.index)).toEqual([0, 1, 2]);
    expect(rows[0]?.html).toBe(
      '<section class="cta"><h2>Join the club</h2><p>Sign up now</p></section>'
    );
    expect(rows[1]?.html).toContain("<figcaption>Sam Reed</figcaption>");
  });

  it("treats a row that holds its own rows as an entry, so each row keeps its own inner list", () => {
    const strip = (title: string, items: string[]) =>
      `<section class="strip"><h2>${title}</h2><div class="row">${items
        .map((item) => `<div class="item"><a href="/x">${item}</a><p>About it</p></div>`)
        .join("")}</div></section>`;
    const html = `<html><body><main><h1>Home</h1>${strip("Top stories", ["First one", "Second one"])}${strip("Instruction", ["Third one", "Fourth one"])}</main></body></html>`;
    const derived = deriveTemplate(
      [
        sample(html, { title: "Home" }, [
          text("title", "Home"),
          text("item.title", "Top stories", { list: "strips", index: 0 }),
          text("item.title", "Instruction", { list: "strips", index: 1 })
        ])
      ],
      options
    );
    expect(derived?.html).toContain("{{{cf.stripsHtml}}}");
    expect(derived?.html).not.toContain("First one");
    expect(derived?.blocks[0]?.rows).toHaveLength(2);
  });

  it("does not take a plain table row for a row that holds rows", () => {
    const html = `<html><body><main><h1>People</h1><table><tbody><tr><td><b>Ann</b></td><td>Pro</td></tr><tr><td><b>Bo</b></td><td>Mentor</td></tr></tbody></table></main></body></html>`;
    const derived = deriveTemplate(
      [
        sample(html, { title: "People" }, [
          text("title", "People"),
          text("item.name", "Ann", { list: "people", index: 0 }),
          text("item.name", "Bo", { list: "people", index: 1 })
        ])
      ],
      options
    );
    expect(derived?.html).toContain("<!--cf:each people-->");
    expect(derived?.blocks).toEqual([]);
  });

  it("takes the rows that share a shape when a label also sits in the byline", () => {
    const html = `<html><body><main><h1>Story</h1><p class="eyebrow"><a href="/t/b">Beta</a></p><ul class="tags"><li><a href="/t/alpha">Alpha</a></li><li><a href="/t/b">Beta</a></li></ul></main></body></html>`;
    const derived = deriveTemplate(
      [
        sample(html, { title: "Story", section: "Beta" }, [
          text("title", "Story"),
          text("section", "Beta"),
          text("item.label", "Alpha", { list: "tags", index: 0 }),
          text("item.label", "Beta", { list: "tags", index: 1 })
        ])
      ],
      options
    );
    expect(derived?.html).toContain(
      '<ul class="tags"><!--cf:each tags--><li><a href="/t/{{cf.item.label|slug}}">{{cf.item.label}}</a></li><!--cf:end--></ul>'
    );
  });

  it("binds a second run of rows over the same entries, such as tabs and their panels", () => {
    const html = `<html><body><main><h1>Tabs</h1><ul class="nav"><li><a href="#a">Alpha</a></li><li><a href="#b">Beta</a></li></ul><div class="panels"><section><h3>Alpha</h3><p>First panel text</p></section><section><h3>Beta</h3><p>Second panel text</p></section></div></main></body></html>`;
    const derived = deriveTemplate(
      [
        sample(html, { title: "Tabs" }, [
          text("title", "Tabs"),
          text("item.title", "Alpha", { list: "tabs", index: 0 }),
          text("item.body", "First panel text", { list: "tabs", index: 0 }),
          text("item.title", "Beta", { list: "tabs", index: 1 }),
          text("item.body", "Second panel text", { list: "tabs", index: 1 })
        ])
      ],
      options
    );
    expect(derived?.html.match(/<!--cf:each tabs-->/g)).toHaveLength(2);
    expect(derived?.html).not.toContain("Second panel text");
  });

  it("does not bind a longer list that merely contains the same entries", () => {
    const html = `<html><body><main><h1>Hub</h1><ul class="picks"><li><a href="/a">Alpha</a></li><li><a href="/b">Beta</a></li></ul><ul class="latest"><li><a href="/a">Alpha</a></li><li><a href="/b">Beta</a></li><li><a href="/c">Gamma</a></li><li><a href="/d">Delta</a></li></ul></main></body></html>`;
    const derived = deriveTemplate(
      [
        sample(html, { title: "Hub" }, [
          text("title", "Hub"),
          text("item.title", "Alpha", { list: "picks", index: 0 }),
          text("item.title", "Beta", { list: "picks", index: 1 })
        ])
      ],
      options
    );
    expect(derived?.html.match(/<!--cf:each picks-->/g)).toHaveLength(1);
    expect(derived?.html).toContain("Gamma");
  });
});
