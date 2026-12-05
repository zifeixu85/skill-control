/**
 * Skills an expert's prompt names on purpose, such as "使用 `workbuddy-pptx` skill",
 * "技能：`a`、`b`" or a table whose first column is headed Skill / 技能. Code spans are
 * cut out first, and only a span right next to the word skill / 技能 (or listed after
 * one that is) counts, so file names, commands and paths are not taken for skills.
 */

const NAME_LIMIT = 30;
const NAME = /^[a-z0-9][a-z0-9._-]{0,63}(?::[a-z0-9][a-z0-9._-]{0,63})?$/iu;
const FILE_EXTENSION = /\.(?:md|markdown|py|js|mjs|cjs|ts|tsx|json|ya?ml|toml|sh|txt|html?|css|csv|xlsx?|docx?|pptx?|pdf|png|jpe?g|svg|zip)$/iu;
const NOT_NAMES = new Set(["true", "false", "null", "none", "undefined", "yes", "no"]);
const VERSION = /^v?\d+(?:\.\d+)*$/iu;
const CODE_SPAN = /`([^`\n]{1,80})`/gu;
const WORD_BEFORE = /(?:(?:^|[^a-z])skills?|技能)[\s*：:]{0,3}$/iu;
const WORD_AFTER = /^[\s*]{0,3}(?:skills?(?![a-z])|技能)/iu;
const LIST_GAP = /^[\s*]{0,3}(?:[、,，/]|和|及|与|或|and|or)[\s*]{0,3}$/iu;
const TABLE_HEADER = /^\|\s*\**\s*(?:skills?|技能)[^|]{0,10}\|/iu;
const CODE_CELL = /^\|\s*`([^`\n]{1,80})`\s*\|/u;

function cleanName(value) {
  const name = String(value || "").trim();
  if (!NAME.test(name) || FILE_EXTENSION.test(name) || VERSION.test(name) || NOT_NAMES.has(name.toLowerCase())) return null;
  return name;
}

/** Code spans next to skill / 技能, plus spans listed with one ("技能：`a`、`b`"). */
function proseNames(text) {
  const spans = [...text.matchAll(CODE_SPAN)].map((match) => ({
    name: match[1],
    start: match.index,
    end: match.index + match[0].length,
  }));
  const listed = (left, right) => LIST_GAP.test(text.slice(left.end, right.start));
  const before = spans.map((span) => WORD_BEFORE.test(text.slice(Math.max(0, span.start - 12), span.start)));
  const after = spans.map((span) => WORD_AFTER.test(text.slice(span.end, span.end + 12)));
  for (let index = 1; index < spans.length; index += 1) {
    if (before[index - 1] && listed(spans[index - 1], spans[index])) before[index] = true;
  }
  for (let index = spans.length - 2; index >= 0; index -= 1) {
    if (after[index + 1] && listed(spans[index], spans[index + 1])) after[index] = true;
  }
  return spans.filter((_, index) => before[index] || after[index]).map((span) => span.name);
}

/** Names in the first column of tables headed "Skill", "技能", "技能名称" and the like. */
function tableNames(lines) {
  const names = [];
  let inTable = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (TABLE_HEADER.test(trimmed)) {
      inTable = true;
      continue;
    }
    if (!inTable) continue;
    if (!trimmed.startsWith("|")) {
      inTable = false;
      continue;
    }
    const match = CODE_CELL.exec(trimmed);
    if (match) names.push(match[1]);
  }
  return names;
}

/** Skill names `markdown` asks to use: mentions in prose first, then table rows; at most 30. */
export function skillReferences(markdown) {
  const text = String(markdown || "").slice(0, 400_000);
  const candidates = [...proseNames(text), ...tableNames(text.split(/\r?\n/u))];
  const seen = new Set();
  const names = [];
  for (const candidate of candidates) {
    const name = cleanName(candidate);
    const key = name?.toLocaleLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    names.push(name);
    if (names.length >= NAME_LIMIT) break;
  }
  return names;
}
