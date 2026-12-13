// Firm reason: 6 (Electron main Agent Q split inference/execution router #14391 Wave S2).
import os from "node:os"
import path from "node:path"
import {
  discoverConnectedInferenceHosts,
  makeLocalHostExecutionWorld,
  makeRemoteHostExecutionWorld,
  QSplitSessionBindingManager,
  RemoteQwen4Client,
  type AgentQRouteTelemetryEvent,
  type ClaimDirectHttpsEndpointInput,
  type ClaimedCloudTunnelSession,
  type ClaimedDirectHttpsSession,
  type DiscoveredInferenceHost,
  type QExecutionWorldApi,
  type QStepZeroProbeSnapshot,
  type RemoteHostExecutionWorldBundle,
  type RemoteTunnelKexMode,
  type ResolvedAgentQInferenceRoute
} from "@openagentsinc/agent"
import {
  classifyInferenceBaseUrl,
  DEFAULT_HOST_TAILNET_RPC_PORT,
  type QCloudAttestationKind,
  type QExecutionTarget,
  type QInferenceTarget,
  type QSecretEgressPolicy,
  type QSplitFailoverPolicy,
  type QSplitSessionBinding
} from "@openagentsinc/shared/agent-q-routing.ts"
import type { DesktopHostPresence } from "@openagentsinc/shared/desktop-host.ts"
import type { DesktopPrefs } from "../storage.ts"

export interface AgentQSplitRouterDeps {
  readonly getPrefs: () => DesktopPrefs
  readonly getActiveCwd: () => string
  readonly getFleetHosts?: (() => ReadonlyArray<DesktopHostPresence>) | undefined
  readonly stateDir?: string | null | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly runTailscaleStatusJson?: (() => Promise<string | null>) | undefined
  readonly onRouteTelemetry?: ((ev: AgentQRouteTelemetryEvent) => void) | undefined
  readonly onWorkspaceContextClear?: ((conversationId: string) => void) | undefined
  readonly createRemoteExecutionWorld?:
    | ((opts: {
        readonly hostIp: string
        readonly port: number
        readonly hostLabel: string
        readonly rootCwd: string
      }) => RemoteHostExecutionWorldBundle)
    | undefined
}

export interface AgentQSplitSessionTarget {
  readonly inferenceTarget: string
  readonly executionTarget: string
}

export interface ActiveCloudGpuSummary {
  readonly kind: "cloud_e2ee_tunnel" | "cloud_https_pinned"
  readonly hostId: string
  readonly hostLabel: string
  readonly gpuName?: string | undefined
  readonly backend: "cuda" | "metal" | "unknown"
  readonly zdr: boolean
  readonly attestationKind: QCloudAttestationKind
  readonly relayOrigin?: string | undefined
  readonly transportPath?: "direct_udp" | "relay" | "https_pinned" | undefined
  readonly directUdpRttMs?: number | undefined
  readonly kexMode?: RemoteTunnelKexMode | undefined
  readonly connectedAtMs: number
}

const DEFAULT_CLOUD_SCOPE = "__global__"

export class AgentQSplitRouter {
  private readonly deps: AgentQSplitRouterDeps
  readonly client: RemoteQwen4Client
  readonly bindingManager: QSplitSessionBindingManager<ResolvedAgentQInferenceRoute>
  private readonly sessionInferenceTargets = new Map<string, string>()
  private readonly sessionExecutionTargets = new Map<string, string>()
  private readonly remoteBundlesByConv = new Map<string, RemoteHostExecutionWorldBundle>()
  private pendingHostIpForConv = new Map<string, string>()
  private activeBindingConvKey: string | null = null
  /** Tier-4 Ephemeral Cloud Tunnel sessions — strictly RAM-only, never persisted to disk (#14412). */
  private readonly cloudTunnelsByScope = new Map<
    string,
    { readonly session: ClaimedCloudTunnelSession; readonly connectedAtMs: number }
  >()
  /** Tier-5 Direct Pinned HTTPS Cloud endpoints — strictly RAM-only in-session. */
  private readonly directHttpsByScope = new Map<
    string,
    { readonly session: ClaimedDirectHttpsSession; readonly connectedAtMs: number }
  >()
  private cachedHosts: ReadonlyArray<DiscoveredInferenceHost> = []
  private lastDiscoveryAtMs = 0

