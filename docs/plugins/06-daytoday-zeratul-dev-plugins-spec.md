# 06 — Day-to-Day Zeratul Development Plugins (`psionic/oa-daytoday-dev` Suite)

- **Date:** `2026-12-28`
- **Status:** Canonical Implementation Spec (`Waves DD-1`–`DD-4`) — **Desktop-First Priority (`apps/psionic-desktop` + `apps/psionic-code`)**
- **Architecture Law:** **Optional, 1-click toggleable `PluginManifestV2` mode/suite on top of `Zeratul` core** (*Thin Core, Monetized Edges*; default `OFF` in daemon `/api/plugins` & single-source Coax `runtime/local/ui/ui3d/*.coax` state so a fresh Desktop window stays calm on macOS & Linux, enabled via `/plugins`, `/daytoday`, or Desktop Composer menu). **Cross-platform rule:** Author ALL plugin state, slash commands, popover clip geometry, budget-band (`70%`/`85%`/`100%`) + profile-cycling FSMs, and cost-chip layout in **Effect (`apps/psionic-code` / `packages/*`)** and **single-source `#authority` Coax (`runtime/local/ui/ui3d/*.coax`)** — NEVER add fat macOS-only Swift or Linux-only C++ UI/FSM logic!
- **Grounded In:**
  - Empirical audit of `359` real December Antigravity chats (`2,666` turns, `156,529` planner steps) & `DayToDay-24` benchmark ([2026-12-28-zeratul-day-to-day-antigravity-benchmark.md](../psionic/2026-12-28-zeratul-day-to-day-antigravity-benchmark.md))
  - Live `b71f015b28` hybrid Neon/Carbon proof: Canary-6 **`6/6` (`100.0%`, `34/34` checks)** at **`$1.1128` published Google GA list cost vs. bare Neon's `$5.0836` (`4.57×` cheaper, `-78.1%`)**
  - Budgeted specialized agent plugin architecture ([05-budgeted-specialized-agents-and-issue-closer-spec.md](./05-budgeted-specialized-agents-and-issue-closer-spec.md)) & Zero-Core Desktop registry ([04-zero-core-all-plugins-audit.md](./04-zero-core-all-plugins-audit.md))

---

## 1. Goal: Replace Daily Antigravity Engineering Inside Psionic Code Desktop ASAP

Our 359-chat empirical audit proved that **`85.3%`** of real founder day-to-day turns require System-2 `Neon` (`40.3%`), `Carbon` (`38.4%`), or parallel Multi-Worktree Epics (`6.6%`), while `14.7%–20.2%` should finish locally in `< 20 s` for `$0.00`. With `b71f015b28` already unlocking authenticated `Neon (high)` + `Carbon (high)` hybrid escalation and direct verbatim read-only S2 pass-through in Zeratul core, migrating day-to-day work into **Psionic Code Desktop (`apps/psionic-desktop`)** requires packaging the **exact four workflows that cover `100%` of `DayToDay-24` Tracks A–F + daily TPU/Mira ops** into an optional, toggleable plugin suite.

---

## 2. The Four Composable `DayToDay` Plugins (`PluginManifestV2`)

All four plugins live under `apps/psionic-code/plugins/first-party/`, register in the daemon plugin catalog (`GET/POST /api/plugins` + `~/.openagents/plugins/trust-ledger.json`) and single-source Coax UI3D state (`runtime/local/ui/ui3d/`), and preserve `0` core bloat when disabled (`verify:purity` `local-psionic` stays 100% green):

