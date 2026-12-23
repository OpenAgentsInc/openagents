/**
 * Thin-Client RPC & SSE Attacher (`PsionicDaemonClient`) + CLI `daemon|ps|attach|logs|stop|respawn|rm`
 * subcommand handlers over `@openagentsinc/agent/client` (`PsionicClient`).
 */
import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import {
  PsionicClient,
  type PsionicClientError,
  type PsionicClientShape
} from "@openagentsinc/agent/client/index.ts"
import { PSIONIC_DIRECTORY_HEADER } from "@openagentsinc/agent/protocol/index.ts"
import {
  removeServiceRegistrationIfOwnedSync,
  waitForStdinClose
} from "@openagentsinc/agent/server/index.ts"
import {
  SkillsChangedNotificationSchema,
  SkillsConfigWriteResponseSchema,
  SkillsExtraRootsSetResponseSchema,
  SkillsListResponseSchema
} from "@openagentsinc/effect-acp"
import type { ToolApprovalDecision } from "../chat/permissions.ts"
import { assertLocalPsionicEndpointUrl } from "../runtime/localInferenceGuard.ts"
import type { WalletRuntimeSnapshot } from "../wallet/walletRuntime.ts"
import {
  PsionicDaemonServer,
  getDaemonStateFilePath,
  readDaemonStateFile,
  resolveDefaultDaemonDir,
  toDaemonSessionEvent,
  toManagedSessionInfo
} from "./server.ts"
import {
  DAEMON_SCHEMA_VERSION,
  type CreateManagedSessionInput,
  type DaemonHealthResponse,
  type DaemonLogsResponse,
  type DaemonSessionEvent,
  type DaemonSkillsChangedEvent,
  type DaemonSkillsConfigWriteInput,
  type DaemonSkillsConfigWriteResponse,
  type DaemonSkillsExtraRootsSetInput,
  type DaemonSkillsExtraRootsSetResponse,
  type DaemonSkillsListInput,
  type DaemonSkillsListResponse,
  type ManagedSessionInfo,
  type RemoveSessionResponse,
  type RespondApprovalResponse,
  type SendDaemonPromptInput,
  type SendDaemonPromptResponse
} from "./types.ts"

const runBoundary = Effect.runPromiseWith(Context.empty())
const forkBoundary = Effect.runForkWith(Context.empty())

export interface PsionicDaemonClientOptions {
  readonly url: string
  readonly token?: string | undefined
  readonly directory?: string | undefined
  readonly fetch?: typeof fetch | undefined
}

export interface AttachStreamHandle extends AsyncIterable<DaemonSessionEvent> {
  readonly disconnect: () => void
  readonly closed: Promise<void>
}

export interface SkillsEventStreamHandle extends AsyncIterable<DaemonSkillsChangedEvent> {
  readonly ready: Promise<void>
  readonly disconnect: () => void
  readonly closed: Promise<void>
}

export interface WalletEventStreamHandle {
  readonly ready: Promise<void>
  readonly disconnect: () => void
  readonly closed: Promise<void>
}

export class DaemonClientError extends Error {
  readonly statusCode: number
  readonly conflictingFiles?: ReadonlyArray<string> | undefined

  constructor(
    message: string,
    statusCode: number,
    conflictingFiles?: ReadonlyArray<string> | undefined
  ) {
    super(message)
    this.name = "DaemonClientError"
    this.statusCode = statusCode
    if (conflictingFiles !== undefined) {
      this.conflictingFiles = conflictingFiles
    }
  }
}

function toDaemonClientError(error: PsionicClientError): DaemonClientError {
  switch (error._tag) {
    case "InvalidRequestError":
      return new DaemonClientError(error.message, 400)
    case "UnauthorizedServerError":
      return new DaemonClientError(error.message, 401)
    case "NonLoopbackForbiddenError":
      return new DaemonClientError(error.message, 403)
    case "SessionNotFoundError":
    case "ApprovalNotFoundError":
      return new DaemonClientError(error.message, 404)
    case "SessionBusyError":
    case "ApprovalAlreadySettledError":
    case "ActiveExternalWriterError":
      return new DaemonClientError(error.message, 409)
    case "DirtyCheckoutConflictError":
      return new DaemonClientError(error.message, 409, error.conflictingFiles)
    case "SubscriberOverflowError":
    case "ServerShuttingDownError":
      return new DaemonClientError(error.message, 503)
    case "PsionicTransportError":
      return new DaemonClientError(error.message, error.status ?? 502)
  }
}

async function runClientEffect<A>(effect: Effect.Effect<A, PsionicClientError>): Promise<A> {
  const outcome = await runBoundary(
    effect.pipe(
      Effect.match({
        onSuccess: (value) => ({ ok: true as const, value }),
        onFailure: (error) => ({ ok: false as const, error })
      })
    )
  )
  if (!outcome.ok) {
    throw toDaemonClientError(outcome.error)
  }
  return outcome.value
}

