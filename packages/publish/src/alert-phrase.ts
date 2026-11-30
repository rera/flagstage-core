import { ALERT_LEVELS, type AlertLevel } from "@flagstage/plugins";

import { resolveWhen } from "./when";

export type AlertIntent =
  | {
      action: "create";
      alert: {
        message: string;
        level: AlertLevel;
        href?: string;
        startsAt?: string;
        endsAt?: string;
      };
    }
  | { action: "end"; target: string | null };

const LEVELS = ALERT_LEVELS.join("|");
const CREATE = new RegExp(
  `^(?:please\\s+)?(?:add|create|post|put up|show)\\s+(?:an?\\s+|the\\s+)?(?:(${LEVELS})\\s+)?(?:site[- ]?wide\\s+)?alert\\b\\s*(?::|-|\\b(?:saying|that says|which says|says)\\b)\\s*(.+)$`,
  "is"
);
const END =
  /^(?:please\s+)?(?:end|stop|remove|cancel|take down|turn off)\s+(?:the\s+|that\s+|this\s+)?(?:(.+?)\s+)?alert\b(?:\s+(.+?))?\s*$/is;
const TAKE_DOWN =
  /^(?:please\s+)?take\s+(?:the\s+|that\s+|this\s+)?(?:(.+?)\s+)?alert\s+down\s*$/is;

function unquote(text: string): string {
  const trimmed = text.trim();
  const pair = /^(["“'])(.*)(["”'])$/s.exec(trimmed);
  return pair ? (pair[2] ?? "").trim() : trimmed;
}

/** Take a trailing `<keyword> <when>` clause off the text, when `<when>` is a time we can read. */
function takeClause(
  text: string,
  keyword: string,
  timeZone: string,
  now: Date
): { rest: string; at?: Date } {
  const pattern = new RegExp(`\\s+(?:${keyword})\\s+(?!.*\\b(?:${keyword})\\b)(.+)$`, "is");
  const match = pattern.exec(text);
  if (!match) return { rest: text };
  const when = resolveWhen((match[1] ?? "").toLowerCase(), timeZone, now);
  if (!when) return { rest: text };
  return { rest: text.slice(0, match.index), at: when.date };
}

/**
 * Read a chat line that adds or ends a site alert, or return null when it is
 * not one. The words are fixed so a request that only mentions an alert in
 * passing goes to the editor as before:
 *
 * - `add a warning alert: The garden is closed today until Friday at 5pm`
 * - `add an alert saying Parking is full from Friday at 9am until Friday at 5pm with link /parking`
 * - `end the alert`, `end the garden alert`, `take the alert down`
 *
 * The message needs a colon, a dash, or "saying" so that a request to build an
 * alert component on the site goes to the editor instead. A level is `info`, `warning`, or `critical`, and is `info` when left out.
 * A time is read in the site's zone. No start means it shows now, and no end
 * means it shows until someone ends it.
 */
export function parseAlertPhrase(text: string, timeZone: string, now: Date): AlertIntent | null {
  const line = text.trim();
  const take = TAKE_DOWN.exec(line);
  if (take) return { action: "end", target: take[1] ? unquote(take[1]) : null };
  const end = END.exec(line);
  if (end) {
    const target = unquote(end[1] ?? end[2] ?? "").replace(/^about\s+/i, "");
    return { action: "end", target: target === "" ? null : target };
  }
  const create = CREATE.exec(line);
  if (!create) return null;
  const level = (create[1]?.toLowerCase() ?? "info") as AlertLevel;
  let rest = create[2] ?? "";

  let href: string | undefined;
  const link = /\s+(?:with\s+(?:a\s+)?link(?:\s+to)?|linking\s+to|link\s+to)\s+(\S+)\s*$/i.exec(
    rest
  );
  if (link) {
    href = link[1];
    rest = rest.slice(0, link.index);
  }
  const until = takeClause(rest, "until|through|till|ending|ends?", timeZone, now);
  rest = until.rest;
  const from = takeClause(rest, "from|starting|starts?|beginning", timeZone, now);
  rest = from.rest;
  const message = unquote(rest).replace(/[\s,;:-]+$/, "");
  return {
    action: "create",
    alert: {
      message,
      level,
      ...(href ? { href } : {}),
      ...(from.at ? { startsAt: from.at.toISOString() } : {}),
      ...(until.at ? { endsAt: until.at.toISOString() } : {})
    }
  };
}
