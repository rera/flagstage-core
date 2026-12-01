import { describe, expect, it } from "vitest";

import { convertEmbedIframes, findEmbedIframes } from "./iframes";
import type { ResolvedEmbed } from "./oembed";
import {
  embedForPlayer,
  isGenericTitle,
  legacyEmbedUrl,
  playerAddress,
  providerById,
  visibleEmbedAddress
} from "./providers";
import {
  injectEmbedStyle,
  pendingEmbeds,
  renderPending,
  renderResolved,
  upgradeEmbeds
} from "./render";
import { embedSettingsFrom, embedSettingsSchema } from "./settings";

const youtube: ResolvedEmbed = {
  v: 1,
  url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  provider: { id: "youtube", name: "YouTube" },
  title: "Venue tour",
  player: { src: "https://www.youtube.com/embed/dQw4w9WgXcQ?feature=oembed", ratio: "16/9" }
};

describe("published markup", () => {
  it("writes a facade with the privacy player in data-src, a local thumbnail, and no frame", () => {
    const html = renderResolved(
      { url: youtube.url, title: "" },
      { embed: youtube, thumbnail: { path: "/assets/embed/a1.jpg", width: 480, height: 360 } },
      { privacy: true }
    );
    expect(html).toContain('data-embed="facade"');
    expect(html).toContain(
      'data-src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?feature=oembed"'
    );
    expect(html).toContain('data-autoplay="autoplay=1"');
    expect(html).toContain('style="aspect-ratio:16/9"');
    expect(html).toContain(
      '<img class="fs-embed-thumb" src="/assets/embed/a1.jpg" alt="" width="480" height="360"'
    );
    expect(html).toContain('<span class="fs-embed-title">Venue tour</span>');
    expect(html).toContain(`href="${youtube.url}"`);
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("i.ytimg");
  });

  it("keeps the service's own address when privacy is off, and prefers the directive's title", () => {
    const html = renderResolved(
      { url: youtube.url, title: "Our title" },
      { embed: youtube },
      { privacy: false }
    );
    expect(html).toContain('data-src="https://www.youtube.com/embed/dQw4w9WgXcQ?feature=oembed"');
    expect(html).toContain("Our title");
    expect(html).not.toContain("<img");
  });

  it("adds do-not-track to Vimeo, and fixes the height of a short player", () => {
    const vimeo: ResolvedEmbed = {
      ...youtube,
      url: "https://vimeo.com/123456789",
      provider: { id: "vimeo", name: "Vimeo" },
      player: { src: "https://player.vimeo.com/video/123456789?h=abcdef1234", height: 400 }
    };
    const html = renderResolved({ url: vimeo.url, title: "" }, { embed: vimeo }, { privacy: true });
    expect(html).toContain("dnt=1");
    expect(html).toContain('style="height:400px"');
  });

  it("writes a link card with title, thumbnail and service when there is no player", () => {
    const { player: _player, ...card } = youtube;
    const html = renderResolved(
      { url: card.url, title: "" },
      { embed: card, thumbnail: { path: "/assets/embed/a1.jpg" } },
      { privacy: true }
    );
    expect(html).toContain('data-embed="card"');
    expect(html).not.toContain("data-src");
    expect(html).toContain('fs-embed-provider">YouTube<');
    expect(html).toContain('src="/assets/embed/a1.jpg" alt=""');
  });

  it("escapes everything it writes", () => {
    const html = renderResolved(
      { url: 'https://example.org/a?x="1"&y=<2>', title: "" },
      {
        embed: {
          ...youtube,
          title: '<img src=x onerror="a()">',
          provider: { id: null, name: "A&B" }
        }
      },
      { privacy: true }
    );
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=&quot;a()&quot;&gt;");
    expect(html).toContain("A&amp;B");
    expect(html).toContain("&quot;1&quot;");
  });
});

