# Psionic Zealot v1 — 6-Lane Execution & Goal Pack (`zealot-gate-96m-q8-v1`)

- **Umbrella Epic:** [`OpenAgentsInc/openagents#15003`](https://github.com/OpenAgentsInc/openagents/issues/15003)
- **Public Progress Milestones:**
  - `openagents`: [`Milestone #15 — Zealot v1`](https://github.com/OpenAgentsInc/openagents/milestone/15)
  - `psionic`: [`Milestone #7 — Zealot v1`](https://github.com/OpenAgentsInc/psionic/milestone/7)
- **Public Project URL (`openagents.com`):** `https://openagents.com/openagents/psionic-zealot` (agent markdown: `https://openagents.com/openagents/psionic-zealot/index.md` — live UI/API surface tracked in [`openagents#15001`](https://github.com/OpenAgentsInc/openagents/issues/15001), seeded by [`psionic-zealot.project.json`](./psionic-zealot.project.json) under canonical public team `openagents` `0950489d-cd03-40bc-8c28-f57b169bfcd3`)
- **Architecture & Training Blueprint:** [`docs/psionic/2026-12-21-zealots-from-scratch-harness-models.md`](../2026-12-21-zealots-from-scratch-harness-models.md)

---

## 1. Execution Waves & Dependency DAG

```text
Wave Z0 (Run Immediately in Parallel):
  ├── Lane ZL-00 (openagents#14998): ExposureLedger Decontamination + zealot-bpe-32k (32,768 vocab)
  └── Lane WEB-PUBPROJ (openagents#15001): Restore /openagents/psionic-zealot + /api/projects public surface

Wave Z1 (Unlocks as soon as ZL-00 finishes — Run in Parallel):
  ├── Lane ZL-01 (psionic#1293): zealot-base-96m Coax Trunk + 100B-Token Stage-1 Pretraining (1,024 ctx)
  └── Lane ZL-03 (openagents#14999): 2M Verifier-Anchored Teacher Logits + 300k 6-Family Hard Negatives

Wave Z2 (Unlocks when ZL-01 reaches step-40,000 pre-decay checkpoint):
  └── Lane ZL-02 (psionic#1294): 4K Harness-Native Midtraining (15B Tokens -> freeze zealot-base-96m-v1)

Wave Z3 (Unlocks when BOTH ZL-02 and ZL-03 finish):
  └── Lane ZL-04 (psionic#1295): Co-Resident Gate + Watchdog Distillation, FeQ8 Int8 QAT (96 MB), & T_cal

Wave Z4 (Unlocks when ZL-04 publishes calibrated FeQ8 artifact):
  └── Lane ZL-05 (openagents#15000): Psionic Code Runtime Integration, HF/BEP-52 Release, & Live TB 2.0/4.1 A/B
```

---

## 2. Single-Writer File Locks & Compute Isolation Rules

| Lane | Issue | Repo & Worktree | Exclusive File / Path Lock | Compute Target (`#14680` Safe) |
| :--- | :--- | :--- | :--- | :--- |
| **`ZL-00`** | [`openagents#14998`](https://github.com/OpenAgentsInc/openagents/issues/14998) | `openagents` (`../oa-zl00-decontam-bpe`) + `psionic` (`../psionic-zl00-bpe`) | `evals/exposure-ledger/*`, `psionic/lib/zealot-bpe.coax` | Local Mac CPU / ephemeral CPU builder |
| **`WEB-PUBPROJ`** | [`openagents#15001`](https://github.com/OpenAgentsInc/openagents/issues/15001) | `openagents` (`../oa-15001-public-projects`) | `apps/web/confect/tables/publicProjects.ts`, `apps/web/src/server/routes/publicProject*`, `apps/web/src/client/*` | Local Mac (`localhost:5179`) -> Staging/Prod Convex lockstep |
| **`ZL-01`** | [`psionic#1293`](https://github.com/OpenAgentsInc/psionic/issues/1293) | `psionic` (`../psionic-zl01-pretrain`) | `psionic/lib/fast-encoder.coax`, `psionic/bin/zealot-pretrain.coax` | Dedicated Spot `TPU v6e-8` or ephemeral `8x H100` (`a3-highgpu-8g`) |
| **`ZL-03`** | [`openagents#14999`](https://github.com/OpenAgentsInc/openagents/issues/14999) | `openagents` (`../oa-zl03-teacher-data`) | `evals/zealot-distill/*`, `scripts/zealot-teacher/*` | OpenAgents API ONLY (`https://openagents.com/api/v1`) |
| **`ZL-02`** | [`psionic#1294`](https://github.com/OpenAgentsInc/psionic/issues/1294) | `psionic` (`../psionic-zl02-midtrain`) | `psionic/lib/fast-encoder.coax` (post-`ZL-01`), `psionic/bin/zealot-midtrain.coax` | Dedicated Spot `TPU v6e-8` or ephemeral `8x H100` |
| **`ZL-04`** | [`psionic#1295`](https://github.com/OpenAgentsInc/psionic/issues/1295) | `psionic` (`../psionic-zl04-qat`) | `psionic/bin/zealot-distill-qat.coax`, `psionic/lib/zealot-heads.coax` | `psionic-rtx6000-pylon` / `coderos-4080` / Apple Silicon Metal bench |
| **`ZL-05`** | [`openagents#15000`](https://github.com/OpenAgentsInc/openagents/issues/15000) | `openagents` (`../oa-zl05-runtime-ship`) | `apps/psionic-code/src/chat/decisionGate.ts`, `packages/agent/src/*zealot*` | Local Mac (`mmap`) + Terminal-Bench 2.0 / 4.1 harness |

**Hard Invariants Across Every Lane:**
1. **Prod TEE Isolation (`#14680`):** NEVER compile, train, or benchmark on live serving nodes (`oa-conf-h100-us-2`, `oa-conf-h100-2`, `oa-conf-g4-us-1`, `oa-serve-{us,asia}`). Tear down Spot training slices immediately after checkpoint upload + SHA-256 verification.
2. **100% OpenAgents API Routing:** Every teacher/judge call (`google/gemini-4-carbon`, `google/gemini-4-neon`, `openagents/pq4a`) MUST go through `https://openagents.com/api/v1` (never direct Google/Vertex keys).
3. **Zero Python in Training/Serving Loops:** Corpus packing, BPE, `fast-encoder.coax`, `Dion3/Muon` + `WSD`, `FeQ8` QAT, and runtime execution stay 100% Coax + Effect/TS (`tool.sh tools-check` green).
4. **Worktree Isolation & Direct Push to `origin/main`:** Never edit `/Users/christopherdavid/work/openagents` or `/Users/christopherdavid/work/psionic` directly; work in isolated worktrees and push verified commits directly to `origin/main`.

---

## 3. Copy-Paste `Psionic Code` Goal-Mode Launch Prompts

Each lane maps 1:1 to a `Psionic Code` `/goal` contract (`verificationCommand` must exit `0` with real E2E artifacts before closing its GitHub issue).

### Wave Z0-A — `ZL-00` (`openagents#14998`: Decontamination + `zealot-bpe-32k`)
```text
/goal Implement openagents#14998 (M0 of Zealot v1 Epic #15003, docs/psionic/2026-12-21-zealots-from-scratch-harness-models.md §4.1 & §5.1) in an isolated worktree: build the ExposureLedger decontamination gate (SHA-256 + 13-gram MinHash Jaccard >= 0.50 + repo/commit ancestry across TB 2.0/4.1, SWE-bench, LiveCodeBench, SciCode, CyberGym, and evals/) and train zealot-bpe-32k (32,768 = 128x256 lossless byte-level BPE with 16 structural harness tags in Coax), verify 0 leaked benchmark docs and 100% #forall byte round-trip, push to origin/main, and close #14998 with real command receipts.
```

### Wave Z0-B — `WEB-PUBPROJ` (`openagents#15001`: Public Project Progress Surface & `ZealotEvalWorkbench`)
```text
/goal Implement openagents#15001 in an isolated worktree: restore a slim, Darklit-v2-compliant OpenAgents Public Projects surface (/openagents/psionic-zealot, /openagents/psionic-zealot/index.md, /p, /api/public/projects/*, and authenticated /api/projects visibility: 'public' CRUD) seeded from docs/psionic/delegation/zealot-v1-6lanes/psionic-zealot.project.json without resurrecting retired SaaS bloat tables, mount the Darklit v2 ZealotEvalWorkbench (docs/psionic/2026-12-21-zealots-from-scratch-harness-models.md §8.1: synchronized tb41_dev ATIF-v2.0 A/B trajectory scrubber, <3 ms What-If threshold/BIO probe sandbox, and live 5-rung TB 4.1 SPRT scorecard with hard Ch 247 confirm/vault blindness seal) in packages/ui + Storybook + /openagents/psionic-zealot, verify live GitHub multi-repo sync (openagents#15003 + psionic#1293..1295) + DESIGN-BIBLE.md §5 screenshots + Convex-before-web lockstep deploy, verify HTTP 200 on https://openagents.com/openagents/psionic-zealot, push to origin/main, and close #15001.
```

### Wave Z1-A — `ZL-01` (`psionic#1293`: `zealot-base-96m` Trunk + `100B` Stage-1 Pretraining)
```text
/goal Implement OpenAgentsInc/psionic#1293 (M1 of Zealot v1, docs/psionic/2026-12-21-zealots-from-scratch-harness-models.md §3-§5): upgrade psionic/lib/fast-encoder.coax to zealot-base-96m (768d, 16L, SwiGLU 2048, QK-RMSNorm, RoPE 10k, 3:1 W=256/global attention, varlen cu_seqlens with 0 cross-doc leakage) with #test/#forall suites, run 100B-token Stage-1 Dion3/Muon + WSD pretraining on dedicated Spot compute (#14680 safe), archive SHA-256-verified step-40,000 and step-47,684 checkpoints, push to origin/main, and close psionic#1293.
```

### Wave Z1-B — `ZL-03` (`openagents#14999`: `2M` Verifier-Anchored Teacher Logits + `300k` Hard Negatives)
```text
/goal Implement openagents#14999 (M3 of Zealot v1 Epic #15003, docs/psionic/2026-12-21-zealots-from-scratch-harness-models.md §6.1-§6.3): build the ExposureLedger-gated 2M-turn verifier-anchored teacher labeling pipeline routing 100% through https://openagents.com/api/v1 (google/gemini-4-carbon + openagents/pq4a) plus 300k counterfactual hard negatives across all 6 failure families, verify 0 NaN/Inf logits and 0 eval leakage, push to origin/main, and close #14999.
```

### Wave Z2 — `ZL-02` (`psionic#1294`: `4K` Harness-Native Midtraining -> `zealot-base-96m-v1`)
```text
/goal Implement OpenAgentsInc/psionic#1294 (M2 of Zealot v1, docs/psionic/2026-12-21-zealots-from-scratch-harness-models.md §5.2): resume from Stage-1 step-40,000 checkpoint, extend context 1,024 -> 4,096 (RoPE 50k, W=512) under WSD decay for 15B tokens (50% harness tool/diff/ANSI traces, 35% repo spans, 15% replay), verify val loss at 512/2,048/4,096 and archive frozen zealot-base-96m-v1 trunk checkpoint, push to origin/main, and close psionic#1294.
```

### Wave Z3 — `ZL-04` (`psionic#1295`: Co-Resident Distillation, `FeQ8` QAT, & Calibration)
```text
/goal Implement OpenAgentsInc/psionic#1295 (M4 of Zealot v1, docs/psionic/2026-12-21-zealots-from-scratch-harness-models.md §6.4-§7): attach co-resident Zealot-Gate + Zealot-Watchdog heads to zealot-base-96m-v1, train with 0.7*KL + 0.3*OutcomeBCE (3x hard-neg weight), run FeQ8 Int8 QAT (<= 100 MB), fit T_cal (ECE <= 0.020, Brier <= 0.060, <= 1.0% false stop, >= 99.5% destructive recall), verify p99 < 2.5 ms on Apple Silicon and < 0.6 ms on GPU, push to origin/main, and close psionic#1295.
```

### Wave Z4 — `ZL-05` (`openagents#15000`: `Psionic Code` Runtime, TUI `/decision probe` + `/bench --compare`, HF/BEP-52, & 5-Rung TB 4.1 A/B)
```text
/goal Implement openagents#15000 (M5 of Zealot v1 Epic #15003, docs/psionic/2026-12-21-zealots-from-scratch-harness-models.md §7-§9): wire zealot-gate-96m-q8-v1 (fixed heads + state_sees_no_questions <|cand|> scoring across all 13 manifest.ts gates + Zealot-Watchdog + Zealot-Redact BIO /earn spans in trace-seller/src/preparer.ts) into PsionicEngine (0 B frontier KV eviction, SO-09 DecisionReplayFrame Rung-0 <15s counterfactual replay + DEAD-TB-009 tripwire, TUI /decision probe & /bench <slug> --compare zealot split-pane inspector, Tear PBT/DST registered in scripts/tear-runner.mjs), publish Apache-2.0 weights to Hugging Face + PirateFace BEP-52 swarm, pass Rungs -1 -> 3 live paired ABBA Terminal-Bench 2.0/4.1 promotion (>= +2.0% pass lift or >= 15% token savings, 0 destructive escapes), push to origin/main, and close #15000 and Epic #15003.
```
