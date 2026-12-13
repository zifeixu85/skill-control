import { createHash } from "node:crypto";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { applicationDirectoriesFor, expandUserPath, readAppBundle, readJson5File } from "./config-files.mjs";
import { isTokenLike, MASK, maskCommandLine } from "./config-mask.mjs";
import {
  compactHomePath,
  exists,
  findSkillDirectories,
  homeVariants,
  identifier,
  isWithin,
  mcpTransport,
  multilineText,
  object,
  readBoundedJson,
  readStatusMessage,
  realpathOrNull,
  resolveInside,
  safeSegment,
  text,
} from "./fs-safe.mjs";

/**
 * Google Antigravity (Antigravity 2.0 desktop app + `agy` CLI).
 *
 * Global customization root: `~/.gemini/config/` (shared by desktop app and CLI):
 * - `config.json` (0600, read-only here: language server owns atomic writes): `plugins.<dir>`,
 *   `sidecars`, `userSettings` (policies, sandbox, theme, `globalPermissionGrants`).
 * - `skills/<name>/SKILL.md` (writable custom/global skills); Antigravity also natively loads
 *   the shared library `~/.agents/skills/` and optional `~/.gemini/config/skills.json`.
 * - `plugins/<dir>/` (`plugin.json`, `.antigravity-plugin/plugin.json` or `.gemini-plugin/plugin.json`,
 *   parsed as JSONC) plus built-in plugins in `~/.gemini/antigravity/builtin/plugins/` and optional
 *   `~/.gemini/config/plugins.json`.
 * - `mcp_config.json` and enabled plugins' `mcp_config.json` (`stdio` and Streamable HTTP via
 *   `url` / `serverUrl`; legacy SSE is not used).
 * - `hooks.json` (named lifecycle hooks) and `GEMINI.md` / `AGENTS.md` / `rules/*.md`.
 * - App/CLI data: `~/.gemini/antigravity/` and `~/.gemini/antigravity-cli/` (cached MCP tool
 *   schemas under `mcp/<server>/*.json`, brain transcripts, CLI `settings.json`).
 *
 * Built-in standalone skills (`~/.gemini/antigravity/builtin/skills/`) are mounted selectively by
 * product config and are skipped from skill scanning by default.
 */

export const ANTIGRAVITY = { id: "antigravity", name: "Antigravity", shortName: "AG", color: "#7ec4f2" };
export const ANTIGRAVITY_APP = { names: ["Antigravity.app"], bundleIds: ["com.google.antigravity"] };
export const ANTIGRAVITY_PLUGIN_SOURCE = "antigravity-plugin";

const CONFIG_LIMIT = 2_000_000;
const MANIFEST_LIMIT = 256_000;
const SKILL_LIMIT = 1_500;
const PLUGIN_LIMIT = 200;
const COMPONENT_LIMIT = 300;
const JSON_CONFIG_LIMIT = 512_000;
const JSON_CONFIG_MAX_DEPTH = 4;
const JSON_CONFIG_MAX_ENTRIES = 32;
const PROJECT_LIMIT = 200;

const PLUGIN_MANIFEST_CANDIDATES = [
  "plugin.json",
  path.join(".antigravity-plugin", "plugin.json"),
  path.join(".gemini-plugin", "plugin.json"),
];

const HOOK_EVENTS = new Set(["SessionStart", "PreToolUse", "PostToolUse", "PreInvocation", "PostInvocation", "Stop"]);

const PERMISSION_PRESETS = {
  AGENT_PERMISSION_PRESET_TURBO: "极速（Turbo）",
  AGENT_PERMISSION_PRESET_BALANCED: "平衡（Balanced）",
  AGENT_PERMISSION_PRESET_STRICT: "严格（Strict）",
  AGENT_PERMISSION_PRESET_CUSTOM: "自定义",
};

const AUTO_EXECUTION_POLICIES = {
  CASCADE_COMMANDS_AUTO_EXECUTION_EAGER: "自动执行（Eager）",
  CASCADE_COMMANDS_AUTO_EXECUTION_OFF: "始终询问（Off）",
  CASCADE_COMMANDS_AUTO_EXECUTION_AUTO: "按需决定（Auto）",
  CASCADE_COMMANDS_AUTO_EXECUTION_SANDBOX: "沙箱内自动执行",
};

const ACCESS_POLICIES = {
  AGENT_SETTING_POLICY_ALLOW: "允许",
  AGENT_SETTING_POLICY_ASK: "询问",
  AGENT_SETTING_POLICY_DENY: "拒绝",
};

const ARTIFACT_REVIEW_MODES = {
  ARTIFACT_REVIEW_MODE_TURBO: "自动放行（Turbo）",
  ARTIFACT_REVIEW_MODE_ALWAYS_PROCEED: "始终放行",
  ARTIFACT_REVIEW_MODE_REQUEST_REVIEW: "请求确认",
  ARTIFACT_REVIEW_MODE_AGENT_DECIDES: "由 Agent 决定",
};

