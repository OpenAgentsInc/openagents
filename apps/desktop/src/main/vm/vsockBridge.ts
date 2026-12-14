// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * Unprivileged User-Space `vsock` Network Egress Policy & Guest OpenCode Tool Router (#14270).
 *
 * Enforces SSRF/private-LAN egress blocking and configurable domain allowlists/denylists for
 * `gvisor-tap-vsock` host networking, and routes Cowork-mode OpenCode tool calls (`shell`,
 * `read`, `edit`, `write`, `glob`, `grep`) over NDJSON-framed `vsock` streams.
 */
import crypto from "node:crypto"
import dns from "node:dns"
import net from "node:net"
import path from "node:path"
import type { Duplex } from "node:stream"
import { Data, Duration, Effect, FileSystem, Option } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"

const runVsockEffectPromise = <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
  Effect.runPromise(effect)

export class VsockBridgeError extends Data.TaggedError("VsockBridgeError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

const toVsockError = (cause: unknown): VsockBridgeError =>
  cause instanceof VsockBridgeError
    ? cause
    : new VsockBridgeError({
        message: cause instanceof Error ? cause.message : String(cause),
        cause
      })

export type CoworkRoutedToolName = "shell" | "read" | "edit" | "write" | "glob" | "grep"

export const COWORK_ROUTED_TOOLS: ReadonlySet<string> = new Set<CoworkRoutedToolName>([
  "shell",
  "read",
  "edit",
  "write",
  "glob",
  "grep"
])

export interface VsockEgressPolicy {
  /** Optional explicit domain allowlist (e.g. `["registry.npmjs.org", "*.github.com"]`). Empty/omitted allows public internet except denylist & private/metadata IPs. */
  readonly allowedDomains?: ReadonlyArray<string> | undefined
  /** Explicit domain denylist (always wins over `allowedDomains`). */
  readonly deniedDomains?: ReadonlyArray<string> | undefined
  /** Allow loopback/RFC1918 LAN access only when explicitly enabled (default: `false`). */
  readonly allowPrivateNetwork?: boolean | undefined
}

export interface VsockEgressVerdict {
  readonly allowed: boolean
  readonly reason: string
}

const parseIpv4Octets = (host: string): ReadonlyArray<number> | null => {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return null
  const parts = host.split(".").map((p) => Number.parseInt(p, 10))
  return parts.every((n) => Number.isFinite(n) && n >= 0 && n <= 255) ? parts : null
}

const isPrivateOrMetadataHost = (rawHost: string): { readonly blocked: boolean; readonly label: string } => {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, "")
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
    return { blocked: true, label: "loopback_or_mdns_hostname" }
  }
  if (host === "metadata.google.internal" || host === "instance-data") {
    return { blocked: true, label: "cloud_metadata_hostname" }
  }

  const ipv4 = parseIpv4Octets(host)
  if (ipv4) {
    const [a, b] = [ipv4[0]!, ipv4[1]!]
    if (a === 169 && b === 254) {
      return { blocked: true, label: "link_local_or_cloud_metadata_ipv4" }
    }
    if (a === 127 || a === 0) {
      return { blocked: true, label: "loopback_ipv4" }
    }
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) {
      return { blocked: true, label: "rfc1918_private_ipv4" }
    }
    if (a === 100 && b >= 64 && b <= 127) {
      return { blocked: true, label: "cgnat_tailscale_ipv4" }
    }
    return { blocked: false, label: "" }
  }

  if (net.isIPv6(host)) {
    if (host === "::1" || host === "::" || host === "0:0:0:0:0:0:0:1") {
      return { blocked: true, label: "loopback_ipv6" }
    }
    if (host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) {
      return { blocked: true, label: "link_local_or_ula_ipv6" }
    }
    if (host.startsWith("::ffff:")) {
      return isPrivateOrMetadataHost(host.slice("::ffff:".length))
    }
  }

  return { blocked: false, label: "" }
}

const matchesDomainRule = (hostLower: string, rawRule: string): boolean => {
  const rule = rawRule.trim().toLowerCase().replace(/\.$/, "")
  if (!rule) return false
  if (rule === "*") return true
  if (rule.startsWith("*.")) {
    const suffix = rule.slice(2)
    return hostLower === suffix || hostLower.endsWith(`.${suffix}`)
  }
  return hostLower === rule
}

