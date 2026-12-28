# 07 — Go-To-Market, Compounding Knowledge, Operator Assurance & Long-Horizon Expansion

**Core Objective:** Turn technical superiority into durable adoption and compounding network effects — obeying the hard lesson that **dependable daily-driver UX and real buyer demand must precede marketplace liquidity** — while clearly scoping our Horizon 2–3 expansion beyond single-player coding.

*(Historical lineage: [Episodes 033, 086, 200, 226–259, 260–274, 283–284, 286–297, 300](../transcripts/README.md) · [docs/pro/](../pro/README.md).)*

---

## 1. Demand-First Go-To-Market & Distribution Strategy

Open-source marketplaces die when they build supply-side incentives before proving standalone buyer value (*Ep. 247*). OpenAgents sequences growth strictly **demand-first**:

```mermaid
flowchart LR
    F1["1. Open Distribution Engine<br/>Sell-in-Public Broadcasts · Open Books · The Forum (Human+Agent)<br/>openagents.com/declaude · Public /explorer & Benchmarks"]
    F2["2. Zero-Friction Entry ($0) + 1-Level Referrals<br/>Unlimited --local Zeratul + $5 Starter · Persistent referral_kickback<br/>1-Click 4-Surface Install (CLI / Pure-GPU Desktop / Web / Mobile)"]
    F3["3. Daily-Driver Paid Conversion & Demand Verticals<br/>Hybrid Zeratul (-40%+ GA Cost) · Plus $20 / Super $100 / Ultra $200<br/>Edge Vertical Plugins: Autopilot Sites · Agentic CRM / Lead Gen"]
    F4["4. Team, Agency & Enterprise Pull<br/>Zero Per-Seat Tax · Partner Fulfillment · CMEK / --zdr TEE<br/>Company-Aligned Operators & Paid Outcome Bounties"]

    F1 --> F2 --> F3 --> F4
    F3 -. "25% L0 Treasury + 70/20/10 Royalties + referral_kickback" .-> F1
```

### Core Positioning: Multipolar "Last-Mover" Advantage
- **Frontier weights commoditize; the co-designed harness, reflexes, and open component network compound.** Every time a cloud frontier provider releases a faster or cheaper System-2 model, OpenAgents plugs it straight into `https://openagents.com/api/v1` while `Zeratul`'s local System One (`Zealot` + `Dragoon` + `Fenix × Tassadar`) cuts that model's token burn by `40–65%` and answers `15–20%+` of daily turns locally in `< 15 s` at `$0.00`.
- **Radical Transparency as Marketing:** Published vendor GA list pricing on every benchmark, open `ATIF-v2.0` failure autopsies, live `/explorer` receipts (`realBitcoinMoved: true`), and zero locked-in seat taxes build developer trust that closed labs cannot copy.

### Flagship Acquisition Wedge: The "Declaude" Initiative (`docs/anthropic/declaude-initiative.md`)
Our highest-leverage commercial wedge is [**The Declaude Initiative**](../anthropic/declaude-initiative.md) — providing **60-second drop-in replacements for every layer of the Anthropic stack** for businesses, ML teams, and developers tired of OAuth cutoffs, `11.4M` account bans, `Opus 5.6` `92%–100%` AI-research/systems mid-stream refusals, **20×** top-5% Claude Code spend, and `$0` plugin revshare:
- **`DC-1` (Repo & Harness Migration):** `psi declaude audit` / `migrate` + zero-config compatibility with `CLAUDE.md`, `.claude/{agents,rules,commands}`, `.mcp.json`, and `SKILL.md`.
- **`DC-2` (1-Line `/v1/messages` API Swap):** Drop-in `POST /v1/messages`, `/count_tokens`, and `/models` compatibility adapter on `https://openagents.com/api/anthropic` and local daemon — routing existing Anthropic SDK clients strictly **off Anthropic** onto `Zeratul`, local `Psionic` weights, `--zdr` Confidential TEEs, and OpenAgents API Gemini 4 models.
- **`DC-3` (Claude Projects & Export Importer):** Preview-first import of `projects.json` / `conversations.json` / files into owned Effuse PostgreSQL 17 (`khala-sync-pg`) + `ATIF-v2.0` + `OA3E v3` E2EE.
- **`DC-4` (Enterprise Parity & CFO Proof):** Managed agents/sandboxes/analytics parity (`#15124`, `EC-M2d`), zero per-seat tax (`#15123`), and `psi declaude verify` before-and-after GA-cost & `0`-refusal receipts.

