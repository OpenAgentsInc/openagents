# 284. Ship local Olmicro specialists, FIM and speculative drafters

> **Status: unimplemented — design draft.** This chapter closes Part XXIX by
> packaging post-trained or extended Olmicro variants into quantized
> Metal/CUDA local artifacts for OpenAgents Desktop and Pylons: offline
> fill-in-the-middle (FIM) code completion, fast local routing/triage,
> exact-verified speculative drafting, and Quarantine-gated swarm updates.
> No Olmicro product deployment or speculative speedup is qualified yet.

[Chapter 271](ch271-run-inkling-2-mini-in-openagents-desktop.md) shipped
Inkling 2 Mini (~20 GB, >=32 GB Macs and DGX Spark) into OpenAgents Desktop.
Olmicro fills the complementary slot that a 26B model cannot reach:
**ultra-lightweight, 64K-context, Apache-2.0 local models that run cleanly
on 8–16 GB Macs, Linux/Windows laptops, and edge Pylons**—and serve as
high-speed specialist sidekicks alongside larger local or cloud models.

## Three product roles earned only through held-out gates

Because base Olmicro checkpoints carry no chat template or instruction
tuning, nothing ships into Desktop until a post-trained or extended variant
from chapters [280](ch280-split-olmicro-across-a-pylon-swarm.md)–[283](ch283-exact-cores-and-weight-space-surgery-on-olmicro.md)
earns its own held-out quality, memory, and latency receipt:

### 1. Offline 64K Fill-in-the-Middle (FIM) and Coax code specialist

Stage 2 midtraining already devotes `10%` of its 100B tokens to `code_fim`
and `10%` to `swallowcode`. After RLVR / FIM post-training (chapter 281), a
quantized **Olmicro 810M or 1.4B** (Q8_0 / Q4_K weights with mandatory FP32
GDN recurrent state) serves sub-50 ms prefix-cached FIM completions over
64K-token repository context inside `~1.5–2.5 GiB` of unified memory—giving
even 8 GB and 16 GB Apple Silicon machines zero-cost local autocomplete
without leaving the laptop.

### 2. Local fast router and System-One sidekick (`ch223`, `ch225`)

Paired with [chapter 223](ch223-distill-elephant-into-a-small-router.md)'s
router distillation and [chapter 215](ch215-fit-our-own-calibration.md)'s
calibration gates, a post-trained **Olmicro 275M or 450M** classifies tool
routing, context compaction boundaries, and cloud-vs-local offload decisions
locally at `$0.00` marginal cost—escalating to Inkling 2 Mini or cloud models
only when calibrated uncertainty exceeds [chapter 216](ch216-thresholds-from-written-costs.md)'s
cost threshold.

### 3. Exact-verified speculative drafting (`ch075`–`ch076`, `ch269`)

Because all five Olmicro sizes share the **exact same OLMo 3 tokenizer**
(`vocab_size = 100,352`) and the same 4:1 hybrid architecture, **Olmicro
275M** (or a trained multi-token DSpark draft head attached to 2.7B) can
draft `K = 4..6` tokens ahead for **Olmicro 2.7B** (or an extended 2.7B
MoE/looped model from chapter 282) under exact rejection sampling
([chapter 75](ch075-let-the-small-model-guess.md),
[chapter 76](ch076-verify-a-draft-block-in-parallel.md)):

- **Exact distribution guarantee:** Draft-and-verify preserves the target
  model's greedy argmax bit-for-bit (and exact token distribution under
  sampling).
- **Mandatory wall-clock gate:** Following [chapter 76](ch076-verify-a-draft-block-in-parallel.md)'s
  honesty rule (which kept speculation off when drafting was slower than the
  target alone), speculative drafting is enabled in production **only** when
  measured end-to-end `tok/s` beats target-only decode on the declared
  hardware profile.

## Worked calculation: speculative speedup breakeven & 16 GB Mac residency

Check both gates by hand before writing a single serving line:

