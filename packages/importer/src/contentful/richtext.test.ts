import { describe, expect, it } from "vitest";

import { AreaCollector } from "./areas";
import { AssetPlan } from "./assets";
import { clearEmbedRenderers, registerEmbedRenderer } from "./embeds";
import type { RenderEnv } from "./env";
import { ContentGraph } from "./graph";
import { analyzeModel } from "./model";
import { PageIndex } from "./pages";
import { parseContentfulConfig } from "./config";
import { renderRichText, richTextToText } from "./richtext";
import { buildSpace, CONTENT_TYPES, LOCALES, FIXTURE_CONTENT_TYPES } from "./fixtures";
import type { RichTextDocument, RichTextNode } from "./types";

function envFor() {
  const space = buildSpace({ stories: 4 });
  const config = parseContentfulConfig({
    spaceId: "acmespace001",
    contentTypes: FIXTURE_CONTENT_TYPES
  });
  const model = analyzeModel(CONTENT_TYPES, config);
  const graph = new ContentGraph(LOCALES, undefined);
  for (const entry of space.entries) graph.addEntry(entry);
  for (const asset of space.assets) graph.addAsset(asset);
  const pages = new PageIndex(graph, model, config, "https://www.example.com");
  pages.assign(new Map([["story", ["story0001", "story0002"]]]));
  const env: RenderEnv = {
    graph,
    model,
    pages,
    assets: new AssetPlan(graph, "rehost"),
    areas: new AreaCollector(),
    notes: [],
    page: { id: "story0001", path: "/story/x", type: "story" },
    stack: []
  };
  return env;
}

const text = (value: string, marks: string[] = []): RichTextNode => ({
  nodeType: "text",
  value,
  marks: marks.map((type) => ({ type })),
  data: {}
});
const node = (
  nodeType: string,
  content: RichTextNode[] = [],
  data: Record<string, unknown> = {}
): RichTextNode => ({
  nodeType,
  data,
  content
});
const doc = (...content: RichTextNode[]): RichTextDocument => ({
  nodeType: "document",
  data: {},
  content
});
const target = (linkType: string, id: string) => ({
  target: { sys: { type: "Link", linkType, id } }
});

