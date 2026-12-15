# Psionic Code (`apps/psionic-code`)

Clean-room **Effect v4** + **`@opentui/core`** terminal coding agent built on [`@openagentsinc/agent`](../../packages/agent/package.json), [`@openagentsinc/shared`](../../packages/shared/package.json), [`@openagentsinc/effect-acp`](../../packages/effect-acp/package.json), and **Psionic** local/mesh inference.

## Quick Start (Test Chat in Your Terminal)

```sh
# 1. Interactive OpenTUI chat (default split-footer native scrollback — uses Bun >=1.3.14)
pnpm dev:psionic-code

# 2. Interactive OpenTUI chat in fullscreen alternate-screen mode
pnpm --dir apps/psionic-code dev:fullscreen

# 3. Point at a specific Psionic / OpenAI-compatible server & model
pnpm --dir apps/psionic-code dev -- --base-url http://127.0.0.1:11434/v1 --model clef:latest

# 4. Headless streaming chat turn (works on Node 24 or Bun)
pnpm --dir apps/psionic-code start -- -p "Explain Effect Fiber interruption in 3 bullets"

# 5. Headless NDJSON stream
pnpm --dir apps/psionic-code start -- -p "Hello" --json
```

If no `--base-url` or cloud API key (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `FIREWORKS_API_KEY`) is set, Psionic Code automatically probes local loopback servers (`127.0.0.1:8090`, `8091`, `8081`, `11434`, `1234`) via `/v1/models`.

In-chat slash commands: `/help`, `/model [id]`, `/status`, `/usage`, `/clear`, `/exit`. Press `Esc` to cancel a live stream or `Ctrl+C` twice to quit.

## Documentation & Build Plan

Start in [`docs/README.md`](docs/README.md):

1. [`docs/01-assessment-fork-vs-fresh.md`](docs/01-assessment-fork-vs-fresh.md) — Why Psionic Code starts fresh instead of forking `~/work/cc`.
2. [`docs/02-architecture-and-effect-mapping.md`](docs/02-architecture-and-effect-mapping.md) — 9-layer Effect v4 architecture, Claude Code → Effect v4 crosswalk, and `@opentui/core` TUI design.
3. [`docs/03-reuse-and-adaptation-matrix.md`](docs/03-reuse-and-adaptation-matrix.md) — Concrete file-by-file inventory of what to reuse directly, wrap, or build new across this monorepo and OpenCode.
4. [`docs/04-build-roadmap.md`](docs/04-build-roadmap.md) — Ordered 6-phase build plan with acceptance criteria, Vitest + `@anomaly/tear` gates, and real E2E verification requirements.
5. [`docs/05-opencode-study-and-adaptations.md`](docs/05-opencode-study-and-adaptations.md) — Findings from studying `anomalyco/opencode` (MIT): `@opentui/core` split-footer scrollback, lazy `effect/cli`, thin-client/managed-server split, semantic theme tokens, and live TUI Storybook.

## Verification Commands

```sh
pnpm --dir apps/psionic-code check
pnpm --dir apps/psionic-code test
pnpm effect:diagnostics:psionic-code
```
