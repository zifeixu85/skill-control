import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { skillReferences } from "../server/expert-skill-refs.mjs";
import { scanWorkBuddyExperts } from "../server/workbuddy-experts.mjs";
import { workBuddyPluginLabel, workBuddyPluginSkillSource } from "../server/workbuddy-plugin-skills.mjs";
import { startTestServer } from "./fixtures/server.mjs";
import { writeFixtureFile } from "./fixtures/smartorder.mjs";

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const skillMd = (name) => `---\nname: ${name}\ndescription: ${name} fixture\n---\n# ${name}\n`;

async function tempHome(context) {
  const home = await mkdtemp(path.join(tmpdir(), "workbuddy-plugin-skills-"));
  context.after(() => rm(home, { recursive: true, force: true }));
  return home;
}

/**
 * WorkBuddy with a built-in plugin (slides-maker), a market plugin whose state is not in
 * settings (helper-kit), a disabled plugin (off-skill), an expert that ships one skill and
 * whose prompt names the built-in one plus one WorkBuddy lacks, and one local skill.
 */
async function createWorkBuddyPluginSkills(home) {
  const plugins = path.join(home, ".workbuddy", "plugins");
  const cache = path.join(plugins, "cache");
  const builtin = path.join(cache, "workbuddy-builtin", "slides", "1.0.0");
  await writeFixtureFile(builtin, ".codebuddy-plugin/plugin.json", json({ name: "slides", version: "1.0.0" }));
  await writeFixtureFile(builtin, "skills/slides-maker/SKILL.md", skillMd("slides-maker"));
  const market = path.join(cache, "official", "helper-kit", "2.0.0");
  await writeFixtureFile(market, ".codebuddy-plugin/plugin.json", json({ name: "helper-kit", displayName: { zh: "助手工具包" }, skills: ["./extra"] }));
  await writeFixtureFile(market, "extra/kit-one/SKILL.md", skillMd("kit-one"));
  await writeFixtureFile(market, "skills/kit-two/SKILL.md", skillMd("kit-two"));
  const off = path.join(cache, "workbuddy-builtin", "off", "1.0.0");
  await writeFixtureFile(off, ".codebuddy-plugin/plugin.json", json({ name: "off" }));
  await writeFixtureFile(off, "skills/off-skill/SKILL.md", skillMd("off-skill"));
  const expert = path.join(cache, "experts", "deck-expert", "3.0.0");
  await writeFixtureFile(expert, ".in_use", "");
  await writeFixtureFile(expert, ".codebuddy-plugin/plugin.json", json({
    name: "deck-expert",
    displayName: { zh: "幻灯灯" },
    agents: ["./agents/deck.md"],
  }));
  await writeFixtureFile(expert, "skills/deck-notes/SKILL.md", skillMd("deck-notes"));
  await writeFixtureFile(expert, "agents/deck.md", [
    "---",
    "name: deck",
    "description: 具体工作交给 slides-maker skill 完成",
    "---",
    "使用 `slides-maker` skill 去制作 PPT，需要时再用技能 `ghost-skill`。",
    "自带的 `deck-notes` 技能也会用到。读 `notes.md` 和 `scripts/run.py`，不是技能。",
    "解析上传的文件先用 `conn-skill` Skill。",
    "",
    "| Skill | 用途 |",
    "|---|---|",
    "| `slides-maker` | 唯一入口 |",
    "",
  ].join("\n"));
  await writeFixtureFile(plugins, "installed_plugins.json", json({
    version: 2,
    plugins: {
      "slides@workbuddy-builtin": [{ scope: "user", installPath: builtin, version: "1.0.0" }],
      "helper-kit@official": [{ scope: "user", installPath: market, version: "2.0.0" }],
      "off@workbuddy-builtin": [{ scope: "user", installPath: off, version: "1.0.0" }],
      "deck-expert@experts": [{ scope: "user", installPath: expert, version: "3.0.0" }],
    },
  }));
  await writeFixtureFile(home, ".workbuddy/settings.json", json({
    enabledPlugins: { "slides@workbuddy-builtin": true, "off@workbuddy-builtin": false, "deck-expert@experts": true },
  }));
  await writeFixtureFile(home, ".workbuddy/skills/local-one/SKILL.md", skillMd("local-one"));
  await writeFixtureFile(home, ".workbuddy/connectors-marketplace/connectors/parse-demo/skills/conn-skill/SKILL.md", skillMd("conn-skill"));
}

