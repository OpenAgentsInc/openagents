# SHRINCS+ (`shrincspl-us`): First-Principles Cryptography, Theoretical Minimums, and Process Overhaul

**Date:** 2026-12-05
**Status:** Canonical Research Monograph & Engineering Postmortem
**Scope:** Yukon `eigenlabs/shrincspl-us/full` (`https://github.com/Layr-Labs/shrincs.golf`) — Lean 4 kernel-certified stateless hash-based signatures on RV64IM

---

## Executive Summary

Incremental 1-byte hillclimbing on inherited candidate directories (`R2a`, `Bgs4/Ext2899`) failed for structural reasons:
1. **Cryptographic signature size in the Random Oracle Model is governed by discrete topological step functions, not local parameter tweaks.** Across `46` accepted promotions from `5,195 B` down to `2,871 B` (`de9b703`), eight architectural jumps accounted for over `98%` of the `2,324`-byte reduction, repeatedly wiping out dozens of `-1 B` and RV64IM `A`-golf commits overnight.
2. **Why live `#1` (`F5_2871`, `de9b703` by `notnout`, `S = 2,871 B`) crushed the `Bgs4` pack:** `F5_2871` threw out the `2,830`-file `Bgs4` butterfly monolith (which caused our `2,883 B` Yukon run `47580032413` to OOM inside the verifier's `2 CPU / 24 GiB RAM / 0 Swap` cgroup) and built a clean `118`-file architecture introducing **Guardless Sparse De Bruijn BGS-CC (`55` BGS nodes vs `Bgs4`'s `58` = `-48.1 B`)** plus **One-Pass WOTS+C Sibling Digest Carry (`51` bits = `-6.4 B`)**. Remarkably, `F5_2871` **gave back `+44.5 B`** on a suboptimal Hypertree (`86` WOTS chains vs `84`, missing `H_MSG` gate carry, coarse `M = 5` node alphabet, power-of-2 `N_3 = 256` leaving `10%` of `BUDGET_KEYGEN` idle) and *still* took `#1` by `-10 B` (`-17 B` ahead of our `2,888 B`).
3. **Exact Theoretical Minimums & Constructive Leap Roadmap:** Solving the exact coupled 3-wall optimization (`BUDGET_KEYGEN = 395,263`, `BUDGET_SIGN = 3,744,996` at $\lambda = 16$ MGF, and universal `VERIFY_COMPS <= floor(4121 * S / 5024)`) from first principles establishes:
   - **Attack-matched per-node entropy floors:** `>= 127.000` bits for paired Merkle nodes (`NodeM`) and `>= 128.000` bits for unary-stepped chain nodes (`NodeC`, matched by an explicit 1-query Guess-or-Collide ROM attack).
   - **Exact WOTS+C carry conservation:** Under exact constant-sum unranking ($P_l = g_l$), grinding bits $+g_l$ (counter) and $-g_l$ (carried sibling bits) **cancel identically**, so every `-1` WOTS chain saves a full `~16.00 B` up to the coupled MGF and `0.82026 * S` verification walls.
   - **Fixed-BGS floor (`55` BGS nodes):** **`2,844 B` (`-27 B` below `#1`)** via exact DP unranking, `N = [512, 512, 1024, 418]`, `16.6b` `H_MSG` carry, and near-127b odd-modulus nodes.
   - **Shorter Guardless De Bruijn (`50` BGS nodes, `10` rounds):** **`~2,808 B` (`-63 B` below `#1`)** inside the same clean ~120-file DP certificate architecture.
   - **Octopus-Coalesced Chain Graph (`38–42` FTS nodes):** **`~2,660–2,764 B` (`-107` to `-211 B` below `#1`)**, coalescing upper Merkle siblings across multi-target chain walks while freeing verification compressions to unlock fewer HT WOTS chains.
   - **Universal ROM Lower Bound:** **`~2,320–2,420 B`** (`>= 142–145` total nodes) across *any* stateless ROM scheme satisfying the four kernel theorems of `ShrincsGolf`.

---

## Contents

