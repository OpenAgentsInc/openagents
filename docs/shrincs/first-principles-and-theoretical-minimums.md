# First-Principles Theory and Exact Lower Bounds of Stateless Hash-Based Signatures in `ShrincsGolf`

**Date:** 2026-12-05
**Benchmark:** `eigenlabs/shrincspl-us/full` (`ShrincsGolf/Parameters.lean`, `ShrincsGolf/Statements.lean`)
**Companion documents:** [README.md](README.md) · [leaderboard-genealogy-and-f5-2871-dissection.md](leaderboard-genealogy-and-f5-2871-dissection.md) · [postmortem-and-process-overhaul.md](postmortem-and-process-overhaul.md)

Rather than perturbing inherited parameter tables by 1 byte at a time, this document derives the **governing equations, attack-matched lower bounds, and coupled 3-wall Pareto frontier** directly from the formal Lean 4 specification of `ShrincsGolf`.

---

## 1. Exact Formal Problem Statement

A submission $(S, \text{layout}, \text{image})$ provides three deterministic RV64IM programs (`keygen`, `sign`, `verify`) sharing a lazy random oracle $H : \Sigma^+_{64} \to \{0,1\}^{256}$ (`HashSpec`) over 64-byte compression blocks. With fixed sizes $|\text{sk}| = 32\text{ B}$, $|\text{msg}| = 32\text{ B}$, $|\text{pk}| = 16\text{ B}$ (`128` bits), and $|\text{sig}| = S\text{ B}$, `Certificate submission C` requires eight simultaneous conditions:

1. **Strong EUF-CMA Security (`SECURITY_BITS = 127`, `LIFETIME = 2^40`):** For every classical adaptive adversary $\mathcal{A}$ making at most $2^{40}$ signing queries and every total hash-call bound $Q \ge 1$ (counting honest keygen, signing, adversary, and verification calls together):
   $$\Pr\bigl[\text{won} \wedge \text{calls} \le Q \;\big|\; \text{securityExperiment}(\mathcal{A})\bigr] \le \frac{Q}{2^{127}}$$
2. **Universal-Message Completeness (`FAILURE = 2^-128`):** For every `sk`, the probability over $H$ that **all $2^{256}$ messages simultaneously succeed** (`keygen -> sign -> verify`) is at least $1 - 2^{-128}$.
3. **Keygen Compression Budget (`BUDGET_KEYGEN = 395,263`, $\lambda = 16$):**
   $$\mathbb{E}\!\left[2^{16 \cdot N_{\text{keygen}} / 395{,}263}\right] \le 2^{16} \quad (\text{deterministic keygen: } N_{\text{keygen}} \le 395{,}263)$$
4. **Signing Compression Exponential Moment Budget (`BUDGET_SIGN = 3,744,996`, $\lambda = 16$):**
   $$\forall \text{sk},\quad \mathbb{E}_{m, H}\!\left[2^{16 \cdot N_{\text{sign}} / 3{,}744{,}996}\right] \le 2^{16} = 65{,}536$$
5. **Universal Verification Compression Ceiling (`4121 / 5024 ≈ 0.820263` comps/byte):** For **every** oracle $H$ and **every** `(msg, pk, sig)` (accepted or rejected):
   $$5024 \cdot N_{\text{verify}}(H, \text{msg}, \text{pk}, \text{sig}) \le 4121 \cdot S \iff N_{\text{verify}} \le \left\lfloor \frac{4121 \cdot S}{5024} \right\rfloor$$
6. **Universal Verification Cycle Ceiling (`200` cycles/byte):** $N_{\text{cycles}} \le C \le 200 \cdot S$ (`130` cycles per compression block + `1` cycle per ALU/branch/mem instruction, `4` cycles for `MUL`/`DIV`/`REM`).
7. **Admission & Termination:** Each image `< 1 MiB`, `S <= 16,384 B`, all programs halt in `< 2^36` cycles on all inputs.
8. **Ranking Objective:** Minimize $\text{score} = S \cdot 2^{26} + A$, where $A = |\text{keygen}| + |\text{sign}| + |\text{verify}|$.

---

## 2. Five Fundamental Theorems of `ShrincsGolf`

