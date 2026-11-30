import { z } from "zod";

import { findRanges } from "../discover";
import { registerPlugin } from "../registry";
import type { Claim, ClientModule, ConsentCategory } from "../types";
import { collectCustomTags, customTagFrom, tagKey, type FoundTag } from "./tags-import";

export const TAGS_PLUGIN_ID = "tags";

const CONSENT_RANK: Record<ConsentCategory, number> = {
  necessary: 0,
  functional: 1,
  analytics: 2,
  marketing: 3
};

const optionalId = (pattern: RegExp, hint: string) =>
  z
    .string()
    .default("")
    .refine((value) => value === "" || pattern.test(value), hint);

const customTag = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/, "Use lowercase letters, digits, and dashes."),
  name: z.string().default(""),
  src: z
    .string()
    .url()
    .refine((value) => value.startsWith("https://"), "A script address must be https.")
    .optional(),
  inline: z.string().max(20_000).optional(),
  attrs: z
    .record(
      z.string().regex(/^[a-zA-Z_:][-a-zA-Z0-9_:.]*$/, "Use a plain attribute name."),
      z.string().max(2000)
    )
    .refine((value) => !("src" in value), "Set the script address in src, not in attrs.")
    .optional(),
  consent: z.enum(["functional", "analytics", "marketing"]).default("marketing"),
  when: z.enum(["load", "idle"]).default("load"),
  order: z.number().int().default(0)
});

const settingsSchema = z
  .object({
    consentMode: z
      .enum(["opt-in", "opt-out"])
      .default("opt-in")
      .describe(
        "opt-in: analytics and marketing tags wait until the visitor agrees. opt-out: they run until the visitor declines."
      ),
    gtmContainerId: optionalId(
      /^GTM-[A-Z0-9]{4,10}$/,
      "A Google Tag Manager id looks like GTM-ABC1234."
    ).describe(
      "Google Tag Manager container id, such as GTM-ABC1234. Runs after marketing consent."
    ),
    ga4MeasurementId: optionalId(
      /^G-[A-Z0-9]{4,12}$/,
      "A Google Analytics 4 id looks like G-ABC1234567."
    ).describe(
      "Google Analytics 4 measurement id, such as G-ABC1234567. Runs after analytics consent."
    ),
    metaPixelId: optionalId(/^\d{6,20}$/, "A Meta pixel id is a number.").describe(
      "Meta (Facebook and Instagram) pixel id. Runs after marketing consent."
    ),
    tiktokPixelId: optionalId(
      /^[A-Z0-9]{8,32}$/,
      "A TikTok pixel id is capital letters and digits."
    ).describe("TikTok pixel id. Runs after marketing consent."),
    linkedinPartnerId: optionalId(/^\d{3,12}$/, "A LinkedIn partner id is a number.").describe(
      "LinkedIn Insight Tag partner id. Runs after marketing consent."
    ),
    amplitudeApiKey: optionalId(
      /^[a-f0-9]{32}$/,
      "An Amplitude API key is 32 letters and digits."
    ).describe("Amplitude project API key. Runs after analytics consent."),
    customTags: z
      .array(customTag)
      .default([])
      .describe(
        "Other tags, such as chat widgets and popups. Each has an id, a script address or inline code, optional script attributes, and a consent category."
      )
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    for (const [index, tag] of value.customTags.entries()) {
      if (!tag.src && !tag.inline) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["customTags", index],
          message: "A tag needs a script address (src) or inline code."
        });
      }
      if (tag.src && tag.inline) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["customTags", index],
          message: "Give a script address or inline code, not both."
        });
      }
      if (seen.has(tag.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["customTags", index, "id"],
          message: "Duplicate tag id."
        });
      }
      seen.add(tag.id);
    }
  });

type Settings = z.output<typeof settingsSchema>;

const q = (value: string) => JSON.stringify(value);

function loadScript(src: string, extra = ""): string {
  return `var s=document.createElement("script");s.async=true;s.src=${src};${extra}document.head.appendChild(s);`;
}

type Platform = {
  key: Exclude<keyof Settings, "consentMode" | "customTags">;
  id: string;
  consent: ConsentCategory;
  code(value: string): string;
};

