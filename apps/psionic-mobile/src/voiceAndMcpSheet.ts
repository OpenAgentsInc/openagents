import type { Html } from "effect/ui/html"
import {
  Button,
  Drawer,
  PresenceOrb,
  type PresenceOrbState,
  Row,
  RowList
} from "@openagentsinc/ui"
import {
  invokeMobileBridgeRpc,
  type LiveActivityTurnPhase,
  type MobileBridgeRpcMethod,
  type MobileBridgeRpcParams,
  type MobileBridgeRpcResult,
  type MobilePersonalCapability,
  type MobileSseFrameEvent,
  requestHostJson
} from "./bridge.ts"

export const OPENAGENTS_VOICE_GATEWAY_URL = "https://openagents.com/api/v1"
export const OPENAGENTS_STAGING_VOICE_GATEWAY_URL = "https://staging.openagents.com/api/v1"
export const LIVE_ACTIVITY_THROTTLE_MS = 1_500
export const LIVE_ACTIVITY_COMPLETION_HOLD_MS = 25_000
export const DEFAULT_VOICE_ECHO_TAIL_MS = 180
export const DEFAULT_VOICE_NOISE_FLOOR_Q15 = 492

export type MobileClientMcpTool =
  | "mobile.capture_photo"
  | "mobile.open_url"
  | "mobile.share_file"
  | "mobile.calendar"
  | "mobile.reminders"
  | "mobile.contacts"
  | "mobile.location"
  | "mobile.timers"

export const ALL_MOBILE_CLIENT_MCP_TOOLS: ReadonlyArray<MobileClientMcpTool> = [
  "mobile.capture_photo",
  "mobile.open_url",
  "mobile.share_file",
  "mobile.calendar",
  "mobile.reminders",
  "mobile.contacts",
  "mobile.location",
  "mobile.timers"
]

export function isSupportedMobileClientMcpTool(value: unknown): value is MobileClientMcpTool {
  return (
    value === "mobile.capture_photo" ||
    value === "mobile.open_url" ||
    value === "mobile.share_file" ||
    value === "mobile.calendar" ||
    value === "mobile.reminders" ||
    value === "mobile.contacts" ||
    value === "mobile.location" ||
    value === "mobile.timers"
  )
}

const PERSONAL_CAPABILITY_BY_TOOL: Readonly<
  Record<
    Exclude<
      MobileClientMcpTool,
      "mobile.capture_photo" | "mobile.open_url" | "mobile.share_file"
    >,
    MobilePersonalCapability
  >
> = {
  "mobile.calendar": "calendar",
  "mobile.reminders": "reminders",
  "mobile.contacts": "contacts",
  "mobile.location": "location",
  "mobile.timers": "timers"
}

export interface PendingClientMcpConsentItem {
  readonly callId: string
  readonly hostId: string
  readonly sessionID: string
  readonly toolName: MobileClientMcpTool
  readonly args: Readonly<Record<string, unknown>>
  readonly expiresAtMs: number
}

export interface VoiceGatewayAdmission {
  readonly ok: boolean
  readonly normalizedUrl?: string | undefined
  readonly routeMode?: "openagents_cloud" | "paired_host" | undefined
  readonly reason?: string | undefined
}

const FORBIDDEN_DIRECT_UPSTREAM_HOSTS = [
  "generativelanguage.googleapis.com",
  "aiplatform.googleapis.com",
  "googleapis.com",
  "api.openai.com",
  "api.elevenlabs.io",
  "api.deepgram.com"
] as const

export function isAdmittedVoiceEndpointUrl(
  rawUrl: string,
  pairedHostCandidateUrls: ReadonlyArray<string> = []
): boolean {
  return admitVoiceGatewayEndpoint(rawUrl, pairedHostCandidateUrls).ok
}

export function isSafeExternalHttpUrl(rawUrl: unknown): rawUrl is string {
  if (typeof rawUrl !== "string") return false
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed.length > 2048) return false
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === "http:" || parsed.protocol === "https:"
  } catch {
    return false
  }
}

/**
 * Enforces `AGENTS.md` 100% OpenAgents API / paired-host voice routing:
 * every voice turn MUST route strictly through `https://openagents.com/api/v1`
 * (or `staging.openagents.com/api/v1`) or an authenticated paired workstation URL.
 */
export function admitVoiceGatewayEndpoint(
  rawUrl: string,
  pairedHostCandidateUrls: ReadonlyArray<string> = []
): VoiceGatewayAdmission {
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    return { ok: false, reason: "Voice endpoint URL is empty" }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, reason: "Voice endpoint URL is malformed" }
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, reason: `Unsupported voice protocol: ${parsed.protocol}` }
  }
  const host = parsed.hostname.toLowerCase()
  for (const forbidden of FORBIDDEN_DIRECT_UPSTREAM_HOSTS) {
    if (host === forbidden || host.endsWith(`.${forbidden}`)) {
      return {
        ok: false,
        reason: `Direct upstream host '${host}' is forbidden; route via https://openagents.com/api/v1`
      }
    }
  }
  if (
    parsed.protocol === "https:" &&
    (host === "openagents.com" || host === "staging.openagents.com") &&
    (parsed.pathname === "/api/v1" || parsed.pathname.startsWith("/api/v1/"))
  ) {
    return {
      ok: true,
      normalizedUrl: parsed.toString().replace(/\/+$/, ""),
      routeMode: "openagents_cloud"
    }
  }

  const targetOrigin = parsed.origin.toLowerCase()
  for (const candidate of pairedHostCandidateUrls) {
    try {
      const candOrigin = new URL(candidate).origin.toLowerCase()
      if (candOrigin === targetOrigin) {
        return {
          ok: true,
          normalizedUrl: parsed.toString().replace(/\/+$/, ""),
          routeMode: "paired_host"
        }
      }
    } catch {
      // ignore invalid candidate
    }
  }

  return {
    ok: false,
    reason: "Voice endpoint must target https://openagents.com/api/v1 or an authenticated paired host"
  }
}

