# Brutal Postmortem: Why `#1` Crushed Us and How We Overhaul Our Process

**Date:** 2026-12-05
**Benchmark:** `eigenlabs/shrincspl-us/full` (`AtlantisPleb`)
**Companion documents:** [README.md](README.md) · [first-principles-and-theoretical-minimums.md](first-principles-and-theoretical-minimums.md) · [leaderboard-genealogy-and-f5-2871-dissection.md](leaderboard-genealogy-and-f5-2871-dissection.md)

This document answers two blunt questions without excuses:
1. **Why did `de9b703` (`F5_2871`, `2,871 B`) beat the fuck out of us (`2,888 B` live, failed `2,883 B` run, aborted `2,873 B` branch)?**
2. **How do we permanently change both our mathematical approach and our engineering/verification process so we never do incremental waddling again?**

---

## 1. Unvarnished Failure Postmortem

Over the Dec 4–5 window, our best promoted score stalled at `S = 2,888 B, A = 18,860 B` (`9dff3b9`), our `S = 2,883 B` submission crashed with `Failed` in Yukon Benchmark Run `47580032413`, and our subsequent `S = 2,873 B` attempt on `Bgs4` was rendered DOA before completion when `de9b703` landed at `S = 2,871 B`.

Five compounding mistakes caused that outcome.

### Failure 1: Local-Minimum Parasitism ("1-Byte Waddling" on Foreign Scaffolding)

Instead of deriving the global Coupled Resource Optimization equations from `ShrincsGolf/Statements.lean` and designing our own clean architecture, we repeatedly forked the latest `origin/master` monolith (`R2a` -> `Bgs4/Ext2899` at `2,898 B` -> `2,892 B` -> `2,890 B` -> `2,889 B` -> `2,888 B` -> `2,887 B` -> `2,883 B` -> `2,873 B`).

That strategy is structurally guaranteed to lose against a first-principles competitor for three reasons:
1. **Inherited architectural ceilings:** Inside `Bgs4`, the 9-round guarded butterfly (`58` BGS nodes) and zero WOTS sibling carry (`P = 0`) were hard-wired across hundreds of `Ext2899/BlindGame2899/*` files. No amount of parameter tweaking inside `Bgs4` could delete the `9` butterfly leaf-guard chains (`144 B` of dead weight) that `F5_2871` eliminated by switching to a guardless Sparse De Bruijn graph.
2. **2,830-file proof inertia:** Every 1-to-2-byte parameter edit in `Bgs4` rippled through `2,830` tightly coupled Lean modules (`D180/RhoB1/Cert/*`, `BlindSim2899*`, monolithic RV64IM offsets), turning a 2-byte idea into a 4-to-6-hour re-proving grind. Meanwhile, `notnout` worked inside a clean `118`-file repository (`24x` smaller!) where full rebuilds take minutes.
3. **Latency vs. Leaderboard Velocity:** In an active benchmark where `currentBestScore` advances monotonically and non-improving submissions do not promote, **a `-1 B` submission that takes 4 hours to certify + 45 minutes to validate arrives behind the curve 80% of the time**. Spending 12 hours on three `-1 B` steps (`2890 -> 2889 -> 2888 -> 2887`) yielded zero durable lead.

### Failure 2: Conflating Tie-Break Golf (`A`) with Primary Objective (`S`)

Under the exact scoring formula:
$$\text{score} = S \cdot 2^{26} + A = 67{,}108{,}864 \cdot S + A$$
**one single signature byte `S` is worth `67,108,864` RV64IM program bytes `A`** (over **`5,000x` the entire `13 KB` program size!**).

Yet when `12c5527` (`S = 2,883 B, A = 21,464 B`) landed, we spent precious engineering time and a Yukon submission slot porting a `-1,016 B` `CompactKeygenBgs4` RV64IM assembly golf (`A: 21,464 -> 20,448 B`, `S = 2,883 B` unchanged). Even if that run hadn't OOMed, it would have been vaporized hours later by `-2 B` (`2,881 B`) and `-12 B` (`2,871 B`). **Golfing `A` before `S` has reached its information-theoretic floor is pure waste.**

