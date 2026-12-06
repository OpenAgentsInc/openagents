# Leaderboard Genealogy (`5,195 B -> 2,871 B`) and Deep Dissection of `#1` (`F5_2871`)

**Date:** 2026-12-05
**Benchmark:** `eigenlabs/shrincspl-us/full` (`https://github.com/Layr-Labs/shrincs.golf`, branch `master` through `de9b703`)
**Companion documents:** [README.md](README.md) · [first-principles-and-theoretical-minimums.md](first-principles-and-theoretical-minimums.md) · [postmortem-and-process-overhaul.md](postmortem-and-process-overhaul.md)

This document traces the empirical evolution of the `shrincspl-us` competition from its `5,195 B` SLH-DSA-style starting point down to `2,871 B` (`de9b703`), and performs a bit-by-bit, compression-by-compression, and proof-architecture dissection of why `F5_2871` (`de9b703`, `notnout`) leapfrogged the entire `Bgs4` pack — **even while leaving over `40` bytes of Hypertree/WOTS+C slack untouched**.

---

## 1. Empirical Regime History: Step Functions vs. 1-Byte Parasitism

Across the entire accepted history of `Layr-Labs/shrincs.golf` (`633235f` through `de9b703`), `46` promotions reduced signature size `S` from `5,195 B` to `2,871 B` (`-2,324 B` total). Almost the entire `2,324`-byte compression came from **eight architectural step-function jumps**:

| Commit | UTC Timestamp | `S` (Bytes) | $\Delta S$ | `C` (Cycles) | `A` (Bytes) | Candidate Family & Architectural Innovation |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| `633235f` | `2026-11-03 11:57` | `5,195` | — | `6,981` | `0` | Reference SLH-DSA `(h=40, d=5, k=9, a=16, w=64)` baseline (`5,024 B` target calibration) |
| `d9dc406` | `2026-12-03 23:24` | `4,874` | **`-838 B`** | `650,000` | `3,664` | `V1`: First compact RV64IM + FORS/Hypertree pruning below `5,000 B` |
| `dce23ca` | `2026-12-04 00:53` | `4,244` | **`-630 B`** | `508,712` | `4,804` | `W2`: Constant-sum WOTS+C (eliminating explicit WOTS checksum chains) + tighter FORS/HT balance |
| `15a012a` | `2026-12-04 04:12` | `3,599` | **`-629 B`** | `719,800` | `5,372` | `Wct5`: High-grinding WOTS+C + PORS/few-time tree consolidation |
| `407df77` | `2026-12-04 06:12` | `3,453` | **`-97 B`** | `690,600` | `5,628` | `Wct5`: Few-time occupancy tightening + parameter rebalancing |
| `33e3093` | `2026-12-04 09:52` | `3,312` | **`-112 B`** | `662,400` | `7,860` | `BigRung`: Multi-step chain rungs inside the few-time layer (precursor to BGS-CC) |
| `91a7c47` | `2026-12-04 12:18` | `2,998` | **`-309 B`** | `599,600` | `9,388` | **`Bgs4` (`kshitij-hash`)**: Bounded-Sum Graph Chain Code (BGS-CC) replacing binary FORS/PORS leaves with multi-round constant-sum Merkle edge chains |
| `d625ee6` | `2026-12-04 14:55` | `2,944` | **`-38 B`** | `588,800` | `9,496` | `V3`: Mixed-radix sub-128-bit Merkle node alphabet + compact tail arithmetic packing |
| `595f695` | `2026-12-05 04:03` | `2,899` | **`-21 B`** | `579,800` | `33,608` | `Bgs4/Ext2899`: 9-round butterfly BGS-CC + selective-disclosure blind-game monitor + pos-coupled randomizer (`R = 97b`) |
| `595f695 -> 9c3a123` | `Dec 05 04:03 -> 22:29` | `2,899 -> 2,881` | `-18 B` *(across 11 commits!)* | `576,200` | `35,852 -> 12,132` | **Incremental `Bgs4` attrition:** 20 hours of 1-to-4-byte tweaks (`D180` bitmap select, `9L5` butterfly `2,883 B`, `H_MSG` 16-bit gate carry `2,881 B`, plus dozens of `A`-only tie-break wars) |
| **`de9b703`** | **`2026-12-06 03:26`** | **`2,871`** | **`-10 B`** *(single jump)* | **`574,200`** | **`13,192`** | **`F5_2871` (`notnout`)**: Clean-slate 118-file architecture: **12-round Guardless/1-Guard Sparse De Bruijn BGS-CC (`ALL11_1G_L3`)** + **One-Pass WOTS+C Digest Carry (`P = 51b`)** + **129-bit Folded Salt-Walk** + **Pure-Additive Fermat-5 Nodes (`M = 5`)** |

