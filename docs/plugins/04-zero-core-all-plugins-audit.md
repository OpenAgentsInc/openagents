# 04 — Zero-Core ("Everything Is a Toggleable Plugin") Architecture & Audit (`ZC-01`–`ZC-08`, Shipped)

> **Status: Shipped on `main` (Epic `#14974`: `#14968` `ZC-01`, `#14969` `ZC-02`, `#14970` `ZC-03`, `#14971` `ZC-04`, `#14972` `ZC-05`, `#14973` `ZC-06`, `#14975` `ZC-07`, `#14976` `ZC-08`).**

This reference documents the Zero-Core decomposition across `apps/psionic-code`, `@openagentsinc/agent`, `@openagentsinc/shared`, `@openagentsinc/ui`, `apps/desktop`, and `apps/web`: every built-in tool, non-kernel slash command, system-prompt section, and per-turn synthetic injection is owned by a toggleable `psionic/*` plugin.

**Target Invariant ("Bare Model Mode"):**
> If an operator opens the Plugins Control Center and disables **every** plugin, the host sends literally `[{ role: "user", content: "<prompt>" }]` to the selected model — **`0` system prompt bytes** (`system` / `instructions` omitted), **`0` tool schemas** (`tools` & `tool_choice` omitted), **`0` per-turn `<system-reminder>` / `<context-delta>` / nudge injections**, and **`0` non-kernel slash commands** — while keeping a fresh install 100% batteries-included (`defaultEnabled: true`) and preserving an unbreakable host escape hatch (`Ctrl+X P`, `Settings › Extensions`, `psi plugin enable`, and irreducible `/plugins` + `/exit`).

---

## 1. Current Gaps Blocking True Zero-Core Operation

### 1.1 Hardcoded Tools Bypassing Plugin Enablement (`40+` CLI/TUI, `25+` Engine/Desktop)
- **`ChatSession` Constructor Fallback (`apps/psionic-code/src/chat/session.ts:624-625`)**: `tools ?? createDefaultWorkspaceTools(...)` unconditionally seeds `read`, `write`, `edit`, `bash`, `glob`, `grep`, `list`, `env_info`.
- **Unconditional Extra & Subagent Tools**:
  - `apps/psionic-code/src/chat/toolSurfaceAssembler.ts:704-948`: Unconditionally attaches `todowrite`, `todoread`, `webfetch`, `websearch`, `task_create`/`update`/`get`/`list`/`stop`/`output`, `synthetic_output`, `config`, `enter_worktree`/`exit_worktree`, `get_goal`/`create_goal`/`update_goal`, `rsi_*`, `openagents_cloud`, `wallet_*`, `skill`, `skill_list`, `ask_user_question` (even without handler), `lsp`, and `list_mcp_resources`/`read_mcp_resource` (even with `0` MCP servers).
  - `apps/psionic-code/src/chat/sessionSubsystems.ts:1399-1595`: Unconditionally attaches `agent`, `team_create`, `team_delete`, `send_message`, `list_agents`, `get_delegation_policy`, `update_delegation_policy`, `workflow`, `execute_batch`, and trace-broker tools.
  - **Meta-Tool Leak (`session.ts:1785-1786`, `toolSurfaceAssembler.ts:1165-1190`)**: Injects `get_dynamic_tools`, `call_dynamic_tool`, `search_capabilities`, `select_tools`, `unload_tools`, `use_capability` whenever any data-only plugin is admitted even if `0` tool candidates exist.
  - **Existing `TC-05` Bypasses**: `session.ts:653-665` injects `containerExtraSlots` without checking `psionic/oa-containers`; `packages/agent/src/plugin/toolRegistration.ts:444` registers `read_pdf` unconditionally; `toolSurfaceAssembler.ts:509` (`createVerifySubagentTools`) bypasses parent plugin state.
