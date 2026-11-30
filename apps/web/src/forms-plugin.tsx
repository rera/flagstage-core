import type { ReactNode } from "react";

import { PageHeader } from "@flagstage/ui";

import { Page } from "./page";
import { tabLinkClass, tabNavClass } from "./tab-nav";

const tabs = [
  { id: "submissions", path: "/plugins/forms", label: "Submissions" },
  { id: "settings", path: "/plugins/forms/settings", label: "Settings" }
] as const;

export type FormsPluginTab = (typeof tabs)[number]["id"];

export function FormsPluginFrame({
  site,
  base,
  current,
  children
}: {
  site: { name: string; status: string; slug: string };
  base: string;
  current: FormsPluginTab;
  children: ReactNode;
}) {
  return (
    <Page>
      <div>
        <a href={`${base}/plugins`} className="text-sm font-medium text-primary hover:underline">
          <span aria-hidden>← </span>Plugins
        </a>
        <div className="mt-2">
          <PageHeader title="Forms" description="Submissions from forms on this site." />
        </div>
      </div>
      <nav className={tabNavClass} aria-label="Forms">
        {tabs.map((tab) => {
          const on = tab.id === current;
          return (
            <a
              key={tab.id}
              href={`${base}${tab.path}`}
              aria-current={on ? "page" : undefined}
              className={tabLinkClass(on)}
            >
              {tab.label}
            </a>
          );
        })}
      </nav>
      {children}
    </Page>
  );
}
