import { timingSafeEqual } from "node:crypto"
import { Context, Effect, Layer, type Option, Redacted, Schema } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { buildThemedHtmlDocument } from "@openagentsinc/ui/tokens"
import type { ConversationSummary } from "@openagentsinc/shared/cloud-wire.ts"
import { teamCreditAccountId } from "@openagentsinc/shared/credits.ts"
import {
  isTurnActivityStale,
  TURN_STATE_CANCELLED
} from "@openagentsinc/shared/turn-recovery.ts"
import {
  Auth,
  AuthError,
  type AuthPrincipal,
  OAUTH_STATE_COOKIE_NAME,
  resolvePrincipalSessionId,
  SESSION_COOKIE_NAME
} from "../Auth.ts"
import {
  AutonomousOrchestrator,
  AutonomousOrchestratorError
} from "../AutonomousOrchestrator.ts"
import {
  buildPublicCreditStatus,
  CreditLedgerService
} from "../CreditLedgerService.ts"
import { DesktopHostError, DesktopHostHub } from "../DesktopHostHub.ts"
import { EnvironmentStore, EnvironmentStoreError } from "../EnvironmentStore.ts"
import { GitHubConnectionError, GitHubConnectionStore } from "../GitHubConnectionStore.ts"
import { GitHubPrService } from "../GitHubPrService.ts"
import {
  GitHubWebhookStateError,
  GitHubWebhookStateStore
} from "../GitHubWebhookService.ts"
import { MemoryLedgerStore, MemoryLedgerStoreError } from "../MemoryLedgerStore.ts"
import {
  ProjectCoordinator,
  ProjectCoordinatorError
} from "../ProjectCoordinator.ts"
import {
  ProjectWorkspaceStore,
  ProjectWorkspaceStoreError
} from "../ProjectWorkspaceStore.ts"
import { ProviderAccountService } from "../ProviderAccountService.ts"
import { AuthRateLimitStore } from "../RateLimitService.ts"
import {
  EventStoreError,
  SessionEventStore,
  type SessionEventStoreApi
} from "../SessionEventStore.ts"
import { SessionHub, SessionHubError } from "../SessionHub.ts"
import { SideEffectBlockedError } from "../SideEffectOutbox.ts"
import { SourceControlRegistry } from "../sourceControl/index.ts"
import { SyncTokenError, SyncTokenService } from "../SyncTokenService.ts"
import { TeamEmailService } from "../TeamEmailService.ts"
import { TeamProjectStore, TeamProjectStoreError } from "../TeamProjectStore.ts"
import { AgentDeviceAuthError } from "../AgentDeviceAuthService.ts"
import { ConversationImportError } from "../ConversationImportService.ts"
import { ConversationImportUploadStore } from "../ConversationImportUploadStore.ts"
import { EncryptionKeyService } from "../crypto/EncryptionKeyService.ts"
import { TraceArchiveStore, TraceArchiveStoreError } from "../TraceArchiveStore.ts"
import { WorkOSError, type WorkOSOAuthProvider, WorkOSService } from "../WorkOSContract.ts"
import { WorkspaceError } from "../WorkspaceService.ts"

const encoder = new TextEncoder()

const reapedStaleTurnKeys = new Set<string>()

const CLIENT_OUTBOX_IDEMPOTENCY_TTL_MS = 10 * 60 * 1_000
const CLIENT_OUTBOX_IDEMPOTENCY_MAX_ENTRIES = 2_048

export interface CachedIdempotentResponse {
  readonly status: number
  readonly body: unknown
  readonly expiresAtMs: number
}

const clientOutboxIdempotencyCache = new Map<string, CachedIdempotentResponse>()

export const readIdempotencyKey = (
  req: HttpServerRequest.HttpServerRequest
): string | null => {
  const raw = req.headers["idempotency-key"]
  if (typeof raw !== "string") return null
  const trimmed = raw.trim()
  return trimmed.length > 0 && trimmed.length <= 200 ? trimmed : null
}

export const lookupCachedIdempotentResponse = (
  cacheKey: string
): CachedIdempotentResponse | null => {
  const hit = clientOutboxIdempotencyCache.get(cacheKey)
  if (!hit) return null
  if (hit.expiresAtMs <= Date.now()) {
    clientOutboxIdempotencyCache.delete(cacheKey)
    return null
  }
  return hit
}

export const storeCachedIdempotentResponse = (
  cacheKey: string,
  status: number,
  body: unknown
): void => {
  const now = Date.now()
  if (clientOutboxIdempotencyCache.size >= CLIENT_OUTBOX_IDEMPOTENCY_MAX_ENTRIES) {
    for (const [k, v] of clientOutboxIdempotencyCache) {
      if (v.expiresAtMs <= now) clientOutboxIdempotencyCache.delete(k)
      if (clientOutboxIdempotencyCache.size < CLIENT_OUTBOX_IDEMPOTENCY_MAX_ENTRIES / 2) break
    }
    if (clientOutboxIdempotencyCache.size >= CLIENT_OUTBOX_IDEMPOTENCY_MAX_ENTRIES) {
      const oldest = clientOutboxIdempotencyCache.keys().next().value
      if (oldest !== undefined) clientOutboxIdempotencyCache.delete(oldest)
    }
  }
  clientOutboxIdempotencyCache.set(cacheKey, {
    status,
    body,
    expiresAtMs: now + CLIENT_OUTBOX_IDEMPOTENCY_TTL_MS
  })
}

