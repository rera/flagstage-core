"use client";

import { useRef } from "react";

import { Button, Label, fieldClass, t } from "@flagstage/ui";

import { uploadAvatar } from "./profile-actions";

/** Catches a file the server would refuse before it is sent, so the person sees why. */
export function AvatarUpload({ maxBytes }: { maxBytes: number }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <form action={uploadAvatar} className="space-y-2">
      <Label htmlFor="avatar">{t("profile.avatarFile")}</Label>
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={input}
          id="avatar"
          name="avatar"
          type="file"
          required
          accept="image/png,image/jpeg,image/gif,image/webp"
          className={`${fieldClass} max-w-xs py-1`}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.setCustomValidity(
              file && file.size > maxBytes ? t("profile.error.too-large") : ""
            );
            event.currentTarget.reportValidity();
          }}
        />
        <Button type="submit" variant="outline">
          {t("profile.avatarUpload")}
        </Button>
      </div>
    </form>
  );
}
