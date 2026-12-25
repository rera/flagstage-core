import { Readable, addAbortSignal } from "node:stream";
import { closeStream, collect, type StoredStream } from "@flagstage/storage";
import {
  EDGE_FILE,
  edgeHeaders,
  parseEdgeRules,
  resolveEdge,
  type EdgeAction
} from "@flagstage/plugins";
import type { BlobStore } from "@flagstage/storage";

import { servePublicFile } from "./public-file";

function webBody(body: AsyncIterable<Uint8Array>, signal: AbortSignal) {
  const stream = body instanceof Readable ? body : Readable.from(body, { objectMode: false });
  addAbortSignal(signal, stream);
  return Readable.toWeb(stream, {
    strategy: { highWaterMark: 1 }
  }) as ReadableStream<Uint8Array>;
}
const decoder = new TextDecoder();
const cache = new Map<string, { at: number; rules: ReturnType<typeof parseEdgeRules> }>();
const TTL_MS = 5_000;

async function edgeRulesFor(store: BlobStore, storagePrefix: string) {
  let hit = cache.get(storagePrefix);
  if (!hit || Date.now() - hit.at > TTL_MS) {
    const object = await servePublicFile(store, storagePrefix, `/${EDGE_FILE}`);
    hit = {
      at: Date.now(),
      rules: object
        ? parseEdgeRules(decoder.decode(await collect(object.body, 32 * 1024 * 1024)))
        : []
    };
    if (cache.size > 200) cache.clear();
    cache.set(storagePrefix, hit);
  }
  return hit.rules;
}

/**
 * The edge rules a snapshot's build emitted, applied to one request. The app's
 * preview and live-preview routes serve static files, so they honor the same
 * rules a hosting layer would: query-string page URLs, rewrites, redirects.
 */
export async function edgeActionFor(
  store: BlobStore,
  storagePrefix: string,
  request: Request,
  requestPath: string
): Promise<EdgeAction | null> {
  const rules = await edgeRulesFor(store, storagePrefix);
  if (rules.length === 0) return null;
  return resolveEdge(rules, requestPath, new URL(request.url).searchParams);
}

/**
 * A preview is never meant for search. When the site has no `X-Robots-Tag`
 * rule of its own, such as before its live address is set, the preview still
 * sends noindex. With a rule, the rule decides for the request's host.
 */
function noindexUnlessRuled(rules: ReturnType<typeof parseEdgeRules>): Record<string, string> {
  const ruled = rules.some(
    (rule) => rule.kind === "response-header" && rule.name.toLowerCase() === "x-robots-tag"
  );
  return ruled ? {} : { "X-Robots-Tag": "noindex, nofollow" };
}

/**
 * Serve one path of a snapshot the way a published host does: edge rules
 * first, then the file, then the site's `404.html` or `410.html` with the
 * right status. Headers from `response-header` rules apply to the request's
 * own host, which is never a production host, so a preview is never indexed.
 * `base` is the route's own path, so a redirect stays inside the preview.
 */
export async function servePreview(input: {
  store: BlobStore;
  storagePrefix: string;
  request: Request;
  requestPath: string;
  base: string;
  headers?: Record<string, string>;
}): Promise<Response> {
  const rules = await edgeRulesFor(input.store, input.storagePrefix);
  const url = new URL(input.request.url);
  const extra = {
    ...noindexUnlessRuled(rules),
    ...input.headers,
    ...edgeHeaders(rules, url.hostname)
  };
  const respond = (body: BodyInit | null, status: number, type: string) =>
    new Response(body, { status, headers: { "content-type": type, ...extra } });
  const sendFile = async (file: StoredStream, status: number) => {
    if (input.request.method === "HEAD" || input.request.signal.aborted) {
      await closeStream(file.body);
      return respond(null, status, file.contentType);
    }
    const body = webBody(file.body, input.request.signal);
    try {
      return respond(body, status, file.contentType);
    } catch (error) {
      await body.cancel();
      throw error;
    }
  };
  const failed = async (status: 404 | 410, fallback: string) => {
    const page = await servePublicFile(input.store, input.storagePrefix, `/${status}.html`);
    return page
      ? sendFile(page, status)
      : respond(
          input.request.method === "HEAD" ? null : fallback,
          status,
          "text/plain; charset=utf-8"
        );
  };
  let requestPath = input.requestPath;
  const action = rules.length > 0 ? resolveEdge(rules, requestPath, url.searchParams) : null;
  if (action?.type === "gone") return failed(410, "Gone");
  if (action?.type === "redirect") {
    const inside = action.to.startsWith("/") && !action.to.startsWith("//");
    const location = new URL(inside ? `${input.base}${action.to}` : action.to, input.request.url);
    return new Response(null, {
      status: action.status,
      headers: { location: location.toString(), ...extra }
    });
  }
  if (action?.type === "rewrite") requestPath = action.path;
  const object = await servePublicFile(input.store, input.storagePrefix, requestPath);
  if (!object) return failed(404, "Not found");
  return sendFile(object, 200);
}
