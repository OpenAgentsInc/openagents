import { timingSafeEqual } from "node:crypto"
import { accessSync, constants as fsConstants } from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { Context, Effect, Exit, Layer, Scope } from "effect"
import type {
  ApproveRequest,
  StartTurnRequest,
  SteerRequest,
  StopRequest,
  WorkerAuthStatus
} from "@openagentsinc/shared/api.ts"
import {
  admitSandboxTurn,
  isGitRefValid,
  isRepoSlugValid
} from "@openagentsinc/shared/cloud-wire.ts"
import {
  createLoopbackProviderProxy,
  generateProviderProxySecret,
  generateProviderTokenSecret,
  handleLocalGatewayMcpRequest,
  type LocalGatewayOp,
  type LoopbackProviderProxy,
  type SandboxProviderExecution
} from "../sandbox/providers.ts"
import {
  createSandboxDriver,
  type NativeProviderHarness,
  type SandboxDriverHandle
} from "../sandbox/provider-drivers.ts"
import {
  applySandboxGitHandoff,
  captureSandboxGitHandoff
} from "../sandbox/handoff.ts"
import type {
  GitHandoffApplyResult,
  GitHandoffSnapshot
} from "@openagentsinc/shared/git-handoff.ts"
import type { SandboxLibraryFile } from "@openagentsinc/shared/project-library-files.ts"
import {
  canonicalEventToWorkerCompatLines,
  isProviderPermissionMode,
  prefixModelForOpenRouterLoopback,
  type ProviderHarness,
  type ProviderPermissionMode
} from "@openagentsinc/shared/provider-adapter-core.ts"
import { redactProviderSecrets } from "@openagentsinc/shared/provider-security.ts"
import type {
  SideEffectLedgerEntry,
  WorkspaceCheckpoint
} from "@openagentsinc/shared/turn-recovery.ts"

export type { SandboxProviderExecution }
import type { TurnExecutionRoute } from "@openagentsinc/shared/sandbox-boot-decision.ts"
import { parseWorkerLine, type WorkerEvent } from "@openagentsinc/shared/wire.ts"
import {
  isPreviewErrorCode,
  PreviewError,
  type DiscoveredPreviewServer,
  type HtmlRenderArtifact,
  type PreviewActionRequest,
  type PreviewActionResult,
  type PreviewSessionSnapshot,
  type PreviewViewport
} from "@openagentsinc/shared/preview.ts"
import {
  isWorkspaceErrorCode,
  type WorkspaceCheckpointCaptureResultCore,
  type WorkspaceCheckpointRestoreResultCore,
  type WorkspaceDiffQueryOptionsCore,
  type WorkspaceDiffResponse,
  type WorkspaceFileResponse,
  type WorkspaceGenerateGitTextResult,
  type WorkspaceGitActionRequest,
  type WorkspaceGitActionResult,
  type WorkspaceGitHookLine,
  type WorkspaceGitStatus,
  type WorkspaceTreeResponse,
  type WorkspaceTurnCheckpointSummary,
  type WorkspaceWriteFileResponse
} from "@openagentsinc/shared/workspace.ts"
import {
  isPtyErrorCode,
  type PtyPollResponse,
  type PtyTerminalInfo,
  type PtyTerminalListResponse
} from "@openagentsinc/shared/pty-protocol.ts"
import {
  probeWorkerAuth,
  resolveWorkerBin,
  spawnOaWorker,
  WorkerProcessError,
  type OaWorkerHandle
} from "./OaWorkerProcess.ts"
import {
  probeOpenCodeAuth,
  spawnOpenCodeWorker
} from "./OpenCodeWorkerProcess.ts"
import { TerminalError } from "./TerminalService.ts"
import { WorkspaceError } from "./WorkspaceService.ts"

export type WorkerBackendMode = "remote_sandbox" | "local_worker" | "unattached"

export class SandboxBridgeError {
  readonly _tag = "SandboxBridgeError"
  readonly status: number
  readonly message: string
  constructor(message: string, status = 502) {
    this.message = message
    this.status = status
  }
}

export interface RecallPair {
  readonly task: string
  readonly reply: string
}

export interface SandboxGitAuth {
  readonly token: string
  readonly login: string
  readonly name: string
  readonly email: string
}

export interface AttachedWorkerSession {
  readonly mode: WorkerBackendMode
  readonly pid: number | null
  readonly sandboxId: string | null
  readonly persistEvents?: boolean | undefined
  readonly bridgePersists?: boolean | undefined
  readonly workerRunning?: boolean | undefined
  readonly detach?: (() => Effect.Effect<void>) | undefined
  readonly sendTask: (
    req: StartTurnRequest & {
      readonly session: string
      readonly cwd: string
      readonly accountId?: string | undefined
      readonly turnId?: string | undefined
      readonly callbackUrl?: string | undefined
      readonly recall?: ReadonlyArray<RecallPair> | undefined
      readonly forceRecall?: boolean | undefined
      readonly pinned?: string | undefined
      readonly repo?: string | undefined
      readonly ref?: string | undefined
      readonly gitAuth?: SandboxGitAuth | undefined
      readonly resume?: boolean | undefined
      readonly workspaceCheckpoint?: WorkspaceCheckpoint | undefined
      readonly workspaceCheckpointStorageId?: string | undefined
      readonly sideEffectLedger?: ReadonlyArray<SideEffectLedgerEntry> | undefined
      readonly bootSandbox?: boolean | undefined
      readonly loadDesktopHosts?: boolean | undefined
      readonly executionRoute?: TurnExecutionRoute | undefined
      readonly targetHostId?: string | null | undefined
      readonly targetHostLabel?: string | null | undefined
      readonly libraryFiles?: ReadonlyArray<SandboxLibraryFile> | undefined
      readonly providerAccountId?: string | undefined
      readonly harness?: ProviderHarness | undefined
      readonly providerExecution?: SandboxProviderExecution | undefined
    }
  ) => Effect.Effect<void, SandboxBridgeError>
  readonly sendAnswer: (req: ApproveRequest) => Effect.Effect<void, SandboxBridgeError>
  readonly sendSteer: (
    req: SteerRequest & { readonly id: string; readonly turn: number }
  ) => Effect.Effect<void, SandboxBridgeError>
  readonly sendStop: (req?: StopRequest | undefined) => Effect.Effect<void, SandboxBridgeError>
}

export interface WorkerBackendHealth {
  readonly mode: WorkerBackendMode
  readonly controlPlaneOk: boolean
  readonly worker: WorkerAuthStatus
  readonly cachedRepos?: ReadonlyArray<string> | undefined
}

export interface DirectRemoteCommands {
  readonly sendTask: (
    sessionId: string,
    req: StartTurnRequest & {
      readonly session: string
      readonly cwd: string
      readonly accountId?: string | undefined
      readonly turnId?: string | undefined
      readonly callbackUrl?: string | undefined
      readonly recall?: ReadonlyArray<RecallPair> | undefined
      readonly forceRecall?: boolean | undefined
      readonly pinned?: string | undefined
      readonly repo?: string | undefined
      readonly ref?: string | undefined
      readonly gitAuth?: SandboxGitAuth | undefined
      readonly resume?: boolean | undefined
      readonly workspaceCheckpoint?: WorkspaceCheckpoint | undefined
      readonly workspaceCheckpointStorageId?: string | undefined
      readonly sideEffectLedger?: ReadonlyArray<SideEffectLedgerEntry> | undefined
      readonly bootSandbox?: boolean | undefined
      readonly loadDesktopHosts?: boolean | undefined
      readonly executionRoute?: TurnExecutionRoute | undefined
      readonly targetHostId?: string | null | undefined
      readonly targetHostLabel?: string | null | undefined
      readonly libraryFiles?: ReadonlyArray<SandboxLibraryFile> | undefined
      readonly providerAccountId?: string | undefined
      readonly harness?: ProviderHarness | undefined
      readonly providerExecution?: SandboxProviderExecution | undefined
    }
  ) => Effect.Effect<void, SandboxBridgeError>
  readonly sendAnswer: (sessionId: string, req: ApproveRequest) => Effect.Effect<void, SandboxBridgeError>
  readonly sendSteer: (
    sessionId: string,
    req: SteerRequest & { readonly id: string; readonly turn: number }
  ) => Effect.Effect<void, SandboxBridgeError>
  readonly sendStop: (sessionId: string, req?: StopRequest | undefined) => Effect.Effect<void, SandboxBridgeError>
}

