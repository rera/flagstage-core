import { cookies, headers } from "next/headers";
import type { ReactNode } from "react";

import { avatarVersion } from "@flagstage/auth";
import { loadConfig, resolveShellNav } from "@flagstage/config";
import { can, loadGrants } from "@flagstage/core";
import { site, user as userTable } from "@flagstage/db";
import { failStalePublishRuns } from "@flagstage/publish";
import { eq, inArray } from "drizzle-orm";

import { ACCOUNT_COOKIE, SIDEBAR_COOKIE } from "./account-cookie";
import { AppShell, type ShellAccount } from "./app-shell";
import { signOut } from "./actions";
import { currentBrand } from "./brand";
import { currentSession } from "./auth";
import { accountHome, database, visibleAccounts } from "./guard";

export async function ShellFrame({ children }: { children: ReactNode }) {
  const session = await currentSession().catch(() => null);
  if (!session?.user) {
    return (
      <main id="content" className="flex min-h-dvh flex-col bg-background">
        {children}
      </main>
    );
  }
  const brand = await currentBrand();
  let admin = false;
  let accounts: ShellAccount[] = [];
  let canEdit = false;
  let canAnalytics = true;
  let skillsEnabled = true;
  let nav: ReturnType<typeof resolveShellNav> | undefined;
  let lastSlug: string | null = null;
  let collapsed = false;
  let backHref = "/sites";
  let avatarSrc: string | null = null;
  if (process.env.NEXT_PHASE !== "phase-production-build") {
    try {
      const config = loadConfig();
      skillsEnabled = config.FLAGSTAGE_SKILLS_ENABLED;
      const avatar = await database()
        .select({ key: userTable.avatarKey })
        .from(userTable)
        .where(eq(userTable.id, session.user.id))
        .limit(1);
      if (avatar[0]?.key) avatarSrc = `/profile/avatar?v=${avatarVersion(avatar[0].key)}`;
      const grants = await loadGrants(database(), session.user.id);
      const principal = {
        id: session.user.id,
        orgRole: grants.orgRole,
        disabled: grants.disabled,
        memberships: grants.memberships,
        siteGrants: grants.siteGrants
      };
      admin = can(principal, "org.manage");
      let visible: Awaited<ReturnType<typeof visibleAccounts>> = [];
      if (!grants.disabled) {
        visible = (await visibleAccounts(principal)).sort((left, right) =>
          left.name.localeCompare(right.name)
        );
      }
      if (visible.length > 0) await failStalePublishRuns(database()).catch(() => 0);
      const owned =
        visible.length === 0
          ? []
          : await database()
              .select()
              .from(site)
              .where(
                inArray(
                  site.accountId,
                  visible.map((row) => row.id)
                )
              );
      accounts = visible.map((row) => ({
        id: row.id,
        slug: row.slug,
        name: row.name,
        canRead: can(principal, "account.read", { accountId: row.id }),
        sites: owned
          .filter(
            (entry) =>
              entry.accountId === row.id &&
              can(principal, "site.read", { accountId: row.id, siteId: entry.id })
          )
          .map((entry) => ({ id: entry.id, name: entry.name }))
          .sort((left, right) => left.name.localeCompare(right.name))
      }));
      const jar = await cookies();
      lastSlug = jar.get(ACCOUNT_COOKIE)?.value ?? null;
      collapsed = jar.get(SIDEBAR_COOKIE)?.value === "collapsed";
      const pathname = (await headers()).get("x-pathname") ?? "";
      const fromPath = pathname.match(/^\/a\/([^/]+)/)?.[1];
      const current =
        visible.find((item) => item.slug === fromPath) ??
        visible.find((item) => item.slug === lastSlug) ??
        (visible.length === 1 ? visible[0] : undefined);
      if (current) {
        const siteId = pathname.match(/^\/a\/[^/]+\/sites\/([^/]+)/)?.[1];
        nav = resolveShellNav(
          config.product?.shellNav,
          siteId ? { accountSlug: current.slug, siteId } : undefined
        );
        canEdit = siteId ? can(principal, "site.edit", { accountId: current.id, siteId }) : false;
        canAnalytics = siteId
          ? can(principal, "analytics.read", { accountId: current.id, siteId })
          : false;
      }
      if (admin) {
        const backAccount = visible.find((item) => item.slug === lastSlug) ?? visible[0];
        if (backAccount) backHref = await accountHome(principal, backAccount);
      }
    } catch {
      admin = false;
    }
  }
  const person = session.user.name || session.user.email || "";
  return (
    <AppShell
      name={brand.name}
      logoSrc={brand.logoUrl}
      mark={brand.mark}
      showName={brand.showName}
      person={person}
      email={session.user.email ?? undefined}
      avatarSrc={avatarSrc}
      admin={admin}
      accounts={accounts}
      canEdit={canEdit}
      canAnalytics={canAnalytics}
      skillsEnabled={skillsEnabled}
      nav={nav}
      lastSlug={lastSlug}
      collapsed={collapsed}
      backHref={backHref}
      signOut={signOut}
    >
      {children}
    </AppShell>
  );
}
