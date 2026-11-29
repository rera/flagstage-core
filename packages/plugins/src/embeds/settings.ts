import { z } from "zod";

import { parsePluginsFile } from "../config";

export const EMBEDS_PLUGIN_ID = "embeds";

export const embedSettingsSchema = z.object({
  providers: z
    .array(z.string())
    .default([])
    .describe(
      "Limit embeds to these services, by id (youtube, vimeo, spotify, soundcloud, dailymotion, loom) or host. Leave empty to allow any service that supports oEmbed. Other addresses stay plain links."
    ),
  privacy: z
    .boolean()
    .default(true)
    .describe(
      "Use each service's privacy-friendly player, such as youtube-nocookie.com and Vimeo with do-not-track."
    ),
  facade: z
    .boolean()
    .default(true)
    .describe(
      "Show a thumbnail and a play button, and load the player only when a visitor presses play. Off puts the player on the page as soon as the visitor grants consent."
    ),
  consent: z
    .enum(["functional", "marketing"])
    .default("functional")
    .describe("The consent category a visitor must grant before the play button replaces the link.")
});

export type EmbedSettings = z.output<typeof embedSettingsSchema>;

/**
 * The settings embeds run with for a site, from the text of
 * `.flagstage/plugins.json`. Null when the site has not turned Embeds on or
 * its settings are not valid, so nothing in a page is rewritten.
 */
export function embedSettingsFrom(configText: string | null | undefined): EmbedSettings | null {
  let entry;
  try {
    entry = parsePluginsFile(configText).plugins[EMBEDS_PLUGIN_ID];
  } catch {
    return null;
  }
  if (entry?.enabled !== true) return null;
  const parsed = embedSettingsSchema.safeParse(entry.settings ?? {});
  return parsed.success ? parsed.data : null;
}

/** May the site embed this service? An empty list allows every service. */
export function providerAllowed(
  settings: Pick<EmbedSettings, "providers">,
  providerId: string | null,
  host: string
): boolean {
  if (settings.providers.length === 0) return true;
  const bare = host.toLowerCase().replace(/^www\./, "");
  return settings.providers.some((entry) => {
    const name = entry
      .trim()
      .toLowerCase()
      .replace(/^www\./, "");
    return name === providerId || name === bare;
  });
}
