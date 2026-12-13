# OpenAgents Public Documentation (`/docs`) & Zero-Drift Audit

**Date:** 2026-12-13  
**Audited commit:** `origin/main` @ `b4edfa155b` (`openagents`) + `origin/main` (`openagents.com`)  
**Scope:** How public documentation is authored, rendered, and deployed to `https://openagents.com/docs` (plus its companion machine-readable discovery endpoints), every verified drift defect on `main` today, what belongs on `/docs` vs internal `docs/`, and the permanent 4-layer architecture to guarantee documentation stays continuously synchronized with CLI, MCP, Action Bus, and backend changes.

---

## 1. Executive Summary

OpenAgents already has strong **agent-readiness primitives** (`Accept: text/markdown` content negotiation, `*.md` mirrors, RFC 8288 `Link` headers, `/AGENTS.md` + 7 `/agents/*.md` playbooks, `/llms.txt`, `/openapi.json`, `/mcp/server-card`, NLWeb `/ask`, `@effect/doctest`, and deterministic `--check` generators for standalone CLIs and `@openagentsinc/workspace-sdk`).

However, **public `/docs` itself is currently a hand-maintained island of TypeScript template literals with zero automated drift verification**, and it has fallen sharply behind the real CLI and backend surfaces:

| Surface | Documented on `/docs` / Discovery Today | Actual Shipped Surface on `origin/main` | Drift Gap |
| --- | --- | --- | --- |
| **Public `/docs` pages** | **11** hardcoded pages in `docsPages.ts` | **1,404** Markdown files in `docs/**/*.md` (internal specs/audits/plans) | No Markdown content pipeline; prose trapped in escaped TS strings |
| **REST API (`/openapi.json`)** | **22** hand-written paths in `AgentReadyData.ts` | **251** entries in `API_ROUTE_AUTH_POLICY` + **138** `path:` specs in `routeAuth.ts` across **63** route files | **>90% undocumented**; even `POST /api/v1/chat/completions` is missing from `/openapi.json` |
| **MCP Tools (`/mcp/server-card`)** | **9** hardcoded Control Plane tools | **132** `Tool.make(...)` definitions across **15+** MCP control-plane modules | **93% undocumented** on `/mcp/server-card` and `/docs/mcp` |
| **Workspace Action Bus** | **0** `/docs` pages | **315** typed `openagents.*` actions exported by `/api/v1/catalog/export` (`Generated/catalog.json`) | Entire programmable action bus & SDK invisible on `/docs` |
| **CLIs & Daemons** | **1** CLI (`oa-desktop`, 3 lines — 1 broken) | **8** CLIs/daemons (`openagents` 36 cmds, `oa-desktop`, `oa-pro`, `oa-mcp`, `oa-chats`, `openagents-mcp`, `openagents-host`, `oa:slack`) | **7 of 8 CLIs undocumented** on `/docs`; `oa-desktop chats` exits `2` |
| **Executable doctests (`pnpm doctest`)** | **1** internal file (`docs/effect-http-api-and-doctest.md`) | **0** `/docs` snippets tested; not in `pnpm verify` or `pre-push` | Code samples on `/docs` can break silently |
| **External legacy doc links** | **8+** links to `https://docs.openagents.com` ("Autopilot") | Flagged stale in `docs/audits/2026-11-20-openagents-com-live-surface-audit.md` | Actively sends developers & agents to a retired product site |

**Root cause:** Every reference surface (`/docs/*`, `/openapi.json`, `/mcp/server-card`, `/docs/llms.txt`) is hand-authored inside TypeScript files (`docsPages.ts` and `AgentReadyData.ts`), while the repo's existing zero-drift checks (`AgentDocsContract.test.ts`, `scripts/check-books.sh`, `vitest.docs.ts`, `check:standalone`, `check:sdk`) either cover only `/AGENTS.md`, cover only Coax books, or are unwired from `/docs`.

---

## 2. How Documentation Works Today (End-to-End Architecture)

### 2.1 Disambiguating the Five "Docs" Systems

Before fixing the pipeline, keep the repo's five separate documentation surfaces distinct:

1. **Public Developer Docs (`https://openagents.com/docs`)** — Served dynamically by the Effect HTTP server in `apps/web/src/server/AgentReadyRoutes.ts`, sourced from `apps/web/src/server/docsPages.ts`. **This is the primary subject of this audit.**
2. **Agent Onboarding & Discovery (`/AGENTS.md`, `/agents/*.md`, `/llms.txt`, `/openapi.json`, `/mcp/server-card`, `/auth.md`, `/import.md`, `/ask`)** — Served by `AgentReadyRoutes.ts` from `AgentOnboardingDocs.ts`, `agentImportSkillDoc.ts`, and `AgentReadyData.ts`.
3. **Internal Engineering Repository Docs (`docs/**/*.md`, 1,404 files across 82 directories)** — Architecture specs, audits (`docs/audits/`), plans (`docs/plans/`), runbooks, research, and postmortems. Never exposed on `/docs` today.
4. **Coax Specification Books (`docs/books/{coder,bitcoin,nostr,claude-code}`)** — Verified on every `pre-push` and `scripts/check.sh` via `scripts/check-books.sh --check` (`scripts/check-book.py` + `scripts/book_routes.py`).
5. **Team Docs Product Feature (`/teams/:teamId/docs`, spec in `docs/docs/`)** — In-app collaborative ProseMirror document editor for OpenAgents teams (unrelated to public `/docs`).

*(Plus a sixth legacy artifact: **`https://docs.openagents.com`**, an old external Vercel "OpenAgents Autopilot" site that is no longer maintained in this repo yet is still linked from `AgentReadyData.ts`, `docsPages.ts`, and `apps/web/plugin.json`.)*

### 2.2 Live Serving & Deployment Pipeline

```mermaid
flowchart LR
    subgraph Core["OpenAgentsInc/openagents (apps/web/src/server/)"]
        DP["docsPages.ts<br/>11 hardcoded TS template strings"]
        AO["AgentOnboardingDocs.ts<br/>/AGENTS.md + 7 /agents/*.md"]
        ARD["AgentReadyData.ts (2,685 LOC)<br/>PUBLIC_PAGES, 22-path OpenAPI,<br/>9-tool MCP Card, llms.txt, /ask"]
        PPH["PublicPageHtml.ts<br/>Custom regex MD->HTML + Darklit shell"]
        ARR["AgentReadyRoutes.ts<br/>GET /docs*, *.md, Accept: text/markdown"]
    end

    subgraph Shell["OpenAgentsInc/openagents.com (Thin Vercel Wrapper)"]
        PIN["vendor/openagents (git pin)"]
        BV["scripts/build-vercel.mjs<br/>Vercel Build Output API v3"]
        FN[".vercel/output/functions/index.func<br/>Node 24 Effect HttpRouter Handler"]
    end

    DP --> ARD
    ARD --> PPH
    PPH --> ARR
    AO --> ARR
    ARR --> PIN
    PIN --> BV
    BV --> FN
    FN --> LIVE["https://openagents.com/docs<br/>+ /docs/*.md + /openapi.json + /llms.txt"]
```

