import { cn } from "@flagstage/ui";

export function initials(person: string) {
  const parts = person.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0] ?? "";
  const last = parts.length > 1 ? (parts[parts.length - 1] ?? "") : "";
  const letters = last ? `${first[0] ?? ""}${last[0] ?? ""}` : first.slice(0, 2);
  return letters.toUpperCase();
}

/** The uploaded photo when there is one, otherwise the initials. Decorative: the name is always shown beside it. */
export function Avatar({
  person,
  src,
  className
}: {
  person: string;
  src?: string | null;
  className?: string;
}) {
  if (src) {
    return (
      <img
        src={src}
        alt=""
        className={cn("shrink-0 rounded-full border border-border object-cover", className)}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center rounded-full border border-border bg-muted text-xs font-semibold",
        className
      )}
    >
      {initials(person)}
    </span>
  );
}
