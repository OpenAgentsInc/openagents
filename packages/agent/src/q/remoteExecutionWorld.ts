// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — world.remote-host QExecutionWorld over Tailscale port 47109 + DesktopHostHub fallback #14392 Wave S3)
/**
 * Concrete Remote Execution World (`world.remote-host`) for Agent Q Split Execution
 * (`docs/agent-q/SPLIT_INFERENCE_EXECUTION_SPEC.md` §7, #14392 Wave S3).
 *
 * Transport priority:
 * 1. Direct Tailscale TCP port `47109` (`openagents.history-observer-direct.v1` handshake +
 *    `openagents.host.workspace-tool.v1` NDJSON RPCs) — works offline / in `localOnlyMode`.
 * 2. Optional `DesktopHostHub` RPC fallback when direct Tailscale TCP is unreachable.
 *
 * Supports typed path-confined `FsRead`, `FsWrite`, `FsEdit`, `FsGlob`, `FsGrep`,
 * `StepZeroProbe`, and detached resumable byte-cursor shell execution (`ExecStart`/`ExecPoll`/`ExecKill`)
 * that survives transient Tailscale/Wi-Fi drops with zero dropped stdout/stderr bytes.
 */
import crypto from "node:crypto"
import net from "node:net"
import path from "node:path"
import { Clock, Data, Deferred, Duration, Effect, Exit, Layer, ManagedRuntime, Option } from "effect"
import {
  DEFAULT_HOST_TAILNET_RPC_PORT,
  HOST_WORKSPACE_TOOL_SCHEMA_ID,
  isTailscaleIpv4,
  isTailscaleIpv6
} from "@openagentsinc/shared/agent-q-routing.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import type { QExecutionWorldApi, QSubprocessResult } from "./seams.ts"
import { QExecutionWorld } from "./seams.ts"

const worldRuntime = ManagedRuntime.make(Layer.empty)

const HT_DIRECT_SCHEMA = "openagents.history-observer-direct.v1"
const HT_GRANT_REQUEST_SCHEMA = "openagents.host-tailnet-grant-request.v1"

export interface RemoteHostGrant {
  readonly hostId: string
  readonly hostLabel: string
  readonly grantId: string
  readonly epoch: number
  readonly expiresSec: number
}

export interface RemoteFsReadResult {
  readonly path: string
  readonly binary: boolean
  readonly content: string
  readonly offset: number
  readonly totalLines: number
  readonly truncated: boolean
}

export interface RemoteFsWriteResult {
  readonly path: string
  readonly bytesWritten: number
}

export interface RemoteFsEditResult {
  readonly path: string
  readonly appliedEdits: number
  readonly bytesWritten: number
}

export interface RemoteFsGlobResult {
  readonly cwd: string
  readonly entries: ReadonlyArray<string>
  readonly truncated: boolean
}

export interface RemoteFsGrepMatch {
  readonly path: string
  readonly line: number
  readonly text: string
}

export interface RemoteFsGrepResult {
  readonly cwd: string
  readonly matches: ReadonlyArray<RemoteFsGrepMatch>
  readonly truncated: boolean
}

export interface RemoteStepZeroProbeResult {
  readonly os: string
  readonly arch: string
  readonly shell: string
  readonly cwd: string
  readonly gitBranch: string
  readonly gitHead: string
  readonly gitDirtyCount: number
  readonly topLevelEntries: ReadonlyArray<string>
  readonly toolchains: ReadonlyArray<string>
}

export interface RemoteExecPollResult {
  readonly handle: string
  readonly status: "running" | "completed" | "killed" | "timeout" | "failed"
  readonly running: boolean
  readonly exitCode: number | null
  readonly stdout: string
  readonly stderr: string
  readonly cursor: number
  readonly stderrCursor: number
  readonly hasMore: boolean
  readonly errHasMore: boolean
  readonly eof: boolean
  readonly reset: boolean
}

export interface RemoteHostHubFallbackTransport {
  readonly invokeWorkspaceTool: (
    payload: Readonly<Record<string, unknown>>
  ) => Promise<Readonly<Record<string, unknown>>>
}

export interface RemoteHostTailnetRpcClientOptions {
  /** Target Tailscale IPv4 (`100.64.0.0/10`), Tailscale IPv6 (`fd7a:115c:a1e0::/48`), or `127.0.0.1` for local loop tests. */
  readonly hostIp: string
  readonly port?: number | undefined
  readonly hostLabel?: string | undefined
  readonly rootCwd: string
  readonly devicePubkey?: string | undefined
  readonly deviceLabel?: string | undefined
  /** Pre-minted grant (skips automatic `ht_grant_request` when provided). */
  readonly grant?: RemoteHostGrant | undefined
  /** Allow loopback IP `127.0.0.1` for local integration tests (default `false`). */
  readonly allowLoopbackForTest?: boolean | undefined
  /** Optional `DesktopHostHub` fallback transport when direct Tailscale TCP cannot connect. */
  readonly hubFallback?: RemoteHostHubFallbackTransport | undefined
  readonly connectTimeoutMs?: number | undefined
  readonly rpcTimeoutMs?: number | undefined
}

