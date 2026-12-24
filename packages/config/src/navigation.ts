import { z } from "zod";

function safeDestination(value: string) {
  if (/\s|[\\{}<>"`]|%(?![\da-f]{2})/iu.test(value) || /\p{Cc}/u.test(value)) return false;
  if (!/^(?:\/(?!\/)|https?:\/\/[^/?#])/i.test(value)) return false;
  try {
    const url = new URL(value, "https://example.org");
    return !url.username && !url.password && !url.pathname.startsWith("//");
  } catch {
    return false;
  }
}

const href = z.string().refine(safeDestination, "Expected a root-relative path or HTTP(S) URL.");
const fields = { label: z.string().trim().min(1), icon: z.string().trim().min(1).optional() };
const placeholders = /\{(accountSlug|siteId)\}/g;
const hrefTemplate = z.string().refine((value) => {
  // Keep the destination host fixed, even when identifiers contain dots.
  const authority = value.match(/^https?:\/\/[^/?#]*/i)?.[0];
  return !authority?.includes("{") && safeDestination(value.replace(placeholders, "id"));
}, "Expected a safe path or HTTP(S) URL with optional {siteId} and {accountSlug}.");

export const shellNavSchema = z
  .object({
    sitesHref: href.optional(),
    extraAccountLinks: z.array(z.object({ ...fields, href }).strict()).optional(),
    extraSiteLinks: z.array(z.object({ ...fields, hrefTemplate }).strict()).optional()
  })
  .strict();

export type ShellNav = z.infer<typeof shellNavSchema>;

export function resolveShellNav(
  nav: ShellNav = {},
  site?: { accountSlug: string; siteId: string }
) {
  const { sitesHref, extraAccountLinks, extraSiteLinks } = shellNavSchema.parse(nav);
  return {
    sitesHref,
    extraAccountLinks,
    extraSiteLinks: site
      ? extraSiteLinks?.map(({ hrefTemplate, ...link }) => ({
          ...link,
          href: href.parse(
            hrefTemplate.replace(placeholders, (_, key: keyof typeof site) =>
              encodeURIComponent(site[key])
            )
          )
        }))
      : undefined
  };
}
