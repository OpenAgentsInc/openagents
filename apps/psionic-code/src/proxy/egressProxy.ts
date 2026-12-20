/**
 * Layer 2/5 — Zero-Secret Credential Relay / Egress Proxy for Psionic Code.
 *
 * Keeps real upstream provider/org credentials strictly inside the parent process
 * memory, exposing ONLY a loopback HTTP proxy URL + non-secret ephemeral placeholder
 * token (`oa_proxy_placeholder_<nonce>`) to sandboxed child subprocesses.
 *
 * Security invariants:
 * - Binds strictly to `127.0.0.1` (ephemeral loopback port `0` by default).
 * - Fail-closed host allowlist: requests and `CONNECT` tunnels to unauthorized hosts
 *   are rejected with `403 Forbidden` with zero credential injection.
 * - `buildChildProxyEnv()` strips all sensitive parent env variables via
 *   `scrubSubprocessEnv()` and additionally purges any env value matching a registered
 *   real secret before injecting proxy URL + placeholder tokens.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import https from "node:https"
import net from "node:net"
import {
  LastHopCredentialProxy,
  startLastHopCredentialProxy,
  type LastHopCredentialProxyHandle,
  type LastHopCredentialProxyOptions
} from "@openagentsinc/agent/sandbox/lastHopCredentialProxy.ts"
import { SessionCredentialVaultManager } from "../plugins/sessionCredentialVault.ts"
import { scrubSubprocessEnv, SessionNonceSecretVault } from "../runtime/secretScrub.ts"

export {
  LastHopCredentialProxy,
  SessionCredentialVaultManager,
  SessionNonceSecretVault,
  startLastHopCredentialProxy,
  type LastHopCredentialProxyHandle,
  type LastHopCredentialProxyOptions
}

export const PROXY_PLACEHOLDER_PREFIX = "oa_proxy_placeholder_" as const

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade"
])

export interface EgressCredentialRule {
  /** Header name injected onto matching upstream requests (e.g. `"Authorization"`, `"x-api-key"`). */
  readonly headerName: string
  /** Real secret header value held ONLY in parent process memory (never exported to child env). */
  readonly value: string
  /** Optional non-secret placeholder token exposed to child processes; auto-generated if omitted. */
  readonly placeholderToken?: string | undefined
  /** Optional env var name set to the placeholder token in `buildChildProxyEnv()` (e.g. `"UPSTREAM_API_KEY"`). */
  readonly envVarName?: string | undefined
  /**
   * When `true`, only injects the real credential if the request presented the matching
   * placeholder token (either as the header value or `Bearer <placeholder>`). Default: `false`
   * (injects on any allowlisted request matching `hostPattern`, while always stripping placeholders).
   */
  readonly requirePlaceholder?: boolean | undefined
}

export interface ResolvedEgressCredentialRule {
  readonly hostPattern: string
  readonly headerName: string
  readonly headerNameLower: string
  readonly vaultKey: string
  readonly vaultPlaceholder: string
  readonly placeholderToken: string
  readonly envVarName?: string | undefined
  readonly requirePlaceholder: boolean
}

export interface EgressProxyAuditEntry {
  readonly timestamp: string
  readonly method: string
  readonly targetHost: string
  readonly targetPort: number
  readonly allowed: boolean
  readonly statusCode: number
  readonly injectedHeaders: ReadonlyArray<string>
  readonly reason?: string | undefined
}

