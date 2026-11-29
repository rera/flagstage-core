import { describe, expect, it } from "vitest";

import { buildTimeline, describeAlertWindow } from "./timeline";
import type { ScheduleRow } from "./schedule";

const now = new Date("2026-07-10T12:00:00Z");

function publish(id: string, status: string, publishAt: string, revertAt?: string): ScheduleRow {
  return {
    id,
    siteId: "site",
    snapshotId: "snap",
    publishAt: new Date(publishAt),
    revertAt: revertAt ? new Date(revertAt) : null,
    revertToSnapshotId: null,
    status,
    actorUserId: null,
    summary: "",
    createdAt: now,
    updatedAt: now
  };
}

const ids = (rows: ReturnType<typeof buildTimeline>["active"]) =>
  rows.map((row) => (row.type === "alert" ? `alert:${row.alert.id}` : `publish:${row.row.id}`));

describe("buildTimeline", () => {
  const timeline = buildTimeline({
    now,
    schedules: [
      publish("later", "scheduled", "2026-07-20T09:00:00Z"),
      publish("soon", "scheduled", "2026-07-11T09:00:00Z"),
      publish("holding", "live", "2026-07-09T09:00:00Z", "2026-07-12T09:00:00Z"),
      publish("done", "live", "2026-07-08T09:00:00Z"),
      publish("undone", "reverted", "2026-07-01T09:00:00Z", "2026-07-02T09:00:00Z"),
      publish("dropped", "cancelled", "2026-07-05T09:00:00Z")
    ],
    alerts: [
      { id: "closed", message: "Closed", level: "critical", startsAt: "2026-07-10T08:00:00.000Z" },
      { id: "sale", message: "Sale", level: "info", startsAt: "2026-07-15T00:00:00.000Z" },
      {
        id: "storm",
        message: "Storm",
        level: "warning",
        startsAt: "2026-07-03T00:00:00.000Z",
        endsAt: "2026-07-04T00:00:00.000Z"
      },
      { id: "always", message: "Welcome", level: "info" }
    ]
  });

  it("puts publishes and alerts in one list, grouped by whether they are in effect", () => {
    expect(ids(timeline.active)).toEqual(["alert:always", "publish:holding", "alert:closed"]);
    expect(ids(timeline.upcoming)).toEqual(["publish:soon", "alert:sale", "publish:later"]);
  });

  it("lists past rows newest first, whichever kind they are", () => {
    expect(ids(timeline.past)).toEqual([
      "publish:done",
      "publish:dropped",
      "alert:storm",
      "publish:undone"
    ]);
  });

  it("labels every row with its type", () => {
    const rows = [...timeline.active, ...timeline.upcoming, ...timeline.past];
    expect(new Set(rows.map((row) => row.type))).toEqual(new Set(["publish", "alert"]));
  });

  it("is empty for a site with nothing timed", () => {
    expect(buildTimeline({ schedules: [], alerts: [], now })).toEqual({
      active: [],
      upcoming: [],
      past: []
    });
  });
});

describe("describeAlertWindow", () => {
  const say = (date: Date) => date.toISOString().slice(0, 10);
  it("says what each window is doing now", () => {
    expect(describeAlertWindow({ startsAt: "2026-07-01T00:00:00Z" }, say, now)).toBe(
      "Showing now, until someone ends it"
    );
    expect(describeAlertWindow({ endsAt: "2026-07-12T00:00:00Z" }, say, now)).toBe(
      "Showing now, until 2026-07-12"
    );
    expect(
      describeAlertWindow(
        { startsAt: "2026-07-15T00:00:00Z", endsAt: "2026-07-16T00:00:00Z" },
        say,
        now
      )
    ).toBe("Shows from 2026-07-15 until 2026-07-16");
    expect(
      describeAlertWindow(
        { startsAt: "2026-07-01T00:00:00Z", endsAt: "2026-07-02T00:00:00Z" },
        say,
        now
      )
    ).toBe("Showed from 2026-07-01 until 2026-07-02");
  });
});
