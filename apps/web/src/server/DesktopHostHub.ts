import {
  Broadcast,
  type BroadcastHub,
  type DbApi,
  LiveQueryInvalidator,
  type LiveQueryInvalidatorApi
} from "@openagentsinc/server-core/server"
import {
  DESKTOP_HANDOFF_CAPABILITY,
  encodeDesktopHandoffCommand,
  type DesktopHandoffRequest,
  type DesktopHandoffResponse,
  type GitHandoffApplyResult,
  type GitHandoffSnapshot
} from "@openagentsinc/shared/git-handoff.ts"
import {
  PreviewError,
  type DesktopPreviewRequest,
  type DesktopPreviewResponse
} from "@openagentsinc/shared/preview.ts"
import {
  DESKTOP_WORKSPACE_CAPABILITY,
  DESKTOP_WORKSPACE_CHECKPOINT_CAPABILITY,
  DESKTOP_WORKSPACE_GIT_CAPABILITY,
  DESKTOP_WORKSPACE_WRITE_CAPABILITY,
  encodeDesktopWorkspaceCommand,
  isWorkspaceErrorCode,
  type DesktopWorkspaceRequest,
  type DesktopWorkspaceResponse,
  type WorkspaceCheckpointCaptureResultCore,
  type WorkspaceCheckpointRestoreResultCore,
  type WorkspaceDiffQueryOptionsCore,
  type WorkspaceDiffResponse,
  type WorkspaceFileResponse,
  type WorkspaceGenerateGitTextResult,
  type WorkspaceGitActionRequest,
  type WorkspaceGitActionResult,
  type WorkspaceGitStatus,
  type WorkspaceTreeResponse,
  type WorkspaceTurnCheckpointSummary,
  type WorkspaceWriteFileResponse
} from "@openagentsinc/shared/workspace.ts"
import {
  resolveDesktopHostSelector,
  type DesktopAuditEntry,
  type DesktopConsultReadRequest,
  type DesktopConsultReadResponse,
  type DesktopExecOpKind,
  type DesktopExecOpResult,
  type DesktopExecResult,
  type DesktopGrantRecord,
  type DesktopHostControlAuditEntry,
  type DesktopHostControlCommand,
  type DesktopHostControlRequest,
  type DesktopHostControlResult,
  type DesktopHostControlStatus,
  type DesktopHostPresence,
  type DesktopPendingExec,
  type DesktopPendingExecOp,
  type DesktopRefusalCode,
  type ExecDesktopCommandRequest,
  type HeartbeatDesktopHostRequest,
  type IssueDesktopGrantRequest,
  type KillDesktopExecOpRequest,
  type PollDesktopExecOpRequest,
  type RegisterDesktopHostRequest,
  type RevokeDesktopHostRequest,
  type StartDesktopExecOpRequest,
  type SubmitDesktopExecOpResultRequest,
  type SubmitDesktopExecResultRequest,
  type SubmitDesktopHostControlResultRequest
} from "@openagentsinc/shared/desktop-host.ts"
import { Config, ConfigProvider, Context, Data, Effect, Layer, Option } from "effect"
import type { BlobRegistryApi } from "./db/index.ts"
import { makeDesktopPreviewAndConsultMethods } from "./desktopHostConsultRead.ts"
import {
  createIsolatedMemoryDbBundleEffect,
  D4_MIGRATIONS,
  makeDesktopHostEffuseCore,
  makeLegacyDesktopRpcCore,
  resolveDomainDbFromEnv,
  type CoreDesktopHostHubMethods,
  type LegacyDesktopRpcClient
} from "./domains/d4-d6-fleet-gateway-explorer/index.ts"
import { WorkspaceError } from "./WorkspaceService.ts"

export class DesktopHostError extends Data.TaggedError("DesktopHostError")<{
  readonly code: DesktopRefusalCode
  readonly status: number
  readonly message: string
}> {
  constructor(code: DesktopRefusalCode, message: string, status = 403) {
    super({ code, message, status })
  }
}

export type DesktopExecOpDispatchResponse =
  | {
      readonly queued: true
      readonly ok: true
      readonly requestId: string
      readonly hostId: string
      readonly op: DesktopExecOpKind
    }
  | DesktopExecOpResult

export interface DesktopHostHeartbeatResponse {
  readonly ok: true
  readonly epoch: number
  readonly host: DesktopHostPresence
  readonly control?: DesktopHostControlCommand | undefined
}

export interface DesktopHostPollResponse {
  readonly request: DesktopPendingExec | null
  readonly epoch: number
  readonly execOp?: DesktopPendingExecOp | undefined
  readonly control?: DesktopHostControlCommand | undefined
}

export interface DesktopHostControlDispatchResponse {
  readonly ok: boolean
  readonly commandId: string
  readonly status: DesktopHostControlStatus
  readonly command: DesktopHostControlCommand
  readonly audit: DesktopHostControlAuditEntry
  readonly result?: DesktopHostControlResult | undefined
}

export interface DesktopLocalModelsProxyRequest {
  readonly method: "GET" | "POST"
  readonly path: string
  readonly body?: Record<string, unknown> | undefined
}

export interface DesktopLocalModelsProxyResponse {
  readonly status: number
  readonly body: unknown
}

export const DESKTOP_LOCAL_MODELS_PROXY_PREFIX = "__oa_desktop_local_models_v1__:"