export class PsionicDaemonClient {
  readonly url: string
  readonly inner: PsionicClientShape
  private readonly token: string | undefined
  private readonly directory: string | undefined
  private readonly fetchImpl: typeof fetch

  constructor(options: PsionicDaemonClientOptions) {
    this.url = assertLocalPsionicEndpointUrl(options.url.replace(/\/+$/, ""), {
      context: "PsionicDaemonClient",
      enforceLocalOnly: true
    })
    this.token = options.token
    this.directory = options.directory
    this.fetchImpl = options.fetch ?? globalThis.fetch
    this.inner = PsionicClient.make({
      baseUrl: this.url,
      token: options.token,
      directory: options.directory,
      strictLoopback: true,
      fetch: options.fetch
    })
  }

  static fromStateFile(daemonDir?: string): PsionicDaemonClient | undefined {
    const state = readDaemonStateFile(daemonDir)
    if (!state) return undefined
    return new PsionicDaemonClient({ url: state.url, token: state.token })
  }

  async health(): Promise<DaemonHealthResponse> {
    const h = await runClientEffect(this.inner.health())
    return {
      ok: true,
      schemaVersion: DAEMON_SCHEMA_VERSION,
      pid: h.pid,
      version: h.version,
      startedAt: h.startedAt,
      uptimeMs: h.uptimeMs,
      sessionCount: h.totalSessions,
      runningSessionCount: h.activeSessions
    }
  }

  async createSession(input: CreateManagedSessionInput = {}): Promise<ManagedSessionInfo> {
    const created = await runClientEffect(
      this.inner.createSession({
        sessionID: input.sessionId,
        cwd: input.cwd,
        model: input.model ?? input.endpoint?.model,
        baseUrl: input.baseUrl ?? input.endpoint?.baseUrl,
        systemPrompt: input.systemPrompt,
        permissionMode: input.permissionMode,
        maxEventBufferSize: input.maxEventBufferSize
      })
    )
    return toManagedSessionInfo(created)
  }

  async listSessions(): Promise<ReadonlyArray<ManagedSessionInfo>> {
    const list = await runClientEffect(this.inner.listSessions())
    return list.map(toManagedSessionInfo)
  }

  async getSession(sessionId: string): Promise<ManagedSessionInfo> {
    const s = await runClientEffect(this.inner.getSession(sessionId))
    return toManagedSessionInfo(s)
  }