/**
 * Exact TypeScript mirror of `pmc_vad_rms_q15` in `runtime/local/mobile/voice-vad.coax`
 * for browser/Vitest parity checks (`[0..32768]` Q15 integer RMS, `-1` on invalid bounds).
 */
export function computeVadRmsQ15(pcmI16Le: Uint8Array, sampleCount: number): number {
  if (!Number.isInteger(sampleCount) || sampleCount <= 0 || sampleCount > 4096) {
    return -1
  }
  if (pcmI16Le.byteLength < sampleCount * 2) {
    return -1
  }
  let sumSq = 0
  for (let i = 0; i < sampleCount; i++) {
    const u = (pcmI16Le[i * 2] ?? 0) + (pcmI16Le[i * 2 + 1] ?? 0) * 256
    const s = u >= 32768 ? u - 65536 : u
    sumSq += s * s
  }
  const meanSq = Math.floor(sumSq / sampleCount)
  if (meanSq >= 1_073_741_824) return 32768
  let lo = 0
  let hi = 32768
  for (let step = 0; step < 15; step++) {
    const mid = Math.floor((lo + hi) / 2)
    if (mid * mid <= meanSq) {
      lo = mid
    } else {
      hi = mid
    }
  }
  return lo
}

/**
 * Exact TypeScript mirror of `pmc_echo_barge_in_admit` in `runtime/local/mobile/voice-vad.coax`.
 */
export function evaluateEchoBargeInQ15(params: {
  readonly micRms: number
  readonly speakerRefRms: number
  readonly echoTailMs: number
  readonly noiseFloorRms: number
  readonly consecutiveSpeechFrames: number
}): boolean {
  const { micRms, speakerRefRms, echoTailMs, noiseFloorRms, consecutiveSpeechFrames } = params
  if (micRms < 0 || micRms > 32768) return false
  if (speakerRefRms < 0 || speakerRefRms > 32768) return false
  if (echoTailMs < 0) return false
  if (noiseFloorRms < 0 || noiseFloorRms > 16384) return false
  if (consecutiveSpeechFrames < 2) return false

  let effectiveThr = 1638 + noiseFloorRms
  if (speakerRefRms > 0 && echoTailMs <= 250) {
    const echoThr =
      echoTailMs <= 120
        ? Math.floor((speakerRefRms * 3) / 2) + noiseFloorRms
        : Math.floor((speakerRefRms * 5) / 4) + noiseFloorRms
    if (echoThr > effectiveThr) {
      effectiveThr = echoThr
    }
  }
  if (effectiveThr > 28836) {
    effectiveThr = 28836
  }
  return micRms >= effectiveThr
}

export interface MobileVoiceDuplexState {
  readonly orbState: PresenceOrbState
  readonly active: boolean
  readonly muted: boolean
  readonly aecEnabled: boolean
  readonly level: number
  readonly bargeInCount: number
  readonly lastBargeInLatencyMs?: number | undefined
  readonly endpoint?: string | undefined
  readonly lastError?: string | undefined
  readonly startedAtMs?: number | undefined
  readonly lastTranscript?: string | undefined
  readonly transcriptInterim?: boolean | undefined
}

export class MobileVoiceDuplexController {
  private state: MobileVoiceDuplexState = {
    orbState: "idle",
    active: false,
    muted: false,
    aecEnabled: false,
    level: 0,
    bargeInCount: 0
  }
  private consecutiveSpeechFrames = 0
  private speakerPeakRmsQ15 = 0
  private speakerPeakAtMs = 0
  private speechOnsetAtMs: number | undefined
  private readonly invokeRpc: (
    method: MobileBridgeRpcMethod,
    params?: MobileBridgeRpcParams
  ) => Promise<MobileBridgeRpcResult>
  private readonly onBargeIn?: (() => void) | undefined

  constructor(options?: {
    readonly invokeRpc?:
      | ((
          method: MobileBridgeRpcMethod,
          params?: MobileBridgeRpcParams
        ) => Promise<MobileBridgeRpcResult>)
      | undefined
    readonly onBargeIn?: (() => void) | undefined
  }) {
    this.invokeRpc = options?.invokeRpc ?? invokeMobileBridgeRpc
    this.onBargeIn = options?.onBargeIn
  }

  getSnapshot(): MobileVoiceDuplexState {
    return this.state
  }

