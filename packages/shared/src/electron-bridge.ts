import { Option, Schema } from "effect"
import type { SurgeryScorecardDisplaySummary } from "./behavioral-surgery.ts"
import { recordNonFatalError } from "./error-format.ts"

const JsonUnknownSchema = Schema.fromJsonString(Schema.Unknown)
const decodeJsonUnknownOption = Schema.decodeUnknownOption(JsonUnknownSchema)

export const DESKTOP_BRIDGE_VERSION = 1 as const
export const DESKTOP_BOOTSTRAP_ARG_PREFIX = "--oa-desktop-state=" as const

export const DESKTOP_RENDERER_PROTOCOL = "openagents" as const
export const DESKTOP_RENDERER_HOST = "app" as const
export const DEFAULT_LIVE_APP_ORIGIN = "https://openagents.com" as const
export const DEFAULT_LIVE_APP_PATH = "/app" as const
export const DEFAULT_STAGING_APP_ORIGIN = "https://staging.openagents.com" as const

export type DesktopOsName = "macos" | "linux" | "windows"
export type DesktopHapticType = "generic" | "alignment" | "levelChange"

export interface DesktopBootstrapTheme {
  readonly id: string
  readonly isDark: boolean
  readonly backgroundColor: string
  readonly symbolColor: string
}

export interface DesktopNativeThemeSnapshot {
  readonly shouldUseDarkColors: boolean
  readonly shouldUseHighContrastColors: boolean
  readonly shouldDifferentiateWithoutColor: boolean
}

export interface DesktopNavigationSnapshot {
  readonly canGoBack: boolean
  readonly canGoForward: boolean
}

export interface DesktopBootstrapState {
  readonly bridgeVersion: typeof DESKTOP_BRIDGE_VERSION
  readonly origin: string
  readonly os: DesktopOsName
  readonly version: string
  readonly channel: string
  readonly commit: string
  readonly isDevBuild: boolean
  readonly appVersionLabel: string
  readonly cwd: string
  readonly recentCwds: ReadonlyArray<string>
  readonly theme: DesktopBootstrapTheme
  readonly nativeTheme: DesktopNativeThemeSnapshot
  readonly navigation: DesktopNavigationSnapshot
  readonly systemLocale: string
}

export interface DesktopBridgeAckPayload {
  readonly id: string
  readonly accepted: boolean
}

export interface DesktopBridgeRpcPayload {
  readonly id: string
  readonly result: Record<string, unknown>
}

export interface OpenAgentsDesktopBridge {
  readonly bridgeVersion: typeof DESKTOP_BRIDGE_VERSION
  readonly initialState: DesktopBootstrapState
  readonly capabilities: {
    readonly localAgent: boolean
    readonly localIde: boolean
    readonly localPsionic: boolean
    readonly haptics: boolean
    readonly autoUpdater: boolean
  }
  readonly window: {
    readonly updateTrafficLightPosition: (pos: { readonly x: number; readonly y: number }) => void
    readonly titlebarDoubleClick: () => void
    readonly setFullScreen: (fullScreen: boolean) => void
    readonly openNewWindow: () => void
    readonly openCommandMenu?: () => void
    readonly setDockBadge: (text: string) => void
    readonly onFocus: (listener: () => void) => () => void
    readonly onFullScreenChange: (listener: (isFullScreen: boolean) => void) => () => void
  }
  readonly theme: {
    readonly reportThemeChange: (theme: DesktopBootstrapTheme) => void
    readonly onNativeThemeChange: (
      listener: (snapshot: DesktopNativeThemeSnapshot) => void
    ) => () => void
  }
  readonly navigation: {
    readonly goBack: () => void
    readonly goForward: () => void
    readonly onNavigationStateChange: (
      listener: (snapshot: DesktopNavigationSnapshot) => void
    ) => () => void
    readonly onShortcut: (listener: (action: string) => void) => () => void
    readonly onDeepLink: (listener: (url: string) => void) => () => void
  }
  readonly native: {
    readonly revealInFileManager: (targetPath: string) => Promise<boolean>
    readonly getPathForFile: (file: File) => string
    readonly performHaptic?: (type: DesktopHapticType) => void
    readonly onSystemSuspend: (listener: () => void) => () => void
    readonly onSystemResume: (listener: () => void) => () => void
  }
  readonly agent: {
    readonly postMessage: (payload: unknown) => void
    readonly onEvent: (listener: (event: unknown) => void) => () => void
    readonly onAck: (listener: (payload: DesktopBridgeAckPayload) => void) => () => void
    readonly onRpc: (listener: (payload: DesktopBridgeRpcPayload) => void) => () => void
  }
  readonly ide: {
    readonly invoke: <T = Record<string, unknown>>(
      method: string,
      params?: Record<string, unknown>
    ) => Promise<T>
    readonly onEvent: (listener: (event: unknown) => void) => () => void
  }
  readonly coalesce?: {
    readonly readBinarySlot: (
      slotId: string,
      expectedGen?: bigint | number | string | undefined
    ) => Promise<{
      readonly generation: bigint
      readonly dtype: number
      readonly buffer: ArrayBuffer
      readonly flags?: number | undefined
      readonly dim0?: number | undefined
      readonly dim1?: number | undefined
    }>
    readonly writeBinarySlot?: (params: {
      readonly slotId: string
      readonly dtype: number
      readonly flags?: number | undefined
      readonly dim0?: number | undefined
      readonly dim1?: number | undefined
      readonly generation?: string | undefined
      readonly payload: Uint8Array
    }) => Promise<{
      readonly ok: boolean
      readonly status: number
      readonly generation?: string | undefined
      readonly error?: string | undefined
    }>
  } | undefined
}

