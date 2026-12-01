import { randomBytes, randomUUID } from "node:crypto";

import { hashPassword } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";

import { createAccount, MEMBERSHIP_ROLES, slugify, type MembershipRole } from "@flagstage/core";
import { setUserPassword } from "@flagstage/auth";
import type { Database } from "@flagstage/db";
import { account, authAccount, importRun, membership, site, snapshot, user } from "@flagstage/db";
import {
  capOverridesFromConfig,
  hostIntervalFromConfig,
  mergeCapOverrides,
  parseRenderMode,
  renderOptionsFromConfig,
  runImport,
  type CapOverrides,
  type RenderOptions,
  type RenderMode
} from "@flagstage/importer";
import { MAX_IMPORT_MAX_ASSETS, MAX_IMPORT_MAX_PAGES, type createLogger } from "@flagstage/config";
import {
  publicPrefixFor,
  readOutputFile,
  readOutputManifest,
  type BlobStore
} from "@flagstage/storage";

import { packTarGz } from "./archive";

export type Parsed =
  | { kind: "doctor" }
  | { kind: "help" }
  | { kind: "admin-add"; email: string; name?: string }
  | { kind: "account-create"; name: string }
  | {
      kind: "import";
      url: string;
      account: string;
      name?: string;
      source?: string;
      configFile?: string;
      site?: string;
      maxPages?: number;
      maxAssets?: number;
      render?: RenderMode;
    }
  | { kind: "contentful-dry-run"; url: string; configFile: string }
  | { kind: "member-add"; email: string; account: string; role: MembershipRole; name?: string }
  | { kind: "reset-password"; email: string; password?: string }
  | { kind: "site-export"; site: string; out: string }
  | { kind: "backup" };

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  return args[index + 1];
}

/** A cap flag's value: a whole number from 1 to `max`. */
function capFlag(args: string[], name: string, max: number): number | undefined {
  const raw = flag(args, name);
  if (raw === undefined) {
    if (args.includes(name)) throw new Error(`${name} needs a number.`);
    return undefined;
  }
  const value = /^\d+$/.test(raw.trim()) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new Error(`${name} must be a whole number from 1 to ${max.toLocaleString("en-US")}.`);
  }
  return value;
}

/**
 * Page and asset caps, the render mode, and the pause between requests for
 * one `flagstage import`. A flag
 * wins over its environment variable, and an environment variable wins over
 * the Admin settings, which the importer reads when neither is set.
 */
export function importRunSettings(
  parsed: Pick<Extract<Parsed, { kind: "import" }>, "maxPages" | "maxAssets" | "render">,
  config: Parameters<typeof renderOptionsFromConfig>[0]
): { capOverrides: CapOverrides; render: RenderOptions; hostIntervalMs: number } {
  return {
    capOverrides: mergeCapOverrides(
      { maxPages: parsed.maxPages, maxAssets: parsed.maxAssets },
      capOverridesFromConfig(config)
    ),
    render: renderOptionsFromConfig(config, parsed.render),
    hostIntervalMs: hostIntervalFromConfig(config)
  };
}

function renderFlag(args: string[]): RenderMode | undefined {
  const raw = flag(args, "--render");
  if (raw === undefined && args.includes("--render"))
    throw new Error("--render needs browser or http.");
  return raw === undefined ? undefined : parseRenderMode(raw, "--render");
}