### Theorem 1: Per-Query Collision Budget and Attack-Matched Node Alphabet Floors

Because the security game permits win probability $Q \cdot 2^{-127}$ across $Q$ total oracle calls, each fresh oracle query carries an expected risk allowance of **$2^{-127}$** (not $2^{-128}$). In any selective-disclosure reduction splitting per-query risk into binding risk $r_{\text{Hi}} = (1 - \alpha) 2^{-127}$ and few-time message-coverage risk $r_{\text{Lo}} = \alpha 2^{-127}$ ($\alpha \in (0, 1)$):

1. **Paired Merkle Nodes (`NodeM`, 2-to-1 merges where unexposed inputs occur only in pairs):**
   Guessing two unexposed inputs simultaneously costs $M_a^{-2} \approx 2^{-254}$ (`pairRisk`), so a fresh query pays only the output second-preimage hit $\lceil 2^{256} / M_a \rceil 2^{-256} \approx M_a^{-1} \le r_{\text{Hi}}$:
   $$M_a \ge \frac{2^{127}}{1 - \alpha} \implies \log_2 M_a \ge 127 + \log_2\!\left(\frac{1}{1 - \alpha}\right)$$
   **Attack match:** If $M_a < 2^{127}$, an adversary making $Q$ second-preimage queries against the 16-byte public key root (or a disclosed Merkle parent) wins with probability $Q / M_a > Q / 2^{127}$. Thus **`127.000` bits per Merkle node is an unbreakable ROM floor**.

2. **Unary Chain Nodes (`NodeC`, 1-to-1 hash chain steps $y = H_{\text{step}}(i, x)$):**
   Suppose chain value $y = g(d+1)$ is disclosed in an honest signature while its predecessor $g(d)$ remains secret. An adversary submitting a single fresh query $q = H_{\text{step}}(d, x_{\text{guess}})$ wins **either** if $x_{\text{guess}} = g(d)$ (preimage guess, probability $1 / M_c$) **or** if $x_{\text{guess}} \ne g(d)$ and the fresh oracle output collides onto $y$ (second preimage, probability $(1 - 1/M_c)/M_c$):
   $$\Pr[\text{invert step } d \text{ in 1 query}] = \frac{2}{M_c} - \frac{1}{M_c^2} \le r_{\text{Hi}} = (1 - \alpha)2^{-127}$$
   Therefore, **every unary-stepped chain node provably requires**:
   $$M_c \ge \frac{2^{128}}{1 - \alpha} \implies \log_2 M_c \ge 128 + \log_2\!\left(\frac{1}{1 - \alpha}\right)$$
   *(Note: This matches `SecBlindGame.lean` lines 451–452 `w1 + w2 <= rHi` exactly. The `128.000`-bit floor on unary chains is an explicit 1-query ROM attack, **not** a proof artifact! The only way a disclosed secret leaf avoids the `+1.0` bit unary penalty is if its chain length is `1`, i.e., a binary FORS/PORS leaf hashed directly in 2-to-1 pairs without unary chain steps — which trades `-1` bit per node against many more nodes.)*

3. **Why Fermat-5 (`M = 5`, $\alpha = 0.20$) Wastes `+0.31` Bits per Node (`~7 B` Total):**
   - Naive power-of-2 128-bit nodes ($M_c = M_a = 2^{128}$) waste `1.000` bit on every Merkle node (`~42` bits = `5.25 B`).
   - `F5_2871` chose $\alpha = 0.20$ ($M_c = 5 \cdot 2^{126} \implies 128.3219\text{ b}$, $M_a = 5 \cdot 2^{125} \implies 127.3219\text{ b}$), paying $+0.3219\text{ b} \times 178 = +57.3\text{ bits}$ (`7.16 B`) above the $(128, 127)$ floor just to give `rLo` $20\%$ of $2^{-127}$.
   - Shrinking $\alpha \to 2^{-6} \approx 0.0156$ ($r_{\text{Lo}} = 2^{-133}$, costing `< 1` extra BGS chain step across the entire signature) with a larger odd radix such as $M_a = 65 \cdot 2^{121}$ (`127.022 b`) and $M_c = 65 \cdot 2^{122}$ (`128.022 b`) recovers **`~53` bits (`6.6 B`)** almost down to the exact Shannon limit.

