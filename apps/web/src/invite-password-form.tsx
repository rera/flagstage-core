"use client";

import { useState } from "react";

import { Input, Label, t } from "@flagstage/ui";

import { setInvitePasswordAction } from "./actions";
import { PasswordFields } from "./password-fields";
import { INVITE_NAME_MAX_LENGTH } from "./invite-limits";

export function InvitePasswordForm({
  token,
  email,
  invitedName
}: {
  token: string;
  email: string;
  invitedName: string;
}) {
  const [name, setName] = useState(invitedName);
  return (
    <form action={setInvitePasswordAction} className="flex flex-col gap-4">
      <input type="hidden" name="token" value={token} />
      <PasswordFields
        email={email}
        name={name.trim() || invitedName || email}
        passwordLabel={t("invite.password")}
        confirmLabel={t("invite.confirm")}
        submitLabel={t("invite.passwordSubmit")}
        afterEmail={
          <div className="space-y-2">
            <Label htmlFor="invite-name">{t("invite.name")}</Label>
            <Input
              id="invite-name"
              name="name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={INVITE_NAME_MAX_LENGTH}
              autoComplete="name"
            />
          </div>
        }
      />
    </form>
  );
}
