import { redirect } from "next/navigation";

import { settingsTabPath } from "./site-settings-path";
import { tabLinkClass, tabNavClass } from "./tab-nav";

const links = [
  { id: "people", path: "/settings/people", label: "People" },
  { id: "skills", path: "/settings/skills", label: "Skills" },
  { id: "domain", path: "/settings/domain", label: "Domains" },
  { id: "settings", path: "/settings", label: "Settings" }
] as const;

export type SiteSettingsTab = (typeof links)[number]["id"];

export function redirectToSettingsTab(
  accountSlug: string,
  siteId: string,
  tab: Exclude<SiteSettingsTab, "settings">,
  query: Record<string, string | string[] | undefined> = {}
): never {
  redirect(settingsTabPath(accountSlug, siteId, tab, query));
}

export function SiteSettingsNav({ base, current }: { base: string; current: SiteSettingsTab }) {
  return (
    <nav className={tabNavClass} aria-label="Settings">
      {links.map((link) => {
        const on = link.id === current;
        return (
          <a
            key={link.id}
            href={`${base}${link.path}`}
            aria-current={on ? "page" : undefined}
            className={tabLinkClass(on)}
          >
            {link.label}
          </a>
        );
      })}
    </nav>
  );
}
