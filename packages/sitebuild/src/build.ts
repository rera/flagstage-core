import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";

import { PLUGINS_PATH, PluginBuild, PluginBuildError, PluginConfigError } from "@flagstage/plugins";

import {
  ALERTS_SCRIPT_HASH,
  ALERTS_SCRIPT_PATH,
  alertsScriptBytes,
  withAlertsScript
} from "./alerts-script";
import { SiteBuildError } from "./errors";
import { articleFrom, fsListingsSource, renderListingsFrom, type ListingArticle } from "./listings";
import { diffManifests, manifestFrom, sha256 } from "./manifest";
import { createStitcher, listIncludes } from "./stitch";
import type { BuildDiff, BuildIndex, BuildResult, BuildSiteOptions } from "./types";

/** Directory names omitted from public output, at any depth. */
export const PRIVATE_DIRECTORIES = ["_inc", "_templates", ".flagstage"] as const;

const PRIVATE = new Set<string>(PRIVATE_DIRECTORIES);
const INCLUDE_MARK = Buffer.from("<!--#include");

/**
 * Resolve SSI includes in `sourceDir` and write public files to `outputDir`.
 *
 * Publish and preview should call this on the snapshot source tree, then upload
 * or serve the output. Includes are resolved here and never on the request path.
 * When `.flagstage/listings.json` is present, listing pages are written into
 * the output after the stitch. They are not written back to the source. Drift
 * and lost-content checks run beside this build, on publish, and nothing here
 * talks to object storage.
 *
 * Source pages pull in shared chrome with directives:
 *
 * ```html
 * <!--#include virtual="/_inc/header.html" -->
 * <!--#include virtual="/_inc/header.html" active="/news" -->
 * ```
 *
 * `virtual` is a site-root path and must name a file inside `/_inc/`. Nested
 * includes are resolved. A missing file or a cycle throws {@link SiteBuildError}.
 * `active` rewrites the first exact `<a href="/news">` in that fragment to
 * `<a href="/news" class="active" aria-current="page">`. The rewrite is a string
 * splice after nested includes are resolved, not an HTML parse, so the include
 * should keep the nav link in that exact form.
 *
 * Directories named `_inc`, `_templates`, and `.flagstage` are omitted.
 * Other regular files are copied unchanged. Symbolic links are not followed.
 *
 * The manifest maps each output key (relative, `/`-separated, no leading slash)
 * to the sha256 of its bytes. Pass the previous manifest as `previous` and
 * publish from `result.diff`: upload `changed`, copy `unchanged` from the
 * previous snapshot, and delete `removed`. The output directory is always a
 * full tree. A thrown error leaves `outputDir` as it was.
 *
 * Synchronous. Run it from the publish or import task, not a request handler.
 */
