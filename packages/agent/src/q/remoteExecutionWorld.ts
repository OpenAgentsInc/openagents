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
import {
  DEFAULT_HOST_TAILNET_RPC_PORT,
  HOST_WORKSPACE_TOOL_SCHEMA_ID,
  isTailscaleIpv4,
  isTailscaleIpv6
} from "@openagentsinc/shared/agent-q-routing.ts"
import type { QExecutionWorldApi, QSubprocessResult } from "./seams.ts"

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

interface PendingRpc {
  readonly resolve: (val: Record<string, unknown>) => void
  readonly reject: (err: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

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
  private connecting: Promise<void> | null = null
  private readonly pending = new Map<string, PendingRpc>()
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
    this.destroySocket(new Error("Tailscale direct TCP socket dropped"))
  }

  close(): void {
    this.closed = true
    this.destroySocket(new Error("RemoteHostTailnetRpcClient closed"))
  }

  private destroySocket(reason: Error): void {
    if (this.socket) {
      try {
        this.socket.destroy()
      } catch {
        // ignore
      }
      this.socket = null
    }
    this.lineBuf = ""
    for (const [id, p] of this.pending.entries()) {
      clearTimeout(p.timer)
      p.reject(reason)
      this.pending.delete(id)
    }
  }

  async ensureGrant(force = false): Promise<RemoteHostGrant> {
    if (!force && this.grant && this.grant.expiresSec > Math.floor(Date.now() / 1000) + 60) {
      return this.grant
    }
    const reqLine =
      JSON.stringify({
        v: HT_GRANT_REQUEST_SCHEMA,
        requires: [],
        device: this.devicePubkey,
        label: this.deviceLabel
      }) + "\n"
    const replyLine = await this.oneShotLine(reqLine)
    const parsed = JSON.parse(replyLine) as Record<string, unknown>
    if (typeof parsed["refused"] === "string" && parsed["refused"].length > 0) {
      throw new Error(`Tailnet direct grant refused by ${this.hostIp}: ${parsed["refused"]}`)
    }
    if (
      typeof parsed["host"] !== "string" ||
      typeof parsed["grant"] !== "string" ||
      typeof parsed["epoch"] !== "number"
    ) {
      throw new Error(`Malformed tailnet grant response from ${this.hostIp}`)
    }
    const grant: RemoteHostGrant = {
      hostId: parsed["host"],
      hostLabel:
        typeof parsed["label"] === "string" && parsed["label"].trim().length > 0
          ? parsed["label"].trim()
          : this.hostLabel,
      grantId: parsed["grant"],
      epoch: parsed["epoch"],
      expiresSec:
        typeof parsed["expires"] === "number"
          ? parsed["expires"]
          : Math.floor(Date.now() / 1000) + 86_400
    }
    this.grant = grant
    this.hostLabel = grant.hostLabel
    return grant
  }

