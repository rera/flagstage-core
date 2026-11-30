import { describe, expect, it } from "vitest";

import { fileConfigSchema } from "./file";

import {
  BRAND_IMAGE_MAX_BYTES,
  brandColorProblem,
  brandNameProblem,
  brandedEmailHtml,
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
      logoRaster: true,
      faviconUrl: null,
      iconUrl: null,
      appleIconUrl: null,
      mark: "flagstage",
      showName: true,
      css: ""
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

  it("keeps the configured sender when no branding is set", () => {
    expect(mailFrom(from, { name: "Flagstage", nameSource: "default" })).toBe(from);
  });

  it("replaces the display name with a name the platform saved", () => {
    expect(mailFrom(from, { name: "Acme Sites", nameSource: "platform" })).toBe(
      '"Acme Sites" <noreply@sites.example.com>'
    );
    expect(mailFrom("noreply@sites.example.com", { name: "Acme", nameSource: "platform" })).toBe(
      '"Acme" <noreply@sites.example.com>'
    );
    expect(
      mailFrom("Ops Desk <noreply@sites.example.com>", { name: "Acme", nameSource: "platform" })
    ).toBe('"Acme" <noreply@sites.example.com>');
  });

  it("replaces a display name that still says Flagstage when the deployment names the product", () => {
    const brand = { name: "Acme Sites", nameSource: "deployment" } as const;
    expect(mailFrom(from, brand)).toBe('"Acme Sites" <noreply@sites.example.com>');
    expect(mailFrom("noreply@sites.example.com", brand)).toBe(
      '"Acme Sites" <noreply@sites.example.com>'
    );
  });

  it("leaves a display name the operator wrote for a deployment brand", () => {
    const own = "Acme Mailer <noreply@sites.example.com>";
    expect(mailFrom(own, { name: "Acme Sites", nameSource: "deployment" })).toBe(own);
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
        primaryColor: "#1f4d3a",
        accentColor: "#b4361f",
        color: "#b4361f"
      }
    });
    expect(resolveBrand({ deployment: parsed.brand })).toMatchObject({
      name: "Acme Sites",
      logoUrl: "/brand/logo",
      faviconUrl: "/brand/favicon",
      showName: false
    });
    expect(resolveBrand({ deployment: parsed.brand }).css).toContain("--primary:#1f4d3a");
  });

  it("refuses a malformed color in the file", () => {
    expect(() =>
      fileConfigSchema.parse({
        ...base,
        brand: { name: "A", color: "#b4361f", primaryColor: "red" }
      })
    ).toThrow();
  });

  it("still accepts a brand block without the new fields", () => {
    expect(() =>
      fileConfigSchema.parse({ ...base, brand: { name: "Acme Sites", color: "#b4361f" } })
    ).not.toThrow();
  });
});

describe("the logo slot", () => {
  it("shows the Flagstage mark only while the name is Flagstage", () => {
    expect(resolveBrand({}).mark).toBe("flagstage");
    expect(resolveBrand({ deployment: { name: "Flagstage" } }).mark).toBe("flagstage");
  });

  it("falls back to the product name as text when no logo is set", () => {
    const brand = resolveBrand({ deployment: { name: "Acme Sites" } });
    expect(brand.mark).toBe("name");
    expect(brand.showName).toBe(true);
    expect(
      resolveBrand({
        platform: { productName: "Acme", hideWordmark: true, logo: null, favicon: null }
      })
    ).toMatchObject({
      mark: "name",
      showName: true
    });
  });

  it("uses the logo when there is one", () => {
    expect(resolveBrand({ deployment: { name: "Acme Sites", logo: "brand/logo.svg" } }).mark).toBe(
      "logo"
    );
  });

  it("uses the favicon, else a raster logo, for the tab icon, and a raster logo for the home screen", () => {
    const none = resolveBrand({});
    expect(none.iconUrl).toBeNull();
    expect(none.appleIconUrl).toBeNull();
    const png = resolveBrand({ deployment: { name: "A", logo: "l.png" } });
    expect(png.iconUrl).toBe("/brand/logo");
    expect(png.appleIconUrl).toBe("/brand/logo");
    const both = resolveBrand({ deployment: { name: "A", logo: "l.png", favicon: "f.ico" } });
    expect(both.iconUrl).toBe("/brand/favicon");
    expect(both.appleIconUrl).toBe("/brand/logo");
    const svg = resolveBrand({ deployment: { name: "A", logo: "l.svg" } });
    expect(svg.iconUrl).toBeNull();
    expect(svg.appleIconUrl).toBeNull();
  });

  it("marks an SVG deployment logo as unsafe for email", () => {
    expect(resolveBrand({ deployment: { name: "A", logo: "brand/logo.svg" } }).logoRaster).toBe(
      false
    );
    expect(resolveBrand({ deployment: { name: "A", logo: "brand/logo.png" } }).logoRaster).toBe(
      true
    );
  });
});

