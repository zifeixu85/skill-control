import { realpath } from "node:fs/promises";
import path from "node:path";

/**
 * MCP tools for the rest of the app (server/mcp.mjs, next to server/mcp-tools.mjs): Agent
 * software versions and updates, skill / plugin updates, plugins, connectors and MCP servers,
 * and usage. They reuse the services behind the app's own pages (agent-versions.mjs,
 * update-service.mjs, integrations.mjs, usage-query.mjs), so an update an AI runs is the
 * same verified command, backup and history line as the app's one-click update.
 *
 * The user asking for it is the go-ahead: updates run at once (write tier), no preview step.
 * Only verified commands run (agent-update-steps.mjs, update-apply.mjs); a product without
 * one returns its commands and the AI instruction instead. Secret values are never returned.
 */

const PRODUCT_ID = /^[\w-]{1,60}$/u;
const UNIT_KEY = /^[\w:./@+-]{1,300}$/u;
const CHOICES = ["keep-local", "overwrite", "save-as"];
const OUTPUT_MAX = 2_000;
const LIST_MAX = 300;

export class OpsError extends Error {
  constructor(message, code = "invalid-request") {
    super(message);
    this.code = code;
  }
}

const clip = (value, max) => {
  const text = typeof value === "string" ? value : "";
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};
const tail = (value, max = OUTPUT_MAX) => {
  const text = typeof value === "string" ? value.trim() : "";
  return text.length > max ? `…${text.slice(-max)}` : text;
};

function arg(args, key, { pattern, required = false, max = 300 } = {}) {
  const value = args?.[key];
  if (value === undefined || value === null || value === "") {
    if (required) throw new OpsError(`Missing "${key}".`);
    return null;
  }
  if (typeof value !== "string" || value.length > max || (pattern && !pattern.test(value))) throw new OpsError(`"${key}" has an invalid format.`);
  return value;
}

function flag(args, key) {
  const value = args?.[key];
  if (value === undefined || value === null) return false;
  if (typeof value !== "boolean") throw new OpsError(`"${key}" must be true or false.`);
  return value;
}

/** A service error (CodedError / UpdateError carry a Chinese message for the user) as a tool error. */
async function guarded(work) {
  try {
    return await work();
  } catch (error) {
    if (error instanceof OpsError) throw error;
    throw new OpsError(clip(String(error?.message || error), 400), error?.code || "failed");
  }
}

/** The remedy text the app's "复制 AI 指令 / 复制命令" buttons copy. */
const remedyView = (remedy) =>
  remedy
    ? {
        ...(remedy.commands?.length ? { commands: remedy.commands.map((item) => clip(typeof item === "string" ? item : item.command || "", 400)).filter(Boolean) } : {}),
        ...(remedy.prompt ? { aiInstruction: clip(remedy.prompt, 1_500) } : {}),
      }
    : null;

function versionRow(row) {
  const howToUpdate = row.remedy?.action?.kind === "agent-update" ? "update_agent" : row.openApp ? "update_agent opens the app; it updates itself" : row.status === "update-available" ? "no verified command: see remedy" : null;
  return {
    id: row.id,
    name: row.name,
    installed: row.installed?.version || null,
    source: row.installed?.source || null,
    latest: row.latest?.version || null,
    status: row.status,
    ...(row.error ? { error: row.error } : {}),
    ...(row.reason ? { reason: row.reason } : {}),
    ...(howToUpdate ? { howToUpdate } : {}),
    ...(row.status === "update-available" && row.remedy ? { remedy: remedyView(row.remedy) } : {}),
  };
}

function unitRow(unit) {
  return {
    unit: unit.unitKey,
    title: unit.title,
    source: unit.sourceLabel || unit.sourceType,
    status: unit.status,
    current: unit.current ?? null,
    latest: unit.latest ?? null,
    ...(unit.localModified ? { localModified: true } : {}),
    ...(unit.reason ? { reason: clip(unit.reason, 200) } : {}),
    ...(unit.error ? { error: clip(typeof unit.error === "string" ? unit.error : unit.error.message || "", 200) } : {}),
    ...(unit.changes?.length ? { changes: unit.changes.slice(0, 5).map((change) => clip(change.title, 160)) } : {}),
    instances: unit.instanceCount,
  };
}

