import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";

export function notifyRecipients(formEmails: string[], envList: string | undefined): string[] {
  const fromEnv = (envList ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.includes("@"));
  return [...new Set([...formEmails.map((item) => item.trim()).filter(Boolean), ...fromEnv])];
}

export function submissionLetter(
  formName: string,
  fields: Record<string, string>
): { subject: string; text: string } {
  const lines = Object.entries(fields).map(([key, value]) => `${key}: ${value}`);
  return {
    subject: `New submission: ${formName}`,
    text: lines.join("\n")
  };
}

/**
 * Logs why a send failed without the message text, which SES fills with the
 * identities it rejected, so no address reaches the logs.
 */
export function logMailFailure(error: unknown): void {
  const detail = error as { name?: unknown; $metadata?: { httpStatusCode?: unknown } } | null;
  const name = typeof detail?.name === "string" ? detail.name : "Error";
  const status = detail?.$metadata?.httpStatusCode;
  console.error(`mail: send failed (${name}${typeof status === "number" ? ` ${status}` : ""})`);
}

export async function sendEmail(input: {
  region: string;
  from: string;
  to: string[];
  subject: string;
  text: string;
  /** An HTML alternative to `text`. */
  html?: string;
  send?: (message: {
    region: string;
    from: string;
    to: string[];
    subject: string;
    text: string;
    html?: string;
  }) => Promise<void>;
}): Promise<void> {
  if (input.to.length === 0) return;
  const send =
    input.send ??
    (async (message: {
      region: string;
      from: string;
      to: string[];
      subject: string;
      text: string;
      html?: string;
    }) => {
      const client = new SESv2Client({ region: message.region });
      await client.send(
        new SendEmailCommand({
          FromEmailAddress: message.from,
          Destination: { ToAddresses: message.to },
          Content: {
            // SES reads content as 7-bit ASCII unless told otherwise, and the
            // product name and form fields can be any language.
            Simple: {
              Subject: { Data: message.subject, Charset: "UTF-8" },
              Body: {
                Text: { Data: message.text, Charset: "UTF-8" },
                ...(message.html ? { Html: { Data: message.html, Charset: "UTF-8" } } : {})
              }
            }
          }
        })
      );
    });
  await send({
    region: input.region,
    from: input.from,
    to: input.to,
    subject: input.subject,
    text: input.text,
    ...(input.html ? { html: input.html } : {})
  });
}
