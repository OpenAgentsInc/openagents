// Firm reason: 6 (Electron IPC channel definitions & Effect Schema boundary validators shared across main, preload, and renderer).
import { Schema } from "effect"
import type {
  DesktopAuthIdeMethod,
  DesktopFilesIdeMethod,
  DesktopGitIdeMethod,
  DesktopIdeInvokeMethod,
  DesktopIdeInvokeRequest,
  DesktopIdeTab,
  DesktopLocalModelIdeEvent,
  DesktopLocalModelIdeMethod,
  DesktopModelOption,
  DesktopOsName,
  DesktopProviderIdeMethod,
  DesktopSessionIdeMethod,
  DesktopTerminalIdeMethod,
  ErgoEndpointStatus,
  FireworksApiKeySource,
  FireworksEndpointStatus,
  LocalModelBackend,
  LocalModelCompanionSnapshot,
  LocalModelDownloadSnapshot,
  LocalModelDsparkSnapshot,
  LocalModelHardwareSnapshot,
  LocalModelHardwareVerdict,
  LocalModelQwen4ServerSnapshot,
  LocalModelQwen4Snapshot,
  LocalModelReasoningEffort,
  LocalModelServerSnapshot,
  LocalModelServerState,
  LocalModelSnapshot,
  LocalModelTelemetrySnapshot,
  LocalModelVariantSnapshot,
  LocalModelVariantState,
  Qwen4CompanionId,
  SubqEndpointStatus
} from "@openagentsinc/shared/electron-bridge.ts"

export type {
  DesktopAuthIdeMethod,
  DesktopFilesIdeMethod,
  DesktopGitIdeMethod,
  DesktopIdeInvokeMethod,
  DesktopIdeInvokeRequest,
  DesktopIdeTab,
  DesktopLocalModelIdeEvent,
  DesktopLocalModelIdeMethod,
  DesktopModelOption,
  DesktopOsName,
  DesktopProviderIdeMethod,
  DesktopSessionIdeMethod,
  DesktopTerminalIdeMethod,
  ErgoEndpointStatus,
  FireworksApiKeySource,
  FireworksEndpointStatus,
  LocalModelBackend,
  LocalModelCompanionSnapshot,
  LocalModelDownloadSnapshot,
  LocalModelDsparkSnapshot,
  LocalModelHardwareSnapshot,
  LocalModelHardwareVerdict,
  LocalModelQwen4ServerSnapshot,
  LocalModelQwen4Snapshot,
  LocalModelReasoningEffort,
  LocalModelServerSnapshot,
  LocalModelServerState,
  LocalModelSnapshot,
  LocalModelTelemetrySnapshot,
  LocalModelVariantSnapshot,
  LocalModelVariantState,
  Qwen4CompanionId,
  SubqEndpointStatus
}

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

// ── Schema-Typed Electron IPC & Untrusted MCP Bridge Validators (#14271) ──

export const Qwen4CompanionIdSchema = Schema.Literals([
  "qwen4-mtp-q4km",
  "qwen4-mmproj-bf16"
])

export const LocalModelCompanionParamsSchema = Schema.Struct({
  companionId: Qwen4CompanionIdSchema,
  enabled: Schema.optional(Schema.Boolean),
  autoDownload: Schema.optional(Schema.Boolean)
})

export const DesktopGpuVendorSchema = Schema.Literals([
  "apple",
  "nvidia",
  "amd",
  "intel",
  "unknown"
])
export type DesktopGpuVendor = typeof DesktopGpuVendorSchema.Type

export const DesktopGpuMemoryTypeSchema = Schema.Literals([
  "discrete",
  "unified",
  "none"
])
export type DesktopGpuMemoryType = typeof DesktopGpuMemoryTypeSchema.Type

export const DesktopGpuDiagnosticCodeSchema = Schema.Literals([
  "driver_too_old",
  "windows_driver_update_required",
  "amd_unified_apu_detected",
  "amd_discrete_detected",
  "intel_arc_detected"
])
export type DesktopGpuDiagnosticCode = typeof DesktopGpuDiagnosticCodeSchema.Type

