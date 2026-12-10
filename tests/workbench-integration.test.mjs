// Workbench spec L1 / L3 (INT-L1-03 health, INT-L1-04 page, INT-L1-05 frame-ancestors,
// INT-L3-06 events): the UI server wrapper (desktop/ui-embed.mjs), the event stream
// (server/change-events.mjs, GET /api/events on the local service) and the style rules.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  applyEmbedHeaders,
  embedVitePlugin,
  FRAME_ANCESTORS,
  healthBody,
  installEmbedHandler,
  withFrameAncestors,
} from "../desktop/ui-embed.mjs";
import { changeEvent, parseEventsQuery, readChangeEvents, skillIdFor } from "../server/change-events.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const POLICY = `frame-ancestors ${FRAME_ANCESTORS.join(" ")}`;

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

const close = (server) => new Promise((resolve) => server.close(resolve));

/** A raw request, so tests can send any Host header (fetch does not let us). */
function request(port, pathname, { method = "GET", headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: pathname, method, headers }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

async function freePort() {
  const probe = net.createServer();
  const port = await listen(probe);
  await close(probe);
  return port;
}

const historyLine = (entry) => `${JSON.stringify(entry)}\n`;

// ---------------------------------------------------------------------------
// INT-L1-05: frame-ancestors on every response, never X-Frame-Options

test("INT-L1-05 withFrameAncestors: adds ours, replaces another frame-ancestors, keeps the rest", () => {
  assert.equal(withFrameAncestors(undefined), POLICY);
  assert.equal(withFrameAncestors(""), POLICY);
  assert.equal(withFrameAncestors("script-src 'none'; frame-src 'none'; sandbox;"), `script-src 'none'; frame-src 'none'; sandbox; ${POLICY}`);
  assert.equal(withFrameAncestors("default-src 'self'; FRAME-ANCESTORS 'none'"), `default-src 'self'; ${POLICY}`);
  assert.equal(withFrameAncestors(["img-src 'self'", "frame-ancestors *"]), `img-src 'self'; ${POLICY}`);
});

test("INT-L1-05 every response of a wrapped server carries frame-ancestors and no X-Frame-Options", async (t) => {
  const server = http.createServer((req, res) => {
    if (req.url === "/write-head") {
      res.writeHead(200, { "Content-Type": "text/html", "X-Frame-Options": "DENY", "Content-Security-Policy": "script-src 'self'" });
      res.end("<p>page</p>");
    } else if (req.url === "/set-header") {
      res.setHeader("x-frame-options", "SAMEORIGIN");
      res.setHeader("content-security-policy", "frame-ancestors 'none'; img-src data:");
      res.end("ok");
    } else if (req.url === "/append-header") {
      res.appendHeader("X-Frame-Options", "DENY");
      res.appendHeader("Content-Security-Policy", "style-src 'self'");
      res.end("ok");
    } else {
      res.writeHead(404);
      res.end("nope");
    }
  });
  installEmbedHandler(server, { version: "9.9.9" });
  const port = await listen(server);
  t.after(() => close(server));

  for (const [pathname, rest] of [["/write-head", "script-src 'self'"], ["/set-header", "img-src data:"], ["/append-header", "style-src 'self'"], ["/missing", null]]) {
    const response = await request(port, pathname);
    assert.equal(response.headers["x-frame-options"], undefined, `${pathname}: no X-Frame-Options`);
    assert.equal(response.headers["content-security-policy"], rest ? `${rest}; ${POLICY}` : POLICY, pathname);
  }
  assert.equal((await request(port, "/write-head")).body, "<p>page</p>", "the page itself is unchanged");
});

// ---------------------------------------------------------------------------
// INT-L1-03: GET /health

test("INT-L1-03 GET /health: 200 JSON with ok, id, version, uptime only; fast, no auth; HEAD too; other methods 405", async (t) => {
  let reached = 0;
  const server = http.createServer((_req, res) => {
    reached += 1;
    res.end("page");
  });
  installEmbedHandler(server, { version: "0.4.0", startedAt: Date.now() - 4_200 });
  const port = await listen(server);
  t.after(() => close(server));

  const started = performance.now();
  const response = await fetch(`http://127.0.0.1:${port}/health`);
  assert.ok(performance.now() - started < 1_000, "answers within 1 s");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^application\/json/u);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("content-security-policy"), POLICY);
  const body = await response.json();
  assert.deepEqual(Object.keys(body).sort(), ["id", "ok", "uptime", "version"]);
  assert.deepEqual([body.ok, body.id, body.version], [true, "skillcontrol", "0.4.0"]);
  assert.ok(body.uptime >= 4 && body.uptime <= 6, `uptime in seconds: ${body.uptime}`);

  const query = await fetch(`http://127.0.0.1:${port}/health?probe=1`);
  assert.equal((await query.json()).ok, true, "a query string is fine");
  const head = await request(port, "/health", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.body, "");
  const post = await request(port, "/health", { method: "POST" });
  assert.equal(post.status, 405);
  assert.equal(post.headers.allow, "GET, HEAD");
  assert.equal(reached, 0, "the page handler never sees /health");
  assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status, 200);
  assert.equal(reached, 1, "other paths reach the page handler");
});

