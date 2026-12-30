# Zeratul Apex: Full-Cloud, No-Expenses-Spared System-One + System-Two Coding Organism Specification

- **Date:** `2026-12-29`
- **Status:** Canonical Architecture Specification (Companion to [Peon MVP Spec](./2026-12-29-peon-mvp-spec.md), [Master Plan Pillar 1](../master-plan/01-intelligence-and-zeratul.md), [Universal S1-First Thesis](./2026-12-29-universal-s1-first-harness-acceleration-thesis.md), and [Golden Trace Contract](./2026-12-29-zeratul-golden-trace-contract-and-auto-hillclimb-spec.md))
- **Core Product Split:**
  - **`Peon`** — Local-centric, sovereign, zero-cost-floor coding organism for Browser WebGPU (`https://peon.openagents.com`), iOS/Android Mobile (`apps/psionic-mobile`), and offline/edge Desktop.
  - **`Zeratul` (`Zeratul Apex`)** — Full-cloud, no-expenses-spared, maximum-performance + maximum-efficiency + maximum-speed + maximum-intelligence System-One + System-Two coding organism for Psionic Code Desktop (`apps/psionic-desktop`), Psionic Code TUI/Daemon (`apps/psionic-code`), OpenAgents Web (`apps/web`), and autonomous cloud sandboxes (`world.cloud-boat` / `world.remote-host`).

---

## 1. Executive Thesis — Two Organisms, One Shared Physics

OpenAgents previously overloaded the name `Zeratul` to mean both *"can this run offline on a phone/browser in 365 MB?"* and *"can this beat raw frontier models on Terminal-Bench 4.1 and multi-issue monorepo epics?"* Those two missions have **opposite optimization objectives**:

1. **`Peon` optimizes for sovereignty, footprint, and offline survival.**
   - Target envelope: `~1.4 MB` `peon-core.wasm` + `~98 MB` `Zealot-96M` Q8 (or `~50 MB` experimental Q4-QAT) + `325 MiB` `Peon-0.6B-v1-Q4_0.gguf` (`95.0%` OARP1) or `928 MiB` `Peon-1.7B-v1-Q4_0.gguf` (`92.5%` OARP1+Mobile).
   - Never requires cloud credits or WAN connectivity; optionally bursts to Cloud TEE `openagents/pq4a` or a paired Mac.
   - Runs in every browser tab (`https://peon.openagents.com`), on iOS/Android (`apps/psionic-mobile`), and on local laptops with zero recurring API bill.

2. **`Zeratul` (`Zeratul Apex`) optimizes for absolute capability, wall-clock speed, and Pareto intelligence-per-dollar — with NO artificial compute starvation.**
   - **"No expenses spared" does NOT mean wasting tokens like a blind append-only chatbot.** Raw frontier agents burn `$5–$16+` on routine tasks because they use `$3–$4/1M` uncached input + `$15–$20/1M` output generative models as slow, serial, uncalibrated discovery loops.
   - **`Zeratul Apex` spends intelligently across EVERY tier of the stack simultaneously:**
     - **Tier 0 (`< 1 ms`, exact):** Coax `#authority` deterministic FSMs, `Fenix` (`OARP1` + `FenixNS` + `< 1 ms` `K=8` speculative `cowfs` branching), and `/dev/tassadar` C11-VM (`|v| <= 2^26`) + Class-E WASI exact verifiers.
     - **Tier 1A (`1–5 ms`, sub-5 ms Reflex System One):** Local/Edge **`Zealot-96M`** + orthogonal `1.75 MB` `ZCT1` cartridges + **`Zealot-Large-350M`** asymmetric split-conformal cascade (`4.4 ms` blended, `+22.73 pp`) + **`Zealot-PRM-350M`** (`293 MiB`, `+20.00 pp` Best-of-K trajectory reranker).
     - **Tier 1B (`120–170 ms`, Frontier Cloud System One):** Google **`gemini-decision-2`** via OpenAgents' server-side **`POST /api/v1/decisions`** gateway — **262,144-token native multimodal shared context** (code, diffs, git logs, screenshots, video, PDFs, audio), up to **1,000 parallel `noul`/`choice`/`score` questions in ONE forward pass**, **`$0.10 / 1M` input tokens**, **`$0` output tokens**, zero hidden thinking-token bills.
     - **Tier 2 (`15–120 ms`, Mechanical Hands & High-Throughput Speculators):** Psionic **Dragoons (`300M` `DQ8`)** (`Tassadar` exact math/offset/SQLite/binary compiler at `2,239/2,240 = 99.96%`, `Compact` lossless compressor, `Apply` exact patcher, `Think` structured planner) + **Cloud TEE `PQ4A`** (`openagents/pq4a-confidential`, `$0.027 / $0.00135 / $0.162` per 1M, `--zdr`) for parallel draft/speculative exploration and cheap bulk mechanical edits.
     - **Tier 3 (Full Uncapped Frontier System Two via `https://openagents.com/api/v1`):**
       - **`google/gemini-helium`** (`$1.50 / $0.075 / $7.50` per 1M GA) — ultra-fast cloud specialist & parallel swarm worker.
       - **`google/gemini-4-neon`** (`$3.00 / $0.15 / $15.00` per 1M GA) — primary frontier coding, multi-file debugging, & execution engine.
       - **`google/gemini-4-carbon`** (`$4.00 / $0.20 / $20.00` per 1M GA) — deep architectural synthesis, multi-issue epic coordination, adversarial design review, & hard-tail rescue (`effort: high`).

