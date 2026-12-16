/**
 * Layer 8 — Managed Background Daemon Server (`PsionicDaemonServer`).
 *
 * Decouples long-running `ChatSession` execution from TUI client lifecycles over
 * authenticated loopback HTTP + SSE (`http://127.0.0.1:<port>` with `0o600` bearer token
 * state file in `~/.openagents/psionic-code/daemon/state.json`).
 *
 * Guarantees:
 * - Multiple concurrent managed `ChatSession` instances run independently of any attached client.
 * - Bounded per-session ring buffer with strictly monotonic `seq` enables disconnecting and
 *   reattaching via `attach(sessionId, { sinceSeq })` with zero lost or duplicated events.
 * - Full lifecycle RPCs: `createSession`, `listSessions` (`ps`), `attach`, `sendPrompt`,
 *   `respondApproval`, `logs`, `stop`, `respawn`, `remove` (`rm`), `health`, and `shutdown`.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import { cloudCapabilities } from "#capabilities/cloud"
import { isStrictLoopbackUrl } from "../runtime/loopback.ts"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { makeSessionId } from "../contracts/ids.ts"
import type {
  AgentPermissionMode,
  ToolApprovalDecision,
  ToolApprovalRequest
} from "../chat/permissions.ts"
import {
  resolveChatSelection,
  type ChatEndpoint,
  type ExecutionMode
} from "../chat/provider.ts"
import { ChatSession, type ChatSessionOptions } from "../chat/session.ts"
import { createDefaultWorkspaceTools, type WorkspaceTool } from "../tools/workspaceTools.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"
import {
  DAEMON_SCHEMA_VERSION,
  type CreateManagedSessionInput,
  type DaemonHealthResponse,
  type DaemonLogsResponse,
  type DaemonPendingApproval,
  type DaemonSessionEvent,
  type DaemonSessionEventType,
  type DaemonStateFile,
  type ManagedSessionInfo,
  type ManagedSessionStatus,
  type RemoveSessionResponse,
  type RespondApprovalInput,
  type RespondApprovalResponse,
  type SendDaemonPromptInput,
  type SendDaemonPromptResponse
} from "./types.ts"

const DEFAULT_MAX_EVENT_BUFFER = 2_000
const DEFAULT_MAX_BODY_BYTES = 8 * 1024 * 1024
const HEARTBEAT_INTERVAL_MS = 15_000

export interface DaemonSessionFactoryContext {
  readonly sessionId: string
  readonly cwd: string
  readonly input: CreateManagedSessionInput
  readonly respawnCount: number
}

export type DaemonSessionFactory = (
  ctx: DaemonSessionFactoryContext
) => Promise<ChatSession> | ChatSession

export interface PsionicDaemonServerOptions {
  /** Directory storing `state.json` (`0o600`). Defaults to `~/.openagents/psionic-code/daemon`. */
  readonly daemonDir?: string | undefined
  /** Loopback port to bind on `127.0.0.1`. Default: `0` (ephemeral OS-assigned port). */
  readonly port?: number | undefined
  /** Explicit bearer auth token (defaults to 32 random bytes hex). */
  readonly token?: string | undefined
  /** Default max ring-buffer events retained per session. Default: `2000`. */
  readonly maxEventBufferSize?: number | undefined
  /** Optional custom `fetchImpl` passed to `session.streamTurn(...)` (useful for tests). */
  readonly fetchImpl?: typeof fetch | undefined
  /** Optional factory to create `ChatSession` instances on create/respawn (useful for tests/custom tooling). */
  readonly sessionFactory?: DaemonSessionFactory | undefined
  /** Optional default `ChatEndpoint` used when creating sessions without explicit `endpoint`. */
  readonly defaultEndpoint?: ChatEndpoint | undefined
  /** Optional default `ChatSessionOptions` forwarded to default `ChatSession` constructor. */
  readonly defaultSessionOptions?: ChatSessionOptions | undefined
  /** Optional workspace tools override for default `ChatSession` constructor. */
  readonly defaultTools?: ReadonlyArray<WorkspaceTool> | undefined
}

interface PendingApprovalEntry {
  readonly info: DaemonPendingApproval
  readonly resolve: (decision: ToolApprovalDecision) => void
  resolved: boolean
}

