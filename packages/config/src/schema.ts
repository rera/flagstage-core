import { z } from "zod";

import { ENV_FIELDS, PLACEHOLDER_SECRETS } from "./fields";
import { ConfigError } from "./errors";
import {
  DEFAULT_IMPORT_HOST_INTERVAL_MS,
  MAX_IMPORT_HOST_INTERVAL_MS,
  MAX_IMPORT_MAX_ASSETS,
  MAX_IMPORT_MAX_PAGES
} from "./importer-settings";
import { findConfigFile, loadFileConfig, type FileConfig } from "./file";

function blankToUndefined(value: unknown): unknown {
  if (typeof value === "string" && value.trim() === "") return undefined;
  return value;
}

const boolish = z.preprocess(
  blankToUndefined,
  z
    .enum(["0", "1", "true", "false", "yes", "no"])
    .default("0")
    .transform((value) => value === "1" || value === "true" || value === "yes")
);

const optionalString = z.preprocess(blankToUndefined, z.string().min(1).optional());
const originList = z.preprocess(
  blankToUndefined,
  z
    .string()
    .refine(
      (value) =>
        value.split(",").every((item) => {
          try {
            const url = new URL(item.trim());
            return (
              (url.protocol === "https:" || url.protocol === "http:") &&
              !url.username &&
              !url.password &&
              url.pathname === "/" &&
              !url.search &&
              !url.hash
            );
          } catch {
            return false;
          }
        }),
      "must be a comma-separated list of HTTP(S) origins"
    )
    .optional()
);
const pluginSecretsKey = z.preprocess(
  blankToUndefined,
  z
    .string()
    .refine(
      (value) =>
        /^[A-Za-z0-9+/]{43}=$/.test(value) &&
        Buffer.from(value, "base64").toString("base64") === value,
      "must be 32 bytes, base64 encoded"
    )
    .optional()
);

const renderMode = z.preprocess(
  (value) => (typeof value === "string" ? value.trim().toLowerCase() || undefined : value),
  z.enum(["browser", "http"]).default("browser")
);

const optionalInt = (max: number) =>
  z.preprocess(blankToUndefined, z.coerce.number().int().positive().max(max).optional());

const intWithDefault = (fallback: number) =>
  z.preprocess(
    (value) => (value === undefined || value === "" ? String(fallback) : value),
    z.coerce.number().int().positive()
  );

const boundedIntWithDefault = (fallback: number, min: number, max: number) =>
  z.preprocess((value) => {
    const present = blankToUndefined(value);
    return present === undefined ? String(fallback) : present;
  }, z.coerce.number().int().min(min).max(max));

