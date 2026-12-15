---
path: /docs/desktop
mdPath: /docs/desktop.md
title: Desktop & CLI
navLabel: Desktop & CLI
group: Clients
order: 100
description: "Install OpenAgents Desktop on macOS, Windows, or Linux, run local Agent Q for $0, and inspect hosts with the oa-desktop CLI."
schemaType: TechArticle
keywords: desktop, cli, macos, windows, linux, agent q, local, oa-desktop
---
# Desktop & CLI

OpenAgents Desktop brings local coding agents, live workspace sync, and zero-Python Apple Silicon inference to macOS, Windows, and Linux.

## Install Desktop

Download the latest signed release from [{{origin}}/download]({{origin}}/download):

- **macOS (Apple Silicon)**: Notarized `.dmg` or `.zip` (macOS 14+).
- **Windows (x64 & ARM64)**: Signed `.exe` installer (Windows 10+).
- **Linux (x64 & ARM64)**: `AppImage` and `.deb` packages.

See [{{origin}}/changelog]({{origin}}/changelog) for release notes and SHA256 checksums.

## Local Agent Q ($0.00)

OpenAgents Desktop runs local Agent Q coding turns directly against your folders with zero account or API key required. When you want cloud sync or hosted models, log in and pair your machine in one click.

## CLI diagnostics & tooling

Use the `oa-desktop` CLI to verify local setup, list paired workstations, inspect chats, and drive local Agent Q:

```sh
oa-desktop doctor --json
oa-desktop hosts --json
oa-desktop chats list --source all --limit 10 --json
oa-desktop agent-q status --json
```

OpenAgents also ships **[Psionic Code]({{origin}}/docs/psionic-code)** (our fullscreen Effect v4 terminal coding agent with Cloud & Local Metal inference, parallel subagents, MCP, checkpoints, and `/goal` + `/persistent` modes) alongside focused standalone CLIs (`oa-pro`, `oa-mcp`, `oa-chats`, `openagents-mcp`) downloadable directly from `{{origin}}/<name>.cjs` and the native `openagents` CLI (`apps/cli/`). See [CLI Overview]({{origin}}/docs/cli) for the complete reference.
