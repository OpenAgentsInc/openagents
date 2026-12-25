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
  DesktopOpenAgentsOsIdeMethod,
  DesktopOsName,
  DesktopProviderIdeMethod,
  DesktopSessionIdeMethod,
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
  PirateFaceRepoFileInfo,
  PirateFaceRepoInfoResult,
  PirateFaceSearchResult,
  PirateFaceSearchRow,
  Qwen4CompanionId,
  SwarmActivePieceSnapshot,
  SwarmDiscoverySnapshot,
  SwarmInspectTorrentFileEntry,
  SwarmInspectTorrentResult,
  SwarmPeerSnapshot,
  SwarmSubmitFileSummary,
  SwarmSubmitResult,
  SwarmTorrentEdition,
  SwarmTorrentFileEntry,
  SwarmTorrentHeaderGate,
  SwarmTorrentRowSnapshot,
  SwarmTorrentState,
  SwarmTrackerSnapshot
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
  DesktopOpenAgentsOsIdeMethod,
  DesktopOsName,
  DesktopProviderIdeMethod,
  DesktopSessionIdeMethod,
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
  PirateFaceRepoFileInfo,
  PirateFaceRepoInfoResult,
  PirateFaceSearchResult,
  PirateFaceSearchRow,
  Qwen4CompanionId,
  SwarmActivePieceSnapshot,
  SwarmDiscoverySnapshot,
  SwarmInspectTorrentFileEntry,
  SwarmInspectTorrentResult,
  SwarmPeerSnapshot,
  SwarmSubmitFileSummary,
  SwarmSubmitResult,
  SwarmTorrentEdition,
  SwarmTorrentFileEntry,
  SwarmTorrentHeaderGate,
  SwarmTorrentRowSnapshot,
  SwarmTorrentState,
  SwarmTrackerSnapshot
}

export const ARTIFACT_PROTOCOL = "oa-artifact" as const
export const ARTIFACT_HOST = "preview" as const
export const MCP_APP_PROTOCOL = "oa-mcp-app" as const
export const MCP_APP_HOST = "panel" as const

export const MCP_APP_DISPLAY_MODES = ["inline", "panel", "sidebar", "fullscreen"] as const
export const McpAppDisplayModeSchema = Schema.Literals(MCP_APP_DISPLAY_MODES)
export type McpAppDisplayMode = typeof McpAppDisplayModeSchema.Type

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
  SYSTEM_RESUME: "oa:desktop:system-resume",
  MCP_APP_BRIDGE_INIT: "oa:desktop:mcp-app-bridge-init",
  MCP_APP_TERMINATED: "oa:desktop:mcp-app-terminated",
  MCP_APP_GRANT_SUBFRAME_GESTURE: "oa:desktop:mcp-app-grant-subframe-gesture",
  REGISTER_INLINE_MCP_APP_HTML: "oa:desktop:register-inline-mcp-app-html",
  STREAM_PORT: "oa:desktop:stream-port",
  COALESCE_SHM_READ: "oa:desktop:coalesce-shm-read",
  COALESCE_SHM_WRITE: "oa:desktop:coalesce-shm-write"
} as const

export const DEFAULT_STREAM_COALESCE_MS = 16 as const
export const DEFAULT_STREAM_HIGH_WATER_MARK = 64 as const
export const DEFAULT_STREAM_LOW_WATER_MARK = 32 as const

export type DesktopGitExtendedIdeMethod = DesktopGitIdeMethod | "ideGitDiffAll"
export type DesktopFilesExtendedIdeMethod =
  | DesktopFilesIdeMethod
  | "ideLspHover"
  | "ideLspDefinition"

export interface DesktopStreamPortHandshake {
  readonly streamId: string
  readonly highWaterMark: number
}

export interface DesktopStreamFrame {
  readonly type: "stream_frame"
  readonly seq: number
  readonly kind: "event" | "ide_event"
  readonly payload: Record<string, unknown>
  readonly coalescedCount?: number | undefined
}

