import type { Config } from "./schema";

type HostConfig = Pick<Config, "NODE_ENV"> & { product?: { domain: string } };

/**
 * The domain that sites get a default hostname under. Only a production deployment routes
 * on the product domain from `flagstage.config.json`. Every other run serves sites on
 * `.localhost`, so this returns undefined there.
 */
export function siteHostDomain(config: HostConfig): string | undefined {
  return config.NODE_ENV === "production" ? config.product?.domain : undefined;
}

/**
 * The hostname a site answers on before it has a custom domain. Publishing, redirects, the
 * host map, CORS, and every address the admin shows use this one rule.
 */
export function siteDefaultHost(config: HostConfig, slug: string): string {
  const domain = siteHostDomain(config);
  return domain ? `${slug}.${domain}` : `${slug}.localhost`;
}

/** True for names that only resolve on this machine, and for IP addresses. */
export function isLocalHost(host: string): boolean {
  const name = host.trim().toLowerCase();
  if (name === "localhost" || name.endsWith(".localhost")) return true;
  if (name.startsWith("[") || /^\d{1,3}(\.\d{1,3}){3}$/.test(name)) return true;
  return !name.includes(".");
}

/** An `https://` address for a hostname that is a real domain, or undefined for a local one. */
export function siteUrl(host: string): string | undefined {
  const name = host.trim();
  return name && !isLocalHost(name) ? `https://${name}` : undefined;
}
