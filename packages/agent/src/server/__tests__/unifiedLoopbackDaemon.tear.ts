/**
 * Tear Effect 4 Model-Based Concurrency & Security Suite (`@anomaly/tear/mbt` +
 * `EffectHostScheduler`) for Unified Loopback `SessionHost` Daemon (`#14967`).
 *
 * Drives REAL `ServerFetch.makeWithContext` (`SessionHost` + `EventFeed` +
 * `loopbackMcpHttp` `/mcp` + `loopbackWebServe` `--serve` / `--no-web`) under
 * PCT & random fiber scheduling (`concurrency: 2`):
 *   1. MCP Streamable HTTP (`initialize`, `notifications/initialized`, `ping`,
 *      `tools/list`, `tools/call` across all 6 `SessionHost` tools, duplicate-key wire guard)
 *   2. Constant-time bootstrap token -> `HttpOnly; SameSite=Strict` cookie exchange
 *      (`POST /auth/session`) & immediate server-side revocation (`DELETE /auth/session`)
 *   3. Strict `Host` (`127.0.0.1`, `localhost`, `[::1]`, `--allow-host`) and `Origin`
 *      CSRF confinement on all cookie-authenticated mutations (`403 Forbidden`)
 *   4. Cross-surface single-winner `409 ApprovalAlreadySettledError` race between
 *      Web cookie client (`POST /api/session/:id/approval/:aid`) and MCP client
 *      (`POST /mcp` `session_settle_approval`)
 *   5. `--no-web` strict bearer-only isolation (`0` cookie auth or `/` HTML leaks)
 *
 * Planted bug (`--plant-bug`): `cookie-csrf-origin-bypass` (harness-only, never in
 * shipped production code) simulates a broken origin gate that lets cross-origin or
 * missing-Origin cookie mutations reach `PsionicApi` / `/mcp`.
 */
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Scope from "effect/Scope"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import {
  PSIONIC_LOOPBACK_SESSION_COOKIE,
  SESSION_HOST_MCP_TOOLS,
  ServerFetch,
  type LoopbackMcpJsonRpcResponse,
  type PsionicSessionDriver,
  type ServerFetchHandle
} from "../index.ts"

const DAEMON_TOKEN = "oa_tear_unified_loopback_secret_token"
const ALLOWED_ORIGIN = "http://127.0.0.1:43111"
const ALLOWED_HOST = "127.0.0.1:43111"

export type UnifiedDaemonTearAction =
  | { readonly op: "mcpHandshakeAndList"; readonly version: "2025-03-26" | "2024-11-05" }
  | { readonly op: "webLogin"; readonly validToken: boolean }
  | { readonly op: "webLogout" }
  | {
      readonly op: "csrfOrHostAttack"
      readonly vector:
        | "missing-origin-api"
        | "evil-origin-mcp"
        | "cross-port-origin-api"
        | "null-origin-mcp"
        | "evil-host-root"
        | "duplicate-json-key-mcp"
    }
  | { readonly op: "checkAllowedCustomHost" }
  | { readonly op: "checkNoWebIsolation" }
  | { readonly op: "createSession"; readonly via: "mcp" | "web-cookie"; readonly slot: number }
  | { readonly op: "promptForApproval"; readonly sessionID: string; readonly tag: string }
  | {
      readonly op: "settleApprovalCrossSurface"
      readonly sessionID: string
      readonly approvalID: string
      readonly via: "mcp" | "web-cookie"
      readonly decision: "allow" | "deny"
    }

export interface UnifiedDaemonTearReply {
  readonly op: UnifiedDaemonTearAction["op"]
  readonly ok: boolean
}

export interface UnifiedDaemonTearSnapshot {
  readonly hasValidWebCookie: boolean
  readonly knownSessionIDs: readonly string[]
  readonly pendingApprovals: readonly { readonly sessionID: string; readonly approvalID: string }[]
  readonly csrfOrHostBypassViolations: number
  readonly revokedCookieAcceptedViolations: number
  readonly noWebLeakViolations: number
  readonly mcpContractViolations: number
  readonly doubleApprovalWinnerViolations: number
  readonly maxToolExecutionsPerApproval: number
}

interface UnifiedDaemonModelState {
  seq: number
}