Key mechanics verified in source:
- **Zero separate docs site build:** `openagents.com/vercel.json` runs `pnpm build:vercel` (`scripts/build-vercel.mjs`), which copies `dist/client/` static assets and bundles `dist/server/index.js` (the Effect `HttpRouter` Web Handler from `vendor/openagents/apps/web`) into a single Node 24 Vercel function. Whatever `apps/web/src/server/` serves *is* `https://openagents.com/docs` once `openagents.com` bumps `vendor/openagents`.
- **Single-source HTML + Markdown mirroring (good pattern to keep):** In `AgentReadyRoutes.ts:735-780`, every entry in `PUBLIC_PAGES` automatically registers:
  - `GET <page.path>` returning Darklit SSR HTML (or Markdown when `Accept: text/markdown` has `q >= text/html`), with `Vary: Accept` and RFC 8288 `Link` headers.
  - `GET <page.mdPath>` returning raw Markdown with YAML frontmatter.
  - Inclusion in `/sitemap.xml`, `/schemamap.xml`, `/feeds/pages.jsonl`, and NLWeb `POST /ask`.
- **Client router bypass:** `apps/web/src/client/entry.client.ts:61-63` intentionally hands `/docs`, `/docs.md`, and `/docs/*` off as native full-page navigations to the SSR handler.
- **Current `/docs` page inventory (`DOCS_PAGES`, 11 pages across 4 sidebar groups):**
  1. *Get started*: `/docs` (Overview), `/docs/quickstart`
  2. *Models*: `/docs/models/psionic-qwen-4`, `/docs/models/confidential-cloud`
  3. *Platform*: `/docs/api`, `/docs/mcp`, `/docs/api-keys`
  4. *Clients*: `/docs/desktop`, `/docs/sandboxes`
  5. *For agents*: `/docs/agents`, `/docs/agents/agents-md`

---

## 3. Verified Live Drift & Broken-Docs Inventory

Every defect below was verified directly against `origin/main` (`b4edfa155b`).

### P0 — Factually Broken / Misleading on Live `/docs` Today

| ID | Location | What `/docs` Currently Says | Ground Truth in Codebase |
| --- | --- | --- | --- |
| **DOC-01** | `docsPages.ts:86-87` (`/docs`) | `npm install @openagentsinc/ai-sdk-sandbox-openagents` and `npx @openagentsinc/product-spec --help` | **Phantom packages.** Neither package exists anywhere in this monorepo (`packages/` contains `agent`, `effect-3d`, `effect-acp`, `shared`, `ui`, `voice`, `wallet`, `workspace-sdk`, `worlds`). Real programmable SDK is `@openagentsinc/workspace-sdk` (`packages/workspace-sdk/`). |
| **DOC-02** | `docsPages.ts:344` (`/docs/models/confidential-cloud`) | `curl -sS https://openagents.com/api/v1/attestation?model=confidential/psionic-qwen4 \| jq .` | **Non-existent route.** No `/api/v1/attestation` route exists anywhere in `apps/web/src/server/routes/`. Calling it returns HTTP `404 api_route_not_found`. |
| **DOC-03** | `docsPages.ts:513` (`/docs/api-keys`) | References `/api/v1/models` alongside `/api/v1/chat/completions` | **Wrong path.** The mounted models endpoint is `GET /v1/models` and `GET /v1/models/:id` (`apps/web/src/server/routes/platformV1CoreRoutes.ts:49-50`), not `/api/v1/models`. |
| **DOC-04** | `docsPages.ts:564` (`/docs/desktop`) | `oa-desktop chats` | **Broken command (exit code `2`).** `parseChatsArgs` (`apps/web/src/standalone/oa-desktop/subcommands.ts:101-108`) requires a verb: `list`, `search <query>`, or `read <chatId>`. Bare `oa-desktop chats` errors with `Unknown chats action "". Expected: list, search, or read.` |
| **DOC-05** | `docsPages.ts:309-312` (`/docs/models/psionic-qwen-4`) | `psionic-qwen4-serve --model psionic-qwen4-35b-a3b --port 8080 --context 262144` | **Wrong flag & wrong argument type.** Actual binary accepts `--ctx-size` (not `--context`, see `apps/desktop/src/main/psionic/qwen4-server-args.ts:435`), and `--model` expects a local GGUF file path plus optional `--kernels` path (`apps/daemon/host-infer.coax:910-960`). |
| **DOC-06** | `AgentReadyData.ts:13,344,389,466,705,781,1013`; `docsPages.ts:110,445,451`; `apps/web/plugin.json:20` | Links `https://docs.openagents.com` as "Knowledge base", "Autopilot Desktop & CLI Docs Index", and "Public Docs MCP (`POST https://docs.openagents.com/mcp`)" | **Retired product leak.** `docs/audits/2026-11-20-openagents-com-live-surface-audit.md:316` already audited `docs.openagents.com` as `"Vercel, 'OpenAgents Autopilot' docs \| Stale product"`. OpenAgents Autopilot is retired; public docs live on `openagents.com/docs`. |
| **DOC-07** | `AgentReadyData.ts:541,651,672,747` | Sets `repository.url` / `provenance.repository` in `/mcp/server-card`, `/server.json`, `/.well-known/ard.json`, and `/.well-known/ai-catalog.json` to `https://github.com/OpenAgentsInc/openagents.com` | **Wrong repo.** `openagents.com` is the private deployment shell; the canonical Apache-2.0 source repository is `https://github.com/OpenAgentsInc/openagents`. |

### P1 — Major Structural Coverage & Synchronization Gaps