const BROWSER_JS_POLICIES = {
  BROWSER_JS_EXECUTION_POLICY_TURBO: "自动放行（Turbo）",
  BROWSER_JS_EXECUTION_POLICY_ASK: "询问",
  BROWSER_JS_EXECUTION_POLICY_DENY: "拒绝",
};

const THEME_MODES = {
  THEME_MODE_LIGHT: "浅色",
  THEME_MODE_DARK: "深色",
  THEME_MODE_SYSTEM: "跟随系统",
};

export const antigravityConfigDir = (homeDirectory = homedir()) => path.join(homeDirectory, ".gemini", "config");
export const antigravityAppDataDir = (homeDirectory = homedir()) => path.join(homeDirectory, ".gemini", "antigravity");
export const antigravityCliDataDir = (homeDirectory = homedir()) => path.join(homeDirectory, ".gemini", "antigravity-cli");

/** The installed Antigravity desktop app bundle (verified bundle id), or null. */
export async function findAntigravityApp(homeDirectory = homedir(), directories = applicationDirectoriesFor(homeDirectory)) {
  for (const directory of directories) {
    for (const name of ANTIGRAVITY_APP.names) {
      const appPath = path.join(directory, name);
      const bundle = await readAppBundle(appPath).catch(() => null);
      if (bundle && ANTIGRAVITY_APP.bundleIds.includes(bundle.bundleId)) return { appPath, ...bundle };
    }
  }
  return null;
}

