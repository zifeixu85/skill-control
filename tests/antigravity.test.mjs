import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { detectInstalledAgents } from "../server/agent-detection.mjs";
import { listAgentFiles, readAgentFile } from "../server/agent-files.mjs";
import { hasAgentIcon } from "../server/agent-icons.mjs";
import { agentSettingsDetail } from "../server/agent-settings.mjs";
import { listAgentTools } from "../server/agent-tools.mjs";
import { detectInstalledVersions } from "../server/agent-versions.mjs";
import { scanAgentActivity } from "../server/agents-activity.mjs";
import { resolveAntigravityInstall, scanAntigravityPlugins } from "../server/antigravity.mjs";
import { loadAllowRules } from "../server/cli-tools.mjs";
import { scanIntegrations } from "../server/integrations.mjs";
import { tierOf } from "../server/library-agents.mjs";
import { scanAll } from "../server/local-server.mjs";
import { scanMcpInventory } from "../server/mcp-inventory.mjs";
import { buildSecretsInventory } from "../server/secrets-inventory.mjs";
import { loadUsageIndex, runUsageIndex } from "../server/usage-index.mjs";
import { usageForAgent, usageSummary } from "../server/usage-query.mjs";
import { createAntigravityHome } from "./fixtures/antigravity.mjs";
import { startTestServer } from "./fixtures/server.mjs";
import { writeFixtureFile } from "./fixtures/smartorder.mjs";

const POSIX = process.platform !== "win32";
const LIMIT = { timeout: 30_000, skip: !POSIX };

async function setup(context) {
  const home = await mkdtemp(path.join(tmpdir(), "antigravity-"));
  context.after(() => rm(home, { recursive: true, force: true }));
  await createAntigravityHome(home);
  return home;
}

test("Antigravity detection does not falsely trigger Gemini CLI, and skills-only folder is ignored", LIMIT, async (context) => {
  const skillsOnly = await mkdtemp(path.join(tmpdir(), "ag-skills-only-"));
  context.after(() => rm(skillsOnly, { recursive: true, force: true }));
  await writeFixtureFile(skillsOnly, ".gemini/config/skills/foo/SKILL.md", "---\nname: foo\ndescription: foo\n---\n");
  const none = await detectInstalledAgents({
    homeDirectory: skillsOnly,
    env: {},
    applicationDirectories: [path.join(skillsOnly, "Applications")],
    commandDirectories: [{ directory: path.join(skillsOnly, "bin"), nvm: false }],
  });
  assert.deepEqual([...none].filter(([, value]) => value.installed).map(([id]) => id), []);

  const home = await setup(context);
  const found = await detectInstalledAgents({
    homeDirectory: home,
    env: {},
    applicationDirectories: [path.join(home, "Applications")],
    commandDirectories: [{ directory: path.join(home, ".local", "bin"), nvm: false }],
  });
  assert.equal(found.get("antigravity").installed, true);
  assert.ok(found.get("antigravity").evidence.includes("~/.gemini/config/config.json"));
  assert.ok(found.get("antigravity").evidence.includes("command:agy"));
  assert.ok(found.get("antigravity").evidence.includes("app:Antigravity.app"));
  assert.equal(found.get("gemini").installed, false, "Antigravity files under ~/.gemini must not falsely mark Gemini CLI installed");
});

test("scans Antigravity skills, native library, skills.json and enabled plugin skills while skipping builtins", LIMIT, async (context) => {
  const home = await setup(context);
  const install = await resolveAntigravityInstall(home, { applicationDirectories: [path.join(home, "Applications")] });
  assert.deepEqual([install.available, install.version], [true, "2.40.0"]);

  const config = {
    agents: [{ id: "antigravity", name: "Antigravity", shortName: "AG", color: "#7ec4f2", paths: [path.join(home, ".gemini", "config", "skills")] }],
    visibleAgentIds: ["antigravity"],
    primaryAgentIds: ["antigravity"],
  };
  const scan = await scanAll(config, { homeDirectory: home, applicationDirectories: [path.join(home, "Applications")] });
  const agent = scan.agents.find((item) => item.id === "antigravity");
  assert.deepEqual([agent.available, agent.productVersion, agent.copyOnly], [true, "2.40.0", false]);
  assert.match(agent.installRoot, /\.gemini\/config\/skills$/u);

  const instances = scan.skills.flatMap((skill) => skill.instances.filter((instance) => instance.agentId === "antigravity"));
  const byName = Object.fromEntries(instances.map((instance) => [instance.name, instance]));
  assert.deepEqual(
    Object.keys(byName).sort(),
    ["ag-only", "declared-ok", "devtools-audit", "linked-shared", "shared-one"],
    "includes user, shared library, declared skills.json and enabled plugin skills; excludes disabled plugin, excluded and standalone builtins",
  );
  assert.equal(byName["devtools-audit"].readOnly, true);
  assert.equal(byName["devtools-audit"].source, "antigravity-plugin");
  assert.equal(byName["declared-ok"].readOnly, true);
  assert.equal(byName["declared-ok"].source, "antigravity-declared");
  assert.equal(tierOf("antigravity"), "native");
  assert.equal(await hasAgentIcon("antigravity", { homeDirectory: home, applicationDirectories: [path.join(home, "Applications")], platform: "darwin" }), true);
});

