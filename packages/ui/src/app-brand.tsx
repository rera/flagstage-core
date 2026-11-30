import { cn } from "./cn";
import { FlagstageMark } from "./flagstage-mark";

/**
 * Logo row. The image is limited only by a maximum height and a maximum width, so a wide wordmark
 * is bound by the width and a square mark by the height. Aspect ratio is kept, nothing is cropped,
 * and a small logo is never scaled up. Without a logo the product name stands in.
 */
const boxes = {
  header: "max-h-12 max-w-[184px] object-left",
  auth: "max-h-14 max-w-[240px] object-center"
} as const;

export function AppBrand({
  variant = "header",
  name = "Flagstage",
  surface,
  logoSrc,
  href = "/"
}: {
  variant?: "header" | "auth";
  name?: string;
  surface?: string;
  logoSrc?: string | null;
  href?: string;
}) {
  return (
    <a
      href={href}
      aria-label={name}
      className={cn(
        "inline-flex max-w-full min-w-0 rounded-md text-foreground",
        variant === "auth" && "flex-col items-center gap-2"
      )}
    >
      {logoSrc ? (
        <img
          src={logoSrc}
          alt=""
          className={cn("block h-auto w-auto object-contain", boxes[variant])}
        />
      ) : (
        <span className="inline-flex min-w-0 items-center gap-2.5">
          <span className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-[9px] bg-[#111620]">
            <FlagstageMark className="size-9" />
          </span>
          <span className="truncate text-[18px] font-semibold tracking-[-0.03em]">{name}</span>
        </span>
      )}
      {surface ? (
        <span className="text-[10px] font-medium tracking-[0.04em] text-muted-foreground uppercase">
          {surface}
        </span>
      ) : null}
    </a>
  );
}
