import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import { Duration, Effect, Layer, Option, Redacted, Schedule, Schema, Stream } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { PreviewRoutes } from "./routes/previewRoutes.ts"
import {
  AuthRateLimitStore,
  formatRateLimitHeaders
} from "./RateLimitService.ts"
import { isAdminEmail } from "@openagentsinc/shared/admin.ts"
import {
  ApproveRequest,
  StartTurnRequest,
  SteerRequest,
  StopRequest
} from "@openagentsinc/shared/api.ts"
import {
  CC_CONV_DETAIL_SCHEMA,
  CC_CONV_LIST_SCHEMA,
  CloudSyncEventInput,
  CloudSyncRequest,
  type ConversationSummary,
  CreateConversationRequest,
  foldCloudEventsToSnapshot,
  UpdateConversationMetaRequest
} from "@openagentsinc/shared/cloud-wire.ts"
import {
  DesktopHostControlRequest,
  ExecDesktopCommandRequest,
  formatDesktopGpuSummary,
  HeartbeatDesktopHostRequest,
  IssueDesktopGrantRequest,
  isValidHostId,
  KillDesktopExecOpRequest,
  parseDesktopHostTelemetry,
  PollDesktopExecOpRequest,
  RegisterDesktopHostRequest,
  RevokeDesktopHostRequest,
  StartDesktopExecOpRequest,
  SubmitDesktopExecOpResultRequest,
  SubmitDesktopExecResultRequest,
  SubmitDesktopHostControlResultRequest
} from "@openagentsinc/shared/desktop-host.ts"
import { ProposedPlanTask } from "@openagentsinc/shared/coordinator-planning.ts"
import { UpsertEnvironmentRequest } from "@openagentsinc/shared/environments.ts"
import { extractGoalVerificationReceipts } from "@openagentsinc/shared/goal-verification.ts"
import {
  ForgetMemoryFactRequest,
  type MemoryScope,
  type MemoryScopeTarget,
  RememberMemoryFactRequest,
  ReviseMemoryFactRequest
} from "@openagentsinc/shared/memory-ledger.ts"
import {
  clampChatListLimit,
  clampChatReadChars,
  clampChatSearchLimit,
  foldChatEventsToMessages,
  MAX_CHAT_LIST_LIMIT,
  searchAndRankChats
} from "@openagentsinc/shared/project-chats.ts"
import {
  inferLibraryMimeType,
  isTextLibraryMimeType,
  MAX_LIBRARY_UPLOAD_BYTES
} from "@openagentsinc/shared/project-library-files.ts"
import {
  AddLibraryCommentRequest,
  CoordinatorMessageRequest,
  CreateTeamRequest,
  InviteTeamMemberRequest,
  PatchProjectRequest,
  PatchProjectThreadRequest,
  PatchPullRequestRequest,
  SpawnProjectThreadRequest,
  ToggleConnectorRequest,
  UpdateMemoryRequest,
  UpdateTeamMemberRoleRequest,
  UpdateTeamRequest,
  UpsertLibraryItemRequest,
  UpsertProjectRequest,
  UpsertPullRequestRequest,
  UpsertRoutineRequest
} from "@openagentsinc/shared/teams-projects.ts"
import {
  isConversationRunning,
  isNonEmptyConversation,
  isTurnActivityStale,
  parseWorkspaceCheckpoint,
  TURN_STATE_CANCELLED
} from "@openagentsinc/shared/turn-recovery.ts"
import { parseUsageLimitFromCloudEvent } from "@openagentsinc/shared/provider-adapter-core.ts"
import { ProviderAccountService } from "./ProviderAccountService.ts"
import {
  Auth,
  AuthError,
  generateSessionId,
  OAUTH_STATE_COOKIE_NAME,
  resolvePrincipalSessionId,
  SESSION_COOKIE_NAME,
  signNativeAccessToken,
  signNativeRefreshToken,
  signOAuthState,
  signPendingMagicEmail,
  signSessionToken,
  verifyOAuthState,
  verifyPendingMagicEmail,
  verifyRefreshToken,
  verifySessionToken
} from "./Auth.ts"
import { verifyMcpAccessToken } from "../mcp/OAuthServer.ts"
import {
  AutonomousOrchestrator,
  AutonomousOrchestratorError,
  type MergeQueuePrItem
} from "./AutonomousOrchestrator.ts"
import { buildPublicCreditStatus, CreditLedgerService } from "./CreditLedgerService.ts"
import {
  computeCloudTurnCostBreakdown,
  isManagedProviderAccountId,
  STARTER_CREDIT_DOLLARS,
  usdMicrosToCostMsat
} from "@openagentsinc/shared/credits.ts"
import { DesktopHostError, DesktopHostHub } from "./DesktopHostHub.ts"
import { EnvironmentStore, EnvironmentStoreError } from "./EnvironmentStore.ts"
import { GitHubConnectionError, GitHubConnectionStore } from "./GitHubConnectionStore.ts"
import { GitHubPrError, GitHubPrService } from "./GitHubPrService.ts"
import { detectSourceControlProvider } from "@openagentsinc/shared/source-control.ts"
import { SourceControlError, SourceControlRegistry } from "./sourceControl/index.ts"
import { MemoryLedgerStore, MemoryLedgerStoreError } from "./MemoryLedgerStore.ts"
import { TraceArchiveStore, TraceArchiveStoreError } from "./TraceArchiveStore.ts"
import {
  ATIF_TRACE_SOURCES,
  type AtifTraceSource
} from "@openagentsinc/shared/atif-traces.ts"
import {
  GitHubWebhookStateError,
  GitHubWebhookStateStore,
  parseGitHubWebhookPayload,
  processGitHubWebhookEvent,
  verifyGitHubWebhookSignature
} from "./GitHubWebhookService.ts"
import {
  ProjectCoordinator,
  ProjectCoordinatorError
} from "./ProjectCoordinator.ts"
import {
  extractProjectPathPolicy,
  postWebhookCoordinatorRollup
} from "./ProjectLifecycle.ts"
import {
  applyMemoryInstruction,
  ProjectWorkspaceStore,
  ProjectWorkspaceStoreError
} from "./ProjectWorkspaceStore.ts"
import {
  EventStoreError,
  loadAllConversationEvents,
  SessionEventStore,
  type SessionEventStoreApi
} from "./SessionEventStore.ts"
import { SessionHub, SessionHubError } from "./SessionHub.ts"
import { executeWithSideEffectOutbox, SideEffectBlockedError } from "./SideEffectOutbox.ts"
import { SyncTokenError, SyncTokenService } from "./SyncTokenService.ts"
import { TeamProjectStore, TeamProjectStoreError } from "./TeamProjectStore.ts"
import { WorkOSError, type WorkOSOAuthProvider, WorkOSService } from "./WorkOSContract.ts"
import { WorkspaceError } from "./WorkspaceService.ts"

export { TERMINAL_ROUTE_SPECS, TerminalRoutes } from "./routes/terminalRoutes.ts"

const encoder = new TextEncoder()

const reapedStaleTurnKeys = new Set<string>()

const CLIENT_OUTBOX_IDEMPOTENCY_TTL_MS = 10 * 60 * 1_000
const CLIENT_OUTBOX_IDEMPOTENCY_MAX_ENTRIES = 2_048

interface CachedIdempotentResponse {
  readonly status: number
  readonly body: unknown
  readonly expiresAtMs: number
}

const clientOutboxIdempotencyCache = new Map<string, CachedIdempotentResponse>()

const readIdempotencyKey = (
  req: HttpServerRequest.HttpServerRequest
): string | null => {
  const raw = req.headers["idempotency-key"]
  if (typeof raw !== "string") return null
  const trimmed = raw.trim()
  return trimmed.length > 0 && trimmed.length <= 200 ? trimmed : null
}

