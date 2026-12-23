// Firm reason: 6 (Electron main Mobile Pairing coordinator — `:49375` gateway attachment, PID/tunnel stability bracket, device revocation, and powerSaveBlocker #15042).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  DEFAULT_SERVICE_PORT_POSIX,
  readServiceRegistrationSync,
  resolveDefaultPsionicServiceDir,
  resolveDefaultServicePort,
  resolveServiceFilePath,
  startPairedNetworkGateway,
  type MintedPairingOffer,
  type PairedDeviceRecord,
  type PairingCandidateRouteKind,
  type StartedPairedGateway
} from "@openagentsinc/agent"
import { buildQrSvgSpec } from "@openagentsinc/shared/qr-unicode.ts"
import { powerSaveBlocker } from "electron"
import type { DesktopRuntime } from "./desktopRuntime.ts"

export interface MobilePairingRouteBadge {
  readonly kind: PairingCandidateRouteKind
  readonly label: string
  readonly url: string
}

export interface DesktopMobilePairingStateSnapshot {
  readonly ok: boolean
  readonly daemonRunning: boolean
  readonly daemonPid: number | null
  readonly serverId: string | null
  readonly daemonUrl: string | null
  readonly gatewayPort: number | null
  readonly hostName: string
  readonly confirmationCode: string
  readonly pairUri: string
  readonly expiresAt: string
  readonly qrViewBoxSize: number
  readonly qrPathData: string
  readonly routes: ReadonlyArray<MobilePairingRouteBadge>
  readonly devices: ReadonlyArray<PairedDeviceRecord>
  readonly keepAwake: boolean
  readonly stabilityRetries: number
  readonly error?: string | undefined
}

export interface DaemonTunnelStabilitySample {
  readonly pid: number
  readonly serverId: string
  readonly version?: string | undefined
  readonly daemonUrl: string
  readonly token: string
  readonly tunnelPublicUrl: string | null
}

function readActiveTunnelPublicUrlSync(serviceDir: string): string | null {
  try {
    const tunnelPath = path.join(serviceDir, "tunnel.json")
    if (!fs.existsSync(tunnelPath)) return null
    const parsed = JSON.parse(fs.readFileSync(tunnelPath, "utf8")) as {
      readonly publicUrl?: unknown
      readonly expiresAtMs?: unknown
    }
    if (typeof parsed.publicUrl !== "string" || !parsed.publicUrl.trim()) return null
    if (typeof parsed.expiresAtMs === "number" && parsed.expiresAtMs <= Date.now()) {
      return null
    }
    return parsed.publicUrl.trim()
  } catch {
    return null
  }
}

function readExistingServiceGatewayPortSync(
  serviceDir: string,
  expectedDaemonUrl: string
): number | null {
  try {
    const gwPath = path.join(serviceDir, "service-gateway.json")
    if (!fs.existsSync(gwPath)) return null
    const parsed = JSON.parse(fs.readFileSync(gwPath, "utf8")) as {
      readonly daemonUrl?: unknown
      readonly gatewayPort?: unknown
    }
    if (
      parsed.daemonUrl === expectedDaemonUrl &&
      typeof parsed.gatewayPort === "number" &&
      parsed.gatewayPort > 0
    ) {
      return parsed.gatewayPort
    }
  } catch {
    // Ignore missing/corrupt file
  }
  return null
}

function formatRouteBadgeLabel(kind: PairingCandidateRouteKind): string {
  switch (kind) {
    case "lan":
      return "Local network"
    case "tailscale":
      return "Tailscale"
    case "blind_tunnel":
      return "Tunnel"
    case "custom":
      return "Custom"
  }
}

const MAX_QR_UTF8_BYTES = 271

