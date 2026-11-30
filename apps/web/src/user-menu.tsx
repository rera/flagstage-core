"use client";

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";

import { cn } from "@flagstage/ui";

import { Avatar } from "./avatar";

const itemClass =
  "flex w-full items-center rounded-md px-3 py-2 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none";

/** The signed-in person at the foot of the sidebar. Opens Profile, Security, and Sign out. */
export function UserMenu({
  person,
  avatarSrc,
  rail,
  signOut
}: {
  person: string;
  avatarSrc?: string | null;
  rail: boolean;
  signOut: (formData: FormData) => Promise<void>;
}) {
  const [open, setOpen] = useState<false | "first" | "last">(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const items = () =>
    Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
  useEffect(() => {
    if (!open) return;
    const list = items();
    (open === "last" ? list[list.length - 1] : list[0])?.focus();
    function onPointer(event: MouseEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    }
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  function onTriggerKey(event: ReactKeyboardEvent) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    setOpen(event.key === "ArrowUp" ? "last" : "first");
  }
  function onMenuKey(event: ReactKeyboardEvent) {
    if (event.key === "Tab") {
      // The items are out of the tab order, so Tab carries on from the trigger.
      trigger.current?.focus();
      setOpen(false);
      return;
    }
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLElement);
    const next =
      event.key === "ArrowDown"
        ? (at + 1) % list.length
        : event.key === "ArrowUp"
          ? (at - 1 + list.length) % list.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? list.length - 1
              : null;
    if (next === null) return;
    event.preventDefault();
    list[next]?.focus();
  }
  return (
    <div ref={root} className={cn("relative min-w-0 flex-1", rail && "md:flex-none")}>
      <button
        ref={trigger}
        type="button"
        data-testid="user-menu"
        aria-haspopup="menu"
        aria-expanded={Boolean(open)}
        title={person}
        onClick={() => setOpen((value) => (value ? false : "first"))}
        onKeyDown={onTriggerKey}
        className="flex w-full min-w-0 items-center gap-2 rounded-[10px] p-1 text-left hover:bg-background"
      >
        <Avatar person={person} src={avatarSrc} className="size-9" />
        <span className={cn("min-w-0 flex-1 truncate text-sm font-medium", rail && "md:sr-only")}>
          {person}
        </span>
      </button>
      {open ? (
        <div
          ref={menu}
          role="menu"
          tabIndex={-1}
          aria-label="Account menu"
          onKeyDown={onMenuKey}
          className={cn(
            "absolute bottom-full left-0 z-20 mb-2 w-56 rounded-lg border border-border bg-card p-1 shadow-md",
            rail && "md:bottom-0 md:left-full md:mb-0 md:ml-2"
          )}
        >
          <a
            role="menuitem"
            tabIndex={-1}
            href="/profile"
            className={itemClass}
            onClick={() => setOpen(false)}
          >
            Profile
          </a>
          <a
            role="menuitem"
            tabIndex={-1}
            href="/profile#security"
            className={itemClass}
            onClick={() => setOpen(false)}
          >
            Security
          </a>
          <form action={signOut}>
            <button type="submit" role="menuitem" tabIndex={-1} className={itemClass}>
              Sign out
            </button>
          </form>
        </div>
      ) : null}
    </div>
  );
}
