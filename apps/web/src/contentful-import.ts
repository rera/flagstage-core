import { parseContentfulConfig, sealSecret, type ContentfulConfig } from "@flagstage/importer";

/**
 * What the New site form sends for a Contentful import, turned into the
 * import row's options. The token is sealed here, so the row never holds it in
 * the clear. Nothing in this file logs or returns the token.
 */

export type ContentfulForm = {
  spaceId: string;
  environment: string;
  token: string;
  locale: string;
  sampleLimit: string;
  /** JSON from the type checklist: `{ [typeId]: { include, role, limit, urlPattern } }`. */
  types: string;
};

export type Prepared =
  | { ok: true; config: ContentfulConfig; secrets: Record<string, string> }
  | { ok: false; error: string };

export function readContentfulForm(form: FormData): ContentfulForm {
  const text = (name: string) => String(form.get(name) ?? "").trim();
  return {
    spaceId: text("contentfulSpace"),
    environment: text("contentfulEnvironment"),
    token: String(form.get("contentfulToken") ?? "").trim(),
    locale: text("contentfulLocale"),
    sampleLimit: text("contentfulSampleLimit"),
    types: text("contentfulTypes")
  };
}

function positiveInteger(value: string): number | null | undefined {
  if (value === "") return undefined;
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export function contentfulSettings(form: ContentfulForm): Record<string, unknown> | string {
  const limit = positiveInteger(form.sampleLimit);
  if (limit === null) return "The sample limit is a whole number above zero.";
  let types: unknown = {};
  if (form.types) {
    try {
      types = JSON.parse(form.types) as unknown;
    } catch {
      return "The content type choices could not be read.";
    }
    if (!types || typeof types !== "object" || Array.isArray(types)) {
      return "The content type choices could not be read.";
    }
  }
  return {
    spaceId: form.spaceId,
    ...(form.environment ? { environment: form.environment } : {}),
    ...(form.locale ? { locale: form.locale } : {}),
    ...(limit === undefined ? {} : { sampleLimit: limit }),
    contentTypes: types
  };
}

export function prepareContentfulImport(form: ContentfulForm, serverSecret: string): Prepared {
  if (!form.token) return { ok: false, error: "Enter a Content Delivery API access token." };
  const settings = contentfulSettings(form);
  if (typeof settings === "string") return { ok: false, error: settings };
  let config: ContentfulConfig;
  try {
    config = parseContentfulConfig(settings);
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "The Contentful settings are not valid."
    };
  }
  return {
    ok: true,
    config,
    secrets: { accessToken: sealSecret(form.token, serverSecret) }
  };
}
