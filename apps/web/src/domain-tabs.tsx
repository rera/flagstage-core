import type { ReactNode } from "react";

import type { DnsRecord } from "@flagstage/domains";
import type { DomainSummary } from "@flagstage/plugins";
import {
  Alert,
  Badge,
  Button,
  Field,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
  buttonVariants,
  cn,
  t
} from "@flagstage/ui";

import { addDomainAction, recheckDomainAction } from "./actions";
import {
  addRedirectAction,
  addRouteAction,
  applyDomainChangesAction,
  deleteRedirectAction,
  deleteRouteAction,
  importRedirectsAction,
  saveRedirectOptionsAction,
  toggleRouteAction,
  turnOnDomainPluginAction,
  updateRedirectAction,
  updateRouteAction
} from "./domain-actions";
import { HostSelect } from "./host-select";
import { Hostname } from "./hostname";

export const DOMAIN_TABS = [
  { id: "dns", label: "DNS" },
  { id: "routing", label: "Routing" },
  { id: "redirects", label: "Redirects" }
] as const;

export type DomainTab = (typeof DOMAIN_TABS)[number]["id"];

export function parseDomainTab(value: string | undefined): DomainTab {
  return DOMAIN_TABS.find((tab) => tab.id === value)?.id ?? "dns";
}

export function DomainTabNav({ base, current }: { base: string; current: DomainTab }) {
  return (
    <nav className="flex flex-wrap gap-1 border-b border-border pb-2" aria-label="Domains">
      {DOMAIN_TABS.map((tab) => (
        <a
          key={tab.id}
          href={`${base}?tab=${tab.id}`}
          aria-current={tab.id === current ? "page" : undefined}
          className={cn(
            "rounded-[10px] px-3 py-2 text-sm font-medium text-muted-foreground hover:text-foreground",
            tab.id === current && "bg-[var(--wash)] font-semibold text-foreground"
          )}
        >
          {tab.label}
        </a>
      ))}
    </nav>
  );
}

type Scope = { siteId: string; accountId: string };

function Hidden({ scope, tab, host }: { scope: Scope; tab: DomainTab; host?: string }) {
  return (
    <>
      <input type="hidden" name="siteId" value={scope.siteId} />
      <input type="hidden" name="accountId" value={scope.accountId} />
      <input type="hidden" name="tab" value={tab} />
      {host ? <input type="hidden" name="host" value={host} /> : null}
    </>
  );
}

function pendingCount(
  summary: DomainSummary["routes"] | DomainSummary["redirects"],
  extra: number
): number {
  const rows = summary.rows.filter((row) => row.state === "pending").length;
  const removed = typeof summary.removed === "number" ? summary.removed : summary.removed.length;
  return Math.max(1, rows + removed + extra);
}

/** Shown only while the draft differs from the live site. Applying publishes the draft. */
function ApplyBar({
  scope,
  tab,
  host,
  count,
  published,
  canPublish
}: {
  scope: Scope;
  tab: DomainTab;
  host?: string;
  count: number;
  published: boolean;
  canPublish: boolean;
}) {
  return (
    <section
      aria-label="Apply changes"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm"
    >
      <p className="min-w-0 flex-1">
        <span className="font-semibold">
          {count} {count === 1 ? "change is" : "changes are"} waiting.
        </span>{" "}
        {published
          ? canPublish
            ? "Applying publishes this site's draft, including any page edits that have not gone live."
            : "Someone who can publish this site has to apply them."
          : "They go live with the site's first publish."}
      </p>
      {published && canPublish ? (
        <form action={applyDomainChangesAction}>
          <Hidden scope={scope} tab={tab} host={host} />
          <Button type="submit">Apply changes</Button>
        </form>
      ) : null}
    </section>
  );
}

function SwitchedOff({
  scope,
  tab,
  pluginId,
  what
}: {
  scope: Scope;
  tab: DomainTab;
  pluginId: string;
  what: string;
}) {
  return (
    <Alert variant="warning" className="flex flex-wrap items-center justify-between gap-3">
      <span>{what} on this site are switched off, so none of them apply.</span>
      <form action={turnOnDomainPluginAction}>
        <Hidden scope={scope} tab={tab} />
        <input type="hidden" name="pluginId" value={pluginId} />
        <Button type="submit" variant="outline" size="sm">
          Turn on
        </Button>
      </form>
    </Alert>
  );
}

