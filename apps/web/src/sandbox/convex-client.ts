import {
  Context,
  Data,
  Duration,
  Effect,
  Fiber,
  Layer,
  ManagedRuntime,
  Option,
  Schedule,
  Semaphore
} from "effect"
/**
 * Lean Node 24 Convex client for the OpenAgents Linux Sandbox Bridge and desktop relays.
 *
 * Calls self-hosted Convex (`https://convex.openagents.com`) strictly by string function path
 * (e.g. `"events:appendStreamDelta"`, `"turns:updateCheckpoint"`, `"desktop:watchExec"`) so
 * this module has zero dependency on `confect/_generated/*` and runs cleanly under Node 24
 * `--experimental-strip-types` inside `Dockerfile.sandbox`.
 *
 * Enforces OpenAgents Convex guardrails (G2/G3):
 *   - 250 ms debounced stream delta batching (`StreamDeltaBatcher`)
 *   - Automatic Convex File Storage offload for >128 KiB event payloads (`blobStorageId`)
 *   - Automatic Convex File Storage offload for >64 KiB workspace checkpoints (`checkpointStorageId`)
 *   - Live WebSocket reactive `desktop:watchExec` completion wakeup (zero 150 ms polling)
 */
import { ConvexClient } from "convex/browser"
import { makeFunctionReference } from "convex/server"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import type { TurnGitCheckpoint, WorkspaceCheckpoint } from "@openagentsinc/shared/turn-recovery.ts"

export const CONVEX_INLINE_EVENT_CAP_BYTES = 128 * 1024
export const CONVEX_CHECKPOINT_INLINE_CAP_BYTES = 64 * 1024
export const CONVEX_DESKTOP_STDOUT_INLINE_CAP_BYTES = 256 * 1024
export const DEFAULT_STREAM_DELTA_DEBOUNCE_MS = 250
export const DEFAULT_CONVEX_ISSUER = "https://openagents.com"

const INLINE_PREVIEW_CAP_BYTES = 4 * 1024
const TERMINAL_EXEC_STATUSES = new Set(["completed", "failed", "refused", "timeout"])

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

export const utf8ByteLength = (value: string): number => textEncoder.encode(value).byteLength

export const sliceUtf8Bytes = (value: string, maxBytes: number): string => {
  if (maxBytes <= 0 || value.length === 0) return ""
  if (utf8ByteLength(value) <= maxBytes) return value
  let lo = 0
  let hi = value.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (utf8ByteLength(value.slice(0, mid)) <= maxBytes) {
      lo = mid
    } else {
      hi = mid - 1
    }
  }
  return value.slice(0, lo)
}

export const splitUtf8ByCap = (value: string, capBytes: number): ReadonlyArray<string> => {
  if (capBytes <= 0 || utf8ByteLength(value) <= capBytes) {
    return [value]
  }
  const chunks: Array<string> = []
  let start = 0
  while (start < value.length) {
    let end = Math.min(value.length, start + Math.max(1, Math.floor(capBytes / 2)))
    while (end < value.length && utf8ByteLength(value.slice(start, end)) < capBytes) {
      const next = Math.min(value.length, end + 4096)
      if (utf8ByteLength(value.slice(start, next)) > capBytes) break
      end = next
    }
    while (end > start + 1 && utf8ByteLength(value.slice(start, end)) > capBytes) {
      end -= 1
    }
    chunks.push(value.slice(start, end))
    start = end
  }
  return chunks
}

export class ConvexBridgeError extends Data.TaggedError("ConvexBridgeError")<{
  readonly message: string
  readonly status: number
  readonly path: string
  readonly errorData?: unknown
  readonly retryable: boolean
}> {
  constructor(
    message: string,
    opts: {
      readonly status: number
      readonly path: string
      readonly errorData?: unknown
      readonly retryable: boolean
    }
  ) {
    super({
      message,
      status: opts.status,
      path: opts.path,
      retryable: opts.retryable,
      ...(opts.errorData !== undefined ? { errorData: opts.errorData } : {})
    })
  }
}

export interface ConvexAuthConfig {
  readonly adminKey?: string | undefined
  readonly bearerToken?: string | undefined
  readonly issuer?: string | undefined
}

export interface ActingAsIdentity {
  readonly subject: string
  readonly issuer: string
  readonly tokenIdentifier: string
  readonly sid: string
  readonly trust: string
}

export const buildActingAsIdentity = (
  accountId: string,
  issuer = DEFAULT_CONVEX_ISSUER
): ActingAsIdentity => {
  const cleanIssuer = issuer.trim().replace(/\/+$/, "") || DEFAULT_CONVEX_ISSUER
  return {
    subject: accountId,
    issuer: cleanIssuer,
    tokenIdentifier: `${cleanIssuer}|${accountId}`,
    sid: "",
    trust: "L1"
  }
}