  constructor(deps: AgentQSplitRouterDeps) {
    this.deps = deps
    const defaultStateDir =
      deps.stateDir === undefined
        ? path.join(os.homedir(), ".openagents", "desktop", "remote-infer")
        : deps.stateDir
    this.client = new RemoteQwen4Client({
      stateDir: defaultStateDir,
      fetchImpl: deps.fetchImpl,
      deviceLabel: os.hostname() || "OpenAgents Desktop"
    })
    const makeRemote = deps.createRemoteExecutionWorld ?? makeRemoteHostExecutionWorld
    this.bindingManager = new QSplitSessionBindingManager<ResolvedAgentQInferenceRoute>({
      createExecutionWorld: async (target) => {
        const convKey = this.activeBindingConvKey
        if (target.kind === "local") {
          if (convKey) this.remoteBundlesByConv.delete(convKey)
          return {
            world: makeLocalHostExecutionWorld(target.cwd)
          }
        }
        const explicitIp = convKey ? this.pendingHostIpForConv.get(convKey) : undefined
        const matched = this.cachedHosts.find(
          (h) =>
            h.hostId.toLowerCase() === target.hostId.toLowerCase() ||
            h.hostLabel.toLowerCase() === target.hostLabel.toLowerCase() ||
            h.tailnetIpv4?.toLowerCase() === target.hostId.toLowerCase()
        )
        const hostIp = explicitIp || matched?.tailnetIpv4 || target.hostId
        const bundle = makeRemote({
          hostIp,
          port: DEFAULT_HOST_TAILNET_RPC_PORT,
          hostLabel: target.hostLabel,
          rootCwd: target.cwd
        })
        if (convKey) {
          this.remoteBundlesByConv.set(convKey, bundle)
        }
        const safeWorld: QExecutionWorldApi = {
          ...bundle.world,
          probeStepZero: async () => {
            if (typeof bundle.world.probeStepZero === "function") {
              try {
                return await bundle.world.probeStepZero()
              } catch {
                // Fall back to deterministic remote metadata when TCP 47109 has not handshaked yet
              }
            }
            return {
              os: matched?.os ?? "linux",
              arch: "x64",
              shell: "/bin/sh",
              cwd: target.cwd,
              gitBranch: "",
              gitHead: "",
              gitDirtyCount: 0,
              topLevelEntries: [],
              toolchains: []
            }
          }
        }
        return {
          world: safeWorld,
          close: () => {
            if (convKey && this.remoteBundlesByConv.get(convKey) === bundle) {
              this.remoteBundlesByConv.delete(convKey)
            }
            bundle.close()
          }
        }
      },
      resolveInferenceRoute: (binding) => this.resolveInferenceRoute(binding.conversationId),
      onWorkspaceContextClear: (conversationId) => {
        void this.clearRemoteWorkspaceContextForConversation(conversationId)
        this.deps.onWorkspaceContextClear?.(conversationId)
      }
    })
  }

  getCachedHosts(): ReadonlyArray<DiscoveredInferenceHost> {
    return this.cachedHosts
  }

  setSessionInferenceTarget(sessionId: string, target: string): void {
    const clean = target.trim()
    if (!clean || clean === "default") {
      this.sessionInferenceTargets.delete(sessionId)
      return
    }
    this.sessionInferenceTargets.set(sessionId, clean)
  }

  setSessionExecutionTarget(sessionId: string, target: string): void {
    const clean = target.trim()
    if (!clean || clean === "default") {
      this.sessionExecutionTargets.delete(sessionId)
      return
    }
    this.sessionExecutionTargets.set(sessionId, clean)
  }

