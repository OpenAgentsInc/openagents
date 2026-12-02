import { randomUUID } from "node:crypto"
import { Context, Effect, Layer } from "effect"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  type ConvexAdminClientConfig,
  type ConvexAdminError,
  type ConvexDesktopExecDoc,
  makeSyncTokenMinter,
  resolveConvexAdminEnv
} from "./ConvexAdminClient.ts"
import { SyncTokenService } from "./SyncTokenService.ts"
import {
  DESKTOP_PTY_CAPABILITY,
  encodeDesktopPtyCommand,
  isPtyErrorCode,
  type DesktopPtyRequest,
  type DesktopPtyResponse
} from "@openagentsinc/shared/pty-protocol.ts"
import {
  DESKTOP_HANDOFF_CAPABILITY,
  encodeDesktopHandoffCommand,
  type DesktopHandoffRequest,
  type DesktopHandoffResponse,
  type GitHandoffApplyResult,
  type GitHandoffSnapshot
} from "@openagentsinc/shared/git-handoff.ts"
import { TerminalError } from "./TerminalService.ts"
import { WorkspaceError } from "./WorkspaceService.ts"
import {
  DESKTOP_PREVIEW_CAPABILITY,
  encodeDesktopPreviewCommand,
  isPreviewErrorCode,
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
  isPathWithinWorkspaceRoots,
  isValidHostId,
  NIP_HOST_DEFAULT_GRANT_TTL_MS,
  NIP_HOST_MAX_GRANT_TTL_MS,
  NIP_REACH_PRESENCE_TTL_MS,
  NIP_TERM_DEFAULT_TIMEOUT_MS,
  NIP_TERM_MAX_OUTPUT_BYTES,
  NIP_TERM_MAX_TIMEOUT_MS,
  normalizePosixPath,
  normalizeWorkspaceRoots,
  parseDesktopHostTelemetry,
  redactFleetSecrets,
  resolveDesktopHostSelector,
  type DesktopAuditEntry,
  type DesktopExecOpKind,
  type DesktopExecOpResult,
  type DesktopExecResult,
  type DesktopGrantRecord,
  type DesktopHostControlAction,
  type DesktopHostControlAuditEntry,
  type DesktopHostControlCommand,
  type DesktopHostControlRequest,
  type DesktopHostControlResult,
  type DesktopHostControlStatus,
  type DesktopHostDrainState,
  type DesktopHostPresence,
  type DesktopHostRight,
  type DesktopHostUpdateStatus,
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

const CONTROL_LOGS_MAX_BYTES = 64 * 1024

export class DesktopHostError {
  readonly _tag = "DesktopHostError"
  readonly code: DesktopRefusalCode
  readonly status: number
  readonly message: string
  constructor(code: DesktopRefusalCode, message: string, status = 403) {
    this.code = code
    this.message = message
    this.status = status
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

export interface DesktopHostHubApi {
  readonly mode: "convex" | "memory"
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
  ) => Effect.Effect<{ readonly hostId: string; readonly epoch: number; readonly revokedCount: number }, DesktopHostError>
  readonly listHosts: (
    accountId: string
  ) => Effect.Effect<{ readonly hosts: ReadonlyArray<DesktopHostPresence>; readonly audit: ReadonlyArray<DesktopAuditEntry> }, DesktopHostError>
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
  ) => Effect.Effect<{
    readonly ok: true
    readonly audit: DesktopHostControlAuditEntry
    readonly result: DesktopHostControlResult
  }, DesktopHostError>
  readonly listControlAudit: (
    accountId: string,
    hostId: string,
    opts?: { readonly limit?: number | undefined }
  ) => Effect.Effect<{ readonly hostId: string; readonly entries: ReadonlyArray<DesktopHostControlAuditEntry> }, DesktopHostError>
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
  readonly invokePty: <A = unknown>(
    accountId: string,
    opts: {
      readonly hostId?: string | undefined
      readonly request: DesktopPtyRequest
      readonly timeoutMs?: number | undefined
    }
  ) => Effect.Effect<A, TerminalError>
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

const mapDesktopHostErrorToTerminalError = (err: DesktopHostError): TerminalError => {
  switch (err.code) {
    case "offline":
    case "not_found":
    case "draining":
      return new TerminalError(err.message, 503, "desktop_host_offline")
    case "timeout":
      return new TerminalError(err.message, 504, "desktop_host_timeout")
    case "outside_workspace":
    case "forbidden":
    case "revoked":
    case "expired":
    case "stale_epoch":
    case "missing_right":
    case "chats_read_disabled":
      return new TerminalError(err.message, 403, "forbidden")
    case "malformed":
      return new TerminalError(err.message, 400, "invalid_request")
    default:
      return new TerminalError(err.message, err.status || 502, "upstream_error")
  }
}

type DesktopWorkspaceMethodKeys =
  | "readWorkspaceTree"
  | "readWorkspaceFile"
  | "writeWorkspaceFile"
  | "readWorkspaceDiff"
  | "invokePty"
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
    Effect.gen(function*() {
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
          new WorkspaceError(msg, isAmbiguous ? 400 : 503, isAmbiguous ? "invalid_path" : "desktop_host_offline")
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

      // Capability gate: NEVER dispatch `__oa_workspace__` to a downlevel bridge lacking the required capability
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
          ...(opts.ignoreWhitespace !== undefined ? { ignoreWhitespace: opts.ignoreWhitespace } : {}),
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
    invokePty: <A = unknown>(
      accountId: string,
      opts: {
        readonly hostId?: string | undefined
        readonly request: DesktopPtyRequest
        readonly timeoutMs?: number | undefined
      }
    ): Effect.Effect<A, TerminalError> =>
      Effect.gen(function*() {
        const listed = yield* listHosts(accountId).pipe(
          Effect.mapError(mapDesktopHostErrorToTerminalError)
        )
        const resolved = resolveDesktopHostSelector(listed.hosts, opts.hostId)
        if (!resolved.ok) {
          const isAmbiguous = resolved.reason === "ambiguous"
          const names = resolved.candidates
            .map((c) => `${c.label || c.hostname || c.id.slice(0, 12)} (${c.id.slice(0, 12)})`)
            .join(", ")
          const msg = isAmbiguous
            ? `Ambiguous desktop host selector '${opts.hostId ?? ""}'. Matching hosts: ${names}.`
            : listed.hosts.length > 0 && opts.hostId
              ? `Desktop host '${opts.hostId}' is offline or not found.`
              : "No connected desktop host found for this account."
          return yield* Effect.fail(
            new TerminalError(msg, isAmbiguous ? 400 : 503, isAmbiguous ? "invalid_request" : "desktop_host_offline")
          )
        }
        const host = resolved.host
        if (!host.online) {
          return yield* Effect.fail(
            new TerminalError(
              `Desktop host '${host.label || host.hostname || host.id.slice(0, 12)}' is offline.`,
              503,
              "desktop_host_offline"
            )
          )
        }
        if (!host.capabilities.includes(DESKTOP_PTY_CAPABILITY)) {
          return yield* Effect.fail(
            new TerminalError(
              "Connected desktop host bridge must be updated to use the interactive terminal.",
              503,
              "desktop_host_upgrade_required"
            )
          )
        }
        const command = encodeDesktopPtyCommand(opts.request)
        const execResult = yield* execCommand(accountId, {
          hostId: host.id,
          command,
          timeoutMs: opts.timeoutMs ?? 15_000
        }).pipe(Effect.mapError(mapDesktopHostErrorToTerminalError))

        const rawStdout = execResult.stdout.trim()
        let parsed: unknown
        try {
          parsed = JSON.parse(rawStdout)
        } catch {
          return yield* Effect.fail(
            new TerminalError("Desktop host returned a malformed PTY response.", 502, "upstream_error")
          )
        }
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          return yield* Effect.fail(
            new TerminalError("Desktop host returned an unexpected PTY response.", 502, "upstream_error")
          )
        }
        const response = parsed as DesktopPtyResponse
        if (!response.ok) {
          const status =
            typeof response.status === "number" && response.status >= 400 && response.status < 600
              ? response.status
              : 500
          const code = isPtyErrorCode(response.code) ? response.code : "upstream_error"
          return yield* Effect.fail(
            new TerminalError(
              typeof response.error === "string" && response.error.length > 0
                ? response.error
                : "Desktop terminal request failed.",
              status,
              code
            )
          )
        }
        return response.data as A
      }),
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
      Effect.gen(function*() {
        const listed = yield* listHosts(accountId)
        const resolved = resolveDesktopHostSelector(listed.hosts, opts.hostId)
        if (!resolved.ok) {
          const isAmbiguous = resolved.reason === "ambiguous"
          return yield* Effect.fail(
            new DesktopHostError(
              isAmbiguous ? "malformed" : "offline",
              isAmbiguous
                ? `Ambiguous desktop host selector '${opts.hostId ?? ""}'.`
                : listed.hosts.length > 0 && opts.hostId
                  ? `Desktop host '${opts.hostId}' is offline or not found.`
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
        const req: DesktopHandoffRequest = {
          action: "snapshot",
          threadId: opts.sessionId,
          ...(opts.repo !== undefined && opts.repo.trim().length > 0 ? { repo: opts.repo.trim() } : {}),
          ...(opts.cwd !== undefined && opts.cwd.trim().length > 0 ? { cwd: opts.cwd.trim() } : {}),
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
            new DesktopHostError("malformed", "Desktop host returned a malformed git handoff snapshot response.", 502)
          )
        }
        const response = parsed as DesktopHandoffResponse
        if (!response || typeof response !== "object" || !response.ok) {
          const errResp = response as { readonly error?: string; readonly status?: number } | undefined
          return yield* Effect.fail(
            new DesktopHostError(
              "malformed",
              errResp?.error || "Desktop git handoff snapshot failed.",
              errResp?.status && errResp.status >= 400 && errResp.status < 600 ? errResp.status : 500
            )
          )
        }
        if (response.action !== "snapshot") {
          return yield* Effect.fail(
            new DesktopHostError("malformed", "Desktop host returned mismatched git handoff snapshot payload.", 502)
          )
        }
        return response.snapshot
      }),
    applyGitHandoff: (accountId, opts) =>
      Effect.gen(function*() {
        const listed = yield* listHosts(accountId)
        const resolved = resolveDesktopHostSelector(listed.hosts, opts.hostId)
        if (!resolved.ok) {
          const isAmbiguous = resolved.reason === "ambiguous"
          return yield* Effect.fail(
            new DesktopHostError(
              isAmbiguous ? "malformed" : "offline",
              isAmbiguous
                ? `Ambiguous desktop host selector '${opts.hostId ?? ""}'.`
                : listed.hosts.length > 0 && opts.hostId
                  ? `Desktop host '${opts.hostId}' is offline or not found.`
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
        const req: DesktopHandoffRequest = {
          action: "apply",
          threadId: opts.sessionId,
          ...(opts.repo !== undefined && opts.repo.trim().length > 0 ? { repo: opts.repo.trim() } : {}),
          ...(opts.cwd !== undefined && opts.cwd.trim().length > 0 ? { cwd: opts.cwd.trim() } : {}),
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
            new DesktopHostError("malformed", "Desktop host returned a malformed git handoff apply response.", 502)
          )
        }
        const response = parsed as DesktopHandoffResponse
        if (!response || typeof response !== "object" || !response.ok) {
          const errResp = response as { readonly error?: string; readonly status?: number } | undefined
          return yield* Effect.fail(
            new DesktopHostError(
              "malformed",
              errResp?.error || "Desktop git handoff apply failed.",
              errResp?.status && errResp.status >= 400 && errResp.status < 600 ? errResp.status : 500
            )
          )
        }
        if (response.action !== "apply") {
          return yield* Effect.fail(
            new DesktopHostError("malformed", "Desktop host returned mismatched git handoff apply payload.", 502)
          )
        }
        return response.result
      })
  }
}

const mapDesktopHostErrorToPreviewError = (err: DesktopHostError): PreviewError => {
  switch (err.code) {
    case "offline":
    case "not_found":
    case "draining":
      return new PreviewError(err.message, 503, "desktop_host_offline")
    case "timeout":
      return new PreviewError(err.message, 504, "desktop_host_timeout")
    case "forbidden":
    case "revoked":
    case "expired":
    case "stale_epoch":
    case "missing_right":
      return new PreviewError(err.message, 403, "forbidden")
    default:
      return new PreviewError(err.message, err.status || 502, "upstream_error")
  }
}

const makeDesktopPreviewMethod = (
  listHosts: DesktopHostHubApi["listHosts"],
  execCommand: DesktopHostHubApi["execCommand"]
): Pick<DesktopHostHubApi, "invokePreview"> => ({
  invokePreview: (accountId, opts) =>
    Effect.gen(function*() {
      const listed = yield* listHosts(accountId).pipe(
        Effect.mapError(mapDesktopHostErrorToPreviewError)
      )
      const resolved = resolveDesktopHostSelector(listed.hosts, opts.hostId)
      if (!resolved.ok) {
        const msg =
          resolved.reason === "ambiguous"
            ? `Ambiguous desktop host selector '${opts.hostId ?? ""}'.`
            : "No connected desktop host found for preview tunnel."
        return yield* Effect.fail(
          new PreviewError(msg, resolved.reason === "ambiguous" ? 400 : 503, "desktop_host_offline")
        )
      }
      const host = resolved.host
      if (!host.online) {
        return yield* Effect.fail(
          new PreviewError(
            `Desktop host '${host.label || host.hostname || host.id.slice(0, 12)}' is offline.`,
            503,
            "desktop_host_offline"
          )
        )
      }
      if (!host.capabilities.includes(DESKTOP_PREVIEW_CAPABILITY)) {
        return yield* Effect.fail(
          new PreviewError(
            "Connected desktop host bridge must be updated to support live local previews.",
            503,
            "desktop_host_upgrade_required"
          )
        )
      }
      const command = encodeDesktopPreviewCommand(opts.request)
      const execResult = yield* execCommand(accountId, {
        hostId: host.id,
        command,
        timeoutMs: opts.timeoutMs ?? 12_000
      }).pipe(Effect.mapError(mapDesktopHostErrorToPreviewError))

      let parsed: unknown
      try {
        parsed = JSON.parse(execResult.stdout.trim())
      } catch {
        return yield* Effect.fail(
          new PreviewError("Desktop host returned malformed preview payload.", 502, "upstream_error")
        )
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return yield* Effect.fail(
          new PreviewError("Desktop host returned unexpected preview payload.", 502, "upstream_error")
        )
      }
      const res = parsed as DesktopPreviewResponse
      if (!res.ok) {
        const code = isPreviewErrorCode(res.code) ? res.code : "upstream_error"
        return yield* Effect.fail(new PreviewError(res.error || "Desktop preview failed.", res.status || 502, code))
      }
      return res
    })
})

const attachDesktopWorkspaceMethods = (
  base: Omit<DesktopHostHubApi, DesktopWorkspaceMethodKeys | "invokePreview">
): DesktopHostHubApi =>
  DesktopHostHub.of({
    ...base,
    ...makeDesktopWorkspaceMethods(base.listHosts, base.execCommand),
    ...makeDesktopPreviewMethod(base.listHosts, base.execCommand)
  })

const makeId = (_prefix?: string): string => randomUUID()

const sleepMs = (ms: number): Effect.Effect<void> =>
  Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, ms)))

const clampText = (raw: string | undefined, maxBytes = NIP_TERM_MAX_OUTPUT_BYTES): { readonly text: string; readonly truncated: boolean } => {
  const s = raw ?? ""
  if (Buffer.byteLength(s, "utf8") <= maxBytes) {
    return { text: s, truncated: false }
  }
  const buf = Buffer.from(s, "utf8").subarray(0, maxBytes)
  return { text: buf.toString("utf8"), truncated: true }
}

const canonicalizeRights = (
  raw: ReadonlyArray<DesktopHostRight> | undefined
): ReadonlyArray<DesktopHostRight> => {
  const input = raw && raw.length > 0 ? raw : (["terminal"] as const)
  const order: ReadonlyArray<DesktopHostRight> = ["observe", "operate", "terminal"]
  const set = new Set<DesktopHostRight>(input)
  return order.filter((r) => set.has(r))
}

const clampTtlMs = (ttlSeconds: number | undefined): number => {
  if (ttlSeconds === undefined || !Number.isFinite(ttlSeconds)) {
    return NIP_HOST_DEFAULT_GRANT_TTL_MS
  }
  const ms = Math.floor(ttlSeconds * 1000)
  return Math.max(1_000, Math.min(NIP_HOST_MAX_GRANT_TTL_MS, ms))
}

const clampExecTimeoutMs = (timeoutMs: number | undefined): number => {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs)) {
    return NIP_TERM_DEFAULT_TIMEOUT_MS
  }
  return Math.max(1_000, Math.min(NIP_TERM_MAX_TIMEOUT_MS, Math.floor(timeoutMs)))
}

