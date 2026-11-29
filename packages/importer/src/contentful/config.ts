import { z } from "zod";

/**
 * Settings for one Contentful import. This object is stored on the import row
 * (`import_run.options.config`). It never holds the access token. The token is
 * passed separately as the `accessToken` secret.
 */

export const CONTENT_ROLES = ["page", "element", "data", "skip"] as const;
export type ContentRole = (typeof CONTENT_ROLES)[number];

const optionalFieldId = z.string().trim().min(1).max(64).optional();

export const typeConfigSchema = z.object({
  /** False leaves the type out even when another type links to it. Linked entries are still resolved for rendering. */
  include: z.boolean().default(true),
  /** Overrides the role inferred from the content model. */
  role: z.enum(CONTENT_ROLES).optional(),
  /**
   * Entries to import for this type. Absent uses `sampleLimit`. `null` means
   * no limit for this type even when `sampleLimit` is set.
   */
  limit: z.number().int().positive().nullable().optional(),
  /** Public URL path for one entry, such as `/story/{slug}`. See `urlpattern.ts`. */
  urlPattern: z.string().trim().max(300).optional(),
  /** Field ids to use instead of the ones inferred from the content model. */
  fields: z
    .object({
      slug: optionalFieldId,
      title: optionalFieldId,
      summary: optionalFieldId,
      body: optionalFieldId,
      image: optionalFieldId,
      date: optionalFieldId
    })
    .default({})
});
export type TypeConfig = z.infer<typeof typeConfigSchema>;

export const contentfulConfigSchema = z.object({
  spaceId: z
    .string()
    .trim()
    .regex(/^[a-z0-9]{4,40}$/i, "A Contentful space ID is letters and digits."),
  environment: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9._-]{0,39}$/i, "Use an environment ID such as master.")
    .default("master"),
  /** Contentful data residency. `eu` uses the cdn.eu.contentful.com hosts. */
  region: z.enum(["us", "eu"]).default("us"),
  /** Read drafts through the Content Preview API. The Sync API is not available there. */
  preview: z.boolean().default(false),
  /** A locale code in the space. Empty uses the space's default locale. */
  locale: z.string().trim().max(20).optional(),
  /**
   * Per content type settings, keyed by content type ID. Empty imports every
   * type whose role is inferred as `page`, plus what those pages link to.
   */
  contentTypes: z.record(z.string(), typeConfigSchema).default({}),
  /** Default entries per content type. Absent or null means every entry. */
  sampleLimit: z.number().int().positive().nullable().optional(),
  /** Which entries a limit keeps: newest first publication or oldest first. */
  sampleOrder: z.enum(["newest", "oldest"]).default("newest"),
  /**
   * Origin of the published site. Public pages are fetched from here to derive
   * templates. Defaults to the origin of the import address.
   */
  publicOrigin: z.string().url().optional(),
  /** Published pages sampled per content type to derive its template. 0 skips sampling. */
  templateSamples: z.number().int().min(0).max(10).default(3),
  /** `rehost` downloads files into the site. `link` keeps Contentful URLs. */
  assets: z.enum(["rehost", "link"]).default("rehost"),
  /**
   * `sync` reads types without a limit through the Sync API so a re-import
   * only transfers changes. `query` always reads through the Entries endpoint.
   * `auto` is `sync` when the space allows it.
   */
  mode: z.enum(["auto", "query", "sync"]).default("auto"),
  /** `cursor` uses `cursor=true` pagination. `skip` uses skip and limit. */
  pagination: z.enum(["cursor", "skip"]).default("cursor"),
  /** How many link levels from an imported entry are resolved. */
  linkDepth: z.number().int().min(1).max(5).default(2),
  /** Re-derive templates even when the previous import already has one. */
  refreshTemplates: z.boolean().default(false)
});

export type ContentfulConfig = z.infer<typeof contentfulConfigSchema>;
export type ContentfulConfigInput = z.input<typeof contentfulConfigSchema>;

export class ContentfulConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContentfulConfigError";
  }
}

export function parseContentfulConfig(value: unknown): ContentfulConfig {
  const parsed = contentfulConfigSchema.safeParse(value ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues.map(
      (issue) => `${issue.path.join(".") || "config"}: ${issue.message}`
    );
    throw new ContentfulConfigError(`Invalid Contentful settings. ${issues.join("; ")}`);
  }
  for (const [id, type] of Object.entries(parsed.data.contentTypes)) {
    const pattern = type.urlPattern;
    if (pattern !== undefined && pattern !== "" && !pattern.startsWith("/")) {
      throw new ContentfulConfigError(
        `Invalid Contentful settings. contentTypes.${id}.urlPattern: Start the URL pattern with /.`
      );
    }
    if (pattern && !isPlainPathPattern(pattern)) {
      throw new ContentfulConfigError(
        `Invalid Contentful settings. contentTypes.${id}.urlPattern: A URL pattern is a plain path. Leave out ?, #, \\, and . or .. segments.`
      );
    }
  }
  return parsed.data;
}

/**
 * Pages are stored by path, so a query or fragment in the pattern would give
 * two entries the same file. The `{token}` values are cleaned separately.
 */
function isPlainPathPattern(pattern: string): boolean {
  let text = pattern.replace(/\{[^{}]*\}/g, "x");
  try {
    text = decodeURIComponent(text);
  } catch {
    return false;
  }
  if (/[?#\\]/.test(text)) return false;
  return !text.split("/").some((segment) => segment === "." || segment === "..");
}

const HOSTS = {
  us: { cdn: "https://cdn.contentful.com", preview: "https://preview.contentful.com" },
  eu: { cdn: "https://cdn.eu.contentful.com", preview: "https://preview.eu.contentful.com" }
} as const;

/**
 * Base URL of the API. Operators can point it at a mock or proxy with
 * `FLAGSTAGE_CONTENTFUL_API_BASE`. That variable is read from the process
 * environment only, never from import settings, so a site editor cannot aim
 * the importer at an arbitrary host.
 */
export function apiBase(
  config: Pick<ContentfulConfig, "region" | "preview">,
  env: Record<string, string | undefined> = process.env
): string {
  const override = env.FLAGSTAGE_CONTENTFUL_API_BASE?.trim();
  if (override) return override.replace(/\/+$/, "");
  const hosts = HOSTS[config.region];
  return config.preview ? hosts.preview : hosts.cdn;
}

/** The effective limit for one type: its own, else the default, else none. */
export function limitFor(config: ContentfulConfig, typeId: string): number | null {
  const own = config.contentTypes[typeId]?.limit;
  if (own !== undefined) return own;
  return config.sampleLimit ?? null;
}

/** Strips anything that looks like a bearer token from a message before it is logged or stored. */
export function redact(message: string, secrets: readonly string[]): string {
  let out = message;
  for (const secret of secrets) {
    if (secret.length >= 6) out = out.split(secret).join("[token]");
  }
  return out
    .replace(/(access_token=)[^&\s"']+/gi, "$1[token]")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/g, "$1[token]");
}
