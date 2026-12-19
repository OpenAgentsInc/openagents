/**
 * Tear `effectHost` server process for Desktop Local <-> Cloud handoff system test:
 * runs real `makePsionicRoutesLayer` + `SessionHost` + `EventFeed` from `@openagentsinc/agent`.
 */
import { effect, effectHost } from "@anomaly/tear/host/effect"
import {
  SessionHost,
  makePsionicRoutesLayer,
  type PsionicSessionDriver
} from "@openagentsinc/agent/server/index.ts"
import { Context, Effect, Layer, Ref } from "effect"
import { HttpRouter } from "effect/http"

export const DESKTOP_HANDOFF_SESSION_ID = "ses_desktop_handoff"
export const DESKTOP_HANDOFF_TOKEN = "oa_desktop_handoff_token"

export interface DesktopServerSnapshot {
  readonly sessionExists: boolean
  readonly latestSeq: number
  readonly pendingApprovalIDs: readonly string[]
  readonly maxToolExecutionsPerApproval: number
}

class DesktopServerState extends Context.Service<
  DesktopServerState,
  { readonly toolExecCounts: Ref.Ref<Readonly<Record<string, number>>> }
>()("tear/DesktopServerState") {}

const DesktopServerLayer = Layer.unwrap(
  Effect.gen(function* () {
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
                text: `desktop-turn-${turnCtx.turnNumber}`
              })
              yield* Effect.yieldNow

              if (turnCtx.prompt.startsWith("NEED_APPROVAL:")) {
                const approvalID = turnCtx.prompt.slice("NEED_APPROVAL:".length).trim()
                const settled = yield* turnCtx.requestApproval({
                  approvalID,
                  toolName: "write",
                  summary: `write ${approvalID}`,
                  rawArgs: JSON.stringify({ filePath: `${approvalID}.txt` }),
                  kind: "permission"
                })
                if (settled.decision === "allow" || settled.decision === "allow-session") {
                  yield* Ref.update(toolExecCounts, (prev) => ({
                    ...prev,
                    [approvalID]: (prev[approvalID] ?? 0) + 1
                  }))
                  yield* turnCtx.emitTurnEvent({
                    _tag: "ToolCallResult",
                    id: approvalID,
                    name: "write",
                    ok: true
                  })
                }
              }

              const usage = { inputTokens: 10, outputTokens: 6 }
              if (!turnCtx.signal.aborted) {
                yield* turnCtx.emitTurnEvent({
                  _tag: "Done",
                  text: `ok:${turnCtx.turnNumber}`,
                  usage
                })
              }
              return { text: `ok:${turnCtx.turnNumber}`, usage }
            })
        })
    }

    const routes = makePsionicRoutesLayer({
      token: DESKTOP_HANDOFF_TOKEN,
      version: "0.2.0-tear-desktop",
      shutdownDeadlineMs: 100,
      heartbeatIntervalMs: 60_000,
      driver
    })

    const stateService = Layer.succeed(
      DesktopServerState,
      DesktopServerState.of({ toolExecCounts })
    )

    return HttpRouter.serve(routes, {
      disableLogger: true,
      disableListenLog: true
    }).pipe(
      Layer.provideMerge(routes),
      Layer.merge(stateService)
    )
  })
)

export const desktopPsionicServerHost = effectHost({
  runtime: effect({ patchBuiltins: true }),
  layer: (tear) =>
    DesktopServerLayer.pipe(
      Layer.provide(tear.httpServer),
      Layer.provide(tear.httpClient),
      Layer.provideMerge(tear.runtime)
    ),
  observe: (): Effect.Effect<DesktopServerSnapshot, never, SessionHost | DesktopServerState> =>
    Effect.gen(function* () {
      const host = yield* SessionHost
      const state = yield* DesktopServerState
      const sessOpt = yield* host.getSession(DESKTOP_HANDOFF_SESSION_ID).pipe(Effect.option)
      const counts = yield* Ref.get(state.toolExecCounts)
      const maxExec = Object.values(counts).reduce((m, c) => (c > m ? c : m), 0)
      if (sessOpt._tag === "None") {
        return {
          sessionExists: false,
          latestSeq: 0,
          pendingApprovalIDs: [],
          maxToolExecutionsPerApproval: maxExec
        }
      }
      const s = sessOpt.value
      return {
        sessionExists: true,
        latestSeq: s.latestSeq,
        pendingApprovalIDs: s.pendingApprovals.map((p) => p.approvalID),
        maxToolExecutionsPerApproval: maxExec
      }
    })
})

if (import.meta.main) {
  await desktopPsionicServerHost.serve()
}
