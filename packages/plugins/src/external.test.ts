import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { loadConfiguredPlugins, resetLoadedPlugins } from "./external";
import { getPlugin, unregisterPlugin } from "./registry";

let dir = "";
const ids = ["site-board", "site-two", "site-fn"];

const settings = `{ safeParse: () => ({ success: true, data: {} }), parse: () => ({}) }`;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "flagstage-ext-"));
  resetLoadedPlugins();
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  ids.forEach((id) => unregisterPlugin(id));
});

const config = (plugins: string[]) => ({
  product: { plugins },
  productPath: join(dir, "flagstage.config.json")
});

describe("loadConfiguredPlugins", () => {
  it("registers a module that exports one plugin, a list, or a function, from paths next to the config", async () => {
    mkdirSync(join(dir, "plugins"));
    writeFileSync(
      join(dir, "plugins", "one.mjs"),
      `export default { id: "site-board", label: "Board", settings: ${settings} };`
    );
    writeFileSync(
      join(dir, "plugins", "many.mjs"),
      `export default [{ id: "site-two", label: "Two", settings: ${settings} }];`
    );
    writeFileSync(
      join(dir, "plugins", "fn.mjs"),
      `export default async () => ({ id: "site-fn", label: "Fn", settings: ${settings}, apiVersion: 1 });`
    );
    const loaded = await loadConfiguredPlugins(
      config(["./plugins/one.mjs", "./plugins/many.mjs", "./plugins/fn.mjs"])
    );
    expect(loaded).toEqual(["site-board", "site-two", "site-fn"]);
    expect(getPlugin("site-board")?.label).toBe("Board");
  });

  it("hands a function module the host's zod and definePlugin, so it needs no runtime import", async () => {
    writeFileSync(
      join(dir, "host.mjs"),
      `export default ({ z, definePlugin, apiVersion }) =>
         definePlugin({
           id: "site-board",
           label: "Board v" + apiVersion,
           settings: z.object({ size: z.number().default(3) })
         });`
    );
    await loadConfiguredPlugins(config(["./host.mjs"]));
    expect(getPlugin("site-board")?.label).toBe("Board v1");
    expect(getPlugin("site-board")?.settings.parse({})).toEqual({ size: 3 });
  });

  it("loads a module once per process", async () => {
    writeFileSync(
      join(dir, "once.mjs"),
      `globalThis.__loads = (globalThis.__loads ?? 0) + 1;
       export default { id: "site-board", label: "Board", settings: ${settings} };`
    );
    await loadConfiguredPlugins(config(["./once.mjs"]));
    await loadConfiguredPlugins(config(["./once.mjs"]));
    expect((globalThis as { __loads?: number }).__loads).toBe(1);
    delete (globalThis as { __loads?: number }).__loads;
  });

  it("resolves an installed package from the site repo", async () => {
    const pkg = join(dir, "node_modules", "site-plugin-pkg");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(
      join(pkg, "package.json"),
      JSON.stringify({ name: "site-plugin-pkg", type: "module", main: "index.js" })
    );
    writeFileSync(
      join(pkg, "index.js"),
      `export default { id: "site-board", label: "Packaged", settings: ${settings} };`
    );
    expect(await loadConfiguredPlugins(config(["site-plugin-pkg"]))).toEqual(["site-board"]);
    expect(getPlugin("site-board")?.label).toBe("Packaged");
  });

  it("does nothing when the config lists no plugins", async () => {
    expect(await loadConfiguredPlugins({})).toEqual([]);
    expect(await loadConfiguredPlugins({ product: {} })).toEqual([]);
  });

  it("names the module when it is missing, is not a plugin, or needs a newer API", async () => {
    await expect(loadConfiguredPlugins(config(["./nope.mjs"]))).rejects.toThrow(
      /nope\.mjs was not found/
    );
    await expect(loadConfiguredPlugins(config(["not-installed-anywhere"]))).rejects.toThrow(
      /could not be resolved/
    );
    writeFileSync(join(dir, "junk.mjs"), "export default 5;");
    await expect(loadConfiguredPlugins(config(["./junk.mjs"]))).rejects.toThrow(
      /junk\.mjs must export a plugin/
    );
    writeFileSync(
      join(dir, "future.mjs"),
      `export default { id: "site-board", label: "Future", settings: ${settings}, apiVersion: 99 };`
    );
    await expect(loadConfiguredPlugins(config(["./future.mjs"]))).rejects.toThrow(/API 99/);
  });

  it("does not leave earlier exports registered when a module contains an invalid entry", async () => {
    writeFileSync(
      join(dir, "partial.mjs"),
      `export default [
        { id: "site-board", label: "Board", settings: ${settings} },
        5
      ];`
    );

    await expect(loadConfiguredPlugins(config(["./partial.mjs"]))).rejects.toThrow(
      /must export a plugin/
    );
    expect(getPlugin("site-board")).toBeUndefined();
  });

  it("restores an existing plugin when a later export makes replacement fail", async () => {
    writeFileSync(
      join(dir, "original.mjs"),
      `export default { id: "site-board", label: "Original", settings: ${settings} };`
    );
    await loadConfiguredPlugins(config(["./original.mjs"]));
    writeFileSync(
      join(dir, "replacement.mjs"),
      `export default [
        { id: "site-board", label: "Replacement", settings: ${settings} },
        { id: "site-two", label: "Future", settings: ${settings}, apiVersion: 99 }
      ];`
    );

    await expect(loadConfiguredPlugins(config(["./replacement.mjs"]))).rejects.toThrow(/API 99/);
    expect(getPlugin("site-board")?.label).toBe("Original");
    expect(getPlugin("site-two")).toBeUndefined();
  });
});
