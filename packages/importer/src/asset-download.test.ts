import { describe, expect, it } from "vitest";

import { downloadAssets } from "./asset-download";

describe("downloadAssets", () => {
  it("does not store a redirect response that has no destination", async () => {
    const result = await downloadAssets(
      [{ id: "redirect", url: "https://cdn.example/old", path: "assets/hosted/id/old" }],
      async () => ({
        status: 302,
        body: new Uint8Array(),
        contentType: "image/png"
      }),
      { maxAssets: 1 }
    );

    expect(result.files).toEqual([]);
    expect(result.missing).toEqual(["/assets/hosted/id/old"]);
  });

  it("does not store a file larger than the asset byte limit", async () => {
    const result = await downloadAssets(
      [{ id: "large", url: "https://cdn.example/large", path: "assets/hosted/id/large" }],
      async () => ({
        status: 200,
        body: new Uint8Array(32 * 1024 * 1024 + 1),
        contentType: "image/png"
      }),
      { maxAssets: 1 }
    );

    expect(result.files).toEqual([]);
    expect(result.missing).toEqual(["/assets/hosted/id/large"]);
    expect(result.notes).toEqual([
      { id: "large", reason: "The file is larger than the 32 MB asset limit." }
    ]);
  });

  it.each(["image/svg+xml", "text/html; charset=utf-8", "application/javascript"])(
    "does not store active content served as %s",
    async (contentType) => {
      const result = await downloadAssets(
        [{ id: "asset", url: "https://cdn.example/asset", path: "assets/hosted/id/asset" }],
        async () => ({
          status: 200,
          body: new TextEncoder().encode(
            "<script>top.location='https://attacker.example'</script>"
          ),
          contentType
        }),
        { maxAssets: 1 }
      );

      expect(result.files).toEqual([]);
      expect(result.missing).toEqual(["/assets/hosted/id/asset"]);
      expect(result.notes).toEqual([
        { id: "asset", reason: "The file type is not safe to publish on the site." }
      ]);
    }
  );
});