test("INT-L1-03 health body never carries more than the four fields", () => {
  assert.deepEqual(healthBody({ version: "", startedAt: 1_000, now: 61_000 }), { ok: true, id: "skillcontrol", version: "unknown", uptime: 60 });
  assert.equal(healthBody({ version: "1", startedAt: 5_000, now: 1_000 }).uptime, 0);
});

// ---------------------------------------------------------------------------
// INT-L3-06 on the UI server: /api/events proxied to the local service

test("INT-L3-06 UI server /api/events: proxies since / limit to the local service; loopback same-origin only", async (t) => {
  const seen = [];
  const upstream = http.createServer((req, res) => {
    seen.push({ url: req.url, origin: req.headers.origin ?? null });
    res.writeHead(req.url.includes("since=bad") ? 400 : 200, { "content-type": "application/json" });
    res.end(JSON.stringify(req.url.includes("since=bad") ? { error: "bad", code: "invalid-request" } : { items: [{ id: "a1" }], next: "c1" }));
  });
  const upstreamPort = await listen(upstream);
  t.after(() => close(upstream));
  const server = http.createServer((_req, res) => res.end("page"));
  installEmbedHandler(server, { version: "0.4.0", eventsUpstream: () => `http://127.0.0.1:${upstreamPort}` });
  const port = await listen(server);
  t.after(() => close(server));

  const ok = await request(port, "/api/events?since=c0&limit=5&secret=x");
  assert.equal(ok.status, 200);
  assert.deepEqual(JSON.parse(ok.body), { items: [{ id: "a1" }], next: "c1" });
  assert.equal(ok.headers["content-security-policy"], POLICY);
  assert.deepEqual(seen.at(-1), { url: "/api/events?since=c0&limit=5", origin: null }, "only since and limit are passed on");

  const sameOrigin = await request(port, "/api/events", { headers: { Origin: `http://127.0.0.1:${port}` } });
  assert.equal(sameOrigin.status, 200);
  assert.equal(sameOrigin.headers["access-control-allow-origin"], undefined, "no CORS");
  assert.equal((await request(port, "/api/events?since=bad")).status, 400, "upstream errors pass through");

  const count = seen.length;
  for (const headers of [{ Host: `rebound.example:${port}` }, { Origin: "http://127.0.0.1:1" }, { Origin: "https://evil.example" }, { "Sec-Fetch-Site": "cross-site" }]) {
    const refused = await request(port, "/api/events", { headers });
    assert.equal(refused.status, 403, JSON.stringify(headers));
  }
  assert.equal(seen.length, count, "refused requests never reach the local service");
  assert.equal((await request(port, "/api/events", { method: "POST" })).status, 405);

  await close(upstream);
  const down = await request(port, "/api/events");
  assert.equal(down.status, 502);
  assert.equal(JSON.parse(down.body).code, "unavailable");
});

test("INT-L3-06 without an upstream, /api/events is left to the page handler", async (t) => {
  const server = http.createServer((_req, res) => res.end("page"));
  installEmbedHandler(server, { version: "0.4.0" });
  const port = await listen(server);
  t.after(() => close(server));
  assert.equal((await request(port, "/api/events")).body, "page");
});

test("vite plugin (vinext dev, npm run dev:ui): same middleware; other requests go on with done()", async () => {
  let middleware = null;
  embedVitePlugin({ version: "0.4.0" }).configureServer({ middlewares: { use: (fn) => (middleware = fn) } });
  assert.equal(typeof middleware, "function");
  const headers = {};
  const response = { setHeader: (name, value) => (headers[name.toLowerCase()] = value), getHeader: (name) => headers[name.toLowerCase()] };
  let passed = 0;
  middleware({ url: "/skills", method: "GET", headers: {} }, response, () => (passed += 1));
  assert.equal(passed, 1);
  assert.equal(headers["content-security-policy"], POLICY);
  response.setHeader("X-Frame-Options", "DENY");
  assert.equal(headers["x-frame-options"], undefined);
});

test("applyEmbedHeaders works on a response without appendHeader", () => {
  const headers = {};
  const response = { setHeader: (name, value) => (headers[name] = value), getHeader: (name) => headers[name] };
  applyEmbedHeaders(response);
  response.setHeader("Content-Security-Policy", "default-src 'self'");
  assert.equal(headers["Content-Security-Policy"], `default-src 'self'; ${POLICY}`);
});

