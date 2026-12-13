import { createHash, randomUUID } from "node:crypto";
import { createReadStream, realpathSync } from "node:fs";
import {
  appendFile,
  cp,
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import http from "node:http";
import { spawn } from "node:child_process";
import { Worker } from "node:worker_threads";
import { unzipSync, zipSync } from "fflate";
import { scanSmartOrder, scanSmartOrderConnectors } from "./smartorder.mjs";
import { containsChinese } from "./skill-metadata.mjs";
import { parseFrontmatter } from "./frontmatter.mjs";
import { ACTIVITY_WINDOW_DAYS, scanAgentActivity } from "./agents-activity.mjs";
import { AGENT_APPS, defaultApplicationDirectories, hasAgentIcon } from "./agent-icons.mjs";
import { contentHash } from "./fs-links.mjs";
import { createInsightRoutes, INSIGHT_ROUTE_PREFIXES, INSIGHT_ROUTES } from "./insight-routes.mjs";
import { discoverAgents } from "./agent-discovery.mjs";
import { remedyForSecret, secretsGuide } from "./remedies.mjs";
import { buildSecretsInventory } from "./secrets-inventory.mjs";
import { skillUsageStats } from "./usage-query.mjs";
import { createManageRoutes, MANAGE_ROUTES } from "./manage-routes.mjs";
import { applyPrecedence, SKILL_ADAPTERS } from "./agent-adapters.mjs";
import { detectInstalledAgents, INSTALL_EVIDENCE } from "./agent-detection.mjs";
import { isSensitiveCapabilityPath, scanWorkBuddyExperts } from "./workbuddy-experts.mjs";
import { workBuddyPluginSkillSource } from "./workbuddy-plugin-skills.mjs";
import { readWorkBuddyExpertUsage } from "./workbuddy-usage.mjs";
import { scanHermesProfiles } from "./hermes.mjs";
import { scanOpenClawAgents } from "./openclaw.mjs";
import { scanRaccoonExperts } from "./office-raccoon.mjs";
import {
  compactHomeInText,
  compactHomePath,
  createdAtOf,
  homeVariants,
  isWithin,
} from "./fs-safe.mjs";
import { maskConfig } from "./config-mask.mjs";
import {
  buildSharedRoots,
  classifyInstanceSource,
  dedupeAgentInstances,
  duplicatesFor,
  markSharedInstances,
  primaryStatusFor,
} from "./skill-status.mjs";
import { emptyCodexConnectors, scanIntegrations } from "./integrations.mjs";
import { createCachedLoader } from "./cached-loader.mjs";
import { buildConfigDetail, cleanText } from "./config-detail.mjs";
import { planTargetWrites, publicAction, publicPlan } from "./sync-targets.mjs";
import { copySkillTree } from "./skill-copy.mjs";
import { errorCode } from "./plan-store.mjs";
import { scrubTokens } from "./redact.mjs";
import { parseEventsQuery, readChangeEvents } from "./change-events.mjs";
import { DEFAULT_LIBRARY_SETTINGS, mergeLibrarySettings, normalizeLibrarySettings } from "./library-settings.mjs";

export { compareVersions } from "./skill-status.mjs";
export { parseFrontmatter } from "./frontmatter.mjs";
export { scanWorkBuddyExperts } from "./workbuddy-experts.mjs";
export { scanHermesProfiles } from "./hermes.mjs";

const HOME_DIRECTORY = homedir();
const REAL_HOME_DIRECTORY = (() => {
  try {
    return realpathSync(HOME_DIRECTORY);
  } catch {
    return HOME_DIRECTORY;
  }
})();
const STATE_DIRECTORY = path.join(HOME_DIRECTORY, ".agent-skill-manager");
const CONFIG_FILE = path.join(STATE_DIRECTORY, "config.json");
const HISTORY_FILE = path.join(STATE_DIRECTORY, "history.jsonl");
const BACKUP_DIRECTORY = path.join(STATE_DIRECTORY, "backups");
const IMPORT_DIRECTORY = path.join(STATE_DIRECTORY, "imports");
const FINGERPRINT_CACHE_FILE = path.join(
  STATE_DIRECTORY,
  "fingerprint-cache.json",
);
const SERVER_PORT = Number(process.env.SKILL_MANAGER_PORT || 43110);
const SERVER_HOST = process.env.SKILL_MANAGER_HOST || "127.0.0.1";
const SCAN_CACHE_TTL = 5 * 60_000;
const CAPABILITY_CACHE_TTL = 2 * 60_000;
const INTEGRATIONS_CACHE_TTL = 60_000;
const ACTIVITY_CACHE_TTL = 10 * 60_000;
const PRIMARY_AGENT_LIMIT = 4;
const PLUGIN_ASSET_LIMIT = 2_000_000;
const PLUGIN_ASSET_TYPES = new Map([
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
]);
const FINGERPRINT_CACHE_LIMIT = 4_000;
const SKILL_ENTRY_LIMIT = 1_500;
const SKILL_CONTENT_LIMIT = 2_000_000;
const SKILL_IMAGE_PREVIEW_LIMIT = 20_000_000;
const SKILL_ARCHIVE_LIMIT = 25_000_000;
const SKILL_UNPACKED_LIMIT = 100_000_000;
const ALLOWED_ORIGINS = new Set(
  (process.env.SKILL_MANAGER_ORIGINS ||
    "http://localhost:3000,http://127.0.0.1:3000")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
);

const IGNORED_DIRECTORIES = new Set([
  ".backup",
  ".backups",
  ".git",
  ".svn",
  ".cache",
  ".DS_Store",
  ".mypy_cache",
  ".nox",
  ".pytest_cache",
  ".ruff_cache",
  ".tox",
  ".venv",
  "node_modules",
  "venv",
  "__pycache__",
]);

const IMAGE_MIME_TYPES = new Map([
  [".avif", "image/avif"],
  [".bmp", "image/bmp"],
  [".gif", "image/gif"],
  [".ico", "image/x-icon"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".webp", "image/webp"],
]);

export const AGENT_CATALOG = [
  {
    id: "codex",
    name: "Codex",
    shortName: "CX",
    color: "#8fc9ef",
    paths: [
      "~/.codex/skills",
      "~/.agents/skills",
      "~/.codex/vendor_imports/skills",
    ],
  },
  {
    id: "claude",
    name: "Claude Code",
    shortName: "CC",
    color: "#c7b7ef",
    paths: ["~/.claude/skills"],
  },
  {
    id: "workbuddy",
    name: "WorkBuddy",
    shortName: "WB",
    color: "#78d4c7",
    paths: ["~/.workbuddy/skills", "~/.workbuddy/connectors/skills"],
  },
  {
    id: "cursor",
    name: "Cursor",
    shortName: "CR",
    color: "#8fd0ae",
    paths: ["~/.cursor/skills"],
  },
  {
    id: "smartorder",
    name: "订单来了",
    shortName: "订",
    color: "#9abbd6",
    paths: ["~/.smartorder/skills"],
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    shortName: "GM",
    color: "#9ebbf4",
    paths: ["~/.gemini/skills"],
  },
  {
    id: "kiro",
    name: "Kiro",
    shortName: "KI",
    color: "#d0afe8",
    paths: ["~/.kiro/skills"],
  },
  {
    id: "trae",
    name: "Trae",
    shortName: "TR",
    color: "#7bcbd5",
    paths: ["~/.trae/skills"],
  },
  {
    id: "opencode",
    name: "OpenCode",
    shortName: "OC",
    color: "#d8d6ce",
    paths: ["~/.config/opencode/skills", "~/.opencode/skills"],
  },
  {
    id: "windsurf",
    name: "Windsurf",
    shortName: "WS",
    color: "#70cfa5",
    paths: ["~/.windsurf/skills"],
  },
  {
    id: "cline",
    name: "Cline",
    shortName: "CL",
    color: "#d8c08a",
    paths: ["~/.cline/skills"],
  },
  {
    id: "roo-code",
    name: "Roo Code",
    shortName: "RO",
    color: "#d1afd7",
    paths: ["~/.roo/skills", "~/.roo-code/skills"],
  },
  {
    id: "codebuddy",
    name: "CodeBuddy",
    shortName: "CB",
    color: "#bfd49b",
    paths: ["~/.codebuddy/skills"],
  },
  {
    id: "qwen-code",
    name: "Qwen Code",
    shortName: "QW",
    color: "#a995df",
    paths: ["~/.qwen/skills", "~/.qwen-code/skills"],
  },
  {
    id: "copilot",
    name: "GitHub Copilot",
    shortName: "GH",
    color: "#aeb7d4",
    paths: ["~/.copilot/skills", "~/.github/copilot/skills"],
  },
  // Adapter-backed agents: skill roots, precedence and install policy come from
  // server/agent-adapters.mjs; `paths[0]` is only the default install location.
  {
    id: "hermes",
    name: "Hermes Agent",
    shortName: "HM",
    color: "#e4b86a",
    paths: ["~/.hermes/skills"],
  },
  {
    id: "openclaw",
    name: "OpenClaw",
    shortName: "OCL",
    color: "#e8836b",
    paths: ["~/.openclaw/skills"],
  },
  {
    id: "qclaw",
    name: "QClaw",
    shortName: "QC",
    color: "#6fa8f5",
    paths: ["~/.qclaw/skills"],
  },
  {
    id: "office-raccoon",
    name: "办公小浣熊",
    shortName: "浣",
    color: "#f2b56b",
    paths: ["~/.box-agent/skills"],
  },
  {
    id: "antigravity",
    name: "Antigravity",
    shortName: "AG",
    color: "#7ec4f2",
    paths: ["~/.gemini/config/skills"],
  },
];

const LEGACY_AGENT_COLORS = new Map([
  ["codex", "#d7f56d"],
  ["claude", "#ff7a4d"],
  ["workbuddy", "#74c7ec"],
  ["cursor", "#65d6b4"],
  ["gemini", "#8ab4f8"],
  ["kiro", "#c6a5f7"],
  ["trae", "#54d8d0"],
  ["opencode", "#d8d6ce"],
  ["windsurf", "#47d7a2"],
  ["cline", "#f2a94f"],
  ["roo-code", "#ff8a72"],
  ["codebuddy", "#f0ce5a"],
  ["qwen-code", "#a98cf3"],
  ["copilot", "#b1a3d8"],
]);

const AGENT_FALLBACK_COLORS = [
  "#8fc9ef",
  "#c7b7ef",
  "#78d4c7",
  "#aeb7d4",
];

const DEFAULT_CONFIG = {
  version: 3,
  syncMode: "copy",
  // New installs start with the shared library and auto-link on (server/library-settings.mjs).
  library: DEFAULT_LIBRARY_SETTINGS,
  // No placeholder Agents: only installed ones are offered (v0.3, review issue 3).
  agents: [],
  visibleAgentIds: [],
  dismissedAgentIds: [],
  // A fresh install waits for the first-run notice before its first automatic check.
  network: { updateChecks: true, noticeSeenAt: null },
};

// Configs from before 0.3 had no `network`: their users already ran update checks, so no notice wait.
const NOTICE_BEFORE_03 = "before-0.3";

/**
 * config.network (v0.3, review issue 11): `updateChecks` (default true; 自动检查更新) switches
 * the automatic checks (agent versions at start-up and daily); `noticeSeenAt`: when the user
 * saw the first-run notice — automatic checks also wait for it. Checks the user starts
 * (立即检查, skill update checks) always run; SKILL_MANAGER_UPDATES_OFFLINE=1 stops everything.
 */
function normalizeNetwork(input) {
  const network = input?.network;
  if (!network || typeof network !== "object" || Array.isArray(network)) return { updateChecks: true, noticeSeenAt: input ? NOTICE_BEFORE_03 : null };
  const seen = typeof network.noticeSeenAt === "string" && network.noticeSeenAt.length <= 40 ? network.noticeSeenAt : null;
  return { updateChecks: network.updateChecks !== false, noticeSeenAt: seen };
}

/** PUT /api/config `network: { updateChecks?, noticeSeen? }`: the server stamps noticeSeenAt once. */
function mergeNetwork(previous, input) {
  const base = previous || { updateChecks: true, noticeSeenAt: null };
  if (!input || typeof input !== "object" || Array.isArray(input)) return base;
  return {
    updateChecks: typeof input.updateChecks === "boolean" ? input.updateChecks : base.updateChecks,
    noticeSeenAt: base.noticeSeenAt || (input.noticeSeen === true ? new Date().toISOString() : null),
  };
}

// The last loaded network settings: read by every check (the switch works without a restart).
let networkSettings = null;
const envOffline = () => process.env.SKILL_MANAGER_UPDATES_OFFLINE === "1";
/** Automatic checks: "off" when 自动检查更新 is off, "waiting-notice" until the first-run notice is seen. */
const autoCheckState = () => (networkSettings?.updateChecks === false ? "off" : networkSettings?.noticeSeenAt ? "on" : "waiting-notice");
/** GET /api/config also says whether the environment variable keeps checks off anyway. */
const publicConfig = (config) => ({ ...config, network: { ...config.network, envOffline: envOffline() } });

let cachedScan = null;
let cachedScanAt = 0;
let cachedCapabilityProducts = null;
let cachedCapabilityProductsAt = 0;
let pendingScan = null;
let scanGeneration = 0;
let fingerprintCacheLoaded = false;
let fingerprintCacheDirty = false;
let fingerprintCacheLoadPromise = null;
const fingerprintCache = new Map();
const importedSkills = new Map();

function expandHome(inputPath) {
  if (inputPath === "~") return HOME_DIRECTORY;
  if (inputPath.startsWith("~/")) {
    return path.join(HOME_DIRECTORY, inputPath.slice(2));
  }
  return path.resolve(inputPath);
}

function compactHome(inputPath) {
  for (const home of [HOME_DIRECTORY, REAL_HOME_DIRECTORY]) {
    if (inputPath === home) return "~";
    if (inputPath.startsWith(`${home}${path.sep}`)) {
      return `~/${inputPath.slice(home.length + 1).split(path.sep).join("/")}`;
    }
  }
  return inputPath;
}

function invalidateScanCache() {
  cachedScan = null;
  cachedScanAt = 0;
  scanGeneration += 1;
}

function publicCapability(capability) {
  const publicValue = { ...capability };
  delete publicValue.rootPath;
  delete publicValue.virtualFiles;
  delete publicValue.allowedFiles;
  return publicValue;
}

// Expert usage comes from WorkBuddy's SQLite database; it is cached separately (10 min).
const expertUsageLoader = createCachedLoader(() => readWorkBuddyExpertUsage(HOME_DIRECTORY), {
  ttlMs: 10 * 60_000,
});

async function getCapabilityProducts(force = false) {
  if (
    !force &&
    cachedCapabilityProducts &&
    Date.now() - cachedCapabilityProductsAt < CAPABILITY_CACHE_TTL
  ) {
    return cachedCapabilityProducts;
  }
  const usage = await expertUsageLoader.get(force).catch(() => null);
  const products = await Promise.all([
    scanWorkBuddyExperts(HOME_DIRECTORY, { usage }),
    scanHermesProfiles(HOME_DIRECTORY),
    scanOpenClawAgents("openclaw", HOME_DIRECTORY),
    scanOpenClawAgents("qclaw", HOME_DIRECTORY),
    scanRaccoonExperts(HOME_DIRECTORY),
  ]);
  cachedCapabilityProducts = products;
  cachedCapabilityProductsAt = Date.now();
  return products;
}

/** createdAt / updatedAt / lastUsedAt for sorting experts and profiles (folder times as fallback). */
async function withItemTimes(product) {
  const items = await Promise.all(
    product.items.map(async (item) => {
      const info = !item.createdAt || !item.updatedAt ? await lstat(item.rootPath).catch(() => null) : null;
      return {
        ...item,
        createdAt: item.createdAt || createdAtOf(info),
        updatedAt: item.updatedAt || (info ? new Date(info.mtimeMs).toISOString() : null),
        lastUsedAt: item.lastUsedAt || item.used?.lastUsedAt || null,
      };
    }),
  );
  return { ...product, items };
}

function publicProduct(product) {
  const publicValue = { ...product, items: product.items.map(publicCapability) };
  delete publicValue.assets;
  return publicValue;
}

export async function scanCapabilityCatalog(
  homeDirectory = HOME_DIRECTORY,
  { force = false } = {},
) {
  const products =
    homeDirectory === HOME_DIRECTORY
      ? await getCapabilityProducts(force)
      : await Promise.all([
          scanWorkBuddyExperts(homeDirectory),
          scanHermesProfiles(homeDirectory),
          scanOpenClawAgents("openclaw", homeDirectory),
          scanOpenClawAgents("qclaw", homeDirectory),
          scanRaccoonExperts(homeDirectory),
        ]);
  const availableProducts = await Promise.all(products.filter((product) => product.available).map(withItemTimes));
  return {
    products: availableProducts.map(publicProduct),
    totals: {
      products: availableProducts.length,
      profiles: availableProducts.reduce(
        (sum, product) => sum + product.itemCount,
        0,
      ),
      members: availableProducts.reduce(
        (sum, product) => sum + product.memberCount,
        0,
      ),
    },
    scannedAt: new Date().toISOString(),
  };
}

/** GET /api/secrets: names, locations and storage of credentials (never values). */
async function secretsInventory() {
  const scan = await getScan().catch(() => null);
  const directories = new Map();
  for (const skill of scan?.skills || []) {
    for (const instance of skill.instances) {
      const directory = expandHome(instance.path);
      const entry = directories.get(directory) || { directory, name: skill.name, agentIds: [] };
      if (!entry.agentIds.includes(instance.agentId)) entry.agentIds.push(instance.agentId);
      directories.set(directory, entry);
    }
  }
  const homes = [HOME_DIRECTORY, REAL_HOME_DIRECTORY];
  const inventory = await buildSecretsInventory({ homeDirectory: HOME_DIRECTORY, homes, stateDirectory: STATE_DIRECTORY, skillDirectories: [...directories.values()] });
  return { ...inventory, guide: secretsGuide(inventory.items, { homes }), items: inventory.items.map((item) => ({ ...item, remedy: remedyForSecret(item, { homes }) })) };
}

const DISCOVERY_FILE = path.join(STATE_DIRECTORY, "discovery.json");
const DISCOVERY_INTERVAL_MS = 24 * 60 * 60_000;

/**
 * GET /api/agents/discover: the scan for unknown Agents runs on demand (`force`) or when the
 * last result is older than a day, not at every launch (review issue 12). The cached result
 * is filtered again on read, so ignoring a candidate or adding it as an Agent shows at once.
 */
async function discoverAgentsDaily({ force = false } = {}) {
  const config = await loadConfig();
  const cached = force ? null : await readJsonFile(DISCOVERY_FILE, null).catch(() => null);
  const fresh = cached?.checkedAt && Date.now() - Date.parse(cached.checkedAt) < DISCOVERY_INTERVAL_MS && Array.isArray(cached.candidates);
  let result = fresh ? cached : null;
  if (!result) {
    const scan = await getScan();
    const found = await discoverAgents({
      homeDirectory: HOME_DIRECTORY,
      homes: [HOME_DIRECTORY, REAL_HOME_DIRECTORY],
      known: knownAgentLocations(config, scan),
      ignored: config.ignoredDiscoveries,
      applicationDirectories: applicationDirectories(),
    });
    result = { ...found, checkedAt: new Date().toISOString() };
    await mkdir(STATE_DIRECTORY, { recursive: true });
    await writeFile(DISCOVERY_FILE, `${JSON.stringify(result)}\n`, "utf8").catch(() => {});
  }
  const ignored = new Set(config.ignoredDiscoveries);
  const knownIds = new Set(config.agents.map((agent) => agent.id));
  const knownPaths = new Set(config.agents.flatMap((agent) => agent.paths));
  return {
    candidates: result.candidates.filter((candidate) => !ignored.has(candidate.path) && !knownIds.has(candidate.id) && !knownPaths.has(candidate.path)),
    truncated: Boolean(result.truncated),
    checkedAt: result.checkedAt,
    cached: Boolean(fresh),
    nextCheckAt: new Date(Date.parse(result.checkedAt) + DISCOVERY_INTERVAL_MS).toISOString(),
  };
}

/** Detected Agents the user has not acknowledged yet carry `isNew`. */
function withNewAgents(scan, config) {
  const known = new Set(config.knownAgentIds || []);
  return { ...scan, agents: scan.agents.map((agent) => ({ ...agent, isNew: Boolean((agent.installed ?? agent.available) && config.knownAgentIds && !known.has(agent.id)) })) };
}

/** Everything that already belongs to a known Agent: skill roots, ids and app bundles. */
export function knownAgentLocations(config, scan) {
  const roots = [
    ...AGENT_CATALOG.flatMap((agent) => agent.paths),
    ...config.agents.flatMap((agent) => agent.paths),
    ...(scan?.agents || []).flatMap((agent) => (agent.roots || []).map((root) => root.path)),
    "~/.agents/skills",
    // Adapter-backed products keep skills in more places than their default folder.
    "~/.hermes/skills",
    "~/.openclaw/skills",
    "~/.qclaw/skills",
    "~/.box-agent/skills",
    "~/.gemini/config/skills",
  ].filter(Boolean).map(expandHome);
  const apps = Object.values(AGENT_APPS);
  return {
    roots: [...new Set(roots)],
    ids: new Set([...AGENT_CATALOG.map((agent) => agent.id), ...config.agents.map((agent) => agent.id), "lumiclaw", "moticlaw"]),
    apps: { names: new Set(apps.flatMap((app) => app.names)), bundleIds: new Set(apps.flatMap((app) => app.bundleIds)) },
  };
}

/** Skill usage from the usage index (sort keys); empty while the index is being built. */
async function skillUsage() {
  try {
    return skillUsageStats(await getInsightRoutes().usage.getIndex());
  } catch {
    return new Map();
  }
}

const usageOf = (stats, ...names) => names.map((name) => stats.get(String(name || "").toLowerCase())).find(Boolean) || null;

/** Skills with lastUsedAt / uses30d / usesAll for sorting (any Agent, from the usage index). */
function withSkillUsage(scan, stats) {
  return {
    ...scan,
    skills: scan.skills.map((skill) => {
      const usage = usageOf(stats, skill.name, skill.instances?.[0]?.directoryName);
      return { ...skill, lastUsedAt: usage?.lastUsedAt || null, uses30d: usage?.uses30d || 0, usesAll: usage?.usesAll || 0 };
    }),
  };
}

/** A plugin was last used when any of its skills was. */
function withPluginUsage(plugins, stats) {
  return plugins.map((plugin) => {
    const days = (plugin.components?.skills || []).map((name) => usageOf(stats, name)?.lastUsedAt).filter(Boolean).sort();
    return { ...plugin, lastUsedAt: days.at(-1) || null };
  });
}

async function resolveCapability(capabilityIdValue) {
  if (!/^[a-f0-9]{20}$/u.test(String(capabilityIdValue || ""))) return null;
  const products = await getCapabilityProducts();
  for (const product of products) {
    const capability = product.items.find(
      (item) => item.id === capabilityIdValue,
    );
    if (capability) return capability;
  }
  return null;
}

async function listCapabilityFiles(capability) {
  if (capability.productId === "workbuddy") {
    const listing = await listSkillFiles(capability.rootPath);
    const entries = listing.entries.filter(
      (entry) => !isSensitiveCapabilityPath(entry.path),
    );
    return {
      ...listing,
      entries,
      fileCount: entries.filter((entry) => entry.type === "file").length,
      directoryCount: entries.filter((entry) => entry.type === "directory")
        .length,
    };
  }
  const entries = [];
  for (const filePath of capability.allowedFiles) {
    const fileStats = await stat(path.join(capability.rootPath, filePath));
    entries.push({
      path: filePath,
      name: path.basename(filePath),
      type: "file",
      size: fileStats.size,
      modifiedAt: fileStats.mtime.toISOString(),
      language: languageForFile(filePath),
      linkTarget: null,
    });
  }
  for (const [filePath, content] of capability.virtualFiles) {
    entries.push({
      path: filePath,
      name: filePath,
      type: "file",
      size: Buffer.byteLength(content),
      modifiedAt: capability.modifiedAt,
      language: "json",
      linkTarget: null,
    });
  }
  entries.sort((left, right) => {
    if (left.path === capability.primaryFilePath) return -1;
    if (right.path === capability.primaryFilePath) return 1;
    return left.path.localeCompare(right.path);
  });
  return {
    entries,
    fileCount: entries.length,
    directoryCount: 0,
    truncated: false,
  };
}

async function readCapabilityFile(capability, requestedPath) {
  const normalizedPath = String(requestedPath || "")
    .split(path.sep)
    .join("/");
  if (isSensitiveCapabilityPath(normalizedPath)) {
    throw new Error("为保护本机隐私，这类认证或会话文件不会开放预览。");
  }
  if (capability.virtualFiles.has(normalizedPath)) {
    const content = capability.virtualFiles.get(normalizedPath);
    return {
      path: normalizedPath,
      name: path.basename(normalizedPath),
      size: Buffer.byteLength(content),
      modifiedAt: capability.modifiedAt,
      language: languageForFile(normalizedPath),
      mimeType: null,
      previewKind: "text",
      content,
      previewable: true,
      reason: null,
    };
  }
  if (
    capability.allowedFiles &&
    !capability.allowedFiles.has(normalizedPath)
  ) {
    throw new Error("这个 Agent 配置文件未开放预览。");
  }
  return protectCapabilityContent(
    await readSkillFileContent(capability.rootPath, normalizedPath),
  );
}

/**
 * Expert and profile files go through the same pipeline as /api/config-detail: JSON is
 * parsed and default-deny masked, other text is redacted. Images are unaffected.
 */
function protectCapabilityContent(file) {
  if (file.previewKind !== "text" || typeof file.content !== "string") return file;
  const homes = [HOME_DIRECTORY, REAL_HOME_DIRECTORY];
  if (file.language === "json") {
    let content;
    try {
      content = `${JSON.stringify(maskConfig(JSON.parse(file.content), { homes }), null, 2)}\n`;
    } catch {
      return { ...file, content: null, previewable: false, previewKind: "unavailable", reason: "JSON 格式无效，未显示内容。" };
    }
    return { ...file, content };
  }
  return { ...file, content: cleanText(file.content, homes) };
}

async function pathExists(inputPath) {
  try {
    await lstat(inputPath);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

async function readJsonFile(filePath, fallback) {
  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT" || error instanceof SyntaxError) return fallback;
    throw error;
  }
}

export function sanitizeConfig(input) {
  const rawAgents = Array.isArray(input?.agents) ? input.agents.slice(0, 48) : [];
  const inputVersion = Number(input?.version) || 1;
  const catalogById = new Map(AGENT_CATALOG.map((agent) => [agent.id, agent]));
  const seenIds = new Set();
  const agents = rawAgents
    .map((agent, index) => {
      const candidateId = String(agent?.id || `agent-${index + 1}`)
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 32);
      let id = candidateId || `agent-${index + 1}`;
      let suffix = 2;
      while (seenIds.has(id)) {
        id = `${candidateId || "agent"}-${suffix++}`;
      }
      seenIds.add(id);

      const name = String(agent?.name || id).trim().slice(0, 48) || id;
      const paths = [
        ...new Set(
          (Array.isArray(agent?.paths) ? agent.paths : [])
            .map((item) => String(item).trim())
            .filter(
              (item) =>
                item.length > 0 &&
                item.length < 1024 &&
                !item.includes("\0") &&
                (item.startsWith("~/") || path.isAbsolute(item)),
            )
            .slice(0, 8),
        ),
      ];

      const suppliedColor = /^#[0-9a-f]{6}$/i.test(String(agent?.color))
        ? String(agent.color).toLowerCase()
        : "";
      const legacyColor = LEGACY_AGENT_COLORS.get(id);
      const catalogColor = catalogById.get(id)?.color;
      const shouldMigrateLegacyColor =
        inputVersion < 2 &&
        legacyColor &&
        catalogColor &&
        suppliedColor === legacyColor.toLowerCase();

      return {
        id,
        name,
        shortName:
          String(agent?.shortName || name.slice(0, 2))
            .trim()
            .slice(0, 3)
            .toUpperCase() || "AG",
        color: shouldMigrateLegacyColor
          ? catalogColor
          : suppliedColor || AGENT_FALLBACK_COLORS[index % AGENT_FALLBACK_COLORS.length],
        paths,
      };
    })
    .filter((agent) => agent.paths.length > 0);
  const finalAgents = agents;
  const configuredIds = new Set(finalAgents.map((agent) => agent.id));
  const requestedVisibleIds = Array.isArray(input?.visibleAgentIds)
    ? [...new Set(input.visibleAgentIds.map(String))].filter((id) =>
        configuredIds.has(id),
      )
    : [];
  const defaultVisibleIds = DEFAULT_CONFIG.visibleAgentIds.filter((id) =>
    configuredIds.has(id),
  );
  const baseVisibleIds =
    requestedVisibleIds.length > 0
      ? requestedVisibleIds
      : defaultVisibleIds.length > 0
        ? defaultVisibleIds
        : finalAgents.slice(0, 2).map((agent) => agent.id);
  // null means the user has not chosen primary agents yet; unknown ids are dropped.
  const requestedPrimaryIds = Array.isArray(input?.primaryAgentIds)
    ? [
        ...new Set(
          input.primaryAgentIds
            .filter((id) => typeof id === "string")
            .filter((id) => configuredIds.has(id)),
        ),
      ].slice(0, PRIMARY_AGENT_LIMIT)
    : [];
  const primaryAgentIds = requestedPrimaryIds.length ? requestedPrimaryIds : null;
  // Primary agents are always shown, so status and the visible list never disagree.
  const visibleAgentIds = [
    ...new Set([...baseVisibleIds, ...(primaryAgentIds || [])]),
  ];
  const dismissedAgentIds = Array.isArray(input?.dismissedAgentIds)
    ? [
        ...new Set(
          input.dismissedAgentIds
            .map((id) =>
              String(id)
                .toLowerCase()
                .replace(/[^a-z0-9-]+/g, "-")
                .replace(/^-+|-+$/g, "")
                .slice(0, 32),
            )
            .filter((id) => id && !configuredIds.has(id)),
        ),
      ]
    : [];

  return {
    version: 3,
    syncMode: input?.syncMode === "symlink" ? "symlink" : "copy",
    agents: finalAgents,
    visibleAgentIds,
    primaryAgentIds,
    dismissedAgentIds,
    // Set once the user changes which Agents are shown; until then every detected Agent is.
    visibleCustomized: input?.visibleCustomized === true,
    // Update checks may read `gh auth token` only after the user turned this on.
    updates: { useGhAuth: input?.updates?.useGhAuth === true },
    // Agents the user has seen; a detected Agent outside this list is "new". null: not set yet.
    knownAgentIds: Array.isArray(input?.knownAgentIds)
      ? [...new Set(input.knownAgentIds.filter((id) => typeof id === "string" && /^[a-z0-9-]{1,32}$/u.test(id)))].slice(0, 200)
      : null,
    // Discovery candidates the user chose to ignore ("~/…" paths).
    ignoredDiscoveries: Array.isArray(input?.ignoredDiscoveries)
      ? [...new Set(input.ignoredDiscoveries.filter((item) => typeof item === "string" && item.length < 1024 && !item.includes("\0") && (item.startsWith("~/") || path.isAbsolute(item))))].slice(0, 200)
      : [],
    network: normalizeNetwork(input),
    // v0.3: install mode and auto-link; configs from before v0.3 are migrated here.
    library: normalizeLibrarySettings(input?.library, { legacySyncMode: input?.library ? null : input?.syncMode || "copy" }),
  };
}

function validateConfigInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("配置格式无效。");
  }
  const primary = input.primaryAgentIds;
  if (
    primary !== undefined &&
    primary !== null &&
    (!Array.isArray(primary) ||
      primary.length > 64 ||
      primary.some((id) => typeof id !== "string"))
  ) {
    throw new Error("常用 Agent（primaryAgentIds）必须是 Agent ID 列表或 null。");
  }
}