const assertSafeRemoteRpcHost = (ip: string, allowLoopback: boolean): string => {
  const clean = ip.trim().replace(/^\[|\]$/g, "")
  if (isTailscaleIpv4(clean) || isTailscaleIpv6(clean)) return clean
  if (allowLoopback && (clean === "127.0.0.1" || clean === "::1" || clean === "localhost")) {
    return clean
  }
  throw new Error(
    `RemoteHostTailnetRpcClient refused non-Tailscale address "${ip}" (only 100.64.0.0/10 or fd7a:115c:a1e0::/48 permitted).`
  )
}

export class RemoteExecutionWorldError extends Data.TaggedError("RemoteExecutionWorldError")<{
  readonly message: string
  readonly code?: string | undefined
  readonly cause?: unknown
}> {}

const toRemoteWorldError = (err: unknown, code?: string): RemoteExecutionWorldError =>
  err instanceof RemoteExecutionWorldError
    ? err
    : new RemoteExecutionWorldError({
        message: err instanceof Error ? err.message : String(err),
        ...(code !== undefined ? { code } : {}),
        cause: err
      })

const writeSocketLineEffect = (
  sock: net.Socket,
  data: string
): Effect.Effect<void, RemoteExecutionWorldError> =>
  Effect.callback<void, RemoteExecutionWorldError>((resume) => {
    let settled = false
    sock.write(data, "utf8", (err) => {
      if (settled) return
      settled = true
      if (err) {
        resume(Effect.fail(toRemoteWorldError(err)))
      } else {
        resume(Effect.void)
      }
    })
    return Effect.sync(() => {
      settled = true
    })
  })

export class RemoteHostTailnetRpcClient {
  readonly hostIp: string
  readonly port: number
  readonly rootCwd: string
  readonly devicePubkey: string
  readonly deviceLabel: string
  private readonly connectTimeoutMs: number
  private readonly rpcTimeoutMs: number
  private readonly hubFallback?: RemoteHostHubFallbackTransport | undefined
  private grant: RemoteHostGrant | null
  private hostLabel: string
  private socket: net.Socket | null = null
  private lineBuf = ""
  private connectingDeferred: Deferred.Deferred<void, RemoteExecutionWorldError> | null = null
  private readonly pending = new Map<
    string,
    Deferred.Deferred<Record<string, unknown>, RemoteExecutionWorldError>
  >()
  private closed = false

  constructor(options: RemoteHostTailnetRpcClientOptions) {
    this.hostIp = assertSafeRemoteRpcHost(options.hostIp, options.allowLoopbackForTest === true)
    this.port = options.port ?? DEFAULT_HOST_TAILNET_RPC_PORT
    this.rootCwd = options.rootCwd
    this.hostLabel = options.hostLabel?.trim() || options.hostIp
    this.devicePubkey = options.devicePubkey?.trim() || crypto.randomBytes(32).toString("hex")
    this.deviceLabel = options.deviceLabel?.trim() || "OpenAgents Controller"
    this.grant = options.grant ?? null
    this.hubFallback = options.hubFallback
    this.connectTimeoutMs = options.connectTimeoutMs ?? 4_000
    this.rpcTimeoutMs = options.rpcTimeoutMs ?? 15_000
  }

  getHostId(): string {
    return this.grant?.hostId ?? this.hostIp
  }

  getHostLabel(): string {
    return this.grant?.hostLabel ?? this.hostLabel
  }

  /** Tears down the current TCP socket (useful for testing mid-exec disconnect & cursor resume). */
  dropSocketForReconnect(): void {
    this.destroySocket(
      new RemoteExecutionWorldError({ message: "Tailscale direct TCP socket dropped" })
    )
  }

  close(): void {
    this.closed = true
    this.destroySocket(
      new RemoteExecutionWorldError({ message: "RemoteHostTailnetRpcClient closed" })
    )
  }

  private destroySocket(reason: RemoteExecutionWorldError): void {
    if (this.socket) {
      try {
        this.socket.destroy()
      } catch (err) {
        recordNonFatalError("remoteExecutionWorld.destroySocket", err)
      }
      this.socket = null
    }
    this.lineBuf = ""
    for (const [id, deferred] of this.pending.entries()) {
      this.pending.delete(id)
      worldRuntime.runSync(Deferred.done(deferred, Exit.fail(reason)))
    }
  }

