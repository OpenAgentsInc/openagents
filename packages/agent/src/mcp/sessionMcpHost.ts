// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 loopback SessionMcpHost, /mcp/up/<serverId> last-hop gateway, Deferred revocation, and custom OAuth PKCE #14345 #14417).
import { createHash, randomBytes } from "node:crypto"
import http from "node:http"
import type { AddressInfo } from "node:net"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as ManagedRuntime from "effect/ManagedRuntime"
import type { AcpMcpServer } from "@openagentsinc/effect-acp"
import { readNativeHarnessMcpNames } from "./harnessCollisionAndSkills.ts"
import {
  dispatchHostControlMcpTool,
  dispatchQContextMcpTool,
  HOST_CONTROL_MCP_TOOLS,
  Q_CONTEXT_MCP_TOOLS,
  RECURSIVE_DELEGATION_BLOCKED_MCP_TOOLS,
  type HostControlMcpBackend
} from "./hostControlMcpTools.ts"
import {
  createStreamingSecretMask,
  scrubSplitEgressText,
  SecretVault,
  SecretVaultBoundaryError
} from "../sandbox/secretScrubber.ts"
import {
  resolveAndPinSafeTargetIp,
  type LastHopDnsLookup
} from "../sandbox/lastHopCredentialProxy.ts"
import { expandPureEnvReference, isPureEnvReference } from "./localMcpDiscovery.ts"
import {
  admitMcpGatewayRoute,
  buildMcpOAuthAuthorizeUrl,
  constantTimeStringEqual,
  createMcpOAuthPkceBinding,
  DEFAULT_MCP_OAUTH_CLIENT_ID,
  discoverAndRegisterMcpOAuth,
  type DiscoveredMcpOAuthConfig,
  type DiscoverAndRegisterMcpOAuthOptions,
  exchangeMcpOAuthAuthorizationCode,
  type ExchangedMcpOAuthGrant,
  type ExchangeMcpOAuthCodeOptions,
  isLoopbackHostname,
  MAX_MCP_REQUEST_BYTES,
  MCP_GATEWAY_ADMISSION,
  MCP_GATEWAY_UPSTREAM_PREFIX,
  MCP_SESSION_ID_HEADER,
  normalizeLegacyMcpServerUrl,
  parseSafeMcpUpstreamUrl,
  resolveEffectiveMcpServersForSession,
  resolveMcpOAuthClientConfig,
  verifyMcpOAuthCallbackBinding
} from "./mcpGatewayHelpers.ts"
import {
  mcpServerNeedsAuth,
  type ManagedMcpServerRecord,
  type ScopedMcpGatewayBinding,
  type SessionMcpToolOverrides
} from "./mcpTypes.ts"

export {
  admitMcpGatewayRoute,
  buildMcpOAuthAuthorizeUrl,
  createMcpOAuthPkceBinding,
  DEFAULT_MCP_OAUTH_CLIENT_ID,
  discoverAndRegisterMcpOAuth,
  type DiscoveredMcpOAuthConfig,
  type DiscoverAndRegisterMcpOAuthOptions,
  exchangeMcpOAuthAuthorizationCode,
  type ExchangedMcpOAuthGrant,
  type ExchangeMcpOAuthCodeOptions,
  isLoopbackHostname,
  MCP_GATEWAY_ADMISSION,
  MCP_GATEWAY_UPSTREAM_PREFIX,
  normalizeLegacyMcpServerUrl,
  parseSafeMcpUpstreamUrl,
  resolveEffectiveMcpServersForSession,
  resolveMcpOAuthClientConfig,
  verifyMcpOAuthCallbackBinding
}

export interface SessionMcpHostOptions {
  readonly hostBackend: HostControlMcpBackend
  readonly getWorkspaceDir: () => string
  readonly getManagedServers: () => ReadonlyArray<ManagedMcpServerRecord>
  readonly getExcludedServerIdsForRepo: (repoRoot: string) => ReadonlySet<string>
  readonly getAccessTokenForServer?:
    | ((serverId: string) => string | null | Promise<string | null>)
    | undefined
  readonly refreshAccessTokenForServer?:
    | ((serverId: string, expiredToken: string) => Promise<string | null>)
    | undefined
  readonly getSecretHeadersForServer?:
    | ((serverId: string) => Readonly<Record<string, string>> | undefined)
    | undefined
  readonly onSignInRequired?:
    | ((notice: {
        readonly serverId: string
        readonly serverName: string
        readonly sessionId: string
        readonly status: number
      }) => void)
    | undefined
  readonly customTools?: ReadonlyArray<{
    readonly serverId: string
    readonly serverName: string
    readonly name: string
    readonly description: string
    readonly inputSchema: Record<string, unknown>
    readonly execute: (args: Record<string, unknown>) => Promise<unknown>
  }> | undefined
  readonly httpControlHandler?:
    | ((req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean>)
    | undefined
  readonly homeDir?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly secretVault?: SecretVault | undefined
  readonly lookupImpl?: LastHopDnsLookup | undefined
  readonly allowedPrivateIpsForTests?: ReadonlyArray<string> | undefined
}

const asObj = (val: unknown): Record<string, unknown> | null =>
  typeof val === "object" && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null

interface InternalGatewayBinding {
  readonly credentialId: string
  readonly bearerToken: string
  readonly sessionId: string
  readonly harness: string
  readonly repoRoot: string
  readonly allowedServerIds: ReadonlySet<string> | null
  overrides: SessionMcpToolOverrides | undefined
  readonly createdAtMs: number
  revoked: boolean
  readonly revokedDeferred: Deferred.Deferred<void>
  readonly ownedSessionsByServer: Map<string, Set<string>>
  readonly signInRequiredServers: Set<string>
}

interface ActiveGatewayRelay {
  readonly relayId: string
  readonly binding: InternalGatewayBinding
  readonly serverId: string
  readonly serverName: string
  readonly abortController: AbortController
  readonly res: http.ServerResponse
}

const isForwardedMcpRequestHeader = (lowerName: string): boolean =>
  lowerName === "accept" ||
  lowerName === "content-type" ||
  lowerName === "last-event-id" ||
  (lowerName.startsWith("mcp-") && lowerName !== MCP_SESSION_ID_HEADER)

const isForwardedMcpResponseHeader = (lowerName: string): boolean =>
  lowerName === "content-type" || lowerName.startsWith("mcp-")

/**
 * Local loopback HTTP MCP Host (`127.0.0.1:<ephemeral>`) exposing:
 *  - `/mcp/openagents` -> Built-in `openagents` host control tools (`mcp__openagents__*`)
 *  - `/mcp/q-context` -> Read-only scrubbed symbolic ledger & step-zero context (#14406)
 *  - `/mcp/up/<serverId>` -> Last-hop credential-injecting loopback MCP gateway with
 *    session-scoped `oa_mcp_<48-hex>` bearer tokens and Effect `Deferred` + `AbortController`
 *    immediate stream revocation (`< 10 ms`, #14417)
 *  - `/mcp/gateway?repo=<encodedRepoRoot>` -> Multiplexed in-process custom tools
 */
export class SessionMcpHost {
  private readonly opts: SessionMcpHostOptions
  private readonly bearerSecret: string
  private server: http.Server | null = null
  private port = 0