const DETECTION_TTL_MS = 5_000;
let detection = null;

/**
 * Installed catalog Agents (server/agent-detection.mjs: product files, commands, apps — never
 * skill folders or ~/.agents/skills). Cached for a few seconds; a forced scan refreshes it.
 */
function installedAgents({ refresh = false } = {}) {
  if (!refresh && detection && Date.now() - detection.at < DETECTION_TTL_MS) return detection.promise;
  const promise = detectInstalledAgents({ homeDirectory: HOME_DIRECTORY, applicationDirectories: applicationDirectories() });
  detection = { at: Date.now(), promise };
  promise.catch(() => {
    if (detection?.promise === promise) detection = null;
  });
  return promise;
}

/** Catalog Agents count only when installed; Agents the user added by hand always count. */
const isInstalledAgent = (detected, agent) => !INSTALL_EVIDENCE[agent.id] || Boolean(detected.get(agent.id)?.installed);

/**
 * The current config; `persist: false` never writes (the CLI's read-only mode). Only installed
 * Agents are returned: catalog Agents saved earlier but not installed (v0.2's placeholders,
 * Codex inferred from ~/.agents/skills) are left out, and so are their ids in primaryAgentIds
 * and visibleAgentIds. Nothing detected means no Agents, never a default set.
 */
export async function loadConfig({ persist = true } = {}) {
  const storedConfig = await readJsonFile(CONFIG_FILE, null);
  const config = sanitizeConfig(storedConfig || DEFAULT_CONFIG);
  const detected = await installedAgents();
  const storedIds = new Set(config.agents.map((agent) => agent.id));
  const dismissedAgentIds = new Set(config.dismissedAgentIds);
  const newlyDetected = AGENT_CATALOG.filter((agent) => !storedIds.has(agent.id) && !dismissedAgentIds.has(agent.id) && detected.get(agent.id)?.installed);
  const agents = [...config.agents.filter((agent) => isInstalledAgent(detected, agent)), ...newlyDetected];
  const loaded = sanitizeConfig({
    ...config,
    agents,
    // Until the user picks, every detected Agent is shown; status still uses primary Agents only.
    visibleAgentIds: config.visibleCustomized ? config.visibleAgentIds : agents.map((agent) => agent.id),
  });
  // First start with this feature: every Agent detected now is known, so nothing is "new".
  if (!loaded.knownAgentIds) {
    loaded.knownAgentIds = loaded.agents.map((agent) => agent.id);
    if (persist) await persistConfig(loaded).catch(() => {});
  }
  networkSettings = loaded.network;
  return { ...loaded, newAgentIds: loaded.agents.map((agent) => agent.id).filter((id) => !loaded.knownAgentIds.includes(id)) };
}

/**
 * Scan agents with their install state: `installed` (catalog: detected; custom: true),
 * `skillsDir` ("missing": installed, no skills folder yet) and `detectedBy` (evidence).
 */
async function withInstallState(scan) {
  const detected = await installedAgents();
  return {
    ...scan,
    agents: scan.agents.map((agent) => ({
      ...agent,
      installed: isInstalledAgent(detected, agent),
      skillsDir: agent.available ? "present" : "missing",
      detectedBy: detected.get(agent.id)?.evidence || [],
    })),
  };
}

