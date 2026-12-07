// Firm reason: 6 (Electron main Agent Q split inference/execution router #14391 Wave S2).
import os from "node:os"
import path from "node:path"
import {
  discoverConnectedInferenceHosts,
  RemoteQwen4Client,
  type AgentQRouteTelemetryEvent,
  type DiscoveredInferenceHost,
  type ResolvedAgentQInferenceRoute
} from "@openagentsinc/agent"
import type {
  QSecretEgressPolicy,
  QSplitFailoverPolicy
} from "@openagentsinc/shared/agent-q-routing.ts"
import { classifyInferenceBaseUrl } from "@openagentsinc/shared/agent-q-routing.ts"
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
}

export interface AgentQSplitSessionTarget {
  readonly inferenceTarget: string
  readonly executionTarget: string
}

export class AgentQSplitRouter {
  private readonly deps: AgentQSplitRouterDeps
  readonly client: RemoteQwen4Client
  private readonly sessionInferenceTargets = new Map<string, string>()
  private readonly sessionExecutionTargets = new Map<string, string>()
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
    const inferenceTarget =
      (sessionId ? this.sessionInferenceTargets.get(sessionId) : undefined) ??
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

  isRemoteInferenceActive(sessionId?: string | undefined): boolean {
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
}
