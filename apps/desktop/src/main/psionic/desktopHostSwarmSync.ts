// Firm reason: 6 (Desktop host heartbeat & sanitized BEP 52 swarmSummary Convex sync with ~3s debounce #14372).
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  sanitizeDesktopHostSwarmBasename,
  sanitizeDesktopHostSwarmHash,
  sanitizeDesktopHostSwarmId,
  sanitizeDesktopHostSwarmSummary,
  type DesktopHostInferenceBackend,
  type DesktopHostInferenceModelSummary,
  type DesktopHostInferenceState,
  type DesktopHostInferenceSummary,
  type DesktopHostPresence,
  type DesktopHostSwarmEdition,
  type DesktopHostSwarmSourceMix,
  type DesktopHostSwarmSummary,
  type DesktopHostSwarmTorrentRow,
  type DesktopHostSwarmTorrentState
} from "@openagentsinc/shared/desktop-host.ts"
import type {
  LocalModelDownloadSnapshot,
  LocalModelSnapshot,
  SwarmTorrentRowSnapshot
} from "@openagentsinc/shared/electron-bridge.ts"
import { isSmokeExitEnabled } from "../smoke/smokeEnv.ts"

export const SWARM_SUMMARY_FILENAME = "swarm-summary.json" as const
export const DEFAULT_DESKTOP_HOST_LOCAL_KV_RESERVE_PCT = 35 as const
const DEFAULT_DEBOUNCE_MS = 3_000
const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000
const REQUEST_TIMEOUT_MS = 10_000

export interface DesktopHostActiveTierCounts {
  readonly local: number
  readonly trusted: number
  readonly mesh: number
}

export interface DesktopHostPylonReadiness {
  readonly earnEnabled: boolean
  readonly paused: boolean
  readonly onlyOnAc: boolean
  readonly onAcPower: boolean
  readonly localKvReservePct: number
  readonly oaciReady: boolean
  readonly activeTierCounts: DesktopHostActiveTierCounts
  readonly ctxTokens: number
  readonly measuredTokPerSec?: number | undefined
}

export interface DesktopHostGatewayPylonTelemetry {
  readonly earnEnabled?: boolean | undefined
  readonly paused?: boolean | undefined
  readonly onlyOnAc?: boolean | undefined
  readonly onAcPower?: boolean | undefined
  readonly localKvReservePct?: number | undefined
  readonly oaciReady?: boolean | undefined
  readonly queueDepth?: number | undefined
  readonly activeTierCounts?: Partial<DesktopHostActiveTierCounts> | undefined
  readonly measuredTokPerSec?: number | undefined
}

const clampReservePct = (raw: unknown): number => {
  const n = typeof raw === "number" ? raw : Number(raw)
  if (!Number.isFinite(n)) return DEFAULT_DESKTOP_HOST_LOCAL_KV_RESERVE_PCT
  return Math.max(10, Math.min(80, Math.round(n)))
}