test("scans Antigravity plugins (JSONC, user + builtin), MCP servers (Streamable HTTP) and cached tools", LIMIT, async (context) => {
  const home = await setup(context);
  const pluginScan = await scanAntigravityPlugins(home);
  assert.equal(pluginScan.available, true);
  const byId = Object.fromEntries(pluginScan.plugins.map((plugin) => [plugin.id, plugin]));
  assert.deepEqual(Object.keys(byId).sort(), ["chrome-devtools-plugin", "disabled-plugin", "swarm"]);
  assert.deepEqual(
    [byId["chrome-devtools-plugin"].enabled, byId["chrome-devtools-plugin"].marketplace, byId["chrome-devtools-plugin"].version],
    [true, "antigravity-plugins-official", "1.14.0"],
  );
  assert.deepEqual(byId["chrome-devtools-plugin"].components.skills, ["devtools-audit"]);
  assert.deepEqual(byId["chrome-devtools-plugin"].components.agents, ["debugger"]);
  assert.deepEqual(byId["chrome-devtools-plugin"].components.mcpServers, [{ name: "plugin-cdp", transport: "stdio" }]);
  assert.equal(byId["disabled-plugin"].enabled, false);
  assert.deepEqual([byId.swarm.scope, byId.swarm.enabled], ["managed", true]);

  const mcp = await scanMcpInventory(home);
  const agServers = Object.fromEntries(mcp.servers.filter((server) => server.agentId === "antigravity").map((server) => [server.name, server]));
  assert.deepEqual(Object.keys(agServers).sort(), ["ag-local", "ag-remote", "plugin-cdp"], "disabled plugin MCP is excluded");
  assert.equal(agServers["ag-local"].transport, "stdio");
  assert.equal(agServers["ag-remote"].transport, "http", "Antigravity url is Streamable HTTP, not SSE");
  assert.equal(agServers["ag-remote"].host, "mcp.ag-fixture.test");
  assert.ok(agServers["ag-local"].likelySecretFields.includes("env.AG_API_KEY"));
  assert.ok(agServers["ag-remote"].likelySecretFields.includes("headers.Authorization"));

  const integrations = (await scanIntegrations(home)).payload;
  const tools = await listAgentTools("antigravity", { homeDirectory: home, homes: [home], integrations });
  const mcpGroup = tools.groups.find((group) => group.id === "mcp");
  const agLocalTool = mcpGroup.items.find((item) => item.name === "ag-local");
  assert.deepEqual(agLocalTool.tools, ["list_items", "run_sync"]);
  const hookGroup = tools.groups.find((group) => group.id === "hooks");
  assert.deepEqual(hookGroup.items.map((item) => [item.name, item.enabled]), [["audit-hook", true], ["paused-hook", false]]);
});