describe("rich text", () => {
  it("renders blocks, lists, marks, and escapes text", () => {
    const html = renderRichText(
      doc(
        node("heading-1", [text("A & B <script>")]),
        node("paragraph", [
          text("one"),
          text(" two", ["bold", "italic"]),
          text("\nthree", ["code"])
        ]),
        node("ordered-list", [node("list-item", [node("paragraph", [text("x")])])]),
        node("hr"),
        node("paragraph", [text("")])
      ),
      envFor()
    );
    expect(html).toBe(
      "<h1>A &amp; B &lt;script&gt;</h1>" +
        "<p>one<em><strong> two</strong></em><code><br>three</code></p>" +
        "<ol><li><p>x</p></li></ol><hr>"
    );
  });

  it("only links to web, mail, phone, and site addresses", () => {
    const link = (uri: string) =>
      renderRichText(doc(node("paragraph", [node("hyperlink", [text("go")], { uri })])), envFor());
    expect(link("https://example.com/a?b=1&c=2")).toContain(
      'href="https://example.com/a?b=1&amp;c=2"'
    );
    expect(link("mailto:a@example.com")).toContain('href="mailto:a@example.com"');
    expect(link("javascript:alert(1)")).toContain('href="#"');
    expect(link("data:text/html;base64,AAA")).toContain('href="#"');
  });

  it("links to an imported page, a page outside the import, and drops a link it cannot resolve", () => {
    const env = envFor();
    const html = renderRichText(
      doc(
        node("paragraph", [
          node("entry-hyperlink", [text("in")], target("Entry", "story0002")),
          node("entry-hyperlink", [text("out")], target("Entry", "story0003")),
          node("entry-hyperlink", [text("gone")], target("Entry", "missing"))
        ])
      ),
      env
    );
    expect(html).toContain('<a href="/story/inside-the-acme-open-setup-2">in</a>');
    expect(html).toContain(
      '<a href="https://www.example.com/story/how-to-read-soil-like-a-head-gardener-3">out</a>'
    );
    expect(html).toContain(">gone</p>".replace(">", ""));
    expect(env.notes.some((note) => note.kind === "unresolved-link")).toBe(true);
  });

  it("renders embedded assets by kind", () => {
    const env = envFor();
    const html = renderRichText(
      doc(
        node("embedded-asset-block", [], target("Asset", "asset001")),
        node("embedded-asset-block", [], target("Asset", "assetPdf")),
        node("embedded-asset-block", [], target("Asset", "assetEmbargo"))
      ),
      env
    );
    expect(html).toContain(
      '<img src="/assets/contentful/asset001/hero-1.jpg" alt="Gardeners in the garden, view 1" width="1600" height="900" loading="lazy">'
    );
    expect(html).toContain(
      '<a href="/assets/contentful/assetPdf/partner-guide.pdf">Partner guide</a>'
    );
    expect(html).not.toContain("embargo");
    expect(env.assets.notes).toEqual([
      { id: "assetEmbargo", reason: "The asset is embargoed, so it was not imported." }
    ]);
    expect(env.assets.list().map((asset) => asset.id)).toEqual(["asset001", "assetPdf"]);
  });

  it("renders embedded entries by what the content model shows", () => {
    const env = envFor();
    const embed = (id: string) =>
      renderRichText(doc(node("embedded-entry-block", [], target("Entry", id))), env);
    expect(embed("quote1")).toBe(
      "<blockquote><p>You never really master the short game. You just keep it close.</p><footer>Maria Delgado</footer></blockquote>"
    );
    expect(embed("table1")).toContain("<thead><tr><th>Entrant</th>");
    expect(embed("promoStory")).toContain(
      '<a href="https://magazine.example.com/subscribe">Subscribe</a>'
    );
    expect(embed("story0002")).toContain('class="cf-link-card"');
    expect(embed("story0002")).not.toContain("full report");
    const widget = embed("specialistPromo1");
    expect(widget).toContain('data-flagstage-area="promo:specialistPromo1"');
    expect(widget).toContain("specialist-77");
    expect(embed("social1")).toContain('data-flagstage-kind="consent-script"');
    expect(
      env.areas
        .list()
        .map((area) => area.kind)
        .sort()
    ).toEqual(["consent-script", "promo"]);
  });

  it("lets a registered renderer take over a content type", () => {
    registerEmbedRenderer("pullQuote", (entry) => `<q>${String(entry.fields.quote)}</q>`);
    try {
      const html = renderRichText(
        doc(node("embedded-entry-block", [], target("Entry", "quote1"))),
        envFor()
      );
      expect(html).toBe("<q>You never really master the short game. You just keep it close.</q>");
    } finally {
      clearEmbedRenderers();
    }
  });

  it("stops an embed that contains itself", () => {
    const env = envFor();
    registerEmbedRenderer("pullQuote", (entry, inner) =>
      renderRichText(doc(node("embedded-entry-block", [], target("Entry", entry.id))), inner)
    );
    try {
      const html = renderRichText(
        doc(node("embedded-entry-block", [], target("Entry", "quote1"))),
        env
      );
      expect(html).toBe("");
      expect(env.notes.some((note) => /nested too deeply or loops/.test(note.detail))).toBe(true);
    } finally {
      clearEmbedRenderers();
    }
  });

  it("gives the plain text of a document", () => {
    expect(
      richTextToText(
        doc(
          node("paragraph", [text("Hello "), text("world", ["bold"])]),
          node("paragraph", [text("Next")])
        )
      )
    ).toBe("Hello world Next");
  });
});
