# Audit: Convex / Confect Usage

Date: 2026-06-13 · Scope: `apps/web` (Convex backend + Confect codegen layer)

## Summary

The app uses **Convex** (`convex ^1.51.0`, `convex-helpers ^0.1.137`) as its
realtime database/backend, with **Confect 10.6.0** (`@confect/core`,
`@confect/server`, `@confect/js`, `@confect/cli`, `@confect/test`) as a
type-safe API layer that generates Convex functions and the Convex schema.

## Inventory

- `apps/web/convex/` — 35 TypeScript files; `schema.ts` is a one-line re-export
  of the Confect-generated schema (`../confect/_generated/convexSchema`).
- `apps/web/confect/` — 30 `*.impl.ts` modules (accounts, auth, agent
  registrations/runtimes/device-auth, analytics, browser sessions, cloud
  mirror, conversations, desktop, e2ee devices, encryption keys,
  environments, events, explorer, gateway, github, maintenance, …), each
  paired with a `*.spec.ts` test.
- `convex.config.ts` uses `defineApp()` (Convex component-style app config).
- Client deps: `convex`, `convex-helpers`; dev deps: `@confect/test`,
  `convex-test ^0.0.75`.
- Build/check: `confect codegen` runs before `tsc --noEmit` across root,
  `confect/`, and `convex/` tsconfigs.

## Findings

### Strengths
1. **Single source of truth for schema** — schema lives in Confect and is
   generated into Convex; no hand-maintained duplicate schema.
2. **Strong test coverage** — every impl module has a spec; `@confect/test`
   and `convex-test` are wired in.
3. **Type-safe end to end** — Confect generates typed client APIs, reducing
   runtime query/mutation errors.
4. **Indexed queries** — impls consistently use `.index(...)` with
   cursor-based pagination (e.g. `by_updatedMs`, `by_createdMs`,
   `by_accountId`), avoiding full-table scans.

### Risks / Gaps
1. **No git remote configured for push** — `git remote -v` shows only
   `origin https://github.com/OpenAgentsInc/openagents.git`; verify push
   access before relying on CI deploy of Convex functions.
2. **Server-side admin client usage** — `AgentSelfRegistrationService`
   accepts an optional `convexClient` and falls back to in-memory mode;
   ensure production always injects the real client (memory fallback could
   silently lose data).
3. **Large heap requirement** — typecheck needs `--max-old-space-size=6144`;
   codegen output may grow; watch CI memory limits.
4. **Version pinning** — Confect packages are pinned exactly (good), but
   `convex`/`convex-helpers` use caret ranges; consider pinning or lockfile
   review to avoid surprise backend behavior changes.

## Recommendations

1. Add a smoke test that asserts the real Convex client (not memory mode)
   is used in production config.
2. Pin `convex` and `convex-helpers` to exact versions or audit lockfile
   updates in CI.
3. Periodically run `confect codegen` in CI and diff generated output to
   catch schema drift.
4. Review index coverage as tables grow (analytics tables already paginate
   by time cursor — keep that pattern).

## Verdict

Usage is healthy and idiomatic: Confect provides type safety and schema
generation over Convex, tests cover all impls. Main action items are the
memory-fallback guard and dependency pinning.
