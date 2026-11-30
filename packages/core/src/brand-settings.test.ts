import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";

import { brandBlobKey } from "@flagstage/config";
import type { Database } from "@flagstage/db";
import * as fullSchema from "@flagstage/db";

import {
  BrandSettingsError,
  getBrandSettings,
  loadBrand,
  resetBrandSettings,
  updateBrandSettings,
  type BrandStore
} from "./brand-settings";
import type { Principal } from "./policy";

const admin: Principal = { id: "admin-1", orgRole: "admin", memberships: [] };
const accountAdmin: Principal = {
  id: "acct-1",
  orgRole: "none",
  memberships: [{ accountId: "acct", role: "account_admin" }]
};
const disabledAdmin: Principal = { ...admin, disabled: true };
const siteOwner: Principal = {
  id: "owner-1",
  orgRole: "none",
  memberships: [],
  siteGrants: [{ siteId: "site", accountId: "acct", role: "owner" }]
};

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const ico = new Uint8Array([0x00, 0x00, 0x01, 0x00, 0x01, 0x00]);
const svg = new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>");

async function database() {
  const client = new PGlite();
  const sqlText = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "../../db/drizzle/0015_brand_settings.sql"),
    "utf8"
  );
  await client.exec(sqlText.split("--> statement-breakpoint")[0] ?? sqlText);
  const db = drizzle(client, { schema: fullSchema }) as unknown as Database;
  return { db, client };
}

function memoryStore() {
  const files = new Map<string, { body: Uint8Array; type?: string }>();
  const store: BrandStore = {
    async put(key, body, type) {
      files.set(key, { body, type });
    },
    async delete(key) {
      files.delete(key);
    }
  };
  return { files, store };
}

async function expectRejected(promise: Promise<unknown>, field: string) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  );
  expect(error).toBeInstanceOf(BrandSettingsError);
  expect((error as BrandSettingsError).field).toBe(field);
}

