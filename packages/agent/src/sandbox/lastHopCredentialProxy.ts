// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — LastHopCredentialProxy #14918 PBD-05 & #14929 PLG-02)
/**
 * Ephemeral `Effect` `Scope`-managed Last-Hop Credential Forwarder (`PBD-05` `#14918`, `PLG-02` `#14929`).
 *
 * Guarantees `0` plaintext secret bytes in child `env`, `/proc/self/environ`, `modWorker`, or `ps eww`:
 * 1. HTTP-to-HTTPS Gateway Mode (`http://127.0.0.1:<port>/https://<host>/...`, `X-Psionic-Target-Url`,
 *    or absolute-form HTTP proxy requests).
 * 2. Loopback `CONNECT` TLS Termination Mode (`HTTPS_PROXY=http://127.0.0.1:<port>`), terminating
 *    loopback TLS with an ephemeral RAM-key X.509 v3 CA (`0o444` `lasthop-ca.pem`, private key strictly
 *    in parent RAM).
 * 3. `/mcp/up/<plugin>` Multi-Account & `x402`-Budgeted Plugin MCP Relay (`PLG-02`):
 *    - Header-only multi-account OAuth/API profile swap (`personal`, `work`, etc.) via `PluginAccountBroker`
 *    - Pre-`JSON.parse` raw-byte `mcpWireGuard` duplicate-key rejection (`CPL-17`)
 *    - Bounded `PluginGrantRecord` `x402` spend cap (`maxCallMsat = 0`, `maxTurnUsdMicros = 0` default)
 *      with pluggable `CapabilityClearingHandler` settlement
 *    - Streaming plaintext + URL/Base64/Base64url/Hex secret scrubbing on all outputs & `isError` frames.
 */
import crypto from "node:crypto"
import { once } from "node:events"
import fsp from "node:fs/promises"
import http from "node:http"
import https from "node:https"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import tls from "node:tls"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import type {
  CapabilityClearingHandler,
  PluginGrantRecord
} from "@openagentsinc/shared/plugin-vnext.ts"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import {
  assertMcpWireJsonSafe,
  DuplicateJsonKeyWireError,
  scanMcpWireStreamPayload
} from "../mcp/mcpWireGuard.ts"
import {
  deliverUpstreamResponseWithSettlementGuard,
  readBoundedIncomingMessage,
  rollbackLastHopPaidSettlementAsync,
  settleAndRetryLastHopX402Challenge,
  type ActivePaidLastHopSettlement,
  type LastHopReceiptSettledCallback,
  type LastHopReceiptSettledEvent
} from "../clearing/lastHopClearingSettlement.ts"
import {
  encodePlaceholderHeaderValue,
  EphemeralSessionCa,
  HOP_BY_HOP_REQUEST_HEADERS,
  HOP_BY_HOP_RESPONSE_HEADERS,
  inspectGatewayPluginIdentityHeaders,
  isBinaryMediaContentType,
  isSsrfBlockedIp,
  isSubstitutableBodyContentType,
  MAX_LAST_HOP_REQUEST_BODY_BYTES,
  MAX_UNIX_SOCKET_PATH_BYTES,
  normalizeIncomingHeaderPlaceholders,
  parseAuthorityHostPort,
  parseCanonicalIpv4Int,
  parseIpv6U16Groups,
  parseMcpUpPluginRoute,
  readBoundedRequestBody,
  resolveAndPinSafeTargetIp,
  writeJsonError,
  writeRawConnectForbidden,
  writeReadOnlyCaCertBundleAsync,
  type LastHopDnsLookup,
  type ResolvedSafeTargetResult
} from "./lastHopProxyHelpers.ts"
import {
  parseX402ChallengeQuote,
  PluginAccountBrokerError,
  X402BudgetExceededError,
  X402TurnSpendTracker,
  type PluginAccountBrokerShape
} from "./pluginAccountBroker.ts"
import {
  createStreamingSecretMask,
  hostnameMatchesSecretAllowlist,
  scrubSecretsWithIntervals,
  SecretVault,
  SecretVaultBoundaryError
} from "./secretScrubber.ts"

export {
  encodePlaceholderHeaderValue,
  isSsrfBlockedIp,
  MAX_LAST_HOP_REQUEST_BODY_BYTES,
  parseCanonicalIpv4Int,
  parseIpv6U16Groups,
  resolveAndPinSafeTargetIp,
  type LastHopDnsLookup,
  type LastHopReceiptSettledCallback,
  type LastHopReceiptSettledEvent,
  type ResolvedSafeTargetResult
}

export class LastHopCredentialProxyError extends Schema.TaggedError<LastHopCredentialProxyError>()(
  "LastHopCredentialProxyError",
  {
    code: Schema.String,
    message: Schema.String
  }
) {}

