import { describe, expect, it } from "vitest";

import { serverCpu } from "./cpus";

describe("serverCpu", () => {
  it("pins the fixture server to the last CPU of the machine", () => {
    expect(serverCpu(8)).toBe("7");
    expect(serverCpu(4)).toBe("3");
    expect(serverCpu(2)).toBe("1");
  });

  it("uses CPU 0 on a one-CPU machine, and follows this machine by default", () => {
    expect(serverCpu(1)).toBe("0");
    expect(Number(serverCpu())).toBeGreaterThanOrEqual(0);
  });
});
