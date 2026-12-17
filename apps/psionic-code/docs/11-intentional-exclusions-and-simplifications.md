# 11 — Intentional Exclusions & Architecture Simplifications

**Status:** Locked Product Policy (`2026-12-16`)  
**Tracking Issues:** Epic `#14794` · Child Issues `#14790`, `#14791`, `#14792`, `#14793`  
**Related Monolith Decomposition:** `#14778` (`chatApp.ts` / `toolRenderers.ts`), `#14779` (`session.ts` / `headless.ts` / `cli.ts`)

> [!IMPORTANT]
> **Mandatory Rule for Future Parity & Gap Analyses (Claude Code vs. Psionic Code):**
> Every feature listed in this document is **intentionally excluded** from Psionic Code by product decision. Future parity audits (extending [07-round-2-parity-gap-analysis.md](07-round-2-parity-gap-analysis.md), [10-v02-rc-parity-gap-analysis.md](10-v02-rc-parity-gap-analysis.md), or Claude Code book crosswalks) **MUST** classify these rows as **`Intentional-Exclusion`** (excluded from the actionable gap denominator alongside `Optional-Skip`) and **MUST NOT** file issues, flag them as regressions/missing parity, or re-implement them unless this policy is explicitly reversed by the owner.

---

## 1. Summary of Intentionally Removed Surfaces

Psionic Code prioritizes a fast, lean, reliable terminal coding agent over sprawling secondary UIs and redundant abstraction layers. The following **9 feature surfaces** (~19,650+ LOC of standalone source & tests plus cross-cutting hub glue in `chatApp.ts`, `session.ts`, `commandRegistry.ts`, and `cli.ts`) are permanently removed from `apps/psionic-code/`:

| # | Removed Feature Surface | Removed Slash Command(s) | Removed CLI / Env / Config Surfaces | Tracking Issue |
| ---: | :--- | :--- | :--- | :---: |
| **1** | **Voice Push-to-Talk Dictation** | `/voice` | Hold-spacebar capture, `PSIONIC_TRANSCRIBE_URL`, voice HUD | `#14790` |
| **2** | **Vim Modal Editing** | `/vim` | `editorMode` preference / `ConfigModal` / `config` tool / `statusLine` `vim` field | `#14790` |
| **3** | **Plugin & Marketplace System** | `/plugin` (`/plugins`), `/reload-plugins` | `psionic-code plugin ...` CLI subcommand, `--plugin-dir`, marketplace registry | `#14791` |
| **4** | **IDE Companion Lockfile Bridge** | `/ide` | `--ide` CLI flag, `.openagents/ide/*.lock` & `.claude/ide/*.lock` WS/SSE client | `#14792` |
| **5** | **Host OS Shell Sandbox Toggle & UI** | `/sandbox` | `hostShellSandboxEnabled`, `dangerouslyDisableSandbox`, `PSIONIC_SANDBOX`, `autoAllowBashIfSandboxed` | `#14792` |
| **6** | **Decoder Harness Client Knob** | `/harness` | `--harness` CLI flag, `decoderHarness` preference / `ConfigModal` / HUD / wire override | `#14793` |
| **7** | **Built-In Code Review Prompt** | `/review` | Built-in `review` prompt command *(users can still define custom `.md` commands/skills)* | `#14793` |
| **8** | **Built-In Security Review Prompt** | `/security-review` | Built-in `security-review` prompt command *(users can still define custom `.md` commands/skills)* | `#14793` |
| **9** | **Bundled Workflow-Authoring Skill** | `/workflow-authoring` | `WORKFLOW_AUTHORING_SKILL_*` bundled skill injection | `#14793` |

---

## 2. Parity-Matrix Reclassification Ledger (for `07` & `10` Audits)

When computing parity scorecards in future gap analyses against Claude Code (`~/work/cc` or `~/work/cc/book/`), mark all of the following Slice IDs as **`Intentional-Exclusion`**:

