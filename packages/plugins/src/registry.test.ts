import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  PLUGIN_API_VERSION,
  definePlugin,
  getPlugin,
  listPlugins,
  registerPlugin,
  registryRevision,
  unregisterPlugin
} from "./index";

afterEach(() => {
  for (const id of ["alpha", "beta"]) unregisterPlugin(id);
});

describe("registerPlugin", () => {
  it("registers a plugin with defaults and lists plugins by label", () => {
    registerPlugin({ id: "beta", label: "Zed", settings: z.object({}) });
    const alpha = registerPlugin({ id: "alpha", label: "Alpha", settings: z.object({}) });
    expect(alpha).toMatchObject({
      id: "alpha",
      version: "1",
      apiVersion: PLUGIN_API_VERSION,
      defaultEnabled: false,
      priority: 0,
      secrets: {}
    });
    expect(getPlugin("alpha")?.label).toBe("Alpha");
    const labels = listPlugins().map((plugin) => plugin.label);
    expect(labels.indexOf("Alpha")).toBeLessThan(labels.indexOf("Zed"));
  });

  it("replaces a plugin with the same id and bumps the revision", () => {
    registerPlugin({ id: "alpha", label: "One", settings: z.object({}) });
    const before = registryRevision();
    registerPlugin({ id: "alpha", label: "Two", settings: z.object({}) });
    expect(getPlugin("alpha")?.label).toBe("Two");
    expect(registryRevision()).toBeGreaterThan(before);
  });

  it("rejects a bad id, a missing label, and settings with no defaults", () => {
    expect(() => registerPlugin({ id: "Bad Id", label: "x", settings: z.object({}) })).toThrow(
      /lowercase/
    );
    expect(() => registerPlugin({ id: "alpha", label: " ", settings: z.object({}) })).toThrow(
      /label/
    );
    expect(() =>
      registerPlugin({ id: "alpha", label: "x", settings: z.object({ appId: z.string() }) })
    ).toThrow(/default for every field/);
  });

  it("refuses a plugin written for a newer plugin API and names the versions", () => {
    expect(() =>
      registerPlugin({
        id: "alpha",
        label: "x",
        settings: z.object({}),
        apiVersion: PLUGIN_API_VERSION + 1
      })
    ).toThrow(new RegExp(`API ${PLUGIN_API_VERSION + 1}.*API ${PLUGIN_API_VERSION}`));
    expect(
      registerPlugin({ id: "alpha", label: "x", settings: z.object({}), apiVersion: 1 }).apiVersion
    ).toBe(1);
  });

  it("checks secret names", () => {
    expect(() =>
      registerPlugin({
        id: "alpha",
        label: "x",
        settings: z.object({}),
        secrets: { "Admin-Key": { description: "x" } }
      })
    ).toThrow(/secret/);
  });

  it("definePlugin returns its argument unchanged", () => {
    const definition = { id: "alpha", label: "x", settings: z.object({}) };
    expect(definePlugin(definition)).toBe(definition);
  });
});
