# OpenAgents Documentation Architecture & Audits

Canonical home for audits, policies, and engineering plans governing OpenAgents' public developer documentation (`https://openagents.com/docs`), agent discovery surfaces (`/AGENTS.md`, `/agents/*.md`, `/llms.txt`, `/openapi.json`, `/mcp/server-card`, `/ask`), and automated drift-prevention gates.

> **Path disambiguation:**
> - **`docs/documentation/`** *(this directory)* — Audits and architecture for OpenAgents' public developer documentation pipeline (`/docs` on `openagents.com`) and how it stays current with CLI and backend changes.
> - **`docs/docs/`** — Specification for the in-app **Team Docs** collaborative editor feature (`/teams/:teamId/docs`).
> - **`docs/books/`** — Coax specification books (`coder`, `bitcoin`, `nostr`, `claude-code`), verified by `scripts/check-books.sh --check`.

## Documents

| Document | Contents |
| --- | --- |
| **[2026-12-13-docs-audit.md](2026-12-13-docs-audit.md)** | End-to-end audit of how `/docs` is authored, rendered, and deployed today; exact drift inventory (phantom packages, non-existent routes, broken CLI commands/flags, 22 vs 251+ OpenAPI routes, 9 vs 132 MCP tools, 0 vs 315 Action Bus actions, 1 vs 8 CLIs, stale `docs.openagents.com` links); public vs internal docs taxonomy; and the permanent 4-layer zero-drift architecture + 4-wave rollout plan |

## Current Production `/docs` Pipeline (Quick File Map)

- Public `/docs` page registry (11 pages): [apps/web/src/server/docsPages.ts](../../apps/web/src/server/docsPages.ts)
- SSR Darklit HTML + Markdown renderer: [apps/web/src/server/PublicPageHtml.ts](../../apps/web/src/server/PublicPageHtml.ts)
- Discovery, OpenAPI, MCP cards, `llms.txt`, NLWeb `/ask`: [apps/web/src/server/AgentReadyData.ts](../../apps/web/src/server/AgentReadyData.ts)
- Route registration & `Accept: text/markdown` negotiation: [apps/web/src/server/AgentReadyRoutes.ts](../../apps/web/src/server/AgentReadyRoutes.ts)
- `/AGENTS.md` router & 7 `/agents/*.md` playbooks: [apps/web/src/server/AgentOnboardingDocs.ts](../../apps/web/src/server/AgentOnboardingDocs.ts)
- Existing partial drift test (`/AGENTS.md` only): [apps/web/src/tests/AgentDocsContract.test.ts](../../apps/web/src/tests/AgentDocsContract.test.ts)
- Existing `@effect/doctest` config (1 file only): [vitest.docs.ts](../../vitest.docs.ts)
- Hosted Vercel wrapper: `OpenAgentsInc/openagents.com` (`scripts/build-vercel.mjs`, pinning this repo at `vendor/openagents`)
