# InferCrane Audit & Takeaways: Evidence-Gated Inference Optimization, Serving Receipts, and What OpenAgents Should Adopt

**Date:** 2026-12-08  
**Status:** Research Note (Read-Only Upstream Audit — Nothing Executed Locally)  
**Trigger:** X paid acquisition campaign (`https://infercrane.com/?utm_source=x&utm_medium=paid&utm_campaign=request-access-dec&utm_content=v1`)  
**Upstream Sources Audited (Read-Only via HTTP & GitHub/HF APIs, 2026-12-08):**
- Website & public book: `https://infercrane.com/` (`/`, `/product`, `/models`, `/gpu-prices`, `/learn`, `/llms.txt`, `/sitemap.xml`)
- Primary repository: `https://github.com/infercrane/infercrane` (Apache-2.0, Go + Python, latest release `v2.4.0` on 2026-12-04, head commit `f0c2634` on 2026-12-08; 342 stars, 1 fork, 1,166 commits — 1,158 by solo founder **Yasin Toy / `yasintoy`**)
- Companion org repositories (`github.com/infercrane`, 11 public repos created Aug–Dec 2026):
  - `infercrane/brezel` (Apache-2.0, Go, pushed 2026-12-07) — stateful Firecracker microVM agent sandboxes (`brezel-sdk` PyPI, `@infercrane/brezel` npm)
  - `infercrane/commerce-1`, `infercrane/commerce-1-dinner-run`, `infercrane/decision-index` (Apache-2.0 / MIT, Oct 2026) + Hugging Face `infercrane/Commerce-1` & `infercrane/qwen3.8-27b-h200-serving-recipe`
- Target OpenAgents context cross-referenced on `origin/main`: `runtime/gbench/policy.coax`, `runtime/gateway/plan.coax`, `protocols/nostr/nips/openagents/{NIP-OPT,NIP-EVAL,NIP-PYLON,NIP-ATT,NIP-MKT,NIP-DEPLOY}.md`, `vendor/psionic`, and prior decision-model research (`docs/research/baselabs-decision-models/README.md`, `docs/research/2026-10-29-switch-decision-model-harness.md`, `docs/research/2026-11-13-gemini-decision-1.md`).

> **Scope note:** No InferCrane code was cloned or executed on this machine. All empirical numbers below are the author's published measurements from `infercrane/infercrane` (`BENCHMARKS.md`, `docs/testing/*`, `README.md`) and are explicitly tagged with their stated boundaries and caveats.

---

## 1. Executive Summary & TL;DR ("WTF Is This?")

**InferCrane** is an indie, solo-founded (Yasin Toy, `yasintoy`, no announced VC/YC backing) open-source **LLM inference optimization control plane, OpenAI-compatible gateway, and evidence-gated serving benchmark/rollout platform** written in Go (Apache-2.0). Its X ad campaign (`request-access-dec`) is funneling engineering teams into a private-beta hosted console (`console.infercrane.com`) and a 4-week *"Start a Proof"* workload pilot ("Private beta. I approve every team personally").

Its pitch is unusually crisp and disciplined: **"Same model. Less compute. Proven on your own traffic."** Rather than building a new inference engine, InferCrane wraps existing serving engines (`vLLM`, `SGLang`, `llama.cpp`, `Ollama`, `LM Studio`) on customer-owned GPUs (Kubernetes, AWS, GCP, RunPod, bare metal) and enforces a strict experimental contract before any optimization can touch production traffic:

1. **Measure the live baseline** using content-free request shapes (token counts + timing, never prompts or answers).
2. **Propose bounded candidate setups** (engine flags, FP8 weights/KV cache, speculative decoding, smaller-model migrations) via NVIDIA `AIConfigurator` or a reviewed catalog.
3. **Prove candidates on dedicated servers** side-by-side with an A/A copy of the current setup in the same time window, **confirm on fresh servers**, and **gate on deterministic answer-quality checks** (zero LLM judges in the gate).
4. **Promote via Release Guard** behind a stable OpenAI-compatible API with atomic route snapshots and automatic fallback/rollback.

### Strategic Verdict for OpenAgents

