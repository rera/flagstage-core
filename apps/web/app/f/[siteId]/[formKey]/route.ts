import { createHash } from "node:crypto";

import { eq } from "drizzle-orm";
import { after } from "next/server";

import { loadConfig, mailFrom } from "@flagstage/config";
import { pluginSecretsKey } from "@flagstage/core";
import { leadForm, formSubmission } from "@flagstage/db";
import {
  corsHeaders,
  isHoneypot,
  logMailFailure,
  notifyRecipients,
  sendEmail,
  submissionLetter,
  takeToken
} from "@flagstage/forms";

import { brandNow } from "../../../../src/brand";
import { database } from "../../../../src/guard";
import { hostsFor } from "../../../../src/site-hosts";
import { readLivePluginsFile } from "../../../../src/plugin-config";
import { dispatchWebhooks } from "../../../../src/webhooks";

async function fieldsFrom(request: Request): Promise<Record<string, string>> {
  const type = request.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const body = (await request.json()) as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(body).map(([key, value]) => [key, String(value ?? "")])
    );
  }
  const form = await request.formData();
  const fields: Record<string, string> = {};
  for (const [key, value] of form.entries()) {
    if (typeof value === "string") fields[key] = value;
  }
  return fields;
}

export async function OPTIONS(
  request: Request,
  context: { params: Promise<{ siteId: string; formKey: string }> }
) {
  const { siteId } = await context.params;
  const headers = corsHeaders(request.headers.get("origin"), await hostsFor(siteId));
  return new Response(null, { status: 204, headers });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ siteId: string; formKey: string }> }
) {
  const { siteId, formKey } = await context.params;
  const hosts = await hostsFor(siteId);
  const headers = corsHeaders(request.headers.get("origin"), hosts);
  const forms = await database().select().from(leadForm).where(eq(leadForm.siteId, siteId));
  const form = forms.find((item) => item.formKey === formKey);
  if (!form) return new Response("Not found", { status: 404, headers });
  const fields = await fieldsFrom(request);
  if (isHoneypot(fields)) return new Response(null, { status: 204, headers });
  const ip =
    (request.headers.get("x-forwarded-for") ?? "0.0.0.0").split(",")[0]?.trim() ?? "0.0.0.0";
  const allowed = await takeToken(database(), `form:${siteId}:${ip}`, 10, new Date());
  if (!allowed) return new Response("Slow down", { status: 429, headers });
  const stored = { ...fields };
  delete stored.website;
  const submissionId = crypto.randomUUID();
  await database()
    .insert(formSubmission)
    .values({
      id: submissionId,
      leadFormId: form.id,
      siteId,
      fields: stored,
      ipHash: createHash("sha256").update(ip).digest("hex"),
      userAgent: request.headers.get("user-agent")
    });
  const config = loadConfig();
  after(async () => {
    const live = await readLivePluginsFile(siteId);
    if (live?.plugins.webhooks?.enabled) {
      await dispatchWebhooks(database(), pluginSecretsKey(config), siteId, "form.submitted", {
        submissionId,
        formKey,
        fields: stored
      });
    }
  });
  const recipients = notifyRecipients(form.notifyEmails, config.FORM_NOTIFY_EMAIL);
  const region = config.product?.region ?? config.S3_REGION;
  if (config.MAIL_FROM && region && recipients.length > 0) {
    const letter = submissionLetter(form.name, stored);
    await sendEmail({
      region,
      from: mailFrom(config.MAIL_FROM, await brandNow()),
      to: recipients,
      subject: letter.subject,
      text: letter.text
    }).catch(logMailFailure);
  }
  return new Response(null, { status: 204, headers });
}
