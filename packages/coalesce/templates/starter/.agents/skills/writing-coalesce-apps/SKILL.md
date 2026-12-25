---
name: writing-coalesce-apps
description: Build full-stack Coalesce applications with Effect 4.2.0, CoalesceApp.define(), resource-oriented HTTP handlers, CoalescePage SSR, and offline version-matched docs. Activate first before writing or editing any Coalesce app code.
---

# Writing Coalesce Apps

Always consult the installed version-matched offline documentation before writing or modifying Coalesce code. Never guess signatures from Laravel PHP, Express, or React/Inertia.

## Step 1 — Resolve Installed Offline Docs First

Run the zero-dependency offline resolver to locate the exact guides matching the installed `@openagentsinc/coalesce` and `@openagentsinc/ui` packages:

```sh
# Print the @openagentsinc/coalesce/docs directory
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs

# Print a specific guide path (e.g. documentation, lifecycle, routing, handlers, services)
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs documentation
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs routing

# Print @openagentsinc/ui/docs guides
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --ui documentation
```

Start with `documentation.md` (the master Table of Contents), then read the specific guide for the subsystem you are touching.

## Core Architectural Rules

1. **Strict Client/Server Subpath Boundary**:
   - Browser/client code imports ONLY `@openagentsinc/coalesce` (client-safe ports, `PsionicService`, `CoalesceSurfacePort`) and `@openagentsinc/ui`.
   - Backend HTTP, DB, Auth, Queues, and Workflows import `@openagentsinc/coalesce/server`.
   - Unified 3-tier AI agents and tools import `@openagentsinc/coalesce/ai`.
   - Deterministic subsystem fakes and `@anomaly/tear` harnesses import `@openagentsinc/coalesce/testing`.
2. **Resource-Oriented Handlers (`7` Canonical Actions)**:
   - Model HTTP controllers around `index`, `create`, `store`, `show`, `edit`, `update`, and `destroy` via `router.resource("/chirps", chirpsHandler)`.
   - When an endpoint does not fit those 7 actions (e.g., archiving a chirp or accepting an invitation), extract a dedicated sub-resource (`POST /chirps/{chirp}/archive` -> `chirpArchiveHandler.store`) instead of inventing custom controller verbs.
3. **Explicit Effect 4.2.0 Services & Layers**:
   - Define application dependencies with `Context.Service` + `Layer.effect` and compose workflows with `Effect.gen(function* () { ... })` and `Effect.fn("Domain.operation")`.
   - Never use process-global singletons or Node `AsyncLocalStorage`.
4. **React-Free `CoalescePage` SSR + Hydration**:
   - Render pages with `CoalescePage.define({ component, propsSchema, render })` built on `effect/ui/html` and `@openagentsinc/ui` (`defaultTheme: "psionic"`). Never import `react` or `react-dom`.
5. **Boot-Time Validation (`CoalesceApp.define`)**:
   - Wire routes, channels, middleware, migrations, jobs, workflows, surfaces, capability grants, and themes inside `bootstrap/app.ts` via `CoalesceApp.define({ ... })`. All env/config/route/grant errors surface upfront via `CoalesceBootValidationError` before binding any port.
6. **Telemetry & Cloud Inference Hygiene**:
   - Only the 34 allowlisted OTel fields (`EXPORTED_FIELDS`) leave the process; never log SQL bind parameters, cookies, tokens, or prompts.
   - 100% of Google/Gemini cloud calls route strictly via `https://openagents.com/api/v1`.

## Companion Domain Skills

- **UI, Themes & WebGPU**: `.agents/skills/coalesce-ui-and-gpu/SKILL.md`
- **Coax `#authority` & Shaders**: `.agents/skills/coax-authority-and-shaders/SKILL.md`
- **3-Tier `PsionicService` & AI Agents**: `.agents/skills/psionic-3tier-ml/SKILL.md`
- **Database, Migrations & Models**: `.agents/skills/database-and-models/SKILL.md`
- **Schema Precognition, Auth & Policies**: `.agents/skills/validation-and-auth/SKILL.md`
- **Queues, Scheduler & 5-Table Workflows**: `.agents/skills/queues-and-workflows/SKILL.md`
- **Deterministic Tear & Subsystem Testing**: `.agents/skills/testing-coalesce-apps/SKILL.md`
- **Upgrading Coalesce & `coax compat`**: `.agents/skills/upgrading-coalesce/SKILL.md`
