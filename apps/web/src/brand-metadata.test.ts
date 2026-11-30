import { describe, expect, it } from "vitest";

import { resolveBrand, type DeploymentBrand, type PlatformBrand } from "@flagstage/config";

import { brandManifest, brandMetadata } from "./brand-metadata";

const description = "Change a site in chat.";
const platform = (extra: Partial<PlatformBrand>): PlatformBrand => ({
  productName: null,
  hideWordmark: null,
  logo: null,
  favicon: null,
  ...extra
});
const deployment = (extra: Partial<DeploymentBrand> = {}): DeploymentBrand => ({
  name: "Acme Sites",
  ...extra
});

function title(metadata: ReturnType<typeof brandMetadata>) {
  return metadata.title as { default: string; template: string };
}

describe("brandMetadata", () => {
  it("uses the saved product name for the title, template, and site names", () => {
    const brand = resolveBrand({
      platform: platform({ productName: "Platform Name" }),
      deployment: deployment()
    });
    const metadata = brandMetadata(brand, description);
    expect(title(metadata).default).toBe("Platform Name");
    expect(title(metadata).template).toBe("%s · Platform Name");
    expect(metadata.applicationName).toBe("Platform Name");
    expect(metadata.appleWebApp).toMatchObject({ title: "Platform Name" });
    expect(metadata.openGraph).toMatchObject({ siteName: "Platform Name", title: "Platform Name" });
    expect(metadata.twitter).toMatchObject({ title: "Platform Name" });
  });

  it("falls back to the deployment name, then to Flagstage", () => {
    expect(
      title(brandMetadata(resolveBrand({ deployment: deployment() }), description)).default
    ).toBe("Acme Sites");
    const plain = brandMetadata(resolveBrand({}), description);
    expect(title(plain).default).toBe("Flagstage Core");
    expect(plain.openGraph).toMatchObject({ siteName: "Flagstage" });
    expect(plain.applicationName).toBe("Flagstage");
  });

  it("points the tab and home-screen icons at the saved favicon and logo", () => {
    const brand = resolveBrand({
      platform: platform({ logo: { version: "l1" }, favicon: { version: "f1" } })
    });
    const metadata = brandMetadata(brand, description, "https://app.example.com");
    expect(metadata.icons).toEqual({
      icon: "/brand/favicon?v=f1",
      apple: "/brand/logo?v=l1"
    });
    expect(metadata.openGraph).toMatchObject({ images: ["/brand/logo?v=l1"] });
    expect(String(metadata.metadataBase)).toBe("https://app.example.com/");
  });

  it("uses the logo as the tab icon when there is no favicon, and sets no icon with neither", () => {
    const withLogo = brandMetadata(
      resolveBrand({ platform: platform({ logo: { version: "l1" } }) }),
      description
    );
    expect(withLogo.icons).toMatchObject({ icon: "/brand/logo?v=l1" });
    expect(brandMetadata(resolveBrand({}), description).icons).toEqual({
      icon: undefined,
      apple: undefined
    });
  });

  it("does not offer an SVG logo as a share image or home-screen icon", () => {
    const metadata = brandMetadata(
      resolveBrand({ deployment: deployment({ logo: "brand/logo.svg" }) }),
      description
    );
    expect(metadata.openGraph).toMatchObject({ images: undefined });
    expect(metadata.icons).toEqual({ icon: undefined, apple: undefined });
  });
});

describe("brandManifest", () => {
  it("names the installed app after the product", () => {
    const manifest = brandManifest(
      resolveBrand({
        platform: platform({ productName: "Platform Name", logo: { version: "l1" } })
      }),
      description
    );
    expect(manifest).toMatchObject({
      name: "Platform Name",
      short_name: "Platform",
      icons: [{ src: "/brand/logo?v=l1" }]
    });
  });

  it("shortens a long name to whole words, and falls back to Flagstage Core", () => {
    const short = (productName: string) =>
      brandManifest(resolveBrand({ platform: platform({ productName }) }), description).short_name;
    expect(short("A Very Long Product Name")).toBe("A Very Long");
    expect(short("Acme Sites")).toBe("Acme Sites");
    expect(short("Extraordinarilylong")).toBe("Extraordinar");
    const plain = brandManifest(resolveBrand({}), description);
    expect(plain.name).toBe("Flagstage Core");
    expect(plain.short_name).toBe("Flagstage");
    expect(plain.icons).toEqual([]);
  });
});
