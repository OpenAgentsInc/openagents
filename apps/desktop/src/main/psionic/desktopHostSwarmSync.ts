// Firm reason: 6 (Desktop host heartbeat & sanitized BEP 52 swarmSummary Convex sync with ~3s debounce #14372).
import { createHash } from "node:crypto"
import type {
  DesktopHostPresence,
  DesktopHostSwarmSummary
} from "@openagentsinc/shared/desktop-host.ts"
import type { LocalModelSnapshot } from "@openagentsinc/shared/electron-bridge.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { getDesktopProcessEnv } from "../desktopEnvConfig.ts"
import { isSmokeExitEnabled } from "../smoke/smokeEnv.ts"
import {
  isEarnPirateEnabled,
  isEarnPylonEnabled,
  syncEarnTomlPatch,
  type EarnTomlConfig
} from "./earnConfig.ts"
import {
  DEFAULT_DESKTOP_HOST_LOCAL_KV_RESERVE_PCT,
  DEFAULT_PYLON_WAKEUP_RELAY_URL,
  NOSTR_PYLON_WAKEUP_BEACON_KIND,
  PYLON_WAKEUP_BEACON_SCHEMA,
  PYLON_WAKEUP_BEACON_TAG,
  SWARM_SUMMARY_FILENAME,
  deriveDesktopHostCapabilities,
  deriveDesktopHostIdentity,
  parseMeshEarnPreferencesControlCommand,
  projectDesktopHostPylonReadiness,
  projectLocalModelToDesktopHostPresence,
  projectLocalModelToDesktopInferenceSummary,
  projectLocalModelToDesktopSwarmSummary,
  verifyPylonWakeupBeaconEvent,
  writeSanitizedSwarmSummaryFile,
  type DesktopHostActiveTierCounts,
  type DesktopHostGatewayPylonTelemetry,
  type DesktopHostPylonReadiness,
  type MeshEarnPreferencesControlPayload,
  type ParsedMeshEarnPreferencesCommand,
  type PylonWakeupBeaconPayload,
  type VerifiedPylonWakeupBeacon,
  type VerifyPylonWakeupBeaconResult
} from "./desktopHostSwarmProjection.ts"

export {
  DEFAULT_DESKTOP_HOST_LOCAL_KV_RESERVE_PCT,
  DEFAULT_PYLON_WAKEUP_RELAY_URL,
  NOSTR_PYLON_WAKEUP_BEACON_KIND,
  PYLON_WAKEUP_BEACON_SCHEMA,
  PYLON_WAKEUP_BEACON_TAG,
  SWARM_SUMMARY_FILENAME,
  deriveDesktopHostCapabilities,
  deriveDesktopHostIdentity,
  parseMeshEarnPreferencesControlCommand,
  projectDesktopHostPylonReadiness,
  projectLocalModelToDesktopHostPresence,
  projectLocalModelToDesktopInferenceSummary,
  projectLocalModelToDesktopSwarmSummary,
  verifyPylonWakeupBeaconEvent,
  writeSanitizedSwarmSummaryFile,
  type DesktopHostActiveTierCounts,
  type DesktopHostGatewayPylonTelemetry,
  type DesktopHostPylonReadiness,
  type MeshEarnPreferencesControlPayload,
  type ParsedMeshEarnPreferencesCommand,
  type PylonWakeupBeaconPayload,
  type VerifiedPylonWakeupBeacon,
  type VerifyPylonWakeupBeaconResult
}

const DEFAULT_DEBOUNCE_MS = 3_000
const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000
const DEFAULT_WAKEUP_RECONNECT_BASE_MS = 2_000
const MAX_WAKEUP_RECONNECT_MS = 60_000
const MAX_SEEN_WAKEUP_EVENTS = 256
const REQUEST_TIMEOUT_MS = 10_000