/** Resolves Antigravity's config root, data directories, app version and parsed config.json. */
export async function resolveAntigravityInstall(homeDirectory = homedir(), { applicationDirectories: directories } = {}) {
  const configDir = antigravityConfigDir(homeDirectory);
  const appDataDir = antigravityAppDataDir(homeDirectory);
  const cliDataDir = antigravityCliDataDir(homeDirectory);
  const configPath = path.join(configDir, "config.json");
  const mcpConfigPath = path.join(configDir, "mcp_config.json");
  const hooksPath = path.join(configDir, "hooks.json");
  const skillsDir = path.join(configDir, "skills");
  const skillsJsonPath = path.join(configDir, "skills.json");
  const pluginsDir = path.join(configDir, "plugins");
  const pluginsJsonPath = path.join(configDir, "plugins.json");
  const projectsDir = path.join(configDir, "projects");
  const rulesDir = path.join(configDir, "rules");
  const cliSettingsPath = path.join(cliDataDir, "settings.json");
  const sharedSkillsDir = path.join(homeDirectory, ".agents", "skills");

  const [app, configRead, hasAppData, hasCliData, hasMcp, hasHooks, hasPlugins] = await Promise.all([
    findAntigravityApp(homeDirectory, directories),
    readBoundedJson(configPath, CONFIG_LIMIT),
    exists(path.join(appDataDir, "installation_id")),
    exists(path.join(cliDataDir, "installation_id")),
    exists(mcpConfigPath),
    exists(hooksPath),
    exists(pluginsDir),
  ]);

  const warnings = [];
  if (!["ok", "missing"].includes(configRead.status)) {
    warnings.push(readStatusMessage("Antigravity config.json", configRead.status));
  }
  const available = Boolean(app || configRead.status !== "missing" || hasAppData || hasCliData || hasMcp || hasHooks || hasPlugins);
  const appBuiltinPlugins = path.join(appDataDir, "builtin", "plugins");
  const cliBuiltinPlugins = path.join(cliDataDir, "builtin", "plugins");
  const builtinPluginsDir = (await exists(appBuiltinPlugins))
    ? appBuiltinPlugins
    : (await exists(cliBuiltinPlugins))
      ? cliBuiltinPlugins
      : null;

  return {
    available,
    app,
    version: app?.version || null,
    configDir,
    configPath,
    configStatus: configRead.status,
    config: configRead.status === "ok" ? object(configRead.value) : {},
    mcpConfigPath,
    hooksPath,
    skillsDir,
    skillsJsonPath,
    pluginsDir,
    pluginsJsonPath,
    projectsDir,
    rulesDir,
    appDataDir,
    cliDataDir,
    cliSettingsPath,
    builtinPluginsDir,
    sharedSkillsDir,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Declarative json_configs.md resolver (skills.json / plugins.json)

const stringList = (value, limit = 100) =>
  (Array.isArray(value) ? value : [])
    .filter((item) => typeof item === "string" && item.trim() && item.length <= 256)
    .map((item) => item.trim())
    .slice(0, limit);

function matchesExclude(name, itemPath, excludes) {
  if (!excludes?.length) return false;
  const normalized = itemPath.replaceAll("\\", "/");
  return excludes.some((pattern) => (pattern.includes("/") ? normalized.endsWith(pattern) : name === pattern));
}

function matchesIncludeOnly(name, relativeSubpath, includeOnly) {
  if (!includeOnly?.length) return true;
  return includeOnly.some((pattern) => {
    if (!pattern || pattern.startsWith("/") || pattern.includes("..")) return false;
    return pattern.includes("/") ? relativeSubpath === pattern : name === pattern;
  });
}

function matchesInheritFilter(name, itemPath, { includeOnly, exclude }) {
  const normalized = itemPath.replaceAll("\\", "/");
  if (includeOnly?.length) {
    const matched = includeOnly.some((pattern) => (pattern.includes("/") ? normalized.endsWith(pattern) : name === pattern));
    if (!matched) return false;
  }
  return !matchesExclude(name, itemPath, exclude);
}

/**
 * Resolves `entries` and `inherits` from a global skills.json or plugins.json file.
 * Every resolved target must stay inside `homeDirectory` (never escapes home).
 */
async function resolveDeclaredEntries(jsonPath, homeDirectory, warnings, label) {
  const realHome = (await realpathOrNull(homeDirectory)) || path.resolve(homeDirectory);
  const visited = new Set();
  const entries = [];

  async function walk(filePath, depth, inheritFilters) {
    if (depth > JSON_CONFIG_MAX_DEPTH || entries.length >= JSON_CONFIG_MAX_ENTRIES) return;
    const realFile = await realpathOrNull(filePath);
    if (!realFile || (!isWithin(homeDirectory, realFile) && !isWithin(realHome, realFile))) return;
    if (visited.has(realFile)) return;
    visited.add(realFile);

    const parsed = await readJson5File(realFile, JSON_CONFIG_LIMIT);
    if (parsed.status !== "ok") {
      if (parsed.status !== "missing") warnings.push(readStatusMessage(label, parsed.status));
      return;
    }
    const baseDir = path.dirname(realFile);
    const root = object(parsed.value);

    for (const rawInherit of (Array.isArray(root.inherits) ? root.inherits : []).slice(0, 16)) {
      const item = object(rawInherit);
      const target = expandUserPath(item.path, { homeDirectory, base: baseDir });
      if (!target) continue;
      const nextFilters = [
        ...inheritFilters,
        { includeOnly: stringList(item.include_only), exclude: stringList(item.exclude) },
      ];
      await walk(target, depth + 1, nextFilters);
    }

    for (const rawEntry of (Array.isArray(root.entries) ? root.entries : []).slice(0, JSON_CONFIG_MAX_ENTRIES)) {
      if (entries.length >= JSON_CONFIG_MAX_ENTRIES) break;
      const item = object(rawEntry);
      const target = expandUserPath(item.path, { homeDirectory, base: baseDir });
      if (!target) continue;
      const realTarget = await realpathOrNull(target);
      if (!realTarget || (!isWithin(homeDirectory, realTarget) && !isWithin(realHome, realTarget))) continue;
      if (!(await stat(realTarget).catch(() => null))?.isDirectory()) continue;
      entries.push({
        directory: target,
        realDirectory: realTarget,
        includeOnly: stringList(item.include_only),
        exclude: stringList(item.exclude),
        inheritFilters,
      });
    }
  }

  await walk(jsonPath, 0, []);
  return entries;
}

// ---------------------------------------------------------------------------
// Plugins (~/.gemini/config/plugins, plugins.json, builtin/plugins)

async function findPluginManifest(realRoot) {
  for (const relative of PLUGIN_MANIFEST_CANDIDATES) {
    const resolved = await resolveInside(realRoot, relative);
    if (!resolved) continue;
    const read = await readJson5File(resolved, MANIFEST_LIMIT);
    if (read.status !== "missing") return { relative, read };
  }
  return null;
}

async function listMarkdownNames(root, directory) {
  const resolved = await resolveInside(root, directory);
  if (!resolved) return [];
  const entries = await readdir(resolved, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => !entry.name.startsWith(".") && entry.isFile() && entry.name.toLowerCase().endsWith(".md"))
    .map((entry) => entry.name.slice(0, -3))
    .sort((left, right) => left.localeCompare(right))
    .slice(0, COMPONENT_LIMIT);
}

async function readPluginMcp(realRoot) {
  const mcpPath = await resolveInside(realRoot, "mcp_config.json");
  if (!mcpPath) return { entries: [], summaries: [] };
  const parsed = await readBoundedJson(mcpPath, MANIFEST_LIMIT);
  if (parsed.status !== "ok") return { entries: [], summaries: [] };
  const servers = object(object(parsed.value).mcpServers);
  const entries = [];
  const summaries = [];
  for (const [name, config] of Object.entries(servers).slice(0, COMPONENT_LIMIT)) {
    const cleanName = identifier(name);
    if (!cleanName) continue;
    const value = object(config);
    entries.push({ name: cleanName, config: value, file: mcpPath });
    summaries.push({ name: cleanName, transport: mcpTransport(value) });
  }
  return { entries, summaries };
}

function pluginEnabledState(dirName, manifest, pluginsConfig) {
  const entry = object(pluginsConfig[dirName]);
  if (typeof entry.enabled === "boolean") return entry.enabled;
  if (typeof manifest.disabled === "boolean") return !manifest.disabled;
  // Antigravity docs: discovered plugins are enabled by default unless disabled in manifest or config.json.
  return true;
}

function safeHttpsUrl(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" ? text(`${url.origin}${url.pathname}`, 240) : "";
  } catch {
    return "";
  }
}

async function collectPluginDirectories(install, homeDirectory, warnings) {
  const candidates = [];
  const listFrom = async (root, { builtin = false, filters = null } = {}) => {
    const realRoot = await realpathOrNull(root);
    if (!realRoot) return;
    const dirents = await readdir(root, { withFileTypes: true }).catch(() => []);
    for (const dirent of dirents.sort((left, right) => left.name.localeCompare(right.name)).slice(0, PLUGIN_LIMIT)) {
      if (dirent.name.startsWith(".") || !(dirent.isDirectory() || dirent.isSymbolicLink())) continue;
      if (!safeSegment(dirent.name) && !/^-?\d{1,32}$/u.test(dirent.name)) continue;
      const full = path.join(root, dirent.name);
      const real = await realpathOrNull(full);
      if (!real || !(await stat(real).catch(() => null))?.isDirectory()) continue;
      if (filters) {
        if (!matchesIncludeOnly(dirent.name, dirent.name, filters.includeOnly)) continue;
        if (matchesExclude(dirent.name, full, filters.exclude)) continue;
        if (filters.inheritFilters.some((filter) => !matchesInheritFilter(dirent.name, full, filter))) continue;
      }
      candidates.push({ dirName: dirent.name, pluginPath: full, realPath: real, builtin });
    }
  };

  await listFrom(install.pluginsDir, { builtin: false });
  if (await exists(install.pluginsJsonPath)) {
    const declared = await resolveDeclaredEntries(install.pluginsJsonPath, homeDirectory, warnings, "Antigravity plugins.json");
    for (const entry of declared) {
      await listFrom(entry.directory, { builtin: false, filters: entry });
    }
  }
  if (install.builtinPluginsDir) {
    await listFrom(install.builtinPluginsDir, { builtin: true });
  }
  return candidates;
}

/**
 * Read-only scan of Antigravity plugins (`~/.gemini/config/plugins/`, `plugins.json`, and
 * built-in plugins under `~/.gemini/antigravity/builtin/plugins/`).
 */
export async function scanAntigravityPlugins(homeDirectory = homedir()) {
  const install = await resolveAntigravityInstall(homeDirectory);
  const result = {
    available: false,
    agentId: "antigravity",
    plugins: [],
    marketplaces: [],
    warnings: [...install.warnings],
    roots: new Map(),
    skillPaths: new Map(),
    mcpEntries: [],
  };
  if (!install.available) return result;
  const candidates = await collectPluginDirectories(install, homeDirectory, result.warnings);
  if (!candidates.length && !(await exists(install.pluginsDir))) return result;
  result.available = true;

  const homes = await homeVariants(homeDirectory);
  const pluginsConfig = object(install.config.plugins);
  const seenDirs = new Set();
  const seenNames = new Set();
  const marketplaces = new Set();

  for (const candidate of candidates) {
    if (result.plugins.length >= PLUGIN_LIMIT) break;
    if (seenDirs.has(candidate.dirName)) continue;
    const foundManifest = await findPluginManifest(candidate.realPath);
    if (!foundManifest) continue;
    seenDirs.add(candidate.dirName);

    const manifest = foundManifest.read.status === "ok" ? object(foundManifest.read.value) : {};
    if (!["ok", "missing"].includes(foundManifest.read.status)) {
      result.warnings.push(readStatusMessage(`Antigravity 插件 ${candidate.dirName} 的清单`, foundManifest.read.status));
    }
    const logicalName = text(manifest.name, 80) || candidate.dirName;
    const nameKey = logicalName.toLowerCase();
    // Per plugin/SKILL.md: global unique namespace, first discovered wins.
    if (seenNames.has(nameKey)) continue;
    seenNames.add(nameKey);

    const configEntry = object(pluginsConfig[candidate.dirName]);
    const installedFrom = object(configEntry.installedFrom);
    const marketplace = text(installedFrom.marketplace, 80) || (candidate.builtin ? "antigravity-builtin" : "local");
    if (installedFrom.marketplace) marketplaces.add(marketplace);

    const enabled = pluginEnabledState(candidate.dirName, manifest, pluginsConfig);
    const skillsRoot = await resolveInside(candidate.realPath, "skills");
    const skillDirectories = skillsRoot
      ? await findSkillDirectories(skillsRoot, candidate.realPath, { limit: COMPONENT_LIMIT })
      : [];
    const agents = await listMarkdownNames(candidate.realPath, "agents");
    const mcp = await readPluginMcp(candidate.realPath);
    const hasHooks = Boolean(await resolveInside(candidate.realPath, "hooks.json"));

    const key = `antigravity:${createHash("sha256").update(`${candidate.dirName}:${candidate.builtin ? "builtin" : "user"}`).digest("hex").slice(0, 16)}`;
    const author = typeof manifest.author === "string" ? manifest.author : object(manifest.author).name;
    const plugin = {
      id: candidate.dirName,
      key,
      agentId: "antigravity",
      kind: "plugin",
      name: logicalName,
      marketplace,
      displayName: text(manifest.displayName, 80) || logicalName,
      shortDescription: text(manifest.description, 400),
      longDescription: "",
      category: "",
      developerName: text(author, 80),
      brandColor: null,
      capabilities: [],
      keywords: (Array.isArray(manifest.keywords) ? manifest.keywords : [])
        .map((item) => text(item, 40))
        .filter(Boolean)
        .slice(0, 12),
      license: text(manifest.license, 40),
      homepage: safeHttpsUrl(manifest.homepage),
      version: text(String(manifest.version ?? installedFrom.version ?? ""), 64),
      versions: [],
      enabled,
      configured: Object.hasOwn(pluginsConfig, candidate.dirName),
      installed: true,
      scope: candidate.builtin ? "managed" : "user",
      projectPath: null,
      source: candidate.builtin ? "antigravity-builtin-plugins" : "antigravity-plugins",
      manifestStatus: foundManifest.read.status,
      components: {
        skills: skillDirectories.map((item) => item.name).sort((left, right) => left.localeCompare(right)),
        agents,
        commands: [],
        mcpServers: mcp.summaries,
        apps: [],
        hooks: hasHooks,
      },
      logo: null,
      logoDark: null,
      composerIcon: null,
    };
    result.roots.set(key, candidate.realPath);
    result.skillPaths.set(key, skillDirectories);
    result.plugins.push(plugin);

    if (enabled !== false && mcp.entries.length) {
      for (const entry of mcp.entries) {
        result.mcpEntries.push({
          name: entry.name,
          config: entry.config,
          agentId: "antigravity",
          scope: "user",
          projectPath: null,
          source: compactHomePath(entry.file, homes),
          format: "json",
        });
      }
    }
  }

  result.marketplaces = [...marketplaces].sort().map((name) => ({ name, sourceType: "marketplace" }));
  return result;
}

// ---------------------------------------------------------------------------
// Skills adapter (~/.gemini/config/skills, ~/.agents/skills, skills.json, enabled plugins)

async function discoverAntigravitySkills(root, filters = null) {
  const entries = (await readdir(root, { withFileTypes: true }).catch(() => []))
    .filter((entry) => !entry.name.startsWith(".") && (entry.isDirectory() || entry.isSymbolicLink()))
    .sort((left, right) => left.name.localeCompare(right.name))
    .slice(0, SKILL_LIMIT);
  const found = [];
  for (const entry of entries) {
    const skillPath = path.join(root, entry.name);
    if (filters) {
      if (!matchesIncludeOnly(entry.name, entry.name, filters.includeOnly)) continue;
      if (matchesExclude(entry.name, skillPath, filters.exclude)) continue;
      if (filters.inheritFilters.some((filter) => !matchesInheritFilter(entry.name, skillPath, filter))) continue;
    }
    const realPath = await realpathOrNull(skillPath);
    if (!realPath || !(await stat(realPath).catch(() => null))?.isDirectory()) continue;
    if (!(await exists(path.join(skillPath, "SKILL.md")))) continue;
    found.push({ skillPath, realPath });
  }
  return found;
}

function pluginFacts(plugin) {
  return {
    name: plugin.name,
    displayName: plugin.displayName || plugin.name,
    marketplace: plugin.marketplace,
    builtin: plugin.scope === "managed",
    version: plugin.version || null,
  };
}

export function antigravityPluginLabel(facts) {
  const name = facts.displayName || facts.name;
  return facts.builtin ? `Antigravity 内置插件 ${name}` : `Antigravity 插件 ${name}`;
}

/**
 * Skill adapter for `server/agent-adapters.mjs`:
 * - `~/.gemini/config/skills` (writable user skills, highest precedence)
 * - `~/.agents/skills` (shared library, natively loaded)
 * - Optional declared directories from `~/.gemini/config/skills.json` (read-only)
 * - Enabled Antigravity plugins' skills (read-only `antigravity-plugin`)
 *
 * Built-in standalone skills (`~/.gemini/antigravity/builtin/skills/`) are intentionally omitted.
 */
export async function antigravitySkillSources(homeDirectory = homedir()) {
  const install = await resolveAntigravityInstall(homeDirectory);
  if (!install.available) return { available: false, sources: [], warnings: [], installRoot: null };

  const warnings = [...install.warnings];
  const sources = [];

  sources.push({
    path: install.skillsDir,
    readOnly: false,
    label: "",
    precedence: 3,
    scope: "global",
    firstWins: false,
    discover: () => discoverAntigravitySkills(install.skillsDir),
    annotate: async (instance) => {
      Object.assign(instance, { source: "local", sourceLabel: "" });
    },
  });

  if (await exists(install.sharedSkillsDir)) {
    sources.push({
      path: install.sharedSkillsDir,
      readOnly: false,
      label: "~/.agents/skills",
      precedence: 2,
      scope: "global",
      firstWins: false,
      discover: () => discoverAntigravitySkills(install.sharedSkillsDir),
      annotate: async (instance) => {
        Object.assign(instance, { source: "agents-skills-personal", sourceLabel: "~/.agents/skills" });
      },
    });
  }

  if (await exists(install.skillsJsonPath)) {
    const declared = await resolveDeclaredEntries(install.skillsJsonPath, homeDirectory, warnings, "Antigravity skills.json");
    for (const entry of declared) {
      if (entry.realDirectory === (await realpathOrNull(install.skillsDir)) || entry.realDirectory === (await realpathOrNull(install.sharedSkillsDir))) {
        continue;
      }
      sources.push({
        path: entry.directory,
        readOnly: true,
        label: "skills.json",
        precedence: 2,
        scope: "global",
        firstWins: false,
        discover: () => discoverAntigravitySkills(entry.directory, entry),
        annotate: async (instance) => {
          Object.assign(instance, { source: "antigravity-declared", sourceLabel: "skills.json", readOnly: true, managed: true });
        },
      });
    }
  }

  const pluginScan = await scanAntigravityPlugins(homeDirectory);
  warnings.push(...pluginScan.warnings);
  const pluginSkillItems = [];
  for (const plugin of pluginScan.plugins) {
    if (plugin.enabled === false) continue;
    for (const skill of pluginScan.skillPaths.get(plugin.key) || []) {
      if (pluginSkillItems.length >= SKILL_LIMIT) break;
      const realPath = await realpathOrNull(skill.path);
      pluginSkillItems.push({ skillPath: skill.path, realPath, plugin: pluginFacts(plugin) });
    }
  }
  if (pluginSkillItems.length) {
    const pluginRoot = (await exists(install.pluginsDir)) ? install.pluginsDir : install.configDir;
    sources.push({
      path: pluginRoot,
      readOnly: true,
      label: "插件自带",
      precedence: 1,
      scope: "global",
      firstWins: false,
      discover: async () => pluginSkillItems,
      annotate: async (instance, _skillPath, found) => {
        const plugin = found?.plugin;
        Object.assign(instance, {
          source: ANTIGRAVITY_PLUGIN_SOURCE,
          managed: true,
          readOnly: true,
          sourceLabel: plugin ? antigravityPluginLabel(plugin) : "插件自带",
          ...(plugin ? { plugin } : {}),
        });
      },
    });
  }

  return {
    available: true,
    sources,
    installRoot: install.skillsDir,
    copyOnly: false,
    refuseInstall: null,
    warnings: [...new Set(warnings)],
    install: { version: install.version, managedBy: [] },
  };
}

// ---------------------------------------------------------------------------
// MCP entries (global mcp_config.json + enabled plugins' mcp_config.json)

/** Raw MCP server entries for `server/mcp-inventory.mjs` (callers must summarize or mask). */
export async function antigravityMcpEntries(homeDirectory = homedir()) {
  const install = await resolveAntigravityInstall(homeDirectory);
  if (!install.available) return { entries: [], warnings: [] };
  const warnings = [];
  const entries = [];
  const seenNames = new Set();

  const read = await readBoundedJson(install.mcpConfigPath, CONFIG_LIMIT);
  if (read.status === "ok") {
    for (const [name, config] of Object.entries(object(object(read.value).mcpServers)).slice(0, COMPONENT_LIMIT)) {
      const cleanName = identifier(name);
      if (!cleanName) continue;
      seenNames.add(cleanName);
      entries.push({
        name: cleanName,
        config: object(config),
        agentId: "antigravity",
        scope: "user",
        projectPath: null,
        source: "~/.gemini/config/mcp_config.json",
        format: "json",
      });
    }
  } else if (read.status !== "missing") {
    warnings.push(readStatusMessage("Antigravity mcp_config.json", read.status));
  }

  const plugins = await scanAntigravityPlugins(homeDirectory).catch(() => ({ mcpEntries: [], warnings: [] }));
  for (const entry of plugins.mcpEntries || []) {
    if (seenNames.has(entry.name)) continue;
    seenNames.add(entry.name);
    entries.push(entry);
  }
  return { entries, warnings };
}

/**
 * Cached MCP tool names per server from `~/.gemini/antigravity/mcp/<server>/*.json`
 * (and `antigravity-cli/mcp/`). Reads file names only, never schema contents.
 */
export async function antigravityCachedMcpTools(homeDirectory = homedir()) {
  const byServer = new Map();
  for (const root of [path.join(antigravityAppDataDir(homeDirectory), "mcp"), path.join(antigravityCliDataDir(homeDirectory), "mcp")]) {
    const servers = await readdir(root, { withFileTypes: true }).catch(() => []);
    for (const server of servers.slice(0, 100)) {
      if (!server.isDirectory() || server.name.startsWith(".") || !identifier(server.name)) continue;
      const files = await readdir(path.join(root, server.name), { withFileTypes: true }).catch(() => []);
      const tools = byServer.get(server.name) || new Set();
      for (const file of files.slice(0, COMPONENT_LIMIT)) {
        if (!file.isFile() || !file.name.endsWith(".json") || file.name.startsWith(".")) continue;
        const toolName = file.name.slice(0, -5);
        if (/^[\w.:-]{1,120}$/u.test(toolName)) tools.add(toolName);
      }
      if (tools.size) byServer.set(server.name, tools);
    }
  }
  return new Map([...byServer.entries()].map(([server, tools]) => [server, [...tools].sort((left, right) => left.localeCompare(right))]));
}

// ---------------------------------------------------------------------------
// Read-only settings summary & permission helpers

const row = (label, value) => ({ label, value: multilineText(String(value), 4_000) });
const yesNo = (value) => (value === true ? "是" : value === false ? "否" : "未设置");
const translated = (map, value) =>
  typeof value === "string" && value
    ? map[value]
      ? `${map[value]}（${text(value, 64)}）`
      : safeValue(value)
    : "未设置（使用默认）";

function safeValue(value) {
  if (typeof value !== "string" || !value.trim()) return "未设置";
  const trimmed = value.trim();
  return /^[\p{L}\p{N}][\p{L}\p{N}._:/ -]{0,63}$/u.test(trimmed) && !trimmed.split(/[-._:/ ]+/u).some(isTokenLike)
    ? trimmed
    : MASK;
}

function maskGrant(rule, homes) {
  const trimmed = String(rule || "").slice(0, 2_000).trim();
  const match = trimmed.match(/^([A-Za-z][\w-]{0,63})\(([\s\S]*)\)$/u);
  if (!match) return text(maskCommandLine(trimmed, homes), 200);
  return text(`${match[1]}(${maskCommandLine(match[2], homes)})`, 300);
}

/** Summarizes hook names and active event types from `~/.gemini/config/hooks.json`. */
export async function readAntigravityHooks(homeDirectory = homedir()) {
  const read = await readBoundedJson(path.join(antigravityConfigDir(homeDirectory), "hooks.json"), CONFIG_LIMIT);
  if (read.status !== "ok") return [];
  const hooks = [];
  for (const [name, raw] of Object.entries(object(read.value)).slice(0, 100)) {
    if (!identifier(name)) continue;
    const spec = object(raw);
    const events = Object.keys(spec).filter((key) => HOOK_EVENTS.has(key) && Array.isArray(spec[key]) && spec[key].length);
    hooks.push({
      name: text(name, 80),
      enabled: spec.enabled !== false,
      events,
    });
  }
  return hooks;
}

/** Key settings of Antigravity as safe Chinese rows (for `server/agent-settings.mjs`). */
export async function antigravitySettingsDetail(homeDirectory = homedir(), homes = [homeDirectory]) {
  const install = await resolveAntigravityInstall(homeDirectory);
  if (!install.available) return null;

  const settings = object(install.config.userSettings);
  const grants = object(settings.globalPermissionGrants);
  const formatGrants = (list) =>
    (Array.isArray(list) ? list : [])
      .filter((item) => typeof item === "string")
      .slice(0, 50)
      .map((item) => maskGrant(item, homes));

  const [mcp, hooks, plugins, projectEntries, hasCliSettings] = await Promise.all([
    antigravityMcpEntries(homeDirectory),
    readAntigravityHooks(homeDirectory),
    scanAntigravityPlugins(homeDirectory),
    readdir(install.projectsDir, { withFileTypes: true }).catch(() => []),
    exists(install.cliSettingsPath),
  ]);

  const projectCount = projectEntries.filter((entry) => entry.isFile() && entry.name.endsWith(".json")).slice(0, PROJECT_LIMIT).length;
  const enabledPlugins = plugins.plugins.filter((plugin) => plugin.enabled === true).length;
  const hookSummary = hooks.length
    ? hooks.map((item) => `${item.name}${item.enabled ? "" : "（已停用）"}${item.events.length ? `：${item.events.join("、")}` : ""}`).join("\n")
    : "未配置";

  const rows = [
    row("权限预设", translated(PERMISSION_PRESETS, settings.permissionPreset)),
    row("命令执行策略", translated(AUTO_EXECUTION_POLICIES, settings.autoExecutionPolicy)),
    row("终端沙箱", yesNo(settings.enableTerminalSandbox)),
    row("非工作区文件访问", translated(ACCESS_POLICIES, settings.nonWorkspaceFileAccessPolicy)),
    row("产物评审模式", translated(ARTIFACT_REVIEW_MODES, settings.artifactReviewMode)),
    row("浏览器 JS 策略", translated(BROWSER_JS_POLICIES, settings.browserJsExecutionPolicy)),
    row("全局放行规则", formatGrants(grants.allow).join("\n") || "无"),
    ...(formatGrants(grants.deny).length ? [row("全局拒绝规则", formatGrants(grants.deny).join("\n"))] : []),
    row("主题", translated(THEME_MODES, settings.themeMode)),
    row("MCP 服务数", mcp.entries.length),
    row("已启用插件", plugins.plugins.length ? `${enabledPlugins} / ${plugins.plugins.length}` : "无"),
    row("Hooks", hookSummary),
    row("项目配置数", projectCount),
    row("CLI 独立设置", hasCliSettings ? "已配置（~/.gemini/antigravity-cli/settings.json）" : "未配置"),
  ];

  return {
    title: "Antigravity 配置",
    location: "~/.gemini/config/config.json",
    rows,
  };
}

/**
 * Read-only allow-rule check for `server/cli-tools.mjs` (`globalPermissionGrants.allow`
 * entries like `command(lark-cli)` or `command(/opt/homebrew/bin/lark-cli)`).
 */
export async function antigravityAllowRules(homeDirectory = homedir()) {
  const read = await readBoundedJson(path.join(antigravityConfigDir(homeDirectory), "config.json"), CONFIG_LIMIT);
  if (read.status !== "ok") return { check: () => "n/a", commands: new Set() };
  const settings = object(object(read.value).userSettings);
  const allow = (Array.isArray(object(settings.globalPermissionGrants).allow) ? settings.globalPermissionGrants.allow : [])
    .filter((item) => typeof item === "string")
    .slice(0, 5_000);
  const commands = new Set();
  for (const item of allow) {
    const match = item.trim().match(/^command\(([^)\s]+)/u);
    if (!match) continue;
    const base = path.basename(match[1]);
    if (/^[\w.+-]{1,64}$/u.test(base)) commands.add(base);
  }
  const eager = settings.autoExecutionPolicy === "CASCADE_COMMANDS_AUTO_EXECUTION_EAGER";
  return {
    check: (command) => (eager || commands.has(command) ? "present" : "missing"),
    commands,
  };
}

/**
 * Safe permission grant rows for `server/agent-tools.mjs` (`globalPermissionGrants`,
 * `hooks.json`, and cached MCP tool lists).
 */
export async function antigravityToolData(homeDirectory = homedir(), homes = [homeDirectory]) {
  const install = await resolveAntigravityInstall(homeDirectory);
  if (!install.available) return { available: false, permissions: [], hooks: [], cachedMcpTools: new Map() };
  const settings = object(install.config.userSettings);
  const grants = object(settings.globalPermissionGrants);
  const permissions = [];
  if (typeof settings.permissionPreset === "string") {
    permissions.push({ name: "权限预设", enabled: null, description: translated(PERMISSION_PRESETS, settings.permissionPreset) });
  }
  if (typeof settings.autoExecutionPolicy === "string") {
    permissions.push({ name: "命令执行策略", enabled: null, description: translated(AUTO_EXECUTION_POLICIES, settings.autoExecutionPolicy) });
  }
  if (typeof settings.enableTerminalSandbox === "boolean") {
    permissions.push({ name: "终端沙箱", enabled: settings.enableTerminalSandbox, description: settings.enableTerminalSandbox ? "已开启" : "已关闭" });
  }
  for (const [key, enabled, label] of [["allow", true, "允许"], ["ask", null, "询问"], ["deny", false, "拒绝"]]) {
    for (const rule of (Array.isArray(grants[key]) ? grants[key] : []).slice(0, 200)) {
      if (typeof rule === "string") permissions.push({ name: maskGrant(rule, homes), enabled, description: label });
    }
  }
  const [hooks, cachedMcpTools] = await Promise.all([
    readAntigravityHooks(homeDirectory),
    antigravityCachedMcpTools(homeDirectory),
  ]);
  return { available: true, permissions, hooks, cachedMcpTools };
}
