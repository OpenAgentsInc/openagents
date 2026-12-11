# Lane 6 Delegation Brief — Automated 3-Tier Quality Gate (`IE-09`) & 5-Profile `psionic-bench` + TCO Dashboard (`IE-16`)

> **STATUS: ALREADY ACTIVE in conversation `4de23635-1678-4f0d-898b-732d403503f3`** (`../psionic-lane6-gate`, `../oa-lane6-bench`). **Do NOT start a duplicate Lane 6 chat.** Only use the prompt below if restarting Lane 6 after `4de23635` ends.

---

You are **Lane 6** of a 7-agent parallel Wave 1 push. Your mission is to build the automated quality and economics verification backbone BEFORE Wave 2 FP8/NVFP4 kernels land:
1. **`IE-09` (`OpenAgentsInc/psionic#1233`)**: Automated 3-tier quantization & kernel quality gate (Tier 1: PPL + AgenticPPL / KL divergence; Tier 2: HumanEval + ReasonParity; Tier 3: tool-call schema validity & multi-turn needle parity — including qualifying `kv_q8` vs. `QWEN4_KV_Q4=1`!).
2. **`IE-16` (`OpenAgentsInc/openagents#14650`)**: 5-profile jittered `psionic-bench` load-generator suite (Profiles A–E from *Inference Engineering* Ch. 7: Short Chat, Long Coding Agent `64K`, Multi-Turn Tool Loop, Burst `C=32`, and High-Batch `B=128`), `nsys`/`ncu` profiling scripts, and Weekly Inference TCO (`$/1M` tokens + SLA compliance) report generator.

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

Six sibling agents are running concurrently on this Mac and GCP project. Stay strictly inside your lane:

- **Git Worktrees (NEVER edit main checkouts `/Users/christopherdavid/work/openagents` or `/Users/christopherdavid/work/psionic`):**
  - `openagents` worktree: `/Users/christopherdavid/work/oa-lane6-bench` (`git -C /Users/christopherdavid/work/openagents fetch origin main && git -C /Users/christopherdavid/work/openagents worktree add /Users/christopherdavid/work/oa-lane6-bench origin/main`)
  - `psionic` worktree (for `IE-09` gate tool/tests only): `/Users/christopherdavid/work/psionic-lane6-gate` (`git -C /Users/christopherdavid/work/psionic fetch origin main && git -C /Users/christopherdavid/work/psionic worktree add /Users/christopherdavid/work/psionic-lane6-gate origin/main`)
- **Exclusive Allowed File Write Scope:**
  - `OpenAgentsInc/openagents`: `evals/inference-bench/**` (new), `scripts/bench/**` (new), `docs/psionic/tco-dashboard-spec.md` (or `docs/psionic/benchmarks/**`)
  - `OpenAgentsInc/psionic`: `psionic/tools/oa-qual-gate*` (new), `psionic/lib/post-train/qual-gate-3tier.coax` (new `#authority` gate policy if helpful), `psionic/tests/ie09_qual_gate_test*`
- **FORBIDDEN Files (owned by sibling lanes):**
  - Do NOT edit `psionic/platform/qwen4-cuda.c`, `psionic/platform/qwen4-serve.c`, `psionic/platform/qwen4-tpu-*`, `psionic/lib/qwen4/kernels.coax`, `psionic/lib/serve-batch.coax`, `psionic/platform/batch-scheduler.*`, `psionic/lib/csm/*`.
  - Do NOT edit `apps/**`, `packages/**`, `runtime/gateway/**`, `scripts/gcp-confidential-gpu/**`, or `docs/research/2026-12-09-psionic-vs-spellbreaker-qwen4.md`.
- **Cloud & Local Resource Caps (ZERO Contention with Active Lanes!):**
  - **DO NOT hammer live `oa-conf-h100-us-1` (Lane 2), `oa-serve-us` / `oa-serve-asia` (Lane 1), or `oa-conf-g4-lane3` (Lane 3) with heavy load sweeps while sibling lanes are deploying/testing!**
  - Validate 100% of `psionic-bench` (Profiles A–E), `oa-qual-gate` (Tiers 1–3), and TCO dashboard generation end-to-end against **realistic deterministic local mock OpenAI SSE + Prometheus `/metrics` servers** on loopback ports **`18601–18610`** (including simulated latency distributions, `cached_tokens`, `finish_reason`, malformed JSON tool-calls, and deliberate quality-regression fixtures that MUST FAIL the gate!).
  - Do NOT launch local Metal LLM servers on this Mac (Lanes 4 & 7 own local Metal GPU).
  - Build/scratch dir: `/tmp/oa-lane6-build`. CPU cap: `COAX_JOBS_LOAD=4`, `-j4`.

---

## 2. Step-by-Step Mission

Read `gh issue view 1233 --repo OpenAgentsInc/psionic`, `gh issue view 14650 --repo OpenAgentsInc/openagents`, and `docs/psionic/2026-12-11-inference-engineering-psionic-strategy.md` (§W2.4 and §W4.4) in full first.

