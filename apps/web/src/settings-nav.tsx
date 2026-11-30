import type { ReactNode } from "react";

import { PageHeader } from "@flagstage/ui";

import { Page } from "./page";
import { tabLinkClass, tabNavClass } from "./tab-nav";

const links = [
  { id: "install", href: "/admin/settings", label: "This install" },
  { id: "importer", href: "/admin/settings/importer", label: "Importer" },
  { id: "editor", href: "/admin/settings/editor", label: "Editor" },
  { id: "brand", href: "/admin/settings/brand", label: "Branding" }
] as const;

export type SettingsTab = (typeof links)[number]["id"];

export function SettingsPage({
  current,
  description,
  children
}: {
  current: SettingsTab;
  description: string;
  children: ReactNode;
}) {
  return (
    <Page>
      <PageHeader title="Settings" description={description} />
      <nav className={tabNavClass} aria-label="Settings">
        {links.map((link) => {
          const on = link.id === current;
          return (
            <a
              key={link.id}
              href={link.href}
              aria-current={on ? "page" : undefined}
              className={tabLinkClass(on)}
            >
              {link.label}
            </a>
          );
        })}
      </nav>
      <div className="space-y-8">{children}</div>
    </Page>
  );
}
