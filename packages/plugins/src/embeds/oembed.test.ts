import { describe, expect, it } from "vitest";

import {
  discoverOembedEndpoint,
  discoveredFrameHosts,
  embedFromOembed,
  oembedRequestUrl,
  providerInfo,
  sanitizeFrame
} from "./oembed";
import { providerById, providerForUrl } from "./providers";

type Case = {
  id: string;
  page: string;
  json: Record<string, unknown>;
  src: string;
  ratio?: string;
  height?: number;
};

const frame = (src: string, extra = "") =>
  `<iframe ${extra} src="${src}" frameborder="0" allowfullscreen></iframe>`;

const CASES: Case[] = [
  {
    id: "youtube",
    page: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    json: {
      type: "video",
      version: "1.0",
      title: "Venue tour",
      author_name: "Acme Parks",
      provider_name: "YouTube",
      width: 200,
      height: 113,
      thumbnail_url: "https://i.ytimg.example/vi/dQw4w9WgXcQ/hqdefault.jpg",
      thumbnail_width: 480,
      thumbnail_height: 360,
      html: frame("https://www.youtube.com/embed/dQw4w9WgXcQ?feature=oembed")
    },
    src: "https://www.youtube.com/embed/dQw4w9WgXcQ?feature=oembed",
    ratio: "200/113"
  },
  {
    id: "vimeo",
    page: "https://vimeo.com/123456789",
    json: {
      type: "video",
      title: "Harbor reel",
      provider_name: "Vimeo",
      width: 640,
      height: 360,
      thumbnail_url: "https://i.vimeocdn.example/video/1_640.jpg",
      html: frame("https://player.vimeo.com/video/123456789?h=abcdef1234&app_id=122963")
    },
    src: "https://player.vimeo.com/video/123456789?h=abcdef1234&app_id=122963",
    ratio: "640/360"
  },
  {
    id: "spotify",
    page: "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC",
    json: {
      type: "rich",
      title: "Quiet Trail",
      provider_name: "Spotify",
      width: 456,
      height: 152,
      thumbnail_url: "https://image-cdn.example/cover.jpg",
      html: frame("https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC?utm_source=oembed")
    },
    src: "https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC?utm_source=oembed",
    ratio: "456/152"
  },
  {
    id: "soundcloud",
    page: "https://soundcloud.com/acme-radio/morning-set",
    json: {
      type: "rich",
      title: "Morning set",
      provider_name: "SoundCloud",
      width: "100%",
      height: "400",
      thumbnail_url: "https://i1.sndcdn.example/art.jpg",
      html: frame(
        "https://w.soundcloud.com/player/?visual=true&url=https%3A%2F%2Fapi.soundcloud.com%2Ftracks%2F1234",
        'width="100%" height="400"'
      )
    },
    src: "https://w.soundcloud.com/player/?visual=true&url=https%3A%2F%2Fapi.soundcloud.com%2Ftracks%2F1234",
    height: 400
  },
  {
    id: "dailymotion",
    page: "https://www.dailymotion.com/video/x8abc12",
    json: {
      type: "video",
      title: "Gate repair",
      provider_name: "Dailymotion",
      width: 480,
      height: 270,
      thumbnail_url: "https://s1.dmcdn.example/v/abc/x240",
      html: frame("https://www.dailymotion.com/embed/video/x8abc12")
    },
    src: "https://www.dailymotion.com/embed/video/x8abc12",
    ratio: "480/270"
  },
  {
    id: "loom",
    page: "https://www.loom.com/share/0a1b2c3d4e5f60718293a4b5c6d7e8f9",
    json: {
      type: "video",
      title: "Walkthrough",
      provider_name: "Loom",
      width: 1280,
      height: 720,
      html: frame("https://www.loom.com/embed/0a1b2c3d4e5f60718293a4b5c6d7e8f9")
    },
    src: "https://www.loom.com/embed/0a1b2c3d4e5f60718293a4b5c6d7e8f9",
    ratio: "1280/720"
  }
];

