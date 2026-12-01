# 283. Exact compiled cores and weight-space surgery on Olmicro

> **Status: unimplemented — design draft.** This chapter combines Olmicro's
> 1,707-checkpoint training trajectory with Psionic's exact compiled weight
> executors (Part XXIII, chapters 226–238), causal activation patching
> (chapter 119), and immutable weight-space editing (Part XXV, chapters
> 253–255). No Olmicro mechanistic probe, weight edit, or grafted exact-core
> model has been executed yet.

Most open-weight models give you only a single final checkpoint, forcing
interpretability and weight-space engineering to reverse-engineer finished
weights in the dark. Olmicro gives you **1,707 checkpoints across five sizes
and three stages**, complete with step-0 initializations and exact Stage 1
batch order. That unlocks two experiments that tie Part XXIX directly back
into Psionic's core thesis ([Part XXIII](ch226-a-machine-whose-state-is-a-trace.md)
and [Part XXV](ch253-read-and-repair-a-models-weights.md)).

## 1. Emergence tracking and reversible weight surgery across 1,707 checkpoints

Using [chapter 119](ch119-change-an-activation-change-the-answer.md)'s
causal activation patching and [chapter 255](ch255-edit-an-original-language-model.md)'s
immutable BF16/F32 named-tensor edit windows (with SHA-256 base binding and
exact rollback), we can inspect how hybrid Gated DeltaNet + NoPE circuits
actually form during training:

- **Negative-eigenvalue head emergence:** Track `beta = 2 * sigmoid(b)`
  distributions per layer and head from `stage1-step0000000` through
  `stage3-final`. Identify which GDN heads learn `beta > 1` (flipping state
  signs for parity, bracket depth, and finite-state tracking on
  `state_bench_v2`) and test causal necessity by clamping those heads to
  `beta <= 1` via reversible named-tensor patches.
- **NoPE retrieval vs. GDN compression division of labor:** Capture residual
  and attention activations at the 20% full-attention layers (`4, 9, 14, ...`)
  and measure how strongly needle-in-a-haystack recall (RULER / HELMET)
  depends on those sparse NoPE layers versus GDN recurrent states.
- **Targeted weight repair (`ch253`, `ch255`):** Apply immutable, reversed-on-failure
  patches to readout or gate tensors against paired control patches (random
  direction, prompt baseline, held-out retention tasks) before admitting any
  edit.

## 2. Grafting frozen compiled exact cores onto an Olmicro trunk (`ch236`–`ch237`)

[Chapter 235](ch235-can-gradient-descent-learn-exact-execution.md) showed
that gradient descent alone fails to generalize exact execution to held-out
program families, while [chapter 236](ch236-a-frozen-exact-core-with-a-learned-interface.md)
and [chapter 237](ch237-composable-weight-modules.md) proved that a **frozen,
digest-pinned compiled exact core** behind a learned interface generalizes
exactly to 8x training length under [chapter 234](ch234-exact-replay-as-a-verification-class.md)'s
exact replay verification class (`H2_ROUTING_ONLY`).

Olmicro 275M–1.4B is small and fast enough to serve as a **real language
model trunk** coupled to frozen compiled exact modules:

1. **Pin and freeze exact weight modules (`ch237`):** Admit one or more
   compiled arithmetic, stack-VM, or state-machine blocks (`ch229`, `ch231`)
   by their shape and weight-bit SHA-256 digest (`module_label = exact`).
2. **Insert a range-checked glue seam:** Attach a small learned interface
   projection (adapter / router) reading from Olmicro's hidden stream into
   the frozen core's fixed interface slots, with explicit input-range fencing
   (`abs(x) <= 2^26` in binary64 / `2^24` in binary32, per
   [chapter 228](ch228-arithmetic-and-branches-from-relu.md)).
3. **Train ONLY the interface and routing weights (`H2_ROUTING_ONLY`):**
   Keep every weight inside the compiled core frozen (`grad_mask = 0`),
   updating only the interface adapter (or LoRA adapters on Olmicro's trunk)
   via supervised traces or RLVR (`ch281`), and verify every routed
   computation with [chapter 234](ch234-exact-replay-as-a-verification-class.md)'s
   exact replay verifier.

## Worked calculation: negative-eigenvalue clamping & exact-core range gate

1. **Clamping a single state-tracking GDN head from `beta = 1.90` to
   `beta = 1.00` over 3 alternating parity flips (`k = 1`, `v = 0`, `S_0 = +1`,
   `decay = 1`):**
   ```text
   Unpatched (allow_neg_eigval, beta = 1.90, transition factor 1 - beta = -0.90):
     t = 1: S_1 = -0.900   (odd parity  -> negative sign)
     t = 2: S_2 = +0.810   (even parity -> positive sign)
     t = 3: S_3 = -0.729   (odd parity  -> negative sign)

   Patched (clamped beta = 1.00, transition factor 1 - beta = 0.00):
     t = 1: S_1 =  0.000
     t = 2: S_2 =  0.000   (parity bit permanently erased at t = 1!)
     t = 3: S_3 =  0.000
   ```
   Measuring accuracy drop on a parity probe when clamping only the top-`k`
   `beta > 1` heads—versus clamping `k` random `beta <= 1` control heads—gives
   a clean causal localization across checkpoints.
2. **Exact-core range fence before seam dispatch:**
   - Operand pair `(12,345, 678)` -> product `8,369,910 < 2^24 (16,777,216)`
     -> admitted to binary32 compiled core -> exact replay verdict `exact`.
   - Operand pair `(100,000, 100,000)` -> product `10^10 > 2^24` -> refused at
     the range-checked seam with `core_range_exceeded` (routed to binary64
     core or external verifier rather than returning a silently rounded wrong
     integer).

## Deliberately broken cases and refusal rules

- **Unfrozen core tamper check:** If any optimizer step modifies a single
  bit of a frozen compiled exact core's digest, the training step fails
  atomically with `frozen_core_digest_changed` and rolls back.
- **Unbound weight edit:** Attempting to apply a weight patch from
  `stage1-step0100000` onto `stage3-final` fails with `base_digest_mismatch`
  (reusing [chapter 253](ch253-read-and-repair-a-models-weights.md)'s
  SHA-256 base binding).
- **Missing control patch:** Any causal-emergence claim without random-head
  control patches and held-out retention tasks is rejected as `unverifiable`.

## Proposed Coax ownership and promotion gate

| Proposed owner | Responsibility |
| --- | --- |
| `psionic/lib/olmicro-probe.coax` | Bounded activation/beta-histogram capture and checkpoint-trajectory emergence analyzer |
| `psionic/lib/olmicro-exact-seam.coax` | `#authority` frozen exact-core digest guard, range-checked glue seam, and `H2_ROUTING_ONLY` gradient mask |
| `psionic/examples/olmicro-surgery.coax` | Bounded CPU example checking parity-head clamping, base-digest refusal, and frozen-core tamper detection |

Promotion requires passing the bounded CPU surgery and exact-seam checks,
publishing a real beta-emergence and causal-clamping trace across sampled
checkpoints of `allenai/olmicro-275m-base`, and verifying a grafted
tiny-Olmicro + frozen exact arithmetic core passing [chapter 234](ch234-exact-replay-as-a-verification-class.md)
exact replay on held-out inputs with zero bit drift in the frozen core.