const menuButton =
  "block w-full rounded-md px-2 py-1 text-left text-sm hover:bg-accent hover:text-accent-foreground";

function RowMenu({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details className="group">
      <summary
        aria-label={`Actions for ${label}`}
        className="cursor-pointer list-none rounded-md px-2 py-1 text-sm font-medium text-primary hover:bg-accent"
      >
        Actions
      </summary>
      <div className="mt-1 grid gap-1 rounded-md border border-border bg-card p-1">{children}</div>
    </details>
  );
}

function StateBadge({ state }: { state: "applied" | "pending" }) {
  return (
    <Badge variant={state === "applied" ? "success" : "warning"}>
      {state === "applied" ? "Applied" : "Pending"}
    </Badge>
  );
}

export function DnsTab({
  scope,
  hostname,
  domains,
  canManage
}: {
  scope: Scope;
  hostname: string;
  domains: Array<{ id: string; hostname: string; status: string; records: unknown }>;
  canManage: boolean;
}) {
  return (
    <div className="max-w-3xl space-y-6">
      <p className="text-sm text-muted-foreground">
        {t("domains.lead")} The site answers on <Hostname value={hostname} className="font-mono" />.
        Core checks the records. It does not change DNS for you.
      </p>
      {canManage ? (
        <form action={addDomainAction} className="space-y-4">
          <input type="hidden" name="siteId" value={scope.siteId} />
          <input type="hidden" name="accountId" value={scope.accountId} />
          <Field
            id="hostname"
            label={t("domains.hostname")}
            name="hostname"
            required
            placeholder="www.example.com"
          />
          <Button type="submit">{t("domains.add")}</Button>
        </form>
      ) : null}
      {domains.map((domain) => {
        const records = (domain.records ?? []) as DnsRecord[];
        return (
          <section key={domain.id} className="space-y-3">
            <div className="flex min-w-0 items-center gap-2">
              <h2 className="min-w-0 text-lg font-semibold">
                <Hostname value={domain.hostname} />
              </h2>
              <Badge variant={domain.status === "active" ? "success" : "warning"}>
                {domain.status}
              </Badge>
            </div>
            <div className="overflow-hidden rounded-xl border border-[var(--line)]">
              {records.map((record) => (
                <div
                  key={`${record.type}${record.name}${record.value}`}
                  className="grid gap-2 border-b border-[var(--line)] px-4 py-3 text-sm last:border-b-0 md:grid-cols-[5rem_minmax(0,1fr)_minmax(0,1.4fr)_9rem]"
                >
                  <span className="font-medium">{record.type}</span>
                  <span className="font-mono text-[13px] break-all">{record.name}</span>
                  <span className="font-mono text-[13px] break-all">{record.value}</span>
                  <span>
                    {record.found ? t("domains.found") : t("domains.missing")}
                    {record.current?.length
                      ? ` ${t("domains.current")} ${record.current.join(", ")}`
                      : ""}
                  </span>
                </div>
              ))}
            </div>
            {canManage ? (
              <form action={recheckDomainAction}>
                <input type="hidden" name="siteId" value={scope.siteId} />
                <input type="hidden" name="accountId" value={scope.accountId} />
                <input type="hidden" name="domainId" value={domain.id} />
                <Button type="submit" variant="outline">
                  {t("domains.check")}
                </Button>
              </form>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

export function RoutingTab({
  scope,
  base,
  hosts,
  host,
  summary,
  published,
  canPublish,
  editing,
  adding,
  values
}: {
  scope: Scope;
  base: string;
  hosts: string[];
  host: string;
  summary: DomainSummary["routes"];
  published: boolean;
  canPublish: boolean;
  editing: string | null;
  adding: boolean;
  /** What was typed before a save failed. */
  values: Record<string, string | undefined>;
}) {
  const query = `tab=routing&host=${encodeURIComponent(host)}`;
  return (
    <div className="max-w-3xl space-y-5">
      <p className="text-sm text-muted-foreground">
        A route keeps a path on another app. Visitors stay on this site&apos;s own address, and the
        request is passed to the origin you choose. Routes apply to every hostname of the site.
      </p>
      <HostSelect hosts={hosts} value={host} />
      {summary.switchedOff ? (
        <SwitchedOff scope={scope} tab="routing" pluginId="origin-routes" what="Routes" />
      ) : null}
      {summary.pending ? (
        <ApplyBar
          scope={scope}
          tab="routing"
          host={host}
          count={pendingCount(summary, 0)}
          published={published}
          canPublish={canPublish}
        />
      ) : null}
      {summary.rows.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
          No routes yet. Every path is served from the site.
        </p>
      ) : (
        <Table aria-label="Routes">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Path</TableHead>
              <TableHead scope="col">Destination origin</TableHead>
              <TableHead scope="col">Status</TableHead>
              <TableHead scope="col">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {summary.rows.map((row) =>
              editing === row.path ? (
                <TableRow key={row.path}>
                  <TableCell colSpan={4}>
                    <form
                      action={updateRouteAction}
                      className="grid items-end gap-3 sm:grid-cols-[1fr_1.4fr_auto]"
                    >
                      <Hidden scope={scope} tab="routing" host={host} />
                      <input type="hidden" name="was" value={row.path} />
                      <Field
                        id="edit-path"
                        name="path"
                        label="Path"
                        defaultValue={row.path}
                        required
                      />
                      <Field
                        id="edit-origin"
                        name="origin"
                        label="Destination origin"
                        defaultValue={row.origin}
                        required
                      />
                      <div className="flex gap-2">
                        <Button type="submit">Save route</Button>
                        <a
                          href={`${base}?${query}`}
                          className={buttonVariants({ variant: "ghost" })}
                        >
                          Cancel
                        </a>
                      </div>
                    </form>
                  </TableCell>
                </TableRow>
              ) : (
                <TableRow key={row.path}>
                  <TableCell className="font-mono text-[13px] break-all">
                    {row.path}
                    {row.enabled ? null : (
                      <span className="ml-2 font-sans text-xs text-muted-foreground">Disabled</span>
                    )}
                    <span className="block font-sans text-xs text-muted-foreground">
                      <Hostname value={`${host}${row.path.replace(/\/\*$/, "/…")}`} />
                    </span>
                  </TableCell>
                  <TableCell className="font-mono text-[13px] break-all">{row.origin}</TableCell>
                  <TableCell>
                    <StateBadge state={row.state} />
                  </TableCell>
                  <TableCell>
                    <RowMenu label={row.path}>
                      <a
                        href={`${base}?${query}&edit=${encodeURIComponent(row.path)}`}
                        className={menuButton}
                      >
                        Edit
                      </a>
                      <form action={toggleRouteAction}>
                        <Hidden scope={scope} tab="routing" host={host} />
                        <input type="hidden" name="path" value={row.path} />
                        {row.enabled ? null : <input type="hidden" name="enabled" value="on" />}
                        <button type="submit" className={menuButton}>
                          {row.enabled ? "Disable" : "Enable"}
                        </button>
                      </form>
                      <form action={deleteRouteAction}>
                        <Hidden scope={scope} tab="routing" host={host} />
                        <input type="hidden" name="path" value={row.path} />
                        <button type="submit" className={cn(menuButton, "text-destructive")}>
                          Delete
                        </button>
                      </form>
                    </RowMenu>
                  </TableCell>
                </TableRow>
              )
            )}
          </TableBody>
        </Table>
      )}
      {summary.removed.length > 0 ? (
        <p className="text-sm text-muted-foreground">
          Removed and still live until applied:{" "}
          <span className="font-mono text-[13px]">
            {summary.removed.map((route) => route.path).join(", ")}
          </span>
        </p>
      ) : null}
      {adding ? (
        <form
          action={addRouteAction}
          aria-label="Add route"
          className="grid items-end gap-3 rounded-xl border border-border bg-card p-4 sm:grid-cols-[1fr_1.4fr_auto]"
        >
          <Hidden scope={scope} tab="routing" host={host} />
          <Field
            id="new-path"
            name="path"
            label="Path"
            placeholder="/app/*"
            defaultValue={values.path}
            required
          />
          <Field
            id="new-origin"
            name="origin"
            label="Destination origin"
            placeholder="https://app.example.com"
            defaultValue={values.origin}
            required
          />
          <div className="flex gap-2">
            <Button type="submit">Save route</Button>
            <a href={`${base}?${query}`} className={buttonVariants({ variant: "ghost" })}>
              Cancel
            </a>
          </div>
        </form>
      ) : (
        <a href={`${base}?${query}&add=1`} className={buttonVariants({ variant: "outline" })}>
          + Add route
        </a>
      )}
      <p className="text-sm text-muted-foreground">
        Site owners and account admins can change routes. A change is saved to the draft and goes
        live when you apply it. To roll back, restore an earlier version from History on the
        site&apos;s Overview page.
      </p>
    </div>
  );
}

const STATUSES = [301, 302, 307, 308, 410] as const;

function StatusSelect({ id, value }: { id: string; value: number }) {
  return (
    <Field id={id} label="Status">
      <select
        id={id}
        name="status"
        defaultValue={String(value)}
        className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm"
      >
        {STATUSES.map((status) => (
          <option key={status} value={status}>
            {status === 410 ? "410 Gone" : status}
          </option>
        ))}
      </select>
    </Field>
  );
}

export function RedirectsTab({
  scope,
  base,
  summary,
  published,
  canPublish,
  edgeLimited,
  editing,
  adding,
  values
}: {
  scope: Scope;
  base: string;
  summary: DomainSummary["redirects"];
  published: boolean;
  canPublish: boolean;
  edgeLimited: boolean;
  editing: string | null;
  adding: boolean;
  /** What was typed before a save failed. */
  values: Record<string, string | undefined>;
}) {
  const query = "tab=redirects";
  const { options } = summary;
  return (
    <div className="max-w-3xl space-y-5">
      <p className="text-sm text-muted-foreground">
        A redirect sends the browser to a new address. This list is separate from routes, so a
        proxied path and a redirect are never mixed. A <code>*</code> in the old address matches
        anything and is <code>$1</code> in the new one.
      </p>
      {edgeLimited ? (
        <p className="text-sm text-muted-foreground">
          This site is served from CloudFront, which applies exact addresses and one <code>*</code>{" "}
          at the end of a path, such as <code>/old/*</code>. Other patterns and 410 rules are
          refused when you save.
        </p>
      ) : null}
      {summary.switchedOff ? (
        <SwitchedOff scope={scope} tab="redirects" pluginId="redirects" what="Redirects" />
      ) : null}
      {summary.pending ? (
        <ApplyBar
          scope={scope}
          tab="redirects"
          count={pendingCount(summary, summary.optionsPending ? 1 : 0)}
          published={published}
          canPublish={canPublish}
        />
      ) : null}
      {summary.rows.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
          No redirects yet.
        </p>
      ) : (
        <Table aria-label="Redirects">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">From</TableHead>
              <TableHead scope="col">To</TableHead>
              <TableHead scope="col">Status</TableHead>
              <TableHead scope="col">State</TableHead>
              <TableHead scope="col">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {summary.rows.map((row) =>
              editing === row.line ? (
                <TableRow key={row.line}>
                  <TableCell colSpan={5}>
                    <form
                      action={updateRedirectAction}
                      className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_8rem_auto]"
                    >
                      <Hidden scope={scope} tab="redirects" />
                      <input type="hidden" name="line" value={row.line} />
                      <Field
                        id="edit-from"
                        name="from"
                        label="From"
                        defaultValue={row.rule.from}
                        required
                      />
                      <Field id="edit-to" name="to" label="To" defaultValue={row.rule.to} />
                      <StatusSelect id="edit-status" value={row.rule.status} />
                      <div className="flex gap-2">
                        <Button type="submit">Save redirect</Button>
                        <a
                          href={`${base}?${query}`}
                          className={buttonVariants({ variant: "ghost" })}
                        >
                          Cancel
                        </a>
                      </div>
                    </form>
                  </TableCell>
                </TableRow>
              ) : (
                <TableRow key={row.line}>
                  <TableCell className="font-mono text-[13px] break-all">{row.rule.from}</TableCell>
                  <TableCell className="font-mono text-[13px] break-all">
                    {row.rule.status === 410 ? "Gone" : row.rule.to}
                  </TableCell>
                  <TableCell>{row.rule.status}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-1">
                      <StateBadge state={row.state} />
                      {edgeLimited && row.edgeProblem ? (
                        <Badge variant="destructive" title={row.edgeProblem}>
                          Not applied on CloudFront
                        </Badge>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell>
                    <RowMenu label={row.rule.from}>
                      <a
                        href={`${base}?${query}&edit=${encodeURIComponent(row.line)}`}
                        className={menuButton}
                      >
                        Edit
                      </a>
                      <form action={deleteRedirectAction}>
                        <Hidden scope={scope} tab="redirects" />
                        <input type="hidden" name="line" value={row.line} />
                        <button type="submit" className={cn(menuButton, "text-destructive")}>
                          Delete
                        </button>
                      </form>
                    </RowMenu>
                  </TableCell>
                </TableRow>
              )
            )}
          </TableBody>
        </Table>
      )}
      {adding ? (
        <form
          action={addRedirectAction}
          aria-label="Add redirect"
          className="grid items-end gap-3 rounded-xl border border-border bg-card p-4 sm:grid-cols-[1fr_1fr_8rem_auto]"
        >
          <Hidden scope={scope} tab="redirects" />
          <Field
            id="new-from"
            name="from"
            label="From"
            placeholder="/old/*"
            defaultValue={values.from}
            required
          />
          <Field id="new-to" name="to" label="To" placeholder="/new/$1" defaultValue={values.to} />
          <StatusSelect id="new-status" value={Number(values.status ?? 301)} />
          <div className="flex gap-2">
            <Button type="submit">Save redirect</Button>
            <a href={`${base}?${query}`} className={buttonVariants({ variant: "ghost" })}>
              Cancel
            </a>
          </div>
        </form>
      ) : (
        <a href={`${base}?${query}&add=1`} className={buttonVariants({ variant: "outline" })}>
          + Add redirect
        </a>
      )}
      <details className="rounded-xl border border-border bg-card px-4 py-3">
        <summary className="cursor-pointer text-sm font-medium">Paste a redirect map</summary>
        <form action={importRedirectsAction} className="mt-3 space-y-3">
          <Hidden scope={scope} tab="redirects" />
          <Field
            id="redirect-map"
            label="Redirect map"
            hint="One per line: the old address, the new one, then an optional status. A CSV row works too."
          >
            <Textarea id="redirect-map" name="rules" rows={6} className="font-mono text-xs" />
          </Field>
          <Button type="submit" variant="outline">
            Add redirects
          </Button>
        </form>
      </details>
      <form
        action={saveRedirectOptionsAction}
        aria-label="Redirect options"
        className="space-y-3 rounded-xl border border-border bg-card px-4 py-4 text-sm"
      >
        <Hidden scope={scope} tab="redirects" />
        <label className="flex items-start gap-3">
          <input
            type="checkbox"
            name="keepQuery"
            defaultChecked={options.keepQuery}
            className="mt-0.5 size-4"
          />
          <span>
            Keep the query string
            <span className="block text-xs text-muted-foreground">
              Pass the visitor&apos;s query string on to the new address.
            </span>
          </span>
        </label>
        <label className="flex items-start gap-3">
          <input
            type="checkbox"
            name="slugChanges"
            defaultChecked={options.slugChanges}
            className="mt-0.5 size-4"
          />
          <span>
            Redirect moved pages
            <span className="block text-xs text-muted-foreground">
              Add a 301 from the old address when an edit moves a page.
            </span>
          </span>
        </label>
        <label className="flex items-start gap-3">
          <input
            type="checkbox"
            name="errorPages"
            defaultChecked={options.errorPages}
            className="mt-0.5 size-4"
          />
          <span>
            Build 404 and 410 pages
            <span className="block text-xs text-muted-foreground">
              Unless the site has its own.
            </span>
          </span>
        </label>
        <Button type="submit" variant="outline">
          Save options
        </Button>
      </form>
      <p className="text-sm text-muted-foreground">
        Site owners and account admins can change redirects. A change is saved to the draft and goes
        live when you apply it. To roll back, restore an earlier version from History on the
        site&apos;s Overview page.
      </p>
    </div>
  );
}
