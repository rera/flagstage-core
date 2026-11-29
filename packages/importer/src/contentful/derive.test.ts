import { describe, expect, it } from "vitest";

import { candidatesOf, type DataObject } from "./data";
import { deriveTemplate, type Sample } from "./derive";
import { applyEdits, parseHtml, decodeEntities, elements, visibleText } from "./html";
import { renderTemplate } from "./template";

function page(options: {
  title: string;
  dek: string;
  author: string;
  tags: string[];
  nav?: string;
  body: string;
  extra?: string;
}): string {
  return `<!doctype html><html><head><title>${options.title} | Site</title>
<meta name="description" content="${options.dek}"></head>
<body><nav><a href="/gardening">Gardening</a><a href="/news">${options.nav ?? "News"}</a></nav>
<article><h1 class="t">${options.title}</h1><p class="dek">${options.dek}</p>
<span class="by">By ${options.author}</span>
<div class="body">${options.body}</div>
<ul class="tags">${options.tags.map((tag) => `<li><a href="/tags/${tag.toLowerCase()}">${tag}</a></li>`).join("")}</ul>
${options.extra ?? ""}</article><footer>Copyright Site</footer></body></html>`;
}

function sample(
  fields: { title: string; dek: string; author: string; tags: string[]; body: string },
  extra = ""
): Sample {
  const data: DataObject = {
    title: fields.title,
    summary: fields.dek,
    author: { name: fields.author },
    tags: fields.tags.map((label) => ({ label })),
    body: { html: "", text: fields.body }
  };
  return {
    url: `https://site.test/${fields.title}`,
    html: page({ ...fields, body: `<p>${fields.body}</p>`, extra }),
    data,
    candidates: candidatesOf(data)
  };
}

const options = {
  bodyPath: "body",
  looksLikePage: (path: string) => path.startsWith("/story/"),
  selfPaths: () => "/story/self",
  origin: "https://site.test"
};

const one = {
  title: "Alpha story about pruning",
  dek: "A short summary of the alpha story.",
  author: "Maria Delgado",
  tags: ["Gardening", "Pruning"],
  body: "Alpha body text that is long enough to be found as one block by the matcher."
};
const two = {
  title: "Bravo story about driving",
  dek: "A different summary for the bravo story.",
  author: "Tom Whitaker",
  tags: ["Driving"],
  body: "Bravo body text that is also long enough to be found as one block by the matcher."
};
const three = {
  title: "Charlie story about chipping",
  dek: "Another summary for the charlie story.",
  author: "Aisha Brooks",
  tags: ["Chipping", "News"],
  body: "Charlie body text that is again long enough to be found as one block by the matcher."
};

