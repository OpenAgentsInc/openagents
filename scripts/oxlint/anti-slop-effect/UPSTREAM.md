# Vendored `anti-slop-effect` Oxlint Plugin

- **Upstream:** `dmmulroy/anti-slop` (`src/effect/`)
- **Commit:** `63dbb09f73438e550a6991dc6d778f979ffbf183`
- **License:** MIT
- **Why vendored:** Per upstream guidance, generic anti-slop rules are covered by `@cloudflare/oxlint-config/vite-plus`, while Effect-specific rules (`no-manual-effect-error-tag`, `no-manual-tag-comparison`, `no-manual-tagged-construction`, `no-service-constructor-imports`, `prefer-effect-match`) are vendored locally for Vite+ Oxlint (`lint.jsPlugins` in root `vite.config.ts`).