  private readonly bindingsByCredentialId = new Map<string, InternalGatewayBinding>()
  private readonly sessionOverrides = new Map<string, SessionMcpToolOverrides>()
  private readonly globalSignInRequired = new Set<string>()
  private readonly activeRelays = new Set<ActiveGatewayRelay>()
  private readonly runtime = ManagedRuntime.make(Layer.empty)
  private runtimeDisposed = false
  private policyEpochDeferred: Deferred.Deferred<void>
  private readonly serverEpochDeferreds = new Map<string, Deferred.Deferred<void>>()
  private defaultWorkspaceBindingByKey = new Map<string, ScopedMcpGatewayBinding>()

  constructor(opts: SessionMcpHostOptions) {
    this.opts = opts
    this.bearerSecret = randomBytes(32).toString("hex")
    this.policyEpochDeferred = this.runtime.runSync(Deferred.make<void>())
  }

  getPort(): number {
    return this.port
  }

  getBearerSecret(): string {
    return this.bearerSecret
  }

  async start(): Promise<{ readonly baseUrl: string; readonly port: number }> {
    if (this.server && this.port > 0) {
      return { baseUrl: `http://127.0.0.1:${this.port}`, port: this.port }
    }
    const srv = http.createServer((req, res) => {
      req.socket?.setNoDelay(true)
      void this.handleHttpRequest(req, res)
    })
    await new Promise<void>((resolve, reject) => {
      srv.once("error", reject)
      srv.listen(0, "127.0.0.1", () => {
        srv.off("error", reject)
        resolve()
      })
    })
    this.server = srv
    this.port = (srv.address() as AddressInfo).port
    return { baseUrl: `http://127.0.0.1:${this.port}`, port: this.port }
  }

  async close(): Promise<void> {
    this.revokeAllOnPolicyChange()
    for (const id of [...this.bindingsByCredentialId.keys()]) {
      this.revokeScopedMcpBinding(id)
    }
    this.defaultWorkspaceBindingByKey.clear()
    const srv = this.server
    this.server = null
    this.port = 0
    if (srv) {
      srv.closeAllConnections?.()
      await new Promise<void>((resolve) => srv.close(() => resolve()))
    }
    if (!this.runtimeDisposed) {
      this.runtimeDisposed = true
      await this.runtime.dispose().catch(() => undefined)
    }
  }

  /**
   * Issues a session/delegate-scoped loopback MCP credential (`oa_mcp_<48-hex>`)
   * verified in constant time via `timingSafeEqual`.
   */
  issueScopedMcpGatewayBinding(opts: {
    readonly sessionId: string
    readonly harness?: string | undefined
    readonly repoRoot?: string | undefined
    readonly allowedServerIds?: ReadonlyArray<string> | undefined
    readonly overrides?: SessionMcpToolOverrides | undefined
  }): ScopedMcpGatewayBinding {
    const sessionId = opts.sessionId.trim() || `ses_${randomBytes(6).toString("hex")}`
    const harness = (opts.harness ?? "generic").trim() || "generic"
    const repoRoot = (opts.repoRoot ?? this.opts.getWorkspaceDir()).trim()
    const credentialId = `mcp_cred_${randomBytes(12).toString("hex")}`
    const bearerToken = `oa_mcp_${randomBytes(24).toString("hex")}`
    const createdAtMs = Date.now()
    const allowedSet = opts.allowedServerIds
      ? new Set(opts.allowedServerIds.map((id) => id.trim()).filter(Boolean))
      : null
    const overrides = opts.overrides ?? this.sessionOverrides.get(sessionId)

    const internal: InternalGatewayBinding = {
      credentialId,
      bearerToken,
      sessionId,
      harness,
      repoRoot,
      allowedServerIds: allowedSet,
      overrides,
      createdAtMs,
      revoked: false,
      revokedDeferred: this.runtime.runSync(Deferred.make<void>()),
      ownedSessionsByServer: new Map(),
      signInRequiredServers: new Set()
    }
    this.bindingsByCredentialId.set(credentialId, internal)

    return {
      credentialId,
      bearerToken,
      sessionId,
      harness,
      repoRoot,
      allowedServerIds: allowedSet ? [...allowedSet] : null,
      ...(overrides ? { overrides } : {}),
      createdAtMs
    }
  }

  setSessionToolOverrides(
    sessionId: string,
    overrides: SessionMcpToolOverrides | undefined
  ): void {
    const clean = sessionId.trim()
    if (!clean) return
    if (overrides === undefined) {
      this.sessionOverrides.delete(clean)
    } else {
      this.sessionOverrides.set(clean, overrides)
    }
    for (const binding of this.bindingsByCredentialId.values()) {
      if (binding.sessionId === clean && !binding.revoked) {
        binding.overrides = overrides
      }
    }
    this.revokeAllOnPolicyChange()
  }

  getSessionToolOverrides(sessionId: string): SessionMcpToolOverrides | undefined {
    return this.sessionOverrides.get(sessionId.trim())
  }

  isSignInRequired(serverId: string, sessionId?: string): boolean {
    const cleanServer = serverId.trim()
    if (this.globalSignInRequired.has(cleanServer)) return true
    if (sessionId) {
      for (const b of this.bindingsByCredentialId.values()) {
        if (b.sessionId === sessionId.trim() && b.signInRequiredServers.has(cleanServer)) {
          return true
        }
      }
    }
    return false
  }

  clearSignInRequired(serverId: string): void {
    const clean = serverId.trim()
    this.globalSignInRequired.delete(clean)
    for (const b of this.bindingsByCredentialId.values()) {
      b.signInRequiredServers.delete(clean)
    }
  }

