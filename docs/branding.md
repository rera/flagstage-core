# Branding

A platform admin can replace the Flagstage name and logo across the app. A deployment can also ship its own branding in the config file, so an image can carry it without anyone clicking through the UI.

## What changes

The product name and logo replace the Flagstage defaults in:

- the sign-in card and the home page
- the sidebar and the mobile header
- the page title, and the browser tab icon when a favicon is set
- the assistant avatar in the chat on a site's edit page
- the From name and the text of invite and password reset email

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

Email keeps the From name from `sesFrom` unless a platform admin saves a product name. A saved name replaces that display name. The address does not change.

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
