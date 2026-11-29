# OpenAgents MCP `2026-07-28` React Example App

Interactive React 19 + Vite + TypeScript workbench for inspecting and consuming OpenAgents' hosted MCP `2026-07-28` endpoints (`https://openagents.com/mcp`) or local servers such as `examples/mcp/mock-control-plane-server.coax`.

## Features

- **OAuth 2.1 & Stateless Protocol Probe**: Verifies RFC 9728 PRM (`/.well-known/oauth-protected-resource/mcp`), CIMD (`/.well-known/oauth-client.json`), strict stateless `405` (`GET`/`DELETE`), `401 WWW-Authenticate` Bearer challenge, and RFC 9449 DPoP proof guard.
- **Dual-Era MCP Client (`src/mcpClient.ts`)**: Speaks `2026-07-28` `server/discover` with W3C `traceparent` (`SEP-414`), `Mcp-Method`/`Mcp-Name` (`SEP-2243`), direct JSON & SSE streaming responses, SEP-2549 `ttlMs` resource caching, and automatic `2025-11-25` `initialize` fallback.
- **Interactive Explorer**: Browse and invoke tools, inspect cached resources/skills (`skill://openagents/control-plane/SKILL.md`), fetch prompt templates, and watch live wire traces.

## Commands

```bash
cd examples/mcp/react-app
pnpm install
pnpm dev      # http://localhost:5179 (proxies /mcp and /.well-known to $OA_MCP_TARGET or https://openagents.com)
pnpm check    # tsc --noEmit
pnpm test     # Vitest + React Testing Library
pnpm build    # Production bundle in dist/
```

To target the local Coax mock server without CORS setup:

```bash
OA_MCP_TARGET=http://127.0.0.1:18490 pnpm dev
# Then enter http://localhost:5179/mcp in the Endpoint URL box and token oa-demo-token
```
