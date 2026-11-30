import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";

import { account, accountSkill, skillRevision, type Database } from "@flagstage/db";
import * as fullSchema from "@flagstage/db";

import { accountSkillSlug, createAccountSkill, deleteAccountSkill } from "./account-skills";
import type { Principal } from "./policy";
import { isSkillSlug } from "./skill-file";

const orgAdmin: Principal = { id: "admin", orgRole: "admin", memberships: [] };
const accountAdmin: Principal = {
  id: "acct-admin",
  orgRole: "none",
  memberships: [{ accountId: "acme", role: "account_admin" }]
};
const otherAccountAdmin: Principal = {
  id: "other-admin",
  orgRole: "none",
  memberships: [{ accountId: "other", role: "account_admin" }]
};
const member: Principal = {
  id: "member",
  orgRole: "none",
  memberships: [{ accountId: "acme", role: "member" }]
};
const siteEditor: Principal = {
  id: "editor",
  orgRole: "none",
  memberships: [],
  siteGrants: [{ siteId: "site", accountId: "acme", role: "editor" }]
};

async function database() {
  const client = new PGlite();
  const root = join(dirname(fileURLToPath(import.meta.url)), "../../db/drizzle");
  for (const file of readdirSync(root)
    .filter((name) => name.endsWith(".sql"))
    .sort()) {
    for (const statement of readFileSync(join(root, file), "utf8").split(
      "--> statement-breakpoint"
    )) {
      if (statement.trim()) await client.exec(statement.trim());
    }
  }
  const db = drizzle(client, { schema: fullSchema }) as unknown as Database;
  await db.insert(account).values([
    { id: "acme", name: "Acme Events", slug: "acme-events" },
    { id: "other", name: "Other", slug: "other" }
  ]);
  return { db, client };
}

describe("accountSkillSlug", () => {
  it("turns a name into the skill's address", () => {
    expect(accountSkillSlug("Legal lines")).toBe("legal-lines");
    expect(accountSkillSlug("  Brand   voice! ")).toBe("brand-voice");
  });

  it("refuses a name with nothing to address it by", () => {
    expect(accountSkillSlug("")).toBeNull();
    expect(accountSkillSlug("  !!! ")).toBeNull();
  });

  it("folds accented letters instead of dropping them", () => {
    expect(accountSkillSlug("Café menu")).toBe("cafe-menu");
    expect(accountSkillSlug("Résumé tips")).toBe("resume-tips");
  });

  it("never ends on a dash when a long name is cut short", () => {
    const slug = accountSkillSlug(`${"a".repeat(47)} b`);
    expect(slug).toBe("a".repeat(47));
    expect(isSkillSlug(slug ?? "")).toBe(true);
  });

  it("keeps a path out of the address", () => {
    expect(accountSkillSlug("../../etc/passwd")).toBe("etc-passwd");
    expect(accountSkillSlug("a/b\\c")).toBe("a-b-c");
  });
});

