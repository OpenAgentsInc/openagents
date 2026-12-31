---
name: writing-coalesce-apps
description: Build full-stack Coalesce applications with Effect 4.2.0, CoalesceApp.define() atop @openagentsinc/server-core, resource-oriented HTTP handlers, CoalescePage SSR, and offline version-matched docs. Activate first before writing or editing any Coalesce app code.
---

# Writing Coalesce Apps

Always consult the installed version-matched offline documentation before writing or modifying Coalesce code. Never guess signatures from Laravel PHP, Express, or React/Inertia.

## Step 1 — Resolve Installed Offline Docs First

Coalesce (**Layer 2**) composes atop `@openagentsinc/server-core` (**Layer 1**) and `@openagentsinc/ui`. Run the zero-dependency offline resolver to locate the exact guides matching your installed packages:

```sh
# Print the @openagentsinc/coalesce/docs directory & Layer-2 guides
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs documentation
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs architecture

# Print @openagentsinc/server-core/docs Layer-1 web/DB/workflow guides
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse documentation
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse routing

# Print @openagentsinc/ui/docs design & GPU guides
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --ui documentation
```

Start with `documentation.md` (the master Table of Contents), then read the specific guide for the subsystem you are touching.

## Core Architectural Rules

1. **Strict 2-Layer Client/Server Subpath Boundary**:
   - Browser/client code imports ONLY `@openagentsinc/coalesce`, `@openagentsinc/server-core`, and `@openagentsinc/ui` (`0` server bytes).
   - Backend HTTP, DB, Auth, Queues, and Workflows import `@openagentsinc/coalesce/server` (or `@openagentsinc/server-core/server`).
   - Unified 3-tier AI agents and tools import `@openagentsinc/coalesce/ai`.
   - Deterministic subsystem fakes and `@anomaly/tear` harnesses import `@openagentsinc/coalesce/testing`.
2. **Resource-Oriented Handlers (`7` Canonical Actions)**:
   - Model HTTP controllers around `index`, `create`, `store`, `show`, `edit`, `update`, and `destroy` via `router.resource("/chirps", chirpsHandler)`.
   - Extract dedicated sub-resources (`POST /chirps/{chirp}/archive` -> `chirpArchiveHandler.store`) instead of inventing custom controller verbs.
3. **Explicit Effect 4.2.0 Services & Layers**:
   - Define application dependencies with `Context.Service` + `Layer.effect` and compose workflows with `Effect.gen(function* () { ... })` and `Effect.fn("Domain.operation")`.
4. **React-Free `CoalescePage` SSR + Hydration**:
   - Render pages with `CoalescePage.define({ component, propsSchema, render })` built on `effect/ui/html` and `@openagentsinc/ui` (`defaultTheme: "psionic"`).
5. **Boot-Time Validation (`CoalesceApp.define`)**:
   - Wire routes, channels, middleware, migrations, jobs, workflows, surfaces, capability grants, GPU bounds, and themes inside `bootstrap/app.ts` via `CoalesceApp.define({ ... })`.
6. **Telemetry & Cloud Inference Hygiene**:
   - Only the 34 allowlisted OTel fields (`EXPORTED_FIELDS`) leave the process.
   - 100% of Google/Gemini cloud calls route strictly via `https://openagents.com/api/v1`.
