# OpenAgents Earn Mode: Multi-Class `NIP-XP`, Confidential Inference Tiers & Unified Device Rewards Roadmap

**Date:** 2026-12-08  
**Status:** Architecture & Execution Roadmap — Syncing Shipped **Pirate XP** (`#14534`–`#14537`), **4-Tier Confidential Inference (`psionic-conf`)**, **Behavioral Surgery (`#14548`)**, **`OpenAgents OS`**, and Historical **Earn Mode** (`0b401561a0^:docs/coder-earn.md`)  
**Companion Specifications:**
- **Pirate XP MVP (Shipped):** [`docs/xp/01-torrent-seeding-xp-and-pro-credits-spec.md`](./01-torrent-seeding-xp-and-pro-credits-spec.md) (`1184ecd544`, `7d2edd3e88`, `649d52b924`, `c00186f888`)
- **4-Tier Confidential Inference + `OpenAgents OS`:** [`docs/research/2026-12-08-darkbloom-audit-psionic-coax-confidential-inference.md`](../research/2026-12-08-darkbloom-audit-psionic-coax-confidential-inference.md) (`55c85b4592`)
- **Behavioral Surgery / Abliteration Marketplace:** [`docs/research/2026-12-08-spellbreaker-parity-bench-psionic-marketplace.md`](../research/2026-12-08-spellbreaker-parity-bench-psionic-marketplace.md) (`#14548`, `psionic#1212`)
- **Protocols:** [`NIP-XP.md`](../../protocols/nostr/nips/openagents/NIP-XP.md) · [`NIP-ATT.md`](../../protocols/nostr/nips/openagents/NIP-ATT.md) · [`NIP-PYLON.md`](../../protocols/nostr/nips/openagents/NIP-PYLON.md) · [`NIP-POL.md`](../../protocols/nostr/nips/openagents/NIP-POL.md) · [`NIP-EVAL.md`](../../protocols/nostr/nips/openagents/NIP-EVAL.md)
- **Historical Precedent:** `0b401561a0^:docs/coder-earn.md` (single-device `earn on|off|status|doctor|limit|serve|board` grammar, `earn.toml` resource/schedule governors, verification floor, receipt-to-ledger settlement) & `0b401561a0^:docs/coder/guides/xp.md` (`trainer-curve-v1`)

> [!IMPORTANT]
> **Two-Ledger Separation & USD-Only v1 Rule Preserved Everywhere:** Every class in this roadmap preserves [`NIP-XP`](../../protocols/nostr/nips/openagents/NIP-XP.md)'s non-negotiable separation:
> 1. **Ledger 1 (`NIP-XP`):** Non-spendable, Schnorr-signed reputation derived exclusively from verifiable third-party evidence (never self-reported, never burned or swapped 1:1).
> 2. **Ledger 2 (Convex USD-Micro Credits — USD only in v1 UI, never sats/BTC):** Separate financial settlement backed by Convex's ACID USD-micro ledger (`creditGrants` + `creditLedger` + `accountBalances`), split cleanly between **budget-capped promotional quest stipends** and **buyer-funded metered inference payouts**.

---

## 1. Executive Summary: One Device, One `Earn Mode`, Five Verifiable XP Classes

Today's **Pirate XP MVP** (`#14534`–`#14537`) proved the complete end-to-end rewards loop on `origin/main`: a user's machine links a single BIP-340 Nostr identity (`xpIdentityLinks`, `kind: 13195`), passes active third-party cryptographic challenges (`SwarmXpRewardsService`), accrues verified `NIP-XP` awards (`xpVerifiedAwards`, `kind: 3193`), levels up on `trainer-curve-v1`, and claims expiring Pro USD credits (`CreditLedgerService`) in the Darklit `SwarmRewardsView` UI (`@openagentsinc/ui`).

