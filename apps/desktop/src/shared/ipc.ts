// Firm reason: 6 (Electron IPC channel definitions & Effect Schema boundary validators shared across main, preload, and renderer).
import { Schema } from "effect"

export const ARTIFACT_PROTOCOL = "oa-artifact" as const
export const ARTIFACT_HOST = "preview" as const
export const MCP_APP_PROTOCOL = "oa-mcp-app" as const
export const MCP_APP_HOST = "panel" as const

/** Hard `256 KiB` ceiling for string-only `oa-mcp-app://` `postMessage` frames (#14271). */
export const MAX_MCP_APP_POSTMESSAGE_BYTES = 256 * 1024

export const OA_IPC = {
  MESSAGE: "oa:desktop:message",
  EVENT: "oa:desktop:event",
  ACK: "oa:desktop:ack",
  RPC: "oa:desktop:rpc",
  FOCUS: "oa:desktop:focus",
  SHORTCUT: "oa:desktop:shortcut",
  GET_INITIAL_STATE: "oa:desktop:initial-state",
  IDE_INVOKE: "oa:desktop:ide-invoke",
  IDE_EVENT: "oa:desktop:ide-event",
  UPDATE_TRAFFIC_LIGHT_POSITION: "oa:desktop:update-traffic-light-position",
  TITLEBAR_DOUBLE_CLICK: "oa:desktop:titlebar-double-click",
  SET_FULL_SCREEN: "oa:desktop:set-full-screen",
  FULL_SCREEN_CHANGE: "oa:desktop:full-screen-change",
  OPEN_NEW_WINDOW: "oa:desktop:open-new-window",
  OPEN_COMMAND_MENU: "oa:desktop:open-command-menu",
  SET_DOCK_BADGE: "oa:desktop:set-dock-badge",
  REPORT_THEME_CHANGE: "oa:desktop:report-theme-change",
  NATIVE_THEME_CHANGE: "oa:desktop:native-theme-change",
  NAV_GO_BACK: "oa:desktop:nav-go-back",
  NAV_GO_FORWARD: "oa:desktop:nav-go-forward",
  NAV_STATE_CHANGE: "oa:desktop:nav-state-change",
  DEEP_LINK: "oa:desktop:deep-link",
  REVEAL_IN_FILE_MANAGER: "oa:desktop:reveal-in-file-manager",
  PERFORM_HAPTIC: "oa:desktop:perform-haptic",
  SYSTEM_SUSPEND: "oa:desktop:system-suspend",
  SYSTEM_RESUME: "oa:desktop:system-resume"
} as const

export type DesktopOsName = "macos" | "linux" | "windows"

export type DesktopIdeTab = "files" | "review" | "terminal" | "context"

export interface DesktopInitialState {
  readonly os: DesktopOsName
  readonly cwd: string
  readonly recentCwds: ReadonlyArray<string>
  readonly version: string
  readonly channel: string
  readonly commit?: string | undefined
  readonly isDevBuild?: boolean | undefined
  readonly appVersionLabel?: string | undefined
  readonly colorTheme?: string | undefined
}

export interface DesktopAckPayload {
  readonly id: string
  readonly accepted: boolean
}

export interface DesktopRpcPayload {
  readonly id: string
  readonly result: Record<string, unknown>
}

export interface DesktopIdeInvokeRequest {
  readonly method: string
  readonly params?: Record<string, unknown> | undefined
}

export type LocalModelReasoningEffort = "low" | "medium" | "high"
export type LocalModelBackend = "metal" | "cuda" | "none"
export type LocalModelHardwareVerdict =
  | "LM_HW_OK"
  | "LM_HW_INTEL_MAC"
  | "LM_HW_LOW_RAM_MAC"
  | "LM_HW_NO_GPU"
  | "LM_HW_LOW_VRAM_CUDA"

export type LocalModelVariantState =
  | "not_installed"
  | "downloading"
  | "paused"
  | "verifying"
  | "ready"
  | "error"

export type LocalModelServerState = "idle" | "starting" | "ready" | "failed"