export interface DesktopPairedDaemonTunnelConfig {
  readonly baseUrl: string
  readonly bearerToken?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export const isAdmittedDesktopLocalModelsProxyRoute = (
  method: "GET" | "POST",
  rawPath: string
): boolean => {
  const path = rawPath.trim()
  if (!path.startsWith("/api/") || path.includes("..") || path.includes("?") || path.includes("#")) {
    return false
  }
  if (method === "GET") {
    return (
      path === "/api/setup/status" ||
      path === "/api/local-models/catalog" ||
      path === "/api/local-models/status" ||
      path === "/api/local-models/jobs" ||
      path === "/api/local-models/hardware"
    )
  }
  if (
    path === "/api/local-models/quickstart" ||
    path === "/api/local-models/eject" ||
    path === "/api/local-models/download/pause" ||
    path === "/api/local-models/download/resume"
  ) {
    return true
  }
  return /^\/api\/local-models\/jobs\/[A-Za-z0-9_.:-]{1,128}\/(?:pause|resume)$/u.test(path)
}

export const encodeDesktopLocalModelsProxyCommand = (
  req: DesktopLocalModelsProxyRequest
): string => {
  const b64 = Buffer.from(JSON.stringify(req), "utf8").toString("base64url")
  const nodeScript = [
    `const p=JSON.parse(Buffer.from("${b64}","base64url").toString("utf8"));`,
    'const origin=(process.env.PSIONIC_DAEMON_ORIGIN||("http://127.0.0.1:"+(process.env.PSIONIC_DAEMON_PORT||"4096"))).replace(/\\/+$/,"");',
    'const tok=(process.env.PSIONIC_DAEMON_TOKEN||"").trim();',
    'const h={accept:"application/json"};',
    'if(p.body)h["content-type"]="application/json";',
    'if(tok)h.authorization="Bearer "+tok;',
    'fetch(origin+p.path,{method:p.method,headers:h,body:p.body?JSON.stringify(p.body):undefined,signal:AbortSignal.timeout(12000)})',
    '.then(async r=>{const t=await r.text();let b=t;try{b=JSON.parse(t)}catch{}process.stdout.write(JSON.stringify({status:r.status,body:b}))})',
    '.catch(e=>{process.stdout.write(JSON.stringify({status:502,body:{error:String(e&&e.message||e)}}))})'
  ].join("")
  return `node -e '${nodeScript}' # ${DESKTOP_LOCAL_MODELS_PROXY_PREFIX}${b64}`
}

export const decodeDesktopLocalModelsProxyCommand = (
  command: string
): DesktopLocalModelsProxyRequest | null => {
  const trimmed = command.trim()
  let b64 = ""
  if (trimmed.startsWith(DESKTOP_LOCAL_MODELS_PROXY_PREFIX)) {
    b64 = trimmed.slice(DESKTOP_LOCAL_MODELS_PROXY_PREFIX.length).trim()
  } else {
    const markerIdx = trimmed.lastIndexOf(DESKTOP_LOCAL_MODELS_PROXY_PREFIX)
    if (markerIdx < 0) return null
    b64 = trimmed.slice(markerIdx + DESKTOP_LOCAL_MODELS_PROXY_PREFIX.length).trim()
  }
  if (!b64 || !/^[A-Za-z0-9_-]+$/u.test(b64)) return null
  try {
    const raw = Buffer.from(b64, "base64url").toString("utf8")
    const parsed = JSON.parse(raw) as Partial<DesktopLocalModelsProxyRequest>
    if (
      (parsed.method !== "GET" && parsed.method !== "POST") ||
      typeof parsed.path !== "string"
    ) {
      return null
    }
    return {
      method: parsed.method,
      path: parsed.path,
      ...(typeof parsed.body === "object" && parsed.body !== null && !Array.isArray(parsed.body)
        ? { body: parsed.body as Record<string, unknown> }
        : {})
    }
  } catch {
    return null
  }
}

export const executeDesktopLocalModelsProxyLoopback = async (
  command: string,
  options: {
    readonly daemonOrigin?: string | undefined
    readonly bearerToken?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly timeoutMs?: number | undefined
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
  } = {}
): Promise<DesktopLocalModelsProxyResponse | null> => {
  const decoded = decodeDesktopLocalModelsProxyCommand(command)
  if (!decoded) return null
  if (!isAdmittedDesktopLocalModelsProxyRoute(decoded.method, decoded.path)) {
    return { status: 403, body: { error: "forbidden_local_models_route" } }
  }
  const origin = (
    options.daemonOrigin ??
    options.env?.["PSIONIC_DAEMON_ORIGIN"] ??
    `http://127.0.0.1:${options.env?.["PSIONIC_DAEMON_PORT"] ?? "4096"}`
  ).replace(/\/+$/u, "")
  const doFetch = options.fetchImpl ?? globalThis.fetch
  const headers: Record<string, string> = { accept: "application/json" }
  if (decoded.body !== undefined) headers["content-type"] = "application/json"
  const tok = options.bearerToken?.trim() || options.env?.["PSIONIC_DAEMON_TOKEN"]?.trim()
  if (tok) headers["authorization"] = `Bearer ${tok}`
  try {
    const res = await doFetch(`${origin}${decoded.path}`, {
      method: decoded.method,
      headers,
      ...(decoded.body !== undefined ? { body: JSON.stringify(decoded.body) } : {}),
      signal: AbortSignal.timeout(options.timeoutMs ?? 12_000)
    })
    const text = await res.text()
    let parsedBody: unknown = text
    try {
      parsedBody = JSON.parse(text)
    } catch {
      parsedBody = text
    }
    return { status: res.status, body: parsedBody }
  } catch (err) {
    return {
      status: 502,
      body: { error: err instanceof Error ? err.message : String(err) }
    }
  }
}

export interface DesktopHostHubApi {
  readonly mode: "effuse" | "convex" | "memory"
  readonly registerHost: (
    accountId: string,
    req: RegisterDesktopHostRequest
  ) => Effect.Effect<DesktopHostPresence, DesktopHostError>
  readonly heartbeatHost: (
    accountId: string,
    hostId: string,
    req: HeartbeatDesktopHostRequest
  ) => Effect.Effect<DesktopHostHeartbeatResponse, DesktopHostError>
  readonly issueGrant: (
    accountId: string,
    hostId: string,
    req: IssueDesktopGrantRequest
  ) => Effect.Effect<DesktopGrantRecord, DesktopHostError>
  readonly revokeHost: (
    accountId: string,
    hostId: string,
    req: RevokeDesktopHostRequest
  ) => Effect.Effect<
    { readonly hostId: string; readonly epoch: number; readonly revokedCount: number },
    DesktopHostError
  >
  readonly listHosts: (
    accountId: string
  ) => Effect.Effect<
    {
      readonly hosts: ReadonlyArray<DesktopHostPresence>
      readonly audit: ReadonlyArray<DesktopAuditEntry>
    },
    DesktopHostError
  >
  readonly listAllHostsSnapshot?: () => Effect.Effect<
    ReadonlyArray<{ readonly accountId: string; readonly host: DesktopHostPresence }>,
    DesktopHostError
  >
  readonly pollPendingExec: (
    accountId: string,
    hostId: string,
    opts?: { readonly waitMs?: number | undefined; readonly draining?: boolean | undefined }
  ) => Effect.Effect<DesktopHostPollResponse, DesktopHostError>
  readonly submitExecResult: (
    accountId: string,
    hostId: string,
    requestId: string,
    req: SubmitDesktopExecResultRequest
  ) => Effect.Effect<{ readonly ok: boolean }, DesktopHostError>
  readonly execCommand: (
    accountId: string,
    req: ExecDesktopCommandRequest
  ) => Effect.Effect<DesktopExecResult, DesktopHostError>
  readonly startExecOp: (
    accountId: string,
    hostId: string,
    req: StartDesktopExecOpRequest
  ) => Effect.Effect<DesktopExecOpDispatchResponse, DesktopHostError>
  readonly pollExecOp: (
    accountId: string,
    hostId: string,
    req: PollDesktopExecOpRequest
  ) => Effect.Effect<DesktopExecOpDispatchResponse, DesktopHostError>
  readonly killExecOp: (
    accountId: string,
    hostId: string,
    req: KillDesktopExecOpRequest
  ) => Effect.Effect<DesktopExecOpDispatchResponse, DesktopHostError>
  readonly submitExecOpResult: (
    accountId: string,
    hostId: string,
    requestId: string,
    req: SubmitDesktopExecOpResultRequest
  ) => Effect.Effect<{ readonly ok: true }, DesktopHostError>
  readonly dispatchControlCommand: (
    accountId: string,
    hostId: string,
    actor: string,
    req: DesktopHostControlRequest
  ) => Effect.Effect<DesktopHostControlDispatchResponse, DesktopHostError>
  readonly submitControlResult: (
    accountId: string,
    hostId: string,
    commandId: string,
    req: SubmitDesktopHostControlResultRequest
  ) => Effect.Effect<
    {
      readonly ok: true
      readonly audit: DesktopHostControlAuditEntry
      readonly result: DesktopHostControlResult
    },
    DesktopHostError
  >
  readonly listControlAudit: (
    accountId: string,
    hostId: string,
    opts?: { readonly limit?: number | undefined }
  ) => Effect.Effect<
    { readonly hostId: string; readonly entries: ReadonlyArray<DesktopHostControlAuditEntry> },
    DesktopHostError
  >
  readonly readWorkspaceTree: (
    accountId: string,
    opts: {
      readonly hostId?: string | undefined
      readonly sessionId: string
      readonly dir?: string | undefined
      readonly cwd?: string | undefined
      readonly timeoutMs?: number | undefined
    }
  ) => Effect.Effect<WorkspaceTreeResponse, WorkspaceError>
  readonly readWorkspaceFile: (
    accountId: string,
    opts: {
      readonly hostId?: string | undefined
      readonly sessionId: string
      readonly path: string
      readonly cwd?: string | undefined
      readonly timeoutMs?: number | undefined
    }
  ) => Effect.Effect<WorkspaceFileResponse, WorkspaceError>
  readonly writeWorkspaceFile: (
    accountId: string,
    opts: {
      readonly hostId?: string | undefined
      readonly sessionId: string
      readonly path: string
      readonly content: string
      readonly cwd?: string | undefined
      readonly timeoutMs?: number | undefined
    }
  ) => Effect.Effect<WorkspaceWriteFileResponse, WorkspaceError>
  readonly readWorkspaceDiff: (
    accountId: string,
    opts: {
      readonly hostId?: string | undefined
      readonly sessionId: string
      readonly cwd?: string | undefined
      readonly timeoutMs?: number | undefined
    } & WorkspaceDiffQueryOptionsCore
  ) => Effect.Effect<WorkspaceDiffResponse, WorkspaceError>
  readonly readWorkspaceGitStatus: (
    accountId: string,
    opts: {
      readonly hostId?: string | undefined
      readonly sessionId: string
      readonly repoDir?: string | undefined
      readonly cwd?: string | undefined
      readonly timeoutMs?: number | undefined
    }
  ) => Effect.Effect<WorkspaceGitStatus, WorkspaceError>
  readonly runWorkspaceGitAction: (
    accountId: string,
    opts: {
      readonly hostId?: string | undefined
      readonly sessionId: string
      readonly request: WorkspaceGitActionRequest
      readonly cwd?: string | undefined
      readonly timeoutMs?: number | undefined
    }
  ) => Effect.Effect<WorkspaceGitActionResult, WorkspaceError>
  readonly generateWorkspaceGitText: (
    accountId: string,
    opts: {
      readonly hostId?: string | undefined
      readonly sessionId: string
      readonly repoDir?: string | undefined
      readonly baseRef?: string | undefined
      readonly cwd?: string | undefined
      readonly timeoutMs?: number | undefined
    }
  ) => Effect.Effect<WorkspaceGenerateGitTextResult, WorkspaceError>
  readonly captureWorkspaceCheckpoint: (
    accountId: string,
    opts: {
      readonly hostId?: string | undefined
      readonly sessionId: string
      readonly turnId: string
      readonly isBaseline?: boolean | undefined
      readonly cwd?: string | undefined
      readonly timeoutMs?: number | undefined
    }
  ) => Effect.Effect<WorkspaceCheckpointCaptureResultCore, WorkspaceError>
  readonly listWorkspaceCheckpoints: (
    accountId: string,
    opts: {
      readonly hostId?: string | undefined
      readonly sessionId: string
      readonly cwd?: string | undefined
      readonly timeoutMs?: number | undefined
    }
  ) => Effect.Effect<ReadonlyArray<WorkspaceTurnCheckpointSummary>, WorkspaceError>
  readonly restoreWorkspaceCheckpoint: (
    accountId: string,
    opts: {
      readonly hostId?: string | undefined
      readonly sessionId: string
      readonly turnId: string
      readonly ref: string
      readonly pruneRefs?: ReadonlyArray<string> | undefined
      readonly requireIsolatedWorktree?: boolean | undefined
      readonly cwd?: string | undefined
      readonly timeoutMs?: number | undefined
    }
  ) => Effect.Effect<WorkspaceCheckpointRestoreResultCore, WorkspaceError>
  readonly captureGitHandoff: (
    accountId: string,
    opts: {
      readonly hostId?: string | undefined
      readonly sessionId: string
      readonly repo?: string | undefined
      readonly cwd?: string | undefined
      readonly branchName?: string | undefined
      readonly pushBranch?: boolean | undefined
      readonly timeoutMs?: number | undefined
    }
  ) => Effect.Effect<GitHandoffSnapshot, DesktopHostError>
  readonly applyGitHandoff: (
    accountId: string,
    opts: {
      readonly hostId?: string | undefined
      readonly sessionId: string
      readonly repo?: string | undefined
      readonly cwd?: string | undefined
      readonly branchName?: string | undefined
      readonly baseRef?: string | undefined
      readonly snapshot: GitHandoffSnapshot
      readonly timeoutMs?: number | undefined
    }
  ) => Effect.Effect<GitHandoffApplyResult, DesktopHostError>
  readonly invokePreview: (
    accountId: string,
    opts: {
      readonly hostId?: string | undefined
      readonly request: DesktopPreviewRequest
      readonly timeoutMs?: number | undefined
    }
  ) => Effect.Effect<DesktopPreviewResponse, PreviewError>
  readonly invokeConsultRead: (
    accountId: string,
    opts: {
      readonly hostId?: string | undefined
      readonly request: DesktopConsultReadRequest
      readonly timeoutMs?: number | undefined
    }
  ) => Effect.Effect<
    { readonly hostId: string; readonly response: DesktopConsultReadResponse },
    DesktopHostError
  >
  readonly proxyLocalModelsDaemon: (
    accountId: string,
    opts: {
      readonly hostId: string
      readonly request: DesktopLocalModelsProxyRequest
      readonly timeoutMs?: number | undefined
    }
  ) => Effect.Effect<{ readonly hostId: string; readonly response: DesktopLocalModelsProxyResponse }, DesktopHostError>
  readonly registerPairedDaemonTunnel?: (
    accountId: string,
    hostId: string,
    tunnel: DesktopPairedDaemonTunnelConfig | null
  ) => void
}

const mapDesktopHostErrorToWorkspaceError = (err: DesktopHostError): WorkspaceError => {
  switch (err.code) {
    case "offline":
    case "not_found":
    case "draining":
      return new WorkspaceError(err.message, 503, "desktop_host_offline")
    case "timeout":
      return new WorkspaceError(err.message, 504, "desktop_host_timeout")
    case "outside_workspace":
      return new WorkspaceError(err.message, 403, "path_forbidden")
    case "forbidden":
    case "revoked":
    case "expired":
    case "stale_epoch":
    case "missing_right":
    case "chats_read_disabled":
      return new WorkspaceError(err.message, 403, "forbidden")
    case "malformed":
      return new WorkspaceError(err.message, 400, "invalid_path")
    default:
      return new WorkspaceError(err.message, err.status || 502, "upstream_error")
  }
}

type DesktopWorkspaceMethodKeys =
  | "readWorkspaceTree"
  | "readWorkspaceFile"
  | "writeWorkspaceFile"
  | "readWorkspaceDiff"
  | "readWorkspaceGitStatus"
  | "runWorkspaceGitAction"
  | "generateWorkspaceGitText"
  | "captureWorkspaceCheckpoint"
  | "listWorkspaceCheckpoints"
  | "restoreWorkspaceCheckpoint"
  | "captureGitHandoff"
  | "applyGitHandoff"

const requiredCapabilityForWorkspaceAction = (action: DesktopWorkspaceRequest["action"]): string => {
  switch (action) {
    case "write_file":
      return DESKTOP_WORKSPACE_WRITE_CAPABILITY
    case "git_status":
    case "git_action":
    case "git_generate_text":
      return DESKTOP_WORKSPACE_GIT_CAPABILITY
    case "checkpoint_capture":
    case "checkpoint_list":
    case "checkpoint_restore":
      return DESKTOP_WORKSPACE_CHECKPOINT_CAPABILITY
    default:
      return DESKTOP_WORKSPACE_CAPABILITY
  }
}

const makeDesktopWorkspaceMethods = (
  listHosts: DesktopHostHubApi["listHosts"],
  execCommand: DesktopHostHubApi["execCommand"]
): Pick<DesktopHostHubApi, DesktopWorkspaceMethodKeys> => {
  const invokeWorkspace = <A>(
    accountId: string,
    hostId: string | undefined,
    req: DesktopWorkspaceRequest,
    timeoutMs?: number | undefined
  ): Effect.Effect<A, WorkspaceError> =>
    Effect.gen(function* () {
      const listed = yield* listHosts(accountId).pipe(
        Effect.mapError(mapDesktopHostErrorToWorkspaceError)
      )
      const resolved = resolveDesktopHostSelector(listed.hosts, hostId)
      if (!resolved.ok) {
        const isAmbiguous = resolved.reason === "ambiguous"
        const names = resolved.candidates
          .map((c) => `${c.label || c.hostname || c.id.slice(0, 12)} (${c.id.slice(0, 12)})`)
          .join(", ")
        const msg = isAmbiguous
          ? `Ambiguous desktop host selector '${hostId ?? ""}'. Matching hosts: ${names}.`
          : listed.hosts.length > 0 && hostId
            ? `Desktop host '${hostId}' is offline or not found.`
            : "No connected desktop host found for this account."
        return yield* Effect.fail(
          new WorkspaceError(
            msg,
            isAmbiguous ? 400 : 503,
            isAmbiguous ? "invalid_path" : "desktop_host_offline"
          )
        )
      }

      const host = resolved.host
      if (!host.online) {
        return yield* Effect.fail(
          new WorkspaceError(
            `Desktop host '${host.label || host.hostname || host.id.slice(0, 12)}' is offline.`,
            503,
            "desktop_host_offline"
          )
        )
      }

      const requiredCap = requiredCapabilityForWorkspaceAction(req.action)
      if (!host.capabilities.includes(requiredCap)) {
        return yield* Effect.fail(
          new WorkspaceError(
            `Connected desktop host bridge must be updated (${requiredCap} capability required).`,
            503,
            "desktop_host_upgrade_required"
          )
        )
      }

      const command = encodeDesktopWorkspaceCommand(req)
      const execResult = yield* execCommand(accountId, {
        hostId: host.id,
        command,
        timeoutMs: timeoutMs ?? 15_000
      }).pipe(Effect.mapError(mapDesktopHostErrorToWorkspaceError))

      const rawStdout = execResult.stdout.trim()
      let parsed: unknown
      try {
        parsed = JSON.parse(rawStdout)
      } catch {
        return yield* Effect.fail(
          new WorkspaceError(
            "Desktop host returned a malformed workspace response.",
            502,
            "upstream_error"
          )
        )
      }

      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return yield* Effect.fail(
          new WorkspaceError(
            "Desktop host returned an unexpected workspace response.",
            502,
            "upstream_error"
          )
        )
      }

      const response = parsed as DesktopWorkspaceResponse
      if (!response.ok) {
        const status =
          typeof response.status === "number" && response.status >= 400 && response.status < 600
            ? response.status
            : 500
        const code = isWorkspaceErrorCode(response.code) ? response.code : "upstream_error"
        return yield* Effect.fail(
          new WorkspaceError(
            typeof response.error === "string" && response.error.length > 0
              ? response.error
              : "Desktop workspace request failed.",
            status,
            code
          )
        )
      }

      if (response.action !== req.action || !response.data) {
        return yield* Effect.fail(
          new WorkspaceError(
            "Desktop host returned mismatched workspace payload.",
            502,
            "upstream_error"
          )
        )
      }

      return response.data as A
    })

