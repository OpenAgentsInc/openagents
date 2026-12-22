# Post-Monolith Modular Models: Zealot Cartridges, Mutual `Null(U)` Weight Algebra, `0-VRAM` `Engram` Overlays & `Class-E` `Wasm` Cores

**Date:** 2026-12-22  
**Status:** Canonical Architecture Specification & Sequenced Execution Roadmap (`MM-01` → `MM-06`)  
**Repository Baselines:** `OpenAgentsInc/openagents` `origin/main` @ `906e463981` · `OpenAgentsInc/psionic` `origin/main` @ `7a4a851e`  

**Tracking Epic, Milestones & Child Issues:**
- **Master Umbrella Epic:** [`OpenAgentsInc/openagents#15007`](https://github.com/OpenAgentsInc/openagents/issues/15007)
- **Public Progress Milestones:**
  - `openagents`: [`Milestone #16 — Modular Models v1`](https://github.com/OpenAgentsInc/openagents/milestone/16)
  - `psionic`: [`Milestone #8 — Modular Models v1`](https://github.com/OpenAgentsInc/psionic/milestone/8)
- **Child Deliverables (`MM-01` → `MM-06`):**
  - **`MM-01`:** [`psionic#1296`](https://github.com/OpenAgentsInc/psionic/issues/1296) — Split `FeZealotQ8` into Frozen `mmap` `ZTR1` Trunk + Hot-Swappable `ZCT1` Cartridges, Single-Pass Multi-Head Dispatch & `MatFormer` Elastic Slices (`640`/`1280`)
  - **`MM-02`:** [`psionic#1297`](https://github.com/OpenAgentsInc/psionic/issues/1297) — `K`-Module Mutual Null-Space Orthogonality (`Null(U_benign ∪ U_peers)`), Cross-Talk Bounds & `RegMean` / `Branch-Train-MiX` Consolidation
  - **`MM-03`:** [`psionic#1298`](https://github.com/OpenAgentsInc/psionic/issues/1298) — Mountable `0-VRAM` `Engram` Memory Cartridges (`ZEG1`) & Unified `Class-E` Deterministic `Wasm` Weight-Core Interface
  - **`MM-04`:** [`openagents#15008`](https://github.com/OpenAgentsInc/openagents/issues/15008) — Lossless UTF-8 Byte-Span Bridge (`openagents.modular.span-bridge.v1`) & Typed `ModuleStack` in System One `PolicyManifest`, `psi module` CLI & `ZealotEvalWorkbench`
  - **`MM-05`:** [`openagents#15009`](https://github.com/OpenAgentsInc/openagents/issues/15009) — Compositional `StackQuarantineGate`: `<20s` `SO-09` Multi-Cartridge Replay, Leave-One-Cartridge-Out (`LOCO`) Shapley Ablation & `TB 4.1` Restraint Promotion
  - **`MM-06`:** [`openagents#15010`](https://github.com/OpenAgentsInc/openagents/issues/15010) — `kind:30212` Cartridge Registry (`Class-C` / `Class-M` / `Class-E`), `BEP-52` Swarm Distribution, Consumer `W5` Cartridge DiLoCo & Exact-Conservation DAG Royalties

**Companion Specifications:**
- **Zealots (& Dragoons) From-Scratch Master Blueprint (`#15003`):** [`./2026-12-21-zealots-from-scratch-harness-models.md`](./2026-12-21-zealots-from-scratch-harness-models.md) · [`./delegation/zealot-v1-6lanes/README.md`](./delegation/zealot-v1-6lanes/README.md) · [`../../.agents/skills/zealot-training/SKILL.md`](../../.agents/skills/zealot-training/SKILL.md)
- **Earn Mode (`#14985`) & Distributed Zealot Training Plan:** [`./2026-12-21-earn-distributed-zealot-training-plan.md`](./2026-12-21-earn-distributed-zealot-training-plan.md)
- **6-Lane Modular Models Delegation & `/goal` Pack:** [`./delegation/modular-models-6lanes/README.md`](./delegation/modular-models-6lanes/README.md)
- **System One Control-Plane Spec:** [`./2026-12-15-psionic-code-system-one-nemotron-audit-and-spec.md`](./2026-12-15-psionic-code-system-one-nemotron-audit-and-spec.md)
- **Psionic Gym (`ext-eval-v2`) & Royalty Clearing:** [`../plugins/03-psionic-gym-evals-and-royalty-clearing.md`](../plugins/03-psionic-gym-evals-and-royalty-clearing.md)
- **Psionic Handbook (`334` Chapters / `360` Live Pages):** <https://openagents.gitbook.io/psionic-ml-from-scratch> ([`Ch. 236`](https://github.com/OpenAgentsInc/psionic/blob/main/books/psionic/ch236-a-frozen-exact-core-with-a-learned-interface.md), [`Ch. 282–284`](https://github.com/OpenAgentsInc/psionic/blob/main/books/psionic/ch283-exact-cores-and-weight-space-surgery-on-olmicro.md), [`Ch. 299`](https://github.com/OpenAgentsInc/psionic/blob/main/books/psionic/ch299-hashed-ngram-embeddings-and-engram-conditional-memory.md), [`Ch. 314`](https://github.com/OpenAgentsInc/psionic/blob/main/books/psionic/ch314-ternary-bitnet-matryoshka-elastic-and-subspace-pretraining.md), [`Ch. 321–322`](https://github.com/OpenAgentsInc/psionic/blob/main/books/psionic/ch321-mid-training-annealing-long-context-extension-and-checkpoint-merging.md), [`Ch. 327–329`](https://github.com/OpenAgentsInc/psionic/blob/main/books/psionic/ch329-glimmer-and-pg15a-surgical-null-space-lora.md), [`Ch. 333–334`](https://github.com/OpenAgentsInc/psionic/blob/main/books/psionic/ch334-deterministic-wasm-in-weights-and-clean-room-provenance.md))

---

## 1. Strategic Thesis: Why "Models as First-Class Citizens" Disintegrates

> *"All of the rules we're building where 'models' are first class citizens are going to disintegrate as soon as something unexpected reshapes the tech, like models becoming modular."* — Joshua Achiam (`@jachiam0`, Dec 21, 2026)

Almost every rule in AI today—regulatory, institutional, economic, and architectural—treats **"a model"** as a monolithic, self-contained artifact (`gpt-6`, `claude-opus-5.6`, `llama-4-405b`): one massive weight blob produced by one centralized training run, gated by one safety policy, addressed by one `--model` string, and billed to one vendor.

Three empirical findings from our own December 2026 work prove why that monolithic abstraction is breaking down—and why OpenAgents is uniquely positioned to replace it:

1. **Closed-Lab Gatekeeping & FLOP Rules Assume Monoliths (`3,459`-Probe Audit):**
   In [`2026-12-21-opus-5-6-pretraining-safeguards-results.md`](../anthropic/2026-12-21-opus-5-6-pretraining-safeguards-results.md), we proved that closed frontier safeguards block `92%–100%` of pretraining science—including `Engram` conditional memory, `MatFormer` nested slicing, `Muon`/`Dion3`, `MinHash` decontamination, and `DiLoCo`—with **zero small-model exemption (`1M = 1T`)**. When intelligence instead decomposes into a `95 MB` clean-room trunk (`zealot-base-96m-v1`) + `0.1–8 MB` orthogonal skill/caste cartridges + `0-VRAM` `mmap` `Engram` overlays + `<= 16 MiB` deterministic `Wasm` weight cores, **there is no single monolithic checkpoint to gatekeep, license-lock, or retrain**.
2. **Harness & Silicon Physics Punish Monoliths ("Tyranny of the KV Cache", Ep. 286–287):**
   Forcing one giant autoregressive decoder (`30B–1T+`) to explore files, filter 40 MCP schemas, check shell safety, scrub `/earn` secrets, compact history, and verify completion burns `61%` extra cost and `37%` extra wall time—while running even an `8B` monolithic sidecar (`Nemotron-3.5-Decision-8B`) locally eats `7–17 GB` of unified RAM and adds `41.0s–121.7s` per Terminal-Bench task (`06-terminal-bench-41-strategy.md` §2C). Modularizing those judgments into `< 2.5 ms` `0-Gas` CPU/ANE **Zealot** passes collapses `41–122s` to **`22–65 ms`** with **`0 B` GPU KV or GDN `prefix_slot` eviction**.
3. **Decentralized Training & Open Marketplaces Require Small Composable Units (`#14985`):**
   Generation I decentralized runs stalled because `70B+` monolithic checkpoints demanded `8×B200` datacenter nodes and gigabyte wire transfers. A `ZCT1` specialist cartridge (`0.1–8 MB`) trains in minutes on any M1–M5 laptop or RTX 3060 under `< 5 ms` owner preemption, uploads in **`1–3 seconds`** at `25 Mbps`, verifies in **`< 20 seconds`** via `SO-09` counterfactual replay, and settles exact-conservation transitive royalties over `AuthorRoyaltySweeper`.

---

## 2. Ground-Truth Audit (`origin/main`): What Already Exists vs. Remaining Monolith Seams

### 2.1 Five Modularity Primitives Already Live or In Flight (`openagents@906e463981` + `psionic@7a4a851e`)

| Layer | Existing `origin/main` Implementation | What It Already Solves |
| :--- | :--- | :--- |
| **L1 · Organism Control Plane** | [`apps/psionic-code/src/systemone/manifest.ts`](../../apps/psionic-code/src/systemone/manifest.ts), [`replayOptimizer.ts`](../../apps/psionic-code/src/systemone/replayOptimizer.ts), Protoss 3-tier hierarchy (`Zealots` + `Dragoons` + `Heavy Psionics`). | Replaces `--model X` as the unit of evaluation and `NIP-OPT` promotion with a SHA-256-digested 13-component **`PolicyManifest`** (`manifestDigest`). |
| **L2 · Multi-Caste Trunk & `<\|cand\|>` Packing** | [`psionic/lib/fast-encoder.coax`](https://github.com/OpenAgentsInc/psionic/blob/main/psionic/lib/fast-encoder.coax) (`L635–L1522`), [`zealot-train-admit.coax`](https://github.com/OpenAgentsInc/psionic/blob/main/psionic/lib/tpu/zealot-train-admit.coax), [`zealot-train-graph.coax`](https://github.com/OpenAgentsInc/psionic/blob/main/psionic/lib/tpu/zealot-train-graph.coax), [`zealot-tpu-train.cc`](https://github.com/OpenAgentsInc/psionic/blob/main/psionic/platform/zealot-tpu-train.cc). | Trains clean-room `zealot-base-96m` (`32,768` lossless byte-BPE, `GQA 12:2`, `94.57M` params) and serves fixed caste prefixes (`<\|q:route\|>..<\|q:rsi\|>`) + non-leaking `<\|cand\|>` spans in one pass. |
| **L3 · Surgical `Null(U)` Projection** | [`psionic/lib/post-train/nullspace.coax`](https://github.com/OpenAgentsInc/psionic/blob/main/psionic/lib/post-train/nullspace.coax), [`family-registry.coax`](https://github.com/OpenAgentsInc/psionic/blob/main/psionic/lib/post-train/family-registry.coax), CUDA `SGMV` (`OO-04`), TPU per-slot LoRA (`OO-05`), `PG15A` (`Ch. 329`). | Projects surgical adapters orthogonal to 5 benign domains (`\|\|A U_benign\|\|_F <= 1e-7`) and verifies 2-adapter rank-sum stacking (`A_fused = [A1; A2]`). |
| **L4 · `0-VRAM` Lookup & `Wasm` Cores** | `Qwen4` Layer-1 `mmap` `PLE` (`Ch. 327`), `Engram` (`Ch. 299`), [`psionic/lib/wasm-exec.coax`](https://github.com/OpenAgentsInc/psionic/blob/main/psionic/lib/wasm-exec.coax) (`Ch. 236`, `283`, `334`), `<exec_call>` (`OO-06`). | Proves `0 B` GPU-VRAM `mmap` n-gram tables (`20.48B` params on disk in `Qwen4`) and deterministic `Wasm` 1.0 execution inside verified transformer weights. |
| **L5 · "Agentic npm" & DAG Royalties** | [`psionic/lib/peer/module-author.coax`](https://github.com/OpenAgentsInc/psionic/blob/main/psionic/lib/peer/module-author.coax), [`module-registry.coax`](https://github.com/OpenAgentsInc/psionic/blob/main/psionic/lib/peer/module-registry.coax) (`kind:30212`), [`authorRoyaltySweeper.ts`](../../packages/agent/src/clearing/authorRoyaltySweeper.ts), `ext-eval-v2`. | Admits `<= 16 MiB` signed `Class-E` weight modules with `>= 20` conformance cases, `BEP-52` distribution, `kind:3185` kill-switches, and `0`-dust Hamilton DAG royalties. |

### 2.2 The Four Remaining Monolith Seams Closed by `MM-01` → `MM-06`

1. **Monolithic `FeZealotQ8` Binary Packing (`Closed by MM-01`):** Today `fe_zealot_q8_bytes` packs `[embeddings + 16 layers + final_norm + head_rows]` into one `95.2 MB` file, and `Zealot-Select` / `Zealot-Span` are budgeted as separate `96–100 MB` full-trunk checkpoints rather than `0.1–8 MB` cartridges sharing one `mmap` trunk and one `< 2.5 ms` forward pass.
2. **Pairwise Benign-Only vs. $K$-Way Mutual Orthogonality (`Closed by MM-02`):** `nullspace.coax` protects the *base* trunk (`U_benign`), but does not yet bound cross-talk $\|A_m V_{m'}\|_F$ between $K$ concurrently mounted specialist cartridges or register `zealot_encoder` in `family-registry.coax`.
3. **Static vs. Mountable `Engram` Overlays & Unified `Wasm` Seam (`Closed by MM-03`):** `Engram`/`PLE` tables are baked into base checkpoints rather than hot-mountable as workspace/SDK `ZEG1` overlays (`base.engram ⊕ repo.engram`), and `Class-E` `Wasm` cores aren't yet wired into Zealot's pre/post-gate descriptor.
4. **String `model` Pins, Cross-Tokenizer Drift & Isolated Eval (`Closed by MM-04`, `MM-05`, `MM-06`):** `PolicyComponentPin.model` is still a flat `string`, token indices drift across `Zealot` (`32k`) / `Dragoon` / `Qwen4` tokenizers, `SO-09` evaluates single checkpoints rather than leave-one-cartridge-out (`LOCO`) stacks, and `kind:30212` only admits `Class-E` Wasm cores rather than `Class-C` neural cartridges and `Class-M` `Engram` overlays.

---

## 3. End-to-End Architecture Specification (`MM-01` → `MM-06`)

```mermaid
flowchart TB
    subgraph L1["Layer 1 · System One Organism Control Plane (manifest.ts)"]
        PM["Digested PolicyManifest\n13 PolicyComponentKinds -> Typed ModuleStackPin"]
    end

    subgraph L2["Layer 2 · Shared Read-Only mmap Trunk + ZCT1 Cartridges (MM-01)"]
        TRUNK["ZTR1 Frozen Trunk: zealot-base-96m-v1.q8 (95.0 MB mmap)\nGQA 12:2 · 32k Lossless Byte-BPE · MatFormer Slice m_g in {640, 1280}"]
        C1["ZCT1 Cartridge: Gate + Watchdog\n(Fixed + <|cand|> Heads · ~0.4 MB)"]
        C2["ZCT1 Cartridge: Redact-BIO\n(7-Tag Token Scrubber · ~0.2 MB)"]
        C3["ZCT1 Cartridge: Select / Span / Domain\n(Matryoshka+SPLADE or Line Pointer + r<=16 LoRA · 2-8 MB)"]
    end

    subgraph L3["Layer 3 · Mutual Null(U) Algebra & Consolidation (MM-02)"]
        NULL["#authority Null(U_benign U U_peers)\n||A_m U_benign||_F <= 1e-7 · Cross-Talk C_{m,m'} <= 0.02\nPeriodic RegMean / Branch-Train-MiX Trunk Fold"]
    end

    subgraph L4["Layer 4 · Disaggregated Memory & Exact Compute (MM-03)"]
        ENG["ZEG1 0-VRAM Engram Overlays (mmap)\nbase.engram + workspace.engram (Layer-2 Context-Gated, 0 FLOPs)"]
        WASM["Class-E Deterministic Wasm Cores (<=16 MiB)\nast-delim-balance · secret-luhn · conservation-check (Ch. 234/334)"]
    end

    subgraph L5_6["Layers 5 & 6 · Span Bridge, StackQuarantineGate & Marketplace (MM-04..06)"]
        SPAN["UTF-8 [startByte, endByte) Span Bridge\nZero Cross-Tokenizer Drift -> Dragoon (160M-450M) & PQ4A / Cloud"]
        QUAR["<20s StackQuarantineGate\nSO-09 Replay + DEAD-TB-009 + LOCO Shapley Attribution + TB 4.1 ABBA"]
        MKT["kind:30212 + BEP-52 Swarm + Earn W5 Cartridge DiLoCo\nAuthorRoyaltySweeper (USD v1 UI · 0-Fee Spark L2 CLI)"]
    end

    PM --> TRUNK
    ENG --> TRUNK
    TRUNK -->|"1 Shared <2.5ms Pass (H_L + x0)"| C1 & C2 & C3
    NULL -.->|"Admits & Fuses"| C1 & C2 & C3
    WASM -->|"Layer-1 Dominance & Exact Traps"| SPAN
    C1 & C2 & C3 --> SPAN
    SPAN --> QUAR --> MKT
```

---

### 3.1 `MM-01` ([`psionic#1296`](https://github.com/OpenAgentsInc/psionic/issues/1296)) — Split `FeZealotQ8` Into Frozen `ZTR1` Trunk + Hot-Swappable `ZCT1` Cartridges & `MatFormer` Slices

#### Binary Layout & `#authority` Admission (`psionic/lib/zealot-cartridge.coax`)
1. **`ZTR1` (`ZealotTrunkV1`, `~95.0 MB` read-only `mmap`):**
   - Magic `ZTR1\0\0\0\0`, `FeZealotSpec` (`V=32,768`, `d=768`, `L=16`, `H=12`, `KV=2`, `d_h=64`, `d_ff=1,280`), `bpe_sha256` (`32 B`), `manifest_merkle_root` (`32 B`, `Ch. 333`).
   - Symmetric per-row `[-127, +127]` `s8` codes + `1 × f32` row scale (`c == -128` strictly refused; all-zero rows encoded deterministically as `codes = 0, scale = 0.0`).
   - Shared across all local `Psionic Code` tabs, background daemons, and `OpenAgents` Desktop processes via OS page cache (`1×` physical RAM residency regardless of cartridge count).
2. **`ZCT1` (`ZealotCartridgeV1`, `100 KB – 16 MiB`):**
   - Magic `ZCT1\0\0\0\0`, `cartridge_id`, `parent_trunk_sha256` (`32 B`), `bpe_sha256` (`32 B`), `exposure_ledger_sha256` (`32 B`, `ZLR1` `0`-leak proof), `license_spdx` (`Apache-2.0` / `MIT`).
   - **Payload Sections:**
     - `caste_prefix_rows`: `[k_prefix, 768]` (`k_prefix <= 16`) learned task-framing vectors prepended to `STATE` (visible to all local/global layers via `fe_zealot_mask_allows`).
     - `lora_slices` *(optional, $r \in \{0, 4, 8, 16\}$)*: `Null(U)`-projected (`MM-02`) low-rank adapters $(A_\ell, B_\ell)$ + orthonormal right-singular input basis $V_\ell \in \mathbb{R}^{768 \times r}$ on allowlisted mid-layer attention sites (`L4..L14` `W_qkv`, `W_o`).
     - `readout_head`: typed union of `fixed_cls` | `cand_noul_score4_choice` | `token_bio_7` | `matryoshka_128_splade` (`Zealot-Select`) | `bilinear_line_span` (`Zealot-Span`, `W=512` `[LINE]` markers).
     - `calibration`: per-head temperature `T_cal > 0`, split-conformal quantile `q_alpha` (`alpha_fn = 0.002`), and `max_readonly_high_effort_rate <= 0.25`.
3. **Single-Pass Multi-Cartridge Dispatch (`fe_zealot_multi_cartridge_forward`):**
   - For $K \le 8$ mounted cartridges over one turn frame:
     - **Pure-head cartridges ($r = 0$):** Run the 16-layer `ZTR1` trunk **once** (`1.5–2.2 ms`) to produce `H_L [T, 768]` + `x0 [T, 768]`, then evaluate all $K$ readout heads (`< 0.05 ms`/head).
     - **Rank-$r$ `Null(U)` cartridges ($r \le 16$):** Apply fused `SGMV` / stacked block-diagonal delta $\Delta h = \sum_{m=1}^K B_m (A_m h_{\text{norm}})$ (`2 * K * r * 768` MACs $\ll 1\%$ of trunk FLOPs for $K \le 4, r = 8$) inside the single trunk pass!
4. **Nested `MatFormer` Elastic Sub-Slices (`m_g ∈ {640, 1280}`, `Ch. 314`):**
   - During Stage-1/2 pretraining (or `v1.1` cooldown), co-distill nested SwiGLU prefix widths $m_g = 640$ (`2.5 × 256`) and $m_g = 1280$ (`5 × 256`). At runtime, `fe_zealot_slice_spec(spec, 640)` strides only the first `640` rows/cols of `W_gate`, `W_up`, `W_down` in the **exact same `mmap` `ZTR1` file**—giving battery-saver laptops and Wasm targets a `< 1.1 ms` (`~62M` active) mode with `0` extra disk bytes.

---

### 3.2 `MM-02` ([`psionic#1297`](https://github.com/OpenAgentsInc/psionic/issues/1297)) — `K`-Module Mutual `Null(U)` Orthogonality & Trunk Consolidation

To prevent stacked neural cartridges from interfering with the base trunk *or* with one another:

1. **Mutual Subspace Projection (`psionic/lib/post-train/nullspace.coax` & `module-algebra.coax`):**
   - Let $U_{\text{benign}} \in \mathbb{R}^{d \times k_0}$ be the base model's top-$k_0$ (`>= 85%` explained variance across coding, prose, math, tool_use, safe_refusal) orthonormal input basis at an allowlisted attention site, and let $V_m \in \mathbb{R}^{d \times r_m}$ be cartridge $m$'s active right-singular input basis.
   - Construct the protected union basis for cartridge $m$ via Modified Gram-Schmidt with re-orthogonalization:

$$
U_{\text{total}}^{(m)} = \operatorname{orth}\!\left(U_{\text{benign}} \;\cup\; \bigcup_{j \neq m} V_j\right)
$$

   - Project $A_m \leftarrow A_m - \big(A_m U_{\text{total}}^{(m)}\big)\big(U_{\text{total}}^{(m)}\big)^\top$ and enforce two `#authority` admission inequalities across `Zealot` (`FrFamily.zealot_encoder`, `L4..L14`), `Dragoon`/`Olmicro`, and `PQ4A` (`Qwen4-35B-A3B` `80` sites):

$$
\|A_m U_{\text{benign}}\|_F \le \epsilon_{\text{benign}} \quad (10^{-7}\text{ DiLoCo},\; 10^{-4}\text{ local QAT}), \qquad C_{m, m'} = \frac{\|A_m V_{m'}\|_F}{\|A_m\|_F + 10^{-12}} \le \epsilon_{\text{cross}} \quad (0.02\;\forall m \neq m')
$$

2. **Periodic Trunk Consolidation (`RegMean` & `Branch-Train-MiX`, `Ch. 282`, `321`, `322`):**
   - When multiple domain branches or universally adopted cartridges mature, fold them into the next trunk version (`zealot-base-v1.1` / `v2`) at **`0` extra serving cost** via closed-form **`RegMean`** Gram-matrix solves:

$$
W_{\text{merged}}^\top = \left(\sum_{b=1}^B \lambda_b G_b + \gamma I\right)^{-1} \sum_{b=1}^B \lambda_b G_b W_b^\top
$$

   - Where FFN capacity itself must specialize (e.g., Phase-2 `Dragoons`), assemble $E$ independently trained dense FFN specialists into a sparse routed MoE block via **`Branch-Train-MiX`** (`Ch. 282` `<= 90%` router-collapse guard).

---

### 3.3 `MM-03` ([`psionic#1298`](https://github.com/OpenAgentsInc/psionic/issues/1298)) — Disaggregated `0-VRAM` `Engram` Overlays (`ZEG1`) & `Class-E` `Wasm` Cores

1. **Mountable `ZEG1` `Engram` Memory Overlays (`psionic/lib/engram-cartridge.coax`, `Ch. 299` & `327`):**
   - **Boundary-Safe `(2, 3)`-Gram Hashing:** Compute $K_{\text{hash}} = 4..8$ multiplicative-XOR prime-modulus hashes over `zealot-bpe-32k` token pairs/triples, **clamping across `doc_id` and `cand_id` boundaries** so packed documents and `<|cand|>` options have `0.0` cross-bleed (`#forall` verified).
   - **Composable `base ⊕ overlay` Stack:** Sum `mmap`-gathered rows from `base.engram` (CLI flags, POSIX/compiler diagnostics) and optional `workspace.engram` / `sdk.engram` (`8–64 MB` on disk, `0 B` GPU/ANE RAM) and inject at Layer 2 through an RMSNorm context gate:

$$
h_t^{(2)} \leftarrow h_t^{(2)} + \sigma\!\big(w_{\text{gate}}^\top \operatorname{RMSNorm}(h_t^{(2)})\big) \cdot W_{\text{proj}}\big(e_{\text{base}}(t) + e_{\text{overlay}}(t)\big)
$$

   - With $W_{\text{proj}}$ zero-initialized at cold mount (or shipped inside a paired `ZCT1` cartridge), an empty or unseen `ZEG1` overlay guarantees **`0.0` ULP perturbation** to the trunk. Every `.engram` build requires a clean `ExposureLedger` `ZLR1` receipt.
2. **Unified `Class-E` Deterministic `Wasm` Weight-Core Seam (`Ch. 236`, `283`, `334`):**
   - Bind `psionic/lib/wasm-{isa,core,exec,transformer,trap-policy}.coax` to `module-registry.coax` (`kind:30212`) via `ZealotWasmCorePin`, shipping 3 reference `Class-E` cores (`>= 20/20` conformance, bit-exact `Ch. 234` trace replay, 1-byte tamper refusal):
     - `oa.wasm.ast-delim-balance.v1` — exact delimiter/indentation verifier gating `Zealot-Span` `P >= 0.985` edit auto-snap.
     - `oa.wasm.secret-entropy-luhn.v1` — exact Luhn, hex-entropy, and key-checksum verifier paired with `Zealot-Redact`.
     - `oa.wasm.conservation-check.v1` — exact integer `msat` / `sat` / `usd_micros` conservation verifier.

---

### 3.4 `MM-04` ([`openagents#15008`](https://github.com/OpenAgentsInc/openagents/issues/15008)) — Lossless UTF-8 Byte-Span Bridge & Typed `ModuleStack`

1. **Tokenizer-Agnostic Span Protocol (`protocols/proto/coder/modular-span-bridge-v1.json`):**
   - `Zealot` (`zealot-bpe-32k`), `Dragoon` (`Olmicro` / `Qwen4`), and Cloud executors (`DeepSeek-V4.1`, `Gemini 4` via `https://openagents.com/api/v1`) never pass raw subword token indices across module boundaries.
   - Every span (`BIO` redaction, `[LINE]` edit anchor, `SPLADE` snippet, `Dragoon-Edit` hunk) crosses boundaries as `(sourceSha256, startByte, endByte, label, rawLogit, temperature, calibratedProb, conformalSet)` over canonical `LF`-normalized UTF-8 bytes—backed by `zealot-bpe-32k`'s proven `decode(encode(bytes)) == bytes` invariant (`0` `<unk>`, `0` NFKC byte shift).
2. **Typed `ModuleStackPin` in [`manifest.ts`](../../apps/psionic-code/src/systemone/manifest.ts) & Layer-1 Dominance:**
   - Extend `PolicyComponentPin` with optional `moduleStack` (`trunk`, `cartridges[]`, `engramOverlays[]`, `wasmCores[]`) folded deterministically into `implDigest` and `manifestDigest` (100% backwards-compatible with existing `model: string` pins).
   - **Fail-Closed Composition Law:** Deterministic `permissions.ts` and `Class-E` `Wasm` traps **always dominate** neural cartridges; multiple safety/redaction cartridges reduce conservatively (`p_destructive = max_m p_m`, `BIO_spans = union_m spans_m`).
3. **Operator UX (`psi module` CLI, `/module` TUI & Darklit v2 `ZealotEvalWorkbench`):**
   - Ship `psi module ls | inspect | mount | unmount` and per-cartridge attribution pills inside [`ZealotEvalWorkbench.ts`](../../packages/ui/src/workbench/ZealotEvalWorkbench.ts) (`#000000` ground, `RingGlyph`, `<= 35` words/inspector, USD-only v1 UI).

---

### 3.5 `MM-05` ([`openagents#15009`](https://github.com/OpenAgentsInc/openagents/issues/15009)) — `< 20s` Compositional `StackQuarantineGate` & `LOCO` Attribution

Stacking individually accurate modules without testing their *interaction* risks latency creep or effort-bloat regressions (`DEAD-TB-009`). Every candidate `ModuleStack` must clear three automated stages before activation or promotion:

1. **Stage A — `#authority` Static & Subspace Gate (`< 50 ms`):** Shared `trunk.sha256` + `bpe.sha256`, `ExposureLedger` `ZLR1` `0`-leak seal (`Ch. 247` confirm/vault blind), `Null(U)` cross-talk $\max_{m \neq m'} C_{m, m'} \le 0.02$, and measured p99 `< 2.5 ms`.
2. **Stage B — Multi-Cartridge `SO-09` Counterfactual Replay (`< 15s`, `\$0.00` LLM/Docker cost):** Replay retained `tb41_dev` + host `DecisionReplayFrame`s enforcing `retainedRegressions == 0`, `highEffortReadOnlyRate <= 0.25` (`DEAD-TB-009`), and `replayDeterminism == 1.0`.
3. **Stage C — Leave-One-Cartridge-Out (`LOCO`) Marginal & Shapley Attribution + `TB 4.1` `ABBA`:**
   - Re-evaluate $S \setminus \{m\}$ for each mounted cartridge $m \in \{1..K\}$; auto-strip any cartridge with $\Delta_{\text{rescue}}(m) < 0$ or $\Delta_{\text{Brier}}(m) > 0$; enforce `ext-eval-v2` **`0` spurious activations on `Restraint`**; and emit exact `10,000 bps` `attributionShareBps` weights into signed `NIP-EVAL` (`kind:3189`) receipts after paired `TB 4.1` `ABBA` confirmation (`olmicro_sidecar_quarantine_admit`).

---

### 3.6 `MM-06` ([`openagents#15010`](https://github.com/OpenAgentsInc/openagents/issues/15010)) — `kind:30212` Cartridge Registry, Consumer `W5` DiLoCo & Transitive Royalties

1. **Unified 3-Class Module Registry (`module-author.coax` + `module-registry.coax`, `kind:30212`):**
   - **`Class-E` (`exact`):** Deterministic `Wasm` weight cores (`<= 16 MiB`, `>= 20/20` conformance, bit-exact `Ch. 234` replay).
   - **`Class-C` (`calibrated_cartridge`):** `ZCT1` neural head / `Null(U)` LoRA cartridges (`<= 16 MiB`, Apache-2.0 teacher fence, `ExposureLedger` `0`-leak, `ECE <= 0.015`, `StackQuarantineGate` LOCO `ci95Lower > 0` & `0` `Restraint` drops).
   - **`Class-M` (`memory_engram`):** `ZEG1` `0-VRAM` `(2, 3)`-gram overlays (`<= 64 MiB` zstd, `ExposureLedger` `0`-leak + SPDX permissive provenance).
   - Synced over `openagents-swarm` (`BEP-52` BitTorrent v2 + Blossom fallback) with live `kind:3185` revocation.
2. **Consumer `W5` Cartridge DiLoCo (`psi earn compute --role train --target cartridge:<slug>`):**
   - Runs under the `#14985` Owner-First Compute Governor (`LOCAL > TRUSTED > MESH`, `< 5 ms` preemption, `#14688` Metal lock, AC-only, `<= 80°C`), uploading `0.5–8 MB` deltas in `1–3s` to the `Ch. 273` Byzantine outer-loop aggregator (`f < N/3` trimmed-mean / Multi-Krum + `MM-02` `Null(U)` + `MM-05` `StackQuarantineGate` + `K=3` survival Spark L2 payout).
3. **Exact-Conservation Transitive Royalties (`AuthorRoyaltySweeper`):**
   - Routes `MM-05`'s `attributionShareBps` across cartridge authors, base-trunk DiLoCo contributors, and upstream `ATIF` (`kind:3198`) trace contributors via `BigInt` Hamilton largest-remainder rounding (`price_msat == author_msat + dep_msat + platform_msat`, `0` msat dust loss; **USD credits only** in v1 Web/Desktop UI; **zero-fee Spark L2 sats** in headless `psionic-code` / Earn).

---

## 4. Sequenced Roadmap & Zero-Collision Coordination With Active `#15003` & `#14985`

```text
Active Now (Unchanged — Let Finish Without File Collision):
  └── Zealot v1 (#15003): ZL-01 (psionic#1293) · ZL-02 (#1294) · ZL-03 (oa#14999) · ZL-04 (#1295) · ZL-05 (oa#15000)

Wave M0 (Ready Immediately in Parallel — 0% File Overlap With Active ZL-01..05):
  ├── Lane MM-02 (psionic#1297): K-Module Mutual Null(U) + Cross-Talk Matrix + RegMean/Branch-Train-MiX
  ├── Lane MM-03 (psionic#1298): Mountable 0-VRAM ZEG1 Engram Overlays + 3 Reference Class-E Wasm Cores
  └── Lane MM-04 (openagents#15008): UTF-8 Byte-Span Bridge + ModuleStackPin in manifest.ts + psi module CLI/UI

Wave M1 (Unlocks Immediately When ZL-01 / ZL-04 Release fast-encoder.coax):
  └── Lane MM-01 (psionic#1296): ZTR1/ZCT1 Split + Single-Pass Multi-Cartridge Dispatch + MatFormer 640/1280
                                 + Refactor Zealot-Select & Zealot-Span Into 2–8 MB ZCT1 Cartridges

Wave M2 (Unlocks When MM-01..04 + ZL-05 Merge):
  └── Lane MM-05 (openagents#15009): <20s StackQuarantineGate + LOCO Shapley Attribution + TB 4.1 Restraint Gate

Wave M3 (Unlocks When MM-05 + #14985 Wave 1/2 Governor Land):
  └── Lane MM-06 (openagents#15010): kind:30212 Class-C/M/E Registry + BEP-52 + Consumer W5 Cartridge DiLoCo + Royalties
```

| Order | ID | Issue | Repo | Exclusive Write Scope | Primary Exit Receipt |
| :---: | :--- | :--- | :--- | :--- | :--- |
| **1** | **`MM-02`** | [`psionic#1297`](https://github.com/OpenAgentsInc/psionic/issues/1297) | `psionic` | `psionic/lib/post-train/{nullspace,module-algebra,family-registry}.coax` | `0` surviving `#authority` mutants + `#forall` $K=4$ `\|\|A_fused U_benign\|\|_F <= 1e-7` & cross-talk refusal |
| **2** | **`MM-03`** | [`psionic#1298`](https://github.com/OpenAgentsInc/psionic/issues/1298) | `psionic` | `psionic/lib/engram-cartridge.coax`, `psionic/lib/wasm-*.coax` | `0` surviving mutants + `0.0` cross-`<\|cand\|>` bleed + 3 `Class-E` Wasm cores (`20/20` conformance) |
| **3** | **`MM-04`** | [`openagents#15008`](https://github.com/OpenAgentsInc/openagents/issues/15008) | `openagents` | `protocols/proto/coder/modular-span-bridge-v1.json`, `packages/shared/src/modular-span-bridge.ts`, `manifest.ts`, `ZealotEvalWorkbench.ts` | `wire-check` + UTF-8 span Tear PBT + `psi module ls` E2E + Darklit v2 screenshots |
| **4** | **`MM-01`** | [`psionic#1296`](https://github.com/OpenAgentsInc/psionic/issues/1296) | `psionic` | `psionic/lib/{zealot-cartridge,fast-encoder}.coax` *(post-`ZL-04`)* | `0` surviving mutants + `FE_CARD_KL <= 0.001` parity + 3 `ZCT1` cartridges in `< 2.5 ms` p99 (`< 1.1 ms` @ `640`) |
| **5** | **`MM-05`** | [`openagents#15009`](https://github.com/OpenAgentsInc/openagents/issues/15009) | `openagents` | `apps/psionic-code/src/systemone/stackQuarantineGate.ts`, `evals/zealot-gate/run-stack-quarantine.ts` | `< 20s` Stages A–C receipt + `stackQuarantineGate.tear.ts` (`--fixed` + `planted`) + `10,000 bps` LOCO share |
| **6** | **`MM-06`** | [`openagents#15010`](https://github.com/OpenAgentsInc/openagents/issues/15010) | `openagents` + `psionic` | `psionic/lib/peer/module-{author,registry}.coax`, `apps/psionic-code/src/earn/`, `authorRoyaltySweeper.ts` | Live `kind:30212` + `BEP-52` `Class-C` publish/mount + 4-peer Byzantine DiLoCo + conservation-exact royalty receipt |
