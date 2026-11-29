import { describe, expect, it } from "vitest";

import { discoverPlugins } from "./discover";
import { getPlugin } from "./registry";
import "./index";

const SITE = "11111111-2222-3333-4444-555555555555";

describe("the Forms plugin", () => {
  it("is registered, on by default, and keeps its admin tabs and permissions", () => {
    const forms = getPlugin("forms");
    expect(forms?.defaultEnabled).toBe(true);
    expect(forms?.hooks.adminPage?.tabs?.map((tab) => tab.id)).toEqual(["submissions", "settings"]);
    expect(forms?.hooks.adminPage).toMatchObject({ read: "form.read", manage: "form.manage" });
  });

  it("finds pages whose forms post to the site endpoint and records that the site has forms", () => {
    const result = discoverPlugins({
      importer: "public",
      only: ["forms"],
      pages: [
        {
          path: "contact/index.html",
          html: `<form action="https://app.example.com/f/${SITE}/contact" method="post"></form>`
        },
        { path: "about/index.html", html: `<form action="https://other.example/post"></form>` },
        { path: "plain/index.html", html: "<p>no form</p>" }
      ]
    });
    expect(result.report.accepted.map((claim) => claim.page)).toEqual(["contact/index.html"]);
    expect(result.config.plugins.forms).toEqual({ enabled: true, settings: {}, source: "import" });
    expect(result.replaced.size).toBe(0);
  });
});