| Plugin ID | Directory | Trust Tier | Slash Commands & Tools | `DayToDay-24` & Real Workflow Coverage |
| :--- | :--- | :--- | :--- | :--- |
| **`psionic/oa-daytoday-dev`** *(Umbrella Optional Mode)* | `plugins/first-party/oa-daytoday-dev/` | `first-party-effect` / `declarative` | `/daytoday [on\|off\|profile <frugal\|balanced\|max-speed>\|budget <usd>\|status]`, `daytoday_status`, `daytoday_set_profile` | **All Tracks A–F (Routing + Budget + Desktop UX):** Activates the hybrid `DayToDay` mode, mounts `$0` `ReAnchor` `DecisionSettingsArtifactV1` profiles over `oa.zealot.route-agy.v2`/`v4.zct1`, attaches `RunBudgetLedger`, and surfaces the Desktop composer profile/cost chip. |
| **`psionic/oa-issue-closer`** *(Budgeted Multi-Worktree Epic Swarm)* | `plugins/first-party/oa-issue-closer/` | `sandboxed-mod` + `first-party-effect` | `/issue-closer --budget <usd> --profile <frugal\|balanced\|max-speed>`, `issue_plan_dag`, `issue_verify_closure_gate` | **Track B (Multi-Issue Epics & Coupled Coax/TS Fixes):** Disjoint `../oa-ic-<issue>` git worktree fan-out, `NEEDS_OWNER.md` + coexistence-lock filtering, monotonic `RunBudgetLedger` (`70%`/`85%`/`100%` + auto `max-speed → frugal` swap at `85%`), and fail-closed acceptance-box verification (`0` fake `gh issue close`). |
| **`psionic/oa-chat-forensics`** *(Transcript, Loop & RE Auditor)* | `plugins/first-party/oa-chat-forensics/` | `sandboxed-mod` | `/forensics <session-or-chat-id>`, `/handoff`, `/re-audit <path>`, `forensics_scan_transcript`, `forensics_diff_doc_vs_code` | **Tracks A, C, & E (`850d758c` Replays, Cross-Session Handoffs, External Repo RE & Deep Audits):** Reads Antigravity (`~/.gemini/antigravity/brain/`) & Psionic Code (`~/.openagents/psionic-code/sessions/`) JSONL/ATIF-E traces, computes exact loop/stagnation metrics (heredoc ratio, Jaccard similarity, post-edit read-only streak), and hands a compact `< 6K` S1 packet to `Neon` with verbatim pass-through (`8.75×` cheaper than bare Neon!). |
| **`psionic/oa-fleet-ops`** *(Ironwood TPU & Tailnet Mira Ops)* | `plugins/first-party/oa-fleet-ops/` | `sandboxed-mod` | `/fleet`, `/tpu-status`, `/mira <cmd>`, `fleet_tpu_probe`, `fleet_mira_exec`, `fleet_gcs_ls` | **Heaviest Real Founder Workflow (`p90 = 286` steps in 359-chat audit):** Enforces `CLOUDSDK_ACTIVE_CONFIG_NAME=tpu-ops` (non-expiring SA), `SSH_CONNECTION=1`, `oa-gpu-lease` on Mira (`100.118.76.123`), hard `#14680` prod-VM deny list (`oa-conf-*`, `oa-serve-*` fail-closed), hard OS timeouts, and zero-polling reactive watchdogs. |

---

## 3. Cross-Platform Desktop UX (`apps/psionic-desktop`, Pure-GPU Coalesce Tier-3 — Coax First!)

Following `DESIGN-BIBLE.md` (Darklit v2 `#000000` ground, `Psionic Sans` chrome, `Psionic Mono` code/metrics only, `0` ALL-CAPS labels, `<= 3` words per button, zero WebKit/Electron linkage `otool -L` gate, `< 50 ms` returning cold boot `#15119`) and the **Cross-Platform Coax-First Law** (`docs/master-plan/02-surfaces-and-coalesce.md` §2):

- **Single-Source Coax + Effect Daemon First (Shared Across macOS, Linux, Windows, iOS & Android):** Every new layout rule, popover clip rect, hit-test box, budget-band (`70%`/`85%`/`100%`) + profile-cycling FSM, and slab/glyph emission MUST live in **`runtime/local/ui/ui3d/{composer_chrome,activity_tree,coalesce-ui3d-desktop}.coax`** (`#authority` + `#test` + `0` surviving mutants), while plugin discovery, enable/disable persistence, slash-command dispatch, and `RunBudgetLedger` telemetry live in the **Effect daemon** (`apps/psionic-code` `/api/plugins` & SSE events). Thin macOS Swift (`apps/psionic-desktop/macos/Sources/`) and Linux C++ (`apps/psionic-desktop/linux/src/`) shells ONLY forward raw input/SSE payloads into the Coax C11 ABI and submit Coax-emitted GPU instance buffers — **zero** feature/layout/FSM logic duplicated in Swift or C++.

1. **1-Click Toggle in Plugins Control Center (`/plugins` & Composer `+` Menu):**
   - Serve `psionic/oa-daytoday-dev`, `psionic/oa-issue-closer`, `psionic/oa-chat-forensics`, and `psionic/oa-fleet-ops` from daemon `GET /api/plugins` under a clean **`Day-to-Day Dev`** section — **default `OFF`** until the user enables `Day-to-Day Dev` (enabling `psionic/oa-daytoday-dev` offers one-click enable of all 3 companion plugins). Thin Desktop shells render the Coax-computed plugin list from daemon state without hardcoding macOS-only plugin tables.