  async start(options: {
    readonly hostId?: string | undefined
    readonly sessionID?: string | undefined
    readonly gatewayUrl?: string | undefined
    readonly pairedHostUrls?: ReadonlyArray<string> | undefined
    readonly voiceName?: string | undefined
  }): Promise<MobileVoiceDuplexState> {
    const candidateEndpoint = options.gatewayUrl ?? OPENAGENTS_VOICE_GATEWAY_URL
    const admitted = admitVoiceGatewayEndpoint(candidateEndpoint, options.pairedHostUrls ?? [])
    if (!admitted.ok || !admitted.normalizedUrl) {
      const msg = admitted.reason ?? "Rejected voice endpoint"
      this.state = {
        ...this.state,
        orbState: "idle",
        active: false,
        lastError: msg
      }
      throw new Error(msg)
    }

    const res = await this.invokeRpc("voice.startDuplex", {
      ...(options.hostId ? { hostId: options.hostId } : {}),
      ...(options.sessionID ? { sessionID: options.sessionID } : {}),
      gatewayUrl: admitted.normalizedUrl,
      ...(options.voiceName ? { voiceName: options.voiceName } : {}),
      echoTailMs: DEFAULT_VOICE_ECHO_TAIL_MS,
      noiseFloorRms: DEFAULT_VOICE_NOISE_FLOOR_Q15
    })
    this.consecutiveSpeechFrames = 0
    this.speakerPeakRmsQ15 = 0
    this.speechOnsetAtMs = undefined
    this.state = {
      orbState: "listening",
      active: res.active !== false,
      muted: false,
      aecEnabled: res.aecEnabled !== false,
      level: 0,
      bargeInCount: this.state.bargeInCount,
      endpoint: admitted.normalizedUrl,
      startedAtMs: Date.now(),
      lastTranscript: undefined,
      transcriptInterim: false
    }
    return this.state
  }

  async stop(reason?: string): Promise<MobileVoiceDuplexState> {
    await this.invokeRpc("voice.stopDuplex", reason ? { reason } : {})
    this.consecutiveSpeechFrames = 0
    this.speakerPeakRmsQ15 = 0
    this.speechOnsetAtMs = undefined
    this.state = {
      ...this.state,
      orbState: "idle",
      active: false,
      muted: false,
      level: 0,
      startedAtMs: undefined,
      transcriptInterim: false
    }
    return this.state
  }

  recordTranscript(text: string, interim: boolean = false): MobileVoiceDuplexState {
    const clean = text.trim()
    if (!clean) return this.state
    this.state = {
      ...this.state,
      lastTranscript: clean,
      transcriptInterim: interim
    }
    return this.state
  }

  setMuted(muted: boolean): MobileVoiceDuplexState {
    if (!this.state.active) return this.state
    this.consecutiveSpeechFrames = 0
    this.speechOnsetAtMs = undefined
    this.state = {
      ...this.state,
      muted,
      orbState: muted ? "muted" : "listening",
      level: 0
    }
    return this.state
  }

  recordSpeakerPlaybackFrame(rmsQ15: number, nowMs: number = Date.now()): MobileVoiceDuplexState {
    if (!this.state.active) return this.state
    const clamped = Math.max(0, Math.min(32768, Math.round(rmsQ15)))
    if (clamped > 0) {
      this.speakerPeakRmsQ15 = clamped
      this.speakerPeakAtMs = nowMs
      if (!this.state.muted) {
        this.state = {
          ...this.state,
          orbState: "speaking",
          level: clamped / 32768
        }
      }
    }
    return this.state
  }

  ingestMicFrame(
    micRmsQ15: number,
    nowMs: number = Date.now(),
    noiseFloorRms: number = DEFAULT_VOICE_NOISE_FLOOR_Q15
  ): { readonly bargedIn: boolean; readonly state: MobileVoiceDuplexState } {
    if (!this.state.active || this.state.muted) {
      return { bargedIn: false, state: this.state }
    }
    const clampedMic = Math.max(0, Math.min(32768, Math.round(micRmsQ15)))
    const echoTailMs =
      this.speakerPeakRmsQ15 > 0 ? Math.max(0, nowMs - this.speakerPeakAtMs) : 0
    const activeSpeakerRef = echoTailMs <= 250 ? this.speakerPeakRmsQ15 : 0

    // Check single-frame threshold exceedance by probing frame=2 on Coax parity rule
    const exceedsDynamic = evaluateEchoBargeInQ15({
      micRms: clampedMic,
      speakerRefRms: activeSpeakerRef,
      echoTailMs,
      noiseFloorRms,
      consecutiveSpeechFrames: 2
    })

    if (exceedsDynamic) {
      if (this.consecutiveSpeechFrames === 0) {
        this.speechOnsetAtMs = nowMs
      }
      this.consecutiveSpeechFrames += 1
    } else {
      this.consecutiveSpeechFrames = 0
      this.speechOnsetAtMs = undefined
    }

    const admitted = evaluateEchoBargeInQ15({
      micRms: clampedMic,
      speakerRefRms: activeSpeakerRef,
      echoTailMs,
      noiseFloorRms,
      consecutiveSpeechFrames: this.consecutiveSpeechFrames
    })

    if (admitted && this.state.orbState === "speaking") {
      const latencyMs = Math.max(1, nowMs - (this.speechOnsetAtMs ?? nowMs))
      this.consecutiveSpeechFrames = 0
      this.speakerPeakRmsQ15 = 0
      this.speechOnsetAtMs = undefined
      this.state = {
        ...this.state,
        orbState: "listening",
        level: clampedMic / 32768,
        bargeInCount: this.state.bargeInCount + 1,
        lastBargeInLatencyMs: latencyMs
      }
      this.onBargeIn?.()
      return { bargedIn: true, state: this.state }
    }

    if (this.state.orbState === "listening") {
      this.state = {
        ...this.state,
        level: clampedMic / 32768
      }
    }
    return { bargedIn: false, state: this.state }
  }
}

