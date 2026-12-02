import { Context, Deferred, Effect, Layer, Option, Queue, Stream } from "effect"
import refs from "../../../confect/_generated/refs.ts"
import { isAdminEmail } from "@openagentsinc/shared/admin.ts"
import type { ConversationSummary } from "@openagentsinc/shared/cloud-wire.ts"
import {
  legacyDesktopChatToSnapshot,
  reduceWorkerEventToSnapshot,
  type WorkerFoldCounters
} from "@openagentsinc/shared/desktop-bridge.ts"
import {
  builtInEnvironments,
  DEFAULT_PREBAKED_REPOS,
  ensureBuiltInEnvironments,
  type SandboxEnvironment
} from "@openagentsinc/shared/environments.ts"
import { emptyIntrospectList, normalizeIntrospectList } from "@openagentsinc/shared/introspect.ts"
import { emptyUsageSummary, normalizeUsageSummary } from "@openagentsinc/shared/usage.ts"
import { parseWorkerLine, type SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import type {
  WorkspaceDiffResponse,
  WorkspaceFileResponse,
  WorkspaceTreeResponse
} from "@openagentsinc/shared/workspace.ts"
import {
  ApproveCommand,
  CommandAck,
  CreateConversationAck,
  CreateConversationCommand,
  EditQueuedTurnCommand,
  EnqueueTurnCommand,
  LogoutCommand,
  MagicVerifyAck,
  PromoteQueuedTurnCommand,
  RemoveQueuedTurnCommand,
  StartMagicAuthCommand,
  StartTurnCommand,
  SteerCommand,
  StopCommand,
  UpdateConversationMetaCommand,
  VerifyMagicAuthCommand
} from "../commands/SessionCommands.ts"
import {
  DesktopAccountActionCommand,
  DesktopAuthAck,
  DesktopCommandAck,
  DesktopOAuthLoginCommand,
  DesktopQueriesDesktop,
  DesktopSelectOrgCommand,
  DesktopWindowActionCommand,
  PickLocalFolderCommand,
  SetWorktreeModeCommand
} from "../queries/DesktopQueries.ts"
import { MobilePushQueriesConvexBrowser } from "../queries/MobilePushQueries.ts"
import { ProviderAccountQueriesDesktopConvex } from "../queries/ProviderAccountQueries.ts"
import {
  makeConvexSessionStream,
  SessionStream,
  type SessionStreamError
} from "../queries/SessionStream.ts"
import {
  AccountBalancesQuery,
  type AccountBalanceResult,
  AuthStatusQuery,
  type CloudConnectionStatus,
  ConversationsQuery,
  ConversationsStreamQuery,
  EnvironmentsQuery,
  fetchConversationsRest,
  fetchEnvironmentsRest,
  fetchWorkspaceDiffRest,
  fetchWorkspaceFileRest,
  fetchWorkspaceTreeRest,
  HealthQuery,
  IntrospectQuery,
  mapConvexConversations,
  mapConvexEnvironments,
  UsageSummaryQuery,
  WorkspaceDiffQuery,
  WorkspaceFileQuery,
  WorkspaceTreeQuery,
  type WorkspaceQueryError
} from "../queries/WorkspaceQueries.ts"
import { ConvexBrowserClient } from "./ConvexClientLayer.ts"
import {
  invokeDesktopRpcEffect,
  subscribeDesktopEvents,
  type DesktopBridgeEvent
} from "./DesktopBridge.ts"
import { LocalCache } from "./LocalCache.ts"
import { PlatformCapabilities } from "./PlatformCapabilities.ts"
import {
  makeResetCloudSyncCommandLayer,
  makeSharedCloudCommandsLayer,
  makeSharedCloudQueriesLayer,
  type SyncInfraOptions
} from "./SharedCloudLayers.ts"

export type DesktopSessionOrigin = "local" | "cloud"

export interface DesktopSessionProbeResult {
  readonly origin: DesktopSessionOrigin | "unknown"
  readonly localSession?: RawSessionGetResult | undefined
  readonly localError?: Error | undefined
}

type InflightOriginDeferred = Deferred.Deferred<Option.Option<DesktopSessionProbeResult>>

export interface DesktopSessionOriginRegistryApi {
  readonly markLocal: (id: string) => void
  readonly markCloud: (id: string) => void
  readonly get: (id: string) => DesktopSessionOrigin | undefined
  readonly clear: () => void
  readonly isCloudSessionId: (id: string) => boolean
  readonly isDefinitelyLocalSessionId: (id: string) => boolean
  readonly onOriginChange: (
    id: string,
    listener: (origin: DesktopSessionOrigin) => void
  ) => () => void
  readonly getInflightProbe: (id: string) => InflightOriginDeferred | undefined
  readonly setInflightProbe: (id: string, deferred: InflightOriginDeferred) => number
  readonly deleteInflightProbe: (id: string, deferred: InflightOriginDeferred) => void
  readonly isEpochCurrent: (epoch: number) => boolean
}

export const makeDesktopSessionOriginRegistry = (): DesktopSessionOriginRegistryApi => {
  const origins = new Map<string, DesktopSessionOrigin>()
  const listeners = new Map<string, Set<(origin: DesktopSessionOrigin) => void>>()
  const inflightProbes = new Map<string, InflightOriginDeferred>()
  let epoch = 0
  const normalize = (id: string): string => id.trim()

  const setOrigin = (id: string, next: DesktopSessionOrigin): void => {
    const clean = normalize(id)
    if (clean.length === 0) return
    const prev = origins.get(clean)
    origins.set(clean, next)
    if (prev !== next) {
      const set = listeners.get(clean)
      if (set) {
        for (const fn of [...set]) {
          try {
            fn(next)
          } catch {
            // isolate subscriber errors
          }
        }
      }
    }
  }

  return {
    markLocal: (id) => {
      setOrigin(id, "local")
    },
    markCloud: (id) => {
      setOrigin(id, "cloud")
    },
    get: (id) => origins.get(normalize(id)),
    clear: () => {
      epoch += 1
      origins.clear()
      inflightProbes.clear()
    },
    isCloudSessionId: (id) => {
      const clean = normalize(id)
      if (clean.length === 0) return false
      const known = origins.get(clean)
      if (known !== undefined) return known === "cloud"
      return clean.startsWith("coord_")
    },
    isDefinitelyLocalSessionId: (id) => {
      const clean = normalize(id)
      if (clean.length === 0) return true
      const known = origins.get(clean)
      if (known !== undefined) return known === "local"
      return clean === "demo" || clean.startsWith("local-")
    },
    onOriginChange: (id, listener) => {
      const clean = normalize(id)
      if (clean.length === 0) return () => {}
      let set = listeners.get(clean)
      if (!set) {
        set = new Set()
        listeners.set(clean, set)
      }
      set.add(listener)
      return () => {
        const current = listeners.get(clean)
        if (!current) return
        current.delete(listener)
        if (current.size === 0) {
          listeners.delete(clean)
        }
      }
    },
    getInflightProbe: (id) => inflightProbes.get(normalize(id)),
    setInflightProbe: (id, deferred) => {
      const clean = normalize(id)
      if (clean.length > 0) {
        inflightProbes.set(clean, deferred)
      }
      return epoch
    },
    deleteInflightProbe: (id, deferred) => {
      const clean = normalize(id)
      if (inflightProbes.get(clean) === deferred) {
        inflightProbes.delete(clean)
      }
    },
    isEpochCurrent: (candidate) => candidate === epoch
  }
}

export class DesktopSessionOriginRegistry extends Context.Service<
  DesktopSessionOriginRegistry,
  DesktopSessionOriginRegistryApi
>()("openagents/DesktopSessionOriginRegistry") {
  static readonly layer: Layer.Layer<DesktopSessionOriginRegistry> = Layer.sync(
    DesktopSessionOriginRegistry,
    () => DesktopSessionOriginRegistry.of(makeDesktopSessionOriginRegistry())
  )
}

const toStreamError = (err: unknown): SessionStreamError => ({
  _tag: "SessionStreamError",
  message: err instanceof Error ? err.message : String(err)
})

const toQueryError = (err: unknown): WorkspaceQueryError => ({
  _tag: "WorkspaceQueryError",
  message: err instanceof Error ? err.message : String(err)
})

interface RawSessionGetResult {
  readonly sessionId: string
  readonly title?: string | undefined
  readonly cwd?: string | undefined
  readonly model?: string | undefined
  readonly running?: boolean | undefined
  readonly phase?: string | null | undefined
  readonly phaseDetail?: string | null | undefined
  readonly rawChatJson?: string | null | undefined
  readonly liveLines?: ReadonlyArray<string> | undefined
}

interface RawDesktopAccountStatus {
  readonly signedIn?: boolean | undefined
  readonly email?: string | null | undefined
  readonly label?: string | undefined
  readonly orgName?: string | undefined
  readonly githubConnected?: boolean | undefined
  readonly githubLogin?: string | null | undefined
  readonly paidMsat?: number | undefined
  readonly promoMicros?: number | undefined
}

const hasLocalSessionContent = (res: RawSessionGetResult | null | undefined): boolean => {
  if (!res) return false
  if (typeof res.rawChatJson === "string" && res.rawChatJson.trim().length > 0) return true
  if (res.running === true) return true
  if (Array.isArray(res.liveLines) && res.liveLines.length > 0) return true
  if (typeof res.title === "string" && res.title.trim().length > 0) return true
  return false
}

const buildInitialSnapshot = (
  sessionId: string,
  res: RawSessionGetResult,
  counters: WorkerFoldCounters
): SessionSnapshot => {
  let snap = legacyDesktopChatToSnapshot(sessionId, res.rawChatJson, {
    title: res.title,
    cwd: res.cwd,
    model: res.model
  })
  counters.nextMsgSeq = Math.max(counters.nextMsgSeq, snap.messages.length + 1)
  if (res.liveLines && res.liveLines.length > 0) {
    for (const rawLine of res.liveLines) {
      const ev = parseWorkerLine(rawLine)
      if (ev !== null) {
        snap = reduceWorkerEventToSnapshot(snap, ev, counters)
      }
    }
  }
  if (res.running) {
    snap = {
      ...snap,
      status: snap.status === "waiting_approval" ? "waiting_approval" : "running",
      ...(res.phase !== undefined ? { phase: res.phase } : {}),
      ...(res.phaseDetail !== undefined ? { phaseDetail: res.phaseDetail } : {})
    }
  }
  return snap
}

const resolveSessionOrigin = (
  sessionId: string,
  registry: DesktopSessionOriginRegistryApi,
  convex: typeof ConvexBrowserClient.Service
): Effect.Effect<DesktopSessionProbeResult> =>
  Effect.gen(function*() {
    const clean = sessionId.trim()
    while (true) {
      if (registry.isCloudSessionId(clean)) {
        return { origin: "cloud" as const }
      }
      if (registry.isDefinitelyLocalSessionId(clean)) {
        return { origin: "local" as const }
      }
      const existing = registry.getInflightProbe(clean)
      if (existing !== undefined) {
        const awaited = yield* Deferred.await(existing)
        if (Option.isSome(awaited)) {
          return awaited.value
        }
        continue
      }

      const deferred = yield* Deferred.make<Option.Option<DesktopSessionProbeResult>>()
      const myEpoch = registry.setInflightProbe(clean, deferred)
      let completed = false

      return yield* Effect.gen(function*() {
        const localAttempt = yield* invokeDesktopRpcEffect<RawSessionGetResult>(
          "sessions.get",
          { sessionId: clean }
        ).pipe(Effect.result)

        if (localAttempt._tag === "Success" && hasLocalSessionContent(localAttempt.success)) {
          if (registry.isEpochCurrent(myEpoch) && registry.get(clean) === undefined) {
            registry.markLocal(clean)
          }
          const res: DesktopSessionProbeResult = {
            origin: registry.get(clean) ?? "local",
            localSession: localAttempt.success
          }
          completed = true
          yield* Deferred.succeed(deferred, Option.some(res)).pipe(Effect.ignore)
          return res
        }

        const conn = yield* convex.getClient()
        if (conn !== null) {
          const cloudProbe = yield* conn.client
            .query(refs.public.snapshots.getSessionSnapshot, { conversationId: clean })
            .pipe(Effect.catch(() => Effect.succeed(null)))
          if (
            cloudProbe !== null &&
            (cloudProbe.conversation !== null ||
              cloudProbe.events.length > 0 ||
              cloudProbe.streamDeltas.length > 0)
          ) {
            if (registry.isEpochCurrent(myEpoch)) {
              registry.markCloud(clean)
            }
            const res: DesktopSessionProbeResult = { origin: "cloud" }
            completed = true
            yield* Deferred.succeed(deferred, Option.some(res)).pipe(Effect.ignore)
            return res
          }
        }

        const resolvedAfter = registry.get(clean)
        const res: DesktopSessionProbeResult =
          localAttempt._tag === "Success"
            ? {
              origin: resolvedAfter ?? "unknown",
              localSession: localAttempt.success
            }
            : {
              origin: resolvedAfter ?? "unknown",
              localError: localAttempt.failure
            }
        completed = true
        yield* Deferred.succeed(deferred, Option.some(res)).pipe(Effect.ignore)
        return res
      }).pipe(
        Effect.ensuring(
          Effect.gen(function*() {
            registry.deleteInflightProbe(clean, deferred)
            if (!completed) {
              yield* Deferred.succeed(deferred, Option.none()).pipe(Effect.ignore)
            }
          })
        )
      )
    }
  })

const makeLocalDesktopSessionStream = (
  sessionId: string,
  prefetched?: RawSessionGetResult | undefined,
  watchCloudPromotion?: DesktopSessionOriginRegistryApi | undefined
): Stream.Stream<SessionSnapshot, SessionStreamError> =>
  Stream.unwrap(
    Effect.gen(function*() {
      const counters: WorkerFoldCounters = { nextMsgSeq: 0, nextToolSeq: 0 }
      const initialRes =
        prefetched !== undefined
          ? prefetched
          : yield* invokeDesktopRpcEffect<RawSessionGetResult>(
            "sessions.get",
            { sessionId }
          ).pipe(Effect.mapError(toStreamError))

      let current = buildInitialSnapshot(sessionId, initialRes, counters)

      return Stream.callback<SessionSnapshot, SessionStreamError>((queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            let ended = false
            let unsubBridge: (() => void) | null = null
            let unsubOrigin: (() => void) | null = null

            const cleanup = () => {
              if (ended) return
              ended = true
              unsubOrigin?.()
              unsubOrigin = null
              unsubBridge?.()
              unsubBridge = null
            }

            if (watchCloudPromotion?.isCloudSessionId(sessionId)) {
              ended = true
              Queue.endUnsafe(queue)
              return cleanup
            }

            Queue.offerUnsafe(queue, current)
            unsubBridge = subscribeDesktopEvents((ev: DesktopBridgeEvent) => {
              if (ended) return
              const payload =
                typeof ev.payload === "object" && ev.payload !== null
                  ? (ev.payload as Record<string, unknown>)
                  : null
              if (!payload) return
              const targetId = typeof payload["sessionId"] === "string" ? payload["sessionId"] : ""
              if (targetId !== sessionId) return

              if (ev.topic === "runs.workerLines" && Array.isArray(payload["lines"])) {
                let changed = false
                for (const line of payload["lines"]) {
                  if (typeof line !== "string") continue
                  const parsed = parseWorkerLine(line)
                  if (parsed !== null) {
                    current = reduceWorkerEventToSnapshot(current, parsed, counters)
                    changed = true
                  }
                }
                if (changed) {
                  Queue.offerUnsafe(queue, current)
                }
              } else if (ev.topic === "runs.phase") {
                const phase = typeof payload["phase"] === "string" ? payload["phase"] : null
                const phaseDetail =
                  typeof payload["detail"] === "string" ? payload["detail"] : null
                current = {
                  ...current,
                  seq: current.seq + 1,
                  status: phase ? "running" : current.status,
                  phase,
                  phaseDetail
                }
                Queue.offerUnsafe(queue, current)
              } else if (ev.topic === "runs.failed") {
                const msg =
                  typeof payload["message"] === "string"
                    ? payload["message"]
                    : "Worker stopped unexpectedly."
                current = {
                  ...current,
                  seq: current.seq + 1,
                  status: "ready",
                  pendingPermit: null,
                  phase: null,
                  phaseDetail: null,
                  lastError: msg
                }
                Queue.offerUnsafe(queue, current)
              } else if (ev.topic === "runs.snapshot" && typeof payload["rawChatJson"] === "string") {
                current = buildInitialSnapshot(
                  sessionId,
                  {
                    sessionId,
                    title: typeof payload["title"] === "string" ? payload["title"] : current.title,
                    cwd: typeof payload["cwd"] === "string" ? payload["cwd"] : current.cwd,
                    model: typeof payload["model"] === "string" ? payload["model"] : current.model,
                    running: payload["running"] === true,
                    rawChatJson: payload["rawChatJson"]
                  },
                  counters
                )
                Queue.offerUnsafe(queue, current)
              }
            })

            if (watchCloudPromotion !== undefined) {
              unsubOrigin = watchCloudPromotion.onOriginChange(sessionId, (origin) => {
                if (origin === "cloud") {
                  cleanup()
                  Queue.endUnsafe(queue)
                }
              })
              if (watchCloudPromotion.isCloudSessionId(sessionId)) {
                cleanup()
                Queue.endUnsafe(queue)
              }
            }

            return cleanup
          }),
          (cleanup) => Effect.sync(() => cleanup())
        )
      )
    })
  )