const clampTierCount = (raw: unknown): number => {
  const n = typeof raw === "number" ? raw : Number(raw)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

export function projectDesktopHostPylonReadiness(
  snapshot: LocalModelSnapshot,
  gateway?: DesktopHostGatewayPylonTelemetry
): DesktopHostPylonReadiness {
  const earnEnabled = Boolean(gateway?.earnEnabled)
  const paused = Boolean(gateway?.paused)
  const onlyOnAc = gateway?.onlyOnAc ?? true
  const onAcPower = gateway?.onAcPower ?? !(snapshot.swarmSeeding?.pausedOnBattery ?? false)
  const serverRunning = snapshot.server.state === "ready"
  const ctxTokens = Math.max(
    4_096,
    Math.floor(
      snapshot.server.ctx ?? snapshot.effectiveContextTokens ?? snapshot.contextTokens ?? 32_768
    )
  )
  const telemetryTps = snapshot.telemetry?.decodeTokPerSec
  const rawTps = gateway?.measuredTokPerSec ?? telemetryTps
  const measuredTokPerSec =
    typeof rawTps === "number" && Number.isFinite(rawTps) && rawTps > 0
      ? Math.round(rawTps * 10) / 10
      : undefined
  const activeTierCounts: DesktopHostActiveTierCounts = {
    local: clampTierCount(gateway?.activeTierCounts?.local),
    trusted: clampTierCount(gateway?.activeTierCounts?.trusted),
    mesh: clampTierCount(gateway?.activeTierCounts?.mesh)
  }
  const oaciReady =
    gateway?.oaciReady !== undefined
      ? Boolean(gateway.oaciReady)
      : serverRunning && earnEnabled && !paused && (!onlyOnAc || onAcPower)
  return {
    earnEnabled,
    paused,
    onlyOnAc,
    onAcPower,
    localKvReservePct: clampReservePct(gateway?.localKvReservePct),
    oaciReady,
    activeTierCounts,
    ctxTokens,
    ...(measuredTokPerSec !== undefined ? { measuredTokPerSec } : {})
  }
}

export function projectLocalModelToDesktopInferenceSummary(
  snapshot: LocalModelSnapshot,
  gateway?: DesktopHostGatewayPylonTelemetry,
  nowMs = Date.now()
): DesktopHostInferenceSummary {
  const hw = snapshot.hardware
  const backend: DesktopHostInferenceBackend =
    hw.backend === "metal" || hw.backend === "cuda" ? hw.backend : "none"
  const pylon = projectDesktopHostPylonReadiness(snapshot, gateway)
  const totalActive =
    pylon.activeTierCounts.local + pylon.activeTierCounts.trusted + pylon.activeTierCounts.mesh
  let state: DesktopHostInferenceState = "stopped"
  if (snapshot.server.state === "starting") {
    state = "starting"
  } else if (snapshot.server.state === "failed") {
    state = "error"
  } else if (snapshot.server.state === "ready") {
    state = totalActive > 0 ? "busy" : "ready"
  }

  const readyVariants = snapshot.variants.filter((v) => v.installed || v.state === "ready")
  const models: Array<DesktopHostInferenceModelSummary> = readyVariants.map((v) => ({
    id: "qwen4-35b-a3b",
    variantId: sanitizeDesktopHostSwarmBasename(v.id, "qwen4-35b-a3b-q4km").slice(0, 96),
    displayName: v.name.slice(0, 96),
    ...(v.quantization ? { quantization: v.quantization.slice(0, 32) } : {}),
    contextTokens: pylon.ctxTokens,
    mtpReady: Boolean(snapshot.dspark.active || snapshot.server.dsparkActive),
    visionReady: false,
    ...(pylon.measuredTokPerSec !== undefined
      ? { measuredTokPerSec: pylon.measuredTokPerSec }
      : {})
  }))

  const cleanGpuName = hw.deviceName
    ? sanitizeDesktopHostSwarmBasename(hw.deviceName, "").slice(0, 96)
    : ""

  return {
    enabled: hw.supported && models.length > 0,
    state,
    backend,
    ...(cleanGpuName ? { gpuName: cleanGpuName } : {}),
    ...(hw.gpuVramTotalGB > 0 ? { vramTotalGb: Math.round(hw.gpuVramTotalGB * 10) / 10 } : {}),
    ...(snapshot.activeVariantId ? { activeModelId: "qwen4-35b-a3b" } : {}),
    queueDepth: Math.max(0, Math.floor(gateway?.queueDepth ?? 0)),
    models,
    updatedAtMs: Math.max(0, Math.floor(nowMs))
  }
}

export function deriveDesktopHostCapabilities(
  snapshot: LocalModelSnapshot,
  pylon: DesktopHostPylonReadiness
): Array<string> {
  const caps = ["local_swarm"]
  const hasReadyVariant = snapshot.variants.some((v) => v.installed || v.state === "ready")
  if (snapshot.hardware.supported && (hasReadyVariant || snapshot.server.state === "ready")) {
    caps.push("local_infer")
  }
  if (pylon.oaciReady) {
    caps.push("pylon_oaci_s1")
  }
  return caps
}

export function projectLocalModelToDesktopHostPresence(input: {
  readonly snapshot: LocalModelSnapshot
  readonly accountId: string
  readonly daemonVersion: string
  readonly hostId?: string | undefined
  readonly hostLabel?: string | undefined
  readonly hostname?: string | undefined
  readonly platform?: string | undefined
  readonly arch?: string | undefined
  readonly gatewayTelemetry?: DesktopHostGatewayPylonTelemetry | undefined
  readonly nowMs?: number | undefined
}): DesktopHostPresence & { readonly pylon: DesktopHostPylonReadiness } {
  const nowMs = Math.max(0, Math.floor(input.nowMs ?? Date.now()))
  const ident = deriveDesktopHostIdentity({
    hostname: input.hostname,
    platform: input.platform,
    arch: input.arch,
    deviceName: input.snapshot.hardware.deviceName
  })
  const swarmSummary = projectLocalModelToDesktopSwarmSummary(input.snapshot, nowMs)
  const pylon = projectDesktopHostPylonReadiness(input.snapshot, input.gatewayTelemetry)
  const inference = projectLocalModelToDesktopInferenceSummary(
    input.snapshot,
    input.gatewayTelemetry,
    nowMs
  )
  const capabilities = deriveDesktopHostCapabilities(input.snapshot, pylon)
  const diskFreeGb =
    input.snapshot.hardware.freeDiskBytes > 0
      ? Math.round((input.snapshot.hardware.freeDiskBytes / 1_073_741_824) * 10) / 10
      : undefined
  return {
    id: input.hostId ?? ident.hostId,
    accountId: input.accountId,
    label: input.hostLabel ?? ident.hostLabel,
    hostname: input.hostname ?? ident.cleanHostname,
    platform: input.platform ?? process.platform,
    arch: input.arch ?? process.arch,
    generation: 1,
    epoch: 1,
    workspaceRoots: [],
    capabilities,
    online: true,
    lastSeenMs: nowMs,
    updatedAtMs: nowMs,
    activeGrants: [],
    daemonVersion: input.daemonVersion.trim().slice(0, 64),
    ...(diskFreeGb !== undefined ? { diskFreeGb } : {}),
    swarmSummary,
    inference,
    pylon
  }
}

const deriveRowSourceMix = (row: SwarmTorrentRowSnapshot): DesktopHostSwarmSourceMix => {
  const lan = row.lanBytes || 0
  const swarm = row.swarmBytes || 0
  const hf = row.hfBytes || 0
  if (hf > 0 && (swarm > 0 || lan > 0)) return "swarm+hf"
  if (hf > 0 && swarm === 0 && lan === 0) return "hf"
  if (
    (lan > 0 && swarm <= lan && hf === 0) ||
    (row.lanPeers > 0 && row.connectedPeers > 0 && row.lanPeers >= row.connectedPeers && hf === 0)
  ) {
    return "lan"
  }
  return "swarm"
}

const mapDownloadSourceMix = (
  src: LocalModelDownloadSnapshot["source"]
): DesktopHostSwarmSourceMix => {
  if (src === "lan") return "lan"
  if (src === "swarm+hf") return "swarm+hf"
  if (src === "huggingface") return "hf"
  return "swarm"
}

export function projectLocalModelToDesktopSwarmSummary(
  snapshot: LocalModelSnapshot,
  nowMs = Date.now()
): DesktopHostSwarmSummary {
  const sw = snapshot.swarmSeeding
  const rawTorrents = sw?.torrents ?? []
  const mappedRows: Array<DesktopHostSwarmTorrentRow> = rawTorrents.map((row, idx) => {
    const btmh = sanitizeDesktopHostSwarmHash(row.btmh, 64)
    const btih = sanitizeDesktopHostSwarmHash(row.btih, 40)
    const piecesRoot = sanitizeDesktopHostSwarmHash(row.piecesRoot, 64)
    const id = sanitizeDesktopHostSwarmId(row.id, btmh, btih, idx)
    const displayName = sanitizeDesktopHostSwarmBasename(
      row.displayName || row.filePath,
      id
    )
    const edition: DesktopHostSwarmEdition =
      row.edition === "v1" || row.edition === "v2" || row.edition === "hybrid"
        ? row.edition
        : "v2"
    const state: DesktopHostSwarmTorrentState =
      row.state === "downloading" ||
      row.state === "seeding" ||
      row.state === "verifying" ||
      row.state === "paused" ||
      row.state === "error"
        ? row.state
        : "seeding"
    const merkleVerified =
      row.totalBytes > 0 &&
      row.verifiedBytes >= row.totalBytes &&
      Boolean(piecesRoot || btmh)

    return {
      id,
      displayName,
      edition,
      state,
      totalBytes: Math.max(0, Math.floor(row.totalBytes || 0)),
      verifiedBytes: Math.max(0, Math.floor(row.verifiedBytes || 0)),
      downloadBytesPerSec: Math.max(0, Math.floor(row.downloadBytesPerSec || 0)),
      uploadBytesPerSec: Math.max(0, Math.floor(row.uploadBytesPerSec || 0)),
      uploadedBytes: Math.max(0, Math.floor(row.uploadedBytes || 0)),
      seeders: Math.max(0, Math.floor(row.seeders || 0)),
      connectedPeers: Math.max(0, Math.floor(row.connectedPeers || 0)),
      sourceMix: deriveRowSourceMix(row),
      ...(btmh ? { btmh } : {}),
      ...(btih ? { btih } : {}),
      ...(piecesRoot ? { piecesRoot } : {}),
      ...(row.pieceCount > 0 ? { pieceCount: Math.floor(row.pieceCount) } : {}),
      merkleVerified
    }
  })

  const dl = snapshot.download
  if (dl.active && (dl.phase === "downloading" || dl.phase === "verifying")) {
    const matchedVariant = snapshot.variants.find((v) => v.id === dl.variantId)
    const candidateName = sanitizeDesktopHostSwarmBasename(
      matchedVariant?.fileName || dl.variantId || "local-model.gguf",
      "local-model.gguf"
    )
    const alreadyPresent = mappedRows.some(
      (r) =>
        (r.state === "downloading" || r.state === "verifying") &&
        r.displayName.toLowerCase() === candidateName.toLowerCase()
    )
    if (!alreadyPresent) {
      mappedRows.push({
        id: sanitizeDesktopHostSwarmId(dl.variantId, undefined, undefined, mappedRows.length),
        displayName: candidateName,
        edition: "v2",
        state: dl.phase === "verifying" ? "verifying" : "downloading",
        totalBytes: Math.max(0, Math.floor(dl.totalBytes || 0)),
        verifiedBytes: Math.max(0, Math.floor(dl.downloadedBytes || 0)),
        downloadBytesPerSec: Math.max(0, Math.floor(dl.bytesPerSec || 0)),
        uploadBytesPerSec: 0,
        uploadedBytes: 0,
        seeders: Math.max(0, Math.floor(dl.seeders ?? 0)),
        connectedPeers: Math.max(0, Math.floor(dl.connectedPeers ?? 0)),
        sourceMix: mapDownloadSourceMix(dl.source),
        merkleVerified: false
      })
    }
  }

  const downloadingCount = mappedRows.filter(
    (r) => r.state === "downloading" || r.state === "verifying"
  ).length
  const seedingCount = mappedRows.filter((r) => r.state === "seeding").length
  const trackers = sw?.trackers ?? []
  const trackersOk = trackers.filter((t) => t.status === "ok").length
  const trackersTotal = trackers.length
  const rowDownloadBps = mappedRows.reduce((acc, r) => acc + r.downloadBytesPerSec, 0)
  const downloadBytesPerSec = Math.max(
    Math.floor(sw?.downloadBytesPerSec ?? 0),
    rowDownloadBps
  )
  const rawDiscovery = sw?.discovery as
    | (NonNullable<typeof sw>["discovery"] & { readonly nipPylonPeerHits?: number })
    | undefined

  const rawSummary: DesktopHostSwarmSummary = {
    enabled: sw?.enabled ?? false,
    pausedOnBattery: sw?.pausedOnBattery ?? false,
    pausedAll: sw?.pausedAll ?? false,
    activeTorrents: Math.max(sw?.activeTorrents ?? 0, mappedRows.length),
    downloadingCount,
    seedingCount,
    connectedPeers: Math.max(
      sw?.connectedPeers ?? 0,
      dl.active ? (dl.connectedPeers ?? 0) : 0
    ),
    lanPeers: Math.max(sw?.lanPeers ?? 0, dl.active ? (dl.lanPeers ?? 0) : 0),
    downloadBytesPerSec,
    uploadBytesPerSec: Math.max(0, Math.floor(sw?.uploadBytesPerSec ?? 0)),
    uploadedBytesTotal: Math.max(0, Math.floor(sw?.uploadedBytesTotal ?? 0)),
    listenPort: Math.max(0, Math.floor(sw?.listenPort ?? 0)),
    dhtNodes: Math.max(0, Math.floor(rawDiscovery?.dhtNodes ?? 0)),
    lsdPeerHits: Math.max(0, Math.floor(rawDiscovery?.lsdPeerHits ?? 0)),
    ...(typeof rawDiscovery?.nipPylonPeerHits === "number"
      ? { nipPylonPeerHits: Math.max(0, Math.floor(rawDiscovery.nipPylonPeerHits)) }
      : {}),
    trackersOk,
    trackersTotal,
    updatedAtMs: Math.max(0, Math.floor(nowMs)),
    torrents: mappedRows
  }

  return sanitizeDesktopHostSwarmSummary(rawSummary) ?? rawSummary
}

export function deriveDesktopHostIdentity(opts?: {
  readonly hostname?: string | undefined
  readonly platform?: string | undefined
  readonly arch?: string | undefined
  readonly deviceName?: string | null | undefined
}): {
  readonly hostId: string
  readonly hostLabel: string
  readonly cleanHostname: string
} {
  const rawHost = (opts?.hostname ?? os.hostname() ?? "desktop").trim()
  const cleanHostname = sanitizeDesktopHostSwarmBasename(
    rawHost.replace(/\.local$/i, ""),
    "desktop"
  ).slice(0, 64)
  const platform = (opts?.platform ?? process.platform).trim()
  const arch = (opts?.arch ?? process.arch).trim()
  const digest = createHash("sha256")
    .update(`oa-desktop-host:v1:${cleanHostname.toLowerCase()}:${platform}:${arch}`)
    .digest("hex")
    .slice(0, 24)
  const hostId = `host-${digest}`
  const cleanDevice = opts?.deviceName
    ? sanitizeDesktopHostSwarmBasename(opts.deviceName, "").slice(0, 36)
    : ""
  const hostLabel = cleanDevice
    ? `${cleanHostname} (${cleanDevice})`.slice(0, 80)
    : cleanHostname.slice(0, 80)
  return { hostId, hostLabel, cleanHostname }
}

export function writeSanitizedSwarmSummaryFile(
  modelsRootDir: string | null | undefined,
  summary: DesktopHostSwarmSummary
): void {
  if (!modelsRootDir || typeof modelsRootDir !== "string") return
  try {
    if (!fs.existsSync(modelsRootDir)) return
    const targetPath = path.join(modelsRootDir, SWARM_SUMMARY_FILENAME)
    const tmpPath = `${targetPath}.tmp-${process.pid}`
    fs.writeFileSync(tmpPath, JSON.stringify(summary), { mode: 0o600 })
    fs.renameSync(tmpPath, targetPath)
  } catch {
    // Non-fatal best-effort mirror for standalone desktop-host-bridge processes.
  }
}

export interface DesktopHostSwarmSyncAuthPort {
  readonly currentSession: {
    readonly accountId: string
    readonly email: string
    readonly label: string
  } | null
  readonly getSyncToken: (forceRefresh: boolean) => Promise<Record<string, unknown>>
  readonly onSessionChange: (
    listener: (
      session: {
        readonly accountId: string
        readonly email: string
        readonly label: string
      } | null
    ) => void
  ) => () => void
}

export interface DesktopHostSwarmSyncOptions {
  readonly authManager: DesktopHostSwarmSyncAuthPort
  readonly getSnapshot: () => LocalModelSnapshot
  readonly isLocalOnlyMode: () => boolean
  readonly getAppVersion: () => string
  readonly getGatewayTelemetry?: (() => DesktopHostGatewayPylonTelemetry | undefined) | undefined
  readonly summaryFileDir?: (() => string | null) | undefined
  readonly enabled?: boolean | undefined
  readonly hostId?: string | undefined
  readonly hostLabel?: string | undefined
  readonly hostname?: string | undefined
  readonly platform?: string | undefined
  readonly arch?: string | undefined
  readonly debounceMs?: number | undefined
  readonly heartbeatIntervalMs?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly logWarn?: ((msg: string) => void) | undefined
}

const computeSwarmFingerprint = (summary: DesktopHostSwarmSummary): string => {
  const { updatedAtMs: _ignored, ...rest } = summary
  return JSON.stringify(rest)
}

export class DesktopHostSwarmSync {
  private readonly opts: DesktopHostSwarmSyncOptions
  private readonly enabled: boolean
  private readonly debounceMs: number
  private readonly heartbeatIntervalMs: number
  private readonly fetchImpl: typeof fetch
  private unsubSession: (() => void) | null = null
  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private inFlight = false
  private pendingPush = false
  private disposed = false
  private lastPushedFingerprint = ""

  constructor(opts: DesktopHostSwarmSyncOptions) {
    this.opts = opts
    this.enabled =
      opts.enabled ??
      (!isSmokeExitEnabled() &&
        process.env["NODE_ENV"] !== "test" &&
        process.env["VITEST"] !== "true")
    this.debounceMs = Math.max(250, Math.floor(opts.debounceMs ?? DEFAULT_DEBOUNCE_MS))
    this.heartbeatIntervalMs = Math.max(
      5_000,
      Math.floor(opts.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS)
    )
    this.fetchImpl = opts.fetchImpl ?? fetch
  }

  start(): void {
    if (!this.enabled || this.disposed) return
    if (!this.unsubSession) {
      this.unsubSession = this.opts.authManager.onSessionChange((session) => {
        if (this.disposed) return
        if (session && !this.opts.isLocalOnlyMode()) {
          this.ensurePeriodicTimer()
          void this.pushNow()
        } else {
          this.clearTimers()
          this.lastPushedFingerprint = ""
        }
      })
    }
    if (this.opts.authManager.currentSession && !this.opts.isLocalOnlyMode()) {
      this.ensurePeriodicTimer()
      void this.pushNow()
    }
  }

  notifySwarmChanged(): void {
    const snap = this.opts.getSnapshot()
    const summary = projectLocalModelToDesktopSwarmSummary(snap)
    const dir = this.opts.summaryFileDir?.() ?? null
    if (dir) {
      writeSanitizedSwarmSummaryFile(dir, summary)
    }

    if (!this.enabled || this.disposed) return
    if (!this.opts.authManager.currentSession || this.opts.isLocalOnlyMode()) return

    const fp = computeSwarmFingerprint(summary)
    if (fp === this.lastPushedFingerprint) return

    if (this.debounceTimer !== null) return
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      void this.pushNow()
    }, this.debounceMs)
    this.debounceTimer.unref?.()
  }

  dispose(): void {
    this.disposed = true
    this.clearTimers()
    if (this.unsubSession) {
      this.unsubSession()
      this.unsubSession = null
    }
  }

  getHostPresence(nowMs = Date.now()): DesktopHostPresence & { readonly pylon: DesktopHostPylonReadiness } {
    return projectLocalModelToDesktopHostPresence({
      snapshot: this.opts.getSnapshot(),
      accountId: this.opts.authManager.currentSession?.accountId ?? "local",
      daemonVersion: this.opts.getAppVersion(),
      hostId: this.opts.hostId,
      hostLabel: this.opts.hostLabel,
      hostname: this.opts.hostname,
      platform: this.opts.platform,
      arch: this.opts.arch,
      gatewayTelemetry: this.opts.getGatewayTelemetry?.(),
      nowMs
    })
  }

  private ensurePeriodicTimer(): void {
    if (this.heartbeatTimer !== null || this.disposed) return
    this.heartbeatTimer = setInterval(() => {
      if (this.disposed || !this.opts.authManager.currentSession || this.opts.isLocalOnlyMode()) {
        this.clearTimers()
        return
      }
      void this.pushNow()
    }, this.heartbeatIntervalMs)
    this.heartbeatTimer.unref?.()
  }

  private clearTimers(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  async pushNow(): Promise<void> {
    if (!this.enabled || this.disposed) return
    if (!this.opts.authManager.currentSession || this.opts.isLocalOnlyMode()) return
    if (this.inFlight) {
      this.pendingPush = true
      return
    }
    this.inFlight = true
    try {
      const snap = this.opts.getSnapshot()
      const summary = projectLocalModelToDesktopSwarmSummary(snap)
      const dir = this.opts.summaryFileDir?.() ?? null
      if (dir) {
        writeSanitizedSwarmSummaryFile(dir, summary)
      }

      const ident = deriveDesktopHostIdentity({
        hostname: this.opts.hostname,
        platform: this.opts.platform,
        arch: this.opts.arch,
        deviceName: snap.hardware.deviceName
      })
      const hostId = this.opts.hostId ?? ident.hostId
      const hostLabel = this.opts.hostLabel ?? ident.hostLabel
      const cleanHostname = this.opts.hostname ?? ident.cleanHostname
      const platform = this.opts.platform ?? process.platform
      const arch = this.opts.arch ?? process.arch
      const daemonVersion = this.opts.getAppVersion().trim().slice(0, 64)

      const gwTelemetry = this.opts.getGatewayTelemetry?.()
      const pylon = projectDesktopHostPylonReadiness(snap, gwTelemetry)
      const capabilities = deriveDesktopHostCapabilities(snap, pylon)

      const hbOutcome = await this.callConvexMutation("desktop:heartbeatHost", {
        hostId,
        daemonVersion,
        capabilities,
        swarmSummary: summary
      })
      if (hbOutcome === "not_found") {
        const regOutcome = await this.callConvexMutation("desktop:registerHost", {
          hostId,
          label: hostLabel,
          hostname: cleanHostname,
          platform,
          arch,
          workspaceRoots: [],
          capabilities,
          daemonVersion,
          swarmSummary: summary
        })
        if (regOutcome === "ok") {
          this.lastPushedFingerprint = computeSwarmFingerprint(summary)
        }
      } else if (hbOutcome === "ok") {
        this.lastPushedFingerprint = computeSwarmFingerprint(summary)
      }
    } catch (err: unknown) {
      this.opts.logWarn?.(
        `DesktopHostSwarmSync push failed: ${err instanceof Error ? err.message : String(err)}`
      )
    } finally {
      this.inFlight = false
      if (this.pendingPush && !this.disposed) {
        this.pendingPush = false
        this.notifySwarmChanged()
      }
    }
  }

  private async callConvexMutation(
    fnPath: string,
    args: Record<string, unknown>
  ): Promise<"ok" | "not_found" | "error"> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const grant = await this.opts.authManager.getSyncToken(attempt > 0)
      if (!grant || grant["ok"] !== true) return "error"
      const token = typeof grant["token"] === "string" ? grant["token"] : ""
      const convexUrl =
        typeof grant["convexUrl"] === "string" && grant["convexUrl"].length > 0
          ? grant["convexUrl"].replace(/\/+$/, "")
          : "https://convex.openagents.com"
      if (!token) return "error"

      const ac = new AbortController()
      const timer = setTimeout(() => ac.abort(), REQUEST_TIMEOUT_MS)
      timer.unref?.()
      let res: Response
      try {
        res = await this.fetchImpl(`${convexUrl}/api/mutation`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`
          },
          body: JSON.stringify({
            path: fnPath,
            args,
            format: "json"
          }),
          signal: ac.signal
        })
      } finally {
        clearTimeout(timer)
      }

      if (res.status === 401 || res.status === 403) {
        if (attempt === 0) continue
        return "error"
      }
      if (!res.ok) return "error"

      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
      if (!body) return "error"
      if (body["status"] === "success") return "ok"

      const errData =
        typeof body["errorData"] === "object" && body["errorData"] !== null
          ? (body["errorData"] as Record<string, unknown>)
          : null
      const errMsg = typeof body["errorMessage"] === "string" ? body["errorMessage"] : ""
      if (
        errData?.["code"] === "not_found" ||
        errMsg.toLowerCase().includes("not registered") ||
        errMsg.toLowerCase().includes("not_found")
      ) {
        return "not_found"
      }
      return "error"
    }
    return "error"
  }
}