describe("creating an account skill", () => {
  it("lets an org admin and an account admin create one, and records it", async () => {
    const { db, client } = await database();
    expect(
      await createAccountSkill(db, accountAdmin, {
        accountId: "acme",
        name: "  Legal   lines ",
        description: "Keep the\nfooter line."
      })
    ).toEqual({ slug: "legal-lines" });
    expect(await createAccountSkill(db, orgAdmin, { accountId: "acme", name: "Voice" })).toEqual({
      slug: "voice"
    });
    const rows = await db.select().from(accountSkill).where(eq(accountSkill.accountId, "acme"));
    expect(rows.find((row) => row.slug === "legal-lines")).toMatchObject({
      name: "Legal lines",
      description: "Keep the footer line.",
      body: ""
    });
    const history = await db
      .select()
      .from(skillRevision)
      .where(and(eq(skillRevision.accountId, "acme"), eq(skillRevision.slug, "legal-lines")));
    expect(history).toMatchObject([{ action: "Created", actorUserId: "acct-admin" }]);
    await client.close();
  });

  it.each([
    ["a member", member],
    ["a site editor", siteEditor],
    ["an admin of another account", otherAccountAdmin],
    ["a disabled org admin", { ...orgAdmin, disabled: true }]
  ])("refuses %s and writes nothing", async (_who, principal) => {
    const { db, client } = await database();
    const result = await createAccountSkill(db, principal, { accountId: "acme", name: "Voice" });
    expect(result).toHaveProperty("error");
    expect(await db.select().from(accountSkill)).toEqual([]);
    expect(await db.select().from(skillRevision)).toEqual([]);
    await client.close();
  });

  it("refuses a blank or overlong name", async () => {
    const { db, client } = await database();
    expect(
      await createAccountSkill(db, orgAdmin, { accountId: "acme", name: " ?! " })
    ).toHaveProperty("error");
    expect(
      await createAccountSkill(db, orgAdmin, { accountId: "acme", name: "a".repeat(81) })
    ).toHaveProperty("error");
    expect(await db.select().from(accountSkill)).toEqual([]);
    await client.close();
  });

  it("refuses a second skill with the same address in the account, but not in another", async () => {
    const { db, client } = await database();
    await createAccountSkill(db, orgAdmin, { accountId: "acme", name: "Voice" });
    expect(await createAccountSkill(db, orgAdmin, { accountId: "acme", name: "voice" })).toEqual({
      error: "This account already has a skill with that name."
    });
    expect(await createAccountSkill(db, orgAdmin, { accountId: "other", name: "Voice" })).toEqual({
      slug: "voice"
    });
    expect(await db.select().from(skillRevision)).toHaveLength(2);
    await client.close();
  });

  it("lets only one of two simultaneous creates with the same address win", async () => {
    const { db, client } = await database();
    const results = await Promise.all([
      createAccountSkill(db, orgAdmin, { accountId: "acme", name: "Voice" }),
      createAccountSkill(db, accountAdmin, { accountId: "acme", name: "voice!" })
    ]);
    expect(results.filter((result) => "slug" in result)).toHaveLength(1);
    expect(await db.select().from(accountSkill)).toHaveLength(1);
    expect(await db.select().from(skillRevision)).toHaveLength(1);
    await client.close();
  });
});

describe("deleting an account skill", () => {
  it("removes the skill and keeps a record of it", async () => {
    const { db, client } = await database();
    await createAccountSkill(db, orgAdmin, { accountId: "acme", name: "Voice" });
    await createAccountSkill(db, orgAdmin, { accountId: "acme", name: "Legal lines" });
    expect(
      await deleteAccountSkill(db, accountAdmin, { accountId: "acme", slug: "voice" })
    ).toEqual({});
    const rows = await db.select().from(accountSkill);
    expect(rows.map((row) => row.slug)).toEqual(["legal-lines"]);
    const history = await db.select().from(skillRevision).where(eq(skillRevision.slug, "voice"));
    expect(history.map((row) => row.action).sort()).toEqual(["Created", "Deleted"]);
    await client.close();
  });

  it.each([
    ["a member", member],
    ["a site editor", siteEditor],
    ["an admin of another account", otherAccountAdmin]
  ])("refuses %s and keeps the skill", async (_who, principal) => {
    const { db, client } = await database();
    await createAccountSkill(db, orgAdmin, { accountId: "acme", name: "Voice" });
    expect(
      await deleteAccountSkill(db, principal, { accountId: "acme", slug: "voice" })
    ).toHaveProperty("error");
    expect(await db.select().from(accountSkill)).toHaveLength(1);
    expect(await db.select().from(skillRevision)).toHaveLength(1);
    await client.close();
  });

  it("does not delete a skill from a different account that has the same address", async () => {
    const { db, client } = await database();
    await createAccountSkill(db, orgAdmin, { accountId: "other", name: "Voice" });
    expect(await deleteAccountSkill(db, orgAdmin, { accountId: "acme", slug: "voice" })).toEqual({
      error: "That skill no longer exists."
    });
    expect(await db.select().from(accountSkill)).toHaveLength(1);
    await client.close();
  });
});
