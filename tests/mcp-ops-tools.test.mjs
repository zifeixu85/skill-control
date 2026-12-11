import assert from "node:assert/strict";
import test from "node:test";
import { createOpsHandlers, opsToolDefinitions } from "../server/mcp-ops-tools.mjs";

// The update / integration tools with fake services: what an AI sees, what runs when the
// user asks, and that nothing asks for a second confirmation.

const versionView = (agents) => ({ checkedAt: "2026-12-12T00:00:00.000Z", offline: false, agents });
const codex = { id: "codex-cli", name: "Codex CLI", installed: { version: "0.166.0", source: "npm" }, latest: { version: "0.177.1" }, status: "update-available", remedy: { commands: ["npm install -g @openai/codex@latest"], prompt: "请帮我升级 Codex", action: { kind: "agent-update", id: "codex-cli" } } };
const cursor = { id: "cursor-app", name: "Cursor", installed: { version: "3.25.6", source: "app" }, latest: null, status: "unknown", reason: "请在应用里检查更新。", openApp: { bundleId: "com.todesktop.cursor" } };
const other = { id: "other-cli", name: "Other", installed: { version: "1.0.0", source: "cli" }, latest: { version: "2.0.0" }, status: "update-available", remedy: { commands: ["other upgrade"], prompt: "请帮我升级 Other" } };
const fresh = { id: "fresh-cli", name: "Fresh", installed: { version: "2.0.0", source: "npm" }, latest: { version: "2.0.0" }, status: "up-to-date" };

function fakeOps() {
  const calls = [];
  const versions = {
    view: async () => versionView([codex, cursor, other, fresh]),
    check: async () => {
      calls.push("versions.check");
      return versionView([codex, cursor, other, fresh]);
    },
    plan: async ({ id }) => {
      calls.push(`versions.plan:${id}`);
      return { planId: "p1", title: "把 Codex CLI 从 0.166.0 更新到 0.177.1" };
    },
    apply: async ({ planId, confirm }) => {
      calls.push(`versions.apply:${planId}:${confirm}`);
      return { ok: true, version: { before: "0.166.0", after: "0.177.1" }, steps: [{ display: "npm install -g @openai/codex@latest", exitCode: 0, output: `${"x".repeat(3_000)}added 1 package` }], historyEntry: { id: "h1" } };
    },
    openApp: async ({ id }) => {
      calls.push(`versions.open:${id}`);
      return { opened: true };
    },
  };
  const units = [
    { unitKey: "github:a/b:skill-a", title: "skill-a", sourceLabel: "GitHub", status: "update-available", current: "1", latest: "2", instanceCount: 1, changes: [{ title: "fix" }] },
    { unitKey: "github:a/b:skill-b", title: "skill-b", sourceLabel: "GitHub", status: "locally-modified", current: "1", latest: "2", localModified: true, instanceCount: 2 },
    { unitKey: "hermes:skill-c", title: "skill-c", sourceType: "hermes", status: "up-to-date", instanceCount: 1 },
  ];
  const updates = {
    startCheck: () => calls.push("updates.check"),
    waitForCheck: async () => {},
    view: async () => ({ checkedAt: "2026-12-12T00:00:00.000Z", counts: { "update-available": 1, "locally-modified": 1, "up-to-date": 1 }, units }),
    plan: async ({ unitKey, choice }) => {
      calls.push(`updates.plan:${unitKey}:${choice}`);
      if (unitKey.endsWith("skill-b") && !choice) return { requiresChoice: true, choices: ["keep-local", "overwrite", "save-as"] };
      if (unitKey.startsWith("hermes")) return { planId: null, instructions: "用 Hermes 更新这个技能", command: "hermes skills update skill-c" };
      return { planId: `u-${unitKey}` };
    },
    apply: async ({ planId, confirm }) => {
      calls.push(`updates.apply:${planId}:${confirm}`);
      return { ok: true, kind: "self", changed: [{ agentId: "codex", path: "~/.agents/skills/x", backup: "~/b" }], historyEntry: { id: "h2" } };
    },
  };
  const integrations = async () => ({
    plugins: [{ id: "codex:p1", displayName: "Plugin One", agentId: "codex", enabled: true, version: "1.0", skills: [1, 2] }],
    connectors: [{ id: "c1", name: "Gmail", status: "connected" }],
    mcpServers: [{ name: "srv", agentId: "codex", transport: "http", enabled: true, secretFields: ["http_headers.Authorization"], env: { TOKEN: "should-not-leak" } }],
  });
  const usage = async (days) => ({ windowLabel: `最近 ${days} 天`, index: { complete: true }, cost: { costUsd: 1 }, agents: [{ agentId: "claude", sessions: 2, activeDays: 1, tokens: { total: 10 }, costUsd: 1, cacheHitRate: 0.5, byModel: [{ model: "m", tokens: { total: 10 }, costUsd: 1 }], series: [1, 2, 3], cacheBySession: { a: 1 } }], topSkills: [{ name: "s", count: 3, costUsd: 0.1, agents: [] }] });
  return { ops: { versions, updates, integrations, usage }, calls };
}