### Step 1: Automated 3-Tier Quantization & Kernel Quality Gate (`IE-09`, `psionic#1233`)
1. Write `#authority` gate-decision module `psionic/lib/post-train/qual-gate-3tier.coax` (checked with `coax test` + `coax mutate --changed` → **0 surviving mutants**):
   - **Tier 1 (Fast Distribution Drift):** `delta_ppl <= 0.15`, `agentic_ppl_delta <= 0.10`, `mean_kl_nats <= 0.05` vs. BF16/Q8 reference.
   - **Tier 2 (Deterministic Reasoning & Code):** `HumanEval` / coding mini-suite delta `>= -1.0%`, `ReasonParity` delta `>= -0.5%`, `0` repetition/doom loops.
   - **Tier 3 (Agentic Tool-Call & Long-Context Needle):** `100%` valid JSON tool-call schema parsing across 25 tool prompts, exact needle retrieval at `32K`/`64K`/`128K`, and `kv_q8` vs. `kv_q4` comparison report.
2. Build executable runner (`evals/inference-bench/run-qual-gate.mjs` or `psionic/tools/oa-qual-gate`) that runs all 3 tiers against any OpenAI-compatible `/v1/chat/completions` + `/health` endpoint, emits a signed/timestamped JSON + Markdown receipt, and exits non-zero on ANY tier regression.
3. Add deterministic self-tests proving: (a) a clean candidate PASSES all 3 tiers, and (b) synthetic KL drift, broken tool-call JSON, or needle miss FAILS the exact right tier with clear diagnostics.

### Step 2: 5-Profile Jittered `psionic-bench` Suite & Weekly TCO Report (`IE-16`, `openagents#14650`)
1. Build zero-dependency Node/TS load generator `scripts/bench/psionic-bench.mjs` implementing all **5 canonical Poisson/jittered workload profiles** (with per-request `X-Psionic-Cache-Salt`, streaming SSE parsing, exact `TTFT`, `ITL` P50/P90/P95/P99, `E2E`, `prefill tok/s`, `decode tok/s`, `cached_tokens %`, and error rate):
   - **Profile A (Short Interactive Chat):** ISL `256–1K`, OSL `128–512`, `C=1..16`
   - **Profile B (Long Coding Agent):** ISL `32K–128K`, OSL `256–1K`, multi-turn `5` turns/session with prefix reuse
   - **Profile C (Rapid Tool-Call Loop):** `10` back-to-back short tool turns sharing `16K` workspace prefix
   - **Profile D (Mixed SLA Burst):** `8` concurrent decodes + `3` concurrent cold `32K` prefills (directly verifies `IE-04` `P99 ITL <= 35 ms`!)
   - **Profile E (High-Batch Throughput / `$/1M`):** `C=64..128` steady-state saturation for TPU / GPU cost-per-million-tokens measurement
2. Build **Weekly Inference TCO Report Generator** (`scripts/bench/tco-report.mjs`):
   - Ingests `psionic-bench` JSON receipts + hardware hourly rates (`H100 Flex \$5.23/hr`, `PRO 6000 Flex \$2.55/hr`, `v5litepod-8 \$11.33/hr`, `v6e-8 \$25.92/hr`) and emits a clean Markdown + JSON TCO leaderboard (`\$/1M input`, `\$/1M output`, `\$/1M cached`, SLA pass/fail for TTFT & P99 ITL).
3. Add ready-to-run `nsys` / `ncu` profiling wrapper (`scripts/bench/profile-cuda-node.sh`) with `bash -n` check.
4. Run full end-to-end verification tests on mock SSE servers (ports `18601–18610`), generating a sample TCO report from the real verified `2026-12-11` H100 & TPU benchmark numbers already documented in `docs/psionic/`.

### Step 3: Ship, Close & Clean Up
- Run `coax test`, `coax mutate --changed` (`0` survivors), `tools-check` in `psionic-lane6-gate`, and Node/Vitest suite in `oa-lane6-bench`.
- Rebase and push both `/Users/christopherdavid/work/psionic-lane6-gate` → `OpenAgentsInc/psionic` `origin/main` and `/Users/christopherdavid/work/oa-lane6-bench` → `OpenAgentsInc/openagents` `origin/main` (with `Co-Authored-By:` and `Agent: antigravity`).
- Close `OpenAgentsInc/psionic#1233` (`IE-09`) and `OpenAgentsInc/openagents#14650` (`IE-16`) citing exact commands & outputs (noting clearly that live Wave-2 kernel hardware sweeps will execute against this harness when `IE-07`/`IE-08` land, so zero fabricated live GPU runs!), and check off `IE-09` & `IE-16` in `#14652`, `#14654`, `#14655`.
- Remove `/Users/christopherdavid/work/psionic-lane6-gate`, `/Users/christopherdavid/work/oa-lane6-bench`, and `/tmp/oa-lane6-build`.