  getEffectiveTargets(sessionId?: string | undefined): AgentQSplitSessionTarget {
    const prefs = this.deps.getPrefs()
    const activeCloud = this.getActiveCloudSummary(sessionId)
    const sessionOverride = sessionId ? this.sessionInferenceTargets.get(sessionId) : undefined
    const inferenceTarget =
      sessionOverride ??
      (activeCloud ? `${activeCloud.kind}:${activeCloud.hostLabel}` : undefined) ??
      prefs.agentQInferenceTarget?.trim() ??
      "local"
    const executionTarget =
      (sessionId ? this.sessionExecutionTargets.get(sessionId) : undefined) ??
      prefs.agentQExecutionTarget?.trim() ??
      "local"
    return {
      inferenceTarget: inferenceTarget || "local",
      executionTarget: executionTarget || "local"
    }
  }

  /**
   * Claims a single-use `oat1_...` Cloud GPU E2EE tunnel invite (Tier-4, RAM-only).
   */
  async connectCloudTunnelInvite(
    oat1Invite: string,
    opts?: {
      readonly sessionId?: string | undefined
      readonly allowLoopbackRelay?: boolean | undefined
      readonly handshakeTimeoutMs?: number | undefined
      readonly keepaliveMs?: number | undefined
    }
  ): Promise<ActiveCloudGpuSummary> {
    const scope = opts?.sessionId?.trim() || DEFAULT_CLOUD_SCOPE
    const prefs = this.deps.getPrefs()
    const { executionTarget } = this.getEffectiveTargets(opts?.sessionId)
    // Close any prior cloud session in this scope before claiming the new one
    this.disconnectCloudGpu(opts?.sessionId)

    const claimed = await this.client.claimTunnelInvite(oat1Invite, {
      sessionId: opts?.sessionId ?? "default",
      executionHostId: executionTarget,
      executionCwd: this.deps.getActiveCwd(),
      failoverPolicy: prefs.agentQFailoverPolicy ?? "ask",
      allowLoopbackRelay: opts?.allowLoopbackRelay,
      handshakeTimeoutMs: opts?.handshakeTimeoutMs,
      keepaliveMs: opts?.keepaliveMs,
      autoUpgradeDirectUdp: true,
      onP2pUpgrade: (p2pRes) => {
        if (!p2pRes.upgraded) return
        const cur = this.cloudTunnelsByScope.get(scope)
        if (cur?.session === claimed) {
          this.deps.onRouteTelemetry?.({
            ...(opts?.sessionId ? { sessionId: opts.sessionId } : {}),
            location: "cloud_e2ee_tunnel",
            hostId: claimed.route.hostId,
            hostLabel: claimed.route.hostLabel,
            backend: claimed.route.backend,
            ...(claimed.route.gpuName ? { gpuName: claimed.route.gpuName } : {}),
            zdr: claimed.route.zdr,
            attestationKind: claimed.route.attestationKind
          })
        }
      },
      onClose: () => {
        const cur = this.cloudTunnelsByScope.get(scope)
        if (cur?.session === claimed) {
          this.cloudTunnelsByScope.delete(scope)
          this.deps.onRouteTelemetry?.({
            ...(opts?.sessionId ? { sessionId: opts.sessionId } : {}),
            location: "local",
            hostId: "local",
            hostLabel: "This Computer"
          })
        }
      }
    })
    const connectedAtMs = Date.now()
    this.cloudTunnelsByScope.set(scope, { session: claimed, connectedAtMs })
    if (opts?.sessionId) {
      this.sessionInferenceTargets.delete(opts.sessionId)
    }
    this.deps.onRouteTelemetry?.({
      ...(opts?.sessionId ? { sessionId: opts.sessionId } : {}),
      location: "cloud_e2ee_tunnel",
      hostId: claimed.route.hostId,
      hostLabel: claimed.route.hostLabel,
      backend: claimed.route.backend,
      ...(claimed.route.gpuName ? { gpuName: claimed.route.gpuName } : {}),
      zdr: claimed.route.zdr,
      attestationKind: claimed.route.attestationKind
    })
    return {
      kind: "cloud_e2ee_tunnel",
      hostId: claimed.route.hostId,
      hostLabel: claimed.route.hostLabel,
      ...(claimed.route.gpuName ? { gpuName: claimed.route.gpuName } : {}),
      backend: claimed.route.backend,
      zdr: claimed.route.zdr,
      attestationKind: claimed.route.attestationKind,
      relayOrigin: claimed.transport.relayOrigin,
      transportPath: claimed.transport.getP2pStatus(),
      ...(claimed.transport.getP2pRttMs() !== undefined ? { directUdpRttMs: claimed.transport.getP2pRttMs() } : {}),
      kexMode: claimed.transport.getKexMode(),
      connectedAtMs
    }
  }

