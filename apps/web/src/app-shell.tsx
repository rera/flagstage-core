"use client";

import { useEffect, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";

import type { resolveShellNav } from "@flagstage/config";
import { BrandMark, buttonVariants, cn, type BrandMarkKind } from "@flagstage/ui";

import { SIDEBAR_COOKIE } from "./account-cookie";
import { ContextSwitcher, type SwitcherAccount } from "./context-switcher";
import { NavIcon } from "./nav-icon";
import { SidebarBrand } from "./sidebar-brand";
import { UserMenu, type UserMenuLink } from "./user-menu";

/** Pages for the signed-in person, listed in the user menu above Sign out. */
const userMenuLinks: UserMenuLink[] = [
  { href: "/profile", label: "Profile" },
  { href: "/profile#security", label: "Security" }
];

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
    link.href === `${siteBase}/settings` &&
    ["/settings", "/people", "/skills", "/domain"].some((suffix) =>
      onSitePath(pathname, siteBase, suffix)
    )
  ) {
    return true;
  }
  if (
    link.href === `${siteBase}/plugins` &&
    ["/plugins", "/forms"].some((suffix) => onSitePath(pathname, siteBase, suffix))
  ) {
    return true;
  }
  return active(pathname, link.href, Boolean(link.exact));
}

function rememberCollapsed(next: boolean) {
  document.cookie = `${SIDEBAR_COOKIE}=${next ? "collapsed" : "expanded"}; Path=/; Max-Age=31536000; SameSite=Lax`;
}

export type ShellSite = { id: string; name: string };
export type ShellAccount = SwitcherAccount & { canRead: boolean; sites: ShellSite[] };

function NavLink({
  href,
  label,
  icon = "link",
  current,
  rail,
  onNavigate
}: {
  href: string;
  label: string;
  icon?: string;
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
        "flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground",
        rail && "md:justify-center md:px-0",
        current && "bg-[var(--primary-tint)] font-semibold text-foreground"
      )}
    >
      <span className={cn("shrink-0", current && "text-primary")}>
        <NavIcon name={icon} />
      </span>
      <span className={rail ? "md:sr-only" : "min-w-0 wrap-anywhere"}>{label}</span>
    </a>
  );
}

export function AppShell({
  name,
  logoSrc,
  mark: markInitial,
  showName = true,
  person,
  avatarSrc,
  email,
  admin,
  accounts,
  canEdit,
  canAnalytics = true,
  skillsEnabled = true,
  nav,
  lastSlug,
  collapsed: collapsedInitially,
  backHref,
  signOut,
  children
}: {
  name: string;
  logoSrc?: string | null;
  mark?: BrandMarkKind;
  showName?: boolean;
  person: string;
  avatarSrc?: string | null;
  email?: string;
  admin: boolean;
  accounts: ShellAccount[];
  canEdit: boolean;
  canAnalytics?: boolean;
  skillsEnabled?: boolean;
  nav?: ReturnType<typeof resolveShellNav>;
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
  const accountLinks: Array<{ href: string; label: string; icon?: string; exact?: boolean }> =
    current
      ? [
          {
            href: nav?.sitesHref ?? `/a/${current.slug}/sites`,
            label: "All sites",
            icon: "sites",
            exact: true
          },
          ...(current.canRead
            ? [
                { href: `/a/${current.slug}/people`, label: "People", icon: "people" },
                ...(skillsEnabled
                  ? [{ href: `/a/${current.slug}/skills`, label: "Skills", icon: "skills" }]
                  : []),
                ...(admin
                  ? [{ href: `/a/${current.slug}/usage`, label: "Usage", icon: "usage" }]
                  : []),
                ...(nav?.extraAccountLinks ?? [])
              ]
            : [])
        ]
      : [];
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
        { href: `${siteBase}/settings`, label: "Settings", icon: "settings" },
        ...(nav?.extraSiteLinks ?? [])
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
  const mark: BrandMarkKind = logoSrc ? "logo" : (markInitial ?? "flagstage");
  const close = () => setOpen(false);
  const siteLabel = currentSite?.name ?? "All sites";
  // Navigation and page content scroll independently.
  return (
    <div className="flex h-dvh overflow-hidden bg-[var(--wash)]">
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
          "fixed inset-y-0 left-0 z-overlay flex h-dvh max-h-dvh w-[216px] max-w-full shrink-0 flex-col border-r border-border bg-background md:static",
          open ? "flex" : "hidden md:flex",
          rail ? "md:w-16 md:max-w-16" : "md:w-[216px]"
        )}
      >
        <div className={cn("px-4 pt-5 pb-3", rail && "md:px-2")}>
          <SidebarBrand
            href={home}
            name={name}
            logoSrc={logoSrc}
            mark={mark}
            showName={showName}
            rail={rail}
          />
        </div>
        <div className={cn("px-3 pb-2", rail && "md:hidden")}>
          {adminMode ? (
            <div className="px-1 py-1.5">
              <p className="truncate text-sm font-semibold">Platform admin</p>
              <a
                href={backHref || "/sites"}
                onClick={close}
                className="mt-0.5 inline-block text-[13px] font-medium text-primary hover:underline"
              >
                Back to sites
              </a>
            </div>
          ) : (
            <ContextSwitcher
              accounts={accounts}
              accountId={current?.id}
              admin={admin}
              onNavigate={close}
            />
          )}
        </div>
        <div className="mt-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3 pb-3">
          {!adminMode && accountLinks.length > 0 ? (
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
                {accountLinks.map((link, index) => (
                  <NavLink
                    key={`${index}-${link.href}`}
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
          {!adminMode && currentSite ? (
            <div className="border-t border-border pt-4">
              <p
                title={currentSite.name}
                className={cn(
                  "px-3 pb-1 text-[10px] font-medium uppercase tracking-[0.08em] text-muted-foreground wrap-anywhere",
                  rail && "md:sr-only"
                )}
              >
                {currentSite.name}
              </p>
              {canEdit ? (
                <a
                  href={`${siteBase}/edit`}
                  onClick={close}
                  title={rail ? "Make changes" : undefined}
                  className={cn(buttonVariants(), "mb-2 w-full", rail && "md:px-0")}
                >
                  <NavIcon name="changes" />
                  <span className={rail ? "md:sr-only" : undefined}>Make changes</span>
                </a>
              ) : null}

              <nav className="flex flex-col gap-0.5" aria-label="Site">
                {siteLinks.map((link, index) => (
                  <NavLink
                    key={`${index}-${link.href}`}
                    href={link.href}
                    label={link.label}
                    icon={link.icon}
                    current={siteCurrent(pathname, siteBase, link)}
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
            person={person || name}
            avatarSrc={avatarSrc}
            email={email}
            links={userMenuLinks}
            signOut={signOut}
            rail={rail}
          />
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border bg-background px-4 md:hidden">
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
            <BrandMark
              logoSrc={logoSrc}
              mark={mark}
              name={name}
              className="size-8 rounded-lg"
              logoClassName="max-h-8 max-w-[9rem]"
              markClassName="size-8"
            />
          </a>
          <span className="min-w-0 truncate text-sm font-semibold">
            {adminMode
              ? "Platform admin"
              : current
                ? [accounts.length >= 2 || admin ? current.name : "", siteLabel]
                    .filter(Boolean)
                    .join(" › ") || current.name
                : showName
                  ? name
                  : ""}
          </span>
        </header>
        <main id="content" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          {children}
        </main>
      </div>
    </div>
  );
}
