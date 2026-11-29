# OpenAgents MCP `2026-07-28` TypeScript / Effect v4 CLI Example App

Installable TypeScript CLI (`openagents-mcp-cli`) built with **Effect v4 (`effect@4.1.7`)** consuming OpenAgents' MCP `2026-07-28` Streamable HTTP & Stdio endpoints.

## Commands

```bash
cd examples/mcp/cli-app
pnpm install
pnpm check    # tsc --noEmit
pnpm test     # Vitest integration suite
pnpm build    # Compiles dist/cli.js (bin: openagents-mcp-cli)
```

### Usage Examples

```bash
# 1. Live unauthenticated probe against https://openagents.com/mcp
node dist/cli.js probe --require-cimd --require-dpop

# 2. Authenticated Streamable HTTP Control Plane calls
node dist/cli.js discover --token "$OPENAGENTS_API_TOKEN"
node dist/cli.js tools --token "$OPENAGENTS_API_TOKEN"
node dist/cli.js call list_conversations '{"limit":5}' --token "$OPENAGENTS_API_TOKEN"
node dist/cli.js read skill://openagents/control-plane/SKILL.md --token "$OPENAGENTS_API_TOKEN"
node dist/cli.js prompt delegate_task '{"goal":"Verify MCP"}' --token "$OPENAGENTS_API_TOKEN"

# 3. Interactive terminal REPL (with SEP-2549 resource caching)
node dist/cli.js repl --token "$OPENAGENTS_API_TOKEN"

# 4. Stdio MCP consumer (e.g. openagents-mcp.mjs or Coax stdio-server)
node dist/cli.js stdio prompt delegate_task '{"goal":"Ship"}' -- node /path/to/openagents-mcp.mjs
```
