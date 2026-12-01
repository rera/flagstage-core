import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";

import type { Brand } from "@flagstage/config";
import { Alert, BrandMark, Button, Textarea, t } from "@flagstage/ui";
import { can } from "@flagstage/core";
import {
  displayedSiteStatus,
  failStalePublishRuns,
  isActivePublish,
  latestPublishRun,
  retryOf
} from "@flagstage/publish";
import { changeRequest, importRun, message, site, snapshot, thread } from "@flagstage/db";

import {
  approveChangeAction,
  approveSiteAction,
  publishDraftAction,
  sendMessageAction,
  undoEditAction
} from "../../../../../../../src/actions";
import { assessRetry } from "../../../../../../../src/import-retry";
import { RetryImportForm } from "../../../../../../../src/retry-import-form";
import { currentBrand } from "../../../../../../../src/brand";
import { BrowserFrame } from "../../../../../../../src/browser-frame";
import { PublishPanel, publishNeedsAttention } from "../../../../../../../src/publish-panel";
import { SchedulePanel } from "../../../../../../../src/schedule-form";
import { database, requireSite } from "../../../../../../../src/guard";
import { Hostname } from "../../../../../../../src/hostname";
import { chatBody } from "../../../../../../../src/time";
import { liveHost } from "../../../../../../../src/site-host";
import { ChatStream } from "../chat-stream";

type Report = {
  publishChecks?: Array<{ page: string; kind: string; detail: string }>;
};

function Thinking({ label, brand }: { label: string; brand: Brand }) {
  return (
    <div className="mb-4 flex gap-3">
      <BrandMark
        logoSrc={brand.logoUrl}
        mark={brand.mark}
        name={brand.name}
        background="bg-[#14161a]"
        className="size-[30px] rounded-[9px]"
        logoClassName="max-h-[30px] max-w-[30px]"
        markClassName="size-7"
      />
      <p className="thinking-label pt-1 text-[14.5px] font-medium">{label}</p>
    </div>
  );
}

function Steps({
  items
}: {
  items: Array<{ id: string; label: string; state: "done" | "active" | "wait" }>;
}) {
  if (items.length === 0) return null;
  return (
    <ol className="mb-5 overflow-hidden rounded-2xl border border-border bg-card">
      {items.map((item) => (
        <li
          key={item.id}
          className="flex items-center gap-2.5 border-b border-border px-4 py-2.5 text-[13.5px] last:border-b-0"
        >
          <span
            className={
              item.state === "done"
                ? "size-2 rounded-full bg-[var(--done)]"
                : item.state === "active"
                  ? "size-2 animate-spin rounded-full border-2 border-[var(--prog)] border-t-transparent"
                  : "size-2 rounded-full bg-border"
            }
            aria-hidden
          />
          <span>{item.label}</span>
        </li>
      ))}
    </ol>
  );
}

