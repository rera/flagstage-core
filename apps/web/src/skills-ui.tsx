import type { ReactNode } from "react";

import { Button, PageHeader, Panel } from "@flagstage/ui";

import { LocalTime } from "./local-time";
import { Page } from "./page";
import { SkillDocumentEditor } from "./skill-doc-editor";

export type SkillCard = {
  slug: string;
  name: string;
  description: string;
  body: string;
};

export type SkillHistoryItem = {
  name: string;
  action: string;
  at: string;
  note: string;
};

export function SkillList({
  skills,
  hrefFor
}: {
  skills: SkillCard[];
  hrefFor: (skill: SkillCard) => string;
}) {
  return (
    <Panel flush>
      <ul className="divide-y divide-border">
        {skills.map((skill) => (
          <li key={skill.slug}>
            <a
              href={hrefFor(skill)}
              className="flex items-center justify-between gap-4 px-4 py-3 hover:bg-muted/60"
            >
              <span className="min-w-0">
                <span className="block text-sm font-semibold">{skill.name}</span>
                {skill.description ? (
                  <span className="mt-0.5 block text-sm leading-relaxed text-muted-foreground">
                    {skill.description}
                  </span>
                ) : null}
              </span>
              <span className="shrink-0 text-sm font-medium text-primary">Edit</span>
            </a>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

export function SkillEditor({
  skill,
  source,
  backHref,
  backLabel,
  scope,
  readOnly = false,
  saveAction,
  history,
  actions
}: {
  skill: SkillCard;
  /** The skill file, front matter included. */
  source: string;
  backHref: string;
  backLabel: string;
  scope: string;
  readOnly?: boolean;
  saveAction?: string;
  history: SkillHistoryItem[];
  actions?: ReactNode;
}) {
  return (
    <Page>
      <div>
        <a href={backHref} className="text-sm font-medium text-primary hover:underline">
          {backLabel}
        </a>
        <div className="mt-2">
          <PageHeader title={skill.name} description={scope} actions={actions} />
        </div>
      </div>
      {readOnly ? (
        <p className="rounded-[10px] border border-border bg-[var(--wash)] px-4 py-3 text-sm">
          View only. You can read this skill and its history.
        </p>
      ) : null}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.45fr)_minmax(16rem,0.8fr)]">
        <form
          className="min-w-0 space-y-4"
          action={readOnly ? undefined : saveAction}
          method="post"
        >
          <SkillDocumentEditor source={source} label={skill.name} readOnly={readOnly} />
          {readOnly ? null : (
            <div className="flex justify-end gap-2">
              <a
                href={backHref}
                className="inline-flex h-9 items-center justify-center rounded-md border border-border bg-background px-4 text-sm font-medium hover:bg-accent"
              >
                Cancel
              </a>
              <Button type="submit">Save</Button>
            </div>
          )}
        </form>
        <Panel title="History" flush>
          <ol className="divide-y divide-border border-t border-border">
            {history.map((entry) => (
              <li key={`${entry.at}-${entry.action}-${entry.name}`} className="space-y-1 px-4 py-3">
                <p className="text-sm font-medium">
                  {entry.name} · {entry.action}
                </p>
                <p className="text-sm text-muted-foreground">
                  <LocalTime value={entry.at} />
                </p>
                {entry.note ? <p className="text-sm leading-relaxed">{entry.note}</p> : null}
              </li>
            ))}
          </ol>
        </Panel>
      </div>
    </Page>
  );
}