| Removed Surface | Affected Slice IDs (`07` / `10`) | Why Excluded |
| :--- | :--- | :--- |
| **Voice Dictation (`/voice`)** | `S2-41`, `S2-42`, `S2-43`, `S2-44`, `S5-C101` | Audio capture, hold-spacebar warmup hacks, and streaming STT add heavy platform fragility outside core terminal coding. |
| **Vim Mode (`/vim`)** | `S1-43`, `S2-27`, `S2-28`, `S2-29`, `S2-30`, `S2-31`, `S2-32`, `S2-33`, `S2-34`, `S2-35`, `S2-36`, `S2-37`, `S5-C100` | Single standard readline/OpenTUI composer + `$EDITOR` (`Ctrl+G`) avoids maintaining a 2,500+ LOC Vim emulator and dual undo/keymap interception inside `chatApp.ts`. |
| **Plugin & Marketplace System (`/plugin`, `/reload-plugins`)** | `S4-13`, `S5-C065`, `S5-C070`, `S5-F02`, `S5-F62`, `S6-45` | Direct project/user discovery for skills, agents, hooks, MCP servers, LSP servers, and output styles is simpler and avoids a 7-way plugin merge & marketplace layer. |
| **IDE Companion Bridge (`/ide`, `--ide`)** | `S4-27`, `S5-C042`, `S5-F67`, `S6-42`, `S6-43`, `S6-44` | Editor/Desktop integration goes through the canonical stdio **ACP server (`psionic-code acp`)**, not a second editor-specific lockfile WebSocket/SSE bridge. |
| **Host OS Shell Sandbox (`/sandbox`)** | `S4-26`, `S5-C079`, plus sandbox-toggle clauses of `S6-01` & `S5-F98` (`PSIONIC_SANDBOX`) | Locked v0.2 policy already runs `bash` unsandboxed with full local + network access ([08-v02-local-only-audit.md](08-v02-local-only-audit.md)); keeping a Seatbelt/`bwrap` UI toggle, `dangerouslyDisableSandbox` approval special-cases, and receipt plumbing adds complexity with zero default usage. |
| **Decoder Harness Knob (`/harness`, `--harness`)** | `S5-C122`, plus `--harness` in `S5-F84` | Local `psionic-qwen4-serve` owns its optimal decoder profile server-side; client-side `--harness` / `/harness` prop-drilling across 14 files is unnecessary surface area. |
| **Built-In `/review` & `/security-review`** | `S5-C076`, `S5-C080` | Prompt-only review workflows belong in user/repo `.md` commands or skills rather than hardcoded built-in slash commands. |
| **Bundled `/workflow-authoring` Skill** | Workflow-authoring bundled skill (`authoringSkill.ts`) | Removes special-case bundled skill registration outside `src/skills/bundled/` while keeping `/workflows` and the `workflow` tool runtime intact. |

---

## 3. Explicit Preservation Boundaries (Do NOT Delete)

To avoid accidental over-deletion during cleanup or future refactors, keep all of the following intact:

1. **ACP Server (`src/modes/acp.ts`, `psionic-code acp`):** Removing `/ide` removes ONLY the lockfile WS/SSE IDE-client bridge (`src/ide/*`), NOT Psionic Code's bidirectional ACP server over `@openagentsinc/effect-acp`.
2. **Shared `packages/agent/src/sandbox/*`:** Removing `/sandbox` applies strictly to `apps/psionic-code/`. `packages/agent/src/sandbox/hostShellSandbox.ts` and `shellOutputWatchdog.ts` are shared with `packages/agent`, `apps/desktop`, and `apps/web` and must remain untouched.
3. **Disposable Visual-Review Script (`apps/psionic-code/scripts/sandbox-session.sh`):** This script spins up a throwaway `/tmp` git workspace for TUI visual reviews; it is unrelated to the `/sandbox` OS shell sandbox feature.
4. **Shared Agent Engine Harness (`@openagentsinc/agent/harness/*`):** Removing `/harness` (`decoderHarness`) does NOT touch `loopBreaker`, `prefixStability`, `compactionBuilder`, `editGrounding`, `subagentArchetypes`, or other core agent-engine guards.
5. **Workflow Engine (`src/workflows/{runner,journal}.ts`, `src/tools/workflowTool.ts`, `/workflows`):** Removing `/workflow-authoring` deletes ONLY `src/workflows/authoringSkill.ts` and its skill registration, NOT the replayable workflow runtime.
6. **Standalone Extensibility Surfaces:** Removing `/plugin` & `/reload-plugins` preserves standalone `/skills` (user/project + remaining 5 bundled skills), `/agents` (built-in + custom `.md` profiles), `/hooks`, `/mcp`, `lsp` (in-process TS/Coax + stdio LSP), and `/output-style`.
7. **Shell AST & Permission Engine (`src/contracts/permission.ts`):** Removing `/sandbox` removes `dangerouslyDisableSandbox` special-casing only — compound shell AST parsing, permission modes, and protected-path safety checks remain in full force.