export type DesktopStreamControlMessage =
  | { readonly type: "ready" }
  | { readonly type: "ack"; readonly seq: number }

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
  | "localModelSetSurgicalLora"
  | "localModelGetSurgicalLora"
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
  maxDownloadMbps: Schema.optional(Schema.Finite),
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
    if (decoded.maxDownloadMbps !== undefined && decoded.maxDownloadMbps < 0) {
      return { ok: false, error: "maxDownloadMbps must be >= 0." }
    }
    return {
      ok: true,
      value: {
        ...(decoded.seedEnabled !== undefined ? { seedEnabled: decoded.seedEnabled } : {}),
        ...(decoded.maxUploadMbps !== undefined ? { maxUploadMbps: decoded.maxUploadMbps } : {}),
        ...(decoded.maxDownloadMbps !== undefined
          ? { maxDownloadMbps: decoded.maxDownloadMbps }
          : {}),
        ...(decoded.hfFirst !== undefined ? { hfFirst: decoded.hfFirst } : {})
      }
    }
  } catch {
    return { ok: false, error: "Invalid localModelSetSwarmConfig payload." }
  }
}

export const SwarmTorrentActionKindSchema = Schema.Literals([
  "pause",
  "resume",
  "pauseAll",
  "resumeAll",
  "verify",
  "reannounce",
  "reannounceAll",
  "detach",
  "revealInFinder"
])
export type SwarmTorrentActionKind = typeof SwarmTorrentActionKindSchema.Type

export const SwarmTorrentActionParamsSchema = Schema.Struct({
  action: SwarmTorrentActionKindSchema,
  torrentId: Schema.optional(Schema.String),
  filePath: Schema.optional(Schema.String)
})

export const validateSwarmTorrentActionParams = (
  raw: unknown
):
  | { readonly ok: true; readonly value: typeof SwarmTorrentActionParamsSchema.Type }
  | { readonly ok: false; readonly error: string } => {
  try {
    const decoded = Schema.decodeUnknownSync(SwarmTorrentActionParamsSchema)(raw)
    const torrentId = decoded.torrentId?.trim() || undefined
    const filePath = decoded.filePath?.trim() || undefined
    const globalAction =
      decoded.action === "pauseAll" ||
      decoded.action === "resumeAll" ||
      decoded.action === "reannounceAll"
    if (!globalAction && !torrentId && !filePath) {
      return { ok: false, error: `Action "${decoded.action}" requires torrentId or filePath.` }
    }
    if (
      (torrentId && /[\r\n\0]/.test(torrentId)) ||
      (filePath && /[\r\n\0]/.test(filePath))
    ) {
      return { ok: false, error: "Invalid control characters in torrent target." }
    }
    return {
      ok: true,
      value: {
        action: decoded.action,
        ...(torrentId ? { torrentId } : {}),
        ...(filePath ? { filePath } : {})
      }
    }
  } catch {
    return { ok: false, error: "Invalid localModelSwarmAction payload." }
  }
}

export const SwarmSearchParamsSchema = Schema.Struct({
  query: Schema.String,
  offline: Schema.optional(Schema.Boolean),
  syncIndex: Schema.optional(Schema.Boolean)
})

export const validateSwarmSearchParams = (
  raw: unknown
):
  | { readonly ok: true; readonly value: typeof SwarmSearchParamsSchema.Type }
  | { readonly ok: false; readonly error: string } => {
  try {
    const decoded = Schema.decodeUnknownSync(SwarmSearchParamsSchema)(raw)
    const query = decoded.query.trim()
    if (query.length > 160 || /[\r\n\0]/.test(query)) {
      return { ok: false, error: "Search query must be <= 160 printable characters." }
    }
    return {
      ok: true,
      value: {
        query,
        ...(decoded.offline !== undefined ? { offline: decoded.offline } : {}),
        ...(decoded.syncIndex !== undefined ? { syncIndex: decoded.syncIndex } : {})
      }
    }
  } catch {
    return { ok: false, error: "Invalid localModelSwarmSearch payload." }
  }
}

export const SwarmRepoInfoParamsSchema = Schema.Struct({
  repoId: Schema.String
})

