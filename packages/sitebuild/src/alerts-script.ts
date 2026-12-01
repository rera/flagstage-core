import {
  ALERTS_SCRIPT_PATH,
  ALERTS_SCRIPT_SOURCE,
  ALERTS_SCRIPT_URL,
  findHeadOrBodyEnd
} from "@flagstage/plugins";

import { sha256 } from "./manifest";

/** Names the alerts script, so a build that wrote an older one is not extended by an incremental one. */
export const ALERTS_SCRIPT_HASH = sha256(ALERTS_SCRIPT_SOURCE);

export { ALERTS_SCRIPT_PATH };

export function alertsScriptBytes(): Buffer {
  return Buffer.from(ALERTS_SCRIPT_SOURCE, "utf8");
}

const TAG = Buffer.from(`<script src="${ALERTS_SCRIPT_URL}" defer></script>\n`, "latin1");

const HAS_MARKUP = /<[a-z!]/i;

/**
 * Add the alerts script to a page's bytes. The page is searched as latin1 and
 * the tag is spliced in, so a page that is not UTF-8 keeps every byte. A page
 * that has the script already is left alone, and so is a file with no markup,
 * such as a search engine's verification file, whose bytes are checked.
 */
export function withAlertsScript(body: Buffer): Buffer {
  // A BOM is three bytes of latin1 text that would read as content before the head.
  const text = body.toString("latin1").replace(/^\xEF\xBB\xBF/, "   ");
  if (text.includes(ALERTS_SCRIPT_URL) || !HAS_MARKUP.test(text)) return body;
  const at = findHeadOrBodyEnd(text);
  if (at === null) {
    return Buffer.concat([body, Buffer.from("\n", "latin1"), TAG]);
  }
  return Buffer.concat([body.subarray(0, at), TAG, body.subarray(at)]);
}