export const evaluateVsockEgressHost = (
  rawTargetHost: string,
  policy?: VsockEgressPolicy | undefined
): VsockEgressVerdict => {
  let cleaned = rawTargetHost
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, "")
    .replace(/\/.*$/, "")

  if (cleaned.startsWith("[")) {
    // `[::1]:8080` or `[::1]` -> `::1`
    cleaned = cleaned.replace(/^\[([^\]]+)\](?::\d+)?$/, "$1")
  } else if ((cleaned.match(/:/g)?.length ?? 0) === 1) {
    cleaned = cleaned.replace(/:\d+$/, "")
  }
  cleaned = cleaned.replace(/\.$/, "")

  if (!cleaned) {
    return { allowed: false, reason: "empty_host" }
  }

  // Cloud metadata (`169.254.169.254` / `metadata.google.internal`) is ALWAYS denied even if private LAN is enabled.
  const priv = isPrivateOrMetadataHost(cleaned)
  if (
    priv.blocked &&
    (priv.label.includes("metadata") || !policy?.allowPrivateNetwork)
  ) {
    return { allowed: false, reason: `blocked_${priv.label}` }
  }

  for (const deny of policy?.deniedDomains ?? []) {
    if (matchesDomainRule(cleaned, deny)) {
      return { allowed: false, reason: `matched_denylist:${deny}` }
    }
  }

  const allowlist = (policy?.allowedDomains ?? []).map((d) => d.trim()).filter(Boolean)
  if (allowlist.length > 0) {
    const matched = allowlist.some((rule) => matchesDomainRule(cleaned, rule))
    if (!matched) {
      return { allowed: false, reason: "not_in_allowlist" }
    }
  }

  return { allowed: true, reason: "allowed" }
}

export interface HostVsockEgressProxyHandle {
  readonly socketPath: string
  readonly blockedRequests: Array<{ readonly host: string; readonly reason: string }>
  readonly allowedRequests: Array<{ readonly host: string; readonly port: number }>
  readonly close: () => Promise<void>
}

const parseProxyFirstLine = (
  firstLine: string,
  headers: ReadonlyArray<string>
): {
  readonly mode: "connect" | "http"
  readonly method: string
  readonly rawUrlOrTarget: string
  readonly httpVersion: string
  readonly host: string
  readonly port: number
  readonly pathAndQuery: string
} | null => {
  const parts = firstLine.trim().split(/\s+/)
  if (parts.length < 3) return null
  const [methodRaw, targetRaw, versionRaw] = [parts[0]!, parts[1]!, parts[2]!]
  const method = methodRaw.toUpperCase()

  if (method === "CONNECT") {
    let host = targetRaw
    let port = 443
    if (targetRaw.startsWith("[")) {
      const m = /^\[([^\]]+)\](?::(\d+))?$/.exec(targetRaw)
      if (!m) return null
      host = m[1]!
      port = m[2] ? Number.parseInt(m[2], 10) : 443
    } else {
      const idx = targetRaw.lastIndexOf(":")
      if (idx > 0) {
        host = targetRaw.slice(0, idx)
        port = Number.parseInt(targetRaw.slice(idx + 1), 10) || 443
      }
    }
    return {
      mode: "connect",
      method,
      rawUrlOrTarget: targetRaw,
      httpVersion: versionRaw,
      host,
      port,
      pathAndQuery: ""
    }
  }

  try {
    if (/^https?:\/\//i.test(targetRaw)) {
      const parsed = new URL(targetRaw)
      const defaultPort = parsed.protocol === "https:" ? 443 : 80
      const port = parsed.port ? Number.parseInt(parsed.port, 10) : defaultPort
      return {
        mode: "http",
        method,
        rawUrlOrTarget: targetRaw,
        httpVersion: versionRaw,
        host: parsed.hostname,
        port,
        pathAndQuery: `${parsed.pathname || "/"}${parsed.search || ""}`
      }
    }
  } catch (err) {
    recordNonFatalError("vsockBridge", err, "parseProxyFirstLine URL")
  }

  const hostHdr = headers
    .find((h) => h.toLowerCase().startsWith("host:"))
    ?.slice(5)
    .trim()
  if (!hostHdr) return null
  const colonIdx = hostHdr.lastIndexOf(":")
  const host = colonIdx > 0 && !hostHdr.endsWith("]") ? hostHdr.slice(0, colonIdx) : hostHdr
  const port =
    colonIdx > 0 && !hostHdr.endsWith("]")
      ? Number.parseInt(hostHdr.slice(colonIdx + 1), 10) || 80
      : 80
  return {
    mode: "http",
    method,
    rawUrlOrTarget: targetRaw,
    httpVersion: versionRaw,
    host,
    port,
    pathAndQuery: targetRaw.startsWith("/") ? targetRaw : `/${targetRaw}`
  }
}