/** The real services, built like server/insight-routes.mjs builds them for the app. */
export async function createOpsServices({ core, scans }) {
  const [{ createAgentVersionService }, { createUpdateService }, { materializeSkillDirectory }, { scanIntegrations }, { loadUsageIndex }, query] = await Promise.all([
    import("./agent-versions.mjs"),
    import("./update-service.mjs"),
    import("./local-server.mjs"),
    import("./integrations.mjs"),
    import("./usage-index.mjs"),
    import("./usage-query.mjs"),
  ]);
  const homeDirectory = core.homeDirectory;
  const homes = [...new Set([homeDirectory, await realpath(homeDirectory).catch(() => homeDirectory)])];
  const offline = process.env.SKILL_MANAGER_UPDATES_OFFLINE === "1";
  const expand = (value) => (value === "~" ? homeDirectory : value.startsWith("~/") ? path.join(homeDirectory, value.slice(2)) : value);
  const versions = createAgentVersionService({ homeDirectory, homes, stateDirectory: core.stateDirectory, historyFile: core.historyFile, offline });
  const updates = createUpdateService({
    homeDirectory,
    homes,
    stateDirectory: core.stateDirectory,
    backupDirectory: path.join(core.stateDirectory, "backups"),
    historyFile: core.historyFile,
    getScan: () => scans.get(),
    // Every root each Agent loads, like the app's updateTargetAgents().
    getAgents: async () => {
      const [config, scan] = await Promise.all([core.getConfig(), scans.get()]);
      const roots = new Map(scan.agents.map((agent) => [agent.id, (agent.roots || []).map((root) => root.path).filter(Boolean)]));
      return config.agents.map((agent) => ({ ...agent, paths: [...new Set([...agent.paths, ...(roots.get(agent.id) || [])])].map(expand) }));
    },
    getConfig: core.getConfig,
    materialize: materializeSkillDirectory,
    ...(offline ? { fetchImpl: async () => { throw new TypeError("offline"); } } : {}),
  });
  return {
    versions,
    updates,
    integrations: async () => (await scanIntegrations(homeDirectory)).payload,
    usage: async (days) => query.usageSummary(await loadUsageIndex(path.join(core.stateDirectory, "usage-index.json")), { days }),
  };
}

/**
 * Handlers for OPS_TOOL_DEFINITIONS. `getOps()` resolves to { versions, updates,
 * integrations(), usage(days) } (createOpsServices, or fakes in tests); `onWrite()` runs after
 * anything that changed files.
 */
