/**
 * Services Flagstage knows how to embed without discovery: where their pages
 * live, which oEmbed endpoint answers for them, which hosts may serve their
 * player frames, and how to turn a pasted player address back into the page
 * address an author would write. Any other service that publishes an oEmbed
 * link in its pages works through discovery and needs no entry here.
 *
 * Hosts are exact. A subdomain the service did not list is not the service.
 */
export type EmbedProvider = {
  id: string;
  label: string;
  /** Hosts of the service's pages and players, lowercase. */
  hosts: readonly string[];
  /** The oEmbed endpoint. It is asked for JSON with the page address. */
  endpoint: string;
  /** Hosts a player frame from this service may load from. */
  frameHosts: readonly string[];
  /** Query parameter that makes the player start, or null when it cannot be asked to. */
  autoplay: string | null;
  /** The page address for the address of one of the service's players, or null. */
  fromPlayer(src: URL): string | null;
  /** Rewrite a player address to the service's privacy-friendly one. */
  privacy?(src: URL): void;
};

const YOUTUBE_ID = /^[A-Za-z0-9_-]{6,32}$/;
/** Player paths that fit the id pattern but play a playlist or a channel's live stream, not a video. */
const YOUTUBE_NOT_VIDEO = new Set(["videoseries", "live_stream"]);
const VIMEO_ID = /^\d{3,14}$/;

function segment(url: URL, prefix: string, pattern: RegExp): string | null {
  if (!url.pathname.startsWith(prefix)) return null;
  const id = url.pathname.slice(prefix.length).split("/")[0] ?? "";
  return pattern.test(id) ? id : null;
}

const youtube: EmbedProvider = {
  id: "youtube",
  label: "YouTube",
  hosts: [
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtu.be",
    "youtube-nocookie.com",
    "www.youtube-nocookie.com"
  ],
  endpoint: "https://www.youtube.com/oembed",
  frameHosts: [
    "youtube.com",
    "www.youtube.com",
    "youtube-nocookie.com",
    "www.youtube-nocookie.com"
  ],
  autoplay: "autoplay=1",
  fromPlayer(src) {
    if (src.hostname === "youtu.be") return null;
    const id = segment(src, "/embed/", YOUTUBE_ID);
    return id && !YOUTUBE_NOT_VIDEO.has(id) ? `https://www.youtube.com/watch?v=${id}` : null;
  },
  privacy(src) {
    if (src.hostname === "youtube.com" || src.hostname === "www.youtube.com") {
      src.hostname = "www.youtube-nocookie.com";
    }
  }
};

const vimeo: EmbedProvider = {
  id: "vimeo",
  label: "Vimeo",
  hosts: ["vimeo.com", "www.vimeo.com", "player.vimeo.com"],
  endpoint: "https://vimeo.com/api/oembed.json",
  frameHosts: ["player.vimeo.com"],
  autoplay: "autoplay=1",
  fromPlayer(src) {
    if (src.hostname !== "player.vimeo.com") return null;
    const id = segment(src, "/video/", VIMEO_ID);
    if (!id) return null;
    const hash = src.searchParams.get("h") ?? "";
    return /^[0-9a-f]{6,16}$/i.test(hash)
      ? `https://vimeo.com/${id}/${hash}`
      : `https://vimeo.com/${id}`;
  },
  privacy(src) {
    src.searchParams.set("dnt", "1");
  }
};

const spotify: EmbedProvider = {
  id: "spotify",
  label: "Spotify",
  hosts: ["open.spotify.com"],
  endpoint: "https://open.spotify.com/oembed",
  frameHosts: ["open.spotify.com"],
  autoplay: null,
  fromPlayer(src) {
    const match =
      /^\/embed\/(track|album|playlist|episode|show|artist)\/([A-Za-z0-9]{10,32})\/?$/.exec(
        src.pathname
      );
    return match ? `https://open.spotify.com/${match[1]}/${match[2]}` : null;
  }
};

const SOUNDCLOUD_API_PATH = /^\/(?:tracks|playlists)\/\d{1,20}\/?$/;

const soundcloud: EmbedProvider = {
  id: "soundcloud",
  label: "SoundCloud",
  hosts: [
    "soundcloud.com",
    "www.soundcloud.com",
    "m.soundcloud.com",
    "w.soundcloud.com",
    "api.soundcloud.com"
  ],
  endpoint: "https://soundcloud.com/oembed",
  frameHosts: ["w.soundcloud.com"],
  autoplay: "auto_play=true",
  fromPlayer(src) {
    if (src.hostname !== "w.soundcloud.com" || !src.pathname.startsWith("/player")) return null;
    try {
      const target = new URL(src.searchParams.get("url") ?? "");
      if (target.protocol !== "https:") return null;
      if (target.hostname === "api.soundcloud.com") {
        // The share dialog's player names the track or playlist by its API address.
        // A private one carries a `secret_token` the address would lose, so its iframe stays.
        return target.search === "" && SOUNDCLOUD_API_PATH.test(target.pathname)
          ? `https://api.soundcloud.com${target.pathname.replace(/\/$/, "")}`
          : null;
      }
      if (!["soundcloud.com", "www.soundcloud.com"].includes(target.hostname)) return null;
      return target.pathname.length > 1 ? `https://soundcloud.com${target.pathname}` : null;
    } catch {
      return null;
    }
  }
};

