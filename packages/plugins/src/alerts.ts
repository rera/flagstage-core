import { z } from "zod/v4";

/** Version of the alerts JSON file. Bump it when a field's meaning changes. */
export const ALERTS_FORMAT_VERSION = 1;

/** Where a site publishes its alerts, under the tree the live host serves with a short cache. */
export const ALERTS_PATH = "_content/alerts.json";
export const ALERTS_SCHEMA_PATH = "_content/schema/alerts.schema.json";

/** The browser script every page loads. It reads {@link ALERTS_PATH} and shows the active alerts. */
export const ALERTS_SCRIPT_PATH = "_flagstage/alerts.js";
export const ALERTS_SCRIPT_URL = `/${ALERTS_SCRIPT_PATH}`;

export const ALERT_LEVELS = ["info", "warning", "critical"] as const;
export type AlertLevel = (typeof ALERT_LEVELS)[number];

/** A link that is a site path or a full address, and cannot run script. */
export function isSafeHref(value: string): boolean {
  const href = value.trim();
  const normalized = [...href].filter((character) => character > " ").join("");
  return (
    normalized !== "" &&
    !normalized.startsWith("#") &&
    !/^(?:javascript|data|vbscript):/i.test(normalized)
  );
}

const instant = z
  .string()
  .refine((value) => !Number.isNaN(Date.parse(value)), "Use a date such as 2026-07-01T09:00:00Z.");

const alertId = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, "Use letters, digits, dashes, and underscores.");

/** What an editor supplies for one alert. */
export const alertInputSchema = z
  .object({
    id: alertId,
    message: z.string().trim().min(1, "Write a message.").max(500, "Keep it to 500 characters."),
    level: z.enum(ALERT_LEVELS).default("info"),
    href: z
      .string()
      .trim()
      .max(2000)
      .refine(isSafeHref, "Use a site path or a safe full address.")
      .optional(),
    startsAt: instant.optional(),
    endsAt: instant.optional()
  })
  .refine(
    (alert) =>
      !alert.startsAt || !alert.endsAt || Date.parse(alert.startsAt) < Date.parse(alert.endsAt),
    { message: "An alert must start before it ends.", path: ["endsAt"] }
  );

export type AlertInput = z.input<typeof alertInputSchema>;

/** One alert as stored and published. Times are ISO 8601 UTC. */
export type SiteAlert = {
  id: string;
  message: string;
  level: AlertLevel;
  href?: string;
  startsAt?: string;
  endsAt?: string;
};

export class AlertError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AlertError";
  }
}

/**
 * Check one alert and put it in its stored form: blank optional fields are
 * dropped and times become ISO 8601 UTC. Throws {@link AlertError} with every
 * problem in one message.
 */
export function parseAlert(input: unknown): SiteAlert {
  const raw =
    typeof input === "object" && input !== null ? { ...(input as Record<string, unknown>) } : input;
  if (typeof raw === "object" && raw !== null) {
    const fields = raw as Record<string, unknown>;
    for (const key of ["href", "startsAt", "endsAt"]) {
      const value = fields[key];
      if (value === null || (typeof value === "string" && value.trim() === "")) delete fields[key];
    }
  }
  const result = alertInputSchema.safeParse(raw);
  if (!result.success) {
    throw new AlertError(
      result.error.issues
        .map((issue) => `${issue.path.join(".") || "alert"}: ${issue.message}`)
        .join("; ")
    );
  }
  const alert = result.data;
  return {
    id: alert.id,
    message: alert.message,
    level: alert.level,
    ...(alert.href ? { href: alert.href } : {}),
    ...(alert.startsAt ? { startsAt: new Date(alert.startsAt).toISOString() } : {}),
    ...(alert.endsAt ? { endsAt: new Date(alert.endsAt).toISOString() } : {})
  };
}

const alertShape = z.strictObject({
  id: z.string().describe("Stable, so a front end can remember that a visitor dismissed it."),
  message: z.string(),
  level: z.enum(ALERT_LEVELS),
  href: z.string().optional(),
  startsAt: z
    .string()
    .optional()
    .describe("ISO 8601 UTC. The alert is shown from this time. Omit for no start."),
  endsAt: z
    .string()
    .optional()
    .describe("ISO 8601 UTC. The alert is shown until this time. Omit for no end.")
});

export const alertsFileSchema = z.strictObject({
  version: z.literal(ALERTS_FORMAT_VERSION),
  kind: z.literal("alerts"),
  alerts: z
    .array(alertShape)
    .describe(
      "Every alert that has not ended, with its window. Filter them by time when you render, see activeAlerts."
    )
});

export type AlertsFile = z.infer<typeof alertsFileSchema>;

/** The JSON Schema (draft 2020-12) of the alerts file. It is published beside the file. */
export function alertsJsonSchema(): Record<string, unknown> {
  return {
    ...z.toJSONSchema(alertsFileSchema, { io: "output" }),
    $id: "alerts.schema.json",
    title: `Flagstage alerts, version ${ALERTS_FORMAT_VERSION}`
  };
}

export type AlertStatus = "active" | "upcoming" | "past";

export function alertStatus(
  alert: Pick<SiteAlert, "startsAt" | "endsAt">,
  now: Date = new Date()
): AlertStatus {
  const time = now.getTime();
  if (alert.startsAt && Date.parse(alert.startsAt) > time) return "upcoming";
  if (alert.endsAt && Date.parse(alert.endsAt) <= time) return "past";
  return "active";
}

