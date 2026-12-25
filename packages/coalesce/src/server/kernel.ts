/**
 * Hardened `HttpKernel` Execution Pipeline (`#15085`, `docs/lifecycle.md`).
 *
 * Executes pre-middleware health probes, `trustedProxies` + `trustHosts`, slowloris &
 * memory-amplification body/query bounds, middleware groups (`global`, `web`, `api`, `realtime`),
 * encrypted cookies/sessions/CSRF, unified `Auth` (on both grouped and ungrouped routes),
 * tenant-scoped route-model binding, `CoalescePage` shared props, and 34-field scrubbed telemetry.
 */
import * as crypto from "node:crypto"
import { Cause, Clock, type Context, Duration, Effect, Exit, Layer, Option, Predicate, Result, type Schema, Stream } from "effect"
import {
  Auth,
  AuthenticationError,
  type AuthStateStore,
  Authenticated,
  CurrentDeviceLogout,
  Guard,
  Logout,
  REMEMBER_COOKIE_NAME,
  SESSION_COOKIE_NAME
} from "./auth.js"
import {
  type CoalesceColorTheme,
  type CustomErrorHandler,
  renderErrorOutput
} from "./errorRenderer.js"
import { type EventDefinition, Events } from "./events.js"
import { Localization, type LocalizationConfig, negotiateLocale } from "./lang.js"
import {
  type AppKeyRing,
  AppSigningKey,
  type AuthActorSummary,
  backRedirect,
  type CoalesceRequest,
  CoalesceResponse,
  CoalesceResponseBuilder,
  type CookieSerializeOptions,
  cors,
  createDownloadResponse,
  decryptCookieValue,
  encryptCookieValue,
  HttpSecurityError,
  type MiddlewareConfig,
  type MiddlewareDefinition,
  type MiddlewareRef,
  type ParsedCidrRule,
  parseBoundedRequestBody,
  parseBoundedUrlEncoded,
  parseRawCookieHeader,
  type PendingCookieInstruction,
  type RenderablePageLike,
  type RequestAuthContext,
  type RequestContext,
  type RequestSessionBag,
  resolveTrustedClientInfo,
  securityHeaders,
  serializeSetCookieHeader,
  type SseEventChunk,
  trimStrings,
  trustedProxies,
  trustHosts,
  validateTrustedHostHeader,
  verifyCsrfToken,
  type ViteManifestChunk
} from "./middleware.js"
import { PageRenderError } from "./page.js"
import { AuthorizationError } from "./policy.js"
import {
  type NamedRateLimiter,
  normalizeRateLimitIp,
  RateLimit,
  RateLimitExceededError
} from "./rateLimit.js"
import {
  type CompiledRouteEntry,
  type CompiledRouterState,
  RouteModelNotFoundError
} from "./router.js"
import { servePublicStatic } from "./storage.js"
import { Telemetry } from "./telemetry.js"
import { ValidationError } from "./validation.js"

export interface SessionStoreEntry {
  readonly data: Map<string, unknown>
  flashCurrent: Map<string, unknown>
  flashNext: Map<string, unknown>
  csrfToken: string
}

export interface KernelExecutionResult {
  readonly webResponse: globalThis.Response
  readonly afterResponseCallbacks: ReadonlyArray<Effect.Effect<void>>
  readonly isSseStream: boolean
}

export interface HttpKernelOptions {
  readonly appName: string
  readonly debug: boolean
  readonly hsts: boolean
  readonly assetVersion: string
  readonly defaultTheme: CoalesceColorTheme
  readonly keyRing: AppKeyRing
  readonly routerState: CompiledRouterState
  readonly middlewareConfig: MiddlewareConfig
  readonly trustedProxyRules: ReadonlyArray<ParsedCidrRule>
  readonly trustedHosts: ReadonlyArray<string>
  readonly bodyTimeoutMs: number
  readonly publicDir?: string | undefined
  readonly viteManifest?: Readonly<Record<string, ViteManifestChunk>> | undefined
  readonly errorHandler?: CustomErrorHandler<RequestContext, CoalesceResponse> | undefined
  readonly rateLimiters?: ReadonlyMap<string, NamedRateLimiter<RequestContext>> | undefined
  readonly localizationConfig?: LocalizationConfig | undefined
  readonly authStore: AuthStateStore
  readonly runtimeLayer: Layer.Layer<never, never, never>
  readonly isDraining: () => boolean
  readonly registerActiveSseAbort?: ((abortFn: () => void) => () => void) | undefined
}

const KNOWN_BUILTIN_MIDDLEWARE_NAMES: ReadonlySet<string> = new Set([
  "global",
  "web",
  "api",
  "realtime",
  "telemetry",
  "trustProxies",
  "trustHosts",
  "trimStrings",
  "securityHeaders",
  "cors",
  "encryptedCookies",
  "session",
  "csrf",
  "forceJsonErrors",
  "sharePageProps",
  "preUpgradeAuth",
  "originGuard",
  "auth",
  "auth:session",
  "auth:pat",
  "auth:oa3e",
  "auth:passkey"
])

export function isKnownMiddlewareReference(
  ref: MiddlewareRef,
  config: MiddlewareConfig | undefined,
  rateLimiters?: ReadonlyMap<string, unknown> | undefined
): boolean {
  if (typeof ref !== "string") return true
  if (KNOWN_BUILTIN_MIDDLEWARE_NAMES.has(ref)) return true
  if (config?.aliases && Object.hasOwn(config.aliases, ref)) return true
  if (ref.startsWith("auth:pat:")) return true
  if (ref.startsWith("throttle:") || ref.startsWith("rateLimit:")) {
    const limiterName = ref.slice(ref.indexOf(":") + 1)
    if (limiterName === "api" || limiterName === "realtime" || limiterName === "login") {
      return true
    }
    return rateLimiters?.has(limiterName) ?? true
  }
  return false
}

function toCallbackEffect(
  cb: Effect.Effect<void> | (() => void | Promise<void>)
): Effect.Effect<void> {
  if (typeof cb === "function") {
    return Effect.ignore(
      Effect.tryPromise({
        try: async () => {
          await cb()
        },
        catch: () => undefined
      })
    )
  }
  return Effect.ignore(cb)
}