export const sanitizeStaleConversation = (
  conv: ConversationSummary,
  nowMs: number
): ConversationSummary => {
  const hasFlag =
    (typeof conv.activeTurnId === "string" && conv.activeTurnId.trim().length > 0) ||
    conv.running === true
  if (!hasFlag || !isTurnActivityStale(conv.updatedAtMs, { nowMs })) {
    return conv
  }
  const { activeTurnId: _dropTurn, running: _dropRunning, ...rest } = conv
  return rest
}

export const reapStaleConversations = (
  store: SessionEventStoreApi,
  accountId: string,
  convs: ReadonlyArray<ConversationSummary>,
  nowMs: number
): Effect.Effect<void> =>
  Effect.gen(function*() {
    const stale = convs
      .filter(
        (c) =>
          typeof c.activeTurnId === "string" &&
          c.activeTurnId.trim().length > 0 &&
          isTurnActivityStale(c.updatedAtMs, { nowMs })
      )
      .slice(0, 8)
    if (stale.length === 0) return
    if (reapedStaleTurnKeys.size > 2048) {
      reapedStaleTurnKeys.clear()
    }
    for (const conv of stale) {
      const turnId = conv.activeTurnId!.trim()
      const key = `${accountId}:${conv.id}:${turnId}`
      if (reapedStaleTurnKeys.has(key)) continue
      reapedStaleTurnKeys.add(key)
      const settleAtMs = conv.updatedAtMs > 0 ? conv.updatedAtMs : nowMs
      yield* store
        .appendEvent(accountId, {
          conversation: conv.id,
          turn: turnId,
          event: {
            kind: "cancelled",
            text: "",
            stopReason: "interrupted",
            createdAtMs: settleAtMs
          },
          compute: "sandbox",
          model: "",
          sourceDevice: "control_plane",
          workspace: conv.workspace
        })
        .pipe(Effect.ignore)
      yield* store
        .updateTurnState(accountId, turnId, {
          state: TURN_STATE_CANCELLED,
          stopReason: "interrupted",
          updatedAtMs: settleAtMs
        })
        .pipe(Effect.ignore)
    }
  })

export const encodeSseFrame = (event: string, id: number, data: unknown): Uint8Array =>
  encoder.encode(`event: ${event}\nid: ${id}\ndata: ${JSON.stringify(data)}\n\n`)

export const ssePing = encoder.encode(": ping\n\n")

export const sseHeaders = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-cache, no-transform",
  connection: "keep-alive",
  "x-accel-buffering": "no"
} as const

export const jsonResponse = (data: unknown, status = 200, headers?: Record<string, string>) =>
  HttpServerResponse.json(data, { status, ...(headers ? { headers } : {}) }).pipe(
    Effect.orElseSucceed(() => HttpServerResponse.text("encode error", { status: 500 }))
  )

export const jsonError = (status: number, error: string) =>
  HttpServerResponse.json({ error }, { status }).pipe(
    Effect.orElseSucceed(() => HttpServerResponse.text(error, { status }))
  )

export const problemDetailsResponse = (input: {
  readonly origin: string
  readonly status: number
  readonly code: string
  readonly title: string
  readonly detail: string
  readonly instance: string
  readonly resolution: string
  readonly extraHeaders?: Record<string, string> | undefined
}) =>
  HttpServerResponse.text(
    JSON.stringify(
      {
        type: `${input.origin}/docs/api#errors`,
        title: input.title,
        status: input.status,
        code: input.code,
        detail: input.detail,
        error: input.detail,
        instance: input.instance,
        resolution: input.resolution,
        documentation_url: `${input.origin}/docs/api`
      },
      null,
      2
    ) + "\n",
    {
      status: input.status,
      headers: {
        "content-type": "application/problem+json; charset=utf-8",
        "cache-control": "no-store",
        ...(input.extraHeaders ?? {})
      }
    }
  )