  ensureGrantEffect(force = false): Effect.Effect<RemoteHostGrant, RemoteExecutionWorldError> {
    const self = this
    return Effect.gen(function* () {
      const nowSec = Math.floor((yield* Clock.currentTimeMillis) / 1000)
      if (!force && self.grant && self.grant.expiresSec > nowSec + 60) {
        return self.grant
      }
      const reqLine =
        JSON.stringify({
          v: HT_GRANT_REQUEST_SCHEMA,
          requires: [],
          device: self.devicePubkey,
          label: self.deviceLabel
        }) + "\n"
      const replyLine = yield* self.oneShotLineEffect(reqLine)
      const parsed = yield* Effect.try({
        try: () => JSON.parse(replyLine) as Record<string, unknown>,
        catch: (err) => toRemoteWorldError(err)
      })
      if (typeof parsed["refused"] === "string" && parsed["refused"].length > 0) {
        return yield* Effect.fail(
          new RemoteExecutionWorldError({
            message: `Tailnet direct grant refused by ${self.hostIp}: ${parsed["refused"]}`
          })
        )
      }
      if (
        typeof parsed["host"] !== "string" ||
        typeof parsed["grant"] !== "string" ||
        typeof parsed["epoch"] !== "number"
      ) {
        return yield* Effect.fail(
          new RemoteExecutionWorldError({
            message: `Malformed tailnet grant response from ${self.hostIp}`
          })
        )
      }
      const grant: RemoteHostGrant = {
        hostId: parsed["host"],
        hostLabel:
          typeof parsed["label"] === "string" && parsed["label"].trim().length > 0
            ? parsed["label"].trim()
            : self.hostLabel,
        grantId: parsed["grant"],
        epoch: parsed["epoch"],
        expiresSec:
          typeof parsed["expires"] === "number" ? parsed["expires"] : nowSec + 86_400
      }
      self.grant = grant
      self.hostLabel = grant.hostLabel
      return grant
    })
  }

  async ensureGrant(force = false): Promise<RemoteHostGrant> {
    return worldRuntime.runPromise(this.ensureGrantEffect(force))
  }

  private oneShotLineEffect(line: string): Effect.Effect<string, RemoteExecutionWorldError> {
    const self = this
    const readLine = Effect.callback<string, RemoteExecutionWorldError>((resume) => {
      const sock = net.createConnection({ host: self.hostIp, port: self.port })
      let buf = ""
      let settled = false
      const cleanup = (): void => {
        sock.off("error", onError)
        sock.off("connect", onConnect)
        sock.off("data", onData)
        sock.off("close", onClose)
        try {
          sock.destroy()
        } catch (err) {
          recordNonFatalError("remoteExecutionWorld.oneShotDestroy", err)
        }
      }
      const done = (err: RemoteExecutionWorldError | null, res?: string): void => {
        if (settled) return
        settled = true
        cleanup()
        if (err) resume(Effect.fail(err))
        else resume(Effect.succeed(res ?? ""))
      }
      const onError = (err: Error): void => {
        done(toRemoteWorldError(err))
      }
      const onConnect = (): void => {
        sock.write(line, "utf8")
      }
      const onData = (chunk: Buffer): void => {
        buf += chunk.toString("utf8")
        const nl = buf.indexOf("\n")
        if (nl >= 0) {
          done(null, buf.slice(0, nl).trim())
        }
      }
      const onClose = (): void => {
        if (!settled) {
          done(
            new RemoteExecutionWorldError({
              message: `Tailnet RPC socket closed before reply from ${self.hostIp}`
            })
          )
        }
      }
      sock.once("error", onError)
      sock.once("connect", onConnect)
      sock.on("data", onData)
      sock.once("close", onClose)
      return Effect.sync(() => {
        settled = true
        cleanup()
      })
    })

    return readLine.pipe(
      Effect.timeoutOption(Duration.millis(self.connectTimeoutMs)),
      Effect.flatMap((opt) =>
        Option.isSome(opt)
          ? Effect.succeed(opt.value)
          : Effect.fail(
              new RemoteExecutionWorldError({
                message: `Tailnet RPC connect timeout to ${self.hostIp}:${self.port}`
              })
            )
      )
    )
  }

