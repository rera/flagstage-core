import { describe, expect, it } from "vitest";
import { z } from "zod";

import { describeSettings, settingsFromForm } from "./settings-form";

const schema = z.object({
  appId: z.string().default("").describe("Your application id."),
  indexName: z.string().min(1).default("site"),
  pageSize: z.number().int().min(1).default(12),
  enabledFeatures: z.boolean().default(true),
  mode: z.enum(["numbered", "load-more"]).default("numbered"),
  hosts: z.array(z.string()).default([]),
  mapping: z.object({ title: z.string() }).default({ title: "headline" }),
  note: z.string().optional(),
  required: z
    .string()
    .default("x")
    .refine((value) => value !== "bad")
});

describe("describeSettings", () => {
  const fields = describeSettings(schema);
  const byName = Object.fromEntries(fields.map((field) => [field.name, field]));

  it("describes each key as a form field with a label, help, and default", () => {
    expect(byName.appId).toMatchObject({
      type: "string",
      label: "App ID",
      help: "Your application id.",
      defaultValue: ""
    });
    expect(byName.pageSize).toMatchObject({ type: "number", defaultValue: 12 });
    expect(byName.enabledFeatures).toMatchObject({ type: "boolean", defaultValue: true });
    expect(byName.mode).toMatchObject({ type: "choice", choices: ["numbered", "load-more"] });
    expect(byName.hosts).toMatchObject({ type: "list" });
    expect(byName.mapping).toMatchObject({ type: "json", defaultValue: { title: "headline" } });
    expect(byName.note).toMatchObject({ required: false });
    expect(byName.required?.type).toBe("string");
  });

  it("keeps well-known words in their usual case in a label", () => {
    const labels = describeSettings(
      z.object({
        gtmContainerId: z.string().default(""),
        ga4MeasurementId: z.string().default(""),
        tiktokPixelId: z.string().default(""),
        feedUrl: z.string().default("")
      })
    ).map((field) => field.label);
    expect(labels).toEqual([
      "GTM container ID",
      "GA4 measurement ID",
      "TikTok pixel ID",
      "Feed URL"
    ]);
  });

  it("returns no fields for a schema that is not an object", () => {
    expect(describeSettings(z.string())).toEqual([]);
    expect(describeSettings(z.object({}))).toEqual([]);
  });
});

describe("settingsFromForm", () => {
  const fields = describeSettings(schema);
  const form = (entries: Record<string, string>) => ({
    get: (name: string) => (name in entries ? (entries[name] ?? null) : null)
  });

  it("reads each kind of field, and a checkbox that sends nothing is false", () => {
    const settings = settingsFromForm(
      fields,
      form({
        "setting:appId": " ABC ",
        "setting:indexName": "stories",
        "setting:pageSize": "20",
        "setting:mode": "load-more",
        "setting:hosts": "a.example\n\n b.example \n",
        "setting:mapping": '{"title":"name"}'
      })
    );
    expect(settings).toMatchObject({
      appId: "ABC",
      indexName: "stories",
      pageSize: 20,
      enabledFeatures: false,
      mode: "load-more",
      hosts: ["a.example", "b.example"],
      mapping: { title: "name" }
    });
    expect(settings.note).toBeUndefined();
  });

  it("round trips through the schema", () => {
    const settings = settingsFromForm(
      fields,
      form({ "setting:enabledFeatures": "on", "setting:pageSize": "5" })
    );
    expect(schema.parse(settings)).toMatchObject({ enabledFeatures: true, pageSize: 5, hosts: [] });
  });

  it("names the field when JSON does not parse", () => {
    expect(() => settingsFromForm(fields, form({ "setting:mapping": "{nope" }))).toThrow(
      /Mapping is not valid JSON/
    );
  });
});