interface SseSubscriber {
  readonly res: http.ServerResponse
  lastSentSeq: number
  closed: boolean
}

interface ManagedSessionEntry {
  readonly id: string
  readonly cwd: string
  readonly createdAt: string
  readonly createInput: CreateManagedSessionInput
  readonly maxEventBufferSize: number
  session: ChatSession
  status: ManagedSessionStatus
  updatedAt: string
  turns: number
  respawnCount: number
  lastError?: string | undefined
  nextSeq: number
  readonly events: Array<DaemonSessionEvent>
  readonly subscribers: Set<SseSubscriber>
  readonly pendingApprovals: Map<string, PendingApprovalEntry>
  activeAbortController?: AbortController | undefined
  activeTurnPromise?: Promise<void> | undefined
}

export function resolveDefaultDaemonDir(homeDir: string = os.homedir()): string {
  const envOverride = process.env["PSIONIC_DAEMON_DIR"]?.trim()
  if (envOverride && envOverride.length > 0) {
    return path.resolve(envOverride)
  }
  return path.join(homeDir, ".openagents", "psionic-code", "daemon")
}

export function getDaemonStateFilePath(daemonDir: string = resolveDefaultDaemonDir()): string {
  return path.join(path.resolve(daemonDir), "state.json")
}

export function readDaemonStateFile(
  daemonDir: string = resolveDefaultDaemonDir()
): DaemonStateFile | undefined {
  const filePath = getDaemonStateFilePath(daemonDir)
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const parsed = JSON.parse(raw) as Partial<DaemonStateFile>
    if (
      parsed &&
      parsed.schemaVersion === DAEMON_SCHEMA_VERSION &&
      typeof parsed.pid === "number" &&
      parsed.host === "127.0.0.1" &&
      typeof parsed.port === "number" &&
      typeof parsed.url === "string" &&
      isStrictLoopbackUrl(parsed.url) &&
      typeof parsed.token === "string" &&
      parsed.token.length > 0
    ) {
      return parsed as DaemonStateFile
    }
    return undefined
  } catch {
    return undefined
  }
}

export function writeDaemonStateFile(daemonDir: string, state: DaemonStateFile): string {
  const resolvedDir = path.resolve(daemonDir)
  fs.mkdirSync(resolvedDir, { recursive: true, mode: 0o700 })
  try {
    fs.chmodSync(resolvedDir, 0o700)
  } catch {
    // ignore on filesystems that do not support POSIX chmod
  }
  const filePath = getDaemonStateFilePath(resolvedDir)
  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`
  fs.writeFileSync(tmpPath, `${JSON.stringify(state, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600
  })
  try {
    fs.chmodSync(tmpPath, 0o600)
  } catch {
    // ignore
  }
  fs.renameSync(tmpPath, filePath)
  try {
    fs.chmodSync(filePath, 0o600)
  } catch {
    // ignore
  }
  return filePath
}

function timingSafeBearerMatch(headerValue: string | undefined, expectedToken: string): boolean {
  if (!headerValue) return false
  const match = /^Bearer\s+(\S+)$/i.exec(headerValue.trim())
  if (!match?.[1]) return false
  const provided = Buffer.from(match[1], "utf8")
  const expected = Buffer.from(expectedToken, "utf8")
  if (provided.byteLength !== expected.byteLength) return false
  return crypto.timingSafeEqual(provided, expected)
}

function sendJson(res: http.ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload, "utf8")
  })
  res.end(payload)
}

async function readJsonBody<T>(req: http.IncomingMessage): Promise<T> {
  const chunks: Array<Buffer> = []
  let totalBytes = 0
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : (chunk as Buffer)
    totalBytes += buf.byteLength
    if (totalBytes > DEFAULT_MAX_BODY_BYTES) {
      throw new Error("Request body exceeds maximum allowed size.")
    }
    chunks.push(buf)
  }
  const text = Buffer.concat(chunks).toString("utf8").trim()
  if (text.length === 0) return {} as T
  return JSON.parse(text) as T
}

