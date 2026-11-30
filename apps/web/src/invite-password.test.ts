import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createAuth } from "@flagstage/auth";
import { createInvitation, type MembershipRole, type SiteRole } from "@flagstage/core";
import {
  authAccount,
  invitation,
  membership,
  siteMembership,
  user,
  type Database
} from "@flagstage/db";

import { testDatabase } from "./test-database";

const ORIGIN = "http://app.example.com";
const PASSWORD = "a-long-enough-password";

const mocks = vi.hoisted(() => ({
  db: null as unknown,
  auth: null as unknown,
  session: null as unknown,
  emailPassword: true,
  beforeCreate: null as null | (() => Promise<void>),
  cookies: [] as string[][]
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
  getAuth: () => mocks.auth
}));

vi.mock("./cookies", () => ({
  applyAuthResponse: async (response: Response) => {
    mocks.cookies.push(response.headers.getSetCookie());
  }
}));

vi.mock("./guard", async (original) => ({
  ...(await original<typeof import("./guard")>()),
  database: () => mocks.db
}));

vi.mock("@flagstage/config", async (original) => ({
  ...(await original<typeof import("@flagstage/config")>()),
  loadConfig: () => ({ APP_URL: ORIGIN, EMAIL_PASSWORD_ENABLED: mocks.emailPassword })
}));

vi.mock("@flagstage/auth", async (original) => {
  const real = await original<typeof import("@flagstage/auth")>();
  return {
    ...real,
    createInvitedUser: async (...args: Parameters<typeof real.createInvitedUser>) => {
      await mocks.beforeCreate?.();
      return real.createInvitedUser(...args);
    }
  };
});

const { setInvitePasswordAction } = await import("./actions");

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

let db: Database;
let accountId: string;
let siteId: string;

beforeEach(async () => {
  const seeded = await testDatabase();
  db = seeded.db;
  accountId = seeded.accountId;
  siteId = seeded.siteId;
  mocks.db = db;
  mocks.auth = createAuth({
    database: db,
    secret: "test-secret-test-secret-test-secret",
    baseURL: ORIGIN,
    emailAndPassword: true,
    trustedOrigins: [ORIGIN]
  });
  mocks.session = null;
  mocks.emailPassword = true;
  mocks.beforeCreate = null;
  mocks.cookies = [];
});

async function invite(
  extra: {
    email?: string;
    personName?: string;
    siteId?: string;
    role?: MembershipRole | SiteRole;
  } = {}
) {
  return createInvitation(db, {
    accountId,
    email: extra.email ?? "mia@example.com",
    role: extra.role ?? "account_admin",
    personName: extra.personName,
    siteId: extra.siteId
  });
}

async function users() {
  return db.select().from(user);
}

async function status(id: string) {
  const [row] = await db.select().from(invitation).where(eq(invitation.id, id));
  return row?.status;
}

