import { WebSocketClient } from "@confect/js"
import { Context, Duration, Effect, Layer, Option, Stream } from "effect"
import refs from "../../confect/_generated/refs.ts"
import {
  DEFAULT_SYNC_JWT_ISSUER,
  SyncTokenService,
  type SyncTokenServiceApi
} from "./SyncTokenService.ts"

const DEFAULT_CONVEX_HTTP_TIMEOUT_MS = 15_000
const STATUS_CODE_UDF_FAILED = 560

export interface ConvexInvokeOptions {
  readonly actingAsAccountId?: string | undefined
}

export const buildConvexAdminAuthorizationHeader = (
  deployKey: string,
  actingAsAccountId?: string | undefined,
  issuer?: string | undefined
): string => {
  const cleanKey = deployKey.trim()
  const accountId = (actingAsAccountId ?? "").trim()
  if (accountId.length === 0) {
    return `Convex ${cleanKey}`
  }
  const cleanIssuer =
    (issuer ?? process.env["OA_SYNC_JWT_ISSUER"] ?? "").trim().replace(/\/+$/, "") ||
    DEFAULT_SYNC_JWT_ISSUER
  const identity = {
    subject: accountId,
    issuer: cleanIssuer,
    tokenIdentifier: `${cleanIssuer}|${accountId}`,
    sid: "",
    trust: "L1"
  }
  const encoded = Buffer.from(JSON.stringify(identity), "utf8").toString("base64")
  return `Convex ${cleanKey}:${encoded}`
}

export class ConvexAdminError {
  readonly _tag = "ConvexAdminError"
  readonly status: number
  readonly message: string
  readonly errorData: unknown
  constructor(message: string, status = 500, errorData?: unknown) {
    this.message = message
    this.status = status
    this.errorData = errorData
  }
}

export interface ConvexDesktopExecDoc {
  readonly accountId: string
  readonly hostId: string
  readonly execId: string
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
  readonly refusalCode?:
    | "forbidden"
    | "revoked"
    | "expired"
    | "stale_epoch"
    | "missing_right"
    | "outside_workspace"
    | "chats_read_disabled"
    | "offline"
    | "timeout"
    | "malformed"
    | "not_found"
    | "draining"
    | undefined
  readonly error?: string | undefined
  readonly createdMs: number
  readonly completedMs?: number | undefined
}

export interface ConvexAdminClientConfig {
  readonly convexUrl: string
  readonly deployKey: string
  readonly issuer?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
  readonly mintAccountToken?: ((accountId: string) => Effect.Effect<string | null>) | undefined
  readonly watchExecImpl?: (opts: {
    readonly accountId: string
    readonly execId: string
    readonly timeoutMs: number
  }) => Effect.Effect<ConvexDesktopExecDoc | null, ConvexAdminError>
}

export interface ConvexAdminClientApi {
  readonly url: string
  readonly query: <T = unknown>(
    path: string,
    args?: Record<string, unknown>,
    options?: ConvexInvokeOptions
  ) => Effect.Effect<T, ConvexAdminError>
  readonly mutation: <T = unknown>(
    path: string,
    args?: Record<string, unknown>,
    options?: ConvexInvokeOptions
  ) => Effect.Effect<T, ConvexAdminError>
  readonly action: <T = unknown>(
    path: string,
    args?: Record<string, unknown>,
    options?: ConvexInvokeOptions
  ) => Effect.Effect<T, ConvexAdminError>
  readonly watchDesktopExec: (opts: {
    readonly accountId: string
    readonly execId: string
    readonly timeoutMs: number
  }) => Effect.Effect<ConvexDesktopExecDoc | null, ConvexAdminError>
}

export interface ResolvedConvexAdminEnv {
  readonly convexUrl: string
  readonly deployKey: string
}