export const validateSwarmRepoInfoParams = (
  raw: unknown
):
  | { readonly ok: true; readonly value: { readonly repoId: string } }
  | { readonly ok: false; readonly error: string } => {
  try {
    const decoded = Schema.decodeUnknownSync(SwarmRepoInfoParamsSchema)(raw)
    const repoId = decoded.repoId.trim()
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(repoId)) {
      return { ok: false, error: "Expected repoId in ORG/MODEL format." }
    }
    return { ok: true, value: { repoId } }
  } catch {
    return { ok: false, error: "Invalid localModelSwarmRepoInfo payload." }
  }
}

export const SwarmAddTransferParamsSchema = Schema.Struct({
  magnet: Schema.optional(Schema.String),
  torrentPath: Schema.optional(Schema.String),
  webseedUrl: Schema.optional(Schema.String),
  repoId: Schema.optional(Schema.String),
  pathInRepo: Schema.optional(Schema.String),
  sha256: Schema.optional(Schema.String),
  expectedBytes: Schema.optional(Schema.Finite),
  displayName: Schema.optional(Schema.String)
})

export const validateSwarmAddTransferParams = (
  raw: unknown
):
  | { readonly ok: true; readonly value: typeof SwarmAddTransferParamsSchema.Type }
  | { readonly ok: false; readonly error: string } => {
  try {
    const decoded = Schema.decodeUnknownSync(SwarmAddTransferParamsSchema)(raw)
    const magnet = decoded.magnet?.trim() || undefined
    const torrentPath = decoded.torrentPath?.trim() || undefined
    const webseedUrl = decoded.webseedUrl?.trim() || undefined
    const repoId = decoded.repoId?.trim() || undefined
    const pathInRepo = decoded.pathInRepo?.trim() || undefined
    const sha256 = decoded.sha256?.trim().toLowerCase() || undefined
    const displayName = decoded.displayName?.trim() || undefined

    if (!magnet && !torrentPath && !repoId && !webseedUrl) {
      return {
        ok: false,
        error: "Provide a magnet:? URI, .torrent file, PirateFace repoId, or HTTPS WebSeed URL."
      }
    }
    if (magnet && !magnet.toLowerCase().startsWith("magnet:?")) {
      return { ok: false, error: "Magnet URI must start with magnet:?." }
    }
    if (webseedUrl && !/^https?:\/\//i.test(webseedUrl)) {
      return { ok: false, error: "WebSeed fallback URL must use https:// (or loopback http://)." }
    }
    if (sha256 && !/^[0-9a-f]{64}$/.test(sha256)) {
      return { ok: false, error: "SHA-256 must be 64 hex characters." }
    }
    if (
      [magnet, torrentPath, webseedUrl, repoId, pathInRepo, displayName].some(
        (v) => v !== undefined && /[\r\n\0]/.test(v)
      )
    ) {
      return { ok: false, error: "Transfer fields contain invalid control characters." }
    }
    return {
      ok: true,
      value: {
        ...(magnet ? { magnet } : {}),
        ...(torrentPath ? { torrentPath } : {}),
        ...(webseedUrl ? { webseedUrl } : {}),
        ...(repoId ? { repoId } : {}),
        ...(pathInRepo ? { pathInRepo } : {}),
        ...(sha256 ? { sha256 } : {}),
        ...(decoded.expectedBytes !== undefined && decoded.expectedBytes > 0
          ? { expectedBytes: Math.trunc(decoded.expectedBytes) }
          : {}),
        ...(displayName ? { displayName } : {})
      }
    }
  } catch {
    return { ok: false, error: "Invalid localModelSwarmAddTransfer payload." }
  }
}

export const SwarmSubmitParamsSchema = Schema.Struct({
  repoId: Schema.String,
  filePaths: Schema.Array(Schema.String),
  quant: Schema.optional(Schema.String),
  revision: Schema.optional(Schema.String),
  license: Schema.optional(Schema.String),
  direct: Schema.optional(Schema.Boolean),
  dryRun: Schema.optional(Schema.Boolean)
})

