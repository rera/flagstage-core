import { cache } from "react";

import { loadConfig, resolveBrand, type Brand } from "@flagstage/config";
import { loadBrand } from "@flagstage/core";

import { database } from "./guard";

/**
 * The brand every surface reads. A missing database or config never stops a
 * page from rendering: the layers that can be read still apply, and the rest
 * fall back to the Flagstage defaults.
 */
export async function brandNow(): Promise<Brand> {
  let deployment;
  try {
    deployment = loadConfig().product?.brand;
  } catch {
    // Config problems show up at start-up. Branding falls back instead of failing a page.
  }
  if (process.env.NEXT_PHASE === "phase-production-build") return resolveBrand({ deployment });
  try {
    return await loadBrand(database(), deployment);
  } catch {
    return resolveBrand({ deployment });
  }
}

/** One lookup per request, shared by the layout, the shell, and the page. */
export const currentBrand = cache(brandNow);