async function persistConfig(config) {
  const clean = sanitizeConfig(config);
  await mkdir(STATE_DIRECTORY, { recursive: true });
  const temporaryFile = `${CONFIG_FILE}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temporaryFile, `${JSON.stringify(clean, null, 2)}\n`, "utf8");
  await rename(temporaryFile, CONFIG_FILE);
  return clean;
}

/** POST /api/agents/acknowledge: mark detected Agents as known (no longer "new"). */
async function acknowledgeAgents(input) {
  const ids = Array.isArray(input?.ids) ? input.ids.filter((id) => typeof id === "string" && /^[a-z0-9-]{1,32}$/u.test(id)).slice(0, 100) : null;
  if (!ids) throw new HttpError(400, "需要要标为已知的 Agent 列表（ids）。", "invalid-request");
  const config = await loadConfig();
  const saved = await persistConfig({ ...config, knownAgentIds: [...new Set([...config.knownAgentIds, ...ids])] });
  invalidateScanCache();
  return { knownAgentIds: saved.knownAgentIds, newAgentIds: saved.agents.map((agent) => agent.id).filter((id) => !saved.knownAgentIds.includes(id)) };
}

async function saveConfig(input) {
  validateConfigInput(input);
  const previous = await loadConfig();
  const sameSet = (left, right) => left.length === right.length && left.every((id) => right.includes(id));
  const visibleChanged = Array.isArray(input.visibleAgentIds) && !sameSet([...new Set(input.visibleAgentIds.map(String))], previous.visibleAgentIds);
  const catalogIds = new Set(AGENT_CATALOG.map((agent) => agent.id));
  // Custom Agents the user adds are known; catalog Agents stay "new" until acknowledged.
  const added = (Array.isArray(input.agents) ? input.agents : []).map((agent) => String(agent?.id || "")).filter((id) => id && !catalogIds.has(id));
  const config = sanitizeConfig({
    ...input,
    knownAgentIds: [...new Set([...(Array.isArray(input.knownAgentIds) ? input.knownAgentIds : previous.knownAgentIds || []), ...added])],
    ignoredDiscoveries: Array.isArray(input.ignoredDiscoveries) ? input.ignoredDiscoveries : previous.ignoredDiscoveries,
    visibleCustomized: previous.visibleCustomized || input.visibleCustomized === true || visibleChanged,
    // Only the install mode can change here; auto-link goes through POST /api/library/auto-link.
    library: mergeLibrarySettings(previous.library, input.library),
    network: mergeNetwork(previous.network, input.network),
  });
  await mkdir(STATE_DIRECTORY, { recursive: true });
  const temporaryFile = `${CONFIG_FILE}.tmp-${process.pid}`;
  await writeFile(temporaryFile, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  await rename(temporaryFile, CONFIG_FILE);
  invalidateScanCache();
  activityLoader.clear();
  networkSettings = config.network;
  // Checks just turned on, or the notice just seen: the first automatic check runs now.
  if (config.network.updateChecks && config.network.noticeSeenAt && (!previous.network?.updateChecks || !previous.network?.noticeSeenAt)) {
    insightRoutes?.versions.checkIfStale().catch(() => {});
  }
  return config;
}

async function discoverSkillDirectories(rootPath, maxDepth = 4, strictBoundary = false) {
  const discovered = [];
  const boundary = strictBoundary ? await realpath(rootPath) : null;

  async function visit(currentPath, depth) {
    if (depth > maxDepth) return;
    let entries;
    try {
      if (boundary && !isWithin(boundary, await realpath(currentPath))) return;
      entries = await readdir(currentPath, { withFileTypes: true });
    } catch (error) {
      if (["ENOENT", "EACCES", "EPERM"].includes(error?.code)) return;
      throw error;
    }

    if (entries.some((entry) => entry.isFile() && entry.name === "SKILL.md")) {
      discovered.push(currentPath);
      return;
    }

    await Promise.all(
      entries
        .filter(
          (entry) =>
            !IGNORED_DIRECTORIES.has(entry.name) &&
            (entry.isDirectory() || entry.isSymbolicLink()),
        )
        .map(async (entry) => {
          const childPath = path.join(currentPath, entry.name);
          if (entry.isSymbolicLink()) {
            try {
              if (!(await stat(childPath)).isDirectory()) return;
            } catch {
              return;
            }
          }
          await visit(childPath, depth + 1);
        }),
    );
  }

  if (await pathExists(rootPath)) await visit(rootPath, 0);
  return discovered;
}

async function loadFingerprintCache() {
  if (fingerprintCacheLoaded) return;
  if (fingerprintCacheLoadPromise) return fingerprintCacheLoadPromise;

  fingerprintCacheLoadPromise = (async () => {
    const stored = await readJsonFile(FINGERPRINT_CACHE_FILE, null);
    if (stored?.version === 1 && Array.isArray(stored.entries)) {
      for (const entry of stored.entries.slice(-FINGERPRINT_CACHE_LIMIT)) {
        if (
          typeof entry?.path === "string" &&
          typeof entry?.snapshot === "string" &&
          typeof entry?.fingerprint?.hash === "string"
        ) {
          fingerprintCache.set(entry.path, {
            snapshot: entry.snapshot,
            fingerprint: entry.fingerprint,
            usedAt: Number(entry.usedAt) || 0,
          });
        }
      }
    }
    fingerprintCacheLoaded = true;
  })().finally(() => {
    fingerprintCacheLoadPromise = null;
  });

  return fingerprintCacheLoadPromise;
}

async function persistFingerprintCache() {
  if (!fingerprintCacheDirty) return;
  const entries = [...fingerprintCache.entries()]
    .map(([cachePath, entry]) => ({ path: cachePath, ...entry }))
    .sort((left, right) => left.usedAt - right.usedAt)
    .slice(-FINGERPRINT_CACHE_LIMIT);
  const retainedPaths = new Set(entries.map((entry) => entry.path));
  for (const cachePath of fingerprintCache.keys()) {
    if (!retainedPaths.has(cachePath)) fingerprintCache.delete(cachePath);
  }

  await mkdir(STATE_DIRECTORY, { recursive: true });
  const temporaryFile = `${FINGERPRINT_CACHE_FILE}.tmp-${process.pid}`;
  await writeFile(
    temporaryFile,
    `${JSON.stringify({ version: 1, entries })}\n`,
    "utf8",
  );
  await rename(temporaryFile, FINGERPRINT_CACHE_FILE);
  fingerprintCacheDirty = false;
}

async function fingerprintDirectory(
  directoryPath,
  { persistentCache = false, force = false } = {},
) {
  if (persistentCache) await loadFingerprintCache();

  const metadataHash = createHash("sha256");
  const records = [];
  const hash = createHash("sha256");
  let fileCount = 0;
  let byteCount = 0;
  let latestModified = 0;
  let truncated = false;

  async function visit(currentPath, relativeRoot = "") {
    if (fileCount >= 500 || byteCount >= 4_000_000) {
      truncated = true;
      return;
    }
    let entries = [];
    try {
      entries = await readdir(currentPath, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (fileCount >= 500 || byteCount >= 4_000_000) {
        truncated = true;
        break;
      }
      if (IGNORED_DIRECTORIES.has(entry.name)) continue;
      const absolutePath = path.join(currentPath, entry.name);
      const relativePath = path.join(relativeRoot, entry.name);
      let entryStats;
      try {
        entryStats = await lstat(absolutePath);
      } catch {
        continue;
      }
      latestModified = Math.max(latestModified, entryStats.mtimeMs);

      if (entryStats.isDirectory()) {
        metadataHash.update(
          `directory:${relativePath}:${entryStats.mtimeMs};`,
        );
        await visit(absolutePath, relativePath);
      } else if (entryStats.isSymbolicLink()) {
        let linkTarget = "";
        try {
          linkTarget = await readlink(absolutePath);
        } catch {
          linkTarget = "链接目标不可用";
        }
        fileCount += 1;
        metadataHash.update(
          `link:${relativePath}:${entryStats.mtimeMs}:${linkTarget};`,
        );
        records.push({
          type: "link",
          relativePath,
          linkTarget,
        });
      } else if (entryStats.isFile()) {
        fileCount += 1;
        byteCount += entryStats.size;
        metadataHash.update(
          `file:${relativePath}:${entryStats.size}:${entryStats.mtimeMs};`,
        );
        records.push({
          type: "file",
          absolutePath,
          relativePath,
          size: entryStats.size,
          modifiedAt: entryStats.mtimeMs,
        });
      }
    }
  }

  await visit(directoryPath);
  metadataHash.update(`truncated:${truncated};`);
  const snapshot = metadataHash.digest("hex");
  const cached = fingerprintCache.get(directoryPath);
  if (!force && cached?.snapshot === snapshot) {
    cached.usedAt = Date.now();
    return cached.fingerprint;
  }

  let hashedByteCount = 0;
  for (const record of records) {
    if (record.type === "link") {
      hash.update(`link:${record.relativePath}:${record.linkTarget}`);
      continue;
    }

    hashedByteCount += record.size;
    hash.update(`file:${record.relativePath}:${record.size}:`);
    if (record.size <= 512_000 && hashedByteCount <= 4_000_000) {
      await new Promise((resolve) => {
        const stream = createReadStream(record.absolutePath);
        stream.on("data", (chunk) => hash.update(chunk));
        stream.on("error", () => resolve());
        stream.on("end", resolve);
      });
    } else {
      hash.update(String(record.modifiedAt));
    }
  }

  const fingerprint = {
    hash: hash.digest("hex"),
    fileCount,
    byteCount,
    latestModified,
    truncated,
  };
  fingerprintCache.set(directoryPath, {
    snapshot,
    fingerprint,
    usedAt: Date.now(),
  });
  fingerprintCacheDirty = true;
  return fingerprint;
}

async function describeSkillDirectory(
  skillPath,
  agent,
  rootPath,
  fingerprintOptions,
) {
  const manifestPath = path.join(skillPath, "SKILL.md");
  const manifest = await readFile(manifestPath, "utf8");
  const parsed = parseFrontmatter(manifest, path.basename(skillPath));
  const fingerprint = await fingerprintDirectory(skillPath, fingerprintOptions);
  const linkStats = await lstat(skillPath);
  let linkTarget = null;
  if (linkStats.isSymbolicLink()) {
    try {
      linkTarget = compactHome(await realpath(skillPath));
    } catch {
      linkTarget = "链接目标不可用";
    }
  }
  const instanceId = createHash("sha1")
    .update(`${agent.id}:${skillPath}`)
    .digest("hex")
    .slice(0, 16);

  return {
    id: instanceId,
    agentId: agent.id,
    agentName: agent.name,
    root: compactHome(rootPath),
    path: compactHome(skillPath),
    absolutePath: skillPath,
    directoryName: path.basename(skillPath),
    name: parsed.name,
    displayName: parsed.displayName,
    description: parsed.description,
    descriptionZh: parsed.descriptionZh,
    version: parsed.version,
    tags: parsed.tags,
    hash: fingerprint.hash,
    shortHash: fingerprint.hash.slice(0, 8),
    fileCount: fingerprint.fileCount,
    byteCount: fingerprint.byteCount,
    modifiedAt: fingerprint.latestModified
      ? new Date(fingerprint.latestModified).toISOString()
      : null,
    // When this copy appeared in the Agent's folder (the link itself for linked copies).
    createdAt: createdAtOf(linkStats),
    isSymlink: linkStats.isSymbolicLink(),
    linkTarget,
    truncated: fingerprint.truncated,
  };
}

async function readHistory(limit = 16, homeDirectory = HOME_DIRECTORY) {
  try {
    const historyPath = homeDirectory === HOME_DIRECTORY ? HISTORY_FILE : path.join(homeDirectory, ".agent-skill-manager", "history.jsonl");
    const content = await readFile(historyPath, "utf8");
    return content
      .trim()
      .split("\n")
      .filter(Boolean)
      .slice(-limit)
      .reverse()
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

async function scanAgentRoot({
  agent,
  source,
  smartOrder,
  visible,
  homes,
  fingerprintOptions,
}) {
  const configuredPath = source.path;
  const rootPath = expandHome(configuredPath);
  const available = await pathExists(rootPath);
  const realRoot = available ? await realpath(rootPath).catch(() => null) : null;
  // Adapter sources bring their own discovery (Hermes recursive walk, OpenClaw one level).
  const found = !available
    ? []
    : source.discover
      ? await source.discover().catch(() => [])
      : (await discoverSkillDirectories(rootPath, 4, agent.id === "smartorder"))
          .filter((skillPath) => !(smartOrder?.disabledSkillPaths || []).some((disabled) =>
            disabled === skillPath || disabled === path.join(skillPath, "SKILL.md")))
          .map((skillPath) => ({ skillPath, realPath: null }));
  const skillDirectories = found.map((item) => item.skillPath);
  const realSkillPaths = await Promise.all(
    found.map((item) => item.realPath || realpath(item.skillPath).catch(() => item.skillPath)),
  );
  const instances = visible
    ? (
        await Promise.all(
          skillDirectories.map(async (skillPath, index) => {
            try {
              const instance = await describeSkillDirectory(
                skillPath,
                agent,
                rootPath,
                fingerprintOptions,
              );
              const realSkillPath = realSkillPaths[index];
              const origin = classifyInstanceSource([skillPath, realSkillPath], homes.scan);
              instance.realPath = realSkillPath;
              instance.source = origin.source;
              instance.managed = origin.managed;
              if (origin.readOnly) instance.readOnly = true;
              // A source may label its copies (which plugin a WorkBuddy skill came with).
              if (source.tag) source.tag(instance, found[index]);
              if (agent.id === "smartorder") {
                instance.readOnly = source.readOnly || path.relative(rootPath, skillPath).split(path.sep).includes(".system");
                instance.sourceLabel = source.label || (instance.readOnly ? "客户端内置" : "本地技能");
                instance.source = source.readOnly
                  ? "smartorder-plugin"
                  : instance.readOnly
                    ? "smartorder-system"
                    : "local";
                instance.managed = instance.readOnly;
              }
              if (source.annotate) {
                if (source.label) instance.sourceLabel = source.label;
                if (source.readOnly) instance.readOnly = true;
                await source.annotate(instance, skillPath, found[index]);
                Object.assign(instance, {
                  precedence: source.precedence ?? 0,
                  scope: source.scope || "default",
                  scopes: source.scopes,
                  firstWins: Boolean(source.firstWins),
                  order: index,
                });
              }
              return instance;
            } catch (error) {
              return {
                error: error?.message || "读取失败",
                agentId: agent.id,
                path: compactHome(skillPath),
              };
            }
          }),
        )
      ).filter((instance) => !instance.error)
    : [];
  return {
    root: {
      configuredPath: compactHome(rootPath),
      path: compactHome(rootPath),
      realPath: realRoot ? compactHomePath(realRoot, homes.display) : null,
      available,
      skillCount: skillDirectories.length,
      ...(source.readOnly ? { readOnly: true } : {}),
      ...(source.label ? { sourceLabel: source.label } : {}),
    },
    realRoot,
    instances,
    realSkillPaths,
    directoryNames: skillDirectories.map((skillPath) =>
      path.basename(skillPath).trim().toLocaleLowerCase(),
    ),
  };
}

async function scanAgentSkills(agent, { visible, homeDirectory, homes, fingerprintOptions }) {
  const smartOrder = agent.id === "smartorder" ? await scanSmartOrder(homeDirectory) : null;
  const adapter = SKILL_ADAPTERS[agent.id]
    ? await SKILL_ADAPTERS[agent.id](homeDirectory).catch(() => null)
    : null;
  const pluginSource = agent.id === "workbuddy"
    ? await workBuddyPluginSkillSource(homeDirectory).catch(() => null)
    : null;
  const scanSources = [
    ...(adapter?.sources || []),
    ...agent.paths.map((sourcePath) => ({ path: sourcePath, readOnly: false, label: "" })),
    ...(smartOrder?.skillSources || []),
    ...(pluginSource ? [pluginSource] : []),
  ].filter((source, index, list) => list.findIndex((item) => expandHome(item.path) === expandHome(source.path) && item.scope === source.scope) === index)
    // An adapter knows the product's roots; a configured default path it already covers is skipped.
    .filter((source, index, list) => source.annotate || !list.some((item) => item.annotate && expandHome(item.path) === expandHome(source.path)));
  const rootScans = await Promise.all(
    scanSources.map((source) =>
      scanAgentRoot({ agent, source, smartOrder, visible, homes, fingerprintOptions }),
    ),
  );
  // One physical directory reached through several roots counts once per agent.
  const instances = applyPrecedence(
    dedupeAgentInstances(rootScans.flatMap((rootScan) => rootScan.instances)),
  );
  const skillNames = visible
    ? instances.map((instance) => instance.name.trim().toLocaleLowerCase())
    : rootScans.flatMap((rootScan) => rootScan.directoryNames);
  const warnings = [
    ...(smartOrder?.warnings || []),
    ...(adapter?.warnings || []),
    ...(adapter?.escapeWarnings?.count
      ? [`${adapter.escapeWarnings.count} 个技能是指向技能目录之外的软链接，${agent.name} 本身会跳过它们。`]
      : []),
  ];
  return {
    agent: {
      ...agent,
      roots: rootScans.map((rootScan) => rootScan.root),
      available: rootScans.some((rootScan) => rootScan.root.available) || Boolean(adapter?.available),
      visible,
      ...(warnings.length ? { warnings } : {}),
      ...(adapter
        ? {
            adapter: true,
            installRoot: adapter.installRoot ? compactHome(adapter.installRoot) : null,
            copyOnly: Boolean(adapter.copyOnly),
            refuseInstall: adapter.refuseInstall || null,
            archivedCount: adapter.archived?.length || 0,
            managedBy: adapter.install?.managedBy || [],
            productVersion: adapter.install?.version || null,
          }
        : {}),
      installationCount: new Set(
        rootScans.flatMap((rootScan) => rootScan.realSkillPaths),
      ).size,
      skillCount: new Set(skillNames).size,
    },
    rootRecords: rootScans.map((rootScan) => ({
      agentId: agent.id,
      path: rootScan.root.path,
      realRoot: rootScan.realRoot,
    })),
    instances,
    archived: visible ? adapter?.archived || [] : [],
  };
}

/**
 * OpenClaw-family products keep no per-skill usage file; SKILL.md reads found in recent
 * session transcripts are attached to the copy the product actually loads, as an estimate.
 */
function withInferredUsage(instances, activity) {
  const readsByAgent = new Map(
    activity.agents.filter((agent) => agent.skillReads30d).map((agent) => [agent.agentId, agent.skillReads30d]),
  );
  if (!readsByAgent.size) return instances;
  return instances.map((instance) => {
    const reads = readsByAgent.get(instance.agentId);
    if (!reads || instance.usage || instance.inactive) return instance;
    const key = [path.basename(instance.path || ""), instance.name].find((candidate) => Object.hasOwn(reads, candidate));
    if (!key) return instance;
    return {
      ...instance,
      usage: { count: reads[key], lastUsedAt: null, state: null, pinned: false, confidence: "inferred", windowDays: ACTIVITY_WINDOW_DAYS },
    };
  });
}

function publicSkillInstance(instance) {
  const publicInstance = { ...instance };
  for (const key of [
    "absolutePath",
    "realPath",
    "precedence",
    "scope",
    "scopes",
    "firstWins",
    "order",
    "description",
    "descriptionZh",
    "tags",
    "linkTarget",
    "truncated",
  ]) {
    delete publicInstance[key];
  }
  return publicInstance;
}

function aggregateSkill(key, instances, { visibleAgents, effectivePrimaryAgentIds }) {
  const sortedInstances = [...instances].sort((a, b) =>
    String(b.modifiedAt).localeCompare(String(a.modifiedAt)),
  );
  const hashes = new Set(instances.map((instance) => instance.hash));
  const installedAgentIds = [
    ...new Set(instances.map((instance) => instance.agentId)),
  ];
  const coverage = installedAgentIds.length / visibleAgents.length;
  const conflict = hashes.size > 1;
  const status = conflict
    ? "conflict"
    : coverage === 1
      ? "synced"
      : installedAgentIds.length === 1
        ? "single"
        : "partial";
  const newest = sortedInstances[0];
  const localizedName = sortedInstances.find((instance) =>
    containsChinese(instance.displayName),
  );
  const localizedDescription = sortedInstances.find((instance) =>
    containsChinese(instance.description),
  );
  return {
    id: createHash("sha1").update(key).digest("hex").slice(0, 16),
    name: newest.name,
    displayName: localizedName?.displayName || newest.displayName || newest.name,
    description: localizedDescription?.description || newest.description,
    descriptionZh:
      sortedInstances.find((instance) => instance.descriptionZh)?.descriptionZh || null,
    tags: [...new Set(instances.flatMap((instance) => instance.tags))].slice(0, 6),
    status,
    conflict,
    coverage,
    installedAgentIds,
    missingAgentIds: visibleAgents
      .map((agent) => agent.id)
      .filter((agentId) => !installedAgentIds.includes(agentId)),
    hashes: [...hashes].map((hash) => hash.slice(0, 8)),
    modifiedAt: newest.modifiedAt,
    // Sort keys: earliest copy, latest change (usage keys are added per response).
    installedAt: instances.map((instance) => instance.createdAt).filter(Boolean).sort()[0] || null,
    updatedAt: instances.map((instance) => instance.modifiedAt).filter(Boolean).sort().at(-1) || null,
    fileCount: Math.max(...instances.map((instance) => instance.fileCount)),
    managed: [
      ...new Set(
        instances.filter((instance) => instance.managed).map((instance) => instance.agentId),
      ),
    ],
    duplicates: duplicatesFor(instances),
    ...primaryStatusFor(instances, effectivePrimaryAgentIds),
    instances: sortedInstances.map(publicSkillInstance),
  };
}

/** Skills with duplicate copies inside primary Agents, split by whether the copies match. */
function summarizeDuplicates(skills, primaryAgentIds) {
  const primary = new Set(primaryAgentIds);
  let identical = 0;
  let differing = 0;
  for (const skill of skills) {
    const entries = skill.duplicates.filter((entry) => primary.has(entry.agentId));
    if (!entries.length) continue;
    if (entries.every((entry) => entry.identical)) identical += 1;
    else differing += 1;
  }
  return { total: identical + differing, identical, differing };
}

function resolvePrimaryAgents(config, activity) {
  const configuredIds = new Set(config.agents.map((agent) => agent.id));
  const suggestedPrimaryAgentIds = activity.suggestedPrimaryAgentIds.filter((id) =>
    configuredIds.has(id),
  );
  const suggestedVisible = suggestedPrimaryAgentIds.filter((id) =>
    config.visibleAgentIds.includes(id),
  );
  return {
    suggestedPrimaryAgentIds,
    effectivePrimaryAgentIds:
      config.primaryAgentIds ||
      (suggestedVisible.length ? suggestedVisible : config.visibleAgentIds),
  };
}

export async function scanAll(
  configInput,
  { persistentCache = false, forceFingerprints = false, homeDirectory = HOME_DIRECTORY, ...options } = {},
) {
  const config = sanitizeConfig(configInput);
  const visibleAgentIds = new Set(config.visibleAgentIds);
  const visibleAgents = config.agents.filter((agent) =>
    visibleAgentIds.has(agent.id),
  );
  // `scan` locates vendor/managed roots for this scan; `display` compacts paths to "~".
  const homes = {
    scan: await homeVariants(homeDirectory),
    display: await homeVariants(HOME_DIRECTORY),
  };
  const [agentScans, activity] = await Promise.all([
    Promise.all(
      config.agents.map((agent) =>
        scanAgentSkills(agent, {
          visible: visibleAgentIds.has(agent.id),
          homeDirectory,
          homes,
          fingerprintOptions: { persistentCache, force: forceFingerprints },
        }),
      ),
    ),
    scanAgentActivity(homeDirectory, {
      agentIds: config.agents.map((agent) => agent.id),
    }),
  ]);
  const iconDirectories = options.applicationDirectories || applicationDirectories();
  const agentResults = await Promise.all(
    agentScans.map(async (agentScan) => ({
      ...agentScan.agent,
      // The frontend asks /api/agent-icon only when a verified app bundle exists.
      iconAvailable: await hasAgentIcon(agentScan.agent.id, { homeDirectory, applicationDirectories: iconDirectories }),
    })),
  );
  const allInstances = withInferredUsage(
    markSharedInstances(agentScans.flatMap((agentScan) => agentScan.instances)),
    activity,
  );
  if (persistentCache) await persistFingerprintCache();
  const sharedRoots = buildSharedRoots(
    agentScans.flatMap((agentScan) => agentScan.rootRecords),
    homes.scan,
    (realRoot) => compactHomePath(realRoot, homes.display),
  );
  const { suggestedPrimaryAgentIds, effectivePrimaryAgentIds } =
    resolvePrimaryAgents(config, activity);

  const groups = new Map();
  for (const instance of allInstances) {
    if (!visibleAgentIds.has(instance.agentId)) continue;
    const key = instance.name.trim().toLocaleLowerCase();
    const existing = groups.get(key) || [];
    existing.push(instance);
    groups.set(key, existing);
  }

  const skills = [...groups.entries()]
    .map(([key, instances]) =>
      aggregateSkill(key, instances, { visibleAgents, effectivePrimaryAgentIds }),
    )
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    agents: agentResults,
    skills,
    primaryAgentIds: config.primaryAgentIds,
    suggestedPrimaryAgentIds,
    effectivePrimaryAgentIds,
    agentActivity: activity,
    sharedRoots,
    // Skills a product archived (e.g. the Hermes curator): listed, never part of status.
    archivedSkills: agentScans.flatMap((agentScan) => agentScan.archived || []),
    summary: {
      total: skills.length,
      inPrimary: skills.filter((skill) => skill.inPrimary).length,
      differs: skills.filter((skill) => skill.primaryStatus === "differs").length,
      duplicates: summarizeDuplicates(skills, effectivePrimaryAgentIds),
      sharedRoots: sharedRoots.length,
    },
    totals: {
      uniqueSkills: skills.length,
      // A directory shared by several Agents is one installation on disk.
      installations: new Set(
        allInstances
          .filter((instance) => visibleAgentIds.has(instance.agentId))
          .map((instance) => instance.realPathId),
      ).size,
      synced: skills.filter((skill) => skill.status === "synced").length,
      conflicts: skills.filter((skill) => skill.status === "conflict").length,
      incomplete: skills.filter((skill) =>
        ["single", "partial"].includes(skill.status),
      ).length,
      coverage: skills.length
        ? skills.reduce((sum, skill) => sum + skill.coverage, 0) / skills.length
        : 0,
    },
    history: await readHistory(16, homeDirectory),
    scannedAt: new Date().toISOString(),
  };
}

const SCAN_WORKER_TIMEOUT = 60_000;

/**
 * Runs scanAll() on a worker thread with a watchdog. A scan that exceeds the timeout
 * (for example a pathological SKILL.md) is terminated and rejected with SCAN_TIMEOUT,
 * so the main process stays responsive and a later scan can retry.
 */
export function runScanWorker({
  config,
  forceFingerprints = false,
  persistentCache = true,
  homeDirectory,
  timeoutMs = SCAN_WORKER_TIMEOUT,
}) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./scan-worker.mjs", import.meta.url), {
      workerData: { config, forceFingerprints, persistentCache, homeDirectory },
    });
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      callback(value);
      void worker.terminate();
    };
    const watchdog = setTimeout(() => {
      const error = new Error(
        `扫描超过 ${Math.round(timeoutMs / 1000)} 秒仍未完成，已停止。请检查是否有异常巨大的技能文件后重试。`,
      );
      error.code = "SCAN_TIMEOUT";
      finish(reject, error);
    }, timeoutMs);
    worker.once("message", (message) => {
      if (message?.ok) {
        finish(resolve, message.scan);
      } else {
        const error = new Error(message?.error || "后台扫描失败。");
        if (message?.stack) error.stack = message.stack;
        finish(reject, error);
      }
    });
    worker.once("error", (error) => finish(reject, error));
    worker.once("exit", (code) => {
      if (!settled) {
        finish(reject, new Error(`后台扫描线程异常退出（${code}）。`));
      }
    });
  });
}

async function getScan(force = false) {
  if (
    !force &&
    cachedScan &&
    Date.now() - cachedScanAt < SCAN_CACHE_TTL
  ) {
    return cachedScan;
  }

  const generation = scanGeneration;
  if (
    pendingScan?.generation === generation &&
    (!force || pendingScan.force)
  ) {
    return pendingScan.promise;
  }

  const promise = (async () => {
    const config = await loadConfig();
    let scan;
    try {
      scan = await runScanWorker({ config, forceFingerprints: force });
    } catch (workerError) {
      // Re-running a timed-out scan in-process would block the service the same way.
      if (workerError?.code === "SCAN_TIMEOUT") throw workerError;
      console.warn(
        `[skills] 后台扫描不可用，已回退到当前进程：${
          workerError?.message || workerError
        }`,
      );
      scan = await scanAll(config, {
        persistentCache: true,
        forceFingerprints: force,
      });
    }
    if (generation === scanGeneration) {
      cachedScan = scan;
      cachedScanAt = Date.now();
    }
    // After every scan (start-up, rescans) new library skills get auto-linked (debounced).
    manageRoutes?.autoLink.schedule("scan");
    return scan;
  })();
  pendingScan = { generation, force, promise };

  try {
    return await promise;
  } finally {
    if (pendingScan?.promise === promise) pendingScan = null;
  }
}

function resolveInstance(scan, instanceId) {
  for (const skill of scan.skills) {
    const instance = skill.instances.find((item) => item.id === instanceId);
    if (instance) {
      return {
        skill,
        instance: { ...instance, absolutePath: expandHome(instance.path) },
      };
    }
  }
  return null;
}

function languageForFile(filePath) {
  const basename = path.basename(filePath).toLowerCase();
  const extension = path.extname(basename).slice(1);
  if (basename === "skill.md" || extension === "md" || extension === "mdx") {
    return "markdown";
  }
  return (
    {
      cjs: "javascript",
      css: "css",
      csv: "csv",
      html: "html",
      java: "java",
      js: "javascript",
      json: "json",
      jsx: "jsx",
      mjs: "javascript",
      py: "python",
      rb: "ruby",
      rs: "rust",
      sh: "shell",
      svg: "svg",
      toml: "toml",
      ts: "typescript",
      tsx: "tsx",
      txt: "text",
      xml: "xml",
      yaml: "yaml",
      yml: "yaml",
    }[extension] || extension || "text"
  );
}

function imageMimeTypeForFile(filePath) {
  return IMAGE_MIME_TYPES.get(path.extname(filePath).toLowerCase()) || null;
}

function bufferLooksLikeText(buffer) {
  if (buffer.length === 0) return true;
  const sample = buffer.subarray(0, Math.min(buffer.length, 8_192));
  if (sample.includes(0)) return false;
  let suspicious = 0;
  for (const byte of sample) {
    if (byte < 7 || (byte > 13 && byte < 32)) suspicious += 1;
  }
  return suspicious / sample.length < 0.05;
}

async function resolveSkillFile(directoryPath, requestedPath) {
  const relativePath = String(requestedPath || "").split("\\").join("/");
  if (
    !relativePath ||
    relativePath.includes("\0") ||
    path.posix.isAbsolute(relativePath) ||
    relativePath === ".." ||
    relativePath.startsWith("../")
  ) {
    throw new Error("文件路径无效。");
  }

  const rootPath = await realpath(directoryPath);
  const candidatePath = path.resolve(directoryPath, relativePath);
  if (!isWithin(path.resolve(directoryPath), candidatePath)) {
    throw new Error("不能读取 Skill 目录之外的文件。");
  }

  const resolvedFile = await realpath(candidatePath);
  if (!isWithin(rootPath, resolvedFile)) {
    throw new Error("不能读取指向 Skill 目录之外的文件。");
  }
  const fileStats = await stat(resolvedFile);
  if (!fileStats.isFile()) throw new Error("所选路径不是文件。");
  return { relativePath, resolvedFile, fileStats };
}

/** Absolute link targets never leave the service: inside the skill → relative, else "~/…" or null. */
function publicLinkTarget(target, rootPath) {
  if (!path.isAbsolute(target)) return target;
  if (isWithin(rootPath, target)) return path.relative(rootPath, target).split(path.sep).join("/") || ".";
  const compacted = compactHome(target);
  return compacted.startsWith("~") ? compacted : null;
}

export async function listSkillFiles(directoryPath) {
  const resolvedRoot = await realpath(directoryPath);
  const entries = [];
  let truncated = false;

  async function visit(currentPath, relativeRoot = "") {
    if (entries.length >= SKILL_ENTRY_LIMIT) {
      truncated = true;
      return;
    }
    let children = [];
    try {
      children = await readdir(currentPath, { withFileTypes: true });
    } catch {
      return;
    }
    children.sort((left, right) => {
      if (left.isDirectory() !== right.isDirectory()) {
        return left.isDirectory() ? -1 : 1;
      }
      return left.name.localeCompare(right.name);
    });

    for (const child of children) {
      if (entries.length >= SKILL_ENTRY_LIMIT) {
        truncated = true;
        break;
      }
      if (IGNORED_DIRECTORIES.has(child.name)) continue;
      const absolutePath = path.join(currentPath, child.name);
      const relativePath = path.join(relativeRoot, child.name).split(path.sep).join("/");
      let childStats;
      try {
        childStats = await lstat(absolutePath);
      } catch {
        continue;
      }

      if (childStats.isSymbolicLink()) {
        let linkTarget = "";
        try {
          linkTarget = publicLinkTarget(await readlink(absolutePath), resolvedRoot);
        } catch {
          linkTarget = "链接目标不可用";
        }
        entries.push({
          path: relativePath,
          name: child.name,
          type: "symlink",
          size: childStats.size,
          modifiedAt: childStats.mtime.toISOString(),
          language: "link",
          linkTarget,
        });
        continue;
      }

      if (childStats.isDirectory()) {
        entries.push({
          path: relativePath,
          name: child.name,
          type: "directory",
          size: 0,
          modifiedAt: childStats.mtime.toISOString(),
          language: null,
          linkTarget: null,
        });
        await visit(absolutePath, relativePath);
        continue;
      }

      if (childStats.isFile()) {
        entries.push({
          path: relativePath,
          name: child.name,
          type: "file",
          size: childStats.size,
          modifiedAt: childStats.mtime.toISOString(),
          language: languageForFile(relativePath),
          linkTarget: null,
        });
      }
    }
  }

  await visit(resolvedRoot);
  return {
    entries,
    fileCount: entries.filter((entry) => entry.type !== "directory").length,
    directoryCount: entries.filter((entry) => entry.type === "directory").length,
    truncated,
  };
}

export async function readSkillFileContent(directoryPath, requestedPath) {
  const { relativePath, resolvedFile, fileStats } = await resolveSkillFile(
    directoryPath,
    requestedPath,
  );
  const imageMimeType = imageMimeTypeForFile(relativePath);

  const base = {
    path: relativePath,
    name: path.basename(relativePath),
    size: fileStats.size,
    modifiedAt: fileStats.mtime.toISOString(),
    language: languageForFile(relativePath),
    mimeType: imageMimeType,
    previewKind: imageMimeType ? "image" : "text",
  };
  if (imageMimeType) {
    if (fileStats.size > SKILL_IMAGE_PREVIEW_LIMIT) {
      return {
        ...base,
        content: null,
        previewable: false,
        previewKind: "unavailable",
        reason: `图片超过 ${Math.round(SKILL_IMAGE_PREVIEW_LIMIT / 1_000_000)} MB，未在界面中加载。`,
      };
    }
    if (imageMimeType !== "image/svg+xml") {
      return {
        ...base,
        content: null,
        previewable: true,
        reason: null,
      };
    }
    if (fileStats.size > SKILL_CONTENT_LIMIT) {
      return {
        ...base,
        content: null,
        previewable: true,
        reason: null,
      };
    }
  }

  if (fileStats.size > SKILL_CONTENT_LIMIT) {
    return {
      ...base,
      content: null,
      previewable: false,
      previewKind: "unavailable",
      reason: `文件超过 ${Math.round(SKILL_CONTENT_LIMIT / 1_000_000)} MB，未在界面中加载。`,
    };
  }

  const buffer = await readFile(resolvedFile);
  if (!bufferLooksLikeText(buffer)) {
    return {
      ...base,
      content: null,
      previewable: false,
      previewKind: "unavailable",
      reason: "这是二进制文件，暂不支持文本预览。",
    };
  }
  return {
    ...base,
    content: buffer.toString("utf8"),
    previewable: true,
    reason: null,
  };
}

/** CSS escapes (e.g. `\\75 rl(`) can hide url()/@import from the checks below. */
function svgStyleHasEscapes(source) {
  const lower = source.toLowerCase();
  let cursor = 0;
  for (;;) {
    const start = lower.indexOf("<style", cursor);
    if (start < 0) break;
    const end = lower.indexOf("</style", start);
    const block = source.slice(start, end < 0 ? source.length : end);
    if (block.includes("\\")) return true;
    if (end < 0) break;
    cursor = end + 1;
  }
  for (const match of source.matchAll(/\bstyle\s{0,8}=\s{0,8}(["'])([^"']{0,20000})\1/gi)) {
    if (match[2].includes("\\")) return true;
  }
  return false;
}

const SVG_VALIDATION_LIMIT = 256_000;

/** Targets of every CSS url(…) in the document, found by scanning (no backtracking). */
function cssUrlTargets(source) {
  const lowerSource = source.toLowerCase();
  const targets = [];
  let cursor = 0;
  for (;;) {
    const start = lowerSource.indexOf("url(", cursor);
    if (start < 0) break;
    const inner = source.slice(start + 4, start + 4 + 2_048).trimStart();
    const unquoted = inner.replace(/^["']/u, "");
    const end = unquoted.search(/["')]/u);
    targets.push((end < 0 ? unquoted : unquoted.slice(0, end)).trim());
    cursor = start + 4;
  }
  return targets;
}

/**
 * SVG previews are only consumed through <img> and served with a sandbox CSP; this
 * validator is a second line of defense. Input is capped at 256 KB and every pattern is
 * bounded so a hostile file cannot stall the service.
 */
function validateSvgPreview(buffer) {
  if (buffer.length > SVG_VALIDATION_LIMIT) {
    throw new Error("SVG 超过 256 KB，未预览。");
  }
  if (!bufferLooksLikeText(buffer)) {
    throw new Error("SVG 文件不是有效的文本格式。");
  }
  const source = buffer.toString("utf8");
  if (!/<svg(?:\s|>)/i.test(source)) {
    throw new Error("文件扩展名是 SVG，但没有找到 SVG 根元素。");
  }
  const unsafeMarkup =
    /<\s{0,8}(?:[\w-]{1,64}:)?(?:script|foreignObject|iframe|object|embed|audio|video|set|animate\w{0,32})\b/i;
  const eventHandler = /\b(?:on[a-z]{1,32})\s{0,8}=/i;
  const referenceValues = [
    ...source.matchAll(/\b(?:href|xlink:href)\s{0,8}=\s{0,8}["']([^"']{0,2048})["']/gi),
  ].map((match) => match[1].trim());
  const hasExternalReference = [...referenceValues, ...cssUrlTargets(source)].some(
    (value) => value && !value.startsWith("#") && !value.startsWith("data:image/"),
  );
  if (
    unsafeMarkup.test(source) ||
    eventHandler.test(source) ||
    /@import\b/i.test(source) ||
    /image-set\s{0,8}\(/i.test(source) ||
    svgStyleHasEscapes(source) ||
    hasExternalReference
  ) {
    throw new Error("SVG 包含脚本、外部资源或其他不安全内容，已阻止渲染。");
  }
}

export async function readSkillImageAsset(directoryPath, requestedPath) {
  const { relativePath, resolvedFile, fileStats } = await resolveSkillFile(
    directoryPath,
    requestedPath,
  );
  const mimeType = imageMimeTypeForFile(relativePath);
  if (!mimeType) throw new Error("该文件不是支持预览的图片格式。");
  if (fileStats.size > SKILL_IMAGE_PREVIEW_LIMIT) {
    throw new Error(
      `图片超过 ${Math.round(SKILL_IMAGE_PREVIEW_LIMIT / 1_000_000)} MB，无法预览。`,
    );
  }

  if (mimeType === "image/svg+xml" && fileStats.size > SVG_VALIDATION_LIMIT) {
    throw new Error("SVG 超过 256 KB，未预览。");
  }
  const buffer = await readFile(resolvedFile);
  if (mimeType === "image/svg+xml") validateSvgPreview(buffer);
  return {
    buffer,
    mimeType,
    filename: path.basename(relativePath),
  };
}

async function hashFileForDiff(directoryPath, requestedPath) {
  const { resolvedFile } = await resolveSkillFile(directoryPath, requestedPath);
  const hash = createHash("sha256");
  await new Promise((resolve, reject) => {
    const stream = createReadStream(resolvedFile);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", resolve);
  });
  return hash.digest("hex");
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const results = new Array(items.length);
  let cursor = 0;

  async function run() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await mapper(items[index], index);
    }
  }

  await Promise.all(
    Array.from(
      { length: Math.min(concurrency, Math.max(items.length, 1)) },
      () => run(),
    ),
  );
  return results;
}

function diffEntryMetadata(entry) {
  if (!entry) return null;
  return {
    type: entry.type,
    size: entry.size,
    modifiedAt: entry.modifiedAt,
    language: entry.language,
    mimeType:
      entry.type === "file" ? imageMimeTypeForFile(entry.path) : null,
    linkTarget: entry.type === "symlink" ? entry.linkTarget : null,
  };
}

export async function compareSkillDirectories(leftDirectory, rightDirectory) {
  const [leftListing, rightListing] = await Promise.all([
    listSkillFiles(leftDirectory),
    listSkillFiles(rightDirectory),
  ]);
  const leftEntries = new Map(
    leftListing.entries
      .filter((entry) => entry.type !== "directory")
      .map((entry) => [entry.path, entry]),
  );
  const rightEntries = new Map(
    rightListing.entries
      .filter((entry) => entry.type !== "directory")
      .map((entry) => [entry.path, entry]),
  );
  const paths = [...new Set([...leftEntries.keys(), ...rightEntries.keys()])].sort(
    (left, right) => {
      if (left.toLowerCase() === "skill.md") return -1;
      if (right.toLowerCase() === "skill.md") return 1;
      return left.localeCompare(right);
    },
  );

  const compared = await mapWithConcurrency(paths, 6, async (entryPath) => {
    const left = leftEntries.get(entryPath) || null;
    const right = rightEntries.get(entryPath) || null;
    let change;

    if (!left) {
      change = "right-only";
    } else if (!right) {
      change = "left-only";
    } else if (left.type !== right.type) {
      change = "type-changed";
    } else if (left.type === "symlink") {
      change =
        left.linkTarget === right.linkTarget ? "unchanged" : "modified";
    } else if (left.size !== right.size) {
      change = "modified";
    } else {
      const [leftHash, rightHash] = await Promise.all([
        hashFileForDiff(leftDirectory, entryPath),
        hashFileForDiff(rightDirectory, entryPath),
      ]);
      change = leftHash === rightHash ? "unchanged" : "modified";
    }

    return {
      path: entryPath,
      name: path.basename(entryPath),
      change,
      left: diffEntryMetadata(left),
      right: diffEntryMetadata(right),
    };
  });
  const summary = {
    modified: compared.filter((entry) => entry.change === "modified").length,
    leftOnly: compared.filter((entry) => entry.change === "left-only").length,
    rightOnly: compared.filter((entry) => entry.change === "right-only").length,
    typeChanged: compared.filter((entry) => entry.change === "type-changed")
      .length,
    unchanged: compared.filter((entry) => entry.change === "unchanged").length,
    total: compared.length,
  };

  return {
    summary,
    entries: compared.filter((entry) => entry.change !== "unchanged"),
    truncated: leftListing.truncated || rightListing.truncated,
  };
}

function lineOperations(leftSource, rightSource) {
  const maxLines = 2_000;
  const allLeftLines = leftSource === "" ? [] : leftSource.split(/\r?\n/);
  const allRightLines = rightSource === "" ? [] : rightSource.split(/\r?\n/);
  const leftLines = allLeftLines.slice(0, maxLines);
  const rightLines = allRightLines.slice(0, maxLines);
  const truncated =
    allLeftLines.length > maxLines || allRightLines.length > maxLines;
  const columns = rightLines.length + 1;
  const cellCount = (leftLines.length + 1) * columns;
  const operations = [];

  if (cellCount <= 1_250_000) {
    const table = new Uint32Array(cellCount);
    for (let leftIndex = 1; leftIndex <= leftLines.length; leftIndex += 1) {
      for (
        let rightIndex = 1;
        rightIndex <= rightLines.length;
        rightIndex += 1
      ) {
        const cell = leftIndex * columns + rightIndex;
        table[cell] =
          leftLines[leftIndex - 1] === rightLines[rightIndex - 1]
            ? table[(leftIndex - 1) * columns + rightIndex - 1] + 1
            : Math.max(
                table[(leftIndex - 1) * columns + rightIndex],
                table[leftIndex * columns + rightIndex - 1],
              );
      }
    }

    let leftIndex = leftLines.length;
    let rightIndex = rightLines.length;
    while (leftIndex > 0 || rightIndex > 0) {
      if (
        leftIndex > 0 &&
        rightIndex > 0 &&
        leftLines[leftIndex - 1] === rightLines[rightIndex - 1]
      ) {
        operations.push({
          kind: "context",
          text: leftLines[leftIndex - 1],
        });
        leftIndex -= 1;
        rightIndex -= 1;
      } else if (
        rightIndex > 0 &&
        (leftIndex === 0 ||
          table[leftIndex * columns + rightIndex - 1] >
            table[(leftIndex - 1) * columns + rightIndex])
      ) {
        operations.push({
          kind: "added",
          text: rightLines[rightIndex - 1],
        });
        rightIndex -= 1;
      } else {
        operations.push({
          kind: "removed",
          text: leftLines[leftIndex - 1],
        });
        leftIndex -= 1;
      }
    }
    operations.reverse();
  } else {
    let prefixLength = 0;
    while (
      prefixLength < leftLines.length &&
      prefixLength < rightLines.length &&
      leftLines[prefixLength] === rightLines[prefixLength]
    ) {
      operations.push({
        kind: "context",
        text: leftLines[prefixLength],
      });
      prefixLength += 1;
    }
    let leftSuffix = leftLines.length - 1;
    let rightSuffix = rightLines.length - 1;
    const suffix = [];
    while (
      leftSuffix >= prefixLength &&
      rightSuffix >= prefixLength &&
      leftLines[leftSuffix] === rightLines[rightSuffix]
    ) {
      suffix.unshift({ kind: "context", text: leftLines[leftSuffix] });
      leftSuffix -= 1;
      rightSuffix -= 1;
    }
    for (let index = prefixLength; index <= leftSuffix; index += 1) {
      operations.push({ kind: "removed", text: leftLines[index] });
    }
    for (let index = prefixLength; index <= rightSuffix; index += 1) {
      operations.push({ kind: "added", text: rightLines[index] });
    }
    operations.push(...suffix);
  }

  let leftNumber = 0;
  let rightNumber = 0;
  const numbered = operations.map((operation) => {
    if (operation.kind !== "added") leftNumber += 1;
    if (operation.kind !== "removed") rightNumber += 1;
    return {
      ...operation,
      leftNumber: operation.kind === "added" ? null : leftNumber,
      rightNumber: operation.kind === "removed" ? null : rightNumber,
    };
  });
  const collapsed = [];
  for (let index = 0; index < numbered.length; ) {
    if (numbered[index].kind !== "context") {
      collapsed.push(numbered[index]);
      index += 1;
      continue;
    }
    let end = index;
    while (end < numbered.length && numbered[end].kind === "context") end += 1;
    const run = numbered.slice(index, end);
    if (run.length > 8) {
      collapsed.push(
        ...run.slice(0, 3),
        {
          kind: "skip",
          text: `${run.length - 6} 行未变化`,
          leftNumber: null,
          rightNumber: null,
        },
        ...run.slice(-3),
      );
    } else {
      collapsed.push(...run);
    }
    index = end;
  }

  return { lines: collapsed, truncated };
}

export async function readSkillDirectoryDiffFile(
  leftDirectory,
  rightDirectory,
  requestedPath,
) {
  const normalizedPath = String(requestedPath || "").split("\\").join("/");
  const [leftListing, rightListing] = await Promise.all([
    listSkillFiles(leftDirectory),
    listSkillFiles(rightDirectory),
  ]);
  const leftEntry =
    leftListing.entries.find(
      (entry) => entry.path === normalizedPath && entry.type !== "directory",
    ) || null;
  const rightEntry =
    rightListing.entries.find(
      (entry) => entry.path === normalizedPath && entry.type !== "directory",
    ) || null;
  if (!leftEntry && !rightEntry) throw new Error("差异列表中没有这个文件。");

  const left =
    leftEntry?.type === "file"
      ? await readSkillFileContent(leftDirectory, normalizedPath)
      : null;
  const right =
    rightEntry?.type === "file"
      ? await readSkillFileContent(rightDirectory, normalizedPath)
      : null;
  const existingSides = [left, right].filter(Boolean);
  const previewKind =
    existingSides.length > 0 &&
    existingSides.every(
      (side) => side.previewKind === "image" && side.previewable,
    )
    ? "image"
    : existingSides.length > 0 &&
        existingSides.every(
          (side) => side.previewKind === "text" && side.previewable,
        )
      ? "text"
      : "unavailable";
  const textDiff =
    previewKind === "text"
      ? lineOperations(right?.content || "", left?.content || "")
      : null;

  return {
    path: normalizedPath,
    name: path.basename(normalizedPath),
    previewKind,
    left,
    right,
    leftLinkTarget: leftEntry?.linkTarget || null,
    rightLinkTarget: rightEntry?.linkTarget || null,
    lines: textDiff?.lines || [],
    truncated: textDiff?.truncated || false,
    reason:
      previewKind === "unavailable"
        ? "该文件类型暂不支持内容级比较，可根据文件大小和修改时间判断。"
        : null,
  };
}

const UNIFIED_DIFF_LIMIT = 200_000;
const UNIFIED_CONTEXT = 3;

/**
 * GET /api/skill-diff-unified (review issue 4, 版本不同): the changed files of two copies of
 * one skill and one unified diff (`--- a/<path>` = left, `+++ b/<path>` = right), at most
 * 200 KB and 2,000 lines per file, with credential-shaped values masked (redact.mjs).
 * Binary and unreadable files are listed without content.
 */
export async function unifiedSkillDiff(leftDirectory, rightDirectory) {
  const comparison = await compareSkillDirectories(leftDirectory, rightDirectory);
  const parts = [];
  let size = 0;
  let truncated = comparison.truncated;
  let redacted = 0;
  const scrub = (line) => {
    const clean = scrubTokens(line);
    if (clean !== line) redacted += 1;
    return clean;
  };
  for (const entry of comparison.entries) {
    if (size >= UNIFIED_DIFF_LIMIT) {
      truncated = true;
      break;
    }
    const file = await readSkillDirectoryDiffFile(leftDirectory, rightDirectory, entry.path).catch(() => null);
    const header = `--- ${entry.left ? `a/${entry.path}` : "/dev/null"}\n+++ ${entry.right ? `b/${entry.path}` : "/dev/null"}\n`;
    if (!file || file.previewKind !== "text") {
      parts.push(`${header}（二进制或无法预览的文件，内容不同）\n`);
      continue;
    }
    // readSkillDirectoryDiffFile compares right → left: "added" lines are in the left copy only.
    const lines = file.lines;
    const changed = lines.map((line, index) => (line.kind !== "context" ? index : -1)).filter((index) => index >= 0);
    let text = header;
    let cursor = 0;
    while (cursor < changed.length) {
      const start = Math.max(0, changed[cursor] - UNIFIED_CONTEXT);
      let end = Math.min(lines.length, changed[cursor] + UNIFIED_CONTEXT + 1);
      while (cursor + 1 < changed.length && changed[cursor + 1] - UNIFIED_CONTEXT <= end) {
        cursor += 1;
        end = Math.min(lines.length, changed[cursor] + UNIFIED_CONTEXT + 1);
      }
      cursor += 1;
      const before = lines.slice(0, start);
      const hunk = lines.slice(start, end);
      const inLeft = (line) => line.kind !== "removed";
      const inRight = (line) => line.kind !== "added";
      const leftStart = before.filter(inLeft).length + 1;
      const rightStart = before.filter(inRight).length + 1;
      text += `@@ -${leftStart},${hunk.filter(inLeft).length} +${rightStart},${hunk.filter(inRight).length} @@\n`;
      for (const line of hunk) text += `${line.kind === "added" ? "-" : line.kind === "removed" ? "+" : " "}${scrub(line.text)}\n`;
    }
    if (file.truncated) {
      text += "（文件超过 2,000 行，后面的差异未显示）\n";
      truncated = true;
    }
    parts.push(text);
    size += text.length;
  }
  let diff = parts.join("");
  if (diff.length > UNIFIED_DIFF_LIMIT) {
    diff = `${diff.slice(0, UNIFIED_DIFF_LIMIT)}\n（差异超过 200 KB，后面的内容未显示）\n`;
    truncated = true;
  }
  return {
    summary: comparison.summary,
    files: comparison.entries.map((entry) => ({ path: entry.path, change: entry.change })),
    diff,
    truncated,
    redacted,
  };
}

export function sanitizeSkillDirectoryName(value) {
  return String(value || "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

function normalizeArchivePath(inputPath) {
  const normalized = String(inputPath || "")
    .split("\\")
    .join("/")
    .replace(/^\.\/+/, "");
  const parts = normalized.split("/");
  if (
    !normalized ||
    normalized.includes("\0") ||
    normalized.startsWith("/") ||
    /^[a-z]:\//i.test(normalized) ||
    parts.includes("..")
  ) {
    throw new Error("压缩包包含不安全的文件路径。");
  }
  return normalized;
}

export function inspectSkillArchive(archiveBuffer, originalFilename = "skill.skill", { root = null } = {}) {
  const input = Buffer.from(archiveBuffer);
  if (!input.length) throw new Error("压缩包是空的。");
  if (input.length > SKILL_ARCHIVE_LIMIT) {
    throw new Error("压缩包超过 25 MB，无法导入。");
  }

  let entryCount = 0;
  let unpackedSize = 0;
  const unpacked = unzipSync(input, {
    filter(file) {
      normalizeArchivePath(file.name);
      entryCount += 1;
      unpackedSize += file.originalSize;
      if (entryCount > SKILL_ENTRY_LIMIT) {
        throw new Error(`压缩包里的文件超过 ${SKILL_ENTRY_LIMIT} 个。`);
      }
      if (file.originalSize > SKILL_ARCHIVE_LIMIT) {
        throw new Error("压缩包里有超过 25 MB 的单个文件。");
      }
      if (unpackedSize > SKILL_UNPACKED_LIMIT) {
        throw new Error("压缩包解压后超过 100 MB。");
      }
      return !file.name.endsWith("/");
    },
  });
  const entries = Object.entries(unpacked).map(([entryPath, data]) => [normalizeArchivePath(entryPath), Buffer.from(data)]);
  return selectSkillFiles(entries, { originalFilename, root, seed: input });
}

/**
 * The one skill in a set of files (an unpacked .skill / .zip, or a folder): the folder of the
 * shallowest SKILL.md. Files outside it (a repository's README, other folders) are left out.
 * Several skills side by side need `root` (one of the listed `skills[].root`), else the error
 * has code "multiple-skills" and the list, so the user can pick one.
 */
function selectSkillFiles(rawEntries, { originalFilename, root = null, seed }) {
  const archiveEntries = rawEntries.filter(
    ([entryPath]) =>
      !entryPath.startsWith("__MACOSX/") &&
      path.posix.basename(entryPath) !== ".DS_Store",
  );
  const manifestPaths = archiveEntries
    .map(([entryPath]) => entryPath)
    .filter((entryPath) => path.posix.basename(entryPath).toLowerCase() === "skill.md")
    .sort(
      (left, right) =>
        left.split("/").length - right.split("/").length ||
        left.localeCompare(right),
    );
  if (!manifestPaths.length) {
    throw new HttpError(400, "没有找到 SKILL.md：这不是一个技能（技能文件夹里要有 SKILL.md）。", "no-skill");
  }
  const rootOf = (manifestPath) => manifestPath.slice(0, manifestPath.length - path.posix.basename(manifestPath).length);
  // Skill roots that are not inside another skill (examples/…/SKILL.md belong to their skill).
  const roots = [];
  for (const manifestPath of manifestPaths) {
    const candidate = rootOf(manifestPath);
    if (!roots.some((existing) => candidate.startsWith(existing))) roots.push(candidate);
  }
  let rootPrefix;
  if (root !== null && root !== undefined) {
    const wanted = String(root).replace(/^\/+|\/+$/gu, "");
    rootPrefix = roots.find((candidate) => candidate.replace(/\/$/u, "") === wanted);
    if (rootPrefix === undefined) throw new HttpError(400, "所选的技能文件夹不在这个包里。", "invalid-request");
  } else if (roots.length === 1) {
    rootPrefix = roots[0];
  } else {
    const skills = roots.slice(0, 50).map((candidate) => {
      const manifest = archiveEntries.find(([entryPath]) => entryPath === `${candidate}SKILL.md` || entryPath.toLowerCase() === `${candidate}skill.md`.toLowerCase());
      const name = manifest ? parseFrontmatter(manifest[1].toString("utf8"), path.posix.basename(candidate.replace(/\/$/u, "")) || "skill").name : null;
      return { root: candidate.replace(/\/$/u, ""), name: name || path.posix.basename(candidate.replace(/\/$/u, "")) };
    });
    throw Object.assign(new HttpError(409, `这里有 ${roots.length} 个技能，请选一个导入。`, "multiple-skills"), { details: { skills } });
  }
  const files = new Map();
  let ignoredCount = 0;
  for (const [entryPath, data] of archiveEntries) {
    if (rootPrefix && !entryPath.startsWith(rootPrefix)) {
      ignoredCount += 1;
      continue;
    }
    const relativePath = rootPrefix ? entryPath.slice(rootPrefix.length) : entryPath;
    if (!relativePath) continue;
    files.set(
      relativePath.toLowerCase() === "skill.md" ? "SKILL.md" : relativePath,
      data,
    );
  }

  const manifest = files.get("SKILL.md");
  if (!manifest) throw new HttpError(400, "SKILL.md 无法读取。", "no-skill");
  const rootName = rootPrefix
    ? rootPrefix.split("/").filter(Boolean).at(-1)
    : path.basename(originalFilename, path.extname(originalFilename));
  const parsed = parseFrontmatter(manifest.toString("utf8"), rootName);
  const directoryName =
    sanitizeSkillDirectoryName(parsed.name) ||
    sanitizeSkillDirectoryName(rootName) ||
    `imported-${createHash("sha1").update(seed).digest("hex").slice(0, 8)}`;

  return {
    originalFilename,
    directoryName,
    name: parsed.name || directoryName,
    displayName: parsed.displayName || parsed.name || directoryName,
    description: parsed.description,
    tags: parsed.tags,
    fileCount: files.size,
    byteCount: [...files.values()].reduce((total, file) => total + file.length, 0),
    ...(rootPrefix ? { root: rootPrefix.replace(/\/$/u, "") } : {}),
    ...(ignoredCount ? { ignoredCount } : {}),
    files,
  };
}

/**
 * The files of a folder the user picked (desktop folder dialog), with the archive limits:
 * entry count, single-file and total size; links are never followed (skipped and counted),
 * `.git` is skipped. Paths are relative with "/" separators.
 */
async function readSkillFolderEntries(folderPath) {
  if (typeof folderPath !== "string" || !path.isAbsolute(folderPath) || folderPath.includes("\0") || folderPath.length > 4096) {
    throw new HttpError(400, "请选择一个文件夹（完整路径）。", "invalid-request");
  }
  const rootPath = await realpath(folderPath).catch(() => null);
  const info = rootPath ? await stat(rootPath).catch(() => null) : null;
  if (!info?.isDirectory()) throw new HttpError(404, "找不到这个文件夹。", "not-found");
  if (rootPath === path.parse(rootPath).root || rootPath === (await realpath(HOME_DIRECTORY).catch(() => HOME_DIRECTORY))) {
    throw new HttpError(400, "请选择技能所在的文件夹，而不是整个磁盘或主目录。", "invalid-request");
  }
  const entries = [];
  let total = 0;
  let skippedLinks = 0;
  const visit = async (directory, relative, depth) => {
    if (depth > 12) return;
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === ".DS_Store") continue;
      const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
      const child = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        skippedLinks += 1;
        continue;
      }
      if (entry.isDirectory()) {
        await visit(child, childRelative, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      if (entries.length >= SKILL_ENTRY_LIMIT) throw new HttpError(400, `文件夹里的文件超过 ${SKILL_ENTRY_LIMIT} 个。`, "too-large");
      const size = (await stat(child)).size;
      if (size > SKILL_ARCHIVE_LIMIT) throw new HttpError(400, "文件夹里有超过 25 MB 的单个文件。", "too-large");
      total += size;
      if (total > SKILL_UNPACKED_LIMIT) throw new HttpError(400, "文件夹超过 100 MB。", "too-large");
      entries.push([normalizeArchivePath(childRelative), await readFile(child)]);
    }
  };
  await visit(rootPath, "", 0);
  return { entries, rootPath, skippedLinks };
}

export async function stageSkillArchive(
  archiveBuffer,
  originalFilename = "skill.skill",
  importRoot = IMPORT_DIRECTORY,
  { root = null } = {},
) {
  const inspected = inspectSkillArchive(archiveBuffer, originalFilename, { root });
  return stageInspected(inspected, archiveBuffer, importRoot, { source: path.extname(originalFilename).toLowerCase() === ".zip" ? "zip" : "skill" });
}

/** POST /api/import-folder { path, root? }: a folder the user picked, staged like an archive. */
export async function stageSkillFolder(folderPath, { root = null, importRoot = IMPORT_DIRECTORY } = {}) {
  const { entries, rootPath, skippedLinks } = await readSkillFolderEntries(folderPath);
  const seed = createHash("sha1").update(rootPath).update(String(entries.length)).digest();
  const inspected = selectSkillFiles(entries, { originalFilename: path.basename(rootPath), root, seed });
  return stageInspected(inspected, seed, importRoot, { source: "folder", ...(skippedLinks ? { skippedLinks } : {}) });
}

async function stageInspected(inspected, seed, importRoot, extra = {}) {
  const importId = createHash("sha1")
    .update(seed)
    .update(String(Date.now()))
    .digest("hex")
    .slice(0, 20);
  const rootPath = path.join(importRoot, importId, inspected.directoryName);
  await mkdir(rootPath, { recursive: true });
  for (const [relativePath, content] of inspected.files) {
    const destinationPath = path.resolve(rootPath, relativePath);
    if (!isWithin(rootPath, destinationPath)) {
      throw new Error("压缩包包含不安全的文件路径。");
    }
    await mkdir(path.dirname(destinationPath), { recursive: true });
    await writeFile(destinationPath, content);
  }
  const listing = await listSkillFiles(rootPath);
  const fingerprint = await fingerprintDirectory(rootPath);
  const imported = {
    importId,
    originalFilename: inspected.originalFilename,
    directoryName: inspected.directoryName,
    name: inspected.name,
    displayName: inspected.displayName,
    description: inspected.description,
    tags: inspected.tags,
    fileCount: inspected.fileCount,
    byteCount: inspected.byteCount,
    rootPath,
    shortHash: fingerprint.hash.slice(0, 8),
    entries: listing.entries,
    directoryCount: listing.directoryCount,
    ...(inspected.root ? { root: inspected.root } : {}),
    ...(inspected.ignoredCount ? { ignoredCount: inspected.ignoredCount } : {}),
    ...extra,
  };
  importedSkills.set(importId, imported);
  return imported;
}

function resolveImportedSkill(importId) {
  const normalizedId = String(importId || "");
  if (!/^[a-f0-9]{20}$/.test(normalizedId)) {
    throw new Error("导入记录无效。");
  }
  const imported = importedSkills.get(normalizedId);
  if (!imported) throw new Error("导入预览已失效，请重新选择要导入的技能。");
  return imported;
}

export async function createSkillArchive(
  directoryPath,
  directoryName,
  format = "skill",
) {
  const archiveLabel = format === "zip" ? "ZIP" : ".skill";
  const safeDirectoryName =
    sanitizeSkillDirectoryName(directoryName) || "exported-skill";
  const listing = await listSkillFiles(directoryPath);
  if (listing.truncated) {
    throw new Error(
      `${archiveLabel} 导出最多支持 ${SKILL_ENTRY_LIMIT} 个条目，请先精简技能目录。`,
    );
  }
  const archiveFiles = {};
  let unpackedSize = 0;
  for (const entry of listing.entries) {
    if (entry.type !== "file" && entry.type !== "symlink") continue;
    const candidatePath = path.resolve(directoryPath, entry.path);
    const resolvedRoot = await realpath(directoryPath);
    const resolvedFile = await realpath(candidatePath);
    if (!isWithin(resolvedRoot, resolvedFile)) continue;
    const fileStats = await stat(resolvedFile);
    if (!fileStats.isFile()) continue;
    if (fileStats.size > SKILL_ARCHIVE_LIMIT) {
      throw new Error(`${archiveLabel} 导出不支持超过 25 MB 的单个文件。`);
    }
    unpackedSize += fileStats.size;
    if (unpackedSize > SKILL_UNPACKED_LIMIT) {
      throw new Error(`${archiveLabel} 导出内容总大小不能超过 100 MB。`);
    }
    archiveFiles[`${safeDirectoryName}/${entry.path}`] = await readFile(resolvedFile);
  }
  if (!archiveFiles[`${safeDirectoryName}/SKILL.md`]) {
    throw new Error("技能目录中没有可打包的 SKILL.md。");
  }
  const archive = Buffer.from(zipSync(archiveFiles, { level: 6 }));
  if (archive.length > SKILL_ARCHIVE_LIMIT) {
    throw new Error(`${archiveLabel} 导出文件超过 25 MB，请先精简技能内容。`);
  }
  return archive;
}

/** Plans per-target actions with this service's paths; see server/sync-targets.mjs. */
function planTargetActions(input) {
  return planTargetWrites({
    ...input,
    expandPath: expandHome,
    compactPath: compactHome,
    displayHomeDirectory: HOME_DIRECTORY,
    backupDirectory: BACKUP_DIRECTORY,
    backupGroup: timestampLabel(),
  });
}

async function executePlanActions(plan) {
  const completed = [];
  for (const action of plan.actions) {
    if (action.action === "noop") {
      completed.push({ ...publicAction(action), result: "skipped" });
      continue;
    }
    const { skippedLinks } = await materializeSkillDirectory({
      sourcePath: action.sourcePath,
      destinationPath: action.writePath,
      backupPath: action.backupPath,
      mode: action.mode,
    });
    completed.push({ ...publicAction(action), skippedLinks, result: "completed" });
  }
  return completed;
}

async function buildImportPlan({ importId, targetAgentIds }) {
  const imported = resolveImportedSkill(importId);
  const config = await loadConfig();
  const scan = await getScan(true);
  const existingSkill = scan.skills.find(
    (skill) => skill.name.toLocaleLowerCase() === imported.name.toLocaleLowerCase(),
  );
  const planned = await planTargetActions({
    config,
    scanAgents: scan.agents,
    targetAgentIds,
    instances: existingSkill?.instances,
    source: {
      path: imported.rootPath,
      agentId: null,
      directoryName: imported.directoryName,
      shortHash: imported.shortHash,
    },
    mode: "copy",
  });
  return {
    importId,
    skillName: imported.name,
    displayName: imported.displayName,
    ...planned,
  };
}

async function planImportInstall(input) {
  return publicPlan(await buildImportPlan(input || {}));
}

export async function materializeSkillDirectory({
  sourcePath,
  destinationPath,
  backupPath = null,
  mode = "copy",
}) {
  // Plans resolve symlinked destinations to their real directory; writing over a link
  // here would silently detach the Agents that share it.
  const existing = await lstat(destinationPath).catch(() => null);
  if (existing?.isSymbolicLink()) {
    throw new HttpError(409, "目标是软链接，请重新生成同步计划后再写入。", "stale-plan");
  }
  const parentPath = path.dirname(destinationPath);
  const suffix = randomUUID();
  const destinationName = path.basename(destinationPath);
  const preparedPath = path.join(
    parentPath,
    `.${destinationName}.skill-control-new-${suffix}`,
  );
  const previousPath = path.join(
    parentPath,
    `.${destinationName}.skill-control-old-${suffix}`,
  );
  let previousMoved = false;
  let skippedLinks = [];

  await mkdir(parentPath, { recursive: true });
  try {
    if (mode === "symlink") {
      await symlink(sourcePath, preparedPath, "dir");
    } else {
      ({ skippedLinks } = await copySkillTree(sourcePath, preparedPath));
    }

    if (backupPath) {
      await mkdir(path.dirname(backupPath), { recursive: true });
      await cp(destinationPath, backupPath, {
        recursive: true,
        dereference: false,
        preserveTimestamps: true,
        errorOnExist: true,
      });
      await rename(destinationPath, previousPath);
      previousMoved = true;
    }

    try {
      await rename(preparedPath, destinationPath);
    } catch (error) {
      if (previousMoved && !(await pathExists(destinationPath))) {
        await rename(previousPath, destinationPath);
        previousMoved = false;
      }
      throw error;
    }

    if (previousMoved) {
      await rm(previousPath, { recursive: true, force: true });
      previousMoved = false;
    }
  } finally {
    await rm(preparedPath, { recursive: true, force: true });
    if (previousMoved && !(await pathExists(destinationPath))) {
      await rename(previousPath, destinationPath);
    }
  }
  return { skippedLinks };
}

async function executeImportInstall(input) {
  if (input?.confirm !== true) {
    throw new HttpError(400, "需要明确确认后才能安装到技能目录。", "confirm-required");
  }
  const plan = await buildImportPlan(input);
  const completed = await executePlanActions(plan);

  const historyEntry = {
    id: createHash("sha1")
      .update(`${Date.now()}:${plan.skillName}:import`)
      .digest("hex")
      .slice(0, 12),
    type: "import",
    skillName: plan.skillName,
    mode: "copy",
    targets: completed
      .filter((action) => action.result === "completed")
      .map((action) => action.agentName),
    backups: completed.filter((action) => action.backup).length,
    actions: await restorableActions(completed),
    createdAt: new Date().toISOString(),
  };
  await mkdir(STATE_DIRECTORY, { recursive: true });
  await appendFile(HISTORY_FILE, `${JSON.stringify(historyEntry)}\n`, "utf8");
  invalidateScanCache();
  return { ...publicPlan(plan), actions: completed, historyEntry };
}

function timestampLabel() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

/**
 * What a history entry needs to undo a write: where it went, the backup of what was there,
 * and a fingerprint of the result (so a later restore can tell whether it changed since).
 */
async function restorableActions(completed) {
  const actions = [];
  for (const action of completed) {
    if (action.result !== "completed" || !["create", "replace"].includes(action.action)) continue;
    actions.push({
      agentId: action.agentId,
      action: action.action,
      mode: action.mode,
      destination: action.destination,
      realDestination: action.realDestination,
      backup: action.backup || null,
      afterHash: await contentHash(expandHome(action.realDestination)).catch(() => null),
    });
  }
  return actions;
}

/** Internal plan with absolute write paths; use planSync() for the public view. */
export async function buildSyncPlan(
  config,
  scan,
  { sourceInstanceId, targetAgentIds, mode = "copy" },
) {
  const resolved = resolveInstance(scan, sourceInstanceId);
  if (!resolved) throw new Error("找不到同步来源，请重新扫描后再试。");
  const syncMode = mode === "symlink" ? "symlink" : "copy";
  const planned = await planTargetActions({
    config,
    scanAgents: scan.agents,
    targetAgentIds,
    instances: resolved.skill.instances,
    source: {
      path: resolved.instance.absolutePath,
      agentId: resolved.instance.agentId,
      directoryName: resolved.instance.directoryName,
      hash: resolved.instance.hash,
      shortHash: resolved.instance.shortHash,
    },
    mode: syncMode,
  });
  return {
    skillId: resolved.skill.id,
    skillName: resolved.skill.name,
    sourceInstanceId,
    sourceAgentId: resolved.instance.agentId,
    mode: syncMode,
    ...planned,
  };
}


async function planSync(input) {
  const config = await loadConfig();
  const scan = await getScan(true);
  return publicPlan(await buildSyncPlan(config, scan, input || {}));
}

async function executeSync(input) {
  if (input?.confirm !== true) {
    throw new HttpError(400, "需要明确确认后才能写入技能目录。", "confirm-required");
  }
  const config = await loadConfig();
  const scan = await getScan(true);
  const plan = await buildSyncPlan(config, scan, input);
  const completed = await executePlanActions(plan);

  const historyEntry = {
    id: createHash("sha1")
      .update(`${Date.now()}:${plan.skillName}`)
      .digest("hex")
      .slice(0, 12),
    type: "sync",
    skillName: plan.skillName,
    mode: plan.mode,
    targets: completed
      .filter((action) => action.result === "completed")
      .map((action) => action.agentName),
    backups: completed.filter((action) => action.backup).length,
    actions: await restorableActions(completed),
    createdAt: new Date().toISOString(),
  };
  await mkdir(STATE_DIRECTORY, { recursive: true });
  await appendFile(HISTORY_FILE, `${JSON.stringify(historyEntry)}\n`, "utf8");
  invalidateScanCache();
  return { ...publicPlan(plan), actions: completed, historyEntry };
}

function jsonResponse(response, statusCode, payload, origin) {
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  };
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers["access-control-allow-origin"] = origin;
    headers.vary = "Origin";
  }
  response.writeHead(statusCode, headers);
  response.end(JSON.stringify(payload));
}

function binaryResponse(response, statusCode, payload, headers = {}, origin) {
  const responseHeaders = {
    "content-type": "application/octet-stream",
    "content-length": String(payload.length),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...headers,
  };
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    responseHeaders["access-control-allow-origin"] = origin;
    responseHeaders["access-control-expose-headers"] = "content-disposition";
    responseHeaders.vary = "Origin";
  }
  response.writeHead(statusCode, responseHeaders);
  response.end(payload);
}

async function readRequestBuffer(request, limit = SKILL_ARCHIVE_LIMIT) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new Error("上传文件过大。");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readRequestBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 1_000_000) throw new Error("请求内容过大。");
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function originAllowed(request) {
  const origin = request.headers.origin;
  return !origin || ALLOWED_ORIGINS.has(origin);
}

/**
 * DNS-rebinding guard: a page on another site can resolve its own hostname to 127.0.0.1
 * and send same-origin (Origin-less) GETs. Only loopback Host headers that carry the
 * port this connection was accepted on are served.
 */
function hostAllowed(request) {
  const port = request.socket?.localPort;
  const host = String(request.headers.host || "").toLowerCase();
  if (!port || !host) return false;
  return [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`].includes(host);
}

