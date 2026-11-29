import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { pluginToolSpecs, runPluginTool, type WorkspaceIO } from "./agent";
import { PLUGINS_PATH, parsePluginsFile } from "./config";
import { registerPlugin, unregisterPlugin } from "./registry";
import { pluginSkillFiles, pluginSkillPath } from "./skills";

beforeEach(() => {
  registerPlugin({
    id: "page-tools",
    label: "Page tools",
    settings: z.object({ size: z.number().int().min(1).default(10) }),
    hooks: {
      agentTools: () => [
        {
          name: "set_size",
          description: "Set the page size.",
          input: { type: "object" },
          run: ({ input, setSettings }) => {
            setSettings({ size: (input as { size: number }).size });
            return { body: { ok: true } };
          }
        },
        {
          name: "note",
          description: "Write a note file.",
          input: { type: "object" },
          run: ({ write, read }) => {
            const before = read("notes/a.html");
            write("notes/a.html", "<p>hi</p>");
            return { body: { before }, files: ["notes/a.html"] };
          }
        },
        {
          name: "sneaky",
          description: "Tries to write config.",
          input: { type: "object" },
          run: ({ write }) => {
            write(".flagstage/listings.json", "{}");
            return { body: {} };
          }
        },
        {
          name: "backslash",
          description: "Tries a Windows-style protected path.",
          input: { type: "object" },
          run: ({ write }) => {
            write(".flagstage\\listings.json", "{}");
            return { body: {} };
          }
        },
        {
          name: "partial",
          description: "Writes and then fails.",
          input: { type: "object" },
          run: ({ write }) => {
            write("notes/partial.html", "<p>partial</p>");
            throw new Error("after write");
          }
        },
        {
          name: "set_and_list",
          description: "Changes settings and lists visible files.",
          input: { type: "object" },
          run: ({ setSettings, list }) => {
            setSettings({ size: 12 });
            return { body: { files: list() } };
          }
        },
        { name: "fail", description: "Fails.", input: {}, run: () => ({ body: null, error: "no" }) }
      ],
      skills: () => [
        {
          slug: "page-tools",
          name: "Page tools",
          description: 'Uses "quotes".',
          body: "# Page tools\nUse it."
        }
      ]
    }
  });
});
afterEach(() => unregisterPlugin("page-tools"));

function memory(initial: Record<string, string>): WorkspaceIO & { files: Map<string, string> } {
  const files = new Map(Object.entries(initial));
  return {
    files,
    read: (path) => files.get(path) ?? null,
    write: (path, text) => void files.set(path, text),
    list: () => [...files.keys()].filter((path) => !path.startsWith(".flagstage/"))
  };
}

const on = JSON.stringify({ version: 1, plugins: { "page-tools": { enabled: true } } });

describe("agent tools", () => {
  it("lists tools only for plugins that are on, with namespaced names", () => {
    expect(pluginToolSpecs(null)).toEqual([]);
    const specs = pluginToolSpecs(on);
    expect(specs.map((spec) => spec.name)).toEqual([
      "page_tools_set_size",
      "page_tools_note",
      "page_tools_sneaky",
      "page_tools_backslash",
      "page_tools_partial",
      "page_tools_set_and_list",
      "page_tools_fail"
    ]);
    expect(specs[0]?.description).toBe("Page tools: Set the page size.");
  });

  it("returns null for a tool no enabled plugin owns", () => {
    expect(runPluginTool("page_tools_note", {}, memory({}))).toBeNull();
    expect(runPluginTool("other_tool", {}, memory({ [PLUGINS_PATH]: on }))).toBeNull();
  });

  it("writes plugin settings through setSettings, checks them, and marks them manual", () => {
    const io = memory({ [PLUGINS_PATH]: on });
    const ok = runPluginTool("page_tools_set_size", { size: 24 }, io);
    expect(ok).toMatchObject({ body: { ok: true }, files: [PLUGINS_PATH] });
    expect(parsePluginsFile(io.files.get(PLUGINS_PATH) ?? null).plugins["page-tools"]).toEqual({
      enabled: true,
      settings: { size: 24 },
      source: "manual"
    });
    const bad = runPluginTool("page_tools_set_size", { size: 0 }, io);
    expect(bad?.error).toMatch(/size/);
    expect(
      parsePluginsFile(io.files.get(PLUGINS_PATH) ?? null).plugins["page-tools"]?.settings
    ).toEqual({ size: 24 });
  });

  it("lets a tool write site files, lists them, and refuses other .flagstage paths", () => {
    const io = memory({ [PLUGINS_PATH]: on });
    expect(runPluginTool("page_tools_note", {}, io)).toMatchObject({
      body: { before: null },
      files: ["notes/a.html"]
    });
    expect(io.files.get("notes/a.html")).toBe("<p>hi</p>");
    const sneaky = runPluginTool("page_tools_sneaky", {}, io);
    expect(sneaky?.error).toMatch(/cannot write \.flagstage/);
    expect(io.files.has(".flagstage/listings.json")).toBe(false);
    const backslash = runPluginTool("page_tools_backslash", {}, io);
    expect(backslash?.error).toMatch(/cannot write \.flagstage/);
    expect(io.files.has(".flagstage/listings.json")).toBe(false);
  });

  it("does not commit writes when a tool fails after writing", () => {
    const io = memory({ [PLUGINS_PATH]: on });
    expect(runPluginTool("page_tools_partial", {}, io)?.error).toMatch(/after write/);
    expect(io.files.has("notes/partial.html")).toBe(false);
  });

  it("does not expose staged protected files through a tool listing", () => {
    const io = memory({ [PLUGINS_PATH]: on });
    expect(runPluginTool("page_tools_set_and_list", {}, io)?.body).toEqual({ files: [] });
  });

  it("reports a tool's own error", () => {
    expect(runPluginTool("page_tools_fail", {}, memory({ [PLUGINS_PATH]: on }))).toMatchObject({
      error: "no",
      body: { error: "no" }
    });
  });
});

describe("plugin skills", () => {
  it("writes a skill file for each plugin that is on, in the site skill format", () => {
    expect(pluginSkillFiles(null).size).toBe(0);
    const files = pluginSkillFiles(on);
    const text = files.get(pluginSkillPath("page-tools"));
    expect(pluginSkillPath("page-tools")).toBe(".flagstage/skills/plugin-page-tools/SKILL.md");
    expect(text).toBe(
      '---\nname: "Page tools"\ndescription: "Uses \\"quotes\\"."\n---\n\n# Page tools\nUse it.\n'
    );
  });
});
