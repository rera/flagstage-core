import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Principal } from "@flagstage/core";
import { site } from "@flagstage/db";

import usage from "../app/(app)/a/[accountSlug]/usage/page";
import sites from "../app/(app)/a/[accountSlug]/sites/page";
import skills from "../app/(app)/a/[accountSlug]/skills/page";
import skill from "../app/(app)/a/[accountSlug]/skills/[slug]/page";
import redirectSkills from "../app/(app)/a/[accountSlug]/sites/[siteId]/skills/page";
import siteSkills from "../app/(app)/a/[accountSlug]/sites/[siteId]/settings/skills/page";
import siteSkill from "../app/(app)/a/[accountSlug]/sites/[siteId]/skills/[slug]/page";
import { POST as saveAccount } from "../app/api/accounts/[accountId]/skills/[slug]/route";
import { POST as saveSite } from "../app/api/sites/[siteId]/skills/[slug]/route";
import { createAccountSkillAction, deleteAccountSkillAction } from "./skill-actions";
import { SiteSettingsNav } from "./site-settings-nav";

const state = vi.hoisted(() => ({ enabled: true, database: vi.fn(), scope: vi.fn() }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("404");
  }
}));
vi.mock("@flagstage/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@flagstage/config")>()),
  loadConfig: () => ({ FLAGSTAGE_SKILLS_ENABLED: state.enabled })
}));
vi.mock("./guard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./guard")>()),
  database: state.database,
  requireAccount: state.scope,
  requireAccountScope: state.scope
}));
vi.mock("@flagstage/publish", () => ({ failStalePublishRuns: vi.fn() }));
vi.mock("./actions", () => ({ setBudgetAction: vi.fn() }));
vi.mock("./site-host", () => ({ liveHost: () => "site.example.org" }));
vi.mock("./skill-save", () => ({}));

const params = Promise.resolve({
  accountSlug: "harbor",
  accountId: "a",
  siteId: "one",
  slug: "guide"
});
const request = { params, searchParams: Promise.resolve({}) };
const principal: Principal = {
  id: "user",
  orgRole: "none",
  memberships: [{ accountId: "a", role: "account_admin" }]
};
const account = { id: "a", slug: "harbor" };

beforeEach(() => {
  vi.clearAllMocks();
  state.enabled = true;
  state.scope.mockResolvedValue({ principal, account });
  state.database.mockReturnValue({
    select: () => ({
      from: (table: unknown) => ({
        where: async () =>
          table === site
            ? [
                { id: "one", name: "Pier", status: "live" },
                { id: "two", name: "Boathouse", status: "live" }
              ]
            : []
      })
    })
  });
});

describe("account page permissions", () => {
  it("denies account admins before loading usage and allows organization admins", async () => {
    await expect(usage(request)).rejects.toThrow("404");
    expect(state.database).not.toHaveBeenCalled();
    state.scope.mockResolvedValue({ principal: { ...principal, orgRole: "admin" }, account });
    expect(renderToStaticMarkup(await usage(request))).toContain("Monthly budget");
  });
  it("limits All sites to readable sites without granting creation", async () => {
    state.scope.mockResolvedValue({
      principal: {
        ...principal,
        memberships: [],
        siteGrants: [{ accountId: "a", siteId: "one", role: "editor" }]
      },
      account
    });
    const html = renderToStaticMarkup(await sites(request));
    expect(html).toContain("Pier");
    expect(html).not.toMatch(/Boathouse|New site/);
  });
});

describe("Skills capability", () => {
  it("keeps enabled settings and account list accessible", async () => {
    expect(renderToStaticMarkup(SiteSettingsNav({ base: "/site", current: "settings" }))).toContain(
      "Skills"
    );
    expect(renderToStaticMarkup(await skills(request))).toContain("Skills");
  });
  it("disables settings, lists, details, redirect, writes and actions before data access", async () => {
    state.enabled = false;
    expect(
      renderToStaticMarkup(SiteSettingsNav({ base: "/site", current: "settings" }))
    ).not.toContain("Skills");
    for (const page of [skills, skill, redirectSkills, siteSkills, siteSkill]) {
      await expect(page(request)).rejects.toThrow("404");
    }
    for (const post of [saveAccount, saveSite]) {
      expect(
        (await post(new Request("https://example.org", { method: "POST" }), request)).status
      ).toBe(404);
    }
    await expect(createAccountSkillAction(null, new FormData())).rejects.toThrow("404");
    await expect(deleteAccountSkillAction(new FormData())).rejects.toThrow("404");
    expect(state.database).not.toHaveBeenCalled();
    expect(state.scope).not.toHaveBeenCalled();
  });
});
