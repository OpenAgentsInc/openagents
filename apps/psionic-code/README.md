# Psionic Code (`apps/psionic-code`)

Clean-room **Effect v4** + **`@opentui/core`** terminal coding agent with **both OpenAgents Cloud mode and Local Psionic Metal mode**.

## Quick Start (Cloud + Local)

```sh
# Log in to OpenAgents Cloud (browser OAuth via WorkOS AuthKit, or headless email code)
psi login
psi login --email you@domain.com
psi login --api-key oa_live_...
psi whoami
psi logout

# Start interactive @opentui/core chat (auto-discovers BOTH Cloud + Local models)
psi
psi --cloud          # OpenAgents Cloud Gateway / BYOK providers only
psi --local          # Local Psionic Metal / loopback chat servers only
psi --fullscreen     # Alternate-screen fullscreen TUI mode

# Headless streaming chat
psi -p "Explain Effect Fiber interruption in 3 bullets"
psi --cloud -m google/gemini-4-neon -p "Hello"
psi --local -p "Hello" --json
```

### In-Chat Slash Commands

- `/login` — Open browser OAuth (or `/login email <addr>`, `/login code <addr> <6-digits>`, `/login key <token>`)
- `/logout` & `/whoami` — Manage OpenAgents Cloud session and view USD credits
- `/mode [auto|cloud|local]` — Switch between unified, Cloud-only, and Local-only mode live
- `/model [id|#]` — View grouped **Cloud** and **Local** models and switch (selecting `local/psionic-qwen4-35b-a3b` or `local/psionic-inkling-2-mini` auto-boots the local Psionic Metal server!)
- `/status`, `/usage`, `/clear`, `/help`, `/exit`

## Documentation & Build Plan

Start in [`docs/README.md`](docs/README.md):

1. [`docs/01-assessment-fork-vs-fresh.md`](docs/01-assessment-fork-vs-fresh.md) — Why Psionic Code starts fresh instead of forking `~/work/cc`.
2. [`docs/02-architecture-and-effect-mapping.md`](docs/02-architecture-and-effect-mapping.md) — 9-layer Effect v4 architecture, Claude Code → Effect v4 crosswalk, and `@opentui/core` TUI design.
3. [`docs/03-reuse-and-adaptation-matrix.md`](docs/03-reuse-and-adaptation-matrix.md) — Concrete file-by-file inventory of what to reuse directly, wrap, or build new across this monorepo and OpenCode.
4. [`docs/04-build-roadmap.md`](docs/04-build-roadmap.md) — Ordered 6-phase build plan with acceptance criteria, Vitest + `@anomaly/tear` gates, and real E2E verification requirements.
5. [`docs/05-opencode-study-and-adaptations.md`](docs/05-opencode-study-and-adaptations.md) — Findings from studying `anomalyco/opencode` (MIT).

## Verification Commands

```sh
pnpm --dir apps/psionic-code check
pnpm --dir apps/psionic-code test
pnpm effect:diagnostics:psionic-code
```