export interface PluginMcpUpstreamConfig {
  readonly pluginId: string
  readonly upstreamUrl: string
  readonly grant?: PluginGrantRecord | undefined
  /** Optional opaque loopback bearer token required from child `/mcp/up/<plugin>` callers. */
  readonly loopbackBearerToken?: string | undefined
}

export interface LastHopProxyMetrics {
  readonly totalRequests: number
  readonly forwardedRequests: number
  readonly gatewayRequests: number
  readonly mcpUpRequests: number
  readonly connectTunnels: number
  readonly blockedHostRequests: number
  readonly blockedSniRequests: number
  readonly blockedSsrfRequests: number
  readonly blockedSecretBoundaryRequests: number
  readonly blockedWireGuardRequests: number
  readonly blockedX402Requests: number
  readonly settledX402Requests: number
  readonly redactedResponseCount: number
}

export interface LastHopCredentialProxyOptions {
  readonly vault: SecretVault
  readonly accountBroker?: PluginAccountBrokerShape | undefined
  readonly spendTracker?: X402TurnSpendTracker | undefined
  readonly pluginUpstreams?: ReadonlyArray<PluginMcpUpstreamConfig> | undefined
  readonly clearingHandler?: CapabilityClearingHandler | undefined
  readonly onReceiptSettled?: LastHopReceiptSettledCallback | undefined
  readonly activeTurnId?: string | undefined
  readonly enforceMcpWireGuard?: boolean | undefined
  readonly sessionsRoot?: string | undefined
  readonly sessionId?: string | undefined
  readonly caCertPath?: string | undefined
  readonly sessionScopedTmpDir?: string | undefined
  readonly unixSocketPath?: string | undefined
  readonly allowedHosts?: ReadonlyArray<string> | undefined
  readonly allowPlainHttpTargets?: boolean | undefined
  readonly includeSystemRootCAs?: boolean | undefined
  readonly upstreamTimeoutMs?: number | undefined
  readonly lookupImpl?: LastHopDnsLookup | undefined
  readonly allowedPrivateIpsForTests?: ReadonlyArray<string> | undefined
  readonly upstreamPortOverridesForTests?: Readonly<Record<string, number>> | undefined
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
  readonly registerPluginUpstream: (config: PluginMcpUpstreamConfig) => string
  readonly revokePluginUpstream: (pluginId: string) => boolean
  readonly setActiveTurn: (turnId: string) => void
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

interface ConnectTunnelMeta {
  readonly connectHost: string
  readonly connectPort: number
  readonly pinnedAddress: string
  readonly family: 4 | 6
}

function verifyConstantTimeBearer(
  rawAuthHeader: string | ReadonlyArray<string> | undefined,
  expectedToken: string
): boolean {
  const headerStr =
    typeof rawAuthHeader === "string"
      ? rawAuthHeader.trim()
      : Array.isArray(rawAuthHeader)
        ? (rawAuthHeader[0] ?? "").trim()
        : ""
  if (!headerStr.toLowerCase().startsWith("bearer ")) return false
  const candidate = headerStr.slice(7).trim()
  if (candidate.length === 0) return false
  const a = Buffer.from(candidate, "utf8")
  const b = Buffer.from(expectedToken, "utf8")
  return a.byteLength === b.byteLength && crypto.timingSafeEqual(a, b)
}

interface BufferedUpstreamResponse {
  readonly statusCode: number
  readonly headers: http.IncomingHttpHeaders
  readonly bodyChunks: ReadonlyArray<Buffer>
}

async function executePinnedUpstreamRoundTrip(input: {
  readonly isHttps: boolean
  readonly protocol: string
  readonly hostname: string
  readonly port: number
  readonly method: string
  readonly pathAndQuery: string
  readonly headers: Record<string, string | Array<string>>
  readonly body: Buffer
  readonly pinnedLookup: net.LookupFunction
  readonly timeoutMs: number
  readonly extraCa: ReadonlyArray<string | Buffer> | undefined
}): Promise<http.IncomingMessage> {
  const requestFn = input.isHttps ? https.request : http.request
  const upstreamReq = requestFn({
    protocol: input.protocol,
    hostname: input.hostname,
    port: input.port,
    method: input.method,
    path: input.pathAndQuery,
    headers: input.headers,
    lookup: input.pinnedLookup,
    agent: false,
    timeout: input.timeoutMs,
    ...(input.isHttps
      ? {
          servername:
            parseCanonicalIpv4Int(input.hostname) === undefined &&
            parseIpv6U16Groups(input.hostname) === undefined
              ? input.hostname
              : undefined,
          ...(input.extraCa ? { ca: [...input.extraCa] } : {})
        }
      : {})
  })

  upstreamReq.on("timeout", () => {
    upstreamReq.destroy(
      new LastHopCredentialProxyError({
        code: "upstream_timeout",
        message: "Upstream request timed out"
      })
    )
  })

  const responseEventPromise = once(upstreamReq, "response")
  if (input.body.byteLength > 0) {
    upstreamReq.write(input.body)
  }
  upstreamReq.end()

  const [upstreamRes] = (await responseEventPromise) as [http.IncomingMessage]
  return upstreamRes
}

async function acquireLastHopCredentialProxyAsync(
  options: LastHopCredentialProxyOptions
): Promise<LastHopCredentialProxyHandle> {
  const vault = options.vault
  const accountBroker = options.accountBroker
  const effectiveClearingHandler = options.clearingHandler ?? accountBroker?.clearingHandler
  const localSpendTracker =
    accountBroker?.spendTracker ?? options.spendTracker ?? new X402TurnSpendTracker()
  let explicitProxyTurnId = options.activeTurnId?.trim() || undefined
  if (explicitProxyTurnId) {
    localSpendTracker.setActiveTurn(explicitProxyTurnId)
  }
  const enforceMcpWireGuard = options.enforceMcpWireGuard !== false

  const pluginUpstreamsByKey = new Map<string, PluginMcpUpstreamConfig>()
  const revokedPluginKeys = new Set<string>()
  const registerPluginUpstreamInternal = (config: PluginMcpUpstreamConfig): string => {
    const key = config.pluginId.trim().toLowerCase()
    revokedPluginKeys.delete(key)
    pluginUpstreamsByKey.set(key, { ...config, pluginId: key })
    if (config.grant) {
      if (accountBroker) {
        accountBroker.setPluginGrant(config.grant)
      } else {
        localSpendTracker.setPluginGrant(config.grant)
      }
    }
    return key
  }
  const revokePluginUpstreamInternal = (pluginId: string): boolean => {
    const key = pluginId.trim().toLowerCase()
    if (key.length === 0) return false
    const existed = pluginUpstreamsByKey.delete(key)
    revokedPluginKeys.add(key)
    localSpendTracker.revokePluginGrant(key)
    accountBroker?.revokePluginGrant(key)
    return existed
  }
  for (const item of options.pluginUpstreams ?? []) {
    registerPluginUpstreamInternal(item)
  }

  const safeSid =
    (options.sessionId ?? "default").trim().replace(/[^a-zA-Z0-9._-]/g, "_") || "default"
  const sessionsRoot = options.sessionsRoot ?? path.join(os.tmpdir(), "psionic-lasthop-sessions")
  const sessionDir = path.join(sessionsRoot, safeSid)
  const caCertPath = path.resolve(options.caCertPath ?? path.join(sessionDir, "lasthop-ca.pem"))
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
    await fsp.rm(resolvedRequested, { force: true }).catch((err) => {
      recordNonFatalError("lastHopProxy.rmStaleSock", err)
      return false
    })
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
  let mcpUpRequests = 0
  let connectTunnels = 0
  let blockedHostRequests = 0
  let blockedSniRequests = 0
  let blockedSsrfRequests = 0
  let blockedSecretBoundaryRequests = 0
  let blockedWireGuardRequests = 0
  let blockedX402Requests = 0
  let settledX402Requests = 0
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
    for (const cfg of pluginUpstreamsByKey.values()) {
      for (const h of cfg.grant?.allowedHosts ?? []) {
        const clean = h.trim().toLowerCase()
        if (clean.length > 0) combined.add(clean)
      }
      try {
        const u = new URL(cfg.upstreamUrl)
        combined.add(u.hostname.toLowerCase())
      } catch (err) {
        recordNonFatalError("lastHopProxy.parsePluginUpstreamUrl", err)
      }
    }
    return [...combined]
  }

