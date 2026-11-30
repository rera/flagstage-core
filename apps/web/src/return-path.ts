const PLACEHOLDER_ORIGIN = "http://return-path.invalid";

/**
 * Returns `value` only when it is a path on this site. Anything that a browser could
 * resolve to another origin (`//host`, `/\host`, absolute URLs, control characters)
 * falls back, so a sign-in link cannot be turned into an open redirect.
 */
export function safeReturnPath(value: unknown, fallback: string): string {
  if (typeof value !== "string" || !value.startsWith("/")) return fallback;
  if (value.startsWith("//") || value.includes("\\")) return fallback;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(value)) return fallback;
  try {
    if (new URL(value, PLACEHOLDER_ORIGIN).origin !== PLACEHOLDER_ORIGIN) return fallback;
  } catch {
    return fallback;
  }
  return value;
}

export function signInHref(next?: string): string {
  const path = safeReturnPath(next, "");
  return path ? `/sign-in?next=${encodeURIComponent(path)}` : "/sign-in";
}
