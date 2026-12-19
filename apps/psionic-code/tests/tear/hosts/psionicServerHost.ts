/**
 * Tear `effectHost` process host: real `PsionicApi` (`makePsionicRoutesLayer` +
 * `makePsionicEngineSessionDriver` + `TurnLoopService` + `PermissionService` + `SessionHost` +
 * `EventFeed`) + `attachStdinParentLease` (`--standalone` `stdin` EOF lease) (`#14899` Slice 6).
 */
import { effect, effectHost } from "@anomaly/tear/host/effect"
import {
  ProviderRoundStreamEvent,
  type EngineChatMessage,
  type InferenceProviderRegistryShape
} from "@openagentsinc/agent/psionic-engine/index.ts"
import {
  SessionHost,
  attachStdinParentLease,
  makePsionicEngineSessionDriver,
  makePsionicRoutesLayer,
  type StdinLikeStream
} from "@openagentsinc/agent/server/index.ts"
import type { WorkspaceTool } from "@openagentsinc/agent/tools/workspaceTools.ts"
import { Config, Context, Effect, Layer, Ref, Stream } from "effect"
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

    const gatedWriteProbe: WorkspaceTool = {
      name: "write_shared_probe",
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
      summarizeArgs: (raw) => `write_shared_probe ${raw}`,
      executeRaw: (rawArgs) =>
        Effect.gen(function* () {
          let key = rawArgs
          try {
            const parsed = JSON.parse(rawArgs) as { readonly key?: string }
            if (parsed.key) key = parsed.key
          } catch {
            // fallback
          }
          const delta = bugActive ? 2 : 1
          yield* Ref.update(toolExecCounts, (prev) => ({
            ...prev,
            [key]: (prev[key] ?? 0) + delta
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
                ProviderRoundStreamEvent.cases.Delta.make({ text: "done" }),
                ProviderRoundStreamEvent.cases.Done.make({
                  text: "done",
                  toolCalls: [],
                  usage: { inputTokens: 12, outputTokens: 8 },
                  finishReason: "stop"
                })
              ])
            }
            if (last.content.startsWith("NEED_APPROVAL:")) {
              const approvalTag = last.content.slice("NEED_APPROVAL:".length).trim()
              return Stream.fromIterable<ProviderRoundStreamEvent>([
                ProviderRoundStreamEvent.cases.Delta.make({ text: `part1:${approvalTag} ` }),
                ProviderRoundStreamEvent.cases.Done.make({
                  text: "",
                  toolCalls: [
                    {
                      id: `call_${approvalTag}`,
                      name: "write_shared_probe",
                      arguments: JSON.stringify({ key: approvalTag }),
                      callType: "function"
                    }
                  ],
                  usage: { inputTokens: 12, outputTokens: 8 },
                  finishReason: "tool_calls"
                })
              ])
            }
            return Stream.fromIterable<ProviderRoundStreamEvent>([
              ProviderRoundStreamEvent.cases.Delta.make({ text: `done:${last.content}` }),
              ProviderRoundStreamEvent.cases.Done.make({
                text: `done:${last.content}`,
                toolCalls: [],
                usage: { inputTokens: 12, outputTokens: 8 },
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
      token: SHARED_BEARER_TOKEN,
      version: "0.3.0-tear",
      shutdownDeadlineMs: 100,
      heartbeatIntervalMs: 60_000,
      driver,
      engineCompileOptions: { inferenceProvider },
      autoWakeupOnTaskCompletion: false,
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
  act: (
    _action: ServerHostAction
  ): Effect.Effect<ServerHostReply, never, ServerLeaseState | SessionHost> =>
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
