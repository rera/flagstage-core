import type { CSSProperties, ReactNode } from "react";

import { cn } from "./cn";

/**
 * A titled block on the page: a small heading, an optional action on its right, and a body.
 * `flush` drops the body padding for a list or table that runs edge to edge.
 */
export function Panel({
  title,
  description,
  action,
  children,
  flush = false,
  className,
  ...rest
}: {
  title?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
  flush?: boolean;
  className?: string;
} & Omit<React.HTMLAttributes<HTMLElement>, "title">) {
  return (
    <section
      className={cn("rounded-[10px] border border-border bg-card shadow-sm", className)}
      {...rest}
    >
      {title || action ? (
        <header className="flex items-start justify-between gap-3 px-4 pt-4">
          <div className="min-w-0">
            {title ? <h2 className="text-sm font-semibold">{title}</h2> : null}
            {description ? (
              <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{description}</p>
            ) : null}
          </div>
          {action ? <div className="shrink-0 text-sm">{action}</div> : null}
        </header>
      ) : null}
      {children ? (
        <div
          className={cn(
            flush
              ? title || action
                ? "mt-3 overflow-hidden rounded-b-[10px]"
                : "overflow-hidden rounded-[10px]"
              : "px-4 pt-3 pb-4"
          )}
        >
          {children}
        </div>
      ) : null}
    </section>
  );
}

/** Rows divided by a hairline, for use inside a flush `Panel`. */
export function Rows({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <ul className={cn("divide-y divide-border border-t border-border text-sm", className)}>
      {children}
    </ul>
  );
}

export function Row({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <li className={cn("flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5", className)}>
      {children}
    </li>
  );
}

/**
 * A compact row of figures in one card, such as pages, sections and page types. Below the `sm`
 * breakpoint the figures stack in one column with a hairline between them.
 */
export function StatRow({
  items,
  className
}: {
  items: Array<{ label: string; value: ReactNode; hint?: ReactNode }>;
  className?: string;
}) {
  return (
    <dl
      className={cn(
        "grid grid-cols-1 divide-y divide-border rounded-[10px] border border-border bg-card shadow-sm sm:[grid-template-columns:repeat(var(--stat-columns),minmax(0,1fr))] sm:divide-x sm:divide-y-0",
        className
      )}
      style={{ "--stat-columns": items.length } as CSSProperties}
    >
      {items.map((item) => (
        <div key={item.label} className="px-4 py-3">
          <dt className="text-xs font-medium text-muted-foreground">{item.label}</dt>
          <dd className="mt-0.5 text-xl font-semibold tracking-tight tabular-nums">{item.value}</dd>
          {item.hint ? <p className="text-xs text-muted-foreground">{item.hint}</p> : null}
        </div>
      ))}
    </dl>
  );
}

/**
 * A settings block in the GitHub style: what it is on the left, the form in a card on the right.
 * It stacks on narrow screens.
 */
export function SettingsSection({
  title,
  description,
  children,
  className,
  id
}: {
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section
      id={id}
      className={cn(
        "grid scroll-mt-6 gap-3 lg:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] lg:gap-8",
        className
      )}
    >
      <div>
        <h2 className="text-sm font-semibold">{title}</h2>
        {description ? (
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{description}</p>
        ) : null}
      </div>
      <div className="min-w-0 rounded-[10px] border border-border bg-card p-4 shadow-sm">
        <div className="max-w-xl space-y-4">{children}</div>
      </div>
    </section>
  );
}