/**
 * Hybrid Desktop `SessionStream`:
 * - Known cloud IDs (Project Coordinators, Project Threads, cloud conversations) stream
 *   reactively via Convex WebSockets (`makeConvexSessionStream`) with SSE fallback.
 * - Known local IDs (`sessions.list` / `sessions.create` / `local-*` / `demo`) stream
 *   100% locally via `DesktopBridge` (`sessions.get` + `runs.*`), remaining fully offline-safe.
 * - Ambiguous deep-linked UUIDs share a single deduplicated `resolveSessionOrigin` probe;
 *   unconfirmed empty initial UUIDs stay on the local stream and transition live to Convex
 *   the moment `StartTurnCommand` promotes the session to Cloud.
 */
export const SessionStreamDesktopFromEnv: Layer.Layer<
  SessionStream,
  never,
  ConvexBrowserClient | LocalCache | DesktopSessionOriginRegistry
> = SessionStream.toLayer(
  Effect.gen(function*() {
    const convex = yield* ConvexBrowserClient
    const cache = yield* LocalCache
    const registry = yield* DesktopSessionOriginRegistry

    return ({ sessionId }) => {
      if (registry.isCloudSessionId(sessionId)) {
        return makeConvexSessionStream(convex, cache, sessionId)
      }
      if (registry.isDefinitelyLocalSessionId(sessionId)) {
        return makeLocalDesktopSessionStream(sessionId)
      }
      return Stream.unwrap(
        Effect.gen(function*() {
          const resolved = yield* resolveSessionOrigin(sessionId, registry, convex)
          if (resolved.origin === "cloud") {
            return makeConvexSessionStream(convex, cache, sessionId)
          }
          if (resolved.origin === "local") {
            return makeLocalDesktopSessionStream(sessionId, resolved.localSession)
          }
          if (resolved.localSession !== undefined) {
            return Stream.concat(
              makeLocalDesktopSessionStream(sessionId, resolved.localSession, registry),
              Stream.unwrap(
                Effect.sync(() =>
                  registry.isCloudSessionId(sessionId)
                    ? makeConvexSessionStream(convex, cache, sessionId)
                    : Stream.empty
                )
              )
            )
          }
          return Stream.fail(
            toStreamError(resolved.localError ?? new Error("Local desktop session unavailable"))
          )
        })
      )
    }
  })
)

