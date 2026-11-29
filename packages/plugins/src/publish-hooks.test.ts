import { afterEach, describe, expect, it } from "vitest";

import { hasPublishHooks, runPublishHooks } from "./publish-hooks";
import { registerPlugin, unregisterPlugin } from "./registry";
import { staticSecrets } from "./secrets";
import { z } from "./index";

afterEach(() => {
  unregisterPlugin("pushy");
  unregisterPlugin("quiet");
});

const on = (...ids: string[]) =>
  JSON.stringify({
    version: 1,
    plugins: Object.fromEntries(ids.map((id) => [id, { enabled: true }]))
  });

const base = {
  site: { siteId: "site-1" },
  readFile: async () => null,
  secrets: staticSecrets({ pushy: { token: "tok-1234-secret" } })
};

describe("publish hooks", () => {
  it("runs an enabled plugin's hook with its state and secret, and keeps the state it returns", async () => {
    registerPlugin({
      id: "pushy",
      label: "Pushy",
      settings: z.object({}),
      secrets: { token: { description: "A token." } },
      hooks: {
        async publish(ctx) {
          const token = await ctx.secret("token");
          return {
            state: { count: Number((ctx.state as { count?: number })?.count ?? 0) + 1 },
            summary: `Token ${token ? "set" : "missing"}.`
          };
        }
      }
    });
    registerPlugin({ id: "quiet", label: "Quiet", settings: z.object({}) });
    expect(hasPublishHooks(on("pushy"))).toBe(true);
    expect(hasPublishHooks(null)).toBe(false);
    expect(
      hasPublishHooks(JSON.stringify({ version: 1, plugins: { pushy: { enabled: false } } }))
    ).toBe(false);

    const first = await runPublishHooks({ ...base, configText: on("pushy", "quiet") });
    expect(first).toEqual([
      { plugin: "pushy", ok: true, summary: "Token set.", state: { count: 1 } }
    ]);
    const second = await runPublishHooks({
      ...base,
      configText: on("pushy"),
      states: new Map([["pushy", first[0]?.state]])
    });
    expect(second[0]?.state).toEqual({ count: 2 });
  });

  it("records a throw as a failure, keeps the earlier state, and hides secret values", async () => {
    const logs: string[] = [];
    registerPlugin({
      id: "pushy",
      label: "Pushy",
      settings: z.object({}),
      secrets: { token: { description: "A token." } },
      hooks: {
        async publish(ctx) {
          const token = await ctx.secret("token");
          ctx.log(`using ${token}`);
          throw new Error(`Rejected ${token}`);
        }
      }
    });
    const [outcome] = await runPublishHooks({
      ...base,
      configText: on("pushy"),
      states: new Map([["pushy", { kept: true }]]),
      log: (line) => logs.push(line)
    });
    expect(outcome).toEqual({
      plugin: "pushy",
      ok: false,
      summary: "Rejected [hidden]",
      state: { kept: true }
    });
    expect(logs).toEqual(["[pushy] using [hidden]"]);
  });

  it("does not hand out a secret the plugin did not declare", async () => {
    let seen: string | undefined = "unset";
    registerPlugin({
      id: "pushy",
      label: "Pushy",
      settings: z.object({}),
      hooks: {
        async publish(ctx) {
          seen = await ctx.secret("token");
        }
      }
    });
    await runPublishHooks({ ...base, configText: on("pushy") });
    expect(seen).toBeUndefined();
  });

  it("treats an error result as a failed run and still keeps its state", async () => {
    registerPlugin({
      id: "pushy",
      label: "Pushy",
      settings: z.object({}),
      hooks: { publish: () => ({ error: "Half done.", state: { at: 5 } }) }
    });
    const [outcome] = await runPublishHooks({ ...base, configText: on("pushy") });
    expect(outcome).toMatchObject({ ok: false, summary: "Half done.", state: { at: 5 } });
  });
});
