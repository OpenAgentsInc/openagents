# Psionic Code — Architecture & Build Documentation

This folder captures the architectural assessment, Effect v4 system design, monorepo reuse inventory, and phased implementation roadmap for **Psionic Code** (`apps/psionic-code/`).

## Reading Order

| Document                                                                       | Purpose                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [01-assessment-fork-vs-fresh.md](01-assessment-fork-vs-fresh.md)               | Decision record: why Psionic Code is built clean-room on Effect v4 + `@openagentsinc/agent` instead of forking the Claude Code source snapshot                                                                                   |
| [02-architecture-and-effect-mapping.md](02-architecture-and-effect-mapping.md) | 9-layer Effect v4 stack, mapping durable agent-harness seams to native Effect v4 primitives, and the zero-React terminal UI design                                                                                               |
| [03-reuse-and-adaptation-matrix.md](03-reuse-and-adaptation-matrix.md)         | Exact file-by-file matrix of what to reuse directly, wrap, or build fresh across `packages/agent`, `packages/shared`, `packages/effect-acp`, OpenCode (MIT), `vendor/psionic`, and `apps/cli`                                    |
| [04-build-roadmap.md](04-build-roadmap.md)                                     | Ordered 6-phase implementation plan (Phase 0 → Phase 5) with concrete deliverables, Vitest / `@anomaly/tear` gates, and real E2E verification criteria                                                                           |
| [05-opencode-study-and-adaptations.md](05-opencode-study-and-adaptations.md)   | Study of `anomalyco/opencode` (MIT): `@opentui/core` split-footer + fullscreen modes, lazy `effect/cli` handlers, thin-client/managed-server split, semantic Effect-Schema themes, layered keymaps, and TUI Storybook/simulation |
| [06-terminal-bench-41-strategy.md](06-terminal-bench-41-strategy.md)           | Terminal-Bench 4.1 (`v4.1.0`) feasibility audit of all 24 `tb41_dev` tasks (Ch 247 firewall compliant), live Psionic Code PQ4A + Neon baseline forensics, and P0–P4 harness optimization roadmap |
| [07-round-2-parity-gap-analysis.md](07-round-2-parity-gap-analysis.md)         | Exhaustive Round-2 ground-truth gap analysis across 6 parallel slices (468 audited items, 16 verified wiring/runtime bugs, OpenTUI + Effect v4 micro-interaction specs, and 32 zero-collision P0–P3 closure issues) |
| [08-v02-local-only-audit.md](08-v02-local-only-audit.md)                       | v0.2 local-Psionic-only inference audit (4 locked decisions: Psionic-only local models, HF/PirateFace/NostrFace/Swarm downloads enabled, full-access unsandboxed bash + internet tools enabled, dev-only `tbench` excluded; Bun 1.4.0 compile-time DCE preserving v0.3+ cloud & dev `tbench` in-tree + 4-layer bundle purity gate) |
| [PQ4A First-Run, Packaging & Swarm Audit](../../../docs/psionic/2026-12-15-psionic-code-pq4a-first-run-and-swarm-audit.md) | Full audit of PQ4A local loading, PirateFace + NostrFace BEP 52 torrenting, npm `optionalDependencies` binary packaging vs. on-the-fly model downloads, and the local-PQ4A-first onboarding experience with Cloud skip |
| [System One Architecture Audit & Spec (`Nemotron-3.5-Decision-8B`)](../../../docs/psionic/2026-12-15-psionic-code-system-one-nemotron-audit-and-spec.md) | Forensic audit of Episodes 286–287 against shipped Phase 0 `psionic-decision-serve` / `decisionGate.ts`, specifying the 17-component System One architecture (zero-LLM probes + packed briefing, lean 6-tool surface, security-aware router, observation-backed verification + bounded repair, query-aware compaction, offline trace replay & Brier-gated LoRA) |

## Design Non-Negotiables

- **Clean-room Apache-2.0 IP:** zero copied code, assets, prompts, or third-party branding.
- **Effect v4 first:** `Effect.gen`, `Context.Service` / `Layer`, `Schema` (zero Zod), `Stream`, `Fiber`/`Scope`, `Schedule`, `SubscriptionRef`, and `@anomaly/tear` model tests.
- **One shared agent engine:** share provider plugins, harness guards, compaction, MCP, LSP, and session persistence with OpenAgents Desktop and Web via `@openagentsinc/agent` instead of maintaining a second divergent engine.
- **Psionic-native speed:** cold-start fast paths, local Psionic inference as a first-class default alongside cloud BYOK/gateway providers, and prompt-cache prefix stability on every turn.
- **Done means the real CLI/TUI works end-to-end:** verify real PTY sessions, live streaming turns, permission prompts, and headless NDJSON flows before declaring any phase complete.
