import { cn } from "./cn";
import { FlagstageMark } from "./flagstage-mark";

/**
 * The product mark: the configured logo, or the Flagstage mark when there is
 * none. `className` sizes and rounds the tile; `markClassName` sizes the mark.
 */
export function BrandMark({
  logoSrc,
  className,
  markClassName,
  background = "bg-[#111620]"
}: {
  logoSrc?: string | null;
  className: string;
  markClassName: string;
  background?: string;
}) {
  if (logoSrc) {
    return <img src={logoSrc} alt="" className={cn("shrink-0 object-contain", className)} />;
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
  showName = true,
  href = "/"
}: {
  variant?: "header" | "auth";
  name?: string;
  surface?: string;
  logoSrc?: string | null;
  /** False shows the mark alone. The name stays as the link's accessible label. */
  showName?: boolean;
  href?: string;
}) {
  const mark =
    variant === "header" ? (
      <BrandMark logoSrc={logoSrc} className="size-9 rounded-[9px]" markClassName="size-9" />
    ) : (
      <BrandMark logoSrc={logoSrc} className="size-7 rounded-[6px]" markClassName="size-7" />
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
        <span className="inline-flex items-center gap-2.5">
          {mark}
          {showName ? (
            <span className="flex flex-col items-start leading-none">
              <span className="text-[15px] font-semibold tracking-tight">{name}</span>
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
          {mark}
          {showName ? (
            <span className="truncate text-[18px] font-semibold tracking-[-0.03em]">{name}</span>
          ) : null}
        </>
      )}
    </a>
  );
}