export const DesktopLocalModelExtendedVerdictSchema = Schema.Literals([
  "LM_HW_OK",
  "LM_HW_INTEL_MAC",
  "LM_HW_LOW_RAM_MAC",
  "LM_HW_NO_GPU",
  "LM_HW_LOW_VRAM_CUDA",
  "LM_HW_VRAM_CONTENTION",
  "LM_HW_DRIVER_TOO_OLD",
  "LM_HW_UNSUPPORTED_GPU_VENDOR"
])
export type DesktopLocalModelExtendedVerdict = typeof DesktopLocalModelExtendedVerdictSchema.Type

export const LocalModelGpuDeviceSnapshotSchema = Schema.Struct({
  index: Schema.Finite,
  vendor: DesktopGpuVendorSchema,
  name: Schema.String,
  pciDeviceId: Schema.optional(Schema.String),
  memoryType: DesktopGpuMemoryTypeSchema,
  vramTotalMB: Schema.Finite,
  vramFreeMB: Schema.Finite,
  vramUsedByOthersMB: Schema.Finite,
  contentionWarning: Schema.Boolean,
  smMajor: Schema.Finite,
  smMinor: Schema.Finite,
  appleFamily: Schema.Finite,
  integratedIgpu: Schema.Boolean,
  interconnectRank: Schema.Finite,
  supportedByEngine: Schema.Boolean,
  diagnosticCode: Schema.NullOr(DesktopGpuDiagnosticCodeSchema)
})
export type LocalModelGpuDeviceSnapshot = typeof LocalModelGpuDeviceSnapshotSchema.Type

export interface LocalModelHardwareV2Snapshot
  extends Omit<LocalModelHardwareSnapshot, "verdict"> {
  readonly verdict: DesktopLocalModelExtendedVerdict
  readonly schemaVersion?: 2 | undefined
  readonly driverVersion?: string | null | undefined
  readonly cudaDriverFloorOk?: boolean | undefined
  readonly temporarilyBlocked?: boolean | undefined
  readonly usableDeviceBytes?: number | undefined
  readonly displayMarginBytes?: number | undefined
  readonly diagnosticCode?: DesktopGpuDiagnosticCode | null | undefined
  readonly gpuVramFreeMB?: number | undefined
  readonly devices?: ReadonlyArray<LocalModelGpuDeviceSnapshot> | undefined
}

export type DesktopLocalModelLifecycleIdeMethod =
  | "localModelReprobeHardware"
  | "localModelPreflightHf"
  | "localModelStartBootstrap"
  | "localModelSetBootstrap"
  | "localModelSetEntryConfig"
  | "localModelSetLora"
  | "localModelQualify"

export type DesktopLocalModelExtendedIdeMethod =
  | DesktopLocalModelIdeMethod
  | DesktopLocalModelLifecycleIdeMethod

export const LocalModelBootstrapParamsSchema = Schema.Struct({
  enabled: Schema.Boolean
})

export const validateLocalModelBootstrapParams = (
  raw: unknown
):
  | { readonly ok: true; readonly value: { readonly enabled: boolean } }
  | { readonly ok: false; readonly error: string } => {
  try {
    const decoded = Schema.decodeUnknownSync(LocalModelBootstrapParamsSchema)(raw)
    return { ok: true, value: { enabled: decoded.enabled } }
  } catch {
    return {
      ok: false,
      error: "Invalid local model bootstrap payload (expected boolean enabled)."
    }
  }
}

export const LocalModelEntryReasoningEffortSchema = Schema.Literals([
  "off",
  "low",
  "medium",
  "high",
  "xhigh"
])

export const LocalModelEntryConfigParamsSchema = Schema.Struct({
  modelId: Schema.String,
  contextTokens: Schema.optional(Schema.Finite),
  mtpEnabled: Schema.optional(Schema.Boolean),
  visionEnabled: Schema.optional(Schema.Boolean),
  activeLoraId: Schema.optional(Schema.NullOr(Schema.String)),
  reasoningEffort: Schema.optional(LocalModelEntryReasoningEffortSchema)
})