describe("the provider registry", () => {
  it.each(CASES)("recognizes $id pages and gives a player the oEmbed answer allows", (item) => {
    const provider = providerForUrl(item.page);
    expect(provider?.id).toBe(item.id);
    const embed = embedFromOembed({
      pageUrl: item.page,
      json: item.json,
      provider: { id: provider?.id ?? null, name: provider?.label ?? "" },
      frameHosts: provider?.frameHosts ?? []
    });
    expect(embed?.title).toBe(item.json.title);
    expect(embed?.player?.src).toBe(item.src);
    if (item.ratio) expect(embed?.player?.ratio).toBe(item.ratio);
    if (item.height) expect(embed?.player).toMatchObject({ height: item.height });
    expect(embed?.player && "ratio" in embed.player && item.height).toBeFalsy();
  });

  it("builds the request with the page address, JSON, and a width", () => {
    const url = new URL(
      oembedRequestUrl("https://vimeo.com/api/oembed.json", "https://vimeo.com/123456789")
    );
    expect(url.origin + url.pathname).toBe("https://vimeo.com/api/oembed.json");
    expect(url.searchParams.get("url")).toBe("https://vimeo.com/123456789");
    expect(url.searchParams.get("format")).toBe("json");
    expect(url.searchParams.get("maxwidth")).toBe("1280");
  });

  it("matches hosts exactly, so a subdomain or a lookalike is not the service", () => {
    expect(providerForUrl("https://attacker.youtube.com/watch?v=abcdefghijk")).toBeNull();
    expect(providerForUrl("https://youtube.com.attacker.test/watch?v=abcdefghijk")).toBeNull();
    expect(providerForUrl("ftp://www.youtube.com/watch?v=abcdefghijk")).toBeNull();
    expect(providerForUrl("not a url")).toBeNull();
    expect(providerById("vimeo")?.label).toBe("Vimeo");
  });
});

