import { ConvexClient } from "convex/browser"
import { makeFunctionReference } from "convex/server"
import type { ActivityItem } from "@openagentsinc/shared/wire.ts"
import {
  ATTACHMENTS_TOOL_NAME,
  buildPersistedAttachments,
  defaultImagePrompt,
  encodeAttachmentsToolArgs,
  type ImageAttachment
} from "@openagentsinc/shared/wire.ts"
import {
  E2eeDeviceManager,
  type E2eeApplySyncInput,
  type E2eeDeviceDoc,
  type E2eeEpochDoc,
  type E2eeKeyBundleDoc,
  type E2eeRpcTransport
} from "./E2eeDeviceManager.ts"
import {
  hydrateConvexConversationsIfEncrypted,
  hydrateConvexEventsIfEncrypted,
  hydrateConvexSnapshotIfEncrypted
} from "./kmsHydrationBridge.ts"
import {
  type AppConversationSnapshot,
  type AppConversationSummary,
  type AppLiveAccountProfile,
  type AppLiveCreditStatus,
  type AppLiveGitHubStatus,
  type AppLiveTeamDetails,
  type AppLiveTeamsBundle,
  type AppSavedMessage,
  type ConvexConversationSummary,
  type ConvexLatestTurnWire,
  type ConvexSessionSnapshotWire,
  type ConvexStreamDeltaWire,
  type ConvexTurnEventWire,
  buildAssistantTurnSyncEvents,
  buildMinimalAssistantTurnSyncEvents,
  clipUtf8Bytes,
  DEFAULT_CONVEX_URL,
  extractConvexEnvironmentRepos,
  mapConvexEventsToAppMessages,
  mapConvexSnapshotToAppMessages,
  normalizeConvexAccountProfile,
  normalizeConvexConversations,
  normalizeConvexCreditStatus,
  normalizeConvexGitHubStatus,
  normalizeConvexTeamDetails,
  normalizeConvexTeamsBundle,
  type SyncEventPayload
} from "./SharedSyncNormalizer.ts"

export {
  E2eeDeviceManager,
  type E2eeApplySyncInput,
  type E2eeDeviceDoc,
  type E2eeEpochDoc,
  type E2eeKeyBundleDoc,
  type E2eeRpcTransport,
  type AppConversationSnapshot,
  type AppConversationSummary,
  type AppLiveAccountProfile,
  type AppLiveCreditStatus,
  type AppLiveGitHubStatus,
  type AppLiveTeamDetails,
  type AppLiveTeamsBundle,
  type AppSavedMessage,
  type ConvexConversationSummary,
  type ConvexLatestTurnWire,
  type ConvexSessionSnapshotWire,
  type ConvexStreamDeltaWire,
  type ConvexTurnEventWire,
  type SyncEventPayload,
  buildAssistantTurnSyncEvents,
  buildMinimalAssistantTurnSyncEvents,
  clipUtf8Bytes,
  DEFAULT_CONVEX_URL,
  extractConvexEnvironmentRepos,
  mapConvexEventsToAppMessages,
  mapConvexSnapshotToAppMessages,
  normalizeConvexAccountProfile,
  normalizeConvexConversations,
  normalizeConvexCreditStatus,
  normalizeConvexGitHubStatus,
  normalizeConvexTeamDetails,
  normalizeConvexTeamsBundle
}

const MAX_STREAM_DELTA_BYTES = 32 * 1024
const TOKEN_REFRESH_MARGIN_MS = 60_000
const DEFAULT_RETRY_DELAYS_MS: ReadonlyArray<number> = [300, 1000]
const LIST_EVENTS_PAGE_LIMIT = 500
const LIST_EVENTS_MAX_PAGES = 50
const FALLBACK_POLL_INTERVAL_MS = 5_000

export interface AppConvexSyncToken {
  readonly token: string
  readonly expiresAtMs: number
  readonly accountId: string
  readonly convexUrl: string
}

interface ConvexCreditStatusWire {
  readonly accountId?: string
  readonly balanceUsdMicros?: number
  readonly starterClaimed?: boolean
  readonly starterClaimsUsed?: number
  readonly starterClaimsCap?: number
  readonly starterCapReached?: boolean
  readonly nearestExpiryMs?: number | null
  readonly starterGrant?: {
    readonly expired?: boolean
    readonly githubLogin?: string | null
  } | null
}

const LIST_CONVERSATIONS_QUERY = makeFunctionReference<
  "query",
  { readonly archived?: boolean; readonly limit?: number },
  ReadonlyArray<ConvexConversationSummary>
>("conversations:list")

const SESSION_SNAPSHOT_QUERY = makeFunctionReference<
  "query",
  { readonly conversationId: string },
  ConvexSessionSnapshotWire
>("snapshots:getSessionSnapshot")

const CREDIT_STATUS_QUERY = makeFunctionReference<
  "query",
  { readonly teamId?: string },
  ConvexCreditStatusWire
>("accounts:getCreditStatus")

const TEAMS_LIST_QUERY = makeFunctionReference<
  "query",
  Record<string, never>,
  unknown
>("teams:list")

const TEAM_GET_QUERY = makeFunctionReference<
  "query",
  { readonly teamId: string },
  unknown
>("teams:get")

const PROJECTS_LIST_QUERY = makeFunctionReference<
  "query",
  { readonly teamId?: string; readonly includeArchived?: boolean },
  ReadonlyArray<unknown>
>("projects:list")

const ENVIRONMENTS_LIST_QUERY = makeFunctionReference<
  "query",
  Record<string, never>,
  ReadonlyArray<unknown>
>("environments:list")

const PROJECT_WORKSPACE_QUERY = makeFunctionReference<
  "query",
  { readonly projectId: string },
  unknown
>("projectWorkspace:getWorkspace")

const GITHUB_STATUS_QUERY = makeFunctionReference<
  "query",
  Record<string, never>,
  unknown
>("github:getStatus")

const ACCOUNT_ME_QUERY = makeFunctionReference<
  "query",
  Record<string, never>,
  unknown
>("accounts:me")

const DESKTOP_LIST_HOSTS_QUERY = makeFunctionReference<
  "query",
  Record<string, never>,
  ReadonlyArray<unknown>
>("desktop:listHosts")

export const generateAppUuid = (): string => {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID()
  }
  const hex = () => Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, "0")
  return `${hex()}-${hex().slice(0, 4)}-4${hex().slice(0, 3)}-8${hex().slice(0, 3)}-${hex()}${hex().slice(0, 4)}`
}

export const detectAppSourceDevice = (): string => {
  if (typeof document !== "undefined") {
    const os = document.documentElement?.getAttribute("data-desktop-os")
    if (os === "macos" || os === "linux" || os === "windows" || os === "ios" || os === "android") {
      return `desktop-${os}`
    }
  }
  return "desktop"
}

export const deriveAppTitle = (prompt: string): string => {
  const single = prompt.replace(/\s+/g, " ").trim()
  return single.length <= 72 ? single : `${single.slice(0, 69)}...`
}

export type SyncTokenFetcher = (forceRefresh: boolean) => Promise<AppConvexSyncToken | null>

