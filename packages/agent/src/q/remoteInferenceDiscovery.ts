// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — 3-tier zero-cloud-first Tailscale + Fleet inference host discovery #14391)
/**
 * 3-Tier Zero-Cloud-First Discovery for Connected Agent Q Inference Hosts
 * (`SPLIT_INFERENCE_EXECUTION_SPEC.md` §5.1, #14391 Wave S2).
 *
 * - Tier 1 (Zero-Cloud Offline): read-only `tailscale status --json` (bounded 3s timeout,
 *   `SSH_CONNECTION=1`, `BROWSER=/usr/bin/true`, `TAILSCALE_BE_CLI=1`) filtering same-owner
 *   untagged online peers and probing `GET http://<peer-100.x>:47110/v1/infer/info` in parallel.
 * - Tier 2 (Enrolled Fleet): merges `DesktopHostPresence` records from `DesktopHostHub`.
 * - Tier 3 (Manual Pins): merges user-configured Tailscale / `.ts.net` pins strictly checked
 *   through `resolvePsionicQwen4Endpoint(..., { allowRemote: true })`.
 */
import { execFile } from "node:child_process"
import fs from "node:fs"
import { promisify } from "node:util"
import {
  DEFAULT_HOST_INFER_GATEWAY_PORT,
  isTailscaleIpv4,
  isTailscaleIpv6,
  type QInferenceTransportKind
} from "@openagentsinc/shared/agent-q-routing.ts"
import {
  parseDesktopHostTelemetry,
  type DesktopHostPresence
} from "@openagentsinc/shared/desktop-host.ts"
import { resolvePsionicQwen4Endpoint } from "../providers/qwen4WorkspaceContext.ts"

const execFileAsync = promisify(execFile)

export type DiscoveredInferenceHostSource = "tailscale" | "fleet" | "manual"

export interface DiscoveredInferenceHost {
  readonly hostId: string
  readonly hostLabel: string
  readonly hostname: string
  readonly os: string
  readonly source: DiscoveredInferenceHostSource
  readonly baseUrl: string
  readonly transportKind: Exclude<QInferenceTransportKind, "local_loopback">
  readonly tailnetIpv4?: string | undefined
  readonly tailnetIpv6?: string | undefined
  readonly magicDnsName?: string | undefined
  readonly inferPort: number
  readonly directP2p: boolean
  readonly derpRelay?: string | undefined
  readonly rttMs?: number | undefined
  readonly online: boolean
  readonly state: "stopped" | "starting" | "ready" | "busy" | "idle_unloaded" | "draining" | "error"
  readonly backend: "cuda" | "metal" | "none"
  readonly gpuName?: string | undefined
  readonly vramTotalGb?: number | undefined
  readonly vramFreeGb?: number | undefined
  readonly activeModelId: string
  readonly contextTokens: number
  readonly mtpReady: boolean
  readonly visionReady: boolean
  readonly measuredTokPerSec?: number | undefined
  readonly queueDepth: number
  readonly workspaceRoots?: ReadonlyArray<string> | undefined
  readonly updatedAtMs: number
}

export interface TailscalePeerEntry {
  readonly hostName: string
  readonly dnsName?: string | undefined
  readonly os: string
  readonly tailscaleIps: ReadonlyArray<string>
  readonly online: boolean
  readonly userId: number
  readonly tagged: boolean
  readonly curAddr?: string | undefined
  readonly relay?: string | undefined
}

export interface DiscoverInferenceHostsOptions {
  readonly fetchImpl?: typeof fetch | undefined
  readonly runTailscaleStatusJson?: (() => Promise<string | null>) | undefined
  readonly fleetHosts?: ReadonlyArray<DesktopHostPresence> | undefined
  readonly manualEndpoints?: ReadonlyArray<{
    readonly label: string
    readonly baseUrl: string
    readonly hostId?: string | undefined
  }> | undefined
  readonly inferPort?: number | undefined
  readonly probeTimeoutMs?: number | undefined
  readonly includeSelf?: boolean | undefined
}

const TAILSCALE_BIN_CANDIDATES = [
  "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
  "/opt/homebrew/bin/tailscale",
  "/usr/local/bin/tailscale",
  "/usr/bin/tailscale",
  "tailscale"
] as const

