# Branding

A platform admin can replace the Flagstage name and logo across the app. A deployment can also ship its own branding in the config file, so an image can carry it without anyone clicking through the UI.

## What changes

The product name and logo replace the Flagstage defaults in:

- the sign-in card and the home page
- the sidebar and the mobile header
- the page title and its template, on every page including sign-in and the error pages
- the browser tab icon, the home-screen icon, the Open Graph and Twitter card, and the web app manifest
- the assistant avatar in the chat on a site's edit page
- the From name, subject, and text of invite and password reset email, and the logo in their HTML part
- the colors of buttons, links, focus rings, and highlights, when you set them

Errors and empty states render inside the sidebar and header, so they follow the same brand. Published sites are never branded by this setting.

## Precedence

Each field is read from the first place that has it:

1. **Platform settings.** Admin, Settings, Branding. Saved in the database. The images are stored in the blob store under `brand/`.
2. **Deployment config.** The `brand` block of `flagstage.config.json`.
3. **Flagstage defaults.**

| Field             | Platform setting   | `flagstage.config.json`                 |
| ----------------- | ------------------ | --------------------------------------- |
| Product name      | Product name       | `brand.name`                            |
| Logo              | Logo upload        | `brand.logo`, a path beside the file    |
| Favicon           | Favicon upload     | `brand.favicon`, a path beside the file |
| Hide the wordmark | Show only the logo | `brand.hideWordmark`                    |

Reset to the deployment defaults on the Branding page deletes the saved values and images, so the config shows again.

Hiding the wordmark shows the logo alone, without the name beside it. It needs a logo. Without one, the name stays, so a page never shows nothing.

## The logo slot

A logo is held inside a maximum height and width and keeps its aspect ratio, so a wide wordmark and a square mark both fit. In the sidebar the logo has its own row at the top, above the account and section controls. On the sign-in card it is up to 40 px high and 224 px wide. In email it is up to 40 px high and 200 px wide.

With no logo, the product name stands in as text. The Flagstage mark shows only while the name is still Flagstage. An SVG logo from the deployment config is used in the app, but not in email, favicons, or share cards, where it would not draw reliably. The name is used there instead.

## Colors

The primary color sets `--primary`, `--primary-foreground`, and `--ring`. The accent color sets `--brand-signal`, `--brand-signal-foreground`, `--accent`, and `--accent-foreground`. Foregrounds are chosen for contrast. Colors are `#rrggbb`. The primary color also has to be readable on white, because links use it. A color that fails either check is refused when saving, and is ignored if it comes from the config file, so the neutral defaults apply.

## Mail sender

With no branding set, the From name comes from `sesFrom`. A saved product name replaces the display name. A product name from the deployment config replaces a display name that still says Flagstage, or adds one to a bare address, and leaves a display name the operator wrote. The address does not change. Invite and password reset subjects carry the product name.

## Who can change it

Only a platform admin, which is the `org.manage` action. Account admins and site roles cannot open the page, and the server refuses their save and reset requests. Everyone, signed in or not, can load the saved logo and favicon, because the sign-in page needs them.

## Uploads

- Logo: PNG, JPEG, or WebP, up to 512 KB.
- Favicon: PNG or ICO, up to 128 KB.
- SVG is not accepted as an upload, because it can carry script. The file type comes from the file's own bytes, not from its name.
- A deployment's `brand.logo` and `brand.favicon` are files the operator ships, and may be SVG.

A product name is up to 60 characters, with no line breaks, quotes, or angle brackets.

## Name and trademark

Branding does not change the licence. Keep `NOTICE` and the attribution in it. [TRADEMARKS.md](../TRADEMARKS.md) says how the Flagstage name and logo may be used on a modified public distribution.
