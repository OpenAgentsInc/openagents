# The OpenAgents Master Plan

**Status:** Canonical Program Master Plan  
**Date:** `2026-12-28`  
**Canonical Baseline:** `OpenAgentsInc/openagents` `origin/main` @ `479bd409b4` (`b71f015b28` Zeratul hybrid shipped) · `OpenAgentsInc/psionic` `origin/main` @ `cc302faa` (`0` open issues)  
**Source Programs Synthesized:**
- **Intelligence & Sovereign Execution (`Zeratul`, `Zealot`, `Dragoon`, `Tassadar × Fenix`, Dual Ironwood TPU7x, `DayToDay-24`)** — [01-intelligence-and-zeratul.md](./01-intelligence-and-zeratul.md)
- **100% Coalesce 4-Surface Continuum & Unified Onboarding (Epic `#15128`, `M1–M3`, `M6`)** — [02-surfaces-and-coalesce.md](./02-surfaces-and-coalesce.md)
- **Open-Source Cloud Tiers, `70/20/10` Tool Gateway & 5-Lane Bitcoin Flywheel (`#15123`, `#15124`, `#15126`, `#14985`)** — [03-economy-and-bitcoin-flywheel.md](./03-economy-and-bitcoin-flywheel.md)
- **Stack Sovereignty: Retiring Convex & Confect onto Effuse + Coalesce (Epic `#15140`, `EC-M0 → EC-M5`)** — [04-infrastructure-effuse-sovereignty.md](./04-infrastructure-effuse-sovereignty.md)
- **Master Execution Roadmap, Parallelism DAG, Open-Issue Ledger & Owner Gates** — [05-execution-roadmap-and-gates.md](./05-execution-roadmap-and-gates.md)
- **Post-Quantum Privacy (`OA3E v3`), Data Rights, Confidential TEEs, Nostr & Sovereign Agents** — [06-security-privacy-and-open-protocols.md](./06-security-privacy-and-open-protocols.md)
- **Demand-First Go-To-Market, "Agentic npm", Operator Assurance (`Fire Loop`) & Long-Horizon Expansion** — [07-gtm-network-effects-and-long-horizon.md](./07-gtm-network-effects-and-long-horizon.md)
- **Full Anthropic Stack Parity, Frontier Harness Laws & Anti-Patterns** — [08-anthropic-parity-and-harness-laws.md](./08-anthropic-parity-and-harness-laws.md)

---

## 1. The Thesis: One Sovereign, Open-Source Organism

Today's AI coding tools are trapped in four structural compromises:

1. **Monolithic KV-cache chatbots:** Every trivial file search, log filter, safety check, diff merge, and arithmetic calculation is forced through a slow, expensive cloud frontier model one token at a time.
2. **Fragmented, bloated app surfaces:** Teams maintain forked Electron, SwiftUI, Jetpack Compose, and React codebases that burn gigabytes of RAM, flash loading spinners on cold boot, and diverge in behavior.
3. **Closed vendor lock-in & fragile glue:** Proprietary SaaS databases, multi-repo deploy locksteps, and opaque tool gateways separate local developer power from hosted collaboration.
4. **Zero-revshare ecosystems:** Closed plugin stores and proprietary model providers capture 100% of subscription revenue while paying `$0` to the tool authors, trace contributors, hardware operators, and trainers who actually make the agent smarter.

**OpenAgents replaces all four compromises with a single, vertically co-designed, 100% open-source organism centered on Psionic Code:**