// ---------------------------------------------------------------------------
// INT-L3-06: change history → events

test("INT-L3-06 changeEvent: id, at, actor, action, object { kind, id }, summary; the change itself when no skill is named", () => {
  const install = changeEvent(JSON.stringify({ id: "h1", type: "library", action: "install", origin: "mcp", actor: { client: "codex 1.0" }, createdAt: "2026-12-11T01:00:00.000Z", items: [{ skill: "alpha", title: "装入 alpha" }, { skill: "beta", title: "接入 beta" }] }));
  assert.deepEqual(
    { ...install, objects: install.objects.map((object) => object.id) },
    {
      id: "h1",
      at: "2026-12-11T01:00:00.000Z",
      actor: "ai:codex 1.0",
      action: "library.install",
      object: { kind: "skill", id: skillIdFor("alpha"), ref: `skillcontrol:skill:${skillIdFor("alpha")}`, title: "alpha" },
      objects: [skillIdFor("alpha"), skillIdFor("beta")],
      summary: "装入 alpha；接入 beta",
    },
  );
  const settings = changeEvent(JSON.stringify({ id: "h2", type: "sync", createdAt: "2026-12-11T02:00:00.000Z" }));
  assert.deepEqual(settings.object, { kind: "change", id: "h2", ref: "skillcontrol:change:h2" });
  assert.equal(settings.actor, "app");
  assert.equal(changeEvent("not json"), null);
  assert.equal(changeEvent("[1,2]"), null);
  assert.match(changeEvent(JSON.stringify({ type: "uninstall", skillName: "gamma", agentId: "claude" })).id, /^[0-9a-f]{12}$/u, "an id even for old lines without one");
});

test("INT-L3-06 readChangeEvents: latest without a cursor, then only newer; a cursor past the end starts over", async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), "skill-control-events-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const file = path.join(home, "history.jsonl");
  assert.deepEqual(await readChangeEvents(file), { items: [], next: "c0" }, "no history file yet");
  await writeFile(file, [1, 2, 3].map((n) => historyLine({ id: `h${n}`, type: "library", action: "link", items: [{ skill: `s${n}`, title: `t${n}` }] })).join(""));
  const latest = await readChangeEvents(file, { limit: 2 });
  assert.deepEqual([latest.items.map((item) => item.id), latest.next], [["h2", "h3"], "c3"]);
  assert.deepEqual(await readChangeEvents(file, { since: "c3" }), { items: [], next: "c3" });
  await writeFile(file, historyLine({ id: "h4", type: "restore", skillName: "s1", restoredFrom: "h1" }), { flag: "a" });
  const newer = await readChangeEvents(file, { since: "c3" });
  assert.deepEqual([newer.items.map((item) => item.summary), newer.next], [["撤销 h1：s1"], "c4"]);
  assert.deepEqual((await readChangeEvents(file, { since: "c99", limit: 1 })).items.map((item) => item.id), ["h1"]);
  assert.deepEqual((await readChangeEvents(file, { since: "c0", limit: 100 })).items.length, 4);
});

test("INT-L3-06 parseEventsQuery: empty since is the latest; bad cursors and limits are refused", () => {
  const q = (text) => parseEventsQuery(new URLSearchParams(text));
  assert.deepEqual(q(""), { since: null, limit: 20 });
  assert.deepEqual(q("since="), { since: null, limit: 20 });
  assert.deepEqual(q("since=c12&limit=100"), { since: "c12", limit: 100 });
  for (const bad of ["since=yesterday", "since=c", "since=c1234567890", "limit=0", "limit=101", "limit=1.5", "limit=-1", "limit=abc"]) assert.ok(q(bad).error, bad);
});

