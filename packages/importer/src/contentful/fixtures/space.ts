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
 * A recorded-style fixture of a Contentful space modelled on the inventory of
 * pga.com's space (56u5qdsjym8c, master). The inventory came from the site's
 * GraphQL documents, not from the space, so field IDs and types here are the
 * inventory's best reading and are unverified. Nothing here was read from
 * Contentful.
 *
 * The shapes are what the Content Delivery API returns: every field is keyed
 * by locale (`locale=*` and the Sync API), links are `Link` objects, assets
 * have `//images.ctfassets.net/...` URLs, and rich text is a node tree.
 */

export const FIXTURE_SPACE = "56u5qdsjym8c";
export const FIXTURE_ENV = "master";
export const FIXTURE_SITE = "https://www.pga.com";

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
    field("coachId", "Symbol"),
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
    field("route2", "Symbol"),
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
      "testimonialV2",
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
  type("testimonialV2", "name", [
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
  type("embedSocial", "title", [
    field("title", "Symbol"),
    field("provider", "Symbol"),
    field("embedCode", "Text")
  ]),
  type("coachPromo", "title", [field("title", "Symbol"), field("coachId", "Symbol")]),
  type("navigationMainRefresh", "title", [field("title", "Symbol"), field("links", "Object")]),
  type("footerRefresh", "title", [
    field("title", "Symbol"),
    field("links", "Object"),
    field("social", "Object")
  ]),
  type("globalEventAlert", "title", [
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
    entryLink("tour", "tour")
  ]),
  type("tour", "name", [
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
    "Scheffler holds off the field at Kapalua",
    "Scottie Scheffler closed with a 66 to win by two shots."
  ],
  [
    "Inside the PGA Championship setup",
    "Course architects explain the choices behind this year's set-up."
  ],
  ["How to read a green like a tour caddie", "Three habits that save strokes on every putt."],
  [
    "Junior golf numbers keep climbing",
    "Participation among players under 18 grew for a fourth year."
  ],
  [
    "PGA Coach tips for the cold-weather swing",
    "Warm-ups and equipment changes for winter rounds."
  ],
  ["Ryder Cup volunteers get ready", "Thousands of volunteers start training in the new year."],
  ["The short game drill every beginner needs", "A ten-minute routine to build a reliable chip."],
  [
    "Women's golf spotlight: the rise of the Junior PGA",
    "A look at the fastest growing events in the game."
  ],
  ["Course of the month: Pinehurst No. 2", "Why the sandhills layout still sets the standard."],
  ["Equipment notes from the winter demo days", "Drivers, irons and wedges from the demo tent."]
] as const;

const PEOPLE = [
  ["Maria Delgado", "PGA Professional", "Pinehurst Resort"],
  ["Tom Whitaker", "Senior Editor", "PGA of America"],
  ["Aisha Brooks", "Director of Instruction", "Bay Hill Club"]
] as const;

const TAGS = [
  "PGA Championship",
  "Instruction",
  "Junior Golf",
  "Equipment",
  "Ryder Cup",
  "Courses"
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
        `Golfers on the course, view ${index}`,
        `hero-${index}.jpg`,
        iso(T0 - (400 - index) * DAY),
        options.assetBase
      )
    );
  }
  const embargoed: Asset = {
    sys: sys("assetEmbargo", "Asset", null, iso(T0 - DAY), iso(T0 - DAY)),
    fields: {
      title: en("Embargoed leaderboard graphic"),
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
      shortBio: en(`${name} writes about the game for the PGA of America.`),
      image: en(link("Asset", `asset00${index + 4}`)),
      ...(index === 0 ? { coachId: en("coach-77") } : {})
    });
  });
  TAGS.forEach((label, index) => add(`tag${index + 1}`, "tag", { label: en(label) }));

  add("promoStory", "contentPromoBlock", {
    slug: en("story"),
    headline: en("Get the PGA Magazine"),
    subtitle: en("Instruction, equipment, and course reviews in your inbox."),
    externalLink: en("https://www.pgamagazine.com/subscribe"),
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
        ["Player", "Score", "Position"],
        ["Scottie Scheffler", "-24", "1"],
        ["Collin Morikawa", "-22", "2"]
      ]
    })
  });
  add("social1", "embedSocial", {
    title: en("Course flyover"),
    provider: en("embedsocial"),
    embedCode: en(
      '<div class="embedsocial-hashtag" data-ref="a1b2c3"></div><script src="https://embedsocial.com/cdn/ht.js" async></script>'
    )
  });
  add("coachPromo1", "coachPromo", { title: en("Find a PGA Coach"), coachId: en("coach-77") });

  add("navMain", "navigationMainRefresh", {
    title: en("Main navigation"),
    links: en([
      { label: "Stories", href: "/stories" },
      { label: "Events", href: "/events" }
    ])
  });
  add("footerMain", "footerRefresh", {
    title: en("Footer"),
    links: en([{ label: "About", href: "/pga-of-america/about" }]),
    social: en({ x: "https://x.com/pgaofamerica" })
  });
  add("alert1", "globalEventAlert", {
    title: en("PGA Championship alert"),
    message: en("The PGA Championship starts Thursday."),
    startsAt: en("2026-05-10T00:00:00Z"),
    endsAt: en("2026-05-20T00:00:00Z"),
    ctaText: en("Watch live"),
    ctaLink: en("https://www.pga.com/events/pga-championship")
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
    if (index % 4 === 1) embeds.push(embed("embedded-entry-block", "Entry", "coachPromo1"));
    if (index === 2) embeds.push(embed("embedded-asset-block", "Asset", "assetEmbargo"));
    const body = doc(
      p(`${summary} `, text("This is the full report.", ["bold"])),
      block("heading-2", text("What happened")),
      p(
        "The story of the week started early. ",
        text("Players described the conditions", ["italic"]),
        " as firm and fast, and ",
        {
          nodeType: "hyperlink",
          data: { uri: "https://www.pgatour.com/leaderboard" },
          content: [text("the leaderboard")]
        },
        " moved all afternoon."
      ),
      embed("embedded-asset-block", "Asset", `asset00${(index % 3) + 1}`),
      block(
        "unordered-list",
        block("list-item", p("Firm greens made approach shots the difference.")),
        block("list-item", p("Wind picked up on the back nine."))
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
      block("blockquote", p("Every shot is a decision. Make the next one count.")),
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
        cat: en({ category: index % 2 === 0 ? "Instruction" : "News", series: "Tour Week" }),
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
        heroSource: en("PGA of America"),
        heroCaption: en(`${headline}. Photo: PGA of America.`),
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
    heroText: en("The latest from the PGA of America."),
    heroImage: en(link("Asset", "asset001")),
    leadStory: en(link("Entry", storyIds[0] ?? "")),
    topStoriesCollection: en(pick(1, 4)),
    metaTitle: en("PGA Stories"),
    metaDescription: en("News, instruction, and features from the PGA of America.")
  });

  const pages: Array<[string, string, string, string]> = [
    ["pageAbout", "about", "About the PGA of America", "Who we are"],
    ["pageContact", "contact-us", "Contact the PGA of America", "Get in touch"],
    ["pagePolicies", "platform-user-policies", "Platform user policies", "Policies"]
  ];
  pages.forEach(([id, slug, headline, eyebrow], index) => {
    add(id, "page", {
      slug: en(slug),
      route2: en(`pga-of-america/${slug}`),
      eyebrow: en(eyebrow),
      headline: en(headline),
      metaDescription: en(`${headline}: information from the PGA of America.`),
      image: en(link("Asset", `asset00${index + 1}`)),
      content: en(
        doc(
          p(`${headline} are published by the PGA of America for members and fans.`),
          block("heading-2", text("Our mission")),
          p("To elevate the game of golf and the people who play it."),
          block(
            "table",
            block(
              "table-row",
              block("table-header-cell", p("Program")),
              block("table-header-cell", p("Audience"))
            ),
            block(
              "table-row",
              block("table-cell", p("PGA Jr. League")),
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
    title: en("PGA Coach"),
    description: en("Find a coach near you."),
    image: en(link("Asset", "asset004")),
    externalLink: en("https://www.pga.com/coach"),
    linkText: en("Find a coach")
  });
  add("cardB", "card", {
    title: en("Junior Golf"),
    description: en("Programs for every young player."),
    image: en(link("Asset", "asset005")),
    externalLink: en("https://www.pga.com/junior"),
    linkText: en("Learn more")
  });
  add("ctaPartner", "basicCta", {
    headline: en("Become a partner"),
    body: en("Reach golfers through the PGA of America."),
    buttonText: en("Contact us"),
    externalLink: en("https://www.pga.com/partner/contact")
  });
  add("testimonial1", "testimonialV2", {
    quote: en("The partnership grew our programs."),
    name: en("Jordan Lee"),
    role: en("Marketing Director"),
    photo: en(link("Asset", "asset006"))
  });
  add("accordion1", "accordion", {
    title: en("Frequently asked questions"),
    items: en([{ q: "Who can partner?", a: "Any golf brand." }])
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
    ["customPartner", "partner", "golf-industry", "Golf industry partners"],
    ["customVenture", "golf-venture-fund", "overview", "Golf Venture Fund overview"]
  ];
  custom.forEach(([id, route, slug, title], index) => {
    add(id, "customPage", {
      pageTitle: en(title),
      pageDescription: en(`${title}: how to work with the PGA of America.`),
      slug: en(slug),
      route: en(route),
      metaImage: en(link("Asset", "asset002")),
      heroHeadline: en(title),
      heroBody: en("Work with the world's largest sports organization."),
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
    add(`tour${index}`, "tour", {
      name: en(["PGA Tour", "LPGA Tour", "Champions Tour"][index - 1] ?? "Tour"),
      slug: en(["pga-tour", "lpga-tour", "champions-tour"][index - 1] ?? "tour"),
      description: en("Professional golf tour.")
    });
    add(`event${index}`, "event", {
      name: en(
        ["PGA Championship", "Senior PGA Championship", "KPMG Women's PGA"][index - 1] ?? "Event"
      ),
      slug: en(
        ["pga-championship", "senior-pga-championship", "kpmg-womens-pga"][index - 1] ?? "event"
      ),
      startDate: en("2026-05-14T00:00:00Z"),
      endDate: en("2026-05-17T00:00:00Z"),
      venue: en("Aronimink Golf Club"),
      heroImage: en(link("Asset", "asset003")),
      tour: en(link("Entry", `tour${index}`))
    });
  }

  return { locales: LOCALES, contentTypes: CONTENT_TYPES, entries, assets };
}

/** Per-type settings for pga.com's published URLs, as the inventory describes them. */
export const PGA_CONTENT_TYPES = {
  story: { urlPattern: "/story/{slug}" },
  page: { urlPattern: "/pga-of-america/{slug}" },
  customPage: { urlPattern: "/{route}/{slug}" },
  storiesPage: { urlPattern: "/stories" }
} as const;

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
