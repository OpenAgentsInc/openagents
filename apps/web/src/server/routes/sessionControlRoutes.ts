/**
 * Session Execution Control (`/api/sessions/:id/*`) and Fleet Session Control (`/api/v1/control/sessions*`) HTTP routes.
 */
import { Duration, Effect, Layer, Schedule, Stream } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  ApproveRequest,
  StartTurnRequest,
  SteerRequest,
  StopRequest
} from "@openagentsinc/shared/api.ts"
import {
  isManagedProviderAccountId,
  STARTER_CREDIT_DOLLARS
} from "@openagentsinc/shared/credits.ts"
import { resolveEffectiveBillingTarget } from "../resolveEffectiveBillingTarget.ts"
import {
  formatDesktopGpuSummary,
  parseDesktopHostTelemetry
} from "@openagentsinc/shared/desktop-host.ts"
import { extractGoalVerificationReceipts } from "@openagentsinc/shared/goal-verification.ts"
import {
  isConversationRunning,
  isNonEmptyConversation
} from "@openagentsinc/shared/turn-recovery.ts"
import { loadAllConversationEvents } from "../SessionEventStore.ts"
import { InteractionService } from "../InteractionService.ts"
import { ProContextService } from "../ProContextService.ts"
import { ProGovernanceService } from "../ProGovernanceService.ts"
import { ProWorkAndSurfaceService } from "../ProWorkAndSurfaceService.ts"
import { ChatControlToolService } from "../ChatControlToolService.ts"
import { RsiSlashCommandDispatcher } from "../rsiSlashCommandDispatcher.ts"
import {
  ApiRouteSharedContext,
  ApiRouteSharedContextLive,
  decodeJsonBody,
  encodeSseFrame,
  jsonResponse,
  lookupCachedIdempotentResponse,
  mapAnyError,
  parseCursor,
  readIdempotencyKey,
  readSessionId,
  reapStaleConversations,
  resolveSandboxCallbackUrl,
  sseHeaders,
  ssePing,
  storeCachedIdempotentResponse
} from "../http/apiRouteHelpers.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_CONTROL_LIST_SESSIONS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/v1/control/sessions",
  authScope: "authenticated",
  summary: "List active cloud sessions and connected workstation tmux panes across machines"
}

const ROUTE_CONTROL_READ_SESSION: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/v1/control/sessions/read",
  authScope: "authenticated",
  summary: "Read recent output from a cloud chat session or remote workstation tmux pane"
}

const ROUTE_CONTROL_SEND_SESSION: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/v1/control/sessions/send",
  authScope: "authenticated",
  summary: "Send a prompt, steer message, or tmux keys to a cloud or remote workstation session"
}

const ROUTE_CONTROL_STOP_SESSION: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/v1/control/sessions/stop",
  authScope: "authenticated",
  summary: "Interrupt or stop a running cloud session or remote workstation tmux pane"
}

const ROUTE_SESSION_SNAPSHOT: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/sessions/:id/snapshot",
  authScope: "authenticated",
  summary: "Fetch current hydrated SessionSnapshot for a session"
}

const ROUTE_SESSION_GOAL: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/sessions/:id/goal",
  authScope: "authenticated",
  summary: "Fetch goal lifecycle state and goal verification receipts for a session"
}

const ROUTE_SESSION_STREAM: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/sessions/:id/stream",
  authScope: "authenticated",
  summary: "Stream live SessionSnapshot frames over Server-Sent Events"
}

const ROUTE_SESSION_TURN: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/sessions/:id/turn",
  authScope: "authenticated",
  summary: "Start an idempotent agent turn with credit preflight enforcement"
}

const ROUTE_SESSION_APPROVE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/sessions/:id/approve",
  authScope: "authenticated",
  summary: "Approve or reject a gated tool execution request in a session"
}

const ROUTE_SESSION_STEER: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/sessions/:id/steer",
  authScope: "authenticated",
  summary: "Send an idempotent live steer instruction to an active session turn"
}

const ROUTE_SESSION_STOP: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/sessions/:id/stop",
  authScope: "authenticated",
  summary: "Stop or interrupt the active turn in a session"
}

export const SESSION_CONTROL_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_CONTROL_LIST_SESSIONS,
  ROUTE_CONTROL_READ_SESSION,
  ROUTE_CONTROL_SEND_SESSION,
  ROUTE_CONTROL_STOP_SESSION,
  ROUTE_SESSION_SNAPSHOT,
  ROUTE_SESSION_GOAL,
  ROUTE_SESSION_STREAM,
  ROUTE_SESSION_TURN,
  ROUTE_SESSION_APPROVE,
  ROUTE_SESSION_STEER,
  ROUTE_SESSION_STOP
]

