import { createHash } from "node:crypto"

export const CANONICAL_ORIGIN = "https://openagents.com"
export const LAST_UPDATED = "2026-11-28"
export const LAUNCH_DATE_ISO = "2026-11-30T13:00:00-06:00"
export const API_VERSION = "2026-11-28"
export const DOCS_ORIGIN = "https://docs.openagents.com"

export interface PublicPageEntry {
  readonly path: string
  readonly mdPath: string
  readonly title: string
  readonly description: string
  readonly schemaType: "WebPage" | "TechArticle" | "AboutPage" | "ContactPage" | "WebAPI" | "Offer"
  readonly keywords: ReadonlyArray<string>
  readonly bodyMarkdown: (origin: string) => string
}

const clean = (origin: string): string => origin.trim().replace(/\/+$/, "") || CANONICAL_ORIGIN

const withFrontmatter = (meta: {
  readonly title: string
  readonly description: string
  readonly canonical: string
  readonly lastUpdated?: string | undefined
}, body: string): string =>
  [
    "---",
    `title: ${meta.title}`,
    `description: ${meta.description}`,
    `canonical: ${meta.canonical}`,
    `last-updated: ${meta.lastUpdated ?? LAST_UPDATED}`,
    "---",
    "",
    body.trim(),
    ""
  ].join("\n")

export const buildHomeMarkdown = (origin: string): string => {
  const o = clean(origin)
  return withFrontmatter(
    {
      title: "OpenAgents — One agent workspace for web, mobile & desktop",
      description:
        "One agent workspace for web, mobile & desktop. Autonomous coding agents, isolated cloud sandboxes, multi-repo projects, desktop host delegation, and an MCP 2026-07-28 control plane.",
      canonical: `${o}/`
    },
    `# OpenAgents

One agent workspace for web, mobile & desktop.

**v1.0.0 Coming Soon** — Launching **Monday, November 30, 2026 at 1:00 PM CT** (\`${LAUNCH_DATE_ISO}\`).

OpenAgents unifies cloud coding sandboxes, local desktop host delegation, multi-repo project coordination, and a typed Model Context Protocol (\`2026-07-28\`) control plane in a single workspace shared across web, mobile, and desktop clients.

## When to use OpenAgents

Use OpenAgents when you need to:

- Run long-lived autonomous coding sessions in isolated cloud Linux sandboxes with real-time streaming across web, desktop, and mobile.
- Coordinate multi-repository projects with background routines, library artifacts, pull-request tracking, and verifiable hash-chained project memory.
- Delegate scoped shell commands from cloud agents to your own connected macOS or Linux workstations via revocable host grants.
- Connect external AI hosts and IDE clients to your workspace over Streamable HTTP MCP (\`POST ${o}/mcp\` or \`POST ${o}/mcp/gateway\`) with OAuth 2.1 and RFC 9728 discovery.

## Key pages and agent resources

- [Documentation](${o}/docs) ([Markdown](${o}/docs.md)) — Quickstart, workspace architecture, and integration guides
- [MCP Server Reference](${o}/docs/mcp) ([Markdown](${o}/docs/mcp.md)) — Streamable HTTP MCP \`2026-07-28\`, OAuth 2.1, scopes, and progressive gateway
- [Control Plane REST API](${o}/docs/api) ([Markdown](${o}/docs/api.md)) — Versioned \`/api/v1/\` endpoints, error model, and rate limits
- [Pricing](${o}/pricing) ([Markdown](${o}/pricing.md)) — Open-source local tier and v1.0.0 cloud USD credits model
- [Agent Authentication Guide](${o}/auth.md) — Step-by-step discovery and token walkthrough
- [OpenAPI 3.1 Specification](${o}/openapi.json) — Typed REST contract with \`operationId\`s and RFC 9457 error schemas
- [llms.txt](${o}/llms.txt) — Curated site index for AI agents ([Docs index](${o}/docs/llms.txt))
- [ARD Discovery Catalog](${o}/.well-known/ard.json) & [AI Catalog](${o}/.well-known/ai-catalog.json)
- [MCP Server Card](${o}/mcp/server-card) & [MCP Registry Manifest](${o}/server.json)
- [Autopilot Reference Docs](${DOCS_ORIGIN}/) — Full Autopilot Desktop & CLI documentation
- [About](${o}/about) · [Contact](${o}/contact) · [Privacy](${o}/privacy) · [Terms](${o}/terms)
- [GitHub Organization](https://github.com/OpenAgentsInc) · [openagents.com Repository](https://github.com/OpenAgentsInc/openagents.com)

© 2026 OpenAgents, Inc.`
  )
}

