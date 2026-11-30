"use client";

import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

import { cn } from "@flagstage/ui";

export function ModalDialog({
  dialogRef,
  children,
  cardClassName,
  wide = false,
  open = false,
  onClose
}: {
  dialogRef: RefObject<HTMLDialogElement | null>;
  children: ReactNode;
  cardClassName?: string;
  /** A wider card for a dialog with a table in it. */
  wide?: boolean;
  /** Opens the dialog after it is mounted. Closed dialogs stay unchanged. */
  open?: boolean;
  /** Called when the dialog closes, whether by Escape or by a button. */
  onClose?: () => void;
}) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (!mounted || !open) return;
    const dialog = dialogRef.current;
    if (!dialog || dialog.open) return;
    dialog.showModal();
    const focusInitial = () => dialog.querySelector<HTMLElement>("[data-initial-focus]")?.focus();
    focusInitial();
    requestAnimationFrame(focusInitial);
  }, [dialogRef, mounted, open]);
  if (!mounted) return null;
  return createPortal(
    <dialog ref={dialogRef} className="modal-surface" onClose={onClose}>
      <div
        className={cn(
          "w-full rounded-xl border border-border bg-background p-6 text-foreground shadow-lg",
          wide ? "max-w-3xl" : "max-w-md",
          cardClassName
        )}
      >
        {children}
      </div>
    </dialog>,
    document.body
  );
}
