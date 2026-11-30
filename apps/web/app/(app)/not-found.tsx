import { EmptyState, buttonVariants } from "@flagstage/ui";

import { Page } from "../../src/page";

export default function NotFound() {
  return (
    <Page>
      <EmptyState
        as="h1"
        title="This page is not available"
        description="The account or site is not one you can open."
        action={
          <a href="/" className={buttonVariants({ variant: "outline" })}>
            Go to your sites
          </a>
        }
      />
    </Page>
  );
}
