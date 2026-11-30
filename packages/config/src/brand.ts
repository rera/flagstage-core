/**
 * Product branding. Three layers, first match wins for each field:
 * the platform setting an admin saves in the app, the deployment config's
 * `brand` block, then the Flagstage defaults.
 */
export const DEFAULT_BRAND_NAME = "Flagstage";
export const DEFAULT_BRAND_TITLE = "Flagstage Core";
export const BRAND_NAME_MAX = 60;

export type BrandImageKind = "logo" | "favicon";

/** Stored beside other uploaded assets. Outside every served prefix. */
export function brandBlobKey(kind: BrandImageKind): string {
  return `brand/${kind}`;
}

/** Raster formats only. SVG can carry script, so it is not accepted as an upload. */
const IMAGE_RULES: Record<BrandImageKind, { maxBytes: number; types: readonly string[] }> = {
  logo: { maxBytes: 512 * 1024, types: ["image/png", "image/jpeg", "image/webp"] },
  favicon: { maxBytes: 128 * 1024, types: ["image/png", "image/x-icon"] }
};

export const BRAND_IMAGE_MAX_BYTES = {
  logo: IMAGE_RULES.logo.maxBytes,
  favicon: IMAGE_RULES.favicon.maxBytes
} as const;

export function describeBrandImageRules(kind: BrandImageKind): string {
  const rules = IMAGE_RULES[kind];
  const names = kind === "logo" ? "a PNG, JPEG, or WebP image" : "a PNG or ICO image";
  return `Use ${names} of ${rules.maxBytes / 1024} KB or less. SVG is not accepted.`;
}

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  return signature.every((value, index) => bytes[offset + index] === value);
}

function sniffImageType(bytes: Uint8Array): string | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return "image/webp";
  }
  if (startsWith(bytes, [0x00, 0x00, 0x01, 0x00])) return "image/x-icon";
  return null;
}

/**
 * The content type comes from the file's own bytes, never from the name or the
 * type the browser sent. Returns null when the file is empty, too large, or not
 * an allowed format.
 */
export function checkBrandImage(kind: BrandImageKind, bytes: Uint8Array): string | null {
  const rules = IMAGE_RULES[kind];
  if (bytes.byteLength === 0 || bytes.byteLength > rules.maxBytes) return null;
  const type = sniffImageType(bytes);
  return type && rules.types.includes(type) ? type : null;
}

/**
 * Null when the name is usable. The name reaches the page title and the mail
 * From header, so line breaks, quotes, and angle brackets are out.
 */
export function brandNameProblem(name: string): string | null {
  if (name.length === 0) return "Enter a product name.";
  if (name.length > BRAND_NAME_MAX) return `Use ${BRAND_NAME_MAX} characters or fewer.`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f<>"]/.test(name)) return "Leave out line breaks, quotes, and < >.";
  return null;
}

export type PlatformBrand = {
  productName: string | null;
  hideWordmark: boolean | null;
  logo: { version: string } | null;
  favicon: { version: string } | null;
};

export type DeploymentBrand = {
  name: string;
  logo?: string;
  favicon?: string;
  hideWordmark?: boolean;
};

export type Brand = {
  name: string;
  /** Page title. The Flagstage default keeps "Core". */
  title: string;
  nameSource: "platform" | "deployment" | "default";
  logoUrl: string | null;
  faviconUrl: string | null;
  /** Show the name beside the logo. Never false without a logo to stand in for it. */
  showName: boolean;
};

export function resolveBrand(input: {
  platform?: PlatformBrand | null;
  deployment?: DeploymentBrand | null;
}): Brand {
  const platform = input.platform ?? null;
  const deployment = input.deployment ?? null;
  const platformName = platform?.productName?.trim();
  const deploymentName = deployment?.name.trim();
  const name = platformName || deploymentName || DEFAULT_BRAND_NAME;
  const nameSource = platformName ? "platform" : deploymentName ? "deployment" : "default";
  const logoUrl = platform?.logo
    ? `/brand/logo?v=${encodeURIComponent(platform.logo.version)}`
    : deployment?.logo
      ? "/brand/logo"
      : null;
  const faviconUrl = platform?.favicon
    ? `/brand/favicon?v=${encodeURIComponent(platform.favicon.version)}`
    : deployment?.favicon
      ? "/brand/favicon"
      : null;
  const hideWordmark = platform?.hideWordmark ?? deployment?.hideWordmark ?? false;
  return {
    name,
    title: name === DEFAULT_BRAND_NAME ? DEFAULT_BRAND_TITLE : name,
    nameSource,
    logoUrl,
    faviconUrl,
    showName: !(hideWordmark && logoUrl)
  };
}

function encodeDisplayName(name: string): string {
  if (/^[\u0020-\u007e]*$/.test(name)) return `"${name.replace(/(["\\])/g, "\\$1")}"`;
  return `=?UTF-8?B?${Buffer.from(name, "utf8").toString("base64")}?=`;
}

/**
 * The From header for mail the app sends. A name the platform admin saved
 * replaces the display name; otherwise the configured address is used as is, so
 * a deployment that sets `sesFrom` keeps control of it.
 */
export function mailFrom(from: string, brand: Pick<Brand, "name" | "nameSource">): string {
  if (brand.nameSource !== "platform") return from;
  const address = /<([^<>]+)>\s*$/.exec(from)?.[1] ?? from;
  return `${encodeDisplayName(brand.name)} <${address.trim()}>`;
}