const clampDetachedTimeoutMs = (timeoutMs: number | undefined): number | undefined => {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs) || timeoutMs < 0) {
    return undefined
  }
  return Math.min(24 * 60 * 60 * 1000, Math.floor(timeoutMs))
}

interface ResolvedFleetTelemetryPatch {
  readonly daemonVersion?: string
  readonly workerVersion?: string
  readonly stagedVersion?: string
  readonly drainState?: DesktopHostDrainState
  readonly diskFreeGb?: number
  readonly uptimeMs?: number
  readonly lastCrashSummary?: string
  readonly updateStatus?: DesktopHostUpdateStatus
  readonly activeRuns?: number
  readonly maxRuns?: number
}

const resolveFleetTelemetryFields = (input: {
  readonly capabilities?: ReadonlyArray<string> | undefined
  readonly daemonVersion?: string | undefined
  readonly workerVersion?: string | undefined
  readonly stagedVersion?: string | undefined
  readonly drainState?: DesktopHostDrainState | undefined
  readonly diskFreeGb?: number | undefined
  readonly uptimeMs?: number | undefined
  readonly lastCrashSummary?: string | undefined
  readonly updateStatus?: DesktopHostUpdateStatus | undefined
  readonly activeRuns?: number | undefined
  readonly maxRuns?: number | undefined
}): ResolvedFleetTelemetryPatch => {
  const parsed = input.capabilities !== undefined ? parseDesktopHostTelemetry(input.capabilities) : undefined
  const hasSysTag = (input.capabilities ?? []).some(
    (c) => typeof c === "string" && c.trim().startsWith("sys:v1:")
  )

  const daemonVersion =
    input.daemonVersion !== undefined
      ? input.daemonVersion.trim().slice(0, 64)
      : parsed?.daemonVersion !== undefined
        ? parsed.daemonVersion.slice(0, 64)
        : undefined
  const workerVersion =
    input.workerVersion !== undefined
      ? input.workerVersion.trim().slice(0, 64)
      : parsed?.workerVersion !== undefined
        ? parsed.workerVersion.slice(0, 64)
        : undefined
  const stagedVersion =
    input.stagedVersion !== undefined
      ? input.stagedVersion.trim().slice(0, 64)
      : parsed?.stagedVersion !== undefined
        ? parsed.stagedVersion.slice(0, 64)
        : undefined
  const drainState = input.drainState !== undefined ? input.drainState : parsed?.drainState
  const diskFreeGb =
    input.diskFreeGb !== undefined && Number.isFinite(input.diskFreeGb) && input.diskFreeGb >= 0
      ? input.diskFreeGb
      : parsed?.diskFreeGb
  const uptimeMs =
    input.uptimeMs !== undefined && Number.isFinite(input.uptimeMs) && input.uptimeMs >= 0
      ? Math.floor(input.uptimeMs)
      : parsed?.uptimeMs
  const lastCrashSummary =
    input.lastCrashSummary !== undefined
      ? redactFleetSecrets(input.lastCrashSummary.trim()).slice(0, 2048)
      : undefined
  const updateStatus = input.updateStatus !== undefined ? input.updateStatus : parsed?.updateStatus
  const activeRuns =
    input.activeRuns !== undefined && Number.isFinite(input.activeRuns) && input.activeRuns >= 0
      ? Math.floor(input.activeRuns)
      : hasSysTag
        ? parsed!.activeRuns
        : undefined
  const maxRuns =
    input.maxRuns !== undefined && Number.isFinite(input.maxRuns) && input.maxRuns >= 1
      ? Math.floor(input.maxRuns)
      : hasSysTag
        ? parsed!.maxRuns
        : undefined

  return {
    ...(daemonVersion !== undefined ? { daemonVersion } : {}),
    ...(workerVersion !== undefined ? { workerVersion } : {}),
    ...(stagedVersion !== undefined ? { stagedVersion } : {}),
    ...(drainState !== undefined ? { drainState } : {}),
    ...(diskFreeGb !== undefined ? { diskFreeGb } : {}),
    ...(uptimeMs !== undefined ? { uptimeMs } : {}),
    ...(lastCrashSummary !== undefined ? { lastCrashSummary } : {}),
    ...(updateStatus !== undefined ? { updateStatus } : {}),
    ...(activeRuns !== undefined ? { activeRuns } : {}),
    ...(maxRuns !== undefined ? { maxRuns } : {})
  }
}

const isDrainingControlAction = (action: DesktopHostControlAction): boolean =>
  action === "drain" ||
  action === "upgrade_now" ||
  action === "rollback" ||
  action === "restart_daemon"

const normalizeRefusalCode = (raw: string | null | undefined): DesktopRefusalCode => {
  switch (raw) {
    case "forbidden":
    case "revoked":
    case "expired":
    case "stale_epoch":
    case "missing_right":
    case "outside_workspace":
    case "offline":
    case "timeout":
    case "malformed":
    case "not_found":
    case "draining":
      return raw
    default:
      return "forbidden"
  }
}

const validateGrantAdmission = (opts: {
  readonly hostEpoch: number
  readonly hostLastSeenMs: number
  readonly hostRoots: ReadonlyArray<string>
  readonly grant: DesktopGrantRecord | null
  readonly requestedEpoch: number | undefined
  readonly cwd: string
  readonly nowMs: number
}): { readonly ok: true } | { readonly ok: false; readonly code: DesktopRefusalCode; readonly status: number; readonly message: string } => {
  if (!opts.grant) {
    return { ok: false, code: "forbidden", status: 403, message: "No matching NIP-HOST grant found for this desktop host." }
  }
  if (opts.grant.revokedAtMs !== null) {
    return { ok: false, code: "revoked", status: 403, message: "NIP-HOST grant has been revoked." }
  }
  if (opts.nowMs > opts.grant.expiresAtMs) {
    return { ok: false, code: "expired", status: 403, message: "NIP-HOST grant has expired." }
  }
  if (
    opts.grant.epoch !== opts.hostEpoch ||
    (opts.requestedEpoch !== undefined && opts.requestedEpoch !== opts.hostEpoch)
  ) {
    return {
      ok: false,
      code: "stale_epoch",
      status: 403,
      message: `Stale NIP-HOST epoch (host epoch ${opts.hostEpoch}, grant epoch ${opts.grant.epoch}).`
    }
  }
  if (!opts.grant.rights.includes("terminal")) {
    return { ok: false, code: "missing_right", status: 403, message: "NIP-HOST grant lacks required 'terminal' right." }
  }
  const grantRoots = opts.grant.workspaceRoots.length > 0 ? opts.grant.workspaceRoots : opts.hostRoots
  const effectiveRoots = grantRoots.filter((r) => isPathWithinWorkspaceRoots(r, opts.hostRoots))
  if (effectiveRoots.length === 0 || !isPathWithinWorkspaceRoots(opts.cwd, effectiveRoots)) {
    return {
      ok: false,
      code: "outside_workspace",
      status: 403,
      message: `Working directory '${opts.cwd}' is outside admitted NIP-WS workspace roots.`
    }
  }
  if (opts.nowMs - opts.hostLastSeenMs > NIP_REACH_PRESENCE_TTL_MS) {
    return { ok: false, code: "offline", status: 503, message: "Desktop host presence is stale / offline." }
  }
  return { ok: true }
}

