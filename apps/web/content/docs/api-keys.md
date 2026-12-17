---
path: /docs/api-keys
mdPath: /docs/api-keys.md
title: API Keys & Credits
navLabel: API Keys & Credits
group: Platform
order: 70
description: "Create and revoke scoped API keys, configure credit balances, and enforce per-project spending budgets."
schemaType: TechArticle
keywords: api keys, credits, billing, usd, budgets, scopes, revoke
---
# API Keys & Credits

Manage scoped credentials and pay-as-you-go credits for hosted inference, cloud sandboxes, and team workspaces.

## Key scopes

Create separate keys for local development, CI pipelines, and production services so each key can be rotated independently:

- **Inference only** — Access to `/api/v1/chat/completions` and `/api/v1/models` with zero access to workspace files or desktop hosts.
- **Workspace read/write** — Conversations, projects, memory ledger, and cloud sandboxes.
- **Admin** — Key creation, team membership, and daily project budget caps.

## Credit metering

Hosted inference and cloud sandboxes draw from your prepaid credit balance. Every completion response includes exact token counts (including thinking tokens) and spend so you can reconcile usage per model and tag.

- Set optional daily USD caps per project or per key to prevent runaway loops.
- Top up credits any time from [{{origin}}/settings]({{origin}}/settings) or review plan tiers on [{{origin}}/pricing]({{origin}}/pricing).

## Revoking a key

Revoking a key takes effect immediately across all edge regions and returns `401` with an RFC 9457 Problem Details payload on subsequent calls.