export interface WakeupWebSocketLike {
  readonly readyState?: number | undefined
  send(data: string): void
  close(code?: number, reason?: string): void
  addEventListener?: ((type: string, listener: (ev: unknown) => void) => void) | undefined
  removeEventListener?: ((type: string, listener: (ev: unknown) => void) => void) | undefined
  onopen?: ((ev: unknown) => void) | null | undefined
  onmessage?: ((ev: unknown) => void) | null | undefined
  onclose?: ((ev: unknown) => void) | null | undefined
  onerror?: ((ev: unknown) => void) | null | undefined
}

export type WakeupWebSocketFactory = (url: string) => WakeupWebSocketLike

export interface PylonWakeupQwen4SupervisorPort {
  readonly ensureServerBaseUrl: () => Promise<string>
  readonly getServerSnapshot?: (() => { readonly port: number | null }) | undefined
}

export interface PylonWakeupHostInferSupervisorPort {
  readonly ensureRunning: (opts?: { readonly upstreamPort?: number | undefined }) => Promise<string>
  readonly getGatewayOrigin?: (() => string | null) | undefined
  readonly controlPylon?:
    | ((patch: {
        readonly earnEnabled?: boolean | undefined
        readonly paused?: boolean | undefined
        readonly onlyOnAc?: boolean | undefined
      }) => Promise<unknown>)
    | undefined
}

export interface DesktopHostSwarmSyncAuthPort {
  readonly apiOrigin?: string | undefined
  readonly currentSession: {
    readonly accountId: string
    readonly email: string
    readonly label: string
    readonly accessToken?: string | undefined
  } | null
  readonly getSyncToken: (forceRefresh: boolean) => Promise<Record<string, unknown>>
  readonly getFreshAuthHeader?: ((opts?: { readonly force?: boolean }) => Promise<string | null>) | undefined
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

export interface ApplyRemoteControlResult {
  readonly handled: boolean
  readonly ok: boolean
  readonly status: "succeeded" | "failed"
  readonly output?: string | undefined
  readonly error?: string | undefined
}

export interface DesktopHostSwarmSyncOptions {
  readonly authManager: DesktopHostSwarmSyncAuthPort
  readonly getSnapshot: () => LocalModelSnapshot
  readonly isLocalOnlyMode: () => boolean
  readonly getAppVersion: () => string
  readonly getGatewayTelemetry?:
    | (() => DesktopHostGatewayPylonTelemetry | null | undefined)
    | undefined
  readonly getPylonPolicy?:
    | (() => Partial<
        Pick<
          DesktopHostGatewayPylonTelemetry,
          "earnEnabled" | "paused" | "onlyOnAc" | "onAcPower" | "localKvReservePct"
        >
      >)
    | undefined
  readonly getCloudBaseUrl?: (() => string | null | undefined) | undefined
  readonly getCloudAuthToken?:
    | (() => Promise<string | null | undefined> | string | null | undefined)
    | undefined
  readonly getPylonEndpointUrl?: (() => string | null | undefined) | undefined
  readonly summaryFileDir?: (() => string | null) | undefined
  readonly enabled?: boolean | undefined
  readonly wakeupEnabled?: boolean | undefined
  readonly relayUrl?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly webSocketFactory?: WakeupWebSocketFactory | undefined
  readonly wakeupReconnectBaseMs?: number | undefined
  readonly nowSec?: (() => number) | undefined
  readonly qwen4LocalSupervisor?: PylonWakeupQwen4SupervisorPort | undefined
  readonly hostInferSupervisor?: PylonWakeupHostInferSupervisorPort | undefined
  readonly onWakeupVerified?: ((beacon: VerifiedPylonWakeupBeacon) => Promise<void> | void) | undefined
  readonly onApplyEarnPreferences?:
    | ((input: {
        readonly preferences: MeshEarnPreferencesControlPayload
        readonly earnConfig: EarnTomlConfig
        readonly pirateEnabled: boolean
        readonly pylonEnabled: boolean
      }) => Promise<void> | void)
    | undefined
  readonly earnTomlPath?: string | undefined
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

function extractWsMessageString(ev: unknown): string | null {
  if (typeof ev === "string") return ev
  if (Buffer.isBuffer(ev)) return ev.toString("utf8")
  if (ev instanceof Uint8Array) return Buffer.from(ev).toString("utf8")
  if (ev && typeof ev === "object" && "data" in ev) {
    const data = (ev as { readonly data?: unknown }).data
    if (typeof data === "string") return data
    if (Buffer.isBuffer(data)) return data.toString("utf8")
    if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8")
    if (ArrayBuffer.isView(data)) {
      return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8")
    }
  }
  return null
}

export class DesktopHostSwarmSync {
  private readonly opts: DesktopHostSwarmSyncOptions
  private readonly enabled: boolean
  private readonly debounceMs: number
  private readonly heartbeatIntervalMs: number
  private readonly fetchImpl: typeof fetch
  private readonly wakeupReconnectBaseMs: number
  private unsubSession: (() => void) | null = null
  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private wakeupSocket: WakeupWebSocketLike | null = null
  private wakeupDetach: (() => void) | null = null
  private wakeupReconnectTimer: ReturnType<typeof setTimeout> | null = null
  private wakeupReconnectAttempt = 0
  private wakeupSubscribed = false
  private wakeupSubId = ""
  private wakeupActionInFlight: Promise<void> | null = null
  private readonly seenWakeupEventIds = new Set<string>()
  private inFlight = false
  private pendingPush = false
  private disposed = false
  private lastPushedFingerprint = ""

