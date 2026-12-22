---
path: /docs/api
mdPath: /docs/api.md
title: OpenAgents REST API v1
navLabel: REST API v1
group: Platform
order: 50
description: "REST API v1 reference: versioning, RFC 9457 errors, IETF rate limits, pagination, and OpenAPI 3.1."
schemaType: WebAPI
keywords: api, rest, openapi, versioning, rate limits, errors, problem+json, v1
---
# OpenAgents REST API v1

Programmatic access to model inference, conversations, sync, traces (`/api/v1/*`), upstream plugin MCP relays (`/mcp/up/:plugin`), projects, teams, environments, hosts, and memory.

- OpenAPI 3.1: [`/openapi.json`]({{origin}}/openapi.json)
- API Catalog: [`/.well-known/api-catalog`]({{origin}}/.well-known/api-catalog)
- Auth guide: [`/auth.md`]({{origin}}/auth.md)

## Versioning

- Versioned under `/api/v1/` with `API-Version: {{apiVersion}}`.
- Breaking changes bump the major prefix; deprecated routes stay live 90 days (RFC 8594).

## Authentication

Pass a Bearer token from OAuth 2.1 or an API key:

```sh
curl -sS {{origin}}/api/v1/conversations \
  -H "Authorization: Bearer $OPENAGENTS_TOKEN"
```

Protected routes return `401` with `WWW-Authenticate` and `application/problem+json`.

## Rate limits

Responses carry IETF `RateLimit` headers:

```http
RateLimit-Policy: "default";q=120;w=60
RateLimit: "default";r=119;t=60
RateLimit-Limit: 120
RateLimit-Remaining: 119
RateLimit-Reset: 60
```

- `POST /api/auth/workos/magic/verify`: 10 / 600s per IP; 5 / 600s and 15 / 3600s per email
- `POST /api/auth/workos/magic/start`: 5 / 600s per IP and email
- `/api/auth/*`: 20 / 60s per IP
- `/ask`: 60 / 60s per IP
- `/api/*`: 120 / 60s per IP

Exceeding a bucket returns `429` with `Retry-After`.

## Errors (RFC 9457)

```json
{
  "type": "{{origin}}/docs/api#errors",
  "title": "API route not found",
  "status": 404,
  "code": "api_route_not_found",
  "detail": "The requested OpenAgents API route does not exist.",
  "instance": "{{origin}}/api/v1/unknown",
  "resolution": "Inspect {{origin}}/openapi.json or {{origin}}/.well-known/api-catalog.",
  "documentation_url": "{{origin}}/docs/api"
}
```

## Pagination and streaming

- **Pagination**: `limit` and `after_event_id` cursors (`cursor` on `/api/v1/explorer/transactions`).
- **Idempotency**: Client event IDs and `settlementAnchorKey` deduplicate retries.
- **Streaming**: SSE at `GET /api/v1/conversations/{id}/stream` and `GET /api/v1/explorer/stream`.

{{generated:api_groups}}
