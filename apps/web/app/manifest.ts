import type { MetadataRoute } from "next";

import { t } from "@flagstage/ui";

import { currentBrand } from "../src/brand";
import { brandManifest } from "../src/brand-metadata";

export const dynamic = "force-dynamic";

export default async function manifest(): Promise<MetadataRoute.Manifest> {
  return brandManifest(await currentBrand(), t("app.tagline"));
}
