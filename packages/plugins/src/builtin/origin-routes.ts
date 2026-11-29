import { z } from "zod";

import { parseOrigin, validOriginPath } from "../edge";
import { registerPlugin } from "../registry";

export const ORIGIN_ROUTES_PLUGIN_ID = "origin-routes";

const route = z.object({
  path: z
    .string()
    .refine(
      validOriginPath,
      "Use an exact path such as /app, or a prefix such as /app/*, with at least one segment."
    )
    .describe(
      "The paths this route takes: /app for one path, /app/* for everything under it. On AWS it must sit inside one of the stack's origin route paths, or the site keeps serving it."
    ),
  origin: z
    .string()
    .refine(
      (value) => parseOrigin(value) !== null,
      "Use an address such as https://app.example.com, with no path. http works for localhost only."
    )
    .describe("Where the request goes, such as https://app.example.com."),
  enabled: z
    .boolean()
    .default(true)
    .describe("A route that is off stays in the list and sends nothing.")
});

const settingsSchema = z.object({
  routes: z
    .array(route)
    .max(16)
    .default([])
    .describe(
      "Paths that stay on an existing app. A route wins over a Flagstage page at the same path. The first route that matches a request is used."
    )
});

type Settings = z.output<typeof settingsSchema>;

export const originRoutesPlugin = registerPlugin({
  id: ORIGIN_ROUTES_PLUGIN_ID,
  label: "Origin routes",
  description:
    "Keep selected paths, such as /app/*, on an existing app origin while Flagstage serves the rest of the host. Set up under Domains, in Routing.",
  settings: settingsSchema,
  hooks: {
    adminPage: {
      description:
        "Send some paths of this site's host to an app you already run. Flagstage passes the request through and returns the app's response as it is."
    },
    edge: ({ settings }) =>
      (settings as Settings).routes.flatMap((entry) => {
        const origin = entry.enabled ? parseOrigin(entry.origin) : null;
        return origin ? [{ kind: "origin" as const, path: entry.path, origin: origin.origin }] : [];
      })
  }
});
