# System One, Zealot, and the Full Model Fleet Needed for the Episodes 285–288 Vision

**Date:** 2026-12-23  
**Canonical Path:** `docs/psionic/2026-12-23-system-one-zealot-vision-and-model-fleet.md`  
**Primary Source Transcripts:**
- [Episode 285: *Bendcoder*](../transcripts/285.md) — `Classify` + `Generate` dual primitives, calibrated `has_enough_info` routing, and strict compile-time verifiers that stop agent slop.
- [Episode 286: *System One in Coding Agents*](../transcripts/286.md) — Breaking the *tyranny of the KV cache* (6 pathologies), dynamic tool/package routing (*agentic npm*), meta-attention / query-aware compaction, conditional `AGENTS.md` / gotchas, security-aware routing, shared-evidence background workers, and open protocols.
- [Episode 287: *Building a System One Coding Agent*](../transcripts/287.md) — Empirical Terminal-Bench proof (`61%` lower cost / `37%` less time vs Opus direct; `30×` cheaper with Luna; `15×` oracle per-task router ceiling), *"Code owns control · System One judges · Executors generate"*, 17 separately tunable components, concurrent event-loop monitoring, and shared `NIP-OPT` optimization.
- [Episode 288: *Three DevDays Later*](../transcripts/288.md) — Why closed `$0`-revshare plugin stores fail developers, and why OpenAgents runs on permissionless open protocols (`Nostr` NIPs) with real developer revenue sharing across desktop and mobile.

**Companion Specifications:**
- [System One Architecture Audit & Spec (`2026-12-15`)](./2026-12-15-psionic-code-system-one-nemotron-audit-and-spec.md)
- [Zealots (& Future Dragoons) From-Scratch Master Blueprint (`2026-12-21`)](./2026-12-21-zealots-from-scratch-harness-models.md)
- [Modular Models: Zealot Cartridges & Organism Stack (`2026-12-22`)](./2026-12-22-modular-models-zealot-cartridges-and-organism-stack.md)
- [DSPy + Jev Archaeology (`2026-12-08`)](../research/dspy-jev/README.md) · [Base Labs `mammoth-1` & `elephant-1`](../research/baselabs-decision-models/README.md) · [Switch Decision Model Harness](../research/2026-10-29-switch-decision-model-harness.md)

---

## 1. Plain-English Naming: What to Call This

Yes, calling `zealot-gate-96m-q8-v1` is **technically inference** — specifically **single-pass encoder inference** (no autoregressive token-by-token decoding loop and no text generation).

Calling it *"LLM inference"* confuses people because they assume a chatbot streaming text word by word (`tok/s` decode + KV cache). Zealot **never generates text**. It reads the entire input in **one parallel forward pass** (same family as BERT / ModernBERT / DeBERTa) and emits calibrated probabilities and per-token span tags in ~2 milliseconds.

| Audience / Context | What to call **one call** | What to call **the model** |
| --- | --- | --- |
| **Product / OpenAgents** | A **probe**, **gate check**, or **System-1 decision** | A **System One model**, **harness encoder**, or **decision gate** |
| **ML / Systems engineering** | A **forward pass**, **classification**, **scoring pass**, or **single-pass encoder inference** *(for `<\|cand\|>`: **candidate scoring** / **reranking**)* | A **bidirectional encoder**, **multi-head classifier/tagger**, or **sidecar router** |

> **One-liner:** *"It's a 96M-parameter **encoder**, not a text generator. Technically it's **single-pass inference** — in practice you call it a **probe**, **gate check**, or **scoring pass**, which is why it runs **~400+ checks/sec** in 2 ms instead of streaming tokens."*

---

## 2. How Zealot Compares to Jev (and Our System One Lineage)

**Zealot is 100% a System One decision model.** It speaks the exact same `POST /v1/systemone` wire format (`choice` / `noul` / `score`, `state_sees_no_questions` non-leakage mask, zero text generation, calibrated probabilities) popularized by **TypeSafe's Jev**.

In OpenAgents' commit history, Zealot is the **sovereign, on-device `96M` successor** to five prior System One integrations:

`TypeSafe Jev (Sept 2026)` → `Cloudflare Clef / Clef-Flash (Oct 2026)` → `Base Labs Elephant-1 (9B) & Mammoth-1 (27B)` → `Google Gemini Decision 1 (Nov 2026)` → `NVIDIA Nemotron-3.5-Decision-8B (Dec 2026)` → **`Psionic Zealot-96M (Dec 2026, from scratch)`**.