describe("brand colors", () => {
  it("emits no css, so the neutral defaults apply, when no color is set", () => {
    expect(resolveBrand({}).css).toBe("");
    expect(resolveBrand({ deployment: { name: "Acme Sites" } }).css).toBe("");
  });

  it("maps the primary color onto the primary, foreground, and ring tokens", () => {
    const { css } = resolveBrand({
      platform: {
        productName: null,
        hideWordmark: null,
        logo: null,
        favicon: null,
        primaryColor: "#7A1FA2"
      }
    });
    expect(css).toContain("--primary:#7a1fa2");
    expect(css).toContain("--primary-foreground:#ffffff");
    expect(css).toContain("--ring:#7a1fa2");
    expect(css).not.toContain("--brand-signal");
  });

  it("maps the accent color onto the signal and accent tokens, with a readable foreground", () => {
    const { css } = resolveBrand({
      platform: {
        productName: null,
        hideWordmark: null,
        logo: null,
        favicon: null,
        accentColor: "#ffd400"
      }
    });
    expect(css).toContain("--brand-signal:#ffd400");
    expect(css).toContain("--brand-signal-foreground:#111111");
    expect(css).toContain("--accent:");
    expect(css).not.toContain("--primary");
  });

  it("lets a saved color win over the deployment color", () => {
    const css = resolveBrand({
      platform: {
        productName: null,
        hideWordmark: null,
        logo: null,
        favicon: null,
        primaryColor: "#7a1fa2"
      },
      deployment: { name: "Acme Sites", primaryColor: "#1f4d3a", accentColor: "#b4361f" }
    }).css;
    expect(css).toContain("--primary:#7a1fa2");
    expect(css).not.toContain("#1f4d3a");
    expect(css).toContain("--brand-signal:#b4361f");
  });

  it("ignores a stored color that is malformed or unreadable, and never emits it as css", () => {
    for (const bad of ["red", "#12", "#gggggg", "}</style><script>", "#ffff00", ""]) {
      const css = resolveBrand({
        platform: {
          productName: null,
          hideWordmark: null,
          logo: null,
          favicon: null,
          primaryColor: bad
        }
      }).css;
      expect(css).toBe("");
    }
  });

  it("validates a hex color, and a primary that is readable on white", () => {
    expect(brandColorProblem("primary", "#1f4d3a")).toBeNull();
    expect(brandColorProblem("accent", "#FFD400")).toBeNull();
    expect(brandColorProblem("primary", "#ffd400")).toMatch(/darker/);
    for (const bad of ["red", "#12", "1f4d3a", "#1f4d3a;color:red", "rgb(0,0,0)", "#1f4d3aff"]) {
      expect(brandColorProblem("accent", bad)).toMatch(/#1f4d3a/);
    }
  });
});

describe("brandedEmailHtml", () => {
  const origin = "https://app.example.com";

  it("holds the logo to a maximum height and width and keeps its shape", () => {
    const html = brandedEmailHtml({
      brand: { name: "Acme Sites", logoUrl: "/brand/logo?v=abc", logoRaster: true },
      origin,
      text: "Hello"
    });
    expect(html).toContain('src="https://app.example.com/brand/logo?v=abc"');
    expect(html).toMatch(/max-height:\d+px;max-width:\d+px/);
    expect(html).toContain("height:auto;width:auto");
    expect(html).toContain('alt="Acme Sites"');
  });

  it("falls back to the product name as text without a logo, or with an SVG logo", () => {
    for (const brand of [
      { name: "Acme Sites", logoUrl: null, logoRaster: true },
      { name: "Acme Sites", logoUrl: "/brand/logo", logoRaster: false }
    ]) {
      const html = brandedEmailHtml({ brand, origin, text: "Hello" });
      expect(html).not.toContain("<img");
      expect(html).toContain(">Acme Sites</div>");
    }
  });

  it("escapes the name and body, and links bare addresses", () => {
    const html = brandedEmailHtml({
      brand: { name: 'A <b>&"', logoUrl: null, logoRaster: true },
      origin,
      text: "Join <now>:\nhttps://app.example.com/invitations/x?a=1&b=2"
    });
    expect(html).toContain("A &lt;b&gt;&amp;&quot;");
    expect(html).toContain("Join &lt;now&gt;:<br>");
    expect(html).toContain('<a href="https://app.example.com/invitations/x?a=1&amp;b=2">');
    expect(html).not.toContain("<b>");
  });
});
