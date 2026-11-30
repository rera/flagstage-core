"use client";

import { useRef } from "react";

import { Button, Field, Label, Textarea, fieldClass } from "@flagstage/ui";
import { utcToLocalInput, zoneTitle } from "@flagstage/publish/when";

import { saveAlertAction } from "./alert-actions";
import { ModalDialog } from "./modal-dialog";

export type AlertFormValues = {
  id: string;
  message: string;
  level: "info" | "warning" | "critical";
  href?: string;
  startsAt?: string;
  endsAt?: string;
};

/** The form behind Add alert, and behind Edit on an alert that has not ended. */
export function AlertPanel({
  siteId,
  accountId,
  timeZone,
  alert
}: {
  siteId: string;
  accountId: string;
  timeZone: string;
  alert?: AlertFormValues;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const editing = Boolean(alert);
  const local = (value?: string) => (value ? utcToLocalInput(new Date(value), timeZone) : "");
  return (
    <>
      <Button
        type="button"
        variant={editing ? "outline" : "default"}
        size={editing ? "sm" : "default"}
        aria-label={editing ? `Edit alert: ${alert?.message}` : undefined}
        onClick={() => dialog.current?.showModal()}
      >
        {editing ? "Edit" : "Add alert"}
      </Button>
      <ModalDialog dialogRef={dialog}>
        <form action={saveAlertAction} className="space-y-4">
          <h2 className="text-lg font-semibold tracking-tight">
            {editing ? "Edit alert" : "Add alert"}
          </h2>
          <input type="hidden" name="siteId" value={siteId} />
          <input type="hidden" name="accountId" value={accountId} />
          {alert ? <input type="hidden" name="alertId" value={alert.id} /> : null}
          <div className="space-y-2">
            <Label htmlFor={`alert-message-${alert?.id ?? "new"}`}>Message</Label>
            <Textarea
              id={`alert-message-${alert?.id ?? "new"}`}
              name="message"
              required
              maxLength={500}
              rows={3}
              defaultValue={alert?.message ?? ""}
              data-initial-focus
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={`alert-level-${alert?.id ?? "new"}`}>Level</Label>
            <select
              id={`alert-level-${alert?.id ?? "new"}`}
              name="level"
              className={fieldClass}
              defaultValue={alert?.level ?? "info"}
            >
              <option value="info">Info</option>
              <option value="warning">Warning</option>
              <option value="critical">Critical</option>
            </select>
          </div>
          <Field
            label="Link (optional)"
            name="href"
            id={`alert-href-${alert?.id ?? "new"}`}
            placeholder="/visit or https://example.com/status"
            defaultValue={alert?.href ?? ""}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="Start"
              name="startsAt"
              id={`alert-start-${alert?.id ?? "new"}`}
              type="datetime-local"
              defaultValue={local(alert?.startsAt)}
              hint="Leave empty to show it now."
            />
            <Field
              label="End"
              name="endsAt"
              id={`alert-end-${alert?.id ?? "new"}`}
              type="datetime-local"
              defaultValue={local(alert?.endsAt)}
              hint="Leave empty to show it until you end it."
            />
          </div>
          <p className="text-xs text-muted-foreground">Times use {zoneTitle(timeZone)}.</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => dialog.current?.close()}>
              Cancel
            </Button>
            <Button type="submit">{editing ? "Save alert" : "Add alert"}</Button>
          </div>
        </form>
      </ModalDialog>
    </>
  );
}