/**
 * Starts an unprivileged host-side HTTP / `CONNECT` egress proxy bound to a Unix domain socket
 * bridged to the Linux micro-VM's `AF_VSOCK` egress port (`10421`).
 *
 * Enforces `evaluateVsockEgressHost` BEFORE connecting AND re-verifies DNS-resolved IP addresses
 * against SSRF / cloud-metadata / RFC1918 ranges so DNS rebinding cannot escape policy.
 */
export const startHostVsockEgressProxyEffect = (options: {
  readonly unixSocketPath: string
  readonly getPolicy: () => VsockEgressPolicy
  readonly customUpstreamResolver?:
    | ((host: string, port: number) => { readonly host: string; readonly port: number } | null)
    | undefined
}): Effect.Effect<HostVsockEgressProxyHandle, VsockBridgeError, FileSystem.FileSystem> =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    yield* fs.remove(options.unixSocketPath, { force: true }).pipe(Effect.ignore)
    const blockedRequests: Array<{ readonly host: string; readonly reason: string }> = []
    const allowedRequests: Array<{ readonly host: string; readonly port: number }> = []
    const openClients = new Set<net.Socket>()

    const rejectHttp = (sock: net.Socket, statusLine: string, reason: string, host: string): void => {
      const body = `OpenAgents vsock egress blocked (${host}): ${reason}\n`
      const resp = [
        `HTTP/1.1 ${statusLine}`,
        "Content-Type: text/plain; charset=utf-8",
        `Content-Length: ${Buffer.byteLength(body)}`,
        `X-OA-Egress-Verdict: ${reason}`,
        "Connection: close",
        "",
        body
      ].join("\r\n")
      sock.end(resp)
    }

    const server = net.createServer((clientSock) => {
      openClients.add(clientSock)
      clientSock.once("close", () => openClients.delete(clientSock))
      clientSock.on("error", () => clientSock.destroy())

      let headerBuf = Buffer.alloc(0)
      const onHeaderChunk = (chunk: Buffer): void => {
        headerBuf = Buffer.concat([headerBuf, chunk])
        const sepIdx = headerBuf.indexOf("\r\n\r\n")
        if (sepIdx < 0) {
          if (headerBuf.length > 65_536) {
            clientSock.off("data", onHeaderChunk)
            rejectHttp(clientSock, "431 Request Header Fields Too Large", "oversize_header", "unknown")
          }
          return
        }

        clientSock.off("data", onHeaderChunk)
        const rawHead = headerBuf.subarray(0, sepIdx).toString("utf8")
        const leftover = headerBuf.subarray(sepIdx + 4)
        const lines = rawHead.split("\r\n")
        const parsed = parseProxyFirstLine(lines[0] ?? "", lines.slice(1))
        if (!parsed) {
          rejectHttp(clientSock, "400 Bad Request", "malformed_proxy_request", "unknown")
          return
        }

        const policy = options.getPolicy()
        const verdict = evaluateVsockEgressHost(parsed.host, policy)
        if (!verdict.allowed) {
          blockedRequests.push({ host: parsed.host.toLowerCase(), reason: verdict.reason })
          rejectHttp(clientSock, "403 Forbidden", verdict.reason, parsed.host)
          return
        }

        void (async () => {
          try {
            let connectHost = parsed.host
            let connectPort = parsed.port
            const custom = options.customUpstreamResolver?.(parsed.host.toLowerCase(), parsed.port) ?? null
            if (custom) {
              connectHost = custom.host
              connectPort = custom.port
            } else {
              const resolved = await dns.promises.lookup(parsed.host)
              const ipPriv = isPrivateOrMetadataHost(resolved.address)
              if (
                ipPriv.blocked &&
                (ipPriv.label.includes("metadata") || !policy.allowPrivateNetwork)
              ) {
                const reason = `dns_rebind_blocked_${ipPriv.label}`
                blockedRequests.push({ host: parsed.host.toLowerCase(), reason })
                rejectHttp(clientSock, "403 Forbidden", reason, parsed.host)
                return
              }
              connectHost = resolved.address
            }

            allowedRequests.push({ host: parsed.host.toLowerCase(), port: parsed.port })
            const upstream = net.connect({ host: connectHost, port: connectPort })
            upstream.on("error", (err) => {
              if (!clientSock.destroyed) {
                rejectHttp(clientSock, "502 Bad Gateway", `upstream_error:${err.message}`, parsed.host)
              }
            })
            upstream.once("connect", () => {
              if (parsed.mode === "connect") {
                clientSock.write("HTTP/1.1 200 Connection Established\r\n\r\n")
                if (leftover.length > 0) upstream.write(leftover)
                clientSock.pipe(upstream)
                upstream.pipe(clientSock)
              } else {
                const rewrittenHeaders = [
                  `${parsed.method} ${parsed.pathAndQuery} ${parsed.httpVersion}`,
                  ...lines
                    .slice(1)
                    .filter((h) => !/^proxy-connection:/i.test(h) && !/^connection:/i.test(h)),
                  "Connection: close",
                  "",
                  ""
                ].join("\r\n")
                upstream.write(rewrittenHeaders)
                if (leftover.length > 0) upstream.write(leftover)
                clientSock.pipe(upstream)
                upstream.pipe(clientSock)
              }
            })
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            rejectHttp(clientSock, "502 Bad Gateway", `dns_or_connect_failed:${msg}`, parsed.host)
          }
        })()
      }

      clientSock.on("data", onHeaderChunk)
    })

    yield* Effect.callback<void, VsockBridgeError>((resume) => {
      let settled = false
      const cleanup = () => {
        server.off("error", onError)
        server.off("listening", onListening)
      }
      const onError = (err: Error) => {
        if (settled) return
        settled = true
        cleanup()
        resume(Effect.fail(toVsockError(err)))
      }
      const onListening = () => {
        if (settled) return
        settled = true
        cleanup()
        resume(Effect.void)
      }
      server.once("error", onError)
      server.once("listening", onListening)
      server.listen(options.unixSocketPath)
      return Effect.sync(() => {
        if (!settled) {
          settled = true
          cleanup()
          server.close()
        }
      })
    })

    const closeEffect = Effect.gen(function*() {
      for (const s of openClients) {
        s.destroy()
      }
      openClients.clear()
      yield* Effect.callback<void>((resume) => {
        let settled = false
        const cleanup = () => {
          settled = true
        }
        server.close(() => {
          if (settled) return
          cleanup()
          resume(Effect.void)
        })
        return Effect.sync(cleanup)
      })
      yield* fs.remove(options.unixSocketPath, { force: true }).pipe(Effect.ignore)
    })

    return {
      socketPath: options.unixSocketPath,
      blockedRequests,
      allowedRequests,
      close: () => runVsockEffectPromise(closeEffect)
    }
  })