| Dimension | **TypeSafe Jev** | **Elephant-1 (9B) / Nemotron-Decision-8B** | **Psionic Zealot (`zealot-gate-96m-q8-v1`)** |
| --- | --- | --- | --- |
| **Architecture** | Hosted System One decision model | Prefill-only 8B–9B decoder fine-tune | From-scratch **96M** bidirectional encoder (`FeQ8` Int8) |
| **Wire format** | `POST /v1/systemone` (`choice`/`noul`/`score`) | Same (`POST /v1/systemone`) | **Same** (`POST /v1/systemone` + `/v1/zealot/probe`) |
| **Latency (single call)** | `~100–800 ms` (WAN API) | `~30–400 ms` (local Metal/CUDA) | **`2.18–2.45 ms`** on M5 Max (**~40–100× faster than Jev**) |
| **Footprint / cost** | Cloud API fees + repo data egress | `~5–17 GB` RAM (evicts local LLM KV) | **`95.2 MB`** clean `mmap`, **`0 B` KV eviction**, **`$0`**, runs on iPhone |
| **Co-resident heads** | `choice` / `noul` / `score` | `choice` / `noul` / `score` | Same **plus** 7-way Gate, 4-way Watchdog, and token-level 7-tag BIO Redact in one pass |
| **Strength vs. tradeoff** | Broad general-purpose world knowledge (WikiRace, email triage, open rubrics) | Broad general-purpose 8B–27B world knowledge | Hyper-specialized for coding-agent harness judgments; needs task cartridges (`ZCT1`) or a medium encoder (`300M–600M`) for broader open-domain reasoning |

---

## 3. Live Measured Benchmarks on Apple M5 Max (`zealot-gate-96m-q8-v1`)

All numbers below were measured live on **2026-12-23** against the native `psionic-zealot-gate-serve` binary (`Apple M5 Max`, `Metal 4 W8A8` + `ARM64 NEON`, `SHA-256`-verified `95,171,520 B` `.zq8`, `batch = 1`, single-stream sequential, zero batching tricks).

### 3.1 Turn / Classification Throughput

| Workload | Backend | Latency (`p50`) | Latency (`p99`) | Passes / sec | Input throughput |
| --- | --- | ---: | ---: | ---: | ---: |
| **Typical turn (`512` tok, native GPU)** | Metal 4 W8A8 | **`2.18 ms`** | `2.52 ms` | **~459 / sec** | **~235K tok/s** |
| **Typical turn (`512` tok, native wall)** | Metal 4 W8A8 | **`2.45 ms`** | `2.78 ms` | **~409 / sec** | **~209K tok/s** |
| **Full chunk (`2,048` tok, native GPU)** | Metal 4 W8A8 | **`10.41 ms`** | `11.26 ms` | **~96 / sec** | **~197K tok/s** |
| **64-case Rung `-1` pack (live HTTP)** | Metal 4 + HTTP/BPE | **`2.16 ms`** | `3.73 ms` | **~367 / sec** | `100%` dest. recall, `0%` false-block, `100%` BIO |
| **HTTP sweep: `183` tok** | Metal 4 + HTTP/BPE | `3.84 ms` | `4.84 ms` | `~261 / sec` | `47.7K tok/s` |
| **HTTP sweep: `666` tok** | Metal 4 + HTTP/BPE | `4.48 ms` | `5.88 ms` | `~223 / sec` | `148.6K tok/s` |
| **HTTP sweep: `1,305` tok** | Metal 4 + HTTP/BPE | `7.09 ms` | `7.26 ms` | `~141 / sec` | `184.1K tok/s` |
| **HTTP sweep: `2,581` tok** | Metal 4 + HTTP/BPE | `15.51 ms` | `15.57 ms` | `~64 / sec` | `166.5K tok/s` |
| **HTTP sweep: `5,135` tok (`3` strided 2K chunks)** | Metal 4 + HTTP/BPE | `31.17 ms` | `31.22 ms` | `~32 / sec` | `164.7K tok/s` |
| **CPU fallback (`256` tok, no GPU)** | ARM64 NEON | `43.28 ms` (`41.18` best) | — | `~23 / sec` | `~6K tok/s` |

