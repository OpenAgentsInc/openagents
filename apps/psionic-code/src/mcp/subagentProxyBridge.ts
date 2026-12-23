/**
 * Child Subagent & ACP Delegate Last-Hop MCP Proxy Bridge (`#15045`).
 *
 * Projects parent HTTP/SSE MCP servers into child subagent / ACP harness sessions strictly
 * as scoped loopback `http://127.0.0.1:<port>/mcp/up/<serverKey>` URLs authenticated by a
 * short-lived per-subagent bearer token (`mcpu1.<id>.<secret>`), while scrubbing all raw
 * upstream OAuth access/refresh tokens and secret headers from child `env` and `args`.
 *
 * Pure local-safe module — `0` `Effect.run*` calls, `0` cloud or delegate imports.
 */
import {
  resolveDiscoveredMcpVariables,
  type DiscoveredLocalMcpServer
} from "@openagentsinc/agent/mcp/localMcpDiscovery.ts"
import type { McpServerState } from "@openagentsinc/agent/mcp/mcpTypes.ts"
import {
  UpstreamMcpProxyRegistry,
  normalizeUpstreamMcpServerKey,
  startStandaloneLoopbackMcpUpstreamProxy,
  type StartedStandaloneMcpUpstreamProxy,
  type UpstreamMcpServerTarget
} from "@openagentsinc/agent/server/mcpUpstreamProxy.ts"
import {
  collectStoredMcpOAuthSecrets,
  getStoredMcpOAuthGrant,
  normalizeServerKey,
  refreshMcpOAuthGrant,
  resolveFreshAccessToken
} from "./clientHelpers.ts"

const SENSITIVE_SUBAGENT_MCP_ENV_KEY_RE =
  /^(?:.*_MCP_(?:OAUTH|ACCESS|REFRESH|BEARER|SECRET|TOKEN|AUTH).*|MCP_.*(?:TOKEN|SECRET|KEY|AUTH|BEARER|PASSWORD)|OAUTH_(?:ACCESS|REFRESH|CLIENT)_(?:TOKEN|SECRET)|AUTHORIZATION)$/i

export interface ProxiedAcpHttpMcpServer {
  readonly type: "http"
  readonly name: string
  readonly url: string
  readonly headers: ReadonlyArray<{ readonly name: string; readonly value: string }>
}

export interface SubagentMcpProxySession {
  readonly daemonBaseUrl: string
  readonly proxyToken: string
  readonly expiresAtMs: number
  readonly allowedServerKeys: ReadonlyArray<string>
  readonly acpMcpServers: ReadonlyArray<ProxiedAcpHttpMcpServer>
  readonly childEphemeralServers: ReadonlyArray<DiscoveredLocalMcpServer>
  readonly sanitizeChildEnv: (
    baseEnv: Readonly<Record<string, string | undefined>>
  ) => Record<string, string | undefined>
  readonly revoke: () => void
}

export interface MintSubagentMcpProxyOptions {
  readonly sessionId?: string | undefined
  readonly subagentId?: string | undefined
  readonly allowedServerNames?: ReadonlyArray<string> | undefined
  readonly ttlMs?: number | undefined
  readonly nowMs?: number | undefined
  readonly daemonBaseUrl?: string | undefined
  readonly registry?: UpstreamMcpProxyRegistry | undefined
}

export function sanitizeSubagentMcpEnv(
  baseEnv: Readonly<Record<string, string | undefined>>,
  options: {
    readonly homeDir?: string | undefined
    readonly extraSecrets?: ReadonlyArray<string> | undefined
  } = {}
): Record<string, string | undefined> {
  const knownSecrets = new Set<string>()
  if (options.homeDir) {
    for (const s of collectStoredMcpOAuthSecrets(options.homeDir)) {
      if (s.length >= 6) knownSecrets.add(s)
    }
  }
  for (const s of options.extraSecrets ?? []) {
    if (s && s.length >= 6) knownSecrets.add(s)
  }

  const out: Record<string, string | undefined> = {}
  for (const [key, val] of Object.entries(baseEnv)) {
    if (val === undefined) continue
    if (SENSITIVE_SUBAGENT_MCP_ENV_KEY_RE.test(key)) {
      continue
    }
    let containsRawSecret = false
    for (const sec of knownSecrets) {
      if (val.includes(sec)) {
        containsRawSecret = true
        break
      }
    }
    if (containsRawSecret) {
      continue
    }
    out[key] = val
  }
  return out
}

export interface McpManagerSubagentProxyDeps {
  readonly getHomeDir: () => string
  readonly getEnv: () => Readonly<Record<string, string | undefined>>
  readonly getFetchImpl: () => typeof fetch
  readonly getSessionId: () => string
  readonly getStates: () => ReadonlyMap<string, McpServerState>
  readonly getExtraScrubSecrets: () => ReadonlyArray<string>
}