  constructor(opts: DesktopHostSwarmSyncOptions) {
    this.opts = opts
    const env = getDesktopProcessEnv(opts.env)
    this.enabled =
      opts.enabled ??
      (!isSmokeExitEnabled() && env["NODE_ENV"] !== "test" && env["VITEST"] !== "true")
    this.debounceMs = Math.max(250, Math.floor(opts.debounceMs ?? DEFAULT_DEBOUNCE_MS))
    this.heartbeatIntervalMs = Math.max(
      5_000,
      Math.floor(opts.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS)
    )
    this.wakeupReconnectBaseMs = Math.max(
      50,
      Math.floor(opts.wakeupReconnectBaseMs ?? DEFAULT_WAKEUP_RECONNECT_BASE_MS)
    )
    this.fetchImpl = opts.fetchImpl ?? fetch
  }

  private resolveEffectiveGatewayTelemetry(): DesktopHostGatewayPylonTelemetry | undefined {
    const basePolicy = this.opts.getPylonPolicy?.()
    const live = this.opts.getGatewayTelemetry?.() ?? undefined
    if (!basePolicy && !live) return undefined
    return {
      ...basePolicy,
      ...(live !== undefined
        ? Object.fromEntries(Object.entries(live).filter(([, v]) => v !== undefined))
        : {})
    } as DesktopHostGatewayPylonTelemetry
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
    const shouldStartWakeup =
      this.opts.wakeupEnabled ??
      Boolean(
        this.opts.webSocketFactory ||
          this.opts.qwen4LocalSupervisor ||
          this.opts.hostInferSupervisor
      )
    if (shouldStartWakeup && !this.opts.isLocalOnlyMode()) {
      this.startWakeupSubscription()
    }
  }

  private resolveRelayUrl(): string {
    const explicit = this.opts.relayUrl?.trim()
    if (explicit) return explicit
    const env = getDesktopProcessEnv(this.opts.env)
    const envRelay = env["OPENAGENTS_NIP_HOST_RELAY"]?.trim()
    return envRelay && envRelay.length > 0 ? envRelay : DEFAULT_PYLON_WAKEUP_RELAY_URL
  }

  startWakeupSubscription(): void {
    if (this.disposed || this.wakeupSubscribed) return
    this.wakeupSubscribed = true
    this.wakeupReconnectAttempt = 0
    this.openWakeupSocket()
  }

  stopWakeupSubscription(): void {
    this.wakeupSubscribed = false
    if (this.wakeupReconnectTimer !== null) {
      clearTimeout(this.wakeupReconnectTimer)
      this.wakeupReconnectTimer = null
    }
    this.closeCurrentWakeupSocket(true)
  }