export const validateSwarmSubmitParams = (
  raw: unknown
):
  | { readonly ok: true; readonly value: typeof SwarmSubmitParamsSchema.Type }
  | { readonly ok: false; readonly error: string } => {
  try {
    const decoded = Schema.decodeUnknownSync(SwarmSubmitParamsSchema)(raw)
    const repoId = decoded.repoId.trim()
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(repoId)) {
      return { ok: false, error: "Repository must be in ORG/MODEL format (e.g. Qwen/Qwen3-8B-GGUF)." }
    }
    const filePaths = decoded.filePaths
      .map((p) => p.trim())
      .filter((p) => p.length > 0 && !/[\r\n\0]/.test(p))
    if (filePaths.length === 0 || filePaths.length > 16) {
      return { ok: false, error: "Select 1 to 16 local model weight files to publish." }
    }
    const quant = decoded.quant?.trim() || undefined
    const revision = decoded.revision?.trim() || undefined
    const license = decoded.license?.trim() || undefined
    if ([quant, revision, license].some((v) => v !== undefined && /[\r\n\0]/.test(v))) {
      return { ok: false, error: "Invalid control characters in publish parameters." }
    }
    return {
      ok: true,
      value: {
        repoId,
        filePaths,
        ...(quant ? { quant } : {}),
        ...(revision ? { revision } : {}),
        ...(license ? { license } : {}),
        ...(decoded.direct !== undefined ? { direct: decoded.direct } : {}),
        dryRun: decoded.dryRun !== false
      }
    }
  } catch {
    return { ok: false, error: "Invalid localModelSwarmSubmit payload." }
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

export const validateMcpAppDisplayMode = (raw: unknown): McpAppDisplayMode | null => {
  const decoded = Schema.decodeUnknownOption(McpAppDisplayModeSchema)(raw)
  return decoded._tag === "Some" ? decoded.value : null
}

export interface McpAppFrameProcessIdentity {
  readonly processId: number
  readonly osProcessId?: number | undefined
  readonly url?: string | null | undefined
}

export const McpAppFrameProcessIdentitySchema = Schema.Struct({
  processId: Schema.Finite,
  osProcessId: Schema.optional(Schema.Finite),
  url: Schema.optional(Schema.NullOr(Schema.String))
})

export const McpAppBridgeInitRequestSchema = Schema.Struct({
  requestId: Schema.Union([Schema.String, Schema.Finite]),
  frameUrl: Schema.optional(Schema.String),
  displayMode: Schema.optional(McpAppDisplayModeSchema)
})
export type McpAppBridgeInitRequest = typeof McpAppBridgeInitRequestSchema.Type

export interface DesktopMcpAppBridgeInitParams {
  readonly requestId: string | number
  readonly frameUrl?: string | undefined
  readonly displayMode?: McpAppDisplayMode | undefined
}

export interface DesktopMcpAppBridgeInitResult {
  readonly ok: boolean
  readonly serialized?: string | undefined
  readonly displayMode?: string | undefined
  readonly availableDisplayModes?: ReadonlyArray<string> | undefined
  readonly error?: string | undefined
  readonly reason?: string | undefined
}

export interface DesktopMcpAppTerminatedEvent {
  readonly appId: string
  readonly frameUrl: string
  readonly guestOsPid: number | null
  readonly frameProcessId: number | null
  readonly hostProcessId: number | null
  readonly reason: string
  readonly detail: string
  readonly sigkillSent: boolean
  readonly quarantined: boolean
  readonly uiState: string
  readonly terminatedAtMs: number
}

export const RegisterInlineMcpAppHtmlRequestSchema = Schema.Struct({
  namespace: Schema.optional(Schema.String),
  panelId: Schema.optional(Schema.String),
  id: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  html: Schema.optional(Schema.String),
  htmlBody: Schema.optional(Schema.String),
  resourceUri: Schema.optional(Schema.String),
  surfaces: Schema.optional(Schema.Array(McpAppDisplayModeSchema)),
  defaultDisplayMode: Schema.optional(McpAppDisplayModeSchema)
})

export interface DesktopRegisterInlineMcpAppHtmlParams {
  readonly namespace?: string | undefined
  readonly panelId?: string | undefined
  readonly id?: string | undefined
  readonly title?: string | undefined
  readonly html?: string | undefined
  readonly htmlBody?: string | undefined
  readonly resourceUri?: string | undefined
  readonly surfaces?: ReadonlyArray<McpAppDisplayMode> | undefined
  readonly defaultDisplayMode?: McpAppDisplayMode | undefined
}

export interface DesktopRegisterInlineMcpAppHtmlResult {
  readonly ok: boolean
  readonly url?: string | undefined
  readonly frameUrl?: string | undefined
  readonly namespace?: string | undefined
  readonly panelId?: string | undefined
  readonly error?: string | undefined
  readonly reason?: string | undefined
}

export interface ValidatedRegisterInlineMcpAppHtmlRequest {
  readonly namespace: string
  readonly panelId?: string | undefined
  readonly title: string
  readonly htmlBody: string
  readonly resourceUri?: string | undefined
  readonly surfaces?: ReadonlyArray<McpAppDisplayMode> | undefined
  readonly defaultDisplayMode?: McpAppDisplayMode | undefined
}

export const MAX_INLINE_MCP_APP_HTML_BYTES = 4 * 1024 * 1024

export const validateRegisterInlineMcpAppHtmlRequest = (
  raw: unknown
):
  | { readonly ok: true; readonly value: ValidatedRegisterInlineMcpAppHtmlRequest }
  | { readonly ok: false; readonly error: string } => {
  const decoded = Schema.decodeUnknownOption(RegisterInlineMcpAppHtmlRequestSchema)(raw)
  if (decoded._tag === "None") {
    return { ok: false, error: "Invalid inline MCP App registration payload." }
  }
  const val = decoded.value
  const htmlSource = val.htmlBody ?? val.html
  if (typeof htmlSource !== "string" || htmlSource.trim().length === 0) {
    return { ok: false, error: "Inline MCP App html content must be a non-empty string." }
  }
  if (utf8ByteLength(htmlSource) > MAX_INLINE_MCP_APP_HTML_BYTES) {
    return { ok: false, error: "Inline MCP App html exceeds 4 MiB ceiling." }
  }
  const namespace = (val.namespace?.trim() || "inline").slice(0, 64)
  const rawPanelId = (val.panelId?.trim() || val.id?.trim() || "").slice(0, 96)
  const title = (val.title?.trim() || `${namespace}/${rawPanelId || "panel"}`).slice(0, 160)
  return {
    ok: true,
    value: {
      namespace,
      ...(rawPanelId ? { panelId: rawPanelId } : {}),
      title,
      htmlBody: htmlSource,
      ...(val.resourceUri?.trim() ? { resourceUri: val.resourceUri.trim() } : {}),
      ...(val.surfaces && val.surfaces.length > 0 ? { surfaces: val.surfaces } : {}),
      ...(val.defaultDisplayMode ? { defaultDisplayMode: val.defaultDisplayMode } : {})
    }
  }
}

export const GrantMcpSubframeGestureObjectSchema = Schema.Struct({
  appId: Schema.optional(Schema.String),
  frameUrl: Schema.optional(Schema.String)
})

export const validateGrantMcpSubframeGestureRequest = (
  raw: unknown
): { readonly appId: string } | null => {
  if (typeof raw === "string") {
    const trimmed = raw.trim()
    return trimmed.length > 0 && trimmed.length <= 512 ? { appId: trimmed } : null
  }
  const decoded = Schema.decodeUnknownOption(GrantMcpSubframeGestureObjectSchema)(raw)
  if (decoded._tag === "None") return null
  const candidate = (decoded.value.appId ?? decoded.value.frameUrl ?? "").trim()
  return candidate.length > 0 && candidate.length <= 512 ? { appId: candidate } : null
}

export const IdeGitDiffAllParamsSchema = Schema.Struct({
  cwd: Schema.optional(Schema.String),
  mode: Schema.optional(Schema.Literals(["working", "staged"]))
})

export const validateIdeGitDiffAllParams = (
  raw: unknown
): { readonly mode: "working" | "staged"; readonly cwd?: string | undefined } => {
  const decoded = Schema.decodeUnknownOption(IdeGitDiffAllParamsSchema)(raw ?? {})
  if (decoded._tag === "None") return { mode: "working" }
  const cleanCwd = decoded.value.cwd?.trim()
  return {
    mode: decoded.value.mode ?? "working",
    ...(cleanCwd ? { cwd: cleanCwd } : {})
  }
}

export const DesktopStreamControlMessageSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal("ready") }),
  Schema.Struct({
    type: Schema.Literal("ack"),
    seq: Schema.Finite
  })
])