  async sendPrompt(
    sessionId: string,
    input: SendDaemonPromptInput
  ): Promise<SendDaemonPromptResponse> {
    const res = await runClientEffect(
      this.inner.prompt(sessionId, {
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
    decision: ToolApprovalDecision,
    source?: string
  ): Promise<RespondApprovalResponse> {
    const settled = await runBoundary(
      this.inner
        .settleApproval(sessionId, approvalId, {
          decision,
          source
        })
        .pipe(
          Effect.match({
            onSuccess: (okRes) => ({ ok: true as const, value: okRes }),
            onFailure: (err) => ({ ok: false as const, err })
          })
        )
    )
    if (settled.ok) {
      return {
        ok: true,
        sessionId: settled.value.sessionID,
        approvalId: settled.value.approvalID,
        decision: settled.value.decision
      }
    }
    if (settled.err._tag === "ApprovalAlreadySettledError") {
      return {
        ok: false,
        sessionId,
        approvalId,
        alreadyResolved: true
      }
    }
    throw toDaemonClientError(settled.err)
  }

  async logs(
    sessionId: string,
    options: { readonly sinceSeq?: number | undefined; readonly limit?: number | undefined } = {}
  ): Promise<DaemonLogsResponse> {
    const summary = await runClientEffect(this.inner.getSession(sessionId))
    const entries = await runClientEffect(
      this.inner.readSessionLog(sessionId, {
        afterSeq: options.sinceSeq ?? 0,
        limit: options.limit
      })
    )
    return {
      sessionId,
      latestSeq: summary.latestSeq,
      oldestBufferedSeq: summary.oldestBufferedSeq,
      events: entries.map(toDaemonSessionEvent)
    }
  }

  async stop(sessionId: string): Promise<ManagedSessionInfo> {
    const res = await runClientEffect(
      this.inner.abort(sessionId, { reason: "user", stopSession: true })
    )
    return toManagedSessionInfo(res.session)
  }

  async respawn(sessionId: string): Promise<ManagedSessionInfo> {
    const res = await runClientEffect(this.inner.respawn(sessionId))
    return toManagedSessionInfo(res)
  }

  async remove(sessionId: string): Promise<RemoveSessionResponse> {
    const res = await runClientEffect(this.inner.removeSession(sessionId))
    return {
      removed: true,
      sessionId: res.sessionID
    }
  }

  async shutdown(): Promise<{ readonly ok: true; readonly shuttingDown: true }> {
    const res = await runClientEffect(this.inner.shutdown())
    return { ok: res.ok, shuttingDown: res.shuttingDown }
  }

  private buildAuthHeaders(extra: Record<string, string> = {}): Record<string, string> {
    const headers: Record<string, string> = { ...extra }
    if (this.token && this.token.trim().length > 0) {
      headers["authorization"] = `Bearer ${this.token}`
    }
    if (this.directory && this.directory.trim().length > 0) {
      headers[PSIONIC_DIRECTORY_HEADER] = encodeURIComponent(this.directory)
    }
    return headers
  }

  private async postSkillsJson<T>(
    endpointPath: string,
    payload: unknown,
    decode: (raw: unknown) => T
  ): Promise<T> {
    const res = await this.fetchImpl(`${this.url}${endpointPath}`, {
      method: "POST",
      headers: this.buildAuthHeaders({ "content-type": "application/json" }),
      body: JSON.stringify(payload)
    })
    const text = await res.text()
    if (!res.ok) {
      let msg = `Daemon request '${endpointPath}' failed with status ${res.status}`
      try {
        const parsed = JSON.parse(text) as { message?: unknown }
        if (typeof parsed.message === "string" && parsed.message.length > 0) {
          msg = parsed.message
        }
      } catch {
        if (text.trim().length > 0) msg = text.trim()
      }
      throw new DaemonClientError(msg, res.status)
    }
    const rawJson: unknown = text.trim().length > 0 ? JSON.parse(text) : {}
    return decode(rawJson)
  }

  async listSkills(input: DaemonSkillsListInput = {}): Promise<DaemonSkillsListResponse> {
    return this.postSkillsJson(
      "/api/skills/list",
      input,
      Schema.decodeUnknownSync(SkillsListResponseSchema)
    )
  }

  async writeSkillConfig(
    input: DaemonSkillsConfigWriteInput
  ): Promise<DaemonSkillsConfigWriteResponse> {
    return this.postSkillsJson(
      "/api/skills/config/write",
      input,
      Schema.decodeUnknownSync(SkillsConfigWriteResponseSchema)
    )
  }

  async setSkillExtraRoots(
    input: DaemonSkillsExtraRootsSetInput
  ): Promise<DaemonSkillsExtraRootsSetResponse> {
    return this.postSkillsJson(
      "/api/skills/extraRoots/set",
      input,
      Schema.decodeUnknownSync(SkillsExtraRootsSetResponseSchema)
    )
  }

  async getWalletStatus(
    options: { readonly sync?: boolean | undefined } = {}
  ): Promise<WalletRuntimeSnapshot> {
    if (typeof __PSIONIC_FEATURE_WALLET__ === "undefined" || !__PSIONIC_FEATURE_WALLET__) {
      throw new DaemonClientError("Wallet endpoints are disabled in this build.", 404)
    }
    const qs = options.sync ? "?sync=true" : ""
    const res = await this.fetchImpl(`${this.url}/api/wallet/status${qs}`, {
      method: "GET",
      headers: this.buildAuthHeaders({ accept: "application/json" })
    })
    const text = await res.text()
    if (!res.ok) {
      let msg = `Daemon request '/api/wallet/status' failed with status ${res.status}`
      try {
        const parsed = JSON.parse(text) as { message?: unknown }
        if (typeof parsed.message === "string" && parsed.message.length > 0) msg = parsed.message
      } catch {
        if (text.trim().length > 0) msg = text.trim()
      }
      throw new DaemonClientError(msg, res.status)
    }
    return JSON.parse(text) as WalletRuntimeSnapshot
  }

  async runWalletAction<T = unknown>(
    action: string,
    payload: Record<string, unknown> = {}
  ): Promise<T> {
    if (typeof __PSIONIC_FEATURE_WALLET__ === "undefined" || !__PSIONIC_FEATURE_WALLET__) {
      throw new DaemonClientError("Wallet endpoints are disabled in this build.", 404)
    }
    const res = await this.fetchImpl(`${this.url}/api/wallet/action`, {
      method: "POST",
      headers: this.buildAuthHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ action, payload })
    })
    const text = await res.text()
    if (!res.ok) {
      let msg = `Daemon wallet action '${action}' failed with status ${res.status}`
      try {
        const parsed = JSON.parse(text) as { message?: unknown }
        if (typeof parsed.message === "string" && parsed.message.length > 0) msg = parsed.message
      } catch {
        if (text.trim().length > 0) msg = text.trim()
      }
      throw new DaemonClientError(msg, res.status)
    }
    return (text.trim().length > 0 ? JSON.parse(text) : {}) as T
  }

  subscribeWalletEvents(
    options: {
      readonly signal?: AbortSignal | undefined
      readonly onSnapshot?: ((snapshot: WalletRuntimeSnapshot) => void) | undefined
    } = {}
  ): WalletEventStreamHandle {
    if (typeof __PSIONIC_FEATURE_WALLET__ === "undefined" || !__PSIONIC_FEATURE_WALLET__) {
      return {
        ready: Promise.resolve(),
        disconnect: () => {},
        closed: Promise.resolve()
      }
    }
    const abortCtrl = new AbortController()
    let ended = false
    let resolveClosed!: () => void
    let resolveReady!: () => void
    let rejectReady!: (err: unknown) => void
    let readySettled = false

    const closed = new Promise<void>((resolve) => {
      resolveClosed = resolve
    })
    const ready = new Promise<void>((resolve, reject) => {
      resolveReady = resolve
      rejectReady = reject
    })
    // Prevent unhandled rejections if callers don't explicitly await `ready`.
    ready.catch(() => {})

    const markReady = (): void => {
      if (readySettled) return
      readySettled = true
      resolveReady()
    }
    const failReady = (err: Error): void => {
      if (readySettled) return
      readySettled = true
      rejectReady(err)
    }
    const finish = (err?: Error): void => {
      if (ended) return
      ended = true
      if (err) failReady(err)
      else markReady()
      resolveClosed()
    }
    const disconnect = (): void => {
      if (!abortCtrl.signal.aborted) abortCtrl.abort()
      finish()
    }

    if (options.signal?.aborted) {
      finish()
    } else {
      options.signal?.addEventListener("abort", disconnect, { once: true })
      void (async () => {
        const res = await this.fetchImpl(`${this.url}/api/wallet/events`, {
          method: "GET",
          headers: this.buildAuthHeaders({ accept: "text/event-stream" }),
          signal: abortCtrl.signal
        })
        if (!res.ok || !res.body) {
          throw new DaemonClientError(
            `Failed to subscribe to /api/wallet/events (status ${res.status})`,
            res.status
          )
        }
        markReady()
        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ""
        try {
          for (;;) {
            const step = await reader.read()
            if (step.done || ended) break
            buffer += decoder.decode(step.value, { stream: true })
            let sepIdx = buffer.indexOf("\n\n")
            while (sepIdx !== -1) {
              const rawFrame = buffer.slice(0, sepIdx)
              buffer = buffer.slice(sepIdx + 2)
              sepIdx = buffer.indexOf("\n\n")
              const dataLines: Array<string> = []
              for (const line of rawFrame.split("\n")) {
                if (line.startsWith("data:")) {
                  dataLines.push(line.slice(5).trimStart())
                }
              }
              if (dataLines.length === 0) continue
              try {
                const parsed = JSON.parse(dataLines.join("\n")) as WalletRuntimeSnapshot
                if (parsed && typeof parsed.balanceSats === "number") {
                  options.onSnapshot?.(parsed)
                }
              } catch {
                // Ignore malformed or keep-alive frames
              }
            }
          }
          finish()
        } finally {
          void reader.cancel().catch(() => undefined)
        }
      })()
        .catch((err) => {
          if (abortCtrl.signal.aborted) finish()
          else finish(err instanceof Error ? err : new Error(String(err)))
        })
        .finally(() => {
          options.signal?.removeEventListener("abort", disconnect)
        })
    }

    return { ready, disconnect, closed }
  }

  subscribeSkillsChanged(
    options: {
      readonly cwd?: string | undefined
      readonly signal?: AbortSignal | undefined
      readonly onEvent?: ((event: DaemonSkillsChangedEvent) => void) | undefined
    } = {}
  ): SkillsEventStreamHandle {
    const abortCtrl = new AbortController()
    const queue: Array<DaemonSkillsChangedEvent> = []
    const waiters: Array<(res: IteratorResult<DaemonSkillsChangedEvent>) => void> = []
    let ended = false
    let streamError: Error | undefined
    let resolveClosed!: () => void
    let resolveReady!: () => void
    let rejectReady!: (err: unknown) => void
    let readySettled = false

    const closed = new Promise<void>((resolve) => {
      resolveClosed = resolve
    })
    const ready = new Promise<void>((resolve, reject) => {
      resolveReady = resolve
      rejectReady = reject
    })

    const markReady = (): void => {
      if (readySettled) return
      readySettled = true
      resolveReady()
    }

    const failReady = (err: Error): void => {
      if (readySettled) return
      readySettled = true
      rejectReady(err)
    }

    const finish = (err?: Error): void => {
      if (ended) return
      ended = true
      if (err) {
        streamError = err
        failReady(err)
      } else {
        markReady()
      }
      while (waiters.length > 0) {
        waiters.shift()?.({ value: undefined, done: true })
      }
      resolveClosed()
    }

    const disconnect = (): void => {
      if (!abortCtrl.signal.aborted) {
        abortCtrl.abort()
      }
      finish()
    }

    if (options.signal?.aborted) {
      finish()
    } else {
      options.signal?.addEventListener("abort", disconnect, { once: true })
      const search = options.cwd ? `?cwd=${encodeURIComponent(options.cwd)}` : ""
      void (async () => {
        const res = await this.fetchImpl(`${this.url}/api/skills/events${search}`, {
          method: "GET",
          headers: this.buildAuthHeaders({ accept: "text/event-stream" }),
          signal: abortCtrl.signal
        })
        if (!res.ok || !res.body) {
          throw new DaemonClientError(
            `Failed to subscribe to /api/skills/events (status ${res.status})`,
            res.status
          )
        }
        markReady()
        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ""
        try {
          for (;;) {
            const step = await reader.read()
            if (step.done || ended) break
            buffer += decoder.decode(step.value, { stream: true })
            let sepIdx = buffer.indexOf("\n\n")
            while (sepIdx !== -1) {
              const rawFrame = buffer.slice(0, sepIdx)
              buffer = buffer.slice(sepIdx + 2)
              sepIdx = buffer.indexOf("\n\n")
              const dataLines: Array<string> = []
              for (const line of rawFrame.split("\n")) {
                if (line.startsWith("data:")) {
                  dataLines.push(line.slice(5).trimStart())
                }
              }
              if (dataLines.length === 0) continue
              try {
                const rawObj: unknown = JSON.parse(dataLines.join("\n"))
                const decoded = Schema.decodeUnknownSync(SkillsChangedNotificationSchema)(rawObj)
                const ev: DaemonSkillsChangedEvent = {
                  type: "skills_changed",
                  method: "skills/changed",
                  ...decoded
                }
                options.onEvent?.(ev)
                const waiter = waiters.shift()
                if (waiter) {
                  waiter({ value: ev, done: false })
                } else {
                  queue.push(ev)
                }
              } catch {
                // Ignore non-matching frames
              }
            }
          }
          finish()
        } finally {
          void reader.cancel().catch(() => undefined)
        }
      })()
        .catch((err) => {
          if (abortCtrl.signal.aborted) {
            finish()
          } else {
            finish(err instanceof Error ? err : new Error(String(err)))
          }
        })
        .finally(() => {
          options.signal?.removeEventListener("abort", disconnect)
        })
    }

    const iterator: AsyncIterator<DaemonSkillsChangedEvent> = {
      next: async () => {
        if (queue.length > 0) {
          return { value: queue.shift()!, done: false }
        }
        if (ended) {
          if (streamError) {
            const err = streamError
            streamError = undefined
            throw err
          }
          return { value: undefined, done: true }
        }
        return new Promise((resolve) => {
          waiters.push(resolve)
        })
      },
      return: async () => {
        disconnect()
        return { value: undefined, done: true }
      }
    }

    return {
      ready,
      disconnect,
      closed,
      [Symbol.asyncIterator]: () => iterator
    }
  }

  attach(
    sessionId: string,
    options: { readonly sinceSeq?: number | undefined; readonly signal?: AbortSignal | undefined } = {}
  ): AttachStreamHandle {
    const abortCtrl = new AbortController()
    const queue: Array<DaemonSessionEvent> = []
    const waiters: Array<(res: IteratorResult<DaemonSessionEvent>) => void> = []
    let ended = false
    let streamError: Error | undefined
    let resolveClosed!: () => void
    const closed = new Promise<void>((resolve) => {
      resolveClosed = resolve
    })

    const finish = (err?: Error): void => {
      if (ended) return
      ended = true
      if (err) streamError = err
      while (waiters.length > 0) {
        waiters.shift()?.({ value: undefined, done: true })
      }
      resolveClosed()
    }

    const disconnect = (): void => {
      if (!abortCtrl.signal.aborted) {
        abortCtrl.abort()
      }
      finish()
    }

    if (options.signal?.aborted) {
      finish()
    } else {
      options.signal?.addEventListener("abort", disconnect, { once: true })
      const fiber = forkBoundary(
        this.inner
          .followSessionLog(sessionId, {
            afterSeq: options.sinceSeq ?? 0,
            follow: true,
            signal: abortCtrl.signal
          })
          .pipe(
            Stream.runForEach((entry) =>
              Effect.sync(() => {
                if (ended) return
                const mapped = toDaemonSessionEvent(entry)
                const waiter = waiters.shift()
                if (waiter) {
                  waiter({ value: mapped, done: false })
                } else {
                  queue.push(mapped)
                }
              })
            )
          )
      )
      fiber.addObserver((exit) => {
        options.signal?.removeEventListener("abort", disconnect)
        if (Exit.isSuccess(exit) || abortCtrl.signal.aborted) {
          finish()
        } else {
          finish(new Error("Daemon SSE attach stream terminated unexpectedly"))
        }
      })
    }

    const iterator: AsyncIterator<DaemonSessionEvent> = {
      next: async () => {
        if (queue.length > 0) {
          return { value: queue.shift()!, done: false }
        }
        if (ended) {
          if (streamError) {
            const err = streamError
            streamError = undefined
            throw err
          }
          return { value: undefined, done: true }
        }
        return new Promise((resolve) => {
          waiters.push(resolve)
        })
      },
      return: async () => {
        disconnect()
        return { value: undefined, done: true }
      }
    }

    return {
      disconnect,
      closed,
      [Symbol.asyncIterator]: () => iterator
    }
  }
}

export interface DaemonSpawnCommand {
  readonly command: string
  readonly argsPrefix?: ReadonlyArray<string> | undefined
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    return code === "EPERM"
  }
}

