// @ts-check
// A site-private plugin. Flagstage loads it from the `plugins` list in
// flagstage.config.json with plain Node, so it takes `z` and `definePlugin` from
// the host instead of importing them. Types come from the published package.

const ID = "scoreboard";

const DIRECTIVE = /<!--#scoreboard event="([a-z0-9-]+)" -->/g;
const MARKUP = /<div\s+class="scoreboard"\s+data-event="([a-z0-9-]+)"\s*>\s*<\/div>/g;

/** @param {string} value */
function escapeHtml(value) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// The browser module runs after the loader has checked consent. `necessary` means
// it always runs, because it only reads public results.
const CLIENT_SOURCE = `export default function (config) {
  document.querySelectorAll(".scoreboard").forEach(async (board) => {
    const rows = board.querySelector(".scoreboard-rows");
    const status = board.querySelector(".scoreboard-status");
    if (!rows || !status) return;
    const url = config.endpoint + encodeURIComponent(board.dataset.event) +
      "?limit=" + encodeURIComponent(board.dataset.limit);
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(String(response.status));
      const body = await response.json();
      rows.replaceChildren(...body.results.map((row) => {
        const item = document.createElement("li");
        item.textContent = row.name + " " + row.score;
        return item;
      }));
      status.remove();
    } catch {
      status.textContent = "Results are not available right now.";
    }
  });
}
`;

/** @type {import("flagstage/plugins").PluginModule} */
export default ({ z, definePlugin }) =>
  definePlugin({
    id: ID,
    label: "Scoreboard",
    description: "Live results from a partner scores API, kept behind a server-side key.",
    version: "1",
    settings: z.object({
      heading: z.string().default("Results").describe("The title above each scoreboard."),
      limit: z.number().int().min(1).max(50).default(10).describe("How many rows to show.")
    }),
    secrets: {
      api_key: {
        description: "The partner scores API key. Stored for this site, never sent to a browser."
      }
    },
    hooks: {
      adminPage: { description: "Show live results on pages that have a scoreboard." },

      // An import or a re-import turns an empty scoreboard element into a directive.
      // `transform` expands the directive at build time.
      discover(page) {
        const claims = [];
        for (const found of matchAll(page.html, MARKUP)) {
          claims.push({
            confidence: 0.9,
            region: found.region,
            label: "scoreboard",
            replacement: `<!--#scoreboard event="${found.match[1]}" -->`,
            evidence: `Scoreboard for ${found.match[1]} on ${page.path}.`
          });
        }
        return claims;
      },

      transform(html, _page, { settings }) {
        return html.replace(
          DIRECTIVE,
          (_whole, event) =>
            `<section class="scoreboard" data-event="${event}" data-limit="${settings.limit}">` +
            `<h2>${escapeHtml(settings.heading)}</h2>` +
            `<ol class="scoreboard-rows"></ol>` +
            `<p class="scoreboard-status">Loading results.</p></section>`
        );
      },

      client({ site }) {
        if (!site.siteId || !site.appOrigin) return [];
        const origin = site.appOrigin.replace(/\/+$/, "");
        return [
          {
            id: "board",
            source: CLIENT_SOURCE,
            consent: "necessary",
            when: "visible",
            selector: ".scoreboard",
            config: { endpoint: `${origin}/p/${encodeURIComponent(site.siteId)}/${ID}/results/` }
          }
        ];
      },

      // Served at {appOrigin}/p/{siteId}/scoreboard/results/{event}. The upstream host
      // is fixed here, and the key is added on the server.
      routes: () => [
        {
          kind: "proxy",
          id: "results",
          path: "results/:event",
          upstream: "https://api.scores.example.com/v1/events/{event}/results",
          query: ["limit"],
          headers: { "x-api-key": { secret: "api_key" } },
          cacheSeconds: 30
        }
      ]
    }
  });

/**
 * @param {string} html
 * @param {RegExp} pattern
 */
function* matchAll(html, pattern) {
  const re = new RegExp(pattern.source, "g");
  for (let match = re.exec(html); match; match = re.exec(html)) {
    yield {
      match,
      region: {
        kind: /** @type {const} */ ("range"),
        start: match.index,
        end: match.index + match[0].length
      }
    };
  }
}