// Content and asset routes that must never be readable by a cross-site page.
const SAME_SITE_ONLY_ROUTES = new Set([
  "/api/config-detail",
  "/api/capability-file",
  "/api/capability-asset",
  "/api/skill-asset",
  "/api/import-asset",
  "/api/import-folder",
  "/api/skill-diff-unified",
  "/api/plugin-asset",
  "/api/expert-avatar",
  "/api/agents/discover",
  "/api/agents/acknowledge",
  "/api/secrets",
  "/api/events",
  ...INSIGHT_ROUTES,
  ...MANAGE_ROUTES,
]);

function crossSiteBlocked(request, pathname) {
  return (
    (SAME_SITE_ONLY_ROUTES.has(pathname) || INSIGHT_ROUTE_PREFIXES.some((prefix) => pathname.startsWith(prefix))) &&
    String(request.headers["sec-fetch-site"] || "").toLowerCase() === "cross-site"
  );
}

/** Last line of defense: never echo the home directory in an error message. */
function publicErrorMessage(error) {
  let message = String(error?.message || "本地服务处理失败。").slice(0, 600);
  message = compactHomeInText(message, [HOME_DIRECTORY, REAL_HOME_DIRECTORY]);
  return message;
}

/** Folders POST /api/reveal may open besides a skill: only these (review issue 15). */
const REVEAL_TARGETS = { "data-dir": () => STATE_DIRECTORY };

