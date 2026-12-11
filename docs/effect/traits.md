# Effect & Effect UI Traits

Reusable coding-taste rules for Effect v4 and Effect UI (`effect/ui`) live in `.agents/traits/*.md`.

- **Upstream collection:** [`devinjameson/effect-traits`](https://github.com/devinjameson/effect-traits) (for [Traits](https://traits.sh/) by Crosshatch Labs)
- **Pinned commit:** `b942010e65171576c8814fa8d222249912c6f3e2`
- **Adopted:** 42 rules copied verbatim into `.agents/traits/`
- **Intentionally skipped (2 rules):**
  - `import-modules-as-namespaces` — OpenAgents uses standard named exports across workspace packages.
  - `import-folders-through-barrels` — OpenAgents uses `@openagentsinc/*` package subpath exports instead of `#` folder barrel aliases.

## Updating

Pick a newer commit in `devinjameson/effect-traits`, review diffs for adopted files in `.agents/traits/`, and update the pinned commit above in the same commit.