- **Effective decisions/sec multiplier:** Every forward pass evaluates **all heads at once** (`Zealot-Gate` 7-way + `Zealot-Watchdog` 4-way + token-level 7-tag BIO + up to 13 `<|cand|>` policy gates). At `512` tokens, **~409 passes/sec = ~5,300+ individual decisions/sec** at `batch = 1`.
- **Metal vs. NEON numerical parity:** `cosine = 0.999342` (`parityOk = true`).
- **Context vs. other tiers:** Frontier cloud LLM JSON judge = `300–2,000 ms` (`0.5–3/sec`, cloud $$); local 8B decoder judge = `30–120 ms` (`8–33/sec`, `5–17 GB` RAM); Zealot 96M = **`2.2–2.5 ms`** (`~409–459/sec`, `95 MB`, `$0`).
- **Known binary bug surfaced during live sweep (Wave 0 fix):** On `>= 2,048`-token multi-chunk inputs (`2,581` and `5,135` tok sweep rows), the currently installed `psionic-zealot-gate-serve` binary emitted `NaN` for `p_complete`/`p_premature_stop` (`nanCount: 5`) while `p_destructive` and latencies stayed valid. Patching that multi-chunk float overflow is a prerequisite before shipping `>= 2K` line-scanning cartridges.

### 3.2 Per-Line / Per-Function Code Flagging Throughput

Because Zealot is a bidirectional encoder with per-token readout (its existing 7-tag BIO head, plus `[LINE]` span readouts in `Zealot-Span`), it does **not** need to call the model once per line. Feeding an entire function or file scores **every line in parallel** in one forward pass:

| Code Granularity (Live Measured on M5 Max) | Tokens | Server `p50` | Calls / sec | **Lines of code / sec** |
| --- | ---: | ---: | ---: | ---: |
| **1 line of code at a time** | `55` | `2.49 ms` | `~402 / sec` | **`~402 lines/sec`** |
| **1 small function (`9` lines, all 9 scored in 1 pass)** | `187` | `2.34 ms` | `~428 / sec` | **`~3,849 lines/sec`** |
| **Whole file (`162` lines, all 162 tagged in 1 pass)** | `3,039` | `18.16 ms` | `~55 / sec` | **`~8,921 lines/sec`** |
| **Sweet spot (~`80–120` lines / `~1,200` tok, 1 chunk)** | `~1,200` | `~7.0 ms` | `~140 / sec` | **`~14,000–17,000 lines/sec`** |

**Two structural takeaways for code flagging:**
1. **Never feed 1 line at a time.** Under ~256 tokens, Metal launch + 64-token tile padding dominate (`9` lines took `2.34 ms` vs `2.49 ms` for `1` line). Feeding a full function or `~100`-line chunk yields **10×–35× higher line throughput** *and* far better accuracy because bidirectional attention lets line 4 see variable declarations and auth checks on lines 1–3. At `~10K–15K lines/sec`, a **100,000-line codebase scans in ~6–11 seconds locally for `$0`**.
2. **Current weights vs. custom flags:** Today's `zealot-gate-96m-q8-v1` flags **secrets, API keys, PII, internal hosts/IPs, destructive shell commands, and prompt injections** out of the box. For *custom* code flags (SQLi, missing auth checks, concurrency/race bugs, org-specific style/gotchas), keep the frozen `115B`-token `zealot-base-96m-v1` trunk and train a tiny **`ZCT1` cartridge** (`7 KB–8 MB`) for that flag taxonomy — it inherits the **exact same `4K–17K lines/sec` runtime speed** with `0.0` benign drift under `Null(U)` projection.

---

## 4. What the Full Episodes 285–288 Vision Actually Requires

Synthesizing Episodes 285, 286, 287, and 288 yields **nine concrete product capabilities** that no single monolithic model can deliver efficiently:

| # | Vision Pillar | Source Episode(s) | Why One Monolithic Model Fails |
| --- | --- | --- | --- |
| **1** | **Classify before Generate (`has_enough_info`, calibrated stop/action gates)** | Ep. 285, 287 | Generators hallucinate confidently when missing context; you need calibrated probabilities *before* spending a generation turn. |
| **2** | **Eyes Before Hands (parallel host probes + 100-file survey → deterministic briefing)** | Ep. 287 | Frontier models waste 37–61% of wall time and tokens doing blind `ls`/`rg`/`cat` exploration. |
| **3** | **Lean 6-Tool Core + Million-Package Agentic Registry (*Agentic npm*)** | Ep. 286, 288 | Putting >20 tool/MCP schemas in the system prompt destroys quality and KV cache; you need sub-5 ms retrieval + reputation/benchmark reranking over millions of packages. |
| **4** | **Meta-Attention, Query-Aware Compaction & Grep/Log Heatmaps** | Ep. 286, 287 | Blind summarization drops load-bearing lines; you need per-chunk `0..3` scoring (`omit` / `one-line` / `summary` / `verbatim`) + per-line heatmap filtering + ultra-fast summarization. |
| **5** | **Cross-Lab Cost / Latency / Quality / Security Router (`15×` headroom)** | Ep. 286, 287 | No single frontier lab can be a neutral router; optimal policy routes per task and mid-turn across local, cheap, and flagship executors while obeying data-sensitivity rules. |
| **6** | **Continuous Concurrent Monitor, Steering & Observation-Backed Verification** | Ep. 287 | Two-endpoint probing misses mid-turn stalls/thrash; claims of *"Done!"* require narrow verification over real observed check outputs (`F6` elimination). |
| **7** | **Per-Line Code Flagging & Shared-Evidence Background Workers** | Ep. 286 + today | Running cross-model review, security audit, and auto-eval generation in the background requires cheap, shared-evidence scanning at thousands of lines/sec. |
| **8** | **Conditional `AGENTS.md`, Subdirectory Gotchas & Inferred User Preferences** | Ep. 286 | Compaction-immune rules and user preferences inferred privately from local conversation traces should load dynamically per directory/task without bloating every prompt. |
| **9** | **Permissionless Open Protocol Marketplace & Shared `NIP-OPT` Network Effects** | Ep. 286, 287, 288 | Closed stores share `$0` revenue and hoard routing data; signed `NIP-OPT` receipts + `kind:30212` cartridges let every operator's improvements compound globally with automatic developer revshare. |

---

## 5. The Complete Model Fleet to Train

To realize all nine pillars **locally on laptops/phones and at scale on Pylons**, we should **not** train one giant do-everything model. We should train and compose **five distinct, physics-matched tiers** inside our modular organism (`ZTR1` + `ZCT1` + `ZEG1` + `Class-E` + `Dragoons` + `Heavy Psionics`):

```text
TIER 3 · HEAVY PSIONICS (30B–1T+ System Two Executors — 100% KV-Warm, Synthesis Only)
  • Local PQ4A (Qwen4-35B-A3B) · Inkling-2-Mini · Cloud Collective (Neon, Carbon, DeepSeek, Ergo)
                                       ▲
TIER 2 · DRAGOONS (140M–1B Fast Ranged Generators — 500–2,000 tok/s, Short Structured Text/Diffs)
  • Dragoon-Draft (DFlash-2) · Dragoon-Compact · Dragoon-Edit · Dragoon-Eval
                                       ▲
TIER 1B · ZEALOT-LARGE (300M–600M Medium System One Encoder — 6–12 ms M5 Max, 1–3 ms GPU)
  • Deep Semantic Judge · Open-Domain Triage · Cross-File Architecture & Diff Adjudicator
                                       ▲
TIER 1A · ZEALOT-96M CARTRIDGE FLEET (Frozen 95 MB ZTR1 Trunk + 7 KB–8 MB Null(U) ZCT1 Cartridges)
  • Gate / Watchdog / Redact (shipped) · Evidence · MetaAttn/Heatmap · Route · Select · Flag · Verify
                                       ▲
TIER 1C · NON-NEURAL & MEMORY SIDECARS (0 FLOPs / 100% Exact Precision)
  • ZEG1 0-VRAM Engram Overlays (repo symbols, CLI flags, gotchas) · Class-E Wasm Cores (AST, guards, money)
```

### 5.1 Tier 1A — `ZCT1` Cartridges on Frozen `zealot-base-96m-v1` (`7 KB–8 MB` each, `2–10 ms`)

All cartridges below share the **single `95 MB` `mmap` trunk** (`zealot-base-96m-v1`, already pretrained on 115B tokens) and execute in **one shared forward pass** with `0.0` benign drift via `Null(U_benign ∪ U_peers)` projection:

| Model / Cartridge | Head Type | What It Does (Ep. 285–288 Mapping) | Training Data & Objective | Status |
| --- | --- | --- | --- | --- |
| **`Zealot-Gate` + `Watchdog` + `Redact`** | 7-way Gate + 4-way Watchdog + 7-tag BIO | Safety & programmable permissions, stop/nudge calibration, spin/hang detection, secret/PII scrubbing (Ep. 285, 286, 287). | Distilled from clean-room Apache-2.0 teachers + deterministic verifiers + conformal `T_cal`. | **Shipped v1** (iterate via `SO-09` + `ReAnchor`) |
| **`Zealot-Evidence`** *(Probe & File Survey Ranker)* | Packed `<\|cand\|>` `noul` (`relevant`, `likely_to_edit`) | Replaces 4s of WAN Jev file/probe surveying with `< 150 ms` local Metal 4 over 12 host probes + 100 candidate files (Ep. 287 *"eyes before hands"*). | Git commit diffs (`files actually edited` = positive, sibling `rg`/`git ls-files` hits = hard negatives) + `ATIF-v2.0` probe traces; Brier + BCE loss. | **Train next (Wave 1)** |
| **`Zealot-MetaAttn`** *(Compaction & Grep Heatmap)* | `[LINE]` keep-prob + 4-level `score` (`0..3`) | Scores every conversation chunk (`omit` / `one-line` / `summary` / `verbatim`) and heatmaps giant `grep`/build/test outputs so selected lines are never dropped (Ep. 286, 287). | Counterfactual `SO-09` replay: which history chunks / grep lines actually caused downstream pass vs fail; ordinal cross-entropy + focal line loss. | **Train next (Wave 1)** |
| **`Zealot-Route`** *(Cross-Lab Policy Router)* | Multi-arm `P(pass)`, expected cost, expected time, sensitivity | Picks cheapest reliable `(executor, effort, tool_set)` per task and mid-turn escalation/handoff to capture Ep. 287's **`15×` oracle ceiling** (`$0.07` vs `$1.09`) + security-aware routing (Ep. 286). | Signed `NIP-OPT` + Terminal-Bench / real user outcome tuples `(task_features, arm) → (pass, $, sec)`; trained directly on $\text{cost} + \lambda \cdot \text{time} + P(\text{fail}) \cdot C_{\text{fallback}}$. | **Train next (Wave 1)** |
| **`Zealot-Verify`** *(Observation-Backed Done Judge)* | Cross-encoder `<\|cand\|>` `noul` + 3-way (`verified` / `missing` / `contradicted`) | Checks each parsed requirement against real observed command/test/artifact output before allowing completion (Ep. 287 `F6` elimination). | Paired `(requirement, real test/diff output)` from verified passes + synthetic partial/fake-green hard negatives (`0 tests collected`, skipped suites). | **Train next (Wave 1)** |
| **`Zealot-Flag-*`** *(Per-Line Code Analysis Family)* | Per-token BIO + `[LINE]` multi-label flags | Scans functions/files at **`4K–17K lines/sec`** for background review & guardrails (Ep. 286 shared-evidence workers):<br>• `Zealot-Flag-Sec` (SQLi, CMDi, SSRF, auth bypass, path traversal)<br>• `Zealot-Flag-Bug` (races, missing `await`, unchecked errors, resource leaks)<br>• `Zealot-Flag-Org` (per-repo conventions & Ep. 286 inferred user preferences) | Static-analysis/CVE fix commits + Coax mutation-testing survivors + real PR review comments mapped to exact `[startByte, endByte)` spans; token-level focal loss. | **Train Wave 1 (`Sec`) & Wave 2 (`Bug`/`Org`)** |
| **`Zealot-Select`** *(Agentic npm / Tool & Skill Retriever)* | `128d`/`64d` Matryoshka dense + top-32 `SPLADE` sparse | Retrieves top-K tools, MCP servers, skills, and subdirectory gotchas from **50K–1M+ registry packages** in `< 2 ms`, fused with `NIP-OPT` reputation/benchmark features (Ep. 286). | Tool/skill/MCP invocation traces + hard-negative sibling packages + exact CLI flag / symbol pairs; InfoNCE + FLOPS-regularized SPLADE. | **Train Wave 2** |
| **`Zealot-Span`** *(Surgical Line Anchor & Spill Filter)* | Bilinear `(start_line, end_line, match_prob)` + `<\|no_match\|>` | Auto-snaps drifted `edit` anchors (gated by AST balance) and isolates exact error frames inside 50 KB build logs. | Real failed-then-repaired edit hunks + compiler diagnostic logs. | **Train Wave 2** |