function selectCompactQrPayload(offer: MintedPairingOffer): string {
  if (Buffer.byteLength(offer.pairUri, "utf8") <= MAX_QR_UTF8_BYTES) {
    return offer.pairUri
  }
  const params = new URLSearchParams()
  params.set("c", offer.code)
  params.set("cc", offer.confirmationCode)
  if (offer.hostPublicKeySpki) {
    params.set("hk", offer.hostPublicKeySpki)
  }
  for (const cand of offer.candidateUrls) {
    const next = new URLSearchParams(params)
    next.append("u", cand.url)
    const trial = `psioniccode://pair?${next.toString()}`
    if (Buffer.byteLength(trial, "utf8") <= MAX_QR_UTF8_BYTES) {
      params.append("u", cand.url)
    }
  }
  const compactUri = `psioniccode://pair?${params.toString()}`
  if (Buffer.byteLength(compactUri, "utf8") <= MAX_QR_UTF8_BYTES) {
    return compactUri
  }
  if (offer.webConnectUrl && Buffer.byteLength(offer.webConnectUrl, "utf8") <= MAX_QR_UTF8_BYTES) {
    return offer.webConnectUrl
  }
  return `psioniccode://pair?c=${encodeURIComponent(offer.code)}&cc=${encodeURIComponent(offer.confirmationCode)}`
}

/**
 * Pure/injectable stability-bracketed pairing offer builder:
 * Samples `(pidBefore, tunnelRouteBefore)` -> mints QR + fetches devices ->
 * samples `(pidAfter, tunnelRouteAfter)`. Automatically retries if the daemon
 * restarted or the blind TLS tunnel rotated mid-flight so Desktop never renders
 * a dead QR code (`#15042`).
 */
export async function computeStableMobilePairingSnapshot(deps: {
  readonly sampleState: () => Promise<DaemonTunnelStabilitySample | null>
  readonly resolveGatewayPort: (sample: DaemonTunnelStabilitySample) => Promise<number>
  readonly mintOffer: (
    sample: DaemonTunnelStabilitySample,
    gatewayPort: number
  ) => Promise<MintedPairingOffer>
  readonly listDevices: (
    sample: DaemonTunnelStabilitySample
  ) => Promise<ReadonlyArray<PairedDeviceRecord>>
  readonly keepAwake: boolean
  readonly maxAttempts?: number | undefined
}): Promise<DesktopMobilePairingStateSnapshot> {
  const maxAttempts = Math.max(1, Math.min(5, deps.maxAttempts ?? 3))
  let retries = 0

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const before = await deps.sampleState()
    if (!before) {
      return {
        ok: false,
        daemonRunning: false,
        daemonPid: null,
        serverId: null,
        daemonUrl: null,
        gatewayPort: null,
        hostName: os.hostname(),
        confirmationCode: "",
        pairUri: "",
        expiresAt: "",
        qrViewBoxSize: 0,
        qrPathData: "",
        routes: [],
        devices: [],
        keepAwake: deps.keepAwake,
        stabilityRetries: retries,
        error: "Local daemon unavailable"
      }
    }

    const gatewayPort = await deps.resolveGatewayPort(before)
    const [offer, devices] = await Promise.all([
      deps.mintOffer(before, gatewayPort),
      deps.listDevices(before)
    ])
    const after = await deps.sampleState()

    const isStable =
      after !== null &&
      before.pid === after.pid &&
      before.tunnelPublicUrl === after.tunnelPublicUrl

    if (!isStable && attempt + 1 < maxAttempts) {
      retries += 1
      continue
    }

    const qrSpec = buildQrSvgSpec(selectCompactQrPayload(offer), 2)
    const seenKinds = new Set<string>()
    const routes: Array<MobilePairingRouteBadge> = []
    for (const cand of offer.candidateUrls) {
      const key = `${cand.kind}:${cand.url}`
      if (seenKinds.has(key)) continue
      seenKinds.add(key)
      routes.push({
        kind: cand.kind,
        label: formatRouteBadgeLabel(cand.kind),
        url: cand.url
      })
    }

    return {
      ok: true,
      daemonRunning: true,
      daemonPid: (after ?? before).pid,
      serverId: (after ?? before).serverId,
      daemonUrl: (after ?? before).daemonUrl,
      gatewayPort,
      hostName: offer.hostName,
      confirmationCode: offer.confirmationCode,
      pairUri: offer.pairUri,
      expiresAt: offer.expiresAt,
      qrViewBoxSize: qrSpec.viewBoxSize,
      qrPathData: qrSpec.pathData,
      routes,
      devices,
      keepAwake: deps.keepAwake,
      stabilityRetries: retries
    }
  }

  return {
    ok: false,
    daemonRunning: false,
    daemonPid: null,
    serverId: null,
    daemonUrl: null,
    gatewayPort: null,
    hostName: os.hostname(),
    confirmationCode: "",
    pairUri: "",
    expiresAt: "",
    qrViewBoxSize: 0,
    qrPathData: "",
    routes: [],
    devices: [],
    keepAwake: deps.keepAwake,
    stabilityRetries: retries,
    error: "Daemon restarted during pairing refresh"
  }
}