/** Each platform's loader. The id is a quoted string, checked by the settings schema first. */
const PLATFORMS: Platform[] = [
  {
    key: "gtmContainerId",
    id: "gtm",
    consent: "marketing",
    code: (id) =>
      `window.dataLayer=window.dataLayer||[];window.dataLayer.push({"gtm.start":Date.now(),event:"gtm.js"});${loadScript(
        `"https://www.googletagmanager.com/gtm.js?id="+encodeURIComponent(${q(id)})`
      )}`
  },
  {
    key: "ga4MeasurementId",
    id: "ga4",
    consent: "analytics",
    code: (id) =>
      `window.dataLayer=window.dataLayer||[];function gtag(){window.dataLayer.push(arguments)}gtag("js",new Date());gtag("config",${q(id)});${loadScript(
        `"https://www.googletagmanager.com/gtag/js?id="+encodeURIComponent(${q(id)})`
      )}`
  },
  {
    key: "metaPixelId",
    id: "meta-pixel",
    consent: "marketing",
    code: (id) =>
      `if(!window.fbq){var n=window.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!window._fbq)window._fbq=n;n.push=n;n.loaded=true;n.version="2.0";n.queue=[];${loadScript(
        '"https://connect.facebook.net/en_US/fbevents.js"'
      )}}window.fbq("init",${q(id)});window.fbq("track","PageView");`
  },
  {
    key: "tiktokPixelId",
    id: "tiktok-pixel",
    consent: "marketing",
    code: (id) =>
      `window.TiktokAnalyticsObject="ttq";var t=window.ttq=window.ttq||[];t.methods=["page","track","identify","instances","debug","on","off","once","ready","alias","group","enableCookie","disableCookie"];t.setAndDefer=function(o,e){o[e]=function(){o.push([e].concat(Array.prototype.slice.call(arguments,0)))}};for(var i=0;i<t.methods.length;i++)t.setAndDefer(t,t.methods[i]);t.load=function(e){var u="https://analytics.tiktok.com/i18n/pixel/events.js";t._i=t._i||{};t._i[e]=[];t._i[e]._u=u;t._t=t._t||{};t._t[e]=+new Date;t._o=t._o||{};t._o[e]={};${loadScript(
        'u+"?sdkid="+e+"&lib=ttq"'
      )}};t.load(${q(id)});t.page();`
  },
  {
    key: "linkedinPartnerId",
    id: "linkedin-insight",
    consent: "marketing",
    code: (id) =>
      `window._linkedin_partner_id=${q(id)};window._linkedin_data_partner_ids=window._linkedin_data_partner_ids||[];window._linkedin_data_partner_ids.push(window._linkedin_partner_id);${loadScript(
        '"https://snap.licdn.com/li.lms-analytics/insight.min.js"'
      )}`
  },
  {
    key: "amplitudeApiKey",
    id: "amplitude",
    consent: "analytics",
    code: (key) =>
      `${loadScript(
        `"https://cdn.amplitude.com/script/"+encodeURIComponent(${q(key)})+".js"`,
        `s.onload=function(){if(window.amplitude&&window.amplitude.init)window.amplitude.init(${q(key)},{autocapture:true})};`
      )}`
  }
];

/** The short names the editor tool uses, by platform module id. */
const TOOL_PLATFORMS: Record<string, string> = {
  gtm: "gtm",
  ga4: "ga4",
  meta: "meta-pixel",
  tiktok: "tiktok-pixel",
  linkedin: "linkedin-insight",
  amplitude: "amplitude"
};

function moduleSource(code: string): string {
  return `export default function(){${code}}\n`;
}

function customCode(tag: z.output<typeof customTag>): string {
  const attrs = Object.entries(tag.attrs ?? {})
    .map(([name, value]) => `s.setAttribute(${q(name)},${q(value)});`)
    .join("");
  if (tag.src) return loadScript(q(tag.src), attrs);
  return `var s=document.createElement("script");${attrs}s.text=${q(tag.inline ?? "")};document.head.appendChild(s);`;
}

