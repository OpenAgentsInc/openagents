import { Effect } from "effect"
import type { AgentRuntimeRecord } from "@openagentsinc/shared/agent-runtimes.ts"
import type { CloudSyncEventInput } from "@openagentsinc/shared/cloud-wire.ts"
import { sanitizeProviderShortText } from "@openagentsinc/shared/provider-security.ts"
import { loadAllConversationEvents, type SessionEventStoreApi } from "../SessionEventStore.ts"
import {
  extractPullRequestLinksFromUnknown,
  makePullRequestArtifactEvent,
  RemoteRuntimeError,
  sanitizeCloudEventInputForStorage,
  sha256Hex,
  type ResolvedRemoteCredentials
} from "./common.ts"
import { makeDevinCloudClient, type DevinSessionRecord } from "./DevinCloudAdapter.ts"
import {
  makeOpenClawGatewayClient,
  type OpenClawWebSocketFactory
} from "./OpenClawGatewayAdapter.ts"

/**
 * Bidirectional External Session Discovery & Idempotent Import (#46 / ACP-5).
 *
 * Pulls active external sessions from:
 * - Devin API v3 (`GET /v3/sessions` + session messages & PR links)
 * - OpenClaw WS Gateway (`sessions.list` + `sessions.history`)
 * - ACP remote/local `session/list` + `session/load` provider callback
 *
 * Maps each external session stably to deterministic conversation IDs
 * (`ext_<runtimeId>_<externalSessionId>`) and deterministic per-turn IDs so
 * repeated sync runs are 100% idempotent and NEVER duplicate conversations or
 * turns in `SessionEventStore`.
 */

const SAFE_EXT_SEGMENT_RE = /^[a-zA-Z0-9._-]{1,64}$/

export const makeExternalConversationId = (
  runtimeId: string,
  externalSessionId: string
): string => {
  const cleanRt = runtimeId.trim()
  const cleanExt = externalSessionId.trim()
  const safeRt = SAFE_EXT_SEGMENT_RE.test(cleanRt)
    ? cleanRt
    : `${cleanRt.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 28)}_${sha256Hex(cleanRt).slice(0, 8)}`
  const safeExt = SAFE_EXT_SEGMENT_RE.test(cleanExt)
    ? cleanExt
    : `${cleanExt.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 36)}_${sha256Hex(cleanExt).slice(0, 10)}`
  return `ext_${safeRt}_${safeExt}`
}

export const makeExternalTurnId = (
  runtimeId: string,
  externalSessionId: string,
  turnKey: string
): string =>
  `exttrn_${sha256Hex(`${runtimeId.trim()}\0${externalSessionId.trim()}\0${turnKey.trim()}`).slice(0, 24)}`

export interface ExternalTurnImportSpec {
  readonly turnKey: string
  readonly events: ReadonlyArray<CloudSyncEventInput>
  readonly model?: string | undefined
  readonly sourceDevice?: string | undefined
}

export interface ExternalSessionImportSpec {
  readonly externalSessionId: string
  readonly title: string
  readonly workspace?: string | undefined
  readonly sourceDevice: string
  readonly model?: string | undefined
  readonly status?: string | undefined
  readonly updatedAtMs?: number | undefined
  readonly turns: ReadonlyArray<ExternalTurnImportSpec>
}

export interface AcpListedSession {
  readonly sessionId: string
  readonly title?: string | undefined
  readonly cwd?: string | undefined
  readonly updatedAtMs?: number | undefined
}

export interface AcpLoadedSessionMessage {
  readonly id?: string | undefined
  readonly role: "user" | "assistant" | "system"
  readonly text: string
  readonly toolName?: string | undefined
  readonly toolArgs?: string | undefined
  readonly createdAtMs?: number | undefined
}

export interface AcpLoadedSession {
  readonly sessionId: string
  readonly title?: string | undefined
  readonly cwd?: string | undefined
  readonly model?: string | undefined
  readonly messages?: ReadonlyArray<AcpLoadedSessionMessage> | undefined
  readonly events?: ReadonlyArray<{
    readonly turnKey: string
    readonly event: CloudSyncEventInput
  }> | undefined
}

export interface AcpExternalSessionProvider {
  readonly listSessions: (input: {
    readonly accountId: string
    readonly runtime: AgentRuntimeRecord
  }) => Effect.Effect<ReadonlyArray<AcpListedSession>, RemoteRuntimeError>
  readonly loadSession: (input: {
    readonly accountId: string
    readonly runtime: AgentRuntimeRecord
    readonly sessionId: string
  }) => Effect.Effect<AcpLoadedSession, RemoteRuntimeError>
}

