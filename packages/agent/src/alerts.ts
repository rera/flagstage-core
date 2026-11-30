import { canChangeTimelineRow, loadGrants, type TimelineRowType } from "@flagstage/core";
import type { Database } from "@flagstage/db";
import { AlertError, alertStatus, type SiteAlert } from "@flagstage/plugins";
import {
  createAlert,
  describeInstant,
  endAlert,
  listSiteAlerts,
  publishAlerts,
  type AlertIntent
} from "@flagstage/publish";
import type { BlobStore } from "@flagstage/storage";

type Settle = Parameters<typeof publishAlerts>[3];

function quoted(alert: SiteAlert): string {
  return `"${alert.message}"`;
}

function windowText(alert: SiteAlert, zone: string): string {
  const from = alert.startsAt ? ` from ${describeInstant(new Date(alert.startsAt), zone)}` : "";
  const until = alert.endsAt ? ` until ${describeInstant(new Date(alert.endsAt), zone)}` : "";
  if (!from && !until) return "It shows now, until someone ends it.";
  if (!from) return `It shows now${until}.`;
  return `It shows${from}${until || ", until someone ends it"}.`;
}

/** Whether the person may change a row of this type on the site's Schedule, read fresh from their grants. */
export async function mayChangeTimelineRow(
  db: Database,
  userId: string,
  type: TimelineRowType,
  site: { id: string; accountId: string }
): Promise<boolean> {
  const grants = await loadGrants(db, userId).catch(() => null);
  return (
    grants !== null &&
    canChangeTimelineRow(
      {
        id: userId,
        orgRole: grants.orgRole,
        disabled: grants.disabled,
        memberships: grants.memberships,
        siteGrants: grants.siteGrants
      },
      type,
      { accountId: site.accountId, siteId: site.id }
    )
  );
}

function ask(candidates: SiteAlert[]): string {
  const lines = candidates.map((alert) => `${alert.id}: ${alert.message}`).join("; ");
  return `Which alert? Say "end the <id> alert". ${lines}`;
}

/**
 * Carry out an alert request from chat. It applies the rules the Schedule page
 * does: the person needs edit access to the site, and the alert goes through the
 * same checks. Returns the reply, or null when the line should go to the editor
 * as an ordinary request.
 */
export async function runAlertIntent(input: {
  db: Database;
  store: BlobStore;
  site: { id: string; accountId: string; timeZone: string };
  userId: string;
  intent: AlertIntent;
  now?: Date;
  invalidate?: Settle;
}): Promise<string | null> {
  const { db, site, intent } = input;
  const now = input.now ?? new Date();
  if (!(await mayChangeTimelineRow(db, input.userId, "alert", site))) {
    return "You need edit access to this site to change its alerts.";
  }

  const publish = async (): Promise<string> => {
    try {
      await publishAlerts(db, input.store, site.id, input.invalidate);
      return "";
    } catch {
      return " It is saved, and the live copy will catch up on the next publish.";
    }
  };

  if (intent.action === "create") {
    try {
      const alert = await createAlert(db, {
        siteId: site.id,
        alert: intent.alert,
        actorUserId: input.userId
      });
      const note = await publish();
      return `Added the ${alert.level} alert ${quoted(alert)}. ${windowText(alert, site.timeZone)}${note}`;
    } catch (error) {
      if (error instanceof AlertError) return `I couldn't add that alert. ${error.message}`;
      throw error;
    }
  }

  const open = (await listSiteAlerts(db, site.id)).filter(
    (alert) => alertStatus(alert, now) !== "past"
  );
  let candidates = open;
  if (intent.target) {
    const wanted = intent.target.toLowerCase();
    candidates = open.filter(
      (alert) => alert.id.toLowerCase() === wanted || alert.message.toLowerCase().includes(wanted)
    );
    if (candidates.length === 0) return null;
  }
  if (candidates.length === 0) return "There isn't an alert to end.";
  const [target] = candidates;
  if (candidates.length > 1 || !target) return ask(candidates);
  const outcome = await endAlert(db, { siteId: site.id, id: target.id, now });
  const note = await publish();
  return outcome === "removed"
    ? `Removed the alert ${quoted(target)}, which had not started.${note}`
    : `Ended the alert ${quoted(target)}.${note}`;
}
