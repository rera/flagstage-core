import { readFileSync } from "node:fs";
import { extname } from "node:path";

import { brandBlobKey, loadConfig, resolveBrandLogo, type BrandImageKind } from "@flagstage/config";
import { getBrandSettings } from "@flagstage/core";
import { createBlobStore } from "@flagstage/storage";

import { database } from "./guard";

const types: Record<string, string> = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon"
};

function respond(body: Uint8Array, type: string) {
  return new Response(Buffer.from(body), {
    headers: {
      "content-type": type,
      "cache-control": "private, max-age=60",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox"
    }
  });
}

/**
 * The saved platform image if there is one, else the file the deployment config
 * names. Public: the sign-in page shows it before anyone is signed in.
 */
export async function serveBrandImage(kind: BrandImageKind): Promise<Response> {
  const config = loadConfig();
  try {
    const saved = await getBrandSettings(database());
    const type = kind === "logo" ? saved.logoType : saved.faviconType;
    if (type) {
      const stored = await createBlobStore(config).get(brandBlobKey(kind));
      if (stored) return respond(stored.body, type);
    }
  } catch {
    // Fall through to the deployment image when the saved one cannot be read.
  }
  const file = config.product?.brand[kind];
  const path = config.productPath && file ? resolveBrandLogo(config.productPath, file) : undefined;
  if (!path) return new Response("Not found", { status: 404 });
  return respond(
    readFileSync(path),
    types[extname(path).toLowerCase()] ?? "application/octet-stream"
  );
}