  private terminateRelay(relay: ActiveGatewayRelay): void {
    this.activeRelays.delete(relay)
    try {
      relay.abortController.abort(new Error("mcp_gateway_revoked"))
    } catch {
      // ignore abort errors
    }
    try {
      if (!relay.res.writableEnded) {
        if (!relay.res.headersSent) {
          relay.res.writeHead(401, {
            "content-type": "application/json",
            "cache-control": "no-store"
          })
          relay.res.end(JSON.stringify({ error: "mcp_gateway_revoked" }))
        } else {
          relay.res.destroy()
        }
      }
    } catch {
      // ignore socket teardown errors
    }
  }

  /**
   * Immediately revokes a scoped MCP binding (by `credentialId` or `oa_mcp_*` bearer token),
   * completing its Effect `Deferred` and aborting all open HTTP/SSE streams in `< 10 ms`.
   */
  revokeScopedMcpBinding(credentialIdOrToken: string): number {
    const target = credentialIdOrToken.trim()
    if (!target) return 0
    const matched: Array<InternalGatewayBinding> = []
    for (const binding of this.bindingsByCredentialId.values()) {
      if (
        constantTimeStringEqual(binding.credentialId, target) ||
        constantTimeStringEqual(binding.bearerToken, target)
      ) {
        matched.push(binding)
      }
    }

    let abortedCount = 0
    for (const binding of matched) {
      const relaysForBinding = [...this.activeRelays].filter(
        (r) => r.binding.credentialId === binding.credentialId
      )
      binding.revoked = true
      binding.ownedSessionsByServer.clear()
      this.bindingsByCredentialId.delete(binding.credentialId)
      if (!this.runtimeDisposed) {
        this.runtime.runSync(Deferred.succeed(binding.revokedDeferred, undefined))
      }
      for (const relay of relaysForBinding) {
        this.terminateRelay(relay)
      }
      abortedCount += relaysForBinding.length
    }
    return matched.length > 0 ? Math.max(matched.length, abortedCount) : 0
  }

  revokeSessionMcpBindings(sessionId: string): number {
    const clean = sessionId.trim()
    if (!clean) return 0
    let count = 0
    for (const binding of [...this.bindingsByCredentialId.values()]) {
      if (binding.sessionId === clean) {
        count += this.revokeScopedMcpBinding(binding.credentialId)
      }
    }
    return count
  }

  /**
   * Immediately aborts all active relays targeting `serverId` or `serverName`
   * (e.g. when signing out, rotating tokens, or removing a server) while leaving
   * relays to other MCP servers untouched.
   */
  revokeServerRelays(serverId: string): number {
    const target = serverId.trim()
    if (!target) return 0
    const matchingRelays = [...this.activeRelays].filter(
      (r) => r.serverId === target || r.serverName === target
    )
    const prevDeferred = this.serverEpochDeferreds.get(target)
    if (!this.runtimeDisposed) {
      this.serverEpochDeferreds.set(target, this.runtime.runSync(Deferred.make<void>()))
      if (prevDeferred) {
        this.runtime.runSync(Deferred.succeed(prevDeferred, undefined))
      }
    }
    for (const binding of this.bindingsByCredentialId.values()) {
      binding.ownedSessionsByServer.delete(target)
    }
    for (const relay of matchingRelays) {
      this.terminateRelay(relay)
    }
    return matchingRelays.length
  }

  /**
   * Rotates the global policy Effect `Deferred` epoch and immediately aborts every
   * open `/mcp/up/*` relay so subsequent requests re-evaluate current exclusions & overrides.
   */
  revokeAllOnPolicyChange(): number {
    const allRelays = [...this.activeRelays]
    const prevEpoch = this.policyEpochDeferred
    if (!this.runtimeDisposed) {
      this.policyEpochDeferred = this.runtime.runSync(Deferred.make<void>())
      this.runtime.runSync(Deferred.succeed(prevEpoch, undefined))
    }
    for (const relay of allRelays) {
      this.terminateRelay(relay)
    }
    return allRelays.length
  }