export class McpManagerSubagentProxyCoordinator {
  private readonly deps: McpManagerSubagentProxyDeps
  private boundRegistry: UpstreamMcpProxyRegistry | undefined
  private getBoundBaseUrl: (() => string | undefined) | undefined
  private unregisterDaemonResolver: (() => void) | undefined
  private readonly extraSessionUnregisters = new Set<() => void>()
  private standaloneProxy: StartedStandaloneMcpUpstreamProxy | undefined
  private standaloneInitPromise: Promise<StartedStandaloneMcpUpstreamProxy> | undefined

  constructor(deps: McpManagerSubagentProxyDeps) {
    this.deps = deps
  }

  readonly resolveUpstreamTarget = (rawKey: string): UpstreamMcpServerTarget | undefined => {
    const key = normalizeServerKey(rawKey)
    const st = this.deps.getStates().get(key)
    if (!st || st.spec.disabled) return undefined
    if ((st.spec.transport !== "http" && st.spec.unsupported !== "sse") || !st.spec.url) {
      return undefined
    }
    const upstreamUrl = st.spec.url
    const homeDir = this.deps.getHomeDir()
    const fetchImpl = this.deps.getFetchImpl()
    const env = this.deps.getEnv()
    return {
      serverKey: normalizeUpstreamMcpServerKey(key),
      serverName: st.spec.name,
      upstreamUrl,
      getAccessToken: async () =>
        await resolveFreshAccessToken(homeDir, key, upstreamUrl, fetchImpl),
      refreshAccessToken: async () => {
        const stored = getStoredMcpOAuthGrant(homeDir, key, upstreamUrl)
        if (!stored?.refreshToken) return undefined
        try {
          const refreshed = await refreshMcpOAuthGrant(stored, {
            homeDir,
            fetchImpl
          })
          return refreshed.accessToken
        } catch {
          return undefined
        }
      },
      getStaticHeaders: () => {
        if (!st.spec.headers) return undefined
        const pairs = resolveDiscoveredMcpVariables(st.spec.headers, env)
        return pairs.length > 0 ? Object.fromEntries(pairs) : undefined
      },
      getScrubSecrets: () => [
        ...this.deps.getExtraScrubSecrets(),
        ...collectStoredMcpOAuthSecrets(homeDir)
      ]
    }
  }

  hasProxyableHttpServers(allowedServerNames?: ReadonlyArray<string>): boolean {
    const explicitFilter =
      allowedServerNames !== undefined
        ? new Set(allowedServerNames.map((n) => normalizeServerKey(n)))
        : undefined
    for (const [key, st] of this.deps.getStates().entries()) {
      if (st.spec.disabled) continue
      if ((st.spec.transport !== "http" && st.spec.unsupported !== "sse") || !st.spec.url) {
        continue
      }
      if (explicitFilter && !explicitFilter.has(key)) {
        continue
      }
      return true
    }
    return false
  }

  bindDaemonProxy(
    registry: UpstreamMcpProxyRegistry,
    getDaemonBaseUrl: () => string | undefined
  ): void {
    this.unregisterDaemonResolver?.()
    this.unregisterDaemonResolver = registry.registerSessionResolver(
      this.deps.getSessionId(),
      this.resolveUpstreamTarget
    )
    registry.setFetchImpl(this.deps.getFetchImpl())
    this.boundRegistry = registry
    this.getBoundBaseUrl = getDaemonBaseUrl
  }

  private async ensureActiveProxy(
    effectiveSessionId: string,
    overrideRegistry?: UpstreamMcpProxyRegistry,
    overrideBaseUrl?: string
  ): Promise<{
    readonly registry: UpstreamMcpProxyRegistry
    readonly baseUrl: string
    readonly unregisterAlias?: (() => void) | undefined
  }> {
    if (overrideRegistry && overrideBaseUrl) {
      const unreg = overrideRegistry.registerSessionResolver(
        effectiveSessionId,
        this.resolveUpstreamTarget
      )
      this.extraSessionUnregisters.add(unreg)
      overrideRegistry.setFetchImpl(this.deps.getFetchImpl())
      return {
        registry: overrideRegistry,
        baseUrl: overrideBaseUrl.replace(/\/+$/, ""),
        unregisterAlias: () => {
          this.extraSessionUnregisters.delete(unreg)
          unreg()
        }
      }
    }
    const boundUrl = this.getBoundBaseUrl?.()?.trim()
    if (this.boundRegistry && boundUrl) {
      let unregisterAlias: (() => void) | undefined
      if (effectiveSessionId !== this.deps.getSessionId()) {
        const unreg = this.boundRegistry.registerSessionResolver(
          effectiveSessionId,
          this.resolveUpstreamTarget
        )
        this.extraSessionUnregisters.add(unreg)
        unregisterAlias = () => {
          this.extraSessionUnregisters.delete(unreg)
          unreg()
        }
      }
      return {
        registry: this.boundRegistry,
        baseUrl: boundUrl.replace(/\/+$/, ""),
        unregisterAlias
      }
    }
    if (this.standaloneProxy) {
      const unreg = this.standaloneProxy.registry.registerSessionResolver(
        effectiveSessionId,
        this.resolveUpstreamTarget
      )
      this.extraSessionUnregisters.add(unreg)
      return {
        registry: this.standaloneProxy.registry,
        baseUrl: this.standaloneProxy.baseUrl,
        unregisterAlias: () => {
          this.extraSessionUnregisters.delete(unreg)
          unreg()
        }
      }
    }
    if (!this.standaloneInitPromise) {
      const reg = new UpstreamMcpProxyRegistry({
        resolveUpstream: this.resolveUpstreamTarget,
        fetchImpl: this.deps.getFetchImpl()
      })
      this.standaloneInitPromise = startStandaloneLoopbackMcpUpstreamProxy(reg)
        .then((started) => {
          this.standaloneProxy = started
          return started
        })
        .finally(() => {
          this.standaloneInitPromise = undefined
        })
    }
    const started = await this.standaloneInitPromise
    const unreg = started.registry.registerSessionResolver(
      effectiveSessionId,
      this.resolveUpstreamTarget
    )
    this.extraSessionUnregisters.add(unreg)
    return {
      registry: started.registry,
      baseUrl: started.baseUrl,
      unregisterAlias: () => {
        this.extraSessionUnregisters.delete(unreg)
        unreg()
      }
    }
  }