> **The Paradox of `Zeratul Apex`:** By deploying **more specialized intelligence** (local `Zealot-96M/350M` + cloud `gemini-decision-2` + `Dragoons/Tassadar` + `PQ4A` + `Helium`/`Neon`/`Carbon` + `K=8` speculative `cowfs`), Zeratul achieves **HIGHER accuracy**, **LOWER wall-clock latency**, AND **3–5× LOWER published GA cost** than calling bare `Neon` or `Carbon` directly.
>
> **Empirical Anchor Already on `origin/main` (`641a6d3568`):** Even BEFORE adding `gemini-decision-2` (Tier 1B) or `K=8` speculative `cowfs` swarms, Zeratul Hybrid already beat bare `google/gemini-4-neon` outright on `DayToDay-24`: **`22/24 (91.7%)`** vs. **`21/24 (87.5%)`** at **`$4.4899` vs. `$15.7256` GA (`-71.4%` / `3.50×` cheaper)** with `0` timeouts and `0` infra faults.

---

## 2. Side-by-Side Architecture Matrix — `Peon` vs. `Zeratul Apex`

| Dimension | **`Peon`** *(Local-Centric Organism)* | **`Zeratul Apex`** *(Full-Cloud Organism)* |
| :--- | :--- | :--- |
| **Primary Mission** | Instant, private, offline-capable coding anywhere at `$0.00` floor | Maximum intelligence, wall-clock speed, & efficiency on hard real-world engineering |
| **Surfaces** | Browser (`https://peon.openagents.com`), iOS & Android (`apps/psionic-mobile`), local offline Desktop | Psionic Code Desktop (`apps/psionic-desktop`), TUI/Daemon (`apps/psionic-code`), Web (`apps/web`), Cloud Sandboxes (`world.cloud-boat`), Swarms |
| **Offline Guarantee** | **100% offline** (WebGPU/WASM or on-device Metal/Vulkan) | Cloud-first via `https://openagents.com/api/v1` (graceful local fallback if WAN drops; `--zdr` TEE mode available) |
| **Tier 0 Determinism** | `peon-core.wasm` (`#authority` Coax FSMs, `OARP1`, OPFS CoW) | Native Coax `#authority` C11, `FenixNS` Plan 9 mounts, `K=8` `cowfs` branching, `/dev/tassadar` C11-VM + Class-E WASI |
| **Tier 1A: Local/Edge System One (`1–5 ms`)** | `Zealot-96M` Q8 (`98 MB`) + `8` orthogonal `ZCT1` cartridges (`action.v1.1`, `peon-steer.v1`, `evidence.v3.7`, `verify.v3.8+`, `flag-sec`, `route-agy`) | **Same `Zealot-96M` + `ZCT1` fleet** (for sub-5 ms inner-loop reflex & on-device BIO PII redaction) **+** **`Zealot-Large-350M` Conformal Cascade (`4.4 ms`, `+22.73 pp`)** **+** **`Zealot-PRM-350M` (`293 MiB`, `+20.00 pp` Best-of-K)** |
| **Tier 1B: Cloud System One (`120–170 ms`)** | None (by design — stays local/offline) | **Google `gemini-decision-2`** via OpenAgents server-side `POST /api/v1/decisions` (`256K` native multimodal, up to `1,000` parallel `noul`/`choice`/`score` checks per pass, `$0.10/1M` in, `$0` out) |
| **Tier 2: Mechanical Hands** | None on Tier 0–2 browser; optional `Dragoon-300M` on Mobile (`iOS`/`Android`) | Full **Psionic Dragoon 300M Fleet** (`Tassadar v7.1+`, `Compact`, `Apply`, `Think`) **+** **Cloud TEE `PQ4A`** (`openagents/pq4a-confidential`, `$0.027/$0.162` per 1M) |
| **Tier 3: System Two Executors** | `Peon-0.6B-v1-Q4_0` (`325 MiB`, `95%` OARP1) or `Peon-1.7B-v1-Q4_0` (`928 MiB`, `92.5%` OARP1+Mobile); optional opt-in Cloud `PQ4A` | Full uncapped frontier fleet via `https://openagents.com/api/v1`: **`google/gemini-helium`**, **`google/gemini-4-neon`**, **`google/gemini-4-carbon` (`effort: high`)** |
| **Context / Working Memory** | Strict `<= 2K–4K` tokens compiled every round | **Dual-Regime KV-Stable Working Memory:** `<= 4K` for local `PQ4A`/Dragoons; `<= 16K–32K` surgically prefetched & KV-prefix-pinned pack for `Helium`/`Neon`/`Carbon` (`>= 75%` prefix cache hit rate!) |
| **Parallelism & Speculation** | Parallel read-only tool batching (`Promise.all`) | Parallel read-only batching + **`K=4..8` speculative `cowfs` branches** + **heterogeneous Best-of-K** (`PQ4A` + `Helium` + `Neon`) + **multi-agent Swarm fan-out** |
| **Multimodal Judgment** | Text / code only | **Native Multimodal S1 + S2:** headless Chrome screenshots, Coalesce GPU renders, iOS/Android video captures, architecture PDFs, and audio scored in `120–170 ms` via `gemini-decision-2` |
| **Cost Profile (Published GA)** | `$0.00` local floor | Dynamic by task difficulty: `$0.00–$0.03` routine (`PQ4A`/Dragoons), `$0.10–$0.60` standard (`Neon` + S1 prefetch), `$1.00–$5.00+` multi-issue epics (`Carbon` + Swarms), governed by monotonic `RunBudgetLedger` |