/** The tags a site has set, in the order they load: by consent category, then by their order. */
export function tagModules(settings: Settings): ClientModule[] {
  const modules: Array<ClientModule & { rank: number; order: number }> = [];
  for (const [position, platform] of PLATFORMS.entries()) {
    const value = settings[platform.key];
    if (!value) continue;
    modules.push({
      id: platform.id,
      source: moduleSource(platform.code(value)),
      consent: platform.consent,
      when: "load",
      rank: CONSENT_RANK[platform.consent],
      order: position
    });
  }
  for (const tag of settings.customTags) {
    modules.push({
      id: `custom-${tag.id}`,
      source: moduleSource(customCode(tag)),
      consent: tag.consent,
      when: tag.when,
      rank: CONSENT_RANK[tag.consent],
      order: 100 + tag.order
    });
  }
  return modules
    .sort((a, b) => a.rank - b.rank || a.order - b.order)
    .map(({ rank: _rank, order: _order, ...module }) => module);
}

const SCRIPT = /<script\b[^>]*?(?:\/>|>[\s\S]*?<\/script\s*>)/gi;
const NOSCRIPT = /<noscript\b[^>]*>[\s\S]*?<\/noscript\s*>/gi;

/** Where a script is not live: inside a comment, a `noscript`, or a `template`. */
function unlivePlaces(html: string): Array<[number, number]> {
  const places: Array<[number, number]> = [];
  for (const pattern of [
    /<!--[\s\S]*?(?:-->|$)/g,
    /<noscript\b[^>]*>[\s\S]*?(?:<\/noscript\s*>|$)/gi,
    /<template\b[^>]*>[\s\S]*?(?:<\/template\s*>|$)/gi
  ]) {
    for (const match of html.matchAll(pattern)) {
      places.push([match.index, match.index + match[0].length]);
    }
  }
  return places;
}

type Found = { key: Platform["key"]; label: string; id: string };

