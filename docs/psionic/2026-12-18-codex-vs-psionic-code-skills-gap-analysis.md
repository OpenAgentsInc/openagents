# OpenAI Codex vs. Psionic Code — Skills Architecture Gap Analysis & Parity Plan

**Date:** 2026-12-18
**Baselines audited:**
- **OpenAI Codex (`openai/codex`):** `a4b1d1879f` (`codex-rs/skills/`, `codex-rs/ext/skills/`, `codex-rs/config/src/skills_config.rs`, `codex-rs/core/src/mcp_skill_dependencies.rs`, `codex-rs/guardian-context/src/trusted_skills.rs`, `codex-rs/app-server/src/skills_watcher.rs`, `codex-rs/tui/src/bottom_pane/{skill_popup,skills_toggle_view}.rs`)
- **OpenAgents (`OpenAgentsInc/openagents`):** `d9a308875f` (`apps/psionic-code/src/skills/{discovery.ts,bundled/}`, `apps/psionic-code/src/tui/modals/skillsModal.ts`, `apps/psionic-code/src/chat/{sessionSubsystems.ts,commandRegistry.ts,preferences.ts}`, `apps/psionic-code/src/runtime/settingsCascade.ts`, `packages/agent/src/mcp/harnessCollisionAndSkills.ts`)