export const validateLocalModelEntryConfigParams = (
  raw: unknown
):
  | { readonly ok: true; readonly value: typeof LocalModelEntryConfigParamsSchema.Type }
  | { readonly ok: false; readonly error: string } => {
  try {
    const decoded = Schema.decodeUnknownSync(LocalModelEntryConfigParamsSchema)(raw)
    const modelId = decoded.modelId.trim()
    if (!modelId) {
      return { ok: false, error: "modelId must be a non-empty string." }
    }
    return { ok: true, value: { ...decoded, modelId } }
  } catch {
    return {
      ok: false,
      error: "Invalid localModelSetEntryConfig payload."
    }
  }
}

export const LocalModelSetLoraParamsSchema = Schema.Struct({
  loraPath: Schema.NullOr(Schema.String),
  scale: Schema.optional(Schema.Finite),
  fallbackRestart: Schema.optional(Schema.Boolean)
})

export const validateLocalModelSetLoraParams = (
  raw: unknown
):
  | { readonly ok: true; readonly value: typeof LocalModelSetLoraParamsSchema.Type }
  | { readonly ok: false; readonly error: string } => {
  try {
    const decoded = Schema.decodeUnknownSync(LocalModelSetLoraParamsSchema)(raw)
    return {
      ok: true,
      value: {
        loraPath: decoded.loraPath !== null ? decoded.loraPath.trim() || null : null,
        ...(decoded.scale !== undefined ? { scale: decoded.scale } : {}),
        ...(decoded.fallbackRestart !== undefined
          ? { fallbackRestart: decoded.fallbackRestart }
          : {})
      }
    }
  } catch {
    return {
      ok: false,
      error: "Invalid localModelSetLora payload."
    }
  }
}

export const validateLocalModelCompanionParams = (
  raw: unknown
):
  | {
      readonly ok: true
      readonly value: {
        readonly companionId: Qwen4CompanionId
        readonly enabled?: boolean | undefined
        readonly autoDownload?: boolean | undefined
      }
    }
  | { readonly ok: false; readonly error: string } => {
  try {
    const decoded = Schema.decodeUnknownSync(LocalModelCompanionParamsSchema)(raw)
    return {
      ok: true,
      value: {
        companionId: decoded.companionId,
        ...(decoded.enabled !== undefined ? { enabled: decoded.enabled } : {}),
        ...(decoded.autoDownload !== undefined ? { autoDownload: decoded.autoDownload } : {})
      }
    }
  } catch {
    return {
      ok: false,
      error:
        'Invalid Qwen4 companion payload (expected companionId "qwen4-mtp-q4km" or "qwen4-mmproj-bf16").'
    }
  }
}

export const LocalModelSwarmConfigParamsSchema = Schema.Struct({
  seedEnabled: Schema.optional(Schema.Boolean),
  maxUploadMbps: Schema.optional(Schema.Finite),
  hfFirst: Schema.optional(Schema.Boolean)
})

export const validateLocalModelSwarmConfigParams = (
  raw: unknown
):
  | { readonly ok: true; readonly value: typeof LocalModelSwarmConfigParamsSchema.Type }
  | { readonly ok: false; readonly error: string } => {
  try {
    const decoded = Schema.decodeUnknownSync(LocalModelSwarmConfigParamsSchema)(raw)
    if (decoded.maxUploadMbps !== undefined && decoded.maxUploadMbps < 0) {
      return { ok: false, error: "maxUploadMbps must be >= 0." }
    }
    return { ok: true, value: decoded }
  } catch {
    return { ok: false, error: "Invalid localModelSetSwarmConfig payload." }
  }
}

export const LocalModelPiratefaceKeyParamsSchema = Schema.Struct({
  key: Schema.String
})

export const validateLocalModelPiratefaceKeyParams = (
  raw: unknown
):
  | { readonly ok: true; readonly value: { readonly key: string } }
  | { readonly ok: false; readonly error: string } => {
  try {
    const decoded = Schema.decodeUnknownSync(LocalModelPiratefaceKeyParamsSchema)(raw)
    const key = decoded.key.trim()
    if (key.length < 8 || key.length > 256 || /\s/.test(key)) {
      return { ok: false, error: "PirateFace key must be 8..256 non-whitespace characters." }
    }
    return { ok: true, value: { key } }
  } catch {
    return { ok: false, error: "Invalid localModelSetPiratefaceKey payload." }
  }
}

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