export const validateDesktopStreamControlMessage = (
  raw: unknown
): DesktopStreamControlMessage | null => {
  const decoded = Schema.decodeUnknownOption(DesktopStreamControlMessageSchema)(raw)
  if (decoded._tag === "None") return null
  if (decoded.value.type === "ready") return { type: "ready" }
  const seq = Math.trunc(decoded.value.seq)
  return seq >= 0 ? { type: "ack", seq } : null
}

export const IdeLspQueryParamsSchema = Schema.Struct({
  relPath: Schema.optional(Schema.String),
  filePath: Schema.optional(Schema.String),
  line: Schema.Finite,
  character: Schema.optional(Schema.Finite),
  column: Schema.optional(Schema.Finite),
  symbol: Schema.optional(Schema.String)
})

export interface ValidatedIdeLspQueryParams {
  readonly relPath: string
  readonly line: number
  readonly character?: number | undefined
  readonly symbol?: string | undefined
}

export const validateIdeLspQueryParams = (
  raw: unknown
):
  | { readonly ok: true; readonly value: ValidatedIdeLspQueryParams }
  | { readonly ok: false; readonly error: string } => {
  const decoded = Schema.decodeUnknownOption(IdeLspQueryParamsSchema)(raw)
  if (decoded._tag === "None") {
    return { ok: false, error: "Invalid LSP query parameters." }
  }
  const relPath = (decoded.value.relPath ?? decoded.value.filePath ?? "").trim()
  if (!relPath || relPath.length > 1024 || /[\r\n\0]/.test(relPath)) {
    return { ok: false, error: "Valid workspace relative file path is required." }
  }
  const line = Math.max(1, Math.trunc(decoded.value.line))
  const rawChar = decoded.value.character ?? decoded.value.column
  const character =
    rawChar !== undefined && Number.isFinite(rawChar) ? Math.max(1, Math.trunc(rawChar)) : undefined
  const symbol = decoded.value.symbol?.trim() || undefined
  return {
    ok: true,
    value: {
      relPath,
      line,
      ...(character !== undefined ? { character } : {}),
      ...(symbol ? { symbol } : {})
    }
  }
}