describe("oEmbed answers", () => {
  const youtube = providerById("youtube")!;
  const resolve = (json: unknown, hosts: readonly string[] = youtube.frameHosts) =>
    embedFromOembed({
      pageUrl: "https://www.youtube.com/watch?v=abcdefghijk",
      json,
      provider: { id: "youtube", name: "YouTube" },
      frameHosts: hosts
    });

  it("gives a link card, with title and thumbnail, when the frame is not on the service's hosts", () => {
    const embed = resolve({
      type: "video",
      title: "Tour",
      thumbnail_url: "https://i.ytimg.example/t.jpg",
      html: frame("https://evil.example.net/embed/abcdefghijk")
    });
    expect(embed?.player).toBeUndefined();
    expect(embed).toMatchObject({ title: "Tour", thumbnailUrl: "https://i.ytimg.example/t.jpg" });
  });

  it.each([
    [
      "a script and no frame",
      '<blockquote>x</blockquote><script async src="https://a.example/w.js"></script>'
    ],
    ["an http frame", frame("http://www.youtube.com/embed/abcdefghijk")],
    ["a login in the address", frame("https://user:pw@www.youtube.com/embed/abcdefghijk")],
    ["a port", frame("https://www.youtube.com:8443/embed/abcdefghijk")],
    ["a javascript address", frame("javascript:alert(1)")],
    ["a data address", frame("data:text/html,<script>alert(1)</script>")],
    [
      "a subdomain the service did not list",
      frame("https://attacker.youtube.com/embed/abcdefghijk")
    ],
    ["a lookalike host", frame("https://www.youtube.com.attacker.test/embed/abcdefghijk")],
    ["no src", "<iframe></iframe>"]
  ])("does not use %s", (_name, html) => {
    expect(resolve({ type: "video", title: "Tour", html })?.player).toBeUndefined();
  });

  it("takes only the frame address from the markup, never the markup", () => {
    const embed = resolve({
      type: "rich",
      title: "Tour",
      html: `<div onclick="x()"><script>alert(1)</script>${frame("https://www.youtube.com/embed/abcdefghijk", 'onload="x()"')}</div>`
    });
    expect(JSON.stringify(embed)).not.toContain("script");
    expect(JSON.stringify(embed)).not.toContain("onload");
    expect(embed?.player?.src).toBe("https://www.youtube.com/embed/abcdefghijk");
  });

  it("accepts a protocol-relative frame address as https, and ignores html on a photo or link", () => {
    expect(
      sanitizeFrame(
        '<iframe src="//www.youtube.com/embed/abcdefghijk"></iframe>',
        youtube.frameHosts
      )
    ).toEqual({ src: "https://www.youtube.com/embed/abcdefghijk" });
    const photo = resolve({
      type: "photo",
      title: "Gate",
      url: "https://img.example.net/gate.jpg",
      width: 800,
      height: 600,
      html: frame("https://www.youtube.com/embed/abcdefghijk")
    });
    expect(photo?.player).toBeUndefined();
    expect(photo).toMatchObject({
      thumbnailUrl: "https://img.example.net/gate.jpg",
      thumbnailWidth: 800
    });
  });

  it("cleans text, drops thumbnails that are not web addresses, and rejects non-objects", () => {
    const embed = resolve({
      type: "video",
      title: "  A\u0000 long\n title  ",
      author_name: 7,
      thumbnail_url: "javascript:alert(1)"
    });
    expect(embed?.title).toBe("A long title");
    expect(embed?.thumbnailUrl).toBeUndefined();
    expect(embed?.author).toBeUndefined();
    expect(resolve("nope")).toBeNull();
    expect(resolve(null)).toBeNull();
    expect(resolve([])).toBeNull();
  });

  it("bounds sizes and falls back to 16:9", () => {
    const embed = resolve({
      type: "video",
      title: "Tour",
      width: 0,
      height: 99999,
      html: frame("https://www.youtube.com/embed/abcdefghijk")
    });
    expect(embed?.player?.ratio).toBe("16/9");
  });
});

describe("discovery", () => {
  const page = (head: string) => `<!doctype html><html><head>${head}</head><body></body></html>`;

  it("finds the JSON oEmbed link and resolves a relative address", () => {
    const html = page(
      '<link rel="alternate" type="text/xml+oembed" href="/oembed.xml"><link href="/oembed?url=x&amp;format=json" type="application/json+oembed" rel="alternate">'
    );
    expect(discoverOembedEndpoint(html, "https://media.example.org/v/9")).toBe(
      "https://media.example.org/oembed?url=x&format=json"
    );
  });

  it("ignores links that are not alternates, are XML, are not web addresses, or carry a login", () => {
    expect(
      discoverOembedEndpoint(
        page('<link rel="stylesheet" type="application/json+oembed" href="/a">'),
        "https://media.example.org/"
      )
    ).toBeNull();
    expect(
      discoverOembedEndpoint(
        page('<link rel="alternate" type="application/json+oembed" href="javascript:alert(1)">'),
        "https://media.example.org/"
      )
    ).toBeNull();
    expect(
      discoverOembedEndpoint(
        page(
          '<link rel="alternate" type="application/json+oembed" href="https://u:p@a.example/o">'
        ),
        "https://media.example.org/"
      )
    ).toBeNull();
    expect(discoverOembedEndpoint(page(""), "https://media.example.org/")).toBeNull();
  });

  it("allows frames from the page's host and the endpoint's, and names the service by its host", () => {
    expect(
      discoveredFrameHosts("https://media.example.org/v/9", "https://api.example.org/oembed")
    ).toEqual(["media.example.org", "api.example.org"]);
    expect(providerInfo("https://www.media.example.org/v/9")).toEqual({
      id: null,
      name: "media.example.org"
    });
    expect(providerInfo("https://vimeo.com/123456789")).toEqual({ id: "vimeo", name: "Vimeo" });
  });
});