test("settings, files, allow rules, activity, versions and secrets inventory work safely with zero leaks", LIMIT, async (context) => {
  const home = await setup(context);
  const detail = await agentSettingsDetail("antigravity", home, [home]);
  const rows = Object.fromEntries(detail.rows.map((row) => [row.label, row.value]));
  assert.match(rows["权限预设"], /极速/u);
  assert.equal(rows["终端沙箱"], "是");
  assert.equal(rows["MCP 服务数"], "3");
  assert.equal(rows["已启用插件"], "2 / 3");
  assert.equal(rows["项目配置数"], "1");
  assert.match(rows["CLI 独立设置"], /已配置/u);
  assert.doesNotMatch(JSON.stringify(detail), /ZZ9/u);
  assert.equal(JSON.stringify(detail).includes(home), false);

  const files = await listAgentFiles("antigravity", { homeDirectory: home, homes: [home] });
  const fileGroups = Object.fromEntries(files.groups.map((group) => [group.id, group.files.map((file) => file.name)]));
  assert.deepEqual(fileGroups, {
    instructions: ["GEMINI.md"],
    rules: ["coding.md"],
    hooks: ["hooks.json"],
    declarative: ["skills.json"],
  });
  for (const file of files.groups.flatMap((group) => group.files)) {
    const read = await readAgentFile(file.id, { homeDirectory: home, homes: [home] });
    assert.doesNotMatch(read.text, /ZZ9/u, file.name);
    assert.equal(read.text.includes(home), false, file.name);
  }

  const allow = await loadAllowRules("antigravity", home);
  assert.equal(allow.check("lark-cli"), "present");
  assert.equal(allow.check("gh"), "missing");

  const activity = await scanAgentActivity(home, { agentIds: ["antigravity"] });
  const agActivity = activity.agents.find((item) => item.agentId === "antigravity");
  assert.deepEqual([agActivity.status, agActivity.files30d], ["ok", 1]);
  assert.ok(agActivity.bytes30d > 0);

  const versions = await detectInstalledVersions({
    homeDirectory: home,
    homes: [home],
    applicationDirectories: [path.join(home, "Applications")],
    searchDirectories: [],
  });
  const agApp = versions.find((row) => row.id === "antigravity-app");
  assert.equal(agApp.installed.version, "2.40.0");
  assert.deepEqual(agApp.feed, {
    kind: "electron",
    url: "https://updates.antigravity.google/manifest/latest-mac.yml",
    host: "updates.antigravity.google",
  });

  const secrets = await buildSecretsInventory({ homeDirectory: home, homes: [home], stateDirectory: path.join(home, "state") });
  const agSecrets = secrets.items.filter((item) => item.agents.includes("antigravity"));
  assert.ok(agSecrets.some((item) => item.keyName === "AG_API_KEY"));
  assert.ok(agSecrets.some((item) => item.keyName === "ANTIGRAVITY_API_KEY"));
  assert.ok(agSecrets.some((item) => item.keyName === "apiToken"));
  assert.doesNotMatch(JSON.stringify(secrets), /ZZ9/u);
});

test("no planted Antigravity secret or home path leaks across any HTTP endpoint", { timeout: 60_000, skip: !POSIX }, async (context) => {
  const home = await setup(context);
  const { request } = await startTestServer(context, home);
  const responses = [];
  const get = async (label, pathname) => {
    const response = await request(pathname);
    const body = await response.text();
    responses.push({ label, status: response.status, body });
    return { status: response.status, body };
  };

  const config = JSON.parse((await get("config", "/api/config")).body);
  assert.ok(config.agents.some((agent) => agent.id === "antigravity"));
  assert.equal(config.agents.some((agent) => agent.id === "gemini"), false);

  await get("scan", "/api/scan?force=1");
  await get("integrations", "/api/integrations?force=1");
  await get("mcp", "/api/mcp");
  await get("secrets", "/api/secrets");
  await get("health", "/api/health-report");
  await get("versions", "/api/agent-versions");
  await get("agent-detail", "/api/config-detail?kind=agent&id=antigravity");
  await get("mcp-local", "/api/config-detail?kind=mcp&id=ag-local");
  await get("mcp-remote", "/api/config-detail?kind=mcp&id=ag-remote");
  await get("plugin-detail", "/api/config-detail?kind=plugin&id=antigravity:chrome-devtools-plugin");
  await get("tools", "/api/agent-tools?agent=antigravity");
  const filesRes = JSON.parse((await get("files", "/api/agent-files?agent=antigravity")).body);
  for (const file of filesRes.groups.flatMap((group) => group.files)) {
    await get(`file:${file.name}`, `/api/agent-file?id=${file.id}`);
  }

  for (const response of responses) {
    assert.equal(response.status, 200, response.label);
    assert.doesNotMatch(response.body, /ZZ9/u, `leaked secret marker in ${response.label}`);
    assert.equal(response.body.includes(home), false, `leaked home path in ${response.label}`);
  }
});

