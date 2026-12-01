import { expect, type Locator } from "./test";

/**
 * When React hydrates a textarea whose server text is not empty, such as
 * Production hosts with `www.example.com`, it sets the value back to that
 * text. Anything typed before then is lost and the old value is saved, and the
 * page's load event does not wait for hydration. React hydrates a form's
 * fields before the button that follows them, so once the button carries
 * React's props, every field above it is safe to fill.
 */
export async function formHydrated(lastControl: Locator) {
  await expect
    .poll(() =>
      lastControl.evaluate((node) =>
        Object.keys(node).some((key) => key.startsWith("__reactProps$"))
      )
    )
    .toBe(true);
}