> **Context note on `reverse-engineer-anything`:** This audit began by checking whether `openai/codex` ships or defaults a `reverse-engineer-anything` skill. It does **not** (`0` matches in Codex's tree and git history). Codex ships **7** bundled system skills embedded via `include_dir!` (`create-statusline`, `imagegen`, `match-settings-to-the-task`, `openai-docs`, `review-agent`, `skill-creator`, `skill-installer`). Local user skills placed in `~/.agents/skills/` (such as `reverse-engineer-anything`) are discovered automatically by both Codex and Psionic Code via the shared `.agents/skills` convention.

---

## 1. Executive Summary

Both OpenAI Codex and Psionic Code converge on the `SKILL.md` directory convention (YAML frontmatter + Markdown instructions + optional `scripts/`, `references/`, `assets/`), including shared discovery of `.agents/skills/` and `.codex/skills/`. However, their architectures diverge sharply in maturity and focus:

- **Where Codex is ahead:** Codex treats skills as a first-class, multi-authority, prompt-cache-aware **runtime extension** (`codex-rs/ext/skills/`). It separates catalog metadata from prompt rendering using **incremental catalog deltas** (`catalog_delta.rs`) so prompt prefixes stay cacheable across turns, enforces a **context-window-scaled metadata budget** (`2%` of context window, up to 10k tokens, with automatic description-stripping fallback), exposes **dedicated paginated model tools** (`skills.list`, `skills.read`, `skills.installations`) that also read supporting `references/`/`scripts/` files, parses **`agents/openai.yaml` sidecars** (UI metadata, `policy.allow_implicit_invocation`, `policy.products`, and **declarative MCP server dependencies with one-click install + OAuth**), supports **inline `$skill-name` / `[$skill](path)` mentions** with a fuzzy TUI popup, persists **per-skill enable/disable rules** (`[[skills.config]]`) with an interactive `/skills` toggle UI and `skills/config/write` RPC, watches skill directories for **hot reload** (`skills/changed`), walks **repo ancestor directories** up to project root markers, and integrates skills with **Guardian security trust** and **implicit invocation telemetry**.
- **Where Psionic Code is ahead:** Psionic Code leads on **execution semantics and Claude Code compatibility** — forked subagent skill execution (`context: fork` + `agent:` routing), rich frontmatter (`model`, `effort`, `paths` glob-based conditional activation, `allowed-tools`, `argument-hint`, `hooks`), trust-gated inline `!`command`` preprocessing, positional argument substitution (`$ARGUMENTS`, `$0`, `$1`, `${PSIONIC_SKILL_DIR}`), automatic post-compaction re-attachment of invoked skills, and broad cross-harness discovery (`.psionic`, `.openagents`, `.claude`, `.codex`, `.agents` in one loader).
- **Internal OpenAgents fragmentation:** `packages/agent/src/mcp/harnessCollisionAndSkills.ts` implements a separate, stripped-down 3-directory loader (`discoverUnifiedSkills` for `.agents`, `.claude`, `.opencode`) used by Desktop/Web that does not share discovery, bundled skills, frontmatter semantics, or config with `apps/psionic-code/src/skills/discovery.ts`.

---

## 2. Side-by-Side Capability Matrix

| Capability | OpenAI Codex (`a4b1d1879f`) | Psionic Code (`d9a308875f`) | Gap Severity |
| --- | --- | --- | --- |
| **Discovery roots (host)** | Repo ancestors `cwd → project_root` (`.agents/skills`), user (`~/.agents/skills`, `~/.codex/skills`), admin (`/etc/codex/skills`), plugins, bundled `.system` (`host_roots.rs`) | `cwd` only (`.psionic`, `.openagents`, `.claude`, `.codex`, `.agents`), global (`~` equivalents), plugin roots, 5 bundled skills (`discovery.ts`) | **P1** (no ancestor walk, no admin root) |
| **Remote / cloud / executor skills** | Unified multi-authority catalog (`Host`, `Executor`, `Cloud`, `Custom`) with `skill://` resource URIs & root aliasing (`catalog.rs`, `cloud_skill.rs`, `provider/`) | Local filesystem + plugin roots + in-memory bundled pack only | **P2** |
| **Catalog prompt caching** | **Delta-based world-state snapshots** (`catalog_delta.rs`): emits full list once per compaction window, then only added/updated/withdrawn deltas | Re-renders discovered skill summary directly inside static `skill` tool description string (`discovery.ts:1260`) | **P0** (cache & token budget) |
| **Metadata context budget** | `2%` of model context window (configurable `max_context_tokens` up to 10k; default 8k chars), auto-omits descriptions before dropping entries, emits explicit warning (`render.rs:23-31`) | Fixed `MAX_SKILL_DESCRIPTION_LISTING_CHARS = 8_000` (2% fallback) baked into `skill` tool description; no per-model scaling or description-strip graceful degradation | **P0** |
| **Model tool surface** | Namespaced `skills.list` (filterable + paginated), `skills.read` (`package`, `resource`, `cursor`, `source` — reads `SKILL.md` *and* supporting files), `skills.installations`; supports `ToolExposure::Deferred` (`tools/{mod,list,read,installations}.rs`) | Single `skill({ name, args? })` tool loading full `SKILL.md` only (`discovery.ts:1258`); supporting files require separate `read` calls with raw paths | **P1** |
| **User invocation syntax** | Inline `$skill-name` anywhere in prompt + linked `[$skill](path)` + structured `UserInput::Skill` + TUI `$` fuzzy popup (`mentions.rs`, `selection.rs`, `skill_popup.rs`) | Leading `/skill-name [args]` slash command + `/skills` modal invoke (`commandRegistry.ts`, `skillsModal.ts`) | **P0** |
| **Enable / disable persistence** | `[[skills.config]]` in `config.toml` matching by `path` or `name` (ordered layer override), bundled toggle `[skills.bundled]`, interactive `/skills` toggle view, `skills/config/write` RPC (`skills_config.rs`, `skills_toggle_view.rs`) | None — `skillsModal.ts` is browse/inspect/invoke only; no disabled-skills list in `preferences.ts` or `settingsCascade.ts` | **P0** |
| **Sidecar metadata (`agents/openai.yaml`)** | Full schema: `interface` (display_name, icons, brand_color, default_prompt), `policy` (`allow_implicit_invocation`, `products`), `dependencies.tools` (MCP servers) (`metadata.rs`, `loader/metadata.rs`) | Not parsed (`SKILL.md` YAML frontmatter only) | **P1** |
| **Skill MCP dependencies** | Detects missing MCP servers declared in `agents/openai.yaml` when a skill is mentioned, checks managed policy, prompts user to install, writes config, runs OAuth login, hot-reloads MCP (`mcp_skill_dependencies.rs`) | None | **P2** |
| **Hot reload & RPC protocol** | `FileWatcher` (`skills_watcher.rs`, 10s throttle) watching all roots + app-server RPCs (`skills/list`, `skills/config/write`, `skills/extraRoots/set`, `skills/changed` notification) | Synchronous `discoverSkills()` re-walk on demand; no file watcher, no daemon/ACP RPC endpoints | **P1** |
| **Bundled skills** | 7 system skills (`skill-creator`, `skill-installer`, `openai-docs`, `imagegen`, `create-statusline`, `match-settings-to-the-task`, `review-agent`) with bundled scripts/references | 5 workflow skills (`verify`, `simplify`, `debug`, `batch`, `loop`); no `skill-creator` or `skill-installer` | **P1** |
| **Forked subagent execution** | Not in `SKILL.md` (explicitly tells main agent *not* to delegate reading `SKILL.md` to subagents) | First-class `context: fork` + `agent:` subagent execution (`discovery.ts:520`, `sessionSubsystems.ts:686`) | **Psionic ahead** |
| **Frontmatter richness & templating** | `name`, `description` (plus `agents/openai.yaml` sidecar) | `model`, `effort`, `paths` (glob activation), `allowed-tools`, `argument-hint`, `disable-model-invocation`, `user-invocable`, `hooks`, `$ARGUMENTS`/`$0..$N`, `!`cmd`` preprocessing | **Psionic ahead** |
| **Compaction preservation** | Re-emits fresh bounded catalog on compaction (`catalog_delta.rs:3`) | Re-attaches recently invoked skills (`buildInvokedSkillsCompactionAttachment`, 5k/25k token cap) | **Psionic ahead** |
| **Security & trust integration** | Guardian `TrustedSkills` fragment (host-verified user-owned invoked skill paths, `trusted_skills.rs`); required skills pre-flight (`required.rs`) | Workspace trust gate for `!`cmd`` shell expansion (`discovery.ts:1165`); no policy/guardian trust attribution | **P2** |
| **Observability / telemetry** | Explicit + **implicit** invocation detection (inspects executed shell commands reading `SKILL.md` or running `scripts/`), OTEL metrics & plugin attribution (`invocation.rs`, `tools/mod.rs`) | Tracks explicit `invokedSkills` in session memory only | **P2** |

---

## 3. Detailed Gap Breakdown

### Gap 1 (P0) — Prompt Cache Stability & Context-Window-Scaled Catalog Budget

**What Codex does (`codex-rs/ext/skills/src/{render.rs,catalog_delta.rs,catalog_prompt.rs}`):**
- Computes the skill metadata budget dynamically as `2%` of the active model's context window (capped at `10,000` tokens when configured via `skills.max_context_tokens`, with an 8,000-character fallback).
- Uses a two-stage degradation curve when over budget: first strips descriptions while keeping skill names visible (`omit_descriptions = true`), and only drops entries when even names exceed budget, surfacing a clear warning (`SkillRenderReport::warning_message`).
- Uses `CatalogSnapshot` + `skills_delta_section` to keep the prompt prefix cache-stable: the full bounded catalog is emitted once per context window (resetting cleanly on compaction), and subsequent turns emit only `### Added or updated skills:` or grant-withdrawal notices when the catalog actually changes.
- Compresses repeated directory prefixes via `### Skill roots` aliases (`r0`, `r1`, …) or pathless host names (`pathless_host_skills`) to save tokens when dozens of skills are installed.

**What Psionic Code does today (`apps/psionic-code/src/skills/discovery.ts:1058-1265`):**
- Embeds the skill listing inline inside the `skill` tool's static `description` string (`Discovered skills: ${initialListing.text}.`), capped at a flat `MAX_SKILL_DESCRIPTION_LISTING_CHARS = 8_000` (with 250-char per-description truncation).
- Changing or adding a skill mutates the tool schema description directly (invalidating prompt cache prefix from tool declarations onward), and the listing is not scaled to model context window or emitted as a delta.

**Impact:** High token overhead on small-context local models (e.g. PQ4A / Qwen local sessions) and unnecessary prompt-cache invalidation whenever skills are added/toggled.

---

### Gap 2 (P0) — Persistent Per-Skill Enable/Disable Config & Interactive Toggle UI

**What Codex does (`codex-rs/config/src/skills_config.rs`, `codex-rs/tui/src/bottom_pane/skills_toggle_view.rs`, `codex-rs/app-server/`):**
- Defines `SkillsConfig` with:
  - `[[skills.config]]` rules selecting by `path` or `name` with `enabled = true | false`, resolved in ordered layer precedence (so a later name selector or session flag overrides an earlier path selector).
  - `[skills.bundled] enabled = true | false` to toggle bundled skills cleanly.
  - `include_instructions` and `max_context_tokens` knobs.
- Provides an interactive `/skills` toggle view (`SkillsToggleView`) with fuzzy search, space/enter instant toggle, and automatic persistence back to `config.toml` (plus `skills/config/write` RPC for Desktop/IDE clients).

**What Psionic Code does today (`apps/psionic-code/src/tui/modals/skillsModal.ts`, `apps/psionic-code/src/runtime/settingsCascade.ts`):**
- `/skills` opens `SkillsModal`, which supports filter, inspect (`SKILL.md` preview), and invoke (`Enter` to run `/name`), but **cannot enable or disable any skill**.
- Neither `PsionicSettings` (`settingsCascade.ts`) nor `UserPreferences` (`preferences.ts`) has a `skills` config block (e.g. `disabled`, `bundledEnabled`, `maxContextTokens`, `extraDirs`).
- Because Psionic Code scans 5 global + 5 workspace directories (`.psionic`, `.openagents`, `.claude`, `.codex`, `.agents`), users with many globally installed skills have no way to quiet noisy or conflicting skills per project or globally without deleting files.

---

### Gap 3 (P0) — Inline `$skill-name` Mentions & TUI Fuzzy Mention Popup

**What Codex does (`codex-rs/skills/src/{mentions.rs,selection.rs}`, `codex-rs/tui/src/bottom_pane/skill_popup.rs`):**
- Users can compose multiple skills anywhere inside a natural prompt using `$skill-name` or explicit path-disambiguated links `[$skill-name](skill:///abs/path/SKILL.md)`.
- Filters out common shell env vars (`$HOME`, `$PATH`, etc.) and skips quoted question blocks (`>`), resolving plain names only when unambiguous (unique across enabled skills and MCP connector slugs) and resolving linked paths deterministically.
- Typing `$` in the TUI composer opens `SkillPopup` with fuzzy matching, category tags (`[Cloud skill]`, `[plugin]`), disambiguation for duplicate names, and selection-history ranking.
- Supports structured `UserInput::Skill { name, path }` from Desktop/app-server clients so UI chips don't depend on text scraping.

**What Psionic Code does today (`apps/psionic-code/src/chat/commandRegistry.ts`, `apps/psionic-code/src/tui/autocomplete.ts`):**
- Explicit user invocation is strictly **prefix-only**: `/skill-name [args]` at column 0 of the prompt (plus `/skills` modal).
- Users cannot combine multiple skills in one prompt (e.g. `"Use $reverse-engineer-anything and $verify on ./bin/app"`) or autocomplete skills mid-sentence.

---

### Gap 4 (P1) — Dedicated `skills.list` / `skills.read` Tool Surface (Supporting Files & Pagination)

**What Codex does (`codex-rs/ext/skills/src/tools/{mod,list,read,installations}.rs`):**
- Exposes a clean namespaced tool family:
  - `skills.list(authority?, plugin?, cursor?)` — paginated (20/page), filterable by authority or plugin, response byte-budgeted (`512 KiB`).
  - `skills.read(package, resource?, cursor?, source?)` — reads `SKILL.md` when `resource` is omitted, **or reads relative supporting files** (`references/foo.md`, `scripts/bar.py`, `assets/...`) with cursor-based pagination, returning `skill_root` / `installations` metadata.
  - `skills.installations(package)` — enumerates where a skill is installed across host/executor/cloud environments.
- Supports `ToolExposure::Deferred` so skill tools don't bloat the static tool schema when deferred tool search / code mode is active.

**What Psionic Code does today (`apps/psionic-code/src/skills/discovery.ts:1258-1370`):**
- Exposes a single `skill({ name, args? })` tool that loads only `SKILL.md` in one shot (no pagination, no `resource` parameter for `references/`/`scripts/`/`assets/`, no `list` / search tool).
- Because the model must fall back to generic `read` with absolute paths for supporting resources inside `~/.agents/skills/<name>/references/...`, workspace-sandboxed or path-restricted sessions can fail to read bundled references cleanly.

---

### Gap 5 (P1) — Sidecar `agents/openai.yaml` Support & Declarative MCP Dependencies

**What Codex does (`codex-rs/skills/src/metadata.rs`, `codex-rs/ext/skills/src/loader/metadata.rs`, `codex-rs/core/src/mcp_skill_dependencies.rs`):**
- Parses optional `<skill-dir>/agents/openai.yaml` (fail-open so malformed metadata never blocks `SKILL.md`):
  - `interface`: `display_name`, `short_description`, `icon_small`, `icon_large`, `brand_color`, `default_prompt` (used by Desktop & TUI pickers).
  - `policy`: `allow_implicit_invocation` (opt a skill out of model auto-triggering while keeping explicit `$skill` invocation working) and `products` (restrict skill visibility by client surface).
  - `dependencies.tools`: declarative MCP server requirements (`type: "mcp"`, `value`, `transport`, `command`, `url`, `oauth.callback_port`).
- When a user invokes a skill whose required MCP server isn't configured, `mcp_skill_dependencies.rs` validates it against managed/attachment policy, prompts the user (`Install` / `Continue anyway`), persists the server config, runs OAuth discovery/login if needed, and hot-refreshes MCP servers in the live session.

**What Psionic Code does today:**
- Does not read `agents/openai.yaml`. (Many ecosystem skills installed from `openai/skills` or shared `.agents/skills` repos rely on `agents/openai.yaml` for `short_description`, `allow_implicit_invocation: false`, icons for Desktop, and MCP dependencies.)
- Note: Psionic Code *does* support `disable-model-invocation: true` in `SKILL.md` frontmatter, which maps cleanly onto `policy.allow_implicit_invocation: false` — unifying both gives full interoperability with both Claude Code and Codex skill ecosystems.

---

### Gap 6 (P1) — Discovery Depth, Live File Watcher & Daemon/ACP RPC Surface

**What Codex does (`codex-rs/ext/skills/src/host_roots.rs`, `codex-rs/app-server/src/skills_watcher.rs`):**
- **Upward repo ancestor walk:** Resolves `project_root` via configurable `project_root_markers` (default `.git`), then scans `.agents/skills` in every directory from `cwd` up to `project_root` (ordered root-to-cwd so nearer subdirectory skills override parent repo skills). This is critical in monorepos when launching from `apps/web/` or `packages/agent/`.
- **Admin root:** Supports machine-wide managed skills in `/etc/codex/skills` (precedence above user/system).
- **Live file watcher + push notifications:** `SkillsWatcher` watches all resolved roots recursively (10s debounce), invalidates `HostSkillsService` caches, and broadcasts `skills/changed` notifications to connected Desktop/IDE clients.
- **Typed app-server RPCs:** `skills/list`, `skills/config/write`, `skills/extraRoots/set`, `skills/changed`.

**What Psionic Code does today:**
- Only inspects `cwd` (not ancestor directories up to `.git`) for workspace skills. Launching `psionic` inside a monorepo subdirectory misses root `.agents/skills/`!
- Has no admin/managed skills directory, no filesystem watcher, and no daemon/ACP RPC methods for listing, toggling, or watching skills from OpenAgents Desktop or Web.

---

### Gap 7 (P1) — Missing Meta-Skills (`skill-creator` & `skill-installer`)

**What Codex ships (`codex-rs/skills/src/assets/samples/`):**
- Ships 7 embedded system skills, notably **`skill-creator`** (scaffolding + validation scripts `init_skill.py`, `quick_validate.py`, `generate_openai_yaml.py`) and **`skill-installer`** (listing curated skills from GitHub + installing any GitHub `owner/repo/path` skill directly into `~/.agents/skills/`).

**What Psionic Code ships (`apps/psionic-code/src/skills/bundled/index.ts`):**
- Ships 5 high-value coding workflow skills (`verify`, `simplify`, `debug`, `batch`, `loop`), which are great for daily engineering, but lacks a bundled `skill-creator` or `skill-installer` skill (or `/skills install` action) to help users author, validate, and install skills from GitHub/curated registries.

---

### Gap 8 (P2) — Governance, Security Attribution & Implicit Invocation Telemetry

**What Codex does:**
- **Required skills pre-flight (`required.rs`):** Environments or plugins can declare `required = ["..."]` skills; turn execution fails fast before inference if a required skill is missing or disabled.
- **Guardian trusted skills (`guardian-context/src/trusted_skills.rs`):** Passes host-verified, user-owned invoked skill paths into the async safety reviewer so automated approval policies can distinguish trusted user skills from untrusted repo content.
- **Implicit invocation detection (`ext/skills/src/invocation.rs`):** Inspects executed shell commands to detect when the model reads a `SKILL.md` or runs `<skill-dir>/scripts/*` without going through explicit `$skill` syntax, emitting structured OTEL `skill_invocation` events (`Explicit` vs. `Implicit`, `scope`, `plugin_id`).

**What Psionic Code does today:**
- Tracks explicit `skill` tool and `/skill` slash invocations in `SessionSubsystems.invokedSkills` (used for compaction re-attachment), and gates `!`cmd`` expansion on workspace trust, but has no required-skills gate, no trust attribution to permission/approval hooks, and no implicit invocation detection/metrics.

---

### Gap 9 (P1) — Monorepo Fragmentation (`apps/psionic-code` vs. `packages/agent`)

**Current state in OpenAgents:**
- `apps/psionic-code/src/skills/discovery.ts` (1,687 lines) is the rich skill runtime (5 dir conventions, frontmatter, bundled pack, forked execution, compaction re-attachment, trust-gated `!`cmd``).
- `packages/agent/src/mcp/harnessCollisionAndSkills.ts` implements a **separate** `discoverUnifiedSkills()` scanning only `.agents/skills`, `.claude/skills`, `.opencode/skills`, missing `.codex/skills`, `.openagents/skills`, `.psionic/skills`, bundled skills, `agents/openai.yaml`, and enable/disable rules.
- Consolidating skill discovery, metadata parsing, enablement rules, and catalog budgeting into a shared module in `@openagentsinc/agent` (consumed by Psionic Code, Desktop, and Web) eliminates drift and unlocks Desktop/Web skill pickers (`interface.icon_*`, `brand_color`, toggle UI, `skills/list` RPC) from one source of truth.

---

## 4. Psionic Code Strengths to Preserve (Do Not Regress)

Any parity work adopting Codex patterns **must preserve** these capabilities where Psionic Code already leads:
1. **Forked subagent skill execution** (`context: fork`, `agent:` routing, isolated context window).
2. **Claude Code frontmatter compatibility** (`model`, `effort`, `paths` glob conditional activation, `allowed-tools`, `argument-hint`, `disable-model-invocation`, `user-invocable`, `hooks`).
3. **Inline dynamic preprocessing** (`!`command`` with workspace-trust gating + `$ARGUMENTS` / `$0..$N` / `${PSIONIC_SKILL_DIR}` / `${CLAUDE_SKILL_DIR}` interpolation).
4. **Post-compaction re-attachment** of recently invoked skills (`buildInvokedSkillsCompactionAttachment` with per-skill and total token caps).
5. **Cross-harness 5-directory discovery** (`.psionic`, `.openagents`, `.claude`, `.codex`, `.agents`) + deterministic precedence (`workspace > global > plugin > bundled`).

---

## 5. Phased Parity Roadmap

### Phase 0 (P0) — Cache-Stable Catalog, Budget Control, Toggle Config & `$skill` Mentions
*Highest user-visible & token-efficiency impact; self-contained in `apps/psionic-code/` + `packages/agent/`.*

1. **Skill enable/disable config in `settingsCascade.ts` (`skills` block):**
   - Schema:
     ```ts
     skills?: {
       readonly bundled?: { readonly enabled?: boolean }
       readonly maxContextTokens?: number
       readonly extraDirs?: ReadonlyArray<string>
       readonly rules?: ReadonlyArray<{
         readonly name?: string
         readonly path?: string
         readonly enabled: boolean
       }>
     }
     ```
   - Resolve `rules` in cascade layer order (`user < project < local < cliFlags < managed`) so local/session rules override user defaults cleanly.
2. **Interactive toggle in `SkillsModal` (`/skills`):**
   - Add `Space` (or `t`) to toggle enable/disable per skill, show `[on]` / `[off]` indicator, persist atomically via `settingsCascade` (using existing `atomicWriteFileWithBackup` + lockfile), and add a filter toggle for enabled/disabled/all.
3. **Context-window-scaled budget + cache-stable catalog emission:**
   - Move the dynamic discovered-skills list **out** of the static `skill` tool description string and into a dedicated catalog prompt block with `2%` context-window budget (capped at 10k tokens, configurable via `skills.maxContextTokens`).
   - Implement two-stage overflow degradation (strip descriptions first → omit entries with explicit warning) and snapshot-based delta emission between compactions (`CatalogSnapshot` per session) so prompt prefixes stay cache-hit across turns.
4. **Inline `$skill-name` mentions + TUI `$` autocomplete popup:**
   - Add a `mentions.ts` parser supporting `$skill-name` and `[$skill-name](skill:///path/SKILL.md)` anywhere in a user prompt (ignoring env-var names like `$PATH`/`$HOME` and fenced code blocks / quoted lines).
   - Wire `$` trigger into `apps/psionic-code/src/tui/autocomplete.ts` with fuzzy matching, source badge, and selection-history boost.
   - Resolve multiple mentioned skills per turn into deterministic injected skill blocks (or forked runs if `context: fork`).

### Phase 1 (P1) — Monorepo Ancestor Walk, `agents/openai.yaml`, Paginated Resource Reads & Shared Package
1. **Upward repo ancestor walk:**
   - Resolve git/project root from `cwd` (`projectRootMarkers`, default `[".git"]`) and walk `projectRoot → cwd` (so deeper subdirectory skills override repo-root skills). Add optional managed/admin root (`/etc/openagents/skills` or managed policy `extraDirs`).
2. **Shared `@openagentsinc/agent` skills module:**
   - Extract discovery, frontmatter + `agents/openai.yaml` parsing, enablement resolution, and catalog budgeting out of `apps/psionic-code/src/skills/discovery.ts` into `packages/agent/src/skills/`, and retire the divergent `discoverUnifiedSkills()` in `packages/agent/src/mcp/harnessCollisionAndSkills.ts`.
3. **Sidecar `agents/openai.yaml` parser (fail-open):**
   - Parse `interface` (`display_name`, `short_description`, `icon_small`, `icon_large`, `brand_color`, `default_prompt`), `policy` (`allow_implicit_invocation`, `products`), and `dependencies.tools`.
   - Map `policy.allow_implicit_invocation === false` onto the existing `disableModelInvocation` behavior.
4. **Resource-aware `skill` tool (or `skills.list` / `skills.read`):**
   - Extend the `skill` tool (or add `skill_read_resource` / optional `resource?: string`, `cursor?: string` parameters) so the model can read `references/*`, `scripts/*`, and `assets/*` safely inside any skill directory—including global/bundled skills—with pagination and response byte caps, without needing unrestricted filesystem `read` access outside the workspace.
5. **File watcher & Daemon/ACP RPCs:**
   - Add debounced `fs.watch` on active skill roots in the Psionic Code daemon / `PsionicEngine`, invalidating discovery cache and emitting `skills/changed` events alongside `skills/list` and `skills/config/write` RPCs for Desktop & Web UI.
6. **Bundled `skill-creator` & `skill-installer` skills:**
   - Add lightweight bundled `skill-creator` (scaffolding + frontmatter/`openai.yaml` validator) and `skill-installer` (install from GitHub `owner/repo/path` into `~/.agents/skills/` or `.agents/skills/`).

### Phase 2 (P2) — Declarative MCP Dependencies, Required Skills & Trust/Telemetry
1. **Skill MCP dependency onboarding:**
   - When an explicitly mentioned skill declares `dependencies.tools` of type `mcp` missing from active MCP config, prompt via `ask_user_question` (`Install` / `Continue anyway`), validate against managed policy, persist to settings, and hot-connect the MCP server.
2. **Required skills pre-flight & trust attribution:**
   - Support `skills.required` in project/managed policy (fail fast if missing/disabled).
   - Tag permission/approval hooks with the active trusted user-owned skill path when a tool call originates under an invoked skill.
3. **Implicit invocation telemetry:**
   - Detect when `read` or `bash` accesses a discovered skill's `SKILL.md` or `scripts/` directory so session analytics and post-compaction re-attachment capture both explicit and implicit skill usage.

---

## 6. Verification Plan for Implementation PRs

Every phase above should land with:
- **Unit + Tear PBT/DST tests:**
  - `mentions.ts` property tests (arbitrary text, env vars, code fences, duplicate skill names, symlink/discovery-path aliases).
  - `catalogDelta` deterministic tests verifying zero re-emission on unchanged turns, clean reset after compaction, and exact budget compliance under 2% context scaling + description-strip fallback.
  - `skillsConfig` cascade precedence tests (`user < project < local < cliFlags < managed`) and Tear `DbGates` atomic persistence tests.
- **End-to-end verification:**
  - Real TUI session (`psionic`): type `$` in composer → fuzzy select skill → verify multi-skill prompt injection; open `/skills` → press `Space` to disable → restart session → confirm skill stays disabled and absent from model catalog; launch `psionic` from a nested subdirectory (`apps/web/`) → confirm root `.agents/skills/` are discovered.
  - Real Desktop/Web check once Phase 1 unifies `packages/agent/src/skills/` and exposes `skills/list` + `skills/config/write`.
