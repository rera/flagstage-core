import type {
  Asset,
  ContentType,
  ContentTypeField,
  Entry,
  Link,
  Locale,
  RichTextDocument,
  RichTextNode
} from "../types";

/**
 * A recorded-style fixture of a made-up Contentful space for the fictional
 * organization Acme. Field IDs and types are invented to resemble a typical
 * editorial space. Nothing here was read from Contentful.
 *
 * The shapes are what the Content Delivery API returns: every field is keyed
 * by locale (`locale=*` and the Sync API), links are `Link` objects, assets
 * have `//images.ctfassets.net/...` URLs, and rich text is a node tree.
 */

export const FIXTURE_SPACE = "acmespace001";
export const FIXTURE_ENV = "master";
export const FIXTURE_SITE = "https://www.example.com";

const DEFAULT_LOCALE = "en-US";

const T0 = Date.UTC(2026, 10, 20, 15, 0, 0);
const DAY = 86_400_000;

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function sys(
  id: string,
  type: string,
  contentType: string | null,
  createdAt: string,
  updatedAt: string
) {
  return {
    id,
    type,
    ...(contentType
      ? { contentType: { sys: { type: "Link", linkType: "ContentType", id: contentType } } }
      : {}),
    space: { sys: { type: "Link", linkType: "Space", id: FIXTURE_SPACE } },
    environment: { sys: { type: "Link", linkType: "Environment", id: FIXTURE_ENV } },
    revision: 3,
    createdAt,
    updatedAt
  };
}

const link = (linkType: "Entry" | "Asset", id: string): Link => ({
  sys: { type: "Link", linkType, id }
});

const en = <T>(value: T): Record<string, T> => ({ [DEFAULT_LOCALE]: value });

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