export function parseCommand(argv: string[]): Parsed {
  const [command, sub, ...rest] = argv;
  if (!command || command === "help" || command === "--help") return { kind: "help" };
  if (command === "doctor") return { kind: "doctor" };
  if (command === "admin" && sub === "add") {
    const email = flag(rest, "--email") ?? rest.find((arg) => arg.includes("@"));
    if (!email) throw new Error("flagstage admin add --email <email> [--name <name>]");
    return { kind: "admin-add", email, name: flag(rest, "--name") };
  }
  if (command === "account" && sub === "create") {
    const name = rest
      .filter((arg) => !arg.startsWith("--"))
      .join(" ")
      .trim();
    if (!name) throw new Error("flagstage account create <name>");
    return { kind: "account-create", name };
  }
  if (command === "import") {
    const url = sub;
    const accountSlug = flag([sub ?? "", ...rest], "--account");
    if (!url || !accountSlug)
      throw new Error(
        "flagstage import <url> --account <slug> [--name <name>] [--source <id> --config <file> [--site <site id>]] [--max-pages <n>] [--max-assets <n>] [--render browser|http]"
      );
    return {
      kind: "import",
      url,
      account: accountSlug,
      name: flag(rest, "--name"),
      source: flag(rest, "--source"),
      configFile: flag(rest, "--config"),
      site: flag(rest, "--site"),
      maxPages: capFlag(rest, "--max-pages", MAX_IMPORT_MAX_PAGES),
      maxAssets: capFlag(rest, "--max-assets", MAX_IMPORT_MAX_ASSETS),
      render: renderFlag(rest)
    };
  }
  if (command === "member" && sub === "add") {
    const email = flag(rest, "--email");
    const accountSlug = flag(rest, "--account");
    const role = flag(rest, "--role") ?? "account_admin";
    if (!email || !accountSlug || !(MEMBERSHIP_ROLES as readonly string[]).includes(role)) {
      throw new Error(
        "flagstage member add --email <email> --account <slug> [--role account_admin|member]"
      );
    }
    return {
      kind: "member-add",
      email,
      account: accountSlug,
      role: role as MembershipRole,
      name: flag(rest, "--name")
    };
  }
  if (command === "user" && sub === "reset-password") {
    const email = flag(rest, "--email");
    if (!email) throw new Error("flagstage user reset-password --email <email>");
    return { kind: "reset-password", email, password: flag(rest, "--password") };
  }
  if (command === "site" && sub === "export") {
    const siteRef = rest.find((arg) => !arg.startsWith("--"));
    const out = flag(rest, "--out");
    if (!siteRef || !out) throw new Error("flagstage site export <site> --out <file.tgz>");
    return { kind: "site-export", site: siteRef, out };
  }
  if (command === "contentful" && sub === "dry-run") {
    const configFile = flag(rest, "--config");
    const url = flag(rest, "--url");
    if (!configFile || !url) {
      throw new Error("flagstage contentful dry-run --url <public site url> --config <file.json>");
    }
    return { kind: "contentful-dry-run", url, configFile };
  }
  if (command === "backup") return { kind: "backup" };
  throw new Error(`Unknown command '${command}${sub ? ` ${sub}` : ""}'.`);
}

export async function addOrgAdmin(
  db: Database,
  input: { email: string; name?: string; password?: string }
) {
  const email = input.email.trim().toLowerCase();
  if (!email.includes("@")) throw new Error("Enter an email address.");
  const now = new Date();
  const existing = await db.select().from(user).where(eq(user.email, email)).limit(1);
  const current = existing[0];
  if (current) {
    await db
      .update(user)
      .set({
        org_role: "admin",
        org_role_source: "manual",
        name: input.name?.trim() || current.name,
        updatedAt: now
      })
      .where(eq(user.id, current.id));
    return { email, created: false as const };
  }
  const password = input.password ?? randomBytes(18).toString("base64url");
  const id = randomUUID();
  await db.insert(user).values({
    id,
    name: input.name?.trim() || "Admin",
    email,
    emailVerified: true,
    org_role: "admin",
    org_role_source: "manual",
    createdAt: now,
    updatedAt: now
  });
  await db.insert(authAccount).values({
    id: randomUUID(),
    accountId: id,
    providerId: "credential",
    userId: id,
    password: await hashPassword(password),
    createdAt: now,
    updatedAt: now
  });
  return { email, created: true as const, password };
}

export async function createNamedAccount(db: Database, name: string) {
  const created = await createAccount(db, name);
  return created;
}

