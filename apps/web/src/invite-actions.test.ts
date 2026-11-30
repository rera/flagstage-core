import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: null as { user: { id: string; email: string; name: string } } | null,
  signedIn: true,
  accept: vi.fn(),
  grants: vi.fn(),
  rows: [] as unknown[]
}));

class Redirect extends Error {
  constructor(readonly to: string) {
    super(`redirect ${to}`);
  }
}

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirect(to);
  },
  notFound: () => {
    throw new Error("not found");
  }
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => new Headers()
}));

vi.mock("./auth", () => ({
  currentSession: async () => mocks.session,
  getAuth: () => ({ handler: async () => ({ ok: mocks.signedIn }) })
}));

vi.mock("./cookies", () => ({ applyAuthResponse: async () => undefined }));

vi.mock("./guard", async (original) => ({
  ...(await original<typeof import("./guard")>()),
  requirePrincipal: async () => {
    throw new Error("a principal needs existing access");
  },
  database: () => ({
    select: () => ({ from: () => ({ where: () => ({ limit: async () => mocks.rows }) }) })
  })
}));

vi.mock("@flagstage/config", async (original) => ({
  ...(await original<typeof import("@flagstage/config")>()),
  loadConfig: () => ({ APP_URL: "http://app.example.com" })
}));

vi.mock("@flagstage/core", async (original) => ({
  ...(await original<typeof import("@flagstage/core")>()),
  acceptInvitation: mocks.accept,
  loadGrants: mocks.grants
}));

const { acceptInviteAction, signInWithPassword } = await import("./actions");

async function outcome(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (error) {
    if (error instanceof Redirect) return error.to;
    throw error;
  }
  return "returned";
}

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

describe("accepting an invitation", () => {
  beforeEach(() => {
    mocks.accept.mockReset();
    mocks.grants.mockResolvedValue({ orgRole: "none", memberships: [], siteGrants: [] });
    mocks.session = { user: { id: "invitee", email: "mia@example.com", name: "Mia" } };
    mocks.rows = [{ slug: "acme" }];
  });

  it("does not let a disabled user accept", async () => {
    mocks.grants.mockResolvedValue({
      orgRole: "none",
      disabled: true,
      memberships: [],
      siteGrants: []
    });
    const to = await outcome(() => acceptInviteAction(form({ token: "tok" })));
    expect(to).toBe("/no-access");
    expect(mocks.accept).not.toHaveBeenCalled();
  });

  it("only needs a session, so a user with no access yet can accept", async () => {
    mocks.accept.mockResolvedValue({ accountId: "account-1" });
    const to = await outcome(() => acceptInviteAction(form({ token: "tok" })));
    expect(to).toBe("/a/acme/sites");
    expect(mocks.accept).toHaveBeenCalledWith(
      expect.anything(),
      "tok",
      "invitee",
      "mia@example.com"
    );
  });

  it("opens the site for a site invitation, since a site role cannot list the account", async () => {
    mocks.accept.mockResolvedValue({ accountId: "account-1", siteId: "site-1" });
    mocks.rows = [{ accountId: "account-1", slug: "acme" }];
    const to = await outcome(() => acceptInviteAction(form({ token: "tok" })));
    expect(to).toBe("/a/acme/sites/site-1");
  });

  it("sends a signed-out visitor to sign-in without accepting", async () => {
    mocks.session = null;
    const to = await outcome(() => acceptInviteAction(form({ token: "tok" })));
    expect(to).toBe("/sign-in");
    expect(mocks.accept).not.toHaveBeenCalled();
  });
});

describe("signing in with a return path", () => {
  beforeEach(() => {
    mocks.signedIn = true;
    mocks.rows = [{ id: "invitee" }];
    mocks.grants.mockResolvedValue({ orgRole: "none", memberships: [], siteGrants: [] });
  });

  const credentials = { email: "mia@example.com", password: "a-long-password" };

  it("returns a user with no access to the invitation", async () => {
    const to = await outcome(() =>
      signInWithPassword(form({ ...credentials, next: "/invitations/tok" }))
    );
    expect(to).toBe("/invitations/tok");
  });

  it("still sends a user with no access and no return path to no-access", async () => {
    expect(await outcome(() => signInWithPassword(form(credentials)))).toBe("/no-access");
  });

  it.each(["https://evil.example.org/", "//evil.example.org", "/\\evil.example.org"])(
    "ignores the unsafe return path %s",
    async (next) => {
      expect(await outcome(() => signInWithPassword(form({ ...credentials, next })))).toBe(
        "/no-access"
      );
    }
  );

  it("keeps the return path after a failed sign-in", async () => {
    mocks.signedIn = false;
    const to = await outcome(() =>
      signInWithPassword(form({ ...credentials, next: "/invitations/tok" }))
    );
    expect(to).toBe("/sign-in?next=%2Finvitations%2Ftok&error=1");
  });
});