export interface RemoteWorkspaceClient {
  readonly listTree: (
    sessionId: string,
    dir?: string | undefined
  ) => Effect.Effect<WorkspaceTreeResponse, WorkspaceError>
  readonly readFile: (
    sessionId: string,
    relPath: string
  ) => Effect.Effect<WorkspaceFileResponse, WorkspaceError>
  readonly writeFile: (
    sessionId: string,
    relPath: string,
    content: string
  ) => Effect.Effect<WorkspaceWriteFileResponse, WorkspaceError>
  readonly getDiff: (
    sessionId: string,
    opts?: WorkspaceDiffQueryOptionsCore | undefined
  ) => Effect.Effect<WorkspaceDiffResponse, WorkspaceError>
  readonly getGitStatus: (
    sessionId: string,
    opts?: { readonly repoDir?: string | undefined } | undefined
  ) => Effect.Effect<WorkspaceGitStatus, WorkspaceError>
  readonly runGitAction: (
    sessionId: string,
    req: WorkspaceGitActionRequest,
    opts?: { readonly onOutputLine?: ((line: WorkspaceGitHookLine) => void) | undefined } | undefined
  ) => Effect.Effect<WorkspaceGitActionResult, WorkspaceError>
  readonly generateGitText: (
    sessionId: string,
    opts?: { readonly repoDir?: string | undefined; readonly baseRef?: string | undefined } | undefined
  ) => Effect.Effect<WorkspaceGenerateGitTextResult, WorkspaceError>
  readonly captureCheckpoint: (
    sessionId: string,
    opts: { readonly turnId: string; readonly isBaseline?: boolean | undefined }
  ) => Effect.Effect<WorkspaceCheckpointCaptureResultCore, WorkspaceError>
  readonly listCheckpoints: (
    sessionId: string
  ) => Effect.Effect<ReadonlyArray<WorkspaceTurnCheckpointSummary>, WorkspaceError>
  readonly restoreCheckpoint: (
    sessionId: string,
    opts: {
      readonly turnId: string
      readonly ref: string
      readonly pruneRefs?: ReadonlyArray<string> | undefined
      readonly requireIsolatedWorktree?: boolean | undefined
    }
  ) => Effect.Effect<WorkspaceCheckpointRestoreResultCore, WorkspaceError>
}

export interface RemotePtyClient {
  readonly listTerminals: (
    sessionId: string
  ) => Effect.Effect<PtyTerminalListResponse, TerminalError>
  readonly createTerminal: (
    sessionId: string,
    opts?: {
      readonly terminalId?: string | undefined
      readonly label?: string | undefined
      readonly cols?: number | undefined
      readonly rows?: number | undefined
      readonly splitParentId?: string | undefined
    }
  ) => Effect.Effect<PtyTerminalInfo, TerminalError>
  readonly writeInput: (
    sessionId: string,
    terminalId: string,
    data: string,
    encoding?: "utf8" | "base64" | undefined
  ) => Effect.Effect<PtyTerminalInfo, TerminalError>
  readonly resizeTerminal: (
    sessionId: string,
    terminalId: string,
    cols: number,
    rows: number
  ) => Effect.Effect<PtyTerminalInfo, TerminalError>
  readonly clearTerminal: (
    sessionId: string,
    terminalId: string
  ) => Effect.Effect<PtyTerminalInfo, TerminalError>
  readonly closeTerminal: (
    sessionId: string,
    terminalId: string
  ) => Effect.Effect<{ readonly closed: boolean }, TerminalError>
  readonly pollEvents: (
    sessionId: string,
    terminalId: string,
    opts?: { readonly afterSeq?: number | undefined; readonly waitMs?: number | undefined }
  ) => Effect.Effect<PtyPollResponse, TerminalError>
  readonly openStream: (
    sessionId: string,
    terminalId: string,
    opts?: { readonly afterSeq?: number | undefined; readonly signal?: AbortSignal | undefined }
  ) => Effect.Effect<Response, TerminalError>
}

export interface RemotePreviewClient {
  readonly discoverServers: (
    sessionId: string
  ) => Effect.Effect<ReadonlyArray<DiscoveredPreviewServer>, PreviewError>
  readonly openSession: (
    sessionId: string,
    input: { readonly url: string; readonly viewport?: Partial<PreviewViewport> | undefined }
  ) => Effect.Effect<PreviewSessionSnapshot, PreviewError>
  readonly listSessions: (
    sessionId: string
  ) => Effect.Effect<ReadonlyArray<PreviewSessionSnapshot>, PreviewError>
  readonly getSession: (
    sessionId: string,
    previewId: string
  ) => Effect.Effect<PreviewSessionSnapshot | null, PreviewError>
  readonly performAction: (
    sessionId: string,
    previewId: string,
    action: PreviewActionRequest
  ) => Effect.Effect<PreviewActionResult, PreviewError>
  readonly closeSession: (
    sessionId: string,
    previewId: string
  ) => Effect.Effect<boolean, PreviewError>
  readonly renderHtml: (
    sessionId: string,
    input: {
      readonly html: string
      readonly title?: string | undefined
      readonly height?: number | undefined
      readonly width?: number | undefined
      readonly theme?: "dark" | "light" | undefined
      readonly assets?: ReadonlyArray<string> | undefined
    }
  ) => Effect.Effect<HtmlRenderArtifact, PreviewError>
}

const isLoopbackRemoteAddress = (addr: string | undefined): boolean => {
  if (!addr) return false
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1"
}

