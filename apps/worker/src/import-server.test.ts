import { once } from "node:events";
import { it, expect, vi } from "vitest";
import { importServer } from "./import-server";

it.each([true, false])(
  "acknowledges once before completion and terminates on success or failure (failure=%s)",
  async (fail) => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const run = vi.fn(async () => {
      await pending;
      if (fail) throw Error("failed");
    });
    const stop = vi.fn().mockResolvedValue(undefined);
    const server = importServer(run, stop).listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw Error("No port");
      const send = (path: string, body = {}) =>
        fetch("http://127.0.0.1:" + address.port + path, {
          method: "POST",
          body: JSON.stringify(body)
        });
      expect((await send("/aws/lambda-microvms/runtime/v1/ready")).status).toBe(200);
      const environment = {
        IMPORT_SITE_ID: "site",
        IMPORT_RUN_ID: "run",
        SOURCE_URL: "https://example.org"
      };
      const request = (extra = {}) =>
        send("/import", { microvmId: "vm", environment: { ...environment, ...extra } });
      expect((await request({ DATABASE_URL: "invalid" })).status).toBe(400);
      expect((await request()).status).toBe(202);
      expect((await request()).status).toBe(202);
      expect((await request({ IMPORT_RUN_ID: "other" })).status).toBe(409);
      expect(run).toHaveBeenCalledOnce();
      expect(stop).not.toHaveBeenCalled();
      finish();
      await vi.waitFor(() => expect(stop).toHaveBeenCalledWith("vm"));
    } finally {
      finish();
      server.close();
    }
  }
);
