/**
 * Layer 8 — Managed Background Daemon Server (`PsionicDaemonServer`), now a thin
 * Effect v4 adapter over `@openagentsinc/agent/server` (`ServerProcess.start` +
 * `SessionHost` + `EventFeed` + `0o600` `service.json`, `Wave 4A` / `#14808`).
 *
 * Zero raw `node:http` server code.
 */
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Scope from "effect/Scope"
import {
  SERVICE_SCHEMA_VERSION,
  ServerProcess,
  readServiceRegistrationSync,
  resolveDefaultPsionicServiceDir,
  resolveServiceFilePath,
  writeServiceRegistrationAtomicSync,
  type StartedServerProcess
} from "@openagentsinc/agent/server/index.ts"
import type { SessionLogEntry, SessionSummaryInfo } from "@openagentsinc/agent/protocol/index.ts"
import { acquireLocalPsionicParentBinding } from "../chat/localPsionic.ts"
import type { AgentPermissionMode, ToolApprovalRequest } from "../chat/permissions.ts"
import type { ChatEndpoint, ChatTurnEvent } from "../chat/provider.ts"
import type { ChatSessionOptions } from "../chat/session.ts"
import type { WorkspaceTool } from "../tools/workspaceTools.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"
import {
  makeChatSessionDriver,
  type DaemonSessionFactory,
  type DaemonSessionFactoryContext
} from "./sessionDriver.ts"
import {
  DAEMON_SCHEMA_VERSION,
  type CreateManagedSessionInput,
  type DaemonLogsResponse,
  type DaemonPendingApproval,
  type DaemonSessionEvent,
  type DaemonSessionEventType,
  type DaemonStateFile,
  type ManagedSessionInfo,
  type RemoveSessionResponse,
  type RespondApprovalInput,
  type RespondApprovalResponse,
  type SendDaemonPromptInput,
  type SendDaemonPromptResponse
} from "./types.ts"

export type { DaemonSessionFactory, DaemonSessionFactoryContext }

export interface PsionicDaemonServerOptions {
  readonly daemonDir?: string | undefined
  readonly port?: number | undefined
  readonly token?: string | undefined
  readonly maxEventBufferSize?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly sessionFactory?: DaemonSessionFactory | undefined
  readonly defaultEndpoint?: ChatEndpoint | undefined
  readonly defaultSessionOptions?: ChatSessionOptions | undefined
  readonly defaultTools?: ReadonlyArray<WorkspaceTool> | undefined
}

export function resolveDefaultDaemonDir(homeDir: string = os.homedir()): string {
  const envOverride = process.env["PSIONIC_DAEMON_DIR"]?.trim()
  if (envOverride && envOverride.length > 0) {
    return path.resolve(envOverride)
  }
  return resolveDefaultPsionicServiceDir(homeDir)
}

export function getDaemonStateFilePath(daemonDir?: string): string {
  if (daemonDir && daemonDir.trim().length > 0) {
    return resolveServiceFilePath({ serviceDir: daemonDir })
  }
  return resolveServiceFilePath()
}

export function readDaemonStateFile(daemonDir?: string): DaemonStateFile | undefined {
  const filePath = getDaemonStateFilePath(daemonDir)
  const reg = readServiceRegistrationSync(filePath)
  if (!reg) return undefined
  return {
    schemaVersion: DAEMON_SCHEMA_VERSION,
    pid: reg.pid,
    host: "127.0.0.1",
    port: reg.port,
    url: reg.url,
    token: reg.token,
    version: reg.version,
    startedAt: reg.startedAt
  }
}

export function writeDaemonStateFile(daemonDir: string, state: DaemonStateFile): string {
  const filePath = getDaemonStateFilePath(daemonDir)
  return writeServiceRegistrationAtomicSync(filePath, {
    schemaVersion: SERVICE_SCHEMA_VERSION,
    id: `srv_${state.pid}`,
    version: state.version,
    host: state.host,
    port: state.port,
    url: state.url,
    pid: state.pid,
    token: state.token,
    startedAt: state.startedAt
  })
}