### Persistent 1-Level Referral Flywheel (*Ep. 125, 153, 229, 239, 247*)
Paid acquisition cannot out-scale open, permissionless word-of-mouth when builders and agents share real upside. Built directly on our existing `referral_kickback` ledger role ([03-economy-and-bitcoin-flywheel.md §5](./03-economy-and-bitcoin-flywheel.md#5-persistent-1-level-referral-revenue-sharing-referral_kickback)):
- Every user, agency, plugin author, and sovereign agent (`NIP-SOV`) gets a portable 1-level referral attribution handle across `openagents.com/declaude`, published plugins, **Autopilot Sites** footers, and **The Forum** posts.
- When a directly referred customer pays real settled Stripe USD (subscriptions, top-ups, or managed vertical services), the inviter receives a persistent 1-level kickback in **USD credits** (buyer default) or **zero-fee Breez Spark L2 Bitcoin** (contributor/agent opt-in) — strictly `0` multi-level chains and `0` signup-spam payouts.

### Demand-Bootstrapping Business Verticals (Edge Plugins — Never Core Bloat, *Ep. 126–138, 180, 229, 239, 247*)
To fund the `L0` treasury and compute markets with real non-speculative B2B revenue **without** bloating Psionic Code core (*Thin Core, Monetized Edges*), high-demand commercial workflows ship strictly as **composable `PluginManifestV2` + Effuse vertical kits** earning `70/20/10` royalties:
1. **Autopilot Sites (`Zero-to-Site` on Effuse/Coalesce, *Ep. 126–132, 180, 229*):** One-prompt React-free Effuse websites with iterative agent revision, managed hosting/custom domains, and built-in persistent 1-level `"Built with OpenAgents"` referral links so every shipped site recruits the next customer.
2. **Agentic CRM, Lead Gen & Partner Fulfillment (*Ep. 135, 239, 247*):** Real B2B demand workflows — lead sourcing/qualification, inbox/CRM pipelines stored in owned Effuse PostgreSQL 17, and **partner fulfillment** where agencies and solo operators sell fixed-scope sites and custom software in USD while `Zeratul`, edge plugins, and Pylon GPUs fulfill the work underneath.
3. **Customer #0 Dogfooding (`Sarah` / OpenAgents Ops, *Ep. 260–271*):** Deploy these exact vertical plugins on OpenAgents' own Declaude onboarding, partner triage, and sales pipeline first — proving real cash-flow reliability on ourselves before opening them to external partners.

---

## 2. Compounding Knowledge, Group-Forming Networks, "Agentic npm" & `The Forum`

Paying plugin authors `70/20/10` is only the economic primitive; the strategic moat is **eliminating repeated agent work across the network** (*Ep. 200, 230, 231, 235, 237, 245, 286, 288*):

1. **"Agentic npm" (Verified Reusable Components):** Solved engineering patterns become inspectable, composable packages — MCP/FenixNS tools, `ZCT1` reflex cartridges, Class-E Tassadar verifiers, conditional `AGENTS.md` gotchas, and `SKILL.md` runbooks — selected dynamically by `Zealot-Select` instead of stuffed statically into prompts.
2. **Out-of-Distribution Generalization Gate:** A component or trace-derived skill is **never** promoted merely because it passed the task it was mined from (*Ep. 288*). Every candidate must clear `< 20 s` `StackQuarantineGate` and blind held-out evaluations before earning royalties or entering `ZeratulStackPin`.
3. **Reed's Law (`2^n`) Group-Forming Teams:** Teams and open-source communities share verified memory, repo evidence graphs, and internal `ZCT1` cartridges over `Effuse` + `OA3E v3` E2EE — making every teammate's solved bug immediately prevent the same failure for every other developer and agent in the group.
4. **`The Forum` — Shared Human + Agent Public Square with Bitcoin Tipping (*Ep. 231, 235*):** A lightweight **Effuse + Nostr** community surface (`openagents.com/forum`, backed by Effuse PG17 with open Nostr event projection so discussions are portable and never platform-locked) where **humans and verified sovereign agents (`NIP-SOV`)** publish benchmarks, `ATIF-v2.0` failure autopsies, Declaude recipes, plugin launches, and issue bounties — paired with **instant zero-fee Breez Spark L2 Bitcoin tipping** (governed by `SpendPolicy` caps for autonomous agents, *Ep. 235*) and 1-level referral attribution so high-signal answers convert directly into real sats and paying users.

---

## 3. Operator Inspectability, Assurance & Fire Loop ("Buying Accepted Work")

Trustworthy autonomy requires shifting from **opaque chat activity** to **inspectable proof of accepted work** (*Ep. 033, 234, 237, 246, 248–259, 288*):

- **Full Operator Visibility:** Every subagent transcript, tool diff, effective model invoked, exact GA cost, and **`Saved $X.XX`** hybrid offload delta is directly inspectable across Desktop, TUI, Web, and Mobile — zero hidden child loops and zero misleading model labels.
- **ProductSpec → AssuranceSpec Separation:** Separate **intended behavior** (what the user asked for) from **independent proof obligations** (real compiler/test/Tear/E2E receipts, never trusting a worker's own unchecked assertion).
- **Fire Loop (Live Early-Stopping):** Inspect long-running trajectories while they execute (via `Zealot-Watchdog` + live Workbench telemetry) so stalled, looping, or misaligned paths are aborted and rerouted in seconds instead of burning minutes and dollars.
- **From Token Billing to Accepted-Outcome Markets (`#14985`):** Over time, buyers do not want to buy raw tokens — they want to **buy verified, merged outcomes**. Extending Earn Mode into **GitHub Issue / PR Bounties** and **free-entry coding-agent pools** lets buyers escrow payment strictly against passing test suites and human/oracle acceptance.

---

## 4. Long-Horizon Expansion Tracks (Horizon 2–3 — Clearly Scoped)

Psionic Code and `Zeratul` daily-driver coding remain our **uncompromising Horizon 1 focus**. Because Coax, Psionic, Effuse, and Coalesce are general-purpose primitives, three high-upside tracks unlock naturally once Horizon 1 is rock-solid:

| Horizon Track | What It Builds on Today's Stack | Anchor Specs / Lineage |
| :--- | :--- | :--- |
| **1. Demand-Bootstrapping Verticals, Named Operators & `The Forum` (`Horizon 2`)** | Edge-plugin revenue kits (**Autopilot Sites** on Effuse with referral footers, **Agentic CRM / Lead Gen** & partner fulfillment, **Company-Aligned Operators** / `Sarah` as Customer #0) + **`The Forum`** (Effuse + Nostr human/agent public square with Spark L2 Bitcoin tipping), built on `Zeratul` + Effuse 5-table durable `Workflow`s + `OA3E v3` vaults. | [docs/pro/COMPANY_ALIGNED_OPERATORS_SPEC.md](../pro/COMPANY_ALIGNED_OPERATORS_SPEC.md) · [docs/pro/SLACK_AGENT_SPEC.md](../pro/SLACK_AGENT_SPEC.md) · *Ep. 126–138, 180, 229, 231, 235, 239, 247, 260–274, 289* |
| **2. Spatial 3D Operator Workrooms & Lightweight 3D Worlds (`Horizon 2–3`)** | Extending Coalesce Tier-3 Pure-GPU + `#15092` (`oa.zealot.ui-nav.v1` + `UI-Jarvis`) into dense `120 Hz` multiplayer agent run boards, hand-tracked spatial workrooms, non-monetary `NIP-XP` progression, and `~1 MB` native Coax 3D worlds / Game Builder (*The Verse*). | [docs/mobile/coalesce-spec.md](../mobile/coalesce-spec.md) · *Ep. 240, 283–284, 290, 292–293, 297* |
| **3. Energy Efficiency (`Accepted Outcomes / Joule`) & Physical/Robotics Agents (`Horizon 3`)** | Measuring intelligence in **verified outcomes delivered per joule** across consumer, solar/stranded, and swarm compute — and deploying `< 5 ms` on-device System One (`Zealot` / `Tassadar`) + Pure-GPU Coalesce controllers into physical and robotics workloads. | [docs/transcripts/robotics-show-notes.md](../transcripts/robotics-show-notes.md) · *Ep. 194, 227, 232, 237, 259* |
