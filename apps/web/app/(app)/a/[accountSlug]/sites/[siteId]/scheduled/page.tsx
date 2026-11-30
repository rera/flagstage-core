import { redirect } from "next/navigation";

import { requireSite } from "../../../../../../../src/guard";

/** The page was called Scheduled before it also listed alerts. Old links still land on it. */
export default async function ScheduledRedirect({
  params,
  searchParams
}: {
  params: Promise<{ accountSlug: string; siteId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { accountSlug, siteId } = await params;
  const { site: found } = await requireSite(accountSlug, siteId);
  const url = new URL(`/a/${accountSlug}/sites/${found.id}/schedule`, "http://local");
  for (const [key, value] of Object.entries(await searchParams)) {
    if (typeof value === "string") url.searchParams.set(key, value);
  }
  redirect(`${url.pathname}${url.search}`);
}