export const mapAnyError = (err: unknown) => {
  if (err instanceof AuthError) return jsonError(err.status, err.message)
  if (err instanceof EnvironmentStoreError) {
    return err.status >= 500
      ? Effect.logError(`api.env_store_error status=${err.status} msg=${err.message}`).pipe(
          Effect.andThen(jsonError(err.status, err.message))
        )
      : jsonError(err.status, err.message)
  }
  if (err instanceof TeamProjectStoreError) {
    return err.status >= 500
      ? Effect.logError(`api.team_project_store_error status=${err.status} msg=${err.message}`).pipe(
          Effect.andThen(jsonError(err.status, err.message))
        )
      : jsonError(err.status, err.message)
  }
  if (err instanceof ProjectWorkspaceStoreError) {
    return err.status >= 500
      ? Effect.logError(`api.project_workspace_store_error status=${err.status} msg=${err.message}`).pipe(
          Effect.andThen(jsonError(err.status, err.message))
        )
      : jsonError(err.status, err.message)
  }
  if (err instanceof ProjectCoordinatorError) {
    return err.status >= 500
      ? Effect.logError(`api.project_coordinator_error status=${err.status} msg=${err.message}`).pipe(
          Effect.andThen(jsonError(err.status, err.message))
        )
      : jsonError(err.status, err.message)
  }
  if (err instanceof AutonomousOrchestratorError) {
    return err.status >= 500
      ? Effect.logError(`api.autonomous_orchestrator_error status=${err.status} msg=${err.message}`).pipe(
          Effect.andThen(jsonError(err.status, err.message))
        )
      : jsonError(err.status, err.message)
  }
  if (err instanceof GitHubWebhookStateError) {
    return err.status >= 500
      ? Effect.logError(`api.github_webhook_state_error status=${err.status} msg=${err.message}`).pipe(
          Effect.andThen(jsonError(err.status, err.message))
        )
      : jsonError(err.status, err.message)
  }
  if (err instanceof EventStoreError) {
    const resp =
      err.code !== undefined
        ? jsonResponse({ error: err.message, code: err.code }, err.status, {
            "cache-control": "no-store"
          })
        : jsonError(err.status, err.message)
    return err.status >= 500
      ? Effect.logError(`api.event_store_error status=${err.status} msg=${err.message}`).pipe(
          Effect.andThen(resp)
        )
      : resp
  }
  if (err instanceof SessionHubError) {
    return err.status >= 500
      ? Effect.logError(`api.session_hub_error status=${err.status} msg=${err.message}`).pipe(
          Effect.andThen(jsonError(err.status, err.message))
        )
      : jsonError(err.status, err.message)
  }
  if (err instanceof WorkOSError) {
    return err.status >= 500
      ? Effect.logError(`api.workos_error status=${err.status} code=${err.code} msg=${err.message}`).pipe(
          Effect.andThen(jsonError(err.status, err.message))
        )
      : jsonError(err.status, err.message)
  }
  if (err instanceof SyncTokenError) {
    return err.status >= 500
      ? Effect.logError(`api.sync_token_error status=${err.status} code=${err.code} msg=${err.message}`).pipe(
          Effect.andThen(jsonError(err.status, err.message))
        )
      : jsonError(err.status, err.message)
  }
  if (err instanceof GitHubConnectionError) {
    return err.status >= 500
      ? Effect.logError(`api.github_error status=${err.status} msg=${err.message}`).pipe(
          Effect.andThen(jsonError(err.status, err.message))
        )
      : jsonError(err.status, err.message)
  }
  if (err instanceof AgentDeviceAuthError) {
    return jsonResponse({ error: err.message, code: err.code }, err.status, {
      "cache-control": "no-store"
    })
  }
  if (err instanceof ConversationImportError) {
    const body = {
      error: err.message,
      code: err.code,
      ...(err.rule !== undefined ? { rule: err.rule } : {})
    }
    return err.status >= 500
      ? Effect.logError(`api.conversation_import_error status=${err.status} code=${err.code} msg=${err.message}`).pipe(
          Effect.andThen(jsonResponse(body, err.status))
        )
      : jsonResponse(body, err.status)
  }
  if (err instanceof TraceArchiveStoreError) {
    const body = {
      error: err.message,
      code: err.code,
      ...(err.rule !== undefined ? { rule: err.rule } : {})
    }
    return err.status >= 500
      ? Effect.logError(`api.trace_archive_error status=${err.status} code=${err.code} msg=${err.message}`).pipe(
          Effect.andThen(jsonResponse(body, err.status))
        )
      : jsonResponse(body, err.status)
  }
  if (err instanceof SideEffectBlockedError) {
    return jsonResponse(
      {
        error: err.message,
        code: err.code,
        state: err.state,
        idempotencyKey: err.idempotencyKey,
        toolName: err.toolName,
        argsHash: err.argsHash,
        blocked: true,
        ...(err.receipt !== undefined ? { receipt: err.receipt } : {})
      },
      409
    )
  }
  if (err instanceof DesktopHostError) {
    return err.status >= 500
      ? Effect.logError(`api.desktop_host_error status=${err.status} code=${err.code} msg=${err.message}`).pipe(
          Effect.andThen(jsonResponse({ error: err.message, code: err.code }, err.status))
        )
      : jsonResponse({ error: err.message, code: err.code }, err.status)
  }
  if (err instanceof MemoryLedgerStoreError) {
    const payload = {
      error: err.message,
      code: err.code,
      ...(err.rule !== undefined ? { rule: err.rule } : {}),
      ...(err.field !== undefined ? { field: err.field } : {})
    }
    return err.status >= 500
      ? Effect.logError(`api.memory_ledger_error status=${err.status} code=${err.code} msg=${err.message}`).pipe(
          Effect.andThen(jsonResponse(payload, err.status))
        )
      : jsonResponse(payload, err.status)
  }
  if (err instanceof WorkspaceError) return jsonResponse({ error: err.message, code: err.code }, err.status)
  return Effect.logError(`api.unhandled_error err=${String(err)}`).pipe(
    Effect.andThen(jsonError(500, String(err)))
  )
}

export const sanitizeReturnTo = (raw: string | null | undefined, fallback = "/chat"): string => {
  const s = (raw ?? "").trim()
  if (
    s.startsWith("/") &&
    !s.startsWith("//") &&
    !s.includes("\r") &&
    !s.includes("\n") &&
    !s.includes("\\") &&
    !(s === "/login" || s.startsWith("/login?") || (s.startsWith("/login/") && !s.startsWith("/login/device")))
  ) {
    return s
  }
  return fallback
}