### 5.2 Tier 1B — Medium Generalist System One Encoder (`Zealot-Large`, `300M–600M` `FeQ8`)

- **Why `96M` alone isn't enough:** A `96M` trunk is unbeatable for high-frequency (`2 ms`), specialized harness probes, but some System One calls in Episodes 286–287 demand **deeper semantic and cross-file reasoning** — subtle architectural code-review flags, ambiguous user-intent triage outside pure coding (email, docs, multi-domain planning like Jev's original demos), and high-stakes escalation/diff adjudication.
- **Target spec:** `300M–600M` bidirectional encoder (`FeQ8` `~300–600 MB`, `~6–12 ms` on M5 Max Metal 4, `1–3 ms` on H100/Blackwell Pylon, `0 B` KV eviction on local `PQ4A`).
- **Role:** Acts as the **high-IQ System One tier** inside the same `POST /v1/systemone` API — closing the quality gap to `9B–27B` `Elephant`/`Mammoth`/`Jev` at **~15–45× lower memory and latency**, invoked automatically when `Zealot-96M`'s conformal set abstains (`abstain_escalate`).

### 5.3 Tier 1C — Non-Neural & Exact Sidecars (`0` Neural FLOPs, `100%` Precision)

Never waste neural parameters on exact rules or static lookup tables (Ep. 285 Bend totality/proof ethos + Ep. 286 conditional gotchas):
- **`ZEG1` `0-VRAM` `Engram` Memory Overlays (`8–64 MB` `mmap`):** Instant $O(1)$ lookup for monorepo symbols, CLI flags, compiler error codes (`E0941`), subdirectory gotchas, and package-registry metadata — zero retraining required when a repo changes.
- **`Class-E` Deterministic `Wasm` Cores (`1 KB–16 MiB`):** Exact Layer-1 safety blocks, path-escape proofs, AST delimiter/type balance, checksum/Luhn verification, and `0`-dust `msat`/`usd_micros` conservation for Ep. 288 marketplace royalty clearing.

### 5.4 Tier 2 — Fast Ranged Generators (`Dragoons`, `140M–1B`, `500–2,000 tok/s`)

Encoders can **classify, score, route, retrieve, and flag lines**, but Episodes 286–287 also need **fast, cheap, bounded text/code generation** without waking a 35B–1T System Two model:

| Dragoon Model | Size & Speed Target | What Ep. 285–288 Job It Unlocks | Training Recipe |
| --- | --- | --- | --- |
| **`Dragoon-Draft`** | `140M–350M` `DFlash-2` block-diffusion drafter (`B=8..16`) | Speeds up System Two executors (`PQ4A`, `Inkling`, Pylons) `2–4×` with exact distribution preservation — cuts the 95% executor wall time highlighted in Ep. 287. | Parallel block-diffusion distillation on target executor's own hidden states + coding trajectories. |
| **`Dragoon-Compact`** | `350M–800M` (`< 80 ms` per summary) | Executes Ep. 286's `score = 1` (*one-line summary*) and `score = 2` (*short summary*) query-aware context compression, sub-agent handoff packets, and private local preference extraction (`AGENTS.md` / gotchas synthesis). | Distilled on `(query, raw_chunk) → concise_evidence_preserving_summary` verified by `Zealot-Verify` retention. |
| **`Dragoon-Edit`** | `400M–1B` (`500–1,500 tok/s`) | Surgical diff/patch applier once `Zealot-Span` / `Zealot-Flag` pinpoints exact lines; handles mechanical imports, lint/type fixes, and trivial edits without a frontier round-trip. | Speculative/FIM edit training on real verified unified diffs + compiler-checked AST pass filter. |
| **`Dragoon-Eval`** | `500M–1B` (background worker) | Unlocks Ep. 286's **background automatic eval creation** — watches completed user sessions over shared read-only evidence and synthesizes unit tests, regression harnesses, and labeled training pairs for `Zealot` / `ReAnchor`. | Trained on `(PR diff + issue + trace) → minimal reproducing test + labeled counterfactual frames`. |