export async function importAccountSite(input: {
  db: Database;
  store: BlobStore;
  accountSlug: string;
  url: string;
  name?: string;
  appOrigin: string;
  caps: { maxDepth: number };
  /** Page and asset caps for this run, ahead of the Admin settings. */
  capOverrides?: CapOverrides;
  /** How pages are read. Without it, pages are read without running their scripts. */
  render?: RenderOptions;
  /** Milliseconds between two requests to the imported site. Defaults to 200. */
  hostIntervalMs?: number;
  log?: ReturnType<typeof createLogger>;
  region?: string;
  /** Importer id, such as `contentful`. Absent detects one from the address. */
  source?: string;
  /** Importer settings. Stored on the import row. Never put a secret here. */
  config?: unknown;
  /** Secrets for this run. Held in memory and never stored. */
  secrets?: Record<string, string>;
  /** Re-import into this existing site instead of creating one. */
  siteId?: string;
}) {
  const rows = await input.db
    .select()
    .from(account)
    .where(eq(account.slug, input.accountSlug))
    .limit(1);
  const found = rows[0];
  if (!found) throw new Error(`No account with slug ${input.accountSlug}.`);
  const runId = randomUUID();
  let siteId: string;
  let slug: string;
  if (input.siteId) {
    const existing = await input.db
      .select()
      .from(site)
      .where(and(eq(site.id, input.siteId), eq(site.accountId, found.id)))
      .limit(1);
    const current = existing[0];
    if (!current) throw new Error(`No site ${input.siteId} in account ${input.accountSlug}.`);
    siteId = current.id;
    slug = current.slug;
  } else {
    siteId = randomUUID();
    const name = input.name?.trim() || new URL(input.url).hostname;
    slug = slugify(name);
    await input.db.insert(site).values({
      id: siteId,
      accountId: found.id,
      name,
      slug,
      sourceUrl: input.url,
      status: "importing"
    });
  }
  await input.db.insert(importRun).values({
    id: runId,
    siteId,
    sourceUrl: input.url,
    status: "queued",
    options: {
      ...(input.source ? { source: input.source } : {}),
      ...(input.config === undefined ? {} : { config: input.config })
    }
  });
  const stored = await runImport({
    db: input.db,
    store: input.store,
    siteId,
    importRunId: runId,
    sourceUrl: input.url,
    appOrigin: input.appOrigin,
    region: input.region,
    caps: input.caps,
    capOverrides: input.capOverrides,
    render: input.render,
    hostIntervalMs: input.hostIntervalMs,
    log: input.log,
    source: input.source,
    config: input.config,
    secrets: input.secrets
  });
  if (!stored.snapshotId) throw new Error("Import failed.");
  return { siteId, snapshotId: stored.snapshotId, slug };
}

async function ensureCredentialUser(
  db: Database,
  input: { email: string; name?: string; password?: string; orgRole: "admin" | "none" }
) {
  const email = input.email.trim().toLowerCase();
  if (!email.includes("@")) throw new Error("Enter an email address.");
  const now = new Date();
  const existing = await db.select().from(user).where(eq(user.email, email)).limit(1);
  const current = existing[0];
  if (current) return { id: current.id, email, created: false as const };
  const password = input.password ?? randomBytes(18).toString("base64url");
  const id = randomUUID();
  await db.insert(user).values({
    id,
    name: input.name?.trim() || email,
    email,
    emailVerified: true,
    org_role: input.orgRole,
    org_role_source: "manual",
    createdAt: now,
    updatedAt: now
  });
  await db.insert(authAccount).values({
    id: randomUUID(),
    accountId: id,
    providerId: "credential",
    userId: id,
    password: await hashPassword(password),
    createdAt: now,
    updatedAt: now
  });
  return { id, email, created: true as const, password };
}

export async function addMember(
  db: Database,
  input: { email: string; accountSlug: string; role: MembershipRole; name?: string }
) {
  const accounts = await db
    .select()
    .from(account)
    .where(eq(account.slug, input.accountSlug))
    .limit(1);
  const found = accounts[0];
  if (!found) throw new Error(`No account with slug ${input.accountSlug}.`);
  const person = await ensureCredentialUser(db, {
    email: input.email,
    name: input.name,
    orgRole: "none"
  });
  const existing = await db
    .select()
    .from(membership)
    .where(and(eq(membership.userId, person.id), eq(membership.accountId, found.id)))
    .limit(1);
  if (existing[0]) {
    await db
      .update(membership)
      .set({ role: input.role, source: "manual" })
      .where(eq(membership.id, existing[0].id));
  } else {
    await db.insert(membership).values({
      id: randomUUID(),
      accountId: found.id,
      userId: person.id,
      role: input.role,
      source: "manual"
    });
  }
  return {
    email: person.email,
    account: found.slug,
    role: input.role,
    created: person.created,
    password: person.created ? person.password : undefined
  };
}

