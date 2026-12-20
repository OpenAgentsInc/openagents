// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — LastHopCredentialProxy #14918 PBD-05)
/**
 * Ephemeral `Effect` `Scope`-managed Last-Hop Credential Forwarder (`PBD-05`, `#14918`).
 *
 * Guarantees `0` plaintext secret bytes in child `env`, `/proc/self/environ`, or `ps eww`:
 * child `bash`, `webfetch`, and MCP transports hold only `⟦secret:<sessionNonce>:<name>⟧`
 * placeholders, while plaintext secrets stay strictly inside parent RAM (`SessionNonceSecretVault`).
 *
 * Supports dual loopback ingress on `127.0.0.1:<port>` TCP and `<sessionScopedTmpDir>/lasthop.sock` UDS:
 * 1. HTTP-to-HTTPS Gateway Mode (`http://127.0.0.1:<port>/https://<host>/...`, `X-Psionic-Target-Url`,
 *    or absolute-form HTTP proxy requests).
 * 2. Loopback `CONNECT` TLS Termination Mode (`HTTPS_PROXY=http://127.0.0.1:<port>`), terminating
 *    loopback TLS with an ephemeral RAM-key X.509 v3 CA (`0o444` `lasthop-ca.pem`, private key strictly
 *    in parent RAM) and exporting `CURL_CA_BUNDLE`, `SSL_CERT_FILE`, and `NODE_EXTRA_CA_CERTS`.
 *
 * Enforces strict host + TLS SNI + HTTP `Host` `allowedHosts` validation AND DNS SSRF IP pinning
 * (blocking `127.0.0.0/8`, `::1`, `169.254.0.0/16`, `fe80::/10`, `10.0.0.0/8`, `172.16.0.0/12`,
 * `192.168.0.0/16`, `fc00::/7`, and IPv4-mapped IPv6 `::ffff:` unless explicitly allowlisted in
 * test fixtures — returning `403 Forbidden` with `0` upstream packets on violation), injects real
 * secret headers only on the verified upstream socket, and scrubs echoed secrets from responses
 * via `createStreamingSecretMask`.
 */
import fsp from "node:fs/promises"
import http from "node:http"
import https from "node:https"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import tls from "node:tls"
import { promisify } from "node:util"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import {
  encodePlaceholderHeaderValue,
  EphemeralSessionCa,
  HOP_BY_HOP_REQUEST_HEADERS,
  HOP_BY_HOP_RESPONSE_HEADERS,
  isBinaryMediaContentType,
  isSsrfBlockedIp,
  isSubstitutableBodyContentType,
  normalizeIncomingHeaderPlaceholders,
  parseAuthorityHostPort,
  parseCanonicalIpv4Int,
  parseIpv6U16Groups,
  readBoundedRequestBody,
  resolveAndPinSafeTargetIp,
  writeJsonError,
  writeRawConnectForbidden,
  writeReadOnlyCaCertBundleAsync,
  type ConnectTunnelMeta,
  type LastHopDnsLookup,
  type ResolvedSafeTargetResult
} from "./lastHopTlsAndSsrf.ts"
import {
  createStreamingSecretMask,
  hostnameMatchesSecretAllowlist,
  SecretVault,
  SecretVaultBoundaryError
} from "./secretScrubber.ts"

export {
  encodePlaceholderHeaderValue,
  isSsrfBlockedIp,
  parseCanonicalIpv4Int,
  parseIpv6U16Groups,
  resolveAndPinSafeTargetIp,
  type LastHopDnsLookup,
  type ResolvedSafeTargetResult
}

export const MAX_LAST_HOP_REQUEST_BODY_BYTES = 16 * 1024 * 1024 // 16 MiB
const MAX_UNIX_SOCKET_PATH_BYTES = 100

const ensureOutgoingHeaderByteSafe = encodePlaceholderHeaderValue

export class LastHopCredentialProxyError extends Schema.TaggedError<LastHopCredentialProxyError>()(
  "LastHopCredentialProxyError",
  {
    code: Schema.String,
    message: Schema.String
  }
) {}

export interface LastHopProxyMetrics {
  readonly totalRequests: number
  readonly forwardedRequests: number
  readonly gatewayRequests: number
  readonly connectTunnels: number
  readonly blockedHostRequests: number
  readonly blockedSniRequests: number
  readonly blockedSsrfRequests: number
  readonly blockedSecretBoundaryRequests: number
  readonly redactedResponseCount: number
}

