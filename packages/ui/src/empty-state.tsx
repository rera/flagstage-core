import type { ReactNode } from "react";

import { cn } from "./cn";

/** One heading, one line, and at most one action. The page's primary action stays in its header. */
export function EmptyState({
  title,
  description,
  action,
  className
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "rounded-[10px] border border-border bg-card px-5 py-10 text-center shadow-sm",
        className
      )}
    >
      <h2 className="text-base font-semibold tracking-tight">{title}</h2>
      {description ? (
        <p className="mx-auto mt-1.5 max-w-prose text-sm leading-relaxed text-pretty text-muted-foreground">
          {description}
        </p>
      ) : null}
      {action ? <div className="mt-4 flex justify-center">{action}</div> : null}
    </div>
  );
}
