# 279. Midtraining, 64K long context and evaluation parity

> **Status: unimplemented — design draft.** This chapter specifies Stage 2
> midtraining (100B tokens, 61-source mixture), Stage 3 64K long-context
> extension (100B tokens, best-fit packing and Ulysses context parallelism),
> and 9-bundle evaluation parity against Ai2's released Olmicro scores. No
> Stage 2/3 runs or evaluation harness parity runs have been executed in
> Psionic yet.

Stage 1 pretraining ([chapter 278](ch278-pretrain-olmicro-from-scratch-to-parity.md))
builds a broad 8K base model. Olmicro's sharp token efficiency—matching
SmolLM3 3B on OlmoBaseEval with less than half the tokens—and its 64K–128K
long-context capability come from two subsequent 100B-token stages that each
load **weights only** from the previous stage's final checkpoint and start at
step `0` with a fresh optimizer (`1,000`-step linear warmup, linear decay to
`0`).

## Stage 2: 61-source midtraining (100B tokens, 8K sequences)

Stage 2 shifts the data distribution heavily toward reasoning, math, code,
and high-signal instruction/QA using `OLMo-midtraining-mix-0925-ingredient2-100B`
(61 sources across 12,252 files):

- **Math (~20.0%):** `dolminos2math` (`18.27%`), `megamatt` (`1.73%`), plus
  `math_meta` (`0.38%`).
- **Code (~20.5%):** `code_fim` (`10.0%`), `swallowcode` (`10.0%`), plus
  `code_meta` (`0.46%`).
- **QA & instruction (~24.0%):** `reddit` (`5.9%`), `flan` (`5.0%`),
  `nemotron-synth-qa` (`5.0%`), `sponge` (`5.0%`), `rcqa` (`3.0%`),
  `instruction-new-format` (`1.1%`).
- **Reasoning traces (~6.7%):** `r1_reasoning` (`1.875%`), `qwq_reasoning`
  (`1.875%`), `openthoughts2` (`1.254%`), `llamanemotron_reasoning` (`1.25%`),
  `gemini_reasoning` (`0.246%`), `verifiable_41` and `verifiable_o4`.
- **Curated PDFs and web (~28.8%):** Domain-filtered quality PDFs and
  `all-dressed-snazzy2` web splits.

Psionic implements `PinnedMixtureDatasetConfig` (`data_loader.seed = 1337`,
`source_mixture_config.seed = 1337`), reading the exact per-file token prefix
pinned in `midtrain.yaml` rounded up to whole global batches.

**Honest provenance boundary:** For 275M, 450M, and 2.7B, the public
12,252-file mixture matches Ai2's released fingerprints bit-for-bit. For
810M and 1.4B, Ai2's original cluster copy lacked 55 of 128 files in one
source directory (`12,197` files, a `0.18%` token difference). Resuming Ai2's
released 810M/1.4B Stage 2 checkpoints on the public files therefore requires
an explicit `allow_documented_stage2_drift` override rather than silently
bypassing fingerprint verification.

## Stage 3: 64K long-context extension (100B tokens, NoPE + Ulysses CP)

Stage 3 extends sequence length 8x from `8,192` to `65,536` tokens without
changing a single positional-encoding parameter (because Olmicro is NoPE
everywhere):

1. **Best-fit document packing:** Shuffle the 1,000 long-document files with
   `source_permutation_seed = 123`, group into batches of `8` files, and
   best-fit pack documents into `65,536`-token sequences (starting a fresh
   reshuffled epoch if one pass yields fewer than `100B` tokens). Note that
   upstream's public Stage 3 recipe uses `OLMo-longmino-mix-0925`, a
   different sample from the non-public pool used in Ai2's original Stage 3
   runs; Psionic records that exact data distinction in its experiment ledger.
2. **Ulysses context parallelism (`cp_degree = 4`):** For 1.4B and 2.7B at
   64K tokens, split the sequence dimension across 4 ranks for linear
   projections and GDN/attention all-to-all head exchange, paired with fused
   linear cross-entropy (`ch277`) so logits never materialize `[65536, 100352]`.