  async mintSubagentSession(
    options: MintSubagentMcpProxyOptions = {}
  ): Promise<SubagentMcpProxySession> {
    const states = this.deps.getStates()
    const explicitFilter =
      options.allowedServerNames !== undefined
        ? new Set(options.allowedServerNames.map((n) => normalizeServerKey(n)))
        : undefined

    const eligibleStates: Array<readonly [string, McpServerState]> = []
    const staticHeaderSecrets: Array<string> = []
    const env = this.deps.getEnv()

    for (const [key, st] of states.entries()) {
      if (st.spec.disabled) continue
      if ((st.spec.transport !== "http" && st.spec.unsupported !== "sse") || !st.spec.url) {
        continue
      }
      if (explicitFilter && !explicitFilter.has(key)) {
        continue
      }
      eligibleStates.push([key, st])
      if (st.spec.headers) {
        for (const [, val] of resolveDiscoveredMcpVariables(st.spec.headers, env)) {
          const clean = val.replace(/^Bearer\s+/i, "").trim()
          if (clean.length >= 6) staticHeaderSecrets.push(clean)
        }
      }
    }

    const effectiveSessionId = options.sessionId?.trim() || this.deps.getSessionId()
    const { registry, baseUrl, unregisterAlias } = await this.ensureActiveProxy(
      effectiveSessionId,
      options.registry,
      options.daemonBaseUrl
    )
    const allowedServerKeys = eligibleStates.map(([k]) => normalizeUpstreamMcpServerKey(k))
    const issued = registry.issueToken({
      sessionId: effectiveSessionId,
      subagentId: options.subagentId,
      allowedServerKeys,
      ttlMs: options.ttlMs,
      nowMs: options.nowMs
    })

    const acpMcpServers: Array<ProxiedAcpHttpMcpServer> = []
    const childEphemeralServers: Array<DiscoveredLocalMcpServer> = []

    for (const [key, st] of eligibleStates) {
      const normKey = normalizeUpstreamMcpServerKey(key)
      const proxyUrl = `${baseUrl}/mcp/up/${encodeURIComponent(normKey)}`
      acpMcpServers.push({
        type: "http",
        name: st.spec.name,
        url: proxyUrl,
        headers: [{ name: "Authorization", value: `Bearer ${issued.bearerToken}` }]
      })
      childEphemeralServers.push({
        key: normKey,
        name: st.spec.name,
        transport: "http",
        url: proxyUrl,
        headers: [
          {
            name: "Authorization",
            value: `Bearer ${issued.bearerToken}`,
            sensitive: true
          }
        ],
        valuesToEnter: [],
        dropped: [],
        disabled: false,
        sources: st.spec.sources
      })
    }

    const homeDir = this.deps.getHomeDir()
    const extraSecrets = [...this.deps.getExtraScrubSecrets(), ...staticHeaderSecrets]

    return {
      daemonBaseUrl: baseUrl,
      proxyToken: issued.bearerToken,
      expiresAtMs: issued.expiresAtMs,
      allowedServerKeys: issued.allowedServerKeys,
      acpMcpServers,
      childEphemeralServers,
      sanitizeChildEnv: (baseEnv) => {
        const clean = sanitizeSubagentMcpEnv(baseEnv, {
          homeDir,
          extraSecrets
        })
        clean["PSIONIC_MCP_UPSTREAM_PROXY_URL"] = `${baseUrl}/mcp/up`
        clean["PSIONIC_MCP_UPSTREAM_PROXY_TOKEN"] = issued.bearerToken
        return clean
      },
      revoke: () => {
        issued.revoke()
        unregisterAlias?.()
      }
    }
  }

  async close(): Promise<void> {
    this.unregisterDaemonResolver?.()
    this.unregisterDaemonResolver = undefined
    for (const unreg of [...this.extraSessionUnregisters]) {
      unreg()
    }
    this.extraSessionUnregisters.clear()
    const standalone = this.standaloneProxy
    this.standaloneProxy = undefined
    if (standalone) {
      await standalone.close()
    }
  }
}
