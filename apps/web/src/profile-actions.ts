"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";

import { brandedEmailHtml, createLogger, loadConfig, mailFrom } from "@flagstage/config";
import {
  AVATAR_MAX_BYTES,
  changePassword,
  createPasswordResetToken,
  removeAvatar,
  resetPasswordWithToken,
  setAvatar,
  updateProfileNames
} from "@flagstage/auth";
import { logMailFailure, sendEmail } from "@flagstage/forms";
import { createBlobStore } from "@flagstage/storage";

import { currentSession } from "./auth";
import { brandNow } from "./brand";
import { database, requirePrincipal } from "./guard";
import { safeReturnPath } from "./return-path";

function withNext(path: string, next: string) {
  if (!next) return path;
  return `${path}${path.includes("?") ? "&" : "?"}next=${encodeURIComponent(next)}`;
}

async function sendResetLink(email: string, next = "") {
  const made = await createPasswordResetToken(database(), { email });
  if (!made) return;
  const config = loadConfig();
  const link = withNext(`${config.APP_URL}/reset-password/${made.token}`, next);
  const region = config.product?.region ?? config.S3_REGION;
  if (!config.MAIL_FROM || !region) {
    if (config.NODE_ENV !== "production") {
      createLogger(config, "web").info({ email: made.email, link }, "password reset link");
    }
    return;
  }
  const brand = await brandNow();
  const text = `Open this link to choose a new ${brand.name} password. It works once and expires in one hour.\n\n${link}\n\nIf you did not ask for this, you can ignore this email.`;
  await sendEmail({
    region,
    from: mailFrom(config.MAIL_FROM, brand),
    to: [made.email],
    subject: `Reset your ${brand.name} password`,
    text,
    html: brandedEmailHtml({ brand, origin: config.APP_URL, text })
  }).catch(logMailFailure);
}

/**
 * The answer never depends on whether the address belongs to anyone, and the
 * work runs after the response so the time taken does not either.
 */
export async function requestPasswordReset(formData: FormData) {
  const email = String(formData.get("email") ?? "")
    .trim()
    .toLowerCase();
  const next = safeReturnPath(formData.get("next"), "");
  if (email) after(() => sendResetLink(email, next));
  redirect(withNext("/sign-in?reset=sent", next));
}

export async function resetPasswordAction(formData: FormData) {
  const token = String(formData.get("token") ?? "");
  const password = String(formData.get("password") ?? "");
  const next = safeReturnPath(formData.get("next"), "");
  const back = withNext(`/reset-password/${encodeURIComponent(token)}`, next);
  const failed = (code: string) =>
    withNext(`/reset-password/${encodeURIComponent(token)}?error=${code}`, next);
  if (password !== String(formData.get("confirm") ?? "")) redirect(failed("mismatch"));
  const result = await resetPasswordWithToken(database(), { token, password });
  if (result === "invalid") redirect(back);
  if (result !== "ok") redirect(failed(result));
  redirect(withNext("/sign-in?reset=done", next));
}

export async function sendMyResetLink() {
  const principal = await requirePrincipal();
  after(() => sendResetLink(principal.email));
  redirect("/profile?saved=link");
}

export async function saveProfile(formData: FormData) {
  const principal = await requirePrincipal();
  const result = await updateProfileNames(database(), principal.id, {
    firstName: String(formData.get("firstName") ?? ""),
    lastName: String(formData.get("lastName") ?? "")
  });
  if (result === "ok") revalidatePath("/", "layout");
  redirect(result === "ok" ? "/profile?saved=name" : `/profile?error=${result}`);
}

export async function changeMyPassword(formData: FormData) {
  const principal = await requirePrincipal();
  const session = await currentSession();
  const next = String(formData.get("newPassword") ?? "");
  if (next !== String(formData.get("confirm") ?? "")) redirect("/profile?error=mismatch");
  const result = await changePassword(database(), {
    userId: principal.id,
    current: String(formData.get("currentPassword") ?? ""),
    next,
    keepSessionId: session?.session.id
  });
  redirect(result === "ok" ? "/profile?saved=password" : `/profile?error=${result}`);
}

export async function uploadAvatar(formData: FormData) {
  const principal = await requirePrincipal();
  const file = formData.get("avatar");
  if (!(file instanceof File) || file.size === 0) redirect("/profile?error=empty");
  if (file.size > AVATAR_MAX_BYTES) redirect("/profile?error=too-large");
  const result = await setAvatar(database(), createBlobStore(loadConfig()), {
    userId: principal.id,
    bytes: new Uint8Array(await file.arrayBuffer())
  });
  if (result === "ok") revalidatePath("/", "layout");
  redirect(result === "ok" ? "/profile?saved=avatar" : `/profile?error=${result}`);
}

export async function removeMyAvatar() {
  const principal = await requirePrincipal();
  await removeAvatar(database(), createBlobStore(loadConfig()), principal.id);
  revalidatePath("/", "layout");
  redirect("/profile?saved=avatar-removed");
}