test("indexes Antigravity tokens, cache reads, and read_file SKILL.md usage without storing text", LIMIT, async (context) => {
  const home = await setup(context);
  const now = Date.parse("2026-12-14T08:00:00Z");
  const transcriptLines = [
    JSON.stringify({
      type: "USER_INPUT",
      step_index: 0,
      created_at: "2026-12-13T10:00:00Z",
      content: "ZZ9userPromptSecret0123456789",
    }),
    JSON.stringify({
      type: "PLANNER_RESPONSE",
      step_index: 1,
      created_at: "2026-12-13T10:00:05Z",
      model: "gemini-4-hydrogen-tiered-xhigh",
      input_tokens: 1000,
      output_tokens: 200,
      cache_read_tokens: 3000,
      tool_calls: [
        { name: "read_file", args: { Path: path.join(home, ".gemini", "config", "skills", "ag-local-skill", "SKILL.md") } },
        { name: "view_file", args: { AbsolutePath: path.join(home, ".agents", "skills", "shared-skill", "SKILL.md") } },
        // Writes and shell commands must not be counted as skill invocations
        { name: "edit_file", args: { Path: path.join(home, ".agents", "skills", "edited-only", "SKILL.md") } },
        { name: "run_command", args: { CommandLine: "cat ~/.agents/skills/cmd-only/SKILL.md" } },
      ],
    }),
    JSON.stringify({
      type: "CHECKPOINT",
      step_index: 10,
      created_at: "2026-12-13T10:05:00Z",
      model: null,
      input_tokens: 500,
      output_tokens: 100,
      cache_read_tokens: 4000,
    }),
  ].join("\n");

  await writeFixtureFile(
    home,
    ".gemini/antigravity/brain/conv-1/.system_generated/logs/transcript.jsonl",
    `${transcriptLines}\n`,
  );
  // Forked conversation repeating step 1 with identical timestamp/tokens must be deduplicated,
  // while its own new step 2 is counted once.
  await writeFixtureFile(
    home,
    ".gemini/antigravity-cli/brain/conv-2/.system_generated/logs/transcript.jsonl",
    [
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        step_index: 1,
        created_at: "2026-12-13T10:00:05Z",
        model: "gemini-4-hydrogen-tiered-xhigh",
        input_tokens: 1000,
        output_tokens: 200,
        cache_read_tokens: 3000,
        tool_calls: [
          { name: "read_file", args: { Path: path.join(home, ".gemini", "config", "skills", "ag-local-skill", "SKILL.md") } },
          { name: "view_file", args: { AbsolutePath: path.join(home, ".agents", "skills", "shared-skill", "SKILL.md") } },
        ],
      }),
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        step_index: 2,
        created_at: "2026-12-14T01:00:00Z",
        model: "gemini-4-hydrogen-tiered-xhigh",
        input_tokens: 400,
        output_tokens: 50,
        cache_read_tokens: 600,
        tool_calls: [
          { name: "read_file", args: { Path: path.join(home, ".gemini", "config", "skills", "ag-local-skill", "SKILL.md") } },
        ],
      }),
    ].join("\n") + "\n",
  );

  const indexPath = path.join(home, "state", "usage-index.json");
  await runUsageIndex({ homeDirectory: home, indexPath, budgetMs: 10_000 });
  const index = await loadUsageIndex(indexPath);
  const rawIndex = await readFile(indexPath, "utf8");
  assert.doesNotMatch(rawIndex, /ZZ9/u);
  assert.equal(rawIndex.includes(home), false);

  const summary = usageSummary(index, { days: 30, now });
  const agy = summary.agents.find((agent) => agent.agentId === "antigravity");
  assert.ok(agy);
  assert.equal(agy.sessions, 2);
  assert.equal(agy.tokens.input, 1900);
  assert.equal(agy.tokens.output, 350);
  assert.equal(agy.tokens.cacheRead, 7600);
  assert.equal(agy.tokens.total, 9850);
  // 7600 / (1900 + 7600) = 0.8
  assert.equal(agy.cacheHitRate, 0.8);

  const agentView = usageForAgent(index, "antigravity", { days: 30, now });
  const counts = Object.fromEntries(agentView.topSkills.map((item) => [item.name, item.count]));
  assert.deepEqual(counts, {
    "ag-local-skill": 2,
    "shared-skill": 1,
  });
});
