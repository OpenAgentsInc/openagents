// Firm reason: 6 (Approved apps/web strict TypeScript standalone desktop-host-bridge module: relay-effuse-client, #15136).
import { randomUUID } from "node:crypto"
import { Data, Effect } from "effect"
import {
  createEffuseLiveClient,
  type EffuseWebSocketLike
} from "@openagentsinc/server-core/liveClient.ts"
import { desktopBridgeRuntime } from "./bridge-runtime.ts"
import { asObj, isObj, type UnknownRecord } from "./bridge-types.ts"
import {
  INLINE_PREVIEW_BYTES,
  MAX_OUTPUT_BYTES,
  sliceUtf8Bytes,
  utf8ByteLength
} from "./constants-and-env.ts"

export interface BoundedCommandResult {
  readonly status: "completed" | "timeout" | "failed"
  readonly exitCode: number | null
  readonly signal: string | null
  readonly stdout: string
  readonly stderr: string
  readonly truncated: boolean
  readonly durationMs: number
  readonly error?: string
}

export interface RunCommandResult {
  readonly status: string
  readonly exitCode?: number | null | undefined
  readonly signal?: string | null | undefined
  readonly stdout: string
  readonly stderr: string
  readonly truncated?: boolean | undefined
  readonly durationMs: number
  readonly error?: string | undefined
}

export type RunCommandFn = (
  command: string,
  cwd: string,
  timeoutMs: number,
  maxCaptureBytes?: number
) => Promise<RunCommandResult>

export interface UploadDesktopBlobOptions {
  readonly syncUrl?: string | undefined
  /** @deprecated Compatibility alias for `syncUrl` */
  readonly convexUrl?: string | undefined
  readonly generateUploadUrl: () => Promise<unknown>
  readonly payload: Buffer | string
  readonly contentType?: string | undefined
  readonly fetchImpl?: ((url: string, init?: RequestInit) => Promise<Response>) | undefined
}

export interface UploadDesktopBlobResult {
  readonly storageId: string
  readonly byteLength: number
}

export interface ExecResultInput {
  readonly status?: string | undefined
  readonly exitCode?: number | null | undefined
  readonly signal?: string | null | undefined
  readonly stdout?: string | undefined
  readonly stderr?: string | undefined
  readonly truncated?: boolean | undefined
  readonly durationMs?: number | undefined
  readonly error?: string | undefined
}

export interface PrepareCompleteExecPayloadOptions {
  readonly execId: string
  readonly result: ExecResultInput
  readonly syncUrl?: string | undefined
  /** @deprecated Compatibility alias for `syncUrl` */
  readonly convexUrl?: string | undefined
  readonly generateUploadUrl: () => Promise<unknown>
  readonly fetchImpl?: ((url: string, init?: RequestInit) => Promise<Response>) | undefined
}

export interface CompleteExecPayload extends UnknownRecord {
  readonly execId: string
  readonly status: "completed" | "timeout" | "failed"
  readonly exitCode: number | null
  readonly signal: string | null
  readonly stdout: string
  readonly stdoutStorageId?: string
  readonly stderr: string
  readonly truncated: boolean
  readonly durationMs: number
  readonly error?: string
}

export interface EffuseSyncAuthInfo {
  readonly token: string
  readonly expiresAtMs: number
  readonly syncUrl?: string | undefined
  /** @deprecated Compatibility alias for `syncUrl` */
  readonly convexUrl?: string | undefined
  readonly accountId?: string | undefined
  readonly sid?: string | undefined
}
export type ConvexSyncAuthInfo = EffuseSyncAuthInfo

export type EffuseUnsubscribeLike = (() => void) | { readonly unsubscribe: () => void }
export type ConvexUnsubscribeLike = EffuseUnsubscribeLike

export interface EffuseClientOptionsLike {
  readonly fetchImpl?: typeof fetch | undefined
  readonly webSocketFactory?:
    | ((url: string, headers: Readonly<Record<string, string>>) => EffuseWebSocketLike)
    | undefined
  readonly cookie?: string | undefined
}
export type ConvexClientOptionsLike = EffuseClientOptionsLike

export interface EffuseRelayClient<TFnRef = string> {
  setAuth(
    fetchToken: (args: { forceRefreshToken: boolean }) => Promise<string | null | undefined>,
    onChange?: (isAuthenticated: boolean) => void
  ): void
  mutation(fnRef: TFnRef, args: Record<string, unknown>): Promise<unknown>
  onUpdate(
    fnRef: TFnRef,
    args: Record<string, unknown>,
    callback: (items: Array<Record<string, unknown>>) => void,
    onError?: (err: Error) => void
  ): EffuseUnsubscribeLike
  close(): Promise<void>
}
export type ConvexRelayClient<TFnRef = string> = EffuseRelayClient<TFnRef>