export const SessionControlRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const {
      store,
      hub,
      desktopHub,
      teamProjectStore,
      creditLedger,
      authenticate
    } = yield* ApiRouteSharedContext
    const interactionServiceOpt = yield* Effect.serviceOption(InteractionService)
    const proContextOpt = yield* Effect.serviceOption(ProContextService)
    const proGovernanceOpt = yield* Effect.serviceOption(ProGovernanceService)
    const proWorkAndSurfaceOpt = yield* Effect.serviceOption(ProWorkAndSurfaceService)
    const chatControlToolOpt = yield* Effect.serviceOption(ChatControlToolService)
    const rsiSlashDispatcherOpt = yield* Effect.serviceOption(RsiSlashCommandDispatcher)

    return [
      declareRoute(
        ROUTE_CONTROL_LIST_SESSIONS,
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

      declareRoute(
        ROUTE_CONTROL_READ_SESSION,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const body = yield* req.json.pipe(
              Effect.map((v) =>
                typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {}
              ),
              Effect.catch(() => Effect.succeed({} as Record<string, unknown>))
            )
            const sessionId =
              typeof body["sessionId"] === "string"
                ? body["sessionId"].trim()
                : typeof body["session_id"] === "string"
                  ? body["session_id"].trim()
                  : ""
            if (!sessionId) {
              return yield* jsonResponse(
                {
                  ok: false,
                  sessionId: "",
                  output: "",
                  statusLabel: "Invalid",
                  running: false,
                  error: "sessionId is required"
                },
                400
              )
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
                statusLabel: ok
                  ? `Live · remote tmux (${rawTarget})`
                  : execRes.error || "Remote tmux read failed",
                running: ok,
                error: ok ? null : execRes.error || execRes.stderr || "Remote tmux read failed"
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
              (m) =>
                `[${m.role.toUpperCase()}]\n${m.text || (m.thinking ? `(thinking) ${m.thinking.slice(0, 240)}` : "(activity)")}`
            )
            return yield* jsonResponse({
              ok: true,
              sessionId,
              output: lines.join("\n\n") || "(no messages yet)",
              statusLabel:
                snap.status === "running"
                  ? "Live · Cloud session running"
                  : `Cloud session (${snap.messages.length} turns)`,
              running: snap.status === "running" || snap.status === "waiting_approval",
              error: null
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_CONTROL_SEND_SESSION,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const body = yield* req.json.pipe(
              Effect.map((v) =>
                typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {}
              ),
              Effect.catch(() => Effect.succeed({} as Record<string, unknown>))
            )
            const sessionId =
              typeof body["sessionId"] === "string"
                ? body["sessionId"].trim()
                : typeof body["session_id"] === "string"
                  ? body["session_id"].trim()
                  : ""
            const prompt = typeof body["prompt"] === "string" ? body["prompt"].trim() : ""
            const mode = typeof body["mode"] === "string" ? body["mode"] : "prompt"
            const submit = body["submit"] !== false
            if (!sessionId || !prompt) {
              return yield* jsonResponse(
                { ok: false, sessionId, error: "sessionId and prompt are required" },
                400
              )
            }
            const remoteTmuxMatch = sessionId.match(/^remote:([^:]+):tmux:(.+)$/)
            if (remoteTmuxMatch) {
              const [, hostId, rawTarget] = remoteTmuxMatch
              const safeTarget = rawTarget!.replace(/'/g, "'\\''")
              const safeText = prompt.replace(/'/g, "'\\''")
              const cmd =
                mode === "keys"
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
                error: ok ? null : execRes.error || execRes.stderr || "Remote tmux send failed"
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
            if (rsiSlashDispatcherOpt._tag === "Some") {
              const rsiSendSnap = yield* rsiSlashDispatcherOpt.value.tryHandleSessionRsiSlash(
                principal.accountId,
                convId,
                {
                  task: prompt,
                  model: snap.model || "google/gemini-4-neon",
                  effort: "low",
                  gated: false,
                  mode: "auto"
                },
                {
                  ctx: {
                    accountId: principal.accountId,
                    accountKind: principal.kind,
                    workosUserId: principal.workosUserId,
                    organizationId: principal.organizationId,
                    label: principal.label,
                    email: principal.email,
                    callbackUrl: resolveSandboxCallbackUrl(req)
                  }
                }
              )
              if (rsiSendSnap) {
                return yield* jsonResponse({ ok: true, sessionId, status: "completed", snapshot: rsiSendSnap }, 202)
              }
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

      declareRoute(
        ROUTE_CONTROL_STOP_SESSION,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const body = yield* req.json.pipe(
              Effect.map((v) =>
                typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {}
              ),
              Effect.catch(() => Effect.succeed({} as Record<string, unknown>))
            )
            const sessionId =
              typeof body["sessionId"] === "string"
                ? body["sessionId"].trim()
                : typeof body["session_id"] === "string"
                  ? body["session_id"].trim()
                  : ""
            if (!sessionId) {
              return yield* jsonResponse(
                { ok: false, sessionId: "", error: "sessionId is required" },
                400
              )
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
                error: ok ? null : execRes.error || execRes.stderr || "Remote tmux interrupt failed"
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

      declareRoute(
        ROUTE_SESSION_SNAPSHOT,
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

      declareRoute(
        ROUTE_SESSION_GOAL,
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

      declareRoute(
        ROUTE_SESSION_STREAM,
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

      declareRoute(
        ROUTE_SESSION_TURN,
        Effect.fn("SessionControlRoutes.startTurn")(function*(
          req: HttpServerRequest.HttpServerRequest
        ): Effect.fn.Return<
          HttpServerResponse.HttpServerResponse,
          unknown,
          HttpRouter.RouteContext
        > {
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
            const host = (req.headers["x-forwarded-host"] ?? req.headers["host"] ?? "").trim()
            const proto =
              (req.headers["x-forwarded-proto"] ?? "").split(",")[0]?.trim() ||
              (host.startsWith("127.0.0.1") || host.startsWith("localhost") ? "http" : "https")
            const reqOrigin = host ? `${proto}://${host}` : "https://openagents.com"
            if (interactionServiceOpt._tag === "Some") {
              const slashSnap = yield* interactionServiceOpt.value.tryHandleSessionSlashCommand(
                principal.accountId,
                id,
                payload,
                {
                  origin: reqOrigin,
                  ctx: {
                    accountId: principal.accountId,
                    accountKind: principal.kind,
                    workosUserId: principal.workosUserId,
                    organizationId: principal.organizationId,
                    label: principal.label,
                    email: principal.email,
                    callbackUrl: resolveSandboxCallbackUrl(req)
                  }
                }
              )
              if (slashSnap) {
                if (cacheKey) storeCachedIdempotentResponse(cacheKey, 202, slashSnap)
                return yield* jsonResponse(slashSnap, 202)
              }
            }
            const slashTurnCtx = {
              accountId: principal.accountId,
              accountKind: principal.kind,
              workosUserId: principal.workosUserId,
              organizationId: principal.organizationId,
              label: principal.label,
              email: principal.email,
              callbackUrl: resolveSandboxCallbackUrl(req)
            }
            if (proContextOpt._tag === "Some") {
              const remSnap = yield* proContextOpt.value.tryHandleSessionRememberSlash(
                principal.accountId,
                id,
                payload,
                slashTurnCtx
              )
              if (remSnap) {
                if (cacheKey) storeCachedIdempotentResponse(cacheKey, 202, remSnap)
                return yield* jsonResponse(remSnap, 202)
              }
            }
            if (proGovernanceOpt._tag === "Some") {
              const conSnap = yield* proGovernanceOpt.value.tryHandleSessionConsultSlash(
                principal.accountId,
                id,
                payload,
                slashTurnCtx
              )
              if (conSnap) {
                if (cacheKey) storeCachedIdempotentResponse(cacheKey, 202, conSnap)
                return yield* jsonResponse(conSnap, 202)
              }
            }
            if (proWorkAndSurfaceOpt._tag === "Some") {
              const surfSnap = yield* proWorkAndSurfaceOpt.value.tryHandleSessionSurfaceSlash(
                principal.accountId,
                id,
                payload,
                slashTurnCtx
              )
              if (surfSnap) {
                if (cacheKey) storeCachedIdempotentResponse(cacheKey, 202, surfSnap)
                return yield* jsonResponse(surfSnap, 202)
              }
            }
            if (chatControlToolOpt._tag === "Some") {
              const settingsSnap = yield* chatControlToolOpt.value.tryHandleSessionSettingsSlash(
                principal.accountId,
                id,
                payload,
                slashTurnCtx
              )
              if (settingsSnap) {
                if (cacheKey) storeCachedIdempotentResponse(cacheKey, 202, settingsSnap)
                return yield* jsonResponse(settingsSnap, 202)
              }
            }
            if (rsiSlashDispatcherOpt._tag === "Some") {
              const host = (req.headers["x-forwarded-host"] ?? req.headers["host"] ?? "").trim()
              const proto = (req.headers["x-forwarded-proto"] ?? "").split(",")[0]?.trim() ||
                (host.startsWith("127.0.0.1") || host.startsWith("localhost") ? "http" : "https")
              const reqOrigin = host ? `${proto}://${host}` : "http://127.0.0.1"
              const rsiSnap = yield* rsiSlashDispatcherOpt.value.tryHandleSessionRsiSlash(
                principal.accountId,
                id,
                payload,
                { origin: reqOrigin, ctx: slashTurnCtx }
              )
              if (rsiSnap) {
                if (cacheKey) storeCachedIdempotentResponse(cacheKey, 202, rsiSnap)
                return yield* jsonResponse(rsiSnap, 202)
              }
            }
            const usesByoProvider = !isManagedProviderAccountId(payload.providerAccountId)
            if (
              creditLedger.enforceBalance &&
              principal.authMethod !== "dev_local" &&
              !usesByoProvider
            ) {
              const convMeta = yield* store
                .getConversation(principal.accountId, id)
                .pipe(Effect.orElseSucceed(() => null))
              const reqProjectId =
                (payload.projectId && payload.projectId.trim().length > 0
                  ? payload.projectId.trim()
                  : undefined) ?? convMeta?.projectId
              const proj = reqProjectId
                ? yield* teamProjectStore
                    .getProject(principal.accountId, reqProjectId)
                    .pipe(Effect.orElseSucceed(() => null))
                : null
              const candidateTeamId =
                (proj?.teamId && proj.teamId.trim().length > 0 ? proj.teamId.trim() : undefined) ??
                (convMeta?.teamId && convMeta.teamId.trim().length > 0
                  ? convMeta.teamId.trim()
                  : undefined) ??
                (payload.teamId && payload.teamId.trim().length > 0
                  ? payload.teamId.trim()
                  : undefined)
              const resolvedBilling = yield* resolveEffectiveBillingTarget({
                accountId: principal.accountId,
                email: principal.email,
                organizationId: principal.organizationId,
                requestedTeamId: candidateTeamId,
                strictTeamMembership: false,
                teamProjectStore,
                creditLedger
              })
              const billingTeamId = resolvedBilling.ok ? resolvedBilling.billingTeamId : undefined
              const summary =
                resolvedBilling.ok && resolvedBilling.summary !== null
                  ? resolvedBilling.summary
                  : yield* creditLedger.getAccountSummary(principal.accountId)
              if (summary.balanceUsdMicros <= 0) {
                const expired = Boolean(summary.starterGrant?.expired)
                return yield* jsonResponse(
                  {
                    error: billingTeamId
                      ? "This team's OpenAgents credit balance is $0.00."
                      : summary.starterClaimed && expired
                        ? `Your $${STARTER_CREDIT_DOLLARS} starter credits have expired.`
                        : "Your OpenAgents credit balance is $0.00.",
                    code: "credits_exhausted_or_expired",
                    scope: billingTeamId ? "team" : "personal",
                    ...(billingTeamId ? { teamId: billingTeamId } : {}),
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
              callbackUrl: resolveSandboxCallbackUrl(req),
              requestOrigin: reqOrigin
            })
            if (cacheKey) storeCachedIdempotentResponse(cacheKey, 202, snap)
            return yield* jsonResponse(snap, 202)
          }, Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_SESSION_APPROVE,
        Effect.fn("SessionControlRoutes.approve")(function*(
          req: HttpServerRequest.HttpServerRequest
        ): Effect.fn.Return<
          HttpServerResponse.HttpServerResponse,
          unknown,
          HttpRouter.RouteContext
        > {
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
          }, Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_SESSION_STEER,
        Effect.fn("SessionControlRoutes.steer")(function*(
          req: HttpServerRequest.HttpServerRequest
        ): Effect.fn.Return<
          HttpServerResponse.HttpServerResponse,
          unknown,
          HttpRouter.RouteContext
        > {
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
              accountKind: principal.kind,
              label: principal.label,
              email: principal.email
            })
            if (cacheKey) storeCachedIdempotentResponse(cacheKey, 200, snap)
            return yield* jsonResponse(snap)
          }, Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_SESSION_STOP,
        Effect.fn("SessionControlRoutes.stop")(function*(
          req: HttpServerRequest.HttpServerRequest
        ): Effect.fn.Return<
          HttpServerResponse.HttpServerResponse,
          unknown,
          HttpRouter.RouteContext
        > {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const payload = yield* decodeJsonBody(StopRequest, req).pipe(
              Effect.orElseSucceed(() => ({}) as StopRequest)
            )
            const snap = yield* hub.stop(id, payload, {
              accountId: principal.accountId,
              accountKind: principal.kind
            })
            return yield* jsonResponse(snap)
          }, Effect.catch(mapAnyError))
      )
    ]
  })
).pipe(Layer.provide(ApiRouteSharedContextLive))