### The Structural Lesson of the Timeline

Every time the competition stagnated, `10+` solvers piled onto the reigning directory (`Wct5`, `R2a`, `Bgs4/Ext2899`), fighting over `-1 B` counter tweaks or `-200 B` of RV64IM assembly `A` (worth $200 / 2^{26} = 0.000003$ signature bytes). Every single time, that entire cluster of incremental commits was **wiped off the top of the board in one stroke** by a solver who changed the underlying cryptographic graph or information-coding primitive (`W2`, `Wct5`, `Bgs4`, `F5_2871`).

---

## 2. Exact Side-by-Side Dissection: `Bgs4` (`2,881 B`) vs. `F5_2871` (`2,871 B`)

A superficial reading of the leaderboard says `F5_2871` (`2,871 B`) beat `Bgs4` (`2,881 B`) by `10` bytes (`17` bytes ahead of our `2,888 B` commit `9dff3b9`).

**The actual bit-level accounting reveals something much more dramatic.** `F5_2871`'s few-time signature layer (`ALL11_1G_L3` Sparse De Bruijn) and WOTS digest carry actually beat `Bgs4` by **`-54.5` bytes**, while `F5_2871`'s conservatively chosen Hypertree/WOTS+C parameters **gave back `+44.5` bytes**!

### 2.1 Complete Architectural & Bit-Budget Comparison