export interface LastHopCredentialProxyOptions {
  /** Session-scoped RAM secret vault holding plaintext credentials and `allowedHosts` policies. */
  readonly vault: SecretVault
  /** Root directory for session artifacts (`<sessionsRoot>/<safeSessionId>/lasthop-ca.pem`). */
  readonly sessionsRoot?: string | undefined
  /** Logical session identifier (sanitized before path construction). */
  readonly sessionId?: string | undefined
  /** Optional explicit path for the `0o444` ephemeral CA PEM bundle. */
  readonly caCertPath?: string | undefined
  /** Optional session-scoped temp dir where `lasthop.sock` is exposed for `bwrap --unshare-net` / Seatbelt. */
  readonly sessionScopedTmpDir?: string | undefined
  /** Optional explicit path for the Unix domain socket listener. */
  readonly unixSocketPath?: string | undefined
  /** Optional proxy-level host allowlist (merged with all `vault` secret `allowedHosts`). */
  readonly allowedHosts?: ReadonlyArray<string> | undefined
  /** Allow plain `http://` upstream targets in gateway/proxy mode (default: `false`, HTTPS-only). */
  readonly allowPlainHttpTargets?: boolean | undefined
  /** Include Node's trusted public root CAs alongside the ephemeral session CA in `lasthop-ca.pem` (default: `true`). */
  readonly includeSystemRootCAs?: boolean | undefined
  /** Request timeout in milliseconds for upstream connections (default: `30_000`). */
  readonly upstreamTimeoutMs?: number | undefined
  /** Custom DNS resolver (primarily for deterministic unit/SSRF tests). */
  readonly lookupImpl?: LastHopDnsLookup | undefined
  /**
   * Explicit canonical IP literals permitted past SSRF private-range checks ONLY for local test fixtures
   * (e.g. `["127.0.0.1"]` when testing against a local HTTPS fixture server).
   */
  readonly allowedPrivateIpsForTests?: ReadonlyArray<string> | undefined
  /** Optional upstream port overrides keyed by lowercase hostname (primarily for local HTTPS test fixtures on ephemeral ports). */
  readonly upstreamPortOverridesForTests?: Readonly<Record<string, number>> | undefined
  /** Optional extra CA PEM certificate(s) trusted on the upstream TLS leg (primarily for local HTTPS test fixtures). */
  readonly upstreamCaCertPem?: string | Buffer | ReadonlyArray<string | Buffer> | undefined
}

export interface LastHopCredentialProxyHandle {
  readonly port: number
  readonly baseUrl: string
  readonly caCertPath: string
  readonly caCertPem: string
  readonly unixSocketPath?: string | undefined
  readonly boundUnixSocketPath?: string | undefined
  readonly vault: SecretVault
  readonly buildChildEnv: (
    baseEnv?: Readonly<Record<string, string | undefined>>
  ) => Record<string, string>
  readonly getMetrics: () => LastHopProxyMetrics
  readonly closeEffect: Effect.Effect<void>
  readonly close: () => Promise<void>
}

export class LastHopCredentialProxy extends Context.Service<
  LastHopCredentialProxy,
  LastHopCredentialProxyHandle
>()("@openagentsinc/agent/sandbox/LastHopCredentialProxy") {}

const listenTcpLoopbackAsync = promisify(
  (srv: http.Server, cb: (err?: Error | null) => void): void => {
    const onErr = (err: Error): void => {
      cb(err)
    }
    srv.once("error", onErr)
    srv.listen(0, "127.0.0.1", () => {
      srv.off("error", onErr)
      cb(null)
    })
  }
)

const listenUnixSocketAsync = promisify(
  (srv: http.Server, sockPath: string, cb: (err?: Error | null) => void): void => {
    const onErr = (err: Error): void => {
      cb(err)
    }
    srv.once("error", onErr)
    srv.listen(sockPath, () => {
      srv.off("error", onErr)
      cb(null)
    })
  }
)

const closeHttpServerAsync = promisify(
  (srv: http.Server, cb: (err?: Error | null) => void): void => {
    srv.close(() => cb(null))
  }
)

const runCallbackStepAsync = promisify(
  (runner: (done: () => void) => void, cb: (err?: Error | null) => void): void => {
    runner(() => cb(null))
  }
)

