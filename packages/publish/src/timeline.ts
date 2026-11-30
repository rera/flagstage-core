import { alertStatus, type SiteAlert } from "@flagstage/plugins";

import type { ScheduleRow } from "./schedule";

export type TimelineGroup = "active" | "upcoming" | "past";

export type TimelineRow =
  | { type: "publish"; group: TimelineGroup; at: Date; row: ScheduleRow }
  | { type: "alert"; group: TimelineGroup; at: Date | null; alert: SiteAlert };

export type Timeline = Record<TimelineGroup, TimelineRow[]>;

function publishGroup(row: ScheduleRow): TimelineGroup {
  if (row.status === "scheduled" || row.status === "publishing") return "upcoming";
  if ((row.status === "live" || row.status === "reverting") && row.revertAt) return "active";
  return "past";
}

const NO_START = Number.NEGATIVE_INFINITY;
const time = (row: TimelineRow) => (row.at ? row.at.getTime() : NO_START);
const key = (row: TimelineRow) => (row.type === "alert" ? row.alert.id : row.row.id);

/** The moment a past row stopped mattering, so the newest of them comes first. */
function endedAt(row: TimelineRow): number {
  if (row.type === "publish") {
    const ended = row.row.status === "reverted" ? row.row.revertAt : null;
    return (ended ?? row.row.publishAt).getTime();
  }
  return row.alert.endsAt ? Date.parse(row.alert.endsAt) : time(row);
}

/**
 * One list for everything timed on a site: scheduled publishes and alert
 * windows together. A row is active while it is in effect, upcoming before it
 * starts, and past once it is over. Active and upcoming rows run soonest
 * first. Past rows run newest first.
 */
export function buildTimeline(input: {
  schedules: readonly ScheduleRow[];
  alerts: readonly SiteAlert[];
  now?: Date;
}): Timeline {
  const now = input.now ?? new Date();
  const rows: TimelineRow[] = [
    ...input.schedules.map((row): TimelineRow => ({
      type: "publish",
      group: publishGroup(row),
      at: row.publishAt,
      row
    })),
    ...input.alerts.map((alert): TimelineRow => ({
      type: "alert",
      group: alertStatus(alert, now),
      at: alert.startsAt ? new Date(alert.startsAt) : null,
      alert
    }))
  ];
  const timeline: Timeline = { active: [], upcoming: [], past: [] };
  for (const row of rows) timeline[row.group].push(row);
  const ahead = (a: TimelineRow, b: TimelineRow) =>
    time(a) === time(b) ? (key(a) < key(b) ? -1 : 1) : time(a) < time(b) ? -1 : 1;
  const behind = (a: TimelineRow, b: TimelineRow) =>
    endedAt(a) === endedAt(b) ? (key(a) < key(b) ? -1 : 1) : endedAt(a) > endedAt(b) ? -1 : 1;
  timeline.active.sort(ahead);
  timeline.upcoming.sort(ahead);
  timeline.past.sort(behind);
  return timeline;
}

/** What a row says about its window, in the site's zone. */
export function describeAlertWindow(
  alert: Pick<SiteAlert, "startsAt" | "endsAt">,
  describe: (date: Date) => string,
  now: Date = new Date()
): string {
  const status = alertStatus(alert, now);
  const from = alert.startsAt ? describe(new Date(alert.startsAt)) : null;
  const until = alert.endsAt ? describe(new Date(alert.endsAt)) : null;
  if (status === "past") return `Showed${from ? ` from ${from}` : ""} until ${until ?? "it ended"}`;
  if (status === "upcoming") return `Shows from ${from}${until ? ` until ${until}` : ""}`;
  return `Showing now${until ? `, until ${until}` : ", until someone ends it"}`;
}
