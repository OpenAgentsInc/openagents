/**
 * Tear `effectHost` process host: real `PsionicApi` (`makePsionicRoutesLayer` + `SessionHost` +
 * `EventFeed`) + `attachStdinParentLease` (`--standalone` `stdin` EOF lease).
 */
import { effect, effectHost } from "@anomaly/tear/host/effect"
import {
  SessionHost,
  attachStdinParentLease,
  makePsionicRoutesLayer,
  type PsionicSessionDriver,
  type StdinLikeStream
} from "@openagentsinc/agent/server/index.ts"
import { Config, Context, Effect, Layer, Ref } from "effect"
import { HttpRouter } from "effect/http"

export const SHARED_SESSION_ID = "ses_handoff_shared"
export const SHARED_BEARER_TOKEN = "tear_handoff_bearer_token"

export type ServerHostAction = { readonly kind: "closeStdinLease" }
export type ServerHostReply = { readonly kind: "closeStdinLease"; readonly shuttingDown: boolean }

export interface ServerHostSnapshot {
  readonly shuttingDown: boolean
  readonly sessionExists: boolean
  readonly sessionStatus: string
  readonly latestSeq: number
  readonly pendingApprovalIDs: readonly string[]
  readonly maxToolExecutionsPerApproval: number
}

class SimulatedParentStdin implements StdinLikeStream {
  readableEnded = false
  destroyed = false
  private readonly listeners = new Set<() => void>()

  once(_event: "end" | "close" | "error", listener: () => void): void {
    if (this.readableEnded || this.destroyed) {
      listener()
      return
    }
    this.listeners.add(listener)
  }

  off(_event: "end" | "close" | "error", listener: () => void): void {
    this.listeners.delete(listener)
  }

  triggerEof(): void {
    if (this.readableEnded) return
    this.readableEnded = true
    this.destroyed = true
    for (const fn of [...this.listeners]) {
      this.listeners.delete(fn)
      fn()
    }
  }
}

class ServerLeaseState extends Context.Service<
  ServerLeaseState,
  {
    readonly stdin: SimulatedParentStdin
    readonly toolExecCounts: Ref.Ref<Readonly<Record<string, number>>>
  }
>()("tear/PsionicServerLeaseState") {}