  private openDirectSocketHandshakeEffect(): Effect.Effect<void, RemoteExecutionWorldError> {
    const self = this
    const connect = Effect.callback<void, RemoteExecutionWorldError>((resume) => {
      const sock = net.createConnection({ host: self.hostIp, port: self.port })
      let handshakeBuf = ""
      let handshaked = false
      let settled = false

      const handlePostHandshakeData = (text: string): void => {
        self.lineBuf += text
        while (true) {
          const nl = self.lineBuf.indexOf("\n")
          if (nl < 0) break
          const rawLine = self.lineBuf.slice(0, nl).trim()
          self.lineBuf = self.lineBuf.slice(nl + 1)
          if (!rawLine) continue
          try {
            const parsed = JSON.parse(rawLine) as Record<string, unknown>
            const reqId = typeof parsed["requestId"] === "string" ? parsed["requestId"] : ""
            const pend = self.pending.get(reqId)
            if (pend) {
              self.pending.delete(reqId)
              worldRuntime.runSync(Deferred.done(pend, Exit.succeed(parsed)))
            }
          } catch (err) {
            recordNonFatalError("remoteExecutionWorld.parsePostHandshakeLine", err)
          }
        }
      }

      const fail = (err: RemoteExecutionWorldError): void => {
        if (settled) return
        settled = true
        sock.off("data", onData)
        sock.off("error", onError)
        sock.off("close", onClose)
        sock.off("connect", onConnect)
        try {
          sock.destroy()
        } catch (destroyErr) {
          recordNonFatalError("remoteExecutionWorld.handshakeDestroy", destroyErr)
        }
        resume(Effect.fail(err))
      }

      const onData = (chunk: Buffer): void => {
        const text = chunk.toString("utf8")
        if (!handshaked) {
          handshakeBuf += text
          const nl = handshakeBuf.indexOf("\n")
          if (nl < 0) return
          const ackRaw = handshakeBuf.slice(0, nl).trim()
          const remainder = handshakeBuf.slice(nl + 1)
          try {
            const ack = JSON.parse(ackRaw) as Record<string, unknown>
            if (typeof ack["refused"] === "string" && ack["refused"].length > 0) {
              fail(
                new RemoteExecutionWorldError({
                  message: `Tailnet direct session refused by ${self.hostIp}: ${ack["refused"]}`
                })
              )
              return
            }
            handshaked = true
            settled = true
            self.socket = sock
            self.lineBuf = ""
            if (remainder.length > 0) handlePostHandshakeData(remainder)
            resume(Effect.void)
          } catch (err) {
            fail(toRemoteWorldError(err))
          }
          return
        }
        handlePostHandshakeData(text)
      }

      const onError = (err: Error): void => {
        const e = toRemoteWorldError(err)
        if (!handshaked) fail(e)
        else self.destroySocket(e)
      }

      const onClose = (): void => {
        if (!handshaked) {
          fail(
            new RemoteExecutionWorldError({
              message: `Direct socket closed during handshake with ${self.hostIp}`
            })
          )
        } else {
          self.destroySocket(
            new RemoteExecutionWorldError({
              message: `Direct socket closed by ${self.hostIp}`
            })
          )
        }
      }

      const onConnect = (): void => {
        sock.write(`${JSON.stringify({ v: HT_DIRECT_SCHEMA, requires: [] })}\n`, "utf8")
      }

      sock.on("data", onData)
      sock.once("error", onError)
      sock.once("close", onClose)
      sock.once("connect", onConnect)

      return Effect.sync(() => {
        if (!handshaked) {
          settled = true
          sock.off("data", onData)
          sock.off("error", onError)
          sock.off("close", onClose)
          sock.off("connect", onConnect)
          try {
            sock.destroy()
          } catch (err) {
            recordNonFatalError("remoteExecutionWorld.handshakeInterruptDestroy", err)
          }
        }
      })
    })

    return connect.pipe(
      Effect.timeoutOption(Duration.millis(self.connectTimeoutMs)),
      Effect.flatMap((opt) =>
        Option.isSome(opt)
          ? Effect.void
          : Effect.fail(
              new RemoteExecutionWorldError({
                message: `Tailnet direct handshake timeout to ${self.hostIp}:${self.port}`
              })
            )
      )
    )
  }