export interface LocalModelHardwareSnapshot {
  readonly probed: boolean
  readonly supported: boolean
  readonly verdict: LocalModelHardwareVerdict
  readonly reason: string
  readonly backend: LocalModelBackend
  readonly deviceName: string
  readonly unifiedMemory: boolean
  readonly systemRamGB: number
  readonly gpuVramTotalGB: number
  readonly appleFamily: number
  readonly smMajor: number
  readonly smMinor: number
  readonly recommendedCtx: number
  readonly recommendedVariantId: string
  readonly freeDiskBytes: number
  readonly binaryAvailable: boolean
  readonly probeError: string | null
}

export interface LocalModelVariantSnapshot {
  readonly id: string
  readonly name: string
  readonly shortLabel: string
  readonly quantization: string
  readonly fileName: string
  readonly expectedBytes: number
  readonly minRamGB: number
  readonly minVramGB: number
  readonly isCustom: boolean
  readonly baseVariantId: string | null
  readonly requiresHFToken: boolean
  readonly overlayKind: "lora" | "maple" | null
  readonly state: LocalModelVariantState
  readonly installed: boolean
  readonly supportedOnHardware: boolean
  readonly hardwareReason: string
  readonly downloadedBytes: number
  readonly totalBytes: number
  readonly verifyPct: number
  readonly error: string | null
}

export interface LocalModelDownloadSnapshot {
  readonly active: boolean
  readonly variantId: string | null
  readonly phase: "idle" | "downloading" | "verifying" | "paused"
  readonly downloadedBytes: number
  readonly totalBytes: number
  readonly pct: number
  readonly bytesPerSec: number
  readonly etaSeconds: number | null
  readonly verifyPct: number
}

export interface LocalModelDsparkSnapshot {
  readonly enabled: boolean
  readonly installed: boolean
  readonly active: boolean
  readonly state: LocalModelVariantState
  readonly fileName: string
  readonly expectedBytes: number
  readonly downloadedBytes: number
  readonly verifyPct: number
  readonly sha256: string
  readonly description: string
  readonly error: string | null
}

export interface LocalModelTelemetrySnapshot {
  readonly decodeTokPerSec: number
  readonly promptTokens: number
  readonly cachedTokens: number
  readonly cacheHitRate: number
  readonly completionTokens: number
  readonly reasoningTokens: number
  readonly prefillMs: number
  readonly decodeMs: number
  readonly elapsedMs: number
  readonly dsparkActive: boolean
  readonly costUsd: 0
  readonly atMs: number
}

export interface LocalModelServerSnapshot {
  readonly state: LocalModelServerState
  readonly port: number | null
  readonly baseUrl: string | null
  readonly engine: string | null
  readonly ctx: number | null
  readonly modelId: string | null
  readonly modelFile: string | null
  readonly loraFile: string
  readonly dsparkActive: boolean
  readonly error: string | null
}

export interface LocalModelSnapshot {
  readonly hardware: LocalModelHardwareSnapshot
  readonly activeVariantId: string
  readonly selectedVariantId: string
  readonly contextTokens: number
  readonly effectiveContextTokens: number
  readonly reasoningEffort: LocalModelReasoningEffort
  readonly prewarm: boolean
  readonly variants: ReadonlyArray<LocalModelVariantSnapshot>
  readonly download: LocalModelDownloadSnapshot
  readonly verifyPct: number
  readonly dspark: LocalModelDsparkSnapshot
  readonly server: LocalModelServerSnapshot
  readonly telemetry: LocalModelTelemetrySnapshot | null
  readonly logPath: string
  readonly modelsRootDir: string
  readonly hfTokenConfigured: boolean
}

export interface DesktopModelOption {
  readonly id: string
  readonly name: string
  readonly contextLimit: number
  readonly outputLimit: number
  readonly local?: boolean | undefined
  readonly ready?: boolean | undefined
}

export interface ErgoEndpointStatus {
  readonly url: string
  readonly configured: boolean
  readonly reachable: boolean
  readonly model: string | null
  readonly backend: string | null
  readonly gpus: number | null
  readonly specK: number | null
  readonly maxCtx: number | null
  readonly latencyMs: number | null
  readonly error: string | null
  readonly hasApiKey: boolean
  readonly checkedAtMs: number
}

export interface SubqEndpointStatus {
  readonly baseUrl: string
  readonly configured: boolean
  readonly reachable: boolean
  readonly model: string
  readonly latencyMs: number | null
  readonly error: string | null
  readonly checkedAtMs: number
}

export type FireworksApiKeySource = "desktop_secret" | "env" | "opencode_auth" | "none"

