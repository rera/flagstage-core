import type { PageFetch } from "../../types";
import type {
  ContentType,
  ContentTypeField,
  Entry,
  Link,
  RichTextDocument,
  RichTextNode
} from "../types";
import { dateText } from "../template";
import { createPublicSite, type PublicSiteOptions } from "./public-site";
import {
  buildSpace,
  FIXTURE_ENV,
  FIXTURE_SITE,
  FIXTURE_SPACE,
  slugify,
  type FixtureSpace,
  type SpaceOptions
} from "./space";

/**
 * Fixtures for the page template groups: articles and hubs, section pages and
 * a home page, events and series pages, and long landings. They extend the base
 * fixture space with the content types those pages need and add a stand-in
 * published front end for each. The markup is the fixture author's own, with
 * its own class names and one inline stylesheet, so a template derived from it
 * can be compared with the source by eye. Nothing was read from Contentful.
 */

const DEFAULT_LOCALE = "en-US";
const T0 = Date.UTC(2026, 10, 20, 15, 0, 0);
const DAY = 86_400_000;

const en = <T>(value: T): Record<string, T> => ({ [DEFAULT_LOCALE]: value });
const link = (linkType: "Entry" | "Asset", id: string): Link => ({
  sys: { type: "Link", linkType, id }
});
const iso = (ms: number) => new Date(ms).toISOString();

function field(
  id: string,
  type: ContentTypeField["type"],
  extra: Partial<ContentTypeField> = {}
): ContentTypeField {
  return { id, name: id, type, required: false, localized: false, ...extra };
}
const entryLink = (id: string, ...targets: string[]): ContentTypeField =>
  field(id, "Link", {
    linkType: "Entry",
    ...(targets.length ? { validations: [{ linkContentType: targets }] } : {})
  });
const assetLink = (id: string): ContentTypeField => field(id, "Link", { linkType: "Asset" });
const entryList = (id: string, ...targets: string[]): ContentTypeField =>
  field(id, "Array", {
    items: {
      type: "Link",
      linkType: "Entry",
      ...(targets.length ? { validations: [{ linkContentType: targets }] } : {})
    }
  });
function type(id: string, displayField: string, fields: ContentTypeField[]): ContentType {
  return {
    sys: { id, type: "ContentType" },
    name: id.charAt(0).toUpperCase() + id.slice(1),
    displayField,
    fields
  };
}

const GROUP_TYPES: ContentType[] = [
  type("article", "title", [
    field("title", "Symbol", { required: true }),
    field("slug", "Symbol", { required: true }),
    field("summary", "Text"),
    field("publishDate", "Date"),
    entryLink("author", "person"),
    assetLink("image"),
    field("heroCaption", "Text"),
    field("heroVideo", "Object"),
    field("section", "Symbol"),
    field("body", "RichText"),
    entryList("tags", "tag"),
    entryList("related", "article"),
    entryList("recommended", "article")
  ]),
  type("hub", "title", [
    field("title", "Symbol", { required: true }),
    field("slug", "Symbol", { required: true }),
    field("intro", "Text"),
    assetLink("image"),
    entryLink("leadStory", "article"),
    entryList("curated", "article")
  ]),
  type("sectionPage", "title", [
    field("title", "Symbol", { required: true }),
    field("slug", "Symbol", { required: true }),
    field("summary", "Text"),
    assetLink("image"),
    entryLink("subNav", "subNav"),
    entryLink("quickLinks", "quickLinks"),
    entryList("sections", "basicCta", "testimonial", "accordion", "sectionCards", "sectionTabs")
  ]),
  type("home", "title", [
    field("title", "Symbol", { required: true }),
    field("heroHeadline", "Symbol"),
    field("heroBody", "Text"),
    assetLink("heroImage"),
    entryList("strips", "strip"),
    entryList("collections", "collectionBlock")
  ]),
  type("strip", "title", [field("title", "Symbol"), entryList("items", "article")]),
  type("collectionBlock", "title", [
    field("title", "Symbol"),
    field("collection", "Symbol"),
    field("limit", "Integer")
  ]),
  type("subNav", "title", [field("title", "Symbol"), field("links", "Object")]),
  type("eventPage", "title", [
    field("title", "Symbol", { required: true }),
    field("slug", "Symbol", { required: true }),
    field("summary", "Text"),
    field("startDate", "Date"),
    field("endDate", "Date"),
    field("venue", "Symbol"),
    assetLink("image"),
    entryLink("series", "seriesPage"),
    entryList("relatedStories", "article"),
    entryList("partners", "partnerCard"),
    field("results", "Symbol")
  ]),
  type("seriesPage", "title", [
    field("title", "Symbol", { required: true }),
    field("slug", "Symbol", { required: true }),
    field("summary", "Text"),
    assetLink("image"),
    entryList("relatedStories", "article"),
    entryList("partners", "partnerCard")
  ]),
  type("partnerCard", "name", [
    field("name", "Symbol"),
    field("blurb", "Text"),
    assetLink("logo"),
    field("externalLink", "Symbol"),
    field("linkText", "Symbol")
  ]),
  type("longPage", "title", [
    field("title", "Symbol", { required: true }),
    field("slug", "Symbol", { required: true }),
    field("summary", "Text"),
    assetLink("image"),
    entryList("sections", "timelineBlock", "accordion", "leadForm", "basicCta")
  ]),
  type("timelineBlock", "title", [field("title", "Symbol"), field("steps", "Object")]),
  type("leadForm", "title", [
    field("title", "Symbol"),
    field("fields", "Object"),
    field("submitText", "Symbol")
  ]),
  type("partnerLanding", "title", [
    field("title", "Symbol", { required: true }),
    field("slug", "Symbol", { required: true }),
    field("summary", "Text"),
    assetLink("image"),
    entryLink("promo", "basicCta"),
    entryList("partners", "partnerCard")
  ])
];