export const resolveTailscaleCliBinary = (): string | null => {
  for (const cand of TAILSCALE_BIN_CANDIDATES) {
    if (cand === "tailscale") return cand
    try {
      if (fs.existsSync(cand)) return cand
    } catch {
      // continue
    }
  }
  return null
}

export const readLocalTailscaleStatusJson = async (timeoutMs = 3_000): Promise<string | null> => {
  const bin = resolveTailscaleCliBinary()
  if (!bin) return null
  try {
    const { stdout } = await execFileAsync(bin, ["status", "--json"], {
      timeout: Math.max(500, Math.min(timeoutMs, 5_000)),
      maxBuffer: 4 * 1024 * 1024,
      env: {
        ...process.env,
        TAILSCALE_BE_CLI: "1",
        SSH_CONNECTION: "1",
        BROWSER: "/usr/bin/true",
        TERM: "dumb"
      }
    })
    return typeof stdout === "string" && stdout.trim().startsWith("{") ? stdout : null
  } catch {
    return null
  }
}

export const parseSameOwnerTailscalePeers = (
  rawJson: string,
  includeSelf = false
): {
  readonly selfUserId: number | null
  readonly selfIpv4: string | null
  readonly peers: ReadonlyArray<TailscalePeerEntry>
} => {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    return { selfUserId: null, selfIpv4: null, peers: [] }
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { selfUserId: null, selfIpv4: null, peers: [] }
  }
  const root = parsed as Record<string, unknown>
  const selfObj =
    typeof root["Self"] === "object" && root["Self"] !== null
      ? (root["Self"] as Record<string, unknown>)
      : null
  const selfUserId =
    typeof selfObj?.["UserID"] === "number" && Number.isFinite(selfObj["UserID"]) && selfObj["UserID"] > 0
      ? Math.trunc(selfObj["UserID"])
      : null
  const selfIps = Array.isArray(selfObj?.["TailscaleIPs"])
    ? selfObj["TailscaleIPs"].filter((x): x is string => typeof x === "string")
    : []
  const selfIpv4 = selfIps.find((ip) => isTailscaleIpv4(ip)) ?? null

  if (selfUserId === null) {
    return { selfUserId: null, selfIpv4, peers: [] }
  }

  const peersOut: Array<TailscalePeerEntry> = []
  const pushNode = (node: Record<string, unknown>) => {
    const uid =
      typeof node["UserID"] === "number" && Number.isFinite(node["UserID"])
        ? Math.trunc(node["UserID"])
        : -1
    const tags = Array.isArray(node["Tags"]) ? node["Tags"].filter((t) => typeof t === "string" && t.length > 0) : []
    const online = node["Online"] === true
    if (uid !== selfUserId || tags.length > 0 || !online) return
    const ips = Array.isArray(node["TailscaleIPs"])
      ? node["TailscaleIPs"].filter((x): x is string => typeof x === "string")
      : []
    const ipv4 = ips.find((ip) => isTailscaleIpv4(ip))
    const ipv6 = ips.find((ip) => isTailscaleIpv6(ip))
    if (!ipv4 && !ipv6) return
    const rawDns = typeof node["DNSName"] === "string" ? node["DNSName"].replace(/\.$/, "").trim() : ""
    const rawHost = typeof node["HostName"] === "string" ? node["HostName"].trim() : ""
    const curAddr = typeof node["CurAddr"] === "string" ? node["CurAddr"].trim() : ""
    const relay = typeof node["Relay"] === "string" ? node["Relay"].trim() : ""
    peersOut.push({
      hostName: rawHost || rawDns || ipv4 || ipv6 || "tailnet-host",
      ...(rawDns ? { dnsName: rawDns } : {}),
      os: typeof node["OS"] === "string" ? node["OS"].toLowerCase() : "unknown",
      tailscaleIps: ips,
      online,
      userId: uid,
      tagged: false,
      ...(curAddr ? { curAddr } : {}),
      ...(relay ? { relay } : {})
    })
  }

  if (includeSelf && selfObj) {
    pushNode(selfObj)
  }
  const peerMap =
    typeof root["Peer"] === "object" && root["Peer"] !== null && !Array.isArray(root["Peer"])
      ? (root["Peer"] as Record<string, unknown>)
      : {}
  for (const val of Object.values(peerMap)) {
    if (typeof val === "object" && val !== null && !Array.isArray(val)) {
      pushNode(val as Record<string, unknown>)
    }
  }

  return { selfUserId, selfIpv4, peers: peersOut }
}

