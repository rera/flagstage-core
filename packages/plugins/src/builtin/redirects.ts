import { z } from "zod";

import { parsePluginsFile, serializePluginsFile } from "../config";
import { escapeHtml, isHtmlPath, publicUrl } from "../facts";
import {
  addRules,
  formatRule,
  makeRule,
  mergeRules,
  parseRedirectMap,
  parseRuleLines,
  validateRuleLines,
  type RedirectRule
} from "../redirect-rules";
import { getPlugin, registerPlugin } from "../registry";
import type { Claim, EdgeRule, GeneratedFile } from "../types";

export const REDIRECTS_PLUGIN_ID = "redirects";

/** `source.kind` of the synthetic page an import hands to discovery, with `data.rules` of `{ fromPath, toPath }`. */
export const REDIRECT_MAP_KIND = "redirect-map";

const settingsSchema = z.object({
  rules: z
    .array(z.string())
    .max(50_000)
    .superRefine((lines, ctx) => {
      const problem = validateRuleLines(lines);
      if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
    })
    .default([])
    .describe(
      "One rule per line: the old address, then the new one, then an optional status (301, 302, 307, 308). `/old/* /new/$1` sends everything under /old/ to /new/. `/gone 410` says a page was removed. A pasted CSV row works too."
    ),
  slugChanges: z
    .boolean()
    .default(true)
    .describe("Add a 301 from the old address when an edit moves a page to a new address."),
  keepQuery: z
    .boolean()
    .default(true)
    .describe("Pass the visitor's query string on to the new address."),
  errorPages: z
    .boolean()
    .default(true)
    .describe("Build 404.html and 410.html unless the site has its own."),
  notFoundTitle: z.string().default("Page not found"),
  notFoundMessage: z
    .string()
    .default("We could not find that page. It may have moved or been removed."),
  goneTitle: z.string().default("This page is gone"),
  goneMessage: z.string().default("This page has been removed and will not come back.")
});

type Settings = z.output<typeof settingsSchema>;

/**
 * Exact addresses come before patterns, so a specific rule beats a wildcard.
 * Among patterns the one with the longer fixed start comes first, which is
 * the order a CloudFront key value store looks prefixes up in, so every host
 * agrees on which of two overlapping patterns applies.
 */
function edgeRules(settings: Settings): EdgeRule[] {
  const { rules } = parseRuleLines(settings.rules);
  const exact = rules.filter((rule) => !rule.from.includes("*"));
  const wild = rules
    .filter((rule) => rule.from.includes("*"))
    .sort((a, b) => b.from.indexOf("*") - a.from.indexOf("*"));
  return [...exact, ...wild].map((rule): EdgeRule => {
    if (rule.status === 410) return { kind: "gone", from: rule.from };
    return {
      kind: "redirect",
      from: rule.from,
      to: rule.to,
      ...(rule.status === 301 ? {} : { status: rule.status }),
      ...(settings.keepQuery ? { keepQuery: true } : {})
    };
  });
}