#### DOC-08: OpenAPI 3.1 (`/openapi.json`) Covers Only 22 of 251+ Backend Routes
- `buildOpenApiSpec()` in `AgentReadyData.ts:1050-2540` is ~1,500 lines of hand-written JSON defining **22** paths (`/api/health`, 7 `/api/auth/*`, 5 `/api/v1/conversations*`, `/api/v1/usage/summary`, `/api/credits/status`, `/api/v1/credits/ledger`, `/api/workspace/tree`, `/api/briefings`, `/api/sessions/{id}/turn`, `/api/projects`, `/api/desktop/hosts`, `/api/memory/facts`, `/ask`).
- Meanwhile `apps/web/src/server/routes/` contains **63** route modules with **251** entries in `API_ROUTE_AUTH_POLICY` and **138** `DeclaredRouteSpec` `path:` declarations in `routeAuth.ts`.
- **Glaring omissions from `/openapi.json`:**
  - `POST /api/v1/chat/completions`, `POST /api/v1/inference`, `POST /api/mesh/v1/chat/completions`, `POST /api/v1/completions` (`inferenceRoutes.ts`) — **the primary endpoint shown in Quickstart is missing from `/openapi.json`!**
  - Platform v1 inference & batch APIs: `POST /v1/chat/completions`, `POST /v1/messages`, `POST /v1/responses`, `GET /v1/models`, `GET /v1/models/:id`, `/v1/messages/batches*`, `/v1/responses/batches*` (`platformV1CoreRoutes.ts` & `platformV1ManagedRoutes.ts`).
  - Workspace Action Bus: `POST /api/v1/invoke` and `GET /api/v1/catalog/export` (`actionInvokeRoutes.ts` — 315 typed actions).
  - Connectors & Custom OpenAPI Connectors: `/api/connectors/openapi*`, `/api/connectors/*` (`openApiConnectorRoutes.ts`, `scopedConnectorsRoutes.ts`).
  - Team Docs REST API: `/api/teams/:id/docs*` (`teamDocsRoutes.ts`).
  - Projects Automations & Substrate: `/api/projects/:projectId/substrate-overview`, schedules, workflows, functions, databases, websites (`projectAutomationRoutes.ts`, `autonomousSubstrateRoutes.ts`, `workflowRoutes.ts`).
  - Sync Promote, Device Auth, Usage thinking-token metering, Mesh/Pylon/Earn routes.

#### DOC-09: MCP Server Card (`/mcp/server-card`) Lists 9 Hardcoded Tools Out of 132
- `buildMcpServerCard()` (`AgentReadyData.ts:592-629`) hardcodes **9** Control Plane tools (`list_conversations`, `create_conversation`, `send_message`, `get_conversation`, `steer_or_stop`, `list_desktop_hosts`, `desktop_exec`, `list_projects`, `list_memory_facts`).
- `apps/web/src/mcp/` actually registers **132** `Tool.make(...)` tools across `ControlPlaneServer.ts`, `ActionBusControlPlane.ts`, `BriefingsControlPlane.ts`, `BrowserControlPlane.ts`, `CapabilitiesControlPlane.ts`, `DocsControlPlane.ts`, `InteractionsControlPlane.ts`, `PersonalConnectorsControlPlane.ts`, `PreviewControlPlane.ts`, `ProPrimitivesControlPlane.ts`, `ProjectsControlPlane.ts`, `RuntimesControlPlane.ts`, `ScopedConnectorsControlPlane.ts`, `TracesControlPlane.ts`, and `WebControlPlane.ts`.
- `/docs/mcp` mentions neither the 132 tools nor the `oa-mcp` CLI (including `oa-mcp resume` for approval/elicitation flows shipped in `#14684`, or Custom OpenAPI connectors shipped in `#14676`/`#14681`).

#### DOC-10: CLI Sprawl & Near-Zero CLI Documentation on `/docs`
The codebase currently ships **8** distinct CLIs/daemons, only 1 of which is even mentioned on `/docs`:

| CLI / Daemon | Source | Distribution / Build | Command Surface | Documented on `/docs`? |
| --- | --- | --- | --- | --- |
| **`openagents`** | `apps/cli/main.coax` (Coax native binary) | `apps/cli/build.sh` → `apps/cli/build/openagents` | **36 top-level commands** (`login`, `logout`, `whoami`, `account`, `access`, `referral`, `agent`, `chat`, `projects`, `project`, `environments`, `tasks`, `sync`, `traces`, `vault`, `wallet`, `nostr`, `pylon`, `earn`, `models`, `module`, `executor`, `transcribe`, `dictate`, `desktop`, `browser`, `os`, `contribute`, `mcp`, `rpc`, `docs`, `sdk`, `arch`, `admin`, `version`, `help`) | **No** (not even mentioned on `/docs/desktop`) |
| **`oa-desktop`** | `apps/web/src/standalone/oa-desktop.ts` | `build-standalone-clis.mjs` → `/oa-desktop.cjs` | `doctor`, `pair`, `hosts`, `exec`, `chats {list,search,read}`, `worktree {ensure,list,status,remove}`, `agent-q {status,hosts,sessions,run,infer,steer,interrupt,ledger,delegates,delegate,tbench,ui}` | **3 lines** on `/docs/desktop` (1 broken); partially covered in `/agents/local-q.md` |
| **`oa-pro`** | `apps/web/src/standalone/oa-pro.ts` | `build-standalone-clis.mjs` → `/oa-pro.cjs` | `install`, `sync`, `arch`, `rsi` (9 verbs), `sdk generate`, `rpc`, `docs`, `session-start`, `ask`, `email`, `slack`, `remember`, `consult`, `surface`, `resume` | **No** on `/docs` (only RSI verbs in `/agents/rsi.md`) |
| **`oa-mcp`** | `apps/web/src/standalone/oa-mcp.ts` | `build-standalone-clis.mjs` → `/oa-mcp.cjs` | `search`, `list`, `describe`, `call`, `execute`, `resume` (`--approve`/`--deny`/`--accept`/`--decline`/`--cancel`), `skills`, `resource` | **No** |
| **`oa-chats`** | `apps/web/src/standalone/oa-chats.ts` | `build-standalone-clis.mjs` → `/oa-chats.cjs` | Local & cloud chat inspection/export CLI | **No** |
| **`openagents-mcp`** | `apps/web/src/standalone/openagents-mcp.ts` | `build-standalone-clis.mjs` → `/openagents-mcp.mjs` | Local stdio MCP server for external IDEs/agents | **No** |
| **`desktop-host-bridge`** | `apps/web/src/standalone/desktop-host-bridge.ts` | `build-standalone-clis.mjs` → `/desktop-host-bridge.mjs` | Workstation relay bridge daemon | **No** |
| **`openagents-host`** | `apps/daemon/` (Coax daemon) | Native daemon (`:47110` / `:47109`) | Tailscale & zero-Tailscale E2EE GPU inference host (`host-infer.coax`, `host-tunnel.coax`) | **No** on `/docs` (briefly in `/agents/gpu-tunnels.md`) |
| **`oa:slack`** | `apps/web/scripts/oa-slack.mjs` | `pnpm --dir apps/web oa:slack` | `check`, `manifest [--http]`, `chat`, `snapshot create` | **No** on `/docs` (in `/agents/slack.md`) |

