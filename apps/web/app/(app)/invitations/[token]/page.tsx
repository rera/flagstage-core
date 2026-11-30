import type { Metadata } from "next";

import { loadConfig } from "@flagstage/config";
import { Alert, Button, EmptyState, PageHeader, t, type MessageKey } from "@flagstage/ui";

import { acceptInviteAction } from "../../../../src/actions";
import { AuthCard } from "../../../../src/auth-card";
import { currentSession } from "../../../../src/auth";
import { database } from "../../../../src/guard";
import { pendingInvitation, userExistsFor } from "../../../../src/invite";
import { InvitePasswordForm } from "../../../../src/invite-password-form";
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
      <AuthCard
        landmark={false}
        title={t("invite.passwordTitle")}
        description={t("invite.passwordDescription")}
      >
        {failed ? <Alert variant="destructive">{failed}</Alert> : null}
        <InvitePasswordForm
          token={token}
          email={invite.email}
          invitedName={invite.personName ?? ""}
        />
      </AuthCard>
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