export const startHostVsockEgressProxy = (options: {
  readonly unixSocketPath: string
  readonly getPolicy: () => VsockEgressPolicy
  readonly customUpstreamResolver?:
    | ((host: string, port: number) => { readonly host: string; readonly port: number } | null)
    | undefined
}): Promise<HostVsockEgressProxyHandle> =>
  runVsockEffectPromise(
    startHostVsockEgressProxyEffect(options).pipe(Effect.provide(NodePersistenceLayer))
  )

export interface VsockToolRequest {
  readonly id: string
  readonly type: "tool.invoke"
  readonly sessionId: string
  readonly tool: CoworkRoutedToolName
  readonly input: Readonly<Record<string, unknown>>
}

export interface VsockToolResponse {
  readonly id: string
  readonly type: "tool.result"
  readonly ok: boolean
  readonly output?: string | undefined
  readonly exitCode?: number | undefined
  readonly error?: string | undefined
}

export const translateHostPathToGuestMount = (
  rawPath: string,
  hostWorkspaceRoot: string,
  guestMountRoot = "/workspace"
): string => {
  const cleanGuestRoot = path.posix.resolve(guestMountRoot)
  if (rawPath === cleanGuestRoot || rawPath.startsWith(`${cleanGuestRoot}/`)) {
    const normGuest = path.posix.resolve(rawPath)
    if (normGuest !== cleanGuestRoot && !normGuest.startsWith(`${cleanGuestRoot}/`)) {
      throw new Error(
        `Refused: Cowork guest tool path "${rawPath}" escapes guest mount "${cleanGuestRoot}".`
      )
    }
    return normGuest
  }
  const absHostRoot = path.resolve(hostWorkspaceRoot)
  const absCandidate = path.isAbsolute(rawPath)
    ? path.resolve(rawPath)
    : path.resolve(absHostRoot, rawPath)
  const rel = path.relative(absHostRoot, absCandidate).replace(/\\/g, "/")
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(
      `Refused: Cowork guest tool path "${rawPath}" escapes mounted workspace "${absHostRoot}".`
    )
  }
  return rel.length === 0 ? guestMountRoot : path.posix.join(guestMountRoot, rel)
}

