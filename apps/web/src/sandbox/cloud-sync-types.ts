/**
 * Shared types, constants, UTF-8 byte-slicing helpers, auth header builders, and
 * upload URL parsers for `cloud-sync-client.ts` (`#15136`, `EC-M3b`).
 *
 * Pure Node 24 + erasable TypeScript (`node --experimental-strip-types` safe, `0` `convex/*` imports).
 */
import { Data } from "effect"
import type {
  EffuseLiveClient,
  EffuseWebSocketLike
} from "@openagentsinc/server-core/liveClient.ts"
import type { TurnGitCheckpoint, WorkspaceCheckpoint } from "@openagentsinc/shared/turn-recovery.ts"

export const CLOUD_SYNC_INLINE_EVENT_CAP_BYTES = 128 * 1024
export const CLOUD_SYNC_CHECKPOINT_INLINE_CAP_BYTES = 64 * 1024
export const CLOUD_SYNC_DESKTOP_STDOUT_INLINE_CAP_BYTES = 256 * 1024
export const DEFAULT_STREAM_DELTA_DEBOUNCE_MS = 250
export const DEFAULT_CLOUD_SYNC_ORIGIN = "https://openagents.com"
export const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key" as const
export const INLINE_PREVIEW_CAP_BYTES = 4 * 1024
export const TERMINAL_EXEC_STATUSES = new Set(["completed", "failed", "refused", "timeout"])

// Compatibility aliases retained until EC-M5
export const CONVEX_INLINE_EVENT_CAP_BYTES = CLOUD_SYNC_INLINE_EVENT_CAP_BYTES
export const CONVEX_CHECKPOINT_INLINE_CAP_BYTES = CLOUD_SYNC_CHECKPOINT_INLINE_CAP_BYTES
export const CONVEX_DESKTOP_STDOUT_INLINE_CAP_BYTES = CLOUD_SYNC_DESKTOP_STDOUT_INLINE_CAP_BYTES
export const DEFAULT_CONVEX_ISSUER = DEFAULT_CLOUD_SYNC_ORIGIN

export const textEncoder = new TextEncoder()
export const textDecoder = new TextDecoder()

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

export const conversationStreamChannel = (conversationId: string): string =>
  `conversations.${conversationId.trim()}.stream`

export const toEffuseWebSocketUrl = (baseUrl: string, wsPath = "/_effuse/ws"): string => {
  const cleanBase = baseUrl.trim().replace(/\/+$/, "")
  const cleanPath = wsPath.startsWith("/") ? wsPath : `/${wsPath}`
  if (cleanBase.startsWith("wss://") || cleanBase.startsWith("ws://")) {
    return cleanBase.endsWith(cleanPath) ? cleanBase : `${cleanBase}${cleanPath}`
  }
  if (cleanBase.startsWith("https://")) {
    return `wss://${cleanBase.slice("https://".length)}${cleanPath}`
  }
  if (cleanBase.startsWith("http://")) {
    return `ws://${cleanBase.slice("http://".length)}${cleanPath}`
  }
  return `wss://${cleanBase}${cleanPath}`
}

