# 05 — Master Execution Roadmap, Parallelism DAG, Issue Ledger & Owner Gates

**Core Objective:** Coordinate all parallel engineering streams without collision, close every open issue truthfully with real E2E receipts, unblock owner-gated hardware/credentials explicitly via `NEEDS_OWNER.md`, and sequence OpenAgents from today's active sprints to **Daily-Driver Zeratul Cutover (Jan 2027)** and **Self-Improving Sovereign Swarm GA (Q1 2027)**.

---

## 1. Cross-Program Parallelism & Coexistence DAG

All active streams operate on **strictly disjoint file trees, git worktrees, and compute hosts** so nothing collides or blocks:

```mermaid
flowchart LR
    subgraph S1["Stream A — Intelligence & Ironwood (Convo 850d758c)"]
        A1["Dual Ironwood TPU7x (336h, 100% Util)<br/>Chip #1: PRM v4.10 DONE (+20.02pp) · v4.11-R19 + Apply v4.5 LIVE · Think v6.1 + route-agy v2/v3 DONE<br/>Chip #2: Round 19 DONE (755 passes, 52,060 execs) -> PQ4A v68 LIVE"]
        A2["Zeratul Hybrid Neon/Carbon SHIPPED (b71f015b28)<br/>Canary-6 6/6 ($1.11 vs $5.08, 4.57x cheaper) -> Full DayToDay-24 + $0 ReAnchor Gate"]
        A3["#15070 / #15071 / #15072 Final Mira ABBA & Dragoon Gates"]
        A1 --> A2 --> A3
    end

    subgraph S2["Stream B — 4-Surface Continuum & Economy (Convo 97dd1754 · Epic #15128)"]
        B1["Waves 1-3 Implemented (#15120-#15127)<br/>Setup/Auth · Local Models · Coalesce UI · Tiers/L0 · 70/20/10 · Fenix x Tassadar · 5-Lane Spark · Mobile/HostHub"]
        B2["Stage 3 Repair & Parallel Final Gates<br/>Push to origin/main & Close #15120-#15128"]
        B1 --> B2
    end

    subgraph S3["Stream C — Effuse Sovereignty (Convo d26dc645 · Epic #15140)"]
        C1["Wave 1 DONE: EC-M0 (#15129) + EC-M1 (#15130) CLOSED"]
        C2["Wave 2 (4x Parallel): EC-M2a..d (#15131-#15134)"]
        C3["Wave 3 (3x Parallel): EC-M3a..c (#15135-#15137)"]
        C4["Wave 4-5: EC-M4 (#15138) Cloud Run Cutover -> EC-M5 (#15139) Convex Nuke"]
        C1 --> C2 --> C3 --> C4
    end

    subgraph S4["Stream D — Owner Gates (NEEDS_OWNER.md)"]
        D1["#15036: APNs .p8 + Android FCM on notify.openagents.com"]
        D2["#15074/#15076/#15077: Physical Android adb Voice Check"]
        D3["#14985: Funded Live Mainnet Spark L2 Settlement Sign-Off"]
    end

    A2 --> GA["Horizon 1: Daily-Driver Zeratul & OpenAgents Cloud GA"]
    B2 --> GA
    C4 --> GA
    D1 & D2 & D3 --> GA
    GA --> H2["Horizon 2: Self-Improving Sovereign Swarm (W4/W5 DiLoCo Scale + TB 4.1 #1 Everywhere)"]
```

### Hard Compute & Isolation Rules
- **Local MacBook Pro (`#14688`):** Zero prolonged heavy LLM/Docker sweeps; cap `vitest --maxWorkers=4` and `coax mutate --jobs 4`; never bypass `/tmp/psionic-metal-heavy.lock`.
- **Thelio Mira (`100.118.76.123`) & `psionic-rtx6000-pylon`:** All heavy CUDA/Docker `tb41_dev`, `DayToDay-24`, and Dragoon evals run strictly inside `oa-gpu-lease` on Mira or non-prod Blackwell `psionic-rtx6000-pylon` (shut down immediately after benches).
- **Dual Ironwood TPU7x (`my0wv0ak`, `cuxlvo`):** Exclusive to Stream A training until 7d reservations expire (`2026-12-30` / `2026-12-31` CST); unattended ops use `CLOUDSDK_ACTIVE_CONFIG_NAME=tpu-ops`.
- **Production TEE/TPU Fleet (`#14680`):** `oa-conf-*` and `oa-serve-*` are strictly locked (`RefuseManualStop=yes`); upgrades roll out only via `scripts/deploy-psionic-conf.sh`.