export const normalizeOAuthProvider = (raw: string | null | undefined): WorkOSOAuthProvider | null => {
  const s = (raw ?? "").trim()
  if (!s) return null
  const lower = s.toLowerCase()
  if (lower === "google" || s === "GoogleOAuth") return "GoogleOAuth"
  if (lower === "apple" || s === "AppleOAuth") return "AppleOAuth"
  if (lower === "github" || s === "GitHubOAuth") return "GitHubOAuth"
  if (lower === "authkit") return "authkit"
  return null
}

export const isValidEmail = (raw: string): boolean => {
  const em = raw.trim()
  if (em.length < 5 || em.length > 250) return false
  const at = em.indexOf("@")
  if (at <= 0 || em.indexOf("@", at + 1) !== -1) return false
  const dot = em.lastIndexOf(".")
  if (dot <= at + 1 || dot >= em.length - 1) return false
  return !/[\s"\\]/.test(em)
}

export const readClientIp = (req: HttpServerRequest.HttpServerRequest): string | undefined => {
  const fwd = req.headers["x-forwarded-for"]
  if (typeof fwd === "string" && fwd.trim().length > 0) {
    return fwd.split(",")[0]?.trim() || undefined
  }
  const realIp = req.headers["x-real-ip"]
  return typeof realIp === "string" && realIp.trim().length > 0 ? realIp.trim() : undefined
}

export const verifySandboxBridgeToken = (req: HttpServerRequest.HttpServerRequest): boolean => {
  const expected = (process.env["OA_SANDBOX_BRIDGE_TOKEN"] ?? "").trim()
  if (expected.length === 0) return false
  const custom = req.headers["x-oa-sandbox-token"]
  const customVal = typeof custom === "string" ? custom.trim() : ""
  const authHeader = typeof req.headers["authorization"] === "string" ? req.headers["authorization"] : ""
  const bearerVal = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : ""
  const candidate = customVal.length > 0 ? customVal : bearerVal
  if (candidate.length === 0) return false
  const got = Buffer.from(candidate)
  const exp = Buffer.from(expected)
  return got.length === exp.length && timingSafeEqual(got, exp)
}

export const resolveRequestOrigin = (req: HttpServerRequest.HttpServerRequest): string => {
  const explicit = (process.env["OA_PUBLIC_ORIGIN"] ?? "").trim().replace(/\/+$/, "")
  if (explicit.length > 0) return explicit
  const fwdHost = req.headers["x-forwarded-host"]
  const rawHost = typeof fwdHost === "string" && fwdHost.length > 0 ? fwdHost : req.headers["host"]
  const fwdProto = req.headers["x-forwarded-proto"]
  if (
    (!rawHost || rawHost.trim().length === 0) &&
    (typeof fwdProto !== "string" || fwdProto.trim().length === 0) &&
    /^https?:\/\//i.test(req.originalUrl)
  ) {
    try {
      return new URL(req.originalUrl).origin
    } catch {
      // fall through
    }
  }
  const host = rawHost && rawHost.trim().length > 0 ? rawHost : "localhost:5173"
  const proto =
    typeof fwdProto === "string" && fwdProto.length > 0
      ? fwdProto.split(",")[0]!.trim()
      : /^https:/i.test(req.originalUrl)
        ? "https"
        : host.startsWith("localhost") || host.startsWith("127.0.0.1")
          ? "http"
          : "https"
  return `${proto}://${host}`
}

export const resolveSandboxCallbackUrl = (req: HttpServerRequest.HttpServerRequest): string | undefined => {
  if ((process.env["OA_SANDBOX_BRIDGE_TOKEN"] ?? "").trim().length === 0) return undefined
  const origin = resolveRequestOrigin(req)
  if (
    origin.startsWith("https://") ||
    origin.startsWith("http://127.0.0.1") ||
    origin.startsWith("http://localhost")
  ) {
    return `${origin}/api/internal/sandbox/events`
  }
  return undefined
}

export const isSecureCookieRequest = (req: HttpServerRequest.HttpServerRequest): boolean => {
  if (process.env["VERCEL"] === "1" || process.env["NODE_ENV"] === "production") {
    return true
  }
  if (/^https:/i.test(req.originalUrl)) {
    return true
  }
  return resolveRequestOrigin(req).startsWith("https://")
}

export interface CookieSpec {
  readonly name: string
  readonly value: string
  readonly secure: boolean
  readonly maxAgeSeconds: number
}

export const GH_STATE_COOKIE_NAME = "oa_gh_oauth_state"
export const GH_PKCE_COOKIE_NAME = "oa_gh_pkce"

export const applyCookies = (
  res: HttpServerResponse.HttpServerResponse,
  cookies?: ReadonlyArray<CookieSpec>
): HttpServerResponse.HttpServerResponse => {
  if (!cookies || cookies.length === 0) return res
  let out = res
  for (const c of cookies) {
    out = HttpServerResponse.setCookieUnsafe(out, c.name, c.value, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: c.secure,
      maxAge: c.maxAgeSeconds <= 0 ? 0 : `${c.maxAgeSeconds} seconds`
    })
  }
  return out
}

export const sessionCookieSpec = (
  token: string,
  secure: boolean,
  maxAgeSeconds = 60 * 60 * 24 * 14
): CookieSpec => ({
  name: SESSION_COOKIE_NAME,
  value: token,
  secure,
  maxAgeSeconds
})