| Subsystem / Metric | `Bgs4` (`9c3a123` / `3c41b60`, `S = 2,881 B`) | `F5_2871` (`de9b703`, `S = 2,871 B`) | Net Bit / Byte Delta (`F5_2871 - Bgs4`) |
| --- | --- | --- | --- |
| **Lean Proof Codebase** | **`2,830+` files** (monolithic `Ext2899` + `RhoB1/Cert` shards; near `24 GiB` OOM cliff) | **`118` files** (clean `Spec -> CarryFacts -> Certificate`, linear `upto_next` chains, `< 4 GiB` RAM) | **24x fewer files, OOM-immune** |
| **RV64IM Total Program Size `A`** | `12,132 B` (`3c41b60`) to `22,184 B` (`9c3a123`) | `13,192 B` (`keygen 832 B`, `sign 6,740 B`, `verify 5,620 B`, table-driven `848 B` `rodata`) | Compact & table-driven |
| **Node Alphabet `(M_c, M_a)`** | `M_c = 69 * 2^122` (`128.1085 b`), `M_a = 69 * 2^121` (`127.1085 b`), plus `13` step-1 slots at `150 * 2^121` (`128.2288 b`) | Pure-additive Fermat-5 `((w2 % 5) + (w3 % 5)) % 5`: `M_c = 5 * 2^126` (`128.3219 b`), `M_a = 5 * 2^125` (`127.3219 b`) | **`+36.4 bits` (`+4.55 B` worse in `F5`)** |
| **Few-Time Signature (BGS) Graph** | `9`-round `L = 5` Butterfly (`u = 4`), **all 9 rounds guarded**: `9 * (1 guard + 5 edges) = 54` chain + `4` `uPath` = **`58` BGS nodes** | `12`-round `L = 4` (`L = 3` at `r = 11`) Sparse De Bruijn (`u = 64`), **10 of 12 rounds GUARDLESS** (`ri = 5` firewall + `ri = 11` terminal): `50` `NodeC` + `5` `NodeM` = **`55` BGS nodes** | **`-384.6 bits` (`-48.08 B` WON by `F5`!)** |
| **Hypertree Shape `(N_0..N_3)`** | `[512, 512, 1024, 418]` (`T = 1.122 * 10^11 ≈ 2^36.7`, `37` `NodeM` auth siblings) | `[1024, 1024, 512, 256]` (`T = 2^37`, pure powers of 2, `37` `NodeM` auth siblings) | Same `37` auth nodes (`N_3 = 256` forced smaller `L_3` cap vs `N_0, N_1 = 1024`!) |
| **Hypertree WOTS+C Chains `L`** | **`[20, 20, 22, 22] = 84` chains** (`w = [65, 65, 43, 43]`, `V = [521, 521, 402, 402]`, DP unranked) | **`[23, 22, 21, 20] = 86` chains** (`w = [36, 42, 52, 69]`, `V = [386, 408, 483, 552]`, 2-limb base-`w`) | **`+256.6 bits` (`+32.08 B` LOST by `F5`!)** |
| **WOTS+C Sibling Digest Carry `P`** | **`0` bits** (`[0, 0, 0, 0]`) | **`51` bits** (`P = [13, 14, 13, 11]` spliced into `auth[l][0].lo`) | **`-51.0 bits` (`-6.38 B` WON by `F5`!)** |
| **`H_MSG` Top-Tree Gate Carry** | **`16` bits** (`gateC16` XOR-carried into `auth[3][8]` in `9c3a123` / `ba14199`) | **`0` bits** (`w0 >>> 37 < 1390` wastes `16.59` bits of gate entropy as zeros!) | **`+16.0 bits` (`+2.00 B` LOST by `F5`!)** |
| **Salt + FTS Counter** | `97`-bit pos-coupled randomizer + `25`-bit FTS counter = **`122` bits** | `129`-bit XOR-folded salt `s_0 ^^^ ctr` + **`0`-bit** FTS counter = **`129` bits** | **`+7.0 bits` (`+0.88 B` LOST by `F5`)** |
| **WOTS Grinding Counters** | `HT_CANDS = 3` (`htWireRadix = 402,717`, `4 * 18.62b = 74.48` bits) | Unfolded `K_v = 1` (`[23, 24, 22.32, 21] = 90.32` bits) | **`+15.8 bits` (`+1.98 B` LOST by `F5`)** |
| **Total Wire Bits / Bytes** | **`23,048.0` bits = `2,881 B`** | **`22,967.6` bits = `2,871 B`** | **`-80.4 bits` = `-10 B` net** |

### 2.2 Resource Budget Utilization Comparison

| Resource Budget | Challenge Ceiling | `Bgs4` (`2,881 B`) | `F5_2871` (`2,871 B`) | Takeaway |
| --- | --- | ---: | ---: | --- |
| **`KEYGEN_COMPS`** | `<= 395,263` | `389,157` (`98.5%`, `N_3 = 418`) | `355,071` (`89.8%`, `N_3 = 256`) | `F5_2871` left `+40,192` keygen compressions unused because it restricted `N_3` to $2^8 = 256$ |
| **`SIGN_DET_COMPS`** | `< 3,744,996` *(with $\lambda=16$ MGF $\le 2^{16}$)* | `~3,340,000` (`BGS = 704,158`) | `3,403,900` (`BGS = 677,759`, `HT = 2,726,140`, MGF `62,059 <= 65,536`) | Both spend `~90%` of `BUDGET_SIGN` on deterministic tree construction + `~10%` on MGF tail |
| **`VERIFY_COMPS`** | `<= floor(4121 * S / 5024)` | `2,359 / 2,363` (`4` slack) | **`2,349 / 2,354` (`5` slack)** | **Both schemes are pinned right up against the universal `0.82026 * S` verification compression wall!** |
| **`VERIFY_CYCLES`** | `<= 200 * S` | `~360,000 / 576,200` | `~355,000 / 574,200` | RV64IM cycles are non-binding (`~38%` slack); `HASH` compressions dominate |

---

## 3. How `F5_2871`'s Four Primitives Actually Work

### 3.1 Guardless Sparse De Bruijn BGS-CC (`ALL11_1G_L3`)

In `Bgs4`'s 9-round Butterfly graph (`9L5`), round $s$ has `128` owners (`16` at round 0) and depth `L = 5` (`32` leaves per owner). Because multiple butterfly routes cross independently without path memory, an adversary seeing two signatures that touch the same owner can attempt to splice the child root of one signature into a leaf of another unless **every single round** includes a dedicated secret **leaf guard chain** (`9` guard chains $\times 16\text{ B} = 144\text{ B}$).