interface OwnedDesktopGatewayEntry {
  readonly daemonUrl: string
  readonly token: string
  readonly gateway: StartedPairedGateway
}

let ownedGatewayEntry: OwnedDesktopGatewayEntry | null = null
let mobilePairingBlockerId: number | null = null
let cachedOfferState: {
  readonly daemonPid: number
  readonly tunnelPublicUrl: string | null
  readonly gatewayPort: number
  readonly offer: MintedPairingOffer
} | null = null

export function isMobilePairingKeepAwakeActive(): boolean {
  if (mobilePairingBlockerId === null) return false
  if (powerSaveBlocker && typeof powerSaveBlocker.isStarted === "function") {
    return powerSaveBlocker.isStarted(mobilePairingBlockerId)
  }
  return true
}

export function setMobilePairingKeepAwake(enabled: boolean): boolean {
  if (enabled) {
    if (!isMobilePairingKeepAwakeActive()) {
      if (powerSaveBlocker && typeof powerSaveBlocker.start === "function") {
        mobilePairingBlockerId = powerSaveBlocker.start("prevent-app-suspension")
      } else {
        mobilePairingBlockerId = 1
      }
    }
    return isMobilePairingKeepAwakeActive()
  }
  if (mobilePairingBlockerId !== null) {
    try {
      if (
        powerSaveBlocker &&
        typeof powerSaveBlocker.isStarted === "function" &&
        typeof powerSaveBlocker.stop === "function" &&
        powerSaveBlocker.isStarted(mobilePairingBlockerId)
      ) {
        powerSaveBlocker.stop(mobilePairingBlockerId)
      }
    } catch {
      // Best-effort cleanup
    }
    mobilePairingBlockerId = null
  }
  return false
}

export async function closeDesktopMobilePairingResources(): Promise<void> {
  setMobilePairingKeepAwake(false)
  cachedOfferState = null
  const cur = ownedGatewayEntry
  ownedGatewayEntry = null
  if (cur) {
    await cur.gateway.close().catch(() => undefined)
  }
}

