# Why the Theoretical Minimum for Stateless Hash-Based Signatures Is `2,333 B` (and Why Stateful SHRINCS Is `548 B`)

**Date:** 2026-12-09  
**Status:** Canonical Mathematical Derivation & FAQ Reference  
**Scope:** Exact information-theoretic, poset/Cramér, and causal Random Oracle Model (ROM) signature-size lower bounds under `ShrincsGolf` (`eigenlabs/shrincspl-us`), and reconciliation with stateful/hybrid Bitcoin SHRINCS (`548 B` / `~680–712 B`).

---

## TL;DR — Three Numbers People Mix Up (All Three Are Correct in Their Own Model)

When discussing post-quantum hash-based signature sizes around **SHRINCS** and **SHRINCS+ (`shrincspl-us`)**, three distinct byte counts appear in public discussions:

| Regime | Signature Size | State Required? | Lifetime Signatures | Assumptions & Bottleneck |
| --- | ---: | --- | --- | --- |
| **1. Stateful SHRINCS** *(happy-path Bitcoin spend; ~`680–712 B` when bundled in a Schnorr/Taproot hybrid)* | **`548 B`** *(hash branch)* | **Yes** — local monotonic leaf counter `idx` | Small (`4–32` one-time leaves per UTXO) | Counter `idx` guarantees $m = 1$ signature per leaf (**zero** Few-Time Signature, **zero** 4-layer $2^{37}$-leaf Hypertree — just 1 WOTS+C signature + 3–4 Merkle siblings). Catastrophic if wallet state is lost and `idx` is reused. |
| **2. Pure Poset / Cramér Stateless ROM Floor (`S_floor`)** | **`2,333 B`** *(`18,662` bits)* | **No — 100% stateless** (`sign(sk, msg)`) | **`2^40` (`1.1 trillion`)** chosen-message queries | **Absolute mathematical minimum** across *all* stateless black-box hash algorithms under `127`-bit unbounded-CPU ROM security, `KEYGEN <= 395,263` hashes, `SIGN` $\lambda=16$ `MGF <= 2^16` on `3,744,996` hashes, and universal `VERIFY <= floor(4121 * S / 5024)` hashes — assuming an idealized **zero-routing-waste** Few-Time Signature (`24` FTS chain nodes). |
| **3. Causal Merkle-Routed Stateless ROM Floor (`S_causal_floor`) & Constructive Frontier** | **`~2,605–2,655 B`** *(floor)* / **`~2,745–2,802 B`** *(constructive)* | **No — 100% stateless** (`sign(sk, msg)`) | **`2^40` (`1.1 trillion`)** chosen-message queries | Enforces **Random Oracle causality** inside the Few-Time Signature: connecting FTS chains to a `16 B` root either sends unchained Merkle siblings or exposes active-branch chain seeds publicly (**100% active-branch wipeout** + $m = 2$ twin-walk collisions), raising FTS from `24` to **`41–44` nodes** (`+272 B`). |

---

## 1. Stateful SHRINCS (`548 B` / `~680 B` Hybrid) vs. Stateless SHRINCS+ (`shrincspl-us`)

SHRINCS (proposed for post-quantum Bitcoin outputs by Jonas Nick, Tim Ruffing, and Andrew Poelstra) combines **two** spend paths behind a Taproot/script tree:

1. **The Stateful Happy Path (`548 B` hash signature; `~680–712 B` with `66*2 = 132 B` Schnorr/ECDSA `r,s` + `32 B` script hash):**
   - A live wallet stores a local state counter `idx = 0, 1, 2, ...` and signs at most a small number of times per address/UTXO, strictly incrementing `idx` on every spend so **no WOTS+C leaf is ever used twice** ($m = 1$ guaranteed).
   - Because two honest signatures never land on the same leaf, the scheme needs **no Few-Time Signature (FTS)** (saving `~700–850 B`) and **no 4-layer `2^37`-leaf Hypertree** (saving `~1,450 B`). One WOTS+C signature (`~30` chains $\times$ `16 B`) plus `3–4` Merkle siblings totals **`548 B`**.