export function createOpsHandlers({ getOps, onWrite = () => {} }) {
  return {
    async list_agent_versions(args) {
      const check = flag(args, "check");
      const { versions } = await getOps();
      const view = await guarded(() => (check ? versions.check() : versions.view()));
      const rows = view.agents.map(versionRow);
      return {
        checkedAt: view.checkedAt,
        ...(view.offline ? { offline: true } : {}),
        updateAvailable: rows.filter((row) => row.status === "update-available").map((row) => row.id),
        agents: rows,
        ...(check ? {} : { note: "Versions are from the last check; pass check: true to check now." }),
      };
    },

    async update_agent(args) {
      const id = arg(args, "id", { required: true, pattern: PRODUCT_ID });
      const { versions } = await getOps();
      const view = await guarded(() => versions.view());
      const row = view.agents.find((item) => item.id === id);
      if (!row) throw new OpsError(`No installed product "${clip(id, 60)}". See list_agent_versions.`, "not-found");
      if (row.remedy?.action?.kind === "agent-update") {
        const plan = await guarded(() => versions.plan({ id }));
        const applied = await guarded(() => versions.apply({ planId: plan.planId, confirm: true }));
        onWrite();
        return {
          done: applied.ok,
          title: plan.title,
          version: applied.version,
          steps: applied.steps.map((step) => ({ command: step.display, exitCode: step.exitCode, output: tail(step.output) })),
          changeId: applied.historyEntry?.id || null,
        };
      }
      if (row.openApp) {
        await guarded(() => versions.openApp({ id }));
        return { done: false, opened: row.name, message: `${row.name} 是桌面应用，已经打开它；它在应用里自己检查并安装更新。` };
      }
      if (row.status === "up-to-date") return { done: true, message: `${row.name} 已经是最新版本（${row.installed?.version}）。` };
      return {
        done: false,
        message: row.status === "update-available" ? `${row.name} 没有已核实的一键更新命令。` : `${row.name} 还不知道有没有新版本：先 list_agent_versions { check: true }。`,
        ...(row.remedy ? { remedy: remedyView(row.remedy) } : {}),
      };
    },

    async list_skill_updates(args) {
      const check = flag(args, "check");
      const status = arg(args, "status", { pattern: /^[a-z-]{1,40}$/u });
      const { updates } = await getOps();
      if (check) {
        await guarded(async () => {
          updates.startCheck();
          await updates.waitForCheck();
        });
      }
      const view = await guarded(() => updates.view());
      const units = view.units.filter((unit) => !status || unit.status === status);
      return {
        checkedAt: view.checkedAt,
        counts: view.counts,
        units: units.slice(0, LIST_MAX).map(unitRow),
        ...(units.length > LIST_MAX ? { more: units.length - LIST_MAX } : {}),
        ...(check ? {} : { note: "Statuses are from the last check; pass check: true to check now." }),
      };
    },

    async update_skill(args) {
      const unitKey = arg(args, "unit", { required: true, pattern: UNIT_KEY });
      const choice = arg(args, "choice", { pattern: /^(keep-local|overwrite|save-as)$/u });
      const { updates } = await getOps();
      const plan = await guarded(() => updates.plan({ unitKey, choice }));
      if (plan.requiresChoice) {
        return { done: false, needsChoice: CHOICES, message: "本地改过这个技能：问用户要保留本地（keep-local）、覆盖（overwrite，先备份）还是另存为 <名称>@local（save-as），再带上 choice 调用。" };
      }
      if (!plan.planId) return { done: false, message: clip(plan.instructions || "这一项没有自动更新方式。", 300), ...(plan.command ? { command: clip(plan.command, 400) } : {}) };
      const applied = await guarded(() => updates.apply({ planId: plan.planId, confirm: true }));
      onWrite();
      return {
        done: applied.ok !== false,
        kind: applied.kind,
        ...(applied.changed ? { changed: applied.changed } : {}),
        ...(applied.savedAs ? { savedAs: applied.savedAs } : {}),
        ...(applied.commands ? { commands: applied.commands.map((command) => ({ command: command.command, exitCode: command.exitCode, output: tail(`${command.stdout || ""}\n${command.stderr || ""}`) })) } : {}),
        changeId: applied.historyEntry?.id || null,
        ...(applied.changed?.length ? { undo: `undo_change { "change": "${applied.historyEntry?.id}" }` } : {}),
      };
    },

    async list_integrations(args) {
      const kind = arg(args, "kind", { pattern: /^(plugins|connectors|mcp)$/u });
      const { integrations } = await getOps();
      const payload = await guarded(() => integrations());
      const plugins = (payload.plugins || []).map((plugin) => ({ id: plugin.id, name: plugin.displayName || plugin.name, agent: plugin.agentId || plugin.productId || null, enabled: plugin.enabled ?? null, version: plugin.version || null, skills: plugin.skills?.length ?? plugin.skillCount ?? null }));
      const connectors = (payload.connectors || []).map((connector) => ({ id: connector.id, name: connector.name || connector.displayName, status: connector.status || null }));
      // Summaries only: names of secret fields, never their values (mcp-inventory.mjs).
      const mcp = (payload.mcpServers || []).map((server) => ({ name: server.name, agent: server.agentId, transport: server.transport, enabled: server.enabled ?? null, ...(server.secretFields?.length ? { secretFields: server.secretFields } : {}) }));
      return {
        ...(!kind || kind === "plugins" ? { plugins: plugins.slice(0, LIST_MAX) } : {}),
        ...(!kind || kind === "connectors" ? { connectors: connectors.slice(0, LIST_MAX) } : {}),
        ...(!kind || kind === "mcp" ? { mcpServers: mcp.slice(0, LIST_MAX) } : {}),
      };
    },

    async get_usage(args) {
      const days = args?.days === undefined ? 30 : args.days;
      if (!Number.isInteger(days) || days < 1 || days > 3650) throw new OpsError('"days" must be an integer from 1 to 3650.');
      const { usage } = await getOps();
      const summary = await guarded(() => usage(days));
      // The app's page also draws series and per-session cache rows; the AI gets the totals.
      return {
        window: summary.windowLabel,
        index: summary.index,
        cost: summary.cost,
        agents: (summary.agents || []).map((agent) => ({
          agent: agent.agentId,
          sessions: agent.sessions,
          activeDays: agent.activeDays,
          tokens: agent.tokens?.total ?? null,
          costUsd: agent.costUsd,
          cacheHitRate: agent.cacheHitRate,
          models: (agent.byModel || []).slice(0, 6).map((model) => ({ model: model.model || model.id, tokens: model.tokens?.total ?? model.tokens ?? null, costUsd: model.costUsd ?? null })),
        })),
        topSkills: (summary.topSkills || []).slice(0, 20).map((skill) => ({ name: skill.name, uses: skill.count, costUsd: skill.costUsd })),
      };
    },
  };
}

