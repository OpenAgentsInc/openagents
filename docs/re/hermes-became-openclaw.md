# "Hermes Has Officially Become OpenClaw": A Forensic Codebase Audit of Evolution, Convergence, and Harness Complexity

**Date:** 2026-12-20  
**Triggering Assertion:** Radic Davydov (`@RadicDavydov`, CEO of unpack.me / ReliableSite / Boot Hardware / System Data Centers), X post [`2134653295905911253`](https://x.com/RadicDavydov/status/2134653295905911253) (Dec 20, 2026):
> *"Okay, I'm probably going to be the first one to say it. Hermes has officially become OpenClaw. It started off as being simple, fast, then token-efficient. Now it just has a million features, 99% of which I don't use. And the 1% that I do are bloated, overcomplicated, and even the AI has a lot of trouble driving and configuring the harness now. I think it's time to start slowly retiring my Hermes instances."*

**Method:** Direct static inspection of both live repositories (`NousResearch/hermes-agent` across 14 historical milestones from `2025-11-22` to `HEAD`, and `openclaw/openclaw` across 8 milestones from `v2026.1.10` to `HEAD`) plus open upstream GitHub issues in `NousResearch/hermes-agent`. Zero target code was executed; no local user state (`~/.hermes` or `~/.openclaw`) was touched.

---

## Target Identity & Verified Baselines

| Field | Hermes Agent (`NousResearch/hermes-agent`) | OpenClaw (`openclaw/openclaw`) |
| --- | --- | --- |
| **Analyzed `HEAD` Commit** | `ba047d225c0099c1d2bb1c86cdf66447df9d6fbb` | `68677a6a7789739ff617cd5920a7554e082b13e2` |
| **`HEAD` Timestamp** | `2026-12-21 00:32:06 +0530` (`2026-12-20` UTC) | `2026-12-20 12:57:55 -0600` (`PR #228936`) |
| **Latest Release / Version** | Tag `v1.0.8` (`23d9d59566e3`, `pyproject.toml` `1.0.6`) | `v2026.12.18-beta.2` (`package.json` `2026.12.15`) |
| **Repository Created** | `2025-07-22` (`274,816` stars · `1.84 GB` disk) | `2025-11-24` (`396,527` stars · `23.64 GB` disk) |
| **Tracked Files (`HEAD`)** | **`32,541`** (`14,393` `.py`, `7,796` `.ts`/`.tsx`) | **`70,005`** (`56,824` `.ts`/`.tsx`, `3,055` `.swift`/`.kt`) |
| **Text LOC (`HEAD`)** | **`6,269,398`** (`3.49M` `.py`, `1.77M` `.ts`/`.tsx`) | **`15,889,721`** (`12.90M` `.ts`/`.tsx`, `959K` Swift/Kt) |
| **Documentation Footprint** | `445` EN files · **`9.38 MB` (`~2.35M` tokens)** | `1,327` files · **`33.78 MB` (`~8.45M` tokens)** |
| **CLI Surface** | **`196`** unique `add_parser()` subcommands | **`255`** unique `.command()` subcommands |
| **Gateway RPC Surface** | **`272`** OpenRPC methods (`gateway-contract.openrpc.json`) | **`415`** Gateway RPC methods (`src/gateway/server-methods/`) |
| **Config Schema Surface** | `2,522`-line `cli-config.yaml.example` (`_config_version: 60`, `28` migration files, `117` `*config*` files) | `1,401` non-test TS files in `src/config/` (`237,527` LOC, `58` root keys in `z.strictObject`, `188` extension schemas) |

---

## 1. Executive Verdict

**The assertion is structurally accurate — with one sharp architectural nuance.**

In **March 2026** (`v2026.3.12`), when infrastructure operators adopted Hermes as the lean antithesis of OpenClaw, **Hermes was `819` files — literally `10x` smaller than OpenClaw (`8,179` files)** — with a `721`-line example config, `17` Python dependencies, `25` CLI files, and no daemon/Electron/package-manager stack. By **December 20, 2026** (`v1.0.8+`), Hermes has grown **`40x` in files (`32,541` files / `6.27M` LOC)** — making it **`4x` larger than OpenClaw was when users fled OpenClaw in March 2026**, and roughly matching OpenClaw's **August–September 2026** footprint (`40,723` files).

More importantly, the convergence is **not just size — it is topological**:
1. **Identical Platform Shape:** Both repositories converged on the exact same "personal AI OS" topology — a single-writer multi-channel gateway daemon, `20+` messaging platforms, Electron/native desktop + web dashboard + mobile/installer + TUI + ACP, `SOUL.md`/`USER.md`/`MEMORY.md`/`AGENTS.md` workspace files, skill marketplaces, cron/heartbeat schedulers, voice/TTS/STT/WebRTC, browser CDP automation, multi-agent rooms, and bidirectional importers (`hermes import-agent openclaw` and OpenClaw's `extensions/migrate-hermes/`).
2. **Every Clause of Davydov's Post Maps to Concrete Code:**
   - **"A million features, 99% of which I don't use"** → `apps/desktop` (`1.60M` LOC Electron), `3,242` `plugin-catalog/` manifests, `1,071` bundled+optional skill files, `56` optional dependency groups, `35` locale files (`102K` LOC), animated terminal/desktop pet mascots (`hermes pets` / `petdex.md` pulling Pillow into core deps), TUI widget apps, desktop UI plugins, Bot Mode rooms, Kanban, WebRTC voice, and NVIDIA NeMo Relay.
   - **"Simple, fast, then token-efficient" → regressed on stock defaults** → Hermes's own self-help skill (`SKILL.md:148–155`) now polls **`90` seconds** waiting for the `❯` prompt because *"a first start can take far longer than a few seconds"*. On a stock `cli.claude` / `cli.gpt` session, **Turn-1 baseline overhead is `12,794`–`14,066` tokens** (`10,323`–`10,403` tokens of `tools[]` alone) *before* `MEMORY.md`, `USER.md`, `SOUL.md`, `AGENTS.md`, or the first user message — and **`82.6%` of those tool-schema bytes are non-coding / meta-harness / browser / connector / skill / delegation overhead** sent even on **`cron.claude` (`12,588` baseline tokens)**. On top of that, **three background LLM consumers are enabled by default**: `auxiliary.background_review.enabled: True` (replaying the full conversation up to `16` iterations post-turn), `approvals.mode: "smart"` (auxiliary LLM shell risk judge), and `compression.threshold: 0.50` (LLM summarization at 50% context).
   - **"The 1% that I do are bloated, overcomplicated"** → Running headless/CLI/gateway instances now routes through a single-writer `hermes-gateway-v1` JSON-RPC authority (`gateway.lock` `flock`, `runtime_epoch` CAS fence, `session_admissions` crash-to-`unknown` quarantine), a `22K`-LOC custom generational Python `3.14` environment manager (`pm/`), `SCHEMA_VERSION = 35` SQLite with forward-compat refusal (`IncompatibleSavedState`), and `1,035` Python files (`408.6K` LOC) in `hermes_cli/`.
   - **"Even the AI has a lot of trouble driving and configuring the harness now"** → **This is the sharpest, most verifiable diagnosis in the post.** Hermes underwent **`60` config schema versions** (`_config_version: 60`), split configuration across **`10` distinct stores with conflicting precedence** (`config.yaml` vs `.env` vs `auth.json` vs keychain/Bitwarden/1Password vs `profiles/<name>/` vs `state.db` `gateway.local_policy.v1:*` vs `cron/jobs.json` vs `relay-plugins.toml` vs `SOUL/MEMORY/USER/AGENTS.md` vs `plugin-catalog/`), ripped major built-ins out of core (`left_core_migration/rows.py`), and had to add a **system-prompt warning** (`cli.claude.txt` ¶2) telling the model to load a **`23`-file, `147.4 KB` (`~36,857`-token)** `hermes-agent` self-configuration skill — which itself tells the AI to fetch `https://hermesagent.com/docs/llms.txt` over the internet because the skill cannot fit the product. **Crucially, OpenClaw hit this exact same wall** and responded by stripping `config.patch`/`config.apply` from `gateway-tool.ts` and building a dedicated **`158`-file `src/system-agent/`** behind `openclaw-delegate-tool.ts` just so normal agents would stop mangling `openclaw.json`. Hermes crossed the same complexity cliff **without** an equivalent structured config tool or system-config agent.

3. **The Fair Nuance (Where Hermes Is *Not* Simply Sloppy OpenClaw):**  
   Hermes's maintainers did *not* ignore engineering discipline. Unlike early monoliths, `v1.0.x` enforces strict CI code-health AST ratchets (`<=2,000` LOC/file, shrinking `run_agent.py` from `14,648` to `1,635` lines), deterministic CI prompt-surface diffs (`scripts/ci/prompt_surface.py`), sophisticated KV-cache preservation (`PromptCacheClock`, byte-stable prompts, cache-parity `background_review.py` dispatch-time whitelists), and protocol-isolated SQLite persistence. The tragedy captured by Davydov's post is **not poor code hygiene — it is product-scope capture**: once a harness accepts the OpenClaw mandate ("every platform, every surface, every persona, every plugin, every user tier"), **even disciplined engineering produces an OpenClaw-class operational burden for the operator who only wanted a fast, minimal, scriptable agent loop.**

---

## 2. Quantitative Evolution: How Hermes Caught Up to OpenClaw

### 2.1 Hermes Agent Growth Curve (`2025-11-22` → `2026-12-20`)

Every milestone below was measured directly from `git ls-tree` and `git show` on `NousResearch/hermes-agent`:

| Milestone | Date | Tracked Files | `.py` Files | `.ts`/`.tsx` | `pyproject.toml` | `cli-config.yaml.example` | `tools/*.py` | Platform `.py` | `hermes_cli/*.py` | `run_agent.py` | Major Scope Inflection |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `30ca282594` | `2025-11-22` | `31` | `19` | `0` | `28`L (`5` deps) | `0`L (`0` keys) | `7` | `0` | `0` | `771`L | Minimal Python agent + simple terminal |
| `c360da4f35` | `2026-01-31` | `243` | `27` | `0` | `45`L (`15` deps) | `188`L (`5` keys) | `9` | `0` | `0` | `1,621`L | *"Add a claude code-like CLI"* + `182` skill files |
| `f14ff3e041` | `2026-02-27` | `448` | `180` | `0` | `75`L (`17` deps) | `475`L (`14` keys) | `40` | `5` | `18` | `2,753`L | First gateway + `cron/` + login-shell CLI |
| **`v2026.3.12`** (`v0.2.0`) | `2026-03-12` | **`819`** | `336` | `2` | `87`L (`17` deps) | `721`L (`14` keys) | `45` | `8` | `25` | `4,787`L | **The "simple, fast" baseline** (7 chat platforms, MCP, ACP, 1st `*claw*` migration files) |
| `v2026.4.3` (`v0.7.0`) | `2026-04-03` | `1,321` | `676` | `3` | — | — | — | — | — | — | Pluggable memory, credential pools, Camofox |
| `v2026.5.7` (`v0.13.0`) | `2026-05-07` | `3,143` | `1,485` | `372` | `169`L | `1,057`L (`17` keys) | `90` | `41` | `68` | **`14,648`L** | **Inflection 1:** Ink TUI (`ui-tui/`), Kanban, 20th platform, peak `run_agent.py` monolith |
| `v2026.6.5` (`v0.16.0`) | `2026-06-05` | `4,717` | `2,082` | `773` | — | — | — | — | — | — | **Inflection 2:** Electron Desktop (`apps/desktop`), web admin panel |
| `v2026.7.1` (`v0.18.0`) | `2026-07-01` | `5,938` | `2,756` | `1,169` | — | — | — | — | — | — | Mixture-of-Agents, `/learn`, scale-to-zero gateway |
| `v2026.8.3` (`v0.20.0`) | `2026-08-03` | `8,436` | `3,809` | `1,979` | `439`L | `1,688`L (`21` keys) | `129` | `92` | `258` | `7,966`L | **Inflection 3:** Streaming voice + wake words, A2A v1.0, desktop wave (`~1,400` PRs in 1 release) |
| `v2026.9.24` (`v0.21.5`) | `2026-09-24` | `15,075` | `7,059` | `3,661` | — | — | — | — | — | — | `plugin-catalog/` (`294`), `tui_gateway/` (`98`) |
| `v0.21.6` | `2026-10-08` | `17,912` | `8,355` | `4,399` | `932`L | `2,329`L (`28` keys) | `347` | `138` | `672` | `1,550`L | **Inflection 4:** `pm/` custom Python package manager, `run_agent.py` decomposed into mixins |
| `v0.23.6` | `2026-12-01` | `28,401` | `13,263` | `5,861` | — | — | — | — | — | — | `persistence/` (`170`), `plugin-catalog/` (`2,789`), single-writer gateway |
| `v1.0.0` | `2026-12-08` | `30,376` | `13,545` | `7,128` | `822`L | `2,470`L (`27` keys) | `276` | `271` | `969` | `1,627`L | SemVer 1.0, `apps/` `6,671` files |
| **`HEAD`** (`ba047d22`) | `2026-12-20` | **`32,541`** | **`14,393`** | **`7,796`** | **`824`L (`50` core + `56` opt groups)** | **`2,522`L (`27` active / `742` key lines, v60)** | **`296`** | **`283`** | **`1,035`** | `1,635`L (`+576` `agent/`) | **`6.27M` LOC**, `14,073` test files, `3,242` catalog manifests, Hermes Cloud transfer |

### 2.2 Parallel Trajectory: Hermes vs. OpenClaw Across 2026

| Date Window | OpenClaw Tracked Files | Hermes Tracked Files | OpenClaw : Hermes Ratio | What Users Experienced |
| --- | ---: | ---: | ---: | --- |
| **Jan 2026** (`v2026.1.10` / `2026-01-31`) | `2,144` | `243` | **`8.8x`** | Hermes launches a tiny 27-`.py` Claude-Code-like CLI |
| **Mar 2026** (`v2026.3.11` / `v2026.3.12`) | `8,179` | `819` | **`10.0x`** | **Peak contrast:** OpenClaw feels sprawling; Hermes feels 10x simpler & faster |
| **May 2026** (`v2026.5.7` / `v2026.5.7`) | `17,663` | `3,143` | `5.6x` | Hermes adds Ink TUI, Kanban, 20th platform; OpenClaw explodes `extensions/` (`6,192` files) |
| **Jul 2026** (`v2026.7.1` / `v2026.7.1`) | `21,922` | `5,938` | `3.7x` | Hermes ships Electron Desktop + Web Admin; gap shrinks rapidly |
| **Sep 2026** (`v2026.9.4` / `v2026.9.24`) | `40,723` | `15,075` | `2.7x` | Hermes crosses OpenClaw's May 2026 size; `plugin-catalog/` launches |
| **Nov–Dec 2026** (`v2026.11.1` / `v0.23.6`) | `56,537` | `28,401` | `2.0x` | Hermes installs single-writer gateway, `pm/` Python 3.14 manager, `persistence/` |
| **Dec 20, 2026 (`HEAD`)** | **`70,005`** (`15.89M` LOC) | **`32,541`** (`6.27M` LOC) | **`2.15x`** | **Hermes is now `4.0x` larger than OpenClaw was in Mar 2026 — and lags OpenClaw by only ~3 months on the same exponential curve.** |

```mermaid
xychart-beta
    title "Tracked Files Across 2026: OpenClaw vs Hermes Agent"
    x-axis ["Jan", "Mar", "May", "Jul", "Sep", "Nov/Dec1", "Dec 20"]
    y-axis "Tracked Files" 0 --> 75000
    line "OpenClaw" [2144, 8179, 17663, 21922, 40723, 56537, 70005]
    line "Hermes Agent" [243, 819, 3143, 5938, 15075, 28401, 32541]
```

**Notice the velocity signature:** OpenClaw is at GitHub PR/Issue **`#228936`**; Hermes is at **`#173443`** (`2026-12-20`). Both repositories are operating under the exact same high-throughput, agent-assisted mega-monorepo contribution model where features, platforms, migrations, and workarounds land faster than any single human — or LLM — can hold the architecture in working memory.

---

## 3. Structural Convergence: Why Hermes Feels Like OpenClaw

The structural isomorphism between the two codebases is so complete that **both projects ship dedicated migration importers for each other**:
- Hermes ships `apps/docs/content/en/guides/migrate-from-openclaw.md` (`hermes plugins install agent-importers && hermes import-agent openclaw`, reading `~/.openclaw/`, `~/.clawdbot/`, and `~/.moltbot/`), plus `tools/skills_hub_clawhub.py` for OpenClaw's ClawHub registry.
- OpenClaw ships `extensions/migrate-hermes/` (`35` files, `openclaw migrate hermes --dry-run`), mapping Hermes's `config.yaml`, `.env`, `MEMORY.md`, `USER.md`, `SOUL.md`, skills, and MCP servers directly onto OpenClaw's equivalent structures.

| Architectural Layer | OpenClaw (`68677a6a`) | Hermes Agent (`ba047d22`) | Convergence Verdict |
| --- | --- | --- | --- |
| **Control Plane** | Central WebSocket Gateway daemon (`src/gateway/`, `6,138` files, **`415` RPC methods**), single state owner + `config-reload.ts` (`1,293` LOC) | Central WebSocket Gateway daemon (`gateway/` `474` files + `tui_gateway/` `141` files, **`272` OpenRPC methods**), `hermes-gateway-v1` single-writer `runtime_epoch` | **Converged.** Both abandoned simple stateless CLI execution for a mandatory central daemon. |
| **Multi-Surface Sprawl** | CLI (`src/cli/` + `src/commands/`), TUI (`src/tui/`), Control UI (`ui/`, `1.89M` LOC), native macOS/iOS/Android/Linux apps (`apps/`, `1.15M` LOC), ACP (`src/acp/`) | Classic CLI (`cli.py`), Ink TUI (`ui-tui/`, `134K` LOC), Electron Desktop (`apps/desktop/`, `1.60M` LOC), Webapp + Web Dashboard (`web/`, `72K` LOC), Tauri 2 Rust installer (`apps/bootstrap-installer/`), ACP (`acp_adapter/`) | **Converged.** In Hermes, `apps/` (`1.97M` LOC) is now **10x larger than `agent/` (`196.6K` LOC)**. |
| **Messaging / Channels** | `extensions/` (`188` directories: Telegram, Discord, Slack, WhatsApp, Signal, Matrix, Teams, Feishu, Line, IRC, Nostr, Twitch, Zalo, Google Chat, Mattermost, Nextcloud Talk, iMessage, SMS, etc.) | `plugins/platforms/` + `gateway/platforms/` (`283` `.py` files, `20+` in-tree platforms + catalog-extracted Feishu, DingTalk, QQ, WeCom, Weixin, Yuanbao, Home Assistant) | **Converged.** Both are omni-channel bot platforms first, coding/ops CLIs second. |
| **Workspace / Persona Files** | `SOUL.md`, `AGENTS.md`, `USER.md`, `MEMORY.md`, `workspace/skills/` | `SOUL.md`, `AGENTS.md` / `.hermes.md`, `memories/USER.md`, `memories/MEMORY.md` (`§`-delimited), `skills/` (`306` files) + `optional-skills/` (`765` files) | **Near 1:1 isomorphic** (mapped directly in `migrate-from-openclaw.md` & `extensions/migrate-hermes/`). |
| **Plugin / Extension Ecosystem** | `extensions/` (`188` bundled/plugin dirs, `2.60M` LOC) + `src/plugins/` (`1,798` files) + `src/plugin-sdk/` (`818` files) | `plugins/` (`474` files, `102K` LOC) + `plugin-catalog/` (`3,242` pinned-SHA YAML manifests) + `~/.hermes/desktop-plugins/` + `~/.hermes/tui-widgets/` | **Converged** — with Hermes offloading third-party code to `3,242` external catalog manifests. |
| **Config & State Persistence** | `openclaw.json` (`z.strictObject`, `58` root keys), `src/config/` (`1,401` non-test TS files, `237.5K` LOC), SQLite session/state DB (`src/state/`, `951` files), `src/secrets/` (`248` files) | `config.yaml` (`2,522`-line example, `27` active / `742` key lines, `_config_version: 60`), `.env`, `auth.json`, Bitwarden/1Password/keychain, `profiles/`, SQLite WAL `state.db` (`SCHEMA_VERSION = 35`, `61.6K` LOC `persistence/`) | **Converged** in total complexity — and Hermes's config is *more* fragmented across file types. |
| **Background / Autonomous Loops** | `src/cron/` (`725` files), heartbeat, `active-memory`, `autoreview`, `workboard`, `talk` voice, `meeting-bot`, `browser`, `cua-computer` | `cron/` (`72` files), `kanban`, `background_review.py` (`1,701` LOC), `curator.py` (`1,220` LOC), `speech/` (STT/TTS/WebRTC `gpt-live`), `browser_*`, `computer_use`, `bot_mode`, `nemo-relay` | **Converged.** Every OpenClaw lifestyle/assistant subsystem now has a Hermes twin. |

---

## 4. Forensic Root-Cause Analysis: What Is Specifically Driving Each Complaint

Below, every claim in Davydov's post is mapped to exact code paths, line numbers, token measurements, and open upstream bugs in `NousResearch/hermes-agent` (with OpenClaw side-by-side where relevant).

### 4.1 Complaint 1: *"Now it just has a million features, 99% of which I don't use"*

For an infrastructure operator running headless or terminal Hermes instances on Linux/bare-metal servers (Davydov's exact profile as CEO of ReliableSite / System Data Centers), **over 80% of the repository exists for consumer/desktop/omnichannel features he never touches**:

- **Desktop & GUI Dominance:** `apps/` is **`7,960` files / `1,973,813` LOC** (`apps/desktop/electron/main.ts` alone is **`17,348` lines**), plus `ui-tui/` (`134,387` LOC React 19 Ink), `web/` (`71,909` LOC dashboard), and `locales/` (`35` files / `102,283` LOC of i18n strings). Compare that to the actual agent runtime `agent/` (`196,623` LOC) and `tools/` (`94,838` LOC).
- **Consumer Lifestyle & Cosmetic Feature Creep:**
  - **Animated Pet Mascots (`hermes pets` / `references/petdex.md`):** Hermes ships a full CLI (`list`, `install`, `select`, `scale`, `show`, `off`, `remove`, `doctor`), config section (`display.pet`), Kitty/iTerm/Sixel/Unicode sprite renderer, and **Pillow as a core dependency** (`petdex.md:18`) so animated pets react to tool runs.
  - **Three Separate UI Extension Systems:** `~/.hermes/skins/` (custom theme YAML), `~/.hermes/desktop-plugins/` (JS panes/widgets/⌘K commands), and `~/.hermes/tui-widgets/` (live TUI ticker/clock/modal `.mjs` apps) — on top of `plugins/`, `plugin-catalog/` (`3,242` manifests), `skills/` (`306` files), `optional-skills/` (`765` files), and MCP servers.
  - **56 Optional Dependency Groups & 50 Core Dependencies (`pyproject.toml`, `824` lines):** Up from `5` deps (`28` lines) in Nov 2025 and `17` deps (`87` lines) in Mar 2026 — spanning `wake-openwakeword`, `wake-porcupine`, `wake-sherpa`, `kittentts`, `neutts`, `piper`, `edge-tts`, `computer-use`, `feishu`, `matrix-e2ee`, `nemo-relay`, `silk`, `termux`, `youtube`, etc.
  - **Hermes Cloud / Nous Portal Commercialization Plumbings:** `ed4f0e50` paid-offer cloud agent transfers, `ManagedModalEnvironment`, `openai-live` metered WebRTC voice, `portal-auth-for-third-party-apps`, `billing.*` gateway RPC methods (`billing.auto_reload`, `billing.charge`, `billing.step_up`), and `nvidia-nemo-relay` in-process scope tracing (`agent/relay_runtime.py`).
  - **Noisy Discovery Nudges:** Open issue `#164753` (`2026-12-05`) documents catalog credential-hint nudges reading like fault warnings (e.g., triggering `athena` catalog nudges for any user with `HF_TOKEN` + `GITHUB_TOKEN`).

### 4.2 Complaint 2: *"It started off as being simple, fast, then token-efficient"*

#### A. Speed & Startup Latency Regression
- **Explicit Self-Admission in Hermes's Own Skill (`skills/autonomous-ai-agents/hermes-agent/SKILL.md:148–155`):** When instructing an AI how to spawn a Hermes CLI instance in `tmux`, Hermes's authors warn: *"a first start can take far longer than a few seconds, and input sent before the prompt is lost"* — and ship a **`90`-second polling loop** (`for i in $(seq 90)` waiting for `❯`).
- **Why Startup Got Heavy:** Launching `hermes` is no longer `python run_agent.py`. It traverses `pm/` generational Python `3.14` launchers (`pm/`, `66` files / `22,019` LOC), `hermes_cli/` (`1,035` `.py` files / `408,627` LOC), `config_migrations.py` (`1,481` LOC), `left_core_migration.recover_at_startup()`, `gateway_bootstrap.py` single-use WS ticket handshakes to attach to the profile's `hermes-gateway-v1` daemon over `/api/ws`, SQLite `SCHEMA_VERSION = 35` reconciliation + `runtime_epoch` locking, `nemo-relay` native scope initialization, and per-profile stdio MCP server spawning (which open issue `#151748` notes spawns **a separate stdio MCP server per profile** under a multiplexed gateway because `HERMES_HOME` is injected into the child env!).

#### B. Token-Efficiency Regression — Exact Per-Tool & Background Audit
To be completely fair, Hermes's engineers *did* build real token-saving infrastructure (`scripts/ci/prompt_surface.py`, 4-breakpoint KV caching, `PromptCacheClock`, collapsing 10 `browser_*` tools into 3). **Yet the stock Turn-1 and background token economics still explain why an operator feels token-efficiency collapsed:**

1. **Stock Turn-1 Overhead Is `12,794`–`14,066` Tokens *Before* Memory, Project Rules, or User Input:**  
   Directly measured from Hermes's committed deterministic CI fixture (`tests/fixtures/prompt_surface/surfaces.json` & `tools/*.json`):

   | Surface | Stable Prompt | Volatile Prompt | Context | `tools[]` (`22`–`23` tools) | **Total Turn-1 Baseline** |
   | --- | ---: | ---: | ---: | ---: | ---: |
   | `cli.claude` / `cli.hermes` | `1,225` | `1,246` | `0` | **`10,323`** | **`12,794` tok** |
   | `cron.claude` (headless cron!) | `1,018` | `1,247` | `0` | **`10,323`** | **`12,588` tok** |
   | `cli.gemini` | `1,646` | `1,245` | `0` | `10,323` | **`13,214` tok** |
   | `cli-code.claude` | `1,836` | `1,246` | `134` | `10,323` | **`13,539` tok** |
   | `desktop.claude` | `1,532` | `1,247` | `0` | `10,979` | **`13,758` tok** |
   | `cli.gpt` | `2,420` | `1,243` | `0` | `10,403` | **`14,066` tok** |

   *Plus* runtime additions not in the empty stock fixture: `MEMORY.md` (up to `~800` tok), `USER.md` (`~500` tok), `SOUL.md`, `AGENTS.md` / `.hermes.md`, user-installed skills in `<available_skills>` (`#22620`, `#102811`), and subdirectory `AGENTS.md` hints (capped at `_MAX_HINT_CHARS = 32_000` chars!). Compare that to `2026-01-31`, when all 9 tool schemas in `model_tools.py` totaled `28,283` chars (`~7,070` tok) and `agent/prompt_builder.py` did not even exist (`v2026.3.12`'s `prompt_builder.py` was `450` lines / `19.5 KB`; today `prompt_builder.py` + `system_prompt.py` is **`2,818` lines / `163.4 KB`**).

2. **`82.6%` of Stock CLI Tool-Schema Bytes Are Non-Coding / Harness-Meta Overhead:**  
   Exact per-tool schema sizes from `tests/fixtures/prompt_surface/tools/*.json` for `cli.claude` (`50,113` JSON chars across `22` tools; `surfaces.json` reports `10,323` tokens):

   | Rank | Tool Name | Schema Chars | Est. Tokens (`chars/4`) | Category |
   | ---: | --- | ---: | ---: | --- |
   | 1 | `skill_manage` | `6,452` | `~1,613` | Harness meta (skill authoring) |
   | 2 | `manage_connections` | `5,531` | `~1,382` | Harness meta (OAuth/connector catalog) |
   | 3 | `delegate_task` | `5,107` | `~1,276` | Subagent orchestration |
   | 4 | `browser_cdp` | `3,687` | `~921` | Browser automation |
   | 5 | `browser_exec` | `3,348` | `~837` | Browser automation |
   | 6 | `memory` | `3,016` | `~754` | Harness memory |
   | 7 | `execute_code` | `3,007` | `~751` | Persistent Python kernel PTC |
   | 8 | **`terminal`** | `3,007` | `~751` | **Core 1% shell** |
   | 9 | `clarify` | `2,063` | `~515` | Interactive elicitation |
   | 10 | **`search_files`** | `2,056` | `~514` | **Core 1% file search** |
   | 11 | `tool_search` | `1,888` | `~472` | Deferred-tool bridge |
   | 12 | `browser_dialog` | `1,599` | `~399` | Browser automation |
   | 13–16 | **`read_file` / `write_file` / `patch`** + `web_extract` | `1,310` / `1,181` / `1,146` / `1,229` | `~327` / `~295` / `~286` / `~307` | **Core 1% file I/O** + web |
   | 17–22 | `vision_analyze`, `tool_call`, `web_search`, `skill_view`, `tool_describe`, `skills_list` | `4,476` combined | `~1,120` | Vision / bridge / skills / web |

   Look at that irony:
   - The **5 core coding/ops tools** (`terminal`, `read_file`, `write_file`, `patch`, `search_files`) total **`8,700` chars (`17.4%`)**.
   - **Browser tools alone** (`browser_cdp` + `browser_exec` + `browser_dialog`) burn **`8,634` chars (`~2,157` tok)** on **every single CLI and headless `cron.claude` turn** — almost as much as all 5 core shell/file tools combined!
   - **The 3 `tool_search` / `tool_describe` / `tool_call` progressive-disclosure meta-tools burn `3,407` chars (`~851` tok)** *on top of* 19 eagerly loaded core tools, because core tools are never deferred (`tool_search` only defers MCP/plugin tools).

3. **Default-ON Hidden Background LLM Loops (`hermes_cli/config_defaults.py`):**
   - **`auxiliary.background_review.enabled: True`** (`config_defaults.py:780–790`): Enabled by default! After turns, Hermes forks the **entire conversation on the main model** (`"auto"`) for up to **`16` iterations** to check whether to save memories or patch skills. Even with warm prompt-cache hits, every output token, cache-read token, and multi-iteration review loop bills against the user's API quota and adds background GPU/slot contention.
   - **`approvals.mode: "smart"`** (`config_defaults.py:1614`): Enabled by default! Fires an auxiliary LLM classifier on risky shell commands — while silently defaulting headless `-q` / `cron` / `unattended_mode` to `"deny"` (`L1617–1619`), which `config_defaults.py:1607` itself admits forces *"the agent to work around the block (often via `execute_code`)"*, burning extra turns!
   - **`compression.threshold: 0.50`** (`config_defaults.py:558–570`): Triggers the `4,968`-LOC `context_compressor.py` + auxiliary LLM summarization call at just **50%** of context window (and open issue `#147660` documents GUI sessions looping in compaction when `hermes-session-reset-policy` never fires).
   - **`memory.nudge_interval: 10`** (`config_defaults.py:1264`): Injects periodic memory review nudges every 10 turns.
   - **10+ Auxiliary Model Slots (`config_defaults.py:745–795`):** `compression`, `approval`, `review`, `mcp`, `title_generation`, `curator`, `monitor`, `background_review`, `moa_reference`, `moa_aggregator`, plus `vision` and `session_search` — multiplying both hidden token spend and configuration surface area.

### 4.3 Complaint 3: *"And the 1% that I do are bloated, overcomplicated"*

Even if an operator ignores Desktop, Petdex, Voice, Kanban, and 19 chat platforms and tries to run *only* the core 1% (headless/CLI/cron/gateway + shell/files + profiles + updates), **the core 1% itself has absorbed enterprise daemon complexity**:

- **Mandatory Single-Writer Session Authority (`hermes-gateway-v1`):** You no longer have a simple CLI process reading/writing a local file. Interactive CLI, TUI, ACP, Cron, and Messaging funnel through `tui_gateway/` + `gateway/` (`272` OpenRPC methods), fenced by `gateway.lock` `flock` and a monotonic SQLite `runtime_epoch` CAS counter (`persistence/sqlite/_schema_ddl.py`). If a gateway crashes mid-turn, `session_admissions` transitions the row to `status = 'unknown'` and **pauses subsequent queued inputs** until explicitly resolved via `prompt.resolve_unknown`. Meanwhile, `--idle-exit` auto-started gateways can hang forever when a messaging platform is parked fatal (`#169347`).
- **Custom Generational Package Manager (`pm/`, `22,019` LOC):** Hermes no longer trusts standard `pip`/`uv` host environments; it bootstraps its own exact-pinned Python `3.14` generational virtualenvs and native tool stores (`pm/`). Even basic troubleshooting (`references/troubleshooting.md:5`) tells users to run `python -c "import pm; pm.sync_venv(['stt-whisper'], explicit=True)"`.
- **Database & State Complexity (`persistence/`, `61,550` LOC, `SCHEMA_VERSION = 35`):** `state.db` has `66` columns on `sessions`, external-content FTS5 SQL views (`FTS_STORAGE_VERSION = 3`), forward-compat `IncompatibleSavedState` downgrade lockouts, and per-session `gateway.local_policy.v1:*` rows in `state_meta` that open issue `#150838` flags for storing **a full copy of the profile config per session**.
- **22-Phase Turn Loop & 14-Mixin `AIAgent`:** `run_agent.py` (`1,635` LOC) delegates to `576` files (`196,623` LOC) in `agent/`, including `22` `turn_*.py` iteration phases, `4,968`-LOC `context_compressor.py`, `1,701`-LOC `background_review.py`, `962`-LOC `prompt_cache_clock.py`, and `1,035` files (`408,627` LOC) in `hermes_cli/`.

### 4.4 Complaint 4: *"...and even the AI has a lot of trouble driving and configuring the harness now"*

**This is the single most telling technical symptom — and our code audit uncovered six concrete mechanisms proving *why* LLMs fail when configuring or driving Hermes `1.0.x` (and why OpenClaw suffered the exact same failure first).**

```mermaid
flowchart TD
    AI["AI Agent (Hermes itself or external coding agent)<br/>trying to configure or drive Hermes v1.0.8"] --> M1["1. Parametric Memory Poisoned<br/>_config_version: 60 · 28 migration files<br/>Left-core plugins ripped out of core"]
    AI --> M2["2. 10 Split Config & State Stores<br/>config.yaml (2,522L) vs .env vs auth.json<br/>vs vault vs profiles/ vs state.db vs cron"]
    AI --> M3["3. Conflicting Env vs YAML Precedence<br/>HX002 bans new HERMES_* · config_env_routing<br/>routes UPPER_SNAKE to .env · #160556 overrides YAML"]
    AI --> M4["4. No Structured Self-Config Tool<br/>No config.patch/schema tool in tools[]<br/>Must read 23-file 147KB skill + fetch llms.txt"]
    AI --> M5["5. Asymmetric Reload & Cache Traps<br/>Tools need /reset · Config needs /restart<br/>Skin applies live · web_extract caches 20m"]
    AI --> M6["6. Runtime & Tool-Driving Guardrails<br/>gateway.lock/stale_epoch · pm/ venv mismatch<br/>skill_manage ContextVar RBW · smart-approval deny"]
    M1 & M2 & M3 & M4 & M5 & M6 --> FAIL["Result: Hallucinated keys, silent overrides,<br/>stuck daemons, rejected tool calls, wasted turns"]
```

#### Mechanism 1: Extreme Config Churn (`_config_version: 60`) & "Left-Core" Extraction Cliffs
- `cli-config.yaml.example` is at **`_config_version: 60`**, backed by **`1,481`-line `hermes_cli/config_migrations.py`** and **`28` separate migration `.py` modules** across the repo. Any frontier LLM whose training cutoff saw Hermes `v2026.3`–`v2026.9` holds stale key paths, deprecated provider names, and removed CLI flags.
- Worse, `hermes_cli/left_core_migration/rows.py` (`347` LOC) moved formerly built-in features (`homeassistant`, `singularity`, `camofox`, `feishu`, `dingtalk`, `qqbot`, `wecom`, `weixin`, `yuanbao`, `spotify`, `google_meet`, `langfuse`, `copilot`, `google` providers, `agent-importers`, and all 8 third-party memory providers like `honcho` and `mem0`) out of core into external `plugin-catalog/` repos. Its own code comment (`rows.py:30–34`) illustrates the trap:
  > *"`terminal.*` keys a left-core plugin still reads -> the `.env` copy core's `hermes config set` also wrote. Not in `DEFAULT_CONFIG` (a seeded default would hide the plugin's env fallback), so `config set/get` recognise them here, and `config unset` removes that copy too: the plugin falls back to it, and the old value would return instead of the default."*
  An AI editing `config.yaml` directly cannot possibly infer that deleting a key from `config.yaml` will resurrect an older value from a hidden `.env` mirror!

#### Mechanism 2: 10 Fragmented Configuration & State Stores with Conflicting Precedence
Unlike a single canonical config file, configuring a Hermes instance requires reasoning across **10 distinct stores**:
1. `~/.hermes/config.yaml` (`2,522`-line schema, `27` active top-level keys, `407` commented sections, `742` key-like lines — settings only, "never secrets")
2. `~/.hermes/.env` (API keys + `UPPER_SNAKE` and registered platform keys routed here by `hermes_cli/config_env_routing.py`)
3. `~/.hermes/auth.json` (OAuth tokens & credential pools; `gh` CLI logins are *not* read)
4. External secret vaults (OS keychain / Bitwarden / 1Password — with open bug `#173443` stripping `BWS_ACCESS_TOKEN` on multiplexed secondary profiles)
5. `~/.hermes/profiles/<name>/` (per-profile shadowed copies of all the above, plus `bind_profile_scope` failing closed with `UnscopedSecretError`)
6. `~/.hermes/state.db` (`state_meta` `gateway.local_policy.v1:*`, `runtime_epoch`, `state_compat.feature.v1.*`)
7. `~/.hermes/cron/jobs.json` (scheduled jobs with mandatory pinned IANA `timezone`)
8. `relay-plugins.toml` (in-process NVIDIA NeMo Relay config)
9. Workspace Markdown stores (`SOUL.md`, `memories/MEMORY.md` with `§` delimiters & strict `2,200`-char cap causing refusal bug `#123569`, `memories/USER.md`, `AGENTS.md` / `.hermes.md` / `CLAUDE.md`)
10. `plugins/` + `plugin-catalog/` (`3,242` pinned-SHA manifests) + `~/.hermes/{skins,desktop-plugins,tui-widgets,pets}/`

And `.env` vs `config.yaml` precedence is an active minefield:
- `HX002` bans new `HERMES_*` env vars for non-secret settings, yet `config_env_routing.py::is_env_setting_key()` silently routes bare `UPPER_SNAKE` or registered keys like `discord_home_channel` to `.env` and calls `_drop_config_yaml_copies()` so *"the `.env` value is the only one the gateway bridge and CLI readers can disagree about"*.
- Meanwhile, open issue `#160556` documents `platforms.<name>.token` in `config.yaml` being **silently overwritten** by a platform env var, and `#89199` documents `hermes config` logging spurious `"Config ref ${env:VAR} is not set"` warnings for vars that *are* set in `~/.hermes/.env`.

#### Mechanism 3: Self-Knowledge Overflow — Even Hermes's Own System Prompt Admits the AI Can't Remember How to Configure It
Paragraph 2 of Hermes's stock system prompt (`tests/fixtures/prompt_surface/prompts/cli.claude.txt`) literally instructs the model:
> *"The `hermes-agent` skill has the actual commands and proven workflows — load it with `skill_view(name='hermes-agent')` before configuring, modifying, or troubleshooting Hermes so you don't guess or invent workarounds."*

Yet when the AI loads `skills/autonomous-ai-agents/hermes-agent/SKILL.md` (`version: 3.3.0`, `18.3 KB`), that file is merely a **hub pointing to `23` files totaling `147,430` bytes (`~36,857` tokens)** — and lines `37–45` explicitly tell the AI:
> *"This skill is a concise operating guide, not the complete source of truth for every Hermes feature... **Every shipped feature, one line each: `https://hermesagent.com/docs/llms.txt`.** ... Never answer 'Hermes can't do that' from memory. Hermes ships far more than this skill body describes."*

Think about what happens in practice when a user asks Hermes (or Claude Code / Codex) to configure a Hermes instance: the AI must burn multiple turns and tens of thousands of tokens loading hub skills, chasing reference files, and curling `llms.txt` from a **`9.38 MB` (`2.35M`-token)** docs tree — or else it guesses and hits one of the landmines above.

#### Mechanism 4: No First-Class Config Tool (Contrast with OpenClaw's `system-agent` Admission)
Look at the revealing divergence between how **OpenClaw** and **Hermes** handle AI self-configuration:
- **OpenClaw** (`src/config/`: `1,401` non-test TS files, `237,527` LOC, `z.strictObject` rejecting any unknown key across `58` root sections + `188` extensions, `1,293`-LOC `config-reload.ts`) hit this exact same AI-configuration failure wall first. Its response in late 2026 was radical: it **removed `config.patch` / `config.apply` from `src/agents/tools/gateway-tool.ts`** (leaving read-only `config.get` capped at `12,000` chars + `config.schema.lookup` + owner-only `restart`/`update.run`) and built a **dedicated `158`-file `src/system-agent/`** exposed via `openclaw-delegate-tool.ts` (`openclaw: "Gateway restart/system setup/config"`) solely to shield normal agents from directly editing `openclaw.json`.
- **Hermes** reached OpenClaw-grade config complexity (`60` schema versions, `10` stores, `196` CLI parsers, `272` OpenRPC methods) **without** a structured `config_schema`/`config_patch` tool or a dedicated config agent in its default `22`-tool surface. The AI is forced to shell out through `terminal` (`hermes config set ...` / `hermes tools ...` / `hermes plugins ...`) or raw `patch` on `~/.hermes/config.yaml` — while dodging `pm/` venv isolation, `gateway.lock`, and `.env` routing!

#### Mechanism 5: Asymmetric Reload Semantics & Invisible Caching
From `references/troubleshooting.md:19–49`:
- Tool/skill changes do **not** take effect until `/reset` (new session, to protect KV cache).
- Most `config.yaml` changes do **not** take effect until `/restart` (gateway) or full process exit + relaunch (CLI) — *except* `display.skin` and `web.cache_exempt_hosts`, which apply live.
- `web_search` / `web_extract` silently cache public URLs for **20 minutes** (`#94618`), breaking agent verify loops against staging/Vercel/ngrok preview URLs unless manually listed under `web.cache_exempt_hosts`.
- Auxiliary LLM tasks (`vision`, `compression`, `session_search`, `background_review`) silently fail or fall back when `auto` cannot resolve `OPENROUTER_API_KEY`/`GOOGLE_API_KEY` (`troubleshooting.md:69–74`) or choke on reasoning-mandatory models (`#171982`).

#### Mechanism 6: In-Session Tool-Driving Friction
Even *driving* the harness on normal tasks imposes subtle state machines that trip up models:
- **`skill_manage` Read-Before-Write `ContextVar` Guard (`tools/skill_manager_guards.py`):** Rejects `patch`/`edit` calls unless `skill_view` was invoked in the exact same context, and enforces `>=10`-line rewrite floors — while `optional-skills/.../hermes-agent-skill-authoring/SKILL.md` notes `skill_manage(action='create')` silently cannot target in-repo skills vs `~/.hermes/skills/`.
- **Headless `approvals.mode: smart` + `single_query_mode: deny`:** Causes unattended runs to hit opaque denials and waste turns routing around them via `execute_code` (`config_defaults.py:1604–1619`).
- **Persistent `execute_code` Kernel (`code_kernel.py`):** Stateful across turns (with `stale_modules` reload warnings when files change on disk) and only bridges 7 whitelisted tools, behaving differently from stateless `terminal` Python invocations.
- **Multi-Mode `patch` (`replace` vs V4A `patch`), `delegate_task` Concurrency Caps** (requiring its own `101`-line troubleshooting reference `delegate-task-concurrency-diagnosis.md`), and **`terminal` `notify_on_complete` / `watch_patterns` / `pty` / `background` operational rules** all compete for model attention alongside 22 verbose schemas (`10,323` tokens).

---

## 5. Steelmanning Hermes: Where It Still Differs From OpenClaw

A fair forensic audit must separate **what converged** from **what genuinely improved**:

1. **Disciplined Internal Refactoring vs. Unchecked Monolith:** Hermes's `scripts/code_health/config.py` CI AST ratchets (`FILE_LINES <= 2000`, `FUNC_LINES <= 300`, `CC <= 20`, `HX001..HX018` multi-profile scope checks) dismantled `14,648`-LOC `run_agent.py` and `18,363`-LOC `cli.py` into bounded modules, and `persistence/` isolates SQLite behind `Protocol` interfaces verified against an in-memory reference store. OpenClaw (`15.89M` LOC, `70,005` files, `646` npm scripts) is still **`2.5x` larger in LOC** and carries native Swift/Kotlin/Linux/Android/iOS apps inside the same monorepo.
2. **Best-in-Class KV-Cache & Compaction Engineering:** Hermes's `scripts/ci/prompt_surface.py` PR budget guard, 4-breakpoint `PromptCacheClock` (`5m→1h`), byte-stable `system_prompts` hash table, cache-parity forked `background_review.py` (dispatch-time whitelist preserving ~99% KV cache), `ReviewIdleQueue` `/slots` GPU-idle deferral, and `EPISTEMIC_STANCE_RULE` compaction are genuinely elite harness engineering.
3. **Closed-Loop RL & Local-Model Heritage:** Hermes retains first-class `batch_runner.py`, `trajectory_compressor.py`, Atropos, and `ATIF v1.6` export for open-weight Hermes-4 post-training — a research mission OpenClaw does not share.

**Why those strengths don't rescue Davydov's experience:**  
Better internal modularity and smarter cache clocks **do not reduce external cognitive or operational complexity**. Splitting an `18K`-LOC CLI into `1,035` files (`408.6K` LOC) makes PRs cleaner for Hermes's 650+ contributors, while the *user* and *AI* still face `196` CLI parsers, `60` config migrations, `10` config/state stores, `12.8K`–`14.1K` Turn-1 baseline tokens, default-on background LLM forks, `pm/` generational venvs, and a `147 KB` self-help skill.

---

## 6. Structured Finding Ledger (`HBO-01` – `HBO-14`)

| ID | Classification | Finding Summary | Primary Code / Artifact Evidence |
| --- | --- | --- | --- |
| **`HBO-01`** | **Observed** | Hermes grew **`40x` in tracked files** from `v2026.3.12` (`819`) to `HEAD` `ba047d22` (`32,541` files / `6.27M` LOC), surpassing OpenClaw's March 2026 footprint (`8,179` files) by **`4.0x`**. | `git ls-tree` across 14 Hermes refs & 8 OpenClaw refs (`68677a6a`: `70,005` files / `15.89M` LOC) |
| **`HBO-02`** | **Observed** | Both projects converged on the same multi-surface, omni-channel daemon topology — confirmed by bidirectional importers (`hermes import-agent openclaw` and OpenClaw `extensions/migrate-hermes/`, `35` files) and near-1:1 workspace file mapping (`SOUL.md`/`AGENTS.md`/`MEMORY.md`/`USER.md`). | `apps/docs/content/en/guides/migrate-from-openclaw.md`, `openclaw/extensions/migrate-hermes/plan.ts`, `tools/skills_hub_clawhub.py` |
| **`HBO-03`** | **Observed** | Hermes's non-core surface area now dwarfs its agent loop: `apps/` (`1.97M` LOC; `electron/main.ts` `17,348`L) is `10x` larger than `agent/` (`196.6K` LOC), alongside `3,242` `plugin-catalog/` manifests, `102K` LOC `locales/`, `56` optional dep groups, and `hermes pets` (`petdex.md`) requiring Pillow in core deps. | `HEAD` LOC breakdown, `pyproject.toml:1–824`, `skills/autonomous-ai-agents/hermes-agent/references/petdex.md:1–75` |
| **`HBO-04`** | **Observed** | Stock Hermes `cli.claude` / `cli.gpt` / `cron.claude` sessions pay **`12,588`–`14,066` Turn-1 baseline tokens** (`10,323`–`10,403` tokens in `tools[]` alone) before memory, persona, project rules, or user input. | `tests/fixtures/prompt_surface/surfaces.json`, `scripts/ci/prompt_surface.py:1–70` |
| **`HBO-05`** | **Observed** | **`82.6%`** (`41,413` of `50,113` JSON chars) of stock `cli.claude` tool schemas are non-coding / meta-harness / browser / connector / skill / delegation overhead (`skill_manage` `6,452`B, `manage_connections` `5,531`B, `delegate_task` `5,107`B, 3 `browser_*` tools `8,634`B, 3 `tool_search`/`describe`/`call` bridge tools `3,407`B). | `tests/fixtures/prompt_surface/tools/*.json` (`22` default tools) |
| **`HBO-06`** | **Observed** | Three extra LLM-consuming subsystems are **enabled by default**: `auxiliary.background_review.enabled: True` (up to `16` post-turn fork iterations on main model), `approvals.mode: "smart"`, and `compression.threshold: 0.50`, alongside `10+` auxiliary model slots and `memory.nudge_interval: 10`. | `hermes_cli/config_defaults.py:558–578, 745–795, 1261–1268, 1603–1622` |
| **`HBO-07`** | **Observed** | Hermes's own skill admits interactive CLI startup is slow (*"a first start can take far longer than a few seconds"*) and polls `90` seconds for the `❯` prompt. | `skills/autonomous-ai-agents/hermes-agent/SKILL.md:148–155` |
| **`HBO-08`** | **Observed** | Hermes `config.yaml` has reached **`_config_version: 60`** (`2,522`-line `cli-config.yaml.example`, `742` key-like lines, `1,481`-LOC `config_migrations.py`, `28` migration modules) and **`10` split config/state stores** with active `.env` vs YAML precedence conflicts. | `cli-config.yaml.example`, `hermes_cli/config_migrations.py`, `hermes_cli/config_env_routing.py`, issues `#160556`, `#89199`, `#173443` |
| **`HBO-09`** | **Observed** | Extracting `17+` former core features/providers/platforms into `plugin-catalog/` (`left_core_migration/rows.py`) created non-obvious hidden `.env` fallback rules (`LEFT_CORE_TERMINAL_KEYS`) where deleting a YAML key can resurrect stale values. | `hermes_cli/left_core_migration/rows.py:1–45`, `references/configuration.md:58–60` |
| **`HBO-10`** | **Observed** | Hermes's stock system prompt explicitly tells the model to load `skill_view(name='hermes-agent')` before configuring Hermes (*"so you don't guess"*); that skill spans **`23` files / `147,430` bytes (`~36,857` tokens)** and still tells the AI to fetch `llms.txt` from a `9.38 MB` (`2.35M`-token) docs site. | `tests/fixtures/prompt_surface/prompts/cli.claude.txt:¶2`, `skills/autonomous-ai-agents/hermes-agent/SKILL.md:29–45` |
| **`HBO-11`** | **Observed** | OpenClaw (`src/config/` `237.5K` LOC, `z.strictObject` `58` root keys + `188` extensions, `1,293`-LOC `config-reload.ts`) hit the same AI self-config wall and stripped `config.patch`/`config.apply` from `gateway-tool.ts` in favor of a dedicated `158`-file `src/system-agent/` via `openclaw-delegate-tool.ts`; Hermes lacks any default structured config tool. | `openclaw/src/agents/tools/gateway-tool.ts:81–136`, `openclaw/src/agents/tools/openclaw-delegate-tool.ts`, `openclaw/src/config/zod-schema.ts` |
| **`HBO-12`** | **Observed** | Asymmetric reload rules (`/reset` for tools, `/restart` for config, live for skins/exempt hosts), `20`-minute `web_extract` public-URL caching (`#94618`), `gateway.lock` / `runtime_epoch` / `unknown` crash quarantine, and `pm/` generational venvs compound operational failures for both humans and agents. | `references/troubleshooting.md:1–78`, `persistence/sqlite/_schema_ddl.py`, `pm/`, issues `#150838`, `#151748`, `#169347` |
| **`HBO-13`** | **Inferred** | Davydov's specific frustration (*"the 1% that I do are bloated, overcomplicated, and even the AI has a lot of trouble driving and configuring the harness now"*) is most directly driven by the **intersection** of `HBO-04`..`HBO-12`: running lean self-hosted/headless Hermes instances now forces an operator (and their AI) to pay the cognitive, startup, token, and daemon-state tax of a `6.27M`-LOC consumer multi-channel OS. | Synthesized from `HBO-01`..`HBO-12` and Davydov's stated bare-metal hosting/infra operator context |
| **`HBO-14`** | **Unknown** | Which exact Hermes version Davydov first deployed, which specific config edits/workflows failed for his AI, and his exact billing logs are private to his instances and were not observed. | Bounded external user environment (only public X post `2134653295905911253` inspected) |

---

## 7. Architectural Lessons for Psionic Code & OpenAgents

This evolution is a **cautionary blueprint** for **Psionic Code (`~/work/openagents/apps/psionic-code`)** and **`PsionicEngine`**:

1. **Protect a Hard-Bounded Minimal Core Mode (True `P0` Discipline):**  
   Never let consumer/desktop/chat/mascot features leak into the default CLI/headless/cron toolset or startup path. A headless coding/ops session should ship **only** the minimal coding core (`read`, `write`, `edit`/`patch`, `grep`/`glob`, `shell`, plus explicit opt-in tools) with a **strict `< 3,000`-token Turn-1 schema budget** — never `8.6 KB` of browser CDP schemas on `cron` turns.
2. **Default-OFF Background LLM Loops:**  
   Never silently enable post-turn 16-iteration main-model review forks (`background_review`), auxiliary LLM shell classifiers (`smart` approvals), or 50%-threshold compression by default for power users. Every extra LLM call must be **explicitly opt-in, budgeted, and visible in `/cost`**.
3. **One Canonical Typed Config Schema — Never 10 Split Stores with Hidden `.env` Mirrors:**  
   Keep configuration in **one** Effect Schema-validated config file + one explicit secret store (with zero silent env-var overrides of explicit config values, zero hidden `.env` shadow keys that resurrect deleted YAML keys, and a single `psi config schema / validate / patch` command that both humans and AIs can call atomically).
4. **Keep the Self-Configuration Surface Fit-in-Prompt (`<= 4 KB`, Not `147 KB` + `llms.txt`):**  
   Treat *"can a frontier model accurately configure and drive this harness from `--help` + a single `< 4 KB` schema without fetching web docs?"* as a **hard architectural invariant**. The moment a harness requires a `147 KB` skill hub or a `158`-file dedicated `system-agent` just to edit its own config, the harness has already crossed the OpenClaw cliff.
5. **Keep CLI / Headless Execution Direct and Fast:**  
   A single-shot or interactive terminal run should boot in milliseconds without a `90`-second prompt-wait warning, without mandatory single-writer daemon lockouts for simple local runs, and without forcing users into a bespoke generational Python toolchain.

---

## Scope & Negative-Search Bounds

- **Static-Only Evidence:** All metrics derive from `git ls-tree`, `git show`, direct source inspection, committed CI prompt-surface fixtures (`tests/fixtures/prompt_surface/`), and public GitHub issue metadata on `2026-12-20`.
- **Negative Search Bounds:** Exhaustively searched `tests/fixtures/prompt_surface/tools/` and `tools/` in Hermes `ba047d22` to confirm no default structured `config_schema`/`config_patch` tool is registered in `cli.*` surfaces (only `manage_connections` for connectors/OAuth and `skill_manage` for skills); confirmed OpenClaw `68677a6a` removed `config.patch`/`config.apply` from `src/agents/tools/gateway-tool.ts` (`GATEWAY_ACTIONS` at `L82–88`) and routes system configuration through `src/agents/tools/openclaw-delegate-tool.ts` + `src/system-agent/`.
