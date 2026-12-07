/**
 * Connected Desktop Hosts (NIP-HOST + NIP-REACH + NIP-TERM) & Detached Resumable Exec HTTP routes.
 */
import { Effect, Layer, Schema } from "effect"
import { HttpRouter } from "effect/http"
import { defaultDesktopPairingStore } from "../DesktopPairingStore.ts"
import {
  DesktopHostControlRequest,
  ExecDesktopCommandRequest,
  HeartbeatDesktopHostRequest,
  IssueDesktopGrantRequest,
  isValidHostId,
  KillDesktopExecOpRequest,
  PollDesktopExecOpRequest,
  RegisterDesktopHostRequest,
  RevokeDesktopHostRequest,
  StartDesktopExecOpRequest,
  SubmitDesktopExecOpResultRequest,
  SubmitDesktopExecResultRequest,
  SubmitDesktopHostControlResultRequest
} from "@openagentsinc/shared/desktop-host.ts"
import { signSessionToken } from "../Auth.ts"
import { DesktopHostError } from "../DesktopHostHub.ts"
import { executeWithSideEffectOutbox } from "../SideEffectOutbox.ts"
import {
  ApiRouteSharedContext,
  ApiRouteSharedContextLive,
  decodeJsonBody,
  jsonError,
  jsonResponse,
  mapAnyError,
  resolveRequestOrigin,
  verifySandboxBridgeToken
} from "../http/apiRouteHelpers.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_LIST_HOSTS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/desktop/hosts",
  authScope: "authenticated",
  summary: "List connected desktop workstation hosts and control audit summary"
}

const ROUTE_CHAT_ENVIRONMENTS_V1: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/chat/environments/v1",
  authScope: "authenticated",
  summary: "Project connected desktop hosts into mobile/chat environment descriptors"
}

const ROUTE_MINT_DESKTOP_TOKEN: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/token",
  authScope: "authenticated",
  summary: "Mint a 14-day workstation bridge token and bootstrap CLI command"
}

const ROUTE_PAIR_INIT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/pair/init",
  authScope: "public",
  summary: "Initialize a short-lived 6-digit / QR desktop machine pairing session"
}

const ROUTE_PAIR_APPROVE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/pair/approve",
  authScope: "authenticated",
  summary: "Approve a 6-digit desktop pairing code from an authenticated phone or browser"
}

const ROUTE_PAIR_CLAIM: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/pair/claim",
  authScope: "public",
  summary: "Poll or claim an approved desktop pairing session with its single-use poll token"
}

const PairInitRequestBody = Schema.Struct({
  hostname: Schema.optional(Schema.String),
  platform: Schema.optional(Schema.String),
  arch: Schema.optional(Schema.String),
  workspaceRoots: Schema.optional(Schema.Array(Schema.String)),
  localOrigin: Schema.optional(Schema.String),
  p2pEndpointId: Schema.optional(Schema.String)
})

const PairApproveRequestBody = Schema.Struct({
  code: Schema.String
})

const PairClaimRequestBody = Schema.Struct({
  pollToken: Schema.String
})

const ROUTE_REGISTER_HOST: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/hosts/register",
  authScope: "authenticated",
  summary: "Register or refresh a connected desktop workstation host"
}

const ROUTE_ISSUE_GRANT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/hosts/:id/grants",
  authScope: "authenticated",
  summary: "Issue a capability grant for a connected desktop host"
}

const ROUTE_REVOKE_HOST: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/hosts/:id/revoke",
  authScope: "authenticated",
  summary: "Revoke a connected desktop host and invalidate active grants"
}

const ROUTE_HEARTBEAT_HOST: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/hosts/:id/heartbeat",
  authScope: "authenticated",
  summary: "Record a desktop host heartbeat, telemetry snapshot, and pending control command"
}

const ROUTE_POLL_EXEC: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/desktop/hosts/:id/poll",
  authScope: "authenticated",
  summary: "Long-poll pending remote command execution requests for a desktop host"
}

const ROUTE_SUBMIT_EXEC_RESULT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/hosts/:id/results/:requestId",
  authScope: "authenticated",
  summary: "Submit stdout/stderr/exitCode completion result for a desktop exec request"
}

const ROUTE_EXEC_START: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/hosts/:id/exec/start",
  authScope: "authenticated",
  summary: "Start a detached resumable execution operation on a desktop host"
}

const ROUTE_EXEC_POLL: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/hosts/:id/exec/poll",
  authScope: "authenticated",
  summary: "Poll incremental output chunks for a detached desktop execution operation"
}