async function resolveActiveDaemonSample(
  rt: DesktopRuntime,
  fetchImpl: typeof fetch = fetch
): Promise<{
  readonly sample: DaemonTunnelStabilitySample
  readonly serviceDir: string
} | null> {
  const serviceDir = resolveDefaultPsionicServiceDir()
  const serviceFilePath = resolveServiceFilePath({ serviceDir })
  const reg = readServiceRegistrationSync(serviceFilePath)
  const conn = rt.psionicServerAttachment?.getConnection()
  const candidateUrl = reg?.url ?? conn?.url
  const candidateToken = reg?.token ?? conn?.token
  if (!candidateUrl || !candidateToken) return null

  try {
    const res = await fetchImpl(`${candidateUrl}/api/health`, {
      headers: {
        authorization: `Bearer ${candidateToken}`,
        connection: "close"
      },
      signal: AbortSignal.timeout(2_500)
    })
    if (!res.ok) return null
    const health = (await res.json()) as {
      readonly id?: string
      readonly pid?: number
      readonly version?: string
    }
    const resolvedVersion =
      typeof health.version === "string" && health.version.length > 0
        ? health.version
        : reg?.version
    return {
      serviceDir,
      sample: {
        pid: typeof health.pid === "number" ? health.pid : (reg?.pid ?? process.pid),
        serverId: typeof health.id === "string" ? health.id : (reg?.id ?? ""),
        ...(resolvedVersion ? { version: resolvedVersion } : {}),
        daemonUrl: candidateUrl,
        token: candidateToken,
        tunnelPublicUrl: readActiveTunnelPublicUrlSync(serviceDir)
      }
    }
  } catch {
    return null
  }
}

async function ensureGatewayForSample(
  rt: DesktopRuntime,
  sample: DaemonTunnelStabilitySample,
  serviceDir: string,
  fetchImpl: typeof fetch = fetch
): Promise<number> {
  const serviceGwPort = readExistingServiceGatewayPortSync(serviceDir, sample.daemonUrl)
  if (serviceGwPort !== null) {
    try {
      const probe = await fetchImpl(`http://127.0.0.1:${serviceGwPort}/api/health`, {
        headers: {
          authorization: `Bearer ${sample.token}`,
          connection: "close"
        },
        signal: AbortSignal.timeout(1_500)
      })
      if (probe.ok) return serviceGwPort
    } catch {
      // Fall through to owned gateway
    }
  }

  if (
    ownedGatewayEntry &&
    ownedGatewayEntry.daemonUrl === sample.daemonUrl &&
    ownedGatewayEntry.token === sample.token
  ) {
    return ownedGatewayEntry.gateway.port
  }

  if (ownedGatewayEntry) {
    const prev = ownedGatewayEntry
    ownedGatewayEntry = null
    await prev.gateway.close().catch(() => undefined)
  }

  const forwardHandler = async (request: Request): Promise<Response> => {
    const parsed = new URL(request.url, "http://127.0.0.1")
    const targetUrl = `${sample.daemonUrl}${parsed.pathname}${parsed.search}`
    return await fetchImpl(new Request(targetUrl, request), { redirect: "manual" })
  }

  const serverId = sample.serverId.trim() || `srv_${sample.pid}`
  const hostName = os.hostname()
  let daemonPort: number | undefined
  try {
    const parsedPort = Number.parseInt(new URL(sample.daemonUrl).port, 10)
    if (Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535) {
      daemonPort = parsedPort
    }
  } catch {
    daemonPort = undefined
  }
  const mdnsConfig = {
    serverId,
    ...(sample.version ? { version: sample.version } : {}),
    hostName
  }

  const desiredPort = resolveDefaultServicePort()
  let gateway: StartedPairedGateway
  try {
    gateway = await startPairedNetworkGateway({
      handler: forwardHandler,
      masterSecret: sample.token,
      port: desiredPort,
      ...(daemonPort !== undefined ? { daemonPort } : {}),
      mdns: mdnsConfig
    })
  } catch {
    gateway = await startPairedNetworkGateway({
      handler: forwardHandler,
      masterSecret: sample.token,
      port: 0,
      ...(daemonPort !== undefined ? { daemonPort } : {}),
      mdns: mdnsConfig
    })
  }

  ownedGatewayEntry = {
    daemonUrl: sample.daemonUrl,
    token: sample.token,
    gateway
  }
  rt.psionicServerAttachment?.registerMcpCloser(() => closeDesktopMobilePairingResources())
  return gateway.port
}

