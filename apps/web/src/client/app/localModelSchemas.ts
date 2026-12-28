// Firm reason: 6 (Effect v4 schemas for Electron Local Models Inkling & Qwen4 PLE/companion snapshots #14339).
import { Schema } from "effect"
import { SurgeryScorecardDisplaySummary } from "@openagentsinc/shared/behavioral-surgery.ts"
import {
  AppSwarmDiscovery,
  AppSwarmPeer,
  AppSwarmTorrentRow,
  AppSwarmTracker
} from "./swarmSchemas.ts"

export const AppLocalModelGpuDevice = Schema.Struct({
  index: Schema.Number,
  vendor: Schema.Literals(["apple", "nvidia", "amd", "intel", "unknown"]),
  name: Schema.String,
  pciDeviceId: Schema.optional(Schema.String),
  memoryType: Schema.Literals(["discrete", "unified", "none"]),
  vramTotalMB: Schema.Number,
  vramFreeMB: Schema.Number,
  vramUsedByOthersMB: Schema.Number,
  contentionWarning: Schema.Boolean,
  smMajor: Schema.Number,
  smMinor: Schema.Number,
  appleFamily: Schema.Number,
  integratedIgpu: Schema.Boolean,
  interconnectRank: Schema.Number,
  supportedByEngine: Schema.Boolean,
  diagnosticCode: Schema.NullOr(Schema.String)
})
export type AppLocalModelGpuDevice = typeof AppLocalModelGpuDevice.Type

export const AppLocalModelHardware = Schema.Struct({
  probed: Schema.Boolean,
  supported: Schema.Boolean,
  verdict: Schema.String,
  reason: Schema.String,
  backend: Schema.Literals(["metal", "cuda", "none"]),
  deviceName: Schema.String,
  unifiedMemory: Schema.Boolean,
  systemRamGB: Schema.Number,
  gpuVramTotalGB: Schema.Number,
  appleFamily: Schema.Number,
  smMajor: Schema.Number,
  smMinor: Schema.Number,
  recommendedCtx: Schema.Number,
  recommendedVariantId: Schema.String,
  freeDiskBytes: Schema.Number,
  binaryAvailable: Schema.Boolean,
  probeError: Schema.NullOr(Schema.String),
  schemaVersion: Schema.optional(Schema.Number),
  driverVersion: Schema.optional(Schema.NullOr(Schema.String)),
  cudaDriverFloorOk: Schema.optional(Schema.Boolean),
  temporarilyBlocked: Schema.optional(Schema.Boolean),
  usableDeviceBytes: Schema.optional(Schema.Number),
  displayMarginBytes: Schema.optional(Schema.Number),
  diagnosticCode: Schema.optional(Schema.NullOr(Schema.String)),
  gpuVramFreeMB: Schema.optional(Schema.Number),
  devices: Schema.optional(Schema.Array(AppLocalModelGpuDevice))
})
export type AppLocalModelHardware = typeof AppLocalModelHardware.Type

export const AppLocalModelVariant = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  shortLabel: Schema.String,
  quantization: Schema.String,
  fileName: Schema.String,
  expectedBytes: Schema.Number,
  minRamGB: Schema.Number,
  minVramGB: Schema.Number,
  isCustom: Schema.Boolean,
  baseVariantId: Schema.NullOr(Schema.String),
  requiresHFToken: Schema.Boolean,
  overlayKind: Schema.NullOr(Schema.Literals(["lora", "maple"])),
  modelFamily: Schema.optional(Schema.Literals(["inkling-2-mini", "qwen4-35b-a3b"])),
  gpuResidentBytes: Schema.optional(Schema.Number),
  pleMmapBytes: Schema.optional(Schema.Number),
  shardCount: Schema.optional(Schema.Number),
  state: Schema.Literals([
    "not_installed",
    "downloading",
    "paused",
    "verifying",
    "ready",
    "error"
  ]),
  installed: Schema.Boolean,
  supportedOnHardware: Schema.Boolean,
  hardwareReason: Schema.String,
  downloadedBytes: Schema.Number,
  totalBytes: Schema.Number,
  verifyPct: Schema.Number,
  error: Schema.NullOr(Schema.String),
  estimatedDeviceGiB: Schema.optional(Schema.Number),
  estimatedHostGiB: Schema.optional(Schema.Number),
  measuredTokPerSec: Schema.optional(Schema.Number),
  verifiedTools: Schema.optional(Schema.Boolean),
  verifiedVision: Schema.optional(Schema.Boolean),
  qualificationPassed: Schema.optional(Schema.Boolean)
})
export type AppLocalModelVariant = typeof AppLocalModelVariant.Type