  private closeCurrentWakeupSocket(sendCloseFrame: boolean): void {
    const detach = this.wakeupDetach
    this.wakeupDetach = null
    if (detach) {
      try {
        detach()
      } catch (err) {
        recordNonFatalError("desktopHostSwarmSync", err, "wakeup-detach")
      }
    }
    const ws = this.wakeupSocket
    this.wakeupSocket = null
    const subId = this.wakeupSubId
    this.wakeupSubId = ""
    if (!ws) return
    if (sendCloseFrame && subId && (ws.readyState === undefined || ws.readyState === 1)) {
      try {
        ws.send(JSON.stringify(["CLOSE", subId]))
      } catch (err) {
        recordNonFatalError("desktopHostSwarmSync", err, "wakeup-send-close")
      }
    }
    try {
      ws.close()
    } catch (err) {
      recordNonFatalError("desktopHostSwarmSync", err, "wakeup-socket-close")
    }
  }

  private scheduleWakeupReconnect(): void {
    if (this.disposed || !this.wakeupSubscribed || this.wakeupReconnectTimer !== null) return
    const exp = Math.min(6, this.wakeupReconnectAttempt)
    this.wakeupReconnectAttempt += 1
    const delayMs = Math.min(MAX_WAKEUP_RECONNECT_MS, this.wakeupReconnectBaseMs * 2 ** exp)
    this.wakeupReconnectTimer = setTimeout(() => {
      this.wakeupReconnectTimer = null
      if (!this.disposed && this.wakeupSubscribed) {
        this.openWakeupSocket()
      }
    }, delayMs)
    this.wakeupReconnectTimer.unref?.()
  }

  private openWakeupSocket(): void {
    if (this.disposed || !this.wakeupSubscribed) return
    this.closeCurrentWakeupSocket(false)

    const relayUrl = this.resolveRelayUrl()
    const factory: WakeupWebSocketFactory | undefined =
      this.opts.webSocketFactory ??
      (typeof globalThis.WebSocket === "function"
        ? (url: string) => new globalThis.WebSocket(url) as unknown as WakeupWebSocketLike
        : undefined)
    if (!factory) return

    let ws: WakeupWebSocketLike
    try {
      ws = factory(relayUrl)
    } catch (err) {
      this.opts.logWarn?.(
        `DesktopHostSwarmSync wakeup relay connect failed: ${err instanceof Error ? err.message : String(err)}`
      )
      this.scheduleWakeupReconnect()
      return
    }

    const subId = `oa-wakeup-${createHash("sha256")
      .update(`${Date.now()}:${Math.random()}`)
      .digest("hex")
      .slice(0, 12)}`
    this.wakeupSocket = ws
    this.wakeupSubId = subId

    const handleOpen = () => {
      if (this.wakeupSocket !== ws || !this.wakeupSubscribed || this.disposed) return
      this.wakeupReconnectAttempt = 0
      try {
        ws.send(
          JSON.stringify([
            "REQ",
            subId,
            {
              kinds: [NOSTR_PYLON_WAKEUP_BEACON_KIND],
              "#t": [PYLON_WAKEUP_BEACON_TAG],
              limit: 1
            }
          ])
        )
      } catch (err) {
        this.opts.logWarn?.(
          `DesktopHostSwarmSync wakeup REQ failed: ${err instanceof Error ? err.message : String(err)}`
        )
      }
    }

    const handleMessage = (rawEv: unknown) => {
      if (this.wakeupSocket !== ws || !this.wakeupSubscribed || this.disposed) return
      const text = extractWsMessageString(rawEv)
      if (!text) return
      void this.handleWakeupWireFrame(text)
    }

    const handleCloseOrError = () => {
      if (this.wakeupSocket !== ws) return
      this.closeCurrentWakeupSocket(false)
      this.scheduleWakeupReconnect()
    }

    if (typeof ws.addEventListener === "function") {
      ws.addEventListener("open", handleOpen)
      ws.addEventListener("message", handleMessage)
      ws.addEventListener("close", handleCloseOrError)
      ws.addEventListener("error", handleCloseOrError)
      this.wakeupDetach = () => {
        ws.removeEventListener?.("open", handleOpen)
        ws.removeEventListener?.("message", handleMessage)
        ws.removeEventListener?.("close", handleCloseOrError)
        ws.removeEventListener?.("error", handleCloseOrError)
      }
    } else {
      ws.onopen = handleOpen
      ws.onmessage = handleMessage
      ws.onclose = handleCloseOrError
      ws.onerror = handleCloseOrError
      this.wakeupDetach = () => {
        ws.onopen = null
        ws.onmessage = null
        ws.onclose = null
        ws.onerror = null
      }
    }
  }