*(Secondary finding for product/CLI owners: having both Coax `openagents` and 6 standalone JS CLIs (`oa-desktop`, `oa-pro`, `oa-mcp`, `oa-chats`, `openagents-mcp`, `desktop-host-bridge`) creates real user confusion. Even before any CLI consolidation, `/docs/cli` must clearly map which binary does what, how to install it, and its generated command reference.)*

#### DOC-11: Major Shipped Backend & Product Capabilities Missing from `/docs`
- **Workspace Action Bus (`POST /api/v1/invoke`, `GET /api/v1/catalog/export`)** — 315 actions across `openagents.rsi` (15), `openagents.browser` (13), `openagents.dogfood` (13), `openagents.machine` (13), `openagents.runtimes` (12), `openagents.agent_session` (10), `openagents.function` (10), `openagents.drive` (9), `openagents.preview` (9), `openagents.website` (8), `openagents.connectors` (7), `openagents.database` (7), `openagents.file` (7), `openagents.memory` (7), etc.
- **Workspace SDK (`@openagentsinc/workspace-sdk` + `sdk generate`)** — deterministic zero-dependency TS and Python 3.11+ clients already verified by `pnpm --dir apps/web check:sdk`.
- **Connectors & Custom OpenAPI Connectors** — Personal/Team/Project scopes, OAuth & PAT setup, declarative OpenAPI → Tool compilation (`#14676`, `#14681`, `#14683`), AST code-mode execution, and inline approval/elicitation resume (`#14675`, `#14682`, `#14684`).
- **Local vs Pro Two-Track Model & Sync Promote** — `$0.00` offline Local track vs opt-in Pro credits and `POST /api/sync/promote`.
- **Voice & Local Dictation** — Parakeet / Cohere Transcribe 2 (`openagents transcribe`, `openagents dictate`).
- **Mesh, Pylon, Earn Mode & `/status`** — Compute sharing, `@tier:*` routing selectors, live fleet health.
- **Team Docs, Usage & Thinking-Token Metering, RSI Loops.**

### P2 — Existing Verification Islands & Authoring/UX Friction

| Gap | Exact Evidence | Impact |
| --- | --- | --- |
| **DOC-12: `AgentDocsContract.test.ts` skips `/docs/*`** | `apps/web/src/tests/AgentDocsContract.test.ts:139-196` checks `oa-desktop` subcommands & `/v1/*` loopback routes **only** in `AgentOnboardingDocs.ts` (`/AGENTS.md` + `/agents/*.md`). Its `validTopSubs` set even forgot `pair` (`oa-desktop.ts:119`). | `DOCS_PAGES` (`/docs/*`) and `AgentReadyData.ts` have **0%** command/route/package drift assertions. |
| **DOC-13: `@effect/doctest` covers 1 file and is not gated** | `vitest.docs.ts:10` sets `includeSource: ["docs/effect-http-api-and-doctest.md"]`. Root `package.json` `verify` script does **not** run `pnpm doctest`; `pre-push` does **not** run it. | TypeScript examples in `/docs` are never compiled or executed in CI/verify. |
| **DOC-14: `check-books.sh` covers Coax books only** | `scripts/check-books.sh` runs `book_registry.py`, `check-structure.py`, `check-book.py` (`nostr`, `coder`, `bitcoin`, `claude-code`), and `book_routes.py`. | `pre-push` guards Coax books tightly but lets `/docs` drift freely. |
| **DOC-15: `docs_preflight_and_sync` is disconnected from `/docs`** | `apps/web/src/server/DogfoodSystemsService.ts:639-755` writes a synthetic summary into in-app `/workspace/docs/REPO_SYNC_NOTES.md`, never touching `apps/web/src/server/docsPages.ts` or git. | Existing dogfood docs-maintainer infrastructure does not maintain actual public `/docs`. |
| **DOC-16: Hardcoded `LAST_UPDATED` timestamps** | `AgentReadyData.ts:10` and `AgentOnboardingDocs.ts:14` both hardcode `"2026-12-07"`. | Sitemap `<lastmod>`, JSON-LD `dateModified`, and Markdown frontmatter drift immediately. |
| **DOC-17: `docsPages.ts` authoring & `PublicPageHtml.ts` renderer limits** | Prose lives inside backtick-escaped TS strings (`\\\`sh`); `renderMarkdownToHtml` (`PublicPageHtml.ts:98-212`) supports only `h1-h3`, unordered lists, flat pipe tables, and fenced code blocks — no ordered lists (`1.`), no blockquotes (`>`), no callouts, no nested lists, no right-rail ToC, no `/docs` search box (even though `POST /ask` exists!), no "Edit on GitHub" link. Meanwhile `searchNlWebAsk` (`AgentReadyData.ts:2606-2612`) indexes only `title + description + keywords + path`, ignoring the entire Markdown body! | High friction to update docs; degraded reader and `/ask` search quality. |

---

## 4. What Documentation Belongs Where (Canonical Policy & `/docs` IA)

### 4.1 Clear Public vs Internal Boundary

| Category | Home | Public on `openagents.com/docs`? | Lifecycle / Freshness Rule |
| --- | --- | --- | --- |
| **User & developer guides** (Quickstart, Models, CLIs, SDK, REST API, MCP, Connectors, Desktop, Sandboxes, Projects, Agents) | `apps/web/content/docs/**/*.md` *(proposed single source)* | **Yes** (HTML + `*.md` + `Accept: text/markdown` + `/docs/llms.txt` + `/ask`) | Must pass `pnpm check:docs` + `pnpm doctest` on every push |
| **Machine-derived reference specs** (CLI command/flag trees, OpenAPI 3.1, MCP tool catalog, Action Bus 315-action catalog, model ID table) | `apps/web/src/generated/docs/*.json` *(generated from code)* | **Yes** (rendered into `/docs/*` + `/openapi.json` + `/mcp/server-card`) | **Zero hand editing.** Verified byte-fresh by `generate-docs-artifacts.mjs --check` |
| **Agent steering router & playbooks** | `apps/web/content/agents/*.md` (or `AgentOnboardingDocs.ts`) | **Yes** (`/AGENTS.md`, `/agents/*.md`, `/auth.md`, `/import.md`) | Verified by `pnpm check:docs` (`<= 250` lines for `/AGENTS.md`, zero command/route drift) |
| **Coax language & protocol books** | `docs/books/{coder,bitcoin,nostr,claude-code}` | Separate book publication (`docs/books/DELIVERY.md`) | Verified by `scripts/check-books.sh --check` in `pre-push` |
| **Internal engineering docs** (audits, plans, design specs, research, postmortems, handoffs, session logs) | `docs/{audits,plans,design,research,postmortems,handoff,...}` | **No** (stays in git only) | Point-in-time dated docs (`YYYY-MM-DD-*.md`); never linked as live product docs |

