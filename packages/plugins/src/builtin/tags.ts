import { z } from "zod";

import { adapterModuleSource, getConsentAdapter, listConsentAdapters } from "../consent-adapters";
import { findRanges } from "../discover";
import { extractPageFacts } from "../facts";
import { insertAtBodyStart, insertAtHeadStart, insertIntoDocument, insertIntoHead } from "../head";
import { SCOPE_META } from "../islands";
import { registerPlugin } from "../registry";
import type { Claim, ClientModule, ConsentCategory, HostRule, SiteInfo } from "../types";
import {
  conditionsSchema,
  hasHostConditions,
  hasPageConditions,
  hostPattern,
  hostRule,
  pageInfo,
  pageMatches,
  type Conditions
} from "./tags-conditions";
import { googleConsentModeSource } from "./tags-consent";
import { collectCustomTags, customTagFrom, tagKey, type FoundTag } from "./tags-import";
import {
  MAX_INLINE,
  PLACEMENTS,
  TAG_CONSENT,
  TAG_ID,
  TAG_ID_MESSAGE,
  TAG_TIMING,
  isHttpsUrl,
  type Placement
} from "./tags-rules";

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

const PLATFORM_IDS = [
  "gtm",
  "ga4",
  "meta-pixel",
  "tiktok-pixel",
  "linkedin-insight",
  "amplitude"
] as const;

const customTag = z.object({
  id: z.string().regex(TAG_ID, TAG_ID_MESSAGE),
  name: z.string().default(""),
  enabled: z
    .boolean()
    .default(true)
    .describe("A disabled tag is kept in the settings and never runs."),
  src: z.string().url().refine(isHttpsUrl, "A script address must be https.").optional(),
  inline: z.string().max(MAX_INLINE).optional(),
  attrs: z
    .record(
      z.string().regex(/^[a-zA-Z_:][-a-zA-Z0-9_:.]*$/, "Use a plain attribute name."),
      z.string().max(2000)
    )
    .refine((value) => !("src" in value), "Set the script address in src, not in attrs.")
    .optional(),
  consent: z.enum(TAG_CONSENT).default("marketing"),
  when: z.enum(TAG_TIMING).default("load"),
  placement: z
    .enum(PLACEMENTS)
    .default("head")
    .describe(
      "Where the script element is added once the tag may run: the end of the head, the start of the body, or the end of the body."
    ),
  order: z.number().int().default(0),
  conditions: conditionsSchema
});