function errorPage(title: string, message: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
</head>
<body>
<main>
<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(message)}</p>
<p><a href="/">Go to the home page</a></p>
</main>
</body>
</html>
`;
}

function generateErrorPages(settings: Settings, has: (path: string) => boolean): GeneratedFile[] {
  if (!settings.errorPages) return [];
  const files: GeneratedFile[] = [];
  if (!has("404.html")) {
    files.push({
      path: "404.html",
      body: errorPage(settings.notFoundTitle, settings.notFoundMessage),
      contentType: "text/html; charset=utf-8"
    });
  }
  if (!has("410.html")) {
    files.push({
      path: "410.html",
      body: errorPage(settings.goneTitle, settings.goneMessage),
      contentType: "text/html; charset=utf-8"
    });
  }
  return files;
}

function rulesFromSettings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((line): line is string => typeof line === "string")
    : [];
}

/** Is the plugin on for this site, with `slugChanges` set? An edit only pays for move detection when it is. */
export function followsMoves(configText: string | null): boolean {
  const plugin = getPlugin(REDIRECTS_PLUGIN_ID);
  if (!plugin) return false;
  let entry;
  try {
    entry = parsePluginsFile(configText).plugins[REDIRECTS_PLUGIN_ID];
  } catch {
    return false;
  }
  if (!(entry?.enabled ?? plugin.defaultEnabled)) return false;
  const parsed = plugin.settings.safeParse(entry?.settings ?? {});
  return parsed.success && (parsed.data as Settings).slugChanges;
}

/**
 * Add a 301 for each page an edit moved. `configText` is the site's
 * `.flagstage/plugins.json`. Returns the new text, or null when the plugin is
 * off, `slugChanges` is off, or nothing changed. `pagesNow` are the public
 * addresses of pages the edit wrote, so a page that returns to an old address
 * is not redirected away.
 */
export function redirectsAfterMoves(
  configText: string | null,
  moves: ReadonlyArray<{ from: string; to: string }>,
  pagesNow: readonly string[] = []
): string | null {
  if (moves.length === 0 && pagesNow.length === 0) return null;
  if (!followsMoves(configText)) return null;
  const file = parsePluginsFile(configText);
  const entry = file.plugins[REDIRECTS_PLUGIN_ID];
  const rules: RedirectRule[] = [];
  for (const move of moves) {
    const rule = makeRule(move.from, move.to, 301);
    if (typeof rule !== "string") rules.push(rule);
  }
  const before = rulesFromSettings(entry?.settings?.rules);
  const after = mergeRules(before, rules, pagesNow);
  if (after.length === before.length && after.every((line, index) => line === before[index])) {
    return null;
  }
  file.plugins[REDIRECTS_PLUGIN_ID] = {
    ...entry,
    settings: { ...entry?.settings, rules: after }
  };
  return serializePluginsFile(file);
}

export const redirectsPlugin = registerPlugin({
  id: REDIRECTS_PLUGIN_ID,
  label: "Redirects",
  description:
    "Redirects with exact and wildcard patterns, gone pages, and custom 404 and 410 pages. Every site keeps its own rules. A page that moves to a new address gets a 301 from the old one.",
  version: "1",
  settings: settingsSchema,
  hooks: {
    adminPage: {
      description:
        "Paste a redirect map, one rule per line. The rules belong to this site and go live with it."
    },
    edge: ({ settings }) => edgeRules(settings as Settings),
    generate: ({ settings, readFile }) =>
      generateErrorPages(settings as Settings, (path) => readFile(path) !== null),
    discover(page) {
      if (page.source?.kind !== REDIRECT_MAP_KIND) return null;
      const data = page.source.data as { rules?: Array<{ fromPath?: unknown; toPath?: unknown }> };
      const lines: string[] = [];
      for (const item of data.rules ?? []) {
        if (typeof item.fromPath !== "string" || typeof item.toPath !== "string") continue;
        const rule = makeRule(item.fromPath, item.toPath, 301);
        if (typeof rule !== "string") lines.push(formatRule(rule));
      }
      if (lines.length === 0) return null;
      return {
        confidence: 1,
        label: "redirect map",
        config: { rules: lines },
        evidence: `${lines.length} redirect${lines.length === 1 ? "" : "s"} from the source site.`
      };
    },
    importHints(claims: Claim[], ctx) {
      const incoming: RedirectRule[] = [];
      for (const claim of claims) {
        incoming.push(...parseRuleLines(rulesFromSettings(claim.config?.rules)).rules);
      }
      const pagesNow = ctx.paths.filter(isHtmlPath).map(publicUrl);
      const before = rulesFromSettings(ctx.existing?.rules);
      const rules =
        ctx.existingSource === "manual"
          ? addRules(before, incoming, pagesNow)
          : mergeRules(before, incoming, pagesNow);
      return { enabled: true, merge: true, settings: { ...ctx.existing, rules } };
    },
    agentTools: () => [
      {
        name: "add",
        description:
          "Add one redirect. from and to are paths. A * in from matches anything and is $1 in to. Use status 410 for a page that was removed.",
        input: {
          type: "object",
          properties: {
            from: { type: "string" },
            to: { type: "string" },
            status: { type: "integer", enum: [301, 302, 307, 308, 410] }
          },
          required: ["from"],
          additionalProperties: false
        },
        run: ({ input, settings, setSettings }) => {
          const call = input as { from?: unknown; to?: unknown; status?: unknown };
          const rule = makeRule(
            typeof call.from === "string" ? call.from : "",
            typeof call.to === "string" ? call.to : "",
            typeof call.status === "number" ? call.status : 301
          );
          if (typeof rule === "string") return { body: null, error: rule };
          const current = settings as Settings;
          setSettings({ ...current, rules: mergeRules(current.rules, [rule]) });
          return { body: { ok: true, rule: formatRule(rule) } };
        }
      },
      {
        name: "import_map",
        description:
          "Add many redirects from a map. text is JSON (a list of { from, to, status } or an object of old to new) or CSV with from,to,status columns.",
        input: {
          type: "object",
          properties: { text: { type: "string" } },
          required: ["text"],
          additionalProperties: false
        },
        run: ({ input, settings, setSettings }) => {
          const text = (input as { text?: unknown }).text;
          if (typeof text !== "string") return { body: null, error: "Give the map as text." };
          const { rules, errors } = parseRedirectMap(text);
          if (rules.length === 0) {
            return {
              body: null,
              error: errors[0]
                ? `No rules were added. ${errors[0].message}`
                : "The map has no rules."
            };
          }
          const current = settings as Settings;
          setSettings({ ...current, rules: mergeRules(current.rules, rules) });
          return { body: { added: rules.length, skipped: errors.slice(0, 20) } };
        }
      },
      {
        name: "remove",
        description: "Remove the redirect that starts at this path.",
        input: {
          type: "object",
          properties: { from: { type: "string" } },
          required: ["from"],
          additionalProperties: false
        },
        run: ({ input, settings, setSettings }) => {
          const from = (input as { from?: unknown }).from;
          if (typeof from !== "string") return { body: null, error: "Give the path to remove." };
          const current = settings as Settings;
          const rules = current.rules.filter((line) => {
            const parsed = parseRuleLines([line]).rules[0];
            return parsed?.from !== from.trim();
          });
          if (rules.length === current.rules.length) {
            return { body: null, error: `No redirect starts at ${from}.` };
          }
          setSettings({ ...current, rules });
          return { body: { ok: true } };
        }
      }
    ],
    skills: () => [
      {
        slug: "redirects",
        name: "Redirects",
        description: "How redirects and moved pages are handled on this site.",
        body: [
          "# Redirects",
          "",
          "- Redirects belong to the Redirects plugin. Do not write redirect pages, meta refresh tags, or scripts.",
          "- Use the Redirects tools to add a rule or import a map. A `*` in the old path matches anything and is `$1` in the new one.",
          "- When you move a page to a new address, move the file and leave the rest. The site adds a 301 from the old address when it saves the change.",
          "- The site's 404 and 410 pages are `404.html` and `410.html`. Edit those files to change what a visitor sees."
        ].join("\n")
      }
    ]
  }
});
