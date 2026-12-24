"use client";

import { useEffect, useId, useRef, useState } from "react";

import { cn } from "@flagstage/ui";

import { NavIcon } from "./nav-icon";
import { NewAccountDialog } from "./new-account-dialog";

export type SwitcherAccount = { id: string; slug: string; name: string };

const rowClass =
  "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-muted focus-visible:bg-muted";

export function ContextSwitcher({
  accounts,
  accountId,
  admin,
  onNavigate
}: {
  accounts: SwitcherAccount[];
  accountId?: string;
  admin: boolean;
  onNavigate: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const first = useRef<HTMLAnchorElement>(null);
  const create = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const current = accounts.find((item) => item.id === accountId);

  useEffect(() => {
    if (!open) return;
    (first.current ?? create.current)?.focus({ preventScroll: true });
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

  if (!admin && accounts.length < 2) {
    return current ? (
      <p
        title={current.name}
        className="truncate px-3 py-2 text-sm font-medium text-muted-foreground"
      >
        {current.name}
      </p>
    ) : null;
  }

  return (
    <div
      ref={root}
      className="relative"
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (open && next instanceof Node && !root.current?.contains(next)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen(!open)}
        className={cn(
          "flex w-full items-center gap-2 rounded-[10px] border border-border bg-background py-2 pr-2.5 pl-3 text-left hover:bg-muted",
          open && "border-ring"
        )}
      >
        <span className="block min-w-0 flex-1 leading-tight">
          <span className="block text-xs text-muted-foreground">
            <span className="sr-only">Switch </span>Account
          </span>
          <span title={current?.name} className="block truncate text-sm font-semibold">
            {current?.name ?? "Choose an account"}
          </span>
        </span>
        <NavIcon name="chevrons" />
      </button>
      {open ? (
        <div
          id={panelId}
          role="group"
          aria-label="Accounts"
          className="absolute top-full left-0 z-30 mt-1.5 max-h-[min(26rem,calc(100dvh-9rem))] w-full overflow-y-auto rounded-xl border border-border bg-background p-1.5 shadow-lg"
        >
          <p className="px-2.5 py-1 text-xs font-semibold text-muted-foreground">Accounts</p>
          {accounts.map((account, index) => (
            <a
              key={account.id}
              ref={index === 0 ? first : undefined}
              href={`/a/${account.slug}`}
              aria-current={account.id === accountId ? "true" : undefined}
              onClick={onNavigate}
              className={cn(
                rowClass,
                account.id === accountId && "bg-[var(--primary-tint)] font-semibold"
              )}
            >
              <span className="min-w-0 flex-1 wrap-anywhere">{account.name}</span>
              {account.id === accountId ? <NavIcon name="check" /> : null}
            </a>
          ))}
          {admin ? (
            <div className="mt-1 border-t border-border pt-1">
              <button
                ref={create}
                type="button"
                className={cn(rowClass, "font-medium text-primary")}
                onClick={() => {
                  setOpen(false);
                  button.current?.focus();
                  setCreating(true);
                }}
              >
                <NavIcon name="plus" />
                New account
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
      {creating ? <NewAccountDialog onClose={() => setCreating(false)} /> : null}
    </div>
  );
}
