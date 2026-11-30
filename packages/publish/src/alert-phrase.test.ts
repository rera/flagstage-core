import { describe, expect, it } from "vitest";

import { parseAlertPhrase } from "./alert-phrase";

const now = new Date("2026-07-01T12:00:00Z");
const parse = (text: string, zone = "UTC") => parseAlertPhrase(text, zone, now);

describe("parseAlertPhrase", () => {
  it("adds an alert with a level and a message", () => {
    expect(parse("add a warning alert: The garden is closed today")).toEqual({
      action: "create",
      alert: { message: "The garden is closed today", level: "warning" }
    });
    expect(parse('Please create an alert saying "Parking is full"')).toEqual({
      action: "create",
      alert: { message: "Parking is full", level: "info" }
    });
    expect(parse("post a critical site-wide alert - Water is off")).toEqual({
      action: "create",
      alert: { message: "Water is off", level: "critical" }
    });
  });

  it("reads a link and a window in the site's zone", () => {
    expect(
      parse(
        "add an alert saying Parking is full from Friday at 9am until Friday at 5pm with link /parking",
        "America/New_York"
      )
    ).toEqual({
      action: "create",
      alert: {
        message: "Parking is full",
        level: "info",
        href: "/parking",
        startsAt: "2026-07-03T13:00:00.000Z",
        endsAt: "2026-07-03T21:00:00.000Z"
      }
    });
    expect(parse("add an alert: Closed until Friday at 5pm")).toMatchObject({
      alert: { message: "Closed", endsAt: "2026-07-03T17:00:00.000Z" }
    });
  });

  it("keeps words that only look like a time in the message", () => {
    expect(parse("add an alert: Closed until further notice")).toEqual({
      action: "create",
      alert: { message: "Closed until further notice", level: "info" }
    });
    expect(parse("add an alert: Road closed from the north gate")).toMatchObject({
      alert: { message: "Road closed from the north gate" }
    });
  });

  it("ends an alert, with or without naming it", () => {
    expect(parse("end the alert")).toEqual({ action: "end", target: null });
    expect(parse("take the alert down")).toEqual({ action: "end", target: null });
    expect(parse("end the garden alert")).toEqual({ action: "end", target: "garden" });
    expect(parse("stop alert weather")).toEqual({ action: "end", target: "weather" });
    expect(parse("remove the alert about parking")).toEqual({ action: "end", target: "parking" });
  });

  it("leaves everything else to the editor", () => {
    expect(parse("add an alert component to the header")).toBeNull();
    expect(parse("make the alert banner red")).toBeNull();
    expect(parse("publish this Friday at 9am")).toBeNull();
    expect(parse("what alerts do we have?")).toBeNull();
  });
});
