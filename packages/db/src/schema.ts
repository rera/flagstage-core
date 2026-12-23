import type { DecisionModel } from "@flagstage/config";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  doublePrecision,
  integer,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex
} from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const orgSettings = pgTable("org_settings", {
  id: text("id").primaryKey(),
  name: text("name").notNull().default(""),
  baseDomain: text("base_domain").notNull().default(""),
  previewDomain: text("preview_domain").notNull().default(""),
  logoUrl: text("logo_url"),
  brandColor: text("brand_color"),
  signupMode: text("signup_mode").notNull().default("invite"),
  retentionDays: integer("retention_days").notNull().default(365),
  configuredAt: ts("configured_at"),
  updatedAt: ts("updated_at").notNull().defaultNow()
});

/**
 * One platform row for importer behavior. A missing row means the typed
 * defaults. Later knobs (fallback page size, redirect policy) are columns
 * on this table, not environment variables.
 */
export const importerSettings = pgTable("importer_settings", {
  id: text("id").primaryKey(),
  decisionModel: jsonb("decision_model").$type<DecisionModel>().notNull(),
  decisionEnabled: boolean("decision_enabled").notNull().default(true),
  decisionConfidenceThreshold: doublePrecision("decision_confidence_threshold")
    .notNull()
    .default(0.6),
  maxPages: integer("max_pages").notNull().default(5000),
  maxAssets: integer("max_assets").notNull().default(20000),
  disabledImporters: jsonb("disabled_importers")
    .$type<string[]>()
    .notNull()
    .default(sql`'[]'::jsonb`),
  importTaskCpu: integer("import_task_cpu"),
  importTaskMemory: integer("import_task_memory"),
  importRenderConcurrency: integer("import_render_concurrency"),
  importRenderIdleMs: integer("import_render_idle_ms"),
  hostIntervalMs: integer("host_interval_ms"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  updatedBy: text("updated_by")
});

/**
 * How many page files one change may edit by hand, outside the site-edit
 * tools. A missing row means the typed default. Not an environment variable.
 */
export const editSettings = pgTable("edit_settings", {
  id: text("id").primaryKey(),
  handEditPageLimit: integer("hand_edit_page_limit").notNull().default(8),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  updatedBy: text("updated_by")
});

/**
 * Platform branding an admin saves in the app. One row. Null columns fall back
 * to the deployment config, then to the Flagstage defaults. The image bytes
 * live in blob storage; the version is a content hash that busts caches.
 */
export const brandSettings = pgTable("brand_settings", {
  id: text("id").primaryKey(),
  productName: text("product_name"),
  hideWordmark: boolean("hide_wordmark"),
  logoType: text("logo_type"),
  logoVersion: text("logo_version"),
  faviconType: text("favicon_type"),
  faviconVersion: text("favicon_version"),
  primaryColor: text("primary_color"),
  accentColor: text("accent_color"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  updatedBy: text("updated_by")
});

/**
 * Better Auth user, plus organization role.
 * Column names follow Better Auth's default camelCase fields so the adapter
 * can read the table without a custom map. org_role is an additional field.
 */
export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("emailVerified").notNull().default(false),
  image: text("image"),
  firstName: text("first_name"),
  lastName: text("last_name"),
  avatarKey: text("avatar_key"),
  org_role: text("org_role").notNull().default("none"),
  org_role_source: text("org_role_source").notNull().default("none"),
  disabledAt: ts("disabled_at"),
  createdAt: ts("createdAt").notNull().defaultNow(),
  updatedAt: ts("updatedAt").notNull().defaultNow()
});

export const session = pgTable("session", {
  id: text("id").primaryKey(),
  expiresAt: ts("expiresAt").notNull(),
  token: text("token").notNull().unique(),
  createdAt: ts("createdAt").notNull().defaultNow(),
  updatedAt: ts("updatedAt").notNull().defaultNow(),
  ipAddress: text("ipAddress"),
  userAgent: text("userAgent"),
  userId: text("userId")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" })
});

/** Credential and SSO account rows. Named auth_account so `account` stays the domain. */
export const authAccount = pgTable("auth_account", {
  id: text("id").primaryKey(),
  accountId: text("accountId").notNull(),
  providerId: text("providerId").notNull(),
  userId: text("userId")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("accessToken"),
  refreshToken: text("refreshToken"),
  idToken: text("idToken"),
  accessTokenExpiresAt: ts("accessTokenExpiresAt"),
  refreshTokenExpiresAt: ts("refreshTokenExpiresAt"),
  scope: text("scope"),
  password: text("password"),
  createdAt: ts("createdAt").notNull().defaultNow(),
  updatedAt: ts("updatedAt").notNull().defaultNow()
});

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: ts("expiresAt").notNull(),
  createdAt: ts("createdAt").defaultNow(),
  updatedAt: ts("updatedAt").defaultNow()
});