export interface FireworksEndpointStatus {
  readonly baseUrl: string
  readonly configured: boolean
  readonly reachable: boolean
  readonly model: string
  readonly wireModel: string
  readonly maxCtx: number
  readonly latencyMs: number | null
  readonly error: string | null
  readonly hasApiKey: boolean
  readonly keySource: FireworksApiKeySource
  readonly checkedAtMs: number
}

export interface DesktopLocalModelIdeEvent {
  readonly kind: "local_model"
  readonly snapshot: LocalModelSnapshot
}

// ── Schema-Typed Electron IPC & Untrusted MCP Bridge Validators (#14271) ──

export const DesktopIdeInvokeRequestSchema = Schema.Struct({
  method: Schema.String,
  params: Schema.optional(Schema.Record(Schema.String, Schema.Unknown))
})

export const TrafficLightPositionSchema = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite
})

export const ThemeChangeReportSchema = Schema.Struct({
  id: Schema.String,
  isDark: Schema.Boolean,
  backgroundColor: Schema.String,
  symbolColor: Schema.String
})

export const DockBadgeTextSchema = Schema.String

export const SetFullScreenSchema = Schema.Boolean

export const RevealInFileManagerSchema = Schema.String

export const ComputerUseActionKindSchema = Schema.Literals([
  "click",
  "double_click",
  "move",
  "drag",
  "scroll",
  "key",
  "type"
])

export const ComputerUseRectSchema = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
  width: Schema.Finite,
  height: Schema.Finite
})

export const ComputerUseWindowLayerSchema = Schema.Struct({
  windowId: Schema.Finite,
  ownerPid: Schema.Finite,
  ownerName: Schema.String,
  zOrder: Schema.Finite,
  bounds: ComputerUseRectSchema,
  onActiveSpace: Schema.Boolean
})

export const ComputerUseEnvironmentSnapshotSchema = Schema.Struct({
  secureEventInputEnabled: Schema.Boolean,
  focusedElementRole: Schema.optional(Schema.NullOr(Schema.String)),
  secureInputPid: Schema.optional(Schema.NullOr(Schema.Finite)),
  lastHumanHidAgeMs: Schema.Finite,
  windowsFrontToBack: Schema.Array(ComputerUseWindowLayerSchema)
})

export const ComputerUseActionProposalSchema = Schema.Struct({
  sessionId: Schema.String,
  action: ComputerUseActionKindSchema,
  targetPid: Schema.Finite,
  x: Schema.optional(Schema.Finite),
  y: Schema.optional(Schema.Finite),
  text: Schema.optional(Schema.String)
})

export const ComputerUseEvaluateParamsSchema = Schema.Struct({
  proposal: ComputerUseActionProposalSchema,
  snapshot: ComputerUseEnvironmentSnapshotSchema,
  grantedPids: Schema.optional(Schema.Array(Schema.Finite)),
  sessionHaloActive: Schema.optional(Schema.Boolean)
})

export type ValidatedComputerUseEvaluateParams = {
  readonly proposal: typeof ComputerUseActionProposalSchema.Type
  readonly snapshot: typeof ComputerUseEnvironmentSnapshotSchema.Type
  readonly grantedPids: Set<number>
  readonly sessionHaloActive: boolean
}

export const validateComputerUseEvaluateParams = (
  raw: unknown
):
  | { readonly ok: true; readonly value: ValidatedComputerUseEvaluateParams }
  | { readonly ok: false; readonly error: string } => {
  try {
    const decoded = Schema.decodeUnknownSync(ComputerUseEvaluateParamsSchema)(raw)
    if (decoded.proposal.sessionId.trim().length === 0) {
      return { ok: false, error: "proposal.sessionId must be a non-empty string." }
    }
    if (!Number.isInteger(decoded.proposal.targetPid) || decoded.proposal.targetPid <= 0) {
      return { ok: false, error: "proposal.targetPid must be a positive integer." }
    }
    const grantedPids = new Set<number>()
    for (const pid of decoded.grantedPids ?? []) {
      if (Number.isInteger(pid) && pid > 0) {
        grantedPids.add(pid)
      }
    }
    return {
      ok: true,
      value: {
        proposal: {
          ...decoded.proposal,
          sessionId: decoded.proposal.sessionId.trim()
        },
        snapshot: decoded.snapshot,
        grantedPids,
        sessionHaloActive: decoded.sessionHaloActive === true
      }
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Invalid computerUseEvaluate payload."
    }
  }
}