/**
 * Host-side NDJSON `vsock` client multiplexing Cowork tool calls to the Linux micro-VM guest agent.
 */
export class VsockGuestToolRouter {
  private readonly stream: Duplex
  private readonly hostWorkspaceRoot: string
  private readonly guestMountRoot: string
  private readonly defaultTimeoutMs: number
  private readonly pending = new Map<
    string,
    {
      readonly finish: (eff: Effect.Effect<VsockToolResponse, VsockBridgeError>) => void
    }
  >()
  private readBuffer = ""
  private closed = false
  readonly invokedTools: Array<{ readonly sessionId: string; readonly tool: CoworkRoutedToolName }> = []

  constructor(options: {
    readonly stream: Duplex
    readonly hostWorkspaceRoot: string
    readonly guestMountRoot?: string | undefined
    readonly defaultTimeoutMs?: number | undefined
  }) {
    this.stream = options.stream
    this.hostWorkspaceRoot = path.resolve(options.hostWorkspaceRoot)
    this.guestMountRoot = options.guestMountRoot ?? "/workspace"
    this.defaultTimeoutMs = Math.max(250, options.defaultTimeoutMs ?? 60_000)

    this.stream.on("data", (chunk: Buffer | string) => {
      this.onData(typeof chunk === "string" ? chunk : chunk.toString("utf8"))
    })
    const onStreamEnd = (err?: Error): void => {
      if (this.closed) return
      this.closed = true
      const reason = err
        ? toVsockError(err)
        : new VsockBridgeError({ message: "Cowork vsock guest stream closed unexpectedly." })
      const waiters = [...this.pending.values()]
      this.pending.clear()
      for (const entry of waiters) {
        entry.finish(Effect.fail(reason))
      }
    }
    this.stream.on("error", (err) => onStreamEnd(err))
    this.stream.on("close", () => onStreamEnd())
  }

  private onData(chunk: string): void {
    this.readBuffer += chunk
    let nlIdx = this.readBuffer.indexOf("\n")
    while (nlIdx >= 0) {
      const line = this.readBuffer.slice(0, nlIdx).trim()
      this.readBuffer = this.readBuffer.slice(nlIdx + 1)
      if (line.length > 0) {
        try {
          const parsed = JSON.parse(line) as VsockToolResponse
          if (parsed && parsed.type === "tool.result" && typeof parsed.id === "string") {
            const waiter = this.pending.get(parsed.id)
            if (waiter) {
              waiter.finish(Effect.succeed(parsed))
            }
          }
        } catch (err) {
          recordNonFatalError("vsockBridge", err, "guest-frame-json-parse")
        }
      }
      nlIdx = this.readBuffer.indexOf("\n")
    }
  }

