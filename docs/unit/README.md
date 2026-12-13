# Unit Integration Audits

Reference documentation tracking OpenAgents' relationship to [Unit](https://github.com/samuelmtimbo/unit) (`@_unit/unit`, MIT License, Copyright 2021 UNIT IO, Inc), cloned locally as a **read-only reference repository** at `~/work/projects/repos/unit`.

## Canonical Audit & Implementation Plan

- **[2026-12-13-unit-integration-audit.md](2026-12-13-unit-integration-audit.md)** — Full historical & current-codebase audit covering:
  - Cloned upstream snapshot (`samuelmtimbo/unit` @ `d3d96fca`, `v1.0.144`)
  - Complete commit-history archaeology across all five eras (Dec 2023 pre-Unit `AgentGraph` → Dec 2025 Effuse Visual Language → Jun–Jul 2026 `Arbiter` / `@openagentsinc/arbiter-effect` & Sarah Blueprint Map → Oct 2026 Rust/GPUI `AgentGraph` → Dec 2026 unified Effect v4 / Darklit v2 workspace)
  - Audit of every relevant graph, 3D, workflow, subagent, mesh, and RSI asset currently on `main`
  - Synthesis, enduring invariants, and ranked integration targets for the current Effect v4 + `@effect/ui` stack
- **[2026-12-13-unit-dataflow-ui-plan.md](2026-12-13-unit-dataflow-ui-plan.md)** — Unified implementation plan (Epic [#14695](https://github.com/OpenAgentsInc/openagents/issues/14695), issues [#14696](https://github.com/OpenAgentsInc/openagents/issues/14696)–[#14699](https://github.com/OpenAgentsInc/openagents/issues/14699)) for porting Unit-inspired `DataflowGraph` primitives into `@openagentsinc/ui` and unifying `/status` ([#14690](https://github.com/OpenAgentsInc/openagents/issues/14690)), `/swarm`, `/mesh`, and workflow/routine graph surfaces.

## Prior Audits Preserved in Git History

Previous audits were retired during repository consolidations (`e1fbd1c185`, `dabc08102f`, and the Oct 27, 2026 Nuke `0b401561a0`). Inspect any of them read-only with `git show`:

| Date | Historical Path | Recovery Command |
| --- | --- | --- |
| 2025-12-08 | `docs/claude/plans/unit.md` | `git show 65b5dc2ba3:docs/claude/plans/unit.md` |
| 2025-12-08 | `docs/research/unit.md` | `git show f67561483c:docs/research/unit.md` |
| 2025-12-08 | `docs/claude/plans/unit-effuse.md` | `git show a010327166:docs/claude/plans/unit-effuse.md` |
| 2026-06-30 | `docs/unit/2026-06-30-unit-2d-visual-layer-integration-audit.md` | `git show dc71c1bb74:docs/unit/2026-06-30-unit-2d-visual-layer-integration-audit.md` |
| 2026-06-30 | `docs/unit/2026-06-30-arbiter-effect-2d-dataflow-graph-audit.md` | `git show 5c64b20b3b:docs/unit/2026-06-30-arbiter-effect-2d-dataflow-graph-audit.md` |
| 2026-07-09 | `docs/sarah/2026-07-09-blueprint-map-surface-audit.md` | `git show 38347f6128:docs/sarah/2026-07-09-blueprint-map-surface-audit.md` |
| 2026-10-19 | `docs/audits/2026-10-19-agentgraph-unit.md` | `git show b0921551c9:docs/audits/2026-10-19-agentgraph-unit.md` |
