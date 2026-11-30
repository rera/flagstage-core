import { Button, t } from "@flagstage/ui";

import { retryPublishAction } from "./actions";

export function RetryPublishForm({ siteId, next }: { siteId: string; next?: string }) {
  return (
    <form action={retryPublishAction} className="mt-3">
      <input type="hidden" name="siteId" value={siteId} />
      {next ? <input type="hidden" name="next" value={next} /> : null}
      <Button type="submit" variant="outline" size="sm">
        {t("publish.retry")}
      </Button>
    </form>
  );
}
