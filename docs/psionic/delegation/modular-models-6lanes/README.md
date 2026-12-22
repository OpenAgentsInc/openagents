# Psionic Modular Models v1 — 6-Lane Execution & Goal Pack (`MM-01` → `MM-06`)

- **Umbrella Epic:** [`OpenAgentsInc/openagents#15007`](https://github.com/OpenAgentsInc/openagents/issues/15007)
- **Public Progress Milestones:**
  - `openagents`: [`Milestone #16 — Modular Models v1`](https://github.com/OpenAgentsInc/openagents/milestone/16)
  - `psionic`: [`Milestone #8 — Modular Models v1`](https://github.com/OpenAgentsInc/psionic/milestone/8)
- **Canonical Architecture & Roadmap Spec:** [`docs/psionic/2026-12-22-modular-models-zealot-cartridges-and-organism-stack.md`](../2026-12-22-modular-models-zealot-cartridges-and-organism-stack.md)
- **Companion Epics:** [`openagents#15003`](https://github.com/OpenAgentsInc/openagents/issues/15003) (*Zealot v1*) · [`openagents#14985`](https://github.com/OpenAgentsInc/openagents/issues/14985) (*Earn Mode + Distributed Zealot Training*)

---

## 1. Execution Waves & Zero-Collision Dependency DAG

```text
Wave M0 (Launch Immediately in Parallel — 0% File Overlap With Active ZL-01..05):
  ├── Lane MM-02 (psionic#1297): K-Module Mutual Null(U) Orthogonality + RegMean / Branch-Train-MiX
  ├── Lane MM-03 (psionic#1298): Mountable 0-VRAM ZEG1 Engram Overlays + 3 Reference Class-E Wasm Cores
  └── Lane MM-04 (openagents#15008): Lossless UTF-8 Byte-Span Bridge + ModuleStackPin + psi module CLI/UI

Wave M1 (Unlocks Immediately Once ZL-01 / ZL-04 Release psionic/lib/fast-encoder.coax):
  └── Lane MM-01 (psionic#1296): ZTR1 Frozen Trunk + ZCT1 Cartridges + Single-Pass Multi-Head + MatFormer 640/1280

Wave M2 (Unlocks Once MM-01..04 + ZL-05 Merge):
  └── Lane MM-05 (openagents#15009): <20s Compositional StackQuarantineGate + LOCO Attribution + TB 4.1 Restraint

Wave M3 (Unlocks Once MM-05 + #14985 Wave 1/2 Governor Land):
  └── Lane MM-06 (openagents#15010): kind:30212 Class-C/M/E Registry + BEP-52 + Consumer W5 Cartridge DiLoCo + Royalties
```

---

## 2. Single-Writer File Locks & Hardware Isolation Contract

| Lane | Issue | Repo & Worktree | Exclusive File / Path Lock | Compute Target (`#14680` / `#14688` Safe) |
| :--- | :--- | :--- | :--- | :--- |
| **`MM-02`** | [`psionic#1297`](https://github.com/OpenAgentsInc/psionic/issues/1297) | `psionic` (`../psionic-mm02-nullspace`) | `psionic/lib/post-train/{nullspace,module-algebra,family-registry}.coax` | Local Mac CPU (`coax test` + `coax mutate --jobs 4`) |
| **`MM-03`** | [`psionic#1298`](https://github.com/OpenAgentsInc/psionic/issues/1298) | `psionic` (`../psionic-mm03-engram-wasm`) | `psionic/lib/engram-cartridge.coax`, `psionic/lib/wasm-*.coax`, `psionic/examples/engram-*` | Local Mac CPU (`coax test` + `coax mutate --jobs 4`) |
| **`MM-04`** | [`openagents#15008`](https://github.com/OpenAgentsInc/openagents/issues/15008) | `openagents` (`../oa-mm04-module-stack`) | `protocols/proto/coder/modular-span-bridge-v1.json`, `packages/shared/src/modular-span-bridge.ts`, `apps/psionic-code/src/systemone/manifest.ts`, `apps/psionic-code/src/cli/module*`, `packages/ui/src/workbench/ZealotEvalWorkbench.ts` | Local Mac (`localhost:5179` shots + Tear PBT/UI) |
| **`MM-01`** | [`psionic#1296`](https://github.com/OpenAgentsInc/psionic/issues/1296) | `psionic` (`../psionic-mm01-cartridges`) | `psionic/lib/{zealot-cartridge,fast-encoder}.coax` *(post-`ZL-04`)* | Local Apple Silicon SIMD/CoreML + `psionic-rtx6000-pylon` |
| **`MM-05`** | [`openagents#15009`](https://github.com/OpenAgentsInc/openagents/issues/15009) | `openagents` (`../oa-mm05-stack-quarantine`) | `apps/psionic-code/src/systemone/stackQuarantineGate.ts`, `evals/zealot-gate/run-stack-quarantine.ts` | Local Mac (`< 20s` Rung `-1`/`0`) + Docker `TB 4.1` `ABBA` |
| **`MM-06`** | [`openagents#15010`](https://github.com/OpenAgentsInc/openagents/issues/15010) | `psionic` (`../psionic-mm06-registry`) + `openagents` (`../oa-mm06-cartridge-earn`) | `psionic/lib/peer/module-{author,registry}.coax`, `apps/psionic-code/src/earn/*cartridge*`, `packages/agent/src/clearing/*` | Local 4-peer loopback + `psionic-rtx6000-pylon` + Staging/Prod Convex lockstep |

**Hard Invariants Across Every Lane:**
1. **Prod TEE/TPU Isolation (`#14680`):** NEVER stop, restart, compile, or benchmark on live serving VMs (`oa-conf-h100-us-2`, `oa-conf-h100-2`, `oa-conf-g4-us-1`, `oa-serve-{us,asia}`).
2. **Decontamination & Blindness (`Ch. 247` / `Ch. 334`):** Every `ZCT1` cartridge and `ZEG1` `Engram` build MUST emit a signed `ExposureLedger` `ZLR1` `0`-leak receipt; never read task prompts/traces from `tb41_confirm` or `tb41_vault`.
3. **100% OpenAgents API & Clean-Room Apache-2.0 Fencing:** All cloud teacher/audit calls route exclusively through `https://openagents.com/api/v1` (`verify:purity` green); redistributed weights distill only Apache-2.0/MIT-clean teachers + deterministic verifiers.
4. **Two-Rail UI & Settlement Discipline:** v1.0 Web/Desktop UI renders **USD credits only** (`$10.00`), never crypto terms; headless `psionic-code` / Earn settles real zero-fee Bitcoin sats over Spark L2 (`real_bitcoin_moved == true` iff verified `settled_at > 0` and non-zero 64-hex `settlement_commitment`).
5. **Worktree Isolation & Direct Push to `origin/main`:** Always `git fetch origin main`, work in an isolated `../oa-*` or `../psionic-*` worktree, pass `0` surviving `#authority` mutants + Tear gates, push directly to `origin/main`, and remove the worktree.

---

## 3. Copy-Paste `Psionic Code` Goal-Mode Launch Prompts

### Wave M0-A — `MM-02` (`psionic#1297`: `K`-Module Mutual `Null(U)` & `RegMean` Consolidation)
```text
/goal Implement OpenAgentsInc/psionic#1297 (MM-02 of Modular Models Epic openagents#15007, docs/psionic/2026-12-22-modular-models-zealot-cartridges-and-organism-stack.md §3.2) in an isolated ../psionic-mm02-nullspace worktree from origin/main: extend psionic/lib/post-train/nullspace.coax and add #authority psionic/lib/post-train/module-algebra.coax with K-module Modified Gram-Schmidt Null(U_benign U U_peers) projection, pairwise cross-talk matrix C_{m,m'} <= 0.02 refusal, FrFamily.zealot_encoder (L4..L14) in family-registry.coax, and closed-form RegMean Gram-matrix consolidation + Branch-Train-MiX MoE assembly, verify coax test + coax mutate --jobs 4 with 0 surviving mutants and #forall K=4 composition proofs, push to origin/main, and close psionic#1297 with real command receipts.
```

### Wave M0-B — `MM-03` (`psionic#1298`: Mountable `0-VRAM` `ZEG1` `Engram` Overlays & `Class-E` `Wasm` Cores)
```text
/goal Implement OpenAgentsInc/psionic#1298 (MM-03 of Modular Models Epic openagents#15007, docs/psionic/2026-12-22-modular-models-zealot-cartridges-and-organism-stack.md §3.3) in an isolated ../psionic-mm03-engram-wasm worktree from origin/main: build #authority psionic/lib/engram-cartridge.coax (ZEG1 read-only mmap prime-hashed (2,3)-gram lookup with doc_id/cand_id boundary clamping, base + workspace overlay fusion, zero-init W_proj identity, and ExposureLedger ZLR1 gate) and wire ZealotWasmCorePin across psionic/lib/wasm-*.coax + module-registry.coax with 3 reference Class-E Wasm cores (ast-delim-balance, secret-entropy-luhn, conservation-check >=20/20 conformance + 1-byte tamper refusal), verify 0 surviving mutants and #forall 0.0 cross-cand bleed, push to origin/main, and close psionic#1298.
```

### Wave M0-C — `MM-04` (`openagents#15008`: Lossless UTF-8 Byte-Span Bridge & Typed `ModuleStack`)
```text
/goal Implement openagents#15008 (MM-04 of Modular Models Epic #15007, docs/psionic/2026-12-22-modular-models-zealot-cartridges-and-organism-stack.md §3.4) in an isolated ../oa-mm04-module-stack worktree from origin/main: register protocols/proto/coder/modular-span-bridge-v1.json (half-open UTF-8 [startByte, endByte) + calibrated logit/conformal bridge across Zealot/Dragoon/PQ4A), add backwards-compatible ModuleStackPin + fail-closed Layer-1 dominance in apps/psionic-code/src/systemone/manifest.ts, ship psi module ls|inspect|mount|unmount CLI + /module TUI, and add Darklit v2 cartridge attribution to ZealotEvalWorkbench.ts, verify tool.sh wire-check + Tear PBT/UI + audit:wordiness:check + design:lint:check + inspected web shots + check:docs, push to origin/main, and close #15008.
```

### Wave M1 — `MM-01` (`psionic#1296`: `ZTR1` Frozen Trunk + `ZCT1` Cartridges & `MatFormer` Slices)
```text
/goal Implement OpenAgentsInc/psionic#1296 (MM-01 of Modular Models Epic openagents#15007, docs/psionic/2026-12-22-modular-models-zealot-cartridges-and-organism-stack.md §3.1) in an isolated ../psionic-mm01-cartridges worktree once ZL-01/ZL-04 release fast-encoder.coax: build #authority psionic/lib/zealot-cartridge.coax splitting FeZealotQ8 into read-only mmap ZTR1 trunk (~95 MB) + <=16 MiB ZCT1 cartridges, implement single-pass fe_zealot_multi_cartridge_forward + MatFormer m_g in {640, 1280} slicing, refactor Zealot-Select and Zealot-Span into 2-8 MB ZCT1 cartridges, verify 0 surviving mutants, FE_CARD_KL <= 0.001 parity, and <2.5 ms Apple Silicon p99 across 3 mounted cartridges (<1.1 ms @ 640), push to origin/main, and close psionic#1296.
```

### Wave M2 — `MM-05` (`openagents#15009`: `< 20s` Compositional `StackQuarantineGate` & `LOCO` Attribution)
```text
/goal Implement openagents#15009 (MM-05 of Modular Models Epic #15007, docs/psionic/2026-12-22-modular-models-zealot-cartridges-and-organism-stack.md §3.5) in an isolated ../oa-mm05-stack-quarantine worktree from origin/main: implement apps/psionic-code/src/systemone/stackQuarantineGate.ts and evals/zealot-gate/run-stack-quarantine.ts (<20s static Null(U)/latency check + multi-cartridge SO-09 counterfactual replay + DEAD-TB-009 guard + leave-one-cartridge-out Shapley 10,000-bps attribution into NIP-EVAL kind:3189 + ext-eval-v2 Restraint & TB 4.1 ABBA hook), register stackQuarantineGate.tear.ts in scripts/tear-runner.mjs (verify --fixed and test:tear:planted), push to origin/main, and close #15009.
```

### Wave M3 — `MM-06` (`openagents#15010`: `kind:30212` Cartridge Registry, `W5` Cartridge DiLoCo & Royalties)
```text
/goal Implement openagents#15010 (MM-06 of Modular Models Epic #15007, docs/psionic/2026-12-22-modular-models-zealot-cartridges-and-organism-stack.md §3.6) in isolated worktrees across psionic and openagents: extend #authority module-author.coax & module-registry.coax (kind:30212 + BEP-52 + kind:3185 revocation) to Class-C ZCT1 neural cartridges and Class-M ZEG1 Engram overlays alongside Class-E Wasm cores, wire psi earn compute --role train --target cartridge:<slug> under the <5 ms preemption governor + Ch 273 Byzantine DiLoCo + StackQuarantineGate, and wire LOCO attributionShareBps into AuthorRoyaltySweeper (0-dust Hamilton DAG conservation; USD-only v1 UI, Spark L2 sats in headless CLI), verify 0 surviving mutants + Tear DST/royalty conservation + live E2E publish/mount/settlement receipt, push to origin/main, and close #15010 and Epic #15007.
```
