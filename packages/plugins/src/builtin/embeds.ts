import { z } from "zod";

import { findAreas } from "../areas";
import { findRanges } from "../discover";
import { escapeHtml, readAttributes } from "../facts";
import { registerPlugin } from "../registry";
import type { Claim, ClientModule } from "../types";

export const EMBEDS_PLUGIN_ID = "embeds";

const PROVIDERS = ["youtube", "vimeo"] as const;
type Provider = (typeof PROVIDERS)[number];

const ID: Record<Provider, RegExp> = {
  youtube: /^[A-Za-z0-9_-]{6,32}$/,
  vimeo: /^\d{3,14}$/
};

const settingsSchema = z.object({
  providers: z
    .array(z.enum(PROVIDERS))
    .default([...PROVIDERS])
    .describe("Which video services this site embeds."),
  privacy: z
    .boolean()
    .default(true)
    .describe("Use YouTube's privacy-enhanced address, youtube-nocookie.com."),
  facade: z
    .boolean()
    .default(true)
    .describe(
      "Show a link until a visitor presses play. Off puts the player on the page as soon as the visitor grants consent."
    ),
  consent: z
    .enum(["functional", "marketing"])
    .default("functional")
    .describe("The consent category a visitor must grant before the play button replaces the link.")
});

type Settings = z.output<typeof settingsSchema>;

function watchUrl(provider: Provider, id: string): string {
  return provider === "youtube"
    ? `https://www.youtube.com/watch?v=${id}`
    : `https://vimeo.com/${id}`;
}

function playerUrl(provider: Provider, id: string, privacy: boolean, autoplay: boolean): string {
  const query = autoplay ? "?autoplay=1" : "";
  if (provider === "youtube") {
    return `https://www.youtube${privacy ? "-nocookie" : ""}.com/embed/${id}${query}`;
  }
  return `https://player.vimeo.com/video/${id}${query}`;
}

const DIRECTIVE = /<!--#embed\s+([^>]*?)-->/g;

export function embedDirective(provider: string, id: string, title: string): string {
  const name = title ? ` title="${escapeHtml(title)}"` : "";
  return `<!--#embed provider="${provider}" id="${id}"${name} -->`;
}

/** Expand one embed directive. A provider the site has not allowed, or a bad id, becomes nothing. */
export function renderEmbed(attrs: string, settings: Settings): string {
  const read = readAttributes(attrs);
  const provider = read.get("provider") as Provider | undefined;
  const id = read.get("id") ?? "";
  if (!provider || !PROVIDERS.includes(provider)) return "";
  if (!ID[provider].test(id)) return "";
  const title = (read.get("title") ?? "").trim();
  const label = title || `${provider === "youtube" ? "YouTube" : "Vimeo"} video`;
  if (!settings.providers.includes(provider)) {
    return `<a class="fs-embed-link" href="${watchUrl(provider, id)}">Watch: ${escapeHtml(label)}</a>`;
  }
  return `<div class="fs-embed" data-provider="${provider}" data-id="${id}" data-title="${escapeHtml(label)}"><a class="fs-embed-link" href="${watchUrl(provider, id)}">Watch: ${escapeHtml(label)}</a></div>`;
}

const PLAY_MODULE = `export default function (config, ctx) {
  var boxes = document.querySelectorAll(".fs-embed[data-provider]");
  Array.prototype.forEach.call(boxes, function (box) {
    if (box.getAttribute("data-ready")) return;
    var template = config.players[box.getAttribute("data-provider")];
    var id = box.getAttribute("data-id");
    if (!template || !id) return;
    box.setAttribute("data-ready", "1");
    var link = box.querySelector("a");
    function showPlayer() {
      if (!ctx.consent.has(config.consent)) return;
      var frame = document.createElement("iframe");
      frame.src = template.replace("{id}", encodeURIComponent(id));
      frame.title = box.getAttribute("data-title") || "Video";
      frame.setAttribute("allow", "autoplay; fullscreen; picture-in-picture");
      frame.setAttribute("allowfullscreen", "");
      frame.className = "fs-embed-frame";
      box.textContent = "";
      box.appendChild(frame);
    }
    if (!config.facade) { showPlayer(); return; }
    var button = document.createElement("button");
    button.type = "button";
    button.className = "fs-embed-play";
    button.textContent = "Play: " + (box.getAttribute("data-title") || "video");
    button.addEventListener("click", showPlayer);
    if (link) {
      link.parentNode.insertBefore(button, link);
      link.hidden = true;
    }
  });
}
`;

const IFRAME = /<iframe\b[^>]*?(?:\/>|>[\s\S]*?<\/iframe\s*>)/gi;