const TIERS = {
  read: { readOnlyHint: true, destructiveHint: false },
  write: { readOnlyHint: false, destructiveHint: false },
};

/** Same shape as mcp-tools.mjs's tool(); `dataNote` is appended to every description. */
export function opsToolDefinitions(dataNote) {
  const tool = (name, tier, title, description, properties = {}, required = [], hints = {}) => ({
    name,
    title,
    description: `${description} ${dataNote}`,
    inputSchema: { type: "object", properties, required, additionalProperties: false },
    annotations: { title, ...TIERS[tier], openWorldHint: true, ...hints },
    _meta: { "workbench/tier": tier },
  });
  const CHECK = { type: "boolean", description: "Check online now (takes a few seconds) instead of using the last check." };
  return [
    tool(
      "list_agent_versions",
      "read",
      "Agent software versions",
      "Installed version, latest version and status of each AI Agent program and app (Codex, Claude Code, OpenClaw, Cursor, …), and how each one updates: update_agent, the app's own updater, or the commands to run.",
      { check: CHECK },
    ),
    tool(
      "update_agent",
      "write",
      "Update an Agent program",
      "Updates one product from list_agent_versions right away when the user asks: runs its verified update command (e.g. npm install -g <pkg>@latest, claude update) and returns the output and the new version; for a desktop app it opens the app so it updates itself. Products without a verified command return the commands instead. Recorded in history.",
      { id: { type: "string", description: "Product id from list_agent_versions, e.g. codex-cli, claude-cli." } },
      ["id"],
    ),
    tool(
      "list_skill_updates",
      "read",
      "Skill and plugin updates",
      "Skills, skill packs and plugins with an upstream (GitHub, Codex marketplace, Hermes, git): current and latest version, status (update-available, up-to-date, locally-modified, …) and what changed.",
      { check: CHECK, status: { type: "string", description: "Only units with this status, e.g. update-available." } },
    ),
    tool(
      "update_skill",
      "write",
      "Update a skill or plugin",
      "Updates one unit from list_skill_updates right away when the user asks: downloads and verifies it, backs up what it replaces (undo with undo_change), or runs the source's own update command. If the user changed it locally it stops and asks for a choice.",
      { unit: { type: "string", description: "Unit key from list_skill_updates." }, choice: { type: "string", enum: CHOICES, description: "Only when it asked: keep-local, overwrite (backed up first) or save-as <name>@local." } },
      ["unit"],
    ),
    tool(
      "list_integrations",
      "read",
      "Plugins, connectors and MCP servers",
      "Installed plugins per Agent, Codex connectors, and MCP servers configured in each Agent (names of secret fields only, never values).",
      { kind: { type: "string", enum: ["plugins", "connectors", "mcp"], description: "Only this kind (default: all)." } },
      [],
      { openWorldHint: false },
    ),
    tool(
      "get_usage",
      "read",
      "Usage and cost",
      "Sessions, tokens, cost and skills used per Agent over the last N days, from the usage index the app keeps.",
      { days: { type: "integer", minimum: 1, maximum: 3650, description: "Default 30." } },
      [],
      { openWorldHint: false },
    ),
  ];
}
