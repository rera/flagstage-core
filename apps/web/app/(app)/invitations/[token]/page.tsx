import type { Metadata } from "next";

import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@flagstage/auth";
import { loadConfig } from "@flagstage/config";
import { Alert, Button, EmptyState, Field, PageHeader, t, type MessageKey } from "@flagstage/ui";

import { acceptInviteAction, setInvitePasswordAction } from "../../../../src/actions";
import { currentSession } from "../../../../src/auth";
import { database } from "../../../../src/guard";
import { INVITE_NAME_MAX_LENGTH, pendingInvitation, userExistsFor } from "../../../../src/invite";
import { Page } from "../../../../src/page";
import { signInHref } from "../../../../src/return-path";

// The link is a credential, so the browser must not pass it on in a Referer header.
export const metadata: Metadata = { referrer: "no-referrer", robots: { index: false } };

export default async function InvitationPage({
  params,
  searchParams
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { token } = await params;
  const query = await searchParams;
  const session = await currentSession();
  const db = database();
  const invite = await pendingInvitation(db, token);
  if (!invite) {
    return (
      <Page>
        <EmptyState
          title="This invitation is not valid"
          description="It may have expired, already been used, or the link is wrong."
          action={
            <a href="/sites" className="text-sm font-medium text-primary">
              Back to your sites
            </a>
          }
        />
      </Page>
    );
  }
  const setsPassword =
    !session?.user &&
    loadConfig().EMAIL_PASSWORD_ENABLED &&
    !(await userExistsFor(db, invite.email));
  if (setsPassword) {
    const failed = query.error ? t(`invite.${query.error}` as MessageKey) : undefined;
    return (
      <Page>
        <PageHeader
          title={t("invite.passwordTitle")}
          description={t("invite.passwordDescription").replace("{email}", invite.email)}
        />
        <form action={setInvitePasswordAction} className="flex max-w-md flex-col gap-4">
          {failed ? <Alert variant="destructive">{failed}</Alert> : null}
          <input type="hidden" name="token" value={token} />
          <input
            type="text"
            name="username"
            value={invite.email}
            readOnly
            tabIndex={-1}
            className="sr-only"
            autoComplete="username"
            aria-label={t("signIn.email")}
          />
          <Field
            label={t("invite.name")}
            name="name"
            defaultValue={invite.personName ?? ""}
            maxLength={INVITE_NAME_MAX_LENGTH}
            autoComplete="name"
          />
          <Field
            label={t("invite.password")}
            name="password"
            type="password"
            required
            minLength={PASSWORD_MIN_LENGTH}
            maxLength={PASSWORD_MAX_LENGTH}
            autoComplete="new-password"
            hint={t("reset.hint")}
          />
          <Field
            label={t("invite.confirm")}
            name="confirm"
            type="password"
            required
            minLength={PASSWORD_MIN_LENGTH}
            maxLength={PASSWORD_MAX_LENGTH}
            autoComplete="new-password"
          />
          <Button type="submit">{t("invite.passwordSubmit")}</Button>
        </form>
      </Page>
    );
  }
  return (
    <Page>
      <PageHeader title={t("invite.title")} description={t("invite.description")} />
      {session?.user ? (
        <form action={acceptInviteAction}>
          <input type="hidden" name="token" value={token} />
          <Button type="submit">{t("invite.accept")}</Button>
        </form>
      ) : (
        <p>
          <a
            href={signInHref(`/invitations/${token}`)}
            className="text-sm font-medium text-primary"
          >
            {t("invite.signIn")}
          </a>
        </p>
      )}
    </Page>
  );
}