function removeStaleDaemonStateFileSync(daemonDir: string, expectedToken?: string): void {
  const statePath = getDaemonStateFilePath(daemonDir)
  if (expectedToken) {
    removeServiceRegistrationIfOwnedSync(statePath, expectedToken)
    return
  }
  try {
    fs.rmSync(statePath, { force: true })
  } catch {
    // Best-effort stale state file cleanup
  }
}

export function resolveDaemonSelfSpawnCommand(
  options: {
    readonly execPath?: string | undefined
    readonly execArgv?: ReadonlyArray<string> | undefined
    readonly argv?: ReadonlyArray<string> | undefined
    readonly fileExists?: ((filePath: string) => boolean) | undefined
  } = {}
): DaemonSpawnCommand {
  const execPath = options.execPath ?? process.execPath
  const execArgv = options.execArgv ?? process.execArgv
  const argv = options.argv ?? process.argv
  const entryArg = argv[1]
  const fileExists = options.fileExists ?? ((p: string) => fs.existsSync(p))

  // Bun compiled standalone binaries expose virtual `$bunfs` / `~BUN` argv[1]
  // and `process.execPath` IS the standalone `psionic-code` executable.
  if (
    entryArg &&
    (entryArg.includes("/$bunfs/") ||
      entryArg.includes("\\$bunfs\\") ||
      entryArg.includes("~BUN"))
  ) {
    return { command: execPath, argsPrefix: [] }
  }

  const execBase = path.basename(execPath).toLowerCase()
  const isRuntimeInterpreter =
    execBase === "bun" ||
    execBase === "bun.exe" ||
    execBase === "node" ||
    execBase === "node.exe"

  if (!isRuntimeInterpreter) {
    return { command: execPath, argsPrefix: [] }
  }

  if (entryArg && fileExists(entryArg)) {
    return { command: execPath, argsPrefix: [...execArgv, entryArg] }
  }

  const fallbackCliPath = fileURLToPath(new URL("../cli.ts", import.meta.url))
  if (fileExists(fallbackCliPath)) {
    return { command: execPath, argsPrefix: [...execArgv, fallbackCliPath] }
  }

  return { command: execPath, argsPrefix: [] }
}

