import { BrandMark, type BrandMarkKind } from "@flagstage/ui";

/**
 * The logo slot at the top of the sidebar. It is its own row, above the
 * account and section controls. A logo takes its natural aspect ratio inside a
 * box of at most 48px high and 184px wide, so a wide wordmark is bound by the
 * width and a square mark by the height; without one the product name stands
 * in as text, or as a monogram in the narrow rail.
 */
export function SidebarBrand({
  href,
  name,
  logoSrc,
  mark,
  rail
}: {
  href: string;
  name: string;
  logoSrc?: string | null;
  mark: BrandMarkKind;
  rail: boolean;
}) {
  return (
    <a href={href} className="block max-w-full shrink-0" aria-label={name}>
      {mark === "name" && !logoSrc && !rail ? (
        <span className="block truncate text-[17px] font-semibold tracking-tight">{name}</span>
      ) : (
        <BrandMark
          logoSrc={logoSrc}
          mark={mark}
          name={name}
          className="size-9 rounded-[9px]"
          logoClassName={rail ? "max-h-9 max-w-9" : "max-h-12 max-w-[184px]"}
          markClassName="size-9"
        />
      )}
    </a>
  );
}