export class DesktopHostHub extends Context.Service<DesktopHostHub, DesktopHostHubApi>()(
  "openagents/DesktopHostHub"
) {
  static readonly makeMemory = (): DesktopHostHubApi => {
    interface MemHost {
      id: string
      accountId: string
      label: string
      hostname: string
      platform: string
      arch: string
      generation: number
      epoch: number
      workspaceRoots: ReadonlyArray<string>
      capabilities: ReadonlyArray<string>
      lastSeenMs: number
      createdAtMs: number
      updatedAtMs: number
      daemonVersion?: string | undefined
      workerVersion?: string | undefined
      stagedVersion?: string | undefined
      drainState?: DesktopHostDrainState | undefined
      diskFreeGb?: number | undefined
      uptimeMs?: number | undefined
      lastCrashSummary?: string | undefined
      updateStatus?: DesktopHostUpdateStatus | undefined
      activeRuns?: number | undefined
      maxRuns?: number | undefined
    }
    interface MemExec {
      request: DesktopPendingExec
      accountId: string
      status: "pending" | "claimed" | "completed" | "failed" | "refused" | "timeout"
      result: DesktopExecResult | null
      waiters: Array<(res: DesktopExecResult) => void>
    }
    interface MemExecOp {
      op: DesktopPendingExecOp
      accountId: string
      hostId: string
      status: "pending" | "claimed" | "completed"
      result: DesktopExecOpResult | null
      waiters: Array<(res: DesktopExecOpResult) => void>
    }
    interface MemControlCommand {
      command: DesktopHostControlCommand
      audit: DesktopHostControlAuditEntry
      result: DesktopHostControlResult | null
      waiters: Array<(res: { readonly audit: DesktopHostControlAuditEntry; readonly result: DesktopHostControlResult }) => void>
    }

    const hosts = new Map<string, MemHost>() // key = `${accountId}:${hostId}`
    const grants = new Map<string, DesktopGrantRecord>()
    const execs = new Map<string, MemExec>()
    const pendingByHost = new Map<string, Array<string>>()
    const execOps = new Map<string, MemExecOp>()
    const pendingExecOpsByHost = new Map<string, Array<string>>()
    const controlCommands = new Map<string, MemControlCommand>()
    const queuedControlByHost = new Map<string, Array<string>>()
    const controlHistoryByHost = new Map<string, Array<string>>()
    const pollWaiters = new Map<string, Array<() => void>>()
    const audits: Array<DesktopAuditEntry> = []
    let nextAuditId = 1

    const hostKey = (accountId: string, hostId: string) => `${accountId}:${hostId}`

    const requireOwnedHost = (
      accountId: string,
      hostId: string
    ): Effect.Effect<MemHost, DesktopHostError> => {
      const host = hosts.get(hostKey(accountId, hostId))
      if (host) return Effect.succeed(host)
      for (const h of hosts.values()) {
        if (h.id === hostId) {
          return Effect.fail(new DesktopHostError("forbidden", "You do not own this desktop host.", 403))
        }
      }
      return Effect.fail(new DesktopHostError("not_found", "Desktop host not registered.", 404))
    }

    const notifyPollers = (key: string) => {
      const list = pollWaiters.get(key)
      if (!list || list.length === 0) return
      pollWaiters.delete(key)
      for (const fn of list) fn()
    }

    const pushAudit = (entry: Omit<DesktopAuditEntry, "id">) => {
      audits.push({ ...entry, id: nextAuditId++ })
      if (audits.length > 500) audits.splice(0, audits.length - 500)
    }

    const toPresence = (h: MemHost, nowMs: number): DesktopHostPresence => {
      const activeGrants = Array.from(grants.values())
        .filter(
          (g) =>
            g.accountId === h.accountId &&
            g.hostId === h.id &&
            g.revokedAtMs === null &&
            g.expiresAtMs > nowMs &&
            g.epoch === h.epoch
        )
        .sort((a, b) => b.issuedAtMs - a.issuedAtMs)
      return {
        id: h.id,
        accountId: h.accountId,
        label: h.label,
        hostname: h.hostname,
        platform: h.platform,
        arch: h.arch,
        generation: h.generation,
        epoch: h.epoch,
        workspaceRoots: [...h.workspaceRoots],
        capabilities: [...h.capabilities],
        online: nowMs - h.lastSeenMs <= NIP_REACH_PRESENCE_TTL_MS,
        lastSeenMs: h.lastSeenMs,
        updatedAtMs: h.updatedAtMs,
        activeGrants,
        ...(h.daemonVersion !== undefined ? { daemonVersion: h.daemonVersion } : {}),
        ...(h.workerVersion !== undefined ? { workerVersion: h.workerVersion } : {}),
        ...(h.stagedVersion !== undefined ? { stagedVersion: h.stagedVersion } : {}),
        ...(h.drainState !== undefined ? { drainState: h.drainState } : {}),
        ...(h.diskFreeGb !== undefined ? { diskFreeGb: h.diskFreeGb } : {}),
        ...(h.uptimeMs !== undefined ? { uptimeMs: h.uptimeMs } : {}),
        ...(h.lastCrashSummary !== undefined ? { lastCrashSummary: h.lastCrashSummary } : {}),
        ...(h.updateStatus !== undefined ? { updateStatus: h.updateStatus } : {}),
        ...(h.activeRuns !== undefined ? { activeRuns: h.activeRuns } : {}),
        ...(h.maxRuns !== undefined ? { maxRuns: h.maxRuns } : {})
      }
    }

    const applyTelemetryToHost = (host: MemHost, patch: ResolvedFleetTelemetryPatch): void => {
      if (patch.daemonVersion !== undefined) host.daemonVersion = patch.daemonVersion
      if (patch.workerVersion !== undefined) host.workerVersion = patch.workerVersion
      if (patch.stagedVersion !== undefined) host.stagedVersion = patch.stagedVersion
      if (patch.drainState !== undefined) host.drainState = patch.drainState
      if (patch.diskFreeGb !== undefined) host.diskFreeGb = patch.diskFreeGb
      if (patch.uptimeMs !== undefined) host.uptimeMs = patch.uptimeMs
      if (patch.lastCrashSummary !== undefined) host.lastCrashSummary = patch.lastCrashSummary
      if (patch.updateStatus !== undefined) host.updateStatus = patch.updateStatus
      if (patch.activeRuns !== undefined) host.activeRuns = patch.activeRuns
      if (patch.maxRuns !== undefined) host.maxRuns = patch.maxRuns
    }

    const claimNextControl = (accountId: string, hostId: string, nowMs: number): DesktopHostControlCommand | null => {
      const key = hostKey(accountId, hostId)
      const queue = queuedControlByHost.get(key)
      if (!queue || queue.length === 0) return null
      while (queue.length > 0) {
        const cmdId = queue.shift()!
        const entry = controlCommands.get(cmdId)
        if (!entry || entry.audit.status !== "queued") continue
        entry.audit = {
          ...entry.audit,
          status: "dispatched",
          dispatchedAt: nowMs
        }
        return entry.command
      }
      return null
    }

    const claimNextExecOp = (accountId: string, hostId: string, blockStartExec: boolean): DesktopPendingExecOp | null => {
      const key = hostKey(accountId, hostId)
      const queue = pendingExecOpsByHost.get(key)
      if (!queue || queue.length === 0) return null
      for (let idx = 0; idx < queue.length; idx++) {
        const reqId = queue[idx]!
        const entry = execOps.get(reqId)
        if (!entry || entry.status !== "pending") {
          queue.splice(idx, 1)
          idx -= 1
          continue
        }
        if (blockStartExec && entry.op.op === "start_exec") {
          continue
        }
        queue.splice(idx, 1)
        entry.status = "claimed"
        return entry.op
      }
      return null
    }

    const claimNextPending = (accountId: string, hostId: string, nowMs: number): DesktopPendingExec | null => {
      const key = hostKey(accountId, hostId)
      const queue = pendingByHost.get(key)
      if (!queue || queue.length === 0) return null
      const host = hosts.get(key)
      while (queue.length > 0) {
        const reqId = queue.shift()!
        const entry = execs.get(reqId)
        if (!entry || entry.status !== "pending") continue
        const grant = grants.get(entry.request.grantId) ?? null
        const check = host
          ? validateGrantAdmission({
            hostEpoch: host.epoch,
            hostLastSeenMs: nowMs,
            hostRoots: host.workspaceRoots,
            grant,
            requestedEpoch: entry.request.epoch,
            cwd: entry.request.cwd,
            nowMs
          })
          : { ok: false as const, code: "offline" as const, status: 503, message: "Host not found" }
        if (!check.ok) {
          entry.status = "refused"
          const res: DesktopExecResult = {
            requestId: reqId,
            hostId,
            grantId: entry.request.grantId,
            epoch: entry.request.epoch,
            status: "refused",
            exitCode: null,
            signal: null,
            stdout: "",
            stderr: check.message,
            truncated: false,
            durationMs: 0,
            refusalCode: check.code,
            error: check.message
          }
          entry.result = res
          for (const w of entry.waiters) w(res)
          entry.waiters = []
          continue
        }
        entry.status = "claimed"
        return entry.request
      }
      return null
    }

    return attachDesktopWorkspaceMethods({
      mode: "memory",
      registerHost: (accountId, req) =>
        Effect.gen(function*() {
          const id = req.hostId.trim()
          if (!isValidHostId(id)) {
            return yield* Effect.fail(new DesktopHostError("malformed", "Invalid desktop hostId.", 400))
          }
          const roots = normalizeWorkspaceRoots(req.workspaceRoots)
          if (roots.length === 0) {
            return yield* Effect.fail(
              new DesktopHostError("malformed", "At least one absolute workspace root is required.", 400)
            )
          }
          const now = Date.now()
          const key = hostKey(accountId, id)
          const existing = hosts.get(key)
          const nextGen = Math.max(existing?.generation ?? 0, Math.floor(req.generation ?? (existing ? existing.generation : 1)))
          const capabilities = req.capabilities && req.capabilities.length > 0 ? [...req.capabilities] : ["terminal"]
          const telemetryPatch = resolveFleetTelemetryFields({
            capabilities,
            daemonVersion: req.daemonVersion,
            workerVersion: req.workerVersion,
            stagedVersion: req.stagedVersion,
            drainState: req.drainState,
            diskFreeGb: req.diskFreeGb,
            uptimeMs: req.uptimeMs,
            lastCrashSummary: req.lastCrashSummary,
            updateStatus: req.updateStatus,
            activeRuns: req.activeRuns,
            maxRuns: req.maxRuns
          })
          const host: MemHost = {
            id,
            accountId,
            label: (req.label ?? req.hostname ?? existing?.label ?? id.slice(0, 12)).trim().slice(0, 80),
            hostname: (req.hostname ?? existing?.hostname ?? "").trim().slice(0, 128),
            platform: (req.platform ?? existing?.platform ?? "").trim().slice(0, 32),
            arch: (req.arch ?? existing?.arch ?? "").trim().slice(0, 32),
            generation: nextGen,
            epoch: existing?.epoch ?? 0,
            workspaceRoots: roots,
            capabilities,
            lastSeenMs: now,
            createdAtMs: existing?.createdAtMs ?? now,
            updatedAtMs: now,
            ...(existing?.daemonVersion !== undefined ? { daemonVersion: existing.daemonVersion } : {}),
            ...(existing?.workerVersion !== undefined ? { workerVersion: existing.workerVersion } : {}),
            ...(existing?.stagedVersion !== undefined ? { stagedVersion: existing.stagedVersion } : {}),
            ...(existing?.drainState !== undefined ? { drainState: existing.drainState } : {}),
            ...(existing?.diskFreeGb !== undefined ? { diskFreeGb: existing.diskFreeGb } : {}),
            ...(existing?.uptimeMs !== undefined ? { uptimeMs: existing.uptimeMs } : {}),
            ...(existing?.lastCrashSummary !== undefined ? { lastCrashSummary: existing.lastCrashSummary } : {}),
            ...(existing?.updateStatus !== undefined ? { updateStatus: existing.updateStatus } : {}),
            ...(existing?.activeRuns !== undefined ? { activeRuns: existing.activeRuns } : {}),
            ...(existing?.maxRuns !== undefined ? { maxRuns: existing.maxRuns } : {})
          }
          applyTelemetryToHost(host, telemetryPatch)
          hosts.set(key, host)
          pushAudit({
            accountId,
            hostId: id,
            grantId: "",
            requestId: "",
            action: "register",
            command: "",
            cwd: roots[0] ?? "",
            outcome: "ok",
            refusalCode: "",
            exitCode: null,
            durationMs: null,
            createdAtMs: now
          })
          return toPresence(host, now)
        }),

      heartbeatHost: (accountId, hostId, req) =>
        Effect.gen(function*() {
          const host = yield* requireOwnedHost(accountId, hostId)
          const now = Date.now()
          if (req.label !== undefined && req.label.trim().length > 0) {
            host.label = req.label.trim().slice(0, 80)
          }
          if (req.hostname !== undefined && req.hostname.trim().length > 0) {
            host.hostname = req.hostname.trim().slice(0, 128)
          }
          if (req.platform !== undefined && req.platform.trim().length > 0) {
            host.platform = req.platform.trim().slice(0, 32)
          }
          if (req.arch !== undefined && req.arch.trim().length > 0) {
            host.arch = req.arch.trim().slice(0, 32)
          }
          if (req.generation !== undefined && Number.isFinite(req.generation)) {
            host.generation = Math.max(host.generation, Math.floor(req.generation))
          }
          if (req.workspaceRoots !== undefined && req.workspaceRoots.length > 0) {
            const roots = normalizeWorkspaceRoots(req.workspaceRoots)
            if (roots.length > 0) host.workspaceRoots = roots
          }
          if (req.capabilities !== undefined && req.capabilities.length > 0) {
            host.capabilities = [...req.capabilities]
          }
          const telemetryPatch = resolveFleetTelemetryFields({
            capabilities: req.capabilities,
            daemonVersion: req.daemonVersion,
            workerVersion: req.workerVersion,
            stagedVersion: req.stagedVersion,
            drainState: req.drainState,
            diskFreeGb: req.diskFreeGb,
            uptimeMs: req.uptimeMs,
            lastCrashSummary: req.lastCrashSummary,
            updateStatus: req.updateStatus,
            activeRuns: req.activeRuns,
            maxRuns: req.maxRuns
          })
          applyTelemetryToHost(host, telemetryPatch)
          host.lastSeenMs = now
          host.updatedAtMs = now
          const control = claimNextControl(accountId, hostId, now)
          return {
            ok: true as const,
            epoch: host.epoch,
            host: toPresence(host, now),
            ...(control !== null ? { control } : {})
          }
        }),

      issueGrant: (accountId, hostId, req) =>
        Effect.gen(function*() {
          const key = hostKey(accountId, hostId)
          const host = hosts.get(key)
          if (!host) {
            return yield* Effect.fail(new DesktopHostError("not_found", "Desktop host not registered.", 404))
          }
          const now = Date.now()
          const rights = canonicalizeRights(req.rights)
          const requestedRoots =
            req.workspaceRoots && req.workspaceRoots.length > 0
              ? normalizeWorkspaceRoots(req.workspaceRoots)
              : host.workspaceRoots
          for (const r of requestedRoots) {
            if (!isPathWithinWorkspaceRoots(r, host.workspaceRoots)) {
              return yield* Effect.fail(
                new DesktopHostError("outside_workspace", `Grant root '${r}' is outside host workspace roots.`, 403)
              )
            }
          }
          const grant: DesktopGrantRecord = {
            id: makeId("gr"),
            accountId,
            hostId,
            rights: [...rights],
            workspaceRoots: [...requestedRoots],
            epoch: host.epoch,
            issuedAtMs: now,
            expiresAtMs: now + clampTtlMs(req.ttlSeconds),
            revokedAtMs: null
          }
          grants.set(grant.id, grant)
          pushAudit({
            accountId,
            hostId,
            grantId: grant.id,
            requestId: "",
            action: "grant",
            command: rights.join(","),
            cwd: requestedRoots[0] ?? "",
            outcome: "ok",
            refusalCode: "",
            exitCode: null,
            durationMs: null,
            createdAtMs: now
          })
          return grant
        }),

      revokeHost: (accountId, hostId, req) =>
        Effect.gen(function*() {
          const key = hostKey(accountId, hostId)
          const host = hosts.get(key)
          if (!host) {
            return yield* Effect.fail(new DesktopHostError("not_found", "Desktop host not registered.", 404))
          }
          const now = Date.now()
          let revokedCount = 0
          if (req.grantId && req.grantId.trim().length > 0) {
            const g = grants.get(req.grantId.trim())
            if (g && g.accountId === accountId && g.hostId === hostId && g.revokedAtMs === null) {
              grants.set(g.id, { ...g, revokedAtMs: now })
              revokedCount += 1
            }
          } else {
            // NIP-HOST host_revoke: mark every grant of this host revoked and bump epoch together.
            host.epoch += 1
            host.updatedAtMs = now
            for (const [gid, g] of grants) {
              if (g.accountId === accountId && g.hostId === hostId && g.revokedAtMs === null) {
                grants.set(gid, { ...g, revokedAtMs: now })
                revokedCount += 1
              }
            }
          }
          pushAudit({
            accountId,
            hostId,
            grantId: req.grantId ?? "",
            requestId: "",
            action: "revoke",
            command: req.reason ?? "",
            cwd: "",
            outcome: `epoch:${host.epoch}`,
            refusalCode: "",
            exitCode: null,
            durationMs: null,
            createdAtMs: now
          })
          return { hostId, epoch: host.epoch, revokedCount }
        }),

      listHosts: (accountId) =>
        Effect.sync(() => {
          const now = Date.now()
          const hostList = Array.from(hosts.values())
            .filter((h) => h.accountId === accountId)
            .sort((a, b) => b.lastSeenMs - a.lastSeenMs)
            .map((h) => toPresence(h, now))
          const auditList = audits
            .filter((a) => a.accountId === accountId)
            .slice(-50)
            .reverse()
          return { hosts: hostList, audit: auditList }
        }),

      pollPendingExec: (accountId, hostId, opts) =>
        Effect.gen(function*() {
          const key = hostKey(accountId, hostId)
          const host = hosts.get(key)
          if (!host) {
            return yield* Effect.fail(new DesktopHostError("not_found", "Desktop host not registered.", 404))
          }
          const tryClaim = (curNow: number): DesktopHostPollResponse | null => {
            host.lastSeenMs = curNow
            const isDraining =
              Boolean(opts?.draining) ||
              host.drainState === "draining" ||
              host.drainState === "drained"
            const control = claimNextControl(accountId, hostId, curNow)
            const blockNewWork =
              isDraining || (control !== null && isDrainingControlAction(control.action))
            const execOp = claimNextExecOp(accountId, hostId, blockNewWork)
            const request = blockNewWork ? null : claimNextPending(accountId, hostId, curNow)
            if (control !== null || execOp !== null || request !== null) {
              return {
                request,
                epoch: host.epoch,
                ...(execOp !== null ? { execOp } : {}),
                ...(control !== null ? { control } : {})
              }
            }
            return null
          }

          const now = Date.now()
          const immediate = tryClaim(now)
          if (immediate !== null) return immediate
          const waitMs = Math.max(0, Math.min(20_000, Math.floor(opts?.waitMs ?? 15_000)))
          if (waitMs === 0) return { request: null, epoch: host.epoch }

          const deadline = now + waitMs
          while (true) {
            const remaining = deadline - Date.now()
            if (remaining <= 0) {
              host.lastSeenMs = Date.now()
              return { request: null, epoch: host.epoch }
            }
            yield* Effect.promise(
              () =>
                new Promise<void>((resolve) => {
                  let done = false
                  const finish = () => {
                    if (done) return
                    done = true
                    clearTimeout(timer)
                    resolve()
                  }
                  const timer = setTimeout(finish, remaining)
                  const arr = pollWaiters.get(key) ?? []
                  arr.push(finish)
                  pollWaiters.set(key, arr)
                })
            )
            const claimed = tryClaim(Date.now())
            if (claimed !== null) return claimed
          }
        }),

      submitExecResult: (accountId, hostId, requestId, req) =>
        Effect.gen(function*() {
          const entry = execs.get(requestId)
          if (!entry || entry.accountId !== accountId || entry.request.hostId !== hostId) {
            return yield* Effect.fail(new DesktopHostError("not_found", "Execution request not found.", 404))
          }
          const host = hosts.get(hostKey(accountId, hostId))
          if (host) host.lastSeenMs = Date.now()
          const out = clampText(req.stdout)
          const err = clampText(req.stderr)
          const res: DesktopExecResult = {
            requestId,
            hostId,
            grantId: entry.request.grantId,
            epoch: entry.request.epoch,
            status: req.status,
            exitCode: req.exitCode ?? null,
            signal: req.signal ?? null,
            stdout: out.text,
            stderr: err.text,
            truncated: Boolean(req.truncated || out.truncated || err.truncated),
            durationMs: Math.max(0, Math.floor(req.durationMs ?? Date.now() - entry.request.createdAtMs)),
            refusalCode: req.refusalCode ?? null,
            error: req.error ?? null
          }
          entry.status = req.status
          entry.result = res
          for (const w of entry.waiters) w(res)
          entry.waiters = []
          return { ok: true }
        }),

      execCommand: (accountId, req) =>
        Effect.gen(function*() {
          const command = req.command.trim()
          if (command.length === 0 || command.length > 16_384) {
            return yield* Effect.fail(
              new DesktopHostError("malformed", "Command must be 1..16384 characters.", 400)
            )
          }
          const now = Date.now()

          // Resolve host by exact ID, label, hostname, ID prefix, or unambiguous substring
          const acctHosts = Array.from(hosts.values())
            .filter((h) => h.accountId === accountId)
            .map((h) => ({
              ...h,
              online: now - h.lastSeenMs <= NIP_REACH_PRESENCE_TTL_MS
            }))
          const resolved = resolveDesktopHostSelector(acctHosts, req.hostId)
          if (!resolved.ok) {
            const isAmbiguous = resolved.reason === "ambiguous"
            const names = resolved.candidates
              .map((c) => `${c.label || c.hostname || c.id.slice(0, 12)} (${c.id.slice(0, 12)})`)
              .join(", ")
            const code: DesktopRefusalCode = isAmbiguous ? "malformed" : "offline"
            const msg = isAmbiguous
              ? `Ambiguous desktop host selector '${req.hostId ?? ""}'. Matching hosts: ${names}.`
              : acctHosts.length > 0 && req.hostId
                ? `Desktop host '${req.hostId}' not found. Available hosts: ${names}.`
                : "No connected desktop host found for this account."
            pushAudit({
              accountId,
              hostId: req.hostId ?? "",
              grantId: req.grantId ?? "",
              requestId: "",
              action: "refuse",
              command: command.slice(0, 240),
              cwd: req.cwd ?? "",
              outcome: "refused",
              refusalCode: code,
              exitCode: null,
              durationMs: 0,
              createdAtMs: now
            })
            return yield* Effect.fail(new DesktopHostError(code, msg, isAmbiguous ? 400 : 503))
          }
          const host: MemHost = hosts.get(hostKey(accountId, resolved.host.id))!

          // Resolve grant (explicit or latest active terminal grant for host)
          let grant: DesktopGrantRecord | null = null
          if (req.grantId && req.grantId.trim().length > 0) {
            const found = grants.get(req.grantId.trim())
            if (found && found.accountId === accountId && found.hostId === host.id) {
              grant = found
            }
          } else {
            grant =
              Array.from(grants.values())
                .filter(
                  (g) =>
                    g.accountId === accountId &&
                    g.hostId === host!.id &&
                    g.revokedAtMs === null &&
                    g.expiresAtMs > now &&
                    g.epoch === host!.epoch &&
                    g.rights.includes("terminal")
                )
                .sort((a, b) => b.issuedAtMs - a.issuedAtMs)[0] ?? null
          }

          const resolvedCwdRaw = (req.cwd && req.cwd.trim().length > 0)
            ? req.cwd.trim()
            : (grant?.workspaceRoots[0] ?? host.workspaceRoots[0] ?? "")
          const normCwd = normalizePosixPath(resolvedCwdRaw)
          if (!normCwd) {
            pushAudit({
              accountId,
              hostId: host.id,
              grantId: grant?.id ?? req.grantId ?? "",
              requestId: "",
              action: "refuse",
              command: command.slice(0, 240),
              cwd: resolvedCwdRaw,
              outcome: "refused",
              refusalCode: "outside_workspace",
              exitCode: null,
              durationMs: 0,
              createdAtMs: now
            })
            return yield* Effect.fail(
              new DesktopHostError("outside_workspace", "Working directory must be an absolute path inside an admitted workspace root.", 403)
            )
          }

          const check = validateGrantAdmission({
            hostEpoch: host.epoch,
            hostLastSeenMs: host.lastSeenMs,
            hostRoots: host.workspaceRoots,
            grant,
            requestedEpoch: req.epoch,
            cwd: normCwd,
            nowMs: now
          })
          if (!check.ok) {
            pushAudit({
              accountId,
              hostId: host.id,
              grantId: grant?.id ?? req.grantId ?? "",
              requestId: "",
              action: "refuse",
              command: command.slice(0, 240),
              cwd: normCwd,
              outcome: "refused",
              refusalCode: check.code,
              exitCode: null,
              durationMs: 0,
              createdAtMs: now
            })
            return yield* Effect.fail(new DesktopHostError(check.code, check.message, check.status))
          }

          const timeoutMs = clampExecTimeoutMs(req.timeoutMs)
          const requestId = makeId("req")
          const pending: DesktopPendingExec = {
            requestId,
            hostId: host.id,
            grantId: grant!.id,
            epoch: host.epoch,
            command,
            cwd: normCwd,
            timeoutMs,
            createdAtMs: now
          }
          const memExec: MemExec = {
            request: pending,
            accountId,
            status: "pending",
            result: null,
            waiters: []
          }
          execs.set(requestId, memExec)
          const key = hostKey(accountId, host.id)
          const q = pendingByHost.get(key) ?? []
          q.push(requestId)
          pendingByHost.set(key, q)
          notifyPollers(key)

          const res = yield* Effect.promise(
            () =>
              new Promise<DesktopExecResult>((resolve) => {
                if (memExec.result) {
                  resolve(memExec.result)
                  return
                }
                let finished = false
                const done = (r: DesktopExecResult) => {
                  if (finished) return
                  finished = true
                  clearTimeout(timer)
                  resolve(r)
                }
                const timer = setTimeout(() => {
                  memExec.status = "timeout"
                  done({
                    requestId,
                    hostId: host!.id,
                    grantId: grant!.id,
                    epoch: host!.epoch,
                    status: "timeout",
                    exitCode: null,
                    signal: null,
                    stdout: "",
                    stderr: `Desktop command timed out after ${timeoutMs}ms`,
                    truncated: false,
                    durationMs: Date.now() - now,
                    refusalCode: "timeout",
                    error: `Desktop command timed out after ${timeoutMs}ms`
                  })
                }, timeoutMs + 5_000)
                memExec.waiters.push(done)
              })
          )

          pushAudit({
            accountId,
            hostId: host.id,
            grantId: grant!.id,
            requestId,
            action: "exec",
            command: command.slice(0, 240),
            cwd: normCwd,
            outcome: res.status,
            refusalCode: res.refusalCode ?? "",
            exitCode: res.exitCode,
            durationMs: res.durationMs,
            createdAtMs: Date.now()
          })

          if (res.status === "refused") {
            return yield* Effect.fail(
              new DesktopHostError(res.refusalCode ?? "forbidden", res.error || res.stderr || "Desktop host refused command.", 403)
            )
          }
          if (res.status === "timeout") {
            return yield* Effect.fail(
              new DesktopHostError("timeout", res.error || "Desktop command timed out.", 504)
            )
          }
          return res
        }),

      startExecOp: (accountId, hostId, req) =>
        Effect.gen(function*() {
          const host = yield* requireOwnedHost(accountId, hostId)
          const command = req.command.trim()
          if (command.length === 0 || command.length > 16_384) {
            return yield* Effect.fail(
              new DesktopHostError("malformed", "Command must be 1..16384 characters.", 400)
            )
          }
          if (host.drainState === "draining" || host.drainState === "drained") {
            return yield* Effect.fail(
              new DesktopHostError("draining", "Desktop host is draining; not accepting new runs.", 409)
            )
          }
          const now = Date.now()
          let grant: DesktopGrantRecord | null = null
          if (req.grantId && req.grantId.trim().length > 0) {
            const found = grants.get(req.grantId.trim())
            if (found && found.accountId === accountId && found.hostId === host.id) {
              grant = found
            }
          } else {
            grant =
              Array.from(grants.values())
                .filter(
                  (g) =>
                    g.accountId === accountId &&
                    g.hostId === host.id &&
                    g.revokedAtMs === null &&
                    g.expiresAtMs > now &&
                    g.epoch === host.epoch &&
                    g.rights.includes("terminal")
                )
                .sort((a, b) => b.issuedAtMs - a.issuedAtMs)[0] ?? null
          }
          const resolvedCwdRaw =
            req.cwd && req.cwd.trim().length > 0
              ? req.cwd.trim()
              : (grant?.workspaceRoots[0] ?? host.workspaceRoots[0] ?? "")
          const normCwd = normalizePosixPath(resolvedCwdRaw)
          if (!normCwd) {
            return yield* Effect.fail(
              new DesktopHostError("outside_workspace", "Working directory must be an absolute path inside an admitted workspace root.", 403)
            )
          }
          const check = validateGrantAdmission({
            hostEpoch: host.epoch,
            hostLastSeenMs: host.lastSeenMs,
            hostRoots: host.workspaceRoots,
            grant,
            requestedEpoch: req.epoch,
            cwd: normCwd,
            nowMs: now
          })
          if (!check.ok) {
            return yield* Effect.fail(new DesktopHostError(check.code, check.message, check.status))
          }

          const requestId = makeId("xop")
          const timeoutMs = clampDetachedTimeoutMs(req.timeoutMs)
          const pendingOp: DesktopPendingExecOp = {
            requestId,
            op: "start_exec",
            grantId: grant!.id,
            epoch: host.epoch,
            command,
            cwd: normCwd,
            ...(timeoutMs !== undefined ? { timeoutMs } : {}),
            ...(req.handle !== undefined && req.handle.trim().length > 0 ? { handle: req.handle.trim() } : {})
          }
          const entry: MemExecOp = {
            op: pendingOp,
            accountId,
            hostId: host.id,
            status: "pending",
            result: null,
            waiters: []
          }
          execOps.set(requestId, entry)
          const key = hostKey(accountId, host.id)
          const q = pendingExecOpsByHost.get(key) ?? []
          q.push(requestId)
          pendingExecOpsByHost.set(key, q)
          notifyPollers(key)

          const waitMs = Math.max(0, Math.min(60_000, Math.floor(req.waitMs ?? 15_000)))
          if (waitMs === 0) {
            return { queued: true as const, ok: true as const, requestId, hostId: host.id, op: "start_exec" as const }
          }
          const res = yield* Effect.promise(
            () =>
              new Promise<DesktopExecOpResult | null>((resolve) => {
                if (entry.result) {
                  resolve(entry.result)
                  return
                }
                let finished = false
                const done = (r: DesktopExecOpResult | null) => {
                  if (finished) return
                  finished = true
                  clearTimeout(timer)
                  resolve(r)
                }
                const timer = setTimeout(() => done(null), waitMs)
                entry.waiters.push((r) => done(r))
              })
          )
          if (res === null) {
            return yield* Effect.fail(new DesktopHostError("timeout", `Desktop start_exec timed out after ${waitMs}ms.`, 504))
          }
          if (res.status === "refused") {
            const code = normalizeRefusalCode(res.refusalCode)
            return yield* Effect.fail(
              new DesktopHostError(code, res.error || "Desktop host refused start_exec.", code === "draining" ? 409 : 403)
            )
          }
          return res
        }),

      pollExecOp: (accountId, hostId, req) =>
        Effect.gen(function*() {
          const host = yield* requireOwnedHost(accountId, hostId)
          const handle = req.handle.trim()
          if (handle.length === 0) {
            return yield* Effect.fail(new DesktopHostError("malformed", "handle is required.", 400))
          }
          const now = Date.now()
          if (now - host.lastSeenMs > NIP_REACH_PRESENCE_TTL_MS) {
            return yield* Effect.fail(new DesktopHostError("offline", "Desktop host presence is stale / offline.", 503))
          }
          const opKind: DesktopExecOpKind = req.stream ? "stream_exec" : "poll_exec"
          const requestId = makeId("xop")
          const latestGrant =
            req.grantId && req.grantId.trim().length > 0
              ? req.grantId.trim()
              : (Array.from(grants.values())
                .filter(
                  (g) =>
                    g.accountId === accountId &&
                    g.hostId === host.id &&
                    g.revokedAtMs === null &&
                    g.expiresAtMs > now &&
                    g.epoch === host.epoch
                )
                .sort((a, b) => b.issuedAtMs - a.issuedAtMs)[0]?.id ?? "")

          const pendingOp: DesktopPendingExecOp = {
            requestId,
            op: opKind,
            grantId: latestGrant,
            epoch: req.epoch ?? host.epoch,
            handle,
            ...(req.cursor !== undefined && Number.isFinite(req.cursor) ? { cursor: Math.max(0, Math.floor(req.cursor)) } : {}),
            ...(req.stderrCursor !== undefined && Number.isFinite(req.stderrCursor)
              ? { stderrCursor: Math.max(0, Math.floor(req.stderrCursor)) }
              : {}),
            ...(req.maxBytes !== undefined && Number.isFinite(req.maxBytes) && req.maxBytes > 0
              ? { maxBytes: Math.min(NIP_TERM_MAX_OUTPUT_BYTES, Math.floor(req.maxBytes)) }
              : {})
          }
          const entry: MemExecOp = {
            op: pendingOp,
            accountId,
            hostId: host.id,
            status: "pending",
            result: null,
            waiters: []
          }
          execOps.set(requestId, entry)
          const key = hostKey(accountId, host.id)
          const q = pendingExecOpsByHost.get(key) ?? []
          q.push(requestId)
          pendingExecOpsByHost.set(key, q)
          notifyPollers(key)

          const waitMs = Math.max(0, Math.min(60_000, Math.floor(req.waitMs ?? 15_000)))
          if (waitMs === 0) {
            return { queued: true as const, ok: true as const, requestId, hostId: host.id, op: opKind }
          }
          const res = yield* Effect.promise(
            () =>
              new Promise<DesktopExecOpResult | null>((resolve) => {
                if (entry.result) {
                  resolve(entry.result)
                  return
                }
                let finished = false
                const done = (r: DesktopExecOpResult | null) => {
                  if (finished) return
                  finished = true
                  clearTimeout(timer)
                  resolve(r)
                }
                const timer = setTimeout(() => done(null), waitMs)
                entry.waiters.push((r) => done(r))
              })
          )
          if (res === null) {
            return yield* Effect.fail(new DesktopHostError("timeout", `Desktop ${opKind} timed out after ${waitMs}ms.`, 504))
          }
          return res
        }),

      killExecOp: (accountId, hostId, req) =>
        Effect.gen(function*() {
          const host = yield* requireOwnedHost(accountId, hostId)
          const handle = req.handle.trim()
          if (handle.length === 0) {
            return yield* Effect.fail(new DesktopHostError("malformed", "handle is required.", 400))
          }
          const now = Date.now()
          if (now - host.lastSeenMs > NIP_REACH_PRESENCE_TTL_MS) {
            return yield* Effect.fail(new DesktopHostError("offline", "Desktop host presence is stale / offline.", 503))
          }
          const requestId = makeId("xop")
          const latestGrant =
            req.grantId && req.grantId.trim().length > 0
              ? req.grantId.trim()
              : (Array.from(grants.values())
                .filter(
                  (g) =>
                    g.accountId === accountId &&
                    g.hostId === host.id &&
                    g.revokedAtMs === null &&
                    g.expiresAtMs > now &&
                    g.epoch === host.epoch
                )
                .sort((a, b) => b.issuedAtMs - a.issuedAtMs)[0]?.id ?? "")

          const pendingOp: DesktopPendingExecOp = {
            requestId,
            op: "kill_exec",
            grantId: latestGrant,
            epoch: req.epoch ?? host.epoch,
            handle
          }
          const entry: MemExecOp = {
            op: pendingOp,
            accountId,
            hostId: host.id,
            status: "pending",
            result: null,
            waiters: []
          }
          execOps.set(requestId, entry)
          const key = hostKey(accountId, host.id)
          const q = pendingExecOpsByHost.get(key) ?? []
          q.push(requestId)
          pendingExecOpsByHost.set(key, q)
          notifyPollers(key)

          const waitMs = Math.max(0, Math.min(60_000, Math.floor(req.waitMs ?? 15_000)))
          if (waitMs === 0) {
            return { queued: true as const, ok: true as const, requestId, hostId: host.id, op: "kill_exec" as const }
          }
          const res = yield* Effect.promise(
            () =>
              new Promise<DesktopExecOpResult | null>((resolve) => {
                if (entry.result) {
                  resolve(entry.result)
                  return
                }
                let finished = false
                const done = (r: DesktopExecOpResult | null) => {
                  if (finished) return
                  finished = true
                  clearTimeout(timer)
                  resolve(r)
                }
                const timer = setTimeout(() => done(null), waitMs)
                entry.waiters.push((r) => done(r))
              })
          )
          if (res === null) {
            return yield* Effect.fail(new DesktopHostError("timeout", `Desktop kill_exec timed out after ${waitMs}ms.`, 504))
          }
          return res
        }),

      submitExecOpResult: (accountId, hostId, requestId, req) =>
        Effect.gen(function*() {
          const entry = execOps.get(requestId)
          if (!entry || entry.accountId !== accountId || entry.hostId !== hostId) {
            return yield* Effect.fail(new DesktopHostError("not_found", "Detached exec request not found.", 404))
          }
          const host = hosts.get(hostKey(accountId, hostId))
          if (host) host.lastSeenMs = Date.now()
          const out = clampText(req.stdout)
          const err = clampText(req.stderr)
          const res: DesktopExecOpResult = {
            ok: req.ok,
            requestId,
            hostId,
            op: entry.op.op,
            handle: req.handle ?? entry.op.handle ?? "",
            status: req.status,
            running: req.running ?? req.status === "running",
            exitCode: req.exitCode ?? null,
            stdout: out.text,
            stderr: err.text,
            cursor: req.cursor ?? 0,
            stderrCursor: req.stderrCursor ?? 0,
            logHead: req.logHead ?? 0,
            stderrHead: req.stderrHead ?? 0,
            hasMore: req.hasMore ?? false,
            eof: req.eof ?? false,
            reset: req.reset ?? false,
            pid: req.pid ?? 0,
            startedAtMs: req.startedAtMs ?? 0,
            endedAtMs: req.endedAtMs ?? 0,
            durationMs: req.durationMs ?? 0,
            ...(req.refusalCode !== undefined ? { refusalCode: req.refusalCode } : {}),
            ...(req.error !== undefined ? { error: req.error } : {})
          }
          entry.status = "completed"
          entry.result = res
          for (const w of entry.waiters) w(res)
          entry.waiters = []
          return { ok: true as const }
        }),

      dispatchControlCommand: (accountId, hostId, actor, req) =>
        Effect.gen(function*() {
          yield* requireOwnedHost(accountId, hostId)
          const now = Date.now()
          const commandId = makeId("ctrl")
          const cleanActor = actor.trim().slice(0, 128) || accountId
          const cleanReason = redactFleetSecrets((req.reason ?? "").trim()).slice(0, 512)
          const command: DesktopHostControlCommand = {
            commandId,
            action: req.action,
            actor: cleanActor,
            ...(req.manifest !== undefined ? { manifest: req.manifest } : {}),
            ...(req.manifestUrl !== undefined ? { manifestUrl: req.manifestUrl } : {}),
            ...(req.maxBytes !== undefined && Number.isFinite(req.maxBytes) && req.maxBytes > 0
              ? { maxBytes: Math.min(CONTROL_LOGS_MAX_BYTES, Math.floor(req.maxBytes)) }
              : {}),
            ...(req.drainTimeoutMs !== undefined && Number.isFinite(req.drainTimeoutMs) && req.drainTimeoutMs >= 0
              ? { drainTimeoutMs: Math.floor(req.drainTimeoutMs) }
              : {}),
            ...(cleanReason.length > 0 ? { reason: cleanReason } : {})
          }
          const audit: DesktopHostControlAuditEntry = {
            commandId,
            hostId,
            accountId,
            actor: cleanActor,
            action: req.action,
            reason: cleanReason,
            requestedAt: now,
            status: "queued"
          }
          const entry: MemControlCommand = {
            command,
            audit,
            result: null,
            waiters: []
          }
          controlCommands.set(commandId, entry)
          const key = hostKey(accountId, hostId)
          const q = queuedControlByHost.get(key) ?? []
          q.push(commandId)
          queuedControlByHost.set(key, q)
          const hist = controlHistoryByHost.get(key) ?? []
          hist.push(commandId)
          if (hist.length > 500) hist.splice(0, hist.length - 500)
          controlHistoryByHost.set(key, hist)
          pushAudit({
            accountId,
            hostId,
            grantId: "",
            requestId: commandId,
            action: `control_${req.action}`,
            command: cleanReason.slice(0, 240),
            cwd: cleanActor,
            outcome: "queued",
            refusalCode: "",
            exitCode: null,
            durationMs: null,
            createdAtMs: now
          })
          notifyPollers(key)

          const waitMs =
            req.waitMs !== undefined && Number.isFinite(req.waitMs) && req.waitMs > 0
              ? Math.min(30_000, Math.floor(req.waitMs))
              : 0
          if (waitMs === 0) {
            return {
              ok: true,
              commandId,
              status: entry.audit.status,
              command,
              audit: entry.audit
            }
          }
          const awaited = yield* Effect.promise(
            () =>
              new Promise<{ readonly audit: DesktopHostControlAuditEntry; readonly result: DesktopHostControlResult } | null>(
                (resolve) => {
                  if (entry.result) {
                    resolve({ audit: entry.audit, result: entry.result })
                    return
                  }
                  let finished = false
                  const done = (
                    val: { readonly audit: DesktopHostControlAuditEntry; readonly result: DesktopHostControlResult } | null
                  ) => {
                    if (finished) return
                    finished = true
                    clearTimeout(timer)
                    resolve(val)
                  }
                  const timer = setTimeout(() => done(null), waitMs)
                  entry.waiters.push((val) => done(val))
                }
              )
          )
          if (awaited === null) {
            return {
              ok: true,
              commandId,
              status: entry.audit.status,
              command,
              audit: entry.audit
            }
          }
          return {
            ok: awaited.result.ok,
            commandId,
            status: awaited.audit.status,
            command,
            audit: awaited.audit,
            result: awaited.result
          }
        }),

      submitControlResult: (accountId, hostId, commandId, req) =>
        Effect.gen(function*() {
          const entry = controlCommands.get(commandId)
          if (!entry || entry.audit.accountId !== accountId || entry.audit.hostId !== hostId) {
            return yield* Effect.fail(new DesktopHostError("not_found", `Control command '${commandId}' not found.`, 404))
          }
          const now = Date.now()
          const redactedLogs =
            req.logs !== undefined ? clampText(redactFleetSecrets(req.logs), CONTROL_LOGS_MAX_BYTES).text : undefined
          const redactedCrash =
            req.lastCrashSummary !== undefined
              ? redactFleetSecrets(req.lastCrashSummary.trim()).slice(0, 2048)
              : undefined
          const redactedError =
            req.error !== undefined ? redactFleetSecrets(req.error.trim()).slice(0, 1024) : undefined

          const host = hosts.get(hostKey(accountId, hostId))
          if (host) {
            if (req.daemonVersion !== undefined && req.daemonVersion.trim().length > 0) {
              host.daemonVersion = req.daemonVersion.trim().slice(0, 64)
            }
            if (req.stagedVersion !== undefined) {
              host.stagedVersion = req.stagedVersion.trim().slice(0, 64)
            }
            if (req.drainState !== undefined) host.drainState = req.drainState
            if (req.updateStatus !== undefined) host.updateStatus = req.updateStatus
            if (redactedCrash !== undefined) host.lastCrashSummary = redactedCrash
            host.lastSeenMs = now
            host.updatedAtMs = now
          }

          const result: DesktopHostControlResult = {
            ok: req.ok,
            commandId,
            action: req.action ?? entry.command.action,
            ...(req.outcome !== undefined ? { outcome: req.outcome.slice(0, 256) } : {}),
            ...(req.daemonVersion !== undefined && req.daemonVersion.trim().length > 0
              ? { daemonVersion: req.daemonVersion.trim().slice(0, 64) }
              : {}),
            ...(req.stagedVersion !== undefined ? { stagedVersion: req.stagedVersion.trim().slice(0, 64) } : {}),
            ...(req.drainState !== undefined ? { drainState: req.drainState } : {}),
            ...(req.updateStatus !== undefined ? { updateStatus: req.updateStatus } : {}),
            ...(redactedCrash !== undefined ? { lastCrashSummary: redactedCrash } : {}),
            ...(redactedLogs !== undefined ? { logs: redactedLogs } : {}),
            ...(redactedError !== undefined ? { error: redactedError } : {}),
            ...(req.auditTs !== undefined ? { auditTs: req.auditTs } : {})
          }

          const alreadyTerminal = entry.audit.status === "completed" || entry.audit.status === "failed"
          if (!alreadyTerminal) {
            const finalStatus: DesktopHostControlStatus = req.ok ? "completed" : "failed"
            entry.audit = {
              ...entry.audit,
              status: finalStatus,
              completedAt: now,
              ...(result.outcome !== undefined ? { outcome: result.outcome } : {}),
              ...(redactedError !== undefined ? { error: redactedError } : {}),
              ...(redactedLogs !== undefined ? { logs: redactedLogs } : {}),
              ...(req.auditTs !== undefined ? { auditTs: req.auditTs } : {})
            }
            entry.result = result
            pushAudit({
              accountId,
              hostId,
              grantId: "",
              requestId: commandId,
              action: `control_${result.action}`,
              command: entry.audit.reason.slice(0, 240),
              cwd: entry.audit.actor,
              outcome: result.outcome ?? finalStatus,
              refusalCode: req.ok ? "" : "failed",
              exitCode: req.ok ? 0 : 1,
              durationMs: Math.max(0, now - entry.audit.requestedAt),
              createdAtMs: now
            })
            for (const w of entry.waiters) w({ audit: entry.audit, result })
            entry.waiters = []
          }

          return {
            ok: true as const,
            audit: entry.audit,
            result: entry.result ?? result
          }
        }),

      listControlAudit: (accountId, hostId, opts) =>
        Effect.gen(function*() {
          yield* requireOwnedHost(accountId, hostId)
          const limit =
            opts?.limit !== undefined && Number.isFinite(opts.limit) && opts.limit > 0
              ? Math.min(200, Math.floor(opts.limit))
              : 50
          const hist = controlHistoryByHost.get(hostKey(accountId, hostId)) ?? []
          const entries: Array<DesktopHostControlAuditEntry> = []
          for (let i = hist.length - 1; i >= 0 && entries.length < limit; i--) {
            const cmd = controlCommands.get(hist[i]!)
            if (cmd) entries.push(cmd.audit)
          }
          return { hostId, entries }
        })
    })
  }

  static readonly layerMemory = Layer.sync(DesktopHostHub, () => DesktopHostHub.makeMemory())

  static readonly makeConvex = (client: ConvexAdminClientApi): DesktopHostHubApi => {
    interface ConvexDesktopHostDoc {
      readonly accountId: string
      readonly hostId: string
      readonly label: string
      readonly hostname: string
      readonly platform: string
      readonly arch: string
      readonly generation: number
      readonly epoch: number
      readonly workspaceRoots: ReadonlyArray<string>
      readonly capabilities: ReadonlyArray<string>
      readonly lastSeenMs: number
      readonly updatedMs: number
      readonly daemonVersion?: string | undefined
      readonly workerVersion?: string | undefined
      readonly stagedVersion?: string | undefined
      readonly drainState?: DesktopHostDrainState | undefined
      readonly diskFreeGb?: number | undefined
      readonly uptimeMs?: number | undefined
      readonly lastCrashSummary?: string | undefined
      readonly updateStatus?: DesktopHostUpdateStatus | undefined
      readonly activeRuns?: number | undefined
      readonly maxRuns?: number | undefined
    }

    interface ConvexDesktopExecOpDoc {
      readonly accountId: string
      readonly hostId: string
      readonly requestId: string
      readonly op: DesktopExecOpKind
      readonly grantId: string
      readonly epoch: number
      readonly status: "pending" | "claimed" | "completed"
      readonly command?: string | undefined
      readonly cwd?: string | undefined
      readonly timeoutMs?: number | undefined
      readonly handle?: string | undefined
      readonly cursor?: number | undefined
      readonly stderrCursor?: number | undefined
      readonly maxBytes?: number | undefined
      readonly createdMs: number
      readonly claimedMs?: number | undefined
      readonly completedMs?: number | undefined
      readonly resultOk?: boolean | undefined
      readonly resultHandle?: string | undefined
      readonly resultStatus?: string | undefined
      readonly resultRunning?: boolean | undefined
      readonly resultExitCode?: number | null | undefined
      readonly resultStdout?: string | undefined
      readonly resultStderr?: string | undefined
      readonly resultCursor?: number | undefined
      readonly resultStderrCursor?: number | undefined
      readonly resultLogHead?: number | undefined
      readonly resultStderrHead?: number | undefined
      readonly resultHasMore?: boolean | undefined
      readonly resultEof?: boolean | undefined
      readonly resultReset?: boolean | undefined
      readonly resultPid?: number | undefined
      readonly resultStartedAtMs?: number | undefined
      readonly resultEndedAtMs?: number | undefined
      readonly resultDurationMs?: number | undefined
      readonly resultRefusalCode?: string | null | undefined
      readonly resultError?: string | null | undefined
    }

    interface ConvexDesktopControlDoc {
      readonly accountId: string
      readonly hostId: string
      readonly commandId: string
      readonly actor: string
      readonly action: DesktopHostControlAction
      readonly reason: string
      readonly manifestJson?: string | undefined
      readonly manifestIsString?: boolean | undefined
      readonly manifestUrl?: string | undefined
      readonly maxBytes?: number | undefined
      readonly drainTimeoutMs?: number | undefined
      readonly status: DesktopHostControlStatus
      readonly requestedAt: number
      readonly dispatchedAt?: number | undefined
      readonly completedAt?: number | undefined
      readonly ok?: boolean | undefined
      readonly outcome?: string | undefined
      readonly daemonVersion?: string | undefined
      readonly stagedVersion?: string | undefined
      readonly drainState?: DesktopHostDrainState | undefined
      readonly updateStatus?: DesktopHostUpdateStatus | undefined
      readonly lastCrashSummary?: string | undefined
      readonly logs?: string | undefined
      readonly error?: string | undefined
      readonly auditTs?: number | undefined
    }

    interface ConvexDesktopGrantDoc {
      readonly accountId: string
      readonly hostId: string
      readonly grantId: string
      readonly epoch: number
      readonly rights: ReadonlyArray<DesktopHostRight>
      readonly workspaceRoots: ReadonlyArray<string>
      readonly issuedMs: number
      readonly expiresMs: number
      readonly revokedMs?: number | undefined
    }

    interface ConvexDesktopAuditDoc {
      readonly accountId: string
      readonly hostId: string
      readonly grantId: string
      readonly execId: string
      readonly action: string
      readonly command: string
      readonly cwd: string
      readonly outcome: string
      readonly refusalCode: string
      readonly exitCode: number | null
      readonly durationMs: number | null
      readonly createdMs: number
    }

    interface ConvexHostSummary {
      readonly host: ConvexDesktopHostDoc
      readonly online: boolean
      readonly activeGrants: ReadonlyArray<ConvexDesktopGrantDoc>
    }

    const mapConvexErr = (err: ConvexAdminError) =>
      new DesktopHostError("malformed", `DesktopHostHub Convex error: ${err.message}`, err.status)

    const docToGrant = (doc: ConvexDesktopGrantDoc): DesktopGrantRecord => ({
      id: doc.grantId,
      accountId: doc.accountId,
      hostId: doc.hostId,
      rights: [...doc.rights],
      workspaceRoots: [...doc.workspaceRoots],
      epoch: doc.epoch,
      issuedAtMs: doc.issuedMs,
      expiresAtMs: doc.expiresMs,
      revokedAtMs: doc.revokedMs ?? null
    })

    const hostDocToPresence = (
      doc: ConvexDesktopHostDoc,
      online: boolean,
      activeGrants: ReadonlyArray<DesktopGrantRecord>
    ): DesktopHostPresence => ({
      id: doc.hostId,
      accountId: doc.accountId,
      label: doc.label,
      hostname: doc.hostname,
      platform: doc.platform,
      arch: doc.arch,
      generation: doc.generation,
      epoch: doc.epoch,
      workspaceRoots: [...doc.workspaceRoots],
      capabilities: [...doc.capabilities],
      online,
      lastSeenMs: doc.lastSeenMs,
      updatedAtMs: doc.updatedMs,
      activeGrants,
      ...(doc.daemonVersion !== undefined ? { daemonVersion: doc.daemonVersion } : {}),
      ...(doc.workerVersion !== undefined ? { workerVersion: doc.workerVersion } : {}),
      ...(doc.stagedVersion !== undefined ? { stagedVersion: doc.stagedVersion } : {}),
      ...(doc.drainState !== undefined ? { drainState: doc.drainState } : {}),
      ...(doc.diskFreeGb !== undefined ? { diskFreeGb: doc.diskFreeGb } : {}),
      ...(doc.uptimeMs !== undefined ? { uptimeMs: doc.uptimeMs } : {}),
      ...(doc.lastCrashSummary !== undefined ? { lastCrashSummary: doc.lastCrashSummary } : {}),
      ...(doc.updateStatus !== undefined ? { updateStatus: doc.updateStatus } : {}),
      ...(doc.activeRuns !== undefined ? { activeRuns: doc.activeRuns } : {}),
      ...(doc.maxRuns !== undefined ? { maxRuns: doc.maxRuns } : {})
    })

    const summaryToPresence = (s: ConvexHostSummary): DesktopHostPresence =>
      hostDocToPresence(s.host, s.online, s.activeGrants.map(docToGrant))

    const docToPendingExecOp = (doc: ConvexDesktopExecOpDoc): DesktopPendingExecOp => ({
      requestId: doc.requestId,
      op: doc.op,
      grantId: doc.grantId,
      epoch: doc.epoch,
      ...(doc.command !== undefined ? { command: doc.command } : {}),
      ...(doc.cwd !== undefined ? { cwd: doc.cwd } : {}),
      ...(doc.timeoutMs !== undefined ? { timeoutMs: doc.timeoutMs } : {}),
      ...(doc.handle !== undefined ? { handle: doc.handle } : {}),
      ...(doc.cursor !== undefined ? { cursor: doc.cursor } : {}),
      ...(doc.stderrCursor !== undefined ? { stderrCursor: doc.stderrCursor } : {}),
      ...(doc.maxBytes !== undefined ? { maxBytes: doc.maxBytes } : {})
    })

    const docToExecOpResult = (doc: ConvexDesktopExecOpDoc): DesktopExecOpResult => ({
      ok: doc.resultOk ?? false,
      requestId: doc.requestId,
      hostId: doc.hostId,
      op: doc.op,
      handle: doc.resultHandle ?? doc.handle ?? "",
      status: doc.resultStatus ?? "failed",
      running: doc.resultRunning ?? false,
      exitCode: doc.resultExitCode ?? null,
      stdout: doc.resultStdout ?? "",
      stderr: doc.resultStderr ?? "",
      cursor: doc.resultCursor ?? 0,
      stderrCursor: doc.resultStderrCursor ?? 0,
      logHead: doc.resultLogHead ?? 0,
      stderrHead: doc.resultStderrHead ?? 0,
      hasMore: doc.resultHasMore ?? false,
      eof: doc.resultEof ?? false,
      reset: doc.resultReset ?? false,
      pid: doc.resultPid ?? 0,
      startedAtMs: doc.resultStartedAtMs ?? 0,
      endedAtMs: doc.resultEndedAtMs ?? 0,
      durationMs: doc.resultDurationMs ?? 0,
      ...(doc.resultRefusalCode !== undefined ? { refusalCode: doc.resultRefusalCode } : {}),
      ...(doc.resultError !== undefined ? { error: doc.resultError } : {})
    })

    const docToControlCommand = (doc: ConvexDesktopControlDoc): DesktopHostControlCommand => {
      let manifest: unknown = undefined
      if (doc.manifestJson !== undefined) {
        if (doc.manifestIsString) {
          manifest = doc.manifestJson
        } else {
          try {
            manifest = JSON.parse(doc.manifestJson)
          } catch {
            manifest = doc.manifestJson
          }
        }
      }
      return {
        commandId: doc.commandId,
        action: doc.action,
        actor: doc.actor,
        ...(manifest !== undefined ? { manifest } : {}),
        ...(doc.manifestUrl !== undefined ? { manifestUrl: doc.manifestUrl } : {}),
        ...(doc.maxBytes !== undefined ? { maxBytes: doc.maxBytes } : {}),
        ...(doc.drainTimeoutMs !== undefined ? { drainTimeoutMs: doc.drainTimeoutMs } : {}),
        ...(doc.reason.length > 0 ? { reason: doc.reason } : {})
      }
    }

    const docToControlAudit = (doc: ConvexDesktopControlDoc): DesktopHostControlAuditEntry => ({
      commandId: doc.commandId,
      hostId: doc.hostId,
      accountId: doc.accountId,
      actor: doc.actor,
      action: doc.action,
      reason: doc.reason,
      requestedAt: doc.requestedAt,
      status: doc.status,
      ...(doc.dispatchedAt !== undefined ? { dispatchedAt: doc.dispatchedAt } : {}),
      ...(doc.completedAt !== undefined ? { completedAt: doc.completedAt } : {}),
      ...(doc.outcome !== undefined ? { outcome: doc.outcome } : {}),
      ...(doc.error !== undefined ? { error: doc.error } : {}),
      ...(doc.logs !== undefined ? { logs: doc.logs } : {}),
      ...(doc.auditTs !== undefined ? { auditTs: doc.auditTs } : {})
    })

    const docToControlResult = (doc: ConvexDesktopControlDoc): DesktopHostControlResult => ({
      ok: doc.ok ?? doc.status === "completed",
      commandId: doc.commandId,
      action: doc.action,
      ...(doc.outcome !== undefined ? { outcome: doc.outcome } : {}),
      ...(doc.daemonVersion !== undefined ? { daemonVersion: doc.daemonVersion } : {}),
      ...(doc.stagedVersion !== undefined ? { stagedVersion: doc.stagedVersion } : {}),
      ...(doc.drainState !== undefined ? { drainState: doc.drainState } : {}),
      ...(doc.updateStatus !== undefined ? { updateStatus: doc.updateStatus } : {}),
      ...(doc.lastCrashSummary !== undefined ? { lastCrashSummary: doc.lastCrashSummary } : {}),
      ...(doc.logs !== undefined ? { logs: doc.logs } : {}),
      ...(doc.error !== undefined ? { error: doc.error } : {}),
      ...(doc.auditTs !== undefined ? { auditTs: doc.auditTs } : {})
    })

    const docToAudit = (doc: ConvexDesktopAuditDoc, idx: number): DesktopAuditEntry => ({
      id: idx + 1,
      accountId: doc.accountId,
      hostId: doc.hostId,
      grantId: doc.grantId,
      requestId: doc.execId,
      action: doc.action,
      command: doc.command,
      cwd: doc.cwd,
      outcome: doc.outcome,
      refusalCode: doc.refusalCode,
      exitCode: doc.exitCode,
      durationMs: doc.durationMs,
      createdAtMs: doc.createdMs
    })

    const docToPendingExec = (doc: ConvexDesktopExecDoc): DesktopPendingExec => ({
      requestId: doc.execId,
      hostId: doc.hostId,
      grantId: doc.grantId,
      epoch: doc.epoch,
      command: doc.command,
      cwd: doc.cwd,
      timeoutMs: doc.timeoutMs,
      createdAtMs: doc.createdMs
    })

    const recordAuditBestEffort = (entry: {
      readonly accountId: string
      readonly hostId: string
      readonly grantId: string
      readonly execId: string
      readonly action: string
      readonly command: string
      readonly cwd: string
      readonly outcome: string
      readonly refusalCode: string
      readonly exitCode: number | null
      readonly durationMs: number | null
      readonly createdMs?: number | undefined
    }) =>
      client
        .mutation("snapshots:recordDesktopAuditInternal", entry)
        .pipe(Effect.asVoid, Effect.catch(() => Effect.void))

    return attachDesktopWorkspaceMethods({
      mode: "convex",

      registerHost: (accountId, req) =>
        Effect.gen(function*() {
          const id = req.hostId.trim()
          if (!isValidHostId(id)) {
            return yield* Effect.fail(new DesktopHostError("malformed", "Invalid desktop hostId.", 400))
          }
          const roots = normalizeWorkspaceRoots(req.workspaceRoots)
          if (roots.length === 0) {
            return yield* Effect.fail(
              new DesktopHostError("malformed", "At least one absolute workspace root is required.", 400)
            )
          }
          const capabilities =
            req.capabilities && req.capabilities.length > 0 ? [...req.capabilities] : ["terminal"]
          const telemetryPatch = resolveFleetTelemetryFields({
            capabilities,
            daemonVersion: req.daemonVersion,
            workerVersion: req.workerVersion,
            stagedVersion: req.stagedVersion,
            drainState: req.drainState,
            diskFreeGb: req.diskFreeGb,
            uptimeMs: req.uptimeMs,
            lastCrashSummary: req.lastCrashSummary,
            updateStatus: req.updateStatus,
            activeRuns: req.activeRuns,
            maxRuns: req.maxRuns
          })
          const summary = yield* client
            .mutation<ConvexHostSummary>("snapshots:registerDesktopHostInternal", {
              accountId,
              hostId: id,
              label: (req.label ?? req.hostname ?? id.slice(0, 12)).trim().slice(0, 80),
              hostname: (req.hostname ?? "").trim().slice(0, 128),
              platform: (req.platform ?? "").trim().slice(0, 32),
              arch: (req.arch ?? "").trim().slice(0, 32),
              generation: Math.max(1, Math.floor(req.generation ?? 1)),
              workspaceRoots: [...roots],
              capabilities,
              ...telemetryPatch
            })
            .pipe(Effect.mapError(mapConvexErr))
          return summaryToPresence(summary)
        }),

      heartbeatHost: (accountId, hostId, req) =>
        Effect.gen(function*() {
          const telemetryPatch = resolveFleetTelemetryFields({
            capabilities: req.capabilities,
            daemonVersion: req.daemonVersion,
            workerVersion: req.workerVersion,
            stagedVersion: req.stagedVersion,
            drainState: req.drainState,
            diskFreeGb: req.diskFreeGb,
            uptimeMs: req.uptimeMs,
            lastCrashSummary: req.lastCrashSummary,
            updateStatus: req.updateStatus,
            activeRuns: req.activeRuns,
            maxRuns: req.maxRuns
          })
          const outcome = yield* client
            .mutation<{
              readonly ok: boolean
              readonly code?: DesktopRefusalCode | undefined
              readonly status: number
              readonly message: string
              readonly epoch: number
              readonly host: ConvexDesktopHostDoc | null
              readonly control: ConvexDesktopControlDoc | null
            }>("snapshots:heartbeatDesktopHostInternal", {
              accountId,
              hostId,
              ...(req.label !== undefined ? { label: req.label } : {}),
              ...(req.hostname !== undefined ? { hostname: req.hostname } : {}),
              ...(req.platform !== undefined ? { platform: req.platform } : {}),
              ...(req.arch !== undefined ? { arch: req.arch } : {}),
              ...(req.generation !== undefined ? { generation: req.generation } : {}),
              ...(req.workspaceRoots !== undefined ? { workspaceRoots: [...req.workspaceRoots] } : {}),
              ...(req.capabilities !== undefined ? { capabilities: [...req.capabilities] } : {}),
              ...telemetryPatch
            })
            .pipe(Effect.mapError(mapConvexErr))

          if (!outcome.ok || !outcome.host) {
            return yield* Effect.fail(
              new DesktopHostError(
                outcome.code ?? "not_found",
                outcome.message || "Desktop host not registered.",
                outcome.status || 404
              )
            )
          }
          const control = outcome.control ? docToControlCommand(outcome.control) : undefined
          return {
            ok: true as const,
            epoch: outcome.epoch,
            host: hostDocToPresence(outcome.host, true, []),
            ...(control !== undefined ? { control } : {})
          }
        }),

      issueGrant: (accountId, hostId, req) =>
        Effect.gen(function*() {
          const rights = canonicalizeRights(req.rights)
          const requestedRoots =
            req.workspaceRoots && req.workspaceRoots.length > 0
              ? [...normalizeWorkspaceRoots(req.workspaceRoots)]
              : undefined
          const outcome = yield* client
            .mutation<{
              readonly ok: boolean
              readonly code?: DesktopRefusalCode | undefined
              readonly status: number
              readonly message: string
              readonly grant: ConvexDesktopGrantDoc | null
            }>("snapshots:issueDesktopGrantInternal", {
              accountId,
              hostId,
              grantId: makeId("gr"),
              rights: [...rights],
              ...(requestedRoots !== undefined ? { workspaceRoots: requestedRoots } : {}),
              ttlMs: clampTtlMs(req.ttlSeconds)
            })
            .pipe(Effect.mapError(mapConvexErr))

          if (!outcome.ok || !outcome.grant) {
            return yield* Effect.fail(
              new DesktopHostError(
                outcome.code ?? "forbidden",
                outcome.message || "Failed to issue desktop grant.",
                outcome.status || 403
              )
            )
          }
          return docToGrant(outcome.grant)
        }),

      revokeHost: (accountId, hostId, req) =>
        Effect.gen(function*() {
          const outcome = yield* client
            .mutation<{
              readonly ok: boolean
              readonly code?: DesktopRefusalCode | undefined
              readonly status: number
              readonly message: string
              readonly hostId: string
              readonly epoch: number
              readonly revokedCount: number
            }>("snapshots:revokeDesktopHostInternal", {
              accountId,
              hostId,
              ...(req.grantId !== undefined ? { grantId: req.grantId } : {}),
              ...(req.reason !== undefined ? { reason: req.reason } : {})
            })
            .pipe(Effect.mapError(mapConvexErr))

          if (!outcome.ok) {
            return yield* Effect.fail(
              new DesktopHostError(
                outcome.code ?? "not_found",
                outcome.message || "Failed to revoke desktop host.",
                outcome.status || 404
              )
            )
          }
          return {
            hostId: outcome.hostId,
            epoch: outcome.epoch,
            revokedCount: outcome.revokedCount
          }
        }),

      listHosts: (accountId) =>
        client
          .query<{
            readonly hosts: ReadonlyArray<ConvexHostSummary>
            readonly audit: ReadonlyArray<ConvexDesktopAuditDoc>
          }>("snapshots:listDesktopHostsInternal", { accountId })
          .pipe(
            Effect.mapError(mapConvexErr),
            Effect.map((res) => ({
              hosts: res.hosts.map(summaryToPresence),
              audit: res.audit.map(docToAudit)
            }))
          ),

      pollPendingExec: (accountId, hostId, opts) =>
        Effect.gen(function*() {
          const waitMs = Math.max(0, Math.min(20_000, Math.floor(opts?.waitMs ?? 15_000)))
          const deadline = Date.now() + waitMs
          let delayMs = 100
          while (true) {
            const outcome = yield* client
              .mutation<{
                readonly ok: boolean
                readonly code?: DesktopRefusalCode | undefined
                readonly status: number
                readonly message: string
                readonly request: ConvexDesktopExecDoc | null
                readonly execOp?: ConvexDesktopExecOpDoc | null | undefined
                readonly control?: ConvexDesktopControlDoc | null | undefined
                readonly epoch: number
              }>("snapshots:claimNextDesktopExecInternal", {
                accountId,
                hostId,
                ...(opts?.draining !== undefined ? { draining: opts.draining } : {})
              })
              .pipe(Effect.mapError(mapConvexErr))

            if (!outcome.ok) {
              return yield* Effect.fail(
                new DesktopHostError(
                  outcome.code ?? "not_found",
                  outcome.message || "Desktop host not registered.",
                  outcome.status || 404
                )
              )
            }
            const execOp = outcome.execOp ? docToPendingExecOp(outcome.execOp) : undefined
            const control = outcome.control ? docToControlCommand(outcome.control) : undefined
            if (outcome.request !== null || execOp !== undefined || control !== undefined) {
              return {
                request: outcome.request !== null ? docToPendingExec(outcome.request) : null,
                epoch: outcome.epoch,
                ...(execOp !== undefined ? { execOp } : {}),
                ...(control !== undefined ? { control } : {})
              }
            }
            const remaining = deadline - Date.now()
            if (remaining <= 0) {
              return { request: null, epoch: outcome.epoch }
            }
            yield* sleepMs(Math.min(delayMs, remaining))
            delayMs = Math.min(400, Math.floor(delayMs * 1.4))
          }
        }),

      submitExecResult: (accountId, hostId, requestId, req) =>
        Effect.gen(function*() {
          const out = clampText(req.stdout)
          const err = clampText(req.stderr)
          const updated = yield* client
            .mutation<boolean>("snapshots:completeDesktopExecInternal", {
              accountId,
              hostId,
              execId: requestId,
              status: req.status,
              exitCode: req.exitCode ?? null,
              signal: req.signal ?? null,
              stdout: out.text,
              stderr: err.text,
              truncated: Boolean(req.truncated || out.truncated || err.truncated),
              ...(req.durationMs !== undefined ? { durationMs: req.durationMs } : {}),
              ...(req.refusalCode !== undefined && req.refusalCode !== null
                ? { refusalCode: req.refusalCode }
                : {}),
              ...(req.error !== undefined && req.error !== null ? { error: req.error } : {})
            })
            .pipe(Effect.mapError(mapConvexErr))

          if (!updated) {
            return yield* Effect.fail(
              new DesktopHostError("not_found", "Execution request not found.", 404)
            )
          }
          return { ok: true }
        }),

      execCommand: (accountId, req) =>
        Effect.gen(function*() {
          const command = req.command.trim()
          if (command.length === 0 || command.length > 16_384) {
            return yield* Effect.fail(
              new DesktopHostError("malformed", "Command must be 1..16384 characters.", 400)
            )
          }
          const now = Date.now()

          const listed = yield* client
            .query<{
              readonly hosts: ReadonlyArray<ConvexHostSummary>
              readonly audit: ReadonlyArray<ConvexDesktopAuditDoc>
            }>("snapshots:listDesktopHostsInternal", { accountId })
            .pipe(Effect.mapError(mapConvexErr))

          const presenceHosts = listed.hosts.map(summaryToPresence)
          const resolved = resolveDesktopHostSelector(presenceHosts, req.hostId)
          if (!resolved.ok) {
            const isAmbiguous = resolved.reason === "ambiguous"
            const names = resolved.candidates
              .map((c) => `${c.label || c.hostname || c.id.slice(0, 12)} (${c.id.slice(0, 12)})`)
              .join(", ")
            const code: DesktopRefusalCode = isAmbiguous ? "malformed" : "offline"
            const msg = isAmbiguous
              ? `Ambiguous desktop host selector '${req.hostId ?? ""}'. Matching hosts: ${names}.`
              : presenceHosts.length > 0 && req.hostId
                ? `Desktop host '${req.hostId}' not found. Available hosts: ${names}.`
                : "No connected desktop host found for this account."
            yield* recordAuditBestEffort({
              accountId,
              hostId: req.hostId ?? "",
              grantId: req.grantId ?? "",
              execId: "",
              action: "refuse",
              command,
              cwd: req.cwd ?? "",
              outcome: "refused",
              refusalCode: code,
              exitCode: null,
              durationMs: 0,
              createdMs: now
            })
            return yield* Effect.fail(new DesktopHostError(code, msg, isAmbiguous ? 400 : 503))
          }

          const host = resolved.host
          const explicitGrantId = (req.grantId ?? "").trim()
          const matchedGrant =
            explicitGrantId.length > 0
              ? (host.activeGrants.find((g) => g.id === explicitGrantId) ?? null)
              : (host.activeGrants.find((g) => g.rights.includes("terminal")) ??
                host.activeGrants[0] ??
                null)
          const targetGrantId = explicitGrantId || matchedGrant?.id || ""

          const resolvedCwdRaw =
            req.cwd && req.cwd.trim().length > 0
              ? req.cwd.trim()
              : (matchedGrant?.workspaceRoots[0] ?? host.workspaceRoots[0] ?? "")
          const normCwd = normalizePosixPath(resolvedCwdRaw)
          if (!normCwd) {
            yield* recordAuditBestEffort({
              accountId,
              hostId: host.id,
              grantId: targetGrantId,
              execId: "",
              action: "refuse",
              command,
              cwd: resolvedCwdRaw,
              outcome: "refused",
              refusalCode: "outside_workspace",
              exitCode: null,
              durationMs: 0,
              createdMs: now
            })
            return yield* Effect.fail(
              new DesktopHostError(
                "outside_workspace",
                "Working directory must be an absolute path inside an admitted workspace root.",
                403
              )
            )
          }

          const timeoutMs = clampExecTimeoutMs(req.timeoutMs)
          const requestId = makeId("req")
          const enqueued = yield* client
            .mutation<{
              readonly ok: boolean
              readonly code?: DesktopRefusalCode | undefined
              readonly status: number
              readonly message: string
              readonly exec: ConvexDesktopExecDoc | null
            }>("snapshots:enqueueDesktopExecInternal", {
              accountId,
              hostId: host.id,
              grantId: targetGrantId,
              execId: requestId,
              ...(req.epoch !== undefined ? { epoch: req.epoch } : {}),
              command,
              cwd: normCwd,
              timeoutMs
            })
            .pipe(Effect.mapError(mapConvexErr))

          if (!enqueued.ok || !enqueued.exec) {
            const refusalCode = enqueued.code ?? "forbidden"
            yield* recordAuditBestEffort({
              accountId,
              hostId: host.id,
              grantId: targetGrantId,
              execId: "",
              action: "refuse",
              command,
              cwd: normCwd,
              outcome: "refused",
              refusalCode,
              exitCode: null,
              durationMs: 0,
              createdMs: now
            })
            return yield* Effect.fail(
              new DesktopHostError(
                refusalCode,
                enqueued.message || "Desktop host execution refused.",
                enqueued.status || 403
              )
            )
          }

          // Reactive Convex wait (replaces the 150ms SQL poll loop!)
          const completed = yield* client
            .watchDesktopExec({
              accountId,
              execId: requestId,
              timeoutMs: timeoutMs + 5_000
            })
            .pipe(Effect.mapError(mapConvexErr))

          if (completed === null) {
            const errMsg = `Desktop command timed out after ${timeoutMs}ms`
            yield* client
              .mutation("snapshots:timeoutDesktopExecInternal", {
                accountId,
                execId: requestId,
                error: errMsg
              })
              .pipe(Effect.asVoid, Effect.catch(() => Effect.void))
            yield* recordAuditBestEffort({
              accountId,
              hostId: host.id,
              grantId: enqueued.exec.grantId,
              execId: requestId,
              action: "exec",
              command,
              cwd: normCwd,
              outcome: "timeout",
              refusalCode: "timeout",
              exitCode: null,
              durationMs: Date.now() - now,
              createdMs: Date.now()
            })
            return yield* Effect.fail(new DesktopHostError("timeout", `${errMsg}.`, 504))
          }

          const finalStatus =
            completed.status === "completed" ||
            completed.status === "failed" ||
            completed.status === "refused" ||
            completed.status === "timeout"
              ? completed.status
              : "failed"

          const res: DesktopExecResult = {
            requestId: completed.execId,
            hostId: completed.hostId,
            grantId: completed.grantId,
            epoch: completed.epoch,
            status: finalStatus,
            exitCode: completed.exitCode,
            signal: completed.signal,
            stdout: completed.stdout,
            stderr: completed.stderr,
            truncated: completed.truncated,
            durationMs: completed.durationMs ?? Math.max(0, Date.now() - now),
            refusalCode: completed.refusalCode ?? null,
            error: completed.error ?? null
          }

          yield* recordAuditBestEffort({
            accountId,
            hostId: host.id,
            grantId: res.grantId,
            execId: requestId,
            action: "exec",
            command,
            cwd: normCwd,
            outcome: res.status,
            refusalCode: res.refusalCode ?? "",
            exitCode: res.exitCode,
            durationMs: res.durationMs,
            createdMs: Date.now()
          })

          if (res.status === "refused") {
            return yield* Effect.fail(
              new DesktopHostError(
                res.refusalCode ?? "forbidden",
                res.error || res.stderr || "Desktop host refused command.",
                403
              )
            )
          }
          if (res.status === "timeout") {
            return yield* Effect.fail(
              new DesktopHostError("timeout", res.error || "Desktop command timed out.", 504)
            )
          }
          return res
        }),

      startExecOp: (accountId, hostId, req) =>
        Effect.gen(function*() {
          const command = req.command.trim()
          if (command.length === 0 || command.length > 16_384) {
            return yield* Effect.fail(
              new DesktopHostError("malformed", "Command must be 1..16384 characters.", 400)
            )
          }
          let grantId = (req.grantId ?? "").trim()
          if (grantId.length === 0) {
            const listed = yield* client
              .query<{
                readonly hosts: ReadonlyArray<ConvexHostSummary>
                readonly audit: ReadonlyArray<ConvexDesktopAuditDoc>
              }>("snapshots:listDesktopHostsInternal", { accountId })
              .pipe(Effect.mapError(mapConvexErr))
            const hostSummary = listed.hosts.find((s) => s.host.hostId === hostId)
            const matched =
              hostSummary?.activeGrants.find((g) => g.rights.includes("terminal")) ??
              hostSummary?.activeGrants[0]
            grantId = matched?.grantId ?? ""
          }
          const requestId = makeId("xop")
          const timeoutMs = clampDetachedTimeoutMs(req.timeoutMs)
          const enqueued = yield* client
            .mutation<{
              readonly ok: boolean
              readonly code?: DesktopRefusalCode | undefined
              readonly status: number
              readonly message: string
              readonly execOp: ConvexDesktopExecOpDoc | null
            }>("snapshots:enqueueDesktopExecOpInternal", {
              accountId,
              hostId,
              requestId,
              op: "start_exec",
              grantId,
              ...(req.epoch !== undefined ? { epoch: req.epoch } : {}),
              command,
              ...(req.cwd !== undefined ? { cwd: req.cwd } : {}),
              ...(timeoutMs !== undefined ? { timeoutMs } : {}),
              ...(req.handle !== undefined && req.handle.trim().length > 0 ? { handle: req.handle.trim() } : {})
            })
            .pipe(Effect.mapError(mapConvexErr))

          if (!enqueued.ok || !enqueued.execOp) {
            return yield* Effect.fail(
              new DesktopHostError(
                enqueued.code ?? "forbidden",
                enqueued.message || "Desktop host refused start_exec.",
                enqueued.status || 403
              )
            )
          }

          const waitMs = Math.max(0, Math.min(60_000, Math.floor(req.waitMs ?? 15_000)))
          if (waitMs === 0) {
            return { queued: true as const, ok: true as const, requestId, hostId, op: "start_exec" as const }
          }
          const deadline = Date.now() + waitMs
          let delayMs = 50
          while (true) {
            const doc = yield* client
              .query<ConvexDesktopExecOpDoc | null>("snapshots:getDesktopExecOpInternal", {
                accountId,
                requestId
              })
              .pipe(Effect.mapError(mapConvexErr))
            if (doc !== null && doc.status === "completed") {
              const res = docToExecOpResult(doc)
              if (res.status === "refused") {
                const code = normalizeRefusalCode(res.refusalCode)
                return yield* Effect.fail(
                  new DesktopHostError(code, res.error || "Desktop host refused start_exec.", code === "draining" ? 409 : 403)
                )
              }
              return res
            }
            const remaining = deadline - Date.now()
            if (remaining <= 0) {
              return yield* Effect.fail(new DesktopHostError("timeout", `Desktop start_exec timed out after ${waitMs}ms.`, 504))
            }
            yield* sleepMs(Math.min(delayMs, remaining))
            delayMs = Math.min(250, Math.floor(delayMs * 1.4))
          }
        }),

      pollExecOp: (accountId, hostId, req) =>
        Effect.gen(function*() {
          const handle = req.handle.trim()
          if (handle.length === 0) {
            return yield* Effect.fail(new DesktopHostError("malformed", "handle is required.", 400))
          }
          const opKind: DesktopExecOpKind = req.stream ? "stream_exec" : "poll_exec"
          const requestId = makeId("xop")
          const enqueued = yield* client
            .mutation<{
              readonly ok: boolean
              readonly code?: DesktopRefusalCode | undefined
              readonly status: number
              readonly message: string
              readonly execOp: ConvexDesktopExecOpDoc | null
            }>("snapshots:enqueueDesktopExecOpInternal", {
              accountId,
              hostId,
              requestId,
              op: opKind,
              grantId: (req.grantId ?? "").trim(),
              ...(req.epoch !== undefined ? { epoch: req.epoch } : {}),
              handle,
              ...(req.cursor !== undefined && Number.isFinite(req.cursor) ? { cursor: Math.max(0, Math.floor(req.cursor)) } : {}),
              ...(req.stderrCursor !== undefined && Number.isFinite(req.stderrCursor)
                ? { stderrCursor: Math.max(0, Math.floor(req.stderrCursor)) }
                : {}),
              ...(req.maxBytes !== undefined && Number.isFinite(req.maxBytes) && req.maxBytes > 0
                ? { maxBytes: Math.min(NIP_TERM_MAX_OUTPUT_BYTES, Math.floor(req.maxBytes)) }
                : {})
            })
            .pipe(Effect.mapError(mapConvexErr))

          if (!enqueued.ok || !enqueued.execOp) {
            return yield* Effect.fail(
              new DesktopHostError(
                enqueued.code ?? "forbidden",
                enqueued.message || `Desktop host refused ${opKind}.`,
                enqueued.status || 403
              )
            )
          }

          const waitMs = Math.max(0, Math.min(60_000, Math.floor(req.waitMs ?? 15_000)))
          if (waitMs === 0) {
            return { queued: true as const, ok: true as const, requestId, hostId, op: opKind }
          }
          const deadline = Date.now() + waitMs
          let delayMs = 50
          while (true) {
            const doc = yield* client
              .query<ConvexDesktopExecOpDoc | null>("snapshots:getDesktopExecOpInternal", {
                accountId,
                requestId
              })
              .pipe(Effect.mapError(mapConvexErr))
            if (doc !== null && doc.status === "completed") {
              return docToExecOpResult(doc)
            }
            const remaining = deadline - Date.now()
            if (remaining <= 0) {
              return yield* Effect.fail(new DesktopHostError("timeout", `Desktop ${opKind} timed out after ${waitMs}ms.`, 504))
            }
            yield* sleepMs(Math.min(delayMs, remaining))
            delayMs = Math.min(250, Math.floor(delayMs * 1.4))
          }
        }),

      killExecOp: (accountId, hostId, req) =>
        Effect.gen(function*() {
          const handle = req.handle.trim()
          if (handle.length === 0) {
            return yield* Effect.fail(new DesktopHostError("malformed", "handle is required.", 400))
          }
          const requestId = makeId("xop")
          const enqueued = yield* client
            .mutation<{
              readonly ok: boolean
              readonly code?: DesktopRefusalCode | undefined
              readonly status: number
              readonly message: string
              readonly execOp: ConvexDesktopExecOpDoc | null
            }>("snapshots:enqueueDesktopExecOpInternal", {
              accountId,
              hostId,
              requestId,
              op: "kill_exec",
              grantId: (req.grantId ?? "").trim(),
              ...(req.epoch !== undefined ? { epoch: req.epoch } : {}),
              handle
            })
            .pipe(Effect.mapError(mapConvexErr))

          if (!enqueued.ok || !enqueued.execOp) {
            return yield* Effect.fail(
              new DesktopHostError(
                enqueued.code ?? "forbidden",
                enqueued.message || "Desktop host refused kill_exec.",
                enqueued.status || 403
              )
            )
          }

          const waitMs = Math.max(0, Math.min(60_000, Math.floor(req.waitMs ?? 15_000)))
          if (waitMs === 0) {
            return { queued: true as const, ok: true as const, requestId, hostId, op: "kill_exec" as const }
          }
          const deadline = Date.now() + waitMs
          let delayMs = 50
          while (true) {
            const doc = yield* client
              .query<ConvexDesktopExecOpDoc | null>("snapshots:getDesktopExecOpInternal", {
                accountId,
                requestId
              })
              .pipe(Effect.mapError(mapConvexErr))
            if (doc !== null && doc.status === "completed") {
              return docToExecOpResult(doc)
            }
            const remaining = deadline - Date.now()
            if (remaining <= 0) {
              return yield* Effect.fail(new DesktopHostError("timeout", `Desktop kill_exec timed out after ${waitMs}ms.`, 504))
            }
            yield* sleepMs(Math.min(delayMs, remaining))
            delayMs = Math.min(250, Math.floor(delayMs * 1.4))
          }
        }),

      submitExecOpResult: (accountId, hostId, requestId, req) =>
        Effect.gen(function*() {
          const out = clampText(req.stdout)
          const err = clampText(req.stderr)
          const updated = yield* client
            .mutation<boolean>("snapshots:completeDesktopExecOpInternal", {
              accountId,
              hostId,
              requestId,
              ok: req.ok,
              ...(req.handle !== undefined ? { handle: req.handle } : {}),
              status: req.status,
              ...(req.running !== undefined ? { running: req.running } : {}),
              ...(req.exitCode !== undefined ? { exitCode: req.exitCode } : {}),
              stdout: out.text,
              stderr: err.text,
              ...(req.cursor !== undefined ? { cursor: req.cursor } : {}),
              ...(req.stderrCursor !== undefined ? { stderrCursor: req.stderrCursor } : {}),
              ...(req.logHead !== undefined ? { logHead: req.logHead } : {}),
              ...(req.stderrHead !== undefined ? { stderrHead: req.stderrHead } : {}),
              ...(req.hasMore !== undefined ? { hasMore: req.hasMore } : {}),
              ...(req.eof !== undefined ? { eof: req.eof } : {}),
              ...(req.reset !== undefined ? { reset: req.reset } : {}),
              ...(req.pid !== undefined ? { pid: req.pid } : {}),
              ...(req.startedAtMs !== undefined ? { startedAtMs: req.startedAtMs } : {}),
              ...(req.endedAtMs !== undefined ? { endedAtMs: req.endedAtMs } : {}),
              ...(req.durationMs !== undefined ? { durationMs: req.durationMs } : {}),
              ...(req.refusalCode !== undefined ? { refusalCode: req.refusalCode } : {}),
              ...(req.error !== undefined ? { error: req.error } : {})
            })
            .pipe(Effect.mapError(mapConvexErr))

          if (!updated) {
            return yield* Effect.fail(
              new DesktopHostError("not_found", "Detached exec request not found.", 404)
            )
          }
          return { ok: true as const }
        }),

      dispatchControlCommand: (accountId, hostId, actor, req) =>
        Effect.gen(function*() {
          const commandId = makeId("ctrl")
          const cleanActor = actor.trim().slice(0, 128) || accountId
          const cleanReason = redactFleetSecrets((req.reason ?? "").trim()).slice(0, 512)
          let manifestJson: string | undefined
          let manifestIsString: boolean | undefined
          if (req.manifest !== undefined) {
            if (typeof req.manifest === "string") {
              manifestJson = req.manifest
              manifestIsString = true
            } else {
              manifestJson = JSON.stringify(req.manifest)
              manifestIsString = false
            }
          }
          const outcome = yield* client
            .mutation<{
              readonly ok: boolean
              readonly code?: DesktopRefusalCode | undefined
              readonly status: number
              readonly message: string
              readonly command: ConvexDesktopControlDoc | null
            }>("snapshots:enqueueDesktopControlInternal", {
              accountId,
              hostId,
              commandId,
              actor: cleanActor,
              action: req.action,
              reason: cleanReason,
              ...(manifestJson !== undefined ? { manifestJson } : {}),
              ...(manifestIsString !== undefined ? { manifestIsString } : {}),
              ...(req.manifestUrl !== undefined ? { manifestUrl: req.manifestUrl } : {}),
              ...(req.maxBytes !== undefined && Number.isFinite(req.maxBytes) && req.maxBytes > 0
                ? { maxBytes: Math.min(CONTROL_LOGS_MAX_BYTES, Math.floor(req.maxBytes)) }
                : {}),
              ...(req.drainTimeoutMs !== undefined && Number.isFinite(req.drainTimeoutMs) && req.drainTimeoutMs >= 0
                ? { drainTimeoutMs: Math.floor(req.drainTimeoutMs) }
                : {})
            })
            .pipe(Effect.mapError(mapConvexErr))

          if (!outcome.ok || !outcome.command) {
            return yield* Effect.fail(
              new DesktopHostError(
                outcome.code ?? "forbidden",
                outcome.message || "Failed to enqueue control command.",
                outcome.status || 403
              )
            )
          }

          const initialCommand = docToControlCommand(outcome.command)
          let latestDoc = outcome.command
          const waitMs =
            req.waitMs !== undefined && Number.isFinite(req.waitMs) && req.waitMs > 0
              ? Math.min(30_000, Math.floor(req.waitMs))
              : 0
          if (waitMs > 0) {
            const deadline = Date.now() + waitMs
            let delayMs = 50
            while (true) {
              const doc = yield* client
                .query<ConvexDesktopControlDoc | null>("snapshots:getDesktopControlInternal", {
                  accountId,
                  commandId
                })
                .pipe(Effect.mapError(mapConvexErr))
              if (doc !== null) {
                latestDoc = doc
                if (doc.status === "completed" || doc.status === "failed") {
                  const res = docToControlResult(doc)
                  return {
                    ok: res.ok,
                    commandId,
                    status: doc.status,
                    command: initialCommand,
                    audit: docToControlAudit(doc),
                    result: res
                  }
                }
              }
              const remaining = deadline - Date.now()
              if (remaining <= 0) break
              yield* sleepMs(Math.min(delayMs, remaining))
              delayMs = Math.min(250, Math.floor(delayMs * 1.4))
            }
          }

          return {
            ok: true,
            commandId,
            status: latestDoc.status,
            command: initialCommand,
            audit: docToControlAudit(latestDoc)
          }
        }),

      submitControlResult: (accountId, hostId, commandId, req) =>
        Effect.gen(function*() {
          const outcome = yield* client
            .mutation<{
              readonly ok: boolean
              readonly code?: DesktopRefusalCode | undefined
              readonly status: number
              readonly message: string
              readonly command: ConvexDesktopControlDoc | null
            }>("snapshots:completeDesktopControlInternal", {
              accountId,
              hostId,
              commandId,
              ok: req.ok,
              ...(req.action !== undefined ? { action: req.action } : {}),
              ...(req.outcome !== undefined ? { outcome: req.outcome } : {}),
              ...(req.daemonVersion !== undefined ? { daemonVersion: req.daemonVersion } : {}),
              ...(req.stagedVersion !== undefined ? { stagedVersion: req.stagedVersion } : {}),
              ...(req.drainState !== undefined ? { drainState: req.drainState } : {}),
              ...(req.updateStatus !== undefined ? { updateStatus: req.updateStatus } : {}),
              ...(req.lastCrashSummary !== undefined ? { lastCrashSummary: req.lastCrashSummary } : {}),
              ...(req.logs !== undefined ? { logs: req.logs } : {}),
              ...(req.error !== undefined ? { error: req.error } : {}),
              ...(req.auditTs !== undefined ? { auditTs: req.auditTs } : {})
            })
            .pipe(Effect.mapError(mapConvexErr))

          if (!outcome.ok || !outcome.command) {
            return yield* Effect.fail(
              new DesktopHostError(
                outcome.code ?? "not_found",
                outcome.message || `Control command '${commandId}' not found.`,
                outcome.status || 404
              )
            )
          }
          return {
            ok: true as const,
            audit: docToControlAudit(outcome.command),
            result: docToControlResult(outcome.command)
          }
        }),

      listControlAudit: (accountId, hostId, opts) =>
        Effect.gen(function*() {
          const outcome = yield* client
            .query<{
              readonly ok: boolean
              readonly code?: DesktopRefusalCode | undefined
              readonly status: number
              readonly message: string
              readonly entries: ReadonlyArray<ConvexDesktopControlDoc>
            }>("snapshots:listDesktopControlAuditInternal", {
              accountId,
              hostId,
              ...(opts?.limit !== undefined ? { limit: opts.limit } : {})
            })
            .pipe(Effect.mapError(mapConvexErr))

          if (!outcome.ok) {
            return yield* Effect.fail(
              new DesktopHostError(
                outcome.code ?? "forbidden",
                outcome.message || "Failed to list control audit.",
                outcome.status || 403
              )
            )
          }
          return {
            hostId,
            entries: outcome.entries.map(docToControlAudit)
          }
        })
    })
  }

  static readonly layerConvex = (
    config: ConvexAdminClientConfig
  ): Layer.Layer<DesktopHostHub> =>
    Layer.effect(
      DesktopHostHub,
      Effect.gen(function*() {
        let mintAccountToken = config.mintAccountToken
        if (mintAccountToken === undefined) {
          const syncTokensOpt = yield* Effect.serviceOption(SyncTokenService)
          if (syncTokensOpt._tag === "Some") {
            mintAccountToken = makeSyncTokenMinter(syncTokensOpt.value)
          }
        }
        return DesktopHostHub.makeConvex(
          ConvexAdminClient.make({
            ...config,
            ...(mintAccountToken !== undefined ? { mintAccountToken } : {})
          })
        )
      })
    )

  static readonly layerFromEnv = Layer.unwrap(
    Effect.sync(() => {
      const convex = resolveConvexAdminEnv()
      if (convex !== null) {
        return DesktopHostHub.layerConvex(convex)
      }
      return DesktopHostHub.layerMemory
    })
  )
}
