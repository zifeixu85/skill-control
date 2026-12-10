import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createMcpServer, PROTOCOL_VERSIONS } from "../server/mcp.mjs";
import { markInstalled } from "./fixtures/agents.mjs";
import { writeFixtureFile } from "./fixtures/smartorder.mjs";

const POSIX = process.platform !== "win32";
const LIMIT = { timeout: 120_000, skip: !POSIX };
const MCP = fileURLToPath(new URL("../server/mcp.mjs", import.meta.url));
const CLI = fileURLToPath(new URL("../server/cli.mjs", import.meta.url));
const skill = (name) => `---\nname: ${name}\ndescription: ${name} fixture\n---\n# ${name}\n`;

async function setup(context) {
  const home = await mkdtemp(path.join(tmpdir(), "skill-control-mcp-stdio-"));
  context.after(() => rm(home, { recursive: true, force: true }));
  await writeFixtureFile(home, ".agents/skills/lib-one/SKILL.md", skill("lib-one"));
  await writeFixtureFile(home, ".claude/skills/.keep", "");
  await markInstalled(home, "codex", "claude");
  await writeFixtureFile(home, ".agent-skill-manager/config.json", `${JSON.stringify({
    version: 3,
    agents: [
      { id: "codex", name: "Codex", paths: ["~/.codex/skills", "~/.agents/skills"] },
      { id: "claude", name: "Claude Code", paths: ["~/.claude/skills"] },
    ],
    primaryAgentIds: ["codex", "claude"],
    knownAgentIds: ["codex", "claude"],
  })}\n`);
  return home;
}

/** Starts the server over stdio in a synthetic home; `rpc` sends a request and waits for its answer. */
function start(context, home, args = [MCP]) {
  const child = spawn(process.execPath, args, {
    env: { HOME: home, PATH: "/usr/bin:/bin", SKILL_MANAGER_COMMAND_DIRS: path.join(home, "bin"), SKILL_MANAGER_APPLICATION_DIRS: path.join(home, "Applications") },
    stdio: ["pipe", "pipe", "pipe"],
  });
  context.after(() => child.kill());
  const lines = [];
  const waiting = new Map();
  let buffer = "";
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    for (let index = buffer.indexOf("\n"); index >= 0; index = buffer.indexOf("\n")) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      lines.push(line);
      const message = JSON.parse(line); // every stdout line must be a JSON-RPC message
      waiting.get(message.id)?.(message);
    }
  });
  let next = 0;
  const send = (value) => child.stdin.write(`${typeof value === "string" ? value : JSON.stringify(value)}\n`);
  const rpc = (method, params, id = ++next) =>
    new Promise((resolve) => {
      waiting.set(id, resolve);
      send({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) });
    });
  const call = async (name, args = {}) => {
    const response = await rpc("tools/call", { name, arguments: args });
    return { isError: Boolean(response.result.isError), value: JSON.parse(response.result.content[0].text) };
  };
  const exit = new Promise((resolve) => child.once("exit", resolve));
  return { child, lines, send, rpc, call, exit, stderr: () => stderr };
}