- **Brain (`Psionic Agent Zeratul`):** Splits coding intelligence into **millisecond on-device System One reflexes** (`Zealot-96M`/`350M` + stackable orthogonal `ZCT1` cartridges + `Zealot-PRM`), **exact in-weights/C11 computation** (`Fenix × Tassadar` `FTE-v1.1` `/dev/tassadar` + `<1 ms` `cowfs`), **fast local mechanical specialists** (`Dragoon` `DFlash2`/`Compact`/`Apply`/`Think`/`Repair`/`Eval`/`UI-Jarvis`), **local `PQ4A`** execution, and **proactive hybrid System Two escalation** (`Gemini 4 Neon` / `Carbon` via `https://openagents.com/api/v1`, Pylon Swarm, and ACP harnesses) over manually crafted `1K–4K` micro-contexts.
- **Body (`100% Coalesce` across 4 Surfaces):** One unified codebase (`Effect 4.2.0` + `@openagentsinc/ui` + `#authority` Coax C11 + pure-GPU shaders) driving **OpenTUI CLI** (`apps/psionic-code`), **Pure-GPU Zero-WebKit Desktop** (`apps/psionic-desktop`, `0.0%` idle CPU/GPU), **React-free Web & `--serve`** (`apps/web`), and **Offline/Paired Mobile** (`apps/psionic-mobile` with `120 Hz` native Metal voice).
- **Nervous System (`100% Effuse + Coalesce`):** Retiring 100% of self-hosted Convex and Confect (`63` tables, `348` functions, `292` touchpoints, `oa-convex-1`, and `Convex-before-Vercel` lockstep) onto our own pure Effect v4 full-stack framework (`@openagentsinc/effuse`) backed directly by Cloud SQL PostgreSQL 17 (`khala-sync-pg`) + `node:sqlite` locally and a single stateful Cloud Run origin.
- **Metabolism (4-Tier Open-Core Ladder + Thin Core, Monetized Edges + USD → Bitcoin Flywheel):** OpenAgents stays 100% open source with BYOK and `$0` local support while monetizing through a **4-tier commercial ladder** (**Tier 1:** `$0 / $20 / $100 / $200` USD subscriptions with `+10%` bonus credits, rollover caps, and Zero-Key Hosted Tool Gateway; **Tier 2:** Dedicated `$0`-idle Always-On Cloud Agents + Local↔Cloud transfer; **Tier 3:** Zero-seat-tax Team Intelligence & Shared Team Skill Libraries; **Tier 4:** Sovereign Enterprise dedicated agent identity & `--zdr` TEEs), reinforced by **persistent 1-level referral revenue sharing (`referral_kickback`)** and edge-plugin demand wedges (**Autopilot Sites**, **Agentic CRM / Lead Gen**, and **The Forum**). Core stays permanently thin; vertical connectors live outside core as `70/20/10` plugins, while an automated **`25%` gross-margin `L0` Bitcoin treasury** pays seven contributor classes via zero-fee **Breez Spark `0.32.0` L2**, audited live on `openagents.com/explorer`.

```mermaid
flowchart TB
    BUY["Mainstream USD Demand (Stripe USD -> CreditLedgerService)<br/>Free $0 (+$5 Starter) · Plus $20 · Super $100 · Ultra $200 · PAYG · Enterprise"]
    SURF["4-Surface 100% Coalesce Continuum (Zero React · Zero WebKit Desktop)<br/>OpenTUI CLI · Pure-GPU Desktop · CoalescePage Web · 3-Path Mobile"]
    BRAIN["Psionic Agent Zeratul (Hybrid S1 -> S1.5 -> S2)<br/>Zealot 96M/350M + ZCT1 · Fenix x Tassadar (FTE-v1.1) · Dragoons · PQ4A + Neon/Carbon"]
    INFRA["100% Owned Effuse + Coalesce Backend (Zero Convex/Confect)<br/>Cloud Run Origin -> khala-sync-pg (PG17) + /_effuse/ws + SigV4 Storage"]
    CLEAR["#authority Dual-Ledger Clearing (0 Dust Loss · Empirical Proof Only)<br/>70/20/10 Plugin DAG · 1-Level referral_kickback · 25% L0 Treasury · Swarm Settlement"]
    BTC["7 Contributor Classes Paid Real Bitcoin (0-Fee Breez Spark 0.32.0 L2)<br/>Plugins · Traces · Cartridges · W4/W5 DiLoCo · Validators/Bugs · Pylon · Referrals"]
    EXP["openagents.com/explorer (All 23 txKinds · realBitcoinMoved: true)"]

    BUY --> SURF
    SURF --> BRAIN
    SURF --> INFRA
    INFRA --> CLEAR
    BRAIN --> CLEAR
    CLEAR --> BTC
    BTC --> EXP
    BTC -. "Better Zealots, Dragoons, Plugins & Lower Swarm COGS" .-> BRAIN
    BRAIN -. "Faster, Cheaper, Higher-Accuracy Agent Beats Frontier Alone" .-> BUY
```