export interface ZeroSecretEgressProxyOptions {
  /**
   * Map from host pattern (`"api.provider.example"`, `"*.provider.example"`, `"127.0.0.1:8093"`, `"localhost"`)
   * to upstream credential rule. Credentials stay strictly in `SessionNonceSecretVault` RAM.
   */
  readonly credentials?:
    | ReadonlyMap<string, EgressCredentialRule>
    | Readonly<Record<string, EgressCredentialRule>>
    | undefined
  /**
   * Explicit host allowlist. Fail-closed: if omitted, defaults to the host patterns
   * registered in `credentials` (or empty = deny all).
   */
  readonly allowedHosts?: ReadonlyArray<string> | undefined
  /** Loopback port to bind on `127.0.0.1`. Default: `0` (ephemeral OS-assigned port). */
  readonly port?: number | undefined
  /** Request timeout (ms) for upstream forwarding. Default: `30_000`. */
  readonly upstreamTimeoutMs?: number | undefined
  /** Maximum audit log entries retained in memory. Default: `500`. */
  readonly maxAuditEntries?: number | undefined
}

export interface BuildChildProxyEnvOptions {
  /** Explicit non-secret env var names permitted through `scrubSubprocessEnv()`. */
  readonly envAllowlist?: ReadonlyArray<string> | undefined
  /** Additional non-secret env vars merged after scrubbing (must not contain real secrets). */
  readonly extraEnv?: Readonly<Record<string, string | undefined>> | undefined
  /** Override `NO_PROXY` / `no_proxy` in child env (e.g. `""` when proxying loopback targets). */
  readonly noProxy?: string | undefined
  /** Primary env var name for the proxy placeholder token (default: `"PSIONIC_PROXY_PLACEHOLDER_TOKEN"`). */
  readonly placeholderEnvVar?: string | undefined
}

export interface LinuxNonDumpableResult {
  readonly platform: NodeJS.Platform
  readonly supported: boolean
  readonly applied: boolean
  readonly dumpable?: number | undefined
  readonly note: string
}

/**
 * Best-effort Linux `PR_SET_DUMPABLE` hardening helper.
 *
 * On Linux, setting `PR_SET_DUMPABLE=0` via `prctl(2)` prevents unprivileged `ptrace`
 * attachment and core dumps of the parent proxy process holding real credentials.
 * Safe no-op on macOS/Windows where Node.js lacks direct `prctl` syscall bindings.
 */
export function trySetLinuxNonDumpable(): LinuxNonDumpableResult {
  if (process.platform !== "linux") {
    return {
      platform: process.platform,
      supported: false,
      applied: false,
      note: `PR_SET_DUMPABLE is Linux-specific (current platform: ${process.platform}); rely on OS process isolation and host sandbox.`
    }
  }

  let currentDumpable: number | undefined
  try {
    const statusText = fs.readFileSync("/proc/self/status", "utf8")
    const match = /^Dumpable:\s*(\d+)/m.exec(statusText)
    if (match?.[1] !== undefined) {
      currentDumpable = Number.parseInt(match[1], 10)
    }
  } catch {
    // /proc may be restricted inside hardened containers
  }

  if (currentDumpable === 0) {
    return {
      platform: process.platform,
      supported: true,
      applied: true,
      dumpable: 0,
      note: "Process is already non-dumpable (PR_SET_DUMPABLE=0)."
    }
  }

  return {
    platform: process.platform,
    supported: true,
    applied: false,
    ...(currentDumpable !== undefined ? { dumpable: currentDumpable } : {}),
    note: "Linux PR_SET_DUMPABLE=0 requires native prctl(2) invocation (e.g. wrapper binary or seccomp/systemd Dumpable=no); parent proxy remains isolated in-process."
  }
}

export function generateProxyPlaceholderToken(): string {
  return `${PROXY_PLACEHOLDER_PREFIX}${crypto.randomBytes(16).toString("hex")}`
}

function normalizeHost(raw: string): string {
  return raw.trim().toLowerCase().replace(/^\[(.*)\]$/, "$1")
}