export function buildSite(options: BuildSiteOptions): BuildResult {
  const source = existingSource(options.sourceDir);
  const output = resolve(options.outputDir);
  assertOutputDir(source, output);

  const parent = dirname(output);
  mkdirSync(parent, { recursive: true });
  const temp = mkdtempSync(join(parent, `.${basename(output)}-sitebuild-`));
  const made = new Set<string>();
  try {
    const stitcher = createStitcher(source);
    const hashes = new Map<string, string>();
    const stitchedKeys = new Set<string>();
    const includes: Record<string, string[]> = {};
    const plugins = pluginsFor(source, options.plugins?.site);
    const wantsListings = existsSync(join(source, ".flagstage", "listings.json"));
    const articles: Record<string, ListingArticle> = {};
    for (const rel of listFiles(source)) {
      const body = readSource(source, rel);
      let outputBody = body;
      let text: string | null = null;
      if (body.includes(INCLUDE_MARK)) {
        const raw = body.toString("utf8");
        text = stitcher.stitch(raw, rel);
        includes[rel] = listIncludes(raw, rel);
        outputBody = Buffer.from(text, "utf8");
        stitchedKeys.add(rel);
      }
      if (wantsListings && isHtml(rel)) {
        const article = articleFrom(rel, text ?? body.toString("utf8"));
        if (article) articles[rel] = article;
      }
      if (plugins && isHtml(rel)) {
        outputBody = Buffer.from(
          withPlugins(() => plugins.page(rel, outputBody.toString("utf8"))),
          "utf8"
        );
      }
      if (isHtml(rel)) outputBody = withAlertsScript(outputBody);
      writeOutput(temp, rel, outputBody, made);
      hashes.set(rel, sha256(outputBody));
    }
    const listingKeys: string[] = [];
    if (wantsListings) {
      for (const file of renderListingsFrom(fsListingsSource(source), Object.values(articles))) {
        listingKeys.push(file.rel);
        let text = file.html;
        if (text.includes("<!--#include")) {
          text = stitcher.stitch(text, file.rel);
          stitchedKeys.add(file.rel);
        } else {
          stitchedKeys.delete(file.rel);
        }
        const outputBody = withAlertsScript(
          Buffer.from(plugins ? withPlugins(() => plugins.transform(file.rel, text)) : text, "utf8")
        );
        writeOutput(temp, file.rel, outputBody, made);
        hashes.set(file.rel, sha256(outputBody));
      }
    }
    const generatedKeys: string[] = [];
    if (plugins) {
      const generated = withPlugins(() =>
        plugins.finish({
          prepare: (path, html) => {
            if (!html.includes("<!--#include")) return html;
            stitchedKeys.add(path);
            return stitcher.stitch(html, path);
          }
        })
      );
      for (const file of generated) {
        if (hashes.has(file.path) && !file.replaces) {
          throw new SiteBuildError(
            "bad-plugins",
            `A plugin generated ${file.path}, which the site already has.`
          );
        }
        const generatedBody = Buffer.from(file.body);
        const outputBody = isHtml(file.path) ? withAlertsScript(generatedBody) : generatedBody;
        writeOutput(temp, file.path, outputBody, made);
        hashes.set(file.path, sha256(outputBody));
        generatedKeys.push(file.path);
      }
    }
    if (!hashes.has(ALERTS_SCRIPT_PATH)) {
      const script = alertsScriptBytes();
      writeOutput(temp, ALERTS_SCRIPT_PATH, script, made);
      hashes.set(ALERTS_SCRIPT_PATH, sha256(script));
      generatedKeys.push(ALERTS_SCRIPT_PATH);
    }
    const manifest = manifestFrom(hashes);
    const index: BuildIndex = {
      version: 1,
      includes,
      nested: nestedIncludes(source),
      ...(wantsListings ? { articles } : {}),
      listings: [...new Set([...listingKeys, ...generatedKeys])].sort(),
      alertsScript: ALERTS_SCRIPT_HASH,
      ...(plugins
        ? { plugins: { fingerprint: plugins.fingerprint, pages: plugins.indexed() } }
        : {})
    };
    const diff: BuildDiff = options.previous
      ? diffManifests(options.previous, manifest)
      : { changed: Object.keys(manifest.files).sort(), removed: [], unchanged: [] };
    rmSync(output, { recursive: true, force: true });
    renameSync(temp, output);
    return { manifest, diff, files: hashes.size, stitched: stitchedKeys.size, index };
  } catch (error) {
    rmSync(temp, { recursive: true, force: true });
    throw error;
  }
}

/** The fragments each file under `_inc/` names directly, keyed by its `/_inc/...` path. */
function nestedIncludes(source: string): Record<string, string[]> {
  const nested: Record<string, string[]> = {};
  const root = join(source, "_inc");
  if (!existsSync(root)) return nested;
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop();
    if (dir === undefined) break;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(abs);
        continue;
      }
      if (!entry.isFile()) continue;
      const rel = toPosix(relative(source, abs));
      const body = readSource(source, rel);
      if (!body.includes(INCLUDE_MARK)) continue;
      try {
        nested[`/${rel}`] = listIncludes(body.toString("utf8"), rel);
      } catch (error) {
        // A fragment nothing includes does not fail a build, so it does not fail here either.
        if (!(error instanceof SiteBuildError)) throw error;
      }
    }
  }
  return nested;
}