export const GROUP_CONTENT_TYPES = {
  article: { urlPattern: "/articles/{slug}" },
  hub: { urlPattern: "/hubs/{slug}" },
  sectionPage: { urlPattern: "/sections/{slug}" },
  home: { urlPattern: "/", role: "page" },
  eventPage: { urlPattern: "/events/{slug}" },
  seriesPage: { urlPattern: "/series/{slug}" },
  longPage: { urlPattern: "/long/{slug}" },
  partnerLanding: { urlPattern: "/partners/{slug}" }
} as const;

export type TemplateGroup = {
  id: "articles" | "sections" | "events" | "long-form";
  title: string;
  /** Public paths of the pages sampled for the group, one per template. */
  samples: string[];
};

export const TEMPLATE_GROUPS: TemplateGroup[] = [
  {
    id: "articles",
    title: "Articles and stories",
    samples: ["/articles/the-seed-starting-routine", "/hubs/news"]
  },
  {
    id: "sections",
    title: "Landing and custom pages",
    samples: ["/sections/partners-overview", "/"]
  },
  {
    id: "events",
    title: "Events and live",
    samples: ["/events/summer-open", "/series/regional-series"]
  },
  {
    id: "long-form",
    title: "Long-form landings",
    samples: ["/long/venture-fund", "/partners/garden-industry"]
  }
];

const ARTICLES: Array<[string, string, string, string]> = [
  [
    "the-seed-starting-routine",
    "The seed-starting routine every beginner needs",
    "A ten-minute routine to build a reliable start.",
    "Instruction"
  ],
  [
    "reading-soil",
    "How to read soil like a head gardener",
    "Three habits that save time on every planting.",
    "Instruction"
  ],
  [
    "winter-demo-days",
    "Equipment notes from the winter demo days",
    "Spades, shears and trowels from the demo tent.",
    "Equipment"
  ],
  [
    "junior-numbers",
    "Junior gardening numbers keep climbing",
    "Participation among members under 18 grew for a fourth year.",
    "News"
  ],
  [
    "event-volunteers",
    "Event volunteers get ready",
    "Hundreds of volunteers start training in the new year.",
    "News"
  ],
  [
    "garden-of-the-month",
    "Garden of the month: Pinecrest Old Garden",
    "Why the terraced layout still sets the standard.",
    "Gardens"
  ]
];

const text = (value: string, marks: string[] = []): RichTextNode => ({
  nodeType: "text",
  value,
  marks: marks.map((markType) => ({ type: markType })),
  data: {}
});
const block = (nodeType: string, ...content: RichTextNode[]): RichTextNode => ({
  nodeType,
  data: {},
  content
});
const p = (...content: Array<string | RichTextNode>): RichTextNode =>
  block("paragraph", ...content.map((item) => (typeof item === "string" ? text(item) : item)));
const embed = (nodeType: string, linkType: "Entry" | "Asset", id: string): RichTextNode => ({
  nodeType,
  data: { target: link(linkType, id) },
  content: nodeType.includes("inline") ? [text("")] : []
});
const doc = (...content: RichTextNode[]): RichTextDocument => ({
  nodeType: "document",
  data: {},
  content
});

/** Every embedded entry type a story body can carry in this fixture space. */
const EMBED_IDS = [
  "quote1",
  "table1",
  "social1",
  "specialistPromo1",
  "cardA",
  "faq1",
  "promoStory"
];

function articleBody(index: number, summary: string): RichTextDocument {
  const embeds = EMBED_IDS.filter((_, at) => index === 1 || (index + at) % 3 === 0).map((id) =>
    embed("embedded-entry-block", "Entry", id)
  );
  return doc(
    p(`${summary} `, text("Here is the full report.", ["bold"])),
    block("heading-2", text("What to know")),
    p(
      "Start with the basics. ",
      text("Keep it simple", ["italic"]),
      " and ",
      {
        nodeType: "hyperlink",
        data: { uri: "https://www.example.org/guide" },
        content: [text("read the guide")]
      },
      " before the next season."
    ),
    embed("embedded-asset-block", "Asset", `asset00${(index % 3) + 1}`),
    block(
      "unordered-list",
      block("list-item", p("Choose one target and commit to it.")),
      block("list-item", p("Repeat the drill until it feels dull."))
    ),
    ...embeds,
    block("blockquote", p("Every step is a decision. Make the next one count.")),
    p("Related coverage: ", embed("embedded-entry-inline", "Entry", `art${(index % 6) + 1}`))
  );
}

