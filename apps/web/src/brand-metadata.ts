import type { Metadata, MetadataRoute } from "next";

import type { Brand } from "@flagstage/config";

/**
 * Every name and icon in the document head comes from the brand, so a
 * white-labelled install never shows Flagstage in a tab, a share card, or an
 * installed app. `origin` makes the image addresses absolute for share cards.
 */
export function brandMetadata(brand: Brand, description: string, origin?: string): Metadata {
  const image = brand.logoUrl && brand.logoRaster ? brand.logoUrl : null;
  return {
    metadataBase: origin ? new URL(origin) : undefined,
    title: { default: brand.title, template: `%s · ${brand.name}` },
    description,
    applicationName: brand.name,
    appleWebApp: { title: brand.name },
    openGraph: {
      type: "website",
      siteName: brand.name,
      title: brand.title,
      description,
      images: image ? [image] : undefined
    },
    twitter: {
      card: "summary",
      title: brand.title,
      description,
      images: image ? [image] : undefined
    },
    icons: {
      icon: brand.iconUrl ?? undefined,
      apple: brand.appleIconUrl ?? undefined
    }
  };
}

const SHORT_NAME_MAX = 12;

/** Whole words that fit the home-screen label, or the start of one long word. */
function shortName(name: string): string {
  const words = name.split(/\s+/).filter(Boolean);
  let out = "";
  for (const word of words) {
    const next = out ? `${out} ${word}` : word;
    if (Array.from(next).length > SHORT_NAME_MAX) break;
    out = next;
  }
  return out || Array.from(name).slice(0, SHORT_NAME_MAX).join("");
}

export function brandManifest(brand: Brand, description: string): MetadataRoute.Manifest {
  const icon = brand.appleIconUrl ?? brand.iconUrl;
  return {
    name: brand.title,
    short_name: shortName(brand.name),
    description,
    start_url: "/",
    display: "standalone",
    background_color: "#ffffff",
    icons: icon ? [{ src: icon, sizes: "any" }] : []
  };
}
