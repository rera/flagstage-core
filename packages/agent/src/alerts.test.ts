import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";

import {
  account,
  message,
  site,
  siteMembership,
  siteSchedule,
  snapshot,
  user,
  type Database
} from "@flagstage/db";
import * as schema from "@flagstage/db";
import { listSiteAlerts } from "@flagstage/publish";
import { MemoryBlobStore, livePrefix } from "@flagstage/storage";

import { postMessage } from "./turn";

async function fixture() {
  const client = new PGlite();
  const root = join(dirname(fileURLToPath(import.meta.url)), "../../db/drizzle");
  for (const file of [
    "0000_init.sql",
    "0001_auth_plugins.sql",
    "0003_builder.sql",
    "0004_schedule.sql",
    "0006_edit_settings.sql",
    "0009_site_roles_skills.sql",
    "0012_site_alerts.sql",
    "0016_user_profile.sql"
  ]) {
    for (const statement of readFileSync(join(root, file), "utf8").split(
      "--> statement-breakpoint"
    )) {
      if (statement.trim()) await client.exec(statement.trim());
    }
  }
  const db = drizzle(client, { schema }) as unknown as Database;
  const now = new Date();
  for (const id of ["owner", "editor", "viewer", "nobody"]) {
    await db.insert(user).values({
      id,
      name: id,
      email: `${id}@example.com`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now
    });
  }
  await db.insert(account).values({ id: "acct", name: "Acme", slug: "acme" });
  await db.insert(site).values({
    id: "site",
    accountId: "acct",
    name: "Docs",
    slug: "docs",
    status: "live",
    timeZone: "UTC"
  });
  await db
    .insert(snapshot)
    .values({ id: "snap", siteId: "site", kind: "publish", storagePrefix: "snapshots/site/snap/" });
  await db.update(site).set({ currentSnapshotId: "snap" }).where(eq(site.id, "site"));
  for (const role of ["owner", "editor", "viewer"]) {
    await db.insert(siteMembership).values({ id: `m-${role}`, siteId: "site", userId: role, role });
  }
  return { db, store: new MemoryBlobStore() };
}

const say = (
  ctx: Awaited<ReturnType<typeof fixture>>,
  userId: string,
  body: string,
  invalidated: string[][] = []
) =>
  postMessage({
    db: ctx.db,
    store: ctx.store,
    siteId: "site",
    userId,
    body,
    appOrigin: "http://localhost",
    invalidate: async (sync) => {
      invalidated.push(sync.changed);
    }
  });

async function liveAlerts(ctx: Awaited<ReturnType<typeof fixture>>) {
  const file = await ctx.store.get(`${livePrefix("site")}_content/alerts.json`);
  return file
    ? (JSON.parse(new TextDecoder().decode(file.body)) as { alerts: Array<{ message: string }> })
        .alerts
    : null;
}

describe("alerts from chat", () => {
  it("adds an alert, publishes its file, and ends it, with the same checks as the Schedule page", async () => {
    const ctx = await fixture();
    const invalidated: string[][] = [];
    const added = await say(
      ctx,
      "editor",
      "add a warning alert: The garden is closed today with link /weather",
      invalidated
    );
    expect(added.reply).toContain('Added the warning alert "The garden is closed today"');
    expect(await listSiteAlerts(ctx.db, "site")).toMatchObject([
      { message: "The garden is closed today", level: "warning", href: "/weather" }
    ]);
    expect((await liveAlerts(ctx))?.map((alert) => alert.message)).toEqual([
      "The garden is closed today"
    ]);
    expect(invalidated).toEqual([["_content/alerts.json", "_content/schema/alerts.schema.json"]]);
    const messages = await ctx.db.select().from(message);
    expect(messages.map((row) => row.author)).toEqual(["user", "system"]);

    const ended = await say(ctx, "owner", "end the alert");
    expect(ended.reply).toBe('Ended the alert "The garden is closed today".');
    expect(await liveAlerts(ctx)).toEqual([]);
    expect((await say(ctx, "owner", "end the alert")).reply).toBe("There isn't an alert to end.");
  });

  it("refuses someone who cannot edit the site, and changes nothing", async () => {
    const ctx = await fixture();
    for (const userId of ["viewer", "nobody"]) {
      const reply = (await say(ctx, userId, "add an alert: Hello")).reply;
      expect(reply).toBe("You need edit access to this site to change its alerts.");
    }
    expect(await listSiteAlerts(ctx.db, "site")).toEqual([]);
    await say(ctx, "editor", "add an alert: Hello");
    expect((await say(ctx, "viewer", "end the alert")).reply).toContain("edit access");
    expect(await listSiteAlerts(ctx.db, "site")).toHaveLength(1);
  });

  it("says why an alert was not added", async () => {
    const ctx = await fixture();
    const reply = (
      await say(ctx, "editor", "add an alert: Hi from Friday at 5pm until Friday at 9am")
    ).reply;
    expect(reply).toBe("I couldn't add that alert. endsAt: An alert must start before it ends.");
    expect((await say(ctx, "editor", "add an alert: " + "x".repeat(501))).reply).toContain(
      "Keep it to 500 characters"
    );
    expect(await listSiteAlerts(ctx.db, "site")).toEqual([]);
  });

  it("asks which alert when more than one could be meant, and ends the one named", async () => {
    const ctx = await fixture();
    await say(ctx, "editor", "add an alert: Garden closed");
    await say(ctx, "editor", "add an alert: Parking full");
    const ask = (await say(ctx, "editor", "end the alert")).reply;
    expect(ask).toContain("Which alert?");
    expect(ask).toContain("Garden closed");
    expect((await say(ctx, "editor", "end the parking alert")).reply).toBe(
      'Ended the alert "Parking full".'
    );
    expect((await liveAlerts(ctx))?.map((alert) => alert.message)).toEqual(["Garden closed"]);
  });

  it("removes an alert that has not started, and leaves an unmatched end request to the editor", async () => {
    const ctx = await fixture();
    await say(ctx, "editor", "add an alert: Sale from Friday at 9am");
    const open = await listSiteAlerts(ctx.db, "site");
    expect(open[0]?.startsAt).toBeTruthy();
    expect((await say(ctx, "editor", "end the sale alert")).reply).toContain(
      "which had not started"
    );
    expect(await listSiteAlerts(ctx.db, "site")).toEqual([]);
    await ctx.db
      .update(site)
      .set({ draftLockedBy: "viewer", draftLockedAt: new Date() })
      .where(eq(site.id, "site"));
    const unmatched = await say(ctx, "editor", "remove the footer alert banner styles");
    expect(unmatched.reply).toBe("Someone else is editing this site.");
  });
});

describe("scheduling from chat", () => {
  it("needs publish access to schedule a publish or take one down", async () => {
    const ctx = await fixture();
    for (const userId of ["viewer", "nobody"]) {
      for (const body of ["publish this on Friday at 9am", "take it down on Friday at 5pm"]) {
        expect((await say(ctx, userId, body)).reply).toBe(
          "You need publish access to this site to schedule a publish or take one down."
        );
      }
    }
    expect(await ctx.db.select().from(siteSchedule)).toEqual([]);
    expect((await say(ctx, "editor", "publish this on Friday at 9am")).reply).toMatch(
      /^I'll publish on Fri/
    );
    expect(await ctx.db.select().from(siteSchedule)).toHaveLength(1);
  });
});
