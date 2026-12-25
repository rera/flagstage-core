import { createServer, type IncomingMessage, type Server } from "node:http";
import {
  createServer as createTcpServer,
  type AddressInfo,
  type Server as TcpServer
} from "node:net";
import { gzipSync } from "node:zlib";

import { afterEach, describe, expect, it } from "vitest";

import { PublicFetchTooLarge, isPrivateAddress, pinnedFetch, publicFetch } from "./public-fetch";

const resolve = async (host: string) => [
  { address: host === "internal.example.com" ? "10.0.0.5" : "93.184.216.34", family: 4 }
];

describe("public fetch options", () => {
  it("can discard a response while another reader still holds a clone", async () => {
    const response = new Response("missing", { status: 404 });
    const clone = response.clone();
    const read = publicFetch({ resolve, fetch: async () => response });
    try {
      const result = await read("https://example.org/missing", { stream: () => false });
      expect(result.status).toBe(404);
      expect(result.body.byteLength).toBe(0);
      expect(response.bodyUsed).toBe(true);
    } finally {
      await clone.body?.cancel();
    }
  });

  it("sends the given accept and user agent, and reports the address after redirects", async () => {
    const seen: Array<{ url: string; init: RequestInit }> = [];
    const fetch = async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return url.endsWith("/old")
        ? new Response(null, { status: 301, headers: { location: "/new" } })
        : new Response("ok", { headers: { "content-type": "text/plain" } });
    };
    const response = await publicFetch({
      fetch,
      resolve,
      env: {},
      accept: "application/json",
      userAgent: "TestAgent"
    })("https://www.example.com/old");
    expect(response.url).toBe("https://www.example.com/new");
    expect(response.contentType).toBe("text/plain");
    expect(seen[0]?.init.headers).toEqual({
      accept: "application/json",
      "user-agent": "TestAgent"
    });
  });

  it("stops reading a body that passes the byte limit, declared or not", async () => {
    const declared = async () =>
      new Response("x", { headers: { "content-length": String(3 * 1024 * 1024) } });
    await expect(
      publicFetch({ fetch: declared, resolve, env: {}, maxBytes: 1024 * 1024 })(
        "https://www.example.com/a"
      )
    ).rejects.toThrow(/1 MB public fetch limit/);
    const streamed = async () => new Response(new Uint8Array(2048));
    await expect(
      publicFetch({ fetch: streamed, resolve, env: {}, maxBytes: 1024 })(
        "https://www.example.com/a"
      )
    ).rejects.toThrow(/public fetch limit/);
  });

  it("gives each request a timeout signal when asked, and refuses private hosts before any request", async () => {
    let signal: AbortSignal | null | undefined;
    const fetch = async (_url: string, init: RequestInit) => {
      signal = init.signal;
      return new Response("ok");
    };
    await publicFetch({ fetch, resolve, env: {}, timeoutMs: 1000 })("https://www.example.com/");
    expect(signal).toBeInstanceOf(AbortSignal);
    let called = false;
    await expect(
      publicFetch({
        fetch: async () => {
          called = true;
          return new Response("no");
        },
        resolve,
        env: {}
      })("https://internal.example.com/oembed")
    ).rejects.toThrow(/not a public/);
    expect(called).toBe(false);
  });
});

