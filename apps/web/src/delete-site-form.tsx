"use client";

import { useState } from "react";

import { Button, fieldClass } from "@flagstage/ui";

import { deleteSiteAction } from "./actions";

export function DeleteSiteForm({ siteId, siteName }: { siteId: string; siteName: string }) {
  const [typed, setTyped] = useState("");
  return (
    <form action={deleteSiteAction} className="max-w-md space-y-3">
      <input type="hidden" name="siteId" value={siteId} />
      <label className="block space-y-2 text-sm font-medium">
        Type <span className="font-semibold">{siteName}</span> to confirm
        <input
          name="confirmName"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          autoComplete="off"
          className={fieldClass}
        />
      </label>
      <Button type="submit" variant="destructive" disabled={typed.trim() !== siteName}>
        Delete site
      </Button>
    </form>
  );
}