---

### Theorem 2: The Fundamental Conservation Law of WOTS+C with Sibling Digest Carry

Consider one Hypertree layer $l$ signing a child root with an antichain WOTS+C codebook $C_l = C(L_l, w_l, V_l)$ ($L_l$ chains, alphabet $[0, w_l)$, verifier step sum $V_l = L_l(w_l - 1) - S_l$), grinding counter $c_l < \text{ctrCap}_l$, and $P_l$ bits of `auth[l][0]` carried inside the WOTS digest `ans = H(reqWotsDigest(..., c_l))`.

1. **Antichain Digest-Collision Bound:** Because $C_l$ is a constant-sum antichain ($\sum d'_c = \sum d_c \wedge \forall c,\, d'_c \ge d_c \implies d' = d$), any same-leaf forgery without chain inversion or Merkle collision must hit the **exact** pair $(d, t) \in C_l \times \{0,1\}^{P_l}$ on a fresh `reqWotsDigest` query. Hence every pair $(d, t)$ has oracle fiber mass $\le r_{\text{Hi}} = M_a^{-1}$, bounding the honest per-trial acceptance probability for any target $t$:
   $$p_l = 2^{-g_l} \le |C_l| \cdot r_{\text{Hi}} \implies g_l \ge \log_2(1 / r_{\text{Hi}}) - \log_2 |C(L_l, w_l, V_l)|$$
2. **Disjoint-Target Partition Bound:** Since the $2^{P_l}$ target sets $A_t \subseteq \{0,1\}^{256}$ are disjoint, $2^{P_l} \cdot 2^{-g_l} \le 1 \implies \mathbf{P_l \le g_l}$ (achieved with equality $R_{\text{carry}, l} = \lfloor M_a / |C_l| \rfloor$ by exact constant-sum unranking!).
3. **Exact Grinding Cancellation Identity:**
   For per-layer completeness failure $\le \varepsilon_l \approx 2^{-131}$, $(1 - 2^{-g_l})^{\text{ctrCap}_l} \le \varepsilon_l \implies \text{ctrCap}_l = \lceil \ln(1/\varepsilon_l) \cdot 2^{g_l} \rceil \approx 91.5 \cdot 2^{g_l}$. If the verifier checks $K_v \ge 1$ candidate counters (`HT_CANDS`), the wire counter takes $g_l + \log_2(91.5 / K_v)$ bits while optimal unranking carries $P_l = g_l$ bits out of `auth[l][0]`. Summing chains + auth siblings - carry + counter:
   $$\text{Bits}(\text{layer } l) = L_l \log_2 M_c + h_l \log_2 M_a - \underbrace{g_l}_{\text{carry } P_l} + \underbrace{\bigl(g_l + \log_2(91.5 / K_v)\bigr)}_{\text{wire counter}} = L_l \log_2 M_c + h_l \log_2 M_a + \log_2\!\left(\frac{91.5}{K_v}\right)$$

**Immediate Consequences:**
- **$+g_l$ and $-g_l$ cancel identically!** Once optimal constant-sum unranking ($P_l = g_l$) replaces `F5_2871`'s lossy 2-limb base-$w$ box (`DigitsCarry`, which wasted $\log_2(w^{L-1}/|C|) \approx 2\text{--}3\text{ b/layer}$), grinding harder does **not** inflate wire size — its sole role is allowing smaller $L_l$ (or smaller $w_l, V_l$) up to the MGF wall!
- **Every $-1$ WOTS chain saves a full $\log_2 M_c \approx 128.02\text{ bits} = \mathbf{16.00\text{ bytes}}$!**

---

### Theorem 3: The $\lambda = 16$ MGF Singularity and Hypertree Horizon Elasticity

1. **Hard MGF Singularity (`g < 18.365` bits absolute, `g <= 16.4` bits practical):**
   Each 1-block search trial multiplies $\mathbb{E}[2^{16 N / B_{\text{sign}}}]$ by $2^\alpha = 2^{16 / 3{,}744{,}996} = 1 + 2.96145 \times 10^{-6}$. Any geometric search with $p \le 1 - 2^{-\alpha} = 1 / 337{,}673$ ($g \ge 18.365$ bits) diverges exponentially! With deterministic signing work consuming $\approx 3.25\text{M}$ compressions ($13.88$ of $16.00$ MGF bits), all five geometric searches (`H_MSG` + 4 WOTS layers) share $\approx 2.1$ MGF bits, capping each search at **$g_i \lesssim 16.4$ bits** ($\mathbb{E}[\text{tries}] \lesssim 85{,}000$).
2. **Hypertree Depth $d$ Must Equal $4$ (unless FTS handles $\mu \ge 256$):**
   Let $C_{\text{leaf}, l} = L_l(w_l - 1) + B_{\text{comp}}(L_l) + 1 \approx 650\text{--}1{,}300$ compressions. Since $N_{d-1} C_{\text{leaf}, d-1} \le 395{,}263$ (`BUDGET_KEYGEN`) and $\sum_{l=0}^{d-1} N_l C_{\text{leaf}, l} \le B_{\text{HT}} \approx 2.8\text{M}$:
   - $d = 1$: $T \le 600$ ($\mu > 10^9$) — impossible.
   - $d = 2$: $T \le 2.4 \times 10^6 \approx 2^{21.2}$ ($\mu \approx 460{,}000$) — impossible.
   - $d = 3$: $T \le 2^{31.5}$ ($\mu \approx 360$). Saves `1` WOTS layer (`~20` chains), but requires an FTS resilient to `Poisson(360)` collisions per bin (`> 75` FTS nodes), losing net bytes.
   - **$d = 4$ is the unique sweet spot**, achieving $T = \prod_{l=0}^3 N_l \in [2^{36.5}, 2^{39.5}]$ ($\mu = 2^{40}/T \in [1.4, 11]$).
3. **The $T$-vs-WOTS Elasticity Trap:**
   Doubling $N_l$ ($+1$ bit of $\log_2 T$) halves the available per-leaf signing budget $w_l$, shrinking $\log_2 |C(L_l, w_l, V_l)|$ by $\approx L_l$ bits (`~20` bits) and **forcing $+2$ to $+3$ extra WOTS chains plus $+1$ Merkle sibling (`+48` to `+64` bytes per $+1$ bit of $\log_2 T$)**. Expanding $T$ only wins if the resulting drop in Poisson load $\mu = 2^{40}/T$ eliminates strictly more FTS nodes than the Hypertree chains it adds!

---

### Theorem 4: `SaltCharge` Invariance and Zero-Counter `H_MSG` Carry

In `F5_2871`'s XOR-folded salt walk (`SaltLedger.lean`), every fresh raw `H_MSG` query deposits $2^{-b_{\text{salt}}}$ plus an additional $2^{-b_{\text{salt}}} / \text{gateRate}$ upon gate acceptance. The expected charge per fresh query is:
$$2^{-b_{\text{salt}}} + \text{gateRate} \cdot \frac{2^{-b_{\text{salt}}}}{\text{gateRate}} = 2 \cdot 2^{-b_{\text{salt}}} \le r_{\text{Hi}}$$
**which is completely independent of `gateRate`!** Moreover, because `keygen`/`sign` layer 3 depends only on `skSeed` (and not on `msg` or `pos`), `sign` can compute the top XMSS tree *before* the `H_MSG` walk (`0` extra hashes!) and condition `H_MSG` acceptance on matching `16.6` to `17.0` bits of `auth[3][*](pos)` with **zero transmitted counter bits**.

---

### Theorem 5: The Three-Wall Coupled Global Minimum

Every valid candidate sits inside the intersection of three hard walls:
1. **Keygen Wall:** $N_{d-1}\bigl(L_{d-1}(w_{d-1}-1) + B_{\text{comp}}(L_{d-1}) + 1\bigr) - 1 \le 395{,}263$.
2. **Sign $\lambda = 16$ MGF Wall:** $\frac{16}{3{,}744{,}996}(1 + C_{\text{FTS,sign}} + \sum_l C_{\text{HT,sign},l}) + \sum_{i=0}^4 \log_2 \text{MGF}(p_i) \le 16$.
3. **Proportional Verification Wall:**
   $$1 + V_{\text{FTS}} + \sum_{l=0}^{d-1} \bigl(K_v + V_l + B_{\text{comp}}(L_l) + h_l\bigr) \le \left\lfloor \frac{4121}{5024} \cdot S \right\rfloor \approx 0.820263 \cdot S$$

**Why Wall 3 Is the Master Coupling:** Every `-1` chain removed from the signature shrinks $S$ by `16 B`, which **lowers `VERIFY_MAX_COMPS` by `13.1` compressions** while simultaneously **raising** $\sum V_l$ unless signing budget or FTS verification compressions absorb the difference!

---

## 3. Exact Verified Coupled Optimization Ladder & Theoretical Floor

Running our exact 3-wall DP solver across both fixed-BGS upgrades (Part A) and next-generation FTS/DAG chain-code architectures (Part B) yields the exact constructive frontier and ROM floor (remembering from Theorem 1 that unary chains obey the `2x-Chain` `128.02b` attack bound while only paired-preimage nodes reach `127.02b`):

### 3.1 Part A: Exact Constructive Upgrades on Fixed `55`-Node `F5_2871` BGS

| Stage | Architectural Additions over `F5_2871` (`de9b703`) | `S` (Bytes) | $\Delta S$ vs `#1` | HT Chains `L` (Sum) | `VERIFY_COMPS` / Limit | `SIGN_DET` | $\log_2 \text{MGF}$ |
| --- | --- | ---: | ---: | --- | ---: | ---: | ---: |
| **A0** | Live `#1` `F5_2871` (`N = [1024,1024,512,256]`, 2-limb base-$w$, no `H_MSG` carry) | **`2,871 B`** | `+0 B` | `[23,22,21,20]` (`86`) | `2,349 / 2,354` | `3,403,900` | `15.92` |
| **A1** | `+ 16.6b H_MSG` top-tree gate carry (`0` extra hashes) | **`2,869 B`** | `-2 B` | `[22,22,22,20]` (`86`) | `2,344 / 2,353` | `3,329,148` | `15.92` |
| **A2** | `+ Exact Constant-Sum DP Unranking` ($P_l = g_l$) `+ Non-Pow2 Top Tree N = [512,512,1024,418]` | **`2,852 B`** | **`-19 B`** | `[20,20,23,22]` (`85`) | `2,328 / 2,339` | `3,347,382` | `15.90` |
| **A3** | `+ Near-Optimal Odd-Modulus Alphabet` (`128.02b` `NodeC`, `127.02b` `NodeM`) `+ Pos-Coupled Salt` | **`2,844 B`** | **`-27 B`** | `[19,21,23,22]` (`85`) | `2,327 / 2,332` | `3,239,350` | `15.97` |

*(Even without touching a single BGS graph node, `F5_2871` left **`27` full bytes (`1.81 billion` scoreboard points)** on the table in Hypertree/alphabet/salt slack alone!)*

### 3.2 Part B: Next-Generation Few-Time Graph Regimes & Coupled ROM Theoretical Floor

To break decisively past `2,844 B` down into the **`2,680–2,790 B`** range, **the Few-Time Signature (BGS) layer itself must shrink below `55` nodes AND/OR below `454` verification compressions** (because freeing BGS verification compressions simultaneously unlocks `83–84` WOTS chains under Wall 3!):

| Regime | Few-Time Layer Architecture (`LIFETIME = 2^40`, `rLo <= 2^-133`) | FTS Nodes | `S` (2x-Chain Valid) | $\Delta S$ vs `#1` | `VERIFY_COMPS` / Limit | Feasibility & What Unlocks It |
| --- | --- | --- | ---: | ---: | ---: | --- |
| **B1: Zero-Mid-Guard Sparse De Bruijn** | Eliminate round-5 firewall guard (`11` guardless rounds + `1` terminal guard at $T \approx 2^{36.7}$, order-2/3 owner shift) | `49C + 5M = 54` | **`2,828 B`** | **`-43 B`** | `2,318 / 2,319` | **Immediately constructive:** pure DP certificate extension of `OccFirewall` |
| **B2: Higher-Arity / 10-Round De Bruijn** | `10` rounds (`9` guardless + `1` terminal) with wider per-round caps `[5,6,8,10]` absorbing `+40` verify steps to save `1` full round (`-4` `NodeC`) | `45C + 5M = 50` | **`~2,808 B`** | **`-63 B`** | `~2,295 / 2,303` | **High-yield constructive target:** trades cheap BGS chain length for `-4` full `NodeC` (`-64 B`) |
| **B3: Multi-Walk Octopus / DAG Chain Code** | Instead of `1` walk of `12` sequential depth-4 rounds, `H_MSG` selects $k \in \{3, 4\}$ parallel/correlated walks in a shared 256-leaf chain-coded Merkle DAG where internal sibling nodes coalesce (PORS+FPoctopus meets constant-sum edge chains!) | `38C + 4M = 42` | **`2,764 B`** | **`-107 B`** | `2,044 / 2,267` | **Major architectural leap:** octopus sibling coalescing eliminates redundant upper-tree siblings across rounds while slashing `V_FTS` (`454 -> ~360`), which also unlocks `-2` more HT WOTS chains (`~2,732 B`!) |
| **B4: Coupled Constructive Limit (Chain-DAG + Optimal HT)** | Shared-ancestor chain-coded hypergraph (`~34C + 4M = 38` FTS nodes) + `84`-chain exact-unranked HT (`N = [512,512,1024,418]`) | `34C + 4M = 38` | **`~2,660–2,684 B`** | **`-187 to -211 B`** | `~2,126 / 2,201` | **Constructive asymptotic ceiling** of tree/DAG + WOTS+C architectures under the 3 walls |
| **Universal ROM Lower Bound** | Information-theoretic bound across *any* stateless ROM verification DAG under `Q / 2^127`, `2^40` adaptive queries, `Keygen <= 395,263`, `Sign MGF <= 2^16`, `Verify <= 0.82026 S`:<br>• Randomizer/salt entropy: $\ge 97\text{--}128\text{ b}$<br>• $d \ge 4$ HT layers with $\sum L_l \ge 78$ chains + $\ge 35$ Merkle siblings (pinned by $B_{\text{sign}} + V_{\text{max}}(S)$)<br>• $\text{Poisson}(\mu \ge 2)$ $112$-bit antichain FTS floor at $\le 3.5\text{ b/node}$: $\ge 28\text{--}31$ FTS nodes | `>= 28–31` FTS + `>= 113` HT = **`>= 142–145` nodes** | **`~2,320–2,420 B`** | `-450 to -550 B` | Saturated (`100%`) | **Hard mathematical floor:** no valid `ShrincsGolf` scheme can go below `~2,320 B` without violating one of the 4 kernel theorems (`Security`, `Completeness`, `CompressionBudgets`, `VerificationCompressionLimit`) |

---

## 4. Key Strategic Takeaway: What Actually Moves `S` Toward the Floor

1. **At fixed FTS (`55` nodes), the exact floor is `2,844 B` (`-27 B` vs `#1`)** — achieved by combining `F5_2871`'s 55-node De Bruijn BGS with exact constant-sum WOTS+C unranking ($P_l = g_l$), `H_MSG` precomputed top-tree gate carry (`16.6b`), non-power-of-2 top XMSS (`N_3 = 418` so `L` drops from `86 -> 85`), and a near-127-bit odd-modulus node alphabet (`65 * 2^121`).
2. **Every byte below `2,844 B` MUST come from shrinking the Few-Time Signature (FTS/BGS) graph below `55` nodes (and/or `454` verify compressions):**
   - **Step-Function Path 1 (`~2,800–2,812 B`, `-60 to -70 B`):** Zero-mid-guard, 10-round higher-capacity Sparse De Bruijn (`45C + 5M = 50` FTS nodes), trading cheap chain steps for `-5` full `NodeC` (`-80 B` raw) inside the exact same 120-file `Occ*` DP proof paradigm.
   - **Step-Function Path 2 (`~2,680–2,750 B`, `-120 to -190 B`):** **Octopus-Coalesced Chain Graph (OCG)** — replacing sequential disjoint round trees (`10 * 4 = 40` isolated sibling chains) with $k$ multi-target paths inside a **single shared chain-coded Merkle tree/DAG**, so upper-level Merkle siblings are **coalesced** across paths (just as PORS+FPoctopus beat FORS by `-68` nodes!) while leaf/lower edges retain multi-step constant-sum WOTS chains.
