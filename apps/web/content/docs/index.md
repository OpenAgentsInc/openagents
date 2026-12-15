---
path: /docs
mdPath: /docs.md
title: OpenAgents Documentation
navLabel: Overview
group: Get started
order: 10
description: "Documentation for OpenAgents: Psionic Qwen 4 Abliterated open-weight models, Confidential Cloud, REST API v1, MCP 2026-07-28, CLIs, SDKs, and Desktop/Web clients."
schemaType: TechArticle
keywords: docs, documentation, quickstart, guide, models, sdk, cli, workspace, mcp, api
---
# OpenAgents Documentation

Build with open-weight frontier models, hardware-attested Confidential Cloud inference, and coding agents across desktop, web, mobile, MCP `2026-07-28`, and REST `v1`.

## Where to start

- **[Quickstart]({{origin}}/docs/quickstart)** — Get an API key and run your first completion in under a minute.
- **[Psionic Code]({{origin}}/docs/psionic-code)** — Fullscreen Effect v4 + `@opentui/core` terminal coding agent with Cloud (Neon, Carbon, PQ4A) & Local Metal inference, parallel subagents, MCP, skills, checkpoints, and `/goal` + `/persistent` modes.
- **[Psionic Qwen 4 Abliterated]({{origin}}/docs/models/psionic-qwen-4)** — Model IDs, OpenAI-compatible SDK usage, 1M context, tool calling, and local Apple Silicon serving.
- **[Confidential Cloud]({{origin}}/docs/models/confidential-cloud)** — Intel TDX + NVIDIA H100 CC hardware isolation and VRAM zeroing.
- **[REST API v1]({{origin}}/docs/api)** — Versioned HTTP endpoints, rate limits, streaming SSE, and RFC 9457 errors.
- **[MCP Reference]({{origin}}/docs/mcp)** — Streamable HTTP `/mcp`, Progressive Gateway `/mcp/gateway`, and OAuth 2.1 discovery.
- **[CLI Overview]({{origin}}/docs/cli)** — Native `openagents` CLI and standalone `oa-desktop`, `oa-pro`, `oa-mcp`, and `oa-chats` tools.

## Quickstart

### Call Psionic Qwen 4 Abliterated

```sh
curl -sS {{origin}}/api/v1/chat/completions \
  -H "Authorization: Bearer $OPENAGENTS_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "openagents/pq4a-confidential",
    "messages": [
      { "role": "user", "content": "Write a TypeScript retry helper with exponential backoff." }
    ]
  }'
```

### Connect MCP

Use OAuth 2.1 with RFC 9728, RFC 8414, and PKCE `S256`:

```json
{
  "mcpServers": {
    "openagents": {
      "type": "streamable-http",
      "url": "{{origin}}/mcp"
    },
    "openagents-gateway": {
      "type": "streamable-http",
      "url": "{{origin}}/mcp/gateway"
    }
  }
}
```

### Install CLIs & Workspace SDK

```sh
mkdir -p ~/.openagents/bin
curl -fsSL {{origin}}/oa-desktop.cjs -o ~/.openagents/bin/oa-desktop && chmod +x ~/.openagents/bin/oa-desktop
curl -fsSL {{origin}}/oa-pro.cjs     -o ~/.openagents/bin/oa-pro     && chmod +x ~/.openagents/bin/oa-pro
curl -fsSL {{origin}}/oa-mcp.cjs     -o ~/.openagents/bin/oa-mcp     && chmod +x ~/.openagents/bin/oa-mcp
export PATH="$HOME/.openagents/bin:$PATH"
```

For typed TypeScript and Python 3.11+ clients over the Workspace Action Bus, generate or import `@openagentsinc/workspace-sdk` via `oa-pro sdk generate`.

### Machine-readable discovery

```sh
curl -sS {{origin}}/.well-known/ard.json | jq .
curl -sS {{origin}}/.well-known/api-catalog | jq .
curl -sS -H "Accept: text/markdown" {{origin}}/docs
```

## Architecture

- **Models**: Apache-2.0 open weights including Psionic Qwen 4 Abliterated (`35B-A3B`, 1M context).
- **Runtime**: Zero-Python CUDA, Metal 4, and Cloud TPU inference with Confidential Cloud isolation.
- **Clients**: Web, Desktop, iOS, and Android with live conversation sync.
- **Worker**: Cloud Linux sandboxes and local Mac execution with ephemeral, revocable credentials.

## Additional indexes

- [OpenAPI 3.1]({{origin}}/openapi.json)
- [Agent auth]({{origin}}/auth.md)
- [AGENTS.md]({{origin}}/AGENTS.md)
- [Pricing]({{origin}}/pricing)
- [Docs index]({{origin}}/docs/llms.txt)