const runCmdAck = (
  method: string,
  params: Record<string, unknown> = {}
): Effect.Effect<CommandAck> =>
  invokeDesktopRpcEffect<unknown>(method, params).pipe(
    Effect.as(CommandAck.Ok()),
    Effect.catch((err) =>
      Effect.succeed(
        CommandAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      )
    )
  )

const runDesktopCmdAck = (
  method: string,
  params: Record<string, unknown> = {}
): Effect.Effect<DesktopCommandAck> =>
  invokeDesktopRpcEffect<unknown>(method, params).pipe(
    Effect.as(DesktopCommandAck.Ok()),
    Effect.catch((err) =>
      Effect.succeed(
        DesktopCommandAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      )
    )
  )

const parseDesktopAuthResponse = (res: unknown): DesktopAuthAck => {
  const obj = (typeof res === "object" && res !== null ? res : {}) as Record<string, unknown>
  const state = typeof obj["state"] === "string" ? obj["state"] : ""
  if (state === "cancelled") return DesktopAuthAck.Cancelled()
  if (state === "need-org") {
    const pending = typeof obj["pending"] === "string" ? obj["pending"] : ""
    const rawOrgs = Array.isArray(obj["organizations"]) ? obj["organizations"] : []
    const organizations = rawOrgs
      .map((item) => {
        const rec = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>
        const id = typeof rec["id"] === "string" ? rec["id"] : ""
        const name = typeof rec["name"] === "string" ? rec["name"] : id
        return id.length > 0 ? { id, name } : null
      })
      .filter((x): x is { id: string; name: string } => x !== null)
    return DesktopAuthAck.NeedOrg({ pending, organizations })
  }
  if (state === "verify-email") {
    const pending = typeof obj["pending"] === "string" ? obj["pending"] : ""
    return DesktopAuthAck.VerifyEmail({ pending })
  }
  if (state === "error") {
    const message = typeof obj["message"] === "string" ? obj["message"] : "Log-in did not finish."
    return DesktopAuthAck.Failed({ message })
  }
  return DesktopAuthAck.SignedIn()
}

