/**
 * Zero-codegen Node 24 Effuse Cloud Sync client for the OpenAgents Linux Sandbox Bridge
 * and desktop relays (`#15136`, `EC-M3b`).
 *
 * Targets Effuse HTTP (`/api/sync/query`, `/api/sync/mutate` with `Idempotency-Key`) and
 * RFC 6455 WebSockets (`ws(s)://<host>/_effuse/ws` via `createEffuseLiveClient`) against
 * `OA_API_URL` (`https://openagents.com` / staging / local) with zero legacy Convex or
 * Confect package imports so it runs natively under `node --experimental-strip-types`
 * inside `Dockerfile.sandbox`.
 */
import { randomUUID } from "node:crypto"
import { Context, Duration, Effect, Layer, ManagedRuntime, Option, Schedule } from "effect"
import {
  createEffuseLiveClient,
  type EffuseLiveClient,
  type EffuseWebSocketLike
} from "@openagentsinc/server-core/liveClient.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import type { TurnGitCheckpoint, WorkspaceCheckpoint } from "@openagentsinc/shared/turn-recovery.ts"
import {
  watchDesktopExecLiveEffect,
  watchDesktopExecSubscriptionEffect
} from "./cloud-sync-batcher.ts"
import {
  buildActingAsIdentity,
  buildCloudSyncAuthHeader,
  CLOUD_SYNC_CHECKPOINT_INLINE_CAP_BYTES,
  CLOUD_SYNC_INLINE_EVENT_CAP_BYTES,
  CloudSyncBridgeError,
  DEFAULT_CLOUD_SYNC_ORIGIN,
  IDEMPOTENCY_KEY_HEADER,
  INLINE_PREVIEW_CAP_BYTES,
  parseUploadDescriptor,
  sliceUtf8Bytes,
  splitUtf8ByCap,
  textDecoder,
  textEncoder,
  toEffuseWebSocketUrl,
  utf8ByteLength,
  type AppendTurnEventParams,
  type CloudSyncAuthConfig,
  type CloudSyncClaimTurnResult,
  type CloudSyncCompactStreamDeltasResult,
  type CloudSyncDesktopExecDoc,
  type CloudSyncDesktopHostSummary,
  type CloudSyncStreamDeltaDoc,
  type CloudSyncTurnDoc,
  type CloudSyncTurnEventDoc,
  type CloudSyncWebSocketFactory,
  type CloudSyncWsClientLike,
  type SandboxCloudSyncClientConfig,
  type StreamDeltaKind
} from "./cloud-sync-types.ts"

export * from "./cloud-sync-types.ts"
export * from "./cloud-sync-batcher.ts"

const stripUndefined = (obj: Record<string, unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      out[k] = v
    }
  }
  return out
}

const isErrorTag = (err: unknown, tag: string): boolean => {
  if (!(err instanceof CloudSyncBridgeError)) return false
  if (typeof err.errorData === "object" && err.errorData !== null) {
    const rec = err.errorData as Record<string, unknown>
    if (rec["_tag"] === tag || rec["code"] === tag) return true
  }
  return err.message.includes(tag)
}

const defaultNodeWebSocketFactory: CloudSyncWebSocketFactory = (url, headers) => {
  const WsCtor = globalThis.WebSocket as unknown as new (
    u: string,
    opts?: { readonly headers?: Readonly<Record<string, string>> }
  ) => EffuseWebSocketLike
  if (typeof WsCtor !== "function") {
    throw new Error("globalThis.WebSocket is unavailable in this Node runtime")
  }
  return Object.keys(headers).length > 0 ? new WsCtor(url, { headers }) : new WsCtor(url)
}

export class SandboxCloudSyncClient {
  readonly baseUrl: string
  /** @deprecated Compatibility alias for `baseUrl` */
  readonly convexUrl: string
  readonly auth: CloudSyncAuthConfig
  private readonly fetchImpl: typeof fetch
  private readonly webSocketFactory: CloudSyncWebSocketFactory
  private readonly createLiveClient?:
    | ((wsUrl: string, headers: Readonly<Record<string, string>>) => EffuseLiveClient)
    | undefined
  private readonly createWsClient?:
    | ((address: string, options: Record<string, unknown>) => CloudSyncWsClientLike)
    | undefined
  private readonly legacyHttpFallback: boolean
  private readonly timeoutMs: number
  private readonly maxRetries: number
  private readonly baseRetryDelayMs: number