describe("pending embeds", () => {
  it("finds the markers a build wrote and upgrades them, adding the styles once", () => {
    const one = renderPending(youtube.url, "Venue tour");
    const two = renderPending("https://media.example.org/v/9", "");
    const html = `<html><head></head><body>${one}<p>x</p>${two}</body></html>`;
    expect(pendingEmbeds(html)).toEqual([
      { url: youtube.url, title: "Venue tour" },
      { url: "https://media.example.org/v/9", title: "" }
    ]);
    const out = upgradeEmbeds(html, (url) => (url === youtube.url ? { embed: youtube } : null), {
      privacy: true
    });
    expect(out).toContain('data-embed="facade"');
    expect(out).toContain('data-url="https://media.example.org/v/9"');
    expect(out.match(/data-flagstage-embed-style/g)).toHaveLength(1);
    expect(upgradeEmbeds(out, () => null, { privacy: true })).toBe(out);
    expect(injectEmbedStyle(out)).toBe(out);
  });

  it("adds the styles at the head's real end, past a </head> in a comment, script, or string", () => {
    const style = (html: string) => injectEmbedStyle(html);
    const body = "<body><p>x</p></body>";
    for (const head of [
      "<head><!-- </head> --></head>",
      "<head><script>var h = '</head>';</script></head>",
      '<head><meta content="</head>"></head>',
      "<HEAD></HEAD>"
    ]) {
      const out = style(`${head}${body}`);
      const at = out.indexOf("<style data-flagstage-embed-style>");
      expect(at).toBeGreaterThan(-1);
      expect(out.slice(0, at)).toBe(head.slice(0, head.lastIndexOf("</")));
      expect(out.slice(out.indexOf("</style>") + "</style>".length)).toBe(
        `\n${head.slice(head.lastIndexOf("</"))}${body}`
      );
    }
  });

  it("puts the styles before the first embed when there is no head, and leaves a page with none alone", () => {
    const embed = renderPending(youtube.url, "");
    const out = injectEmbedStyle(`<body><!-- </head> -->${embed}</body>`);
    expect(out.indexOf("data-flagstage-embed-style")).toBeLessThan(out.indexOf('class="fs-embed"'));
    expect(out.startsWith("<body><!-- </head> --><style")).toBe(true);
    expect(injectEmbedStyle("<p>no embeds</p>")).toBe("<p>no embeds</p>");
  });

  it("changes nothing when nothing resolved", () => {
    const html = `<body>${renderPending(youtube.url, "")}</body>`;
    expect(upgradeEmbeds(html, () => null, { privacy: true })).toBe(html);
    expect(upgradeEmbeds("<p>no embeds</p>", () => ({ embed: youtube }), { privacy: true })).toBe(
      "<p>no embeds</p>"
    );
  });
});

