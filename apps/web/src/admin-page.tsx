import type { ReactNode } from "react";

import { PageHeader } from "@flagstage/ui";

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
        <div
          className={stats.length > 2 ? "grid gap-3 sm:grid-cols-3" : "grid gap-3 sm:grid-cols-2"}
        >
          {stats.map((stat) => (
            <div
              key={stat.label}
              className="rounded-[10px] border border-border bg-card px-4 py-3 shadow-sm"
            >
              <p className="text-xs font-medium text-muted-foreground">{stat.label}</p>
              <p
                title={stat.title}
                className={
                  stat.value.length > 18
                    ? "mt-1 text-sm font-semibold tracking-tight break-all"
                    : "mt-1 text-2xl font-semibold tracking-tight"
                }
              >
                {stat.value}
              </p>
            </div>
          ))}
        </div>
      ) : null}
      {children}
    </Page>
  );
}
