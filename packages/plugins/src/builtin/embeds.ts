import { findAreas } from "../areas";
import {
  EMBED_DIRECTIVE,
  EMBEDS_PLUGIN_ID,
  canonicalEmbedUrl,
  embedDirective,
  embedSettingsSchema,
  findEmbedIframes,
  legacyEmbedUrl,
  providerAllowed,
  providerForUrl,
  readEmbedDirective,
  renderPending,
  renderPlainLink,
  type EmbedSettings
} from "../embeds";
import { registerPlugin } from "../registry";
import type { Claim, ClientModule } from "../types";

export { EMBEDS_PLUGIN_ID, embedDirective };

/**
 * Expand one embed directive for a build. An address the site did not allow
 * becomes a plain link, and one that is not an address becomes nothing. The
 * rest become a link in a marker that publish resolves through oEmbed.
 */
export function renderEmbed(attrs: string, settings: EmbedSettings): string {
  const request = readEmbedDirective(attrs);
  if (!request) return "";
  const known = providerForUrl(request.url);
  const host = new URL(request.url).hostname;
  if (!providerAllowed(settings, known?.id ?? null, host)) {
    return renderPlainLink(request.url, request.title);
  }
  return renderPending(request.url, request.title);
}

const PLAY_MODULE = `export default function (config, ctx) {
  var boxes = document.querySelectorAll('.fs-embed[data-embed="facade"]');
  Array.prototype.forEach.call(boxes, function (box) {
    if (box.getAttribute("data-ready")) return;
    var src = box.getAttribute("data-src") || "";
    if (src.indexOf("https://") !== 0) return;
    box.setAttribute("data-ready", "1");
    var title = box.getAttribute("data-title") || "Embedded content";
    var link = box.querySelector("a");
    function withAutoplay(address) {
      var param = box.getAttribute("data-autoplay");
      if (!param) return address;
      return address + (address.indexOf("?") === -1 ? "?" : "&") + param;
    }
    function showPlayer(play) {
      if (!ctx.consent.has(config.consent)) return;
      var frame = document.createElement("iframe");
      frame.src = play ? withAutoplay(src) : src;
      frame.title = title;
      frame.setAttribute("allow", "autoplay; fullscreen; picture-in-picture; encrypted-media");
      frame.setAttribute("allowfullscreen", "");
      frame.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
      frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox");
      frame.className = "fs-embed-frame";
      box.textContent = "";
      box.appendChild(frame);
      box.setAttribute("data-embed", "player");
    }
    if (!config.facade) { showPlayer(false); return; }
    var button = document.createElement("button");
    button.type = "button";
    button.className = "fs-embed-play";
    var thumb = link ? link.querySelector("img") : null;
    if (thumb) button.appendChild(thumb);
    var label = document.createElement("span");
    label.className = "fs-embed-play-label";
    label.textContent = "Play: " + title;
    button.appendChild(label);
    button.addEventListener("click", function () { showPlayer(true); });
    if (link) {
      link.parentNode.insertBefore(button, link);
      link.hidden = true;
    }
  });
}
`;

type Video = { url: string; title: string };

function structuredVideo(data: unknown): Video | null {
  const found = new Map<string, Video>();
  const pending: unknown[] = [data];
  const seen = new WeakSet<object>();
  while (pending.length > 0) {
    const value = pending.pop();
    if (!value || typeof value !== "object" || seen.has(value)) continue;
    seen.add(value);
    if (!Array.isArray(value)) {
      const record = value as Record<string, unknown>;
      const url = legacyEmbedUrl(
        String(record.provider ?? "").toLowerCase(),
        String(record.id ?? "")
      );
      if (url) {
        found.set(url, { url, title: typeof record.title === "string" ? record.title : "" });
      }
    }
    pending.push(...Object.values(value));
  }
  return found.size === 1 ? ([...found.values()][0] ?? null) : null;
}

