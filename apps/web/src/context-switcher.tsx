"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";

import { cn } from "@flagstage/ui";

import { NavIcon } from "./nav-icon";

export type SwitcherSite = { id: string; name: string; status: string };
export type SwitcherAccount = {
  id: string;
  slug: string;
  name: string;
  /** Whether the account's own pages, such as All sites, open for this person. */
  canRead: boolean;
  canCreate: boolean;
  sites: SwitcherSite[];
};

/**
 * The line under the account name: the site, or All sites where this person can open that page.
 * It is empty for someone who has no All sites page and is not on a site.
 */
export function scopeLabel(
  account: Pick<SwitcherAccount, "canRead"> | undefined,
  site: Pick<SwitcherSite, "name"> | undefined
) {
  if (site) return site.name;
  return account?.canRead ? "All sites" : "";
}

export function statusLabel(status: string) {
  if (status === "live") return "Live";
  if (status === "importing") return "Importing";
  if (status === "publishing") return "Publishing";
  if (status === "preview") return "Draft";
  if (status === "failed") return "Didn't finish";
  return status;
}

const rowClass =
  "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-muted focus-visible:bg-muted";

/**
 * One control for the account and the site. It shows where you are, and opens a list with each
 * account as a group: its All sites page, its sites, and New site where you can create one.
 */
export function ContextSwitcher({
  accounts,
  accountId,
  siteId,
  accountLinks,
  onNavigate,
  onNewSite
}: {
  accounts: SwitcherAccount[];
  accountId?: string;
  siteId?: string;
  /** The current account's own pages, offered here while the sidebar shows a site's pages. */
  accountLinks?: Array<{ href: string; label: string; icon: string }>;
  onNavigate: () => void;
  onNewSite: (account: SwitcherAccount) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const panelId = useId();
  const current = accounts.find((item) => item.id === accountId);
  const currentSite = current?.sites.find((item) => item.id === siteId);

  useEffect(() => {
    if (!open) return;
    search.current?.focus();
    function outside(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    function key(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key);
    };
  }, [open]);

  const needle = query.trim().toLowerCase();
  const groups = useMemo(
    () =>
      accounts
        .map((item) => {
          const accountMatch = !needle || item.name.toLowerCase().includes(needle);
          const sites = accountMatch
            ? item.sites
            : item.sites.filter((entry) => entry.name.toLowerCase().includes(needle));
          return { account: item, show: accountMatch || sites.length > 0, sites };
        })
        .filter((group) => group.show),
    [accounts, needle]
  );

  const accountLabel = current?.name ?? "Choose an account";
  const siteLabel = scopeLabel(current, currentSite);
  return (
    <div
      ref={root}
      className="relative"
      onBlur={(event) => {
        // Focus that moves to another control outside the switcher, such as on Tab, closes it so it
        // never sits over content that now has focus. A null target is a click or a window change.
        const next = event.relatedTarget;
        if (open && next instanceof Node && !root.current?.contains(next)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => {
          setQuery("");
          setOpen((value) => !value);
        }}
        className={cn(
          "flex w-full items-center gap-2 rounded-[10px] border border-border bg-background py-2 pr-2.5 pl-3 text-left hover:bg-muted",
          open && "border-ring"
        )}
      >
        <span className="block min-w-0 flex-1 leading-tight">
          <span className="sr-only">Switch account or site: </span>
          <span className="block truncate text-xs text-muted-foreground">{accountLabel}</span>
          {siteLabel ? (
            <span className="mt-0.5 block truncate text-sm font-semibold">{siteLabel}</span>
          ) : null}
        </span>
        <span className="shrink-0 text-muted-foreground">
          <NavIcon name="chevrons" />
        </span>
      </button>
      {open ? (
        <div
          id={panelId}
          role="group"
          aria-label="Accounts and sites"
          className="absolute top-full left-0 z-30 mt-1.5 flex max-h-[min(34rem,calc(100dvh-8rem))] w-[min(20rem,calc(100vw-2rem))] flex-col rounded-xl border border-border bg-background shadow-[0_8px_24px_rgba(17,22,32,0.14)]"
        >
          <div className="border-b border-border p-2.5">
            <input
              ref={search}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Find an account or site"
              aria-label="Find an account or site"
              className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
            />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto py-1">
            {groups.length === 0 ? (
              <p className="px-4 py-3 text-sm text-muted-foreground">Nothing matches.</p>
            ) : null}
            {groups.map(({ account, sites }, index) => (
              <section
                key={account.id}
                aria-labelledby={`${panelId}-${account.id}`}
                className={cn("px-1.5 py-1", index > 0 && "border-t border-border")}
              >
                <p
                  id={`${panelId}-${account.id}`}
                  className="truncate px-2.5 pt-1.5 pb-1 text-xs font-semibold text-muted-foreground"
                >
                  {account.name}
                </p>
                {account.id === accountId && accountLinks && accountLinks.length > 0 ? (
                  <nav aria-label="Account" className="pb-1">
                    <ul>
                      {accountLinks.map((link) => (
                        <li key={link.href}>
                          <a href={link.href} onClick={onNavigate} className={rowClass}>
                            <span className="shrink-0 text-muted-foreground">
                              <NavIcon name={link.icon} />
                            </span>
                            <span className="min-w-0 flex-1 truncate">{link.label}</span>
                          </a>
                        </li>
                      ))}
                    </ul>
                  </nav>
                ) : null}
                <ul>
                  {!account.canRead ||
                  (account.id === accountId && accountLinks && accountLinks.length > 0) ? null : (
                    <li>
                      <a
                        href={`/a/${account.slug}/sites`}
                        onClick={onNavigate}
                        aria-current={account.id === accountId && !siteId ? "page" : undefined}
                        className={cn(
                          rowClass,
                          account.id === accountId &&
                            !siteId &&
                            "bg-[var(--primary-tint)] font-semibold"
                        )}
                      >
                        <span className="shrink-0 text-muted-foreground">
                          <NavIcon name="sites" />
                        </span>
                        <span className="min-w-0 flex-1 truncate">All sites</span>
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {account.sites.length}
                        </span>
                      </a>
                    </li>
                  )}
                  {sites.map((entry) => {
                    const here = account.id === accountId && entry.id === siteId;
                    return (
                      <li key={entry.id}>
                        <a
                          href={`/a/${account.slug}/sites/${entry.id}`}
                          onClick={onNavigate}
                          aria-current={here ? "page" : undefined}
                          className={cn(rowClass, here && "bg-[var(--primary-tint)] font-semibold")}
                        >
                          <span aria-hidden className="grid size-4 shrink-0 place-items-center">
                            <span
                              className={cn(
                                "size-[7px] rounded-full border-[1.5px]",
                                entry.status === "live"
                                  ? "border-success bg-success"
                                  : "border-muted-foreground"
                              )}
                            />
                          </span>
                          <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                          <span className="shrink-0 text-xs text-muted-foreground">
                            {statusLabel(entry.status)}
                          </span>
                        </a>
                      </li>
                    );
                  })}
                  {account.canCreate ? (
                    <li>
                      <button
                        type="button"
                        onClick={() => {
                          setOpen(false);
                          // The dialog hands focus back to whatever had it when it opened, and
                          // this row is about to unmount.
                          button.current?.focus();
                          onNewSite(account);
                        }}
                        className={cn(rowClass, "font-medium text-primary")}
                      >
                        <NavIcon name="plus" />
                        <span className="min-w-0 flex-1 truncate">New site</span>
                        <span className="sr-only">in {account.name}</span>
                      </button>
                    </li>
                  ) : null}
                </ul>
              </section>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
