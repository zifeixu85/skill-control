import { MAIN_PAGES, PAGE_TITLES, type MainPage, type PageId } from "./navigation";

/**
 * Optional: telling a local host page that embeds Skill Control (a "workbench shell" that
 * frames local apps in an iframe) what is on screen, and following its refresh / navigate
 * requests. Context protocol v1 (workbench:ready / context / refresh / navigate).
 *
 * - Only when the page is framed by a loopback http page (127.0.0.1 / localhost). The parent's
 *   origin comes from location.ancestorOrigins[0], else document.referrer; messages go to that
 *   origin only (never "*"), and only messages from window.parent at that origin are read.
 * - Not embedded (the desktop window, a normal browser tab): nothing is sent or listened to.
 * - Messages are data both ways: they can only refresh data or open a page or a skill.
 *
 * Pure functions here (tests/ui-workbench-embed.test.mjs); the wiring is
 * app/components/shell/WorkbenchBridge.tsx.
 */

export const WORKBENCH_ID = "skillcontrol";
/**
 * The level reported in workbench:ready; keep it equal to the host's manifest for this app.
 * L1: the UI server answers GET /health, sends `frame-ancestors` and no X-Frame-Options
 * (desktop/ui-embed.mjs), and the page has no text under 12 px and no `100vh`. L2: this bridge.
 * L3: MCP tools with tiers (server/mcp.mjs) and GET /api/events (server/change-events.mjs).
 */
export const WORKBENCH_LEVEL = 3;
export const CONTEXT_TYPE = "workbench:context";
export const READY_TYPE = "workbench:ready";
export const REFRESH_TYPE = "workbench:refresh";
export const NAVIGATE_TYPE = "workbench:navigate";
export const PATH_MAX = 200;
export const TITLE_MAX = 120;
export const CONTEXT_DEBOUNCE_MS = 150;
export const REFRESH_DEBOUNCE_MS = 250;

const SKILL_ID = /^[0-9a-f]{16}$/u;
const AGENT_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/iu;
const LOOPBACK = /^http:\/\/(?:127\.0\.0\.1|localhost)(?::(\d{1,5}))?$/u;

export const skillRef = (id: string) => `${WORKBENCH_ID}:skill:${id}`;

// ---------------------------------------------------------------------------
// Parent origin

export function isLoopbackOrigin(origin: unknown): origin is string {
  if (typeof origin !== "string") return false;
  const match = LOOPBACK.exec(origin);
  if (!match) return false;
  const port = match[1] === undefined ? 80 : Number(match[1]);
  return port >= 1 && port <= 65535;
}

function originOf(url: unknown): string | null {
  if (typeof url !== "string" || !url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : null;
  } catch {
    return null;
  }
}

export interface EmbedEnv<W> {
  self: unknown;
  parent: W | null | undefined;
  /** location.ancestorOrigins (Chromium / WebKit); null where the browser has none. */
  ancestorOrigins?: ArrayLike<string> | null;
  referrer?: string | null;
  selfOrigin?: string | null;
}

export interface EmbedParent<W> {
  parent: W;
  origin: string;
}

/** The framing parent and its origin when it is a loopback http page; otherwise null (do nothing). */
export function resolveEmbedParent<W>(env: EmbedEnv<W>): EmbedParent<W> | null {
  if (!env.parent || env.parent === env.self) return null;
  let origin: string | null;
  if (env.ancestorOrigins) {
    const first = env.ancestorOrigins.length > 0 ? env.ancestorOrigins[0] : null;
    origin = isLoopbackOrigin(first) ? first : null;
  } else {
    const fromReferrer = originOf(env.referrer);
    origin = fromReferrer && fromReferrer !== env.selfOrigin && isLoopbackOrigin(fromReferrer) ? fromReferrer : null;
  }
  return origin ? { parent: env.parent, origin } : null;
}

// ---------------------------------------------------------------------------
// Outgoing messages

/** One short line: whitespace collapsed, cut with "…" at `max` characters. */
export function clip(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const flat = value.slice(0, max * 4 + 64).replace(/\s+/gu, " ").trim();
  if (flat.length <= max) return flat;
  let out = "";
  for (const char of flat) {
    if (out.length + char.length > max - 1) break;
    out += char;
  }
  return `${out}…`;
}

export interface ContextObject {
  kind: "skill";
  id: string;
  title?: string;
  ref: string;
}

export interface ContextMessage {
  type: typeof CONTEXT_TYPE;
  path: string;
  title: string;
  workbench: typeof WORKBENCH_ID;
  module: string;
  object?: ContextObject;
}

export interface ScreenState {
  page: PageId;
  agentId: string | null;
  /** The skill open in the inspector (skills page only). */
  skillId: string | null;
  skillTitle?: string | null;
  agentName?: string | null;
}

