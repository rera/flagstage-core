import { z } from "zod";

import { registerPlugin } from "../registry";

export const WEBHOOKS_PLUGIN_ID = "webhooks";
export const webhookEvents = [{ id: "form.submitted", label: "Form submitted" }] as const;

// Destinations and their keys stay out of the site's published files.
export const webhooksPlugin = registerPlugin({
  id: WEBHOOKS_PLUGIN_ID,
  label: "Webhooks",
  description: "Send selected site events to one or more endpoints.",
  settings: z.object({}),
  hooks: { adminPage: { read: "form.read", manage: "form.manage" } }
});
