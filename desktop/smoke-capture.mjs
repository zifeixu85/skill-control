// Smoke test only (SKILL_CONTROL_SMOKE_CAPTURE_DIR): walks a few screens of the packaged app,
// saves a screenshot of each and a summary of what the scan found, so a build can be
// inspected on a CI runner (Windows, Linux) with nobody at the machine. Never runs in
// normal use: desktop/main.mjs only calls it in smoke mode with the variable set.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const SETTLE_MS = 1_200;

// Each step clicks a button by its first line of text, then waits and takes a screenshot;
// a label that is not on screen is reported in `missed` and its screenshot skipped. A fresh
// profile opens on the 首次使用 sheet: its first step, then the Agent picker.
const STEPS = [
  { name: "01-onboarding" },
  { name: "02-pick-agents", click: "下一步" },
  { name: "03-overview", click: "稍后再说" },
  { name: "04-skills", click: "技能" },
  { name: "05-library", click: "技能库" },
  { name: "06-plugins", click: "插件" },
  { name: "07-agent-codex", click: "Codex" },
  { name: "08-settings", click: "设置" },
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Clicks the first visible button or link whose first or second line of text is `label`
 * (sidebar Agents start with their avatar letter).
 */
async function clickByLabel(webContents, label) {
  return webContents.executeJavaScript(`
    (() => {
      const label = ${JSON.stringify(label)};
      const target = [...document.querySelectorAll("button, a")].find((element) => {
        if (!element.offsetParent) return false;
        const lines = (element.innerText || "").split("\\n").map((line) => line.trim()).filter(Boolean);
        return lines.slice(0, 2).some((line) => line.split(/\\s+/)[0] === label);
      });
      if (!target) return false;
      target.click();
      return true;
    })()
  `);
}

/** What the scan found, per installed Agent: detection evidence, skill folders and a few copies. */
async function scanSummary(webContents, apiBase) {
  return webContents.executeJavaScript(`
    (async () => {
      const scan = await (await fetch(${JSON.stringify(apiBase)} + "/api/scan")).json();
      const copiesByAgent = new Map();
      for (const skill of scan.skills || []) {
        for (const copy of skill.instances || []) {
          const list = copiesByAgent.get(copy.agentId) || [];
          if (list.length < 5) list.push({ name: copy.name, path: copy.path, source: copy.source || null });
          copiesByAgent.set(copy.agentId, list);
        }
      }
      return {
        scannedAt: scan.scannedAt,
        skillCount: (scan.skills || []).length,
        suggestedPrimaryAgentIds: scan.suggestedPrimaryAgentIds || [],
        agents: (scan.agents || [])
          .filter((agent) => agent.installed)
          .map((agent) => ({
            id: agent.id,
            name: agent.name,
            detectedBy: agent.detectedBy || [],
            skillsDir: agent.skillsDir || null,
            skillCount: agent.skillCount,
            roots: (agent.roots || []).map((root) => ({ path: root.path, available: root.available, skillCount: root.skillCount })),
            copies: copiesByAgent.get(agent.id) || [],
          })),
        sharedRoots: (scan.sharedRoots || []).map((root) => ({ realPath: root.realPath, agentIds: root.agentIds })),
      };
    })()
  `);
}

/**
 * Saves screenshots of the STEPS screens and scan.json into `directory`.
 * Returns { screenshots, missed } (labels it could not find).
 */
export async function captureSmokeTour(window, { directory, apiBase }) {
  await mkdir(directory, { recursive: true });
  window.setSize(1280, 820);
  window.showInactive();
  await sleep(SETTLE_MS);
  const screenshots = [];
  const missed = [];
  for (const step of STEPS) {
    if (step.click && !(await clickByLabel(window.webContents, step.click))) {
      missed.push(step.click);
      continue;
    }
    await sleep(SETTLE_MS);
    const image = await window.webContents.capturePage();
    const file = path.join(directory, `${step.name}.png`);
    await writeFile(file, image.toPNG());
    screenshots.push(path.basename(file));
  }
  const summary = await scanSummary(window.webContents, apiBase);
  await writeFile(path.join(directory, "scan.json"), `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  return { screenshots, missed };
}
