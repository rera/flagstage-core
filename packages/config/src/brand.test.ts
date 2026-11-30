import { describe, expect, it } from "vitest";

import { fileConfigSchema } from "./file";

import {
  BRAND_IMAGE_MAX_BYTES,
  brandNameProblem,
  checkBrandImage,
  mailFrom,
  resolveBrand
} from "./brand";

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
const ico = new Uint8Array([0x00, 0x00, 0x01, 0x00, 0x01, 0x00]);
const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>');

describe("resolveBrand", () => {
  it("falls back to the Flagstage defaults", () => {
    expect(resolveBrand({})).toEqual({
      name: "Flagstage",
      title: "Flagstage Core",
      nameSource: "default",
      logoUrl: null,
      faviconUrl: null,
      showName: true
    });
  });

  it("uses the deployment config when nothing is saved", () => {
    const brand = resolveBrand({
      deployment: { name: "Acme Sites", logo: "brand/logo.svg", favicon: "brand/icon.png" }
    });
    expect(brand).toMatchObject({
      name: "Acme Sites",
      title: "Acme Sites",
      nameSource: "deployment",
      logoUrl: "/brand/logo",
      faviconUrl: "/brand/favicon"
    });
  });

  it("keeps the Core title when the deployment names the product Flagstage", () => {
    expect(resolveBrand({ deployment: { name: "Flagstage" } }).title).toBe("Flagstage Core");
  });

  it("lets a saved value win, field by field", () => {
    const brand = resolveBrand({
      platform: {
        productName: "Platform Name",
        hideWordmark: null,
        logo: { version: "abc123" },
        favicon: null
      },
      deployment: { name: "Acme Sites", logo: "brand/logo.svg", favicon: "brand/icon.png" }
    });
    expect(brand.name).toBe("Platform Name");
    expect(brand.nameSource).toBe("platform");
    expect(brand.logoUrl).toBe("/brand/logo?v=abc123");
    expect(brand.faviconUrl).toBe("/brand/favicon");
  });

  it("ignores a blank saved name", () => {
    const brand = resolveBrand({
      platform: { productName: "  ", hideWordmark: null, logo: null, favicon: null },
      deployment: { name: "Acme Sites" }
    });
    expect(brand.name).toBe("Acme Sites");
  });

  it("hides the name only when there is a logo to stand in for it", () => {
    const platform = { productName: null, hideWordmark: true, logo: null, favicon: null };
    expect(resolveBrand({ platform }).showName).toBe(true);
    expect(resolveBrand({ platform: { ...platform, logo: { version: "v1" } } }).showName).toBe(
      false
    );
    expect(
      resolveBrand({ deployment: { name: "Acme Sites", logo: "l.png", hideWordmark: true } })
        .showName
    ).toBe(false);
  });

  it("lets a saved show-the-name override a deployment that hides it", () => {
    const brand = resolveBrand({
      platform: { productName: null, hideWordmark: false, logo: null, favicon: null },
      deployment: { name: "Acme Sites", logo: "l.png", hideWordmark: true }
    });
    expect(brand.showName).toBe(true);
  });
});

describe("checkBrandImage", () => {
  it("accepts raster logos by their bytes", () => {
    expect(checkBrandImage("logo", png)).toBe("image/png");
    expect(checkBrandImage("logo", jpeg)).toBe("image/jpeg");
    expect(checkBrandImage("logo", webp)).toBe("image/webp");
  });

  it("accepts PNG and ICO favicons only", () => {
    expect(checkBrandImage("favicon", png)).toBe("image/png");
    expect(checkBrandImage("favicon", ico)).toBe("image/x-icon");
    expect(checkBrandImage("favicon", jpeg)).toBeNull();
    expect(checkBrandImage("logo", ico)).toBeNull();
  });

  it("refuses SVG, empty, and unknown files", () => {
    expect(checkBrandImage("logo", svg)).toBeNull();
    expect(checkBrandImage("favicon", svg)).toBeNull();
    expect(checkBrandImage("logo", new Uint8Array())).toBeNull();
    expect(checkBrandImage("logo", new TextEncoder().encode("GIF89a"))).toBeNull();
  });

  it("refuses a file over the size limit", () => {
    const big = new Uint8Array(BRAND_IMAGE_MAX_BYTES.logo + 1);
    big.set(png);
    expect(checkBrandImage("logo", big)).toBeNull();
    big.set(png);
    expect(checkBrandImage("logo", big.subarray(0, BRAND_IMAGE_MAX_BYTES.logo))).toBe("image/png");
  });
});

describe("brandNameProblem", () => {
  it("accepts an ordinary name", () => {
    expect(brandNameProblem("Acme Sites")).toBeNull();
  });

  it("refuses names that could break a header or the page", () => {
    expect(brandNameProblem("")).not.toBeNull();
    expect(brandNameProblem("x".repeat(61))).not.toBeNull();
    expect(brandNameProblem("Acme\r\nBcc: a@example.com")).not.toBeNull();
    expect(brandNameProblem('Acme "Sites"')).not.toBeNull();
    expect(brandNameProblem("Acme <Sites>")).not.toBeNull();
  });
});

describe("mailFrom", () => {
  const from = "Flagstage <noreply@sites.example.com>";

  it("keeps the configured sender unless the platform set a name", () => {
    expect(mailFrom(from, { name: "Acme Sites", nameSource: "deployment" })).toBe(from);
    expect(mailFrom(from, { name: "Flagstage", nameSource: "default" })).toBe(from);
  });

  it("replaces the display name with the saved product name", () => {
    expect(mailFrom(from, { name: "Acme Sites", nameSource: "platform" })).toBe(
      '"Acme Sites" <noreply@sites.example.com>'
    );
    expect(mailFrom("noreply@sites.example.com", { name: "Acme", nameSource: "platform" })).toBe(
      '"Acme" <noreply@sites.example.com>'
    );
  });

  it("encodes a non-ASCII name", () => {
    const result = mailFrom(from, { name: "Café Sites", nameSource: "platform" });
    expect(result).toMatch(/^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?= <noreply@sites\.example\.com>$/);
  });
});

describe("deployment config", () => {
  const base = {
    domain: "sites.example.com",
    orgName: "Example Organization",
    adminEmail: "admin@example.com",
    bedrockModelId: "amazon.nova-micro-v1:0",
    region: "us-west-2",
    sesFrom: "Acme Sites <noreply@sites.example.com>"
  };

  it("can preset the name, logo, favicon, and wordmark", () => {
    const parsed = fileConfigSchema.parse({
      ...base,
      brand: {
        name: "Acme Sites",
        logo: "brand/logo.png",
        favicon: "brand/favicon.ico",
        hideWordmark: true,
        color: "#b4361f"
      }
    });
    expect(resolveBrand({ deployment: parsed.brand })).toMatchObject({
      name: "Acme Sites",
      logoUrl: "/brand/logo",
      faviconUrl: "/brand/favicon",
      showName: false
    });
  });

  it("still accepts a brand block without the new fields", () => {
    expect(() =>
      fileConfigSchema.parse({ ...base, brand: { name: "Acme Sites", color: "#b4361f" } })
    ).not.toThrow();
  });
});