function classify(element: string): Found | null {
  const gtm =
    /googletagmanager\.com\/ns\.html\?id=(GTM-[A-Z0-9]{4,10})/.exec(element) ??
    (/googletagmanager\.com\/gtm\.js/.test(element)
      ? /['"](GTM-[A-Z0-9]{4,10})['"]|[?&]id=(GTM-[A-Z0-9]{4,10})/.exec(element)
      : null);
  const gtmId = gtm?.[1] ?? gtm?.[2];
  if (gtmId) return { key: "gtmContainerId", label: "Google Tag Manager", id: gtmId };
  const gtagLoader = /googletagmanager\.com\/gtag\/js\?id=(G-[A-Z0-9]{4,12})/.exec(element);
  if (gtagLoader?.[1])
    return { key: "ga4MeasurementId", label: "Google Analytics 4", id: gtagLoader[1] };
  const gtagConfig = /gtag\(\s*['"]config['"]\s*,\s*['"](G-[A-Z0-9]{4,12})['"]/.exec(element);
  if (gtagConfig?.[1])
    return { key: "ga4MeasurementId", label: "Google Analytics 4", id: gtagConfig[1] };
  const meta =
    /fbq\(\s*['"]init['"]\s*,\s*['"]?(\d{6,20})['"]?/.exec(element) ??
    /facebook\.com\/tr\?id=(\d{6,20})/.exec(element);
  if (meta?.[1]) return { key: "metaPixelId", label: "Meta pixel", id: meta[1] };
  const tiktok = /ttq\.load\(\s*['"]([A-Z0-9]{8,32})['"]/.exec(element);
  if (tiktok?.[1]) return { key: "tiktokPixelId", label: "TikTok pixel", id: tiktok[1] };
  const linkedin = /_linkedin_partner_id\s*=\s*['"]?(\d{3,12})['"]?/.exec(element);
  if (linkedin?.[1])
    return { key: "linkedinPartnerId", label: "LinkedIn Insight Tag", id: linkedin[1] };
  const amplitude = /cdn\.amplitude\.com\/script\/([a-f0-9]{32})\.js/.exec(element);
  if (amplitude?.[1]) return { key: "amplitudeApiKey", label: "Amplitude", id: amplitude[1] };
  return null;
}

export const tagsPlugin = registerPlugin({
  id: TAGS_PLUGIN_ID,
  label: "Tags",
  description:
    "Third-party tags from marketing and social platforms, such as Google Tag Manager, Meta and TikTok pixels, Amplitude, chat widgets, and popups. Each loads after the visitor agrees to its category.",
  settings: settingsSchema,
  hooks: {
    adminPage: {
      description:
        "Paste a platform id to add its tag. Analytics and marketing tags wait for the visitor's consent."
    },
    client: ({ settings }) => tagModules(settings as Settings),
    consentDefaults: ({ settings }) =>
      (settings as Settings).consentMode === "opt-out"
        ? { functional: true, analytics: true, marketing: true }
        : {},
    discover(page, ctx) {
      const claims = [];
      const skip = unlivePlaces(page.html);
      for (const pattern of [SCRIPT, NOSCRIPT]) {
        for (const { region, match } of findRanges(page.html, pattern)) {
          const found = classify(match[0]);
          if (!found) {
            const tag =
              pattern === SCRIPT &&
              !skip.some(([from, to]) => region.start >= from && region.start < to)
                ? customTagFrom(match[0], ctx.sourceUrl)
                : null;
            if (!tag) continue;
            claims.push({
              confidence: 0.8,
              region,
              label: `Script from ${tag.name}`,
              replacement: "",
              config: { customTags: [tag] },
              evidence: `Script from ${tag.name} on ${page.path}.`
            });
            continue;
          }
          claims.push({
            confidence: 0.9,
            region,
            label: found.label,
            replacement: "",
            config: { [found.key]: found.id },
            evidence: `${found.label} ${found.id} on ${page.path}.`
          });
        }
      }
      return claims;
    },
    importHints(claims: Claim[], ctx) {
      const settings: Record<string, unknown> = {};
      for (const claim of claims) {
        for (const [key, value] of Object.entries(claim.config ?? {})) {
          if (typeof value !== "string") continue;
          if (settings[key] !== undefined && settings[key] !== value) return null;
          settings[key] = value;
        }
      }
      const found = collectCustomTags(claims);
      if (found.length === 0) return { enabled: true, settings };
      if (ctx.existingSource !== "manual")
        return { enabled: true, settings: { ...settings, customTags: found } };
      const current = (ctx.existing ?? {}) as { customTags?: Array<Partial<FoundTag>> };
      const have = Array.isArray(current.customTags) ? current.customTags : [];
      const known = new Set(have.map((tag) => tagKey(tag)));
      const ids = new Set(have.map((tag) => tag.id));
      const added = found.filter((tag) => !known.has(tagKey(tag)) && !ids.has(tag.id));
      return {
        enabled: true,
        merge: true,
        settings: { ...settings, ...ctx.existing, customTags: [...have, ...added] }
      };
    },
    agentTools: () => [
      {
        name: "set_tag",
        description:
          "Add, change, or remove a platform tag. platform is gtm, ga4, meta, tiktok, linkedin, or amplitude. An empty id removes the tag.",
        input: {
          type: "object",
          properties: {
            platform: {
              type: "string",
              enum: ["gtm", "ga4", "meta", "tiktok", "linkedin", "amplitude"]
            },
            id: { type: "string" }
          },
          required: ["platform", "id"],
          additionalProperties: false
        },
        run: ({ input, settings, setSettings }) => {
          const call = input as { platform?: string; id?: string };
          const platform = PLATFORMS.find(
            (entry) => entry.id === TOOL_PLATFORMS[call.platform ?? ""]
          );
          if (!platform || typeof call.id !== "string") {
            return { body: null, error: "Give a platform and an id." };
          }
          setSettings({ ...(settings as Record<string, unknown>), [platform.key]: call.id.trim() });
          return { body: { ok: true, platform: call.platform } };
        }
      }
    ],
    skills: () => [
      {
        slug: "tags",
        name: "Tags",
        description: "How marketing and tracking tags are added to this site.",
        body: [
          "# Tags",
          "",
          "- Tracking and marketing scripts are managed by the Tags plugin. Do not paste a vendor snippet into a page or an include.",
          "- To add one, use the Tags tool with the platform and its id. Other tags go in the plugin's custom tags, with a consent category.",
          "- Analytics and marketing tags run only after the visitor agrees. Do not add a tag to the necessary category unless the site owner says it is needed to run the site."
        ].join("\n")
      }
    ]
  }
});