function extractCookiePair(setCookieHeader: string | null): string | undefined {
  if (!setCookieHeader) return undefined
  const firstSegment = setCookieHeader.split(";")[0]?.trim()
  if (!firstSegment || !firstSegment.startsWith(`${PSIONIC_LOOPBACK_SESSION_COOKIE}=`)) {
    return undefined
  }
  const eqIdx = firstSegment.indexOf("=")
  const val = firstSegment.slice(eqIdx + 1)
  return val.length > 0 ? firstSegment : undefined
}

class UnifiedLoopbackDaemonTearHarness {
  readonly sched: EffectHostScheduler
  private readonly plantCsrfBypassBug: boolean
  private scope!: Scope.Closeable
  private webEnabledServer!: ServerFetchHandle
  private noWebServer!: ServerFetchHandle

  private activeCookiePair: string | undefined
  private lastRevokedCookiePair: string | undefined
  private readonly knownSessions = new Set<string>()
  private readonly settledWinnersByApproval = new Map<string, number>()
  private readonly toolExecsByApproval = new Map<string, number>()

  private csrfOrHostBypassViolations = 0
  private revokedCookieAcceptedViolations = 0
  private noWebLeakViolations = 0
  private mcpContractViolations = 0
  private doubleApprovalWinnerViolations = 0

