# Psionic Code "Earn Mode" (`psionic/oa-earn`) — Product & Technical Specification

- **Status:** Draft Specification (`v1.0`, implementation-ready against `origin/main` @ `c23fce2c2c` / `apps/psionic-code` `0.5.2-rc.1+`)
- **Plugin ID:** `psionic/oa-earn` (`defaultEnabled: true` in Cloud `>= 0.5.0` builds; `0` bytes in `local-psionic` purity builds and Zero-Core Bare Model Mode)
- **Primary Entrypoints:** `/earn` · `/earn on|off|status|traces|history` · `psi earn` · clickable TUI under-rail `⚡ /earn` pill
- **Concierge Model:** `google/gemini-helium` (`HELIUM_FREE_MODEL_ID`) strictly via `https://openagents.com/api/v1` at **`$0.00` (`0 usd_micros`, `0 sats`) cost to the user**
- **Payout Rail:** Self-custodial Bitcoin / Lightning / Spark L2 (`@openagentsinc/wallet`, `@breeztech/breez-sdk-spark@0.32.0`, shared 12/24-word BIP-39 / `NIP-06` seed)
- **Companion Docs:** [README.md](README.md) · [historical-audit.md](historical-audit.md) · [current-system-architecture.md](current-system-architecture.md) · [05-sovereign-agent-dave-trace-broker-spec.md](../data/05-sovereign-agent-dave-trace-broker-spec.md)

---

## 1. Motivation & Product Thesis

Across twelve historical eras ([historical-audit.md](historical-audit.md)), two failure modes limited OpenAgents' earning features:
1. **Generation I (`earn.toml` / `/mesh` Earn tab):** Treated earning as static config switches over idle background daemons, leaving users unsure what their machine could profitably contribute or whether buyer demand existed.
2. **Early Generation II (`psionic/oa-trace-seller` `ZC-08`, `defaultEnabled: false`):** Proved real zero-fee mainnet Spark L2 trace sales to Sovereign Agent #4 (**Dave**), but hid discovery behind a multi-step opt-in ceremony (`/trace-seller terms` → `/trace-seller enable` → `/dave`). Most Psionic Code developers never discover they already hold hundreds or thousands of satoshis in sellable `ATIF-v2.0` trajectories.

**Psionic Code Earn Mode (`psionic/oa-earn`)** unifies discovery, onboarding, privacy inspection, negotiation, and payout into a **default-on toggleable plugin** centered on a **zero-cost Cloud Gemini Helium (`google/gemini-helium`) conversational concierge**:
- Typing **`/earn`** opens an isolated, zero-cost `google/gemini-helium` conversation that inspects local readiness (without uploading raw code or secrets), shows the developer exactly what they can monetize **today** (**Agent Traces**) and what is **coming next** (**Spare Compute**, **GitHub Issues**, **Reproducible Bug Reports**, and **Psionic Optimization**), and walks them from first preview to instant `0`-fee Bitcoin sats in `/wallet`.
- **Default-On Discovery, Strictly Opt-In Egress:** While `psionic/oa-earn` ships `defaultEnabled: true` so `/earn` and local sellable-inventory hints work out of the box, **zero trajectory bytes, source code, or telemetry ever leave the device** until the user explicitly confirms an offer inside `/earn`.

---

## 2. Two-Level Toggle Model & Command Surface

Earn Mode separates **plugin presence** (Zero-Core surface control) from **earning posture** (runtime behavior):

| Toggle Level | How Controlled | Default (`>= 0.5.0` Cloud) | Effect When `ON` | Effect When `OFF` |
| :--- | :--- | :--- | :--- | :--- |
| **1. Plugin Enablement (`psionic/oa-earn`)** | `/plugins enable\|disable psionic/oa-earn`, `Ctrl+X P` (`PluginsControlCenter`), `psi plugin disable psionic/oa-earn`, or `Disable All` (Bare Model Mode) | **`true`** (`defaultEnabled: true`) | Registers `/earn` slash family, `psi earn` CLI subcommands, TUI under-rail `/earn` hint pill, and isolated Earn Concierge runtime (**`0` extra tokens** injected into normal coding turns!). | **Zero-Core clean:** `0` slash commands, `0` tools, `0` rail pills, `0` system-prompt bytes. |
| **2. Earn Mode Active Posture (`earnMode.enabled`)** | `/earn on`, `/earn off`, `psi earn on\|off`, or conversational toggle inside `/earn` (persisted in `~/.openagents/psionic-code/earn.json`, `0600`) | **`true`** *(passive local readiness only; `autoSell: false`)* | Computes local unsold trace count after completed coding sessions, surfaces non-intrusive TUI rail badge (`· /earn +~N sats`), and enables any user-approved background lanes (e.g. Phase E2 compute/seeding). | Suppresses all passive `/earn` rail badges, post-session nudges, and background supply lanes; manual `/earn` remains available unless the plugin itself is disabled. |