const normalizeGatewayState = (
  raw: unknown
): DiscoveredInferenceHost["state"] => {
  switch (raw) {
    case "stopped":
    case "starting":
    case "ready":
    case "busy":
    case "idle_unloaded":
    case "draining":
    case "error":
      return raw
    default:
      return "stopped"
  }
}

const normalizeBackend = (raw: unknown): "cuda" | "metal" | "none" => {
  if (raw === "cuda" || raw === "psionic-cuda") return "cuda"
  if (raw === "metal" || raw === "psionic-metal" || raw === "psionic-qwen4-metal") return "metal"
  return "none"
}

export const probeRemoteInferenceGatewayInfo = async (input: {
  readonly baseUrl: string
  readonly fallbackLabel: string
  readonly hostname: string
  readonly os: string
  readonly source: DiscoveredInferenceHostSource
  readonly tailnetIpv4?: string | undefined
  readonly tailnetIpv6?: string | undefined
  readonly magicDnsName?: string | undefined
  readonly inferPort: number
  readonly directP2p: boolean
  readonly derpRelay?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
}): Promise<DiscoveredInferenceHost | null> => {
  let ep: ReturnType<typeof resolvePsionicQwen4Endpoint>
  try {
    ep = resolvePsionicQwen4Endpoint(input.baseUrl, { allowRemote: true })
  } catch {
    return null
  }
  const fetchFn = input.fetchImpl ?? globalThis.fetch
  const timeoutMs = Math.max(250, Math.min(5_000, Math.floor(input.timeoutMs ?? 1_500)))
  const t0 = performance.now()
  try {
    const res = await fetchFn(`${ep.origin}/v1/infer/info`, {
      method: "GET",
      signal: AbortSignal.timeout(timeoutMs)
    })
    if (!res.ok) return null
    const raw = (await res.json()) as unknown
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
    const rec = raw as Record<string, unknown>
    if (rec["enabled"] !== true) return null
    const hostId = typeof rec["hostId"] === "string" && rec["hostId"].trim().length > 0
      ? rec["hostId"].trim()
      : `${input.source}:${input.hostname}`
    const models = Array.isArray(rec["models"]) ? rec["models"] : []
    const firstModel =
      models.length > 0 && typeof models[0] === "object" && models[0] !== null
        ? (models[0] as Record<string, unknown>)
        : null
    const rttMs = Math.round((performance.now() - t0) * 10) / 10
    return {
      hostId,
      hostLabel:
        typeof rec["label"] === "string" && rec["label"].trim().length > 0 && rec["label"] !== "openagents-host"
          ? rec["label"].trim()
          : input.fallbackLabel,
      hostname: input.hostname,
      os: input.os,
      source: input.source,
      baseUrl: ep.origin,
      transportKind: ep.targetClass === "tailnet_https" ? "tailscale_https" : "tailscale_direct",
      ...(input.tailnetIpv4 ? { tailnetIpv4: input.tailnetIpv4 } : {}),
      ...(input.tailnetIpv6 ? { tailnetIpv6: input.tailnetIpv6 } : {}),
      ...(input.magicDnsName ? { magicDnsName: input.magicDnsName } : {}),
      inferPort: input.inferPort,
      directP2p: input.directP2p,
      ...(input.derpRelay ? { derpRelay: input.derpRelay } : {}),
      rttMs,
      online: true,
      state: normalizeGatewayState(rec["state"]),
      backend: normalizeBackend(rec["backend"]),
      ...(typeof rec["gpuName"] === "string" && rec["gpuName"].trim().length > 0
        ? { gpuName: rec["gpuName"].trim() }
        : {}),
      ...(typeof rec["vramTotalGb"] === "number" && Number.isFinite(rec["vramTotalGb"])
        ? { vramTotalGb: rec["vramTotalGb"] }
        : {}),
      ...(typeof rec["vramFreeGb"] === "number" && Number.isFinite(rec["vramFreeGb"])
        ? { vramFreeGb: rec["vramFreeGb"] }
        : {}),
      activeModelId:
        typeof rec["activeModelId"] === "string" && rec["activeModelId"].trim().length > 0
          ? rec["activeModelId"].trim()
          : "qwen4-35b-a3b",
      contextTokens:
        typeof firstModel?.["contextTokens"] === "number" && Number.isFinite(firstModel["contextTokens"])
          ? Math.round(firstModel["contextTokens"])
          : 262_144,
      mtpReady: firstModel?.["mtpReady"] === true,
      visionReady: firstModel?.["visionReady"] === true,
      ...(typeof firstModel?.["measuredTokPerSec"] === "number" &&
      Number.isFinite(firstModel["measuredTokPerSec"])
        ? { measuredTokPerSec: firstModel["measuredTokPerSec"] }
        : {}),
      queueDepth:
        typeof rec["queueDepth"] === "number" && Number.isFinite(rec["queueDepth"])
          ? Math.max(0, Math.floor(rec["queueDepth"]))
          : 0,
      updatedAtMs: Date.now()
    }
  } catch {
    return null
  }
}