/**
 * Parses `client_mcp.request` or `client_mcp.settled` SSE frames from `/api/event`.
 */
export function parseClientMcpSseFrame(
  frame: MobileSseFrameEvent
):
  | { readonly kind: "request"; readonly item: PendingClientMcpConsentItem }
  | { readonly kind: "settled"; readonly callId: string }
  | null {
  if (frame.kind !== "event" || !frame.data) return null
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(frame.data) as Record<string, unknown>
  } catch {
    return null
  }
  const evType = frame.eventType ?? (typeof parsed["type"] === "string" ? parsed["type"] : "")
  const data =
    typeof parsed["data"] === "object" && parsed["data"] !== null
      ? (parsed["data"] as Record<string, unknown>)
      : parsed

  if (evType === "client_mcp.settled") {
    const callId = typeof data["callId"] === "string" ? data["callId"].trim() : ""
    return callId ? { kind: "settled", callId } : null
  }
  if (evType !== "client_mcp.request") return null

  const callId = typeof data["callId"] === "string" ? data["callId"].trim() : ""
  const sessionID = typeof data["sessionID"] === "string" ? data["sessionID"].trim() : ""
  const toolName = data["toolName"]
  if (!callId || !sessionID || !isSupportedMobileClientMcpTool(toolName)) {
    return null
  }
  const args =
    typeof data["args"] === "object" && data["args"] !== null && !Array.isArray(data["args"])
      ? (data["args"] as Record<string, unknown>)
      : {}
  if (toolName === "mobile.open_url" && !isSafeExternalHttpUrl(args["url"])) {
    return null
  }
  const normalizedArgs =
    toolName === "mobile.open_url" && typeof args["url"] === "string"
      ? { ...args, url: args["url"].trim() }
      : args
  const expiresAtMs =
    typeof data["expiresAtMs"] === "number" && Number.isFinite(data["expiresAtMs"])
      ? data["expiresAtMs"]
      : Date.now() + 60_000
  return {
    kind: "request",
    item: {
      callId,
      hostId: frame.hostId,
      sessionID,
      toolName,
      args: normalizedArgs,
      expiresAtMs
    }
  }
}

export interface ClientMcpCoordinatorOptions {
  readonly invokeRpc?:
    | ((
        method: MobileBridgeRpcMethod,
        params?: MobileBridgeRpcParams
      ) => Promise<MobileBridgeRpcResult>)
    | undefined
  readonly postReply?:
    | ((input: {
        readonly hostId: string
        readonly sessionID: string
        readonly callId: string
        readonly approved: boolean
        readonly result?: unknown
        readonly error?: string | undefined
      }) => Promise<{ readonly status: number }>)
    | undefined
  readonly capturePhoto?:
    | ((args: Readonly<Record<string, unknown>>) => Promise<unknown>)
    | undefined
  readonly invokePersonalCapability?:
    | ((
        capability: MobilePersonalCapability,
        args: Readonly<Record<string, unknown>>
      ) => Promise<unknown>)
    | undefined
}

/**
 * Enforces explicit on-device user consent for every reverse mobile MCP call:
 * `ingestSseFrame` queues the request with ZERO native execution; native capabilities
 * execute strictly inside `confirmCall(callId)` after an explicit user tap.
 */
export class MobileClientMcpConsentCoordinator {
  private readonly queue: Array<PendingClientMcpConsentItem> = []
  private readonly inFlightCallIds = new Set<string>()
  private readonly invokeRpc: (
    method: MobileBridgeRpcMethod,
    params?: MobileBridgeRpcParams
  ) => Promise<MobileBridgeRpcResult>
  private readonly postReply: NonNullable<ClientMcpCoordinatorOptions["postReply"]>
  private readonly capturePhoto?: ClientMcpCoordinatorOptions["capturePhoto"]
  private readonly invokePersonalCapability?: ClientMcpCoordinatorOptions["invokePersonalCapability"]

  constructor(options?: ClientMcpCoordinatorOptions) {
    this.invokeRpc = options?.invokeRpc ?? invokeMobileBridgeRpc
    this.capturePhoto = options?.capturePhoto
    this.invokePersonalCapability = options?.invokePersonalCapability
    this.postReply =
      options?.postReply ??
      (async ({ hostId, sessionID, callId, approved, result, error }) => {
        const res = await requestHostJson(
          hostId,
          "POST",
          `/api/session/${encodeURIComponent(sessionID)}/client-mcp/reply`,
          {
            body: {
              callId,
              approved,
              ...(result !== undefined ? { result } : {}),
              ...(error !== undefined ? { error } : {})
            }
          }
        )
        return { status: res.status }
      })
  }

  getPendingQueue(nowMs: number = Date.now()): ReadonlyArray<PendingClientMcpConsentItem> {
    for (let i = this.queue.length - 1; i >= 0; i--) {
      if ((this.queue[i]?.expiresAtMs ?? 0) <= nowMs) {
        this.queue.splice(i, 1)
      }
    }
    return [...this.queue]
  }

