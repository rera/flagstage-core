// @ts-check
// A site-private plugin. Flagstage loads it from the `plugins` list in
// flagstage.config.json with plain Node, so it takes `z` and `definePlugin` from
// the host instead of importing them. Types come from the published package.

const ID = "notice";
const DIRECTIVE = /<!--#notice -->/g;

/** @param {string} value */
function escapeHtml(value) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// `necessary` consent means the module always runs, because it reads nothing
// from the visitor and sends nothing anywhere.
const CLIENT_SOURCE = `export default function (config) {
  document.querySelectorAll(".notice").forEach((notice) => {
    const status = notice.querySelector(".notice-status");
    if (status) status.textContent = config.readyText;
    notice.dataset.ready = "true";
  });
}
`;

/** @type {import("flagstage/plugins").PluginModule} */
export default ({ z, definePlugin }) =>
  definePlugin({
    id: ID,
    label: "Notice",
    description: "A short notice that a page places with one comment.",
    version: "1",
    settings: z.object({
      heading: z.string().default("Notice").describe("The title of the notice."),
      message: z.string().default("Open daily.").describe("What the notice says.")
    }),
    hooks: {
      transform(html, _page, { settings }) {
        return html.replace(
          DIRECTIVE,
          `<aside class="notice" data-notice>` +
            `<h2>${escapeHtml(settings.heading)}</h2>` +
            `<p class="notice-message">${escapeHtml(settings.message)}</p>` +
            `<p class="notice-status">Waiting for the browser module.</p></aside>`
        );
      },

      client({ settings }) {
        return [
          {
            id: "notice",
            source: CLIENT_SOURCE,
            consent: "necessary",
            when: "load",
            config: { readyText: `${settings.heading} is ready.` }
          }
        ];
      }
    }
  });
