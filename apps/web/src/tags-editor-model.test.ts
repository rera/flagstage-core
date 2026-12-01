import { describe, expect, it } from "vitest";

import { getPlugin } from "@flagstage/plugins";

import {
  EMPTY_TAG,
  draftFrom,
  draftIssues,
  idFromName,
  settingsFrom,
  type TagDraft
} from "./tags-editor-model";

const schema = () => getPlugin("tags")!.settings;
const draft = (extra: Partial<TagDraft> = {}, key = "k"): TagDraft => ({
  ...EMPTY_TAG,
  key,
  id: "chat",
  src: "https://chat.example.com/w.js",
  ...extra
});

describe("the tags editor model", () => {
  it("round trips a saved tag, keeping what the form does not edit", () => {
    const saved = schema().parse({
      customTags: [
        {
          id: "chat",
          name: "Chat",
          src: "https://chat.example.com/w.js",
          attrs: { "data-site": "abc" },
          consent: "functional",
          when: "idle",
          placement: "body-end",
          order: -2,
          enabled: false,
          conditions: {
            include: { paths: ["/a/*"], pageTypes: ["home"] },
            exclude: { hosts: ["*.example.org"], collections: ["news"] }
          }
        },
        { id: "snippet", inline: "window.x = 1;" }
      ]
    }) as { customTags: unknown[] };
    const drafts = saved.customTags.map((tag, index) => draftFrom(tag, String(index)));
    expect(settingsFrom(drafts)).toEqual(saved.customTags);
    expect(drafts[0]).toMatchObject({ kind: "src", enabled: false, order: "-2" });
    expect(drafts[1]).toMatchObject({ kind: "inline", enabled: true });
  });

  it("writes only the field the tag's type uses, and one entry per line of a list", () => {
    const [inline] = settingsFrom([
      draft({ kind: "inline", inline: "run();", src: "https://ignored.example.com/x.js" })
    ]) as Array<Record<string, unknown>>;
    expect(inline).not.toHaveProperty("src");
    expect(inline?.inline).toBe("run();");
    const [lists] = settingsFrom([
      draft({
        include: { paths: " /a \n\n/b\r\n", hosts: "", pageTypes: [], collections: " news " }
      })
    ]) as Array<{ conditions: { include: Record<string, unknown> } }>;
    expect(lists?.conditions.include).toEqual({
      paths: ["/a", "/b"],
      hosts: [],
      pageTypes: [],
      collections: ["news"]
    });
  });

  it("agrees with the settings schema on what is valid, and also asks for code that is not blank", () => {
    const cases: Array<Partial<TagDraft>> = [
      {},
      { id: "Chat Widget" },
      { id: "" },
      { src: "http://chat.example.com/w.js" },
      { src: "not a url" },
      { src: "" },
      { kind: "inline", inline: "ok()" },
      { kind: "inline", inline: "   " },
      { kind: "inline", inline: "x".repeat(20_001) },
      { order: "1.5" },
      { order: "abc" },
      { order: "" },
      { include: { ...EMPTY_TAG.include, paths: "pricing" } },
      { include: { ...EMPTY_TAG.include, paths: "/pricing/*" } },
      { include: { ...EMPTY_TAG.include, hosts: "https://a.example" } },
      { exclude: { ...EMPTY_TAG.exclude, hosts: "*.example.com" } },
      { exclude: { ...EMPTY_TAG.exclude, paths: "/a b" } }
    ];
    for (const extra of cases) {
      const tag = draft(extra);
      const valid = Object.keys(draftIssues([tag])[0] ?? {}).length === 0;
      const accepted = schema().safeParse({ customTags: settingsFrom([tag]) }).success;
      const blankCode = extra.kind === "inline" && extra.inline?.trim() === "";
      expect({ extra, valid }).toEqual({ extra, valid: blankCode ? false : accepted });
    }
  });

  it("flags a second tag that reuses an ID, and only the second", () => {
    const issues = draftIssues([draft({}, "a"), draft({}, "b"), draft({ id: "other" }, "c")]);
    expect(issues[0]).toEqual({});
    expect(issues[1]?.id).toMatch(/already uses/);
    expect(issues[2]).toEqual({});
    expect(
      schema().safeParse({ customTags: settingsFrom([draft({}, "a"), draft({}, "b")]) }).success
    ).toBe(false);
  });

  it("makes an ID from a name", () => {
    expect(idFromName("Live Chat!")).toBe("live-chat");
    expect(idFromName("  Acme -- Widget 2 ")).toBe("acme-widget-2");
    expect(idFromName("2024 promo")).toBe("t-2024-promo");
    expect(idFromName("!!!")).toBe("");
    expect(idFromName("x".repeat(60))).toHaveLength(32);
    expect(
      schema().safeParse({ customTags: [{ id: idFromName("Live Chat!"), inline: "1" }] }).success
    ).toBe(true);
  });
});
