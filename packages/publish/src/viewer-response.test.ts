import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { cacheControlForKey, contentTypeForKey } from "@flagstage/storage";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const template = readFileSync(join(root, "infra/cloudformation/template.yaml"), "utf8");

type Headers = Record<string, { value: string }>;
type ViewerResponse = { statusCode?: number; headers?: Headers };

function viewerResponse(): (event: unknown) => ViewerResponse {
  const from = template.indexOf('Name: !Sub "${Name}-viewer-response"');
  const code = template.indexOf("FunctionCode: |", from);
  const body: string[] = [];
  for (const line of template.slice(code).split("\n").slice(1)) {
    if (line.startsWith("          ")) body.push(line.slice(10));
    else if (line === "") body.push("");
    else break;
  }
  return new Function(`${body.join("\n")}\nreturn handler;`)() as (
    event: unknown
  ) => ViewerResponse;
}

const handler = viewerResponse();

function respond(uri: string): Headers {
  const result = handler({ request: { uri }, response: { statusCode: 200, headers: {} } });
  return result.headers ?? {};
}

describe("viewer-response on the live prefix", () => {
  it("sets the content type and cache control from the path under live/<site>/", () => {
    const page = respond("/live/site-1/about/index.html");
    expect(page["content-type"]?.value).toBe(contentTypeForKey("about/index.html"));
    expect(page["cache-control"]?.value).toBe(cacheControlForKey("about/index.html"));
    expect(page["cache-control"]?.value).toBe("no-cache");

    const asset = respond("/live/site-1/assets/app.js");
    expect(asset["cache-control"]?.value).toBe("public, max-age=31536000, immutable");
    expect(asset["content-type"]?.value).toBe(contentTypeForKey("assets/app.js"));

    const feed = respond("/live/site-1/_content/stories/01.json");
    expect(feed["cache-control"]?.value).toBe("public, max-age=60, stale-while-revalidate=300");
    expect(feed["cache-control"]?.value).toBe(cacheControlForKey("_content/stories/01.json"));
    expect(feed["content-type"]?.value).toBe("application/json; charset=utf-8");

    const image = respond("/live/site-1/img/logo.png");
    expect(image["cache-control"]?.value).toBe("public, max-age=86400");
    expect(image["content-type"]?.value).toBe("image/png");
  });

  it("serves a sized copy of an image as AVIF and caches it for a year", () => {
    const copy = respond("/live/site-1/assets/img/f42b136e2f184996-480-q75.avif");
    expect(copy["content-type"]?.value).toBe("image/avif");
    expect(copy["cache-control"]?.value).toBe("public, max-age=31536000, immutable");
    const webp = respond("/live/site-1/assets/img/f42b136e2f184996-480-q75.webp");
    expect(webp["content-type"]?.value).toBe("image/webp");
    expect(webp["cache-control"]?.value).toBe("public, max-age=31536000, immutable");
  });

  it("still handles a snapshot prefix a hostname has not left yet", () => {
    const page = respond("/snapshots/site-1/snap-1/out/about/index.html");
    expect(page["content-type"]?.value).toBe("text/html; charset=utf-8");
    expect(page["cache-control"]?.value).toBe("no-cache");
  });

  it("leaves error responses alone", () => {
    const result = handler({
      request: { uri: "/live/site-1/missing.html" },
      response: { statusCode: 404, headers: {} }
    });
    expect(result.headers).toEqual({});
  });

  it("is updated before the web revision and the chat function start publishing to live/", () => {
    for (const name of ["WebRevision", "ChatFunction"]) {
      const from = template.indexOf(`\n  ${name}:\n`);
      expect(from).toBeGreaterThan(-1);
      const next = template.slice(from + 1).search(/\n {2}[A-Za-z]+:\n/);
      const block = template.slice(from, next === -1 ? undefined : from + 1 + next);
      expect(block).toMatch(/DependsOn:(\n {6}- [A-Za-z]+)*\n {6}- ViewerResponseFunction\n/);
    }
  });
});