export const account = pgTable("account", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  monthlyBudgetUsd: integer("monthly_budget_usd"),
  budgetAlertMonth: text("budget_alert_month"),
  archivedAt: ts("archived_at"),
  createdAt: ts("created_at").notNull().defaultNow()
});

export const membership = pgTable(
  "membership",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => account.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    source: text("source").notNull(),
    createdAt: ts("created_at").notNull().defaultNow()
  },
  (table) => [uniqueIndex("membership_account_user").on(table.accountId, table.userId)]
);

export const invitation = pgTable("invitation", {
  id: text("id").primaryKey(),
  accountId: text("account_id")
    .notNull()
    .references(() => account.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  role: text("role").notNull(),
  tokenHash: text("token_hash").notNull(),
  expiresAt: ts("expires_at").notNull(),
  status: text("status").notNull().default("pending"),
  createdAt: ts("created_at").notNull().defaultNow(),
  /** Set when the invite grants a role on one site instead of the account. */
  siteId: text("site_id").references(() => site.id, { onDelete: "cascade" }),
  personName: text("person_name")
});

export const siteMembership = pgTable(
  "site_membership",
  {
    id: text("id").primaryKey(),
    siteId: text("site_id")
      .notNull()
      .references(() => site.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    createdAt: ts("created_at").notNull().defaultNow()
  },
  (table) => [uniqueIndex("site_membership_site_user").on(table.siteId, table.userId)]
);

export const accountSkill = pgTable(
  "account_skill",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => account.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    body: text("body").notNull().default(""),
    updatedAt: ts("updated_at").notNull().defaultNow()
  },
  (table) => [uniqueIndex("account_skill_account_slug").on(table.accountId, table.slug)]
);

export const skillRevision = pgTable("skill_revision", {
  id: text("id").primaryKey(),
  accountId: text("account_id").references(() => account.id, { onDelete: "cascade" }),
  siteId: text("site_id").references(() => site.id, { onDelete: "cascade" }),
  slug: text("slug").notNull(),
  actorUserId: text("actor_user_id"),
  action: text("action").notNull(),
  note: text("note").notNull().default(""),
  createdAt: ts("created_at").notNull().defaultNow()
});

export const site = pgTable("site", {
  id: text("id").primaryKey(),
  accountId: text("account_id")
    .notNull()
    .references(() => account.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  sourceUrl: text("source_url"),
  currentSnapshotId: text("current_snapshot_id"),
  draftSnapshotId: text("draft_snapshot_id"),
  draftLockedBy: text("draft_locked_by"),
  draftLockedAt: ts("draft_locked_at"),
  status: text("status").notNull().default("importing"),
  analyticsEnabled: boolean("analytics_enabled").notNull().default(true),
  timeZone: text("time_zone").notNull().default("UTC"),
  createdAt: ts("created_at").notNull().defaultNow()
});

export const siteSchedule = pgTable("site_schedule", {
  id: text("id").primaryKey(),
  siteId: text("site_id")
    .notNull()
    .references(() => site.id, { onDelete: "cascade" }),
  snapshotId: text("snapshot_id")
    .notNull()
    .references(() => snapshot.id),
  publishAt: ts("publish_at").notNull(),
  revertAt: ts("revert_at"),
  revertToSnapshotId: text("revert_to_snapshot_id").references(() => snapshot.id),
  status: text("status").notNull().default("scheduled"),
  actorUserId: text("actor_user_id"),
  summary: text("summary").notNull().default(""),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow()
});

/**
 * A site-wide notice with an optional window. The window is not enforced here:
 * the published file lists the alert and the page decides when it shows.
 */
export const siteAlert = pgTable(
  "site_alert",
  {
    siteId: text("site_id")
      .notNull()
      .references(() => site.id, { onDelete: "cascade" }),
    id: text("id").notNull(),
    message: text("message").notNull(),
    level: text("level").notNull().default("info"),
    href: text("href"),
    startsAt: ts("starts_at"),
    endsAt: ts("ends_at"),
    createdBy: text("created_by"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow()
  },
  (table) => [primaryKey({ columns: [table.siteId, table.id] })]
);

export const snapshot = pgTable("snapshot", {
  id: text("id").primaryKey(),
  siteId: text("site_id")
    .notNull()
    .references(() => site.id, { onDelete: "cascade" }),
  parentSnapshotId: text("parent_snapshot_id"),
  kind: text("kind").notNull(),
  storagePrefix: text("storage_prefix").notNull(),
  fileCount: integer("file_count").notNull().default(0),
  // int8. A 32-bit int overflows once a snapshot passes 2 GiB.
  bytes: bigint("bytes", { mode: "number" }).notNull().default(0),
  createdBy: text("created_by"),
  createdAt: ts("created_at").notNull().defaultNow()
});

export const siteDomain = pgTable("site_domain", {
  id: text("id").primaryKey(),
  siteId: text("site_id")
    .notNull()
    .references(() => site.id, { onDelete: "cascade" }),
  hostname: text("hostname").notNull().unique(),
  isPrimary: boolean("is_primary").notNull().default(false),
  status: text("status").notNull().default("pending"),
  records: jsonb("records")
    .notNull()
    .default(sql`'[]'::jsonb`),
  cloudfrontTenantId: text("cloudfront_tenant_id"),
  lastCheckedAt: ts("last_checked_at"),
  createdAt: ts("created_at").notNull().defaultNow()
});

export const importRun = pgTable("import_run", {
  id: text("id").primaryKey(),
  siteId: text("site_id")
    .notNull()
    .references(() => site.id, { onDelete: "cascade" }),
  sourceUrl: text("source_url").notNull(),
  status: text("status").notNull(),
  options: jsonb("options")
    .notNull()
    .default(sql`'{}'::jsonb`),
  stats: jsonb("stats")
    .notNull()
    .default(sql`'{}'::jsonb`),
  fidelityReport: jsonb("fidelity_report"),
  error: text("error"),
  /** The ECS task running this import. Empty when the import runs inside the web process. */
  taskArn: text("task_arn"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow()
});

/**
 * One publish of a site, run in the background so the request that asked for it
 * returns at once. `kind` is `go-live`, `draft`, `change`, or `restore`.
 * `status` is `queued`, `running`, `succeeded`, `failed`, or `blocked` (the
 * publish checks refused it). The unique index allows one queued or running
 * run per site. `step` is the phase running now and `timings` lists the phases
 * that finished, with their own durations. `updatedAt` is the heartbeat: a run
 * that stops beating belongs to a process that died.
 */
export const publishRun = pgTable(
  "publish_run",
  {
    id: text("id").primaryKey(),
    siteId: text("site_id")
      .notNull()
      .references(() => site.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    status: text("status").notNull(),
    step: text("step"),
    input: jsonb("input")
      .notNull()
      .default(sql`'{}'::jsonb`),
    timings: jsonb("timings")
      .notNull()
      .default(sql`'[]'::jsonb`),
    actorUserId: text("actor_user_id"),
    error: text("error"),
    startedAt: ts("started_at"),
    finishedAt: ts("finished_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow()
  },
  (table) => [
    uniqueIndex("publish_run_one_active")
      .on(table.siteId)
      .where(sql`${table.status} in ('queued', 'running')`)
  ]
);

export const siteRedirect = pgTable(
  "site_redirect",
  {
    id: text("id").primaryKey(),
    siteId: text("site_id")
      .notNull()
      .references(() => site.id, { onDelete: "cascade" }),
    fromPath: text("from_path").notNull(),
    toPath: text("to_path").notNull(),
    code: integer("code").notNull().default(301),
    source: text("source").notNull()
  },
  (table) => [uniqueIndex("site_redirect_from").on(table.siteId, table.fromPath)]
);

export const thread = pgTable("thread", {
  id: text("id").primaryKey(),
  siteId: text("site_id")
    .notNull()
    .references(() => site.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  status: text("status").notNull().default("open"),
  createdBy: text("created_by").references(() => user.id),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow()
});

export const message = pgTable("message", {
  id: text("id").primaryKey(),
  threadId: text("thread_id")
    .notNull()
    .references(() => thread.id, { onDelete: "cascade" }),
  author: text("author").notNull(),
  userId: text("user_id").references(() => user.id),
  body: text("body").notNull(),
  attachments: jsonb("attachments")
    .notNull()
    .default(sql`'[]'::jsonb`),
  createdAt: ts("created_at").notNull().defaultNow()
});

export const changeRequest = pgTable("change_request", {
  id: text("id").primaryKey(),
  threadId: text("thread_id")
    .notNull()
    .references(() => thread.id, { onDelete: "cascade" }),
  siteId: text("site_id")
    .notNull()
    .references(() => site.id, { onDelete: "cascade" }),
  status: text("status").notNull(),
  sourceSnapshotId: text("source_snapshot_id"),
  resultSnapshotId: text("result_snapshot_id"),
  holdReason: text("hold_reason"),
  summary: text("summary"),
  usage: jsonb("usage"),
  /** Site-edit tool calls for this change: tool, mode, and files. */
  toolLog: jsonb("tool_log")
    .notNull()
    .default(sql`'[]'::jsonb`),
  error: text("error"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow()
});

export const previewSession = pgTable("preview_session", {
  id: text("id").primaryKey(),
  siteId: text("site_id")
    .notNull()
    .references(() => site.id, { onDelete: "cascade" }),
  changeRequestId: text("change_request_id").references(() => changeRequest.id, {
    onDelete: "cascade"
  }),
  snapshotId: text("snapshot_id")
    .notNull()
    .references(() => snapshot.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull(),
  expiresAt: ts("expires_at").notNull(),
  status: text("status").notNull().default("ready"),
  createdAt: ts("created_at").notNull().defaultNow()
});

export const publishEvent = pgTable("publish_event", {
  id: text("id").primaryKey(),
  siteId: text("site_id")
    .notNull()
    .references(() => site.id, { onDelete: "cascade" }),
  fromSnapshotId: text("from_snapshot_id"),
  toSnapshotId: text("to_snapshot_id").notNull(),
  actorUserId: text("actor_user_id"),
  kind: text("kind").notNull(),
  createdAt: ts("created_at").notNull().defaultNow()
});

export const leadForm = pgTable(
  "lead_form",
  {
    id: text("id").primaryKey(),
    siteId: text("site_id")
      .notNull()
      .references(() => site.id, { onDelete: "cascade" }),
    formKey: text("form_key").notNull(),
    name: text("name").notNull(),
    notifyEmails: text("notify_emails")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    createdAt: ts("created_at").notNull().defaultNow()
  },
  (table) => [uniqueIndex("lead_form_site_key").on(table.siteId, table.formKey)]
);

/**
 * Server-side secrets for a site's plugins, such as a search provider's admin
 * key. `ciphertext` is AES-256-GCM output bound to the site, plugin, and name.
 * Nothing reads a value back to a browser. The admin page shows only which
 * names are set.
 */
export const pluginSecret = pgTable(
  "plugin_secret",
  {
    siteId: text("site_id")
      .notNull()
      .references(() => site.id, { onDelete: "cascade" }),
    pluginId: text("plugin_id").notNull(),
    name: text("name").notNull(),
    ciphertext: text("ciphertext").notNull(),
    updatedBy: text("updated_by"),
    updatedAt: ts("updated_at").notNull().defaultNow()
  },
  (table) => [primaryKey({ columns: [table.siteId, table.pluginId, table.name] })]
);

export const formSubmission = pgTable("form_submission", {
  id: text("id").primaryKey(),
  leadFormId: text("lead_form_id")
    .notNull()
    .references(() => leadForm.id, { onDelete: "cascade" }),
  siteId: text("site_id")
    .notNull()
    .references(() => site.id, { onDelete: "cascade" }),
  fields: jsonb("fields").notNull(),
  ipHash: text("ip_hash"),
  userAgent: text("user_agent"),
  status: text("status").notNull().default("stored"),
  createdAt: ts("created_at").notNull().defaultNow()
});

export const analyticsEvent = pgTable("analytics_event", {
  id: text("id").primaryKey(),
  siteId: text("site_id")
    .notNull()
    .references(() => site.id, { onDelete: "cascade" }),
  path: text("path").notNull(),
  referrer: text("referrer"),
  visitorHash: text("visitor_hash").notNull(),
  createdAt: ts("created_at").notNull().defaultNow()
});

export const analyticsDaily = pgTable(
  "analytics_daily",
  {
    id: text("id").primaryKey(),
    siteId: text("site_id")
      .notNull()
      .references(() => site.id, { onDelete: "cascade" }),
    day: text("day").notNull(),
    path: text("path").notNull(),
    pageviews: integer("pageviews").notNull().default(0),
    visitors: integer("visitors").notNull().default(0),
    topReferrers: jsonb("top_referrers")
      .notNull()
      .default(sql`'[]'::jsonb`)
  },
  (table) => [uniqueIndex("analytics_daily_key").on(table.siteId, table.day, table.path)]
);

export const auditLog = pgTable("audit_log", {
  id: text("id").primaryKey(),
  actor: text("actor"),
  action: text("action").notNull(),
  target: text("target"),
  data: jsonb("data"),
  createdAt: ts("created_at").notNull().defaultNow()
});

export const rateBucket = pgTable("rate_bucket", {
  key: text("key").primaryKey(),
  tokens: integer("tokens").notNull(),
  updatedAt: ts("updated_at").notNull().defaultNow()
});

export type WebhookDelivery = {
  at: string;
  event: string;
  sent: boolean;
  summary: string;
};

export const webhookEndpoint = pgTable(
  "webhook_endpoint",
  {
    id: text("id").primaryKey(),
    siteId: text("site_id")
      .notNull()
      .references(() => site.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    url: text("url").notNull(),
    enabled: boolean("enabled").notNull().default(false),
    events: text("events").array().notNull(),
    deliveries: jsonb("deliveries").$type<WebhookDelivery[]>().notNull().default([])
  },
  (table) => [index("webhook_endpoint_site").on(table.siteId)]
);