test("INT-L3-06 GET /api/events on the local service: the history as events; cursor; 400 on a bad cursor; no cross-site reads", async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), "skill-control-events-api-"));
  await mkdir(path.join(home, ".agent-skill-manager"), { recursive: true });
  await writeFile(
    path.join(home, ".agent-skill-manager", "history.jsonl"),
    historyLine({ id: "e1", type: "library", action: "pause", origin: "cli", createdAt: "2026-12-11T03:00:00.000Z", items: [{ skill: "alpha", title: "暂停 alpha" }] }) +
      historyLine({ id: "e2", type: "uninstall", origin: "mcp", actor: { client: "claude-code" }, skillName: "beta", agentId: "codex", createdAt: "2026-12-11T04:00:00.000Z" }),
  );
  const port = await freePort();
  const logs = [];
  const child = spawn(process.execPath, ["server/local-server.mjs"], {
    cwd: ROOT,
    env: { ...process.env, HOME: home, USERPROFILE: home, SKILL_MANAGER_HOST: "127.0.0.1", SKILL_MANAGER_PORT: String(port), SKILL_MANAGER_ORIGINS: "http://127.0.0.1:3000" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => logs.push(String(chunk)));
  child.stderr.on("data", (chunk) => logs.push(String(chunk)));
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await once(child, "exit");
    }
    await rm(home, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;
  for (let attempt = 0; ; attempt += 1) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) break;
    } catch {
      if (attempt > 200 || child.exitCode !== null) throw new Error(`local service did not start:\n${logs.join("")}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  const all = await (await fetch(`${base}/api/events?since=`)).json();
  assert.deepEqual(all.items.map((item) => [item.id, item.actor, item.action, item.object.kind, item.summary]), [
    ["e1", "cli", "library.pause", "skill", "暂停 alpha"],
    ["e2", "ai:claude-code", "uninstall", "skill", "卸载 beta（codex）"],
  ]);
  assert.equal(all.next, "c2");
  for (const item of all.items) assert.ok(item.at && item.object.id, "at and object.id");
  assert.deepEqual(await (await fetch(`${base}/api/events?since=${all.next}`)).json(), { items: [], next: "c2" });
  assert.deepEqual((await (await fetch(`${base}/api/events?limit=1`)).json()).items.map((item) => item.id), ["e2"]);
  const bad = await fetch(`${base}/api/events?since=yesterday`);
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).code, "invalid-request");
  assert.equal((await fetch(`${base}/api/events`, { headers: { "Sec-Fetch-Site": "cross-site" } })).status, 403);
  assert.equal((await fetch(`${base}/api/events`, { headers: { Origin: "https://evil.example" } })).status, 403);
  const app = await fetch(`${base}/api/events`, { headers: { Origin: "http://127.0.0.1:3000" } });
  assert.equal(app.headers.get("access-control-allow-origin"), "http://127.0.0.1:3000", "the app's own UI may read it");
});

// ---------------------------------------------------------------------------
// INT-L1-04: page rules the styles must keep

test("INT-L1-04 styles: no font size under 12px, no vh units that collapse in embedding hosts", async () => {
  const styleDirectory = path.join(ROOT, "app", "styles");
  const files = [path.join(ROOT, "app", "globals.css"), ...(await readdir(styleDirectory)).filter((name) => name.endsWith(".css")).map((name) => path.join(styleDirectory, name))];
  const small = [];
  for (const file of files) {
    const text = await readFile(file, "utf8");
    for (const match of text.matchAll(/font-size:\s*([\d.]+)px/gu)) if (Number(match[1]) < 12) small.push(`${path.basename(file)}: ${match[0]}`);
    assert.doesNotMatch(text, /\b100vh\b/u, `${path.basename(file)} uses 100vh`);
  }
  assert.deepEqual(small, []);
  assert.doesNotMatch(await readFile(path.join(ROOT, "app", "error.tsx"), "utf8"), /100vh/u);
});

test("INT-L1-03/05 the packaged UI server is wrapped: desktop/main.mjs installs the embed handler with the app version and the local service", async () => {
  const main = await readFile(path.join(ROOT, "desktop", "main.mjs"), "utf8");
  assert.match(main, /installEmbedHandler\(webServer, \{\s*version: app\.getVersion\(\),\s*eventsUpstream: \(\) => getManagerUrl\(\),/u);
  const vite = await readFile(path.join(ROOT, "vite.config.ts"), "utf8");
  assert.match(vite, /embedVitePlugin\(/u, "vinext dev answers the same way");
});

test("INT-L1-03/05 the real production UI server (dist): /, assets and /health through the wrapper", { timeout: 60_000 }, async (t) => {
  const { startProdServer } = await import("vinext/server/prod-server");
  const { server } = await startProdServer({ host: "127.0.0.1", port: 0, outDir: path.join(ROOT, "dist") });
  installEmbedHandler(server, { version: "0.4.0-test" });
  t.after(() => close(server));
  const port = server.address().port;
  const page = await request(port, "/", { headers: { Accept: "text/html" } });
  assert.equal(page.status, 200);
  assert.equal(page.headers["content-security-policy"], POLICY);
  assert.equal(page.headers["x-frame-options"], undefined);
  const asset = page.body.match(/(?:src|href)="(\/assets\/[^"]+)"/u)?.[1];
  assert.ok(asset, "the page links a built asset");
  const assetResponse = await request(port, asset);
  assert.equal(assetResponse.status, 200);
  assert.equal(assetResponse.headers["content-security-policy"], POLICY, "static files too");
  const health = await request(port, "/health");
  assert.equal(JSON.parse(health.body).version, "0.4.0-test");
});
