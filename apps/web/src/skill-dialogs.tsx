"use client";

import { useActionState } from "react";

import { Alert, Button, Field } from "@flagstage/ui";

import { CloseButton, DialogFrame } from "./people-dialogs";

type NewSkillState = { error?: string } | null;

export function NewSkillDialog({
  action,
  closeHref,
  accountId
}: {
  action: (previous: NewSkillState, formData: FormData) => Promise<NewSkillState>;
  closeHref: string;
  accountId: string;
}) {
  const [state, formAction, pending] = useActionState(action, null);
  return (
    <DialogFrame>
      <form className="space-y-4" action={formAction}>
        <input type="hidden" name="accountId" value={accountId} />
        <h2
          tabIndex={-1}
          data-initial-focus
          className="text-lg font-semibold tracking-tight outline-none"
        >
          New skill
        </h2>
        <p className="text-sm text-muted-foreground">
          The agent follows this skill on every site in this account. You write it on the next page.
        </p>
        <Field label="Name" name="name" required autoComplete="off" />
        <Field
          label="Description"
          name="description"
          hint="Optional. Shown in the list of skills."
          autoComplete="off"
        />
        {state?.error ? <Alert variant="destructive">{state.error}</Alert> : null}
        <div className="flex justify-end gap-2">
          <CloseButton href={closeHref} />
          <Button type="submit" disabled={pending}>
            Create skill
          </Button>
        </div>
      </form>
    </DialogFrame>
  );
}