export function buildGroupSpace(options: SpaceOptions = {}): FixtureSpace {
  const base = buildSpace({ stories: 6, ...options });
  const entries = [...base.entries];
  const add = (
    id: string,
    contentType: string,
    fields: Record<string, Record<string, unknown>>,
    createdAt = iso(T0 - 200 * DAY)
  ) => {
    entries.push({
      sys: {
        id,
        type: "Entry",
        contentType: { sys: { type: "Link", linkType: "ContentType", id: contentType } },
        space: { sys: { type: "Link", linkType: "Space", id: FIXTURE_SPACE } },
        environment: { sys: { type: "Link", linkType: "Environment", id: FIXTURE_ENV } },
        revision: 1,
        createdAt,
        updatedAt: createdAt
      },
      fields
    } as Entry);
  };

  ARTICLES.forEach(([slug, title, summary, section], at) => {
    const index = at + 1;
    const others = ARTICLES.map((_, other) => `art${other + 1}`).filter(
      (id) => id !== `art${index}`
    );
    add(
      `art${index}`,
      "article",
      {
        title: en(title),
        slug: en(slug),
        summary: en(summary),
        publishDate: en(iso(T0 - index * DAY)),
        author: en(link("Entry", `person${(at % 3) + 1}`)),
        image: en(link("Asset", `asset00${(at % 3) + 1}`)),
        heroCaption: en(`${title}. Photo: Acme Gardens.`),
        ...(index === 3 ? { heroVideo: en({ provider: "youtube", id: "yt0003" }) } : {}),
        section: en(section),
        body: en(articleBody(index, summary)),
        tags: en([link("Entry", `tag${(at % 6) + 1}`), link("Entry", `tag${((at + 1) % 6) + 1}`)]),
        ...(index % 3 !== 0
          ? { related: en(others.slice(0, 2).map((id) => link("Entry", id))) }
          : {}),
        recommended: en(others.slice(2, 5).map((id) => link("Entry", id)))
      },
      iso(T0 - index * DAY)
    );
  });

  add("hub1", "hub", {
    title: en("News"),
    slug: en("news"),
    intro: en("The latest from the garden."),
    image: en(link("Asset", "asset001")),
    leadStory: en(link("Entry", "art1")),
    curated: en(["art2", "art3", "art4"].map((id) => link("Entry", id)))
  });
  add("hub2", "hub", {
    title: en("Instruction"),
    slug: en("instruction"),
    intro: en("Lessons and routines from mentors."),
    image: en(link("Asset", "asset002")),
    leadStory: en(link("Entry", "art2")),
    curated: en(["art1", "art5", "art6"].map((id) => link("Entry", id)))
  });

  add("subNav1", "subNav", {
    title: en("In this section"),
    links: en([
      { label: "Overview", href: "/sections/partners-overview" },
      { label: "Programs", href: "/sections/programs" },
      { label: "Contact", href: "/about/contact-us" }
    ])
  });
  add("faq1", "accordion", {
    title: en("Frequently asked questions"),
    items: en([
      { q: "Who can partner?", a: "Any garden brand." },
      { q: "How long is a partnership?", a: "Most run for three years." },
      { q: "Is there a fee?", a: "Fees depend on the program." }
    ])
  });
  add("tabs2", "sectionTabs", {
    title: en("Resources"),
    tabs: en([link("Entry", "cardA"), link("Entry", "cardB")])
  });
  add("quick2", "quickLinks", {
    title: en("Quick links"),
    links: en([
      { label: "Sponsor info", href: "/partner/sponsors" },
      { label: "Media kit", href: "/partner/media" },
      { label: "Contact us", href: "/about/contact-us" }
    ])
  });
  add("sectionPage1", "sectionPage", {
    title: en("Partners overview"),
    slug: en("partners-overview"),
    summary: en("How organizations work with Acme Gardens."),
    image: en(link("Asset", "asset001")),
    subNav: en(link("Entry", "subNav1")),
    quickLinks: en(link("Entry", "quick2")),
    sections: en(
      ["ctaPartner", "testimonial1", "faq1", "cards1", "tabs2"].map((id) => link("Entry", id))
    )
  });
  add("sectionPage2", "sectionPage", {
    title: en("Programs"),
    slug: en("programs"),
    summary: en("Programs for every gardener."),
    image: en(link("Asset", "asset002")),
    subNav: en(link("Entry", "subNav1")),
    quickLinks: en(link("Entry", "quick2")),
    sections: en(["cards1", "ctaPartner", "faq1"].map((id) => link("Entry", id)))
  });
  add("sectionPage3", "sectionPage", {
    title: en("Sponsors"),
    slug: en("sponsors"),
    summary: en("Sponsor information and benefits."),
    image: en(link("Asset", "asset003")),
    subNav: en(link("Entry", "subNav1")),
    sections: en(["testimonial1", "cards1", "tabs2"].map((id) => link("Entry", id)))
  });

  add("strip1", "strip", {
    title: en("Top stories"),
    items: en(["art1", "art2", "art3"].map((id) => link("Entry", id)))
  });
  add("strip2", "strip", {
    title: en("Instruction"),
    items: en(["art4", "art5", "art6"].map((id) => link("Entry", id)))
  });
  add("collection1", "collectionBlock", {
    title: en("Latest news"),
    collection: en("article"),
    limit: en(6)
  });
  add("home1", "home", {
    title: en("Acme Gardens"),
    heroHeadline: en("Grow together"),
    heroBody: en("Stories, events and programs from Acme Gardens."),
    heroImage: en(link("Asset", "asset001")),
    strips: en([link("Entry", "strip1"), link("Entry", "strip2")]),
    collections: en([link("Entry", "collection1")])
  });

  const partners: Array<[string, string, string, string, string]> = [
    [
      "pcard1",
      "Acme Seeds",
      "Tools and seeds for every level.",
      "https://acme.example/seeds",
      "Visit Acme"
    ],
    [
      "pcard2",
      "Acme Bank",
      "Financing for garden facilities.",
      "https://bank.acme.example",
      "Learn more"
    ],
    [
      "pcard3",
      "Rootline Supply",
      "Soil care and equipment.",
      "https://rootline.example",
      "See products"
    ]
  ];
  partners.forEach(([id, name, blurb, href, label], at) => {
    add(id, "partnerCard", {
      name: en(name),
      blurb: en(blurb),
      logo: en(link("Asset", `asset00${at + 4}`)),
      externalLink: en(href),
      linkText: en(label)
    });
  });

  add("series1", "seriesPage", {
    title: en("Regional Series"),
    slug: en("regional-series"),
    summary: en("Competitive gardening at the highest level."),
    image: en(link("Asset", "asset002")),
    relatedStories: en(["art1", "art4"].map((id) => link("Entry", id))),
    partners: en(["pcard1", "pcard2"].map((id) => link("Entry", id)))
  });
  add("series2", "seriesPage", {
    title: en("Veterans Series"),
    slug: en("veterans-series"),
    summary: en("Veterans of the hobby, back in the field."),
    image: en(link("Asset", "asset003")),
    relatedStories: en(["art2", "art5"].map((id) => link("Entry", id))),
    partners: en(["pcard3"].map((id) => link("Entry", id)))
  });
  const events: Array<[string, string, string, string]> = [
    ["ev1", "summer-open", "Summer Open", "Lakeside Garden Club"],
    ["ev2", "autumn-classic", "Autumn Classic", "Pinecrest Resort"],
    ["ev3", "winter-cup", "Winter Cup", "Baywood Club"]
  ];
  events.forEach(([id, slug, title, venue], at) => {
    add(id, "eventPage", {
      title: en(title),
      slug: en(slug),
      summary: en(`${title} brings the series to ${venue}.`),
      startDate: en(iso(T0 + (at + 10) * DAY)),
      endDate: en(iso(T0 + (at + 13) * DAY)),
      venue: en(venue),
      image: en(link("Asset", `asset00${at + 1}`)),
      series: en(link("Entry", at % 2 === 0 ? "series1" : "series2")),
      relatedStories: en([`art${at + 1}`, `art${at + 3}`].map((entryId) => link("Entry", entryId))),
      partners: en(
        (at % 2 === 0 ? ["pcard1", "pcard2"] : ["pcard3"]).map((entryId) => link("Entry", entryId))
      ),
      results: en(slug)
    });
  });

  add("timeline1", "timelineBlock", {
    title: en("How the fund works"),
    steps: en([
      { year: "2024", title: "Founding", text: "The fund opens to its first partners." },
      { year: "2025", title: "First investments", text: "Three facility projects are funded." },
      { year: "2026", title: "Expansion", text: "Programs reach every region." }
    ])
  });
  add("leadForm1", "leadForm", {
    title: en("Talk to us"),
    fields: en([
      { name: "name", label: "Your name", type: "text", required: "true" },
      { name: "email", label: "Email", type: "email", required: "true" },
      { name: "message", label: "How can we help?", type: "textarea" }
    ]),
    submitText: en("Send message")
  });
  add("longPage1", "longPage", {
    title: en("Garden Venture Fund"),
    slug: en("venture-fund"),
    summary: en("A fund that backs the businesses growing gardening."),
    image: en(link("Asset", "asset001")),
    sections: en(["timeline1", "faq1", "leadForm1", "ctaPartner"].map((id) => link("Entry", id)))
  });
  add("longPage2", "longPage", {
    title: en("Facility grants"),
    slug: en("facility-grants"),
    summary: en("Grants for clubs and municipal gardens."),
    image: en(link("Asset", "asset002")),
    sections: en(["timeline1", "leadForm1"].map((id) => link("Entry", id)))
  });
  add("longPage3", "longPage", {
    title: en("Junior programs"),
    slug: en("junior-programs"),
    summary: en("Getting young gardeners started."),
    image: en(link("Asset", "asset003")),
    sections: en(["faq1", "timeline1", "ctaPartner"].map((id) => link("Entry", id)))
  });
  add("pl1", "partnerLanding", {
    title: en("Garden industry partners"),
    slug: en("garden-industry"),
    summary: en("Work with the region's largest gardening organization."),
    image: en(link("Asset", "asset001")),
    promo: en(link("Entry", "ctaPartner")),
    partners: en(["pcard1", "pcard2", "pcard3"].map((id) => link("Entry", id)))
  });
  add("pl2", "partnerLanding", {
    title: en("Soil and equipment partners"),
    slug: en("soil-equipment"),
    summary: en("Suppliers who keep gardens in shape."),
    image: en(link("Asset", "asset002")),
    promo: en(link("Entry", "ctaPartner")),
    partners: en(["pcard3", "pcard1"].map((id) => link("Entry", id)))
  });
  add("pl3", "partnerLanding", {
    title: en("Financial partners"),
    slug: en("financial"),
    summary: en("Banks and lenders who finance gardens."),
    image: en(link("Asset", "asset003")),
    promo: en(link("Entry", "ctaPartner")),
    partners: en(["pcard2", "pcard3"].map((id) => link("Entry", id)))
  });

  return {
    locales: base.locales,
    contentTypes: [...base.contentTypes, ...GROUP_TYPES],
    entries,
    assets: base.assets
  };
}

