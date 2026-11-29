import { describe, expect, it, vi } from "vitest";

import { can, type Action, type Principal } from "./policy";
import { canChangeTimelineRow } from "./schedule-access";

const scope = { accountId: "acct", siteId: "site" };
const grant = (role: "owner" | "editor" | "viewer" | "analyst"): Principal => ({
  id: "user",
  orgRole: "none",
  memberships: [],
  siteGrants: [{ siteId: "site", accountId: "acct", role }]
});

describe("canChangeTimelineRow", () => {
  it("lets an owner or editor change alerts and publishes", () => {
    for (const role of ["owner", "editor"] as const) {
      expect(canChangeTimelineRow(grant(role), "alert", scope)).toBe(true);
      expect(canChangeTimelineRow(grant(role), "publish", scope)).toBe(true);
    }
  });

  it("gives a viewer or analyst neither", () => {
    for (const role of ["viewer", "analyst"] as const) {
      expect(canChangeTimelineRow(grant(role), "alert", scope)).toBe(false);
      expect(canChangeTimelineRow(grant(role), "publish", scope)).toBe(false);
    }
  });

  it("is limited to the site the role is for", () => {
    expect(
      canChangeTimelineRow(grant("editor"), "alert", { accountId: "acct", siteId: "other" })
    ).toBe(false);
  });

  it("asks for edit access for an alert and site.publish for a publish", () => {
    const asked: Action[] = [];
    const spy = (user: Principal, action: Action, resource = {}) => {
      asked.push(action);
      return can(user, action, resource);
    };
    vi.resetModules();
    vi.doMock("./policy", () => ({ can: spy }));
    return import("./schedule-access").then((mod) => {
      mod.canChangeTimelineRow(grant("owner"), "alert", scope);
      mod.canChangeTimelineRow(grant("owner"), "publish", scope);
      expect(asked).toEqual(["site.edit", "site.publish"]);
      vi.doUnmock("./policy");
    });
  });
});
