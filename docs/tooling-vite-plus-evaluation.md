# `vite-plus` (`vp`) & Vitest 5 Migration (OpenAgents Monorepo)

- **Issues:** `OpenAgentsInc/openagents#14331` (initial evaluation), `OpenAgentsInc/openagents#14341` (full migration)
- **Date:** 2026-12-03
- **Environment:** Node `v24.13.1`, pnpm `v12.14.0`, `typescript@5.9.3`, `effect@4.2.0`, `electron-vite@6.0.0`
- **Adopted versions:** `vite-plus@1.7.0` (`@voidzero-dev/vite-plus-core@8.3.8000`, `rolldown@1.2.19`, `vitest@5.1.0`, `oxlint@1.94.0`, `oxfmt@0.79.0`, `tsrs@7.1.0-beta.tsrs2`, `tsdown@0.23.4`)
- **Status:** **Adopted across the monorepo.**

## What Changed (`#14341`)

1. **Workspace catalogs & overrides (`pnpm-workspace.yaml`):**
   - `catalog.vite`: `npm:@voidzero-dev/vite-plus-core@8.3.8000`
   - `catalog.vite-plus`: `1.7.0`
   - `catalog.vitest`: `5.1.0` (clears `@effect/vitest@4.2.0` and `@effect/doctest@4.2.0` Vitest 5 peer ranges)
   - `overrides.vite: "catalog:"` and `overrides.vitest: "catalog:"`, with `peerDependencyRules` allowing `vite: "*"`
2. **CLI migration (`vite` → `vp`):**
   - Migrated `apps/web`, `apps/gamebuilder`, `packages/{ui,effect-acp,effect-3d,voice}`, and `apps/web/examples/mcp/react-app` scripts from `vite` to `vp` (`vp dev`, `vp build`, `vp preview`).
   - Updated `apps/desktop/script/build.ts` to resolve `node_modules/.bin/vp` (with fallback to `vite/bin/vite.js`) when building `apps/web/dist/app`.
   - Upgraded `apps/web/examples/mcp/react-app` to `@vitejs/plugin-react@^6.0.1` (Vite 8 compatible) and migrated both MCP example packages to `catalog:` refs.
3. **Root `vite.config.ts` & workspace tasks:**
   - Added root `vite.config.ts` configuring `fmt` (Oxfmt), `lint` (Oxlint), and cached `run.tasks` (`vp:build:packages`, `vp:build:web`, `vp:build:mobile`, `vp:build:desktop`, `vp:build:gamebuilder`, `vp:lint`) with explicit `dependsOn` ordering so `packages/{ui,effect-acp,effect-3d,voice}` build `dist/` before downstream `vp build` invocations.
   - Added root convenience scripts (`pnpm build:packages`, `pnpm fmt`, `pnpm fmt:fix`, `pnpm lint`, `pnpm lint:fix`) while preserving every existing `pnpm` script and custom architectural guardrail (`check:ui`, `check:arch`, `check:public-boundary`, `check:native-bridges`).
4. **Downstream note (`OpenAgentsInc/openagents.com`):**
   - When bumping `vendor/openagents` past `#14341`, sync `catalog.vite`, `catalog.vite-plus`, and `catalog.vitest` (plus `vite-plus` in root devDependencies) in `openagents.com/pnpm-workspace.yaml`.

## Note on `@effect/language-service`

- `@effect/language-service` remains configured in `tsconfig.base.json` (for full IDE diagnostics) and via on-demand `pnpm effect:diagnostics --project <tsconfig>`.
- Global `effect-language-service patch` is intentionally omitted from `prepare` because patching `_tsc.js` exhausts Node's 4 GB heap during `apps/web` `tsc --noEmit` (`#14331`).