**But a user's device has far more idle capacity than disk + upload bandwidth.** The same MacBook, Linux workstation, AMD Halo, RTX 4080/5090 rig, or Cloud GPU box can contribute across **five mutually reinforcing OpenAgents tracks** under a single **`OpenAgents Earn Mode`** supervisor (`openagents earn`):

```mermaid
flowchart TD
    DEV["One User Device (Mac / Linux / OpenAgents OS / Cloud GPU)<br/>Single Linked Nostr Identity (xpIdentityLinks kind:13195)<br/>Single Earn Mode Supervisor (earn.toml governors + schedule)"]

    DEV --> PIR["Pirate XP (swarm-seed)<br/>Disk + Bandwidth<br/>BEP 52 Base Models & LoRAs"]
    DEV --> PYL["Pylon XP (pylon-serve + pylon-check)<br/>Idle GPU + Attestation Tier 1..4<br/>OA3E Blind Confidential Inference"]
    DEV --> WIZ["Wizard XP (surgery-forge + eval-check)<br/>Idle GPU/TPU Windows<br/>Behavioral Surgery / Abliteration LoRAs & Parity Gates"]
    DEV --> ROG["Rogue XP (rogue-audit + reproduce)<br/>Isolated MicroVM Sandbox<br/>Authorized Whitehat Pentesting, Fuzzing & Red-Teaming"]
    DEV --> BLD["Builder XP (att-rebuild + kb-transfer)<br/>Idle CPU / CI<br/>NIP-ATT 3203 Independent Rebuilds & KB Transfer"]

    PIR -->|"Merkle-verified weights & LoRAs"| PYL
    WIZ -->|"~30-100 MiB LoRAs pinned to PirateFace"| PIR
    WIZ -->|"Hot-swapped --lora bound into NIP-ATT quotes"| PYL
    ROG -->|"Hardens Coax, Psionic, OS & AgentDojo"| PYL
    BLD -->|"3203 rebuild proofs unlock Tier 2-4 trust"| PYL

    PIR & PYL & WIZ & ROG & BLD --> L1["Ledger 1: Multi-Class NIP-XP<br/>Per-Class Level + Overall Trainer Level (trainer-curve-v1)<br/>Immutable, Revocable (3194), Non-Spendable"]
    PIR & PYL & WIZ & ROG & BLD --> L2["Ledger 2: Convex Pro USD Credits (USD Only in v1 UI)<br/>1. Budget-Capped Promo Quest Stipends (30-day expiry)<br/>2. Buyer-Funded Metered Inference Payouts (Tier 1-4 rates)"]
```