describe("brand settings", () => {
  it("falls back to the deployment config, then to the Flagstage defaults", async () => {
    const { db, client } = await database();
    try {
      expect(await getBrandSettings(db)).toMatchObject({ productName: null, logo: null });
      expect((await loadBrand(db)).name).toBe("Flagstage");
      const brand = await loadBrand(db, { name: "Acme Sites", logo: "brand/logo.svg" });
      expect(brand).toMatchObject({ name: "Acme Sites", logoUrl: "/brand/logo" });
    } finally {
      await client.close();
    }
  });

  it("stores the name and images, and a saved value wins over the deployment", async () => {
    const { db, client } = await database();
    const { files, store } = memoryStore();
    try {
      await updateBrandSettings(db, store, admin, {
        productName: "  Platform Name  ",
        hideWordmark: true,
        logo: png,
        favicon: ico
      });
      expect(files.get(brandBlobKey("logo"))).toMatchObject({ type: "image/png" });
      expect(files.get(brandBlobKey("favicon"))).toMatchObject({ type: "image/x-icon" });
      const brand = await loadBrand(db, { name: "Acme Sites", logo: "brand/logo.svg" });
      expect(brand.name).toBe("Platform Name");
      expect(brand.nameSource).toBe("platform");
      expect(brand.logoUrl).toMatch(/^\/brand\/logo\?v=[0-9a-f]{12}$/);
      expect(brand.faviconUrl).toMatch(/^\/brand\/favicon\?v=[0-9a-f]{12}$/);
      expect(brand.showName).toBe(false);
    } finally {
      await client.close();
    }
  });

  it("keeps a saved image when the form sends none, and replaces or removes it on request", async () => {
    const { db, client } = await database();
    const { files, store } = memoryStore();
    try {
      await updateBrandSettings(db, store, admin, {
        productName: "One",
        hideWordmark: false,
        logo: png
      });
      const first = (await getBrandSettings(db)).logo?.version;
      await updateBrandSettings(db, store, admin, { productName: "Two", hideWordmark: false });
      expect((await getBrandSettings(db)).logo?.version).toBe(first);
      const other = new Uint8Array([...png, 9, 9]);
      await updateBrandSettings(db, store, admin, {
        productName: "Two",
        hideWordmark: false,
        logo: other
      });
      expect((await getBrandSettings(db)).logo?.version).not.toBe(first);
      await updateBrandSettings(db, store, admin, {
        productName: "",
        hideWordmark: false,
        removeLogo: true
      });
      const after = await getBrandSettings(db);
      expect(after.logo).toBeNull();
      expect(after.productName).toBeNull();
      expect(files.has(brandBlobKey("logo"))).toBe(false);
    } finally {
      await client.close();
    }
  });

  it("refuses anyone who is not a platform admin and writes nothing", async () => {
    const { db, client } = await database();
    const { files, store } = memoryStore();
    try {
      for (const actor of [accountAdmin, siteOwner, disabledAdmin]) {
        await expectRejected(
          updateBrandSettings(db, store, actor, {
            productName: "Nope",
            hideWordmark: false,
            logo: png
          }),
          "forbidden"
        );
        await expectRejected(resetBrandSettings(db, store, actor), "forbidden");
      }
      expect(files.size).toBe(0);
      expect((await getBrandSettings(db)).productName).toBeNull();
    } finally {
      await client.close();
    }
  });

  it("refuses an SVG, a wrong type, an oversize file, and a bad name without changing anything", async () => {
    const { db, client } = await database();
    const { files, store } = memoryStore();
    try {
      const input = { productName: "Acme", hideWordmark: false };
      await expectRejected(updateBrandSettings(db, store, admin, { ...input, logo: svg }), "logo");
      await expectRejected(
        updateBrandSettings(db, store, admin, { ...input, favicon: svg }),
        "favicon"
      );
      await expectRejected(updateBrandSettings(db, store, admin, { ...input, logo: ico }), "logo");
      const big = new Uint8Array(600 * 1024);
      big.set(png);
      await expectRejected(updateBrandSettings(db, store, admin, { ...input, logo: big }), "logo");
      await expectRejected(
        updateBrandSettings(db, store, admin, { ...input, productName: "Bad\r\nName", logo: png }),
        "productName"
      );
      expect(files.size).toBe(0);
      expect((await getBrandSettings(db)).productName).toBeNull();
    } finally {
      await client.close();
    }
  });

  it("stores brand colors, normalized, and refuses a bad or unreadable one without writing", async () => {
    const { db, client } = await database();
    const { store } = memoryStore();
    try {
      const input = { productName: "", hideWordmark: false };
      await updateBrandSettings(db, store, admin, {
        ...input,
        primaryColor: " #7A1FA2 ",
        accentColor: "#FFD400"
      });
      expect(await getBrandSettings(db)).toMatchObject({
        primaryColor: "#7a1fa2",
        accentColor: "#ffd400"
      });
      const css = (await loadBrand(db)).css;
      expect(css).toContain("--primary:#7a1fa2");
      expect(css).toContain("--brand-signal:#ffd400");
      for (const bad of ["red", "#12", "#7a1fa2;x", "#ffd400"]) {
        await expectRejected(
          updateBrandSettings(db, store, admin, { ...input, primaryColor: bad }),
          "primaryColor"
        );
      }
      await expectRejected(
        updateBrandSettings(db, store, admin, { ...input, accentColor: "rgb(0,0,0)" }),
        "accentColor"
      );
      expect(await getBrandSettings(db)).toMatchObject({ primaryColor: "#7a1fa2" });
      await updateBrandSettings(db, store, admin, input);
      expect((await loadBrand(db)).css).toBe("");
    } finally {
      await client.close();
    }
  });

  it("refuses colors from anyone who is not a platform admin", async () => {
    const { db, client } = await database();
    const { store } = memoryStore();
    try {
      await expectRejected(
        updateBrandSettings(db, store, accountAdmin, {
          productName: "",
          hideWordmark: false,
          primaryColor: "#7a1fa2"
        }),
        "forbidden"
      );
      expect((await getBrandSettings(db)).primaryColor).toBeNull();
    } finally {
      await client.close();
    }
  });

  it("resets to the deployment defaults and removes the stored images", async () => {
    const { db, client } = await database();
    const { files, store } = memoryStore();
    try {
      await updateBrandSettings(db, store, admin, {
        productName: "Platform Name",
        hideWordmark: true,
        logo: png,
        favicon: ico
      });
      await resetBrandSettings(db, store, admin);
      expect(files.size).toBe(0);
      expect((await loadBrand(db, { name: "Acme Sites" })).name).toBe("Acme Sites");
    } finally {
      await client.close();
    }
  });
});
