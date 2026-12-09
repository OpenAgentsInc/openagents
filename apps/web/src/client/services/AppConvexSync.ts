import {
  Context,
  Duration,
  Effect,
  Layer,
  ManagedRuntime,
  PubSub,
  Ref,
  Schedule,
  Semaphore,
  Stream
} from "effect"
import type { ActivityItem } from "@openagentsinc/shared/wire.ts"
import {
  ATTACHMENTS_TOOL_NAME,
  buildPersistedAttachments,
  defaultImagePrompt,
  encodeAttachmentsToolArgs,
  type ImageAttachment
} from "@openagentsinc/shared/wire.ts"
import {
  AppConvexLiveConnection,
  AppConvexLiveConnectionService,
  type AppConvexLiveConnectionOptions
} from "./AppConvexLiveConnection.ts"
import {
  E2eeDeviceManager,
  type E2eeApplySyncInput,
  type E2eeDeviceDoc,
  type E2eeEpochDoc,
  type E2eeKeyBundleDoc,
  type E2eeRpcTransport
} from "./E2eeDeviceManager.ts"
import {
  clearKmsHydrationCache,
  hydrateConvexConversationsIfEncrypted,
  hydrateConvexEventsIfEncrypted,
  hydrateConvexProjectWorkspaceIfEncrypted,
  hydrateConvexSnapshotIfEncrypted,
  isVaultV2CiphertextString,
  type KmsCloudJsonGetter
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
import { ConvexSyncError } from "./syncErrors.ts"

export {
  AppConvexLiveConnection,
  AppConvexLiveConnectionService,
  type AppConvexLiveConnectionOptions,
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

export interface AppConvexSyncClientOptions {
  readonly getSyncToken: SyncTokenFetcher
  readonly fetchImpl?: typeof fetch | undefined
  readonly retryDelaysMs?: ReadonlyArray<number> | undefined
  readonly e2eeManager?: E2eeDeviceManager | undefined
  readonly cloudApiGetJson?: KmsCloudJsonGetter | undefined
}

const isTransientHttpStatus = (status: number): boolean =>
  status === 408 || status === 425 || status === 429 || status >= 500

type ConvexDetailedResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false
      readonly status: number
      readonly errorData: Record<string, unknown> | undefined
      readonly errorMessage: string | undefined
    }

interface RetryableConvexFailure {
  readonly _tag: "RetryableConvexFailure"
  readonly result: Extract<ConvexDetailedResult<never>, { readonly ok: false }>
}

export class AppConvexSyncClient {
  private readonly runtime = ManagedRuntime.make(Layer.empty)
  private readonly cachedTokenRef: Ref.Ref<AppConvexSyncToken | null>
  private readonly inFlightWritesRef: Ref.Ref<ReadonlyMap<string, number>>
  private readonly minCommittedSeqRef: Ref.Ref<ReadonlyMap<string, number>>
  private readonly finalizedTurnsRef: Ref.Ref<ReadonlyArray<string>>
  private readonly convSemaphores = new Map<string, Semaphore.Semaphore>()
  private readonly writeSettledPubSub: PubSub.PubSub<string>
  private readonly writeSettledListeners = new Set<(conversationId: string) => void>()

  private e2eeManager: E2eeDeviceManager | null = null
  private readonly getSyncToken: SyncTokenFetcher
  private readonly fetchImpl: typeof fetch
  private readonly retryDelaysMs: ReadonlyArray<number>
  readonly cloudApiGetJson: KmsCloudJsonGetter | undefined

  readonly writeSettledStream: Stream.Stream<string>

  constructor(opts: AppConvexSyncClientOptions) {
    this.getSyncToken = opts.getSyncToken
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch.bind(globalThis)
    this.retryDelaysMs = opts.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS
    this.e2eeManager = opts.e2eeManager ?? null
    this.cloudApiGetJson = opts.cloudApiGetJson
    const state = this.runtime.runSync(
      Effect.gen(function*() {
        return {
          cachedTokenRef: yield* Ref.make<AppConvexSyncToken | null>(null),
          inFlightWritesRef: yield* Ref.make<ReadonlyMap<string, number>>(new Map()),
          minCommittedSeqRef: yield* Ref.make<ReadonlyMap<string, number>>(new Map()),
          finalizedTurnsRef: yield* Ref.make<ReadonlyArray<string>>([]),
          writeSettledPubSub: yield* PubSub.sliding<string>(256)
        }
      })
    )
    this.cachedTokenRef = state.cachedTokenRef
    this.inFlightWritesRef = state.inFlightWritesRef
    this.minCommittedSeqRef = state.minCommittedSeqRef
    this.finalizedTurnsRef = state.finalizedTurnsRef
    this.writeSettledPubSub = state.writeSettledPubSub
    this.writeSettledStream = Stream.fromPubSub(this.writeSettledPubSub)
  }

  private getConversationSemaphoreEffect(id: string): Effect.Effect<Semaphore.Semaphore> {
    const self = this
    return Effect.gen(function*() {
      let sem = self.convSemaphores.get(id)
      if (!sem) {
        sem = yield* Semaphore.make(1)
        self.convSemaphores.set(id, sem)
      }
      return sem
    })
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
      const res = await this.runtime.runPromise(this.callConvexDetailedEffect<T>(endpoint, path, args))
      if (res.ok) return res.value
      const tag = typeof res.errorData?.["_tag"] === "string" ? res.errorData["_tag"] : "ConvexError"
      const reason =
        typeof res.errorData?.["reason"] === "string"
          ? res.errorData["reason"]
          : res.errorMessage ?? `${path} failed (${res.status})`
      throw new ConvexSyncError({
        endpoint,
        path,
        status: res.status,
        ...(res.errorMessage !== undefined ? { errorMessage: res.errorMessage } : {}),
        message: `${tag}: ${reason}`
      })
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
        const res = await this.runtime.runPromise(
          this.callConvexDetailedEffect<Record<string, unknown>>(
            "mutation",
            "sync:applySync",
            args as unknown as Record<string, unknown>,
            { retryTransient: false }
          )
        )
        if (res.ok) {
          this.recordCommittedSeqSync(args.conversation, res.value)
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
    this.runtime.runSync(Ref.set(this.cachedTokenRef, null))
    clearKmsHydrationCache()
  }

  hasInFlightWrite(conversationId: string): boolean {
    const id = conversationId.trim()
    if (id.length === 0) return false
    const current = this.runtime.runSync(Ref.get(this.inFlightWritesRef))
    return (current.get(id) ?? 0) > 0
  }

  getMinCommittedSeq(conversationId: string): number {
    const id = conversationId.trim()
    if (id.length === 0) return 0
    const current = this.runtime.runSync(Ref.get(this.minCommittedSeqRef))
    return current.get(id) ?? 0
  }

  onWriteSettled(listener: (conversationId: string) => void): () => void {
    this.writeSettledListeners.add(listener)
    return () => {
      this.writeSettledListeners.delete(listener)
    }
  }

  getTokenEffect(forceRefresh = false): Effect.Effect<AppConvexSyncToken | null> {
    return this.resolveTokenEffect(forceRefresh)
  }

  async getToken(forceRefresh = false): Promise<AppConvexSyncToken | null> {
    return this.runtime.runPromise(this.resolveTokenEffect(forceRefresh))
  }

  private resolveTokenEffect(forceRefresh = false): Effect.Effect<AppConvexSyncToken | null> {
    const self = this
    return Effect.gen(function*() {
      const cached = yield* Ref.get(self.cachedTokenRef)
      const now = Date.now()
      if (
        !forceRefresh &&
        cached !== null &&
        cached.expiresAtMs - TOKEN_REFRESH_MARGIN_MS > now
      ) {
        return cached
      }
      const fresh = yield* Effect.promise(() => self.getSyncToken(forceRefresh))
      if (!fresh || fresh.token.length === 0) {
        yield* Ref.set(self.cachedTokenRef, null)
        return null
      }
      yield* Ref.set(self.cachedTokenRef, fresh)
      return fresh
    })
  }

  private emitWriteSettledEffect(conversationId: string): Effect.Effect<void> {
    const self = this
    return Effect.gen(function*() {
      yield* PubSub.publish(self.writeSettledPubSub, conversationId)
      for (const listener of self.writeSettledListeners) {
        try {
          listener(conversationId)
        } catch {
          // ignore listener errors
        }
      }
    })
  }

  private enqueueConversationWriteEffect<T>(
    conversationId: string,
    task: Effect.Effect<T>
  ): Effect.Effect<T> {
    const id = conversationId.trim()
    if (id.length === 0) return task
    const self = this

    return Effect.gen(function*() {
      const sem = yield* self.getConversationSemaphoreEffect(id)
      yield* Ref.update(self.inFlightWritesRef, (map) => {
        const next = new Map(map)
        next.set(id, (next.get(id) ?? 0) + 1)
        return next
      })
      return yield* sem.withPermits(1)(task).pipe(
        Effect.ensuring(
          Effect.gen(function*() {
            let settled = false
            yield* Ref.update(self.inFlightWritesRef, (map) => {
              const next = new Map(map)
              const remaining = Math.max(0, (next.get(id) ?? 1) - 1)
              if (remaining === 0) {
                next.delete(id)
                settled = true
              } else {
                next.set(id, remaining)
              }
              return next
            })
            if (settled) {
              yield* self.emitWriteSettledEffect(id)
            }
          })
        )
      )
    })
  }

  private recordCommittedSeqEffect(
    conversationId: string,
    res: Record<string, unknown> | null
  ): Effect.Effect<void> {
    if (!res) return Effect.void
    const seq = res["lastEventSeq"]
    if (typeof seq !== "number" || !Number.isFinite(seq) || seq <= 0) {
      return Effect.void
    }
    const id = conversationId.trim()
    if (id.length === 0) return Effect.void
    return Ref.update(this.minCommittedSeqRef, (map) => {
      const prev = map.get(id) ?? 0
      if (seq <= prev) return map
      const next = new Map(map)
      next.set(id, seq)
      return next
    })
  }

  private recordCommittedSeqSync(
    conversationId: string,
    res: Record<string, unknown> | null
  ): void {
    this.runtime.runSync(this.recordCommittedSeqEffect(conversationId, res))
  }

  callConvexDetailedEffect<T>(
    endpoint: "query" | "mutation",
    path: string,
    args: Record<string, unknown>,
    opts?: { readonly retryTransient?: boolean | undefined }
  ): Effect.Effect<ConvexDetailedResult<T>> {
    const self = this
    const retryTransient = opts?.retryTransient !== false
    const delays = retryTransient ? this.retryDelaysMs : []

    const attemptOnce = (
      forceRefreshToken: boolean
    ): Effect.Effect<ConvexDetailedResult<T>, RetryableConvexFailure> =>
      Effect.gen(function*() {
        const grant = yield* self.resolveTokenEffect(forceRefreshToken)
        if (!grant) {
          return {
            ok: false as const,
            status: 401,
            errorData: undefined,
            errorMessage: "No sync token"
          }
        }
        const base = (grant.convexUrl || DEFAULT_CONVEX_URL).replace(/\/+$/, "")

        const fetchOutcome = yield* Effect.tryPromise({
          try: async () => {
            const res = await self.fetchImpl(`${base}/api/${endpoint}`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                accept: "application/json",
                authorization: `Bearer ${grant.token}`
              },
              body: JSON.stringify({ path, args, format: "json" })
            })
            const raw = await res.text()
            return { res, raw }
          },
          catch: (err): RetryableConvexFailure => ({
            _tag: "RetryableConvexFailure",
            result: {
              ok: false,
              status: 0,
              errorData: undefined,
              errorMessage: err instanceof Error ? err.message : String(err)
            }
          })
        })

        const { res, raw } = fetchOutcome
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
          return { ok: true as const, value: (parsed["value"] as T) ?? (null as T) }
        }

        const errData = parsed?.["errorData"] as Record<string, unknown> | undefined
        const errorMessage =
          typeof parsed?.["errorMessage"] === "string" ? parsed["errorMessage"] : undefined
        const isDeviceRevoked =
          errData?.["code"] === "DEVICE_REVOKED" || errData?.["_tag"] === "DeviceRevokedError"
        const isAuthErr =
          !isDeviceRevoked &&
          (res.status === 401 ||
            res.status === 403 ||
            errData?.["_tag"] === "UnauthenticatedError")

        if (isAuthErr && !forceRefreshToken) {
          yield* Ref.set(self.cachedTokenRef, null)
          return yield* attemptOnce(true)
        }

        const failure: Extract<ConvexDetailedResult<never>, { readonly ok: false }> = {
          ok: false,
          status: res.status,
          errorData: errData,
          errorMessage
        }

        if (retryTransient && isTransientHttpStatus(res.status)) {
          return yield* Effect.fail<RetryableConvexFailure>({
            _tag: "RetryableConvexFailure",
            result: failure
          })
        }

        return failure
      })

    if (!retryTransient || delays.length === 0) {
      return attemptOnce(false).pipe(
        Effect.catch((err) => Effect.succeed<ConvexDetailedResult<T>>(err.result))
      )
    }

    const baseDelayMs = Math.max(0, delays[0] ?? 0)
    const retryOpts =
      baseDelayMs === 0
        ? { times: delays.length }
        : {
            schedule: Schedule.exponential(Duration.millis(baseDelayMs), 2),
            times: delays.length
          }

    return attemptOnce(false).pipe(
      Effect.retry(retryOpts),
      Effect.catch((err) => Effect.succeed<ConvexDetailedResult<T>>(err.result))
    )
  }

  private callConvexEffect<T>(
    endpoint: "query" | "mutation",
    path: string,
    args: Record<string, unknown>,
    opts?: { readonly retryTransient?: boolean | undefined }
  ): Effect.Effect<T | null> {
    return this.callConvexDetailedEffect<T>(endpoint, path, args, opts).pipe(
      Effect.map((res) => (res.ok ? res.value : null))
    )
  }

  saveUserMessageEffect(params: {
    readonly conversationId: string
    readonly turnId: string
    readonly text: string
    readonly attachments?: ReadonlyArray<ImageAttachment> | undefined
    readonly cwd: string
    readonly isFirstMessage: boolean
    readonly model?: string | undefined
    readonly sourceDevice?: string | undefined
  }): Effect.Effect<boolean> {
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
    if (clipped.length === 0 && persisted.length === 0) return Effect.succeed(false)

    const self = this
    return this.enqueueConversationWriteEffect(
      params.conversationId,
      Effect.gen(function*() {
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
        const res = yield* self.callConvexEffect<Record<string, unknown>>(
          "mutation",
          "sync:applySync",
          args
        )
        yield* self.recordCommittedSeqEffect(params.conversationId, res)
        return res !== null
      })
    )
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
    return this.runtime.runPromise(this.saveUserMessageEffect(params))
  }

  appendStreamDeltaEffect(params: {
    readonly conversationId: string
    readonly turnId: string
    readonly kind: "thinking_delta" | "text_delta"
    readonly text: string
    readonly deltaSeq?: number | undefined
  }): Effect.Effect<boolean> {
    const convId = params.conversationId.trim()
    const turnId = params.turnId.trim()
    const turnKey = `${convId}:${turnId}`
    if (convId.length === 0 || turnId.length === 0) {
      return Effect.succeed(false)
    }
    const clipped = clipUtf8Bytes(params.text, MAX_STREAM_DELTA_BYTES)
    if (clipped.length === 0) return Effect.succeed(false)

    const self = this
    return Effect.gen(function*() {
      const finalizedBefore = yield* Ref.get(self.finalizedTurnsRef)
      if (finalizedBefore.includes(turnKey)) return false

      // Wait for an earlier user_message write on this conversation to land before streaming deltas,
      // without holding the semaphore during the delta RPC itself.
      const existingSem = self.convSemaphores.get(convId)
      if (existingSem) {
        yield* existingSem.withPermits(1)(Effect.void)
      }

      const finalizedAfter = yield* Ref.get(self.finalizedTurnsRef)
      if (finalizedAfter.includes(turnKey)) return false

      const args: Record<string, unknown> = {
        conversationId: convId,
        turnId,
        kind: params.kind,
        text: clipped
      }
      if (
        typeof params.deltaSeq === "number" &&
        Number.isFinite(params.deltaSeq) &&
        params.deltaSeq > 0
      ) {
        args["deltaSeq"] = params.deltaSeq
      }
      const res = yield* self.callConvexEffect<Record<string, unknown>>(
        "mutation",
        "events:appendStreamDelta",
        args,
        { retryTransient: false }
      )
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
    return this.runtime.runPromise(this.appendStreamDeltaEffect(params))
  }

  saveAssistantTurnEffect(params: {
    readonly conversationId: string
    readonly turnId: string
    readonly text: string
    readonly activity: ReadonlyArray<ActivityItem>
    readonly errorText: string
    readonly ending: string
    readonly cwd: string
    readonly model?: string | undefined
    readonly sourceDevice?: string | undefined
  }): Effect.Effect<boolean> {
    const turnKey = `${params.conversationId.trim()}:${params.turnId.trim()}`
    const self = this
    return Effect.gen(function*() {
      yield* Ref.update(self.finalizedTurnsRef, (prev) => {
        if (prev.includes(turnKey)) return prev
        const next = [...prev, turnKey]
        return next.length > 200 ? next.slice(next.length - 200) : next
      })

      return yield* self.enqueueConversationWriteEffect(
        params.conversationId,
        Effect.gen(function*() {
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

          const fullRes = yield* self.callConvexEffect<Record<string, unknown>>(
            "mutation",
            "sync:applySync",
            {
              ...baseArgs,
              operation: `app-a:${params.conversationId}:${params.turnId}`,
              events
            }
          )
          if (fullRes !== null) {
            yield* self.recordCommittedSeqEffect(params.conversationId, fullRes)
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
            const minimalRes = yield* self.callConvexEffect<Record<string, unknown>>(
              "mutation",
              "sync:applySync",
              {
                ...baseArgs,
                operation: `app-a:${params.conversationId}:${params.turnId}:min`,
                events: minimalEvents
              }
            )
            if (minimalRes !== null) {
              yield* self.recordCommittedSeqEffect(params.conversationId, minimalRes)
              return true
            }
          }

          return false
        })
      )
    })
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
    return this.runtime.runPromise(this.saveAssistantTurnEffect(params))
  }

  listConversationsEffect(
    limit = 50
  ): Effect.Effect<ReadonlyArray<AppConversationSummary> | null> {
    const self = this
    return Effect.gen(function*() {
      const list = yield* self.callConvexEffect<ReadonlyArray<ConvexConversationSummary>>(
        "query",
        "conversations:list",
        { archived: false, limit }
      )
      if (!Array.isArray(list)) return null
      const hydrated = yield* Effect.promise(() =>
        hydrateConvexConversationsIfEncrypted(list, limit, self.cloudApiGetJson)
      )
      return normalizeConvexConversations(hydrated)
    })
  }

  async listConversations(limit = 50): Promise<ReadonlyArray<AppConversationSummary> | null> {
    return this.runtime.runPromise(this.listConversationsEffect(limit))
  }

  loadConversationEventsEffect(
    conversationId: string,
    startAfterSeq?: number | undefined
  ): Effect.Effect<ReadonlyArray<ConvexTurnEventWire> | null> {
    const id = conversationId.trim()
    if (id.length === 0) return Effect.succeed([])
    const self = this
    return Effect.gen(function*() {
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
        const chunk = yield* self.callConvexEffect<ReadonlyArray<ConvexTurnEventWire>>(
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
    })
  }

  async loadConversationEvents(
    conversationId: string,
    startAfterSeq?: number | undefined
  ): Promise<ReadonlyArray<ConvexTurnEventWire> | null> {
    return this.runtime.runPromise(this.loadConversationEventsEffect(conversationId, startAfterSeq))
  }

  async loadConversation(conversationId: string): Promise<ReadonlyArray<AppSavedMessage> | null> {
    const events = await this.loadConversationEvents(conversationId)
    if (events === null) return null
    const hydrated = await hydrateConvexEventsIfEncrypted(
      conversationId,
      events,
      this.cloudApiGetJson
    )
    return mapConvexEventsToAppMessages(hydrated)
  }

  loadConversationSnapshotEffect(
    conversationId: string
  ): Effect.Effect<AppConversationSnapshot | null> {
    const id = conversationId.trim()
    if (id.length === 0) {
      return Effect.succeed({
        conversationId: "",
        lastEventSeq: 0,
        updatedMs: 0,
        messages: [],
        remoteStreaming: false
      })
    }
    const self = this
    return Effect.gen(function*() {
      const rawSnap = yield* self.callConvexEffect<ConvexSessionSnapshotWire>(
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
          const tail = yield* self.loadConversationEventsEffect(id, lastSeq)
          if (tail && tail.length > 0) {
            events.push(...tail)
          }
        }
        const hydratedSnap = yield* Effect.promise(() =>
          hydrateConvexSnapshotIfEncrypted(id, rawSnap.conversation, events, self.cloudApiGetJson)
        )
        const safeStreamDeltas = Array.isArray(rawSnap.streamDeltas)
          ? rawSnap.streamDeltas.filter((d) => !isVaultV2CiphertextString(d.text))
          : rawSnap.streamDeltas
        return mapConvexSnapshotToAppMessages(
          {
            ...rawSnap,
            conversation: hydratedSnap.conversation,
            events: hydratedSnap.events,
            streamDeltas: safeStreamDeltas
          },
          { conversationId: id }
        )
      }

      const fallbackEvents = yield* self.loadConversationEventsEffect(id)
      if (fallbackEvents === null) return null
      const hydratedFallback = yield* Effect.promise(() =>
        hydrateConvexEventsIfEncrypted(id, fallbackEvents, self.cloudApiGetJson)
      )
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
    })
  }

  async loadConversationSnapshot(
    conversationId: string
  ): Promise<AppConversationSnapshot | null> {
    return this.runtime.runPromise(this.loadConversationSnapshotEffect(conversationId))
  }

  async getCreditStatus(): Promise<AppLiveCreditStatus | null> {
    const raw = await this.runtime.runPromise(
      this.callConvexEffect<ConvexCreditStatusWire>("query", "accounts:getCreditStatus", {})
    )
    return normalizeConvexCreditStatus(raw)
  }

  async listTeams(): Promise<AppLiveTeamsBundle | null> {
    const raw = await this.runtime.runPromise(
      this.callConvexEffect<unknown>("query", "teams:list", {})
    )
    return normalizeConvexTeamsBundle(raw)
  }

  async getTeamDetails(teamId: string): Promise<AppLiveTeamDetails | null> {
    const clean = teamId.trim()
    if (clean.length === 0) return null
    const raw = await this.runtime.runPromise(
      this.callConvexEffect<unknown>("query", "teams:get", { teamId: clean })
    )
    return normalizeConvexTeamDetails(clean, raw)
  }

  async listProjects(teamId: string | null): Promise<ReadonlyArray<unknown> | null> {
    const clean = teamId?.trim() ?? ""
    const args: Record<string, unknown> =
      clean.length > 0 ? { teamId: clean, includeArchived: true } : { includeArchived: true }
    const raw = await this.runtime.runPromise(
      this.callConvexEffect<unknown>("query", "projects:list", args)
    )
    return Array.isArray(raw) ? raw : null
  }

  async listEnvironmentRepos(): Promise<ReadonlyArray<string> | null> {
    const raw = await this.runtime.runPromise(
      this.callConvexEffect<unknown>("query", "environments:list", {})
    )
    return Array.isArray(raw) ? extractConvexEnvironmentRepos(raw) : null
  }

  async getProjectWorkspace(projectId: string): Promise<unknown> {
    const clean = projectId.trim()
    if (clean.length === 0) return null
    const raw = await this.runtime.runPromise(
      this.callConvexEffect<unknown>("query", "projectWorkspace:getWorkspace", {
        projectId: clean
      })
    )
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      return await hydrateConvexProjectWorkspaceIfEncrypted(
        raw as {
          readonly threads?: ReadonlyArray<{
            readonly externalId?: string | undefined
            readonly id?: string | undefined
            readonly teamId?: string | undefined
            readonly title?: string | undefined
            readonly triageSummary?: string | undefined
            readonly blockedQuestion?: string | undefined
          }> | undefined
        },
        100,
        this.cloudApiGetJson
      )
    }
    return raw
  }

  async getGitHubStatus(): Promise<AppLiveGitHubStatus | null> {
    const raw = await this.runtime.runPromise(
      this.callConvexEffect<unknown>("query", "github:getStatus", {})
    )
    if (raw === null) return { connected: false, login: null, needsReauth: false }
    return normalizeConvexGitHubStatus(raw)
  }

  async getAccountProfile(): Promise<AppLiveAccountProfile | null> {
    const raw = await this.runtime.runPromise(
      this.callConvexEffect<unknown>("query", "accounts:me", {})
    )
    return normalizeConvexAccountProfile(raw)
  }

  async listDesktopHosts(): Promise<ReadonlyArray<unknown> | null> {
    const raw = await this.runtime.runPromise(
      this.callConvexEffect<unknown>("query", "desktop:listHosts", {})
    )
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

  disposeEffect(): Effect.Effect<void> {
    return Effect.promise(() => this.runtime.dispose()).pipe(Effect.ignore)
  }

  dispose(): Promise<void> {
    return this.runtime.dispose()
  }
}

export class AppConvexSyncService extends Context.Service<
  AppConvexSyncService,
  AppConvexSyncClient
>()("openagents/AppConvexSyncService") {
  static readonly layer = (
    opts: AppConvexSyncClientOptions
  ): Layer.Layer<AppConvexSyncService> =>
    Layer.effect(
      AppConvexSyncService,
      Effect.acquireRelease(
        Effect.sync(() => new AppConvexSyncClient(opts)),
        (client) => client.disposeEffect()
      )
    )
}