  /**
   * Claims a standing non-Tailscale Cloud GPU endpoint via pinned TLS SPKI + one-time claim token (Tier-5).
   */
  async connectDirectHttpsEndpoint(
    input: Omit<ClaimDirectHttpsEndpointInput, "sessionId" | "executionHostId" | "executionCwd" | "failoverPolicy"> & {
      readonly sessionId?: string | undefined
    }
  ): Promise<ActiveCloudGpuSummary> {
    const scope = input.sessionId?.trim() || DEFAULT_CLOUD_SCOPE
    const prefs = this.deps.getPrefs()
    const { executionTarget } = this.getEffectiveTargets(input.sessionId)
    this.disconnectCloudGpu(input.sessionId)

    const claimed = await this.client.claimDirectHttpsEndpoint({
      ...input,
      sessionId: input.sessionId ?? "default",
      executionHostId: executionTarget,
      executionCwd: this.deps.getActiveCwd(),
      failoverPolicy: prefs.agentQFailoverPolicy ?? "ask"
    })
    const connectedAtMs = Date.now()
    this.directHttpsByScope.set(scope, { session: claimed, connectedAtMs })
    if (input.sessionId) {
      this.sessionInferenceTargets.delete(input.sessionId)
    }
    this.deps.onRouteTelemetry?.({
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      location: "cloud_https_pinned",
      hostId: claimed.route.hostId,
      hostLabel: claimed.route.hostLabel,
      backend: claimed.route.backend,
      ...(claimed.route.gpuName ? { gpuName: claimed.route.gpuName } : {}),
      zdr: claimed.route.zdr,
      attestationKind: claimed.route.attestationKind
    })
    return {
      kind: "cloud_https_pinned",
      hostId: claimed.route.hostId,
      hostLabel: claimed.route.hostLabel,
      ...(claimed.route.gpuName ? { gpuName: claimed.route.gpuName } : {}),
      backend: claimed.route.backend,
      zdr: claimed.route.zdr,
      attestationKind: claimed.route.attestationKind,
      transportPath: "https_pinned",
      connectedAtMs
    }
  }

  disconnectCloudGpu(sessionId?: string | undefined): boolean {
    let disconnected = false
    const scopes = sessionId ? [sessionId.trim(), DEFAULT_CLOUD_SCOPE] : [...this.cloudTunnelsByScope.keys(), ...this.directHttpsByScope.keys()]
    for (const sc of new Set(scopes)) {
      const tun = this.cloudTunnelsByScope.get(sc)
      if (tun) {
        this.cloudTunnelsByScope.delete(sc)
        tun.session.close()
        disconnected = true
      }
      const httpsSess = this.directHttpsByScope.get(sc)
      if (httpsSess) {
        this.directHttpsByScope.delete(sc)
        httpsSess.session.close()
        disconnected = true
      }
    }
    if (disconnected) {
      this.deps.onRouteTelemetry?.({
        ...(sessionId ? { sessionId } : {}),
        location: "local",
        hostId: "local",
        hostLabel: "This Computer"
      })
    }
    return disconnected
  }

