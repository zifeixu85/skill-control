import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadTs } from "./helpers/load-ts.mjs";

const embed = await loadTs("app/lib/workbench-embed.ts");
const SKILL = "0123456789abcdef";
const self = { name: "self" };
const parent = { name: "parent" };

test("embed parent: only a loopback http page that frames us; never when not embedded", () => {
  const resolve = (env) => embed.resolveEmbedParent({ self, parent, ...env });
  assert.equal(embed.resolveEmbedParent({ self, parent: self, ancestorOrigins: ["http://127.0.0.1:8080"] }), null, "not embedded: nothing");
  assert.equal(embed.resolveEmbedParent({ self, parent: null }), null);
  assert.deepEqual(resolve({ ancestorOrigins: ["http://127.0.0.1:8080"] }), { parent, origin: "http://127.0.0.1:8080" });
  assert.deepEqual(resolve({ ancestorOrigins: ["http://localhost:3000", "https://example.com"] }), { parent, origin: "http://localhost:3000" });
  assert.equal(resolve({ ancestorOrigins: ["https://127.0.0.1:8080"] }), null, "https is not loopback http");
  assert.equal(resolve({ ancestorOrigins: ["http://example.com"] }), null);
  assert.equal(resolve({ ancestorOrigins: ["http://127.0.0.1.evil.test:80"] }), null);
  assert.equal(resolve({ ancestorOrigins: [] }), null, "ancestorOrigins present but empty: no referrer fallback");
  assert.equal(resolve({ ancestorOrigins: ["http://127.0.0.1:8080"], referrer: "http://example.com/" }).origin, "http://127.0.0.1:8080", "ancestorOrigins wins");
  assert.deepEqual(resolve({ ancestorOrigins: null, referrer: "http://127.0.0.1:8080/shell?x=1" }), { parent, origin: "http://127.0.0.1:8080" });
  assert.equal(resolve({ ancestorOrigins: null, referrer: "http://127.0.0.1:43111/", selfOrigin: "http://127.0.0.1:43111" }), null, "our own referrer is not a parent");
  assert.equal(resolve({ ancestorOrigins: null, referrer: "" }), null);
  assert.equal(embed.isLoopbackOrigin("http://127.0.0.1:99999"), false);
});

test("context message: page, path, title, and the open skill as skillcontrol:skill:<id>", () => {
  const skillPage = embed.contextMessage({ page: "skills", agentId: null, skillId: SKILL, skillTitle: "可移植技能" });
  assert.deepEqual(skillPage, {
    type: "workbench:context",
    path: `/skills/${SKILL}`,
    title: "可移植技能",
    workbench: "skillcontrol",
    module: "skills",
    object: { kind: "skill", id: SKILL, title: "可移植技能", ref: `skillcontrol:skill:${SKILL}` },
  });
  assert.deepEqual(embed.contextMessage({ page: "skills", agentId: null, skillId: null }), { type: "workbench:context", path: "/skills", title: "技能", workbench: "skillcontrol", module: "skills" });
  const home = embed.contextMessage({ page: "home", agentId: null, skillId: SKILL, skillTitle: "x" });
  assert.equal(home.object, undefined, "a skill selected earlier is not reported off the skills page");
  assert.deepEqual([home.path, home.title], ["/home", "概览"]);
  const agent = embed.contextMessage({ page: "agent", agentId: "codex", skillId: null, agentName: "Codex" });
  assert.deepEqual([agent.path, agent.title, agent.module], ["/agent/codex", "Codex", "agent"]);
  assert.equal(embed.contextMessage({ page: "skills", agentId: null, skillId: "../evil" }).object, undefined, "malformed ids are dropped");
  const long = embed.contextMessage({ page: "skills", agentId: null, skillId: SKILL, skillTitle: `  ${"长".repeat(300)}\n` });
  assert.equal(long.title.length, 120);
  assert.ok(long.title.endsWith("…"));
  assert.equal(long.object.title, long.title);
  assert.equal(embed.contextMessage({ page: "skills", agentId: null, skillId: SKILL, skillTitle: null }).title, "技能", "no title yet: the page name");
  assert.equal(embed.clip("😀😀😀", 3), "😀…", "never splits a surrogate pair");
});