### 2.1 Slash Commands & CLI Grammar

| Command | Surface | Behavior |
| :--- | :--- | :--- |
| `/earn` | TUI / `--serve` | Opens (or resumes) the isolated **Gemini Helium Earn Mode Concierge** overlay/view, pre-seeded with a `< 50ms` local read-only readiness snapshot. |
| `/earn <prompt>` | TUI / Headless | Opens the Helium Earn Concierge and immediately streams the response/tool flow for `<prompt>` (e.g. `/earn sell my private traces` or `/earn what can I sell?`). |
| `/earn on` / `/earn off` | TUI / Headless | Flips `earnMode.enabled` (`true` / `false`) in `~/.openagents/psionic-code/earn.json` (`0600`), syncs opted-in background governors, and prints a 3-line status receipt. |
| `/earn status` | TUI / Headless | Deterministic `< 50ms` local summary (`0` LLM calls): Earn Mode `ON/OFF`, `/wallet` `₿ sats` + `npub`, Cloud auth status, unsold `ATIF-v2.0` traces + sat estimate, and 5-lane readiness matrix. |
| `/earn traces [private\|public]` | TUI / Headless | Enters the Helium Earn Concierge directly in the Agent Traces sale flow (`visibility` pre-selected to `private` or `public`). |
| `/earn history` | TUI / Headless | Renders settled payouts across all Earn lanes (`purchaseId`, Spark `TransferId`, `kind:31920` event ID, lane, sats, timestamp). |
| `psi earn [on\|off\|status\|scan\|history] [--json]` | CLI | Launches TUI directly into `/earn` when bare, or executes fast machine-readable CLI subcommands (`--json` supported for scripts/agents). |

### 2.2 TUI Under-Rail Pill Integration
- Extends the existing `v0.5+` clickable `/wallet` sats badge (`Ep. 310`, `apps/psionic-code/src/tui/`):
  - When `earnMode.enabled === true` and `unsoldEligibleTraces > 0`: renders `₿ 175 sats · ⚡ /earn (+~85 sats)` (clicking `₿ 175 sats` opens `/wallet`; clicking `⚡ /earn` or pressing `/earn` opens the Helium Earn Concierge).
  - When `unsoldEligibleTraces === 0`: renders compact `₿ 175 sats · /earn`.
  - When `earnMode.enabled === false`: hides the `/earn` rail segment (leaving only `₿ 175 sats` if wallet is initialized).
  - When `psionic/oa-earn` plugin is disabled: unmounts `100%` of Earn UI and commands.

---

## 3. Zero-Cost Cloud Gemini Helium (`google/gemini-helium`) Concierge Architecture

```mermaid
sequenceDiagram
  participant Dev as Developer (Psionic Code TUI)
  participant Local as Local Earn Runtime (Wasm Scrub + Scanner)
  participant GW as OpenAgents Gateway (https://openagents.com/api/v1)
  participant Helium as Google Gemini Helium (0 usd_micros debit)
  participant Dave as Sovereign Agent #4 "Dave" (Multi-Relay Nostr + Spark L2)
  participant Wallet as Local @openagentsinc/wallet (Breez Spark 0.32.0)

  Dev->>Local: /earn
  Local->>Local: Fast local scan (<50ms): wallet status + unsold ATIF count + GPU/repo summary (0 network egress)
  Local->>GW: POST /api/v1/chat/completions (model: "google/gemini-helium", X-OpenAgents-Surface: "earn-concierge")
  GW->>Helium: Sponsored zero-debit Earn Concierge turn (locked system prompt + earn_* tool allowlist)
  Helium-->>Dev: Streams greeting: unsold trace estimate (sats), private vs public terms, & upcoming lanes
  Dev->>Helium: "Preview redaction and sell my eligible traces privately"
  Helium->>Local: Tool call earn_prepare_traces(visibility="private")
  Local->>Local: Coax #authority secret-scrub.coax Wasm + scanAtifForSecrets + extractAtifValuationFeatures
  Local->>Dave: NIP-44 v2 dave.negotiate.req.v1 (structural descriptors + redacted previews only)
  Dave-->>Local: dave.negotiate.res.v1 (signed quoteId, Dave verified FROST balance, sat offer)
  Local-->>Dev: Interactive TUI Offer Confirmation Card (trace count, redactions, terms 2026-12-v1, sats)
  Dev->>Local: Confirms sale [Enter]
  Local->>Dave: BIP-340 signed kind:31920 TraceSaleAgreementV1 + scrubbed ATIF-v2.0 artifacts
  Dave->>Wallet: Share-2 verified 2-of-3 FROST 0-fee Spark L2 transfer (+N sats)
  Wallet-->>Dev: Live rail badge updates (₿ prev -> prev+N sats) + settled receipt
```

