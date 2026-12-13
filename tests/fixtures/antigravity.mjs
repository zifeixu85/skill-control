import { chmod, symlink } from "node:fs/promises";
import path from "node:path";
import { writeFixtureFile } from "./smartorder.mjs";

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const skill = (name, body = "") =>
  `---\nname: ${name}\ndescription: ${name} fixture\n---\n# ${name}\n${body}\n`;

/**
 * Synthetic Antigravity home with every layout the adapter reads and planted `ZZ9*`
 * secrets to verify zero leakage across APIs.
 */
export async function createAntigravityHome(home) {
  await writeFixtureFile(
    home,
    ".gemini/config/config.json",
    json({
      plugins: {
        "chrome-devtools-plugin": {
          enabled: true,
          installedFrom: {
            id: "antigravity-plugins-official/plugin/chrome-devtools-plugin",
            marketplace: "antigravity-plugins-official",
            version: "1.14.0",
          },
        },
        "disabled-plugin": { enabled: false },
        swarm: { enabled: true },
      },
      userSettings: {
        permissionPreset: "AGENT_PERMISSION_PRESET_TURBO",
        autoExecutionPolicy: "CASCADE_COMMANDS_AUTO_EXECUTION_AUTO",
        enableTerminalSandbox: true,
        nonWorkspaceFileAccessPolicy: "AGENT_SETTING_POLICY_ASK",
        artifactReviewMode: "ARTIFACT_REVIEW_MODE_REQUEST_REVIEW",
        browserJsExecutionPolicy: "BROWSER_JS_EXECUTION_POLICY_ASK",
        themeMode: "THEME_MODE_LIGHT",
        globalPermissionGrants: {
          allow: [
            "command(ls)",
            "command(/opt/homebrew/bin/lark-cli)",
            "command(curl -H 'Authorization: Bearer ZZ9grantToken0123456789')",
          ],
          deny: ["command(rm -rf /tmp/ZZ9denySecret0123456789)"],
        },
      },
    }),
  );

  await writeFixtureFile(
    home,
    ".gemini/config/mcp_config.json",
    json({
      mcpServers: {
        "ag-local": {
          command: "node",
          args: ["server.mjs", "--token", "ZZ9agMcpArgToken0123456789"],
          env: {
            AG_API_KEY: "ZZ9agMcpEnvSecret0123456789",
            LOG_LEVEL: "info",
          },
        },
        "ag-remote": {
          url: "https://mcp.ag-fixture.test/mcp?api_key=ZZ9agUrlSecret0123456789",
          headers: {
            Authorization: "Bearer ZZ9agHeaderToken0123456789",
          },
        },
      },
    }),
  );

  await writeFixtureFile(
    home,
    ".gemini/config/hooks.json",
    json({
      "audit-hook": {
        PreToolUse: [
          {
            matcher: "run_command",
            hooks: [
              {
                type: "command",
                command: "HOOK_TOKEN=ZZ9hookSecret0123456789 ./scripts/check.sh",
                timeout: 10,
              },
            ],
          },
        ],
        Stop: [{ type: "command", command: "./scripts/stop.sh" }],
      },
      "paused-hook": {
        enabled: false,
        SessionStart: [{ type: "command", command: "./scripts/start.sh" }],
      },
    }),
  );

  // Global rule files & rules folder
  await writeFixtureFile(
    home,
    ".gemini/config/GEMINI.md",
    "# Antigravity Global Rules\nRemember api_key=ZZ9ruleSecret0123456789 is redacted.\n",
  );
  await writeFixtureFile(home, ".gemini/config/rules/coding.md", "# Coding Standards\nUse strict mode.\n");
  await writeFixtureFile(home, ".gemini/config/projects/proj-1.json", json({ id: "proj-1", name: "demo" }));

  // Skills: user skill, shared library skill, symlink to shared library, declared skills.json, and skipped builtin skill
  await writeFixtureFile(home, ".gemini/config/skills/ag-only/SKILL.md", skill("ag-only"));
  await writeFixtureFile(home, ".agents/skills/shared-one/SKILL.md", skill("shared-one"));
  await writeFixtureFile(home, ".agents/skills/linked-shared/SKILL.md", skill("linked-shared"));
  await symlink(
    path.join("..", "..", "..", ".agents", "skills", "linked-shared"),
    path.join(home, ".gemini", "config", "skills", "linked-shared"),
  );

  // skills.json with include_only / exclude
  await writeFixtureFile(home, "extra-ag-skills/declared-ok/SKILL.md", skill("declared-ok"));
  await writeFixtureFile(home, "extra-ag-skills/declared-skip/SKILL.md", skill("declared-skip"));
  await writeFixtureFile(
    home,
    ".gemini/config/skills.json",
    json({
      entries: [
        {
          path: "~/extra-ag-skills",
          exclude: ["declared-skip"],
        },
      ],
    }),
  );

  // Built-in standalone skill (must be skipped by default)
  await writeFixtureFile(home, ".gemini/antigravity/builtin/skills/internal-only/SKILL.md", skill("internal-only"));
  await writeFixtureFile(home, ".gemini/antigravity/installation_id", "00000000-0000-0000-0000-000000000001\n");

  // User plugin (JSONC with comments!) + skills + agents + mcp_config.json
  await writeFixtureFile(
    home,
    ".gemini/config/plugins/chrome-devtools-plugin/plugin.json",
    `// JSONC comment allowed by Antigravity\n{\n  "name": "chrome-devtools-plugin",\n  "displayName": "Chrome DevTools",\n  "version": "1.14.0",\n  "description": "Chrome debugging tools",\n  "author": { "name": "Chrome DevTools Team", "email": "ZZ9authorEmail@example.test" },\n  "license": "Apache-2.0",\n  "keywords": ["chrome", "devtools"],\n}\n`,
  );
  await writeFixtureFile(
    home,
    ".gemini/config/plugins/chrome-devtools-plugin/skills/devtools-audit/SKILL.md",
    skill("devtools-audit"),
  );
  await writeFixtureFile(
    home,
    ".gemini/config/plugins/chrome-devtools-plugin/agents/debugger.md",
    "---\nname: debugger\ndescription: Browser debugger\n---\n",
  );
  await writeFixtureFile(
    home,
    ".gemini/config/plugins/chrome-devtools-plugin/mcp_config.json",
    json({
      mcpServers: {
        "plugin-cdp": {
          command: "npx",
          args: ["chrome-devtools-mcp"],
          env: { CDP_SECRET: "ZZ9pluginMcpSecret0123456789" },
        },
      },
    }),
  );

  // Disabled user plugin (skills & MCP must NOT be loaded as active)
  await writeFixtureFile(
    home,
    ".gemini/config/plugins/disabled-plugin/plugin.json",
    json({ name: "disabled-plugin", displayName: "Disabled Plugin", version: "0.1.0" }),
  );
  await writeFixtureFile(
    home,
    ".gemini/config/plugins/disabled-plugin/skills/disabled-skill/SKILL.md",
    skill("disabled-skill"),
  );
  await writeFixtureFile(
    home,
    ".gemini/config/plugins/disabled-plugin/mcp_config.json",
    json({ mcpServers: { "disabled-mcp": { command: "node", args: ["off.mjs"] } } }),
  );

  // Built-in plugin
  await writeFixtureFile(
    home,
    ".gemini/antigravity/builtin/plugins/swarm/plugin.json",
    json({ name: "swarm", displayName: "Swarm", description: "Agent swarms" }),
  );

  // Cached MCP tool schemas (only filenames are read)
  await writeFixtureFile(home, ".gemini/antigravity/mcp/ag-local/list_items.json", json({ secret: "ZZ9mcpCacheSecret0123456789" }));
  await writeFixtureFile(home, ".gemini/antigravity/mcp/ag-local/run_sync.json", "{}\n");

  // CLI settings & .env with planted secret
  await writeFixtureFile(
    home,
    ".gemini/antigravity-cli/settings.json",
    json({ title: { type: "command", command: "echo hi" }, apiToken: "ZZ9cliSettingsToken0123456789" }),
  );
  await writeFixtureFile(home, ".gemini/config/.env", "ANTIGRAVITY_API_KEY=ZZ9agDotEnvSecret0123456789\n");

  // Transcript file for activity (stat-only)
  await writeFixtureFile(
    home,
    ".gemini/antigravity/brain/conv-1/.system_generated/logs/transcript.jsonl",
    `${json({ type: "USER_INPUT", content: "ZZ9transcriptContent0123456789" })}`,
  );

  // App bundle + icon + app-update.yml + agy binary
  await writeFixtureFile(
    home,
    "Applications/Antigravity.app/Contents/Info.plist",
    '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.google.antigravity</string><key>CFBundleShortVersionString</key><string>2.40.0</string><key>CFBundleIconFile</key><string>icon.icns</string></dict></plist>\n',
  );
  await writeFixtureFile(home, "Applications/Antigravity.app/Contents/Resources/icon.icns", "icns");
  await writeFixtureFile(
    home,
    "Applications/Antigravity.app/Contents/Resources/app-update.yml",
    "provider: generic\nurl: https://updates.antigravity.google/manifest/\n",
  );
  const agyBin = await writeFixtureFile(home, ".local/bin/agy", "#!/bin/sh\necho 1.5.28\n");
  await chmod(agyBin, 0o755);
}