describe("addresses that lead to a private host", () => {
  it.each([
    "::10.0.0.1",
    "::7f00:1",
    "::a9fe:a9fe",
    "64:ff9b::a00:1",
    "64:ff9b::7f00:1",
    "64:ff9b:1::a00:1",
    "2002:a00:1::",
    "2002:7f00:1::1",
    "::ffff:10.0.0.1"
  ])("refuses %s", (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it.each(["2606:2800:220:1::1", "2001:4860:4860::8888", "93.184.216.34"])(
    "allows %s",
    (address) => {
      expect(isPrivateAddress(address)).toBe(false);
    }
  );
});

describe("the connection goes to the address that was checked", () => {
  it("looks each host up once and hands the checked addresses to the transport", async () => {
    let lookups = 0;
    const answers = [
      [{ address: "93.184.216.34", family: 4 }],
      [{ address: "127.0.0.1", family: 4 }]
    ];
    const connected: unknown[] = [];
    const fetch = async (url: string, _init: RequestInit, addresses: unknown) => {
      connected.push(addresses);
      return url.endsWith("/old")
        ? new Response(null, { status: 302, headers: { location: "/new" } })
        : new Response("ok");
    };
    const page = await publicFetch({
      fetch,
      env: {},
      resolve: async () => answers[Math.min(lookups++, 1)] ?? []
    })("https://www.example.com/new");
    expect(page.status).toBe(200);
    expect(lookups).toBe(1);
    expect(connected).toEqual([[{ address: "93.184.216.34", family: 4 }]]);
  });

  it("checks every redirect and refuses one that moves to a private host", async () => {
    const fetch = async (url: string) =>
      url.includes("www.example.com")
        ? new Response(null, {
            status: 302,
            headers: { location: "https://internal.example.com/" }
          })
        : new Response("secret");
    await expect(
      publicFetch({ fetch, resolve, env: {} })("https://www.example.com/")
    ).rejects.toThrow(/not a public/);
  });
});

describe("the pinned transport", () => {
  let server: Server | undefined;
  afterEach(async () => {
    await new Promise((done) => (server ? server.close(done) : done(undefined)));
    server = undefined;
  });

  async function serve(
    handle: (request: IncomingMessage) => [number, Record<string, string>, Buffer]
  ) {
    const seen: IncomingMessage[] = [];
    server = createServer((request, response) => {
      seen.push(request);
      const [status, headers, body] = handle(request);
      response.writeHead(status, headers).end(body);
    });
    await new Promise<void>((done) => server?.listen(0, "127.0.0.1", done));
    return { port: (server.address() as AddressInfo).port, seen };
  }

  it("posts the signed text unchanged without following redirects", async () => {
    const body = JSON.stringify({ message: "Hello ✓" });
    server = createServer(async (req, res) => {
      let text = "";
      for await (const chunk of req) text += chunk;
      res.writeHead(307, { location: "/elsewhere" }).end(req.method + " " + text);
    });
    await new Promise<void>((done) => server?.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    const response = await pinnedFetch(
      "http://pinned.invalid:" + port + "/",
      { method: "POST", body },
      [{ address: "127.0.0.1", family: 4 }]
    );
    expect(response.status).toBe(307);
    expect(await response.text()).toBe("POST " + body);
  });

  it("connects to the given address and never looks the name up", async () => {
    const { port, seen } = await serve(() => [
      200,
      { "content-type": "text/plain" },
      Buffer.from("hi")
    ]);
    const response = await pinnedFetch(
      `http://pinned.invalid:${port}/a`,
      { headers: { accept: "*/*" } },
      [{ address: "127.0.0.1", family: 4 }]
    );
    expect(await response.text()).toBe("hi");
    expect(seen[0]?.headers.host).toBe(`pinned.invalid:${port}`);
  });

  it("decodes a compressed body and returns a redirect without following it", async () => {
    const { port } = await serve((request) =>
      request.url === "/go"
        ? [302, { location: "/there" }, Buffer.alloc(0)]
        : [200, { "content-encoding": "gzip" }, gzipSync("zipped body")]
    );
    const address = [{ address: "127.0.0.1", family: 4 }];
    const zipped = await pinnedFetch(`http://pinned.invalid:${port}/z`, { headers: {} }, address);
    expect(zipped.headers.get("content-encoding")).toBeNull();
    expect(await zipped.text()).toBe("zipped body");
    const moved = await pinnedFetch(`http://pinned.invalid:${port}/go`, { headers: {} }, address);
    expect(moved.status).toBe(302);
    expect(moved.headers.get("location")).toBe("/there");
  });

  describe("with a server that misbehaves", () => {
    let raw: TcpServer | undefined;
    const sockets = new Set<import("node:net").Socket>();
    afterEach(async () => {
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      await new Promise((done) => (raw ? raw.close(done) : done(undefined)));
      raw = undefined;
    });

    async function listen(onConnection: (socket: import("node:net").Socket) => void) {
      raw = createTcpServer((socket) => {
        sockets.add(socket);
        socket.on("error", () => undefined);
        onConnection(socket);
      });
      await new Promise<void>((done) => raw?.listen(0, "127.0.0.1", done));
      return (raw.address() as AddressInfo).port;
    }

    const address = [{ address: "127.0.0.1", family: 4 }];
    const quick = { connectMs: 1000, headersMs: 100, bodyMs: 100 };

    it.each([101, 600, 999])(
      "rejects a status of %i instead of throwing out of the request callback",
      async (status) => {
        const port = await listen((socket) => {
          socket.write(`HTTP/1.1 ${status} Odd\r\ncontent-length: 0\r\nconnection: close\r\n\r\n`);
        });
        const uncaught: unknown[] = [];
        const record = (error: unknown) => uncaught.push(error);
        process.on("uncaughtException", record);
        try {
          await expect(
            pinnedFetch(`http://pinned.invalid:${port}/`, { headers: {} }, address, quick)
          ).rejects.toThrow();
          await new Promise((done) => setTimeout(done, 20));
        } finally {
          process.off("uncaughtException", record);
        }
        expect(uncaught).toEqual([]);
      }
    );

    it("gives up on a server that accepts and never answers", async () => {
      const port = await listen(() => undefined);
      const started = Date.now();
      await expect(
        pinnedFetch(`http://pinned.invalid:${port}/`, { headers: {} }, address, quick)
      ).rejects.toThrow(/timed out/);
      expect(Date.now() - started).toBeLessThan(2000);
    });

    it("gives up on a body that stops arriving", async () => {
      const port = await listen((socket) => {
        socket.write("HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\npartial");
      });
      const response = await pinnedFetch(
        `http://pinned.invalid:${port}/`,
        { headers: {} },
        address,
        quick
      );
      await expect(response.arrayBuffer()).rejects.toThrow();
    });
  });

  it("stops when the request aborts", async () => {
    const { port } = await serve(() => [200, {}, Buffer.from("late")]);
    const controller = new AbortController();
    controller.abort();
    await expect(
      pinnedFetch(`http://pinned.invalid:${port}/`, { headers: {}, signal: controller.signal }, [
        { address: "127.0.0.1", family: 4 }
      ])
    ).rejects.toThrow();
  });
});

describe("a limit chosen per response", () => {
  it("closes the body of a response whose declared length is over the limit", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull() {
          /* never produces */
        },
        cancel() {
          cancelled = true;
        }
      },
      { highWaterMark: 0 }
    );
    const fetch = async () =>
      new Response(body, { headers: { "content-length": String(2 * 1024 * 1024) } });
    await expect(
      publicFetch({ fetch, resolve, env: {}, maxBytes: 1024 * 1024 })("https://www.example.com/a")
    ).rejects.toBeInstanceOf(PublicFetchTooLarge);
    expect(cancelled).toBe(true);
  });

  it("refuses a body from its content type and length before reading any of it", async () => {
    let pulled = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled = true;
          controller.enqueue(new Uint8Array(1024));
        }
      },
      { highWaterMark: 0 }
    );
    const fetch = async () =>
      new Response(body, {
        headers: { "content-type": "image/png", "content-length": String(40 * 1024 * 1024) }
      });
    const error = await publicFetch({ fetch, resolve, env: {}, maxBytes: 64 * 1024 * 1024 })(
      "https://www.example.com/a.png",
      { maxBytes: (type) => (type.startsWith("video/") ? 64 * 1024 * 1024 : 32 * 1024 * 1024) }
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PublicFetchTooLarge);
    expect((error as PublicFetchTooLarge).limit).toBe(32 * 1024 * 1024);
    expect(pulled).toBe(false);
  });

  it("lets a type with a higher limit through, and never exceeds the fetch's own", async () => {
    const fetch = async () =>
      new Response(new Uint8Array(2048), { headers: { "content-type": "video/mp4" } });
    const run = (maxBytes: number) =>
      publicFetch({ fetch, resolve, env: {}, maxBytes })("https://www.example.com/v.mp4", {
        maxBytes: () => 4096
      });
    expect((await run(8192)).body.byteLength).toBe(2048);
    await expect(run(1024)).rejects.toBeInstanceOf(PublicFetchTooLarge);
  });

  it("keeps the start of a body over the limit when the caller asks to truncate", async () => {
    const chunks = [new Uint8Array(600).fill(1), new Uint8Array(600).fill(2)];
    let cancelled = false;
    const make = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            const next = chunks.shift();
            if (next) controller.enqueue(next);
          },
          cancel() {
            cancelled = true;
          }
        }),
        { headers: { "content-length": "1200" } }
      );
    const read = publicFetch({ fetch: async () => make(), resolve, env: {}, maxBytes: 1000 });
    const kept = await read("https://www.example.com/page", { truncate: true });
    expect(kept.body.byteLength).toBe(1000);
    expect([...kept.body.slice(598, 602)]).toEqual([1, 1, 2, 2]);
    expect(cancelled).toBe(true);

    chunks.push(new Uint8Array(600), new Uint8Array(600));
    await expect(read("https://www.example.com/page")).rejects.toBeInstanceOf(PublicFetchTooLarge);
  });

  it("passes the caller's signal to the request", async () => {
    let seen: AbortSignal | null | undefined;
    const fetch = async (_url: string, init: RequestInit) => {
      seen = init.signal;
      return new Response("ok");
    };
    const controller = new AbortController();
    await publicFetch({ fetch, resolve, env: {} })("https://www.example.com/", {
      signal: controller.signal
    });
    expect(seen).toBe(controller.signal);
    controller.abort();
    expect(seen?.aborted).toBe(true);
  });
});

it("cancels the download when selecting its consumer fails", async () => {
  let closed = false;
  const read = publicFetch({
    resolve,
    fetch: async () =>
      new Response(
        new ReadableStream({
          cancel() {
            closed = true;
          }
        })
      )
  });
  await expect(
    read("https://example.com/", {
      stream() {
        throw new Error("rejected");
      }
    })
  ).rejects.toThrow("rejected");
  expect(closed).toBe(true);
});
