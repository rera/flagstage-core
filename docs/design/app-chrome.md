# App chrome

Every signed-in page, and the sign-in page, is built from the same few pieces. Core carries no identity of its own; the brand is the logo plus an optional primary color.

## Sidebar

- **Logo row.** The logo is on its own row at the top, limited by a maximum height of 48px and a maximum width of 184px (`SidebarBrand`). A wide wordmark is bound by the width and a square mark by the height, the aspect ratio is kept, nothing is cropped, and a small logo is never scaled up. With no logo the product name stands in. The sign-in card uses the same idea with a 40px by 224px box.
- **Switcher.** One control shows the current account over the current site. It opens a list with each account as a group: its All sites page, its sites, and New site where the person can create sites. On a site page the current account's own pages (All sites, People, Skills, Usage) are listed in the same group. Platform admin pages show "Platform admin" and a Back to sites link instead. The line under the account name is the site, or All sites where the person can open that page; for a person with site roles only it is empty until they are on a site. The panel's account names are plain text, not headings, so the page title stays the first heading. The panel closes when focus moves to a control outside it, as Tab does, and on Escape, which returns focus to the button.
- **Navigation.** The pages for where you are: a site's pages, an account's pages, or the platform admin pages.
- **User menu.** The signed-in person is one button, an initials avatar and a name. It opens a menu button (Enter, Space or the arrow keys open it, the arrows, Home and End move, Escape closes and returns focus). Sign out is its last item. Links for the person's own pages go in `userMenuLinks` in `app-shell.tsx`.

## Content

- **One width.** `Page` in `apps/web/src/page.tsx` is the only content container, 1280px at most. Account, site, platform admin and auth pages all use it.
- **One header.** `PageHeader` is a title, an optional description and at most one primary action. Tabs under it use `tabLinkClass` from `tab-nav.ts`.
- **Empty states.** `EmptyState` is a heading, a line of copy and at most one action; the page's primary action stays in its header.

## Color

Surfaces are near-gray. A white-label install changes `--primary`, `--primary-foreground` and `--ring` on the root element and nothing else; `resolveBrand` in `packages/config/src/brand.ts` builds them from the saved or configured color (see [branding](branding.md)). Text on the fill is white or ink, whichever contrasts more, and a primary that does not reach 4.5:1 on white is refused, because it is also the link and focus color. The active-item wash is `--primary-tint`, a 9% mix of the primary with white. The name, logo and mark come from `currentBrand()` in `apps/web/src/brand.ts`; without them the Flagstage defaults apply.
