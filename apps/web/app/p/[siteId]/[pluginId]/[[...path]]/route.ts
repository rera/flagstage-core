import { loadConfig } from "@flagstage/config";
import { pluginSecretResolver, pluginSecretsKey } from "@flagstage/core";
import { corsHeaders, takeToken } from "@flagstage/forms";
import {
  PluginConfigError,
  PluginRouteError,
  getPlugin,
  parseSettings,
  runPluginRoute,
  validateRoutes
} from "@flagstage/plugins";
import { ensurePlugins } from "@flagstage/publish";

import { database } from "../../../../../src/guard";
import { readLivePluginsFile } from "../../../../../src/plugin-config";
import { hostsFor } from "../../../../../src/site-hosts";

type Context = { params: Promise<{ siteId: string; pluginId: string; path?: string[] }> };

function text(status: number, message: string, headers: Headers): Response {
  headers.set("content-type", "application/json");
  return new Response(JSON.stringify({ error: message }), { status, headers });
}

export async function OPTIONS(request: Request, context: Context) {
  const { siteId } = await context.params;
  const headers = corsHeaders(request.headers.get("origin"), await hostsFor(siteId));
  headers.set("access-control-allow-methods", "GET, POST, OPTIONS");
  return new Response(null, { status: 204, headers });
}

async function handle(request: Request, context: Context): Promise<Response> {
  const { siteId, pluginId, path } = await context.params;
  const headers = corsHeaders(request.headers.get("origin"), await hostsFor(siteId));
  headers.set("access-control-allow-methods", "GET, POST, OPTIONS");
  await ensurePlugins();
  const plugin = getPlugin(pluginId);
  const file = plugin ? await readLivePluginsFile(siteId) : null;
  const entry = file?.plugins[pluginId];
  if (!plugin || !file || !(entry?.enabled ?? plugin.defaultEnabled)) {
    return text(404, "Not found.", headers);
  }
  const site = { siteId, appOrigin: loadConfig().APP_URL };
  let settings: unknown;
  let routes;
  try {
    settings = parseSettings(plugin, entry?.settings);
    routes = plugin.hooks.routes?.({ settings, site }) ?? [];
    validateRoutes(plugin, routes);
  } catch (error) {
    if (error instanceof PluginConfigError || error instanceof PluginRouteError) {
      return text(503, "This plugin is not set up correctly.", headers);
    }
    throw error;
  }
  if (routes.length === 0) return text(404, "Not found.", headers);
  const ip =
    (request.headers.get("x-forwarded-for") ?? "0.0.0.0").split(",")[0]?.trim() ?? "0.0.0.0";
  const db = database();
  if (!(await takeToken(db, `plugin:${siteId}:${pluginId}:${ip}`, 120, new Date()))) {
    return text(429, "Slow down.", headers);
  }
  const response = await runPluginRoute({
    plugin,
    settings,
    site,
    routes,
    request,
    path: (path ?? []).join("/"),
    secrets: pluginSecretResolver(db, pluginSecretsKey(loadConfig()))
  });
  const out = new Headers(response.headers);
  for (const [name, value] of headers) out.set(name, value);
  return new Response(response.body, { status: response.status, headers: out });
}

export const GET = handle;
export const POST = handle;