`F5_2871` (`OccOwner.lean`, `BgsCode.lean`) replaces the memoryless butterfly with an **order-2 De Bruijn graph** over nibbles (`Fin 16`):
- **State (`Owner`):** `u = (older, recent) ∈ Fin 16 × Fin 16` (`256` owners; `64` owners `(Fin 4 × Fin 16)` at round 0, selected via a depth-6 binary `uPath` tree on `uInit < 64`).
- **Transition (`Owner.shift`):** Selecting leaf `edge ∈ Fin 16` in round $r$'s depth-4 binary Merkle tree transitions deterministically to child owner `u' = (u.recent, edge)` at round $r + 1$, whose root `bgsRoundRootC` is directly hashed into leaf `edge` of round $r$ (`reqBgsLeaf ri ow lf tIdx zeroNodeC (nextRoot lf)`).
- **Why 10 of 12 rounds need ZERO leaf guard:** Because leaf `edge` of owner `(older, recent)` hard-wires to the specific child subtree `(recent, edge)`, an adversary cannot graft an arbitrary foreign value into leaf `edge` — the child root is fixed by the secret key! An adversary can replay leaf `edge` of `(older, recent)` **only** if prior honest signatures in the same `pos < 2^37` bin simultaneously:
  1. Visited owner `(older, recent)` along an edge `edge` (requiring a 3-nibble consecutive De Bruijn subpath `(older, recent, edge)` match — probability $1 / 4096$ per signature!), **and**
  2. Componentwise-dominated all 4 constant-sum edge chains of `(older, recent)` (`sum = 9`, `caps = [4,5,6,7]`, `NGL = 151` codewords), **and**
  3. Continued dominating downstream through the firewall guard at round `5` (`sum = 11`, `NG = 1003`) and terminal guard at round `11` (`L = 3`, `sum = 14`, `NL = 431`).
- **Node count:**
  - `uPath`: `1` `NodeC` (`uPath0`) + `5` `NodeM` (`uPath[1..5]`) = `6` nodes.
  - Guardless rounds `0`, `1..4`, `6..10` (`10` rounds $\times 4$ sibling `NodeC`): `40` `NodeC` (**`0` guards!**).
  - Guarded firewall round `5` (`1` guard + `4` siblings): `5` `NodeC`.
  - Guarded terminal round `11` (`1` guard + `3` siblings): `4` `NodeC`.
  - **Total:** `50` `NodeC` + `5` `NodeM` = **`55` BGS nodes** (and `677,759` signing compressions, `454` verify compressions).

### 3.2 Pure-Additive Fermat-5 Nodes (`M = 5`) and Exact `baseUnit` Accounting

Because $2^{64} \equiv 1 \pmod 5$ ($5 = 2^2 + 1$ is the second Fermat prime), $2^{128} = 5 \cdot q_{128} + 1$. `F5_2871` defines (`Requests.lean`, `Rates.lean`):
$$\text{quintOf}(v) = \bigl((w_2 \bmod 5) + (w_3 \bmod 5)\bigr) \bmod 5 \in \text{Fin } 5$$
from the upper 128 bits `(w2, w3)` of every 256-bit oracle answer, giving fiber count $q_{128} + 1$ for `0` and $q_{128}$ for `1..4` (bias $2^{-128}$!). Combined with `126` low bits (`NodeC`, $M_c = 5 \cdot 2^{126}$) or `125` low bits (`NodeM`, $M_a = 5 \cdot 2^{125}$):
- Every collision probability is an **exact integer multiple** of `baseUnit = (5 * 2^256)⁻¹`:
  - `chainMass` $= (4 \cdot 2^{128} + 16) \cdot \text{baseUnit} \approx 0.4 \cdot 2^{-127}$
  - `merkleMass` $= (8 \cdot 2^{128} + 32) \cdot \text{baseUnit} \approx 0.8 \cdot 2^{-127}$
  - `rHi` $= (8 \cdot 2^{128} + 45) \cdot \text{baseUnit}$ (satisfies `merkleMass <= rHi` and `2 * chainMass <= rHi`)
  - `rLo` $= (2 \cdot 2^{128} - 45) \cdot \text{baseUnit}$ (leaves `~0.2 * 2^-127 = 2^-129.32` per `H_MSG` query for BGS occupancy replay)
  - **`rHi + rLo = 10 * 2^128 * baseUnit = 2^-127` identically!**

### 3.3 One-Pass WOTS+C Digest Carry (`DigitsCarry.lean`)

Instead of discarding the quotient of `merkleWords(ans)` after extracting WOTS digits, `F5_2871` packs $L - 1$ base-$w$ digits into `lo` ($l_{\text{Lo}}$ digits) and `hi` ($l_{\text{HiC}}$ digits), derives the last digit as $d_{L-1} = S - \sum_{c < L-1} d_c < w$, and uses the high quotients $q_0 = \lfloor \text{lo} / w^{l_{\text{Lo}}} \rfloor < R$ and $q_1 = \lfloor \text{hi} / w^{l_{\text{HiC}}} \rfloor < Q_1$ to transmit $t = q_0 + R \cdot q_1 < 2^P$ (`P = [13, 14, 13, 11] = 51` bits), splicing $t$ into the low $P_l$ bits of `auth[l][0]`.

Because constant-sum tuples form an **antichain** ($\sum d'_c = \sum d_c$ and $\forall c,\, d'_c \ge d_c \implies d' = d$), any forgery on an already-signed leaf either steps backward in at least one WOTS chain (`chain_extract`), alters `splicedAuth` (`xmss_extract`), or hits the exact same `merkleWords` value on a fresh `reqWotsDigest` query (`wots_digest_collisionC <= merkleMass <= rHi`).

### 3.4 129-Bit XOR-Folded Salt Walk (`SaltCharge.lean`, `SaltLedger.lean`)

Rather than transmitting `(salt_128, fts_ctr_25)` (`153` bits), the signer derives `baseSalt : BitVec 129` from `PRF_MSG(skPrf, msg)`, searches $i \in [0, 2^{25})$ until `hmsgAccept(H(foldSalt baseSalt i, msg))` holds (where `foldSalt s i` XORs `i` into the low 64 bits of `s`), and transmits **only the winning 129-bit `salt`** (`0` counter bits, `1` `H_MSG` call in `verify`). In the security proof (`SaltLedger.lean`), an escrow ledger charges $2^{-129}$ on every fresh raw `H_MSG` query plus $2^{-129} / \text{gateRate}$ when it passes the gate; the expected charge per fresh query is:
$$2^{-129} + \text{gateRate} \cdot \frac{2^{-129}}{\text{gateRate}} = 2 \cdot 2^{-129} = 2^{-128} \le r_{\text{Hi}}$$
**saving `24` bits (`3` bytes) vs. an explicit 25-bit FTS counter** (though still `7` bits larger than `Bgs4`'s `97 + 25 = 122`-bit pos-coupled randomizer).

### 3.5 OOM-Safe Proof Engineering (`OccParams.lean` + `CarryFacts.lean`)

Equally important to `F5_2871`'s cryptographic design is **how it was engineered for the Yukon verifier**:
1. **Linear `upto_next` proof terms instead of monolithic `decide +kernel`:** `OccGCheck0..11` and `OccReplay0..11` break the 68-step Poisson/DP occupancy verification into tiny individual lemmas chained linearly via `upto_next`, keeping peak Lean RSS under a few gigabytes inside Yukon's `2 CPU / 24 GiB RAM / 0 Swap` `systemd-run` cgroup.
2. **Decoupled `(layout, image)` interface (`CarryFacts.lean`):** `Completeness`, `Budgets`, and `Security` are proved once against abstract `F5OutputRefines` / `F5CallsLowerBound` / `F5CompressionBounds` predicates, completely isolating the mathematical proofs from RV64IM assembly changes.
3. **Table-driven RV64IM machine code (`848 B` `rodata`):** Layer heights, `L`, `w`, limb radices, target sums, and carry widths sit in `rodata`, keeping `keygen + sign + verify` to `13,192 B` across just `25` small `Machine/*.lean` files.