2. **Composer Footer Profile & Live GA Cost Chip (Visible ONLY When `psionic/oa-daytoday-dev` Is Enabled):**
   - Author the popover top-Y clip geometry, dynamic `+`-menu height, profile-cycling FSM (`frugal` ↔ `balanced` ↔ `max-speed`), and budget-band threshold transitions (`<70%`, `70%`, `85%`, `100%`) directly inside **`runtime/local/ui/ui3d/composer_chrome.coax`** (`#authority`) so macOS Metal and Linux OpenGL share bit-exact layout and Pass-3 transcript glyphs clip cleanly with zero bleed-through:
     - **Profile Pill** (clickable / `Shift+Tab` cycleable when active): **`Frugal`** (`$0` local-first) · **`Balanced`** (`S1 → Neon / Carbon`, default) · **`Max-Speed`** (aggressive `Neon`/`Carbon` high-effort for budgeted sprints).
     - **Live Escalation & Published-GA Cost Chip:** Displays exact live route + published vendor GA On-Demand list spend for the current session/run (e.g., `S1 · $0.00`, `Neon · $0.29`, `Carbon · $0.22 / $25.00`), sourced directly from `zeratul:escalate`, `zeratul:escalate_done`, and `RunBudgetLedger` SSE/RPC events.
3. **Slash Commands & Activity Tree Clarity (Daemon + `runtime/local/ui/ui3d/activity_tree.coax`):**
   - Register `/daytoday`, `/issue-closer`, `/forensics`, `/handoff`, and `/fleet` canonically in the **Effect daemon** (`apps/psionic-code` command registry, gated on plugin enabled state) so Desktop (macOS & Linux), OpenTUI, Mobile, and Web inherit them automatically without per-OS command tables.
   - Compute S1 pre-survey → S2 `Neon`/`Carbon` handoff card layout (model, reasoning effort, duration, published GA USD cost) inside **`runtime/local/ui/ui3d/activity_tree.coax`**, with thin Swift/C++ hosts strictly submitting the resulting slabs/glyphs.

---

## 4. `$0.00` `ReAnchor` Calibration & `oa.zealot.route-agy` Integration

Instead of shipping hardcoded magic thresholds or training bespoke cartridges from zero traces:
1. **Offline `$0.00` `ReAnchor` Fit on `agy-daytoday-v2` (`DD-1`):**
   - Run `packages/shared/src/{decision-settings,reanchor,decision-calibration}.ts` + `apps/psionic-code/src/systemone/replayOptimizer.ts` over the `359`-chat `agy-daytoday-v2` dataset (strictly 5-fold SHA-256 group-CV by `chatId`, never by turn; `auditPostNullspaceBiasCalibration` run BEFORE `ReAnchor` binning!).
   - Export three signed, content-addressed `DecisionSettingsArtifactV1` JSON profiles (`frugal.json`, `balanced.json`, `max-speed.json`) under `apps/psionic-code/plugins/first-party/oa-daytoday-dev/profiles/` with distinct asymmetric `expected_loss` (`fpCost` / `fnCost`) matrices:
     - **`frugal`:** High `fpCost` on cloud escalation; stays on local `PQ4A`/`Tassadar` unless `P(S2) >= 0.78` or stagnation fires.
     - **`balanced` (default):** Matches our `b71f015b28` Canary-6 sweet spot (`6/6` at `4.57×` lower GA cost than bare Neon): `S1_LOCAL_FAST` stays `$0`, multi-file forensics/audits do `1–2` local S1 pre-survey steps → `Neon (high)` with verbatim read-only pass-through, coupled Coax/TS epics → `Carbon (high)`.
     - **`max-speed`:** Low `fpCost`, high `fnCost` on local delay; escalates complex issues at Round 0/1 to `Neon`/`Carbon (high)` inside the active `RunBudgetLedger` cap, auto-swapping to `frugal` at `85%` spend.
2. **Live Neural Router (`oa.zealot.route-agy.v2` / `v4.zct1`):**
   - Register `oa.zealot.route-agy.v2.zct1` (`sha256: c72d86f6...`, and `v4` once archived from Ironwood) in `packages/agent/src/sidecars/catalog.ts` & `zeratulZealotStack.ts`.
   - When mounted on `:8094`, `controller.ts` uses the `< 2 ms` neural 4-way probabilities filtered through the active `DecisionSettingsArtifactV1` profile, falling back deterministically to `classifyDayToDayEscalationTarget` when `:8094` is offline.
