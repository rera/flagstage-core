// A site-private plugin as a consuming site repo would ship it. It takes z and
// definePlugin from the host, so it needs no import from core.
export default ({ z, definePlugin }) =>
  definePlugin({
    id: "example-connector",
    label: "Example connector",
    description: "A partner connector with settings, a server-side key, and a proxy route.",
    settings: z.object({
      appId: z.string().default("").describe("The partner application id."),
      indexName: z.string().default("stories"),
      resultsPerPage: z.number().int().min(1).max(100).default(12),
      layout: z.enum(["list", "grid"]).default("list"),
      showImages: z.boolean().default(true),
      allowedHosts: z.array(z.string()).default([]).describe("One host per line.")
    }),
    secrets: {
      admin_key: {
        description: "Server-side admin key for the partner API. Never sent to a browser."
      }
    },
    hooks: {
      adminPage: { description: "Connect this site to the partner service." },
      routes: () => [
        {
          kind: "proxy",
          id: "scores",
          path: "scores/:event",
          upstream: "http://127.0.0.1:3999/api/scores/{event}",
          headers: { Origin: "https://www.example.com", "x-api-key": { secret: "admin_key" } },
          cacheSeconds: 60
        }
      ]
    }
  });