const SharedDesktopCloudCommands = Layer.unwrap(
  Effect.gen(function*() {
    const registry = yield* DesktopSessionOriginRegistry
    return makeSharedCloudCommandsLayer({
      onCloudSessionCreated: (id) => {
        registry.markCloud(id)
      }
    })
  })
)

const SharedDesktopResetCloudSync = Layer.unwrap(
  Effect.gen(function*() {
    const registry = yield* DesktopSessionOriginRegistry
    return makeResetCloudSyncCommandLayer(() => {
      registry.clear()
    })
  })
)

export const SessionCommandsDesktopFromEnv = Layer.mergeAll(
  SharedDesktopCloudCommands,
  SharedDesktopResetCloudSync,
  EnqueueTurnCommand.layerBrowser,
  EditQueuedTurnCommand.layerBrowser,
  RemoveQueuedTurnCommand.layerBrowser,
  PromoteQueuedTurnCommand.layerBrowser,
  StartTurnCommand.toLayer(
    Effect.gen(function*() {
      const registry = yield* DesktopSessionOriginRegistry
      const convex = yield* ConvexBrowserClient
      return (args) =>
        Effect.gen(function*() {
          const {
            sessionId,
            task,
            attachments,
            model,
            effort,
            gated,
            mode,
            environmentId,
            teamId,
            projectId
          } = args
          const explicitCloudScope =
            (projectId !== undefined && projectId.trim().length > 0) ||
            (teamId !== undefined && teamId.trim().length > 0) ||
            (environmentId !== undefined &&
              environmentId.trim().length > 0 &&
              environmentId !== "local_mac")
          const resolved = yield* resolveSessionOrigin(sessionId, registry, convex)
          const shouldRouteCloud =
            resolved.origin === "cloud" ||
            (resolved.origin !== "local" && explicitCloudScope)

          if (shouldRouteCloud) {
            registry.markCloud(sessionId)
            return yield* StartTurnCommand.runBrowser(args)
          }

          registry.markLocal(sessionId)
          return yield* runCmdAck("runs.startTurn", {
            sessionId,
            task,
            ...(attachments !== undefined && attachments.length > 0 ? { attachments } : {}),
            model,
            effort,
            gated,
            ...(mode !== undefined ? { mode } : {})
          })
        })
    })
  ),
  ApproveCommand.toLayer(
    Effect.gen(function*() {
      const registry = yield* DesktopSessionOriginRegistry
      const convex = yield* ConvexBrowserClient
      return (args) =>
        Effect.gen(function*() {
          const resolved = yield* resolveSessionOrigin(args.sessionId, registry, convex)
          if (resolved.origin === "cloud") {
            return yield* ApproveCommand.runBrowser(args)
          }
          return yield* runCmdAck("runs.answerPermit", {
            sessionId: args.sessionId,
            ticket: args.ticket,
            answer: args.answer,
            ...(args.why !== undefined ? { why: args.why } : {}),
            ...(args.option !== undefined ? { option: args.option } : {})
          })
        })
    })
  ),
  SteerCommand.toLayer(
    Effect.gen(function*() {
      const registry = yield* DesktopSessionOriginRegistry
      const convex = yield* ConvexBrowserClient
      return (args) =>
        Effect.gen(function*() {
          const resolved = yield* resolveSessionOrigin(args.sessionId, registry, convex)
          if (resolved.origin === "cloud") {
            return yield* SteerCommand.runBrowser(args)
          }
          return yield* runCmdAck("runs.steer", {
            sessionId: args.sessionId,
            steer: args.steer,
            turn: args.turn
          })
        })
    })
  ),
  StopCommand.toLayer(
    Effect.gen(function*() {
      const registry = yield* DesktopSessionOriginRegistry
      const convex = yield* ConvexBrowserClient
      return (args) =>
        Effect.gen(function*() {
          const resolved = yield* resolveSessionOrigin(args.sessionId, registry, convex)
          if (resolved.origin === "cloud") {
            return yield* StopCommand.runBrowser(args)
          }
          return yield* runCmdAck("runs.stop", { sessionId: args.sessionId })
        })
    })
  ),
  CreateConversationCommand.toLayer(
    Effect.gen(function*() {
      const registry = yield* DesktopSessionOriginRegistry
      return ({ title, teamId, projectId }) => {
        const hasCloudScope =
          (teamId !== undefined && teamId.trim().length > 0) ||
          (projectId !== undefined && projectId.trim().length > 0)
        if (hasCloudScope) {
          return CreateConversationCommand.runBrowser({ title, teamId, projectId }).pipe(
            Effect.tap((ack) =>
              Effect.sync(() => {
                if (ack._tag === "Created") {
                  registry.markCloud(ack.id)
                }
              })
            )
          )
        }
        return invokeDesktopRpcEffect<{ id?: string; title?: string }>("sessions.create", {
          ...(title !== undefined ? { title } : {})
        }).pipe(
          Effect.map((res) => {
            if (res.id) {
              registry.markLocal(res.id)
              return CreateConversationAck.Created({ id: res.id, title: res.title ?? "" })
            }
            return CreateConversationAck.Failed({ message: "Missing local session id" })
          }),
          Effect.catch((err) =>
            Effect.succeed(
              CreateConversationAck.Failed({
                message: err instanceof Error ? err.message : String(err)
              })
            )
          )
        )
      }
    })
  ),
  UpdateConversationMetaCommand.toLayer(
    Effect.gen(function*() {
      const registry = yield* DesktopSessionOriginRegistry
      const convex = yield* ConvexBrowserClient
      return (args) =>
        Effect.gen(function*() {
          const hasCloudMeta =
            args.teamId !== undefined ||
            args.projectId !== undefined ||
            args.isShared !== undefined
          if (hasCloudMeta) {
            registry.markCloud(args.id)
            return yield* UpdateConversationMetaCommand.runBrowser(args)
          }
          const resolved = yield* resolveSessionOrigin(args.id, registry, convex)
          if (resolved.origin === "cloud") {
            return yield* UpdateConversationMetaCommand.runBrowser(args)
          }
          return yield* runCmdAck("sessions.updateMeta", {
            id: args.id,
            ...(args.title !== undefined ? { title: args.title } : {}),
            ...(args.pinned !== undefined ? { pinned: args.pinned } : {}),
            ...(args.archived !== undefined ? { archived: args.archived } : {})
          })
        })
    })
  ),
  LogoutCommand.toLayer(
    Effect.gen(function*() {
      const convex = yield* ConvexBrowserClient
      const cache = yield* LocalCache
      const registry = yield* DesktopSessionOriginRegistry
      return () =>
        runCmdAck("account.action", { action: "logout" }).pipe(
          Effect.tap(() =>
            Effect.all([
              convex.clearAuthCache().pipe(Effect.ignore),
              cache.setLastAccountId(null).pipe(Effect.ignore),
              Effect.sync(() => registry.clear())
            ])
          )
        )
    })
  ),
  StartMagicAuthCommand.toLayer(({ email }) =>
    invokeDesktopRpcEffect<{ ok?: boolean; pending?: string; workos?: boolean; message?: string }>(
      "account.magicStart",
      { email },
      30_000
    ).pipe(
      Effect.map((res) =>
        res.ok === false
          ? CommandAck.Failed({ message: res.message || "Could not send log-in code. Try again." })
          : CommandAck.Ok()
      ),
      Effect.catch((err) =>
        Effect.succeed(
          CommandAck.Failed({
            message: err instanceof Error ? err.message : "Could not send log-in code. Try again."
          })
        )
      )
    )
  ),
  VerifyMagicAuthCommand.toLayer(
    Effect.gen(function*() {
      const convex = yield* ConvexBrowserClient
      return ({ email, code, next }) =>
        invokeDesktopRpcEffect<{
          state?: string
          pending?: string
          organizations?: ReadonlyArray<{ id?: string; name?: string }>
          message?: string
        }>("account.magicVerify", { email, code }, 30_000).pipe(
          Effect.flatMap((res): Effect.Effect<MagicVerifyAck> => {
            if (res.state === "need-org") {
              const organizations = (res.organizations ?? [])
                .map((o) => ({ id: o.id ?? "", name: o.name ?? o.id ?? "" }))
                .filter((o) => o.id.length > 0)
              return Effect.succeed<MagicVerifyAck>(
                MagicVerifyAck.NeedOrg({
                  pending: res.pending ?? "",
                  organizations
                })
              )
            }
            if (res.state === "error") {
              return Effect.succeed<MagicVerifyAck>(
                MagicVerifyAck.Failed({
                  message: res.message || "That code didn't work. Check it and try again."
                })
              )
            }
            return convex
              .clearAuthCache()
              .pipe(
                Effect.ignore,
                Effect.as<MagicVerifyAck>(MagicVerifyAck.Verified({ next: next || "/chat" }))
              )
          }),
          Effect.catch((err) =>
            Effect.succeed(
              MagicVerifyAck.Failed({
                message:
                  err instanceof Error
                    ? err.message
                    : "That code didn't work. Check it and try again."
              })
            )
          )
        )
    })
  ),
  PickLocalFolderCommand.layerDesktop,
  SetWorktreeModeCommand.layerDesktop,
  DesktopOAuthLoginCommand.toLayer(
    Effect.gen(function*() {
      const convex = yield* ConvexBrowserClient
      return ({ provider, emailHint }) =>
        invokeDesktopRpcEffect<unknown>(
          "account.oauthLogin",
          {
            provider,
            ...(emailHint && emailHint.trim().length > 0 ? { emailHint: emailHint.trim() } : {})
          },
          180_000
        ).pipe(
          Effect.map(parseDesktopAuthResponse),
          Effect.tap((ack) =>
            ack._tag === "SignedIn" ? convex.clearAuthCache().pipe(Effect.ignore) : Effect.void
          ),
          Effect.catch((err) =>
            Effect.succeed(
              DesktopAuthAck.Failed({
                message: err instanceof Error ? err.message : String(err)
              })
            )
          )
        )
    })
  ),
  DesktopSelectOrgCommand.toLayer(
    Effect.gen(function*() {
      const convex = yield* ConvexBrowserClient
      return ({ pending, organizationId }) =>
        invokeDesktopRpcEffect<unknown>("account.selectOrg", { pending, organizationId }, 30_000).pipe(
          Effect.map(parseDesktopAuthResponse),
          Effect.tap((ack) =>
            ack._tag === "SignedIn" ? convex.clearAuthCache().pipe(Effect.ignore) : Effect.void
          ),
          Effect.catch((err) =>
            Effect.succeed(
              DesktopAuthAck.Failed({
                message: err instanceof Error ? err.message : String(err)
              })
            )
          )
        )
    })
  ),
  DesktopAccountActionCommand.toLayer(
    Effect.gen(function*() {
      const convex = yield* ConvexBrowserClient
      const cache = yield* LocalCache
      const registry = yield* DesktopSessionOriginRegistry
      return ({ action }) =>
        runDesktopCmdAck("account.action", { action }).pipe(
          Effect.tap(() =>
            action === "logout"
              ? Effect.all([
                convex.clearAuthCache().pipe(Effect.ignore),
                cache.setLastAccountId(null).pipe(Effect.ignore),
                Effect.sync(() => registry.clear())
              ])
              : action === "switch-org"
                ? convex.clearAuthCache().pipe(Effect.ignore)
                : Effect.void
          )
        )
    })
  ),
  DesktopWindowActionCommand.layerDesktop
)

