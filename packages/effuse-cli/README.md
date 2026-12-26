# `@openagentsinc/effuse-cli`

> **Disambiguation:** **Effuse (`v0.x`/`1.0`)** is OpenAgents' greenfield **Effect `4.2.0` full-stack web framework** ("Laravel for Effect v4"), completely independent of the retired Dec 2025–Feb 2026 Effect-v3 `UITree` prototype archived in `docs/mobile/effect-native-audit.md`.

Standalone command-line toolkit (`effuse`) for scaffolding, running, migrating, inspecting, and looking up offline documentation in **Effuse** applications.

## Commands

```sh
effuse new <name> [--fullstack | --api]   # Scaffold a new Effuse application
effuse dev                                # Supervise HTTP server, worker, and Vite dev processes
effuse build                              # Typecheck, validate boot, and verify client/server boundary
effuse migrate                            # Apply pending forward-only SQL migrations
effuse migrate:fresh                      # Reset non-production schema and replay migrations
effuse schema:dump                        # Dump applied schema to database/schema/schema.sql
effuse route:list                         # List registered HTTP routes and middleware
effuse workflow:list                      # List registered 5-table durable workflows
effuse event:list                         # List built-in and application events & listeners
effuse docs [guide]                       # Resolve or print bundled offline @openagentsinc/effuse/docs
```

## Coding-Agent Single-Line JSON Mode

When invoked with `--json` / `--agent` or inside an automated coding-agent environment (`AI_AGENT`, `CLAUDECODE`, `CODEX`, `OPENCODE`, `ANTIGRAVITY_AGENT`), `effuse`:
1. Never blocks on interactive TTY prompts (`0` stdin reads).
2. Redirects step/build output to a timestamped log file in `os.tmpdir()`.
3. Emits a single-line JSON receipt (`{ ok, command, path, logPath, ... }`) to `stdout`.