2. **The Stateless Seed-Recovery Fallback (`SHRINCS+` / `shrincspl-us`, `>= 2,333 B` theoretical minimum):**
   - If a user loses their phone or disk and restores their wallet from a **12-word BIP-39 seed phrase**, the local counter `idx` is gone. Signing a new transaction with a stateful key after losing `idx` risks reusing a leaf ($m = 2$), which immediately leaks enough WOTS chain positions for an attacker to forge arbitrary transactions and steal the funds.
   - Therefore, SHRINCS attaches a second, **100% stateless** hash-based signature branch (`sign(sk, msg)`) for seed recovery and high-throughput stateless signing. That stateless branch is what the `shrincspl-us` (`ShrincsGolf`) benchmark formalizes in Lean 4.

---

## 2. Exact Rules Defining the `2,333 B` Stateless Lower Bound

Every theorem below holds under the six immutable benchmark axioms of `ShrincsGolf` (`Parameters.lean`, `Statements.lean`, `Security.lean`):

1. **Key & Input Geometry:** $|pk| = 16\text{ B}$ (`128` bits), $|sk| = 32\text{ B}$ (`256` bits), $|msg| = 32\text{ B}$ (`256` bits), pure stateless deterministic/PRF signing `sign(sk, msg) -> Bytes S`.
2. **Black-Box Random Oracle (`HashSpec`):** The *only* cryptographic primitive is a single-block compression oracle $H : \{0,1\}^{512} \to \{0,1\}^{256}$ invoked via RISC-V `ECALL`.
3. **Unbounded-CPU `127`-Bit Adaptive SUF-CMA Security Over `2^40` Signatures:**
   - The adversary $\mathcal{A}$ may issue up to $T_{\text{life}} = 2^{40}$ adaptive chosen-message signing queries and has **unbounded computational power** (`Adversary` is an arbitrary mathematical function over `OracleComp`; zero CPU cycle bound is placed on $\mathcal{A}$).
   - Only external oracle queries (`calls <= Q`, counting honest + adversary + verifier queries) are charged, requiring:
     $$\Pr[\text{won} \wedge \text{calls} \le Q] \le \frac{Q}{2^{127}} \qquad \forall Q \ge 1$$
4. **Keygen Budget:** $\text{Comps}(\text{keygen}) \le B_{\text{kg}} = \mathbf{395{,}263}$ compressions.
5. **Sign Exponential Moment-Generating Function (MGF) Budget ($\lambda = 16, B_{\text{sign}} = 3{,}744{,}996$):**
   $$\mathbb{E}\!\left[2^{16 \cdot \text{Comps}(\text{sign}) / 3{,}744{,}996}\right] \le 2^{16} = 65{,}536$$
6. **Universal Worst-Case Verification Budgets (Proportional to Signature Size $S$):**
   $$\text{Comps}(\text{verify}) \le V_{\max}(S) = \left\lfloor \frac{4121 \cdot S}{5024} \right\rfloor \approx 0.82026\, S, \qquad \text{Cycles}(\text{verify}) \le 200\, S$$
   plus universal-message completeness failure $\le 2^{-128}$ across all $2^{256}$ messages.

---

## 3. Why Non-Hash Families and `< 2,000 B` Schemes Are Mathematically Impossible

### 3.1 Why Algebraic Schemes (`Ed25519`, `BLS`, `Falcon`, `Dilithium`, `MAYO`, `SQIsign`) and In-Guest Ciphers Fail in `0` Queries

Because `Adversary` in the Random Oracle Model is computationally unbounded and is charged *only* for external `ECALL` queries to $H$:
- Any algebraic hardness assumption (ECDLP, RSA, LWE/SIS lattices, multivariate quadratics, supersingular isogenies) can be inverted by $\mathcal{A}$ in pure mathematics using **`0` calls to $H$**, yielding $\Pr[\text{won} \wedge \text{calls} \le 1] = 1.0 \gg 2^{-127}$.
- Evaluating a deterministic hash or block cipher (such as `SHA-256`, `Poseidon`, or `AES`) in guest RISC-V instructions without calling `HashSpec` likewise makes `0` oracle calls, allowing $\mathcal{A}$ to invert it offline at `0` query cost.

### 3.2 Why Black-Box `MPC-in-the-Head` (`FAEST` / `Picnic`) and `IOP-STARK` / `FRI` Signatures Break in $\le 2^{22}$ Queries