---

## 4. Exact File Deletion & Hub Simplification Inventory

### Standalone Source & Test Files to Delete (~19,652 LOC)

| Issue | Standalone Source Files | Standalone Test Files |
| :---: | :--- | :--- |
| **`#14790`** | `src/voice/{audioCapture,pushToTalk,streamStt,waveformHud}.ts` (4,086 LOC)<br>`src/tui/vim.ts` (2,556 LOC) | `tests/w3e-voice.test.ts` (882 LOC)<br>`tests/tear-vim-pill-invariants.test.ts` (320 LOC) |
| **`#14791`** | `src/plugins/{index,schema,loader,marketplace}.ts` (3,145 LOC)<br>`src/modes/pluginCli.ts` (748 LOC)<br>`src/tui/modals/pluginsModal.ts` (849 LOC) | Prune plugin sections from `tests/extensibility-p3.test.ts`, `tests/w3c-onboarding-and-plugins.test.ts`, `tests/w1i-lsp-stdio-and-plugins.test.ts`, `tests/w3d-management-modals.test.ts`, etc. |
| **`#14792`** | `src/ide/{ideAttachments,ideBridgeClient,lockfileDiscovery}.ts` (3,449 LOC)<br>`src/tui/idePickerModal.ts` (682 LOC)<br>`src/tui/modals/sandboxModal.ts` (523 LOC) | `tests/w3f-{ide-attachments,ide-bridge-client,ide-picker-modal,lockfile-discovery}.test.ts` (1,478 LOC)<br>`tests/sandbox-p1.test.ts` (766 LOC) |
| **`#14793`** | `src/workflows/authoringSkill.ts` (168 LOC) | Prune `/harness`, `/review`, `/security-review`, and `/workflow-authoring` assertions across existing suites |

### Structural Refactors Unlocked

1. **Single Composer Input Path (`#14790`):** Eliminates Vim key interception, DECSCUSR cursor-shape flipping, dual undo stacks, and hold-spacebar warmup-space routing from `src/tui/chatApp.ts`, simplifying keyboard dispatch and shrinking `chatApp.ts` before `#14778`.
2. **Direct Extension Loaders (`#14791`):** Removes the 7-way plugin-merge layer and `reloadPlugins()` atomic hot-swap from `session.ts`, `skills/discovery.ts`, `agents/customProfiles.ts`, `hooks/*`, `mcp/client.ts`, `tools/lspTools.ts`, `outputStyles/loader.ts`, and `policy/managedPolicy.ts`, leaving straightforward user/project config discovery.
3. **Single Full-Access `bash` & Permission Path (`#14792`):** Strips `hostShellSandboxEnabled`, `sandboxConfig`, `dangerouslyDisableSandbox`, sandbox receipt auditing, and `IdeContextTracker` WS/SSE lifecycle from `session.ts`, `permissions.ts`, `approvalPanel.ts`, and `chatApp.ts` ahead of `#14778` & `#14779`.
4. **Zero `decoderHarness` Prop-Drilling & Uniform Bundled Skills (`#14793`):** Removes `DecoderHarnessProfile` threading across 14 files (`cli → settingsCascade → preferences → ChatSession → subagent → provider → transcript/ATIF → ConfigModal/HUD`) and makes `src/skills/discovery.ts` source all bundled skills uniformly from `src/skills/bundled/`.

---

## 5. Execution Order

Execute `#14790`, `#14791`, `#14792`, and `#14793` **before** executing the monolith decomposition issues (`#14778` and `#14779`) so that thousands of lines of excluded hub glue are deleted first rather than migrated into new modules. After all four issues land, Psionic Code's live default `v0.2` built-in slash command surface drops cleanly from **66 → 56** commands (plus **5** bundled skills: `/batch`, `/debug`, `/loop`, `/simplify`, `/verify`).