  private ensureDirectSocketEffect(): Effect.Effect<net.Socket, RemoteExecutionWorldError> {
    const self = this
    return Effect.gen(function* () {
      if (self.closed) {
        return yield* Effect.fail(
          new RemoteExecutionWorldError({ message: "RemoteHostTailnetRpcClient is closed" })
        )
      }
      if (self.socket && !self.socket.destroyed) return self.socket
      if (self.connectingDeferred) {
        yield* Deferred.await(self.connectingDeferred)
        if (self.socket && !self.socket.destroyed) return self.socket
      }
      const gate = yield* Deferred.make<void, RemoteExecutionWorldError>()
      self.connectingDeferred = gate
      const connectExit = yield* Effect.exit(self.openDirectSocketHandshakeEffect()).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (self.connectingDeferred === gate) {
              self.connectingDeferred = null
            }
          })
        )
      )
      yield* Deferred.done(gate, connectExit)
      if (connectExit._tag === "Failure") {
        return yield* Effect.failCause(connectExit.cause)
      }
      if (!self.socket || self.socket.destroyed) {
        return yield* Effect.fail(
          new RemoteExecutionWorldError({
            message: `Failed to open direct Tailscale socket to ${self.hostIp}:${self.port}`
          })
        )
      }
      return self.socket
    })
  }

  invokeEffect(
    op: string,
    params: Readonly<Record<string, unknown>>,
    opts?: { readonly cwd?: string | undefined; readonly timeoutMs?: number | undefined }
  ): Effect.Effect<Record<string, unknown>, RemoteExecutionWorldError> {
    const self = this
    return Effect.gen(function* () {
      const requestId = `wt_${crypto.randomBytes(8).toString("hex")}`
      const cwd = opts?.cwd?.trim() || self.rootCwd

      const sendDirect = Effect.gen(function* () {
        const grant = yield* self.ensureGrantEffect()
        const sock = yield* self.ensureDirectSocketEffect()
        const payload: Record<string, unknown> = {
          schema: HOST_WORKSPACE_TOOL_SCHEMA_ID,
          requestId,
          hostId: grant.hostId,
          grantId: grant.grantId,
          epoch: grant.epoch,
          op,
          cwd,
          ...params
        }
        const deferred = yield* Deferred.make<
          Record<string, unknown>,
          RemoteExecutionWorldError
        >()
        self.pending.set(requestId, deferred)
        return yield* Effect.gen(function* () {
          yield* writeSocketLineEffect(sock, `${JSON.stringify(payload)}\n`)
          const timed = yield* Deferred.await(deferred).pipe(
            Effect.timeoutOption(Duration.millis(opts?.timeoutMs ?? self.rpcTimeoutMs))
          )
          if (Option.isNone(timed)) {
            return yield* Effect.fail(
              new RemoteExecutionWorldError({
                message: `Remote workspace RPC ${op} timed out on ${self.hostLabel}`
              })
            )
          }
          return timed.value
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              self.pending.delete(requestId)
            })
          )
        )
      })

      const directResult = yield* Effect.result(sendDirect)
      let reply: Record<string, unknown>
      if (directResult._tag === "Success") {
        reply = directResult.success
      } else {
        if (!self.hubFallback) {
          return yield* Effect.fail(directResult.failure)
        }
        const hubFallback = self.hubFallback
        const grant = self.grant
        const fallbackReply = yield* Effect.tryPromise({
          try: () =>
            hubFallback.invokeWorkspaceTool({
              schema: HOST_WORKSPACE_TOOL_SCHEMA_ID,
              requestId,
              hostId: grant?.hostId ?? self.hostIp,
              grantId: grant?.grantId ?? "",
              epoch: grant?.epoch ?? 0,
              op,
              cwd,
              ...params
            }),
          catch: (err) => toRemoteWorldError(err)
        })
        reply = { ...fallbackReply }
      }

      if (reply["ok"] !== true) {
        const code = typeof reply["code"] === "string" ? reply["code"] : "rpc_failed"
        const message = typeof reply["error"] === "string" ? reply["error"] : `${op} failed`
        return yield* Effect.fail(
          new RemoteExecutionWorldError({
            message: `[${self.hostLabel}] ${op} refused (${code}): ${message}`,
            code
          })
        )
      }
      return reply
    })
  }

  async invoke(
    op: string,
    params: Readonly<Record<string, unknown>>,
    opts?: { readonly cwd?: string | undefined; readonly timeoutMs?: number | undefined }
  ): Promise<Record<string, unknown>> {
    return worldRuntime.runPromise(this.invokeEffect(op, params, opts))
  }

  async fsRead(
    targetPath: string,
    opts?: { readonly cwd?: string | undefined; readonly offset?: number | undefined; readonly limit?: number | undefined }
  ): Promise<RemoteFsReadResult> {
    const res = await this.invoke(
      "FsRead",
      {
        path: targetPath,
        ...(opts?.offset !== undefined ? { offset: opts.offset } : {}),
        ...(opts?.limit !== undefined ? { limit: opts.limit } : {})
      },
      { cwd: opts?.cwd }
    )
    return {
      path: String(res["path"] ?? targetPath),
      binary: res["binary"] === true,
      content: String(res["content"] ?? ""),
      offset: typeof res["offset"] === "number" ? res["offset"] : (opts?.offset ?? 1),
      totalLines: typeof res["totalLines"] === "number" ? res["totalLines"] : 0,
      truncated: res["truncated"] === true
    }
  }

  async fsWrite(
    targetPath: string,
    content: string | Uint8Array,
    opts?: { readonly cwd?: string | undefined; readonly createDirs?: boolean | undefined }
  ): Promise<RemoteFsWriteResult> {
    const b64 =
      typeof content === "string"
        ? Buffer.from(content, "utf8").toString("base64")
        : Buffer.from(content).toString("base64")
    const res = await this.invoke(
      "FsWrite",
      {
        path: targetPath,
        contentBase64: b64,
        createDirs: opts?.createDirs !== false
      },
      { cwd: opts?.cwd }
    )
    return {
      path: String(res["path"] ?? targetPath),
      bytesWritten: typeof res["bytesWritten"] === "number" ? res["bytesWritten"] : 0
    }
  }

  async fsEdit(
    targetPath: string,
    edits: ReadonlyArray<{ readonly target: string; readonly replacement: string }>,
    opts?: { readonly cwd?: string | undefined }
  ): Promise<RemoteFsEditResult> {
    const res = await this.invoke(
      "FsEdit",
      {
        path: targetPath,
        edits
      },
      { cwd: opts?.cwd }
    )
    return {
      path: String(res["path"] ?? targetPath),
      appliedEdits: typeof res["appliedEdits"] === "number" ? res["appliedEdits"] : edits.length,
      bytesWritten: typeof res["bytesWritten"] === "number" ? res["bytesWritten"] : 0
    }
  }

  async fsGlob(
    pattern: string,
    opts?: { readonly cwd?: string | undefined; readonly maxEntries?: number | undefined }
  ): Promise<RemoteFsGlobResult> {
    const res = await this.invoke(
      "FsGlob",
      {
        pattern,
        ...(opts?.maxEntries !== undefined ? { maxEntries: opts.maxEntries } : {})
      },
      { cwd: opts?.cwd }
    )
    const entries = Array.isArray(res["entries"])
      ? res["entries"].filter((x): x is string => typeof x === "string")
      : []
    return {
      cwd: String(res["cwd"] ?? opts?.cwd ?? this.rootCwd),
      entries,
      truncated: res["truncated"] === true
    }
  }

  async fsGrep(
    query: string,
    opts?: {
      readonly cwd?: string | undefined
      readonly path?: string | undefined
      readonly glob?: string | undefined
      readonly regex?: boolean | undefined
      readonly maxMatches?: number | undefined
    }
  ): Promise<RemoteFsGrepResult> {
    const res = await this.invoke(
      "FsGrep",
      {
        query,
        ...(opts?.path ? { path: opts.path } : {}),
        ...(opts?.glob ? { glob: opts.glob } : {}),
        ...(opts?.regex !== undefined ? { regex: opts.regex } : {}),
        ...(opts?.maxMatches !== undefined ? { maxMatches: opts.maxMatches } : {})
      },
      { cwd: opts?.cwd }
    )
    const matches: Array<RemoteFsGrepMatch> = []
    if (Array.isArray(res["matches"])) {
      for (const item of res["matches"]) {
        if (typeof item === "object" && item !== null) {
          const rec = item as Record<string, unknown>
          matches.push({
            path: String(rec["path"] ?? ""),
            line: typeof rec["line"] === "number" ? rec["line"] : 1,
            text: String(rec["text"] ?? "")
          })
        }
      }
    }
    return {
      cwd: String(res["cwd"] ?? opts?.cwd ?? this.rootCwd),
      matches,
      truncated: res["truncated"] === true
    }
  }

  async stepZeroProbe(cwd?: string | undefined): Promise<RemoteStepZeroProbeResult> {
    const res = await this.invoke("StepZeroProbe", {}, { cwd })
    return {
      os: String(res["os"] ?? "unknown"),
      arch: String(res["arch"] ?? "unknown"),
      shell: String(res["shell"] ?? "/bin/sh"),
      cwd: String(res["cwd"] ?? cwd ?? this.rootCwd),
      gitBranch: String(res["gitBranch"] ?? ""),
      gitHead: String(res["gitHead"] ?? ""),
      gitDirtyCount: typeof res["gitDirtyCount"] === "number" ? res["gitDirtyCount"] : 0,
      topLevelEntries: Array.isArray(res["topLevelEntries"])
        ? res["topLevelEntries"].filter((x): x is string => typeof x === "string")
        : [],
      toolchains: Array.isArray(res["toolchains"])
        ? res["toolchains"].filter((x): x is string => typeof x === "string")
        : []
    }
  }

  execStartEffect(
    command: string,
    opts?: {
      readonly cwd?: string | undefined
      readonly timeoutMs?: number | undefined
      readonly handle?: string | undefined
    }
  ): Effect.Effect<{ readonly handle: string; readonly cwd: string }, RemoteExecutionWorldError> {
    const self = this
    return self
      .invokeEffect(
        "ExecStart",
        {
          command,
          ...(opts?.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
          ...(opts?.handle ? { handle: opts.handle } : {})
        },
        { cwd: opts?.cwd }
      )
      .pipe(
        Effect.map((res) => ({
          handle: String(res["handle"] ?? ""),
          cwd: String(res["cwd"] ?? opts?.cwd ?? self.rootCwd)
        }))
      )
  }

  async execStart(
    command: string,
    opts?: {
      readonly cwd?: string | undefined
      readonly timeoutMs?: number | undefined
      readonly handle?: string | undefined
    }
  ): Promise<{ readonly handle: string; readonly cwd: string }> {
    return worldRuntime.runPromise(this.execStartEffect(command, opts))
  }

  execPollEffect(
    handle: string,
    opts?: {
      readonly cwd?: string | undefined
      readonly cursor?: number | undefined
      readonly stderrCursor?: number | undefined
      readonly maxBytes?: number | undefined
    }
  ): Effect.Effect<RemoteExecPollResult, RemoteExecutionWorldError> {
    return this.invokeEffect(
      "ExecPoll",
      {
        handle,
        cursor: opts?.cursor ?? 0,
        stderrCursor: opts?.stderrCursor ?? 0,
        ...(opts?.maxBytes !== undefined ? { maxBytes: opts.maxBytes } : {})
      },
      { cwd: opts?.cwd }
    ).pipe(
      Effect.map((res) => {
        const st = String(res["status"] ?? "running")
        const status: RemoteExecPollResult["status"] =
          st === "completed" || st === "killed" || st === "timeout" || st === "failed"
            ? st
            : "running"
        return {
          handle: String(res["handle"] ?? handle),
          status,
          running: res["running"] === true,
          exitCode: typeof res["exitCode"] === "number" ? res["exitCode"] : null,
          stdout: String(res["stdout"] ?? ""),
          stderr: String(res["stderr"] ?? ""),
          cursor: typeof res["cursor"] === "number" ? res["cursor"] : (opts?.cursor ?? 0),
          stderrCursor:
            typeof res["stderrCursor"] === "number"
              ? res["stderrCursor"]
              : (opts?.stderrCursor ?? 0),
          hasMore: res["hasMore"] === true,
          errHasMore: res["errHasMore"] === true,
          eof: res["eof"] === true,
          reset: res["reset"] === true
        }
      })
    )
  }

  async execPoll(
    handle: string,
    opts?: {
      readonly cwd?: string | undefined
      readonly cursor?: number | undefined
      readonly stderrCursor?: number | undefined
      readonly maxBytes?: number | undefined
    }
  ): Promise<RemoteExecPollResult> {
    return worldRuntime.runPromise(this.execPollEffect(handle, opts))
  }

  execKillEffect(
    handle: string,
    cwd?: string | undefined
  ): Effect.Effect<boolean, RemoteExecutionWorldError> {
    return this.invokeEffect("ExecKill", { handle }, { cwd }).pipe(
      Effect.map((res) => res["killed"] === true)
    )
  }

  async execKill(handle: string, cwd?: string | undefined): Promise<boolean> {
    return worldRuntime.runPromise(this.execKillEffect(handle, cwd))
  }

  /**
   * Fiber-native detached resumable shell execution (`host-exec.coax`) with lossless byte-cursor
   * streaming, `Clock`-driven deadline/backoff/poll scheduling, and automatic reconnect across
   * transient Tailscale TCP drops.
   */
  execStreamingEffect(
    command: string,
    opts?: {
      readonly cwd?: string | undefined
      readonly timeoutMs?: number | undefined
      readonly pollIntervalMs?: number | undefined
      readonly signal?: AbortSignal | undefined
      readonly onHandle?: ((handle: string) => void) | undefined
      readonly onStdout?: ((chunk: string) => void) | undefined
      readonly onStderr?: ((chunk: string) => void) | undefined
    }
  ): Effect.Effect<
    QSubprocessResult & { readonly handle: string; readonly reconnectCount: number },
    RemoteExecutionWorldError
  > {
    const self = this
    return Effect.gen(function* () {
      const startedAt = yield* Clock.currentTimeMillis
      const timeoutMs = opts?.timeoutMs ?? 120_000
      const pollIntervalMs = Math.max(20, Math.min(500, opts?.pollIntervalMs ?? 50))
      const { handle } = yield* self.execStartEffect(command, {
        cwd: opts?.cwd,
        timeoutMs
      })
      opts?.onHandle?.(handle)

      let cursor = 0
      let stderrCursor = 0
      let stdout = ""
      let stderr = ""
      let reconnectCount = 0
      let killRequested = false

      const onAbort = (): void => {
        if (killRequested) return
        killRequested = true
        worldRuntime.runFork(
          self.execKillEffect(handle, opts?.cwd).pipe(
            Effect.catch((err) =>
              Effect.sync(() => recordNonFatalError("remoteExecutionWorld.abortExecKill", err, handle))
            )
          )
        )
      }
      if (opts?.signal) {
        if (opts.signal.aborted) onAbort()
        else opts.signal.addEventListener("abort", onAbort, { once: true })
      }

      const hardDeadline = timeoutMs > 0 ? startedAt + timeoutMs + 15_000 : Number.POSITIVE_INFINITY
      return yield* Effect.gen(function* () {
        while ((yield* Clock.currentTimeMillis) < hardDeadline) {
          const pollResult = yield* Effect.result(
            self.execPollEffect(handle, {
              cwd: opts?.cwd,
              cursor,
              stderrCursor,
              maxBytes: 32_768
            })
          )
          if (pollResult._tag === "Failure") {
            // Transient Tailscale / TCP drop: reset socket and resume from exact byte cursors.
            reconnectCount += 1
            if (reconnectCount > 12 || self.closed) {
              return yield* Effect.fail(pollResult.failure)
            }
            yield* Effect.sleep(Duration.millis(Math.min(500, 80 * reconnectCount)))
            continue
          }

          const poll = pollResult.success
          if (poll.stdout.length > 0) {
            stdout += poll.stdout
            opts?.onStdout?.(poll.stdout)
          }
          if (poll.stderr.length > 0) {
            stderr += poll.stderr
            opts?.onStderr?.(poll.stderr)
          }
          cursor = poll.cursor
          stderrCursor = poll.stderrCursor

          if (poll.eof) {
            const now = yield* Clock.currentTimeMillis
            return {
              handle,
              reconnectCount,
              exitCode: poll.exitCode ?? (poll.status === "killed" ? 137 : 0),
              stdout,
              stderr,
              durationMs: Math.max(0, now - startedAt),
              timedOut: poll.status === "timeout"
            }
          }
          if (!poll.hasMore && !poll.errHasMore) {
            yield* Effect.sleep(Duration.millis(pollIntervalMs))
          }
        }
        yield* self.execKillEffect(handle, opts?.cwd).pipe(
          Effect.catch((err) =>
            Effect.sync(() => recordNonFatalError("remoteExecutionWorld.timeoutExecKill", err, handle))
          )
        )
        const now = yield* Clock.currentTimeMillis
        return {
          handle,
          reconnectCount,
          exitCode: 124,
          stdout,
          stderr,
          durationMs: Math.max(0, now - startedAt),
          timedOut: true
        }
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            opts?.signal?.removeEventListener("abort", onAbort)
          })
        )
      )
    })
  }

  /**
   * Detached resumable shell execution (`host-exec.coax`) with lossless byte-cursor streaming
   * and automatic reconnect across transient Tailscale TCP drops.
   */
  async execStreaming(
    command: string,
    opts?: {
      readonly cwd?: string | undefined
      readonly timeoutMs?: number | undefined
      readonly pollIntervalMs?: number | undefined
      readonly signal?: AbortSignal | undefined
      readonly onHandle?: ((handle: string) => void) | undefined
      readonly onStdout?: ((chunk: string) => void) | undefined
      readonly onStderr?: ((chunk: string) => void) | undefined
    }
  ): Promise<QSubprocessResult & { readonly handle: string; readonly reconnectCount: number }> {
    return worldRuntime.runPromise(this.execStreamingEffect(command, opts))
  }
}