const settingsSchema = z
  .object({
    consentMode: z
      .enum(["opt-in", "opt-out"])
      .default("opt-in")
      .describe(
        "opt-in: analytics and marketing tags wait until the visitor agrees. opt-out: they run until the visitor declines."
      ),
    consentPlatform: z
      .string()
      .default("")
      .refine(
        (value) => value === "" || getConsentAdapter(value) !== undefined,
        () => ({
          message: `Use one of ${listConsentAdapters()
            .map((adapter) => adapter.id)
            .join(", ")}, or leave it empty.`
        })
      )
      .describe(
        "The consent platform whose banner the site uses: onetrust, cookiebot, cookieyes, or tcf for any IAB TCF v2 platform. Its choices decide which tags run. Leave it empty to call flagstage.consent.set() yourself."
      ),
    googleConsentMode: z
      .boolean()
      .default(false)
      .describe(
        "Set Google Consent Mode v2 before any Google tag runs, and update it when the visitor chooses. Turn it on if the site serves visitors in the EEA, the UK, or Switzerland."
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
        "Other tags, such as chat widgets and popups. Each has an id, a script address or inline code, optional script attributes, a consent category, a placement, and conditions."
      ),
    platformConditions: z
      .record(z.enum(PLATFORM_IDS), conditionsSchema)
      .default({})
      .describe(
        'Where a platform tag runs, by tag: gtm, ga4, meta-pixel, tiktok-pixel, linkedin-insight, or amplitude. For example {"meta-pixel": {"include": {"paths": ["/landing/*"]}}}. A tag with no entry runs on every page.'
      ),
    liveHosts: z
      .array(hostPattern)
      .default([])
      .describe(
        "Hosts where tags run, one per line, such as www.example.com. Leave it empty to run on every host except the editor's previews and drafts."
      ),
    runOnPreview: z
      .boolean()
      .default(false)
      .describe(
        "Run tags on the editor's previews and drafts, so they can be tried before the site is live. Off keeps preview visits out of your analytics."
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

const PLACE: Record<Placement, string> = {
  head: "document.head.appendChild(s);",
  "body-open": "var b=document.body||document.head;b.insertBefore(s,b.firstChild);",
  "body-end": "(document.body||document.head).appendChild(s);"
};

function loadScript(src: string, extra = "", place: Placement = "head"): string {
  return `var s=document.createElement("script");s.async=true;s.src=${src};${extra}${PLACE[place]}`;
}

type Platform = {
  key:
    | "gtmContainerId"
    | "ga4MeasurementId"
    | "metaPixelId"
    | "tiktokPixelId"
    | "linkedinPartnerId"
    | "amplitudeApiKey";
  id: (typeof PLATFORM_IDS)[number];
  consent: ConsentCategory;
  code(value: string): string;
  /** What a browser without scripts gets in place of the tag. The id is checked by shape, so it is safe in an attribute. */
  noscript?(id: string): string;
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
      )}`,
    noscript: (id) =>
      `<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=${id}" height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>`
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
      )}}window.fbq("init",${q(id)});window.fbq("track","PageView");`,
    noscript: (id) =>
      `<noscript><img height="1" width="1" style="display:none" alt="" src="https://www.facebook.com/tr?id=${id}&amp;ev=PageView&amp;noscript=1"></noscript>`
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
  if (tag.src) return loadScript(q(tag.src), attrs, tag.placement);
  return `var s=document.createElement("script");${attrs}s.text=${q(tag.inline ?? "")};${PLACE[tag.placement]}`;
}

const EVERYWHERE: Conditions = conditionsSchema.parse({});

type Entry = {
  /** The module id, so the loader's id for it is `tags/{id}`. */
  id: string;
  consent: ConsentCategory;
  when: "load" | "idle";
  order: number;
  conditions: Conditions;
  code: string;
  noscript?: string;
};

/** The tags a site has on, with what each needs to run, in the order they load: by consent category, then by their order. */
function entries(settings: Settings): Entry[] {
  const list: Entry[] = [];
  for (const [position, platform] of PLATFORMS.entries()) {
    const value = settings[platform.key];
    if (!value) continue;
    list.push({
      id: platform.id,
      consent: platform.consent,
      when: "load",
      order: position,
      conditions: settings.platformConditions[platform.id] ?? EVERYWHERE,
      code: platform.code(value),
      ...(platform.noscript ? { noscript: platform.noscript(value) } : {})
    });
  }
  for (const tag of settings.customTags) {
    if (!tag.enabled) continue;
    list.push({
      id: `custom-${tag.id}`,
      consent: tag.consent,
      when: tag.when,
      order: 100 + tag.order,
      conditions: tag.conditions,
      code: customCode(tag)
    });
  }
  return list.sort(
    (a, b) => CONSENT_RANK[a.consent] - CONSENT_RANK[b.consent] || a.order - b.order
  );
}

function hostOf(origin: string | undefined): string | null {
  try {
    return origin ? new URL(origin).hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * Where tags may run at all. The app's own host serves the editor's previews
 * and drafts, so it is left out unless the site opts in. `liveHosts` limits
 * tags to the hosts it names.
 */
function environmentRule(settings: Settings, site: SiteInfo): HostRule | null {
  const app = hostOf(site.appOrigin);
  const live = settings.liveHosts.map((host) => host.toLowerCase());
  if (settings.runOnPreview) {
    return live.length > 0 ? { in: app ? [...live, app] : live } : null;
  }
  if (!app && live.length === 0) return null;
  return { ...(app ? { out: [app] } : {}), ...(live.length > 0 ? { in: live } : {}) };
}

/** The tags a site has set, in the order they load. The consent platform's adapter comes first, so a choice the visitor made earlier reaches the tags before any of them starts. */
export function tagModules(settings: Settings, site: SiteInfo = {}): ClientModule[] {
  const environment = environmentRule(settings, site);
  const modules: ClientModule[] = [];
  const adapter = settings.consentPlatform
    ? getConsentAdapter(settings.consentPlatform)
    : undefined;
  if (adapter) {
    modules.push({
      id: "consent-platform",
      source: adapterModuleSource(adapter),
      consent: "necessary",
      when: "load"
    });
  }
  for (const entry of entries(settings)) {
    const hosts = [environment, hostRule(entry.conditions)].filter(
      (rule): rule is HostRule => rule !== null
    );
    modules.push({
      id: entry.id,
      source: moduleSource(entry.code),
      consent: entry.consent,
      when: entry.when,
      ...(hosts.length > 0 ? { hosts } : {}),
      ...(hasPageConditions(entry.conditions) ? { scoped: true } : {})
    });
  }
  return modules;
}

const CONSENT_MODE_ATTR = 'data-flagstage-tags="consent-mode"';

/**
 * What a page needs from the tags on it, written by the build. Google Consent
 * Mode comes first in the head, ahead of every script the page has, and the
 * loader is added after all of this. A tag whose conditions depend on the page
 * is listed in a meta tag when this page is one it is for, and the loader
 * leaves it off every other page. The `noscript` fallbacks of the platforms
 * that have one go at the start of the body.
 */
function transformPage(
  html: string,
  page: { path: string; url: string },
  settings: Settings
): string {
  const list = entries(settings);
  if (list.length === 0 && !settings.consentPlatform) return html;
  let out = html;
  if (settings.googleConsentMode) {
    const script = `<script ${CONSENT_MODE_ATTR}>${googleConsentModeSource(settings.consentMode === "opt-out")}</script>`;
    out = insertAtHeadStart(out, script) ?? insertIntoDocument(out, script);
  }
  const scoped = list.filter((entry) => hasPageConditions(entry.conditions));
  const info =
    scoped.length > 0 || list.some((entry) => entry.noscript)
      ? pageInfo(page.url, extractPageFacts(page.path, html))
      : null;
  if (info && scoped.length > 0) {
    const here = scoped.filter((entry) => pageMatches(entry.conditions, info));
    if (here.length > 0) {
      const meta = `<meta name="${SCOPE_META}" content="${here.map((entry) => `tags/${entry.id}`).join(" ")}">`;
      out = insertIntoHead(out, meta) ?? insertIntoDocument(out, meta);
    }
  }
  if (info && settings.consentMode === "opt-out" && settings.liveHosts.length === 0) {
    const fallbacks = list
      .filter(
        (entry) =>
          entry.noscript !== undefined &&
          !hasHostConditions(entry.conditions) &&
          pageMatches(entry.conditions, info)
      )
      .map((entry) => entry.noscript);
    if (fallbacks.length > 0) {
      const text = fallbacks.join("\n");
      out = insertAtBodyStart(out, text) ?? insertIntoDocument(out, text);
    }
  }
  return out;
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
  version: "2",
  settings: settingsSchema,
  hooks: {
    adminPage: {
      description:
        "Paste a platform id to add its tag. Analytics and marketing tags wait for the visitor's consent."
    },
    client: ({ settings, site }) => tagModules(settings as Settings, site),
    transform: (html, page, { settings }) => transformPage(html, page, settings as Settings),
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
          "- Analytics and marketing tags run only after the visitor agrees. Do not add a tag to the necessary category unless the site owner says it is needed to run the site.",
          "- Scripts found when a site was imported are custom tags that start off. Do not turn one on until the site owner has reviewed it.",
          "- A custom tag can be limited to some pages with conditions, and tags do not run on the editor's previews unless the site opts in."
        ].join("\n")
      }
    ]
  }
});