/**
 * Discovers connected Agent Q inference hosts across all 3 tiers (Tailscale zero-cloud,
 * enrolled DesktopHostPresence fleet, and explicit manual pins) and deduplicates by hostId/baseUrl.
 */
export const discoverConnectedInferenceHosts = async (
  opts: DiscoverInferenceHostsOptions = {}
): Promise<ReadonlyArray<DiscoveredInferenceHost>> => {
  const inferPort = opts.inferPort ?? DEFAULT_HOST_INFER_GATEWAY_PORT
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch
  const probeTimeoutMs = opts.probeTimeoutMs ?? 1_500
  const byKey = new Map<string, DiscoveredInferenceHost>()

  // Tier 1: Zero-cloud Tailscale peer discovery
  const tsRaw = opts.runTailscaleStatusJson
    ? await opts.runTailscaleStatusJson()
    : await readLocalTailscaleStatusJson()
  if (tsRaw) {
    const { peers } = parseSameOwnerTailscalePeers(tsRaw, opts.includeSelf === true)
    const probes = peers.map(async (peer) => {
      const ipv4 = peer.tailscaleIps.find((ip) => isTailscaleIpv4(ip))
      const ipv6 = peer.tailscaleIps.find((ip) => isTailscaleIpv6(ip))
      const baseUrl = ipv4
        ? `http://${ipv4}:${inferPort}`
        : ipv6
          ? `http://[${ipv6}]:${inferPort}`
          : null
      if (!baseUrl) return null
      return await probeRemoteInferenceGatewayInfo({
        baseUrl,
        fallbackLabel: peer.hostName,
        hostname: peer.hostName,
        os: peer.os,
        source: "tailscale",
        ...(ipv4 ? { tailnetIpv4: ipv4 } : {}),
        ...(ipv6 ? { tailnetIpv6: ipv6 } : {}),
        ...(peer.dnsName ? { magicDnsName: peer.dnsName } : {}),
        inferPort,
        directP2p: Boolean(peer.curAddr && peer.curAddr.length > 0),
        ...(peer.relay ? { derpRelay: peer.relay } : {}),
        fetchImpl,
        timeoutMs: probeTimeoutMs
      })
    })
    const results = await Promise.all(probes)
    for (const host of results) {
      if (host) {
        byKey.set(host.hostId, host)
      }
    }
  }

  // Tier 2: Enrolled account DesktopHostPresence fleet directory
  for (const fleetHost of opts.fleetHosts ?? []) {
    const tel = parseDesktopHostTelemetry(fleetHost.capabilities)
    const inf = fleetHost.inference
    const hasInfer = Boolean(inf?.enabled || tel.inferModel || fleetHost.capabilities.includes("infer"))
    if (!hasInfer) continue
    const ipv4 = fleetHost.tailnet?.ipv4 ?? tel.tailnetIpv4
    const port = fleetHost.tailnet?.inferPort ?? tel.tailnetInferPort ?? inferPort
    const httpsUrl = fleetHost.tailnet?.httpsServeUrl
    const candidateUrl = httpsUrl ?? (ipv4 ? `http://${ipv4}:${port}` : null)
    if (!candidateUrl) continue
    let ep: ReturnType<typeof resolvePsionicQwen4Endpoint>
    try {
      ep = resolvePsionicQwen4Endpoint(candidateUrl, { allowRemote: true })
    } catch {
      continue
    }
    const existing = byKey.get(fleetHost.id)
    if (existing) {
      // Enrich live Tailscale probe with fleet workspaceRoots & GPU summary
      byKey.set(fleetHost.id, {
        ...existing,
        hostLabel: fleetHost.label || existing.hostLabel,
        workspaceRoots: fleetHost.workspaceRoots,
        ...(existing.gpuName ? {} : tel.gpu?.name ? { gpuName: tel.gpu.name } : {})
      })
      continue
    }
    const firstModel = inf?.models[0]
    byKey.set(fleetHost.id, {
      hostId: fleetHost.id,
      hostLabel: fleetHost.label || fleetHost.hostname || fleetHost.id,
      hostname: fleetHost.hostname || fleetHost.label || fleetHost.id,
      os: fleetHost.platform || "unknown",
      source: "fleet",
      baseUrl: ep.origin,
      transportKind: ep.targetClass === "tailnet_https" ? "tailscale_https" : "tailscale_direct",
      ...(ipv4 ? { tailnetIpv4: ipv4 } : {}),
      ...(fleetHost.tailnet?.magicDnsName ? { magicDnsName: fleetHost.tailnet.magicDnsName } : {}),
      inferPort: port,
      directP2p: false,
      online: fleetHost.online,
      state: inf?.state ?? normalizeGatewayState(tel.inferState),
      backend: inf?.backend ?? tel.inferBackend ?? "none",
      ...(inf?.gpuName || tel.gpu?.name ? { gpuName: inf?.gpuName ?? tel.gpu?.name } : {}),
      ...(inf?.vramTotalGb !== undefined
        ? { vramTotalGb: inf.vramTotalGb }
        : tel.gpu?.vramGb !== undefined
          ? { vramTotalGb: tel.gpu.vramGb }
          : {}),
      ...(inf?.vramFreeGb !== undefined ? { vramFreeGb: inf.vramFreeGb } : {}),
      activeModelId: inf?.activeModelId ?? tel.inferModel ?? "qwen4-35b-a3b",
      contextTokens: firstModel?.contextTokens ?? tel.inferCtx ?? 262_144,
      mtpReady: firstModel?.mtpReady === true,
      visionReady: firstModel?.visionReady === true,
      ...(firstModel?.measuredTokPerSec !== undefined
        ? { measuredTokPerSec: firstModel.measuredTokPerSec }
        : tel.inferTokPerSec !== undefined
          ? { measuredTokPerSec: tel.inferTokPerSec }
          : {}),
      queueDepth: inf?.queueDepth ?? 0,
      workspaceRoots: fleetHost.workspaceRoots,
      updatedAtMs: fleetHost.updatedAtMs
    })
  }

  // Tier 3: Manual Tailscale / MagicDNS pins
  const manualProbes = (opts.manualEndpoints ?? []).map(async (pin) => {
    let parsed: URL
    try {
      parsed = new URL(pin.baseUrl)
    } catch {
      return null
    }
    const port = parsed.port ? Number.parseInt(parsed.port, 10) : parsed.protocol === "https:" ? 443 : inferPort
    return await probeRemoteInferenceGatewayInfo({
      baseUrl: pin.baseUrl,
      fallbackLabel: pin.label || parsed.hostname,
      hostname: parsed.hostname,
      os: "linux",
      source: "manual",
      ...(isTailscaleIpv4(parsed.hostname) ? { tailnetIpv4: parsed.hostname } : {}),
      ...(parsed.hostname.endsWith(".ts.net") ? { magicDnsName: parsed.hostname } : {}),
      inferPort: port,
      directP2p: true,
      fetchImpl,
      timeoutMs: probeTimeoutMs
    })
  })
  const manualResults = await Promise.all(manualProbes)
  for (const host of manualResults) {
    if (host && !byKey.has(host.hostId)) {
      byKey.set(host.hostId, host)
    }
  }

  return [...byKey.values()].sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1
    if (a.state === "ready" && b.state !== "ready") return -1
    if (b.state === "ready" && a.state !== "ready") return 1
    return (a.rttMs ?? 9999) - (b.rttMs ?? 9999)
  })
}
