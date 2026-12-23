import { notFound } from "next/navigation";

import { can } from "@flagstage/core";
import type { WebhookDelivery } from "@flagstage/db";
import { webhookEvents, webhooksPlugin } from "@flagstage/plugins";
import {
  Alert,
  Badge,
  Button,
  buttonVariants,
  EmptyState,
  Field,
  PageHeader,
  Panel
} from "@flagstage/ui";

import { database, requireSite } from "../../../../../../../../src/guard";
import { LocalTime } from "../../../../../../../../src/local-time";
import { Page } from "../../../../../../../../src/page";
import { readLivePluginsFile } from "../../../../../../../../src/plugin-config";
import { webhookAction } from "../../../../../../../../src/webhook-actions";
import { listEndpoints } from "../../../../../../../../src/webhooks";

const link = "font-medium text-primary hover:underline";
const card = "space-y-4 rounded-[10px] border border-border bg-card shadow-sm px-5 py-5";
const spread = "flex flex-wrap items-center justify-between gap-2";
const muted = "text-muted-foreground";

function BackArrow() {
  return (
    <svg
      aria-hidden="true"
      className="mr-1 inline size-3.5"
      viewBox="0 0 16 16"
      stroke="currentColor"
      fill="none"
    >
      <path d="M6 3 1 8l5 5M1 8h14" />
    </svg>
  );
}

function Status({ result }: { result: WebhookDelivery }) {
  return (
    <Badge variant={result.sent ? "success" : "warning"}>
      {result.sent ? "Sent" : "Needs attention"}
    </Badge>
  );
}

function Delivery({ result }: { result: WebhookDelivery }) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Status result={result} />
        <LocalTime value={result.at} />
      </div>
      <p className={muted}>
        {result.event} · {result.summary}
      </p>
    </div>
  );
}