const ServerLeaseLayer = Layer.unwrap(
  Effect.gen(function* () {
    const plantedBug = yield* Config.String("PLANTED_BUG").pipe(Config.withDefault(""))
    const envBug = yield* Config.String("TEAR_PLANT_BUG").pipe(Config.withDefault(""))
    const bugActive = plantedBug === "double-approval-and-dup-seq" || envBug === "1"

    const stdin = new SimulatedParentStdin()
    const toolExecCounts = yield* Ref.make<Readonly<Record<string, number>>>({})

    const driver: PsionicSessionDriver = {
      createSession: (ctx) =>
        Effect.succeed({
          getModel: () => ctx.request.model ?? "local/pq4a",
          getProvider: () => "psionic-pq4a",
          getBaseUrl: () => "http://127.0.0.1:8093/v1",
          getPermissionMode: () => ctx.request.permissionMode ?? "ask",
          runTurn: (turnCtx) =>
            Effect.gen(function* () {
              yield* turnCtx.emitTurnEvent({
                _tag: "Delta",
                text: `turn-${turnCtx.turnNumber}-part1 `
              })
              yield* Effect.yieldNow

              if (turnCtx.prompt.startsWith("NEED_APPROVAL:")) {
                const approvalID = turnCtx.prompt.slice("NEED_APPROVAL:".length).trim()
                const settled = yield* turnCtx.requestApproval({
                  approvalID,
                  toolName: "write",
                  summary: `write ${approvalID}.txt`,
                  rawArgs: JSON.stringify({ filePath: `${approvalID}.txt` }),
                  kind: "permission"
                })
                if (settled.decision === "allow" || settled.decision === "allow-session") {
                  yield* Ref.update(toolExecCounts, (prev) => ({
                    ...prev,
                    [approvalID]: (prev[approvalID] ?? 0) + 1
                  }))
                  // If planted bug allowed a second settlement, simulate duplicate side-effect check
                  if (bugActive) {
                    yield* Ref.update(toolExecCounts, (prev) => ({
                      ...prev,
                      [approvalID]: (prev[approvalID] ?? 0) + 1
                    }))
                  }
                  yield* turnCtx.emitTurnEvent({
                    _tag: "ToolCallResult",
                    id: approvalID,
                    name: "write",
                    ok: true
                  })
                }
              } else {
                yield* turnCtx.emitTurnEvent({
                  _tag: "Delta",
                  text: `turn-${turnCtx.turnNumber}-part2`
                })
              }

              const usage = { inputTokens: 12, outputTokens: 8 }
              if (!turnCtx.signal.aborted) {
                yield* turnCtx.emitTurnEvent({
                  _tag: "Done",
                  text: "done",
                  usage
                })
              }
              return { text: "done", usage }
            })
        })
    }

    const routes = makePsionicRoutesLayer({
      token: SHARED_BEARER_TOKEN,
      version: "0.2.0-tear",
      shutdownDeadlineMs: 100,
      heartbeatIntervalMs: 60_000,
      driver,
      plantBug: bugActive ? "allow-double-approval" : undefined
    })

    const leaseHook = Layer.effectDiscard(
      Effect.gen(function* () {
        const host = yield* SessionHost
        yield* attachStdinParentLease(() => host.beginShutdown(50), stdin)
      })
    )

    const stateService = Layer.succeed(
      ServerLeaseState,
      ServerLeaseState.of({ stdin, toolExecCounts })
    )

    return HttpRouter.serve(routes, {
      disableLogger: true,
      disableListenLog: true
    }).pipe(
      Layer.provideMerge(routes),
      Layer.merge(leaseHook.pipe(Layer.provide(routes))),
      Layer.merge(stateService)
    )
  })
)

export const psionicServerHost = effectHost({
  runtime: effect({ patchBuiltins: true }),
  layer: (tear) =>
    ServerLeaseLayer.pipe(
      Layer.provide(tear.httpServer),
      Layer.provide(tear.httpClient),
      Layer.provideMerge(tear.runtime)
    ),
  env: ({ bug }) => ({
    PLANTED_BUG: bug ?? "",
    TEAR_PLANT_BUG: process.env["TEAR_PLANT_BUG"] ?? ""
  }),
  act: (_action: ServerHostAction): Effect.Effect<ServerHostReply, never, ServerLeaseState | SessionHost> =>
    Effect.gen(function* () {
      const lease = yield* ServerLeaseState
      const host = yield* SessionHost
      lease.stdin.triggerEof()
      for (let i = 0; i < 4; i += 1) {
        yield* Effect.yieldNow
      }
      return {
        kind: "closeStdinLease" as const,
        shuttingDown: host.isShuttingDown()
      }
    }),
  observe: (): Effect.Effect<ServerHostSnapshot, never, ServerLeaseState | SessionHost> =>
    Effect.gen(function* () {
      const host = yield* SessionHost
      const lease = yield* ServerLeaseState
      const sessOpt = yield* host.getSession(SHARED_SESSION_ID).pipe(Effect.option)
      const counts = yield* Ref.get(lease.toolExecCounts)
      const maxExec = Object.values(counts).reduce((acc, n) => Math.max(acc, n), 0)
      if (sessOpt._tag === "None") {
        return {
          shuttingDown: host.isShuttingDown(),
          sessionExists: false,
          sessionStatus: "missing",
          latestSeq: 0,
          pendingApprovalIDs: [],
          maxToolExecutionsPerApproval: maxExec
        }
      }
      const s = sessOpt.value
      return {
        shuttingDown: host.isShuttingDown(),
        sessionExists: true,
        sessionStatus: s.status,
        latestSeq: s.latestSeq,
        pendingApprovalIDs: s.pendingApprovals.map((p) => p.approvalID),
        maxToolExecutionsPerApproval: maxExec
      }
    })
})

if (import.meta.main) {
  await psionicServerHost.serve()
}
