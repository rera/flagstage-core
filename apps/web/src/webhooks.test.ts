import { createHmac, randomBytes } from "node:crypto";

import { eq } from "drizzle-orm";
import { describe, expect, it, vi, beforeEach } from "vitest";

import { pinnedFetch, readPluginSecret } from "@flagstage/core";
import { pluginSecret, webhookEndpoint } from "@flagstage/db";
import { getPlugin } from "@flagstage/plugins";

import { testDatabase } from "./test-database";
import { webhookAction } from "./webhook-actions";
import { dispatchWebhooks, listEndpoints, saveEndpoint, testEndpoint } from "./webhooks";

vi.mock("@flagstage/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@flagstage/core")>()),
  pinnedFetch: vi.fn()
}));
vi.mock("./guard", () => ({
  requireSite: async () => ({
    principal: { orgRole: "none", memberships: [{ accountId: "a", role: "member" }] },
    site: { id: "s", accountId: "a" }
  }),
  database: () => {
    throw new Error("Unexpected database access");
  }
}));

const key = randomBytes(32);
function form(values: Record<string, string> = {}) {
  const data = new FormData();
  for (const [name, value] of Object.entries({
    name: "Inbox",
    url: "https://192.0.2.1/inbox",
    secret: "first-key",
    events: "form.submitted",
    enabled: "on",
    ...values
  }))
    data.set(name, value);
  return data;
}
const transport = vi.mocked(pinnedFetch);

describe("Webhooks", () => {
  beforeEach(() => {
    transport.mockReset().mockResolvedValue(new Response(null, { status: 204 }));
  });
  it("uses Forms permissions and denies read-only members every write and test", async () => {
    expect(getPlugin("webhooks")).toMatchObject({
      defaultEnabled: false,
      hooks: { adminPage: { read: "form.read", manage: "form.manage" } }
    });
    for (const intent of ["save", "key", "clear", "test"])
      await expect(webhookAction("acme", "s", form({ intent }))).rejects.toMatchObject({
        digest: expect.stringContaining("/no-access")
      });
    expect(transport).not.toHaveBeenCalled();
  });

  it("binds encrypted keys to the site and endpoint, supports replacement and stops on clear", async () => {
    const { db, siteId } = await testDatabase();
    const { id } = await saveEndpoint(db, key, siteId, "u", form({ intent: "key" }));
    expect(id).toBeTruthy();
    const [stored] = await db.select().from(pluginSecret);
    expect(stored!.ciphertext).not.toContain("first-key");
    expect(JSON.stringify(await listEndpoints(db, siteId))).not.toContain("first-key");
    expect(await readPluginSecret(db, key, stored!)).toBe("first-key");
    expect(
      await saveEndpoint(db, key, "another", "u", form({ id: id!, intent: "clear" }))
    ).toHaveProperty("error");
    expect(await testEndpoint(db, key, "another", id!)).toBeFalsy();
    await saveEndpoint(
      db,
      key,
      siteId,
      "u",
      form({ id: id!, secret: "second-key", intent: "key" })
    );
    expect(await readPluginSecret(db, key, stored!)).toBe("second-key");
    expect((await listEndpoints(db, siteId))[0]?.enabled).toBe(false);
    await saveEndpoint(db, key, siteId, "u", form({ id: id!, secret: "" }));
    await dispatchWebhooks(db, randomBytes(32), siteId, "form.submitted", {});
    expect((await listEndpoints(db, siteId))[0]?.deliveries[0]).toMatchObject({
      sent: false,
      summary: expect.stringContaining("Replace the key")
    });
    await saveEndpoint(db, key, siteId, "u", form({ id: id!, intent: "clear" }));
    expect(await readPluginSecret(db, key, stored!)).toBeUndefined();
    await dispatchWebhooks(db, key, siteId, "form.submitted", {});
    expect(await testEndpoint(db, key, siteId, id!)).toBe(false);
    expect(transport).not.toHaveBeenCalled();
  });

  it("signs the exact JSON for matching endpoints and keeps independent results", async () => {
    const { db, siteId } = await testDatabase();
    const { id } = await saveEndpoint(db, key, siteId, "u", form());
    await saveEndpoint(
      db,
      key,
      siteId,
      "u",
      form({ name: "Archive", url: "https://192.0.2.1/archive", secret: "other-key" })
    );
    const off = form({ name: "Off" });
    off.delete("enabled");
    await saveEndpoint(db, key, siteId, "u", off);
    const other = await saveEndpoint(db, key, siteId, "u", form({ name: "Other" }));
    await db
      .update(webhookEndpoint)
      .set({ events: ["future"] })
      .where(eq(webhookEndpoint.id, other.id!));
    transport.mockImplementation(
      async (url) => new Response(null, { status: url.endsWith("archive") ? 503 : 201 })
    );
    const data = { formKey: "contact", fields: { message: "Hello ✓" } };
    await dispatchWebhooks(db, key, siteId, "form.submitted", data);
    expect(transport).toHaveBeenCalledTimes(2);
    for (const [url, init, addresses] of transport.mock.calls) {
      const body = JSON.stringify({ event: "form.submitted", siteId, data });
      const signature = createHmac("sha256", url.endsWith("archive") ? "other-key" : "first-key")
        .update(body)
        .digest("hex");
      expect(init).toMatchObject({
        method: "POST",
        body,
        headers: {
          "x-flagstage-signature": "sha256=" + signature,
          "content-type": "application/json"
        }
      });
      expect(addresses).toEqual([{ address: "192.0.2.1", family: 4 }]);
    }
    const rows = await listEndpoints(db, siteId);
    expect(rows[0]?.deliveries[0]).toMatchObject({
      sent: false,
      summary: "HTTP 503 Service Unavailable"
    });
    expect(rows[1]?.deliveries[0]).toMatchObject({ sent: true, summary: "HTTP 201 Created" });
    transport.mockRejectedValueOnce(new Error("private details"));
    await testEndpoint(db, key, siteId, id!);
    expect(JSON.parse(String(transport.mock.calls.at(-1)?.[1].body))).toEqual({
      event: "test",
      siteId
    });
    const history = (await listEndpoints(db, siteId))[1]!.deliveries;
    expect(history[0]).toMatchObject({
      event: "Test",
      sent: false,
      summary: expect.stringContaining("Could not connect")
    });
    expect(history[1]?.sent).toBe(true);
    for (let i = 0; i < 10; i++) await testEndpoint(db, key, siteId, id!);
    expect((await listEndpoints(db, siteId))[1]?.deliveries).toHaveLength(10);
  });

  it("rejects incomplete setups and never connects to private destinations", async () => {
    const { db, siteId } = await testDatabase();
    for (const data of [
      form({ url: "http://example.org" }),
      form({ secret: "" }),
      form({ events: "unknown" }),
      form({ url: "https://user@example.com" })
    ]) {
      expect(await saveEndpoint(db, key, siteId, "u", data)).toHaveProperty("error");
    }
    const { id } = await saveEndpoint(db, key, siteId, "u", form({ url: "https://127.0.0.1/" }));
    await testEndpoint(db, key, siteId, id!);
    expect(transport).not.toHaveBeenCalled();
    expect((await listEndpoints(db, siteId))[0]?.deliveries[0]?.sent).toBe(false);
  });
});