/**
 * Public, marketing, and auth paths on hosted HTTPS origins that must NEVER
 * receive `window.OpenAgentsDesktop` or pass `isTrustedIpcSender()`.
 */
export const PUBLIC_EXCLUDED_PATH_PREFIXES: ReadonlyArray<string> = [
  "/pricing",
  "/blog",
  "/docs",
  "/changelog",
  "/privacy",
  "/terms",
  "/legal",
  "/security",
  "/about",
  "/careers",
  "/contact",
  "/download",
  "/downloads",
  "/api",
  "/auth",
  "/login",
  "/logout",
  "/signup",
  "/reset",
  "/verify-email",
  "/oauth",
  "/static",
  "/.well-known"
]

export interface TrustedAppUrlOptions {
  /** Whether running in a packaged production binary (disables arbitrary dev origins). */
  readonly isPackaged?: boolean | undefined
  /** Build channel (`"dev"` | `"beta"` | `"prod"` | `"production"`). */
  readonly channel?: string | undefined
  /** Explicit dev renderer URL (only honored when `!isPackaged`). */
  readonly devOrigin?: string | undefined
  /** Additional explicitly allowed HTTPS origins (e.g. staging/custom deployment). */
  readonly allowedOrigins?: ReadonlyArray<string> | undefined
}

export function isExcludedPublicPath(pathname: string): boolean {
  const normalized = pathname.trim().toLowerCase()
  if (normalized === "" || normalized === "/") return true
  for (const prefix of PUBLIC_EXCLUDED_PATH_PREFIXES) {
    if (normalized === prefix || normalized.startsWith(`${prefix}/`)) {
      return true
    }
  }
  return false
}

function isLocalLoopbackOrigin(url: URL): boolean {
  if (url.protocol !== "http:" && url.protocol !== "https:") return false
  return url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]"
}

/**
 * Strict origin + route trust predicate shared by Electron main (`isTrustedIpcSender`)
 * and preload (`contextBridge` gating).
 */