function parseHostPortPattern(rawPattern: string): {
  readonly host: string
  readonly port?: number | undefined
} | null {
  const trimmed = rawPattern.trim()
  if (trimmed.length === 0) return null

  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]")
    if (closeIdx <= 1) return null
    const host = normalizeHost(trimmed.slice(1, closeIdx))
    const rest = trimmed.slice(closeIdx + 1)
    if (rest.length === 0) return { host }
    if (!rest.startsWith(":")) return null
    const port = Number.parseInt(rest.slice(1), 10)
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return null
    return { host, port }
  }

  const firstColon = trimmed.indexOf(":")
  const lastColon = trimmed.lastIndexOf(":")
  if (firstColon !== -1 && firstColon === lastColon) {
    const host = normalizeHost(trimmed.slice(0, firstColon))
    const port = Number.parseInt(trimmed.slice(firstColon + 1), 10)
    if (host.length === 0 || !Number.isInteger(port) || port <= 0 || port > 65535) {
      return null
    }
    return { host, port }
  }

  return { host: normalizeHost(trimmed) }
}

/**
 * Match a `(targetHost, targetPort)` pair against an allowlist or credential host pattern.
 * Supports exact host (`"api.provider.example"`), host + port (`"127.0.0.1:8093"`),
 * and wildcard subdomain (`"*.provider.example"`, which matches `sub.provider.example` but NOT `evil-provider.example`).
 */
export function matchesEgressHostPattern(
  targetHost: string,
  targetPort: number,
  rawPattern: string
): boolean {
  const parsed = parseHostPortPattern(rawPattern)
  if (!parsed) return false
  if (parsed.port !== undefined && parsed.port !== targetPort) {
    return false
  }
  const cleanTarget = normalizeHost(targetHost)
  if (cleanTarget.length === 0) return false

  if (parsed.host.startsWith("*.")) {
    const suffix = parsed.host.slice(1) // ".example.com"
    return cleanTarget.endsWith(suffix) && cleanTarget.length > suffix.length
  }
  return cleanTarget === parsed.host
}

function parseConnectAuthority(rawAuthority: string | undefined): {
  readonly host: string
  readonly port: number
} | null {
  if (!rawAuthority) return null
  const trimmed = rawAuthority.trim()
  if (trimmed.length === 0 || /\s/.test(trimmed)) return null

  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]")
    if (closeIdx <= 1) return null
    const host = normalizeHost(trimmed.slice(1, closeIdx))
    const rest = trimmed.slice(closeIdx + 1)
    if (!rest.startsWith(":")) return null
    const port = Number.parseInt(rest.slice(1), 10)
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return null
    return { host, port }
  }

  const colonIdx = trimmed.lastIndexOf(":")
  if (colonIdx <= 0) return null
  const host = normalizeHost(trimmed.slice(0, colonIdx))
  const port = Number.parseInt(trimmed.slice(colonIdx + 1), 10)
  if (host.length === 0 || !Number.isInteger(port) || port <= 0 || port > 65535) return null
  return { host, port }
}

function resolveTargetUrl(req: http.IncomingMessage): URL | null {
  const rawUrl = req.url?.trim() ?? ""
  if (rawUrl.startsWith("http://") || rawUrl.startsWith("https://")) {
    try {
      return new URL(rawUrl)
    } catch {
      return null
    }
  }
  const explicitTarget = req.headers["x-psionic-target-url"]
  if (typeof explicitTarget === "string" && explicitTarget.trim().length > 0) {
    try {
      return new URL(explicitTarget.trim())
    } catch {
      return null
    }
  }
  return null
}

function headerContainsPlaceholder(
  headerValue: string | ReadonlyArray<string> | undefined,
  placeholder: string
): boolean {
  if (headerValue === undefined) return false
  if (Array.isArray(headerValue)) {
    return headerValue.some((item) => item.includes(placeholder))
  }
  return headerValue.includes(placeholder)
}

/**
 * @deprecated Use `SessionCredentialVaultManager` (`../plugins/sessionCredentialVault.ts`) or
 * `startLastHopCredentialProxy` + `SessionNonceSecretVault` (`@openagentsinc/agent/sandbox/lastHopCredentialProxy.ts`)
 * for live session credential forwarding (`#14948`). Retained as a thin `SessionNonceSecretVault`-backed
 * compatibility wrapper for legacy callers.
 */