export interface SyncedExternalSessionEntry {
  readonly externalSessionId: string
  readonly conversationId: string
  readonly title: string
  readonly createdConversation: boolean
  readonly importedTurns: number
  readonly skippedTurns: number
  readonly totalTurns: number
}

export interface ExternalSessionSyncResult {
  readonly runtimeId: string
  readonly runtimeKind: AgentRuntimeRecord["kind"]
  readonly sessionsDiscovered: number
  readonly conversationsCreated: number
  readonly importedTurns: number
  readonly skippedTurns: number
  readonly sessions: ReadonlyArray<SyncedExternalSessionEntry>
}

const groupMessagesIntoTurns = (
  messages: ReadonlyArray<{
    readonly id: string
    readonly role: "user" | "assistant" | "system"
    readonly text: string
    readonly sourceDevice?: string | undefined
    readonly createdAtMs: number
  }>,
  opts?: {
    readonly extraArtifactEvents?: ReadonlyArray<{
      readonly turnKey: string
      readonly event: CloudSyncEventInput
    }> | undefined
    readonly terminalStatus?: "finished" | "failed" | "stopped" | "blocked" | undefined
    readonly blockingQuestion?: string | undefined
    readonly model?: string | undefined
    readonly defaultSourceDevice: string
  }
): ReadonlyArray<ExternalTurnImportSpec> => {
  const turns: Array<ExternalTurnImportSpec> = []
  let currentGroup: Array<CloudSyncEventInput> = []
  let currentKeyParts: Array<string> = []
  let currentSource = opts?.defaultSourceDevice ?? "remote"

  const flushCurrent = (forceComplete = false) => {
    if (currentGroup.length === 0) return
    const hasAssistant = currentGroup.some(
      (e) => e.kind === "text_delta" || e.kind === "completed" || e.kind === "tool_result"
    )
    const events = [...currentGroup]
    if (forceComplete && hasAssistant && !events.some((e) => e.kind === "completed")) {
      const lastText = [...events].reverse().find((e) => e.kind === "text_delta")?.text ?? ""
      events.push({
        kind: "completed",
        text: lastText,
        stopReason: "finished",
        createdAtMs: events[events.length - 1]!.createdAtMs ?? Date.now()
      })
    }
    turns.push({
      turnKey: currentKeyParts.join("|"),
      events,
      ...(opts?.model !== undefined ? { model: opts.model } : {}),
      sourceDevice: currentSource
    })
    currentGroup = []
    currentKeyParts = []
  }

  for (const msg of messages) {
    if (msg.role === "user") {
      flushCurrent(true)
      currentSource = msg.sourceDevice ?? opts?.defaultSourceDevice ?? "remote"
      currentKeyParts.push(`u:${msg.id}`)
      currentGroup.push(
        sanitizeCloudEventInputForStorage({
          kind: "user_message",
          text: msg.text,
          createdAtMs: msg.createdAtMs
        })
      )
    } else {
      if (currentKeyParts.length === 0) {
        currentSource = msg.sourceDevice ?? opts?.defaultSourceDevice ?? "remote"
      }
      currentKeyParts.push(`a:${msg.id}`)
      currentGroup.push(
        sanitizeCloudEventInputForStorage({
          kind: "text_delta",
          text: msg.text,
          createdAtMs: msg.createdAtMs
        })
      )
      for (const pr of extractPullRequestLinksFromUnknown(msg.text)) {
        currentGroup.push(makePullRequestArtifactEvent(pr, msg.createdAtMs))
      }
    }
  }

  if (opts?.extraArtifactEvents) {
    for (const extra of opts.extraArtifactEvents) {
      if (currentGroup.length === 0) {
        currentKeyParts.push(extra.turnKey)
      }
      currentGroup.push(sanitizeCloudEventInputForStorage(extra.event))
    }
  }

  if (opts?.terminalStatus === "blocked") {
    const q = opts.blockingQuestion ?? "Waiting for user response."
    if (currentKeyParts.length === 0) currentKeyParts.push("status:blocked")
    currentGroup.push(
      sanitizeCloudEventInputForStorage({
        kind: "approval",
        approvalStatus: "requested",
        text: q,
        question: true,
        options: ["Reply"]
      })
    )
    flushCurrent(false)
  } else if (opts?.terminalStatus === "failed") {
    if (currentKeyParts.length === 0) currentKeyParts.push("status:failed")
    currentGroup.push(
      sanitizeCloudEventInputForStorage({
        kind: "failed",
        text: "Remote session failed.",
        failed: true,
        stopReason: "failed"
      })
    )
    flushCurrent(false)
  } else if (opts?.terminalStatus === "stopped") {
    if (currentKeyParts.length === 0) currentKeyParts.push("status:stopped")
    currentGroup.push(
      sanitizeCloudEventInputForStorage({
        kind: "cancelled",
        text: "Remote session stopped.",
        stopReason: "stopped"
      })
    )
    flushCurrent(false)
  } else {
    flushCurrent(opts?.terminalStatus === "finished")
  }

  return turns
}

