import type { IncomingMessage, ServerResponse } from "node:http";

export function proxyToOrigin(
  incoming: IncomingMessage,
  outgoing: ServerResponse,
  origin: string
): void;