export const PUBLIC_PAGES: ReadonlyArray<PublicPageEntry> = [
  {
    path: "/docs",
    mdPath: "/docs.md",
    title: "OpenAgents Documentation",
    description:
      "First-party documentation for OpenAgents v1.0.0: cloud workspace, MCP 2026-07-28 control plane, REST API v1, desktop host delegation, and CLI/SDK integration.",
    schemaType: "TechArticle",
    keywords: ["docs", "documentation", "quickstart", "guide", "sdk", "cli", "workspace", "mcp", "api"],
    bodyMarkdown: (origin) => {
      const o = clean(origin)
      return `# OpenAgents Documentation

OpenAgents is a unified agent workspace across web, mobile, and desktop. Every coding session runs in an isolated Linux cloud sandbox or a user-authorized desktop workstation, persists durable turn events in real time, and exposes a first-party Model Context Protocol (\`2026-07-28\`) and REST control plane.

## Quickstart

### 1. Discover machine-readable surfaces

Agents and developer tools can inspect OpenAgents capabilities without scraping HTML:

\`\`\`sh
curl -sS ${o}/.well-known/ard.json | jq .
curl -sS ${o}/.well-known/api-catalog | jq .
curl -sS -H "Accept: text/markdown" ${o}/docs
\`\`\`

### 2. Connect to the Control Plane MCP Server

Add OpenAgents to any MCP \`2026-07-28\` Streamable HTTP host using OAuth 2.1 (RFC 9728 + RFC 8414 + PKCE \`S256\`):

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

### 3. Install the Sandbox SDK or CLI

\`\`\`sh
npm install @openagentsinc/ai-sdk-sandbox-openagents
npx @openagentsinc/product-spec --help
\`\`\`

## Architecture overview

- **Web, Mobile & Desktop UI**: Built on Effect v4 and \`@effect/ui\` with live reactive conversation sync.
- **Agent Execution (\`oa-worker\`)**: Compiled Coax worker running inside isolated cloud sandboxes with ephemeral \`0600\` credentials unlinked before commands run.
- **Projects v2**: Multi-repository workspaces with coordinator routing, parallel branch threads, PR rollups, scheduled routines, encrypted MCP connectors, and a SHA-256 hash-chained Memory Ledger.
- **Desktop Host Delegation**: Connect personal macOS or Linux GPU workstations with revocable, workspace-scoped host grants.

## Reference guides

- [MCP 2026-07-28 Control Plane & Progressive Gateway](${o}/docs/mcp)
- [Control Plane REST API v1 Reference](${o}/docs/api)
- [OpenAPI 3.1 Contract (JSON)](${o}/openapi.json)
- [Agent Authentication Walkthrough (auth.md)](${o}/auth.md)
- [Pricing & USD Credits Model](${o}/pricing)
- [Autopilot Desktop & CLI Knowledge Base](${DOCS_ORIGIN}/)
- [Modular Docs Index (llms.txt)](${o}/docs/llms.txt)`
    }
  },
  {
    path: "/docs/mcp",
    mdPath: "/docs/mcp.md",
    title: "OpenAgents MCP 2026-07-28 Server Reference",
    description:
      "Connect AI hosts and coding agents to OpenAgents via Streamable HTTP MCP 2026-07-28, Progressive MCP Gateway, and OAuth 2.1 with RFC 9728 discovery.",
    schemaType: "TechArticle",
    keywords: ["mcp", "model context protocol", "oauth", "scopes", "gateway", "tools", "streamable http"],
    bodyMarkdown: (origin) => {
      const o = clean(origin)
      return `# OpenAgents MCP 2026-07-28 Server Reference

OpenAgents exposes two production Streamable HTTP Model Context Protocol (\`2026-07-28\`) endpoints on \`${o}\`, plus a public documentation MCP server on \`${DOCS_ORIGIN}/mcp\`.

## Endpoints

| Surface | Endpoint | Auth | Server Card |
| --- | --- | --- | --- |
| **Control Plane MCP** | \`POST ${o}/mcp\` | OAuth 2.1 / Bearer | [${o}/mcp/server-card](${o}/mcp/server-card) |
| **Progressive MCP Gateway** | \`POST ${o}/mcp/gateway\` | OAuth 2.1 / Bearer | [${o}/mcp/gateway/server-card](${o}/mcp/gateway/server-card) |
| **Documentation MCP** | \`POST ${DOCS_ORIGIN}/mcp\` | Public (none) | [${DOCS_ORIGIN}/.well-known/mcp/server-card.json](${DOCS_ORIGIN}/.well-known/mcp/server-card.json) |

## OAuth 2.1 & RFC 9728 discovery

Unauthenticated requests to \`POST ${o}/mcp\` return \`401 Unauthorized\` with a \`WWW-Authenticate\` header pointing to Protected Resource Metadata:

\`\`\`sh
curl -i -X POST ${o}/mcp \\
  -H "Content-Type: application/json" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2026-07-28","capabilities":{},"clientInfo":{"name":"agent","version":"1.0"}}}'
\`\`\`

Discovery documents:

- Protected Resource Metadata (RFC 9728): [\`/.well-known/oauth-protected-resource/mcp\`](${o}/.well-known/oauth-protected-resource/mcp)
- Authorization Server Metadata (RFC 8414): [\`/.well-known/oauth-authorization-server\`](${o}/.well-known/oauth-authorization-server)
- Client ID Metadata Document (CIMD): [\`/.well-known/oauth-client.json\`](${o}/.well-known/oauth-client.json)
- Step-by-step agent auth walkthrough: [\`/auth.md\`](${o}/auth.md)

## Scopes

- \`mcp:read\` — Read conversations, projects, desktop hosts, memory facts, and mounted connector schemas.
- \`mcp:write\` — Create conversations, send prompts, steer/stop turns, manage projects, upsert/forget memory facts, and invoke mounted connector tools.
- \`mcp:desktop\` — Delegate scoped shell commands (\`desktop_exec\`) and revoke grants on connected personal workstations.

## Tool surfaces

### Direct Control Plane (\`POST ${o}/mcp\`)

Exposes typed tools for conversations (\`list_conversations\`, \`create_conversation\`, \`send_message\`, \`get_conversation\`, \`steer_or_stop\`), desktop hosts (\`list_desktop_hosts\`, \`desktop_exec\`, \`revoke_desktop_host\`), projects v2 (\`list_projects\`, \`create_project\`, \`update_project\`), verifiable memory ledger (\`list_memory_facts\`, \`upsert_memory_fact\`, \`delete_memory_fact\`, \`verify_memory_ledger\`), and project MCP connectors (\`list_project_connectors\`, \`list_project_connector_tools\`, \`call_project_connector_tool\`), plus durable \`io.modelcontextprotocol/tasks\` RPCs (\`tasks/get\`, \`tasks/update\`, \`tasks/cancel\`).

### Progressive MCP Gateway (\`POST ${o}/mcp/gateway\`)

Exposes a constant 5-tool progressive disclosure surface (\`skills\`, \`search\`, \`describe\`, \`call\`, \`execute\`) over the control plane and all project-mounted external MCP connectors so agents never blow their context window with hundreds of tool definitions.

## Example authenticated call

\`\`\`sh
curl -sS -X POST ${o}/mcp \\
  -H "Authorization: Bearer $OPENAGENTS_TOKEN" \\
  -H "Content-Type: application/json" \\
  -H "MCP-Protocol-Version: 2026-07-28" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
\`\`\``
    }
  },
  {
    path: "/docs/api",
    mdPath: "/docs/api.md",
    title: "OpenAgents Control Plane REST API Reference",
    description:
      "REST API v1 reference for OpenAgents: versioning, deprecation policy, RFC 9457 error model, IETF RateLimit headers, idempotency, pagination, and OpenAPI 3.1.",
    schemaType: "WebAPI",
    keywords: ["api", "rest", "openapi", "versioning", "rate limits", "errors", "problem+json", "v1"],
    bodyMarkdown: (origin) => {
      const o = clean(origin)
      return `# OpenAgents Control Plane REST API Reference

The OpenAgents Control Plane REST API provides programmatic access to workspace health, authentication state, versioned conversations, sync, inference, and traces (\`/api/v1/*\`), projects, teams, environments, desktop hosts, memory ledger, and the progressive MCP gateway.

- Machine-readable OpenAPI 3.1 contract: [\`/openapi.json\`](${o}/openapi.json)
- RFC 9727 API Catalog: [\`/.well-known/api-catalog\`](${o}/.well-known/api-catalog)
- Agent auth guide: [\`/auth.md\`](${o}/auth.md)

## Versioning and deprecation policy

- **URL path versioning**: Conversation, sync, inference, and trace APIs are explicitly versioned under \`/api/v1/\`. All API responses also carry an \`API-Version: ${API_VERSION}\` header.
- **Deprecation guarantee**: Breaking changes are introduced under a new major path prefix (\`/api/v2/\`). Deprecated endpoints remain operational for at least **90 days** after announcement and emit standard RFC 8594 \`Deprecation: true\` and \`Sunset\` HTTP headers alongside a \`Link: <...>; rel="successor-version"\` header.

## Authentication

Pass a scoped Bearer token obtained via OAuth 2.1 or your workspace session:

\`\`\`sh
curl -sS ${o}/api/v1/conversations \\
  -H "Authorization: Bearer $OPENAGENTS_TOKEN"
\`\`\`

Unauthenticated requests to protected \`/api/v1/*\` endpoints return \`401 Unauthorized\` with a \`WWW-Authenticate: Bearer realm="openagents-api", resource_metadata="${o}/.well-known/oauth-protected-resource/api/v1"\` header and an RFC 9457 \`application/problem+json\` body.

## Rate limits

All \`/api/*\` responses include live IETF RateLimit headers computed from active per-client quota buckets so agents can throttle proactively:

\`\`\`http
RateLimit-Policy: "default";q=120;w=60
RateLimit: "default";r=119;t=60
RateLimit-Limit: 120
RateLimit-Remaining: 119
RateLimit-Reset: 60
\`\`\`

Sensitive authentication endpoints enforce tighter per-client (and per-email) buckets:

- \`POST /api/auth/workos/magic/verify\`: \`"auth-magic-verify";q=10;w=600\` per IP (plus durable per-email caps of 5 failed attempts / 600s and 15 failed attempts / 3600s persisted in Convex)
- \`POST /api/auth/workos/magic/start\`: \`"auth-magic-start";q=5;w=600\` per IP (plus durable per-email cap of 5 requests / 600s persisted in Convex)
- Other \`/api/auth/*\` token/OAuth endpoints: \`"auth";q=20;w=60\` per IP
- Public NLWeb \`GET /ask\` & \`POST /ask\`: \`"public-ask";q=60;w=60\` per IP
- General \`/api/*\` endpoints: \`"default";q=120;w=60\` per IP

When a client exceeds its quota, the API returns HTTP \`429 Too Many Requests\` with a \`Retry-After\` header (in seconds) and an RFC 9457 \`application/problem+json\` body.

## Error model (RFC 9457)

Error responses return structured JSON (\`application/problem+json\` or \`application/json\`) with a machine-readable \`code\`, human-readable \`title\` / \`detail\`, \`status\`, and \`resolution\` guidance:

\`\`\`json
{
  "type": "${o}/docs/api#errors",
  "title": "API route not found",
  "status": 404,
  "code": "api_route_not_found",
  "detail": "The requested OpenAgents API route does not exist.",
  "instance": "${o}/api/v1/unknown",
  "resolution": "Inspect available operations at ${o}/openapi.json or ${o}/.well-known/api-catalog.",
  "documentation_url": "${o}/docs/api"
}
\`\`\`

## Pagination, idempotency, and async turns

- **Pagination**: List endpoints accept \`limit\` and \`after_event_id\` / cursor parameters and return deterministic ordering.
- **Idempotency**: Mutating turn and sync operations accept client-generated event/request identifiers and deduplicate retries safely.
- **Async execution**: Long-running agent turns execute asynchronously inside cloud sandboxes and stream progress over Server-Sent Events at \`GET /api/v1/conversations/{id}/stream\`.`
    }
  },
  {
    path: "/pricing",
    mdPath: "/pricing.md",
    title: "OpenAgents Pricing",
    description:
      "Transparent pricing for OpenAgents v1.0.0: $0 MIT open-source local desktop & CLI (BYOK), pay-as-you-go USD cloud workspace credits, and team workspaces launching November 30, 2026.",
    schemaType: "Offer",
    keywords: ["pricing", "plans", "free", "credits", "usd", "cost", "byok", "open source", "team"],
    bodyMarkdown: (origin) => {
      const o = clean(origin)
      return `# OpenAgents Pricing

OpenAgents v1.0.0 launches **Monday, November 30, 2026 at 1:00 PM CT** with an open-source local tier and transparent pay-as-you-go USD cloud credits.

## Plans at a glance

| Plan | Price | Best for | What is included |
| --- | --- | --- | --- |
| **Open-Source Local (BYOK)** | **$0 / month** | Solo developers running locally | MIT-licensed desktop & CLI workspace, bring your own model provider keys, local \`oa-worker\` execution, local MCP servers, unlimited local repos. |
| **Cloud Workspace** | **$0 base + pay-as-you-go USD credits** | Developers running cloud sandboxes across web, mobile & desktop | Starter USD credit allowance on launch, metered cloud Linux sandboxes, real-time web/mobile/desktop sync, Desktop Host Relay, and hosted MCP \`2026-07-28\` control plane. |
| **Team Workspace** | **Usage-based USD credits (launching with v1.0.0)** | Engineering teams coordinating multi-repo projects | Shared teams and Projects v2 workspaces, role-based access control, shared environments and routines, encrypted team MCP connector vault, and WorkOS SSO. |

## Metering and billing principles

- **USD credits only**: All hosted cloud balances, top-ups, and usage limits in OpenAgents v1.0.0 are denominated exclusively in USD credits.
- **No seat tax on local open source**: Running OpenAgents locally with your own provider API keys is free and MIT-licensed forever.
- **Per-turn visibility**: Every cloud turn records token usage, time-to-first-token (TTFT), throughput, and USD cost directly in your workspace usage dashboard (\`/settings/usage\`) and via the Control Plane API.
- **Hard budget controls**: Configure workspace and project credit guardrails so autonomous runs pause cleanly before exceeding your budget.

## Questions

For volume team pricing, enterprise WorkOS SSO, or dedicated sandbox regions, email [support@openagents.com](mailto:support@openagents.com) or visit [Contact](${o}/contact).`
    }
  },
  {
    path: "/about",
    mdPath: "/about.md",
    title: "About OpenAgents",
    description:
      "About OpenAgents, Inc. — building one open-source agent workspace for web, mobile, and desktop powered by Effect v4, Coax oa-worker, and Model Context Protocol.",
    schemaType: "AboutPage",
    keywords: ["about", "company", "openagents", "team", "mission", "open source", "austin"],
    bodyMarkdown: (origin) => {
      const o = clean(origin)
      return `# About OpenAgents

OpenAgents, Inc. builds **OpenAgents** — one agent workspace for web, mobile, and desktop, launching **v1.0.0 on Monday, November 30, 2026 at 1:00 PM CT**.

## Mission

Software engineering agents should not be trapped inside a single browser tab or tied to a single laptop session. OpenAgents gives developers and teams one continuous workspace where coding agents plan, edit, verify, open pull requests, and coordinate across both isolated cloud Linux sandboxes and personal workstations — with full real-time continuity from web, iOS, and macOS/Linux desktop.

## How OpenAgents is built

- **Single verified agent engine**: Agent execution, permission gating, prompt-cache boundaries, compaction, and repository isolation run in the compiled Coax \`oa-worker\` runtime from [OpenAgentsInc/openagents](https://github.com/OpenAgentsInc/openagents).
- **Typed web & control plane**: \`openagents.com\` is built in open source ([OpenAgentsInc/openagents.com](https://github.com/OpenAgentsInc/openagents.com)) on Effect v4, \`@effect/ui\`, and reactive cloud sync.
- **Open agent standards**: First-class support for Model Context Protocol (\`2026-07-28\`), OAuth 2.1 with RFC 9728 / RFC 8414 discovery, Progressive MCP tool gateways, Agent Skills, and WebMCP.

## Company information

- **Legal entity**: OpenAgents, Inc.
- **Location**: Austin, Texas, United States
- **Website**: [${o}/](${o}/)
- **GitHub**: [github.com/OpenAgentsInc](https://github.com/OpenAgentsInc)
- **Support**: [support@openagents.com](mailto:support@openagents.com) · [Contact page](${o}/contact)`
    }
  },
  {
    path: "/contact",
    mdPath: "/contact.md",
    title: "Contact OpenAgents",
    description:
      "How to reach OpenAgents, Inc. for technical support, security disclosures, enterprise inquiries, and open-source collaboration.",
    schemaType: "ContactPage",
    keywords: ["contact", "support", "security", "email", "github", "help"],
    bodyMarkdown: (origin) => {
      const o = clean(origin)
      return `# Contact OpenAgents

We welcome bug reports, security disclosures, API/MCP integration questions, and enterprise inquiries.

## Direct channels

- **General & technical support**: [support@openagents.com](mailto:support@openagents.com)
- **Security & vulnerability reports**: [security@openagents.com](mailto:security@openagents.com)
- **X / Social**: [@openagents](https://x.com/openagents)

## Open-source repositories

- **Web & Cloud Control Plane**: [github.com/OpenAgentsInc/openagents.com](https://github.com/OpenAgentsInc/openagents.com) (report web UI, API, and MCP issues directly via GitHub Issues)
- **Core Agent Runtime & Desktop**: [github.com/OpenAgentsInc/openagents](https://github.com/OpenAgentsInc/openagents)
- **npm Packages**: [npmjs.com/org/openagentsinc](https://www.npmjs.com/org/openagentsinc)
- **Agent Skills**: [skills.sh/openagentsinc](https://skills.sh/openagentsinc)

## Headquarters

OpenAgents, Inc.
Austin, TX, United States

## Related resources

- [Documentation](${o}/docs)
- [Privacy Policy](${o}/privacy)
- [Terms of Service](${o}/terms)`
    }
  },
  {
    path: "/privacy",
    mdPath: "/privacy.md",
    title: "OpenAgents Privacy Policy",
    description:
      "Privacy Policy for OpenAgents, Inc.: how we handle authentication, workspace data, ephemeral sandbox credentials, telemetry, and data deletion requests.",
    schemaType: "WebPage",
    keywords: ["privacy", "policy", "data", "security", "retention", "gdpr", "workos"],
    bodyMarkdown: (origin) => {
      const o = clean(origin)
      return `# Privacy Policy

*Last updated: ${LAST_UPDATED}*

OpenAgents, Inc. ("OpenAgents", "we", "us") respects your privacy and minimizes data collection across \`${o}\`, our APIs, our MCP servers, and our desktop and mobile clients.

## Information we collect

- **Account & authentication data**: When you sign in (via WorkOS email magic code, Google, Apple, or GitHub OAuth), we store your account identifier, email address, display name, and active session metadata required to authenticate your requests.
- **Workspace & conversation data**: Conversations, project settings, memory facts, uploaded project library files, and execution logs you create in hosted cloud workspaces are persisted strictly to deliver synchronized workspace functionality across your devices.
- **Connected integrations**: OAuth tokens and secrets you store for GitHub or external MCP connectors are encrypted at rest and never exposed in client bundles.

## How we protect sandbox credentials and code

- **Ephemeral credentials**: Provider API keys and scoped git credentials injected into isolated Linux cloud sandboxes are written to \`0600\` ephemeral files and unlinked before user commands execute.
- **No model training on private workspaces**: OpenAgents does not use your private conversations, source code, uploaded library files, or encrypted vault credentials to train foundation models.
- **Scoped delegation**: Desktop Host Relay sessions require explicit, workspace-scoped, revocable grants that you can invalidate immediately from your workspace or via \`revoke_desktop_host\`.

## Retention and deletion

You may delete conversations, memory facts, connected repositories, or your entire account at any time. To request a full export or permanent deletion of your account data, email [support@openagents.com](mailto:support@openagents.com).

## Contact

Privacy questions may be sent to [support@openagents.com](mailto:support@openagents.com) or [security@openagents.com](mailto:security@openagents.com). See also our [Terms of Service](${o}/terms).`
    }
  },
  {
    path: "/terms",
    mdPath: "/terms.md",
    title: "OpenAgents Terms of Service",
    description:
      "Terms of Service governing access to openagents.com, OpenAgents cloud workspaces, REST APIs, and Model Context Protocol servers.",
    schemaType: "WebPage",
    keywords: ["terms", "tos", "service", "license", "acceptable use", "legal"],
    bodyMarkdown: (origin) => {
      const o = clean(origin)
      return `# Terms of Service

*Last updated: ${LAST_UPDATED}*

These Terms of Service ("Terms") govern your access to and use of \`${o}\`, our hosted cloud workspaces, REST APIs, and Model Context Protocol (MCP) endpoints provided by OpenAgents, Inc. ("OpenAgents").

## 1. Open-source software vs. hosted services

OpenAgents open-source repositories are licensed under their respective repository licenses (including MIT where specified). These Terms apply to the hosted cloud control plane, sandboxes, and APIs operated at \`${o}\`.

## 2. Accounts, credentials, and agent access

You are responsible for safeguarding your account credentials, OAuth tokens, API tokens, and connected desktop host grants. Automated agents acting under your credentials are bound by the same permissions, scopes, and usage limits as your account.

## 3. Acceptable use

You agree not to use OpenAgents cloud sandboxes, APIs, or MCP servers to conduct unauthorized intrusion testing, distribute malware, abuse shared compute infrastructure, circumvent rate limits, or violate applicable law.

## 4. USD credits and billing

Hosted cloud usage is billed against USD credit balances in accordance with our published [Pricing](${o}/pricing). OpenAgents may enforce rate limits and credit guardrails to protect service reliability and prevent unintended spend.

## 5. Ownership of your work

You retain all rights, title, and interest in your repositories, prompts, generated code, artifacts, and project data.

## 6. Contact

Questions regarding these Terms may be directed to [support@openagents.com](mailto:support@openagents.com). Review our [Privacy Policy](${o}/privacy) for details on how we handle data.`
    }
  }
]

export const findPublicPageByPath = (pathname: string): PublicPageEntry | undefined =>
  PUBLIC_PAGES.find((p) => p.path === pathname || p.mdPath === pathname)

export const buildPublicPageMarkdown = (page: PublicPageEntry, origin: string): string => {
  const o = clean(origin)
  return withFrontmatter(
    {
      title: page.title,
      description: page.description,
      canonical: `${o}${page.path}`
    },
    page.bodyMarkdown(o)
  )
}

const escapeHtml = (input: string): string =>
  input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")