  private async handleWakeupWireFrame(rawText: string): Promise<void> {
    if (this.disposed || !this.wakeupSubscribed || this.opts.isLocalOnlyMode()) return
    let frame: unknown
    try {
      frame = JSON.parse(rawText)
    } catch {
      return
    }
    if (!Array.isArray(frame) || frame.length < 3 || frame[0] !== "EVENT") return

    const nowSec = this.opts.nowSec
      ? Math.floor(this.opts.nowSec())
      : Math.floor(Date.now() / 1000)
    const verified = verifyPylonWakeupBeaconEvent(frame[2], nowSec)
    if (!verified.ok) {
      this.opts.logWarn?.(`Rejected 31991 Pylon wakeup beacon (${verified.reason})`)
      return
    }

    const eventId = verified.beacon.event.id
    if (this.seenWakeupEventIds.has(eventId)) return
    if (this.seenWakeupEventIds.size >= MAX_SEEN_WAKEUP_EVENTS) {
      const oldest = this.seenWakeupEventIds.values().next().value
      if (oldest) this.seenWakeupEventIds.delete(oldest)
    }
    this.seenWakeupEventIds.add(eventId)

    const snap = this.opts.getSnapshot()
    const pylon = projectDesktopHostPylonReadiness(snap, this.resolveEffectiveGatewayTelemetry())
    if (!pylon.earnEnabled || pylon.paused || (pylon.onlyOnAc && !pylon.onAcPower)) {
      return
    }

    if (this.wakeupActionInFlight) {
      await this.wakeupActionInFlight
      return
    }

    let task: Promise<void> | null = null
    task = (async () => {
      try {
        let upstreamPort: number | undefined
        if (this.opts.qwen4LocalSupervisor) {
          const baseUrl = await this.opts.qwen4LocalSupervisor.ensureServerBaseUrl()
          const snapPort = this.opts.qwen4LocalSupervisor.getServerSnapshot?.().port ?? null
          if (snapPort && snapPort > 0) {
            upstreamPort = snapPort
          } else {
            try {
              const parsedPort = Number.parseInt(new URL(baseUrl).port, 10)
              if (Number.isInteger(parsedPort) && parsedPort > 0) {
                upstreamPort = parsedPort
              }
            } catch (err) {
              recordNonFatalError("desktopHostSwarmSync", err, "parse-qwen4-base-url")
            }
          }
        }
        if (this.opts.hostInferSupervisor) {
          await this.opts.hostInferSupervisor.ensureRunning(
            upstreamPort !== undefined ? { upstreamPort } : undefined
          )
        }
        await this.opts.onWakeupVerified?.(verified.beacon)
        await this.pushNow()
      } catch (err) {
        this.opts.logWarn?.(
          `Standby Pylon 31991 wakeup failed: ${err instanceof Error ? err.message : String(err)}`
        )
      } finally {
        if (this.wakeupActionInFlight === task) {
          this.wakeupActionInFlight = null
        }
      }
    })()

    this.wakeupActionInFlight = task
    await task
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
    this.stopWakeupSubscription()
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
      gatewayTelemetry: this.resolveEffectiveGatewayTelemetry(),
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

  private resolveCloudBaseUrl(): string | null {
    const fromOpt = this.opts.getCloudBaseUrl?.()?.trim()
    if (fromOpt) return fromOpt.replace(/\/+$/, "")
    const fromAuth = this.opts.authManager.apiOrigin?.trim()
    if (fromAuth) return fromAuth.replace(/\/+$/, "")
    return null
  }

  private async resolveCloudAuthToken(): Promise<string | null> {
    if (this.opts.getCloudAuthToken) {
      const tok = await this.opts.getCloudAuthToken()
      const clean = tok?.replace(/^Bearer\s+/i, "").trim()
      if (clean) return clean
    }
    if (this.opts.authManager.getFreshAuthHeader) {
      const hdr = await this.opts.authManager.getFreshAuthHeader({ force: false })
      const clean = hdr?.replace(/^Bearer\s+/i, "").trim()
      if (clean) return clean
    }
    const sessTok = this.opts.authManager.currentSession?.accessToken?.trim()
    if (sessTok) return sessTok
    const grant = await this.opts.authManager.getSyncToken(false).catch((err) => {
      recordNonFatalError("desktopHostSwarmSync", err, "get-sync-token-for-cloud")
      return null
    })
    if (grant && grant["ok"] === true && typeof grant["token"] === "string" && grant["token"].trim()) {
      return grant["token"].trim()
    }
    return null
  }

  private async announcePlane3PylonIfReady(input: {
    readonly snap: LocalModelSnapshot
    readonly summary: DesktopHostSwarmSummary
    readonly gwTelemetry: DesktopHostGatewayPylonTelemetry | undefined
    readonly pylon: DesktopHostPylonReadiness
    readonly hostId: string
    readonly hostLabel: string
    readonly cleanHostname: string
    readonly platform: string
    readonly arch: string
    readonly daemonVersion: string
  }): Promise<void> {
    const { pylon } = input
    if (!pylon.oaciReady || !pylon.earnEnabled || pylon.paused) return

    const cloudBaseUrl = this.resolveCloudBaseUrl()
    if (!cloudBaseUrl) return
    const authToken = await this.resolveCloudAuthToken()
    if (!authToken) return

    const inference = projectLocalModelToDesktopInferenceSummary(input.snap, input.gwTelemetry)
    const endpointUrl =
      this.opts.getPylonEndpointUrl?.()?.trim() ||
      this.opts.hostInferSupervisor?.getGatewayOrigin?.()?.trim() ||
      "http://127.0.0.1:47110"
    const seededQwen = input.summary.torrents.find((t) =>
      t.displayName.toLowerCase().includes("qwen4")
    )
    const modelMerkleRoot =
      seededQwen?.piecesRoot ||
      seededQwen?.btmh ||
      createHash("sha256").update("qwen4-35b-a3b").digest("hex")

    try {
      const res = await this.fetchImpl(`${cloudBaseUrl}/api/mesh/v1/pylons/announce`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify({
          pylonId: input.hostId,
          hostId: input.hostId,
          label: input.hostLabel,
          hostname: input.cleanHostname,
          platform: input.platform,
          arch: input.arch,
          daemonVersion: input.daemonVersion,
          endpointUrl,
          oaciKeysUrl: `${endpointUrl.replace(/\/+$/, "")}/v1/oaci/keys`,
          oaciEnabled: true,
          oaciReady: true,
          healthy: true,
          atLevel: "open",
          zdrCapable: true,
          maxCtxTokens: pylon.ctxTokens,
          localKvReservePct: pylon.localKvReservePct,
          modelId: "qwen4-35b-a3b",
          modelFamily: "qwen4",
          modelMerkleRoot,
          queueDepth: inference.queueDepth,
          activeTierCounts: pylon.activeTierCounts,
          ...(pylon.measuredTokPerSec !== undefined
            ? { measuredTokPerSec: pylon.measuredTokPerSec }
            : {})
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      })
      if (!res.ok) {
        this.opts.logWarn?.(
          `DesktopHostSwarmSync PLANE_3 pylon announce returned HTTP ${res.status} (non-fatal)`
        )
      }
    } catch (err) {
      this.opts.logWarn?.(
        `DesktopHostSwarmSync PLANE_3 pylon announce skipped (offline/dev): ${
          err instanceof Error ? err.message : String(err)
        }`
      )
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

      const gwTelemetry = this.resolveEffectiveGatewayTelemetry()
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

      await this.announcePlane3PylonIfReady({
        snap,
        summary,
        gwTelemetry,
        pylon,
        hostId,
        hostLabel,
        cleanHostname,
        platform,
        arch,
        daemonVersion
      })

      await this.pollAndExecutePendingControlCommand(hostId)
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

  async applyRemoteControlCommand(rawCommand: unknown): Promise<ApplyRemoteControlResult> {
    const parsed = parseMeshEarnPreferencesControlCommand(rawCommand)
    if (!parsed) {
      return { handled: false, ok: false, status: "failed", error: "unhandled_control_command" }
    }
    try {
      const nextCfg = syncEarnTomlPatch(
        {
          enabled: parsed.preferences.enabled,
          mode: parsed.preferences.mode,
          classes: parsed.preferences.classes
        },
        this.opts.earnTomlPath
      )
      const pirateEnabled = isEarnPirateEnabled(nextCfg)
      const pylonEnabled = isEarnPylonEnabled(nextCfg)

      await this.opts.onApplyEarnPreferences?.({
        preferences: parsed.preferences,
        earnConfig: nextCfg,
        pirateEnabled,
        pylonEnabled
      })

      let hostInferSynced = false
      if (this.opts.hostInferSupervisor?.controlPylon) {
        try {
          await this.opts.hostInferSupervisor.controlPylon({
            earnEnabled: pylonEnabled,
            paused: !nextCfg.enabled || nextCfg.mode === "only_me",
            onlyOnAc: nextCfg.only_on_ac
          })
          hostInferSynced = true
        } catch (err) {
          this.opts.logWarn?.(
            `DesktopHostSwarmSync mesh_earn_preferences host-infer sync skipped: ${
              err instanceof Error ? err.message : String(err)
            }`
          )
        }
      }

      return {
        handled: true,
        ok: true,
        status: "succeeded",
        output: JSON.stringify({
          kind: "mesh_earn_preferences",
          earnTomlUpdated: true,
          pirateEnabled,
          pylonEnabled,
          hostInferSynced
        })
      }
    } catch (err) {
      return {
        handled: true,
        ok: false,
        status: "failed",
        error: err instanceof Error ? err.message : String(err)
      }
    }
  }

  private async pollAndExecutePendingControlCommand(hostId: string): Promise<void> {
    const cloudBaseUrl = this.resolveCloudBaseUrl()
    if (!cloudBaseUrl) return
    const authToken = await this.resolveCloudAuthToken()
    if (!authToken) return

    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    try {
      const pollRes = await this.fetchImpl(
        `${cloudBaseUrl}/api/desktop/hosts/${encodeURIComponent(hostId)}/poll?waitMs=0`,
        {
          method: "GET",
          headers: { authorization: `Bearer ${authToken}` },
          signal
        }
      )
      if (!pollRes.ok) return
      const payload = (await pollRes.json().catch((err) => {
        recordNonFatalError("desktopHostSwarmSync", err, "poll-control-json")
        return null
      })) as Record<string, unknown> | null
      const control = payload?.["control"]
      if (!control || typeof control !== "object") return

      const parsed = parseMeshEarnPreferencesControlCommand(control)
      if (!parsed) return

      const outcome = await this.applyRemoteControlCommand(control)
      await this.fetchImpl(
        `${cloudBaseUrl}/api/desktop/hosts/${encodeURIComponent(hostId)}/control-results/${encodeURIComponent(parsed.commandId)}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${authToken}`
          },
          body: JSON.stringify({
            status: outcome.status,
            ...(outcome.output ? { output: outcome.output } : {}),
            ...(outcome.error ? { error: outcome.error } : {})
          }),
          signal
        }
      ).catch((err) => {
        recordNonFatalError("desktopHostSwarmSync", err, "post-control-result")
      })
    } catch (err) {
      recordNonFatalError("desktopHostSwarmSync", err, "poll-control-command")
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

      const res = await this.fetchImpl(`${convexUrl}/api/mutation`, {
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
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      })

      if (res.status === 401 || res.status === 403) {
        if (attempt === 0) continue
        return "error"
      }
      if (!res.ok) return "error"

      const body = (await res.json().catch((err) => {
        recordNonFatalError("desktopHostSwarmSync", err, "convex-mutation-json")
        return null
      })) as Record<string, unknown> | null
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