test("ready message carries the protocol version, workbench id, version and declared level", () => {
  assert.deepEqual(embed.readyMessage("0.4.0"), { type: "workbench:ready", v: 1, workbench: "skillcontrol", version: "0.4.0", level: embed.WORKBENCH_LEVEL });
  assert.equal(embed.readyMessage("").version, "unknown");
});

test("incoming messages: only from window.parent at its origin; navigate opens a skill, an Agent or a page", () => {
  const expected = { parent, origin: "http://127.0.0.1:8080" };
  const from = (data, overrides = {}) => embed.parentMessageType({ source: parent, origin: expected.origin, data, ...overrides }, expected);
  assert.equal(from({ type: "workbench:refresh" }), "workbench:refresh");
  assert.equal(from({ type: "workbench:refresh" }, { origin: "http://127.0.0.1:9999" }), null);
  assert.equal(from({ type: "workbench:refresh" }, { source: self }), null);
  assert.equal(from({ type: "workbench:refresh" }, { source: null }), null);
  assert.equal(from("workbench:refresh"), null);
  assert.equal(from({ type: 3 }), null);

  assert.deepEqual(embed.navigateTarget({ type: "workbench:navigate", object: { ref: `skillcontrol:skill:${SKILL}` } }), { page: "skills", skillId: SKILL });
  assert.equal(embed.navigateTarget({ object: { ref: `wb:client:${SKILL}` } }), null, "another workbench's object");
  assert.equal(embed.navigateTarget({ object: { ref: "skillcontrol:skill:nothex" } }), null);
  assert.deepEqual(embed.navigateTarget({ path: `/skills/${SKILL}` }), { page: "skills", skillId: SKILL });
  assert.deepEqual(embed.navigateTarget({ path: "#/agent/claude" }), { page: "agent", agentId: "claude" });
  assert.deepEqual(embed.navigateTarget({ path: "/library" }), { page: "library" });
  assert.deepEqual(embed.navigateTarget({ path: "settings" }), { page: "settings" });
  for (const bad of [{ path: "/nope" }, { path: "/skills/x/y" }, { path: "/agent/../../x" }, { path: "x".repeat(201) }, { path: 1 }, null, "path"]) {
    assert.equal(embed.navigateTarget(bad), null, JSON.stringify(bad));
  }
});

test("context sender: debounced, last one wins, never the same message twice in a row; a failed post is retried next time", () => {
  const queue = [];
  const timers = { set: (run) => (queue.push(run), queue.length), clear: (handle) => (queue[handle - 1] = null) };
  const flush = () => queue.splice(0).forEach((run) => run?.());
  const sent = [];
  let fail = false;
  const sender = embed.createContextSender((message) => {
    if (fail) throw new Error("gone");
    sent.push(message.path);
  }, { timers });
  const at = (page) => embed.contextMessage({ page, agentId: null, skillId: null });
  sender.push(at("home"));
  sender.push(at("skills"));
  flush();
  assert.deepEqual(sent, ["/skills"]);
  sender.push(at("skills"));
  flush();
  assert.deepEqual(sent, ["/skills"], "unchanged context is not repeated");
  fail = true;
  sender.push(at("library"));
  flush();
  fail = false;
  sender.push(at("library"));
  flush();
  assert.deepEqual(sent, ["/skills", "/library"]);
  sender.push(at("home"));
  sender.cancel();
  flush();
  assert.deepEqual(sent, ["/skills", "/library"]);

  let runs = 0;
  const refresh = embed.createDebounced(() => (runs += 1), { delay: 250, timers });
  refresh.trigger();
  refresh.trigger();
  refresh.trigger();
  flush();
  assert.equal(runs, 1, "a burst of refreshes rescans once");
});

test("the UI never posts to '*'", async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "app");
  const files = (await readdir(root, { recursive: true })).filter((file) => /\.(ts|tsx)$/u.test(file));
  for (const file of files) {
    const source = await readFile(path.join(root, file), "utf8");
    assert.doesNotMatch(source, /postMessage\([^)]*["'`]\*["'`]\s*\)/u, file);
  }
});