  getActiveCloudSummary(sessionId?: string | undefined): ActiveCloudGpuSummary | null {
    const scopes = sessionId ? [sessionId.trim(), DEFAULT_CLOUD_SCOPE] : [DEFAULT_CLOUD_SCOPE]
    for (const sc of scopes) {
      const tun = this.cloudTunnelsByScope.get(sc)
      if (tun && tun.session.transport.isOpen()) {
        return {
          kind: "cloud_e2ee_tunnel",
          hostId: tun.session.route.hostId,
          hostLabel: tun.session.route.hostLabel,
          ...(tun.session.route.gpuName ? { gpuName: tun.session.route.gpuName } : {}),
          backend: tun.session.route.backend,
          zdr: tun.session.route.zdr,
          attestationKind: tun.session.route.attestationKind,
          relayOrigin: tun.session.transport.relayOrigin,
          transportPath: tun.session.transport.getP2pStatus(),
          ...(tun.session.transport.getP2pRttMs() !== undefined ? { directUdpRttMs: tun.session.transport.getP2pRttMs() } : {}),
          kexMode: tun.session.transport.getKexMode(),
          connectedAtMs: tun.connectedAtMs
        }
      }
      const httpsSess = this.directHttpsByScope.get(sc)
      if (httpsSess) {
        return {
          kind: "cloud_https_pinned",
          hostId: httpsSess.session.route.hostId,
          hostLabel: httpsSess.session.route.hostLabel,
          ...(httpsSess.session.route.gpuName ? { gpuName: httpsSess.session.route.gpuName } : {}),
          backend: httpsSess.session.route.backend,
          zdr: httpsSess.session.route.zdr,
          attestationKind: httpsSess.session.route.attestationKind,
          transportPath: "https_pinned",
          connectedAtMs: httpsSess.connectedAtMs
        }
      }
    }
    return null
  }

  getRemoteExecutionBundle(conversationId: string): RemoteHostExecutionWorldBundle | null {
    return this.remoteBundlesByConv.get(conversationId) ?? null
  }

  private toInferenceTargetSpec(rawTarget: string, sessionId?: string): QInferenceTarget {
    const clean = rawTarget.trim()
    if (!clean || clean === "local" || clean === "default") {
      return { kind: "local" }
    }
    const cloud = this.getActiveCloudSummary(sessionId)
    if (cloud && clean.startsWith(`${cloud.kind}:`)) {
      return {
        kind: "connected_host",
        hostId: cloud.hostId,
        hostLabel: cloud.hostLabel,
        preferredTransport:
          cloud.kind === "cloud_e2ee_tunnel" ? "e2ee_tunnel" : "direct_https_pinned",
        ...(cloud.relayOrigin ? { tunnelRelayOrigin: cloud.relayOrigin } : {}),
        trustTier: "external_cloud"
      }
    }
    const matched = this.findHostByTarget(clean, this.cachedHosts)
    if (matched) {
      return {
        kind: "connected_host",
        hostId: matched.hostId,
        hostLabel: matched.hostLabel,
        preferredTransport: "tailscale_direct",
        ...(matched.tailnetIpv4 ? { tailnetAddress: matched.tailnetIpv4 } : {}),
        trustTier: "owner_tailnet"
      }
    }
    return {
      kind: "connected_host",
      hostId: clean,
      hostLabel: clean,
      preferredTransport: "tailscale_direct",
      trustTier: "owner_tailnet"
    }
  }

  async ensureConversationBinding(
    conversationId: string,
    opts?: { readonly sessionId?: string | undefined; readonly cwd?: string | undefined }
  ): Promise<QSplitSessionBinding> {
    const convKey = conversationId.trim() || "__default__"
    const existing = this.bindingManager.getBinding(convKey)
    if (existing) return existing

    const prefs = this.deps.getPrefs()
    const targets = this.getEffectiveTargets(opts?.sessionId ?? convKey)
    const inference = this.toInferenceTargetSpec(targets.inferenceTarget, opts?.sessionId ?? convKey)
    const cwd = opts?.cwd?.trim() || this.deps.getActiveCwd()
    const prevKey = this.activeBindingConvKey
    this.activeBindingConvKey = convKey
    try {
      const bound = await this.bindingManager.bindSession({
        conversationId: convKey,
        inference,
        execution: { kind: "local", cwd, sandbox: "host" },
        failoverPolicy: prefs.agentQFailoverPolicy ?? "ask",
        secretEgressPolicy: prefs.agentQSecretEgressPolicy ?? "scrub_secrets"
      })
      return bound.binding
    } finally {
      this.activeBindingConvKey = prevKey
    }
  }

