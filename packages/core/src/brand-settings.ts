import { createHash } from "node:crypto";

import {
  brandBlobKey,
  brandColorProblem,
  brandNameProblem,
  checkBrandImage,
  describeBrandImageRules,
  resolveBrand,
  type Brand,
  type BrandImageKind,
  type DeploymentBrand,
  type PlatformBrand
} from "@flagstage/config";
import { brandSettings, type Database } from "@flagstage/db";
import { eq } from "drizzle-orm";

import { can, type Principal } from "./policy";

/** Singleton row. Absent means every field falls back to the deployment config. */
export const BRAND_SETTINGS_ID = "platform";

export type BrandSettingsField =
  "forbidden" | "productName" | "logo" | "favicon" | "primaryColor" | "accentColor";

export class BrandSettingsError extends Error {
  readonly field: BrandSettingsField;

  constructor(field: BrandSettingsField, message: string) {
    super(message);
    this.name = "BrandSettingsError";
    this.field = field;
  }
}

/** The part of a blob store this module needs. `BlobStore` satisfies it. */
export type BrandStore = {
  put(key: string, body: Uint8Array, contentType?: string): Promise<void>;
  delete(key: string): Promise<void>;
};

export type StoredBrand = PlatformBrand & {
  logoType: string | null;
  faviconType: string | null;
};

const EMPTY: StoredBrand = {
  productName: null,
  hideWordmark: null,
  logo: null,
  favicon: null,
  logoType: null,
  faviconType: null,
  primaryColor: null,
  accentColor: null
};

export async function getBrandSettings(db: Database): Promise<StoredBrand> {
  const rows = await db
    .select()
    .from(brandSettings)
    .where(eq(brandSettings.id, BRAND_SETTINGS_ID))
    .limit(1);
  const row = rows[0];
  if (!row) return EMPTY;
  return {
    productName: row.productName,
    hideWordmark: row.hideWordmark,
    logo: row.logoVersion && row.logoType ? { version: row.logoVersion } : null,
    favicon: row.faviconVersion && row.faviconType ? { version: row.faviconVersion } : null,
    logoType: row.logoType,
    faviconType: row.faviconType,
    primaryColor: row.primaryColor,
    accentColor: row.accentColor
  };
}

/** Platform setting, then deployment config, then the Flagstage defaults. */
export async function loadBrand(db: Database, deployment?: DeploymentBrand | null): Promise<Brand> {
  return resolveBrand({ platform: await getBrandSettings(db), deployment });
}

export type BrandInput = {
  /** Blank clears it, so the deployment name or "Flagstage" shows. */
  productName: string;
  hideWordmark: boolean;
  /** `#rrggbb`. Blank clears it, so the neutral color shows. */
  primaryColor?: string;
  accentColor?: string;
  /** Absent keeps the saved image. */
  logo?: Uint8Array;
  removeLogo?: boolean;
  favicon?: Uint8Array;
  removeFavicon?: boolean;
};

function version(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex").slice(0, 12);
}

/**
 * Save the platform branding. Platform admins only (`org.manage`). Everything
 * is checked before anything is written, so a rejected upload changes nothing.
 */
export async function updateBrandSettings(
  db: Database,
  store: BrandStore,
  actor: Principal,
  input: BrandInput
): Promise<void> {
  if (!can(actor, "org.manage")) {
    throw new BrandSettingsError("forbidden", "Only a platform admin can change branding.");
  }
  const name = input.productName.trim();
  if (name) {
    const problem = brandNameProblem(name);
    if (problem) throw new BrandSettingsError("productName", problem);
  }
  const colors: Record<"primary" | "accent", string | null> = { primary: null, accent: null };
  for (const kind of ["primary", "accent"] as const) {
    const value = (input[`${kind}Color`] ?? "").trim().toLowerCase();
    if (!value) continue;
    const problem = brandColorProblem(kind, value);
    if (problem) throw new BrandSettingsError(`${kind}Color`, problem);
    colors[kind] = value;
  }
  const images: Partial<Record<BrandImageKind, { bytes: Uint8Array; type: string }>> = {};
  for (const kind of ["logo", "favicon"] as const) {
    const bytes = input[kind];
    if (!bytes) continue;
    const type = checkBrandImage(kind, bytes);
    if (!type) throw new BrandSettingsError(kind, describeBrandImageRules(kind));
    images[kind] = { bytes, type };
  }
  const current = await getBrandSettings(db);
  const next = {
    logoType: current.logoType,
    logoVersion: current.logo?.version ?? null,
    faviconType: current.faviconType,
    faviconVersion: current.favicon?.version ?? null
  };
  const removed: BrandImageKind[] = [];
  for (const kind of ["logo", "favicon"] as const) {
    const image = images[kind];
    if (image) {
      await store.put(brandBlobKey(kind), image.bytes, image.type);
      next[`${kind}Type`] = image.type;
      next[`${kind}Version`] = version(image.bytes);
    } else if (input[kind === "logo" ? "removeLogo" : "removeFavicon"]) {
      next[`${kind}Type`] = null;
      next[`${kind}Version`] = null;
      removed.push(kind);
    }
  }
  const now = new Date();
  const values = {
    productName: name || null,
    hideWordmark: input.hideWordmark,
    primaryColor: colors.primary,
    accentColor: colors.accent,
    ...next,
    updatedAt: now,
    updatedBy: actor.id
  };
  await db
    .insert(brandSettings)
    .values({ id: BRAND_SETTINGS_ID, ...values })
    .onConflictDoUpdate({ target: brandSettings.id, set: values });
  for (const kind of removed) await store.delete(brandBlobKey(kind));
}

/** Drop every platform value, so the deployment config and the defaults show. */
export async function resetBrandSettings(
  db: Database,
  store: BrandStore,
  actor: Principal
): Promise<void> {
  if (!can(actor, "org.manage")) {
    throw new BrandSettingsError("forbidden", "Only a platform admin can change branding.");
  }
  await db.delete(brandSettings).where(eq(brandSettings.id, BRAND_SETTINGS_ID));
  for (const kind of ["logo", "favicon"] as const) await store.delete(brandBlobKey(kind));
}
