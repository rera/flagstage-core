"use client";

import { useEffect, useRef, useState } from "react";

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
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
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
  return (
    <div ref={root} className={cn("relative min-w-0 flex-1", rail && "md:flex-none")}>
      <button
        ref={trigger}
        type="button"
        data-testid="user-menu"
        aria-haspopup="menu"
        aria-expanded={open}
        title={person}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full min-w-0 items-center gap-2 rounded-[10px] p-1 text-left hover:bg-background"
      >
        <Avatar person={person} src={avatarSrc} className="size-9" />
        <span className={cn("min-w-0 flex-1 truncate text-sm font-medium", rail && "md:sr-only")}>
          {person}
        </span>
      </button>
      {open ? (
        <div
          role="menu"
          aria-label="Account menu"
          className={cn(
            "absolute bottom-full left-0 z-20 mb-2 w-56 rounded-lg border border-border bg-card p-1 shadow-md",
            rail && "md:bottom-0 md:left-full md:mb-0 md:ml-2"
          )}
        >
          <a role="menuitem" href="/profile" className={itemClass}>
            Profile
          </a>
          <a role="menuitem" href="/profile#security" className={itemClass}>
            Security
          </a>
          <form action={signOut}>
            <button type="submit" role="menuitem" className={itemClass}>
              Sign out
            </button>
          </form>
        </div>
      ) : null}
    </div>
  );
}