/**
 * The Embeds plugin is the site's switch and settings for core embeds. The
 * oEmbed lookups, the facade markup, and the player rules are core code
 * (`packages/plugins/src/embeds`, and the embed step of publish). This entry
 * turns them on, gives a site the settings, writes the directive's fallback
 * link at build time, and ships the play module.
 */
export const embedsPlugin = registerPlugin({
  id: EMBEDS_PLUGIN_ID,
  label: "Embeds",
  description:
    "Videos, audio, and other media from services that support oEmbed. A thumbnail and play button stand in until a visitor presses play, after consent.",
  settings: embedSettingsSchema,
  hooks: {
    adminPage: {
      description:
        "Choose which services the site embeds, whether players use each service's privacy mode, and when they load."
    },
    transform(html, _page, { settings }) {
      if (!html.includes("<!--#embed")) return html;
      return html.replace(EMBED_DIRECTIVE, (_whole, attrs: string) =>
        renderEmbed(attrs, settings as EmbedSettings)
      );
    },
    client: ({ settings }): ClientModule[] => {
      const value = settings as EmbedSettings;
      return [
        {
          id: "play",
          source: PLAY_MODULE,
          consent: value.consent,
          when: "load",
          config: { facade: value.facade, consent: value.consent }
        }
      ];
    },
    discover(page, ctx) {
      const settings = embedSettingsSchema.safeParse(ctx.existing ?? {});
      const claims = [];
      for (const item of findEmbedIframes(page.html)) {
        if (
          settings.success &&
          !providerAllowed(settings.data, item.provider.id, new URL(item.url).hostname)
        ) {
          continue;
        }
        claims.push({
          confidence: 0.9,
          region: { kind: "range" as const, start: item.start, end: item.end },
          label: item.provider.id,
          replacement: embedDirective(item.url, item.title),
          config: {},
          evidence: `${item.provider.label} embed ${item.url} on ${page.path}.`
        });
      }
      const implicit = [];
      for (const area of findAreas(page.html, ["video"])) {
        const given = typeof area.config.url === "string" ? area.config.url : "";
        const url =
          canonicalEmbedUrl(given) ??
          legacyEmbedUrl(
            String(area.config.provider ?? "").toLowerCase(),
            String(area.config.id ?? "")
          );
        if (!url) {
          if (Object.keys(area.config).length === 0) implicit.push(area);
          continue;
        }
        claims.push({
          confidence: 0.9,
          region: area.region,
          label: providerForUrl(url)?.id ?? "embed",
          replacement: embedDirective(url, String(area.config.title ?? "")),
          config: {},
          evidence: `Embed ${url} on ${page.path}.`
        });
      }
      const video = implicit.length === 1 ? structuredVideo(page.source?.data) : null;
      const area = implicit[0];
      if (video && area) {
        claims.push({
          confidence: 0.9,
          region: area.region,
          label: providerForUrl(video.url)?.id ?? "embed",
          replacement: embedDirective(video.url, video.title),
          config: {},
          evidence: `Embed ${video.url} on ${page.path}.`
        });
      }
      return claims;
    },
    importHints(_claims: Claim[]) {
      return { enabled: true, settings: {} };
    },
    skills: () => [
      {
        slug: "embeds",
        name: "Embeds",
        description: "How videos and other media are embedded on this site.",
        body: [
          "# Embeds",
          "",
          'To add a video, audio clip, or other media, write `<!--#embed url="https://www.youtube.com/watch?v=VIDEO_ID" title="What it shows" -->` where it should appear. Use the address of the media\'s own page. Any service that supports oEmbed works, including YouTube, Vimeo, Spotify, SoundCloud, Dailymotion, and Loom.',
          "- Do not paste an iframe or a service's embed code. Publish looks the address up once, saves a thumbnail in the site, and writes a play button that loads the player only when a visitor presses it.",
          "- If the address cannot be looked up, the page keeps a link card with the title.",
          "- Which services are allowed, privacy mode, and the play button are settings of the Embeds plugin."
        ].join("\n")
      }
    ]
  }
});