### Failure 3: Blindness to the Verifier Cgroup Physics (`Run 47580032413` OOM)

Our `2,883 B` submission passed `lake build` on our 32-core / high-RAM GCE VM (`sig@34.133.12.33`) and then **hard-failed** on Yukon's benchmark runner (`workflow run 47580032413`).

Why? Because we did not enforce `verifier/verify.py` lines 30 & 81–84 locally before submitting:
```text
systemd-run --scope
  -p CPUAffinity=0-1        # ONLY 2 CPU CORES
  -p MemoryMax=24G          # HARD 24 GiB CGROUP CEILING
  -p MemorySwapMax=0        # ZERO SWAP
  -p KillMode=control-group
  -p SendSIGKILL=yes
  lake env comparator ...
```
On our 32-core VM with `> 64 GiB` RAM, heavy `Bgs4` `decide +kernel` / `lake env comparator` modules sailed past `24 GiB` combined RSS without warning; inside Yukon's `MemoryMax=24G, MemorySwapMax=0` cgroup, the Linux OOM killer `SIGKILL`ed the control group mid-verification. Violation of OpenAgents' own core rule (*"Done means the real installed thing works end-to-end"*): we tested `lake build` in an unconstrained environment instead of running the exact `comparator` command inside a `2-CPU / 24 GiB / 0-swap` cgroup.

### Failure 4: Proof-Before-Model Inversion

When we finally pivoted to a multi-byte target (`S = 2,873 B`), we still guessed a heuristic parameter bundle (`83` chains + `H_MSG` carry on `Bgs4`) and immediately spawned Lean subagents on a 2,830-file codebase — **before** writing a 150-line exact coupled DP solver to map the true global Pareto frontier across `(KEYGEN, SIGN_MGF, VERIFY_COMPS(S))`. Had we built the exact 3-wall solver first (which takes 10 minutes), we would have immediately seen:
1. Why `Bgs4`'s 58-node butterfly was costing `+48 B` vs. a guardless De Bruijn graph;
2. How `VERIFY_COMPS <= floor(4121 * S / 5024)` couples `S` to verification chains; and
3. That a `-50 B` to `-150 B` architectural jump was achievable in a clean 120-file repo in *less* wall-clock time than patching `Bgs4` for `-10 B`.

### Failure 5: Reactive Leaderboard Chasing Instead of Targeting Theoretical Floors

Checking the leaderboard every 10 minutes and retargeting `currentBest - 2 B` turns us into a follower reacting to other solvers' commits with a 3-hour proof lag. If live `#1` is `2,871 B` and the coupled constructive target is `<= 2,740 B` (toward a `~2,450–2,520 B` theoretical floor), **nothing between `2,850 B` and `2,870 B` matters**. Only leaps that land `50–150+ B` closer to the mathematical floor survive.

---

## 2. Overhauled Engineering & Research Protocol

Going forward, any work on `shrincspl-us` (or any formal-verification + optimization benchmark) must follow five non-negotiable rules.

```mermaid
flowchart LR
  S0["Stage 0: Exact Math & Coupled Solver\n(Prove lower bounds + Pareto optimum in Python;\nmust beat live #1 by >= 30-50+ B)"]
  S1["Stage 1: Bit-Exact C + RV64IM Oracle\n(Run real keygen/sign/verify bytecode;\ncheck exact cycles, comps, MGF, tamper)"]
  S2["Stage 2: Clean <=150-File Lean Architecture\n(Parameterized Spec -> CarryFacts -> Cert;\ntable-driven RV64IM; O(1)-RAM linear certs)"]
  S3["Stage 3: Exact 2-CPU / 24 GiB Cgroup Gate\n(systemd-run MemoryMax=24G MemorySwapMax=0\nlake env comparator + axiom check)"]
  S0 --> S1 --> S2 --> S3
```

### Rule 1: First-Principles Floor First — Minimum Jump Threshold (`>= 30–50 B`)

