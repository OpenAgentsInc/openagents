# Agent Q (`docs/agent-q/`)

**Agent Q** (`Q`) is OpenAgents' flagship **local-first, full-stack co-designed coding agent** built around local **Qwen4** inference on **Psionic**, **Tassadar / Percepta** compiled exact-computation weight cores, a **spatiotemporal "everything is a plugin" harness** synthesized from DeepSeek Harness (`Cordis`) onto **Effect v4 `Layer`/`Scope` + `#authority` Coax**, **post-quantum cryptographic hardening**, and **relentless empirical hill-climbing**.

## Documents

| Document | Description |
| :--- | :--- |
| [`MASTER_SPEC.md`](MASTER_SPEC.md) | Master architectural specification: identity & full-stack thesis, internal lineage & 7-harness external research synthesis (`DeepSeek Harness`, `Claude Code`, `Cursor`, `Claude Desktop`, `Conductor`, `T3Code`, `Pine`), post-`FireLoop` failure taxonomy, 5-layer co-design physics, spatiotemporal plugin & capability-seam contract, **Effect v4 vs. Coax language boundary**, local-first + cloud-delegation control plane, post-quantum & taint security, benchmark/quarantine gates, Q0–Q5 roadmap, and 10 open research theses. |
| [`symbolic-reasoning-lessons.md`](symbolic-reasoning-lessons.md) | Architectural synthesis from interactive novelty benchmarks (ARC-AGI-3), zero-LLM causal solvers, and Coder One (`Episodes 286–287`): Epoch-Compiled Context physics, `QSymbolicStateLedger` compaction schemas, the 4-kind step algebra (`Code Owns Control`), Step-0 probe curation, counterexample distinguishing probes, `< 60 s` replay loops, decoupled expected-cost scoring, and `NIP-OPT` network effects. |
| [`baselines/q0-baseline-ledger.md`](baselines/q0-baseline-ledger.md) | Phase Q0 empirical baseline ledger (`q0-baseline-ledger.json` + Markdown): live `psionic-qwen4-serve` (`Qwen4-35B-A3B-Q4_K_M`, `262K` ctx, `$0.00`) serving physics on Apple M5 Max (`128 GB`) and orthogonal `evals/paper-lab` + Docker container verification receipts (`2/3` `Pass@1`). |
| [`baselines/q1-engine-loop-receipt.md`](baselines/q1-engine-loop-receipt.md) | Phase Q1 co-designed Qwen4 engine & core loop receipt: `agent-q/agent-q` routed to `psionic-qwen4-serve` with `256`-token thinking cap, XML `<tool_call>` DFA, `86.3 ms` `Snapshot B` TTFT, `2.62 ms` steer abort, `1.07 s` bit-exact `ATIF-v1.8` replay, and **`3/3` (`100%`)** paired coding + Docker `Pass@1`. |
| [`baselines/q2-plugin-spine-receipt.md`](baselines/q2-plugin-spine-receipt.md) | Phase Q2 spatiotemporal plugin spine, seams & symbolic ledger receipt: `6/6` profiles (`3,265 / 5,000` Tier-1 tokens, `0` `UNKNOWN_TOOL`), `22/22` leave-one-out plugin ablations, `147.86 ms` monorepo `q.probe.step-zero`, and `@effect/ui` `QSlotRegistry`. |
| [`baselines/q3-classe-sidecars-receipt.md`](baselines/q3-classe-sidecars-receipt.md) | Phase Q3 Tassadar Class-E native modules & `Olmicro` sidecar receipt: all `13/13` `exec-vm-v1` `binary64` `weights.safetensors` modules (`10` W2.2 + `3` Wave 3: `regex-nfa`, `conf-lint`, `edit-anchor`) verified with `100%` Ch 234 exact replay (`2.64–10.36 µs` weight vs `0.05 µs` CPU) and live Qwen4 verification. |
| [`baselines/q4-lora-delegates-receipt.md`](baselines/q4-lora-delegates-receipt.md) | Phase Q4 `#authority` taint/escalation (`100` mutants, `0` survivors), Ch 247 redacted `ATIF-v1.8` rank-8 `H2_ROUTING_ONLY` LoRA (`48/48` held-out promoted under Ch 274 4-Gate Quarantine), and `LoopbackProviderProxy` sovereign worktree delegation receipt. |

## Related Canonical Specifications & Research

- **Psionic Qwen4 Acceleration:** [`docs/desktop/2026-12-04-qwen4-psionic-acceleration-spec.md`](../desktop/2026-12-04-qwen4-psionic-acceleration-spec.md)
- **Executor Network & Tassadar / Percepta Master Spec:** [`vendor/psionic/psionic/docs/executor-network-master-spec.md`](../../vendor/psionic/psionic/docs/executor-network-master-spec.md)
- **Compiled Exact Computation (`exec-vm-v1` / `module-v2`):** [`vendor/psionic/psionic/docs/exact-computation.md`](../../vendor/psionic/psionic/docs/exact-computation.md)
- **Agent Core, Tooling & Loop Strategy Audit:** [`docs/audits/2026-12-02-agent-core-tools-and-loop-strategy-audit.md`](../audits/2026-12-02-agent-core-tools-and-loop-strategy-audit.md)
- **Small-Model Control Planes & Harness Co-Design:** [`docs/research/2026-12-01-small-model-harness-control-and-coding-agent-architecture.md`](../research/2026-12-01-small-model-harness-control-and-coding-agent-architecture.md)
- **Effect v4 + Coax Control Plane Architecture:** [`docs/effect/full-architecture.md`](../effect/full-architecture.md)
- **Reverse Engineering Claude Code Book:** [`docs/books/claude-code/README.md`](../books/claude-code/README.md) & [`Appendix C`](../books/claude-code/appendix-c-mini-harness-blueprint.md)
- **Competitor Harness Deep Dives:** [`Cursor 3.31`](../research/cursor/06-openagents-takeaways.md) · [`Wave 2 Ablations`](../research/cursor/07-wave2-adaptations-and-ablation-learnings.md) · [`Claude Desktop`](../research/claude-desktop/07-full-recreation-blueprint-and-openagents-roadmap.md) · [`Conductor`](../research/conductor/08-openagents-takeaways-and-agy-roadmap.md) · [`T3Code`](../research/t3code/07-openagents-path.md) · [`Pine`](../research/pine/10-openagents-takeaways-and-adaptation-roadmap.md)
- **Post-Quantum Bitcoin & Release Hardening Spec:** [`docs/protocol/2026-12-04-post-quantum-bitcoin-master-spec.md`](../protocol/2026-12-04-post-quantum-bitcoin-master-spec.md)
- **External Agent Delegation (Antigravity / Claude / ACP):** [`docs/apps/2026-12-03-antigravity-integration-spec.md`](../apps/2026-12-03-antigravity-integration-spec.md)