export const clearSessionCookieSpec = (secure: boolean): CookieSpec => ({
  name: SESSION_COOKIE_NAME,
  value: "",
  secure,
  maxAgeSeconds: 0
})

export const oauthStateCookieSpec = (
  state: string,
  secure: boolean,
  maxAgeSeconds = 600
): CookieSpec => ({
  name: OAUTH_STATE_COOKIE_NAME,
  value: state,
  secure,
  maxAgeSeconds
})

export const ghStateCookieSpec = (
  state: string,
  secure: boolean,
  maxAgeSeconds = 600
): CookieSpec => ({
  name: GH_STATE_COOKIE_NAME,
  value: state,
  secure,
  maxAgeSeconds
})

export const ghPkceCookieSpec = (
  token: string,
  secure: boolean,
  maxAgeSeconds = 600
): CookieSpec => ({
  name: GH_PKCE_COOKIE_NAME,
  value: token,
  secure,
  maxAgeSeconds
})

export const redirectResponse = (location: string, cookies?: ReadonlyArray<CookieSpec>) =>
  applyCookies(
    HttpServerResponse.empty({
      status: 302,
      headers: { location, "cache-control": "no-store" }
    }),
    cookies
  )

export const readSessionId = Effect.gen(function*() {
  const params = yield* HttpRouter.params
  const id = (params["id"] ?? "").trim()
  if (id.length === 0 || !/^[a-zA-Z0-9._-]{1,64}$/.test(id)) {
    return yield* Effect.fail(new SessionHubError("Invalid session id", 400))
  }
  return id
})

export const parseCursor = (req: HttpServerRequest.HttpServerRequest): number => {
  const lastEventId = req.headers["last-event-id"]
  if (typeof lastEventId === "string" && /^\d+$/.test(lastEventId.trim())) {
    return Number(lastEventId.trim())
  }
  try {
    const u = new URL(req.url, "http://localhost")
    const after = u.searchParams.get("after") ?? u.searchParams.get("after_event_id")
    if (after && /^\d+$/.test(after.trim())) {
      return Number(after.trim())
    }
  } catch {
    // ignore URL parse error
  }
  return 0
}

export const decodeJsonBody = <S extends Schema.Top>(
  schema: S,
  req: HttpServerRequest.HttpServerRequest
): Effect.Effect<S["Type"], SessionHubError> =>
  req.json.pipe(
    Effect.mapError(() => new SessionHubError("Request body must be valid JSON", 400)),
    Effect.flatMap((raw) =>
      Schema.decodeUnknownEffect(schema as unknown as Schema.Codec<S["Type"]>)(raw).pipe(
        Effect.mapError((err) => new SessionHubError(`Invalid payload: ${String(err)}`, 400))
      )
    )
  )

export const isAllowedNativeGitHubCallback = (raw: string | undefined): string | null => {
  if (!raw) return null
  const trimmed = raw.trim()
  if (
    trimmed === "openagents://github/callback" ||
    trimmed.startsWith("openagents://github/callback?")
  ) {
    return trimmed
  }
  return null
}

const escapeHtmlAttr = (value: string): string =>
  value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")

export const nativeGitHubDoneResponse = (
  nativeTarget: string,
  opts: {
    readonly connected: boolean
    readonly claimed?: boolean
    readonly login?: string | null
    readonly error?: string | null
    readonly cookies?: ReadonlyArray<CookieSpec>
  }
) => {
  const cbUrl = new URL(nativeTarget)
  if (opts.connected) {
    cbUrl.searchParams.set("connected", "1")
    if (opts.claimed) cbUrl.searchParams.set("claimed", "1")
    if (opts.login) cbUrl.searchParams.set("login", opts.login)
  } else {
    cbUrl.searchParams.set("connected", "0")
    cbUrl.searchParams.set("error", opts.error || "github_link_failed")
  }
  const deepLink = cbUrl.toString()
  const escapedLink = escapeHtmlAttr(deepLink)
  const heading = opts.connected
    ? opts.claimed
      ? "GitHub connected &amp; credits claimed"
      : "GitHub connected"
    : "Could not connect GitHub"
  const subcopy = opts.connected
    ? "Returning to OpenAgents. Tap below if the app does not open automatically."
    : "Return to OpenAgents and try connecting GitHub again."
  const html = buildThemedHtmlDocument({
    title: "OpenAgents",
    headExtra: `<meta http-equiv="refresh" content="0;url=${escapedLink}">`,
    bodyPadding: "24px",
    extraCss:
      "body{min-height:100dvh;display:flex;align-items:center;justify-content:center}main{width:100%;max-width:380px;border:1px solid var(--color-border);background:var(--color-surface-secondary);padding:28px 24px;text-align:center}h1{margin:0 0 10px;font-size:18px;font-weight:600;letter-spacing:-0.01em}p{margin:0 0 22px;font-size:14px;line-height:1.5;color:var(--color-text-secondary)}a{display:inline-block;width:100%;padding:12px 16px;background:var(--color-accent);color:var(--color-accent-ink);text-decoration:none;font-size:14px;font-weight:600}",
    bodyHtml: `<main><h1>${heading}</h1><p>${subcopy}</p><a href="${escapedLink}">Open OpenAgents</a></main><script>try{window.location.replace(${JSON.stringify(deepLink).replace(/</g, "\\u003c")})}catch(_){}</script>`
  })
  const base = HttpServerResponse.text(html, {
    status: 200,
    contentType: "text/html; charset=utf-8",
    headers: {
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff"
    }
  })
  return opts.cookies && opts.cookies.length > 0 ? applyCookies(base, opts.cookies) : base
}

