import { describe, expect, it } from "vitest";

import { settingsTabPath } from "./site-settings-path";

describe("settingsTabPath", () => {
  it("builds a tab url and keeps the query", () => {
    expect(settingsTabPath("acme-events", "site-1", "people")).toBe(
      "/a/acme-events/sites/site-1/settings/people"
    );
    expect(
      settingsTabPath("acme-events", "site-1", "people", {
        dialog: "role",
        person: "sam.patel@example.com"
      })
    ).toBe(
      "/a/acme-events/sites/site-1/settings/people?dialog=role&person=sam.patel%40example.com"
    );
  });
});