---

## 2. Our Tech Stack (What Every Layer Is)

OpenAgents deliberately owns every layer of its stack from GPU shaders up to the web/mobile framework so there are no Electron wrappers, no React virtual-DOM bottlenecks, no forked SwiftUI/Compose apps, no Python ML shipping dependencies, and no third-party SaaS database lock-in:

```mermaid
flowchart TB
    PROD["Product Layer: Psionic Code + Psionic Agent Zeratul<br/>OpenTUI CLI · Pure-GPU Desktop (macOS/Linux) · Coalesce Web · Mobile (iOS/Android)"]
    COAL["Layer 2 — Coalesce (@openagentsinc/coalesce)<br/>Cross-platform GPU UI (Tier 1-3) · Dual-Plane Native Bridge (psionic://shm/) · #authority Coax · 3-Tier PsionicService ML"]
    EFF["Layer 1 — Effuse (@openagentsinc/effuse)<br/>Standalone React-free Effect 4.2.0 Full-Stack Web Framework (HTTP, SSR, SQL/ORM, LiveQuery WS, Workflows, Storage, AI)"]
    TS["TypeScript + Effect 4.2.0 + @openagentsinc/ui (effect/ui/html, Psionic/Darklit/Arcade themes)"]
    PSI["Psionic (OpenAgentsInc/psionic) + Fenix x Tassadar<br/>Pure-Coax ML Engine (Metal 4 / CUDA NVFP4 / Cloud TPU PJRT / CPU) · Zealot · Dragoon · PQ4A · OARP1/cowfs + /dev/tassadar"]
    COAX["Coax (OpenAgentsInc/coax)<br/>Compiled Systems & GPU Language (#test, #forall, #authority 0-mutant proofs -> C11 / Wasm / Metal / CUDA / WGSL / SPIR-V)"]
    INFRA["Infra & Settlement<br/>Cloud Run + Cloud SQL PostgreSQL 17 (khala-sync-pg) + GCS · Stripe USD Credits (Buyers) · Breez Spark 0.32.0 Bitcoin L2 + Nostr (Contributors)"]

    PROD --> COAL
    COAL --> EFF
    EFF --> TS
    COAL --> PSI
    PSI --> COAX
    EFF --> INFRA
```

- **What is Coax?** Our compiled systems and GPU programming language (`OpenAgentsInc/coax`). Compiles one source file to C11, Wasm, Apple Metal, NVIDIA CUDA, WebGPU (`WGSL`), and Vulkan (`SPIR-V`), with compile-time verification (`#test`, `#forall`) and `#authority` mutation testing (zero surviving mutants) for money, security, admission, and GPU UI physics.
- **What is Psionic?** Our pure-Coax ML inference and training engine (`OpenAgentsInc/psionic`) — zero Python/PyTorch in production — executing and training models natively on Apple Metal 4, NVIDIA Hopper/Blackwell CUDA, Cloud TPU PJRT, and CPU.
- **What is Effuse (`@openagentsinc/effuse`)?** **"Laravel for Effect v4."** A standalone, React-free TypeScript full-stack web framework built purely on **Effect `4.2.0`** (its only runtime dependency is `"effect"`, with **zero** Coax, Psionic, or native dependencies). Handles HTTP routing, `EffusePage` SSR/SPA, PostgreSQL/SQLite/MySQL ORM & migrations, realtime WebSockets (`LiveQuery` + broadcast backplanes), auth/policies, queues, crons, 5-table durable workflows, S3/GCS storage, and provider-agnostic AI. *(Retires Convex and Confect in Epic `#15140`.)*
- **What is Coalesce (`@openagentsinc/coalesce`)?** Our **Layer-2 cross-platform GPU, native-host, and ML application framework** composed cleanly atop Effuse without duplicating any web/DB code. Coalesce adds:
  1. **Multi-theme `@openagentsinc/ui` + 3-Tier GPU rendering** (Tier 1 browser WebGPU `<GpuCanvas>`, Tier 2 zero-copy native Metal/Vulkan underlays, and Tier 3 `120 Hz` Pure-GPU apps like `apps/psionic-desktop` with zero WebKit/Electron);
  2. **Dual-plane native bridge** (`CoalesceControlPort` schema-typed JSON RPC + `CoalesceBinaryPort` zero-copy `psionic://shm/` shared memory for audio, tensors, and diffs) backed by thin OS shells (`<= 3,000` LOC/OS);
  3. **`#authority` Coax C11 admission kernels & single-source shaders** (`.coax` → `.wgsl`/`.metal`/`.spv`, `OA3E` v3 PQ E2EE, `PMU1` signed OTA); and
  4. **3-tier `PsionicService` ML routing** (`LocalOnDevice` → `PairedHost` → `OpenAgentsCloud` at `https://openagents.com/api/v1`).
