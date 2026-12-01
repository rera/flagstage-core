import { availableParallelism } from "node:os";

/** The CPU the fixture server is pinned to: the last one, so the measured children keep the first ones. */
export function serverCpu(cpus: number = availableParallelism()): string {
  return String(Math.max(0, cpus - 1));
}