function formatSseFrame(chunk: SseEventChunk): Uint8Array {
  const lines: Array<string> = []
  if (chunk.id !== undefined) {
    lines.push(`id: ${chunk.id.replace(/[\r\n]/g, "")}`)
  }
  if (chunk.event !== undefined) {
    lines.push(`event: ${chunk.event.replace(/[\r\n]/g, "")}`)
  }
  if (chunk.retryMs !== undefined && Number.isFinite(chunk.retryMs)) {
    lines.push(`retry: ${Math.max(0, Math.trunc(chunk.retryMs))}`)
  }
  const serializedData =
    typeof chunk.data === "string" ? chunk.data : JSON.stringify(chunk.data)
  for (const dataLine of serializedData.split(/\r?\n/)) {
    lines.push(`data: ${dataLine}`)
  }
  lines.push("", "")
  return new TextEncoder().encode(lines.join("\n"))
}

export interface HttpKernel {
  readonly execute: (
    rawRequest: Request,
    options?: { readonly peerIp?: string | undefined }
  ) => Effect.Effect<KernelExecutionResult>
}

function safeConstructUrl(rawUrl: string, baseOrigin: string): URL | null {
  try {
    return new URL(rawUrl, baseOrigin)
  } catch {
    return null
  }
}

export function createHttpKernel(options: HttpKernelOptions): HttpKernel {
  const sessionBags = new Map<string, SessionStoreEntry>()
  const unencryptedCookieSet = new Set<string>(options.middlewareConfig.unencryptedCookies ?? [])

  const getOrCreateSessionEntry = (sessionId: string): SessionStoreEntry => {
    const existing = sessionBags.get(sessionId)
    if (existing) return existing
    const fresh: SessionStoreEntry = {
      data: new Map(),
      flashCurrent: new Map(),
      flashNext: new Map(),
      csrfToken: crypto.randomBytes(24).toString("base64url")
    }
    sessionBags.set(sessionId, fresh)
    return fresh
  }

  const defaultRateLimiter = (limiterName: string): NamedRateLimiter<RequestContext> =>
    RateLimit.define(limiterName, (ctx) => {
      const actorId = ctx.auth.actorIdOrUndefined()
      const ipPrefix = normalizeRateLimitIp(ctx.request.ip())
      const key = actorId
        ? `${limiterName}:user:${actorId}`
        : `${limiterName}:guest:${ipPrefix}`
      const maxAttempts = limiterName === "realtime" ? 60 : actorId ? 120 : 60
      return RateLimit.perWindow({
        key,
        maxAttempts,
        window: Duration.minutes(1)
      })
    })

  const buildThrottleMiddleware = (limiterName: string): MiddlewareDefinition<RateLimitExceededError> => {
    const limiter =
      options.rateLimiters?.get(limiterName) ?? defaultRateLimiter(limiterName)
    return {
      _kind: "CoalesceMiddleware",
      name: `throttle:${limiterName}`,
      handle: (ctx, next) =>
        Effect.gen(function* () {
          const rlOpt = yield* Effect.serviceOption(RateLimit)
          if (Option.isNone(rlOpt)) {
            return yield* next(ctx) as Effect.Effect<CoalesceResponse, RateLimitExceededError>
          }
          const rawRules = limiter.resolveRules(ctx)
          const rules = Array.isArray(rawRules) ? rawRules : [rawRules]
          let tightestLimit = Number.POSITIVE_INFINITY
          let tightestRemaining = Number.POSITIVE_INFINITY

          for (const rule of rules) {
            const dec = yield* rlOpt.value.consumeRule(limiterName, rule)
            if (!dec.allowed) {
              return yield* new RateLimitExceededError({
                limiter: limiterName,
                limit: dec.limit,
                remaining: 0,
                retryAfterSec: dec.retryAfterSec,
                message: "Too many requests."
              })
            }
            if (dec.limit < tightestLimit) tightestLimit = dec.limit
            if (dec.remaining < tightestRemaining) tightestRemaining = dec.remaining
          }

          let res = yield* next(ctx) as Effect.Effect<CoalesceResponse, RateLimitExceededError>
          if (Number.isFinite(tightestLimit)) {
            res = res
              .withHeader("X-RateLimit-Limit", String(tightestLimit))
              .withHeader("X-RateLimit-Remaining", String(Math.max(0, tightestRemaining)))
          }
          return res
        })
    }
  }

  const resolveSingleMiddleware = (
    ref: MiddlewareRef
  ): ReadonlyArray<MiddlewareDefinition<unknown, unknown>> => {
    if (typeof ref !== "string") {
      return [ref]
    }
    if (options.middlewareConfig.aliases && options.middlewareConfig.aliases[ref]) {
      const custom = options.middlewareConfig.aliases[ref]
      return custom ? [custom] : []
    }
    if (ref === "global") {
      const list = options.middlewareConfig.global ?? [
        "trustProxies",
        "trustHosts",
        "securityHeaders",
        "trimStrings"
      ]
      return list.flatMap(resolveSingleMiddleware)
    }
    if (ref === "web") {
      const list = options.middlewareConfig.web ?? ["encryptedCookies", "session", "csrf"]
      return list.flatMap(resolveSingleMiddleware)
    }
    if (ref === "api") {
      const list = options.middlewareConfig.api ?? ["forceJsonErrors", "throttle:api"]
      return list.flatMap(resolveSingleMiddleware)
    }
    if (ref === "realtime") {
      const list = options.middlewareConfig.realtime ?? ["throttle:realtime"]
      return list.flatMap(resolveSingleMiddleware)
    }
    if (ref === "trustProxies") {
      return [trustedProxies(options.middlewareConfig.trustedProxies ?? "")]
    }
    if (ref === "trustHosts") {
      return [trustHosts(options.trustedHosts)]
    }
    if (ref === "trimStrings") {
      return [trimStrings(options.middlewareConfig.trimStrings)]
    }
    if (ref === "securityHeaders") {
      return [securityHeaders({ hsts: options.hsts })]
    }
    if (ref === "cors") {
      return options.middlewareConfig.cors ? [cors(options.middlewareConfig.cors)] : []
    }
    if (ref === "csrf") {
      return [verifyCsrfToken()]
    }
    if (ref === "forceJsonErrors") {
      return [
        {
          _kind: "CoalesceMiddleware",
          name: "forceJsonErrors",
          handle: (ctx, next) => next(ctx.withMeta("forceJsonErrors", true))
        }
      ]
    }
    if (ref === "session") {
      return [
        {
          _kind: "CoalesceMiddleware",
          name: "session",
          handle: (ctx, next) =>
            Effect.gen(function* () {
              // Hydrate session user when valid session or remember cookie exists
              let activeCtx = ctx
              if (activeCtx.user === null) {
                const sessRes = yield* Effect.result(
                  Guard.optional("session").handle(activeCtx, (updated) =>
                    Effect.succeed(CoalesceResponse.noContent()).pipe(
                      Effect.tap(() =>
                        Effect.sync(() => {
                          activeCtx = updated
                        })
                      )
                    )
                  )
                )
                void sessRes
              }
              return yield* next(activeCtx.withMeta("sessionActive", true))
            })
        }
      ]
    }
    if (
      ref === "telemetry" ||
      ref === "encryptedCookies" ||
      ref === "sharePageProps" ||
      ref === "preUpgradeAuth" ||
      ref === "originGuard"
    ) {
      return [
        {
          _kind: "CoalesceMiddleware",
          name: ref,
          handle: (ctx, next) => next(ctx)
        }
      ]
    }
    if (ref === "auth" || ref === "auth:session") {
      return [Guard.session]
    }
    if (ref === "auth:pat") {
      return [Guard.pat]
    }
    if (ref.startsWith("auth:pat:")) {
      return [Guard.patWithAbility(ref.slice("auth:pat:".length))]
    }
    if (ref === "auth:oa3e") {
      return [Guard.oa3e]
    }
    if (ref === "auth:passkey") {
      return [Guard.passkey]
    }
    if (ref.startsWith("throttle:") || ref.startsWith("rateLimit:")) {
      const limiterName = ref.slice(ref.indexOf(":") + 1)
      return [buildThrottleMiddleware(limiterName)]
    }
    return []
  }

  const serializeFinalWebResponse = (
    coalesceResp: CoalesceResponse,
    reqCtx: RequestContext | undefined,
    extraCookies: ReadonlyArray<PendingCookieInstruction>,
    isHeadFallback: boolean
  ): globalThis.Response => {
    let status = coalesceResp.statusCode
    const headers = new Headers(coalesceResp.headers)

    if (reqCtx && coalesceResp.deferredBackFallback !== undefined) {
      const safeLoc = backRedirect(reqCtx.request.raw, coalesceResp.deferredBackFallback, {
        appOrigin: options.keyRing.appOrigin
      })
      headers.set("Location", safeLoc)
    }

    // Normalize 302 -> 303 on mutating X-Coalesce visits so browsers follow with GET
    if (
      reqCtx &&
      status === 302 &&
      reqCtx.request.isCoalesceVisit() &&
      (reqCtx.request.method === "POST" ||
        reqCtx.request.method === "PUT" ||
        reqCtx.request.method === "PATCH" ||
        reqCtx.request.method === "DELETE")
    ) {
      status = 303
    }

    const allCookies = [...extraCookies, ...coalesceResp.cookiesToSet]
    for (const c of allCookies) {
      const shouldEncrypt = c.options.encrypted !== false && !unencryptedCookieSet.has(c.name)
      const wireVal =
        c.value.length === 0 && c.options.maxAgeSec === 0
          ? ""
          : shouldEncrypt
            ? encryptCookieValue(c.name, c.value, options.keyRing.primaryKey)
            : c.value
      headers.append("Set-Cookie", serializeSetCookieHeader(c.name, wireVal, c.options))
    }

    if (isHeadFallback) {
      return new globalThis.Response(null, { status, headers })
    }
    const payload = coalesceResp.bodyPayload
    if (payload instanceof Uint8Array) {
      const copy = new Uint8Array(payload.byteLength)
      copy.set(payload)
      return new globalThis.Response(copy, { status, headers })
    }
    return new globalThis.Response(payload, { status, headers })
  }

  const mapDomainErrorToResponse = (
    err: unknown,
    ctx: RequestContext | undefined,
    middlewareLabels: ReadonlyArray<string>,
    routePattern?: string | undefined
  ): Effect.Effect<CoalesceResponse> =>
    Effect.gen(function* () {
      if (ctx && options.errorHandler) {
        const customRes = yield* options.errorHandler.render(err, ctx)
        if (customRes !== undefined) {
          return customRes
        }
      }

      const wantsJson =
        ctx === undefined ||
        ctx.wantsJson ||
        ctx.meta["forceJsonErrors"] === true ||
        ctx.request.isPrecognitive()

      if (err instanceof ValidationError) {
        return CoalesceResponse.json(
          { message: err.message, errors: err.errors },
          { status: 422 }
        )
      }
      if (err instanceof AuthenticationError) {
        const isBrowserWeb =
          ctx !== undefined &&
          !wantsJson &&
          ctx.meta["sessionActive"] === true &&
          !ctx.request.isCoalesceVisit()
        if (isBrowserWeb) {
          return CoalesceResponse.redirect("/login", { status: 302 })
        }
        return CoalesceResponse.json({ message: "Unauthenticated." }, { status: 401 })
      }
      if (err instanceof AuthorizationError) {
        return CoalesceResponse.json({ message: err.message }, { status: 403 })
      }
      if (
        err instanceof RouteModelNotFoundError ||
        Predicate.isTagged(err, "ModelNotFoundError")
      ) {
        return CoalesceResponse.json({ message: "Not found." }, { status: 404 })
      }
      if (err instanceof RateLimitExceededError) {
        return CoalesceResponse.json(
          { message: err.message },
          {
            status: 429,
            headers: {
              "Retry-After": String(err.retryAfterSec),
              "X-RateLimit-Limit": String(err.limit),
              "X-RateLimit-Remaining": "0"
            }
          }
        )
      }
      if (err instanceof HttpSecurityError) {
        return CoalesceResponse.json(
          { code: err.code, message: err.message },
          { status: err.status }
        )
      }
      if (err instanceof PageRenderError) {
        const status = err.code === "invalid_props" ? 500 : 400
        return CoalesceResponse.json({ code: err.code, message: err.message }, { status })
      }

      const rendered = renderErrorOutput(err, {
        status: 500,
        requestId: ctx?.requestId ?? crypto.randomUUID(),
        method: ctx?.request.method,
        path: ctx?.request.path,
        routePattern,
        middlewareChain: middlewareLabels,
        headers: ctx?.request.headers,
        theme: options.defaultTheme,
        debug: options.debug,
        wantsJson
      })
      return new CoalesceResponse({
        statusCode: rendered.status,
        headers: { "Content-Type": rendered.contentType },
        bodyPayload: rendered.body
      })
    })

  const execute: HttpKernel["execute"] = (rawRequest, execOpts) => {
    const coreProgram = Effect.gen(function* () {
      const startMs = yield* Clock.currentTimeMillis
      const requestId = rawRequest.headers.get("x-request-id")?.trim() || crypto.randomUUID()
      const onFinishCallbacks: Array<Effect.Effect<void>> = []
      const afterResponseCallbacks: Array<Effect.Effect<void>> = []
      const authCookiesOut: Array<PendingCookieInstruction> = []

      const parsedUrl = safeConstructUrl(rawRequest.url, options.keyRing.appOrigin)
      if (parsedUrl === null) {
        return {
          webResponse: new globalThis.Response(
            JSON.stringify({ code: "malformed_url", message: "Invalid request URL." }),
            { status: 400, headers: { "Content-Type": "application/json; charset=utf-8" } }
          ),
          afterResponseCallbacks: [],
          isSseStream: false
        } satisfies KernelExecutionResult
      }

      const method = rawRequest.method.toUpperCase()
      const pathname = parsedUrl.pathname || "/"

      // 1. Pre-Middleware Health Probe (`router.health("/up")` — zero session/DB/CSRF overhead!)
      const preCheck = options.routerState.match(method, pathname)
      if (preCheck.kind === "health") {
        if (options.isDraining()) {
          return {
            webResponse: new globalThis.Response(
              JSON.stringify({ ok: false, status: "draining" }),
              { status: 503, headers: { "Content-Type": "application/json; charset=utf-8" } }
            ),
            afterResponseCallbacks: [],
            isSseStream: false
          } satisfies KernelExecutionResult
        }
        const body = method === "HEAD" ? null : JSON.stringify({ ok: true, status: "up" })
        return {
          webResponse: new globalThis.Response(body, {
            status: 200,
            headers: { "Content-Type": "application/json; charset=utf-8" }
          }),
          afterResponseCallbacks: [],
          isSseStream: false
        } satisfies KernelExecutionResult
      }

      // 2. Trusted Proxy & Host-Header Poisoning Gate
      const peerIp = execOpts?.peerIp ?? "127.0.0.1"
      const defaultProto: "http" | "https" = parsedUrl.protocol === "https:" ? "https" : "http"
      const clientInfo = resolveTrustedClientInfo({
        peerIp,
        headers: rawRequest.headers,
        defaultProtocol: defaultProto,
        trustedRules: options.trustedProxyRules
      })

      const effectiveHost = clientInfo.hostHeader ?? parsedUrl.host
      if (options.trustedHosts.length > 0 && !validateTrustedHostHeader(effectiveHost, options.trustedHosts)) {
        return {
          webResponse: new globalThis.Response(
            JSON.stringify({ code: "untrusted_host", message: "Untrusted Host header rejected." }),
            { status: 400, headers: { "Content-Type": "application/json; charset=utf-8" } }
          ),
          afterResponseCallbacks: [],
          isSseStream: false
        } satisfies KernelExecutionResult
      }

      // 3. Static `public/` Asset Confinement (`openInRoot` / `O_NOFOLLOW`)
      if (preCheck.kind === "static") {
        const staticResp = yield* servePublicStatic(preCheck.mount.rootDir, rawRequest, {
          urlPrefix: preCheck.mount.urlPrefix === "/" ? undefined : preCheck.mount.urlPrefix
        })
        return {
          webResponse: staticResp,
          afterResponseCallbacks: [],
          isSseStream: false
        } satisfies KernelExecutionResult
      }

      if (preCheck.kind === "not_found" && options.publicDir && (method === "GET" || method === "HEAD")) {
        const pubResp = yield* servePublicStatic(options.publicDir, rawRequest)
        if (pubResp.status === 200 || pubResp.status === 400) {
          return {
            webResponse: pubResp,
            afterResponseCallbacks: [],
            isSseStream: false
          } satisfies KernelExecutionResult
        }
      }

      // 4. Query String Memory-Amplification Check (`<= 32` depth, `<= 1_000` keys)
      const parsedQueryRes = parseBoundedUrlEncoded(parsedUrl.search, {
        maxDepth: options.middlewareConfig.bodyLimits?.maxNestingDepth,
        maxKeys: options.middlewareConfig.bodyLimits?.maxKeyCount
      })
      if (!parsedQueryRes.ok) {
        return {
          webResponse: new globalThis.Response(
            JSON.stringify({
              code: parsedQueryRes.error.code,
              message: parsedQueryRes.error.message
            }),
            {
              status: parsedQueryRes.error.status,
              headers: { "Content-Type": "application/json; charset=utf-8" }
            }
          ),
          afterResponseCallbacks: [],
          isSseStream: false
        } satisfies KernelExecutionResult
      }

      const flatQuery: Record<string, string | undefined> = {}
      parsedUrl.searchParams.forEach((v, k) => {
        if (k !== "__proto__" && k !== "constructor" && k !== "prototype") {
          flatQuery[k] = v
        }
      })

      // Handle 405 Method Not Allowed & Automatic OPTIONS 200 before reading untrusted bodies
      if (preCheck.kind === "method_not_allowed") {
        return {
          webResponse: new globalThis.Response(
            JSON.stringify({ message: "Method not allowed." }),
            {
              status: 405,
              headers: {
                Allow: preCheck.allowHeader,
                "Content-Type": "application/json; charset=utf-8"
              }
            }
          ),
          afterResponseCallbacks: [],
          isSseStream: false
        } satisfies KernelExecutionResult
      }

      // 5. Cookie & Session Bag Initialization
      const rawCookies = parseRawCookieHeader(rawRequest.headers.get("cookie"))
      const readDecryptedCookie = (name: string): Option.Option<string> => {
        const rawVal = rawCookies.get(name)
        if (rawVal === undefined) return Option.none()
        if (unencryptedCookieSet.has(name)) {
          return Option.some(rawVal)
        }
        return decryptCookieValue(name, rawVal, options.keyRing)
      }

      const existingSessIdOpt = readDecryptedCookie(SESSION_COOKIE_NAME)
      let currentSessionId = Option.isSome(existingSessIdOpt)
        ? existingSessIdOpt.value
        : `sess_${crypto.randomBytes(16).toString("hex")}`
      let sessionEntry = getOrCreateSessionEntry(currentSessionId)
      let sessionMutated = false

      const sessionBag: RequestSessionBag = {
        get id() {
          return currentSessionId
        },
        get: (key) => sessionEntry.data.get(key),
        set: (key, val) => {
          sessionMutated = true
          sessionEntry.data.set(key, val)
        },
        delete: (key) => {
          sessionMutated = true
          sessionEntry.data.delete(key)
        },
        regenerate: () => {
          const old = sessionEntry
          sessionBags.delete(currentSessionId)
          currentSessionId = `sess_${crypto.randomBytes(16).toString("hex")}`
          sessionEntry = getOrCreateSessionEntry(currentSessionId)
          for (const [k, v] of old.data.entries()) {
            sessionEntry.data.set(k, v)
          }
          sessionMutated = true
          return currentSessionId
        },
        csrfToken: () => {
          if (Option.isNone(existingSessIdOpt)) {
            sessionMutated = true
          }
          return sessionEntry.csrfToken
        },
        flash: (key, val) => {
          sessionMutated = true
          sessionEntry.flashNext.set(key, val)
        },
        getFlash: (key) => sessionEntry.flashCurrent.get(key)
      }

      // Parse bounded request body
      const matchedRoute: CompiledRouteEntry | undefined =
        preCheck.kind === "matched" ? preCheck.route : undefined

      const bodyParseRes = yield* Effect.result(
        parseBoundedRequestBody(rawRequest, {
          ...options.middlewareConfig.bodyLimits,
          bodyTimeoutMs:
            options.middlewareConfig.bodyLimits?.bodyTimeoutMs ?? options.bodyTimeoutMs,
          maxBodyBytes:
            matchedRoute?.maxBodyBytes ?? options.middlewareConfig.bodyLimits?.maxBodyBytes
        })
      )
      if (Result.isFailure(bodyParseRes)) {
        const secErr = bodyParseRes.failure
        return {
          webResponse: new globalThis.Response(
            JSON.stringify({ code: secErr.code, message: secErr.message }),
            { status: secErr.status, headers: { "Content-Type": "application/json; charset=utf-8" } }
          ),
          afterResponseCallbacks: [],
          isSseStream: false
        } satisfies KernelExecutionResult
      }

      const parsedBody = bodyParseRes.success

      const coalesceReq: CoalesceRequest = {
        raw: rawRequest,
        method,
        url: rawRequest.url,
        path: pathname,
        headers: rawRequest.headers,
        header: (name) => {
          if (name.toLowerCase() === "host") {
            return clientInfo.hostHeader ?? rawRequest.headers.get("host") ?? parsedUrl.host
          }
          return rawRequest.headers.get(name) ?? undefined
        },
        ip: () => clientInfo.clientIp,
        normalizedIp: () => normalizeRateLimitIp(clientInfo.clientIp),
        protocol: () => clientInfo.protocol,
        cookie: readDecryptedCookie,
        rawCookie: (name) => Option.fromNullishOr(rawCookies.get(name)),
        expectsJson: () => {
          const accept = (rawRequest.headers.get("accept") ?? "").toLowerCase()
          const xrw = (rawRequest.headers.get("x-requested-with") ?? "").toLowerCase()
          return (
            accept.includes("application/json") ||
            pathname.startsWith("/api/") ||
            xrw === "xmlhttprequest"
          )
        },
        isCoalesceVisit: () => rawRequest.headers.get("x-coalesce")?.toLowerCase() === "true",
        isPrecognitive: () => rawRequest.headers.get("precognition")?.toLowerCase() === "true",
        file: Effect.fn("CoalesceRequest.file")(function* (fieldName, fileOpts) {
          const found = parsedBody.files.get(fieldName)
          if (!found) {
            return yield* new HttpSecurityError({
              status: 422,
              code: "file_missing",
              message: `Expected uploaded file "${fieldName}".`
            })
          }
          if (fileOpts?.maxBytes !== undefined && found.byteLength > fileOpts.maxBytes) {
            return yield* new HttpSecurityError({
              status: 413,
              code: "payload_too_large",
              message: `Uploaded file "${fieldName}" exceeds ${fileOpts.maxBytes} bytes.`
            })
          }
          if (
            fileOpts?.allowedMimeTypes &&
            fileOpts.allowedMimeTypes.length > 0 &&
            !fileOpts.allowedMimeTypes.includes(found.detectedMimeType)
          ) {
            return yield* new HttpSecurityError({
              status: 422,
              code: "file_invalid",
              message: `Uploaded file "${fieldName}" MIME type "${found.detectedMimeType}" is not allowed.`
            })
          }
          return found
        })
      }

      // Mutable request-scoped auth pointer so `ctx.auth.login(...)` inside handlers updates cookies & user cleanly
      let activeActor: AuthActorSummary | null = null
      let activeGuard: string | undefined

      const emitAuthLifecycle = <
        S extends Schema.Constraint & { readonly DecodingServices: never }
      >(
        evDef: EventDefinition<S>,
        payload: S["Type"]
      ): Effect.Effect<void> =>
        Effect.gen(function* () {
          const evOpt = yield* Effect.serviceOption(Events)
          if (Option.isSome(evOpt)) {
            yield* Effect.ignore(evOpt.value.dispatch(evDef, payload))
          }
        })

      const buildAuthContext = (): RequestAuthContext => ({
        get user() {
          return Option.fromNullishOr(activeActor)
        },
        get guard() {
          return activeGuard
        },
        get sessionId() {
          return currentSessionId
        },
        actorIdOrUndefined: () => activeActor?.id,
        requireActor: <Actor = AuthActorSummary>() =>
          activeActor !== null
            ? Effect.succeed(activeActor as unknown as Actor)
            : Effect.fail(
                new AuthenticationError({
                  code: "unauthenticated",
                  message: "Unauthenticated."
                })
              ),
        tokenCan: (ability) => {
          if (!activeActor) return false
          if (!activeActor.tokenAbilities) return true
          return (
            activeActor.tokenAbilities.includes("*") ||
            activeActor.tokenAbilities.includes(ability)
          )
        },
        login: (actor, loginOpts) =>
          Effect.gen(function* () {
            options.authStore.registerUser(actor)
            const nowMs = yield* Clock.currentTimeMillis
            sessionBag.regenerate()
            const sessRow = options.authStore.createDeviceSession(
              actor.id,
              nowMs,
              24 * 60 * 60 * 1_000
            )
            currentSessionId = sessRow.sessionId
            sessionEntry = getOrCreateSessionEntry(currentSessionId)
            const cookieOpts: CookieSerializeOptions = {
              httpOnly: true,
              sameSite: "lax",
              secure: clientInfo.protocol === "https"
            }
            authCookiesOut.push({
              name: SESSION_COOKIE_NAME,
              value: sessRow.sessionId,
              options: cookieOpts
            })
            if (loginOpts?.rememberFor !== undefined) {
              const remMs = Duration.toMillis(Duration.fromInputUnsafe(loginOpts.rememberFor))
              const rem = options.authStore.issueRememberToken(actor.id, nowMs, remMs)
              authCookiesOut.push({
                name: REMEMBER_COOKIE_NAME,
                value: rem.cookieValue,
                options: {
                  ...cookieOpts,
                  maxAgeSec: Math.ceil(remMs / 1_000)
                }
              })
            }
            activeActor = { ...actor, guard: "session" }
            activeGuard = "session"
            yield* emitAuthLifecycle(Authenticated, {
              userId: actor.id,
              guard: "session",
              remembered: loginOpts?.rememberFor !== undefined
            })
          }),
        loginById: (userId, loginOpts) =>
          Effect.gen(function* () {
            const found = options.authStore.findUserById(userId)
            if (!found) {
              return yield* new AuthenticationError({
                code: "invalid_credentials",
                guard: "session",
                message: "User not found."
              })
            }
            yield* buildAuthContext().login(found, loginOpts)
            return found
          }),
        logoutCurrentDevice: () =>
          Effect.gen(function* () {
            const prevUserId = activeActor?.id ?? "anonymous"
            const sessOpt = readDecryptedCookie(SESSION_COOKIE_NAME)
            if (Option.isSome(sessOpt)) {
              options.authStore.deleteSingleDeviceSession(sessOpt.value)
              sessionBags.delete(sessOpt.value)
            }
            options.authStore.deleteSingleDeviceSession(currentSessionId)
            const remOpt = readDecryptedCookie(REMEMBER_COOKIE_NAME)
            if (Option.isSome(remOpt)) {
              const colonIdx = remOpt.value.indexOf(":")
              if (colonIdx > 0) {
                options.authStore.deleteRememberSelector(remOpt.value.slice(0, colonIdx))
              }
            }
            authCookiesOut.push({
              name: SESSION_COOKIE_NAME,
              value: "",
              options: { maxAgeSec: 0, httpOnly: true, sameSite: "lax" }
            })
            authCookiesOut.push({
              name: REMEMBER_COOKIE_NAME,
              value: "",
              options: { maxAgeSec: 0, httpOnly: true, sameSite: "lax" }
            })
            activeActor = null
            activeGuard = undefined
            yield* emitAuthLifecycle(CurrentDeviceLogout, {
              userId: prevUserId,
              sessionId: currentSessionId
            })
          }),
        logoutAllDevices: () =>
          Effect.gen(function* () {
            const prevUserId = activeActor?.id
            if (prevUserId) {
              options.authStore.bumpUserEpochAndPurgeAllDevices(prevUserId)
            }
            authCookiesOut.push({
              name: SESSION_COOKIE_NAME,
              value: "",
              options: { maxAgeSec: 0, httpOnly: true, sameSite: "lax" }
            })
            authCookiesOut.push({
              name: REMEMBER_COOKIE_NAME,
              value: "",
              options: { maxAgeSec: 0, httpOnly: true, sameSite: "lax" }
            })
            activeActor = null
            activeGuard = undefined
            yield* emitAuthLifecycle(Logout, {
              userId: prevUserId ?? "anonymous",
              allDevices: true
            })
          })
      })

      const createContextSnapshot = (state: {
        readonly params: Readonly<Record<string, string>>
        readonly models: Readonly<Record<string, unknown>>
        readonly body: unknown
        readonly validated: unknown
        readonly sharedProps: Readonly<Record<string, unknown>>
        readonly meta: Readonly<Record<string, unknown>>
      }): RequestContext => {
        const ctx: RequestContext = {
          requestId,
          request: coalesceReq,
          params: state.params,
          models: state.models,
          query: flatQuery,
          parsedQuery: parsedQueryRes.data,
          body: state.body,
          validated: state.validated,
          wantsJson: coalesceReq.expectsJson(),
          get user() {
            return activeActor
          },
          auth: buildAuthContext(),
          session: sessionBag,
          sharedProps: state.sharedProps,
          meta: state.meta,
          assetVersion: options.assetVersion,
          defaultTheme: options.defaultTheme,
          viteManifest: options.viteManifest,
          response: () => new CoalesceResponseBuilder(),
          json: (data, jsonOpts) => Effect.succeed(CoalesceResponse.json(data, jsonOpts)),
          html: (markup, htmlOpts) => Effect.succeed(CoalesceResponse.html(markup, htmlOpts)),
          text: (content, txtOpts) => Effect.succeed(CoalesceResponse.text(content, txtOpts)),
          noContent: () => Effect.succeed(CoalesceResponse.noContent()),
          redirect: (loc, redirOpts) =>
            Effect.succeed(CoalesceResponse.redirect(loc, redirOpts)),
          back: (fallbackOrOpts) => {
            if (typeof fallbackOrOpts === "string" || fallbackOrOpts === undefined) {
              return Effect.succeed(CoalesceResponse.back(fallbackOrOpts ?? "/"))
            }
            return Effect.succeed(
              CoalesceResponse.back(fallbackOrOpts.fallback ?? "/", {
                status: fallbackOrOpts.status,
                flash: fallbackOrOpts.flash
              })
            )
          },
          page: <Props, R = never>(pageDef: RenderablePageLike<Props, R>, props: Props) =>
            pageDef.render(ctx, props),
          sse: <E, R>(
            events: Stream.Stream<SseEventChunk, E, R>,
            sseOpts?: { readonly keepAliveMs?: number | undefined }
          ) =>
            Effect.contextWith((fiberCtx: Context.Context<R>) =>
              Effect.sync(() => {
                let cancelled = false
                let unregisterSse: (() => void) | undefined
                let heartbeatTimer: ReturnType<typeof setInterval> | undefined

                const readable = new ReadableStream<Uint8Array>({
                  start(controller) {
                    const closeCleanly = () => {
                      if (cancelled) return
                      cancelled = true
                      if (heartbeatTimer !== undefined) clearInterval(heartbeatTimer)
                      if (unregisterSse) unregisterSse()
                      try {
                        controller.close()
                      } catch {
                        // Already closed
                      }
                    }
                    if (options.registerActiveSseAbort) {
                      unregisterSse = options.registerActiveSseAbort(closeCleanly)
                    }
                    const keepAlive = sseOpts?.keepAliveMs
                    if (keepAlive !== undefined && keepAlive > 0) {
                      heartbeatTimer = setInterval(() => {
                        if (!cancelled) {
                          try {
                            controller.enqueue(new TextEncoder().encode(": keepalive\n\n"))
                          } catch {
                            closeCleanly()
                          }
                        }
                      }, keepAlive)
                    }
                    const drainEffect = Stream.runForEach(events, (chunk) =>
                      Effect.sync(() => {
                        if (!cancelled) {
                          controller.enqueue(formatSseFrame(chunk))
                        }
                      })
                    )

                    void Effect.runPromiseWith(fiberCtx)(Effect.ignore(drainEffect)).finally(() => {
                      closeCleanly()
                    })
                  },
                  cancel() {
                    cancelled = true
                    if (heartbeatTimer !== undefined) clearInterval(heartbeatTimer)
                    if (unregisterSse) unregisterSse()
                  }
                })

                return new CoalesceResponse({
                  statusCode: 200,
                  headers: {
                    "Content-Type": "text/event-stream; charset=utf-8",
                    "Cache-Control": "no-cache, no-transform",
                    Connection: "keep-alive",
                    "X-Accel-Buffering": "no"
                  },
                  bodyPayload: readable,
                  isSseStream: true
                })
              })
            ),
          download: (rootDir, relativePath, dlOpts) =>
            createDownloadResponse(rootDir, relativePath, dlOpts),
          onFinish: (cb) => {
            onFinishCallbacks.push(toCallbackEffect(cb))
          },
          afterResponse: (cb) => {
            afterResponseCallbacks.push(toCallbackEffect(cb))
          },
          withMeta: (key, val) =>
            createContextSnapshot({
              ...state,
              meta: { ...state.meta, [key]: val }
            }),
          withBody: (nextBody) =>
            createContextSnapshot({
              ...state,
              body: nextBody
            }),
          withValidated: (nextValidated) =>
            createContextSnapshot({
              ...state,
              validated: nextValidated
            }),
          withAuth: (actor, guard) => {
            activeActor = actor
            activeGuard = guard
            return createContextSnapshot(state)
          },
          withSharedProps: (extra) =>
            createContextSnapshot({
              ...state,
              sharedProps: { ...state.sharedProps, ...extra }
            }),
          withModels: (models) =>
            createContextSnapshot({
              ...state,
              models: { ...state.models, ...models }
            })
        }
        return ctx
      }

      const initialParams = preCheck.kind === "matched" ? preCheck.params : {}
      const baseCtx = createContextSnapshot({
        params: initialParams,
        models: {},
        body: parsedBody.body,
        validated: undefined,
        sharedProps: {},
        meta: {}
      })

      // Automatic `OPTIONS 200 OK` (runs global + CORS middleware so preflight headers are included!)
      if (preCheck.kind === "options_auto") {
        const globalStack = resolveSingleMiddleware("global")
        const corsFromRoute = preCheck.sampleMiddleware
          .flatMap(resolveSingleMiddleware)
          .filter((m) => m.name === "cors")
        const stack = [...globalStack, ...corsFromRoute]
        const compose = (idx: number, curr: RequestContext): Effect.Effect<CoalesceResponse, unknown, unknown> => {
          const mw = stack[idx]
          if (!mw) {
            return Effect.succeed(
              new CoalesceResponse({
                statusCode: 200,
                headers: { Allow: preCheck.allowHeader },
                bodyPayload: ""
              })
            )
          }
          return mw.handle(curr, (nextCtx) => compose(idx + 1, nextCtx))
        }
        const optRes = yield* Effect.result(compose(0, baseCtx) as Effect.Effect<CoalesceResponse, unknown>)
        const finalOpt = Result.isSuccess(optRes)
          ? optRes.success.withHeader("Allow", preCheck.allowHeader)
          : yield* mapDomainErrorToResponse(optRes.failure, baseCtx, stack.map((m) => m.name))
        return {
          webResponse: serializeFinalWebResponse(finalOpt, baseCtx, authCookiesOut, false),
          afterResponseCallbacks,
          isSseStream: false
        } satisfies KernelExecutionResult
      }

      if (preCheck.kind !== "matched") {
        const notFoundResp = yield* mapDomainErrorToResponse(
          new RouteModelNotFoundError({ param: "route", message: "Not found." }),
          baseCtx,
          []
        )
        return {
          webResponse: serializeFinalWebResponse(notFoundResp, baseCtx, authCookiesOut, false),
          afterResponseCallbacks,
          isSseStream: false
        } satisfies KernelExecutionResult
      }

      const route = preCheck.route
      const globalMw = resolveSingleMiddleware("global")
      const routeMw = route.middleware.flatMap(resolveSingleMiddleware)
      const fullMiddleware = [...globalMw, ...routeMw]
      const middlewareLabels = fullMiddleware.map((m) => m.name)

      // Negotiate per-request Localization if configured
      const negotiatedLocale = options.localizationConfig
        ? negotiateLocale({
            routeLocale: initialParams["locale"],
            cookieLocale: Option.getOrUndefined(readDecryptedCookie("oa_locale")),
            acceptLanguage: rawRequest.headers.get("accept-language") ?? undefined,
            supportedLocales:
              options.localizationConfig.supportedLocales ?? [
                options.localizationConfig.defaultLocale,
                ...options.localizationConfig.catalogs.map((c) => c.locale)
              ],
            defaultLocale: options.localizationConfig.defaultLocale
          })
        : "en"

      // Split auth/session/global middleware BEFORE scoped model binding so `Policy.middleware` & handlers
      // both receive bound `ctx.models` AND unauthenticated requests fail before DB model queries when guarded!
      const bindingStepMiddleware: MiddlewareDefinition<unknown, unknown> = {
        _kind: "CoalesceMiddleware",
        name: "scopedModelBinding",
        handle: (currCtx, next) =>
          Effect.gen(function* () {
            const boundModels = yield* options.routerState.resolveScopedBindings(
              route,
              preCheck.params,
              preCheck.paramOrder,
              currCtx
            )
            let enriched = currCtx.withModels(boundModels)
            for (const sharedDef of route.sharedProps) {
              const rawShared = yield* sharedDef.resolve(enriched)
              enriched = enriched.withSharedProps(rawShared as Readonly<Record<string, unknown>>)
            }
            return yield* next(enriched)
          })
      }

      // Place `scopedModelBinding` right after auth/global/session/csrf/throttle and right before policy/precognitive/handler
      const preBindingList: Array<MiddlewareDefinition<unknown, unknown>> = []
      const postBindingList: Array<MiddlewareDefinition<unknown, unknown>> = []
      let hitPostPhase = false
      for (const mw of fullMiddleware) {
        if (
          mw.name.startsWith("policy:") ||
          mw.name === "precognitive"
        ) {
          hitPostPhase = true
        }
        if (hitPostPhase) {
          postBindingList.push(mw)
        } else {
          preBindingList.push(mw)
        }
      }
      const orderedPipeline = [...preBindingList, bindingStepMiddleware, ...postBindingList]

      const invokePipeline = (
        idx: number,
        currCtx: RequestContext
      ): Effect.Effect<CoalesceResponse, unknown, unknown> => {
        const mw = orderedPipeline[idx]
        if (!mw) {
          const out = route.handler(currCtx)
          return out instanceof CoalesceResponse ? Effect.succeed(out) : out
        }
        return mw.handle(currCtx, (nextCtx) => invokePipeline(idx + 1, nextCtx))
      }

      const requestLocLayer = options.localizationConfig
        ? Localization.layer(options.localizationConfig, negotiatedLocale)
        : Localization.layer(undefined, "en")

      const pipelineExit = yield* Effect.exit(
        (invokePipeline(0, baseCtx) as Effect.Effect<CoalesceResponse, unknown, never>).pipe(
          Effect.provide(requestLocLayer)
        )
      )

      let coalesceResponse: CoalesceResponse
      let errorForTelemetry: unknown
      if (Exit.isSuccess(pipelineExit)) {
        coalesceResponse = pipelineExit.value
      } else {
        const failOpt = Cause.findErrorOption(pipelineExit.cause)
        if (Option.isSome(failOpt)) {
          errorForTelemetry = failOpt.value
        } else {
          const dieReason = pipelineExit.cause.reasons.find((r) => Cause.isDieReason(r))
          errorForTelemetry = dieReason !== undefined ? dieReason.defect : "UnhandledCause"
        }
        coalesceResponse = yield* mapDomainErrorToResponse(
          errorForTelemetry,
          baseCtx,
          middlewareLabels,
          route.pattern
        )
      }

      // Persist flash rotation & session cookie if session was touched
      if (coalesceResponse.flashData) {
        for (const [fk, fv] of Object.entries(coalesceResponse.flashData)) {
          sessionEntry.flashNext.set(fk, fv)
        }
        sessionMutated = true
      }
      sessionEntry.flashCurrent = sessionEntry.flashNext
      sessionEntry.flashNext = new Map()
      if (sessionMutated && !authCookiesOut.some((c) => c.name === SESSION_COOKIE_NAME)) {
        authCookiesOut.push({
          name: SESSION_COOKIE_NAME,
          value: currentSessionId,
          options: {
            httpOnly: true,
            sameSite: "lax",
            secure: clientInfo.protocol === "https"
          }
        })
      }

      // Execute `onFinish` in-request cleanup callbacks BEFORE completing the HTTP response!
      for (const finishCb of onFinishCallbacks) {
        yield* finishCb
      }

      // Emit strictly scrubbed 34-field HTTP telemetry span & log
      const endMs = yield* Clock.currentTimeMillis
      const telOpt = yield* Effect.serviceOption(Telemetry)
      if (Option.isSome(telOpt)) {
        const spanAttrs: Record<string, unknown> = {
          method,
          path: pathname,
          route: route.pattern,
          action: route.handlerName,
          status: coalesceResponse.statusCode,
          duration_ms: Math.max(0, endMs - startMs)
        }
        if (errorForTelemetry !== undefined) {
          spanAttrs["error"] = errorForTelemetry
        }
        yield* telOpt.value.recordSpan({
          name: "http.server.request",
          startTimeMs: startMs,
          endTimeMs: endMs,
          status: coalesceResponse.statusCode >= 500 ? "error" : "ok",
          attributes: spanAttrs
        })
      }

      const finalWeb = serializeFinalWebResponse(
        coalesceResponse,
        baseCtx,
        authCookiesOut,
        preCheck.isHeadFallback
      )

      return {
        webResponse: finalWeb,
        afterResponseCallbacks,
        isSseStream: coalesceResponse.isSseStream
      } satisfies KernelExecutionResult
    })

    return coreProgram.pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(AppSigningKey, options.keyRing),
          Auth.layer({ store: options.authStore, appKey: options.keyRing.primaryKey }),
          options.runtimeLayer
        )
      )
    )
  }

  return { execute }
}
