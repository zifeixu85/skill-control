/**
 * What the UI server adds for a local workbench shell that frames Skill Control (workbench spec
 * INT-L1-03, INT-L1-05, INT-L3-06). Used by the packaged UI server (desktop/main.mjs wraps
 * vinext's production server) and by `vinext dev` (vite.config.ts), so both answer the same way:
 *
 * - every response: `Content-Security-Policy: frame-ancestors 'self' http://127.0.0.1:* http://localhost:*`
 *   (added to a policy the response already has, replacing its frame-ancestors), and never
 *   `X-Frame-Options`;
 * - `GET /health`: `{ ok, id, version, uptime }` without auth, content or paths;
 * - `GET /api/events?since=&limit=`: the change history from the local service
 *   (server/local-server.mjs → server/change-events.mjs), so a shell finds it next to the page.
 *   Only for loopback Host headers on this server's port and same-origin or Origin-less requests
 *   (no CORS), like the local service's own guards.
 */

export const WORKBENCH_ID = "skillcontrol";
export const FRAME_ANCESTORS = ["'self'", "http://127.0.0.1:*", "http://localhost:*"];
const EVENTS_TIMEOUT_MS = 3_000;
const EVENTS_BODY_LIMIT = 1_000_000;

/** `policy` (a CSP header value, or none) with our frame-ancestors in place of any other. */
export function withFrameAncestors(policy, ancestors = FRAME_ANCESTORS) {
  const values = Array.isArray(policy) ? policy : policy === undefined || policy === null ? [] : [String(policy)];
  const directives = values
    .flatMap((value) => value.split(";"))
    .map((directive) => directive.trim())
    .filter((directive) => directive && directive.split(/\s+/u)[0].toLowerCase() !== "frame-ancestors");
  return [...directives, `frame-ancestors ${ancestors.join(" ")}`].join("; ");
}

/**
 * Makes `response` carry our frame-ancestors and no X-Frame-Options, whatever the handler sets
 * later: Node routes writeHead(status, headers) through setHeader once a header is set, so
 * setting the policy first and guarding setHeader / appendHeader covers every path.
 * @param {import("node:http").ServerResponse} response
 */
export function applyEmbedHeaders(response, ancestors = FRAME_ANCESTORS) {
  const setHeader = response.setHeader.bind(response);
  const appendHeader = typeof response.appendHeader === "function" ? response.appendHeader.bind(response) : null;
  response.setHeader = (name, value) => {
    const key = String(name).toLowerCase();
    if (key === "x-frame-options") return response;
    if (key === "content-security-policy") return setHeader(name, withFrameAncestors(value, ancestors));
    return setHeader(name, value);
  };
  if (appendHeader) {
    response.appendHeader = (name, value) => {
      const key = String(name).toLowerCase();
      if (key === "x-frame-options") return response;
      if (key === "content-security-policy") return response.setHeader(name, withFrameAncestors([response.getHeader(name), value].flat().filter(Boolean), ancestors));
      return appendHeader(name, value);
    };
  }
  response.setHeader("Content-Security-Policy", "");
  return response;
}

/** The health body (INT-L1-03): nothing but these four fields. */
export function healthBody({ version, startedAt, now = Date.now() }) {
  return { ok: true, id: WORKBENCH_ID, version: version || "unknown", uptime: Math.max(0, Math.round((now - startedAt) / 1000)) };
}

function sendJson(response, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  response.end(response.req?.method === "HEAD" ? undefined : body);
}

/** DNS-rebinding guard, as the local service's: Host must be loopback on the port we accepted on. */
function loopbackHost(request) {
  const port = request.socket?.localPort;
  const host = String(request.headers.host || "").toLowerCase();
  if (!port || !host) return null;
  return [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`].includes(host) ? host : null;
}

async function proxyEvents(request, response, { upstream, fetchImpl, timeoutMs }) {
  const host = loopbackHost(request);
  const origin = request.headers.origin;
  if (!host || (origin && origin !== `http://${host}`) || String(request.headers["sec-fetch-site"] || "").toLowerCase() === "cross-site") {
    sendJson(response, 403, { error: "只接受本机同源的请求。", code: "forbidden" });
    return;
  }
  const base = typeof upstream === "function" ? upstream() : upstream;
  const incoming = new URL(request.url || "/", "http://local");
  const target = new URL("/api/events", base);
  for (const key of ["since", "limit"]) {
    const value = incoming.searchParams.get(key);
    if (value !== null) target.searchParams.set(key, value);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const upstreamResponse = await fetchImpl(target.href, { signal: controller.signal, redirect: "error" });
    const text = await upstreamResponse.text();
    if (text.length > EVENTS_BODY_LIMIT) throw new Error("too large");
    sendJson(response, upstreamResponse.status, JSON.parse(text));
  } catch {
    sendJson(response, 502, { error: "本地服务没有响应，请确认 Skill Control 正在运行。", code: "unavailable" });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Wraps a request handler `next(request, response, ...rest)` with the embed headers, /health and
 * /api/events. `eventsUpstream` is the local service's base URL (or a function returning it);
 * without it /api/events falls through to `next`.
 */
export function createEmbedHandler(next, { version, startedAt = Date.now(), eventsUpstream = null, fetchImpl = globalThis.fetch, ancestors = FRAME_ANCESTORS, timeoutMs = EVENTS_TIMEOUT_MS } = {}) {
  return (request, response, ...rest) => {
    applyEmbedHeaders(response, ancestors);
    const pathname = (request.url || "/").split("?")[0];
    if (pathname === "/health" || (pathname === "/api/events" && eventsUpstream)) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        sendJson(response, 405, { error: "只支持 GET。", code: "method-not-allowed" }, { Allow: "GET, HEAD" });
        return;
      }
      if (pathname === "/health") {
        sendJson(response, 200, healthBody({ version: typeof version === "function" ? version() : version, startedAt }));
        return;
      }
      proxyEvents(request, response, { upstream: eventsUpstream, fetchImpl, timeoutMs }).catch(() => {
        if (!response.headersSent) sendJson(response, 502, { error: "本地服务没有响应。", code: "unavailable" });
      });
      return;
    }
    return next(request, response, ...rest);
  };
}

/**
 * Puts createEmbedHandler in front of an http.Server's existing request listeners (vinext's
 * production server, which builds its own). Call right after it starts listening.
 * @param {import("node:http").Server} server
 */
export function installEmbedHandler(server, options) {
  const listeners = server.listeners("request");
  server.removeAllListeners("request");
  const next = (request, response) => {
    for (const listener of listeners) listener.call(server, request, response);
  };
  server.on("request", createEmbedHandler(next, options));
  return server;
}

/** Vite plugin for `vinext dev` / `npm run dev:ui`: the same headers, /health and /api/events. */
export function embedVitePlugin(options) {
  return {
    name: "skill-control-workbench-embed",
    configureServer(server) {
      // Connect middleware: anything that is not ours goes on to Vite and vinext (`done()`).
      server.middlewares.use(createEmbedHandler((_request, _response, done) => done(), options));
    },
  };
}
