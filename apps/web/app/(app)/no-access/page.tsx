import { EmptyState, PageHeader, t } from "@flagstage/ui";

import { requireSession } from "../../../src/guard";
import { Page } from "../../../src/page";

export default async function NoAccessPage() {
  await requireSession();
  return (
    <Page>
      <PageHeader title={t("noAccess.title")} />
      <EmptyState title={t("noAccess.title")} description={t("noAccess.body")} />
    </Page>
  );
}
