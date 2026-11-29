import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { PLUGINS_PATH, registerPlugin, unregisterPlugin, z } from "@flagstage/plugins";

import { runSiteTool, siteEditToolSpecs } from "./site-tools/run";
import { startSiteToolServer } from "./site-tools/server";

let root = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agent-plugin-tools-"));
  registerPlugin({
    id: "pager",
    label: "Pager",
    settings: z.object({ pageSize: z.number().int().min(1).default(10) }),
    hooks: {
      agentTools: () => [
        {
          name: "set_page_size",
          description: "Set how many items a list page shows.",
          input: { type: "object", properties: { size: { type: "integer" } } },
          run: ({ input, setSettings }) => {
            setSettings({ pageSize: (input as { size: number }).size });
            return { body: { ok: true } };
          }
        },
        {
          name: "list_pages",
          description: "List pages.",
          input: { type: "object" },
          run: ({ list }) => ({ body: { pages: list("**/*.html") } })
        }
      ]
    }
  });
});
afterEach(() => {
  unregisterPlugin("pager");
  rmSync(root, { recursive: true, force: true });
});

function write(rel: string, text: string) {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, text);
}

const on = JSON.stringify({ version: 1, plugins: { pager: { enabled: true } } });

describe("plugin tools in the editor", () => {
  it("adds a plugin's tools only when the site has the plugin on", () => {
    const core = siteEditToolSpecs(root).map((tool) => tool.name);
    expect(core).not.toContain("pager_set_page_size");
    write(PLUGINS_PATH, on);
    const names = siteEditToolSpecs(root).map((tool) => tool.name);
    expect(names).toContain("pager_set_page_size");
    expect(names).toContain("find_pages");
  });

  it("runs a plugin tool, records the settings file as applied, and keeps the file valid", () => {
    write(PLUGINS_PATH, on);
    const result = runSiteTool(root, "pager_set_page_size", { size: 24 });
    expect(result.record).toMatchObject({
      tool: "pager_set_page_size",
      mode: "apply",
      files: [PLUGINS_PATH]
    });
    expect(JSON.parse(readFileSync(join(root, PLUGINS_PATH), "utf8")).plugins.pager).toEqual({
      enabled: true,
      settings: { pageSize: 24 },
      source: "manual"
    });
    const refused = runSiteTool(root, "pager_set_page_size", { size: 0 });
    expect(refused.record.mode).toBe("read");
    expect(refused.record.error).toMatch(/pageSize/);
    expect(
      JSON.parse(readFileSync(join(root, PLUGINS_PATH), "utf8")).plugins.pager.settings
    ).toEqual({ pageSize: 24 });
  });

  it("stays inside the site and hides .flagstage from list", () => {
    write(PLUGINS_PATH, on);
    write("index.html", "<p>x</p>");
    write("news/a.html", "<p>a</p>");
    const result = runSiteTool(root, "pager_list_pages", {});
    expect(result.body).toEqual({ pages: ["index.html", "news/a.html"] });
  });

  it("does not run a tool of a plugin that is off, or an unknown tool", () => {
    expect(runSiteTool(root, "pager_set_page_size", { size: 3 }).record.error).toBe(
      "Unknown tool."
    );
    expect(existsSync(join(root, PLUGINS_PATH))).toBe(false);
  });

  it("lists the plugin tools from the tool server", async () => {
    write(PLUGINS_PATH, on);
    const server = await startSiteToolServer(root);
    try {
      const response = await fetch(`http://127.0.0.1:${server.port}/tools`, {
        headers: { authorization: `Bearer ${server.token}` }
      });
      const tools = (await response.json()) as Array<{ name: string }>;
      expect(tools.map((tool) => tool.name)).toContain("pager_set_page_size");
    } finally {
      await server.close();
    }
  });
});