const renderInlineMarkdown = (line: string): string => {
  let out = escapeHtml(line)
  out = out.replace(/`([^`]+)`/g, "<code>$1</code>")
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
  out = out.replace(/\*([^*]+)\*/g, "<em>$1</em>")
  out = out.replace(
    /\[([^\]]+)\]\((https?:\/\/[^)\s]+|mailto:[^)\s]+|\/[^)\s]*)\)/g,
    '<a href="$2">$1</a>'
  )
  return out
}

/**
 * Deterministic Markdown-to-semantic-HTML renderer for first-party static docs and trust pages.
 * Preserves sequential headings, language-tagged fenced code blocks, lists, and Markdown tables.
 */
export const renderMarkdownToHtml = (markdown: string): string => {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n")
  const html: Array<string> = []
  let i = 0

  while (i < lines.length) {
    const raw = lines[i] ?? ""
    const trimmed = raw.trim()

    if (trimmed.length === 0) {
      i += 1
      continue
    }

    // Fenced code block
    if (trimmed.startsWith("```")) {
      const lang = trimmed.slice(3).trim().replace(/[^a-zA-Z0-9_-]/g, "")
      const codeLines: Array<string> = []
      i += 1
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        codeLines.push(lines[i] ?? "")
        i += 1
      }
      i += 1
      const langAttr = lang.length > 0 ? ` class="language-${lang}"` : ""
      html.push(`<pre><code${langAttr}>${escapeHtml(codeLines.join("\n"))}</code></pre>`)
      continue
    }

    // Headings
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed)
    if (headingMatch) {
      const level = headingMatch[1]!.length
      const text = headingMatch[2]!
      const id = text
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
      html.push(`<h${level} id="${id}">${renderInlineMarkdown(text)}</h${level}>`)
      i += 1
      continue
    }

    // Pipe table
    if (
      trimmed.startsWith("|") &&
      i + 1 < lines.length &&
      /^\|[\s:|-]+\|$/.test((lines[i + 1] ?? "").trim())
    ) {
      const parseCells = (row: string) =>
        row
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => c.trim())
      const headers = parseCells(raw)
      i += 2
      const rows: Array<ReadonlyArray<string>> = []
      while (i < lines.length && (lines[i] ?? "").trim().startsWith("|")) {
        rows.push(parseCells(lines[i] ?? ""))
        i += 1
      }
      html.push(
        `<table><thead><tr>${headers.map((h) => `<th>${renderInlineMarkdown(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${renderInlineMarkdown(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`
      )
      continue
    }

    // Unordered list
    if (/^[-*]\s+/.test(trimmed)) {
      const items: Array<string> = []
      while (i < lines.length && /^[-*]\s+/.test((lines[i] ?? "").trim())) {
        items.push(`<li>${renderInlineMarkdown((lines[i] ?? "").trim().replace(/^[-*]\s+/, ""))}</li>`)
        i += 1
      }
      html.push(`<ul>${items.join("")}</ul>`)
      continue
    }

    // Paragraph
    const para: Array<string> = []
    while (
      i < lines.length &&
      (lines[i] ?? "").trim().length > 0 &&
      !(lines[i] ?? "").trim().startsWith("#") &&
      !(lines[i] ?? "").trim().startsWith("```") &&
      !/^[-*]\s+/.test((lines[i] ?? "").trim()) &&
      !(lines[i] ?? "").trim().startsWith("|")
    ) {
      para.push((lines[i] ?? "").trim())
      i += 1
    }
    html.push(`<p>${renderInlineMarkdown(para.join(" "))}</p>`)
  }

  return html.join("\n")
}

export const buildPublicPageHtml = (page: PublicPageEntry, origin: string): string => {
  const o = clean(origin)
  const canonical = `${o}${page.path}`
  const bodyHtml = renderMarkdownToHtml(page.bodyMarkdown(o))
  const jsonLd = JSON.stringify({
    "@context": "https://schema.org",
    "@type": page.schemaType === "Offer" ? "WebPage" : page.schemaType,
    name: page.title,
    description: page.description,
    url: canonical,
    dateModified: LAST_UPDATED,
    publisher: {
      "@type": "Organization",
      name: "OpenAgents, Inc.",
      url: `${o}/`,
      email: "support@openagents.com"
    }
  })

  return `<!doctype html>
<html lang="en" data-theme="dark">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(page.title)} — OpenAgents</title>
    <meta name="description" content="${escapeHtml(page.description)}" />
    <meta name="theme-color" content="#000000" />
    <meta name="color-scheme" content="dark" />
    <link rel="canonical" href="${escapeHtml(canonical)}" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <link rel="alternate" type="text/markdown" href="${escapeHtml(page.mdPath)}" />
    <link rel="alternate" type="text/plain" href="/llms.txt" />
    <link rel="sitemap" type="application/xml" href="/sitemap.xml" />
    <link rel="ard" href="/.well-known/ard.json" />
    <link rel="ai-catalog" href="/.well-known/ai-catalog.json" />
    <link rel="api-catalog" href="/.well-known/api-catalog" />
    <link rel="service-desc" type="application/vnd.oai.openapi+json" href="/openapi.json" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="OpenAgents" />
    <meta property="og:title" content="${escapeHtml(page.title)}" />
    <meta property="og:description" content="${escapeHtml(page.description)}" />
    <meta property="og:url" content="${escapeHtml(canonical)}" />
    <meta property="og:image" content="${escapeHtml(o)}/og/home.jpg" />
    <script type="application/ld+json">${jsonLd}</script>
    <style>
      :root { color-scheme: dark; }
      * { box-sizing: border-box; }
      body { margin: 0; background: #000000; color: #f1efe8; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; line-height: 1.65; -webkit-font-smoothing: antialiased; }
      .wrap { max-width: 820px; margin: 0 auto; min-height: 100dvh; display: flex; flex-direction: column; border-left: 1px solid #222222; border-right: 1px solid #222222; }
      header, footer { padding: 16px 28px; border-bottom: 1px solid #222222; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; font-size: 13px; }
      footer { border-bottom: 0; border-top: 1px solid #222222; color: rgba(255,255,255,0.55); margin-top: auto; }
      nav { display: flex; flex-wrap: wrap; gap: 16px; }
      a { color: #f1efe8; text-decoration: underline; text-underline-offset: 3px; text-decoration-color: rgba(241,239,232,0.35); }
      a:hover { text-decoration-color: #f1efe8; }
      header a, footer a { text-decoration: none; color: rgba(255,255,255,0.68); }
      header a:hover, footer a:hover, .brand { color: #f1efe8; }
      .brand { font-weight: 600; letter-spacing: -0.02em; }
      main { padding: 36px 28px 48px; }
      h1 { margin: 0 0 18px; font-size: 32px; line-height: 1.15; letter-spacing: -0.03em; }
      h2 { margin: 32px 0 12px; font-size: 20px; line-height: 1.3; letter-spacing: -0.02em; border-top: 1px solid #1b1b1b; padding-top: 20px; }
      h3 { margin: 22px 0 8px; font-size: 16px; line-height: 1.35; }
      p, ul { margin: 0 0 14px; color: rgba(241,239,232,0.86); }
      ul { padding-left: 20px; }
      li { margin-bottom: 6px; }
      code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.9em; background: #111111; border: 1px solid #222222; padding: 1px 5px; }
      pre { margin: 0 0 18px; padding: 14px 16px; background: #0a0a0a; border: 1px solid #222222; overflow-x: auto; }
      pre code { background: transparent; border: 0; padding: 0; font-size: 13px; line-height: 1.55; }
      table { width: 100%; border-collapse: collapse; margin: 0 0 18px; font-size: 14px; }
      th, td { text-align: left; padding: 10px 12px; border: 1px solid #222222; vertical-align: top; }
      th { background: #0d0d0d; font-weight: 600; }
    </style>
  </head>
  <body>
    <div class="wrap">
      <header>
        <a class="brand" href="/">OpenAgents</a>
        <nav aria-label="Primary">
          <a href="/docs">Docs</a>
          <a href="/docs/mcp">MCP</a>
          <a href="/docs/api">API</a>
          <a href="/pricing">Pricing</a>
          <a href="/about">About</a>
          <a href="/contact">Contact</a>
        </nav>
      </header>
      <main>${bodyHtml}</main>
      <footer>
        <span>© 2026 OpenAgents, Inc.</span>
        <nav aria-label="Resources">
          <a href="/privacy">Privacy</a>
          <a href="/terms">Terms</a>
          <a href="/llms.txt">llms.txt</a>
          <a href="/openapi.json">OpenAPI</a>
          <a href="${escapeHtml(page.mdPath)}">Markdown</a>
          <a href="https://github.com/OpenAgentsInc/openagents.com">GitHub</a>
        </nav>
      </footer>
    </div>
  </body>
</html>
`
}

export const buildLinkHeader = (origin: string, pagePath = "/"): string => {
  const o = clean(origin)
  const mdAlt = pagePath === "/" ? `${o}/index.md` : `${o}${pagePath}.md`
  return [
    `<${o}${pagePath}>; rel="canonical"`,
    `<${mdAlt}>; rel="alternate"; type="text/markdown"`,
    `<${o}/llms.txt>; rel="alternate"; type="text/plain"`,
    `<${o}/sitemap.xml>; rel="sitemap"; type="application/xml"`,
    `<${o}/.well-known/ard.json>; rel="ard"; type="application/json"`,
    `<${o}/.well-known/ai-catalog.json>; rel="ai-catalog"; type="application/ai-catalog+json"`,
    `<${o}/.well-known/api-catalog>; rel="api-catalog"; type="application/linkset+json"`,
    `<${o}/openapi.json>; rel="service-desc"; type="application/vnd.oai.openapi+json"`
  ].join(", ")
}

export const buildRobotsTxt = (origin: string): string => {
  const o = clean(origin)
  return [
    "User-agent: *",
    "Content-Signal: ai-train=yes, search=yes, ai-input=yes",
    "Allow: /",
    "Disallow: /api/internal/",
    "Disallow: /auth/",
    "",
    `Sitemap: ${o}/sitemap.xml`,
    `schemamap: ${o}/schemamap.xml`,
    ""
  ].join("\n")
}

export const buildSecurityTxt = (origin: string): string => {
  const o = clean(origin)
  return (
    [
      "Contact: mailto:security@openagents.com",
      "Contact: https://github.com/OpenAgentsInc/openagents/security/advisories/new",
      "Expires: 2027-12-01T00:00:00.000Z",
      "Preferred-Languages: en",
      `Canonical: ${o}/.well-known/security.txt`
    ].join("\n") + "\n"
  )
}

export const buildSitemapXml = (origin: string): string => {
  const o = clean(origin)
  const urls = [
    { loc: `${o}/`, priority: "1.0" },
    { loc: `${o}/docs`, priority: "0.9" },
    { loc: `${o}/docs/mcp`, priority: "0.9" },
    { loc: `${o}/docs/api`, priority: "0.9" },
    { loc: `${o}/pricing`, priority: "0.8" },
    { loc: `${o}/about`, priority: "0.7" },
    { loc: `${o}/contact`, priority: "0.7" },
    { loc: `${o}/privacy`, priority: "0.5" },
    { loc: `${o}/terms`, priority: "0.5" },
    { loc: `${o}/llms.txt`, priority: "0.8" },
    { loc: `${o}/docs/llms.txt`, priority: "0.8" },
    { loc: `${o}/api/llms.txt`, priority: "0.8" },
    { loc: `${o}/auth.md`, priority: "0.8" },
    { loc: `${o}/pricing.md`, priority: "0.8" },
    { loc: `${o}/index.md`, priority: "0.8" }
  ]
  const items = urls
    .map(
      (u) =>
        `  <url>\n    <loc>${escapeHtml(u.loc)}</loc>\n    <lastmod>${LAST_UPDATED}</lastmod>\n    <priority>${u.priority}</priority>\n  </url>`
    )
    .join("\n")
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${items}\n</urlset>\n`
}

export const buildLlmsTxt = (origin: string): string => {
  const o = clean(origin)
  return `# OpenAgents

> One agent workspace for web, mobile & desktop. Isolated cloud Linux sandboxes, multi-repo Projects v2 coordination, desktop workstation delegation, and an MCP 2026-07-28 control plane. Launching v1.0.0 on Monday, November 30, 2026 at 1:00 PM CT.

## When to use OpenAgents

Reach for OpenAgents when a user or coding agent needs to:

- Execute multi-turn coding, refactoring, testing, or pull-request workflows inside isolated cloud Linux sandboxes with live streaming across web, mobile, and desktop.
- Manage multi-repository software projects with coordinated sub-threads, scheduled routines, library artifacts, encrypted MCP connectors, and verifiable hash-chained memory.
- Delegate scoped commands to a user's personal macOS or Linux workstation using revocable host grants.
- Programmatically create sessions, steer running turns, or invoke project connectors through Streamable HTTP MCP (\`${o}/mcp\`, \`${o}/mcp/gateway\`) or the versioned Control Plane REST API (\`/api/v1/*\`).

Do not use OpenAgents for anonymous unauthenticated code execution: workspace actions require an authenticated account via OAuth 2.1 or a scoped Bearer token.

## Main pages

- [OpenAgents Home](${o}/) ([Markdown](${o}/index.md)) — Product overview and v1.0.0 launch countdown
- [Documentation](${o}/docs) ([Markdown](${o}/docs.md)) — Quickstart, architecture, CLI/SDK installation, and guides
- [MCP 2026-07-28 Reference](${o}/docs/mcp) ([Markdown](${o}/docs/mcp.md)) — Control Plane MCP, Progressive Gateway, OAuth 2.1, and scopes
- [Control Plane REST API](${o}/docs/api) ([Markdown](${o}/docs/api.md)) — \`/api/v1/\` versioning, deprecation policy, RFC 9457 errors, and rate limits
- [Pricing](${o}/pricing) ([Markdown](${o}/pricing.md)) — $0 open-source local (BYOK) tier and v1.0.0 pay-as-you-go USD credits
- [About OpenAgents](${o}/about) ([Markdown](${o}/about.md)) — Company, architecture, and open-source repositories
- [Contact](${o}/contact) ([Markdown](${o}/contact.md)) — Support, security disclosures, and GitHub links
- [Privacy Policy](${o}/privacy) ([Markdown](${o}/privacy.md))
- [Terms of Service](${o}/terms) ([Markdown](${o}/terms.md))

## Modular documentation indexes

- [Control Plane & Docs Index](${o}/docs/llms.txt) — Focused index for docs, MCP 2026-07-28, and agent auth
- [Control Plane REST API Index](${o}/api/llms.txt) — Focused index for OpenAPI 3.1, \`/api/v1/\` endpoints, errors, and rate limits
- [Autopilot Desktop & CLI Docs Index](${DOCS_ORIGIN}/llms.txt) — Full reference for Autopilot Desktop and local CLI tooling

## Agent protocols & machine-readable discovery

- [Agent Authentication Walkthrough](${o}/auth.md) — Step-by-step discovery, registration, token exchange, and revocation
- [ARD Discovery Catalog](${o}/.well-known/ard.json) — Agentic Resource Discovery v0.91 manifest
- [AI Catalog](${o}/.well-known/ai-catalog.json) — AI Catalog Standard v1.0 manifest
- [RFC 9727 API Catalog](${o}/.well-known/api-catalog) — Linkset of API service descriptions and docs
- [OpenAPI 3.1 Specification](${o}/openapi.json) — Typed Control Plane REST API contract
- [OAuth 2.0 Protected Resource Metadata (RFC 9728)](${o}/.well-known/oauth-protected-resource)
- [OAuth 2.0 Authorization Server Metadata (RFC 8414)](${o}/.well-known/oauth-authorization-server)
- [Control Plane MCP Server Card](${o}/mcp/server-card) (also at [${o}/.well-known/mcp/server-card.json](${o}/.well-known/mcp/server-card.json))
- [Progressive MCP Gateway Server Card](${o}/mcp/gateway/server-card)
- [MCP Registry Manifest](${o}/server.json)
- [A2A Agent Card](${o}/.well-known/agent-card.json)
- [Agent Skills Discovery Index (v0.2.0)](${o}/.well-known/agent-skills/index.json)
- [NLWeb Ask Endpoint](${o}/ask) — Natural-language Q&A over OpenAgents documentation (JSON & SSE)
- [XML Sitemap](${o}/sitemap.xml)

## Code, SDKs & Skills

- [openagents.com GitHub Repository](https://github.com/OpenAgentsInc/openagents.com)
- [OpenAgents Core GitHub Repository](https://github.com/OpenAgentsInc/openagents)
- [Sandbox Provider SDK on npm](https://www.npmjs.com/package/@openagentsinc/ai-sdk-sandbox-openagents)
- [Product Spec CLI on npm](https://www.npmjs.com/package/@openagentsinc/product-spec)
- [Published Agent Skills](https://skills.sh/openagentsinc)
`
}

export const buildDocsLlmsTxt = (origin: string): string => {
  const o = clean(origin)
  return `# OpenAgents Documentation Index

> Focused index for integrating with the OpenAgents Control Plane, MCP 2026-07-28 endpoints, REST API v1, and agent authentication flows.

## Guides

- [Documentation Overview](${o}/docs.md) — Quickstart, architecture, and SDK install
- [MCP 2026-07-28 Reference](${o}/docs/mcp.md) — Streamable HTTP \`/mcp\`, Progressive Gateway \`/mcp/gateway\`, OAuth 2.1 scopes
- [Control Plane REST API Reference](${o}/docs/api.md) — \`/api/v1/\` versioning, deprecation, rate limits, RFC 9457 errors
- [Agent Authentication Walkthrough](${o}/auth.md) — RFC 9728, RFC 8414, \`agent_auth\`, Bearer tokens, revocation
- [Pricing & USD Credits](${o}/pricing.md) — Open-source BYOK and cloud credit metering

## Machine-readable specs

- [OpenAPI 3.1 Specification](${o}/openapi.json)
- [Control Plane MCP Server Card](${o}/mcp/server-card)
- [Progressive MCP Gateway Server Card](${o}/mcp/gateway/server-card)
- [RFC 9727 API Catalog](${o}/.well-known/api-catalog)
- [Autopilot Reference llms.txt](${DOCS_ORIGIN}/llms.txt)
`
}

export const buildApiLlmsTxt = (origin: string): string => {
  const o = clean(origin)
  return `# OpenAgents Control Plane REST API Index

> Focused index for agents integrating directly with the OpenAgents versioned REST API (/api/v1/*), OpenAPI 3.1 schema, and RFC 9457 error conventions.

## Specifications & discovery

- [OpenAPI 3.1 Specification](${o}/openapi.json) — Complete operation catalog with unique operationIds, Idempotency-Key support, async 202 turn execution, and RFC 9457 ProblemDetails schemas
- [RFC 9727 API Catalog](${o}/.well-known/api-catalog) — Machine-readable linkset for OpenAgents API endpoints
- [Control Plane REST API Guide](${o}/docs/api.md) — Versioning (/api/v1/), Deprecation/Sunset policy, RateLimit headers, pagination, and examples
- [Agent Authentication Walkthrough](${o}/auth.md) — OAuth 2.1 + Bearer discovery and token exchange
- [Control Plane Health Endpoint](${o}/api/health) — Public liveness check returning RateLimit and API-Version headers
`
}

export const buildAuthMd = (origin: string): string => {
  const o = clean(origin)
  return withFrontmatter(
    {
      title: "OpenAgents Agent Authentication Walkthrough (auth.md)",
      description:
        "Step-by-step authentication guide for AI agents integrating with OpenAgents REST APIs and MCP 2026-07-28 endpoints using RFC 9728, RFC 8414, OAuth 2.1, and WorkOS auth.md conventions.",
      canonical: `${o}/auth.md`
    },
    `# auth.md

You are an agent authenticating to **OpenAgents** (\`${o}\`). Follow the steps in order to discover metadata, choose a supported credential method, authenticate requests to the Control Plane API and MCP \`2026-07-28\` endpoints, handle errors, and respect revocation.

## Step 1 — Discover

Discovery starts with an unauthenticated probe or direct well-known lookup.

Calling a protected endpoint such as \`POST ${o}/mcp\` or \`GET ${o}/api/v1/conversations\` without credentials returns \`401 Unauthorized\` with a \`WWW-Authenticate\` header carrying the Protected Resource Metadata (PRM) URI:

\`\`\`http
HTTP/1.1 401 Unauthorized
WWW-Authenticate: Bearer realm="openagents-mcp", resource_metadata="${o}/.well-known/oauth-protected-resource/mcp", scope="mcp:read"
\`\`\`

### 1a. Fetch the Protected Resource Metadata

\`\`\`http
GET ${o}/.well-known/oauth-protected-resource/mcp
GET ${o}/.well-known/oauth-protected-resource/api/v1
\`\`\`

Key fields returned:

- \`resource\` — Canonical resource identifier (\`${o}/mcp\` for MCP or \`${o}/api/v1\` for REST API v1) used as the RFC 8707 \`resource\` / \`aud\` claim.
- \`authorization_servers\` — Base URL of the authorization server (\`${o}\`).
- \`scopes_supported\` — \`["mcp:read", "mcp:write", "mcp:desktop"]\`.
- \`bearer_methods_supported\` — \`["header"]\` (\`Authorization: Bearer <token>\`).

### 1b. Fetch the Authorization Server metadata

\`\`\`http
GET ${o}/.well-known/oauth-authorization-server
\`\`\`

This document publishes the live RFC 8414 endpoints (\`token_endpoint\` at \`${o}/api/auth/workos/exchange\`, RFC 7009 \`revocation_endpoint\` at \`${o}/api/auth/revoke\`, and \`jwks_uri\`) alongside the \`agent_auth\` block referencing \`skill\` (\`${o}/auth.md\`), \`identity_endpoint\` (\`${o}/api/auth/agent/identity\`), \`claim_endpoint\` (\`${o}/api/auth/agent/claim\`), \`events_endpoint\` (\`${o}/api/auth/agent/events\`), and supported identity types (\`identity_assertion\` with \`urn:ietf:params:oauth:token-type:id-jag\` and \`service_auth\`).

> Note: \`GET ${o}/api/auth/login\` is a first-party browser WorkOS sign-in entrypoint and is **not** a third-party OAuth 2.1 \`authorization_endpoint\`. External agents should use one of the supported credential flows below rather than sending third-party \`client_id\` / \`redirect_uri\` / PKCE parameters to \`/api/auth/login\`.

## Step 2 — Pick a method

Choose the authentication mode that fits your runtime:

1. **\`service_auth\` (scoped workspace Bearer token / audience-bound MCP token)**: Recommended for non-interactive CI, IDE, or server-to-server agents where a user has provisioned an audience-bound scoped MCP token (\`oa_mcp1.*\`) or workspace Bearer token (\`oa_at_*\`).
2. **\`identity_assertion\` (\`id-jag\`)**: For federated enterprise agents presenting a signed Identity Assertion JWT Authorization Grant (\`urn:ietf:params:oauth:token-type:id-jag\`) bound to \`aud: "${o}/mcp"\` or \`aud: "${o}/api/v1"\`.
3. **First-party CLI / Desktop / Mobile token exchange & refresh**: First-party clients obtain tokens through WorkOS Magic Auth (\`POST ${o}/api/auth/workos/magic/start\` + \`POST ${o}/api/auth/workos/magic/verify\`) or code exchange (\`POST ${o}/api/auth/workos/exchange\`) and rotate expiring sessions via \`POST ${o}/api/auth/refresh\`.

Anonymous unauthenticated access is **not** permitted for workspace mutations; only public docs (\`${DOCS_ORIGIN}/mcp\`), discovery manifests, \`/api/health\`, and \`/ask\` are publicly readable.

## Step 3 — Register

- **Scoped workspace tokens (\`service_auth\`)**: Provision a scoped Bearer token or \`oa_mcp1.*\` audience-bound token from your authenticated OpenAgents session.
- **Agent identity registration**: Check \`agent_auth.identity_endpoint\` (\`${o}/api/auth/agent/identity\`) for federated \`identity_assertion\` / \`service_auth\` onboarding metadata.

## Step 4 — Claim ceremony

When human sign-in or agent ownership binding is required (via \`agent_auth.claim_endpoint\` at \`${o}/api/auth/agent/claim\` or interactive WorkOS Magic Auth):

1. Direct the user to sign in interactively or complete the ownership claim URL and approve the requested scopes.
2. Wait for the user to complete sign-in and provision the scoped credential.
3. Never attempt to solve CAPTCHAs or bypass user approval dialogs.

## Step 5 — Exchange & refresh

- Exchange a first-party WorkOS authorization code (with PKCE \`code_verifier\`) at \`token_endpoint\` (\`POST ${o}/api/auth/workos/exchange\`).
- Refresh an expiring session token pair using \`POST ${o}/api/auth/refresh\` with \`{"refresh_token":"<oa_rt_...>"}\`.

## Step 6 — Use the access_token

Send the token in the \`Authorization\` header on every API or MCP request:

\`\`\`sh
curl -sS -X POST ${o}/mcp \\
  -H "Authorization: Bearer $OPENAGENTS_ACCESS_TOKEN" \\
  -H "Content-Type: application/json" \\
  -H "MCP-Protocol-Version: 2026-07-28" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
\`\`\`

## Errors

- **\`401 Unauthorized\`**: Missing, malformed, revoked, or expired token. Inspect \`WWW-Authenticate: Bearer resource_metadata="..."\` and re-authenticate.
- **\`403 Forbidden\` (\`insufficient_scope\`)**: Token lacks the scope required for the target tool (for example \`mcp:write\` or \`mcp:desktop\`). Inspect the \`scope="..."\` parameter in \`WWW-Authenticate\` and request step-up authorization.
- **\`429 Too Many Requests\`**: Respect the \`Retry-After\` and \`RateLimit\` headers before retrying.

## Revocation

- **OAuth / Bearer / Refresh tokens (RFC 7009)**: Revoke any active access token (\`oa_at_*\`, \`oa_mcp1.*\`) or refresh token (\`oa_rt_*\`) and its entire session family via \`POST ${o}/api/auth/revoke\` with \`token=<token>\` (\`application/x-www-form-urlencoded\` or \`application/json\`). Missing \`token\` returns \`400 invalid_request\`.
- **Browser HttpOnly cookie sessions**: Clear the browser \`oa_session\` cookie and revoke the active cookie session via \`POST ${o}/api/auth/logout\`.
- **Desktop workstation grants**: Revoke connected desktop workstation grants immediately via \`POST ${o}/api/desktop/hosts/{id}/revoke\` or the \`revoke_desktop_host\` MCP tool.
- Revocation event notifications follow \`agent_auth.events_endpoint\` (\`${o}/api/auth/agent/events\`). When a token is revoked, discard cached credentials immediately and restart from Step 1.`
  )
}

export const buildMcpServerCard = (
  origin: string,
  variant: "control-plane" | "gateway" = "control-plane"
) => {
  const o = clean(origin)
  const isGateway = variant === "gateway"
  const endpointUrl = isGateway ? `${o}/mcp/gateway` : `${o}/mcp`
  const prmUrl = isGateway
    ? `${o}/.well-known/oauth-protected-resource/mcp/gateway`
    : `${o}/.well-known/oauth-protected-resource/mcp`
  return {
    $schema: "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
    name: isGateway ? "com.openagents/progressive-gateway" : "com.openagents/control-plane",
    title: isGateway ? "OpenAgents Progressive MCP Gateway" : "OpenAgents Control Plane MCP",
    description: isGateway
      ? "Constant 5-tool progressive disclosure MCP gateway (skills, search, describe, call, execute) over OpenAgents Projects v2, Control Plane, and mounted external MCP connectors."
      : "Authenticated MCP 2026-07-28 control plane for OpenAgents workspaces: conversations, cloud sandboxes, Projects v2, desktop host delegation, and verifiable memory ledger.",
    version: "1.0.0",
    websiteUrl: `${o}/`,
    documentationUrl: `${o}/docs/mcp`,
    icons: [
      {
        src: `${o}/favicon.svg`,
        mimeType: "image/svg+xml"
      }
    ],
    repository: {
      source: "github",
      url: "https://github.com/OpenAgentsInc/openagents.com"
    },
    serverInfo: {
      name: isGateway ? "OpenAgents Progressive MCP Gateway" : "OpenAgents Control Plane MCP",
      version: "1.0.0"
    },
    url: endpointUrl,
    transport: "streamable-http",
    remotes: [
      {
        type: "streamable-http",
        url: endpointUrl,
        supportedProtocolVersions: ["2026-07-28", "2025-11-25"]
      }
    ],
    capabilities: {
      tools: true,
      resources: true,
      prompts: !isGateway,
      skills: true,
      tasks: !isGateway
    },
    authentication: {
      type: "oauth2",
      protectedResourceMetadataUrl: prmUrl,
      authorizationServerMetadataUrl: `${o}/.well-known/oauth-authorization-server`,
      scopes: ["mcp:read", "mcp:write", "mcp:desktop"]
    },
    tools: isGateway
      ? [
          {
            name: "skills",
            description: "List available namespaces, skills, and connected MCP surfaces."
          },
          {
            name: "search",
            description: "Search across control-plane and project-mounted MCP tools by keyword."
          },
          {
            name: "describe",
            description: "Retrieve the full JSON Schema for a specific tool before invoking it."
          },
          {
            name: "call",
            description: "Invoke a discovered control-plane or connector tool with typed arguments."
          },
          {
            name: "execute",
            description: "Execute a sandboxed multi-step tool composition script over discovered tools."
          }
        ]
      : [
          {
            name: "list_conversations",
            description: "List conversations on OpenAgents for the authenticated account."
          },
          {
            name: "create_conversation",
            description: "Create a new OpenAgents cloud conversation visible across web, mobile, and desktop."
          },
          {
            name: "send_message",
            description: "Send a prompt to an OpenAgents conversation and return a durable taskId."
          },
          {
            name: "get_conversation",
            description: "Fetch conversation metadata, active turn status, and recent persisted events."
          },
          {
            name: "steer_or_stop",
            description: "Steer a running OpenAgents session with follow-up guidance or stop it."
          },
          {
            name: "list_desktop_hosts",
            description: "List connected personal workstations, online status, and active grants."
          },
          {
            name: "desktop_exec",
            description: "Delegate a scoped shell command to a connected desktop workstation."
          },
          {
            name: "list_projects",
            description: "List personal and team Projects v2 workspaces."
          },
          {
            name: "list_memory_facts",
            description: "Query active facts from the hash-chained Memory Ledger."
          }
        ]
  }
}

export const buildMcpRegistryServerJson = (origin: string) => {
  const o = clean(origin)
  return {
    $schema: "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json",
    name: "com.openagents/control-plane",
    title: "OpenAgents Control Plane",
    description:
      "Streamable HTTP MCP 2026-07-28 server for OpenAgents workspaces: cloud coding sandboxes, multi-repo Projects v2, desktop host delegation, and verifiable memory ledger.",
    version: "1.0.0",
    websiteUrl: `${o}/`,
    icons: [
      {
        src: `${o}/favicon.svg`,
        mimeType: "image/svg+xml"
      }
    ],
    repository: {
      source: "github",
      url: "https://github.com/OpenAgentsInc/openagents.com"
    },
    remotes: [
      {
        type: "streamable-http",
        url: `${o}/mcp`
      },
      {
        type: "streamable-http",
        url: `${o}/mcp/gateway`
      }
    ]
  }
}

export const buildArdCatalog = (origin: string) => {
  const o = clean(origin)
  const trustManifest = {
    identity: o,
    provenance: {
      publisher: "OpenAgents, Inc.",
      repository: "https://github.com/OpenAgentsInc/openagents.com",
      documentation: `${o}/docs`
    },
    attestations: [
      {
        type: "first-party-origin",
        issuer: o,
        statement: "Published and operated directly by OpenAgents, Inc. on openagents.com."
      }
    ]
  }

  return {
    version: "0.91",
    entries: [
      {
        identifier: "urn:air:openagents.com:mcp:control-plane",
        displayName: "OpenAgents Control Plane MCP",
        type: "application/mcp-server-card+json",
        url: `${o}/mcp/server-card`,
        trustManifest
      },
      {
        identifier: "urn:air:openagents.com:mcp:progressive-gateway",
        displayName: "OpenAgents Progressive MCP Gateway",
        type: "application/mcp-server-card+json",
        url: `${o}/mcp/gateway/server-card`,
        trustManifest
      },
      {
        identifier: "urn:air:openagents.com:mcp:docs",
        displayName: "OpenAgents Documentation MCP",
        type: "application/mcp-server-card+json",
        url: `${DOCS_ORIGIN}/.well-known/mcp/server-card.json`,
        trustManifest
      },
      {
        identifier: "urn:air:openagents.com:openapi:control-plane",
        displayName: "OpenAgents Control Plane OpenAPI 3.1",
        type: "application/vnd.oai.openapi+json",
        url: `${o}/openapi.json`,
        trustManifest
      },
      {
        identifier: "urn:air:openagents.com:a2a:agent-card",
        displayName: "OpenAgents A2A Agent Card",
        type: "application/json",
        url: `${o}/.well-known/agent-card.json`,
        trustManifest
      },
      {
        identifier: "urn:air:openagents.com:skills:index",
        displayName: "OpenAgents Agent Skills Index",
        type: "application/json",
        url: `${o}/.well-known/agent-skills/index.json`,
        trustManifest
      },
      {
        identifier: "urn:air:openagents.com:llms:root",
        displayName: "OpenAgents llms.txt",
        type: "text/plain",
        url: `${o}/llms.txt`,
        trustManifest
      }
    ]
  }
}

export const buildAiCatalog = (origin: string) => {
  const o = clean(origin)
  const trustManifests = [
    {
      contributor: o,
      provenance: {
        publisher: "OpenAgents, Inc.",
        repository: "https://github.com/OpenAgentsInc/openagents.com",
        documentation: `${o}/docs`
      },
      attestations: [
        {
          type: "first-party-origin",
          issuer: o,
          statement: "Published and operated directly by OpenAgents, Inc. on openagents.com."
        }
      ]
    }
  ]

  return {
    specVersion: "1.0",
    entries: [
      {
        identifier: "urn:air:openagents.com:mcp:control-plane",
        displayName: "OpenAgents Control Plane MCP",
        type: "application/mcp-server-card+json",
        url: `${o}/mcp/server-card`,
        trustManifests
      },
      {
        identifier: "urn:air:openagents.com:mcp:progressive-gateway",
        displayName: "OpenAgents Progressive MCP Gateway",
        type: "application/mcp-server-card+json",
        url: `${o}/mcp/gateway/server-card`,
        trustManifests
      },
      {
        identifier: "urn:air:openagents.com:mcp:docs",
        displayName: "OpenAgents Documentation MCP",
        type: "application/mcp-server-card+json",
        url: `${DOCS_ORIGIN}/.well-known/mcp/server-card.json`,
        trustManifests
      },
      {
        identifier: "urn:air:openagents.com:openapi:control-plane",
        displayName: "OpenAgents Control Plane OpenAPI 3.1",
        type: "application/vnd.oai.openapi+json",
        url: `${o}/openapi.json`,
        trustManifests
      },
      {
        identifier: "urn:air:openagents.com:a2a:agent-card",
        displayName: "OpenAgents A2A Agent Card",
        type: "application/json",
        url: `${o}/.well-known/agent-card.json`,
        trustManifests
      },
      {
        identifier: "urn:air:openagents.com:skills:index",
        displayName: "OpenAgents Agent Skills Index",
        type: "application/json",
        url: `${o}/.well-known/agent-skills/index.json`,
        trustManifests
      },
      {
        identifier: "urn:air:openagents.com:llms:root",
        displayName: "OpenAgents llms.txt",
        type: "text/plain",
        url: `${o}/llms.txt`,
        trustManifests
      }
    ]
  }
}

export const buildApiCatalog = (origin: string) => {
  const o = clean(origin)
  return {
    linkset: [
      {
        anchor: `${o}/.well-known/api-catalog`,
        item: [
          {
            href: `${o}/api/v1/conversations`
          },
          {
            href: `${o}/api/projects`
          },
          {
            href: `${o}/api/desktop/hosts`
          },
          {
            href: `${o}/mcp`
          }
        ],
        "service-desc": [
          {
            href: `${o}/openapi.json`,
            type: "application/vnd.oai.openapi+json"
          }
        ],
        "service-doc": [
          {
            href: `${o}/docs/api`,
            type: "text/html"
          },
          {
            href: `${o}/docs/api.md`,
            type: "text/markdown"
          }
        ],
        status: [
          {
            href: `${o}/api/health`,
            type: "application/json"
          }
        ]
      },
      {
        anchor: `${o}/api/v1/conversations`,
        "service-desc": [
          {
            href: `${o}/openapi.json`,
            type: "application/vnd.oai.openapi+json"
          }
        ],
        "service-doc": [
          {
            href: `${o}/docs/api`,
            type: "text/html"
          }
        ],
        status: [
          {
            href: `${o}/api/health`,
            type: "application/json"
          }
        ]
      },
      {
        anchor: `${o}/mcp`,
        "service-desc": [
          {
            href: `${o}/mcp/server-card`,
            type: "application/mcp-server-card+json"
          }
        ],
        "service-doc": [
          {
            href: `${o}/docs/mcp`,
            type: "text/html"
          }
        ]
      }
    ]
  }
}

export const buildOAuthAuthorizationServerMetadata = (origin: string) => {
  const o = clean(origin)
  return {
    issuer: o,
    token_endpoint: `${o}/api/auth/workos/exchange`,
    revocation_endpoint: `${o}/api/auth/revoke`,
    jwks_uri: `${o}/.well-known/jwks.json`,
    service_documentation: `${o}/docs/mcp`,
    grant_types_supported: [
      "refresh_token",
      "urn:ietf:params:oauth:grant-type:jwt-bearer"
    ],
    scopes_supported: ["mcp:read", "mcp:write", "mcp:desktop"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
    resource: `${o}/mcp`,
    authorization_servers: [o],
    bearer_methods_supported: ["header"],
    agent_auth: {
      skill: `${o}/auth.md`,
      identity_endpoint: `${o}/api/auth/agent/identity`,
      claim_endpoint: `${o}/api/auth/agent/claim`,
      events_endpoint: `${o}/api/auth/agent/events`,
      identity_types_supported: ["identity_assertion", "service_auth"],
      identity_assertion: {
        assertion_types_supported: ["urn:ietf:params:oauth:token-type:id-jag"]
      },
      events_supported: [
        "https://schemas.workos.com/events/agent/auth/identity/assertion/revoked"
      ]
    }
  }
}

export const buildA2aAgentCard = (origin: string) => {
  const o = clean(origin)
  return {
    name: "OpenAgents",
    description:
      "One agent workspace for web, mobile & desktop: isolated cloud coding sandboxes, multi-repo Projects v2 coordination, desktop workstation delegation, and verifiable project memory.",
    url: `${o}/mcp`,
    documentationUrl: `${o}/docs`,
    iconUrl: `${o}/favicon.svg`,
    version: "1.0.0",
    provider: {
      organization: "OpenAgents, Inc.",
      url: `${o}/`
    },
    capabilities: {
      streaming: true,
      pushNotifications: false,
      stateTransitionHistory: true
    },
    authentication: {
      schemes: ["OAuth2", "Bearer"],
      credentials: `${o}/.well-known/oauth-protected-resource`
    },
    defaultInputModes: ["text/plain", "application/json"],
    defaultOutputModes: ["text/plain", "text/markdown", "application/json"],
    skills: [
      {
        id: "cloud-coding-sessions",
        name: "Cloud Coding Sessions",
        description:
          "Start, inspect, steer, and stop autonomous coding turns running inside isolated cloud Linux sandboxes.",
        tags: ["coding", "sandbox", "git", "pull-requests"]
      },
      {
        id: "multi-repo-projects",
        name: "Multi-Repo Projects v2",
        description:
          "Coordinate parallel agent threads, routines, library artifacts, and encrypted MCP connectors across multiple repositories.",
        tags: ["projects", "coordination", "routines", "mcp"]
      },
      {
        id: "desktop-host-delegation",
        name: "Desktop Host Delegation",
        description:
          "Delegate scoped shell commands to connected personal macOS or Linux workstations via revocable host grants.",
        tags: ["desktop", "workstation", "gpu", "delegation"]
      },
      {
        id: "documentation-search",
        name: "Documentation & API Discovery",
        description:
          "Answer natural-language questions about OpenAgents via NLWeb /ask or the public Docs MCP server.",
        tags: ["docs", "nlweb", "discovery"]
      }
    ]
  }
}

export const buildAgentSkillMd = (origin: string): string => {
  const o = clean(origin)
  return `---
name: openagents
description: Interact with OpenAgents workspaces, cloud sandboxes, Projects v2, desktop hosts, and the MCP 2026-07-28 control plane at openagents.com.
---

# OpenAgents Agent Skill

Use this skill when connecting an AI agent to OpenAgents (${o}).

## Discovery

1. Read \`${o}/llms.txt\` for the complete site and documentation map.
2. Read \`${o}/.well-known/ard.json\` or \`${o}/.well-known/ai-catalog.json\` to enumerate MCP servers, OpenAPI specs, and docs surfaces.
3. Read \`${o}/auth.md\` and \`${o}/.well-known/oauth-protected-resource/mcp\` before calling authenticated endpoints.

## Acting through MCP

- **Control Plane MCP**: \`POST ${o}/mcp\` (Streamable HTTP \`2026-07-28\`, OAuth 2.1 scopes \`mcp:read\`, \`mcp:write\`, \`mcp:desktop\`).
- **Progressive Gateway MCP**: \`POST ${o}/mcp/gateway\` (5 constant-size tools: \`skills\`, \`search\`, \`describe\`, \`call\`, \`execute\`).
- **Public Docs MCP**: \`POST ${DOCS_ORIGIN}/mcp\` (no auth required).

## Acting through REST

Fetch \`${o}/openapi.json\` for the typed OpenAPI 3.1 contract (\`/api/v1/conversations\`, \`/api/projects\`, \`/api/desktop/hosts\`, \`/api/memory/facts\`, \`/ask\`).
`
}

export const buildAgentSkillsIndex = (origin: string) => {
  const o = clean(origin)
  const skillContent = buildAgentSkillMd(o)
  const digest = `sha256:${createHash("sha256").update(skillContent, "utf8").digest("hex")}`
  return {
    $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json",
    skills: [
      {
        name: "openagents",
        type: "skill-md",
        description:
          "Connect to OpenAgents workspaces, cloud sandboxes, multi-repo Projects v2, desktop hosts, and the MCP 2026-07-28 control plane.",
        url: `${o}/.well-known/agent-skills/openagents/SKILL.md`,
        digest
      }
    ]
  }
}

export const buildOpenApiSpec = (origin: string) => {
  const o = clean(origin)
  const standardRateHeaders = {
    "RateLimit-Policy": { $ref: "#/components/headers/RateLimitPolicy" },
    RateLimit: { $ref: "#/components/headers/RateLimit" },
    "RateLimit-Limit": { $ref: "#/components/headers/RateLimitLimit" },
    "RateLimit-Remaining": { $ref: "#/components/headers/RateLimitRemaining" },
    "RateLimit-Reset": { $ref: "#/components/headers/RateLimitReset" },
    "API-Version": { $ref: "#/components/headers/ApiVersion" }
  }
  const problemResp = (description: string) => ({
    description,
    headers: standardRateHeaders,
    content: {
      "application/problem+json": {
        schema: { $ref: "#/components/schemas/ProblemDetails" }
      }
    }
  })
  const authErrors = {
    "401": {
      description: "Authentication required or token invalid",
      headers: {
        ...standardRateHeaders,
        "WWW-Authenticate": {
          description: "RFC 9728 Bearer challenge pointing to Protected Resource Metadata.",
          schema: { type: "string" }
        }
      },
      content: {
        "application/problem+json": {
          schema: { $ref: "#/components/schemas/ProblemDetails" }
        }
      }
    },
    "403": problemResp("Insufficient scope or forbidden resource"),
    "429": {
      description: "Rate limit exceeded",
      headers: {
        ...standardRateHeaders,
        "Retry-After": { $ref: "#/components/headers/RetryAfter" }
      },
      content: {
        "application/problem+json": {
          schema: { $ref: "#/components/schemas/ProblemDetails" }
        }
      }
    },
    "500": problemResp("Unexpected server error")
  }

  return {
    openapi: "3.1.0",
    info: {
      title: "OpenAgents Control Plane API",
      version: "1.0.0",
      summary: "Versioned REST control plane for OpenAgents workspaces, conversations, projects, desktop hosts, and memory ledger.",
      description:
        `Programmatic REST API for OpenAgents (${o}). Conversation, sync, inference, and trace operations use URL path versioning (/api/v1/) alongside the API-Version response header (${API_VERSION}). Deprecated operations remain live for at least 90 days and emit RFC 8594 Deprecation and Sunset headers. All errors conform to RFC 9457 Problem Details (application/problem+json).`,
      termsOfService: `${o}/terms`,
      contact: {
        name: "OpenAgents Support",
        email: "support@openagents.com",
        url: `${o}/contact`
      },
      license: {
        name: "MIT",
        url: "https://github.com/OpenAgentsInc/openagents.com"
      }
    },
    externalDocs: {
      description: "OpenAgents REST API documentation, versioning policy, and error handling guide",
      url: `${o}/docs/api`
    },
    servers: [
      {
        url: o,
        description: "OpenAgents Production Control Plane"
      }
    ],
    tags: [
      { name: "System", description: "Health and public service discovery." },
      { name: "Auth", description: "Session inspection, token exchange, refresh, revocation, and logout." },
      { name: "Conversations", description: "Versioned (/api/v1/) conversations, turns, events, and SSE streams." },
      { name: "Workspace", description: "Tenant-authorized workspace tree, file, and diff inspection." },
      { name: "Usage", description: "Account usage summary and active USD credit status." },
      { name: "Briefings", description: "Daily high-signal briefings and source subscriptions." },
      { name: "Projects", description: "Multi-repo Projects v2 workspaces, teams, and environments." },
      { name: "Desktop", description: "Connected personal workstation hosts and delegated execution." },
      { name: "Memory", description: "Verifiable hash-chained Memory Ledger facts." },
      { name: "Discovery", description: "NLWeb natural-language documentation Q&A." }
    ],
    paths: {
      "/api/health": {
        get: {
          operationId: "getControlPlaneHealth",
          tags: ["System"],
          summary: "Check control plane health",
          description: "Returns live control plane liveness and health readiness flags without authentication.",
          security: [],
          responses: {
            "200": {
              description: "Control plane health payload",
              headers: standardRateHeaders,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/HealthResponse" }
                }
              }
            },
            "503": {
              description: "Control plane degraded or unavailable",
              headers: standardRateHeaders,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/HealthResponse" }
                }
              }
            },
            "500": problemResp("Internal health failure")
          }
        }
      },
      "/api/auth/me": {
        get: {
          operationId: "getCurrentAuthSession",
          tags: ["Auth"],
          summary: "Get current authenticated principal",
          description: "Returns the authenticated account identity, sign-in state, admin flag, auth mode, WorkOS flag, GitHub connection state, and active USD credits summary.",
          security: [{}, { BearerAuth: [] }],
          responses: {
            "200": {
              description: "Authentication session status",
              headers: standardRateHeaders,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/AuthMeResponse" }
                }
              }
            },
            ...authErrors
          }
        }
      },
      "/api/auth/refresh": {
        post: {
          operationId: "refreshAuthSession",
          tags: ["Auth"],
          summary: "Rotate an access and refresh token pair",
          description: "Validates a non-revoked refresh token (oa_rt_*) and issues a fresh access_token and refresh_token pair for the same session.",
          security: [],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/RefreshTokenRequest" }
              }
            }
          },
          responses: {
            "200": {
              description: "Rotated access and refresh tokens",
              headers: standardRateHeaders,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/TokenRefreshResponse" }
                }
              }
            },
            "400": problemResp("Missing or malformed refresh_token parameter"),
            ...authErrors
          }
        }
      },
      "/api/auth/logout": {
        post: {
          operationId: "logoutBrowserSession",
          tags: ["Auth"],
          summary: "Log out browser cookie session",
          description: "Revokes the active authenticated browser cookie session (oa_session) and emits an expired Set-Cookie header.",
          security: [{}, { BearerAuth: [] }],
          responses: {
            "200": {
              description: "Session cookie cleared",
              headers: standardRateHeaders,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/OkResponse" }
                }
              }
            }
          }
        }
      },
      "/api/auth/revoke": {
        post: {
          operationId: "revokeAuthToken",
          tags: ["Auth"],
          summary: "Revoke an access or refresh token (RFC 7009)",
          description: "Revokes a presented native access token (oa_at_*), refresh token (oa_rt_*), or scoped MCP token (oa_mcp1.*) and its session family per RFC 7009.",
          security: [],
          requestBody: {
            required: true,
            content: {
              "application/x-www-form-urlencoded": {
                schema: { $ref: "#/components/schemas/RevokeTokenRequest" }
              },
              "application/json": {
                schema: { $ref: "#/components/schemas/RevokeTokenRequest" }
              }
            }
          },
          responses: {
            "200": {
              description: "Token revoked (or unrecognized per RFC 7009 Section 2.2)",
              headers: standardRateHeaders,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/OkResponse" }
                }
              }
            },
            "400": problemResp("Missing or empty token parameter"),
            "429": authErrors["429"]
          }
        }
      },
      "/api/auth/workos/magic/start": {
        post: {
          operationId: "startWorkosMagicAuth",
          tags: ["Auth"],
          summary: "Start email 6-digit Magic Auth sign-in",
          description: "Sends a 6-digit WorkOS Magic Auth verification code to the supplied email address subject to per-IP and durable per-email rate limits.",
          security: [],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/MagicStartRequest" }
              }
            }
          },
          responses: {
            "200": {
              description: "Verification code dispatched",
              headers: standardRateHeaders,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/MagicStartResponse" }
                }
              }
            },
            "400": problemResp("Invalid email address"),
            "429": authErrors["429"],
            "503": problemResp("WorkOS Magic Auth is not configured"),
            "504": problemResp("WorkOS Magic Auth upstream timed out")
          }
        }
      },
      "/api/auth/workos/magic/verify": {
        post: {
          operationId: "verifyWorkosMagicAuth",
          tags: ["Auth"],
          summary: "Verify email 6-digit Magic Auth code",
          description: "Verifies a 6-digit WorkOS Magic Auth code against durable per-email lockout limits and mints session cookie, access_token, and refresh_token credentials.",
          security: [],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/MagicVerifyRequest" }
              }
            }
          },
          responses: {
            "200": {
              description: "Authenticated session and native token pair",
              headers: standardRateHeaders,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/TokenExchangeResponse" }
                }
              }
            },
            "400": problemResp("Invalid code or email payload"),
            "429": authErrors["429"],
            "503": problemResp("WorkOS Magic Auth is not configured"),
            "504": problemResp("WorkOS Magic Auth upstream timed out")
          }
        }
      },
      "/api/auth/workos/exchange": {
        post: {
          operationId: "exchangeWorkosCode",
          tags: ["Auth"],
          summary: "Exchange WorkOS authorization code for session tokens",
          description: "Exchanges a first-party WorkOS authorization code (with optional PKCE code_verifier) for an oa_session cookie, access_token, and refresh_token pair.",
          security: [],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/WorkOSExchangeRequest" }
              }
            }
          },
          responses: {
            "200": {
              description: "Issued access_token and refresh_token pair",
              headers: standardRateHeaders,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/TokenExchangeResponse" }
                }
              }
            },
            "400": problemResp("Missing or invalid authorization code"),
            "429": authErrors["429"],
            "503": problemResp("WorkOS is not configured")
          }
        }
      },
      "/api/v1/conversations": {
        get: {
          operationId: "listConversationsV1",
          tags: ["Conversations"],
          summary: "List conversations",
          description: "Lists workspace conversations accessible to the authenticated account with optional archive filtering and pagination limit.",
          security: [{ BearerAuth: [] }],
          parameters: [
            {
              name: "limit",
              in: "query",
              required: false,
              description: "Maximum number of conversations to return (1-500).",
              schema: { type: "integer", minimum: 1, maximum: 500, default: 100 }
            },
            {
              name: "archived",
              in: "query",
              required: false,
              description: "Include archived conversations when true.",
              schema: { type: "boolean", default: false }
            }
          ],
          responses: {
            "200": {
              description: "Conversation list",
              headers: standardRateHeaders,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/ConversationListResponse" }
                }
              }
            },
            ...authErrors
          }
        },
        post: {
          operationId: "createConversationV1",
          tags: ["Conversations"],
          summary: "Create a conversation",
          description: "Creates a new synchronized conversation visible across web, mobile, and desktop clients. Supports Idempotency-Key header for safe retries.",
          security: [{ BearerAuth: [] }],
          parameters: [
            {
              $ref: "#/components/parameters/IdempotencyKey"
            }
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/CreateConversationRequest" }
              }
            }
          },
          responses: {
            "201": {
              description: "Created conversation",
              headers: standardRateHeaders,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/ConversationDetailResponse" }
                }
              }
            },
            "400": problemResp("Invalid conversation payload"),
            ...authErrors
          }
        }
      },
      "/api/v1/usage/summary": {
        get: {
          operationId: "getUsageSummaryV1",
          tags: ["Usage"],
          summary: "Get account usage and USD credits summary",
          description: "Returns daily/monthly token and USD spend metrics, active USD credit balance, nearest credit expiry, starter credit claim state, and active run count.",
          security: [{ BearerAuth: [] }],
          responses: {
            "200": {
              description: "Usage and USD credits summary",
              headers: standardRateHeaders,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/UsageSummaryResponse" }
                }
              }
            },
            ...authErrors
          }
        }
      },
      "/api/credits/status": {
        get: {
          operationId: "getCreditsStatus",
          tags: ["Usage"],
          summary: "Get account USD credit balance and starter grant status",
          description: "Returns the authenticated account's active expiring USD credit balance, starter grant claim status, and GitHub verification eligibility.",
          security: [{ BearerAuth: [] }],
          responses: {
            "200": {
              description: "Account USD credits status",
              headers: standardRateHeaders,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/CreditsStatusResponse" }
                }
              }
            },
            ...authErrors
          }
        }
      },
      "/api/credits/claim": {
        post: {
          operationId: "claimStarterCredits",
          tags: ["Usage"],
          summary: "Claim verified GitHub starter USD credits",
          description: "Claims the time-limited USD starter credit grant for an authenticated account with a verified eligible GitHub identity.",
          security: [{ BearerAuth: [] }],
          responses: {
            "200": {
              description: "Starter credits claimed",
              headers: standardRateHeaders,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/CreditsClaimResponse" }
                }
              }
            },
            "400": problemResp("GitHub account required or profile unverified"),
            "409": problemResp("Starter grant already claimed or cap reached"),
            ...authErrors
          }
        }
      },
      "/api/v1/credits/ledger": {
        get: {
          operationId: "listCreditsLedger",
          tags: ["Usage"],
          summary: "List append-only account USD credit ledger entries",
          description: "Returns paginated credit grants and turn debits recorded atomically alongside account balance updates.",
          security: [{ BearerAuth: [] }],
          parameters: [
            {
              name: "limit",
              in: "query",
              required: false,
              schema: { type: "integer", minimum: 1, maximum: 200 }
            },
            {
              name: "beforeMs",
              in: "query",
              required: false,
              schema: { type: "integer" }
            }
          ],
          responses: {
            "200": {
              description: "Paginated USD credit ledger entries",
              headers: standardRateHeaders,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/CreditsLedgerResponse" }
                }
              }
            },
            ...authErrors
          }
        }
      },
      "/api/workspace/tree": {
        get: {
          operationId: "getWorkspaceTree",
          tags: ["Workspace"],
          summary: "List authorized workspace directory entries",
          description: "Lists directory entries inside a tenant-authorized cloud sandbox, connected desktop host, or local dev workspace for a conversation session.",
          security: [{ BearerAuth: [] }],
          parameters: [
            {
              name: "sessionId",
              in: "query",
              required: false,
              description: "Conversation or session identifier selecting the workspace plane.",
              schema: { type: "string" }
            },
            {
              name: "path",
              in: "query",
              required: false,
              description: "Workspace-relative directory path to list.",
              schema: { type: "string", default: "" }
            }
          ],
          responses: {
            "200": {
              description: "Workspace directory tree",
              headers: standardRateHeaders,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/WorkspaceTreeResponse" }
                }
              }
            },
            "400": problemResp("Invalid sessionId or path"),
            "503": problemResp("Workspace sandbox or desktop host unavailable"),
            ...authErrors
          }
        }
      },
      "/api/briefings": {
        get: {
          operationId: "listBriefings",
          tags: ["Briefings"],
          summary: "List daily high-signal briefings",
          description: "Returns ingested daily briefing items, subscribed sources, and muted topics for the authenticated account.",
          security: [{ BearerAuth: [] }],
          parameters: [
            {
              name: "status",
              in: "query",
              required: false,
              description: "Optional briefing status filter (unread, read, saved, muted).",
              schema: { type: "string", enum: ["unread", "read", "saved", "muted"] }
            },
            {
              name: "limit",
              in: "query",
              required: false,
              description: "Maximum number of briefing items to return.",
              schema: { type: "integer", minimum: 1, maximum: 200 }
            }
          ],
          responses: {
            "200": {
              description: "Briefings list and source metadata",
              headers: standardRateHeaders,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/BriefingsListResponse" }
                }
              }
            },
            ...authErrors
          }
        }
      },
      "/api/sessions/{id}/turn": {
        post: {
          operationId: "startSessionTurnAsync",
          tags: ["Conversations"],
          summary: "Start an asynchronous agent turn (202 Accepted)",
          description:
            "Enqueues an asynchronous coding agent turn inside an isolated cloud sandbox or connected workstation. Returns 202 Accepted with a durable turnId and polling Location header; poll GET /api/v1/conversations/{id}/events or stream GET /api/v1/conversations/{id}/stream for completion.",
          security: [{ BearerAuth: [] }],
          parameters: [
            {
              name: "id",
              in: "path",
              required: true,
              description: "Target conversation or session identifier.",
              schema: { type: "string", minLength: 1 }
            },
            {
              $ref: "#/components/parameters/IdempotencyKey"
            }
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/StartTurnRequest" }
              }
            }
          },
          responses: {
            "202": {
              description: "Turn accepted for asynchronous execution",
              headers: {
                ...standardRateHeaders,
                Location: {
                  description: "Canonical URL to poll for asynchronous turn status and events.",
                  schema: { type: "string", format: "uri" }
                }
              },
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/AsyncTurnJobResponse" }
                }
              }
            },
            "400": problemResp("Invalid turn request"),
            ...authErrors
          }
        }
      },
      "/api/v1/conversations/{id}": {
        get: {
          operationId: "getConversationV1",
          tags: ["Conversations"],
          summary: "Get conversation detail",
          description: "Fetches conversation metadata, active turn status, and folded workspace snapshot.",
          security: [{ BearerAuth: [] }],
          parameters: [
            {
              name: "id",
              in: "path",
              required: true,
              description: "Unique conversation identifier.",
              schema: { type: "string", minLength: 1 }
            }
          ],
          responses: {
            "200": {
              description: "Conversation details",
              headers: standardRateHeaders,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/ConversationSummary" }
                }
              }
            },
            "404": problemResp("Conversation not found"),
            ...authErrors
          }
        }
      },
      "/api/v1/conversations/{id}/events": {
        get: {
          operationId: "listConversationEventsV1",
          tags: ["Conversations"],
          summary: "List persisted conversation events",
          description: "Returns durable canonical chat events for a conversation with cursor-based pagination via after.",
          security: [{ BearerAuth: [] }],
          parameters: [
            {
              name: "id",
              in: "path",
              required: true,
              description: "Unique conversation identifier.",
              schema: { type: "string", minLength: 1 }
            },
            {
              name: "after",
              in: "query",
              required: false,
              description: "Return events strictly after this numeric event ID.",
              schema: { type: "integer", minimum: 0 }
            }
          ],
          responses: {
            "200": {
              description: "Persisted event sequence",
              headers: standardRateHeaders,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/ConversationEventsResponse" }
                }
              }
            },
            "404": problemResp("Conversation not found"),
            ...authErrors
          }
        }
      },
      "/api/v1/conversations/{id}/stream": {
        get: {
          operationId: "streamConversationEventsV1",
          tags: ["Conversations"],
          summary: "Stream live conversation updates (SSE)",
          description: "Opens a Server-Sent Events stream of live turn deltas, tool calls, approvals, and completion events.",
          security: [{ BearerAuth: [] }],
          parameters: [
            {
              name: "id",
              in: "path",
              required: true,
              description: "Unique conversation identifier.",
              schema: { type: "string", minLength: 1 }
            }
          ],
          responses: {
            "200": {
              description: "SSE event stream",
              headers: standardRateHeaders,
              content: {
                "text/event-stream": {
                  schema: { type: "string" }
                }
              }
            },
            "404": problemResp("Conversation not found"),
            ...authErrors
          }
        }
      },
      "/api/projects": {
        get: {
          operationId: "listProjects",
          tags: ["Projects"],
          summary: "List Projects v2 workspaces",
          description: "Lists personal and team Projects v2 workspaces accessible to the authenticated account.",
          security: [{ BearerAuth: [] }],
          responses: {
            "200": {
              description: "Projects list",
              headers: standardRateHeaders,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/ProjectsListResponse" }
                }
              }
            },
            ...authErrors
          }
        },
        post: {
          operationId: "createProject",
          tags: ["Projects"],
          summary: "Create a Project v2 workspace",
          description: "Creates a new project workspace with optional team scope, repository bindings, goal, and coordinator settings. Supports Idempotency-Key for safe retries.",
          security: [{ BearerAuth: [] }],
          parameters: [
            {
              $ref: "#/components/parameters/IdempotencyKey"
            }
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/CreateProjectRequest" }
              }
            }
          },
          responses: {
            "200": {
              description: "Created project",
              headers: standardRateHeaders,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/ProjectSummary" }
                }
              }
            },
            "400": problemResp("Invalid project payload"),
            ...authErrors
          }
        }
      },
      "/api/desktop/hosts": {
        get: {
          operationId: "listDesktopHosts",
          tags: ["Desktop"],
          summary: "List connected desktop hosts",
          description: "Lists connected personal workstations, online heartbeat state, active revocable grants, and admitted workspace roots.",
          security: [{ BearerAuth: [] }],
          responses: {
            "200": {
              description: "Desktop hosts list",
              headers: standardRateHeaders,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/DesktopHostsResponse" }
                }
              }
            },
            ...authErrors
          }
        }
      },
      "/api/memory/facts": {
        get: {
          operationId: "listMemoryFacts",
          tags: ["Memory"],
          summary: "List verifiable memory ledger facts",
          description: "Lists active memory facts in the user's or project's SHA-256 hash-chained Memory Ledger.",
          security: [{ BearerAuth: [] }],
          parameters: [
            {
              name: "scope",
              in: "query",
              required: false,
              description: "Memory scope (account or project).",
              schema: { type: "string", enum: ["account", "project"], default: "account" }
            },
            {
              name: "projectId",
              in: "query",
              required: false,
              description: "Project identifier when scope is project.",
              schema: { type: "string" }
            }
          ],
          responses: {
            "200": {
              description: "Active memory facts",
              headers: standardRateHeaders,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/MemoryFactsResponse" }
                }
              }
            },
            ...authErrors
          }
        }
      },
      "/ask": {
        get: {
          operationId: "askNlWebDocumentationGet",
          tags: ["Discovery"],
          summary: "Query OpenAgents documentation via GET (NLWeb v0.55)",
          description: "Answers natural-language queries supplied via ?query= over OpenAgents documentation, pricing, APIs, and MCP surfaces in NLWeb v0.55 JSON or SSE format.",
          security: [],
          parameters: [
            {
              name: "query",
              in: "query",
              required: true,
              description: "Natural-language question about OpenAgents.",
              schema: { type: "string", minLength: 1 }
            },
            {
              name: "streaming",
              in: "query",
              required: false,
              description: "Stream response as text/event-stream when true.",
              schema: { type: "boolean", default: false }
            }
          ],
          responses: {
            "200": {
              description: "NLWeb v0.55 answer payload or SSE stream",
              headers: standardRateHeaders,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/NlWebAskResponse" }
                },
                "text/event-stream": {
                  schema: { type: "string" }
                }
              }
            },
            "400": problemResp("Missing query parameter"),
            "429": authErrors["429"]
          }
        },
        post: {
          operationId: "askNlWebDocumentation",
          tags: ["Discovery"],
          summary: "Ask a natural-language question about OpenAgents (NLWeb v0.55)",
          description: "Answers natural-language queries over OpenAgents documentation, pricing, APIs, and MCP surfaces in NLWeb v0.55 format (JSON or SSE when prefer.streaming is true).",
          security: [],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/NlWebAskRequest" }
              }
            }
          },
          responses: {
            "200": {
              description: "NLWeb v0.55 answer payload or SSE stream",
              headers: standardRateHeaders,
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/NlWebAskResponse" }
                },
                "text/event-stream": {
                  schema: { type: "string" }
                }
              }
            },
            "400": problemResp("Missing query.text parameter"),
            "429": authErrors["429"]
          }
        }
      }
    },
    components: {
      parameters: {
        IdempotencyKey: {
          name: "Idempotency-Key",
          in: "header",
          required: false,
          description:
            "Client-generated unique key (UUID v4) ensuring retries of write requests are safely deduplicated without creating duplicate records or turns.",
          schema: {
            type: "string",
            format: "uuid"
          }
        }
      },
      securitySchemes: {
        BearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "oa_at_*, oa_mcp1.*, or JWT",
          description:
            "Scoped OpenAgents Bearer token (oa_at_*), audience-bound MCP access token (oa_mcp1.*), or service_auth / id-jag credential. See /auth.md for supported flows."
        }
      },
      headers: {
        RateLimitPolicy: {
          description: "IETF RateLimit quota policy.",
          schema: { type: "string", example: '"default";q=120;w=60' }
        },
        RateLimit: {
          description: "IETF current RateLimit remaining quota and reset window.",
          schema: { type: "string", example: '"default";r=119;t=60' }
        },
        RateLimitLimit: {
          description: "Maximum requests allowed in the current window.",
          schema: { type: "integer", example: 120 }
        },
        RateLimitRemaining: {
          description: "Remaining requests in the current window.",
          schema: { type: "integer", example: 119 }
        },
        RateLimitReset: {
          description: "Seconds remaining until the active rate-limit window resets.",
          schema: { type: "integer", example: 60 }
        },
        RetryAfter: {
          description: "Seconds to wait before retrying after HTTP 429.",
          schema: { type: "integer", example: 60 }
        },
        ApiVersion: {
          description: "Control Plane API schema release date.",
          schema: { type: "string", example: API_VERSION }
        },
        Deprecation: {
          description: "RFC 8594 deprecation indicator emitted on deprecated operations.",
          schema: { type: "string", example: "true" }
        },
        Sunset: {
          description: "RFC 8594 HTTP-date after which a deprecated operation will be removed (minimum 90-day notice).",
          schema: { type: "string", format: "date-time" }
        }
      },
      schemas: {
        ProblemDetails: {
          type: "object",
          required: ["type", "title", "status", "code", "detail"],
          properties: {
            type: { type: "string", format: "uri" },
            title: { type: "string" },
            status: { type: "integer" },
            code: { type: "string" },
            detail: { type: "string" },
            instance: { type: "string" },
            resolution: { type: "string" },
            documentation_url: { type: "string", format: "uri" }
          }
        },
        OkResponse: {
          type: "object",
          required: ["ok"],
          properties: {
            ok: { type: "boolean" }
          }
        },
        HealthResponse: {
          type: "object",
          required: ["ok", "controlPlaneOk"],
          properties: {
            ok: { type: "boolean" },
            controlPlaneOk: { type: "boolean" }
          }
        },
        AuthPrincipal: {
          type: "object",
          required: ["accountId", "kind", "authMethod", "label"],
          properties: {
            accountId: { type: "string" },
            kind: { type: "string", enum: ["person", "dev"] },
            authMethod: { type: "string", enum: ["session_cookie", "bearer", "nip98", "dev_local"] },
            label: { type: "string" },
            sessionId: { type: "string" },
            workosUserId: { type: "string" },
            email: { type: "string" },
            organizationId: { type: "string" },
            npub: { type: "string" },
            nostrPubkey: { type: "string" }
          }
        },
        GitHubConnectionSummary: {
          type: "object",
          required: ["connected", "needsReauth", "scopes", "missingScopes", "login", "accountIdentifier"],
          properties: {
            connected: { type: "boolean" },
            needsReauth: { type: "boolean" },
            scopes: { type: "array", items: { type: "string" } },
            missingScopes: { type: "array", items: { type: "string" } },
            login: { type: ["string", "null"] },
            accountIdentifier: { type: ["string", "null"] }
          }
        },
        AuthMeCreditsSummary: {
          type: "object",
          required: [
            "balanceUsdMicros",
            "starterClaimed",
            "starterClaimsUsed",
            "starterClaimsCap",
            "starterCapReached",
            "nearestExpiryMs",
            "claimRequired"
          ],
          properties: {
            balanceUsdMicros: { type: "integer" },
            starterClaimed: { type: "boolean" },
            starterClaimsUsed: { type: "integer" },
            starterClaimsCap: { type: "integer" },
            starterCapReached: { type: "boolean" },
            nearestExpiryMs: { type: ["integer", "null"] },
            claimRequired: { type: "boolean" }
          }
        },
        AuthMeResponse: {
          type: "object",
          required: [
            "authenticated",
            "signedIn",
            "isAdmin",
            "mode",
            "workosEnabled",
            "principal",
            "github",
            "credits"
          ],
          properties: {
            authenticated: { type: "boolean" },
            signedIn: { type: "boolean" },
            isAdmin: { type: "boolean" },
            mode: { type: "string", enum: ["dev", "required"] },
            workosEnabled: { type: "boolean" },
            principal: {
              oneOf: [{ $ref: "#/components/schemas/AuthPrincipal" }, { type: "null" }]
            },
            github: { $ref: "#/components/schemas/GitHubConnectionSummary" },
            credits: {
              oneOf: [{ $ref: "#/components/schemas/AuthMeCreditsSummary" }, { type: "null" }]
            }
          }
        },
        RefreshTokenRequest: {
          type: "object",
          required: ["refresh_token"],
          properties: {
            refresh_token: { type: "string", minLength: 1 }
          }
        },
        TokenRefreshResponse: {
          type: "object",
          required: ["ok", "account", "access_token", "refresh_token", "expires_in"],
          properties: {
            ok: { type: "boolean" },
            account: { type: "string" },
            access_token: { type: "string" },
            refresh_token: { type: "string" },
            expires_in: { type: "integer" }
          }
        },
        RevokeTokenRequest: {
          type: "object",
          required: ["token"],
          properties: {
            token: { type: "string", minLength: 1 },
            token_type_hint: { type: "string", enum: ["access_token", "refresh_token"] }
          }
        },
        MagicStartRequest: {
          type: "object",
          required: ["email"],
          properties: {
            email: { type: "string", format: "email" },
            client: { type: "string" }
          }
        },
        MagicStartResponse: {
          type: "object",
          required: ["ok", "state", "expires_in", "tries"],
          properties: {
            ok: { type: "boolean" },
            state: { type: "string" },
            expires_in: { type: "integer" },
            tries: { type: "integer" },
            pending: { type: "string" }
          }
        },
        MagicVerifyRequest: {
          type: "object",
          required: ["code"],
          properties: {
            email: { type: "string", format: "email" },
            pending: { type: "string" },
            code: { type: "string", minLength: 6, maxLength: 6 },
            next: { type: "string" },
            client: { type: "string" }
          }
        },
        WorkOSExchangeRequest: {
          type: "object",
          required: ["code"],
          properties: {
            code: { type: "string", minLength: 1 },
            code_verifier: { type: "string" },
            redirect_uri: { type: "string", format: "uri" },
            client: { type: "string" }
          }
        },
        TokenExchangeResponse: {
          type: "object",
          required: ["ok", "account", "access_token", "refresh_token", "expires_in", "user"],
          properties: {
            ok: { type: "boolean" },
            next: { type: "string" },
            account: { type: "string" },
            access_token: { type: "string" },
            refresh_token: { type: "string" },
            expires_in: { type: "integer" },
            credits_claim_required: { type: "boolean" },
            usd_credits_micros: { type: "integer" },
            user: {
              type: "object",
              required: ["id", "email", "label"],
              properties: {
                id: { type: "string" },
                email: { type: "string" },
                label: { type: "string" }
              }
            }
          }
        },
        ConversationSummary: {
          type: "object",
          required: [
            "id",
            "account",
            "revision",
            "title",
            "sourceDevice",
            "workspace",
            "pinned",
            "archived",
            "lastEventId",
            "createdAtMs",
            "updatedAtMs"
          ],
          properties: {
            id: { type: "string" },
            account: { type: "string" },
            teamId: { type: "string" },
            projectId: { type: "string" },
            isShared: { type: "boolean" },
            executionTarget: { type: "string", enum: ["cloud", "desktop"] },
            desktopHostId: { type: "string" },
            branchName: { type: "string" },
            revision: { type: "integer" },
            title: { type: "string" },
            sourceDevice: { type: "string" },
            workspace: { type: "string" },
            pinned: { type: "boolean" },
            archived: { type: "boolean" },
            archivedAtMs: { type: "integer" },
            settledAtMs: { type: "integer" },
            snoozedUntilMs: { type: "integer" },
            autoSettleOptOut: { type: "boolean" },
            forkedFromConversationId: { type: "string" },
            forkedAtTurnId: { type: "string" },
            lastReadAtMs: { type: "integer" },
            unread: { type: "boolean" },
            parentSessionId: { type: "string" },
            isSideChat: { type: "boolean" },
            lastEventId: { type: "integer" },
            activeTurnId: { type: "string" },
            running: { type: "boolean" },
            createdAtMs: { type: "integer" },
            updatedAtMs: { type: "integer" }
          }
        },
        ConversationListResponse: {
          type: "object",
          required: ["schema", "conversations"],
          properties: {
            schema: { type: "string" },
            conversations: {
              type: "array",
              items: { $ref: "#/components/schemas/ConversationSummary" }
            }
          }
        },
        ConversationDetailResponse: {
          type: "object",
          required: ["schema", "conversation"],
          properties: {
            schema: { type: "string" },
            conversation: { $ref: "#/components/schemas/ConversationSummary" }
          }
        },
        UsageSummaryResponse: {
          type: "object",
          required: [
            "updatedAtMs",
            "source",
            "todayTokens",
            "todayInputTokens",
            "todayOutputTokens",
            "todayCachedTokens",
            "todayUsdMicros",
            "monthUsdMicros",
            "usdCreditsMicros",
            "creditsExpiresAtMs",
            "starterClaimed",
            "starterCapReached",
            "activeRuns",
            "activeSessionContextPct",
            "providers"
          ],
          properties: {
            updatedAtMs: { type: "integer" },
            source: { type: "string" },
            todayTokens: { type: "integer" },
            todayInputTokens: { type: "integer" },
            todayOutputTokens: { type: "integer" },
            todayCachedTokens: { type: "integer" },
            todayUsdMicros: { type: "integer" },
            monthUsdMicros: { type: "integer" },
            usdCreditsMicros: { type: "integer" },
            creditsExpiresAtMs: { type: ["integer", "null"] },
            starterClaimed: { type: "boolean" },
            starterCapReached: { type: "boolean" },
            activeRuns: { type: "integer" },
            activeSessionContextPct: { type: "number" },
            providers: { type: "array", items: { type: "object" } }
          }
        },
        CreditsStatusResponse: {
          type: "object",
          required: ["balanceUsdMicros", "starterClaimed", "starterCapReached"],
          properties: {
            balanceUsdMicros: { type: "integer" },
            starterClaimed: { type: "boolean" },
            starterClaimsUsed: { type: "integer" },
            starterClaimsCap: { type: "integer" },
            starterCapReached: { type: "boolean" },
            nearestExpiryMs: { type: ["integer", "null"] }
          }
        },
        CreditsClaimResponse: {
          type: "object",
          required: ["ok", "status"],
          properties: {
            ok: { type: "boolean" },
            alreadyClaimedBySelf: { type: "boolean" },
            status: { $ref: "#/components/schemas/CreditsStatusResponse" }
          }
        },
        CreditsLedgerResponse: {
          type: "object",
          required: ["accountId", "balanceUsdMicros", "entries", "hasMore"],
          properties: {
            accountId: { type: "string" },
            balanceUsdMicros: { type: "integer" },
            nearestExpiryMs: { type: ["integer", "null"] },
            entries: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: true
              }
            },
            hasMore: { type: "boolean" },
            nextBeforeMs: { type: ["integer", "null"] }
          }
        },
        WorkspaceTreeResponse: {
          type: "object",
          required: ["entries"],
          properties: {
            root: { type: "string" },
            path: { type: "string" },
            entries: {
              type: "array",
              items: {
                type: "object",
                required: ["name", "path", "kind"],
                properties: {
                  name: { type: "string" },
                  path: { type: "string" },
                  kind: { type: "string", enum: ["file", "directory"] },
                  size: { type: "integer" }
                }
              }
            }
          }
        },
        BriefingsListResponse: {
          type: "object",
          required: ["items"],
          properties: {
            items: { type: "array", items: { type: "object" } },
            subscriptions: { type: "array", items: { type: "object" } },
            mutedTopics: { type: "array", items: { type: "string" } }
          }
        },
        CreateConversationRequest: {
          type: "object",
          properties: {
            title: { type: "string" },
            model: { type: "string" },
            projectId: { type: "string" }
          }
        },
        StartTurnRequest: {
          type: "object",
          required: ["prompt"],
          properties: {
            prompt: { type: "string", minLength: 1 },
            model: { type: "string" },
            effort: { type: "string", enum: ["low", "medium", "high"] },
            mode: { type: "string", enum: ["auto", "plan", "full"] }
          }
        },
        AsyncTurnJobResponse: {
          type: "object",
          required: ["jobId", "status", "statusUrl"],
          properties: {
            jobId: { type: "string", description: "Unique durable identifier for the queued turn job." },
            conversationId: { type: "string" },
            status: { type: "string", enum: ["queued", "running", "completed", "failed", "cancelled"] },
            statusUrl: { type: "string", format: "uri", description: "Polling endpoint for turn progress and events." },
            streamUrl: { type: "string", format: "uri", description: "SSE endpoint for live turn streaming." }
          }
        },
        ConversationEventsResponse: {
          type: "object",
          required: ["events"],
          properties: {
            events: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  id: { type: "integer" },
                  kind: { type: "string" },
                  createdAt: { type: "integer" }
                }
              }
            }
          }
        },
        ProjectSummary: {
          type: "object",
          required: ["id", "name"],
          properties: {
            id: { type: "string" },
            name: { type: "string" },
            description: { type: "string" },
            goal: { type: "string" },
            teamId: { type: ["string", "null"] }
          }
        },
        ProjectsListResponse: {
          type: "object",
          required: ["projects"],
          properties: {
            projects: {
              type: "array",
              items: { $ref: "#/components/schemas/ProjectSummary" }
            }
          }
        },
        CreateProjectRequest: {
          type: "object",
          required: ["name"],
          properties: {
            name: { type: "string", minLength: 1 },
            description: { type: "string" },
            goal: { type: "string" },
            teamId: { type: ["string", "null"] }
          }
        },
        DesktopHostsResponse: {
          type: "object",
          required: ["hosts"],
          properties: {
            hosts: {
              type: "array",
              items: {
                type: "object",
                required: ["hostId", "hostname"],
                properties: {
                  hostId: { type: "string" },
                  hostname: { type: "string" },
                  online: { type: "boolean" }
                }
              }
            }
          }
        },
        MemoryFactsResponse: {
          type: "object",
          required: ["facts"],
          properties: {
            facts: {
              type: "array",
              items: {
                type: "object",
                required: ["key", "text"],
                properties: {
                  key: { type: "string" },
                  text: { type: "string" },
                  seq: { type: "integer" }
                }
              }
            }
          }
        },
        NlWebAskRequest: {
          type: "object",
          required: ["query"],
          properties: {
            query: {
              type: "object",
              required: ["text"],
              properties: {
                text: { type: "string", minLength: 1 },
                site: { type: "string" }
              }
            },
            prefer: {
              type: "object",
              properties: {
                streaming: { type: "boolean", default: false }
              }
            }
          }
        },
        NlWebAskResponse: {
          type: "object",
          required: ["_meta", "results"],
          properties: {
            _meta: {
              type: "object",
              required: ["response_type", "version"],
              properties: {
                response_type: { type: "string", enum: ["answer", "failure"] },
                response_format: { type: "string" },
                version: { type: "string", example: "0.55" }
              }
            },
            results: {
              type: "array",
              items: {
                type: "object",
                required: ["@type", "name"],
                properties: {
                  "@type": { type: "string" },
                  name: { type: "string" },
                  description: { type: "string" },
                  url: { type: "string", format: "uri" }
                }
              }
            }
          }
        }
      }
    }
  }
}

