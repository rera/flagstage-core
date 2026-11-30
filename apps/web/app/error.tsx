"use client";

import { Button, EmptyState } from "@flagstage/ui";

import { Page } from "../src/page";

export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  return (
    <Page className="pt-16">
      <EmptyState
        as="h1"
        title="Something went wrong"
        description="The page could not be shown. Try again, and tell an administrator if it keeps happening."
        action={
          <Button type="button" variant="outline" onClick={() => reset()}>
            Try again
          </Button>
        }
      />
    </Page>
  );
}