export const AppQwen4CompanionId = Schema.Literals(["qwen4-mtp-q4km", "qwen4-mmproj-bf16"])
export type AppQwen4CompanionId = typeof AppQwen4CompanionId.Type

export const AppLocalModelCompanion = Schema.Struct({
  id: AppQwen4CompanionId,
  name: Schema.String,
  enabled: Schema.Boolean,
  installed: Schema.Boolean,
  active: Schema.Boolean,
  state: Schema.Literals([
    "not_installed",
    "downloading",
    "paused",
    "verifying",
    "ready",
    "error"
  ]),
  fileName: Schema.String,
  expectedBytes: Schema.Number,
  downloadedBytes: Schema.Number,
  verifyPct: Schema.Number,
  sha256: Schema.String,
  description: Schema.String,
  error: Schema.NullOr(Schema.String)
})
export type AppLocalModelCompanion = typeof AppLocalModelCompanion.Type

export const AppLocalModelQwen4Server = Schema.Struct({
  state: Schema.Literals(["idle", "starting", "ready", "failed"]),
  port: Schema.NullOr(Schema.Number),
  baseUrl: Schema.NullOr(Schema.String),
  engine: Schema.NullOr(Schema.String),
  ctx: Schema.NullOr(Schema.Number),
  modelFile: Schema.NullOr(Schema.String),
  mtpActive: Schema.Boolean,
  visionReady: Schema.Boolean,
  activeLoraPath: Schema.optional(Schema.NullOr(Schema.String)),
  activeSurgicalScorecard: Schema.optional(Schema.NullOr(SurgeryScorecardDisplaySummary)),
  startupPhase: Schema.optional(Schema.NullOr(Schema.String)),
  startupDetail: Schema.optional(Schema.NullOr(Schema.String)),
  error: Schema.NullOr(Schema.String)
})
export type AppLocalModelQwen4Server = typeof AppLocalModelQwen4Server.Type

export const AppLocalModelQwen4 = Schema.Struct({
  supported: Schema.Boolean,
  binaryAvailable: Schema.Boolean,
  activeVariantId: Schema.String,
  selectedVariantId: Schema.String,
  contextTokens: Schema.Number,
  effectiveContextTokens: Schema.Number,
  recommendedCtx: Schema.Number,
  maxContextTokens: Schema.Number,
  installed: Schema.Boolean,
  mtp: AppLocalModelCompanion,
  mmproj: AppLocalModelCompanion,
  server: AppLocalModelQwen4Server
})
export type AppLocalModelQwen4 = typeof AppLocalModelQwen4.Type

export const AppLocalModelDownloadSource = Schema.Literals([
  "swarm",
  "swarm+hf",
  "huggingface",
  "lan"
])
export type AppLocalModelDownloadSource = typeof AppLocalModelDownloadSource.Type

