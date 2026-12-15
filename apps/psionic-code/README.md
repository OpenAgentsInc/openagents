# Psionic Code (`apps/psionic-code`)

Clean-room **Effect v4** terminal coding agent built on [`@openagentsinc/agent`](../../packages/agent/package.json), [`@openagentsinc/shared`](../../packages/shared/package.json), [`@openagentsinc/effect-acp`](../../packages/effect-acp/package.json), and **Psionic** local/mesh inference.

## Documentation & Build Plan

Start in [`docs/README.md`](docs/README.md):

1. [`docs/01-assessment-fork-vs-fresh.md`](docs/01-assessment-fork-vs-fresh.md) — Why Psionic Code starts fresh instead of forking `~/work/cc`.
2. [`docs/02-architecture-and-effect-mapping.md`](docs/02-architecture-and-effect-mapping.md) — 9-layer Effect v4 architecture, Claude Code → Effect v4 crosswalk, and zero-React TUI design.
3. [`docs/03-reuse-and-adaptation-matrix.md`](docs/03-reuse-and-adaptation-matrix.md) — Concrete file-by-file inventory of what to reuse directly, wrap, or build new across this monorepo and OpenCode.
4. [`docs/04-build-roadmap.md`](docs/04-build-roadmap.md) — Ordered 6-phase build plan with acceptance criteria, Vitest + `@anomaly/tear` gates, and real E2E verification requirements.
5. [`docs/05-opencode-study-and-adaptations.md`](docs/05-opencode-study-and-adaptations.md) — Findings from studying `anomalyco/opencode` (MIT): `@opentui/core` split-footer scrollback, lazy `effect/cli`, thin-client/managed-server split, semantic theme tokens, and live TUI Storybook.

## Commands

```sh
pnpm --dir apps/psionic-code check
pnpm --dir apps/psionic-code test
pnpm --dir apps/psionic-code start -- --version
pnpm --dir apps/psionic-code start -- --help
```
