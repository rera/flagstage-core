import { EmptyState, buttonVariants } from "@flagstage/ui";

import { Page } from "../src/page";

export default function NotFound() {
  return (
    <Page className="pt-16">
      <EmptyState
        title="This page is not available"
        description="The address does not lead anywhere on this site."
        action={
          <a href="/" className={buttonVariants({ variant: "outline" })}>
            Go to the start page
          </a>
        }
      />
    </Page>
  );
}