/**
 * POST /api/reveal { instanceId } or { target: "data-dir" }: shows the folder in Finder /
 * Explorer / the file manager. Sandboxes and tests (SKILL_MANAGER_COMMAND_DIRS) open nothing.
 */
async function reveal(body) {
  if (typeof body?.target === "string") {
    const target = REVEAL_TARGETS[body.target];
    if (!target) throw new HttpError(400, "不能打开这个位置。", "invalid-request");
    const directory = target();
    await mkdir(directory, { recursive: true });
    const opened = commandDirectories() ? false : (await openInFileManager(directory, { select: false }), true);
    return { ok: true, opened, path: compactHomePath(directory, [HOME_DIRECTORY, REAL_HOME_DIRECTORY]) };
  }
  await revealPath(body?.instanceId);
  return { ok: true };
}

async function revealPath(instanceId) {
  const scan = await getScan();
  const resolved = resolveInstance(scan, instanceId);
  if (!resolved) throw new Error("找不到这个技能目录。");
  await openInFileManager(resolved.instance.absolutePath);
}

async function openInFileManager(targetPath, { select = true } = {}) {
  const [command, args] =
    process.platform === "darwin"
      ? ["open", select ? ["-R", targetPath] : [targetPath]]
      : process.platform === "win32"
        ? ["explorer.exe", [targetPath]]
        : ["xdg-open", [targetPath]];

  await new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

class HttpError extends Error {
  constructor(statusCode, message, code = null) {
    super(message);
    this.statusCode = statusCode;
    if (code) this.code = code;
  }
}

const integrationsLoader = createCachedLoader(() => scanIntegrations(HOME_DIRECTORY), {
  ttlMs: INTEGRATIONS_CACHE_TTL,
});
const activityLoader = createCachedLoader(
  async () => {
    const config = await loadConfig();
    return scanAgentActivity(HOME_DIRECTORY, {
      agentIds: config.agents.map((agent) => agent.id),
    });
  },
  { ttlMs: ACTIVITY_CACHE_TTL },
);

/**
 * Serves only images referenced by a scanned plugin manifest, inside its version root.
 * Ids come from the last integrations scan; this never starts a rescan. Plugin SVGs are
 * meant to be consumed through <img> only, and are additionally served with a sandbox
 * CSP and nosniff so a direct navigation cannot run script either.
 */
/** Reads a manifest-referenced image (png/jpg/svg ≤ 2 MB) inside its registered root. */
async function readManifestImage(asset, label) {
  if (!asset) throw new HttpError(404, `找不到这个${label}。`);
  let file;
  try {
    file = await resolveSkillFile(asset.root, asset.relativePath);
  } catch {
    throw new HttpError(404, `${label}已不存在或无法安全读取。`);
  }
  const { relativePath, resolvedFile, fileStats } = file;
  const mimeType = PLUGIN_ASSET_TYPES.get(path.extname(relativePath).toLowerCase());
  if (!mimeType) throw new Error(`${label}格式不受支持。`);
  if (fileStats.size > PLUGIN_ASSET_LIMIT) throw new Error(`${label}超过 2 MB。`);
  if (mimeType === "image/svg+xml" && fileStats.size > SVG_VALIDATION_LIMIT) {
    throw new Error(`${label}是超过 256 KB 的 SVG，未预览。`);
  }
  let buffer;
  try {
    buffer = await readFile(resolvedFile);
  } catch {
    throw new HttpError(404, `${label}已不存在或无法安全读取。`);
  }
  if (buffer.length > PLUGIN_ASSET_LIMIT) throw new Error(`${label}超过 2 MB。`);
  if (mimeType === "image/svg+xml") validateSvgPreview(buffer);
  return { buffer, mimeType, filename: path.basename(relativePath) };
}

const isAssetId = (value) => /^[a-f0-9]{24}$/u.test(String(value || ""));

async function readPluginAsset(assetIdValue) {
  if (!isAssetId(assetIdValue)) throw new HttpError(404, "找不到这个插件图标。");
  const integrations = await integrationsLoader.peek();
  return readManifestImage(integrations?.assets.get(assetIdValue), "插件图标");
}

/** Expert and team-member avatars registered by the last capability scan. */
async function readExpertAvatar(assetIdValue) {
  if (!isAssetId(assetIdValue)) throw new HttpError(404, "找不到这个专家头像。");
  const products = cachedCapabilityProducts || (await getCapabilityProducts());
  const asset = products
    .map((product) => product.assets?.get(assetIdValue))
    .find(Boolean);
  return readManifestImage(asset, "专家头像");
}

/** WorkBuddy experts (own or installed), Hermes profiles and OpenClaw agents of one agent. */
async function listCapabilityLinks(agentId) {
  const products = cachedCapabilityProducts || (await getCapabilityProducts());
  return products
    .flatMap((product) => product.items || [])
    .filter((item) => item.productId === agentId && (agentId !== "workbuddy" || item.origin === "mine" || item.installed))
    .slice(0, 100)
    .map((item) => ({ capabilityId: item.id, name: item.displayName || item.name, kind: item.kind, origin: item.origin || null }));
}

/** Folders searched for agent apps (tests point this at a temporary directory). */
function applicationDirectories() {
  const configured = String(process.env.SKILL_MANAGER_APPLICATION_DIRS || "")
    .split(path.delimiter)
    .filter((entry) => entry && path.isAbsolute(entry));
  return configured.length ? configured : defaultApplicationDirectories(HOME_DIRECTORY);
}

/** Agents with every root they load (adapter roots included), as absolute paths. */
async function updateTargetAgents() {
  const config = await loadConfig();
  const scan = await getScan();
  const scanned = new Map(scan.agents.map((agent) => [agent.id, agent]));
  return config.agents.map((agent) => ({
    ...agent,
    paths: [...new Set([...agent.paths, ...(scanned.get(agent.id)?.roots || []).map((root) => root.path).filter(Boolean)])].map(expandHome),
  }));
}

/**
 * SKILL_MANAGER_COMMAND_DIRS pins where commands may be found and run (tests point it at
 * fixture folders); without it the normal PATH and well-known install folders are used.
 */
function commandDirectories() {
  const configured = String(process.env.SKILL_MANAGER_COMMAND_DIRS || "")
    .split(path.delimiter)
    .filter((entry) => entry && path.isAbsolute(entry));
  return configured.length ? configured.map((directory) => ({ directory, nvm: false })) : null;
}

/** Config for the library: primary Agents as chosen, else the effective ones from the scan. */
async function libraryConfig() {
  const config = await loadConfig();
  if (config.primaryAgentIds?.length) return config;
  const scan = await getScan().catch(() => null);
  return { ...config, primaryAgentIds: scan?.effectivePrimaryAgentIds || [] };
}

/** Persists config.library.autoLink (POST /api/library/auto-link). */
async function saveAutoLinkSettings(autoLink) {
  const config = await loadConfig();
  await persistConfig({ ...config, library: { ...config.library, autoLink } });
  invalidateScanCache();
}

/** The scan instance of a library skill (per-agent installs copy from it). */
async function instanceIdFor(source) {
  if (typeof source?.instanceId === "string") return source.instanceId;
  if (typeof source?.library === "string") {
    const scan = await getScan(true);
    const libraryEntry = path.join(HOME_DIRECTORY, ".agents", "skills", source.library);
    for (const skill of scan.skills) for (const instance of skill.instances) if (expandHome(instance.path) === libraryEntry) return instance.id;
    throw new HttpError(404, "扫描结果里没有这个库技能，请重新扫描。", "not-found");
  }
  throw new HttpError(400, "缺少技能来源。", "invalid-request");
}

/** Where an install takes its files from: an imported .skill / zip / folder, an Agent's copy, a library entry. */
async function resolveInstallSource(source) {
  if (typeof source?.importId === "string") {
    const imported = resolveImportedSkill(source.importId);
    return { sourcePath: imported.rootPath, name: imported.directoryName, sourceHash: await contentHash(imported.rootPath), label: imported.displayName || imported.name };
  }
  if (typeof source?.instanceId === "string") {
    const resolved = resolveInstance(await getScan(true), source.instanceId);
    if (!resolved) throw new HttpError(404, "找不到这个技能，请重新扫描后再试。", "not-found");
    return { sourcePath: resolved.instance.absolutePath, name: resolved.instance.directoryName, sourceHash: await contentHash(resolved.instance.absolutePath), label: resolved.skill.name };
  }
  if (typeof source?.library === "string" && /^[\p{L}\p{N}_.@+ -]{1,128}$/u.test(source.library) && !source.library.startsWith(".")) {
    const sourcePath = path.join(HOME_DIRECTORY, ".agents", "skills", source.library);
    if (!(await pathExists(sourcePath))) throw new HttpError(404, "库中没有这个技能。", "not-found");
    return { sourcePath, name: source.library, sourceHash: await contentHash(sourcePath), label: source.library };
  }
  throw new HttpError(400, "缺少技能来源（importId、instanceId 或 library）。", "invalid-request");
}

const perAgentInstall = {
  async plan({ source, targetAgentIds }) {
    if (typeof source?.importId === "string") return planImportInstall({ importId: source.importId, targetAgentIds });
    return planSync({ sourceInstanceId: await instanceIdFor(source), targetAgentIds, mode: "copy" });
  },
  async apply({ source, targetAgentIds }) {
    if (typeof source?.importId === "string") return executeImportInstall({ importId: source.importId, targetAgentIds, confirm: true });
    return executeSync({ sourceInstanceId: await instanceIdFor(source), targetAgentIds, mode: "copy", confirm: true });
  },
};

/** SKILL_MANAGER_AUTO_LINK=off: no background runs (manual runs still work); …_WATCH=0: no file watching. */
const autoLinkOptions = () => ({
  disabled: ["0", "off", "false"].includes(String(process.env.SKILL_MANAGER_AUTO_LINK || "").toLowerCase()),
  noWatch: process.env.SKILL_MANAGER_AUTO_LINK_WATCH === "0",
  ...(Number(process.env.SKILL_MANAGER_AUTO_LINK_DEBOUNCE_MS) > 0 ? { debounceMs: Number(process.env.SKILL_MANAGER_AUTO_LINK_DEBOUNCE_MS) } : {}),
  onError: (error) => console.warn(`[skills] 自动接入失败：${error?.message || error}`),
});

let manageRoutes = null;
function getManageRoutes() {
  manageRoutes ||= createManageRoutes({
    homeDirectory: HOME_DIRECTORY,
    homes: [HOME_DIRECTORY, REAL_HOME_DIRECTORY],
    stateDirectory: STATE_DIRECTORY,
    backupDirectory: BACKUP_DIRECTORY,
    historyFile: HISTORY_FILE,
    getConfig: libraryConfig,
    getScan: () => getScan(),
    getAgents: updateTargetAgents,
    materialize: materializeSkillDirectory,
    commandDirectories: commandDirectories(),
    readBody: readRequestBody,
    afterWrite: invalidateScanCache,
    json: jsonResponse,
    saveAutoLinkSettings,
    autoLink: autoLinkOptions(),
    install: { resolveSource: resolveInstallSource, perAgent: perAgentInstall },
    ...(process.env.SKILL_MANAGER_LAUNCHER_DIR ? { launcher: { binDirectory: process.env.SKILL_MANAGER_LAUNCHER_DIR } } : {}),
  });
  return manageRoutes;
}

let insightRoutes = null;
// The fetch for network checks: Electron's net.fetch in the desktop app (startServer), so the
// system proxy applies; Node's fetch otherwise.
let networkFetch = null;
function getInsightRoutes() {
  insightRoutes ||= createInsightRoutes({
    homeDirectory: HOME_DIRECTORY,
    homes: [HOME_DIRECTORY, REAL_HOME_DIRECTORY],
    stateDirectory: STATE_DIRECTORY,
    applicationDirectories: applicationDirectories(),
    backupDirectory: BACKUP_DIRECTORY,
    historyFile: HISTORY_FILE,
    getScan: () => getScan(),
    getIntegrations: () => integrationsLoader.get(),
    getConfig: () => loadConfig(),
    getAgents: updateTargetAgents,
    listCapabilityLinks,
    materialize: materializeSkillDirectory,
    readBody: readRequestBody,
    afterWrite: invalidateScanCache,
    updatesOffline: process.env.SKILL_MANAGER_UPDATES_OFFLINE === "1",
    ...(networkFetch ? { fetchImpl: networkFetch } : {}),
    // config network.updateChecks and the first-run notice, read at every automatic check.
    autoCheck: autoCheckState,
    commandDirectories: commandDirectories(),
    getLibrary: () => getManageRoutes().libraryInternal(),
    getCliTools: () => getManageRoutes().detectTools(),
    json: jsonResponse,
    image: imageResponse,
  });
  return insightRoutes;
}

function configDetailContext() {
  return {
    homeDirectory: HOME_DIRECTORY,
    displayHomes: [HOME_DIRECTORY, REAL_HOME_DIRECTORY],
    getCapability: resolveCapability,
    getIntegrations: () => integrationsLoader.get(),
    async findSkillInstance(skillId, instanceId) {
      const scan = await getScan();
      const skill = scan.skills.find((item) => item.id === skillId);
      const instance = skill?.instances.find((item) => item.id === instanceId);
      return instance ? { skill, instance, absolutePath: expandHome(instance.path) } : null;
    },
  };
}

const IMAGE_RESPONSE_HEADERS = {
  "cache-control": "private, max-age=300",
  "content-security-policy":
    "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox",
  "cross-origin-resource-policy": "same-site",
};

function imageResponse(response, asset, origin) {
  binaryResponse(
    response,
    200,
    asset.buffer,
    {
      "content-type": asset.mimeType,
      "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(asset.filename)}`,
      ...IMAGE_RESPONSE_HEADERS,
    },
    origin,
  );
}

function publicCodexConnectors(codexConnectors) {
  const { available, source, cachedAt, connectors, warnings } = codexConnectors;
  return { available, source, cachedAt, connectors, warnings };
}

export async function handleRequest(request, response) {
  const origin = request.headers.origin;
  if (!hostAllowed(request)) {
    jsonResponse(response, 403, { error: "不允许的主机名，本地服务只接受回环地址访问。", code: "forbidden" });
    return;
  }
  if (!originAllowed(request)) {
    jsonResponse(response, 403, { error: "不允许的请求来源。", code: "forbidden" });
    return;
  }
  if (request.method === "OPTIONS") {
    const headers = {
      "access-control-allow-methods": "GET,PUT,POST,OPTIONS",
      "access-control-allow-headers":
        "content-type,x-skill-manager-confirm,x-skill-filename,x-skill-root",
      "access-control-max-age": "600",
    };
    if (origin && ALLOWED_ORIGINS.has(origin)) {
      headers["access-control-allow-origin"] = origin;
      headers.vary = "Origin";
    }
    response.writeHead(204, headers);
    response.end();
    return;
  }

  try {
    const requestUrl = new URL(request.url, `http://${request.headers.host}`);
    if (crossSiteBlocked(request, requestUrl.pathname)) {
      jsonResponse(response, 403, { error: "不允许跨站读取本地配置或资源。", code: "forbidden" }, origin);
      return;
    }
    if (await getManageRoutes().handle(request, requestUrl, response, origin)) return;
    if (await getInsightRoutes().handle(request, requestUrl, response, origin)) return;
    if (request.method === "GET" && requestUrl.pathname === "/api/health") {
      jsonResponse(
        response,
        200,
        { ok: true, service: "Skill Control local service" },
        origin,
      );
      return;
    }
    // Workbench event stream (spec INT-L3-06): the change history, as list_changes returns it.
    if (request.method === "GET" && requestUrl.pathname === "/api/events") {
      const query = parseEventsQuery(requestUrl.searchParams);
      if (query.error) {
        jsonResponse(response, 400, { error: query.error, code: "invalid-request" }, origin);
        return;
      }
      jsonResponse(response, 200, await readChangeEvents(HISTORY_FILE, query), origin);
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/config") {
      jsonResponse(response, 200, publicConfig(await loadConfig()), origin);
      return;
    }
    if (request.method === "PUT" && requestUrl.pathname === "/api/config") {
      const config = await saveConfig(await readRequestBody(request));
      jsonResponse(response, 200, publicConfig(config), origin);
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/scan") {
      const force = requestUrl.searchParams.get("force") === "1";
      if (force) installedAgents({ refresh: true });
      const [scan, config] = await Promise.all([getScan(force), loadConfig()]);
      jsonResponse(response, 200, withNewAgents(withSkillUsage(await withInstallState(scan), await skillUsage()), config), origin);
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/secrets") {
      jsonResponse(response, 200, await secretsInventory(), origin);
      return;
    }
    if (request.method === "POST" && requestUrl.pathname === "/api/agents/acknowledge") {
      jsonResponse(response, 200, await acknowledgeAgents(await readRequestBody(request)), origin);
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/agents/discover") {
      jsonResponse(response, 200, await discoverAgentsDaily({ force: requestUrl.searchParams.get("force") === "1" }), origin);
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/connectors") {
      const force = requestUrl.searchParams.get("force") === "1";
      const [smartOrder, integrations] = await Promise.allSettled([
        scanSmartOrderConnectors(HOME_DIRECTORY),
        integrationsLoader.get(force),
      ]);
      const smartOrderPayload =
        smartOrder.status === "fulfilled"
          ? smartOrder.value
          : {
              available: false,
              productId: "smartorder",
              productName: "订单来了",
              connectors: [],
              plugins: [],
              warnings: ["订单来了连接器读取失败，已跳过。"],
              scannedAt: new Date().toISOString(),
            };
      jsonResponse(
        response,
        200,
        {
          ...smartOrderPayload,
          codex: publicCodexConnectors(
            integrations.status === "fulfilled"
              ? integrations.value.codexConnectors
              : emptyCodexConnectors("Codex 连接器读取失败，已跳过。"),
          ),
        },
        origin,
      );
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/integrations") {
      const integrations = await integrationsLoader.get(requestUrl.searchParams.get("force") === "1");
      const stats = await skillUsage();
      jsonResponse(response, 200, { ...integrations.payload, plugins: withPluginUsage(integrations.payload.plugins, stats) }, origin);
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/plugins") {
      const { payload } = await integrationsLoader.get(requestUrl.searchParams.get("force") === "1");
      const stats = await skillUsage();
      jsonResponse(
        response,
        200,
        {
          plugins: withPluginUsage(payload.plugins, stats),
          sources: payload.sources,
          warnings: payload.warnings,
          scannedAt: payload.scannedAt,
        },
        origin,
      );
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/mcp") {
      const { payload } = await integrationsLoader.get(requestUrl.searchParams.get("force") === "1");
      jsonResponse(
        response,
        200,
        {
          servers: payload.mcpServers,
          matrix: payload.mcpMatrix,
          warnings: payload.warnings,
          scannedAt: payload.scannedAt,
        },
        origin,
      );
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/plugin-asset") {
      imageResponse(response, await readPluginAsset(requestUrl.searchParams.get("id")), origin);
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/config-detail") {
      jsonResponse(
        response,
        200,
        await buildConfigDetail(
          {
            kind: requestUrl.searchParams.get("kind"),
            id: requestUrl.searchParams.get("id"),
            instance: requestUrl.searchParams.get("instance"),
          },
          configDetailContext(),
        ),
        origin,
      );
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/expert-avatar") {
      imageResponse(response, await readExpertAvatar(requestUrl.searchParams.get("id")), origin);
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/agents/activity") {
      jsonResponse(
        response,
        200,
        await activityLoader.get(requestUrl.searchParams.get("force") === "1"),
        origin,
      );
      return;
    }
    if (
      request.method === "GET" &&
      requestUrl.pathname === "/api/capabilities"
    ) {
      const force = requestUrl.searchParams.get("force") === "1";
      jsonResponse(
        response,
        200,
        await scanCapabilityCatalog(HOME_DIRECTORY, { force }),
        origin,
      );
      return;
    }
    if (
      request.method === "GET" &&
      requestUrl.pathname === "/api/capability-files"
    ) {
      const capabilityIdValue = requestUrl.searchParams.get("capabilityId");
      const capability = await resolveCapability(capabilityIdValue);
      if (!capability) throw new Error("找不到这个专家或 Agent 配置。");
      jsonResponse(
        response,
        200,
        {
          ...(await listCapabilityFiles(capability)),
          capability: publicCapability(capability),
        },
        origin,
      );
      return;
    }
    if (
      request.method === "GET" &&
      requestUrl.pathname === "/api/capability-file"
    ) {
      const capabilityIdValue = requestUrl.searchParams.get("capabilityId");
      const requestedPath = requestUrl.searchParams.get("path");
      const capability = await resolveCapability(capabilityIdValue);
      if (!capability) throw new Error("找不到这个专家或 Agent 配置。");
      jsonResponse(
        response,
        200,
        await readCapabilityFile(capability, requestedPath),
        origin,
      );
      return;
    }
    if (
      request.method === "GET" &&
      requestUrl.pathname === "/api/capability-asset"
    ) {
      const capabilityIdValue = requestUrl.searchParams.get("capabilityId");
      const requestedPath = requestUrl.searchParams.get("path");
      const capability = await resolveCapability(capabilityIdValue);
      if (!capability) throw new Error("找不到这个专家或 Agent 配置。");
      if (
        isSensitiveCapabilityPath(requestedPath) ||
        (capability.allowedFiles &&
          !capability.allowedFiles.has(String(requestedPath || "")))
      ) {
        throw new Error("这个 Agent 配置文件未开放预览。");
      }
      const asset = await readSkillImageAsset(
        capability.rootPath,
        requestedPath,
      );
      binaryResponse(
        response,
        200,
        asset.buffer,
        {
          "content-type": asset.mimeType,
          "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(asset.filename)}`,
          "cache-control": "private, max-age=300",
          "content-security-policy":
            "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox",
          "cross-origin-resource-policy": "same-site",
        },
        origin,
      );
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/skill-diff-unified") {
      const scan = await getScan();
      const leftResolved = resolveInstance(scan, requestUrl.searchParams.get("leftInstanceId"));
      const rightResolved = resolveInstance(scan, requestUrl.searchParams.get("rightInstanceId"));
      if (!leftResolved || !rightResolved) throw new HttpError(404, "找不到需要比较的技能版本。", "not-found");
      if (leftResolved.skill.id !== rightResolved.skill.id) throw new HttpError(400, "只能比较同一个技能的不同安装版本。");
      const unified = await unifiedSkillDiff(leftResolved.instance.absolutePath, rightResolved.instance.absolutePath);
      const side = (instance) => ({ id: instance.id, agentId: instance.agentId, agentName: instance.agentName, shortHash: instance.shortHash, modifiedAt: instance.modifiedAt });
      jsonResponse(response, 200, { ...unified, skillName: leftResolved.skill.name, left: side(leftResolved.instance), right: side(rightResolved.instance) }, origin);
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/skill-diff") {
      const leftInstanceId = requestUrl.searchParams.get("leftInstanceId");
      const rightInstanceId = requestUrl.searchParams.get("rightInstanceId");
      const scan = await getScan();
      const leftResolved = resolveInstance(scan, leftInstanceId);
      const rightResolved = resolveInstance(scan, rightInstanceId);
      if (!leftResolved || !rightResolved) {
        throw new Error("找不到需要比较的技能版本。");
      }
      if (leftResolved.skill.id !== rightResolved.skill.id) {
        throw new Error("只能比较同一个技能的不同安装版本。");
      }
      const comparison = await compareSkillDirectories(
        leftResolved.instance.absolutePath,
        rightResolved.instance.absolutePath,
      );
      const publicInstance = (instance) => ({
        id: instance.id,
        agentId: instance.agentId,
        agentName: instance.agentName,
        shortHash: instance.shortHash,
        modifiedAt: instance.modifiedAt,
        fileCount: instance.fileCount,
        byteCount: instance.byteCount,
      });
      jsonResponse(
        response,
        200,
        {
          ...comparison,
          skillId: leftResolved.skill.id,
          skillName: leftResolved.skill.name,
          left: publicInstance(leftResolved.instance),
          right: publicInstance(rightResolved.instance),
        },
        origin,
      );
      return;
    }
    if (
      request.method === "GET" &&
      requestUrl.pathname === "/api/skill-diff-file"
    ) {
      const leftInstanceId = requestUrl.searchParams.get("leftInstanceId");
      const rightInstanceId = requestUrl.searchParams.get("rightInstanceId");
      const requestedPath = requestUrl.searchParams.get("path");
      const scan = await getScan();
      const leftResolved = resolveInstance(scan, leftInstanceId);
      const rightResolved = resolveInstance(scan, rightInstanceId);
      if (!leftResolved || !rightResolved) {
        throw new Error("找不到需要比较的技能版本。");
      }
      if (leftResolved.skill.id !== rightResolved.skill.id) {
        throw new Error("只能比较同一个技能的不同安装版本。");
      }
      jsonResponse(
        response,
        200,
        await readSkillDirectoryDiffFile(
          leftResolved.instance.absolutePath,
          rightResolved.instance.absolutePath,
          requestedPath,
        ),
        origin,
      );
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/skill-files") {
      const instanceId = requestUrl.searchParams.get("instanceId");
      const scan = await getScan();
      const resolved = resolveInstance(scan, instanceId);
      if (!resolved) throw new Error("找不到这个技能目录。");
      const listing = await listSkillFiles(resolved.instance.absolutePath);
      jsonResponse(
        response,
        200,
        {
          ...listing,
          instance: {
            id: resolved.instance.id,
            agentId: resolved.instance.agentId,
            agentName: resolved.instance.agentName,
            path: resolved.instance.path,
            shortHash: resolved.instance.shortHash,
          },
        },
        origin,
      );
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/skill-file") {
      const instanceId = requestUrl.searchParams.get("instanceId");
      const requestedPath = requestUrl.searchParams.get("path");
      const scan = await getScan();
      const resolved = resolveInstance(scan, instanceId);
      if (!resolved) throw new Error("找不到这个技能目录。");
      jsonResponse(
        response,
        200,
        await readSkillFileContent(
          resolved.instance.absolutePath,
          requestedPath,
        ),
        origin,
      );
      return;
    }
    if (
      request.method === "GET" &&
      requestUrl.pathname === "/api/skill-asset"
    ) {
      const instanceId = requestUrl.searchParams.get("instanceId");
      const requestedPath = requestUrl.searchParams.get("path");
      const scan = await getScan();
      const resolved = resolveInstance(scan, instanceId);
      if (!resolved) throw new Error("找不到这个技能目录。");
      const asset = await readSkillImageAsset(
        resolved.instance.absolutePath,
        requestedPath,
      );
      binaryResponse(
        response,
        200,
        asset.buffer,
        {
          "content-type": asset.mimeType,
          "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(asset.filename)}`,
          "cache-control": "private, max-age=300",
          "content-security-policy":
            "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox",
          "cross-origin-resource-policy": "same-site",
        },
        origin,
      );
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/export-skill") {
      const instanceId = requestUrl.searchParams.get("instanceId");
      const requestedFormat = requestUrl.searchParams.get("format") || "skill";
      if (!["skill", "zip"].includes(requestedFormat)) {
        throw new Error("不支持的导出格式。");
      }
      const scan = await getScan();
      const resolved = resolveInstance(scan, instanceId);
      if (!resolved) throw new Error("找不到要打包的技能目录。");
      const archive = await createSkillArchive(
        resolved.instance.absolutePath,
        resolved.instance.directoryName,
        requestedFormat,
      );
      const extension = requestedFormat === "zip" ? "zip" : "skill";
      const filename = `${sanitizeSkillDirectoryName(
        resolved.instance.directoryName,
      )}.${extension}`;
      binaryResponse(
        response,
        200,
        archive,
        {
          "content-type": "application/zip",
          "content-disposition": `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
        },
        origin,
      );
      return;
    }
    if (request.method === "POST" && requestUrl.pathname === "/api/import-skill") {
      const encodedFilename = String(
        request.headers["x-skill-filename"] || "imported.skill",
      );
      let originalFilename = "imported.skill";
      try {
        originalFilename = decodeURIComponent(encodedFilename);
      } catch {
        originalFilename = "imported.skill";
      }
      let root = null;
      try {
        root = request.headers["x-skill-root"] ? decodeURIComponent(String(request.headers["x-skill-root"])) : null;
      } catch {
        root = null;
      }
      const imported = await stageSkillArchive(
        await readRequestBuffer(request),
        originalFilename,
        IMPORT_DIRECTORY,
        { root },
      );
      const publicImported = { ...imported };
      delete publicImported.rootPath;
      jsonResponse(response, 200, publicImported, origin);
      return;
    }
    if (request.method === "POST" && requestUrl.pathname === "/api/import-folder") {
      const body = await readRequestBody(request);
      const imported = await stageSkillFolder(body?.path, { root: typeof body?.root === "string" ? body.root : null });
      const publicImported = { ...imported };
      delete publicImported.rootPath;
      jsonResponse(response, 200, publicImported, origin);
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/import-file") {
      const imported = resolveImportedSkill(
        requestUrl.searchParams.get("importId"),
      );
      jsonResponse(
        response,
        200,
        await readSkillFileContent(
          imported.rootPath,
          requestUrl.searchParams.get("path"),
        ),
        origin,
      );
      return;
    }
    if (
      request.method === "GET" &&
      requestUrl.pathname === "/api/import-asset"
    ) {
      const imported = resolveImportedSkill(
        requestUrl.searchParams.get("importId"),
      );
      const asset = await readSkillImageAsset(
        imported.rootPath,
        requestUrl.searchParams.get("path"),
      );
      binaryResponse(
        response,
        200,
        asset.buffer,
        {
          "content-type": asset.mimeType,
          "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(asset.filename)}`,
          "cache-control": "private, max-age=300",
          "content-security-policy":
            "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox",
          "cross-origin-resource-policy": "same-site",
        },
        origin,
      );
      return;
    }
    if (
      request.method === "POST" &&
      requestUrl.pathname === "/api/import-install"
    ) {
      const body = await readRequestBody(request);
      if (body.dryRun === false) {
        if (request.headers["x-skill-manager-confirm"] !== "yes") {
          throw new HttpError(400, "缺少安装确认标记。", "confirm-required");
        }
        jsonResponse(response, 200, await executeImportInstall(body), origin);
      } else {
        jsonResponse(response, 200, await planImportInstall(body), origin);
      }
      return;
    }
    if (request.method === "POST" && requestUrl.pathname === "/api/sync") {
      const body = await readRequestBody(request);
      if (body.dryRun === false) {
        if (request.headers["x-skill-manager-confirm"] !== "yes") {
          throw new HttpError(400, "缺少同步确认标记。", "confirm-required");
        }
        jsonResponse(response, 200, await executeSync(body), origin);
      } else {
        jsonResponse(response, 200, await planSync(body), origin);
      }
      return;
    }
    if (request.method === "POST" && requestUrl.pathname === "/api/reveal") {
      jsonResponse(response, 200, await reveal(await readRequestBody(request)), origin);
      return;
    }
    jsonResponse(response, 404, { error: "接口不存在。", code: "route-missing" }, origin);
  } catch (error) {
    const statusCode = Number.isInteger(error?.statusCode) ? error.statusCode : 400;
    const code = errorCode(error, statusCode);
    // Structured details some errors carry (import: the skills to choose from).
    const details = error?.details && typeof error.details === "object" && !Array.isArray(error.details) ? error.details : {};
    jsonResponse(response, statusCode, { error: publicErrorMessage(error), ...(code ? { code } : {}), ...details }, origin);
  }
}

export function startServer({
  port = SERVER_PORT,
  host = SERVER_HOST,
  fetchImpl = null,
} = {}) {
  if (typeof fetchImpl === "function") networkFetch = fetchImpl;
  const server = http.createServer(handleRequest);
  server.listen(port, host, () => {
    const address = server.address();
    const activePort =
      typeof address === "object" && address ? address.port : port;
    console.log(
      `  ➜  Skills:  http://${host}:${activePort} (local only)`,
    );
    // Agent product versions: checked when the cache is older than 24 h, then daily — after the
    // config is read, so the network switch and the first-run notice apply from the start.
    loadConfig()
      .catch(() => null)
      .finally(() => getInsightRoutes().versions.start().catch(() => {}));
    // Auto-link: a first run (records the baseline after an upgrade), then file-system watching.
    getManageRoutes().autoLink.start().catch((error) => console.warn(`[skills] 自动接入未启动：${error?.message || error}`));
  });
  server.on("close", () => {
    insightRoutes?.versions.stop();
    manageRoutes?.autoLink.stop();
  });
  return server;
}

const entryUrl = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (import.meta.url === entryUrl) {
  startServer();
}