export class DesktopBridgeError extends Data.TaggedError("DesktopBridgeError")<{
  readonly message: string
  readonly cause?: unknown
  readonly status?: number | undefined
}> {}

export const formatBridgeError = (err: unknown): string =>
  err instanceof Error ? err.message : String(err)

export const toBridgeError = (err: unknown): DesktopBridgeError =>
  err instanceof DesktopBridgeError
    ? err
    : new DesktopBridgeError({ message: formatBridgeError(err), cause: err })

const stripUndefinedArgs = (obj: Record<string, unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v
  }
  return out
}

const toEffuseWsUrl = (baseUrl: string): string => {
  const clean = baseUrl.trim().replace(/\/+$/, "")
  if (clean.startsWith("wss://") || clean.startsWith("ws://")) {
    return clean.endsWith("/_effuse/ws") ? clean : `${clean}/_effuse/ws`
  }
  if (clean.startsWith("https://")) {
    return `wss://${clean.slice("https://".length)}/_effuse/ws`
  }
  if (clean.startsWith("http://")) {
    return `ws://${clean.slice("http://".length)}/_effuse/ws`
  }
  return `wss://${clean}/_effuse/ws`
}

export const createDefaultEffuseRelayClient = <TFnRef = string>(
  syncUrl: string,
  options: EffuseClientOptionsLike = {}
): EffuseRelayClient<TFnRef> => {
  const fetchFn = options.fetchImpl ?? globalThis.fetch
  const cleanBase = syncUrl.trim().replace(/\/+$/, "")
  const wsUrl = toEffuseWsUrl(cleanBase)
  let tokenFetcher:
    | ((args: { forceRefreshToken: boolean }) => Promise<string | null | undefined>)
    | null = null
  let latestBearer = ""

  const wsFactory = (targetUrl: string): EffuseWebSocketLike => {
    const headers: Record<string, string> = {}
    if (latestBearer) headers["authorization"] = `Bearer ${latestBearer}`
    if (options.cookie) headers["cookie"] = options.cookie
    if (options.webSocketFactory) {
      return options.webSocketFactory(targetUrl, headers)
    }
    const WsCtor = globalThis.WebSocket as unknown as new (
      u: string,
      opts?: { readonly headers?: Readonly<Record<string, string>> }
    ) => EffuseWebSocketLike
    return Object.keys(headers).length > 0 ? new WsCtor(targetUrl, { headers }) : new WsCtor(targetUrl)
  }

  const liveClient = createEffuseLiveClient({
    resolveUrl: async () => {
      if (tokenFetcher) {
        const refreshed = await tokenFetcher({ forceRefreshToken: false })
        if (typeof refreshed === "string" && refreshed.trim().length > 0) {
          latestBearer = refreshed.trim()
        }
      }
      return wsUrl
    },
    webSocketFactory: wsFactory,
    reconnect: { initialDelayMs: 250, maxDelayMs: 10_000 },
    pingIntervalMs: 25_000
  })

  return {
    setAuth: (fetchToken, onChange) => {
      tokenFetcher = fetchToken
      void (async () => {
        try {
          const initial = await fetchToken({ forceRefreshToken: false })
          if (!initial || !initial.trim()) {
            onChange?.(false)
            return
          }
          latestBearer = initial.trim()
          await liveClient.connect()
          onChange?.(true)
        } catch {
          onChange?.(false)
        }
      })()
    },
    mutation: async (fnRef, args) => {
      if (tokenFetcher) {
        const fresh = await tokenFetcher({ forceRefreshToken: false })
        if (typeof fresh === "string" && fresh.trim().length > 0) {
          latestBearer = fresh.trim()
        }
      }
      const headers: Record<string, string> = {
        accept: "application/json",
        "content-type": "application/json",
        "Idempotency-Key": randomUUID(),
        ...(latestBearer ? { authorization: `Bearer ${latestBearer}` } : {}),
        ...(options.cookie ? { cookie: options.cookie } : {})
      }
      const res = await fetchFn(`${cleanBase}/api/sync/mutate`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          path: String(fnRef),
          args: stripUndefinedArgs(args)
        })
      })
      const rawText = await res.text()
      let parsed: Record<string, unknown> | null = null
      try {
        const decoded: unknown = JSON.parse(rawText)
        if (isObj(decoded)) parsed = decoded
      } catch {
        parsed = null
      }
      if (res.ok && parsed) {
        if (parsed["status"] === "success") return parsed["value"]
        if (parsed["status"] !== "error") {
          if ("data" in parsed) return parsed["data"]
          if ("value" in parsed) return parsed["value"]
          return parsed
        }
      }
      const errMsg =
        (parsed && typeof parsed["errorMessage"] === "string" && parsed["errorMessage"]) ||
        (parsed && typeof parsed["message"] === "string" && parsed["message"]) ||
        (parsed && typeof parsed["error"] === "string" && parsed["error"]) ||
        rawText.slice(0, 240) ||
        `Effuse mutation ${String(fnRef)} failed (HTTP ${res.status})`
      throw new DesktopBridgeError({ message: errMsg, status: res.status })
    },
    onUpdate: (fnRef, args, callback, onError) =>
      liveClient.watchQuery<Array<Record<string, unknown>>>(String(fnRef), stripUndefinedArgs(args), {
        onSnapshot: (snap) => {
          callback(Array.isArray(snap.data) ? snap.data : [])
        },
        onError: (err) => {
          onError?.(new Error(`${err.code}: ${err.message}`))
        }
      }),
    close: async () => {
      liveClient.close()
    }
  }
}

