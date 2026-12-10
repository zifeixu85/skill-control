import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

/**
 * The change history as workbench events (spec INT-L3-06): one line of
 * ~/.agent-skill-manager/history.jsonl → { id, at, actor, action, object, summary }.
 * Shared by the MCP tool list_changes (server/mcp-tools.mjs) and GET /api/events
 * (server/local-server.mjs, proxied by the UI server: desktop/ui-embed.mjs). Only writes are
 * recorded in history, so browsing and queries never show up here.
 */

export const WORKBENCH_ID = "skillcontrol";
export const CHANGES_DEFAULT = 20;
export const CHANGES_MAX = 100;
/** Cursor: `c<number of history lines already seen>`. */
export const CHANGE_CURSOR = /^c\d{1,9}$/u;

/** The id the app gives a skill (server/local-server.mjs aggregateSkill): its name, case-folded. */
export const skillIdFor = (name) => createHash("sha1").update(String(name).trim().toLocaleLowerCase()).digest("hex").slice(0, 16);
export const skillRef = (id) => `${WORKBENCH_ID}:skill:${id}`;

const clip = (value, max) => {
  const textValue = typeof value === "string" ? value : "";
  return textValue.length > max ? `${textValue.slice(0, max - 1)}…` : textValue;
};

/**
 * One history line → an event, or null for a line that is not a JSON object. Every event has an
 * `object`: the first skill it touched, or the change itself (`{ kind: "change", id }`) when it
 * names no skill.
 */
export function changeEvent(line) {
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  const id = typeof entry.id === "string" ? entry.id : createHash("sha1").update(line).digest("hex").slice(0, 12);
  const items = Array.isArray(entry.items) ? entry.items : [];
  const names = [...new Set([entry.skillName, ...items.map((item) => item?.skill)].filter((name) => typeof name === "string" && name))];
  const objects = names.slice(0, 20).map((name) => ({ kind: "skill", id: skillIdFor(name), ref: skillRef(skillIdFor(name)), title: clip(name, 120) }));
  const summary =
    entry.type === "library" && items.length
      ? items.map((item) => item?.title).filter(Boolean).join("；")
      : entry.type === "uninstall"
        ? `卸载 ${entry.skillName || ""}（${entry.agentId || ""}）`
        : entry.type === "restore"
          ? `撤销 ${entry.restoredFrom || ""}${entry.skillName ? `：${entry.skillName}` : ""}`
          : `${entry.type || "change"} ${entry.skillName || entry.title || ""}`;
  const origin = typeof entry.origin === "string" ? entry.origin : "app";
  const client = typeof entry.actor?.client === "string" ? entry.actor.client : null;
  return {
    id,
    at: entry.createdAt || null,
    actor: origin === "mcp" ? `ai:${client || "mcp"}` : origin,
    action: entry.type === "library" && entry.action ? `library.${entry.action}` : entry.type || "unknown",
    object: objects[0] || { kind: "change", id, ref: `${WORKBENCH_ID}:change:${id}` },
    ...(objects.length > 1 ? { objects } : {}),
    summary: clip(summary.trim(), 300),
  };
}

/**
 * Reads events after `since` (a cursor from an earlier `next`), oldest first, at most `limit`.
 * Without a cursor: the latest `limit`. history.jsonl is append-only; a cursor past the end
 * (the file was replaced) starts over. Callers validate `since` (CHANGE_CURSOR) and `limit`.
 * @param {string} historyFile
 * @param {{ since?: string | null, limit?: number }} [options]
 */
export async function readChangeEvents(historyFile, { since = null, limit = CHANGES_DEFAULT } = {}) {
  const lines = (await readFile(historyFile, "utf8").catch(() => "")).split("\n").filter(Boolean);
  const seen = since ? Number(since.slice(1)) : null;
  const start = seen === null ? Math.max(0, lines.length - limit) : seen <= lines.length ? seen : 0;
  const slice = lines.slice(start, start + limit);
  return { items: slice.map(changeEvent).filter(Boolean), next: `c${start + slice.length}` };
}

/**
 * Parses `?since=&limit=` of GET /api/events. Returns { since, limit } or { error } (a message
 * for a 400). An empty `since` means "the latest".
 * @param {URLSearchParams} params
 */
export function parseEventsQuery(params) {
  const since = params.get("since") || null;
  if (since !== null && !CHANGE_CURSOR.test(since)) return { error: "since 必须是上一次返回的 next（形如 c12）。" };
  const rawLimit = params.get("limit");
  if (rawLimit === null || rawLimit === "") return { since, limit: CHANGES_DEFAULT };
  const limit = Number(rawLimit);
  if (!/^\d{1,3}$/u.test(rawLimit) || !Number.isInteger(limit) || limit < 1 || limit > CHANGES_MAX) {
    return { error: `limit 必须是 1–${CHANGES_MAX} 的整数。` };
  }
  return { since, limit };
}