function makeHandlers() {
  const { ops, calls } = fakeOps();
  let writes = 0;
  const handlers = createOpsHandlers({ getOps: async () => ops, onWrite: () => (writes += 1) });
  return { handlers, calls, writes: () => writes };
}

test("tool table: read or write only, nothing asks for confirmation, the data note on every tool", () => {
  const definitions = opsToolDefinitions("DATA.");
  assert.deepEqual(
    Object.fromEntries(definitions.map((tool) => [tool.name, tool._meta["workbench/tier"]])),
    { list_agent_versions: "read", update_agent: "write", list_skill_updates: "read", update_skill: "write", list_integrations: "read", get_usage: "read" },
  );
  for (const tool of definitions) {
    assert.ok(tool.description.endsWith("DATA."));
    assert.equal(tool.inputSchema.properties.confirmation, undefined);
    assert.equal(tool.annotations.readOnlyHint, tool._meta["workbench/tier"] === "read");
  }
});

test("list_agent_versions: last check by default, an online check when asked, how each product updates", async () => {
  const { handlers, calls } = makeHandlers();
  const cached = await handlers.list_agent_versions({});
  assert.deepEqual(calls, []);
  assert.match(cached.note, /check: true/u);
  assert.deepEqual(cached.updateAvailable, ["codex-cli", "other-cli"]);
  const rows = Object.fromEntries(cached.agents.map((row) => [row.id, row]));
  assert.equal(rows["codex-cli"].howToUpdate, "update_agent");
  assert.deepEqual(rows["codex-cli"].remedy.commands, ["npm install -g @openai/codex@latest"]);
  assert.match(rows["cursor-app"].howToUpdate, /opens the app/u);
  assert.match(rows["other-cli"].howToUpdate, /no verified command/u);
  assert.equal(rows["fresh-cli"].remedy, undefined);
  await handlers.list_agent_versions({ check: true });
  assert.deepEqual(calls, ["versions.check"]);
  await assert.rejects(handlers.list_agent_versions({ check: "yes" }), /true or false/u);
});

test("update_agent: runs the verified command at once and reports the new version; apps open; others return the commands", async () => {
  const { handlers, calls, writes } = makeHandlers();
  const done = await handlers.update_agent({ id: "codex-cli" });
  assert.deepEqual(calls, ["versions.plan:codex-cli", "versions.apply:p1:true"], "plan and apply in one call, no preview step");
  assert.equal(done.done, true);
  assert.deepEqual(done.version, { before: "0.166.0", after: "0.177.1" });
  assert.ok(done.steps[0].output.length <= 2_001 && done.steps[0].output.endsWith("added 1 package"), "output tail only");
  assert.equal(done.changeId, "h1");
  assert.equal(writes(), 1);

  const app = await handlers.update_agent({ id: "cursor-app" });
  assert.equal(app.opened, "Cursor");
  assert.ok(calls.includes("versions.open:cursor-app"));

  const manual = await handlers.update_agent({ id: "other-cli" });
  assert.equal(manual.done, false);
  assert.deepEqual(manual.remedy.commands, ["other upgrade"]);
  assert.match((await handlers.update_agent({ id: "fresh-cli" })).message, /最新/u);
  await assert.rejects(handlers.update_agent({ id: "nope" }), /No installed product/u);
  await assert.rejects(handlers.update_agent({ id: "../x" }), /invalid format/u);
  await assert.rejects(handlers.update_agent({}), /Missing/u);
});

