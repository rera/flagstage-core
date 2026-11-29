import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { registerPlugin, unregisterPlugin } from "./registry";
import { pluginSkillFiles } from "./skills";

const registered: string[] = [];

afterEach(() => {
  for (const id of registered.splice(0)) unregisterPlugin(id);
});

function plugin(id: string, slug: string, name: string, description: string) {
  registerPlugin({
    id,
    label: id,
    description: id,
    settings: z.object({}),
    hooks: {
      skills: () => [{ slug, name, description, body: "# Body" }]
    }
  });
  registered.push(id);
}

const config = (...ids: string[]) =>
  JSON.stringify({
    version: 1,
    plugins: Object.fromEntries(ids.map((id) => [id, { enabled: true }]))
  });

describe("pluginSkillFiles", () => {
  it("quotes front matter scalars so plugin metadata cannot add YAML fields", () => {
    plugin("safe-skill", "safe", "Name: injected", "first line\nextra: injected");

    const markdown = pluginSkillFiles(config("safe-skill")).get(
      ".flagstage/skills/plugin-safe/SKILL.md"
    );

    expect(markdown).toContain('name: "Name: injected"');
    expect(markdown).toContain('description: "first line\\nextra: injected"');
    expect(markdown).not.toContain("\nextra: injected\n");
  });

  it("rejects duplicate skill slugs instead of silently replacing one plugin", () => {
    plugin("skill-one", "shared", "One", "One");
    plugin("skill-two", "shared", "Two", "Two");

    expect(() => pluginSkillFiles(config("skill-one", "skill-two"))).toThrow(
      /skill-one.*skill-two|skill-two.*skill-one/
    );
  });
});