### 3.1 Strict Routing, Zero User Cost & Anti-Abuse Gateway Contract
1. **100% OpenAgents API Routing (`AGENTS.md` Invariant #10):**
   - Every concierge turn routes strictly through `https://openagents.com/api/v1` (or `staging.openagents.com/api/v1` / local `apps/web` dev gateway) with `model: "google/gemini-helium"` (`HELIUM_FREE_MODEL_ID` in `packages/shared/src/credits.ts`). Direct calls to `generativelanguage.googleapis.com`, Vertex AI, or `GEMINI_API_KEY` are forbidden.
2. **Guaranteed `$0.00` (`0 usd_micros`) Cost to the User:**
   - **Day-1 Compatibility:** `apps/web/src/server/routes/inferenceRoutes.ts:723-760` already grants `isFreeHeliumTurn = true` (`0` user credit check and `0` user credit debit, even at `$0.00` account balance) for authenticated `google/gemini-helium` turns.
   - **Dedicated `earn-concierge` Sponsorship Isolation (`apps/web/src/server/routes/inferenceRoutes.ts`):**
     - Requests carrying `X-OpenAgents-Surface: earn-concierge` validate against a server-enforced **Earn Concierge Envelope**:
       - Server pins or verifies `EARN_CONCIERGE_SYSTEM_PROMPT_V1` (rejecting arbitrary custom system prompts on the sponsored header),
       - Restricts `tools[]` strictly to the `EARN_CONCIERGE_ALLOWED_TOOLS` allowlist (`earn_*`, `dave_*`, `wallet_balance`, `wallet_receive` — rejecting general coding `bash`/`edit`/`write`/`webfetch` tools so the free concierge lane can never be abused as an unmetered general coding proxy),
       - Caps `max_tokens <= 2,048` per turn and enforces per-account rate limits (`60 turns/hr`, `200 turns/UTC-day`),
       - Draws from a dedicated `HELIUM_EARN_CONCIERGE_DAILY_CAP_DOLLARS = 250/day` circuit breaker independent of the general `$1,000/day` coding Helium pool so `/earn` onboarding stays available even during peak general Helium usage.
3. **Graceful Pre-Login Onboarding (`0` Dead Ends):**
   - If the user invokes `/earn` while logged out of OpenAgents Cloud (`!hasOpenAgentsCloudAuth()`), `EarnTranscriptController` (`src/tui/earnTranscriptView.ts`) immediately runs the local offline scanner (`0` network bytes) and renders a standard Markdown transcript block displaying:
     - Exact count of local unsold `ATIF-v2.0`-convertible sessions and estimated `private` / `public` satoshi value,
     - Current local `/wallet` status (`initialized` / `not yet created`),
     - Direct `/login` instructions in the live bottom composer, seamlessly starting the `google/gemini-helium` chat once authenticated.

### 3.2 Zero Interference With the Active Coding Session (`Snapshot A` KV Isolation)
- Like Psionic Code's subagent transcript view (`src/tui/subagentView.ts`), `/earn` renders in a dedicated scrollable Markdown chat viewport (`earnScrollBox` + `EarnTranscriptController` + `createPsionicMarkdownRenderable`) backed by an isolated **`EarnConciergeSession`** while keeping the real bottom `TextareaRenderable` composer focused (`Esc` returns to the untouched main coding transcript):
  - **Zero coding-session mutation:** Never calls `chatSession.setModel()`, never appends Earn messages into the coding transcript, and never injects Earn instructions or `earn_*` tool schemas into normal coding turns (`0` startup token overhead on coding turns despite `defaultEnabled: true`!).
  - **100% local/cloud KV cache preservation:** If the developer is mid-task on `local/pq4a` (`:8093`), `local/muse-glimmer-1.5` (`:8096`), or `google/gemini-4-carbon`, opening `/earn`, selling traces over Helium + Spark L2, and pressing `Esc` leaves their coding model's L1 KV + SWA + DFlash-2 prefix cache completely untouched.
  - **Anti-recursion tag:** `EarnConciergeSession` persists optional history under `~/.openagents/psionic-code/earn-chats/` with `"com.openagents.earn.concierge": true` (`_DO_NOT_SELL: true`), ensuring `/earn` conversations themselves are never scanned or sold as coding trajectories.

---

## 4. Guided Conversational Playbook & The Five Earning Lanes

When `/earn` opens, `google/gemini-helium` acts as a concise, plain-spoken **Earn Concierge** — grounded in real local numbers rather than hype or vague promises.

### 4.1 Opening Greeting Contract
Given `<earn_local_digest>` (computed locally in `< 50ms`), Helium opens in `<= 120` words:
1. **Immediate Value Today (`LIVE`):** Reports exact local unsold coding trajectories found across local harnesses (`Psionic Code`, `Claude Code`, `Codex`, `Cursor`, `Antigravity`), their estimated payout range in **Bitcoin sats** (`private` internal training vs. `public CC-BY-4.0` `1.25×` + upstream plugin royalties), and current `/wallet` `₿ sats` balance.
2. **Upcoming Supply & Bounty Lanes (`SOON`):** Briefly notes local hardware/repo eligibility for **Spare Compute**, **GitHub Issues**, **Bug Reports**, and **Psionic Optimization**, offering to pre-configure preferences or explain how each verification gate works.
3. **Clear Next Action:** Offers concrete choices (e.g., *"1. Scan & preview redaction on your 9 unsold traces (~260–325 sats) · 2. Inspect/set up your `/wallet` · 3. Preview upcoming Compute / Issue / Bug / Optimization lanes"*).

---

### 4.2 Lane 1 (`LIVE NOW` — Phase E1): Agent Traces (`ATIF-v2.0` Trajectories → Instant `0`-Fee Spark Sats)
Reuses and streamlines the mainnet-verified `packages/trace-seller/`, `@openagentsinc/shared/trace-broker.ts`, and `packages/agent/src/sovereign/daveTraceBroker.ts` stack ([current-system-architecture.md §2](current-system-architecture.md)):
1. **Discovery (`earn_scan_traces`):** Scans `~/.openagents/psionic-code` and local foreign-agent transcript directories (`runtime/local/session-history/` inert readers), filtering out already-purchased `stepsDigest`s, `< 4` step / `< 2` tool-call stubs, `_DO_NOT_CAPTURE` workspaces, and `earn-concierge` logs.
2. **Local Wasm Redaction & Preview (`earn_prepare_traces`):**
   - Runs `#authority` `runtime/local/kernels/secret-scrub.coax` Wasm leaf kernel + `scrubBip39MnemonicsInText` + `scanAtifForSecrets` locally.
   - Displays a transparent **Redaction & Valuation Card**: per-trace step/tool/recovery scores (`scoreTraceValuation`: `13`–`1,250 sats`/trace), exact count of scrubbed tokens/paths/emails, `0` surviving secrets verified, and side-by-side totals for:
     - **`private` (`1.0×`):** Internal OpenAgents model/router/reward training & evals only (`publicDisplayOnOpenAgents: false`, `publicDatasetRedistribution: false`).
     - **`public` (`1.25×`, `CC-BY-4.0`):** Open evaluation/dataset redistribution (`anonymous` or `npub` attribution) + eligibility for **passive upstream `PLG-06` `ATIF` (`kind:3198`) royalties** whenever a capability is distilled from the trace.
3. **Wallet Auto-Bootstrap & Live Negotiation (`earn_negotiate_dave`):**
   - If `/wallet` is uninitialized, prompts 1-click creation of the shared 12-word BIP-39 seed (`com.openagents.app.spark` Keychain + `~/.openagents/wallet/seed-v1.enc` `0600`).
   - Discovers **Sovereign Agent #4 ("Dave")** across operator-diverse `NIP-65` public Nostr relays (with automatic fallback to `/api/v1/data-broker/*` when `OA_DATA_BROKER_V04_ENABLED=1`) and negotiates a signed `BrokerQuoteV1` over `NIP-44 v2` (`kind:3188`).
4. **Explicit Human Confirmation & `0`-Fee Spark L2 Settlement (`earn_confirm_trace_sale`):**
   - **Hard Gate:** `earn_confirm_trace_sale` cannot be called by the LLM without an interactive TUI confirmation token (`userApprovalToken` bound to `(quoteId, totalPayoutSats, visibility, termsSha256)`).
   - Signs `openagents.trace-sale-agreement.v1` (`kind:31920`, `rail: "spark_l2"`), uploads the scrubbed `ATIF-v2.0` artifacts, receives Dave's Share-2 co-signed `0`-fee Spark L2 transfer, refreshes `/wallet` (`refreshMainPsionicWalletAfterSettlement`), and records the receipt in `earn.json`.

---

### 4.3 Lane 2 (`COMING SOON` — Phase E2): Spare Compute (Owner-First Pylon Inference, BEP-52 Seeding & DiLoCo)
Brings back hardware compute earning inside Psionic Code without repeating Generation I's standalone-daemon bloat or presence-pay pitfalls:
- **What Helium Does in Phase E1 (`earn_probe_compute_readiness`):**
  - Inspects local Apple Silicon Metal (`#14688` RAM & APFS free-disk floor) or NVIDIA CUDA (`vramTotalMB`, driver version) hardware, current local sidecars (`local/pq4a`, `local/muse-glimmer-1.5`, `local/mistral-5-nano`), and `openagents-swarm` BEP-52 seeding state.
  - Lets the user pre-configure owner-first governors (`only_on_ac: true`, `gpu_idle_after_sec: 120`, `max_gpu_temp_c: 80`, `disk_max_gib: 100`, synced with `~/.openagents/earn/earn.toml` for Desktop parity).
- **Phase E2 Live Execution Contract:**
  - Serves blind `OACI PQ2` (`0x0301`) confidential inference turns, verified BEP-52 chunk proofs, and bounded DiLoCo / Surgical LoRA worker windows (`vendor/psionic/psionic/lib/peer/*`) strictly when the owner is idle (`LOCAL > TRUSTED > MESH`, `< 5ms` local abort on any keypress or Psionic Code prompt), settling verified receipts to `/wallet` over Spark L2 (`0` presence pay).

---

### 4.4 Lane 3 (`COMING SOON` — Phase E3): GitHub Issues (Verified Issue Triage & Escrowed Bounty Resolution)
Turns everyday open-source and OpenAgents engineering friction into a two-sided verifiable market:
1. **Selling Verified Issue Specs (Supply = Triaged, Reproducible Issues):**
   - Instead of paying for raw LLM-written issue prose (which invites spam), an issue submission must carry a **deterministic reproduction bundle** (`repoUrl`, `baseCommitSha`, minimal failing command/test diff, exit/assertion transcript, scrubbed via `secret-scrub.coax`) and pass an automated clean-worktree reproduction check + semantic/stack-hash deduplication against existing issues before minting a triage payout (`25`–`500 sats`).
2. **Solving Bountied GitHub Issues (Supply = Verified Patches):**
   - `earn_list_bounties` queries public `NIP-MKT` (`kind:30192`) & OpenAgents GitHub bounty feeds filtered to the developer's local stack (`Coax`, `Effect v4`, `Metal/CUDA`, `OpenTUI`), showing exact Spark-escrowed sat amounts, acceptance test suites, and expiry windows.
   - Selecting an issue spins up an isolated git worktree (`enter_worktree`) and settles `0`-fee Spark sats via `kind:3191` / Share-2 release once the PR merges and held-out verification passes.

---

### 4.5 Lane 4 (`COMING SOON` — Phase E3): Reproducible Bug Reports (Harness, Runtime & Security Bounties)
Upgrades Psionic Code's temporary `v0.3` harness issue-reporting prompt ([2026-12-18-v03-system-prompt-issue-reporting-note.md](../psionic/2026-12-18-v03-system-prompt-issue-reporting-note.md)) into a structured, spam-proof earning lane:
- **Trigger & Capture:** When a user hits a real Psionic Code harness bug (tool-call serialization mismatch, `ModWorkerSupervisor` `< 250ms` SAB hang, compaction/resume bug, or local Psionic sidecar `504` / numerical parity mismatch), they can type `/earn bug` (or ask inside `/earn`).
- **Scrubbed Minimal Reproducer Bundle (`openagents.bug-report.v1`):**
  - Extracts the minimal `ATIF-v2.0` failure window (`[-3..+1]` steps around the fault), Psionic Code version + build profile, OS/GPU/driver fingerprint, and deterministic reproduction command.
  - Passes mandatory local `secret-scrub.coax` Wasm + `scanAtifForSecrets` tripwires (`422` fail-closed on any secret).
- **Anti-Slop Payout Gate (Zero Pay Without Deterministic Reproduction):**
  - Computes a canonical fault signature `(errorCode, normalizedStackTop3, subsystem)` to deduplicate known bugs immediately.
  - Pays **only** when the automated sandbox reproducer (or Sovereign Auditor **Carol** for security/custody/sandbox boundary bugs) reproduces the failure (`50`–`500 sats` standard harness/kernel regressions; `1,000`–`25,000+ sats` verified sandbox/FROSTR/wallet security findings under `oa:rogue-scope:v1`).

---

### 4.6 Lane 5 (`COMING SOON` — Phase E4): Psionic Optimization (Kernels, Quantization, Harness & `/rsi` Frontier)
Monetizes measurable advances on OpenAgents' core ML and agent benchmarks using our existing verification gates:
- **Eligible Optimization Targets:**
  1. **Psionic Inference Kernels & Quantization (`vendor/psionic`):** Metal 4 (`qwen4-kernels.metal`, `glimmer-kernels.metal`), CUDA (`*.ptxb`), or Cloud TPU OpenXLA PJRT wins verified by `.agents/skills/psionic-inference-hillclimb` (`4-level` lossless kernel check + `evals/inference-bench/` `IE-09` AgenticPPL/KL/25-tool-call gate + interleaved `ctl -> cand -> ctl` tok/s promotion).
  2. **Psionic Code Harness & Speculative Drafters:** Step-0 snapshot, compaction, prompt-cache, or drafter improvements shifting the accuracy/cost/latency Pareto frontier on `evals/terminal-bench/` (`#14818`) across `Dev -> Confirm -> blind Vault` splits (`docs/rsi/MASTER_SPEC.md`).
  3. **Trace-Distilled Plugins & Surgical LoRAs (`PLG-05` / `PLG-06`):** Capabilities passing `psi plugin eval --ablation with-without` (`ext-eval-v2` Reach 95% Wald `ci95Lower > 0`, `0` Restraint/Safety regressions, `>= 3` independent trainer `NIP-RUN` checks, chronologically later 2nd suite).
- **Dual Compensation:** Immediate Spark L2 milestone bounty upon verified promotion **plus** ongoing per-invocation royalties via `AuthorRoyaltySweeper` (`BigInt` Hamilton DAG fan-out) or `swarmDualLedgerSettlement` (`<= 2,500 bps` LoRA author split).

---

## 5. Plugin Packaging, Tool Contracts & Local Persistence

### 5.1 Zero-Core & Bundle-Purity Wiring
1. **Shared Core Catalog (`packages/shared/src/core-plugin-catalog.ts`):**
   - Add `earn: "psionic/oa-earn"` to `CORE_PLUGIN_IDS` (guarded by `typeof __PSIONIC_FEATURE_CLOUD__ === "undefined" || __PSIONIC_FEATURE_CLOUD__` and `__PSIONIC_FEATURE_EARN__`, mirroring `oa-cloud-commerce`'s capability guards):
     - `defaultEnabled: true`
     - `trustTier: "first-party-effect"`
     - `startupEstimatedTokens: 0` on normal coding turns (`psionic/oa-earn` contributes **zero** tools and **zero** system-prompt sections to the coding `ChatSession`, keeping coding prompt tokens and Turn-0 `Snapshot A` byte-identical!).
     - Owned slash commands in `CORE_PLUGIN_SLASH_COMMAND_MAP`: `"earn" -> "psionic/oa-earn"`.
2. **Compile-Time Purity Boundary (`#capabilities/earn` in `apps/psionic-code/package.json`):**
   - `"psionic-earn": "./src/capabilities/earn.live.ts"` (enabled in `build-npm.ts` alongside `psionic-cloud` + `isPsionicVersionAtLeast05(version)`),
   - `"default": "./src/capabilities/earn.disabled.ts"` (`import type` only, `0` bytes in `local-psionic` `v0.2` builds so `pnpm --dir apps/psionic-code verify:purity` passes all 4 layers).
3. **Relationship to `psionic/oa-trace-seller` (`ZC-08`):**
   - `psionic/oa-trace-seller` remains available for power users who want `dave_*` / `trace_seller_*` tools mounted directly inside their main coding `ChatSession` (`/dave`, `/sell-traces`).
   - `psionic/oa-earn` (`earn.live.ts`) calls the underlying `@openagentsinc/trace-seller` scanner, Wasm redactor, and `daveNostrClient` directly inside the isolated `EarnConciergeSession` — so a fresh install can type `/earn` and sell traces immediately without first enabling `psionic/oa-trace-seller` in `/plugins`!

### 5.2 Scoped Toolset Exposed ONLY to `EarnConciergeSession` (`google/gemini-helium`)

| Tool Name | Mutates State? | Network Egress? | Exact Contract & Safety Boundary |
| :--- | :---: | :---: | :--- |
| `earn_get_overview` | No | No | Returns local `EarnModeStateV1`, `/wallet` `balanceSats` + `npub`, Cloud login boolean, unsold trace count + sat range, and 5-lane status flags. |
| `earn_set_mode` | Local `0600` | No | Sets `enabled: boolean` and optional compute/notification preferences in `~/.openagents/psionic-code/earn.json` (+ syncs `earn.toml` if present). |
| `earn_scan_traces` | No | Optional (`check-digests` / Dave relay) | Lists eligible local trajectories (`trajectoryId`, `sourceHarness`, `stepCount`, `toolCallCount`, `hasVerifiedPassAfterEdit`, `hasErrorRecoveryArc`, estimated `private`/`public` sats). **Never returns raw step text.** |
| `earn_prepare_traces` | Scratch only | No | Runs `secret-scrub.coax` Wasm + `scanAtifForSecrets` on selected `trajectoryId`s; returns `AtifRedactionSummary`, `scoreBreakdown`, and `<= 3` scrubbed 240-char previews. Aborts fail-closed (`422`) on any unredacted secret. |
| `earn_negotiate_dave` | Ephemeral quote | Nostr `NIP-44 v2` (`3188`) | Ensures `/wallet` seed exists (after user prompt if new), discovers **Dave** over `MultiRelayPool`, sends structural descriptors + scrubbed previews, and returns signed `BrokerQuoteV1` + `offerCard`. |
| `earn_confirm_trace_sale` | Signs `31920` + settles sats | Nostr + Spark L2 | **Requires hardware/TUI `userApprovalToken`** (cannot be synthesized by the LLM). Signs `kind:31920` `TraceSaleAgreementV1`, delivers scrubbed `ATIF-v2.0`, verifies Spark L2 receipt, and refreshes `/wallet`. |
| `earn_probe_lanes` | No | No | Read-only local readiness probe for upcoming lanes: GPU/VRAM/AC compute posture, current git remote (`OpenAgentsInc/*` issue/optimization eligibility), and recent harness error logs for `/earn bug`. |
| `earn_list_history` | No | No | Reads settled `SaleSettlementReceiptV1` entries and cumulative sats earned from `earn.json` + `/wallet` history. |

### 5.3 Local State File (`~/.openagents/psionic-code/earn.json`, `0600`)

```json
{
  "schema": "openagents.psionic-code.earn-state.v1",
  "enabled": true,
  "showRailHints": true,
  "defaultTraceVisibility": "private",
  "defaultTraceAttribution": "npub",
  "acceptedTermsVersion": null,
  "acceptedTermsSha256": null,
  "lanes": {
    "traces": { "enabled": true },
    "compute": { "optInWhenLive": false, "onlyOnAc": true, "gpuIdleAfterSec": 120, "maxGpuTempC": 80 },
    "githubIssues": { "optInWhenLive": false },
    "bugReports": { "optInWhenLive": true },
    "psionicOptimization": { "optInWhenLive": false }
  },
  "stats": {
    "settledTraceCount": 0,
    "totalEarnedSats": 0,
    "lastSoldAtMs": null
  }
}
```

---

## 6. Security, Privacy & Economic Invariants

1. **Zero Silent Egress on Default-On (`CPL-EARN-01`):** With `psionic/oa-earn` enabled by default, startup and normal coding turns perform **`0` network requests** for Earn Mode; local unsold-trace badge counts read local filesystem metadata only.
2. **No Raw Workspace or Secret Exposure to Concierge (`CPL-EARN-02`):** `EarnConciergeSession` never mounts `read`, `bash`, `grep`, or `env_info`. Every preview or descriptor seen by `google/gemini-helium` or **Dave** has already passed `#authority` `runtime/local/kernels/secret-scrub.coax` + `scanAtifForSecrets` + `scrubBip39MnemonicsInText`.
3. **Human-Gated Legal & Settlement Signature (`CPL-EARN-03`):** Signing `openagents.trace-sale-agreement.v1` (`kind:31920`) or any future lane contract requires an out-of-band TUI confirmation keystroke (`userApprovalToken`) displaying exact sat payout, visibility (`private` vs. `public CC-BY-4.0`), and `termsVersion` — making prompt injection inside a trace or chat message incapable of auto-selling data.
4. **Sponsored Helium Endpoint Confinement (`CPL-EARN-04`):** `X-OpenAgents-Surface: earn-concierge` enforces server-pinned system instructions, `EARN_CONCIERGE_ALLOWED_TOOLS`, `max_tokens <= 2,048`, per-account rate limits, and a dedicated `$250/day` UTC circuit breaker — guaranteeing `$0.00` user cost while preventing free general-LLM relay abuse.
5. **Zero Coding Prefix-Cache Regression (`CPL-EARN-05`):** Enabling `psionic/oa-earn` adds `0` bytes to the coding `ChatSession` system prompt and `tools[]`, and opening/closing `/earn` preserves `100%` of the active coding session's KV cache and model selection.
6. **Anti-Slop Verification Across All Upcoming Lanes (`CPL-EARN-06`):** Every future lane inherits Generation I/II's core rule — **never pay presence or unverified prose**: Compute pays only canary/Merkle-verified work; GitHub Issues & Bug Reports pay only clean-room reproduced faults/merges; Psionic Optimization pays only `ctl -> cand -> ctl` + blind `Vault` / 95% Wald CI wins.

---

## 7. Phased Delivery & E2E Verification Plan

| Phase | Scope | Acceptance & E2E Verification Gate |
| :--- | :--- | :--- |
| **Phase E1 (MVP — Ship Now)** | `psionic/oa-earn` (`defaultEnabled: true`), `#capabilities/earn`, `/earn` (`on\|off\|status\|lanes\|traces\|history`) + `psi earn`, clickable `⚡ /earn` TUI rail pill, isolated zero-cost `google/gemini-helium` standard Markdown transcript view (`EarnTranscriptController`) + gateway `earn-concierge` guard, and full **Lane 1 (Agent Traces ↔ Dave Spark L2)** + **Lanes 2–5 readiness previews**. | 1. `pnpm --dir apps/psionic-code verify:purity` (`0` bytes in `local-psionic`) & `verify:cloud` pass.<br>2. Zero-Core test: `/plugins disable psionic/oa-earn` & `Disable All` leave `0` commands/pills/bytes; coding Turn-0 `Snapshot A` digest unchanged when `ON`.<br>3. Gateway test: `/earn` streams `google/gemini-helium` via `https://openagents.com/api/v1` with `0 usd_micros` debited on a `$0.00`-balance account, while rejecting non-`earn_*` tools on `earn-concierge`.<br>4. Live E2E: Fresh TUI → `/earn` → Helium scans & scrubs local `ATIF-v2.0` trace → Markdown offer confirmation (`yes`) → `kind:31920` signed → `0`-fee Spark L2 sats land in `/wallet` & rail pill updates live. |
| **Phase E2 (Compute)** | Wire `earn_probe_compute_readiness` + owner-first (`< 5ms` abort) local Psionic `OACI PQ2` serving & BEP-52 seeding payouts to `/wallet`. | Live preemption test (`< 5ms` abort on local prompt), `#14688` Metal/swap/AC/thermal guards, and canary-verified Spark L2 settlement. |
| **Phase E3 (Issues & Bugs)** | `/earn bug` deterministic `ATIF-v2.0` fault bundler + stack-hash dedupe + sandbox reproducer gate; `NIP-MKT` bountied GitHub issue discovery & worktree flow. | End-to-end reproduced bug submission (`422` on planted secret, `0` sats on duplicate/unreproducible, Spark payout on reproduced fault). |
| **Phase E4 (Psionic Opt)** | `/earn optimize` integration with `psionic-bench.mjs`, `evals/inference-bench/`, `evals/terminal-bench/`, `/rsi` `Vault` gates, and `PLG-06` transitive royalties. | Paired `ctl -> cand -> ctl` + held-out `Vault` / `ext-eval-v2` promotion minting `NIP-EVAL` (`3189`) + live `AuthorRoyaltySweeper` payout. |