describe("template derivation", () => {
  it("binds values found in the page and keeps the rest of the markup", () => {
    const derived = deriveTemplate([sample(one), sample(two), sample(three)], options);
    expect(derived).not.toBeNull();
    const html = derived?.html ?? "";
    expect(html).toContain("<title>{{cf.title}} | Site</title>");
    expect(html).toContain('<meta name="description" content="{{cf.summary}}">');
    expect(html).toContain('<h1 class="t">{{cf.title}}</h1>');
    expect(html).toContain('<p class="dek">{{cf.summary}}</p>');
    expect(html).toContain("By {{cf.author.name}}");
    expect(html).toContain('<div class="body">{{{cf.body}}}</div>');
    expect(html).toContain("<footer>Copyright Site</footer>");
    expect(derived?.confidence).toBe("high");
  });

  it("repeats list rows and rewrites the archive link from the label", () => {
    const derived = deriveTemplate([sample(one), sample(two), sample(three)], options);
    expect(derived?.html).toMatch(
      /<ul class="tags"><!--cf:each tags--><li><a href="\/tags\/\{\{cf\.item\.label\|slug\}\}">\{\{cf\.item\.label\}\}<\/a><\/li><!--cf:end--><\/ul>/
    );
    const out = renderTemplate(derived?.html ?? "", {
      title: "New",
      summary: "S",
      author: { name: "A" },
      body: { html: "<p>x</p>", text: "x" },
      tags: [{ label: "One Two" }, { label: "Three" }]
    });
    expect(out).toContain(
      '<li><a href="/tags/one-two">One Two</a></li><li><a href="/tags/three">Three</a></li>'
    );
    expect(out).not.toContain("Pruning");
  });

  it("does not bind a value that only matches static text on one page", () => {
    const withNavTag = { ...one, tags: ["News"] };
    const derived = deriveTemplate([sample(withNavTag), sample(two), sample(three)], options);
    expect(derived?.html).toContain('<a href="/news">News</a></nav>');
  });

  it("replaces a block that differs between pages and is not an entry value", () => {
    const player = (id: string) => `<iframe src="https://video.test/embed/${id}"></iframe>`;
    const derived = deriveTemplate(
      [sample(one, player("aaa")), sample(two, player("bbb")), sample(three, player("ccc"))],
      options
    );
    expect(derived?.html).not.toContain("video.test");
    expect(derived?.html).toContain('data-flagstage-area="template:video"');
    expect(derived?.areas.map((area) => area.kind)).toEqual(["video"]);
  });

  it("replaces a list of links to other pages", () => {
    const links = (n: number) =>
      `<ul class="more">${[1, 2, 3, 4].map((i) => `<li><a href="/story/x-${n}-${i}">Story ${n} ${i}</a></li>`).join("")}</ul>`;
    const derived = deriveTemplate(
      [sample(one, links(1)), sample(two, links(2)), sample(three, links(3))],
      options
    );
    expect(derived?.html).not.toContain("/story/x-");
    expect(derived?.areas.map((area) => area.kind)).toEqual(["related"]);
  });

  it("gives up when no value of the entry is on the page", () => {
    const unrelated: Sample = {
      url: "https://site.test/x",
      html: "<html><body><h1>Something else</h1></body></html>",
      data: { title: "Not on the page" },
      candidates: candidatesOf({ title: "Not on the page" })
    };
    expect(deriveTemplate([unrelated], options)).toBeNull();
    expect(deriveTemplate([], options)).toBeNull();
  });

  it("says when it had only one page to look at", () => {
    const derived = deriveTemplate([sample(one)], options);
    expect(derived?.samples).toBe(1);
    expect(derived?.notes[0]).toMatch(/Only one page/);
  });
});

describe("HTML reader", () => {
  it("records spans so markup can be edited in place", () => {
    const html =
      '<p class="a">one &amp; two</p><img src=x alt="y"><!-- c --><script>if (a<b) {}</script>';
    const doc = parseHtml(html);
    const [p, img, script] = elements(doc.root);
    expect(p?.tag).toBe("p");
    expect(visibleText(p as never)).toBe("one & two");
    expect(img?.attrs.map((item) => item.name)).toEqual(["src", "alt"]);
    expect(script?.children[0]).toMatchObject({ kind: "text" });
    const edited = applyEdits(html, [
      { start: p?.openEnd ?? 0, end: p?.closeStart ?? 0, text: "X" }
    ]);
    expect(edited.startsWith('<p class="a">X</p><img')).toBe(true);
    expect(() =>
      applyEdits(html, [
        { start: 0, end: 5, text: "" },
        { start: 3, end: 8, text: "" }
      ])
    ).toThrow();
  });

  it("closes implied end tags", () => {
    const doc = parseHtml("<ul><li>a<li>b</ul><p>x<p>y<div>z</div>");
    const tags = elements(doc.root).map((el) => el.tag);
    expect(tags).toEqual(["ul", "li", "li", "p", "p", "div"]);
    expect(decodeEntities("&#65;&#x42;&hellip;&unknown;")).toBe("AB\u2026&unknown;");
  });
});

void applyEdits;