export const CONTENT_TYPES: ContentType[] = [
  type("story", "title", [
    field("title", "Symbol", { required: true, localized: true }),
    field("headline", "Symbol", { localized: true }),
    field("slug", "Symbol", { required: true, validations: [{ unique: true }] }),
    field("cat", "Object"),
    field("audience", "Symbol"),
    field("author", "Symbol"),
    field("body", "RichText", { localized: true }),
    field("publishDateOverride", "Date"),
    assetLink("image"),
    assetLink("video"),
    field("heroVideoEmbed", "Object"),
    field("heroSource", "Symbol"),
    field("heroCaption", "Text"),
    entryList("tags", "tag"),
    entryLink("person", "person"),
    field("summary", "Text", { localized: true }),
    entryLink("recommended", "recommendedArticles"),
    entryLink("related", "relatedStories")
  ]),
  type("person", "name", [
    field("name", "Symbol", { required: true }),
    assetLink("image"),
    field("position", "Symbol"),
    field("organization", "Symbol"),
    field("youtube", "Symbol"),
    field("specialistId", "Symbol"),
    field("email", "Symbol"),
    field("shortBio", "Text"),
    field("location", "Symbol"),
    field("memberType", "Symbol")
  ]),
  type("tag", "label", [field("label", "Symbol", { required: true })]),
  type("recommendedArticles", "headline", [
    field("headline", "Symbol"),
    entryList("articlesCollection", "story")
  ]),
  type("relatedStories", "headline", [
    field("headline", "Symbol"),
    entryList("linksCollection", "story")
  ]),
  type("storiesPage", "label", [
    field("label", "Symbol", { required: true }),
    field("heroText", "Text"),
    assetLink("heroImage"),
    entryLink("leadStory", "story"),
    entryList("topStoriesCollection", "story"),
    field("metaTitle", "Symbol"),
    field("metaDescription", "Text")
  ]),
  type("page", "headline", [
    field("slug", "Symbol", { required: true }),
    field("sectionRoute", "Symbol"),
    field("eyebrow", "Symbol"),
    field("headline", "Symbol", { required: true }),
    field("metaDescription", "Text"),
    assetLink("image"),
    field("content", "RichText"),
    field("showBackButton", "Boolean")
  ]),
  type("customPage", "pageTitle", [
    field("pageTitle", "Symbol", { required: true }),
    field("pageDescription", "Text"),
    field("slug", "Symbol", { required: true }),
    field("route", "Symbol"),
    assetLink("metaImage"),
    field("heroHeadline", "Symbol"),
    field("heroBody", "Text"),
    assetLink("heroImage"),
    entryLink("primaryCta", "basicCta"),
    entryLink("quickLinks", "quickLinks"),
    entryList(
      "contentSections",
      "basicCta",
      "testimonial",
      "accordion",
      "sectionCards",
      "sectionTabs"
    )
  ]),
  type("basicCta", "headline", [
    field("headline", "Symbol"),
    field("body", "Text"),
    field("buttonText", "Symbol"),
    field("externalLink", "Symbol")
  ]),
  type("testimonial", "name", [
    field("quote", "Text"),
    field("name", "Symbol"),
    field("role", "Symbol"),
    assetLink("photo")
  ]),
  type("accordion", "title", [
    field("title", "Symbol"),
    field("items", "Object"),
    field("body", "RichText")
  ]),
  type("sectionCards", "title", [field("title", "Symbol"), entryList("cards", "card")]),
  type("sectionTabs", "title", [field("title", "Symbol"), entryList("tabs", "card")]),
  type("card", "title", [
    field("title", "Symbol"),
    field("description", "Text"),
    assetLink("image"),
    field("externalLink", "Symbol"),
    field("linkText", "Symbol")
  ]),
  type("quickLinks", "title", [field("title", "Symbol"), field("links", "Object")]),
  type("contentPromoBlock", "headline", [
    field("slug", "Symbol"),
    field("headline", "Symbol"),
    field("subtitle", "Symbol"),
    entryLink("internalLink", "story", "page"),
    field("externalLink", "Symbol"),
    field("linkText", "Symbol")
  ]),
  type("pullQuote", "quote", [field("quote", "Text"), field("attribution", "Symbol")]),
  type("table", "title", [field("title", "Symbol"), field("tableData", "Object")]),
  type("socialEmbed", "title", [
    field("title", "Symbol"),
    field("provider", "Symbol"),
    field("embedCode", "Text")
  ]),
  type("specialistPromo", "title", [field("title", "Symbol"), field("specialistId", "Symbol")]),
  type("navigation", "title", [field("title", "Symbol"), field("links", "Object")]),
  type("footer", "title", [
    field("title", "Symbol"),
    field("links", "Object"),
    field("social", "Object")
  ]),
  type("siteAlert", "title", [
    field("title", "Symbol"),
    field("message", "Symbol"),
    field("startsAt", "Date"),
    field("endsAt", "Date"),
    field("ctaText", "Symbol"),
    field("ctaLink", "Symbol")
  ]),
  type("event", "name", [
    field("name", "Symbol", { required: true }),
    field("slug", "Symbol", { required: true }),
    field("startDate", "Date"),
    field("endDate", "Date"),
    field("venue", "Symbol"),
    assetLink("heroImage"),
    entryLink("series", "series")
  ]),
  type("series", "name", [
    field("name", "Symbol", { required: true }),
    field("slug", "Symbol", { required: true }),
    field("description", "Text")
  ])
];

export const LOCALES: Locale[] = [
  { code: DEFAULT_LOCALE, name: "English (United States)", default: true, fallbackCode: null },
  { code: "es", name: "Spanish", default: false, fallbackCode: DEFAULT_LOCALE }
];