### 4.2 Proposed `/docs` Sidebar Information Architecture

| Group | Route | Source Mode | Canonical Code Source / Owner |
| --- | --- | --- | --- |
| **Get started** | `/docs` | Authored MD | Overview + links (zero phantom packages) |
| | `/docs/quickstart` | Authored MD + `@effect/doctest` | Live `/api/v1/chat/completions` & Desktop quickstart |
| | `/docs/local-vs-pro` | Authored MD | Two-track `$0.00` Local vs Pro credits + `/api/sync/promote` |
| **Models & compute** | `/docs/models/psionic-qwen-4` | Authored MD + generated model table | `MeshService.ts` model registry + `qwen4-server-args.ts` |
| | `/docs/models/confidential-cloud` | Authored MD | Real enclave/TEE routing (`@tier:tee`, `X-OpenAgents-Min-Tier`) — remove phantom `/api/v1/attestation` until built |
| | `/docs/models/gpu-tunnels` | Authored MD | `apps/daemon/host-infer.coax`, `host-tunnel.coax`, `oa-desktop agent-q infer` |
| **CLI & SDKs** | `/docs/cli` | Authored MD + generated CLI index | Decision guide across `openagents`, `oa-desktop`, `oa-pro`, `oa-mcp`, `oa-chats`, `openagents-mcp`, `openagents-host` |
| | `/docs/cli/openagents` | **Generated** from `apps/cli/` | `apps/cli/main.coax` (36 commands) |
| | `/docs/cli/oa-desktop` | **Generated** from `oa-desktop.ts` | `apps/web/src/standalone/oa-desktop*` |
| | `/docs/cli/oa-pro` | **Generated** from `oa-pro.ts` | `apps/web/src/standalone/oa-pro*` |
| | `/docs/cli/oa-mcp` | **Generated** from `oa-mcp.ts` | `apps/web/src/standalone/oa-mcp.ts` |
| | `/docs/sdk` | Authored MD + `@effect/doctest` | `packages/workspace-sdk/` (`@openagentsinc/workspace-sdk` TS & Python + `sdk generate`) |
| **Platform & API** | `/docs/api` | Authored MD + generated endpoint groups | `routeAuth.ts` + `effect/http-api` → `/openapi.json` |
| | `/docs/api/actions` | **Generated** from `Generated/catalog.json` | 315 `openagents.*` actions (`POST /api/v1/invoke`) |
| | `/docs/api-keys` | Authored MD | Scoped keys, credits, daily caps, usage & thinking-token metering |
| | `/docs/mcp` | Authored MD + **generated** tool table | Live `apps/web/src/mcp/*.ts` toolkits (132 tools) + `/mcp/gateway` |
| | `/docs/connectors` | Authored MD | Personal/Team/Project OAuth, PAT, Custom OpenAPI connectors, approvals |
| **Clients & workspaces** | `/docs/desktop` | Authored MD | macOS/Windows/Linux installers, local Agent Q, loopback control plane |
| | `/docs/sandboxes` | Authored MD | Cloud Linux sandboxes, Projects v2, routines, Team Docs, browser automation |
| | `/docs/slack` | Authored MD | Team Slack agent, `oa:slack`, `#authority` review, split bindings |
| | `/docs/rsi` | Authored MD | `/rsi`, `oa-pro rsi`, `rsi_*` MCP tools, `sdk.rsi.*` |
| **For agents** | `/docs/agents` | Authored MD | `.md` mirrors, `Accept: text/markdown`, `llms.txt`, ARD/AI/API catalogs, `/ask`, WebMCP |
| | `/docs/agents/agents-md` | Authored MD + generated playbook table | `AGENT_PLAYBOOKS` (`/AGENTS.md` + `/agents/*.md`) |

---

## 5. Permanent Zero-Drift Documentation Architecture (4-Layer System)

We do **not** need an external CMS, Mintlify/Docusaurus repo split, or manual doc sprints. OpenAgents already proved the right engineering pattern with `build-standalone-clis.mjs --check`, `generate-workspace-sdk.mjs --check`, `ScreenControlInventory.play.test.ts`, `AgentDocsContract.test.ts`, and `pre-push` hooks. Extending that exact pattern gives us **four reinforcing layers** where documentation drift fails closed before code lands on `origin/main`.

```mermaid
flowchart TB
    subgraph L1["Layer 1: Single Source of Truth (Generate Reference, Author Concepts)"]
        CODE["Live Code Sources<br/>apps/cli/*.coax | src/standalone/*.ts<br/>routeAuth.ts + HttpApi | src/mcp/*.ts<br/>Generated/catalog.json | MeshService.ts"]
        GEN["apps/web/scripts/generate-docs-artifacts.mjs<br/>Emits cli-reference.json, openapi.json,<br/>mcp-tools.json, models.json (--check mode)"]
        MD["apps/web/content/docs/**/*.md<br/>Real Markdown files w/ YAML frontmatter<br/>+ {{generated:*}} slots"]
        CODE --> GEN
        GEN --> MD
    end

    subgraph L2["Layer 2: Fail-Closed Local & Pre-Push Verification (pnpm check:docs)"]
        FRESH["1. Artifact Freshness<br/>generate-docs-artifacts.mjs --check"]
        TRUTH["2. Command, Flag, Route & Package Truth<br/>Parse every code fence & URL in /docs + /AGENTS.md<br/>Assert against real CLI parsers, HttpRouter & packages/"]
        DOCTEST["3. Executable Snippets<br/>pnpm doctest (@effect/doctest on content/docs/**/*.md)"]
        POLICY["4. Link, Hygiene & Branding Guard<br/>Zero 404s, zero docs.openagents.com/Autopilot,<br/>zero sats/BTC in v1 docs, correct GitHub repo URL"]
        MD --> FRESH & TRUTH & DOCTEST & POLICY
    end

    subgraph L3["Layer 3: Code-to-Doc Change Coupling (surface-map.json)"]
        MAP["docs/documentation/surface-map.json<br/>Maps CLI/route/MCP/SDK globs -> /docs pages"]
        HOOK["pre-push & apps/web verify<br/>Blocks uncoupled public API/CLI changes unless<br/>doc updated or Docs-Impact: trailer present"]
        MAP --> HOOK
    end

    subgraph L4["Layer 4: Continuous Post-Deploy Verification & Dogfood Maintainer"]
        SMOKE["openagents.com post-deploy smoke<br/>Live 200 checks on /docs*, *.md, /openapi.json, /mcp/server-card"]
        DOGFOOD["openagents.dogfood.docs_preflight_and_sync<br/>Tree-hash preflight on surface-map.json -> patch PR or [ASK]"]
        SMOKE --> DOGFOOD
    end

    L1 --> L2 --> L3 --> L4
```

