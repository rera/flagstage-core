import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  PluginConfigError,
  emptyPluginsFile,
  parsePluginsFile,
  resolvePlugins,
  serializePluginsFile
} from "./config";
import { registerPlugin, unregisterPlugin } from "./registry";

beforeEach(() => {
  registerPlugin({
    id: "demo",
    label: "Demo",
    settings: z.object({ size: z.number().int().min(1).default(10), name: z.string().default("x") })
  });
  registerPlugin({ id: "auto", label: "Auto", settings: z.object({}), defaultEnabled: true });
});
afterEach(() => {
  unregisterPlugin("demo");
  unregisterPlugin("auto");
});

describe("plugins.json", () => {
  it("treats a missing or empty file as no config", () => {
    expect(parsePluginsFile(null)).toEqual(emptyPluginsFile());
    expect(parsePluginsFile("  ")).toEqual(emptyPluginsFile());
  });

  it("round trips with sorted keys and a trailing newline", () => {
    const text = serializePluginsFile({
      version: 1,
      plugins: { b: { enabled: true }, a: { enabled: false, settings: { x: 1 }, source: "manual" } }
    });
    expect(text.endsWith("\n")).toBe(true);
    expect(Object.keys(JSON.parse(text).plugins)).toEqual(["a", "b"]);
    expect(parsePluginsFile(text).plugins.a).toEqual({
      enabled: false,
      settings: { x: 1 },
      source: "manual"
    });
  });

  it("rejects malformed files with a message that names the problem", () => {
    expect(() => parsePluginsFile("{")).toThrow(/not valid JSON/);
    expect(() => parsePluginsFile("[]")).toThrow(/object/);
    expect(() => parsePluginsFile('{"version":2}')).toThrow(/version/);
    expect(() => parsePluginsFile('{"version":1,"plugins":{"a":{"enabled":"yes"}}}')).toThrow(
      /true or false/
    );
    expect(() => parsePluginsFile('{"version":1,"plugins":{"a":{"settings":[]}}}')).toThrow(
      /settings must be an object/
    );
  });
});

describe("resolvePlugins", () => {
  it("applies defaultEnabled, fills settings defaults, and ignores unknown entries", () => {
    const file = parsePluginsFile(
      '{"version":1,"plugins":{"demo":{"enabled":true,"settings":{"size":5}},"gone":{"enabled":true}}}'
    );
    const resolved = Object.fromEntries(resolvePlugins(file).map((item) => [item.plugin.id, item]));
    expect(resolved.demo?.enabled).toBe(true);
    expect(resolved.demo?.settings).toEqual({ size: 5, name: "x" });
    expect(resolved.auto?.enabled).toBe(true);
    expect(resolved.gone).toBeUndefined();
  });

  it("ignores the entry of the removed live plugin and keeps it in the file", () => {
    const text =
      '{"version":1,"plugins":{"demo":{"enabled":true},"live":{"enabled":true,"settings":{"collections":[{"id":"final","pageSize":4}]},"source":"manual"}}}';
    const file = parsePluginsFile(text);
    const ids = resolvePlugins(file).map((item) => item.plugin.id);
    expect(ids).not.toContain("live");
    expect(ids).toContain("demo");
    expect(Object.keys(parsePluginsFile(serializePluginsFile(file)).plugins)).toContain("live");
  });

  it("does not check the settings of a plugin that is off", () => {
    const file = parsePluginsFile(
      '{"version":1,"plugins":{"demo":{"enabled":false,"settings":{"size":-3}}}}'
    );
    expect(() => resolvePlugins(file)).not.toThrow();
  });

  it("throws a PluginConfigError naming the plugin and the field", () => {
    const file = parsePluginsFile(
      '{"version":1,"plugins":{"demo":{"enabled":true,"settings":{"size":0}}}}'
    );
    try {
      resolvePlugins(file);
      throw new Error("expected a throw");
    } catch (error) {
      expect(error).toBeInstanceOf(PluginConfigError);
      expect((error as PluginConfigError).pluginId).toBe("demo");
      expect((error as Error).message).toMatch(/size/);
    }
  });
});