  private oneShotLine(line: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const sock = net.createConnection({ host: this.hostIp, port: this.port })
      let buf = ""
      let settled = false
      const done = (err: Error | null, res?: string) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        try {
          sock.destroy()
        } catch {
          // ignore
        }
        if (err) reject(err)
        else resolve(res ?? "")
      }
      const timer = setTimeout(
        () => done(new Error(`Tailnet RPC connect timeout to ${this.hostIp}:${this.port}`)),
        this.connectTimeoutMs
      )
      sock.once("error", (err) => done(err instanceof Error ? err : new Error(String(err))))
      sock.once("connect", () => {
        sock.write(line, "utf8")
      })
      sock.on("data", (chunk: Buffer) => {
        buf += chunk.toString("utf8")
        const nl = buf.indexOf("\n")
        if (nl >= 0) {
          done(null, buf.slice(0, nl).trim())
        }
      })
      sock.once("close", () => {
        if (!settled) done(new Error(`Tailnet RPC socket closed before reply from ${this.hostIp}`))
      })
    })
  }

  private async ensureDirectSocket(): Promise<net.Socket> {
    if (this.closed) throw new Error("RemoteHostTailnetRpcClient is closed")
    if (this.socket && !this.socket.destroyed) return this.socket
    if (this.connecting) {
      await this.connecting
      if (this.socket && !this.socket.destroyed) return this.socket
    }
    this.connecting = new Promise<void>((resolve, reject) => {
      const sock = net.createConnection({ host: this.hostIp, port: this.port })
      let handshakeBuf = ""
      let handshaked = false
      let settled = false
      const fail = (err: Error) => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          try {
            sock.destroy()
          } catch {
            // ignore
          }
          reject(err)
        }
      }
      const timer = setTimeout(
        () => fail(new Error(`Tailnet direct handshake timeout to ${this.hostIp}:${this.port}`)),
        this.connectTimeoutMs
      )

      const handlePostHandshakeData = (text: string) => {
        this.lineBuf += text
        while (true) {
          const nl = this.lineBuf.indexOf("\n")
          if (nl < 0) break
          const rawLine = this.lineBuf.slice(0, nl).trim()
          this.lineBuf = this.lineBuf.slice(nl + 1)
          if (!rawLine) continue
          try {
            const parsed = JSON.parse(rawLine) as Record<string, unknown>
            const reqId = typeof parsed["requestId"] === "string" ? parsed["requestId"] : ""
            const pend = this.pending.get(reqId)
            if (pend) {
              clearTimeout(pend.timer)
              this.pending.delete(reqId)
              pend.resolve(parsed)
            }
          } catch {
            // Ignore non-JSON or unrelated push lines
          }
        }
      }

      sock.on("data", (chunk: Buffer) => {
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
              fail(new Error(`Tailnet direct session refused by ${this.hostIp}: ${ack["refused"]}`))
              return
            }
            handshaked = true
            settled = true
            clearTimeout(timer)
            this.socket = sock
            this.lineBuf = ""
            if (remainder.length > 0) handlePostHandshakeData(remainder)
            resolve()
          } catch (err) {
            fail(err instanceof Error ? err : new Error(String(err)))
          }
          return
        }
        handlePostHandshakeData(text)
      })

      sock.once("error", (err) => {
        const e = err instanceof Error ? err : new Error(String(err))
        if (!handshaked) fail(e)
        else this.destroySocket(e)
      })
      sock.once("close", () => {
        if (!handshaked) fail(new Error(`Direct socket closed during handshake with ${this.hostIp}`))
        else this.destroySocket(new Error(`Direct socket closed by ${this.hostIp}`))
      })
      sock.once("connect", () => {
        sock.write(`${JSON.stringify({ v: HT_DIRECT_SCHEMA, requires: [] })}\n`, "utf8")
      })
    })
    try {
      await this.connecting
    } finally {
      this.connecting = null
    }
    if (!this.socket || this.socket.destroyed) {
      throw new Error(`Failed to open direct Tailscale socket to ${this.hostIp}:${this.port}`)
    }
    return this.socket
  }

  async invoke(
    op: string,
    params: Readonly<Record<string, unknown>>,
    opts?: { readonly cwd?: string | undefined; readonly timeoutMs?: number | undefined }
  ): Promise<Record<string, unknown>> {
    const requestId = `wt_${crypto.randomBytes(8).toString("hex")}`
    const cwd = opts?.cwd?.trim() || this.rootCwd

    const sendDirect = async (): Promise<Record<string, unknown>> => {
      const grant = await this.ensureGrant()
      const sock = await this.ensureDirectSocket()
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
      return await new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pending.delete(requestId)
          reject(new Error(`Remote workspace RPC ${op} timed out on ${this.hostLabel}`))
        }, opts?.timeoutMs ?? this.rpcTimeoutMs)
        this.pending.set(requestId, { resolve, reject, timer })
        sock.write(`${JSON.stringify(payload)}\n`, "utf8", (err) => {
          if (err) {
            clearTimeout(timer)
            this.pending.delete(requestId)
            reject(err)
          }
        })
      })
    }

    let reply: Record<string, unknown>
    try {
      reply = await sendDirect()
    } catch (directErr) {
      if (!this.hubFallback) {
        throw directErr
      }
      const grant = this.grant
      reply = {
        ...(await this.hubFallback.invokeWorkspaceTool({
          schema: HOST_WORKSPACE_TOOL_SCHEMA_ID,
          requestId,
          hostId: grant?.hostId ?? this.hostIp,
          grantId: grant?.grantId ?? "",
          epoch: grant?.epoch ?? 0,
          op,
          cwd,
          ...params
        }))
      }
    }

    if (reply["ok"] !== true) {
      const code = typeof reply["code"] === "string" ? reply["code"] : "rpc_failed"
      const message = typeof reply["error"] === "string" ? reply["error"] : `${op} failed`
      const err = new Error(`[${this.hostLabel}] ${op} refused (${code}): ${message}`)
      ;(err as Error & { code?: string }).code = code
      throw err
    }
    return reply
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

  async execStart(
    command: string,
    opts?: {
      readonly cwd?: string | undefined
      readonly timeoutMs?: number | undefined
      readonly handle?: string | undefined
    }
  ): Promise<{ readonly handle: string; readonly cwd: string }> {
    const res = await this.invoke(
      "ExecStart",
      {
        command,
        ...(opts?.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
        ...(opts?.handle ? { handle: opts.handle } : {})
      },
      { cwd: opts?.cwd }
    )
    return {
      handle: String(res["handle"] ?? ""),
      cwd: String(res["cwd"] ?? opts?.cwd ?? this.rootCwd)
    }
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
    const res = await this.invoke(
      "ExecPoll",
      {
        handle,
        cursor: opts?.cursor ?? 0,
        stderrCursor: opts?.stderrCursor ?? 0,
        ...(opts?.maxBytes !== undefined ? { maxBytes: opts.maxBytes } : {})
      },
      { cwd: opts?.cwd }
    )
    const st = String(res["status"] ?? "running")
    const status: RemoteExecPollResult["status"] =
      st === "completed" || st === "killed" || st === "timeout" || st === "failed" ? st : "running"
    return {
      handle: String(res["handle"] ?? handle),
      status,
      running: res["running"] === true,
      exitCode: typeof res["exitCode"] === "number" ? res["exitCode"] : null,
      stdout: String(res["stdout"] ?? ""),
      stderr: String(res["stderr"] ?? ""),
      cursor: typeof res["cursor"] === "number" ? res["cursor"] : (opts?.cursor ?? 0),
      stderrCursor:
        typeof res["stderrCursor"] === "number" ? res["stderrCursor"] : (opts?.stderrCursor ?? 0),
      hasMore: res["hasMore"] === true,
      errHasMore: res["errHasMore"] === true,
      eof: res["eof"] === true,
      reset: res["reset"] === true
    }
  }

  async execKill(handle: string, cwd?: string | undefined): Promise<boolean> {
    const res = await this.invoke("ExecKill", { handle }, { cwd })
    return res["killed"] === true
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
    const startedAt = Date.now()
    const timeoutMs = opts?.timeoutMs ?? 120_000
    const pollIntervalMs = Math.max(20, Math.min(500, opts?.pollIntervalMs ?? 50))
    const { handle } = await this.execStart(command, {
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

    const onAbort = () => {
      if (killRequested) return
      killRequested = true
      void this.execKill(handle, opts?.cwd).catch(() => undefined)
    }
    if (opts?.signal) {
      if (opts.signal.aborted) onAbort()
      else opts.signal.addEventListener("abort", onAbort, { once: true })
    }

    const hardDeadline = timeoutMs > 0 ? startedAt + timeoutMs + 15_000 : Number.POSITIVE_INFINITY
    try {
      while (Date.now() < hardDeadline) {
        let poll: RemoteExecPollResult
        try {
          poll = await this.execPoll(handle, {
            cwd: opts?.cwd,
            cursor,
            stderrCursor,
            maxBytes: 32_768
          })
        } catch (err) {
          // Transient Tailscale / TCP drop: reset socket and resume from exact byte cursors.
          reconnectCount += 1
          if (reconnectCount > 12 || this.closed) {
            throw err
          }
          await new Promise((r) => setTimeout(r, Math.min(500, 80 * reconnectCount)))
          continue
        }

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
          return {
            handle,
            reconnectCount,
            exitCode: poll.exitCode ?? (poll.status === "killed" ? 137 : 0),
            stdout,
            stderr,
            durationMs: Date.now() - startedAt,
            timedOut: poll.status === "timeout"
          }
        }
        if (!poll.hasMore && !poll.errHasMore) {
          await new Promise((r) => setTimeout(r, pollIntervalMs))
        }
      }
      await this.execKill(handle, opts?.cwd).catch(() => undefined)
      return {
        handle,
        reconnectCount,
        exitCode: 124,
        stdout,
        stderr,
        durationMs: Date.now() - startedAt,
        timedOut: true
      }
    } finally {
      opts?.signal?.removeEventListener("abort", onAbort)
    }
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