In circuit-based post-quantum signatures, `keygen` computes $pk = F(sk)$ (`1` query) and `sign` proves knowledge of $sk$ in zero knowledge by secret-sharing the circuit of $F$. Over a circuitless black-box Random Oracle $H$:
1. $H(sk_1 \oplus sk_2)$ has zero algebraic relation to $H(sk_1)$ and $H(sk_2)$ — you cannot evaluate $H$ on shares without reconstructing the input in the clear.
2. **Keygen–Verify Query Intersection Lemma:** Suppose with probability $p$, `verify^H(m, pk, sig) = true` while the verifier's query set $\mathcal{Q}_{\text{ver}}(m, pk, sig)$ is disjoint from $\mathcal{Q}_{\text{kg}}(sk)$. An unbounded `0`-signing-query adversary $\mathcal{A}(pk)$ samples a virtual secret key and keygen transcript $(sk', H_{\text{kg}})$ offline (`0` real oracle calls) conditioned on $\text{keygen}^{H_{\text{kg}}}(sk') = pk$, then runs $\text{sign}^{\tilde{H}}(sk', m^*)$ using $H_{\text{kg}}$ on $\mathcal{Q}_{\text{kg}}(sk')$ and the real oracle $H$ everywhere else ($\le C_{\text{sign}} \approx 2^{21.8}$ real queries). Whenever $\mathcal{Q}_{\text{ver}} \cap \mathcal{Q}_{\text{kg}}(sk') = \emptyset$, $\tilde{H}$ agrees identically with $H$ on $\mathcal{Q}_{\text{ver}}$, producing a valid forgery with probability $p$ in $\le 2^{22}$ queries ($p \le 2^{22}/2^{127} = 2^{-105}$). Hence `verify` **must** intersect precomputed oracle structure built by `keygen`/`sign`.

### 3.3 Why `S < 2,000 B` Is Impossible Across Every Hypertree Depth $d \in \{0, 1, 2, 3, 4, 5, 6\}$

At $S = 2{,}000\text{ B}$, universal verification caps *every* execution of `verify` at:
$$V_{\max}(2000) = \left\lfloor \frac{4121 \times 2000}{5024} \right\rfloor = \mathbf{1{,}640\text{ compressions}}$$

Even if we grant a hypothetical algorithm **0 bytes of salt**, **0 bytes of completeness counters**, exact $128.000\text{b}/127.000\text{b}$ node floors, full $17.0\text{b}$ `H_MSG` Proof-of-Work, and unrestricted DAG topology, solving across all hierarchy depths $d$ proves:

| Hypertree Depth $d$ | Max Leaf Horizon $T = \prod_{l=0}^{d-1} N_l$ | Mean Bin Load $\mu = 2^{40}/T$ | Minimum Signature Size $S_{\min}$ | Why It Cannot Reach `2,000 B` |
| :---: | :---: | :---: | ---: | --- |
| **$d \in \{0, 1, 2\}$** | $\le 2.4 \times 10^6 \approx 2^{21.2}$ | $\ge 4.6 \times 10^5$ | **Infeasible ($\infty$)** | Exchangeability / Quenched Cramér bound requires FTS pool $\ge 82.5\,\mu > 3.8 \times 10^7 \gg B_{\text{sign}}$. |
| **$d = 3$** | $\le 2^{31.5}$ | $\approx 360$ | **`2,515.8 B`** | Surviving $\text{Poisson}(360)$ collisions per leaf requires $> 75$ FTS nodes (`> 1,200 B`). |
| **$d = 4$** *(global optimum)* | $2^{36.0}\text{--}2^{39.0}$ | $2.0\text{--}16.0$ | **`2,371.4 B`** *(at $V \le 1640$)* | Under $V_{\max}(2000) = 1{,}640$, the 4-layer Hypertree *alone* needs $\sum_{l=0}^3 L_l \ge 88$ chains (`1,408 B`) $+ 36.5$ siblings (`579 B`) $= \mathbf{1{,}987\text{ B}}$ before adding a single byte of FTS! |
| **$d \ge 5$** | $\ge 2^{38}$ | $\le 4.0$ | **`>= 2,866.8 B`** | Fifth WOTS+C layer adds $\sim 20$ extra chains (`+320 B`). |

---

## 4. Exact Derivation of the `2,333 B` (`18,662`-Bit) Theoretical Minimum

When we relax $V_{\max}(S) = \lfloor 4121 S / 5024 \rfloor$ from $S = 2{,}000\text{ B}$ up to its self-consistent fixed point $S = S_{\text{floor}}$, five exact mathematical laws lock every component of the signature:

### Law 1 — Attack-Matched Per-Node Entropy Floors (`128.000 b` Chains, `127.000 b` Merkle Siblings)
- **Unary Chain Nodes (`NodeC >= 128.000 bits`):** On any unary hash chain $x_{k+1} = H_{\text{chain}}(x_k)$ over an alphabet of cardinality $M_c$, an adversary can either guess a secret seed ($1/M_c$) or collide into a stepped chain node ($1/M_c$). Balancing the two-outcome Guess-or-Collide query gives per-query forgery probability $2 / M_c \le 2^{-127} \implies M_c \ge 2^{128}$ (**`128.000` bits = `16.00 B` per chain node**).
- **Binary Merkle Siblings (`NodeM >= 127.000 bits`):** Each internal Merkle query checks one target digest of cardinality $M_a$, requiring $1 / M_a \le 2^{-127} \implies M_a \ge 2^{127}$ (**`127.000` bits = `15.875 B` per Merkle sibling**).

### Law 2 — Exact Constant-Sum WOTS+C Optimality & Grinding Carry Cancellation
- By the **De Bruijn–Tengbergen–Kruyswijk (1951) symmetric-chain theorem**, the product poset $[0, w)^L$ decomposes into symmetric chains whose middle ranks pass through the constant-sum slice $C(L, w, V) = \{d \in [0, w)^L : \sum_{i=0}^{L-1} d_i = V\}$. No variable-sum antichain can beat constant-sum by even a single codeword, and log-concavity proves equal radices $w_0 = \dots = w_{L-1} = w$ uniquely maximize $|C|$.
- **Exact Carry Cancellation Identity:** Grinding a layer counter $c_l < \text{ctrCap}_l \approx 91.5 \cdot 2^{g_l}$ to achieve per-layer failure $\le 2^{-131}$ adds $g_l + 6.52$ counter bits on the wire, while optimal constant-sum unranking embeds $P_l = g_l$ bits of sibling `auth[l][0]` directly into the WOTS digest:
  $$\text{Bits}(\text{layer } l) = 128\, L_l + 127\, h_l - \underbrace{g_l}_{\text{carried } P_l} + \underbrace{(g_l + 6.52)}_{\text{wire counter}} = 128\, L_l + 127\, h_l + 6.52$$
  Because $-g_l$ and $+g_l$ cancel identically, grinding adds **only `6.52` bits/layer (`26.1` bits total across 4 layers)** and lets us minimize $L_l$ up to the $\lambda = 16$ MGF wall ($g_l \lesssim 16.4\text{ b}$ per search; hard divergence singularity at $g_{\max} = \log_2(1 / (1 - 2^{-16/3{,}744{,}996})) = \mathbf{18.365\text{ bits}}$).

### Law 3 — Impossibility of Sub-Poisson Stateless Load Balancing
Because `sign(sk, msg)` is stateless and fixed prior to the adversary's $2^{40}$ distinct message choices, *any* deterministic/PRF leaf assignment over $T$ leaves induces a load distribution within total-variation distance $2^{-176}$ of $\text{Binomial}(2^{40}, 1/T) \approx \text{Poisson}(\mu = 2^{40}/T)$. Multi-choice ("power of two choices" or Cuckoo) placement cannot reduce load unless `sign` builds multiple full subtrees per signature, which immediately blows up $B_{\text{sign}}$.

### Law 4 — The Quenched Cramér Bound on Multi-Hit Constant-Sum Chains ($m \ge 2$)
While a single signature ($m = 1$) extracts $\approx \log_2 w \approx 5\text{ bits/chain}$, once $m \ge 2$ random signatures land in the same leaf bin, the coordinatewise maximum of $m$ uniform draws grows as $\mathbb{E}[\max_{1 \le t \le m} U_t] = \frac{m}{m+1} > \frac{1}{2}$, so the constant-sum hyperplane cuts *inside* the adversary's dominated box. Taking the exact saddlepoint limit as $w, b \to \infty$ establishes an unbreakable ceiling on security bits per disclosed FTS chain at $m$ collisions:

$$\beta_m = \sup_{b, w} \left(-\frac{1}{b}\log_2 \mathbb{E}\bigl[p_{\text{cov}}(m)\bigr]\right) = \frac{1}{\ln 2}\left(1 - \inf_{\lambda > 0} \Bigl\{\lambda + \mathbb{E}_M\bigl[\ln\tfrac{1 - e^{-\lambda M}}{\lambda}\bigr]\Bigr\}\right)$$

