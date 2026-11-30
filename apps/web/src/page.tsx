import type { ReactNode } from "react";

import { cn } from "@flagstage/ui";

/** The one content width. Every page in the shell, and the auth pages, sit inside it. */
export const PAGE_MAX_WIDTH = "max-w-[1280px]";

export function Page({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "mx-auto w-full space-y-6 px-4 py-6 sm:px-7 sm:py-7",
        PAGE_MAX_WIDTH,
        className
      )}
    >
      {children}
    </div>
  );
}