export const buildSchemaMapXml = (origin: string): string => {
  const o = clean(origin)
  return `<?xml version="1.0" encoding="UTF-8"?>
<schemamap xmlns="https://nlweb.ai/ns/schemamap/0.1">
  <feed>
    <loc>${escapeHtml(o)}/feeds/pages.jsonl</loc>
    <format>jsonl</format>
    <lastmod>${LAST_UPDATED}</lastmod>
  </feed>
</schemamap>
`
}

export const buildPagesFeedJsonl = (origin: string): string => {
  const o = clean(origin)
  const records: Array<Record<string, unknown>> = [
    {
      "@context": "https://schema.org",
      "@type": "SoftwareApplication",
      name: "OpenAgents",
      url: `${o}/`,
      description:
        "One agent workspace for web, mobile & desktop with cloud sandboxes, multi-repo Projects v2, desktop host delegation, and an MCP 2026-07-28 control plane.",
      applicationCategory: "DeveloperApplication",
      operatingSystem: "Web, macOS, Linux, iOS",
      softwareVersion: "1.0.0"
    },
    ...PUBLIC_PAGES.map((p) => ({
      "@context": "https://schema.org",
      "@type": p.schemaType,
      name: p.title,
      description: p.description,
      url: `${o}${p.path}`,
      dateModified: LAST_UPDATED,
      keywords: p.keywords.join(", ")
    }))
  ]
  return records.map((r) => JSON.stringify(r)).join("\n") + "\n"
}