const sleepMs = (ms: number): Promise<void> =>
  ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms))

const isTransientHttpStatus = (status: number): boolean =>
  status === 408 || status === 425 || status === 429 || status >= 500

export class AppConvexSyncClient {
  private cachedToken: AppConvexSyncToken | null = null
  private e2eeManager: E2eeDeviceManager | null = null
  private readonly getSyncToken: SyncTokenFetcher
  private readonly fetchImpl: typeof fetch
  private readonly retryDelaysMs: ReadonlyArray<number>
  private readonly writeChainByConv = new Map<string, Promise<void>>()
  private readonly inFlightWritesByConv = new Map<string, number>()
  private readonly minCommittedSeqByConv = new Map<string, number>()
  private readonly finalizedTurns = new Set<string>()
  private readonly writeSettledListeners = new Set<(conversationId: string) => void>()

  constructor(opts: {
    readonly getSyncToken: SyncTokenFetcher
    readonly fetchImpl?: typeof fetch | undefined
    readonly retryDelaysMs?: ReadonlyArray<number> | undefined
    readonly e2eeManager?: E2eeDeviceManager | undefined
  }) {
    this.getSyncToken = opts.getSyncToken
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch.bind(globalThis)
    this.retryDelaysMs = opts.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS
    this.e2eeManager = opts.e2eeManager ?? null
  }

  setE2eeManager(manager: E2eeDeviceManager | null): void {
    this.e2eeManager = manager
  }

  getE2eeManager(): E2eeDeviceManager | null {
    return this.e2eeManager
  }

  async flushE2eeOutbox() {
    if (!this.e2eeManager) return null
    return this.e2eeManager.flushOutbox()
  }

  createE2eeRpcTransport(): E2eeRpcTransport {
    const requireOk = async <T>(
      endpoint: "query" | "mutation",
      path: string,
      args: Record<string, unknown>
    ): Promise<T> => {
      const res = await this.callConvexDetailed<T>(endpoint, path, args)
      if (res.ok) return res.value
      const tag = typeof res.errorData?.["_tag"] === "string" ? res.errorData["_tag"] : "ConvexError"
      const reason =
        typeof res.errorData?.["reason"] === "string"
          ? res.errorData["reason"]
          : res.errorMessage ?? `${path} failed (${res.status})`
      throw new Error(`${tag}: ${reason}`)
    }

    return {
      registerE2eeDevice: (args) =>
        requireOk<E2eeDeviceDoc>("mutation", "e2eeDevices:registerE2eeDevice", args),
      approveE2eeDevice: (args) =>
        requireOk<E2eeDeviceDoc>("mutation", "e2eeDevices:approveE2eeDevice", args),
      revokeE2eeDevice: (args) =>
        requireOk("mutation", "e2eeDevices:revokeE2eeDevice", args),
      listE2eeDevices: (args) =>
        requireOk<ReadonlyArray<E2eeDeviceDoc>>("query", "e2eeDevices:listE2eeDevices", args ?? {}),
      getEpochChain: (args) =>
        requireOk<ReadonlyArray<E2eeEpochDoc>>("query", "e2eeDevices:getEpochChain", args ?? {}),
      getDeviceKeyBundle: (args) =>
        requireOk<E2eeKeyBundleDoc | null>("query", "e2eeDevices:getDeviceKeyBundle", args),
      uploadDeviceKeyBundle: (args) =>
        requireOk<E2eeKeyBundleDoc>("mutation", "e2eeDevices:uploadDeviceKeyBundle", args),
      applyEncryptedSync: async (args: E2eeApplySyncInput) => {
        const res = await this.callConvexDetailed<Record<string, unknown>>(
          "mutation",
          "sync:applySync",
          args as unknown as Record<string, unknown>,
          { retryTransient: false }
        )
        if (res.ok) {
          this.recordCommittedSeq(args.conversation, res.value)
          return { kind: "ok", replayed: Boolean(res.value?.["replayed"]) }
        }
        const err = res.errorData
        if (err?.["code"] === "EPOCH_STALE" || err?.["_tag"] === "EpochStaleError") {
          return {
            kind: "epoch_stale",
            minWriteEpoch: Number(err["minWriteEpoch"] ?? 1),
            currentEpoch: Number(err["currentEpoch"] ?? err["minWriteEpoch"] ?? 1)
          }
        }
        if (err?.["code"] === "DEVICE_REVOKED" || err?.["_tag"] === "DeviceRevokedError") {
          return {
            kind: "device_revoked",
            reason: typeof err["reason"] === "string" ? err["reason"] : "DEVICE_REVOKED"
          }
        }
        return {
          kind: "retryable_error",
          message: res.errorMessage ?? `sync:applySync failed (${res.status})`
        }
      }
    }
  }

  clearToken(): void {
    this.cachedToken = null
  }

  hasInFlightWrite(conversationId: string): boolean {
    const id = conversationId.trim()
    return id.length > 0 && (this.inFlightWritesByConv.get(id) ?? 0) > 0
  }

  getMinCommittedSeq(conversationId: string): number {
    const id = conversationId.trim()
    return id.length > 0 ? (this.minCommittedSeqByConv.get(id) ?? 0) : 0
  }

  onWriteSettled(listener: (conversationId: string) => void): () => void {
    this.writeSettledListeners.add(listener)
    return () => {
      this.writeSettledListeners.delete(listener)
    }
  }

  async getToken(forceRefresh = false): Promise<AppConvexSyncToken | null> {
    return this.resolveToken(forceRefresh)
  }

  private async resolveToken(forceRefresh = false): Promise<AppConvexSyncToken | null> {
    const now = Date.now()
    if (
      !forceRefresh &&
      this.cachedToken !== null &&
      this.cachedToken.expiresAtMs - TOKEN_REFRESH_MARGIN_MS > now
    ) {
      return this.cachedToken
    }
    const fresh = await this.getSyncToken(forceRefresh)
    if (!fresh || fresh.token.length === 0) {
      this.cachedToken = null
      return null
    }
    this.cachedToken = fresh
    return fresh
  }

  private enqueueConversationWrite<T>(
    conversationId: string,
    task: () => Promise<T>
  ): Promise<T> {
    const id = conversationId.trim()
    if (id.length === 0) return task()
    this.inFlightWritesByConv.set(id, (this.inFlightWritesByConv.get(id) ?? 0) + 1)
    const prev = this.writeChainByConv.get(id) ?? Promise.resolve()
    const run = prev
      .catch(() => undefined)
      .then(async () => {
        try {
          return await task()
        } finally {
          const remaining = Math.max(0, (this.inFlightWritesByConv.get(id) ?? 1) - 1)
          if (remaining === 0) {
            this.inFlightWritesByConv.delete(id)
            for (const listener of this.writeSettledListeners) {
              try {
                listener(id)
              } catch {
                // ignore listener errors
              }
            }
          } else {
            this.inFlightWritesByConv.set(id, remaining)
          }
        }
      })
    const tail = run.then(
      () => undefined,
      () => undefined
    )
    this.writeChainByConv.set(id, tail)
    void tail.finally(() => {
      if (this.writeChainByConv.get(id) === tail) {
        this.writeChainByConv.delete(id)
      }
    })
    return run
  }