3. **In-loop evaluation rule:** Mirroring `recipes.py`, disable full-logit
   in-loop perplexity callbacks whenever `cp_degree > 1` (refusing an invalid
   configuration rather than gathering corrupted partial logits).

## Worked calculation: Stage 2/3 batch rounding and scaling-law check

Verify two ledger calculations by hand:

1. **Stage 2 batch-rounded token count (275M, `global_batch_size = 2,621,440`):**
   ```text
   steps = ceil(100,000,000,000 / 2,621,440) = ceil(38,146.9727) = 38,147
   exact tokens consumed = 38,147 * 2,621,440 = 100,000,071,680
   ```
   That step count (`38,147`) matches released `stage2-step0038147` exactly.
   Similarly for Stage 3 (`global_batch_size = 2,097,152`):
   `ceil(100e9 / 2,097,152) = 47,684` — matching `stage3-step0047684`!
2. **Log-linear scaling-law check across the five sizes (Ai2-reported
   OlmoBaseEval 5-cluster averages):**
   ```text
   275M -> 27.6%   (log10(2.75e8) = 8.439)
   450M -> 34.1%   (log10(4.50e8) = 8.653)
   810M -> 41.5%   (log10(8.10e8) = 8.908)
   1.4B -> 48.9%   (log10(1.42e9) = 9.152)
   2.7B -> 56.5%   (log10(2.69e9) = 9.430)
   Slope across 275M..1.4B: ~29.8 percentage points per decade of params.
   Extrapolation to 2.7B:   48.9 + 29.8 * (9.430 - 9.152) = 57.2% (Ai2's
   compute-adjusted trend line predicts 2.7B within 0.3 points).
   ```

## Nine-bundle evaluation parity (`ch239`–`ch241`)

Psionic pins all nine evaluation bundles from `scripts/eval/olmo_eval/suite.yaml`
as three-digest suites ([chapter 239](ch239-a-suite-is-three-digests.md))
with paired task-bootstrap noise floors ([chapter 240](ch240-how-far-a-metric-moves-by-itself.md))
and pass/fail/unverifiable verdicts ([chapter 241](ch241-gates-that-can-say-unverifiable.md)):

- **Core base (default):** `qa_likelihood`, `qa_generation`, `math`.
- **Code (sandboxed):** `code` (HumanEval, MBPP, MultiPL-E, BigCodeBench,
  DS-1000, LeetCode) and `code_fim`.
- **Long context (4K–128K, `max_model_len = 262,144`):** `ruler`, `helmet`,
  `helmet_cite`, and `state_bench_v2` (testing 2x extrapolation past 64K
  training length!).

Deliberately broken check: running `state_bench_v2` or `ruler` at 64K with
BF16 GDN recurrent state (instead of mandatory FP32) must trigger the
`narrow_ssm_state_refused` gate, and attempting to score a Stage 2 checkpoint
under Stage 3's prompt budget without declaring its `max_position_embeddings`
must record an explicit extrapolation tag in the evaluation receipt.

## Proposed Coax ownership and promotion gate

| Proposed owner | Responsibility |
| --- | --- |
| `psionic/lib/olmicro-mix.coax` | `#authority` Stage 2 pinned-prefix mixture and Stage 3 best-fit 64K document packer |
| `psionic/lib/olmicro-cp.coax` | Ulysses context-parallel sequence/head all-to-all exchange for 64K training |
| `psionic/lib/olmicro-eval-suite.coax` | Three-digest registry and verdict checker for the 9 Olmicro eval bundles vs. `olmicro-evaluations` |
| `psionic/examples/olmicro-stages.coax` | Bounded CPU example verifying Stage 2/3 step rounding, best-fit packing, and Stage 2 fingerprint refusal |

Promotion requires passing Stage 2 and Stage 3 training smoke and full 275M
runs in Psionic, verifying Psionic native inference reproduces Ai2's released
`allenai/olmicro-275m-base@main` and `2.7b-base@main` scores across
`qa_likelihood`, `qa_generation`, `math`, `ruler`, and `state_bench_v2`
within chapter 240's task-bootstrap noise floor, and recording full receipts.
