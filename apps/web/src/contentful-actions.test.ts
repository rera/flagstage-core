import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Principal } from "@flagstage/core";

const mocks = vi.hoisted(() => ({
  principal: null as Principal | null,
  dryRun: vi.fn(),
  inspectSpace: vi.fn()
}));

vi.mock("./guard", () => ({
  requirePrincipal: async () => mocks.principal
}));

vi.mock("@flagstage/importer", async (original) => ({
  ...(await original<typeof import("@flagstage/importer")>()),
  dryRun: mocks.dryRun,
  inspectSpace: mocks.inspectSpace
}));

const { dryRunContentfulAction, inspectContentfulAction } = await import("./contentful-actions");

const form = {
  spaceId: "acmespace001",
  environment: "master",
  token: "token-for-the-test",
  locale: "",
  sampleLimit: "",
  types: ""
};

function member(role: "member" | "account_admin"): Principal {
  return { id: "user", orgRole: "none", memberships: [{ accountId: "acct", role }] };
}

describe("Contentful form actions", () => {
  beforeEach(() => {
    mocks.dryRun.mockReset();
    mocks.inspectSpace.mockReset();
  });

  it("refuses a person who cannot add sites to the account, before reading anything", async () => {
    mocks.principal = member("member");
    expect(await dryRunContentfulAction("acct", form, "http://internal-service/")).toMatchObject({
      ok: false
    });
    expect(await inspectContentfulAction("acct", form)).toMatchObject({ ok: false });
    mocks.principal = member("account_admin");
    expect(await dryRunContentfulAction("other", form, "https://www.example.com/")).toMatchObject({
      ok: false
    });
    expect(mocks.dryRun).not.toHaveBeenCalled();
    expect(mocks.inspectSpace).not.toHaveBeenCalled();
  });

  it("runs for a person who can add sites to the account", async () => {
    mocks.principal = member("account_admin");
    mocks.dryRun.mockResolvedValue({ types: [] });
    mocks.inspectSpace.mockResolvedValue({ locales: [], types: [] });
    expect(await dryRunContentfulAction("acct", form, "https://www.example.com/")).toMatchObject({
      ok: true
    });
    expect(await inspectContentfulAction("acct", form)).toMatchObject({ ok: true });
  });

  it("gives the dry run a page fetch that refuses private addresses", async () => {
    mocks.principal = member("account_admin");
    mocks.dryRun.mockResolvedValue({ types: [] });
    await dryRunContentfulAction("acct", form, "http://127.0.0.1/");
    const options = mocks.dryRun.mock.calls[0]?.[2] as {
      fetchPage: (url: string) => Promise<unknown>;
    };
    await expect(options.fetchPage("http://127.0.0.1/health")).rejects.toThrow(/not a public/);
  });
});
