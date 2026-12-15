---
path: /docs/psionic-code/tools-mcp-and-skills
mdPath: /docs/psionic-code/tools-mcp-and-skills.md
title: Tools, Permissions, Checkpoints, MCP & Skills — Psionic Code
navLabel: Tools, MCP & Skills
group: Psionic Code
order: 45
description: "Workspace tools synced with OpenAgents Desktop, auto/plan/ask permission modes, git workspace checkpoints (/checkpoint, /undo), stdio and Streamable HTTP MCP client, SKILL.md skills, and AGENTS.md project instructions in Psionic Code."
schemaType: TechArticle
keywords: psionic code tools, mcp client, stdio mcp, streamable http, skills, skill.md, checkpoints, undo, permission modes, webfetch, todowrite
---
# Tools, Permissions, Checkpoints, MCP & Skills

Psionic Code reuses `@openagentsinc/agent`'s workspace tool suite, MCP discovery, skill discovery, and git checkpointer so terminal sessions stay 100% consistent with OpenAgents Desktop.

## Built-in workspace & productivity tools

Run `/tools` inside any session to inspect the active tool pool:

| Tool | Access | Purpose |
|---|---|---|
| `read` | Read-only | Read UTF-8 files with 1-based line numbers (`offset`, `limit`) |
| `list` | Read-only | List directory entries inside the workspace |
| `glob` | Read-only | Fast workspace file globbing |
| `grep` | Read-only | Regex content search with optional file glob and path filters |
| `env_info` | Read-only | Inspect active model, provider, OS/arch, and workspace root |
| `write` | Write | Create or overwrite files (renders compact colored inline diff in TUI) |
| `edit` | Write | Exact `oldString` → `newString` surgical edits (renders colored inline diff in TUI) |
| `bash` | Shell | Execute bounded shell/git commands inside the workspace |
| `todoread` / `todowrite` | Session | Structured task checklist (`pending`, `in_progress`, `completed`, `cancelled`; drives `/todos`, footer counter, and `/persistent` follow-ups) |
| `webfetch` | Read-only | Fetch public HTTP/HTTPS docs with 15s timeout, SSRF loopback/private-IP blocklist, and HTML-to-Markdown conversion |
| `agent` | Delegation | Spawn parallel `explore`, `plan`, or `general` subagents |
| `skill` | Read-only | Load discovered workspace/global `SKILL.md` instructions on demand |
| `get_goal` / `create_goal` / `update_goal` | Goal | Manage persistent thread goals in `/goal` mode |

## Permission modes (`Shift+Tab` / `/perm`)

Cycle permission enforcement live with **`Shift+Tab`** or `/perm <auto|plan|ask>`:

- **`auto` (default):** Executes workspace read, write, edit, and shell tools automatically.
- **`plan` (read-only):** Filters mutating tools (`write`, `edit`, `bash`) out of the model's active tool list and blocks any mutating call (`perm:plan` shown in footer). Ideal for safe codebase exploration and design reviews.
- **`ask` (interactive approval):** Pauses before every mutating tool call and renders an inline approval bar above the composer (`perm:ask` shown in footer):
  ```text
  Allow write(src/index.ts)?  [y] Yes · [a] Always for write · [n] No
  ```
  Press **`y`** (or `Enter`) to approve once, **`a`** to approve that tool for the rest of the session, or **`n`** (or `Esc`) to deny cleanly.

## Git workspace checkpoints (`/checkpoint`, `/undo`)

Psionic Code integrates `@openagentsinc/agent`'s git checkpointer (`refs/openagents-checkpoints/*`) so you can snapshot and roll back your working tree without cluttering `git log` or stashes:

```text
/checkpoint before-refactor     # Save a labeled snapshot of tracked + untracked workspace files
/checkpoints                    # List saved checkpoints for the current repository
/undo                           # Restore the workspace to the latest saved checkpoint
/undo before-refactor           # Restore a specific named checkpoint
```

## MCP client (`/mcp`)

Psionic Code ships a real **JSON-RPC 2.0 MCP client** supporting both **`stdio`** child-process servers and **Streamable `http`** (JSON + SSE) servers:

- **Secret-safe multi-tool discovery:** Automatically discovers servers configured in `.mcp.json`, `~/.openagents/psionic-code/mcp.json`, and existing Claude, Cursor, Codex, and Gemini configs (expanding `${ENV_VAR}` references safely without logging secrets).
- **Prompt-cache-safe dynamic tool partition:** Connected MCP tools are registered as `mcp__<server>__<tool>` in a separate sorted dynamic partition appended *after* built-in tools so connecting or disconnecting MCP servers never invalidates your built-in tool prompt-cache prefix.

```text
/mcp                      # List discovered MCP servers, transport, and connection status
/mcp connect <name|all>   # Connect a specific server or all discovered servers
/mcp disconnect <name|all># Cleanly terminate stdio child processes / close connections
/mcp refresh              # Re-scan MCP config files
```

Example `.mcp.json` in your repository root:

```json
{
  "mcpServers": {
    "openagents": {
      "type": "streamable-http",
      "url": "{{origin}}/mcp"
    },
    "local-helper": {
      "command": "node",
      "args": ["./scripts/mcp-helper.mjs"]
    }
  }
}
```

## Unified skills, custom commands & project instructions

### `SKILL.md` skills & custom Markdown commands (`/skills`)

Psionic Code automatically discovers:

- Workspace and user skills in `.agents/skills/*/SKILL.md`, `.claude/skills/*/SKILL.md`, and `~/.openagents/skills/*/SKILL.md`.
- Custom Markdown slash commands in `.agents/commands/*.md`, `.claude/commands/*.md`, and `.opencode/commands/*.md`.

Run `/skills` to list everything discovered, invoke any skill or command directly with `/<name> [args]` (also surfaced in the live `/` autocomplete popup), or let the model read skill instructions on demand via the `skill` tool.

### Automatic project instructions & `@file` mentions

- **Project instructions:** `AGENTS.md`, `CLAUDE.md`, and `.openagents/instructions.md` in your workspace are discovered automatically and appended after the static system-prompt boundary so the static prefix stays cache-hot.
- **`@file` mentions:** Type `@` in the composer to open the fuzzy workspace file picker (`↑`/`↓`/`Tab`/`Enter`). Submitting a prompt containing `@relative/path` automatically attaches a bounded excerpt of that file (confined strictly inside the workspace root) to the turn.