export const validateIdeInvokePayload = (
  raw: unknown
):
  | { readonly ok: true; readonly value: DesktopIdeInvokeRequest }
  | { readonly ok: false; readonly error: string } => {
  try {
    const decoded = Schema.decodeUnknownSync(DesktopIdeInvokeRequestSchema)(raw)
    if (decoded.method.trim().length === 0 || decoded.method.length > 128) {
      return { ok: false, error: "Invalid IDE invoke method length." }
    }
    return {
      ok: true,
      value: {
        method: decoded.method.trim(),
        ...(decoded.params !== undefined ? { params: decoded.params } : {})
      }
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Invalid DesktopIdeInvokeRequest payload."
    }
  }
}

export const validateTrafficLightPositionPayload = (
  raw: unknown
): { readonly x: number; readonly y: number } | null => {
  try {
    const pos = Schema.decodeUnknownSync(TrafficLightPositionSchema)(raw)
    return { x: Math.round(pos.x), y: Math.round(pos.y) }
  } catch {
    return null
  }
}

export const validateThemeChangePayload = (
  raw: unknown
): {
  readonly id: string
  readonly isDark: boolean
  readonly backgroundColor: string
  readonly symbolColor: string
} | null => {
  try {
    const parsed = Schema.decodeUnknownSync(ThemeChangeReportSchema)(raw)
    const id = parsed.id.trim()
    const bg = parsed.backgroundColor.trim()
    const sym = parsed.symbolColor.trim()
    if (!id || !/^#[0-9a-f]{6}$/i.test(bg) || !/^#[0-9a-f]{6}$/i.test(sym)) {
      return null
    }
    return {
      id,
      isDark: parsed.isDark,
      backgroundColor: bg,
      symbolColor: sym
    }
  } catch {
    return null
  }
}

export const McpAppJsonRpcEnvelopeSchema = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.optional(Schema.Union([Schema.String, Schema.Finite])),
  method: Schema.String,
  params: Schema.optional(Schema.Record(Schema.String, Schema.Unknown))
})
export type McpAppJsonRpcEnvelope = typeof McpAppJsonRpcEnvelopeSchema.Type

export type McpAppPostMessageValidation =
  | {
      readonly ok: true
      readonly byteLength: number
      readonly envelope: McpAppJsonRpcEnvelope
    }
  | {
      readonly ok: false
      readonly reason:
        | "non_string_payload"
        | "empty_payload"
        | "payload_exceeds_256kib"
        | "invalid_json"
        | "schema_validation_failed"
      readonly byteLength: number
    }

const utf8ByteLength = (text: string): number =>
  typeof Buffer !== "undefined"
    ? Buffer.byteLength(text, "utf8")
    : new TextEncoder().encode(text).byteLength

/**
 * Validates untrusted `oa-mcp-app://` `postMessage` frames (#14271):
 * - Drops any non-string structured-clone payload (`Object`, `Blob`, `ArrayBuffer`, `MessagePort`).
 * - Enforces a hard `<= 256 KiB` UTF-8 byte ceiling.
 * - Validates the parsed JSON-RPC 2.0 envelope through Effect `Schema`.
 */
export const validateMcpAppPostMessage = (raw: unknown): McpAppPostMessageValidation => {
  if (typeof raw !== "string") {
    return { ok: false, reason: "non_string_payload", byteLength: 0 }
  }
  const byteLength = utf8ByteLength(raw)
  if (byteLength === 0 || raw.trim().length === 0) {
    return { ok: false, reason: "empty_payload", byteLength }
  }
  if (byteLength > MAX_MCP_APP_POSTMESSAGE_BYTES) {
    return { ok: false, reason: "payload_exceeds_256kib", byteLength }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, reason: "invalid_json", byteLength }
  }
  try {
    const envelope = Schema.decodeUnknownSync(McpAppJsonRpcEnvelopeSchema)(parsed)
    if (envelope.method.trim().length === 0 || envelope.method.length > 128) {
      return { ok: false, reason: "schema_validation_failed", byteLength }
    }
    return { ok: true, byteLength, envelope }
  } catch {
    return { ok: false, reason: "schema_validation_failed", byteLength }
  }
}
