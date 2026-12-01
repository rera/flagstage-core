import { describe, expect, it } from "vitest";

import {
  ALERTS_PATH,
  ALERTS_SCRIPT_SOURCE,
  ALERTS_SCRIPT_URL,
  AlertError,
  activeAlerts,
  alertStatus,
  alertsFile,
  alertsJsonSchema,
  injectAlertsScript,
  parseAlert,
  serializeAlertsFile
} from "./alerts";

const at = (value: string) => new Date(value);

describe("parseAlert", () => {
  it("fills the level, drops blank optional fields, and writes times as ISO UTC", () => {
    expect(
      parseAlert({
        id: "weather",
        message: "  Garden closed for weather ",
        level: "warning",
        href: "/weather",
        startsAt: "2026-07-01",
        endsAt: "2026-07-03T12:00:00-04:00"
      })
    ).toEqual({
      id: "weather",
      message: "Garden closed for weather",
      level: "warning",
      href: "/weather",
      startsAt: "2026-07-01T00:00:00.000Z",
      endsAt: "2026-07-03T16:00:00.000Z"
    });
    expect(parseAlert({ id: "a", message: "Hi", href: "", startsAt: "", endsAt: null })).toEqual({
      id: "a",
      message: "Hi",
      level: "info"
    });
  });

  it("rejects what the old plugin setting rejected", () => {
    const bad = (input: unknown) => expect(() => parseAlert(input)).toThrow(AlertError);
    bad({ id: "a", message: "x", startsAt: "2026-07-02", endsAt: "2026-07-01" });
    bad({ id: "a", message: "x", startsAt: "2026-07-01", endsAt: "2026-07-01" });
    bad({ id: "a", message: "x", startsAt: "soon" });
    bad({ id: "a b", message: "x" });
    bad({ id: "a", message: "" });
    bad({ id: "a", message: "x".repeat(501) });
    bad({ id: "a", message: "x", level: "loud" });
    bad({ id: "a", message: "x", href: "java\nscript:alert(1)" });
    bad({ id: "a", message: "x", href: "#top" });
    bad({ id: "a", message: "x", href: "data:text/html,hi" });
    bad(null);
  });

  it("names every problem in one message", () => {
    expect(() => parseAlert({ id: "a b", message: "" })).toThrow(/id: .*message: /);
  });
});

describe("alert windows", () => {
  const alerts = [
    { id: "past", message: "p", level: "info" as const, endsAt: "2026-07-01T00:00:00.000Z" },
    { id: "now", message: "n", level: "info" as const, startsAt: "2026-07-01T00:00:00.000Z" },
    { id: "soon", message: "s", level: "info" as const, startsAt: "2026-07-10T00:00:00.000Z" },
    {
      id: "window",
      message: "w",
      level: "info" as const,
      startsAt: "2026-07-02T00:00:00.000Z",
      endsAt: "2026-07-03T00:00:00.000Z"
    }
  ];

  it("starts at its start and ends at its end, with no publish in between", () => {
    const ids = (when: string) => activeAlerts({ alerts }, at(when)).map((alert) => alert.id);
    expect(ids("2026-06-30T23:59:59Z")).toEqual(["past"]);
    expect(ids("2026-07-01T00:00:00Z")).toEqual(["now"]);
    expect(ids("2026-07-02T00:00:00Z")).toEqual(["now", "window"]);
    expect(ids("2026-07-03T00:00:00Z")).toEqual(["now"]);
    expect(ids("2026-07-10T00:00:00Z")).toEqual(["now", "soon"]);
    expect(alertStatus(alerts[2] ?? {}, at("2026-07-02T00:00:00Z"))).toBe("upcoming");
    expect(alertStatus(alerts[0] ?? {}, at("2026-07-02T00:00:00Z"))).toBe("past");
  });

  it("publishes every alert that has not ended, in a stable order, and the same bytes each time", () => {
    const file = alertsFile([...alerts].reverse(), at("2026-07-02T12:00:00Z"));
    expect(file.alerts.map((alert) => alert.id)).toEqual(["now", "window", "soon"]);
    expect(serializeAlertsFile(file)).toBe(
      serializeAlertsFile(alertsFile(alerts, at("2026-07-02T12:00:00Z")))
    );
    expect(file).toMatchObject({ version: 1, kind: "alerts" });
  });
});

