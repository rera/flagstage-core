import { Button, PageHeader, SettingsSection, fieldClass } from "@flagstage/ui";
import { zoneTitle } from "@flagstage/publish/when";
import { can } from "@flagstage/core";

import { updateSiteTimeZoneAction } from "../../../../../../../src/actions";
import { requireSite } from "../../../../../../../src/guard";
import { DeleteSiteForm } from "../../../../../../../src/delete-site-form";
import { Page } from "../../../../../../../src/page";
import { SiteSettingsNav } from "../../../../../../../src/site-settings-nav";

const ZONES = [
  "America/Los_Angeles",
  "America/Denver",
  "America/Phoenix",
  "America/Chicago",
  "America/New_York",
  "America/Anchorage",
  "Pacific/Honolulu",
  "Europe/London",
  "Europe/Paris",
  "Europe/Berlin",
  "Asia/Tokyo",
  "Asia/Singapore",
  "Australia/Sydney",
  "UTC"
];

export default async function SiteSettingsPage({
  params,
  searchParams
}: {
  params: Promise<{ accountSlug: string; siteId: string }>;
  searchParams: Promise<{ error?: string; delete?: string }>;
}) {
  const { accountSlug, siteId } = await params;
  const query = await searchParams;
  const { principal, site: found } = await requireSite(accountSlug, siteId);
  const zones = ZONES.includes(found.timeZone) ? ZONES : [found.timeZone, ...ZONES];
  const canManage = can(principal, "site.manage", {
    accountId: found.accountId,
    siteId: found.id
  });
  return (
    <Page>
      <PageHeader title="Settings" description={`Settings for ${found.name}.`} />
      <SiteSettingsNav base={`/a/${accountSlug}/sites/${found.id}`} current="settings" />
      {query.error ? (
        <p className="text-sm text-destructive">That time zone was not recognized.</p>
      ) : null}
      <SettingsSection
        title="Time zone"
        description={`${found.name} uses ${zoneTitle(found.timeZone)} for scheduled publishes.`}
      >
        {canManage ? (
          <form action={updateSiteTimeZoneAction} className="space-y-4">
            <input type="hidden" name="siteId" value={found.id} />
            <input type="hidden" name="accountId" value={found.accountId} />
            <label className="block space-y-2 text-sm font-medium">
              Time zone
              <select name="timeZone" defaultValue={found.timeZone} className={fieldClass}>
                {zones.map((zone) => (
                  <option key={zone} value={zone}>
                    {zoneTitle(zone)} ({zone})
                  </option>
                ))}
              </select>
            </label>
            <Button type="submit">Save time zone</Button>
          </form>
        ) : (
          <p className="text-sm text-muted-foreground">{zoneTitle(found.timeZone)}</p>
        )}
      </SettingsSection>
      {canManage ? (
        <SettingsSection
          id="danger-zone"
          title={<span className="text-destructive">Delete site</span>}
          description="This removes the site, its pages, history, people, and published files. It cannot be undone."
        >
          {query.delete === "name" ? (
            <p className="text-sm text-destructive">The name did not match.</p>
          ) : null}
          {query.delete === "importing" ? (
            <p className="text-sm text-destructive">
              An import is still running. Delete the site after it finishes.
            </p>
          ) : null}
          {query.delete === "publishing" ? (
            <p className="text-sm text-destructive">
              A publish is still running. Delete the site after it finishes.
            </p>
          ) : null}
          <DeleteSiteForm siteId={found.id} siteName={found.name} />
        </SettingsSection>
      ) : null}
    </Page>
  );
}
