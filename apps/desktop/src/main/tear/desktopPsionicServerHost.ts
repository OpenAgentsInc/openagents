/**
 * Tear `effectHost` server process for Desktop Local <-> Cloud handoff system test:
 * runs real `makePsionicRoutesLayer` + `makePsionicEngineSessionDriver` (`TurnLoopService` +
 * `PermissionService` + `StreamingToolExecutorService`) + `SessionHost` + `EventFeed`
 * from `@openagentsinc/agent` (`#14899` Slice 6).
 */
import { effect, effectHost } from "@anomaly/tear/host/effect"
import {
  ProviderRoundStreamEvent,
  type EngineChatMessage,
  type InferenceProviderRegistryShape
} from "@openagentsinc/agent/psionic-engine/index.ts"
import {
  SessionHost,
  makePsionicEngineSessionDriver,
  makePsionicRoutesLayer
} from "@openagentsinc/agent/server/index.ts"
import type { WorkspaceTool } from "@openagentsinc/agent/tools/workspaceTools.ts"
import { Context, Effect, Layer, Ref, Stream } from "effect"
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

    const gatedWriteProbe: WorkspaceTool = {
      name: "write_handoff_probe",
      description: "Mutating probe gated by PermissionService under ask mode.",
      origin: "builtin",
      parameters: {
        type: "object",
        properties: { key: { type: "string" } },
        required: ["key"]
      },
      readOnly: false,
      concurrencySafe: false,
      destructive: true,
      isEnabled: () => true,
      isReadOnly: () => false,
      isConcurrencySafe: () => false,
      isDestructive: () => true,
      summarizeArgs: (raw) => `write_handoff_probe ${raw}`,
      executeRaw: (rawArgs) =>
        Effect.gen(function* () {
          let key = rawArgs
          try {
            const parsed = JSON.parse(rawArgs) as { readonly key?: string }
            if (parsed.key) key = parsed.key
          } catch {
            // fallback
          }
          yield* Ref.update(toolExecCounts, (prev) => ({
            ...prev,
            [key]: (prev[key] ?? 0) + 1
          }))
          return {
            ok: true,
            mutated: true,
            preview: `wrote:${key}`,
            content: `ok:${key}`
          }
        })
    }

    const inferenceProvider: InferenceProviderRegistryShape = {
      streamRaw: () => Stream.empty,
      prewarmPrefix: () => Effect.void,
      abortPrewarm: () => Effect.void,
      streamRound: (req) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const msgs = req.messages as ReadonlyArray<EngineChatMessage>
            const last = msgs[msgs.length - 1]
            yield* Effect.yieldNow
            if (!last || last.role === "tool") {
              return Stream.fromIterable<ProviderRoundStreamEvent>([
                ProviderRoundStreamEvent.cases.Delta.make({ text: "ok" }),
                ProviderRoundStreamEvent.cases.Done.make({
                  text: "ok",
                  toolCalls: [],
                  usage: { inputTokens: 10, outputTokens: 6 },
                  finishReason: "stop"
                })
              ])
            }
            if (last.content.startsWith("NEED_APPROVAL:")) {
              const approvalTag = last.content.slice("NEED_APPROVAL:".length).trim()
              return Stream.fromIterable<ProviderRoundStreamEvent>([
                ProviderRoundStreamEvent.cases.Delta.make({ text: `desktop-${approvalTag}` }),
                ProviderRoundStreamEvent.cases.Done.make({
                  text: "",
                  toolCalls: [
                    {
                      id: `call_${approvalTag}`,
                      name: "write_handoff_probe",
                      arguments: JSON.stringify({ key: approvalTag }),
                      callType: "function"
                    }
                  ],
                  usage: { inputTokens: 10, outputTokens: 6 },
                  finishReason: "tool_calls"
                })
              ])
            }
            return Stream.fromIterable<ProviderRoundStreamEvent>([
              ProviderRoundStreamEvent.cases.Delta.make({ text: `ok:${last.content}` }),
              ProviderRoundStreamEvent.cases.Done.make({
                text: `ok:${last.content}`,
                toolCalls: [],
                usage: { inputTokens: 10, outputTokens: 6 },
                finishReason: "stop"
              })
            ])
          })
        )
    }

    const driver = makePsionicEngineSessionDriver({
      defaultModel: "local/pq4a",
      defaultProvider: "psionic-pq4a",
      defaultBaseUrl: "http://127.0.0.1:8093/v1",
      defaultPermissionMode: "ask",
      extraTools: [gatedWriteProbe]
    })

    const routes = makePsionicRoutesLayer({
      token: DESKTOP_HANDOFF_TOKEN,
      version: "0.3.0-tear-desktop",
      shutdownDeadlineMs: 100,
      heartbeatIntervalMs: 60_000,
      driver,
      engineCompileOptions: { inferenceProvider },
      autoWakeupOnTaskCompletion: false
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