- **What are `Zeratul`, `Zealot`, `Dragoon`, `PQ4A`, `Fenix`, and `Tassadar`?**
  - **`Zeratul`** is our flagship co-designed coding agent (`/agent zeratul`) in Psionic Code.
  - **`Zealot`** (`96M`/`350M`) is our from-scratch bidirectional **System One** decision encoder (`~2 ms` probes, stackable orthogonal `ZCT1` cartridges, `Zealot-PRM` critic).
  - **`Dragoon`** (`300M`) is our family of fast local mechanical specialists (`DFlash2` block drafter, `Compact`, `Apply`, `Think`, `Repair`, `Eval`, `UI-Jarvis`, `Tassadar`).
  - **`PQ4A`** (`Qwen4-35B-A3B` + surgical LoRA) is our default local MoE coding executor.
  - **`Fenix`** is our `~6 MiB` `OARP1` single-HTTP copy-on-write repo sandbox (`FenixNS` + `<1 ms` `cowfs`), and **`Tassadar`** (`/dev/tassadar`) is our deterministic C11/Wasm exact-computation VM and `220 MB` neural compiler mounted inside Fenix.

---

## 3. Non-Negotiable Architectural & Economic Laws

Every milestone, PR, benchmark, and deployment under this Master Plan obeys these hard laws (enforced by `AGENTS.md`, `INVARIANTS.md`, `pre-push` hooks, and `#authority` Coax mutation testing):