const readDesktopAccountStatus = (): Effect.Effect<RawDesktopAccountStatus> =>
  invokeDesktopRpcEffect<RawDesktopAccountStatus>("account.getStatus", {}).pipe(
    Effect.catch(() => Effect.succeed<RawDesktopAccountStatus>({}))
  )

const isDesktopSignedIn = (): Effect.Effect<boolean> =>
  readDesktopAccountStatus().pipe(Effect.map((st) => st.signedIn === true))

const readLocalDesktopBalance = (): Effect.Effect<AccountBalanceResult> =>
  readDesktopAccountStatus().pipe(
    Effect.map((res) => ({
      balance:
        res.signedIn === true
          ? {
            accountId: "desktop",
            paidMsat: typeof res.paidMsat === "number" ? res.paidMsat : 0,
            promoMicros: typeof res.promoMicros === "number" ? res.promoMicros : 0,
            promoNearestExpiryMs: null,
            updatedAtMs: Date.now()
          }
          : null
    }))
  )

const readLocalConversations = (
  registry: DesktopSessionOriginRegistryApi
): Effect.Effect<ReadonlyArray<ConversationSummary>> =>
  invokeDesktopRpcEffect<{ conversations?: ReadonlyArray<ConversationSummary> }>(
    "sessions.list",
    {}
  ).pipe(
    Effect.map((res) => {
      const list = [...(res.conversations ?? [])]
      for (const conv of list) {
        registry.markLocal(conv.id)
      }
      return list
    }),
    Effect.catch(() => Effect.succeed<ReadonlyArray<ConversationSummary>>([]))
  )