export default async function WebhooksPage({
  params,
  searchParams
}: {
  params: Promise<{ accountSlug: string; siteId: string }>;
  searchParams: Promise<{ edit?: string; saved?: string; error?: string }>;
}) {
  const { accountSlug, siteId } = await params;
  const query = await searchParams;
  const { principal, site } = await requireSite(accountSlug, siteId);
  const resource = { accountId: site.accountId, siteId };
  if (!can(principal, "form.read", resource)) notFound();
  const manage = can(principal, "form.manage", resource);
  const [rows, live] = await Promise.all([
    listEndpoints(database(), siteId),
    readLivePluginsFile(siteId)
  ]);
  const plugins = `/a/${accountSlug}/sites/${siteId}/plugins`;
  const base = plugins + "/webhooks";
  const selected = rows.find((row) => row.id === query.edit);
  const editing = !!selected || (manage && query.edit === "new");
  const add = manage ? (
    <a href={base + "?edit=new"} className={buttonVariants()}>
      Add endpoint
    </a>
  ) : null;
  const [last, ...history] = selected?.deliveries ?? [];
  return (
    <Page className="text-sm [overflow-wrap:anywhere]">
      <div className={editing ? "hidden space-y-2 lg:block" : "space-y-2"}>
        <a href={plugins} className={link}>
          <BackArrow />
          Plugins
        </a>
        <PageHeader
          title="Webhooks"
          description={webhooksPlugin.description}
          actions={rows.length ? add : null}
        />
      </div>
      <div
        className={
          editing ? "grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]" : "max-w-xl"
        }
      >
        <div className={editing ? "hidden min-w-0 lg:block" : "min-w-0"}>
          {rows.length ? (
            <Panel flush>
              <ul className="divide-y divide-border">
                {rows.map((row) => {
                  const result = row.deliveries[0];
                  return (
                    <li key={row.id}>
                      <a
                        href={base + "?edit=" + row.id}
                        aria-current={selected === row ? "page" : undefined}
                        className="block space-y-2 p-4 hover:bg-muted/50 aria-[current=page]:bg-muted"
                      >
                        <div className={spread}>
                          <strong>{row.name}</strong>
                          <span className={link}>{manage ? "Edit" : "View"}</span>
                        </div>
                        <p className={muted}>{row.url}</p>
                        <div className={spread}>
                          {webhookEvents
                            .filter((event) => row.events.includes(event.id))
                            .map((event) => event.label)
                            .join(", ") || "No events"}
                          {!row.hasKey ? (
                            <Badge variant="warning">No signing secret</Badge>
                          ) : !row.enabled ? (
                            <Badge>Off</Badge>
                          ) : result ? (
                            <Status result={result} />
                          ) : (
                            <Badge>No deliveries</Badge>
                          )}
                        </div>
                        {result && !result.sent ? <p className={muted}>{result.summary}</p> : null}
                      </a>
                    </li>
                  );
                })}
              </ul>
            </Panel>
          ) : (
            <EmptyState
              title="No endpoints"
              description="Add an endpoint to receive site events."
              action={add}
            />
          )}
          <p className="mt-3 text-muted-foreground">
            {live?.plugins.webhooks?.enabled
              ? "Turn off Webhooks on the Plugins page and go live to stop all automatic deliveries."
              : "Webhooks is off on the live site. Turn it on in Plugins and go live to send events."}
          </p>
        </div>
        {editing ? (
          <form
            key={query.edit}
            action={webhookAction.bind(null, accountSlug, siteId)}
            className="w-full min-w-0 max-w-xl space-y-4"
          >
            <a href={base} className={link + " lg:hidden"}>
              <BackArrow />
              Webhooks
            </a>
            <h2 className="text-lg font-semibold">
              {selected ? (manage ? "Edit " : "") + selected.name : "Add endpoint"}
            </h2>
            {query.error ? (
              <Alert variant="destructive">{query.error}</Alert>
            ) : query.saved ? (
              <Alert>Saved.</Alert>
            ) : null}
            <input type="hidden" name="id" value={selected?.id ?? ""} />
            <section className={card}>
              <div>
                <h3 className="font-semibold">Server-side keys</h3>
                <p className={muted}>
                  The signing secret is encrypted for this site. You cannot view it after saving.
                </p>
              </div>
              <Field
                name="name"
                label="Endpoint name"
                defaultValue={selected?.name}
                required
                maxLength={100}
                placeholder="Enter a name"
                disabled={!manage}
              />
              <Field
                name="url"
                label="Endpoint URL"
                type="url"
                defaultValue={selected?.url}
                required
                maxLength={2048}
                placeholder="https://example.com/webhook"
                disabled={!manage}
              />
              <div className="space-y-2 border-t border-border pt-4">
                <div className="flex items-center gap-2">
                  <strong>Signing secret</strong>
                  <Badge variant={selected?.hasKey ? "success" : "warning"}>
                    {selected?.hasKey ? "Set" : "Not set"}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  Use the same secret at the receiving endpoint to verify each request.
                </p>
                {manage ? (
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="w-full sm:min-w-40 sm:flex-1">
                      <Field
                        name="secret"
                        label={selected?.hasKey ? "Replace the key" : "Enter the key"}
                        type="password"
                        autoComplete="new-password"
                        maxLength={1024}
                      />
                    </div>
                    <Button type="submit" variant="outline" name="intent" value="key">
                      Save key
                    </Button>
                    {selected?.hasKey ? (
                      <Button
                        type="submit"
                        variant="ghost"
                        name="intent"
                        value="clear"
                        formNoValidate
                      >
                        Clear
                      </Button>
                    ) : null}
                  </div>
                ) : null}
                <details>
                  <summary className={link}>Signature header</summary>
                  <code className="text-xs">x-flagstage-signature: sha256=&lt;HMAC&gt;</code>
                  <p>Sign the request body with HMAC-SHA256 and compare the hexadecimal digest.</p>
                </details>
              </div>
            </section>
            <section className={card}>
              <div className={spread}>
                <h3 className="font-semibold">Last delivery</h3>
                {manage ? (
                  <Button
                    type="submit"
                    variant="outline"
                    size="sm"
                    name="intent"
                    value="test"
                    formNoValidate
                    disabled={!selected?.hasKey}
                  >
                    Send test
                  </Button>
                ) : null}
              </div>
              {last ? (
                <Delivery result={last} />
              ) : (
                <p className={muted}>
                  No deliveries yet.
                  {!selected?.hasKey
                    ? " Save the endpoint URL and signing secret to send a test."
                    : ""}
                </p>
              )}
              {history.length ? (
                <details>
                  <summary className={link}>Previous deliveries</summary>
                  <div className="mt-3 space-y-3 border-t border-border pt-3">
                    {history.map((result, i) => (
                      <Delivery key={i} result={result} />
                    ))}
                  </div>
                </details>
              ) : null}
            </section>
            <section className={card}>
              <label className="flex items-center gap-2">
                <input
                  className="accent-primary"
                  type="checkbox"
                  name="enabled"
                  defaultChecked={selected?.enabled}
                  disabled={!manage}
                />
                Turn on this endpoint
              </label>
              <div className="space-y-2 border-t border-border pt-4">
                <h3 className="font-semibold">Events</h3>
                {webhookEvents.map((event) => (
                  <label key={event.id} className="flex items-center gap-2">
                    <input
                      className="accent-primary"
                      type="checkbox"
                      name="events"
                      value={event.id}
                      defaultChecked={selected?.events.includes(event.id)}
                      disabled={!manage}
                    />
                    {event.label}
                  </label>
                ))}
              </div>
              <div className="flex gap-2">
                {manage ? <Button type="submit">Save</Button> : null}
                <a href={base} className={buttonVariants({ variant: "ghost" })}>
                  {manage ? "Cancel" : "Back"}
                </a>
              </div>
            </section>
          </form>
        ) : null}
      </div>
    </Page>
  );
}
