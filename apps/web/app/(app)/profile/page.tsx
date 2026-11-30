import { eq } from "drizzle-orm";

import { AVATAR_MAX_BYTES, avatarVersion, profileNames } from "@flagstage/auth";
import { user } from "@flagstage/db";
import { Alert, Button, Card, Field, PageHeader, t, type MessageKey } from "@flagstage/ui";

import { Avatar } from "../../../src/avatar";
import { AvatarUpload } from "../../../src/avatar-upload";
import { database, requirePrincipal } from "../../../src/guard";
import { Page } from "../../../src/page";
import {
  changeMyPassword,
  removeMyAvatar,
  saveProfile,
  sendMyResetLink
} from "../../../src/profile-actions";

export default async function ProfilePage({
  searchParams
}: {
  searchParams: Promise<{ saved?: string; error?: string }>;
}) {
  const principal = await requirePrincipal();
  const query = await searchParams;
  const rows = await database().select().from(user).where(eq(user.id, principal.id)).limit(1);
  const person = rows[0];
  if (!person) return null;
  const { firstName, lastName } = profileNames(person);
  const avatarSrc = person.avatarKey
    ? `/profile/avatar?v=${avatarVersion(person.avatarKey)}`
    : null;
  const saved = query.saved ? t(`profile.saved.${query.saved}` as MessageKey) : undefined;
  const failed = query.error ? t(`profile.error.${query.error}` as MessageKey) : undefined;
  return (
    <Page className="max-w-2xl">
      <PageHeader title={t("profile.title")} description={t("profile.description")} />
      {saved ? <Alert>{saved}</Alert> : null}
      {failed ? <Alert variant="destructive">{failed}</Alert> : null}

      <Card className="space-y-4 p-6">
        <h2 className="text-lg font-semibold">{t("profile.avatar")}</h2>
        <div className="flex items-center gap-4">
          <Avatar person={person.name} src={avatarSrc} className="size-16 text-lg" />
          <p className="text-sm text-muted-foreground">{t("profile.avatarHint")}</p>
        </div>
        <AvatarUpload maxBytes={AVATAR_MAX_BYTES} />
        {avatarSrc ? (
          <form action={removeMyAvatar}>
            <Button type="submit" variant="ghost" size="sm">
              {t("profile.avatarRemove")}
            </Button>
          </form>
        ) : null}
      </Card>

      <Card className="p-6">
        <form action={saveProfile} className="space-y-4">
          <h2 className="text-lg font-semibold">{t("profile.name")}</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              label={t("profile.firstName")}
              name="firstName"
              required
              maxLength={80}
              autoComplete="given-name"
              defaultValue={firstName}
            />
            <Field
              label={t("profile.lastName")}
              name="lastName"
              maxLength={80}
              autoComplete="family-name"
              defaultValue={lastName}
            />
          </div>
          <Field
            label={t("profile.email")}
            id="email"
            type="email"
            readOnly
            autoComplete="email"
            defaultValue={person.email}
            hint={t("profile.emailHint")}
          />
          <Button type="submit">{t("profile.save")}</Button>
        </form>
      </Card>

      <Card id="security" className="scroll-mt-6 space-y-4 p-6">
        <form action={changeMyPassword} className="space-y-4">
          <h2 className="text-lg font-semibold">{t("profile.security")}</h2>
          <input
            type="text"
            name="username"
            value={person.email}
            readOnly
            tabIndex={-1}
            className="sr-only"
            autoComplete="username"
            aria-label={t("profile.username")}
          />
          <Field
            label={t("profile.currentPassword")}
            name="currentPassword"
            type="password"
            required
            autoComplete="current-password"
          />
          <Field
            label={t("profile.newPassword")}
            name="newPassword"
            type="password"
            required
            minLength={12}
            maxLength={128}
            autoComplete="new-password"
            hint={t("profile.passwordHint")}
          />
          <Field
            label={t("profile.confirmPassword")}
            name="confirm"
            type="password"
            required
            minLength={12}
            maxLength={128}
            autoComplete="new-password"
          />
          <Button type="submit">{t("profile.changePassword")}</Button>
        </form>
        <form action={sendMyResetLink} className="space-y-2 border-t border-border pt-4">
          <p className="text-sm text-muted-foreground">
            {t("profile.resetLinkHint").replace("{email}", person.email)}
          </p>
          <Button type="submit" variant="outline">
            {t("profile.resetLink")}
          </Button>
        </form>
      </Card>
    </Page>
  );
}