export interface GitHubStatusSummary {
  readonly connected: boolean
  readonly needsReauth: boolean
  readonly scopes: ReadonlyArray<string>
  readonly missingScopes: ReadonlyArray<string>
  readonly login: string | null
  readonly accountIdentifier: string | null
}

export interface VerifiedGitHubIdentity {
  readonly id: string
  readonly createdAtMs: number | null
  readonly login: string
}

export interface PrincipalIdentitySubset {
  readonly accountId: string
  readonly workosUserId?: string | undefined
  readonly organizationId?: string | undefined
  readonly label?: string | undefined
  readonly email?: string | undefined
}

export interface ApiRouteSharedContextShape {
  readonly auth: Context.Service.Shape<typeof Auth>
  readonly store: SessionEventStoreApi
  readonly hub: Context.Service.Shape<typeof SessionHub>
  readonly envStore: Context.Service.Shape<typeof EnvironmentStore>
  readonly teamProjectStore: Context.Service.Shape<typeof TeamProjectStore>
  readonly teamEmail: Context.Service.Shape<typeof TeamEmailService>
  readonly projectWorkspaceStore: Context.Service.Shape<typeof ProjectWorkspaceStore>
  readonly ghStore: Context.Service.Shape<typeof GitHubConnectionStore>
  readonly creditLedger: Context.Service.Shape<typeof CreditLedgerService>
  readonly workos: Context.Service.Shape<typeof WorkOSService>
  readonly ghPrService: Context.Service.Shape<typeof GitHubPrService>
  readonly autonomousOrchestrator: Context.Service.Shape<typeof AutonomousOrchestrator>
  readonly projectCoordinator: Context.Service.Shape<typeof ProjectCoordinator>
  readonly sourceControlRegistryOpt: Option.Option<Context.Service.Shape<typeof SourceControlRegistry>>
  readonly syncTokens: Context.Service.Shape<typeof SyncTokenService>
  readonly desktopHub: Context.Service.Shape<typeof DesktopHostHub>
  readonly providerAccountServiceOpt: Option.Option<Context.Service.Shape<typeof ProviderAccountService>>
  readonly memoryStore: Context.Service.Shape<typeof MemoryLedgerStore>
  readonly traceStore: Context.Service.Shape<typeof TraceArchiveStore>
  readonly importUploadStore: Context.Service.Shape<typeof ConversationImportUploadStore>
  readonly webhookStateStore: Context.Service.Shape<typeof GitHubWebhookStateStore>
  readonly authRateLimitStore: Context.Service.Shape<typeof AuthRateLimitStore>
  readonly authenticate: (
    req: HttpServerRequest.HttpServerRequest
  ) => Effect.Effect<AuthPrincipal, AuthError>
  readonly resolveGitHubStatus: (
    principal: {
      readonly accountId: string
      readonly workosUserId?: string | undefined
      readonly organizationId?: string | undefined
    } | null
  ) => Effect.Effect<GitHubStatusSummary>
  readonly resolveVerifiedGitHubIdentity: (
    principal: PrincipalIdentitySubset
  ) => Effect.Effect<VerifiedGitHubIdentity | null, GitHubConnectionError>
  readonly resolveCreditStatusForPrincipal: (
    principal: PrincipalIdentitySubset,
    teamId?: string | null | undefined
  ) => Effect.Effect<
    ReturnType<typeof buildPublicCreditStatus>,
    GitHubConnectionError | EventStoreError | TeamProjectStoreError
  >
  readonly autoClaimStarterForNative: (
    principal: PrincipalIdentitySubset
  ) => Effect.Effect<{ readonly claimed: boolean; readonly login: string | null }>
}

export class ApiRouteSharedContext extends Context.Service<
  ApiRouteSharedContext,
  ApiRouteSharedContextShape
>()("oa-spike/ApiRouteSharedContext") {}