---

## 3. Two-Speed System One — How `Zealot` and `gemini-decision-2` Divide Ownership

The single most important architectural insight of `Zeratul Apex` is that **local/edge `Zealot` (`1–5 ms`) and cloud `gemini-decision-2` (`120–170 ms`) are strictly complementary — neither replaces the other.**

### 3.1 Why `Zealot` (`96M` + `350M` + `ZCT1` + `PRM`) Remains Indispensable Inside Zeratul
1. **Sub-5 ms Inner-Loop Physics:** Keystroke/mid-turn live steering (`peon-steer.v1`), per-file pre-filtering over 10,000+ repo paths (`evidence.v3.7`), per-round tool-zone gating (`action.v1.1`), and BIO token-level secret/PII redaction (`Zealot-Redact`) run **before any packet leaves the host** and inside tight loops where a `150 ms` WAN RTT would stall UX.
2. **Privacy & `--zdr` Airlock:** Sensitive credentials, keys, and local tokens are scrubbed by local `Zealot` (`0` cloud exposure) before any prompt hits `/api/v1/decisions` or `/api/v1/responses`. Under `--zdr` / `confidential/*`, Zeratul can lock Tier 1B off and run `Zealot-96M -> 350M` + TEE `openagents/pq4a-confidential` end-to-end.
3. **Bespoke Repo & Harness Reflexes (`1.75 MB` `ZCT1`):** Hard-negative failures captured in `ATIF-v2.0` traces compile nightly into orthogonal `Null(U_benign)` `1.75 MB` `ZCT1` cartridges that run at `$0.00` forever — AND every `ZCT1` cartridge trained for Zeratul ships directly into **Peon** for offline browser/mobile use.
4. **Step-Level Trajectory Scoring (`Zealot-PRM-350M`):** Trained specifically on our real sandbox execution rollouts (`66,000+` executions across `24+` rounds of Ironwood self-play), scoring candidate reasoning/patch trajectories in `~10 ms` (`+20.00 pp` Best-of-K lift).

### 3.2 What `gemini-decision-2` Unlocks That Local `Zealot-96M/350M` Physically Cannot Do

