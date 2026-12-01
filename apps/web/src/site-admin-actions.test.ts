import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Principal } from "@flagstage/core";

const siteRow = { id: "s1", accountId: "a1", name: "Docs", slug: "acme" };

const mocks = vi.hoisted(() => ({
  principal: null as Principal | null,
  retry: vi.fn(),
  remove: vi.fn(),
  publish: vi.fn()
}));

class Redirect extends Error {
  constructor(readonly to: string) {
    super(`redirect ${to}`);
  }
}

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirect(to);
  },
  notFound: () => {
    throw new Error("not found");
  }
}));

vi.mock("./guard", async (original) => ({
  ...(await original<typeof import("./guard")>()),
  requirePrincipal: async () => mocks.principal,
  database: () => ({
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [siteRow] }) }) })
  })
}));

vi.mock("@flagstage/config", async (original) => ({
  ...(await original<typeof import("@flagstage/config")>()),
  loadConfig: () => ({})
}));
vi.mock("@flagstage/storage", async (original) => ({
  ...(await original<typeof import("@flagstage/storage")>()),
  createBlobStore: () => ({})
}));
vi.mock("./import-task", () => ({ failDeadImports: async () => 0 }));
vi.mock("./import-retry", () => ({ retryImport: mocks.retry }));
vi.mock("./site-delete", () => ({ deleteSite: mocks.remove }));
vi.mock("./publish-job", () => ({ requestPublish: mocks.publish }));

const { approveSiteAction, deleteSiteAction, retryImportAction } = await import("./actions");

async function outcome(action: (data: FormData) => Promise<void>, fields: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  try {
    await action(data);
  } catch (error) {
    if (error instanceof Redirect) return error.to;
    throw error;
  }
  return "returned";
}

const refused: Array<[string, Principal]> = [
  [
    "an account member",
    { id: "u", orgRole: "none", memberships: [{ accountId: "a1", role: "member" }] }
  ],
  [
    "a site owner",
    {
      id: "u",
      orgRole: "none",
      memberships: [],
      siteGrants: [{ siteId: "s1", accountId: "a1", role: "owner" }]
    }
  ],
  [
    "an account admin of another account",
    { id: "u", orgRole: "none", memberships: [{ accountId: "a2", role: "account_admin" }] }
  ],
  ["a disabled platform admin", { id: "u", orgRole: "admin", disabled: true, memberships: [] }]
];

const allowed: Array<[string, Principal]> = [
  [
    "an account admin",
    { id: "u", orgRole: "none", memberships: [{ accountId: "a1", role: "account_admin" }] }
  ],
  ["a platform admin", { id: "u", orgRole: "admin", memberships: [] }]
];

describe("retrying an import", () => {
  beforeEach(() => {
    mocks.retry.mockReset();
    mocks.retry.mockResolvedValue({ ok: true, runId: "r1" });
  });

  it.each(refused)("refuses %s before starting anything", async (_name, principal) => {
    mocks.principal = principal;
    expect(await outcome(retryImportAction, { siteId: "s1" })).toBe("/no-access");
    expect(mocks.retry).not.toHaveBeenCalled();
  });

  it.each(allowed)("lets %s retry and returns to the site", async (_name, principal) => {
    mocks.principal = principal;
    expect(await outcome(retryImportAction, { siteId: "s1" })).toBe("/a/acme/sites/s1");
    expect(mocks.retry).toHaveBeenCalledOnce();
  });

  it("reports why a retry was refused", async () => {
    mocks.principal = allowed[1]![1];
    mocks.retry.mockResolvedValue({ ok: false, reason: "live" });
    expect(await outcome(retryImportAction, { siteId: "s1" })).toBe("/a/acme/sites/s1?retry=live");
  });
});

describe("deleting a site", () => {
  beforeEach(() => {
    mocks.remove.mockReset();
    mocks.remove.mockResolvedValue({ ok: true, cleanupFailures: 0 });
  });

  it.each(refused)("refuses %s before deleting anything", async (_name, principal) => {
    mocks.principal = principal;
    expect(await outcome(deleteSiteAction, { siteId: "s1", confirmName: "Docs" })).toBe(
      "/no-access"
    );
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it.each(allowed)("lets %s delete after the name is typed", async (_name, principal) => {
    mocks.principal = principal;
    expect(await outcome(deleteSiteAction, { siteId: "s1", confirmName: "Docs" })).toBe(
      "/a/acme/sites"
    );
    expect(mocks.remove).toHaveBeenCalledOnce();
  });

  it("does nothing when the typed name differs", async () => {
    mocks.principal = allowed[1]![1];
    expect(await outcome(deleteSiteAction, { siteId: "s1", confirmName: "docs" })).toBe(
      "/a/acme/sites/s1/settings?delete=name"
    );
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("stays on the settings page while a publish is running", async () => {
    mocks.principal = allowed[1]![1];
    mocks.remove.mockResolvedValue({ ok: false, reason: "publishing" });
    expect(await outcome(deleteSiteAction, { siteId: "s1", confirmName: "Docs" })).toBe(
      "/a/acme/sites/s1/settings?delete=publishing"
    );
  });

  it("stays on the settings page while an import is running", async () => {
    mocks.principal = allowed[1]![1];
    mocks.remove.mockResolvedValue({ ok: false, reason: "importing" });
    expect(await outcome(deleteSiteAction, { siteId: "s1", confirmName: "Docs" })).toBe(
      "/a/acme/sites/s1/settings?delete=importing"
    );
  });
});

describe("going live", () => {
  beforeEach(() => {
    mocks.publish.mockReset();
    mocks.principal = allowed[1]![1];
  });

  it("returns to the site once the publish is recorded", async () => {
    mocks.publish.mockResolvedValue({ ok: true, runId: "r1", coalesced: false });
    expect(await outcome(approveSiteAction, { siteId: "s1", snapshotId: "n1" })).toBe(
      "/a/acme/sites/s1"
    );
  });

  it("says so when a different version is already live", async () => {
    mocks.publish.mockResolvedValue({ ok: false, reason: "live" });
    expect(await outcome(approveSiteAction, { siteId: "s1", snapshotId: "n1" })).toBe(
      "/a/acme/sites/s1?publish=live"
    );
  });

  it("says so when another publish is running", async () => {
    mocks.publish.mockResolvedValue({ ok: false, reason: "busy" });
    expect(await outcome(approveSiteAction, { siteId: "s1", snapshotId: "n1" })).toBe(
      "/a/acme/sites/s1?publish=busy"
    );
  });
});