export class CloudSyncBridgeError extends Data.TaggedError("CloudSyncBridgeError")<{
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

export { CloudSyncBridgeError as ConvexBridgeError }

export interface CloudSyncAuthConfig {
  readonly adminKey?: string | undefined
  readonly bearerToken?: string | undefined
  readonly syncToken?: string | undefined
  readonly issuer?: string | undefined
}
export type ConvexAuthConfig = CloudSyncAuthConfig

export interface ActingAsIdentity {
  readonly subject: string
  readonly issuer: string
  readonly tokenIdentifier: string
  readonly sid: string
  readonly trust: string
}

export const buildActingAsIdentity = (
  accountId: string,
  issuer = DEFAULT_CLOUD_SYNC_ORIGIN
): ActingAsIdentity => {
  const cleanIssuer = issuer.trim().replace(/\/+$/, "") || DEFAULT_CLOUD_SYNC_ORIGIN
  return {
    subject: accountId,
    issuer: cleanIssuer,
    tokenIdentifier: `${cleanIssuer}|${accountId}`,
    sid: "",
    trust: "L1"
  }
}

export const buildCloudSyncAuthHeader = (
  auth: CloudSyncAuthConfig,
  _actingAsAccountId?: string | undefined
): string | undefined => {
  const bearer = (auth.bearerToken ?? auth.syncToken ?? auth.adminKey ?? "").trim()
  if (bearer.length === 0) return undefined
  return bearer.toLowerCase().startsWith("bearer ") ? bearer : `Bearer ${bearer}`
}
export const buildConvexAuthHeader = buildCloudSyncAuthHeader

export interface CloudSyncWsClientLike {
  setAuth?(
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
  close(): Promise<void> | void
}
export type ConvexWsClientLike = CloudSyncWsClientLike

export type CloudSyncWebSocketFactory = (
  url: string,
  headers: Readonly<Record<string, string>>
) => EffuseWebSocketLike

export interface SandboxCloudSyncClientConfig {
  readonly baseUrl?: string | undefined
  readonly apiUrl?: string | undefined
  /** @deprecated Legacy alias for `baseUrl` */
  readonly convexUrl?: string | undefined
  readonly adminKey?: string | undefined
  readonly bearerToken?: string | undefined
  readonly syncToken?: string | undefined
  readonly issuer?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly webSocketFactory?: CloudSyncWebSocketFactory | undefined
  readonly createLiveClient?:
    | ((wsUrl: string, headers: Readonly<Record<string, string>>) => EffuseLiveClient)
    | undefined
  /** @deprecated Legacy test adapter hook */
  readonly createWsClient?:
    | ((address: string, options: Record<string, unknown>) => CloudSyncWsClientLike)
    | undefined
  readonly legacyHttpFallback?: boolean | undefined
  readonly timeoutMs?: number | undefined
  readonly maxRetries?: number | undefined
  readonly baseRetryDelayMs?: number | undefined
}
export type SandboxConvexClientConfig = SandboxCloudSyncClientConfig

export type StreamDeltaKind = "text_delta" | "thinking_delta"

export interface CloudSyncTurnEventDoc {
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
export type ConvexTurnEventDoc = CloudSyncTurnEventDoc

export interface CloudSyncStreamDeltaDoc {
  readonly _id?: string | undefined
  readonly accountId: string
  readonly conversationId: string
  readonly turnId: string
  readonly deltaSeq: number
  readonly kind: StreamDeltaKind
  readonly text: string
  readonly createdMs: number
}
export type ConvexStreamDeltaDoc = CloudSyncStreamDeltaDoc

export interface CloudSyncCompactStreamDeltasResult {
  readonly compactedDeltas: number
  readonly createdEvents: number
  readonly lastEventSeq: number
}
export type ConvexCompactStreamDeltasResult = CloudSyncCompactStreamDeltasResult

export interface CloudSyncTurnDoc {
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
export type ConvexTurnDoc = CloudSyncTurnDoc

export interface CloudSyncClaimTurnResult {
  readonly claimed: boolean
  readonly reason: string
  readonly attempt: number
  readonly turn: CloudSyncTurnDoc | null
}
export type ConvexClaimTurnResult = CloudSyncClaimTurnResult

export interface CloudSyncDesktopGrantDoc {
  readonly grantId: string
  readonly hostId: string
  readonly epoch: number
  readonly rights: ReadonlyArray<string>
  readonly workspaceRoots: ReadonlyArray<string>
  readonly issuedMs: number
  readonly expiresMs: number
  readonly revokedMs?: number | undefined
}
export type ConvexDesktopGrantDoc = CloudSyncDesktopGrantDoc

export interface CloudSyncDesktopHostSummary {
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
  readonly activeGrants: ReadonlyArray<CloudSyncDesktopGrantDoc>
}
export type ConvexDesktopHostSummary = CloudSyncDesktopHostSummary

export interface CloudSyncDesktopExecDoc {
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
  readonly stdoutStorageId?: string | null | undefined
  readonly stderr: string
  readonly truncated: boolean
  readonly durationMs?: number | null | undefined
  readonly refusalCode?: string | null | undefined
  readonly error?: string | null | undefined
  readonly createdMs: number
  readonly claimedMs?: number | null | undefined
  readonly completedMs?: number | null | undefined
}
export type ConvexDesktopExecDoc = CloudSyncDesktopExecDoc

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

export interface ParsedUploadDescriptor {
  readonly url: string
  readonly method: "PUT" | "POST"
  readonly headers: Readonly<Record<string, string>>
  readonly preallocatedStorageId?: string | undefined
}

export const parseUploadDescriptor = (
  raw: unknown,
  baseUrl: string,
  contentType: string
): ParsedUploadDescriptor | null => {
  const resolveUrl = (u: string): string =>
    u.startsWith("http://") || u.startsWith("https://")
      ? u
      : `${baseUrl}${u.startsWith("/") ? "" : "/"}${u}`

  if (typeof raw === "string" && raw.trim().length > 0) {
    const trimmed = raw.trim()
    const isPut =
      trimmed.includes("X-Amz-Signature=") || trimmed.includes("/_effuse/storage/upload/")
    return {
      url: resolveUrl(trimmed),
      method: isPut ? "PUT" : "POST",
      headers: { "content-type": contentType }
    }
  }

  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>
    const rawUrl = typeof rec["url"] === "string" ? rec["url"].trim() : ""
    if (rawUrl.length === 0) return null
    const method: "PUT" | "POST" = rec["method"] === "POST" ? "POST" : "PUT"
    const extraHeaders: Record<string, string> = { "content-type": contentType }
    if (typeof rec["headers"] === "object" && rec["headers"] !== null) {
      for (const [hk, hv] of Object.entries(rec["headers"] as Record<string, unknown>)) {
        if (typeof hv === "string") extraHeaders[hk] = hv
      }
    }
    const idCandidate = rec["storageId"] ?? rec["blobId"]
    const preallocatedStorageId =
      typeof idCandidate === "string" && idCandidate.trim().length > 0
        ? idCandidate.trim()
        : undefined
    return {
      url: resolveUrl(rawUrl),
      method,
      headers: extraHeaders,
      ...(preallocatedStorageId !== undefined ? { preallocatedStorageId } : {})
    }
  }

  return null
}
