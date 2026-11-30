import { describe, expect, it } from "vitest";

import { localInputToUtc, utcToLocalInput } from "./when";

describe("utcToLocalInput", () => {
  it("reads an instant in the site's zone, and round-trips through localInputToUtc", () => {
    const date = new Date("2026-07-03T21:05:00Z");
    expect(utcToLocalInput(date, "UTC")).toBe("2026-07-03T21:05");
    expect(utcToLocalInput(date, "America/New_York")).toBe("2026-07-03T17:05");
    expect(utcToLocalInput(date, "Asia/Tokyo")).toBe("2026-07-04T06:05");
    for (const zone of ["UTC", "America/New_York", "Asia/Tokyo"]) {
      expect(localInputToUtc(utcToLocalInput(date, zone), zone)?.date).toEqual(date);
    }
  });

  it("writes midnight as 00, not 24", () => {
    expect(utcToLocalInput(new Date("2026-01-01T05:00:00Z"), "America/New_York")).toBe(
      "2026-01-01T00:00"
    );
  });
});
