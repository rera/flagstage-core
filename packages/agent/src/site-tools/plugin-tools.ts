import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync
} from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";

import {
  PLUGINS_PATH,
  pluginToolSpecs,
  runPluginTool,
  type PluginToolSpec,
  type WorkspaceIO
} from "@flagstage/plugins";

import { pathMatchesGlob } from "./html";

function inside(root: string, rel: string): string | null {
  const cleaned = rel.replaceAll("\\", "/").replace(/^\/+/, "");
  if (!cleaned || cleaned.split("/").some((part) => part === "" || part === "." || part === "..")) {
    return null;
  }
  const abs = join(root, ...cleaned.split("/"));
  const back = relative(root, abs);
  if (back.startsWith("..") || isAbsolute(back)) return null;
  return abs;
}

function walk(dir: string, root: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (name === ".opencode" || name === "node_modules") continue;
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) walk(abs, root, out);
    else out.push(relative(root, abs).replaceAll("\\", "/"));
  }
}

function workspaceIO(root: string): WorkspaceIO {
  return {
    read(path) {
      const abs = inside(root, path);
      if (!abs || !existsSync(abs) || !statSync(abs).isFile()) return null;
      return readFileSync(abs, "utf8");
    },
    write(path, text) {
      const abs = inside(root, path);
      if (!abs) throw new Error(`${path} is not inside the site.`);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, text);
    },
    list(glob) {
      const all: string[] = [];
      walk(root, root, all);
      return all
        .filter((path) => !path.startsWith(".flagstage/"))
        .filter((path) => (glob ? pathMatchesGlob(path, glob) : true))
        .sort();
    }
  };
}

/** Tools from the plugins that are on in this workspace. */
export function pluginSiteToolSpecs(root: string | undefined): PluginToolSpec[] {
  if (!root) return [];
  const io = workspaceIO(root);
  return pluginToolSpecs(io.read(PLUGINS_PATH));
}

export function runPluginSiteTool(
  root: string,
  name: string,
  input: unknown
): { body: unknown; files: string[]; error?: string } | null {
  return runPluginTool(name, input, workspaceIO(root));
}
