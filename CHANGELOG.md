# Changelog

本文件记录 Skill Control 的重要变化。格式参考
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/)，版本号遵循
[Semantic Versioning](https://semver.org/spec/v2.0.0.html)。

All notable changes to Skill Control are documented here. The format is based
on Keep a Changelog and the project follows Semantic Versioning.

## [0.4.0] - 2026-12-17

### Added

- Google Antigravity (the desktop app and its `agy` command line) is a supported agent. It is
  detected by `Antigravity.app`, the `agy` command or its files under `~/.gemini/config`,
  `~/.gemini/antigravity` and `~/.gemini/antigravity-cli`. Skills come from
  `~/.gemini/config/skills` (where new skills go), the shared library (read natively), folders
  named in `~/.gemini/config/skills.json` (inside the home folder, read-only) and enabled plugins
  (read-only). Plugins, MCP servers, rules, hooks and configuration details (masked) are shown;
  `config.json` is only read. Sessions, tokens and skill reads are counted from its transcripts
  (`~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl`, and the same under
  `antigravity-cli`). Gemini CLI is now detected only by its own files (`~/.gemini/settings.json`,
  `GEMINI.md`, `.env`) or the `gemini` command, so Antigravity's folders under `~/.gemini` no
  longer count as Gemini CLI.
- An MCP server (stdio, protocol 2025-06-18) so AI clients such as Claude Code and Codex can look
  at and organize skills, plugins and MCP servers, and check and update agent software and skills:
  `skill-control mcp`, or `server/mcp.mjs` run with the app's runtime (`ELECTRON_RUN_AS_NODE=1`)
  or with Node.js from source. It works without the app open; only update checks and updates go
  online. 22 tools in two tiers, marked with `_meta["workbench/tier"]` and the standard
  `readOnlyHint` / `destructiveHint` annotations:
  - read: `get_overview`, `list_agents`, `list_skills`, `get_skill`, `read_skill_file`,
    `list_changes` (recent changes with a cursor), the optional previews `plan_uninstall_skill`,
    `plan_undo_change`, and `list_agent_versions`, `list_skill_updates` (`check: true` checks
    online), `list_integrations` (plugins, connectors, MCP servers; secret field names only),
    `get_usage`;
  - write (run when the user asks, recorded, undoable; no preview or quoted confirmation):
    `link_skill`, `unlink_skill`, `pause_skill`, `resume_skill`, `add_skill` (never replaces
    different content already in the library), `export_skill`, `uninstall_skill` (real folders go
    to the trash), `undo_change`, `update_agent` (the verified one-click command the app uses, or
    opens a desktop app so it updates itself), `update_skill` (stops to ask on local edits).
  Writes reuse the app's library plans, restore and update services, so backups, history and undo
  are the same as in the app. `--read-only` (or `SKILL_CONTROL_READ_ONLY=1`) offers the read tools
  only.
- One-click update for Hermes Agent: its own `hermes update` when the `hermes` launcher is found.
- History entries now say who made a change: `origin: "mcp"` for MCP, plus `actor` with the AI
  client's reported name and version.
- Embedding in a local workbench shell (optional): when a loopback page frames the interface, it
  posts `workbench:ready` and `workbench:context` (the current page and, on the skills page, the
  open skill as `skillcontrol:skill:<id>`) to that page's origin only, rescans on
  `workbench:refresh` without losing the page, and opens a skill or page on `workbench:navigate`.
  Nothing is sent when the app is not embedded.
- For workbench shells (workbench spec levels 1–3): the interface server answers `GET /health`
  with `{ ok, id: "skillcontrol", version, uptime }` (no sign-in, no content), and
  `GET /api/events?since=&limit=` with the change history as events
  (`{ items: [{ id, at, actor, action, object: { kind, id }, summary }], next }`, the same as
  `list_changes`; the local service has the same endpoint). Only loopback, same-origin or
  Origin-less requests are served. `npm run dev:ui` behaves the same.

### Changed

- The command-line tool and the MCP server share one in-process core (`server/core.mjs`).
- Every response of the interface server carries
  `Content-Security-Policy: frame-ancestors 'self' http://127.0.0.1:* http://localhost:*` and no
  `X-Frame-Options`, so only local pages can frame the interface.
- No visible text is smaller than 12 px any more (badges, avatar letters, chart axes, tags and
  notes were 9–11.5 px; small avatars grew by 2 px). The collapsed sidebar's count dots hide the
  number instead of shrinking it to 0 px. The window uses `height: 100%` instead of `100vh`.
- `list_changes` events always have an `object`: the change itself (`kind: "change"`) when no
  skill is named.
- `workbench:ready` reports level 3.

### Security

- React, React DOM and `react-server-dom-webpack` 19.2.8 → 19.2.9, which fixes an unauthenticated
  remote code execution in React Server Components (GHSA-xqc2-xf4c-x3h3). The app's interface
  server is built with them and, since 0.3.5, listens on a fixed loopback port, so web pages open
  in a browser on the same computer could reach it. Vite 8.3.5 → 8.3.7 (GHSA-p4f5-76q4-ffq7; it
  affects only the development server, which the app does not ship).

## [0.3.5] - 2026-12-10

### Changed

- The desktop app's interface now listens on a fixed loopback address, `http://127.0.0.1:43111`,
  when that port is free, so other local apps that show local pages in a frame (for example a
  workbench shell) can find it. If the port is taken the interface uses a random free port as
  before, and `SKILL_MANAGER_DESKTOP_WEB_PORT` still overrides it. It stays on 127.0.0.1 only;
  the local service still accepts requests only from the interface's own address.

## [0.3.4] - 2026-12-09

### Fixed

- Windows: the app no longer opens as an unstyled page stuck on 扫描中…. The bundled web
  server registered its built files under Windows paths (`/assets\index-….css`), so every
  script and stylesheet request answered 404. The desktop build now patches that one line
  of vinext's static file cache to URL form (vinext 1.4.8 still has it); the build fails if
  a vinext upgrade moves that code.

### Changed

- Windows shows paths the Windows way: the full path with its drive letter and backslashes
  (`C:\Users\name\.agents\skills`) instead of `~/.agents/skills`, and 复制路径 copies that
  full path. macOS and Linux keep `~/…`. Paths no longer mix `/` and `\` either.
- Windows: the search box hint says Ctrl K (not ⌘K), and scrollbars are thin, without the
  grey track and arrows.

### Testing

- The packaged-app smoke test now checks that every script and stylesheet loads, the styles
  apply and the window finishes its first scan; before, it only looked for the page shell,
  which is there even when nothing loads. CI builds and smoke-tests the Windows app on
  every push to main and every pull request.

## [0.3.3] - 2026-12-09

### Fixed

- Dialogs no longer cut off the borders drawn around their content. In the first-run step
  你主要用哪几个 Agent？ the Agent cards lost their right or bottom edge, because the
  dialog's scroll area clipped the ring each card draws outside itself. The scroll area now
  leaves 4 px around its content for card borders and focus rings; text and cards stay where
  they were, and the usage table's header still sticks to the top when it scrolls.

## [0.3.2] - 2026-12-09

### Added

- WorkBuddy plugin skills: the skills that enabled WorkBuddy plugins ship (built-in plugins
  such as `workbuddy-pptx`, market plugins and experts) are listed as read-only copies from
  `~/.workbuddy/plugins/cache`, labeled with their plugin (WorkBuddy 内置插件 / WorkBuddy 插件 /
  专家 X 自带). Disabled plugins are left out; they update with the plugin.
- Expert details show 用到的技能: skills the expert's prompt names on purpose (next to
  "skill" / "技能", listed with one, or in a table headed Skill / 技能) but does not ship,
  and where WorkBuddy has each one: a plugin, its own skills folder, a connector that is not
  enabled (未启用), or nowhere (缺失). Connector skills are read by folder name only.

### Fixed

- Syncing a skill into WorkBuddy no longer fails when a plugin ships a skill with the same
  name: the copy goes into WorkBuddy's own skills folder beside it, as with Codex `.system`.
- Uninstalling a skill from an agent picks the agent's own writable copy, not a read-only
  copy managed by the agent or a plugin.
- The skills table no longer runs past its edge with the details panel open (the 近 30 天
  column stood outside the card): the narrow layouts follow the table's own width, Agent
  columns shrink before anything spills, and a smaller window narrows the details panel
  first so the list keeps its room. Checked from 408 to 900 px with 3 and 4 Agents.

## [0.3.1] - 2026-11-26

### Added

- Pause a skill (暂停此技能): one library skill is switched off in every agent that can see
  it, each its own way: the agent's verified switch (Codex `[[skills.config]]`, Gemini
  `skills.disabled`, OpenClaw / QClaw `skills.entries.<name>.enabled`, Office Raccoon
  `disabledSkillNames`, Hermes `hermes config set skills.disabled`), the link of a link-tier
  agent removed, or a link-tier agent's own copy with the same name moved to
  `~/.agent-skill-manager/paused/`. Agents that read the library natively and have no
  switch (Cursor, Copilot, …) cannot be paused and are listed as such in the plan. Same
  plan → confirm → backup → history flow as every library write (`action: "pause"`).
- Resume (恢复此技能, `action: "resume"`): turns back exactly what the pause changed, from
  the files as they are now rather than from the old backups, since agents rewrite their
  own configs. Codex: only the `[[skills.config]]` table with that `name` and
  `enabled = false` is removed, and only when the rest of `config.toml` parses unchanged.
- `paused-skills.json` records what each pause did per agent; an agent counts as paused
  only while that is still in place, so an undo from history or a manual change ends it.
  Auto-link and catch-up skip paused skills (their baseline and handled pairs are kept).
- `GET /api/library` entries carry `paused: { since, agents }` and fanouts `paused: true`;
  the skill details show a pause button, a banner with the resume button and 已暂停 chips;
  the skills list marks paused skills.
- `skill-control pause <name>` and `skill-control resume <name>`; `status <name>` shows the
  pause. The bundled skill-control skill (1.2.0) tells agents to preview a pause first.

### Fixed

- Config edits for 停用 / pause / resume (Codex, Gemini, OpenClaw / QClaw, Office Raccoon)
  carry the hash of the file they were planned from and stop with "请重新生成计划" if the
  agent changed the file between plan and confirm, instead of overwriting that change.
- Undo from history keeps the paused-skills record in step: undoing a pause ends it, undoing
  a resume pauses again (resume steps carry what the pause did).

## [0.3.0] - 2026-11-24

### Added

- Library first (v0.3): every skill lives once in `~/.agents/skills` and reaches each agent
  by its tier (native, extra directory, relative symlink, copy).
- Auto-link: a new library skill is linked to the primary agents (or to every listed agent
  with scope "all"; 办公小浣熊 gets a copy) as soon as it appears: on start, after each scan,
  from a file-system watch on the library and the agents' link folders (first level, 2 s
  debounce) and from `skill-control sync`. Only missing pairs are touched: an agent's own
  copy is never replaced, and Hermes' `skills.external_dirs` is never edited without a
  confirmation. A baseline taken when auto-link is first enabled (including the first run
  after upgrading) keeps the existing gaps out of it, so an upgrade does not link a hundred
  skills into an agent at once. Each pair is linked once; a pair the user unlinks or undoes
  is tombstoned and left alone. Each run is one history entry, undoable as a whole or per
  skill. Settings in `config.json` (`library.autoLink`), state in
  `~/.agent-skill-manager/auto-link.json`; `SKILL_MANAGER_AUTO_LINK=off` turns it off.
- Catch-up: the existing gaps as one plan per agent (`/api/library/catch-up/plan`,
  `/apply`), confirmed and undoable; the Hermes configuration item is opt-in.
- One install flow for every entry point (import, sync from an agent, the install switches
  in skill details, the companion skill, `skill-control add`) with three scopes: all
  primary agents (default), chosen agents, or this agent only (a copy outside the
  library). A library skill with the same name and other content needs an explicit choice;
  "use the new one" backs the old one up first. `/api/install/plan`, `/api/install/apply`.
  Installing for some agents only (and `skill-control add --link a,b` or `--link none`)
  tombstones the in-scope agents left unticked (`autoLinkSkip`), under the same lock as the
  install, so the scan right after it does not auto-link the skill there anyway.
- Install mode setting: the shared library (default) or a copy per agent (the old way).
- `skill-control` command line (`server/cli.mjs`): `status`, `add`, `link`, `unlink`,
  `adopt`, `sync`, `undo`, `doctor`, with `--json`, `--dry-run` and `--read-only` (or
  `SKILL_MANAGER_DRY_RUN=1`, which writes nothing at all, not even the config). It uses the
  app's plans, backups, history and lock, and never goes online. Exit codes: 0 done,
  1 failed, 2 usage, 3 a choice is needed.
- Launcher `~/.local/bin/skill-control`, installed and removed from the app
  (`/api/cli-launcher`); a file of that name that Skill Control did not write is never
  overwritten or removed. On macOS it finds the app by bundle id (recorded path, Spotlight,
  the Applications folders) and runs the command line with the app's own Node
  (`ELECTRON_RUN_AS_NODE=1`) without opening a window; on Linux it uses the AppImage or the
  installed executable. Windows is not supported yet.
- Companion skill `skill-control`, bundled in `resources/skills/` (unpacked from the asar):
  teaches agents to install skills the same way (ask the scope, download to a temporary
  folder, review it, `skill-control add`, verify), with manual steps when the command line
  is missing and `npx skills add … -g -a codex -y` followed by `skill-control sync` (never
  `-a hermes-agent`). One click puts it in the library and links it
  (`/api/library/companion-skill`).
- A cross-process lock, `~/.agent-skill-manager/library.lock`, so the app and the command
  line can run at the same time: plan applies, auto-link runs, restores and uninstalls wait
  for each other (409 `locked` after 30 s; a lock left by a dead process is taken over).
- `GET /api/library` reports per-agent `coverage` (visible, missing, own copies …), an
  `autoLink` block and per-pair `autoLinkable`, `catchUp` and `skipped` flags; agents carry
  `method` and `linkDir`. Library plans carry `byAgent` and item `dependsOn`.

- Import accepts `.zip` (a GitHub download works: files outside the skill folder are left out;
  several skills side by side return `multiple-skills` with the list, and `x-skill-root` picks
  one) and a folder the user picked (`POST /api/import-folder`), with the same limits; links
  inside a folder are not followed.
- `GET /api/skill-diff-unified`: one unified diff of two copies of a skill, bounded (2,000 lines
  per file, 200 KB) with credential-shaped values masked.
- `POST /api/reveal { target: "data-dir" }` opens `~/.agent-skill-manager` in the file manager.
- Settings `network.updateChecks` (自动检查更新, default on) and `network.noticeSeenAt`.
- First-run onboarding in two steps: what is read and what goes online (with the update-check
  switch), then picking primary agents from the detected ones, each with the file or command
  it was detected by. Skipping it leaves a quiet banner instead of a second notice.
- Desktop: `pickFolder()` on the preload bridge opens the system folder dialog for importing a
  skill folder; only the picked path goes back to the page.

### Changed

- The faintest text colour (`--ink-3`) is darker in the light theme and lighter in the dark
  theme, so hints and captions are easier to read.

- Agent detection uses each product's own files, commands and apps (Claude Code:
  `~/.claude/settings.json`, `~/.claude/projects`, `~/.claude.json`, `claude`; Codex:
  `~/.codex/config.toml`, `sessions`, `codex`, Codex.app; …) and never skill folders or
  `~/.agents/skills`, so building the library no longer reports Codex as a new Agent. When
  nothing is detected there are no Agents (no Codex / Claude Code / WorkBuddy placeholders), and
  saved configs drop Agents that are not installed, including from `primaryAgentIds`. Scanned
  Agents carry `installed`, `skillsDir` ("missing": installed, no skills folder yet) and
  `detectedBy`.
- The health check's "Agent cannot find a command" covers installed Agents only; an Agent
  without a terminal record yet is "unknown", not a finding; titles use display names.
- Automatic update checks follow 自动检查更新 and, on a fresh install, wait until the first-run
  notice was shown; checks the user starts still run. `SKILL_MANAGER_UPDATES_OFFLINE=1` still
  stops everything. `GET /api/agent-versions` reports `autoCheck` and `checking`.
- New-Agent discovery runs once a day or on demand (`?force=1`) instead of at every launch, and
  in `~/Library/Application Support` only opens folders of installed apps or named like an
  Agent; Apple, system and privacy-protected folders (AddressBook, CallHistory, Mail, Messages,
  Safari, `com.apple.*` …) are never opened.
- Price fallback by model family stays within one generation; other generations are reported
  as unpriced instead of being priced like a newer model.
- 办公小浣熊 is a copy-tier agent: library skills are copied into `~/.box-agent/skills`
  (the source hash is recorded) instead of not being distributed. A library update is not
  re-copied yet; the copy then shows as different from the library.
- Configs from before 0.3 had only `syncMode`, and a saved "copy" cannot be told from the
  default, so every old config moves to the library mode; `installModeMigrated` is kept
  until the user picks a mode.
- Links and copies go to the agent's first existing skills folder, or its first configured
  one, which is created when missing.
- Library history entries record where they came from (`origin`: app, cli or auto); the
  history list shows the library `operation` (auto-link, catch-up, install, link …).
- Companion skill 1.1.1 (audited with better-skill): review before any install (also for
  `npx skills add`), preview every write with `--dry-run`, ask before Hermes config changes,
  routes for skills already in the library (`link`) or in one Agent's folder (`adopt`), and
  safer manual steps. `npx skills` runs with `DO_NOT_TRACK=1 DISABLE_TELEMETRY=1`, which turns
  off that CLI's usage telemetry.

### Desktop and release

- macOS signing moved to `scripts/sign-mac.mjs`, run as electron-builder's `afterPack` hook
  (`mac.identity: null`; with a null identity electron-builder signs nothing and skips
  afterSign hooks). It signs every nested binary, framework and helper inside-out, then the
  app, and verifies the result (`codesign --verify --deep --strict`, identifier, designated
  requirement). In GitHub Actions, the `MAC_SIGN_P12_BASE64` / `MAC_SIGN_P12_PASSWORD`
  secrets sign with the fixed self-signed certificate (temporary keychain, trusted for code
  signing on the runner, removed afterwards); `MAC_SIGN_IDENTITY` signs locally with an
  identity already in the keychain; otherwise the app is signed ad hoc as before. With the
  certificate, the designated requirement stays the same across versions, so permissions
  macOS granted (App Management, Full Disk Access) survive updates.
- Release workflow: the signing secrets reach the macOS build steps only; the repository
  variable `MAC_SIGN_REQUIRED=true` makes a missing certificate fail the macOS jobs, and
  `MAC_SIGN_CERT_SHA1` pins the certificate of certificate-signed builds (it never fails an
  ad-hoc build, e.g. in forks). The signature check covers the app and the copy inside the
  zip. New workflow `mac-sign-check` (manual, or a push to a `sign-check/**` branch) builds,
  signs, verifies and shows that a changed, re-signed copy keeps the designated requirement
  while its cdhash changes.
- Releases also carry version-less copies (`Skill-Control-mac-arm64.dmg`,
  `Skill-Control-mac-x64.dmg`, `Skill-Control-win-x64-setup.exe`,
  `Skill-Control-linux-x86_64.AppImage`), so `releases/latest/download/<name>` is a fixed
  link to the latest full release.
- DMG window background with an arrow and "拖到「应用程序」· 第一次打开请看 README"
  (`resources/dmg-background.png` and `@2x`, from `scripts/build-dmg-background.mjs`).
- App updater (macOS): the new bundle must have a valid signature, and when the running copy
  is signed with a certificate it must satisfy that copy's designated requirement or be
  signed by a certificate in `TRUSTED_SIGNER_SHA1` (`desktop/code-signature.mjs`, for
  rotating the certificate). An ad-hoc running copy (0.2.x) is checked for validity only,
  so 0.2.x updates to 0.3.0.
- App updater (macOS): when macOS refuses the swap (EPERM/EACCES, App Management) the state
  explains how to allow Skill Control in 系统设置 → 隐私与安全性 → App管理 and offers
  `actions: ["open-app-management", "open-download-page"]`; the download is kept, so
  "安装更新" can be retried. New bridge calls `appUpdate.openAppManagement()` (opens
  `x-apple.systempreferences:com.apple.preference.security?Privacy_AppBundles`) and
  `appUpdate.openDownloadPage()`. On macOS 13+ a build without a Developer ID gets a notice
  before installing.
- The desktop app passes Electron's `net.fetch` to the local service
  (`startServer({ fetchImpl })`), so Agent version checks and skill and plugin update
  checks use the system proxy like the app's own update check. `HTTPS_PROXY`,
  `HTTP_PROXY`, `ALL_PROXY` and `NO_PROXY` override it when set.
- Menu: 实际大小 / 放大 / 缩小 (⌘0, ⌘+ or ⌘=, ⌘-), 关闭窗口 (⌘W) on macOS too, 设置…
  (⌘,; Windows and Linux: 文件 → 设置…, Ctrl+,) and 帮助 → 使用说明 / 反馈问题. 设置… is
  delivered to the page through `skillManagerDesktop.onNavigate(cb)`.
- The window appears at once with a static "正在启动本地服务…" page
  (`desktop/startup.html`) and loads the app when the local services are ready.
- The packaged smoke test reports whether the startup page was shown.
- The app's own automatic update check follows config `network` (read from the local
  service before each automatic check): none while 自动检查更新 is off, none on a fresh
  install until the first-run notice was seen; when the settings cannot be read, an install
  that has checked before keeps checking and a fresh one waits. 检查更新 by hand always runs.
  The state reports `autoCheck: "on" | "off" | "waiting-notice"`.


## [0.2.1] - 2026-10-24

### Fixed

- macOS: the app bundle is now signed ad hoc as a whole (`identity: "-"`). In v0.2.0
  it kept only Electron's linker signature, which no longer matched the packaged
  files, so downloaded copies were reported as "damaged" and could not be opened.
  Hardened runtime is off until the app is signed with a Developer ID and notarized.
- The release workflow verifies the macOS code signature and fails instead of
  publishing an unsealed bundle.

### Documentation

- README: how to open the app the first time on macOS (Privacy & Security → Open
  Anyway), what to do if v0.2.0 reports "damaged", and Windows / Linux first-launch
  notes.

## [0.2.0] - 2026-10-24

### Security

- Electron 43.2.0 → 43.8.3 for the open Electron advisories (fixed in 43.7.6 and later).

### Fixed

- Version checks and update detection keep the event loop alive while a request is
  pending, so `AbortSignal.timeout` can fire; on Linux the tests used to end with the
  request still pending.

### Added

- In-app updates for Skill Control itself, from GitHub Releases: checked 15 seconds
  after start when the last check is older than 24 hours, then daily, or on demand;
  never in offline mode (`SKILL_MANAGER_UPDATES_OFFLINE=1`) or from source. macOS
  (ad-hoc signed, so Squirrel.Mac cannot install) uses a custom updater in
  `desktop/app-updater.mjs`: it reads `latest-mac.yml`, downloads the zip for the Mac's
  architecture, verifies its sha512, unpacks it with `ditto`, checks the bundle id,
  version and executable, moves the running app to the Trash under a timestamped name,
  puts the new one in its place (rolling back on any failure) and relaunches with
  `open -n`. An app in a read-only or translocated location opens the release page
  instead. Windows (NSIS) and Linux (AppImage) use electron-updater; the portable EXE
  and the .deb point to the release page.
- Desktop bridge `skillManagerDesktop.appUpdate`: `status()`, `check()`, `download()`,
  `install()` (each resolves with the state and never rejects) and `onProgress(cb)`
  (every state change; returns an unsubscribe function). Only our own window's top
  frame may call them.
- Release pipeline: `electron-builder.yml` declares the GitHub provider, so builds write
  `latest-mac.yml`, `latest.yml`, `latest-linux.yml` and `app-update.yml` (still with
  `--publish never`). The release workflow uploads them with the `.blockmap` files,
  merges the arm64 and x64 macOS manifests into one `latest-mac.yml`
  (`scripts/merge-mac-update-manifests.mjs`) and publishes a pre-release when
  `docs/releases/vX.Y.Z.md` starts with `prerelease: true` front matter
  (`scripts/release-notes.mjs`).

- 办公小浣熊 (SenseTime Office Raccoon) as an agent: detection, app version and icon,
  skills (user folder, copy-only; symlinked folders are reported as not loaded because
  the app skips them; `skill-settings.json` disabledSkillNames as the disable switch;
  bundled skills read-only), experts and teams with their skill dependencies, masked
  settings rows, memory files and the app's memory entries (redacted), and usage from
  local-chat.sqlite3 (tokens and skill calls; unpriced, no model is recorded).
- Agent files: OpenClaw lists every agent's workspace, `memory/YYYY-MM-DD.md`,
  `agents/<id>/*.md` (LESSONS.md) and LumiClaw's `.lumiclaw/*.md`; WorkBuddy lists
  the account folder persona next to the global one, `memory/*.md`,
  `automations/*/memory.md` and `plans/*.md`. Groups are declared per agent.
- Agent product versions: `GET /api/agent-versions` and `POST /api/agent-versions/check`
  compare installed versions (read from files) with official sources only (npm
  registry, the app's own electron-updater or Sparkle feed, GitHub releases where the
  product's own update config points there); checked at startup when older than 24 h,
  then daily; offline mode makes no requests.
- Remedies: every health finding and update item carries a copyable Chinese prompt for
  the user's own AI agent plus safe, exact commands; the health report and updates
  response add `remedyAll`.
- All-time usage window: `days=all` (or 0) on the usage endpoints, with
  `windowDays: null` and `windowLabel: "所有时间"`.
- Desktop: `skillManagerDesktop.copyText(text)` copies through the main process
  (packaged apps deny `navigator.clipboard`).

- Project costs. `/api/usage/agent` `topProjects` rows now carry `tokenSplit`,
  `costUsd`, `costBasis`, `unpricedTokens` and `topModels`, are sorted by cost, include
  sessions without a folder as `name: null` (未识别项目), and are followed by
  `otherProjects` so they add up to the agent total. New `GET /api/usage/projects`
  gives the cross-agent view (30 rows plus `other`). A project is the folder name
  only; folders with the same name merge.

- Estimated cost at each vendor's official API prices. `server/pricing/model-prices.json`
  (79 models, estimates, families, DeepSeek off-peak schedule, checked 2026-10-07) and the
  pure rules in `server/pricing.mjs`: id normalization (case, `provider/` prefix, date
  suffix, aliases), resolution official → estimate → family → unpriced, dated price
  changes, long-context tiers (the whole request above 200K / 272K / 512K), DeepSeek
  off-peak by request time, Claude 5-minute / 1-hour cache writes and fast mode, Codex
  cached / cache-write subtraction, and WorkBuddy `auto` at the agent's token-weighted
  average price.
- Usage index version 2 (rebuilt once): tokens per model, day and price bucket for every
  transcript (`m`), per attributed skill and model (`km`), and model / bucket / reported
  cost per database session. Costs are computed at query time, so price updates need no
  re-index.
- `costUsd` is now the API-equivalent estimate for every agent, skill and day, with
  `costBasis` (official / estimate / family / reported), `unpricedTokens`, `byModel` and
  `reportedCostUsd` (Hermes, OpenClaw, QClaw's own figures). New
  `GET /api/usage/models` (every model across agents) and `GET /api/usage/pricing`
  (the price table).
- Price table review dates: optional `reviewBy` on model entries (set on the GPT-5.6
  Sol and Gemini Flash promotions) and `reviewAfterDays: 90` for the whole table;
  `/api/usage/models` returns `pricingStale` and `pricingTable` (age, stale), and
  `/api/usage/pricing` returns `checkedAgeDays`, `tableStale` and `pricingStale`, so the
  UI can warn that prices may have changed. Estimates take an optional `fallback`
  model: WorkBuddy `auto` falls back to `glm-5.2` when there is nothing to average.

- Machine-readable error codes: every error response is `{ error, code? }`, and
  every plan / apply refusal carries a specific `code` (`stale-plan`,
  `plan-expired`, `plan-not-found`, `updates-offline`, `refused`, `conflict`,
  `confirm-required`, `home-guard`, …; see docs/ARCHITECTURE.md "错误码").
  Plans share one in-memory store (`server/plan-store.mjs`) that tells an
  expired plan from an unknown or already-used one. The UI's `ApiError` carries
  `code`, and `classifyApplyError` decides by it, falling back to the previous
  status / message matching for older services.
- Library and CLI-fix apply results include `historyEntry.restorable` (true when
  at least one applied item has an op history can undo), using the same rule as
  the history list.

- Primary agents ("常用 Agent"): `primaryAgentIds` in the configuration, a
  stat-only session activity scan (`GET /api/agents/activity`) that suggests up
  to two primary agents by recent session bytes, and a primary-scoped status
  model on every skill (`primaryStatus`, `newest`, `behind`, `diverged`,
  `installedPrimary`, `missingPrimary`, `managed`, `duplicates`) plus a scan
  `summary`. Existing `status` fields are unchanged.
- Shared-directory awareness: roots and skills are resolved to real paths,
  `sharedRoots` reports roots that point at the same directory (for example a
  Mirasim-managed `~/.mirasim/skills`), and one physical skill is counted once
  per agent.
- Read-only Agent integrations: Codex plugins and connected apps, Claude Code
  plugins, and an MCP server inventory across Codex, Claude Code, Cursor and
  Gemini, via `GET /api/integrations`, `/api/plugins`, `/api/mcp`,
  `/api/plugin-asset` and a `codex` section in `/api/connectors`.
- WorkBuddy "我的专家" (user-created experts) alongside marketplace experts, with
  origin, version, install/in-use state, distributable package, skills, default
  and quick prompts, tags, avatars for experts and team members
  (`GET /api/expert-avatar`), and best-effort, read-only usage counts from
  WorkBuddy's local database (expert id, count and last use only).
- WorkBuddy installed plugins in `/api/integrations` and `/api/plugins`.
- Read-only configuration details (`GET /api/config-detail`) for Agents
  (Chinese setting rows), MCP servers (their own section in the native TOML or
  JSON format with secrets masked), experts, plugins and skills.
- Codex bundled system skills (`~/.codex/skills/.system`) and Mirasim-synced
  skills are recognized as managed copies, so they no longer show up as
  differing versions or duplicates.
- SmartOrder (订单来了) local and enabled-plugin skill discovery, with disabled
  entries excluded and managed plugin/system skills protected from overwrite.
- Read-only connector configuration view under Other, with MCP summaries from
  SmartOrder and its enabled plugins. Credentials and command arguments are
  omitted; scanning does not contact or run connector services.
- WorkBuddy expert and expert-team discovery, plus Hermes default and named
  Agent Profile inspection with localized metadata and safe configuration
  summaries.
- Image preview for common raster formats and security-filtered SVG, including
  installed Skills, imported archives, expert packages, and visual comparison.
- Full conflict-version inspection with file-level changes, line-level text
  differences, and side-by-side image comparison.
- Portable ZIP export alongside the `.skill` archive format.
- Hermes Agent, OpenClaw and QClaw as first-class agents, shown only when
  detected. Each follows its product's own skill rules: Hermes recursive
  discovery with bundled / Hub / organization / external-dir / profile sources,
  disabled and per-platform disabled skills, `.usage.json` usage and an archived
  list; OpenClaw's six skill roots and precedence, symlink-escape hiding,
  ClawHub origin, per-skill disable and requirements; QClaw's remote and
  SkillHub folders (read-only). Copies hidden or overridden by the product are
  marked `shadowed` / `hiddenByProduct` and excluded from status.
- Hermes profiles and OpenClaw / QClaw agents as capabilities, their plugins and
  MCP servers in the integrations inventory, Chinese setting rows for each, and
  token-based 30-day activity from Hermes `state.db` and OpenClaw
  `sessions.json`.
- `relatedProducts` in `/api/integrations` for LumiClaw, MotiClaw and Clawith
  (read-only presence, version and counts).
- Agent files (`GET /api/agent-files`, `/api/agent-file`): instructions,
  persona, identity, user, memory, rule, subagent, command and LumiClaw lesson
  files per agent, Hermes profile and OpenClaw agent, read through opaque ids
  with redaction (Hermes cron jobs are summarized without prompts).
- Agent tools (`GET /api/agent-tools`): feature flags, Hermes toolsets parsed
  statically from `toolsets.py`, connectors and their tools, MCP servers, plugin
  commands, subagents, Claude permission rules and OpenClaw tool policy.
- Usage analytics (`GET /api/usage/summary`, `/api/usage/skill`,
  `/api/usage/agent`, `/api/usage/status`): an incremental, worker-built index
  of Claude, Codex, WorkBuddy, Hermes and OpenClaw usage (tokens, sessions,
  skills, projects) that stores counts only, survives transcript deletion and
  labels every figure exact, inferred or reported.
- Health report (`GET /api/health-report`): broken links, missing or invalid
  SKILL.md, oversize skills, differing copies, product-hidden skills, missing
  commands and environment variables (looked up without executing anything),
  literal MCP secrets and plugin state.
- App icons (`GET /api/agent-icon`): installed macOS app icons converted once
  with `sips` and cached.
- Update detection (`GET /api/updates`, `POST /api/updates/check`,
  `/api/updates/check-status`, `/api/updates/changes`): provenance for every
  skill copy, plugin and CLI (skills CLI lock, lark-cli, Claude and Codex
  plugin registries, WorkBuddy, SkillHub, ClawHub, Hermes, git checkouts),
  three-way local ↔ baseline ↔ upstream states with git tree hashes, a request
  budget, rate-limit back-off and offline results.
- Update execution (`POST /api/updates/plan`, `/api/updates/apply`): skills CLI
  GitHub skills are updated by Skill Control with download verification,
  backups, atomic replacement and a lock rewrite; other sources are delegated
  to their own CLI with a confirmed plan; local edits require a choice.
- Health report categories `update-available`, `locally-modified`,
  `lock-drift` and `codex-tmp-leftovers`.
- Shared skill library (`GET /api/library`, `POST /api/library/plan`,
  `/api/library/apply`, `/api/library/restore`): per-Agent visibility
  simulated with each product's own rules, adoption of reverse links and Agent
  copies, relative links per tier, native disable switches, uninstall to a
  restorable trash, a one-plan batch clean-up with per-item choices, rollback
  on failure or failed re-verification, and `library-lock.json`.
- CLI tool cards (`GET /api/cli-tools`, `POST /api/cli-tools/plan`,
  `/api/cli-tools/apply`): lark-cli copies and versions, which copy each Agent
  finds through its own PATH source, workspace and keychain readiness, allow
  rules and sandbox network, with a stable `~/.local/bin` launcher and allow
  rule fixes; gh and uv are detected through the same descriptor table.
- Health report categories `library-drift`, `library-external-link`,
  `cli-version-skew`, `cli-workspace-unconfigured`, `cli-not-on-agent-path`.
- History and restore (`GET /api/history`, `POST /api/history/plan-restore`,
  `/api/history/apply-restore`): sync, import and update writes record their
  backups and result fingerprints; a restore puts backups back (or moves a
  created folder to the trash) after backing up the current state, so it can
  be undone too.
- Uninstall from one Agent (`POST /api/skills/plan-uninstall`,
  `/api/skills/apply-uninstall`) with shared-folder warnings, and a shared
  trash (`GET /api/trash`, `POST /api/trash/restore`).
- `iconAvailable` for each Agent in `/api/scan`.
- Library applies and CLI fixes are recorded op by op and can be undone from
  history (per library item / per file, with fingerprint preconditions and
  explicit selection of changed files); the Hermes config is snapshotted
  before `hermes config set`.
- CLI fix reasons name Agents by display name and list `agentIds`.
- New Agents and discovery: `knownAgentIds` and `ignoredDiscoveries` in the config (the
  first start is the baseline), `isNew` on scanned Agents and `newAgentIds` in
  `/api/config`, `POST /api/agents/acknowledge`, and `GET /api/agents/discover`, which finds
  unclaimed `skills/` folders under `~/.*` and Application Support, unclaimed app bundles
  matched to their own folders, and `~/.local/bin` links into apps (innermost bundle) and
  launchers. Read-only and bounded.
- One-click Agent CLI updates with verified official commands only:
  `npm install -g --prefix <prefix> <pkg>@latest` with the npm that owns the copy (Codex CLI,
  Gemini CLI, Claude Code via npm, lark-cli including Hermes' own copy), `claude update`
  for the native Claude Code install and `openclaw update`; everything else stays an AI
  prompt. `POST /api/agent-versions/plan` / `apply` (confirmation header, single-use plans,
  no shell, minimal environment, scrubbed output, version re-read, `agent-update` history
  entry) and `POST /api/agent-versions/open` (`open -b`). Version rows mark the active copy
  when a command is installed twice and carry `remedy.action`, `openApp` and `downloadUrl`.
- Sort fields: skills `installedAt`, `updatedAt`, `lastUsedAt`, `uses30d`, `usesAll` (any
  Agent, from the usage index); library `installedAt`; plugins `installedAt`, `updatedAt`,
  `lastUsedAt`; MCP servers `updatedAt`; capability items `createdAt`, `updatedAt`,
  `lastUsedAt`.
- Codex connectors list their providing plugins, icon, a connection status with its basis
  and their tools (name, short description, read-only hint).
- `GET /api/secrets`: which services' credentials are kept where (plaintext, environment
  reference, keychain, credential file, OAuth), used by which Agents, MCP servers, skills
  or CLIs, with 8-digit salted fingerprints and added / changed / removed history. Covers
  MCP configs, Agent settings and `.env` files, OpenClaw / QClaw configs, credential stores
  and legacy auth files, 办公小浣熊, skill `.env` files, gh, npm, netrc, AWS, Docker and
  lark-cli. Each item has a remedy prompt.
- `GET /api/usage/totals`: today, 7, 30, 90 days and all time in one response, with
  tokens, cost, sessions, active days and each Agent's share.
- A generic CLI inventory in `GET /api/cli-tools` (`tools` plus `summary`): every command
  in `~/.local/bin`, npm globals (each nvm Node, the system Node, Hermes' Node), pnpm, bun,
  cargo, go, deno and uv tools, plus Homebrew commands that a skill or an Agent's allow rule
  names; with kind and interpreter, owner (npm package, uv tool, app bundle, native
  install, Homebrew formula, crate), a redacted description from the script's first
  comments, size, time, the skills that mention it, per-Agent availability and allow rule,
  and an AI-related flag with reasons. Backups (`*.bak`, `*.old`) are hidden. The lark-cli,
  gh and uv cards stay as deep views at the top.

- Codex sessions that now exist only in Codex's `state_<n>.sqlite` (their rollout files are
  deleted and the index never saw them) are counted from the `threads` table: one record per
  thread on its creation day, with `tokens_used` split into input / output / cache by this
  machine's observed Codex mix per model and priced as an estimate with its reason. Spawned
  subagent threads count as sessions only (their totals include the parent's context).
  Usage summaries, agent views and totals carry a `notes` entry for the UI. Only counts,
  times, model, folder name and the subagent flag are read; titles, messages, previews and
  thread history items never are.

- Prompt-cache hit rate, as the vendors define it: cache reads ÷ (uncached input + cache
  reads + cache writes), plus the cache-write share, on usage totals (each window and
  agent), summaries, agent views, models and projects; a per-conversation distribution
  (median, P10, P90, sessions under 50%, excluded Codex estimates) per agent and window;
  `rules.cacheRate` in `/api/usage/pricing` explains it with links to both vendors' docs.
- Agent CLI updates can run in the background (`apply` with `background: true`, polled at
  `GET /api/agent-versions/jobs/:id`, one job per product, redacted output tail) or in the
  user's own terminal (`POST /api/agent-versions/terminal`: a private one-off `.command` /
  `.cmd` script with the plan's exact, quoted commands, opened with the default handler).
- `/api/secrets` has a `guide` (a short reminder and one prompt that tidies up every
  plaintext secret); per-item remedies use the same steps and now ask to verify that each
  service still connects and to roll back from the backup if it does not.

### Changed

- Hermes Agent versions are compared in the scheme of its latest GitHub release tag:
  `install-stamp.json` baseVersion for the v0.22+ semantic tags, the release date for older
  calendar tags (it was always the release date, so v0.22.5 looked older than 2026.9.24).
- Remedies for npm-installed CLIs pin `--prefix` to the global folder that owns the copy;
  OpenClaw's remedy uses its documented `openclaw update`.
- `smol-toml` 1.8.0 → 1.9.1 for GHSA-r4xh-jqrq-34v2 (quadratic-time parse); `npm audit
  --omit=dev` reports no vulnerabilities.
- New runtime dependency `electron-updater` 6.8.10 (exact; loaded on Windows and Linux
  only, licenses in `resources/licenses/`). `js-yaml` 4.3.0 → 4.3.2 for
  GHSA-5p4m-2wfm-xmqj and GHSA-2883-xcg3-v3hh, which failed the release audit gate.
- The packaged smoke test runs with a fresh `--user-data-dir`, in offline mode, and
  checks that the `appUpdate` bridge is wired. `SKILL_CONTROL_SMOKE_RELEASE_DIR` points
  it at another build output.
- Usage index version 3 keeps ten years of days (was 400) and is rebuilt once to
  recover older days still present in transcripts.
- `GET /api/agent-files?agent=openclaw` without an agent lists every agent; group ids
  carry an `:<agent>` suffix in that case.
- Session counts mean sessions active in the window: a session counts when it, or one
  of its subagent transcripts, started, used tokens or called a skill on a day inside
  the window (long-running sessions started earlier now count). Series count a session
  on each day it is active; projects count a session in each folder it worked in. The
  start-day count stays as `sessionsStarted`; `activeDays` is unchanged. The index
  marks session files (`sf`) and the session a subagent belongs to (`s`) on the next
  run, without a rebuild; Hermes sessions also count on their `ended_at` day, and the
  home card counts Hermes sessions by their last activity.
- Codex usage: uncached input now also excludes `cache_write_input_tokens` (they were
  counted twice in the per-day input before); the model comes from `turn_context`.
- The uninstall plan `warning` names the other Agents by display name
  (`alsoAffects` stays a list of ids). Restore plan `warnings` no longer repeat
  each unit's conflict text; they hold at most one summary when changed units
  are selected.
- Missing confirmations on `/api/sync`, `/api/import-install` now answer 400
  `confirm-required` instead of a generic 400, and a sync target that turned
  into a symlink after planning answers 409 `stale-plan`.
- New app icon and sidebar mark: one skill library (green) shared with every
  Agent. `resources/icon.png` is rendered from `resources/icon.svg` by
  `node scripts/build-icon.mjs`, which dithers the background gradient so it
  shows no banding.

- Library adopt and link plans accept the `choices` map keyed by item id (the
  shape the UI sends), as batch plans already did.

- Every detected Agent is visible by default until the user changes the visible
  list (`visibleCustomized`); status is still judged against primary Agents.
- Offline mode (`SKILL_MANAGER_UPDATES_OFFLINE=1`) now blocks `git ls-remote`
  and delegated update commands as well as HTTP; the git used for checks can be
  pinned with `SKILL_MANAGER_GIT_PATH` inside `SKILL_MANAGER_COMMAND_DIRS`.

- Primary-agent suggestions rank by `weight30d` (session bytes, or tokens × 4
  for token-based products) instead of `bytes30d`.
- Installs into Hermes and OpenClaw always copy (never symlink); installs into
  QClaw and over Hermes Hub / bundled / organization skills are refused.
- New runtime dependencies `js-yaml` 4.3.0 and `json5` 2.2.3 (exact versions,
  licenses in `resources/licenses/`).

- Skill display names now come from explicit frontmatter display keys, else the
  first H1 that precedes any deeper heading (≤ 40 characters, never inside code
  fences), else the technical name. `description` stays the frontmatter text;
  a Chinese first paragraph is exposed separately as `descriptionZh`.
- Sync and import plans never write twice into the same real directory: shared
  targets become `noop` with a reason, and each action reports
  `realDestination` and the other agents that will see the write.
- Agent `installationCount` and `totals.installations` count distinct physical
  skill directories.
- Sync and import write through a symlinked destination to its real directory
  (which must lie inside a configured Agent root) instead of replacing the
  link, so Agents that share a skill stay in sync; the backup holds the real
  content.
- Duplicate detection ignores managed copies, reports whether copies are
  identical, and the summary counts primary agents only.
- Integration and activity scans are cached with single-flight loading and a
  forced-refresh debounce; one failing scanner no longer fails the request.
- Skill discovery and fingerprinting can run in a background worker and reuse a
  bounded on-disk fingerprint cache to reduce repeated scanning work.
- TypeScript checking is now an explicit local, CI, and release quality gate.

### Security

- The secrets inventory never returns, logs or stores a value: values are classified and
  fingerprinted inside the parser and dropped; the keychain and OpenClaw's SQLite stores
  are never opened; the salt and snapshot files are owner-only.
- The CLI inventory never runs a program and reads at most 512 bytes of each command; the
  skill-mention cache keeps only matched names.
- The app updater only follows release assets of `zifeixu85/skill-control` on
  github.com, accepts downloads that end on GitHub's download hosts, caps sizes,
  verifies sha512 against the release manifest and refuses a bundle with another
  bundle id or version. It never runs downloaded code before the swap.
- Library and CLI writes are refused under the account's real home whenever the
  service runs with another home or under a test runner; removals move folders
  to backups or the trash, never delete them.

- Update checks only contact listed hosts; an optional `gh auth token` is used
  for api.github.com only and never stored. Delegated commands run without a
  shell, with telemetry off, and only from a plan confirmed within ten minutes.

- Home paths are now redacted wherever they end before a non-name character
  (backticks, CJK punctuation …), not only before separators and quotes.
- The new insight endpoints are same-site only; agent files are re-validated on
  every read (real path inside the agent's folder, regular file, bounded,
  FIFO-safe) and credential files are never listed.

- Hermes `.env`, `auth.json` and `channel_directory.json`, OpenClaw
  `credentials/`, `auth-profiles.json`, `identity/device-auth.json` and
  `devices/paired.json`, and LumiClaw `config.json` are never opened (existence
  only where shown). Hermes `state.db` is opened read-only and only the
  `sessions` table is aggregated. QClaw guid / session identifiers are never
  returned.

- WorkBuddy expert members now reject sensitive paths and files whose resolved
  targets escape the expert package, instead of exposing their contents in
  capability metadata.
- Integration scanners read bounded files only, refuse plugin directories and
  assets that resolve outside their roots, and never return MCP commands,
  arguments, header/env values or full URLs — only the names of fields that
  hold literal secrets.
- A symlink-mode sync whose target is the same physical directory as its
  source is now planned as a no-op instead of replacing the directory with a
  link to itself.
- Copy-mode sync no longer dereferences every symlink: links whose real target
  is outside the source skill (for example `notes -> ~/.ssh/id_rsa`), dangling
  links and loops are skipped and reported instead of being copied into every
  target.
- Requests whose `Host` header is not a loopback address with the service port
  are rejected, closing a DNS-rebinding bypass of the Origin check.
- Markdown metadata parsing and MCP secret detection use clamped inputs and
  bounded patterns (ReDoS), and background scans are stopped by a 60 second
  watchdog.
- MCP `secretFields` now also covers every literal header/env value, credential
  value shapes, arguments, URL userinfo and token-like path segments, while
  still returning field locations only; `likelySecretFields` marks the subset
  that looks like a credential.
- Configuration details use default-deny masking: key names stay visible, but
  a value is shown only when it is a boolean, short integer, known enum,
  environment reference, hostname, credential-free path, URL reduced to host and
  non-token path segments, identifier under a known identifier key, or redacted
  text under a known descriptive key. Secret-named keys mask their whole
  subtree; command lines and argument lists are tokenized so values after
  credential flags, `K=V` values and header values are masked. Whole plugin and
  expert manifests are masked, and manifest-declared files must be non-sensitive
  `.json` files inside the plugin.
- Free text (SKILL.md, agent prompts, SOUL.md, descriptions, permission rules,
  status-line commands) is redacted for PEM private keys, URL credentials in any
  scheme, secret-named assignments, `-u user:pass`, `-H "Name: value"`,
  "key is …" phrases and common token formats; `Bearer`/`Basic` only before a
  token-shaped value.
- `/api/capability-file` masks or redacts WorkBuddy expert and Hermes files the
  same way and refuses `.mcp.json`, `.npmrc`, `.netrc`, `*.pem`, `*.key` and
  `id_*`.
- Cross-site requests (`Sec-Fetch-Site: cross-site`) to configuration and asset
  routes are rejected; SVG previews are capped at 256 KB with bounded
  validation; Windows home paths are compacted; absolute symlink targets are
  no longer returned; WorkBuddy's database is queried with `query_only`.
- Error messages no longer include the home directory, configuration files are
  opened non-blocking (FIFO-safe), outbound strings drop bidi/zero-width
  characters, and SVG previews additionally reject namespaced scripts,
  `<set>`/`<animate>`, `image-set()` and escaped CSS.

## [0.1.0] - 2026-07-26

### Added

- Electron desktop applications for macOS arm64/x64, Windows x64, and Linux
  x64, with packaged application smoke tests in the release workflow.
- Open-source governance, contribution, security, privacy, release, and
  bilingual project documentation.
- Local discovery for Codex, Claude Code, WorkBuddy, and a built-in catalog of
  additional Agent Skill directories.
- Custom Agent names, labels, colors, paths, and visibility.
- Skill aggregation by frontmatter name, content fingerprints, coverage, and
  conflict detection.
- Chinese-first metadata display when localized information is available.
- Skill detail browser with collapsed folders, default `SKILL.md` selection,
  Markdown rendering, and source view.
- `.skill` archive preview with collapsed folders and rendered/source Markdown,
  import, multi-Agent installation, and export.
- Progressive rendering for large Skill and synchronization lists.
- Cross-platform reveal-in-file-manager behavior for macOS, Windows, and Linux.
- Copy and symbolic-link synchronization modes.
- Dry-run plans, explicit write confirmation, pre-replacement backups, and
  local operation history.
- Loopback-only local manager service with origin checks and archive/path
  safety limits.

### Changed

- Desktop services now choose free loopback ports automatically when a default
  port is occupied.
- Skill replacement prepares the new directory first and restores the previous
  directory if the final switch fails.
- Modal focus, responsive navigation, large-list rendering, contrast, spacing,
  and scroll behavior were refined for a production-ready first release.

### Security

- Added `.skill` export size limits, strict target-root checks, sandboxed
  renderer boundaries, a production Content Security Policy, and full-SHA
  pinning for release Actions.