### Layer 1: Generate All Reference Specs from Code + Move Prose to Real `.md` Files

**Rule:** *Humans and agents write conceptual guides and tutorials in real Markdown files. Code generates every command list, flag table, HTTP path list, MCP tool catalog, Action Bus table, and model ID table.*

1. **Real Markdown source tree (`apps/web/content/docs/**/*.md`):**
   - Replace the 745-line TS template array in `docsPages.ts` with real `.md` files with YAML frontmatter (`path`, `title`, `navLabel`, `group`, `order`, `description`, `schemaType`, `keywords`).
   - Load them at build time via Vite's `import.meta.glob("../../content/docs/**/*.md", { query: "?raw", eager: true })` so the single Vercel SSR bundle keeps zero filesystem I/O at request time and preserves `GET /docs/*`, `GET /docs/*.md`, and `Accept: text/markdown`.
   - Derive per-page `lastUpdated` automatically from `git log -1 --format=%cs -- <file>` during build (eliminating hardcoded `LAST_UPDATED = "2026-12-07"`).
   - Upgrade `renderMarkdownToHtml()` in `PublicPageHtml.ts` (or swap in a tiny zero-DOM deterministic parser) to support ordered lists, blockquotes/GitHub alerts, nested lists, auto-generated right-rail ToC from `h2`/`h3`, "Edit this page on GitHub" link, and an inline `/docs` search box backed by full-body-indexed `searchNlWebAsk`.

2. **Deterministic Reference Generator (`apps/web/scripts/generate-docs-artifacts.mjs [--check]`):**
   Mirror `apps/web/scripts/generate-workspace-sdk.mjs --check` so regenerating is one command (`pnpm --dir apps/web generate:docs`) and checking is a fast fail-closed gate (`pnpm --dir apps/web check:docs`):
   - **CLI Manifest (`src/generated/docs/cli-reference.json`):**
     - Add a `--help-json` (or exported `CLI_SPEC` constant) to `oa-desktop.ts`, `oa-pro.ts`, `oa-mcp.ts`, `oa-chats.ts`, and `openagents-mcp.ts` so each CLI's help text *and* its `/docs/cli/*` page come from the exact same typed command/flag tree!
     - Extract `apps/cli/main.coax` (`HELP_NAMES`, `HELP_WORDS`, and per-command help blocks) deterministically (or via `openagents help all --json`) into the same manifest.
   - **OpenAPI 3.1 (`src/generated/docs/openapi-routes.json` → `buildOpenApiSpec`):**
     - Add an explicit `visibility: "public_api" | "internal" | "ui_bff"` (or `openApi: boolean`) metadata field on `DeclaredRouteSpec` in `routeAuth.ts` (which `pnpm --dir apps/web check:arch` ALREADY enforces on every single route!).
     - For groups migrated to `effect/http-api`, derive full schemas automatically via `OpenApi.fromApi(...)` (already documented in `docs/effect-http-api-and-doctest.md`).
     - For existing `addDeclaredRoute` routes marked `visibility: "public_api"`, auto-populate path/method/summary/auth security from `DeclaredRouteSpec` + optional `Schema` attachments — so **every** public endpoint (`POST /api/v1/chat/completions`, `/v1/models`, `/api/v1/invoke`, `/api/connectors/openapi`, `/api/teams/:id/docs*`, etc.) appears in `/openapi.json` automatically and can never fall behind.
   - **MCP Tool Catalog (`src/generated/docs/mcp-tools.json` → `buildMcpServerCard` + `/docs/mcp`):**
     - Introspect the live `Toolkit` exports (`DocsMcpToolkit`, `ProjectsMcpToolkit`, etc. across all 15+ files in `apps/web/src/mcp/`) to emit exact tool names, descriptions, read/write/destructive annotations, OAuth scope requirements, and JSON Schemas (`Schema.toJsonSchemaDocument`). `buildMcpServerCard()` reads this generated artifact instead of a hardcoded 9-item array.
   - **Action Bus Reference:** Reuse `packages/workspace-sdk/Generated/catalog.json` directly (already checked by `pnpm --dir apps/web check:sdk`!) to render `/docs/api/actions` grouped by namespace (`openagents.rsi`, `openagents.browser`, `openagents.machine`, etc.).
   - **Model Table:** Export canonical public model descriptors from one shared module (`packages/shared/src/models-catalog.ts` imported by `MeshService.ts`, `apps/web/src/client/content/models.json` generator, and `/docs/models/*`).

### Layer 2: Fail-Closed Truth & Contract Tests (`pnpm check:docs`)

Generalize `apps/web/src/tests/AgentDocsContract.test.ts` into a comprehensive `DocsTruthContract.test.ts` + `scripts/check-docs.mjs` run by `pnpm --dir apps/web check:docs` (and included in `apps/web verify` and root `pnpm verify`):

1. **Freshness check:** `node scripts/generate-docs-artifacts.mjs --check` exits non-zero if any generated CLI/OpenAPI/MCP/Model artifact is stale.
2. **Mounted route verification:** Scan every `` `/api/...` `` and `` `/v1/...` `` path across all `/docs/*`, `/AGENTS.md`, `/agents/*.md`, `/auth.md`, `/import.md`, `/llms.txt`, and `SKILL.md`. Assert every path matches either:
   - a registered route in the live `HttpRouter` / `routeAuth.ts` table, or
   - a local Desktop loopback route in `packages/agent/src/q/programmaticHttpRouter.ts` (when inside a loopback section).
   *(This single check would have blocked DOC-02 `/api/v1/attestation` and DOC-03 `/api/v1/models` at commit time.)*
3. **CLI command & flag verification:** Parse every fenced shell block invoking `openagents`, `oa-desktop`, `oa-pro`, `oa-mcp`, `oa-chats`, `openagents-mcp`, `openagents-host`, or `psionic-qwen4-serve`:
   - Validate subcommand + required verb against the generated `cli-reference.json` (never a hand-copied `Set` inside a test!).
   - Validate every `--flag` against the CLI's declared flag list.
   *(This single check would have blocked DOC-04 `oa-desktop chats` and DOC-05 `psionic-qwen4-serve --context` at commit time.)*