describe("the alerts JSON Schema", () => {
  it("is draft 2020-12, versioned, and strict about fields", () => {
    const schema = alertsJsonSchema() as {
      $id: string;
      title: string;
      properties: Record<string, unknown>;
      additionalProperties: boolean;
    };
    expect(schema.$id).toBe("alerts.schema.json");
    expect(schema.title).toContain("version 1");
    expect(schema.additionalProperties).toBe(false);
    expect(Object.keys(schema.properties).sort()).toEqual(["alerts", "kind", "version"]);
    expect(ALERTS_PATH).toBe("_content/alerts.json");
  });
});

describe("the alerts script", () => {
  it("is added once, before the end of the head", () => {
    const page = "<!doctype html><html><head><title>t</title></head><body><p>x</p></body></html>";
    const once = injectAlertsScript(page);
    expect(once).toContain(`<script src="${ALERTS_SCRIPT_URL}" defer></script>\n</head>`);
    expect(injectAlertsScript(once)).toBe(once);
  });

  it("goes before the head's real end, past a </head> in a comment or script", () => {
    const tag = `<script src="${ALERTS_SCRIPT_URL}" defer></script>`;
    expect(injectAlertsScript("<head><!-- </head> --></head><body></body>")).toBe(
      `<head><!-- </head> -->${tag}\n</head><body></body>`
    );
    const inline = '<script>var s = "</head>";</script>';
    expect(injectAlertsScript(`<head>${inline}</head><body></body>`)).toBe(
      `<head>${inline}${tag}\n</head><body></body>`
    );
    expect(injectAlertsScript("<HEAD></HEAD><BODY></BODY>")).toBe(
      `<HEAD>${tag}\n</HEAD><BODY></BODY>`
    );
  });

  it("does not take a </body> in a comment for the body's end when there is no head", () => {
    const tag = `<script src="${ALERTS_SCRIPT_URL}" defer></script>`;
    expect(injectAlertsScript("<body><!-- </body> --><p>x</p></body>")).toBe(
      `<body><!-- </body> --><p>x</p>${tag}\n</body>`
    );
    expect(injectAlertsScript("<p><!-- </head> --></p>")).toBe(`<p><!-- </head> --></p>\n${tag}`);
  });

  it("falls back to the end of the body, then the end of the page", () => {
    expect(injectAlertsScript("<body>x</body>")).toBe(
      `<body>x<script src="${ALERTS_SCRIPT_URL}" defer></script>\n</body>`
    );
    expect(injectAlertsScript("<p>x</p>")).toBe(
      `<p>x</p>\n<script src="${ALERTS_SCRIPT_URL}" defer></script>`
    );
    expect(injectAlertsScript("site-verification: verify0123.html")).toBe(
      "site-verification: verify0123.html"
    );
  });

  it("shows a message as text, never as markup, and checks the link again", () => {
    expect(ALERTS_SCRIPT_SOURCE).not.toMatch(
      /innerHTML|outerHTML|insertAdjacentHTML|document\.write/
    );
    expect(ALERTS_SCRIPT_SOURCE).toContain("createTextNode(alert.message)");
    expect(ALERTS_SCRIPT_SOURCE).toContain("javascript|data|vbscript");
    expect(() => new Function(ALERTS_SCRIPT_SOURCE)).not.toThrow();
  });
});

type Fake = {
  tag: string;
  attrs: Record<string, string>;
  children: Fake[];
  text: string;
  textContent?: string;
  href?: string;
  parentNode?: Fake;
  readonly firstChild: Fake | null;
  className?: string;
  style: { cssText?: string };
  appendChild(child: Fake): Fake;
  insertBefore(child: Fake, before: Fake | null): Fake;
  removeChild(child: Fake): Fake;
  setAttribute(name: string, value: string): void;
};

