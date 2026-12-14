---
path: /docs/agents
mdPath: /docs/agents.md
title: For agents
navLabel: Using these docs
group: For agents
order: 120
description: "How AI agents can programmatically consume OpenAgents documentation as Markdown and interact with OpenAgents via MCP, REST API v1, NLWeb /ask, and WebMCP."
schemaType: TechArticle
keywords: agents, markdown, llms.txt, agents.md, ard, openapi, mcp, nlweb, webmcp, content negotiation
---
# For agents

Every page on OpenAgents is built for programmatic consumption. Skip HTML scraping and read clean Markdown, discovery catalogs, OpenAPI schemas, or live MCP tools directly.

## Consume any doc as Markdown

Every documentation and public page has a direct `.md` mirror and supports HTTP content negotiation via `Accept: text/markdown`:

```sh
# Direct .md mirror (exact Markdown + YAML frontmatter)
curl -sS {{origin}}/docs/models/psionic-qwen-4.md
curl -sS {{origin}}/docs/sandboxes.md

# Or negotiate Markdown on any canonical URL
curl -sS -H "Accept: text/markdown" {{origin}}/docs/api
```

Responses include `Vary: Accept` and RFC 8288 `Link` headers pointing to `rel="canonical"`, `rel="alternate"` (`text/markdown`), `rel="describedby"` (`/AGENTS.md`), and `rel="service-desc"` (`/openapi.json`).

## Indexes and discovery catalogs

| Endpoint | Purpose |
| --- | --- |
| [`/AGENTS.md`]({{origin}}/AGENTS.md) | Canonical Detect → Act → Verify agent setup & steering router |
| [`/llms.txt`]({{origin}}/llms.txt) | Site-wide LLM index of docs, APIs, and agent protocols |
| [`/docs/llms.txt`]({{origin}}/docs/llms.txt) | Focused index of all documentation `.md` URLs |
| [`/api/llms.txt`]({{origin}}/api/llms.txt) | Focused index for `/api/v1/*` and OpenAPI 3.1 |
| [`/openapi.json`]({{origin}}/openapi.json) | OpenAPI 3.1 specification with operationIds and ProblemDetails schemas |
| [`/.well-known/ard.json`]({{origin}}/.well-known/ard.json) | Agent-Ready Discovery (ARD v0.91) catalog |
| [`/.well-known/ai-catalog.json`]({{origin}}/.well-known/ai-catalog.json) | Machine-readable AI service & capability catalog |
| [`/.well-known/api-catalog`]({{origin}}/.well-known/api-catalog) | RFC 9727 API Catalog linkset |
| [`/.well-known/agent-card.json`]({{origin}}/.well-known/agent-card.json) | A2A Agent Card for agent-to-agent discovery |
| [`/.well-known/agent-skills/index.json`]({{origin}}/.well-known/agent-skills/index.json) | SHA-256 verified Agent Skills index |
| [`/feeds/pages.jsonl`]({{origin}}/feeds/pages.jsonl) | Streaming JSONL feed of all public pages |

## Interact programmatically

### 1. Streamable HTTP MCP (`2026-07-28`)

Connect directly to the Control Plane (`POST {{origin}}/mcp`) or Progressive Gateway (`POST {{origin}}/mcp/gateway`). Inspect capabilities first via the unauthenticated server cards:

```sh
curl -sS {{origin}}/mcp/server-card | jq .
curl -sS {{origin}}/mcp/gateway/server-card | jq .
```

See the [MCP Reference]({{origin}}/docs/mcp) for OAuth 2.1 discovery and scopes (`mcp:read`, `mcp:write`, `mcp:desktop`).

### 2. REST API v1

Use [`/openapi.json`]({{origin}}/openapi.json) and the [REST API v1]({{origin}}/docs/api) guide for inference (`/api/v1/chat/completions`), conversations, projects, hosts, and memory. All endpoints emit `API-Version`, IETF `RateLimit` headers, and RFC 9457 `application/problem+json` error objects with actionable `resolution` hints.

### 3. NLWeb Q&A (`POST /ask`)

Query OpenAgents documentation in natural language via NLWeb v0.55 (supports JSON or SSE streaming):

```sh
curl -sS -X POST {{origin}}/ask \
  -H "Content-Type: application/json" \
  -d '{"query":"How do I call openagents/pq4a-confidential with reasoning disabled?"}' | jq .
```

### 4. Browser WebMCP

When browsing `{{origin}}` inside a WebMCP-capable browser, OpenAgents registers structured tools on `document.modelContext` (such as `openagents_navigate`) so browser agents can act without brittle DOM scraping.

## Agent authentication

Start at [`/auth.md`]({{origin}}/auth.md) for the complete OAuth 2.1 + PKCE `S256` and Bearer token walkthrough, or discover endpoints automatically from:

- [`/.well-known/oauth-protected-resource`]({{origin}}/.well-known/oauth-protected-resource) (RFC 9728)
- [`/.well-known/oauth-authorization-server`]({{origin}}/.well-known/oauth-authorization-server) (RFC 8414)
- [`/.well-known/oauth-client.json`]({{origin}}/.well-known/oauth-client.json)
