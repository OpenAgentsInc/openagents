# Q4C1 Programmable MoE Cartridges, `dropped_route_mass`, & `probe_0p5` Feasibility Gate

Status: Active (`OpenAgentsInc/psionic#1310`, `OpenAgentsInc/psionic#1311`, `OpenAgentsInc/openagents#15091`)

## 1. Architectural Boundary (`Zealot-96M ZCT1` vs. `Q4C1 6B`)

- **Production System-1 harness reflexes stay 100% on `Zealot-96M ZCT1` (`95 MB` trunk, `~2 MB` orthogonal `Null(U_benign)` cartridges, `~2.03 ms` Metal 4 across superposed heads).** Never replace `Zealot-96M` with Qwen4 `Micro-Jev` (`15–20x` slower, `15.4 GB` backbone + PLE, non-superposable).
- **`Q4C1` (`openagents.psionic.q4c1-cartridge.v1`)** unlocks two distinct capabilities on top of `Qwen4-35B-A3B` (`PQ4A`):
  1. **`16 GB` Local Zeratul Tier (`~2.4 GB` `12.5%` `6B` specialists):** Keeps the untouched `40L` Qwen4 backbone (`2.584 GB`), router gates, 4-lane HyperConnections, pristine `ffn_down_shexp` (+ non-destructive additive BF16 `shared_down_delta`), and SSD-mmap 4-bit 3-gram PLE (`0 MB` GPU VRAM), packing surviving expert channels into `16`-channel CSR tiles (`pad_ratio <= 1.08x`, `density_gu = density_dn = 1.0`) hot-swappable in `< 1.0 s` via `POST /v1/qwen4/cartridge/mount`.
  2. **Zero-FLOP Empty-Shelf Escalation (`dropped_route_mass`):** Under `nofallback` routing, `psionic-qwen4-serve` accumulates the exact top-8 routing probability assigned to zero-width experts (`prefill_mean`, `prefill_p95`, `early_think_mean`, `max_layer`) at `0` extra FLOPs. When an out-of-domain prompt hits pruned experts (or triggers `stop_reason === "repeat_loop"` / `"empty_shelf"`), Zeratul aborts local `6B` generation immediately and escalates to full `35B` Pylon or OpenAgents Cloud (`https://openagents.com/api/v1`).

## 2. 6-Second Zero-SGD `probe_0p5` Pre-TPU Feasibility Workflow

Before spending Ironwood TPU7x hours training a new `Zealot-96M ZCT1` head, screen candidate binary decision tasks in `~6 seconds` from `>= 20` balanced `(prompt, label)` examples:

1. Carve a `0.5%` (`~656` ch/layer, `adaptive_pow` `power=0.75, floor=0`, `scale_comp=false`) diagnostic cartridge with `psionic-qwen4-carve --mode probe_0p5` using the depth-ramped `decision` law ($w_{\text{dec}}(l) = 0.25 + 0.65 \cdot l / 39$).
2. Evaluate `<think>\n</think>\n` choice logit differences on the balanced calibration set and pass them to `evaluateZeroSgdProbe0p5Feasibility` (`apps/psionic-code/src/systemone/replayOptimizer.ts`):
   - Computes closed-form balanced-donor bias centering: `donorBias = mean(logitDiff)`.
   - **`AUROC >= 0.90` & `Brier <= 0.25` (`separable_zealot_zct1`):** Single-pass representation already linearly separates the task — proceed with `Zealot-96M ZCT1` distillation.
   - **`0.65 <= AUROC < 0.90` (`borderline_dragoon`):** Route to `Dragoon-300M` mid-tier verifier/compactor.
   - **`AUROC < 0.65` (`non_separable_escalate_pq4a`):** Multi-hop reasoning required (e.g. `jev_bug`) — keep on reasoning `PQ4A` rather than forcing into a single-pass `96M` classifier.

## 3. Post-`Null(U_benign)` Balanced-Donor Bias Calibration Check

Projecting a trained `ZCT1` adapter into `Null(U_benign)` in FP64 eliminates benign-trunk interference (`<= 1e-7`), but removing benign subspace components can shift the mean logit offset on balanced positive/negative inputs (the root cause of Wave-1 `Zealot-Verify` `p = 0.026–0.043` threshold drift).

Always run `auditPostNullspaceBiasCalibration` immediately after FP64 `Null(U_benign)` projection:
- Evaluates `donorBias = mean(postProjectionLogits)` on a balanced calibration split.
- Flags `recalibrationRequired = true` whenever `|donorBias| > 0.15` and centering `z - donorBias` strictly lowers Brier score, restoring calibrated `0.5` decision thresholds in closed form with zero extra gradient steps.

## 4. Non-Negotiable Anti-LARP Eval Gates

1. **6-Word Content N-Gram Disjointness Across Prompts AND Teacher Responses:** Both `StackQuarantineGate` (`auditPromptAndResponseSixGramDisjointness`) and `/rsi` (`auditDonorEvalSixGramDisjointness`) scan **both** donor prompts **and** teacher response bodies against held-out eval prompts and reference solutions (`0` leaks permitted), alongside strict Ch. 247 blindness (`0` `tb2_vault10_holdout`, `tb41_confirm`, or `tb41_vault` tokens).
2. **Strict `stop_reason === "eos"` + Token-ID `</think>` (`248069`):** `verifyStrictQwen4EvalCompletion` (`apps/psionic-code/src/runtime/qwen4WireNormalizer.ts`) rejects `"max_tokens"`, `"length"`, `"repeat_loop"`, `"empty_shelf"`, and any text-only `.split("</think>")` completion whose `</think>` boundary was not authenticated by token ID `248069`.
