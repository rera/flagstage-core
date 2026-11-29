# Headless JSON feeds

The Feeds plugin lets a front end that is not Flagstage read a site's shared chrome and content as JSON. A Next.js app that keeps rendering some routes can ask the live host for the navigation, the footer, the alerts, and the pages of each content type, and so use the same content as the static pages.

- [Turn it on](#turn-it-on)
- [What gets published](#what-gets-published)
- [`chrome.json`](#chromejson)
- [Content feeds](#content-feeds)
- [Settings](#settings)
- [Schemas and versions](#schemas-and-versions)
- [Publishing, caching, and drafts](#publishing-caching-and-drafts)
- [Read the feeds from Next.js](#read-the-feeds-from-nextjs)

## Turn it on

Open the site's Plugins page, turn on Feeds, and set it up. The change is a new draft, and it goes live with Go live. Feeds is off until a site turns it on, and nothing in it names a customer or a provider.

## What gets published

Every feed is a static file under `/_content/` on the site's own host.

| Address                               | What it is                                               |
| ------------------------------------- | -------------------------------------------------------- |
| `/_content/chrome.json`               | Navigation, footer, and alerts                           |
| `/_content/index.json`                | Every content type, with its count and first list page   |
| `/_content/<type>.json`               | Page 1 of a type's list, newest first                    |
| `/_content/<type>.page-<n>.json`      | Page `n` of that list                                    |
| `/_content/<type>/<id>.json`          | One page of that type                                    |
| `/_content/schema/<name>.schema.json` | The JSON Schema of `chrome`, `entry`, `list`, or `types` |

A type is the first folder of a page's path, so `stories/01/index.html` is the entry `01` of the type `stories`. A page at the top of the site belongs to `pages`. The id is the rest of the path without `index.html` or `.html`, so `news/2024/05/story.html` is `2024/05/story` in `news`. A type is lowercase letters, digits, and dashes. The names `chrome`, `index`, and `schema` are used by the feeds themselves, so a folder with one of them is published as `chrome-content`, `index-content`, or `schema-content`. Two pages that would get the same address fail the build and the message names both.

The feeds read the same index the other plugins use: the path, URL, title, description, date, section, tags, and image of each public page, taken from JSON-LD and Open Graph tags. Pages under `_inc/`, `_templates/`, and `.flagstage/` are never public and never in a feed. A feed has no page body. It points at the page with `url`.

## `chrome.json`

```json
{
  "version": 1,
  "kind": "chrome",
  "navigation": [
    { "label": "News", "href": "/news" },
    {
      "label": "Visit",
      "href": "/visit",
      "children": [{ "label": "Hours", "href": "/visit/hours" }]
    }
  ],
  "footer": {
    "groups": [{ "title": "Legal", "links": [{ "label": "Privacy", "href": "/privacy" }] }],
    "text": ["Copyright 2026 Example Club"]
  },
  "alerts": [
    {
      "id": "weather",
      "message": "The course is closed today.",
      "level": "warning",
      "href": "/weather",
      "startsAt": "2026-07-01T09:00:00.000Z",
      "endsAt": "2026-07-01T21:00:00.000Z"
    }
  ]
}
```

- **Navigation** is read from the first `<nav>` in the `header` include (`_inc/header.html` by default), or from the whole include when it has no `<nav>`. A list becomes items, and a nested list becomes `children`, down to three levels. A link with no real address (`#`, `javascript:`) is dropped. The `active` and `aria-current` marks the build adds to a page are not part of an include and are not in the feed.
- **Footer** is read from the `footer` include. Each list or `<nav>` becomes a group, titled by the heading before it or by the `<nav>`'s `aria-label`. Links outside a list become one group with no title. `text` holds the remaining text, one line per paragraph.
- **Alerts** come from the plugin's `alerts` setting, which is stored for the site. Each has a unique `id`, a `message`, a `level` of `info`, `warning`, or `critical`, an optional `href`, and an optional window, `startsAt` and `endsAt`. The feed lists every alert with its window. It does not drop one that has ended, because the file is built when the site is published and not when it is read. The front end picks the ones that apply.

A nested include inside the header or footer is filled in first. A missing include gives an empty menu or footer, not an error.

An alert that has not started yet is in the feed, so anyone who reads the file can see it. For text that must stay private until a time, schedule a publish for that time and add the alert in that draft.

## Content feeds

An entry:

```json
{
  "version": 1,
  "kind": "entry",
  "type": "stories",
  "id": "01",
  "path": "stories/01/index.html",
  "url": "/stories/01/",
  "title": "Story 01",
  "description": "Story 01 tells one visit to the grove.",
  "date": "2024-01-01",
  "section": "Stories",
  "tags": ["grove"],
  "image": ""
}
```

A list page:

```json
{
  "version": 1,
  "kind": "list",
  "type": "stories",
  "page": 1,
  "pages": 3,
  "pageSize": 50,
  "total": 120,
  "prev": null,
  "next": "/_content/stories.page-2.json",
  "items": [
    {
      "id": "01",
      "url": "/stories/01/",
      "title": "Story 01",
      "description": "",
      "date": "2024-01-01",
      "section": "Stories",
      "tags": [],
      "image": "",
      "feed": "/_content/stories/01.json"
    }
  ]
}
```

Lists are newest first by `date`. Pages whose date is missing or cannot be read come last, ordered by path. `date` is what the page declared and is not rewritten.

## Settings

| Setting    | Default            | What it does                                                                                 |
| ---------- | ------------------ | -------------------------------------------------------------------------------------------- |
| `header`   | `_inc/header.html` | The include to read the navigation from. Empty turns the navigation off.                     |
| `footer`   | `_inc/footer.html` | The include to read the footer from. Empty turns the footer off.                             |
| `alerts`   | none               | A list of `{ id, message, level, href, startsAt, endsAt }`. The end must be after the start. |
| `types`    | every type         | Publish only these types, one per line.                                                      |
| `typeFrom` | `path`             | `section` takes the type from the page's section and uses the first folder when it has none. |
| `pageSize` | 50                 | Entries in one list page, 1 to 200.                                                          |

Settings are per site. They are saved in the site's `.flagstage/plugins.json` and change with the site's drafts, previews, publishes, and rollbacks. The importer does not turn Feeds on.

## Schemas and versions

Each format has a JSON Schema (draft 2020-12). The build publishes them next to the feeds, at `/_content/schema/chrome.schema.json`, `entry.schema.json`, `list.schema.json`, and `types.schema.json`, and `@flagstage/plugins` exports `feedJsonSchema(name)` and the TypeScript types `ChromeFeed`, `EntryFeed`, `ListFeed`, and `TypesFeed`.

Every feed has `version`. It is 1. A field is added only with a new version, because the schemas do not allow extra fields. Check `version` before you read a feed, and treat a higher number as a feed you cannot read yet.

## Publishing, caching, and drafts

Feeds are built with the site. Every publish builds them from the snapshot being published, and the live host serves only the published snapshot, so a draft is in the feeds of its own preview and not in the live ones. A page that is not in the snapshot is not in a feed.

Each feed is a function of the pages and includes it reads, and the bytes are the same for the same input. A publish writes and invalidates only the files whose bytes changed:

- Editing one entry changes that entry's feed and the list page it is on.
- Editing a navigation item, a footer link, or an alert changes `chrome.json` and nothing else.
- Adding or removing a page adds or removes its feed, and changes its type's lists and `index.json`.

The plugin runs on the whole index for each publish. It is quick, and the plugin framework does not yet pass narrower build sets to plugins, so the work saved is the upload and the cache invalidation.

The live host sends `Cache-Control: public, max-age=60, stale-while-revalidate=300` for everything under `_content/`. A publish also invalidates the changed paths, so a reader that follows the header sees an edit within a minute. A feed is plain JSON served from the site's host, with no CORS headers. Read it from a server, such as a Next.js server component or route handler, and not from the visitor's browser.

## Read the feeds from Next.js

A page in the Next.js app reads the feeds on the server. `revalidate` lets Next reuse the response for as long as the host does.

```tsx
// app/stories/[id]/page.tsx
import { notFound } from "next/navigation";

const FLAGSTAGE = process.env.FLAGSTAGE_ORIGIN ?? "https://www.example.com";

async function feed<T>(path: string): Promise<T | null> {
  const response = await fetch(`${FLAGSTAGE}/_content/${path}`, { next: { revalidate: 60 } });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Feed ${path} answered ${response.status}`);
  const body = (await response.json()) as T & { version: number };
  if (body.version !== 1) throw new Error(`Feed ${path} is version ${body.version}`);
  return body;
}

export default async function Story({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [entry, chrome] = await Promise.all([
    feed<{ title: string; description: string; date: string; url: string }>(`stories/${id}.json`),
    feed<{
      navigation: Array<{ label: string; href?: string }>;
      alerts: Array<{ id: string; message: string; startsAt?: string; endsAt?: string }>;
    }>("chrome.json")
  ]);
  if (!entry || !chrome) notFound();

  const now = Date.now();
  const alerts = chrome.alerts.filter(
    (alert) =>
      (!alert.startsAt || Date.parse(alert.startsAt) <= now) &&
      (!alert.endsAt || Date.parse(alert.endsAt) > now)
  );

  return (
    <>
      {alerts.map((alert) => (
        <p key={alert.id} role="status">
          {alert.message}
        </p>
      ))}
      <nav>
        {chrome.navigation.map((item) => (
          <a key={item.label} href={item.href}>
            {item.label}
          </a>
        ))}
      </nav>
      <article>
        <h1>{entry.title}</h1>
        <p>{entry.description}</p>
        <time dateTime={entry.date}>{entry.date}</time>
      </article>
    </>
  );
}
```

To list a type, read `/_content/stories.json`, then follow `next` until it is `null`. A type's first list page and its count are in `/_content/index.json`. A program that already depends on `@flagstage/plugins` can import `activeAlerts` and the feed types instead of writing them again.
