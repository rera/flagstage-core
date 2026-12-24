import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { resolveShellNav } from "@flagstage/config";
import { AppShell } from "./app-shell";

const route = vi.hoisted(() => ({ path: "" }));
vi.mock("next/navigation", () => ({ usePathname: () => route.path }));
vi.mock("./actions", () => ({ createAccountAction: vi.fn() }));

const account = {
  id: "a",
  slug: "harbor",
  name: "Harbor",
  canRead: true,
  sites: [{ id: "pier", name: "The Pier" }]
};
const base = "/a/harbor/sites/pier";
function render(props: Partial<Parameters<typeof AppShell>[0]> = {}, path = base) {
  route.path = path;
  return renderToStaticMarkup(
    createElement(AppShell, {
      name: "Acme",
      person: "Alex",
      admin: false,
      accounts: [account],
      canEdit: true,
      signOut: async () => {},
      children: "Page",
      ...props
    })
  );
}

describe("sidebar", () => {
  it("stacks account and site links with a static label even for multiple sites", () => {
    const html = render({
      accounts: [{ ...account, sites: [...account.sites, { id: "bay", name: "Bay" }] }]
    });
    expect(html).toMatch(
      /Harbor.*ACCOUNT.*All sites.*People.*Skills.*The Pier.*Make changes.*Overview.*Plugins.*Analytics.*Schedule.*Settings/
    );
    expect(html).not.toMatch(/Switch|Usage|Bay/);
    expect(html).toContain('href="/a/harbor/sites/pier" aria-current="page"');
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
  });
  it("offers switching for multiple accounts and for platform admins", () => {
    expect(render({ accounts: [account, { ...account, id: "b", slug: "bay" }] })).toContain(
      "Switch"
    );
    expect(render({ admin: true, accounts: [] })).toContain("Choose an account");
    expect(render({ admin: true })).toMatch(/Switch.*Skills.*Usage/);
    expect(render({ skillsEnabled: false })).not.toContain("Skills");
  });
  it("limits site-only navigation and retains accessible rail labels", () => {
    const html = render({
      accounts: [{ ...account, canRead: false }],
      canEdit: false,
      canAnalytics: false,
      collapsed: true
    });
    expect(html).toContain('title="All sites"');
    expect(html).toContain('title="Overview"');
    expect(html).not.toMatch(/People|Skills|Usage|Make changes|Analytics/);
  });
  it("appends configured links in their own section and preserves active settings", () => {
    const nav = resolveShellNav(
      {
        sitesHref: "/directory",
        extraAccountLinks: [{ label: "Help", href: "https://example.org" }],
        extraSiteLinks: [{ label: "Notes", hrefTemplate: "/notes/{siteId}", icon: "unknown" }]
      },
      { accountSlug: "harbor", siteId: "pier" }
    );
    expect(render({ nav }, base + "/settings/domain")).toMatch(
      /\/directory.*Skills.*example.org.*Help.*Overview.*settings" aria-current="page".*\/notes\/pier.*Notes/
    );
    expect(render({ nav }, "/a/harbor/sites")).not.toMatch(/Notes|Overview/);
    expect(render({}, base + "/edit")).not.toContain("aside");
  });
});
