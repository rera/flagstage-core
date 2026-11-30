# Alerts

An alert is a notice that shows at the top of every page of a site for a time: "The garden is closed today." Alerts belong to Flagstage itself. A site does not need a plugin to show one.

- [Manage alerts](#manage-alerts)
- [What shows on a page](#what-shows-on-a-page)
- [The alerts file](#the-alerts-file)
- [Chat](#chat)
- [Move from the Feeds plugin](#move-from-the-feeds-plugin)

## Manage alerts

Alerts are on the site's **Schedule** page, together with the site's scheduled publishes. Add alert opens a form with:

| Field   | Rules                                                                                      |
| ------- | ------------------------------------------------------------------------------------------ |
| Message | 1 to 500 characters. Shown as text, never as markup.                                       |
| Level   | `info`, `warning`, or `critical`. Critical is announced to screen readers as an alert.     |
| Link    | Optional. A site path such as `/visit`, or a full address. `javascript:` and `data:` fail. |
| Start   | Optional, in the site's time zone. Empty shows the alert now.                              |
| End     | Optional. It must be after the start. Empty shows the alert until someone ends it.         |

An alert is Active while its window is open, Upcoming before it starts, and Past once it has ended. End stops an active alert now and keeps it under Past. On an alert that has not started, the button is Remove, because it never showed. An alert is changed with Edit until it ends.

Anyone with edit access to the site (owner, editor, and account admins) can add, change, and end alerts. Moving or canceling a scheduled publish still needs publish access. The Overview shows every active alert at the top.

## What shows on a page

Every public HTML page the build writes loads one small script, `/_flagstage/alerts.js`. It reads [the alerts file](#the-alerts-file) and puts the alerts that apply at the moment the page is viewed in a banner at the top of the body. While the page stays open it shows and hides alerts when their start and end times pass.

Nothing is rebuilt and nothing is published when an alert starts or ends: the file is written to the site's live tree when an alert is added, changed, or ended, and the page decides from the clock. A change to an alert rewrites `_content/alerts.json` and nothing else. Pages are not touched.

A visitor with scripts off sees no banner. A page that fails to read the file shows nothing. The script uses no markup from the message, so the message cannot add elements to a page.

The first build after upgrading writes the script and a tag into every page, so every page is written once. Until a site is published after the upgrade, its live pages have no tag and show no alerts. A rollback to a snapshot published before the upgrade has the same effect until the next publish.

## The alerts file

The file is `/_content/alerts.json` on the site's host. It is a small versioned document, and its JSON Schema (draft 2020-12) is next to it at `/_content/schema/alerts.schema.json`.

```json
{
  "version": 1,
  "kind": "alerts",
  "alerts": [
    {
      "id": "weather",
      "message": "The garden is closed today.",
      "level": "warning",
      "href": "/weather",
      "startsAt": "2026-07-01T09:00:00.000Z",
      "endsAt": "2026-07-01T21:00:00.000Z"
    }
  ]
}
```

- `alerts` lists every alert that has not ended, soonest start first, with its window. An alert that has ended is left out. The file does not drop an alert that has not started, because it is not rewritten when the clock passes the start. The reader picks the ones to show.
- `startsAt` and `endsAt` are ISO 8601 UTC, and are left out when the alert has no start or no end.
- `id` is stable, so a front end can remember that a visitor dismissed an alert.
- The file is private to nobody. An alert that has not started is in it. Do not put text in an upcoming alert that must stay secret until a time.
- A field is added only with a new `version`. Check `version` first, and treat a higher number as a file you cannot read yet.
- The live host sends the same short cache as the other files under `_content/`, so an edit shows within a minute.

`@flagstage/plugins` exports `activeAlerts(file, now)`, `alertsJsonSchema()`, `parseAlert(input)`, and the `AlertsFile` and `SiteAlert` types, for a program that reads the file. An outside front end, an external plugin, or a mobile app can read it like any other file. For a front end that draws its own banner:

```ts
const file = await (await fetch("https://www.example.com/_content/alerts.json")).json();
if (file.version !== 1) throw new Error("Unknown alerts file");
const now = Date.now();
const active = file.alerts.filter(
  (alert) =>
    (!alert.startsAt || Date.parse(alert.startsAt) <= now) &&
    (!alert.endsAt || Date.parse(alert.endsAt) > now)
);
```

The file is not part of a snapshot. A publish, a rollback, and a scheduled publish rewrite it from the alerts the site has, so a rollback does not bring back old alerts. A site that has not been published has no file yet.

## Chat

Chat adds and ends alerts with the same rules and the same permission as the Schedule page: the person needs edit access to the site, and the alert goes through the same checks. The words are fixed, so that a request about an alert in the page's design goes to the editor as before.

- `add a warning alert: The garden is closed today`
- `add an alert saying Parking is full from Friday at 9am until Friday at 5pm with link /parking`
- `end the alert`, `end the parking alert`, `take the alert down`

The message must follow a colon, a dash, or the word "saying". The level is `info` unless the line says `info`, `warning`, or `critical` before "alert". A time is read in the site's zone. An end request that names an alert that does not exist is left to the editor. When more than one alert could be meant, chat lists them and asks which.

## Move from the Feeds plugin

Alerts used to be the `alerts` setting of the Feeds plugin, published in `_content/chrome.json` with the site's navigation and footer. That file, and the `header`, `footer`, and `alerts` settings, are gone. See [Headless JSON feeds](feeds.md#what-changed-from-chromejson).

A saved `.flagstage/plugins.json` that still has those settings loads without error, and the keys are ignored. Alerts in an old setting are **not** carried over. To keep one, add it again on the Schedule page. Take the list from the `alerts` value of the `feeds` entry in the site's `.flagstage/plugins.json`, or from the Feeds page in a draft from before the upgrade.