### 5.5 Tier 3 — Sovereign System Two Executors (`Heavy Psionics`, `30B–1T+`, 100% KV-Warm)

- Local `PQ4A` (`Qwen4-35B-A3B`) + `Inkling-2-Mini` + Cloud collective routed through `https://openagents.com/api/v1` (`Neon`, `Carbon`, `DeepSeek`, `Ergo`).
- Because Tiers 1 & 2 handle exploration, evidence packing, tool/package retrieval, safety, watchdog monitoring, line flagging, compaction, and verification, **System Two executors receive clean, evidence-rich briefings and stay 100% KV-warm doing pure synthesis**.

---

## 6. Completing Episode 288: The Open Cartridge & `NIP-OPT` Flywheel

Episodes 286, 287, and 288 converge on one economic moat that no closed frontier lab can copy:

1. **Neutral Cross-Lab Routing + Shared `NIP-OPT` Receipts (Ep. 287):** Every operator's verified benchmark & production runs produce scrubbed (`Zealot-Redact`), content-addressed **`NIP-OPT`** records proving *which `(PolicyManifest, cartridge_stack, executor_arm)` won on which workload*. `Zealot-Route` and `ReAnchor` improve globally across every lab's models.
2. **Permissionless Community Cartridges (Ep. 288):** Because a `ZCT1` cartridge is `7 KB–8 MB` (not a `70B` cluster checkpoint), independent developers can train domain specialists — e.g., a *Solidity/Bitcoin-script security line flagger*, a *Kubernetes manifest auditor*, a *PyTorch kernel profiler*, or a *React perf flagger* — on consumer GPUs/Macs (`DiLoCo`), pass the automated `< 20s` `StackQuarantineGate` + `LOCO` Shapley attribution gate, publish permissionlessly via `Nostr` (`kind:30212` + `BEP-52`), and earn **transparent, automatic revenue share** every time `Zealot-Select` routes work through their cartridge.

---

## 7. Prioritized Training & Execution Roadmap

| Wave | Scope | Concrete Deliverables | Success Gate |
| --- | --- | --- | --- |
| **Wave 0 (Immediate)** | Runtime hygiene | Patch `psionic-zealot-gate-serve` multi-chunk (`>= 2K` tok) `NaN` on `p_complete`/`p_premature_stop`; expand standalone Web & Mobile Zealot Gym with line-flagger mode. | `0 NaN/Inf` across `128..8192` tokens; `p99 <= 2.5 ms` @ `512` tok on M5 Max. |
| **Wave 1 (Highest ROI)** | Core Ep. 287 System One `ZCT1` fleet on `zealot-base-96m-v1` | Train & ship **`Zealot-Evidence`**, **`Zealot-MetaAttn`**, **`Zealot-Route`**, **`Zealot-Verify`**, and **`Zealot-Flag-Sec`** (first per-line code security flagger) + `ReAnchor` threshold optimization. | Beat unrouted frontier baseline on Terminal-Bench 4.1 (`>= 40%` cost cut, `0` `F6` false stops, `>= 4K lines/sec` line flagging). |
| **Wave 2 (Retrieval & Speed)** | Agentic npm + Fast Tier-2 `Dragoons` | Train **`Zealot-Select`** (Matryoshka + SPLADE registry retriever), **`Zealot-Span`**, **`Zealot-Flag-Bug`**, **`Dragoon-Draft`** (`DFlash-2`), and **`Dragoon-Compact`**. | `< 2 ms` retrieval over `>= 50K` tools/skills/gotchas; `< 80 ms` query-aware chunk summaries; `>= 2×` local System Two decode speedup. |
| **Wave 3 (Depth & Open Economy)** | Medium generalist encoder + permissionless marketplace | Pretrain/distill **`Zealot-Large` (`300M–600M` `FeQ8`)** as conformal-abstention escalation tier, ship **`Dragoon-Edit`** & **`Dragoon-Eval`**, and open `kind:30212` / `NIP-OPT` community cartridge publishing with automated `LOCO` Shapley revshare. | `Zealot-96M → Zealot-Large` cascade matches 8B–27B System One accuracy at `<= 10 ms` blended latency; first external community `ZCT1` cartridges clearing quarantine and earning royalties. |
