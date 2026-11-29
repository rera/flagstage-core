import { describe, expect, it } from "vitest";

import { fieldTypesOf } from "./data";
import { ContentGraph } from "./graph";
import type { ContentTypeField, Entry, Locale } from "./types";

const LOCALES: Locale[] = [
  { code: "en-US", name: "English", default: true, fallbackCode: null },
  { code: "es", name: "Spanish", default: false, fallbackCode: "en-US" },
  { code: "fr", name: "French", default: false, fallbackCode: null }
];

const field = (id: string, localized: boolean): ContentTypeField => ({
  id,
  name: id,
  type: "Symbol",
  localized
});

const FIELD_TYPES = fieldTypesOf([
  { id: "story", fields: [field("title", true), field("slug", false)] }
]);

const ENTRY: Entry = {
  sys: {
    id: "story1",
    type: "Entry",
    contentType: { sys: { type: "Link", linkType: "ContentType", id: "story" } }
  },
  fields: { title: { "en-US": "Hello" }, slug: { "en-US": "hello" } }
};

function resolve(locale: string | undefined) {
  const graph = new ContentGraph(LOCALES, locale, FIELD_TYPES);
  graph.addEntry(ENTRY);
  return graph.entry("story1")?.fields;
}

describe("locale resolution", () => {
  it("follows a locale's fallback to the default", () => {
    expect(resolve("es")).toEqual({ title: "Hello", slug: "hello" });
  });

  it("leaves a localized field empty when the locale has no fallback", () => {
    expect(resolve("fr")).toEqual({ slug: "hello" });
  });

  it("reads the default locale when none is chosen", () => {
    expect(resolve(undefined)).toEqual({ title: "Hello", slug: "hello" });
  });
});
