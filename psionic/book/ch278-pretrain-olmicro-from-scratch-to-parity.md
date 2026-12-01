# 278. Pretrain Olmicro from scratch to parity

> **Status: unimplemented — design draft.** This chapter specifies Stage 1
> from-scratch pretraining of Olmicro in Psionic over public Dolma 3 token
> shards (`https://olmo-data.org`), deterministic batch ordering, sanitized
> `SkipStepAdamW`, HSDP scaling, and seven-gate parity verification against
> Ai2's released checkpoints and early-loss logs. No Stage 1 Olmicro
> pretraining run has been executed in Psionic yet.

[Chapter 128](ch128-a-complete-pretraining-run.md) and
[chapters 134–135](ch135-fully-sharded-training.md) established Psionic's
pretraining, checkpoint-resume, and sharded-training architecture on tiny
decoders. Olmicro gives Psionic a real, fully open, multi-scale pretraining
target where **every ingredient of Stage 1 is public and reproducible**:

- **Exact corpus and order:** 950 `.npy` token files (`OLMo-mix-0925-official`,
  ~24 TB on `https://olmo-data.org`, ODC-BY 1.0), pinned in exact sequence
  by `pretrain.txt` so the global SHA-256 dataset fingerprint matches Ai2's
  `37e1ae62dccee1f0cb5c3e416572e6e48218a6c644580fa5034f575880e08c11`.
- **Exact seeds and schedule:** `init_seed = 12536`, `model.init_seed = 0`,
  `data_loader.seed = 34521`, sequence length `8,192`, `100x` Chinchilla
  budget (`2,000` tokens per non-embedding parameter: `422.5B` for 275M up
  to `5.069T` for 2.7B), 2,000-step linear warmup, cosine decay to `10%`,
  and a 2,000-step final linear decay.
- **Exact ground-truth reference trajectories:** Ai2's `testing` branch
  ships step-1 cross-entropy losses in `hero_runs.json` (`11.5987`–`11.7664`
  at init), 5,000-step early-loss CSVs for all five sizes, and step-0 plus
  every-1,000-step Olmo-core checkpoints with full optimizer and data state.

## World-size-independent data order

Psionic's Olmicro data loader reproduces Ai2's exact GPU-count-independent
batching contract (verified in `allenai/olmicro@testing:docs/verification.md`):

1. Hash `(filename, token_count)` of all 950 files in order; refuse to start
   or resume if the dataset fingerprint differs from the target Stage 1 hash.
2. Permute all 8,192-token instance indices once using `data_loader.seed = 34521`
   and slice the permutation into contiguous global batches of
   `global_batch_size` tokens (`2.62M` for 275M up to `8.39M` for 1.4B/2.7B).
3. Assign rank `r` of `W` data-parallel ranks a strided slice of each global
   batch, split into gradient-accumulation microbatches (`rank_microbatch_size`).
4. On resume, skip exactly `tokens_processed / global_batch_size` global
   batches. Changing `W` or microbatch size changes only floating-point
   reduction order (`~1e-4` loss difference), never which tokens enter a step.

## Worked calculation: fixing the `SkipStepAdamW` inf-window bug

All 15 Olmicro runs used `SkipStepAdamW` (`betas = (0.9, 0.95)`,
`weight_decay = 0.1` except `0.0` on `embeddings.weight`, `max_grad_norm = 1.0`,
`z_loss = 1e-5`): a step is skipped (consuming the batch and advancing LR
without updating weights) whenever loss or gradient norm exceeds
`mean + 6 * stddev` over the preceding `128` steps.

Upstream `docs/provenance.md` documents a subtle bug in `olmo-core 2.6.0`
that dropped **387 steps (`3.25B` tokens)** in Olmicro 2.7B pretraining
across three runs of 129 consecutive skips (steps `497,785`, `527,815`, and
`556,175`):

