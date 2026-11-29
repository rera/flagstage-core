import { describe, expect, it } from "vitest";

import { installedImporters } from "./installed-importers";

describe("installed importers", () => {
  it("lists the registered importers", () => {
    expect(installedImporters()).toEqual([
      {
        id: "contentful",
        name: "Contentful",
        detects: "Chosen by name. It reads a Contentful space through its API."
      },
      { id: "public", name: "Public website", detects: "Public websites" },
      { id: "wordpress", name: "WordPress", detects: "WordPress sites" }
    ]);
  });
});