  const resolveOnlineHandoffHost = (accountId: string, hostId: string | undefined) =>
    Effect.gen(function* () {
      const listed = yield* listHosts(accountId)
      const resolved = resolveDesktopHostSelector(listed.hosts, hostId)
      if (!resolved.ok) {
        const isAmbiguous = resolved.reason === "ambiguous"
        return yield* Effect.fail(
          new DesktopHostError(
            isAmbiguous ? "malformed" : "offline",
            isAmbiguous
              ? `Ambiguous desktop host selector '${hostId ?? ""}'.`
              : listed.hosts.length > 0 && hostId
                ? `Desktop host '${hostId}' is offline or not found.`
                : "No connected desktop host found for this account.",
            isAmbiguous ? 400 : 503
          )
        )
      }
      const host = resolved.host
      if (!host.online) {
        return yield* Effect.fail(
          new DesktopHostError(
            "offline",
            `Desktop host '${host.label || host.hostname || host.id.slice(0, 12)}' is offline.`,
            503
          )
        )
      }
      if (!host.capabilities.includes(DESKTOP_HANDOFF_CAPABILITY)) {
        return yield* Effect.fail(
          new DesktopHostError(
            "missing_right",
            "Connected desktop host bridge must be updated to support git branch handoffs.",
            503
          )
        )
      }
      return host
    })