test("finds skills an expert prompt names, not files or commands", () => {
  assert.deepEqual(
    skillReferences([
      "使用 `workbuddy-pptx` skill 去制作 PPT。",
      "需要时调用技能 `qa-review`，或 **`tender-toolkit`** 技能；`xparse-parse` Skill 也行。",
      "Run `npm test` and read `README.md`; the `opc-*` skill family; skill `docs/guide`.",
      "Use the `Workbuddy-PPTX` skill again.",
      "",
      "| 技能 | 作用 |",
      "|---|---|",
      "| `bid-check` | 预检 |",
      "| plain-name | 没有代码格式 |",
      "",
      "| `not-a-skill` | after the table |",
    ].join("\n")),
    ["workbuddy-pptx", "qa-review", "tender-toolkit", "xparse-parse", "bid-check"],
  );
  // Code spans are paired before looking for the word, so a path holding "skills" does not
  // swallow the next span; lists after the word count; values and versions do not.
  assert.deepEqual(skillReferences("把文件放进 `~/.workbuddy/skills` 后，调用 `pdf` 技能。"), ["pdf"]);
  assert.deepEqual(skillReferences("技能：`xparse-parse`、`pdf-tools` 和 `ocr-lite`。"), ["xparse-parse", "pdf-tools", "ocr-lite"]);
  assert.deepEqual(skillReferences("先用 `alpha-one`、`beta-two` 技能，再跑 `npm test`。"), ["alpha-one", "beta-two"]);
  assert.deepEqual(skillReferences("set skills `true`; use skill `v1.2`; the subskill `x-y` part."), []);
  assert.deepEqual(skillReferences("| 技能名称 | 说明 |\n|---|---|\n| `named-col` | 列名不只写技能 |\n"), ["named-col"]);
  assert.deepEqual(skillReferences(""), []);
  assert.deepEqual(skillReferences("No skills here, only `code`."), []);
  const many = Array.from({ length: 40 }, (_, index) => `skill \`s-${index}\``).join("\n");
  assert.equal(skillReferences(many).length, 30);
});

test("lists the skills enabled WorkBuddy plugins ship, labeled by plugin", async (context) => {
  const home = await tempHome(context);
  await createWorkBuddyPluginSkills(home);
  const source = await workBuddyPluginSkillSource(home);
  assert.equal(source.path, path.join(home, ".workbuddy", "plugins", "cache"));
  assert.equal(source.readOnly, true);
  assert.equal(source.label, "插件自带");
  const items = await source.discover();
  const names = items.map((item) => path.basename(item.skillPath)).sort();
  // The disabled plugin is left out; a plugin with no saved state counts as on.
  assert.deepEqual(names, ["deck-notes", "kit-one", "kit-two", "slides-maker"]);

  const labels = Object.fromEntries(items.map((item) => {
    const instance = {};
    source.tag(instance, item);
    return [path.basename(item.skillPath), instance];
  }));
  assert.deepEqual(labels["slides-maker"], {
    source: "workbuddy-plugin",
    managed: true,
    readOnly: true,
    sourceLabel: "WorkBuddy 内置插件 slides",
    plugin: { name: "slides", displayName: "slides", marketplace: "workbuddy-builtin", builtin: true, expert: false, version: "1.0.0" },
  });
  assert.equal(labels["kit-one"].sourceLabel, "WorkBuddy 插件 助手工具包");
  assert.equal(labels["deck-notes"].sourceLabel, "专家 幻灯灯 自带");
  assert.equal(workBuddyPluginLabel({ name: "x", displayName: "", builtin: false, expert: false }), "WorkBuddy 插件 x");

  const empty = await tempHome(context);
  const none = await workBuddyPluginSkillSource(empty);
  assert.deepEqual(await none.discover(), []);
});

test("an expert lists the skills its prompt names but does not ship", async (context) => {
  const home = await tempHome(context);
  await createWorkBuddyPluginSkills(home);
  const product = await scanWorkBuddyExperts(home, { usage: null });
  const deck = product.items.find((item) => item.name === "deck-expert");
  assert.deepEqual(deck.skills, ["deck-notes"]);
  assert.deepEqual(deck.mentionedSkills, ["slides-maker", "ghost-skill", "conn-skill"]);
  // A named skill a connector ships says which connector; skills it has nowhere get none.
  assert.deepEqual(deck.mentionedSkillConnectors, { "conn-skill": "parse-demo" });
  assert.ok(deck.members.every((member) => !("skillRefs" in member)));
});

test("the scan shows WorkBuddy plugin skills as read-only copies with their plugin", async (context) => {
  const home = await tempHome(context);
  await createWorkBuddyPluginSkills(home);
  const { requestJson } = await startTestServer(context, home);
  const scan = await requestJson("/api/scan");
  const workbuddy = scan.agents.find((agent) => agent.id === "workbuddy");
  const pluginRoot = workbuddy.roots.find((root) => root.path === "~/.workbuddy/plugins/cache");
  assert.deepEqual(
    { readOnly: pluginRoot.readOnly, sourceLabel: pluginRoot.sourceLabel, skillCount: pluginRoot.skillCount },
    { readOnly: true, sourceLabel: "插件自带", skillCount: 4 },
  );
  const instanceOf = (name) =>
    scan.skills.find((skill) => skill.name === name)?.instances.find((instance) => instance.agentId === "workbuddy");
  const slides = instanceOf("slides-maker");
  assert.equal(slides.source, "workbuddy-plugin");
  assert.equal(slides.readOnly, true);
  assert.equal(slides.managed, true);
  assert.equal(slides.sourceLabel, "WorkBuddy 内置插件 slides");
  assert.equal(slides.plugin.builtin, true);
  assert.equal(instanceOf("deck-notes").sourceLabel, "专家 幻灯灯 自带");
  assert.equal(instanceOf("local-one").source, "local");
  assert.equal(instanceOf("off-skill"), undefined);

  const capabilities = await requestJson("/api/capabilities");
  const deck = capabilities.products.flatMap((product) => product.items).find((item) => item.name === "deck-expert");
  assert.deepEqual(deck.mentionedSkills, ["slides-maker", "ghost-skill", "conn-skill"]);
  assert.deepEqual(deck.mentionedSkillConnectors, { "conn-skill": "parse-demo" });
});
