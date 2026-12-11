# Psionic Inference Benchmarking, 3-Tier Quality Gate & Weekly TCO Spec (`IE-09`, `IE-16`)

Operational specification and command reference for OpenAgents' automated quantization/kernel release gate (`IE-09`, `OpenAgentsInc/psionic#1233`) and 5-profile load-generator + Weekly Inference TCO accounting suite (`IE-16`, `OpenAgentsInc/openagents#14650`).

---

## 1. Automated 3-Tier Quantization & Kernel Quality Gate (`IE-09`)

Every new weight quantization (`FP8 E4M3`, `MXFP8`, `NVFP4`, `Q4_K_M`), KV-cache quantization (`kv_q8`, `QWEN4_KV_Q4=1`), or fused GPU/TPU kernel (`IE-07`, `IE-08`, `IE-12`, `IE-19`) must pass all three tiers before rollout:

- **`#authority` Policy Module (`OpenAgentsInc/psionic`):** `psionic/lib/post-train/qual-gate-3tier.coax` (`209/209` mutants killed, `0` survivors) + CLI `psionic/tools/oa-qual-gate.coax`.
- **Live HTTP Endpoint Runner (`OpenAgentsInc/openagents`):** [run-qual-gate.mjs](../../evals/inference-bench/run-qual-gate.mjs).

| Tier | Checks Enforced | `strict_fp8` Budget | `quant_4bit` Budget |
|---|---|---|---|
| **Gate 0** | Non-zero 64-hex SHA-256 provenance, distinct checkpoint or config tag, runtime wall budget | `<= 900,000 ms` (`15 min`) | `<= 900,000 ms` (`15 min`) |
| **Tier 1** | WikiText/code `ΔPPL`, SWE-PreTrain `AgenticPPL` delta, ranking inversions, mean KL (nats), optional embedding cosine | `ΔPPL <= 0.005`, `ΔAgenticPPL <= 0.005`, `KL <= 0.0015`, `0` inv, `cos >= 0.99` | `ΔPPL <= 0.15`, `ΔAgenticPPL <= 0.10`, `KL <= 0.05`, `0` inv, `cos >= 0.99` |
| **Tier 2** | Deterministic `HumanEval` delta, Gate-6 `ReasonParity` floor & delta, `SimpleQA` hallucination, sensitive refusals, 4-gram doom loops | `HumanEval >= -1.0 pp`, `ReasonParity >= 99.5%` (`>= -0.5 pp`), `SimpleQA <= 13%`, `0/5` refusals, `0` loops | `HumanEval >= -1.0 pp`, `ReasonParity >= 95.0%` (`>= -0.5 pp`), `SimpleQA <= 13%`, `0/5` refusals, `0` loops |
| **Tier 3** | 25 coding-agent `<tool_call>` schemas, argument fidelity, `32K`/`64K`/`128K`/(`256K`) exact needles, `kv_q8` vs `kv_q4` qualification | `25/25` (`100%`) schema, `>= 99%` arg parity, `100%` needles | `25/25` (`100%`) schema, `>= 99%` arg parity, `100%` needles + VRAM savings |

```bash
# Run live 3-tier gate against Baseline vs. Candidate OpenAI-compatible servers:
node evals/inference-bench/run-qual-gate.mjs \
  --baseline-url http://127.0.0.1:8091 \
  --candidate-url http://127.0.0.1:8093 \
  --profile strict_fp8 \
  --psionic-dir ../psionic \
  --out-json /tmp/qual-receipt.json \
  --out-md /tmp/qual-report.md
```

---

## 2. 5-Profile Poisson-Jittered `psionic-bench` Suite (`IE-16`)

[psionic-bench.mjs](../../scripts/bench/psionic-bench.mjs) executes all five workload shapes from *Inference Engineering* Ch. 4.5 & Ch. 7 with seeded Poisson arrival jitter, `X-Psionic-Cache-Salt` isolation, streaming SSE frame timing (`TTFT`, `ITL` `P50/P90/P95/P99`, `E2E`), and Prometheus `/metrics` delta capture:

1. **Profile A (`short-interactive`):** `ISL = 256–1K`, `OSL = 128–512`, concurrency sweep `C = 1..32` with Poisson arrival jitter.
2. **Profile B (`coding-agent-loop`):** Multi-turn growing coding session (`32K → 64K+`) with `<think>` + `<tool_call>` + salted G1/G2 prefix reuse (`>= 90%` warm cache hit target).
3. **Profile C (`rapid-tool-needle`):** `10` back-to-back tool turns sharing a `16K` workspace AST prefix + exact needle verification.
4. **Profile D (`mixed-sla-burst`):** `8` concurrent streaming decodes + `3` concurrent cold `32K` prefills (directly verifies `IE-04` `P99 ITL <= 35 ms`).
5. **Profile E (`high-batch-tco`):** `C = 32..64+` steady-state saturation + interleaved multi-LoRA (`base` + `v11a_champion` + `v15_L11_24`) zero-contamination check.

> **Privacy Invariant:** `--replay-opencode` accepts **only** `opt_in_dogfood: true` internal non-ZDR traces and fails closed if `zdr: true` or `--zdr-customer-traffic` is supplied.

---

## 3. Weekly Inference TCO & Scale Gate Reporter (`IE-16`)

[tco-report.mjs](../../scripts/bench/tco-report.mjs) joins `psionic-bench` JSON receipts and rolling 7-day fleet telemetry against canonical GCP hourly SKU rates (`H100 Flex $5.23/hr`, `RTX PRO 6000 Flex $2.55/hr`, `v5litepod-8 $11.33/hr`, `v6e-8 $25.92/hr`) while netting out `M2` spare-capacity training credits (`oa-serve-asia` / overnight `oa-serve-us`) and evaluating the three Ch. 5.4 / 5.5 Scale Gates (`TP`/`EP`, `xPyD`, and `G4` networked KV).

```bash
# Run all 5 profiles and emit Weekly TCO + Scale Gate report:
node scripts/bench/psionic-bench.mjs --url http://127.0.0.1:8093 --profile all --sku h100-sxm-80gb-cc --out-json /tmp/h100-bench.json
node scripts/bench/tco-report.mjs --bench-json /tmp/h100-bench.json --out-md docs/psionic/benchmarks/2026-12-11-weekly-tco-and-gate-baseline.md

# Capture Nsight Systems timeline + Nsight Compute kernel roofline on CUDA nodes:
scripts/bench/profile-cuda-node.sh --mode both --host oa-conf-h100-us-1 --zone us-central1-a
```