const mergeLocalAndCloudConversations = (
  localConvs: ReadonlyArray<ConversationSummary>,
  cloudConvs: ReadonlyArray<ConversationSummary>,
  registry: DesktopSessionOriginRegistryApi
): Array<ConversationSummary> => {
  const byId = new Map<string, ConversationSummary>()
  for (const conv of localConvs) {
    registry.markLocal(conv.id)
    byId.set(conv.id, conv)
  }
  for (const conv of cloudConvs) {
    if (!byId.has(conv.id)) {
      registry.markCloud(conv.id)
      byId.set(conv.id, conv)
    } else {
      const existing = byId.get(conv.id)!
      if (conv.updatedAtMs > existing.updatedAtMs) {
        byId.set(conv.id, conv)
      }
    }
  }
  return Array.from(byId.values()).sort((a, b) => b.updatedAtMs - a.updatedAtMs)
}

const makeLocalMacEnv = (st: {
  readonly folder?: string | undefined
  readonly folderLabel?: string | undefined
  readonly gitBranch?: string | undefined
}): SandboxEnvironment => ({
  id: "local_mac",
  name: st.folderLabel || "Local Folder",
  description: st.folder || "Local workspace on this Mac",
  image: "local-macos",
  repos: st.folder
    ? [{ slug: st.folderLabel || st.folder, ref: st.gitBranch || "local" }]
    : [],
  setupCommand: "",
  isDefault: true,
  builtIn: true,
  updatedAtMs: Date.now()
})

const mergeDesktopEnvironments = (
  localEnv: SandboxEnvironment,
  cloudEnvs: ReadonlyArray<SandboxEnvironment>,
  cachedRepos: ReadonlyArray<string>
): { environments: Array<SandboxEnvironment>; cachedRepos: Array<string> } => {
  const cloudNormalized: Array<SandboxEnvironment> = []
  for (const env of ensureBuiltInEnvironments(cloudEnvs)) {
    if (env.id === localEnv.id) continue
    const isTeamScoped = typeof env.teamId === "string" && env.teamId.trim().length > 0
    cloudNormalized.push(isTeamScoped ? env : { ...env, isDefault: false })
  }
  return {
    environments: [localEnv, ...cloudNormalized],
    cachedRepos:
      cachedRepos.length > 0
        ? [...cachedRepos]
        : DEFAULT_PREBAKED_REPOS.map((r) => r.slug)
  }
}

const probeCloudAuthMe = async (): Promise<
  | { readonly kind: "ok"; readonly raw: Record<string, unknown> }
  | { readonly kind: "unauthenticated" }
  | { readonly kind: "offline" }
> => {
  if (typeof globalThis.fetch !== "function") {
    return { kind: "offline" }
  }
  try {
    const res = await globalThis.fetch("/api/auth/me", {
      method: "GET",
      headers: { accept: "application/json" },
      credentials: "same-origin",
      cache: "no-store"
    })
    if (res.status === 401 || res.status === 403) {
      return { kind: "unauthenticated" }
    }
    if (!res.ok) {
      return { kind: "offline" }
    }
    const json = (await res.json().catch(() => null)) as unknown
    if (typeof json !== "object" || json === null || Array.isArray(json)) {
      return { kind: "offline" }
    }
    const raw = json as Record<string, unknown>
    if (raw["authenticated"] === false || raw["signedIn"] === false) {
      return { kind: "unauthenticated" }
    }
    return { kind: "ok", raw }
  } catch {
    return { kind: "offline" }
  }
}

const isDesktopExplicitlySignedOut = (): Effect.Effect<boolean> =>
  readDesktopAccountStatus().pipe(Effect.map((st) => st.signedIn === false))

const SharedDesktopCloudQueries = Layer.unwrap(
  Effect.gen(function*() {
    const registry = yield* DesktopSessionOriginRegistry
    return makeSharedCloudQueriesLayer({
      isSignedOut: isDesktopExplicitlySignedOut,
      onProjectWorkspaceLoaded: (bundle) => {
        registry.markCloud(bundle.coordinatorConversationId)
        for (const thread of bundle.threads) {
          registry.markCloud(thread.conversationId)
        }
      }
    })
  })
)