export default async function SitePage({
  params,
  searchParams
}: {
  params: Promise<{ accountSlug: string; siteId: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { accountSlug, siteId } = await params;
  const query = await searchParams;
  const brand = await currentBrand();
  const { principal, site: loaded } = await requireSite(accountSlug, siteId);
  if (
    !can(principal, "site.edit", { accountId: loaded.accountId, siteId: loaded.id }) &&
    !can(principal, "site.comment", { accountId: loaded.accountId, siteId: loaded.id })
  ) {
    notFound();
  }
  const db = database();
  await failStalePublishRuns(db, siteId);
  const publishRun = await latestPublishRun(db, siteId);
  const found = { ...loaded, status: displayedSiteStatus(loaded, publishRun) };
  const publishing = isActivePublish(publishRun);
  // The buttons stay, disabled, until the run ends. The switch to the new version comes
  // before the files are copied, so a button that left at the switch would end early.
  const goLiveRunning = publishing && publishRun?.kind === "go-live";
  const draftRunning =
    publishing && (publishRun?.kind === "draft" || publishRun?.kind === "change");
  const base = "/a/" + accountSlug + "/sites/" + found.id;
  const runs = await db.select().from(importRun).where(eq(importRun.siteId, siteId));
  const latest = runs[runs.length - 1];
  const report = (latest?.fidelityReport ?? null) as Report | null;
  const notes = (report?.publishChecks ?? []).map((item) => `${item.page}: ${item.detail}`);
  const threads = await db.select().from(thread).where(eq(thread.siteId, siteId)).limit(1);
  const threadId = threads[0]?.id;
  const messages = threadId
    ? await db.select().from(message).where(eq(message.threadId, threadId))
    : [];
  const requests = await db.select().from(changeRequest).where(eq(changeRequest.siteId, siteId));
  const ready = requests.filter((item) => item.status === "preview_ready");
  const readyChange = ready.find((item) => item.resultSnapshotId === found.draftSnapshotId);
  const draftId = found.draftSnapshotId ?? found.currentSnapshotId;
  const snaps = await db.select().from(snapshot).where(eq(snapshot.siteId, siteId));
  const pendingSnapshot = snaps
    .filter((item) => item.kind === "import")
    .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime())
    .at(-1);
  const canPublish = can(principal, "site.publish", {
    accountId: found.accountId,
    siteId: found.id
  });
  const canEdit = can(principal, "site.edit", { accountId: found.accountId, siteId: found.id });
  const host = liveHost(found.slug);
  const siblings = await db.select().from(site).where(eq(site.accountId, found.accountId));
  const working = threads[0]?.status === "queued";
  return (
    <div className="flex h-dvh min-h-0 flex-col">
      <ChatStream siteId={found.id} />
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <a href={base} className="text-xs font-medium text-primary hover:underline">
            <span aria-hidden>← </span>Back to site
          </a>
          <h1 className="truncate text-xl font-semibold tracking-tight">
            <a href={base} className="hover:underline">
              {found.name}
            </a>
          </h1>
          <details className="relative max-w-full">
            <summary className="cursor-pointer list-none marker:content-none">
              <Hostname value={host} truncate className="font-mono text-xs text-muted-foreground" />
            </summary>
            <div className="absolute z-overlay mt-1 min-w-52 rounded-xl border border-border bg-popover p-1 shadow-sm">
              {siblings.map((item) => (
                <a
                  key={item.id}
                  href={"/a/" + accountSlug + "/sites/" + item.id}
                  className="block rounded-lg px-3 py-2 text-sm hover:bg-[var(--wash)]"
                >
                  {item.name}
                  <Hostname
                    value={liveHost(item.slug)}
                    truncate
                    className="mt-0.5 font-mono text-[11px] text-muted-foreground"
                  />
                </a>
              ))}
            </div>
          </details>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {pendingSnapshot &&
          canPublish &&
          (!found.currentSnapshotId || goLiveRunning) &&
          (found.status === "preview" || found.status === "publishing") ? (
            <form action={approveSiteAction}>
              <input type="hidden" name="siteId" value={found.id} />
              <input type="hidden" name="accountId" value={found.accountId} />
              <input type="hidden" name="snapshotId" value={pendingSnapshot.id} />
              <input type="hidden" name="next" value={`${base}/edit`} />
              <Button type="submit" disabled={publishing}>
                {publishing ? t("publish.working") : t("sites.goLive")}
              </Button>
            </form>
          ) : null}
          {canEdit && found.draftSnapshotId ? (
            <form action={undoEditAction}>
              <input type="hidden" name="siteId" value={found.id} />
              <input type="hidden" name="accountId" value={found.accountId} />
              <input type="hidden" name="next" value={`${base}/edit`} />
              <Button
                type="submit"
                variant="outline"
                aria-label={t("chat.undo")}
                title={t("chat.undo")}
              >
                <svg viewBox="0 0 16 16" className="size-4 md:hidden" aria-hidden>
                  <path
                    d="M6 3 2 7l4 4M3 7h7.5a3.5 3.5 0 0 1 0 7H8"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <span className="hidden md:inline">{t("chat.undo")}</span>
              </Button>
            </form>
          ) : null}
          {canPublish &&
          found.currentSnapshotId &&
          found.draftSnapshotId &&
          (found.draftSnapshotId !== found.currentSnapshotId || draftRunning) ? (
            <div className="inline-flex items-stretch">
              <form action={readyChange ? approveChangeAction : publishDraftAction}>
                <input type="hidden" name="siteId" value={found.id} />
                <input type="hidden" name="accountId" value={found.accountId} />
                <input type="hidden" name="next" value={`${base}/edit`} />
                {readyChange ? (
                  <input type="hidden" name="changeRequestId" value={readyChange.id} />
                ) : (
                  <input type="hidden" name="snapshotId" value={found.draftSnapshotId} />
                )}
                <Button
                  type="submit"
                  disabled={publishing}
                  style={{ borderTopRightRadius: 0, borderBottomRightRadius: 0 }}
                >
                  {publishing ? t("publish.working") : t("chat.approve")}
                </Button>
              </form>
              <SchedulePanel
                joined
                siteId={found.id}
                accountId={found.accountId}
                snapshotId={found.draftSnapshotId}
                timeZone={found.timeZone || "UTC"}
              />
            </div>
          ) : null}
        </div>
      </div>
      <div className="builder-grid grid min-h-0 flex-1">
        <section className="flex min-h-0 flex-col border-border md:border-r">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
            {query.error ? <Alert variant="destructive">{t("sites.failed")}</Alert> : null}
            {found.status === "failed" ? (
              <Alert variant="destructive">{latest?.error ?? t("sites.failed")}</Alert>
            ) : null}
            {found.status === "failed" &&
            can(principal, "site.manage", { accountId: found.accountId, siteId: found.id }) &&
            assessRetry({ sourceUrl: found.sourceUrl, runs }).ok ? (
              <RetryImportForm siteId={found.id} />
            ) : null}
            <PublishPanel
              run={publishRun}
              siteId={found.id}
              checksHref={`${base}/edit`}
              canRetry={
                canPublish &&
                (retryOf(publishRun)?.kind === "host-map" ||
                  (!(pendingSnapshot && !found.currentSnapshotId && found.status === "preview") &&
                    !(found.draftSnapshotId && found.draftSnapshotId !== found.currentSnapshotId)))
              }
              retryNext={`${base}/edit`}
            />
            {found.status === "live" &&
            !publishing &&
            !publishNeedsAttention(publishRun) &&
            (!found.draftSnapshotId || found.draftSnapshotId === found.currentSnapshotId) ? (
              <p
                role="status"
                className="rounded-md border border-[var(--brand-signal)]/30 bg-[var(--done-wash)] px-4 py-3 text-sm"
              >
                {t("sites.live")}
              </p>
            ) : null}
            {working ? (
              <>
                <Thinking label={t("chat.working")} brand={brand} />
                <Steps items={[{ id: "draft", label: "Updating the draft", state: "active" }]} />
              </>
            ) : null}
            {messages.some((item) => item.body === "Someone else is editing this site.") ? (
              <Alert variant="warning">{t("chat.locked")}</Alert>
            ) : null}
            <div>
              {messages.map((item) => {
                const you = item.author === "user";
                return (
                  <div key={item.id} className={you ? "mb-4 flex justify-end" : "mb-4 flex gap-3"}>
                    {you ? null : (
                      <BrandMark
                        logoSrc={brand.logoUrl}
                        mark={brand.mark}
                        name={brand.name}
                        background="bg-[#14161a]"
                        className="size-[30px] rounded-[9px]"
                        logoClassName="max-h-[30px] max-w-[30px]"
                        markClassName="size-7"
                      />
                    )}
                    <p
                      className={
                        you
                          ? "max-w-[85%] rounded-2xl bg-[var(--you)] px-3 py-2 text-sm whitespace-pre-wrap"
                          : "max-w-[85%] rounded-2xl bg-muted px-3 py-2 text-sm whitespace-pre-wrap"
                      }
                    >
                      {chatBody(item.body)}
                    </p>
                  </div>
                );
              })}
            </div>
            {notes.length > 0 ? (
              <section>
                <h2 className="mb-2 text-sm font-semibold">{t("sites.fidelity")}</h2>
                <ul className="space-y-1 text-sm text-muted-foreground">
                  {notes.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </section>
            ) : null}
          </div>
          <div className="border-t border-border p-3">
            {draftId ? (
              <a
                className="preview-link mb-3 text-sm font-medium text-primary"
                href={`/sites/${found.id}/live`}
              >
                {t("chat.preview")}
              </a>
            ) : null}
            {can(principal, "site.comment", { accountId: found.accountId, siteId: found.id }) ? (
              <form
                id="composer"
                action={sendMessageAction}
                className="rounded-[18px] border border-[#dcdde1] bg-background px-4 pt-3.5 pb-2.5 shadow-[0_1px_2px_rgba(16,18,24,0.04),0_8px_24px_rgba(16,18,24,0.06)]"
              >
                <input type="hidden" name="siteId" value={found.id} />
                <input type="hidden" name="accountId" value={found.accountId} />
                <input type="hidden" name="next" value={`${base}/edit`} />
                <label className="sr-only" htmlFor="body">
                  {t("chat.placeholder")}
                </label>
                <Textarea
                  id="body"
                  name="body"
                  required
                  rows={3}
                  placeholder={t("chat.placeholder")}
                  className="min-h-14 resize-none border-0 p-0 shadow-none focus-visible:ring-0"
                />
                <div className="mt-2 flex justify-end">
                  <Button
                    type="submit"
                    size="icon"
                    aria-label={t("chat.send")}
                    className="rounded-full bg-[#14161a] text-white hover:bg-[#14161a]/90"
                  >
                    <span aria-hidden>↑</span>
                  </Button>
                </div>
              </form>
            ) : null}
          </div>
        </section>
        <BrowserFrame
          url={host}
          title={t("chat.preview")}
          src={draftId ? `/sites/${found.id}/live?v=${draftId}` : undefined}
        />
      </div>
    </div>
  );
}
