# Cleanroom Autonomous Agent Delegation: First-Principles Campaign to Clear `#1`

**Date:** 2026-12-05
**Benchmark:** `eigenlabs/shrincspl-us/full` (`https://www.yukon.org/shrincspl-us`, ID `91db5f85-9498-4e65-8900-287c0975a1b4`)
**Solver Account:** `AtlantisPleb` (`43b22473-2183-4b8e-ad77-6a1e092bdfe2`)
**Companion documents:** [README.md](README.md) · [first-principles-and-theoretical-minimums.md](first-principles-and-theoretical-minimums.md) · [leaderboard-genealogy-and-f5-2871-dissection.md](leaderboard-genealogy-and-f5-2871-dissection.md) · [postmortem-and-process-overhaul.md](postmortem-and-process-overhaul.md)

This document contains both:
1. The **cleanroom architectural blueprint** (what to build from a blank directory if starting purely from `ShrincsGolf/*.lean` to approach the theoretical minimum), and
2. A **self-contained, copy-paste delegation prompt** for launching a fresh autonomous agent session (recommended with `/goal` or `/teamwork`) to execute multi-generation cleanroom leaps until `AtlantisPleb` holds a commanding `#1` on the live Yukon leaderboard.

---

## 1. Cleanroom Philosophy: How to Start from Zero and Hit the Floor

If you start from a **completely blank `submission/ShrincsGolfCandidate/` directory** — reading *only* the 700-line immutable challenge kernel (`ShrincsGolf/{Parameters,Oracle,Riscv,Programs,Security,Statements}.lean`) and our first-principles derivations in `docs/shrincs/` — you have a massive advantage over everyone patching legacy submissions: **every piece of your specification, wire format, RV64IM bytecode, and Lean 4 proof is co-designed around the exact conservation laws of the problem.**

### Five Cleanroom Co-Design Decisions

1. **Fermat-257 (`F_3 = 257`) or Fermat-17 (`F_2 = 17`) Pure-Additive Nodes (Zero `NodeC` Mid-Bits!):**
   Because $2^{64} - 1 = 3 \cdot 5 \cdot 17 \cdot 257 \cdot 65537$, every Fermat prime $F_k = 2^{2^k} + 1$ ($k \in \{0..4\}$) satisfies $2^{64} \equiv 1 \pmod{F_k}$ and $2^{128} = F_k \cdot q_{128} + 1$.
   Choosing **$F_3 = 257$** (`digitOf v = ((w2 % 257) + (w3 % 257)) % 257`, bias $2^{-128}$):
   - **`NodeC` (`257 * 2^120`, `128.0056` bits):** Exactly **`15` whole low bytes (`120` bits — zero `mid` bit-packing needed!)** + `1` base-`257` tail digit!
   - **`NodeM` (`257 * 2^119`, `127.0056` bits):** `14` low bytes + `7` mid bits + `1` base-`257` tail digit!
   - **Rate split (`baseUnit = (257 * 2^256)⁻¹`):** `merkleMass` and `2 * chainMass` both fit inside $\frac{256}{257} \cdot 2^{-127}$, leaving $r_{\text{Lo}} = \frac{1}{257} \cdot 2^{-127} \approx 2^{-135.01}$ (`~5.7` extra FTS coverage bits = `< 2` chain steps) while **saving `~7.0` full signature bytes over Fermat-5** and sitting `0.0056` bits from the unbreakable Theorem 1 ROM floor! *(Or use $F_2 = 17$ for Gen 1 if $r_{\text{Lo}} = \frac{1}{17} 2^{-127} \approx 2^{-131.09}$ is desired, saving `5.2 B`.)*

2. **All-Chained Few-Time Graph (`41–50` FTS Nodes, Zero Unchained `uPath` Waste):**
   In `F5_2871`, `6` `uPath` nodes carried zero chain steps (`1` bit/node), `1` interior round carried a redundant firewall guard, and `10` rounds used tiny caps `[4,5,6,7]` (`1.81` bits/node). In a cleanroom FTS:
   - **Chain-coded root selector (`uPath`):** Put constant-sum chains on the initial owner-selection tree itself so *every* disclosed FTS node carries $\ge 2.5$ bits of monotone antichain state.
   - **Zero interior guards + wider chain capacities / depth-3 rounds:** Use order-2 or order-3 sliding-window De Bruijn owners (`256` or `512` states) with wider chain caps (`e.g. [6, 7, 9, 11]`) in **Gen 1 (`48–50` FTS nodes)**, then upgrade the isolated `FtsGraph` module in **Gen 2** to an **Octopus-Coalesced Chain DAG (`38–43` FTS nodes)** where $k$ parallel/correlated walks share upper Merkle siblings inside one tree per `pos`.