  getActivePrompt(nowMs: number = Date.now()): PendingClientMcpConsentItem | undefined {
    return this.getPendingQueue(nowMs)[0]
  }

  ingestSseFrame(frame: MobileSseFrameEvent): PendingClientMcpConsentItem | undefined {
    const parsed = parseClientMcpSseFrame(frame)
    if (!parsed) {
      if (frame.kind === "event" && frame.data) {
        try {
          const raw = JSON.parse(frame.data) as Record<string, unknown>
          const evType = frame.eventType ?? (typeof raw["type"] === "string" ? raw["type"] : "")
          const d =
            typeof raw["data"] === "object" && raw["data"] !== null
              ? (raw["data"] as Record<string, unknown>)
              : raw
          const callId = typeof d["callId"] === "string" ? d["callId"].trim() : ""
          const sessionID = typeof d["sessionID"] === "string" ? d["sessionID"].trim() : ""
          if (
            evType === "client_mcp.request" &&
            callId &&
            sessionID &&
            d["toolName"] === "mobile.open_url"
          ) {
            void this.postReply({
              hostId: frame.hostId,
              sessionID,
              callId,
              approved: false,
              error: "Only http and https URLs are permitted"
            }).catch(() => undefined)
          }
        } catch {
          // Ignore malformed SSE payload
        }
      }
      return undefined
    }
    if (parsed.kind === "settled") {
      const idx = this.queue.findIndex((item) => item.callId === parsed.callId)
      if (idx >= 0) this.queue.splice(idx, 1)
      this.inFlightCallIds.delete(parsed.callId)
      return undefined
    }
    if (!this.queue.some((item) => item.callId === parsed.item.callId)) {
      this.queue.push(parsed.item)
    }
    return parsed.item
  }

  async confirmCall(callId: string): Promise<{ readonly ok: boolean; readonly status: number }> {
    const item = this.queue.find((q) => q.callId === callId)
    if (!item || this.inFlightCallIds.has(callId)) {
      return { ok: false, status: 404 }
    }
    this.inFlightCallIds.add(callId)
    try {
      let toolResult: unknown
      if (item.toolName === "mobile.open_url") {
        const url = typeof item.args["url"] === "string" ? item.args["url"].trim() : ""
        if (!isSafeExternalHttpUrl(url)) {
          throw new Error("Only http and https URLs are permitted")
        }
        const rpcRes = await this.invokeRpc("device.openExternalUrl", { url })
        toolResult = { openedUrl: rpcRes.openedUrl ?? url }
      } else if (item.toolName === "mobile.share_file") {
        const rpcRes = await this.invokeRpc("device.shareFile", {
          ...(typeof item.args["title"] === "string" ? { title: item.args["title"] } : {}),
          ...(typeof item.args["text"] === "string" ? { text: item.args["text"] } : {}),
          ...(typeof item.args["url"] === "string" ? { url: item.args["url"] } : {}),
          ...(typeof item.args["fileName"] === "string" ? { fileName: item.args["fileName"] } : {}),
          ...(typeof item.args["base64Data"] === "string"
            ? { base64Data: item.args["base64Data"] }
            : {}),
          ...(typeof item.args["mediaType"] === "string"
            ? { mediaType: item.args["mediaType"] }
            : {})
        })
        toolResult = { shared: rpcRes.shared !== false }
      } else if (item.toolName === "mobile.capture_photo") {
        if (!this.capturePhoto) {
          throw new Error("Camera attachment capture handler is not configured")
        }
        toolResult = await this.capturePhoto(item.args)
      } else if (
        item.toolName === "mobile.calendar" ||
        item.toolName === "mobile.reminders" ||
        item.toolName === "mobile.contacts" ||
        item.toolName === "mobile.location" ||
        item.toolName === "mobile.timers"
      ) {
        const capability = PERSONAL_CAPABILITY_BY_TOOL[item.toolName]
        if (this.invokePersonalCapability) {
          toolResult = await this.invokePersonalCapability(capability, item.args)
        } else {
          const action =
            typeof item.args["action"] === "string" && item.args["action"].trim().length > 0
              ? item.args["action"].trim()
              : undefined
          const rpcRes = await this.invokeRpc("device.haptic", {
            personalCapability: capability,
            ...(action ? { personalAction: action } : {}),
            personalArgs: item.args
          })
          toolResult = rpcRes.personalCapabilityResult ?? {
            capability,
            action: action ?? "invoke",
            ok: rpcRes.ok !== false
          }
        }
      } else {
        throw new Error(`Unsupported client MCP tool: ${String(item.toolName)}`)
      }

      const reply = await this.postReply({
        hostId: item.hostId,
        sessionID: item.sessionID,
        callId: item.callId,
        approved: true,
        result: toolResult
      })
      this.removeCall(callId)
      // 409 means a sibling device or timeout already settled — treat idempotently
      return { ok: reply.status === 200 || reply.status === 409, status: reply.status }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "Mobile tool execution failed"
      const reply = await this.postReply({
        hostId: item.hostId,
        sessionID: item.sessionID,
        callId: item.callId,
        approved: false,
        error: errMsg
      })
      this.removeCall(callId)
      return { ok: false, status: reply.status }
    } finally {
      this.inFlightCallIds.delete(callId)
    }
  }