export const uploadDesktopBlobEffect = ({
  syncUrl,
  convexUrl,
  generateUploadUrl,
  payload,
  contentType = "text/plain; charset=utf-8",
  fetchImpl = fetch
}: UploadDesktopBlobOptions): Effect.Effect<UploadDesktopBlobResult, DesktopBridgeError> =>
  Effect.gen(function* () {
    const baseUrl = (syncUrl || convexUrl || "https://openagents.com").trim().replace(/\/+$/, "")
    const rawSpec = yield* Effect.tryPromise({
      try: () => generateUploadUrl(),
      catch: toBridgeError
    })

    let rawUploadUrl = ""
    let method: "PUT" | "POST" = "POST"
    const headers: Record<string, string> = { "content-type": contentType }
    let preallocatedStorageId: string | undefined

    if (typeof rawSpec === "string" && rawSpec.trim().length > 0) {
      rawUploadUrl = rawSpec.trim()
      if (
        rawUploadUrl.includes("X-Amz-Signature=") ||
        rawUploadUrl.includes("/_effuse/storage/upload/")
      ) {
        method = "PUT"
      }
    } else if (isObj(rawSpec) && typeof rawSpec["url"] === "string" && rawSpec["url"].trim()) {
      rawUploadUrl = rawSpec["url"].trim()
      method = rawSpec["method"] === "POST" ? "POST" : "PUT"
      if (isObj(rawSpec["headers"])) {
        for (const [hk, hv] of Object.entries(rawSpec["headers"])) {
          if (typeof hv === "string") headers[hk] = hv
        }
      }
      const idCandidate = rawSpec["storageId"] ?? rawSpec["blobId"]
      if (typeof idCandidate === "string" && idCandidate.trim().length > 0) {
        preallocatedStorageId = idCandidate.trim()
      }
    }

    if (!rawUploadUrl) {
      return yield* Effect.fail(
        new DesktopBridgeError({ message: "events:generateUploadUrl returned empty URL" })
      )
    }

    const uploadUrl =
      rawUploadUrl.startsWith("http://") || rawUploadUrl.startsWith("https://")
        ? rawUploadUrl
        : `${baseUrl}${rawUploadUrl.startsWith("/") ? "" : "/"}${rawUploadUrl}`

    const bytes = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), "utf8")
    const res = yield* Effect.tryPromise({
      try: () =>
        fetchImpl(uploadUrl, {
          method,
          headers,
          body: new Uint8Array(bytes)
        }),
      catch: toBridgeError
    })
    if (!res.ok) {
      return yield* Effect.fail(
        new DesktopBridgeError({ message: `Cloud storage upload failed (HTTP ${res.status})` })
      )
    }

    const rawBody = yield* Effect.tryPromise({
      try: () => res.text(),
      catch: toBridgeError
    })
    let responseStorageId: string | undefined
    if (rawBody.trim().length > 0) {
      try {
        const parsed: unknown = JSON.parse(rawBody)
        const bodyObj = asObj(parsed)
        const idField = bodyObj["storageId"] ?? bodyObj["blobId"]
        if (isObj(parsed) && typeof idField === "string" && idField.length > 0) {
          responseStorageId = idField
        }
      } catch {
        responseStorageId = undefined
      }
    }
    const finalStorageId = responseStorageId ?? preallocatedStorageId
    if (typeof finalStorageId !== "string" || finalStorageId.length === 0) {
      return yield* Effect.fail(
        new DesktopBridgeError({ message: "Cloud storage upload response missing storageId" })
      )
    }
    return { storageId: finalStorageId, byteLength: bytes.byteLength }
  })