export const AppLocalModelDownload = Schema.Struct({
  active: Schema.Boolean,
  variantId: Schema.NullOr(Schema.String),
  phase: Schema.Literals(["idle", "downloading", "verifying", "paused"]),
  downloadedBytes: Schema.Number,
  totalBytes: Schema.Number,
  pct: Schema.Number,
  bytesPerSec: Schema.Number,
  etaSeconds: Schema.NullOr(Schema.Number),
  verifyPct: Schema.Number,
  source: Schema.optional(AppLocalModelDownloadSource),
  connectedPeers: Schema.optional(Schema.Number),
  lanPeers: Schema.optional(Schema.Number),
  seeders: Schema.optional(Schema.Number),
  swarmBytes: Schema.optional(Schema.Number),
  hfBytes: Schema.optional(Schema.Number)
})

export const AppLocalModelSwarmSeeding = Schema.Struct({
  enabled: Schema.Boolean,
  pausedOnBattery: Schema.Boolean,
  activeTorrents: Schema.Number,
  connectedPeers: Schema.Number,
  uploadBytesPerSec: Schema.Number,
  uploadedBytesTotal: Schema.Number,
  maxUploadMbps: Schema.Number,
  maxDownloadMbps: Schema.optional(Schema.Number),
  hfFirst: Schema.Boolean,
  piratefaceKeyConfigured: Schema.Boolean,
  binaryAvailable: Schema.Boolean,
  listenPort: Schema.optional(Schema.Number),
  lanPeers: Schema.optional(Schema.Number),
  downloadBytesPerSec: Schema.optional(Schema.Number),
  pausedAll: Schema.optional(Schema.Boolean),
  discovery: Schema.optional(AppSwarmDiscovery),
  trackers: Schema.optional(Schema.Array(AppSwarmTracker)),
  torrents: Schema.optional(Schema.Array(AppSwarmTorrentRow)),
  peers: Schema.optional(Schema.Array(AppSwarmPeer))
})
export type AppLocalModelSwarmSeeding = typeof AppLocalModelSwarmSeeding.Type

export const AppLocalModelDspark = Schema.Struct({
  enabled: Schema.Boolean,
  installed: Schema.Boolean,
  active: Schema.optional(Schema.Boolean),
  state: Schema.optional(
    Schema.Literals(["not_installed", "downloading", "paused", "verifying", "ready", "error"])
  ),
  fileName: Schema.String,
  expectedBytes: Schema.optional(Schema.Number),
  downloadedBytes: Schema.optional(Schema.Number),
  verifyPct: Schema.optional(Schema.Number),
  sha256: Schema.optional(Schema.String),
  description: Schema.String,
  error: Schema.optional(Schema.NullOr(Schema.String))
})

export const AppLocalModelTelemetry = Schema.Struct({
  decodeTokPerSec: Schema.Number,
  promptTokens: Schema.Number,
  cachedTokens: Schema.Number,
  cacheHitRate: Schema.Number,
  completionTokens: Schema.Number,
  reasoningTokens: Schema.Number,
  prefillMs: Schema.Number,
  decodeMs: Schema.Number,
  elapsedMs: Schema.Number,
  dsparkActive: Schema.Boolean,
  costUsd: Schema.Number,
  atMs: Schema.Number
})

export const AppLocalModelServer = Schema.Struct({
  state: Schema.Literals(["idle", "starting", "ready", "failed"]),
  port: Schema.NullOr(Schema.Number),
  baseUrl: Schema.NullOr(Schema.String),
  engine: Schema.NullOr(Schema.String),
  ctx: Schema.NullOr(Schema.Number),
  modelId: Schema.NullOr(Schema.String),
  modelFile: Schema.NullOr(Schema.String),
  loraFile: Schema.String,
  dsparkActive: Schema.optional(Schema.Boolean),
  error: Schema.NullOr(Schema.String)
})

export const AppLocalModelBootstrap = Schema.Struct({
  enabled: Schema.Boolean,
  phase: Schema.Literals([
    "idle",
    "downloading_starter",
    "serving_starter_downloading_target",
    "awaiting_turn_settle",
    "swapping_to_target",
    "ready",
    "failed"
  ]),
  starterVariantId: Schema.NullOr(Schema.String),
  targetVariantId: Schema.NullOr(Schema.String),
  statusText: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String)
})
export type AppLocalModelBootstrap = typeof AppLocalModelBootstrap.Type

