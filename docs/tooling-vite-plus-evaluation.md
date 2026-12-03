# `vite-plus` (`vp`) Compatibility Evaluation (OpenAgents Monorepo)

- **Issue:** `OpenAgentsInc/openagents#14331`
- **Date:** 2026-12-03
- **Environment:** Node `v24.13.1`, pnpm `v12.14.0`, `typescript@5.9.3`, `effect@4.2.0`, `electron-vite@6.0.0`, `vitest@4.1.12`
- **Evaluated versions:** `vite-plus@1.7.0` (`@voidzero-dev/vite-plus-core@8.3.8000`, `oxlint@1.94.0`, `oxfmt@0.79.0`, `vitest@5.1.0`) and npm metadata for `vite-plus@1.9.0` (`@voidzero-dev/vite-plus-core@8.4.0`, `vitest@5.1.2`, `tsrs@7.1.0-beta.tsrs7`).
- **Decision:** **Defer `vite-plus` global adoption in the monorepo for now.** Keep standard `vite` (`^8.3.0`, resolved `8.4.0`) in `pnpm-workspace.yaml`'s `catalog:` so every workspace build (`apps/web`, `apps/desktop`, `packages/*`) and downstream consumer script stays 100% green.

## Empirical Test Matrix (`vite-plus@1.7.0` + `overrides.vite: npm:@voidzero-dev/vite-plus-core@8.3.8000`)

| Check | Command | Result | Details |
| --- | --- | --- | --- |
| Lockfile & supply-chain policy (`1.7.0`) | `pnpm install` | **PASS** (3.8s) | `1.7.0` (published 2026-11-17) passes pnpm 12 supply-chain policy; `1.9.0` (published 2026-12-03) would require `minimumReleaseAgeExclude` entries across 15+ transitive/platform packages. |
| CLI version | `pnpm exec vp --version` | **PASS** | Reported `vp v1.7.0` (`vite v8.3.8`, `rolldown v1.2.19`, `vitest v5.1.0`, `oxfmt v0.79.0`, `oxlint v1.94.0`, `tsrs v7.1.0-beta.tsrs2`, `tsdown v0.23.4`). |
| Desktop (`electron-vite@6.0.0`) | `pnpm --dir apps/desktop exec electron-vite build` | **PASS** | Main (`out/main/index.js`, 616ms) and preload (`out/preload/index.cjs`, 46ms) built cleanly against `@voidzero-dev/vite-plus-core@8.3.8000`. |
| Desktop tests | `pnpm --dir apps/desktop test` | **PASS** | 9/9 files, 78/78 tests passed (4.42s). |
| Doctest (`@effect/doctest@4.2.0`) | `pnpm doctest` | **PASS** | 1/1 file passed (288ms). |
| Oxlint via `vp lint` | `pnpm exec vp lint packages/shared/src` | **PASS** | 85 files linted with 96 rules in 25ms (0 errors, 17 warnings). |
| Web build (`HtmlServerVite`) via `vite` | `pnpm --dir apps/web build` | **FAIL (exit 127)** | `sh: vite: command not found` — `@voidzero-dev/vite-plus-core` ships **no `vite` CLI binary** (`bin: undefined`). |
| Mobile web build via `vite` | `pnpm --dir apps/web build:mobile` | **FAIL (exit 127)** | `sh: vite: command not found`. |
| Package library builds (`vite build`) | `pnpm test:packages` | **FAIL (exit 127)** | `packages/shared`, `packages/ui`, and `packages/agent` passed; `packages/effect-acp`, `packages/effect-3d`, and `packages/voice` failed because their `build`/`test` scripts invoke `vite build`. |
| Web build via `vp build` directly | `(cd apps/web && ../../node_modules/.bin/vp build)` | **FAIL (904ms)** | `Error: [vite+]: Rolldown failed to resolve import "@openagentsinc/effect-acp" from ".../apps/web/src/acp/compat.ts"` inside `HtmlServerVite.js:345` because `packages/effect-acp` `dist/` was not built (its `vite build` failed) and `vp build` resolved package `import` conditions rather than pre-built workspace artifacts. |
| Peer dependency audit | `pnpm peers check` | **WARN (conflicts)** | 1. `vitest@4.1.12` conflicts with `vite-plus`'s bundled `@vitest/browser-preview@5.1.0` (`Wanted: 4.1.12`, `Installed: 5.1.0`). 2. Global `overrides.vite: "catalog:"` forces `vite@8.3.8000` into `apps/web/examples/mcp/react-app` whose `@vitejs/plugin-react@4.7.0` requires Vite `4–7`. |

## Root Causes Blocking Drop-In Adoption

1. **Missing `vite` binary in `@voidzero-dev/vite-plus-core`:**
   `vite-plus` expects every package to invoke `vp` instead of `vite`. Overriding `vite` to `npm:@voidzero-dev/vite-plus-core@8.3.8000` strips the `vite` bin across all 11 workspace projects, breaking `apps/web` (`dev`, `build`, `build:app`, `build:mobile`), `packages/{ui,effect-acp,effect-3d,voice}` (`build`, `test`, `dev`), and external tooling expecting `vite`.
2. **Vitest 4 vs. Vitest 5 version split:**
   `vite-plus@1.7.0+` bundles `vitest@5.1.x` and `@vitest/*@5.1.x`, whereas the workspace currently pins `vitest@4.1.x` (`apps/web`, `apps/desktop`, and all 6 `packages/*`). Adopting `vite-plus` cleanly requires upgrading the workspace `vitest` catalog entry to `^5.1.0` (which will also satisfy `@effect/vitest@4.2.0` and `@effect/doctest@4.2.0`'s `>=5.0.0 <6.0.0` peer ranges) and validating all `apps/web` + `convex-test` suites on Vitest 5.
3. **Example package Vite 6 pin:**
   `apps/web/examples/mcp/react-app` uses `@vitejs/plugin-react@^4.3.4` (`vite: ^6.2.0`), which emits unmet peer warnings under a global `overrides.vite` to Vite 8.

## Recommended Path to Revisit `vite-plus`

When the team is ready to adopt `vp` workspace-wide in a dedicated migration PR:

1. Upgrade `catalog.vitest` from `^4.1.0` to `^5.1.0` and verify `convex-test`, `happy-dom`, and all `apps/web` + `apps/desktop` test suites on Vitest 5.
2. Migrate package scripts (`apps/web`, `packages/{ui,effect-acp,effect-3d,voice}`) from `vite ...` to `vp ...` (and bump `apps/web/examples/mcp/react-app` to a Vite 8-compatible React plugin or exclude it from the root override).
3. Ensure workspace packages with `dist/` exports (`@openagentsinc/effect-acp`, `@openagentsinc/effect-3d`, `@openagentsinc/voice`) build before `apps/web`'s `vp build` (or declare `dependsOn` tasks in root `vite.config.ts`).
4. Note also on `@effect/language-service`: adding `effect-language-service patch` to root `prepare` caused `apps/web`'s `tsc --noEmit` to exhaust Node's 4 GB heap (`FATAL ERROR: Ineffective mark-compacts near heap limit`, exit 134 after 78s). Keeping `@effect/language-service` configured in `tsconfig.base.json` (for full IDE support) + an on-demand `pnpm effect:diagnostics --project <tsconfig>` script avoids CI/Vercel OOMs while preserving full diagnostics.
