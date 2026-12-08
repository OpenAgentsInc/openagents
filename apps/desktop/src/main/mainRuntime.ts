// Firm reason: 6 (Root Effect v4 ManagedRuntime and thin IPC execution boundary for Electron main #14507).
import { Context, Effect, Layer, ManagedRuntime } from "effect"
import type { DesktopRuntime } from "./desktopRuntime.ts"
import { DesktopIpcError, serializeDesktopIpcError } from "./effectErrors.ts"
import {
  DesktopLoggerService,
  makeDesktopLoggerLayer
} from "./logging.ts"

export class DesktopMainRuntimeService extends Context.Service<
  DesktopMainRuntimeService,
  DesktopRuntime
>()("@openagentsinc/desktop/DesktopMainRuntimeService") {}

export type DesktopMainServices = DesktopMainRuntimeService | DesktopLoggerService

export type DesktopMainManagedRuntime = ManagedRuntime.ManagedRuntime<
  DesktopMainServices,
  never
>

export interface CreateDesktopMainManagedRuntimeOptions {
  readonly acquireRuntime: () => DesktopRuntime
  readonly releaseRuntime: (rt: DesktopRuntime) => Promise<void> | void
}

/**
 * Creates the root Electron main `ManagedRuntime` composed from the Effect
 * `Logger` layer (`DesktopLoggerService`) and the scoped `DesktopMainRuntimeService`.
 *
 * Calling `managedRuntime.dispose()` (wired to Electron `app.on("before-quit")`)
 * runs all `Effect.acquireRelease` teardown finalizers deterministically (#14507).
 */
export function createDesktopMainManagedRuntime(
  options: CreateDesktopMainManagedRuntimeOptions
): DesktopMainManagedRuntime {
  let cachedRuntime: DesktopRuntime | null = null
  const getOrCreate = (): DesktopRuntime => {
    if (!cachedRuntime) {
      cachedRuntime = options.acquireRuntime()
    }
    return cachedRuntime
  }

  const runtimeLayer = Layer.effect(
    DesktopMainRuntimeService,
    Effect.acquireRelease(
      Effect.sync(() => getOrCreate()),
      (rt) =>
        Effect.tryPromise({
          try: async () => {
            await options.releaseRuntime(rt)
          },
          catch: (err) =>
            new DesktopIpcError({
              code: "runtime_dispose_failed",
              message: err instanceof Error ? err.message : String(err)
            })
        }).pipe(
          Effect.catch((err) =>
            Effect.logWarning("DesktopMainRuntimeService release failed", {
              reason: err.message
            })
          )
        )
    )
  )

  const loggerLayer = Layer.unwrap(
    Effect.sync(() => makeDesktopLoggerLayer(getOrCreate().logger))
  )

  return ManagedRuntime.make(Layer.mergeAll(loggerLayer, runtimeLayer))
}

/**
 * Thin `ipcMain.handle(...)` Effect boundary adapter that executes an Effect
 * handler inside the root `ManagedRuntime` and uniformly serializes tagged
 * Effect errors into `{ ok: false, error, errorTag?, errorCode? }` (#14507).
 */
export function runDesktopIpcEffect<R>(
  managedRuntime: ManagedRuntime.ManagedRuntime<R, never>,
  method: string,
  effect: Effect.Effect<Record<string, unknown>, DesktopIpcError, R>
): Promise<Record<string, unknown>> {
  return managedRuntime.runPromise(
    effect.pipe(
      Effect.withSpan("desktop.ipc.invoke", { attributes: { method } }),
      Effect.catch((err) =>
        Effect.logWarning(`Desktop IPC "${method}" failed: ${err.message}`).pipe(
          Effect.as(serializeDesktopIpcError(err) as unknown as Record<string, unknown>)
        )
      ),
      Effect.catchDefect((defect) =>
        Effect.logError(`Desktop IPC "${method}" defect`, defect).pipe(
          Effect.as(serializeDesktopIpcError(defect) as unknown as Record<string, unknown>)
        )
      )
    )
  )
}