  async switchConversationInferenceTarget(
    conversationId: string,
    rawTarget: string,
    opts?: { readonly sessionId?: string | undefined }
  ): Promise<QSplitSessionBinding> {
    const convKey = conversationId.trim() || "__default__"
    await this.ensureConversationBinding(convKey, opts)
    const prefs = this.deps.getPrefs()
    const nextInference = this.toInferenceTargetSpec(rawTarget, opts?.sessionId ?? convKey)
    return await this.bindingManager.switchInferenceTarget(convKey, nextInference, {
      failoverPolicy: prefs.agentQFailoverPolicy ?? "ask",
      secretEgressPolicy:
        nextInference.kind === "connected_host"
          ? (prefs.agentQSecretEgressPolicy ?? "scrub_secrets")
          : (prefs.agentQSecretEgressPolicy ?? "raw_owner_only")
    })
  }

  async switchConversationExecutionTarget(
    conversationId: string,
    nextExecution: QExecutionTarget,
    opts?: { readonly hostIp?: string | undefined; readonly sessionId?: string | undefined }
  ): Promise<{
    readonly binding: QSplitSessionBinding
    readonly world: QExecutionWorldApi
    readonly bundle: RemoteHostExecutionWorldBundle | null
    readonly probe: QStepZeroProbeSnapshot
    readonly contextDelta: string
  }> {
    const convKey = conversationId.trim() || "__default__"
    await this.ensureConversationBinding(convKey, {
      sessionId: opts?.sessionId,
      cwd: this.deps.getActiveCwd()
    })
    if (opts?.hostIp) {
      this.pendingHostIpForConv.set(convKey, opts.hostIp)
    }
    const prevKey = this.activeBindingConvKey
    this.activeBindingConvKey = convKey
    try {
      const switched = await this.bindingManager.switchExecutionTarget(convKey, nextExecution)
      const bundle =
        nextExecution.kind === "connected_host"
          ? (this.remoteBundlesByConv.get(convKey) ?? null)
          : null
      return {
        binding: switched.binding,
        world: switched.world,
        bundle,
        probe: switched.probe,
        contextDelta: switched.contextDelta
      }
    } finally {
      this.activeBindingConvKey = prevKey
      this.pendingHostIpForConv.delete(convKey)
    }
  }