  constructor(config: SandboxCloudSyncClientConfig) {
    const explicitUrl = config.baseUrl ?? config.apiUrl ?? config.convexUrl
    const resolved = explicitUrl === undefined ? DEFAULT_CLOUD_SYNC_ORIGIN : explicitUrl
    const normalized = resolved.trim().replace(/\/+$/, "")
    if (normalized.length === 0) {
      throw new Error("SandboxCloudSyncClient requires a non-empty baseUrl")
    }
    this.baseUrl = normalized
    this.convexUrl = normalized
    this.auth = {
      ...(config.adminKey !== undefined ? { adminKey: config.adminKey } : {}),
      ...(config.bearerToken !== undefined ? { bearerToken: config.bearerToken } : {}),
      ...(config.syncToken !== undefined ? { syncToken: config.syncToken } : {}),
      ...(config.issuer !== undefined ? { issuer: config.issuer } : {})
    }
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch
    this.webSocketFactory = config.webSocketFactory ?? defaultNodeWebSocketFactory
    this.createLiveClient = config.createLiveClient
    this.createWsClient = config.createWsClient
    this.legacyHttpFallback = config.legacyHttpFallback === true
    this.timeoutMs = Math.max(500, config.timeoutMs ?? 15_000)
    this.maxRetries = Math.max(0, Math.floor(config.maxRetries ?? 3))
    this.baseRetryDelayMs = Math.max(10, Math.floor(config.baseRetryDelayMs ?? 150))
  }

  private readonly runtime = ManagedRuntime.make(Layer.empty)

  private buildRequestHeaders(
    actingAsAccountId?: string | undefined,
    idempotencyKey?: string | undefined
  ): Record<string, string> {
    const authHeader = buildCloudSyncAuthHeader(this.auth, actingAsAccountId)
    const adminKey = (this.auth.adminKey ?? "").trim()
    const actingAs = (actingAsAccountId ?? "").trim()
    return {
      "content-type": "application/json",
      accept: "application/json",
      ...(authHeader !== undefined ? { authorization: authHeader } : {}),
      ...(adminKey.length > 0 ? { "x-oa-sandbox-token": adminKey } : {}),
      ...(actingAs.length > 0 ? { "x-oa-account-id": actingAs, "x-oa-actor": actingAs } : {}),
      ...(idempotencyKey !== undefined && idempotencyKey.length > 0
        ? { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey }
        : {})
    }
  }