export function isTrustedAppUrl(
  rawUrl: string | null | undefined,
  options?: TrustedAppUrlOptions
): boolean {
  if (!rawUrl || typeof rawUrl !== "string") return false
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return false
  }

  // Packaged offline fallback scheme is always trusted.
  if (url.protocol === `${DESKTOP_RENDERER_PROTOCOL}:` && url.host === DESKTOP_RENDERER_HOST) {
    return true
  }

  const isPackaged = options?.isPackaged === true
  const channel = (options?.channel ?? "prod").trim().toLowerCase()
  const isNonProdChannel = channel === "dev" || channel === "local" || channel === "beta"

  // Dev server URL is honored only when unpackaged.
  if (!isPackaged && options?.devOrigin) {
    try {
      const devUrl = new URL(options.devOrigin)
      if (url.origin === devUrl.origin) {
        return true
      }
    } catch (err) {
      recordNonFatalError("electron-bridge.devOrigin", err)
    }
  }

  // Loopback dev origins allowed only when unpackaged.
  if (!isPackaged && isLocalLoopbackOrigin(url)) {
    return true
  }

  // Hosted HTTPS origins: require explicit allowlist AND non-excluded app path.
  if (url.protocol !== "https:") return false

  const allowed = new Set<string>([DEFAULT_LIVE_APP_ORIGIN])
  if (!isPackaged || isNonProdChannel) {
    allowed.add(DEFAULT_STAGING_APP_ORIGIN)
  }
  for (const extra of options?.allowedOrigins ?? []) {
    try {
      const parsed = new URL(extra)
      if (parsed.protocol === "https:") {
        allowed.add(parsed.origin)
      }
    } catch (err) {
      recordNonFatalError("electron-bridge.extraOrigin", err)
    }
  }

  if (!allowed.has(url.origin)) return false
  return !isExcludedPublicPath(url.pathname)
}