- **Never start a Lean proof for `< 30 B` when `> 100 B` of structural gap to the theoretical floor remains.**
- **Zero `A`-golfing:** Never spend a minute optimizing RV64IM instruction count `A` unless two candidates are tied at the exact mathematical floor of `S`.
- Maintain one canonical exact coupled optimizer (`KEYGEN_COMPS <= 395,263`, `SIGN MGF(lambda=16) <= 2^16`, `5024 * VERIFY_COMPS <= 4121 * S`, `Pr[win] <= Q / 2^127`, `Completeness >= 1 - 2^-128`) and evaluate every new cryptographic idea by its **exact marginal exchange rate** across the three binding walls (`bits saved per verification compression` and `bits saved per 10^5 signing compressions`).

### Rule 2: Never Build Inside a >200-File Monolith

- **Retire `Bgs4` (`2,830` files) permanently.** Never again touch `Ext2899` or `RhoB1/Cert`.
- Keep the entire candidate under **`<= 150` small, modular Lean files** patterned on clean Spec/Machine separation:
  1. **Pure Spec & Codebooks (`~10` files):** `Requests`, `Digits`, `Unrank`, `FtsGraph`, `Spec`, `Wire`.
  2. **Linear Occupancy / Numeric Certificates (`~20` files):** Small `upto_next` step lemmas (`<= 200` lines per file, zero giant monolithic `decide +kernel` terms over huge finite types).
  3. **Parameterized Budgets & Security (`~25` files):** Parameterized over abstract `(layout, image)` refinement records so RV64IM edits **never** recompile `Security` or `Occ*`.
  4. **Table-Driven RV64IM Machine (`~25` files):** Store per-layer `(N, h, L, w, V, P, wireCap)` and DP tables in `rodataBytes`; prove loops generically over the table index so parameter changes only update `rodataBytes` and constant bounds.

### Rule 3: Mandatory Stage-1 Executable RV64IM Oracle Before Any Lean Proof

Before spawning a single Lean proof agent:
1. Implement the exact scheme in C/Python **and** assemble the actual RV64IM `keygen`, `sign`, and `verify` images.
2. Execute them inside an exact `ShrincsGolf/Riscv.lean` cycle-and-compression-counting interpreter across random `(sk, msg)` pairs plus adversarial tamper vectors (invalid tail, non-zero cleared carry bits, out-of-range counter, corrupted chain/auth/salt bytes, truncated execution).
3. Confirm `KEYGEN_COMPS`, empirical + analytic $\lambda=16$ `SIGN` MGF, worst-case `VERIFY_COMPS` (including early-reject and late-reject malformed inputs!), and `VERIFY_CYCLES` all pass with explicit safety margins.

### Rule 4: Mandatory Exact Verifier Cgroup Gate (`2 CPU / 24 GiB / 0 Swap`)

No candidate may ever be submitted to Yukon until it passes **the exact production cgroup harness** on our Linux VM:
```sh
systemd-run --user --scope \
  -p CPUAffinity=0-1 \
  -p MemoryMax=24G \
  -p MemorySwapMax=0 \
  python3 verifier/verify.py ...
```
recording wall-clock time, peak `memory.peak` (`< 18 GiB` target for `>= 25%` headroom below `24 GiB`), `0` `sorry`/`native_decide`/`bv_decide`, and exact `[propext, Classical.choice, Quot.sound]` kernel axioms via `lake env comparator`.

### Rule 5: Parallel Subagent Topology Aligned to Decoupled Interfaces

Instead of throwing subagents at coupled files before interfaces stabilize:
1. **Coordinator locks `Spec.lean` + `Wire.lean` + `CarryFacts.lean` + `Images.lean` (`0` errors, C-oracle verified) FIRST.**
2. Only after the exact theorem signatures in `CarryFacts.lean` compile do we fan out **3 orthogonal subagents** on isolated `cp -a` workspaces (never hardlinking `.lake/build`):
   - Worker 1: `Completeness` + `Budgets`
   - Worker 2: `Security` (`FtsCoverage` + `BlindGame` + `CarryHit`)
   - Worker 3: `Machine/{KeygenProof, SignProof, VerifyProof}`
3. Merge completed `.lean` files into staging and run the `2-CPU / 24 GiB` `comparator` gate once.