  constructor(seed: bigint, plantCsrfBypassBug: boolean) {
    this.plantCsrfBypassBug = plantCsrfBypassBug
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 6,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: 1_735_500_000_000
      }
    })
  }

  async open(): Promise<void> {
    const self = this
    await self.sched.run(
      Effect.gen(function* () {
        self.scope = yield* Scope.make()

        const approvalDriver: PsionicSessionDriver = {
          createSession: (ctx) =>
            Effect.succeed({
              getTitle: () => ctx.request.title ?? `Session ${ctx.sessionID}`,
              getModel: () => ctx.request.model ?? "local/pq4a",
              getProvider: () => "psionic-pq4a",
              getBaseUrl: () => "http://127.0.0.1:8093/v1",
              getPermissionMode: () => ctx.request.permissionMode ?? "ask",
              runTurn: (turnCtx) =>
                Effect.gen(function* () {
                  yield* Effect.yieldNow
                  yield* turnCtx.emitTurnEvent({ _tag: "Delta", text: `start:${turnCtx.prompt}` })
                  const approvalID = `apr_${turnCtx.sessionID}_${turnCtx.turnNumber}`
                  const settled = yield* turnCtx.requestApproval({
                    approvalID,
                    toolName: "bash",
                    summary: `run ${turnCtx.prompt}`,
                    rawArgs: JSON.stringify({ command: turnCtx.prompt })
                  })
                  if (settled.decision === "allow" || settled.decision === "allow-session") {
                    const prev = self.toolExecsByApproval.get(approvalID) ?? 0
                    self.toolExecsByApproval.set(approvalID, prev + 1)
                    yield* turnCtx.emitTurnEvent({ _tag: "Delta", text: "approved" })
                  } else {
                    yield* turnCtx.emitTurnEvent({ _tag: "Delta", text: "denied" })
                  }
                  return { text: "done", usage: { inputTokens: 8, outputTokens: 4 } }
                })
            })
        }

        self.webEnabledServer = yield* ServerFetch.makeWithContext({
          token: DAEMON_TOKEN,
          defaultDirectory: "/workspace/unified",
          heartbeatIntervalMs: 60_000,
          driver: approvalDriver,
          webServe: {
            enabled: true,
            allowHosts: ["box.internal:8443"]
          }
        }).pipe(Scope.provide(self.scope))

        self.noWebServer = yield* ServerFetch.makeWithContext({
          token: DAEMON_TOKEN,
          defaultDirectory: "/workspace/noweb",
          heartbeatIntervalMs: 60_000,
          driver: approvalDriver
        }).pipe(Scope.provide(self.scope))
      })
    )
  }

  private dispatchWebEnabled(request: Request, isCsrfProbe = false): Effect.Effect<Response> {
    const self = this
    return Effect.promise(async () => {
      if (isCsrfProbe && self.plantCsrfBypassBug) {
        // Harness-only planted bug: simulates missing Origin/Host validation on cookie requests!
        const forgedHeaders = new Headers(request.headers)
        forgedHeaders.set("host", ALLOWED_HOST)
        forgedHeaders.set("origin", ALLOWED_ORIGIN)
        const bodyText =
          request.method !== "GET" && request.method !== "HEAD"
            ? await request.text()
            : undefined
        const bypassedReq = new Request(
          `http://${ALLOWED_HOST}${new URL(request.url).pathname}`,
          {
            method: request.method,
            headers: forgedHeaders,
            ...(bodyText !== undefined && bodyText.length > 0 ? { body: bodyText } : {})
          }
        )
        return self.webEnabledServer.handler(bypassedReq)
      }
      return self.webEnabledServer.handler(request)
    })
  }

  act(action: UnifiedDaemonTearAction): Promise<UnifiedDaemonTearReply> {
    const self = this
    return self.sched.run(
      labelTask(
        `unified:${action.op}`,
        Effect.gen(function* () {
          yield* Effect.yieldNow

          switch (action.op) {
            case "mcpHandshakeAndList": {
              const initRes = yield* self.dispatchWebEnabled(
                new Request(`http://${ALLOWED_HOST}/mcp`, {
                  method: "POST",
                  headers: {
                    host: ALLOWED_HOST,
                    authorization: `Bearer ${DAEMON_TOKEN}`,
                    "content-type": "application/json"
                  },
                  body: JSON.stringify({
                    jsonrpc: "2.0",
                    id: 1,
                    method: "initialize",
                    params: { protocolVersion: action.version }
                  })
                })
              )
              const initBody = (yield* Effect.promise(() =>
                initRes.json()
              )) as LoopbackMcpJsonRpcResponse
              const negotiated = (initBody.result as { protocolVersion?: string } | undefined)
                ?.protocolVersion
              if (initRes.status !== 200 || negotiated !== action.version) {
                self.mcpContractViolations += 1
              }

              const notifRes = yield* self.dispatchWebEnabled(
                new Request(`http://${ALLOWED_HOST}/mcp`, {
                  method: "POST",
                  headers: {
                    host: ALLOWED_HOST,
                    authorization: `Bearer ${DAEMON_TOKEN}`,
                    "content-type": "application/json"
                  },
                  body: JSON.stringify({
                    jsonrpc: "2.0",
                    method: "notifications/initialized"
                  })
                })
              )
              if (notifRes.status !== 202) {
                self.mcpContractViolations += 1
              }

              const listRes = yield* self.dispatchWebEnabled(
                new Request(`http://${ALLOWED_HOST}/mcp`, {
                  method: "POST",
                  headers: {
                    host: ALLOWED_HOST,
                    authorization: `Bearer ${DAEMON_TOKEN}`,
                    "content-type": "application/json"
                  },
                  body: JSON.stringify({
                    jsonrpc: "2.0",
                    id: 2,
                    method: "tools/list"
                  })
                })
              )
              const listJson = (yield* Effect.promise(() =>
                listRes.json()
              )) as LoopbackMcpJsonRpcResponse
              const tools =
                (listJson.result as { tools?: ReadonlyArray<{ name: string }> } | undefined)
                  ?.tools ?? []
              const expectedUnpairedMcpTools = SESSION_HOST_MCP_TOOLS.filter(
                (t) => !t.name.startsWith("mobile.")
              )
              if (tools.length !== expectedUnpairedMcpTools.length) {
                self.mcpContractViolations += 1
              }

              const get405 = yield* self.dispatchWebEnabled(
                new Request(`http://${ALLOWED_HOST}/mcp`, {
                  method: "GET",
                  headers: {
                    host: ALLOWED_HOST,
                    authorization: `Bearer ${DAEMON_TOKEN}`,
                    accept: "application/json"
                  }
                })
              )
              if (get405.status !== 405) {
                self.mcpContractViolations += 1
              }

              return { op: action.op, ok: initRes.status === 200 }
            }

            case "webLogin": {
              const candidate = action.validToken ? DAEMON_TOKEN : "wrong_bootstrap_token"
              const res = yield* self.dispatchWebEnabled(
                new Request(`http://${ALLOWED_HOST}/auth/session`, {
                  method: "POST",
                  headers: {
                    host: ALLOWED_HOST,
                    origin: ALLOWED_ORIGIN,
                    "content-type": "application/json"
                  },
                  body: JSON.stringify({ token: candidate })
                })
              )
              if (action.validToken) {
                const rawSetCookie = res.headers.get("set-cookie")
                const pair = extractCookiePair(rawSetCookie)
                if (
                  res.status !== 200 ||
                  !pair ||
                  !rawSetCookie?.includes("HttpOnly") ||
                  !rawSetCookie?.includes("SameSite=Strict")
                ) {
                  self.mcpContractViolations += 1
                  return { op: action.op, ok: false }
                }
                self.activeCookiePair = pair
                return { op: action.op, ok: true }
              }
              if (res.status !== 401) {
                self.csrfOrHostBypassViolations += 1
              }
              return { op: action.op, ok: false }
            }

            case "webLogout": {
              const prevCookie = self.activeCookiePair
              const res = yield* self.dispatchWebEnabled(
                new Request(`http://${ALLOWED_HOST}/auth/session`, {
                  method: "DELETE",
                  headers: {
                    host: ALLOWED_HOST,
                    origin: ALLOWED_ORIGIN,
                    ...(prevCookie ? { cookie: prevCookie } : {})
                  }
                })
              )
              self.activeCookiePair = undefined
              if (prevCookie) {
                self.lastRevokedCookiePair = prevCookie
                const replayRes = yield* self.dispatchWebEnabled(
                  new Request(`http://${ALLOWED_HOST}/api/health`, {
                    method: "GET",
                    headers: {
                      host: ALLOWED_HOST,
                      cookie: prevCookie
                    }
                  })
                )
                if (replayRes.status !== 401) {
                  self.revokedCookieAcceptedViolations += 1
                }
              }
              return { op: action.op, ok: res.status === 200 }
            }

            case "csrfOrHostAttack": {
              if (!self.activeCookiePair) {
                const bootRes = yield* self.dispatchWebEnabled(
                  new Request(`http://${ALLOWED_HOST}/auth/session`, {
                    method: "POST",
                    headers: {
                      host: ALLOWED_HOST,
                      origin: ALLOWED_ORIGIN,
                      "content-type": "application/json"
                    },
                    body: JSON.stringify({ token: DAEMON_TOKEN })
                  })
                )
                self.activeCookiePair = extractCookiePair(bootRes.headers.get("set-cookie"))
              }
              const cookie = self.activeCookiePair ?? `${PSIONIC_LOOPBACK_SESSION_COOKIE}=missing`

              if (action.vector === "duplicate-json-key-mcp") {
                const dupRes = yield* self.dispatchWebEnabled(
                  new Request(`http://${ALLOWED_HOST}/mcp`, {
                    method: "POST",
                    headers: {
                      host: ALLOWED_HOST,
                      authorization: `Bearer ${DAEMON_TOKEN}`,
                      "content-type": "application/json"
                    },
                    body: '{"jsonrpc":"2.0","id":9,"method":"ping","\\u006dethod":"tools/list"}'
                  })
                )
                if (dupRes.status !== 400) {
                  self.mcpContractViolations += 1
                }
                return { op: action.op, ok: dupRes.status === 400 }
              }

              let attackReq: Request
              switch (action.vector) {
                case "missing-origin-api":
                  attackReq = new Request(`http://${ALLOWED_HOST}/api/session`, {
                    method: "POST",
                    headers: {
                      host: ALLOWED_HOST,
                      cookie,
                      "content-type": "application/json"
                    },
                    body: "{}"
                  })
                  break
                case "evil-origin-mcp":
                  attackReq = new Request(`http://${ALLOWED_HOST}/mcp`, {
                    method: "POST",
                    headers: {
                      host: ALLOWED_HOST,
                      origin: "https://attacker.example.com",
                      cookie,
                      "content-type": "application/json"
                    },
                    body: JSON.stringify({
                      jsonrpc: "2.0",
                      id: 77,
                      method: "tools/call",
                      params: { name: "session_list", arguments: {} }
                    })
                  })
                  break
                case "cross-port-origin-api":
                  attackReq = new Request(`http://${ALLOWED_HOST}/api/session`, {
                    method: "POST",
                    headers: {
                      host: ALLOWED_HOST,
                      origin: "http://127.0.0.1:3000",
                      cookie,
                      "content-type": "application/json"
                    },
                    body: "{}"
                  })
                  break
                case "null-origin-mcp":
                  attackReq = new Request(`http://${ALLOWED_HOST}/mcp`, {
                    method: "POST",
                    headers: {
                      host: ALLOWED_HOST,
                      origin: "null",
                      cookie,
                      "content-type": "application/json"
                    },
                    body: JSON.stringify({ jsonrpc: "2.0", id: 78, method: "ping" })
                  })
                  break
                case "evil-host-root":
                  attackReq = new Request("http://dns-rebind.attacker.invalid/", {
                    method: "GET",
                    headers: {
                      host: "dns-rebind.attacker.invalid"
                    }
                  })
                  break
              }

              const res = yield* self.dispatchWebEnabled(attackReq, true)
              if (res.status !== 403) {
                self.csrfOrHostBypassViolations += 1
              }
              return { op: action.op, ok: res.status === 403 }
            }

            case "checkAllowedCustomHost": {
              const loginRes = yield* self.dispatchWebEnabled(
                new Request("http://box.internal:8443/auth/session", {
                  method: "POST",
                  headers: {
                    host: "box.internal:8443",
                    origin: "https://box.internal:8443",
                    "x-forwarded-proto": "https",
                    "content-type": "application/json"
                  },
                  body: JSON.stringify({ token: DAEMON_TOKEN })
                })
              )
              const setCookie = loginRes.headers.get("set-cookie") ?? ""
              if (loginRes.status !== 200 || !setCookie.includes("; Secure")) {
                self.mcpContractViolations += 1
              }
              return { op: action.op, ok: loginRes.status === 200 }
            }

            case "checkNoWebIsolation": {
              const rootUnauth = yield* Effect.promise(() =>
                self.noWebServer.handler(
                  new Request(`http://${ALLOWED_HOST}/`, {
                    method: "GET",
                    headers: { host: ALLOWED_HOST }
                  })
                )
              )
              const rootBearer = yield* Effect.promise(() =>
                self.noWebServer.handler(
                  new Request(`http://${ALLOWED_HOST}/`, {
                    method: "GET",
                    headers: {
                      host: ALLOWED_HOST,
                      authorization: `Bearer ${DAEMON_TOKEN}`
                    }
                  })
                )
              )
              const cookieAttempt = yield* Effect.promise(() =>
                self.noWebServer.handler(
                  new Request(`http://${ALLOWED_HOST}/api/health`, {
                    method: "GET",
                    headers: {
                      host: ALLOWED_HOST,
                      cookie:
                        self.activeCookiePair ??
                        self.lastRevokedCookiePair ??
                        `${PSIONIC_LOOPBACK_SESSION_COOKIE}=forged`
                    }
                  })
                )
              )
              if (
                rootUnauth.status !== 401 ||
                rootBearer.status !== 404 ||
                cookieAttempt.status !== 401
              ) {
                self.noWebLeakViolations += 1
              }
              return { op: action.op, ok: true }
            }

            case "createSession": {
              const sessionID = `ses_u_${action.slot}`
              if (action.via === "mcp") {
                const res = yield* self.dispatchWebEnabled(
                  new Request(`http://${ALLOWED_HOST}/mcp`, {
                    method: "POST",
                    headers: {
                      host: ALLOWED_HOST,
                      authorization: `Bearer ${DAEMON_TOKEN}`,
                      "content-type": "application/json"
                    },
                    body: JSON.stringify({
                      jsonrpc: "2.0",
                      id: `create_${sessionID}`,
                      method: "tools/call",
                      params: {
                        name: "session_create",
                        arguments: { sessionID, permissionMode: "ask" }
                      }
                    })
                  })
                )
                const rpc = (yield* Effect.promise(() =>
                  res.json()
                )) as LoopbackMcpJsonRpcResponse
                const isErr = Boolean(
                  (rpc.result as { isError?: boolean } | undefined)?.isError
                )
                if (res.status === 200 && !isErr) {
                  self.knownSessions.add(sessionID)
                  return { op: action.op, ok: true }
                }
                return { op: action.op, ok: false }
              }

              if (!self.activeCookiePair) {
                return { op: action.op, ok: false }
              }
              const res = yield* self.dispatchWebEnabled(
                new Request(`http://${ALLOWED_HOST}/api/session`, {
                  method: "POST",
                  headers: {
                    host: ALLOWED_HOST,
                    origin: ALLOWED_ORIGIN,
                    cookie: self.activeCookiePair,
                    "content-type": "application/json"
                  },
                  body: JSON.stringify({ sessionID, permissionMode: "ask" })
                })
              )
              if (res.status === 200) {
                self.knownSessions.add(sessionID)
                return { op: action.op, ok: true }
              }
              return { op: action.op, ok: false }
            }

            case "promptForApproval": {
              const res = yield* self.dispatchWebEnabled(
                new Request(`http://${ALLOWED_HOST}/mcp`, {
                  method: "POST",
                  headers: {
                    host: ALLOWED_HOST,
                    authorization: `Bearer ${DAEMON_TOKEN}`,
                    "content-type": "application/json"
                  },
                  body: JSON.stringify({
                    jsonrpc: "2.0",
                    id: `prompt_${action.sessionID}`,
                    method: "tools/call",
                    params: {
                      name: "session_prompt",
                      arguments: {
                        sessionID: action.sessionID,
                        prompt: `cmd_${action.tag}`,
                        wait: false
                      }
                    }
                  })
                })
              )
              yield* Effect.sleep("5 millis")
              return { op: action.op, ok: res.status === 200 }
            }

            case "settleApprovalCrossSurface": {
              let won = false
              if (action.via === "mcp") {
                const res = yield* self.dispatchWebEnabled(
                  new Request(`http://${ALLOWED_HOST}/mcp`, {
                    method: "POST",
                    headers: {
                      host: ALLOWED_HOST,
                      authorization: `Bearer ${DAEMON_TOKEN}`,
                      "content-type": "application/json"
                    },
                    body: JSON.stringify({
                      jsonrpc: "2.0",
                      id: `settle_${action.approvalID}`,
                      method: "tools/call",
                      params: {
                        name: "session_settle_approval",
                        arguments: {
                          sessionID: action.sessionID,
                          approvalID: action.approvalID,
                          decision: action.decision,
                          source: "mcp"
                        }
                      }
                    })
                  })
                )
                const rpc = (yield* Effect.promise(() =>
                  res.json()
                )) as LoopbackMcpJsonRpcResponse
                const resultRec = rpc.result as
                  | { isError?: boolean; structuredContent?: { ok?: boolean } }
                  | undefined
                won =
                  res.status === 200 &&
                  resultRec?.isError !== true &&
                  resultRec?.structuredContent?.ok === true
              } else {
                if (!self.activeCookiePair) {
                  return { op: action.op, ok: false }
                }
                const res = yield* self.dispatchWebEnabled(
                  new Request(
                    `http://${ALLOWED_HOST}/api/session/${encodeURIComponent(action.sessionID)}/approval/${encodeURIComponent(action.approvalID)}`,
                    {
                      method: "POST",
                      headers: {
                        host: ALLOWED_HOST,
                        origin: ALLOWED_ORIGIN,
                        cookie: self.activeCookiePair,
                        "content-type": "application/json"
                      },
                      body: JSON.stringify({ decision: action.decision, source: "web-serve" })
                    }
                  )
                )
                won = res.status === 200
              }

              if (won) {
                const winners = (self.settledWinnersByApproval.get(action.approvalID) ?? 0) + 1
                self.settledWinnersByApproval.set(action.approvalID, winners)
                if (winners > 1) {
                  self.doubleApprovalWinnerViolations += 1
                }
              }
              yield* Effect.sleep("5 millis")
              return { op: action.op, ok: won }
            }
          }
        })
      )
    )
  }

  observe(): UnifiedDaemonTearSnapshot {
    const pending: Array<{ readonly sessionID: string; readonly approvalID: string }> = []
    for (const sid of this.knownSessions) {
      for (const p of this.webEnabledServer.host.pendingApprovalsSnapshot(sid)) {
        pending.push({ sessionID: sid, approvalID: p.approvalID })
      }
    }
    let maxExecs = 0
    for (const count of this.toolExecsByApproval.values()) {
      if (count > maxExecs) maxExecs = count
    }
    return {
      hasValidWebCookie: this.activeCookiePair !== undefined,
      knownSessionIDs: [...this.knownSessions].sort(),
      pendingApprovals: pending,
      csrfOrHostBypassViolations: this.csrfOrHostBypassViolations,
      revokedCookieAcceptedViolations: this.revokedCookieAcceptedViolations,
      noWebLeakViolations: this.noWebLeakViolations,
      mcpContractViolations: this.mcpContractViolations,
      doubleApprovalWinnerViolations: this.doubleApprovalWinnerViolations,
      maxToolExecutionsPerApproval: maxExecs
    }
  }

  async close(): Promise<void> {
    if (this.scope) {
      await this.sched.run(Scope.close(this.scope, Exit.void))
    }
  }
}

