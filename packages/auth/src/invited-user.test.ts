import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { authAccount, user, verification } from "@flagstage/db";

import { bootstrapAdmin } from "./bootstrap";
import { createAuth } from "./create-auth";
import { createInvitedUser } from "./invited-user";
import { testDatabase } from "./test-database";

const ORIGIN = "http://app.example.com";
const PASSWORD = "a-long-enough-password";

const closers: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()?.();
});

async function setup() {
  const { db, close } = await testDatabase();
  closers.push(close);
  const auth = createAuth({
    database: db,
    secret: "test-secret-test-secret-test-secret",
    baseURL: ORIGIN,
    emailAndPassword: true,
    trustedOrigins: [ORIGIN]
  });
  return { db, auth };
}

function post(path: string, body: object) {
  return new Request(`${ORIGIN}/api/auth/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify(body)
  });
}

describe("public sign-up", () => {
  it("is refused over HTTP and creates nothing", async () => {
    const { db, auth } = await setup();
    const response = await auth.handler(
      post("sign-up/email", { name: "Mia", email: "mia@example.com", password: PASSWORD })
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "EMAIL_PASSWORD_SIGN_UP_DISABLED" });
    expect(await db.select().from(user)).toHaveLength(0);
  });

  it("is refused for a server-side call too, which is why invited users use the adapter", async () => {
    const { db, auth } = await setup();
    await expect(
      auth.api.signUpEmail({
        body: { name: "Mia", email: "mia@example.com", password: PASSWORD }
      })
    ).rejects.toMatchObject({ body: { code: "EMAIL_PASSWORD_SIGN_UP_DISABLED" } });
    expect(await db.select().from(user)).toHaveLength(0);
  });
});

describe("Better Auth's own password endpoints", () => {
  it.each(["change-password", "reset-password", "request-password-reset"])(
    "closes %s, which would skip the password policy",
    async (path) => {
      const { auth } = await setup();
      const response = await auth.handler(
        post(path, { newPassword: "short", currentPassword: PASSWORD, token: "x" })
      );
      expect(response.status).toBe(404);
    }
  );
});

describe("first-admin bootstrap", () => {
  it("creates an admin who can sign in without the sign-up endpoint", async () => {
    const { db, auth } = await setup();
    const logged: Array<{ url?: string }> = [];
    await bootstrapAdmin(
      db,
      { email: "admin@example.com", appUrl: ORIGIN },
      { info: (obj) => logged.push(obj as { url?: string }) }
    );
    const [row] = await db.select().from(verification);
    const [email, password] = (row?.value ?? "").split("\n");
    expect(logged[0]?.url).toContain("/bootstrap?token=");
    const response = await auth.handler(post("sign-in/email", { email, password }));
    expect(response.ok).toBe(true);
  });
});

describe("createInvitedUser", () => {
  it("creates a verified user with a credential that signs in", async () => {
    const { db, auth } = await setup();
    const result = await createInvitedUser(auth, {
      email: "Mia@Example.com",
      name: "Mia Park",
      password: PASSWORD
    });
    expect(result.status).toBe("created");
    const [created] = await db.select().from(user).where(eq(user.email, "mia@example.com"));
    expect(created).toMatchObject({
      name: "Mia Park",
      emailVerified: true,
      org_role: "none"
    });
    const accounts = await db.select().from(authAccount).where(eq(authAccount.userId, created!.id));
    expect(accounts).toHaveLength(1);
    expect(accounts[0]?.providerId).toBe("credential");
    expect(accounts[0]?.password).toMatch(/^[0-9a-f]+:[0-9a-f]+$/);
    expect(accounts[0]?.password).not.toContain(PASSWORD);

    const signedIn = await auth.handler(
      post("sign-in/email", { email: "mia@example.com", password: PASSWORD })
    );
    expect(signedIn.ok).toBe(true);
    expect(signedIn.headers.getSetCookie().length).toBeGreaterThan(0);
  });

  it("reports an address that already has a user and leaves it unchanged", async () => {
    const { db, auth } = await setup();
    await createInvitedUser(auth, { email: "mia@example.com", name: "Mia", password: PASSWORD });
    const again = await createInvitedUser(auth, {
      email: "mia@example.com",
      name: "Someone Else",
      password: "another-long-password"
    });
    expect(again).toEqual({ status: "exists" });
    const rows = await db.select().from(user);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.name).toBe("Mia");
    const signedIn = await auth.handler(
      post("sign-in/email", { email: "mia@example.com", password: "another-long-password" })
    );
    expect(signedIn.ok).toBe(false);
  });

  it("resolves two simultaneous requests to one user", async () => {
    const { db, auth } = await setup();
    const results = await Promise.all([
      createInvitedUser(auth, { email: "mia@example.com", name: "Mia", password: PASSWORD }),
      createInvitedUser(auth, { email: "mia@example.com", name: "Mia", password: PASSWORD })
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(["created", "exists"]);
    expect(await db.select().from(user)).toHaveLength(1);
    expect(await db.select().from(authAccount)).toHaveLength(1);
  });

  it("signs in with an accepted password longer than 128 UTF-16 units", async () => {
    const { auth } = await setup();
    const password = Array.from({ length: 70 }, (_, index) =>
      String.fromCodePoint(0x1f600 + 2 * index)
    ).join("");
    expect(password.length).toBeGreaterThan(128);
    const result = await createInvitedUser(auth, {
      email: "mia@example.com",
      name: "Mia",
      password
    });
    expect(result.status).toBe("created");
    const signedIn = await auth.handler(
      post("sign-in/email", { email: "mia@example.com", password })
    );
    expect(signedIn.ok).toBe(true);
  });

  it.each([
    ["short", "too-short"],
    ["long", "x".repeat(129)],
    ["contains-email", "MIA@example.com"],
    ["contains-name", "my-name-is-Mia-Park-ok"],
    ["common", "1q2w3e4r5t6y"],
    ["weak", "bluebluebluebluebl"]
  ])("refuses a %s password", async (status, password) => {
    const { db, auth } = await setup();
    const result = await createInvitedUser(auth, {
      email: "mia@example.com",
      name: "Mia Park",
      password
    });
    expect(result).toEqual({ status });
    expect(await db.select().from(user)).toHaveLength(0);
  });
});
