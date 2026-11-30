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
  primaryColor?: string | null;
  accentColor?: string | null;
};

export type DeploymentBrand = {
  name: string;
  logo?: string;
  favicon?: string;
  hideWordmark?: boolean;
  primaryColor?: string;
  accentColor?: string;
};

export type Brand = {
  name: string;
  /** Page title. The Flagstage default keeps "Core". */
  title: string;
  nameSource: "platform" | "deployment" | "default";
  logoUrl: string | null;
  /** False for an SVG logo, which most mail clients do not draw. */
  logoRaster: boolean;
  faviconUrl: string | null;
  /** The browser tab icon: the favicon, else a raster logo. Null keeps the browser default. */
  iconUrl: string | null;
  /** The home-screen icon. Needs a raster image, so only a raster logo. */
  appleIconUrl: string | null;
  /**
   * What stands in the logo slot: the logo, the Flagstage mark while the name is
   * still Flagstage, or the product name as text.
   */
  mark: "logo" | "flagstage" | "name";
  /** Show the name beside the logo. Never false without a logo to stand in for it. */
  showName: boolean;
  /** CSS for the color tokens. Empty when no valid color is set, so the neutral defaults apply. */
  css: string;
};

export type BrandColorKind = "primary" | "accent";

const HEX = /^#[0-9a-f]{6}$/;

function luminance(hex: string): number {
  const channel = (offset: number) => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(first: string, second: string): number {
  const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (light! + 0.05) / (dark! + 0.05);
}

/** Black or white, whichever reads better on the color. */
function readableOn(hex: string): string {
  return contrast(hex, "#ffffff") >= contrast(hex, "#111111") ? "#ffffff" : "#111111";
}

/**
 * Null when the color is usable. The primary color is also used for links and
 * focus rings on a white page, so it has to be dark enough to read there.
 */
export function brandColorProblem(kind: BrandColorKind, value: string): string | null {
  if (!HEX.test(value.toLowerCase())) return "Use a color like #1f4d3a.";
  if (kind === "primary" && contrast(value.toLowerCase(), "#ffffff") < 4.5) {
    return "Choose a darker primary color. It has to be readable on white.";
  }
  return null;
}

/** The normalized color, or null to use the neutral default. */
function usableColor(kind: BrandColorKind, value: string | null | undefined): string | null {
  const color = value?.trim().toLowerCase();
  return color && brandColorProblem(kind, color) === null ? color : null;
}

function colorTokens(primary: string | null, accent: string | null): string {
  const rules: string[] = [];
  if (primary) {
    rules.push(
      `--primary:${primary}`,
      `--primary-foreground:${readableOn(primary)}`,
      `--ring:${primary}`
    );
  }
  if (accent) {
    rules.push(
      `--brand-signal:${accent}`,
      `--brand-signal-foreground:${readableOn(accent)}`,
      `--accent:color-mix(in srgb,${accent} 12%,white)`,
      `--accent-foreground:color-mix(in srgb,${accent} 70%,black)`
    );
  }
  return rules.length > 0 ? `:root{${rules.join(";")}}` : "";
}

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
  const logoRaster = platform?.logo ? true : !/\.svg$/i.test(deployment?.logo ?? "");
  const faviconUrl = platform?.favicon
    ? `/brand/favicon?v=${encodeURIComponent(platform.favicon.version)}`
    : deployment?.favicon
      ? "/brand/favicon"
      : null;
  const hideWordmark = platform?.hideWordmark ?? deployment?.hideWordmark ?? false;
  const primary =
    usableColor("primary", platform?.primaryColor) ??
    usableColor("primary", deployment?.primaryColor);
  const accent =
    usableColor("accent", platform?.accentColor) ?? usableColor("accent", deployment?.accentColor);
  return {
    name,
    title: name === DEFAULT_BRAND_NAME ? DEFAULT_BRAND_TITLE : name,
    nameSource,
    logoUrl,
    logoRaster,
    faviconUrl,
    iconUrl: faviconUrl ?? (logoRaster ? logoUrl : null),
    appleIconUrl: logoRaster ? logoUrl : null,
    mark: logoUrl ? "logo" : name === DEFAULT_BRAND_NAME ? "flagstage" : "name",
    showName: !(hideWordmark && logoUrl),
    css: colorTokens(primary, accent)
  };
}

function encodeDisplayName(name: string): string {
  if (/^[\u0020-\u007e]*$/.test(name)) return `"${name.replace(/(["\\])/g, "\\$1")}"`;
  return `=?UTF-8?B?${Buffer.from(name, "utf8").toString("base64")}?=`;
}

/**
 * The From header for mail the app sends. A name a platform admin saved
 * replaces the display name. A name the deployment config sets replaces a
 * display name that still says Flagstage, or adds one to a bare address, but
 * leaves a display name the operator wrote themselves. With no branding set
 * the configured sender is used as is.
 */
export function mailFrom(from: string, brand: Pick<Brand, "name" | "nameSource">): string {
  if (brand.nameSource === "default") return from;
  const parts = /^\s*"?([^"<]*?)"?\s*<([^<>]+)>\s*$/.exec(from);
  const display = parts?.[1]?.trim() ?? "";
  const address = (parts?.[2] ?? from).trim();
  if (
    brand.nameSource === "deployment" &&
    display &&
    display.toLowerCase() !== DEFAULT_BRAND_NAME.toLowerCase()
  ) {
    return from;
  }
  return `${encodeDisplayName(brand.name)} <${address}>`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * The HTML part of a transactional email. The logo is held inside a box with a
 * maximum height and width and keeps its shape; with no usable logo the product
 * name stands in as text. `origin` is the public address of the app, because a
 * mail client loads the image from there.
 */
export function brandedEmailHtml(input: {
  brand: Pick<Brand, "name" | "logoUrl" | "logoRaster">;
  origin: string;
  text: string;
}): string {
  const { brand } = input;
  const header =
    brand.logoUrl && brand.logoRaster
      ? `<img src="${escapeHtml(new URL(brand.logoUrl, input.origin).toString())}" alt="${escapeHtml(brand.name)}" style="display:block;height:auto;width:auto;max-height:40px;max-width:200px;border:0">`
      : `<div style="font-size:20px;font-weight:600">${escapeHtml(brand.name)}</div>`;
  const body = escapeHtml(input.text)
    .replace(/https?:\/\/[^\s<]+/g, (url) => `<a href="${url}">${url}</a>`)
    .replace(/\n/g, "<br>");
  return `<!doctype html><html><body style="margin:0;padding:24px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1b1f2a"><div style="margin-bottom:20px">${header}</div><div>${body}</div></body></html>`;
}