function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const STYLE = `<style>
*{box-sizing:border-box}body{margin:0;font:16px/1.5 Georgia,serif;color:#1b2a1f;background:#fff}
a{color:#0b5d3b}.site-header{background:#0b3d2a;color:#fff;padding:12px 24px}
.site-header a{color:#fff;margin-right:16px;text-decoration:none}
main{max-width:960px;margin:0 auto;padding:24px}
h1{font-size:36px;line-height:1.15;margin:8px 0}h2{font-size:24px;margin:24px 0 8px}
.eyebrow{text-transform:uppercase;letter-spacing:.08em;font:700 12px sans-serif;margin:0}
.dek,.intro{font-size:20px;color:#44574a}
.byline{font:14px sans-serif;color:#44574a}
figure{margin:16px 0}img{max-width:100%;height:auto;display:block}
.hero-img{width:100%;height:320px;object-fit:cover;background:#cfd8cf}
.body{max-width:680px}.author-box{display:flex;gap:16px;border-top:1px solid #cfd8cf;margin-top:24px;padding-top:16px}
.author-box img{width:64px;height:64px;border-radius:50%;object-fit:cover}
.tags{list-style:none;padding:0;display:flex;gap:8px}.tags a{background:#e8f0e8;border-radius:12px;padding:2px 10px;font:13px sans-serif;text-decoration:none}
.related,.recommended{border-top:1px solid #cfd8cf;margin-top:24px}
.lead{background:#f1f5f1;padding:16px;border-radius:6px}.lead a{text-decoration:none;color:inherit}
.latest li,.curated li,.related li{margin:6px 0}
.pager{font:14px sans-serif;display:flex;gap:12px;margin-top:16px}
.sx{margin:24px 0;padding:20px;border-radius:6px}.sx-cta{background:#0b3d2a;color:#fff;display:flex;justify-content:space-between;align-items:center;gap:16px}
.sx-btn{background:#f2c200;color:#1b2a1f;padding:10px 18px;border-radius:4px;text-decoration:none;font:700 14px sans-serif}
.sx-quote{background:#f1f5f1;border-left:6px solid #0b5d3b}.sx-quote img{width:48px;height:48px;border-radius:50%;display:inline-block;vertical-align:middle}
.sx-faq{border:1px solid #cfd8cf}.sx-faq__item{border-top:1px solid #e1e8e1;padding:8px 0}
.sx-cards__grid{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}
.sx-card{border:1px solid #cfd8cf;padding:12px;border-radius:6px}.sx-card img{height:96px;width:100%;object-fit:cover}
.sx-tabs{border:1px solid #cfd8cf}.sx-tabs__nav{list-style:none;padding:0;display:flex;gap:12px}
.sx-links{list-style:none;padding:0;display:flex;gap:16px;font:14px sans-serif}
.sx-timeline{border-left:3px solid #0b5d3b;padding-left:20px}.sx-timeline__step{margin:12px 0}
.sx-timeline__year{font:700 14px sans-serif;color:#0b5d3b}
.sx-form{background:#f1f5f1}.sx-form label{display:block;margin:8px 0;font:14px sans-serif}
.sx-form input,.sx-form textarea{display:block;width:100%;padding:6px}
.strip{margin:24px 0}.strip__row{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}
.strip__item{border:1px solid #cfd8cf;padding:12px;border-radius:6px}
.partners{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}.partner{border:1px solid #cfd8cf;padding:12px;border-radius:6px}
.partner img{height:64px;object-fit:contain}
.results{width:100%;height:160px;border:1px solid #cfd8cf;background:#fafafa}
.facts{display:flex;gap:24px;font:14px sans-serif;margin:8px 0}
.site-footer{border-top:1px solid #cfd8cf;padding:16px 24px;font:14px sans-serif}
</style>`;

