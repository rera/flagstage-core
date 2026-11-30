import { expect, test, type Page } from "@playwright/test";

const password = "e2e-password-e2e-password";

async function signIn(page: Page, email: string) {
  await page.goto("/sign-in");
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Sign in" }) });
  await form.getByLabel("Email").fill(email);
  await form.getByLabel("Password").fill(password);
  await form.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/sign-in/);
}

function sourceField(page: Page) {
  return page.locator('textarea[name="body"]');
}

async function save(page: Page) {
  await Promise.all([
    page.waitForEvent("framenavigated"),
    page.getByRole("button", { name: "Save" }).click()
  ]);
}

/** The document editor copies the fields into the hidden textarea once it hydrates. */
async function editorReady(page: Page) {
  await page.waitForFunction(() => {
    const input = document.getElementById("skill-description");
    const area = document.querySelector("textarea[name=body]");
    if (!(input instanceof HTMLInputElement) || !(area instanceof HTMLTextAreaElement))
      return false;
    const previous = input.value;
    const probe = `${previous}\u200b`;
    input.value = probe;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const ready = area.value.includes("\u200b");
    input.value = previous;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return ready;
  });
}

test("editing a site skill saves the description and leaves the rest of the file", async ({
  page
}, testInfo) => {
  await signIn(page, "jordan.lee@example.com");
  await expect(page).toHaveURL(/\/a\/acme-events\/sites\/([^/]+)/);
  const siteId = page.url().match(/\/sites\/([^/?]+)/)?.[1] ?? "";
  const mobile = testInfo.project.name === "mobile";
  const slug = mobile ? "page-structure" : "sponsor-lines";
  const title = mobile ? "Page structure" : "Sponsor lines";
  const kept = mobile
    ? "Do not add a page that is not listed here."
    : "Do not drop a sponsor from the footer.";
  const skill = `/a/acme-events/sites/${siteId}/skills/${slug}`;

  await page.goto(skill);
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(page.getByText("The agent follows this skill on Acme Open.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Cancel" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "History" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveCount(0);
  const paragraphs = page.getByRole("textbox", { name: "Paragraph" });
  await expect(paragraphs.filter({ hasText: kept })).toHaveText(kept);

  const before = await sourceField(page).inputValue();
  expect(before).toContain(`name: ${title}`);
  expect(before).toContain(kept);
  await save(page);
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  expect(await sourceField(page).inputValue()).toBe(before);

  await editorReady(page);
  const description = `Kept with this skill (${testInfo.project.name}).`;
  const lead = `The first note for ${testInfo.project.name}.`;
  await page.getByLabel("Description").fill(description);
  await paragraphs.first().fill(lead);
  await save(page);
  await expect(page.getByText(/Jordan Lee · Saved/).first()).toBeVisible();
  await expect(page.getByLabel("Description")).toHaveValue(description);
  await expect(paragraphs.first()).toHaveText(lead);
  await expect(paragraphs.filter({ hasText: kept })).toHaveText(kept);
  const saved = await sourceField(page).inputValue();
  expect(saved).toContain(`name: ${title}`);
  expect(saved).toContain(`description: "${description}"`);
  expect(saved).toContain(kept);
});

test("editing an account skill saves the description and the document", async ({
  page
}, testInfo) => {
  await signIn(page, "alex.morgan@example.com");
  const mobile = testInfo.project.name === "mobile";
  const slug = mobile ? "naming-rules" : "legal-lines";
  const title = mobile ? "Naming rules" : "Legal lines";
  const kept = mobile
    ? "Do not shorten Acme Open to Open in a headline."
    : "The ticket line stays under the event dates. Do not shorten it.";
  await page.goto(`/a/acme-events/skills/${slug}`);
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(
    page.getByText("The agent follows this skill on every site in this account.")
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Cancel" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "History" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveCount(0);
  const paragraphs = page.getByRole("textbox", { name: "Paragraph" });
  await expect(paragraphs.filter({ hasText: kept })).toHaveText(kept);

  const before = await sourceField(page).inputValue();
  expect(before).toContain(`name: ${title}`);
  expect(before).toContain(kept);
  await save(page);
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  expect(await sourceField(page).inputValue()).toBe(before);

  await editorReady(page);
  const description = `Required lines the agent must keep (${testInfo.project.name}).`;
  const lead = `Keep the footer legal line on every published page (${testInfo.project.name}).`;
  await page.getByLabel("Description").fill(description);
  await paragraphs.first().fill(lead);
  await save(page);
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(page.getByLabel("Description")).toHaveValue(description);
  await expect(paragraphs.first()).toHaveText(lead);
  await expect(paragraphs.filter({ hasText: kept })).toHaveText(kept);
  const saved = await sourceField(page).inputValue();
  expect(saved).toContain(`name: ${title}`);
  expect(saved).toContain(`description: "${description}"`);
  expect(saved).toContain(kept);
});

test("an account admin creates an account skill and deletes it, and a member cannot", async ({
  page
}, testInfo) => {
  const title = `Press quotes ${testInfo.project.name} ${testInfo.retry}`;
  const slug = `press-quotes-${testInfo.project.name}-${testInfo.retry}`;
  await signIn(page, "alex.morgan@example.com");

  await page.goto("/a/acme-events/skills");
  await page.getByRole("link", { name: "New skill" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill(title);
  await dialog.getByLabel("Description").fill("Quotes the agent may use on press pages.");
  await dialog.getByRole("button", { name: "Create skill" }).click();

  await expect(page).toHaveURL(new RegExp(`/a/acme-events/skills/${slug}$`));
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(page.getByText(/Alex Morgan · Created/)).toBeVisible();

  await page.getByRole("link", { name: "Skills", exact: true }).first().click();
  await expect(page.getByRole("link", { name: new RegExp(title) })).toBeVisible();
  await page.getByRole("link", { name: new RegExp(title) }).click();
  await page.getByRole("link", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete skill" }).click();

  await expect(page).toHaveURL(/\/a\/acme-events\/skills$/);
  await expect(page.getByRole("heading", { name: "Skills" })).toBeVisible();
  await expect(page.getByRole("link", { name: new RegExp(title) })).toHaveCount(0);
  await page.goto(`/a/acme-events/skills/${slug}`);
  await expect(page.getByRole("heading", { name: title })).toHaveCount(0);
});

test("an account member sees the skills but has no way to add or delete one", async ({ page }) => {
  await signIn(page, "taylor.kim@example.com");
  await page.goto("/a/acme-events/skills");
  await expect(page.getByRole("heading", { name: "Skills" })).toBeVisible();
  await expect(page.getByText("Brand voice")).toBeVisible();
  await expect(page.getByRole("link", { name: "New skill" })).toHaveCount(0);
  await page.goto("/a/acme-events/skills?dialog=new");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.goto("/a/acme-events/skills/brand-voice?dialog=delete");
  await expect(page.getByRole("link", { name: "Delete" })).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