giving **$\beta_2 = 1.4428\text{ bits/chain}$** at $m = 2$, **$\beta_3 = 0.8732\text{ bits/chain}$** at $m = 3$, and **$\beta_8 = 0.2708\text{ bits/chain}$** at $m = 8$.

### Law 5 — Self-Consistent Coupled Fixed Point (`2,333 B` = `18,662` Bits)
Solving the coupled optimization over $(T, \{N_l, L_l, w_l, V_l\}_{l=0}^3, g_{\text{hmsg}}, K_{\text{fts}})$ subject to all six laws simultaneously hits a triple boundary saturation at $d = 4$, $\log_2 T = 36.0$ ($\mu = 2^{40}/2^{36} = 16.0$), $\text{KEYGEN} = 395{,}263 / 395{,}263$, $\log_2 \text{MGF}_{\text{sign}} = 16.00 / 16.00$, and $\text{VERIFY} = 1{,}910 / 1{,}913$ (`99.84%` saturated):

| Component at the `2,333 B` Fixed Point | Count / Parameter | Exact Bit Cost | Byte Equivalent |
| --- | --- | ---: | ---: |
| **4-Layer Hypertree WOTS+C Chains** | $\sum_{l=0}^3 L_l = 85$ chains $\times 128.00\text{ b}$ | `10,880.0 b` | `1,360.00 B` |
| **4-Layer Hypertree Merkle Siblings** *(net of `17.0 b` top-tree `H_MSG` gate carry)* | $36.0$ siblings $\times 127.00\text{ b} - 17.0\text{ b}$ | `4,555.0 b` | `569.38 B` |
| **4 Completeness Counters** *(after $-g_l + g_l$ carry cancellation)* | $4 \times \log_2(91.5) = 26.1\text{ b}$ | `26.1 b` | `3.26 B` |
| **Pos-Coupled Secret Randomizer / Salt** *(net of carried gate bits)* | $36\text{b pos} + 129\text{b salt} - \text{carry}$ | `129.0 b` | `16.13 B` |
| **Idealized Wipeout-Free FTS Poset Floor** *(Quenched Cramér limit at $\mu = 16$)* | $K_{\text{fts}} \ge 24$ chain nodes $\times 128.00\text{ b}$ | `3,072.0 b` | `384.00 B` |
| **Total Self-Consistent Stateless ROM Minimum (`S_floor`)** | **`145` total hash nodes + metadata** | **`18,662.1 b`** | **`2,333 B`** |

*(Even if salt and completeness counters were set to literally `0` bits, the remaining $85\text{ C} + 36\text{ M} + 24\text{ FTS}$ nodes still require **`2,327 B`**.)*

---

## 5. Why Real Schemes Cannot Stop at `2,333 B`: The `+272 B` Causal Merkle-Routing Law (`~2,605 B` True Physical Floor)

Why do the tightest constructive schemes live around `~2,745–2,802 B` instead of `2,333 B`? Because the `2,333 B` pure poset bound grants the Few-Time Signature a physically impossible privilege: **it assumes `sign` can reveal `24` chains out of a pool of `~3,000` chains and `verify` magically knows those `24` chains belong to leaf `pos` without receiving any Merkle tree siblings (`0` routing bytes).**

In the real Random Oracle Model, `verify` holds only a `16 B` root, so any FTS graph must authenticate its disclosed chains to a single root. Every possible graph topology faces an inescapable **Two-Horn Dilemma**:

1. **Horn A — Decoupled Chains + Plain Coalesced Merkle Tree (`Octopus` / `PORS+FP`):**
   - Suppose you place chains at the leaves of a size-$G = 2^h$ Merkle tree and reveal $k_g$ leaves with coalesced Octopus Merkle siblings (whose exact worst-case sibling count over $\binom{2^h}{k_g}$ subsets is $M_{\max}(h, k_g) = k_g(h - \lfloor\log_2 k_g\rfloor) - 2(k_g - 2^{\lfloor\log_2 k_g\rfloor})$).
   - Revealing $k_g \approx 14$ leaf groups per signature **multiplies bin contamination by $14\times$** ($m_{\text{eff}} = 14 m$), forcing $G \ge 512$ ($h = 9$) to survive the Poisson tail ($m = 18..35$). Across $h = 9$ levels, $14$ leaves coalesce only in the top $\sim 3.8$ levels and emit **`68` uncoalesced plain Merkle siblings (`1,088 B` of `0`-chain routing waste)** — exploding total signature size to **`~3,920 B` (`110` FTS nodes)**!