- **Desktop, Worker Harness & Web Sandbox**:
  - `packages/agent/src/psionic-engine/layers/desktopPluginRuntime.ts:780`: `createDesktopBuiltInTools` unconditionally registers 15 tools (`read`, `write`, `edit`, `patch`, `list`, `glob`, `grep`, `shell`, `bash`, `todoread`, `todowrite`, `webfetch`, `websearch`, `question`, `subagent`).
  - `packages/agent/src/plugin/toolRegistration.ts:421-494`: Unconditionally registers `workspace_map`, `read_pdf`, `get_dynamic_tools`, `call_dynamic_tool`, `todowrite`, and calls `editor.update("subagent", ...)`.
  - `packages/agent/src/psionic-engine/layers/webCloudSandbox.ts:273-321`: Unconditionally registers workspace + extra tools.

### 1.2 Hardcoded System Prompts & Per-Turn Synthetic Injections
- **System Prompt Builders**:
  - `apps/psionic-code/src/chat/provider.ts:257-327` (`DEFAULT_SYSTEM_PROMPT`, `buildDefaultSystemPrompt`) & `gotchasAndHeadlessPrompt.ts:197-216` (`buildHeadlessSystemPrompt`): Hardcode coding persona, tool rules, git rules, and workspace/model headers.
  - `apps/psionic-code/src/chat/sessionSubsystems.ts:341-472` (`buildSessionSystemPrompt`): Assembles 14 sections (`<workspace_instructions>`, `<compaction_immune_gotchas>`, `<invoked_skills>`, `<verified_memory>`, `<delegation_policy>`, `<dynamic_tool_catalog>`, `<persistent_mode>`, `<goal_objective>`, `<rsi_loop>`, `<container_sandbox>`, `<agent_profile>`, `<output_style>`, coordinator prompt) — even mutating `explicitSystemPrompt: ""` in lines `374-402`!
  - `packages/agent/src/harness/systemPrompt.ts:820-934, 1109-1241`: Hardcodes `buildCompactLocalCodingSystemPrompt` and `buildHillclimbedCodingSystemPrompt`.
  - `packages/agent/src/neonProviderPlugin.ts:365-380, 444-455` + `desktopCloudAndDelegates.ts:169`: Injects fallback `buildOpenAgentsSystemNotice` specifically when `oaWorkerHarnessPlugin` is disabled!
  - `packages/agent/src/psionic-engine/layers/webCloudSandbox.ts:329-341` & `desktopPluginRuntime.ts:485-488`: Hardcode cloud runtime prompt and auto-title system prompt.
- **Per-Turn User/Assistant Injections (`22` sites)**:
  - `turnSystemOne.ts:1202-1266` & `turnLoop.ts:687-706, 2845-3000`: `@file` `<attached_file>`, `<task-notification>`, `<context_notes>`, `<system-reminder>` (`external_file_modified`, `mcp_delta`, `date_changed`, `todo_idle`), `<async-hook-results>`, `## Available skills`, `<skill>`, `<context-delta>`, `## System One Turn-1 Context Briefing` (spawns `git`/`rg`), `<capability-shortlist>`, `<session_start_hook_context>`, `<hook_context>`, `<relevant-memories>`, TTSR rules, FaithCheck, and Olmicro Layer-2 sidecars.
  - **Zero-Tool Hallucination Hazard (`turnLoop.ts:1752-1780` & `:2378-2381`)**: `userPromptRequestsDirectAction` injects *"Implement them directly now using your workspace tools..."* without checking `wireTools.length > 0`!

### 1.3 Hardcoded Slash Commands (`85` CLI/TUI + `22` Web/Desktop) & TUI Bypasses
- **`apps/psionic-code/src/contracts/command.ts:78-613` & `chat/commandRegistry.ts:882-3320`**: Hardcodes `62` unconditional + `16` capability-gated slash commands (`78` total) plus `7` bundled slash skills (`skills/bundled/index.ts:60-94`).
- **Shadow Dispatchers Bypassing `CommandRegistry`**:
  - `apps/psionic-code/src/tui/chatApp.ts:2382-2384, 2477-2479`: Hardcoded regexes intercept `/rewind`, `/undo`, `/status`, `/usage` before `session.handleInput`.
  - `apps/psionic-code/src/tui/promptQueue.ts:567-632` & `clientSession.ts:207-485`: Hardcode ~45 command names independent of active plugins.
  - `packages/shared/src/composer-slash.ts:3-145`, `composer-delegates.ts:29-48`, `packages/ui/src/ai/OAComposer.ts:1177-1498`: Hardcode `22` Web/Desktop slash commands without checking plugin state.