3. **Cartridge Graduation Rule:** Companion plugins (`oa-issue-closer`, `oa-chat-forensics`, `oa-fleet-ops`) reuse `oa.zealot.route-agy` + plugin-specific `ReAnchor` profiles first; fork dedicated `.zct1` weights only after `>= 500` verified `ATIF-v2.0` traces + `probe_0p5` `AUROC >= 0.90` + paired 95% Wald CI lift.

---

## 5. Implementation Waves & E2E Acceptance Gates (`DD-1` → `DD-4`)

| Wave | Scope | Hard E2E Verification Gate |
| :---: | :--- | :--- |
| **`DD-1`** *(Core Seams & `$0` `ReAnchor` Profiles)* | Implement `RunBudgetLedger` (`packages/agent/src/harness/runBudgetLedger.ts`, exact `usd_micros` conservation + `70%`/`85%`/`100%` bands + `max_wall_ms`), optional `agentProfile` slot in `plugin-vnext.ts` + `openagents-plugin-v2.json`, wire `oa.zealot.route-agy.v2.zct1` + `ReAnchor` profile loader (`frugal`/`balanced`/`max-speed`) into `controller.ts` / `zeratulEscalation.ts` + daemon `/api/plugins` & session policy RPC. | `@anomaly/tear` DST proof (`16` concurrent workers racing on `$500`, `0` overspend, `0` leaked timers); `tool.sh wire-check` `0` errors; clamping test proving plugins can never widen user caps; `verify:purity` (`local-psionic`) `4/4` layers + `6/6` smoke green. |
| **`DD-2`** *(Ship All 4 First-Party Plugins)* | Author production `PluginManifestV2` packages under `apps/psionic-code/plugins/first-party/{oa-daytoday-dev,oa-issue-closer,oa-chat-forensics,oa-fleet-ops}/` (`openagents-plugin.json`, `profiles/*.json`, `mods/index.js`, `skills/*/SKILL.md`, `smoke.json`, `tests/contracts.json`, `eval/suite.json`) + register in `defaultCatalog.ts` / `promotedDefaultsCatalog.ts`. | `psi plugin validate` & `psi plugin test` `100%` green on all 4 plugins; negative tests proving `oa-fleet-ops` blocks `oa-conf-*`/`oa-serve-*` (`#14680`) and `oa-issue-closer` refuses `gh issue close` on unverified checkboxes. |
| **`DD-3`** *(Cross-Platform Coalesce Pure-GPU Desktop Integration — Coax First!)* | Author composer popover clip geometry, dynamic `+`-menu height, budget-band (`70%`/`85%`/`100%`) + profile-cycling FSM, and S1→S2 cost-chip / activity-card layout in **single-source `#authority` Coax (`runtime/local/ui/ui3d/{composer_chrome,activity_tree,coalesce-ui3d-desktop}.coax`)**, drive plugin registry & slash commands from daemon `GET/POST /api/plugins`, and wire thin C-ABI call-throughs in `apps/psionic-desktop/{macos,linux}` (default `OFF`, 1-click toggle, `0` duplicated Swift/C++ UI logic). | `coax test` + `coax mutate --changed origin/main` (`0` surviving mutants) on touched `runtime/local/ui/ui3d/*.coax`; build real `PsionicCodeDesktop.app` (`apps/psionic-desktop/build.sh`, `otool -L` **0 WebKit/Electron**); real click/toggle E2E showing clean default window (plugin OFF) → toggle `Day-to-Day Dev` ON → switch `Balanced`/`Max-Speed` → live Zeratul turn displaying live `Neon`/`Carbon` GA cost chip; `0.0%` idle CPU/GPU. |
| **`DD-4`** *(Full `DayToDay-24` Promotion Gate & Dogfood)* | Run full **24-task `DayToDay-24`** sweep (`evals/day-to-day/run-daytoday-eval.mjs --model psionic/zeratul --hybrid`) vs. bare `google/gemini-4-neon` (published vendor GA On-Demand list rates only via `https://openagents.com/api/v1`; run heavy Docker/local sweeps on Mira, never tying up Mac GPU). | **`>= 22/24` (`>= 91.7%`)** pass rate on `DayToDay-24`, tying or beating bare `Neon` on accuracy, **`>= 40%` lower published vendor GA list cost** than bare `Neon`, **`>= 2×` faster** `S1_LOCAL_FAST` latency, and signed receipt archived in `evals/day-to-day/results/`. |