const dailymotion: EmbedProvider = {
  id: "dailymotion",
  label: "Dailymotion",
  hosts: ["dailymotion.com", "www.dailymotion.com", "geo.dailymotion.com", "dai.ly"],
  endpoint: "https://www.dailymotion.com/services/oembed",
  frameHosts: ["www.dailymotion.com", "geo.dailymotion.com"],
  autoplay: "autoplay=1",
  fromPlayer(src) {
    let id = "";
    if (src.hostname === "geo.dailymotion.com") id = src.searchParams.get("video") ?? "";
    else if (src.hostname === "www.dailymotion.com" || src.hostname === "dailymotion.com") {
      id = /^\/embed\/video\/([A-Za-z0-9]+)$/.exec(src.pathname)?.[1] ?? "";
    }
    return /^[A-Za-z0-9]{4,16}$/.test(id) ? `https://www.dailymotion.com/video/${id}` : null;
  }
};

const loom: EmbedProvider = {
  id: "loom",
  label: "Loom",
  hosts: ["loom.com", "www.loom.com"],
  endpoint: "https://www.loom.com/v1/oembed",
  frameHosts: ["www.loom.com"],
  autoplay: null,
  fromPlayer(src) {
    if (src.hostname !== "www.loom.com" && src.hostname !== "loom.com") return null;
    const id = segment(src, "/embed/", /^[A-Za-z0-9]{16,48}$/);
    return id ? `https://www.loom.com/share/${id}` : null;
  }
};

export const EMBED_PROVIDERS: readonly EmbedProvider[] = [
  youtube,
  vimeo,
  spotify,
  soundcloud,
  dailymotion,
  loom
];

export function providerById(id: string): EmbedProvider | null {
  return EMBED_PROVIDERS.find((provider) => provider.id === id) ?? null;
}

/** The service whose pages are at this address, or null for one Flagstage has no entry for. */
export function providerForUrl(address: string | URL): EmbedProvider | null {
  let url: URL;
  try {
    url = typeof address === "string" ? new URL(address) : address;
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  return EMBED_PROVIDERS.find((provider) => provider.hosts.includes(url.hostname)) ?? null;
}

/**
 * An address an embed may point at: http or https, with no login in it.
 * Returns the address in its canonical form, or null.
 */
export function canonicalEmbedUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username !== "" || url.password !== "") return null;
  url.hash = "";
  return url.href;
}

/**
 * The page address a known service's player address stands for. A player
 * from a host the service did not list, or in a shape it does not use, is
 * not recognized.
 */
export function embedForPlayer(src: string): { provider: EmbedProvider; url: string } | null {
  let url: URL;
  try {
    url = new URL(src.trim().startsWith("//") ? `https:${src.trim()}` : src.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  for (const provider of EMBED_PROVIDERS) {
    if (!provider.hosts.includes(url.hostname)) continue;
    const page = provider.fromPlayer(url);
    if (page) return { provider, url: page };
  }
  return null;
}

/**
 * Words a service puts in the title of its own player frame. A title made
 * only of these and the service's name says nothing about the media, so it
 * is dropped and the title from oEmbed is used.
 */
const GENERIC_WORDS = new Set([
  "video",
  "audio",
  "music",
  "embed",
  "embedded",
  "media",
  "content",
  "player",
  "iframe",
  "widget"
]);

export function isGenericTitle(title: string, provider: EmbedProvider | null): boolean {
  const lower = title.toLowerCase();
  const label = provider?.label.toLowerCase() ?? "";
  const words = (label ? lower.replace(label, " ") : lower)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  if (words.length === 0) return label !== "" && lower.includes(label);
  return words.every((word) => GENERIC_WORDS.has(word));
}

/**
 * The address a visitor is sent to for an embed's address. A SoundCloud
 * track or playlist known by its API address has no page a visitor can open,
 * so the link goes to the service's player for it.
 */
export function visibleEmbedAddress(url: string): string {
  try {
    if (new URL(url).hostname === "api.soundcloud.com") {
      return `https://w.soundcloud.com/player/?url=${encodeURIComponent(url)}`;
    }
  } catch {
    return url;
  }
  return url;
}

/** The page address for a provider and id as older directives wrote them. */
export function legacyEmbedUrl(provider: string, id: string): string | null {
  if (provider === "youtube")
    return YOUTUBE_ID.test(id) ? `https://www.youtube.com/watch?v=${id}` : null;
  if (provider === "vimeo") return VIMEO_ID.test(id) ? `https://vimeo.com/${id}` : null;
  return null;
}

/** A player address with the service's privacy-friendly host or parameters when `privacy` is on. */
export function playerAddress(providerId: string | null, src: string, privacy: boolean): string {
  const provider = providerId ? providerById(providerId) : null;
  if (!privacy || !provider?.privacy) return src;
  const url = new URL(src);
  provider.privacy(url);
  return url.href;
}
