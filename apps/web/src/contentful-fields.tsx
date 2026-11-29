"use client";

import { useMemo, useState, useTransition } from "react";

import type { DryRunReport, TypeSummary } from "@flagstage/importer";
import {
  Alert,
  Button,
  Field,
  fieldClass,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from "@flagstage/ui";

import { dryRunContentfulAction, inspectContentfulAction } from "./contentful-actions";

type Role = "page" | "element" | "data" | "skip";

type Row = {
  id: string;
  name: string;
  inferred: Role;
  reason: string;
  available: number;
  include: boolean;
  role: Role;
  limit: string;
  urlPattern: string;
};

const ROLE_LABEL: Record<Role, string> = {
  page: "Page",
  element: "Block",
  data: "Data",
  skip: "Skip"
};

function toRow(type: TypeSummary): Row {
  return {
    id: type.id,
    name: type.name,
    inferred: type.role,
    reason: type.reason,
    available: type.available,
    include: type.role === "page" && type.available > 0,
    role: type.role,
    limit: "",
    urlPattern: type.urlPattern ?? ""
  };
}

/** The checklist as the import settings store it. Only changes from what the model implies are written. */
export function typeSettings(rows: readonly Row[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const row of rows) {
    const entry: Record<string, unknown> = { include: row.include };
    if (row.role !== row.inferred) entry.role = row.role;
    if (row.role === "page" && row.urlPattern.trim()) entry.urlPattern = row.urlPattern.trim();
    if (/^\d+$/.test(row.limit.trim()) && Number(row.limit) > 0) entry.limit = Number(row.limit);
    out[row.id] = entry;
  }
  return out;
}

export function ContentfulFields({
  accountId,
  sourceUrl
}: {
  accountId: string;
  sourceUrl: string;
}) {
  const [space, setSpace] = useState("");
  const [environment, setEnvironment] = useState("master");
  const [token, setToken] = useState("");
  const [locale, setLocale] = useState("");
  const [limit, setLimit] = useState("");
  const [locales, setLocales] = useState<Array<{ code: string; default: boolean }>>([]);
  const [checkedRows, setRows] = useState<Row[] | null>(null);
  const [rowsFor, setRowsFor] = useState("");
  const [error, setError] = useState("");
  const [lastReport, setReport] = useState<DryRunReport | null>(null);
  const [reportFor, setReportFor] = useState("");
  const [checking, startChecking] = useTransition();
  const [running, startRunning] = useTransition();

  // A type list belongs to one space and environment, and a dry run to every
  // input. Either is shown, and sent, only while those inputs are unchanged.
  const spaceKey = JSON.stringify([space.trim(), environment.trim()]);
  const rows = rowsFor === spaceKey ? checkedRows : null;

  const form = useMemo(
    () => ({
      spaceId: space.trim(),
      environment: environment.trim(),
      token: token.trim(),
      locale: locale.trim(),
      sampleLimit: limit.trim(),
      types: rows ? JSON.stringify(typeSettings(rows)) : ""
    }),
    [space, environment, token, locale, limit, rows]
  );
  const ready = form.spaceId !== "" && form.token !== "";
  const reportKey = JSON.stringify([accountId, sourceUrl, form]);
  const report = reportFor === reportKey ? lastReport : null;

  function update(id: string, patch: Partial<Row>) {
    setReport(null);
    setRows((current) =>
      current ? current.map((row) => (row.id === id ? { ...row, ...patch } : row)) : current
    );
  }

  function check() {
    setError("");
    setReport(null);
    const key = spaceKey;
    startChecking(async () => {
      const result = await inspectContentfulAction(accountId, form);
      if (!result.ok) {
        setRows(null);
        setError(result.error);
        return;
      }
      setLocales(result.locales);
      setRows(result.types.map(toRow));
      setRowsFor(key);
    });
  }

  function preview() {
    setError("");
    const key = reportKey;
    startRunning(async () => {
      const result = await dryRunContentfulAction(accountId, form, sourceUrl);
      if (!result.ok) {
        setReport(null);
        setError(result.error);
        return;
      }
      setReport(result.report);
      setReportFor(key);
    });
  }

  return (
    <fieldset className="space-y-4 rounded-lg border border-border p-4">
      <legend className="px-1 text-sm font-medium">Contentful</legend>
      <p className="text-xs text-muted-foreground">
        The site address above is the published site. Its pages are sampled to build a template for
        each content type.
      </p>
      <Field
        label="Space ID"
        name="contentfulSpace"
        required
        value={space}
        autoComplete="off"
        onChange={(event) => setSpace(event.target.value)}
      />
      <Field
        label="Environment"
        name="contentfulEnvironment"
        value={environment}
        autoComplete="off"
        onChange={(event) => setEnvironment(event.target.value)}
      />
      <Field
        label="Access token"
        name="contentfulToken"
        type="password"
        required
        value={token}
        autoComplete="off"
        spellCheck={false}
        hint="A read-only Content Delivery API token. It is sealed when stored and removed once the import starts. It is not shown again."
        onChange={(event) => setToken(event.target.value)}
      />
      <Field
        label="Locale"
        name="contentfulLocale"
        value={locale}
        list="contentful-locales"
        autoComplete="off"
        hint="Leave empty for the space's default locale."
        onChange={(event) => setLocale(event.target.value)}
      />
      <datalist id="contentful-locales">
        {locales.map((item) => (
          <option key={item.code} value={item.code} />
        ))}
      </datalist>
      <Field
        label="Sample limit"
        name="contentfulSampleLimit"
        type="number"
        min={1}
        step={1}
        inputMode="numeric"
        value={limit}
        hint="Up to this many entries of each content type. Leave empty to import everything."
        onChange={(event) => {
          setReport(null);
          setLimit(event.target.value);
        }}
      />
      <input type="hidden" name="contentfulTypes" value={form.types} />

      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" disabled={!ready || checking} onClick={check}>
          {checking ? "Checking" : "Check connection"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={!ready || running || !sourceUrl}
          onClick={preview}
        >
          {running ? "Reading" : "Dry run"}
        </Button>
      </div>

      {error ? <Alert variant="destructive">{error}</Alert> : null}

      {rows ? (
        <div className="space-y-2">
          <p className="text-sm font-medium">Content types</p>
          <p className="text-xs text-muted-foreground">
            Pages become a page per entry. Blocks become include files. Data is kept for pages that
            link to it. Leave a limit empty to use the sample limit.
          </p>
          <Table aria-label="Content types">
            <TableHeader>
              <TableRow>
                <TableHead>Import</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Becomes</TableHead>
                <TableHead>Entries</TableHead>
                <TableHead>Limit</TableHead>
                <TableHead>URL pattern</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>
                    <input
                      type="checkbox"
                      className="size-4"
                      aria-label={`Import ${row.name}`}
                      checked={row.include}
                      onChange={(event) => update(row.id, { include: event.target.checked })}
                    />
                  </TableCell>
                  <TableCell>
                    <span className="font-medium">{row.name}</span>
                    <span className="block text-xs text-muted-foreground">{row.id}</span>
                  </TableCell>
                  <TableCell>
                    <select
                      className={`${fieldClass} min-w-28`}
                      aria-label={`${row.name} becomes`}
                      title={row.reason}
                      value={row.role}
                      onChange={(event) => update(row.id, { role: event.target.value as Role })}
                    >
                      {(Object.keys(ROLE_LABEL) as Role[]).map((role) => (
                        <option key={role} value={role}>
                          {ROLE_LABEL[role]}
                        </option>
                      ))}
                    </select>
                  </TableCell>
                  <TableCell>{row.available}</TableCell>
                  <TableCell>
                    <input
                      className={`${fieldClass} min-w-24`}
                      type="number"
                      min={1}
                      step={1}
                      inputMode="numeric"
                      aria-label={`${row.name} limit`}
                      placeholder="Default"
                      value={row.limit}
                      onChange={(event) => update(row.id, { limit: event.target.value })}
                    />
                  </TableCell>
                  <TableCell>
                    {row.role === "page" ? (
                      <input
                        className={`${fieldClass} min-w-40`}
                        aria-label={`${row.name} URL pattern`}
                        value={row.urlPattern}
                        spellCheck={false}
                        onChange={(event) => update(row.id, { urlPattern: event.target.value })}
                      />
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}

      {report ? <DryRunSummary report={report} /> : null}
    </fieldset>
  );
}

function DryRunSummary({ report }: { report: DryRunReport }) {
  return (
    <Alert className="space-y-2">
      <p className="font-medium">
        Would import {report.totals.pages} pages, {report.totals.elements} blocks, and{" "}
        {report.totals.data} data entries.
      </p>
      <ul className="space-y-2 text-xs">
        {report.types.map((type) => (
          <li key={type.id}>
            <span className="font-medium">{type.id}</span>: {type.willImport} of {type.available}
            {type.limit === null ? "" : `, up to ${type.limit}`}
            {type.examples.slice(0, 3).map((example) => (
              <span key={example.entryId} className="block text-muted-foreground">
                {example.path ?? "No path"}
                {example.status === null ? "" : ` answers ${example.status}`}
                {example.title ? ` - ${example.title}` : ""}
              </span>
            ))}
            {type.warnings.map((warning) => (
              <span key={warning} className="block text-muted-foreground">
                {warning}
              </span>
            ))}
          </li>
        ))}
      </ul>
      {report.unknownTypes.length > 0 ? (
        <p className="text-xs">
          Not content types in this space: {report.unknownTypes.join(", ")}.
        </p>
      ) : null}
    </Alert>
  );
}
