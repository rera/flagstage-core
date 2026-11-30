import type { ReactNode } from "react";

import { PageHeader, StatRow } from "@flagstage/ui";

import { Page } from "./page";

export function AdminPage({
  title,
  description,
  actions,
  stats,
  children
}: {
  title: string;
  description: string;
  actions?: ReactNode;
  stats?: Array<{ label: string; value: string; title?: string }>;
  children: ReactNode;
}) {
  return (
    <Page>
      <PageHeader title={title} description={description} actions={actions} />
      {stats && stats.length > 0 ? (
        <StatRow
          items={stats.map((stat) => ({
            label: stat.label,
            value: <span title={stat.title}>{stat.value}</span>
          }))}
        />
      ) : null}
      {children}
    </Page>
  );
}