function fake(tag: string): Fake {
  const node: Fake = {
    tag,
    attrs: {},
    children: [],
    text: "",
    style: {},
    get firstChild() {
      return node.children[0] ?? null;
    },
    appendChild(child) {
      child.parentNode = node;
      node.children.push(child);
      return child;
    },
    insertBefore(child, before) {
      child.parentNode = node;
      const index = before ? node.children.indexOf(before) : node.children.length;
      node.children.splice(index, 0, child);
      return child;
    },
    removeChild(child) {
      node.children.splice(node.children.indexOf(child), 1);
      return child;
    },
    setAttribute(name, value) {
      node.attrs[name] = value;
    }
  };
  return node;
}

/** Run the browser script against a stand-in page and return the page and the timers it set. */
async function runScript(file: unknown, now: Date, body = fake("body")) {
  const clock = { now: now.getTime() };
  const timers: Array<{ run: () => void; delay: number }> = [];
  const find = (node: Fake, attr: string): Fake | null => {
    for (const child of node.children) {
      if (attr in child.attrs) return child;
    }
    return null;
  };
  const context = {
    window: {} as Record<string, unknown>,
    document: {
      readyState: "complete",
      body,
      createElement: (tag: string) => fake(tag),
      createTextNode: (text: string) => Object.assign(fake("#text"), { text }),
      querySelector: (selector: string) => find(body, selector.replace(/^\[|\]$/g, "")),
      addEventListener: () => undefined
    },
    Date: { now: () => clock.now, parse: Date.parse },
    fetch: async () => ({ ok: true, json: async () => file }),
    setTimeout: (run: () => void, delay: number) => timers.push({ run, delay }),
    clearTimeout: () => undefined,
    isNaN,
    Math,
    Array
  };
  new Function(...Object.keys(context), ALERTS_SCRIPT_SOURCE)(...Object.values(context));
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { body, timers, clock };
}

const texts = (box: Fake | undefined) =>
  (box?.children ?? []).map((row) =>
    row.children.map((child) => child.text || child.textContent || "").join("")
  );

describe("the alerts script in a page", () => {
  const file = {
    version: 1,
    kind: "alerts",
    alerts: [
      { id: "a", message: "<b>Garden</b> closed", level: "critical" },
      {
        id: "b",
        message: "Later",
        level: "info",
        startsAt: "2026-07-02T00:00:00.000Z",
        endsAt: "2026-07-03T00:00:00.000Z"
      },
      { id: "c", message: "Bad link", level: "warning", href: "javascript:alert(1)" },
      { id: "d", message: "Good link", level: "info", href: "/visit" }
    ]
  };

  it("shows the alerts that are active, as text, at the top of the body", async () => {
    const existing = fake("main");
    const body = fake("body");
    body.appendChild(existing);
    const { body: page } = await runScript(file, at("2026-07-01T00:00:00Z"), body);
    const box = page.children[0];
    expect(box?.attrs).toHaveProperty("data-flagstage-alerts");
    expect(page.children[1]).toBe(existing);
    expect(texts(box)).toEqual(["<b>Garden</b> closed", "Bad link", "Good linkLearn more"]);
    expect(box?.children[0]?.attrs.role).toBe("alert");
    expect(box?.children[1]?.attrs.role).toBe("status");
    const links = box?.children.flatMap((row) => row.children.filter((child) => child.tag === "a"));
    expect(links?.map((link) => link.href)).toEqual(["/visit"]);
  });

  it("turns an alert on and off at its start and end while the page stays open", async () => {
    const { body, timers, clock } = await runScript(file, at("2026-07-01T00:00:00Z"));
    const next = timers.at(-1);
    expect(next?.delay).toBe(at("2026-07-02T00:00:00Z").getTime() - clock.now + 50);
    clock.now = at("2026-07-02T00:00:01Z").getTime();
    next?.run();
    expect(texts(body.children[0])).toContain("Later");
    const end = timers.at(-1);
    clock.now = at("2026-07-03T00:00:01Z").getTime();
    end?.run();
    expect(texts(body.children[0])).not.toContain("Later");
  });

  it("shows nothing for a file it does not understand, or when nothing is active", async () => {
    expect(
      (await runScript({ version: 2, alerts: [] }, at("2026-07-01T00:00:00Z"))).body.children
    ).toEqual([]);
    expect(
      (await runScript({ version: 1, alerts: [file.alerts[1]] }, at("2026-07-01T00:00:00Z"))).body
        .children
    ).toEqual([]);
  });
});
