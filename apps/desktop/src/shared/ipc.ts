// Firm reason: 6 (Electron IPC channel definitions shared across main, preload, and renderer).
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
