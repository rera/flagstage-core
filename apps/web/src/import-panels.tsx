import type { ReactNode } from "react";

import { Alert, Panel, Row, Rows, StatRow, t } from "@flagstage/ui";

import {
  formatCount,
  groupSections,
  PLUGIN_NOTE_BODY,
  PLUGIN_NOTE_HEADING,
  sameOn,
  skippedPages,
  typePages,
  type ImportProgressView,
  type ImportSummary,
  type SectionRow
} from "./import-review";

export function ImportProgressPanel({ progress }: { progress: ImportProgressView }) {
  const found = progress.pagesFound;
  const done = progress.pagesDone;
  const parts = [
    progress.stage,
    found != null ? `${t("sites.pagesFound")} ${formatCount(found)}` : null,
    done != null ? `${t("sites.pagesDone")} ${formatCount(done)}` : null
  ].filter((part): part is string => Boolean(part));
  const max = found ?? 0;
  const current = Math.min(done ?? 0, max > 0 ? max : (done ?? 0));
  const pct = max > 0 ? Math.min(100, Math.round((current / max) * 100)) : 0;
  return (
    <Alert>
      <p>{t("sites.importing")}</p>
      {parts.length > 0 ? <p className="mt-2">{parts.join(" · ")}</p> : null}
      {max > 0 ? (
        <div
          className="mt-3 h-2 overflow-hidden rounded-full bg-muted"
          role="meter"
          aria-label="Import progress"
          aria-valuemin={0}
          aria-valuemax={max}
          aria-valuenow={current}
        >
          <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
        </div>
      ) : null}
      {progress.skipped > 0 ? (
        <p className="mt-2 text-muted-foreground">{skippedPages(progress.skipped)}</p>
      ) : null}
    </Alert>
  );
}

function PluginNote({ notes }: { notes: string[] }) {
  if (notes.length === 0) return null;
  return (
    <Alert variant="warning" role="status">
      <p className="font-medium">{PLUGIN_NOTE_HEADING}</p>
      <p className="mt-1 leading-relaxed">{PLUGIN_NOTE_BODY}</p>
      <ul className="mt-2">
        {notes.map((note) => (
          <li
            key={note}
            className="min-w-0 border-b border-warning/30 py-2 break-words last:border-b-0"
          >
            {note}
          </li>
        ))}
      </ul>
    </Alert>
  );
}

const VISIBLE_SECTIONS = 6;
const VISIBLE_FLAGS = 3;

function SharedSections({ sections }: { sections: ImportSummary["sections"] }) {
  const rows = groupSections(sections);
  const shown = rows.slice(0, VISIBLE_SECTIONS);
  const rest = rows.slice(VISIBLE_SECTIONS);
  const render = (row: SectionRow) =>
    row.kind === "section" ? (
      <Row key={row.section.id}>
        <span className="min-w-0 flex-1">{row.section.name}</span>
        <span className="text-muted-foreground">{sameOn(row.section.pages)}</span>
      </Row>
    ) : (
      <li key="head-tags">
        <details>
          <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 hover:bg-muted [&::-webkit-details-marker]:hidden">
            <span className="min-w-0 flex-1">
              Head tags <span className="text-muted-foreground">· {row.breakdown}</span>
            </span>
            <span className="text-muted-foreground">up to {sameOn(row.pages)}</span>
          </summary>
          <p className="px-4 pb-3 text-xs leading-relaxed text-muted-foreground">
            {row.entries.map((entry) => entry.name).join(", ")}
          </p>
        </details>
      </li>
    );
  return (
    <Panel
      title="Shared sections"
      description="Parts that repeat across pages, kept in one place."
      flush
    >
      <Rows>{shown.map(render)}</Rows>
      {rest.length > 0 ? (
        <details className="border-t border-border">
          <summary className="cursor-pointer list-none px-4 py-2.5 text-sm font-medium text-primary [&::-webkit-details-marker]:hidden">
            Show {rest.length} more
          </summary>
          <Rows className="border-t">{rest.map(render)}</Rows>
        </details>
      ) : null}
    </Panel>
  );
}

function FlagsCallout({ flags }: { flags: ImportSummary["flags"] }) {
  const shown = flags.slice(0, VISIBLE_FLAGS);
  const rest = flags.slice(VISIBLE_FLAGS);
  const item = (flag: ImportSummary["flags"][number]) => (
    <li
      key={`${flag.detail}\0${flag.pagePath}`}
      className="flex items-baseline justify-between gap-3 border-b border-warning/30 py-2 last:border-b-0"
    >
      <span className="min-w-0 flex-1">{flag.detail}</span>
      <a href={flag.href} className="shrink-0 font-medium text-primary">
        {flag.label}
      </a>
    </li>
  );
  return (
    <Alert variant="warning" role="status">
      <p className="font-medium">A few blocks need a look. They stayed on their pages.</p>
      <ul className="mt-1">{shown.map(item)}</ul>
      {rest.length > 0 ? (
        <details>
          <summary className="cursor-pointer py-2 font-medium text-primary">
            Show {rest.length} more
          </summary>
          <ul>{rest.map(item)}</ul>
        </details>
      ) : null}
    </Alert>
  );
}

/**
 * What an import produced, laid out to review at a glance: what needs a look first, the totals as
 * one row, then shared sections beside page types and history. Go live is the page header's action.
 */
export function ImportResultPanel({
  summary,
  history
}: {
  summary: ImportSummary;
  history: ReactNode;
}) {
  return (
    <div className="space-y-4">
      <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">
        Your pages are ready to review. Shared sections and page types are set up. Nothing goes live
        until you publish.
      </p>
      <PluginNote notes={summary.pluginNotes} />
      {summary.flags.length > 0 ? <FlagsCallout flags={summary.flags} /> : null}
      <StatRow
        items={[
          { label: "Pages", value: formatCount(summary.pages) },
          { label: "Shared sections", value: formatCount(summary.sections.length) },
          { label: "Page types", value: formatCount(summary.pageTypes.length) }
        ]}
      />
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <SharedSections sections={summary.sections} />
        <div className="space-y-4">
          <Panel title="Page types" flush>
            <Rows>
              {summary.pageTypes.map((type) => (
                <Row key={type.id}>
                  <span className="min-w-0 flex-1">{type.name}</span>
                  <span className="text-muted-foreground">{typePages(type.pages)}</span>
                </Row>
              ))}
            </Rows>
          </Panel>
          {history}
        </div>
      </div>
    </div>
  );
}