export const resolveConvexAdminEnv = (): ResolvedConvexAdminEnv | null => {
  const convexUrl = (
    process.env["CONVEX_URL"] ??
    process.env["OA_CONVEX_URL"] ??
    ""
  )
    .trim()
    .replace(/\/+$/, "")
  const deployKey = (
    process.env["CONVEX_DEPLOY_KEY"] ??
    process.env["OA_CONVEX_DEPLOY_KEY"] ??
    ""
  ).trim()
  if (
    convexUrl.length === 0 ||
    deployKey.length === 0 ||
    !/^https?:\/\//i.test(convexUrl)
  ) {
    return null
  }
  return { convexUrl, deployKey }
}

const stripUndefined = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(stripUndefined)
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefined(v)
      }
    }
    return out
  }
  return value
}

const isTerminalExecStatus = (
  status: ConvexDesktopExecDoc["status"]
): boolean =>
  status === "completed" ||
  status === "failed" ||
  status === "refused" ||
  status === "timeout"

const sleepMs = (ms: number): Effect.Effect<void> =>
  Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, ms)))

export const makeSyncTokenMinter = (
  syncTokens: Pick<SyncTokenServiceApi, "mintSyncToken" | "ephemeral">
): ((accountId: string) => Effect.Effect<string | null>) => {
  return (accountId: string) => {
    // Only mint server-side WS tokens when a real signing key is configured (not ephemeral)
    // and accountId satisfies RequireAccount's `acct_` prefix contract.
    if (syncTokens.ephemeral || !accountId.startsWith("acct_")) {
      return Effect.succeed(null)
    }
    return syncTokens
      .mintSyncToken(
        {
          accountId,
          authMethod: "bearer",
          label: "server-admin-watch"
        },
        { ttlSeconds: 180 }
      )
      .pipe(
        Effect.map((minted) => minted.token),
        Effect.orElseSucceed(() => null)
      )
  }
}

export class ConvexAdminClient extends Context.Service<
  ConvexAdminClient,
  ConvexAdminClientApi
