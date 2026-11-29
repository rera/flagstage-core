import type { CapturedFile, PageFetch } from "./types";

export type AssetRequest = {
  id: string;
  url: string;
  /** Where the file is stored in the site, without a leading slash. */
  path: string;
  /** Wins over the response's content type when set. */
  contentType?: string;
};

export type AssetNote = { id: string; reason: string };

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
          const response = await fetchPage(request.url);
          if (!response || response.status >= 400) {
            notes.push({ id: request.id, reason: "The file did not download." });
            missing.push(`/${request.path}`);
            continue;
          }
          const file: CapturedFile = {
            path: request.path,
            body: response.body,
            contentType: request.contentType || response.contentType
          };
          files.push(options.save ? await options.save(file) : file);
        } catch {
          notes.push({ id: request.id, reason: "The file did not download." });
          missing.push(`/${request.path}`);
        }
      }
    })
  );
  files.sort((left, right) => (left.path < right.path ? -1 : 1));
  return { files, missing, notes };
}
