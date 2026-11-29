/**
 * URL patterns map one entry to the path its page is published at.
 *
 *   /story/{slug}            the field with id `slug`
 *   /{route|slug}            the first of these fields that has a value
 *   /news/{yyyy}/{slug}      year, month, and day of the entry's date
 *   /{type}/{id}             the content type ID and the entry ID
 *
 * A field value becomes one or more path segments. Slashes inside a value are
 * kept, so a `route` of `partner/golf` works. A pattern whose fields are all
 * empty gives no path, and the entry is reported as skipped.
 */

export type PatternEntry = {
  id: string;
  type: string;
  fields: Record<string, unknown>;
  /** ISO date used for `{yyyy}`, `{mm}`, and `{dd}`. */
  date: string | undefined;
};

function scalar(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function cleanSegments(value: string): string {
  return value
    .split("/")
    .map((part) => part.trim())
    .filter((part) => part !== "" && part !== "." && part !== "..")
    .map((part) => encodeURIComponent(decodeSafe(part)))
    .join("/");
}

function decodeSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function tokenValue(name: string, entry: PatternEntry): string {
  switch (name) {
    case "id":
      return entry.id;
    case "type":
      return entry.type;
    case "yyyy":
    case "mm":
    case "dd": {
      const date = entry.date ? new Date(entry.date) : null;
      if (!date || Number.isNaN(date.getTime())) return "";
      if (name === "yyyy") return String(date.getUTCFullYear());
      const part = name === "mm" ? date.getUTCMonth() + 1 : date.getUTCDate();
      return String(part).padStart(2, "0");
    }
    default:
      return scalar(entry.fields[name]);
  }
}

/** Returns the path, or null when a `{token}` has no value. */
export function expandPattern(pattern: string, entry: PatternEntry): string | null {
  let missing = false;
  const filled = pattern.replace(/\{([^{}]+)\}/g, (_whole, spec: string) => {
    for (const name of spec.split("|").map((part) => part.trim())) {
      const value = cleanSegments(tokenValue(name, entry));
      if (value) return value;
    }
    missing = true;
    return "";
  });
  if (missing) return null;
  const path = `/${filled
    .split("/")
    .filter((part) => part !== "")
    .join("/")}`;
  return path;
}

export function patternFields(pattern: string): string[] {
  const names = new Set<string>();
  for (const match of pattern.matchAll(/\{([^{}]+)\}/g)) {
    for (const name of (match[1] ?? "").split("|")) names.add(name.trim());
  }
  return [...names];
}