function writeSseEvent(subscriber: SseSubscriber, event: DaemonSessionEvent): void {
  if (subscriber.closed || subscriber.res.destroyed || subscriber.res.writableEnded) {
    subscriber.closed = true
    return
  }
  if (event.seq <= subscriber.lastSentSeq) {
    return
  }
  subscriber.lastSentSeq = event.seq
  const frame = `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
  subscriber.res.write(frame)
}

export class PsionicDaemonServer {
  private readonly daemonDir: string
  private readonly configuredPort: number
  private readonly authToken: string
  private readonly defaultMaxEventBufferSize: number
  private readonly fetchImpl?: typeof fetch | undefined
  private readonly sessionFactory?: DaemonSessionFactory | undefined
  private readonly defaultEndpoint?: ChatEndpoint | undefined
  private readonly defaultSessionOptions?: ChatSessionOptions | undefined
  private readonly defaultTools?: ReadonlyArray<WorkspaceTool> | undefined

  private readonly sessions = new Map<string, ManagedSessionEntry>()
  private readonly activeSockets = new Set<net.Socket>()
  private server: http.Server | undefined
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined
  private boundPort: number | undefined
  private startedAtIso: string | undefined
  private startedAtMs: number | undefined
  private stateFilePath: string | undefined

  constructor(options: PsionicDaemonServerOptions = {}) {
    this.daemonDir = path.resolve(options.daemonDir ?? resolveDefaultDaemonDir())
    this.configuredPort = options.port ?? 0
    this.authToken = options.token?.trim() || crypto.randomBytes(32).toString("hex")
    this.defaultMaxEventBufferSize = Math.max(16, options.maxEventBufferSize ?? DEFAULT_MAX_EVENT_BUFFER)
    this.fetchImpl = options.fetchImpl
    this.sessionFactory = options.sessionFactory
    this.defaultEndpoint = options.defaultEndpoint
    this.defaultSessionOptions = options.defaultSessionOptions
    this.defaultTools = options.defaultTools
  }

  get host(): "127.0.0.1" {
    return "127.0.0.1"
  }

  get port(): number {
    if (this.boundPort === undefined) {
      throw new Error("PsionicDaemonServer has not been started yet.")
    }
    return this.boundPort
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}`
  }

  get token(): string {
    return this.authToken
  }

  get statePath(): string {
    return this.stateFilePath ?? getDaemonStateFilePath(this.daemonDir)
  }

  isRunning(): boolean {
    return this.server !== undefined && this.boundPort !== undefined
  }

  async start(): Promise<DaemonStateFile> {
    if (this.server && this.boundPort !== undefined && this.startedAtIso) {
      return {
        schemaVersion: DAEMON_SCHEMA_VERSION,
        pid: process.pid,
        host: "127.0.0.1",
        port: this.boundPort,
        url: this.url,
        token: this.authToken,
        version: PSIONIC_CODE_VERSION,
        startedAt: this.startedAtIso
      }
    }

    const server = http.createServer((req, res) => {
      void this.handleRequest(req, res)
    })

    server.on("connection", (socket) => {
      this.activeSockets.add(socket)
      socket.on("close", () => {
        this.activeSockets.delete(socket)
      })
    })

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error): void => {
        server.off("listening", onListening)
        reject(err)
      }
      const onListening = (): void => {
        server.off("error", onError)
        resolve()
      }
      server.once("error", onError)
      server.once("listening", onListening)
      server.listen(this.configuredPort, "127.0.0.1")
    })

    const addr = server.address()
    if (!addr || typeof addr === "string") {
      server.close()
      throw new Error("Failed to bind PsionicDaemonServer on 127.0.0.1.")
    }

    this.server = server
    this.boundPort = addr.port
    this.startedAtMs = Date.now()
    this.startedAtIso = new Date(this.startedAtMs).toISOString()

    const state: DaemonStateFile = {
      schemaVersion: DAEMON_SCHEMA_VERSION,
      pid: process.pid,
      host: "127.0.0.1",
      port: this.boundPort,
      url: this.url,
      token: this.authToken,
      version: PSIONIC_CODE_VERSION,
      startedAt: this.startedAtIso
    }
    this.stateFilePath = writeDaemonStateFile(this.daemonDir, state)

    this.heartbeatTimer = setInterval(() => {
      for (const entry of this.sessions.values()) {
        for (const sub of entry.subscribers) {
          if (!sub.closed && !sub.res.destroyed && !sub.res.writableEnded) {
            sub.res.write(": ping\n\n")
          }
        }
      }
    }, HEARTBEAT_INTERVAL_MS)
    this.heartbeatTimer.unref()

    return state
  }

  async stop(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = undefined
    }

    for (const entry of this.sessions.values()) {
      this.abortEntryTurn(entry)
      for (const sub of entry.subscribers) {
        sub.closed = true
        if (!sub.res.destroyed && !sub.res.writableEnded) {
          sub.res.end()
        }
      }
      entry.subscribers.clear()
      try {
        entry.session.disposeLsp()
      } catch {
        // ignore disposal errors on shutdown
      }
    }
    this.sessions.clear()

    // Remove state.json only if it belongs to this daemon token
    if (this.stateFilePath) {
      try {
        const existing = readDaemonStateFile(this.daemonDir)
        if (existing?.token === this.authToken) {
          fs.rmSync(this.stateFilePath, { force: true })
        }
      } catch {
        // ignore
      }
    }

    const server = this.server
    this.server = undefined
    this.boundPort = undefined
    if (!server) return

    for (const socket of this.activeSockets) {
      socket.destroy()
    }
    this.activeSockets.clear()

    await new Promise<void>((resolve) => {
      server.close(() => resolve())
    })
  }

  private async instantiateSession(
    sessionId: string,
    cwd: string,
    input: CreateManagedSessionInput,
    respawnCount: number
  ): Promise<ChatSession> {
    if (this.sessionFactory) {
      return await this.sessionFactory({ sessionId, cwd, input, respawnCount })
    }

    let endpoint: ChatEndpoint
    let mode: ExecutionMode = cloudCapabilities.cloudEnabled
      ? (input.executionMode ?? "auto")
      : "local"
    if (input.endpoint) {
      endpoint = input.endpoint
    } else if (this.defaultEndpoint) {
      endpoint = {
        ...this.defaultEndpoint,
        ...(input.model ? { model: input.model } : {}),
        ...(input.baseUrl ? { baseUrl: input.baseUrl } : {})
      }
    } else {
      const selection = await Effect.runPromise(
        resolveChatSelection({
          mode: input.executionMode,
          model: input.model,
          baseUrl: input.baseUrl
        })
      )
      endpoint = selection.endpoint
      mode = selection.mode
    }

    const tools = this.defaultTools ? [...this.defaultTools] : createDefaultWorkspaceTools()
    const mergedOptions: ChatSessionOptions = {
      ...this.defaultSessionOptions,
      ...(input.permissionMode !== undefined ? { permissionMode: input.permissionMode } : {})
    }

    return new ChatSession(
      endpoint,
      input.systemPrompt,
      [],
      mode,
      undefined,
      tools,
      cwd,
      undefined,
      mergedOptions
    )
  }

  private emitEvent(
    entry: ManagedSessionEntry,
    type: DaemonSessionEventType,
    extra: Omit<DaemonSessionEvent, "seq" | "sessionId" | "timestamp" | "type"> = {}
  ): DaemonSessionEvent {
    const seq = entry.nextSeq
    entry.nextSeq += 1
    const timestamp = new Date().toISOString()
    entry.updatedAt = timestamp

    const event: DaemonSessionEvent = {
      seq,
      sessionId: entry.id,
      timestamp,
      type,
      ...extra
    }

    entry.events.push(event)
    if (entry.events.length > entry.maxEventBufferSize) {
      entry.events.splice(0, entry.events.length - entry.maxEventBufferSize)
    }

    for (const sub of [...entry.subscribers]) {
      if (sub.closed || sub.res.destroyed || sub.res.writableEnded) {
        entry.subscribers.delete(sub)
        continue
      }
      writeSseEvent(sub, event)
    }

    return event
  }

  private toSessionInfo(entry: ManagedSessionEntry): ManagedSessionInfo {
    const ep = entry.session.getEndpoint()
    const oldestBufferedSeq = entry.events[0]?.seq ?? 0
    return {
      id: entry.id,
      status: entry.status,
      cwd: entry.cwd,
      model: ep.model,
      provider: ep.provider,
      baseUrl: ep.baseUrl,
      permissionMode: entry.session.getPermissionMode(),
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      turns: entry.turns,
      respawnCount: entry.respawnCount,
      latestSeq: entry.nextSeq - 1,
      oldestBufferedSeq,
      bufferedEventCount: entry.events.length,
      subscriberCount: entry.subscribers.size,
      pendingApprovals: [...entry.pendingApprovals.values()].map((p) => p.info),
      ...(entry.lastError !== undefined ? { lastError: entry.lastError } : {})
    }
  }

  private abortEntryTurn(entry: ManagedSessionEntry): void {
    if (entry.activeAbortController && !entry.activeAbortController.signal.aborted) {
      entry.activeAbortController.abort(new Error("Session stopped by daemon"))
    }
    for (const [approvalId, pending] of entry.pendingApprovals.entries()) {
      if (!pending.resolved) {
        pending.resolved = true
        pending.resolve("deny")
      }
      entry.pendingApprovals.delete(approvalId)
    }
  }

  async createSession(input: CreateManagedSessionInput = {}): Promise<ManagedSessionInfo> {
    const rawId = input.sessionId?.trim()
    const id = rawId && rawId.length > 0 ? rawId : makeSessionId(`ses_${crypto.randomBytes(6).toString("hex")}`)
    if (this.sessions.has(id)) {
      throw new Error(`Session '${id}' already exists on daemon.`)
    }

    const cwd = path.resolve(input.cwd ?? process.cwd())
    const session = await this.instantiateSession(id, cwd, input, 0)
    const now = new Date().toISOString()
    const maxEventBufferSize = Math.max(
      16,
      input.maxEventBufferSize ?? this.defaultMaxEventBufferSize
    )

    const entry: ManagedSessionEntry = {
      id,
      cwd,
      createdAt: now,
      updatedAt: now,
      createInput: input,
      maxEventBufferSize,
      session,
      status: "idle",
      turns: 0,
      respawnCount: 0,
      nextSeq: 1,
      events: [],
      subscribers: new Set(),
      pendingApprovals: new Map()
    }
    this.sessions.set(id, entry)
    this.emitEvent(entry, "session_created")
    return this.toSessionInfo(entry)
  }

  listSessions(): ReadonlyArray<ManagedSessionInfo> {
    return [...this.sessions.values()].map((entry) => this.toSessionInfo(entry))
  }

  getSession(sessionId: string): ManagedSessionInfo | undefined {
    const entry = this.sessions.get(sessionId)
    return entry ? this.toSessionInfo(entry) : undefined
  }

  getSessionLogs(
    sessionId: string,
    options: { readonly sinceSeq?: number | undefined; readonly limit?: number | undefined } = {}
  ): DaemonLogsResponse | undefined {
    const entry = this.sessions.get(sessionId)
    if (!entry) return undefined
    const sinceSeq = Math.max(0, options.sinceSeq ?? 0)
    let filtered = entry.events.filter((e) => e.seq > sinceSeq)
    if (options.limit !== undefined && options.limit > 0 && filtered.length > options.limit) {
      filtered = filtered.slice(filtered.length - options.limit)
    }
    return {
      sessionId: entry.id,
      latestSeq: entry.nextSeq - 1,
      oldestBufferedSeq: entry.events[0]?.seq ?? 0,
      events: filtered
    }
  }

  async sendPrompt(
    sessionId: string,
    input: SendDaemonPromptInput
  ): Promise<SendDaemonPromptResponse> {
    const entry = this.sessions.get(sessionId)
    if (!entry) {
      throw new Error(`Session '${sessionId}' not found.`)
    }
    if (entry.status === "running" || entry.status === "waiting_approval") {
      throw new Error(`Session '${sessionId}' already has an active turn in progress.`)
    }

    const promptText = input.prompt
    const turnNumber = entry.turns + 1
    entry.turns = turnNumber
    entry.status = "running"
    entry.lastError = undefined

    const controller = new AbortController()
    entry.activeAbortController = controller

    const startEv = this.emitEvent(entry, "turn_start", {
      turnNumber,
      prompt: promptText
    })

    const onApprovalRequest = async (
      request: ToolApprovalRequest
    ): Promise<ToolApprovalDecision> => {
      if (controller.signal.aborted) return "deny"
      const approvalId = `apr_${crypto.randomBytes(6).toString("hex")}`
      const info: DaemonPendingApproval = {
        approvalId,
        sessionId: entry.id,
        request,
        createdAt: new Date().toISOString()
      }
      entry.status = "waiting_approval"

      return new Promise<ToolApprovalDecision>((resolve) => {
        const pending: PendingApprovalEntry = {
          info,
          resolve,
          resolved: false
        }
        entry.pendingApprovals.set(approvalId, pending)
        this.emitEvent(entry, "approval_required", {
          turnNumber,
          approvalId,
          approval: info
        })

        const onAbort = (): void => {
          if (!pending.resolved) {
            pending.resolved = true
            entry.pendingApprovals.delete(approvalId)
            resolve("deny")
          }
        }
        controller.signal.addEventListener("abort", onAbort, { once: true })
      })
    }

    const runTurn = async (): Promise<void> => {
      try {
        const stream = entry.session.streamTurn(promptText, {
          signal: controller.signal,
          fetchImpl: this.fetchImpl,
          onApprovalRequest,
          ...(input.images && input.images.length > 0 ? { images: input.images } : {})
        })

        await Effect.runPromise(
          Stream.runForEach(stream, (turnEvent) =>
            Effect.sync(() => {
              this.emitEvent(entry, "turn_event", {
                turnNumber,
                event: turnEvent
              })
            })
          )
        )

        if (controller.signal.aborted) {
          if (entry.status !== "stopped") {
            entry.status = "stopped"
          }
          this.emitEvent(entry, "turn_aborted", { turnNumber })
        } else {
          entry.status = "idle"
          this.emitEvent(entry, "turn_complete", { turnNumber })
        }
      } catch (err) {
        if (controller.signal.aborted) {
          if (entry.status !== "stopped") {
            entry.status = "stopped"
          }
          this.emitEvent(entry, "turn_aborted", { turnNumber })
        } else {
          const message = err instanceof Error ? err.message : String(err)
          entry.status = "error"
          entry.lastError = message
          this.emitEvent(entry, "turn_error", {
            turnNumber,
            error: message
          })
        }
      } finally {
        if (entry.activeAbortController === controller) {
          entry.activeAbortController = undefined
        }
        entry.activeTurnPromise = undefined
      }
    }

    const turnPromise = runTurn()
    entry.activeTurnPromise = turnPromise

    if (input.wait) {
      await turnPromise
    }

    return {
      accepted: true,
      sessionId: entry.id,
      turnNumber,
      startSeq: startEv.seq,
      status: entry.status
    }
  }

  respondApproval(
    sessionId: string,
    approvalId: string,
    input: RespondApprovalInput
  ): RespondApprovalResponse | undefined {
    const entry = this.sessions.get(sessionId)
    if (!entry) return undefined

    const pending = entry.pendingApprovals.get(approvalId)
    if (!pending) {
      return {
        ok: false,
        sessionId,
        approvalId,
        alreadyResolved: true
      }
    }
    if (pending.resolved) {
      return {
        ok: false,
        sessionId,
        approvalId,
        alreadyResolved: true
      }
    }

    pending.resolved = true
    entry.pendingApprovals.delete(approvalId)
    if (entry.pendingApprovals.size === 0 && entry.status === "waiting_approval") {
      entry.status = "running"
    }
    this.emitEvent(entry, "approval_resolved", {
      approvalId,
      decision: input.decision,
      decisionSource: input.source ?? "daemon-client"
    })
    pending.resolve(input.decision)

    return {
      ok: true,
      sessionId,
      approvalId,
      decision: input.decision
    }
  }

  async stopSession(sessionId: string): Promise<ManagedSessionInfo | undefined> {
    const entry = this.sessions.get(sessionId)
    if (!entry) return undefined
    this.abortEntryTurn(entry)
    entry.status = "stopped"
    if (entry.activeTurnPromise) {
      try {
        await entry.activeTurnPromise
      } catch {
        // ignore
      }
    }
    this.emitEvent(entry, "session_stopped")
    return this.toSessionInfo(entry)
  }

  async respawnSession(sessionId: string): Promise<ManagedSessionInfo | undefined> {
    const entry = this.sessions.get(sessionId)
    if (!entry) return undefined
    this.abortEntryTurn(entry)
    if (entry.activeTurnPromise) {
      try {
        await entry.activeTurnPromise
      } catch {
        // ignore
      }
    }
    try {
      entry.session.disposeLsp()
    } catch {
      // ignore
    }

    const nextRespawnCount = entry.respawnCount + 1
    const cwd = entry.cwd
    const ep = entry.session.getEndpoint()
    const perm: AgentPermissionMode = entry.session.getPermissionMode()
    const nextInput: CreateManagedSessionInput = {
      ...entry.createInput,
      cwd,
      endpoint: entry.createInput.endpoint ?? ep,
      permissionMode: entry.createInput.permissionMode ?? perm
    }
    entry.session = await this.instantiateSession(entry.id, cwd, nextInput, nextRespawnCount)
    entry.respawnCount = nextRespawnCount
    entry.status = "idle"
    entry.lastError = undefined
    this.emitEvent(entry, "session_respawned", {
      respawnCount: nextRespawnCount
    })
    return this.toSessionInfo(entry)
  }

  async removeSession(sessionId: string): Promise<RemoveSessionResponse | undefined> {
    const entry = this.sessions.get(sessionId)
    if (!entry) return undefined
    this.abortEntryTurn(entry)
    if (entry.activeTurnPromise) {
      try {
        await entry.activeTurnPromise
      } catch {
        // ignore
      }
    }
    for (const sub of entry.subscribers) {
      sub.closed = true
      if (!sub.res.destroyed && !sub.res.writableEnded) {
        sub.res.end()
      }
    }
    entry.subscribers.clear()
    try {
      entry.session.disposeLsp()
    } catch {
      // ignore
    }
    this.sessions.delete(sessionId)
    return { removed: true, sessionId }
  }

  getHealth(): DaemonHealthResponse {
    const runningSessionCount = [...this.sessions.values()].filter(
      (s) => s.status === "running" || s.status === "waiting_approval"
    ).length
    return {
      ok: true,
      schemaVersion: DAEMON_SCHEMA_VERSION,
      pid: process.pid,
      version: PSIONIC_CODE_VERSION,
      startedAt: this.startedAtIso ?? new Date().toISOString(),
      uptimeMs: this.startedAtMs !== undefined ? Math.max(0, Date.now() - this.startedAtMs) : 0,
      sessionCount: this.sessions.size,
      runningSessionCount
    }
  }

  private handleAttachStream(
    entry: ManagedSessionEntry,
    req: http.IncomingMessage,
    res: http.ServerResponse,
    sinceSeq: number
  ): void {
    // Synchronously snapshot buffered events > sinceSeq and register subscriber before any async gap
    // so live events cannot be missed or duplicated.
    const replaySnapshot = entry.events.filter((e) => e.seq > sinceSeq)

    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no"
    })
    res.flushHeaders?.()

    const subscriber: SseSubscriber = {
      res,
      lastSentSeq: sinceSeq,
      closed: false
    }
    entry.subscribers.add(subscriber)

    const cleanup = (): void => {
      subscriber.closed = true
      entry.subscribers.delete(subscriber)
    }
    res.on("close", cleanup)
    res.on("error", cleanup)
    req.socket?.on("close", cleanup)

    // Emit initial SSE comment so client sees connection open immediately even with 0 replayed events
    res.write(`: attached session=${entry.id} sinceSeq=${sinceSeq}\n\n`)
    for (const ev of replaySnapshot) {
      writeSseEvent(subscriber, ev)
    }
  }

  private async handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    if (!timingSafeBearerMatch(req.headers.authorization, this.authToken)) {
      sendJson(res, 401, { error: "Unauthorized: missing or invalid daemon bearer token." })
      return
    }

    const method = (req.method ?? "GET").toUpperCase()
    const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1")
    const pathname = parsedUrl.pathname

    try {
      if (method === "GET" && (pathname === "/health" || pathname === "/v1/health")) {
        sendJson(res, 200, this.getHealth())
        return
      }

      if (method === "POST" && pathname === "/v1/daemon/shutdown") {
        sendJson(res, 200, { ok: true, shuttingDown: true })
        setTimeout(() => {
          void this.stop()
        }, 10).unref()
        return
      }

      if (method === "POST" && pathname === "/v1/sessions") {
        const body = await readJsonBody<CreateManagedSessionInput>(req)
        const info = await this.createSession(body)
        sendJson(res, 201, info)
        return
      }

      if (method === "GET" && pathname === "/v1/sessions") {
        sendJson(res, 200, { sessions: this.listSessions() })
        return
      }

      const sessionMatch = /^\/v1\/sessions\/([^/]+)(?:\/(.*))?$/.exec(pathname)
      if (!sessionMatch?.[1]) {
        sendJson(res, 404, { error: `Unknown daemon route: ${method} ${pathname}` })
        return
      }

      const sessionId = decodeURIComponent(sessionMatch[1])
      const tail = sessionMatch[2] ?? ""

      if (tail === "" && method === "GET") {
        const info = this.getSession(sessionId)
        if (!info) {
          sendJson(res, 404, { error: `Session '${sessionId}' not found.` })
          return
        }
        sendJson(res, 200, info)
        return
      }

      if (tail === "" && method === "DELETE") {
        const removed = await this.removeSession(sessionId)
        if (!removed) {
          sendJson(res, 404, { error: `Session '${sessionId}' not found.` })
          return
        }
        sendJson(res, 200, removed)
        return
      }

      if (tail === "attach" && method === "GET") {
        const entry = this.sessions.get(sessionId)
        if (!entry) {
          sendJson(res, 404, { error: `Session '${sessionId}' not found.` })
          return
        }
        const querySince = parsedUrl.searchParams.get("sinceSeq")
        const headerSince = req.headers["last-event-id"]
        const rawSince =
          querySince ?? (typeof headerSince === "string" ? headerSince : undefined) ?? "0"
        const parsedSince = Number.parseInt(rawSince, 10)
        const sinceSeq = Number.isFinite(parsedSince) && parsedSince >= 0 ? parsedSince : 0
        this.handleAttachStream(entry, req, res, sinceSeq)
        return
      }

      if (tail === "prompt" && method === "POST") {
        const body = await readJsonBody<SendDaemonPromptInput>(req)
        if (typeof body.prompt !== "string" || body.prompt.trim().length === 0) {
          sendJson(res, 400, { error: "Missing non-empty 'prompt' string." })
          return
        }
        const result = await this.sendPrompt(sessionId, body)
        sendJson(res, 202, result)
        return
      }

      if (tail === "logs" && method === "GET") {
        const sinceRaw = parsedUrl.searchParams.get("sinceSeq")
        const limitRaw = parsedUrl.searchParams.get("limit")
        const sinceSeq = sinceRaw ? Number.parseInt(sinceRaw, 10) : 0
        const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined
        const logs = this.getSessionLogs(sessionId, {
          sinceSeq: Number.isFinite(sinceSeq) && sinceSeq >= 0 ? sinceSeq : 0,
          ...(limit !== undefined && Number.isFinite(limit) && limit > 0 ? { limit } : {})
        })
        if (!logs) {
          sendJson(res, 404, { error: `Session '${sessionId}' not found.` })
          return
        }
        sendJson(res, 200, logs)
        return
      }

      if (tail === "stop" && method === "POST") {
        const info = await this.stopSession(sessionId)
        if (!info) {
          sendJson(res, 404, { error: `Session '${sessionId}' not found.` })
          return
        }
        sendJson(res, 200, info)
        return
      }

      if (tail === "respawn" && method === "POST") {
        const info = await this.respawnSession(sessionId)
        if (!info) {
          sendJson(res, 404, { error: `Session '${sessionId}' not found.` })
          return
        }
        sendJson(res, 200, info)
        return
      }

      const approvalMatch = /^approvals\/([^/]+)$/.exec(tail)
      if (approvalMatch?.[1] && method === "POST") {
        const approvalId = decodeURIComponent(approvalMatch[1])
        const body = await readJsonBody<RespondApprovalInput>(req)
        if (
          body.decision !== "allow" &&
          body.decision !== "allow-session" &&
          body.decision !== "deny"
        ) {
          sendJson(res, 400, {
            error: "Invalid approval decision. Expected: 'allow', 'allow-session', or 'deny'."
          })
          return
        }
        const outcome = this.respondApproval(sessionId, approvalId, body)
        if (!outcome) {
          sendJson(res, 404, { error: `Session '${sessionId}' not found.` })
          return
        }
        sendJson(res, outcome.ok ? 200 : 409, outcome)
        return
      }

      sendJson(res, 404, { error: `Unknown daemon route: ${method} ${pathname}` })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const statusCode = message.includes("not found")
        ? 404
        : message.includes("already exists") || message.includes("already has an active turn")
          ? 409
          : 500
      if (!res.headersSent) {
        sendJson(res, statusCode, { error: message })
      } else {
        res.end()
      }
    }
  }
}
