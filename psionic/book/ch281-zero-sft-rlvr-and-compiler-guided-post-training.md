# 281. Zero-SFT RLVR and compiler-guided post-training

> **Status: unimplemented — design draft.** This chapter specifies on-policy
> reinforcement learning with verifiable rewards (RLVR) directly on Olmicro
> base models—first reproducing Ai2's 400-step zero-SFT MATH-500 and AIME
> 2026 jump, then training Coax compiler-verified coding and tool-use
> specialists using chapters 136, 139, 242 and 247. No Olmicro RLVR run has
> been executed in Psionic yet.

One of Ai2's most actionable findings on Olmicro is that **small hybrid base
models respond strongly to pure reinforcement learning without supervised
fine-tuning**. Across all five Olmicro sizes, Ai2 reports that just **400
steps of RL without SFT** doubled MATH-500 accuracy (275M: ~`3.1% -> 9.3%`,
450M: ~`9.1% -> 16.8%`, 810M: ~`10.5% -> 23.2%`, 1.4B: ~`23.5% -> 45.5%`,
2.7B: `37.4% -> 77.3%`) and lifted Olmicro 2.7B on held-out **AIME 2026**
from `1.5%` to `14.5%`.

Because Olmicro ships base models only (no chat template, no SFT, no tool
training), RLVR in Psionic serves two goals at once:
1. **Parity check:** Reproduce Ai2's 400-step zero-SFT math RL curve on
   275M through 2.7B in Psionic using [chapter 139](ch139-learn-from-rollouts.md)'s
   group-relative on-policy trainer and [chapter 242](ch242-environments-with-checkers.md)'s
   deterministic verifier environments.
2. **OpenAgents capability leap:** Train small, Apache-2.0, 64K-context
   Olmicro models directly against **verifiable engineering checkers**—`coax
   check`, `coax test`, `coax mutate`, `gBench` harnesses, and structured
   JSON/tool-schema validators—comparing pure zero-SFT RLVR against minimal
   cold-start SFT ([chapter 136](ch136-supervised-conversations-and-tools.md))
   followed by RLVR.

## Group-relative RLVR over hybrid GDN rollouts

Each RLVR step samples `G` complete trajectories `{y_1, ..., y_G}` per
prompt `x` from the current policy `pi_theta` (with mandatory FP32 GDN
recurrent state during rollout generation!), grades every rollout with a
deterministic checker `r_i in {0, 1}` (or bounded shaped score with explicit
anti-hacking caps), computes group-normalized advantages, and updates
`theta` with a KL penalty against the frozen base reference `pi_ref`:

```text
mean_r = (1 / G) * sum_i r_i
std_r  = sqrt((1 / G) * sum_i (r_i - mean_r)^2 + eps)
A_i    = (r_i - mean_r) / std_r
L_step = -(1 / G) * sum_i [ min(rho_i * A_i, clip(rho_i, 1-e, 1+e) * A_i)
                            - beta_kl * KL(pi_theta || pi_ref) ]
```

Because Olmicro's 64K context memory is only `0.51–1.55 GiB`, a single GPU
or unified-memory Mac can roll out long reasoning chains (`G = 8..16`
parallel branches sharing a single prefilled prompt's KV + GDN state fork,
reusing `dl_scan_state` from [`psionic/lib/device/layer.coax`](../lib/device/layer.coax)!)
without choking on KV cache pressure.

## Worked calculation: group-relative advantages and zero-variance skip

Take `G = 4` rollouts on one Coax compiler task with binary checker rewards
`r = [1, 0, 1, 0]` (`coax test` passed on rollouts 0 and 2, failed on 1 and
3), `eps = 0`, importance ratios `rho = [1.0, 1.0, 1.0, 1.0]` (first
on-policy epoch), `beta_kl = 0.01`, and per-rollout KL estimates
`kl = [0.2, 0.2, 0.2, 0.2]`:

```text
mean_r = (1 + 0 + 1 + 0) / 4 = 0.5
var_r  = ((0.5)^2 + (-0.5)^2 + (0.5)^2 + (-0.5)^2) / 4 = 0.25
std_r  = 0.5
A      = [+1.0, -1.0, +1.0, -1.0]
```

Now trace a **degenerate group** where all four rollouts fail (`r = [0, 0, 0, 0]`)
or all four succeed (`r = [1, 1, 1, 1]`): `mean_r` equals every `r_i`, so
`A = [0, 0, 0, 0]`. That prompt contributes zero policy gradient and only
KL-penalty compute—so Psionic's dynamic rollout filter drops zero-variance
groups before backward (and logs the pass@G histogram every step to monitor
capability emergence without reward hacking).

## Verifiable checkers and anti-contamination discipline (`ch242`, `ch247`)

Every RLVR environment must satisfy [chapter 242](ch242-environments-with-checkers.md)'s
three-way admission gate before training starts:
1. **Empty output fails:** An empty or whitespace completion scores `0`.
2. **Known reference passes:** The frozen reference answer scores `1`.
3. **Near-miss fails:** A deliberately broken answer (wrong sign in math,
   missing `#assert` or surviving mutant in Coax) scores `0`.

Every prompt and task family is registered in [chapter 247](ch247-outcomes-become-training-rows.md)'s
exposure ledger: held-out sets (`MATH-500`, `AIME 2026`, held-out Coax
compiler tasks, held-out `gBench` repos) are locked read-once partitions.
Any training shard sharing a problem digest or n-gram fingerprint with a
held-out set refuses admission with `eval_leakage`.

## Deliberately broken cases and failure traps

- **Reward hacking via format/length Gaming:** A checker that grants partial
  credit for outputting `\boxed{}` or compiling an empty file must fail the
  near-miss admission test before step 1.
- **Unchecked BF16 rollout mismatch:** Rolling out trajectories with BF16
  GDN state while computing log-prob ratios in FP32 creates hidden
  off-policy importance-ratio drift (`rho != 1.0` even at step 0 on-policy).
  Psionic enforces FP32 GDN state in both rollout and log-prob passes and
  asserts `max |log_pi_rollout - log_pi_train| < 1e-3` on every step.
- **SFT vs. zero-SFT chat template leak:** Zero-SFT parity runs use raw
  base-model prompt formatting with zero chat tokens; SFT+RLVR runs pin an
  explicit chat/tool template digest and record it separately so the two
  regimes are never conflated.

## Proposed Coax ownership and promotion gate

| Proposed owner | Responsibility |
| --- | --- |
| `psionic/lib/olmicro-rlvr.coax` | `#authority` group-relative advantage, KL-regularized PPO/GRPO loss, zero-variance filter, and rollout-vs-train logprob drift gate |
| `psionic/lib/olmicro-checkers.coax` | Math symbolic/boxed verifier and Coax (`check`/`test`/`mutate`) sandboxed environment adapters (`ch242`) |
| `psionic/examples/olmicro-rlvr.coax` | Worked CPU 4-rollout group-advantage, zero-variance skip, near-miss checker rejection, and exposure-leak refusal example |

Promotion requires: (1) checked CPU example and zero-survivor `#authority`
mutation on `olmicro-rlvr.coax`, (2) reproducing Ai2's 400-step zero-SFT
MATH-500 doubling on `allenai/olmicro-275m-base@main` (and `2.7b-base@main`
on MATH-500 + held-out AIME 2026) with logged KL, response-length, and
pass@1 curves, and (3) a verified Coax compiler-guided RLVR run showing a
statistically significant gain above [chapter 240](ch240-how-far-a-metric-moves-by-itself.md)'s
noise floor on held-out Coax tasks without regressing base language modeling.