describe("players back to pages", () => {
  it.each([
    [
      "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    ],
    ["//www.youtube.com/embed/dQw4w9WgXcQ", "https://www.youtube.com/watch?v=dQw4w9WgXcQ"],
    ["https://player.vimeo.com/video/123456789", "https://vimeo.com/123456789"],
    [
      "https://player.vimeo.com/video/123456789?h=abcdef1234",
      "https://vimeo.com/123456789/abcdef1234"
    ],
    [
      "https://open.spotify.com/embed/playlist/37i9dQZF1DXcBWIGoYBM5M",
      "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M"
    ],
    [
      "https://w.soundcloud.com/player/?url=https%3A%2F%2Fsoundcloud.com%2Facme-radio%2Fmorning-set&auto_play=false",
      "https://soundcloud.com/acme-radio/morning-set"
    ],
    [
      "https://w.soundcloud.com/player/?url=https%3A%2F%2Fapi.soundcloud.com%2Ftracks%2F1234567&color=%23ff5500",
      "https://api.soundcloud.com/tracks/1234567"
    ],
    [
      "https://w.soundcloud.com/player/?url=https%3A%2F%2Fapi.soundcloud.com%2Fplaylists%2F77%2F",
      "https://api.soundcloud.com/playlists/77"
    ],
    [
      "https://www.dailymotion.com/embed/video/x8abc12",
      "https://www.dailymotion.com/video/x8abc12"
    ],
    [
      "https://geo.dailymotion.com/player/xyz.html?video=x8abc12",
      "https://www.dailymotion.com/video/x8abc12"
    ],
    [
      "https://www.loom.com/embed/0a1b2c3d4e5f60718293a4b5c6d7e8f9",
      "https://www.loom.com/share/0a1b2c3d4e5f60718293a4b5c6d7e8f9"
    ]
  ])("%s is %s", (src, page) => {
    expect(embedForPlayer(src)?.url).toBe(page);
  });

  it.each([
    "https://attacker.youtube.com/embed/dQw4w9WgXcQ",
    "https://www.youtube.com/embed/../x",
    "https://player.vimeo.com.attacker.test/video/123456789",
    "https://w.soundcloud.com/player/?url=https%3A%2F%2Fevil.example%2Fx",
    "https://w.soundcloud.com/player/?url=https%3A%2F%2Fapi.soundcloud.com%2Fusers%2F1",
    "https://w.soundcloud.com/player/?url=https%3A%2F%2Fapi.soundcloud.com%2Ftracks%2F1%2Fx",
    "https://w.soundcloud.com/player/?url=http%3A%2F%2Fapi.soundcloud.com%2Ftracks%2F1",
    "https://www.youtube.com/embed/videoseries?list=PLacmeParksTours0123456789",
    "https://www.youtube-nocookie.com/embed/live_stream?channel=UCacmeParks0123456789",
    "https://maps.example.com/embed/xyz",
    "javascript:alert(1)",
    ""
  ])("does not recognize %s", (src) => {
    expect(embedForPlayer(src)).toBeNull();
  });

  it("reads older provider and id pairs for YouTube and Vimeo only", () => {
    expect(legacyEmbedUrl("youtube", "dQw4w9WgXcQ")).toBe(
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    );
    expect(legacyEmbedUrl("vimeo", "123456789")).toBe("https://vimeo.com/123456789");
    expect(legacyEmbedUrl("vimeo", "abc")).toBeNull();
    expect(legacyEmbedUrl("spotify", "123456789")).toBeNull();
    expect(playerAddress(null, "https://a.example/p", true)).toBe("https://a.example/p");
  });
});

describe("importing iframes", () => {
  const settings = embedSettingsSchema.parse({});

  it("converts known services, leaves the rest, skips comments and scripts, and is idempotent", () => {
    const html =
      '<p>a</p><iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ" title="Tour"></iframe>' +
      '<iframe src="https://maps.example.com/embed/xyz"></iframe>' +
      '<!-- <iframe src="https://player.vimeo.com/video/123456789"></iframe> -->' +
      "<script>var s = '<iframe src=\"https://player.vimeo.com/video/123456789\"></iframe>';</script>" +
      '<iframe data-src="https://player.vimeo.com/video/123456789"></iframe>';
    const out = convertEmbedIframes(html, settings);
    expect(out).toContain(
      '<!--#embed url="https://www.youtube.com/watch?v=dQw4w9WgXcQ" title="Tour" -->'
    );
    expect(out).toContain('<!--#embed url="https://vimeo.com/123456789" -->');
    expect(out).toContain('<iframe src="https://maps.example.com/embed/xyz"></iframe>');
    expect(out).toContain(
      '<!-- <iframe src="https://player.vimeo.com/video/123456789"></iframe> -->'
    );
    expect(out.match(/<iframe/g)).toHaveLength(3);
    expect(convertEmbedIframes(out, settings)).toBe(out);
    expect(findEmbedIframes("<p>none</p>")).toEqual([]);
  });

  it("leaves a service the site does not allow as the iframe it was", () => {
    const html = '<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe>';
    expect(convertEmbedIframes(html, embedSettingsSchema.parse({ providers: ["vimeo"] }))).toBe(
      html
    );
  });
});

describe("generic player titles", () => {
  const youtubeProvider = providerById("youtube");

  it.each(["YouTube video player", "Video player", "Embedded content", "YouTube Embed"])(
    "treats %j as a generic player name",
    (title) => {
      expect(isGenericTitle(title, youtubeProvider)).toBe(true);
    }
  );

  it("treats a title that is only the service's name as generic, and an empty one as not", () => {
    expect(isGenericTitle("YouTube", youtubeProvider)).toBe(true);
    expect(isGenericTitle("youtube", youtubeProvider)).toBe(true);
    expect(isGenericTitle("Vimeo", providerById("vimeo"))).toBe(true);
    expect(isGenericTitle("Vimeo", youtubeProvider)).toBe(false);
    expect(isGenericTitle("", youtubeProvider)).toBe(false);
    expect(isGenericTitle("", null)).toBe(false);
  });

  it.each([
    "会場ツアー",
    "Экскурсия по залу",
    "جولة في القاعة",
    "🎬🎵",
    "🎬 Venue tour",
    "Video 会場"
  ])("keeps the title %j, which is not a generic player name", (title) => {
    expect(isGenericTitle(title, youtubeProvider)).toBe(false);
    const html = `<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ" title="${title}"></iframe>`;
    expect(findEmbedIframes(html)[0]?.title).toBe(title);
  });
});

describe("SoundCloud addresses", () => {
  const player = (url: string) => `https://w.soundcloud.com/player/?url=${encodeURIComponent(url)}`;

  it("leaves the iframe of a private track, whose address carries a secret token, as it was", () => {
    expect(
      embedForPlayer(player("https://api.soundcloud.com/tracks/1234567?secret_token=s-AbC123"))
    ).toBeNull();
    expect(embedForPlayer(player("https://api.soundcloud.com/tracks/1234567?x="))).toBeNull();
    const html = `<iframe src="${player("https://api.soundcloud.com/tracks/1234567?secret_token=s-AbC123")}"></iframe>`;
    expect(convertEmbedIframes(html, embedSettingsSchema.parse({}))).toBe(html);
  });

  it("links an API address to the service's player, in the build's link and on the resolved card", () => {
    const api = "https://api.soundcloud.com/tracks/1234567";
    const link = `https://w.soundcloud.com/player/?url=${encodeURIComponent(api)}`;
    expect(visibleEmbedAddress(api)).toBe(link);
    expect(visibleEmbedAddress("https://soundcloud.com/acme-radio/morning-set")).toBe(
      "https://soundcloud.com/acme-radio/morning-set"
    );
    const pending = renderPending(api, "Morning set");
    expect(pending).toContain(`data-url="${api}"`);
    expect(pending).toContain(`href="${link}"`);
    expect(pending).not.toContain('href="https://api.soundcloud.com');
    const out = upgradeEmbeds(
      `<body>${pending}</body>`,
      () => ({
        embed: {
          v: 1,
          url: api,
          provider: { id: "soundcloud", name: "SoundCloud" },
          title: "Morning set"
        }
      }),
      { privacy: true }
    );
    expect(out).toContain(`href="${link}"`);
    expect(out).not.toContain('href="https://api.soundcloud.com');
  });
});

describe("embed settings from the site's config", () => {
  const text = (entry: unknown) => JSON.stringify({ version: 1, plugins: { embeds: entry } });

  it("is on only when the site turned Embeds on, and off for bad settings or config", () => {
    expect(embedSettingsFrom(null)).toBeNull();
    expect(embedSettingsFrom(text({}))).toBeNull();
    expect(embedSettingsFrom(text({ enabled: false }))).toBeNull();
    expect(embedSettingsFrom(text({ enabled: true }))).toMatchObject({
      providers: [],
      privacy: true,
      facade: true,
      consent: "functional"
    });
    expect(embedSettingsFrom(text({ enabled: true, settings: { consent: "never" } }))).toBeNull();
    expect(embedSettingsFrom("{")).toBeNull();
  });

  it("keeps settings sites saved before embeds took any service", () => {
    expect(
      embedSettingsFrom(text({ enabled: true, settings: { providers: ["youtube", "vimeo"] } }))
        ?.providers
    ).toEqual(["youtube", "vimeo"]);
  });
});