  /**
   * Builds child-safe `AcpMcpServer[]` pointing external HTTP/SSE MCP servers at
   * `http://127.0.0.1:<port>/mcp/up/<encodeURIComponent(serverId)>` authenticated
   * solely by a session-scoped `Bearer oa_mcp_<48-hex>` credential.
   *
   * 100% of upstream `Authorization` headers, secret headers, and OAuth tokens are
   * stripped so spawned `agy`, `claude`, or `codex` child processes never see raw
   * upstream credentials in `argv`, `env`, or session init payloads.
   */
  buildChildMcpServers(opts: {
    readonly sessionId: string
    readonly harness?: "antigravity" | "claude" | "codex" | "agent-q" | string | undefined
    readonly repoRoot?: string | undefined
    readonly geminiHome?: string | undefined
    readonly delegateDepth?: number | undefined
    readonly parentSessionId?: string | undefined
    readonly overrides?: SessionMcpToolOverrides | undefined
    readonly binding?: ScopedMcpGatewayBinding | undefined
  }): ReadonlyArray<AcpMcpServer> {
    if (this.port <= 0) return []
    const sessionId = opts.sessionId.trim() || "default-session"
    const harness = (opts.harness ?? "generic").trim() || "generic"
    const repoRoot = (opts.repoRoot ?? this.opts.getWorkspaceDir()).trim()
    const delegateDepth = Math.max(0, Math.trunc(opts.delegateDepth ?? 0))
    const parentSessionId = opts.parentSessionId?.trim() ?? ""
    const openagentsQuery = delegateDepth > 0 ? `?delegateDepth=${delegateDepth}` : ""
    const qContextParams = new URLSearchParams()
    if (delegateDepth > 0) qContextParams.set("delegateDepth", String(delegateDepth))
    if (parentSessionId) qContextParams.set("sessionId", parentSessionId)
    const qContextQuery = qContextParams.toString()
    const effectiveOverrides = opts.overrides ?? this.sessionOverrides.get(sessionId)

    let activeBinding: ScopedMcpGatewayBinding | undefined = opts.binding
    if (!activeBinding) {
      let existingInternal: InternalGatewayBinding | undefined
      for (const candidate of this.bindingsByCredentialId.values()) {
        if (
          !candidate.revoked &&
          candidate.sessionId === sessionId &&
          candidate.harness === harness &&
          candidate.repoRoot === repoRoot
        ) {
          existingInternal = candidate
        }
      }
      if (existingInternal) {
        if (opts.overrides !== undefined) {
          existingInternal.overrides = opts.overrides
        }
        activeBinding = {
          credentialId: existingInternal.credentialId,
          bearerToken: existingInternal.bearerToken,
          sessionId: existingInternal.sessionId,
          harness: existingInternal.harness,
          repoRoot: existingInternal.repoRoot,
          allowedServerIds: existingInternal.allowedServerIds
            ? [...existingInternal.allowedServerIds]
            : null,
          ...(existingInternal.overrides ? { overrides: existingInternal.overrides } : {}),
          createdAtMs: existingInternal.createdAtMs
        }
      } else {
        activeBinding = this.issueScopedMcpGatewayBinding({
          sessionId,
          harness,
          repoRoot,
          overrides: effectiveOverrides
        })
      }
    } else if (opts.overrides !== undefined) {
      const internal = this.bindingsByCredentialId.get(activeBinding.credentialId)
      if (internal && !internal.revoked) {
        internal.overrides = opts.overrides
      }
    }

    const scopedAuthHeaders = [
      { name: "Authorization", value: `Bearer ${activeBinding.bearerToken}` }
    ]

    const out: Array<AcpMcpServer> = [
      {
        type: "http",
        name: "openagents",
        url: `http://127.0.0.1:${this.port}/mcp/openagents${openagentsQuery}`,
        headers: scopedAuthHeaders
      },
      {
        type: "http",
        name: "q-context",
        url: `http://127.0.0.1:${this.port}/mcp/q-context${qContextQuery ? `?${qContextQuery}` : ""}`,
        headers: scopedAuthHeaders
      }
    ]

    const nativeNames =
      harness === "antigravity" || harness === "claude"
        ? readNativeHarnessMcpNames(harness, {
            homeDir: this.opts.homeDir,
            geminiHome: opts.geminiHome
          })
        : new Set<string>()

    const effective = resolveEffectiveMcpServersForSession({
      servers: this.opts.getManagedServers(),
      repoRoot,
      excludedServerIdsForRepo: this.opts.getExcludedServerIdsForRepo(repoRoot),
      nativeHarnessMcpNames: nativeNames,
      overrides: effectiveOverrides
    }).filter((srv) => {
      if (!activeBinding.allowedServerIds) return true
      return (
        activeBinding.allowedServerIds.includes(srv.id) ||
        activeBinding.allowedServerIds.includes(srv.name)
      )
    })

    for (const srv of effective) {
      if (srv.transport === "stdio" && srv.command) {
        const safeEnv: Record<string, string> = {}
        if (srv.env) {
          for (const [k, v] of Object.entries(srv.env)) {
            if (isPureEnvReference(v)) {
              safeEnv[k] = v
            }
          }
        }
        out.push({
          type: "stdio",
          name: srv.name,
          command: srv.command,
          ...(srv.args ? { args: [...srv.args] } : {}),
          ...(Object.keys(safeEnv).length > 0 ? { env: safeEnv } : {})
        })
      } else if ((srv.transport === "http" || srv.transport === "sse") && srv.url) {
        out.push({
          type: "http",
          name: srv.name,
          url: `http://127.0.0.1:${this.port}/mcp/up/${encodeURIComponent(srv.id)}`,
          headers: scopedAuthHeaders
        })
      }
    }

    const hasCustomForRepo = (this.opts.customTools ?? []).some((t) =>
      effective.some((s) => s.id === t.serverId)
    )
    if (hasCustomForRepo) {
      out.push({
        type: "http",
        name: "openagents-managed",
        url: `http://127.0.0.1:${this.port}/mcp/gateway?repo=${encodeURIComponent(repoRoot)}`,
        headers: scopedAuthHeaders
      })
    }

    return out
  }

  /**
   * Builds MCP server declarations for OpenAgents Desktop's own `OpenAgentsEngine`
   * (OpenCode runtime), excluding internal delegate control planes (`openagents`,
   * `q-context`) and remote OAuth servers that have not yet been signed into.
   */
  getOpenCodeMcpDeclarationsForWorkspace(opts?: {
    readonly repoRoot?: string | undefined
  }): ReadonlyArray<AcpMcpServer> {
    if (this.port <= 0) return []
    const repoRoot = (opts?.repoRoot ?? this.opts.getWorkspaceDir()).trim()
    const managedByName = new Map(
      this.opts.getManagedServers().map((s) => [s.name, s] as const)
    )
    const all = this.buildChildMcpServers({
      sessionId: "desktop-opencode",
      harness: "opencode",
      repoRoot
    })
    return all.filter((decl) => {
      if (decl.name === "openagents" || decl.name === "q-context") return false
      const srv = managedByName.get(decl.name)
      if (srv && mcpServerNeedsAuth(srv)) return false
      return true
    })
  }

  /**
   * Builds ACP `mcpServers` declarations for `Antigravity` / `Claude` delegates,
   * routing external HTTP/SSE MCP servers through `/mcp/up/<serverId>` with a
   * scoped `oa_mcp_*` credential so upstream OAuth tokens never enter child processes.
   */
  getAcpMcpDeclarationsForWorkspace(opts?: {
    readonly sessionId?: string | undefined
    readonly repoRoot?: string | undefined
    readonly harness?: "antigravity" | "claude" | undefined
    readonly geminiHome?: string | undefined
    readonly delegateDepth?: number | undefined
    readonly parentSessionId?: string | undefined
    readonly overrides?: SessionMcpToolOverrides | undefined
  }): ReadonlyArray<AcpMcpServer> {
    if (this.port <= 0) return []
    const repoRoot = (opts?.repoRoot ?? this.opts.getWorkspaceDir()).trim()
    const harness = opts?.harness ?? "antigravity"
    if (opts?.sessionId) {
      return this.buildChildMcpServers({
        sessionId: opts.sessionId,
        harness,
        repoRoot,
        geminiHome: opts.geminiHome,
        delegateDepth: opts.delegateDepth,
        parentSessionId: opts.parentSessionId,
        overrides: opts.overrides
      })
    }
    const wsKey = `${harness}::${repoRoot}`
    let cached = this.defaultWorkspaceBindingByKey.get(wsKey)
    if (!cached || !this.bindingsByCredentialId.has(cached.credentialId)) {
      cached = this.issueScopedMcpGatewayBinding({
        sessionId: `workspace:${harness}:${createHash("sha256").update(repoRoot).digest("hex").slice(0, 12)}`,
        harness,
        repoRoot,
        overrides: opts?.overrides
      })
      this.defaultWorkspaceBindingByKey.set(wsKey, cached)
    }
    return this.buildChildMcpServers({
      sessionId: cached.sessionId,
      harness,
      repoRoot,
      geminiHome: opts?.geminiHome,
      delegateDepth: opts?.delegateDepth,
      parentSessionId: opts?.parentSessionId,
      overrides: opts?.overrides,
      binding: cached
    })
  }

