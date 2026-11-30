# App chrome

Every signed-in page, and the sign-in page, is built from the same few pieces. Core carries no identity of its own; the brand is the logo plus an optional primary color.

## Sidebar

- **Logo row.** The logo is on its own row at the top, limited by a maximum height of 48px and a maximum width of 184px. A wide wordmark is bound by the width and a square mark by the height, the aspect ratio is kept, nothing is cropped, and a small logo is never scaled up. With no logo the product name stands in. The sign-in card uses the same rule with a 56px by 240px box.
- **Switcher.** One control shows the current account over the current site. It opens a list with each account as a group: its All sites page, its sites, and New site where the person can create sites. On a site page the current account's own pages (All sites, People, Skills, Usage) are listed in the same group. Platform admin pages show "Platform admin" and a Back to sites link instead.
- **Navigation.** The pages for where you are: a site's pages, an account's pages, or the platform admin pages.
- **User menu.** The signed-in person is one button, an initials avatar and a name. It opens a menu button (Enter, Space or the arrow keys open it, the arrows, Home and End move, Escape closes and returns focus). Sign out is its last item. Links for the person's own pages go in `userMenuLinks` in `app-shell.tsx`.

## Content

- **One width.** `Page` in `apps/web/src/page.tsx` is the only content container, 1280px at most. Account, site, platform admin and auth pages all use it.
- **One header.** `PageHeader` is a title, an optional description and at most one primary action. Tabs under it use `tabLinkClass` from `tab-nav.ts`.
- **Empty states.** `EmptyState` is a heading, a line of copy and at most one action; the page's primary action stays in its header.

## Color

Surfaces are near-gray. A white-label install changes `--primary`, `--primary-foreground`, `--primary-text` and `--ring` on the root element and nothing else. `brandTokens` in `packages/ui/src/brand-tokens.ts` produces those four from a `#rrggbb` color: text on the fill is white or ink, whichever contrasts more, and the color used as text is darkened until it reaches 4.5:1 on white, on the sidebar wash and on the active-item tint. `chromeBrand()` in `apps/web/src/chrome-brand.ts` is where the name, logo and color come from; without them the Flagstage defaults apply.
