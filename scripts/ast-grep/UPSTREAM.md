# Vendored Effect v4 `ast-grep` Rules

- **Upstream:** `anomalyco/opencode` (`script/ast-grep/`)
- **Commit:** `611984b6515cc60204ed56f1da0eaf38427bea1f`
- **License:** MIT (Copyright (c) 2025 opencode)
- **Ported Rules (8 non-conflicting Effect v4 rules):**
  1. `no-effect-die-string`: Require `Effect.die(new Error(...))` instead of string/template literals.
  2. `no-json-parse-cast`: Prefer `Schema.fromJsonString` / `Schema.decodeUnknownEffect` over `JSON.parse(x) as T`.
  3. `no-nested-effect-service-yield`: Bind `const svc = yield* Foo.Service` instead of `(yield* Foo.Service).bar()`.
  4. `no-effect-and-then-succeed-undefined` (`+ -tsx`): Prefer `Effect.as(undefined)`.
  5. `no-effect-catch-fail` (`+ -tsx`): Prefer `Effect.mapError` / `Stream.mapError`.
  6. `no-effect-catch-succeed` (`+ -tsx`): Prefer `Effect.orElseSucceed`.
  7. `no-effect-flat-map-suspend` (`+ -tsx`): Prefer `Effect.andThen(Effect.suspend(...))`.
  8. `no-identity-pipe` (`+ -tsx`): Remove identity `(x) => x` callbacks from `.pipe(...)`.
- **Intentionally Excluded Upstream Rules:**
  - `no-star-import.yml` & `no-import-alias.yml`: OpenAgents' root `tsconfig.base.json` mandates `"namespaceImportPackages": ["effect", "@effect/*"]` (`import * as Effect from "effect/Effect"`).
  - `no-drizzle-column-name.yml` & `dialog-size.yml`: OpenAgents does not use `drizzle-orm` or `@opencode/tui` Solid dialogs.
