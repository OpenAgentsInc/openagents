---
path: /docs/connectors
mdPath: /docs/connectors.md
title: Connectors & Custom OpenAPI
navLabel: Connectors & OpenAPI
group: Platform
order: 65
description: "Mount Personal, Team, and Project OAuth, PAT, and Custom OpenAPI connectors with declarative credential placements, AST code-mode, and inline approval resume."
schemaType: TechArticle
keywords: connectors, openapi, oauth, pat, code-mode, approvals, elicitation, oa-mcp
---
# Connectors & Custom OpenAPI

Connect external REST APIs and remote MCP servers across **Personal**, **Team**, and **Project** scopes without ever exposing raw tokens to models or sandboxes.

## Scoped connector mounts

Manage connected OAuth providers, Personal Access Tokens (such as GitHub PATs), and Custom OpenAPI connectors from **Settings → Connectors** or via REST:

- `GET /api/connectors/openapi` — List persisted Custom OpenAPI connector summaries (non-secret).
- `POST /api/connectors/openapi` — Compile an OpenAPI spec into typed tools with declarative credential placements and encrypted credentials.
- `PATCH /api/connectors/openapi/{mountId}` — Update access mode, enabled flag, visibility, or display name.
- `DELETE /api/connectors/openapi/{mountId}` — Remove a connector and wipe its encrypted credentials.

## Progressive Gateway & AST code-mode

Mounted connectors are automatically searchable and executable through `POST {{origin}}/mcp/gateway` and the `oa-mcp` CLI:

```sh
oa-mcp search "issues" --limit 10 --json
oa-mcp describe control-plane/list_projects --json
```

## Resumable approvals & elicitations

Write tools can pause execution for human approval or structured elicitation. Resume paused requests inline in chat or from the terminal:

```sh
oa-mcp resume <REQUEST_ID> --approve --json
oa-mcp resume <REQUEST_ID> --deny --reason "Wait for staging verification" --json
```