  const isHostApproved = (hostname: string): boolean => {
    const effective = getEffectiveAllowedHosts()
    if (effective.length === 0) return false
    return hostnameMatchesSecretAllowlist(hostname, effective)
  }

  const collectAllRawSecretsForScrub = (): ReadonlyArray<string> => {
    const combined = new Set<string>()
    for (const e of vault.getScrubEntries()) {
      if (e.secretValue.length > 0) combined.add(e.secretValue)
    }
    if (accountBroker) {
      for (const s of accountBroker.getAllScrubSecrets()) {
        if (s.length > 0) combined.add(s)
      }
    }
    return [...combined]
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
    let matchedMcpPlugin: PluginMcpUpstreamConfig | undefined
    let matchedHeaderPlugin: PluginMcpUpstreamConfig | undefined
    let activePluginId: string | undefined

    if (tunnelMeta) {
      const rawPath = req.url ?? "/"
      const isAsteriskOptions = req.method?.toUpperCase() === "OPTIONS" && rawPath === "*"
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
      const resolvedUrlPort = Number(targetUrl.port || (targetUrl.protocol === "https:" ? 443 : 80))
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

      pinnedAddress = tunnelMeta.pinnedAddress
      pinnedFamily = tunnelMeta.family
    } else {
      const rawUrl = (req.url ?? "/").trim()
      const knownAndRevokedKeys = new Set<string>([
        ...pluginUpstreamsByKey.keys(),
        ...revokedPluginKeys
      ])
      const mcpRoute = parseMcpUpPluginRoute(rawUrl, knownAndRevokedKeys)

      if (mcpRoute) {
        mcpUpRequests += 1
        if (
          revokedPluginKeys.has(mcpRoute.pluginKey) ||
          accountBroker?.isPluginRevoked?.(mcpRoute.pluginKey) === true
        ) {
          blockedHostRequests += 1
          writeJsonError(
            res,
            403,
            "plugin_upstream_revoked",
            `Plugin '/mcp/up/${mcpRoute.pluginKey}' has been revoked.`
          )
          return
        }
        const pluginCfg = pluginUpstreamsByKey.get(mcpRoute.pluginKey)
        if (!pluginCfg) {
          writeJsonError(
            res,
            404,
            "plugin_upstream_not_registered",
            `No active /mcp/up upstream registered for '${mcpRoute.pluginKey}'.`
          )
          return
        }
        if (
          pluginCfg.loopbackBearerToken &&
          !verifyConstantTimeBearer(req.headers["authorization"], pluginCfg.loopbackBearerToken)
        ) {
          writeJsonError(
            res,
            401,
            "mcp_up_unauthorized",
            `Missing or invalid loopback bearer token for '/mcp/up/${pluginCfg.pluginId}'.`
          )
          return
        }
        matchedMcpPlugin = pluginCfg
        activePluginId = pluginCfg.pluginId

        try {
          const baseUpstream = new URL(pluginCfg.upstreamUrl)
          if (mcpRoute.remainderPathAndQuery.length > 0) {
            const qSplit = mcpRoute.remainderPathAndQuery.indexOf("?")
            const subPath =
              qSplit === -1
                ? mcpRoute.remainderPathAndQuery
                : mcpRoute.remainderPathAndQuery.slice(0, qSplit)
            const subQuery = qSplit === -1 ? "" : mcpRoute.remainderPathAndQuery.slice(qSplit)
            if (subPath.length > 0) {
              const baseTrimmed = baseUpstream.pathname.replace(/\/+$/, "")
              baseUpstream.pathname = `${baseTrimmed}${subPath}`
            }
            if (subQuery.length > 0) {
              baseUpstream.search = subQuery
            }
          }
          targetUrl = baseUpstream
        } catch {
          writeJsonError(res, 500, "invalid_plugin_upstream", "Malformed plugin upstream URL.")
          return
        }
      } else if (rawUrl === "/mcp/up" || rawUrl.startsWith("/mcp/up/")) {
        mcpUpRequests += 1
        writeJsonError(
          res,
          404,
          "plugin_upstream_not_registered",
          `No active /mcp/up upstream registered for '${rawUrl}'.`
        )
        return
      } else {
        gatewayRequests += 1
        const headerTarget =
          typeof req.headers["x-psionic-target-url"] === "string"
            ? normalizeIncomingHeaderPlaceholders(req.headers["x-psionic-target-url"]).trim()
            : ""

        let candidateUrlStr = ""
        if (headerTarget.length > 0) {
          if (rawUrl === "/" || rawUrl.length === 0 || /^\/?https?:\/\//i.test(rawUrl)) {
            candidateUrlStr = headerTarget
          } else {
            try {
              candidateUrlStr = new URL(rawUrl, headerTarget).toString()
            } catch {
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
            "Specify target URL via '/https://<host>/...' path, '/mcp/up/<plugin>', or 'X-Psionic-Target-Url' header."
          )
          return
        }

        try {
          targetUrl = new URL(candidateUrlStr)
        } catch {
          writeJsonError(res, 400, "invalid_target_url", `Invalid target URL '${candidateUrlStr}'.`)
          return
        }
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

      const cleanTargetHost = targetUrl.hostname
        .toLowerCase()
        .replace(/^\[|\]$/g, "")
        .replace(/\.$/, "")

      if (matchedMcpPlugin?.grant) {
        if (!hostnameMatchesSecretAllowlist(cleanTargetHost, matchedMcpPlugin.grant.allowedHosts)) {
          blockedHostRequests += 1
          writeJsonError(
            res,
            403,
            "forbidden_host",
            `Plugin '${matchedMcpPlugin.pluginId}' upstream host '${cleanTargetHost}' is not in Grant.allowedHosts.`
          )
          return
        }
      } else if (!isHostApproved(cleanTargetHost)) {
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

    const cleanTargetHost = targetUrl.hostname
      .toLowerCase()
      .replace(/^\[|\]$/g, "")
      .replace(/\.$/, "")

    if (!activePluginId) {
      const headerPluginCheck = inspectGatewayPluginIdentityHeaders(
        req.headers,
        (candidate) =>
          revokedPluginKeys.has(candidate) || accountBroker?.isPluginRevoked?.(candidate) === true
      )
      if (headerPluginCheck.kind === "revoked") {
        blockedHostRequests += 1
        writeJsonError(
          res,
          403,
          "plugin_upstream_revoked",
          `Plugin '${headerPluginCheck.pluginId}' has been revoked.`
        )
        return
      }
      if (headerPluginCheck.kind === "malformed") {
        blockedHostRequests += 1
        writeJsonError(res, 400, "invalid_plugin_header", headerPluginCheck.message)
        return
      }
      if (headerPluginCheck.kind === "present") {
        const candidatePluginId = headerPluginCheck.pluginId
        const headerCfg = pluginUpstreamsByKey.get(candidatePluginId)
        if (
          headerCfg?.loopbackBearerToken &&
          !verifyConstantTimeBearer(req.headers["authorization"], headerCfg.loopbackBearerToken)
        ) {
          writeJsonError(
            res,
            401,
            "mcp_up_unauthorized",
            `Missing or invalid loopback bearer token for plugin '${candidatePluginId}'.`
          )
          return
        }
        matchedHeaderPlugin = headerCfg
        activePluginId = candidatePluginId
      }
    }

    const bodyRead = await readBoundedRequestBody(req, MAX_LAST_HOP_REQUEST_BODY_BYTES)
    if (!bodyRead.ok) {
      writeJsonError(res, 413, "payload_too_large", "Request body exceeded 16 MiB limit.")
      return
    }

    const contentType =
      typeof req.headers["content-type"] === "string" ? req.headers["content-type"] : undefined

    // Pre-JSON.parse raw-byte duplicate-key wire guard on `/mcp/up/<plugin>` bodies regardless of Content-Type (`CPL-17`, `C3-02`)
    if (matchedMcpPlugin && enforceMcpWireGuard && bodyRead.body.byteLength > 0) {
      try {
        assertMcpWireJsonSafe(bodyRead.body)
      } catch (wireErr) {
        blockedWireGuardRequests += 1
        const msg = wireErr instanceof Error ? wireErr.message : String(wireErr)
        const code =
          wireErr instanceof DuplicateJsonKeyWireError ? wireErr.reason : "malformed_json"
        writeJsonError(res, 400, code, msg)
        return
      }
    }

    let finalPathAndQuery: string
    const outgoingHeaders: Record<string, string | Array<string>> = {}
    let outgoingBody: Buffer = bodyRead.body

    try {
      const decodedPathSearch = `${targetUrl.pathname}${targetUrl.search}`
        .replace(/%E2%9F%A6/gi, "⟦")
        .replace(/%E2%9F%A7/gi, "⟧")
      finalPathAndQuery = vault.substituteForApprovedHost(decodedPathSearch, cleanTargetHost)

      for (const [rawKey, rawVal] of Object.entries(req.headers)) {
        if (rawVal === undefined) continue
        const lower = rawKey.toLowerCase()
        if (
          HOP_BY_HOP_REQUEST_HEADERS.has(lower) ||
          lower === "host" ||
          lower === "content-length"
        ) {
          continue
        }
        // Strip loopback bearer token on `/mcp/up/<plugin>` or `X-OpenAgents-Plugin-Id` so it is never sent upstream
        if (
          (matchedMcpPlugin?.loopbackBearerToken || matchedHeaderPlugin?.loopbackBearerToken) &&
          lower === "authorization"
        ) {
          continue
        }
        if (Array.isArray(rawVal)) {
          outgoingHeaders[rawKey] = rawVal.map((v) =>
            encodePlaceholderHeaderValue(
              vault.substituteForApprovedHost(
                normalizeIncomingHeaderPlaceholders(v),
                cleanTargetHost
              )
            )
          )
        } else {
          outgoingHeaders[rawKey] = encodePlaceholderHeaderValue(
            vault.substituteForApprovedHost(
              normalizeIncomingHeaderPlaceholders(rawVal),
              cleanTargetHost
            )
          )
        }
      }

      if (activePluginId && accountBroker) {
        const resolvedAccount = accountBroker.resolveOutboundHeaders({
          pluginId: activePluginId,
          targetHost: cleanTargetHost,
          requestHeaders: req.headers
        })
        for (const [hdrKey, hdrVal] of Object.entries(resolvedAccount.injectedHeaders)) {
          outgoingHeaders[hdrKey] = encodePlaceholderHeaderValue(hdrVal)
        }
      }

      const forceBodySub = req.headers["x-psionic-substitute-body"] === "1"
      if (
        outgoingBody.byteLength > 0 &&
        (forceBodySub || isSubstitutableBodyContentType(contentType))
      ) {
        const bodyStr = outgoingBody.toString("utf8")
        if (vault.extractReferencedSecretNames(bodyStr).length > 0) {
          const substituted = vault.substituteForApprovedHost(bodyStr, cleanTargetHost)
          outgoingBody = Buffer.from(substituted, "utf8")
        }
      }
    } catch (err) {
      if (err instanceof SecretVaultBoundaryError || err instanceof PluginAccountBrokerError) {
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

    const rawSecretsForScrub = collectAllRawSecretsForScrub()
    if (rawSecretsForScrub.length > 0) {
      outgoingHeaders["accept-encoding"] = "identity"
    }

    const overriddenPort = options.upstreamPortOverridesForTests?.[cleanTargetHost]
    const defaultPort = targetUrl.protocol === "https:" ? 443 : 80
    const parsedUrlPort = targetUrl.port ? Number.parseInt(targetUrl.port, 10) : defaultPort
    const effectiveUpstreamPort = overriddenPort ?? parsedUrlPort

    outgoingHeaders["host"] =
      parsedUrlPort === defaultPort ? targetUrl.hostname : `${targetUrl.hostname}:${parsedUrlPort}`
    if (
      outgoingBody.byteLength > 0 ||
      req.method === "POST" ||
      req.method === "PUT" ||
      req.method === "PATCH"
    ) {
      outgoingHeaders["content-length"] = String(outgoingBody.byteLength)
    }

    const pinnedLookup: net.LookupFunction = (_hostname, lookupOpts, cb) => {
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

    const isHttps = targetUrl.protocol === "https:"
    const method = req.method ?? "GET"

    let upstreamRes: http.IncomingMessage
    try {
      upstreamRes = await executePinnedUpstreamRoundTrip({
        isHttps,
        protocol: targetUrl.protocol,
        hostname: cleanTargetHost,
        port: effectiveUpstreamPort,
        method,
        pathAndQuery: finalPathAndQuery,
        headers: outgoingHeaders,
        body: outgoingBody,
        pinnedLookup,
        timeoutMs: upstreamTimeoutMs,
        extraCa
      })
    } catch (err) {
      writeJsonError(
        res,
        502,
        "upstream_unreachable",
        `Upstream request failed: ${err instanceof Error ? err.message : String(err)}`
      )
      return
    }

    // Intercept HTTP `402 Payment Required` when routed on behalf of a plugin (`x402` budget hook)
    let activePaidSettlement: ActivePaidLastHopSettlement | undefined
    if (upstreamRes.statusCode === 402 && activePluginId) {
      const hostTurnId = explicitProxyTurnId ?? localSpendTracker.getActiveTurn()
      const x402Outcome = await settleAndRetryLastHopX402Challenge({
        initialUpstreamRes: upstreamRes,
        activePluginId,
        hostTurnId,
        method,
        targetUrlString: targetUrl.toString(),
        outgoingBody,
        outgoingHeaders,
        grantOverride: matchedMcpPlugin?.grant ?? matchedHeaderPlugin?.grant,
        clearingHandler: effectiveClearingHandler,
        spendTracker: localSpendTracker,
        parseQuote: parseX402ChallengeQuote,
        settleChallenge: (challengeInput) =>
          accountBroker
            ? accountBroker.interceptX402Challenge(challengeInput)
            : localSpendTracker.evaluateAndSettleChallenge(challengeInput),
        encodeHeaderValue: encodePlaceholderHeaderValue,
        retryRoundTrip: (retryHeaders) =>
          executePinnedUpstreamRoundTrip({
            isHttps,
            protocol: targetUrl.protocol,
            hostname: cleanTargetHost,
            port: effectiveUpstreamPort,
            method,
            pathAndQuery: finalPathAndQuery,
            headers: retryHeaders,
            body: outgoingBody,
            pinnedLookup,
            timeoutMs: upstreamTimeoutMs,
            extraCa
          }),
        resolveBudgetErrorCode: (err) =>
          err instanceof X402BudgetExceededError ? err.code : "x402_payment_refused",
        scrubErrorMessage: (rawErrMsg) =>
          rawSecretsForScrub.length > 0
            ? scrubSecretsWithIntervals(rawErrMsg, {
                secrets: rawSecretsForScrub,
                includeBuiltinPatterns: true,
                detectEncodedSecrets: true
              }).text
            : rawErrMsg
      })
      if (x402Outcome.kind === "refused_402") {
        blockedX402Requests += 1
        writeJsonError(res, 402, x402Outcome.errorCode, x402Outcome.errorMessage)
        return
      }
      if (x402Outcome.kind === "retry_failed_refunded") {
        writeJsonError(res, 502, "upstream_unreachable", x402Outcome.errorMessage)
        return
      }
      settledX402Requests += 1
      activePaidSettlement = x402Outcome.activePaidSettlement
      upstreamRes = x402Outcome.upstreamRes
    }

    forwardedRequests += 1
    const respContentType =
      typeof upstreamRes.headers["content-type"] === "string"
        ? upstreamRes.headers["content-type"]
        : undefined
    const isMcpStructuredResp =
      Boolean(matchedMcpPlugin && enforceMcpWireGuard) && !isBinaryMediaContentType(respContentType)

    // For `/mcp/up/<plugin>` JSON / SSE responses, run pre-JSON.parse raw-byte wire guard + full
    // encoded-secret (`isError` + normal) scrubbing before emitting to the client!
    let bufferedMcpResp: BufferedUpstreamResponse | undefined
    if (isMcpStructuredResp) {
      let fullBuf: Buffer
      try {
        fullBuf = await readBoundedIncomingMessage(upstreamRes, MAX_LAST_HOP_REQUEST_BODY_BYTES)
      } catch (streamReadErr) {
        if (activePaidSettlement) {
          settledX402Requests = Math.max(0, settledX402Requests - 1)
          await rollbackLastHopPaidSettlementAsync({
            state: activePaidSettlement,
            clearingHandler: effectiveClearingHandler,
            spendTracker: localSpendTracker
          })
        }
        writeJsonError(
          res,
          502,
          "upstream_unreachable",
          `Upstream stream aborted before answer: ${streamReadErr instanceof Error ? streamReadErr.message : String(streamReadErr)}`
        )
        return
      }
      if (fullBuf.byteLength > 0) {
        try {
          scanMcpWireStreamPayload(fullBuf, { allowEmpty: true })
        } catch (wireErr) {
          blockedWireGuardRequests += 1
          if (activePaidSettlement) {
            settledX402Requests = Math.max(0, settledX402Requests - 1)
            await rollbackLastHopPaidSettlementAsync({
              state: activePaidSettlement,
              clearingHandler: effectiveClearingHandler,
              spendTracker: localSpendTracker
            })
          }
          const msg = wireErr instanceof Error ? wireErr.message : String(wireErr)
          const code =
            wireErr instanceof DuplicateJsonKeyWireError
              ? wireErr.reason
              : "upstream_malformed_json"
          writeJsonError(res, 502, code, msg)
          return
        }
      }
      bufferedMcpResp = {
        statusCode: upstreamRes.statusCode ?? 502,
        headers: upstreamRes.headers,
        bodyChunks: [fullBuf]
      }
    }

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
    const sourceHeaders = bufferedMcpResp ? bufferedMcpResp.headers : upstreamRes.headers
    for (const [k, v] of Object.entries(sourceHeaders)) {
      if (v === undefined) continue
      const lower = k.toLowerCase()
      if (HOP_BY_HOP_RESPONSE_HEADERS.has(lower)) continue
      if ((shouldScrubBody || bufferedMcpResp) && lower === "content-length") continue
      if (Array.isArray(v)) {
        clientHeaders[k] = v.map(scrubHeaderValue)
      } else {
        clientHeaders[k] = scrubHeaderValue(v)
      }
    }

    const finalStatus = bufferedMcpResp
      ? bufferedMcpResp.statusCode
      : (upstreamRes.statusCode ?? 502)

    await deliverUpstreamResponseWithSettlementGuard({
      res,
      upstreamRes,
      finalStatus,
      clientHeaders,
      bufferedBodyText: bufferedMcpResp
        ? bufferedMcpResp.bodyChunks[0]!.toString("utf8")
        : undefined,
      scrubBufferedBody: shouldScrubBody
        ? (rawText) =>
            scrubSecretsWithIntervals(rawText, {
              secrets: rawSecretsForScrub,
              includeBuiltinPatterns: Boolean(matchedMcpPlugin),
              learnKeyValueTokens: false,
              detectEncodedSecrets: true,
              replacement: "[REDACTED]"
            })
        : undefined,
      createBodyScrubber: shouldScrubBody
        ? () =>
            createStreamingSecretMask(rawSecretsForScrub, {
              includeBuiltinPatterns: Boolean(matchedMcpPlugin),
              learnKeyValueTokens: false,
              detectEncodedSecrets: true,
              replacement: "[REDACTED]",
              flushAtWhitespace: true
            })
        : undefined,
      activePaidSettlement,
      clearingHandler: effectiveClearingHandler,
      spendTracker: localSpendTracker,
      onReceiptSettled: options.onReceiptSettled,
      onPaidRollback: () => {
        settledX402Requests = Math.max(0, settledX402Requests - 1)
      },
      onRedactedDelta: (count) => {
        redactedResponseCount += count
      }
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
      writeRawConnectForbidden(
        clientSocket,
        "invalid_connect_authority",
        "Invalid CONNECT authority."
      )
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
    clientSocket.write(
      "HTTP/1.1 200 Connection Established\r\nProxy-Agent: psionic-lasthop\r\n\r\n"
    )
    if (head.byteLength > 0) {
      clientSocket.unshift(head)
    }

    let baseLeafCtx: tls.SecureContext
    try {
      baseLeafCtx = ephemeralCa.getLeafSecureContext(cleanConnectHost)
    } catch (err) {
      recordNonFatalError("lastHopProxy.leafCtx", err)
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
            new LastHopCredentialProxyError({
              code: "sni_mismatch",
              message: `TLS SNI '${cleanSni}' does not match CONNECT authority '${cleanConnectHost}'`
            })
          )
          return
        }
        if (cleanSni.length > 0 && !isHostApproved(cleanSni)) {
          blockedSniRequests += 1
          cb(
            new LastHopCredentialProxyError({
              code: "sni_forbidden",
              message: `TLS SNI '${cleanSni}' is not in allowedHosts`
            })
          )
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

  const tcpListening = once(tcpServer, "listening")
  tcpServer.listen(0, "127.0.0.1")
  await tcpListening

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
    const udsListening = once(udsServer, "listening")
    udsServer.listen(boundUnixSocketPath)
    await udsListening
    await fsp.chmod(boundUnixSocketPath, 0o600).catch((err) => {
      recordNonFatalError("lastHopProxy.chmodUds", err)
      return false
    })
    if (requestedUnixSocketPath && path.resolve(requestedUnixSocketPath) !== boundUnixSocketPath) {
      try {
        await fsp.rm(requestedUnixSocketPath, { force: true })
        await fsp.symlink(boundUnixSocketPath, requestedUnixSocketPath)
      } catch (err) {
        recordNonFatalError("lastHopProxy.symlinkUds", err)
      }
    }
  }

  let closed = false
  const closeAsync = async (): Promise<void> => {
    if (closed) return
    closed = true
    ephemeralCa.dispose()

    for (const sock of [...openSockets]) {
      sock.destroy()
    }
    openSockets.clear()

    tcpServer.closeAllConnections?.()
    const tcpClosed = once(tcpServer, "close")
    tcpServer.close()
    await tcpClosed.catch((err) => {
      recordNonFatalError("lastHopProxy.closeTcp", err)
      return false
    })

    if (udsServer) {
      udsServer.closeAllConnections?.()
      const udsClosed = once(udsServer, "close")
      udsServer.close()
      await udsClosed.catch((err) => {
        recordNonFatalError("lastHopProxy.closeUds", err)
        return false
      })
    }
    if (requestedUnixSocketPath) {
      await fsp.rm(requestedUnixSocketPath, { force: true }).catch((err) => {
        recordNonFatalError("lastHopProxy.rmRequestedSock", err)
        return false
      })
    }
    if (boundUnixSocketPath) {
      await fsp.rm(boundUnixSocketPath, { force: true }).catch((err) => {
        recordNonFatalError("lastHopProxy.rmBoundSock", err)
        return false
      })
    }
    if (fallbackShortSockDir) {
      await fsp.rm(fallbackShortSockDir, { recursive: true, force: true }).catch((err) => {
        recordNonFatalError("lastHopProxy.rmFallbackDir", err)
        return false
      })
    }
    try {
      await fsp.chmod(caCertPath, 0o600)
      await fsp.rm(caCertPath, { force: true })
    } catch (err) {
      recordNonFatalError("lastHopProxy.rmCa", err)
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
    if (accountBroker) {
      for (const cfg of pluginUpstreamsByKey.values()) {
        for (const [k, v] of Object.entries(accountBroker.buildChildPlaceholderEnv(cfg.pluginId))) {
          out[k] = v
        }
      }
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
    registerPluginUpstream: registerPluginUpstreamInternal,
    revokePluginUpstream: revokePluginUpstreamInternal,
    setActiveTurn: (turnId) => {
      const clean = turnId.trim() || "default"
      explicitProxyTurnId = clean
      localSpendTracker.setActiveTurn(clean)
    },
    buildChildEnv,
    getMetrics: () => ({
      totalRequests,
      forwardedRequests,
      gatewayRequests,
      mcpUpRequests,
      connectTunnels,
      blockedHostRequests,
      blockedSniRequests,
      blockedSsrfRequests,
      blockedSecretBoundaryRequests,
      blockedWireGuardRequests,
      blockedX402Requests,
      settledX402Requests,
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