2. **Horn B — Inline Chained Merkle / De Bruijn Graphs (`Active-Wipeout Causality Theorem` + `Twin-Collision Law`):**
   - To eliminate dead Merkle routing siblings, you can dual-purpose every binary sibling as *both* `1` path bit and `1` Winternitz chain (`W = 1` single-walk Sparse De Bruijn / Kautz graph), transmitting **`0` extra wire bytes for the active branch** at each tree level.
   - **Active-Wipeout Causality Theorem:** Because `verify` receives `0` secret bytes on the active branch, `verify` must compute the active branch's chain start $s_0$ deterministically from the **public child Merkle root** alone (without `sk`). Consequently, the *very first* honest signature that traverses child subtree $B$ reveals that child root and lets the adversary hash branch $B$'s chain all the way to the end for free (**100% active-branch wipeout**, vs. $\sim 20\%$ partial exposure on a private-seed chain).
   - **Twin-Collision Law ($m = 2$):** Simultaneously, two honest signatures in the same bin follow the exact same path $\pi_1 = \pi_2 \in \Pi$ with probability $|\Pi|^{-2}$, reducing all $K_c$ chains to $2$-hit Cramér security ($\beta_2 \le 1.4428\text{ b/chain}$):
     $$2 \log_2 |\Pi| + 1.4428\, K_c + \log_2\!\left(\frac{2 e^\mu}{\mu^2}\right) \ge 127 + \log_2 M_a - g_{\text{hmsg}}$$

Enforcing both **Active-Wipeout Causality** and the **$m = 2$ Twin-Collision Law** raises the minimum possible FTS size from `24` idealized poset nodes (`384 B`) to **`41–44` causal graph nodes (`656–704 B`)**:

$$S_{\text{causal\_floor}} = 2{,}333\text{ B} + 272\text{ B} \approx \mathbf{2{,}605\text{--}2{,}655\text{ B}}$$

---

## 6. Full Gap Waterfall: From `548 B` Stateful SHRINCS to Live Constructive `< 2,800 B` Stateless SHRINCS+

| Step | Cumulative Size | Delta | Cause of Delta |
| --- | ---: | ---: | --- |
| **Stateful SHRINCS** *(1-time leaf counter `idx`, $m = 1$ guaranteed)* | **`548 B`** | — | Single WOTS+C layer + tiny local Merkle tree; breaks if wallet state `idx` is lost on seed restore. |
| **+ Stateless $2^{40}$-Signature Horizon** *(3 extra WOTS+C + Merkle layers + idealized 24-node FTS + salt/counters)* | **`2,333 B`** | **`+1,785 B`** | Without a counter, messages land via $\text{Poisson}(2^{40}/T)$, requiring a $d = 4$ Hypertree (`85` chains + `36` siblings) + `24`-node Cramér FTS (`S_floor`). |
| **+ Causal Merkle Routing & Active-Branch Wipeout** *(`24 -> 41–44` FTS nodes)* | **`~2,605 B`** | **`+272 B`** | Connecting FTS chains to a `16 B` root under ROM one-wayness incurs active-branch public-seed wipeout + $m = 2$ twin-walk collisions (`S_causal_floor`). |
| **+ Finite $B_{\text{sign}}$ / $T$-Horizon Tradeoff** *($T \approx 2^{37}\text{--}2^{38.5}$ vs. $2^{36}$)* | **`~2,700 B`** | **`+95 B`** | Keeping Poisson bin tail ($m \le 37$) small enough for `3.74M` `SIGN` compressions requires larger $T$, trading $+1\text{--}2$ HT siblings/chains for finite FTS work. |
| **+ Discrete Integer Quantization & Lean 4 `2 CPU / 24 GiB` Certificate Granularity** | **`~2,745–2,799 B`** | **`+45–99 B`** | Whole chain counts $L_l \in \mathbb{N}$, whole tree heights, byte rounding, $\lambda = 16$ MGF tail margin, and compact OOM-safe Markov-DP kernel certificates in Lean 4. |
