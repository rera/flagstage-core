/**
 * Where an account's address leads for one person. `sites` are only the sites that person can
 * open, so a site-only person is never counted against sites they cannot see.
 *
 * Someone who can read the account lands on its All sites page unless one site is the obvious
 * choice. Someone who cannot has no All sites page, so they land on a site: the one they used
 * last, or the first by name.
 */
export function accountHomePath(input: {
  slug: string;
  canReadAccount: boolean;
  sites: Array<{ id: string; name: string }>;
  remembered?: string;
}): string {
  const { slug, canReadAccount, sites, remembered } = input;
  const base = `/a/${slug}`;
  if (remembered && sites.some((item) => item.id === remembered)) {
    return `${base}/sites/${remembered}`;
  }
  if (sites.length === 1 && sites[0]) return `${base}/sites/${sites[0].id}`;
  if (canReadAccount) return `${base}/sites`;
  const first = [...sites].sort((left, right) => left.name.localeCompare(right.name))[0];
  return first ? `${base}/sites/${first.id}` : "/no-access";
}