/**
 * The alerts that apply at `now`. The file lists every alert with its window,
 * and the reader picks the ones to show, so the answer is right whenever the
 * file is read and not only when it was written.
 */
export function activeAlerts(
  file: Pick<AlertsFile, "alerts">,
  now: Date = new Date()
): SiteAlert[] {
  return file.alerts.filter((item) => alertStatus(item, now) === "active");
}

/**
 * The file a site publishes. An alert that has already ended is left out, so
 * the file does not grow for ever. Order is by start, then id, so the same
 * alerts always give the same bytes.
 */
export function alertsFile(alerts: readonly SiteAlert[], now: Date = new Date()): AlertsFile {
  const start = (alert: SiteAlert) =>
    alert.startsAt ? Date.parse(alert.startsAt) : Number.NEGATIVE_INFINITY;
  const kept = alerts
    .filter((alert) => alertStatus(alert, now) !== "past")
    .sort((a, b) => {
      const diff = start(a) === start(b) ? 0 : start(a) < start(b) ? -1 : 1;
      return diff !== 0 ? diff : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
  return { version: ALERTS_FORMAT_VERSION, kind: "alerts", alerts: kept };
}

export function serializeAlertsFile(file: AlertsFile): string {
  return `${JSON.stringify(file)}\n`;
}

/**
 * The browser script. It reads the alerts file, shows the alerts whose window
 * has opened, and shows or hides others at the moment their window opens or
 * closes while the page is open. It builds the banner with text nodes, so a
 * message is never read as markup.
 */
export const ALERTS_SCRIPT_SOURCE = `(function () {
  if (window.__flagstageAlerts) return;
  window.__flagstageAlerts = true;
  var FILE = "/${ALERTS_PATH}";
  var COLORS = {
    info: ["#e8f1fb", "#0b2e4f", "#9fc3e8"],
    warning: ["#fff4d6", "#5c3d00", "#e6c76f"],
    critical: ["#fde8e8", "#6b0f0f", "#e6a0a0"]
  };
  var MAX_DELAY = 2147483647;
  var alerts = [];
  var timer = null;
  function time(value) { var t = Date.parse(value); return isNaN(t) ? null : t; }
  function isActive(alert, now) {
    var start = alert.startsAt ? time(alert.startsAt) : null;
    var end = alert.endsAt ? time(alert.endsAt) : null;
    return (start === null || start <= now) && (end === null || end > now);
  }
  function safe(href) {
    if (typeof href !== "string") return false;
    var compact = href.replace(/[\\u0000-\\u0020]/g, "");
    return compact !== "" && compact.charAt(0) !== "#" && !/^(javascript|data|vbscript):/i.test(compact);
  }
  function build(alert) {
    var colors = COLORS[alert.level] || COLORS.info;
    var row = document.createElement("div");
    row.className = "flagstage-alert flagstage-alert--" + (COLORS[alert.level] ? alert.level : "info");
    row.setAttribute("data-flagstage-alert", alert.id);
    row.setAttribute("role", alert.level === "critical" ? "alert" : "status");
    row.style.cssText = "padding:10px 16px;font:15px/1.4 system-ui,sans-serif;text-align:center;background:" + colors[0] + ";color:" + colors[1] + ";border-bottom:1px solid " + colors[2];
    row.appendChild(document.createTextNode(alert.message));
    if (safe(alert.href)) {
      var link = document.createElement("a");
      link.href = alert.href;
      link.textContent = "Learn more";
      link.style.cssText = "margin-left:8px;color:inherit;text-decoration:underline";
      row.appendChild(link);
    }
    return row;
  }
  function render() {
    var now = Date.now();
    var old = document.querySelector("[data-flagstage-alerts]");
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var shown = alerts.filter(function (alert) { return isActive(alert, now); });
    if (shown.length && document.body) {
      var box = document.createElement("div");
      box.className = "flagstage-alerts";
      box.setAttribute("data-flagstage-alerts", "");
      shown.forEach(function (alert) { box.appendChild(build(alert)); });
      document.body.insertBefore(box, document.body.firstChild);
    }
    var next = null;
    alerts.forEach(function (alert) {
      [alert.startsAt, alert.endsAt].forEach(function (value) {
        var t = value ? time(value) : null;
        if (t !== null && t > now && (next === null || t < next)) next = t;
      });
    });
    if (timer) clearTimeout(timer);
    timer = next === null ? null : setTimeout(render, Math.min(next - now + 50, MAX_DELAY));
  }
  function start(file) {
    if (!file || file.version !== 1 || !Array.isArray(file.alerts)) return;
    alerts = file.alerts.filter(function (alert) { return alert && typeof alert.message === "string"; });
    render();
  }
  function go() {
    fetch(FILE, { credentials: "omit" })
      .then(function (response) { return response.ok ? response.json() : null; })
      .then(start)
      .catch(function () {});
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", go);
  else go();
})();
`;

/** Add the alerts script to a page. A page that has it already, or has no markup, is left alone. */
export function injectAlertsScript(html: string): string {
  if (html.includes(ALERTS_SCRIPT_URL) || !/<[a-z!]/i.test(html)) return html;
  const tag = `<script src="${ALERTS_SCRIPT_URL}" defer></script>`;
  const head = /<\/head\s*>/i.exec(html);
  if (head) return `${html.slice(0, head.index)}${tag}\n${html.slice(head.index)}`;
  const body = /<\/body\s*>/i.exec(html);
  if (body) return `${html.slice(0, body.index)}${tag}\n${html.slice(body.index)}`;
  return `${html}\n${tag}`;
}