1. **Core Product & Universal Permission Default:** The core product is **Psionic Code** (`apps/psionic-code`, `apps/psionic-desktop`, `apps/psionic-mobile`, `apps/web`). Default `permissionMode` is **always** `bypassPermissions` (`Allow all`) across every surface and fresh session.
2. **100% Coalesce & Coax-First Cross-Platform UI — ZERO Fat Swift / Kotlin / C++ (`#15083`, `#15140`):** We build **cross-platform** products (`macOS`, `Linux`, `Windows`, `iOS`, `Android`, `Web`). Shared domain, daemon, plugin, auth, and Web/DOM logic lives in **Effect `4.2.0` TS** (`packages/*`, `apps/psionic-code`, `apps/web`); ALL Pure-GPU Desktop & Mobile layout, popover/clip math, hit-testing, widgets, theme tokens, UI/budget/profile/approval FSMs, `#authority` policy, and multi-target shaders (`.wgsl`/`.metal`/`.spv`) live in **single-source Coax** (`runtime/local/ui/ui3d/*.coax`, `runtime/local/coalesce/*.coax`, `runtime/local/mobile/*.coax`). Platform `.swift`/`.kt`/`.c`/`.cpp` shells are strictly thin hardware/windowing/swapchain/glyph-atlas/IME-airlock/Keychain shims (`<= 3,000` LOC/OS target) — **NEVER write product screens, layout math, state machines, plugin registries, slash-command parsers, or daemon reducers in Swift, Kotlin, or C++** (nor SwiftUI, UIKit, AppKit, Jetpack Compose, or React). Desktop (`apps/psionic-desktop`) has **zero** WebKit/JavaScriptCore/Electron linkage (`otool -L` gate) and `< 50 ms` zero-flash returning cold boot (`#15119`). Backend retires 100% of Convex/Confect onto `@openagentsinc/effuse` + `@openagentsinc/coalesce`.
3. **100% OpenAgents Cloud Routing & Mode-1 Local Purity:** `--local` builds pass `verify:purity` with `0` hardcoded cloud hostnames. `100%` of cloud Google/Gemini calls (`google/gemini-4-{neon,carbon,hydrogen}`, etc.) route strictly through `https://openagents.com/api/v1` (never direct Google/Vertex endpoints or `GEMINI_API_KEY`).
4. **Honest Benchmark Pricing (Published Vendor GA List Rates Only):** Every benchmark, eval, leaderboard, `experiment_ledger.jsonl` row, and report prices third-party models strictly at published vendor GA On-Demand list rates (`Neon`: `$3.00/$0.15/$15.00`, `Carbon`: `$4.00/$0.20/$20.00`, `Helium`: `$1.50/$0.075/$7.50` per `1M` tokens in `packages/agent/src/tbench/tbenchPareto.ts`) — never discounted wholesale/credit rates.
5. **Two-Ledger Currency Boundary & Zero Fake Incentives:**
   - Buyer/billing UI displays **USD credits only** (`$20.00`, `usd_micros`, `pnpm design:lint:check` — zero `sats`, `Bitcoin`, or `Wallet` strings in v1 buyer UI).
   - Contributor settlement is **Bitcoin-only** (zero-fee Breez Spark `0.32.0` L2 / Lightning / Bitcoin L1 — zero stablecoins or altcoins).
   - **Zero presence pay:** `NIP-XP` is strictly non-monetary (`monetaryValueAlwaysZero: 0`); every satoshi requires verified cryptographic or empirical proof.
6. **Done = Real Installed Artifact Works E2E:** Unit tests, mocks, and static PNGs are necessary but insufficient. Owner-blocked prerequisites (`NEEDS_OWNER.md`) stay truthfully open — never stubbed or fake-closed.
7. **Hardware & Production Serving Isolation (`#14680`, `#14688`):** Never stop, benchmark, or compile on live prod TEE/TPU serving VMs (`oa-conf-*`, `oa-serve-*`). Never bypass `/tmp/psionic-metal-heavy.lock` or saturate local macOS Metal during multi-agent work.
8. **Thin Core, Monetized Edges:** Keep Psionic Code core permanently lightweight (fast launch, compact static core toolset + lazy 2-tool discovery, zero default-ON hidden generative loops, zero chat-platform or lifestyle bloat). Vertical integrations thrive outside core as signed, eval-gated plugins earning `70/20/10` royalties.

---

## 4. State of the Union Scorecard (`2026-12-28`)