  return {
    readWorkspaceTree: (accountId, opts) =>
      invokeWorkspace<WorkspaceTreeResponse>(
        accountId,
        opts.hostId,
        {
          action: "tree",
          threadId: opts.sessionId,
          ...(opts.dir !== undefined ? { dir: opts.dir } : {}),
          ...(opts.cwd !== undefined && opts.cwd.trim().length > 0 ? { cwd: opts.cwd.trim() } : {})
        },
        opts.timeoutMs
      ),
    readWorkspaceFile: (accountId, opts) =>
      invokeWorkspace<WorkspaceFileResponse>(
        accountId,
        opts.hostId,
        {
          action: "file",
          threadId: opts.sessionId,
          path: opts.path,
          ...(opts.cwd !== undefined && opts.cwd.trim().length > 0 ? { cwd: opts.cwd.trim() } : {})
        },
        opts.timeoutMs
      ),
    writeWorkspaceFile: (accountId, opts) =>
      invokeWorkspace<WorkspaceWriteFileResponse>(
        accountId,
        opts.hostId,
        {
          action: "write_file",
          threadId: opts.sessionId,
          path: opts.path,
          content: opts.content,
          ...(opts.cwd !== undefined && opts.cwd.trim().length > 0 ? { cwd: opts.cwd.trim() } : {})
        },
        opts.timeoutMs
      ),
    readWorkspaceDiff: (accountId, opts) =>
      invokeWorkspace<WorkspaceDiffResponse>(
        accountId,
        opts.hostId,
        {
          action: "diff",
          threadId: opts.sessionId,
          ...(opts.cwd !== undefined && opts.cwd.trim().length > 0 ? { cwd: opts.cwd.trim() } : {}),
          ...(opts.source !== undefined ? { source: opts.source } : {}),
          ...(opts.baseRef !== undefined ? { baseRef: opts.baseRef } : {}),
          ...(opts.commitSha !== undefined ? { commitSha: opts.commitSha } : {}),
          ...(opts.fromRef !== undefined ? { fromRef: opts.fromRef } : {}),
          ...(opts.toRef !== undefined ? { toRef: opts.toRef } : {}),
          ...(opts.turnId !== undefined ? { turnId: opts.turnId } : {}),
          ...(opts.ignoreWhitespace !== undefined
            ? { ignoreWhitespace: opts.ignoreWhitespace }
            : {}),
          ...(opts.repoDir !== undefined ? { repoDir: opts.repoDir } : {})
        },
        opts.timeoutMs
      ),
    readWorkspaceGitStatus: (accountId, opts) =>
      invokeWorkspace<WorkspaceGitStatus>(
        accountId,
        opts.hostId,
        {
          action: "git_status",
          threadId: opts.sessionId,
          ...(opts.repoDir !== undefined ? { repoDir: opts.repoDir } : {}),
          ...(opts.cwd !== undefined && opts.cwd.trim().length > 0 ? { cwd: opts.cwd.trim() } : {})
        },
        opts.timeoutMs
      ),
    runWorkspaceGitAction: (accountId, opts) =>
      invokeWorkspace<WorkspaceGitActionResult>(
        accountId,
        opts.hostId,
        {
          action: "git_action",
          threadId: opts.sessionId,
          request: opts.request,
          ...(opts.cwd !== undefined && opts.cwd.trim().length > 0 ? { cwd: opts.cwd.trim() } : {})
        },
        opts.timeoutMs ?? 60_000
      ),
    generateWorkspaceGitText: (accountId, opts) =>
      invokeWorkspace<WorkspaceGenerateGitTextResult>(
        accountId,
        opts.hostId,
        {
          action: "git_generate_text",
          threadId: opts.sessionId,
          ...(opts.repoDir !== undefined ? { repoDir: opts.repoDir } : {}),
          ...(opts.baseRef !== undefined ? { baseRef: opts.baseRef } : {}),
          ...(opts.cwd !== undefined && opts.cwd.trim().length > 0 ? { cwd: opts.cwd.trim() } : {})
        },
        opts.timeoutMs
      ),
    captureWorkspaceCheckpoint: (accountId, opts) =>
      invokeWorkspace<WorkspaceCheckpointCaptureResultCore>(
        accountId,
        opts.hostId,
        {
          action: "checkpoint_capture",
          threadId: opts.sessionId,
          turnId: opts.turnId,
          ...(opts.isBaseline !== undefined ? { isBaseline: opts.isBaseline } : {}),
          ...(opts.cwd !== undefined && opts.cwd.trim().length > 0 ? { cwd: opts.cwd.trim() } : {})
        },
        opts.timeoutMs ?? 20_000
      ),
    listWorkspaceCheckpoints: (accountId, opts) =>
      invokeWorkspace<{ readonly checkpoints: ReadonlyArray<WorkspaceTurnCheckpointSummary> }>(
        accountId,
        opts.hostId,
        {
          action: "checkpoint_list",
          threadId: opts.sessionId,
          ...(opts.cwd !== undefined && opts.cwd.trim().length > 0 ? { cwd: opts.cwd.trim() } : {})
        },
        opts.timeoutMs
      ).pipe(Effect.map((res) => res.checkpoints ?? [])),
    restoreWorkspaceCheckpoint: (accountId, opts) =>
      invokeWorkspace<WorkspaceCheckpointRestoreResultCore>(
        accountId,
        opts.hostId,
        {
          action: "checkpoint_restore",
          threadId: opts.sessionId,
          turnId: opts.turnId,
          ref: opts.ref,
          ...(opts.pruneRefs !== undefined ? { pruneRefs: opts.pruneRefs } : {}),
          ...(opts.requireIsolatedWorktree !== undefined
            ? { requireIsolatedWorktree: opts.requireIsolatedWorktree }
            : {}),
          ...(opts.cwd !== undefined && opts.cwd.trim().length > 0 ? { cwd: opts.cwd.trim() } : {})
        },
        opts.timeoutMs ?? 20_000
      ),
    captureGitHandoff: (accountId, opts) =>
      Effect.gen(function* () {
        const host = yield* resolveOnlineHandoffHost(accountId, opts.hostId)
        const req: DesktopHandoffRequest = {
          action: "snapshot",
          threadId: opts.sessionId,
          ...(opts.repo !== undefined && opts.repo.trim().length > 0
            ? { repo: opts.repo.trim() }
            : {}),
          ...(opts.cwd !== undefined && opts.cwd.trim().length > 0
            ? { cwd: opts.cwd.trim() }
            : {}),
          ...(opts.branchName !== undefined && opts.branchName.trim().length > 0
            ? { branchName: opts.branchName.trim() }
            : {}),
          ...(opts.pushBranch !== undefined ? { pushBranch: opts.pushBranch } : {})
        }
        const execResult = yield* execCommand(accountId, {
          hostId: host.id,
          command: encodeDesktopHandoffCommand(req),
          timeoutMs: opts.timeoutMs ?? 25_000
        })
        let parsed: unknown
        try {
          parsed = JSON.parse(execResult.stdout.trim())
        } catch {
          return yield* Effect.fail(
            new DesktopHostError(
              "malformed",
              "Desktop host returned a malformed git handoff snapshot response.",
              502
            )
          )
        }
        const response = parsed as DesktopHandoffResponse
        if (!response || typeof response !== "object" || !response.ok) {
          const errResp = response as { readonly error?: string; readonly status?: number } | undefined
          return yield* Effect.fail(
            new DesktopHostError(
              "malformed",
              errResp?.error || "Desktop git handoff snapshot failed.",
              errResp?.status && errResp.status >= 400 && errResp.status < 600
                ? errResp.status
                : 500
            )
          )
        }
        if (response.action !== "snapshot") {
          return yield* Effect.fail(
            new DesktopHostError(
              "malformed",
              "Desktop host returned mismatched git handoff snapshot payload.",
              502
            )
          )
        }
        return response.snapshot
      }),
    applyGitHandoff: (accountId, opts) =>
      Effect.gen(function* () {
        const host = yield* resolveOnlineHandoffHost(accountId, opts.hostId)
        const req: DesktopHandoffRequest = {
          action: "apply",
          threadId: opts.sessionId,
          ...(opts.repo !== undefined && opts.repo.trim().length > 0
            ? { repo: opts.repo.trim() }
            : {}),
          ...(opts.cwd !== undefined && opts.cwd.trim().length > 0
            ? { cwd: opts.cwd.trim() }
            : {}),
          ...(opts.branchName !== undefined && opts.branchName.trim().length > 0
            ? { branchName: opts.branchName.trim() }
            : {}),
          ...(opts.baseRef !== undefined && opts.baseRef.trim().length > 0
            ? { baseRef: opts.baseRef.trim() }
            : {}),
          snapshot: opts.snapshot
        }
        const execResult = yield* execCommand(accountId, {
          hostId: host.id,
          command: encodeDesktopHandoffCommand(req),
          timeoutMs: opts.timeoutMs ?? 25_000
        })
        let parsed: unknown
        try {
          parsed = JSON.parse(execResult.stdout.trim())
        } catch {
          return yield* Effect.fail(
            new DesktopHostError(
              "malformed",
              "Desktop host returned a malformed git handoff apply response.",
              502
            )
          )
        }
        const response = parsed as DesktopHandoffResponse
        if (!response || typeof response !== "object" || !response.ok) {
          const errResp = response as { readonly error?: string; readonly status?: number } | undefined
          return yield* Effect.fail(
            new DesktopHostError(
              "malformed",
              errResp?.error || "Desktop git handoff apply failed.",
              errResp?.status && errResp.status >= 400 && errResp.status < 600
                ? errResp.status
                : 500
            )
          )
        }
        if (response.action !== "apply") {
          return yield* Effect.fail(
            new DesktopHostError(
              "malformed",
              "Desktop host returned mismatched git handoff apply payload.",
              502
            )
          )
        }
        return response.result
      })
  }
}