export const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    DATABASE_URL: z.string().min(1),
    BETTER_AUTH_SECRET: z.string().min(32),
    APP_URL: z.string().url(),
    STORAGE_DRIVER: z.enum(["fs", "s3"]).default("fs"),
    S3_BUCKET: optionalString,
    S3_REGION: optionalString,
    S3_ENDPOINT: optionalString,
    S3_FORCE_PATH_STYLE: boolish,
    FS_STORAGE_DIR: z.preprocess(blankToUndefined, z.string().min(1).default(".data/storage")),
    HOSTMAP_DRIVER: z.enum(["fs", "cloudfront-kvs"]).default("fs"),
    CLOUDFRONT_KVS_ARN: optionalString,
    CLOUDFRONT_DISTRIBUTION_ID: optionalString,
    CLOUDFRONT_CONNECTION_GROUP_ENDPOINT: optionalString,
    CLOUDFRONT_CONNECTION_GROUP_ID: optionalString,
    DOMAINS_DRIVER: z.enum(["none", "cloudfront-tenants"]).default("none"),
    AI_MODEL_SMALL: z.preprocess(
      blankToUndefined,
      z.string().min(1).default("amazon.nova-micro-v1:0")
    ),
    AGENT_MODEL: z.preprocess(
      blankToUndefined,
      z.string().min(1).default("amazon.nova-micro-v1:0")
    ),
    AGENT_TIMEOUT_SEC: intWithDefault(600),
    MAIL_FROM: optionalString,
    FORM_NOTIFY_EMAIL: optionalString,
    EMAIL_PASSWORD_ENABLED: z.preprocess(
      (value) => (value === undefined || value === "" ? "1" : value),
      z
        .enum(["0", "1", "true", "false", "yes", "no"])
        .transform((value) => value === "1" || value === "true" || value === "yes")
    ),
    IMPORT_MAX_DEPTH: intWithDefault(6),
    IMPORT_MAX_PAGES: optionalInt(MAX_IMPORT_MAX_PAGES),
    IMPORT_MAX_ASSETS: optionalInt(MAX_IMPORT_MAX_ASSETS),
    IMPORT_HOST_INTERVAL_MS: boundedIntWithDefault(
      DEFAULT_IMPORT_HOST_INTERVAL_MS,
      0,
      MAX_IMPORT_HOST_INTERVAL_MS
    ),
    IMPORT_RENDER: renderMode,
    IMPORT_RENDER_CONCURRENCY: intWithDefault(4),
    IMPORT_RENDER_TIMEOUT_MS: intWithDefault(10_000),
    IMPORT_RENDER_NO_SANDBOX: boolish,
    ANALYTICS_ENABLED: z.preprocess(
      (value) => (value === undefined || value === "" ? "1" : value),
      z
        .enum(["0", "1", "true", "false", "yes", "no"])
        .transform((value) => value === "1" || value === "true" || value === "yes")
    ),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .default("info"),
    METRICS_TOKEN: optionalString,
    FLAGSTAGE_ALGOLIA_ENDPOINTS: originList,
    PLUGIN_SECRETS_KEY: pluginSecretsKey
  })
  .superRefine((value, ctx) => {
    if (value.NODE_ENV === "production") {
      if (
        PLACEHOLDER_SECRETS.has(value.BETTER_AUTH_SECRET) ||
        value.BETTER_AUTH_SECRET.length < 32
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["BETTER_AUTH_SECRET"],
          message: "Production requires a unique secret of at least 32 characters."
        });
      }
    }
    if (value.STORAGE_DRIVER === "s3") {
      if (!value.S3_BUCKET) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["S3_BUCKET"],
          message: "S3_BUCKET is required when STORAGE_DRIVER=s3."
        });
      }
      if (!value.S3_REGION) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["S3_REGION"],
          message: "S3_REGION is required when STORAGE_DRIVER=s3."
        });
      }
    }
    if (value.HOSTMAP_DRIVER === "cloudfront-kvs" && !value.CLOUDFRONT_KVS_ARN) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["CLOUDFRONT_KVS_ARN"],
        message: "CLOUDFRONT_KVS_ARN is required when HOSTMAP_DRIVER=cloudfront-kvs."
      });
    }
    if (value.DOMAINS_DRIVER === "cloudfront-tenants") {
      if (!value.CLOUDFRONT_DISTRIBUTION_ID) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["CLOUDFRONT_DISTRIBUTION_ID"],
          message: "CLOUDFRONT_DISTRIBUTION_ID is required when DOMAINS_DRIVER=cloudfront-tenants."
        });
      }
      if (!value.CLOUDFRONT_CONNECTION_GROUP_ENDPOINT) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["CLOUDFRONT_CONNECTION_GROUP_ENDPOINT"],
          message:
            "CLOUDFRONT_CONNECTION_GROUP_ENDPOINT is required when DOMAINS_DRIVER=cloudfront-tenants."
        });
      }
      if (!value.CLOUDFRONT_CONNECTION_GROUP_ID) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["CLOUDFRONT_CONNECTION_GROUP_ID"],
          message:
            "CLOUDFRONT_CONNECTION_GROUP_ID is required when DOMAINS_DRIVER=cloudfront-tenants."
        });
      }
    }
  });

export type Config = z.infer<typeof envSchema> & {
  product?: FileConfig;
  productPath?: string;
};

export { ConfigError } from "./errors";

export function loadConfig(source: Record<string, string | undefined> = process.env): Config {
  const picked: Record<string, string | undefined> = {};
  for (const field of ENV_FIELDS) {
    picked[field.name] = source[field.name];
  }
  let product: FileConfig | undefined;
  let productPath: string | undefined;
  if (source === process.env && process.env.NEXT_PHASE !== "phase-production-build") {
    productPath = findConfigFile();
    if (productPath) {
      product = loadFileConfig(productPath);
      picked.MAIL_FROM ??= product.sesFrom;
      picked.S3_REGION ??= product.region;
      picked.AI_MODEL_SMALL ??= product.bedrockModelId;
      picked.AGENT_MODEL ??= product.bedrockModelId;
    } else if ((picked.NODE_ENV ?? process.env.NODE_ENV) === "production") {
      throw new ConfigError(
        "Missing flagstage.config.json. Add it in the working directory or set FLAGSTAGE_CONFIG."
      );
    }
  }
  const parsed = envSchema.safeParse(picked);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join(".") : "config";
      return `- ${path}: ${issue.message}`;
    });
    throw new ConfigError(`Invalid configuration:\n${lines.join("\n")}`);
  }
  return { ...parsed.data, product, productPath };
}

export function appOrigin(config: Config): URL {
  return new URL(config.APP_URL);
}
