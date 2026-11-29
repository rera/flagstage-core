import { describe, expect, it } from "vitest";

import type { Entry } from "./types";
import { groupHarness } from "./fixtures";
import { textOf } from "./fixtures/harness";

/**
 * Sections with no sampled page to copy: the importer's own markup. These run with
 * `templateSamples: 0`, so every page type has a plain template and every section is generic.
 */
async function plain(change?: (entries: Map<string, Entry>) => void) {
  const harness = groupHarness();
  if (change) change(harness.mock.entries);
  const result = await harness.run({ templateSamples: 0 });
  return { harness, result };
}

describe("generic sections", () => {
  it("renders links, FAQ items, tabs, and cards from their fields", async () => {
    const { result } = await plain();
    const html = textOf(result, "sections/partners-overview/index.html");
    expect(html).toContain(
      '<nav class="cf-links" aria-label="In this section"><ul><li><a href="/sections/partners-overview">Overview</a></li>'
    );
    expect(html).toContain('<nav class="cf-links" aria-label="Quick links">');
    expect(html.match(/<details><summary>/g)).toHaveLength(3);
    expect(html).toContain("<summary>Is there a fee?</summary><p>Fees depend on the program.</p>");
    expect(html).toContain('<section class="cf-tabs"><h2>Resources</h2>');
    expect(html).toMatch(/<a href="#tab-tabs2-1">Acme Mentor<\/a>/);
    expect(html).toMatch(/<section id="tab-tabs2-2" class="cf-tab-panel">/);
    expect(html).toContain('<section class="cf-cards"><h2>Programs</h2><div class="cf-card-grid">');
  });

  it("renders a timeline", async () => {
    const { result } = await plain();
    const html = textOf(result, "long/venture-fund/index.html");
    expect(html).toContain('<section class="cf-timeline"><h2>How the fund works</h2><ol>');
    expect(html).toContain(
      '<strong class="cf-when">2025</strong> <span class="cf-step">First investments</span>'
    );
  });

  it("writes a form that posts to the site and records it for the Forms plugin", async () => {
    const { result } = await plain();
    const html = textOf(result, "long/venture-fund/index.html");
    expect(html).toContain(
      '<form method="post" action="https://app.test/f/5b6c7d8e-1234-4abc-9def-0123456789ab/entry-leadForm1" class="cf-form" data-flagstage-form="entry-leadForm1">'
    );
    expect(html).toContain('<label>Your name <input type="text" name="name" required></label>');
    expect(html).toContain('<label>Email <input type="email" name="email" required></label>');
    expect(html).toContain('<label>How can we help? <textarea name="message"></textarea></label>');
    expect(html).toContain('<button type="submit">Send message</button>');
    expect(result.forms).toEqual([
      { formKey: "entry-leadForm1", name: "Talk to us", page: "/long/venture-fund" }
    ]);
  });

  it("does not let a field name a form field after the honeypot, or take a bad input type", async () => {
    const { result } = await plain((entries) => {
      const form = entries.get("leadForm1");
      if (!form) throw new Error("fixture");
      form.fields.fields = {
        "en-US": [
          { name: "website", label: "Your site", type: "text" },
          { name: "a b<c", label: "Odd", type: "javascript" }
        ]
      };
    });
    const html = textOf(result, "long/venture-fund/index.html");
    expect(html.match(/name="website"/g)).toHaveLength(1);
    expect(html).toContain('name="a_b_c"');
    expect(html).toContain('<input type="text" name="a_b_c">');
  });

  it("only links to safe addresses", async () => {
    const { result } = await plain((entries) => {
      const quick = entries.get("quick2");
      if (!quick) throw new Error("fixture");
      quick.fields.links = {
        "en-US": [
          { label: "Bad", href: "javascript:alert(1)" },
          { label: "Good", href: "https://example.org/ok" }
        ]
      };
    });
    const html = textOf(result, "sections/partners-overview/index.html");
    expect(html).toContain('<a href="#">Bad</a>');
    expect(html).toContain('<a href="https://example.org/ok">Good</a>');
    expect(html).not.toContain("javascript:");
  });

  it("leaves a request for a list of entries to a plugin, as a listing area", async () => {
    const { result } = await plain();
    const home = textOf(result, "index.html");
    expect(home).toContain('data-flagstage-kind="listing"');
    expect(home).toContain("<h2>Latest news</h2>");
    const areas = JSON.parse(textOf(result, ".flagstage/contentful/areas.json")).areas as Array<{
      id: string;
      kind: string;
      config: Record<string, unknown>;
    }>;
    expect(areas.find((area) => area.id === "listing:collection1")).toMatchObject({
      kind: "listing",
      config: { collection: "article", limit: 6 }
    });
  });

  it("shows a strip of stories as a grid of links", async () => {
    const { result } = await plain();
    const home = textOf(result, "index.html");
    expect(home).toContain(
      '<section class="cf-cards"><h2>Top stories</h2><div class="cf-card-grid">'
    );
    expect(home).toContain(
      '<article class="cf-link-card"><a href="/articles/the-seed-starting-routine">'
    );
  });
});