1. **Speculative decode breakeven (`K = 4` draft tokens, 275M drafting for
   2.7B, draft step time `t_d = 1.8 ms`, target 1-token decode `t_t = 12.0 ms`,
   target 5-token parallel verify `t_v = 15.0 ms`):**
   ```text
   One speculative round cost:
     T_round = 4 * t_d + t_v = 4 * 1.8 + 15.0 = 22.2 ms
   Expected accepted tokens (draft + 1 bonus token) at per-token acceptance alpha:
     E[tokens] = (1 - alpha^(K+1)) / (1 - alpha)
   For alpha = 0.80: E[tokens] = (1 - 0.8^5) / 0.2 = 3.36 tokens/round
     Effective time/token = 22.2 / 3.36 = 6.60 ms/tok  (1.82x speedup over 12.0 ms!)
   For alpha = 0.40: E[tokens] = (1 - 0.4^5) / 0.6 = 1.65 tokens/round
     Effective time/token = 22.2 / 1.65 = 13.45 ms/tok (SLOWER -> gate refuses!)
   Breakeven expected tokens: 22.2 / 12.0 = 1.85 tokens/round (alpha >= ~0.48).
   ```
2. **16 GB Mac Desktop residency (Olmicro 1.4B Q4 + 275M Q4 drafter + 64K
   context + OS reserve):**
   ```text
   1.4B Q4 weights (~0.55 B/param) : 0.75 GiB
   1.4B 64K context (Q8_0 KV + FP32 GDN) : 0.55 GiB
   275M Q4 drafter + 64K context   : 0.15 + 0.27 = 0.42 GiB
   Scratchpad + Metal command buffers : 0.50 GiB
   OS reserve                      : 4.00 GiB
   Total                           : 6.22 GiB <= 16.0 GiB (9.78 GiB headroom!)
   ```

## Deliberately broken cases and shipping refusals

- **Unverified / base-only chat admission:** Attempting to register a raw
  base Olmicro checkpoint (`has_chat_template = false`) as an interactive
  Desktop chat agent refuses with `base_model_chat_refused`; base checkpoints
  are admitted only to completion, FIM, or research-eval endpoints.
- **Quantizing GDN recurrent state:** Quantizing weights to Q4/Q8/NVFP4 is
  permitted once parity-checked; quantizing the `[heads, 128, 256]` GDN
  recurrent state below FP32 is always refused (`narrow_ssm_state_refused`).
- **Unmeasured speculation or unquarantined swarm update:** Any speculative
  drafter lacking a measured wall-clock speedup receipt on the target GPU, or
  any Pylon-trained weight update bypassing [chapter 274](ch274-the-quarantine-optimizer.md)'s
  Quarantine Optimizer digest swap, is refused before touching
  `/Applications/OpenAgents.app` or a live Pylon beacon.

## Proposed Coax ownership and promotion gate

| Proposed owner | Responsibility |
| --- | --- |
| `psionic/lib/olmicro-quant.coax` | Q8_0 / Q4 / NVFP4 weight packing keeping GDN recurrent state and gates in FP32, plus quality cards (`ch050`) |
| `psionic/lib/olmicro-speculate.coax` | Exact 275M-to-2.7B and DSpark multi-token draft/verify with GDN state rollback (`dl_scan_state` snapshots) |
| `psionic/lib/olmicro-serve.coax` | `/v1/responses` and FIM endpoint wiring, residency admission, and Desktop/Pylon manifest export |
| `psionic/examples/olmicro-ship.coax` | Bounded CPU example verifying speculative breakeven gating, GDN rollback on rejected draft tokens, and base-chat refusal |

Promotion requires: (1) passing bounded CPU speculative GDN-state rollback
(proving rejected draft tokens restore the exact pre-draft FP32 recurrent
state and 3-tap conv history!), (2) real Metal and CUDA throughput/memory
receipts on an 8–16 GB Mac and an NVIDIA GPU for quantized Olmicro FIM and
speculative decode, and (3) end-to-end live verification in OpenAgents
Desktop and a local Pylon beacon with SHA-256 pinned artifacts and zero
unquarantined updates.