  async denyCall(callId: string): Promise<{ readonly ok: boolean; readonly status: number }> {
    const item = this.queue.find((q) => q.callId === callId)
    if (!item || this.inFlightCallIds.has(callId)) {
      return { ok: false, status: 404 }
    }
    this.inFlightCallIds.add(callId)
    try {
      const reply = await this.postReply({
        hostId: item.hostId,
        sessionID: item.sessionID,
        callId: item.callId,
        approved: false,
        error: "Denied on mobile device"
      })
      this.removeCall(callId)
      return { ok: reply.status === 200 || reply.status === 409, status: reply.status }
    } finally {
      this.inFlightCallIds.delete(callId)
    }
  }

  private removeCall(callId: string): void {
    const idx = this.queue.findIndex((q) => q.callId === callId)
    if (idx >= 0) this.queue.splice(idx, 1)
  }
}

export interface LiveActivityUpdatePayload {
  readonly sessionID: string
  readonly hostId?: string | undefined
  readonly title: string
  readonly phase: LiveActivityTurnPhase
  readonly stepLabel?: string | undefined
  readonly stepNumber?: number | undefined
  readonly totalSteps?: number | undefined
}

export function buildSessionDeepLink(sessionID: string, hostId?: string): string {
  const params = new URLSearchParams()
  params.set("sessionID", sessionID)
  if (hostId) params.set("hostId", hostId)
  return `psioniccode://session?${params.toString()}`
}

/**
 * Throttles Lock Screen / Dynamic Island Live Activity updates to `>= 1.5 s`
 * intervals while streaming and holds terminal completion state for `25 s`
 * before dismissing.
 */
export class LiveActivityThrottleController {
  readonly throttleMs: number
  readonly completionHoldMs: number
  private lastSentAtMs = -Infinity
  private lastPhase: LiveActivityTurnPhase | undefined
  private pendingPayload: LiveActivityUpdatePayload | undefined
  private throttleTimer: ReturnType<typeof setTimeout> | undefined
  private completionHoldTimer: ReturnType<typeof setTimeout> | undefined
  private readonly invokeRpc: (
    method: MobileBridgeRpcMethod,
    params?: MobileBridgeRpcParams
  ) => Promise<MobileBridgeRpcResult>
  private readonly now: () => number

  constructor(options?: {
    readonly throttleMs?: number | undefined
    readonly completionHoldMs?: number | undefined
    readonly invokeRpc?:
      | ((
          method: MobileBridgeRpcMethod,
          params?: MobileBridgeRpcParams
        ) => Promise<MobileBridgeRpcResult>)
      | undefined
    readonly now?: (() => number) | undefined
  }) {
    this.throttleMs = Math.max(250, options?.throttleMs ?? LIVE_ACTIVITY_THROTTLE_MS)
    this.completionHoldMs = Math.max(
      1_000,
      options?.completionHoldMs ?? LIVE_ACTIVITY_COMPLETION_HOLD_MS
    )
    this.invokeRpc = options?.invokeRpc ?? invokeMobileBridgeRpc
    this.now = options?.now ?? (() => Date.now())
  }

  pushUpdate(payload: LiveActivityUpdatePayload): void {
    const nowMs = this.now()
    if (this.completionHoldTimer !== undefined) {
      clearTimeout(this.completionHoldTimer)
      this.completionHoldTimer = undefined
    }

    const isImmediatePhase =
      payload.phase !== "running" || this.lastPhase !== "running"
    const elapsed = nowMs - this.lastSentAtMs

    if (isImmediatePhase || elapsed >= this.throttleMs) {
      if (this.throttleTimer !== undefined) {
        clearTimeout(this.throttleTimer)
        this.throttleTimer = undefined
      }
      this.pendingPayload = undefined
      this.dispatchNow(payload, nowMs)
      return
    }

    this.pendingPayload = payload
    if (this.throttleTimer === undefined) {
      const waitMs = Math.max(1, this.throttleMs - elapsed)
      this.throttleTimer = setTimeout(() => {
        this.throttleTimer = undefined
        const queued = this.pendingPayload
        this.pendingPayload = undefined
        if (queued) {
          this.dispatchNow(queued, this.now())
        }
      }, waitMs)
    }
  }

  dispose(): void {
    if (this.throttleTimer !== undefined) {
      clearTimeout(this.throttleTimer)
      this.throttleTimer = undefined
    }
    if (this.completionHoldTimer !== undefined) {
      clearTimeout(this.completionHoldTimer)
      this.completionHoldTimer = undefined
    }
    this.pendingPayload = undefined
  }

