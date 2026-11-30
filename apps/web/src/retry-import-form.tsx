import { Button } from "@flagstage/ui";

import { retryImportAction } from "./actions";

export function RetryImportForm({ siteId }: { siteId: string }) {
  return (
    <form action={retryImportAction}>
      <input type="hidden" name="siteId" value={siteId} />
      <Button type="submit" variant="outline" size="sm">
        Retry import
      </Button>
    </form>
  );
}

const REFUSALS: Record<string, string> = {
  live: "An import is already running for this site.",
  credentials:
    "This import needs its access details again. Start a new import from the sites list.",
  start: "The import could not start. Try again in a moment.",
  none: "There is no earlier import to run again.",
  unavailable: "The last import did not fail, so there is nothing to retry."
};

export function retryRefusal(code: string | undefined): string | null {
  return code ? (REFUSALS[code] ?? null) : null;
}
