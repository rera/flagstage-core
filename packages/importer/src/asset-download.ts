import type { CapturedFile, PageFetch } from "./types";
import { MAX_PUBLIC_FETCH_BYTES, PublicFetchTooLarge } from "./public-fetch";

export type AssetRequest = {
  id: string;
  url: string;
  /** Where the file is stored in the site, without a leading slash. */
  path: string;
  /** Wins over the response's content type when set. */
  contentType?: string;
};

export type AssetNote = { id: string; reason: string };

export function isActiveContent(contentType: string): boolean {
  const type = contentType.split(";", 1)[0]?.trim().toLowerCase();
  return (
    type === "image/svg+xml" ||
    type === "text/html" ||
    type === "application/xhtml+xml" ||
    type === "text/xml" ||
    type === "application/xml" ||
    type === "text/javascript" ||
    type === "application/javascript" ||
    type === "text/ecmascript" ||
    type === "application/ecmascript"
  );
}

/**
 * Downloads each asset through the importer's page fetch, a few at a time.
 * Every importer that copies files into the site uses this. A failed
 * download keeps the page and is listed in `missing` and `notes`. Requests past
 * `maxAssets` are not fetched.
 */
export async function downloadAssets(
  requests: readonly AssetRequest[],
  fetchPage: PageFetch,
  options: {
    maxAssets: number;
    concurrency?: number;
    stream?: (path: string, type: string, body: AsyncIterable<Uint8Array>) => Promise<void>;
    save?: (file: CapturedFile) => Promise<CapturedFile>;
  }
): Promise<{ files: CapturedFile[]; missing: string[]; notes: AssetNote[] }> {
  const files: CapturedFile[] = [];
  const missing: string[] = [];
  const notes: AssetNote[] = [];
  let next = 0;
  const workers = Math.max(1, Math.min(options.concurrency ?? 6, requests.length));
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (next < requests.length) {
        const index = next;
        next += 1;
        const request = requests[index];
        if (!request) continue;
        if (index >= options.maxAssets) {
          notes.push({ id: request.id, reason: "The asset limit for this import was reached." });
          missing.push(`/${request.path}`);
          continue;
        }
        try {
          let streamed = false;
          const response = await fetchPage(request.url, {
            maxBytes: () => MAX_PUBLIC_FETCH_BYTES,
            stream: (type, status) => {
              const save = options.stream;
              if (!save) return;
              if (status < 200 || status >= 300 || isActiveContent(request.contentType || type))
                return false;
              return async (body) => {
                async function* limited() {
                  let size = 0;
                  for await (const chunk of body) {
                    size += chunk.length;
                    if (size > MAX_PUBLIC_FETCH_BYTES)
                      throw new PublicFetchTooLarge(MAX_PUBLIC_FETCH_BYTES);
                    yield chunk;
                  }
                }
                await save(request.path, request.contentType || type, limited());
                streamed = true;
              };
            }
          });
          if (!response || response.status < 200 || response.status >= 300) {
            notes.push({ id: request.id, reason: "The file did not download." });
            missing.push(`/${request.path}`);
            continue;
          }
          const contentType = request.contentType || response.contentType;
          if (response.body.byteLength > MAX_PUBLIC_FETCH_BYTES) {
            notes.push({
              id: request.id,
              reason: "The file is larger than the 32 MB asset limit."
            });
            missing.push(`/${request.path}`);
            continue;
          }
          if (isActiveContent(contentType)) {
            notes.push({
              id: request.id,
              reason: "The file type is not safe to publish on the site."
            });
            missing.push(`/${request.path}`);
            continue;
          }
          const file: CapturedFile = {
            path: request.path,
            body: response.body,
            contentType
          };
          files.push(!streamed && options.save ? await options.save(file) : file);
        } catch (error) {
          notes.push({
            id: request.id,
            reason:
              error instanceof PublicFetchTooLarge
                ? "The file is larger than the 32 MB asset limit."
                : "The file did not download."
          });
          missing.push(`/${request.path}`);
        }
      }
    })
  );
  files.sort((left, right) => (left.path < right.path ? -1 : 1));
  return { files, missing, notes };
}
