---
name: effuse-services-and-layers
description: Design modular Effect 4.2.0 domain services, acyclic Layer graphs, Schema.TaggedError domain errors, and Effect.Config modules in Effuse.
---

# Effuse Services & Layers

Consult the offline services, configuration, and errors guides first:

```sh
node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs services
node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs configuration
node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs errors
```

## Service & Layer Discipline

1. **Zero Ambient Globals**:
   - Declare every domain service via `class MyService extends Context.Service<MyService, MyServiceShape>()("app/services/MyService") {}`.
   - Never store request state in module-level variables or thread-local stores.
2. **Explicit Construction (`Layer.sync` / `Layer.effect` / `Layer.scoped`)**:
   - Acquire dependencies inside `Layer.effect` (`const db = yield* Db`) and wrap methods with `Effect.fn("MyService.methodName")` for automatic span attribution.
   - Use `Layer.scoped` + `Effect.acquireRelease` for pools, sockets, or background fibers so `SERVER_SHUTDOWN_TIMEOUT` drains them in reverse LIFO order.
3. **Typed Error Channels (`Schema.TaggedError`)**:
   - Model recoverable business failures as `Schema.TaggedError` classes and map custom HTTP status codes in `ErrorHandler.define`.
4. **Isolated Configuration (`Effect.Config`)**:
   - Read custom settings via `Config` + `ConfigProvider` and pass explicit `env` maps in `EffuseApp.define({ env })` during parallel tests.