export function serializeDesktopBootstrapArg(state: DesktopBootstrapState): string {
  return `${DESKTOP_BOOTSTRAP_ARG_PREFIX}${encodeURIComponent(JSON.stringify(state))}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function isValidDesktopBootstrapState(value: unknown): value is DesktopBootstrapState {
  if (!isRecord(value)) return false
  if (value.bridgeVersion !== DESKTOP_BRIDGE_VERSION) return false
  if (typeof value.origin !== "string" || value.origin.length === 0) return false
  if (value.os !== "macos" && value.os !== "windows" && value.os !== "linux") return false
  if (typeof value.version !== "string") return false
  if (typeof value.channel !== "string") return false
  if (typeof value.commit !== "string") return false
  if (typeof value.isDevBuild !== "boolean") return false
  if (typeof value.appVersionLabel !== "string") return false
  if (typeof value.cwd !== "string") return false
  if (!Array.isArray(value.recentCwds) || !value.recentCwds.every((c) => typeof c === "string")) {
    return false
  }
  if (!isRecord(value.theme)) return false
  if (
    typeof value.theme.id !== "string" ||
    typeof value.theme.isDark !== "boolean" ||
    typeof value.theme.backgroundColor !== "string" ||
    typeof value.theme.symbolColor !== "string"
  ) {
    return false
  }
  if (!isRecord(value.nativeTheme)) return false
  if (
    typeof value.nativeTheme.shouldUseDarkColors !== "boolean" ||
    typeof value.nativeTheme.shouldUseHighContrastColors !== "boolean" ||
    typeof value.nativeTheme.shouldDifferentiateWithoutColor !== "boolean"
  ) {
    return false
  }
  if (!isRecord(value.navigation)) return false
  if (
    typeof value.navigation.canGoBack !== "boolean" ||
    typeof value.navigation.canGoForward !== "boolean"
  ) {
    return false
  }
  if (typeof value.systemLocale !== "string") return false
  return true
}

export function parseDesktopBootstrapArg(
  argv: ReadonlyArray<string>
): DesktopBootstrapState | null {
  const matches = argv.filter((arg) => arg.startsWith(DESKTOP_BOOTSTRAP_ARG_PREFIX))
  if (matches.length !== 1) return null
  try {
    const raw = decodeURIComponent(matches[0]!.slice(DESKTOP_BOOTSTRAP_ARG_PREFIX.length))
    const decoded = decodeJsonUnknownOption(raw)
    if (Option.isNone(decoded)) return null
    return isValidDesktopBootstrapState(decoded.value) ? decoded.value : null
  } catch {
    return null
  }
}

export function isValidDesktopHapticType(value: unknown): value is DesktopHapticType {
  return value === "generic" || value === "alignment" || value === "levelChange"
}

export function createHapticCooldownGate(cooldownMs = 50): {
  readonly accept: (type: unknown, nowMs?: number) => type is DesktopHapticType
  readonly reset: () => void
} {
  let lastMs = -Infinity
  return {
    accept(type: unknown, nowMs = Date.now()): type is DesktopHapticType {
      if (!isValidDesktopHapticType(type)) return false
      if (nowMs - lastMs < cooldownMs) return false
      lastMs = nowMs
      return true
    },
    reset() {
      lastMs = -Infinity
    }
  }
}

// ── Shared Local Model, BYOK Endpoint & Typed Desktop IDE Invoke Contracts (#14325) ──

export type DesktopIdeTab = "files" | "review" | "context"

export interface DesktopIdeInvokeRequest<
  TMethod extends string = string,
  TParams extends Record<string, unknown> | undefined = Record<string, unknown> | undefined
> {
  readonly method: TMethod
  readonly params?: TParams
}

export type DesktopProviderIdeMethod =
  | "ergoGetStatus"
  | "ergoSetEndpoint"
  | "fireworksGetStatus"
  | "fireworksSetApiKey"
  | "fireworksClearApiKey"
  | "subqGetStatus"
  | "subqSetConfig"
  | "voiceGetConfig"
  | "voiceMintSessionToken"
  | "voiceSetApiKey"
  | "voiceClearApiKey"
  | "voiceGetStackStatus"
  | "voiceSendAudioTurn"
  | "voiceSendTextTurn"
  | "voiceInterruptTurn"
  | "voiceResetSession"
  | "voiceSetPreset"
  | "voiceRunEnvTool"
  | "dictationGetStatus"
  | "dictationSetConfig"
  | "dictationDownloadModel"
  | "dictationStart"
  | "dictationChunk"
  | "dictationStop"
  | "dictationCancel"
  | "dictationTranscribeWav"

export type DesktopGitIdeMethod =
  | "ideGitStatus"
  | "ideGitDiff"
  | "ideGitStage"
  | "ideGitUnstage"
  | "ideGitStageAll"
  | "ideGitUnstageAll"
  | "ideGitDiscard"
  | "ideGitCommit"
  | "ideGitInit"
  | "ideGitWorktrees"
  | "ideGitSwitchBranch"
  | "ideGitCreateWorktree"
  | "ideGitBusyCheck"
  | "ideGitCheckpointSave"
  | "ideGitCheckpointRestore"
  | "ideGitCheckpointList"
  | "ideGitCheckpointDelete"

export type DesktopFilesIdeMethod =
  | "ideListDir"
  | "ideSearchFiles"
  | "ideReadFile"
  | "ideWriteFile"
  | "ideRevealPath"
  | "ideDetectApps"
  | "ideOpenInApp"
  | "idePickFolder"
  | "ideSwitchFolder"

export type DesktopSessionIdeMethod =
  | "ideGetState"
  | "idePreviewTheme"
  | "ideSetPrefs"
  | "ideSetPreferences"
  | "ideMcpStatus"
  | "ideMcpToggle"
  | "mcpListState"
  | "mcpAddFromCatalog"
  | "mcpUpsertServer"
  | "mcpRemoveServer"
  | "mcpSetRepoEnabled"
  | "mcpStartOAuth"
  | "mcpCompleteOAuth"
  | "diffCommentsList"
  | "diffCommentsAdd"
  | "diffCommentsResolve"
  | "ideOpenConfig"
  | "ideCompactSession"
  | "ideForkSession"
  | "ideRevertSession"
  | "ideExportTranscript"
  | "ideAskBtw"
  | "ideNewWindow"
  | "ideCheckUpdate"
  | "ideExportDiagnostics"
  | "ideLogs"
  | "artifactCreateOrUpdate"
  | "artifactGet"
  | "artifactVerifyFrameIsolation"
  | "tbenchListTasks"
  | "psionicDaemonListSessions"
  | "psionicDaemonReplaySession"
  | "psionicDaemonSteerSession"
  | "psionicDaemonSettleApproval"
  | "psionicMobilePairingState"
  | "psionicMobilePairingRevoke"
  | "psionicMobilePairingSetKeepAwake"

export type DesktopAuthIdeMethod =
  | "ideReplyPermission"
  | "ideReplyQuestion"
  | "ideSavedPermissions"
  | "ideRemovePermission"
  | "mcpPanelRegister"
  | "mcpPanelValidatePostMessage"
  | "computerUseEvaluate"

export type DesktopLocalModelIdeMethod =
  | "localModelGetState"
  | "localModelSelectVariant"
  | "localModelStartDownload"
  | "localModelPauseDownload"
  | "localModelCancelDownload"
  | "localModelVerify"
  | "localModelImportGguf"
  | "localModelDelete"
  | "localModelSetHfToken"
  | "localModelClearHfToken"
  | "localModelServerStart"
  | "localModelServerStop"
  | "localModelServerRestart"
  | "localModelRevealDir"
  | "localModelOpenLog"
  | "localModelToggleDspark"
  | "localModelDownloadDspark"
  | "localModelVerifyDspark"
  | "localModelDeleteDspark"
  | "localModelToggleCompanion"
  | "localModelDownloadCompanion"
  | "localModelVerifyCompanion"
  | "localModelDeleteCompanion"
  | "localModelReprobeHardware"
  | "localModelPreflightHf"
  | "localModelStartBootstrap"
  | "localModelSetBootstrap"
  | "localModelSetEntryConfig"
  | "localModelSetLora"
  | "localModelSetSurgicalLora"
  | "localModelGetSurgicalLora"
  | "localModelQualify"
  | "localModelSetSwarmConfig"
  | "localModelSetPiratefaceKey"
  | "localModelClearPiratefaceKey"
  | "localModelSwarmAction"
  | "localModelSwarmSearch"
  | "localModelSwarmPiratefacePyramid"
  | "localModelSwarmRepoInfo"
  | "localModelSwarmPickTorrent"
  | "localModelSwarmPickPublishFiles"
  | "localModelSwarmAddTransfer"
  | "localModelSwarmSubmit"
  | "localModelGetSwarmXpIdentity"
  | "localModelSignSwarmXpLink"
  | "localModelAnswerSwarmXpChallenge"

export type DesktopOpenAgentsOsIdeMethod =
  | "openagents-os:status"
  | "openagents-os:signer-pubkey"
  | "openagents-os:signer-mint-session"
  | "openagents-os:compositor-info"
  | "openagents-os:compositor-list"
  | "openagents-os:vmm-list-runs"
  | "openagents-os:vmm-order-run"
  | "openagents-os:vmm-read-run-events"
  | "openagents-os:vmm-stop-run"

export type DesktopIdeInvokeMethod =
  | DesktopProviderIdeMethod
  | DesktopGitIdeMethod
  | DesktopFilesIdeMethod
  | DesktopSessionIdeMethod
  | DesktopAuthIdeMethod
  | DesktopLocalModelIdeMethod
  | DesktopOpenAgentsOsIdeMethod

export type LocalModelReasoningEffort = "low" | "medium" | "high"
export type LocalModelEntryReasoningEffort = "off" | "low" | "medium" | "high" | "xhigh"
export type LocalModelBackend = "metal" | "cuda" | "none"
export type LocalModelHardwareVerdict =
  | "LM_HW_OK"
  | "LM_HW_INTEL_MAC"
  | "LM_HW_LOW_RAM_MAC"
  | "LM_HW_NO_GPU"
  | "LM_HW_LOW_VRAM_CUDA"
  | "LM_HW_VRAM_CONTENTION"
  | "LM_HW_DRIVER_TOO_OLD"
  | "LM_HW_UNSUPPORTED_GPU_VENDOR"

export interface LocalModelGpuDeviceBridgeSnapshot {
  readonly index: number
  readonly vendor: "apple" | "nvidia" | "amd" | "intel" | "unknown"
  readonly name: string
  readonly pciDeviceId?: string | undefined
  readonly memoryType: "discrete" | "unified" | "none"
  readonly vramTotalMB: number
  readonly vramFreeMB: number
  readonly vramUsedByOthersMB: number
  readonly contentionWarning: boolean
  readonly smMajor: number
  readonly smMinor: number
  readonly appleFamily: number
  readonly integratedIgpu: boolean
  readonly interconnectRank: number
  readonly supportedByEngine: boolean
  readonly diagnosticCode: string | null
}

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
  readonly schemaVersion?: 2 | undefined
  readonly driverVersion?: string | null | undefined
  readonly cudaDriverFloorOk?: boolean | undefined
  readonly temporarilyBlocked?: boolean | undefined
  readonly usableDeviceBytes?: number | undefined
  readonly displayMarginBytes?: number | undefined
  readonly diagnosticCode?: string | null | undefined
  readonly gpuVramFreeMB?: number | undefined
  readonly devices?: ReadonlyArray<LocalModelGpuDeviceBridgeSnapshot> | undefined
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
  readonly modelFamily?:
    | "inkling-2-mini"
    | "qwen4-35b-a3b"
    | "nemotron-3.5-decision-8b"
    | "zealot-gate-96m"
    | "mistral-5-nano"
    | "muse-glimmer-1.5"
    | undefined
  readonly gpuResidentBytes?: number | undefined
  readonly pleMmapBytes?: number | undefined
  readonly shardCount?: number | undefined
  readonly state: LocalModelVariantState
  readonly installed: boolean
  readonly supportedOnHardware: boolean
  readonly hardwareReason: string
  readonly downloadedBytes: number
  readonly totalBytes: number
  readonly verifyPct: number
  readonly error: string | null
  readonly estimatedDeviceGiB?: number | undefined
  readonly estimatedHostGiB?: number | undefined
  readonly measuredTokPerSec?: number | undefined
  readonly verifiedTools?: boolean | undefined
  readonly verifiedVision?: boolean | undefined
  readonly qualificationPassed?: boolean | undefined
}

export type Qwen4CompanionId = "qwen4-mtp-q4km" | "qwen4-mmproj-bf16"

export interface LocalModelCompanionSnapshot {
  readonly id: Qwen4CompanionId
  readonly name: string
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

export interface LocalModelQwen4ServerSnapshot {
  readonly state: LocalModelServerState
  readonly port: number | null
  readonly baseUrl: string | null
  readonly engine: string | null
  readonly ctx: number | null
  readonly modelFile: string | null
  readonly mtpActive: boolean
  readonly visionReady: boolean
  readonly activeLoraPath?: string | null | undefined
  readonly activeSurgicalScorecard?: SurgeryScorecardDisplaySummary | null | undefined
  readonly startupPhase?: string | null | undefined
  readonly startupDetail?: string | null | undefined
  readonly inFlightRequests?: number | undefined
  readonly draining?: boolean | undefined
  readonly gpuResidentBytes?: number | undefined
  readonly hostAnonBytes?: number | undefined
  readonly peakFootprintBytes?: number | undefined
  readonly kernelCacheHit?: boolean | undefined
  readonly compileMs?: number | undefined
  readonly error: string | null
}

export interface LocalModelQwen4Snapshot {
  readonly supported: boolean
  readonly binaryAvailable: boolean
  readonly activeVariantId: string
  readonly selectedVariantId: string
  readonly contextTokens: number
  readonly effectiveContextTokens: number
  readonly recommendedCtx: number
  readonly maxContextTokens: number
  readonly installed: boolean
  readonly mtp: LocalModelCompanionSnapshot
  readonly mmproj: LocalModelCompanionSnapshot
  readonly server: LocalModelQwen4ServerSnapshot
}

export type LocalModelDownloadSource = "swarm" | "swarm+hf" | "huggingface" | "lan"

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
  readonly source?: LocalModelDownloadSource | undefined
  readonly connectedPeers?: number | undefined
  readonly lanPeers?: number | undefined
  readonly seeders?: number | undefined
  readonly swarmBytes?: number | undefined
  readonly hfBytes?: number | undefined
}

export type SwarmTorrentState = "downloading" | "seeding" | "verifying" | "paused" | "error"
export type SwarmTorrentEdition = "v2" | "hybrid" | "v1"
export type SwarmTorrentHeaderGate = "admitted" | "pending" | "rejected" | "raw"

export interface SwarmActivePieceSnapshot {
  readonly index: number
  readonly source: "swarm" | "hf"
  readonly receivedBlocks: number
  readonly totalBlocks: number
}

export interface SwarmTorrentFileEntry {
  readonly path: string
  readonly relativePath: string
  readonly bytes: number
  readonly sha256: string
  readonly piecesRoot: string
  readonly verified: boolean
}

export interface SwarmTorrentRowSnapshot {
  readonly id: string
  readonly displayName: string
  readonly filePath: string
  readonly edition: SwarmTorrentEdition
  readonly totalBytes: number
  readonly verifiedBytes: number
  readonly pieceLength: number
  readonly pieceCount: number
  readonly bitfieldHex: string
  readonly activePieces: ReadonlyArray<SwarmActivePieceSnapshot>
  readonly headerGate: SwarmTorrentHeaderGate
  readonly state: SwarmTorrentState
  readonly downloadBytesPerSec: number
  readonly uploadBytesPerSec: number
  readonly uploadedBytes: number
  readonly swarmBytes: number
  readonly hfBytes: number
  readonly lanBytes: number
  readonly piecesRoot: string
  readonly btih: string
  readonly btmh: string
  readonly sha256: string
  readonly magnet: string
  readonly seeders: number
  readonly leechers: number
  readonly connectedPeers: number
  readonly lanPeers: number
  readonly error: string
  readonly files: ReadonlyArray<SwarmTorrentFileEntry>
}

export interface SwarmPeerSnapshot {
  readonly id: string
  readonly torrentId: string
  readonly endpoint: string
  readonly isLan: boolean
  readonly client: string
  readonly protocol: string
  readonly amChoking: boolean
  readonly amInterested: boolean
  readonly peerChoking: boolean
  readonly peerInterested: boolean
  readonly pipelineDepth: number
  readonly downloadBytesPerSec: number
  readonly uploadBytesPerSec: number
  readonly downloadedBytes: number
  readonly uploadedBytes: number
}

export interface SwarmTrackerSnapshot {
  readonly url: string
  readonly tier: number
  readonly protocol: "udp" | "http" | "https"
  readonly status: "idle" | "ok" | "announcing" | "error" | "disabled"
  readonly seeders: number
  readonly leechers: number
  readonly completed: number
  readonly intervalSec: number
  readonly lastAnnounceMs: number
  readonly nextAnnounceMs: number
}

export interface SwarmDiscoverySnapshot {
  readonly lsdEnabled: boolean
  readonly lsdPort: number
  readonly lsdAnnounces: number
  readonly lsdPeerHits: number
  readonly dhtEnabled: boolean
  readonly dhtStatus: string
  readonly dhtNodes: number
  readonly dhtPeerHits: number
  readonly pylonEnabled?: boolean | undefined
  readonly pylonStatus?: string | undefined
  readonly pylonRelays?: number | undefined
  readonly pylonBeacons?: number | undefined
  readonly pylonPeerHits?: number | undefined
  readonly natMapped?: boolean | undefined
  readonly natProtocol?: string | undefined
  readonly externalPort?: number | undefined
  readonly utpEnabled?: boolean | undefined
  readonly holepunchAttempts?: number | undefined
  readonly holepunchHits?: number | undefined
}

export interface PirateFaceSearchRow {
  readonly repoId: string
  readonly sizeLabel: string
  readonly seeders: number
  readonly btih: string
  readonly btmh: string
  readonly magnet: string
  readonly webseed: string
  readonly commit: string
  readonly source: "pirateface" | "offline_index" | "both"
}

export interface PirateFaceSearchResult {
  readonly ok: boolean
  readonly query: string
  readonly onlineOutcome: string
  readonly offlineEntries: number
  readonly results: ReadonlyArray<PirateFaceSearchRow>
  readonly error?: string | undefined
}

export interface PirateFaceRepoFileInfo {
  readonly path: string
  readonly sha256: string
}

export interface PirateFaceRepoInfoResult {
  readonly ok: boolean
  readonly repoId: string
  readonly revision: string
  readonly btih: string
  readonly magnet: string
  readonly webseed: string
  readonly torrent: string
  readonly seeders: number
  readonly leechers: number
  readonly files: ReadonlyArray<PirateFaceRepoFileInfo>
  readonly error?: string | undefined
}

export interface SwarmInspectTorrentFileEntry {
  readonly path: string
  readonly bytes: number
  readonly piecesRoot: string
}

export interface SwarmInspectTorrentResult {
  readonly ok: boolean
  readonly canceled?: boolean | undefined
  readonly torrentPath?: string | undefined
  readonly name?: string | undefined
  readonly edition?: SwarmTorrentEdition | undefined
  readonly pieceLength?: number | undefined
  readonly totalBytes?: number | undefined
  readonly hasPieceLayers?: boolean | undefined
  readonly btih?: string | undefined
  readonly btmh?: string | undefined
  readonly files?: ReadonlyArray<SwarmInspectTorrentFileEntry> | undefined
  readonly error?: string | undefined
}

export interface SwarmSubmitFileSummary {
  readonly path: string
  readonly bytes: number
  readonly sha256: string
  readonly piecesRoot: string
  readonly leaf0Sha256: string
  readonly merkleProofDepth: number
  readonly merkleProofVerified: boolean
}

export interface SwarmSubmitResult {
  readonly ok: boolean
  readonly dryRun: boolean
  readonly submitted: boolean
  readonly listingStatus: string
  readonly repo: string
  readonly revision?: string | undefined
  readonly license?: string | undefined
  readonly httpStatus?: number | undefined
  readonly challengedBlocks?: number | undefined
  readonly blockProofParts?: number | undefined
  readonly torrentPath: string
  readonly torrentBytes: number
  readonly totalBytes: number
  readonly pieceLength: number
  readonly btih: string
  readonly btmh: string
  readonly files: ReadonlyArray<SwarmSubmitFileSummary>
  readonly error?: string | undefined
}

export interface LocalModelSwarmSeedingSnapshot {
  readonly enabled: boolean
  readonly pausedOnBattery: boolean
  readonly activeTorrents: number
  readonly connectedPeers: number
  readonly uploadBytesPerSec: number
  readonly uploadedBytesTotal: number
  readonly maxUploadMbps: number
  readonly hfFirst: boolean
  readonly piratefaceKeyConfigured: boolean
  readonly binaryAvailable: boolean
  readonly listenPort?: number | undefined
  readonly lanPeers?: number | undefined
  readonly downloadBytesPerSec?: number | undefined
  readonly maxDownloadMbps?: number | undefined
  readonly pausedAll?: boolean | undefined
  readonly discovery?: SwarmDiscoverySnapshot | undefined
  readonly trackers?: ReadonlyArray<SwarmTrackerSnapshot> | undefined
  readonly torrents?: ReadonlyArray<SwarmTorrentRowSnapshot> | undefined
  readonly peers?: ReadonlyArray<SwarmPeerSnapshot> | undefined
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
  readonly inFlightRequests?: number | undefined
  readonly draining?: boolean | undefined
  readonly gpuResidentBytes?: number | undefined
  readonly hostAnonBytes?: number | undefined
  readonly peakFootprintBytes?: number | undefined
  readonly kernelCacheHit?: boolean | undefined
  readonly compileMs?: number | undefined
  readonly error: string | null
}

export type LocalModelBootstrapPhase =
  | "idle"
  | "downloading_starter"
  | "serving_starter_downloading_target"
  | "awaiting_turn_settle"
  | "swapping_to_target"
  | "ready"
  | "failed"

export interface LocalModelBootstrapSnapshot {
  readonly enabled: boolean
  readonly phase: LocalModelBootstrapPhase
  readonly starterVariantId: string | null
  readonly targetVariantId: string | null
  readonly statusText: string | null
  readonly error: string | null
}

export interface LocalModelRollbackNotice {
  readonly failedVariantId: string
  readonly restoredVariantId: string
  readonly reason: string
  readonly atMs: number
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
  readonly qwen4?: LocalModelQwen4Snapshot | undefined
  readonly bootstrap?: LocalModelBootstrapSnapshot | undefined
  readonly rollbackNotice?: LocalModelRollbackNotice | null | undefined
  readonly server: LocalModelServerSnapshot
  readonly telemetry: LocalModelTelemetrySnapshot | null
  readonly logPath: string
  readonly modelsRootDir: string
  readonly hfTokenConfigured: boolean
  readonly swarmSeeding?: LocalModelSwarmSeedingSnapshot | undefined
}

export interface DesktopModelOption {
  readonly id: string
  readonly name: string
  readonly contextLimit: number
  readonly outputLimit: number
  readonly local?: boolean | undefined
  readonly ready?: boolean | undefined
  readonly measuredTokPerSec?: number | undefined
  readonly verifiedTools?: boolean | undefined
  readonly verifiedVision?: boolean | undefined
  readonly bootstrapStatusText?: string | undefined
  readonly contentionWarningText?: string | undefined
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