```text
Rolling window W of length 128 (finite norms around 0.80, stddev 0.05):
  Step k:     grad_norm = +inf -> skipped (exceeds threshold).
              BUG: olmo-core pushes +inf into W!
  Steps k+1 .. k+128:
              mean(W) = +inf, var(W) = NaN -> threshold = NaN.
              Every finite step (grad_norm = 0.78) fails the finiteness
              comparison and is skipped for 128 more steps until +inf
              ages out of W!
              Total wasted updates per single spike: 1 + 128 = 129 steps.
              At 8,388,608 tokens/step * 3 events = 3,246,391,296 tokens lost.

Psionic #authority fix (skip_step_admit):
  Step k:     !is_finite(loss) || !is_finite(grad_norm) -> skip update AND
              do NOT insert into W; increment non_finite_skips counter.
  Step k+1:   grad_norm = 0.78 <= mean(W) + 6 * stddev(W) = 1.10 -> APPLIED.
              Wasted updates: 1 (only the corrupt step), not 129.
```

Psionic keeps an explicit `strict_olmo_core_2_6_bug_compat` flag (default
`false`) so parity replay against Ai2's exact 2.7B trajectory can be audited
while every fresh Psionic pretraining run uses the sanitized `#authority`
window.

## The seven parity verification gates (V1–V7)

Mirroring `allenai/olmicro@testing:docs/verification.md`, Psionic validates
pretraining in seven escalating gates before launching multi-hundred-billion-token
runs:

| Gate | What Psionic checks | Acceptance bar |
| --- | --- | --- |
| **V1 config** | Generated `ExperimentConfig` vs. released `config.json` (all 5 sizes) | Zero hyperparameter, seed, or schedule drift |
| **V2 init** | Fresh `model.init_seed = 0` weights vs. released `stage1-step0000000` | Exact shape/norm distribution; deterministic tensors bit-exact |
| **V3 data** | Computed SHA-256 dataset fingerprint vs. released Stage 1 fingerprint | Exact 64-hex match on `OLMo-mix-0925-official` |
| **V4 forward loss** | Forward CE loss of released `stage1-step0001000` on rebuilt batch `1000` | Within `5e-4` of logged loss (neighboring batches differ by `> 5e-2`) |
| **V5/V6 train & resume** | 20–100 training steps from released `step0` and resumed `step1000` (with optimizer + data state) | Loss within `5e-4` of `early_loss/*.csv` at every step; LR exact; zero drift over 1,000 steps |
| **V7 export** | Convert Psionic checkpoint to HF `safetensors` + Olmo 3 `TokenizersBackend` | Top-1 agreement `>= 99.9%` vs. Psionic native; reloadable with `trust_remote_code=True` |
| **V8 from-scratch parity** | Full Stage 1 run of 275M (`422.5B` tokens), then 450M–2.7B on HSDP | Final validation perplexity and OlmoBaseEval within noise floor of Ai2's Stage 1 checkpoint |

## Proposed Coax ownership and promotion gate

| Proposed owner | Responsibility |
| --- | --- |
| `psionic/lib/olmicro-data.coax` | `.npy` shard reader, SHA-256 dataset fingerprint gate, seeded global permutation, and strided rank batching |
| `psionic/lib/olmicro-optim.coax` | `#authority` `SkipStepAdamW` with sanitized rolling window, embedding weight-decay override, and cosine+linear schedule |
| `psionic/lib/olmicro-pretrain.coax` | Stage 1 HSDP training loop, async checkpoint writer, Olmo-core/HF checkpoint interop, and V1–V7 verifier |
| `psionic/examples/olmicro-skipstep.coax` | Worked CPU example reproducing the 129-step inf-window bug vs. sanitized fix and dataset-fingerprint refusal |

Promotion requires passing `#authority` zero-survivor mutation on
`olmicro-optim.coax`, passing V1–V7 against real `allenai/olmicro-275m-base`
checkpoints on CUDA (and bounded step-parity on Metal), and recording a
complete measured Stage 1 275M run receipt with hardware, wall time,
tokens/s, skipped-step counts, and held-out validation perplexity.