export function toManagedSessionInfo(summary: SessionSummaryInfo): ManagedSessionInfo {
  return {
    id: summary.id,
    status: summary.status,
    cwd: summary.cwd,
    model: summary.model,
    provider: summary.provider,
    baseUrl: summary.baseUrl,
    permissionMode: (summary.permissionMode as AgentPermissionMode) || "auto",
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
    turns: summary.turns,
    respawnCount: summary.respawnCount,
    latestSeq: summary.latestSeq,
    oldestBufferedSeq: summary.oldestBufferedSeq,
    bufferedEventCount: summary.bufferedEventCount,
    subscriberCount: summary.subscriberCount,
    pendingApprovals: summary.pendingApprovals.map(
      (p): DaemonPendingApproval => ({
        approvalId: p.approvalID,
        sessionId: p.sessionID,
        request: {
          toolName: p.toolName,
          summary: p.summary,
          rawArgs: p.rawArgs,
          ...(p.reason !== undefined ? { reason: p.reason } : {})
        } satisfies ToolApprovalRequest,
        createdAt: p.createdAt
      })
    ),
    ...(summary.lastError !== undefined ? { lastError: summary.lastError } : {})
  }
}

export function toDaemonSessionEvent(entry: SessionLogEntry): DaemonSessionEvent {
  const eventType = (
    entry.type === "session_rewound" ? "turn_event" : entry.type
  ) as DaemonSessionEventType
  return {
    seq: entry.seq,
    sessionId: entry.sessionID,
    timestamp: entry.timestamp,
    type: eventType,
    ...(entry.turnNumber !== undefined ? { turnNumber: entry.turnNumber } : {}),
    ...(entry.prompt !== undefined ? { prompt: entry.prompt } : {}),
    ...(entry.event !== undefined ? { event: entry.event as ChatTurnEvent } : {}),
    ...(entry.approval !== undefined
      ? {
          approval: {
            approvalId: entry.approval.approvalID,
            sessionId: entry.approval.sessionID,
            request: {
              toolName: entry.approval.toolName,
              summary: entry.approval.summary,
              rawArgs: entry.approval.rawArgs,
              ...(entry.approval.reason !== undefined ? { reason: entry.approval.reason } : {})
            },
            createdAt: entry.approval.createdAt
          }
        }
      : {}),
    ...(entry.approvalID !== undefined ? { approvalId: entry.approvalID } : {}),
    ...(entry.decision !== undefined ? { decision: entry.decision } : {}),
    ...(entry.decisionSource !== undefined ? { decisionSource: entry.decisionSource } : {}),
    ...(entry.error !== undefined ? { error: entry.error } : {}),
    ...(entry.respawnCount !== undefined ? { respawnCount: entry.respawnCount } : {})
  }
}

export class PsionicDaemonServer {
  private readonly options: PsionicDaemonServerOptions
  private readonly serviceFile: string
  private scope: Scope.Closeable | undefined
  private started: StartedServerProcess | undefined
  private releaseParentBinding: (() => void) | undefined

  constructor(options: PsionicDaemonServerOptions = {}) {
    this.options = options
    this.serviceFile = getDaemonStateFilePath(options.daemonDir)
  }

  get host(): "127.0.0.1" {
    return "127.0.0.1"
  }

