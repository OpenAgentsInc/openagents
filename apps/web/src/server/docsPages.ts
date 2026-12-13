import {
  renderActionBusCatalogMarkdown,
  renderApiEndpointGroupsMarkdown,
  renderCliOverviewMarkdown,
  renderMcpToolCatalogMarkdown,
  renderMeshModelsTableMarkdown,
  renderOaDesktopCliMarkdown,
  renderOaMcpCliMarkdown,
  renderOaProCliMarkdown,
  renderOpenAgentsCliMarkdown
} from "./generatedDocsData.ts"

export interface DocsNavItem {
  readonly label: string
  readonly path: string
}

export interface DocsNavGroup {
  readonly title: string
  readonly items: ReadonlyArray<DocsNavItem>
}

export interface DocsPageEntry {
  readonly path: string
  readonly mdPath: string
  readonly title: string
  readonly navLabel: string
  readonly group: string
  readonly description: string
  readonly schemaType: "WebPage" | "TechArticle" | "WebAPI" | "Offer"
  readonly keywords: ReadonlyArray<string>
  readonly layout: "docs"
  readonly bodyMarkdown: (origin: string, apiVersion: string, docsOrigin: string) => string
}

export const DOCS_PAGES: ReadonlyArray<DocsPageEntry> = [
  {
    path: "/docs",
    mdPath: "/docs.md",
    title: "OpenAgents Documentation",
    navLabel: "Overview",
    group: "Get started",
    description:
      "Documentation for OpenAgents: Psionic Qwen 4 Abliterated open-weight models, Confidential Cloud, REST API v1, MCP 2026-07-28, and Desktop/Web clients.",
    schemaType: "TechArticle",
    keywords: ["docs", "documentation", "quickstart", "guide", "models", "sdk", "cli", "workspace", "mcp", "api"],
    layout: "docs",
    bodyMarkdown: (o, _apiVersion, docsOrigin) => `# OpenAgents Documentation

Build with open-weight frontier models, hardware-attested Confidential Cloud inference, and coding agents across desktop, web, mobile, MCP \`2026-07-28\`, and REST \`v1\`.

## Where to start

- **[Quickstart](${o}/docs/quickstart)** — Get an API key and run your first completion in under a minute.
- **[Psionic Qwen 4 Abliterated](${o}/docs/models/psionic-qwen-4)** — Model IDs, OpenAI-compatible SDK usage, 1M context, tool calling, and local Apple Silicon serving.
- **[Confidential Cloud](${o}/docs/models/confidential-cloud)** — Intel TDX + NVIDIA H100 CC hardware attestation and VRAM zeroing.
- **[REST API v1](${o}/docs/api)** — Versioned HTTP endpoints, rate limits, streaming SSE, and RFC 9457 errors.
- **[MCP Reference](${o}/docs/mcp)** — Streamable HTTP \`/mcp\`, Progressive Gateway \`/mcp/gateway\`, and OAuth 2.1 discovery.

## Quickstart

### Call Psionic Qwen 4 Abliterated

\`\`\`sh
curl -sS ${o}/api/v1/chat/completions \\
  -H "Authorization: Bearer $OPENAGENTS_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "confidential/psionic-qwen4",
    "messages": [
      { "role": "user", "content": "Write a TypeScript retry helper with exponential backoff." }
    ]
  }'
\`\`\`

### Connect MCP

Use OAuth 2.1 with RFC 9728, RFC 8414, and PKCE \`S256\`:

\`\`\`json
{
  "mcpServers": {
    "openagents": {
      "type": "streamable-http",
      "url": "${o}/mcp"
    },
    "openagents-gateway": {
      "type": "streamable-http",
      "url": "${o}/mcp/gateway"
    }
  }
}
\`\`\`

### Install CLIs & Workspace SDK

\`\`\`sh
mkdir -p ~/.openagents/bin
curl -fsSL ${o}/oa-desktop.cjs -o ~/.openagents/bin/oa-desktop && chmod +x ~/.openagents/bin/oa-desktop
curl -fsSL ${o}/oa-pro.cjs     -o ~/.openagents/bin/oa-pro     && chmod +x ~/.openagents/bin/oa-pro
curl -fsSL ${o}/oa-mcp.cjs     -o ~/.openagents/bin/oa-mcp     && chmod +x ~/.openagents/bin/oa-mcp
export PATH="$HOME/.openagents/bin:$PATH"
\`\`\`

For typed TypeScript and Python 3.11+ clients over the 315-action Workspace Action Bus, generate or import \`@openagentsinc/workspace-sdk\` via \`oa-pro sdk generate\`.

### Machine-readable discovery

\`\`\`sh
curl -sS ${o}/.well-known/ard.json | jq .
curl -sS ${o}/.well-known/api-catalog | jq .
curl -sS -H "Accept: text/markdown" ${o}/docs
\`\`\`

## Architecture

- **Models**: Apache-2.0 open weights including Psionic Qwen 4 Abliterated (\`35B-A3B\`, 1M context).
- **Runtime**: Zero-Python CUDA, Metal 4, and Cloud TPU inference with Confidential Cloud attestation.
- **Clients**: Web, Desktop, iOS, and Android with live conversation sync.
- **Worker**: Cloud Linux sandboxes and local Mac execution with ephemeral, revocable credentials.

## Additional indexes

- [OpenAPI 3.1](${o}/openapi.json)
- [Agent auth](${o}/auth.md)
- [AGENTS.md](${o}/AGENTS.md)
- [Pricing](${o}/pricing)
- [Docs index](${o}/docs/llms.txt)`
  },
  {
    path: "/docs/quickstart",
    mdPath: "/docs/quickstart.md",
    title: "Quickstart",
    navLabel: "Quickstart",
    group: "Get started",
    description: "Create an API key, run your first Psionic Qwen 4 Abliterated completion, or launch OpenAgents Desktop locally.",
    schemaType: "TechArticle",
    keywords: ["quickstart", "getting started", "api key", "sdk", "desktop", "setup"],
    layout: "docs",
    bodyMarkdown: (o) => `# Quickstart

Go from zero to your first completion on \`confidential/psionic-qwen4\` or a local coding agent in 60 seconds.

## 1. Create an API key

Log in at [${o}/login](${o}/login), open **Settings → API keys**, and create a scoped key. Export it in your shell:

\`\`\`sh
export OPENAGENTS_API_KEY="oa_live_..."
\`\`\`

New accounts can add pay-as-you-go credits under **Billing**, or run models locally for \`$0.00\` with no account required.

## 2. Run your first completion

OpenAgents exposes an OpenAI-compatible \`/api/v1/chat/completions\` endpoint, so existing SDKs work by swapping \`baseURL\` and \`apiKey\`:

\`\`\`ts
import OpenAI from "openai"

const client = new OpenAI({
  baseURL: "${o}/api/v1",
  apiKey: process.env.OPENAGENTS_API_KEY
})

const response = await client.chat.completions.create({
  model: "confidential/psionic-qwen4",
  messages: [
    { role: "system", content: "You are a concise systems engineer." },
    { role: "user", content: "Explain how Intel TDX protects inference prompts." }
  ]
})

console.log(response.choices[0]?.message.content)
\`\`\`

## 3. Stream responses

Set \`stream: true\` to receive Server-Sent Events (SSE) as tokens are generated:

\`\`\`sh
curl -sN ${o}/api/v1/chat/completions \\
  -H "Authorization: Bearer $OPENAGENTS_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "confidential/psionic-qwen4",
    "stream": true,
    "messages": [{ "role": "user", "content": "List three properties of lock-free ring buffers." }]
  }'
\`\`\`

## 4. Or install OpenAgents Desktop

Download the signed macOS, Windows, or Linux app from [${o}/download](${o}/download). Local Agent Q works out of the box on Apple Silicon with zero cloud login required.`
  },
  {
    path: "/docs/models/psionic-qwen-4",
    mdPath: "/docs/models/psionic-qwen-4.md",
    title: "Psionic Qwen 4 Abliterated",
    navLabel: "Psionic Qwen 4 Abliterated",
    group: "Models",
    description:
      "How to use Psionic Qwen 4 Abliterated: model IDs, OpenAI-compatible API, reasoning controls, tool calling, 1M context, and local Apple Silicon serving.",
    schemaType: "TechArticle",
    keywords: [
      "psionic",
      "qwen 4",
      "abliterated",
      "model",
      "inference",
      "tool calling",
      "reasoning",
      "apple silicon",
      "1m context"
    ],
    layout: "docs",
    bodyMarkdown: (o) => `# Psionic Qwen 4 Abliterated

Psionic Qwen 4 Abliterated is a 35B-A3B Mixture-of-Experts open-weight model with surgical 14-layer refusal removal (layers \`L11–L24\`), a 1M token context window, and hardware-attested Confidential Cloud inference.

## Model IDs

| Model ID | Deployment | Context | Speed |
| --- | --- | --- | --- |
| \`confidential/psionic-qwen4\` | Intel TDX + NVIDIA H100 CC | 1,000,000 tokens | 111.6 tok/s |
| \`psionic-qwen4\` | Cloud TPU v6e-8 | 1,000,000 tokens | 3,238 tok/s |
| \`psionic-qwen4-35b-a3b\` | Local Apple Silicon / CUDA | 262,144–1M tokens | 60.5 tok/s (M-series) |

## Python SDK

\`\`\`python
from openai import OpenAI
import os

client = OpenAI(
    base_url="${o}/api/v1",
    api_key=os.environ["OPENAGENTS_API_KEY"],
)

completion = client.chat.completions.create(
    model="confidential/psionic-qwen4",
    messages=[
        {"role": "user", "content": "Audit this SQL query for injection vectors."}
    ],
    temperature=0.6,
    max_tokens=2048,
)

print(completion.choices[0].message.content)
\`\`\`

## TypeScript SDK

\`\`\`ts
import OpenAI from "openai"

const client = new OpenAI({
  baseURL: "${o}/api/v1",
  apiKey: process.env.OPENAGENTS_API_KEY
})

const stream = await client.chat.completions.create({
  model: "confidential/psionic-qwen4",
  stream: true,
  messages: [{ role: "user", content: "Draft a zero-copy parser for length-prefixed frames." }]
})

for await (const chunk of stream) {
  process.stdout.write(chunk.choices[0]?.delta?.content ?? "")
}
\`\`\`

## Reasoning controls

Psionic Qwen 4 Abliterated supports both chain-of-thought reasoning and direct non-reasoning answers:

- **Default (reasoning on)**: Best for multi-step coding, math, and GPQA-class analysis (\`88.8%\` GPQA Diamond, \`4.2%\` SimpleQA hallucinations, \`0.0%\` prompt-injection ASR on AgentDojo).
- **Direct mode (reasoning off)**: Pass \`"reasoning_effort": "none"\` for lowest latency and \`99.8%\` direct compliance on AdvBench.

\`\`\`json
{
  "model": "confidential/psionic-qwen4",
  "reasoning_effort": "none",
  "temperature": 0.6,
  "top_p": 0.95,
  "messages": [
    { "role": "user", "content": "Summarize RFC 9457 Problem Details in five bullet points." }
  ]
}
\`\`\`

## Tool calling

Pass standard OpenAI-format JSON Schema tools. Outer layers \`L00–L10\` and \`L25–L39\` remain bit-exact, preserving strict tool schema adherence and \`0.0%\` prompt-injection hijacking:

\`\`\`json
{
  "model": "confidential/psionic-qwen4",
  "messages": [
    { "role": "user", "content": "Check current GPU utilization on host studio-1." }
  ],
  "tools": [
    {
      "type": "function",
      "function": {
        "name": "get_host_metrics",
        "description": "Return CPU and GPU utilization for a named host.",
        "parameters": {
          "type": "object",
          "properties": {
            "host": { "type": "string" }
          },
          "required": ["host"]
        }
      }
    }
  ]
}
\`\`\`

## Run locally on Apple Silicon

\`psionic-qwen4-serve\` runs zero-Python on Metal 4 with no Python runtime or Docker container required. Pass your local GGUF model path and context size:

\`\`\`sh
psionic-qwen4-serve \\
  --model ~/.openagents/models/qwen4-35b-a3b-q4km.gguf \\
  --host 127.0.0.1 \\
  --port 8080 \\
  --ctx-size 262144
\`\`\`

Then point any OpenAI-compatible client at \`http://127.0.0.1:8080/v1\`.

${renderMeshModelsTableMarkdown()}`
  },
  {
    path: "/docs/models/confidential-cloud",
    mdPath: "/docs/models/confidential-cloud.md",
    title: "Confidential Cloud",
    navLabel: "Confidential Cloud",
    group: "Models",
    description:
      "Hardware-attested inference on Intel TDX and NVIDIA H100 Confidential Computing with per-request VRAM zeroing and zero data retention.",
    schemaType: "TechArticle",
    keywords: ["confidential cloud", "tdx", "h100", "attestation", "privacy", "vram zeroing", "enclave"],
    layout: "docs",
    bodyMarkdown: (o) => `# Confidential Cloud

Models prefixed with \`confidential/\` (such as \`confidential/psionic-qwen4\`) execute strictly inside hardware-isolated Intel TDX Trust Domains paired with NVIDIA H100 Confidential Computing GPUs.

## Security guarantees

- **Encrypted memory**: Prompts, KV caches, and generated tokens stay encrypted in CPU RAM (Intel TDX) and GPU HBM (NVIDIA H100 CC) and are inaccessible to the cloud host OS or hypervisor.
- **Per-request VRAM zeroing**: KV-cache pages are scrubbed immediately when a request finishes or disconnects.
- **Zero data retention**: Request bodies and completions are never logged, cached on disk, or used for training.
- **Native zero-Python binary**: \`psionic-qwen4-serve\` runs directly inside the measured enclave image with a minimal trusted computing base.

## Enforce TEE-only routing

Pin requests strictly to hardware-attested Confidential Cloud nodes using the \`confidential/\` model prefix, the \`@tier:tee\` selector, or the \`X-OpenAgents-Min-Tier: tee\` header so requests never fall back to non-enclave hosts:

\`\`\`sh
curl -sS ${o}/api/v1/chat/completions \\
  -H "Authorization: Bearer $OPENAGENTS_API_KEY" \\
  -H "Content-Type: application/json" \\
  -H "X-OpenAgents-Min-Tier: tee" \\
  -d '{
    "model": "confidential/psionic-qwen4",
    "messages": [
      { "role": "user", "content": "Review this authentication handler for timing side channels." }
    ]
  }'
\`\`\`

If no TEE node is available, the router fails closed rather than downgrading isolation.

## Choosing between Confidential Cloud and TPU

| Backend | Model ID | Throughput | Isolation |
| --- | --- | --- | --- |
| Intel TDX + H100 CC | \`confidential/psionic-qwen4\` | 111.6 tok/s | Hardware enclave + VRAM zeroing |
| Cloud TPU v6e-8 | \`psionic-qwen4\` | 3,238 tok/s | High-throughput batch & streaming |`
  },
  {
    path: "/docs/api",
    mdPath: "/docs/api.md",
    title: "OpenAgents REST API v1",
    navLabel: "REST API v1",
    group: "Platform",
    description:
      "REST API v1 reference: versioning, RFC 9457 errors, IETF rate limits, pagination, and OpenAPI 3.1.",
    schemaType: "WebAPI",
    keywords: ["api", "rest", "openapi", "versioning", "rate limits", "errors", "problem+json", "v1"],
    layout: "docs",
    bodyMarkdown: (o, apiVersion) => `# OpenAgents REST API v1

Programmatic access to model inference, conversations, sync, traces (\`/api/v1/*\`), projects, teams, environments, hosts, and memory.

- OpenAPI 3.1: [\`/openapi.json\`](${o}/openapi.json)
- API Catalog: [\`/.well-known/api-catalog\`](${o}/.well-known/api-catalog)
- Auth guide: [\`/auth.md\`](${o}/auth.md)

## Versioning

- Versioned under \`/api/v1/\` with \`API-Version: ${apiVersion}\`.
- Breaking changes bump the major prefix; deprecated routes stay live 90 days (RFC 8594).

## Authentication

Pass a Bearer token from OAuth 2.1 or an API key:

\`\`\`sh
curl -sS ${o}/api/v1/conversations \\
  -H "Authorization: Bearer $OPENAGENTS_TOKEN"
\`\`\`

Protected routes return \`401\` with \`WWW-Authenticate\` and \`application/problem+json\`.

## Rate limits

Responses carry IETF \`RateLimit\` headers:

\`\`\`http
RateLimit-Policy: "default";q=120;w=60
RateLimit: "default";r=119;t=60
RateLimit-Limit: 120
RateLimit-Remaining: 119
RateLimit-Reset: 60
\`\`\`

- \`POST /api/auth/workos/magic/verify\`: 10 / 600s per IP; 5 / 600s and 15 / 3600s per email
- \`POST /api/auth/workos/magic/start\`: 5 / 600s per IP and email
- \`/api/auth/*\`: 20 / 60s per IP
- \`/ask\`: 60 / 60s per IP
- \`/api/*\`: 120 / 60s per IP

Exceeding a bucket returns \`429\` with \`Retry-After\`.

## Errors (RFC 9457)

\`\`\`json
{
  "type": "${o}/docs/api#errors",
  "title": "API route not found",
  "status": 404,
  "code": "api_route_not_found",
  "detail": "The requested OpenAgents API route does not exist.",
  "instance": "${o}/api/v1/unknown",
  "resolution": "Inspect ${o}/openapi.json or ${o}/.well-known/api-catalog.",
  "documentation_url": "${o}/docs/api"
}
\`\`\`

## Pagination and streaming

- **Pagination**: \`limit\` and \`after_event_id\` cursors.
- **Idempotency**: Client event IDs deduplicate retries.
- **Streaming**: SSE at \`GET /api/v1/conversations/{id}/stream\`.

${renderApiEndpointGroupsMarkdown(o)}`
  },
  {
    path: "/docs/api/actions",
    mdPath: "/docs/api/actions.md",
    title: "Workspace Action Bus",
    navLabel: "Action Bus (315 actions)",
    group: "Platform",
    description:
      "Auto-generated catalog of all versioned openagents.* Workspace Action Bus actions invocable via POST /api/v1/invoke, openagents rpc, and @openagentsinc/workspace-sdk.",
    schemaType: "WebAPI",
    keywords: ["action bus", "invoke", "catalog", "rpc", "actions", "rsi", "browser", "machine", "database", "schedule"],
    layout: "docs",
    bodyMarkdown: (o) => renderActionBusCatalogMarkdown(o)
  },
  {
    path: "/docs/mcp",
    mdPath: "/docs/mcp.md",
    title: "OpenAgents MCP Reference",
    navLabel: "MCP Reference",
    group: "Platform",
    description:
      "Streamable HTTP MCP 2026-07-28, Progressive Gateway, and OAuth 2.1 discovery.",
    schemaType: "TechArticle",
    keywords: ["mcp", "model context protocol", "oauth", "scopes", "gateway", "tools", "streamable http"],
    layout: "docs",
    bodyMarkdown: (o) => `# OpenAgents MCP Reference

Streamable HTTP MCP \`2026-07-28\` endpoints on \`${o}\`, plus the standalone \`oa-mcp\` Progressive Gateway CLI.

## Endpoints

- **Control Plane** — \`POST ${o}/mcp\` (OAuth 2.1) — [${o}/mcp/server-card](${o}/mcp/server-card)
- **Gateway** — \`POST ${o}/mcp/gateway\` (OAuth 2.1) — [${o}/mcp/gateway/server-card](${o}/mcp/gateway/server-card)
- **Local Desktop MCP** — \`POST http://127.0.0.1:<port>/mcp/openagents\` (discovered via \`~/.openagents/desktop-control.json\`)

## OAuth 2.1 discovery

Unauthenticated calls return \`401\` with \`WWW-Authenticate\` pointing to RFC 9728 metadata:

\`\`\`sh
curl -i -X POST ${o}/mcp \\
  -H "Content-Type: application/json" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2026-07-28","capabilities":{},"clientInfo":{"name":"agent","version":"1.0"}}}'
\`\`\`

- Protected Resource (RFC 9728): [\`/.well-known/oauth-protected-resource/mcp\`](${o}/.well-known/oauth-protected-resource/mcp)
- Authorization Server (RFC 8414): [\`/.well-known/oauth-authorization-server\`](${o}/.well-known/oauth-authorization-server)
- Client Metadata: [\`/.well-known/oauth-client.json\`](${o}/.well-known/oauth-client.json)
- Auth guide: [\`/auth.md\`](${o}/auth.md)

## Scopes

- \`mcp:read\` — Read chats, projects, hosts, memory, connector schemas.
- \`mcp:write\` — Send messages, manage projects, edit memory, run connector tools.
- \`mcp:desktop\` — Run \`desktop_exec\` and revoke workstation grants.

## Tools

### Control Plane

\`POST ${o}/mcp\` — typed tools for conversations, desktop hosts, projects, memory ledger, connectors, and \`io.modelcontextprotocol/tasks\`.

### Progressive Gateway

\`POST ${o}/mcp/gateway\` — exposes \`skills\`, \`search\`, \`describe\`, \`call\`, and \`execute\` across mounted connectors.

## Example

\`\`\`sh
curl -sS -X POST ${o}/mcp \\
  -H "Authorization: Bearer $OPENAGENTS_TOKEN" \\
  -H "Content-Type: application/json" \\
  -H "MCP-Protocol-Version: 2026-07-28" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
\`\`\`

${renderMcpToolCatalogMarkdown()}`
  },
  {
    path: "/docs/connectors",
    mdPath: "/docs/connectors.md",
    title: "Connectors & Custom OpenAPI",
    navLabel: "Connectors & OpenAPI",
    group: "Platform",
    description:
      "Mount Personal, Team, and Project OAuth, PAT, and Custom OpenAPI connectors with declarative credential placements, AST code-mode, and inline approval resume.",
    schemaType: "TechArticle",
    keywords: ["connectors", "openapi", "oauth", "pat", "code-mode", "approvals", "elicitation", "oa-mcp"],
    layout: "docs",
    bodyMarkdown: (o) => `# Connectors & Custom OpenAPI

Connect external REST APIs and remote MCP servers across **Personal**, **Team**, and **Project** scopes without ever exposing raw tokens to models or sandboxes.

## Scoped connector mounts

Manage connected OAuth providers, Personal Access Tokens (such as GitHub PATs), and Custom OpenAPI connectors from **Settings → Connectors** or via REST:

- \`GET /api/connectors/openapi\` — List persisted Custom OpenAPI connector summaries (non-secret).
- \`POST /api/connectors/openapi\` — Compile an OpenAPI spec into typed tools with declarative credential placements and encrypted credentials.
- \`PATCH /api/connectors/openapi/{mountId}\` — Update access mode, enabled flag, visibility, or display name.
- \`DELETE /api/connectors/openapi/{mountId}\` — Remove a connector and wipe its encrypted credentials.

## Progressive Gateway & AST code-mode

Mounted connectors are automatically searchable and executable through \`POST ${o}/mcp/gateway\` and the \`oa-mcp\` CLI:

\`\`\`sh
oa-mcp search "issues" --limit 10 --json
oa-mcp describe control-plane/list_projects --json
\`\`\`

## Resumable approvals & elicitations

Write tools can pause execution for human approval or structured elicitation. Resume paused requests inline in chat or from the terminal:

\`\`\`sh
oa-mcp resume <REQUEST_ID> --approve --json
oa-mcp resume <REQUEST_ID> --deny --reason "Wait for staging verification" --json
\`\`\``
  },
  {
    path: "/docs/api-keys",
    mdPath: "/docs/api-keys.md",
    title: "API Keys & Credits",
    navLabel: "API Keys & Credits",
    group: "Platform",
    description:
      "Create and revoke scoped API keys, configure credit balances, and enforce per-project spending budgets.",
    schemaType: "TechArticle",
    keywords: ["api keys", "credits", "billing", "usd", "budgets", "scopes", "revoke"],
    layout: "docs",
    bodyMarkdown: (o) => `# API Keys & Credits

Manage scoped credentials and pay-as-you-go credits for hosted inference, cloud sandboxes, and team workspaces.

## Key scopes

Create separate keys for local development, CI pipelines, and production services so each key can be rotated independently:

- **Inference only** — Access to \`/api/v1/chat/completions\` and \`/v1/models\` with zero access to workspace files or desktop hosts.
- **Workspace read/write** — Conversations, projects, memory ledger, and cloud sandboxes.
- **Admin** — Key creation, team membership, and daily project budget caps.

## Credit metering

Hosted inference and cloud sandboxes draw from your prepaid credit balance. Every completion response includes exact token counts and spend so you can reconcile usage per model and tag.

- Set optional daily USD caps per project or per key to prevent runaway loops.
- Top up credits any time from [${o}/settings](${o}/settings) or review plan tiers on [${o}/pricing](${o}/pricing).

## Revoking a key

Revoking a key takes effect immediately across all edge regions and returns \`401\` with an RFC 9457 Problem Details payload on subsequent calls.`
  },
  {
    path: "/docs/cli",
    mdPath: "/docs/cli.md",
    title: "CLI Overview",
    navLabel: "CLI Overview",
    group: "CLI & SDKs",
    description:
      "Complete guide to OpenAgents CLIs and daemons: openagents, oa-desktop, oa-pro, oa-mcp, oa-chats, openagents-mcp, openagents-host, and oa:slack.",
    schemaType: "TechArticle",
    keywords: ["cli", "openagents", "oa-desktop", "oa-pro", "oa-mcp", "oa-chats", "openagents-mcp", "install"],
    layout: "docs",
    bodyMarkdown: (o) => renderCliOverviewMarkdown(o)
  },
  {
    path: "/docs/cli/openagents",
    mdPath: "/docs/cli/openagents.md",
    title: "openagents CLI",
    navLabel: "openagents (native)",
    group: "CLI & SDKs",
    description:
      "Auto-generated command reference for the native Coax openagents CLI (apps/cli/main.coax).",
    schemaType: "TechArticle",
    keywords: ["openagents", "cli", "coax", "rpc", "pylon", "earn", "dictate", "transcribe", "sdk"],
    layout: "docs",
    bodyMarkdown: (o) => renderOpenAgentsCliMarkdown(o)
  },
  {
    path: "/docs/cli/oa-desktop",
    mdPath: "/docs/cli/oa-desktop.md",
    title: "oa-desktop CLI",
    navLabel: "oa-desktop",
    group: "CLI & SDKs",
    description:
      "Auto-generated reference for the standalone oa-desktop CLI: doctor, pair, hosts, exec, chats, worktree, and agent-q.",
    schemaType: "TechArticle",
    keywords: ["oa-desktop", "doctor", "pair", "hosts", "exec", "chats", "worktree", "agent-q"],
    layout: "docs",
    bodyMarkdown: (o) => renderOaDesktopCliMarkdown(o)
  },
  {
    path: "/docs/cli/oa-pro",
    mdPath: "/docs/cli/oa-pro.md",
    title: "oa-pro CLI",
    navLabel: "oa-pro",
    group: "CLI & SDKs",
    description:
      "Auto-generated reference for the standalone oa-pro CLI: sdk generate, rsi, sync, arch, rpc, and docs.",
    schemaType: "TechArticle",
    keywords: ["oa-pro", "rsi", "sdk", "generate", "sync", "arch", "rpc"],
    layout: "docs",
    bodyMarkdown: (o) => renderOaProCliMarkdown(o)
  },
  {
    path: "/docs/cli/oa-mcp",
    mdPath: "/docs/cli/oa-mcp.md",
    title: "oa-mcp CLI",
    navLabel: "oa-mcp",
    group: "CLI & SDKs",
    description:
      "Auto-generated reference for the standalone oa-mcp Progressive MCP Gateway CLI: search, describe, call, execute, resume, skills, and resource.",
    schemaType: "TechArticle",
    keywords: ["oa-mcp", "mcp", "gateway", "search", "describe", "call", "execute", "resume"],
    layout: "docs",
    bodyMarkdown: (o) => renderOaMcpCliMarkdown(o)
  },
  {
    path: "/docs/sdk",
    mdPath: "/docs/sdk.md",
    title: "Workspace SDK",
    navLabel: "Workspace SDK (TS & Python)",
    group: "CLI & SDKs",
    description:
      "Zero-dependency TypeScript and Python 3.11+ Workspace SDKs generated deterministically from /api/v1/catalog/export.",
    schemaType: "TechArticle",
    keywords: ["sdk", "workspace-sdk", "typescript", "python", "codegen", "catalog"],
    layout: "docs",
    bodyMarkdown: (o) => `# Workspace SDK (\`@openagentsinc/workspace-sdk\`)

OpenAgents generates deterministic, zero-dependency **TypeScript** and **Python 3.11+** clients directly from \`GET ${o}/api/v1/catalog/export\` so SDK methods stay 100% synchronized with the Workspace Action Bus.

## Generate or check freshness

\`\`\`sh
oa-pro sdk generate --lang ts --origin ${o} --out ./sdk/ts
oa-pro sdk generate --lang py --origin ${o} --out ./sdk/py
oa-pro sdk generate --lang ts --origin ${o} --out ./sdk/ts --check
\`\`\`

In the monorepo, \`pnpm --dir apps/web generate:sdk\` regenerates \`packages/workspace-sdk/Generated/{ts,py,catalog.json}\` and \`pnpm --dir apps/web check:sdk\` fails closed on any catalog drift.

## TypeScript usage

\`\`\`ts
import { createWorkspaceClient } from "@openagentsinc/workspace-sdk"

const sdk = createWorkspaceClient({
  origin: "${o}",
  token: process.env.OPENAGENTS_TOKEN!,
  scope: "project",
  scopeId: process.env.OA_PROJECT_ID!
})

const facts = await sdk.memory.listFacts({})
console.log(facts)
\`\`\`

## Python 3.11+ usage

\`\`\`python
from workspace_client import WorkspaceClient
import os

sdk = WorkspaceClient(
    origin="${o}",
    token=os.environ["OPENAGENTS_TOKEN"],
    scope="project",
    scope_id=os.environ["OA_PROJECT_ID"],
)

facts = sdk.memory.list_facts({})
print(facts)
\`\`\`

Browse all generated actions on the [Workspace Action Bus](${o}/docs/api/actions) reference page.`
  },
  {
    path: "/docs/desktop",
    mdPath: "/docs/desktop.md",
    title: "Desktop & CLI",
    navLabel: "Desktop & CLI",
    group: "Clients",
    description:
      "Install OpenAgents Desktop on macOS, Windows, or Linux, run local Agent Q for $0, and inspect hosts with the oa-desktop CLI.",
    schemaType: "TechArticle",
    keywords: ["desktop", "cli", "macos", "windows", "linux", "agent q", "local", "oa-desktop"],
    layout: "docs",
    bodyMarkdown: (o) => `# Desktop & CLI

OpenAgents Desktop brings local coding agents, live workspace sync, and zero-Python Apple Silicon inference to macOS, Windows, and Linux.

## Install Desktop

Download the latest signed release from [${o}/download](${o}/download):

- **macOS (Apple Silicon)**: Notarized \`.dmg\` or \`.zip\` (macOS 14+).
- **Windows (x64 & ARM64)**: Signed \`.exe\` installer (Windows 10+).
- **Linux (x64 & ARM64)**: \`AppImage\` and \`.deb\` packages.

See [${o}/changelog](${o}/changelog) for release notes and SHA256 checksums.

## Local Agent Q ($0.00)

OpenAgents Desktop runs local Agent Q coding turns directly against your folders with zero account or API key required. When you want cloud sync or hosted models, log in and pair your machine in one click.

## CLI diagnostics & tooling

Use the \`oa-desktop\` CLI to verify local setup, list paired workstations, inspect chats, and drive local Agent Q:

\`\`\`sh
oa-desktop doctor --json
oa-desktop hosts --json
oa-desktop chats list --source all --limit 10 --json
oa-desktop agent-q status --json
\`\`\`

OpenAgents also ships focused standalone CLIs (\`oa-pro\`, \`oa-mcp\`, \`oa-chats\`, \`openagents-mcp\`) downloadable directly from \`${o}/<name>.cjs\` alongside the native \`openagents\` CLI (\`apps/cli/\`).`
  },
  {
    path: "/docs/sandboxes",
    mdPath: "/docs/sandboxes.md",
    title: "Sandboxes & Projects",
    navLabel: "Sandboxes & Projects",
    group: "Clients",
    description:
      "Cloud Linux sandboxes with ephemeral credentials, multi-repo Projects, shared memory, and live cross-device sync.",
    schemaType: "TechArticle",
    keywords: ["sandboxes", "projects", "sync", "memory", "linux", "mobile", "ios", "android"],
    layout: "docs",
    bodyMarkdown: (o) => `# Sandboxes & Projects

Run agents against isolated cloud Linux sandboxes or your local workstation while keeping every thread synced across Desktop, Web, iOS, and Android.

## Cloud sandboxes

Each sandbox boots a clean Linux environment with ephemeral, revocable credentials for your repositories and connectors. Files, diffs, and terminal output stream live to every connected client.

## Multi-repo Projects

Group related repositories, environment secrets, and team memory under one Project:

- **Shared memory ledger** — Persist architectural decisions and runbooks across conversations.
- **Routines** — Schedule recurring checks, benchmark sweeps, or issue triage.
- **Cross-device handoff** — Start a coding turn from Desktop, review the diff on iOS or Android, and continue in [${o}/chat](${o}/chat).`
  },
  {
    path: "/docs/agents",
    mdPath: "/docs/agents.md",
    title: "For agents",
    navLabel: "Using these docs",
    group: "For agents",
    description:
      "How AI agents can programmatically consume OpenAgents documentation as Markdown and interact with OpenAgents via MCP, REST API v1, NLWeb /ask, and WebMCP.",
    schemaType: "TechArticle",
    keywords: [
      "agents",
      "markdown",
      "llms.txt",
      "agents.md",
      "ard",
      "openapi",
      "mcp",
      "nlweb",
      "webmcp",
      "content negotiation"
    ],
    layout: "docs",
    bodyMarkdown: (o) => `# For agents

Every page on OpenAgents is built for programmatic consumption. Skip HTML scraping and read clean Markdown, discovery catalogs, OpenAPI schemas, or live MCP tools directly.

## Consume any doc as Markdown

Every documentation and public page has a direct \`.md\` mirror and supports HTTP content negotiation via \`Accept: text/markdown\`:

\`\`\`sh
# Direct .md mirror (exact Markdown + YAML frontmatter)
curl -sS ${o}/docs/models/psionic-qwen-4.md
curl -sS ${o}/docs/sandboxes.md

# Or negotiate Markdown on any canonical URL
curl -sS -H "Accept: text/markdown" ${o}/docs/api
\`\`\`

Responses include \`Vary: Accept\` and RFC 8288 \`Link\` headers pointing to \`rel="canonical"\`, \`rel="alternate"\` (\`text/markdown\`), \`rel="describedby"\` (\`/AGENTS.md\`), and \`rel="service-desc"\` (\`/openapi.json\`).

## Indexes and discovery catalogs

| Endpoint | Purpose |
| --- | --- |
| [\`/AGENTS.md\`](${o}/AGENTS.md) | Canonical Detect → Act → Verify agent setup & steering router |
| [\`/llms.txt\`](${o}/llms.txt) | Site-wide LLM index of docs, APIs, and agent protocols |
| [\`/docs/llms.txt\`](${o}/docs/llms.txt) | Focused index of all documentation \`.md\` URLs |
| [\`/api/llms.txt\`](${o}/api/llms.txt) | Focused index for \`/api/v1/*\` and OpenAPI 3.1 |
| [\`/openapi.json\`](${o}/openapi.json) | OpenAPI 3.1 specification with operationIds and ProblemDetails schemas |
| [\`/.well-known/ard.json\`](${o}/.well-known/ard.json) | Agent-Ready Discovery (ARD v0.91) catalog |
| [\`/.well-known/ai-catalog.json\`](${o}/.well-known/ai-catalog.json) | Machine-readable AI service & capability catalog |
| [\`/.well-known/api-catalog\`](${o}/.well-known/api-catalog) | RFC 9727 API Catalog linkset |
| [\`/.well-known/agent-card.json\`](${o}/.well-known/agent-card.json) | A2A Agent Card for agent-to-agent discovery |
| [\`/.well-known/agent-skills/index.json\`](${o}/.well-known/agent-skills/index.json) | SHA-256 verified Agent Skills index |
| [\`/feeds/pages.jsonl\`](${o}/feeds/pages.jsonl) | Streaming JSONL feed of all public pages |

## Interact programmatically

### 1. Streamable HTTP MCP (\`2026-07-28\`)

Connect directly to the Control Plane (\`POST ${o}/mcp\`) or Progressive Gateway (\`POST ${o}/mcp/gateway\`). Inspect capabilities first via the unauthenticated server cards:

\`\`\`sh
curl -sS ${o}/mcp/server-card | jq .
curl -sS ${o}/mcp/gateway/server-card | jq .
\`\`\`

See the [MCP Reference](${o}/docs/mcp) for OAuth 2.1 discovery and scopes (\`mcp:read\`, \`mcp:write\`, \`mcp:desktop\`).

### 2. REST API v1

Use [\`/openapi.json\`](${o}/openapi.json) and the [REST API v1](${o}/docs/api) guide for inference (\`/api/v1/chat/completions\`), conversations, projects, hosts, and memory. All endpoints emit \`API-Version\`, IETF \`RateLimit\` headers, and RFC 9457 \`application/problem+json\` error objects with actionable \`resolution\` hints.

### 3. NLWeb Q&A (\`POST /ask\`)

Query OpenAgents documentation in natural language via NLWeb v0.55 (supports JSON or SSE streaming):

\`\`\`sh
curl -sS -X POST ${o}/ask \\
  -H "Content-Type: application/json" \\
  -d '{"query":"How do I call confidential/psionic-qwen4 with reasoning disabled?"}' | jq .
\`\`\`

### 4. Browser WebMCP

When browsing \`${o}\` inside a WebMCP-capable browser, OpenAgents registers structured tools on \`document.modelContext\` (such as \`openagents_navigate\`) so browser agents can act without brittle DOM scraping.

## Agent authentication

Start at [\`/auth.md\`](${o}/auth.md) for the complete OAuth 2.1 + PKCE \`S256\` and Bearer token walkthrough, or discover endpoints automatically from:

- [\`/.well-known/oauth-protected-resource\`](${o}/.well-known/oauth-protected-resource) (RFC 9728)
- [\`/.well-known/oauth-authorization-server\`](${o}/.well-known/oauth-authorization-server) (RFC 8414)
- [\`/.well-known/oauth-client.json\`](${o}/.well-known/oauth-client.json)`
  },
  {
    path: "/docs/agents/agents-md",
    mdPath: "/docs/agents/agents-md.md",
    title: "AGENTS.md & playbooks",
    navLabel: "AGENTS.md & playbooks",
    group: "For agents",
    description:
      "How to load OpenAgents /AGENTS.md and modular /agents/*.md playbooks for local Agent Q, GPU tunnels, delegation, MCP, Slack, Cloud, and RSI.",
    schemaType: "TechArticle",
    keywords: ["agents.md", "playbooks", "local-q", "gpu-tunnels", "delegation", "rsi", "slack", "cloud"],
    layout: "docs",
    bodyMarkdown: (o) => `# AGENTS.md & playbooks

OpenAgents publishes a compact, machine-executable [\`/AGENTS.md\`](${o}/AGENTS.md) router at the site root (also aliased at [\`/agents.md\`](${o}/agents.md)) paired with seven focused playbooks under \`/agents/*.md\`.

## Bootstrap an agent session

Fetch \`/AGENTS.md\` first to detect the local environment and branch only into the playbook you need—keeping context usage minimal:

\`\`\`sh
curl -sS ${o}/AGENTS.md
\`\`\`

Every playbook returns \`text/markdown; charset=utf-8\` with a \`Link: <${o}/AGENTS.md>; rel="up"\` header back to the root router.

## Available playbooks

| Playbook | Scope |
| --- | --- |
| [\`/agents/local-q.md\`](${o}/agents/local-q.md) | Zero-auth \`$0.00\` local Agent Q setup on Apple Silicon and workstations |
| [\`/agents/gpu-tunnels.md\`](${o}/agents/gpu-tunnels.md) | Split and zero-Tailscale E2EE Cloud GPU inference tunnels |
| [\`/agents/delegation.md\`](${o}/agents/delegation.md) | Isolated worktree delegation and diff verification |
| [\`/agents/mcp-and-handoff.md\`](${o}/agents/mcp-and-handoff.md) | Streamable HTTP MCP \`2026-07-28\`, Progressive Gateway, and session handoffs |
| [\`/agents/slack.md\`](${o}/agents/slack.md) | Team Slack coding agent routing and permissions |
| [\`/agents/cloud.md\`](${o}/agents/cloud.md) | Hosted Control Plane, cloud Linux sandboxes, and Projects v2 |
| [\`/agents/rsi.md\`](${o}/agents/rsi.md) | Recursive Self-Improvement loops, calibration, and experiment ledgers |

## Verify local tooling from an agent

If the user has OpenAgents Desktop or CLI installed locally, start with the read-only JSON health probe before mutating state:

\`\`\`sh
oa-desktop doctor --json
\`\`\``
  }
]

export const DOCS_NAV_GROUPS: ReadonlyArray<DocsNavGroup> = (() => {
  const byGroup = new Map<string, Array<DocsNavItem>>()
  for (const page of DOCS_PAGES) {
    const items = byGroup.get(page.group) ?? []
    items.push({ label: page.navLabel, path: page.path })
    byGroup.set(page.group, items)
  }
  return Array.from(byGroup.entries()).map(([title, items]) => ({ title, items }))
})()