3. **Exact Constant-Sum DP Unranking ($P_l = g_l$) + Continuous Truncated XMSS (`N_l` Non-Power-of-2):**
   - Implement one shared 1D sliding-window convolution & lexicographic unranker (`Unrank.lean`, `< 180` lines) over `(payload, digits)` in $M_a$: $R_{\text{carry}, l} = \lfloor M_a / |C(L_l, w_l, V_l)| \rfloor$, achieving $P_l = g_l$ so $+g_l$ counter bits and $-g_l$ sibling carry bits **cancel identically**.
   - Support arbitrary leaf counts $N_l \in (2^{h_l - 1}, 2^{h_l}]$ (`TruncatedMerkle.lean`) so top-layer `keygen` uses `99.8%` of `BUDGET_KEYGEN = 395,263` (`e.g. N_3 ≈ 418–450`) instead of stranding `40,192` compressions at $2^8 = 256$, and leaves in the promoted half require only $h_l - 1$ siblings!

4. **Precomputed Top-Tree `H_MSG` Carry + Folded Salt:**
   - Because Layer 3 (`keygen` tree) depends only on `skSeed`, `sign` computes Layer 3 *before* the `H_MSG` XOR-folded salt walk (`0` extra hashes!) and requires the `H_MSG` gate quotient (`~16.5` bits) to equal the low bits of `auth[3][0](pos)` — saving **`-2` full bytes** with **zero counter bits** (`SaltCharge = 2 * 2^-129 <= rHi` is independent of `gateRate`).

5. **100-File Clean Proof & Table-Driven RV64IM Architecture:**
   ```text
   submission/
     claim.json
     Solution.lean
     ShrincsGolfCandidate/Clean/
       Core/        # Requests, Alphabet (F_3=257), Unrank, TruncatedMerkle, FtsGraph, Spec, Wire (~10 files)
       Cert/        # Linear `upto_next` occupancy/MGF step lemmas (< 200 lines/file, < 4 GiB RAM) (~20 files)
       Proofs/      # Completeness, Budgets, BlindCore, SaltLedger, FtsCoverage, Extraction, Security (~25 files)
       Interface/   # RefinementContract.lean (decouples Spec/Security from RV64IM bytecode!) (1 file)
       Machine/     # RvAsm, RodataTables, Keygen, Sign, Verify + 3 modular refinement proofs (~20 files)
   ```
   - **Zero `Bgs4` imports. Zero `2,800`-file hairballs. Peak `comparator` RAM `< 12 GiB` inside `2 CPU / 24 GiB / 0 Swap`.**
   - **Data-driven RV64IM (`rodata` descriptors):** One generic table-driven `wots_eval`, `merkle_climb`, and `unrank` loop driven by compact per-layer structs in `rodata`, so moving from Gen 1 (`~2,810 B`) to Gen 2 (`~2,730 B`) requires **near-zero RV64IM proof rewrites**.

---

## 2. Copy-Paste Delegation Prompt for a Fresh Autonomous Agent

> **Tip:** Start a fresh chat and prefix the prompt below with `/goal` (for relentless multi-hour autonomous execution until `#1` is secured) or `/teamwork` (to coordinate parallel spec, security, and RV64IM subagents).

```markdown
# Autonomous Cleanroom Mission: Take Clear `#1` on Yukon `shrincspl-us`

## Mission & Victory Condition
You have complete creative and architectural authority to design, implement, formally prove in Lean 4, and submit a **cleanroom, first-principles stateless hash-based signature scheme** to the live Yukon cryptography benchmark **`eigenlabs/shrincspl-us/full`** (`91db5f85-9498-4e65-8900-287c0975a1b4`, `https://www.yukon.org/shrincspl-us`, upstream repo `https://github.com/Layr-Labs/shrincs.golf` branch `master`) under account **`AtlantisPleb`**.

**Do not stop after a small improvement or a single run.** Iterate in decisive, multi-dozen-byte architectural leaps until `AtlantisPleb` is **promoted to a clear, commanding `#1` on the live `https://www.yukon.org/shrincspl-us` leaderboard** (at least `25–60+` bytes ahead of second place, pushing toward the `~2,660–2,790 B` constructive frontier). As soon as `AtlantisPleb` promotes onto the Top 10 webpage, capture a headless screenshot (`--keep`, never opening visible Chrome windows) of the Top 10 table on `https://www.yukon.org/shrincspl-us`.

---

