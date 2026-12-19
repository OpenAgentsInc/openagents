# Psionic Roofline Equations, `PLAN.md` Templates & 4-Level Lossless Kernel Gate

Progressive-disclosure companion to [`../SKILL.md`](../SKILL.md) (`SYB-01`–`SYB-10`, `OpenAgentsInc/openagents#14882`).

---

## 1. Closed-Form Hybrid MoE + GDN Roofline Equations (`SYB-01` / `psionic#1282`)

Always plug in **measured** `psionic-qwen4-serve --probe-roofline --json` bandwidth ($\text{BW}_{\text{copy}}$, `1 GiB` device-to-device copy) and **sustained `8192^3` GEMM throughput** ($\text{FLOPS}_{8\text{K}}$), never vendor peak specs or `params * bits` approximations:

1. **Speculative / Concurrent Verify Bytes (`k` draft tokens, `N` active streams):**
   $$\text{verify\_bytes}(k, N) = B_{\text{dense}} + B_{\text{lm\_head}} + B_{\text{experts}} \cdot \left(1 - \left(1 - \frac{\text{top\_k}}{E}\right)^{(k+1)N}\right) + N \cdot \left(B_{\text{kv/tok}} \cdot \text{ctx} + 2 B_{\text{gdn\_state}}\right)$$
   Total step traffic adds drafter traffic $N \cdot B_{\text{draft}}(k)$ (`0` when `dl_choose` selects $k = 0$).
2. **Practical Decode Ceilings (`c1` & `cN`):**
   $$\text{ceiling\_decode}(k, N) = \frac{a(k) \cdot N \cdot \text{BW}_{\text{copy}}}{\text{verify\_bytes}(k, N) + N \cdot B_{\text{draft}}(k)}$$
   where $a(k) \in [1, k+1]$ is expected accepted tokens per verify pass.
3. **Practical Cold Prefill Ceiling (`L` prompt tokens):**
   $$\text{ceiling\_prefill}(L) = \frac{0.5 \cdot \text{FLOPS}_{8\text{K}}}{\text{FLOPs}_{\text{linear/tok}} + \text{FLOPs}_{\text{QSA}}(L) + \text{FLOPs}_{\text{GDN-WY64}}}$$

---

## 2. Canonical `PLAN.md` Negative-Result & 3-Strike `STATUS` Schema

`rsiMode.ts` (`targetKind: "psionic_inference"`) maintains two machine- and agent-auditable sections inside `PLAN.md`:

```markdown
## STATUS

- **Phase:** `plateau_bottleneck_review` (triggered automatically at `plateauStreak >= 3`)
- **Active Lever:** `L-C_repo_code_harness`
- **Champion vs Ceiling:** `91.40 tok/s` (`41.9%` of `218.01 tok/s` `c1` practical ceiling)
- **Bottleneck Attribution Required Before Tier 6 Kernel Surgery:**
  1. Memory-bus weight read % (`verify_bytes + draft_bytes` vs `BW_copy`)
  2. Compute / GEMM pipe % (`M = (k+1)*N` expert & LM-head tiles)
  3. Dispatch, graph/ICB break, or CPU-sync overhead %
  4. Speculative verify byte amplification (`a(k)` vs active-expert union)

## Negative-Result Ledger (Permanent — Never Re-Run Without a New Physical Hypothesis)

| Exp | Shift | Lever | Verdict | `ctl_pre` / `cand` / `ctl_post` (`tok/s`) | Failure / Regression Reason | Falsified Hypothesis |
| --- | --- | --- | --- | --- | --- | --- |
| `exp-002` | 1 | `L-C` | `rolled_back` (`below_controls`) | `84.10 / 84.35 / 84.60` | Monotonic thermal drift (`cand <= ctl_post`) | Fusing RMSNorm + residual epilogue under active Single-ICB capture |
```

---

## 3. 4-Level Lossless Kernel Gate Checklist (Tier 6 Coax Kernels)

Before promoting any edit under `vendor/psionic/psionic/lib/*/kernels*.coax` or `platform/*-{metal,cuda,tpu}.*`:

1. **Level 1 — Bit-Identical Weights:**
   Confirm `SHA-256` / tensor byte digests of loaded dense, MoE expert, GDN, and `TargetLmHead` buffers match baseline bit-for-bit.
2. **Level 2 — Per-Layer `fp64` Reference Across Every Served Row Count `M`:**
   Test `M in {1, 2, 3, 4, 5, 6, 7, 8, 16, 32, 64}` against an `fp64` reference reduction. Multi-row speculative verify (`M=2..8`) and chunked prefill (`M=16, 32, 64`) exercise distinct warp/simdgroup tile boundaries and register budgets from `M=1`.
3. **Level 3 — Captured Graph / Single-ICB Replay vs. Eager Execution:**
   Run >= 32 consecutive steps comparing eager dispatch against Metal 4 Single-ICB / Megagraph, CUDA Graph, or PJRT donated-buffer execution across slot resets and `(N, ctx)` transitions (`0` stale-pointer or scratch-aliasing drift).
4. **Level 4 — Full-Model KL, First-Divergence Logit Audit, `#authority` Mutants & `P1`–`P8`:**
   - Compare greedy trajectories on the fixed coding/tool panel; at the first token index $t^*$ where greedy IDs differ, inspect `logit[top1] - logit[top2]`: `< 0.02 nat` ties from benign FMA reassociation are acceptable only when mean full-sequence $\text{KL}(p_{\text{ref}} \parallel p_{\text{cand}}) \le 10^{-4}\text{ nat}$, whereas larger gaps indicate a real indexing/fence bug.
   - Run `./vendor/coax/coax/bin/coax mutate FILE --changed origin/main --jobs 4` (`0` surviving mutants).
   - Pass full `P1`–`P8` qualification (`P7` `50%` & `85%` exact 3-needle passkeys + `P8` concurrent `N x ctx` soak) and `SYB-10` clean-pin rebuild interleaved A/B parity (`<= 3.0%` secondary regression ceiling).