  private callHttpEffect<T>(
    endpoint: "query" | "mutate",
    fnPath: string,
    args: Record<string, unknown>,
    opts: {
      readonly accountId?: string | undefined
      readonly actingAs?: string | undefined
      readonly idempotencyKey?: string | undefined
      readonly timeoutMs?: number | undefined
    } = {}
  ): Effect.Effect<T, CloudSyncBridgeError> {
    const self = this
    const primaryUrl = `${this.baseUrl}/api/sync/${endpoint}`
    const legacyUrl = `${this.baseUrl}/api/${endpoint === "mutate" ? "mutation" : "query"}`
    const actingAs = (opts.actingAs ?? opts.accountId ?? "").trim()
    const idempotencyKey =
      endpoint === "mutate" ? opts.idempotencyKey?.trim() || randomUUID() : undefined
    const headers = this.buildRequestHeaders(actingAs, idempotencyKey)
    const body = JSON.stringify({
      path: fnPath,
      args: stripUndefined(args),
      ...(actingAs.length > 0 ? { actingAs } : {})
    })
    const reqTimeoutMs = Math.max(500, opts.timeoutMs ?? this.timeoutMs)

    const attemptEffect: Effect.Effect<T, CloudSyncBridgeError> = Effect.tryPromise({
      try: async (signal) => {
        let res = await self.fetchImpl(primaryUrl, {
          method: "POST",
          headers,
          body,
          signal
        })
        if (res.status === 404 && self.legacyHttpFallback) {
          res = await self.fetchImpl(legacyUrl, {
            method: "POST",
            headers,
            body,
            signal
          })
        }

        const rawText = await res.text()
        let parsed: Record<string, unknown> | null = null
        try {
          const decoded: unknown = JSON.parse(rawText)
          if (typeof decoded === "object" && decoded !== null && !Array.isArray(decoded)) {
            parsed = decoded as Record<string, unknown>
          }
        } catch (err) {
          recordNonFatalError("cloud-sync-client", err, `parseHttp:${fnPath}`)
          parsed = null
        }

        if (res.ok && parsed !== null) {
          if (parsed["status"] === "success") {
            return parsed["value"] as T
          }
          if (parsed["status"] !== "error") {
            if ("data" in parsed) return parsed["data"] as T
            if ("value" in parsed) return parsed["value"] as T
          }
        }

        if (parsed?.["status"] === "error") {
          const errorMessage =
            typeof parsed["errorMessage"] === "string"
              ? parsed["errorMessage"]
              : typeof parsed["message"] === "string"
                ? parsed["message"]
                : `Cloud sync ${endpoint} ${fnPath} failed`
          const retryable =
            res.status === 429 ||
            res.status === 502 ||
            res.status === 503 ||
            res.status === 504 ||
            (res.status >= 500 && res.status !== 560 && res.status !== 501) ||
            /OCC|optimistic concurrency|Write conflict|SQLSTATE 40001|serialization_failure/i.test(
              errorMessage
            )
          throw new CloudSyncBridgeError(errorMessage, {
            status: res.status,
            path: fnPath,
            ...(parsed["errorData"] !== undefined ? { errorData: parsed["errorData"] } : {}),
            retryable
          })
        }

        const errMsg =
          (typeof parsed?.["message"] === "string" && parsed["message"]) ||
          (typeof parsed?.["error"] === "string" && parsed["error"]) ||
          rawText.slice(0, 300) ||
          `Cloud sync ${endpoint} ${fnPath} returned HTTP ${res.status}`
        const retryable =
          res.status === 429 ||
          res.status === 502 ||
          res.status === 503 ||
          res.status === 504 ||
          (res.status >= 500 && res.status !== 560 && res.status !== 501)
        throw new CloudSyncBridgeError(errMsg, {
          status: res.status,
          path: fnPath,
          ...(parsed !== null ? { errorData: parsed } : {}),
          retryable
        })
      },
      catch: (err) =>
        err instanceof CloudSyncBridgeError
          ? err
          : new CloudSyncBridgeError(
              `Cloud sync ${endpoint} ${fnPath} request failed: ${err instanceof Error ? err.message : String(err)}`,
              { status: 503, path: fnPath, retryable: true }
            )
    }).pipe(
      Effect.timeoutOption(Duration.millis(reqTimeoutMs)),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              new CloudSyncBridgeError(
                `Cloud sync ${endpoint} ${fnPath} request timed out after ${reqTimeoutMs}ms`,
                { status: 504, path: fnPath, retryable: true }
              )
            ),
          onSome: Effect.succeed
        })
      )
    )

    if (this.maxRetries <= 0) {
      return attemptEffect
    }
    return attemptEffect.pipe(
      Effect.retry({
        schedule: Schedule.exponential(Duration.millis(this.baseRetryDelayMs), 2),
        times: this.maxRetries,
        while: (err) => err.retryable
      })
    )
  }

  private callHttp<T>(
    endpoint: "query" | "mutate",
    fnPath: string,
    args: Record<string, unknown>,
    opts: {
      readonly accountId?: string | undefined
      readonly actingAs?: string | undefined
      readonly idempotencyKey?: string | undefined
      readonly timeoutMs?: number | undefined
    } = {}
  ): Promise<T> {
    return this.runtime.runPromise(this.callHttpEffect<T>(endpoint, fnPath, args, opts))
  }

  dispose(): Promise<void> {
    return this.runtime.dispose()
  }

  query<T = unknown>(
    fnPath: string,
    args: Record<string, unknown> = {},
    opts?: { readonly accountId?: string | undefined; readonly timeoutMs?: number | undefined }
  ): Promise<T> {
    return this.callHttp<T>("query", fnPath, args, opts)
  }

  mutate<T = unknown>(
    fnPath: string,
    args: Record<string, unknown> = {},
    opts?: {
      readonly accountId?: string | undefined
      readonly idempotencyKey?: string | undefined
      readonly timeoutMs?: number | undefined
    }
  ): Promise<T> {
    return this.callHttp<T>("mutate", fnPath, args, opts)
  }

  /** @deprecated Alias for `mutate` */
  mutation<T = unknown>(
    fnPath: string,
    args: Record<string, unknown> = {},
    opts?: {
      readonly accountId?: string | undefined
      readonly idempotencyKey?: string | undefined
      readonly timeoutMs?: number | undefined
    }
  ): Promise<T> {
    return this.mutate<T>(fnPath, args, opts)
  }

  /**
   * Uploads binary or UTF-8 payload via `"events:generateUploadUrl"` (or
   * `POST ${baseUrl}/api/sync/blobs/upload-url`), supporting Effuse
   * `Storage.temporaryUploadUrl` presigned `PUT` as well as `POST` uploads.
   */
  async uploadBlobBytes(
    bytes: Uint8Array | Buffer | string,
    contentType = "application/octet-stream",
    opts: { readonly accountId?: string | undefined } = {}
  ): Promise<{ readonly storageId: string; readonly byteLength: number }> {
    const rawBytes =
      typeof bytes === "string"
        ? textEncoder.encode(bytes)
        : bytes instanceof Uint8Array
          ? bytes
          : new Uint8Array(bytes)

    let rawUploadSpec: unknown
    try {
      rawUploadSpec = await this.mutate<unknown>(
        "events:generateUploadUrl",
        { contentType, contentLength: rawBytes.byteLength },
        { accountId: opts.accountId }
      )
    } catch (err) {
      if (err instanceof CloudSyncBridgeError && err.status === 404) {
        const actingAs = (opts.accountId ?? "").trim()
        const uploadUrlRes = await this.fetchImpl(`${this.baseUrl}/api/sync/blobs/upload-url`, {
          method: "POST",
          headers: this.buildRequestHeaders(actingAs, randomUUID()),
          body: JSON.stringify({
            contentType,
            contentLength: rawBytes.byteLength,
            ...(actingAs.length > 0 ? { actingAs } : {})
          })
        })
        if (!uploadUrlRes.ok) throw err
        rawUploadSpec = await uploadUrlRes.json()
      } else {
        throw err
      }
    }

    const descriptor = parseUploadDescriptor(rawUploadSpec, this.baseUrl, contentType)
    if (!descriptor) {
      throw new CloudSyncBridgeError("events:generateUploadUrl returned invalid upload URL", {
        status: 502,
        path: "events:generateUploadUrl",
        retryable: true
      })
    }

    const self = this
    const uploadTimeoutMs = Math.max(this.timeoutMs, 30_000)
    const uploadAttempt: Effect.Effect<
      { readonly storageId: string; readonly byteLength: number },
      CloudSyncBridgeError
    > = Effect.tryPromise({
      try: async (signal) => {
        const res = await self.fetchImpl(descriptor.url, {
          method: descriptor.method,
          headers: descriptor.headers,
          body: new Uint8Array(rawBytes),
          signal
        })
        if (res.ok) {
          const rawBody = await res.text()
          let responseStorageId: string | undefined
          if (rawBody.trim().length > 0) {
            try {
              const parsed = JSON.parse(rawBody) as {
                storageId?: unknown
                blobId?: unknown
              }
              if (typeof parsed.storageId === "string" && parsed.storageId.length > 0) {
                responseStorageId = parsed.storageId
              } else if (typeof parsed.blobId === "string" && parsed.blobId.length > 0) {
                responseStorageId = parsed.blobId
              }
            } catch (parseErr) {
              // Presigned PUT responses from S3/GCS return empty or non-JSON bodies
              recordNonFatalError("cloud-sync-client", parseErr, "uploadBlob.parseOptionalJson")
            }
          }
          const finalStorageId = responseStorageId ?? descriptor.preallocatedStorageId
          if (typeof finalStorageId === "string" && finalStorageId.length > 0) {
            return { storageId: finalStorageId, byteLength: rawBytes.byteLength }
          }
          throw new CloudSyncBridgeError("Cloud storage upload response missing storageId", {
            status: 502,
            path: "events:generateUploadUrl",
            retryable: false
          })
        }
        const retryable = res.status === 429 || res.status >= 500
        const msg = await res.text().catch((err) => {
          recordNonFatalError("cloud-sync-client", err, "uploadBlob.text")
          return ""
        })
        throw new CloudSyncBridgeError(
          msg.slice(0, 240) || `Cloud storage upload returned HTTP ${res.status}`,
          { status: res.status, path: "storage:upload", retryable }
        )
      },
      catch: (err) =>
        err instanceof CloudSyncBridgeError
          ? err
          : new CloudSyncBridgeError(
              `Cloud storage upload failed: ${err instanceof Error ? err.message : String(err)}`,
              { status: 503, path: "storage:upload", retryable: true }
            )
    }).pipe(
      Effect.timeoutOption(Duration.millis(uploadTimeoutMs)),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              new CloudSyncBridgeError(`Cloud storage upload timed out after ${uploadTimeoutMs}ms`, {
                status: 504,
                path: "storage:upload",
                retryable: true
              })
            ),
          onSome: Effect.succeed
        })
      )
    )

    const uploadWithRetry =
      this.maxRetries <= 0
        ? uploadAttempt
        : uploadAttempt.pipe(
            Effect.retry({
              schedule: Schedule.min([
                Schedule.exponential(Duration.millis(this.baseRetryDelayMs), 2),
                Schedule.spaced(Duration.millis(5_000))
              ]),
              times: this.maxRetries,
              while: (err) => err.retryable
            })
          )
    return this.runtime.runPromise(uploadWithRetry)
  }

  /** @deprecated Compatibility alias for `uploadBlobBytes` */
  uploadBlobToConvexStorage(
    bytes: Uint8Array | Buffer | string,
    contentType = "application/octet-stream",
    opts: { readonly accountId?: string | undefined } = {}
  ): Promise<{ readonly storageId: string; readonly byteLength: number }> {
    return this.uploadBlobBytes(bytes, contentType, opts)
  }

  /**
   * Resolves a storage blob ID via `events:getBlobUrl` and downloads its raw bytes.
   */
  async downloadBlobBytes(
    storageId: string,
    opts: { readonly accountId?: string | undefined } = {}
  ): Promise<Uint8Array | null> {
    const rawResult = await this.query<unknown>(
      "events:getBlobUrl",
      { storageId },
      { accountId: opts.accountId }
    )
    const url =
      typeof rawResult === "string"
        ? rawResult
        : typeof rawResult === "object" &&
            rawResult !== null &&
            typeof (rawResult as { readonly url?: unknown }).url === "string"
          ? (rawResult as { readonly url: string }).url
          : null
    if (typeof url !== "string" || url.length === 0) return null
    const resolvedUrl =
      url.startsWith("http://") || url.startsWith("https://")
        ? url
        : `${this.baseUrl}${url.startsWith("/") ? "" : "/"}${url}`

    const downloadTimeoutMs = Math.max(this.timeoutMs, 30_000)
    return this.runtime.runPromise(
      Effect.tryPromise({
        try: async (signal) => {
          const res = await this.fetchImpl(resolvedUrl, { method: "GET", signal })
          if (!res.ok) return null
          return new Uint8Array(await res.arrayBuffer())
        },
        catch: (err) =>
          err instanceof CloudSyncBridgeError
            ? err
            : new CloudSyncBridgeError(
                `Cloud storage download failed: ${err instanceof Error ? err.message : String(err)}`,
                { status: 503, path: "storage:download", retryable: true }
              )
      }).pipe(
        Effect.timeoutOption(Duration.millis(downloadTimeoutMs)),
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(
                new CloudSyncBridgeError(
                  `Cloud storage download timed out after ${downloadTimeoutMs}ms`,
                  { status: 504, path: "storage:download", retryable: true }
                )
              ),
            onSome: Effect.succeed
          })
        )
      )
    )
  }

  /** @deprecated Compatibility alias for `downloadBlobBytes` */
  downloadBlobFromConvexStorage(
    storageId: string,
    opts: { readonly accountId?: string | undefined } = {}
  ): Promise<Uint8Array | null> {
    return this.downloadBlobBytes(storageId, opts)
  }

  ensureConversation(params: {
    readonly accountId?: string | undefined
    readonly externalId: string
    readonly projectId?: string | undefined
    readonly title?: string | undefined
    readonly workspace?: string | undefined
    readonly sourceDevice?: string | undefined
  }): Promise<Record<string, unknown>> {
    return this.mutate(
      "conversations:ensure",
      {
        externalId: params.externalId,
        projectId: params.projectId,
        title: params.title,
        workspace: params.workspace,
        sourceDevice: params.sourceDevice
      },
      { accountId: params.accountId }
    )
  }

  updateConversationMeta(params: {
    readonly accountId?: string | undefined
    readonly externalId: string
    readonly title?: string | undefined
    readonly pinned?: boolean | undefined
    readonly archived?: boolean | undefined
    readonly projectId?: string | undefined
    readonly workspace?: string | undefined
    readonly sourceDevice?: string | undefined
  }): Promise<Record<string, unknown>> {
    return this.mutate(
      "conversations:updateMeta",
      {
        externalId: params.externalId,
        title: params.title,
        pinned: params.pinned,
        archived: params.archived,
        projectId: params.projectId,
        workspace: params.workspace,
        sourceDevice: params.sourceDevice
      },
      { accountId: params.accountId }
    )
  }

  async recordTurnStart(params: {
    readonly accountId?: string | undefined
    readonly turnId: string
    readonly conversationId: string
    readonly ordinal?: number | undefined
    readonly operation?: string | undefined
    readonly digest?: string | undefined
    readonly request: CloudSyncTurnDoc["request"]
    readonly model: string
    readonly compute?: "cloud" | "local" | "sandbox" | undefined
    readonly costMsat?: number | undefined
    readonly workspace?: string | undefined
  }): Promise<CloudSyncTurnDoc> {
    const invoke = () =>
      this.mutate<CloudSyncTurnDoc>(
        "turns:recordStart",
        {
          turnId: params.turnId,
          conversationId: params.conversationId,
          ordinal: params.ordinal,
          operation: params.operation,
          digest: params.digest,
          request: stripUndefined(params.request as unknown as Record<string, unknown>),
          model: params.model,
          compute: params.compute ?? "sandbox",
          costMsat: params.costMsat ?? 0,
          workspace: params.workspace
        },
        { accountId: params.accountId }
      )

    try {
      return await invoke()
    } catch (err) {
      if (isErrorTag(err, "TurnConversationNotFoundError")) {
        await this.ensureConversation({
          accountId: params.accountId,
          externalId: params.conversationId,
          workspace: params.workspace ?? params.request.cwd,
          sourceDevice: "cloud-sandbox"
        })
        return await invoke()
      }
      throw err
    }
  }

  async appendStreamDelta(params: {
    readonly accountId?: string | undefined
    readonly conversationId: string
    readonly turnId: string
    readonly kind: StreamDeltaKind
    readonly text: string
    readonly deltaSeq?: number | undefined
  }): Promise<CloudSyncStreamDeltaDoc> {
    const chunks = splitUtf8ByCap(params.text, CLOUD_SYNC_INLINE_EVENT_CAP_BYTES)
    let lastDoc: CloudSyncStreamDeltaDoc | undefined
    for (let i = 0; i < chunks.length; i += 1) {
      const chunk = chunks[i]!
      const seq = params.deltaSeq !== undefined ? params.deltaSeq + i : undefined
      lastDoc = await this.mutate<CloudSyncStreamDeltaDoc>(
        "events:appendStreamDelta",
        {
          conversationId: params.conversationId,
          turnId: params.turnId,
          kind: params.kind,
          text: chunk,
          deltaSeq: seq
        },
        { accountId: params.accountId }
      )
    }
    return lastDoc!
  }

  async appendTurnEvent(params: AppendTurnEventParams): Promise<CloudSyncTurnEventDoc> {
    let inlineText = params.text ?? ""
    let inlineDiff = params.diff ?? ""
    let blobStorageId = params.blobStorageId
    let blobByteLength = params.blobByteLength

    const totalInlineBytes = utf8ByteLength(inlineText) + utf8ByteLength(inlineDiff)
    if (totalInlineBytes > CLOUD_SYNC_INLINE_EVENT_CAP_BYTES && blobStorageId === undefined) {
      const fullPayload =
        inlineDiff.length > 0 && inlineText.length > 0
          ? JSON.stringify({ text: inlineText, diff: inlineDiff })
          : inlineDiff.length > 0
            ? inlineDiff
            : inlineText
      const contentType =
        inlineDiff.length > 0 && inlineText.length > 0
          ? "application/json; charset=utf-8"
          : "text/plain; charset=utf-8"
      const uploaded = await this.uploadBlobBytes(fullPayload, contentType, {
        accountId: params.accountId
      })
      blobStorageId = uploaded.storageId
      blobByteLength = uploaded.byteLength

      const notice = `\n[offloaded ${uploaded.byteLength} bytes to Cloud Storage: ${uploaded.storageId}]`
      const previewBudget = Math.max(512, INLINE_PREVIEW_CAP_BYTES - utf8ByteLength(notice))
      if (inlineText.length > 0) {
        inlineText = `${sliceUtf8Bytes(inlineText, previewBudget)}${notice}`
      }
      if (inlineDiff.length > 0) {
        inlineDiff =
          inlineText.length > 0
            ? ""
            : `${sliceUtf8Bytes(inlineDiff, previewBudget)}${notice}`
      }
    }

    const args: Record<string, unknown> = {
      conversationId: params.conversationId,
      turnId: params.turnId,
      kind: params.kind,
      text: inlineText,
      blobStorageId,
      blobByteLength,
      toolId: params.toolId,
      toolName: params.toolName,
      toolArgs: params.toolArgs,
      diff: inlineDiff.length > 0 ? inlineDiff : undefined,
      failed: params.failed,
      approvalStatus: params.approvalStatus,
      ticket: params.ticket,
      question: params.question,
      options: params.options ? [...params.options] : undefined,
      compute: params.compute ?? "sandbox",
      model: params.model,
      costMsat: params.costMsat ?? 0,
      sourceDevice: params.sourceDevice,
      workspace: params.workspace,
      usage: params.usage,
      stopReason: params.stopReason,
      createdMs: params.createdMs
    }

    const invoke = () =>
      this.mutate<CloudSyncTurnEventDoc>("events:appendEvent", args, {
        accountId: params.accountId
      })

    try {
      return await invoke()
    } catch (err) {
      if (isErrorTag(err, "EventConversationNotFoundError")) {
        await this.ensureConversation({
          accountId: params.accountId,
          externalId: params.conversationId,
          workspace: params.workspace,
          sourceDevice: params.sourceDevice ?? "cloud-sandbox"
        })
        return await invoke()
      }
      throw err
    }
  }

  async compactStreamDeltas(params: {
    readonly accountId?: string | undefined
    readonly conversationId: string
    readonly turnId: string
    readonly compute?: "cloud" | "local" | "sandbox" | undefined
    readonly model?: string | undefined
    readonly sourceDevice?: string | undefined
    readonly workspace?: string | undefined
  }): Promise<CloudSyncCompactStreamDeltasResult> {
    const invoke = () =>
      this.mutate<CloudSyncCompactStreamDeltasResult>(
        "events:compactStreamDeltas",
        {
          conversationId: params.conversationId,
          turnId: params.turnId,
          compute: params.compute ?? "sandbox",
          model: params.model,
          sourceDevice: params.sourceDevice,
          workspace: params.workspace
        },
        { accountId: params.accountId }
      )

    try {
      return await invoke()
    } catch (err) {
      if (isErrorTag(err, "EventConversationNotFoundError")) {
        await this.ensureConversation({
          accountId: params.accountId,
          externalId: params.conversationId,
          workspace: params.workspace,
          sourceDevice: params.sourceDevice ?? "cloud-sandbox"
        })
        return await invoke()
      }
      throw err
    }
  }

  listEvents(params: {
    readonly accountId?: string | undefined
    readonly conversationId: string
    readonly afterSeq?: number | undefined
    readonly limit?: number | undefined
  }): Promise<ReadonlyArray<CloudSyncTurnEventDoc>> {
    return this.query<ReadonlyArray<CloudSyncTurnEventDoc>>(
      "events:listEvents",
      {
        conversationId: params.conversationId,
        afterSeq: params.afterSeq,
        limit: params.limit
      },
      { accountId: params.accountId }
    )
  }

  listStreamDeltas(params: {
    readonly accountId?: string | undefined
    readonly turnId: string
    readonly afterDeltaSeq?: number | undefined
  }): Promise<ReadonlyArray<CloudSyncStreamDeltaDoc>> {
    return this.query<ReadonlyArray<CloudSyncStreamDeltaDoc>>(
      "events:listStreamDeltas",
      {
        turnId: params.turnId,
        afterDeltaSeq: params.afterDeltaSeq
      },
      { accountId: params.accountId }
    )
  }

  async updateTurnCheckpoint(params: {
    readonly accountId?: string | undefined
    readonly turnId: string
    readonly workspace?: WorkspaceCheckpoint | undefined
    readonly checkpointRef?: string | undefined
    readonly gitCheckpoint?: TurnGitCheckpoint | undefined
  }): Promise<CloudSyncTurnDoc> {
    if (params.workspace !== undefined) {
      const serialized = JSON.stringify(params.workspace)
      const byteLength = utf8ByteLength(serialized)

      if (byteLength > CLOUD_SYNC_CHECKPOINT_INLINE_CAP_BYTES) {
        const uploaded = await this.uploadBlobBytes(
          serialized,
          "application/json; charset=utf-8",
          { accountId: params.accountId }
        )
        const compactSummary: WorkspaceCheckpoint = {
          version: 1,
          capturedAtMs: params.workspace.capturedAtMs,
          reason: params.workspace.reason,
          repos: params.workspace.repos.map((r) => ({
            dir: r.dir,
            branch: r.branch,
            headSha: r.headSha,
            patch: "",
            untrackedFiles: [],
            truncated: true
          }))
        }
        return this.mutate<CloudSyncTurnDoc>(
          "turns:updateCheckpoint",
          {
            turnId: params.turnId,
            workspace: compactSummary,
            checkpointStorageId: uploaded.storageId,
            ...(params.checkpointRef !== undefined ? { checkpointRef: params.checkpointRef } : {}),
            ...(params.gitCheckpoint !== undefined ? { gitCheckpoint: params.gitCheckpoint } : {})
          },
          { accountId: params.accountId }
        )
      }
    }

    return this.mutate<CloudSyncTurnDoc>(
      "turns:updateCheckpoint",
      {
        turnId: params.turnId,
        ...(params.workspace !== undefined ? { workspace: params.workspace } : {}),
        ...(params.checkpointRef !== undefined ? { checkpointRef: params.checkpointRef } : {}),
        ...(params.gitCheckpoint !== undefined ? { gitCheckpoint: params.gitCheckpoint } : {})
      },
      { accountId: params.accountId }
    )
  }

  saveTurnGitCheckpoint(params: {
    readonly accountId: string
    readonly turnId: string
    readonly checkpointRef: string
    readonly gitCheckpoint: TurnGitCheckpoint
  }): Promise<{ readonly updated: boolean; readonly turnId: string; readonly checkpointRef: string }> {
    return this.mutate<{ readonly updated: boolean; readonly turnId: string; readonly checkpointRef: string }>(
      "snapshots:saveTurnGitCheckpointInternal",
      {
        accountId: params.accountId,
        turnId: params.turnId,
        checkpointRef: params.checkpointRef,
        gitCheckpoint: params.gitCheckpoint
      },
      { accountId: params.accountId }
    )
  }

  listRecoverableTurns(
    params: {
      readonly maxAttempts?: number | undefined
      readonly maxAgeMs?: number | undefined
      readonly limit?: number | undefined
    } = {}
  ): Promise<ReadonlyArray<CloudSyncTurnDoc>> {
    return this.query<ReadonlyArray<CloudSyncTurnDoc>>("turns:listRecoverableInternal", {
      maxAttempts: params.maxAttempts,
      maxAgeMs: params.maxAgeMs,
      limit: params.limit
    })
  }

  claimTurnForResume(params: {
    readonly accountId: string
    readonly turnId: string
    readonly reason?: string | undefined
    readonly maxAttempts?: number | undefined
    readonly cooldownMs?: number | undefined
  }): Promise<CloudSyncClaimTurnResult> {
    return this.mutate<CloudSyncClaimTurnResult>("turns:claimTurnForResumeInternal", {
      accountId: params.accountId,
      turnId: params.turnId,
      reason: params.reason,
      maxAttempts: params.maxAttempts,
      cooldownMs: params.cooldownMs
    })
  }

  listDesktopHosts(accountId?: string): Promise<ReadonlyArray<CloudSyncDesktopHostSummary>> {
    return this.query<ReadonlyArray<CloudSyncDesktopHostSummary>>(
      "desktop:listHosts",
      accountId ? { accountId } : {},
      { accountId }
    )
  }

  enqueueDesktopExec(params: {
    readonly accountId?: string | undefined
    readonly hostId: string
    readonly grantId: string
    readonly execId?: string | undefined
    readonly epoch?: number | undefined
    readonly command: string
    readonly cwd?: string | undefined
    readonly timeoutMs?: number | undefined
  }): Promise<CloudSyncDesktopExecDoc> {
    return this.mutate<CloudSyncDesktopExecDoc>(
      "desktop:enqueueExec",
      {
        hostId: params.hostId,
        grantId: params.grantId,
        execId: params.execId,
        epoch: params.epoch,
        command: params.command,
        cwd: params.cwd,
        timeoutMs: params.timeoutMs
      },
      { accountId: params.accountId }
    )
  }

  private async hydrateOffloadedExecStdout(
    terminalDoc: CloudSyncDesktopExecDoc,
    accountId?: string | undefined
  ): Promise<CloudSyncDesktopExecDoc> {
    if (!terminalDoc.stdoutStorageId) {
      return terminalDoc
    }
    const blobBytes = await this.downloadBlobBytes(terminalDoc.stdoutStorageId, {
      accountId
    }).catch((err) => {
      recordNonFatalError("cloud-sync-client", err, "watchDesktopExec.downloadStdoutBlob")
      return null
    })
    if (blobBytes === null) {
      return terminalDoc
    }
    const decoded = textDecoder.decode(blobBytes)
    try {
      const parsed = JSON.parse(decoded) as { stdout?: unknown; stderr?: unknown }
      if (typeof parsed.stdout === "string" || typeof parsed.stderr === "string") {
        return {
          ...terminalDoc,
          stdout: typeof parsed.stdout === "string" ? parsed.stdout : terminalDoc.stdout,
          stderr: typeof parsed.stderr === "string" ? parsed.stderr : terminalDoc.stderr
        }
      }
    } catch (parseErr) {
      // Plain text stdout blob
      recordNonFatalError("cloud-sync-client", parseErr, "hydrateStdout.parseOptionalJson")
    }
    return {
      ...terminalDoc,
      stdout: decoded
    }
  }

  /**
   * Subscribes reactively over `/_effuse/ws` (`createEffuseLiveClient`) to `desktop:watchExec`
   * for zero-polling instant completion wakeup with exponential-backoff auto-reconnect.
   */
  async watchExecResult(
    execId: string,
    timeoutMs: number,
    opts: { readonly accountId?: string | undefined } = {}
  ): Promise<CloudSyncDesktopExecDoc> {
    const effectiveTimeoutMs = Math.max(100, Math.floor(timeoutMs))

    if (this.createWsClient) {
      const wsClient = this.createWsClient(this.baseUrl, {})
      const adminKey = (this.auth.adminKey ?? "").trim()
      const bearer = (this.auth.bearerToken ?? this.auth.syncToken ?? "").trim()
      if (adminKey.length > 0 && typeof wsClient.setAdminAuth === "function") {
        const identity = opts.accountId
          ? (buildActingAsIdentity(opts.accountId, this.auth.issuer) as unknown as Record<
              string,
              unknown
            >)
          : undefined
        wsClient.setAdminAuth(adminKey, identity)
      } else if (bearer.length > 0 && typeof wsClient.setAuth === "function") {
        wsClient.setAuth(async () => bearer)
      }
      try {
        const terminalDoc = await this.runtime.runPromise(
          watchDesktopExecSubscriptionEffect(
            wsClient,
            "desktop:watchExec",
            execId,
            effectiveTimeoutMs,
            opts.accountId
          )
        )
        return await this.hydrateOffloadedExecStdout(terminalDoc, opts.accountId)
      } finally {
        await Promise.resolve(wsClient.close()).catch((err) => {
          recordNonFatalError("cloud-sync-client", err, "watchDesktopExec.closeWs")
        })
      }
    }

    const wsUrl = toEffuseWebSocketUrl(this.baseUrl)
    const wsHeaders: Record<string, string> = {}
    const authHeader = buildCloudSyncAuthHeader(this.auth, opts.accountId)
    if (authHeader) wsHeaders["authorization"] = authHeader
    const adminKey = (this.auth.adminKey ?? "").trim()
    if (adminKey.length > 0) wsHeaders["x-oa-sandbox-token"] = adminKey
    const actingAs = (opts.accountId ?? "").trim()
    if (actingAs.length > 0) {
      wsHeaders["x-oa-account-id"] = actingAs
      wsHeaders["x-oa-actor"] = actingAs
    }

    const liveClient = this.createLiveClient
      ? this.createLiveClient(wsUrl, wsHeaders)
      : createEffuseLiveClient({
          url: wsUrl,
          webSocketFactory: (u) => this.webSocketFactory(u, wsHeaders),
          reconnect: {
            initialDelayMs: Math.min(250, this.baseRetryDelayMs),
            maxDelayMs: 5_000
          }
        })

    try {
      const terminalDoc = await this.runtime.runPromise(
        watchDesktopExecLiveEffect(liveClient, execId, effectiveTimeoutMs, opts.accountId)
      )
      return await this.hydrateOffloadedExecStdout(terminalDoc, opts.accountId)
    } finally {
      try {
        liveClient.close()
      } catch (err) {
        recordNonFatalError("cloud-sync-client", err, "watchDesktopExec.closeLiveClient")
      }
    }
  }
}

export { SandboxCloudSyncClient as SandboxConvexClient }

export const createSandboxCloudSyncClient = (
  config: SandboxCloudSyncClientConfig
): SandboxCloudSyncClient => new SandboxCloudSyncClient(config)

export const createSandboxConvexClient = createSandboxCloudSyncClient

export class SandboxCloudSyncClientService extends Context.Service<
  SandboxCloudSyncClientService,
  SandboxCloudSyncClient
>()("openagents/sandbox/SandboxCloudSyncClientService") {
  static readonly layer = (
    config: SandboxCloudSyncClientConfig
  ): Layer.Layer<SandboxCloudSyncClientService> =>
    Layer.effect(
      SandboxCloudSyncClientService,
      Effect.acquireRelease(
        Effect.sync(() => new SandboxCloudSyncClient(config)),
        (client) => Effect.promise(() => client.dispose()).pipe(Effect.ignore)
      )
    )
}

export { SandboxCloudSyncClientService as SandboxConvexClientService }
