import { EmptyState, t } from "@flagstage/ui";

import { requireSession } from "../../../src/guard";
import { Page } from "../../../src/page";

export default async function NoAccessPage() {
  await requireSession();
  return (
    <Page>
      <EmptyState as="h1" title={t("noAccess.title")} description={t("noAccess.body")} />
    </Page>
  );
}
