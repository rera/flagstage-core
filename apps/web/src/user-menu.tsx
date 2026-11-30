"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

import { cn } from "@flagstage/ui";

import { NavIcon } from "./nav-icon";

export type UserMenuLink = { href: string; label: string };

export function initials(person: string) {
  const parts = person.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0] ?? "";
  const last = parts.length > 1 ? (parts[parts.length - 1] ?? "") : "";
  const letters = last ? `${first[0] ?? ""}${last[0] ?? ""}` : first.slice(0, 2);
  return letters.toUpperCase();
}

const itemClass =
  "flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm font-medium text-foreground hover:bg-muted focus-visible:bg-muted focus-visible:outline-none";

/**
 * The signed-in user as one button that opens a menu (the ARIA menu button pattern).
 * `links` holds the account pages for the person, such as a profile or security page; the menu
 * always ends with Sign out. Arrow keys move, Home and End jump, Escape closes and returns focus
 * to the button, and Tab leaves the menu.
 */
export function UserMenu({
  person,
  avatarSrc,
  email,
  links = [],
  signOut,
  rail = false
}: {
  person: string;
  avatarSrc?: string | null;
  email?: string;
  links?: UserMenuLink[];
  signOut: (formData: FormData) => Promise<void>;
  rail?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const focusOnOpen = useRef<"first" | "last">("first");
  const id = useId();
  const menuId = `${id}-menu`;

  function items() {
    return Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
  }

  function show(which: "first" | "last") {
    focusOnOpen.current = which;
    setOpen(true);
  }

  function close(returnFocus: boolean) {
    setOpen(false);
    if (returnFocus) button.current?.focus();
  }

  useEffect(() => {
    if (!open) return;
    const list = items();
    (focusOnOpen.current === "last" ? list[list.length - 1] : list[0])?.focus();
    function outside(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  function onButtonKey(event: KeyboardEvent) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      show("first");
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      show("last");
    }
  }

  function onMenuKey(event: KeyboardEvent) {
    const list = items();
    const index = list.indexOf(document.activeElement as HTMLElement);
    const move = (next: number) => {
      event.preventDefault();
      list[(next + list.length) % list.length]?.focus();
    };
    if (event.key === "ArrowDown") move(index + 1);
    else if (event.key === "ArrowUp") move(index - 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(list.length - 1);
    else if (event.key === "Escape") {
      event.preventDefault();
      close(true);
    } else if (event.key === "Tab") setOpen(false);
  }

  return (
    <div ref={root} className="relative">
      <button
        ref={button}
        type="button"
        id={`${id}-button`}
        data-testid="user-menu"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title={rail ? person : undefined}
        onClick={() => (open ? close(false) : show("first"))}
        onKeyDown={onButtonKey}
        className={cn(
          "flex w-full items-center gap-2.5 rounded-[10px] px-2 py-1.5 text-left hover:bg-muted",
          rail && "md:justify-center md:px-0"
        )}
      >
        {avatarSrc ? (
          <img
            src={avatarSrc}
            alt=""
            className="size-8 shrink-0 rounded-full border border-border object-cover"
          />
        ) : (
          <span
            aria-hidden
            className="grid size-8 shrink-0 place-items-center rounded-full border border-border bg-muted text-xs font-semibold"
          >
            {initials(person)}
          </span>
        )}
        <span className={cn("min-w-0 flex-1 truncate text-sm font-semibold", rail && "md:sr-only")}>
          {person}
        </span>
        <span className={cn("shrink-0 text-muted-foreground", rail && "md:hidden")}>
          <NavIcon name="chevrons" />
        </span>
      </button>
      {open ? (
        <div
          className={cn(
            "absolute bottom-full z-30 mb-2 rounded-xl border border-border bg-background p-1 shadow-[0_8px_24px_rgba(17,22,32,0.14)]",
            rail ? "left-0 w-60" : "right-0 left-0"
          )}
        >
          {email ? (
            <p className="truncate px-3 pt-2 pb-1.5 text-xs text-muted-foreground" title={email}>
              {email}
            </p>
          ) : null}
          <div
            ref={menu}
            id={menuId}
            role="menu"
            tabIndex={-1}
            aria-label="Account menu"
            onKeyDown={onMenuKey}
          >
            {links.map((link) => (
              <a
                key={link.href}
                href={link.href}
                role="menuitem"
                tabIndex={-1}
                className={itemClass}
                onClick={() => setOpen(false)}
              >
                {link.label}
              </a>
            ))}
            {links.length > 0 ? <div role="separator" className="my-1 h-px bg-border" /> : null}
            <form action={signOut} role="none">
              <button type="submit" role="menuitem" tabIndex={-1} className={itemClass}>
                <NavIcon name="signout" />
                Sign out
              </button>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}