export class ZeroSecretEgressProxy {
  private readonly vault = new SessionNonceSecretVault()
  private readonly credentials: Array<ResolvedEgressCredentialRule> = []
  private readonly allowedHosts: Array<string> = []
  private readonly configuredPort: number
  private readonly upstreamTimeoutMs: number
  private readonly maxAuditEntries: number
  private readonly auditLog: Array<EgressProxyAuditEntry> = []
  private readonly activeSockets = new Set<net.Socket>()
  private server: http.Server | undefined
  private boundPort: number | undefined
  private allowedRequestsCount = 0
  private blockedRequestsCount = 0
  private injectedCredentialsCount = 0

  constructor(options: ZeroSecretEgressProxyOptions = {}) {
    this.configuredPort = options.port ?? 0
    this.upstreamTimeoutMs = options.upstreamTimeoutMs ?? 30_000
    this.maxAuditEntries = Math.max(10, options.maxAuditEntries ?? 500)

    const entries: Array<[string, EgressCredentialRule]> = []
    if (options.credentials instanceof Map) {
      for (const [pattern, rule] of options.credentials.entries()) {
        entries.push([pattern, rule])
      }
    } else if (options.credentials) {
      for (const [pattern, rule] of Object.entries(options.credentials)) {
        entries.push([pattern, rule])
      }
    }

    let idx = 0
    for (const [hostPattern, rule] of entries) {
      const placeholderToken = rule.placeholderToken?.trim() || generateProxyPlaceholderToken()
      const parsedHost = parseHostPortPattern(hostPattern)
      const vaultKey = `egress_rule_${idx}`
      idx += 1
      const vaultPlaceholder = this.vault.register(vaultKey, rule.value, {
        ...(parsedHost ? { allowedHosts: [parsedHost.host] } : {})
      })
      const strippedBearer = rule.value.replace(/^Bearer\s+/i, "").trim()
      if (strippedBearer.length >= 4 && strippedBearer !== rule.value) {
        this.vault.register(`${vaultKey}_raw`, strippedBearer, {
          ...(parsedHost ? { allowedHosts: [parsedHost.host] } : {})
        })
      }
      this.credentials.push({
        hostPattern,
        headerName: rule.headerName,
        headerNameLower: rule.headerName.toLowerCase(),
        vaultKey,
        vaultPlaceholder,
        placeholderToken,
        ...(rule.envVarName ? { envVarName: rule.envVarName } : {}),
        requirePlaceholder: rule.requirePlaceholder === true
      })
    }

    if (options.allowedHosts) {
      for (const host of options.allowedHosts) {
        const trimmed = host.trim()
        if (trimmed.length > 0) this.allowedHosts.push(trimmed)
      }
    } else {
      for (const rule of this.credentials) {
        if (!this.allowedHosts.includes(rule.hostPattern)) {
          this.allowedHosts.push(rule.hostPattern)
        }
      }
    }
  }

  get host(): string {
    return "127.0.0.1"
  }