export const validateMcpAppBridgeInitRequest = (
  raw: unknown
): McpAppBridgeInitRequest | null => {
  const decoded = Schema.decodeUnknownOption(McpAppBridgeInitRequestSchema)(raw)
  if (decoded._tag === "None") return null
  if (typeof decoded.value.requestId === "string" && decoded.value.requestId.trim().length === 0) {
    return null
  }
  const trimmedFrameUrl = decoded.value.frameUrl?.trim()
  return {
    requestId: decoded.value.requestId,
    ...(trimmedFrameUrl ? { frameUrl: trimmedFrameUrl } : {}),
    ...(decoded.value.displayMode !== undefined ? { displayMode: decoded.value.displayMode } : {})
  }
}

/**
 * Verifies out-of-process renderer isolation (`frame.processId !== appPage.processId`)
 * before delivering MCP App bridge initialization (`PLG-04`, `#14931`).
 */
export const isOutOfProcessMcpFrame = (
  frame: McpAppFrameProcessIdentity | null | undefined,
  appPage: McpAppFrameProcessIdentity | null | undefined
): boolean => {
  if (!frame || !appPage) return false
  if (!Number.isInteger(frame.processId) || frame.processId <= 0) return false
  if (!Number.isInteger(appPage.processId) || appPage.processId <= 0) return false
  if (frame.processId === appPage.processId) return false
  if (
    frame.osProcessId !== undefined &&
    appPage.osProcessId !== undefined &&
    Number.isInteger(frame.osProcessId) &&
    Number.isInteger(appPage.osProcessId) &&
    frame.osProcessId > 0 &&
    appPage.osProcessId > 0 &&
    frame.osProcessId === appPage.osProcessId
  ) {
    return false
  }
  return true
}
