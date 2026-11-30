"use client";

import { useEffect, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";

import { AppBrand, FlagstageMark, buttonVariants, cn } from "@flagstage/ui";

import { SIDEBAR_COOKIE } from "./account-cookie";
import { ownerChoicesAction } from "./actions";
import { ContextSwitcher, type SwitcherAccount } from "./context-switcher";
import { NavIcon } from "./nav-icon";
import { NewSiteDialog } from "./new-site-dialog";
import { UserMenu, type UserMenuLink } from "./user-menu";

/**
 * Pages for the signed-in person, listed in the user menu above Sign out. Add a link here when its
 * route exists (for example a profile page at /profile and a security page for the password);
 * nothing else in the shell needs to change.
 */
const userMenuLinks: UserMenuLink[] = [];

function active(pathname: string, href: string, exact = false) {
  if (exact) return pathname === href;
  return pathname === href || pathname.startsWith(`${href}/`);
}

function onSitePath(pathname: string, siteBase: string, suffix: string) {
  return pathname === `${siteBase}${suffix}` || pathname.startsWith(`${siteBase}${suffix}/`);
}

function siteCurrent(
  pathname: string,
  siteBase: string,
  link: { href: string; label: string; exact?: boolean }
) {
  if (
    link.label === "Settings" &&
    ["/settings", "/people", "/skills", "/domain"].some((suffix) =>
      onSitePath(pathname, siteBase, suffix)
    )
  ) {
    return true;
  }
  if (
    link.label === "Plugins" &&
    ["/plugins", "/forms"].some((suffix) => onSitePath(pathname, siteBase, suffix))
  ) {
    return true;
  }
  return active(pathname, link.href, Boolean(link.exact));
}

function rememberCollapsed(next: boolean) {
  document.cookie = `${SIDEBAR_COOKIE}=${next ? "collapsed" : "expanded"}; Path=/; Max-Age=31536000; SameSite=Lax`;
}

export type ShellSite = { id: string; name: string; status: string };
export type ShellAccount = SwitcherAccount;

function NavLink({
  href,
  label,
  icon,
  current,
  rail,
  onNavigate
}: {
  href: string;
  label: string;
  icon: string;
  current: boolean;
  rail: boolean;
  onNavigate: () => void;
}) {
  return (
    <a
      href={href}
      aria-current={current ? "page" : undefined}
      title={rail ? label : undefined}
      onClick={onNavigate}
      className={cn(
        "group relative flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground",
        rail && "md:justify-center md:px-0",
        current && "bg-[var(--primary-tint)] font-semibold text-foreground"
      )}
    >
      <span className={cn("shrink-0", current && "text-[var(--primary-text)]")}>
        <NavIcon name={icon} />
      </span>
      <span className={rail ? "md:sr-only" : undefined}>{label}</span>
      {rail ? (
        <span className="pointer-events-none absolute left-full top-1/2 z-20 ml-2 hidden -translate-y-1/2 rounded-md bg-[#111620] px-2 py-1 text-xs font-medium whitespace-nowrap text-white group-hover:md:block group-focus-visible:md:block">
          {label}
        </span>
      ) : null}
    </a>
  );
}

export function AppShell({
  name,
  logoSrc,
  person,
  email,
  admin,
  accounts,
  canEdit,
  canAnalytics = true,
  showAccountNav = true,
  lastSlug,
  collapsed: collapsedInitially,
  backHref,
  signOut,
  children
}: {
  name: string;
  logoSrc?: string | null;
  person: string;
  email?: string;
  admin: boolean;
  accounts: ShellAccount[];
  canEdit: boolean;
  canAnalytics?: boolean;
  showAccountNav?: boolean;
  lastSlug?: string | null;
  collapsed?: boolean;
  backHref?: string;
  signOut: (formData: FormData) => Promise<void>;
  children: ReactNode;
}) {
  const pathname = usePathname() ?? "";
  const adminMode = pathname === "/admin" || pathname.startsWith("/admin/");
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(Boolean(collapsedInitially));
  const [creating, setCreating] = useState<{
    account: ShellAccount;
    people: Array<{ id: string; name: string; email: string }>;
  } | null>(null);
  const builder = /^\/(?:a\/[^/]+\/)?sites\/[^/]+\/edit/.test(pathname);
  useEffect(() => {
    const root = document.documentElement;
    if (!open) {
      root.classList.remove("nav-open");
      return;
    }
    root.classList.add("nav-open");
    return () => root.classList.remove("nav-open");
  }, [open]);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "b") return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.closest("input, textarea, select, [contenteditable='true']")
      ) {
        return;
      }
      event.preventDefault();
      setCollapsed((value) => {
        rememberCollapsed(!value);
        return !value;
      });
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  if (builder) {
    return (
      <main id="content" className="min-h-dvh bg-background">
        {children}
      </main>
    );
  }
  const fromPath = pathname.match(/^\/a\/([^/]+)/)?.[1];
  const current =
    accounts.find((item) => item.slug === fromPath) ??
    accounts.find((item) => item.slug === lastSlug) ??
    (accounts.length === 1 ? accounts[0] : undefined);
  const siteId = pathname.match(/^\/a\/[^/]+\/sites\/([^/]+)/)?.[1];
  const currentSite = current?.sites.find((item) => item.id === siteId);
  const accountLinks =
    current && showAccountNav
      ? [
          { href: `/a/${current.slug}/sites`, label: "All sites", icon: "sites", exact: true },
          { href: `/a/${current.slug}/people`, label: "People", icon: "people" },
          { href: `/a/${current.slug}/skills`, label: "Skills", icon: "skills" },
          { href: `/a/${current.slug}/usage`, label: "Usage", icon: "usage" }
        ]
      : [];
  const anyCreate = accounts.some((item) => item.canCreate);
  const interactive =
    accounts.length > 0 &&
    (admin || accounts.length >= 2 || anyCreate || (current ? current.sites.length >= 2 : false));
  const home = adminMode
    ? "/admin/accounts"
    : current
      ? `/a/${current.slug}`
      : admin
        ? "/admin/accounts"
        : "/sites";
  const siteBase = current && currentSite ? `/a/${current.slug}/sites/${currentSite.id}` : "";
  const siteLinks = currentSite
    ? [
        { href: siteBase, label: "Overview", icon: "overview", exact: true },
        { href: `${siteBase}/plugins`, label: "Plugins", icon: "plugins" },
        ...(canAnalytics
          ? [{ href: `${siteBase}/analytics`, label: "Analytics", icon: "analytics" }]
          : []),
        { href: `${siteBase}/schedule`, label: "Schedule", icon: "scheduled" },
        { href: `${siteBase}/settings`, label: "Settings", icon: "settings" }
      ]
    : [];
  const adminLinks = [
    { href: "/admin/accounts", label: "Accounts", icon: "accounts" },
    { href: "/admin/sites", label: "Sites", icon: "sites" },
    { href: "/admin", label: "People", icon: "people", exact: true },
    { href: "/admin/usage", label: "Usage", icon: "usage" },
    { href: "/admin/settings", label: "Settings", icon: "settings" }
  ];
  const rail = collapsed && !open;
  const close = () => setOpen(false);
  const siteLabel = currentSite?.name ?? (current ? "All sites" : "");
  async function startNewSite(account: ShellAccount) {
    close();
    const people = await ownerChoicesAction(account.id).catch(() => []);
    setCreating({ account, people });
  }
  return (
    <div className="flex min-h-dvh bg-[var(--wash)]">
      {open ? (
        <button
          type="button"
          className="fixed inset-0 z-overlay h-dvh w-full md:hidden"
          aria-label="Close menu"
          onClick={() => setOpen(false)}
        />
      ) : null}
      <aside
        data-collapsed={collapsed ? "true" : "false"}
        className={cn(
          "fixed inset-y-0 left-0 z-overlay flex h-dvh max-h-dvh w-[216px] max-w-[216px] shrink-0 flex-col border-r border-border bg-background md:sticky md:top-0 md:max-h-dvh",
          open ? "flex" : "hidden md:flex",
          collapsed ? "md:w-16 md:max-w-16" : "md:w-[216px]"
        )}
      >
        <div className={cn("px-4 pt-5 pb-2", rail && "md:px-2")}>
          {rail ? (
            <a href={home} aria-label={name} className="hidden justify-center rounded-md md:flex">
              {logoSrc ? (
                <img
                  src={logoSrc}
                  alt=""
                  className="block h-auto max-h-9 w-auto max-w-9 object-contain"
                />
              ) : (
                <span className="grid size-9 place-items-center overflow-hidden rounded-[9px] bg-[#111620]">
                  <FlagstageMark className="size-9" />
                </span>
              )}
            </a>
          ) : null}
          <div className={rail ? "md:hidden" : undefined}>
            <AppBrand name={name} logoSrc={logoSrc} href={home} />
          </div>
        </div>
        <div className={cn("px-3 pb-2", rail && "md:hidden")}>
          {adminMode ? (
            <div className="px-1 py-1.5">
              <p className="truncate text-sm font-semibold">Platform admin</p>
              <a
                href={backHref || "/sites"}
                onClick={close}
                className="mt-0.5 inline-block text-[13px] font-medium text-[var(--primary-text)] hover:underline"
              >
                Back to sites
              </a>
            </div>
          ) : interactive ? (
            <ContextSwitcher
              accounts={accounts}
              accountId={current?.id}
              siteId={currentSite?.id}
              accountLinks={currentSite ? accountLinks : undefined}
              onNavigate={close}
              onNewSite={(account) => void startNewSite(account)}
            />
          ) : current ? (
            <div className="rounded-[10px] border border-border px-3 py-2 leading-tight">
              <p className="truncate text-xs text-muted-foreground">{current.name}</p>
              <p className="mt-0.5 truncate text-sm font-semibold">{siteLabel}</p>
            </div>
          ) : null}
        </div>
        <div className="mt-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3 pb-3">
          {!adminMode && currentSite && canEdit ? (
            <a
              href={`${siteBase}/edit`}
              onClick={close}
              title={rail ? "Make changes" : undefined}
              className={cn(buttonVariants(), "group relative w-full", rail && "md:w-9 md:px-0")}
            >
              <NavIcon name="changes" />
              <span className={rail ? "md:sr-only" : undefined}>Make changes</span>
            </a>
          ) : null}
          {!adminMode && siteLinks.length > 0 ? (
            <nav className="flex flex-col gap-0.5" aria-label="Site">
              {siteLinks.map((link) => (
                <NavLink
                  key={link.href}
                  href={link.href}
                  label={link.label}
                  icon={link.icon}
                  current={siteCurrent(pathname, siteBase, link)}
                  rail={rail}
                  onNavigate={close}
                />
              ))}
            </nav>
          ) : null}
          {!adminMode && !currentSite && accountLinks.length > 0 ? (
            <div>
              <p
                className={cn(
                  "px-3 pb-1 text-[10px] font-medium tracking-[0.08em] text-muted-foreground",
                  rail && "md:sr-only"
                )}
              >
                ACCOUNT
              </p>
              <nav className="flex flex-col gap-0.5" aria-label="Account">
                {accountLinks.map((link) => (
                  <NavLink
                    key={link.href}
                    href={link.href}
                    label={link.label}
                    icon={link.icon}
                    current={active(pathname, link.href, link.exact)}
                    rail={rail}
                    onNavigate={close}
                  />
                ))}
              </nav>
            </div>
          ) : null}
          {admin ? (
            <nav
              className={cn("flex flex-col gap-0.5", !adminMode && "border-t border-border pt-3")}
              aria-label="Admin"
            >
              {adminMode ? (
                adminLinks.map((link) => (
                  <NavLink
                    key={link.href}
                    href={link.href}
                    label={link.label}
                    icon={link.icon}
                    current={active(pathname, link.href, link.exact)}
                    rail={rail}
                    onNavigate={close}
                  />
                ))
              ) : (
                <NavLink
                  href="/admin/accounts"
                  label="Platform admin"
                  icon="platform"
                  current={false}
                  rail={rail}
                  onNavigate={close}
                />
              )}
            </nav>
          ) : null}
          <button
            type="button"
            className={cn(
              "mt-auto hidden items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground md:flex",
              rail && "md:justify-center md:px-0"
            )}
            aria-pressed={collapsed}
            aria-keyshortcuts="Control+B Meta+B"
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            onClick={() => {
              setCollapsed((value) => {
                rememberCollapsed(!value);
                return !value;
              });
            }}
          >
            <NavIcon name={collapsed ? "expand" : "collapse"} />
            <span className={rail ? "md:sr-only" : undefined}>
              {collapsed ? "Expand" : "Collapse"}
            </span>
          </button>
        </div>
        <div className="mt-auto border-t border-border p-3">
          <UserMenu
            name={person || name}
            email={email}
            links={userMenuLinks}
            signOut={signOut}
            rail={rail}
          />
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center gap-2 border-b border-border bg-background px-4 md:hidden">
          <button
            type="button"
            className="h-8 shrink-0 rounded-md border border-border px-2.5 text-sm"
            aria-expanded={open}
            aria-label="Menu"
            onClick={() => setOpen((value) => !value)}
          >
            Menu
          </button>
          <a href={home} aria-label={name} className="shrink-0">
            {logoSrc ? (
              <img
                src={logoSrc}
                alt=""
                className="block h-auto max-h-8 w-auto max-w-[120px] object-contain"
              />
            ) : (
              <span className="grid size-8 place-items-center overflow-hidden rounded-lg bg-[#111620]">
                <FlagstageMark className="size-8" />
              </span>
            )}
          </a>
          <span className="min-w-0 truncate text-sm font-semibold">
            {adminMode
              ? "Platform admin"
              : current
                ? `${accounts.length >= 2 || admin ? `${current.name} › ` : ""}${siteLabel}`
                : name}
          </span>
        </header>
        <main id="content" className="flex min-h-0 flex-1 flex-col">
          {children}
        </main>
      </div>
      {creating ? (
        <NewSiteDialog
          key={creating.account.id}
          accounts={[{ id: creating.account.id, name: creating.account.name }]}
          people={creating.people}
          autoOpen
          hideTrigger
          onClose={() => setCreating(null)}
        />
      ) : null}
    </div>
  );
}