/** The plugin run for a site's config, or null when no enabled plugin has a build hook. */
export function pluginBuildFor(
  configText: string | null,
  site: { siteId?: string; appOrigin?: string } | undefined,
  readFile: (rel: string) => string | null
): PluginBuild | null {
  return withPlugins(() => PluginBuild.create({ configText, site, readFile }));
}

function pluginsFor(source: string, site: { siteId?: string; appOrigin?: string } | undefined) {
  const file = join(source, ".flagstage", "plugins.json");
  let configText: string | null = null;
  try {
    configText = existsSync(file) ? readFileSync(file, "utf8") : null;
  } catch {
    configText = null;
  }
  return withPlugins(() =>
    PluginBuild.create({
      configText,
      site,
      readFile: (rel) => {
        if (rel.startsWith("/") || rel.split("/").some((part) => part === "..")) return null;
        try {
          return readFileSync(join(source, rel), "utf8");
        } catch {
          return null;
        }
      }
    })
  );
}

export function withPlugins<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error instanceof PluginConfigError || error instanceof PluginBuildError) {
      throw new SiteBuildError("bad-plugins", `${error.message} (${PLUGINS_PATH})`);
    }
    throw error;
  }
}

function existingSource(sourceDir: string): string {
  const source = resolve(sourceDir);
  let info;
  try {
    info = statSync(source);
  } catch {
    throw new SiteBuildError("bad-path", `Source directory not found: ${source}`);
  }
  if (!info.isDirectory()) {
    throw new SiteBuildError("bad-path", `Source path is not a directory: ${source}`);
  }
  return source;
}

function assertOutputDir(source: string, output: string): void {
  if (output === parse(output).root) {
    throw new SiteBuildError("bad-path", "Refusing to replace the filesystem root");
  }
  if (isInside(source, output) || isInside(output, source)) {
    throw new SiteBuildError(
      "bad-path",
      `Output directory must be outside the source directory (${source})`
    );
  }
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  if (rel === "") return true;
  if (isAbsolute(rel)) return false;
  return !rel.split(sep).includes("..");
}

function listFiles(source: string): string[] {
  const rels: string[] = [];
  const stack = [source];
  while (stack.length > 0) {
    const dir = stack.pop();
    if (dir === undefined) break;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "." || entry.name === "..") continue;
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!PRIVATE.has(entry.name)) stack.push(abs);
        continue;
      }
      if (!entry.isFile()) continue;
      const rel = toPosix(relative(source, abs));
      assertSafeRel(rel);
      rels.push(rel);
    }
  }
  rels.sort();
  return rels;
}

function assertSafeRel(rel: string): void {
  if (
    rel === "" ||
    rel.startsWith("/") ||
    rel.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new SiteBuildError("bad-path", `Refusing to publish "${rel}"`);
  }
}

function readSource(source: string, rel: string): Buffer {
  try {
    return readFileSync(join(source, rel));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new SiteBuildError("bad-path", `Could not read ${rel}: ${detail}`);
  }
}

function writeOutput(root: string, rel: string, body: Buffer, made: Set<string>): void {
  const abs = join(root, rel);
  const dir = dirname(abs);
  if (!made.has(dir)) {
    mkdirSync(dir, { recursive: true });
    made.add(dir);
  }
  writeFileSync(abs, body);
}

function toPosix(rel: string): string {
  return sep === "/" ? rel : rel.split(sep).join("/");
}

function isHtml(rel: string): boolean {
  const lower = rel.toLowerCase();
  return lower.endsWith(".html") || lower.endsWith(".htm");
}