| Pillar | Shipped & Verified on `origin/main` | Executing Live Right Now | Owner-Gated (`NEEDS_OWNER.md`) |
| :--- | :--- | :--- | :--- |
| **1. Intelligence (`Zeratul` + Ironwood)** | `Dragoon-Tassadar v6.3` **`640/640` (`100.0%`)** bit-exact across 20 domains · `PRM v4.10` **first-ever `+20.02 pp`** lift (`AUC 0.8782`, `Brier 0.1204`) · `Round 19` record **`755` passes (`234` 2-turn repairs → `52,060` execs)** · `PQ4A v67` **`110/200`** (`28/40` `r6_40`) · `DayToDay-24` mined from `359` chats (`1f76eef064`) & **hybrid Neon/Carbon fix SHIPPED (`b71f015b28`: Canary-6 `6/6` `34/34` at `$1.11` vs. bare Neon `$5.08`, `4.57×` cheaper)** · `ui-nav v1` + `UI-Jarvis v1.12` (`#15092` CLOSED) · `dictation-clean v1` (`#15075` CLOSED) · `ZP-08` `sm_120a` + `PPLX-Decider` (`psionic` = `0` open) · iPhone 17 Pro Max Metal voice (`63.5 ms` / `20.2 ms`) | Dual 7d Ironwood TPU7x (`336h`, 100% util): Chip #1 Wave 77 (`PRM v4.11-R19` on `52,060` execs → `Dragoon-Apply v4.5` w/ `R15..R19` repairs; `Think v6.1` & `route-agy v2/v3` archived) · Chip #2 Wave 37 (`PQ4A v68-2048ctx-R19` on `2,759` pairs + SVD soups) · Full 24-task `DayToDay-24` sweep & `$0` `ReAnchor` router calibration | Android `adb` physical device run (`#15074`/`#15076`/`#15077`) · Optional Fireworks AI billing cap (`HTTP 412`) |
| **2. Surfaces (`Coalesce` + `#15128`)** | `#15119` **CLOSED** (`psionic.perf-receipt.v1`: macOS `101 ms` / Linux `61 ms` TTFF, `1.87 ms` key P95, `0.0%` idle CPU/GPU `6854b16d93`) · Coalesce Tier-3 Pure-GPU Desktop Waves C8–C12 (`#15114`–`#15118` CLOSED) · Mobile Wave V1–V4 iOS hardware verified | Epic **`#15128`** (`#15120`–`#15127`, `97dd1754` Teamwork): All 8 issues implemented & committed across Waves 1–3 in `oa-epic-15128`; finishing Stage 3 Repair & Parallel Final Gates before push to `origin/main` | Apple APNs `.p8` + Android FCM credentials on `notify.openagents.com` (`#15036`) |
| **3. Economy (USD → Bitcoin)** | `CreditLedgerService`, `capability-receipt-v1` (`70/20/10`), `swarmDualLedgerSettlement`, `packages/wallet` (Spark L2), `packages/trace-seller` (`Dave`), `/explorer` foundation | Epic **`#15128`** Waves 1–3 (`#15123` `$0/$20/$100/$200` + `25%` `L0` treasury, `#15124` `/api/v1/tools` `70/20/10` gateway, `#15126` Breez Spark `0.32.0` + `<5 ms` `ComputeGovernor` + 5 `[LIVE]` Earn lanes + Coalesce `/explorer`) | Funded live mainnet Spark L2 settlement sign-off (`#14985`) |
| **4. Infrastructure (`Effuse` + `#15140`)** | Full Convex/Confect audit (`24baa82980`) · **`EC-M0` (`#15129`) CLOSED** (`3a8340cf8c`, runtime/driver/LiveClient/Storage hardening) · **`EC-M1` (`#15130`) CLOSED** (`5748599db3`, 63-table SQL schema, migrations, `storage_blobs`, Convex JSONL/blob importer) | Epic **`#15140`** (`/goal` in `d26dc645`): Wave 2 (`EC-M2a..d` `#15131`–`#15134`, 4 parallel domain ports) → Wave 3 (`EC-M3a..c` `#15135`–`#15137`) → `EC-M4` (`#15138`) → `EC-M5` (`#15139`) | Production `< 5 min` write-fenced cutover window & `oa-convex-1` teardown (`EC-M4`/`M5`) |

---

## 5. How to Read This Master Plan