  private dispatchNow(payload: LiveActivityUpdatePayload, nowMs: number): void {
    this.lastSentAtMs = nowMs
    this.lastPhase = payload.phase
    const deepLinkUrl = buildSessionDeepLink(payload.sessionID, payload.hostId)
    void this.invokeRpc("liveActivity.update", {
      sessionID: payload.sessionID,
      ...(payload.hostId ? { hostId: payload.hostId } : {}),
      title: payload.title,
      phase: payload.phase,
      ...(payload.stepLabel ? { stepLabel: payload.stepLabel } : {}),
      ...(payload.stepNumber !== undefined ? { stepNumber: payload.stepNumber } : {}),
      ...(payload.totalSteps !== undefined ? { totalSteps: payload.totalSteps } : {}),
      deepLinkUrl
    }).catch(() => undefined)

    if (payload.phase === "completed" || payload.phase === "error") {
      this.completionHoldTimer = setTimeout(() => {
        this.completionHoldTimer = undefined
        this.lastPhase = "dismiss"
        void this.invokeRpc("liveActivity.update", {
          sessionID: payload.sessionID,
          ...(payload.hostId ? { hostId: payload.hostId } : {}),
          title: payload.title,
          phase: "dismiss",
          deepLinkUrl
        }).catch(() => undefined)
      }, this.completionHoldMs)
    }
  }
}

function describeClientMcpAction(toolName: MobileClientMcpTool): string {
  switch (toolName) {
    case "mobile.capture_photo":
      return "Camera photo"
    case "mobile.open_url":
      return "Open link"
    case "mobile.share_file":
      return "Share item"
    case "mobile.calendar":
      return "Calendar access"
    case "mobile.reminders":
      return "Reminders"
    case "mobile.contacts":
      return "Contacts lookup"
    case "mobile.location":
      return "Current location"
    case "mobile.timers":
      return "Device timer"
  }
}

function summarizeClientMcpTarget(item: PendingClientMcpConsentItem): string {
  if (item.toolName === "mobile.open_url") {
    return typeof item.args["url"] === "string" ? item.args["url"] : "External link"
  }
  if (item.toolName === "mobile.share_file") {
    return typeof item.args["title"] === "string" && item.args["title"].trim().length > 0
      ? item.args["title"]
      : typeof item.args["fileName"] === "string"
        ? item.args["fileName"]
        : "Session artifact"
  }
  if (item.toolName === "mobile.calendar") {
    const action = typeof item.args["action"] === "string" ? item.args["action"] : "list"
    const title = typeof item.args["title"] === "string" ? item.args["title"].trim() : ""
    return action === "create" && title ? `Add ${title}` : "Read upcoming events"
  }
  if (item.toolName === "mobile.reminders") {
    const title = typeof item.args["title"] === "string" ? item.args["title"].trim() : ""
    return title ? title : "Read active reminders"
  }
  if (item.toolName === "mobile.contacts") {
    const query = typeof item.args["query"] === "string" ? item.args["query"].trim() : ""
    return query ? `Find ${query}` : "Search device contacts"
  }
  if (item.toolName === "mobile.location") {
    return item.args["accuracy"] === "precise" ? "Share precise location" : "Share coarse location"
  }
  if (item.toolName === "mobile.timers") {
    const sec = typeof item.args["durationSec"] === "number" ? item.args["durationSec"] : 0
    return sec > 0 ? `Set ${Math.max(1, Math.round(sec / 60))}m timer` : "Manage device timers"
  }
  return typeof item.args["prompt"] === "string" && item.args["prompt"].trim().length > 0
    ? item.args["prompt"]
    : "Take one photo"
}

export interface VoiceSheetViewProps<Msg> {
  readonly open: boolean
  readonly voice: MobileVoiceDuplexState
  readonly activeTitle?: string | undefined
  readonly elapsedLabel?: string | undefined
  readonly clientMcpPrompt?: PendingClientMcpConsentItem | undefined
  readonly clientMcpBusy?: boolean | undefined
  readonly onClose: Msg
  readonly onToggleVoice: Msg
  readonly onToggleMute: Msg
  readonly onQuickCamera?: Msg | undefined
  readonly onApproveClientMcp?: ((callId: string) => Msg) | undefined
  readonly onDenyClientMcp?: ((callId: string) => Msg) | undefined
}

/**
 * Full-screen pure-OLED hands-free Voice Agent call sheet (`OVGAP-01`):
 * audio-reactive cyan PresenceOrb, live AEC captions, inline Screen Request consent card,
 * and tactile circular call dock (`0` hex literals).
 */