| Dimension | Assessment |
| --- | --- |
| **What InferCrane gets *very* right** | **Empirical honesty & operational invariants.** Pre-registered acceptance rules, A/A null controls, fresh-server replication, public *refusal* of faster-but-regressed candidates (FP8+KV on L4), public *withdrawal* of flawed synthetic-prompt results, deterministic zero-LLM Release Guard, outbound-only cluster agent architecture, and signed before-and-after Proof Reports. |
| **Where InferCrane is weak / overstretched** | **Wrapper ceiling + solo-founder scope sprawl.** 130+ `internal/` Go packages (~14.5 MB Go) written in 4 months by one author, alongside a Firecracker sandbox engine (`brezel`), a 27B commerce decision model (`commerce-1`), and a 24-chapter GPU book. Most features in `qualification/product-gates.json` are `AUTOMATED_QUALIFIED` on mocks/fixtures while real-GPU proof coverage is thin (a few L4/H100/H200/RunPod/AWS runs; 342 stars / 1 fork indicates paid-ad & Reddit reach rather than organic contributor adoption). Because it wraps vLLM/SGLang rather than owning the runtime/compiler, it must work around upstream allocator and loader bugs. |
| **What OpenAgents should take from it** | **7 concrete, high-leverage adaptations** — especially (1) **in-process dynamic recurrent-state/draft slot reclamation in Psionic** (structurally beating InferCrane's `specswitch` workaround for hybrid SSM/GDN models like Qwen3.8/Qwen4/Inkling), (2) **Proof-Report & Release-Guard discipline** wired into `runtime/gbench/policy.coax`, `NIP-OPT`, and `NIP-EVAL`, (3) **content-free traffic-shape fingerprinting** + local-only private eval builders, (4) **domain-specific trained speculators** for coding/tool traffic, and (5) **high-trust developer education** (`Inference, Measured` style + `/llms.txt` + public refused/withdrawn receipts). |

---

## 2. Ecosystem & Product Inventory (`github.com/infercrane`)

Created on **2026-08-09**, the `infercrane` GitHub organization holds 11 public repositories spanning three distinct product bets plus educational/growth properties:

| Surface / Repo | Stack & License | Maturity (2026-12-08) | What It Actually Is |
| --- | --- | --- | --- |
| [`infercrane/infercrane`](https://github.com/infercrane/infercrane) | Go (14.5 MB), Python (1.36 MB), PostgreSQL, Next.js console (private) · Apache-2.0 | `v2.4.0` (2026-12-04), active daily commits, 342★ / 1 fork | Core control plane, OpenAI-compatible gateway, outbound cluster agent, Release Guard, Proof Report, GPU profiler, `infercrane-specswitch`, Python/TS/AI-SDK clients, Terraform provider, Helm chart. |
| [`infercrane.com/learn`](https://infercrane.com/learn) (*Inference, Measured*) | Next.js + plain Markdown (`/md`) + `/llms.txt` · CC BY 4.0 | Live, updated 2026-12-04 | Free 8-part GPU inference book (GPU warps → matmul/fused kernels → KV/FlashAttention/paging → prefill/decode/4-bit → schedulers/CUDA graphs/speculation → TP/PP/PD disaggregation). Every chapter answers one question and ends with a runnable command. |
| [`infercrane.com/gpu-prices`](https://infercrane.com/gpu-prices) | Web aggregator | Live (daily sitemap) | Public cloud GPU price comparison index (feeds SEO/top-of-funnel and sourced cost comparisons). |
| [`infercrane/brezel`](https://github.com/infercrane/brezel) | Go 1.26.6, Firecracker microVMs, Python (`brezel-sdk`) & npm (`@infercrane/brezel`) · Apache-2.0 | Active (pushed 2026-12-07), 3★, single-host Linux KVM only | *"Give every agent its own computer."* Stateful Firecracker sandboxes: `new`, `put`, `run`, `open --ttl` (human preview URL), `stop` (standby preserving workspace), `start`, `delete`. |
| [`infercrane/commerce-1`](https://github.com/infercrane/commerce-1) + `decision-index` + HF `infercrane/Commerce-1` | Python / Transformers / BF16 27B checkpoint · Apache-2.0 / MIT | Oct 2026 snapshot, 0★, 1 HF like | Self-hosted 27B **typed decision model** (`Choice`, `Noul`, `Score`) returning calibrated probability distributions with zero output tokens on `/v1/systemone`, `/api/alpha/decisions`, and strict-JSON `/v1/chat/completions` (54 GiB BF16, 1× H200 qualified). |

**Product positioning note (`PRODUCT.md`):** InferCrane's internal product spec reveals a two-stage commercial plan: (1) a curated pay-as-you-go hosted open-model API catalog (`GLM-5.2/5.3`, `Kimi-K2.6/K3`, `DeepSeek-V4-Flash`, initially backed by qualified upstream suppliers / optional LiteLLM translation boundary with prepaid balance reservation), and (2) seamless migration from serverless API to dedicated or customer-cloud GPUs behind the *exact same logical model contract* — with hard prohibitions against silent model substitution.

---

## 3. Technical Deep-Dive: How InferCrane Actually Works

### 3.1 Architecture & Hard System Invariants (`docs/architecture/invariants.md`)

InferCrane's strongest engineering artifact is its explicit invariant contract, which separates the **data plane** from the **control plane** cleanly:

- **Zero-DB hot path:** No PostgreSQL read ever occurs while routing an inference request. Auth, aliases, and bindings resolve from immutable tenant-scoped in-memory snapshots replaced atomically on route updates.
- **No mid-stream failover:** Requests retry or fail over to another binding *only before any response byte reaches the caller* — never mid-stream, and never away from a paid external binding. Server write timeouts are disabled for long streams. *(Note: mirrors OpenAgents' `runtime/gateway/plan.coax` invariant: failover before first text byte, never after text starts.)*
- **Clean usage accounting on external streams:** On streamed calls to closed APIs, the gateway injects `stream_options.include_usage` to capture token counts and strips the trailing usage-only SSE chunk if the caller did not request it.
- **Zero-leak observability:** Unauthenticated `/metrics` never exposes deployment, endpoint, or workspace names. Secrets have no built-in defaults and credentials are stored only as cryptographic hashes.

### 3.2 Outbound-Only Customer-Cloud Agent (`docs/architecture/agent.mdx`)

```text
Customer VPC / Kubernetes / Bare Metal               InferCrane Control Plane
┌────────────────────────────────────────┐          ┌──────────────────────────────┐
│ local gateway (snapshot, no DB) ───────┼──HTTPS──►│ /api/v1/agent/sync           │
│   └─ records content-free shapes only  │ outbound │   agent-scoped key only      │
│ vLLM · SGLang · llama.cpp · Ollama     │   only   │   same metrics parser        │
│ nvidia-smi · sysctl · sysfs            │          │   bounded allowlisted specs  │
└────────────────────────────────────────┘          └──────────────────────────────┘
```

- **Strict one-way trust boundary:** An agent-registered target carries `agent_id`. The control plane *never* dials, probes, or routes to it (a PostgreSQL trigger enforces that `customer-cloud` endpoints only bind to agent-owned servers).
- **Identity mismatch fail-closed:** If the server at `host:port` starts serving a different model ID, health/metrics/traffic are immediately refused for the old endpoint rather than misrouting.
- **Offline survival:** The agent embeds the exact same gateway code running off pulled immutable route snapshots, continuing to serve local endpoints during control-plane outages up to an operator-configured offline grace window (`24h` default, `0` to fail closed).
- **No arbitrary remote shell:** Queued control-plane work consists solely of bounded typed specs validated against the agent's local allowlist — never shell commands.

### 3.3 "Proof, Not a Benchmark": Optimization Campaigns & Real Receipts

InferCrane separates **proposing** a candidate (`infercrane optimize propose`, powered by pinned `aiconfigurator==0.11.0` + `plotext==5.3.2` or conservative catalog defaults — strictly read-only, zero GPU spend) from **proving** it:

- **Pinned tuples only:** Every candidate pins exact model revision SHA, runtime engine & version/OCI digest, GPU type & count, engine argv, and sourced hourly cost (`sourced_hourly_cost_origin`).
- **Simultaneous isolated measurement + fresh-server confirmation:** Candidate and baseline run on separate GPUs in the same time window under identical content-free traffic shape replay (via `AIPerf`), then **must confirm on fresh servers** alongside an **A/A null control** (a clone of the baseline) to measure hardware/run variance.
- **Published receipts (including refusals and withdrawals, `BENCHMARKS.md`):**

| Experiment (Date) | Tuple | Measured Result | Verdict & Why It Matters |
| --- | --- | --- | --- |
| **FP8 weights + FP8 KV cache** (2026-11-26) | `Qwen3-8B` · 1× L4 (3 fresh servers/setup) · vLLM 0.34.0 | **+62.1% to +158.7%** output tok/s, **−1.10 pts** on 1,000 GSM8K+MMLU items (95% CI `−2.20` to `−0.002`) | **REFUSED.** Faster in every cell, but pre-registered quality rules blocked it. FP8 weights alone lost `−1.37 pts` and were also refused. |
| **Publisher FP8 checkpoint check** (2026-11-26) | `Qwen3-8B` vs publisher FP8 · 3 fresh L4s/setup | `85.77%` vs `85.77%` (95% CI `−1.03` to `+1.03`) | **NOT SHOWN.** Even with identical point estimates, the CI exceeded InferCrane's 1-point non-inferiority margin! |
| **Publisher native MTP speculation** (2026-11-23) | `Qwen3.8-27B-FP8` · 1× H100/setup · 32 conc. · Mooncake short-chat | **+32.1%** window 1, **+33.1%** on 2 fresh H100s; A/A null control **−0.1%**; p95 TTFT **+31.4% worse** | **PROPOSED** (not auto-activated). Demonstrates A/A noise calibration and explicit TTFT tradeoff disclosure. |
| **Trained EAGLE-3 draft on chat** (2026-11-26) | `Qwen3-8B-FP8` · H100 (confirmed on 2nd H100) vs L4 · vLLM 0.34.0 | H100: **+54%** (`B=1`), **+13%** (`B=32`) vs generic draft `+41%`/`+6%`; answers `86.4%` vs `85.5%`. **On L4 at `B=32`: −3% to −7% slower!** | **LAB-PROVEN** (not yet in product). Proves why every claim must be scoped to `(model, GPU, concurrency, traffic)` — the same draft won big on H100 and lost on L4. |
| **Model right-sizing migration** (2026-11-29) | `Qwen3-8B` → `Qwen3-4B` · 1× L4 · 500 GSM8K items | Passed at 5% margin (`−1.53%` to `+3.65%` 95% CI); speed/cost not measured | **PASSED (quality-only scope).** Explicitly refuses to extrapolate beyond GSM8K. |
| **Sept 2026 H200 speculation screen** (withdrawn 2026-11-23) | `Qwen3.8-27B-FP8` · H200 · vLLM / SGLang | Synthetic repeated-sentence prompts inflated results; re-run on real text spanned **−22% slower to +68% faster** | **WITHDRAWN** publicly, raw JSON preserved as dated record. |

### 3.4 Deterministic Release Guard, Semantic Quality & Proof Reports

- **Zero LLMs in promotion (`docs/features/release-guard.md`):** Release Guard evaluates persisted active vs. candidate evidence against stored policy thresholds (TTFT, TPOT, error rate, throughput, compatibility, cost, quality) using a **seeded 10,000-resample paired bootstrap** and returns a deterministic `ACCEPT`, `WAIT`, or `REJECT` snapshot. Promotion is a separate authenticated action requiring a valid `ACCEPT` on the still-current active revision.
- **Built-in answer guard (`docs/features/semantic-quality.mdx`):**
  - Default check (`infercrane-builtin` v3): 24 SHA-256-pinned short prompts, `temp=0`, `seed=17`, reasoning disabled (`enable_thinking: false`, auto-falling back to `reasoning_effort: "none"` for Ollama; if a server returns reasoning-only text with no answer, verdict fails cleanly as `answers.reasoning_only` / `UNKNOWN`).
  - Token-level F1 (`PASS` ≤5% drop, `WATCH` 5–10%, `BLOCK` >10%), **plus an unconditional `BLOCK` if a candidate breaks any tool call the reference made correctly.**
  - Answers are scored in memory and discarded; signed evidence commits to per-answer hashes. Explicitly labeled as an *agreement guard*, not a task benchmark.
- **Private local eval builder (`infercrane evaluation set build`):** Builds task sets locally from customer `requests.jsonl` + `grades.jsonl` on the customer's machine. Registering a set sends only a manifest (names, counts, digests, `LicenseRef-Customer-Owned`, dates) — never prompt or answer text unless explicitly uploaded.
- **Signed Proof Report (`infercrane report proof`):** Emits verifiable JSON (`proof verify`) + print-ready HTML/PDF summarizing pinned revisions, noise-adjusted deltas, SLA compliance, quality verdict, claim status (`shown` vs `not shown`), **conservative saving** (the *smallest* verified saving across all tested load levels), and an exact replay command.

### 3.5 Three Clever Systems Insights Under the Hood

1. **Hybrid Recurrent-State / Speculation Memory Trap (`infercrane-specswitch`, `docs/features/adaptive-speculation.mdx`):**
   - On hybrid attention + SSM/GDN models (e.g., `Qwen3.8-27B`, 3 recurrent-state layer groups + 1 attention group), each speculative draft token keeps an extra recurrent-state copy per active request: `1 + 3 × (1 + drafts)` cache blocks (**4 blocks at 0 drafts, 7 at 1 draft, 13 at 3 drafts**).
   - Both vLLM 0.34.0 (`num_speculative_tokens_per_batch_size`) and SGLang 0.5.23 (`--speculative-adaptive`) can reduce draft length at high batch sizes, **but neither frees the cache slots reserved for max draft length**, capping concurrency at ~59 instead of ~111! (`--use-replayssm` was refused for that model class in vLLM 0.34.0.)
   - InferCrane's workaround (`infercrane-specswitch`) boots three separate vLLM instances on one GPU (3 drafts, 1 draft, 0 drafts) using `--enable-sleep-mode` (level 1, offloading weights/CUDA graphs to host RAM) and wakes whichever band matches live concurrency.
2. **Draft Fine-Tuning Zero-Embedding Trap (`docs/features/trained-drafts.mdx`):**
   - When fine-tuning EAGLE-3 drafts converted to `speculators 0.9.0` under `transformers 5.19`, `from_pretrained` zero-initializes missing token embeddings, and `speculators` only copies the verifier's embedding into `NaN` tensors — silently training a blind draft unless patched (`draft_embedding.py`).
3. **Host-Launch Bottleneck Profiling & MoE Tile Tuning (`docs/features/gpu-profiling.md`, `kernel-tuning.mdx`):**
   - `infercrane profile` drives vLLM/SGLang `/start_profile` → `/stop_profile`, parses Torch traces locally, and leads with a single human-readable bottleneck sentence (*"GPU sat idle 36%, 97% waiting on host launches"*) rather than raw Chrome trace dumps.
   - `kernel-tuning` watches vLLM logs for `Using default MoE config. Performance might be sub-optimal!` and plans to tune Triton fused-MoE tile JSON files for observed batch token counts (currently unmeasured on GPU).

---

## 4. Critical Audit: Reality Check & Gaps

Before adopting anything, we should separate signal from hype:

1. **Massive scope-to-evidence ratio (solo AI-assisted sprawl):** `infercrane/infercrane` has **130+ `internal/` Go packages** (~14.5 MB Go) written almost entirely by one person in 4 months (`1,158` commits), while the same person simultaneously built a Firecracker sandbox runtime (`brezel`), a 27B decision model (`commerce-1`), a Next.js console, and a 24-chapter book. Inspecting `qualification/product-gates.json` and `docs/testing/feature-qualification-matrix.md` confirms that most subsystems are only `AUTOMATED_QUALIFIED` against local fixtures/mocks; real-GPU proofs cover a narrow set of L4/H100/H200/RunPod/AWS runs.
2. **Low organic adoption so far:** 342 GitHub stars with **only 1 fork** (and 0–3 stars across companion repos) paired with active X paid ads (`utm_campaign=request-access-dec`) suggests early top-of-funnel validation and founder-led pilot hunting rather than widespread production adoption.
3. **Structural ceiling of being a wrapper:** InferCrane does not own the inference engine, GPU compiler, or quantization kernels. `specswitch` (running 3 sleeping vLLM processes on one GPU to reclaim SSM state slots) and `kernel-tuning` (patching vLLM Triton JSON files) are clever band-aids for problems that only exist because vLLM/SGLang are treated as black boxes.
4. **Centralized SaaS / Postgres model vs. open compute networks:** InferCrane assumes an enterprise-managed Postgres control plane (or single-vendor hosted catalog). It has no decentralized compute supply, no hardware attestation (`NIP-ATT`), no cryptographic privacy/TEE inference, and no open marketplace settlement.
5. **Product focus risk:** Running an inference optimizer, an agent microVM sandbox (`brezel`), and a commerce decision model (`commerce-1`) under one org suggests active PMF search across adjacent infra niches.

---

## 5. What OpenAgents Should Learn and Adopt

OpenAgents is in a structurally stronger position because we own **the compiler (`Coax`), the ML runtime & post-training stack (`Psionic`), the `#authority` policy layer, the open compute/evaluation protocols (`NIP-OPT`, `NIP-EVAL`, `NIP-PYLON`, `NIP-ATT`, `NIP-MKT`), and the end-user surfaces (Desktop/Web/iOS/CLI/Daemon)**. InferCrane's best ideas translate directly into high-leverage upgrades across our stack:

### 5.1 Psionic Runtime: In-Process Dynamic Draft & Recurrent-State Reclamation (Beat `specswitch` Structurally)
- **Lesson:** InferCrane's `specswitch` analysis proves that on hybrid Attention + SSM/GDN models (`Qwen3.8`, `Qwen4`, `Inkling 2`), static reservation of per-draft recurrent-state copies (`1 + k × (1 + d)` blocks) destroys high-concurrency batch capacity (`~59` vs `~111` concurrent requests) even when draft length is reduced dynamically.
- **OpenAgents action:** In Psionic's continuous-batching scheduler (`OpenAgentsInc/psionic#1195` IR3 / Metal 4 & CUDA decode paths), do **not** copy multi-process sleep-mode switching. Instead, make speculative lookahead + recurrent-state slot pools **dynamically resizable per step/concurrency band inside Psionic's own allocator**, releasing unused draft state blocks back to active requests as batch concurrency climbs. This achieves the latency win at `B=1–8` and full throughput capacity at `B=32–128` inside one process with zero host-RAM swap latency.

### 5.2 Empirical Proof Discipline in `runtime/gbench/policy.coax`, `NIP-OPT`, and `NIP-EVAL`
- **Lesson:** InferCrane's strongest competitive moat is **trustworthy measurement**: pre-registered rules, A/A null controls, fresh-machine confirmation, explicit `not_shown`/`unknown` states, conservative multi-load savings floors, and public refusals/withdrawals.
- **OpenAgents action:**
  1. **Add A/A null-control noise-floor calibration** to `runtime/gbench/policy.coax` and Psionic kernel/quantization benchmarks so every speedup claim must clear a measured hardware variance floor on fresh runs (not just point-estimate deltas).
  2. **Add seeded paired-bootstrap CI + strict tool-call non-regression (`BLOCK` on any broken reference tool call)** to `NIP-EVAL` serving/quantization/LoRA qualification gates and `runtime/gbench/policy.coax`.
  3. **Ship a signed, machine-verifiable `ProofReport` artifact** for `NIP-OPT` / `NIP-PYLON` serving upgrades: exact pinned weight/adapter/runtime SHA-256s, A/A noise floor, quality CI, conservative min-across-loads saving, and exact replay command.
  4. **Never trust repeated-sentence synthetic prompts for speculation/KV benchmarks** — enforce real-text / real-session replay distributions (such as Mooncake or content-free shape-matched corpora) in all Psionic throughput claims.

### 5.3 Content-Free Traffic Shape Fingerprinting & Local-Only Private Eval Builders
- **Lesson:** Enterprise and privacy-conscious users will never upload raw prompts to an optimizer, yet tuning serving configs requires knowing prompt length distributions, output lengths, prefix-sharing ratios, and burstiness.
- **OpenAgents action:**
  - Extend `runtime/gateway/plan.coax` / OpenAgents Desktop & Daemon telemetry to optionally emit a **content-free `workload_fingerprint`** (token-count histograms, inter-arrival timing, prefix-hit rates, tool-call ratios — zero text) that drives automatic local Psionic / Pylon tuning (e.g., choosing context sizing, quantization tier, or draft length for coding vs. chat).
  - Add a local-first **private eval builder** reading `~/.openagents/` session traces into a local regression suite (only manifest digests ever leave the machine) so users and Agent Q hillclimbs can gate local model updates, quantization swaps, or behavioral LoRAs (`#14548`) against *their own real tasks*.

### 5.4 Workload-Tailored Speculative Drafts for Coding & Agent Traffic
- **Lesson:** InferCrane's H100 results (`+54%` at `B=1` vs `+41%` generic draft, `+13%` at `B=32` vs `+6%` generic) confirm that **in-distribution draft training** materially outperforms off-the-shelf community drafts — while also showing on L4 (`-3%` to `-7%` at `B=32`) that speculation must be empirically gated per GPU and load.
- **OpenAgents action:** Coding agents (Coax, TypeScript/Effect, JSON tool calls, unified diffs) have far higher token predictability than general chat. Integrating lightweight **domain-adapted EAGLE/MTP draft distillation** into Psionic's post-training pipeline (for `Inkling` / `Qwen4`) — automatically validated per hardware class (Apple Silicon Metal 4 vs. H100 vs. L4) — is a high-ROI decode multiplier for OpenAgents Desktop and Pylon nodes. (Also keep a unit check verifying draft token embeddings are non-zero when converting checkpoints!)

### 5.5 Hardening Checklist for `NIP-PYLON`, `apps/daemon/`, and Cloud GPU Tunnels
- **Lesson:** InferCrane's outbound-only agent trust boundary and data-plane invariants are crisp, battle-tested ops hygiene.
- **OpenAgents action:** Cross-check our Pylon daemon, `runtime/gateway/`, and ephemeral cloud GPU tunnels (`#14414`/`#14415`) against four specific InferCrane invariants:
  1. **Control-plane non-reachability:** Remote/private nodes only dial out; control plane never stores or probes unreachable private host addresses.
  2. **Immutable in-memory route snapshots with bounded offline grace:** Local gateways keep serving on the last signed snapshot if upstream relays/control planes drop, failing closed cleanly once grace expires.
  3. **Model-identity pin enforcement on every probe:** If a local port silently switches served weights, fail the route closed rather than silently serving the wrong model.
  4. **Zero-tenant-leak metrics & bounded allowlisted specs:** Public `/metrics` never leak workspace/endpoint names, and remote jobs are strictly typed specs, never shell strings.

### 5.6 Developer Education, Proof-First Marketing & 18-Second Local Demo DX
- **Lesson:** InferCrane's *Inference, Measured* (`/learn` + `/md` + `/llms.txt`), public GPU price index, homepage *"Receipts & Disclosures"* section (featuring *refused* and *withdrawn* experiments right next to *passed* ones), and 18-second no-GPU `make demo` generate far more engineer trust than typical AI startup marketing.
- **OpenAgents action:**
  - Serve OpenAgents/Psionic/Coax technical documentation with **`/llms.txt` and per-page plain Markdown**, organized around single-question runnable chapters ending in a real command.
  - Surface **real receipts — including rejected/regressed candidates** — in Psionic benchmark posts and OpenAgents marketplace/Pylon UI (`No UI that lies`).
  - Provide a fast, hermetic local tour for OpenAgents CLI/Daemon/Pylon that clearly states what it proves and what still requires real hardware.

### 5.7 Secondary Cross-Checks: `Brezel` & `Commerce-1`
- **`Brezel` (Stateful Firecracker Sandboxes):** Its tiny 6-verb CLI (`new`, `put`, `run`, `open --ttl`, `stop`→standby, `start`, `delete`) with durable workspaces surviving disposable microVM compute is a clean UX reference for OpenAgents' own isolated agent sandboxes (`runtime/cloud/sandbox-p2p-policy.coax` and `openagents-os` KVM microVMs).
- **`Commerce-1` (27B Typed Decision Model):** Noteworthy mainly as independent market validation — InferCrane literally implemented `/v1/systemone` with `Choice`/`Noul`/`Score` typed zero-output-token probabilities and `Decision Index 0.3` evaluation, validating the exact architecture we already track in `docs/research/baselabs-decision-models/` and `docs/research/2026-11-13-gemini-decision-1.md`. No action needed to adopt their 54 GiB H200-only checkpoint; our own Coax System One codecs and Psionic serving path remain cleaner and broader.

---

## 6. Summary Priority Matrix for OpenAgents

| Priority | Action | Target Area | Effort | Payoff |
| :---: | --- | --- | :---: | :---: |
| **P0** | In-process dynamic draft/recurrent-state block reclamation per concurrency band (beat `specswitch` natively) | `vendor/psionic` (`#1195` IR3 continuous batching) | Medium | High — unlocks both `B=1` speed and `B=64+` capacity on hybrid Qwen4/Inkling models |
| **P0** | Add A/A null-control noise floor, seeded paired-bootstrap CI, and strict tool-call `BLOCK` gate to serving/hillclimb promotion | `runtime/gbench/policy.coax`, `NIP-OPT`, `NIP-EVAL` | Small–Medium | High — eliminates false-positive "optimizations" and synthetic benchmark illusions |
| **P1** | Emit content-free `workload_fingerprint` shapes + local-only `~/.openagents/` private eval-set builder | `runtime/gateway/`, `apps/desktop/`, `apps/daemon/` | Medium | High — enables privacy-preserving self-tuning and user-owned regression gates |
| **P1** | Signed, machine-verifiable `ProofReport` artifact for Psionic/Pylon upgrades & public Receipts/Disclosures discipline | `NIP-EVAL`, `NIP-PYLON`, Psionic benchmark docs | Small | High — builds verifiable trust for OpenAgents Marketplace & Pylon operators |
| **P2** | Domain-adapted EAGLE/MTP draft distillation for coding/tool traffic, gated per GPU & load | `vendor/psionic` post-training stack | Medium–High | High — strong decode multiplier on coding-agent distributions |
| **P2** | Audit Pylon/daemon/tunnel trust boundaries against outbound-only + offline-grace + model-identity-pin invariants | `apps/daemon/`, `NIP-PYLON`, `#14414`/`#14415` | Small | Medium — defense-in-depth hardening |
| **P3** | Publish runnable single-question Psionic/Coax technical chapters with `/llms.txt` + `/md` endpoints | `docs/` / `openagents.com` | Small | Medium — high-signal developer acquisition & agent legibility |

---

## 7. Primary Sources

- InferCrane site & book: [infercrane.com](https://infercrane.com/), [infercrane.com/llms.txt](https://infercrane.com/llms.txt), [infercrane.com/learn](https://infercrane.com/learn), [infercrane.com/gpu-prices](https://infercrane.com/gpu-prices)
- Core repository: [github.com/infercrane/infercrane](https://github.com/infercrane/infercrane) (`README.md`, `PRODUCT.md`, `BENCHMARKS.md`, `docs/vision.mdx`, `docs/architecture/invariants.md`, `docs/architecture/agent.mdx`, `docs/features/{optimization,semantic-quality,release-guard,proof-report,evals-from-your-traffic,trained-drafts,adaptive-speculation,gpu-profiling,kernel-tuning,context-passport-burst}`, `qualification/product-gates.json`, `docs/testing/feature-qualification-matrix.md`)
- Companion repos & Hugging Face: [github.com/infercrane/brezel](https://github.com/infercrane/brezel), [github.com/infercrane/commerce-1](https://github.com/infercrane/commerce-1), [github.com/infercrane/decision-index](https://github.com/infercrane/decision-index), [huggingface.co/infercrane](https://huggingface.co/infercrane)