  get port(): number {
    if (!this.started) {
      throw new Error("PsionicDaemonServer has not been started yet.")
    }
    return this.started.registration.port
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}`
  }

  get token(): string {
    return this.started?.registration.token ?? this.options.token ?? ""
  }

  get statePath(): string {
    return this.started?.serviceFilePath ?? this.serviceFile
  }

  isRunning(): boolean {
    return this.started !== undefined
  }

  async start(): Promise<DaemonStateFile> {
    if (this.started) {
      const reg = this.started.registration
      return {
        schemaVersion: DAEMON_SCHEMA_VERSION,
        pid: reg.pid,
        host: "127.0.0.1",
        port: reg.port,
        url: reg.url,
        token: reg.token,
        version: reg.version,
        startedAt: reg.startedAt
      }
    }

    const scope = Effect.runSync(Scope.make())
    const releaseBinding = acquireLocalPsionicParentBinding()
    try {
      const driver = makeChatSessionDriver({
        fetchImpl: this.options.fetchImpl,
        sessionFactory: this.options.sessionFactory,
        defaultEndpoint: this.options.defaultEndpoint,
        defaultSessionOptions: this.options.defaultSessionOptions,
        defaultTools: this.options.defaultTools
      })
      const proc = await Effect.runPromise(
        ServerProcess.start({
          hostname: "127.0.0.1",
          port: this.options.port ?? 0,
          token: this.options.token,
          version: PSIONIC_CODE_VERSION,
          maxEventBufferSize: this.options.maxEventBufferSize,
          serviceFile: this.serviceFile,
          driver
        }).pipe(Scope.provide(scope))
      )
      this.scope = scope
      this.started = proc
      this.releaseParentBinding = releaseBinding
      return {
        schemaVersion: DAEMON_SCHEMA_VERSION,
        pid: proc.registration.pid,
        host: "127.0.0.1",
        port: proc.registration.port,
        url: proc.registration.url,
        token: proc.registration.token,
        version: proc.registration.version,
        startedAt: proc.registration.startedAt
      }
    } catch (err) {
      releaseBinding()
      await Effect.runPromise(Scope.close(scope, Exit.void))
      throw err
    }
  }

  async waitForShutdown(): Promise<void> {
    if (!this.started) return
    await Effect.runPromise(this.started.awaitShutdown)
  }

  async stop(): Promise<void> {
    const proc = this.started
    const scope = this.scope
    const releaseBinding = this.releaseParentBinding
    this.started = undefined
    this.scope = undefined
    this.releaseParentBinding = undefined
    releaseBinding?.()
    if (proc) {
      await Effect.runPromise(proc.stop.pipe(Effect.ignore))
    }
    if (scope) {
      await Effect.runPromise(Scope.close(scope, Exit.void).pipe(Effect.ignore))
    }
  }

  async createSession(input: CreateManagedSessionInput = {}): Promise<ManagedSessionInfo> {
    if (!this.started) throw new Error("PsionicDaemonServer is not running.")
    const summary = await Effect.runPromise(
      this.started.handle.host.createSession(
        {
          sessionID: input.sessionId,
          cwd: input.cwd,
          model: input.model ?? input.endpoint?.model,
          baseUrl: input.baseUrl ?? input.endpoint?.baseUrl,
          systemPrompt: input.systemPrompt,
          permissionMode: input.permissionMode,
          maxEventBufferSize: input.maxEventBufferSize
        },
        input.cwd
      )
    )
    return toManagedSessionInfo(summary)
  }

  async sendPrompt(
    sessionId: string,
    input: SendDaemonPromptInput
  ): Promise<SendDaemonPromptResponse> {
    if (!this.started) throw new Error("PsionicDaemonServer is not running.")
    const res = await Effect.runPromise(
      this.started.handle.host.promptSession(sessionId, {
        prompt: input.prompt,
        images: input.images,
        wait: input.wait
      })
    )
    return {
      accepted: true,
      sessionId: res.sessionID,
      turnNumber: res.turnNumber,
      startSeq: res.startSeq,
      status: res.status
    }
  }

  async respondApproval(
    sessionId: string,
    approvalId: string,
    input: RespondApprovalInput
  ): Promise<RespondApprovalResponse> {
    if (!this.started) throw new Error("PsionicDaemonServer is not running.")
    const res = await Effect.runPromise(
      this.started.handle.host
        .settleApproval(sessionId, approvalId, {
          decision: input.decision,
          source: input.source
        })
        .pipe(
          Effect.match({
            onSuccess: (okRes): RespondApprovalResponse => ({
              ok: true,
              sessionId: okRes.sessionID,
              approvalId: okRes.approvalID,
              decision: okRes.decision
            }),
            onFailure: (err): RespondApprovalResponse => ({
              ok: false,
              sessionId,
              approvalId,
              alreadyResolved: err._tag === "ApprovalAlreadySettledError"
            })
          })
        )
    )
    return res
  }

  async getSessionLogs(
    sessionId: string,
    options: { readonly sinceSeq?: number | undefined; readonly limit?: number | undefined } = {}
  ): Promise<DaemonLogsResponse> {
    if (!this.started) throw new Error("PsionicDaemonServer is not running.")
    const host = this.started.handle.host
    const summary = await Effect.runPromise(host.getSession(sessionId))
    const entries = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const stream = yield* host.followSessionLog(sessionId, {
            after: options.sinceSeq ?? 0,
            follow: false,
            limit: options.limit
          })
          const out: Array<DaemonSessionEvent> = []
          for (const item of yield* Effect.promise(async () => {
            const { runCollect } = await import("effect/Stream")
            return Effect.runPromise(runCollect(stream))
          })) {
            out.push(toDaemonSessionEvent(item))
          }
          return out
        })
      )
    )
    return {
      sessionId,
      latestSeq: summary.latestSeq,
      oldestBufferedSeq: summary.oldestBufferedSeq,
      events: entries
    }
  }

  async removeSession(sessionId: string): Promise<RemoveSessionResponse> {
    if (!this.started) throw new Error("PsionicDaemonServer is not running.")
    const res = await Effect.runPromise(this.started.handle.host.removeSession(sessionId))
    return { removed: true, sessionId: res.sessionID }
  }
}
