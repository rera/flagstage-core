import { readFileSync, writeFileSync } from "node:fs";

import pg from "pg";

import { probeBedrock } from "@flagstage/ai";
import {
  ConfigError,
  brandedEmailHtml,
  createLogger,
  loadConfig,
  mailFrom
} from "@flagstage/config";
import { loadBrand } from "@flagstage/core";
import { logMailFailure, sendEmail } from "@flagstage/forms";
import { createDb, pgConnectionConfig } from "@flagstage/db";
import { defaultFetch, dryRun, formatDryRun } from "@flagstage/importer";
import { createBlobStore } from "@flagstage/storage";

import {
  addMember,
  addOrgAdmin,
  backupPlan,
  createNamedAccount,
  exportSiteArchive,
  importAccountSite,
  importRunSettings,
  parseCommand,
  passwordResetAllowed,
  resetPassword
} from "./commands";

const usage = `flagstage commands:
  doctor
  admin add --email <email> [--name <name>]
  account create <name>
  member add --email <email> --account <slug> [--role account_admin|member] [--name <name>]
  user reset-password --email <email>
  import <url> --account <slug> [--name <name>] [--source <id> --config <file.json> [--site <site id>]]
         [--max-pages <n>] [--max-assets <n>] [--render browser|http]
  contentful dry-run --url <public site url> --config <file.json>
  site export <site> --out <file.tgz>
  backup`;

const parsed = (() => {
  try {
    return parseCommand(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Could not read the command.");
    console.error(usage);
    process.exit(1);
  }
})();

if (parsed.kind === "help") {
  console.log(usage);
  process.exit(0);
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as unknown;
  } catch {
    console.error(`Could not read ${file} as JSON.`);
    process.exit(1);
  }
}

function contentfulToken(): string {
  const token = process.env.CONTENTFUL_ACCESS_TOKEN?.trim() ?? "";
  if (!token) {
    console.error("Set CONTENTFUL_ACCESS_TOKEN to a Content Delivery API token.");
    process.exit(1);
  }
  return token;
}

if (parsed.kind === "contentful-dry-run") {
  const report = await dryRun(readJson(parsed.configFile), contentfulToken(), {
    sourceUrl: parsed.url,
    fetchPage: defaultFetch
  });
  console.log(formatDryRun(report));
  process.exit(0);
}

let config;
try {
  config = loadConfig();
} catch (error) {
  if (error instanceof ConfigError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}

if (parsed.kind === "doctor") {
  const lines = [
    `env: ok (${config.NODE_ENV})`,
    `storage: ${config.STORAGE_DRIVER}`,
    `bedrock: ${config.product?.bedrockModelId ?? config.AGENT_MODEL}`
  ];
  try {
    const pool = new pg.Pool(pgConnectionConfig(config.DATABASE_URL));
    await pool.query("select 1");
    await pool.end();
    lines.push("db: ok");
  } catch (error) {
    lines.push(`db: fail (${error instanceof Error ? error.message : "unknown"})`);
  }
  try {
    const store = createBlobStore(config);
    await store.put("health/doctor.txt", new TextEncoder().encode("ok"));
    lines.push("storage write: ok");
  } catch (error) {
    lines.push(`storage write: fail (${error instanceof Error ? error.message : "unknown"})`);
  }
  const region = config.product?.region ?? config.S3_REGION ?? process.env.AWS_REGION ?? "";
  const model = config.product?.bedrockModelId ?? config.AGENT_MODEL;
  const bedrock = await probeBedrock({ region, modelId: model });
  lines.push(bedrock.ok ? "bedrock: ok" : `bedrock: fail (${bedrock.detail})`);
  console.log(lines.join("\n"));
  process.exit(lines.some((line) => line.includes("fail") || line.includes("missing")) ? 1 : 0);
}

if (parsed.kind === "backup") {
  console.log(
    backupPlan({
      storage: config.STORAGE_DRIVER,
      bucket: config.S3_BUCKET,
      directory: config.FS_STORAGE_DIR
    })
  );
  process.exit(0);
}

if (parsed.kind === "reset-password" && !passwordResetAllowed(process.env)) {
  console.error(
    "Password reset is for local development, or one break-glass command with FLAGSTAGE_BREAK_GLASS=1."
  );
  process.exit(1);
}

const { db, pool } = createDb(config.DATABASE_URL);
try {
  if (parsed.kind === "admin-add") {
    const result = await addOrgAdmin(db, { email: parsed.email, name: parsed.name });
    if (result.created) {
      console.log(`admin ${result.email}`);
      console.log(`password: ${result.password}`);
    } else {
      console.log(`${result.email} is an admin`);
    }
  } else if (parsed.kind === "account-create") {
    const created = await createNamedAccount(db, parsed.name);
    console.log(`${created.name} ${created.slug} ${created.id}`);
  } else if (parsed.kind === "import") {
    const imported = await importAccountSite({
      db,
      store: createBlobStore(config),
      accountSlug: parsed.account,
      url: parsed.url,
      name: parsed.name,
      source: parsed.source,
      config: parsed.configFile ? readJson(parsed.configFile) : undefined,
      secrets: parsed.source === "contentful" ? { accessToken: contentfulToken() } : undefined,
      siteId: parsed.site,
      appOrigin: config.APP_URL,
      region:
        process.env.AWS_REGION ??
        process.env.AWS_DEFAULT_REGION ??
        config.product?.region ??
        config.S3_REGION ??
        "",
      caps: { maxDepth: config.IMPORT_MAX_DEPTH },
      ...importRunSettings(parsed, config),
      log: createLogger(config, "import", process.stderr)
    });
    console.log(`${imported.slug} ${imported.siteId} ${imported.snapshotId}`);
  } else if (parsed.kind === "member-add") {
    const added = await addMember(db, {
      email: parsed.email,
      accountSlug: parsed.account,
      role: parsed.role,
      name: parsed.name
    });
    console.log(`${added.email} ${added.role} ${added.account}`);
    if (added.password) console.log(`password: ${added.password}`);
  } else if (parsed.kind === "reset-password") {
    const reset = await resetPassword(db, { email: parsed.email, password: parsed.password });
    const region = config.product?.region ?? config.S3_REGION;
    if (config.MAIL_FROM && region) {
      const brand = await loadBrand(db, config.product?.brand);
      const text = `Your new ${brand.name} password is ${reset.password}`;
      await sendEmail({
        region,
        from: mailFrom(config.MAIL_FROM, brand),
        to: [reset.email],
        subject: `Your new ${brand.name} password`,
        text,
        html: brandedEmailHtml({ brand, origin: config.APP_URL, text })
      }).catch(logMailFailure);
    }
    console.log(`password: ${reset.password}`);
  } else if (parsed.kind === "site-export") {
    const exported = await exportSiteArchive({
      db,
      store: createBlobStore(config),
      siteRef: parsed.site
    });
    writeFileSync(parsed.out, exported.body);
    console.log(parsed.out);
  }
} finally {
  await pool.end();
}