export const buildConvexAuthHeader = (
  auth: ConvexAuthConfig,
  actingAsAccountId?: string | undefined
): string | undefined => {
  const adminKey = (auth.adminKey ?? "").trim()
  if (adminKey.length > 0) {
    const accountId = (actingAsAccountId ?? "").trim()
    if (accountId.length > 0) {
      const identity = buildActingAsIdentity(accountId, auth.issuer)
      const encoded = Buffer.from(JSON.stringify(identity), "utf8").toString("base64")
      return `Convex ${adminKey}:${encoded}`
    }
    return `Convex ${adminKey}`
  }
  const bearer = (auth.bearerToken ?? "").trim()
  if (bearer.length > 0) {
    return `Bearer ${bearer}`
  }
  return undefined
}

export interface ConvexWsClientLike {
  setAuth(
    fetchToken: (args: { forceRefreshToken: boolean }) => Promise<string | null | undefined>,
    onChange?: (isAuthenticated: boolean) => void
  ): void
  setAdminAuth?: ((token: string, identity?: Record<string, unknown>) => void) | undefined
  onUpdate(
    query: unknown,
    args: Record<string, unknown>,
    callback: (result: unknown) => void,
    onError?: (err: Error) => void
  ): (() => void) | { readonly unsubscribe: () => void }
  close(): Promise<void>
}

export interface SandboxConvexClientConfig {
  readonly convexUrl: string
  readonly adminKey?: string | undefined
  readonly bearerToken?: string | undefined
  readonly issuer?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly createWsClient?: ((address: string, options: Record<string, unknown>) => ConvexWsClientLike) | undefined
  readonly timeoutMs?: number | undefined
  readonly maxRetries?: number | undefined
  readonly baseRetryDelayMs?: number | undefined
}

export type StreamDeltaKind = "text_delta" | "thinking_delta"

export interface ConvexTurnEventDoc {
  readonly _id?: string | undefined
  readonly accountId: string
  readonly conversationId: string
  readonly turnId: string
  readonly sequence: number
  readonly kind: string
  readonly text: string
  readonly blobStorageId?: string | undefined
  readonly blobByteLength?: number | undefined
  readonly toolId: string
  readonly toolName: string
  readonly toolArgs: string
  readonly diff: string
  readonly failed: boolean
  readonly approvalStatus: string
  readonly ticket?: number | undefined
  readonly question?: boolean | undefined
  readonly options?: ReadonlyArray<string> | undefined
  readonly compute: string
  readonly model: string
  readonly costMsat: number
  readonly sourceDevice: string
  readonly workspace: string
  readonly stopReason: string
  readonly createdMs: number
}

export interface ConvexStreamDeltaDoc {
  readonly _id?: string | undefined
  readonly accountId: string
  readonly conversationId: string
  readonly turnId: string
  readonly deltaSeq: number
  readonly kind: StreamDeltaKind
  readonly text: string
  readonly createdMs: number
}

export interface ConvexCompactStreamDeltasResult {
  readonly compactedDeltas: number
  readonly createdEvents: number
  readonly lastEventSeq: number
}

export interface ConvexTurnDoc {
  readonly _id?: string | undefined
  readonly accountId: string
  readonly turnId: string
  readonly conversationId: string
  readonly ordinal: number
  readonly state: number
  readonly stopRequested: boolean
  readonly request: {
    readonly task: string
    readonly cwd: string
    readonly gated?: boolean | undefined
    readonly local?: boolean | undefined
    readonly model?: string | undefined
    readonly effort?: string | undefined
    readonly mode?: string | undefined
    readonly environmentId?: string | undefined
    readonly repos?: ReadonlyArray<{
      readonly slug: string
      readonly ref?: string | undefined
      readonly dir?: string | undefined
    }> | undefined
    readonly setupCommand?: string | undefined
    readonly callbackUrl?: string | undefined
    readonly providerAccountId?: string | undefined
    readonly harness?: string | undefined
  }
  readonly snapshot: {
    readonly resumeAttempts: number
    readonly lastResumeAtMs?: number | undefined
    readonly lastResumeReason?: string | undefined
    readonly workspace?: WorkspaceCheckpoint | undefined
    readonly gitCheckpoint?: TurnGitCheckpoint | undefined
  }
  readonly checkpointStorageId?: string | undefined
  readonly checkpointRef?: string | undefined
  readonly model: string
  readonly compute: string
  readonly costMsat: number
  readonly workspace: string
  readonly stopReason: string
  readonly error: string
  readonly createdMs: number
  readonly updatedMs: number
}

export interface ConvexClaimTurnResult {
  readonly claimed: boolean
  readonly reason: string
  readonly attempt: number
  readonly turn: ConvexTurnDoc | null
}

export interface ConvexDesktopGrantDoc {
  readonly grantId: string
  readonly hostId: string
  readonly epoch: number
  readonly rights: ReadonlyArray<string>
  readonly workspaceRoots: ReadonlyArray<string>
  readonly issuedMs: number
  readonly expiresMs: number
  readonly revokedMs?: number | undefined
}

