import { expect, test as base } from "@playwright/test";

export * from "@playwright/test";

/**
 * `test` with one addition: an uncaught error in any page of the test's browser context fails the
 * test. The dev server's own error overlay is hidden in these runs, so without this a client error
 * would pass unnoticed. Pages in a context a spec creates itself are not covered.
 */
export const test = base.extend({
  context: async ({ context }, use) => {
    const errors: string[] = [];
    context.on("page", (page) => {
      page.on("pageerror", (error) => errors.push(`${page.url()}: ${error.message}`));
    });
    await use(context);
    expect(errors, "uncaught errors in the page").toEqual([]);
  }
});
