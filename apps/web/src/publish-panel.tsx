import { isActivePublish, type PublishRunRow } from "@flagstage/publish";
import { Alert, t } from "@flagstage/ui";

import { ImportWatch } from "./import-watch";
import { publishSteps } from "./publish-steps";
import { RetryPublishForm } from "./retry-publish-form";

type Run = Pick<PublishRunRow, "kind" | "status" | "step" | "timings" | "error">;

/** Whether a page shows this run: one in progress, or one that ended without going live. */
export function publishNeedsAttention(run: Run | undefined): run is Run {
  return Boolean(run) && run?.status !== "succeeded";
}

function StepMark({ state }: { state: "done" | "active" | "failed" | "wait" }) {
  const look =
    state === "done"
      ? "bg-[var(--done)]"
      : state === "failed"
        ? "bg-destructive"
        : state === "active"
          ? "animate-spin border-2 border-[var(--prog)] border-t-transparent"
          : "bg-border";
  return <span className={`size-2 shrink-0 rounded-full ${look}`} aria-hidden />;
}

/**
 * Where a publish is. While it runs the page refreshes itself, and each phase
 * shows as done, running, or waiting. A failed run says so, names the phase it
 * stopped in, and offers Retry when the viewer can publish. A run that the
 * publish checks refused links to the checks. A run that went live shows nothing,
 * because the site's own status says Live.
 */
export function PublishPanel({
  run,
  siteId,
  checksHref,
  canRetry,
  retryNext
}: {
  run: Run | undefined;
  siteId: string;
  checksHref: string;
  canRetry: boolean;
  retryNext?: string;
}) {
  if (!publishNeedsAttention(run)) return null;
  if (isActivePublish(run)) {
    const steps = publishSteps(run);
    const done = steps.filter((item) => item.state === "done").length;
    return (
      <>
        <ImportWatch siteId={siteId} />
        <Alert data-publish-state="running" aria-live="polite">
          <p className="font-medium">
            {run.kind === "go-live" ? t("publish.running.go-live") : t("publish.running")}
          </p>
          <div
            className="mt-3 h-2 overflow-hidden rounded-full bg-muted"
            role="meter"
            aria-label="Publish progress"
            aria-valuemin={0}
            aria-valuemax={steps.length}
            aria-valuenow={done}
          >
            <div
              className="h-full bg-primary transition-[width]"
              style={{
                width: `${steps.length === 0 ? 0 : Math.round((done / steps.length) * 100)}%`
              }}
            />
          </div>
          <ol className="mt-3 space-y-1.5">
            {steps.map((item) => (
              <li
                key={item.id}
                data-step={item.id}
                data-state={item.state}
                aria-current={item.state === "active" ? "step" : undefined}
                className={`flex items-center gap-2.5 ${item.state === "wait" ? "text-muted-foreground" : ""}`}
              >
                <StepMark state={item.state} />
                <span className={item.state === "active" ? "font-medium" : undefined}>
                  {item.label}
                </span>
              </li>
            ))}
          </ol>
        </Alert>
      </>
    );
  }
  if (run.status === "blocked") {
    return (
      <Alert variant="warning" data-publish-state="blocked">
        <p>{run.error || t("publish.blocked")}</p>
        <a href={checksHref} className="mt-2 inline-block font-medium underline">
          {t("publish.reviewChecks")}
        </a>
      </Alert>
    );
  }
  return (
    <Alert variant="destructive" data-publish-state="failed">
      <p className="font-medium">{t("publish.failedTitle")}</p>
      <p className="mt-1">{run.error || t("publish.failed")}</p>
      {canRetry ? <RetryPublishForm siteId={siteId} next={retryNext} /> : null}
    </Alert>
  );
}