  private recordCommittedSeq(conversationId: string, res: Record<string, unknown> | null): void {
    if (!res) return
    const seq = res["lastEventSeq"]
    if (typeof seq === "number" && Number.isFinite(seq) && seq > 0) {
      const id = conversationId.trim()
      if (id.length > 0) {
        const prev = this.minCommittedSeqByConv.get(id) ?? 0
        if (seq > prev) {
          this.minCommittedSeqByConv.set(id, seq)
        }
      }
    }
  }

  private async callConvexDetailed<T>(
    endpoint: "query" | "mutation",
    path: string,
    args: Record<string, unknown>,
    opts?: { readonly retryTransient?: boolean | undefined }
  ): Promise<
    | { readonly ok: true; readonly value: T }
    | {
        readonly ok: false
        readonly status: number
        readonly errorData: Record<string, unknown> | undefined
        readonly errorMessage: string | undefined
      }
  > {
    const retryTransient = opts?.retryTransient !== false
    const maxTransientAttempts = retryTransient ? this.retryDelaysMs.length + 1 : 1
    let authRetried = false
    let transientAttempt = 0

    while (transientAttempt < maxTransientAttempts) {
      const grant = await this.resolveToken(authRetried && transientAttempt === 0)
      if (!grant) {
        return { ok: false, status: 401, errorData: undefined, errorMessage: "No sync token" }
      }
      const base = (grant.convexUrl || DEFAULT_CONVEX_URL).replace(/\/+$/, "")
      try {
        const res = await this.fetchImpl(`${base}/api/${endpoint}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            authorization: `Bearer ${grant.token}`
          },
          body: JSON.stringify({ path, args, format: "json" })
        })
        const raw = await res.text()
        let parsed: Record<string, unknown> | null = null
        try {
          const decoded: unknown = JSON.parse(raw)
          if (typeof decoded === "object" && decoded !== null && !Array.isArray(decoded)) {
            parsed = decoded as Record<string, unknown>
          }
        } catch {
          parsed = null
        }

        if (res.ok && parsed?.["status"] === "success") {
          return { ok: true, value: (parsed["value"] as T) ?? (null as T) }
        }

        const errData = parsed?.["errorData"] as Record<string, unknown> | undefined
        const isDeviceRevoked =
          errData?.["code"] === "DEVICE_REVOKED" || errData?.["_tag"] === "DeviceRevokedError"
        const isAuthErr =
          !isDeviceRevoked &&
          (res.status === 401 ||
            res.status === 403 ||
            errData?.["_tag"] === "UnauthenticatedError")
        if (isAuthErr && !authRetried) {
          authRetried = true
          this.cachedToken = null
          continue
        }

        if (
          retryTransient &&
          isTransientHttpStatus(res.status) &&
          transientAttempt + 1 < maxTransientAttempts
        ) {
          const delay = this.retryDelaysMs[transientAttempt] ?? 0
          transientAttempt += 1
          await sleepMs(delay)
          continue
        }

        return {
          ok: false,
          status: res.status,
          errorData: errData,
          errorMessage:
            typeof parsed?.["errorMessage"] === "string" ? parsed["errorMessage"] : undefined
        }
      } catch (err) {
        if (retryTransient && transientAttempt + 1 < maxTransientAttempts) {
          const delay = this.retryDelaysMs[transientAttempt] ?? 0
          transientAttempt += 1
          await sleepMs(delay)
          continue
        }
        return {
          ok: false,
          status: 0,
          errorData: undefined,
          errorMessage: err instanceof Error ? err.message : String(err)
        }
      }
    }
    return { ok: false, status: 0, errorData: undefined, errorMessage: "Retry budget exhausted" }
  }

  private async callConvex<T>(
    endpoint: "query" | "mutation",
    path: string,
    args: Record<string, unknown>,
    opts?: { readonly retryTransient?: boolean | undefined }
  ): Promise<T | null> {
    const res = await this.callConvexDetailed<T>(endpoint, path, args, opts)
    return res.ok ? res.value : null
  }

  async saveUserMessage(params: {
    readonly conversationId: string
    readonly turnId: string
    readonly text: string
    readonly attachments?: ReadonlyArray<ImageAttachment> | undefined
    readonly cwd: string
    readonly isFirstMessage: boolean
    readonly model?: string | undefined
    readonly sourceDevice?: string | undefined
  }): Promise<boolean> {
    const persisted =
      params.attachments && params.attachments.length > 0
        ? buildPersistedAttachments(params.attachments)
        : []
    const effectiveText =
      params.text.trim().length > 0
        ? params.text
        : persisted.length > 0
          ? defaultImagePrompt(persisted.length)
          : ""
    const clipped = clipUtf8Bytes(effectiveText)
    if (clipped.length === 0 && persisted.length === 0) return false

    return this.enqueueConversationWrite(params.conversationId, async () => {
      const now = Date.now()
      const events: Array<SyncEventPayload> = [
        {
          kind: "user_message",
          text: clipped,
          createdMs: now
        }
      ]
      if (persisted.length > 0) {
        events.push({
          kind: "tool_call",
          toolId: `att-${params.turnId}`,
          toolName: ATTACHMENTS_TOOL_NAME,
          toolArgs: encodeAttachmentsToolArgs(persisted),
          createdMs: now + 1
        })
      }
      const resolvedModel = (params.model ?? "").trim() || "google/gemini-4-neon"
      const args: Record<string, unknown> = {
        operation: `app-u:${params.conversationId}:${params.turnId}`,
        conversation: params.conversationId,
        turn: params.turnId,
        compute: "local",
        model: resolvedModel,
        costMsat: 0,
        sourceDevice: params.sourceDevice ?? detectAppSourceDevice(),
        workspace: params.cwd,
        userText: clipped,
        events
      }
      if (params.isFirstMessage) {
        args["title"] = deriveAppTitle(clipped)
      }
      const res = await this.callConvex<Record<string, unknown>>("mutation", "sync:applySync", args)
      this.recordCommittedSeq(params.conversationId, res)
      return res !== null
    })
  }

  async appendStreamDelta(params: {
    readonly conversationId: string
    readonly turnId: string
    readonly kind: "thinking_delta" | "text_delta"
    readonly text: string
    readonly deltaSeq?: number | undefined
  }): Promise<boolean> {
    const convId = params.conversationId.trim()
    const turnId = params.turnId.trim()
    const turnKey = `${convId}:${turnId}`
    if (convId.length === 0 || turnId.length === 0 || this.finalizedTurns.has(turnKey)) {
      return false
    }
    const clipped = clipUtf8Bytes(params.text, MAX_STREAM_DELTA_BYTES)
    if (clipped.length === 0) return false

    // Wait for an earlier user_message write on this conversation to land before streaming deltas,
    // without blocking final saveAssistantTurn in the main write queue.
    const existingChain = this.writeChainByConv.get(convId)
    if (existingChain) {
      await existingChain.catch(() => undefined)
    }
    if (this.finalizedTurns.has(turnKey)) return false

    const args: Record<string, unknown> = {
      conversationId: convId,
      turnId,
      kind: params.kind,
      text: clipped
    }
    if (typeof params.deltaSeq === "number" && Number.isFinite(params.deltaSeq) && params.deltaSeq > 0) {
      args["deltaSeq"] = params.deltaSeq
    }
    const res = await this.callConvex<Record<string, unknown>>(
      "mutation",
      "events:appendStreamDelta",
      args,
      { retryTransient: false }
    )
    return res !== null
  }

  async saveAssistantTurn(params: {
    readonly conversationId: string
    readonly turnId: string
    readonly text: string
    readonly activity: ReadonlyArray<ActivityItem>
    readonly errorText: string
    readonly ending: string
    readonly cwd: string
    readonly model?: string | undefined
    readonly sourceDevice?: string | undefined
  }): Promise<boolean> {
    const turnKey = `${params.conversationId.trim()}:${params.turnId.trim()}`
    this.finalizedTurns.add(turnKey)
    if (this.finalizedTurns.size > 200) {
      const oldest = this.finalizedTurns.values().next().value
      if (oldest !== undefined) this.finalizedTurns.delete(oldest)
    }

    return this.enqueueConversationWrite(params.conversationId, async () => {
      const now = Date.now()
      const clippedOutput = clipUtf8Bytes(params.text)
      const events = buildAssistantTurnSyncEvents({
        text: clippedOutput,
        activity: params.activity,
        errorText: params.errorText,
        ending: params.ending,
        createdMs: now
      })
      const resolvedModel = (params.model ?? "").trim() || "google/gemini-4-neon"
      const baseArgs: Record<string, unknown> = {
        conversation: params.conversationId,
        turn: params.turnId,
        compute: "local",
        model: resolvedModel,
        costMsat: 0,
        sourceDevice: params.sourceDevice ?? detectAppSourceDevice(),
        workspace: params.cwd,
        output: clippedOutput,
        stopReason: params.ending || "finished"
      }
      if (params.errorText.length > 0) {
        baseArgs["error"] = clipUtf8Bytes(params.errorText, 16 * 1024)
      }

      const fullRes = await this.callConvex<Record<string, unknown>>("mutation", "sync:applySync", {
        ...baseArgs,
        operation: `app-a:${params.conversationId}:${params.turnId}`,
        events
      })
      if (fullRes !== null) {
        this.recordCommittedSeq(params.conversationId, fullRes)
        return true
      }

      // Fallback: if a large full-activity turn was rejected, guarantee the final answer still persists.
      if (events.length > 1) {
        const minimalEvents = buildMinimalAssistantTurnSyncEvents({
          text: clippedOutput,
          errorText: params.errorText,
          ending: params.ending,
          createdMs: now
        })
        const minimalRes = await this.callConvex<Record<string, unknown>>("mutation", "sync:applySync", {
          ...baseArgs,
          operation: `app-a:${params.conversationId}:${params.turnId}:min`,
          events: minimalEvents
        })
        if (minimalRes !== null) {
          this.recordCommittedSeq(params.conversationId, minimalRes)
          return true
        }
      }

      return false
    })
  }

  async listConversations(limit = 50): Promise<ReadonlyArray<AppConversationSummary> | null> {
    const list = await this.callConvex<ReadonlyArray<ConvexConversationSummary>>(
      "query",
      "conversations:list",
      { archived: false, limit }
    )
    if (!Array.isArray(list)) return null
    return normalizeConvexConversations(await hydrateConvexConversationsIfEncrypted(list, limit))
  }

  async loadConversationEvents(
    conversationId: string,
    startAfterSeq?: number | undefined
  ): Promise<ReadonlyArray<ConvexTurnEventWire> | null> {
    const id = conversationId.trim()
    if (id.length === 0) return []
    const allEvents: Array<ConvexTurnEventWire> = []
    let afterSeq: number | undefined = startAfterSeq

    for (let page = 0; page < LIST_EVENTS_MAX_PAGES; page += 1) {
      const args: Record<string, unknown> = {
        conversationId: id,
        limit: LIST_EVENTS_PAGE_LIMIT
      }
      if (afterSeq !== undefined) {
        args["afterSeq"] = afterSeq
      }
      const chunk = await this.callConvex<ReadonlyArray<ConvexTurnEventWire>>(
        "query",
        "events:listEvents",
        args
      )
      if (!Array.isArray(chunk)) {
        return page === 0 ? null : allEvents
      }
      if (chunk.length === 0) break
      allEvents.push(...chunk)
      if (chunk.length < LIST_EVENTS_PAGE_LIMIT) break
      const last = chunk[chunk.length - 1]
      const lastSeq = typeof last?.sequence === "number" ? last.sequence : undefined
      if (lastSeq === undefined || (afterSeq !== undefined && lastSeq <= afterSeq)) break
      afterSeq = lastSeq
    }

    return allEvents
  }

  async loadConversation(conversationId: string): Promise<ReadonlyArray<AppSavedMessage> | null> {
    const events = await this.loadConversationEvents(conversationId)
    if (events === null) return null
    return mapConvexEventsToAppMessages(events)
  }

  async loadConversationSnapshot(
    conversationId: string
  ): Promise<AppConversationSnapshot | null> {
    const id = conversationId.trim()
    if (id.length === 0) {
      return {
        conversationId: "",
        lastEventSeq: 0,
        updatedMs: 0,
        messages: [],
        remoteStreaming: false
      }
    }

    const rawSnap = await this.callConvex<ConvexSessionSnapshotWire>(
      "query",
      "snapshots:getSessionSnapshot",
      { conversationId: id }
    )
    if (rawSnap && typeof rawSnap === "object") {
      const events = Array.isArray(rawSnap.events) ? [...rawSnap.events] : []
      const convSeq =
        typeof rawSnap.conversation?.lastEventSeq === "number" &&
        Number.isFinite(rawSnap.conversation.lastEventSeq)
          ? rawSnap.conversation.lastEventSeq
          : 0
      const lastSeq =
        events.length > 0 && typeof events[events.length - 1]?.sequence === "number"
          ? events[events.length - 1]!.sequence!
          : 0
      if (convSeq > lastSeq && lastSeq > 0) {
        const tail = await this.loadConversationEvents(id, lastSeq)
        if (tail && tail.length > 0) {
          events.push(...tail)
        }
      }
      const hydratedSnap = await hydrateConvexSnapshotIfEncrypted(id, rawSnap.conversation, events)
      return mapConvexSnapshotToAppMessages(
        {
          ...rawSnap,
          conversation: hydratedSnap.conversation,
          events: hydratedSnap.events
        },
        { conversationId: id }
      )
    }

    const fallbackEvents = await this.loadConversationEvents(id)
    if (fallbackEvents === null) return null
    const hydratedFallback = await hydrateConvexEventsIfEncrypted(id, fallbackEvents)
    let maxSeq = 0
    let maxMs = 0
    for (const ev of hydratedFallback) {
      if (typeof ev.sequence === "number" && ev.sequence > maxSeq) maxSeq = ev.sequence
      if (typeof ev.createdMs === "number" && ev.createdMs > maxMs) maxMs = ev.createdMs
    }
    return {
      conversationId: id,
      lastEventSeq: maxSeq,
      updatedMs: maxMs,
      messages: mapConvexEventsToAppMessages(hydratedFallback),
      remoteStreaming: false
    }
  }

  async getCreditStatus(): Promise<AppLiveCreditStatus | null> {
    const raw = await this.callConvex<ConvexCreditStatusWire>(
      "query",
      "accounts:getCreditStatus",
      {}
    )
    return normalizeConvexCreditStatus(raw)
  }

  async listTeams(): Promise<AppLiveTeamsBundle | null> {
    const raw = await this.callConvex<unknown>("query", "teams:list", {})
    return normalizeConvexTeamsBundle(raw)
  }

  async getTeamDetails(teamId: string): Promise<AppLiveTeamDetails | null> {
    const clean = teamId.trim()
    if (clean.length === 0) return null
    const raw = await this.callConvex<unknown>("query", "teams:get", { teamId: clean })
    return normalizeConvexTeamDetails(clean, raw)
  }

  async listProjects(teamId: string | null): Promise<ReadonlyArray<unknown> | null> {
    const clean = teamId?.trim() ?? ""
    const args: Record<string, unknown> =
      clean.length > 0 ? { teamId: clean, includeArchived: true } : { includeArchived: true }
    const raw = await this.callConvex<unknown>("query", "projects:list", args)
    return Array.isArray(raw) ? raw : null
  }

  async listEnvironmentRepos(): Promise<ReadonlyArray<string> | null> {
    const raw = await this.callConvex<unknown>("query", "environments:list", {})
    return Array.isArray(raw) ? extractConvexEnvironmentRepos(raw) : null
  }

  async getProjectWorkspace(projectId: string): Promise<unknown> {
    const clean = projectId.trim()
    if (clean.length === 0) return null
    return await this.callConvex<unknown>("query", "projectWorkspace:getWorkspace", {
      projectId: clean
    })
  }

  async getGitHubStatus(): Promise<AppLiveGitHubStatus | null> {
    const raw = await this.callConvex<unknown>("query", "github:getStatus", {})
    if (raw === null) return { connected: false, login: null, needsReauth: false }
    return normalizeConvexGitHubStatus(raw)
  }

  async getAccountProfile(): Promise<AppLiveAccountProfile | null> {
    const raw = await this.callConvex<unknown>("query", "accounts:me", {})
    return normalizeConvexAccountProfile(raw)
  }

  async listDesktopHosts(): Promise<ReadonlyArray<unknown> | null> {
    const raw = await this.callConvex<unknown>("query", "desktop:listHosts", {})
    return Array.isArray(raw) ? raw : null
  }

  async loadLatestConversation(): Promise<{
    readonly conversations: ReadonlyArray<AppConversationSummary>
    readonly conversationId: string
    readonly lastEventSeq: number
    readonly messages: ReadonlyArray<AppSavedMessage>
  } | null> {
    const conversations = await this.listConversations(50)
    if (conversations === null) return null
    const latest = conversations[0]
    if (!latest) {
      return {
        conversations: [],
        conversationId: "",
        lastEventSeq: 0,
        messages: []
      }
    }
    const snapshot = await this.loadConversationSnapshot(latest.id)
    return {
      conversations,
      conversationId: latest.id,
      lastEventSeq: snapshot?.lastEventSeq ?? 0,
      messages: snapshot?.messages ?? []
    }
  }
}

export class AppConvexLiveConnection {
  private readonly syncClient: AppConvexSyncClient
  private readonly onConversations: (
    accountId: string,
    conversations: ReadonlyArray<AppConversationSummary>
  ) => void
  private readonly onSnapshot: (
    accountId: string,
    snapshot: AppConversationSnapshot
  ) => void
  private readonly onCreditsStatus:
    | ((accountId: string, credits: AppLiveCreditStatus) => void)
    | undefined
  private readonly onTeams:
    | ((accountId: string, bundle: AppLiveTeamsBundle) => void)
    | undefined
  private readonly onTeamDetails:
    | ((accountId: string, details: AppLiveTeamDetails) => void)
    | undefined
  private readonly onProjects:
    | ((accountId: string, teamId: string | null, projects: ReadonlyArray<unknown>) => void)
    | undefined
  private readonly onCachedRepos:
    | ((accountId: string, repos: ReadonlyArray<string>) => void)
    | undefined
  private readonly onProjectWorkspace:
    | ((accountId: string, projectId: string, rawWorkspace: unknown) => void)
    | undefined
  private readonly onGitHubStatus:
    | ((accountId: string, status: AppLiveGitHubStatus) => void)
    | undefined
  private readonly onAccountProfile:
    | ((accountId: string, profile: AppLiveAccountProfile) => void)
    | undefined
  private readonly onDesktopHosts:
    | ((accountId: string, rawHosts: ReadonlyArray<unknown>) => void)
    | undefined
  private accountId = ""
  private watchedConversationId = ""
  private watchedProjectsTeamId: string | null = null
  private watchedTeamDetailsId = ""
  private watchedProjectWorkspaceId = ""
  private client: ConvexClient | null = null
  private unsubConversations: (() => void) | null = null
  private unsubSnapshot: (() => void) | null = null
  private unsubCredits: (() => void) | null = null
  private unsubTeams: (() => void) | null = null
  private unsubTeamDetails: (() => void) | null = null
  private unsubProjects: (() => void) | null = null
  private unsubEnvironments: (() => void) | null = null
  private unsubProjectWorkspace: (() => void) | null = null
  private unsubGitHubStatus: (() => void) | null = null
  private unsubAccountProfile: (() => void) | null = null
  private unsubDesktopHosts: (() => void) | null = null
  private unsubWriteSettled: (() => void) | null = null
  private pollTimer: ReturnType<typeof setInterval> | null = null
  private startGen = 0
  private snapshotFetchGen = 0
  private lastDeliveredSeqByConv = new Map<string, number>()
  private pendingResyncAfterWrite = new Set<string>()
  private wsConnected = false

  constructor(opts: {
    readonly syncClient: AppConvexSyncClient
    readonly onConversations: (
      accountId: string,
      conversations: ReadonlyArray<AppConversationSummary>
    ) => void
    readonly onSnapshot: (
      accountId: string,
      snapshot: AppConversationSnapshot
    ) => void
    readonly onCreditsStatus?:
      | ((accountId: string, credits: AppLiveCreditStatus) => void)
      | undefined
    readonly onTeams?:
      | ((accountId: string, bundle: AppLiveTeamsBundle) => void)
      | undefined
    readonly onTeamDetails?:
      | ((accountId: string, details: AppLiveTeamDetails) => void)
      | undefined
    readonly onProjects?:
      | ((accountId: string, teamId: string | null, projects: ReadonlyArray<unknown>) => void)
      | undefined
    readonly onCachedRepos?:
      | ((accountId: string, repos: ReadonlyArray<string>) => void)
      | undefined
    readonly onProjectWorkspace?:
      | ((accountId: string, projectId: string, rawWorkspace: unknown) => void)
      | undefined
    readonly onGitHubStatus?:
      | ((accountId: string, status: AppLiveGitHubStatus) => void)
      | undefined
    readonly onAccountProfile?:
      | ((accountId: string, profile: AppLiveAccountProfile) => void)
      | undefined
    readonly onDesktopHosts?:
      | ((accountId: string, rawHosts: ReadonlyArray<unknown>) => void)
      | undefined
  }) {
    this.syncClient = opts.syncClient
    this.onConversations = opts.onConversations
    this.onSnapshot = opts.onSnapshot
    this.onCreditsStatus = opts.onCreditsStatus
    this.onTeams = opts.onTeams
    this.onTeamDetails = opts.onTeamDetails
    this.onProjects = opts.onProjects
    this.onCachedRepos = opts.onCachedRepos
    this.onProjectWorkspace = opts.onProjectWorkspace
    this.onGitHubStatus = opts.onGitHubStatus
    this.onAccountProfile = opts.onAccountProfile
    this.onDesktopHosts = opts.onDesktopHosts
  }

  start(accountId: string): void {
    const trimmed = accountId.trim()
    if (trimmed.length === 0) {
      this.stop()
      return
    }
    if (this.accountId === trimmed && this.client !== null) {
      return
    }
    this.stop()
    this.accountId = trimmed
    const myGen = ++this.startGen

    this.unsubWriteSettled = this.syncClient.onWriteSettled((convId) => {
      if (this.accountId !== trimmed) return
      if (this.pendingResyncAfterWrite.delete(convId) && convId === this.watchedConversationId) {
        void this.refreshConversationHttp(trimmed, convId)
      }
    })

    if (typeof setInterval === "function") {
      this.pollTimer = setInterval(() => {
        if (this.accountId !== trimmed) return
        if (!this.wsConnected) {
          void this.refreshNow()
        }
      }, FALLBACK_POLL_INTERVAL_MS)
    }

    void this.connectWebSocket(trimmed, myGen)
  }

  watchConversation(conversationId: string): void {
    const next = conversationId.trim()
    if (next === this.watchedConversationId) return
    this.watchedConversationId = next
    if (this.unsubSnapshot !== null) {
      try {
        this.unsubSnapshot()
      } catch {
        // ignore
      }
      this.unsubSnapshot = null
    }
    if (this.client !== null && this.accountId.length > 0 && next.length > 0) {
      this.subscribeToSnapshot(this.client, this.accountId, next)
    }
  }

  unwatchConversation(conversationId: string): void {
    if (this.watchedConversationId === conversationId.trim()) {
      this.watchConversation("")
    }
  }

  private subscribeToCredits(
    client: ConvexClient,
    accountId: string,
    teamId: string | null
  ): void {
    if (!this.onCreditsStatus) return
    if (this.unsubCredits !== null) {
      try {
        this.unsubCredits()
      } catch {
        // ignore
      }
      this.unsubCredits = null
    }
    const cleanTeamId = teamId && teamId.trim().length > 0 ? teamId.trim() : undefined
    this.unsubCredits = client.onUpdate(
      CREDIT_STATUS_QUERY,
      cleanTeamId !== undefined ? { teamId: cleanTeamId } : {},
      (rawStatus) => {
        if (this.accountId !== accountId) return
        if ((this.watchedProjectsTeamId ?? undefined) !== cleanTeamId) return
        const normalized = normalizeConvexCreditStatus(rawStatus)
        if (!normalized) return
        this.wsConnected = true
        this.onCreditsStatus?.(accountId, normalized)
      },
      () => {
        // Query errors (e.g. transient token refresh) are recovered by ConvexClient + focus refresh.
      }
    )
  }

  watchProjectsTeam(teamId: string | null): void {
    const next = teamId && teamId.trim().length > 0 ? teamId.trim() : null
    if (next === this.watchedProjectsTeamId) return
    this.watchedProjectsTeamId = next
    if (this.unsubProjects !== null) {
      try {
        this.unsubProjects()
      } catch {
        // ignore
      }
      this.unsubProjects = null
    }
    if (this.client !== null && this.accountId.length > 0 && this.onProjects) {
      this.subscribeToProjects(this.client, this.accountId, next)
    }
    if (this.client !== null && this.accountId.length > 0 && this.onCreditsStatus) {
      this.subscribeToCredits(this.client, this.accountId, next)
    }
  }

  watchTeamDetails(teamId: string | null): void {
    const next = teamId ? teamId.trim() : ""
    if (next === this.watchedTeamDetailsId) return
    this.watchedTeamDetailsId = next
    if (this.unsubTeamDetails !== null) {
      try {
        this.unsubTeamDetails()
      } catch {
        // ignore
      }
      this.unsubTeamDetails = null
    }
    if (this.client !== null && this.accountId.length > 0 && next.length > 0 && this.onTeamDetails) {
      this.subscribeToTeamDetails(this.client, this.accountId, next)
    }
  }

  unwatchTeamDetails(teamId: string): void {
    if (this.watchedTeamDetailsId === teamId.trim()) {
      this.watchTeamDetails(null)
    }
  }

  watchProjectWorkspace(projectId: string | null): void {
    const next = projectId ? projectId.trim() : ""
    if (next === this.watchedProjectWorkspaceId) return
    this.watchedProjectWorkspaceId = next
    if (this.unsubProjectWorkspace !== null) {
      try {
        this.unsubProjectWorkspace()
      } catch {
        // ignore
      }
      this.unsubProjectWorkspace = null
    }
    if (
      this.client !== null &&
      this.accountId.length > 0 &&
      next.length > 0 &&
      this.onProjectWorkspace
    ) {
      this.subscribeToProjectWorkspace(this.client, this.accountId, next)
    }
  }

  unwatchProjectWorkspace(projectId: string): void {
    if (this.watchedProjectWorkspaceId === projectId.trim()) {
      this.watchProjectWorkspace(null)
    }
  }

  async refreshNow(): Promise<void> {
    const accountId = this.accountId
    if (accountId.length === 0) return
    if (this.client === null && typeof WebSocket !== "undefined") {
      void this.connectWebSocket(accountId, ++this.startGen)
    }
    const projectsTeamId = this.watchedProjectsTeamId
    const teamDetailsId = this.watchedTeamDetailsId
    const projectWorkspaceId = this.watchedProjectWorkspaceId
    const [
      conversations,
      credits,
      teams,
      teamDetails,
      projects,
      cachedRepos,
      projectWorkspace,
      githubStatus,
      accountProfile,
      desktopHosts
    ] = await Promise.all([
      this.syncClient.listConversations(50),
      this.onCreditsStatus ? this.syncClient.getCreditStatus() : Promise.resolve(null),
      this.onTeams ? this.syncClient.listTeams() : Promise.resolve(null),
      this.onTeamDetails && teamDetailsId.length > 0
        ? this.syncClient.getTeamDetails(teamDetailsId)
        : Promise.resolve(null),
      this.onProjects ? this.syncClient.listProjects(projectsTeamId) : Promise.resolve(null),
      this.onCachedRepos ? this.syncClient.listEnvironmentRepos() : Promise.resolve(null),
      this.onProjectWorkspace && projectWorkspaceId.length > 0
        ? this.syncClient.getProjectWorkspace(projectWorkspaceId)
        : Promise.resolve(null),
      this.onGitHubStatus ? this.syncClient.getGitHubStatus() : Promise.resolve(null),
      this.onAccountProfile ? this.syncClient.getAccountProfile() : Promise.resolve(null),
      this.onDesktopHosts ? this.syncClient.listDesktopHosts() : Promise.resolve(null)
    ])
    if (this.accountId !== accountId) return
    if (conversations !== null) {
      this.onConversations(accountId, conversations)
    }
    if (credits !== null && this.onCreditsStatus) {
      this.onCreditsStatus(accountId, credits)
    }
    if (teams !== null && this.onTeams) {
      this.onTeams(accountId, teams)
    }
    if (teamDetails !== null && this.onTeamDetails && this.watchedTeamDetailsId === teamDetailsId) {
      this.onTeamDetails(accountId, teamDetails)
    }
    if (projects !== null && this.onProjects && this.watchedProjectsTeamId === projectsTeamId) {
      this.onProjects(accountId, projectsTeamId, projects)
    }
    if (cachedRepos !== null && this.onCachedRepos) {
      this.onCachedRepos(accountId, cachedRepos)
    }
    if (
      projectWorkspace !== null &&
      this.onProjectWorkspace &&
      this.watchedProjectWorkspaceId === projectWorkspaceId
    ) {
      this.onProjectWorkspace(accountId, projectWorkspaceId, projectWorkspace)
    }
    if (githubStatus !== null && this.onGitHubStatus) {
      this.onGitHubStatus(accountId, githubStatus)
    }
    if (accountProfile !== null && this.onAccountProfile) {
      this.onAccountProfile(accountId, accountProfile)
    }
    if (desktopHosts !== null && this.onDesktopHosts) {
      this.onDesktopHosts(accountId, desktopHosts)
    }
    const convId = this.watchedConversationId
    if (convId.length > 0) {
      await this.refreshConversationHttp(accountId, convId)
    }
  }

  stop(): void {
    this.startGen += 1
    this.snapshotFetchGen += 1
    this.accountId = ""
    this.watchedConversationId = ""
    this.watchedProjectsTeamId = null
    this.watchedTeamDetailsId = ""
    this.watchedProjectWorkspaceId = ""
    this.wsConnected = false
    this.lastDeliveredSeqByConv.clear()
    this.pendingResyncAfterWrite.clear()

    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
    const unsubs = [
      this.unsubSnapshot,
      this.unsubConversations,
      this.unsubCredits,
      this.unsubTeams,
      this.unsubTeamDetails,
      this.unsubProjects,
      this.unsubEnvironments,
      this.unsubProjectWorkspace,
      this.unsubGitHubStatus,
      this.unsubAccountProfile,
      this.unsubDesktopHosts
    ]
    this.unsubSnapshot = null
    this.unsubConversations = null
    this.unsubCredits = null
    this.unsubTeams = null
    this.unsubTeamDetails = null
    this.unsubProjects = null
    this.unsubEnvironments = null
    this.unsubProjectWorkspace = null
    this.unsubGitHubStatus = null
    this.unsubAccountProfile = null
    this.unsubDesktopHosts = null
    for (const unsub of unsubs) {
      if (unsub !== null) {
        try {
          unsub()
        } catch {
          // ignore
        }
      }
    }
    if (this.unsubWriteSettled !== null) {
      this.unsubWriteSettled()
      this.unsubWriteSettled = null
    }
    if (this.client !== null) {
      const closing = this.client
      this.client = null
      void closing.close().catch(() => undefined)
    }
  }

  private async connectWebSocket(accountId: string, gen: number): Promise<void> {
    if (typeof WebSocket === "undefined") {
      return
    }
    const grant = await this.syncClient.getToken(false)
    if (gen !== this.startGen || this.accountId !== accountId || !grant) {
      return
    }
    const convexUrl = (grant.convexUrl || DEFAULT_CONVEX_URL).replace(/\/+$/, "")
    let client: ConvexClient
    try {
      client = new ConvexClient(convexUrl, {
        skipConvexDeploymentUrlCheck: true,
        unsavedChangesWarning: false
      })
    } catch {
      return
    }
    if (gen !== this.startGen || this.accountId !== accountId) {
      void client.close().catch(() => undefined)
      return
    }

    this.client = client
    client.setAuth(async ({ forceRefreshToken }) => {
      const nextGrant = await this.syncClient.getToken(forceRefreshToken)
      return nextGrant?.token ?? null
    })

    const updateConnState = () => {
      try {
        this.wsConnected = client.connectionState().isWebSocketConnected
      } catch {
        this.wsConnected = false
      }
    }
    updateConnState()
    try {
      client.client.subscribeToConnectionState((state) => {
        if (this.client === client) {
          const becameConnected = !this.wsConnected && state.isWebSocketConnected
          this.wsConnected = state.isWebSocketConnected
          if (becameConnected && this.watchedConversationId.length > 0) {
            void this.refreshConversationHttp(accountId, this.watchedConversationId)
          }
        }
      })
    } catch {
      // ignore if internal subscription unavailable
    }

    this.unsubConversations = client.onUpdate(
      LIST_CONVERSATIONS_QUERY,
      { archived: false, limit: 50 },
      (rawList) => {
        if (this.accountId !== accountId || !Array.isArray(rawList)) return
        this.wsConnected = true
        this.onConversations(accountId, normalizeConvexConversations(rawList))

        // If the active conversation has advanced beyond the last delivered snapshot
        // (for instance >4,096 events or a delayed snapshot), pull the latest snapshot over HTTP.
        const watched = this.watchedConversationId
        if (watched.length > 0) {
          const row = rawList.find(
            (item) => typeof item.externalId === "string" && item.externalId.trim() === watched
          )
          const rowSeq =
            typeof row?.lastEventSeq === "number" && Number.isFinite(row.lastEventSeq)
              ? row.lastEventSeq
              : 0
          const deliveredSeq = this.lastDeliveredSeqByConv.get(watched) ?? 0
          if (rowSeq > deliveredSeq && rowSeq >= 4096) {
            void this.refreshConversationHttp(accountId, watched)
          }
        }
      },
      () => {
        // Query errors (e.g. transient token refresh) are recovered by ConvexClient + focus refresh.
      }
    )

    if (this.onCreditsStatus) {
      this.subscribeToCredits(client, accountId, this.watchedProjectsTeamId)
    }

    if (this.onTeams) {
      this.unsubTeams = client.onUpdate(
        TEAMS_LIST_QUERY,
        {},
        (rawTeams) => {
          if (this.accountId !== accountId) return
          const normalized = normalizeConvexTeamsBundle(rawTeams)
          if (!normalized) return
          this.wsConnected = true
          this.onTeams?.(accountId, normalized)
        },
        () => {
          // Recovered by ConvexClient + focus refresh.
        }
      )
    }

    if (this.onProjects) {
      this.subscribeToProjects(client, accountId, this.watchedProjectsTeamId)
    }

    if (this.onCachedRepos) {
      this.unsubEnvironments = client.onUpdate(
        ENVIRONMENTS_LIST_QUERY,
        {},
        (rawEnvs) => {
          if (this.accountId !== accountId || !Array.isArray(rawEnvs)) return
          this.wsConnected = true
          this.onCachedRepos?.(accountId, extractConvexEnvironmentRepos(rawEnvs))
        },
        () => {
          // Recovered by ConvexClient + focus refresh.
        }
      )
    }

    if (this.onGitHubStatus) {
      this.unsubGitHubStatus = client.onUpdate(
        GITHUB_STATUS_QUERY,
        {},
        (rawStatus) => {
          if (this.accountId !== accountId) return
          this.wsConnected = true
          this.onGitHubStatus?.(accountId, normalizeConvexGitHubStatus(rawStatus))
        },
        () => {
          // Recovered by ConvexClient + focus refresh.
        }
      )
    }

    if (this.onAccountProfile) {
      this.unsubAccountProfile = client.onUpdate(
        ACCOUNT_ME_QUERY,
        {},
        (rawMe) => {
          if (this.accountId !== accountId) return
          const normalized = normalizeConvexAccountProfile(rawMe)
          if (!normalized) return
          this.wsConnected = true
          this.onAccountProfile?.(accountId, normalized)
        },
        () => {
          // Recovered by ConvexClient + focus refresh.
        }
      )
    }

    if (this.onDesktopHosts) {
      this.unsubDesktopHosts = client.onUpdate(
        DESKTOP_LIST_HOSTS_QUERY,
        {},
        (rawHosts) => {
          if (this.accountId !== accountId || !Array.isArray(rawHosts)) return
          this.wsConnected = true
          this.onDesktopHosts?.(accountId, rawHosts)
        },
        () => {
          // Recovered by ConvexClient + focus refresh.
        }
      )
    }

    if (this.watchedTeamDetailsId.length > 0 && this.onTeamDetails) {
      this.subscribeToTeamDetails(client, accountId, this.watchedTeamDetailsId)
    }

    if (this.watchedProjectWorkspaceId.length > 0 && this.onProjectWorkspace) {
      this.subscribeToProjectWorkspace(client, accountId, this.watchedProjectWorkspaceId)
    }

    if (this.watchedConversationId.length > 0) {
      this.subscribeToSnapshot(client, accountId, this.watchedConversationId)
    }
  }

  private subscribeToProjects(
    client: ConvexClient,
    accountId: string,
    teamId: string | null
  ): void {
    const args: { readonly teamId?: string; readonly includeArchived: boolean } =
      teamId !== null ? { teamId, includeArchived: true } : { includeArchived: true }
    this.unsubProjects = client.onUpdate(
      PROJECTS_LIST_QUERY,
      args,
      (rawProjects) => {
        if (
          this.accountId !== accountId ||
          this.watchedProjectsTeamId !== teamId ||
          !Array.isArray(rawProjects)
        ) {
          return
        }
        this.wsConnected = true
        this.onProjects?.(accountId, teamId, rawProjects)
      },
      () => {
        // Recovered by ConvexClient + focus refresh.
      }
    )
  }

  private subscribeToTeamDetails(
    client: ConvexClient,
    accountId: string,
    teamId: string
  ): void {
    this.unsubTeamDetails = client.onUpdate(
      TEAM_GET_QUERY,
      { teamId },
      (rawDetails) => {
        if (this.accountId !== accountId || this.watchedTeamDetailsId !== teamId) return
        const normalized = normalizeConvexTeamDetails(teamId, rawDetails)
        if (!normalized) return
        this.wsConnected = true
        this.onTeamDetails?.(accountId, normalized)
      },
      () => {
        // Recovered by ConvexClient + focus refresh.
      }
    )
  }

  private subscribeToProjectWorkspace(
    client: ConvexClient,
    accountId: string,
    projectId: string
  ): void {
    this.unsubProjectWorkspace = client.onUpdate(
      PROJECT_WORKSPACE_QUERY,
      { projectId },
      (rawWorkspace) => {
        if (
          this.accountId !== accountId ||
          this.watchedProjectWorkspaceId !== projectId ||
          !rawWorkspace
        ) {
          return
        }
        this.wsConnected = true
        this.onProjectWorkspace?.(accountId, projectId, rawWorkspace)
      },
      () => {
        // Recovered by ConvexClient + focus refresh.
      }
    )
  }

  private subscribeToSnapshot(
    client: ConvexClient,
    accountId: string,
    conversationId: string
  ): void {
    this.unsubSnapshot = client.onUpdate(
      SESSION_SNAPSHOT_QUERY,
      { conversationId },
      (rawSnap) => {
        if (
          this.accountId !== accountId ||
          this.watchedConversationId !== conversationId ||
          !rawSnap ||
          typeof rawSnap !== "object"
        ) {
          return
        }
        this.wsConnected = true
        if (this.syncClient.hasInFlightWrite(conversationId)) {
          this.pendingResyncAfterWrite.add(conversationId)
          return
        }
        const events = Array.isArray(rawSnap.events) ? rawSnap.events : []
        const convSeq =
          typeof rawSnap.conversation?.lastEventSeq === "number" &&
          Number.isFinite(rawSnap.conversation.lastEventSeq)
            ? rawSnap.conversation.lastEventSeq
            : 0
        const lastEventSeq =
          events.length > 0 && typeof events[events.length - 1]?.sequence === "number"
            ? events[events.length - 1]!.sequence!
            : 0

        if (convSeq > lastEventSeq && lastEventSeq > 0) {
          void this.refreshConversationHttp(accountId, conversationId)
          return
        }

        const mapped = mapConvexSnapshotToAppMessages(rawSnap, { conversationId })
        this.deliverSnapshot(accountId, mapped)
      },
      () => {
        // Recover via focus / fallback HTTP refresh.
      }
    )
  }

  private async refreshConversationHttp(
    accountId: string,
    conversationId: string
  ): Promise<void> {
    if (this.syncClient.hasInFlightWrite(conversationId)) {
      this.pendingResyncAfterWrite.add(conversationId)
      return
    }
    const gen = ++this.snapshotFetchGen
    const snapshot = await this.syncClient.loadConversationSnapshot(conversationId)
    if (
      gen !== this.snapshotFetchGen ||
      this.accountId !== accountId ||
      this.watchedConversationId !== conversationId ||
      snapshot === null
    ) {
      return
    }
    if (this.syncClient.hasInFlightWrite(conversationId)) {
      this.pendingResyncAfterWrite.add(conversationId)
      return
    }
    this.deliverSnapshot(accountId, snapshot)
  }

  private deliverSnapshot(accountId: string, snapshot: AppConversationSnapshot): void {
    const convId = snapshot.conversationId
    if (convId.length === 0) return
    const minCommitted = this.syncClient.getMinCommittedSeq(convId)
    if (minCommitted > 0 && snapshot.lastEventSeq > 0 && snapshot.lastEventSeq < minCommitted) {
      return
    }
    this.lastDeliveredSeqByConv.set(convId, snapshot.lastEventSeq)
    this.onSnapshot(accountId, snapshot)
  }
}