## Read First (Mandatory Ground Truth — 10 Minutes)
1. In the OpenAgents repo, run `git fetch origin main` and read the entire `origin/main:docs/shrincs/` suite:
   - `docs/shrincs/README.md`
   - `docs/shrincs/first-principles-and-theoretical-minimums.md`
   - `docs/shrincs/leaderboard-genealogy-and-f5-2871-dissection.md`
   - `docs/shrincs/postmortem-and-process-overhaul.md`
   - `docs/shrincs/cleanroom-agent-delegation.md`
   Also follow all `/Users/christopherdavid/work/openagents/AGENTS.md` hygiene rules (never edit `/Users/christopherdavid/work/openagents` directly; hard timeouts on every command; zero `sleep`/`manage_task` polling loops; `SSH_CONNECTION=1` on all `yukon` commands).
2. On the 32-core Linux build VM (`sig@34.133.12.33`, key `$HOME/.openagents/remote/ssh_ed25519`, `KnownHosts` `$HOME/.openagents/remote/known_hosts`):
   - Fetch `origin/master` in `/srv/work/shrincspl-us` and check live `currentBestScore` via `SSH_CONNECTION=1 yukon benchmark show 91db5f85-9498-4e65-8900-287c0975a1b4`.
   - Read ONLY the 6 immutable challenge specification files in `ShrincsGolf/{Parameters,Oracle,Riscv,Programs,Security,Statements}.lean` plus `verifier/verify.py` and `verifier/check_submission.py`.

---

## Cleanroom Mandate (Strict Anti-Incrementalism Rules)
1. **Start from a blank candidate directory (`submission/ShrincsGolfCandidate/<YourCleanName>/`).** Do NOT fork, import, or patch `Bgs4`, `R2a`, `Wct5`, or `F5_2871`. Build your own clean, modular `< 120`-file codebase from scratch so you own 100% of the invariants, wire layout, RV64IM bytecode, and proof structure.
2. **Never waddle by 1–3 bytes and never golf `A` (`score = S * 2^26 + A`; `1` byte of `S` = `67,108,864` bytes of `A`).** Every generation you build must target at least **`-25 B` to `-80+ B`** below live `#1`.
3. **Stage 0 (Exact Coupled Math Solver) -> Stage 1 (Executable C + RV64IM Oracle) BEFORE Writing Lean:**
   - First write a fast Python optimizer solving the exact 3-wall coupled problem (`KEYGEN_COMPS <= 395,263`, `SIGN` $\lambda=16$ MGF `<= 2^16` on `3,744,996`, universal `5024 * VERIFY_COMPS <= 4121 * S`, `VERIFY_CYCLES <= 200 * S`, `Completeness >= 1 - 2^-128`, `Security <= Q / 2^127` over `LIFETIME = 2^40`).
   - Next write a bit-exact C/Python reference **and** assemble + run your actual RV64IM `keygen`, `sign`, and `verify` machine images inside an exact `ShrincsGolf/Riscv.lean` simulator across honest runs and adversarial tamper tests. Zero Lean proof work starts until the real RV64IM binaries pass every cycle, compression, MGF, and tamper check.
4. **Respect the Production Verifier Cgroup (`2 CPUs / 24 GiB RAM / 0 Swap`):**
   - `verifier/verify.py` runs `lake env comparator` under `systemd-run` with `CPUAffinity=0-1`, `MemoryMax=24G`, `MemorySwapMax=0`, `SendSIGKILL=yes`.
   - Never write giant monolithic `decide +kernel` proofs over large finite types; use small linear step-chains (`< 200` lines/file) so peak 2-core RSS stays `< 14 GiB`.
   - Before EVERY submission, run the exact 2-CPU / 24 GiB / 0-swap `comparator` + `verifier/check_submission.py` gate on the VM and verify kernel axioms are strictly `[propext, Classical.choice, Quot.sound]` (`0` `sorry`, `0` `admit`, `0` `native_decide`, `0` `bv_decide`).

---

## Suggested Multi-Generation Cleanroom Roadmap (Full Freedom to Improve)
You have total freedom to invent a better structure if your Stage-0 math finds an even lower `S`, but here is the high-leverage cleanroom progression established in `docs/shrincs/`:

### Generation 1 — Cleanroom Seizure of `#1` (Target: `S <= 2,805–2,825 B`, `-46` to `-66 B` below `2,871 B`)
Co-design a clean ~90–110 file system combining all low-risk, high-byte-yield first-principles primitives at once:
1. **Fermat-257 (`F_3 = 257`) or Fermat-17 (`F_2 = 17`) Pure-Additive Alphabet:** `2^64 % 257 = 1` gives `2^-128`-bias `((w2 % 257) + (w3 % 257)) % 257` digits with `NodeC = 257 * 2^120` (`15` exact low bytes — **zero `NodeC` mid-bits!**) and `NodeM = 257 * 2^119` (`127.0056` bits, saving `~7 B` over Fermat-5).
2. **Zero-Mid-Guard, Chain-`uPath` Sparse De Bruijn FTS (`48–50` FTS Nodes):** Put constant-sum chains on the initial `uPath` selector, eliminate interior firewall guards via order-2/3 owner shift, and widen per-round chain caps (`[5,6,8,10]`) to cut `5–7` full FTS nodes (`-80` to `-112 B` raw) relative to 12-round `F5_2871`.
3. **Exact Constant-Sum WOTS+C DP Unranking ($P_l = g_l$) + Non-Power-of-2 Truncated Merkle Trees:** Achieve full $P_l = g_l$ sibling carry via a compact 1D convolution table in `rodata`, and size `N_3` (`~418–450`) to use `99.8%` of `BUDGET_KEYGEN = 395,263` (plus saving `-1` auth node on promoted truncated-tree leaves!).
4. **Precomputed Top-Tree `H_MSG` Gate Carry + XOR-Folded Salt:** Compute Layer 3 (`skSeed`-only) before the `H_MSG` walk (`0` extra hashes) so `H_MSG` carries `~16.5` bits of `auth[3][0](pos)` with `0` counter bits.
5. **Decoupled Proof Interface + Parallel Subagents:** Lock `Spec.lean`, `Wire.lean`, `RefinementContract.lean`, and table-driven `Machine/Images.lean` first; fan out parallel `self` subagents on isolated `cp -a` workspaces (never hardlinking `.lake/build`) for (a) `Completeness + Budgets`, (b) `Security`, and (c) `Machine/{Keygen,Sign,Verify}Proof`; pass the 24 GiB cgroup gate; **submit Generation 1 immediately to claim `#1` by ~50+ bytes!**

### Generation 2 — Deep Few-Time Graph Compression (Target: `S <= 2,700–2,760 B`, `-110` to `-170 B` below `2,871 B`)
While Generation 1 validates/holds `#1`, keep `Hypertree`, `BlindCore`, `SaltLedger`, and table-driven `Machine` intact and swap ONLY the modular `FtsGraph` + `Cert` layer:
- Design and certify an **Octopus-Coalesced Chain Graph (OCG)** or **Depth-3 High-Cap Shared-Ancestor Chain DAG** (`38–43` FTS nodes, lower `V_FTS`), coalescing shared upper Merkle siblings across multiple chain-coded paths per `pos` while freeing verification compressions under `VERIFY_COMPS <= floor(4121 * S / 5024)` to drop another `1–2` Hypertree WOTS chains.
- Pass the 24 GiB cgroup gate and submit Generation 2 to widen the `#1` lead to `> 100` bytes (`> 6.7 billion` points).

### Generation 3 — Asymptotic Floor Lock-In (Target: `<= 2,650–2,700 B`)
- Exploit variable-length / truncated-tree expected vs. worst-case packing, multi-candidate verifier counter folding (`K_v`), and optimal bit-level arithmetic tail coding until all three walls (`KEYGEN`, `SIGN` $\lambda=16$ MGF, `VERIFY_COMPS(S)`) are simultaneously `> 99.5%` saturated.

---

## Yukon Submission Checklist (Every Iteration)
1. Sync `/srv/work/shrincspl-us` cleanly to latest `origin/master`; stage ONLY allowed paths (`submission/claim.json`, `submission/Solution.lean`, `submission/ShrincsGolfCandidate/**/*.lean`, `<= 32 MiB` uncompressed, `<= 8 MiB` max file, `COPYFILE_DISABLE=1`, zero `._*` files).
2. Run `python3 verifier/check_submission.py submission` (`ok: true`) AND the `systemd-run` `2 CPU / 24 GiB / 0 Swap` `lake env comparator` check.
3. Prepare `deps.json` (`<= 20` entries, `<= 65,536 B`, attributing relevant prior accepted submissions on `origin/master`) and `note.md` (`>= 5,120 B` and `<= 102,400 B`, starting with `Effort: high` + ```` ```sig-golf-presentation ```` JSON block, omitting `Model:`/`Harness:` header lines).
4. Run `--dry-run`, then submit via login shell:
   `SSH_CONNECTION=1 yukon submit --track full --dependencies-file <deps.json> --note-file <note.md> --model "Gemini 4 Carbon" --harness "Antigravity"`
5. Monitor validation reactively via `schedule` (never busy-polling), confirm promotion on `origin/master` and `https://www.yukon.org/shrincspl-us`, capture the headless Top 10 screenshot (`--keep`), and immediately continue to the next generation until `AtlantisPleb` holds an unassailable `#1`.
```