  async clearRemoteWorkspaceContextForConversation(conversationId: string): Promise<void> {
    try {
      const route = await this.resolveInferenceRoute(conversationId)
      if (!route || !route.baseUrl) return
      const payload = JSON.stringify({ snippets: [], clear: true })
      if (route.signRequest) {
        const signed = route.signRequest({
          method: "POST",
          path: "/v1/workspace-context",
          body: payload
        })
        const fetchFn = route.fetchImpl ?? this.deps.fetchImpl ?? globalThis.fetch
        const targetOrigin = (route.transportUrl ?? route.baseUrl).replace(/\/v1\/?$/, "").replace(/\/+$/, "")
        await fetchFn(`${targetOrigin}/v1/workspace-context`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...signed.headers,
            ...(route.sessionCacheKey ? { "x-oa-session-key": route.sessionCacheKey } : {})
          },
          body: payload,
          signal: AbortSignal.timeout(2_500)
        }).catch(() => undefined)
      }
    } catch {
      // Best-effort clear of remote /v1/workspace-context
    }
  }

  dispose(): void {
    this.remoteBundlesByConv.clear()
    this.pendingHostIpForConv.clear()
    this.bindingManager.disposeAll()
    this.disconnectCloudGpu()
  }

  isRemoteInferenceActive(sessionId?: string | undefined): boolean {
    const sessionOverride = sessionId ? this.sessionInferenceTargets.get(sessionId) : undefined
    if (sessionOverride === "local") return false
    if (this.getActiveCloudSummary(sessionId) !== null) return true
    const { inferenceTarget } = this.getEffectiveTargets(sessionId)
    if (!inferenceTarget || inferenceTarget === "local") return false
    if (inferenceTarget === "auto") {
      return this.cachedHosts.some((h) => h.online && (h.state === "ready" || h.state === "busy"))
    }
    return true
  }

  async refreshHosts(opts?: { readonly force?: boolean | undefined }): Promise<ReadonlyArray<DiscoveredInferenceHost>> {
    const now = Date.now()
    if (!opts?.force && this.cachedHosts.length > 0 && now - this.lastDiscoveryAtMs < 10_000) {
      return this.cachedHosts
    }
    const prefs = this.deps.getPrefs()
    const manualEndpoints = (prefs.agentQManualInferenceUrls ?? []).map((baseUrl) => ({
      label: baseUrl,
      baseUrl
    }))
    const fleetHosts = this.deps.getFleetHosts?.() ?? []
    const hosts = await discoverConnectedInferenceHosts({
      fleetHosts,
      manualEndpoints,
      fetchImpl: this.deps.fetchImpl,
      runTailscaleStatusJson: this.deps.runTailscaleStatusJson
    })
    this.cachedHosts = hosts
    this.lastDiscoveryAtMs = Date.now()
    return hosts
  }

  private findHostByTarget(
    target: string,
    hosts: ReadonlyArray<DiscoveredInferenceHost>
  ): DiscoveredInferenceHost | null {
    if (target === "auto") {
      const ready = hosts.filter((h) => h.online && (h.state === "ready" || h.state === "busy"))
      if (ready.length === 0) return null
      return [...ready].sort((a, b) => {
        const aScore = (a.measuredTokPerSec ?? 0) * 10 - (a.rttMs ?? 50)
        const bScore = (b.measuredTokPerSec ?? 0) * 10 - (b.rttMs ?? 50)
        return bScore - aScore
      })[0] ?? null
    }
    const stripped = target.replace(/^tailnet:/i, "").trim().toLowerCase()
    const match = hosts.find(
      (h) =>
        h.hostId.toLowerCase() === stripped ||
        h.hostLabel.toLowerCase() === stripped ||
        h.tailnetIpv4?.toLowerCase() === stripped ||
        h.baseUrl.toLowerCase() === target.toLowerCase()
    )
    return match ?? null
  }

  async resolveInferenceRoute(
    sessionId: string | undefined
  ): Promise<ResolvedAgentQInferenceRoute | null> {
    const prefs = this.deps.getPrefs()
    const sessionOverride = sessionId ? this.sessionInferenceTargets.get(sessionId) : undefined
    if (sessionOverride === "local") {
      return null
    }

    // Tier-4 Ephemeral Cloud E2EE Tunnel or Tier-5 Direct Pinned HTTPS (takes precedence when active!)
    const cloudScopes = sessionId ? [sessionId.trim(), DEFAULT_CLOUD_SCOPE] : [DEFAULT_CLOUD_SCOPE]
    for (const sc of cloudScopes) {
      const tun = this.cloudTunnelsByScope.get(sc)
      if (tun) {
        if (tun.session.transport.isOpen()) {
          return tun.session.route
        }
        this.cloudTunnelsByScope.delete(sc)
      }
      const httpsSess = this.directHttpsByScope.get(sc)
      if (httpsSess) {
        return httpsSess.session.route
      }
    }

    const { inferenceTarget, executionTarget } = this.getEffectiveTargets(sessionId)
    if (!inferenceTarget || inferenceTarget === "local") {
      return null
    }

    const secretEgressPolicy: QSecretEgressPolicy =
      prefs.agentQSecretEgressPolicy ?? "scrub_secrets"
    const failoverPolicy: QSplitFailoverPolicy = prefs.agentQFailoverPolicy ?? "ask"

    // Direct verified Tailscale URL (`http://100.x.y.z:47110` or `https://*.ts.net`)
    if (/^https?:\/\//i.test(inferenceTarget)) {
      const cls = classifyInferenceBaseUrl(inferenceTarget)
      if (cls === "loopback" || cls === "deny") {
        if (cls === "loopback") return null
        throw new Error(`Disallowed remote inference endpoint: ${inferenceTarget}`)
      }
      const matched = this.findHostByTarget(inferenceTarget, this.cachedHosts)
      const mappedBackend: "cuda" | "metal" | "unknown" | undefined =
        matched?.backend === "cuda" || matched?.backend === "metal"
          ? matched.backend
          : matched
            ? "unknown"
            : undefined
      return await this.client.buildAgentQRoute({
        baseUrl: inferenceTarget,
        hostLabel: matched?.hostLabel ?? new URL(inferenceTarget).hostname,
        sessionId: sessionId ?? "default",
        executionHostId: executionTarget,
        executionCwd: this.deps.getActiveCwd(),
        backend: mappedBackend,
        gpuName: matched?.gpuName,
        rttMs: matched?.rttMs,
        contextLimit: matched?.contextTokens,
        visionReady: matched?.visionReady,
        mtpActive: matched?.mtpReady,
        secretEgressPolicy,
        failoverPolicy
      })
    }

    let hosts = this.cachedHosts
    let host = this.findHostByTarget(inferenceTarget, hosts)
    if (!host) {
      hosts = await this.refreshHosts({ force: true })
      host = this.findHostByTarget(inferenceTarget, hosts)
    }
    if (!host) {
      if (inferenceTarget === "auto") return null
      throw new Error(
        `Selected remote Agent Q inference host "${inferenceTarget}" is not reachable on Tailscale.`
      )
    }

    const hostBackend: "cuda" | "metal" | "unknown" =
      host.backend === "cuda" || host.backend === "metal" ? host.backend : "unknown"
    return await this.client.buildAgentQRoute({
      baseUrl: host.baseUrl,
      hostLabel: host.hostLabel,
      sessionId: sessionId ?? "default",
      executionHostId: executionTarget,
      executionCwd: this.deps.getActiveCwd(),
      backend: hostBackend,
      gpuName: host.gpuName,
      rttMs: host.rttMs,
      contextLimit: host.contextTokens,
      visionReady: host.visionReady,
      mtpActive: host.mtpReady,
      secretEgressPolicy,
      failoverPolicy
    })
  }

  /**
   * Finds the best available online Tailscale / connected Psionic inference peer
   * when local `psionic-qwen4-serve` cannot start (e.g. VRAM contention or missing weights).
   */
  async resolveFallbackRemoteRoute(
    sessionId: string | undefined,
    opts?: { readonly timeoutMs?: number | undefined }
  ): Promise<{ readonly hostLabel: string; readonly hostId: string } | null> {
    const prefs = this.deps.getPrefs()
    if (prefs.agentQFailoverPolicy === "fail_closed") {
      return null
    }
    const timeoutMs = Math.max(300, Math.min(4_000, opts?.timeoutMs ?? 2_000))
    let hosts = this.cachedHosts
    let best = this.findHostByTarget("auto", hosts)
    if (!best) {
      hosts = await Promise.race([
        this.refreshHosts({ force: true }).catch(() => [] as ReadonlyArray<DiscoveredInferenceHost>),
        new Promise<ReadonlyArray<DiscoveredInferenceHost>>((resolve) =>
          setTimeout(() => resolve([]), timeoutMs)
        )
      ])
      best = this.findHostByTarget("auto", hosts)
    }
    if (!best) return null
    if (sessionId) {
      this.setSessionInferenceTarget(sessionId, best.hostId)
    }
    return { hostLabel: best.hostLabel, hostId: best.hostId }
  }
}