export const ApiRouteSharedContextLive = Layer.effect(
  ApiRouteSharedContext,
  Effect.gen(function*() {
    const auth = yield* Auth
    const store = yield* SessionEventStore
    const hub = yield* SessionHub
    const envStoreOpt = yield* Effect.serviceOption(EnvironmentStore)
    const envStore = envStoreOpt._tag === "Some" ? envStoreOpt.value : EnvironmentStore.makeMemory()
    const teamProjectStoreOpt = yield* Effect.serviceOption(TeamProjectStore)
    const teamProjectStore =
      teamProjectStoreOpt._tag === "Some" ? teamProjectStoreOpt.value : TeamProjectStore.makeMemory()
    const teamEmailOpt = yield* Effect.serviceOption(TeamEmailService)
    const teamEmail =
      teamEmailOpt._tag === "Some" ? teamEmailOpt.value : TeamEmailService.makeFromEnv()
    const projectWorkspaceStoreOpt = yield* Effect.serviceOption(ProjectWorkspaceStore)
    const projectWorkspaceStore =
      projectWorkspaceStoreOpt._tag === "Some"
        ? projectWorkspaceStoreOpt.value
        : ProjectWorkspaceStore.makeMemory(teamProjectStore)
    const ghStoreOpt = yield* Effect.serviceOption(GitHubConnectionStore)
    const ghStore =
      ghStoreOpt._tag === "Some" ? ghStoreOpt.value : GitHubConnectionStore.makeMemory()
    const creditLedgerOpt = yield* Effect.serviceOption(CreditLedgerService)
    const creditLedger =
      creditLedgerOpt._tag === "Some"
        ? creditLedgerOpt.value
        : CreditLedgerService.makeMemory({ enforceBalance: false })
    const workosOpt = yield* Effect.serviceOption(WorkOSService)
    const workos = workosOpt._tag === "Some" ? workosOpt.value : WorkOSService.makeDisabled()
    const ghPrServiceOpt = yield* Effect.serviceOption(GitHubPrService)
    const ghPrService =
      ghPrServiceOpt._tag === "Some"
        ? ghPrServiceOpt.value
        : GitHubPrService.make({ workos, githubConnectionStore: ghStore })
    const autonomousOrchestratorOpt = yield* Effect.serviceOption(AutonomousOrchestrator)
    const autonomousOrchestrator =
      autonomousOrchestratorOpt._tag === "Some"
        ? autonomousOrchestratorOpt.value
        : AutonomousOrchestrator.makeLive({
            workspaceStore: projectWorkspaceStore,
            teamProjectStore,
            eventStore: store,
            hub,
            gitHubPrService: ghPrService
          })
    const projectCoordinatorOpt = yield* Effect.serviceOption(ProjectCoordinator)
    const sourceControlRegistryOpt = yield* Effect.serviceOption(SourceControlRegistry)
    const projectCoordinator =
      projectCoordinatorOpt._tag === "Some"
        ? projectCoordinatorOpt.value
        : ProjectCoordinator.make({
            workspaceStore: projectWorkspaceStore,
            teamProjectStore,
            eventStore: store,
            hub,
            gitHubPrService: ghPrService,
            autonomousOrchestrator
          })
    const syncTokensOpt = yield* Effect.serviceOption(SyncTokenService)
    const syncTokens =
      syncTokensOpt._tag === "Some" ? syncTokensOpt.value : SyncTokenService.makeEphemeral()
    const desktopHubOpt = yield* Effect.serviceOption(DesktopHostHub)
    const desktopHub =
      desktopHubOpt._tag === "Some" ? desktopHubOpt.value : DesktopHostHub.makeMemory()
    const providerAccountServiceOpt = yield* Effect.serviceOption(ProviderAccountService)
    const memoryStoreOpt = yield* Effect.serviceOption(MemoryLedgerStore)
    const memoryStore =
      memoryStoreOpt._tag === "Some" ? memoryStoreOpt.value : MemoryLedgerStore.makeMemory()
    const traceStoreOpt = yield* Effect.serviceOption(TraceArchiveStore)
    const traceStore =
      traceStoreOpt._tag === "Some" ? traceStoreOpt.value : TraceArchiveStore.makeMemory()
    const encryptionServiceOpt = yield* Effect.serviceOption(EncryptionKeyService)
    const importUploadStoreOpt = yield* Effect.serviceOption(ConversationImportUploadStore)
    const importUploadStore =
      importUploadStoreOpt._tag === "Some"
        ? importUploadStoreOpt.value
        : ConversationImportUploadStore.makeMemory({
            encryptionService:
              encryptionServiceOpt._tag === "Some" ? encryptionServiceOpt.value : null
          })
    const webhookStateStoreOpt = yield* Effect.serviceOption(GitHubWebhookStateStore)
    const webhookStateStore =
      webhookStateStoreOpt._tag === "Some"
        ? webhookStateStoreOpt.value
        : GitHubWebhookStateStore.makeMemory()
    const authRateLimitStoreOpt = yield* Effect.serviceOption(AuthRateLimitStore)
    const authRateLimitStore =
      authRateLimitStoreOpt._tag === "Some"
        ? authRateLimitStoreOpt.value
        : AuthRateLimitStore.makeMemory()

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(req.headers, req.method, req.originalUrl || req.url).pipe(
        Effect.flatMap((principal) => {
          const sid = resolvePrincipalSessionId(principal)
          if (principal.authMethod !== "dev_local" && syncTokens.isSessionRevoked(sid)) {
            return Effect.fail(new AuthError("Session has been revoked", 401))
          }
          return Effect.succeed(principal)
        })
      )

    const resolveGitHubStatus = (
      principal: {
        readonly accountId: string
        readonly workosUserId?: string | undefined
        readonly organizationId?: string | undefined
      } | null
    ): Effect.Effect<GitHubStatusSummary> =>
      Effect.gen(function*() {
        const disconnected: GitHubStatusSummary = {
          connected: false,
          needsReauth: false,
          scopes: [],
          missingScopes: [],
          login: null,
          accountIdentifier: null
        }
        if (!principal) return disconnected
        if (workos.enabled && principal.workosUserId) {
          const pipesStatus = yield* workos
            .getGitHubStatus({
              userId: principal.workosUserId,
              organizationId: principal.organizationId
            })
            .pipe(Effect.orElseSucceed(() => disconnected))
          if (pipesStatus.connected) return pipesStatus
        }
        const stored = yield* ghStore
          .get(principal.accountId)
          .pipe(Effect.orElseSucceed(() => null))
        if (stored !== null) {
          return {
            connected: true,
            needsReauth: false,
            scopes: [...stored.scopes],
            missingScopes: [],
            login: stored.login || null,
            accountIdentifier: stored.login || null
          }
        }
        return disconnected
      })

    const resolveVerifiedGitHubIdentity = (principal: PrincipalIdentitySubset) =>
      Effect.gen(function*() {
        let accessToken = ""
        let existingId = ""
        let existingCreatedAtMs: number | null = null
        let existingLogin = ""

        if (workos.enabled && principal.workosUserId) {
          const creds = yield* workos
            .getGitHubCredentials({
              userId: principal.workosUserId,
              organizationId: principal.organizationId,
              fallbackName: principal.label,
              fallbackEmail: principal.email
            })
            .pipe(Effect.orElseSucceed(() => null))
          if (creds !== null) {
            accessToken = Redacted.value(creds.token)
            existingId = (creds.id ?? "").trim()
            existingCreatedAtMs = creds.createdAtMs ?? null
            existingLogin = creds.login.trim()
          }
        }

        if (accessToken.length === 0) {
          const stored = yield* ghStore
            .get(principal.accountId)
            .pipe(Effect.orElseSucceed(() => null))
          if (stored !== null) {
            accessToken = Redacted.value(stored.token)
            existingLogin = stored.login.trim()
          }
        }

        if (accessToken.length === 0) {
          return null
        }

        if (existingId.length > 0 && existingCreatedAtMs !== null && existingCreatedAtMs > 0) {
          return {
            id: existingId,
            createdAtMs: existingCreatedAtMs,
            login: existingLogin || existingId
          }
        }

        const profile = yield* ghStore.fetchProfile({
          accessToken,
          fallbackName: principal.label,
          fallbackEmail: principal.email
        })
        const resolvedId = (profile.id ?? "").trim()
        if (!resolvedId) {
          return null
        }
        return {
          id: resolvedId,
          createdAtMs: profile.createdAtMs ?? null,
          login: profile.login || existingLogin || resolvedId
        }
      })

    const resolveCreditStatusForPrincipal = (
      principal: PrincipalIdentitySubset,
      teamId?: string | null | undefined
    ) =>
      Effect.gen(function*() {
        const nowMs = Date.now()
        const cleanTeamId = (teamId ?? "").trim()
        if (cleanTeamId.length > 0) {
          const teamDetails = yield* teamProjectStore
            .getTeam(principal.accountId, cleanTeamId)
            .pipe(Effect.catch(() => Effect.succeed(null)))
          if (teamDetails === null) {
            return yield* Effect.fail(
              new TeamProjectStoreError(
                `You do not have access to team ${cleanTeamId}.`,
                403
              )
            )
          }
          const summary = yield* creditLedger.getAccountSummary(
            teamCreditAccountId(cleanTeamId),
            nowMs
          )
          return buildPublicCreditStatus({
            summary,
            scope: "team",
            teamId: cleanTeamId,
            teamName: teamDetails.team.name,
            githubConnected: false,
            githubLogin: null,
            nowMs
          })
        }
        const [summary, github] = yield* Effect.all([
          creditLedger.getAccountSummary(principal.accountId, nowMs),
          resolveGitHubStatus(principal)
        ])
        let ghIdentity: VerifiedGitHubIdentity | null = null
        let ghClaimCheck: {
          readonly claimed: boolean
          readonly claimedByAccountId: string | null
          readonly githubLogin: string | null
        } | null = null
        if (github.connected && !summary.starterClaimed) {
          ghIdentity = yield* resolveVerifiedGitHubIdentity(principal)
          if (ghIdentity && ghIdentity.id) {
            ghClaimCheck = yield* creditLedger.checkGitHubClaimed(ghIdentity.id)
          }
        }
        return buildPublicCreditStatus({
          summary,
          scope: "personal",
          teamId: null,
          githubConnected: github.connected,
          githubLogin: ghIdentity?.login ?? github.login,
          githubUserId: ghIdentity?.id ?? null,
          githubCreatedAtMs: ghIdentity?.createdAtMs ?? null,
          githubClaimCheck: ghClaimCheck,
          nowMs
        })
      })

    const autoClaimStarterForNative = (principal: PrincipalIdentitySubset) =>
      Effect.gen(function*() {
        const identity = yield* resolveVerifiedGitHubIdentity(principal).pipe(
          Effect.catch(() => Effect.succeed(null))
        )
        return {
          claimed: false,
          login: identity?.login || null
        }
      })

    return {
      auth,
      store,
      hub,
      envStore,
      teamProjectStore,
      teamEmail,
      projectWorkspaceStore,
      ghStore,
      creditLedger,
      workos,
      ghPrService,
      autonomousOrchestrator,
      projectCoordinator,
      sourceControlRegistryOpt,
      syncTokens,
      desktopHub,
      providerAccountServiceOpt,
      memoryStore,
      traceStore,
      importUploadStore,
      webhookStateStore,
      authRateLimitStore,
      authenticate,
      resolveGitHubStatus,
      resolveVerifiedGitHubIdentity,
      resolveCreditStatusForPrincipal,
      autoClaimStarterForNative
    }
  })
)
