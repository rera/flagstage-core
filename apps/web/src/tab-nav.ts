import { cn } from "@flagstage/ui";

/** The one tab pattern: an underlined row under the page header. */
export const tabNavClass = "flex flex-wrap gap-1 border-b border-border";

export function tabLinkClass(current: boolean) {
  return cn(
    "-mb-px border-b-2 border-transparent px-3 py-2 text-sm font-medium text-muted-foreground hover:text-foreground",
    current && "border-primary font-semibold text-foreground"
  );
}