function embeddedVideo(src: string): { provider: Provider; id: string } | null {
  let url: URL;
  try {
    url = new URL(src, "https://flagstage.invalid");
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const youtubeHosts = new Set([
    "youtube.com",
    "www.youtube.com",
    "youtube-nocookie.com",
    "www.youtube-nocookie.com"
  ]);
  if (youtubeHosts.has(host)) {
    const id = /^\/embed\/([A-Za-z0-9_-]{6,32})(?:\/|$)/i.exec(url.pathname)?.[1];
    return id ? { provider: "youtube", id } : null;
  }
  if (host === "player.vimeo.com") {
    const id = /^\/video\/(\d{3,14})(?:\/|$)/i.exec(url.pathname)?.[1];
    return id ? { provider: "vimeo", id } : null;
  }
  return null;
}

type Video = { provider: Provider; id: string; title: string };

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
      const provider = String(record.provider ?? "").toLowerCase() as Provider;
      const id = String(record.id ?? "");
      if (PROVIDERS.includes(provider) && ID[provider].test(id)) {
        found.set(`${provider}:${id}`, {
          provider,
          id,
          title: typeof record.title === "string" ? record.title : ""
        });
      }
    }
    pending.push(...Object.values(value));
  }
  return found.size === 1 ? ([...found.values()][0] ?? null) : null;
}

export const embedsPlugin = registerPlugin({
  id: EMBEDS_PLUGIN_ID,
  label: "Embeds",
  description: "YouTube and Vimeo videos that load when a visitor presses play, after consent.",
  settings: settingsSchema,
  hooks: {
    adminPage: { description: "Choose which video services the site embeds and when they load." },
    transform(html, _page, { settings }) {
      if (!html.includes("<!--#embed")) return html;
      return html.replace(DIRECTIVE, (_whole, attrs: string) =>
        renderEmbed(attrs, settings as Settings)
      );
    },
    client: ({ settings }): ClientModule[] => {
      const value = settings as Settings;
      return [
        {
          id: "play",
          source: PLAY_MODULE,
          consent: value.consent,
          when: "load",
          config: {
            facade: value.facade,
            consent: value.consent,
            players: Object.fromEntries(
              value.providers.map((provider) => [
                provider,
                playerUrl(provider, "{id}", value.privacy, value.facade)
              ])
            )
          }
        }
      ];
    },
    discover(page) {
      const claims = [];
      for (const { region, match } of findRanges(page.html, IFRAME)) {
        const attrs = readAttributes(/^<iframe\b([^>]*)/i.exec(match[0])?.[1] ?? "");
        const src = attrs.get("src") ?? attrs.get("data-src") ?? "";
        const video = embeddedVideo(src);
        if (!video) continue;
        const { provider, id } = video;
        claims.push({
          confidence: 0.9,
          region,
          label: provider,
          replacement: embedDirective(provider, id, attrs.get("title") ?? ""),
          config: { providers: [provider] },
          evidence: `${provider === "youtube" ? "YouTube" : "Vimeo"} video ${id} on ${page.path}.`
        });
      }
      const implicit = [];
      for (const area of findAreas(page.html, ["video"])) {
        const provider = String(area.config.provider ?? "").toLowerCase() as Provider;
        const id = String(area.config.id ?? "");
        if (!PROVIDERS.includes(provider) || !ID[provider].test(id)) {
          if (Object.keys(area.config).length === 0) implicit.push(area);
          continue;
        }
        claims.push({
          confidence: 0.9,
          region: area.region,
          label: provider,
          replacement: embedDirective(provider, id, String(area.config.title ?? "")),
          config: { providers: [provider] },
          evidence: `${provider === "youtube" ? "YouTube" : "Vimeo"} video ${id} on ${page.path}.`
        });
      }
      const video = implicit.length === 1 ? structuredVideo(page.source?.data) : null;
      const area = implicit[0];
      if (video && area) {
        claims.push({
          confidence: 0.9,
          region: area.region,
          label: video.provider,
          replacement: embedDirective(video.provider, video.id, video.title),
          config: { providers: [video.provider] },
          evidence: `${video.provider === "youtube" ? "YouTube" : "Vimeo"} video ${video.id} on ${page.path}.`
        });
      }
      return claims;
    },
    importHints(claims: Claim[]) {
      const found = new Set<Provider>();
      for (const claim of claims) {
        for (const provider of (claim.config?.providers as Provider[] | undefined) ?? [])
          found.add(provider);
      }
      return {
        enabled: true,
        settings: { providers: PROVIDERS.filter((provider) => found.has(provider)) }
      };
    },
    skills: () => [
      {
        slug: "embeds",
        name: "Embeds",
        description: "How videos are embedded on this site.",
        body: [
          "# Embeds",
          "",
          'To add a video, write `<!--#embed provider="youtube" id="VIDEO_ID" title="What it shows" -->` where it should appear. Vimeo is `provider="vimeo"` with the numeric id.',
          "- Do not paste an iframe. The build turns the line into a link that becomes a player after the visitor presses play.",
          "- Which services are allowed is a setting of the Embeds plugin."
        ].join("\n")
      }
    ]
  }
});