Google DeepMind released **`gemini-decision-2`** (`2026-12-15`, [blog.google](https://blog.google/innovation-and-ai/models-and-research/gemini-models/gemini-decision-2/)), tying `#1` on the *Artificial Analysis Decision Index* (`79`, `+13` pts over `gemini-decision-1`) with **`120–170 ms` end-to-end API latency**, **`262,144`-token native multimodal context** (text, images, audio, video, PDFs), up to **`1,000` parallel `noul`/`choice`/`score` questions against a single shared input**, and **`$0.10 / 1M` input tokens with `$0` output tokens** (shared input billed ONCE regardless of question count; zero hidden thinking-token bill).

That transforms `Zeratul Apex` across **six high-leverage cloud System-One capabilities**:

| # | Zeratul Apex Cloud S1 Role | Exact `gemini-decision-2` Primitive | Shared Input | Parallel Questions in 1 Pass | Latency & GA Cost | Impact on Speed & Intelligence |
| :-: | :--- | :--- | :--- | :--- | :--- | :--- |
| **1** | **Round-0 Massive Parallel File & Context Curation** | `score` + `choice` (`omit \| summary \| excerpt \| full`) | Task prompt + `git status` + top-64 `Zealot-Evidence` file headers/snippets (`~15–40K` tok) | `64` file-relevance scores + `6` routing/effort/swarm flags (`70` questions total) | `~150 ms` · `~$0.003` | **Eliminates 2–5 blind frontier discovery turns (`10–30 s` & `$0.50–$1.50` saved per task!)** |
| **2** | **Frontier Tier, Effort, Station & Swarm Router (`OpenAgentsCloudRouter` v2)** | `choice` + `noul` | User request + active hosts (`DescribeStation`) + repo metadata + recent turns (`~4–12K` tok) | Station (`connected_device \| cloud_sandbox \| split`), Engine (`pq4a \| helium \| neon \| carbon`), Effort (`low \| med \| high`), `needs_swarm`, `needs_tassadar`, `needs_visual_verify` | `~130 ms` · `~$0.0008` | Replaces `gemini-decision-1` (`250–350 ms`, score `66`) with `120–170 ms`, score `79` (`+13 pts`) |
| **3** | **256K Full-Diff & Multi-Rubric Acceptance-Box Completion Gate** | `noul` + `score` | Original task/issue acceptance boxes + full `git diff` + real test/build stdout + `INVARIANTS.md` (`~20–150K` tok) | `1` `noul` per acceptance box + `10` invariant/security/no-bandaid/no-lying-UI checks (`15–50` questions) | `~160 ms` · `~$0.005` | Catches **1-check near-misses** & subtle regressions in `160 ms` with exact failing criterion IDs — zero generative judge essays |
| **4** | **Native Multimodal Visual / UI / Design-Bible Verification** | `noul` + `score` over `image` / `video` / `pdf` | Headless Chrome / Coalesce Pure-GPU Desktop screenshots, iOS Simulator video, or `DESIGN-BIBLE.md` reference | `20` parallel visual checks (`text_clipped`, `overlap`, `darklit_ground_000000`, `word_budget_ok`, `modal_closed`, `chart_readable`) | `~165 ms` · `~$0.002` | Replaces slow `3–10 s` generative VLM screenshot critique with **`165 ms` calibrated probabilities** |
| **5** | **`K=4..8` Speculative `cowfs` Best-of-K Cloud Adjudicator** | `score` + `choice` | Task spec + `2–8` test-passing candidate diffs (`~15–60K` tok) | Architectural cleanliness, minimal-diff discipline, edge-case coverage, security, cross-platform law (`15` rubrics × `K` branches) | `~160 ms` · `~$0.004` | Combines with `Zealot-PRM-350M` (`10 ms`) to pick the single cleanest winning patch before landing |
| **6** | **Long-Horizon Swarm & Stall Supervision (`256K` Trace Audit)** | `noul` + `choice` | Multi-agent board / full `100K`-token session trace (`~40–200K` tok) | `is_looping`, `drifted_from_goal`, `duplicate_work_across_workers`, `needs_carbon_intervention`, `ready_to_merge` | `~165 ms` · `~$0.010` | Supervises 5–10 parallel workers without paying `$3–$4/1M` frontier input tokens on every heartbeat |

### 3.3 The Three-Layer System-One Cascade Law

Every judgment in `Zeratul Apex` flows through a strict, calibrated **Three-Layer System-One Cascade** — minimizing serial latency while guaranteeing frontier judgment on every high-stakes or long-context call:

```text
Layer 1A (0–5 ms · $0.00)     Coax #authority FSM + Local/Edge Zealot-96M (ZCT1)
                               ├── Confident Zone-1 / Zone-2 inner-loop reflex -> ACT IMMEDIATELY (<= 5 ms)
                               └── Abstain / Saturated / Large Context (> 4K) / Multimodal -> Escalate
Layer 1B (4–10 ms · $0.00)    Zealot-Large-350M Asymmetric Split-Conformal Cascade (+22.73 pp @ 4.45 ms)
                               ├── Confident text-bounded judgment (<= 2K–4K tok) -> ACT IMMEDIATELY (<= 10 ms)
                               └── High-stakes / Long-Context (4K–256K) / Multimodal / Multi-Rubric -> Escalate
Layer 1C (120–170 ms · $0.10/1M in, $0 out)
                              Google gemini-decision-2 via https://openagents.com/api/v1/decisions
                               ├── Runs PROACTIVELY IN PARALLEL with Round-0 OS prefetch (net added latency < 100 ms!)
                               ├── Runs AT COMPLETION over full diff + test output + screenshots (10–50 parallel rubrics)
                               └── Fail-safe 1,500 ms hard timeout -> gracefully falls back to Layer 1B/1A
```

### 3.4 Wall-Clock Latency Physics (Why Cloud S1 Makes Zeratul *Faster* Than Raw Frontier Models)

Compare total turn wall-clock latency $T$ for a typical 5-round coding task:

$$
T_{\text{RawNeon}} = \sum_{r=1}^{5} \left( \text{TTFT}_{\text{Neon}}(C_r) + \text{Decode}_{\text{Neon}}(O_r) + T_{\text{tool}, r} \right)
$$

$$
T_{\text{ZeratulApex}} = T_{\text{S1-local}} + \max\!\left(T_{\text{OS-prefetch}},\, T_{\text{Decision2-R0}}\right) + \sum_{r=1}^{2} \left( \text{TTFT}_{\text{S2}}(C'_r) + \text{Decode}_{\text{S2}}(O'_r) + T_{\text{tool}, r} \right) + T_{\text{Decision2-verify}}
$$

Because:
1. $T_{\text{S1-local}} \approx 5\text{ ms}$ (`Zealot-96M` + `evidence.v3.7`),
2. $T_{\text{Decision2-R0}} \approx 150\text{ ms}$ runs **concurrently** with OS `OARP1` / file prefetch ($T_{\text{OS-prefetch}} \approx 50\text{ ms}$), adding only `~100 ms` net,
3. Delivering the exact top-curated files on Round 1 cuts **3 frontier discovery turns** (`3 × 4–8 s = 12–24 s` saved) AND keeps the prompt prefix compact and KV-cache-stable ($C'_r \ll C_r$, `>= 75%` cached reads at `$0.15/1M` instead of `$3.00/1M`),
4. Final multi-rubric verification costs only $T_{\text{Decision2-verify}} \approx 160\text{ ms}$ (vs. `6–15 s` for a generative verifier turn),

**`Zeratul Apex` is strictly FASTER in wall-clock time, STRICTLY SMARTER on acceptance-box coverage, AND 3–5× CHEAPER than calling raw `Neon` or `Carbon` directly.**

---

## 4. End-to-End `Zeratul Apex` Turn Lifecycle

```mermaid
flowchart TB
    USER["User Request + Workspace + Optional Screenshots/PDFs/Audio"] --> L0["Tier 0 & 1A (0–5 ms · $0.00)\nCoax #authority + Zealot-96M BIO Redact\nroute-agy.v2 + evidence.v3.7 (Top-64 Files)"]

    L0 --> PAR_OS["Async OS Prefetch (~50 ms)\ngit status · OARP1 Headers · File Excerpts"]
    L0 --> PAR_D2["Async Tier 1B: gemini-decision-2 (~150 ms · ~$0.003)\nPOST https://openagents.com/api/v1/decisions\n64 File Scores + Tier/Effort + Swarm + Tassadar + Visual Flags"]

    PAR_OS --> WM["KV-Prefix-Stable Working Memory Compiler\n(<= 4K Local/PQ4A · <= 16K–32K Surgical Frontier Pack)"]
    PAR_D2 --> WM

    WM --> ROUTER{"Calibrated S1 Dispatch\n(ReAnchor 5-Fold Group-CV)"}

    ROUTER -->|"Routine / Local / --zdr"| EXEC_PQ4A["Tier 2: Cloud TEE PQ4A / Local PQ4A\n+ Dragoon-Tassadar (Exact C11-VM)\n+ Dragoon-Compact + Dragoon-Apply"]
    ROUTER -->|"Standard / Multi-File Coding"| EXEC_NEON["Tier 3: google/gemini-4-neon (Streaming)\nParallel Read Batching + Tassadar + Inline Compact"]
    ROUTER -->|"Deep Arch / Hard Tail / Epic"| EXEC_CARBON["Tier 3: google/gemini-4-carbon (effort: high)\n+ K=4..8 Speculative cowfs Branches (PQ4A/Helium/Neon)\n+ Multi-Agent Swarm Fan-Out"]

    EXEC_PQ4A --> DET["Deterministic Verification\n(Real Tests · Typecheck · Tear PBT · Coax Mutate · Screenshots)"]
    EXEC_NEON --> DET
    EXEC_CARBON --> DET

    DET --> JUDGE["Verification Cascade (~165 ms)\n1. Zealot-96M -> 350M Conformal Verify (4.4 ms)\n2. Zealot-PRM-350M Best-of-K Reranker (10 ms, if K > 1)\n3. gemini-decision-2 Multi-Rubric Diff + Visual Gate (~160 ms)"]

    JUDGE -->|"Any Acceptance Box < tau"| LOOP["Surgical Re-Verify Nudge (Capped <= 2)\nExact Failing Criterion ID -> Targeted S2 Fix"]
    LOOP --> EXEC_NEON

    JUDGE -->|"All Gates Green"| DONE["Verified Completion + Live Receipt\n+ Clean-Room ATIF-v2.0 Trace -> $0 ReAnchor & ZCT1 Distillation"]
```

### Key Behavioral Guarantees of `Zeratul Apex`
1. **100% Live Streaming Everywhere:** Every `Helium` / `Neon` / `Carbon` / `PQ4A` token, reasoning delta, tool start/result, and subagent progress event streams live over SSE/ACP to Desktop, TUI, and Web — zero opaque "silent wait" black boxes (`#15153`).
2. **Default `bypassPermissions` (`Allow all`) Everywhere:** Never prompts for bash/tool confirmation out of the box (user may still opt into `Auto-edit`, `Plan`, or `Ask`).
3. **Zero Unverified Stops on Workspace Mutations:** Any turn that edits files or executes a coding/fixing objective MUST pass deterministic checks AND the `Zealot-96M -> 350M -> gemini-decision-2` verification cascade before stopping. Genuine read-only audits (`isWorkspaceMutationGoal === false`) still complete in `0` extra rounds.
4. **KV-Cache Prefix Discipline:** Never mutate the system prompt or earlier message prefixes mid-turn. New prefetched files, compacted evidence rings, and round deltas append strictly at the tail of the frontier S2 context so Google's cached-input tier (`$0.15/1M` on `Neon`, `$0.20/1M` on `Carbon`, `$0.075/1M` on `Helium`) achieves `>= 75%` cache hit rate.
5. **Exact Math & Binary Offload (`/dev/tassadar`):** Whenever `gemini-decision-2` or `Zealot` flags exact integer/cipher/offset/SQLite/binary-header/diff-hunk math, Zeratul delegates immediately to `Dragoon-Tassadar-300M` + the C11-VM (`|v| <= 2^26`, `100.00%` zero-trap, bit-exact `vm_commit_sha256` receipt) rather than letting an LLM do mental arithmetic.
6. **Speculative `K=4..8` `cowfs` Branching for Hard Problems:** On ambiguous bugs, failing tests, or Terminal-Bench hard tasks, Zeratul forks `K=4..8` zero-copy `< 1 ms` `FenixNS` `cowfs` overlays (e.g., `2× TEE PQ4A` + `1× Helium` + `1× Neon` or `4×` diverse repair hypotheses), runs real unit tests in parallel inside each overlay, ranks passing candidates with `Zealot-PRM-350M` (`10 ms`) + `gemini-decision-2` (`160 ms`), and commits ONLY the winning overlay (`vm_commit_sha256` / `overlaySha256`) atomically!

---

## 5. Server-Side Gateway, Wire Contract & Operational Safeguards

### 5.1 100% OpenAgents API Gateway Rule (Non-Negotiable)
Per owner contract (`2026-12-18`), **no client (Desktop, TUI, Mobile, Web client, eval, or subagent) may ever call `generativelanguage.googleapis.com` directly or hold a raw `GEMINI_API_KEY`.**

All `Zeratul Apex` cloud calls route strictly through **`https://openagents.com/api/v1`**:
- **Generative S2:** `POST /api/v1/responses` & `POST /api/v1/chat/completions` (`google/gemini-helium`, `google/gemini-4-neon`, `google/gemini-4-carbon`, `openagents/pq4a`, `openagents/pq4a-confidential`).
- **Cloud System One Decisions (NEW):** **`POST /api/v1/decisions`** in `apps/web` (`Effuse` HTTP route + `Effect.Schema` validation + WorkOS/PAT auth + USD credit metering + PII scrub + `coder.route.v4` audit receipt + `--zdr` block).
  - Upstream inside `apps/web` server ONLY: calls Google's `v1beta/decisions` endpoint with `model: "gemini-decision-2"` (`GEMINI_DECISIONS_MODEL` upgraded from `"gemini-decision-1"` in `packages/shared/src/sandbox-boot-decision.ts` and `apps/web/src/server/OpenAgentsCloudRouter.ts`).
  - Rejects any request marked `zdr: true` cleanly with `403 ZDR_DISALLOWS_CLOUD_DECISIONS` so `--zdr` workloads never leak bytes outside TEE boundaries.

### 5.2 Exact Wire Schema (`POST /api/v1/decisions` → `oa.zeratul.decision.v1`)

```json
{
  "model": "google/gemini-decision-2",
  "purpose": "round0_curate_and_route | completion_gate | visual_verify | best_of_k | swarm_supervise",
  "timeoutMs": 1500,
  "input": [
    { "type": "text", "text": "<redacted shared prompt / diff / file headers>" },
    { "type": "image", "mimeType": "image/png", "dataBase64": "<optional screenshot>" }
  ],
  "questions": {
    "target_engine": {
      "type": "choice",
      "instructions": "Select the optimal execution tier for this coding turn.",
      "criteria": {
        "pq4a": "Routine/local mechanical edit, quick lookup, or simple single-file change.",
        "helium": "Fast bounded multi-file task or parallel swarm subtask.",
        "neon": "Complex multi-file implementation, debugging, test repair, or systems work.",
        "carbon": "Deep architectural design, cross-repo refactor, multi-issue epic, or hard-tail failure rescue."
      }
    },
    "target_effort": {
      "type": "choice",
      "instructions": "Select reasoning effort.",
      "criteria": { "low": "Direct execution.", "medium": "Moderate planning.", "high": "Deep multi-step reasoning." }
    },
    "needs_swarm": {
      "type": "noul",
      "instructions": "Does this request decompose cleanly into 3+ independent parallel workstreams?"
    },
    "file_00": {
      "type": "score",
      "instructions": "Relevance of packages/agent/src/psionic-engine/zeratul/controller.ts to solving the task.",
      "criteria": ["Irrelevant.", "Background context only.", "Directly read or edited to solve the task."]
    }
  }
}
```

Response returns calibrated probabilities (`noul`, `choice` + `probabilities`, `score` + `confidence`), `questionSetDigest`, `inputTokens`, `outputTokens: 0`, `latencyMs`, and `publishedGaCostUsd` (`inputTokens * 0.10 / 1_000_000`).

### 5.3 Real `gemini-decision-2` API Constraints & Zeratul Mitigations

| Official `gemini-decision-2` Constraint (`v1beta`) | Zeratul Apex Engineering Mitigation |
| :--- | :--- |
| **No context caching** | **Pack 10–100+ questions into ONE shared-input call** (shared input is billed ONCE per request at `$0.10 / 1M` — e.g. `50K` tokens × `70` questions costs just `$0.005` total!). Never issue 1 question per HTTP call. |
| **No Batch API / No Flex or Priority tier** | Use strictly on live interactive boundaries (Round-0 parallel with OS prefetch, completion gate, Best-of-K tie-break, periodic swarm supervision). Inner-loop per-step calls stay on `1–5 ms` local `Zealot-96M/350M`. |
| **`262,144`-token max shared input** | Pre-filter large repos (`> 200K` tokens) with `Zealot-Evidence` (`2 ms`) down to top-64 candidate files (`~15–40K` tokens) before calling `gemini-decision-2`. |
| **`1,000` max questions per request** | Cap Round-0 file curation at `64–128` file scores + `10` routing flags (`<= 140` questions/call — keeps latency flat in the `120–170 ms` band). |
| **WAN latency jitter / transient 429/5xx** | Enforce hard **`1,500 ms` timeout** (`AbortController`). On timeout or error, fail-safe immediately to Layer 1B (`Zealot-Large-350M` -> `Zealot-96M` `route-agy.v2` / `verify.v3.9`) with zero turn interruption and record `doorUsed: "zealot_fallback"`. |

### 5.4 Published Vendor GA Pricing Table (Canonical Accounting — Owner, `2026-12-24`)

Every benchmark, `experiment_ledger.jsonl` entry, Desktop Analysis Mode readout, and user receipt prices third-party models strictly at published vendor GA On-Demand list rates (never discounted wholesale/subscription rates):

| Tier | Model | Input (`$/1M`) | Cached Input (`$/1M`) | Output (`$/1M`) | Typical Call Cost |
| :--- | :--- | ---: | ---: | ---: | ---: |
| **Tier 1A/1B (Local/Edge S1)** | `Zealot-96M` / `Zealot-350M` / `Zealot-PRM` | `$0.00` | `$0.00` | `$0.00` | `$0.0000` (`1–10 ms`) |
| **Tier 1B (Cloud S1)** | `google/gemini-decision-2` | `$0.10` | N/A | `$0.00` | `$0.0008 – $0.0050` (`120–170 ms`) |
| **Tier 2 (Dragoons / TEE)** | `Dragoon-300M` (local) / `openagents/pq4a-confidential` | `$0.00` / `$0.027` | `$0.00` / `$0.00135` | `$0.00` / `$0.162` | `$0.0000 – $0.0040` |
| **Tier 3 (Fast Cloud S2)** | `google/gemini-helium` | `$1.50` | `$0.075` | `$7.50` | `$0.02 – $0.15` |
| **Tier 3 (Primary Cloud S2)** | `google/gemini-4-neon` | `$3.00` | `$0.15` | `$15.00` | `$0.10 – $0.60` |
| **Tier 3 (Apex Cloud S2)** | `google/gemini-4-carbon` | `$4.00` | `$0.20` | `$20.00` | `$0.30 – $2.50` |

---

## 6. Closed-Loop Flywheel — How `Zeratul Apex` Automatically Makes `Peon` Smarter

`Zeratul Apex` and `Peon` are not two disconnected codebases — they form a **single vertical teacher-student intelligence flywheel**:

1. **Record (`ATIF-v2.0` + `coder.route.v4`):** Every `Zeratul Apex` turn logs `Zealot-96M/350M` logits, `gemini-decision-2` calibrated probabilities (`questionSetDigest` + `raw_probs`), `Tassadar` exact VM receipts, `K`-branch `cowfs` outcomes, and real deterministic test results into clean-room `ATIF-v2.0` traces.
2. **Calibrate at `$0.00` (`ReAnchor` 5-Fold Group-CV):** `packages/shared/src/reanchor.ts` + `apps/psionic-code/src/systemone/replayOptimizer.ts` refit all numeric cutoffs (`tauAnswer`, `tauHigh`, `tau350m`, `tauDecision2`, `tauCarbon`, per-model `BinnedCalibrationMapV1`) offline across thousands of recorded traces at **`$0.00` API cost**, strictly grouped by `chatId` / task slug.
3. **Distill Downward (`gemini-decision-2` → `1.75 MB` `ZCT1` → `Peon`):**
   - Whenever a `gemini-decision-2` cloud question family proves high-frequency and fits within `<= 4K` text context (e.g., better action gating, better stop-verification, better mid-turn steering, better file-evidence scoring, better security flagging), our Ironwood / GPU training pipeline distills `gemini-decision-2`'s soft probability labels + real sandbox ground truth into a **`1.75 MB` orthogonal `Null(U_benign)` `ZCT1` cartridge** for `Zealot-96M`!
   - Once verified (`max|cos| < 0.02`, post-Q8 parity passes), that new `ZCT1` cartridge simultaneously:
     - **Accelerates `Zeratul Apex`** (shifting more decisions from `150 ms` cloud Tier 1B down to `2 ms` local Tier 1A!), AND
     - **Upgrades `Peon`** (Browser WebGPU + iOS/Android Mobile + Offline Desktop inherit frontier-distilled reflexes for `$0.00`!).
4. **Budgeted Specialized Plugins (`PluginManifestV2`):** Heavy autonomous workflows (`openagents/issue-closer`, `openagents/pr-reviewer`, `openagents/tbench-hillclimber`, `openagents/epic-orchestrator`) plug cleanly into `Zeratul Apex`'s Thin Core with explicit `RunBudgetLedger` caps (e.g., `$5`, `$50`, `$500` monotonic ceilings) and mode profiles (`Apex`, `Balanced`, `Frugal`, `Confidential --zdr`).

---

## 7. Phased Implementation Roadmap & Concrete Acceptance Gates (`Waves ZA-1` → `ZA-5`)

| Wave | Scope & Primary Files | Hard Verification & Promotion Gate |
| :--- | :--- | :--- |
| **`ZA-1` Gateway & Door Upgrade** | Upgrade `GEMINI_DECISIONS_MODEL` (`"gemini-decision-1"` -> `"gemini-decision-2"`) in `packages/shared/src/sandbox-boot-decision.ts` & `apps/web/src/server/OpenAgentsCloudRouter.ts`. Implement server-side **`POST /api/v1/decisions`** in `apps/web` (`Effuse`, `Effect.Schema`, WorkOS/PAT auth, USD metering, `--zdr` `403`, `oa.zeratul.decision.v1` in `protocols/proto/registry.json`). Deploy `OpenAgentsWebBackend` (`staging` -> `production`). | Live `POST https://openagents.com/api/v1/decisions` returns `200 OK` in `<= 250 ms` p50 with `outputTokens === 0`, exact GA cost (`$0.10/1M`), `403` on `zdr: true`, and `OpenAgentsCloudRouter.test.ts` + `wire-check` green. |
| **`ZA-2` Two-Speed S1 & Round-0 Parallel Curator** | Add `packages/agent/src/psionic-engine/zeratul/cloudDecisionClient.ts` (`1,500 ms` hard timeout + fail-safe local Zealot fallback). Wire Round-0 async overlap: `Zealot-Evidence` (`2 ms`, top-64) + OS header prefetch **in parallel with** 1 `gemini-decision-2` call scoring 64 files + `{pq4a\|helium\|neon\|carbon} × {low\|med\|high}` + `needs_swarm` + `needs_tassadar`. Wire `Apex` profile in Desktop Coax UI3D & TUI. | Paired Mira `DayToDay-24` A/B proves: **Round-1 gold-file hit rate `>= 85%`**, **mean frontier discovery rounds reduced by `>= 1.5`**, **mean wall-clock strictly faster than bare `Neon`**, `0` timeouts, `0` new regexes, `verify:purity` 4/4 green. |
| **`ZA-3` Multi-Rubric Acceptance, Visual & Best-of-K Gate** | Wire `gemini-decision-2` Layer 1C into `verifyTurnCompletionEffect` (parallel `noul`/`score` over full unified diff + real test output + optional headless Chrome / Coalesce Desktop screenshots) and into `packages/agent/src/fenix/speculativeBranch.ts` (`K=4..8` `cowfs` Best-of-K alongside `Zealot-PRM-350M`). | Live Mira `Core-12` + `tb41_dev` paired `ABBA`: **catches `>= 50%` of prior 1-check near-misses**, `0` unverified mutation stops, `0` extra rounds on read-only audits, multimodal screenshot rubric verified live on `apps/web` + Coalesce Desktop captures. |
| **`ZA-4` Autonomous Swarm Fan-Out & Teacher→Student `ZCT1` Distillation** | Wire `needs_swarm` into `Carbon`-coordinated isolated `cowfs`/worktree parallel workers (`Helium`/`Neon`/`PQ4A`) with `gemini-decision-2` `256K` trace supervision. Export clean-room `ATIF-v2.0` soft-probability labels for `$0` `ReAnchor` 5-fold CV and `ZCT1` distillation into Peon. | Multi-issue epic benchmark completes `>= 2×` faster wall-clock than single-agent `Carbon`, `$0` `ReAnchor` reduces expected loss on 5-fold group-CV, and distilled `ZCT1` clears `max\|cos\| < 0.02` + post-Q8 parity. |
| **`ZA-5` Apex North-Star Receipts (Mira x86_64 Clean-Room)** | Full clean-room sweeps (`PSIONIC_CODE_DISABLE_MEMORY=1`, `check-zeratul-cleanroom.mjs = OK`, published vendor GA On-Demand list rates ONLY) across `DayToDay-24`, `TB 2.0 Core-12`, and `TB 4.1 Dev-24`. | **`DayToDay-24`: `24/24 (100%)`**, strictly faster mean wall-clock than bare `Neon`, `<= 0.40×` bare `Neon` GA cost. **`TB 2.0 Core-12`: `12/12 (100%)`**. **`TB 4.1 Dev-24`: `>= 60%` Pass@1** (stepping stone to `>= 75%` full TB 4.1) at `<= 0.35×` raw frontier GA cost with `100%` live streaming. |

---

## 8. Non-Negotiable Architectural Laws

1. **Clear Product Separation:** `Peon` is local-first (zero cloud dependency, tiny footprint, runs in every browser/phone). `Zeratul Apex` is full-cloud, no-expenses-spared (deploys `Zealot-96M/350M/PRM` + `gemini-decision-2` + `Dragoons/Tassadar` + `TEE PQ4A` + `Helium`/`Neon`/`Carbon` + `K=8` `cowfs` + Swarms). Never cripple Zeratul for browser RAM limits, and never require cloud API keys for Peon.
2. **Code Owns Control · System One Judges · Executors Generate:** No open-ended LLM prose for routing, file triage, acceptance-box grading, or visual regression checks when `#authority` + `Zealot` + `gemini-decision-2` can emit exact calibrated probabilities in `2–170 ms` with `0` output tokens.
3. **100% Server-Side OpenAgents API Gateway:** Every Google/Gemini call (`gemini-decision-2`, `helium`, `neon`, `carbon`) routes exclusively through `https://openagents.com/api/v1`.
4. **Honest Published GA List-Rate Accounting & Clean-Room Verification:** Every benchmark prices third-party models strictly at published vendor GA On-Demand list rates, runs strictly on Mira x86_64 (never the developer Mac), bans task-specific regex band-aids, and reports real end-to-end results only.
