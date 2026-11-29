import { describe, expect, it } from "vitest";

import { downloadAssets } from "./asset-download";

describe("downloadAssets", () => {
  it.each(["image/svg+xml", "text/html; charset=utf-8", "application/javascript"])(
    "does not store active content served as %s",
    async (contentType) => {
      const result = await downloadAssets(
        [{ id: "asset", url: "https://cdn.example/asset", path: "assets/hosted/id/asset" }],
        async () => ({
          status: 200,
          body: new TextEncoder().encode("<script>top.location='https://attacker.example'</script>"),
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
