import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { findConfigFile, loadConfig, resolveBrandLogo } from "../packages/config/src/index";
import {
  getPlugin,
  loadConfiguredPlugins,
  parseSettings,
  resetLoadedPlugins,
  unregisterPlugin
} from "../packages/plugins/src/index";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const example = join(root, "examples/consumer-image");
const dockerfile = readFileSync(join(example, "Dockerfile"), "utf8");

// The Dockerfile copies the example to this path and points FLAGSTAGE_CONFIG at it.
// The same files, read from where they sit in the repository, go through the same
// loaders the image runs.
const configPath = join(example, "flagstage.config.json");

const saved = { ...process.env };

beforeEach(() => {
  Object.assign(process.env, {
    DATABASE_URL: "postgres://flagstage:flagstage@127.0.0.1:5432/flagstage",
    BETTER_AUTH_SECRET: "consumer-image-test-secret-that-is-long-enough",
    APP_URL: "https://sites.acme.example.com",
    FLAGSTAGE_CONFIG: configPath
  });
  resetLoadedPlugins();
});

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in saved)) delete process.env[key];
  }
  Object.assign(process.env, saved);
  unregisterPlugin("acme-banner");
});

describe("consumer image overlay", () => {
  it("reads the overlay config, not the one next to the core Dockerfile", () => {
    expect(findConfigFile(root)).toBe(configPath);
    const config = loadConfig();
    expect(config.productPath).toBe(configPath);
    expect(config.product?.orgName).toBe("Acme Hardware");
    expect(config.product?.brand.name).toBe("Acme Sites");
    expect(config.MAIL_FROM).toBe("Acme Sites <noreply@sites.acme.example.com>");
  });

  it("finds the overlay brand logo next to the config", () => {
    const config = loadConfig();
    const logo = resolveBrandLogo(config.productPath ?? "", config.product?.brand.logo ?? "");
    expect(logo).toBe(join(example, "brand/logo.svg"));
    expect(logo).not.toBe(join(root, "brand/logo.svg"));
  });

  it("loads the config-listed plugin from beside the config", async () => {
    const config = loadConfig();
    const ids = await loadConfiguredPlugins({
      product: config.product,
      productPath: config.productPath
    });
    expect(ids).toEqual(["acme-banner"]);
    const plugin = getPlugin("acme-banner");
    const settings = parseSettings(plugin!, { text: "Sale <today>" });
    const html = plugin!.hooks.transform?.(
      "<body><!--#banner --></body>",
      { path: "index.html", url: "/" },
      {
        settings,
        site: { name: "Acme", appOrigin: "https://sites.acme.example.com" } as never,
        readFile: () => null
      }
    );
    expect(html).toBe('<body><aside class="acme-banner">Sale &lt;today&gt;</aside></body>');
  });
});

describe("consumer image Dockerfile", () => {
  it("has no default base image, so a build without CORE_IMAGE fails", () => {
    expect(dockerfile).toMatch(/^ARG CORE_IMAGE$/m);
    expect(dockerfile).toMatch(/^FROM \$\{CORE_IMAGE\}$/m);
  });

  it("copies what exists in the example and points FLAGSTAGE_CONFIG at the copied config", () => {
    const copies = [...dockerfile.matchAll(/^COPY (?:--\S+ )*(\S+) (\S+)$/gm)];
    expect(copies.map((copy) => copy[1]).sort()).toEqual([
      "brand",
      "flagstage.config.json",
      "plugins"
    ]);
    for (const [, source] of copies) expect(existsSync(join(example, source))).toBe(true);
    const target = copies.find((copy) => copy[1] === "flagstage.config.json")?.[2];
    expect(dockerfile).toContain(`ENV FLAGSTAGE_CONFIG=${target}`);
  });
});