test("skill updates: list with a status filter, update at once, stop for a choice on local edits, delegated sources return their command", async () => {
  const { handlers, calls, writes } = makeHandlers();
  const listed = await handlers.list_skill_updates({ status: "update-available" });
  assert.deepEqual(listed.units.map((unit) => unit.unit), ["github:a/b:skill-a"]);
  assert.deepEqual(listed.units[0].changes, ["fix"]);
  await handlers.list_skill_updates({ check: true });
  assert.ok(calls.includes("updates.check"));

  const updated = await handlers.update_skill({ unit: "github:a/b:skill-a" });
  assert.equal(updated.done, true);
  assert.equal(updated.undo, 'undo_change { "change": "h2" }');
  assert.ok(calls.includes("updates.apply:u-github:a/b:skill-a:true"));
  assert.equal(writes(), 1);

  const asks = await handlers.update_skill({ unit: "github:a/b:skill-b" });
  assert.deepEqual([asks.done, asks.needsChoice], [false, ["keep-local", "overwrite", "save-as"]]);
  assert.equal(writes(), 1, "nothing written before the choice");
  await handlers.update_skill({ unit: "github:a/b:skill-b", choice: "save-as" });
  assert.ok(calls.includes("updates.plan:github:a/b:skill-b:save-as"));
  await assert.rejects(handlers.update_skill({ unit: "github:a/b:skill-b", choice: "whatever" }), /invalid format/u);

  const delegated = await handlers.update_skill({ unit: "hermes:skill-c" });
  assert.deepEqual([delegated.done, delegated.command], [false, "hermes skills update skill-c"]);
});

test("list_integrations and get_usage: summaries only, never secret values", async () => {
  const { handlers } = makeHandlers();
  const all = await handlers.list_integrations({});
  assert.deepEqual(all.plugins, [{ id: "codex:p1", name: "Plugin One", agent: "codex", enabled: true, version: "1.0", skills: 2 }]);
  assert.deepEqual(all.mcpServers, [{ name: "srv", agent: "codex", transport: "http", enabled: true, secretFields: ["http_headers.Authorization"] }]);
  assert.doesNotMatch(JSON.stringify(all), /should-not-leak/u);
  assert.deepEqual(Object.keys(await handlers.list_integrations({ kind: "mcp" })), ["mcpServers"]);

  const usage = await handlers.get_usage({ days: 7 });
  assert.equal(usage.window, "最近 7 天");
  assert.deepEqual(usage.agents[0], { agent: "claude", sessions: 2, activeDays: 1, tokens: 10, costUsd: 1, cacheHitRate: 0.5, models: [{ model: "m", tokens: 10, costUsd: 1 }] });
  assert.deepEqual(usage.topSkills, [{ name: "s", uses: 3, costUsd: 0.1 }]);
  await assert.rejects(handlers.get_usage({ days: 0 }), /integer/u);
});

test("Hermes Agent updates with its own `hermes update` once the launcher is found", async () => {
  const { updateStepsFor } = await import("../server/agent-update-steps.mjs");
  const row = { agentId: "hermes", installed: { source: "cli", version: "0.21.5" }, internal: { versions: ["0.21.5"], program: "/home/u/.local/bin/hermes" } };
  assert.deepEqual(updateStepsFor(row).steps, [{ program: "/home/u/.local/bin/hermes", args: ["update"] }]);
  assert.equal(updateStepsFor({ ...row, internal: { versions: ["0.21.5"] } }), null, "no launcher, no one-click update");
});
