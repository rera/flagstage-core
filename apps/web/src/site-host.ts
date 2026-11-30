import { loadConfig, siteDefaultHost } from "@flagstage/config";

/** The hostname a site answers on before it has a custom domain. */
export function liveHost(slug: string): string {
  return siteDefaultHost(loadConfig(), slug);
}
