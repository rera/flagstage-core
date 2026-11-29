import { parsePluginsFile, resolvePlugins, type ResolvedPlugin } from "./config";
import type { SecretResolver } from "./secrets";
import type { SiteInfo } from "./types";

export type PublishRunOptions = {
  /** Text of the live snapshot's `.flagstage/plugins.json`, or null. */
  configText: string | null;
  site: SiteInfo & { siteId: string };
  /** Read a file of the snapshot that just went live. */
  readFile(path: string): Promise<Uint8Array | null>;
  secrets: SecretResolver;
  /** What each plugin's publish hook returned as `state` last time. */
  states?: ReadonlyMap<string, unknown>;
  fetch?: typeof fetch;
  log?(message: string): void;
};

export type PublishOutcome = {
  plugin: string;
  ok: boolean;
  /** One line for the plugin's page. */
  summary: string;
  /** The state to keep for the next publish. */
  state: unknown;
};

function active(configText: string | null): ResolvedPlugin[] {
  try {
    return resolvePlugins(parsePluginsFile(configText)).filter(
      (item) => item.enabled && typeof item.plugin.hooks.publish === "function"
    );
  } catch {
    return [];
  }
}

/** Does this site config turn on a plugin that has a publish hook? */
export function hasPublishHooks(configText: string | null): boolean {
  return active(configText).length > 0;
}

/**
 * Run every enabled plugin's `publish` hook, one after the other. A hook that
 * fails is an outcome, not an error: the site is already live, and the next
 * publish runs the hook again. Secret values a hook read are scrubbed from
 * what is returned and logged.
 */
export async function runPublishHooks(options: PublishRunOptions): Promise<PublishOutcome[]> {
  const outcomes: PublishOutcome[] = [];
  for (const item of active(options.configText)) {
    const { plugin } = item;
    const read = new Set<string>();
    const scrub = (text: string) =>
      [...read].reduce((out, value) => out.split(value).join("[hidden]"), text);
    const previous = options.states?.get(plugin.id);
    try {
      const result = await plugin.hooks.publish?.({
        settings: item.settings,
        site: options.site,
        state: previous,
        readFile: options.readFile,
        fetch: options.fetch ?? fetch,
        secret: async (name) => {
          if (!Object.hasOwn(plugin.secrets, name)) return undefined;
          const value = await options.secrets(options.site.siteId, plugin.id, name);
          if (value) read.add(value);
          return value;
        },
        log: (message) => options.log?.(`[${plugin.id}] ${scrub(message)}`)
      });
      const failed = result?.error !== undefined;
      outcomes.push({
        plugin: plugin.id,
        ok: !failed,
        summary: scrub(result?.error ?? result?.summary ?? ""),
        state: result?.state === undefined ? previous : result.state
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : "The publish step failed.";
      outcomes.push({ plugin: plugin.id, ok: false, summary: scrub(detail), state: previous });
    }
  }
  return outcomes;
}