export interface RemoteHostExecutionWorldBundle {
  readonly world: QExecutionWorldApi
  readonly client: RemoteHostTailnetRpcClient
  readonly hostId: string
  readonly hostLabel: string
  readonly rootCwd: string
  readonly close: () => void
}

const shellQuote = (arg: string): string => `'${arg.replace(/'/g, `'\\''`)}'`

export const makeRemoteHostExecutionWorld = (
  options: RemoteHostTailnetRpcClientOptions
): RemoteHostExecutionWorldBundle => {
  const client = new RemoteHostTailnetRpcClient(options)
  const rootCwd = options.rootCwd

  const world: QExecutionWorldApi = {
    worldId: `remote-host:${options.grant?.hostId ?? options.hostIp}`,
    isolationKind: "remote-host",
    rootCwd,
    probeStepZero: () => client.stepZeroProbe(rootCwd),
    fs: {
      readText: async (relOrAbsPath) => {
        const res = await client.fsRead(relOrAbsPath, { cwd: rootCwd, offset: 1, limit: 10_000 })
        if (res.binary) {
          throw new Error(`Refused text read of binary file: ${relOrAbsPath}`)
        }
        return res.content
      },
      writeText: async (relOrAbsPath, content) => {
        await client.fsWrite(relOrAbsPath, content, { cwd: rootCwd, createDirs: true })
      },
      exists: async (relOrAbsPath) => {
        try {
          await client.fsRead(relOrAbsPath, { cwd: rootCwd, offset: 1, limit: 1 })
          return true
        } catch {
          const probe = await client.execStreaming(
            `test -e ${shellQuote(relOrAbsPath)}`,
            { cwd: rootCwd, timeoutMs: 5_000 }
          )
          return probe.exitCode === 0
        }
      },
      listDir: async (relOrAbsPath) => {
        const target = path.posix.isAbsolute(relOrAbsPath)
          ? relOrAbsPath
          : path.posix.join(rootCwd, relOrAbsPath)
        const probe = await client.stepZeroProbe(target)
        return probe.topLevelEntries
      }
    },
    subprocess: {
      exec: async (command, args, opts) => {
        const cmdLine = [command, ...args].map(shellQuote).join(" ")
        const res = await client.execStreaming(cmdLine, {
          cwd: opts?.cwd ?? rootCwd,
          timeoutMs: opts?.timeoutMs ?? 60_000
        })
        return {
          exitCode: res.exitCode,
          stdout: res.stdout,
          stderr: res.stderr,
          durationMs: res.durationMs,
          timedOut: res.timedOut
        }
      }
    },
    worktrees: {
      createIsolated: async (branchOrRef, targetDir) => {
        const res = await client.execStreaming(
          `git worktree add --detach ${shellQuote(targetDir)} ${shellQuote(branchOrRef)}`,
          { cwd: rootCwd, timeoutMs: 30_000 }
        )
        if (res.exitCode !== 0) {
          throw new Error(`Remote git worktree add failed: ${res.stderr || res.stdout}`)
        }
        return targetDir
      },
      removeIsolated: async (targetDir) => {
        await client.execStreaming(
          `git worktree remove --force ${shellQuote(targetDir)}`,
          { cwd: rootCwd, timeoutMs: 30_000 }
        )
      }
    }
  }

  return {
    world,
    client,
    hostId: client.getHostId(),
    hostLabel: client.getHostLabel(),
    rootCwd,
    close: () => client.close()
  }
}

export const RemoteHostExecutionWorldLayer = (
  options: RemoteHostTailnetRpcClientOptions
): Layer.Layer<QExecutionWorld> =>
  Layer.effect(
    QExecutionWorld,
    Effect.acquireRelease(
      Effect.sync(() => makeRemoteHostExecutionWorld(options)),
      (bundle) => Effect.sync(() => bundle.close())
    ).pipe(Effect.map((bundle) => bundle.world))
  )