  /**
   * Builds Claude Agent SDK `mcpServers` map (`Record<string, McpServerConfig>`) with
   * `delegateDepth >= 1` recursion guard, read-only `q-context` symbolic ledger access (#14406),
   * and `/mcp/up/<serverId>` scoped bindings (#14417).
   */
  getClaudeSdkMcpServersForWorkspace(opts?: {
    readonly sessionId?: string | undefined
    readonly repoRoot?: string | undefined
    readonly delegateDepth?: number | undefined
    readonly parentSessionId?: string | undefined
    readonly overrides?: SessionMcpToolOverrides | undefined
  }): Record<string, Record<string, unknown>> {
    const acpList = this.getAcpMcpDeclarationsForWorkspace({
      sessionId: opts?.sessionId,
      repoRoot: opts?.repoRoot,
      harness: "claude",
      delegateDepth: opts?.delegateDepth ?? 1,
      parentSessionId: opts?.parentSessionId,
      overrides: opts?.overrides
    })
    const out: Record<string, Record<string, unknown>> = {}
    for (const srv of acpList) {
      if ("url" in srv) {
        const hdrs: Record<string, string> = {}
        for (const h of srv.headers ?? []) {
          hdrs[h.name] = h.value
        }
        out[srv.name] = {
          type: srv.type,
          url: srv.url,
          ...(Object.keys(hdrs).length > 0 ? { headers: hdrs } : {})
        }
      } else if ("command" in srv) {
        out[srv.name] = {
          type: "stdio",
          command: srv.command,
          ...(srv.args ? { args: [...srv.args] } : {}),
          ...(srv.env ? { env: { ...srv.env } } : {})
        }
      }
    }
    return out
  }

  private extractBearerToken(req: http.IncomingMessage): string | null {
    const rawAuth = req.headers["authorization"]
    const headerVal = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth
    if (!headerVal || !headerVal.startsWith("Bearer ")) return null
    const token = headerVal.slice("Bearer ".length).trim()
    return token.length > 0 ? token : null
  }

  private resolveScopedBinding(bearerToken: string | null): InternalGatewayBinding | null {
    if (!bearerToken || !bearerToken.startsWith("oa_mcp_")) return null
    let matched: InternalGatewayBinding | null = null
    for (const candidate of this.bindingsByCredentialId.values()) {
      if (constantTimeStringEqual(bearerToken, candidate.bearerToken) && !candidate.revoked) {
        matched = candidate
      }
    }
    return matched
  }

  private isAuthorizedHostEndpoint(req: http.IncomingMessage): boolean {
    const token = this.extractBearerToken(req)
    if (!token) return false
    if (constantTimeStringEqual(token, this.bearerSecret)) return true
    return this.resolveScopedBinding(token) !== null
  }

  private markSignInState(
    server: ManagedMcpServerRecord,
    binding: InternalGatewayBinding,
    required: boolean,
    status = 401
  ): void {
    if (required) {
      this.globalSignInRequired.add(server.id)
      binding.signInRequiredServers.add(server.id)
      this.opts.onSignInRequired?.({
        serverId: server.id,
        serverName: server.name,
        sessionId: binding.sessionId,
        status
      })
    } else {
      this.globalSignInRequired.delete(server.id)
      binding.signInRequiredServers.delete(server.id)
    }
  }

  private buildLastHopUpstreamHeaders(
    srv: ManagedMcpServerRecord,
    req: http.IncomingMessage,
    accessToken: string | null,
    verifiedSessionId: string | undefined,
    upstreamHostname: string,
    injectedSecretsOut: Array<string>
  ): Record<string, string> {
    const envSource = this.opts.env ?? process.env
    const vault = this.opts.secretVault
    const outgoing: Record<string, string> = {}

    const resolveHeaderSecret = (val: string, recordAsSecret: boolean): string => {
      const next =
        vault && !vault.isDisposed() && vault.extractReferencedSecretNames(val).length > 0
          ? vault.substituteForApprovedHost(val, upstreamHostname)
          : val
      if (recordAsSecret && next.trim().length >= 6) {
        injectedSecretsOut.push(next.trim())
        const strippedBearer = next.trim().replace(/^Bearer\s+/i, "").trim()
        if (strippedBearer.length >= 6 && strippedBearer !== next.trim()) {
          injectedSecretsOut.push(strippedBearer)
        }
      }
      return next
    }

    if (srv.headers) {
      for (const [rawName, rawVal] of Object.entries(srv.headers)) {
        const cleanName = rawName.trim()
        if (!cleanName) continue
        if (accessToken && cleanName.toLowerCase() === "authorization") continue
        if (isPureEnvReference(rawVal)) {
          const expanded = expandPureEnvReference(rawVal, envSource)
          if (expanded !== undefined) {
            outgoing[cleanName] = resolveHeaderSecret(expanded, true)
          }
        } else if (rawVal.length > 0) {
          outgoing[cleanName] = resolveHeaderSecret(rawVal, cleanName.toLowerCase() === "authorization")
        }
      }
    }

    const secretHeaders = this.opts.getSecretHeadersForServer?.(srv.id)
    if (secretHeaders) {
      for (const [rawName, rawVal] of Object.entries(secretHeaders)) {
        const cleanName = rawName.trim()
        if (!cleanName || !rawVal) continue
        if (accessToken && cleanName.toLowerCase() === "authorization") continue
        outgoing[cleanName] = resolveHeaderSecret(rawVal, true)
      }
    }

    for (const [rawHeader, rawVal] of Object.entries(req.headers)) {
      if (rawVal === undefined) continue
      const lower = rawHeader.toLowerCase()
      if (!isForwardedMcpRequestHeader(lower)) continue
      const strVal = Array.isArray(rawVal) ? rawVal.join(", ") : rawVal
      outgoing[lower] = strVal
    }

    if (verifiedSessionId) {
      outgoing[MCP_SESSION_ID_HEADER] = verifiedSessionId
    }

    if (accessToken) {
      injectedSecretsOut.push(accessToken)
      outgoing["authorization"] = `Bearer ${accessToken}`
    }

    return outgoing
  }

  private async handleMcpGatewayUpstreamRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    parsedUrl: URL
  ): Promise<void> {
    const sendJson = (status: number, payload: Record<string, unknown>) => {
      if (res.writableEnded || res.headersSent) return
      res.writeHead(status, {
        "content-type": "application/json",
        "cache-control": "no-store"
      })
      res.end(JSON.stringify(payload))
    }

    if (req.headers["origin"] !== undefined) {
      sendJson(403, { error: "mcp_origin_forbidden", message: "Browser Origin headers are forbidden." })
      return
    }

    const method = (req.method ?? "GET").toUpperCase()
    if (method !== "POST" && method !== "GET" && method !== "DELETE") {
      sendJson(405, { error: "method_not_allowed" })
      return
    }

    let targetKey = ""
    try {
      targetKey = decodeURIComponent(parsedUrl.pathname.slice(MCP_GATEWAY_UPSTREAM_PREFIX.length)).trim()
    } catch {
      sendJson(400, { error: "mcp_invalid_route" })
      return
    }
    if (!targetKey || targetKey.includes("/")) {
      sendJson(404, { error: "mcp_server_not_found" })
      return
    }

    const bearer = this.extractBearerToken(req)
    const binding = this.resolveScopedBinding(bearer)
    const managedServers = this.opts.getManagedServers()
    const srv =
      managedServers.find((s) => s.id === targetKey) ??
      managedServers.find((s) => s.name === targetKey)

    if (!binding) {
      admitMcpGatewayRoute({
        sessionCredValid: false,
        routeActive: false,
        repoExcluded: false,
        upstreamHttpsOrLoopback: false,
        hasUpstreamGrant: false
      })
      sendJson(401, { error: "mcp_invalid_session_credential" })
      return
    }

    if (!srv || (srv.transport !== "http" && srv.transport !== "sse") || !srv.url) {
      sendJson(404, { error: "mcp_server_not_found" })
      return
    }

    const routeAllowedByBinding =
      !binding.revoked &&
      (this.runtimeDisposed || !this.runtime.runSync(Deferred.isDone(binding.revokedDeferred))) &&
      (binding.allowedServerIds === null ||
        binding.allowedServerIds.has(srv.id) ||
        binding.allowedServerIds.has(srv.name))

    const effectiveForSession = resolveEffectiveMcpServersForSession({
      servers: managedServers,
      repoRoot: binding.repoRoot,
      excludedServerIdsForRepo: this.opts.getExcludedServerIdsForRepo(binding.repoRoot),
      overrides: binding.overrides ?? this.sessionOverrides.get(binding.sessionId)
    })
    const isEnabledForRepoAndSession = effectiveForSession.some((s) => s.id === srv.id)
    const safeUpstreamUrl = parseSafeMcpUpstreamUrl(srv.url)

    let accessToken = (await this.opts.getAccessTokenForServer?.(srv.id))?.trim() || null
    const secretHeaders = this.opts.getSecretHeadersForServer?.(srv.id)
    const hasSecretAuthHeader = Boolean(
      secretHeaders &&
        Object.keys(secretHeaders).some((k) => k.toLowerCase() === "authorization" && secretHeaders[k])
    )
    const hasEnvAuthHeader = Boolean(
      srv.headers &&
        Object.entries(srv.headers).some(([k, v]) => {
          if (k.toLowerCase() !== "authorization") return false
          return isPureEnvReference(v)
            ? expandPureEnvReference(v, this.opts.env ?? process.env) !== undefined
            : v.trim().length > 0
        })
    )
    const requiresExplicitGrant = Boolean(srv.oauth || srv.hasAccessToken)
    const hasUpstreamGrant =
      !requiresExplicitGrant || Boolean(accessToken) || hasSecretAuthHeader || hasEnvAuthHeader

    const admission = admitMcpGatewayRoute({
      sessionCredValid: true,
      routeActive: routeAllowedByBinding,
      repoExcluded: !isEnabledForRepoAndSession,
      upstreamHttpsOrLoopback: safeUpstreamUrl !== null,
      hasUpstreamGrant
    })

    if (admission !== MCP_GATEWAY_ADMISSION.AP_INJECT) {
      if (admission === MCP_GATEWAY_ADMISSION.AP_DENY_MCP_ROUTE_REVOKED) {
        sendJson(403, { error: "mcp_route_revoked" })
        return
      }
      if (admission === MCP_GATEWAY_ADMISSION.AP_DENY_MCP_REPO_EXCLUDED) {
        sendJson(403, { error: "mcp_repo_excluded", serverId: srv.id })
        return
      }
      if (admission === MCP_GATEWAY_ADMISSION.AP_DENY_MCP_INSECURE_UPSTREAM) {
        sendJson(403, { error: "mcp_insecure_upstream", serverId: srv.id })
        return
      }
      if (admission === MCP_GATEWAY_ADMISSION.AP_DENY_MCP_SIGN_IN_REQUIRED) {
        this.markSignInState(srv, binding, true, 401)
        sendJson(401, {
          error: "mcp_sign_in_required",
          serverId: srv.id,
          serverName: srv.name,
          message: `Log in to ${srv.displayName || srv.name} in OpenAgents, then retry.`
        })
        return
      }
      sendJson(401, { error: "mcp_unauthorized" })
      return
    }

    if (safeUpstreamUrl && !isLoopbackHostname(safeUpstreamUrl.hostname)) {
      const ssrfCheck = await resolveAndPinSafeTargetIp(safeUpstreamUrl.hostname, {
        lookupImpl: this.opts.lookupImpl,
        allowedPrivateIpsForTests: this.opts.allowedPrivateIpsForTests
      })
      if (!ssrfCheck.ok) {
        sendJson(403, {
          error: "mcp_ssrf_blocked",
          serverId: srv.id,
          message: ssrfCheck.reason
        })
        return
      }
    }

    const rawReqSession = req.headers[MCP_SESSION_ID_HEADER]
    const reqSessionId = (Array.isArray(rawReqSession) ? rawReqSession[0] : rawReqSession)?.trim()
    if (reqSessionId) {
      const ownedSet = binding.ownedSessionsByServer.get(srv.id)
      if (!ownedSet || !ownedSet.has(reqSessionId)) {
        sendJson(404, { error: "mcp_session_not_owned" })
        return
      }
    }

    let requestBody: Buffer | undefined
    if (method === "POST") {
      const declaredLen = Number(req.headers["content-length"] ?? "0")
      if (Number.isFinite(declaredLen) && declaredLen > MAX_MCP_REQUEST_BYTES) {
        sendJson(413, { error: "payload_too_large" })
        return
      }
      const chunks: Array<Buffer> = []
      let total = 0
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        total += buf.byteLength
        if (total > MAX_MCP_REQUEST_BYTES) {
          sendJson(413, { error: "payload_too_large" })
          return
        }
        chunks.push(buf)
      }
      requestBody = Buffer.concat(chunks)
    }

    if (binding.revoked) {
      sendJson(401, { error: "mcp_gateway_revoked" })
      return
    }