/** The context message for what is on screen: page, and the open skill as an object. */
export function contextMessage(screen: ScreenState): ContextMessage {
  const skillId = screen.page === "skills" && screen.skillId && SKILL_ID.test(screen.skillId) ? screen.skillId : null;
  const agentId = screen.page === "agent" && screen.agentId && AGENT_ID.test(screen.agentId) ? screen.agentId : null;
  const pageTitle = PAGE_TITLES[screen.page] || "Skill Control";
  const path = skillId ? `/skills/${skillId}` : agentId ? `/agent/${agentId}` : `/${screen.page}`;
  const skillTitle = clip(screen.skillTitle, TITLE_MAX);
  const title = skillId ? skillTitle || pageTitle : agentId ? clip(screen.agentName, TITLE_MAX) || pageTitle : pageTitle;
  return {
    type: CONTEXT_TYPE,
    path: clip(path, PATH_MAX),
    title,
    workbench: WORKBENCH_ID,
    module: screen.page,
    ...(skillId ? { object: { kind: "skill" as const, id: skillId, ...(skillTitle ? { title: skillTitle } : {}), ref: skillRef(skillId) } } : {}),
  };
}

export interface ReadyMessage {
  type: typeof READY_TYPE;
  v: 1;
  workbench: typeof WORKBENCH_ID;
  version: string;
  level: number;
}

export function readyMessage(version: string): ReadyMessage {
  return { type: READY_TYPE, v: 1, workbench: WORKBENCH_ID, version: clip(version, 64) || "unknown", level: WORKBENCH_LEVEL };
}

// ---------------------------------------------------------------------------
// Incoming messages

export interface IncomingEvent {
  source: unknown;
  origin: string;
  data: unknown;
}

/** The message's type when it comes from the framing parent at its origin; otherwise null. */
export function parentMessageType(event: IncomingEvent, expected: EmbedParent<unknown>): string | null {
  if (event.source == null || event.source !== expected.parent || event.origin !== expected.origin) return null;
  const data = event.data;
  if (!data || typeof data !== "object") return null;
  const type = (data as { type?: unknown }).type;
  return typeof type === "string" ? type : null;
}

export type NavigateTarget = { page: "skills"; skillId: string } | { page: "agent"; agentId: string } | { page: MainPage };

/**
 * A workbench:navigate request → where to go: { object: { ref: "skillcontrol:skill:<id>" } }, or a
 * path this page reports ("/skills/<id>", "/agent/<id>", "/<page>"). Anything else is ignored.
 */
export function navigateTarget(data: unknown): NavigateTarget | null {
  if (!data || typeof data !== "object") return null;
  const record = data as { path?: unknown; object?: { ref?: unknown } | null };
  const ref = typeof record.object?.ref === "string" ? record.object.ref : null;
  if (ref) {
    const prefix = `${WORKBENCH_ID}:skill:`;
    const id = ref.startsWith(prefix) ? ref.slice(prefix.length) : "";
    return SKILL_ID.test(id) ? { page: "skills", skillId: id } : null;
  }
  if (typeof record.path !== "string" || record.path.length > PATH_MAX) return null;
  const parts = record.path.replace(/^#?\/?/u, "").split("/").filter(Boolean);
  if (parts[0] === "skills" && parts.length === 2) return SKILL_ID.test(parts[1]) ? { page: "skills", skillId: parts[1] } : null;
  if (parts[0] === "agent" && parts.length === 2) return AGENT_ID.test(parts[1]) ? { page: "agent", agentId: parts[1] } : null;
  if (parts.length === 1 && (MAIN_PAGES as readonly string[]).includes(parts[0])) return { page: parts[0] as MainPage };
  return null;
}

// ---------------------------------------------------------------------------
// Timing

export interface Timers {
  set: (run: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
}

const defaultTimers = (): Timers => ({ set: (run, ms) => setTimeout(run, ms), clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) });

/** Runs `run` once, `delay` ms after the last trigger. */
export function createDebounced(run: () => void, { delay, timers = defaultTimers() }: { delay: number; timers?: Timers }) {
  let handle: unknown;
  return {
    trigger() {
      if (handle !== undefined) timers.clear(handle);
      handle = timers.set(() => {
        handle = undefined;
        run();
      }, delay);
    },
    cancel() {
      if (handle !== undefined) timers.clear(handle);
      handle = undefined;
    },
  };
}

/** Sends the last context pushed within `delay` ms, and never the same message twice in a row. */
export function createContextSender(post: (message: ContextMessage) => void, { delay = CONTEXT_DEBOUNCE_MS, timers = defaultTimers() }: { delay?: number; timers?: Timers } = {}) {
  let last = "";
  let pending: ContextMessage | null = null;
  const debounced = createDebounced(
    () => {
      const next = pending;
      pending = null;
      if (!next) return;
      const key = JSON.stringify(next);
      if (key === last) return;
      last = key;
      try {
        post(next);
      } catch {
        last = "";
      }
    },
    { delay, timers },
  );
  return {
    push(message: ContextMessage) {
      pending = message;
      debounced.trigger();
    },
    cancel() {
      pending = null;
      debounced.cancel();
    },
  };
}