export interface ConvexDesktopHostSummary {
  readonly host: {
    readonly hostId: string
    readonly label: string
    readonly hostname: string
    readonly platform: string
    readonly arch: string
    readonly generation: number
    readonly epoch: number
    readonly workspaceRoots: ReadonlyArray<string>
    readonly capabilities: ReadonlyArray<string>
    readonly lastSeenMs: number
    readonly updatedMs: number
  }
  readonly online: boolean
  readonly activeGrants: ReadonlyArray<ConvexDesktopGrantDoc>
}

export interface ConvexDesktopExecDoc {
  readonly execId: string
  readonly accountId: string
  readonly hostId: string
  readonly grantId: string
  readonly epoch: number
  readonly status: "pending" | "claimed" | "completed" | "failed" | "refused" | "timeout"
  readonly command: string
  readonly cwd: string
  readonly timeoutMs: number
  readonly exitCode: number | null
  readonly signal: string | null
  readonly stdout: string
  readonly stdoutStorageId?: string | undefined
  readonly stderr: string
  readonly truncated: boolean
  readonly durationMs?: number | undefined
  readonly refusalCode?: string | undefined
  readonly error?: string | undefined
  readonly createdMs: number
  readonly claimedMs?: number | undefined
  readonly completedMs?: number | undefined
}

export interface AppendTurnEventParams {
  readonly accountId?: string | undefined
  readonly conversationId: string
  readonly turnId: string
  readonly kind: string
  readonly text?: string | undefined
  readonly blobStorageId?: string | undefined
  readonly blobByteLength?: number | undefined
  readonly toolId?: string | undefined
  readonly toolName?: string | undefined
  readonly toolArgs?: string | undefined
  readonly diff?: string | undefined
  readonly failed?: boolean | undefined
  readonly approvalStatus?: string | undefined
  readonly ticket?: number | undefined
  readonly question?: boolean | undefined
  readonly options?: ReadonlyArray<string> | undefined
  readonly compute?: "cloud" | "local" | "sandbox" | undefined
  readonly model?: string | undefined
  readonly costMsat?: number | undefined
  readonly sourceDevice?: string | undefined
  readonly workspace?: string | undefined
  readonly usage?: {
    readonly input: number
    readonly output: number
    readonly cacheRead: number
    readonly cacheWrite: number
    readonly reasoning: number
    readonly ttftMs?: number | undefined
    readonly decodeMs?: number | undefined
    readonly costUsdMicros?: number | undefined
  } | null | undefined
  readonly stopReason?: string | undefined
  readonly createdMs?: number | undefined
}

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
  if (!(err instanceof ConvexBridgeError)) return false
  if (typeof err.errorData === "object" && err.errorData !== null) {
    const rec = err.errorData as Record<string, unknown>
    if (rec["_tag"] === tag) return true
  }
  return err.message.includes(tag)
}

const defaultCreateWsClient = (
  address: string,
  options: Record<string, unknown>
): ConvexWsClientLike => {
  const wsCtor =
    typeof globalThis.WebSocket === "function" ? globalThis.WebSocket : undefined
  const client = new ConvexClient(address, {
    skipConvexDeploymentUrlCheck: true,
    unsavedChangesWarning: false,
    logger: false,
    ...(wsCtor !== undefined ? { webSocketConstructor: wsCtor } : {}),
    ...options
  })
  return client as unknown as ConvexWsClientLike
}

export class SandboxConvexClient {
  readonly convexUrl: string
  readonly auth: ConvexAuthConfig
  private readonly fetchImpl: typeof fetch
  private readonly createWsClient: (
    address: string,
    options: Record<string, unknown>
  ) => ConvexWsClientLike
  private readonly timeoutMs: number
  private readonly maxRetries: number
  private readonly baseRetryDelayMs: number

  constructor(config: SandboxConvexClientConfig) {
    const normalized = config.convexUrl.trim().replace(/\/+$/, "")
    if (normalized.length === 0) {
      throw new Error("SandboxConvexClient requires a non-empty convexUrl")
    }
    this.convexUrl = normalized
    this.auth = {
      ...(config.adminKey !== undefined ? { adminKey: config.adminKey } : {}),
      ...(config.bearerToken !== undefined ? { bearerToken: config.bearerToken } : {}),
      ...(config.issuer !== undefined ? { issuer: config.issuer } : {})
    }
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch
    this.createWsClient = config.createWsClient ?? defaultCreateWsClient
    this.timeoutMs = Math.max(500, config.timeoutMs ?? 15_000)
    this.maxRetries = Math.max(0, Math.floor(config.maxRetries ?? 3))
    this.baseRetryDelayMs = Math.max(10, Math.floor(config.baseRetryDelayMs ?? 150))
  }