const buildDevinSessionImportSpec = (session: DevinSessionRecord): ExternalSessionImportSpec => {
  const seenPr = new Set<string>()
  for (const m of session.messages) {
    for (const pr of extractPullRequestLinksFromUnknown(m.text)) {
      seenPr.add(pr.url)
    }
  }
  const extraPrEvents = session.pullRequests
    .filter((pr) => !seenPr.has(pr.url))
    .map((pr) => ({
      turnKey: `pr:${pr.owner}/${pr.repo}#${pr.number}`,
      event: makePullRequestArtifactEvent(pr, session.updatedAtMs)
    }))

  const terminalStatus =
    session.status === "finished" ||
    session.status === "failed" ||
    session.status === "stopped" ||
    session.status === "blocked"
      ? session.status
      : undefined

  return {
    externalSessionId: session.sessionId,
    title: session.title,
    sourceDevice: "devin-cloud",
    status: session.status,
    updatedAtMs: session.updatedAtMs,
    turns: groupMessagesIntoTurns(session.messages, {
      extraArtifactEvents: extraPrEvents,
      terminalStatus,
      blockingQuestion: session.blockingQuestion,
      defaultSourceDevice: "devin-cloud"
    })
  }
}

export const importExternalSessionsIdempotently = (input: {
  readonly accountId: string
  readonly runtime: AgentRuntimeRecord
  readonly sessions: ReadonlyArray<ExternalSessionImportSpec>
  readonly store: SessionEventStoreApi
  readonly onSessionMapped?:
    | ((mapping: {
        readonly externalSessionId: string
        readonly conversationId: string
        readonly title: string
      }) => void)
    | undefined
}): Effect.Effect<ExternalSessionSyncResult, RemoteRuntimeError> =>
  Effect.gen(function*() {
    let conversationsCreated = 0
    let importedTurns = 0
    let skippedTurns = 0
    const results: Array<SyncedExternalSessionEntry> = []

    for (const session of input.sessions) {
      const extId = session.externalSessionId.trim()
      if (extId.length === 0) continue
      const conversationId = makeExternalConversationId(input.runtime.runtimeId, extId)
      const cleanTitle =
        sanitizeProviderShortText(session.title, 160) || `${input.runtime.displayName} (${extId})`

      const existingConv = yield* input.store
        .getConversation(input.accountId, conversationId)
        .pipe(
          Effect.mapError(
            (err) => new RemoteRuntimeError(`Session lookup failed: ${err.message}`, 500, "upstream_error")
          )
        )

      let createdConversation = false
      if (existingConv === null) {
        yield* input.store
          .ensureConversation(input.accountId, conversationId, {
            title: cleanTitle,
            workspace: session.workspace ?? "",
            sourceDevice: session.sourceDevice
          })
          .pipe(
            Effect.mapError(
              (err) => new RemoteRuntimeError(`Failed to create imported conversation: ${err.message}`, 500, "upstream_error")
            )
          )
        createdConversation = true
        conversationsCreated += 1
      } else if (existingConv.title !== cleanTitle && cleanTitle.length > 0) {
        yield* input.store
          .updateConversationMeta(input.accountId, conversationId, { title: cleanTitle })
          .pipe(Effect.catch(() => Effect.void))
      }

      const existingEvents = yield* loadAllConversationEvents(
        input.store,
        input.accountId,
        conversationId
      ).pipe(
        Effect.mapError(
          (err) => new RemoteRuntimeError(`Failed to load conversation events: ${err.message}`, 500, "upstream_error")
        )
      )
      const existingTurnIds = new Set<string>(existingEvents.map((e) => e.turn))

      let sessionImported = 0
      let sessionSkipped = 0

      for (const turn of session.turns) {
        if (turn.events.length === 0) continue
        const turnId = makeExternalTurnId(input.runtime.runtimeId, extId, turn.turnKey)
        if (existingTurnIds.has(turnId)) {
          sessionSkipped += 1
          skippedTurns += 1
          continue
        }

        const sanitizedEvents = turn.events.map(sanitizeCloudEventInputForStorage)
        const reply = yield* input.store
          .applySync(input.accountId, {
            operation: `extsync:${conversationId}:${turnId}`,
            conversation: conversationId,
            turn: turnId,
            compute: "cloud",
            ...(turn.model !== undefined
              ? { model: turn.model }
              : session.model !== undefined
                ? { model: session.model }
                : {}),
            sourceDevice: turn.sourceDevice ?? session.sourceDevice,
            ...(session.workspace !== undefined ? { workspace: session.workspace } : {}),
            events: sanitizedEvents
          })
          .pipe(
            Effect.mapError(
              (err) => new RemoteRuntimeError(`Failed to sync external turn: ${err.message}`, 500, "upstream_error")
            )
          )

        existingTurnIds.add(turnId)
        if (reply.replayed) {
          sessionSkipped += 1
          skippedTurns += 1
        } else {
          sessionImported += 1
          importedTurns += 1
        }
      }

      input.onSessionMapped?.({
        externalSessionId: extId,
        conversationId,
        title: cleanTitle
      })

      results.push({
        externalSessionId: extId,
        conversationId,
        title: cleanTitle,
        createdConversation,
        importedTurns: sessionImported,
        skippedTurns: sessionSkipped,
        totalTurns: session.turns.length
      })
    }

    return {
      runtimeId: input.runtime.runtimeId,
      runtimeKind: input.runtime.kind,
      sessionsDiscovered: results.length,
      conversationsCreated,
      importedTurns,
      skippedTurns,
      sessions: results
    }
  })