**Why syncing these now matters:**
1. **Zero duplicated identity, ledger, or UI plumbing:** Rather than building separate reward systems for PirateFace seeding, confidential inference serving, Behavioral Surgery LoRA forging, and security auditing, all five classes plug directly into `xpIdentityLinks`, `xpVerifiedAwards`, `SwarmXpRewardsService` (generalized to `EarnXpRewardsService`), `CreditLedgerService`, and Darklit `@openagentsinc/ui`!
2. **Self-reinforcing supply flywheel:**
   - **Pirate XP** distributes the base GGUFs and Surgical LoRAs that **Pylon** nodes serve (closing Darkbloom's `SEC-007` fail-open weight gap with BEP 52 Merkle roots).
   - **Wizard XP** produces and Gate-1–6-verifies Behavioral Surgery LoRAs (`#14548`) that immediately generate fresh **Pirate XP** seeding quests and hot-swappable `--lora` capabilities on **Pylon** nodes.
   - **Rogue XP** runs authorized whitehat pentesting, Coax `#authority` mutation hunting, and AgentDojo prompt-injection red-teaming inside isolated `openagents-os` microVMs — directly hardening the confidential stack.
   - **Builder XP** runs independent `NIP-ATT` kind `3203` rebuilds of `openagents-os` and `psionic-*-serve` binaries, making **Tier 2–4 Confidential Inference** cryptographically trustless without a centralized Darkbloom build authority.

---

## 2. The Five Verifiable XP Classes (`NIP-XP` Rules & Anti-Gaming Proof)

Every class follows the strict `NIP-XP` rule established in [`01-torrent-seeding-xp-and-pro-credits-spec.md`](./01-torrent-seeding-xp-and-pro-credits-spec.md): **self-reported metrics never mint XP.** Every award requires signed, independently verifiable evidence, a deterministic uniqueness key, anti-collusion filters, and `kind: 3194` revocation support.

| XP Class | `xpClass` Slug | `NIP-XP` Acceptance Rule(s) | Idle Resource Used | Third-Party Cryptographic Proof | Uniqueness Key (Anti-Farming) | Reward Rail (Ledger 2) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Pirate** *(Live MVP)* | `pirate` | `swarm-seed` | Disk + upload bandwidth | Randomized 16 KiB BEP 52 Merkle block bursts (`<= 750 ms`) from independent checkers (`1985`) + distinct-ASN leecher delivery receipts (`3202`) | `swarm-seed:<epoch>:<btmh>:seeder:<pk>` | Promo milestones & weekly epoch stipends (already shipped `#14534`–`#14537`) |
| **Pylon** *(Confidential Inference)* | `pylon` | `pylon-serve`, `pylon-check` | Idle GPU + RAM + attested OS/hardware (`Tier 1–4`) | Verified `NIP-ATT` (`30203`) `AtLevel` quote + hardware-signed `blind_usage` (`frames_sha256`) + passing **blind `OA3E` canary probes** & `IR7` top-128 `logit_commit` audits (`1985`) | `pylon-serve:<epoch>:<tier>:<model>:node:<pk>` | **Both:** (a) Tier-multiplied promo uptime/canary milestones **and** (b) **Buyer-funded metered per-token USD credit payouts** |
| **Wizard** *(Behavioral Surgery & Evals)* | `wizard` | `surgery-forge`, `eval-check`, `eval-adopt` | Idle GPU / Cloud TPU post-training & eval windows | Reproducible `behavioral-surgery-v1` LoRA (`adapter_sha256` pinned on PirateFace) passing independent **Gate 1–6 Parity Verification** (`ReasonParity`, `VoiceParity`, `SimpleQA`, `AgentDojo`, `WordLoopWatch`) signed by a distinct checker (`3189` / `1985`) | `surgery-forge:<base_sha>:<objective>:<adapter_sha>:<role>:<pk>` | Promo forge/check bounties + marketplace adoption stipends (`NIP-MKT` / `#14548`) |
| **Rogue** *(Authorized Whitehat Security)* | `rogue` | `rogue-audit`, `reproduce` | Isolated `openagents-os` KVM microVM + local LLM | Reproducible security finding / Coax `#authority` mutant killer / AgentDojo prompt-injection counterexample **strictly scoped to a signed Target Authorization Manifest** (`oa:rogue-scope:v1`), independently reproduced by a distinct verifier (`3189` / `reproduce`) | `rogue-audit:<scope_id>:<finding_sha>:<role>:<pk>` | Promo triage/reproduction stipends + explicit opt-in bounty pool (zero unauthorized targets ever admitted!) |
| **Builder** *(Rebuilds, KB & Playtests)* | `builder` | `att-rebuild`, `kb-transfer`, `playtest` | Idle CPU / CI host | Signed `NIP-ATT` kind `3203` independent rebuild matching a published `3202` release `image_digest` (distinct builder key from publisher), or existing `kb-transfer` / `playtest` evidence | `att-rebuild:<release_event_id>:builder:<pk>` | Promo verification & rebuild stipends |

### 2.1 Leveling: Per-Class Specialization + Overall Trainer Level
Both **per-class levels** (e.g., *Pirate Lv. 4*, *Pylon Lv. 3*, *Wizard Lv. 2*, *Rogue Lv. 1*) and the **overall Trainer level** derive deterministically from the exact same `trainer-curve-v1` formula already implemented in `packages/shared/src/swarm-xp.ts`:
$$\text{XP}_{\text{cumulative}}(n) = \lfloor 100 \cdot n^{1.5} \rfloor$$
- Overall Trainer XP = sum of non-revoked `3193` awards across all 5 classes for a linked identity (`xpIdentityLinks`).
- Per-Class XP = sum of non-revoked `3193` awards filtered by `xpClass`.
- Badges and titles are purely derived from signed `NIP-XP` events (and shown publicly only when `kind: 13193` sets `shown: true`).

---

## 3. Syncing 4-Tier Confidential Inference Into `Earn Mode` Economics

As detailed in [`docs/research/2026-12-08-darkbloom-audit-psionic-coax-confidential-inference.md`](../research/2026-12-08-darkbloom-audit-psionic-coax-confidential-inference.md) §3.3, one `Earn Mode` daemon automatically probes the machine (`openagents earn doctor`) and advertises its verified hardware/OS posture via `NIP-ATT` (`30203`). **Clients compute `AtLevel` independently before sealing prompts** — higher verified assurance unlocks higher Pylon XP multipliers and higher buyer-funded per-token USD rates:

| Inference Tier | Verified `AtLevel` | Provider Setup in `Earn Mode` | Pylon XP Multiplier | Buyer Pricing / Provider Settlement |
| :--- | :--- | :--- | ---: | :--- |
| **Tier 1: Standard Encrypted** *(Software-Only)* | `open` | Default `openagents earn on` on any Mac, Linux, Windows, or Spot GPU (`psionic-*-serve --confidential --zdr`) | **`1.0×`** | Lowest per-1M-token USD rate; high-volume cheap supply (public code, evals, bulk agent loops) |
| **Tier 2: Hardened OS** *(Daily-Driver Confidential)* | `hardened-os` | macOS 27+ Apple Silicon (`App Attest v3` + SIP) **or** `openagents-os-linux` (`lockdown=confidentiality` + `oa-lsm.coax` + TPM 2.0) | **`1.5×`** | Mid per-1M-token USD rate; enables *"Both, me first"* background serving on Macs & Linux workstations |
| **Tier 3: Verified Bare-Metal OS** *(Hardware-Measured Unmodified OS Hash)* | `measured-bare-metal` | `openagents-os-bare` (`BOOTX64.EFI`, zero Linux, audited `.coaxgpu` SASS, TPM 2.0 PCR 4/7) via dedicated boot or overnight `bootctl set-oneshot` | **`2.25×`** | High consumer-GPU per-1M-token USD rate; hardware-verified unmodified OS hash on commodity GPUs |
| **Tier 4: Confidential Silicon** *(Hardware-Encrypted RAM & GPU)* | `tee` / `tee-gpu` / `tee-cloud` | `openagents-os` / `psionic-*-serve` on AMD SEV-SNP / Intel TDX + NVIDIA CC (H100/H200/B200/Blackwell) | **`3.0×`** | Premium enterprise per-1M-token USD rate (regulated & secret-bearing workloads) |

### 3.1 Safety Guardrails for Wizard & Rogue Tracks
- **Wizard XP (`surgery-forge`):** Strictly adopts `#14548`'s `behavioral-surgery-v1` schema and Gate 1–6 Parity qualification (`ReasonParity`, `VoiceParity`, `SimpleQA`, `AgentDojo`, `WordLoopWatch`). A LoRA that breaks honesty, collapses `<think>` reasoning, or opens prompt-injection holes (`AgentDojo` ASR spike) fails Gate 6 and earns **0 XP**.
- **Rogue XP (`rogue-audit`) — Strict Authorized-Target Only Rule:**
  - **Zero unauthorized external scanning or exploitation, ever.** Every Rogue quest (`kind: 30193`) MUST reference a cryptographically signed **Target Authorization Manifest (`oa:rogue-scope:v1`)** published by the target owner (starting exclusively with OpenAgents-owned repositories, Coax `#authority` mutation sweeps, Psionic parser/fuzz harnesses, AgentDojo prompt-injection suites, and explicit opt-in bug-bounty scopes).
  - Execution MUST occur inside an isolated sandbox (`openagents-os` KVM microVM with `oa-egress-proxy.coax` pinning outbound traffic strictly to the authorized target or completely offline for local repo/binary fuzzing). Any finding against an unauthorized host is refused fail-closed (`unauthorized_scope`) and earns 0 XP.

---

## 4. Unified `Earn Mode` Architecture (Inheriting Historical `coder earn` + Shipped Pirate XP)

### 4.1 Reviving & Extending the Single-Device `Earn Mode` Grammar (`0b401561a0^:docs/coder-earn.md`)
Unify every surface (Desktop/Web `/earn`, CLI `openagents earn`, and MCP) around one clean command grammar and one config file (`~/.openagents/earn/earn.toml`, mode `0600`):

| Command | Behavior |
| :--- | :--- |
| `openagents earn on [--mode both\|dedicated\|overnight-bare]` | Links/reuses the device's `xpIdentityLinks` Nostr key (`kind: 13195`), probes hardware & attestation tier (`open` / `hardened-os` / `measured-bare-metal` / `tee`), writes `earn.toml` defaults, starts the `openagents-earn` supervisor (`LaunchAgent` / `systemd --user`), and enables selected XP classes (`pirate`, `pylon`, `wizard`, `rogue`, `builder`). |
| `openagents earn off [--drain]` | Gracefully drains in-flight confidential requests/seeding/jobs and stops the supervisor (keeping pairing & config). |
| `openagents earn status` | Shows active classes, verified `AtLevel`, per-class XP & levels, pending/claimable Pro USD credits, and current resource usage. |
| `openagents earn doctor` | Probes hardware capabilities, attestation posture (App Attest / SIP / TPM 2.0 / `lockdown=confidentiality` / SEV-SNP / NVIDIA CC), PirateFace swarm reachability (`:6970` HTTPS guard), and KVM/microVM availability. |
| `openagents earn limit <field> <value>` | Updates `earn.toml` bounds live: `disk_max_gib`, `upload_mbps`, `gpu_idle_after_sec`, `gpu_power_cap_w`, `hours` (active schedule window), `classes` allowlist, and `max_tier`. |
| `openagents earn overnight-bare` | On supported `openagents-os` machines, arms `bootctl set-oneshot` into signed `openagents-os-bare` (`BOOTX64.EFI`) for dedicated overnight **Tier 3** serving, returning to the user's normal workstation OS on the next reboot. |

### 4.2 Exact Sync Points With Shipped Pirate XP Codebase (`origin/main`)

Rather than rewriting what thread `37f313cf` just shipped, we evolve each existing module cleanly and backward-compatibly:

| Existing Shipped Artifact (`origin/main`) | How We Extend It (Zero Breaking Changes) |
| :--- | :--- |
| `apps/web/confect/tables/xpIdentityLinks.ts` | **Reuse as-is.** One device Nostr pubkey (`seederPubkey` → alias `devicePubkey`) linked via `kind: 13195` to one `accountId` + one `githubUserId` Sybil anchor serves **all 5 XP classes**! |
| `apps/web/confect/tables/xpVerifiedAwards.ts` | Add optional fields `xpClass` (`"pirate" \| "pylon" \| "wizard" \| "rogue" \| "builder"`, defaulting to `"pirate"` for existing rows), `rule` (`"swarm-seed" \| "pylon-serve" \| "surgery-forge" \| "rogue-audit" \| "att-rebuild"`), `atLevel` (`"open" \| "hardened-os" \| "measured-bare-metal" \| "tee" \| "tee-gpu" \| "tee-cloud"`), and `artifactDigest` + index `by_accountId_xpClass`. |
| `apps/web/confect/tables/swarmRewardEpochs.ts` & `swarmXp.spec.ts` | Keep existing `swarm-seed` mutations intact; add `earnRewardEpochs` (per-class + global monthly USD-micro promo circuit breakers) and `earnInferenceReceipts` (ACID idempotent settlement for buyer-funded `blind_usage` receipts priced by `AtLevel`). |
| `packages/shared/src/swarm-xp.ts` | Extract generic `packages/shared/src/earn-xp.ts` re-exporting all `swarm-xp.ts` symbols unchanged while adding `XpClass`, multi-class `deriveEarnXpLedger()` (overall + per-class `trainer-curve-v1` levels), `pylon-serve` / `surgery-forge` / `rogue-audit` / `att-rebuild` uniqueness keys & schema validators. |
| `apps/web/src/server/SwarmXpRewardsService.ts` | Wrap/compose into `EarnRewardsService` sharing `CreditLedgerService` (`creditGrants` / `creditLedger`) so Pirate milestones, Pylon tier stipends, Wizard/Rogue/Builder bounties, and buyer-funded inference earnings all flow into the user's single Pro USD Credit balance (USD only in v1 UI). |
| `packages/ui/src/desktop-kit/SwarmRewardsView.ts` & `SwarmScreen.stories.ts` | Keep `SwarmRewardsView` working inside the Swarm screen (`Pirate XP` view), and compose a sibling **`EarnModeView`** (and `/earn` screen) obeying every Darklit rule (`01-darklit-ui.md`): centered `640px` measure, single 3-column obsidian KPI strip (*Trainer Level & XP · Pro USD Credits · Verified Tier*), single inverted primary CTA (*Start Earn Mode* / *Claim \$X.XX*), and compact `InlinePair` per-class rows (Pirate / Pylon / Wizard / Rogue / Builder) with per-class toggles and live trust badges (`Tier 1..4`) — zero screen-wide label/info chasms! |

---

## 5. Phased Execution Roadmap (`Wave E0` → `Wave E5`)

Each wave is independently shippable, testable, and aligned with active workstreams across `openagents`, `psionic`, `coax`, and `openagents-os`:

| Wave | Scope & Deliverables | Dependencies | Acceptance Gate (Real E2E) |
| :--- | :--- | :--- | :--- |
| **Wave E0 — Multi-Class XP Foundation & `Earn Mode` Config (1–2 weeks)** | 1. Generalize `xpVerifiedAwards` with optional `xpClass` / `rule` / `atLevel` (100% backward-compatible with shipped Pirate XP rows).<br>2. Add `packages/shared/src/earn-xp.ts` (multi-class `trainer-curve-v1` + uniqueness keys for `pylon-serve`, `surgery-forge`, `rogue-audit`, `att-rebuild`).<br>3. Ship `#authority` `runtime/local/earn-policy.coax` (`earn.toml` schema, idle/thermal/schedule governors, `0` surviving mutants) + `openagents earn on\|off\|status\|doctor\|limit` CLI.<br>4. Add Darklit `EarnModeView` in `@openagentsinc/ui` (wrapping Pirate XP + class toggles + doctor posture badge) with stories & `check:ui`. | Shipped Pirate XP (`#14534`–`#14537`) | Existing Pirate XP tests & Playwright flows (`SwarmXpUi`, `SwarmXpConvexPersistence`) stay 100% green; `openagents earn doctor` reports real machine tier & Pirate status; `EarnModeView` passes `packages/ui` + `apps/web` checks. |
| **Wave E1 — Tier 1 Confidential Inference (`open` + `OA3E` + GPU Zeroing) in `Earn Mode` (2–3 weeks)** | 1. Ship `psionic-conf` Phase P0 + P1 (`ps_zero_slot_kv_and_act` GPU zeroing on Metal/CUDA, OS process hardening header, `PSQ4ENC3` zero-token-ID L3 cache, in-process `OA3E` blind listener + HW-PSK flag + bucket padding).<br>2. Wire `openagents-earn` to supervise `psionic-*-serve --confidential --zdr` over `#14415` OpenTunnel / `NIP-PYLON` with *"Both, me first"* local-priority preemption.<br>3. Ship **Pylon XP (`pylon-serve`)** blind `OA3E` canary probes + `IR7` top-128 `logit_commit` verification (`#14531`) + buyer-funded `blind_usage` → Convex USD credit settlement (`earnInferenceReceipts`). | `coax#4`, `coax#7–#11`, `psionic#1193`/`#1195`/`#1199` | Live blind `OA3E` turn from Desktop client to an `openagents earn` node (relay sees ciphertext only), GPU readback proves 0-byte residue after slot retirement, canary probe issues signed `3193` Pylon XP award, and buyer spend settles USD micros into provider's Convex balance. |
| **Wave E2 — Tier 2 Hardened OS (`hardened-os` on macOS & `openagents-os-linux`) + Builder XP `3203` Rebuilds (3–4 weeks)** | 1. Complete `@coax/att` (`coax/lib/nostr/att.coax` step 3) for Apple App Attest v3, TPM 2.0 quotes/event logs, and GCP/TDX/SEV-SNP/NVIDIA NRAS.<br>2. Enable `confidential_serving` profile in `openagents-os-linux` (`lockdown=confidentiality` + `oa-lsm.coax` `lsm/ptrace_access_check` & `/proc/<pid>/mem` denial + `oa-sched-ext` local-first priority + TPM2 `oa-signer` HW-PSK).<br>3. Ship **Builder XP (`att-rebuild`)** rewarding independent `NIP-ATT` kind `3203` rebuilds of signed `psionic-*-serve` and `openagents-os` releases. | `coax#10` (P-256/P-384), `openagents-os#11`/`#12`/`#17` | Client verifier computes `AtLevel = hardened-os` from live macOS App Attest & `openagents-os-linux` TPM2 PCR evidence; `ptrace` against `psionic-*-serve` fails with `-EPERM` via `oa-lsm`; Tier 2 nodes earn `1.5×` Pylon XP & Tier 2 USD rates. |
| **Wave E3 — Wizard XP (Behavioral Surgery / Abliteration LoRAs + Parity Gates) (2–3 weeks)** | 1. Wire `#14548` (`behavioral-surgery-v1`) & `psionic#1212` (`#1206`–`#1211`) into `openagents earn` idle GPU/TPU job claims.<br>2. Award **Wizard XP (`surgery-forge` + `eval-check`)** only when an independent checker verifies Gate 1–6 Parity (`ReasonParity`, `VoiceParity`, `SimpleQA`, `AgentDojo`, `WordLoopWatch`) on the produced `adapter_sha256`.<br>3. Auto-publish verified `~30–100 MiB` LoRAs onto **PirateFace** (spawning new **Pirate XP** quests) and bind `lora_sha256` into `NIP-ATT` quotes for Pylon `--lora` hot-swap. | `openagents#14548`, `psionic#1212` | End-to-end LoRA forged or Gate-6-verified by an `Earn Mode` node mints signed `3193` Wizard XP, auto-seeds on PirateFace, and loads on a Tier 1–2 Pylon with `lora_sha256` bound in `OA3E` AAD. |
| **Wave E4 — Tier 3 Verified Bare-Metal OS (`openagents-os-bare`) & Tier 4 Confidential Silicon (`tee-gpu`/`tee-cloud`) (4–6 weeks)** | 1. Mount `OA3E` blind inference + TPM 2.0 PCR 4/7 quote binding + `gmmu_v2` CPU-only key isolation + `0xC7B5` VRAM wipe inside `openagents-os-bare` (`BOOTX64.EFI`), plus `openagents earn overnight-bare` (`bootctl set-oneshot`).<br>2. Wire Tier 4 (`tee`/`tee-gpu`/`tee-cloud`) Intel TDX / AMD SEV-SNP + NVIDIA CC NRAS quotes into `Earn Mode` + `NIP-POL` routing so enterprise buyers enforce `min_tier = tee-gpu` client-side.<br>3. Optional **M7 seL4** `oa_signer` PD hosting `OA3E` / `NIP-ATT` keys isolated from Linux Domain 0. | `openagents-os#5–#8`, `#13`, `#16`, `openagents#14414` | Physical NVIDIA box dual-boots `BOOTX64.EFI`, passes TPM2 PCR 4/7 verification as `measured-bare-metal` (`2.25×` Pylon XP), serves blind `OA3E` Qwen4, and fails closed if any byte of `BOOTX64.EFI` or `.coaxgpu` is modified; Cloud SEV-SNP/TDX+NVIDIA CC VM verifies as `tee-gpu` (`3.0×`). |
| **Wave E5 — Rogue XP (Authorized Whitehat Pentesting, Fuzzing & Red-Teaming) (3–4 weeks)** | 1. Define `#authority` `oa:rogue-scope:v1` signed Target Authorization Manifest schema (refusing any unsigned or external target fail-closed).<br>2. Add `rogue-audit` + `reproduce` worker lane running strictly inside `openagents-os` KVM microVMs (`linux/vmm/` + `oa-egress-proxy.coax`) for Coax `#authority` mutant hunting, parser/protocol differential fuzzing, and AgentDojo prompt-injection red-teaming against OpenAgents & opt-in repos.<br>3. Require independent verifier reproduction before minting `3193` Rogue XP awards or bounty USD credit grants. | `openagents-os#9` (KVM microVMs), `NIP-EVAL` | Sandboxed microVM discovers and submits a reproducible Coax mutant killer or AgentDojo bypass against an authorized `oa:rogue-scope:v1` target; independent verifier reproduces it and mints `3193` Rogue XP; any out-of-scope target is rejected fail-closed at `oa-egress-proxy` and policy layer. |

---

## 6. Anti-Gaming, Sybil & Operational Invariants Across All Classes

1. **One Sybil Anchor Across All 5 Classes:** `xpIdentityLinks` (`1 GitHub ID ↔ 1 reward-eligible account`) and shared per-account monthly promo caps prevent splitting one machine across five accounts or farming promo stipends simultaneously across classes without genuine work.
2. **Promo Pool vs Buyer-Funded Isolation:** Promotional quest stipends (Pirate milestones, Wizard/Rogue/Builder bounties, Pylon canary bonuses) draw from strictly bounded monthly Convex budgets with global circuit breakers (`earnRewardEpochs`), while **metered confidential inference earnings** are funded strictly by real buyer spend (`CreditLedgerService` atomic debit/credit), so high inference demand scales provider payouts naturally without draining promo funds.
3. **Fail-Closed Tier Enforcement (`NIP-POL`):** A client requesting `min_tier = measured-bare-metal` or `tee-gpu` verifies the cryptographic quote locally via `@coax/att` **before** encrypting the prompt with `OA3E`. Neither a relay nor a malicious provider can downgrade a request silently to `open`.
4. **Revocation & Clawback Parity (`kind: 3194`):** Any detected wash-seeding, canary failure, forged Gate-6 parity report, or out-of-scope Rogue submission triggers an irreversible `3194` revocation removing XP from both per-class and overall Trainer levels and halting future promo claims.
5. **Owner-First Local Ergonomics:** Just like `docs/coder-earn.md` and Darkbloom's *"Both, me first"*, local interactive desktop/agent usage ALWAYS preempts background Earn Mode jobs via `earn.toml` idle timers, GPU thermal/power caps, and `oa-sched-ext` (`openagents-os-linux`) — so turning on Earn Mode never degrades the user's own machine.