export function passwordResetAllowed(env: {
  NODE_ENV?: string;
  FLAGSTAGE_BREAK_GLASS?: string;
}): boolean {
  if (env.NODE_ENV !== "production") return true;
  return env.FLAGSTAGE_BREAK_GLASS === "1";
}

export async function resetPassword(db: Database, input: { email: string; password?: string }) {
  return setUserPassword(db, input);
}

export async function exportSiteArchive(input: {
  db: Database;
  store: BlobStore;
  siteRef: string;
}): Promise<{ filename: string; body: Buffer }> {
  const bySlug = await input.db.select().from(site).where(eq(site.slug, input.siteRef)).limit(1);
  const byId = bySlug[0]
    ? bySlug
    : await input.db.select().from(site).where(eq(site.id, input.siteRef)).limit(1);
  const found = byId[0];
  if (!found) throw new Error(`No site ${input.siteRef}.`);
  if (!found.currentSnapshotId) throw new Error("Publish the site before exporting it.");
  const snaps = await input.db
    .select()
    .from(snapshot)
    .where(eq(snapshot.id, found.currentSnapshotId))
    .limit(1);
  const current = snaps[0];
  if (!current) throw new Error("The published snapshot is missing.");
  const files: Array<{ name: string; body: Uint8Array }> = [];
  const paths: string[] = [];
  const manifest = await readOutputManifest(input.store, current.storagePrefix);
  if (manifest) {
    for (const key of Object.keys(manifest.files).sort()) {
      const object = await readOutputFile(input.store, current.storagePrefix, manifest, key);
      if (!object) continue;
      paths.push(key);
      files.push({ name: `files/${key}`, body: object.body });
    }
  } else {
    const prefix = await publicPrefixFor(input.store, current.storagePrefix);
    for (const item of await input.store.list(prefix)) {
      const relative = item.key.slice(prefix.length).replace(/^\/+/, "");
      if (!relative || relative.endsWith("/")) continue;
      const object = await input.store.get(item.key);
      if (!object) continue;
      paths.push(relative);
      files.push({ name: `files/${relative}`, body: object.body });
    }
  }
  const content = {
    site: {
      id: found.id,
      name: found.name,
      slug: found.slug,
      sourceUrl: found.sourceUrl,
      status: found.status
    },
    snapshot: { id: current.id, kind: current.kind, createdAt: current.createdAt.toISOString() },
    files: paths
  };
  files.unshift({
    name: "content.json",
    body: new TextEncoder().encode(`${JSON.stringify(content, null, 2)}\n`)
  });
  return { filename: `${found.slug}.tgz`, body: packTarGz(files) };
}

export function backupPlan(input: {
  storage: "fs" | "s3";
  bucket?: string;
  directory?: string;
}): string {
  const files =
    input.storage === "s3"
      ? [
          `aws s3 sync s3://${input.bucket ?? "BUCKET"} ./site-files`,
          `aws s3 sync ./site-files s3://${input.bucket ?? "BUCKET"}`
        ]
      : [`Copy the directory ${input.directory ?? "FS_STORAGE_DIR"}.`];
  return [
    "Database. The URL stays in the environment so the password is not printed.",
    'pg_dump --format=custom --file flagstage.dump "$DATABASE_URL"',
    'pg_restore --clean --if-exists --dbname="$DATABASE_URL" flagstage.dump',
    "",
    "Snapshot files.",
    ...files,
    "",
    "One site: flagstage site export <slug> --out site.tgz",
    "Details: docs/backup-restore.md"
  ].join("\n");
}
