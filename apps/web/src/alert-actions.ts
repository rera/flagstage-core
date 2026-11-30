"use server";

import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";

import { emitFailure, failureLogger } from "@flagstage/config";
import { canChangeTimelineRow } from "@flagstage/core";
import { account, site } from "@flagstage/db";
import { AlertError } from "@flagstage/plugins";
import {
  createAlert,
  endAlert,
  localInputToUtc,
  syncAlertsHost,
  updateAlert
} from "@flagstage/publish";

import { database, requirePrincipal } from "./guard";

async function editableSite(siteId: string) {
  const principal = await requirePrincipal();
  const rows = await database().select().from(site).where(eq(site.id, siteId)).limit(1);
  const found = rows[0];
  if (!found || !canChangeTimelineRow(principal, "alert", { accountId: found.accountId, siteId })) {
    redirect("/no-access");
  }
  const owner = await database()
    .select({ slug: account.slug })
    .from(account)
    .where(eq(account.id, found.accountId))
    .limit(1);
  const slug = owner[0]?.slug;
  if (!slug) redirect("/no-access");
  return { principal, found, page: `/a/${slug}/sites/${siteId}/schedule` };
}

function local(formData: FormData, name: string, zone: string): string {
  const raw = String(formData.get(name) ?? "").trim();
  if (!raw) return "";
  const when = localInputToUtc(raw, zone);
  if (!when) throw new AlertError(`${name === "startsAt" ? "Start" : "End"} is not a valid time.`);
  return when.date.toISOString();
}

async function publish(siteId: string) {
  try {
    await syncAlertsHost(database(), siteId);
  } catch (error) {
    emitFailure(failureLogger("web"), "publish", { err: error, siteId }, "alerts did not publish");
  }
}

function failed(page: string, error: unknown): never {
  if (!(error instanceof AlertError)) throw error;
  redirect(`${page}?alertError=${encodeURIComponent(error.message)}`);
}

/** Add an alert, or change the one named by `alertId`. Needs edit access to the site. */
export async function saveAlertAction(formData: FormData) {
  const siteId = String(formData.get("siteId") ?? "");
  const { principal, found, page } = await editableSite(siteId);
  const zone = found.timeZone || "UTC";
  const alertId = String(formData.get("alertId") ?? "");
  try {
    const fields = {
      message: String(formData.get("message") ?? ""),
      level: String(formData.get("level") ?? "info") as "info" | "warning" | "critical",
      href: String(formData.get("href") ?? ""),
      startsAt: local(formData, "startsAt", zone),
      endsAt: local(formData, "endsAt", zone)
    };
    if (alertId) await updateAlert(database(), { siteId, id: alertId, changes: fields });
    else await createAlert(database(), { siteId, alert: fields, actorUserId: principal.id });
  } catch (error) {
    failed(page, error);
  }
  await publish(siteId);
  redirect(page);
}

/** End an alert now. Needs edit access to the site. */
export async function endAlertAction(formData: FormData) {
  const siteId = String(formData.get("siteId") ?? "");
  const { page } = await editableSite(siteId);
  try {
    await endAlert(database(), { siteId, id: String(formData.get("alertId") ?? "") });
  } catch (error) {
    failed(page, error);
  }
  await publish(siteId);
  redirect(page);
}