test("protocol layer: initialize negotiates the version, notifications get no answer, unknown methods and bad requests are errors", async () => {
  const calls = [];
  let client = null;
  const server = createMcpServer({
    version: "9.9.9",
    onClient: (info) => (client = info),
    tools: { definitions: () => [{ name: "t" }], call: async (name, args) => (calls.push([name, args]), name === "boom" ? Promise.reject(Object.assign(new Error("bad"), { code: "x" })) : { ok: true }) },
  });
  const init = await server.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", clientInfo: { name: "claude-code", version: "2.1" } } });
  assert.equal(init.result.protocolVersion, "2025-03-26");
  assert.deepEqual(init.result.serverInfo, { name: "skill-control", title: "Skill Control", version: "9.9.9" });
  assert.deepEqual(init.result.capabilities, { tools: { listChanged: false } });
  assert.deepEqual(client, { client: "claude-code 2.1" });
  assert.equal((await server.handle({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } })).result.protocolVersion, PROTOCOL_VERSIONS[0]);
  assert.equal(await server.handle({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
  assert.deepEqual((await server.handle({ jsonrpc: "2.0", id: 3, method: "ping" })).result, {});
  assert.equal((await server.handle({ jsonrpc: "2.0", id: 4, method: "nope" })).error.code, -32601);
  assert.equal((await server.handle([{ jsonrpc: "2.0", id: 5, method: "ping" }])).error.code, -32600, "no batches");
  assert.equal((await server.handle({ id: 6, method: "ping" })).error.code, -32600);
  assert.equal((await server.handle({ jsonrpc: "2.0", id: 7, method: "tools/call", params: {} })).error.code, -32602);
  const ok = await server.handle({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "t", arguments: { a: 1 } } });
  assert.deepEqual([ok.result.isError, JSON.parse(ok.result.content[0].text)], [undefined, { ok: true }]);
  const failed = await server.handle({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "boom" } });
  assert.deepEqual([failed.result.isError, JSON.parse(failed.result.content[0].text)], [true, { error: "bad", code: "x" }]);
  assert.deepEqual(calls, [["t", { a: 1 }], ["boom", {}]]);
});

test("stdio: handshake, tools/list with tiers, a read, a write, then the change in list_changes; stdout carries JSON only", LIMIT, async (context) => {
  const home = await setup(context);
  const server = start(context, home);
  const init = await server.rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "stdio-test", version: "1" } });
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.match(init.result.serverInfo.version, /^\d+\.\d+\.\d+/u);
  server.send({ jsonrpc: "2.0", method: "notifications/initialized" });
  server.send("{not json");
  const list = await server.rpc("tools/list");
  assert.equal(list.result.tools.length, 16);
  assert.ok(list.result.tools.every((tool) => ["read", "write", "confirm"].includes(tool._meta["workbench/tier"])));

  const overview = await server.call("get_overview");
  assert.equal(overview.isError, false);
  assert.equal(overview.value.library.skills, 1);
  const bad = await server.call("get_skill", {});
  assert.deepEqual([bad.isError, bad.value.code], [true, "invalid-request"]);

  const linked = await server.call("link_skill", { skill: "lib-one", agents: ["claude"] });
  assert.equal(linked.value.done, true, JSON.stringify(linked.value));
  assert.equal(await readlink(path.join(home, ".claude", "skills", "lib-one")), path.join("..", "..", ".agents", "skills", "lib-one"));
  const changes = await server.call("list_changes");
  assert.deepEqual(changes.value.items.map((item) => [item.action, item.actor]), [["library.link", "ai:stdio-test 1"]]);

  server.child.stdin.end();
  assert.equal(await server.exit, 0);
  assert.ok(server.lines.some((line) => JSON.parse(line).error?.code === -32700), "a parse error is answered");
  assert.equal(server.lines.length, 7, "six answers plus the parse error; nothing else on stdout");
});

test("stdio: --read-only lists read tools only; `skill-control mcp` starts the same server; unknown flags exit 2", LIMIT, async (context) => {
  const home = await setup(context);
  const readOnly = start(context, home, [MCP, "--read-only"]);
  await readOnly.rpc("initialize", { protocolVersion: "2025-06-18" });
  const tools = (await readOnly.rpc("tools/list")).result.tools;
  assert.equal(tools.length, 8);
  assert.ok(tools.every((tool) => tool.annotations.readOnlyHint));
  readOnly.child.stdin.end();
  assert.equal(await readOnly.exit, 0);

  const viaCli = start(context, home, [CLI, "mcp"]);
  assert.equal((await viaCli.rpc("initialize", { protocolVersion: "2025-06-18" })).result.serverInfo.name, "skill-control");
  assert.equal((await viaCli.rpc("tools/list")).result.tools.length, 16);
  viaCli.child.stdin.end();
  assert.equal(await viaCli.exit, 0);

  const wrong = start(context, home, [MCP, "--bogus"]);
  assert.equal(await wrong.exit, 2);
  assert.match(wrong.stderr(), /--read-only/u);
});
