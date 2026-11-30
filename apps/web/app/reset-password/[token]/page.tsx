import type { Metadata } from "next";

import { peekPasswordResetToken } from "@flagstage/auth";
import { Alert, t, type MessageKey } from "@flagstage/ui";

import { AuthCard } from "../../../src/auth-card";
import { database } from "../../../src/guard";
import { PasswordFields } from "../../../src/password-fields";
import { resetPasswordAction } from "../../../src/profile-actions";
import { safeReturnPath } from "../../../src/return-path";

// The link is a credential, so the browser must not pass it on in a Referer header.
export const metadata: Metadata = { referrer: "no-referrer", robots: { index: false } };

export default async function ResetPasswordPage({
  params,
  searchParams
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ error?: string; next?: string }>;
}) {
  const { token } = await params;
  const query = await searchParams;
  const found = await peekPasswordResetToken(database(), { token });
  const failed = query.error ? t(`reset.${query.error}` as MessageKey) : undefined;
  return (
    <AuthCard
      title={found ? t("reset.title") : t("reset.invalidTitle")}
      description={found ? t("reset.description") : t("reset.invalidBody")}
    >
      {found ? (
        <form action={resetPasswordAction} className="flex flex-col gap-4">
          {failed ? <Alert variant="destructive">{failed}</Alert> : null}
          <input type="hidden" name="token" value={token} />
          <input type="hidden" name="next" value={safeReturnPath(query.next, "")} />
          <PasswordFields
            email={found.email}
            name={found.name}
            passwordLabel={t("reset.newPassword")}
            confirmLabel={t("reset.confirm")}
            submitLabel={t("reset.submit")}
          />
        </form>
      ) : (
        <a href="/sign-in" className="text-center text-sm font-medium text-primary">
          {t("reset.backToSignIn")}
        </a>
      )}
    </AuthCard>
  );
}