| Chapter | Focus | Canonical Companion Specs |
| :--- | :--- | :--- |
| [**01 — Intelligence & Zeratul**](./01-intelligence-and-zeratul.md) | `Zeratul` paradigm flip, 4-tier System One/Two fleet, `Fenix × Tassadar` (`FTE-v1.1`), Dual Ironwood TPU7x records, TB 4.1 "Babe Ruth" shot, and `DayToDay-24` Antigravity replacement | [Zeratul Spec](../psionic/2026-12-23-zeratul-system-one-agent-spec.md) · [Ironwood 336h Plan](../psionic/2026-12-23-ironwood-7d-168h-compute-plan.md) · [Fenix × Tassadar](../psionic/2026-12-26-fenix-wanix-tassadar-execution-env-spec.md) · [DayToDay-24](../psionic/2026-12-28-zeratul-day-to-day-antigravity-benchmark.md) |
| [**02 — Surfaces & Coalesce**](./02-surfaces-and-coalesce.md) | 100% Coalesce architecture (`#15083`), all 4 surfaces, `#15119` instant-launch ratchet, unified `/api/setup/*`, `/api/auth/*`, `/api/local-models/*`, remote GPU `DesktopHostHub`, and 3-path Mobile continuum | [Coalesce Spec](../mobile/coalesce-spec.md) · [Mobile Spec](../mobile/psionic-code-mobile-spec.md) · [Compressed Repo Sandbox](../mobile/2026-12-26-mobile-compressed-repo-sandbox-spec.md) · [DESIGN-BIBLE](../design/DESIGN-BIBLE.md) |
| [**03 — Economy & Bitcoin Flywheel**](./03-economy-and-bitcoin-flywheel.md) | Two-ledger currency boundary, USD subscription tiers + `25%` `L0` treasury, open-source `/api/v1/tools` `70/20/10` plugin clearing, 5 `[LIVE]` Bitcoin Earn lanes, `<5 ms` `ComputeGovernor`, and `/explorer` | [Earn Mode Spec](../earn/earn-mode-psionic-code-spec.md) · [Distributed Zealot Training](../psionic/2026-12-21-earn-distributed-zealot-training-plan.md) · [One Organism Roadmap](../psionic/2026-12-11-one-organism-unified-roadmap.md) |
| [**04 — Infrastructure & Effuse Sovereignty**](./04-infrastructure-effuse-sovereignty.md) | Full retirement of self-hosted Convex + Confect (`63` tables, `348` fns, `oa-convex-1`) onto `@openagentsinc/effuse` + `@openagentsinc/coalesce` on `khala-sync-pg` and stateful Cloud Run (`EC-M0 → EC-M5`) | [Convex Retirement Audit](../audits/2026-12-28-convex-confect-to-effuse-coalesce-migration-audit.md) · [REPO-MAP](../REPO-MAP.md) |
| [**05 — Execution Roadmap & Gates**](./05-execution-roadmap-and-gates.md) | Unified cross-program parallelism DAG, complete live ledger of all `27` open issues (`0` in `psionic`), `NEEDS_OWNER.md` gates, and Now → Jan 2027 → Q1 2027 → Horizon 3 milestones | [NEEDS_OWNER.md](../../NEEDS_OWNER.md) · [INVARIANTS.md](../../INVARIANTS.md) · [DEPLOY.md](../../DEPLOY.md) |
| [**06 — Security, Privacy & Open Protocols**](./06-security-privacy-and-open-protocols.md) | Four explicit trust-boundary tiers (`--local`, `OA3E v3` post-quantum E2EE, `--zdr` Confidential TEE, CMEK), opt-in trace data rights, Nostr open registries (`NIP-06/35/MKT/PYLON/OPT/SOV`), `BEP-52` multipolar weights, and defensive security rigor | [Dave Runbook](../sovereign-agents/dave-daemon-runbook.md) · [Transcripts Archive](../transcripts/README.md) |
| [**07 — GTM, Network Effects & Long Horizon**](./07-gtm-network-effects-and-long-horizon.md) | Demand-first GTM, **The "Declaude" Initiative** (drop-in Anthropic stack replacements), Reed's Law & "agentic npm" generalization gates, operator inspectability (`ProductSpec`/`Assurance`/`Fire Loop`), accepted-outcome markets, and scoped Horizon 2–3 tracks | [Declaude Initiative](../anthropic/declaude-initiative.md) · [Company-Aligned Operators](../pro/COMPANY_ALIGNED_OPERATORS_SPEC.md) · [Robotics Notes](../transcripts/robotics-show-notes.md) |
| [**08 — Anthropic Parity & Harness Laws**](./08-anthropic-parity-and-harness-laws.md) | Complete 10-domain Anthropic stack parity matrix, 8 convergent frontier harness laws (KV-prefix stability + dual-mode `Zeratul`, lazy MCP gateway, confined `Code Mode`, prepare-ahead compaction + 6h offline-wait, subagent receipts, `async_rewake`, signed plugin sandboxes), and explicit anti-patterns rejected | [Declaude Initiative](../anthropic/declaude-initiative.md) · [Claude Code Book](../books/claude-code/README.md) · [Psionic Code](../../apps/psionic-code/README.md) |
