import { describe, expect, it, vi } from "vitest";

const ses = vi.hoisted(() => ({ sent: [] as Array<{ input: unknown }> }));

vi.mock("@aws-sdk/client-sesv2", () => ({
  SESv2Client: class {
    async send(command: { input: unknown }) {
      ses.sent.push(command);
    }
  },
  SendEmailCommand: class {
    constructor(readonly input: unknown) {}
  }
}));

import { logMailFailure, sendEmail } from "./mail";

describe("sendEmail", () => {
  it("marks the subject and every body part as UTF-8", async () => {
    ses.sent.length = 0;
    await sendEmail({
      region: "test-region",
      from: "noreply@example.com",
      to: ["person@example.org"],
      subject: "You are invited to Café Sites",
      text: "Open this link to join Café Sites",
      html: "<p>Open this link to join Café Sites</p>"
    });
    expect(ses.sent).toHaveLength(1);
    expect(ses.sent[0]?.input).toMatchObject({
      Content: {
        Simple: {
          Subject: { Data: "You are invited to Café Sites", Charset: "UTF-8" },
          Body: {
            Text: { Data: "Open this link to join Café Sites", Charset: "UTF-8" },
            Html: { Data: "<p>Open this link to join Café Sites</p>", Charset: "UTF-8" }
          }
        }
      }
    });
  });
});

describe("logMailFailure", () => {
  it("logs the error name and status without the message", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const error = Object.assign(new Error("not verified: person@example.org"), {
      name: "MessageRejected",
      $metadata: { httpStatusCode: 400 }
    });
    logMailFailure(error);
    expect(spy).toHaveBeenCalledWith("mail: send failed (MessageRejected 400)");
    spy.mockRestore();
  });
});