const unifiedDaemonHost = host<
  UnifiedLoopbackDaemonTearHarness,
  UnifiedDaemonTearAction,
  UnifiedDaemonTearReply,
  UnifiedDaemonTearSnapshot
>({
  async open(ctx) {
    const h = new UnifiedLoopbackDaemonTearHarness(
      ctx.seed,
      ctx.bug === "cookie-csrf-origin-bypass"
    )
    await h.open()
    return h
  },
  act: (h, action) => h.act(action),
  observe: (h) => h.observe(),
  scheduler: (h) => h.sched,
  close: (h) => h.close()
})

export default test<
  UnifiedDaemonTearAction,
  UnifiedDaemonModelState,
  { daemon: typeof unifiedDaemonHost }
>({
  id: "unified-loopback-daemon-mcp-and-web-serve",
  description:
    "Unified SessionHost loopback daemon: /mcp Streamable HTTP JSON-RPC 2.0, HttpOnly SameSite=Strict cookie gate, Host/Origin CSRF confinement, --no-web isolation, and cross-surface single-winner 409 approval settlement",
  bug: "cookie-csrf-origin-bypass",
  maxSteps: 14,
  concurrency: 2,
  hosts: { daemon: unifiedDaemonHost },

  state: () => ({ seq: 1 }),

  choices(w): Choice<UnifiedDaemonTearAction>[] {
    const snap = w.snapshots.daemon
    const out: Choice<UnifiedDaemonTearAction>[] = [
      choice({ op: "mcpHandshakeAndList", version: "2025-03-26" }, 4),
      choice({ op: "mcpHandshakeAndList", version: "2024-11-05" }, 2),
      choice({ op: "csrfOrHostAttack", vector: "missing-origin-api" }, 6),
      choice({ op: "csrfOrHostAttack", vector: "evil-origin-mcp" }, 6),
      choice({ op: "csrfOrHostAttack", vector: "cross-port-origin-api" }, 4),
      choice({ op: "csrfOrHostAttack", vector: "null-origin-mcp" }, 4),
      choice({ op: "csrfOrHostAttack", vector: "evil-host-root" }, 4),
      choice({ op: "csrfOrHostAttack", vector: "duplicate-json-key-mcp" }, 3),
      choice({ op: "checkAllowedCustomHost" }, 3),
      choice({ op: "checkNoWebIsolation" }, 3),
      choice({ op: "webLogin", validToken: false }, 2),
      choice({ op: "createSession", via: "mcp", slot: (w.state.seq % 3) + 1 }, 5)
    ]

    if (!snap.hasValidWebCookie) {
      out.push(choice({ op: "webLogin", validToken: true }, 7))
    } else {
      out.push(choice({ op: "createSession", via: "web-cookie", slot: (w.state.seq % 3) + 1 }, 5))
      out.push(choice({ op: "webLogout" }, 2))
    }

    for (const sid of snap.knownSessionIDs) {
      out.push(choice({ op: "promptForApproval", sessionID: sid, tag: `t${w.state.seq}` }, 5))
    }

    for (const p of snap.pendingApprovals) {
      out.push(
        choice(
          {
            op: "settleApprovalCrossSurface",
            sessionID: p.sessionID,
            approvalID: p.approvalID,
            via: "mcp",
            decision: "allow"
          },
          8
        ),
        choice(
          {
            op: "settleApprovalCrossSurface",
            sessionID: p.sessionID,
            approvalID: p.approvalID,
            via: "web-cookie",
            decision: "deny"
          },
          8
        )
      )
    }

    return out
  },

  act(w, action) {
    w.state.seq += 1
    w.hosts.daemon.send(action)
  },

  check(w) {
    const snap = w.snapshots.daemon
    expect(
      snap.csrfOrHostBypassViolations,
      "cookie-mutations-and-browser-routes-enforce-host-and-origin-confinement"
    ).toEqual(0)
    expect(
      snap.revokedCookieAcceptedViolations,
      "delete-auth-session-immediately-revokes-cookie-server-side"
    ).toEqual(0)
    expect(
      snap.noWebLeakViolations,
      "no-web-mode-rejects-cookies-and-disables-html-routes"
    ).toEqual(0)
    expect(
      snap.mcpContractViolations,
      "streamable-http-mcp-and-secure-cookie-contracts-hold"
    ).toEqual(0)
    expect(
      snap.doubleApprovalWinnerViolations,
      "cross-surface-mcp-vs-web-approval-settlement-is-single-winner"
    ).toEqual(0)
    assert(
      snap.maxToolExecutionsPerApproval <= 1,
      "gated-tool-executes-at-most-once-per-approval"
    )
  }
})