export async function runDaemonCliCommand(options: {
  readonly action:
    | "start"
    | "status"
    | "stop"
    | "ps"
    | "attach"
    | "logs"
    | "stop-session"
    | "respawn"
    | "rm"
  readonly sessionId?: string | undefined
  readonly daemonDir?: string | undefined
  readonly port?: number | undefined
  readonly sinceSeq?: number | undefined
  readonly limit?: number | undefined
  readonly json?: boolean | undefined
  readonly foreground?: boolean | undefined
  readonly stdinLease?: boolean | undefined
  readonly startupTimeoutMs?: number | undefined
  readonly spawnCommand?: DaemonSpawnCommand | undefined
}): Promise<number> {
  const daemonDir = options.daemonDir ?? resolveDefaultDaemonDir()

  if (options.action === "start") {
    if (!options.stdinLease) {
      const existingState = readDaemonStateFile(daemonDir)
      const existing = existingState
        ? new PsionicDaemonClient({ url: existingState.url, token: existingState.token })
        : undefined
      if (existing && existingState) {
        try {
          const health = await existing.health()
          if (options.json) {
            process.stdout.write(
              `${JSON.stringify({ alreadyRunning: true, url: existing.url, health })}\n`
            )
          } else {
            process.stdout.write(
              `Psionic Code daemon is already running at ${existing.url} (pid ${health.pid}, ${health.sessionCount} session(s)).\n`
            )
          }
          return 0
        } catch {
          // Stale service.json; remove dead state file before starting fresh
          if (!isProcessAlive(existingState.pid)) {
            removeStaleDaemonStateFileSync(daemonDir, existingState.token)
          }
        }
      }
    }

    if (!options.foreground && !options.stdinLease) {
      fs.mkdirSync(daemonDir, { recursive: true, mode: 0o700 })
      const logPath = path.join(daemonDir, "daemon.log")
      const stateFilePath = getDaemonStateFilePath(daemonDir)
      const spawnSpec = options.spawnCommand ?? resolveDaemonSelfSpawnCommand()
      const childArgs: Array<string> = [
        ...(spawnSpec.argsPrefix ?? []),
        "daemon",
        "start",
        "--foreground",
        "--daemon-dir",
        daemonDir
      ]
      if (options.port !== undefined && options.port > 0) {
        childArgs.push("--port", String(options.port))
      }

      const logFd = fs.openSync(logPath, "a", 0o600)
      let spawnError: Error | undefined
      let earlyExit: { readonly code: number | null; readonly signal: NodeJS.Signals | null } | undefined
      let child: ReturnType<typeof spawn> | undefined
      try {
        child = spawn(spawnSpec.command, childArgs, {
          detached: true,
          stdio: ["ignore", logFd, logFd],
          env: process.env
        })
      } finally {
        try {
          fs.closeSync(logFd)
        } catch {
          // Ignore close errors
        }
      }

      child.once("error", (err) => {
        spawnError = err
      })
      child.once("exit", (code, signal) => {
        earlyExit = { code, signal }
      })
      child.unref()

      const timeoutMs = Math.max(250, options.startupTimeoutMs ?? 5_000)
      const deadline = Date.now() + timeoutMs
      try {
        while (Date.now() < deadline) {
          if (spawnError) {
            process.stderr.write(
              `Failed to start Psionic Code daemon: ${spawnError.message}\n`
            )
            return 1
          }
          if (earlyExit !== undefined) {
            process.stderr.write(
              `Psionic Code daemon exited prematurely (code=${earlyExit.code ?? "null"}, signal=${earlyExit.signal ?? "null"}). Check ${logPath}\n`
            )
            return 1
          }
          const candidate = PsionicDaemonClient.fromStateFile(daemonDir)
          if (candidate) {
            try {
              const health = await candidate.health()
              if (options.json) {
                process.stdout.write(
                  `${JSON.stringify({
                    started: true,
                    url: candidate.url,
                    pid: health.pid,
                    stateFile: stateFilePath,
                    logFile: logPath
                  })}\n`
                )
              } else {
                process.stdout.write(
                  `Psionic Code daemon started on ${candidate.url} (pid ${health.pid}, state: ${stateFilePath}).\n`
                )
              }
              return 0
            } catch {
              // Daemon is still initializing
            }
          }
          await new Promise((r) => setTimeout(r, 50))
        }
      } finally {
        child.removeAllListeners("error")
        child.removeAllListeners("exit")
      }

      process.stderr.write(
        `Timed out waiting for Psionic Code daemon to start (state dir: ${daemonDir}, log: ${logPath}).\n`
      )
      return 1
    }

    const server = new PsionicDaemonServer({
      daemonDir,
      port: options.port ?? 0
    })
    const state = await server.start()
    if (options.stdinLease) {
      process.stdout.write(`${JSON.stringify({ url: state.url, token: state.token })}\n`)
      await Promise.race([
        runBoundary(waitForStdinClose()),
        server.waitForShutdown()
      ])
      await server.stop()
      return 0
    }

    if (options.json) {
      process.stdout.write(
        `${JSON.stringify({ started: true, url: state.url, pid: state.pid, stateFile: server.statePath })}\n`
      )
    } else {
      process.stdout.write(
        `Psionic Code daemon listening on ${state.url} (pid ${state.pid}, state: ${server.statePath}).\n`
      )
    }

    let onSigRef: (() => void) | undefined
    try {
      await Promise.race([
        server.waitForShutdown(),
        new Promise<void>((resolve) => {
          onSigRef = (): void => {
            resolve()
          }
          process.once("SIGINT", onSigRef)
          process.once("SIGTERM", onSigRef)
        })
      ])
    } finally {
      if (onSigRef) {
        process.off("SIGINT", onSigRef)
        process.off("SIGTERM", onSigRef)
      }
      await server.stop()
    }
    return 0
  }

  const emitIdleStatus = (staleStateFile = false): number => {
    if (options.action === "status") {
      if (options.json) {
        process.stdout.write(
          `${JSON.stringify({
            running: false,
            status: "stopped",
            daemonDir,
            ...(staleStateFile ? { staleStateFile: true } : {})
          })}\n`
        )
      } else {
        process.stdout.write(
          `Daemon status: stopped (${staleStateFile ? "stale state file; " : ""}not running; state dir: ${daemonDir}). Start with: psionic-code daemon start\n`
        )
      }
      return 0
    }
    if (options.action === "ps") {
      if (options.json) {
        process.stdout.write(
          `${JSON.stringify({
            running: false,
            sessions: [],
            ...(staleStateFile ? { staleStateFile: true } : {})
          })}\n`
        )
      } else {
        process.stdout.write(
          `Daemon status: stopped (no running Psionic Code daemon; 0 managed sessions). Start with: psionic-code daemon start\n`
        )
      }
      return 0
    }
    process.stderr.write(
      `No running Psionic Code daemon found (state dir: ${daemonDir}). Start with: psionic-code daemon start\n`
    )
    return 1
  }

  const stateFile = readDaemonStateFile(daemonDir)
  const client = stateFile
    ? new PsionicDaemonClient({ url: stateFile.url, token: stateFile.token })
    : undefined
  if (!client || !stateFile) {
    return emitIdleStatus(false)
  }

  const emitStaleStateRemoved = (): number => {
    removeStaleDaemonStateFileSync(daemonDir, stateFile.token)
    if (options.json) {
      process.stdout.write(
        `${JSON.stringify({ stopped: true, staleStateFileRemoved: true, url: stateFile.url })}\n`
      )
    } else {
      process.stdout.write(
        "Psionic Code daemon is not running (removed stale state file).\n"
      )
    }
    return 0
  }

  try {
    if (options.action === "status") {
      const health = await client.health()
      if (options.json) {
        process.stdout.write(
          `${JSON.stringify({ running: true, status: "running", url: client.url, health })}\n`
        )
      } else {
        process.stdout.write(
          `Daemon running at ${client.url} (pid ${health.pid}, uptime ${Math.round(health.uptimeMs / 1000)}s, sessions=${health.sessionCount}, running=${health.runningSessionCount}).\n`
        )
      }
      return 0
    }

    if (options.action === "stop") {
      if (!isProcessAlive(stateFile.pid)) {
        return emitStaleStateRemoved()
      }
      try {
        await client.shutdown()
      } catch (stopErr) {
        const latestState = readDaemonStateFile(daemonDir)
        if (!latestState || !isProcessAlive(latestState.pid)) {
          return emitStaleStateRemoved()
        }
        throw stopErr
      }
      const stopDeadline = Date.now() + 2_000
      while (Date.now() < stopDeadline) {
        const latestState = readDaemonStateFile(daemonDir)
        if (!latestState || latestState.token !== stateFile.token) break
        await new Promise((r) => setTimeout(r, 25))
      }
      if (options.json) {
        process.stdout.write(`${JSON.stringify({ stopped: true, url: client.url })}\n`)
      } else {
        process.stdout.write(`Stopped Psionic Code daemon at ${client.url}.\n`)
      }
      return 0
    }

    if (options.action === "ps") {
      const sessions = await client.listSessions()
      if (options.json) {
        process.stdout.write(`${JSON.stringify({ running: true, sessions })}\n`)
      } else if (sessions.length === 0) {
        process.stdout.write("No managed sessions on daemon.\n")
      } else {
        for (const s of sessions) {
          process.stdout.write(
            `${s.id}\t${s.status}\t${s.model}\tturns=${s.turns}\tseq=${s.latestSeq}\t${s.cwd}\n`
          )
        }
      }
      return 0
    }

    const sid = options.sessionId?.trim()
    if (!sid) {
      process.stderr.write(`Missing session ID for '${options.action}'.\n`)
      return 2
    }

    if (options.action === "logs") {
      const res = await client.logs(sid, {
        sinceSeq: options.sinceSeq,
        limit: options.limit
      })
      if (options.json) {
        process.stdout.write(`${JSON.stringify(res)}\n`)
      } else {
        for (const ev of res.events) {
          process.stdout.write(
            `[#${ev.seq}] ${ev.type} ${JSON.stringify(ev.event ?? ev.prompt ?? ev.error ?? "")}\n`
          )
        }
      }
      return 0
    }

    if (options.action === "attach") {
      const stream = client.attach(sid, { sinceSeq: options.sinceSeq ?? 0 })
      const onSig = (): void => stream.disconnect()
      process.once("SIGINT", onSig)
      process.once("SIGTERM", onSig)
      try {
        for await (const ev of stream) {
          if (options.json) {
            process.stdout.write(`${JSON.stringify(ev)}\n`)
          } else if (ev.type === "turn_event" && ev.event?._tag === "Delta") {
            process.stdout.write(ev.event.text)
          } else {
            process.stdout.write(`[#${ev.seq}] ${ev.type}\n`)
          }
        }
      } finally {
        process.off("SIGINT", onSig)
        process.off("SIGTERM", onSig)
      }
      return 0
    }

    if (options.action === "stop-session") {
      const info = await client.stop(sid)
      process.stdout.write(
        options.json
          ? `${JSON.stringify(info)}\n`
          : `Stopped session ${info.id} (status=${info.status}).\n`
      )
      return 0
    }

    if (options.action === "respawn") {
      const info = await client.respawn(sid)
      process.stdout.write(
        options.json
          ? `${JSON.stringify(info)}\n`
          : `Respawned session ${info.id} (respawnCount=${info.respawnCount}).\n`
      )
      return 0
    }

    if (options.action === "rm") {
      const removed = await client.remove(sid)
      process.stdout.write(
        options.json ? `${JSON.stringify(removed)}\n` : `Removed session ${removed.sessionId}.\n`
      )
      return 0
    }

    return 2
  } catch (err) {
    if (
      (options.action === "status" || options.action === "ps") &&
      err instanceof DaemonClientError &&
      err.statusCode === 502
    ) {
      return emitIdleStatus(true)
    }
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
    return 1
  }
}