const constantTimeSecretEquals = (candidate: string, expected: string): boolean => {
  if (candidate.length === 0 || expected.length === 0) return false
  const a = Buffer.from(candidate, "utf8")
  const b = Buffer.from(expected, "utf8")
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

const resolveLocalGatewayControlPlaneOrigin = (callbackUrl: string): string | null => {
  for (const candidate of [callbackUrl, process.env["OA_CONTROL_PLANE_ORIGIN"] ?? ""]) {
    const trimmed = candidate.trim()
    if (!trimmed) continue
    try {
      const parsed = new URL(trimmed)
      if (
        parsed.protocol === "https:" ||
        (parsed.protocol === "http:" &&
          (parsed.hostname === "127.0.0.1" ||
            parsed.hostname === "localhost" ||
            parsed.hostname === "::1"))
      ) {
        return parsed.origin
      }
    } catch {
      // try next
    }
  }
  return null
}

export interface RemoteHandoffClient {
  readonly captureSnapshot: (
    sessionId: string,
    opts?: {
      readonly branchName?: string | undefined
      readonly pushBranch?: boolean | undefined
      readonly cwd?: string | undefined
    }
  ) => Effect.Effect<GitHandoffSnapshot, SandboxBridgeError>
  readonly applySnapshot: (
    sessionId: string,
    snapshot: GitHandoffSnapshot,
    opts?: {
      readonly branchName?: string | undefined
      readonly cwd?: string | undefined
    }
  ) => Effect.Effect<GitHandoffApplyResult, SandboxBridgeError>
}

export class WorkerBackend extends Context.Service<WorkerBackend, {
  readonly mode: WorkerBackendMode
  readonly health: () => Effect.Effect<WorkerBackendHealth>
  readonly direct?: DirectRemoteCommands | undefined
  readonly workspace?: RemoteWorkspaceClient | undefined
  readonly pty?: RemotePtyClient | undefined
  readonly preview?: RemotePreviewClient | undefined
  readonly handoff?: RemoteHandoffClient | undefined
  readonly attach: (opts: {
    readonly accountId: string
    readonly accountKind: "person" | "dev"
    readonly sessionId: string
    readonly cwd: string
    readonly callbackUrl?: string | undefined
    readonly readOnlyViewer?: boolean | undefined
    readonly afterDbEventId?: number | undefined
    readonly repo?: string | undefined
    readonly ref?: string | undefined
    readonly size?: string | undefined
    readonly ttlSeconds?: number | undefined
    readonly onEvent: (event: WorkerEvent) => void
    readonly onExit: (code: number | null, signal: NodeJS.Signals | null, stderr: string) => void
  }) => Effect.Effect<AttachedWorkerSession, SandboxBridgeError, Scope.Scope>
}>()("openagents/WorkerBackend") {
  /**
   * Local development backend wrapping compiled macOS/Linux `oa-worker` via stdio.
   */
  static readonly makeLocal = (binary = resolveWorkerBin()) => {
    const localSessionCwds = new Map<string, string>()
    const localHandoffClient: RemoteHandoffClient = {
      captureSnapshot: (sessionId, opts) =>
        Effect.tryPromise({
          try: () =>
            captureSandboxGitHandoff(
              opts?.cwd || localSessionCwds.get(sessionId) || process.cwd(),
              {
                sessionId,
                source: "cloud",
                ...(opts?.branchName !== undefined ? { branchName: opts.branchName } : {}),
                ...(opts?.pushBranch !== undefined ? { pushBranch: opts.pushBranch } : {})
              }
            ),
          catch: (e) =>
            new SandboxBridgeError(
              `Local git handoff snapshot failed: ${e instanceof Error ? e.message : String(e)}`,
              500
            )
        }),
      applySnapshot: (sessionId, snapshot, opts) =>
        Effect.tryPromise({
          try: () =>
            applySandboxGitHandoff(
              opts?.cwd || localSessionCwds.get(sessionId) || process.cwd(),
              snapshot,
              {
                target: "cloud",
                ...(opts?.branchName !== undefined ? { branchName: opts.branchName } : {})
              }
            ),
          catch: (e) =>
            new SandboxBridgeError(
              `Local git handoff apply failed: ${e instanceof Error ? e.message : String(e)}`,
              500
            )
        })
    }

    return WorkerBackend.of({
      mode: "local_worker",
      handoff: localHandoffClient,
      health: () =>
        Effect.map(
          process.env["OA_LEGACY_OA_WORKER"] === "1"
            ? probeWorkerAuth(binary)
            : probeOpenCodeAuth(),
          (worker) => ({
            mode: "local_worker" as const,
            controlPlaneOk: true,
            worker
          })
        ),
      attach: (opts) =>
        Effect.gen(function*() {
          if (opts.cwd) {
            localSessionCwds.set(opts.sessionId, opts.cwd)
          }
          let activeChildToken = 0
          let activeChildScope: Scope.Closeable | null = null
          let activeHandle: OaWorkerHandle | null = null
          let activeRuntimeKey = "oa-worker:managed"
          let activeNativeDriver: SandboxDriverHandle | null = null
          let activeNativeRuntimeKey = ""
          let activeCallbackUrl = opts.callbackUrl ?? ""
          let lastPinned = ""

          let loopbackServer: http.Server | null = null
          let loopbackBaseUrl = ""
          let loopbackProxy: LoopbackProviderProxy | null = null
          const providerProxySecret = generateProviderProxySecret()
          const providerTokenSecret = generateProviderTokenSecret()
          const localGatewaySecret = generateProviderProxySecret()

          const ensureLocalLoopbackProxy = async (): Promise<{
            readonly proxy: LoopbackProviderProxy
            readonly baseUrl: string
          }> => {
            if (loopbackProxy && loopbackServer && loopbackBaseUrl.length > 0) {
              return { proxy: loopbackProxy, baseUrl: loopbackBaseUrl }
            }
            const proxy = createLoopbackProviderProxy()
            const invokeLocalGatewayOp = async (
              op: LocalGatewayOp,
              args: Record<string, unknown>
            ): Promise<{ readonly status: number; readonly body: unknown }> => {
              const cpOrigin = resolveLocalGatewayControlPlaneOrigin(activeCallbackUrl)
              if (!cpOrigin) {
                return {
                  status: 503,
                  body: {
                    code: "gateway_unavailable",
                    error: "Local MCP gateway control-plane origin is not configured."
                  }
                }
              }
              const bridgeToken = (process.env["OA_SANDBOX_BRIDGE_TOKEN"] ?? "").trim()
              const upRes = await fetch(`${cpOrigin}/api/internal/mcp/gateway/${op}`, {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  accept: "application/json",
                  ...(bridgeToken ? { "x-oa-sandbox-token": bridgeToken } : {})
                },
                body: JSON.stringify({
                  ...args,
                  accountId: opts.accountId,
                  sessionId: opts.sessionId
                }),
                redirect: "error"
              })
              const text = await upRes.text()
              let parsed: unknown = { error: text }
              try {
                parsed = JSON.parse(text)
              } catch {
                // keep text fallback
              }
              return { status: upRes.status, body: parsed }
            }

            const handleLocalLoopbackRequest = async (
              req: http.IncomingMessage,
              res: http.ServerResponse
            ): Promise<void> => {
              let url: URL
              try {
                url = new URL(req.url ?? "/", "http://127.0.0.1")
              } catch {
                res.writeHead(400, {
                  "content-type": "application/json; charset=utf-8",
                  "cache-control": "no-store"
                })
                res.end(JSON.stringify({ error: "Invalid request URL" }))
                return
              }

              if (url.pathname === "/local/gateway") {
                if (!isLoopbackRemoteAddress(req.socket.remoteAddress)) {
                  res.writeHead(403, {
                    "content-type": "application/json; charset=utf-8",
                    "cache-control": "no-store"
                  })
                  res.end(JSON.stringify({ error: "Loopback access only" }))
                  return
                }
                const rawAuth =
                  typeof req.headers["authorization"] === "string"
                    ? req.headers["authorization"].trim()
                    : ""
                const bearerSecret = rawAuth.toLowerCase().startsWith("bearer ")
                  ? rawAuth.slice(7).trim()
                  : ""
                const secHeader =
                  req.headers["x-oa-session-secret"] ??
                  req.headers["x-oa-gateway-secret"] ??
                  req.headers["x-oa-mcp-secret"] ??
                  bearerSecret
                const presented = typeof secHeader === "string" ? secHeader.trim() : ""
                if (!constantTimeSecretEquals(presented, localGatewaySecret)) {
                  res.writeHead(401, {
                    "content-type": "application/json; charset=utf-8",
                    "cache-control": "no-store"
                  })
                  res.end(JSON.stringify({ error: "Invalid session gateway secret" }))
                  return
                }
                await handleLocalGatewayMcpRequest({
                  req,
                  res,
                  invokeOp: invokeLocalGatewayOp
                })
                return
              }

              const handled = await proxy.handleRequest(req, res, url)
              if (!handled && !res.writableEnded && !res.destroyed) {
                if (res.headersSent) {
                  res.end()
                  return
                }
                res.writeHead(404, {
                  "content-type": "application/json; charset=utf-8",
                  "cache-control": "no-store"
                })
                res.end(JSON.stringify({ error: "Not found" }))
              }
            }

            const server = http.createServer((req, res) => {
              void handleLocalLoopbackRequest(req, res).catch((err) => {
                const safeMsg = redactProviderSecrets(
                  err instanceof Error ? err.message : String(err)
                )
                if (res.writableEnded || res.destroyed) return
                if (res.headersSent) {
                  try {
                    res.end()
                  } catch {
                    try {
                      res.destroy()
                    } catch {
                      // ignore
                    }
                  }
                  return
                }
                res.writeHead(500, {
                  "content-type": "application/json; charset=utf-8",
                  "cache-control": "no-store"
                })
                res.end(JSON.stringify({ error: safeMsg }))
              })
            })
            await new Promise<void>((resolve, reject) => {
              server.once("error", reject)
              server.listen(0, "127.0.0.1", () => {
                server.removeListener("error", reject)
                resolve()
              })
            })
            const addr = server.address() as AddressInfo
            loopbackProxy = proxy
            loopbackServer = server
            loopbackBaseUrl = `http://127.0.0.1:${addr.port}`
            return { proxy, baseUrl: loopbackBaseUrl }
          }

          const spawnManagedOrByoWorker = (
            runtimeKey: string,
            extraEnv?: Readonly<Record<string, string | undefined>> | undefined,
            stripGoogleAppCredentials?: boolean | undefined
          ): Effect.Effect<OaWorkerHandle, SandboxBridgeError> =>
            Effect.gen(function*() {
              if (activeHandle && activeRuntimeKey === runtimeKey) {
                return activeHandle
              }
              const prevScope = activeChildScope
              activeChildToken += 1
              const myToken = activeChildToken
              activeHandle = null
              activeChildScope = null
              if (prevScope) {
                yield* Scope.close(prevScope, Exit.void).pipe(Effect.ignore)
              }
              const childScope = yield* Scope.make()
              const useLegacyWorker = process.env["OA_LEGACY_OA_WORKER"] === "1"
              const spawned = yield* (
                useLegacyWorker
                  ? spawnOaWorker({
                      binary,
                      cwd: opts.cwd,
                      ...(extraEnv ? { extraEnv } : {}),
                      ...(stripGoogleAppCredentials !== undefined
                        ? { stripGoogleAppCredentials }
                        : {}),
                      onEvent: opts.onEvent,
                      onExit: (code, signal, stderr) => {
                        if (myToken === activeChildToken) {
                          opts.onExit(code, signal, stderr)
                        }
                      }
                    })
                  : spawnOpenCodeWorker({
                      cwd: opts.cwd,
                      sessionId: opts.sessionId,
                      ...(extraEnv ? { extraEnv } : {}),
                      onEvent: opts.onEvent,
                      onExit: (code, signal, stderr) => {
                        if (myToken === activeChildToken) {
                          opts.onExit(code, signal, stderr)
                        }
                      }
                    })
              ).pipe(
                Effect.provideService(Scope.Scope, childScope),
                Effect.tapError(() => Scope.close(childScope, Exit.void).pipe(Effect.ignore)),
                Effect.mapError((err: WorkerProcessError) => new SandboxBridgeError(err.message, 500))
              )
              activeChildScope = childScope
              activeHandle = spawned
              activeRuntimeKey = runtimeKey
              lastPinned = ""
              return spawned
            })

          const disposeActiveNativeDriver = async () => {
            const drv = activeNativeDriver
            activeNativeDriver = null
            activeNativeRuntimeKey = ""
            if (drv) {
              await drv.dispose().catch(() => undefined)
            }
          }

          // Boot initial default managed `oa-worker` inside a closeable child scope
          const initialHandle = yield* spawnManagedOrByoWorker("oa-worker:managed")

          // Register finalizer on caller scope to clean up child worker, native driver, and loopback proxy
          yield* Effect.addFinalizer(() =>
            Effect.gen(function*() {
              activeChildToken += 1
              const prevScope = activeChildScope
              activeChildScope = null
              activeHandle = null
              if (prevScope) {
                yield* Scope.close(prevScope, Exit.void).pipe(Effect.ignore)
              }
              yield* Effect.promise(async () => {
                await disposeActiveNativeDriver()
                loopbackProxy?.clearAll()
                loopbackProxy = null
                const srv = loopbackServer
                loopbackServer = null
                loopbackBaseUrl = ""
                if (srv) {
                  await new Promise<void>((resolve) => srv.close(() => resolve()))
                }
              }).pipe(Effect.ignore)
            })
          )

          const session: AttachedWorkerSession = {
            mode: "local_worker",
            pid: initialHandle.pid,
            sandboxId: null,
            sendTask: (req) =>
              Effect.gen(function*() {
                if (req.callbackUrl && req.callbackUrl.trim().length > 0) {
                  activeCallbackUrl = req.callbackUrl.trim()
                }
                const exec = req.providerExecution
                const harness: ProviderHarness = req.harness ?? exec?.harness ?? "oa-worker"
                const isByo = exec !== undefined && exec.credentials.kind !== "managed_credits"

                if (isByo || harness !== "oa-worker") {
                  const { proxy, baseUrl } = yield* Effect.tryPromise({
                    try: () => ensureLocalLoopbackProxy(),
                    catch: (e) =>
                      new SandboxBridgeError(
                        `Failed to boot local loopback provider proxy: ${e instanceof Error ? e.message : String(e)}`,
                        500
                      )
                  })

                  if (isByo && exec) {
                    proxy.registerSession({
                      sessionId: opts.sessionId,
                      accountId: opts.accountId,
                      providerAccountId: exec.providerAccountId,
                      provider: exec.provider,
                      providerProxySecret,
                      providerTokenSecret,
                      desktopSecret: localGatewaySecret,
                      ...(exec.tokenBrokerUrl ? { tokenBrokerUrl: exec.tokenBrokerUrl } : {}),
                      ...(exec.statusCallbackUrl ? { statusCallbackUrl: exec.statusCallbackUrl } : {}),
                      initialCredential: exec.credentials
                    })
                  } else {
                    proxy.evictSession(opts.sessionId)
                  }

                  if (harness !== "oa-worker") {
                    const provider = exec?.provider ?? "openagents"
                    const providerAccountId =
                      req.providerAccountId ?? exec?.providerAccountId ?? "managed_openagents_default"
                    const authKind = exec?.authKind ?? "managed_credits"
                    const desiredNativeRuntimeKey = `native:${harness}:${provider}:${providerAccountId}:${authKind}`
                    if (
                      !activeNativeDriver ||
                      activeNativeDriver.harness !== harness ||
                      activeNativeRuntimeKey !== desiredNativeRuntimeKey
                    ) {
                      yield* Effect.promise(() => disposeActiveNativeDriver())
                      activeNativeRuntimeKey = desiredNativeRuntimeKey
                      activeNativeDriver = createSandboxDriver(harness as NativeProviderHarness, {
                        onEvent: (ev) => {
                          for (const line of canonicalEventToWorkerCompatLines(ev)) {
                            const parsed = parseWorkerLine(line)
                            if (parsed) opts.onEvent(parsed)
                          }
                        }
                      })
                    }
                    const permMode: ProviderPermissionMode = isProviderPermissionMode(req.mode)
                      ? req.mode
                      : req.gated
                        ? "default"
                        : "bypass"
                    const drv = activeNativeDriver
                    yield* Effect.tryPromise({
                      try: () =>
                        drv.sendTurn({
                          sessionId: opts.sessionId,
                          turnId: req.turnId ?? `turn-${Date.now()}`,
                          cwd: req.cwd || opts.cwd,
                          task: req.task,
                          model: req.model ?? "default",
                          ...(req.effort ? { effort: req.effort } : {}),
                          permissionMode: permMode,
                          gated: req.gated ?? false,
                          provider: exec?.provider ?? "openagents",
                          providerAccountId: req.providerAccountId ?? exec?.providerAccountId ?? "managed_openagents_default",
                          authKind: exec?.authKind ?? "managed_credits",
                          loopbackBaseUrl: baseUrl,
                          providerProxySecret,
                          providerTokenSecret,
                          mcpGatewayUrl: `${baseUrl}/local/gateway`,
                          mcpGatewaySecret: localGatewaySecret,
                          ...(req.pinned ? { pinnedContext: req.pinned } : {}),
                          ...(req.recall ? { recall: req.recall } : {})
                        }),
                      catch: (e) =>
                        new SandboxBridgeError(
                          `Local native driver "${harness}" failed: ${e instanceof Error ? e.message : String(e)}`,
                          500
                        )
                    })
                    return
                  }

                  // Phase A BYO `oa-worker` routed through local loopback proxy
                  yield* Effect.promise(() => disposeActiveNativeDriver())
                  const provider = exec!.provider
                  const runtimeKey = `oa-worker:${provider}:${exec!.providerAccountId}`
                  const handle = yield* spawnManagedOrByoWorker(
                    runtimeKey,
                    {
                      OA_AGENT_BACKEND: "openrouter",
                      OA_AGENT_BASE_URL: `${baseUrl}/local/providers/${provider}`,
                      OPENROUTER_API_KEY: providerProxySecret
                    },
                    true
                  )
                  const nextPinned = req.pinned ?? ""
                  if (nextPinned !== lastPinned) {
                    yield* handle.sendPinned(nextPinned).pipe(
                      Effect.mapError((e) => new SandboxBridgeError(e.message, 500))
                    )
                    lastPinned = nextPinned
                  }
                  const effectiveModel =
                    req.model && provider !== "openagents"
                      ? prefixModelForOpenRouterLoopback(provider, req.model)
                      : req.model
                  yield* handle
                    .sendTask({
                      task: req.task,
                      session: req.session,
                      cwd: req.cwd,
                      gated: req.gated ?? false,
                      local: req.local,
                      model: effectiveModel,
                      effort: req.effort,
                      mode: req.mode,
                      ...(req.attachments && req.attachments.length > 0
                        ? { attachments: req.attachments }
                        : {})
                    })
                    .pipe(Effect.mapError((e) => new SandboxBridgeError(e.message, 500)))
                  return
                }

                // Default managed `oa-worker`: evict any prior BYO binding & dispose any prior native driver
                loopbackProxy?.evictSession(opts.sessionId)
                yield* Effect.promise(() => disposeActiveNativeDriver())
                const handle = yield* spawnManagedOrByoWorker("oa-worker:managed")
                const nextPinned = req.pinned ?? ""
                if (nextPinned !== lastPinned) {
                  yield* handle
                    .sendPinned(nextPinned)
                    .pipe(Effect.mapError((e) => new SandboxBridgeError(e.message, 500)))
                  lastPinned = nextPinned
                }
                yield* handle
                  .sendTask({
                    task: req.task,
                    session: req.session,
                    cwd: req.cwd,
                    gated: req.gated ?? false,
                    local: req.local,
                    model: req.model,
                    effort: req.effort,
                    mode: req.mode,
                    ...(req.attachments && req.attachments.length > 0
                      ? { attachments: req.attachments }
                      : {})
                  })
                  .pipe(Effect.mapError((e) => new SandboxBridgeError(e.message, 500)))
              }),
            sendAnswer: (req) =>
              activeNativeDriver
                ? Effect.tryPromise({
                    try: () =>
                      activeNativeDriver!.approve({
                        ticket: req.ticket,
                        answer: req.answer,
                        ...(req.why !== undefined ? { why: req.why } : {}),
                        ...(req.option !== undefined ? { option: req.option } : {})
                      }),
                    catch: (e) =>
                      new SandboxBridgeError(e instanceof Error ? e.message : String(e), 500)
                  })
                : activeHandle
                  ? activeHandle
                      .sendAnswer({
                        answer: req.answer,
                        ticket: req.ticket,
                        why: req.why,
                        option: req.option
                      })
                      .pipe(Effect.mapError((e) => new SandboxBridgeError(e.message, 500)))
                  : Effect.fail(new SandboxBridgeError("No active local worker", 500)),
            sendSteer: (req) =>
              activeNativeDriver
                ? Effect.tryPromise({
                    try: () =>
                      activeNativeDriver!.steer({
                        id: req.id,
                        steer: req.steer,
                        turn: req.turn
                      }),
                    catch: (e) =>
                      new SandboxBridgeError(e instanceof Error ? e.message : String(e), 500)
                  })
                : activeHandle
                  ? activeHandle
                      .sendSteer({
                        id: req.id,
                        steer: req.steer,
                        turn: req.turn
                      })
                      .pipe(Effect.mapError((e) => new SandboxBridgeError(e.message, 500)))
                  : Effect.fail(new SandboxBridgeError("No active local worker", 500)),
            sendStop: (req) =>
              activeNativeDriver
                ? Effect.tryPromise({
                    try: () => activeNativeDriver!.stop(),
                    catch: (e) =>
                      new SandboxBridgeError(e instanceof Error ? e.message : String(e), 500)
                  })
                : activeHandle
                  ? (req?.interrupt
                      ? activeHandle.sendInterrupt(req.resubmit ?? false)
                      : activeHandle.sendStop()
                    ).pipe(Effect.mapError((e) => new SandboxBridgeError(e.message, 500)))
                  : Effect.void
          }
          return session
        })
    })
  }

  /**
   * Remote Linux Sandbox Bridge backend (`OA_SANDBOX_BRIDGE_URL` + `OA_SANDBOX_BRIDGE_TOKEN`).
   * Speaks authenticated HTTPS + NDJSON `mcworker-wire` to a remote Linux `oa-worker` host
   * (`src/sandbox/bridge-server.ts` on oa-boat / Fly / Modal / Vercel Sandbox).
   */
  static readonly makeRemote = (config: {
    readonly baseUrl: string
    readonly token: string
    readonly fetchImpl?: typeof fetch | undefined
  }) => {
    const base = config.baseUrl.replace(/\/+$/, "")
    const fetchFn = config.fetchImpl ?? fetch
    // Track distinct attached sessionIds per account (with refcounts) so multiple tabs or
    // SSE reconnects on the same conversation never double-count against SB_MAX_PER_ACCT.
    const activeByAccount = new Map<string, Map<string, number>>()
    const activeGlobalSessions = new Map<string, number>()

    const authHeaders = (accountId?: string | undefined): Record<string, string> => ({
      "content-type": "application/json",
      ...(config.token.length > 0 ? { "x-oa-sandbox-token": config.token } : {}),
      ...(accountId && accountId.trim().length > 0
        ? { "x-oa-account-id": accountId.trim() }
        : {})
    })

    const postJson = (
      path: string,
      body: unknown,
      accountId?: string | undefined
    ): Effect.Effect<void, SandboxBridgeError> =>
      Effect.tryPromise({
        try: async () => {
          const res = await fetchFn(`${base}${path}`, {
            method: "POST",
            headers: authHeaders(accountId),
            body: JSON.stringify(body)
          })
          if (!res.ok) {
            const text = await res.text().catch(() => "")
            throw new SandboxBridgeError(
              text || `Sandbox bridge POST ${path} failed (${res.status})`,
              res.status >= 400 && res.status < 600 ? res.status : 502
            )
          }
        },
        catch: (err) =>
          err instanceof SandboxBridgeError
            ? err
            : new SandboxBridgeError(`Sandbox bridge request failed: ${String(err)}`, 502)
      })

    const directCommands: DirectRemoteCommands = {
      sendTask: (sessionId, req) =>
        postJson(
          `/sessions/${encodeURIComponent(sessionId)}/turn`,
          {
            task: req.task,
            ...(req.attachments && req.attachments.length > 0
              ? { attachments: req.attachments }
              : {}),
            cwd: req.cwd,
            gated: req.gated ?? false,
            model: req.model,
            effort: req.effort,
            mode: req.mode ?? "auto",
            accountId: req.accountId,
            ...(req.projectId !== undefined ? { projectId: req.projectId } : {}),
            turnId: req.turnId,
            callbackUrl: req.callbackUrl,
            repo: req.repo,
            ref: req.ref,
            repos: req.repos,
            setupCommand: req.setupCommand,
            gitAuth: req.gitAuth,
            recall: req.recall,
            ...(req.forceRecall === true ? { forceRecall: true } : {}),
            ...(req.pinned !== undefined ? { pinned: req.pinned } : {}),
            resume: req.resume,
            workspaceCheckpoint: req.workspaceCheckpoint,
            workspaceCheckpointStorageId: req.workspaceCheckpointStorageId,
            ...(req.sideEffectLedger && req.sideEffectLedger.length > 0
              ? { sideEffectLedger: req.sideEffectLedger }
              : {}),
            bootSandbox: req.bootSandbox,
            loadDesktopHosts: req.loadDesktopHosts,
            executionRoute: req.executionRoute,
            targetHostId: req.targetHostId,
            targetHostLabel: req.targetHostLabel,
            ...(req.branchName !== undefined ? { branchName: req.branchName } : {}),
            ...(req.memoryDoc !== undefined ? { memoryDoc: req.memoryDoc } : {}),
            ...(req.libraryFiles && req.libraryFiles.length > 0
              ? { libraryFiles: req.libraryFiles }
              : {}),
            ...(req.providerAccountId !== undefined
              ? { providerAccountId: req.providerAccountId }
              : {}),
            ...(req.harness !== undefined ? { harness: req.harness } : {}),
            ...(req.providerExecution !== undefined
              ? { providerExecution: req.providerExecution }
              : {})
          },
          req.accountId
        ),
      sendAnswer: (sessionId, req) =>
        postJson(`/sessions/${encodeURIComponent(sessionId)}/approve`, req),
      sendSteer: (sessionId, req) =>
        postJson(`/sessions/${encodeURIComponent(sessionId)}/steer`, req),
      sendStop: (sessionId, req) =>
        postJson(`/sessions/${encodeURIComponent(sessionId)}/stop`, req ?? {})
    }

    const fetchWorkspaceJson = <T>(
      urlPath: string,
      timeoutMs: number,
      init?: { readonly method?: "GET" | "PUT" | "POST"; readonly body?: unknown }
    ): Effect.Effect<T, WorkspaceError> =>
      Effect.tryPromise({
        try: async () => {
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), timeoutMs)
          try {
            const headers: Record<string, string> = {
              accept: "application/json",
              ...(init?.body !== undefined ? { "content-type": "application/json" } : {}),
              ...(config.token.length > 0 ? { "x-oa-sandbox-token": config.token } : {})
            }
            const res = await fetchFn(`${base}${urlPath}`, {
              method: init?.method ?? "GET",
              headers,
              ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
              signal: controller.signal
            })
            if (!res.ok) {
              const rawText = await res.text().catch(() => "")
              let message = `Sandbox workspace request failed (${res.status})`
              let code: WorkspaceError["code"] | undefined = undefined
              if (rawText.trim().length > 0) {
                try {
                  const parsed = JSON.parse(rawText) as { error?: unknown; code?: unknown }
                  if (typeof parsed.error === "string" && parsed.error.trim().length > 0) {
                    message = parsed.error.trim()
                  }
                  if (isWorkspaceErrorCode(parsed.code)) {
                    code = parsed.code
                  }
                } catch {
                  message = rawText.slice(0, 240)
                }
              }
              const status =
                res.status === 400 ||
                res.status === 403 ||
                res.status === 404 ||
                res.status === 409 ||
                res.status === 413 ||
                res.status === 415 ||
                res.status === 503 ||
                res.status === 504
                  ? res.status
                  : res.status >= 500
                    ? 503
                    : res.status
              const resolvedCode =
                code ?? (status >= 500 ? "sandbox_unavailable" : undefined)
              throw new WorkspaceError(message, status, resolvedCode)
            }
            return (await res.json()) as T
          } finally {
            clearTimeout(timer)
          }
        },
        catch: (err) => {
          if (err instanceof WorkspaceError) return err
          const isAbort =
            err instanceof Error && (err.name === "AbortError" || err.message.includes("aborted"))
          return new WorkspaceError(
            isAbort
              ? "Cloud sandbox workspace request timed out."
              : `Cloud sandbox bridge unreachable: ${err instanceof Error ? err.message : String(err)}`,
            isAbort ? 504 : 503,
            "sandbox_unavailable"
          )
        }
      })

    const runRemoteGitAction = (
      sessionId: string,
      req: WorkspaceGitActionRequest,
      opts?: { readonly onOutputLine?: ((line: WorkspaceGitHookLine) => void) | undefined }
    ): Effect.Effect<WorkspaceGitActionResult, WorkspaceError> => {
      const urlPath = `/sessions/${encodeURIComponent(sessionId)}/workspace/git/action`
      if (!opts?.onOutputLine) {
        return fetchWorkspaceJson<WorkspaceGitActionResult>(urlPath, 60_000, {
          method: "POST",
          body: req
        })
      }
      return Effect.tryPromise({
        try: async () => {
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), 65_000)
          try {
            const res = await fetchFn(`${base}${urlPath}`, {
              method: "POST",
              headers: {
                accept: "text/event-stream, application/json",
                "content-type": "application/json",
                ...(config.token.length > 0 ? { "x-oa-sandbox-token": config.token } : {})
              },
              body: JSON.stringify(req),
              signal: controller.signal
            })
            const ct = res.headers.get("content-type") ?? ""
            if (!res.ok) {
              const rawText = await res.text().catch(() => "")
              let message = `Sandbox git action failed (${res.status})`
              let code: WorkspaceError["code"] | undefined = undefined
              try {
                const parsed = JSON.parse(rawText) as { error?: unknown; code?: unknown }
                if (typeof parsed.error === "string" && parsed.error.trim().length > 0) message = parsed.error.trim()
                if (isWorkspaceErrorCode(parsed.code)) code = parsed.code
              } catch { /* ignore */ }
              throw new WorkspaceError(message, res.status, code)
            }
            if (!ct.includes("text/event-stream") || !res.body) {
              const result = (await res.json()) as WorkspaceGitActionResult
              for (const line of result.outputLines ?? []) opts.onOutputLine?.(line)
              return result
            }
            const reader = res.body.getReader()
            const decoder = new TextDecoder()
            let buf = ""
            let finalResult: WorkspaceGitActionResult | null = null
            const collected: Array<WorkspaceGitHookLine> = []
            while (true) {
              const { value, done } = await reader.read()
              if (done) break
              buf += decoder.decode(value, { stream: true })
              const frames = buf.split("\n\n")
              buf = frames.pop() ?? ""
              for (const frame of frames) {
                let eventType = "message"
                let dataStr = ""
                for (const line of frame.split("\n")) {
                  if (line.startsWith("event:")) eventType = line.slice(6).trim()
                  else if (line.startsWith("data:")) dataStr += line.slice(5).trim()
                }
                if (!dataStr) continue
                try {
                  const payload = JSON.parse(dataStr)
                  if (eventType === "line") {
                    const hookLine = payload as WorkspaceGitHookLine
                    collected.push(hookLine)
                    opts.onOutputLine?.(hookLine)
                  } else if (eventType === "result") {
                    finalResult = payload as WorkspaceGitActionResult
                  }
                } catch { /* ignore malformed SSE frame */ }
              }
            }
            if (finalResult) return finalResult
            return {
              ok: false,
              action: req.action,
              outputLines: collected,
              error: "Sandbox git action stream ended unexpectedly",
              code: "upstream_error" as const
            }
          } finally {
            clearTimeout(timer)
          }
        },
        catch: (err) => {
          if (err instanceof WorkspaceError) return err
          return new WorkspaceError(
            `Cloud sandbox git action failed: ${err instanceof Error ? err.message : String(err)}`,
            503,
            "sandbox_unavailable"
          )
        }
      })
    }

    const buildDiffQueryPath = (sessionId: string, opts?: WorkspaceDiffQueryOptionsCore): string => {
      const qs = new URLSearchParams()
      if (opts?.source && opts.source !== "uncommitted") qs.set("source", opts.source)
      if (opts?.baseRef) qs.set("baseRef", opts.baseRef)
      if (opts?.commitSha) qs.set("commitSha", opts.commitSha)
      if (opts?.fromRef) qs.set("fromRef", opts.fromRef)
      if (opts?.toRef) qs.set("toRef", opts.toRef)
      if (opts?.turnId) qs.set("turnId", opts.turnId)
      if (opts?.ignoreWhitespace) qs.set("ignoreWhitespace", "1")
      if (opts?.repoDir) qs.set("repoDir", opts.repoDir)
      const q = qs.toString()
      return `/sessions/${encodeURIComponent(sessionId)}/workspace/diff${q ? `?${q}` : ""}`
    }

    const workspaceClient: RemoteWorkspaceClient = {
      listTree: (sessionId, dir = "") =>
        fetchWorkspaceJson<WorkspaceTreeResponse>(
          `/sessions/${encodeURIComponent(sessionId)}/workspace/tree?dir=${encodeURIComponent(dir)}`,
          15_000
        ),
      readFile: (sessionId, relPath) =>
        fetchWorkspaceJson<WorkspaceFileResponse>(
          `/sessions/${encodeURIComponent(sessionId)}/workspace/file?path=${encodeURIComponent(relPath)}`,
          15_000
        ),
      writeFile: (sessionId, relPath, content) =>
        fetchWorkspaceJson<WorkspaceWriteFileResponse>(
          `/sessions/${encodeURIComponent(sessionId)}/workspace/file`,
          15_000,
          { method: "PUT", body: { path: relPath, content } }
        ),
      getDiff: (sessionId, opts) =>
        fetchWorkspaceJson<WorkspaceDiffResponse>(buildDiffQueryPath(sessionId, opts), 20_000),
      getGitStatus: (sessionId, opts) => {
        const qs = opts?.repoDir ? `?repoDir=${encodeURIComponent(opts.repoDir)}` : ""
        return fetchWorkspaceJson<WorkspaceGitStatus>(
          `/sessions/${encodeURIComponent(sessionId)}/workspace/git/status${qs}`,
          15_000
        )
      },
      runGitAction: (sessionId, req, opts) => runRemoteGitAction(sessionId, req, opts),
      generateGitText: (sessionId, opts) =>
        fetchWorkspaceJson<WorkspaceGenerateGitTextResult>(
          `/sessions/${encodeURIComponent(sessionId)}/workspace/git/generate-text`,
          15_000,
          { method: "POST", body: opts ?? {} }
        ),
      captureCheckpoint: (sessionId, opts) =>
        fetchWorkspaceJson<WorkspaceCheckpointCaptureResultCore>(
          `/sessions/${encodeURIComponent(sessionId)}/workspace/checkpoints/capture`,
          20_000,
          { method: "POST", body: opts }
        ),
      listCheckpoints: (sessionId) =>
        fetchWorkspaceJson<{ readonly checkpoints: ReadonlyArray<WorkspaceTurnCheckpointSummary> }>(
          `/sessions/${encodeURIComponent(sessionId)}/workspace/checkpoints`,
          15_000
        ).pipe(Effect.map((r) => r.checkpoints ?? [])),
      restoreCheckpoint: (sessionId, opts) =>
        fetchWorkspaceJson<WorkspaceCheckpointRestoreResultCore>(
          `/sessions/${encodeURIComponent(sessionId)}/workspace/checkpoints/restore`,
          20_000,
          { method: "POST", body: opts }
        )
    }

    const fetchPtyJson = <T>(
      method: "GET" | "POST" | "DELETE",
      urlPath: string,
      body: unknown,
      timeoutMs: number
    ): Effect.Effect<T, TerminalError> =>
      Effect.tryPromise({
        try: async () => {
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), timeoutMs)
          try {
            const headers: Record<string, string> = {
              accept: "application/json",
              ...(body !== undefined ? { "content-type": "application/json" } : {}),
              ...(config.token.length > 0 ? { "x-oa-sandbox-token": config.token } : {})
            }
            const res = await fetchFn(`${base}${urlPath}`, {
              method,
              headers,
              ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
              signal: controller.signal
            })
            if (!res.ok) {
              const rawText = await res.text().catch(() => "")
              let message = `Sandbox PTY request failed (${res.status})`
              let code: TerminalError["code"] | undefined = undefined
              if (rawText.trim().length > 0) {
                try {
                  const parsed = JSON.parse(rawText) as { error?: unknown; code?: unknown }
                  if (typeof parsed.error === "string" && parsed.error.trim().length > 0) {
                    message = parsed.error.trim()
                  }
                  if (isPtyErrorCode(parsed.code)) {
                    code = parsed.code
                  }
                } catch {
                  message = rawText.slice(0, 240)
                }
              }
              const status =
                res.status >= 400 && res.status < 600
                  ? res.status >= 500 && res.status !== 503 && res.status !== 504
                    ? 503
                    : res.status
                  : 503
              throw new TerminalError(
                message,
                status,
                code ?? (status >= 500 ? "sandbox_unavailable" : "invalid_request")
              )
            }
            return (await res.json()) as T
          } finally {
            clearTimeout(timer)
          }
        },
        catch: (err) => {
          if (err instanceof TerminalError) return err
          const isAbort =
            err instanceof Error && (err.name === "AbortError" || err.message.includes("aborted"))
          return new TerminalError(
            isAbort
              ? "Cloud sandbox terminal request timed out."
              : `Cloud sandbox bridge unreachable: ${err instanceof Error ? err.message : String(err)}`,
            isAbort ? 504 : 503,
            "sandbox_unavailable"
          )
        }
      })

    const fetchPreviewJson = <T>(
      pathname: string,
      opts?: { readonly method?: "GET" | "POST" | "DELETE"; readonly body?: unknown; readonly timeoutMs?: number }
    ): Effect.Effect<T, PreviewError> =>
      Effect.tryPromise({
        try: async () => {
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), opts?.timeoutMs ?? 20_000)
          try {
            const method = opts?.method ?? "GET"
            const res = await fetchFn(`${base}${pathname}`, {
              method,
              headers: authHeaders(),
              ...(opts?.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
              signal: controller.signal
            })
            const rawText = await res.text().catch(() => "")
            let parsed: Record<string, unknown> = {}
            if (rawText.trim().length > 0) {
              try {
                parsed = JSON.parse(rawText) as Record<string, unknown>
              } catch {
                // keep empty
              }
            }
            if (!res.ok) {
              const code = isPreviewErrorCode(parsed["code"])
                ? parsed["code"]
                : res.status >= 500
                  ? "sandbox_unavailable"
                  : "upstream_error"
              const msg =
                typeof parsed["error"] === "string" && parsed["error"].trim().length > 0
                  ? parsed["error"].trim()
                  : `Sandbox preview request failed (HTTP ${res.status})`
              throw new PreviewError(msg, res.status, code)
            }
            return parsed as T
          } finally {
            clearTimeout(timer)
          }
        },
        catch: (err) => {
          if (err instanceof PreviewError) return err
          return new PreviewError(
            `Cloud sandbox preview unreachable: ${err instanceof Error ? err.message : String(err)}`,
            503,
            "sandbox_unavailable"
          )
        }
      })

    const ptyClient: RemotePtyClient = {
      listTerminals: (sessionId) =>
        fetchPtyJson<PtyTerminalListResponse>(
          "GET",
          `/sessions/${encodeURIComponent(sessionId)}/pty`,
          undefined,
          15_000
        ),
      createTerminal: (sessionId, opts) =>
        fetchPtyJson<{ readonly terminal: PtyTerminalInfo }>(
          "POST",
          `/sessions/${encodeURIComponent(sessionId)}/pty`,
          opts ?? {},
          20_000
        ).pipe(Effect.map((r) => r.terminal)),
      writeInput: (sessionId, terminalId, data, encoding = "utf8") =>
        fetchPtyJson<{ readonly terminal: PtyTerminalInfo }>(
          "POST",
          `/sessions/${encodeURIComponent(sessionId)}/pty/${encodeURIComponent(terminalId)}/input`,
          { data, encoding },
          10_000
        ).pipe(Effect.map((r) => r.terminal)),
      resizeTerminal: (sessionId, terminalId, cols, rows) =>
        fetchPtyJson<{ readonly terminal: PtyTerminalInfo }>(
          "POST",
          `/sessions/${encodeURIComponent(sessionId)}/pty/${encodeURIComponent(terminalId)}/resize`,
          { cols, rows },
          10_000
        ).pipe(Effect.map((r) => r.terminal)),
      clearTerminal: (sessionId, terminalId) =>
        fetchPtyJson<{ readonly terminal: PtyTerminalInfo }>(
          "POST",
          `/sessions/${encodeURIComponent(sessionId)}/pty/${encodeURIComponent(terminalId)}/clear`,
          {},
          10_000
        ).pipe(Effect.map((r) => r.terminal)),
      closeTerminal: (sessionId, terminalId) =>
        fetchPtyJson<{ readonly closed: boolean }>(
          "DELETE",
          `/sessions/${encodeURIComponent(sessionId)}/pty/${encodeURIComponent(terminalId)}`,
          undefined,
          10_000
        ),
      pollEvents: (sessionId, terminalId, opts) => {
        const qs = new URLSearchParams()
        if (opts?.afterSeq !== undefined) qs.set("afterSeq", String(opts.afterSeq))
        if (opts?.waitMs !== undefined) qs.set("waitMs", String(opts.waitMs))
        const suffix = qs.toString()
        return fetchPtyJson<PtyPollResponse>(
          "GET",
          `/sessions/${encodeURIComponent(sessionId)}/pty/${encodeURIComponent(terminalId)}/poll${suffix ? `?${suffix}` : ""}`,
          undefined,
          Math.max(15_000, (opts?.waitMs ?? 0) + 5_000)
        )
      },
      openStream: (sessionId, terminalId, opts) =>
        Effect.tryPromise({
          try: async () => {
            const qs = opts?.afterSeq !== undefined && opts.afterSeq > 0
              ? `?afterSeq=${Math.floor(opts.afterSeq)}`
              : ""
            const res = await fetchFn(
              `${base}/sessions/${encodeURIComponent(sessionId)}/pty/${encodeURIComponent(terminalId)}/stream${qs}`,
              {
                method: "GET",
                headers: {
                  accept: "text/event-stream",
                  ...(config.token.length > 0 ? { "x-oa-sandbox-token": config.token } : {})
                },
                ...(opts?.signal ? { signal: opts.signal } : {})
              }
            )
            if (!res.ok) {
              const rawText = await res.text().catch(() => "")
              let message = `Sandbox PTY stream failed (${res.status})`
              let code: TerminalError["code"] = res.status === 404 ? "terminal_not_found" : "sandbox_unavailable"
              try {
                const parsed = JSON.parse(rawText) as { error?: unknown; code?: unknown }
                if (typeof parsed.error === "string" && parsed.error.length > 0) message = parsed.error
                if (isPtyErrorCode(parsed.code)) code = parsed.code
              } catch {
                if (rawText.trim().length > 0) message = rawText.slice(0, 240)
              }
              throw new TerminalError(message, res.status, code)
            }
            return res
          },
          catch: (err) =>
            err instanceof TerminalError
              ? err
              : new TerminalError(
                  `Cannot open cloud sandbox PTY stream: ${err instanceof Error ? err.message : String(err)}`,
                  503,
                  "sandbox_unavailable"
                )
        })
    }

    const previewClient: RemotePreviewClient = {
      discoverServers: (sessionId) =>
        fetchPreviewJson<{ readonly servers: ReadonlyArray<DiscoveredPreviewServer> }>(
          `/sessions/${encodeURIComponent(sessionId)}/preview/servers`
        ).pipe(Effect.map((r) => r.servers ?? [])),
      openSession: (sessionId, input) =>
        fetchPreviewJson<{ readonly session: PreviewSessionSnapshot }>(
          `/sessions/${encodeURIComponent(sessionId)}/preview/sessions`,
          { method: "POST", body: input }
        ).pipe(Effect.map((r) => r.session)),
      listSessions: (sessionId) =>
        fetchPreviewJson<{ readonly sessions: ReadonlyArray<PreviewSessionSnapshot> }>(
          `/sessions/${encodeURIComponent(sessionId)}/preview/sessions`
        ).pipe(Effect.map((r) => r.sessions ?? [])),
      getSession: (sessionId, previewId) =>
        fetchPreviewJson<{ readonly session: PreviewSessionSnapshot }>(
          `/sessions/${encodeURIComponent(sessionId)}/preview/sessions/${encodeURIComponent(previewId)}`
        ).pipe(
          Effect.map((r) => r.session ?? null),
          Effect.catch((err) => (err.status === 404 ? Effect.succeed(null) : Effect.fail(err)))
        ),
      performAction: (sessionId, previewId, action) =>
        fetchPreviewJson<PreviewActionResult>(
          `/sessions/${encodeURIComponent(sessionId)}/preview/sessions/${encodeURIComponent(previewId)}/action`,
          { method: "POST", body: action }
        ),
      closeSession: (sessionId, previewId) =>
        fetchPreviewJson<{ readonly closed?: boolean }>(
          `/sessions/${encodeURIComponent(sessionId)}/preview/sessions/${encodeURIComponent(previewId)}`,
          { method: "DELETE" }
        ).pipe(
          Effect.map((r) => r.closed === true),
          Effect.catch((err) => (err.status === 404 ? Effect.succeed(false) : Effect.fail(err)))
        ),
      renderHtml: (sessionId, input) =>
        fetchPreviewJson<{ readonly artifact: HtmlRenderArtifact }>(
          `/sessions/${encodeURIComponent(sessionId)}/preview/html-render`,
          { method: "POST", body: input, timeoutMs: 25_000 }
        ).pipe(Effect.map((r) => r.artifact))
    }

    const postHandoffJson = <T>(
      urlPath: string,
      body: unknown,
      timeoutMs = 30_000
    ): Effect.Effect<T, SandboxBridgeError> =>
      Effect.tryPromise({
        try: async () => {
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), timeoutMs)
          try {
            const res = await fetchFn(`${base}${urlPath}`, {
              method: "POST",
              headers: authHeaders(),
              body: JSON.stringify(body),
              signal: controller.signal
            })
            if (!res.ok) {
              const rawText = await res.text().catch(() => "")
              let message = `Sandbox handoff request failed (${res.status})`
              if (rawText.trim().length > 0) {
                try {
                  const parsed = JSON.parse(rawText) as { error?: unknown }
                  if (typeof parsed.error === "string" && parsed.error.trim().length > 0) {
                    message = parsed.error.trim()
                  }
                } catch {
                  message = rawText.slice(0, 240)
                }
              }
              throw new SandboxBridgeError(
                message,
                res.status >= 400 && res.status < 600 ? res.status : 502
              )
            }
            return (await res.json()) as T
          } finally {
            clearTimeout(timer)
          }
        },
        catch: (err) =>
          err instanceof SandboxBridgeError
            ? err
            : new SandboxBridgeError(
                `Sandbox handoff request failed: ${err instanceof Error ? err.message : String(err)}`,
                502
              )
      })

    const handoffClient: RemoteHandoffClient = {
      captureSnapshot: (sessionId, opts) =>
        postHandoffJson<{ readonly ok: true; readonly snapshot: GitHandoffSnapshot }>(
          `/sessions/${encodeURIComponent(sessionId)}/handoff/snapshot`,
          {
            ...(opts?.branchName !== undefined ? { branchName: opts.branchName } : {}),
            ...(opts?.pushBranch !== undefined ? { pushBranch: opts.pushBranch } : {})
          },
          30_000
        ).pipe(Effect.map((r) => r.snapshot)),
      applySnapshot: (sessionId, snapshot, opts) =>
        postHandoffJson<{ readonly ok: true; readonly result: GitHandoffApplyResult }>(
          `/sessions/${encodeURIComponent(sessionId)}/handoff/apply`,
          {
            snapshot,
            ...(opts?.branchName !== undefined ? { branchName: opts.branchName } : {})
          },
          30_000
        ).pipe(Effect.map((r) => r.result))
    }

    return WorkerBackend.of({
      mode: "remote_sandbox",
      direct: directCommands,
      workspace: workspaceClient,
      pty: ptyClient,
      preview: previewClient,
      handoff: handoffClient,
      health: () =>
        Effect.tryPromise({
          try: async () => {
            const controller = new AbortController()
            const timer = setTimeout(() => controller.abort(), 5000)
            try {
              const res = await fetchFn(`${base}/health`, {
                headers: authHeaders(),
                signal: controller.signal
              })
              if (!res.ok) {
                return {
                  mode: "remote_sandbox" as const,
                  controlPlaneOk: true,
                  worker: {
                    binary: base,
                    source: "remote_sandbox",
                    ready: false,
                    label: `Sandbox bridge returned HTTP ${res.status}`
                  }
                }
              }
              const data = (await res.json()) as Record<string, unknown>
              const rawCached = Array.isArray(data["cachedRepos"])
                ? data["cachedRepos"].filter((x): x is string => typeof x === "string")
                : []
              return {
                mode: "remote_sandbox" as const,
                controlPlaneOk: true,
                cachedRepos: rawCached,
                worker: {
                  binary: base,
                  source: "remote_sandbox",
                  ready: data["ok"] === true,
                  label: typeof data["label"] === "string" ? data["label"] : "Remote Linux sandbox"
                }
              }
            } finally {
              clearTimeout(timer)
            }
          },
          catch: () => new SandboxBridgeError("unreachable", 503)
        }).pipe(
          Effect.catch(() =>
            Effect.succeed({
              mode: "remote_sandbox" as const,
              controlPlaneOk: true,
              worker: {
                binary: base,
                source: "remote_sandbox",
                ready: false,
                label: `Cannot reach sandbox bridge at ${base}`
              }
            })
          )
        ),

      attach: (opts) =>
        Effect.acquireRelease(
          Effect.gen(function*() {
            if (opts.repo && opts.repo.length > 0 && !isRepoSlugValid(opts.repo)) {
              return yield* Effect.fail(
                new SandboxBridgeError(`Invalid GitHub repo slug: ${opts.repo}`, 400)
              )
            }
            if (opts.ref && opts.ref.length > 0 && !isGitRefValid(opts.ref)) {
              return yield* Effect.fail(
                new SandboxBridgeError(`Invalid git ref: ${opts.ref}`, 400)
              )
            }
            const globalKey = `${opts.accountId}:${opts.sessionId}`
            let trackedSlot = false
            if (!opts.readOnlyViewer) {
              const acctSessions = activeByAccount.get(opts.accountId)
              const alreadyAttachedThisSession = acctSessions?.has(opts.sessionId) ?? false
              const acctUp = acctSessions
                ? alreadyAttachedThisSession
                  ? Math.max(0, acctSessions.size - 1)
                  : acctSessions.size
                : 0
              const globalUp = activeGlobalSessions.has(globalKey)
                ? Math.max(0, activeGlobalSessions.size - 1)
                : activeGlobalSessions.size
              const admission = admitSandboxTurn({
                kind: opts.accountKind,
                acctUp,
                globalUp,
                canStart: true,
                size: opts.size ?? "default",
                ttlSeconds: opts.ttlSeconds ?? 0,
                spentMc: 0,
                committedMc: 0
              })
              if (admission.code !== "ok") {
                return yield* Effect.fail(
                  new SandboxBridgeError(
                    admission.reason,
                    admission.code === "unauth" ? 401 : admission.code === "invalid_size" ? 400 : 429
                  )
                )
              }

              const acctMap = acctSessions ?? new Map<string, number>()
              acctMap.set(opts.sessionId, (acctMap.get(opts.sessionId) ?? 0) + 1)
              activeByAccount.set(opts.accountId, acctMap)
              activeGlobalSessions.set(globalKey, (activeGlobalSessions.get(globalKey) ?? 0) + 1)
              trackedSlot = true
            }

            const controller = new AbortController()
            const sid = encodeURIComponent(opts.sessionId)

            let released = false
            const releaseCounters = () => {
              if (released || !trackedSlot) return
              released = true
              const map = activeByAccount.get(opts.accountId)
              if (map) {
                const prev = map.get(opts.sessionId) ?? 1
                if (prev <= 1) map.delete(opts.sessionId)
                else map.set(opts.sessionId, prev - 1)
                if (map.size === 0) activeByAccount.delete(opts.accountId)
              }
              const gPrev = activeGlobalSessions.get(globalKey) ?? 1
              if (gPrev <= 1) activeGlobalSessions.delete(globalKey)
              else activeGlobalSessions.set(globalKey, gPrev - 1)
            }

            const streamQuery =
              opts.afterDbEventId !== undefined && opts.afterDbEventId >= 0
                ? `?after_db_event_id=${opts.afterDbEventId}`
                : ""

            // Wait for the remote NDJSON stream to open before returning so immediate turns never race ahead.
            const streamRes = yield* Effect.tryPromise({
              try: () =>
                fetchFn(`${base}/sessions/${sid}/stream${streamQuery}`, {
                  method: "GET",
                  headers: {
                    accept: "application/x-ndjson",
                    ...(config.token.length > 0 ? { "x-oa-sandbox-token": config.token } : {}),
                    "x-oa-account-id": opts.accountId,
                    ...(opts.callbackUrl ? { "x-oa-callback-url": opts.callbackUrl } : {})
                  },
                  signal: controller.signal
                }),
              catch: (err) =>
                new SandboxBridgeError(
                  `Cannot connect to sandbox stream: ${err instanceof Error ? err.message : String(err)}`,
                  502
                )
            }).pipe(Effect.tapError(() => Effect.sync(releaseCounters)))

            if (!streamRes.ok || !streamRes.body) {
              releaseCounters()
              return yield* Effect.fail(
                new SandboxBridgeError(`Sandbox stream returned HTTP ${streamRes.status}`, 502)
              )
            }

            const bridgePersists = streamRes.headers.get("x-oa-bridge-persists") === "1"
            const persistEvents = !bridgePersists && streamRes.headers.get("x-oa-persist") !== "0"
            const runningHeader = streamRes.headers.get("x-oa-worker-running")
            const hasReplay = streamRes.headers.get("x-oa-has-replay") === "1"
            const workerRunning =
              runningHeader === "1" || hasReplay
                ? true
                : runningHeader === "0"
                  ? false
                  : undefined
            const bodyStream = streamRes.body
            let readerRef: ReadableStreamDefaultReader<Uint8Array> | null = null
            const closeUpstream = () => {
              controller.abort()
              const r = readerRef
              readerRef = null
              if (r) {
                void r.cancel().catch(() => undefined)
              }
              releaseCounters()
            }
            const pump = async () => {
              const reader = bodyStream.getReader()
              readerRef = reader
              let rolloverReason = ""
              try {
                const decoder = new TextDecoder()
                let buf = ""
                while (!controller.signal.aborted) {
                  const { done, value } = await reader.read()
                  if (done) break
                  buf += decoder.decode(value, { stream: true })
                  let nl = buf.indexOf("\n")
                  while (nl !== -1) {
                    const line = buf.slice(0, nl)
                    buf = buf.slice(nl + 1)
                    const ev = parseWorkerLine(line)
                    if (ev !== null) {
                      if (ev.kind === "stream_rollover") {
                        rolloverReason = ev.reason || "stream_rollover"
                      }
                      opts.onEvent(ev)
                    }
                    nl = buf.indexOf("\n")
                  }
                }
                if (!controller.signal.aborted) {
                  releaseCounters()
                  opts.onExit(0, null, rolloverReason)
                }
              } catch (err) {
                if (!controller.signal.aborted) {
                  releaseCounters()
                  opts.onExit(1, null, err instanceof Error ? err.message : String(err))
                }
              } finally {
                if (readerRef === reader) readerRef = null
                await reader.cancel().catch(() => undefined)
              }
            }

            void pump()

            const session: AttachedWorkerSession = {
              mode: "remote_sandbox",
              pid: null,
              sandboxId: `sbx_${opts.sessionId}`,
              persistEvents,
              bridgePersists,
              workerRunning,
              detach: () => Effect.sync(closeUpstream),
              sendTask: (req) =>
                directCommands.sendTask(opts.sessionId, {
                  ...req,
                  accountId: req.accountId ?? opts.accountId
                }),
              sendAnswer: (req) =>
                postJson(`/sessions/${sid}/approve`, req, opts.accountId),
              sendSteer: (req) =>
                postJson(`/sessions/${sid}/steer`, req, opts.accountId),
              sendStop: (req) =>
                postJson(`/sessions/${sid}/stop`, req ?? {}, opts.accountId)
            }

            return { closeUpstream, session }
          }),
          ({ closeUpstream }) => Effect.sync(closeUpstream)
        ).pipe(Effect.map(({ session }) => session))
    })
  }

  /**
   * Clean unattached cloud control-plane mode (e.g. Vercel deployment before
   * `OA_SANDBOX_BRIDGE_URL` is configured). Conversations and SSE streams work cleanly
   * without failing on missing local macOS binaries.
   */
  static readonly makeUnattached = (hint?: string) => {
    const label =
      hint ??
      "Cloud control plane online · connect OA_SANDBOX_BRIDGE_URL for remote Linux sandboxes (or run pnpm dev locally with oa-worker)"
    return WorkerBackend.of({
      mode: "unattached",
      health: () =>
        Effect.succeed({
          mode: "unattached" as const,
          controlPlaneOk: true,
          worker: {
            binary: "unattached",
            source: "cloud_control_plane",
            ready: false,
            label
          }
        }),
      attach: () =>
        Effect.succeed<AttachedWorkerSession>({
          mode: "unattached",
          pid: null,
          sandboxId: null,
          sendTask: () =>
            Effect.fail(
              new SandboxBridgeError(
                "No sandbox worker attached. Configure OA_SANDBOX_BRIDGE_URL + OA_SANDBOX_BRIDGE_TOKEN in Vercel env vars, or run locally with pnpm dev.",
                503
              )
            ),
          sendAnswer: () =>
            Effect.fail(new SandboxBridgeError("No sandbox worker attached.", 503)),
          sendSteer: () =>
            Effect.fail(new SandboxBridgeError("No sandbox worker attached.", 503)),
          sendStop: () =>
            Effect.fail(new SandboxBridgeError("No sandbox worker attached.", 503))
        })
    })
  }

  static readonly layerFromEnv = Layer.sync(WorkerBackend, () => {
    const bridgeUrl = (process.env["OA_SANDBOX_BRIDGE_URL"] ?? "").trim()
    if (bridgeUrl.length > 0) {
      return WorkerBackend.makeRemote({
        baseUrl: bridgeUrl,
        token: (process.env["OA_SANDBOX_BRIDGE_TOKEN"] ?? "").trim()
      })
    }

    if (process.env["OA_LEGACY_OA_WORKER"] === "1") {
      const localBin = resolveWorkerBin()
      try {
        accessSync(localBin, fsConstants.X_OK)
        return WorkerBackend.makeLocal(localBin)
      } catch {
        return WorkerBackend.makeUnattached()
      }
    }

    // Default to embedded OpenCode v2 Effect SDK backend (no local oa-worker binary required).
    return WorkerBackend.makeLocal(resolveWorkerBin())
  })

  static readonly layerUnattached = (hint?: string) =>
    Layer.succeed(WorkerBackend, WorkerBackend.makeUnattached(hint))
}