const ROUTE_EXEC_KILL: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/hosts/:id/exec/kill",
  authScope: "authenticated",
  summary: "Terminate a detached execution operation on a desktop host"
}

const ROUTE_SUBMIT_EXEC_OP_RESULT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/hosts/:id/exec-results/:requestId",
  authScope: "authenticated",
  summary: "Submit detached exec operation status/chunk result from desktop host daemon"
}

const ROUTE_DISPATCH_CONTROL: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/hosts/:id/control",
  authScope: "authenticated",
  summary: "Dispatch an audited remote control action to a desktop host"
}

const ROUTE_SUBMIT_CONTROL_RESULT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/hosts/:id/control-results/:commandId",
  authScope: "authenticated",
  summary: "Submit audited remote control action completion result from desktop host"
}

const ROUTE_LIST_CONTROL_AUDIT: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/desktop/hosts/:id/control-audit",
  authScope: "authenticated",
  summary: "List audited remote control actions executed on a desktop host"
}

const ROUTE_INTERNAL_LIST_HOSTS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/internal/desktop/hosts",
  authScope: "internal_secret",
  summary: "List connected desktop hosts for sandbox bridge or authenticated account"
}

const ROUTE_INTERNAL_EXEC: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/internal/desktop/exec",
  authScope: "internal_secret",
  summary: "Execute a command on a connected desktop host with side-effect outbox protection"
}

export const DESKTOP_HOST_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_LIST_HOSTS,
  ROUTE_CHAT_ENVIRONMENTS_V1,
  ROUTE_MINT_DESKTOP_TOKEN,
  ROUTE_PAIR_INIT,
  ROUTE_PAIR_APPROVE,
  ROUTE_PAIR_CLAIM,
  ROUTE_REGISTER_HOST,
  ROUTE_ISSUE_GRANT,
  ROUTE_REVOKE_HOST,
  ROUTE_HEARTBEAT_HOST,
  ROUTE_POLL_EXEC,
  ROUTE_SUBMIT_EXEC_RESULT,
  ROUTE_EXEC_START,
  ROUTE_EXEC_POLL,
  ROUTE_EXEC_KILL,
  ROUTE_SUBMIT_EXEC_OP_RESULT,
  ROUTE_DISPATCH_CONTROL,
  ROUTE_SUBMIT_CONTROL_RESULT,
  ROUTE_LIST_CONTROL_AUDIT,
  ROUTE_INTERNAL_LIST_HOSTS,
  ROUTE_INTERNAL_EXEC
]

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
    return yield* Effect.fail(
      new DesktopHostError("malformed", "Invalid desktop exec request id", 400)
    )
  }
  return reqId
})

const readDesktopCommandId = Effect.gen(function*() {
  const params = yield* HttpRouter.params
  const cmdId = (params["commandId"] ?? "").trim()
  if (!isValidHostId(cmdId)) {
    return yield* Effect.fail(
      new DesktopHostError("malformed", "Invalid desktop control command id", 400)
    )
  }
  return cmdId
})