export const WorkspaceQueriesDesktopFromEnv = Layer.mergeAll(
  SharedDesktopCloudQueries,
  AuthStatusQuery.toLayer(() =>
    Effect.gen(function*() {
      const status = yield* readDesktopAccountStatus()
      const baseSignedIn = status.signedIn === true
      const baseEmail = typeof status.email === "string" ? status.email : null
      const baseLabel = status.label || baseEmail || "Local Workspace"

      if (!baseSignedIn) {
        return {
          checked: true,
          authenticated: true,
          signedIn: false,
          isAdmin: false,
          // Desktop is local-first: never force redirect to /login.
          authRequired: false,
          workosEnabled: true,
          label: baseLabel,
          email: baseEmail,
          githubConnected: status.githubConnected === true,
          githubNeedsReauth: false,
          githubLogin: status.githubLogin ?? null,
          githubScopes: [],
          cloudStatus: "sign_in_required" as CloudConnectionStatus
        }
      }

      const probe = yield* Effect.promise(() => probeCloudAuthMe())
      if (probe.kind === "unauthenticated") {
        return {
          checked: true,
          authenticated: true,
          signedIn: true,
          isAdmin: isAdminEmail(baseEmail),
          authRequired: false,
          workosEnabled: true,
          label: baseLabel,
          email: baseEmail,
          githubConnected: status.githubConnected === true,
          githubNeedsReauth: false,
          githubLogin: status.githubLogin ?? null,
          githubScopes: [],
          cloudStatus: "sign_in_required" as CloudConnectionStatus
        }
      }

      if (probe.kind === "offline") {
        return {
          checked: true,
          authenticated: true,
          signedIn: true,
          isAdmin: isAdminEmail(baseEmail),
          authRequired: false,
          workosEnabled: true,
          label: baseLabel,
          email: baseEmail,
          githubConnected: status.githubConnected === true,
          githubNeedsReauth: false,
          githubLogin: status.githubLogin ?? null,
          githubScopes: [],
          cloudStatus: "offline" as CloudConnectionStatus
        }
      }

      const raw = probe.raw
      const principal = (raw["principal"] ?? {}) as Record<string, unknown>
      const github = (raw["github"] ?? {}) as Record<string, unknown>
      const rawScopes = Array.isArray(github["scopes"])
        ? github["scopes"].filter((x): x is string => typeof x === "string")
        : []
      const cloudEmail =
        typeof principal["email"] === "string" && principal["email"].trim().length > 0
          ? principal["email"].trim()
          : baseEmail
      const cloudLabel =
        typeof principal["label"] === "string" && principal["label"].trim().length > 0
          ? principal["label"].trim()
          : baseLabel
      const cloudGithubConnected =
        typeof github["connected"] === "boolean"
          ? github["connected"]
          : status.githubConnected === true
      const cloudGithubLogin =
        typeof github["login"] === "string" && github["login"].trim().length > 0
          ? github["login"].trim()
          : (status.githubLogin ?? null)

      return {
        checked: true,
        authenticated: true,
        // `account.getStatus` is authoritative for Desktop signed-in state; a `{}`
        // mock or minimal `/api/auth/me` payload never demotes `signedIn`.
        signedIn: true,
        isAdmin: raw["isAdmin"] === true || isAdminEmail(cloudEmail),
        authRequired: false,
        workosEnabled: true,
        label: cloudLabel,
        email: cloudEmail,
        githubConnected: cloudGithubConnected,
        githubNeedsReauth: github["needsReauth"] === true,
        githubLogin: cloudGithubLogin,
        githubScopes: rawScopes,
        cloudStatus: "connected" as CloudConnectionStatus
      }
    })
  ),
  ConversationsQuery.toLayer(
    Effect.gen(function*() {
      const convex = yield* ConvexBrowserClient
      const registry = yield* DesktopSessionOriginRegistry

      const fetchCloudConvs = (opts: {
        readonly teamId: string
        readonly projectId: string
      }): Effect.Effect<ReadonlyArray<ConversationSummary>> =>
        Effect.gen(function*() {
          const conn = yield* convex.getClient()
          if (conn !== null) {
            const docs = yield* conn.client
              .query(refs.public.conversations.list, {
                archived: false,
                ...(opts.teamId.length > 0 ? { teamId: opts.teamId } : {}),
                ...(opts.projectId.length > 0 ? { projectId: opts.projectId } : {})
              })
              .pipe(Effect.catch(() => Effect.succeed(null)))
            if (docs !== null) {
              return mapConvexConversations(docs).conversations
            }
          }
          const signedIn = yield* isDesktopSignedIn()
          if (!signedIn) return []
          return yield* fetchConversationsRest({
            teamId: opts.teamId || null,
            projectId: opts.projectId || null
          }).pipe(
            Effect.map((r) => r.conversations),
            Effect.catch(() => Effect.succeed<ReadonlyArray<ConversationSummary>>([]))
          )
        })

      return ({ teamId, projectId }) => {
        const cleanTeam = teamId?.trim() || ""
        const cleanProject = projectId?.trim() || ""
        if (cleanTeam.length > 0 || cleanProject.length > 0) {
          return fetchCloudConvs({ teamId: cleanTeam, projectId: cleanProject }).pipe(
            Effect.map((cloudConvs) => {
              for (const conv of cloudConvs) {
                registry.markCloud(conv.id)
              }
              return { conversations: [...cloudConvs], confirmed: true }
            })
          )
        }
        return Effect.all([
          readLocalConversations(registry),
          fetchCloudConvs({ teamId: "", projectId: "" })
        ]).pipe(
          Effect.map(([localConvs, cloudConvs]) => ({
            conversations: mergeLocalAndCloudConversations(localConvs, cloudConvs, registry),
            confirmed: true
          }))
        )
      }
    })
  ),
  ConversationsStreamQuery.toLayer(
    Effect.gen(function*() {
      const convex = yield* ConvexBrowserClient
      const cache = yield* LocalCache
      const registry = yield* DesktopSessionOriginRegistry

      return ({ archived, teamId, projectId }) => {
        const cleanTeam = teamId?.trim() || ""
        const cleanProject = projectId?.trim() || ""
        const cloudScoped = cleanTeam.length > 0 || cleanProject.length > 0

        return Stream.unwrap(
          Effect.gen(function*() {
            const rawLocalConvs = cloudScoped ? [] : yield* readLocalConversations(registry)
            const localConvs =
              archived !== undefined
                ? rawLocalConvs.filter((conv) => Boolean(conv.archived) === archived)
                : rawLocalConvs
            const conn = yield* convex.getClient()

            if (conn !== null) {
              yield* cache.setLastAccountId(conn.accountId).pipe(Effect.ignore)
              return conn.client
                .reactiveQuery(refs.public.conversations.list, {
                  ...(archived !== undefined ? { archived } : { archived: false }),
                  ...(cleanTeam.length > 0 ? { teamId: cleanTeam } : {}),
                  ...(cleanProject.length > 0 ? { projectId: cleanProject } : {})
                })
                .pipe(
                  Stream.map((docs) => {
                    const cloudConvs = mapConvexConversations(docs).conversations
                    if (cloudScoped) {
                      for (const conv of cloudConvs) registry.markCloud(conv.id)
                      return { conversations: [...cloudConvs], confirmed: true }
                    }
                    return {
                      conversations: mergeLocalAndCloudConversations(localConvs, cloudConvs, registry),
                      confirmed: true
                    }
                  }),
                  Stream.catch(() =>
                    Stream.fromEffect(
                      fetchConversationsRest({
                        teamId: cleanTeam || null,
                        projectId: cleanProject || null
                      }).pipe(
                        Effect.map((r) =>
                          cloudScoped
                            ? (() => {
                              for (const conv of r.conversations) registry.markCloud(conv.id)
                              return { conversations: [...r.conversations], confirmed: true }
                            })()
                            : {
                              conversations: mergeLocalAndCloudConversations(
                                localConvs,
                                r.conversations,
                                registry
                              ),
                              confirmed: true
                            }
                        ),
                        Effect.catch(() =>
                          Effect.succeed({
                            conversations: [...localConvs],
                            confirmed: true
                          })
                        )
                      )
                    )
                  )
                )
            }

            const signedIn = yield* isDesktopSignedIn()
            if (!signedIn) {
              return Stream.succeed({
                conversations: [...localConvs],
                confirmed: true
              })
            }

            return Stream.fromEffect(
              fetchConversationsRest({
                teamId: cleanTeam || null,
                projectId: cleanProject || null
              }).pipe(
                Effect.map((r) =>
                  cloudScoped
                    ? (() => {
                      for (const conv of r.conversations) registry.markCloud(conv.id)
                      return { conversations: [...r.conversations], confirmed: true }
                    })()
                    : {
                      conversations: mergeLocalAndCloudConversations(
                        localConvs,
                        r.conversations,
                        registry
                      ),
                      confirmed: true
                    }
                ),
                Effect.catch(() =>
                  Effect.succeed({
                    conversations: [...localConvs],
                    confirmed: true
                  })
                )
              )
            )
          })
        )
      }
    })
  ),
  EnvironmentsQuery.toLayer(
    Effect.gen(function*() {
      const convex = yield* ConvexBrowserClient
      return () =>
        Effect.gen(function*() {
          const localEnv = yield* invokeDesktopRpcEffect<{
            folder?: string
            folderLabel?: string
            gitBranch?: string
          }>("app.getState", {}).pipe(
            Effect.map((st) => makeLocalMacEnv(st)),
            Effect.catch(() => Effect.succeed(makeLocalMacEnv({})))
          )

          const conn = yield* convex.getClient()
          if (conn !== null) {
            const head = yield* Stream.runHead(
              conn.client
                .reactiveQuery(refs.public.environments.list)
                .pipe(Stream.map(mapConvexEnvironments))
            ).pipe(Effect.catch(() => Effect.succeed(Option.none())))

            if (Option.isSome(head)) {
              return mergeDesktopEnvironments(
                localEnv,
                head.value.environments,
                head.value.cachedRepos
              )
            }
          }

          const signedIn = yield* isDesktopSignedIn()
          if (signedIn) {
            const rest = yield* fetchEnvironmentsRest().pipe(
              Effect.catch(() => Effect.succeed(null))
            )
            if (rest !== null) {
              return mergeDesktopEnvironments(localEnv, rest.environments, rest.cachedRepos)
            }
          }

          return mergeDesktopEnvironments(localEnv, builtInEnvironments(), [])
        })
    })
  ),
  HealthQuery.toLayer(() =>
    Effect.succeed({
      ok: true,
      controlPlaneOk: true,
      storageMode: "local",
      backendMode: "desktop",
      workerLabel: "Local oa-worker",
      activeSessions: 0,
      cachedRepos: []
    })
  ),
  WorkspaceTreeQuery.toLayer(
    Effect.gen(function*() {
      const registry = yield* DesktopSessionOriginRegistry
      const convex = yield* ConvexBrowserClient
      return ({ sessionId, dir }) =>
        Effect.gen(function*() {
          const resolved = yield* resolveSessionOrigin(sessionId, registry, convex)
          if (resolved.origin === "cloud") {
            return yield* fetchWorkspaceTreeRest({ sessionId, dir })
          }
          return yield* invokeDesktopRpcEffect<WorkspaceTreeResponse>("workspace.tree", {
            dir,
            ...(sessionId.trim().length > 0 ? { sessionId: sessionId.trim() } : {})
          }).pipe(Effect.mapError(toQueryError))
        })
    })
  ),
  WorkspaceFileQuery.toLayer(
    Effect.gen(function*() {
      const registry = yield* DesktopSessionOriginRegistry
      const convex = yield* ConvexBrowserClient
      return ({ sessionId, path }) =>
        Effect.gen(function*() {
          const resolved = yield* resolveSessionOrigin(sessionId, registry, convex)
          if (resolved.origin === "cloud") {
            return yield* fetchWorkspaceFileRest({ sessionId, path })
          }
          return yield* invokeDesktopRpcEffect<WorkspaceFileResponse>("workspace.file", {
            path,
            ...(sessionId.trim().length > 0 ? { sessionId: sessionId.trim() } : {})
          }).pipe(Effect.mapError(toQueryError))
        })
    })
  ),
  WorkspaceDiffQuery.toLayer(
    Effect.gen(function*() {
      const registry = yield* DesktopSessionOriginRegistry
      const convex = yield* ConvexBrowserClient
      return (args) =>
        Effect.gen(function*() {
          const { sessionId } = args
          const resolved = yield* resolveSessionOrigin(sessionId, registry, convex)
          if (resolved.origin === "cloud") {
            return yield* fetchWorkspaceDiffRest(args)
          }
          return yield* invokeDesktopRpcEffect<WorkspaceDiffResponse>("workspace.diff", {
            ...(sessionId.trim().length > 0 ? { sessionId: sessionId.trim() } : {}),
            ...(args.source !== undefined ? { source: args.source } : {}),
            ...(args.baseRef !== undefined ? { baseRef: args.baseRef } : {}),
            ...(args.commitSha !== undefined ? { commitSha: args.commitSha } : {}),
            ...(args.fromRef !== undefined ? { fromRef: args.fromRef } : {}),
            ...(args.toRef !== undefined ? { toRef: args.toRef } : {}),
            ...(args.turnId !== undefined ? { turnId: args.turnId } : {}),
            ...(args.ignoreWhitespace !== undefined ? { ignoreWhitespace: args.ignoreWhitespace } : {}),
            ...(args.repoDir !== undefined ? { repoDir: args.repoDir } : {})
          }).pipe(Effect.mapError(toQueryError))
        })
    })
  ),
  AccountBalancesQuery.toLayer(
    Effect.gen(function*() {
      const convex = yield* ConvexBrowserClient
      return () =>
        Stream.unwrap(
          Effect.gen(function*() {
            const conn = yield* convex.getClient()
            if (conn === null) {
              return Stream.fromEffect(readLocalDesktopBalance())
            }
            return conn.client.reactiveQuery(refs.public.accounts.getBalance).pipe(
              Stream.map((doc): AccountBalanceResult => ({
                balance:
                  doc !== null
                    ? {
                      accountId: doc.accountId,
                      paidMsat: doc.paidMsat,
                      promoMicros: doc.promoMicros,
                      promoNearestExpiryMs: doc.promoNearestExpiryMs,
                      updatedAtMs: doc.updatedMs
                    }
                    : null
              })),
              Stream.catch(() => Stream.fromEffect(readLocalDesktopBalance()))
            )
          })
        )
    })
  ),
  UsageSummaryQuery.toLayer(() =>
    invokeDesktopRpcEffect<unknown>("usage.getSummary", {}).pipe(
      Effect.map((raw) => normalizeUsageSummary(raw, "desktop")),
      Effect.catch(() => Effect.succeed(emptyUsageSummary("desktop")))
    )
  ),
  IntrospectQuery.toLayer(() =>
    invokeDesktopRpcEffect<unknown>("sessions.introspectList", {}).pipe(
      Effect.map((raw) => normalizeIntrospectList(raw)),
      Effect.catch(() => Effect.succeed(emptyIntrospectList()))
    )
  ),
  DesktopQueriesDesktop,
  MobilePushQueriesConvexBrowser,
  ProviderAccountQueriesDesktopConvex
)