  get port(): number {
    if (this.boundPort === undefined) {
      throw new Error("ZeroSecretEgressProxy has not been started yet.")
    }
    return this.boundPort
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}`
  }

  isRunning(): boolean {
    return this.server !== undefined && this.boundPort !== undefined
  }

  getSecretVault(): SessionNonceSecretVault {
    return this.vault
  }

  getPrimaryPlaceholderToken(): string | undefined {
    return this.credentials[0]?.placeholderToken
  }

  getPlaceholderTokens(): ReadonlyMap<string, string> {
    const result = new Map<string, string>()
    for (const rule of this.credentials) {
      result.set(rule.hostPattern, rule.placeholderToken)
    }
    return result
  }

  getStats(): {
    readonly running: boolean
    readonly url?: string | undefined
    readonly allowedRequests: number
    readonly blockedRequests: number
    readonly injectedCredentialsCount: number
    readonly allowedHosts: ReadonlyArray<string>
  } {
    return {
      running: this.isRunning(),
      ...(this.isRunning() ? { url: this.url } : {}),
      allowedRequests: this.allowedRequestsCount,
      blockedRequests: this.blockedRequestsCount,
      injectedCredentialsCount: this.injectedCredentialsCount,
      allowedHosts: [...this.allowedHosts]
    }
  }

  getAuditLog(): ReadonlyArray<EgressProxyAuditEntry> {
    return [...this.auditLog]
  }

  isHostAllowed(targetHost: string, targetPort: number): boolean {
    return this.allowedHosts.some((pattern) =>
      matchesEgressHostPattern(targetHost, targetPort, pattern)
    )
  }

  /**
   * Build a scrubbed environment dictionary for sandboxed child subprocesses.
   *
   * - Strips all sensitive parent secrets via `scrubSubprocessEnv()`.
   * - Defense-in-depth: purges any env entry whose value contains a registered real credential.
   * - Injects ONLY the loopback proxy URL (`HTTP_PROXY`/`HTTPS_PROXY`/`PSIONIC_EGRESS_PROXY_URL`)
   *   and non-secret ephemeral placeholder tokens (`oa_proxy_placeholder_*`).
   */
  buildChildProxyEnv(
    baseEnv: Readonly<Record<string, string | undefined>> = process.env,
    options: BuildChildProxyEnvOptions = {}
  ): Record<string, string> {
    const proxyUrl = this.url
    const scrubbed = scrubSubprocessEnv(baseEnv, {
      ...(options.envAllowlist ? { envAllowlist: options.envAllowlist } : {})
    })

    const allSecretNeedles = new Set<string>(
      this.vault
        .getScrubEntries()
        .map((entry) => entry.secretValue)
        .filter((v) => v.length > 0)
    )

    const containsAnySecret = (candidate: string): boolean => {
      for (const secret of allSecretNeedles) {
        if (candidate.includes(secret)) return true
      }
      return false
    }

    const result: Record<string, string> = {}
    for (const [key, value] of Object.entries(scrubbed)) {
      if (value === undefined) continue
      if (containsAnySecret(value)) continue
      result[key] = value
    }

    if (options.extraEnv) {
      for (const [key, value] of Object.entries(options.extraEnv)) {
        if (value === undefined) continue
        if (containsAnySecret(value)) continue
        result[key] = value
      }
    }

    result["HTTP_PROXY"] = proxyUrl
    result["http_proxy"] = proxyUrl
    result["HTTPS_PROXY"] = proxyUrl
    result["https_proxy"] = proxyUrl
    result["PSIONIC_EGRESS_PROXY_URL"] = proxyUrl

    if (options.noProxy !== undefined) {
      result["NO_PROXY"] = options.noProxy
      result["no_proxy"] = options.noProxy
    } else {
      delete result["NO_PROXY"]
      delete result["no_proxy"]
    }

    const primaryPlaceholder = this.getPrimaryPlaceholderToken()
    if (primaryPlaceholder) {
      const placeholderKey = options.placeholderEnvVar ?? "PSIONIC_PROXY_PLACEHOLDER_TOKEN"
      result[placeholderKey] = primaryPlaceholder
    }

    for (const rule of this.credentials) {
      if (rule.envVarName) {
        result[rule.envVarName] = rule.placeholderToken
      }
    }

    return result
  }

  async start(): Promise<{ readonly host: string; readonly port: number; readonly url: string }> {
    if (this.server && this.boundPort !== undefined) {
      return { host: this.host, port: this.boundPort, url: this.url }
    }

    const server = http.createServer((req, res) => {
      this.handleHttpRequest(req, res)
    })

    server.on("connection", (socket) => {
      this.activeSockets.add(socket)
      socket.on("close", () => {
        this.activeSockets.delete(socket)
      })
    })

    server.on("connect", (req, clientSocket, head) => {
      this.handleConnectRequest(req, clientSocket as net.Socket, head)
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
      throw new Error("Failed to resolve loopback address for ZeroSecretEgressProxy.")
    }

    this.server = server
    this.boundPort = addr.port
    return { host: this.host, port: this.boundPort, url: this.url }
  }

  async stop(): Promise<void> {
    const server = this.server
    this.server = undefined
    this.boundPort = undefined
    if (!this.vault.isDisposed()) {
      this.vault.dispose()
    }
    if (!server) return

    for (const socket of this.activeSockets) {
      socket.destroy()
    }
    this.activeSockets.clear()

    await new Promise<void>((resolve) => {
      server.close(() => resolve())
    })
  }

  private recordAudit(entry: EgressProxyAuditEntry): void {
    this.auditLog.push(entry)
    if (this.auditLog.length > this.maxAuditEntries) {
      this.auditLog.splice(0, this.auditLog.length - this.maxAuditEntries)
    }
  }

  private handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    const method = (req.method ?? "GET").toUpperCase()
    const targetUrl = resolveTargetUrl(req)
    if (!targetUrl) {
      this.blockedRequestsCount += 1
      res.writeHead(400, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          error: "Invalid proxy target URL. Provide an absolute HTTP(S) URL or X-Psionic-Target-Url header."
        })
      )
      return
    }

    const targetHost = normalizeHost(targetUrl.hostname)
    const targetPort = targetUrl.port
      ? Number.parseInt(targetUrl.port, 10)
      : targetUrl.protocol === "https:"
        ? 443
        : 80

    if (!this.isHostAllowed(targetHost, targetPort)) {
      this.blockedRequestsCount += 1
      this.recordAudit({
        timestamp: new Date().toISOString(),
        method,
        targetHost,
        targetPort,
        allowed: false,
        statusCode: 403,
        injectedHeaders: [],
        reason: "host_not_allowed"
      })
      res.writeHead(403, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          error: "Host blocked by zero-secret egress proxy allowlist",
          host: targetHost,
          port: targetPort
        })
      )
      return
    }

    // Build outbound headers: copy safe headers, strip hop-by-hop & placeholder values
    const forwardHeaders: Record<string, string | ReadonlyArray<string>> = {}
    const allPlaceholders = this.credentials.map((r) => r.placeholderToken)
    for (const [rawKey, rawVal] of Object.entries(req.headers)) {
      if (rawVal === undefined) continue
      const keyLower = rawKey.toLowerCase()
      if (HOP_BY_HOP_HEADERS.has(keyLower) || keyLower === "x-psionic-target-url") {
        continue
      }
      // Strip any header carrying a proxy placeholder token so placeholders never leak upstream
      const hasAnyPlaceholder = allPlaceholders.some((p) =>
        headerContainsPlaceholder(rawVal, p)
      )
      if (hasAnyPlaceholder) {
        continue
      }
      forwardHeaders[keyLower] = rawVal
    }
    forwardHeaders["host"] = targetUrl.host

    // Inject real credentials ONLY for rules matching this allowlisted upstream target
    const injectedHeaders: Array<string> = []
    for (const rule of this.credentials) {
      if (!matchesEgressHostPattern(targetHost, targetPort, rule.hostPattern)) {
        continue
      }
      if (rule.requirePlaceholder) {
        const incomingVal = req.headers[rule.headerNameLower]
        const presentedInHeader = headerContainsPlaceholder(incomingVal, rule.placeholderToken)
        const presentedInProxyToken = headerContainsPlaceholder(
          req.headers["x-psionic-proxy-token"],
          rule.placeholderToken
        )
        if (!presentedInHeader && !presentedInProxyToken) {
          continue
        }
      }
      const resolvedHeaderValue = this.vault.substituteForApprovedHost(
        rule.vaultPlaceholder,
        targetHost
      )
      forwardHeaders[rule.headerNameLower] = resolvedHeaderValue
      injectedHeaders.push(rule.headerName)
    }

    if (injectedHeaders.length > 0) {
      this.injectedCredentialsCount += injectedHeaders.length
    }
    this.allowedRequestsCount += 1

    const transport = targetUrl.protocol === "https:" ? https : http
    const upstreamReq = transport.request(
      {
        hostname: targetUrl.hostname,
        port: targetPort,
        method,
        path: `${targetUrl.pathname}${targetUrl.search}`,
        headers: forwardHeaders as http.OutgoingHttpHeaders,
        timeout: this.upstreamTimeoutMs
      },
      (upstreamRes) => {
        const statusCode = upstreamRes.statusCode ?? 502
        this.recordAudit({
          timestamp: new Date().toISOString(),
          method,
          targetHost,
          targetPort,
          allowed: true,
          statusCode,
          injectedHeaders
        })

        const responseHeaders: http.OutgoingHttpHeaders = {}
        for (const [k, v] of Object.entries(upstreamRes.headers)) {
          if (v !== undefined && !HOP_BY_HOP_HEADERS.has(k.toLowerCase())) {
            responseHeaders[k] = v
          }
        }
        res.writeHead(statusCode, upstreamRes.statusMessage, responseHeaders)
        upstreamRes.pipe(res)
      }
    )

    upstreamReq.on("timeout", () => {
      upstreamReq.destroy(new Error("Upstream request timed out"))
    })

    upstreamReq.on("error", (err) => {
      this.recordAudit({
        timestamp: new Date().toISOString(),
        method,
        targetHost,
        targetPort,
        allowed: true,
        statusCode: 502,
        injectedHeaders,
        reason: err.message
      })
      if (!res.headersSent) {
        res.writeHead(502, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            error: "Zero-secret egress proxy upstream error",
            detail: err.message
          })
        )
      } else {
        res.end()
      }
    })

    req.pipe(upstreamReq)
  }

  private handleConnectRequest(
    req: http.IncomingMessage,
    clientSocket: net.Socket,
    head: Buffer
  ): void {
    const parsed = parseConnectAuthority(req.url)
    if (!parsed) {
      this.blockedRequestsCount += 1
      clientSocket.write(
        "HTTP/1.1 400 Bad Request\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nInvalid CONNECT authority\n"
      )
      clientSocket.destroy()
      return
    }

    if (!this.isHostAllowed(parsed.host, parsed.port)) {
      this.blockedRequestsCount += 1
      this.recordAudit({
        timestamp: new Date().toISOString(),
        method: "CONNECT",
        targetHost: parsed.host,
        targetPort: parsed.port,
        allowed: false,
        statusCode: 403,
        injectedHeaders: [],
        reason: "host_not_allowed"
      })
      clientSocket.write(
        "HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nHost blocked by zero-secret egress proxy allowlist\n"
      )
      clientSocket.destroy()
      return
    }

    this.allowedRequestsCount += 1
    const upstreamSocket = net.connect(parsed.port, parsed.host, () => {
      this.recordAudit({
        timestamp: new Date().toISOString(),
        method: "CONNECT",
        targetHost: parsed.host,
        targetPort: parsed.port,
        allowed: true,
        statusCode: 200,
        injectedHeaders: []
      })
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n")
      if (head.length > 0) {
        upstreamSocket.write(head)
      }
      upstreamSocket.pipe(clientSocket)
      clientSocket.pipe(upstreamSocket)
    })

    upstreamSocket.setTimeout(this.upstreamTimeoutMs, () => {
      upstreamSocket.destroy()
      clientSocket.destroy()
    })

    upstreamSocket.on("error", () => {
      if (!clientSocket.destroyed) {
        clientSocket.write(
          "HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nCONNECT upstream failed\n"
        )
        clientSocket.destroy()
      }
    })

    clientSocket.on("error", () => {
      upstreamSocket.destroy()
    })
  }
}
