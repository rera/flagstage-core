import type { z } from "zod";

export type SettingField = {
  name: string;
  label: string;
  help: string;
  /** `json` is any value the simple inputs cannot hold: objects, lists of objects. */
  type: "boolean" | "string" | "number" | "choice" | "list" | "json";
  choices?: string[];
  defaultValue: unknown;
  required: boolean;
};

const WORDS: Record<string, string> = {
  id: "ID",
  ids: "IDs",
  url: "URL",
  urls: "URLs",
  api: "API",
  gtm: "GTM",
  ga4: "GA4",
  ssl: "SSL",
  seo: "SEO",
  css: "CSS",
  html: "HTML",
  json: "JSON",
  utm: "UTM",
  tiktok: "TikTok",
  linkedin: "LinkedIn"
};

/** A field name as a label: `appId` is "App ID", `gtmContainerId` is "GTM container ID". */
function humanize(name: string): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .toLowerCase()
    .split(" ")
    .filter(Boolean)
    .map((word) => WORDS[word] ?? word);
  const text = words.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

type Unwrapped = {
  schema: z.ZodTypeAny;
  optional: boolean;
  fallback: { has: boolean; value?: unknown };
};

/** Zod classes can come from another copy of zod, so match on the type name. */
function kind(schema: z.ZodTypeAny): string {
  return (schema._def as { typeName?: string }).typeName ?? "";
}

function unwrap(input: z.ZodTypeAny): Unwrapped {
  let schema = input;
  let optional = false;
  const fallback: Unwrapped["fallback"] = { has: false };
  for (let depth = 0; depth < 8; depth += 1) {
    const name = kind(schema);
    const def = schema._def as Record<string, unknown>;
    if (name === "ZodDefault") {
      fallback.has = true;
      fallback.value = (def.defaultValue as () => unknown)();
      schema = def.innerType as z.ZodTypeAny;
    } else if (name === "ZodOptional" || name === "ZodNullable") {
      optional = true;
      schema = def.innerType as z.ZodTypeAny;
    } else if (name === "ZodEffects") {
      schema = def.schema as z.ZodTypeAny;
    } else {
      break;
    }
  }
  return { schema, optional, fallback };
}

/**
 * Describe a plugin's settings schema as form fields, so the admin page can
 * draw a form without a hand-written view. A top-level object becomes one
 * field per key. Anything the simple inputs cannot hold becomes a JSON field.
 */
export function describeSettings(schema: z.ZodTypeAny): SettingField[] {
  const root = unwrap(schema).schema;
  if (kind(root) !== "ZodObject") return [];
  const shape = (root as z.AnyZodObject).shape as Record<string, z.ZodTypeAny>;
  return Object.entries(shape).map(([name, field]) => {
    const { schema: inner, optional, fallback } = unwrap(field);
    const base = {
      name,
      label: humanize(name),
      help: field.description ?? inner.description ?? "",
      defaultValue: fallback.has ? fallback.value : undefined,
      required: !optional && !fallback.has
    };
    const typeName = kind(inner);
    if (typeName === "ZodBoolean") return { ...base, type: "boolean" as const };
    if (typeName === "ZodNumber") return { ...base, type: "number" as const };
    if (typeName === "ZodString") return { ...base, type: "string" as const };
    if (typeName === "ZodEnum") {
      const options = (inner._def as { values: string[] }).values;
      return { ...base, type: "choice" as const, choices: [...options] };
    }
    if (typeName === "ZodArray") {
      const element = (inner._def as { type: z.ZodTypeAny }).type;
      if (kind(unwrap(element).schema) === "ZodString") return { ...base, type: "list" as const };
    }
    return { ...base, type: "json" as const };
  });
}

/**
 * Read a submitted form into a settings object, using the fields
 * {@link describeSettings} returned. Checkboxes send nothing when off.
 * A list is one entry per line. Empty optional fields are left out.
 * Throws a readable message when a JSON field does not parse.
 */
export function settingsFromForm(
  fields: readonly SettingField[],
  form: { get(name: string): FormDataEntryValue | null }
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    const raw = form.get(`setting:${field.name}`);
    const text = typeof raw === "string" ? raw : "";
    if (field.type === "boolean") {
      out[field.name] = raw === "on" || raw === "true";
      continue;
    }
    if (text.trim() === "") {
      if (field.required && field.type !== "list")
        out[field.name] = field.type === "number" ? Number.NaN : "";
      else if (field.type === "list") out[field.name] = [];
      continue;
    }
    if (field.type === "number") out[field.name] = Number(text);
    else if (field.type === "list") {
      out[field.name] = text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    } else if (field.type === "json") {
      try {
        out[field.name] = JSON.parse(text);
      } catch {
        throw new Error(`${field.label} is not valid JSON.`);
      }
    } else out[field.name] = text.trim();
  }
  return out;
}
