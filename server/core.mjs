import { homedir } from "node:os";
import path from "node:path";

/**
 * The app's services without HTTP, for the `skill-control` CLI (server/cli.mjs) and the MCP
 * server (server/mcp.mjs): the same library, plans, backups, history and lock the app's
 * routes use (assembled like server/manage-routes.mjs does), never the network.
 *
 * - `readOnly`: nothing is written at all, not even config or lock files.
 * - `origin`: recorded on every history line this process writes ("cli", "mcp").
 * - `getScan`: the skill scan, for single-Agent uninstall. The CLI has none (it uninstalls
 *   through `unlink`); the MCP server passes `scanSkills` below.
 */
export async function createCore({ readOnly = false, origin = "cli", getScan = null, homeDirectory = homedir() } = {}) {
  const stateDirectory = path.join(homeDirectory, ".agent-skill-manager");
  const backupDirectory = path.join(stateDirectory, "backups");
  const historyFile = path.join(stateDirectory, "history.jsonl");
  const [{ loadConfig, materializeSkillDirectory }, { createLibraryService }, { createRestoreService }, { readAutoLinkState }, { defaultSearchDirectories, findCommand }] = await Promise.all([
    import("./local-server.mjs"),
    import("./library-service.mjs"),
    import("./restore-service.mjs"),
    import("./auto-link.mjs"),
    import("./path-lookup.mjs"),
  ]);
  const expand = (value) => (value === "~" ? homeDirectory : value.startsWith("~/") ? path.join(homeDirectory, value.slice(2)) : path.resolve(value));
  // Primary Agents: the user's choice, else what the app last resolved, else the visible ones.
  const getConfig = async () => {
    const config = await loadConfig({ persist: !readOnly });
    const state = await readAutoLinkState(stateDirectory);
    return { ...config, primaryAgentIds: config.primaryAgentIds || state.effectivePrimaryAgentIds || config.visibleAgentIds };
  };
  const library = createLibraryService({
    homeDirectory,
    homes: [homeDirectory],
    stateDirectory,
    backupDirectory,
    historyFile,
    getConfig,
    findCommand: async (name) => findCommand(name, await defaultSearchDirectories({ homeDirectory })),
    readOnly,
    origin,
    // The app runs auto-link; a second process never does it in the background.
    autoLink: { disabled: true, noWatch: true },
  });
  const restore = createRestoreService({
    homeDirectory,
    homes: [homeDirectory],
    stateDirectory,
    backupDirectory,
    historyFile,
    getScan:
      getScan ||
      (async () => {
        throw new Error("命令行里不能卸载单个 Agent 的技能，请用 unlink 或在应用里操作。");
      }),
    getAgents: async () => (await getConfig()).agents.map((agent) => ({ ...agent, paths: agent.paths.map(expand) })),
    materialize: materializeSkillDirectory,
    onLinksChanged: (changes) => library.afterRestore(changes),
    readOnly,
    origin,
  });
  return { homeDirectory, stateDirectory, historyFile, getConfig, library, restore };
}

/** The skill scan the app shows (GET /api/scan without its UI extras); never writes caches or config. */
export async function scanSkills({ homeDirectory = homedir() } = {}) {
  const { loadConfig, scanAll } = await import("./local-server.mjs");
  return scanAll(await loadConfig({ persist: false }), { homeDirectory });
}
