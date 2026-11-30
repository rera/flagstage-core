import { Badge, PageHeader } from "@flagstage/ui";

import { Hostname } from "./hostname";
import { LocalTime } from "./local-time";

function statusLabel(status: string) {
  if (status === "live") return "Live";
  if (status === "importing") return "Importing";
  if (status === "preview") return "Ready to publish";
  if (status === "failed") return "Didn't finish";
  return status;
}

export function SiteIdentity({
  name,
  status,
  host,
  published
}: {
  name: string;
  status: string;
  host: string;
  published?: string | null;
}) {
  return (
    <PageHeader
      title={<span className="break-words">{name}</span>}
      description={
        <>
          <Hostname value={host} className="font-mono" />
          {published ? (
            <>
              {" · Published "}
              <LocalTime value={published} />
            </>
          ) : status === "live" ? (
            ""
          ) : (
            " · Nothing published yet"
          )}
        </>
      }
    >
      <Badge
        variant={status === "live" ? "success" : status === "failed" ? "destructive" : "default"}
      >
        {statusLabel(status)}
      </Badge>
    </PageHeader>
  );
}