4. **Workspace package & binary verification:** Parse every `npm install`, `pnpm add`, or `npx` command referencing `@openagentsinc/*` and assert the package name exists in `packages/*/package.json` (or an explicit published-npm allowlist).
   *(Would have blocked DOC-01 `@openagentsinc/ai-sdk-sandbox-openagents` and `@openagentsinc/product-spec`.)*
5. **Internal link & discovery consistency check:**
   - Every relative `/docs/*`, `/agents/*`, `/*.md`, `/.well-known/*` link in `/docs` and `/llms.txt` must return `HTTP 200` against the in-process `HttpRouter.toWebHandler(...)`.
   - Every page in `DOCS_PAGES` must appear in `/docs/llms.txt`, `/sitemap.xml`, `/feeds/pages.jsonl`, and `DOCS_NAV_GROUPS` (derived automatically, not hand-listed!).
   - Hard-ban regressions: fail if any public doc contains `docs.openagents.com`, `Autopilot` (product name), `github.com/OpenAgentsInc/openagents.com` in public `repository.url`, or Bitcoin/Lightning/sats strings in v1 billing/account docs.
6. **Executable TypeScript doctests (`pnpm doctest`):**
   - Update `vitest.docs.ts` to include `apps/web/content/docs/**/*.md` alongside `docs/effect-http-api-and-doctest.md`.
   - Wire `pnpm doctest` into root `pnpm verify` so SDK and HTTP API examples compile and execute on every verification pass.

### Layer 3: Code-to-Doc Change Coupling (`surface-map.json` + Pre-Push Hook)

Just as `docs/design/screens/screen-paths.json` + `scripts/check-screen-claims.mjs` + `ScreenControlInventory.play.test.ts` keep UI control inventories synchronized with UI edits, add **`docs/documentation/surface-map.json`**:

```json
{
  "surfaces": [
    {
      "id": "cli-coax",
      "codeGlobs": ["apps/cli/*.coax"],
      "generatedArtifacts": ["apps/web/src/generated/docs/cli-reference.json"],
      "docPages": ["apps/web/content/docs/cli/index.md", "apps/web/content/docs/cli/openagents.md"]
    },
    {
      "id": "cli-standalone",
      "codeGlobs": ["apps/web/src/standalone/**/*.ts"],
      "generatedArtifacts": ["apps/web/src/generated/docs/cli-reference.json"],
      "docPages": ["apps/web/content/docs/cli/oa-desktop.md", "apps/web/content/docs/cli/oa-pro.md", "apps/web/content/docs/cli/oa-mcp.md"]
    },
    {
      "id": "backend-routes",
      "codeGlobs": ["apps/web/src/server/routes/**/*.ts"],
      "generatedArtifacts": ["apps/web/src/generated/docs/openapi-routes.json"],
      "docPages": ["apps/web/content/docs/api/index.md"]
    },
    {
      "id": "mcp-control-plane",
      "codeGlobs": ["apps/web/src/mcp/**/*.ts"],
      "generatedArtifacts": ["apps/web/src/generated/docs/mcp-tools.json"],
      "docPages": ["apps/web/content/docs/mcp/index.md", "apps/web/content/docs/connectors/index.md"]
    },
    {
      "id": "workspace-sdk",
      "codeGlobs": ["packages/workspace-sdk/**"],
      "generatedArtifacts": ["packages/workspace-sdk/Generated/catalog.json"],
      "docPages": ["apps/web/content/docs/sdk/index.md", "apps/web/content/docs/api/actions.md"]
    },
    {
      "id": "models-and-inference",
      "codeGlobs": ["apps/web/src/server/MeshService.ts", "apps/desktop/src/main/psionic/qwen4-server-args.ts", "apps/daemon/host-infer.coax"],
      "generatedArtifacts": ["apps/web/src/generated/docs/models.json"],
      "docPages": ["apps/web/content/docs/models/psionic-qwen-4.md", "apps/web/content/docs/models/confidential-cloud.md"]
    }
  ]
}
```

**Enforcement policy in `scripts/check-docs-coupling.mjs` (runs in <2s in `apps/web verify` and `pre-push`):**
- **Always hard-fail** if a commit changes a mapped code surface and causes `generate-docs-artifacts.mjs --check` or `DocsTruthContract.test.ts` to fail.
- **Public-surface-added guard:** If a commit adds a new CLI subcommand, new `visibility: "public_api"` route, or new MCP `Tool.make(...)` tool without touching either the mapped generated artifact or conceptual doc page, require an explicit commit trailer:
  - `Docs-Impact: generated-only` (when the generated reference artifact fully covers the change), or
  - `Docs-Impact: none (<short reason>)` (e.g. internal refactor or bugfix with unchanged user contract).
- This follows the exact same ergonomic trailer pattern already proven in `vendor/coax/coax/remote/hooks/pre-push` (`Agent:`, `Rebaseline:`, `Allow-Truncate:`), so agents and engineers never forget `/docs` without blocking purely internal refactors.
- Add one bullet to `AGENTS.md` (and `apps/web/INVARIANTS.md`): *"Any change to CLI commands, `public_api` routes, MCP tools, or Action Bus schemas must pass `pnpm --dir apps/web check:docs` (regenerating reference artifacts via `pnpm --dir apps/web generate:docs`)."*

### Layer 4: Continuous Post-Deploy Verification & Dogfood Docs Maintainer

1. **`openagents.com` deploy lockstep smoke (`scripts/check-docs-live.mjs`):**
   - Run right after deploying `openagents.com` (next to `pnpm convex:check:production`).
   - Fetches `https://openagents.com/docs/llms.txt`, parses every listed URL, and asserts HTTP `200`, non-empty body, `text/markdown` on `.md` mirrors and `Accept: text/markdown`, valid JSON on `/openapi.json` and `/mcp/server-card`, and `<lastmod>` freshness.
2. **Wire `openagents.dogfood.docs_preflight_and_sync` to the real `/docs` surface:**
   - Replace the placeholder `/workspace/docs/REPO_SYNC_NOTES.md` target in `DogfoodSystemsService.ts:698` with a real watched-path check driven by `docs/documentation/surface-map.json`:
     - Zero LLM tokens when `git tree` hash of watched code paths is unchanged (`noop_zero_tokens`).
     - When conceptual prose drift is detected after a deploy or vendor bump (e.g. new feature area or changed behavior), draft a bounded patch against `apps/web/content/docs/...` verified by `pnpm --dir apps/web check:docs` + `pnpm doctest`, or escalate ambiguous product framing via `InteractionService`.

---

## 6. Phased Implementation Plan

Each wave is independently shippable and leaves `/docs` strictly better and more guarded than before.

