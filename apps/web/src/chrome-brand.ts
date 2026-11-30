import { loadConfig } from "@flagstage/config";

export type ChromeBrand = {
  name: string;
  logoSrc: string | null;
  /** Optional #rrggbb primary. Unset keeps the product defaults. */
  primary?: string;
};

/**
 * Name, logo and primary color for the shell and the auth pages. They come from the deployment
 * config's brand block when there is one, and fall back to the Flagstage defaults when the config
 * is missing or incomplete. This is the one place a platform-level branding setting plugs in; the
 * color is applied as CSS variables by the root layout, never per component.
 */
export function chromeBrand(): ChromeBrand {
  const brand: ChromeBrand = { name: "Flagstage", logoSrc: null };
  try {
    const product = loadConfig().product;
    if (product) {
      brand.name = product.brand.name || brand.name;
      if (product.brand.logo) brand.logoSrc = "/brand/logo";
    }
  } catch {
    // Pages still render when configuration is incomplete.
  }
  return brand;
}