export async function getDesktopMobilePairingState(
  rt: DesktopRuntime,
  options?: {
    readonly refreshOffer?: boolean | undefined
    readonly fetchImpl?: typeof fetch | undefined
  }
): Promise<DesktopMobilePairingStateSnapshot> {
  const fetchImpl = options?.fetchImpl ?? fetch
  const forceRefresh = options?.refreshOffer === true
  let latestServiceDir = resolveDefaultPsionicServiceDir()

  return await computeStableMobilePairingSnapshot({
    keepAwake: isMobilePairingKeepAwakeActive(),
    sampleState: async () => {
      const resolved = await resolveActiveDaemonSample(rt, fetchImpl)
      if (!resolved) return null
      latestServiceDir = resolved.serviceDir
      return resolved.sample
    },
    resolveGatewayPort: async (sample) =>
      await ensureGatewayForSample(rt, sample, latestServiceDir, fetchImpl),
    mintOffer: async (sample, gatewayPort) => {
      if (
        !forceRefresh &&
        cachedOfferState &&
        cachedOfferState.daemonPid === sample.pid &&
        cachedOfferState.tunnelPublicUrl === sample.tunnelPublicUrl &&
        cachedOfferState.gatewayPort === gatewayPort &&
        cachedOfferState.offer.expiresAtMs - Date.now() > 30_000
      ) {
        return cachedOfferState.offer
      }
      const res = await fetchImpl(`${sample.daemonUrl}/api/pair`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${sample.token}`,
          "content-type": "application/json",
          connection: "close"
        },
        body: JSON.stringify({
          port: gatewayPort || DEFAULT_SERVICE_PORT_POSIX,
          ...(sample.tunnelPublicUrl ? { tunnelPublicUrl: sample.tunnelPublicUrl } : {})
        }),
        signal: AbortSignal.timeout(4_000)
      })
      if (!res.ok) {
        throw new Error(`Pairing offer HTTP ${res.status}`)
      }
      const offer = (await res.json()) as MintedPairingOffer
      cachedOfferState = {
        daemonPid: sample.pid,
        tunnelPublicUrl: sample.tunnelPublicUrl,
        gatewayPort,
        offer
      }
      return offer
    },
    listDevices: async (sample) => {
      const res = await fetchImpl(`${sample.daemonUrl}/api/pair/devices`, {
        headers: {
          authorization: `Bearer ${sample.token}`,
          connection: "close"
        },
        signal: AbortSignal.timeout(3_000)
      })
      if (!res.ok) return []
      const body = (await res.json()) as { readonly devices?: ReadonlyArray<PairedDeviceRecord> }
      return body.devices ?? []
    }
  })
}

export async function revokeDesktopMobilePairedDevice(
  rt: DesktopRuntime,
  deviceId: string,
  fetchImpl: typeof fetch = fetch
): Promise<{
  readonly ok: boolean
  readonly revoked: boolean
  readonly devices: ReadonlyArray<PairedDeviceRecord>
}> {
  const cleanId = deviceId.trim()
  if (!cleanId) {
    return { ok: false, revoked: false, devices: [] }
  }
  const resolved = await resolveActiveDaemonSample(rt, fetchImpl)
  if (!resolved) {
    return { ok: false, revoked: false, devices: [] }
  }
  const res = await fetchImpl(`${resolved.sample.daemonUrl}/api/pair/revoke`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${resolved.sample.token}`,
      "content-type": "application/json",
      connection: "close"
    },
    body: JSON.stringify({ deviceId: cleanId }),
    signal: AbortSignal.timeout(3_000)
  })
  const listRes = await fetchImpl(`${resolved.sample.daemonUrl}/api/pair/devices`, {
    headers: {
      authorization: `Bearer ${resolved.sample.token}`,
      connection: "close"
    },
    signal: AbortSignal.timeout(3_000)
  })
  const listBody = listRes.ok
    ? ((await listRes.json()) as { readonly devices?: ReadonlyArray<PairedDeviceRecord> })
    : { devices: [] }
  return {
    ok: res.ok,
    revoked: res.ok,
    devices: listBody.devices ?? []
  }
}
