import { parsePluginsFile, resolvePlugins } from "./config";
import type { PluginSkill, SiteInfo } from "./types";

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function pluginSkillPath(slug: string): string {
  return `.flagstage/skills/plugin-${slug}/SKILL.md`;
}

function skillMarkdown(skill: PluginSkill): string {
  const name = skill.name.replace(/\s+/g, " ").trim() || "Skill";
  return `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(skill.description)}\n---\n\n${skill.body.replace(/\s+$/, "")}\n`;
}

/**
 * Skill files for the plugins that are on and have an entry in the site's
 * plugin config, so a plugin that is only on by default adds nothing. Each lands under
 * `.flagstage/skills/plugin-<slug>/`, so the site's Skills page lists it and
 * the editor reads it with the other skills. A caller writes a file only when
 * the site does not have it yet, so edits a person made are kept.
 */
export function pluginSkillFiles(
  configText: string | null,
  site: SiteInfo = {}
): Map<string, string> {
  const files = new Map<string, string>();
  const owners = new Map<string, string>();
  for (const item of resolvePlugins(parsePluginsFile(configText))) {
    if (!item.enabled || !item.entry) continue;
    const skills = item.plugin.hooks.skills?.({ settings: item.settings, site }) ?? [];
    for (const skill of skills) {
      if (!SLUG.test(skill.slug)) {
        throw new Error(`Plugin "${item.plugin.id}" skill slug "${skill.slug}" is not valid.`);
      }
      const path = pluginSkillPath(skill.slug);
      const owner = owners.get(path);
      if (owner) {
        throw new Error(
          `Plugins "${owner}" and "${item.plugin.id}" use the same skill slug "${skill.slug}".`
        );
      }
      owners.set(path, item.plugin.id);
      files.set(path, skillMarkdown(skill));
    }
  }
  return files;
}
