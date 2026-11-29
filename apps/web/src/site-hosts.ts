import { eq } from "drizzle-orm";

import { loadConfig } from "@flagstage/config";
import { orgSettings, site, siteDomain } from "@flagstage/db";

import { database } from "./guard";

/** Hostnames a site's pages are served from. Cross-origin calls to the app are allowed from these. */
export async function hostsFor(siteId: string): Promise<string[]> {
  const db = database();
  const sites = await db.select().from(site).where(eq(site.id, siteId)).limit(1);
  const found = sites[0];
  if (!found) return [];
  const domains = await db.select().from(siteDomain).where(eq(siteDomain.siteId, siteId));
  const settings = await db.select().from(orgSettings).limit(1);
  const base = settings[0]?.baseDomain || new URL(loadConfig().APP_URL).hostname;
  return [...domains.map((domain) => domain.hostname), `${found.slug}.${base}`];
}
