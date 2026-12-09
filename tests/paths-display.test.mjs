import assert from "node:assert/strict";
import test from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const { displayPath, displayPathsInText } = await loadTs("app/lib/paths.ts");

const windows = { platform: "win32", home: "C:\\Users\\Alice" };
const mac = { platform: "darwin", home: "/Users/alice" };

test("paths: Windows shows the full path with its drive letter and backslashes", () => {
  assert.equal(displayPath("~", windows), "C:\\Users\\Alice");
  assert.equal(displayPath("~/.agents/skills", windows), "C:\\Users\\Alice\\.agents\\skills");
  assert.equal(displayPath("~/.codex\\skills\\demo", windows), "C:\\Users\\Alice\\.codex\\skills\\demo");
  assert.equal(displayPath("D:/agents/skills", windows), "D:\\agents\\skills");
  // A home written with a trailing separator does not double it.
  assert.equal(displayPath("~/.claude/skills", { platform: "win32", home: "C:\\Users\\Alice\\" }), "C:\\Users\\Alice\\.claude\\skills");
  // Not a home or drive path: unchanged.
  assert.equal(displayPath("command:codex", windows), "command:codex");
  assert.equal(displayPath("~agents", windows), "~agents");
});

test("paths: macOS, Linux and an unknown host keep ~/…", () => {
  assert.equal(displayPath("~/.agents/skills", mac), "~/.agents/skills");
  assert.equal(displayPath("~/.agents/skills", { platform: "linux", home: "/home/a" }), "~/.agents/skills");
  assert.equal(displayPath("~/.agents/skills", undefined), "~/.agents/skills");
  assert.equal(displayPath("~/.agents/skills", { platform: "win32", home: "" }), "~/.agents/skills");
  assert.equal(displayPathsInText("技能库 = ~/.agents/skills。", mac), "技能库 = ~/.agents/skills。");
});

test("paths: every ~/ path inside a sentence, without the punctuation after it", () => {
  assert.equal(
    displayPathsInText("技能库 = ~/.agents/skills。技能只存这一份", windows),
    "技能库 = C:\\Users\\Alice\\.agents\\skills。技能只存这一份",
  );
  assert.equal(
    displayPathsInText("备份在 ~/.agent-skill-manager/backups，移除的在 ~/.agent-skill-manager/trash.", windows),
    "备份在 C:\\Users\\Alice\\.agent-skill-manager\\backups，移除的在 C:\\Users\\Alice\\.agent-skill-manager\\trash.",
  );
  assert.equal(displayPathsInText("读取 ~/.claude.json 和（~/.codex/config.toml）", windows), "读取 C:\\Users\\Alice\\.claude.json 和（C:\\Users\\Alice\\.codex\\config.toml）");
  assert.equal(displayPathsInText("约 ~3 个，command:claude", windows), "约 ~3 个，command:claude");
});