>()("openagents/ConvexAdminClient") {
  static readonly make = (config: ConvexAdminClientConfig): ConvexAdminClientApi => {
    const baseUrl = config.convexUrl.trim().replace(/\/+$/, "")
    const deployKey = config.deployKey.trim()
    const issuer = config.issuer
    const fetchFn = config.fetchImpl ?? globalThis.fetch
    const requestTimeoutMs =
      config.timeoutMs !== undefined &&
      Number.isFinite(config.timeoutMs) &&
      config.timeoutMs > 0
        ? Math.floor(config.timeoutMs)
        : DEFAULT_CONVEX_HTTP_TIMEOUT_MS

    const invoke = <T>(
      endpoint: "query" | "mutation" | "action",
      path: string,
      args?: Record<string, unknown>,
      options?: ConvexInvokeOptions
    ): Effect.Effect<T, ConvexAdminError> =>
      Effect.tryPromise({
        try: async () => {
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), requestTimeoutMs)
          try {
            const cleanedArgs = stripUndefined(args ?? {}) as Record<string, unknown>
            const authorization = buildConvexAdminAuthorizationHeader(
              deployKey,
              options?.actingAsAccountId,
              issuer
            )
            const res = await fetchFn(`${baseUrl}/api/${endpoint}`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                accept: "application/json",
                authorization
              },
              body: JSON.stringify({
                path,
                args: cleanedArgs,
                format: "json"
              }),
              signal: controller.signal
            })

            if (!res.ok && res.status !== STATUS_CODE_UDF_FAILED) {
              const text = await res.text().catch(() => "")
              throw new ConvexAdminError(
                `Convex ${endpoint} ${path} failed (${res.status}): ${text.slice(0, 300)}`,
                res.status >= 400 ? res.status : 502
              )
            }

            const payload = (await res.json()) as {
              readonly status?: string
              readonly value?: unknown
              readonly errorMessage?: string
              readonly errorData?: unknown
            }

            if (payload.status === "success") {
              return payload.value as T
            }

            if (payload.status === "error") {
              throw new ConvexAdminError(
                payload.errorMessage || `Convex ${endpoint} ${path} failed`,
                500,
                payload.errorData
              )
            }

            throw new ConvexAdminError(
              `Unexpected Convex ${endpoint} ${path} response`,
              502,
              payload
            )
          } finally {
            clearTimeout(timer)
          }
        },
        catch: (err) =>
          err instanceof ConvexAdminError
            ? err
            : new ConvexAdminError(
              `Convex ${endpoint} ${path} transport error: ${err instanceof Error ? err.message : String(err)}`,
              502
            )
      })

    const query: ConvexAdminClientApi["query"] = (path, args, options) =>
      invoke("query", path, args, options)

    const mutation: ConvexAdminClientApi["mutation"] = (path, args, options) =>
      invoke("mutation", path, args, options)

    const action: ConvexAdminClientApi["action"] = (path, args, options) =>
      invoke("action", path, args, options)

    const watchDesktopExecViaWebSocket = (opts: {
      readonly accountId: string
      readonly execId: string
      readonly timeoutMs: number
      readonly jwt: string
    }): Effect.Effect<ConvexDesktopExecDoc | null, ConvexAdminError> =>
      Effect.scoped(
        Effect.gen(function*() {
          const ws = yield* WebSocketClient.WebSocketClient
          yield* ws.setAuth(() => Effect.succeed(opts.jwt))
          const terminalOpt = yield* ws
            .reactiveQuery(refs.public.desktop.watchExec, { execId: opts.execId })
            .pipe(
              Stream.filter(
                (doc): doc is NonNullable<typeof doc> =>
                  doc !== null && isTerminalExecStatus(doc.status)
              ),
              Stream.runHead,
              Effect.mapError(
                (err) =>
                  new ConvexAdminError(
                    `Convex reactive watchExec failed: ${String(err)}`,
                    502
                  )
              ),
              Effect.timeoutOption(Duration.millis(Math.max(100, opts.timeoutMs)))
            )

          if (Option.isNone(terminalOpt) || Option.isNone(terminalOpt.value)) {
            return null
          }
          const doc = terminalOpt.value.value
          return {
            accountId: doc.accountId,
            hostId: doc.hostId,
            execId: doc.execId,
            grantId: doc.grantId,
            epoch: doc.epoch,
            status: doc.status,
            command: doc.command,
            cwd: doc.cwd,
            timeoutMs: doc.timeoutMs,
            exitCode: doc.exitCode,
            signal: doc.signal,
            stdout: doc.stdout,
            ...(doc.stdoutStorageId !== undefined ? { stdoutStorageId: doc.stdoutStorageId } : {}),
            stderr: doc.stderr,
            truncated: doc.truncated,
            ...(doc.durationMs !== undefined ? { durationMs: doc.durationMs } : {}),
            ...(doc.refusalCode !== undefined ? { refusalCode: doc.refusalCode } : {}),
            ...(doc.error !== undefined ? { error: doc.error } : {}),
            createdMs: doc.createdMs,
            ...(doc.completedMs !== undefined ? { completedMs: doc.completedMs } : {})
          }
        }).pipe(
          Effect.provide(
            WebSocketClient.layer(baseUrl, { skipConvexDeploymentUrlCheck: true })
          )
        )
      )

    const watchDesktopExecHttpFallback = (opts: {
      readonly accountId: string
      readonly execId: string
      readonly timeoutMs: number
    }): Effect.Effect<ConvexDesktopExecDoc | null, ConvexAdminError> =>
      Effect.gen(function*() {
        const deadline = Date.now() + Math.max(0, opts.timeoutMs)
        let delayMs = 75
        while (true) {
          const doc = yield* query<ConvexDesktopExecDoc | null>(
            "snapshots:getDesktopExecInternal",
            { accountId: opts.accountId, execId: opts.execId }
          )
          if (doc !== null && isTerminalExecStatus(doc.status)) {
            return doc
          }
          const remaining = deadline - Date.now()
          if (remaining <= 0) {
            return null
          }
          yield* sleepMs(Math.min(delayMs, remaining))
          delayMs = Math.min(250, Math.floor(delayMs * 1.35))
        }
      })

    const hydrateExecDocStdout = (
      doc: ConvexDesktopExecDoc | null
    ): Effect.Effect<ConvexDesktopExecDoc | null> => {
      if (doc === null || !doc.stdoutStorageId) {
        return Effect.succeed(doc)
      }
      const storageId = doc.stdoutStorageId
      return query<string | null>(
        "events:getBlobUrl",
        { storageId },
        { actingAsAccountId: doc.accountId }
      ).pipe(
        Effect.flatMap((url) => {
          if (typeof url !== "string" || url.length === 0) {
            return Effect.succeed(doc)
          }
          const resolvedUrl =
            url.startsWith("http://") || url.startsWith("https://")
              ? url
              : `${baseUrl}${url.startsWith("/") ? "" : "/"}${url}`
          return Effect.tryPromise({
            try: async () => {
              const controller = new AbortController()
              const timer = setTimeout(() => controller.abort(), Math.max(requestTimeoutMs, 15_000))
              try {
                const res = await fetchFn(resolvedUrl, { method: "GET", signal: controller.signal })
                if (!res.ok) return doc
                const decoded = await res.text()
                try {
                  const parsed = JSON.parse(decoded) as { stdout?: unknown; stderr?: unknown }
                  if (typeof parsed.stdout === "string" || typeof parsed.stderr === "string") {
                    return {
                      ...doc,
                      stdout: typeof parsed.stdout === "string" ? parsed.stdout : doc.stdout,
                      stderr: typeof parsed.stderr === "string" ? parsed.stderr : doc.stderr
                    }
                  }
                } catch {
                  // plain text stdout blob
                }
                return { ...doc, stdout: decoded }
              } finally {
                clearTimeout(timer)
              }
            },
            catch: () => doc
          }).pipe(Effect.catch(() => Effect.succeed(doc)))
        }),
        Effect.catch(() => Effect.succeed(doc))
      )
    }

    const watchDesktopExec: ConvexAdminClientApi["watchDesktopExec"] = (opts) => {
      if (config.watchExecImpl !== undefined) {
        return config.watchExecImpl(opts).pipe(Effect.flatMap(hydrateExecDocStdout))
      }
      return Effect.gen(function*() {
        if (
          config.mintAccountToken !== undefined &&
          typeof globalThis.WebSocket === "function"
        ) {
          const jwt = yield* config.mintAccountToken(opts.accountId)
          if (jwt !== null && jwt.length > 0) {
            const wsRes = yield* watchDesktopExecViaWebSocket({
              ...opts,
              jwt
            }).pipe(Effect.result)
            if (wsRes._tag === "Success") {
              return yield* hydrateExecDocStdout(wsRes.success)
            }
          }
        }
        const doc = yield* watchDesktopExecHttpFallback(opts)
        return yield* hydrateExecDocStdout(doc)
      })
    }

    return ConvexAdminClient.of({
      url: baseUrl,
      query,
      mutation,
      action,
      watchDesktopExec
    })
  }

  static readonly layer = (config: ConvexAdminClientConfig): Layer.Layer<ConvexAdminClient> =>
    Layer.sync(ConvexAdminClient, () => ConvexAdminClient.make(config))

  static readonly layerWithSyncToken = (
    config: Omit<ConvexAdminClientConfig, "mintAccountToken">
  ): Layer.Layer<ConvexAdminClient> =>
    Layer.effect(
      ConvexAdminClient,
      Effect.gen(function*() {
        const syncTokensOpt = yield* Effect.serviceOption(SyncTokenService)
        const mintAccountToken =
          syncTokensOpt._tag === "Some"
            ? makeSyncTokenMinter(syncTokensOpt.value)
            : undefined
        const issuer =
          config.issuer ?? (syncTokensOpt._tag === "Some" ? syncTokensOpt.value.issuer : undefined)
        return ConvexAdminClient.make({
          ...config,
          ...(issuer !== undefined ? { issuer } : {}),
          ...(mintAccountToken !== undefined ? { mintAccountToken } : {})
        })
      })
    )
}
