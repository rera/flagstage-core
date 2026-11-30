import { eq } from "drizzle-orm";

import { site, siteDomain } from "@flagstage/db";

import { database } from "./guard";
import { liveHost } from "./site-host";

/** Hostnames a site's pages are served from. Cross-origin calls to the app are allowed from these. */
export async function hostsFor(siteId: string): Promise<string[]> {
  const db = database();
  const sites = await db.select().from(site).where(eq(site.id, siteId)).limit(1);
  const found = sites[0];
  if (!found) return [];
  const domains = await db.select().from(siteDomain).where(eq(siteDomain.siteId, siteId));
  return [...domains.map((domain) => domain.hostname), liveHost(found.slug)];
}