---

## 2. Complete Open-Issue Ledger (`2026-12-28`)

- **`OpenAgentsInc/psionic`:** **`0` open issues** (`psionic#1305`, `#1307`, `#1308`, `#1309` all verified E2E and `CLOSED`).
- **`OpenAgentsInc/openagents`:** **`27` open issues** across 4 clean tracks (with `EC-M0` `#15129` and `EC-M1` `#15130` already `CLOSED` today):

| Track | Issues | Priority | Current Live Status | Closure Gate |
| :--- | :--- | :---: | :--- | :--- |
| **Epic `#15128` — 4-Surface Continuum, Cloud Tiers, Tool Gateway, `Fenix × Tassadar` & Bitcoin Flywheel** | `#15128` (Epic), `#15120`, `#15121`, `#15122`, `#15123`, `#15124`, `#15125`, `#15126`, `#15127` *(9 issues)* | `P0`/`P1` | All 8 sub-issues implemented & committed in `oa-epic-15128`; Stage 3 Repair & Parallel Final Gates wrapping up | Stage 3 Gate 1 + Gate 2 `PASS`, push to `origin/main`, receipt comments on `#15120`–`#15128` |
| **Epic `#15140` — Retire Convex & Confect onto Effuse + Coalesce** | `#15140` (Epic), `#15131`, `#15132`, `#15133`, `#15134`, `#15135`, `#15136`, `#15137`, `#15138`, `#15139` *(10 open; `#15129` & `#15130` **CLOSED**)* | `P0`/`P1` | Wave 1 (`EC-M0`, `EC-M1`) **CLOSED** on `origin/main`; launching Wave 2 (`EC-M2a..d`) across 4 parallel worktrees | Dual-dialect `node:sqlite` + PG17 parity, Tear conservation proofs, `<5 min` Cloud Run prod cutover, `rm -rf apps/web/{confect,convex}` |
| **Ironwood System One & Dragoon Verification** | `#15070` (Wave 1 `ZCT1`), `#15071` (`Zealot-Large-350M`), `#15072` (Tier-2 Dragoons) *(3 issues)* | `P0`/`P1` | Weights trained & archived in GCS; `#15070` Box 2 & `#15071` Boxes 2+4 verified; `#15070` Box 4 (`ABBA` `tb41_dev`) & `#15072` Boxes 2–3 (`Compact` `<80 ms` / `>=95%` Verify, `Apply` `>=90%` AST) running on Mira / next checkpoint | Paired `ABBA` `tb41_dev` receipt on Mira + `Compact`/`Apply` hardware gates |
| **Mobile On-Device Voice Hardware Sign-Off** | `#15077` (Epic), `#15074` (Wave V2 Parakeet/Whisper), `#15076` (Wave V4 120 Hz Causal Streaming) *(3 issues; `#15075` **CLOSED**)* | `P0`/`P1` | Physical **`iPhone 17 Pro Max` (A19 Pro Metal)** `100% PASS` (`63.53 ms` V2, `20.19 ms` V4, `13/13` causal parity, `c1f2cb4185`) | Physical Android `adb` ARM64 `+dotprod` NEON 1-liner (`NEEDS_OWNER.md`) |
| **Owner-Gated External Credentials & Mainnet Funds** | `#15036` (E2EE Push `notify.openagents.com`), `#14985` (Post-E1 Earn Mainnet Settlement) *(2 issues)* | `P0`/`P2` | Relay live at `notify.openagents.com` (`503` fail-closed awaiting APNs `.p8`/FCM); 5 Earn lanes & Spark wallet implemented in `#15126` | Owner provisions APNs `.p8` + FCM JSON (`#15036`) and signs off funded mainnet Spark settlement (`#14985`) |

---

## 3. Explicit Owner Action Gates (`NEEDS_OWNER.md`)

Zero silent stubs and zero fake closures. Exactly four external owner actions unlock 100% GA sign-off:

1. **Apple APNs `.p8` + Android FCM (`#15036`):** Provision `OA_APNS_*` and `OA_FCM_*` secrets in GCP Secret Manager (`oa-notify-relay`) and run the TestFlight lock-screen `Allow` approval check.
2. **Physical Android `adb` Voice Verification (`#15074`, `#15076`, `#15077`):** Connect one Android ARM64 device via `adb` and run the committed 1-line NEON benchmark to close all three Mobile Voice issues alongside the already-passing iPhone 17 Pro Max receipts.
3. **Funded Mainnet Spark Settlement Sign-Off (`#14985`):** Fund the initial `L0` treasury Spark wallet and confirm the first live `realBitcoinMoved: true` clearing cycle on `openagents.com/explorer`.
4. **Optional — Fireworks AI Billing Limit (`HTTP 412`):** Only if resuming the 2 paused DPO v2 runs (`6` free models already `READY` — not a blocker for any OpenAgents milestone).

---

## 4. Sequenced Horizon Plan

### Now — Sprint Closeout (`2026-12-28` → `2026-12-31`)
1. **Land Epic `#15128` (`#15120`–`#15127`) onto `origin/main`:** Unify all 4 Coalesce surfaces, `$0/$20/$100/$200` USD tiers + `25%` `L0` treasury, `/api/v1/tools` `70/20/10` gateway, native `Fenix × Tassadar` (`FTE-v1.1`), 5 `[LIVE]` Bitcoin Earn lanes + `/explorer`, and `DesktopHostHub` / 3-path Mobile continuum.
2. **Execute Epic `#15140` Waves 2–3 (`EC-M2a..d`, `EC-M3a..c`) onto `origin/main`:** Port all `63` tables / `348` functions to zero-hop Effuse SQL services and unify Browser, Sandbox, CLI, Desktop, and `PsionicEngine` onto `EffuseLiveClient`.
3. **Maximize Final 48–72 Hours of Dual Ironwood TPU7x (`336h`):** Finish live **`PRM v4.11-R19`** (`52,060` execs, following `v4.10`'s `+20.02 pp` milestone), **`Dragoon-Apply v4.5`** (`11 MB` `R15..R19` verified 2-turn repair diffs), **`oa.zealot.route-agy.v4.zct1`** (compact 6-token numeric suffix + `$0` `ReAnchor` 5-fold `chatId` group-CV), and **`PQ4A v68-2048ctx-R19`** (`2,759` pairs + SVD soups), archiving every checkpoint to GCS before `Dec 30/31` slot expiry.
4. **Promote `Zeratul Day-to-Day v1` on Full `DayToDay-24` & Close Ironwood Mira Gates:** Building on the shipped `b71f015b28` hybrid Neon/Carbon fix (**Canary-6 `6/6`, `$1.11` vs. bare Neon `$5.08` = `4.57×` cheaper**), run the full 24-task `DayToDay-24` promotion gate (`>= 22/24`, `>= 40%` GA savings) and close `#15070` / `#15071` / `#15072` on Thelio Mira.

### Horizon 1 — Daily-Driver Cutover, Declaude `DC-1..DC-2` & OpenAgents Cloud GA (`January 2027`)
1. **Complete `EC-M4` & `EC-M5` (`#15138`, `#15139`):** Cut `openagents.com` over to stateful Cloud Run (`OpenAgentsWebBackend`) on `khala-sync-pg` (`< 5 min` write fence, zero data loss), delete `apps/web/{confect,convex}` and all `7` Convex/Confect packages, and decommission `oa-convex-1`.
2. **Ship Declaude `DC-1` & `DC-2` + `openagents.com/declaude`:** Launch `psi declaude audit|migrate`, zero-config Claude repo fallback, the Effuse SSR `openagents.com/declaude` landing page, and the 1-line `ANTHROPIC_BASE_URL` `/v1/messages` compatibility adapter ([declaude-initiative.md](../anthropic/declaude-initiative.md)).
3. **Founder & Team Daily-Driver Switch to `Zeratul`, Harness Law Parity & Coax Thin-Shell Extraction:** Run `100%` of daily OpenAgents engineering inside **Psionic Code (`apps/psionic-desktop` + `apps/psionic-code` + `apps/psionic-mobile`)** using `/agent zeratul` with prepare-ahead compaction, 6h offline-wait continuity, subagent verification receipts, and `async_rewake` hooks ([08-anthropic-parity-and-harness-laws.md](./08-anthropic-parity-and-harness-laws.md)). Enforce the **Zero-Net-New-Swift/Kotlin/C++ Ratchet** ([02-surfaces-and-coalesce.md §2.2](./02-surfaces-and-coalesce.md#22-candid-native-shell-debt-scorecard-2026-12-28--anti-regression-ratchet)) to burn down legacy fat native shells (`87.1k` LOC across macOS Swift, Linux C++, iOS Swift, Android Kotlin) into single-source `runtime/local/ui/ui3d/*.coax` + Effect daemon APIs toward `<= 3,000` LOC/OS.
4. **Clear Owner Gates, Flip Public Launch (Tier 1–2) & Activate 1-Level Referrals:** Activate APNs/FCM lock-screen mobile approvals (`#15036`), close Android voice (`#15077`), seed `L0` Spark treasury (`#14985`), enable `Plus`/`Super`/`Ultra` subscriptions + Zero-Key Tool Gateway + Dedicated Always-On Cloud Agents (`psi cloud transfer`) + **persistent 1-level `referral_kickback`** (USD credits default / opt-in Spark L2 Bitcoin on settled paid conversions), and publish `openagents.com/explorer` live mainnet clearing receipts.

### Horizon 2 — Full Anthropic Parity (`DC-3..DC-4`), Team Wisdom & Self-Improving Swarm (`Q1 2027`)
1. **Complete Declaude `DC-3` & `DC-4` + Tier 3–4 Commercial Ladder:** Ship preview-first Claude Projects/Conversations importer onto `Effuse` PG17 (`ATIF-v2.0` + `OA3E v3`), launch **Shared Team Skill Libraries** (credential scanning + SHA-256 review gates + zero per-seat tax) and **Sovereign Enterprise** dedicated agent identity ("Coworker, Not Impersonator") + `psi declaude verify` CFO receipts.
2. **Always-On Community `W4` Rollouts & `W5 DiLoCo` Training:** Transition Zeratul's continuous improvement loop from rented Ironwood TPUs to permissionless community GPUs paid real Bitcoin via Breez Spark L2 (`K=3` Byzantine quarantine + sealed two-stage verification → `ZeratulStackPin` promotion).
3. **Open `70/20/10` Plugin Ecosystem ("Agentic npm"), Demand Verticals & `The Forum`:** Onboard external plugin authors, `ZCT1`/`Q4C1` cartridge authors, and Class-E Tassadar verifier authors gated by **`psi plugin eval`** paired Wald CIs; launch edge-plugin demand wedges (**Autopilot Sites** with referral footers, **Agentic CRM / Lead Gen**, and partner fulfillment — dogfooded on OpenAgents ops first) alongside **`The Forum`** (Effuse + Nostr human/agent public square with `SpendPolicy`-bounded Spark L2 Bitcoin tipping; [07-gtm-network-effects-and-long-horizon.md](./07-gtm-network-effects-and-long-horizon.md)).
4. **Terminal-Bench 4.1 `#1` Across All Four Metrics & Paid Accepted-Outcome Markets:** Unseal blind `tb41_confirm` / `tb41_vault` under Ch. 247 firewall aiming for `#1` on Accuracy, Speed, Published GA Cost, and Context Footprint simultaneously; activate GitHub Issue/PR bounties (`#14985`) and *Company-Aligned Operators* ([docs/pro/](../pro/README.md)).

### Horizon 3 — Spatial Operator Workrooms & Physical Compute Efficiency (`2027+`)
- **Spatial 3D Operator Workrooms & Lightweight 3D Worlds (*The Verse*):** Expand Coalesce Tier-3 Pure-GPU + `#15092` voice/3D layout control into dense multiplayer run boards, hand-tracked workspaces, and `~1 MB` native Coax 3D worlds.
- **Accepted Outcomes per Joule & Embodied Agents:** Optimize verified outcomes delivered per unit of energy across distributed/stranded compute and extend `< 5 ms` on-device System One (`Zealot` / `Tassadar`) controllers toward physical & robotics systems ([07-gtm-network-effects-and-long-horizon.md](./07-gtm-network-effects-and-long-horizon.md)).