export const AppLocalModelRollbackNotice = Schema.Struct({
  failedVariantId: Schema.String,
  restoredVariantId: Schema.String,
  reason: Schema.String,
  atMs: Schema.Number
})
export type AppLocalModelRollbackNotice = typeof AppLocalModelRollbackNotice.Type

export const AppLocalModelSnapshot = Schema.Struct({
  hardware: AppLocalModelHardware,
  activeVariantId: Schema.String,
  selectedVariantId: Schema.String,
  contextTokens: Schema.Number,
  effectiveContextTokens: Schema.Number,
  reasoningEffort: Schema.Literals(["low", "medium", "high"]),
  prewarm: Schema.Boolean,
  variants: Schema.Array(AppLocalModelVariant),
  download: AppLocalModelDownload,
  verifyPct: Schema.Number,
  dspark: AppLocalModelDspark,
  qwen4: Schema.optional(AppLocalModelQwen4),
  bootstrap: Schema.optional(AppLocalModelBootstrap),
  rollbackNotice: Schema.optional(Schema.NullOr(AppLocalModelRollbackNotice)),
  server: AppLocalModelServer,
  telemetry: Schema.optional(Schema.NullOr(AppLocalModelTelemetry)),
  logPath: Schema.String,
  modelsRootDir: Schema.String,
  hfTokenConfigured: Schema.Boolean,
  swarmSeeding: Schema.optional(AppLocalModelSwarmSeeding)
})
export type AppLocalModelSnapshot = typeof AppLocalModelSnapshot.Type

export const AppRemoteHostGpuState = Schema.Struct({
  hostId: Schema.NullOr(Schema.String),
  hostName: Schema.NullOr(Schema.String),
  hardwareTier: Schema.Literals(["pq4a-ready", "compact-only", "cloud-only"]),
  recommendedPackId: Schema.String,
  recommendedPackName: Schema.String,
  s2Loaded: Schema.Boolean,
  activeJobId: Schema.NullOr(Schema.String),
  jobStage: Schema.Literals([
    "idle",
    "engine",
    "models",
    "paused",
    "ready",
    "completed",
    "failed"
  ]),
  jobPercent: Schema.Number,
  savedUsdMicros: Schema.Number,
  cloudMirrorSyncMode: Schema.Literals(["local_only", "cloud_sync"]),
  firstRunSkipped: Schema.Boolean,
  onboardingOpen: Schema.Boolean,
  onboardingPath: Schema.Literals(["cloud", "machine"]),
  onboardingPairCodeDraft: Schema.String,
  onboardingAdvancedOpen: Schema.Boolean,
  byokEncryptedEnvelopeCount: Schema.Number,
  busy: Schema.Boolean,
  error: Schema.NullOr(Schema.String)
})
export type AppRemoteHostGpuState = typeof AppRemoteHostGpuState.Type

export const INITIAL_APP_REMOTE_HOST_GPU_STATE: AppRemoteHostGpuState = {
  hostId: null,
  hostName: null,
  hardwareTier: "pq4a-ready",
  recommendedPackId: "pq4a-1224-zeratul-3tier",
  recommendedPackName: "PQ4A 1224",
  s2Loaded: false,
  activeJobId: null,
  jobStage: "idle",
  jobPercent: 0,
  savedUsdMicros: 0,
  cloudMirrorSyncMode: "local_only",
  firstRunSkipped: false,
  onboardingOpen: false,
  onboardingPath: "cloud",
  onboardingPairCodeDraft: "",
  onboardingAdvancedOpen: false,
  byokEncryptedEnvelopeCount: 0,
  busy: false,
  error: null
}
