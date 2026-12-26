---
name: writing-effuse-apps
description: Build full-stack Effuse applications with Effect 4.2.0, EffuseApp.define(), resource-oriented HTTP handlers, EffusePage SSR, and offline version-matched docs. Activate first before writing or editing any Effuse app code.
---

# Writing Effuse Apps

Always consult the installed version-matched offline documentation before writing or modifying Effuse code. Never guess signatures from Laravel PHP, Express, or React/Inertia.

## Step 1 — Resolve Installed Offline Docs First

Run the zero-dependency offline resolver to locate the exact guides matching the installed `@openagentsinc/effuse` package:

```sh
# Print the @openagentsinc/effuse/docs directory
node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs

# Print a specific guide path (e.g. documentation, lifecycle, routing, handlers, services)
node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs documentation
node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs routing
```

Start with `documentation.md` (the master Table of Contents), then read the specific guide for the subsystem you are touching.

## Core Architectural Rules

1. **Strict Client/Server Subpath Boundary**:
   - Browser/client code imports ONLY `@openagentsinc/effuse` and `@openagentsinc/effuse/page` (`0` `node:*` or server imports).
   - Backend HTTP, DB, Auth, Queues, and Workflows import `@openagentsinc/effuse/server`.
   - Structured AI agents, tools, and vector helpers import `@openagentsinc/effuse/ai`.
   - Deterministic subsystem fakes and `VirtualClock` import `@openagentsinc/effuse/testing`.
2. **Resource-Oriented Handlers (`7` Canonical Actions)**:
   - Model HTTP controllers around `index`, `create`, `store`, `show`, `edit`, `update`, and `destroy` via `router.resource("/chirps", chirpsHandler)`.
   - Extract dedicated sub-resources (`POST /chirps/{chirp}/archive` -> `chirpArchiveHandler.store`) instead of inventing custom controller verbs.
3. **Explicit Effect `4.2.0` Services & Layers**:
   - Define application dependencies with `Context.Service` + `Layer.effect` and compose workflows with `Effect.gen(function* () { ... })` and `Effect.fn("Domain.operation")`.
4. **React-Free `EffusePage` SSR + Hydration**:
   - Render pages with `EffusePage.define({ component, propsSchema, render })` built on `effect/ui/html` (`<script id="__EFFUSE_PAGE__">`, `X-Effuse: true` visits).
5. **Boot-Time Validation (`EffuseApp.define`)**:
   - Wire routes, channels, middleware, migrations, jobs, and workflows inside `bootstrap/app.ts` via `EffuseApp.define({ ... })`. All config/route/middleware errors surface upfront via `EffuseBootValidationError` before binding any port.
6. **Telemetry & Cloud Inference Hygiene**:
   - Only the 34 allowlisted OTel fields (`EXPORTED_FIELDS`) leave the process; never log SQL bind parameters, cookies, tokens, or prompts.
   - 100% of Google/Gemini cloud calls route strictly via `https://openagents.com/api/v1`.

## Companion Domain Skills

- **SSR Pages & Client Visits**: `.agents/skills/effuse-pages-and-ssr/SKILL.md`
- **Effect Services & Layers**: `.agents/skills/effuse-services-and-layers/SKILL.md`
- **AI Agents & Tools**: `.agents/skills/effuse-ai-agents/SKILL.md`
- **Database, Migrations & Models**: `.agents/skills/database-and-models/SKILL.md`
- **Schema Precognition, Auth & Policies**: `.agents/skills/validation-and-auth/SKILL.md`
- **Queues, Scheduler & 5-Table Workflows**: `.agents/skills/queues-and-workflows/SKILL.md`
- **Deterministic Subsystem Testing**: `.agents/skills/testing-effuse-apps/SKILL.md`
- **Upgrading Effuse**: `.agents/skills/upgrading-effuse/SKILL.md`
