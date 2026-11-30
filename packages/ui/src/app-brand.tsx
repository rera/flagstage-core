import { cn } from "./cn";
import { FlagstageMark } from "./flagstage-mark";

export type BrandMarkKind = "logo" | "flagstage" | "name";

function initial(name: string) {
  return Array.from(name.trim())[0]?.toUpperCase() ?? "?";
}

/**
 * The product mark. A logo is held to the maximum height and width in
 * `logoClassName` and keeps its aspect ratio, so a wide wordmark and a square
 * mark both fit the same slot. Without a logo, `mark` picks the Flagstage mark,
 * or a neutral monogram tile of the product name. `className` sizes the tile.
 */
export function BrandMark({
  logoSrc,
  mark = "flagstage",
  name = "",
  className,
  logoClassName,
  markClassName,
  background = "bg-[#111620]"
}: {
  logoSrc?: string | null;
  mark?: BrandMarkKind;
  name?: string;
  className: string;
  logoClassName: string;
  markClassName: string;
  background?: string;
}) {
  if (logoSrc) {
    return (
      <img
        src={logoSrc}
        alt=""
        className={cn("block h-auto w-auto shrink-0 object-contain", logoClassName)}
      />
    );
  }
  if (mark === "name") {
    return (
      <span
        aria-hidden
        className={cn(
          "grid shrink-0 place-items-center bg-muted text-sm font-semibold text-foreground",
          className
        )}
      >
        {initial(name)}
      </span>
    );
  }
  return (
    <span className={cn("grid shrink-0 place-items-center overflow-hidden", background, className)}>
      <FlagstageMark className={markClassName} />
    </span>
  );
}

export function AppBrand({
  variant = "header",
  name = "Flagstage",
  surface,
  logoSrc,
  mark,
  showName = true,
  href = "/"
}: {
  variant?: "header" | "auth";
  name?: string;
  surface?: string;
  logoSrc?: string | null;
  mark?: BrandMarkKind;
  /** False shows the mark alone. The name stays as the link's accessible label. */
  showName?: boolean;
  href?: string;
}) {
  const kind = logoSrc ? "logo" : (mark ?? "flagstage");
  // Without a logo or the Flagstage mark, the name is the brand, so it always shows.
  const withName = showName || kind !== "logo";
  const tile =
    kind === "name" ? null : variant === "header" ? (
      <BrandMark
        logoSrc={logoSrc}
        mark={kind}
        name={name}
        className="size-9 rounded-[9px]"
        logoClassName="max-h-9 max-w-[11rem]"
        markClassName="size-9"
      />
    ) : (
      <BrandMark
        logoSrc={logoSrc}
        mark={kind}
        name={name}
        className="size-7 rounded-[6px]"
        logoClassName="max-h-10 max-w-[14rem]"
        markClassName="size-7"
      />
    );
  return (
    <a
      href={href}
      aria-label={name}
      className={cn(
        "inline-flex min-w-0 items-center gap-2.5 text-foreground",
        variant === "auth" && "flex-col gap-2"
      )}
    >
      {variant === "auth" ? (
        <span className="inline-flex max-w-full items-center gap-2.5">
          {tile}
          {withName ? (
            <span className="flex min-w-0 flex-col items-start leading-none">
              <span
                className={cn(
                  "truncate font-semibold tracking-tight",
                  kind === "name" ? "text-xl" : "text-[15px]"
                )}
              >
                {name}
              </span>
              {surface ? (
                <span className="mt-0.5 text-[10px] font-medium tracking-[0.04em] text-muted-foreground uppercase">
                  {surface}
                </span>
              ) : null}
            </span>
          ) : null}
        </span>
      ) : (
        <>
          {tile}
          {withName ? (
            <span className="truncate text-[18px] font-semibold tracking-[-0.03em]">{name}</span>
          ) : null}
        </>
      )}
    </a>
  );
}