export const DesktopHostRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const {
      auth,
      store,
      desktopHub,
      authenticate
    } = yield* ApiRouteSharedContext

    return [
      declareRoute(
        ROUTE_LIST_HOSTS,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const data = yield* desktopHub.listHosts(principal.accountId)
            return yield* jsonResponse(data, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_CHAT_ENVIRONMENTS_V1,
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

      declareRoute(
        ROUTE_MINT_DESKTOP_TOKEN,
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
            const command =
              token.length > 0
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

      declareRoute(
        ROUTE_PAIR_INIT,
        (req) =>
          Effect.gen(function*() {
            const origin = resolveRequestOrigin(req)
            const body = yield* decodeJsonBody(PairInitRequestBody, req).pipe(
              Effect.catch(() => Effect.succeed({}))
            )
            const session = defaultDesktopPairingStore.initPairing(body, { origin })
            return yield* jsonResponse(session, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_PAIR_APPROVE,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const body = yield* decodeJsonBody(PairApproveRequestBody, req)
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
            const command =
              token.length > 0
                ? `${installPrefix} && node ~/.openagents/bin/desktop-host-bridge.mjs --origin ${origin} --token "${token}" --workspace "$PWD"`
                : `${installPrefix} && node ~/.openagents/bin/desktop-host-bridge.mjs --origin ${origin} --workspace "$PWD"`
            const result = defaultDesktopPairingStore.approvePairing(
              body.code,
              {
                accountId: principal.accountId,
                token,
                origin,
                expiresAtMs: nowMs + ttlSeconds * 1000,
                command
              },
              nowMs
            )
            if (!result.ok) {
              return yield* jsonError(result.status, result.error)
            }
            return yield* jsonResponse(
              {
                ok: true,
                hostname: result.hostname,
                expiresAtMs: result.expiresAtMs
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_PAIR_CLAIM,
        (req) =>
          Effect.gen(function*() {
            const body = yield* decodeJsonBody(PairClaimRequestBody, req)
            const result = defaultDesktopPairingStore.claimPairing(body.pollToken)
            if (result.status === "not_found") {
              return yield* jsonError(404, result.error)
            }
            if (result.status === "expired") {
              return yield* jsonError(410, result.error)
            }
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_REGISTER_HOST,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const payload = yield* decodeJsonBody(RegisterDesktopHostRequest, req)
            const host = yield* desktopHub.registerHost(principal.accountId, payload)
            return yield* jsonResponse({ host }, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_ISSUE_GRANT,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const payload = yield* decodeJsonBody(IssueDesktopGrantRequest, req).pipe(
              Effect.orElseSucceed(() => ({}) as IssueDesktopGrantRequest)
            )
            const grant = yield* desktopHub.issueGrant(principal.accountId, hostId, payload)
            return yield* jsonResponse({ grant }, 201, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_REVOKE_HOST,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const payload = yield* decodeJsonBody(RevokeDesktopHostRequest, req).pipe(
              Effect.orElseSucceed(() => ({}) as RevokeDesktopHostRequest)
            )
            const result = yield* desktopHub.revokeHost(principal.accountId, hostId, payload)
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_HEARTBEAT_HOST,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const payload = yield* decodeJsonBody(HeartbeatDesktopHostRequest, req).pipe(
              Effect.orElseSucceed(() => ({}) as HeartbeatDesktopHostRequest)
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

      declareRoute(
        ROUTE_POLL_EXEC,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const url = new URL(req.url, "http://localhost")
            const waitRaw = Number(url.searchParams.get("waitMs") ?? "15000")
            const waitMs = Number.isFinite(waitRaw) ? waitRaw : 15000
            const drainingRaw = (url.searchParams.get("draining") ?? "").trim().toLowerCase()
            const draining = drainingRaw === "1" || drainingRaw === "true"
            const result = yield* desktopHub.pollPendingExec(principal.accountId, hostId, {
              waitMs,
              draining
            })
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_SUBMIT_EXEC_RESULT,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const requestId = yield* readDesktopRequestId
            const payload = yield* decodeJsonBody(SubmitDesktopExecResultRequest, req)
            const result = yield* desktopHub.submitExecResult(
              principal.accountId,
              hostId,
              requestId,
              payload
            )
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_EXEC_START,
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

      declareRoute(
        ROUTE_EXEC_POLL,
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

      declareRoute(
        ROUTE_EXEC_KILL,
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

      declareRoute(
        ROUTE_SUBMIT_EXEC_OP_RESULT,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const requestId = yield* readDesktopRequestId
            const payload = yield* decodeJsonBody(SubmitDesktopExecOpResultRequest, req)
            const result = yield* desktopHub.submitExecOpResult(
              principal.accountId,
              hostId,
              requestId,
              payload
            )
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_DISPATCH_CONTROL,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const payload = yield* decodeJsonBody(DesktopHostControlRequest, req)
            const actor = principal.email || principal.label || principal.accountId
            const result = yield* desktopHub.dispatchControlCommand(
              principal.accountId,
              hostId,
              actor,
              payload
            )
            const status = result.result !== undefined ? 200 : 202
            return yield* jsonResponse(result, status, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_SUBMIT_CONTROL_RESULT,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const commandId = yield* readDesktopCommandId
            const payload = yield* decodeJsonBody(SubmitDesktopHostControlResultRequest, req)
            const result = yield* desktopHub.submitControlResult(
              principal.accountId,
              hostId,
              commandId,
              payload
            )
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_LIST_CONTROL_AUDIT,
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

      declareRoute(
        ROUTE_INTERNAL_LIST_HOSTS,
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

      declareRoute(
        ROUTE_INTERNAL_EXEC,
        (req) =>
          Effect.gen(function*() {
            const payload = yield* decodeJsonBody(ExecDesktopCommandRequest, req)
            let accountId = ""
            if (verifySandboxBridgeToken(req)) {
              accountId = (payload.accountId ?? "").trim()
              if (accountId.length === 0) {
                return yield* jsonError(
                  400,
                  "accountId is required for bridge-authenticated desktop exec"
                )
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
                      ...(payload.toolCallId !== undefined
                        ? { toolCallId: payload.toolCallId }
                        : {}),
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
      )
    ]
  })
).pipe(Layer.provide(ApiRouteSharedContextLive))