| Document | Focus |
| --- | --- |
| [theoretical-minimum-2333-bytes.md](theoretical-minimum-2333-bytes.md) | **Why the Theoretical Minimum Is `2,333 B` (and Stateful SHRINCS Is `548 B`):** Complete derivation of the `2,333 B` (`18,662`-bit) stateless ROM poset/Cramér lower bound, `< 2,000 B` and non-ROM impossibility proofs, the `+272 B` Active-Wipeout & Twin-Collision causal Merkle-routing floor (`~2,605 B`), why flat Octopus (`PORS+FP`) regresses to `~3,920 B`, and stateful (`548 B` / `~680 B` hybrid) vs. stateless (`shrincspl-us`) reconciliation |
| [first-principles-and-theoretical-minimums.md](first-principles-and-theoretical-minimums.md) | **First-Principles Mathematical Theory & Exact Lower Bounds:** Formal `ShrincsGolf` constraints, **Theorems 1–5** (attack-matched `128b`/`127b` node floors, WOTS+C carry cancellation identity, $\lambda=16$ MGF singularity at $g = 18.365\text{ b}$, $d=4$ Hypertree horizon elasticity, `SaltCharge` gate-rate invariance), and the verified **Part A / Part B Coupled 3-Wall Pareto Frontier (`2,871 B -> 2,844 B -> 2,808 B -> 2,660 B -> ~2,350 B` floor)** |
| [leaderboard-genealogy-and-f5-2871-dissection.md](leaderboard-genealogy-and-f5-2871-dissection.md) | **Empirical Competition Genealogy & Deep `#1` Audit:** Complete milestone table (`5,195 B -> 2,871 B`), exact bit-by-bit reconciliation of `Bgs4` (`2,881 B`) vs `F5_2871` (`2,871 B`) showing `-54.5 B` won and `+44.5 B` given back, and dissection of Sparse De Bruijn `ALL11_1G_L3`, Fermat-5 `baseUnit` accounting, `DigitsCarry`, `SaltLedger`, and OOM-safe `upto_next` certificates |
| [postmortem-and-process-overhaul.md](postmortem-and-process-overhaul.md) | **Unvarnished Postmortem & New Operating Protocol:** Five root causes of our defeat (2,830-file `Bgs4` parasitism, `A`-golf distraction, `2 CPU / 24 GiB / 0 Swap` cgroup OOM in Run `47580032413`, proof-before-model inversion, reactive `-2 B` chasing) and five hard engineering rules (`>= 30–50 B` minimum jump gate, `<= 150`-file clean modular proof repo, Stage-1 C/RV64IM oracle before Lean, mandatory `systemd-run MemoryMax=24G` comparator gate, decoupled parallel subagent fan-out) |
| [cleanroom-agent-delegation.md](cleanroom-agent-delegation.md) | **Cleanroom Autonomous Agent Blueprint & Ready-to-Paste Delegation Prompt:** Blank-slate 5-part cleanroom architecture (`F_3 = 257` zero-mid-bit `NodeC` alphabet, chain-coded `uPath` + zero-mid-guard De Bruijn -> Octopus-Coalesced Chain Graph, exact $P_l = g_l$ DP unranking + truncated non-power-of-2 XMSS, precomputed top-tree `H_MSG` carry, `~100`-file decoupled proof/RV64IM layout) and complete multi-generation `/goal` prompt to take and hold `#1` |

---

## Summary Comparison of Regimes

| Regime | FTS / Message-Binding Layer | Hypertree + WOTS+C Layer | Node Alphabet | Signature `S` | Gain vs `#1` (`2,871 B`) |
| --- | --- | --- | --- | ---: | ---: |
| **SLH-DSA Reference** | FORS `(k=9, a=16)` (`153` binary nodes) | `d=5, h=40, w=64` (`~160` nodes) | `128.0b` raw | `5,024 B` | `+2,153 B` |
| **`Bgs4` (`9c3a123` / `3c41b60`)** | 9-round guarded `9L5` Butterfly (`58` nodes) | `N=[512,512,1024,418]`, `L=84`, `P=0`, `16b` gate carry | `69 * 2^121` (`128.11b` / `127.11b`) | `2,881 B` | `+10 B` |
| **Live `#1` `F5_2871` (`de9b703`)** | 12-round Guardless/1-Guard Sparse De Bruijn (`55` nodes) | `N=[1024,1024,512,256]`, `L=86`, base-$w$ `P=51b`, `0b` gate carry | Fermat-5 (`128.32b` / `127.32b`) | **`2,871 B`** | **`0 B`** |
| **Fixed-BGS Optimal (`Part A3`)** | Same `55`-node Sparse De Bruijn + `16.6b` `H_MSG` carry | `N=[512,512,1024,418]`, `L=85`, exact DP unrank $P_l=g_l$ | Odd-modulus (`128.02b` / `127.02b`) | **`2,844 B`** | **`-27 B`** |
| **10-Round Zero-Mid-Guard De Bruijn (`Part B2`)** | `9` guardless + `1` terminal round (`50` nodes, wider chain caps) | `N=[512,512,1024,418]`, `L=85`, exact DP unrank $P_l=g_l$ | Odd-modulus (`128.02b` / `127.02b`) | **`~2,808 B`** | **`-63 B`** |
| **Octopus-Coalesced Chain Graph (`Part B3–B4`)** | Multi-walk shared Merkle DAG with constant-sum leaf/lower chains (`38–42` nodes) | `d=4` exact-unranked HT (`L=84–90` balanced to `V_max(S)`) | Odd-modulus (`128.02b` / `127.02b`) | **`~2,660–2,764 B`** | **`-107 to -211 B`** |
| **Universal ROM Floor** | Information-theoretic `Poisson(mu)` antichain minimum (`>= 28–31` nodes) | Coupled `Keygen + Sign MGF + Verify(S)` minimum (`>= 113` nodes) | Attack-matched `128.0b` / `127.0b` | **`~2,320–2,420 B`** | *(Unbreakable lower bound)* |