export const uploadDesktopBlob = (
  options: UploadDesktopBlobOptions
): Promise<UploadDesktopBlobResult> =>
  desktopBridgeRuntime.runPromise(uploadDesktopBlobEffect(options))

export const uploadDesktopBlobToConvexEffect = uploadDesktopBlobEffect
export const uploadDesktopBlobToConvex = uploadDesktopBlob

export const prepareCompleteExecPayloadEffect = ({
  execId,
  result,
  syncUrl,
  convexUrl,
  generateUploadUrl,
  fetchImpl = fetch
}: PrepareCompleteExecPayloadOptions): Effect.Effect<CompleteExecPayload> =>
  Effect.gen(function* () {
    const rawStdout = String(result.stdout || "")
    const rawStderr = String(result.stderr || "")
    const stdoutBytes = utf8ByteLength(rawStdout)
    const stderrBytes = utf8ByteLength(rawStderr)

    let inlineStdout = rawStdout
    let inlineStderr = rawStderr
    let stdoutStorageId: string | undefined = undefined
    let truncated = Boolean(result.truncated)

    if (stdoutBytes > MAX_OUTPUT_BYTES || stderrBytes > MAX_OUTPUT_BYTES) {
      const uploadAsJson = stderrBytes > MAX_OUTPUT_BYTES
      const blobContent = uploadAsJson
        ? JSON.stringify({ stdout: rawStdout, stderr: rawStderr })
        : rawStdout
      const contentType = uploadAsJson
        ? "application/json; charset=utf-8"
        : "text/plain; charset=utf-8"

      const uploaded = yield* uploadDesktopBlobEffect({
        syncUrl: syncUrl ?? convexUrl,
        generateUploadUrl,
        payload: blobContent,
        contentType,
        fetchImpl
      }).pipe(
        Effect.matchEffect({
          onFailure: (err) =>
            Effect.logDebug(
              `[desktop-bridge] Cloud storage offload failed; truncating inline output: ${err.message}`
            ).pipe(Effect.as(null as UploadDesktopBlobResult | null)),
          onSuccess: (res) => Effect.succeed<UploadDesktopBlobResult | null>(res)
        })
      )

      if (uploaded) {
        stdoutStorageId = uploaded.storageId
        if (stdoutBytes > MAX_OUTPUT_BYTES) {
          const notice = `\n[desktop-host-bridge: ${stdoutBytes} bytes offloaded to cloud storage ${uploaded.storageId}]`
          inlineStdout = `${sliceUtf8Bytes(rawStdout, Math.max(512, INLINE_PREVIEW_BYTES - utf8ByteLength(notice)))}${notice}`
        }
        if (stderrBytes > MAX_OUTPUT_BYTES) {
          const notice = `\n[desktop-host-bridge: ${stderrBytes} bytes offloaded to cloud storage ${uploaded.storageId}]`
          inlineStderr = `${sliceUtf8Bytes(rawStderr, Math.max(512, INLINE_PREVIEW_BYTES - utf8ByteLength(notice)))}${notice}`
        }
      } else {
        if (stdoutBytes > MAX_OUTPUT_BYTES) {
          inlineStdout = sliceUtf8Bytes(rawStdout, MAX_OUTPUT_BYTES)
          truncated = true
        }
        if (stderrBytes > MAX_OUTPUT_BYTES) {
          inlineStderr = sliceUtf8Bytes(rawStderr, MAX_OUTPUT_BYTES)
          truncated = true
        }
      }
    }

    return {
      execId,
      status:
        result.status === "timeout"
          ? ("timeout" as const)
          : result.status === "failed"
            ? ("failed" as const)
            : ("completed" as const),
      exitCode: typeof result.exitCode === "number" ? result.exitCode : null,
      signal: typeof result.signal === "string" ? result.signal : null,
      stdout: inlineStdout,
      ...(stdoutStorageId ? { stdoutStorageId } : {}),
      stderr: inlineStderr,
      truncated,
      durationMs: typeof result.durationMs === "number" ? result.durationMs : 0,
      ...(result.error ? { error: String(result.error) } : {})
    }
  })

export const prepareCompleteExecPayload = (
  options: PrepareCompleteExecPayloadOptions
): Promise<CompleteExecPayload> =>
  desktopBridgeRuntime.runPromise(prepareCompleteExecPayloadEffect(options))
