import type { ReactNode } from "react";

/**
 * The one page header: a title, an optional description and at most one primary action on the
 * right. `level` only sets the heading element for sections nested under a page title.
 */
export function PageHeader({
  title,
  description,
  actions,
  level = 1,
  children
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  level?: 1 | 2;
  /** Meta that belongs to the title, such as a status badge. */
  children?: ReactNode;
}) {
  const Heading = level === 2 ? "h2" : "h1";
  return (
    <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <Heading
            className={
              level === 2
                ? "text-lg font-semibold tracking-tight text-balance"
                : "text-[22px] leading-tight font-semibold tracking-tight text-balance"
            }
          >
            {title}
          </Heading>
          {children}
        </div>
        {description ? (
          <p className="max-w-3xl text-sm leading-relaxed text-pretty text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}
