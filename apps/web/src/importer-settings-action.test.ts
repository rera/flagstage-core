import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Principal } from "@flagstage/core";

const mocks = vi.hoisted(() => ({
  principal: null as Principal | null,
  update: vi.fn()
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
  database: () => ({})
}));

vi.mock("@flagstage/core", async (original) => ({
  ...(await original<typeof import("@flagstage/core")>()),
  updateImporterSettings: mocks.update
}));

const { saveImporterSettingsAction } = await import("./actions");

function submitted(extra: Record<string, string> = {}) {
  const data = new FormData();
  const fields = {
    decisionModel: "global.anthropic.claude-haiku-4-5-20251001-v1:0",
    maxPages: "5000",
    maxAssets: "20000",
    hostIntervalMs: "200",
    importTaskCpu: "8192",
    importTaskMemory: "16384",
    importRenderConcurrency: "12",
    importRenderIdleSeconds: "30",
    ...extra
  };
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

async function outcome(data: FormData) {
  try {
    await saveImporterSettingsAction(data);
  } catch (error) {
    if (error instanceof Redirect) return error.to;
    throw error;
  }
  return "returned";
}

describe("saving importer settings, including the import task size", () => {
  beforeEach(() => mocks.update.mockReset());

  it.each([
    [
      "an account admin",
      { id: "u", orgRole: "none", memberships: [{ accountId: "a", role: "account_admin" }] }
    ],
    [
      "an account member",
      { id: "u", orgRole: "none", memberships: [{ accountId: "a", role: "member" }] }
    ],
    [
      "a site owner",
      {
        id: "u",
        orgRole: "none",
        memberships: [],
        siteGrants: [{ siteId: "s", accountId: "a", role: "owner" }]
      }
    ],
    ["a disabled platform admin", { id: "u", orgRole: "admin", disabled: true, memberships: [] }]
  ] as Array<[string, Principal]>)(
    "refuses %s before changing anything",
    async (_name, principal) => {
      mocks.principal = principal;
      expect(await outcome(submitted())).toBe("/no-access");
      expect(mocks.update).not.toHaveBeenCalled();
    }
  );

  it("passes the task size and render settings through for a platform admin", async () => {
    mocks.principal = { id: "admin", orgRole: "admin", memberships: [] };
    mocks.update.mockResolvedValue({});
    expect(await outcome(submitted())).toBe("/admin/settings/importer");
    expect(mocks.update).toHaveBeenCalledWith(
      expect.anything(),
      mocks.principal,
      expect.objectContaining({
        hostIntervalMs: 200,
        importTaskCpu: 8192,
        importTaskMemory: 16384,
        importRenderConcurrency: 12,
        importRenderIdleMs: 30_000
      })
    );
  });

  it("passes the pause between requests through, including 0 and the bounds", async () => {
    mocks.principal = { id: "admin", orgRole: "admin", memberships: [] };
    mocks.update.mockResolvedValue({});
    for (const [typed, stored] of [
      ["0", 0],
      [" 1500 ", 1500],
      ["60000", 60_000]
    ] as const) {
      mocks.update.mockClear();
      expect(await outcome(submitted({ hostIntervalMs: typed }))).toBe("/admin/settings/importer");
      expect(mocks.update).toHaveBeenCalledWith(
        expect.anything(),
        mocks.principal,
        expect.objectContaining({ hostIntervalMs: stored })
      );
    }
  });

  it("sends a blank pause as null, which stores the default, never as 0", async () => {
    mocks.principal = { id: "admin", orgRole: "admin", memberships: [] };
    mocks.update.mockResolvedValue({});
    for (const blank of ["", "   "]) {
      mocks.update.mockClear();
      expect(await outcome(submitted({ hostIntervalMs: blank }))).toBe("/admin/settings/importer");
      expect(mocks.update).toHaveBeenCalledWith(
        expect.anything(),
        mocks.principal,
        expect.objectContaining({ hostIntervalMs: null })
      );
    }
  });

  it("clears the settings when the fields are blank, and refuses an unsupported pair", async () => {
    mocks.principal = { id: "admin", orgRole: "admin", memberships: [] };
    mocks.update.mockResolvedValue({});
    await outcome(
      submitted({
        importTaskCpu: "",
        importTaskMemory: "",
        importRenderConcurrency: "",
        importRenderIdleSeconds: ""
      })
    );
    expect(mocks.update).toHaveBeenCalledWith(
      expect.anything(),
      mocks.principal,
      expect.objectContaining({
        importTaskCpu: null,
        importTaskMemory: null,
        importRenderConcurrency: null,
        importRenderIdleMs: null
      })
    );
    mocks.update.mockClear();
    expect(await outcome(submitted({ importTaskCpu: "1024", importTaskMemory: "16384" }))).toBe(
      "/admin/settings/importer?error=size"
    );
    expect(mocks.update).not.toHaveBeenCalled();
  });
});
