import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const send = vi.hoisted(() => vi.fn());
vi.mock("@aws-sdk/client-lambda-microvms", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@aws-sdk/client-lambda-microvms")>()),
  LambdaMicrovmsClient: class {
    send = send;
  }
}));

const settings = vi.hoisted(() => ({
  value: {
    importRenderConcurrency: null,
    importRenderIdleMs: null
  } as Record<string, number | null>,
  status: "queued",
  updates: [] as unknown[]
}));

vi.mock("@flagstage/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@flagstage/core")>()),
  getImporterSettings: async () => settings.value
}));
vi.mock("@flagstage/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@flagstage/config")>()),
  loadConfig: () => ({ DATABASE_URL: "postgres://unused" })
}));
vi.mock("@flagstage/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@flagstage/db")>()),
  getDb: () => ({
    select: () => ({
      from: () => ({ where: async () => [{ worker: "vm", status: settings.status }] })
    }),
    update: () => ({
      set: (values: unknown) => ({
        where: () => ({
          returning: async () => {
            settings.updates.push(values);
            return [{ id: "run" }];
          }
        })
      })
    })
  })
}));

const { importTaskEnvironment, startImport } = await import("./dispatch");

const job = { siteId: "site", runId: "run", sourceUrl: "https://www.example.com/" };

describe("MicroVM dispatch", () => {
  const post = vi.fn();
  beforeEach(() => {
    for (const key of ["IMAGE", "VERSION", "CONNECTOR", "ROLE", "INGRESS", "LOG_GROUP"])
      vi.stubEnv("IMPORT_" + key, key);
    send
      .mockReset()
      .mockResolvedValueOnce({ microvmId: "vm", state: "RUNNING", endpoint: "worker.example.com" });
    settings.status = "queued";
    post.mockReset();
    vi.stubGlobal("fetch", post);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  it("records a worker and authenticates only the dispatch port", async () => {
    send.mockResolvedValueOnce({ authToken: { "X-aws-proxy-auth": "jwe" } });
    post.mockResolvedValue({ status: 202 });
    await startImport(job);
    expect(send.mock.calls[0]?.[0].input).toMatchObject({
      imageIdentifier: "IMAGE",
      imageVersion: "VERSION",
      executionRoleArn: "ROLE",
      clientToken: "run",
      egressNetworkConnectors: ["CONNECTOR"],
      maximumDurationInSeconds: 28800,
      idlePolicy: { maxIdleDurationSeconds: 28800, autoResumeEnabled: false }
    });
    expect(settings.updates).toContainEqual({ taskArn: "vm" });
    expect(send.mock.calls[1]?.[0].input).toMatchObject({
      microvmIdentifier: "vm",
      allowedPorts: [{ port: 8080 }]
    });
    expect(post.mock.calls[0]?.[0].href).toBe("https://worker.example.com/import");
    expect(post.mock.calls[0]?.[1]).toMatchObject({
      method: "POST",
      headers: { "X-aws-proxy-auth": "jwe" },
      redirect: "error"
    });
    expect(JSON.parse(post.mock.calls[0]?.[1].body).environment.IMPORT_RUN_ID).toBe("run");
    expect(send).toHaveBeenCalledTimes(2);
  });
  it("retries a lost response with the same job and token", async () => {
    send.mockResolvedValueOnce({ authToken: { "X-aws-proxy-auth": "jwe" } });
    post.mockRejectedValueOnce(Error("lost")).mockResolvedValueOnce({ status: 202 });
    await startImport(job);
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[0]?.[1].body).toEqual(post.mock.calls[1]?.[1].body);
    expect(send).toHaveBeenCalledTimes(2);
  });
  it("does not kill a worker that claimed the run before an unsuccessful retry", async () => {
    send.mockResolvedValueOnce({ authToken: { "X-aws-proxy-auth": "jwe" } });
    settings.status = "running";
    post.mockRejectedValueOnce(Error("lost")).mockResolvedValueOnce({ status: 410 });
    await startImport(job);
    expect(send).toHaveBeenCalledTimes(2);
  });
  it("waits for provisioning and refuses a failed launch", async () => {
    send
      .mockReset()
      .mockResolvedValueOnce({ state: "PENDING", microvmId: "vm" })
      .mockResolvedValueOnce({ state: "TERMINATED" });
    await expect(startImport(job)).rejects.toThrow("did not start");
    expect(send.mock.calls[1]?.[0].constructor.name).toBe("GetMicrovmCommand");
    expect(post).not.toHaveBeenCalled();
  });
  it.each([false, true])(
    "terminates after missing authorization or refused POST (%s)",
    async (auth) => {
      send.mockResolvedValueOnce(auth ? { authToken: { "X-aws-proxy-auth": "jwe" } } : {});
      post.mockResolvedValue({ status: 403 });
      await expect(startImport(job)).rejects.toThrow(/MicroVM/);
      expect(send.mock.calls[2]?.[0].constructor.name).toBe("TerminateMicrovmCommand");
      expect(post).toHaveBeenCalledTimes(auth ? 1 : 0);
    }
  );
});

describe("importTaskEnvironment", () => {
  it("passes the selected importer to the deployed worker", () => {
    expect(
      importTaskEnvironment({
        siteId: "site-1",
        runId: "run-1",
        sourceUrl: "https://example.com",
        source: "wordpress"
      })
    ).toEqual([
      { name: "IMPORT_SITE_ID", value: "site-1" },
      { name: "IMPORT_RUN_ID", value: "run-1" },
      { name: "SOURCE_URL", value: "https://example.com" },
      { name: "IMPORT_SOURCE", value: "wordpress" }
    ]);
  });
});

describe("render overrides", () => {
  type TaskSettings = NonNullable<Parameters<typeof importTaskEnvironment>[1]>;
  const none: TaskSettings = {
    importRenderConcurrency: null,
    importRenderIdleMs: null
  };

  it("overrides each render setting on its own", () => {
    const only = (patch: Partial<TaskSettings>) =>
      importTaskEnvironment(job, { ...none, ...patch }).map((item) => item.name);
    expect(only({ importRenderConcurrency: 2 })).toContain("IMPORT_RENDER_CONCURRENCY");
    expect(only({ importRenderConcurrency: 2 })).not.toContain("IMPORT_RENDER_TIMEOUT_MS");
    expect(only({ importRenderIdleMs: 5000 })).toContain("IMPORT_RENDER_TIMEOUT_MS");
    expect(only({ importRenderIdleMs: 5000 })).not.toContain("IMPORT_RENDER_CONCURRENCY");
  });
});
