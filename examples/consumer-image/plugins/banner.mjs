// A site-private plugin. Core loads it from the `plugins` list in
// flagstage.config.json and passes `z` and `definePlugin`, so the module needs no
// node_modules in the image.
const DIRECTIVE = /<!--#banner -->/g;

function escapeHtml(value) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export default ({ z, definePlugin }) =>
  definePlugin({
    id: "acme-banner",
    label: "Acme banner",
    description: "Places a banner where a page has the comment <!--#banner -->.",
    version: "1",
    settings: z.object({
      text: z.string().default("Open daily.").describe("What the banner says.")
    }),
    hooks: {
      transform(html, _page, { settings }) {
        return html.replace(
          DIRECTIVE,
          `<aside class="acme-banner">${escapeHtml(settings.text)}</aside>`
        );
      }
    }
  });
