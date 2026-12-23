import { createHmac, randomUUID } from "node:crypto";
import { STATUS_CODES } from "node:http";

import { and, eq, sql } from "drizzle-orm";

import {
  clearPluginSecret,
  pinnedFetch,
  pluginSecretNames,
  publicAddresses,
  readPluginSecret,
  setPluginSecret
} from "@flagstage/core";
import { webhookEndpoint, type Database, type WebhookDelivery } from "@flagstage/db";
import { WEBHOOKS_PLUGIN_ID as pluginId, webhookEvents } from "@flagstage/plugins";

type Endpoint = typeof webhookEndpoint.$inferSelect;
type Event = (typeof webhookEvents)[number]["id"];

function slot(siteId: string, id: string) {
  return { siteId, pluginId, name: "key_" + id.replaceAll("-", "") };
}

function match(siteId: string, id: string) {
  return and(eq(webhookEndpoint.siteId, siteId), eq(webhookEndpoint.id, id));
}

export async function listEndpoints(db: Database, siteId: string) {
  const names = new Set(await pluginSecretNames(db, siteId, pluginId));
  const rows = await db
    .select()
    .from(webhookEndpoint)
    .where(eq(webhookEndpoint.siteId, siteId))
    .orderBy(webhookEndpoint.name);
  return rows.map((row) => ({ ...row, hasKey: names.has(slot(siteId, row.id).name) }));
}

function validDestination(value: string) {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password && !url.hash;
}

export async function saveEndpoint(
  db: Database,
  key: Buffer,
  siteId: string,
  userId: string,
  data: FormData
): Promise<{ id: string; error?: never } | { error: string; id?: never }> {
  const existing = String(data.get("id") ?? "");
  const id = existing || randomUUID();
  const name = String(data.get("name") ?? "").trim();
  const url = String(data.get("url") ?? "").trim();
  const intent = data.get("intent");
  const secret = String(data.get("secret") ?? "");
  const events = webhookEvents
    .filter((event) => data.getAll("events").includes(event.id))
    .map((event) => event.id);
  const enabled = data.has("enabled");
  if (intent !== "clear") {
    if (!name || name.length > 100) return { error: "Enter a name up to 100 characters." };
    if (!validDestination(url) || url.length > 2048)
      return { error: "Enter an HTTPS URL without credentials or a fragment." };
    if ((secret || intent === "key") && (!secret.trim() || secret.length > 1024))
      return { error: "Enter a signing secret up to 1024 characters." };
    if (intent !== "key" && enabled && !events.length)
      return { error: "Select an event to turn on this endpoint." };
  }
  return db.transaction(async (tx) => {
    const where = match(siteId, id);
    const [current] = existing
      ? await tx.select().from(webhookEndpoint).where(where).for("update")
      : [];
    if (existing && !current) return { error: "Endpoint not found." };
    const location = slot(siteId, id);
    if (intent === "clear") {
      if (!current) return { error: "Endpoint not found." };
      await clearPluginSecret(tx, location);
    } else {
      if (secret) await setPluginSecret(tx, key, { ...location, userId, value: secret });
      if (enabled && !secret && !(await readPluginSecret(tx, key, location)))
        return { error: "Save a signing secret to turn on this endpoint." };
      const values =
        intent === "key"
          ? { name, url, enabled: current?.enabled ?? false, events: current?.events ?? [] }
          : { name, url, enabled, events };
      if (current)
        await tx
          .update(webhookEndpoint)
          .set({ ...values, ...(current.url !== url ? { deliveries: [] } : {}) })
          .where(where);
      else await tx.insert(webhookEndpoint).values({ id, siteId, ...values });
    }
    return { id };
  });
}

async function postWebhook(url: string, body: string, secret: string) {
  if (!validDestination(url)) throw new Error("Invalid destination");
  const addresses = await publicAddresses(new URL(url).hostname, { env: {} });
  const signature = createHmac("sha256", secret).update(body).digest("hex");
  const response = await pinnedFetch(
    url,
    {
      method: "POST",
      body,
      signal: AbortSignal.timeout(5000),
      headers: {
        "content-type": "application/json",
        "x-flagstage-signature": "sha256=" + signature
      }
    },
    addresses
  );
  await response.body?.cancel().catch(() => undefined);
  return response.status;
}

async function deliver(db: Database, key: Buffer, endpoint: Endpoint, event: string, body: string) {
  const { id, siteId, url } = endpoint;
  const location = slot(siteId, id);
  const secret = await readPluginSecret(db, key, location);
  // A cleared key pauses the endpoint. A stored key that no longer decrypts needs attention.
  if (!secret && !(await pluginSecretNames(db, siteId, pluginId)).includes(location.name)) {
    return false;
  }
  let sent = false;
  let summary: string;
  if (!secret) {
    summary = "The signing secret could not be read. Replace the key.";
  } else {
    try {
      const status = await postWebhook(url, body, secret);
      sent = status >= 200 && status < 300;
      summary = ["HTTP", status, STATUS_CODES[status]].join(" ").trim();
    } catch (error) {
      summary =
        error instanceof Error && error.name === "AbortError"
          ? "The request timed out."
          : "Could not connect. Check that the URL is public and reachable.";
    }
  }
  const result: WebhookDelivery = { at: new Date().toISOString(), event, sent, summary };
  // Prepend atomically so concurrent submissions keep each other's results.
  await db
    .update(webhookEndpoint)
    .set({
      deliveries: sql`(${JSON.stringify([result])}::jsonb || ${webhookEndpoint.deliveries}) - 10`
    })
    .where(and(match(siteId, id), eq(webhookEndpoint.url, url)));
  return true;
}

export async function testEndpoint(db: Database, key: Buffer, siteId: string, id: string) {
  const [endpoint] = await db.select().from(webhookEndpoint).where(match(siteId, id));
  return endpoint && deliver(db, key, endpoint, "Test", JSON.stringify({ event: "test", siteId }));
}

export async function dispatchWebhooks(
  db: Database,
  key: Buffer,
  siteId: string,
  event: Event,
  data: Record<string, unknown>
) {
  const rows = await db
    .select()
    .from(webhookEndpoint)
    .where(and(eq(webhookEndpoint.siteId, siteId), eq(webhookEndpoint.enabled, true)));
  const body = JSON.stringify({ event, siteId, data });
  const label = webhookEvents.find((item) => item.id === event)!.label;
  await Promise.allSettled(
    rows
      .filter((row) => row.events.includes(event))
      .map((row) => deliver(db, key, row, label, body))
  );
}