const lookupCachedIdempotentResponse = (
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

const storeCachedIdempotentResponse = (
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

const sanitizeStaleConversation = (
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

const reapStaleConversations = (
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

const encodeSseFrame = (event: string, id: number, data: unknown): Uint8Array =>
  encoder.encode(`event: ${event}\nid: ${id}\ndata: ${JSON.stringify(data)}\n\n`)

const ssePing = encoder.encode(": ping\n\n")

const sseHeaders = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-cache, no-transform",
  "connection": "keep-alive",
  "x-accel-buffering": "no"
} as const

const jsonResponse = (data: unknown, status = 200, headers?: Record<string, string>) =>
  HttpServerResponse.json(data, { status, ...(headers ? { headers } : {}) }).pipe(
    Effect.orElseSucceed(() => HttpServerResponse.text("encode error", { status: 500 }))
  )

const jsonError = (status: number, error: string) =>
  HttpServerResponse.json({ error }, { status }).pipe(
    Effect.orElseSucceed(() => HttpServerResponse.text(error, { status }))
  )

const problemDetailsResponse = (input: {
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

const mapAnyError = (err: unknown) => {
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
    return err.status >= 500
      ? Effect.logError(`api.event_store_error status=${err.status} msg=${err.message}`).pipe(
        Effect.andThen(jsonError(err.status, err.message))
      )
      : jsonError(err.status, err.message)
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

const sanitizeReturnTo = (raw: string | null | undefined, fallback = "/chat"): string => {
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

const normalizeOAuthProvider = (raw: string | null | undefined): WorkOSOAuthProvider | null => {
  const s = (raw ?? "").trim()
  if (!s) return null
  const lower = s.toLowerCase()
  if (lower === "google" || s === "GoogleOAuth") return "GoogleOAuth"
  if (lower === "apple" || s === "AppleOAuth") return "AppleOAuth"
  if (lower === "github" || s === "GitHubOAuth") return "GitHubOAuth"
  if (lower === "authkit") return "authkit"
  return null
}

const isValidEmail = (raw: string): boolean => {
  const em = raw.trim()
  if (em.length < 5 || em.length > 250) return false
  const at = em.indexOf("@")
  if (at <= 0 || em.indexOf("@", at + 1) !== -1) return false
  const dot = em.lastIndexOf(".")
  if (dot <= at + 1 || dot >= em.length - 1) return false
  return !/[\s"\\]/.test(em)
}

const readClientIp = (req: HttpServerRequest.HttpServerRequest): string | undefined => {
  const fwd = req.headers["x-forwarded-for"]
  if (typeof fwd === "string" && fwd.trim().length > 0) {
    return fwd.split(",")[0]?.trim() || undefined
  }
  const realIp = req.headers["x-real-ip"]
  return typeof realIp === "string" && realIp.trim().length > 0 ? realIp.trim() : undefined
}

const MagicStartRequest = Schema.Struct({
  email: Schema.String,
  client: Schema.optional(Schema.String)
})

const MagicVerifyRequest = Schema.Struct({
  email: Schema.optional(Schema.String),
  pending: Schema.optional(Schema.String),
  code: Schema.String,
  next: Schema.optional(Schema.String),
  client: Schema.optional(Schema.String)
})

const WorkOSExchangeRequest = Schema.Struct({
  code: Schema.String,
  code_verifier: Schema.optional(Schema.String),
  redirect_uri: Schema.optional(Schema.String),
  client: Schema.optional(Schema.String)
})

const SandboxEventsIngestRequest = Schema.Struct({
  accountId: Schema.String,
  conversation: Schema.String,
  turn: Schema.String,
  operation: Schema.String,
  model: Schema.optional(Schema.String),
  workspace: Schema.optional(Schema.String),
  providerAccountId: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  events: Schema.Array(CloudSyncEventInput)
})

const SandboxCheckpointRequest = Schema.Struct({
  accountId: Schema.String,
  conversation: Schema.String,
  turn: Schema.String,
  checkpoint: Schema.Unknown
})

const SandboxRecoverRequest = Schema.Struct({
  reason: Schema.optional(Schema.String)
})

const verifySandboxBridgeToken = (req: HttpServerRequest.HttpServerRequest): boolean => {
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

const resolveSandboxCallbackUrl = (req: HttpServerRequest.HttpServerRequest): string | undefined => {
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

const resolveRequestOrigin = (req: HttpServerRequest.HttpServerRequest): string => {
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

const isSecureCookieRequest = (req: HttpServerRequest.HttpServerRequest): boolean => {
  if (process.env["VERCEL"] === "1" || process.env["NODE_ENV"] === "production") {
    return true
  }
  if (/^https:/i.test(req.originalUrl)) {
    return true
  }
  return resolveRequestOrigin(req).startsWith("https://")
}

interface CookieSpec {
  readonly name: string
  readonly value: string
  readonly secure: boolean
  readonly maxAgeSeconds: number
}

const applyCookies = (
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

const sessionCookieSpec = (token: string, secure: boolean, maxAgeSeconds = 60 * 60 * 24 * 14): CookieSpec => ({
  name: SESSION_COOKIE_NAME,
  value: token,
  secure,
  maxAgeSeconds
})

const clearSessionCookieSpec = (secure: boolean): CookieSpec => ({
  name: SESSION_COOKIE_NAME,
  value: "",
  secure,
  maxAgeSeconds: 0
})

const oauthStateCookieSpec = (state: string, secure: boolean, maxAgeSeconds = 600): CookieSpec => ({
  name: OAUTH_STATE_COOKIE_NAME,
  value: state,
  secure,
  maxAgeSeconds
})

const redirectResponse = (location: string, cookies?: ReadonlyArray<CookieSpec>) =>
  applyCookies(
    HttpServerResponse.empty({
      status: 302,
      headers: { location, "cache-control": "no-store" }
    }),
    cookies
  )

const readSessionId = Effect.gen(function*() {
  const params = yield* HttpRouter.params
  const id = (params["id"] ?? "").trim()
  if (id.length === 0 || !/^[a-zA-Z0-9._-]{1,64}$/.test(id)) {
    return yield* Effect.fail(new SessionHubError("Invalid session id", 400))
  }
  return id
})

const parseCursor = (req: HttpServerRequest.HttpServerRequest): number => {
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

const decodeJsonBody = <S extends Schema.Top>(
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

const CoreApiRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const store = yield* SessionEventStore
    const hub = yield* SessionHub
    const envStoreOpt = yield* Effect.serviceOption(EnvironmentStore)
    const fallbackEnvStore = EnvironmentStore.makeMemory()
    const envStore = envStoreOpt._tag === "Some" ? envStoreOpt.value : fallbackEnvStore
    const teamProjectStoreOpt = yield* Effect.serviceOption(TeamProjectStore)
    const fallbackTeamProjectStore = TeamProjectStore.makeMemory()
    const teamProjectStore =
      teamProjectStoreOpt._tag === "Some" ? teamProjectStoreOpt.value : fallbackTeamProjectStore
    const projectWorkspaceStoreOpt = yield* Effect.serviceOption(ProjectWorkspaceStore)
    const fallbackProjectWorkspaceStore = ProjectWorkspaceStore.makeMemory(teamProjectStore)
    const projectWorkspaceStore =
      projectWorkspaceStoreOpt._tag === "Some"
        ? projectWorkspaceStoreOpt.value
        : fallbackProjectWorkspaceStore
    const ghStoreOpt = yield* Effect.serviceOption(GitHubConnectionStore)
    const fallbackGhStore = GitHubConnectionStore.makeMemory()
    const ghStore = ghStoreOpt._tag === "Some" ? ghStoreOpt.value : fallbackGhStore
    const creditLedgerOpt = yield* Effect.serviceOption(CreditLedgerService)
    const fallbackCreditLedger = CreditLedgerService.makeMemory({ enforceBalance: false })
    const creditLedger =
      creditLedgerOpt._tag === "Some" ? creditLedgerOpt.value : fallbackCreditLedger
    const workosOpt = yield* Effect.serviceOption(WorkOSService)
    const fallbackWorkOS = WorkOSService.makeDisabled()
    const workos = workosOpt._tag === "Some" ? workosOpt.value : fallbackWorkOS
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
      syncTokensOpt._tag === "Some"
        ? syncTokensOpt.value
        : SyncTokenService.makeEphemeral()
    const desktopHubOpt = yield* Effect.serviceOption(DesktopHostHub)
    const fallbackDesktopHub = DesktopHostHub.makeMemory()
    const desktopHub = desktopHubOpt._tag === "Some" ? desktopHubOpt.value : fallbackDesktopHub
    const providerAccountServiceOpt = yield* Effect.serviceOption(ProviderAccountService)
    const memoryStoreOpt = yield* Effect.serviceOption(MemoryLedgerStore)
    const fallbackMemoryStore = MemoryLedgerStore.makeMemory()
    const memoryStore = memoryStoreOpt._tag === "Some" ? memoryStoreOpt.value : fallbackMemoryStore
    const traceStoreOpt = yield* Effect.serviceOption(TraceArchiveStore)
    const fallbackTraceStore = TraceArchiveStore.makeMemory()
    const traceStore = traceStoreOpt._tag === "Some" ? traceStoreOpt.value : fallbackTraceStore
    const webhookStateStoreOpt = yield* Effect.serviceOption(GitHubWebhookStateStore)
    const fallbackWebhookStateStore = GitHubWebhookStateStore.makeMemory()
    const webhookStateStore =
      webhookStateStoreOpt._tag === "Some"
        ? webhookStateStoreOpt.value
        : fallbackWebhookStateStore
    const authRateLimitStoreOpt = yield* Effect.serviceOption(AuthRateLimitStore)
    const fallbackAuthRateLimitStore = AuthRateLimitStore.makeMemory()
    const authRateLimitStore =
      authRateLimitStoreOpt._tag === "Some"
        ? authRateLimitStoreOpt.value
        : fallbackAuthRateLimitStore

    const resolveWorkosMagicTimeoutMs = (): number => {
      const raw = (process.env["OA_WORKOS_MAGIC_TIMEOUT_MS"] ?? "").trim()
      if (raw.length > 0) {
        const parsed = Number(raw)
        if (Number.isFinite(parsed) && parsed >= 10) {
          return Math.min(60_000, Math.floor(parsed))
        }
      }
      return 10_000
    }

    const withWorkosMagicTimeout = <A>(
      opName: string,
      run: (signal: AbortSignal) => Effect.Effect<A, WorkOSError>
    ): Effect.Effect<A, WorkOSError> =>
      Effect.gen(function*() {
        const timeoutMs = resolveWorkosMagicTimeoutMs()
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeoutMs)
        timer.unref?.()
        const timedOpt = yield* run(controller.signal).pipe(
          Effect.catch((err) =>
            controller.signal.aborted
              ? Effect.fail(
                  new WorkOSError(
                    "Sign-in provider timed out. Please try again in a moment.",
                    504,
                    "workos_timeout"
                  )
                )
              : Effect.fail(err)
          ),
          Effect.timeoutOption(Duration.millis(timeoutMs)),
          Effect.ensuring(
            Effect.sync(() => {
              clearTimeout(timer)
              controller.abort()
            })
          )
        )
        if (Option.isNone(timedOpt)) {
          yield* Effect.logError(`workos.${opName} timed_out after=${timeoutMs}ms`)
          return yield* Effect.fail(
            new WorkOSError(
              "Sign-in provider timed out. Please try again in a moment.",
              504,
              "workos_timeout"
            )
          )
        }
        return timedOpt.value
      })

    const parseAtifSourceParam = (raw: string | null): AtifTraceSource | undefined | "invalid" => {
      if (raw === null || raw.trim().length === 0 || raw.trim().toLowerCase() === "all") {
        return undefined
      }
      const v = raw.trim().toLowerCase()
      if ((ATIF_TRACE_SOURCES as ReadonlyArray<string>).includes(v)) {
        return v as AtifTraceSource
      }
      return "invalid"
    }

    const parseOptionalIntParam = (raw: string | null): number | undefined => {
      if (raw === null || raw.trim().length === 0) return undefined
      const n = Number(raw.trim())
      return Number.isFinite(n) ? Math.floor(n) : undefined
    }

    const parseOptionalBoolParam = (raw: string | null): boolean | undefined => {
      if (raw === null || raw.trim().length === 0) return undefined
      const v = raw.trim().toLowerCase()
      if (v === "true" || v === "1" || v === "yes") return true
      if (v === "false" || v === "0" || v === "no") return false
      return undefined
    }

    const parseTagsHeaderOrParam = (raw: string | null | undefined): ReadonlyArray<string> | undefined => {
      if (!raw || raw.trim().length === 0) return undefined
      const list = raw
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
      return list.length > 0 ? list : undefined
    }

    const parseMemoryScopeParam = (raw: string | null): MemoryScope | undefined | "invalid" => {
      if (raw === null || raw.trim().length === 0) return undefined
      const v = raw.trim()
      if (v === "session" || v === "user" || v === "project" || v === "team") return v
      return "invalid"
    }

    const readDesktopHostId = Effect.gen(function*() {
      const params = yield* HttpRouter.params
      const id = (params["id"] ?? "").trim()
      if (!isValidHostId(id)) {
        return yield* Effect.fail(new DesktopHostError("malformed", "Invalid desktop host id", 400))
      }
      return id
    })

    const readDesktopRequestId = Effect.gen(function*() {
      const params = yield* HttpRouter.params
      const reqId = (params["requestId"] ?? "").trim()
      if (!isValidHostId(reqId)) {
        return yield* Effect.fail(new DesktopHostError("malformed", "Invalid desktop exec request id", 400))
      }
      return reqId
    })

    const readDesktopCommandId = Effect.gen(function*() {
      const params = yield* HttpRouter.params
      const cmdId = (params["commandId"] ?? "").trim()
      if (!isValidHostId(cmdId)) {
        return yield* Effect.fail(new DesktopHostError("malformed", "Invalid desktop control command id", 400))
      }
      return cmdId
    })

    const GH_STATE_COOKIE_NAME = "oa_gh_oauth_state"
    const GH_PKCE_COOKIE_NAME = "oa_gh_pkce"

    const ghStateCookieSpec = (state: string, secure: boolean, maxAgeSeconds = 600): CookieSpec => ({
      name: GH_STATE_COOKIE_NAME,
      value: state,
      secure,
      maxAgeSeconds
    })

    const ghPkceCookieSpec = (token: string, secure: boolean, maxAgeSeconds = 600): CookieSpec => ({
      name: GH_PKCE_COOKIE_NAME,
      value: token,
      secure,
      maxAgeSeconds
    })

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(req.headers, req.method).pipe(
        Effect.flatMap((principal) => {
          const sid = resolvePrincipalSessionId(principal)
          if (principal.authMethod !== "dev_local" && syncTokens.isSessionRevoked(sid)) {
            return Effect.fail(new AuthError("Session has been revoked", 401))
          }
          return Effect.succeed(principal)
        })
      )

    const resolveGitHubStatus = (principal: {
      readonly accountId: string
      readonly workosUserId?: string | undefined
      readonly organizationId?: string | undefined
    } | null) =>
      Effect.gen(function*() {
        const disconnected = {
          connected: false,
          needsReauth: false,
          scopes: [] as ReadonlyArray<string>,
          missingScopes: [] as ReadonlyArray<string>,
          login: null as string | null,
          accountIdentifier: null as string | null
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
            missingScopes: [] as ReadonlyArray<string>,
            login: stored.login || null,
            accountIdentifier: stored.login || null
          }
        }
        return disconnected
      })

    const resolveVerifiedGitHubIdentity = (principal: {
      readonly accountId: string
      readonly workosUserId?: string | undefined
      readonly organizationId?: string | undefined
      readonly label?: string | undefined
      readonly email?: string | undefined
    }) =>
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

    const resolveCreditStatusForPrincipal = (principal: {
      readonly accountId: string
      readonly workosUserId?: string | undefined
      readonly organizationId?: string | undefined
      readonly label?: string | undefined
      readonly email?: string | undefined
    }) =>
      Effect.gen(function*() {
        const nowMs = Date.now()
        const [summary, github] = yield* Effect.all([
          creditLedger.getAccountSummary(principal.accountId, nowMs),
          resolveGitHubStatus(principal)
        ])
        let ghIdentity: {
          readonly id: string
          readonly createdAtMs: number | null
          readonly login: string
        } | null = null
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
          githubConnected: github.connected,
          githubLogin: ghIdentity?.login ?? github.login,
          githubUserId: ghIdentity?.id ?? null,
          githubCreatedAtMs: ghIdentity?.createdAtMs ?? null,
          githubClaimCheck: ghClaimCheck,
          nowMs
        })
      })

    const isAllowedNativeGitHubCallback = (raw: string | undefined): string | null => {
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

    const nativeGitHubDoneResponse = (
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
      const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="0;url=${escapedLink}">
<title>OpenAgents</title>
<style>
*{box-sizing:border-box}
body{margin:0;min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:24px;background:#000;color:#ededed;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Inter",system-ui,sans-serif}
main{width:100%;max-width:380px;border:1px solid #262626;background:#0a0a0a;padding:28px 24px;text-align:center}
h1{margin:0 0 10px;font-size:18px;font-weight:600;letter-spacing:-0.01em}
p{margin:0 0 22px;font-size:14px;line-height:1.5;color:#a1a1aa}
a{display:inline-block;width:100%;padding:12px 16px;background:#fff;color:#000;text-decoration:none;font-size:14px;font-weight:600}
</style>
</head>
<body>
<main>
<h1>${heading}</h1>
<p>${subcopy}</p>
<a href="${escapedLink}">Open OpenAgents</a>
</main>
<script>try{window.location.replace(${JSON.stringify(deepLink).replace(/</g, "\\u003c")})}catch(_){}</script>
</body>
</html>`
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

    const autoClaimStarterForNative = (principal: {
      readonly accountId: string
      readonly workosUserId?: string | undefined
      readonly organizationId?: string | undefined
      readonly label?: string | undefined
      readonly email?: string | undefined
    }) =>
      Effect.gen(function*() {
        const identity = yield* resolveVerifiedGitHubIdentity(principal).pipe(
          Effect.catch(() => Effect.succeed(null))
        )
        if (!identity || !identity.id || identity.createdAtMs === null || identity.createdAtMs <= 0) {
          return { claimed: false, login: identity?.login ?? null }
        }
        const claimRes = yield* creditLedger
          .claimGitHubStarter({
            accountId: principal.accountId,
            githubUserId: identity.id,
            githubLogin: identity.login,
            githubCreatedAtMs: identity.createdAtMs
          })
          .pipe(Effect.catch(() => Effect.succeed({ ok: false, alreadyClaimedBySelf: false })))
        return {
          claimed: Boolean(claimRes.ok),
          login: identity.login || null
        }
      })

    const handleGitHubConnectJson = (req: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function*() {
        if (!ghStore.oauthConfigured && !workos.enabled) {
          return yield* jsonError(503, "GitHub integration is not configured.")
        }
        const principal = yield* authenticate(req)
        const rawBody = yield* req.json.pipe(Effect.orElseSucceed(() => ({})))
        const body =
          typeof rawBody === "object" && rawBody !== null && !Array.isArray(rawBody)
            ? (rawBody as Record<string, unknown>)
            : {}
        const returnTo = sanitizeReturnTo(
          typeof body["returnTo"] === "string"
            ? body["returnTo"]
            : typeof body["return_to"] === "string"
              ? body["return_to"]
              : "/claim?auto_claim=1",
          "/claim?auto_claim=1"
        )
        const nativeRedirectUri = isAllowedNativeGitHubCallback(
          typeof body["nativeRedirectUri"] === "string"
            ? body["nativeRedirectUri"]
            : typeof body["native_redirect_uri"] === "string"
              ? body["native_redirect_uri"]
              : undefined
        )
        const origin = resolveRequestOrigin(req)

        // When WorkOS Pipes is enabled (production openagents.com), always initiate GitHub OAuth
        // through WorkOS Pipes — never send clients directly to github.com/login/oauth/authorize
        // using the WorkOS-owned GitHub OAuth app (whose callback points to WorkOS Pipes and will
        // fail with `Error: csrf_check_failed` when WorkOS's CSRF state cookie is absent).
        //
        // For native apps (iOS, Desktop, Android), return a short-lived signed browser handoff URL
        // on our own origin (`/api/auth/github/native-start?token=...`) so the system browser sets
        // the `oa_gh_pkce` cookie cleanly before redirecting into WorkOS Pipes PKCE, with zero
        // WorkOS interstitial and zero `openagents://` custom-scheme rejection by WorkOS Pipes.
        if (workos.enabled && principal.workosUserId) {
          if (nativeRedirectUri && auth.sessionSecret.length > 0) {
            const handoffToken = signOAuthState(
              {
                nonce: randomBytes(16).toString("hex"),
                returnTo,
                nativeRedirectUri,
                accountId: principal.accountId,
                workosUserId: principal.workosUserId,
                organizationId: principal.organizationId,
                email: principal.email,
                label: principal.label
              },
              auth.sessionSecret
            )
            const authorizeUrl = `${origin}/api/auth/github/native-start?token=${encodeURIComponent(handoffToken)}`
            return yield* jsonResponse({
              ok: true,
              authorizeUrl,
              url: authorizeUrl
            })
          }
          const authorizeUrl = yield* workos.getGitHubAuthorizeUrl({
            userId: principal.workosUserId,
            organizationId: principal.organizationId,
            returnTo: `${origin}${returnTo}`
          })
          return yield* jsonResponse({
            ok: true,
            authorizeUrl,
            url: authorizeUrl
          })
        }

        // Self-hosted / non-WorkOS fallback: direct GitHub OAuth app pointing to /auth/github/callback.
        if (ghStore.oauthConfigured) {
          const state = signOAuthState(
            {
              nonce: randomBytes(16).toString("hex"),
              returnTo,
              accountId: principal.accountId,
              workosUserId: principal.workosUserId,
              organizationId: principal.organizationId,
              email: principal.email,
              label: principal.label,
              ...(nativeRedirectUri ? { nativeRedirectUri } : {})
            },
            auth.sessionSecret
          )
          const authorizeUrl = yield* ghStore.buildAuthorizeUrl({ state })
          return yield* jsonResponse({
            ok: true,
            authorizeUrl,
            url: authorizeUrl
          })
        }

        return yield* jsonError(503, "GitHub integration is not configured.")
      }).pipe(Effect.catch(mapAnyError))

    const handleGitHubOAuthCallback = (req: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function*() {
        const secure = isSecureCookieRequest(req)
        const clearGhState = ghStateCookieSpec("", secure, 0)
        const url = new URL(req.url, "http://localhost")
        const errorParam = (url.searchParams.get("error") ?? "").trim()
        const code = (url.searchParams.get("code") ?? "").trim()
        const stateParam = (url.searchParams.get("state") ?? "").trim()

        if (errorParam.length > 0) {
          yield* Effect.logWarning(`github.callback error=${errorParam}`)
          const codeKey = errorParam === "access_denied" ? "github_cancelled" : "github_link_failed"
          return redirectResponse(`/login?error=${codeKey}`, [clearGhState])
        }

        const cookieState = auth.readCookie(req.headers, GH_STATE_COOKIE_NAME)
        let verifiedState =
          cookieState && stateParam === cookieState
            ? verifyOAuthState(cookieState, auth.sessionSecret)
            : null
        let fromSignedNativeState = false
        if (!verifiedState && stateParam.length > 0) {
          const candidate = verifyOAuthState(stateParam, auth.sessionSecret)
          if (candidate && candidate.accountId) {
            verifiedState = candidate
            fromSignedNativeState = true
          }
        }
        if (!verifiedState || code.length === 0) {
          yield* Effect.logWarning("github.callback invalid_or_missing_state")
          return redirectResponse("/login?error=github_link_failed", [clearGhState])
        }

        const returnTo = sanitizeReturnTo(verifiedState.returnTo, "/chat")
        const cookiePrincipal = yield* authenticate(req).pipe(Effect.orElseSucceed(() => null))
        const targetPrincipal =
          cookiePrincipal ??
          (fromSignedNativeState && verifiedState.accountId
            ? {
                accountId: verifiedState.accountId,
                workosUserId: verifiedState.workosUserId,
                organizationId: verifiedState.organizationId,
                label: verifiedState.label ?? verifiedState.email ?? verifiedState.accountId,
                email: verifiedState.email
              }
            : null)
        if (!targetPrincipal) {
          return redirectResponse(`/login?next=${encodeURIComponent(returnTo)}`, [clearGhState])
        }

        const exchanged = yield* ghStore.exchangeCode({ code }).pipe(
          Effect.tapError((err) =>
            Effect.logError(`github.callback exchange_failed msg=${err.message}`)
          ),
          Effect.catch(() => Effect.succeed(null))
        )
        if (exchanged === null) {
          return redirectResponse("/login?error=github_link_failed", [clearGhState])
        }

        const profile = yield* ghStore.fetchProfile({
          accessToken: exchanged.accessToken,
          fallbackName: targetPrincipal.label,
          fallbackEmail: targetPrincipal.email
        })

        // 1. Save encrypted token durably in Convex/store (immediate fallback & ownership).
        yield* ghStore
          .save(targetPrincipal.accountId, {
            token: exchanged.accessToken,
            login: profile.login,
            name: profile.name,
            email: profile.email,
            scopes: exchanged.scopes
          })
          .pipe(
            Effect.tapError((err) =>
              Effect.logError(`github.callback store_save_failed msg=${err.message}`)
            )
          )

        // 2. Sync into WorkOS Pipes so Desktop, iOS, and Cloud Tools share the connection too.
        if (workos.enabled && targetPrincipal.workosUserId && workos.saveGitHubConnection) {
          yield* workos
            .saveGitHubConnection({
              userId: targetPrincipal.workosUserId,
              organizationId: targetPrincipal.organizationId,
              accessToken: exchanged.accessToken,
              scopes: exchanged.scopes,
              login: profile.login,
              name: profile.name
            })
            .pipe(
              Effect.tap(() =>
                Effect.logInfo(`github.callback synced_workos_pipes login=${profile.login}`)
              ),
              Effect.catch((err) =>
                Effect.logWarning(`github.callback workos_pipes_sync_skipped msg=${err.message}`)
              )
            )
        }

        yield* Effect.logInfo(
          `github.callback connected account=${targetPrincipal.accountId} login=${profile.login} scopes=${exchanged.scopes.join(",")}`
        )

        const nativeTarget = isAllowedNativeGitHubCallback(verifiedState.nativeRedirectUri)
        if (nativeTarget) {
          const cbUrl = new URL(nativeTarget)
          cbUrl.searchParams.set("connected", "1")
          if (profile.login) cbUrl.searchParams.set("login", profile.login)
          return redirectResponse(cbUrl.toString(), [clearGhState])
        }

        return redirectResponse(returnTo, [clearGhState])
      }).pipe(Effect.catch(mapAnyError))

    return [
      HttpRouter.route(
        "GET",
        "/api/health",
        (req) =>
          Effect.gen(function*() {
            const data = yield* hub.health()
            const status = data.controlPlaneOk ? 200 : 503
            let allowDiagnostics = auth.mode === "dev"
            if (!allowDiagnostics) {
              const principal = yield* authenticate(req).pipe(Effect.orElseSucceed(() => null))
              allowDiagnostics = Boolean(principal && isAdminEmail(principal.email))
            }
            if (!allowDiagnostics) {
              return yield* jsonResponse(
                {
                  ok: data.ok,
                  controlPlaneOk: data.controlPlaneOk
                },
                status,
                { "cache-control": "no-store" }
              )
            }
            const sanitizedWorker = {
              ...data.worker,
              binary: /^https?:\/\//i.test(data.worker.binary)
                ? data.worker.source
                : data.worker.binary
            }
            return yield* jsonResponse(
              {
                ...data,
                worker: sanitizedWorker
              },
              status,
              { "cache-control": "no-store" }
            )
          })
      ),

      HttpRouter.route(
        "GET",
        "/.well-known/jwks.json",
        () =>
          jsonResponse(syncTokens.getJwks(), 200, {
            "cache-control": "public, max-age=300",
            "access-control-allow-origin": "*"
          })
      ),

      HttpRouter.route(
        "POST",
        "/api/auth/sync-token",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const minted = yield* syncTokens.mintSyncToken(principal)
            yield* syncTokens
              .syncAccountProfile(principal, minted)
              .pipe(Effect.orElseSucceed(() => false))
            return yield* jsonResponse(
              {
                token: minted.token,
                expiresAtMs: minted.expiresAtMs,
                issuer: minted.issuer,
                audience: minted.audience,
                accountId: minted.accountId,
                sid: minted.sid,
                convexUrl: minted.convexUrl
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "GET",
        "/api/auth/me",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req).pipe(Effect.orElseSucceed(() => null))
            const authenticated = principal !== null
            const signedIn = Boolean(
              principal &&
                principal.authMethod !== "dev_local" &&
                (principal.workosUserId || principal.npub)
            )
            const isAdmin = Boolean(principal && isAdminEmail(principal.email))
            const github = yield* resolveGitHubStatus(principal)
            const creditSummary =
              signedIn && principal
                ? yield* creditLedger.getAccountSummary(principal.accountId)
                : null
            return yield* jsonResponse({
              authenticated,
              signedIn,
              isAdmin,
              mode: auth.mode,
              workosEnabled: workos.enabled,
              principal,
              github,
              credits: creditSummary
                ? {
                    balanceUsdMicros: creditSummary.balanceUsdMicros,
                    starterClaimed: creditSummary.starterClaimed,
                    starterClaimsUsed: creditSummary.starterClaimsUsed,
                    starterClaimsCap: creditSummary.starterClaimsCap,
                    starterCapReached: creditSummary.starterCapReached,
                    nearestExpiryMs: creditSummary.nearestExpiryMs,
                    claimRequired:
                      creditSummary.balanceUsdMicros <= 0 &&
                      !creditSummary.starterClaimed &&
                      !creditSummary.starterCapReached
                  }
                : null
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "GET",
        "/api/auth/account",
        (req) =>
          Effect.gen(function*() {
            const url = new URL(req.url, "http://localhost")
            const asLines = url.searchParams.get("as") === "lines"
            const principal = yield* authenticate(req).pipe(Effect.orElseSucceed(() => null))
            const signedIn = Boolean(
              principal &&
                principal.authMethod !== "dev_local" &&
                (principal.workosUserId || principal.npub)
            )
            const github = signedIn
              ? yield* resolveGitHubStatus(principal)
              : {
                connected: false,
                needsReauth: false,
                scopes: [],
                missingScopes: [],
                login: null,
                accountIdentifier: null
              }
            const creditSummary =
              signedIn && principal
                ? yield* creditLedger.getAccountSummary(principal.accountId)
                : null
            const email = signedIn ? (principal?.email ?? "") : ""
            if (asLines) {
              const lines = [
                `logged_in ${signedIn ? 1 : 0}`,
                ...(email ? [`primary ${email}`, `email ${email}`] : []),
                `github_connected ${github.connected ? 1 : 0}`,
                ...(github.login ? [`github_login ${github.login}`] : []),
                `credits_usd_micros ${creditSummary?.balanceUsdMicros ?? 0}`,
                `starter_claimed ${creditSummary?.starterClaimed ? 1 : 0}`,
                `onboarding_required 0`
              ].join("\n") + "\n"
              return HttpServerResponse.text(lines, { status: 200 })
            }
            return yield* jsonResponse({
              logged_in: signedIn,
              account: signedIn ? (principal?.accountId ?? null) : null,
              email: email || null,
              emails: email ? [email] : [],
              keys: [],
              primary: email || null,
              label: signedIn ? (principal?.label ?? email) : null,
              workos_user_id: signedIn ? (principal?.workosUserId ?? null) : null,
              github_connected: github.connected,
              github_login: github.login,
              usd_credits_micros: creditSummary?.balanceUsdMicros ?? 0,
              credits_expires_at_ms: creditSummary?.nearestExpiryMs ?? null,
              starter_claimed: creditSummary?.starterClaimed ?? false,
              starter_cap_reached: creditSummary?.starterCapReached ?? false,
              credits_claim_required: Boolean(
                creditSummary &&
                  creditSummary.balanceUsdMicros <= 0 &&
                  !creditSummary.starterClaimed &&
                  !creditSummary.starterCapReached
              ),
              onboarding_required: false
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "GET",
        "/api/auth/workos/config",
        (req) => {
          const url = new URL(req.url, "http://localhost")
          if (url.searchParams.get("as") === "lines") {
            const lines =
              `enabled ${workos.enabled ? 1 : 0}\n` +
              `client_id ${workos.clientId}\n` +
              `providers magic,google,apple\n`
            return Effect.succeed(HttpServerResponse.text(lines, { status: 200 }))
          }
          return jsonResponse({
            enabled: workos.enabled,
            client_id: workos.clientId,
            providers: ["magic", "google", "apple"]
          })
        }
      ),

      HttpRouter.route(
        "GET",
        "/api/auth/workos/oauth/start",
        (req) =>
          Effect.gen(function*() {
            if (!workos.enabled) {
              return yield* jsonError(
                503,
                "WorkOS is not configured. Set WORKOS_API_KEY and WORKOS_CLIENT_ID."
              )
            }
            if (auth.sessionSecret.length === 0) {
              return yield* jsonError(500, "OA_SESSION_SECRET is required for OAuth sign-in.")
            }
            const url = new URL(req.url, "http://localhost")
            const provider = normalizeOAuthProvider(url.searchParams.get("provider"))
            if (!provider) {
              return yield* jsonError(400, "Choose Google, Apple, or GitHub to sign in.")
            }
            const returnTo = sanitizeReturnTo(
              url.searchParams.get("next") ?? url.searchParams.get("return_to")
            )
            const loginHint = (url.searchParams.get("login_hint") ?? "").trim() || undefined
            const origin = resolveRequestOrigin(req)
            const secure = isSecureCookieRequest(req)
            const configuredRedirectUri = (process.env["WORKOS_REDIRECT_URI"] ?? "").trim()
            let redirectUri = `${origin}/api/auth/workos/callback`
            if (configuredRedirectUri) {
              try {
                if (new URL(configuredRedirectUri).origin === origin) {
                  redirectUri = configuredRedirectUri
                }
              } catch {
                // ignore malformed WORKOS_REDIRECT_URI and keep same-origin callback
              }
            }
            const nonce = randomBytes(16).toString("hex")
            const state = signOAuthState({ nonce, returnTo }, auth.sessionSecret)
            const authorizeUrl = yield* workos.getAuthKitUrl({
              provider,
              redirectUri,
              state,
              loginHint
            })
            return redirectResponse(authorizeUrl, [oauthStateCookieSpec(state, secure)])
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/auth/workos/magic/start",
        (req) =>
          Effect.gen(function*() {
            if (!workos.enabled) {
              return yield* jsonError(503, "That login method isn't enabled here.")
            }
            const payload = yield* decodeJsonBody(MagicStartRequest, req)
            const email = payload.email.trim().toLowerCase()
            if (!isValidEmail(email)) {
              return yield* jsonError(400, "Enter a valid email address.")
            }
            if (process.env["OA_DISABLE_RATE_LIMIT"] !== "1") {
              const emailLimit = yield* authRateLimitStore.checkAndConsumeMagicStart(email)
              if (!emailLimit.allowed) {
                const origin = resolveRequestOrigin(req)
                const detail = `Too many sign-in codes requested for this email. Wait ${emailLimit.resetSeconds}s before requesting another code.`
                return HttpServerResponse.text(
                  JSON.stringify(
                    {
                      type: `${origin}/docs/api#errors`,
                      title: "Too Many Requests",
                      status: 429,
                      code: "rate_limit_exceeded",
                      detail,
                      error: detail,
                      instance: `${origin}/api/auth/workos/magic/start`,
                      resolution: `Wait ${emailLimit.resetSeconds} seconds (see Retry-After) before requesting another verification code.`,
                      documentation_url: `${origin}/docs/api`
                    },
                    null,
                    2
                  ) + "\n",
                  {
                    status: 429,
                    headers: {
                      "content-type": "application/problem+json; charset=utf-8",
                      "cache-control": "no-store",
                      ...formatRateLimitHeaders(emailLimit)
                    }
                  }
                )
              }
            }
            const ipAddress = readClientIp(req)
            const ua = req.headers["user-agent"]
            const userAgent = typeof ua === "string" && ua.trim().length > 0 ? ua.trim() : undefined
            yield* withWorkosMagicTimeout("magic_start", (signal) =>
              workos.startMagicAuth({ email, ipAddress, userAgent, signal })
            ).pipe(
              Effect.tapError((err) =>
                Effect.logError(
                  `workos.magic_start failed status=${err.status} code=${err.code} msg=${err.message}`
                )
              )
            )
            const pending =
              auth.sessionSecret.length > 0
                ? signPendingMagicEmail(email, auth.sessionSecret)
                : ""
            return yield* jsonResponse({
              ok: true,
              state: "sent",
              expires_in: 600,
              tries: 5,
              ...(pending.length > 0 ? { pending } : {})
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/auth/workos/magic/verify",
        (req) =>
          Effect.gen(function*() {
            if (!workos.enabled) {
              return yield* jsonError(503, "That login method isn't enabled here.")
            }
            if (auth.sessionSecret.length === 0) {
              return yield* jsonError(500, "OA_SESSION_SECRET is required for sign-in.")
            }
            const payload = yield* decodeJsonBody(MagicVerifyRequest, req)
            const rawEmail =
              typeof payload.email === "string" && payload.email.trim().length > 0
                ? payload.email.trim().toLowerCase()
                : typeof payload.pending === "string" && payload.pending.trim().length > 0
                  ? (verifyPendingMagicEmail(payload.pending.trim(), auth.sessionSecret) ?? "")
                  : ""
            if (!isValidEmail(rawEmail)) {
              return yield* jsonError(400, "Enter a valid email address or request a new code.")
            }
            const email = rawEmail
            const rateLimitActive = process.env["OA_DISABLE_RATE_LIMIT"] !== "1"
            if (rateLimitActive) {
              const emailLimit = yield* authRateLimitStore.checkMagicVerifyAllowed(email)
              if (!emailLimit.allowed) {
                const origin = resolveRequestOrigin(req)
                const detail = `Too many verification attempts for this email. Request a new code or retry after ${emailLimit.resetSeconds}s.`
                return HttpServerResponse.text(
                  JSON.stringify(
                    {
                      type: `${origin}/docs/api#errors`,
                      title: "Too Many Requests",
                      status: 429,
                      code: "rate_limit_exceeded",
                      detail,
                      error: detail,
                      instance: `${origin}/api/auth/workos/magic/verify`,
                      resolution: `Wait ${emailLimit.resetSeconds} seconds (see Retry-After) or request a new sign-in code.`,
                      documentation_url: `${origin}/docs/api`
                    },
                    null,
                    2
                  ) + "\n",
                  {
                    status: 429,
                    headers: {
                      "content-type": "application/problem+json; charset=utf-8",
                      "cache-control": "no-store",
                      ...formatRateLimitHeaders(emailLimit)
                    }
                  }
                )
              }
            }
            const digits = payload.code.replace(/\D/g, "")
            if (digits.length !== 6) {
              if (rateLimitActive) {
                yield* authRateLimitStore.recordMagicVerifyFailure(email)
              }
              return yield* jsonError(400, "Enter the 6-digit verification code from your email.")
            }
            const ipAddress = readClientIp(req)
            const ua = req.headers["user-agent"]
            const userAgent = typeof ua === "string" && ua.trim().length > 0 ? ua.trim() : undefined
            const user = yield* withWorkosMagicTimeout("magic_verify", (signal) =>
              workos.verifyMagicAuth({
                email,
                code: digits,
                ipAddress,
                userAgent,
                signal
              })
            ).pipe(
              Effect.tapError((err) =>
                Effect.gen(function*() {
                  yield* Effect.logError(
                    `workos.magic_verify failed status=${err.status} code=${err.code} msg=${err.message}`
                  )
                  // Record verification failure across short (10m) and durable hourly (1h) buckets
                  // for rejected codes (never penalize upstream 503/504 outages/timeouts).
                  if (
                    rateLimitActive &&
                    err.code !== "workos_timeout" &&
                    err.status !== 503 &&
                    err.status !== 504
                  ) {
                    yield* authRateLimitStore.recordMagicVerifyFailure(email)
                  }
                })
              )
            )
            if (rateLimitActive) {
              yield* authRateLimitStore.resetMagicVerify(email)
            }
            const fullName = [user.firstName, user.lastName]
              .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
              .join(" ")
            const principalData = {
              accountId: `wos_${user.id}`,
              kind: "person" as const,
              label: fullName || user.email,
              sessionId: generateSessionId(),
              workosUserId: user.id,
              email: user.email,
              organizationId: user.organizationId ?? undefined
            }
            const token = signSessionToken(principalData, auth.sessionSecret)
            const accessToken = signNativeAccessToken(principalData, auth.sessionSecret)
            const refreshToken = signNativeRefreshToken(principalData, auth.sessionSecret)
            const secure = isSecureCookieRequest(req)
            let nextPath = sanitizeReturnTo(payload.next)
            const creditSummary = yield* creditLedger.getAccountSummary(principalData.accountId)
            const creditsClaimRequired =
              !creditSummary.starterClaimed &&
              !creditSummary.starterCapReached &&
              creditSummary.balanceUsdMicros <= 0
            const isClaimTarget = nextPath === "/claim" || nextPath.startsWith("/claim?")
            if (
              creditLedger.enforceBalance &&
              creditsClaimRequired &&
              (nextPath === "/chat" || nextPath === "/")
            ) {
              nextPath = "/claim"
            } else if (isClaimTarget && !creditsClaimRequired) {
              nextPath = "/chat"
            }
            const res = yield* jsonResponse(
              {
                ok: true,
                next: nextPath,
                account: principalData.accountId,
                access_token: accessToken,
                refresh_token: refreshToken,
                expires_in: 3600,
                credits_claim_required: creditsClaimRequired,
                usd_credits_micros: creditSummary.balanceUsdMicros,
                user: {
                  id: user.id,
                  email: user.email,
                  label: fullName || user.email
                }
              },
              200,
              { "cache-control": "no-store" }
            )
            return applyCookies(res, [sessionCookieSpec(token, secure)])
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/auth/workos/exchange",
        (req) =>
          Effect.gen(function*() {
            if (!workos.enabled) {
              return yield* jsonError(503, "WorkOS is not configured.")
            }
            if (auth.sessionSecret.length === 0) {
              return yield* jsonError(500, "OA_SESSION_SECRET is required for sign-in.")
            }
            const payload = yield* decodeJsonBody(WorkOSExchangeRequest, req)
            const code = payload.code.trim()
            if (code.length === 0) {
              return yield* jsonError(400, "Missing authorization code.")
            }
            const codeVerifier =
              typeof payload.code_verifier === "string" && payload.code_verifier.trim().length > 0
                ? payload.code_verifier.trim()
                : undefined
            const ipAddress = readClientIp(req)
            const ua = req.headers["user-agent"]
            const userAgent = typeof ua === "string" && ua.trim().length > 0 ? ua.trim() : undefined
            const user = yield* workos.authenticateWithCode({
              code,
              codeVerifier,
              ipAddress,
              userAgent
            }).pipe(
              Effect.tapError((err) =>
                Effect.logError(
                  `workos.exchange failed status=${err.status} code=${err.code} msg=${err.message}`
                )
              )
            )
            const fullName = [user.firstName, user.lastName]
              .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
              .join(" ")
            const principalData = {
              accountId: `wos_${user.id}`,
              kind: "person" as const,
              label: fullName || user.email,
              sessionId: generateSessionId(),
              workosUserId: user.id,
              email: user.email,
              organizationId: user.organizationId ?? undefined
            }
            const token = signSessionToken(principalData, auth.sessionSecret)
            const accessToken = signNativeAccessToken(principalData, auth.sessionSecret)
            const refreshToken = signNativeRefreshToken(principalData, auth.sessionSecret)
            const secure = isSecureCookieRequest(req)
            const res = yield* jsonResponse(
              {
                ok: true,
                account: principalData.accountId,
                access_token: accessToken,
                refresh_token: refreshToken,
                expires_in: 3600,
                user: {
                  id: user.id,
                  email: user.email,
                  label: fullName || user.email
                }
              },
              200,
              { "cache-control": "no-store" }
            )
            return applyCookies(res, [sessionCookieSpec(token, secure)])
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/auth/refresh",
        (req) =>
          Effect.gen(function*() {
            const origin = resolveRequestOrigin(req)
            const invalidRefreshPayload = (detail: string) =>
              problemDetailsResponse({
                origin,
                status: 400,
                code: "invalid_request",
                title: "Invalid request",
                detail,
                instance: `${origin}/api/auth/refresh`,
                resolution:
                  'Send Content-Type: application/json with {"refresh_token":"<token>"} obtained from sign-in or exchange.'
              })

            if (auth.sessionSecret.length === 0) {
              return yield* jsonError(500, "OA_SESSION_SECRET is required.")
            }
            const rawJson = yield* req.json.pipe(Effect.result)
            if (
              rawJson._tag === "Failure" ||
              typeof rawJson.success !== "object" ||
              rawJson.success === null ||
              Array.isArray(rawJson.success)
            ) {
              return invalidRefreshPayload(
                "Request body must be a valid JSON object containing a non-empty 'refresh_token' string."
              )
            }
            const rec = rawJson.success as Record<string, unknown>
            const rawRefreshToken = rec["refresh_token"]
            if (typeof rawRefreshToken !== "string" || rawRefreshToken.trim().length === 0) {
              return invalidRefreshPayload(
                "Missing or invalid 'refresh_token' field in request body."
              )
            }
            const principal = verifyRefreshToken(rawRefreshToken.trim(), auth.sessionSecret)
            if (!principal) {
              return problemDetailsResponse({
                origin,
                status: 401,
                code: "invalid_token",
                title: "Authentication required",
                detail: "Refresh token is invalid or expired. Log in again.",
                instance: `${origin}/api/auth/refresh`,
                resolution: `Re-authenticate to obtain a fresh refresh token. See ${origin}/auth.md.`
              })
            }
            const sid = resolvePrincipalSessionId(principal)
            if (syncTokens.isSessionRevoked(sid)) {
              return problemDetailsResponse({
                origin,
                status: 401,
                code: "session_revoked",
                title: "Authentication required",
                detail: "Session has been revoked. Log in again.",
                instance: `${origin}/api/auth/refresh`,
                resolution: `Re-authenticate to obtain a new session. See ${origin}/auth.md.`
              })
            }
            const principalData = {
              accountId: principal.accountId,
              kind: principal.kind,
              label: principal.label,
              sessionId: sid,
              workosUserId: principal.workosUserId,
              email: principal.email,
              organizationId: principal.organizationId
            }
            const accessToken = signNativeAccessToken(principalData, auth.sessionSecret)
            const refreshToken = signNativeRefreshToken(principalData, auth.sessionSecret)
            return yield* jsonResponse(
              {
                ok: true,
                account: principal.accountId,
                access_token: accessToken,
                refresh_token: refreshToken,
                expires_in: 3600
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "GET",
        "/api/auth/login",
        (req) =>
          Effect.gen(function*() {
            if (!workos.enabled) {
              return yield* jsonError(
                503,
                "WorkOS AuthKit is not configured. Set WORKOS_API_KEY and WORKOS_CLIENT_ID."
              )
            }
            if (auth.sessionSecret.length === 0) {
              return yield* jsonError(500, "OA_SESSION_SECRET is required for OAuth sign-in.")
            }
            const url = new URL(req.url, "http://localhost")
            const returnTo = sanitizeReturnTo(
              url.searchParams.get("return_to") ?? url.searchParams.get("next")
            )
            const screenHintRaw = url.searchParams.get("screen_hint")
            const screenHint =
              screenHintRaw === "sign-up" || screenHintRaw === "sign-in"
                ? screenHintRaw
                : undefined
            const origin = resolveRequestOrigin(req)
            const secure = isSecureCookieRequest(req)
            const configuredRedirectUri = (process.env["WORKOS_REDIRECT_URI"] ?? "").trim()
            let redirectUri = `${origin}/api/auth/workos/callback`
            if (configuredRedirectUri) {
              try {
                if (new URL(configuredRedirectUri).origin === origin) {
                  redirectUri = configuredRedirectUri
                }
              } catch {
                // ignore malformed WORKOS_REDIRECT_URI and keep same-origin callback
              }
            }
            const nonce = randomBytes(16).toString("hex")
            const state = signOAuthState({ nonce, returnTo }, auth.sessionSecret)
            const authorizeUrl = yield* workos.getAuthKitUrl({
              redirectUri,
              state,
              screenHint
            })
            return redirectResponse(authorizeUrl, [oauthStateCookieSpec(state, secure)])
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/auth/workos/action",
        (req) =>
          Effect.gen(function*() {
            const sigHeader = req.headers["workos-signature"]
            if (typeof sigHeader !== "string" || sigHeader.trim().length === 0) {
              yield* Effect.logWarning("workos.action missing WorkOS-Signature header")
              return yield* jsonError(401, "Missing WorkOS-Signature.")
            }
            const rawBody = yield* req.text.pipe(
              Effect.mapError(() => new WorkOSError("Failed to read Action body", 400, "bad_body"))
            )
            const signed = yield* workos.handleAction({ rawBody, sigHeader: sigHeader.trim() }).pipe(
              Effect.tapError((err) =>
                Effect.logError(`workos.action failed status=${err.status} code=${err.code} msg=${err.message}`)
              )
            )
            yield* Effect.logInfo(
              `workos.action ok object=${signed.object} verdict=${signed.payload.verdict}`
            )
            return yield* jsonResponse(signed, 200)
          }).pipe(
            Effect.catch((err) => {
              if (err instanceof WorkOSError) {
                const status =
                  err.status === 503
                    ? 503
                    : err.status === 400
                      ? 400
                      : 401
                return jsonError(status, err.message)
              }
              return mapAnyError(err)
            })
          )
      ),

      HttpRouter.route(
        "POST",
        "/api/auth/workos/webhook",
        (req) =>
          Effect.gen(function*() {
            const sigHeader = req.headers["workos-signature"]
            if (typeof sigHeader !== "string" || sigHeader.trim().length === 0) {
              yield* Effect.logWarning("workos.webhook missing WorkOS-Signature header")
              return yield* jsonError(401, "Missing WorkOS-Signature.")
            }
            const rawBody = yield* req.text.pipe(
              Effect.mapError(() => new WorkOSError("Failed to read Webhook body", 400, "bad_body"))
            )
            const ev = yield* workos.verifyWebhook({ rawBody, sigHeader: sigHeader.trim() }).pipe(
              Effect.tapError((err) =>
                Effect.logError(`workos.webhook failed status=${err.status} code=${err.code} msg=${err.message}`)
              )
            )
            yield* Effect.logInfo(`workos.webhook ok id=${ev.id} event=${ev.event}`)
            return yield* jsonResponse({ ok: true, id: ev.id, event: ev.event }, 200)
          }).pipe(
            Effect.catch((err) => {
              if (err instanceof WorkOSError) {
                const status = err.status === 503 ? 503 : 401
                return jsonError(status, err.message)
              }
              return mapAnyError(err)
            })
          )
      ),

      HttpRouter.route(
        "GET",
        "/api/auth/workos/callback",
        (req) =>
          Effect.gen(function*() {
            if (!workos.enabled) {
              return yield* jsonError(503, "WorkOS AuthKit is not configured.")
            }
            const secure = isSecureCookieRequest(req)
            const clearState = oauthStateCookieSpec("", secure, 0)
            const clearGhPkce = ghPkceCookieSpec("", secure, 0)
            const url = new URL(req.url, "http://localhost")
            const errMsg = url.searchParams.get("error_description") ?? url.searchParams.get("error")
            const connectCode = (url.searchParams.get("connect_code") ?? "").trim()
            const pkceCookie = auth.readCookie(req.headers, GH_PKCE_COOKIE_NAME)

            // Handle WorkOS Pipes PKCE GitHub connection callback (direct redirect, no interstitial).
            if (connectCode.length > 0 || (pkceCookie && !url.searchParams.get("code"))) {
              const verifiedPkce = pkceCookie ? verifyOAuthState(pkceCookie, auth.sessionSecret) : null
              const targetNext = sanitizeReturnTo(verifiedPkce?.returnTo, "/chat")
              const nativeTarget = isAllowedNativeGitHubCallback(verifiedPkce?.nativeRedirectUri)
              if (errMsg || !connectCode || !verifiedPkce) {
                yield* Effect.logWarning(
                  `workos.pipes_callback failed err=${errMsg ?? "missing_code_or_pkce"}`
                )
                if (nativeTarget) {
                  return nativeGitHubDoneResponse(nativeTarget, {
                    connected: false,
                    error: "github_link_failed",
                    cookies: [clearGhPkce]
                  })
                }
                return redirectResponse(targetNext, [clearGhPkce])
              }
              const principal = yield* authenticate(req).pipe(Effect.orElseSucceed(() => null))
              const resolvedWorkosUserId = verifiedPkce.workosUserId ?? principal?.workosUserId
              const pipesState = (url.searchParams.get("state") ?? "").trim() || undefined
              if (workos.finishGitHubConnection) {
                const finished = yield* workos
                  .finishGitHubConnection({
                    connectCode,
                    codeVerifier: verifiedPkce.nonce,
                    state: pipesState,
                    userId: resolvedWorkosUserId
                  })
                  .pipe(
                    Effect.as(true),
                    Effect.tapError((err) =>
                      Effect.logError(
                        `workos.pipes_finish failed status=${err.status} code=${err.code} msg=${err.message}`
                      )
                    ),
                    Effect.catch(() => Effect.succeed(false))
                  )
                if (!finished) {
                  if (nativeTarget) {
                    return nativeGitHubDoneResponse(nativeTarget, {
                      connected: false,
                      error: "github_link_failed",
                      cookies: [clearGhPkce]
                    })
                  }
                  return redirectResponse("/login?error=github_link_failed", [clearGhPkce])
                }
              }
              yield* Effect.logInfo(
                `workos.pipes_callback ok next=${targetNext} native=${Boolean(nativeTarget)}`
              )
              if (nativeTarget) {
                let claimed = false
                let login: string | null = null
                if (
                  targetNext.includes("auto_claim=1") &&
                  verifiedPkce.accountId &&
                  resolvedWorkosUserId
                ) {
                  const res = yield* autoClaimStarterForNative({
                    accountId: verifiedPkce.accountId,
                    workosUserId: resolvedWorkosUserId,
                    organizationId: verifiedPkce.organizationId ?? principal?.organizationId,
                    label: verifiedPkce.label ?? principal?.label,
                    email: verifiedPkce.email ?? principal?.email
                  })
                  claimed = res.claimed
                  login = res.login
                }
                return nativeGitHubDoneResponse(nativeTarget, {
                  connected: true,
                  claimed,
                  login,
                  cookies: [clearGhPkce]
                })
              }
              return redirectResponse(targetNext, [clearGhPkce])
            }

            // Handle RFC 8252 native desktop loopback OAuth bridge (Linux / Windows).
            // The authorization code is PKCE S256-bound to the local client's in-memory code_verifier
            // and the state carries a 256-bit random nonce verified by the local loopback listener.
            const rawStateParam = (url.searchParams.get("state") ?? "").trim()
            const loopbackMatch = /^oa_loopback:([1-9][0-9]{3,4}):([A-Za-z0-9_-]{24,128})$/.exec(
              rawStateParam
            )
            if (loopbackMatch) {
              const port = Number(loopbackMatch[1])
              if (Number.isInteger(port) && port >= 1024 && port <= 65535) {
                const loopbackUrl = new URL(`http://127.0.0.1:${port}/auth/callback`)
                loopbackUrl.searchParams.set("state", rawStateParam)
                const cbCode = (url.searchParams.get("code") ?? "").trim()
                if (cbCode.length > 0) {
                  loopbackUrl.searchParams.set("code", cbCode)
                }
                const rawErr = url.searchParams.get("error")
                const rawErrDesc = url.searchParams.get("error_description")
                if (rawErr) loopbackUrl.searchParams.set("error", rawErr)
                if (rawErrDesc) loopbackUrl.searchParams.set("error_description", rawErrDesc)
                return HttpServerResponse.empty({
                  status: 302,
                  headers: {
                    location: loopbackUrl.toString(),
                    "cache-control": "no-store",
                    "referrer-policy": "no-referrer"
                  }
                })
              }
            }

            if (errMsg) {
              yield* Effect.logError(`workos.callback provider_error=${errMsg}`)
              return redirectResponse("/login?error=oauth_failed", [clearState])
            }
            const code = (url.searchParams.get("code") ?? "").trim()
            const stateParam = rawStateParam
            const stateCookie = auth.readCookie(req.headers, OAUTH_STATE_COOKIE_NAME)
            if (!code || !stateParam || !stateCookie || stateParam !== stateCookie) {
              yield* Effect.logWarning(
                `workos.callback state_mismatch hasCode=${Boolean(code)} hasState=${Boolean(stateParam)} hasCookie=${Boolean(stateCookie)} eq=${stateParam === stateCookie}`
              )
              return redirectResponse("/login?error=oauth_failed", [clearState])
            }
            const verifiedState = verifyOAuthState(stateParam, auth.sessionSecret)
            if (!verifiedState) {
              yield* Effect.logWarning("workos.callback state_expired")
              return redirectResponse("/login?error=oauth_failed", [clearState])
            }
            const ipAddress = readClientIp(req)
            const ua = req.headers["user-agent"]
            const userAgent = typeof ua === "string" && ua.trim().length > 0 ? ua.trim() : undefined
            const user = yield* workos.authenticateWithCode({ code, ipAddress, userAgent }).pipe(
              Effect.tapError((err) =>
                Effect.logError(
                  `workos.callback exchange_failed status=${err.status} code=${err.code} msg=${err.message}`
                )
              ),
              Effect.catch(() => Effect.succeed(null))
            )
            if (!user) {
              return redirectResponse("/login?error=oauth_exchange_failed", [clearState])
            }
            const fullName = [user.firstName, user.lastName]
              .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
              .join(" ")
            const accountId = `wos_${user.id}`
            const token = signSessionToken(
              {
                accountId,
                kind: "person",
                label: fullName || user.email,
                workosUserId: user.id,
                email: user.email,
                organizationId: user.organizationId ?? undefined
              },
              auth.sessionSecret
            )
            let redirectTarget = sanitizeReturnTo(verifiedState.returnTo)
            const isClaimRedirect =
              redirectTarget === "/claim" || redirectTarget.startsWith("/claim?")
            if (
              creditLedger.enforceBalance &&
              (redirectTarget === "/chat" || redirectTarget === "/" || isClaimRedirect)
            ) {
              const creditSummary = yield* creditLedger.getAccountSummary(accountId)
              const creditsClaimRequired =
                !creditSummary.starterClaimed &&
                !creditSummary.starterCapReached &&
                creditSummary.balanceUsdMicros <= 0
              if (creditsClaimRequired) {
                redirectTarget = "/claim"
              } else if (isClaimRedirect) {
                redirectTarget = "/chat"
              }
            }
            yield* Effect.logInfo(`workos.callback ok userId=${user.id} next=${redirectTarget}`)
            return redirectResponse(redirectTarget, [
              sessionCookieSpec(token, secure),
              clearState
            ])
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "GET",
        "/api/auth/github/connect",
        (req) =>
          Effect.gen(function*() {
            if (!ghStore.oauthConfigured && !workos.enabled) {
              return yield* jsonError(503, "GitHub integration is not configured.")
            }
            const url = new URL(req.url, "http://localhost")
            const returnTo = sanitizeReturnTo(url.searchParams.get("return_to"))
            const principal = yield* authenticate(req).pipe(Effect.orElseSucceed(() => null))
            if (!principal || (!principal.workosUserId && auth.mode === "required")) {
              const chain = `/api/auth/github/connect?return_to=${encodeURIComponent(returnTo)}`
              return redirectResponse(`/login?next=${encodeURIComponent(chain)}`)
            }
            const origin = resolveRequestOrigin(req)
            const secure = isSecureCookieRequest(req)
            if (workos.enabled && principal.workosUserId) {
              // Use WorkOS Pipes PKCE with our registered WorkOS callback URI so WorkOS
              // returns an immediate 302 straight to GitHub without showing its intermediate
              // "Connect your GitHub account" interstitial screen.
              const redirectUri =
                (process.env["WORKOS_REDIRECT_URI"] ?? "").trim() ||
                `${origin}/api/auth/workos/callback`
              const verifier = randomBytes(32).toString("base64url")
              const challenge = createHash("sha256").update(verifier).digest("base64url")
              const pkceAuthorizeUrl = yield* workos
                .getGitHubAuthorizeUrl({
                  userId: principal.workosUserId,
                  organizationId: principal.organizationId,
                  returnTo: redirectUri,
                  codeChallenge: challenge,
                  codeChallengeMethod: "S256"
                })
                .pipe(Effect.catch(() => Effect.succeed(null)))
              if (pkceAuthorizeUrl !== null) {
                const pkceToken = signOAuthState(
                  { nonce: verifier, returnTo },
                  auth.sessionSecret
                )
                return redirectResponse(pkceAuthorizeUrl, [ghPkceCookieSpec(pkceToken, secure)])
              }
              // Fallback for non-registered preview/localhost origins
              const authorizeUrl = yield* workos.getGitHubAuthorizeUrl({
                userId: principal.workosUserId,
                organizationId: principal.organizationId,
                returnTo: `${origin}${returnTo}`
              })
              return redirectResponse(authorizeUrl)
            }
            if (ghStore.oauthConfigured) {
              const state = signOAuthState(
                { nonce: randomBytes(16).toString("hex"), returnTo },
                auth.sessionSecret
              )
              const authorizeUrl = yield* ghStore.buildAuthorizeUrl({ state })
              return redirectResponse(authorizeUrl, [
                ghStateCookieSpec(state, origin.startsWith("https://"))
              ])
            }
            const chain = `/api/auth/github/connect?return_to=${encodeURIComponent(returnTo)}`
            return redirectResponse(`/login?next=${encodeURIComponent(chain)}`)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route("POST", "/api/auth/github/connect", handleGitHubConnectJson),
      HttpRouter.route("POST", "/api/integrations/github/connect", handleGitHubConnectJson),
      HttpRouter.route(
        "GET",
        "/api/auth/github/native-start",
        (req) =>
          Effect.gen(function*() {
            const url = new URL(req.url, "http://localhost")
            const rawToken = (url.searchParams.get("token") ?? "").trim()
            const verified =
              rawToken.length > 0 && auth.sessionSecret.length > 0
                ? verifyOAuthState(rawToken, auth.sessionSecret)
                : null
            const nativeTarget = isAllowedNativeGitHubCallback(verified?.nativeRedirectUri)
            if (!verified || !verified.workosUserId || !nativeTarget || !workos.enabled) {
              if (nativeTarget) {
                return nativeGitHubDoneResponse(nativeTarget, {
                  connected: false,
                  error: "github_handoff_expired"
                })
              }
              return redirectResponse("/login?error=github_link_failed")
            }
            const origin = resolveRequestOrigin(req)
            const secure = isSecureCookieRequest(req)
            const returnTo = sanitizeReturnTo(verified.returnTo, "/claim?auto_claim=1")
            const configuredRedirectUri = (process.env["WORKOS_REDIRECT_URI"] ?? "").trim()
            let redirectUri = `${origin}/api/auth/workos/callback`
            if (configuredRedirectUri) {
              try {
                if (new URL(configuredRedirectUri).origin === origin) {
                  redirectUri = configuredRedirectUri
                }
              } catch {
                // ignore malformed WORKOS_REDIRECT_URI and keep same-origin callback
              }
            }
            const verifier = randomBytes(32).toString("base64url")
            const challenge = createHash("sha256").update(verifier).digest("base64url")
            const pkceAuthorizeUrl = yield* workos
              .getGitHubAuthorizeUrl({
                userId: verified.workosUserId,
                organizationId: verified.organizationId,
                returnTo: redirectUri,
                codeChallenge: challenge,
                codeChallengeMethod: "S256"
              })
              .pipe(Effect.catch(() => Effect.succeed(null)))
            if (pkceAuthorizeUrl !== null) {
              const pkceToken = signOAuthState(
                {
                  nonce: verifier,
                  returnTo,
                  nativeRedirectUri: nativeTarget,
                  accountId: verified.accountId,
                  workosUserId: verified.workosUserId,
                  organizationId: verified.organizationId,
                  email: verified.email,
                  label: verified.label
                },
                auth.sessionSecret
              )
              return redirectResponse(pkceAuthorizeUrl, [ghPkceCookieSpec(pkceToken, secure)])
            }
            // Fallback for non-registered preview/localhost origins where PKCE returnTo is rejected:
            // use non-PKCE WorkOS Pipes returning to our HTTPS native-complete trampoline.
            const completeToken = signOAuthState(
              {
                nonce: randomBytes(16).toString("hex"),
                returnTo,
                nativeRedirectUri: nativeTarget,
                accountId: verified.accountId,
                workosUserId: verified.workosUserId,
                organizationId: verified.organizationId,
                email: verified.email,
                label: verified.label
              },
              auth.sessionSecret
            )
            const fallbackReturnTo = `${origin}/api/auth/github/native-complete?token=${encodeURIComponent(completeToken)}`
            const authorizeUrl = yield* workos.getGitHubAuthorizeUrl({
              userId: verified.workosUserId,
              organizationId: verified.organizationId,
              returnTo: fallbackReturnTo
            })
            return redirectResponse(authorizeUrl)
          }).pipe(Effect.catch(mapAnyError))
      ),
      HttpRouter.route(
        "GET",
        "/api/auth/github/native-complete",
        (req) =>
          Effect.gen(function*() {
            const url = new URL(req.url, "http://localhost")
            const rawToken = (url.searchParams.get("token") ?? "").trim()
            const verified =
              rawToken.length > 0 && auth.sessionSecret.length > 0
                ? verifyOAuthState(rawToken, auth.sessionSecret)
                : null
            const nativeTarget = isAllowedNativeGitHubCallback(verified?.nativeRedirectUri)
            if (!verified || !nativeTarget) {
              return redirectResponse("/login?error=github_link_failed")
            }
            const returnTo = sanitizeReturnTo(verified.returnTo, "/claim?auto_claim=1")
            let claimed = false
            let login: string | null = null
            if (returnTo.includes("auto_claim=1") && verified.accountId && verified.workosUserId) {
              const res = yield* autoClaimStarterForNative({
                accountId: verified.accountId,
                workosUserId: verified.workosUserId,
                organizationId: verified.organizationId,
                label: verified.label,
                email: verified.email
              })
              claimed = res.claimed
              login = res.login
            }
            return nativeGitHubDoneResponse(nativeTarget, {
              connected: true,
              claimed,
              login
            })
          }).pipe(Effect.catch(mapAnyError))
      ),
      HttpRouter.route("GET", "/auth/github/callback", handleGitHubOAuthCallback),
      HttpRouter.route("GET", "/api/auth/github/callback", handleGitHubOAuthCallback),

      HttpRouter.route(
        "GET",
        "/api/credits/status",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const status = yield* resolveCreditStatusForPrincipal(principal)
            return yield* jsonResponse(status, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/credits/claim",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const identity = yield* resolveVerifiedGitHubIdentity(principal)
            if (identity === null || !identity.id) {
              const status = yield* resolveCreditStatusForPrincipal(principal)
              return yield* jsonResponse(
                {
                  ok: false,
                  code: "github_required",
                  error: `Connect your GitHub account to claim $${STARTER_CREDIT_DOLLARS} of credits.`,
                  status
                },
                400,
                { "cache-control": "no-store" }
              )
            }
            if (identity.createdAtMs === null || identity.createdAtMs <= 0) {
              const status = yield* resolveCreditStatusForPrincipal(principal)
              return yield* jsonResponse(
                {
                  ok: false,
                  code: "github_profile_unverified",
                  error: "Unable to verify your GitHub account creation date. Please reconnect GitHub and try again.",
                  status
                },
                400,
                { "cache-control": "no-store" }
              )
            }
            const claimRes = yield* creditLedger.claimGitHubStarter({
              accountId: principal.accountId,
              githubUserId: identity.id,
              githubLogin: identity.login,
              githubCreatedAtMs: identity.createdAtMs
            })
            const status = yield* resolveCreditStatusForPrincipal(principal)
            if (!claimRes.ok) {
              const httpStatus =
                claimRes.code === "github_already_claimed" ||
                claimRes.code === "starter_cap_reached"
                  ? 409
                  : claimRes.code === "github_account_too_new"
                    ? 403
                    : 400
              return yield* jsonResponse(
                {
                  ok: false,
                  code: claimRes.code ?? "claim_failed",
                  error: claimRes.message ?? `Unable to claim $${STARTER_CREDIT_DOLLARS} starter credits.`,
                  status
                },
                httpStatus,
                { "cache-control": "no-store" }
              )
            }
            return yield* jsonResponse(
              {
                ok: true,
                alreadyClaimedBySelf: claimRes.alreadyClaimedBySelf,
                status
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/auth/github/disconnect",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            if (workos.enabled && principal.workosUserId) {
              yield* workos
                .disconnectGitHub({
                  userId: principal.workosUserId,
                  organizationId: principal.organizationId
                })
                .pipe(Effect.ignore)
            }
            yield* ghStore.remove(principal.accountId)
            return yield* jsonResponse({ ok: true })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "GET",
        "/api/auth/logout",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req).pipe(Effect.orElseSucceed(() => null))
            if (principal && principal.authMethod !== "dev_local") {
              const sid = resolvePrincipalSessionId(principal)
              yield* syncTokens.revokeSession(principal.accountId, sid).pipe(
                Effect.catch((err) =>
                  Effect.logWarning(`auth.logout revoke_failed sid=${sid} msg=${String(err)}`)
                )
              )
            }
            const origin = resolveRequestOrigin(req)
            return redirectResponse("/", [clearSessionCookieSpec(origin.startsWith("https://"))])
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/auth/logout",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req).pipe(Effect.orElseSucceed(() => null))
            if (principal && principal.authMethod !== "dev_local") {
              const sid = resolvePrincipalSessionId(principal)
              yield* syncTokens.revokeSession(principal.accountId, sid).pipe(
                Effect.catch((err) =>
                  Effect.logWarning(`auth.logout revoke_failed sid=${sid} msg=${String(err)}`)
                )
              )
            }
            const origin = resolveRequestOrigin(req)
            const res = yield* jsonResponse({ ok: true }, 200, { "cache-control": "no-store" })
            return applyCookies(res, [clearSessionCookieSpec(origin.startsWith("https://"))])
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/auth/revoke",
        (req) =>
          Effect.gen(function*() {
            const origin = resolveRequestOrigin(req)
            const invalidRevokeRequest = (detail: string) =>
              problemDetailsResponse({
                origin,
                status: 400,
                code: "invalid_request",
                title: "Invalid request",
                detail,
                instance: `${origin}/api/auth/revoke`,
                resolution:
                  'Send application/x-www-form-urlencoded ("token=<token>") or application/json ({"token":"<token>"}) to revoke an access or refresh token per RFC 7009.'
              })

            const rawBody = yield* req.text.pipe(Effect.orElseSucceed(() => ""))
            const contentType = (req.headers["content-type"] ?? "").toLowerCase()
            let token: string | null = null
            let tokenTypeHint: string | null = null

            if (contentType.includes("application/x-www-form-urlencoded")) {
              const params = new URLSearchParams(rawBody)
              token = params.get("token")
              tokenTypeHint = params.get("token_type_hint")
            } else if (
              contentType.includes("application/json") ||
              rawBody.trim().startsWith("{")
            ) {
              try {
                const parsed: unknown = JSON.parse(rawBody)
                if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
                  return invalidRevokeRequest("Request body must be a JSON object with a non-empty 'token' string.")
                }
                const rec = parsed as Record<string, unknown>
                if (rec["token"] !== undefined && typeof rec["token"] !== "string") {
                  return invalidRevokeRequest("The 'token' parameter must be a string.")
                }
                token = typeof rec["token"] === "string" ? rec["token"] : null
                tokenTypeHint =
                  typeof rec["token_type_hint"] === "string" ? rec["token_type_hint"] : null
              } catch {
                return invalidRevokeRequest("Request body must be valid JSON or application/x-www-form-urlencoded.")
              }
            } else if (rawBody.includes("=")) {
              const params = new URLSearchParams(rawBody)
              token = params.get("token")
              tokenTypeHint = params.get("token_type_hint")
            }

            const cleanToken = typeof token === "string" ? token.trim() : ""
            if (cleanToken.length === 0) {
              return invalidRevokeRequest("Missing or empty 'token' parameter.")
            }

            // RFC 7009 §2.1: honor optional token_type_hint first, then check all supported token formats.
            let revocationTarget: { readonly accountId: string; readonly sid: string } | null = null
            if (auth.sessionSecret.length > 0) {
              const tryRefresh = () => {
                const p = verifyRefreshToken(cleanToken, auth.sessionSecret)
                return p
                  ? { accountId: p.accountId, sid: resolvePrincipalSessionId(p) }
                  : null
              }
              const trySessionOrAccess = () => {
                const p = verifySessionToken(cleanToken, auth.sessionSecret)
                return p
                  ? { accountId: p.accountId, sid: resolvePrincipalSessionId(p) }
                  : null
              }
              const tryMcpToken = () => {
                const check = verifyMcpAccessToken(cleanToken, auth.sessionSecret)
                return check.status === "ok"
                  ? { accountId: check.payload.accountId, sid: check.payload.sessionId }
                  : null
              }
              revocationTarget =
                tokenTypeHint === "refresh_token"
                  ? tryRefresh() ?? trySessionOrAccess() ?? tryMcpToken()
                  : trySessionOrAccess() ?? tryRefresh() ?? tryMcpToken()
            }

            if (revocationTarget === null) {
              const bearerPrincipal = yield* auth
                .resolveHeaders({ authorization: `Bearer ${cleanToken}` }, "POST")
                .pipe(Effect.orElseSucceed(() => null))
              if (bearerPrincipal && bearerPrincipal.authMethod === "bearer") {
                revocationTarget = {
                  accountId: bearerPrincipal.accountId,
                  sid: resolvePrincipalSessionId(bearerPrincipal)
                }
              }
            }

            if (revocationTarget !== null) {
              const { accountId, sid } = revocationTarget
              yield* syncTokens.revokeSession(accountId, sid).pipe(
                Effect.catch((err) =>
                  Effect.logWarning(`auth.revoke failed sid=${sid} msg=${String(err)}`)
                )
              )
            }

            // RFC 7009 §2.2: return 200 for both revoked valid tokens and unrecognized/already-expired tokens
            return yield* jsonResponse({ ok: true }, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "GET",
        "/api/v1/conversations",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const url = new URL(req.url, "http://localhost")
            const archivedParam = url.searchParams.get("archived")
            const includeArchivedParam = url.searchParams.get("includeArchived")
            const includeArchived =
              archivedParam === "true" ||
              archivedParam === "1" ||
              includeArchivedParam === "true" ||
              includeArchivedParam === "1"
            const nonEmptyOnly = url.searchParams.get("nonEmpty") === "true"
            const limitRaw = Number(url.searchParams.get("limit") ?? "100")
            const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 500) : 100
            const teamId = (url.searchParams.get("teamId") ?? "").trim() || undefined
            const projectId = (url.searchParams.get("projectId") ?? "").trim() || undefined
            if (teamId !== undefined && store.mode === "memory") {
              const team = yield* teamProjectStore.getTeam(principal.accountId, teamId)
              if (team === null) {
                return yield* jsonResponse({
                  schema: CC_CONV_LIST_SCHEMA,
                  conversations: []
                })
              }
            }
            const fetchLimit = nonEmptyOnly ? Math.min(250, Math.max(limit * 2, 100)) : limit
            const conversations = yield* store.listConversations(principal.accountId, {
              includeArchived,
              limit: fetchLimit,
              teamId,
              projectId
            })
            const nowMs = Date.now()
            yield* reapStaleConversations(store, principal.accountId, conversations, nowMs)
            const sanitized = conversations.map((c) => sanitizeStaleConversation(c, nowMs))
            const cleanedConversations = nonEmptyOnly
              ? sanitized.filter((c) => isNonEmptyConversation(c, { nowMs })).slice(0, limit)
              : sanitized
            return yield* jsonResponse({
              schema: CC_CONV_LIST_SCHEMA,
              conversations: cleanedConversations
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/v1/conversations",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const payload = yield* decodeJsonBody(CreateConversationRequest, req).pipe(
              Effect.orElseSucceed(() => ({} as CreateConversationRequest))
            )
            const conversation = yield* store.createConversation(principal.accountId, payload)
            return yield* jsonResponse({ schema: CC_CONV_DETAIL_SCHEMA, conversation }, 201)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/internal/sandbox/events",
        (req) =>
          Effect.gen(function*() {
            if (!verifySandboxBridgeToken(req)) {
              return yield* jsonError(401, "Unauthorized sandbox callback")
            }
            const payload = yield* decodeJsonBody(SandboxEventsIngestRequest, req)
            const accountId = payload.accountId.trim()
            const conversation = payload.conversation.trim()
            const turn = payload.turn.trim()
            const operation = payload.operation.trim()
            if (
              accountId.length === 0 ||
              conversation.length === 0 ||
              !/^[a-zA-Z0-9._-]{1,64}$/.test(conversation) ||
              turn.length === 0 ||
              operation.length === 0
            ) {
              return yield* jsonError(400, "Invalid sandbox event ingest payload")
            }
            const reply = yield* store.applySync(accountId, {
              operation,
              conversation,
              turn,
              compute: "sandbox",
              costMsat: 0,
              model: payload.model,
              sourceDevice: "sandbox",
              workspace: payload.workspace,
              title: payload.title,
              events: [...payload.events]
            })
            // In Convex mode, snapshots:applySyncInternal already deducts managed cloud turn credits
            // atomically inside the same ACID mutation. In memory mode (tests / non-Convex deployments),
            // mirror that deduction here on non-replayed terminal callbacks.
            if (
              !reply.replayed &&
              creditLedger.mode === "memory" &&
              isManagedProviderAccountId(payload.providerAccountId)
            ) {
              const terminalEv = payload.events.find(
                (ev) =>
                  (ev.kind === "completed" && ev.failed !== true) ||
                  ev.kind === "cancelled"
              )
              if (terminalEv) {
                const convHistory = yield* store
                  .listEvents(accountId, conversation, 0, 500)
                  .pipe(Effect.orElseSucceed(() => []))
                const turnRows = convHistory.filter((row) => row.turn === turn)
                const usageEvents: Array<{
                  readonly input: number
                  readonly output: number
                  readonly cacheRead?: number | undefined
                  readonly reasoning?: number | undefined
                }> = []
                let streamedTextChars = 0
                let completionText = ""
                let userPromptChars = 0
                for (const row of turnRows.length > 0 ? turnRows : payload.events) {
                  if (row.usage) {
                    usageEvents.push(row.usage)
                  }
                  const rowText = row.text ?? ""
                  if (row.kind === "user_message" && rowText.length > userPromptChars) {
                    userPromptChars = rowText.length
                  } else if (row.kind === "text_delta" || row.kind === "thinking_delta") {
                    streamedTextChars += rowText.length
                  } else if (row.kind === "completed" && rowText.length > completionText.length) {
                    completionText = rowText
                  }
                }
                const effModel = payload.model || "google/gemini-4-neon"
                const stopReason =
                  terminalEv.stopReason ||
                  (terminalEv.kind === "cancelled" ? "stopped" : "finished")
                const breakdown = computeCloudTurnCostBreakdown({
                  model: effModel,
                  usageEvents,
                  completionText,
                  streamedTextChars,
                  userPromptChars,
                  isCancelled: terminalEv.kind === "cancelled"
                })
                if (breakdown.costMicros > 0) {
                  const deductRes = yield* creditLedger
                    .deduct({
                      accountId,
                      amountMicros: breakdown.costMicros,
                      reason: `sandbox_turn:${turn}`,
                      model: effModel,
                      conversationId: conversation,
                      turnId: turn,
                      stopReason,
                      inputTokens: breakdown.inputTokens,
                      outputTokens: breakdown.outputTokens,
                      cachedTokens: breakdown.cachedTokens,
                      reasoningTokens: breakdown.reasoningTokens
                    })
                    .pipe(Effect.orElseSucceed(() => null))
                  if (deductRes && deductRes.deductedMicros > 0 && !breakdown.hadUsageEvents) {
                    yield* store
                      .appendEvent(accountId, {
                        conversation,
                        turn,
                        event: {
                          kind: "usage",
                          usage: {
                            input: breakdown.inputTokens,
                            output: breakdown.outputTokens,
                            cacheRead: breakdown.cachedTokens,
                            cacheWrite: 0,
                            reasoning: breakdown.reasoningTokens,
                            costUsdMicros: deductRes.deductedMicros
                          },
                          stopReason:
                            terminalEv.kind === "cancelled" ? stopReason : undefined
                        },
                        compute: "sandbox",
                        model: effModel,
                        costMsat: usdMicrosToCostMsat(deductRes.deductedMicros),
                        sourceDevice: "sandbox",
                        workspace: payload.workspace
                      })
                      .pipe(Effect.ignore)
                  }
                }
              }
            }
            if (providerAccountServiceOpt._tag === "Some") {
              for (const ev of payload.events) {
                if (ev.kind !== "failed") continue
                const limit = parseUsageLimitFromCloudEvent(ev)
                if (limit?.providerAccountId) {
                  yield* providerAccountServiceOpt.value
                    .markAccountStatus(accountId, limit.providerAccountId, {
                      status: "rate_limited",
                      statusDetail: limit.message,
                      ...(limit.resetAtMs !== undefined ? { resetAtMs: limit.resetAtMs } : {})
                    })
                    .pipe(Effect.ignore)
                }
              }
            }
            return yield* jsonResponse({
              ok: true,
              lastEventId: reply.lastEventId,
              replayed: reply.replayed
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/internal/sandbox/checkpoint",
        (req) =>
          Effect.gen(function*() {
            if (!verifySandboxBridgeToken(req)) {
              return yield* jsonError(401, "Unauthorized sandbox checkpoint")
            }
            const payload = yield* decodeJsonBody(SandboxCheckpointRequest, req)
            const accountId = payload.accountId.trim()
            const conversation = payload.conversation.trim()
            const turn = payload.turn.trim()
            const checkpoint = parseWorkspaceCheckpoint(payload.checkpoint)
            if (
              accountId.length === 0 ||
              conversation.length === 0 ||
              !/^[a-zA-Z0-9._-]{1,64}$/.test(conversation) ||
              turn.length === 0 ||
              checkpoint === undefined
            ) {
              return yield* jsonError(400, "Invalid sandbox checkpoint payload")
            }
            const saved = yield* store.saveTurnCheckpoint(accountId, turn, checkpoint)
            return yield* jsonResponse({ ok: true, saved, repos: checkpoint.repos.length })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/internal/sandbox/recover",
        (req) =>
          Effect.gen(function*() {
            if (!verifySandboxBridgeToken(req)) {
              return yield* jsonError(401, "Unauthorized sandbox recovery")
            }
            const payload = yield* decodeJsonBody(SandboxRecoverRequest, req).pipe(
              Effect.orElseSucceed(() => ({} as typeof SandboxRecoverRequest.Type))
            )
            const callbackUrl = resolveSandboxCallbackUrl(req)
            const summary = yield* hub.recoverActiveTurns({
              reason: payload.reason ?? "bridge_startup",
              callbackUrl
            })
            return yield* jsonResponse({
              ok: true,
              recovered: summary.recovered,
              skipped: summary.skipped
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "GET",
        "/api/v1/conversations/:id",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const conversation = yield* store.getConversation(principal.accountId, id)
            if (!conversation) return yield* jsonError(404, "Conversation not found")
            const events = yield* loadAllConversationEvents(store, principal.accountId, id)
            const snapshot = foldCloudEventsToSnapshot(id, conversation, events, {
              nowMs: Date.now()
            })
            return yield* jsonResponse({
              schema: CC_CONV_DETAIL_SCHEMA,
              conversation,
              events,
              snapshot
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "PATCH",
        "/api/v1/conversations/:id/meta",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const payload = yield* decodeJsonBody(UpdateConversationMetaRequest, req)
            const conversation = yield* store.updateConversationMeta(
              principal.accountId,
              id,
              payload
            )
            return yield* jsonResponse({ schema: CC_CONV_DETAIL_SCHEMA, conversation })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "GET",
        "/api/v1/conversations/:id/events",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const after = parseCursor(req)
            const events = yield* store.listEvents(principal.accountId, id, after, 512)
            return yield* jsonResponse({
              conversation: id,
              afterEventId: after,
              events
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "GET",
        "/api/v1/conversations/:id/stream",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const after = parseCursor(req)
            const events = yield* store.subscribeConversation(principal.accountId, id, after)
            const dataFrames = events.pipe(
              Stream.map((ev) => encodeSseFrame("chat_event", ev.eventId, ev))
            )
            const pings = Stream.fromSchedule(Schedule.spaced(Duration.seconds(15))).pipe(
              Stream.map(() => ssePing)
            )
            return HttpServerResponse.stream(Stream.merge(dataFrames, pings), {
              status: 200,
              headers: sseHeaders
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/v1/sync",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const payload = yield* decodeJsonBody(CloudSyncRequest, req)
            const reply = yield* store.applySync(principal.accountId, payload)
            return yield* jsonResponse(reply, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "GET",
        "/api/v1/control/sessions",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const nowMs = Date.now()
            const convs = yield* store
              .listConversations(principal.accountId, {})
              .pipe(Effect.catch(() => Effect.succeed([])))
            yield* reapStaleConversations(store, principal.accountId, convs, nowMs)
            const hostResp = yield* desktopHub
              .listHosts(principal.accountId)
              .pipe(Effect.catch(() => Effect.succeed({ hosts: [], audit: [] })))

            const sessions: Array<Record<string, unknown>> = convs
              .filter((c) => isNonEmptyConversation(c, { nowMs }))
              .slice(0, 100)
              .map((c) => {
              const isRunning = isConversationRunning(c, { nowMs })
              return {
                id: `cloud:chat:${c.id}`,
                conversationId: c.id,
                kind: "cloud",
                harness: "openagents",
                machineId: "cloud",
                machineLabel: "OpenAgents Cloud",
                title: c.title || "New chat",
                cwd: c.workspace || "/workspace",
                branch: "",
                status: isRunning ? "running" : "idle",
                updatedAtMs: c.updatedAtMs,
                pid: 0,
                preview: c.sourceDevice || "cloud",
                commandable: true
              }
            })

            const machines = hostResp.hosts.map((h) => {
              const tel = parseDesktopHostTelemetry(h.capabilities)
              const gpuSummary = formatDesktopGpuSummary(tel.gpu)
              const machineLabel = h.label || h.hostname || h.id
              if (h.online) {
                for (const pane of tel.tmuxPanes) {
                  sessions.push({
                    id: `remote:${h.id}:tmux:${pane.target}`,
                    kind: "tui",
                    harness: "tmux",
                    machineId: h.id,
                    machineLabel,
                    title: `${pane.target} · ${pane.command}`,
                    cwd: pane.cwd || "",
                    branch: "",
                    status: pane.active ? "running" : "idle",
                    updatedAtMs: nowMs,
                    pid: 0,
                    preview: `${machineLabel} · tmux`,
                    commandable: true
                  })
                }
              }
              return {
                id: h.id,
                label: machineLabel,
                host: h.hostname || h.id,
                platform: h.platform || "",
                online: h.online,
                activeRuns: tel.activeRuns,
                ...(tel.cpus !== undefined && tel.cpus > 0 ? { cpuCount: tel.cpus } : {}),
                ...(tel.memTotalGb !== undefined && tel.memTotalGb > 0 ? { ramGb: tel.memTotalGb } : {}),
                ...(gpuSummary ? { gpuSummary } : {})
              }
            })

            return yield* jsonResponse({
              busMode: "unbounded",
              updatedAtMs: nowMs,
              sessions,
              machines
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/v1/control/sessions/read",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const body = yield* req.json.pipe(
              Effect.map((v) => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {})),
              Effect.catch(() => Effect.succeed({} as Record<string, unknown>))
            )
            const sessionId = typeof body["sessionId"] === "string"
              ? body["sessionId"].trim()
              : typeof body["session_id"] === "string"
                ? body["session_id"].trim()
                : ""
            if (!sessionId) {
              return yield* jsonResponse({ ok: false, sessionId: "", output: "", statusLabel: "Invalid", running: false, error: "sessionId is required" }, 400)
            }
            const remoteTmuxMatch = sessionId.match(/^remote:([^:]+):tmux:(.+)$/)
            if (remoteTmuxMatch) {
              const [, hostId, rawTarget] = remoteTmuxMatch
              const safeTarget = rawTarget!.replace(/'/g, "'\\''")
              const execRes = yield* desktopHub.execCommand(principal.accountId, {
                hostId: hostId!,
                command: `tmux capture-pane -p -J -S -120 -t '${safeTarget}'`,
                timeoutMs: 8000
              })
              const output = (execRes.stdout || execRes.stderr || "").trimEnd()
              const ok = execRes.status === "completed" && (execRes.exitCode ?? 0) === 0
              return yield* jsonResponse({
                ok,
                sessionId,
                output: output || "(pane empty)",
                statusLabel: ok ? `Live · remote tmux (${rawTarget})` : (execRes.error || "Remote tmux read failed"),
                running: ok,
                error: ok ? null : (execRes.error || execRes.stderr || "Remote tmux read failed")
              })
            }
            const convId = sessionId.startsWith("cloud:chat:")
              ? sessionId.slice("cloud:chat:".length)
              : sessionId
            const snap = yield* hub.getSnapshot(convId, {
              accountId: principal.accountId,
              accountKind: principal.kind
            })
            const lines = snap.messages.map(
              (m) => `[${m.role.toUpperCase()}]\n${m.text || (m.thinking ? `(thinking) ${m.thinking.slice(0, 240)}` : "(activity)")}`
            )
            return yield* jsonResponse({
              ok: true,
              sessionId,
              output: lines.join("\n\n") || "(no messages yet)",
              statusLabel: snap.status === "running" ? "Live · Cloud session running" : `Cloud session (${snap.messages.length} turns)`,
              running: snap.status === "running" || snap.status === "waiting_approval",
              error: null
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/v1/control/sessions/send",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const body = yield* req.json.pipe(
              Effect.map((v) => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {})),
              Effect.catch(() => Effect.succeed({} as Record<string, unknown>))
            )
            const sessionId = typeof body["sessionId"] === "string"
              ? body["sessionId"].trim()
              : typeof body["session_id"] === "string"
                ? body["session_id"].trim()
                : ""
            const prompt = typeof body["prompt"] === "string" ? body["prompt"].trim() : ""
            const mode = typeof body["mode"] === "string" ? body["mode"] : "prompt"
            const submit = body["submit"] !== false
            if (!sessionId || !prompt) {
              return yield* jsonResponse({ ok: false, sessionId, error: "sessionId and prompt are required" }, 400)
            }
            const remoteTmuxMatch = sessionId.match(/^remote:([^:]+):tmux:(.+)$/)
            if (remoteTmuxMatch) {
              const [, hostId, rawTarget] = remoteTmuxMatch
              const safeTarget = rawTarget!.replace(/'/g, "'\\''")
              const safeText = prompt.replace(/'/g, "'\\''")
              const cmd = mode === "keys"
                ? `tmux send-keys -t '${safeTarget}' '${safeText}'`
                : submit
                  ? `tmux send-keys -t '${safeTarget}' -l '${safeText}' && tmux send-keys -t '${safeTarget}' Enter`
                  : `tmux send-keys -t '${safeTarget}' -l '${safeText}'`
              const execRes = yield* desktopHub.execCommand(principal.accountId, {
                hostId: hostId!,
                command: cmd,
                timeoutMs: 8000
              })
              const ok = execRes.status === "completed" && (execRes.exitCode ?? 0) === 0
              return yield* jsonResponse({
                ok,
                sessionId,
                status: ok ? "sent" : "failed",
                error: ok ? null : (execRes.error || execRes.stderr || "Remote tmux send failed")
              })
            }
            const convId = sessionId.startsWith("cloud:chat:")
              ? sessionId.slice("cloud:chat:".length)
              : sessionId
            const snap = yield* hub.getSnapshot(convId, {
              accountId: principal.accountId,
              accountKind: principal.kind
            })
            if (snap.status === "running" || snap.status === "waiting_approval") {
              yield* hub.steer(
                convId,
                { steer: prompt, turn: snap.activeTurn || 1 },
                { accountId: principal.accountId, accountKind: principal.kind }
              )
              return yield* jsonResponse({ ok: true, sessionId, status: "steered" })
            }
            yield* hub.startTurn(
              convId,
              {
                task: prompt,
                model: snap.model || "google/gemini-4-neon",
                effort: "low",
                gated: false,
                mode: "auto"
              },
              {
                accountId: principal.accountId,
                accountKind: principal.kind,
                workosUserId: principal.workosUserId,
                organizationId: principal.organizationId,
                label: principal.label,
                email: principal.email,
                callbackUrl: resolveSandboxCallbackUrl(req)
              }
            )
            return yield* jsonResponse({ ok: true, sessionId, status: "started" }, 202)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/v1/control/sessions/stop",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const body = yield* req.json.pipe(
              Effect.map((v) => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {})),
              Effect.catch(() => Effect.succeed({} as Record<string, unknown>))
            )
            const sessionId = typeof body["sessionId"] === "string"
              ? body["sessionId"].trim()
              : typeof body["session_id"] === "string"
                ? body["session_id"].trim()
                : ""
            if (!sessionId) {
              return yield* jsonResponse({ ok: false, sessionId: "", error: "sessionId is required" }, 400)
            }
            const remoteTmuxMatch = sessionId.match(/^remote:([^:]+):tmux:(.+)$/)
            if (remoteTmuxMatch) {
              const [, hostId, rawTarget] = remoteTmuxMatch
              const safeTarget = rawTarget!.replace(/'/g, "'\\''")
              const execRes = yield* desktopHub.execCommand(principal.accountId, {
                hostId: hostId!,
                command: `tmux send-keys -t '${safeTarget}' C-c`,
                timeoutMs: 8000
              })
              const ok = execRes.status === "completed" && (execRes.exitCode ?? 0) === 0
              return yield* jsonResponse({
                ok,
                sessionId,
                status: ok ? "interrupted" : "failed",
                error: ok ? null : (execRes.error || execRes.stderr || "Remote tmux interrupt failed")
              })
            }
            const convId = sessionId.startsWith("cloud:chat:")
              ? sessionId.slice("cloud:chat:".length)
              : sessionId
            yield* hub.stop(
              convId,
              { interrupt: true },
              {
                accountId: principal.accountId,
                accountKind: principal.kind
              }
            )
            return yield* jsonResponse({ ok: true, sessionId, status: "stopped" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "GET",
        "/api/v1/usage/summary",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const nowMs = Date.now()
            const convs = yield* store
              .listConversations(principal.accountId, {})
              .pipe(Effect.catch(() => Effect.succeed([])))
            yield* reapStaleConversations(store, principal.accountId, convs, nowMs)
            let activeRuns = 0
            for (const conv of convs) {
              if (isConversationRunning(conv, { nowMs })) {
                activeRuns += 1
              }
            }
            const [creditSummary, usageAgg] = yield* Effect.all([
              creditLedger.getAccountSummary(principal.accountId, nowMs),
              creditLedger.getUsageSummary(principal.accountId, nowMs)
            ])
            return yield* jsonResponse(
              {
                updatedAtMs: nowMs,
                source: "cloud",
                todayTokens: usageAgg.todayTokens,
                todayInputTokens: usageAgg.todayInputTokens,
                todayOutputTokens: usageAgg.todayOutputTokens,
                todayCachedTokens: usageAgg.todayCachedTokens,
                todayUsdMicros: usageAgg.todayUsdMicros,
                monthUsdMicros: usageAgg.monthUsdMicros,
                usdCreditsMicros: creditSummary.balanceUsdMicros,
                creditsExpiresAtMs: creditSummary.nearestExpiryMs,
                starterClaimed: creditSummary.starterClaimed,
                starterCapReached: creditSummary.starterCapReached,
                activeRuns,
                activeSessionContextPct: 0,
                providers: []
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "GET",
        "/api/v1/credits/ledger",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const nowMs = Date.now()
            const url = new URL(req.url, "http://localhost")
            const rawLimit = url.searchParams.get("limit")
            const rawBefore = url.searchParams.get("beforeMs") ?? url.searchParams.get("before_ms")
            const parsedLimit = rawLimit !== null && rawLimit.trim().length > 0 ? Number(rawLimit) : undefined
            const parsedBefore = rawBefore !== null && rawBefore.trim().length > 0 ? Number(rawBefore) : undefined
            const limit =
              parsedLimit !== undefined && Number.isFinite(parsedLimit) && parsedLimit > 0
                ? Math.min(200, Math.max(1, Math.trunc(parsedLimit)))
                : undefined
            const beforeMs =
              parsedBefore !== undefined && Number.isFinite(parsedBefore) && parsedBefore > 0
                ? Math.trunc(parsedBefore)
                : undefined
            const [creditSummary, page] = yield* Effect.all([
              creditLedger.getAccountSummary(principal.accountId, nowMs),
              creditLedger.listLedgerEntries(principal.accountId, {
                ...(limit !== undefined ? { limit } : {}),
                ...(beforeMs !== undefined ? { beforeMs } : {})
              })
            ])
            return yield* jsonResponse(
              {
                accountId: principal.accountId,
                balanceUsdMicros: creditSummary.balanceUsdMicros,
                nearestExpiryMs: creditSummary.nearestExpiryMs,
                entries: page.entries,
                hasMore: page.hasMore,
                nextBeforeMs: page.nextBeforeMs
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "GET",
        "/api/v1/account/stream",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const after = parseCursor(req)
            const feed = yield* store.subscribeAccount(principal.accountId, after)
            const dataFrames = feed.pipe(
              Stream.map((ev) => encodeSseFrame("account_event", ev.id, ev))
            )
            const pings = Stream.fromSchedule(Schedule.spaced(Duration.seconds(15))).pipe(
              Stream.map(() => ssePing)
            )
            return HttpServerResponse.stream(Stream.merge(dataFrames, pings), {
              status: 200,
              headers: sseHeaders
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "GET",
        "/api/sessions/:id/snapshot",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const snap = yield* hub.getSnapshot(id, {
              accountId: principal.accountId,
              accountKind: principal.kind
            })
            return yield* jsonResponse(snap)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "GET",
        "/api/sessions/:id/goal",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const [goal, events] = yield* Effect.all([
              hub.getGoalState(id, {
                accountId: principal.accountId,
                accountKind: principal.kind
              }),
              loadAllConversationEvents(store, principal.accountId, id).pipe(
                Effect.orElseSucceed(() => [])
              )
            ])
            const receipts = extractGoalVerificationReceipts(events)
            return yield* jsonResponse({ goal, receipts })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "GET",
        "/api/sessions/:id/stream",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const afterSeq = parseCursor(req)
            const snapshots = yield* hub.subscribe(id, {
              accountId: principal.accountId,
              accountKind: principal.kind,
              callbackUrl: resolveSandboxCallbackUrl(req),
              afterSeq: afterSeq > 0 ? afterSeq : -1
            })
            const dataFrames = snapshots.pipe(
              Stream.map((snap) => encodeSseFrame("snapshot", snap.seq, snap))
            )
            const pings = Stream.fromSchedule(Schedule.spaced(Duration.seconds(15))).pipe(
              Stream.map(() => ssePing)
            )
            return HttpServerResponse.stream(Stream.merge(dataFrames, pings), {
              status: 200,
              headers: sseHeaders
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/sessions/:id/turn",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const idemKey = readIdempotencyKey(req)
            const cacheKey = idemKey ? `${principal.accountId}:turn:${id}:${idemKey}` : null
            if (cacheKey) {
              const cached = lookupCachedIdempotentResponse(cacheKey)
              if (cached) {
                return yield* jsonResponse(cached.body, cached.status, {
                  "x-idempotency-replayed": "true"
                })
              }
            }
            const payload = yield* decodeJsonBody(StartTurnRequest, req)
            const usesByoProvider = !isManagedProviderAccountId(payload.providerAccountId)
            if (
              creditLedger.enforceBalance &&
              principal.authMethod !== "dev_local" &&
              !usesByoProvider
            ) {
              const summary = yield* creditLedger.getAccountSummary(principal.accountId)
              if (summary.balanceUsdMicros <= 0) {
                const expired = Boolean(summary.starterGrant?.expired)
                return yield* jsonResponse(
                  {
                    error: summary.starterClaimed
                      ? expired
                        ? `Your $${STARTER_CREDIT_DOLLARS} starter credits have expired.`
                        : "Your OpenAgents credit balance is $0.00."
                      : summary.starterCapReached
                        ? `All ${summary.starterClaimsCap} open beta $${STARTER_CREDIT_DOLLARS} starter credit spots have been claimed.`
                        : `Claim your $${STARTER_CREDIT_DOLLARS} of credits (connect GitHub) to start using OpenAgents.`,
                    code: summary.starterClaimed
                      ? "credits_exhausted_or_expired"
                      : summary.starterCapReached
                        ? "starter_cap_reached"
                        : "credits_claim_required",
                    claimUrl: "/claim",
                    balanceUsdMicros: 0
                  },
                  402
                )
              }
            }
            const snap = yield* hub.startTurn(id, payload, {
              accountId: principal.accountId,
              accountKind: principal.kind,
              workosUserId: principal.workosUserId,
              organizationId: principal.organizationId,
              label: principal.label,
              email: principal.email,
              callbackUrl: resolveSandboxCallbackUrl(req)
            })
            if (cacheKey) storeCachedIdempotentResponse(cacheKey, 202, snap)
            return yield* jsonResponse(snap, 202)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/sessions/:id/approve",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const idemKey = readIdempotencyKey(req)
            const cacheKey = idemKey ? `${principal.accountId}:approve:${id}:${idemKey}` : null
            if (cacheKey) {
              const cached = lookupCachedIdempotentResponse(cacheKey)
              if (cached) {
                return yield* jsonResponse(cached.body, cached.status, {
                  "x-idempotency-replayed": "true"
                })
              }
            }
            const payload = yield* decodeJsonBody(ApproveRequest, req)
            const snap = yield* hub.approve(id, payload, {
              accountId: principal.accountId,
              accountKind: principal.kind
            })
            if (cacheKey) storeCachedIdempotentResponse(cacheKey, 200, snap)
            return yield* jsonResponse(snap)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/sessions/:id/steer",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const idemKey = readIdempotencyKey(req)
            const cacheKey = idemKey ? `${principal.accountId}:steer:${id}:${idemKey}` : null
            if (cacheKey) {
              const cached = lookupCachedIdempotentResponse(cacheKey)
              if (cached) {
                return yield* jsonResponse(cached.body, cached.status, {
                  "x-idempotency-replayed": "true"
                })
              }
            }
            const payload = yield* decodeJsonBody(SteerRequest, req)
            const snap = yield* hub.steer(id, payload, {
              accountId: principal.accountId,
              accountKind: principal.kind
            })
            if (cacheKey) storeCachedIdempotentResponse(cacheKey, 200, snap)
            return yield* jsonResponse(snap)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/sessions/:id/stop",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const payload = yield* decodeJsonBody(StopRequest, req).pipe(
              Effect.orElseSucceed(() => ({} as StopRequest))
            )
            const snap = yield* hub.stop(id, payload, {
              accountId: principal.accountId,
              accountKind: principal.kind
            })
            return yield* jsonResponse(snap)
          }).pipe(Effect.catch(mapAnyError))
      ),

      // ---- Sandbox Environments (user-configurable pre-cloned repo workspaces) ----
      HttpRouter.route(
        "GET",
        "/api/environments",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const url = new URL(req.url, "http://localhost")
            const rawTeamId = url.searchParams.get("teamId")
            const teamFilter =
              rawTeamId === null
                ? undefined
                : rawTeamId.trim().length === 0 || rawTeamId.trim() === "__personal__"
                  ? null
                  : rawTeamId.trim()
            const [environments, health] = yield* Effect.all([
              envStore.list(
                principal.accountId,
                teamFilter !== undefined ? { teamId: teamFilter } : undefined
              ),
              hub.health()
            ])
            return yield* jsonResponse({
              environments,
              cachedRepos: health.cachedRepos
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/environments",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const payload = yield* decodeJsonBody(UpsertEnvironmentRequest, req)
            const environment = yield* envStore.upsert(principal.accountId, payload)
            return yield* jsonResponse({ environment }, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "DELETE",
        "/api/environments/:id",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const deleted = yield* envStore.remove(principal.accountId, id)
            return yield* jsonResponse({ ok: deleted, id }, deleted ? 200 : 404)
          }).pipe(Effect.catch(mapAnyError))
      ),

      // ---- Teams & Projects (v4/v5 collaboration model backed by Confect) ----
      HttpRouter.route(
        "GET",
        "/api/teams",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const bundle = yield* teamProjectStore.listTeams(principal.accountId, principal.email)
            return yield* jsonResponse(bundle, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/teams",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const payload = yield* decodeJsonBody(CreateTeamRequest, req)
            const team = yield* teamProjectStore.createTeam(principal.accountId, payload, {
              email: principal.email,
              displayName: principal.label
            })
            return yield* jsonResponse({ team }, 201)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "GET",
        "/api/teams/:id",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const details = yield* teamProjectStore.getTeam(principal.accountId, id)
            if (!details) return yield* jsonError(404, "Team not found")
            return yield* jsonResponse(details, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "PATCH",
        "/api/teams/:id",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const payload = yield* decodeJsonBody(UpdateTeamRequest, req)
            const team = yield* teamProjectStore.updateTeam(principal.accountId, id, payload)
            return yield* jsonResponse({ team }, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/teams/:id/members",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const payload = yield* decodeJsonBody(InviteTeamMemberRequest, req)
            let resolvedTarget: { readonly accountId: string; readonly displayName?: string | undefined } | undefined
            if (workos.enabled && workos.findUserByEmail) {
              const wosUser = yield* workos
                .findUserByEmail(payload.email)
                .pipe(Effect.orElseSucceed(() => null))
              if (wosUser !== null) {
                const fullName = [wosUser.firstName, wosUser.lastName]
                  .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
                  .join(" ")
                resolvedTarget = {
                  accountId: `wos_${wosUser.id}`,
                  ...(fullName.length > 0 ? { displayName: fullName } : {})
                }
              }
            }
            const outcome = yield* teamProjectStore.inviteMember(
              principal.accountId,
              id,
              payload,
              resolvedTarget
            )
            return yield* jsonResponse(outcome, 201)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "PATCH",
        "/api/teams/:id/members/:memberId",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const params = yield* HttpRouter.params
            const memberId = (params["memberId"] ?? "").trim()
            if (memberId.length === 0) {
              return yield* jsonError(400, "Invalid member id")
            }
            const payload = yield* decodeJsonBody(UpdateTeamMemberRoleRequest, req)
            const member = yield* teamProjectStore.updateMemberRole(
              principal.accountId,
              id,
              memberId,
              payload.role
            )
            return yield* jsonResponse({ member }, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "DELETE",
        "/api/teams/:id/members/:memberId",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const params = yield* HttpRouter.params
            const memberId = (params["memberId"] ?? "").trim()
            if (memberId.length === 0) {
              return yield* jsonError(400, "Invalid member id")
            }
            const removed = yield* teamProjectStore.removeMember(
              principal.accountId,
              id,
              memberId
            )
            return yield* jsonResponse({ ok: removed }, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/teams/invitations/:inviteId/accept",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const params = yield* HttpRouter.params
            const inviteId = (params["inviteId"] ?? "").trim()
            if (inviteId.length === 0) {
              return yield* jsonError(400, "Invalid invitation id")
            }
            const team = yield* teamProjectStore.acceptInvitation(principal.accountId, inviteId, {
              email: principal.email,
              displayName: principal.label
            })
            return yield* jsonResponse({ team }, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "DELETE",
        "/api/teams/invitations/:inviteId",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const params = yield* HttpRouter.params
            const inviteId = (params["inviteId"] ?? "").trim()
            if (inviteId.length === 0) {
              return yield* jsonError(400, "Invalid invitation id")
            }
            const revoked = yield* teamProjectStore.revokeInvitation(principal.accountId, inviteId)
            return yield* jsonResponse({ ok: revoked }, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "GET",
        "/api/projects",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const url = new URL(req.url, "http://localhost")
            const teamId = (url.searchParams.get("teamId") ?? "").trim() || undefined
            const includeArchived =
              url.searchParams.get("includeArchived") === "true" ||
              url.searchParams.get("includeArchived") === "1"
            const projects = yield* teamProjectStore.listProjects(principal.accountId, {
              teamId,
              includeArchived
            })
            return yield* jsonResponse({ projects }, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/projects",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const payload = yield* decodeJsonBody(UpsertProjectRequest, req)
            const project = yield* teamProjectStore.upsertProject(principal.accountId, payload)
            return yield* jsonResponse({ project }, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "GET",
        "/api/projects/:id",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const project = yield* teamProjectStore.getProject(principal.accountId, id)
            if (!project) return yield* jsonError(404, "Project not found")
            return yield* jsonResponse({ project }, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "PATCH",
        "/api/projects/:id",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const payload = yield* decodeJsonBody(PatchProjectRequest, req)
            const project = yield* teamProjectStore.patchProject(principal.accountId, id, payload)
            return yield* jsonResponse({ project }, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "DELETE",
        "/api/projects/:id",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const deleted = yield* teamProjectStore.removeProject(principal.accountId, id)
            return yield* jsonResponse({ ok: deleted, id }, deleted ? 200 : 404)
          }).pipe(Effect.catch(mapAnyError))
      ),

      // ---- Project Workspace v2 (Coordinator, Threads, PRs, Library, Routines, Connectors, Memory) ----
      HttpRouter.route(
        "GET",
        "/api/projects/:id/workspace",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const workspaceData = yield* projectWorkspaceStore.getWorkspace(principal.accountId, id)
            if (!workspaceData) return yield* jsonError(404, "Project not found")
            return yield* jsonResponse({ workspace: workspaceData }, 200, {
              "cache-control": "no-store"
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/projects/:id/coordinator/message",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const payload = yield* decodeJsonBody(CoordinatorMessageRequest, req)
            const callbackUrl = resolveSandboxCallbackUrl(req)
            const result = yield* projectCoordinator.handleMessage(principal.accountId, id, payload, {
              accountId: principal.accountId,
              accountKind: principal.kind,
              workosUserId: principal.workosUserId,
              organizationId: principal.organizationId,
              label: principal.label,
              email: principal.email,
              callbackUrl
            })
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/projects/:id/coordinator/launch-plan",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const payload = yield* decodeJsonBody(
              Schema.Struct({
                tasks: Schema.Array(ProposedPlanTask)
              }),
              req
            )
            const callbackUrl = resolveSandboxCallbackUrl(req)
            const result = yield* projectCoordinator.launchProposedPlan(
              principal.accountId,
              id,
              payload.tasks,
              {
                accountId: principal.accountId,
                accountKind: principal.kind,
                workosUserId: principal.workosUserId,
                organizationId: principal.organizationId,
                label: principal.label,
                email: principal.email,
                callbackUrl
              }
            )
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/projects/:id/threads/:threadId/answer",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const params = yield* HttpRouter.params
            const threadId = (params["threadId"] ?? "").trim()
            if (threadId.length === 0) return yield* jsonError(400, "Invalid thread id")
            const idemKey = readIdempotencyKey(req)
            const cacheKey = idemKey
              ? `${principal.accountId}:thread-answer:${id}:${threadId}:${idemKey}`
              : null
            if (cacheKey) {
              const cached = lookupCachedIdempotentResponse(cacheKey)
              if (cached) {
                return yield* jsonResponse(cached.body, cached.status, {
                  "cache-control": "no-store",
                  "x-idempotency-replayed": "true"
                })
              }
            }
            const payload = yield* decodeJsonBody(
              Schema.Struct({ answer: Schema.String }),
              req
            )
            const callbackUrl = resolveSandboxCallbackUrl(req)
            const out = yield* projectCoordinator.answerThreadQuick(
              principal.accountId,
              id,
              threadId,
              payload.answer,
              {
                accountId: principal.accountId,
                accountKind: principal.kind,
                workosUserId: principal.workosUserId,
                organizationId: principal.organizationId,
                label: principal.label,
                email: principal.email,
                callbackUrl
              }
            )
            if (cacheKey) storeCachedIdempotentResponse(cacheKey, 200, out)
            return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/projects/:id/threads",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const payload = yield* decodeJsonBody(SpawnProjectThreadRequest, req)
            const callbackUrl = resolveSandboxCallbackUrl(req)
            const thread = yield* projectCoordinator.spawnAndStartThread(
              principal.accountId,
              id,
              payload,
              {
                accountId: principal.accountId,
                accountKind: principal.kind,
                workosUserId: principal.workosUserId,
                organizationId: principal.organizationId,
                label: principal.label,
                email: principal.email,
                callbackUrl
              }
            )
            return yield* jsonResponse({ thread }, 201, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "PATCH",
        "/api/projects/:id/threads/:threadId",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const params = yield* HttpRouter.params
            const threadId = (params["threadId"] ?? "").trim()
            if (threadId.length === 0) return yield* jsonError(400, "Invalid thread id")
            const idemKey = readIdempotencyKey(req)
            const cacheKey = idemKey
              ? `${principal.accountId}:thread-patch:${id}:${threadId}:${idemKey}`
              : null
            if (cacheKey) {
              const cached = lookupCachedIdempotentResponse(cacheKey)
              if (cached) {
                return yield* jsonResponse(cached.body, cached.status, {
                  "x-idempotency-replayed": "true"
                })
              }
            }
            const payload = yield* decodeJsonBody(PatchProjectThreadRequest, req)
            const thread = yield* projectWorkspaceStore.updateThreadState(
              principal.accountId,
              id,
              threadId,
              payload
            )
            if (!thread) return yield* jsonError(404, "Thread not found")
            const body = { thread }
            if (cacheKey) storeCachedIdempotentResponse(cacheKey, 200, body)
            return yield* jsonResponse(body, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/projects/:id/prs",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const payload = yield* decodeJsonBody(UpsertPullRequestRequest, req)

            if (payload.createOnGitHub === true) {
              const branchName = (payload.branchName ?? "").trim()
              if (branchName.length === 0) {
                return yield* jsonError(400, "branchName is required to create a GitHub pull request.")
              }
              const token = yield* ghPrService.resolveToken(principal.accountId, principal)
              if (!token) {
                return yield* jsonError(
                  412,
                  "Connect GitHub in Environments to create pull requests on GitHub."
                )
              }
              const headerIdemKey =
                typeof req.headers["idempotency-key"] === "string" &&
                req.headers["idempotency-key"].trim().length > 0
                  ? req.headers["idempotency-key"].trim()
                  : undefined
              const prCreateArgs = {
                repoSlug: payload.repoSlug,
                title: payload.title,
                head: branchName,
                ...(payload.baseBranch !== undefined ? { base: payload.baseBranch } : {}),
                ...(payload.body !== undefined ? { body: payload.body } : {}),
                ...(payload.draft !== undefined ? { draft: payload.draft } : {})
              }
              const latestTurn = payload.conversationId
                ? yield* store
                    .getLatestTurn(principal.accountId, payload.conversationId)
                    .pipe(Effect.orElseSucceed(() => null))
                : null
              const created = latestTurn
                ? yield* executeWithSideEffectOutbox(store, {
                    ctx: {
                      accountId: principal.accountId,
                      conversationId: payload.conversationId,
                      turnId: latestTurn.id,
                      ...(headerIdemKey !== undefined ? { idempotencyKey: headerIdemKey } : {}),
                      sourceDevice: "control_plane"
                    },
                    target: "github",
                    toolName: "github.create_pull_request",
                    args: prCreateArgs,
                    summary: `Create PR ${payload.repoSlug} (${branchName})`,
                    execute: (idempotencyKey) =>
                      ghPrService.createPullRequest(token, { ...prCreateArgs, idempotencyKey }),
                    extractReceipt: (prDoc) => ({
                      status: "committed",
                      externalId: `${prDoc.repoSlug}#${prDoc.prNumber}`,
                      ...(prDoc.headSha ? { commitSha: prDoc.headSha } : {}),
                      httpStatus: 201
                    })
                  })
                : yield* ghPrService.createPullRequest(token, {
                    ...prCreateArgs,
                    ...(headerIdemKey !== undefined ? { idempotencyKey: headerIdemKey } : {})
                  })
              const pr = yield* projectWorkspaceStore.upsertPullRequest(principal.accountId, id, {
                conversationId: payload.conversationId,
                repoSlug: created.repoSlug,
                prNumber: created.prNumber,
                title: created.title,
                url: created.url,
                branchName: created.branchName,
                status: created.status,
                additions: created.additions,
                deletions: created.deletions,
                ciPassed: created.ciPassed,
                ciInProgress: created.ciInProgress,
                ciFailed: created.ciFailed,
                ...(payload.autoFixCi !== undefined ? { autoFixCi: payload.autoFixCi } : {}),
                ...(payload.autoMerge !== undefined ? { autoMerge: payload.autoMerge } : {})
              })
              return yield* jsonResponse({ pr, githubCreated: true }, 201)
            }

            if (payload.prNumber === undefined || !Number.isFinite(payload.prNumber) || payload.prNumber <= 0) {
              return yield* jsonError(
                400,
                "Provide a valid prNumber or set createOnGitHub: true with branchName."
              )
            }

            let mergedPayload = payload
            const token = yield* ghPrService.resolveToken(principal.accountId, principal)
            if (token) {
              const synced = yield* ghPrService
                .syncPullRequest(token, {
                  repoSlug: payload.repoSlug,
                  prNumber: Math.floor(payload.prNumber)
                })
                .pipe(Effect.orElseSucceed(() => null))
              if (synced) {
                mergedPayload = {
                  ...payload,
                  repoSlug: synced.repoSlug,
                  prNumber: synced.prNumber,
                  title: payload.title.trim().length > 0 ? payload.title : synced.title,
                  url: synced.url,
                  branchName: synced.branchName || payload.branchName,
                  status: synced.status,
                  additions: synced.additions,
                  deletions: synced.deletions,
                  ciPassed: synced.ciPassed,
                  ciInProgress: synced.ciInProgress,
                  ciFailed: synced.ciFailed
                }
              }
            }
            const pr = yield* projectWorkspaceStore.upsertPullRequest(
              principal.accountId,
              id,
              mergedPayload
            )
            return yield* jsonResponse({ pr }, 201)
          }).pipe(
            Effect.catch((err) =>
              err instanceof GitHubPrError ? jsonError(err.status, err.message) : mapAnyError(err)
            )
          )
      ),

      HttpRouter.route(
        "POST",
        "/api/projects/:id/prs/sync",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const workspaceData = yield* projectWorkspaceStore.getWorkspace(principal.accountId, id)
            if (!workspaceData) return yield* jsonError(404, "Project not found")
            const token = yield* ghPrService.resolveToken(principal.accountId, principal)
            if (!token) {
              return yield* jsonError(
                412,
                "Connect GitHub in Environments to sync pull request status and CI checks."
              )
            }
            const callbackUrl = resolveSandboxCallbackUrl(req)
            const openPrs = workspaceData.pullRequests.filter(
              (p) => p.status !== "merged" && p.status !== "closed"
            )
            const updatedPrs = []
            const autoFixedPrIds: Array<string> = []
            const autoMergedPrIds: Array<string> = []
            const errors: Array<{ readonly prId: string; readonly message: string }> = []

            for (const pr of openPrs) {
              const syncRes = yield* ghPrService
                .syncPullRequest(token, { repoSlug: pr.repoSlug, prNumber: pr.prNumber })
                .pipe(Effect.result)
              if (syncRes._tag === "Failure") {
                errors.push({ prId: pr.id, message: syncRes.failure.message })
                continue
              }
              const synced = syncRes.success
              const directive = ghPrService.evaluatePrAutomation(pr, synced)
              let nextStatus = synced.status

              if (directive.shouldAutoMerge) {
                const autoMergeArgs = {
                  repoSlug: pr.repoSlug,
                  prNumber: pr.prNumber,
                  ...extractProjectPathPolicy(workspaceData.project)
                }
                const latestPrTurn = pr.conversationId
                  ? yield* store
                      .getLatestTurn(principal.accountId, pr.conversationId)
                      .pipe(Effect.orElseSucceed(() => null))
                  : null
                const mergeRes = yield* (latestPrTurn
                  ? executeWithSideEffectOutbox(store, {
                      ctx: {
                        accountId: principal.accountId,
                        conversationId: pr.conversationId,
                        turnId: latestPrTurn.id,
                        sourceDevice: "control_plane"
                      },
                      target: "github",
                      toolName: "github.merge_pull_request",
                      args: autoMergeArgs,
                      summary: `Auto-merge ${pr.repoSlug}#${pr.prNumber}`,
                      execute: (idempotencyKey) =>
                        ghPrService.mergePullRequest(token, { ...autoMergeArgs, idempotencyKey }),
                      extractReceipt: (m) => ({
                        status: "committed",
                        externalId: `${pr.repoSlug}#${pr.prNumber}`,
                        ...(m.sha ? { commitSha: m.sha } : {}),
                        httpStatus: 200
                      })
                    })
                  : ghPrService.mergePullRequest(token, autoMergeArgs)
                ).pipe(Effect.result)
                if (mergeRes._tag === "Success") {
                  nextStatus = "merged"
                  autoMergedPrIds.push(pr.id)
                } else {
                  errors.push({ prId: pr.id, message: mergeRes.failure.message })
                }
              }

              const patched = yield* projectWorkspaceStore
                .updatePullRequest(principal.accountId, id, pr.id, {
                  status: nextStatus,
                  title: synced.title,
                  additions: synced.additions,
                  deletions: synced.deletions,
                  ciPassed: synced.ciPassed,
                  ciInProgress: synced.ciInProgress,
                  ciFailed: synced.ciFailed
                })
                .pipe(Effect.orElseSucceed(() => null))
              if (patched) updatedPrs.push(patched)

              if (directive.shouldAutoFixCi && directive.autoFixPrompt) {
                yield* hub
                  .startTurn(
                    pr.conversationId,
                    { task: directive.autoFixPrompt, projectId: id },
                    {
                      accountId: principal.accountId,
                      accountKind: principal.kind,
                      workosUserId: principal.workosUserId,
                      organizationId: principal.organizationId,
                      label: principal.label,
                      email: principal.email,
                      callbackUrl
                    }
                  )
                  .pipe(Effect.ignore)
                autoFixedPrIds.push(pr.id)
              }
            }

            return yield* jsonResponse(
              {
                prs: updatedPrs,
                syncedCount: updatedPrs.length,
                autoFixedPrIds,
                autoMergedPrIds,
                errors
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/projects/:id/prs/:prId/merge",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const params = yield* HttpRouter.params
            const prId = (params["prId"] ?? "").trim()
            if (prId.length === 0) return yield* jsonError(400, "Invalid PR id")

            const workspaceData = yield* projectWorkspaceStore.getWorkspace(principal.accountId, id)
            if (!workspaceData) return yield* jsonError(404, "Project not found")
            const targetPr = workspaceData.pullRequests.find((p) => p.id === prId)
            if (!targetPr) return yield* jsonError(404, "Pull request not found")

            const prProvider = detectSourceControlProvider({
              url: targetPr.url,
              repoSlug: targetPr.repoSlug
            })
            const gitlabDriver =
              prProvider === "gitlab" && sourceControlRegistryOpt._tag === "Some"
                ? sourceControlRegistryOpt.value.getDriver("gitlab")
                : null

            const token = gitlabDriver
              ? yield* gitlabDriver.resolveToken(principal.accountId, principal)
              : yield* ghPrService.resolveToken(principal.accountId, principal)
            if (!token) {
              return yield* jsonError(
                412,
                gitlabDriver
                  ? "Connect GitLab credentials to merge merge requests directly on GitLab."
                  : "Connect GitHub in Environments to merge pull requests directly on GitHub."
              )
            }

            const rawBody = yield* req.json.pipe(Effect.orElseSucceed(() => ({})))
            const bodyRec =
              typeof rawBody === "object" && rawBody !== null && !Array.isArray(rawBody)
                ? (rawBody as Record<string, unknown>)
                : {}
            const rawMethod = bodyRec["mergeMethod"]
            const mergeMethod: "squash" | "merge" | "rebase" | undefined =
              rawMethod === "squash" || rawMethod === "merge" || rawMethod === "rebase"
                ? rawMethod
                : undefined
            const commitTitle =
              typeof bodyRec["commitTitle"] === "string" && bodyRec["commitTitle"].trim().length > 0
                ? bodyRec["commitTitle"].trim()
                : undefined

            const headerIdemKey =
              typeof req.headers["idempotency-key"] === "string" &&
              req.headers["idempotency-key"].trim().length > 0
                ? req.headers["idempotency-key"].trim()
                : undefined
            const pathPolicy = extractProjectPathPolicy(workspaceData.project)
            const mergeArgs = {
              repoSlug: targetPr.repoSlug,
              prNumber: targetPr.prNumber,
              ...(mergeMethod !== undefined ? { mergeMethod } : {}),
              ...(commitTitle !== undefined ? { commitTitle } : {}),
              ...pathPolicy
            }
            const latestPrTurn = targetPr.conversationId
              ? yield* store
                  .getLatestTurn(principal.accountId, targetPr.conversationId)
                  .pipe(Effect.orElseSucceed(() => null))
              : null
            const executeMerge = (
              idempotencyKey?: string
            ): Effect.Effect<
              { readonly merged: boolean; readonly sha: string | null; readonly message: string },
              GitHubPrError | SourceControlError
            > =>
              gitlabDriver
                ? gitlabDriver.mergePullRequest(token, {
                    ...mergeArgs,
                    ...(idempotencyKey !== undefined ? { idempotencyKey } : {})
                  })
                : ghPrService.mergePullRequest(token, {
                    ...mergeArgs,
                    ...(idempotencyKey !== undefined ? { idempotencyKey } : {})
                  })
            const merged = latestPrTurn
              ? yield* executeWithSideEffectOutbox(store, {
                  ctx: {
                    accountId: principal.accountId,
                    conversationId: targetPr.conversationId,
                    turnId: latestPrTurn.id,
                    ...(headerIdemKey !== undefined ? { idempotencyKey: headerIdemKey } : {}),
                    sourceDevice: "control_plane"
                  },
                  target: gitlabDriver ? "gitlab" : "github",
                  toolName: gitlabDriver ? "gitlab.merge_pull_request" : "github.merge_pull_request",
                  args: mergeArgs,
                  summary: `Merge ${targetPr.repoSlug}${gitlabDriver ? "!" : "#"}${targetPr.prNumber}`,
                  execute: (idempotencyKey) => executeMerge(idempotencyKey),
                  extractReceipt: (m) => ({
                    status: "committed",
                    externalId: `${targetPr.repoSlug}${gitlabDriver ? "!" : "#"}${targetPr.prNumber}`,
                    ...(m.sha ? { commitSha: m.sha } : {}),
                    httpStatus: 200
                  })
                })
              : yield* executeMerge(headerIdemKey)
            const updated = yield* projectWorkspaceStore.updatePullRequest(
              principal.accountId,
              id,
              prId,
              { status: "merged" }
            )
            yield* store
              .autoSettleByPrMerge(principal.accountId, {
                ...(targetPr.conversationId ? { conversationId: targetPr.conversationId } : {}),
                ...(targetPr.branchName ? { branchName: targetPr.branchName } : {}),
                projectId: id
              })
              .pipe(Effect.catch(() => Effect.void))
            return yield* jsonResponse(
              {
                pr: updated,
                sha: merged.sha,
                message: merged.message
              },
              200
            )
          }).pipe(
            Effect.catch((err) =>
              err instanceof GitHubPrError || err instanceof SourceControlError
                ? jsonError(err.status, err.message)
                : mapAnyError(err)
            )
          )
      ),

      HttpRouter.route(
        "PATCH",
        "/api/projects/:id/prs/:prId",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const params = yield* HttpRouter.params
            const prId = (params["prId"] ?? "").trim()
            if (prId.length === 0) return yield* jsonError(400, "Invalid PR id")
            const payload = yield* decodeJsonBody(PatchPullRequestRequest, req)
            const pr = yield* projectWorkspaceStore.updatePullRequest(
              principal.accountId,
              id,
              prId,
              payload
            )
            if (!pr) return yield* jsonError(404, "Pull request not found")
            return yield* jsonResponse({ pr }, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/projects/:id/library",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const payload = yield* decodeJsonBody(UpsertLibraryItemRequest, req)
            const item = yield* projectWorkspaceStore.upsertLibraryItem(
              principal.accountId,
              id,
              payload
            )
            return yield* jsonResponse({ item }, 201)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/projects/:id/library/:itemId/comments",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const params = yield* HttpRouter.params
            const itemId = (params["itemId"] ?? "").trim()
            if (itemId.length === 0) return yield* jsonError(400, "Invalid library item id")
            const payload = yield* decodeJsonBody(AddLibraryCommentRequest, req)
            const item = yield* projectWorkspaceStore.addLibraryComment(
              principal.accountId,
              id,
              itemId,
              principal.label || principal.email || "Member",
              payload.text
            )
            if (!item) return yield* jsonError(404, "Library item not found")
            return yield* jsonResponse({ item }, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/projects/:id/library/upload",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const payload = yield* decodeJsonBody(
              Schema.Struct({
                fileName: Schema.String,
                mimeType: Schema.optional(Schema.String),
                dataBase64: Schema.String,
                title: Schema.optional(Schema.String),
                folder: Schema.optional(Schema.String),
                kind: Schema.optional(Schema.Literals(["upload", "artifact"])),
                pinned: Schema.optional(Schema.Boolean)
              }),
              req
            )
            const fileName = payload.fileName.trim().slice(0, 180)
            if (fileName.length === 0) {
              return yield* jsonError(400, "fileName is required")
            }
            const cleanBase64 = payload.dataBase64.replace(/^data:[^;]+;base64,/i, "").trim()
            const bytes = new Uint8Array(Buffer.from(cleanBase64, "base64"))
            if (bytes.byteLength === 0) {
              return yield* jsonError(400, "Uploaded file cannot be empty")
            }
            if (bytes.byteLength > MAX_LIBRARY_UPLOAD_BYTES) {
              return yield* jsonError(
                413,
                `Uploaded file exceeds the ${Math.round(MAX_LIBRARY_UPLOAD_BYTES / (1024 * 1024))}MB limit.`
              )
            }
            const mimeType = inferLibraryMimeType(fileName, payload.mimeType)
            let storageId: string | undefined
            if (projectWorkspaceStore.storeLibraryBlob) {
              const stored = yield* projectWorkspaceStore.storeLibraryBlob(
                principal.accountId,
                id,
                { bytes, mimeType }
              )
              storageId = stored.storageId
            }
            const isText = isTextLibraryMimeType(mimeType, fileName)
            const content = isText
              ? new TextDecoder("utf-8", { fatal: false }).decode(bytes).slice(0, 120000)
              : `Binary file: ${fileName} (${mimeType}, ${bytes.byteLength.toLocaleString("en-US")} bytes)`
            const title = (payload.title ?? "").trim() || fileName
            const item = yield* projectWorkspaceStore.upsertLibraryItem(principal.accountId, id, {
              kind: payload.kind ?? "upload",
              folder: (payload.folder ?? "").trim() || "Uploads",
              title,
              mimeType,
              content,
              summary: isText
                ? content.replace(/\s+/g, " ").trim().slice(0, 160)
                : `${fileName} · ${mimeType} · ${Math.max(1, Math.round(bytes.byteLength / 1024))} KB`,
              ...(storageId !== undefined ? { storageId } : {}),
              byteLength: bytes.byteLength,
              fileName,
              ...(payload.pinned !== undefined ? { pinned: payload.pinned } : {})
            })
            return yield* jsonResponse({ item }, 201)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "GET",
        "/api/projects/:id/library/:itemId/blob",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const params = yield* HttpRouter.params
            const itemId = (params["itemId"] ?? "").trim()
            if (itemId.length === 0) return yield* jsonError(400, "Invalid library item id")
            const workspaceData = yield* projectWorkspaceStore.getWorkspace(principal.accountId, id)
            if (!workspaceData) return yield* jsonError(404, "Project not found")
            const item = workspaceData.libraryItems.find((i) => i.id === itemId)
            if (!item) return yield* jsonError(404, "Library item not found")

            const safeName = (item.fileName || item.title || "library-item")
              .replace(/[^a-zA-Z0-9._-]+/g, "-")
              .slice(0, 120)

            if (item.storageId) {
              if (projectWorkspaceStore.getLibraryBlobUrl) {
                const url = yield* projectWorkspaceStore
                  .getLibraryBlobUrl(principal.accountId, id, item.storageId)
                  .pipe(Effect.orElseSucceed(() => null))
                if (url) {
                  return HttpServerResponse.empty({
                    status: 302,
                    headers: {
                      location: url,
                      "cache-control": "private, no-store"
                    }
                  })
                }
              }
              const memBlob = projectWorkspaceStore.getMemoryLibraryBlob?.(item.storageId) ?? null
              if (memBlob) {
                return HttpServerResponse.uint8Array(memBlob.bytes, {
                  status: 200,
                  headers: {
                    "content-type": memBlob.mimeType || item.mimeType || "application/octet-stream",
                    "content-disposition": `inline; filename="${safeName}"`,
                    "cache-control": "private, no-store"
                  }
                })
              }
            }

            return HttpServerResponse.text(item.content, {
              status: 200,
              headers: {
                "content-type": `${item.mimeType || "text/plain"}; charset=utf-8`,
                "content-disposition": `inline; filename="${safeName}"`,
                "cache-control": "private, no-store"
              }
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "DELETE",
        "/api/projects/:id/library/:itemId",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const params = yield* HttpRouter.params
            const itemId = (params["itemId"] ?? "").trim()
            if (itemId.length === 0) return yield* jsonError(400, "Invalid library item id")
            const ok = yield* projectWorkspaceStore.removeLibraryItem(
              principal.accountId,
              id,
              itemId
            )
            return yield* jsonResponse({ ok, id: itemId }, ok ? 200 : 404)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/projects/:id/routines",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const payload = yield* decodeJsonBody(UpsertRoutineRequest, req)
            const routine = yield* projectWorkspaceStore.upsertRoutine(
              principal.accountId,
              id,
              payload
            )
            return yield* jsonResponse({ routine }, 201)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "PATCH",
        "/api/projects/:id/routines/:routineId",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const params = yield* HttpRouter.params
            const routineId = (params["routineId"] ?? "").trim()
            if (routineId.length === 0) return yield* jsonError(400, "Invalid routine id")
            const payload = yield* decodeJsonBody(
              Schema.Struct({ enabled: Schema.Boolean }),
              req
            )
            const routine = yield* projectWorkspaceStore.toggleRoutine(
              principal.accountId,
              id,
              routineId,
              payload.enabled
            )
            if (!routine) return yield* jsonError(404, "Routine not found")
            return yield* jsonResponse({ routine }, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/projects/:id/routines/:routineId/run",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const params = yield* HttpRouter.params
            const routineId = (params["routineId"] ?? "").trim()
            if (routineId.length === 0) return yield* jsonError(400, "Invalid routine id")
            const callbackUrl = resolveSandboxCallbackUrl(req)
            const out = yield* projectCoordinator.runRoutineNow(
              principal.accountId,
              id,
              routineId,
              {
                accountId: principal.accountId,
                accountKind: principal.kind,
                workosUserId: principal.workosUserId,
                organizationId: principal.organizationId,
                label: principal.label,
                email: principal.email,
                callbackUrl
              }
            )
            return yield* jsonResponse(out, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "DELETE",
        "/api/projects/:id/routines/:routineId",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const params = yield* HttpRouter.params
            const routineId = (params["routineId"] ?? "").trim()
            if (routineId.length === 0) return yield* jsonError(400, "Invalid routine id")
            const ok = yield* projectWorkspaceStore.removeRoutine(
              principal.accountId,
              id,
              routineId
            )
            return yield* jsonResponse({ ok, id: routineId }, ok ? 200 : 404)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "PUT",
        "/api/projects/:id/connectors/:slug",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const params = yield* HttpRouter.params
            const slug = (params["slug"] ?? "").trim()
            if (slug.length === 0) return yield* jsonError(400, "Invalid connector slug")
            const payload = yield* decodeJsonBody(ToggleConnectorRequest, req)
            const connector = yield* projectWorkspaceStore.toggleConnector(
              principal.accountId,
              id,
              slug,
              payload
            )
            return yield* jsonResponse({ connector }, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "PUT",
        "/api/projects/:id/memory",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const payload = yield* decodeJsonBody(UpdateMemoryRequest, req)
            const existing = yield* teamProjectStore.getProject(principal.accountId, id)
            if (!existing) return yield* jsonError(404, "Project not found")
            const nextDoc =
              payload.mode === "instruction"
                ? applyMemoryInstruction(existing.memoryDoc ?? "", payload.text)
                : payload.text
            const project = yield* projectWorkspaceStore.updateMemory(
              principal.accountId,
              id,
              nextDoc
            )
            return yield* jsonResponse({ project }, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/internal/projects/routines/tick",
        (req) =>
          Effect.gen(function*() {
            const expectedSecret = (process.env["OA_CONVEX_INTERNAL_SECRET"] ?? "").trim()
            if (expectedSecret.length === 0) {
              return yield* jsonError(503, "internal_secret_unconfigured")
            }
            const direct = (req.headers["x-oa-convex-secret"] ?? "").trim()
            const authHeader = (req.headers["authorization"] ?? "").trim()
            const presented =
              direct.length > 0
                ? direct
                : /^bearer\s+/i.test(authHeader)
                  ? authHeader.replace(/^bearer\s+/i, "").trim()
                  : ""
            const expectedBuf = Buffer.from(expectedSecret, "utf8")
            const presentedBuf = Buffer.from(presented, "utf8")
            if (
              presentedBuf.length !== expectedBuf.length ||
              !timingSafeEqual(presentedBuf, expectedBuf)
            ) {
              return yield* jsonError(401, "unauthorized")
            }

            const payload = yield* decodeJsonBody(
              Schema.Struct({
                routines: Schema.Array(
                  Schema.Struct({
                    routineId: Schema.String,
                    projectId: Schema.String,
                    accountId: Schema.String,
                    runId: Schema.optional(Schema.String),
                    idempotencyKey: Schema.optional(Schema.String),
                    scheduledSlotUtc: Schema.optional(Schema.Number),
                    attempt: Schema.optional(Schema.Number),
                    name: Schema.optional(Schema.String),
                    prompt: Schema.optional(Schema.String),
                    cronExpression: Schema.optional(Schema.String),
                    timezone: Schema.optional(Schema.String),
                    nextRunMs: Schema.optional(Schema.Number)
                  })
                )
              }),
              req
            )
            const callbackUrl = resolveSandboxCallbackUrl(req)
            let dispatched = 0
            const failed: Array<{ readonly routineId: string; readonly error: string }> = []
            const results: Array<{
              readonly routineId: string
              readonly runId?: string | undefined
              readonly conversationId: string
            }> = []
            for (const item of payload.routines) {
              const res = yield* projectCoordinator
                .runRoutineNow(item.accountId, item.projectId, item.routineId, {
                  accountId: item.accountId,
                  accountKind: "person",
                  callbackUrl,
                  ...(item.nextRunMs !== undefined ? { nextRunMs: item.nextRunMs } : {})
                })
                .pipe(Effect.result)
              if (res._tag === "Success") {
                dispatched += 1
                results.push({
                  routineId: item.routineId,
                  ...(item.runId !== undefined ? { runId: item.runId } : {}),
                  conversationId: res.success.thread.conversationId
                })
              } else {
                failed.push({ routineId: item.routineId, error: res.failure.message })
              }
            }
            return yield* jsonResponse(
              {
                ok: true,
                claimed: payload.routines.length,
                dispatched,
                failed,
                results
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/projects/:id/prs/:prId/verify",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const params = yield* HttpRouter.params
            const prId = (params["prId"] ?? "").trim()
            if (prId.length === 0) return yield* jsonError(400, "Invalid PR id")
            const rawBody = yield* req.json.pipe(Effect.orElseSucceed(() => ({})))
            const bodyRec =
              typeof rawBody === "object" && rawBody !== null && !Array.isArray(rawBody)
                ? (rawBody as Record<string, unknown>)
                : {}
            const headSha =
              typeof bodyRec["headSha"] === "string" && bodyRec["headSha"].trim().length > 0
                ? bodyRec["headSha"].trim()
                : undefined
            const verificationCommands = Array.isArray(bodyRec["verificationCommands"])
              ? bodyRec["verificationCommands"].filter((c): c is string => typeof c === "string")
              : undefined
            const res = yield* projectCoordinator.spawnIndependentVerifierForPr(
              principal.accountId,
              id,
              prId,
              {
                ...(headSha !== undefined ? { headSha } : {}),
                ...(verificationCommands !== undefined ? { verificationCommands } : {})
              }
            )
            return yield* jsonResponse(res, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/projects/:id/merge-queue/process",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const rawBody = yield* req.json.pipe(Effect.orElseSucceed(() => ({})))
            const bodyRec =
              typeof rawBody === "object" && rawBody !== null && !Array.isArray(rawBody)
                ? (rawBody as Record<string, unknown>)
                : {}
            const postDeployBaseUrl =
              typeof bodyRec["postDeployBaseUrl"] === "string" &&
              bodyRec["postDeployBaseUrl"].trim().length > 0
                ? bodyRec["postDeployBaseUrl"].trim()
                : undefined
            const res = yield* projectCoordinator.processProjectMergeQueue(principal.accountId, id, {
              ...(postDeployBaseUrl !== undefined ? { postDeployBaseUrl } : {})
            })
            return yield* jsonResponse(res, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/projects/:id/health/verify",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const payload = yield* decodeJsonBody(
              Schema.Struct({
                baseUrl: Schema.String,
                conversationId: Schema.optional(Schema.NullOr(Schema.String)),
                prNumber: Schema.optional(Schema.Number),
                repoSlug: Schema.optional(Schema.String),
                mergeSha: Schema.optional(Schema.NullOr(Schema.String)),
                timeoutMs: Schema.optional(Schema.Number),
                pauseThreshold: Schema.optional(Schema.Number)
              }),
              req
            )
            const res = yield* projectCoordinator.runPostDeployHealthCheck(
              principal.accountId,
              id,
              payload
            )
            return yield* jsonResponse(res, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/internal/projects/merge-queue/tick",
        (req) =>
          Effect.gen(function*() {
            const expectedSecret = (process.env["OA_CONVEX_INTERNAL_SECRET"] ?? "").trim()
            if (expectedSecret.length === 0) {
              return yield* jsonError(503, "internal_secret_unconfigured")
            }
            const direct = (req.headers["x-oa-convex-secret"] ?? "").trim()
            const authHeader = (req.headers["authorization"] ?? "").trim()
            const presented =
              direct.length > 0
                ? direct
                : /^bearer\s+/i.test(authHeader)
                  ? authHeader.replace(/^bearer\s+/i, "").trim()
                  : ""
            const expectedBuf = Buffer.from(expectedSecret, "utf8")
            const presentedBuf = Buffer.from(presented, "utf8")
            if (
              presentedBuf.length !== expectedBuf.length ||
              !timingSafeEqual(presentedBuf, expectedBuf)
            ) {
              return yield* jsonError(401, "unauthorized")
            }

            const payload = yield* decodeJsonBody(
              Schema.Struct({
                projects: Schema.Array(
                  Schema.Struct({
                    projectId: Schema.String,
                    accountId: Schema.String
                  })
                ),
                postDeployBaseUrl: Schema.optional(Schema.String)
              }),
              req
            )

            let mergedCount = 0
            const results: Array<{
              readonly projectId: string
              readonly status: string
              readonly mergedPrNumber: number | null
              readonly notifiedSiblings: number
              readonly escalatedCount: number
              readonly postDeployHealthy?: boolean | undefined
              readonly error?: string | undefined
            }> = []

            for (const item of payload.projects) {
              const res = yield* projectCoordinator
                .processProjectMergeQueue(item.accountId, item.projectId, {
                  ...(payload.postDeployBaseUrl !== undefined
                    ? { postDeployBaseUrl: payload.postDeployBaseUrl }
                    : {})
                })
                .pipe(Effect.result)
              if (res._tag === "Success") {
                if (res.success.queue.status === "merged") {
                  mergedCount += 1
                }
                results.push({
                  projectId: item.projectId,
                  status: res.success.queue.status,
                  mergedPrNumber: res.success.queue.mergedPr?.prNumber ?? null,
                  notifiedSiblings: res.success.queue.notifiedSiblings.length,
                  escalatedCount: res.success.queue.escalatedPrs.length,
                  ...(res.success.postDeployHealth !== undefined
                    ? { postDeployHealthy: res.success.postDeployHealth.report.healthy }
                    : {})
                })
              } else {
                results.push({
                  projectId: item.projectId,
                  status: "error",
                  mergedPrNumber: null,
                  notifiedSiblings: 0,
                  escalatedCount: 0,
                  error: res.failure.message
                })
              }
            }

            return yield* jsonResponse(
              {
                ok: true,
                processedProjects: payload.projects.length,
                mergedCount,
                results
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/webhooks/github",
        (req) =>
          Effect.gen(function*() {
            const secret = (process.env["OA_GITHUB_WEBHOOK_SECRET"] ?? "").trim()
            if (secret.length === 0) {
              return yield* jsonError(503, "github_webhook_secret_unconfigured")
            }
            const rawBody = yield* req.text.pipe(
              Effect.mapError(() => new ProjectWorkspaceStoreError("Unable to read webhook body", 400))
            )
            const signature256 = req.headers["x-hub-signature-256"]
            if (
              !verifyGitHubWebhookSignature({
                rawBody,
                signature256Header: signature256,
                secret
              })
            ) {
              return yield* jsonError(401, "invalid_github_signature")
            }
            let parsedJson: unknown
            try {
              parsedJson = JSON.parse(rawBody)
            } catch {
              return yield* jsonError(400, "invalid_json")
            }
            const eventName = (req.headers["x-github-event"] ?? "").trim()
            const deliveryId = (req.headers["x-github-delivery"] ?? "").trim() || undefined
            const callbackUrl = resolveSandboxCallbackUrl(req)
            const parsedEvent = parseGitHubWebhookPayload(eventName, parsedJson)
            const result = yield* processGitHubWebhookEvent(
              {
                findTrackedPullRequests: (query) =>
                  projectWorkspaceStore.findPullRequestsByRepo
                    ? projectWorkspaceStore
                      .findPullRequestsByRepo(query)
                      .pipe(Effect.orElseSucceed(() => []))
                    : Effect.succeed([]),
                updatePullRequest: (accountId, projectId, prId, patch) =>
                  projectWorkspaceStore
                    .updatePullRequest(accountId, projectId, prId, patch)
                    .pipe(Effect.orElseSucceed(() => null)),
                dispatchThreadTurn: ({ accountId, projectId, conversationId, prompt }) =>
                  hub
                    .startTurn(
                      conversationId,
                      { task: prompt, projectId },
                      { accountId, accountKind: "person", callbackUrl }
                    )
                    .pipe(Effect.asVoid, Effect.orElseSucceed(() => undefined)),
                tryAutoMergePr: ({ accountId, projectId, pr }) =>
                  Effect.gen(function*() {
                    const token = yield* ghPrService.resolveToken(accountId)
                    if (!token) {
                      return { merged: false, error: "github_token_unavailable" }
                    }
                    const proj = yield* teamProjectStore
                      .getProject(accountId, projectId)
                      .pipe(Effect.orElseSucceed(() => null))
                    const mergeRes = yield* ghPrService
                      .mergePullRequest(token, {
                        repoSlug: pr.repoSlug,
                        prNumber: pr.prNumber,
                        ...extractProjectPathPolicy(proj)
                      })
                      .pipe(Effect.result)
                    if (mergeRes._tag === "Success") {
                      return { merged: true }
                    }
                    return { merged: false, error: mergeRes.failure.message }
                  }),
                spawnIndependentVerifier: ({ accountId, projectId, pr, headSha }) =>
                  Effect.gen(function*() {
                    const ws = yield* projectWorkspaceStore
                      .getWorkspace(accountId, projectId)
                      .pipe(Effect.orElseSucceed(() => null))
                    if (!ws || ws.project.paused === true || ws.project.archived === true) {
                      return { status: "skipped_paused" }
                    }
                    const res = yield* autonomousOrchestrator
                      .spawnIndependentVerifier({
                        accountId,
                        projectId,
                        projectName: ws.project.name,
                        repoSlug: pr.repoSlug,
                        prId: pr.id,
                        prNumber: pr.prNumber,
                        prTitle: pr.title,
                        branchName: pr.branchName,
                        ...(headSha !== null ? { headSha } : {}),
                        ...(pr.conversationId ? { authorConversationId: pr.conversationId } : {}),
                        ...(ws.project.allowedPathGlobs !== undefined
                          ? { allowedPathGlobs: ws.project.allowedPathGlobs }
                          : {}),
                        ...(ws.project.forbiddenPathGlobs !== undefined
                          ? { forbiddenPathGlobs: ws.project.forbiddenPathGlobs }
                          : {}),
                        ...(ws.project.threadModel || ws.project.defaultModel
                          ? {
                              model:
                                (ws.project.threadModel ?? ws.project.defaultModel) || undefined
                            }
                          : {}),
                        ...(ws.project.threadEffort ? { effort: ws.project.threadEffort } : {})
                      })
                      .pipe(
                        Effect.map((r) => ({
                          status: r.status,
                          runId: r.run?.runId ?? null,
                          verifierConversationId: r.run?.verifierConversationId ?? null
                        })),
                        Effect.orElseSucceed(() => ({
                          status: "error",
                          runId: null,
                          verifierConversationId: null
                        }))
                      )
                    return res
                  }),
                processMergeQueue: ({ accountId, projectId, triggerPr }) =>
                  Effect.gen(function*() {
                    const ws = yield* projectWorkspaceStore
                      .getWorkspace(accountId, projectId)
                      .pipe(Effect.orElseSucceed(() => null))
                    if (!ws || ws.project.paused === true || ws.project.archived === true) {
                      return {
                        status: "idle",
                        merged: false,
                        error: "project_paused_or_missing"
                      }
                    }
                    const byId = new Map<string, MergeQueuePrItem>()
                    for (const item of ws.pullRequests) {
                      byId.set(item.id, {
                        prId: item.id,
                        prNumber: item.prNumber,
                        repoSlug: item.repoSlug,
                        branchName: item.branchName,
                        status: item.status,
                        ciPassed: item.ciPassed,
                        ciFailed: item.ciFailed,
                        ciInProgress: item.ciInProgress,
                        autoMerge: item.autoMerge,
                        updatedAtMs: item.updatedAtMs,
                        projectId: item.projectId,
                        accountId,
                        conversationId: item.conversationId,
                        title: item.title,
                        url: item.url
                      })
                    }
                    // Ensure the triggering PR reflects the just-applied CI/approval update.
                    byId.set(triggerPr.id, {
                      prId: triggerPr.id,
                      prNumber: triggerPr.prNumber,
                      repoSlug: triggerPr.repoSlug,
                      branchName: triggerPr.branchName,
                      status: triggerPr.status,
                      ciPassed: triggerPr.ciPassed,
                      ciFailed: triggerPr.ciFailed,
                      ciInProgress: triggerPr.ciInProgress,
                      autoMerge: triggerPr.autoMerge,
                      updatedAtMs: triggerPr.updatedAtMs,
                      projectId: triggerPr.projectId,
                      accountId,
                      conversationId: triggerPr.conversationId,
                      title: triggerPr.title,
                      url: triggerPr.url
                    })
                    const consecutiveMainBreaks =
                      yield* autonomousOrchestrator.getPostDeployConsecutiveFailures(projectId)
                    const queueRes = yield* autonomousOrchestrator
                      .processMergeQueue({
                        accountId,
                        projectId,
                        candidates: Array.from(byId.values()),
                        budgetState: {
                          consecutiveMainBreaks,
                          ...(ws.project.dailyBudgetUsd !== undefined
                            ? { dailyBudgetUsd: ws.project.dailyBudgetUsd }
                            : {})
                        }
                      })
                      .pipe(Effect.result)
                    if (queueRes._tag === "Failure") {
                      return {
                        status: "merge_failed",
                        merged: false,
                        error: queueRes.failure.message
                      }
                    }
                    const q = queueRes.success
                    return {
                      status: q.status,
                      merged: q.status === "merged",
                      mergedPrId: q.mergedPr?.prId ?? null,
                      mergedPrNumber: q.mergedPr?.prNumber ?? null,
                      mergeSha: q.mergeSha,
                      notifiedSiblingCount: q.notifiedSiblings.length,
                      escalatedCount: q.escalatedPrs.length,
                      ...(q.reason !== undefined ? { error: q.reason } : {})
                    }
                  }),
                verifyPostDeployHealth: ({ accountId, projectId, pr, mergeSha }) =>
                  Effect.gen(function*() {
                    const healthBaseUrl = (process.env["OA_POST_DEPLOY_HEALTH_URL"] ?? "").trim()
                    if (healthBaseUrl.length === 0) return null
                    const smoke = yield* autonomousOrchestrator.runPostDeploySmokeGate({
                      accountId,
                      projectId,
                      baseUrl: healthBaseUrl,
                      conversationId: pr.conversationId,
                      prNumber: pr.prNumber,
                      repoSlug: pr.repoSlug,
                      mergeSha
                    })
                    return {
                      healthy: smoke.report.healthy,
                      consecutiveFailures: smoke.report.consecutiveFailures,
                      shouldPauseProject: smoke.report.shouldPauseProject,
                      escalatedToUser: smoke.escalatedToUser,
                      projectPaused: smoke.projectPaused,
                      summary: smoke.report.summary
                    }
                  }),
                resolveMaxFixIterationsPerPr: ({ accountId, projectId }) =>
                  teamProjectStore
                    .getProject(accountId, projectId)
                    .pipe(
                      Effect.map((proj) => proj?.maxFixIterationsPerPr),
                      Effect.orElseSucceed(() => undefined)
                    ),
                updateThreadState: ({
                  accountId,
                  projectId,
                  conversationId,
                  triageState,
                  triageSummary,
                  blockedQuestion
                }) =>
                  projectWorkspaceStore
                    .updateThreadState(accountId, projectId, conversationId, {
                      triageState,
                      triageSummary,
                      blockedQuestion
                    })
                    .pipe(Effect.asVoid, Effect.orElseSucceed(() => undefined)),
                onPrMergedAutoSettle: ({
                  accountId,
                  projectId,
                  conversationId,
                  branchName
                }) =>
                  store
                    .autoSettleByPrMerge(accountId, {
                      ...(conversationId ? { conversationId } : {}),
                      ...(branchName ? { branchName } : {}),
                      projectId
                    })
                    .pipe(Effect.asVoid, Effect.orElseSucceed(() => undefined)),
                onCoordinatorRollup: ({
                  accountId,
                  projectId,
                  kind,
                  repoSlug,
                  prNumber,
                  summary,
                  conversationId
                }) =>
                  postWebhookCoordinatorRollup(
                    { workspaceStore: projectWorkspaceStore, eventStore: store },
                    {
                      accountId,
                      projectId,
                      kind,
                      repoSlug,
                      prNumber,
                      summary,
                      conversationId
                    }
                  ).pipe(Effect.asVoid, Effect.orElseSucceed(() => undefined)),
                stateStore: webhookStateStore
              },
              parsedEvent,
              { ...(deliveryId !== undefined ? { deliveryId } : {}) }
            )
            return yield* jsonResponse(
              {
                ok: true,
                event: parsedEvent.kind,
                matchedPrCount: result.matchedPrCount,
                duplicate: result.duplicate,
                actions: result.actions
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      // ---- Connected Desktop Hosts (NIP-HOST + NIP-REACH + NIP-TERM, #14152) ----
      HttpRouter.route(
        "GET",
        "/api/desktop/hosts",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const data = yield* desktopHub.listHosts(principal.accountId)
            return yield* jsonResponse(data, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      // iOS / Mobile Environments compatibility projection backed by live DesktopHostHub
      HttpRouter.route(
        "GET",
        "/api/chat/environments/v1",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const data = yield* desktopHub.listHosts(principal.accountId)
            const environments = data.hosts.map((h) => ({
              host_pubkey: h.id,
              display_name: h.label || h.hostname || h.id.slice(0, 12),
              os: [h.platform, h.arch].filter(Boolean).join("/"),
              online: h.online,
              last_seen_ms: h.lastSeenMs,
              epoch: h.epoch,
              workspaces: h.workspaceRoots.map((root, idx) => ({
                workspace_id: `ws_${idx}_${root.split("/").filter(Boolean).pop() || "root"}`,
                name: root.split("/").filter(Boolean).pop() || root,
                local_path: root,
                repo_remote: "",
                repo_canonical: "",
                branch: ""
              }))
            }))
            return yield* jsonResponse({ environments }, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/desktop/token",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const origin = resolveRequestOrigin(req)
            const ttlSeconds = 60 * 60 * 24 * 14
            const nowMs = Date.now()
            const token =
              auth.sessionSecret.length > 0
                ? signSessionToken(
                  {
                    accountId: principal.accountId,
                    kind: principal.kind,
                    label: principal.label,
                    workosUserId: principal.workosUserId,
                    email: principal.email,
                    organizationId: principal.organizationId
                  },
                  auth.sessionSecret,
                  { nowMs, ttlSeconds }
                )
                : ""
            const bridgeUrl = `${origin}/desktop-host-bridge.mjs`
            const cliUrl = `${origin}/oa-desktop.cjs`
            const installPrefix = `mkdir -p ~/.openagents/bin && curl -fsSL ${bridgeUrl} -o ~/.openagents/bin/desktop-host-bridge.mjs && curl -fsSL ${cliUrl} -o ~/.openagents/bin/oa-desktop && chmod +x ~/.openagents/bin/oa-desktop`
            const command = token.length > 0
              ? `${installPrefix} && node ~/.openagents/bin/desktop-host-bridge.mjs --origin ${origin} --token "${token}" --workspace "$PWD"`
              : `${installPrefix} && node ~/.openagents/bin/desktop-host-bridge.mjs --origin ${origin} --workspace "$PWD"`
            return yield* jsonResponse(
              {
                token,
                origin,
                expiresAtMs: nowMs + ttlSeconds * 1000,
                command
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/desktop/hosts/register",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const payload = yield* decodeJsonBody(RegisterDesktopHostRequest, req)
            const host = yield* desktopHub.registerHost(principal.accountId, payload)
            return yield* jsonResponse({ host }, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/desktop/hosts/:id/grants",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const payload = yield* decodeJsonBody(IssueDesktopGrantRequest, req).pipe(
              Effect.orElseSucceed(() => ({} as IssueDesktopGrantRequest))
            )
            const grant = yield* desktopHub.issueGrant(principal.accountId, hostId, payload)
            return yield* jsonResponse({ grant }, 201, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/desktop/hosts/:id/revoke",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const payload = yield* decodeJsonBody(RevokeDesktopHostRequest, req).pipe(
              Effect.orElseSucceed(() => ({} as RevokeDesktopHostRequest))
            )
            const result = yield* desktopHub.revokeHost(principal.accountId, hostId, payload)
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/desktop/hosts/:id/heartbeat",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const payload = yield* decodeJsonBody(HeartbeatDesktopHostRequest, req).pipe(
              Effect.orElseSucceed(() => ({} as HeartbeatDesktopHostRequest))
            )
            const result = yield* desktopHub.heartbeatHost(principal.accountId, hostId, payload)
            return yield* jsonResponse(
              {
                ok: true,
                epoch: result.epoch,
                ...(result.control !== undefined ? { control: result.control } : {})
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "GET",
        "/api/desktop/hosts/:id/poll",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const url = new URL(req.url, "http://localhost")
            const waitRaw = Number(url.searchParams.get("waitMs") ?? "15000")
            const waitMs = Number.isFinite(waitRaw) ? waitRaw : 15000
            const drainingRaw = (url.searchParams.get("draining") ?? "").trim().toLowerCase()
            const draining = drainingRaw === "1" || drainingRaw === "true"
            const result = yield* desktopHub.pollPendingExec(principal.accountId, hostId, { waitMs, draining })
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/desktop/hosts/:id/results/:requestId",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const requestId = yield* readDesktopRequestId
            const payload = yield* decodeJsonBody(SubmitDesktopExecResultRequest, req)
            const result = yield* desktopHub.submitExecResult(principal.accountId, hostId, requestId, payload)
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      // ---- Detached Resumable Exec (Zero-VNC Fleet Daemon, #14174) ----
      HttpRouter.route(
        "POST",
        "/api/desktop/hosts/:id/exec/start",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const payload = yield* decodeJsonBody(StartDesktopExecOpRequest, req)
            const result = yield* desktopHub.startExecOp(principal.accountId, hostId, payload)
            const status = "queued" in result && result.queued ? 202 : 200
            return yield* jsonResponse(result, status, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/desktop/hosts/:id/exec/poll",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const payload = yield* decodeJsonBody(PollDesktopExecOpRequest, req)
            const result = yield* desktopHub.pollExecOp(principal.accountId, hostId, payload)
            const status = "queued" in result && result.queued ? 202 : 200
            return yield* jsonResponse(result, status, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/desktop/hosts/:id/exec/kill",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const payload = yield* decodeJsonBody(KillDesktopExecOpRequest, req)
            const result = yield* desktopHub.killExecOp(principal.accountId, hostId, payload)
            const status = "queued" in result && result.queued ? 202 : 200
            return yield* jsonResponse(result, status, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/desktop/hosts/:id/exec-results/:requestId",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const requestId = yield* readDesktopRequestId
            const payload = yield* decodeJsonBody(SubmitDesktopExecOpResultRequest, req)
            const result = yield* desktopHub.submitExecOpResult(principal.accountId, hostId, requestId, payload)
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      // ---- Audited Remote Control Actions (Zero-VNC Fleet Daemon, #14174) ----
      HttpRouter.route(
        "POST",
        "/api/desktop/hosts/:id/control",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const payload = yield* decodeJsonBody(DesktopHostControlRequest, req)
            const actor = principal.email || principal.label || principal.accountId
            const result = yield* desktopHub.dispatchControlCommand(principal.accountId, hostId, actor, payload)
            const status = result.result !== undefined ? 200 : 202
            return yield* jsonResponse(result, status, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/desktop/hosts/:id/control-results/:commandId",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const commandId = yield* readDesktopCommandId
            const payload = yield* decodeJsonBody(SubmitDesktopHostControlResultRequest, req)
            const result = yield* desktopHub.submitControlResult(principal.accountId, hostId, commandId, payload)
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "GET",
        "/api/desktop/hosts/:id/control-audit",
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const url = new URL(req.url, "http://localhost")
            const limitRaw = url.searchParams.get("limit")
            const limitNum = limitRaw !== null ? Number(limitRaw) : undefined
            const result = yield* desktopHub.listControlAudit(principal.accountId, hostId, {
              ...(limitNum !== undefined && Number.isFinite(limitNum) ? { limit: limitNum } : {})
            })
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "GET",
        "/api/internal/desktop/hosts",
        (req) =>
          Effect.gen(function*() {
            const url = new URL(req.url, "http://localhost")
            let accountId = ""
            if (verifySandboxBridgeToken(req)) {
              accountId = (url.searchParams.get("accountId") ?? "").trim()
              if (accountId.length === 0) {
                return yield* jsonError(400, "accountId query parameter is required")
              }
            } else {
              const principal = yield* authenticate(req)
              accountId = principal.accountId
            }
            const data = yield* desktopHub.listHosts(accountId)
            return yield* jsonResponse(data, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      HttpRouter.route(
        "POST",
        "/api/internal/desktop/exec",
        (req) =>
          Effect.gen(function*() {
            const payload = yield* decodeJsonBody(ExecDesktopCommandRequest, req)
            let accountId = ""
            if (verifySandboxBridgeToken(req)) {
              accountId = (payload.accountId ?? "").trim()
              if (accountId.length === 0) {
                return yield* jsonError(400, "accountId is required for bridge-authenticated desktop exec")
              }
            } else {
              const principal = yield* authenticate(req)
              accountId = principal.accountId
            }
            const outboxAlreadyRecorded = req.headers["x-oa-outbox-recorded"] === "1"
            const headerIdemKey =
              typeof req.headers["idempotency-key"] === "string" &&
              req.headers["idempotency-key"].trim().length > 0
                ? req.headers["idempotency-key"].trim()
                : undefined
            const explicitIdemKey = headerIdemKey ?? payload.idempotencyKey?.trim() ?? undefined
            const verifiedRetry =
              payload.verifiedRetry === true || req.headers["x-oa-verified-retry"] === "true"
            const confirmationToken =
              payload.confirmationToken?.trim() ||
              (typeof req.headers["x-oa-confirmation-token"] === "string"
                ? req.headers["x-oa-confirmation-token"].trim()
                : undefined) ||
              undefined
            const turnId = payload.turnId?.trim() || ""
            const conversationId = payload.conversationId?.trim() || ""

            const result =
              !outboxAlreadyRecorded &&
              turnId.length > 0 &&
              conversationId.length > 0 &&
              payload.readOnly !== true
                ? yield* executeWithSideEffectOutbox(store, {
                    ctx: {
                      accountId,
                      conversationId,
                      turnId,
                      ...(payload.toolCallId !== undefined ? { toolCallId: payload.toolCallId } : {}),
                      ...(explicitIdemKey !== undefined ? { idempotencyKey: explicitIdemKey } : {}),
                      verifiedRetry,
                      ...(confirmationToken !== undefined ? { confirmationToken } : {}),
                      sourceDevice: "control_plane"
                    },
                    target: "desktop_exec",
                    toolName: "desktop_exec",
                    args: {
                      command: payload.command,
                      ...(payload.hostId !== undefined ? { hostId: payload.hostId } : {}),
                      ...(payload.cwd !== undefined ? { cwd: payload.cwd } : {})
                    },
                    summary: payload.command.slice(0, 160),
                    execute: (idempotencyKey) =>
                      desktopHub.execCommand(accountId, { ...payload, idempotencyKey }),
                    extractReceipt: (r) => ({
                      status:
                        r.status === "completed" && (r.exitCode === 0 || r.exitCode === null)
                          ? "committed"
                          : "failed",
                      externalId: r.requestId,
                      httpStatus: 200,
                      ...(r.error ? { error: r.error } : {})
                    })
                  })
                : yield* desktopHub.execCommand(accountId, {
                    ...payload,
                    ...(explicitIdemKey !== undefined ? { idempotencyKey: explicitIdemKey } : {})
                  })
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      // ---- Hash-Chained Memory Ledger API (#14172) ----
      ...(() => {
        const InternalRememberMemoryFactRequest = Schema.Struct({
          ...RememberMemoryFactRequest.fields,
          accountId: Schema.optional(Schema.String)
        })
        const InternalReviseMemoryFactRequest = Schema.Struct({
          ...ReviseMemoryFactRequest.fields,
          accountId: Schema.optional(Schema.String)
        })
        const InternalForgetMemoryFactRequest = Schema.Struct({
          ...ForgetMemoryFactRequest.fields,
          accountId: Schema.optional(Schema.String)
        })

        const resolveInternalAccountId = (
          req: HttpServerRequest.HttpServerRequest,
          url?: URL,
          bodyAccountId?: string
        ): string | null => {
          const headerVal = req.headers["x-oa-account-id"]
          const fromHeader = typeof headerVal === "string" ? headerVal.trim() : ""
          if (fromHeader.length > 0) return fromHeader
          const fromQuery = url ? (url.searchParams.get("accountId") ?? "").trim() : ""
          if (fromQuery.length > 0) return fromQuery
          const fromBody = (bodyAccountId ?? "").trim()
          return fromBody.length > 0 ? fromBody : null
        }

        const handleSearchFacts = (
          req: HttpServerRequest.HttpServerRequest,
          accountId: string
        ) =>
          Effect.gen(function*() {
            const url = new URL(req.url, "http://localhost")
            const scope = parseMemoryScopeParam(url.searchParams.get("scope"))
            if (scope === "invalid") {
              return yield* jsonResponse(
                {
                  error: 'Invalid memory scope. Expected one of: "session", "user", "project", "team".',
                  code: "invalid_scope"
                },
                400
              )
            }
            const ownerKey =
              (url.searchParams.get("ownerKey") ?? url.searchParams.get("owner_key") ?? "").trim() ||
              undefined
            const query =
              (url.searchParams.get("q") ?? url.searchParams.get("query") ?? "").trim() || undefined
            const limitRaw = url.searchParams.get("limit")
            const limit =
              limitRaw !== null && limitRaw.trim().length > 0 && Number.isFinite(Number(limitRaw))
                ? Number(limitRaw)
                : undefined
            const nowMsRaw = url.searchParams.get("nowMs")
            const nowMs =
              nowMsRaw !== null && nowMsRaw.trim().length > 0 && Number.isFinite(Number(nowMsRaw))
                ? Number(nowMsRaw)
                : undefined

            const sessionId = (url.searchParams.get("sessionId") ?? "").trim()
            const projectId = (url.searchParams.get("projectId") ?? "").trim()
            const teamId = (url.searchParams.get("teamId") ?? "").trim()
            let scopes: Array<MemoryScopeTarget> | undefined
            if (
              scope === undefined &&
              (sessionId.length > 0 || projectId.length > 0 || teamId.length > 0)
            ) {
              scopes = [{ scope: "user", ownerKey: accountId }]
              if (sessionId.length > 0) scopes.push({ scope: "session", ownerKey: sessionId })
              if (projectId.length > 0) scopes.push({ scope: "project", ownerKey: projectId })
              if (teamId.length > 0) scopes.push({ scope: "team", ownerKey: teamId })
            }

            const result = yield* memoryStore.searchFacts(accountId, {
              ...(scope !== undefined ? { scope } : {}),
              ...(ownerKey !== undefined ? { ownerKey } : {}),
              ...(scopes !== undefined ? { scopes } : {}),
              ...(query !== undefined ? { query } : {}),
              ...(limit !== undefined ? { limit } : {}),
              ...(nowMs !== undefined ? { nowMs } : {})
            })
            return yield* jsonResponse(
              {
                ok: true,
                mode: memoryStore.mode,
                ...result
              },
              200,
              { "cache-control": "no-store" }
            )
          })

        const handleVerifyChain = (
          req: HttpServerRequest.HttpServerRequest,
          accountId: string
        ) =>
          Effect.gen(function*() {
            const url = new URL(req.url, "http://localhost")
            const scopeParam = parseMemoryScopeParam(url.searchParams.get("scope"))
            if (scopeParam === "invalid") {
              return yield* jsonResponse(
                {
                  error: 'Invalid memory scope. Expected one of: "session", "user", "project", "team".',
                  code: "invalid_scope"
                },
                400
              )
            }
            const scope: MemoryScope = scopeParam ?? "user"
            const ownerKey =
              (url.searchParams.get("ownerKey") ?? url.searchParams.get("owner_key") ?? "").trim() ||
              undefined
            const result = yield* memoryStore.verifyChain(accountId, {
              scope,
              ...(ownerKey !== undefined ? { ownerKey } : {})
            })
            return yield* jsonResponse(
              {
                mode: memoryStore.mode,
                ...result
              },
              200,
              { "cache-control": "no-store" }
            )
          })

        const parseForgetFromQuery = (url: URL) => {
          const queryKey = (url.searchParams.get("key") ?? "").trim()
          const queryScope = parseMemoryScopeParam(url.searchParams.get("scope"))
          if (queryKey.length === 0 && queryScope === undefined) {
            return { kind: "none" as const }
          }
          if (queryScope === "invalid" || queryScope === undefined) {
            return { kind: "invalid_scope" as const }
          }
          const ownerKey =
            (url.searchParams.get("ownerKey") ?? url.searchParams.get("owner_key") ?? "").trim() ||
            undefined
          const nowMsRaw = url.searchParams.get("nowMs")
          const nowMs =
            nowMsRaw !== null && nowMsRaw.trim().length > 0 && Number.isFinite(Number(nowMsRaw))
              ? Number(nowMsRaw)
              : undefined
          const payload: ForgetMemoryFactRequest = {
            scope: queryScope,
            ...(ownerKey !== undefined ? { ownerKey } : {}),
            key: queryKey,
            ...(nowMs !== undefined ? { nowMs } : {})
          }
          return { kind: "payload" as const, payload }
        }

        return [
          HttpRouter.route(
            "GET",
            "/api/memory/facts",
            (req) =>
              Effect.gen(function*() {
                const principal = yield* authenticate(req)
                return yield* handleSearchFacts(req, principal.accountId)
              }).pipe(Effect.catch(mapAnyError))
          ),

          HttpRouter.route(
            "POST",
            "/api/memory/facts",
            (req) =>
              Effect.gen(function*() {
                const principal = yield* authenticate(req)
                const payload = yield* decodeJsonBody(RememberMemoryFactRequest, req)
                const receipt = yield* memoryStore.rememberFact(principal.accountId, payload)
                return yield* jsonResponse(receipt, 201, { "cache-control": "no-store" })
              }).pipe(Effect.catch(mapAnyError))
          ),

          HttpRouter.route(
            "PATCH",
            "/api/memory/facts",
            (req) =>
              Effect.gen(function*() {
                const principal = yield* authenticate(req)
                const payload = yield* decodeJsonBody(ReviseMemoryFactRequest, req)
                const receipt = yield* memoryStore.reviseFact(principal.accountId, payload)
                return yield* jsonResponse(receipt, 200, { "cache-control": "no-store" })
              }).pipe(Effect.catch(mapAnyError))
          ),

          HttpRouter.route(
            "DELETE",
            "/api/memory/facts",
            (req) =>
              Effect.gen(function*() {
                const principal = yield* authenticate(req)
                const url = new URL(req.url, "http://localhost")
                const parsed = parseForgetFromQuery(url)
                if (parsed.kind === "invalid_scope") {
                  return yield* jsonResponse(
                    {
                      error: 'Query parameter "scope" must be one of: "session", "user", "project", "team".',
                      code: "invalid_scope"
                    },
                    400
                  )
                }
                const payload =
                  parsed.kind === "payload"
                    ? parsed.payload
                    : yield* decodeJsonBody(ForgetMemoryFactRequest, req)
                const receipt = yield* memoryStore.forgetFact(principal.accountId, payload)
                return yield* jsonResponse(receipt, 200, { "cache-control": "no-store" })
              }).pipe(Effect.catch(mapAnyError))
          ),

          HttpRouter.route(
            "GET",
            "/api/memory/verify",
            (req) =>
              Effect.gen(function*() {
                const principal = yield* authenticate(req)
                return yield* handleVerifyChain(req, principal.accountId)
              }).pipe(Effect.catch(mapAnyError))
          ),

          // ---- Secret-isolated Cloud Sandbox Bridge internal Memory Ledger endpoints (#14172) ----
          HttpRouter.route(
            "GET",
            "/api/internal/memory/facts",
            (req) =>
              Effect.gen(function*() {
                if (!verifySandboxBridgeToken(req)) {
                  return yield* jsonError(401, "Unauthorized sandbox memory request")
                }
                const url = new URL(req.url, "http://localhost")
                const accountId = resolveInternalAccountId(req, url)
                if (!accountId) {
                  return yield* jsonError(400, "accountId is required for bridge-authenticated memory requests")
                }
                return yield* handleSearchFacts(req, accountId)
              }).pipe(Effect.catch(mapAnyError))
          ),

          HttpRouter.route(
            "POST",
            "/api/internal/memory/facts",
            (req) =>
              Effect.gen(function*() {
                if (!verifySandboxBridgeToken(req)) {
                  return yield* jsonError(401, "Unauthorized sandbox memory request")
                }
                const body = yield* decodeJsonBody(InternalRememberMemoryFactRequest, req)
                const accountId = resolveInternalAccountId(req, undefined, body.accountId)
                if (!accountId) {
                  return yield* jsonError(400, "accountId is required for bridge-authenticated memory requests")
                }
                const { accountId: _ignored, ...payload } = body
                const receipt = yield* memoryStore.rememberFact(accountId, payload)
                return yield* jsonResponse(receipt, 201, { "cache-control": "no-store" })
              }).pipe(Effect.catch(mapAnyError))
          ),

          HttpRouter.route(
            "PATCH",
            "/api/internal/memory/facts",
            (req) =>
              Effect.gen(function*() {
                if (!verifySandboxBridgeToken(req)) {
                  return yield* jsonError(401, "Unauthorized sandbox memory request")
                }
                const body = yield* decodeJsonBody(InternalReviseMemoryFactRequest, req)
                const accountId = resolveInternalAccountId(req, undefined, body.accountId)
                if (!accountId) {
                  return yield* jsonError(400, "accountId is required for bridge-authenticated memory requests")
                }
                const { accountId: _ignored, ...payload } = body
                const receipt = yield* memoryStore.reviseFact(accountId, payload)
                return yield* jsonResponse(receipt, 200, { "cache-control": "no-store" })
              }).pipe(Effect.catch(mapAnyError))
          ),

          HttpRouter.route(
            "DELETE",
            "/api/internal/memory/facts",
            (req) =>
              Effect.gen(function*() {
                if (!verifySandboxBridgeToken(req)) {
                  return yield* jsonError(401, "Unauthorized sandbox memory request")
                }
                const url = new URL(req.url, "http://localhost")
                const parsed = parseForgetFromQuery(url)
                if (parsed.kind === "invalid_scope") {
                  return yield* jsonResponse(
                    {
                      error: 'Query parameter "scope" must be one of: "session", "user", "project", "team".',
                      code: "invalid_scope"
                    },
                    400
                  )
                }
                if (parsed.kind === "payload") {
                  const accountId = resolveInternalAccountId(req, url)
                  if (!accountId) {
                    return yield* jsonError(400, "accountId is required for bridge-authenticated memory requests")
                  }
                  const receipt = yield* memoryStore.forgetFact(accountId, parsed.payload)
                  return yield* jsonResponse(receipt, 200, { "cache-control": "no-store" })
                }
                const body = yield* decodeJsonBody(InternalForgetMemoryFactRequest, req)
                const accountId = resolveInternalAccountId(req, url, body.accountId)
                if (!accountId) {
                  return yield* jsonError(400, "accountId is required for bridge-authenticated memory requests")
                }
                const { accountId: _ignored, ...payload } = body
                const receipt = yield* memoryStore.forgetFact(accountId, payload)
                return yield* jsonResponse(receipt, 200, { "cache-control": "no-store" })
              }).pipe(Effect.catch(mapAnyError))
          ),

          HttpRouter.route(
            "GET",
            "/api/internal/memory/verify",
            (req) =>
              Effect.gen(function*() {
                if (!verifySandboxBridgeToken(req)) {
                  return yield* jsonError(401, "Unauthorized sandbox memory request")
                }
                const url = new URL(req.url, "http://localhost")
                const accountId = resolveInternalAccountId(req, url)
                if (!accountId) {
                  return yield* jsonError(400, "accountId is required for bridge-authenticated memory requests")
                }
                return yield* handleVerifyChain(req, accountId)
              }).pipe(Effect.catch(mapAnyError))
          )
        ]
      })(),

      // ---- Tenant-Scoped Cross-Chat & Project Thread Reading (`oa-chats`) ----
      ...(() => {
        const ChatListScope = Schema.Literals(["project", "account"])

        const InternalChatsListRequest = Schema.Struct({
          accountId: Schema.optional(Schema.String),
          projectId: Schema.optional(Schema.String),
          teamId: Schema.optional(Schema.String),
          scope: Schema.optional(ChatListScope),
          limit: Schema.optional(Schema.Number),
          includeArchived: Schema.optional(Schema.Boolean),
          includeEmpty: Schema.optional(Schema.Boolean)
        })

        const InternalChatsReadRequest = Schema.Struct({
          accountId: Schema.optional(Schema.String),
          conversationId: Schema.String,
          tail: Schema.optional(Schema.Number),
          maxChars: Schema.optional(Schema.Number)
        })

        const InternalChatsSearchRequest = Schema.Struct({
          accountId: Schema.optional(Schema.String),
          query: Schema.String,
          projectId: Schema.optional(Schema.String),
          teamId: Schema.optional(Schema.String),
          scope: Schema.optional(ChatListScope),
          limit: Schema.optional(Schema.Number),
          includeArchived: Schema.optional(Schema.Boolean)
        })

        const resolveChatsAccountId = (
          req: HttpServerRequest.HttpServerRequest,
          bodyAccountId?: string
        ) =>
          Effect.gen(function*() {
            const rawSandboxHeader =
              typeof req.headers["x-oa-sandbox-token"] === "string"
                ? req.headers["x-oa-sandbox-token"].trim()
                : ""
            if (verifySandboxBridgeToken(req)) {
              const headerVal = req.headers["x-oa-account-id"]
              const fromHeader = typeof headerVal === "string" ? headerVal.trim() : ""
              const fromBody = (bodyAccountId ?? "").trim()
              const resolved = fromHeader.length > 0 ? fromHeader : fromBody
              if (resolved.length === 0) {
                return { ok: false as const, status: 400, error: "accountId is required for bridge-authenticated chat requests" }
              }
              return { ok: true as const, accountId: resolved }
            }
            if (rawSandboxHeader.length > 0) {
              return { ok: false as const, status: 401, error: "Unauthorized sandbox chat request" }
            }
            const principal = yield* authenticate(req)
            return { ok: true as const, accountId: principal.accountId }
          })

        const resolveScopedConversations = (opts: {
          readonly accountId: string
          readonly projectId?: string | undefined
          readonly teamId?: string | undefined
          readonly scope?: "project" | "account" | undefined
          readonly limit: number
          readonly includeArchived: boolean
          readonly includeEmpty: boolean
        }) =>
          Effect.gen(function*() {
            const rawProjectId = (opts.projectId ?? "").trim()
            const rawTeamId = (opts.teamId ?? "").trim()
            const scope: "project" | "account" =
              opts.scope ?? (rawProjectId.length > 0 ? "project" : "account")
            const effectiveProjectId =
              scope === "account"
                ? undefined
                : rawProjectId.length > 0
                  ? rawProjectId
                  : undefined

            const wsBundle =
              effectiveProjectId !== undefined
                ? yield* projectWorkspaceStore
                  .getWorkspace(opts.accountId, effectiveProjectId)
                  .pipe(Effect.orElseSucceed(() => null))
                : null

            let effectiveTeamId: string | undefined =
              rawTeamId.length > 0 ? rawTeamId : (wsBundle?.project.teamId ?? undefined)

            if (effectiveTeamId !== undefined) {
              const allowedTeam = yield* teamProjectStore
                .getTeam(opts.accountId, effectiveTeamId)
                .pipe(Effect.orElseSucceed(() => null))
              if (allowedTeam === null) {
                return {
                  scope,
                  effectiveProjectId,
                  wsBundle: null,
                  conversations: [] as ReadonlyArray<ConversationSummary>
                }
              }
            }

            if (effectiveProjectId !== undefined && wsBundle === null) {
              const ownedProject = yield* teamProjectStore
                .getProject(opts.accountId, effectiveProjectId)
                .pipe(Effect.orElseSucceed(() => null))
              if (ownedProject === null) {
                effectiveTeamId = undefined
              }
            }

            // Fetch slightly over the requested limit so filtering empty rows still yields up to `limit`
            const fetchLimit = Math.min(250, Math.max(opts.limit * 2, MAX_CHAT_LIST_LIMIT))
            const rawConvs = yield* store.listConversations(opts.accountId, {
              includeArchived: opts.includeArchived,
              limit: fetchLimit,
              ...(effectiveProjectId !== undefined ? { projectId: effectiveProjectId } : {}),
              ...(effectiveTeamId !== undefined ? { teamId: effectiveTeamId } : {})
            })

            const filtered = opts.includeEmpty
              ? rawConvs
              : rawConvs.filter((c) => c.lastEventId > 0)

            return {
              scope,
              effectiveProjectId,
              wsBundle,
              conversations: filtered.slice(0, opts.limit)
            }
          })

        return [
          HttpRouter.route(
            "POST",
            "/api/internal/chats/list",
            (req) =>
              Effect.gen(function*() {
                const payload = yield* decodeJsonBody(InternalChatsListRequest, req)
                const authRes = yield* resolveChatsAccountId(req, payload.accountId)
                if (!authRes.ok) {
                  return yield* jsonError(authRes.status, authRes.error)
                }
                const limit = clampChatListLimit(payload.limit)
                const scoped = yield* resolveScopedConversations({
                  accountId: authRes.accountId,
                  projectId: payload.projectId,
                  teamId: payload.teamId,
                  scope: payload.scope,
                  limit,
                  includeArchived: payload.includeArchived === true,
                  includeEmpty: payload.includeEmpty === true
                })

                const threadByConvId = new Map(
                  (scoped.wsBundle?.threads ?? []).map((t) => [t.conversationId, t] as const)
                )
                const openPrsByConvId = new Map<string, Set<number>>()
                for (const t of scoped.wsBundle?.threads ?? []) {
                  for (const pr of t.prs) {
                    if (pr.status !== "merged" && pr.status !== "closed") {
                      const set = openPrsByConvId.get(t.conversationId) ?? new Set<number>()
                      set.add(pr.prNumber)
                      openPrsByConvId.set(t.conversationId, set)
                    }
                  }
                }
                for (const pr of scoped.wsBundle?.pullRequests ?? []) {
                  if (pr.status !== "merged" && pr.status !== "closed") {
                    const set = openPrsByConvId.get(pr.conversationId) ?? new Set<number>()
                    set.add(pr.prNumber)
                    openPrsByConvId.set(pr.conversationId, set)
                  }
                }

                const chats = scoped.conversations.map((c) => {
                  const thread = threadByConvId.get(c.id)
                  const openPrNumbers = Array.from(openPrsByConvId.get(c.id) ?? []).sort(
                    (a, b) => a - b
                  )
                  return {
                    id: c.id,
                    title: c.title,
                    projectId: c.projectId ?? null,
                    teamId: c.teamId ?? null,
                    pinned: c.pinned,
                    archived: c.archived,
                    lastEventId: c.lastEventId,
                    createdAtMs: c.createdAtMs,
                    updatedAtMs: c.updatedAtMs,
                    ...(scoped.wsBundle?.coordinatorConversationId === c.id
                      ? { isCoordinator: true }
                      : {}),
                    ...(thread !== undefined
                      ? {
                        triageState: thread.triageState,
                        branchName: thread.branchName,
                        triageSummary: thread.triageSummary,
                        openPrNumbers
                      }
                      : openPrNumbers.length > 0
                        ? { openPrNumbers }
                        : {})
                  }
                })

                return yield* jsonResponse(
                  {
                    ok: true,
                    scope: scoped.scope,
                    projectId: scoped.effectiveProjectId ?? null,
                    chats
                  },
                  200,
                  { "cache-control": "no-store" }
                )
              }).pipe(Effect.catch(mapAnyError))
          ),

          HttpRouter.route(
            "POST",
            "/api/internal/chats/read",
            (req) =>
              Effect.gen(function*() {
                const payload = yield* decodeJsonBody(InternalChatsReadRequest, req)
                const authRes = yield* resolveChatsAccountId(req, payload.accountId)
                if (!authRes.ok) {
                  return yield* jsonError(authRes.status, authRes.error)
                }
                const conversationId = payload.conversationId.trim()
                if (conversationId.length === 0) {
                  return yield* jsonError(400, "conversationId is required")
                }

                // STRICT TENANCY CHECK: verify conversation belongs to accountId (or an authorized team)
                const conv = yield* store.getConversation(authRes.accountId, conversationId)
                if (conv === null) {
                  return yield* jsonError(404, "Conversation not found")
                }
                if (conv.account !== authRes.accountId) {
                  const allowedTeam =
                    conv.teamId && conv.teamId.trim().length > 0
                      ? yield* teamProjectStore
                        .getTeam(authRes.accountId, conv.teamId)
                        .pipe(Effect.orElseSucceed(() => null))
                      : null
                  if (allowedTeam === null) {
                    return yield* jsonError(404, "Conversation not found")
                  }
                }

                const events = yield* loadAllConversationEvents(
                  store,
                  authRes.accountId,
                  conversationId
                )
                const folded = foldChatEventsToMessages(events, {
                  tail: payload.tail,
                  maxChars: clampChatReadChars(payload.maxChars)
                })

                return yield* jsonResponse(
                  {
                    ok: true,
                    conversation: {
                      id: conv.id,
                      title: conv.title,
                      projectId: conv.projectId ?? null,
                      updatedAtMs: conv.updatedAtMs
                    },
                    messages: folded.messages,
                    totalMessages: folded.totalMessages,
                    truncated: folded.truncated
                  },
                  200,
                  { "cache-control": "no-store" }
                )
              }).pipe(Effect.catch(mapAnyError))
          ),

          HttpRouter.route(
            "POST",
            "/api/internal/chats/search",
            (req) =>
              Effect.gen(function*() {
                const payload = yield* decodeJsonBody(InternalChatsSearchRequest, req)
                const authRes = yield* resolveChatsAccountId(req, payload.accountId)
                if (!authRes.ok) {
                  return yield* jsonError(authRes.status, authRes.error)
                }
                const query = payload.query.trim()
                if (query.length === 0) {
                  return yield* jsonError(400, "query is required")
                }

                const scoped = yield* resolveScopedConversations({
                  accountId: authRes.accountId,
                  projectId: payload.projectId,
                  teamId: payload.teamId,
                  scope: payload.scope,
                  limit: MAX_CHAT_LIST_LIMIT,
                  includeArchived: payload.includeArchived === true,
                  includeEmpty: false
                })

                const candidates = yield* Effect.forEach(
                  scoped.conversations,
                  (conv) =>
                    loadAllConversationEvents(store, authRes.accountId, conv.id).pipe(
                      Effect.map((events) => ({
                        conversationId: conv.id,
                        title: conv.title,
                        projectId: conv.projectId ?? null,
                        updatedAtMs: conv.updatedAtMs,
                        messages: foldChatEventsToMessages(events).messages
                      })),
                      Effect.orElseSucceed(() => ({
                        conversationId: conv.id,
                        title: conv.title,
                        projectId: conv.projectId ?? null,
                        updatedAtMs: conv.updatedAtMs,
                        messages: [] as ReadonlyArray<never>
                      }))
                    ),
                  { concurrency: 6 }
                )

                const results = searchAndRankChats(candidates, query, {
                  limit: clampChatSearchLimit(payload.limit)
                })

                return yield* jsonResponse(
                  {
                    ok: true,
                    query,
                    scope: scoped.scope,
                    projectId: scoped.effectiveProjectId ?? null,
                    scanned: scoped.conversations.length,
                    results
                  },
                  200,
                  { "cache-control": "no-store" }
                )
              }).pipe(Effect.catch(mapAnyError))
          ),

          // ---- Historical ATIF-v1.8 Trace Archive & Data-Mining API (#14184) ----

          HttpRouter.route(
            "POST",
            "/api/v1/traces/check",
            (req) =>
              Effect.gen(function*() {
                const principal = yield* authenticate(req)
                const body = yield* decodeJsonBody(
                  Schema.Struct({ digests: Schema.Array(Schema.String) }),
                  req
                )
                const existing = yield* traceStore.checkDigests(principal.accountId, body.digests)
                return yield* jsonResponse(
                  { ok: true, existing },
                  200,
                  { "cache-control": "no-store" }
                )
              }).pipe(Effect.catch(mapAnyError))
          ),

          HttpRouter.route(
            "POST",
            "/api/v1/traces/uploads",
            (req) =>
              Effect.gen(function*() {
                const principal = yield* authenticate(req)
                const body = yield* decodeJsonBody(
                  Schema.Struct({
                    totalChunks: Schema.Number,
                    totalBytes: Schema.Number,
                    sha256: Schema.String,
                    source: Schema.optional(Schema.String),
                    externalSessionId: Schema.optional(Schema.String),
                    project: Schema.optional(Schema.String),
                    title: Schema.optional(Schema.String),
                    tags: Schema.optional(Schema.Array(Schema.String))
                  }),
                  req
                )
                const receipt = yield* traceStore.startChunkedUpload(principal.accountId, {
                  totalChunks: body.totalChunks,
                  totalBytes: body.totalBytes,
                  sha256: body.sha256,
                  ...(body.source !== undefined ? { source: body.source } : {}),
                  ...(body.externalSessionId !== undefined
                    ? { externalSessionId: body.externalSessionId }
                    : {}),
                  ...(body.project !== undefined ? { project: body.project } : {}),
                  ...(body.title !== undefined ? { title: body.title } : {}),
                  ...(body.tags !== undefined ? { tags: body.tags } : {})
                })
                return yield* jsonResponse(
                  { ok: true, ...receipt },
                  201,
                  { "cache-control": "no-store" }
                )
              }).pipe(Effect.catch(mapAnyError))
          ),

          HttpRouter.route(
            "PUT",
            "/api/v1/traces/uploads/:uploadId/chunks/:index",
            (req) =>
              Effect.gen(function*() {
                const principal = yield* authenticate(req)
                const params = yield* HttpRouter.params
                const uploadId = (params["uploadId"] ?? "").trim()
                const rawIndex = (params["index"] ?? "").trim()
                const chunkIndex = /^\d+$/.test(rawIndex) ? Number(rawIndex) : -1
                if (uploadId.length === 0 || chunkIndex < 0) {
                  return yield* jsonError(400, "Invalid uploadId or chunk index")
                }
                const data = yield* req.text.pipe(
                  Effect.mapError(() => new TraceArchiveStoreError("Failed to read chunk body.", 400, "invalid_body"))
                )
                const expectedSha =
                  typeof req.headers["x-chunk-sha256"] === "string"
                    ? req.headers["x-chunk-sha256"].trim()
                    : undefined
                const res = yield* traceStore.putUploadChunk(
                  principal.accountId,
                  uploadId,
                  chunkIndex,
                  data,
                  expectedSha && expectedSha.length > 0 ? expectedSha : undefined
                )
                return yield* jsonResponse(res, 200, { "cache-control": "no-store" })
              }).pipe(Effect.catch(mapAnyError))
          ),

          HttpRouter.route(
            "POST",
            "/api/v1/traces/uploads/:uploadId/complete",
            (req) =>
              Effect.gen(function*() {
                const principal = yield* authenticate(req)
                const params = yield* HttpRouter.params
                const uploadId = (params["uploadId"] ?? "").trim()
                if (uploadId.length === 0) return yield* jsonError(400, "Invalid uploadId")
                const rawText = yield* req.text.pipe(Effect.orElseSucceed(() => ""))
                let expectedStepsDigest: string | undefined
                if (rawText.trim().length > 0) {
                  try {
                    const parsed = JSON.parse(rawText) as Record<string, unknown>
                    if (typeof parsed["expectedStepsDigest"] === "string") {
                      expectedStepsDigest = parsed["expectedStepsDigest"]
                    } else if (typeof parsed["stepsDigest"] === "string") {
                      expectedStepsDigest = parsed["stepsDigest"]
                    }
                  } catch {
                    return yield* jsonError(400, "Invalid JSON body")
                  }
                }
                const receipt = yield* traceStore.completeChunkedUpload(
                  principal.accountId,
                  uploadId,
                  ...(expectedStepsDigest !== undefined
                    ? [{ expectedStepsDigest }]
                    : [])
                )
                return yield* jsonResponse(
                  { ok: true, created: receipt.created, trace: receipt.trace },
                  receipt.created ? 201 : 200,
                  { "cache-control": "no-store" }
                )
              }).pipe(Effect.catch(mapAnyError))
          ),

          HttpRouter.route(
            "POST",
            "/api/v1/traces",
            (req) =>
              Effect.gen(function*() {
                const principal = yield* authenticate(req)
                const url = new URL(req.url, "http://localhost")
                const contentType = (req.headers["content-type"] ?? "").toLowerCase()
                const rawText = yield* req.text.pipe(
                  Effect.mapError(() => new TraceArchiveStoreError("Failed to read trace body.", 400, "invalid_body"))
                )

                const headerStr = (name: string): string | undefined => {
                  const v = req.headers[name]
                  return typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined
                }

                let rawAtif = rawText
                let source = url.searchParams.get("source") ?? headerStr("x-atif-source")
                let externalSessionId =
                  url.searchParams.get("external_session_id") ??
                  url.searchParams.get("session_id") ??
                  headerStr("x-atif-session-id")
                let project = url.searchParams.get("project") ?? headerStr("x-atif-project")
                let title = url.searchParams.get("title") ?? headerStr("x-atif-title")
                let tags = parseTagsHeaderOrParam(
                  url.searchParams.get("tags") ?? headerStr("x-atif-tags")
                )
                let expectedStepsDigest =
                  url.searchParams.get("steps_digest") ?? headerStr("x-atif-steps-digest")
                let expectedArtifactSha256 =
                  url.searchParams.get("artifact_sha256") ?? headerStr("x-atif-sha256")

                const isSingleJsonBody =
                  /^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/.test(contentType) &&
                  !contentType.includes("jsonl") &&
                  !contentType.includes("ndjson")

                if (isSingleJsonBody) {
                  let parsed: unknown
                  try {
                    parsed = JSON.parse(rawText)
                  } catch {
                    return yield* jsonError(400, "Invalid JSON request body")
                  }
                  if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
                    const rec = parsed as Record<string, unknown>
                    if (typeof rec["atif"] === "string") {
                      rawAtif = rec["atif"]
                      if (typeof rec["source"] === "string") source = rec["source"]
                      if (typeof rec["externalSessionId"] === "string") {
                        externalSessionId = rec["externalSessionId"]
                      }
                      if (typeof rec["project"] === "string") project = rec["project"]
                      if (typeof rec["title"] === "string") title = rec["title"]
                      if (Array.isArray(rec["tags"])) {
                        tags = rec["tags"].filter((t): t is string => typeof t === "string")
                      }
                      if (typeof rec["expectedStepsDigest"] === "string") {
                        expectedStepsDigest = rec["expectedStepsDigest"]
                      }
                      if (typeof rec["expectedArtifactSha256"] === "string") {
                        expectedArtifactSha256 = rec["expectedArtifactSha256"]
                      }
                    }
                  }
                }

                const receipt = yield* traceStore.ingestTrace(principal.accountId, {
                  rawAtif,
                  ...(source ? { source } : {}),
                  ...(externalSessionId ? { externalSessionId } : {}),
                  ...(project ? { project } : {}),
                  ...(title ? { title } : {}),
                  ...(tags ? { tags } : {}),
                  ...(expectedStepsDigest ? { expectedStepsDigest } : {}),
                  ...(expectedArtifactSha256 ? { expectedArtifactSha256 } : {})
                })
                return yield* jsonResponse(
                  { ok: true, created: receipt.created, trace: receipt.trace },
                  receipt.created ? 201 : 200,
                  { "cache-control": "no-store" }
                )
              }).pipe(Effect.catch(mapAnyError))
          ),

          HttpRouter.route(
            "GET",
            "/api/v1/traces/search",
            (req) =>
              Effect.gen(function*() {
                const principal = yield* authenticate(req)
                const url = new URL(req.url, "http://localhost")
                const q = (url.searchParams.get("q") ?? url.searchParams.get("query") ?? "").trim()
                if (q.length === 0) {
                  return yield* jsonError(400, "Query parameter 'q' is required")
                }
                const source = parseAtifSourceParam(url.searchParams.get("source"))
                if (source === "invalid") {
                  return yield* jsonError(400, "Invalid source filter")
                }
                const project = url.searchParams.get("project") ?? undefined
                const model = url.searchParams.get("model") ?? undefined
                const tool = url.searchParams.get("tool") ?? undefined
                const tag = url.searchParams.get("tag") ?? undefined
                const errorsOnly = parseOptionalBoolParam(
                  url.searchParams.get("errorsOnly") ?? url.searchParams.get("errors_only")
                )
                const limit = parseOptionalIntParam(url.searchParams.get("limit"))
                const maxMatchesPerTrace = parseOptionalIntParam(
                  url.searchParams.get("maxMatches")
                )
                const result = yield* traceStore.searchTraces(principal.accountId, {
                  query: q,
                  ...(source !== undefined ? { source } : {}),
                  ...(project ? { project } : {}),
                  ...(model ? { model } : {}),
                  ...(tool ? { tool } : {}),
                  ...(tag ? { tag } : {}),
                  ...(errorsOnly !== undefined ? { errorsOnly } : {}),
                  ...(limit !== undefined ? { limit } : {}),
                  ...(maxMatchesPerTrace !== undefined ? { maxMatchesPerTrace } : {})
                })
                return yield* jsonResponse(
                  { ok: true, ...result },
                  200,
                  { "cache-control": "no-store" }
                )
              }).pipe(Effect.catch(mapAnyError))
          ),

          HttpRouter.route(
            "GET",
            "/api/v1/traces/stats",
            (req) =>
              Effect.gen(function*() {
                const principal = yield* authenticate(req)
                const url = new URL(req.url, "http://localhost")
                const source = parseAtifSourceParam(url.searchParams.get("source"))
                if (source === "invalid") {
                  return yield* jsonError(400, "Invalid source filter")
                }
                const project = url.searchParams.get("project") ?? undefined
                const stats = yield* traceStore.getTraceStats(principal.accountId, {
                  ...(source !== undefined ? { source } : {}),
                  ...(project ? { project } : {})
                })
                return yield* jsonResponse(
                  { ok: true, stats },
                  200,
                  { "cache-control": "no-store" }
                )
              }).pipe(Effect.catch(mapAnyError))
          ),

          HttpRouter.route(
            "GET",
            "/api/v1/traces",
            (req) =>
              Effect.gen(function*() {
                const principal = yield* authenticate(req)
                const url = new URL(req.url, "http://localhost")
                const source = parseAtifSourceParam(url.searchParams.get("source"))
                if (source === "invalid") {
                  return yield* jsonError(400, "Invalid source filter")
                }
                const project = url.searchParams.get("project") ?? undefined
                const model = url.searchParams.get("model") ?? undefined
                const tool = url.searchParams.get("tool") ?? undefined
                const tag = url.searchParams.get("tag") ?? undefined
                const hasErrors = parseOptionalBoolParam(
                  url.searchParams.get("hasErrors") ?? url.searchParams.get("has_errors")
                )
                const sinceMs = parseOptionalIntParam(url.searchParams.get("sinceMs"))
                const untilMs = parseOptionalIntParam(url.searchParams.get("untilMs"))
                const limit = parseOptionalIntParam(url.searchParams.get("limit"))
                const traces = yield* traceStore.listTraces(principal.accountId, {
                  ...(source !== undefined ? { source } : {}),
                  ...(project ? { project } : {}),
                  ...(model ? { model } : {}),
                  ...(tool ? { tool } : {}),
                  ...(tag ? { tag } : {}),
                  ...(hasErrors !== undefined ? { hasErrors } : {}),
                  ...(sinceMs !== undefined ? { sinceMs } : {}),
                  ...(untilMs !== undefined ? { untilMs } : {}),
                  ...(limit !== undefined ? { limit } : {})
                })
                return yield* jsonResponse(
                  { ok: true, traces },
                  200,
                  { "cache-control": "no-store" }
                )
              }).pipe(Effect.catch(mapAnyError))
          ),

          HttpRouter.route(
            "GET",
            "/api/v1/traces/:id/raw",
            (req) =>
              Effect.gen(function*() {
                const principal = yield* authenticate(req)
                const params = yield* HttpRouter.params
                const traceId = (params["id"] ?? "").trim()
                if (traceId.length === 0) return yield* jsonError(400, "Invalid trace id")
                const found = yield* traceStore.getTraceRaw(principal.accountId, traceId)
                if (!found) return yield* jsonError(404, "Trace not found")
                return HttpServerResponse.text(found.rawAtif, {
                  status: 200,
                  headers: {
                    "content-type": "application/jsonl; charset=utf-8",
                    "cache-control": "private, no-store",
                    "x-atif-sha256": found.trace.artifactSha256,
                    "x-atif-steps-digest": found.trace.stepsDigest
                  }
                })
              }).pipe(Effect.catch(mapAnyError))
          ),

          HttpRouter.route(
            "GET",
            "/api/v1/traces/:id/steps",
            (req) =>
              Effect.gen(function*() {
                const principal = yield* authenticate(req)
                const params = yield* HttpRouter.params
                const traceId = (params["id"] ?? "").trim()
                if (traceId.length === 0) return yield* jsonError(400, "Invalid trace id")
                const url = new URL(req.url, "http://localhost")
                const offset = parseOptionalIntParam(url.searchParams.get("offset"))
                const limit = parseOptionalIntParam(url.searchParams.get("limit"))
                const rawStepSrc = (url.searchParams.get("source") ?? "").trim()
                const stepSource =
                  rawStepSrc === "system" || rawStepSrc === "user" || rawStepSrc === "agent"
                    ? rawStepSrc
                    : undefined
                const tool = url.searchParams.get("tool") ?? undefined
                const errorsOnly = parseOptionalBoolParam(
                  url.searchParams.get("errorsOnly") ?? url.searchParams.get("errors_only")
                )
                const query = url.searchParams.get("q") ?? url.searchParams.get("query") ?? undefined
                const page = yield* traceStore.getTraceSteps(principal.accountId, traceId, {
                  ...(offset !== undefined ? { offset } : {}),
                  ...(limit !== undefined ? { limit } : {}),
                  ...(stepSource !== undefined ? { source: stepSource } : {}),
                  ...(tool ? { tool } : {}),
                  ...(errorsOnly !== undefined ? { errorsOnly } : {}),
                  ...(query ? { query } : {})
                })
                if (!page) return yield* jsonError(404, "Trace not found")
                return yield* jsonResponse(
                  { ok: true, ...page },
                  200,
                  { "cache-control": "no-store" }
                )
              }).pipe(Effect.catch(mapAnyError))
          ),

          HttpRouter.route(
            "GET",
            "/api/v1/traces/:id",
            (req) =>
              Effect.gen(function*() {
                const principal = yield* authenticate(req)
                const params = yield* HttpRouter.params
                const traceId = (params["id"] ?? "").trim()
                if (traceId.length === 0) return yield* jsonError(400, "Invalid trace id")
                const trace = yield* traceStore.getTrace(principal.accountId, traceId)
                if (!trace) return yield* jsonError(404, "Trace not found")
                return yield* jsonResponse(
                  { ok: true, trace },
                  200,
                  { "cache-control": "no-store" }
                )
              }).pipe(Effect.catch(mapAnyError))
          ),

          HttpRouter.route(
            "DELETE",
            "/api/v1/traces/:id",
            (req) =>
              Effect.gen(function*() {
                const principal = yield* authenticate(req)
                const params = yield* HttpRouter.params
                const traceId = (params["id"] ?? "").trim()
                if (traceId.length === 0) return yield* jsonError(400, "Invalid trace id")
                const res = yield* traceStore.deleteTrace(principal.accountId, traceId)
                if (!res.deleted) return yield* jsonError(404, "Trace not found")
                return yield* jsonResponse(
                  { ok: true, deleted: true, id: traceId },
                  200,
                  { "cache-control": "no-store" }
                )
              }).pipe(Effect.catch(mapAnyError))
          )
        ]
      })()
    ]
  })
)

export const ApiRoutes = Layer.mergeAll(CoreApiRoutes, PreviewRoutes)