  private normalizeInputForGuest(
    tool: CoworkRoutedToolName,
    rawInput: Readonly<Record<string, unknown>>
  ): Record<string, unknown> {
    const cloned: Record<string, unknown> = { ...rawInput }
    if (tool === "read" || tool === "edit" || tool === "write" || tool === "glob" || tool === "grep") {
      const pathKey =
        typeof cloned["path"] === "string"
          ? "path"
          : typeof cloned["filePath"] === "string"
            ? "filePath"
            : typeof cloned["file_path"] === "string"
              ? "file_path"
              : null
      if (pathKey) {
        cloned[pathKey] = translateHostPathToGuestMount(
          String(cloned[pathKey]),
          this.hostWorkspaceRoot,
          this.guestMountRoot
        )
      } else if (tool === "glob" || tool === "grep") {
        cloned["path"] = this.guestMountRoot
      }
    } else if (tool === "shell") {
      const wdKey =
        typeof cloned["workdir"] === "string"
          ? "workdir"
          : typeof cloned["cwd"] === "string"
            ? "cwd"
            : null
      cloned[wdKey ?? "cwd"] = wdKey
        ? translateHostPathToGuestMount(
            String(cloned[wdKey]),
            this.hostWorkspaceRoot,
            this.guestMountRoot
          )
        : this.guestMountRoot
    }
    return cloned
  }

  invokeToolEffect(params: {
    readonly sessionId: string
    readonly tool: CoworkRoutedToolName
    readonly input: Readonly<Record<string, unknown>>
    readonly timeoutMs?: number | undefined
  }): Effect.Effect<VsockToolResponse, VsockBridgeError> {
    const self = this
    return Effect.gen(function*() {
      if (self.closed) {
        return yield* Effect.fail(
          new VsockBridgeError({ message: "Cowork vsock guest router is closed." })
        )
      }
      self.invokedTools.push({ sessionId: params.sessionId, tool: params.tool })
      const normalizedInput = yield* Effect.try({
        try: () => self.normalizeInputForGuest(params.tool, params.input),
        catch: toVsockError
      })
      const id = `vsock_${crypto.randomBytes(6).toString("hex")}`
      const req: VsockToolRequest = {
        id,
        type: "tool.invoke",
        sessionId: params.sessionId,
        tool: params.tool,
        input: normalizedInput
      }
      const timeoutMs = Math.max(100, params.timeoutMs ?? self.defaultTimeoutMs)

      const maybeResult = yield* Effect.callback<VsockToolResponse, VsockBridgeError>((resume) => {
        let settled = false
        const cleanup = () => {
          self.pending.delete(id)
        }
        const finish = (eff: Effect.Effect<VsockToolResponse, VsockBridgeError>) => {
          if (settled) return
          settled = true
          cleanup()
          resume(eff)
        }
        self.pending.set(id, { finish })
        self.stream.write(`${JSON.stringify(req)}\n`, (err) => {
          if (err) {
            finish(Effect.fail(toVsockError(err)))
          }
        })
        return Effect.sync(() => {
          if (!settled) {
            settled = true
            cleanup()
          }
        })
      }).pipe(Effect.timeoutOption(Duration.millis(timeoutMs)))

      if (Option.isNone(maybeResult)) {
        return yield* Effect.fail(
          new VsockBridgeError({
            message: `Cowork vsock tool "${params.tool}" timed out after ${timeoutMs} ms.`
          })
        )
      }
      return maybeResult.value
    })
  }

  invokeTool(params: {
    readonly sessionId: string
    readonly tool: CoworkRoutedToolName
    readonly input: Readonly<Record<string, unknown>>
    readonly timeoutMs?: number | undefined
  }): Promise<VsockToolResponse> {
    return runVsockEffectPromise(this.invokeToolEffect(params))
  }

  dispose(): void {
    this.closed = true
    const waiters = [...this.pending.values()]
    this.pending.clear()
    const err = new VsockBridgeError({ message: "Cowork vsock guest router disposed." })
    for (const entry of waiters) {
      entry.finish(Effect.fail(err))
    }
    this.stream.destroy()
  }
}
