# Agent Q Axis 6 Out-of-Distribution Symbolic Memory & Container Coding A/B (`#14381`)

Reproducible zero-contamination evaluation suite for [`docs/agent-q/symbolic-reasoning-lessons.md`](../../docs/agent-q/symbolic-reasoning-lessons.md) §5 Row 8, Contract 7, and Contract 8:

1. **`run-ood-bench.mjs` (`q-sdk-minimal` Axis 6 OOD Symbolic Memory Stress Test):**
   - Runs identical local `Qwen4-35B-A3B` weights (`http://127.0.0.1:8093/v1`, `$0.00`) across 5 unseen zero-instruction turn-based causal transition environments (`env_1_modulo_latch` .. `env_5_interlock_counter`).
   - Compares **Standard Stateless** (cross-turn reasoning & ledger discarded) vs. **Stateful `QSymbolicStateLedger` + Contract 6 causal micro-emulator + `Predict-Before-Verify`**.
   - Emits [`docs/agent-q/baselines/q6-axis6-ood-symbolic-receipt.md`](../../docs/agent-q/baselines/q6-axis6-ood-symbolic-receipt.md).

2. **`run-q6-docker-ab.mjs` (25-Task Ch 247-Clean Docker Container Coding Paired A/B):**
   - Runs `Q1 Baseline Loop` vs. `Full Q6.1–Q6.5 Symbolic Control Loop` across 25 Ch 247-decontaminated isolated Docker container coding tasks (auto-discovering Docker Desktop, OrbStack, `/var/run/docker.sock`, or any Colima/Lima profile) on live local `psionic-qwen4-serve` (`$0.00`).
   - Reports all 7 unblended Contract 8 columns (`Pass@1`, `Turns`, `Prompt / Decode Tokens`, `T_agent (s)`, `T_setup (s)`, `Prediction Calibration (%)`, `Compute Cost ($ USD)`), $\mathcal{L}(\pi)$, **Ch 274 4-Gate Quarantine** verdict, and a hybrid PQ-signed `openagents.agent-q.nip-opt.v1` record under [`docs/agent-q/baselines/q6-docker-25task-ab-receipt.md`](../../docs/agent-q/baselines/q6-docker-25task-ab-receipt.md).

## Usage

```sh
pnpm --dir packages/agent exec tsx ../../evals/symbolic-grid-ood/run-ood-bench.mjs
pnpm --dir packages/agent exec tsx ../../evals/symbolic-grid-ood/run-q6-docker-ab.mjs
```