  private readonly runtime = ManagedRuntime.make(Layer.empty)
  private callHttpEffect<T>(
    endpoint: "query" | "mutation",
    fnPath: string,
    args: Record<string, unknown>,
    opts: { readonly accountId?: string | undefined; readonly timeoutMs?: number | undefined } = {}
  ): Effect.Effect<T, ConvexBridgeError> {
    const self = this
    const url = `${this.convexUrl}/api/${endpoint}`
    const authHeader = buildConvexAuthHeader(this.auth, opts.accountId)
    const body = JSON.stringify({
      path: fnPath,
      args: stripUndefined(args),
      format: "json"
    })
    const reqTimeoutMs = Math.max(500, opts.timeoutMs ?? this.timeoutMs)

    const attemptEffect: Effect.Effect<T, ConvexBridgeError> = Effect.tryPromise({
      try: async (signal) => {
        const res = await self.fetchImpl(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            ...(authHeader !== undefined ? { authorization: authHeader } : {})
          },
          body,
          signal
        })

        const rawText = await res.text()
        let parsed: Record<string, unknown> | null = null
        try {
          const decoded: unknown = JSON.parse(rawText)
          if (typeof decoded === "object" && decoded !== null && !Array.isArray(decoded)) {
            parsed = decoded as Record<string, unknown>
          }
        } catch (err) {
          recordNonFatalError("convex-client", err, `parseHttp:${fnPath}`)
          parsed = null
        }

        if (res.ok && parsed?.["status"] === "success") {
          return parsed["value"] as T
        }

        if (parsed?.["status"] === "error") {
          const errorMessage =
            typeof parsed["errorMessage"] === "string"
              ? parsed["errorMessage"]
              : `Convex ${endpoint} ${fnPath} failed`
          const retryable =
            res.status === 429 ||
            (res.status >= 500 && res.status !== 560) ||
            /OCC|optimistic concurrency|Write conflict/i.test(errorMessage)
          throw new ConvexBridgeError(errorMessage, {
            status: res.status,
            path: fnPath,
            ...(parsed["errorData"] !== undefined ? { errorData: parsed["errorData"] } : {}),
            retryable
          })
        }

        const retryable = res.status === 429 || res.status >= 500
        throw new ConvexBridgeError(
          rawText.slice(0, 300) || `Convex ${endpoint} ${fnPath} returned HTTP ${res.status}`,
          { status: res.status, path: fnPath, retryable }
        )
      },
      catch: (err) =>
        err instanceof ConvexBridgeError
          ? err
          : new ConvexBridgeError(
              `Convex ${endpoint} ${fnPath} request failed: ${err instanceof Error ? err.message : String(err)}`,
              { status: 503, path: fnPath, retryable: true }
            )
    }).pipe(
      Effect.timeoutOption(Duration.millis(reqTimeoutMs)),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              new ConvexBridgeError(
                `Convex ${endpoint} ${fnPath} request timed out after ${reqTimeoutMs}ms`,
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

  private async callHttp<T>(
    endpoint: "query" | "mutation",
    fnPath: string,
    args: Record<string, unknown>,
    opts: { readonly accountId?: string | undefined; readonly timeoutMs?: number | undefined } = {}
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

  mutation<T = unknown>(
    fnPath: string,
    args: Record<string, unknown> = {},
    opts?: { readonly accountId?: string | undefined; readonly timeoutMs?: number | undefined }
  ): Promise<T> {
    return this.callHttp<T>("mutation", fnPath, args, opts)
  }

  /**
   * Uploads binary or UTF-8 payload to Convex File Storage using `events:generateUploadUrl`.
   * Returns `{ storageId, byteLength }`.
   */
  async uploadBlobToConvexStorage(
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

    const rawUploadUrl = await this.mutation<string>("events:generateUploadUrl", {}, {
      accountId: opts.accountId
    })
    if (typeof rawUploadUrl !== "string" || rawUploadUrl.trim().length === 0) {
      throw new ConvexBridgeError("Convex generateUploadUrl returned empty URL", {
        status: 502,
        path: "events:generateUploadUrl",
        retryable: true
      })
    }
    const uploadUrl = rawUploadUrl.startsWith("http://") || rawUploadUrl.startsWith("https://")
      ? rawUploadUrl
      : `${this.convexUrl}${rawUploadUrl.startsWith("/") ? "" : "/"}${rawUploadUrl}`

    const self = this
    const uploadTimeoutMs = Math.max(this.timeoutMs, 30_000)
    const uploadAttempt: Effect.Effect<{ readonly storageId: string; readonly byteLength: number }, ConvexBridgeError> =
      Effect.tryPromise({
        try: async (signal) => {
          const res = await self.fetchImpl(uploadUrl, {
            method: "POST",
            headers: { "content-type": contentType },
            body: new Uint8Array(rawBytes),
            signal
          })
          if (res.ok) {
            const body = (await res.json()) as { storageId?: unknown }
            if (typeof body.storageId === "string" && body.storageId.length > 0) {
              return { storageId: body.storageId, byteLength: rawBytes.byteLength }
            }
            throw new ConvexBridgeError("Convex storage upload response missing storageId", {
              status: 502,
              path: "events:generateUploadUrl",
              retryable: false
            })
          }
          const retryable = res.status === 429 || res.status >= 500
          const msg = await res.text().catch((err) => {
            recordNonFatalError("convex-client", err, "uploadBlob.text")
            return ""
          })
          throw new ConvexBridgeError(
            msg.slice(0, 240) || `Convex storage upload returned HTTP ${res.status}`,
            { status: res.status, path: "storage:upload", retryable }
          )
        },
        catch: (err) =>
          err instanceof ConvexBridgeError
            ? err
            : new ConvexBridgeError(
                `Convex storage upload failed: ${err instanceof Error ? err.message : String(err)}`,
                { status: 503, path: "storage:upload", retryable: true }
              )
      }).pipe(
        Effect.timeoutOption(Duration.millis(uploadTimeoutMs)),
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(
                new ConvexBridgeError(`Convex storage upload timed out after ${uploadTimeoutMs}ms`, {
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

  /**
   * Resolves a Convex File Storage ID via `events:getBlobUrl` and downloads its raw bytes.
   */
  async downloadBlobFromConvexStorage(
    storageId: string,
    opts: { readonly accountId?: string | undefined } = {}
  ): Promise<Uint8Array | null> {
    const url = await this.query<string | null>(
      "events:getBlobUrl",
      { storageId },
      { accountId: opts.accountId }
    )
    if (typeof url !== "string" || url.length === 0) return null
    const resolvedUrl = url.startsWith("http://") || url.startsWith("https://")
      ? url
      : `${this.convexUrl}${url.startsWith("/") ? "" : "/"}${url}`

    const downloadTimeoutMs = Math.max(this.timeoutMs, 30_000)
    return this.runtime.runPromise(
      Effect.tryPromise({
        try: async (signal) => {
          const res = await this.fetchImpl(resolvedUrl, { method: "GET", signal })
          if (!res.ok) return null
          return new Uint8Array(await res.arrayBuffer())
        },
        catch: (err) =>
          err instanceof ConvexBridgeError
            ? err
            : new ConvexBridgeError(
                `Convex storage download failed: ${err instanceof Error ? err.message : String(err)}`,
                { status: 503, path: "storage:download", retryable: true }
              )
      }).pipe(
        Effect.timeoutOption(Duration.millis(downloadTimeoutMs)),
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(
                new ConvexBridgeError(
                  `Convex storage download timed out after ${downloadTimeoutMs}ms`,
                  { status: 504, path: "storage:download", retryable: true }
                )
              ),
            onSome: Effect.succeed
          })
        )
      )
    )
  }

  ensureConversation(params: {
    readonly accountId?: string | undefined
    readonly externalId: string
    readonly projectId?: string | undefined
    readonly title?: string | undefined
    readonly workspace?: string | undefined
    readonly sourceDevice?: string | undefined
  }): Promise<Record<string, unknown>> {
    return this.mutation(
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
    return this.mutation(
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
    readonly request: ConvexTurnDoc["request"]
    readonly model: string
    readonly compute?: "cloud" | "local" | "sandbox" | undefined
    readonly costMsat?: number | undefined
    readonly workspace?: string | undefined
  }): Promise<ConvexTurnDoc> {
    const invoke = () =>
      this.mutation<ConvexTurnDoc>(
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

  /**
   * Appends a debounced stream delta (`thinking_delta` | `text_delta`), automatically
   * splitting chunks that exceed Convex's 128 KiB inline payload cap.
   */
  async appendStreamDelta(params: {
    readonly accountId?: string | undefined
    readonly conversationId: string
    readonly turnId: string
    readonly kind: StreamDeltaKind
    readonly text: string
    readonly deltaSeq?: number | undefined
  }): Promise<ConvexStreamDeltaDoc> {
    const chunks = splitUtf8ByCap(params.text, CONVEX_INLINE_EVENT_CAP_BYTES)
    let lastDoc: ConvexStreamDeltaDoc | undefined
    for (let i = 0; i < chunks.length; i += 1) {
      const chunk = chunks[i]!
      const seq = params.deltaSeq !== undefined ? params.deltaSeq + i : undefined
      lastDoc = await this.mutation<ConvexStreamDeltaDoc>(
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

  /**
   * Appends a durable structured turn event (`events:appendEvent`).
   * Automatically offloads `text + diff` payloads exceeding 128 KiB to Convex File Storage
   * (`blobStorageId` + `blobByteLength`), storing a compact inline preview on the event row.
   */
  async appendTurnEvent(params: AppendTurnEventParams): Promise<ConvexTurnEventDoc> {
    let inlineText = params.text ?? ""
    let inlineDiff = params.diff ?? ""
    let blobStorageId = params.blobStorageId
    let blobByteLength = params.blobByteLength

    const totalInlineBytes = utf8ByteLength(inlineText) + utf8ByteLength(inlineDiff)
    if (totalInlineBytes > CONVEX_INLINE_EVENT_CAP_BYTES && blobStorageId === undefined) {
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
      const uploaded = await this.uploadBlobToConvexStorage(fullPayload, contentType, {
        accountId: params.accountId
      })
      blobStorageId = uploaded.storageId
      blobByteLength = uploaded.byteLength

      const notice = `\n[offloaded ${uploaded.byteLength} bytes to Convex File Storage: ${uploaded.storageId}]`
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
      this.mutation<ConvexTurnEventDoc>("events:appendEvent", args, {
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
  }): Promise<ConvexCompactStreamDeltasResult> {
    const invoke = () =>
      this.mutation<ConvexCompactStreamDeltasResult>(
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
  }): Promise<ReadonlyArray<ConvexTurnEventDoc>> {
    return this.query<ReadonlyArray<ConvexTurnEventDoc>>(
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
  }): Promise<ReadonlyArray<ConvexStreamDeltaDoc>> {
    return this.query<ReadonlyArray<ConvexStreamDeltaDoc>>(
      "events:listStreamDeltas",
      {
        turnId: params.turnId,
        afterDeltaSeq: params.afterDeltaSeq
      },
      { accountId: params.accountId }
    )
  }

  /**
   * Persists a workspace checkpoint (`turns:updateCheckpoint`).
   * Automatically offloads checkpoints >64 KiB serialized JSON to Convex File Storage
   * (`checkpointStorageId`), storing only compact repo metadata inline on the turn row.
   */
  async updateTurnCheckpoint(params: {
    readonly accountId?: string | undefined
    readonly turnId: string
    readonly workspace?: WorkspaceCheckpoint | undefined
    readonly checkpointRef?: string | undefined
    readonly gitCheckpoint?: TurnGitCheckpoint | undefined
  }): Promise<ConvexTurnDoc> {
    if (params.workspace !== undefined) {
      const serialized = JSON.stringify(params.workspace)
      const byteLength = utf8ByteLength(serialized)

      if (byteLength > CONVEX_CHECKPOINT_INLINE_CAP_BYTES) {
        const uploaded = await this.uploadBlobToConvexStorage(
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
        return this.mutation<ConvexTurnDoc>(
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

    return this.mutation<ConvexTurnDoc>(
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

  /**
   * Indexes a per-turn hidden Git ref checkpoint (`refs/openagents/checkpoints/<threadId>/<turnId>`)
   * asynchronously on the Convex `turns` table via `snapshots:saveTurnGitCheckpointInternal`.
   */
  saveTurnGitCheckpoint(params: {
    readonly accountId: string
    readonly turnId: string
    readonly checkpointRef: string
    readonly gitCheckpoint: TurnGitCheckpoint
  }): Promise<{ readonly updated: boolean; readonly turnId: string; readonly checkpointRef: string }> {
    return this.mutation<{ readonly updated: boolean; readonly turnId: string; readonly checkpointRef: string }>(
      "snapshots:saveTurnGitCheckpointInternal",
      {
        accountId: params.accountId,
        turnId: params.turnId,
        checkpointRef: params.checkpointRef,
        gitCheckpoint: params.gitCheckpoint
      }
    )
  }

  /**
   * Admin-only internal query listing active running turns eligible for startup recovery.
   */
  listRecoverableTurns(
    params: {
      readonly maxAttempts?: number | undefined
      readonly maxAgeMs?: number | undefined
      readonly limit?: number | undefined
    } = {}
  ): Promise<ReadonlyArray<ConvexTurnDoc>> {
    return this.query<ReadonlyArray<ConvexTurnDoc>>("turns:listRecoverableInternal", {
      maxAttempts: params.maxAttempts,
      maxAgeMs: params.maxAgeMs,
      limit: params.limit
    })
  }

  /**
   * Admin-only OCC internal mutation atomically claiming a turn for auto-resume.
   */
  claimTurnForResume(params: {
    readonly accountId: string
    readonly turnId: string
    readonly reason?: string | undefined
    readonly maxAttempts?: number | undefined
    readonly cooldownMs?: number | undefined
  }): Promise<ConvexClaimTurnResult> {
    return this.mutation<ConvexClaimTurnResult>("turns:claimTurnForResumeInternal", {
      accountId: params.accountId,
      turnId: params.turnId,
      reason: params.reason,
      maxAttempts: params.maxAttempts,
      cooldownMs: params.cooldownMs
    })
  }

  listDesktopHosts(accountId?: string): Promise<ReadonlyArray<ConvexDesktopHostSummary>> {
    return this.query<ReadonlyArray<ConvexDesktopHostSummary>>(
      "desktop:listHosts",
      {},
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
  }): Promise<ConvexDesktopExecDoc> {
    return this.mutation<ConvexDesktopExecDoc>(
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

  /**
   * Subscribes reactively over WebSocket to `desktop:watchExec` for instant completion wakeup
   * (zero 150 ms polling). Automatically downloads full stdout if offloaded to `stdoutStorageId`.
   */
  async watchExecResult(
    execId: string,
    timeoutMs: number,
    opts: { readonly accountId?: string | undefined } = {}
  ): Promise<ConvexDesktopExecDoc> {
    const effectiveTimeoutMs = Math.max(100, Math.floor(timeoutMs))
    const wsClient = this.createWsClient(this.convexUrl, {
      skipConvexDeploymentUrlCheck: true,
      unsavedChangesWarning: false,
      logger: false
    })

    const adminKey = (this.auth.adminKey ?? "").trim()
    const bearer = (this.auth.bearerToken ?? "").trim()
    if (adminKey.length > 0 && typeof wsClient.setAdminAuth === "function") {
      const identity = opts.accountId
        ? (buildActingAsIdentity(opts.accountId, this.auth.issuer) as unknown as Record<string, unknown>)
        : undefined
      wsClient.setAdminAuth(adminKey, identity)
    } else if (bearer.length > 0) {
      wsClient.setAuth(async () => bearer)
    }

    const queryRef = makeFunctionReference<"query">("desktop:watchExec")

    try {
      const terminalDoc = await this.runtime.runPromise(
        watchDesktopExecSubscriptionEffect(wsClient, queryRef, execId, effectiveTimeoutMs)
      )

      if (terminalDoc.stdoutStorageId) {
        const blobBytes = await this.downloadBlobFromConvexStorage(terminalDoc.stdoutStorageId, {
          accountId: opts.accountId
        })
        if (blobBytes !== null) {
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
          } catch (err) {
            recordNonFatalError("convex-client", err, "watchDesktopExec.parseStdoutBlob")
          }
          return {
            ...terminalDoc,
            stdout: decoded
          }
        }
      }

      return terminalDoc
    } finally {
      await wsClient.close().catch((err) => {
        recordNonFatalError("convex-client", err, "watchDesktopExec.closeWs")
      })
    }
  }
}

/**
 * Interruptible fiber-native `desktop:watchExec` subscription waiter honoring `TestClock`
 * and automatically unsubscribing on completion, timeout, or fiber interruption.
 */
export const watchDesktopExecSubscriptionEffect = (
  wsClient: Pick<ConvexWsClientLike, "onUpdate">,
  queryRef: unknown,
  execId: string,
  timeoutMs: number
): Effect.Effect<ConvexDesktopExecDoc, ConvexBridgeError> =>
  Effect.callback<ConvexDesktopExecDoc, ConvexBridgeError>((resume) => {
    let settled = false
    let unsub: (() => void) | null = null
    const cleanup = () => {
      const fn = unsub
      unsub = null
      if (!fn) return
      try {
        fn()
      } catch (err) {
        recordNonFatalError("convex-client", err, "watchDesktopExec.unsub")
      }
    }
    const done = (effect: Effect.Effect<ConvexDesktopExecDoc, ConvexBridgeError>) => {
      if (settled) return
      settled = true
      cleanup()
      resume(effect)
    }
    const rawUnsub = wsClient.onUpdate(
      queryRef,
      { execId },
      (result) => {
        if (result === null || result === undefined || typeof result !== "object") return
        const doc = result as ConvexDesktopExecDoc
        if (TERMINAL_EXEC_STATUSES.has(doc.status)) {
          done(Effect.succeed(doc))
        }
      },
      (err) => {
        done(
          Effect.fail(
            new ConvexBridgeError(`desktop:watchExec subscription error: ${err.message}`, {
              status: 502,
              path: "desktop:watchExec",
              retryable: true
            })
          )
        )
      }
    )
    unsub = typeof rawUnsub === "function" ? rawUnsub : () => rawUnsub.unsubscribe()
    if (settled) cleanup()
    return Effect.sync(cleanup)
  }).pipe(
    Effect.timeoutOption(Duration.millis(Math.max(1, timeoutMs))),
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.fail(
            new ConvexBridgeError(
              `Timed out waiting for desktop exec "${execId}" after ${timeoutMs}ms`,
              { status: 504, path: "desktop:watchExec", retryable: false }
            )
          ),
        onSome: Effect.succeed
      })
    )
  )

export const createSandboxConvexClient = (
  config: SandboxConvexClientConfig
): SandboxConvexClient => new SandboxConvexClient(config)

export interface StreamDeltaBatcherConfig {
  readonly client: Pick<SandboxConvexClient, "appendStreamDelta">
  readonly accountId?: string | undefined
  readonly conversationId: string
  readonly turnId: string
  readonly debounceMs?: number | undefined
  readonly initialSeq?: number | undefined
  readonly onError?: ((err: unknown) => void) | undefined
}

interface PendingDeltaChunk {
  readonly kind: StreamDeltaKind
  text: string
}

/**
 * Coalesces rapid `MWW_THOUGHT` / `MWW_REPLY` chunks into 250 ms debounced
 * `events:appendStreamDelta` mutations with monotonic `deltaSeq` ordering.
 */
export class SandboxConvexClientService extends Context.Service<
  SandboxConvexClientService,
  SandboxConvexClient
>()("openagents/sandbox/SandboxConvexClientService") {
  static readonly layer = (
    config: SandboxConvexClientConfig
  ): Layer.Layer<SandboxConvexClientService> =>
    Layer.effect(
      SandboxConvexClientService,
      Effect.acquireRelease(
        Effect.sync(() => new SandboxConvexClient(config)),
        (client) => Effect.promise(() => client.dispose()).pipe(Effect.ignore)
      )
    )
}

export class StreamDeltaBatcher {
  private readonly runtime = ManagedRuntime.make(Layer.empty)
  private readonly flushSemaphore = Semaphore.makeUnsafe(1)
  private readonly client: Pick<SandboxConvexClient, "appendStreamDelta">
  private readonly accountId?: string | undefined
  private readonly conversationId: string
  private readonly turnId: string
  private readonly debounceMs: number
  private readonly onError?: ((err: unknown) => void) | undefined
  private readonly queue: Array<PendingDeltaChunk> = []
  private debounceFiber: Fiber.Fiber<unknown, never> | null = null
  private nextSeq: number
  private _flushedCount = 0

  constructor(config: StreamDeltaBatcherConfig) {
    this.client = config.client
    this.accountId = config.accountId
    this.conversationId = config.conversationId
    this.turnId = config.turnId
    this.debounceMs = Math.max(10, config.debounceMs ?? DEFAULT_STREAM_DELTA_DEBOUNCE_MS)
    this.onError = config.onError
    this.nextSeq = Math.max(1, config.initialSeq ?? 1)
  }

  get pendingCount(): number {
    return this.queue.length
  }

  get flushedCount(): number {
    return this._flushedCount
  }

  private cancelDebounceFiber(): void {
    if (this.debounceFiber !== null) {
      const fiber = this.debounceFiber
      this.debounceFiber = null
      this.runtime.runFork(Fiber.interrupt(fiber))
    }
  }

  push(kind: StreamDeltaKind, text: string): void {
    if (text.length === 0) return
    const tail = this.queue[this.queue.length - 1]
    if (
      tail &&
      tail.kind === kind &&
      utf8ByteLength(tail.text) + utf8ByteLength(text) <= CONVEX_INLINE_EVENT_CAP_BYTES
    ) {
      tail.text += text
    } else {
      this.queue.push({ kind, text })
    }
    if (this.debounceFiber === null) {
      const self = this
      this.debounceFiber = this.runtime.runFork(
        Effect.sleep(Duration.millis(this.debounceMs)).pipe(
          Effect.andThen(
            Effect.sync(() => {
              self.debounceFiber = null
            })
          ),
          Effect.andThen(self.flushEffect()),
          Effect.ignore
        )
      )
    }
  }

  flushEffect(): Effect.Effect<void, ConvexBridgeError> {
    const self = this
    return Effect.suspend(() => {
      self.cancelDebounceFiber()
      return self.flushSemaphore.withPermits(1)(
        Effect.gen(function*() {
          while (self.queue.length > 0) {
            const item = self.queue.shift()!
            const chunks = splitUtf8ByCap(item.text, CONVEX_INLINE_EVENT_CAP_BYTES)
            const startSeq = self.nextSeq
            self.nextSeq += chunks.length
            const outcome = yield* Effect.tryPromise({
              try: () =>
                self.client.appendStreamDelta({
                  accountId: self.accountId,
                  conversationId: self.conversationId,
                  turnId: self.turnId,
                  kind: item.kind,
                  text: item.text,
                  deltaSeq: startSeq
                }),
              catch: (err) =>
                err instanceof ConvexBridgeError
                  ? err
                  : new ConvexBridgeError(err instanceof Error ? err.message : String(err), {
                      status: 500,
                      path: "events:appendStreamDelta",
                      retryable: false
                    })
            }).pipe(Effect.result)
            if (outcome._tag === "Success") {
              self._flushedCount += chunks.length
            } else if (self.onError) {
              self.onError(outcome.failure)
            } else {
              return yield* Effect.fail(outcome.failure)
            }
          }
        })
      )
    })
  }

  flush(): Promise<void> {
    return this.runtime.runPromise(this.flushEffect())
  }

  dispose(): void {
    this.cancelDebounceFiber()
    this.queue.length = 0
    void this.runtime.dispose().catch((err) => {
      recordNonFatalError("convex-client", err, "StreamDeltaBatcher.dispose")
    })
  }
}

export class StreamDeltaBatcherService extends Context.Service<
  StreamDeltaBatcherService,
  StreamDeltaBatcher
>()("openagents/sandbox/StreamDeltaBatcherService") {
  static readonly layer = (
    config: StreamDeltaBatcherConfig
  ): Layer.Layer<StreamDeltaBatcherService> =>
    Layer.effect(
      StreamDeltaBatcherService,
      Effect.acquireRelease(
        Effect.sync(() => new StreamDeltaBatcher(config)),
        (batcher) => Effect.sync(() => batcher.dispose())
      )
    )
}
