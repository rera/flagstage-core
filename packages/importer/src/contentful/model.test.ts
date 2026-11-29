import { describe, expect, it } from "vitest";

import { parseContentfulConfig } from "./config";
import { CONTENT_TYPES } from "./fixtures";
import { analyzeModel, kebab } from "./model";

const config = (contentTypes: Record<string, unknown> = {}) =>
  parseContentfulConfig({ spaceId: "acmespace001", contentTypes });

describe("content model analysis", () => {
  const model = analyzeModel(CONTENT_TYPES, config());
  const role = (id: string) => model.types.get(id)?.role;

  it("decides roles from the model, not from names it was told", () => {
    expect(role("story")).toBe("page");
    expect(role("page")).toBe("page");
    expect(role("customPage")).toBe("page");
    expect(role("storiesPage")).toBe("page");
    expect(role("event")).toBe("page");
    expect(role("person")).toBe("data");
    expect(role("tag")).toBe("data");
    expect(role("recommendedArticles")).toBe("data");
    expect(role("contentPromoBlock")).toBe("element");
    expect(role("siteAlert")).toBe("element");
    expect(model.types.get("story")?.reason).toMatch(/slug \(slug\) and a title \(title\)/);
  });

  it("finds the fields a page needs", () => {
    expect(model.types.get("story")?.fields).toEqual({
      slug: "slug",
      title: "title",
      summary: "summary",
      body: "body",
      image: "image",
      date: "publishDateOverride"
    });
    expect(model.types.get("page")?.fields).toMatchObject({
      slug: "slug",
      title: "headline",
      summary: "metaDescription",
      body: "content",
      image: "image"
    });
    expect(model.types.get("customPage")?.fields).toMatchObject({
      title: "pageTitle",
      summary: "pageDescription",
      image: "heroImage"
    });
  });

  it("reads references and what they may point at", () => {
    const refs = model.types.get("story")?.references ?? [];
    expect(refs.find((ref) => ref.fieldId === "tags")).toEqual({
      fieldId: "tags",
      kind: "entry",
      many: true,
      targets: ["tag"]
    });
    expect(refs.find((ref) => ref.fieldId === "image")).toMatchObject({
      kind: "asset",
      many: false
    });
  });

  it("imports every page type when none is listed, and only listed types once any is", () => {
    expect(model.included).toEqual([
      "customPage",
      "event",
      "page",
      "series",
      "storiesPage",
      "story"
    ]);
    const chosen = analyzeModel(
      CONTENT_TYPES,
      config({ story: {}, tag: { role: "data" }, page: { include: false }, nope: {} })
    );
    expect(chosen.included).toEqual(["story", "tag"]);
    expect(chosen.unknown).toEqual(["nope"]);
  });

  it("does not import a type set to skip, even when it is included", () => {
    const skipped = analyzeModel(
      CONTENT_TYPES,
      config({ story: { include: true, role: "skip" }, page: {} })
    );
    expect(skipped.included).toEqual(["page"]);
  });

  it("lets settings override the role, the fields, and the URL pattern", () => {
    const custom = analyzeModel(
      CONTENT_TYPES,
      config({
        person: { role: "page", urlPattern: "/people/{name}", fields: { title: "name" } },
        story: { fields: { title: "headline" } }
      })
    );
    expect(custom.types.get("person")).toMatchObject({
      role: "page",
      roleSource: "config",
      urlPattern: "/people/{name}"
    });
    expect(custom.types.get("story")?.fields.title).toBe("headline");
  });

  it("defaults a page type's URL pattern and warns", () => {
    expect(model.types.get("story")?.urlPattern).toBe("/story/{slug}");
    expect(model.types.get("customPage")?.urlPattern).toBe("/custom-page/{slug}");
    expect(model.types.get("storiesPage")?.urlPattern).toBe("/stories-page");
    expect(model.types.get("story")?.warnings[0]).toMatch(/No URL pattern is set/);
  });

  it("kebab-cases type IDs", () => {
    expect(kebab("customPage")).toBe("custom-page");
    expect(kebab("SiteNavigation")).toBe("site-navigation");
  });
});