export type GroupSiteOptions = PublicSiteOptions;

export function createGroupSite(space: FixtureSpace, options: GroupSiteOptions = {}) {
  const base = createPublicSite(space, options);
  const origin = options.origin ?? FIXTURE_SITE;
  const entries = new Map(space.entries.map((entry) => [entry.sys.id, entry]));
  const assets = new Map(space.assets.map((asset) => [asset.sys.id, asset]));

  const value = <T = unknown>(entry: Entry | undefined, id: string): T | undefined => {
    const byLocale = entry?.fields[id];
    if (!byLocale) return undefined;
    return (byLocale[DEFAULT_LOCALE] ?? Object.values(byLocale)[0]) as T | undefined;
  };
  const str = (entry: Entry | undefined, id: string) => value<string>(entry, id) ?? "";
  const ref = (entry: Entry | undefined, id: string): Entry | undefined =>
    entries.get(value<Link>(entry, id)?.sys.id ?? "");
  const refs = (entry: Entry | undefined, id: string): Entry[] =>
    (value<Link[]>(entry, id) ?? []).flatMap((item) => entries.get(item.sys.id) ?? []);
  const image = (entry: Entry | undefined, id: string, width = 1200) => {
    const asset = assets.get(value<Link>(entry, id)?.sys.id ?? "");
    const file = (asset?.fields.file?.[DEFAULT_LOCALE] ?? { url: "" }) as { url: string };
    return file.url
      ? `${file.url.startsWith("//") ? "https:" : ""}${file.url}?w=${width}&fm=jpg`
      : "";
  };
  const alt = (entry: Entry | undefined, id: string) =>
    assets.get(value<Link>(entry, id)?.sys.id ?? "")?.fields.description?.[DEFAULT_LOCALE] ?? "";
  const pathOf: Record<string, (entry: Entry) => string> = {
    article: (entry) => `/articles/${str(entry, "slug")}`,
    hub: (entry) => `/hubs/${str(entry, "slug")}`,
    sectionPage: (entry) => `/sections/${str(entry, "slug")}`,
    eventPage: (entry) => `/events/${str(entry, "slug")}`,
    seriesPage: (entry) => `/series/${str(entry, "slug")}`,
    longPage: (entry) => `/long/${str(entry, "slug")}`,
    partnerLanding: (entry) => `/partners/${str(entry, "slug")}`
  };
  const hrefOf = (entry: Entry) => pathOf[entry.sys.contentType?.sys.id ?? ""]?.(entry) ?? "#";

  const shell = (title: string, head: string, inner: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} | Acme Gardens</title>
${STYLE}
${head}
</head>
<body>
<header class="site-header"><nav><a href="/">Home</a><a href="/hubs/news">News</a><a href="/events/summer-open">Events</a><a href="/sections/partners-overview">Partners</a></nav></header>
<main>
${inner}
</main>
<footer class="site-footer"><p>Copyright Acme Gardens</p></footer>
</body>
</html>
`;

  const richText = (node: RichTextNode): string => {
    const kids = (node.content ?? []).map(richText).join("");
    switch (node.nodeType) {
      case "text": {
        const marks = (node.marks ?? []).map((mark) => mark.type);
        let out = esc(node.value ?? "");
        if (marks.includes("bold")) out = `<strong>${out}</strong>`;
        if (marks.includes("italic")) out = `<em>${out}</em>`;
        return out;
      }
      case "paragraph":
        return `<p>${kids}</p>`;
      case "heading-2":
        return `<h2>${kids}</h2>`;
      case "unordered-list":
        return `<ul>${kids}</ul>`;
      case "list-item":
        return `<li>${kids}</li>`;
      case "blockquote":
        return `<blockquote>${kids}</blockquote>`;
      case "hyperlink":
        return `<a href="${esc(String(node.data?.uri ?? "#"))}">${kids}</a>`;
      case "entry-hyperlink":
        return `<a href="#">${kids}</a>`;
      case "embedded-asset-block": {
        const id = (node.data?.target as Link | undefined)?.sys.id ?? "";
        const asset = assets.get(id);
        const file = (asset?.fields.file?.[DEFAULT_LOCALE] ?? { url: "" }) as { url: string };
        const description = asset?.fields.description?.[DEFAULT_LOCALE] ?? "";
        return `<figure><img src="https:${file.url}?w=800" alt="${esc(description)}" width="1600" height="900" loading="lazy"></figure>`;
      }
      case "embedded-entry-inline": {
        const target = entries.get((node.data?.target as Link | undefined)?.sys.id ?? "");
        return `<a href="${target ? hrefOf(target) : "#"}">${esc(str(target, "title"))}</a>`;
      }
      case "embedded-entry-block": {
        const target = entries.get((node.data?.target as Link | undefined)?.sys.id ?? "");
        const kind = target?.sys.contentType?.sys.id;
        if (!target) return "";
        if (kind === "pullQuote") {
          return `<blockquote><p>${esc(str(target, "quote"))}</p><footer>${esc(str(target, "attribution"))}</footer></blockquote>`;
        }
        if (kind === "table") {
          const rows = value<{ tableData: string[][] }>(target, "tableData")?.tableData ?? [];
          const [head = [], ...rest] = rows;
          return `<table><thead><tr>${head.map((cell) => `<th>${esc(cell)}</th>`).join("")}</tr></thead><tbody>${rest
            .map((row) => `<tr>${row.map((cell) => `<td>${esc(cell)}</td>`).join("")}</tr>`)
            .join("")}</tbody></table>`;
        }
        if (kind === "accordion") return sectionHtml(target);
        if (kind === "card") {
          return `<aside class="cf-card"><h3>${esc(str(target, "title"))}</h3><p>${esc(str(target, "description"))}</p><p><a href="${esc(str(target, "externalLink"))}">${esc(str(target, "linkText"))}</a></p></aside>`;
        }
        if (kind === "contentPromoBlock") {
          return `<aside class="cf-card"><h3>${esc(str(target, "headline"))}</h3><p>${esc(str(target, "subtitle"))}</p><p><a href="${esc(str(target, "externalLink"))}">${esc(str(target, "linkText"))}</a></p></aside>`;
        }
        return "<div></div>";
      }
      default:
        return kids;
    }
  };

  const articleCard = (entry: Entry) =>
    `<li><a href="${hrefOf(entry)}">${esc(str(entry, "title"))}</a></li>`;

  const articlePage = (entry: Entry): string => {
    const title = str(entry, "title");
    const summary = str(entry, "summary");
    const date = str(entry, "publishDate");
    const author = ref(entry, "author");
    const video = value<{ provider: string; id: string }>(entry, "heroVideo");
    const related = refs(entry, "related");
    const recommended = refs(entry, "recommended");
    const body = value<RichTextNode>(entry, "body");
    const section = str(entry, "section");
    const ld = JSON.stringify({
      "@context": "https://schema.org",
      "@type": "NewsArticle",
      headline: title,
      description: summary,
      datePublished: date,
      author: { "@type": "Person", name: str(author, "name") },
      image: image(entry, "image")
    });
    return shell(
      title,
      `<meta name="description" content="${esc(summary)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:image" content="${image(entry, "image")}">
<script type="application/ld+json">${ld}</script>`,
      `<article class="article">
<p class="eyebrow"><a href="/topics/${slugify(section)}">${esc(section)}</a></p>
<h1>${esc(title)}</h1>
<p class="dek">${esc(summary)}</p>
<p class="byline">By <a href="/authors/${author?.sys.id ?? ""}">${esc(str(author, "name"))}</a>, ${esc(str(author, "position"))} <time datetime="${date}">${dateText(date, "long")}</time></p>
<figure><img class="hero-img" src="${image(entry, "image")}" alt="${esc(alt(entry, "image"))}"><figcaption>${esc(str(entry, "heroCaption"))}</figcaption></figure>
${video ? `<iframe class="hero-video" src="https://www.youtube.com/embed/${video.id}" title="Video"></iframe>` : ""}
<div class="body">
${body ? (body.content ?? []).map(richText).join("\n") : ""}
</div>
<aside class="author-box"><img src="${image(author, "image", 200)}" alt="${esc(alt(author, "image"))}"><div><h2>${esc(str(author, "name"))}</h2><p>${esc(str(author, "position"))}, ${esc(str(author, "organization"))}</p><p>${esc(str(author, "shortBio"))}</p></div></aside>
<ul class="tags">${refs(entry, "tags")
        .map(
          (tag) =>
            `<li><a href="/tags/${slugify(str(tag, "label"))}">${esc(str(tag, "label"))}</a></li>`
        )
        .join("")}</ul>
</article>
${related.length > 0 ? `<section class="related"><h2>Related stories</h2><ul>${related.map(articleCard).join("")}</ul></section>` : ""}
<section class="recommended"><h2>Recommended for you</h2><ul>${recommended.map(articleCard).join("")}</ul></section>`
    );
  };

  const articles = space.entries
    .filter((entry) => entry.sys.contentType?.sys.id === "article")
    .sort((left, right) => (str(left, "publishDate") < str(right, "publishDate") ? 1 : -1));

  const hubPage = (entry: Entry): string => {
    const lead = ref(entry, "leadStory");
    const curated = refs(entry, "curated");
    const latest = articles;
    return shell(
      str(entry, "title"),
      `<meta name="description" content="${esc(str(entry, "intro"))}">`,
      `<h1>${esc(str(entry, "title"))}</h1>
<p class="intro">${esc(str(entry, "intro"))}</p>
<section class="lead"><a href="${lead ? hrefOf(lead) : "#"}"><p class="eyebrow">Lead story</p><h2>${esc(str(lead, "title"))}</h2><p>${esc(str(lead, "summary"))}</p></a></section>
<section class="curated"><h2>Editors' picks</h2><ul>${curated.map(articleCard).join("")}</ul></section>
<section class="latest"><h2>Latest</h2><ul>${latest.map(articleCard).join("")}</ul><nav class="pager"><a href="/hubs/${str(entry, "slug")}/page/2/" rel="next">Next</a></nav></section>`
    );
  };

  const stripCard = (item: Entry) =>
    `<div class="strip__item"><a href="${hrefOf(item)}">${esc(str(item, "title"))}</a><p>${esc(str(item, "summary"))}</p></div>`;

  const sectionHtml = (entry: Entry): string => {
    const kind = entry.sys.contentType?.sys.id;
    if (kind === "basicCta") {
      return `<section class="sx sx-cta"><div><h2>${esc(str(entry, "headline"))}</h2><p>${esc(str(entry, "body"))}</p></div><a class="sx-btn" href="${esc(str(entry, "externalLink"))}">${esc(str(entry, "buttonText"))}</a></section>`;
    }
    if (kind === "testimonial") {
      return `<figure class="sx sx-quote"><blockquote>${esc(str(entry, "quote"))}</blockquote><figcaption><img src="${image(entry, "photo", 100)}" alt=""> <strong>${esc(str(entry, "name"))}</strong> <span>${esc(str(entry, "role"))}</span></figcaption></figure>`;
    }
    if (kind === "accordion") {
      const items = value<Array<{ q: string; a: string }>>(entry, "items") ?? [];
      return `<section class="sx sx-faq"><h2>${esc(str(entry, "title"))}</h2>${items
        .map(
          (item) =>
            `<details class="sx-faq__item"><summary>${esc(item.q)}</summary><p>${esc(item.a)}</p></details>`
        )
        .join("")}</section>`;
    }
    if (kind === "timelineBlock") {
      const steps =
        value<Array<{ year: string; title: string; text: string }>>(entry, "steps") ?? [];
      return `<section class="sx sx-timeline"><h2>${esc(str(entry, "title"))}</h2>${steps
        .map(
          (step) =>
            `<div class="sx-timeline__step"><span class="sx-timeline__year">${esc(step.year)}</span> <strong>${esc(step.title)}</strong><p>${esc(step.text)}</p></div>`
        )
        .join("")}</section>`;
    }
    if (kind === "leadForm") {
      const fields =
        value<Array<{ name: string; label: string; type: string }>>(entry, "fields") ?? [];
      return `<section class="sx sx-form"><h2>${esc(str(entry, "title"))}</h2><form action="/contact" method="post">${fields
        .map((item) =>
          item.type === "textarea"
            ? `<label>${esc(item.label)}<textarea name="${item.name}"></textarea></label>`
            : `<label>${esc(item.label)}<input type="${item.type}" name="${item.name}"></label>`
        )
        .join(
          ""
        )}<button class="sx-btn" type="submit">${esc(str(entry, "submitText"))}</button></form></section>`;
    }
    const cards = refs(entry, "cards").length > 0 ? refs(entry, "cards") : refs(entry, "tabs");
    const cardHtml = cards
      .map(
        (card) =>
          `<article class="sx-card"><img src="${image(card, "image", 400)}" alt=""><h3>${esc(str(card, "title"))}</h3><p>${esc(str(card, "description"))}</p><a href="${esc(str(card, "externalLink"))}">${esc(str(card, "linkText"))}</a></article>`
      )
      .join("");
    if (kind === "sectionTabs") {
      return `<section class="sx sx-tabs"><h2>${esc(str(entry, "title"))}</h2><ul class="sx-tabs__nav">${cards
        .map((card) => `<li><a href="#tab-${card.sys.id}">${esc(str(card, "title"))}</a></li>`)
        .join("")}</ul><div class="sx-tabs__panel">${cardHtml}</div></section>`;
    }
    return `<section class="sx sx-cards"><h2>${esc(str(entry, "title"))}</h2><div class="sx-cards__grid">${cardHtml}</div></section>`;
  };

  const sectionPage = (entry: Entry): string => {
    const nav = ref(entry, "subNav");
    const quick = ref(entry, "quickLinks");
    const navLinks = value<Array<{ label: string; href: string }>>(nav, "links") ?? [];
    const quickLinks = value<Array<{ label: string; href: string }>>(quick, "links") ?? [];
    return shell(
      str(entry, "title"),
      `<meta name="description" content="${esc(str(entry, "summary"))}">`,
      `<nav class="sx-links" aria-label="${esc(str(nav, "title"))}">${navLinks.map((item) => `<a href="${esc(item.href)}">${esc(item.label)}</a>`).join("")}</nav>
<h1>${esc(str(entry, "title"))}</h1>
<p class="intro">${esc(str(entry, "summary"))}</p>
<img class="hero-img" src="${image(entry, "image", 1600)}" alt="${esc(alt(entry, "image"))}">
${quickLinks.length > 0 ? `<nav class="sx-links" aria-label="${esc(str(quick, "title"))}">${quickLinks.map((item) => `<a href="${esc(item.href)}">${esc(item.label)}</a>`).join("")}</nav>` : ""}
${refs(entry, "sections").map(sectionHtml).join("\n")}`
    );
  };

  const homePage = (entry: Entry): string =>
    shell(
      str(entry, "title"),
      `<meta name="description" content="${esc(str(entry, "heroBody"))}">`,
      `<h1>${esc(str(entry, "heroHeadline"))}</h1>
<p class="intro">${esc(str(entry, "heroBody"))}</p>
<img class="hero-img" src="${image(entry, "heroImage", 1600)}" alt="${esc(alt(entry, "heroImage"))}">
${refs(entry, "strips")
  .map(
    (strip) =>
      `<section class="strip"><h2>${esc(str(strip, "title"))}</h2><div class="strip__row">${refs(strip, "items").map(stripCard).join("")}</div></section>`
  )
  .join("\n")}
<section class="latest"><h2>Latest news</h2><ul>${articles.slice(0, 6).map(articleCard).join("")}</ul></section>`
    );

  const partnerHtml = (partner: Entry) =>
    `<div class="partner"><img src="${image(partner, "logo", 200)}" alt=""><h3>${esc(str(partner, "name"))}</h3><p>${esc(str(partner, "blurb"))}</p><a href="${esc(str(partner, "externalLink"))}">${esc(str(partner, "linkText"))}</a></div>`;

  const eventPage = (entry: Entry): string => {
    const series = ref(entry, "series");
    const start = str(entry, "startDate");
    const end = str(entry, "endDate");
    return shell(
      str(entry, "title"),
      `<meta name="description" content="${esc(str(entry, "summary"))}">`,
      `<p class="eyebrow"><a href="${series ? hrefOf(series) : "#"}">${esc(str(series, "title"))}</a></p>
<h1>${esc(str(entry, "title"))}</h1>
<p class="dek">${esc(str(entry, "summary"))}</p>
<div class="facts"><span>${esc(str(entry, "venue"))}</span><time datetime="${start}">${dateText(start, "long")}</time><time datetime="${end}">${dateText(end, "long")}</time></div>
<img class="hero-img" src="${image(entry, "image", 1600)}" alt="${esc(alt(entry, "image"))}">
<section><h2>Live results</h2><iframe class="results" src="https://scores.partner.example/embed?event=${str(entry, "results")}" title="Results"></iframe></section>
<section class="related"><h2>Related stories</h2><ul>${refs(entry, "relatedStories").map(articleCard).join("")}</ul></section>
<section><h2>Partners</h2><div class="partners">${refs(entry, "partners").map(partnerHtml).join("")}</div></section>`
    );
  };

  const seriesPage = (entry: Entry): string =>
    shell(
      str(entry, "title"),
      `<meta name="description" content="${esc(str(entry, "summary"))}">`,
      `<h1>${esc(str(entry, "title"))}</h1>
<p class="dek">${esc(str(entry, "summary"))}</p>
<img class="hero-img" src="${image(entry, "image", 1600)}" alt="${esc(alt(entry, "image"))}">
<section class="related"><h2>Related stories</h2><ul>${refs(entry, "relatedStories").map(articleCard).join("")}</ul></section>
<section><h2>Partners</h2><div class="partners">${refs(entry, "partners").map(partnerHtml).join("")}</div></section>`
    );

  const longPage = (entry: Entry): string =>
    shell(
      str(entry, "title"),
      `<meta name="description" content="${esc(str(entry, "summary"))}">`,
      `<h1>${esc(str(entry, "title"))}</h1>
<p class="intro">${esc(str(entry, "summary"))}</p>
<img class="hero-img" src="${image(entry, "image", 1600)}" alt="${esc(alt(entry, "image"))}">
${refs(entry, "sections").map(sectionHtml).join("\n")}`
    );

  const partnerLanding = (entry: Entry): string => {
    const promo = ref(entry, "promo");
    return shell(
      str(entry, "title"),
      `<meta name="description" content="${esc(str(entry, "summary"))}">`,
      `<h1>${esc(str(entry, "title"))}</h1>
<p class="intro">${esc(str(entry, "summary"))}</p>
<img class="hero-img" src="${image(entry, "image", 1600)}" alt="${esc(alt(entry, "image"))}">
${promo ? sectionHtml(promo) : ""}
<section><h2>Our partners</h2><div class="partners">${refs(entry, "partners").map(partnerHtml).join("")}</div></section>`
    );
  };

  const builders: Record<string, (entry: Entry) => string> = {
    article: articlePage,
    hub: hubPage,
    sectionPage,
    home: homePage,
    eventPage,
    seriesPage,
    longPage,
    partnerLanding
  };
  const routes = new Map<string, () => string>();
  for (const entry of space.entries) {
    const kind = entry.sys.contentType?.sys.id ?? "";
    const build = builders[kind];
    if (!build) continue;
    const path = kind === "home" ? "/" : hrefOf(entry);
    routes.set(path, () => build(entry));
  }

  const fetchPage: PageFetch = async (rawUrl) => {
    const url = new URL(rawUrl);
    if (url.origin === origin) {
      const path = url.pathname.replace(/\/+$/, "") || "/";
      const route = routes.get(path);
      if (route) {
        base.requests.push(rawUrl);
        return {
          status: 200,
          body: new TextEncoder().encode(route()),
          contentType: "text/html; charset=utf-8"
        };
      }
    }
    return base.fetchPage(rawUrl);
  };

  return { fetchPage, requests: base.requests, routes };
}
