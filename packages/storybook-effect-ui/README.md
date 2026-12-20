# `@openagentsinc/storybook-effect-ui`

Native Effect v4 (`effect/ui` / `effect/ui/html`) Storybook `WebRenderer`, `@storybook/builder-vite` framework preset, runtime `Schema.Struct` Controls enhancer, and zero-rewrite `defineStories` indexer.

## Architecture

- **`src/render.ts`**: Mounts both stateless `(h, args, ctx) => View` primitives and stateful `Html.component` definitions through `BrowserHost.mountEffect(..., { head: false, key })` inside a closeable Effect `Scope`. Live Control edits (`forceRemount: false`) invoke `root.setProps(...)` in-place so internal `Model` state, active fibers, focus, and popovers survive without DOM teardown.
- **`src/schemaArgTypes.ts`**: Introspects `Html.component` `definition.props.fields` (`SchemaAST`) and `defineStories` `Controls` at runtime to synthesize Storybook `argTypes` (`inline-radio`, `select`, `boolean`, `number`, `text`).
- **`src/defineStoriesIndexer.ts` & `src/defineStoriesRuntime.ts`**: Indexes and compiles existing `@openagentsinc/ui` `defineStories({...})` modules into CSF exports, combinatoric `Matrix` grids, and Darklit `countStoryWords` word-budget telemetry without modifying `packages/ui`.