export interface SyncExternalSessionsOptions {
  readonly accountId: string
  readonly runtime: AgentRuntimeRecord
  readonly credentials?: ResolvedRemoteCredentials | undefined
  readonly store: SessionEventStoreApi
  readonly fetchImpl?: typeof fetch | undefined
  readonly webSocketFactory?: OpenClawWebSocketFactory | undefined
  readonly acpSessionProvider?: AcpExternalSessionProvider | undefined
  readonly limit?: number | undefined
  readonly allowLoopbackForTest?: boolean | undefined
  readonly allowDesktopBridgeLoopbackTunnel?: boolean | undefined
  readonly onSessionMapped?:
    | ((mapping: {
        readonly externalSessionId: string
        readonly conversationId: string
        readonly title: string
      }) => void)
    | undefined
}

/**
 * Discovers active sessions from a Devin API v3 runtime, OpenClaw WS Gateway,
 * or ACP (`session/list` + `session/load`) provider and idempotently imports
 * them into `SessionEventStore`.
 */
export const syncExternalSessions = (
  opts: SyncExternalSessionsOptions
): Effect.Effect<ExternalSessionSyncResult, RemoteRuntimeError> =>
  Effect.gen(function*() {
    const { runtime } = opts
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200)

    if (runtime.kind === "remote_api" && runtime.transportConfig.kind === "remote_api") {
      const devin = makeDevinCloudClient({
        baseUrl: runtime.transportConfig.baseUrl,
        credentials: opts.credentials,
        extraHeaders: runtime.transportConfig.extraHeaders,
        fetchImpl: opts.fetchImpl,
        allowLoopbackForTest: opts.allowLoopbackForTest
      })
      const listed = yield* devin.listSessions({ limit })
      const specs: Array<ExternalSessionImportSpec> = []
      for (const item of listed.slice(0, limit)) {
        const detailed =
          item.messages.length > 0
            ? item
            : yield* devin.getSession(item.sessionId).pipe(Effect.catch(() => Effect.succeed(item)))
        specs.push(buildDevinSessionImportSpec(detailed))
      }
      return yield* importExternalSessionsIdempotently({
        accountId: opts.accountId,
        runtime,
        sessions: specs,
        store: opts.store,
        onSessionMapped: opts.onSessionMapped
      })
    }

    if (runtime.kind === "remote_ws" && runtime.transportConfig.kind === "remote_ws") {
      const allowTunnel =
        opts.allowDesktopBridgeLoopbackTunnel === true || runtime.hostScope === "desktop"
      const openclaw = makeOpenClawGatewayClient({
        baseUrl: runtime.transportConfig.baseUrl,
        credentials: opts.credentials,
        extraHeaders: runtime.transportConfig.extraHeaders,
        webSocketFactory: opts.webSocketFactory,
        allowLoopbackForTest: opts.allowLoopbackForTest,
        allowDesktopBridgeLoopbackTunnel: allowTunnel
      })
      return yield* Effect.ensuring(
        Effect.gen(function*() {
          yield* openclaw.connect()
          const listed = yield* openclaw.listSessions()
          const specs: Array<ExternalSessionImportSpec> = []
          for (const item of listed.slice(0, limit)) {
            const history = yield* openclaw
              .getSessionHistory(item.sessionKey)
              .pipe(Effect.catch(() => Effect.succeed([])))
            const defaultSource = item.channel ? `openclaw:${item.channel}` : "openclaw-gateway"
            specs.push({
              externalSessionId: item.sessionKey,
              title: item.title,
              sourceDevice: defaultSource,
              ...(item.status !== undefined ? { status: item.status } : {}),
              updatedAtMs: item.updatedAtMs,
              turns: groupMessagesIntoTurns(
                history.map((h) => ({
                  ...h,
                  sourceDevice: h.channel ? `openclaw:${h.channel}` : defaultSource
                })),
                {
                  terminalStatus: item.status === "completed" ? "finished" : undefined,
                  defaultSourceDevice: defaultSource
                }
              )
            })
          }
          return yield* importExternalSessionsIdempotently({
            accountId: opts.accountId,
            runtime,
            sessions: specs,
            store: opts.store,
            onSessionMapped: opts.onSessionMapped
          })
        }),
        openclaw.close()
      )
    }

    if (
      (runtime.kind === "acp_local" ||
        runtime.kind === "acp_remote" ||
        runtime.kind === "acp_registry") &&
      opts.acpSessionProvider
    ) {
      const listed = yield* opts.acpSessionProvider.listSessions({
        accountId: opts.accountId,
        runtime
      })
      const specs: Array<ExternalSessionImportSpec> = []
      for (const item of listed.slice(0, limit)) {
        const loaded = yield* opts.acpSessionProvider.loadSession({
          accountId: opts.accountId,
          runtime,
          sessionId: item.sessionId
        })
        const sourceDevice = `acp:${runtime.registryAgentId ?? runtime.runtimeId}`
        let turns: ReadonlyArray<ExternalTurnImportSpec> = []
        if (loaded.events && loaded.events.length > 0) {
          const grouped = new Map<string, Array<CloudSyncEventInput>>()
          for (const entry of loaded.events) {
            const arr = grouped.get(entry.turnKey) ?? []
            arr.push(entry.event)
            grouped.set(entry.turnKey, arr)
          }
          turns = [...grouped.entries()].map(([turnKey, events]) => ({
            turnKey,
            events,
            ...(loaded.model !== undefined ? { model: loaded.model } : {}),
            sourceDevice
          }))
        } else if (loaded.messages && loaded.messages.length > 0) {
          const now = Date.now()
          turns = groupMessagesIntoTurns(
            loaded.messages.map((m, idx) => ({
              id: m.id ?? `acp_${idx}_${sha256Hex(`${m.role}:${m.text}`).slice(0, 10)}`,
              role: m.role,
              text: m.text,
              createdAtMs: m.createdAtMs ?? now + idx
            })),
            {
              model: loaded.model,
              terminalStatus: "finished",
              defaultSourceDevice: sourceDevice
            }
          )
        }

        specs.push({
          externalSessionId: item.sessionId,
          title: loaded.title ?? item.title ?? `${runtime.displayName} ${item.sessionId}`,
          ...(loaded.cwd ?? item.cwd ? { workspace: loaded.cwd ?? item.cwd } : {}),
          ...(loaded.model !== undefined ? { model: loaded.model } : {}),
          sourceDevice,
          ...(item.updatedAtMs !== undefined ? { updatedAtMs: item.updatedAtMs } : {}),
          turns
        })
      }

      return yield* importExternalSessionsIdempotently({
        accountId: opts.accountId,
        runtime,
        sessions: specs,
        store: opts.store,
        onSessionMapped: opts.onSessionMapped
      })
    }

    return yield* Effect.fail(
      new RemoteRuntimeError(
        `External session sync is not supported for runtime kind "${runtime.kind}"${
          runtime.kind.startsWith("acp_") ? " without an ACP session provider." : "."
        }`,
        400,
        "unsupported_runtime"
      )
    )
  })