describe("setting a password from an invitation", () => {
  it("creates the invited user, accepts the invitation, signs them in, and lands on the account", async () => {
    const { id, token } = await invite({ personName: "Mia Park" });
    const to = await outcome(() =>
      setInvitePasswordAction(
        form({ token, name: "Mia Park", password: PASSWORD, confirm: PASSWORD })
      )
    );
    expect(to).toBe("/a/acme/sites");
    const [created] = await users();
    expect(created).toMatchObject({
      email: "mia@example.com",
      name: "Mia Park",
      emailVerified: true,
      org_role: "none"
    });
    const accounts = await db.select().from(authAccount);
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({ userId: created?.id, providerId: "credential" });
    expect(accounts[0]?.password).not.toContain(PASSWORD);
    expect(await db.select().from(membership)).toMatchObject([
      { userId: created?.id, accountId, role: "account_admin" }
    ]);
    expect(await status(id)).toBe("accepted");
    expect(mocks.cookies.flat().some((cookie) => cookie.includes("session_token"))).toBe(true);
  });

  it("lands on the site for a site invitation", async () => {
    const { token } = await invite({ siteId, role: "editor" });
    const to = await outcome(() =>
      setInvitePasswordAction(form({ token, password: PASSWORD, confirm: PASSWORD }))
    );
    expect(to).toBe(`/a/acme/sites/${siteId}`);
    expect(await db.select().from(siteMembership)).toHaveLength(1);
  });

  it("falls back to the invited name, then the address, when the name is blank", async () => {
    const named = await invite({ personName: "Mia Park" });
    await outcome(() =>
      setInvitePasswordAction(
        form({ token: named.token, name: "  ", password: PASSWORD, confirm: PASSWORD })
      )
    );
    const bare = await invite({ email: "ben@example.com" });
    await outcome(() =>
      setInvitePasswordAction(form({ token: bare.token, password: PASSWORD, confirm: PASSWORD }))
    );
    const names = Object.fromEntries((await users()).map((row) => [row.email, row.name]));
    expect(names).toEqual({ "mia@example.com": "Mia Park", "ben@example.com": "ben@example.com" });
  });

  it("takes the address only from the invitation, whatever the form says", async () => {
    const { token } = await invite();
    await outcome(() =>
      setInvitePasswordAction(
        form({
          token,
          email: "attacker@example.com",
          username: "attacker@example.com",
          password: PASSWORD,
          confirm: PASSWORD
        })
      )
    );
    expect((await users()).map((row) => row.email)).toEqual(["mia@example.com"]);
  });

  it.each([
    ["an unknown token", async () => "not-a-real-token"],
    ["an empty token", async () => ""],
    ["an overlong token", async () => "x".repeat(5000)],
    [
      "an expired invitation",
      async () => {
        const made = await invite();
        await db
          .update(invitation)
          .set({ expiresAt: new Date(Date.now() - 1000) })
          .where(eq(invitation.id, made.id));
        return made.token;
      }
    ],
    [
      "a used invitation",
      async () => {
        const made = await invite();
        await db.update(invitation).set({ status: "accepted" }).where(eq(invitation.id, made.id));
        return made.token;
      }
    ]
  ])("creates nobody for %s", async (_name, makeToken) => {
    const token = await makeToken();
    const to = await outcome(() =>
      setInvitePasswordAction(form({ token, password: PASSWORD, confirm: PASSWORD }))
    );
    expect(to).toBe(`/invitations/${encodeURIComponent(token.slice(0, 200))}`);
    expect(await users()).toHaveLength(0);
    expect(await db.select().from(authAccount)).toHaveLength(0);
    expect(await db.select().from(membership)).toHaveLength(0);
    expect(mocks.cookies).toHaveLength(0);
  });

  it("cannot be used twice with one link", async () => {
    const { token } = await invite();
    await outcome(() =>
      setInvitePasswordAction(form({ token, password: PASSWORD, confirm: PASSWORD }))
    );
    const again = await outcome(() =>
      setInvitePasswordAction(
        form({ token, password: "another-long-password", confirm: "another-long-password" })
      )
    );
    expect(again).toBe(`/invitations/${token}`);
    expect(await users()).toHaveLength(1);
  });

  it.each([
    ["mismatch", PASSWORD, "something-different-1", ""],
    ["short", "too-short", "too-short", ""],
    ["long", "x".repeat(129), "x".repeat(129), ""],
    ["contains-email", "mia@example.com-ok-1", "mia@example.com-ok-1", ""],
    ["contains-name", "violet-MiaPark-granite", "violet-MiaPark-granite", "Mia Park"],
    ["common", "1q2w3e4r5t6y", "1q2w3e4r5t6y", ""],
    ["weak", "bluebluebluebluebl", "bluebluebluebluebl", ""]
  ])("keeps the invitation pending after a %s password", async (code, password, confirm, name) => {
    const { id, token } = await invite();
    const to = await outcome(() =>
      setInvitePasswordAction(form({ token, password, confirm, name }))
    );
    expect(to).toBe(`/invitations/${token}?error=${code}`);
    expect(await users()).toHaveLength(0);
    expect(await status(id)).toBe("pending");
  });

  it("refuses an overlong name", async () => {
    const { token } = await invite();
    const to = await outcome(() =>
      setInvitePasswordAction(
        form({ token, name: "n".repeat(162), password: PASSWORD, confirm: PASSWORD })
      )
    );
    expect(to).toBe(`/invitations/${token}?error=name-long`);
    expect(await users()).toHaveLength(0);
  });

  it("sends an existing user to sign in without touching their account", async () => {
    const { id, token } = await invite();
    const existing = randomUUID();
    await db.insert(user).values({ id: existing, name: "Mia", email: "mia@example.com" });
    const to = await outcome(() =>
      setInvitePasswordAction(form({ token, password: PASSWORD, confirm: PASSWORD }))
    );
    expect(to).toBe(`/sign-in?next=${encodeURIComponent(`/invitations/${token}`)}`);
    expect(await db.select().from(authAccount)).toHaveLength(0);
    expect(await status(id)).toBe("pending");
  });

  it("sends a disabled user to sign in too, and accepts nothing for them", async () => {
    const { id, token } = await invite();
    await db
      .insert(user)
      .values({ id: randomUUID(), name: "Mia", email: "mia@example.com", disabledAt: new Date() });
    const to = await outcome(() =>
      setInvitePasswordAction(form({ token, password: PASSWORD, confirm: PASSWORD }))
    );
    expect(to).toBe(`/sign-in?next=${encodeURIComponent(`/invitations/${token}`)}`);
    expect(await db.select().from(authAccount)).toHaveLength(0);
    expect(await db.select().from(membership)).toHaveLength(0);
    expect(await status(id)).toBe("pending");
  });

  it("falls back to sign-in when the account appears while the form is being handled", async () => {
    const { id, token } = await invite();
    const existing = randomUUID();
    mocks.beforeCreate = async () => {
      await db.insert(user).values({ id: existing, name: "Mia", email: "mia@example.com" });
    };
    const to = await outcome(() =>
      setInvitePasswordAction(form({ token, password: PASSWORD, confirm: PASSWORD }))
    );
    expect(to).toBe(`/sign-in?next=${encodeURIComponent(`/invitations/${token}`)}`);
    expect(await users()).toHaveLength(1);
    expect(await db.select().from(authAccount)).toHaveLength(0);
    expect(await status(id)).toBe("pending");
  });

  it("does nothing for someone who is already signed in", async () => {
    const { id, token } = await invite();
    mocks.session = { user: { id: "someone", email: "other@example.com", name: "Other" } };
    const to = await outcome(() =>
      setInvitePasswordAction(form({ token, password: PASSWORD, confirm: PASSWORD }))
    );
    expect(to).toBe(`/invitations/${token}`);
    expect(await users()).toHaveLength(0);
    expect(await status(id)).toBe("pending");
  });

  it("does nothing when email and password sign-in is off", async () => {
    mocks.emailPassword = false;
    const { token } = await invite();
    const to = await outcome(() =>
      setInvitePasswordAction(form({ token, password: PASSWORD, confirm: PASSWORD }))
    );
    expect(to).toBe(`/invitations/${token}`);
    expect(await users()).toHaveLength(0);
  });
});