- **`PluginCommandSlot` Limitation (`packages/shared/src/plugin-vnext.ts:209`)**: Supports Markdown prompt templates only; programmatic modal/session commands require a Tier-3 `FirstPartySessionPluginContributor` command seam.

### 1.4 Wire Serializers, `turnMessages[0]` Indexing & Mid-Session Reload Bugs
1. **Empty `{ role: "system", content: "" }` Wire Serialization**:
   - `turnSystemOne.ts:1318-1322` unconditionally prepends `{ role: "system", content: initialTurnSystemPrompt }`.
   - `provider.ts:2755, 2846` & `providerCloud.ts:390` serialize `{ role: "system", content: "" }` onto `/v1/chat/completions` (HTTP `400` on strict gateways; wasted framing tokens on local models), and `localPsionicWireHelpers.ts:648-652` passes pre-populated empty system messages through.
2. **11 Hardcoded `turnMessages[0] === system` Index Assumptions**:
   - Omitting `{ role: "system" }` today causes `turnLoop.ts:688` (`injectBriefingIntoTurn`), `turnSystemOne.ts:527`, and `turnLoop.ts:2942` (`SessionStart`) to **overwrite `turnMessages[0]` (the user's first message!)**, breaks `turnLoop.ts:2166, 2897`, disables `compaction.ts:2999-3018` (`missing_system`), and drops the first user message in `compactionCoordinator.ts:750, 1018, 1122, 1266` (`turnMessages.slice(1)`).
   - `turnSystemOne.ts:525` uses `Boolean(input.getFrozenSystemPrompt())`, treating an intentionally frozen `""` prompt as `false` (unfrozen).
3. **Empty Prewarm/Seed & Empty `tools` Wire Bugs**:
   - `provider.ts:6476` (`seedPsionicPromptPrefix`), `provider.ts:6686` (`prewarmPsionicQwen4Prefix` — sends `"tools": []`, breaking local prefix cache!), and `LocalPsionicProviderLayer.ts:1251, 1295` fail to short-circuit when `systemPrompt === ""` and `tools === []`.
   - `desktopPluginCodecAndTools.ts:321-324` sends orphan `tool_choice` when `openAiTools.length === 0` (HTTP `400`); provider `http.request` hooks (`psionicProviderPlugin.ts`, `neonProviderPlugin.ts`, `fireworksProviderPlugin.ts`, `openAiCompatiblePlugin.ts`) do not strip `tools: []` or orphan `tool_choice`; `qwen4XmlStreamFallback.ts` attaches the `v1` XML `<tool_call>` parser even when `wireTools.length === 0`.
4. **4 Mid-Session Plugin Toggle Bugs (`session.ts`)**:
   - `getFrozenSystemPrompt()` (`session.ts:1652`) ignores `sessionEpoch`, keeping the Turn-0 coding prompt alive after plugins are disabled.
   - `onPluginsChanged` (`session.ts:847-858`) never bumps `sessionEpoch`, clears `epochPinnedSurfaceCache`, or rebuilds tools/commands.
   - `turnLoop.ts:1203` fails to re-freeze `turn0SentInlineTools` on subsequent epochs.
   - `CommandRegistry` preserves `custom`/`builtin` commands and `PluginSessionRuntime.reload()` leaves disabled mods running in `ModWorkerSupervisor`.

---

## 2. Target Architecture: Tier-3 `first-party-effect` Contributors + Unbreakable Escape Hatches

1. **Zero-Regression Tier-3 `first-party-effect` Built-In Plugins**:
   - Bundled `psionic/core-*` and `psionic/oa-*` manifests use `"trustTier": "first-party-effect"` (already cryptographically & namespace-locked to `psionic/*` in `reconciler.ts:1181-1190`), contributing typed `{ tools, promptSections, turnHooks, commands, modals }` in-process with **zero** VM/JSON serialization overhead (preserving `75ms` `bash` streaming, `Ctrl+B` promotion, `FileStateCache` Hashline anchors, `TurnSnapshotStore` undo, Seatbelt/`bwrap`, and multimodal buffers).
2. **Zero-Copy `defaultEnabled: true` Floor + One-Action `Disable All (Bare Model)`**:
   - Bundled `psionic-defaults` resolve directly from `plugins/first-party/` (`0` startup disk copies, `< 150ms` CLI cold start) with `defaultEnabled: true` on an empty `trust-ledger.json`, while `Disable All` (or per-plugin toggles) persists `scopedRules.user.disabled` (`0o600`).
3. **Permanent Non-LLM Escape Hatches (Never Lock Out the User)**:
   - **TUI**: Host keybinding `Ctrl+X P` (`global.openPluginsControlCenter`) + bare-mode footer pill (`[0 plugins · bare model — Ctrl+X P]`) + irreducible host bootloader `/plugins` (`/plugin`) and `/exit` (`/quit`, `Ctrl+C`, `Ctrl+D`), plus `Disable All` & `Reset Defaults` actions inside `PluginsControlCenter`.
   - **CLI**: `psi plugin list | enable | disable | enable --all | disable --all | reset-defaults` (executes prior to `ChatSession`).
   - **Desktop & Web**: Permanent `Settings › Extensions` navigation tab + header/composer Extensions button.

---

## 3. Complete First-Party Toggleable Plugin Decomposition

| Plugin ID | Default | Tools | Slash Commands | Prompt & Turn Injections |
|---|---|---|---|---|
| `psionic/core-persona` | ON | — | `/output-style` | Base identity/tone prompt, `<agent_profile>`, `<output_style>` |
| `psionic/core-environment` | ON | — | `/status`, `/context` | App/cwd/OS/date/model header, `date_changed` reminder |
| `psionic/core-project-instructions` | ON | — | `/init`, `/trust` | `AGENTS.md` / `.openagents/instructions.md`, `.openagents/gotchas.md`, commit/push standing-order check |
| `psionic/core-filesystem` | ON | `read`, `write`, `edit`, `patch`, `list` | `/files`, `/diff`, `/add-dir` | File tool rules, `@file` `<attached_file>`, external-file reminders, `[Psionic Read Window]` |
| `psionic/core-search` | ON | `glob`, `grep`, `workspace_map`, `search_conversations` | `/find` | Structural map & search guidance |
| `psionic/core-shell` | ON | `bash`, `shell`, `env_info` | `/terminal-setup` | Shell & git safety rules, Bare-Git Escape Guard |
| `psionic/core-lsp` | ON | `lsp` | — | Passive post-edit `<lsp_diagnostics>` |
| `psionic/core-subagents` | ON | `agent`, `subagent`, `team_create`, `team_delete`, `send_message`, `list_agents`, `enter_worktree`, `exit_worktree` | `/agents`, `/team`, `/coordinator` | Coordinator & specialist archetype prompts, `<background-result kind="subagent">` |
| `psionic/core-tasks-workflows` | ON | `todowrite`, `todoread`, `task_create`/`update`/`get`/`list`/`stop`/`output`, `ack_notification`, `workflow`, `synthetic_output` | `/todos`, `/tasks`, `/workflows` | `todo_idle` reminder, `<context_notes>` todo sync, `<task-notification>` |
| `psionic/core-coding-harness` | ON | `ask_user_question`, `question` | `/plan`, `/mode`, `/permissions`, `/bypass`, `/checkpoint`, `/checkpoints`, `/rewind`, `/compact`, `/notes` | Plan-mode reminder, `<context_notes>`, tool-gated progress nudges, ToolPulse, Edit-Ground, DepSync, FaithCheck, Olmicro sidecars |
| `psionic/core-system-one` | ON | — | `/decision` | Turn-1 workspace briefing (`turnBriefing.ts`), `<capability-shortlist>` (`Jev`) |
| `psionic/core-memory` | ON | `memory_*` | `/memory` | `<verified_memory>`, `<legacy_memory>`, `<relevant-memories>`, `.library/` recall |
| `psionic/core-skills` | ON | `skill`, `skill_list` | `/skills`, `/verify`, `/simplify`, `/debug`, `/batch`, `/loop`, `/skill-creator`, `/skill-installer` | `## Available skills` delta, `<invoked_skills>`, `$skill` expansion |
| `psionic/core-batch-router` | ON | `execute_batch`, `get_dynamic_tools`, `call_dynamic_tool`, `search_capabilities`, `select_tools`, `unload_tools`, `use_capability` | `/codemode`, `/tools` | `<dynamic_tool_catalog>` (only when `>0` deferred candidates exist) |
| `psionic/core-web` | ON | `webfetch`, `websearch`, `github_*` | — | Web fetch/search tool surface |
| `psionic/core-mcp` | ON | `list_mcp_resources`, `read_mcp_resource`, `mcp__*` | `/mcp` | Connected MCP server summary, `mcp_delta` reminder |
| `psionic/core-hooks-rules` | ON | — | `/hooks` | Hook context injections (`SessionStart`, `UserPromptSubmit`, `PostToolUse`, `Stop`), TTSR `<system-reminder>` |
| `psionic/core-session-commands` | ON | `config` | `/help`, `/clear`, `/model`, `/models`, `/effort`, `/resume`, `/sessions`, `/fork`, `/rename`, `/export`, `/log`, `/copy`, `/btw`, `/continue`, `/theme`, `/config`, `/tui`, `/color`, `/keybindings`, `/usage`, `/cost`, `/stats`, `/doctor`, `/version`, `/release-notes`, `/feedback`, `/voice`, `/plugin-studio` | `/btw` side-query prompt |
| `psionic/oa-goals-rsi` | OFF (opt-in) | `get_goal`, `create_goal`, `update_goal`, `rsi_*` | `/goal`, `/persistent`, `/rsi` | `<persistent_mode>`, `<goal_objective>`, `<rsi_loop>` |
| `psionic/oa-sovereign` (`ZC-07` `#14975`) | OFF (opt-in) | `sovereign_relay_health`, `sovereign_discover_agents`, `sovereign_consult_agent`, `sovereign_spawn_agent`, `sovereign_x402_quote` | `/sovereign`, `/spawn-agent`, `/consult-trio` | `skills/sovereign-agents/SKILL.md` |
| `psionic/oa-trace-seller` (`ZC-08` `#14976`) | OFF (opt-in, `v0.5+`) | `dave_discover`, `dave_negotiate`, `dave_sell`, `trace_seller_*`, `spark_wallet_*` | `/dave`, `/broker`, `/sell-traces`, `/trace-seller` | `skills/sell-traces/SKILL.md`, trace broker prompt |
| `psionic/oa-cloud-commerce` | ON (cloud) | `openagents_cloud`, `delegation_policy`, `wallet_*` | `/provider`, `/login`, `/logout`, `/whoami`, `/credits`, `/claim`, `/remote-control`, `/delegation`, `/wallet`, `/bench` | `<delegation_policy>` |
| `psionic/oa-{image-gen,notebooks,pdf,scheduler,containers}` | Existing (`TC-05`) | `generate_image`, `notebook_*`, `read_pdf`, `cron_*`, `sleep`, `container_logs`, `read_image`, `vnc_*` | `/cron` | Bundled domain skills (with `containerExtraSlots` & `read_pdf` bypasses closed) |

---

## 4. `TC-01` Anti-Bloat & Ratcheted LOC Outcomes

Extracting hardcoded commands, prompt builders, and tool contributors into modular `psionic/*` plugin contributors (`corePluginContributors.ts`, `corePromptContributors.ts`, `coreCommandContributors.ts`, `coreSessionCommandHandlers.ts`, `coreHarnessAndDomainCommandHandlers.ts`) retired `commandRegistry.ts` from the `>2,000` LOC allowlist completely (`3,580 -> 837` LOC) and ratcheted down `session.ts` (`3,516 -> 3,485`), `turnLoop.ts` (`3,066 -> 3,055`), `chatApp.ts` (`3,295 -> 3,290`), and `modalDispatcher.ts` (`2,625 -> 2,620`) in `scripts/ci/allowlist-tc02-files.json` and `scripts/ci/allowlist-tc03-files.json` while maintaining `< 150ms` CLI cold start.