export interface DesktopClientLayerOptions extends SyncInfraOptions {
  readonly capabilities?: Layer.Layer<PlatformCapabilities> | undefined
  readonly sessionOrigin?: Layer.Layer<DesktopSessionOriginRegistry> | undefined
}

/**
 * Canonical Desktop client runtime layers wiring ONE shared `ConvexBrowserClient`
 * (Option A1 RS256 sync tokens via `account.getSyncToken` RPC with bridged HTTP fallback),
 * ONE shared `LocalCache`, ONE shared `PlatformCapabilities`, and ONE shared
 * `DesktopSessionOriginRegistry` across hybrid `SessionStream`, `WorkspaceQueries`,
 * and `SessionCommands`.
 */
export const makeDesktopClientLayers = (opts?: DesktopClientLayerOptions) => {
  const infra = Layer.mergeAll(
    opts?.convex ?? ConvexBrowserClient.layerDesktop,
    opts?.cache ?? LocalCache.layerBrowser,
    opts?.capabilities ?? PlatformCapabilities.layerDesktop,
    opts?.sessionOrigin ?? DesktopSessionOriginRegistry.layer
  )

  return Layer.mergeAll(
    SessionStreamDesktopFromEnv,
    WorkspaceQueriesDesktopFromEnv,
    SessionCommandsDesktopFromEnv
  ).pipe(Layer.provideMerge(infra))
}

/**
 * Single module-level default infrastructure reference shared across the backward-compatible
 * `R = never` Desktop layer exports (memoized once by Effect when merged in a single `Layer.mergeAll`).
 */
const DefaultDesktopInfra = Layer.mergeAll(
  ConvexBrowserClient.layerDesktop,
  LocalCache.layerBrowser,
  PlatformCapabilities.layerDesktop,
  DesktopSessionOriginRegistry.layer
)

export const SessionStreamDesktopLayer = SessionStreamDesktopFromEnv.pipe(
  Layer.provide(DefaultDesktopInfra)
)

export const WorkspaceQueriesDesktop = WorkspaceQueriesDesktopFromEnv.pipe(
  Layer.provide(DefaultDesktopInfra)
)

export const SessionCommandsDesktop = SessionCommandsDesktopFromEnv.pipe(
  Layer.provide(DefaultDesktopInfra)
)