### Wave 0 — Immediate P0 Hotfixes (Same-Day, Zero Architecture Risk)
Fix every actively broken command, phantom package, phantom route, and retired-product link on live `/docs`:
1. **`apps/web/src/server/docsPages.ts`:**
   - Replace phantom `@openagentsinc/ai-sdk-sandbox-openagents` & `@openagentsinc/product-spec` with real `@openagentsinc/workspace-sdk` + standalone CLI install (`oa-desktop`, `oa-pro`, `oa-mcp`).
   - Remove phantom `GET /api/v1/attestation` example on `/docs/models/confidential-cloud` (document real `confidential/psionic-qwen4` + `@tier:tee` enclave routing until an attestation endpoint ships).
   - Fix `/api/v1/models` → `/v1/models` on `/docs/api-keys`.
   - Fix `oa-desktop chats` → `oa-desktop chats list` on `/docs/desktop` and document `oa-desktop`, `oa-pro`, `oa-mcp`, and `openagents`.
   - Fix `psionic-qwen4-serve` example (`--model /path/to/qwen4.gguf --ctx-size 262144 --host 127.0.0.1 --port 8080`).
2. **`apps/web/src/server/AgentReadyData.ts` & `apps/web/plugin.json`:**
   - Remove all `https://docs.openagents.com` ("Autopilot") references; point Knowledge base / Docs index to `${o}/docs` and `${o}/docs/llms.txt`, and remove the dead external `docs.openagents.com/mcp` entry from ARD/AI catalogs until/unless a first-party public docs MCP route is mounted on `openagents.com`.
   - Fix `repository.url` / `provenance.repository` from `OpenAgentsInc/openagents.com` to `OpenAgentsInc/openagents`.
   - Derive `/docs/llms.txt` page list dynamically from `DOCS_PAGES` instead of duplicating all 11 links by hand.
3. **Bump `vendor/openagents` in `openagents.com` and verify live `/docs*` routes.**

### Wave 1 — Fail-Closed Truth Gate (`pnpm --dir apps/web check:docs`)
Lock the door so P0 drift can never recur:
1. Expand `AgentDocsContract.test.ts` (or add `DocsTruthContract.test.ts`) to scan **all** `DOCS_PAGES`, `AgentReadyData.ts`, and `AgentOnboardingDocs.ts`:
   - Assert every cited `/api/*` and `/v1/*` path exists in `routeAuth.ts` / `HttpRouter` (or `programmaticHttpRouter.ts` for loopback).
   - Assert every cited `oa-desktop`, `oa-pro`, `oa-mcp`, `openagents`, and `psionic-qwen4-serve` subcommand & flag exists in source.
   - Assert every cited `@openagentsinc/*` package exists in `packages/*/package.json`.
   - Assert every internal link returns `HTTP 200` and ban `docs.openagents.com` / `Autopilot` / private repo URL leaks.
2. Add `"check:docs"` to `apps/web/package.json` and wire it into `apps/web` `verify` and root `pnpm verify` (plus `pnpm doctest`).

### Wave 2 — Auto-Generated Reference Specs (`generate-docs-artifacts.mjs --check`)
Eliminate hand-maintained reference tables permanently:
1. Export typed `CLI_SPEC` manifests from `oa-desktop`, `oa-pro`, `oa-mcp`, `oa-chats`, `openagents-mcp`, and extract `apps/cli/main.coax` → `src/generated/docs/cli-reference.json`.
2. Add `visibility: "public_api" | "internal" | "ui_bff"` to `DeclaredRouteSpec` in `routeAuth.ts` and generate `/openapi.json` paths from `effect/http-api` + `DeclaredRouteSpec` so `/api/v1/chat/completions`, `/v1/*`, `/api/v1/invoke`, `/api/connectors/openapi`, `/api/teams/:id/docs*`, etc. stay 100% in sync.
3. Introspect all `Tool.make(...)` toolkits in `apps/web/src/mcp/` → `src/generated/docs/mcp-tools.json` to power `/mcp/server-card` and `/docs/mcp`.
4. Render `/docs/api/actions` directly from `packages/workspace-sdk/Generated/catalog.json` (315 actions).
5. Enforce `node scripts/generate-docs-artifacts.mjs --check` inside `pnpm --dir apps/web check:docs` and `pre-push`.

### Wave 3 — Real Markdown Content Tree, Upgraded `/docs` UX & Coupling Guard
Make authoring effortless and coupling permanent:
1. Migrate `DOCS_PAGES` prose from `docsPages.ts` into `apps/web/content/docs/**/*.md` with validated YAML frontmatter, automatic per-file git `lastUpdated`, and `@effect/doctest` coverage in `vitest.docs.ts`.
2. Upgrade `PublicPageHtml.ts` + `searchNlWebAsk`:
   - Support ordered lists, blockquotes/callouts, nested lists, right-rail heading ToC, and "Edit on GitHub" links.
   - Index full Markdown body (by heading section) in `searchNlWebAsk` and add a lightweight `/docs` search input powered by `GET /ask`.
3. Add `docs/documentation/surface-map.json` + `scripts/check-docs-coupling.mjs` (enforcing `Docs-Impact:` trailer or doc update when adding public CLI commands, `public_api` routes, or MCP tools) and wire `openagents.dogfood.docs_preflight_and_sync` + `openagents.com` post-deploy live-docs smoke.

---

## 7. Verification Receipts for This Audit

All metrics and findings above were measured directly against `origin/main` (`b4edfa155b`) on 2026-12-13:
- `DOCS_PAGES` count: `11` (`apps/web/src/server/docsPages.ts`)
- Internal `docs/**/*.md` count: `1,404` files across `82` top-level `docs/` entries
- Hand-written `/openapi.json` paths: `22` (`apps/web/src/server/AgentReadyData.ts:1141-2540`) vs `251` `API_ROUTE_AUTH_POLICY` entries + `138` `DeclaredRouteSpec` `path:` declarations in `routeAuth.ts` across `63` files in `apps/web/src/server/routes/`
- Hand-written `/mcp/server-card` Control Plane tools: `9` (`AgentReadyData.ts:592-629`) vs `132` `Tool.make(...)` definitions in `apps/web/src/mcp/`
- Action Bus catalog: `315` actions in `packages/workspace-sdk/Generated/catalog.json`
- Coax `openagents` CLI commands: `36` (`HELP_N :: 36` in `apps/cli/main.coax:67`) + `6` standalone JS bundles (`apps/web/scripts/build-standalone-clis.mjs`) + `openagents-host` (`apps/daemon/`) + `oa:slack`
- `@effect/doctest` coverage: `1` file (`vitest.docs.ts:10`)
