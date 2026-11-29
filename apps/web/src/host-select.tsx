"use client";

import { Button } from "@flagstage/ui";

/** Picks the hostname the routes are shown on. Choosing one reloads the page with it. */
export function HostSelect({ hosts, value }: { hosts: string[]; value: string }) {
  return (
    <form method="get" className="flex flex-wrap items-center gap-2 text-sm">
      <input type="hidden" name="tab" value="routing" />
      <label htmlFor="route-host" className="font-medium">
        Hostname
      </label>
      <select
        id="route-host"
        name="host"
        defaultValue={value}
        onChange={(event) => event.currentTarget.form?.requestSubmit()}
        className="h-9 min-w-0 rounded-md border border-input bg-transparent px-3 text-sm"
      >
        {hosts.map((host) => (
          <option key={host} value={host}>
            {host}
          </option>
        ))}
      </select>
      <noscript>
        <Button type="submit" variant="outline" size="sm">
          Show
        </Button>
      </noscript>
    </form>
  );
}