    const abortController = new AbortController()
    const relay: ActiveGatewayRelay = {
      relayId: `relay_${randomBytes(8).toString("hex")}`,
      binding,
      serverId: srv.id,
      serverName: srv.name,
      abortController,
      res
    }
    this.activeRelays.add(relay)

    let serverEpoch = this.serverEpochDeferreds.get(srv.id)
    if (!serverEpoch) {
      serverEpoch = this.runtime.runSync(Deferred.make<void>())
      this.serverEpochDeferreds.set(srv.id, serverEpoch)
    }
    const capturedPolicyEpoch = this.policyEpochDeferred

    const revocationWatcher = this.runtime.runFork(
      Effect.raceAll([
        Deferred.await(binding.revokedDeferred),
        Deferred.await(capturedPolicyEpoch),
        Deferred.await(serverEpoch)
      ]).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            this.terminateRelay(relay)
          })
        )
      )
    )

    const onClientClose = () => {
      if (!res.writableEnded) {
        try {
          abortController.abort(new Error("mcp_client_disconnected"))
        } catch {
          // ignore
        }
      }
    }
    res.once("close", onClientClose)

    const doFetch = this.opts.fetchImpl ?? fetch
    try {
      const injectedSecrets: Array<string> = []
      if (this.opts.secretVault && !this.opts.secretVault.isDisposed()) {
        for (const item of this.opts.secretVault.getScrubEntries()) {
          injectedSecrets.push(item.secretValue)
        }
      }
      const sendUpstream = async (tokenToUse: string | null) => {
        const headers = this.buildLastHopUpstreamHeaders(
          srv,
          req,
          tokenToUse,
          reqSessionId,
          safeUpstreamUrl!.hostname,
          injectedSecrets
        )
        return await doFetch(safeUpstreamUrl!.toString(), {
          method,
          headers,
          ...(requestBody !== undefined ? { body: new Uint8Array(requestBody) } : {}),
          redirect: "manual",
          signal: abortController.signal
        })
      }

      let upstreamRes: Response
      try {
        upstreamRes = await sendUpstream(accessToken)
      } catch (headerErr) {
        if (headerErr instanceof SecretVaultBoundaryError) {
          sendJson(403, {
            error: "mcp_secret_boundary_denied",
            serverId: srv.id,
            message: headerErr.message
          })
          return
        }
        throw headerErr
      }

      if (
        upstreamRes.status === 401 &&
        accessToken &&
        this.opts.refreshAccessTokenForServer &&
        !abortController.signal.aborted
      ) {
        const refreshed =
          (await this.opts.refreshAccessTokenForServer(srv.id, accessToken))?.trim() || null
        if (refreshed && refreshed !== accessToken && !binding.revoked && !abortController.signal.aborted) {
          accessToken = refreshed
          upstreamRes = await sendUpstream(accessToken)
        }
      }

      if (abortController.signal.aborted || binding.revoked) {
        this.terminateRelay(relay)
        return
      }

      if (upstreamRes.status >= 300 && upstreamRes.status < 400) {
        sendJson(502, {
          error: "mcp_upstream_redirect",
          message: `Refused redirect from MCP upstream ${srv.name}.`
        })
        return
      }

      if (upstreamRes.status === 401 || upstreamRes.status === 403) {
        this.markSignInState(srv, binding, true, upstreamRes.status)
        sendJson(upstreamRes.status, {
          error: "mcp_sign_in_required",
          serverId: srv.id,
          serverName: srv.name,
          upstreamStatus: upstreamRes.status
        })
        return
      }

      if (upstreamRes.status < 300) {
        this.markSignInState(srv, binding, false, upstreamRes.status)
        const issuedSession = upstreamRes.headers.get(MCP_SESSION_ID_HEADER)?.trim()
        if (issuedSession) {
          let owned = binding.ownedSessionsByServer.get(srv.id)
          if (!owned) {
            owned = new Set<string>()
            binding.ownedSessionsByServer.set(srv.id, owned)
          }
          owned.add(issuedSession)
        }
        if (method === "DELETE" && reqSessionId) {
          binding.ownedSessionsByServer.get(srv.id)?.delete(reqSessionId)
        }
      }

      const responseHeaders: Record<string, string> = {
        "cache-control": "no-store, no-transform",
        "x-accel-buffering": "no"
      }
      upstreamRes.headers.forEach((value, key) => {
        const lower = key.toLowerCase()
        if (isForwardedMcpResponseHeader(lower)) {
          responseHeaders[lower] = value
        }
      })

      res.socket?.setNoDelay(true)
      res.writeHead(upstreamRes.status, responseHeaders)
      res.flushHeaders()

      if (!upstreamRes.body) {
        res.end()
        return
      }

      const reader = upstreamRes.body.getReader()
      const streamMask =
        injectedSecrets.length > 0
          ? createStreamingSecretMask(injectedSecrets, {
              includeBuiltinPatterns: false,
              learnKeyValueTokens: false,
              detectEncodedSecrets: true,
              replacement: "[REDACTED]",
              flushAtWhitespace: true
            })
          : undefined
      try {
        while (!abortController.signal.aborted && !res.writableEnded) {
          const { done, value } = await reader.read()
          if (done) break
          if (value && value.byteLength > 0 && !res.writableEnded) {
            if (streamMask) {
              const safeText = streamMask.push(value)
              if (safeText.length > 0) {
                res.write(safeText)
              }
            } else {
              res.write(Buffer.from(value))
            }
          }
        }
        if (streamMask && !res.writableEnded) {
          const tail = streamMask.flush()
          if (tail.length > 0) {
            res.write(tail)
          }
        }
        if (!res.writableEnded) {
          res.end()
        }
      } finally {
        await reader.cancel().catch(() => undefined)
      }
    } catch (err) {
      if (abortController.signal.aborted || binding.revoked) {
        this.terminateRelay(relay)
        return
      }
      sendJson(502, {
        error: "mcp_upstream_unreachable",
        message: err instanceof Error ? err.message : "Upstream MCP request failed."
      })
    } finally {
      this.activeRelays.delete(relay)
      res.off("close", onClientClose)
      if (!this.runtimeDisposed) {
        void this.runtime.runFork(Fiber.interrupt(revocationWatcher))
      }
    }
  }

  private async handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const parsedUrl = new URL(req.url ?? "/mcp/openagents", `http://127.0.0.1:${this.port || 80}`)

    if (parsedUrl.pathname.startsWith(MCP_GATEWAY_UPSTREAM_PREFIX)) {
      await this.handleMcpGatewayUpstreamRequest(req, res, parsedUrl)
      return
    }

    if (!this.isAuthorizedHostEndpoint(req)) {
      res.writeHead(401, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: "Unauthorized" }))
      return
    }
    if (this.opts.httpControlHandler && (req.url ?? "").startsWith("/v1")) {
      const handled = await this.opts.httpControlHandler(req, res)
      if (handled) return
    }
    if (req.method === "DELETE") {
      res.writeHead(204)
      res.end()
      return
    }
    if (req.method !== "POST") {
      res.writeHead(405, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: "Method Not Allowed" }))
      return
    }

    const chunks: Array<Buffer> = []
    let total = 0
    for await (const chunk of req) {
      const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += b.byteLength
      if (total > MAX_MCP_REQUEST_BYTES) {
        res.writeHead(413)
        res.end()
        return
      }
      chunks.push(b)
    }

    let rpc: Record<string, unknown> | null = null
    try {
      rpc = asObj(JSON.parse(Buffer.concat(chunks).toString("utf8")))
    } catch {
      res.writeHead(400, { "content-type": "application/json" })
      res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }))
      return
    }
    if (!rpc) {
      res.writeHead(400, { "content-type": "application/json" })
      res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } }))
      return
    }

    const id = rpc["id"] ?? null
    const method = typeof rpc["method"] === "string" ? rpc["method"] : ""
    const params = asObj(rpc["params"]) ?? {}

    if (rpc["id"] === undefined) {
      res.writeHead(202)
      res.end()
      return
    }

    const sendResult = (result: unknown) => {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ jsonrpc: "2.0", id, result }))
    }
    const sendError = (code: number, message: string) => {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }))
    }

    try {
      if (method === "initialize") {
        sendResult({
          protocolVersion:
            typeof params["protocolVersion"] === "string" ? params["protocolVersion"] : "2025-03-26",
          serverInfo: {
            name:
              parsedUrl.pathname === "/mcp/gateway"
                ? "openagents-managed"
                : parsedUrl.pathname === "/mcp/q-context"
                  ? "q-context"
                  : "openagents",
            version: "1.0.0"
          },
          capabilities: { tools: { listChanged: true } }
        })
        return
      }

      if (method === "ping") {
        sendResult({})
        return
      }

      const delegateDepth = Math.max(
        0,
        Number.parseInt(
          parsedUrl.searchParams.get("delegateDepth") ??
            String(req.headers["x-oa-delegate-depth"] ?? "0"),
          10
        ) || 0
      )

      if (parsedUrl.pathname === "/mcp/q-context") {
        if (method === "tools/list") {
          sendResult({ tools: Q_CONTEXT_MCP_TOOLS })
          return
        }
        if (method === "tools/call") {
          const name = typeof params["name"] === "string" ? params["name"] : ""
          const defaultSid = parsedUrl.searchParams.get("sessionId") ?? undefined
          const rawOut = await dispatchQContextMcpTool(
            this.opts.hostBackend,
            name,
            params["arguments"],
            defaultSid
          )
          const serialized = JSON.stringify(rawOut, null, 2)
          const scrubbedText = scrubSplitEgressText(serialized).text
          let structured: Record<string, unknown> = {}
          try {
            const parsed = JSON.parse(scrubbedText) as unknown
            structured =
              typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
                ? (parsed as Record<string, unknown>)
                : { result: parsed }
          } catch {
            structured = { result: scrubbedText }
          }
          sendResult({
            content: [{ type: "text", text: scrubbedText }],
            structuredContent: structured
          })
          return
        }
      }

      if (parsedUrl.pathname === "/mcp/openagents") {
        if (method === "tools/list") {
          const visibleTools =
            delegateDepth >= 1
              ? HOST_CONTROL_MCP_TOOLS.filter(
                  (t) => !RECURSIVE_DELEGATION_BLOCKED_MCP_TOOLS.has(t.name)
                )
              : HOST_CONTROL_MCP_TOOLS
          sendResult({ tools: visibleTools })
          return
        }
        if (method === "tools/call") {
          const name = typeof params["name"] === "string" ? params["name"] : ""
          if (delegateDepth >= 1 && RECURSIVE_DELEGATION_BLOCKED_MCP_TOOLS.has(name)) {
            sendError(
              -32602,
              `Refused: tool "${name}" is blocked inside delegated child harnesses (delegateDepth=${delegateDepth}) to prevent recursive delegation loops.`
            )
            return
          }
          const toolOut = await dispatchHostControlMcpTool(
            this.opts.hostBackend,
            name,
            params["arguments"],
            this.opts.getWorkspaceDir()
          )
          sendResult({
            content: [{ type: "text", text: JSON.stringify(toolOut, null, 2) }],
            structuredContent:
              typeof toolOut === "object" && toolOut !== null
                ? (toolOut as Record<string, unknown>)
                : { result: toolOut }
          })
          return
        }
      }

      if (parsedUrl.pathname === "/mcp/gateway") {
        const scopedBinding = this.resolveScopedBinding(this.extractBearerToken(req))
        const repoRoot =
          parsedUrl.searchParams.get("repo") ||
          scopedBinding?.repoRoot ||
          this.opts.getWorkspaceDir()
        const effective = resolveEffectiveMcpServersForSession({
          servers: this.opts.getManagedServers(),
          repoRoot,
          excludedServerIdsForRepo: this.opts.getExcludedServerIdsForRepo(repoRoot),
          overrides: scopedBinding?.overrides
        })
        const allowedIds = new Set(effective.map((s) => s.id))
        const activeCustom = (this.opts.customTools ?? []).filter((t) => allowedIds.has(t.serverId))

        if (method === "tools/list") {
          sendResult({
            tools: activeCustom.map((t) => ({
              name: `${t.serverName}_${t.name}`,
              description: t.description,
              inputSchema: t.inputSchema
            }))
          })
          return
        }
        if (method === "tools/call") {
          const reqName = typeof params["name"] === "string" ? params["name"] : ""
          const found = activeCustom.find((t) => `${t.serverName}_${t.name}` === reqName || t.name === reqName)
          if (!found) {
            sendError(-32602, `Tool not enabled for repository ${repoRoot}: ${reqName}`)
            return
          }
          const out = await found.execute(asObj(params["arguments"]) ?? {})
          sendResult({
            content: [{ type: "text", text: typeof out === "string" ? out : JSON.stringify(out, null, 2) }]
          })
          return
        }
      }

      sendError(-32601, `Method not found: ${method}`)
    } catch (err) {
      sendError(-32603, err instanceof Error ? err.message : String(err))
    }
  }
}