const makeHostErrorInstance = (
  code: DesktopRefusalCode,
  message: string,
  status = 403
): DesktopHostError => new DesktopHostError(code, message, status)

const attachDesktopWorkspaceMethods = (base: CoreDesktopHostHubMethods): DesktopHostHubApi => {
  const pairedTunnels = new Map<string, DesktopPairedDaemonTunnelConfig>()
  const tunnelKey = (accountId: string, hostId: string): string => `${accountId}::${hostId}`

  return DesktopHostHub.of({
    ...base,
    ...makeDesktopWorkspaceMethods(base.listHosts, base.execCommand),
    ...makeDesktopPreviewAndConsultMethods({
      listHosts: base.listHosts,
      execCommand: base.execCommand,
      makeHostError: makeHostErrorInstance
    }),
    registerPairedDaemonTunnel: (accountId, hostId, tunnel) => {
      const k = tunnelKey(accountId, hostId)
      if (tunnel === null) {
        pairedTunnels.delete(k)
      } else {
        pairedTunnels.set(k, tunnel)
      }
    },
    proxyLocalModelsDaemon: (accountId, opts) =>
      Effect.gen(function* () {
        if (
          !isAdmittedDesktopLocalModelsProxyRoute(opts.request.method, opts.request.path)
        ) {
          return yield* Effect.fail(
            new DesktopHostError(
              "forbidden",
              `Forbidden local-models daemon proxy route '${opts.request.method} ${opts.request.path}'.`,
              403
            )
          )
        }
        const listed = yield* base.listHosts(accountId)
        const resolved = resolveDesktopHostSelector(listed.hosts, opts.hostId)
        if (!resolved.ok) {
          return yield* Effect.fail(
            new DesktopHostError(
              resolved.reason === "ambiguous" ? "malformed" : "not_found",
              resolved.reason === "ambiguous"
                ? `Ambiguous desktop host selector '${opts.hostId}'.`
                : `Connected desktop host '${opts.hostId}' not found.`,
              resolved.reason === "ambiguous" ? 400 : 404
            )
          )
        }
        const host = resolved.host
        if (!host.online) {
          return yield* Effect.fail(
            new DesktopHostError(
              "offline",
              `Desktop host '${host.label || host.hostname || host.id.slice(0, 12)}' is offline.`,
              503
            )
          )
        }

        const directTunnel = pairedTunnels.get(tunnelKey(accountId, host.id))
        if (directTunnel) {
          const nowMs = Date.now()
          const hasValidGrant = host.activeGrants.some((g) => {
            if (g.revokedAtMs !== undefined && g.revokedAtMs !== null) return false
            if (g.expiresAtMs <= nowMs) return false
            if (opts.request.method === "GET") {
              return (
                g.rights.includes("observe") ||
                g.rights.includes("operate") ||
                g.rights.includes("terminal")
              )
            }
            return g.rights.includes("operate") || g.rights.includes("terminal")
          })
          if (!hasValidGrant) {
            return yield* Effect.fail(
              new DesktopHostError(
                "missing_right",
                "Active NIP-HOST capability grant required for paired local-models tunnel dispatch.",
                403
              )
            )
          }
          const cmd = encodeDesktopLocalModelsProxyCommand(opts.request)
          const tunneled = yield* Effect.promise(() =>
            executeDesktopLocalModelsProxyLoopback(cmd, {
              daemonOrigin: directTunnel.baseUrl,
              bearerToken: directTunnel.bearerToken,
              fetchImpl: directTunnel.fetchImpl,
              timeoutMs: opts.timeoutMs ?? 15_000
            })
          )
          if (!tunneled) {
            return yield* Effect.fail(
              new DesktopHostError("malformed", "Failed encoding local-models tunnel request.", 502)
            )
          }
          return {
            hostId: host.id,
            response: tunneled
          }
        }

        const execResult = yield* base.execCommand(accountId, {
          hostId: host.id,
          command: encodeDesktopLocalModelsProxyCommand(opts.request),
          readOnly: opts.request.method === "GET",
          timeoutMs: opts.timeoutMs ?? 15_000
        })
        let parsed: unknown
        try {
          parsed = JSON.parse(execResult.stdout.trim())
        } catch {
          return yield* Effect.fail(
            new DesktopHostError(
              "malformed",
              "Desktop host returned malformed local-models proxy JSON.",
              502
            )
          )
        }
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          const rec = parsed as Record<string, unknown>
          if (typeof rec["status"] === "number" && "body" in rec) {
            return {
              hostId: host.id,
              response: { status: rec["status"], body: rec["body"] }
            }
          }
        }
        return {
          hostId: host.id,
          response: {
            status: execResult.exitCode === 0 || execResult.exitCode === null ? 200 : 502,
            body: parsed
          }
        }
      })
  })
}

