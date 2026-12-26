---
name: effuse-pages-and-ssr
description: Build React-free EffusePage SSR views, X-Effuse JSON visits, and partial/deferred prop reloads on effect/ui/html.
---

# Effuse Pages & Server-Side Rendering

Read the bundled handlers, responses, and validation guides first:

```sh
node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs handlers
node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs responses
node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs validation
node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs localization
```

## `EffusePage.define` & Wire Protocol

- Define full-stack pages with `EffusePage.define({ component, title, propsSchema, render })` in `@openagentsinc/effuse/server` using `Html.H<Msg>` from `effect/ui/html` (`0` virtual-DOM bytes).
- **Initial Browser `GET`**: Renders full `<!doctype html>` SSR with `<div id="app" data-effuse-component="...">` and HTML-safe serialized JSON in `<script id="__EFFUSE_PAGE__" type="application/json">`.
- **Client `X-Effuse: true` Visits (`@openagentsinc/effuse/page`)**: Exchanges `{ component, props, url, version }` JSON envelopes with `Vary: X-Effuse`.
- **Asset Version Handoff (`409 Conflict`)**: When `X-Effuse-Version` mismatches the deployed server `assetVersion`, Effuse responds with `409` + `X-Effuse-Location` for a clean full-document reload.

## Shared, Lazy & Deferred Props

- **`EffusePage.shared(schema, resolve)`**: Injects session/user/flash metadata across route groups.
- **`EffusePage.lazy(() => Effect)`**: Evaluated only when explicitly requested in `X-Effuse-Partial-Data`.
- **`EffusePage.defer(() => Effect, group)`**: Omitted on initial SSR for fast first paint and fetched automatically by `@openagentsinc/effuse/page` once interactive.

## Typography & Copy Hygiene

- Use `"Psionic Sans"` for UI chrome, headings, and labels, and `"Psionic Mono"` for code, diffs, and terminals.
- Use `"Log in"` / `"Log out"` (never `"Sign in"`) and format monetary balances in USD credits (`$10.00`).