export const renderMobileVoiceDuplexSheet = <Msg>(
  h: Html.H<Msg>,
  props: VoiceSheetViewProps<Msg>
) => {
  const statusSubtitle = props.voice.lastError
    ? props.voice.lastError
    : props.voice.muted
      ? "Muted · Tap to speak"
      : props.voice.orbState === "speaking"
        ? "Speaking · Interrupt anytime"
        : props.voice.orbState === "thinking"
          ? "Thinking…"
          : props.voice.active
            ? props.voice.aecEnabled
              ? "Listening · Hardware AEC active"
              : "Listening"
            : "Hands-free voice call"

  const mcpPrompt = props.clientMcpPrompt

  return Drawer(h, {
    key: "voice-duplex-drawer",
    open: props.open,
    onClose: props.onClose,
    title: props.voice.active
      ? `Voice${props.elapsedLabel ? ` · ${props.elapsedLabel}` : ""}`
      : "Voice",
    className: "pm-voice-fullscreen-drawer",
    testId: "pm-voice-duplex-sheet",
    children: h.div.class("pm-voice-call-stage").children(
      props.activeTitle
        ? h.div.class("pm-voice-thread-pill").children(props.activeTitle)
        : null,
      h.div.class("pm-voice-orb-stage").children(
        h.div
          .class(
            props.voice.active && !props.voice.muted
              ? "pm-voice-orb-halo is-live"
              : "pm-voice-orb-halo"
          )
          .children(
            PresenceOrb(h, {
              state: props.voice.orbState,
              level: props.voice.level,
              size: 204,
              testId: "pm-voice-orb"
            })
          )
      ),
      h.div
        .class("pm-voice-caption-box")
        .attrs({ "data-testid": "pm-voice-captions" })
        .children(
          props.voice.lastTranscript
            ? h.p
                .class(
                  props.voice.transcriptInterim
                    ? "pm-voice-caption-text is-interim"
                    : "pm-voice-caption-text"
                )
                .children(`“${props.voice.lastTranscript}”`)
            : null,
          h.span.class("pm-voice-caption-status").children(statusSubtitle)
        ),
      mcpPrompt && props.onApproveClientMcp && props.onDenyClientMcp
        ? h.div
            .class("pm-voice-screen-card")
            .attrs({ "data-testid": "pm-voice-screen-request" })
            .children(
              h.div.class("pm-voice-screen-card-head").children(
                h.span.class("pm-voice-screen-badge").children(describeClientMcpAction(mcpPrompt.toolName)),
                h.span.class("pm-voice-screen-sub").children("Client tool")
              ),
              h.p.class("pm-voice-screen-body").children(summarizeClientMcpTarget(mcpPrompt)),
              h.div.class("pm-voice-screen-actions").children(
                Button(h, {
                  variant: "ghost",
                  color: "secondary",
                  disabled: props.clientMcpBusy === true,
                  onClick: () => props.onDenyClientMcp!(mcpPrompt.callId),
                  attrs: { "data-testid": "pm-voice-mcp-deny-btn" },
                  children: "Decline"
                }),
                Button(h, {
                  variant: "solid",
                  color: "primary",
                  loading: props.clientMcpBusy === true,
                  onClick: () => props.onApproveClientMcp!(mcpPrompt.callId),
                  attrs: { "data-testid": "pm-voice-mcp-allow-btn" },
                  children: "Share once"
                })
              )
            )
        : null,
      RowList(h, {
        label: "Voice status",
        children: [
          Row(h, {
            key: "voice-aec-row",
            pair: {
              primary: "Echo guard",
              muted: props.voice.aecEnabled ? "Hardware active" : "Standby"
            },
            ring: { state: props.voice.active ? "active" : "idle" },
            testId: "pm-voice-aec-row"
          })
        ]
      }),
      h.div.class("pm-voice-call-dock").children(
        props.voice.active
          ? Button(h, {
              variant: "ghost",
              color: "secondary",
              onClick: props.onToggleMute,
              attrs: { "data-testid": "pm-voice-mute-btn" },
              children: props.voice.muted ? "Unmute" : "Mute"
            })
          : null,
        props.onQuickCamera
          ? Button(h, {
              variant: "ghost",
              color: "secondary",
              onClick: props.onQuickCamera,
              attrs: { "data-testid": "pm-voice-camera-btn" },
              children: "Camera"
            })
          : null,
        Button(h, {
          variant: "solid",
          color: "primary",
          onClick: props.onToggleVoice,
          attrs: {
            "data-testid": "pm-voice-toggle-btn",
            "data-voice-active": props.voice.active ? "true" : "false"
          },
          children: props.voice.active ? "End voice" : "Start voice"
        })
      )
    )
  })
}

export interface ClientMcpConsentSheetProps<Msg> {
  readonly prompt: PendingClientMcpConsentItem | undefined
  readonly busy?: boolean | undefined
  readonly onApprove: (callId: string) => Msg
  readonly onDeny: (callId: string) => Msg
}

/**
 * Darklit v2 user-consent sheet for reverse mobile MCP calls (`<= 35` words, `0` hex literals).
 */
export const renderClientMcpConsentSheet = <Msg>(
  h: Html.H<Msg>,
  props: ClientMcpConsentSheetProps<Msg>
) => {
  const prompt = props.prompt
  return Drawer(h, {
    key: "client-mcp-consent-drawer",
    open: prompt !== undefined,
    onClose: prompt ? props.onDeny(prompt.callId) : (undefined as unknown as Msg),
    title: "Device access",
    testId: "pm-client-mcp-consent-sheet",
    children: prompt
      ? h.div.class("flex flex-col gap-4 py-2").children(
          RowList(h, {
            label: "Requested capability",
            children: [
              Row(h, {
                key: "client-mcp-action-row",
                pair: {
                  primary: "Action",
                  muted: describeClientMcpAction(prompt.toolName)
                },
                ring: { state: "semantic", tone: "warn" },
                subtitle: summarizeClientMcpTarget(prompt),
                testId: "pm-client-mcp-action-row"
              })
            ]
          }),
          h.div.class("flex items-center justify-end gap-2 pt-1").children(
            Button(h, {
              variant: "ghost",
              color: "secondary",
              disabled: props.busy === true,
              onClick: () => props.onDeny(prompt.callId),
              attrs: { "data-testid": "pm-client-mcp-deny-btn" },
              children: "Deny"
            }),
            Button(h, {
              variant: "solid",
              color: "primary",
              loading: props.busy === true,
              onClick: () => props.onApprove(prompt.callId),
              attrs: { "data-testid": "pm-client-mcp-allow-btn" },
              children: "Allow once"
            })
          )
        )
      : null
  })
}