const readEnvCfg = (key: string): Effect.Effect<string> =>
  Effect.suspend(() =>
    Config.withDefault(Config.String(key), "").parse(ConfigProvider.fromEnv())
  ).pipe(Effect.orElseSucceed(() => ""))

export class DesktopHostHub extends Context.Service<DesktopHostHub, DesktopHostHubApi>()(
  "openagents/DesktopHostHub"
) {
  static readonly makeEffuseDb = (deps: {
    readonly db: DbApi
    readonly blobRegistry?: BlobRegistryApi | null | undefined
    readonly broadcastHub?: BroadcastHub | undefined
    readonly liveQueryInvalidator?: LiveQueryInvalidatorApi | undefined
    readonly mode?: "effuse" | "memory" | undefined
  }): DesktopHostHubApi =>
    attachDesktopWorkspaceMethods(
      makeDesktopHostEffuseCore({
        db: deps.db,
        blobRegistry: deps.blobRegistry,
        broadcastHub: deps.broadcastHub,
        liveQueryInvalidator: deps.liveQueryInvalidator,
        mode: deps.mode ?? "effuse",
        makeHostError: makeHostErrorInstance
      })
    )

  static readonly layerEffuseDb = (deps: {
    readonly db: DbApi
    readonly blobRegistry?: BlobRegistryApi | null | undefined
    readonly broadcastHub?: BroadcastHub | undefined
    readonly liveQueryInvalidator?: LiveQueryInvalidatorApi | undefined
  }): Layer.Layer<DesktopHostHub> =>
    Layer.sync(DesktopHostHub, () => DesktopHostHub.makeEffuseDb(deps))

  static readonly makeMemory = (): DesktopHostHubApi => {
    let cachedCore: CoreDesktopHostHubMethods | null = null
    const getCore: Effect.Effect<CoreDesktopHostHubMethods, DesktopHostError> = Effect.suspend(() => {
      if (cachedCore !== null) {
        return Effect.succeed(cachedCore)
      }
      return createIsolatedMemoryDbBundleEffect(D4_MIGRATIONS).pipe(
        Effect.map((bundle) => {
          if (cachedCore === null) {
            cachedCore = makeDesktopHostEffuseCore({
              db: bundle.db,
              blobRegistry: bundle.blobRegistry,
              mode: "memory",
              makeHostError: makeHostErrorInstance
            })
          }
          return cachedCore
        }),
        Effect.mapError((err) => makeHostErrorInstance("malformed", err.message, 500))
      )
    })

    const lazyCore: CoreDesktopHostHubMethods = {
      mode: "memory",
      registerHost: (a, r) => Effect.flatMap(getCore, (c) => c.registerHost(a, r)),
      heartbeatHost: (a, h, r) => Effect.flatMap(getCore, (c) => c.heartbeatHost(a, h, r)),
      issueGrant: (a, h, r) => Effect.flatMap(getCore, (c) => c.issueGrant(a, h, r)),
      revokeHost: (a, h, r) => Effect.flatMap(getCore, (c) => c.revokeHost(a, h, r)),
      listHosts: (a) => Effect.flatMap(getCore, (c) => c.listHosts(a)),
      listAllHostsSnapshot: () =>
        Effect.flatMap(getCore, (c) =>
          c.listAllHostsSnapshot ? c.listAllHostsSnapshot() : Effect.succeed([])
        ),
      pollPendingExec: (a, h, o) => Effect.flatMap(getCore, (c) => c.pollPendingExec(a, h, o)),
      submitExecResult: (a, h, id, r) =>
        Effect.flatMap(getCore, (c) => c.submitExecResult(a, h, id, r)),
      execCommand: (a, r) => Effect.flatMap(getCore, (c) => c.execCommand(a, r)),
      startExecOp: (a, h, r) => Effect.flatMap(getCore, (c) => c.startExecOp(a, h, r)),
      pollExecOp: (a, h, r) => Effect.flatMap(getCore, (c) => c.pollExecOp(a, h, r)),
      killExecOp: (a, h, r) => Effect.flatMap(getCore, (c) => c.killExecOp(a, h, r)),
      submitExecOpResult: (a, h, id, r) =>
        Effect.flatMap(getCore, (c) => c.submitExecOpResult(a, h, id, r)),
      dispatchControlCommand: (a, h, actor, r) =>
        Effect.flatMap(getCore, (c) => c.dispatchControlCommand(a, h, actor, r)),
      submitControlResult: (a, h, id, r) =>
        Effect.flatMap(getCore, (c) => c.submitControlResult(a, h, id, r)),
      listControlAudit: (a, h, o) => Effect.flatMap(getCore, (c) => c.listControlAudit(a, h, o))
    }

    return attachDesktopWorkspaceMethods(lazyCore)
  }

  static readonly layerMemory = Layer.sync(DesktopHostHub, () => DesktopHostHub.makeMemory())

  /**
   * @deprecated Use `DesktopHostHub.makeEffuseDb({ db, blobRegistry, broadcastHub })` (`#15133`).
   */
  static readonly makeConvex = (client: LegacyDesktopRpcClient): DesktopHostHubApi =>
    attachDesktopWorkspaceMethods(makeLegacyDesktopRpcCore(client, makeHostErrorInstance))

  static readonly layerFromEnv: Layer.Layer<DesktopHostHub> = Layer.effect(
    DesktopHostHub,
    Effect.gen(function* () {
      const [resolved, bcastOpt, lqOpt, legacyConvexUrl, legacyDeployKey] = yield* Effect.all([
        resolveDomainDbFromEnv(D4_MIGRATIONS).pipe(Effect.orDie),
        Effect.serviceOption(Broadcast),
        Effect.serviceOption(LiveQueryInvalidator),
        readEnvCfg("CONVEX_URL"),
        readEnvCfg("CONVEX_DEPLOY_KEY")
      ])
      const core = makeDesktopHostEffuseCore({
        db: resolved.db,
        blobRegistry: resolved.blobRegistry,
        broadcastHub: Option.getOrUndefined(bcastOpt),
        liveQueryInvalidator: Option.getOrUndefined(lqOpt),
        mode: resolved.mode,
        makeHostError: makeHostErrorInstance
      })
      const effectiveMode: DesktopHostHubApi["mode"] =
        resolved.mode === "effuse"
          ? "effuse"
          : legacyConvexUrl.trim().length > 0 && legacyDeployKey.trim().length > 0
            ? "convex"
            : "memory"
      return attachDesktopWorkspaceMethods({
        ...core,
        mode: effectiveMode
      })
    })
  )
}
