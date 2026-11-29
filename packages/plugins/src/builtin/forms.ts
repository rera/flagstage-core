import { z } from "zod";

import { findAreas } from "../areas";
import { findRanges } from "../discover";
import { registerPlugin } from "../registry";
import type { DiscoverClaim } from "../types";

export const FORMS_PLUGIN_ID = "forms";

const ENDPOINT = /\/f\/[0-9a-f-]{8,}\/([A-Za-z0-9._~-]+)/;

/**
 * Lead forms: the `/f/{siteId}/{formKey}` endpoint, the submissions list, and
 * per-form notification emails. The submissions and notification emails are
 * rows in the app database, so they stay on their own admin pages. The plugin
 * records, in the site's plugin config, that the site has forms.
 *
 * Forms is the pattern for forms connectors: a connector registers its own
 * plugin, discovers the markup it handles, and adds its own admin tab.
 */
export const formsPlugin = registerPlugin({
  id: FORMS_PLUGIN_ID,
  label: "Forms",
  description: "Submissions from forms on this site.",
  settings: z.object({}),
  defaultEnabled: true,
  hooks: {
    adminPage: {
      description: "Submissions from forms on this site.",
      tabs: [
        { id: "submissions", label: "Submissions", view: "forms-submissions" },
        { id: "settings", label: "Settings", view: "forms-settings" }
      ],
      read: "form.read",
      manage: "form.manage"
    },
    discover(page) {
      const endpoint: DiscoverClaim[] = [];
      for (const { match } of findRanges(page.html, /<form\b[^>]*>/gi)) {
        const key = ENDPOINT.exec(match[0])?.[1];
        if (!key) continue;
        endpoint.push({
          confidence: 0.95,
          region: null,
          label: "form",
          config: {},
          evidence: `A form on ${page.path} posts to the site form endpoint as "${key}".`
        });
      }
      const claims = endpoint.slice(0, 1);
      for (const area of findAreas(page.html, ["form"])) {
        claims.push({
          confidence: 0.6,
          region: area.region,
          label: "form-area",
          config: {},
          evidence: `A form the importer left in ${page.path} (${area.id}).`
        });
      }
      return claims.length > 0 ? claims : null;
    },
    importHints() {
      return { enabled: true, settings: {} };
    },
    skills() {
      return [
        {
          slug: "forms",
          name: "Forms",
          description: "How forms work on this site.",
          body: [
            "# Forms",
            "",
            "- A form posts to the app's `/f/{siteId}/{formKey}` endpoint and includes an empty honeypot field named `website`.",
            "- Submissions appear under Plugins, Forms. Notification emails are set per form there.",
            "- Do not point a form at another service unless the site owner asks."
          ].join("\n")
        }
      ];
    }
  }
});