async function acquireLastHopCredentialProxyAsync(
  options: LastHopCredentialProxyOptions
): Promise<LastHopCredentialProxyHandle> {
  const vault = options.vault
  const safeSid =
    (options.sessionId ?? "default").trim().replace(/[^a-zA-Z0-9._-]/g, "_") || "default"
  const sessionsRoot =
    options.sessionsRoot ?? path.join(os.tmpdir(), "psionic-lasthop-sessions")
  const sessionDir = path.join(sessionsRoot, safeSid)
  const caCertPath = path.resolve(
    options.caCertPath ?? path.join(sessionDir, "lasthop-ca.pem")
  )
  const upstreamTimeoutMs = Math.max(1_000, options.upstreamTimeoutMs ?? 30_000)

  const ephemeralCa = new EphemeralSessionCa(safeSid)
  await writeReadOnlyCaCertBundleAsync(
    caCertPath,
    ephemeralCa.caCertPem,
    options.includeSystemRootCAs !== false
  )

  const requestedUnixSocketPath =
    options.unixSocketPath ??
    (options.sessionScopedTmpDir
      ? path.join(options.sessionScopedTmpDir, "lasthop.sock")
      : undefined)

  let boundUnixSocketPath: string | undefined
  let fallbackShortSockDir: string | undefined

  if (requestedUnixSocketPath && process.platform !== "win32") {
    const resolvedRequested = path.resolve(requestedUnixSocketPath)
    await fsp.mkdir(path.dirname(resolvedRequested), { recursive: true, mode: 0o700 })
    try {
      await fsp.rm(resolvedRequested, { force: true })
    } catch (err) {
      recordNonFatalError("lastHopCredentialProxy.rmStaleRequestedSock", err)
    }
    if (Buffer.byteLength(resolvedRequested, "utf8") <= MAX_UNIX_SOCKET_PATH_BYTES) {
      boundUnixSocketPath = resolvedRequested
    } else {
      fallbackShortSockDir = await fsp.mkdtemp(path.join("/tmp", "oa-lh-"))
      await fsp.chmod(fallbackShortSockDir, 0o700)
      boundUnixSocketPath = path.join(fallbackShortSockDir, "lasthop.sock")
    }
  }

  let totalRequests = 0
  let forwardedRequests = 0
  let gatewayRequests = 0
  let connectTunnels = 0
  let blockedHostRequests = 0
  let blockedSniRequests = 0
  let blockedSsrfRequests = 0
  let blockedSecretBoundaryRequests = 0
  let redactedResponseCount = 0

  const getEffectiveAllowedHosts = (): ReadonlyArray<string> => {
    const combined = new Set<string>()
    for (const h of options.allowedHosts ?? []) {
      const clean = h.trim().toLowerCase()
      if (clean.length > 0) combined.add(clean)
    }
    for (const h of vault.getAllAllowedHosts()) {
      const clean = h.trim().toLowerCase()
      if (clean.length > 0) combined.add(clean)
    }
    return [...combined]
  }

  const isHostApproved = (hostname: string): boolean => {
    const effective = getEffectiveAllowedHosts()
    if (effective.length === 0) return false
    return hostnameMatchesSecretAllowlist(hostname, effective)
  }

  const tunnelMetaByTlsSocket = new WeakMap<net.Socket, ConnectTunnelMeta>()
  const openSockets = new Set<net.Socket>()

  const forwardValidatedHttpRequest = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    tunnelMeta: ConnectTunnelMeta | undefined
  ): Promise<void> => {
    totalRequests += 1
    if (vault.isDisposed()) {
      writeJsonError(res, 503, "vault_disposed", "Session secret vault has been disposed.")
      return
    }

    let targetUrl: URL
    let pinnedAddress: string
    let pinnedFamily: 4 | 6
    let cleanTargetHost: string
    let isAsteriskOptions = false

    if (tunnelMeta) {
      const rawPath = req.url ?? "/"
      isAsteriskOptions = req.method?.toUpperCase() === "OPTIONS" && rawPath === "*"
      if (
        !isAsteriskOptions &&
        (!rawPath.startsWith("/") ||
          rawPath.startsWith("//") ||
          rawPath.startsWith("/\\") ||
          rawPath.includes("\\"))
      ) {
        blockedHostRequests += 1
        writeJsonError(
          res,
          403,
          "invalid_tunnel_request_target",
          `Inner HTTP request-target '${rawPath}' must be strict origin-form starting with single '/' without authority or backslash smuggling.`
        )
        return
      }

      const normalizedTunnelHost = tunnelMeta.connectHost
        .toLowerCase()
        .replace(/^\[|\]$/g, "")
        .replace(/\.$/, "")
      const reqHostHeader =
        typeof req.headers["host"] === "string" ? req.headers["host"].trim() : ""
      if (reqHostHeader.length > 0) {
        const parsedHeaderHost = parseAuthorityHostPort(reqHostHeader, tunnelMeta.connectPort)
        const normalizedHeaderHost = parsedHeaderHost
          ? parsedHeaderHost.host
              .toLowerCase()
              .replace(/^\[|\]$/g, "")
              .replace(/\.$/, "")
          : ""
        if (
          !parsedHeaderHost ||
          normalizedHeaderHost !== normalizedTunnelHost ||
          parsedHeaderHost.port !== tunnelMeta.connectPort
        ) {
          blockedHostRequests += 1
          writeJsonError(
            res,
            403,
            "host_header_mismatch",
            `Inner HTTP Host '${reqHostHeader}' does not match CONNECT authority '${tunnelMeta.connectHost}:${tunnelMeta.connectPort}'.`
          )
          return
        }
      }

      const connectAuthorityForUrl = normalizedTunnelHost.includes(":")
        ? `[${normalizedTunnelHost}]`
        : normalizedTunnelHost
      try {
        targetUrl = new URL(
          isAsteriskOptions ? "/" : rawPath,
          `https://${connectAuthorityForUrl}:${tunnelMeta.connectPort}`
        )
      } catch (err) {
        recordNonFatalError("lastHopCredentialProxy.parseTunnelTargetUrl", err)
        writeJsonError(res, 400, "invalid_request_uri", "Malformed request path inside TLS tunnel.")
        return
      }

      const resolvedUrlHost = targetUrl.hostname
        .toLowerCase()
        .replace(/^\[|\]$/g, "")
        .replace(/\.$/, "")
      const resolvedUrlPort = Number(
        targetUrl.port || (targetUrl.protocol === "https:" ? 443 : 80)
      )
      if (
        targetUrl.protocol !== "https:" ||
        targetUrl.username.length > 0 ||
        targetUrl.password.length > 0 ||
        resolvedUrlHost !== normalizedTunnelHost ||
        resolvedUrlPort !== tunnelMeta.connectPort ||
        !isHostApproved(normalizedTunnelHost)
      ) {
        blockedHostRequests += 1
        writeJsonError(
          res,
          403,
          "tunnel_authority_mismatch",
          `Resolved target '${targetUrl.origin}' diverges from approved CONNECT authority '${tunnelMeta.connectHost}:${tunnelMeta.connectPort}'.`
        )
        return
      }

      cleanTargetHost = normalizedTunnelHost
      pinnedAddress = tunnelMeta.pinnedAddress
      pinnedFamily = tunnelMeta.family
    } else {
      gatewayRequests += 1
      const rawUrl = (req.url ?? "/").trim()
      const headerTarget =
        typeof req.headers["x-psionic-target-url"] === "string"
          ? normalizeIncomingHeaderPlaceholders(req.headers["x-psionic-target-url"]).trim()
          : ""

      let candidateUrlStr = ""
      if (headerTarget.length > 0) {
        if (
          rawUrl === "/" ||
          rawUrl.length === 0 ||
          /^\/?https?:\/\//i.test(rawUrl)
        ) {
          candidateUrlStr = headerTarget
        } else {
          try {
            candidateUrlStr = new URL(rawUrl, headerTarget).toString()
          } catch (err) {
            recordNonFatalError("lastHopCredentialProxy.resolveHeaderTargetUrl", err)
            candidateUrlStr = headerTarget
          }
        }
      } else if (/^\/https?:\/\//i.test(rawUrl)) {
        candidateUrlStr = rawUrl.slice(1)
      } else if (/^https?:\/\//i.test(rawUrl)) {
        candidateUrlStr = rawUrl
      } else {
        writeJsonError(
          res,
          400,
          "missing_target_url",
          "Specify target URL via '/https://<host>/...' path or 'X-Psionic-Target-Url' header."
        )
        return
      }

      try {
        targetUrl = new URL(candidateUrlStr)
      } catch (err) {
        recordNonFatalError("lastHopCredentialProxy.parseCandidateUrl", err)
        writeJsonError(res, 400, "invalid_target_url", `Invalid target URL '${candidateUrlStr}'.`)
        return
      }

      if (targetUrl.username.length > 0 || targetUrl.password.length > 0) {
        blockedHostRequests += 1
        writeJsonError(res, 403, "userinfo_forbidden", "Embedded URL credentials are forbidden.")
        return
      }

      const isHttps = targetUrl.protocol === "https:"
      const isHttp = targetUrl.protocol === "http:"
      if (!isHttps && !(isHttp && options.allowPlainHttpTargets === true)) {
        blockedHostRequests += 1
        writeJsonError(
          res,
          403,
          "protocol_forbidden",
          `Protocol '${targetUrl.protocol}' is forbidden; HTTPS is required.`
        )
        return
      }

      cleanTargetHost = targetUrl.hostname
        .toLowerCase()
        .replace(/^\[|\]$/g, "")
        .replace(/\.$/, "")
      if (!isHostApproved(cleanTargetHost)) {
        blockedHostRequests += 1
        writeJsonError(
          res,
          403,
          "forbidden_host",
          `Target host '${cleanTargetHost}' is not in allowedHosts.`
        )
        return
      }

      const resolvedIp = await resolveAndPinSafeTargetIp(cleanTargetHost, {
        lookupImpl: options.lookupImpl,
        allowedPrivateIpsForTests: options.allowedPrivateIpsForTests
      })
      if (!resolvedIp.ok) {
        blockedSsrfRequests += 1
        writeJsonError(res, 403, "ssrf_blocked", resolvedIp.reason)
        return
      }
      pinnedAddress = resolvedIp.pinnedAddress
      pinnedFamily = resolvedIp.family
    }

    const bodyRead = await readBoundedRequestBody(req, MAX_LAST_HOP_REQUEST_BODY_BYTES)
    if (!bodyRead.ok) {
      writeJsonError(res, 413, "payload_too_large", "Request body exceeded 16 MiB limit.")
      return
    }

    // Inside CONNECT tunnels, substitution host is strictly pinned to `tunnelMeta.connectHost`
    const approvedSubstitutionHost = tunnelMeta
      ? tunnelMeta.connectHost.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "")
      : cleanTargetHost

    let finalPathAndQuery: string
    const outgoingHeaders: Record<string, string | Array<string>> = {}
    let outgoingBody: Buffer = bodyRead.body

    try {
      if (isAsteriskOptions) {
        finalPathAndQuery = "*"
      } else {
        const decodedPathSearch = `${targetUrl.pathname}${targetUrl.search}`
          .replace(/%E2%9F%A6/gi, "⟦")
          .replace(/%E2%9F%A7/gi, "⟧")
        finalPathAndQuery = vault.substituteForApprovedHost(
          decodedPathSearch,
          approvedSubstitutionHost
        )
      }

      for (const [rawKey, rawVal] of Object.entries(req.headers)) {
        if (rawVal === undefined) continue
        const lower = rawKey.toLowerCase()
        if (HOP_BY_HOP_REQUEST_HEADERS.has(lower) || lower === "host" || lower === "content-length") {
          continue
        }
        if (Array.isArray(rawVal)) {
          outgoingHeaders[rawKey] = rawVal.map((v) =>
            ensureOutgoingHeaderByteSafe(
              vault.substituteForApprovedHost(
                normalizeIncomingHeaderPlaceholders(v),
                approvedSubstitutionHost
              )
            )
          )
        } else {
          outgoingHeaders[rawKey] = ensureOutgoingHeaderByteSafe(
            vault.substituteForApprovedHost(
              normalizeIncomingHeaderPlaceholders(rawVal),
              approvedSubstitutionHost
            )
          )
        }
      }

      const forceBodySub = req.headers["x-psionic-substitute-body"] === "1"
      const contentType =
        typeof req.headers["content-type"] === "string" ? req.headers["content-type"] : undefined
      if (
        outgoingBody.byteLength > 0 &&
        (forceBodySub || isSubstitutableBodyContentType(contentType))
      ) {
        const bodyStr = outgoingBody.toString("utf8")
        if (vault.extractReferencedSecretNames(bodyStr).length > 0) {
          const substituted = vault.substituteForApprovedHost(bodyStr, approvedSubstitutionHost)
          outgoingBody = Buffer.from(substituted, "utf8")
        }
      }
    } catch (err) {
      if (err instanceof SecretVaultBoundaryError) {
        blockedSecretBoundaryRequests += 1
        writeJsonError(res, 403, "secret_boundary_denied", err.message)
        return
      }
      writeJsonError(
        res,
        400,
        "secret_substitution_error",
        err instanceof Error ? err.message : String(err)
      )
      return
    }

    const rawSecretsForScrub = vault.getScrubEntries().map((e) => e.secretValue)
    if (rawSecretsForScrub.length > 0) {
      // Request uncompressed upstream bytes so echoed credentials cannot hide inside gzip/br frames
      outgoingHeaders["accept-encoding"] = "identity"
    }

    const overriddenPort = options.upstreamPortOverridesForTests?.[cleanTargetHost]
    const defaultPort = targetUrl.protocol === "https:" ? 443 : 80
    const parsedUrlPort = tunnelMeta
      ? tunnelMeta.connectPort
      : targetUrl.port
        ? Number.parseInt(targetUrl.port, 10)
        : defaultPort
    const effectiveUpstreamPort = overriddenPort ?? parsedUrlPort

    const hostBracketed = cleanTargetHost.includes(":") ? `[${cleanTargetHost}]` : cleanTargetHost
    outgoingHeaders["host"] =
      parsedUrlPort === defaultPort ? hostBracketed : `${hostBracketed}:${parsedUrlPort}`
    if (
      outgoingBody.byteLength > 0 ||
      req.method === "POST" ||
      req.method === "PUT" ||
      req.method === "PATCH"
    ) {
      outgoingHeaders["content-length"] = String(outgoingBody.byteLength)
    }

    const pinnedLookup = (
      _hostname: string,
      lookupOpts: unknown,
      cb: (
        err: NodeJS.ErrnoException | null,
        address: string | Array<{ address: string; family: number }>,
        family?: number
      ) => void
    ): void => {
      const wantAll =
        typeof lookupOpts === "object" &&
        lookupOpts !== null &&
        (lookupOpts as { readonly all?: boolean }).all === true
      if (wantAll) {
        cb(null, [{ address: pinnedAddress, family: pinnedFamily }])
      } else {
        cb(null, pinnedAddress, pinnedFamily)
      }
    }

    const extraCa = options.upstreamCaCertPem
      ? Array.isArray(options.upstreamCaCertPem)
        ? [...tls.rootCertificates, ...options.upstreamCaCertPem]
        : [...tls.rootCertificates, options.upstreamCaCertPem]
      : undefined

    await runCallbackStepAsync((done) => {
      const isHttps = targetUrl.protocol === "https:"
      const requestFn = isHttps ? https.request : http.request
      const upstreamReq = requestFn(
        {
          protocol: targetUrl.protocol,
          hostname: cleanTargetHost,
          port: effectiveUpstreamPort,
          method: req.method ?? "GET",
          path: finalPathAndQuery,
          headers: outgoingHeaders,
          lookup: pinnedLookup as net.LookupFunction,
          agent: false,
          timeout: upstreamTimeoutMs,
          ...(isHttps
            ? {
                servername:
                  parseCanonicalIpv4Int(cleanTargetHost) === undefined &&
                  parseIpv6U16Groups(cleanTargetHost) === undefined
                    ? cleanTargetHost
                    : undefined,
                ...(extraCa ? { ca: extraCa } : {})
              }
            : {})
        },
        (upstreamRes) => {
          forwardedRequests += 1
          const respContentType =
            typeof upstreamRes.headers["content-type"] === "string"
              ? upstreamRes.headers["content-type"]
              : undefined
          const shouldScrubBody =
            rawSecretsForScrub.length > 0 && !isBinaryMediaContentType(respContentType)

          const headerMask =
            rawSecretsForScrub.length > 0
              ? createStreamingSecretMask(rawSecretsForScrub, {
                  includeBuiltinPatterns: false,
                  learnKeyValueTokens: false,
                  detectEncodedSecrets: true,
                  replacement: "[REDACTED]"
                })
              : undefined

          const scrubHeaderValue = (val: string): string => {
            if (!headerMask) return val
            headerMask.reset()
            const out = `${headerMask.push(val)}${headerMask.flush()}`
            redactedResponseCount += headerMask.getRedactedCount()
            return out
          }

          const clientHeaders: Record<string, string | Array<string>> = {
            "cache-control": "no-store"
          }
          for (const [k, v] of Object.entries(upstreamRes.headers)) {
            if (v === undefined) continue
            const lower = k.toLowerCase()
            if (HOP_BY_HOP_RESPONSE_HEADERS.has(lower)) continue
            if (shouldScrubBody && lower === "content-length") continue
            if (Array.isArray(v)) {
              clientHeaders[k] = v.map(scrubHeaderValue)
            } else {
              clientHeaders[k] = scrubHeaderValue(v)
            }
          }

          res.writeHead(upstreamRes.statusCode ?? 502, clientHeaders)

          if (!shouldScrubBody) {
            upstreamRes.on("data", (chunk: Buffer) => {
              if (!res.writableEnded) res.write(chunk)
            })
            upstreamRes.on("end", () => {
              if (!res.writableEnded) res.end()
              done()
            })
            upstreamRes.on("error", () => {
              res.destroy()
              done()
            })
            return
          }

          const bodyScrubber = createStreamingSecretMask(rawSecretsForScrub, {
            includeBuiltinPatterns: false,
            learnKeyValueTokens: false,
            detectEncodedSecrets: true,
            replacement: "[REDACTED]",
            flushAtWhitespace: true
          })

          upstreamRes.on("data", (chunk: Buffer) => {
            if (res.writableEnded) return
            const safeChunk = bodyScrubber.push(chunk)
            if (safeChunk.length > 0) {
              res.write(safeChunk)
            }
          })
          upstreamRes.on("end", () => {
            const tail = bodyScrubber.flush()
            redactedResponseCount += bodyScrubber.getRedactedCount()
            if (!res.writableEnded) {
              if (tail.length > 0) {
                res.write(tail)
              }
              res.end()
            }
            done()
          })
          upstreamRes.on("error", () => {
            res.destroy()
            done()
          })
        }
      )

      upstreamReq.on("timeout", () => {
        upstreamReq.destroy(new Error("Upstream request timed out"))
      })
      upstreamReq.on("error", (err) => {
        writeJsonError(
          res,
          502,
          "upstream_unreachable",
          `Upstream request failed: ${err.message}`
        )
        done()
      })

      if (outgoingBody.byteLength > 0) {
        upstreamReq.write(outgoingBody)
      }
      upstreamReq.end()
    })
  }

  const innerTunnelHttpServer = http.createServer((req, res) => {
    const meta = tunnelMetaByTlsSocket.get(req.socket)
    if (!meta) {
      writeJsonError(res, 403, "missing_tunnel_context", "Missing CONNECT tunnel metadata.")
      return
    }
    void forwardValidatedHttpRequest(req, res, meta)
  })
  innerTunnelHttpServer.on("clientError", (_err, sock) => {
    sock.destroy()
  })

  const handleConnect = async (
    req: http.IncomingMessage,
    clientSocket: net.Socket,
    head: Buffer
  ): Promise<void> => {
    openSockets.add(clientSocket)
    clientSocket.on("error", () => {
      clientSocket.destroy()
    })
    clientSocket.once("close", () => {
      openSockets.delete(clientSocket)
    })

    if (vault.isDisposed()) {
      totalRequests += 1
      writeRawConnectForbidden(clientSocket, "vault_disposed", "Session secret vault is disposed.")
      return
    }

    const parsedAuth = parseAuthorityHostPort(req.url ?? "", 443)
    if (!parsedAuth) {
      totalRequests += 1
      blockedHostRequests += 1
      writeRawConnectForbidden(clientSocket, "invalid_connect_authority", "Invalid CONNECT authority.")
      return
    }

    const cleanConnectHost = parsedAuth.host.replace(/\.$/, "")
    if (!isHostApproved(cleanConnectHost)) {
      totalRequests += 1
      blockedHostRequests += 1
      writeRawConnectForbidden(
        clientSocket,
        "forbidden_host",
        `CONNECT target '${cleanConnectHost}' is not in allowedHosts.`
      )
      return
    }

    const resolvedIp = await resolveAndPinSafeTargetIp(cleanConnectHost, {
      lookupImpl: options.lookupImpl,
      allowedPrivateIpsForTests: options.allowedPrivateIpsForTests
    })
    if (!resolvedIp.ok) {
      totalRequests += 1
      blockedSsrfRequests += 1
      writeRawConnectForbidden(clientSocket, "ssrf_blocked", resolvedIp.reason)
      return
    }

    if (clientSocket.destroyed || !clientSocket.writable) {
      return
    }

    connectTunnels += 1
    clientSocket.write("HTTP/1.1 200 Connection Established\r\nProxy-Agent: psionic-lasthop\r\n\r\n")
    if (head.byteLength > 0) {
      clientSocket.unshift(head)
    }

    let baseLeafCtx: tls.SecureContext
    try {
      baseLeafCtx = ephemeralCa.getLeafSecureContext(cleanConnectHost)
    } catch (err) {
      recordNonFatalError("lastHopCredentialProxy.getLeafSecureContext", err)
      clientSocket.destroy()
      return
    }

    const tlsSocket = new tls.TLSSocket(clientSocket, {
      isServer: true,
      secureContext: baseLeafCtx,
      ALPNProtocols: ["http/1.1"],
      SNICallback: (servername, cb) => {
        const cleanSni = servername.trim().toLowerCase().replace(/\.$/, "")
        if (cleanSni.length > 0 && cleanSni !== cleanConnectHost) {
          blockedSniRequests += 1
          cb(
            new Error(
              `TLS SNI '${cleanSni}' does not match CONNECT authority '${cleanConnectHost}'`
            )
          )
          return
        }
        if (cleanSni.length > 0 && !isHostApproved(cleanSni)) {
          blockedSniRequests += 1
          cb(new Error(`TLS SNI '${cleanSni}' is not in allowedHosts`))
          return
        }
        cb(null, baseLeafCtx)
      }
    })

    openSockets.add(tlsSocket)
    tlsSocket.once("close", () => {
      openSockets.delete(tlsSocket)
    })
    tlsSocket.on("error", () => {
      clientSocket.destroy()
    })

    tunnelMetaByTlsSocket.set(tlsSocket, {
      connectHost: cleanConnectHost,
      connectPort: parsedAuth.port,
      pinnedAddress: resolvedIp.pinnedAddress,
      family: resolvedIp.family
    })

    innerTunnelHttpServer.emit("connection", tlsSocket)
  }

  const tcpServer = http.createServer((req, res) => {
    req.socket?.setNoDelay(true)
    void forwardValidatedHttpRequest(req, res, undefined)
  })
  tcpServer.on("clientError", (_err, sock) => {
    sock.destroy()
  })
  tcpServer.on("connection", (sock) => {
    openSockets.add(sock)
    sock.on("error", () => {
      sock.destroy()
    })
    sock.once("close", () => {
      openSockets.delete(sock)
    })
  })
  tcpServer.on("connect", (req, sock, head) => {
    if (sock instanceof net.Socket) {
      void handleConnect(req, sock, head)
    } else {
      sock.destroy()
    }
  })

  await listenTcpLoopbackAsync(tcpServer)
  const port = (tcpServer.address() as net.AddressInfo).port
  const baseUrl = `http://127.0.0.1:${port}`

  let udsServer: http.Server | undefined
  if (boundUnixSocketPath) {
    udsServer = http.createServer((req, res) => {
      void forwardValidatedHttpRequest(req, res, undefined)
    })
    udsServer.on("clientError", (_err, sock) => {
      sock.destroy()
    })
    udsServer.on("connection", (sock) => {
      openSockets.add(sock)
      sock.on("error", () => {
        sock.destroy()
      })
      sock.once("close", () => {
        openSockets.delete(sock)
      })
    })
    udsServer.on("connect", (req, sock, head) => {
      if (sock instanceof net.Socket) {
        void handleConnect(req, sock, head)
      } else {
        sock.destroy()
      }
    })
    await listenUnixSocketAsync(udsServer, boundUnixSocketPath)
    try {
      await fsp.chmod(boundUnixSocketPath, 0o600)
    } catch (err) {
      recordNonFatalError("lastHopCredentialProxy.chmodUds", err)
    }
    if (requestedUnixSocketPath && path.resolve(requestedUnixSocketPath) !== boundUnixSocketPath) {
      try {
        await fsp.rm(requestedUnixSocketPath, { force: true })
        await fsp.symlink(boundUnixSocketPath, requestedUnixSocketPath)
      } catch (err) {
        recordNonFatalError("lastHopCredentialProxy.symlinkUds", err)
      }
    }
  }

  let closed = false
  const closeAsync = async (): Promise<void> => {
    if (closed) return
    closed = true
    ephemeralCa.dispose()

    for (const sock of [...openSockets]) {
      try {
        sock.destroy()
      } catch (err) {
        recordNonFatalError("lastHopCredentialProxy.destroySocket", err)
      }
    }
    openSockets.clear()

    tcpServer.closeAllConnections?.()
    await closeHttpServerAsync(tcpServer)

    if (udsServer) {
      udsServer.closeAllConnections?.()
      await closeHttpServerAsync(udsServer)
    }
    if (requestedUnixSocketPath) {
      try {
        await fsp.rm(requestedUnixSocketPath, { force: true })
      } catch (err) {
        recordNonFatalError("lastHopCredentialProxy.rmRequestedSock", err)
      }
    }
    if (boundUnixSocketPath) {
      try {
        await fsp.rm(boundUnixSocketPath, { force: true })
      } catch (err) {
        recordNonFatalError("lastHopCredentialProxy.rmBoundSock", err)
      }
    }
    if (fallbackShortSockDir) {
      try {
        await fsp.rm(fallbackShortSockDir, { recursive: true, force: true })
      } catch (err) {
        recordNonFatalError("lastHopCredentialProxy.rmShortSockDir", err)
      }
    }
    try {
      await fsp.chmod(caCertPath, 0o600)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code
      if (code !== "ENOENT") {
        recordNonFatalError("lastHopCredentialProxy.chmodCaCleanup", err)
      }
    }
    try {
      await fsp.rm(caCertPath, { force: true })
    } catch (err) {
      recordNonFatalError("lastHopCredentialProxy.rmCaCleanup", err)
    }
  }

  const closeEffect: Effect.Effect<void> = Effect.promise(() => closeAsync())

  const buildChildEnv = (
    baseEnv?: Readonly<Record<string, string | undefined>>
  ): Record<string, string> => {
    const out: Record<string, string> = {}
    if (baseEnv) {
      for (const [k, v] of Object.entries(baseEnv)) {
        if (typeof v === "string") {
          out[k] = v
        }
      }
    }
    for (const [secretName, placeholder] of Object.entries(vault.buildPlaceholderEnv())) {
      out[secretName] = placeholder
    }
    out["HTTP_PROXY"] = baseUrl
    out["HTTPS_PROXY"] = baseUrl
    out["http_proxy"] = baseUrl
    out["https_proxy"] = baseUrl
    out["NO_PROXY"] = "127.0.0.1,localhost,::1"
    out["no_proxy"] = "127.0.0.1,localhost,::1"
    out["CURL_CA_BUNDLE"] = caCertPath
    out["SSL_CERT_FILE"] = caCertPath
    out["NODE_EXTRA_CA_CERTS"] = caCertPath
    out["GIT_SSL_CAINFO"] = caCertPath
    out["REQUESTS_CA_BUNDLE"] = caCertPath
    if (requestedUnixSocketPath) {
      out["OA_LASTHOP_UNIX_SOCKET"] = requestedUnixSocketPath
    }
    return out
  }

  return {
    port,
    baseUrl,
    caCertPath,
    caCertPem: ephemeralCa.caCertPem,
    ...(requestedUnixSocketPath ? { unixSocketPath: requestedUnixSocketPath } : {}),
    ...(boundUnixSocketPath ? { boundUnixSocketPath } : {}),
    vault,
    buildChildEnv,
    getMetrics: () => ({
      totalRequests,
      forwardedRequests,
      gatewayRequests,
      connectTunnels,
      blockedHostRequests,
      blockedSniRequests,
      blockedSsrfRequests,
      blockedSecretBoundaryRequests,
      redactedResponseCount
    }),
    closeEffect,
    close: closeAsync
  }
}

export const makeLastHopCredentialProxyEffect = (
  options: LastHopCredentialProxyOptions
): Effect.Effect<LastHopCredentialProxyHandle, LastHopCredentialProxyError, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: () => acquireLastHopCredentialProxyAsync(options),
      catch: (err) =>
        new LastHopCredentialProxyError({
          code: "startup_failed",
          message: err instanceof Error ? err.message : String(err)
        })
    }),
    (handle) => handle.closeEffect
  )

export const makeLastHopCredentialProxyLayer = (
  options: LastHopCredentialProxyOptions
): Layer.Layer<LastHopCredentialProxy, LastHopCredentialProxyError> =>
  Layer.effect(LastHopCredentialProxy, makeLastHopCredentialProxyEffect(options))

export const startLastHopCredentialProxy = (
  options: LastHopCredentialProxyOptions
): Promise<LastHopCredentialProxyHandle> => acquireLastHopCredentialProxyAsync(options)
