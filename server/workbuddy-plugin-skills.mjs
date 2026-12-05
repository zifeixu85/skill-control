import { homedir } from "node:os";
import path from "node:path";
import { scanWorkBuddyPlugins } from "./installed-plugins.mjs";

/**
 * Skills that WorkBuddy plugins ship (built-in plugins such as workbuddy-pptx, market
 * plugins and experts). They live in the plugin cache, WorkBuddy updates them with the
 * plugin, and Skill Control only reads them. Disabled plugins are left out; a plugin whose
 * state cannot be read counts as on, as WorkBuddy loads it.
 */

export const WORKBUDDY_PLUGIN_SOURCE = "workbuddy-plugin";
const BUILTIN_MARKETPLACE = "workbuddy-builtin";
const SKILL_LIMIT = 600;

/** What a copy says about the plugin it came with (sent to the page as `plugin`). */
function pluginFacts(plugin) {
  return {
    name: plugin.name,
    displayName: plugin.displayName || plugin.name,
    marketplace: plugin.marketplace,
    builtin: plugin.marketplace === BUILTIN_MARKETPLACE,
    expert: plugin.kind === "expert",
    version: plugin.version || null,
  };
}

/** The label a copy carries, e.g. "WorkBuddy 内置插件 workbuddy-pptx", from pluginFacts(). */
export function workBuddyPluginLabel(facts) {
  const name = facts.displayName || facts.name;
  if (facts.builtin) return `WorkBuddy 内置插件 ${name}`;
  if (facts.expert) return `专家 ${name} 自带`;
  return `WorkBuddy 插件 ${name}`;
}

/**
 * One read-only scan source for WorkBuddy: its root is the plugin cache, and discovery
 * lists the skill folders of every enabled plugin with the plugin it came from.
 */
export async function workBuddyPluginSkillSource(homeDirectory = homedir(), scan = scanWorkBuddyPlugins) {
  const result = await scan(homeDirectory);
  const items = [];
  for (const plugin of result.plugins || []) {
    if (plugin.enabled === false) continue;
    for (const skill of result.skillPaths?.get(plugin.key) || []) {
      if (items.length >= SKILL_LIMIT) break;
      items.push({ skillPath: skill.path, realPath: null, plugin: pluginFacts(plugin) });
    }
  }
  return {
    path: path.join(homeDirectory, ".workbuddy", "plugins", "cache"),
    readOnly: true,
    label: "插件自带",
    discover: async () => items,
    tag(instance, found) {
      const plugin = found?.plugin;
      if (!plugin) return;
      Object.assign(instance, {
        source: WORKBUDDY_PLUGIN_SOURCE,
        managed: true,
        readOnly: true,
        sourceLabel: workBuddyPluginLabel(plugin),
        plugin,
      });
    },
  };
}
