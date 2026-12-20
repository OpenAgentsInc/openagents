---
path: /docs/mcp
mdPath: /docs/mcp.md
title: OpenAgents MCP Reference
navLabel: MCP Reference
group: Platform
order: 60
description: "Streamable HTTP MCP 2026-07-28, Progressive Gateway, and OAuth 2.1 discovery."
schemaType: TechArticle
keywords: mcp, model context protocol, oauth, scopes, gateway, tools, streamable http
---
# OpenAgents MCP Reference

Streamable HTTP MCP `2026-07-28` endpoints on `{{origin}}`, plus the standalone `oa-mcp` Progressive Gateway CLI.

## Endpoints

- **Control Plane** — `POST {{origin}}/mcp` (OAuth 2.1) — [{{origin}}/mcp/server-card]({{origin}}/mcp/server-card)
- **Gateway** — `POST {{origin}}/mcp/gateway` (OAuth 2.1) — [{{origin}}/mcp/gateway/server-card]({{origin}}/mcp/gateway/server-card)
- **Upstream Plugin Relay** — `POST /mcp/up/{plugin}` (authenticated; guarded JSON-RPC framing, multi-account `X-OpenAgents-Plugin-Account` vault selection, and grant-bounded `x402` clearing)
- **Local Desktop MCP** — `POST http://127.0.0.1:<port>/mcp/openagents` (discovered via `~/.openagents/desktop-control.json`)

## OAuth 2.1 discovery

Unauthenticated calls return `401` with `WWW-Authenticate` pointing to RFC 9728 metadata:

```sh
curl -i -X POST {{origin}}/mcp \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2026-07-28","capabilities":{},"clientInfo":{"name":"agent","version":"1.0"}}}'
```

- Protected Resource (RFC 9728): [`/.well-known/oauth-protected-resource/mcp`]({{origin}}/.well-known/oauth-protected-resource/mcp)
- Authorization Server (RFC 8414): [`/.well-known/oauth-authorization-server`]({{origin}}/.well-known/oauth-authorization-server)
- Client Metadata: [`/.well-known/oauth-client.json`]({{origin}}/.well-known/oauth-client.json)
- Auth guide: [`/auth.md`]({{origin}}/auth.md)

## Scopes

- `mcp:read` — Read chats, projects, hosts, memory, connector schemas.
- `mcp:write` — Send messages, manage projects, edit memory, run connector tools.
- `mcp:desktop` — Run `desktop_exec` and revoke workstation grants.

## Tools

### Control Plane

`POST {{origin}}/mcp` — typed tools for conversations, desktop hosts, projects, memory ledger, connectors, Team Docs, and `io.modelcontextprotocol/tasks`.

### Progressive Gateway

`POST {{origin}}/mcp/gateway` — exposes `skills`, `search`, `describe`, `call`, and `execute` across mounted connectors.

## Custom remote MCP connectors

The built-in connector catalog (`CONNECTOR_CATALOG`) covers a curated set of general-purpose developer and workspace platforms. Any external Streamable HTTP MCP server can be mounted per project via the `custom-mcp` connector without a built-in catalog entry:

- **URL policy:** `https://` is required for remote hosts (`http://localhost`, `127.0.0.1`, and `::1` are allowed for local development; embedded credentials and URL fragments are rejected).
- **Auth modes:** Supports OAuth 2.1 (`oauth`), bearer token (`bearer`), and zero-auth public endpoints (`none`).

## Example

```sh
curl -sS -X POST {{origin}}/mcp \
  -H "Authorization: Bearer $OPENAGENTS_TOKEN" \
  -H "Content-Type: application/json" \
  -H "MCP-Protocol-Version: 2026-07-28" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

{{generated:mcp_tools}}