const text = (value: string, marks: string[] = []): RichTextNode => ({
  nodeType: "text",
  value,
  marks: marks.map((type) => ({ type })),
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

export type SpaceOptions = {
  /** Serve asset files from this base URL instead of images.ctfassets.net. For the end-to-end mock. */
  assetBase?: string;
  /** Stories to generate. Default 30. */
  stories?: number;
};

export type FixtureSpace = {
  locales: Locale[];
  contentTypes: ContentType[];
  entries: Entry[];
  assets: Asset[];
};

const TOPICS = [
  [
    "Maple Grove holds off the field at Lakeside",
    "Maple Grove closed with a score of 66 to win by two points."
  ],
  [
    "Inside the Acme Open setup",
    "Designers explain the choices behind this year's layout."
  ],
  ["How to read soil like a head gardener", "Three habits that save time on every planting."],
  [
    "Junior gardening numbers keep climbing",
    "Participation among members under 18 grew for a fourth year."
  ],
  [
    "Acme Mentor tips for the cold-weather season",
    "Preparation and equipment changes for winter planting."
  ],
  ["Open Day volunteers get ready", "Thousands of volunteers start training in the new year."],
  ["The seed-starting routine every beginner needs", "A ten-minute routine to build a reliable start."],
  [
    "Youth spotlight: the rise of the Junior Fair",
    "A look at the fastest growing events in the hobby."
  ],
  ["Garden of the month: Riverside Terrace", "Why the terraced layout still sets the standard."],
  ["Equipment notes from the winter demo days", "Spades, shears and trowels from the demo tent."]
] as const;

const PEOPLE = [
  ["Maria Delgado", "Master Gardener", "Riverside Estate"],
  ["Tom Whitaker", "Senior Editor", "Acme"],
  ["Aisha Brooks", "Director of Instruction", "Hillcrest Garden Club"]
] as const;

const TAGS = [
  "Acme Open",
  "Instruction",
  "Junior Gardening",
  "Equipment",
  "Open Day",
  "Gardens"
];

const imageUrl = (assetId: string, name: string, base?: string) =>
  `${base ?? "//images.ctfassets.net"}/${FIXTURE_SPACE}/${assetId}/9c0b${assetId.slice(-4)}e1/${name}`;

function asset(
  id: string,
  title: string,
  description: string,
  name: string,
  at: string,
  base?: string
): Asset {
  return {
    sys: sys(id, "Asset", null, at, at),
    fields: {
      title: en(title),
      description: en(description),
      file: en({
        url: imageUrl(id, name, base),
        fileName: name,
        contentType: "image/jpeg",
        details: { size: 48213, image: { width: 1600, height: 900 } }
      })
    }
  } as Asset;
}

export function buildSpace(options: SpaceOptions = {}): FixtureSpace {
  const storyCount = options.stories ?? 30;
  const entries: Entry[] = [];
  const assets: Asset[] = [];
  const add = (
    id: string,
    contentType: string,
    fields: Record<string, Record<string, unknown>>,
    createdAt = iso(T0 - 400 * DAY),
    updatedAt = createdAt
  ) => {
    entries.push({ sys: sys(id, "Entry", contentType, createdAt, updatedAt), fields } as Entry);
  };

  for (let index = 1; index <= 6; index += 1) {
    assets.push(
      asset(
        `asset${String(index).padStart(3, "0")}`,
        `Hero ${index}`,
        `Gardeners in the garden, view ${index}`,
        `hero-${index}.jpg`,
        iso(T0 - (400 - index) * DAY),
        options.assetBase
      )
    );
  }
  const embargoed: Asset = {
    sys: sys("assetEmbargo", "Asset", null, iso(T0 - DAY), iso(T0 - DAY)),
    fields: {
      title: en("Embargoed results graphic"),
      file: en({
        url: `//assets.secure.ctfassets.net/${FIXTURE_SPACE}/assetEmbargo/aa11/embargo.png`,
        fileName: "embargo.png",
        contentType: "image/png",
        details: { size: 1000, image: { width: 100, height: 100 } }
      })
    }
  } as Asset;
  assets.push(embargoed);
  assets.push({
    sys: sys("assetPdf", "Asset", null, iso(T0 - 90 * DAY), iso(T0 - 90 * DAY)),
    fields: {
      title: en("Partner guide"),
      file: en({
        url: `${options.assetBase ?? "//assets.ctfassets.net"}/${FIXTURE_SPACE}/assetPdf/bb22/partner-guide.pdf`,
        fileName: "partner-guide.pdf",
        contentType: "application/pdf",
        details: { size: 20000 }
      })
    }
  } as Asset);

  PEOPLE.forEach(([name, position, organization], index) => {
    add(`person${index + 1}`, "person", {
      name: en(name),
      position: en(position),
      organization: en(organization),
      shortBio: en(`${name} writes about gardening for Acme.`),
      image: en(link("Asset", `asset00${index + 4}`)),
      ...(index === 0 ? { specialistId: en("specialist-77") } : {})
    });
  });
  TAGS.forEach((label, index) => add(`tag${index + 1}`, "tag", { label: en(label) }));

  add("promoStory", "contentPromoBlock", {
    slug: en("story"),
    headline: en("Get the Acme Magazine"),
    subtitle: en("Instruction, equipment, and garden reviews in your inbox."),
    externalLink: en("https://magazine.example.com/subscribe"),
    linkText: en("Subscribe")
  });
  add("quote1", "pullQuote", {
    quote: en("You never really master the short game. You just keep it close."),
    attribution: en("Maria Delgado")
  });
  add("table1", "table", {
    title: en("Final round scores"),
    tableData: en({
      tableData: [
        ["Entrant", "Score", "Position"],
        ["Maple Grove", "-24", "1"],
        ["Cedar Court", "-22", "2"]
      ]
    })
  });
  add("social1", "socialEmbed", {
    title: en("Garden flyover"),
    provider: en("embedsocial"),
    embedCode: en(
      '<div class="embedsocial-hashtag" data-ref="a1b2c3"></div><script src="https://embedsocial.com/cdn/ht.js" async></script>'
    )
  });
  add("specialistPromo1", "specialistPromo", {
    title: en("Find an Acme Specialist"),
    specialistId: en("specialist-77")
  });

  add("navMain", "navigation", {
    title: en("Main navigation"),
    links: en([
      { label: "Stories", href: "/stories" },
      { label: "Events", href: "/events" }
    ])
  });
  add("footerMain", "footer", {
    title: en("Footer"),
    links: en([{ label: "About", href: "/acme/about" }]),
    social: en({ x: "https://x.com/acme" })
  });
  add("alert1", "siteAlert", {
    title: en("Acme Open alert"),
    message: en("The Acme Open starts Thursday."),
    startsAt: en("2026-05-10T00:00:00Z"),
    endsAt: en("2026-05-20T00:00:00Z"),
    ctaText: en("Watch live"),
    ctaLink: en("https://www.example.com/events/acme-open")
  });

  const storyIds: string[] = [];
  for (let index = 1; index <= storyCount; index += 1) {
    const [headline, summary] = TOPICS[(index - 1) % TOPICS.length] ?? TOPICS[0];
    const id = `story${String(index).padStart(4, "0")}`;
    storyIds.push(id);
    const slug = `${slugify(headline)}-${index}`;
    const created = iso(T0 - index * DAY);
    const person = `person${((index - 1) % PEOPLE.length) + 1}`;
    const tags = [`tag${((index - 1) % TAGS.length) + 1}`, `tag${(index % TAGS.length) + 1}`];
    const embeds: RichTextNode[] = [];
    if (index % 3 === 1) embeds.push(embed("embedded-entry-block", "Entry", "quote1"));
    if (index % 5 === 1) embeds.push(embed("embedded-entry-block", "Entry", "table1"));
    if (index % 7 === 1) embeds.push(embed("embedded-entry-block", "Entry", "social1"));
    if (index % 4 === 1) embeds.push(embed("embedded-entry-block", "Entry", "specialistPromo1"));
    if (index === 2) embeds.push(embed("embedded-asset-block", "Asset", "assetEmbargo"));
    const body = doc(
      p(`${summary} `, text("This is the full report.", ["bold"])),
      block("heading-2", text("What happened")),
      p(
        "The story of the week started early. ",
        text("Members described the conditions", ["italic"]),
        " as firm and fast, and ",
        {
          nodeType: "hyperlink",
          data: { uri: "https://results.example.com/standings" },
          content: [text("the standings")]
        },
        " moved all afternoon."
      ),
      embed("embedded-asset-block", "Asset", `asset00${(index % 3) + 1}`),
      block(
        "unordered-list",
        block("list-item", p("Firm soil made early planting the difference.")),
        block("list-item", p("Wind picked up in the afternoon."))
      ),
      ...embeds,
      p(
        "For more, see ",
        {
          nodeType: "entry-hyperlink",
          data: { target: link("Entry", storyIds[0] ?? id) },
          content: [text("our opening report")]
        },
        "."
      ),
      embed("embedded-entry-block", "Entry", "promoStory"),
      block("blockquote", p("Every step is a decision. Make the next one count.")),
      p(
        "Related coverage: ",
        embed(
          "embedded-entry-inline",
          "Entry",
          `story${String(Math.max(1, storyCount - 1)).padStart(4, "0")}`
        )
      )
    );
    const localized =
      index <= 2
        ? {
            title: { [DEFAULT_LOCALE]: headline, es: `${headline} (es)` },
            summary: { [DEFAULT_LOCALE]: summary, es: `${summary} (es)` }
          }
        : { title: en(headline), summary: en(summary) };
    add(
      id,
      "story",
      {
        ...localized,
        headline: en(headline),
        slug: en(slug),
        cat: en({ category: index % 2 === 0 ? "Instruction" : "News", series: "Show Week" }),
        audience: en("General"),
        author: en(PEOPLE[(index - 1) % PEOPLE.length]?.[0] ?? ""),
        body: en(body),
        ...(index % 4 === 0 ? { publishDateOverride: en(iso(T0 - index * DAY - 3_600_000)) } : {}),
        image: en(link("Asset", `asset00${(index % 3) + 1}`)),
        ...(index % 6 === 0
          ? {
              heroVideoEmbed: en({ provider: "youtube", id: `yt${String(index).padStart(6, "0")}` })
            }
          : {}),
        heroSource: en("Acme"),
        heroCaption: en(`${headline}. Photo: Acme.`),
        tags: en(tags.map((tag) => link("Entry", tag))),
        person: en(link("Entry", person)),
        recommended: en(link("Entry", "recommended1")),
        ...(index % 2 === 0 ? { related: en(link("Entry", "related1")) } : {})
      },
      created,
      iso(T0 - index * DAY + 7_200_000)
    );
  }

  const pick = (offset: number, count: number) =>
    storyIds.slice(offset, offset + count).map((id) => link("Entry", id));
  add("recommended1", "recommendedArticles", {
    headline: en("Recommended for you"),
    articlesCollection: en(pick(1, 3))
  });
  add("related1", "relatedStories", {
    headline: en("Related stories"),
    linksCollection: en(pick(0, 3))
  });
  add("storiesPage1", "storiesPage", {
    label: en("Stories"),
    heroText: en("The latest from Acme."),
    heroImage: en(link("Asset", "asset001")),
    leadStory: en(link("Entry", storyIds[0] ?? "")),
    topStoriesCollection: en(pick(1, 4)),
    metaTitle: en("Acme Stories"),
    metaDescription: en("News, instruction, and features from Acme.")
  });

  const pages: Array<[string, string, string, string]> = [
    ["pageAbout", "about", "About Acme", "Who we are"],
    ["pageContact", "contact-us", "Contact Acme", "Get in touch"],
    ["pagePolicies", "platform-user-policies", "Platform user policies", "Policies"]
  ];
  pages.forEach(([id, slug, headline, eyebrow], index) => {
    add(id, "page", {
      slug: en(slug),
      sectionRoute: en(`acme/${slug}`),
      eyebrow: en(eyebrow),
      headline: en(headline),
      metaDescription: en(`${headline}: information from Acme.`),
      image: en(link("Asset", `asset00${index + 1}`)),
      content: en(
        doc(
          p(`${headline} are published by Acme for members and fans.`),
          block("heading-2", text("Our mission")),
          p("To elevate gardening and the people who practice it."),
          block(
            "table",
            block(
              "table-row",
              block("table-header-cell", p("Program")),
              block("table-header-cell", p("Audience"))
            ),
            block(
              "table-row",
              block("table-cell", p("Junior Fair")),
              block("table-cell", p("Kids"))
            )
          ),
          embed("embedded-asset-block", "Asset", "assetPdf")
        )
      ),
      showBackButton: en(index === 1)
    });
  });

  add("cardA", "card", {
    title: en("Acme Mentor"),
    description: en("Find a mentor near you."),
    image: en(link("Asset", "asset004")),
    externalLink: en("https://www.example.com/mentors"),
    linkText: en("Find a mentor")
  });
  add("cardB", "card", {
    title: en("Junior Gardening"),
    description: en("Programs for every young member."),
    image: en(link("Asset", "asset005")),
    externalLink: en("https://www.example.com/junior"),
    linkText: en("Learn more")
  });
  add("ctaPartner", "basicCta", {
    headline: en("Become a partner"),
    body: en("Reach gardeners through Acme."),
    buttonText: en("Contact us"),
    externalLink: en("https://www.example.com/partner/contact")
  });
  add("testimonial1", "testimonial", {
    quote: en("The partnership grew our programs."),
    name: en("Jordan Lee"),
    role: en("Marketing Director"),
    photo: en(link("Asset", "asset006"))
  });
  add("accordion1", "accordion", {
    title: en("Frequently asked questions"),
    items: en([{ q: "Who can partner?", a: "Any garden brand." }])
  });
  add("cards1", "sectionCards", {
    title: en("Programs"),
    cards: en([link("Entry", "cardA"), link("Entry", "cardB")])
  });
  add("tabs1", "sectionTabs", { title: en("Resources"), tabs: en([link("Entry", "cardA")]) });
  add("quick1", "quickLinks", {
    title: en("Quick links"),
    links: en([{ label: "Sponsor info", href: "/partner/sponsors" }])
  });
  const custom: Array<[string, string, string, string]> = [
    ["customPartner", "partner", "garden-industry", "Garden industry partners"],
    ["customVenture", "garden-venture-fund", "overview", "Garden Venture Fund overview"]
  ];
  custom.forEach(([id, route, slug, title], index) => {
    add(id, "customPage", {
      pageTitle: en(title),
      pageDescription: en(`${title}: how to work with Acme.`),
      slug: en(slug),
      route: en(route),
      metaImage: en(link("Asset", "asset002")),
      heroHeadline: en(title),
      heroBody: en("Work with the region's largest gardening organization."),
      heroImage: en(link("Asset", "asset001")),
      primaryCta: en(link("Entry", "ctaPartner")),
      quickLinks: en(link("Entry", "quick1")),
      contentSections: en(
        index === 0
          ? [
              link("Entry", "ctaPartner"),
              link("Entry", "testimonial1"),
              link("Entry", "accordion1"),
              link("Entry", "cards1"),
              link("Entry", "tabs1")
            ]
          : [link("Entry", "cards1")]
      )
    });
  });

  for (let index = 1; index <= 3; index += 1) {
    add(`series${index}`, "series", {
      name: en(["Regional Series", "Women's Series", "Veterans Series"][index - 1] ?? "Series"),
      slug: en(["regional-series", "womens-series", "veterans-series"][index - 1] ?? "series"),
      description: en("A competitive series.")
    });
    add(`event${index}`, "event", {
      name: en(
        ["Acme Open", "Senior Acme Open", "Acme Women's Open"][index - 1] ?? "Event"
      ),
      slug: en(
        ["acme-open", "senior-acme-open", "acme-womens-open"][index - 1] ?? "event"
      ),
      startDate: en("2026-05-14T00:00:00Z"),
      endDate: en("2026-05-17T00:00:00Z"),
      venue: en("Fernwood Garden Club"),
      heroImage: en(link("Asset", "asset003")),
      series: en(link("Entry", `series${index}`))
    });
  }

  return { locales: LOCALES, contentTypes: CONTENT_TYPES, entries, assets };
}

/** Per-type settings for the fixture site's published URLs. */
export const FIXTURE_CONTENT_TYPES = {
  story: { urlPattern: "/story/{slug}" },
  page: { urlPattern: "/acme/{slug}" },
  customPage: { urlPattern: "/{route}/{slug}" },
  storiesPage: { urlPattern: "/stories" }
} as const;

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