export interface NlWebResultItem {
  readonly "@type": string
  readonly name: string
  readonly description?: string | undefined
  readonly text?: string | undefined
  readonly url?: string | undefined
  readonly grounding?: { readonly source_urls: ReadonlyArray<string> } | undefined
}

export const searchNlWebAsk = (
  origin: string,
  queryText: string
): {
  readonly _meta: {
    readonly response_type: "answer"
    readonly response_format: "conversational_search"
    readonly version: "0.55"
  }
  readonly results: ReadonlyArray<NlWebResultItem>
} => {
  const o = clean(origin)
  const terms = queryText
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2)

  const candidates = [
    {
      "@type": "SoftwareApplication",
      name: "OpenAgents Workspace (v1.0.0)",
      description:
        "One agent workspace for web, mobile & desktop launching Monday, November 30, 2026 at 1:00 PM CT. Includes isolated cloud sandboxes, multi-repo Projects v2, desktop workstation delegation, and an MCP 2026-07-28 control plane.",
      url: `${o}/`,
      haystack:
        "openagents workspace web mobile desktop launch v1.0.0 november 30 sandbox agent coding projects mcp"
    },
    ...PUBLIC_PAGES.map((p) => ({
      "@type": p.schemaType,
      name: p.title,
      description: p.description,
      url: `${o}${p.path}`,
      haystack: `${p.title} ${p.description} ${p.keywords.join(" ")} ${p.path}`.toLowerCase()
    })),
    {
      "@type": "WebAPI",
      name: "OpenAgents Control Plane MCP & Progressive Gateway",
      description:
        "Authenticated Streamable HTTP MCP 2026-07-28 endpoints at /mcp and /mcp/gateway with OAuth 2.1, RFC 9728 metadata, and scopes mcp:read, mcp:write, mcp:desktop.",
      url: `${o}/docs/mcp`,
      haystack: "mcp model context protocol oauth rfc 9728 8414 gateway tools streamable http server card"
    }
  ]

  const scored = candidates
    .map((c) => {
      let score = 0
      for (const t of terms) {
        if (c.haystack.includes(t)) score += 2
        if (c.name.toLowerCase().includes(t)) score += 3
      }
      return { item: c, score }
    })
    .sort((a, b) => b.score - a.score)

  const top = (scored.some((s) => s.score > 0) ? scored.filter((s) => s.score > 0) : scored)
    .slice(0, 4)
    .map(({ item }): NlWebResultItem => ({
      "@type": item["@type"],
      name: item.name,
      description: item.description,
      url: item.url,
      grounding: { source_urls: [item.url] }
    }))

  const summary: NlWebResultItem = {
    "@type": "SearchSummary",
    name: "OpenAgents Answer Summary",
    text:
      top.length > 0
        ? `Found ${top.length} official OpenAgents resource(s) matching "${queryText.trim()}". Start with ${top[0]!.name} (${top[0]!.url}).`
        : `Explore OpenAgents documentation at ${o}/docs and machine-readable index at ${o}/llms.txt.`
  }

  return {
    _meta: {
      response_type: "answer",
      response_format: "conversational_search",
      version: "0.55"
    },
    results: [summary, ...top]
  }
}

export const buildMarkdownNotFound = (origin: string, pathname: string): string => {
  const o = clean(origin)
  return withFrontmatter(
    {
      title: "404 Not Found — OpenAgents",
      description: `The requested path ${pathname} does not exist on OpenAgents.`,
      canonical: `${o}${pathname}`
    },
    `# 404 Not Found

The requested resource \`${pathname}\` was not found on OpenAgents (\`${o}\`).

## Where to go next

- [OpenAgents Home](${o}/) ([Markdown](${o}/index.md))
- [Documentation](${o}/docs) ([Markdown](${o}/docs.md))
- [MCP 2026-07-28 Reference](${o}/docs/mcp)
- [Control Plane REST API](${o}/docs/api) & [OpenAPI 3.1](${o}/openapi.json)
- [llms.txt](${o}/llms.txt)
- [XML Sitemap](${o}/sitemap.xml)`
  )
}
