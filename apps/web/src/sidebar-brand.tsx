import { BrandMark, type BrandMarkKind } from "@flagstage/ui";

/** Show the configured name beside a compact mark, or let a standalone logo use the full row. */
export function SidebarBrand({
  href,
  name,
  logoSrc,
  mark,
  showName = false,
  rail
}: {
  href: string;
  name: string;
  logoSrc?: string | null;
  mark: BrandMarkKind;
  showName?: boolean;
  rail: boolean;
}) {
  const beside = showName && !rail && mark !== "name";
  return (
    <a href={href} className="block max-w-full shrink-0" aria-label={name}>
      {mark === "name" && !logoSrc && !rail ? (
        <span className="block truncate text-[17px] font-semibold tracking-tight">{name}</span>
      ) : (
        <span className="flex min-w-0 items-center gap-2.5">
          <BrandMark
            logoSrc={logoSrc}
            mark={mark}
            name={name}
            className="size-9 rounded-[9px]"
            logoClassName={rail || beside ? "max-h-9 max-w-9" : "max-h-12 max-w-[184px]"}
            markClassName="size-9"
          />
          {beside ? (
            <span title={name} className="truncate text-[17px] font-semibold tracking-tight">
              {name}
            </span>
          ) : null}
        </span>
      )}
    </a>
  );
}
