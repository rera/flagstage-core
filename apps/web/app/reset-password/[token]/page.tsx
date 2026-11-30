import type { Metadata } from "next";

import { peekPasswordResetToken } from "@flagstage/auth";
import { AppBrand, Alert, Button, Card, Field, t, type MessageKey } from "@flagstage/ui";

import { currentBrand } from "../../../src/brand";
import { database } from "../../../src/guard";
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
  const brand = await currentBrand();
  const failed = query.error ? t(`reset.${query.error}` as MessageKey) : undefined;
  return (
    <div
      id="content"
      className="flex min-h-dvh items-center justify-center bg-[#eef0f5] p-4 sm:p-8"
    >
      <Card className="w-full max-w-md p-6 sm:p-8">
        <div className="flex flex-col gap-6">
          <div className="flex flex-col items-center gap-3 text-center">
            <AppBrand
              variant="auth"
              name={brand.name}
              logoSrc={brand.logoUrl}
              mark={brand.mark}
              showName={brand.showName}
            />
            <h1 className="text-2xl font-semibold tracking-tight">
              {found ? t("reset.title") : t("reset.invalidTitle")}
            </h1>
            {found ? (
              <p className="text-sm text-muted-foreground">
                {t("reset.description").replace("{email}", found.email)}
              </p>
            ) : (
              <p className="text-sm text-muted-foreground">{t("reset.invalidBody")}</p>
            )}
          </div>
          {found ? (
            <form action={resetPasswordAction} className="flex flex-col gap-4">
              {failed ? <Alert variant="destructive">{failed}</Alert> : null}
              <input type="hidden" name="token" value={token} />
              <input type="hidden" name="next" value={safeReturnPath(query.next, "")} />
              <input
                type="text"
                name="username"
                value={found.email}
                readOnly
                tabIndex={-1}
                className="sr-only"
                autoComplete="username"
                aria-label={t("profile.username")}
              />
              <Field
                label={t("reset.newPassword")}
                name="password"
                type="password"
                required
                minLength={12}
                maxLength={128}
                autoComplete="new-password"
                hint={t("reset.hint")}
              />
              <Field
                label={t("reset.confirm")}
                name="confirm"
                type="password"
                required
                minLength={12}
                maxLength={128}
                autoComplete="new-password"
              />
              <Button type="submit" size="lg" className="w-full">
                {t("reset.submit")}
              </Button>
            </form>
          ) : (
            <a href="/sign-in" className="text-center text-sm font-medium text-primary">
              {t("reset.backToSignIn")}
            </a>
          )}
        </div>
      </Card>
    </div>
  );
}
