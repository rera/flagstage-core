import { siteUrl } from "@flagstage/config";
import { cn } from "@flagstage/ui";

/**
 * Hostnames stay intact at hyphens. They ellipsize, or wrap only after a dot. With `link`, a
 * real domain opens over https. A local name such as `acme.localhost` stays plain text.
 */
export function Hostname({
  value,
  className,
  truncate = false,
  link = false
}: {
  value: string;
  className?: string;
  truncate?: boolean;
  link?: boolean;
}) {
  const href = link ? siteUrl(value) : undefined;
  const text = <HostnameText value={value} className={className} truncate={truncate} />;
  if (!href) return text;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="hover:underline">
      {text}
    </a>
  );
}

function HostnameText({
  value,
  className,
  truncate
}: {
  value: string;
  className?: string;
  truncate: boolean;
}) {
  if (truncate) {
    return (
      <span className={cn("block min-w-0 truncate", className)} title={value}>
        {value}
      </span>
    );
  }
  const labels = value.split(".");
  return (
    <span className={cn("min-w-0", className)} title={value}>
      {labels.map((label, index) => (
        <span key={index}>
          <span className="whitespace-nowrap">{label}</span>
          {index < labels.length - 1 ? (
            <>
              .<wbr />
            </>
          ) : null}
        </span>
      ))}
    </span>
  );
}
