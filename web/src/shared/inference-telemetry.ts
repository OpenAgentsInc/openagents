import { Schema } from "effect"

/**
 * Unified, versioned Effect `Schema` contract for OpenAgents Desktop's Live 3D
 * Inference HUD telemetry (`docs/desktop/2026-11-30-effect-3d-inference-hud-spec.md`, §6.1).
 *
 * Shared cleanly across:
 *   - Electron Main (`apps/desktop/src/main/psionic/telemetry-hub.ts`)
 *   - Electron Preload / IPC (`apps/desktop/src/shared/ipc.ts`, `preload/index.ts`)
 *   - Browser / Renderer HUD (`web/src/client/inference-hud/`)
 *
 * Truthfulness invariant:
 *   - `provenance` MUST be `"live_runtime_telemetry"` whenever `tensorProbe === null`.
 *   - `"live_tensor_probe"` is ONLY valid when real GPU/runtime readback data is populated
 *     in `tensorProbe` (never fabricated).
 */

export const INFERENCE_TELEMETRY_SCHEMA_VERSION = 1 as const
export const MAX_TOKEN_PREVIEW_CHARS = 16

export const TELEMETRY_PROVENANCES = [
  "live_tensor_probe",
  "live_runtime_telemetry",
  "architectural_schematic"
] as const

export const TelemetryProvenance = Schema.Literals([...TELEMETRY_PROVENANCES])
export type TelemetryProvenance = typeof TelemetryProvenance.Type

export const INFERENCE_PHASES = [
  "idle",
  "booting",
  "prefill",
  "reasoning",
  "tool_call",
  "tool_exec",
  "streaming",
  "verifying",
  "aborted",
  "error"
] as const

export const InferencePhase = Schema.Literals([...INFERENCE_PHASES])
export type InferencePhase = typeof InferencePhase.Type

export const INFERENCE_HARDWARE_ARCHETYPES = ["unified", "gpu", "cpu", "cloud"] as const

export const InferenceHardwareArchetype = Schema.Literals([...INFERENCE_HARDWARE_ARCHETYPES])
export type InferenceHardwareArchetype = typeof InferenceHardwareArchetype.Type

export const INFERENCE_ACTIVE_CHANNELS = [
  "none",
  "thinking",
  "text",
  "tool_json",
  "tool_text"
] as const

export const InferenceActiveChannel = Schema.Literals([...INFERENCE_ACTIVE_CHANNELS])
export type InferenceActiveChannel = typeof InferenceActiveChannel.Type

export const INFERENCE_TOOL_STATES = ["running", "done", "error"] as const

export const InferenceToolState = Schema.Literals([...INFERENCE_TOOL_STATES])
export type InferenceToolState = typeof InferenceToolState.Type

export const INFERENCE_SUBAGENT_STATUSES = ["running", "completed", "failed"] as const

export const InferenceSubagentStatus = Schema.Literals([...INFERENCE_SUBAGENT_STATUSES])
export type InferenceSubagentStatus = typeof InferenceSubagentStatus.Type

export const INFERENCE_HYBRID_ROUTES = ["local", "cloud", "none"] as const

export const InferenceHybridRoute = Schema.Literals([...INFERENCE_HYBRID_ROUTES])
export type InferenceHybridRoute = typeof InferenceHybridRoute.Type

export const TensorProbeMoeSample = Schema.Struct({
  slot: Schema.Number,
  pass: Schema.Number,
  expertIds: Schema.Array(Schema.Number),
  expertWeights: Schema.Array(Schema.Number)
})
export type TensorProbeMoeSample = typeof TensorProbeMoeSample.Type

export const TensorProbeDsparkStep = Schema.Struct({
  draftedIds: Schema.Array(Schema.Number),
  acceptedCount: Schema.Number,
  draftMs: Schema.Number,
  verifyMs: Schema.Number
})
export type TensorProbeDsparkStep = typeof TensorProbeDsparkStep.Type

export const TensorProbeLogitCandidate = Schema.Struct({
  tokenId: Schema.Number,
  piece: Schema.String,
  prob: Schema.Number,
  chosen: Schema.Boolean
})
export type TensorProbeLogitCandidate = typeof TensorProbeLogitCandidate.Type

export const TensorProbeLogitsTopK = Schema.Struct({
  entropyBits: Schema.Number,
  candidates: Schema.Array(TensorProbeLogitCandidate)
})
export type TensorProbeLogitsTopK = typeof TensorProbeLogitsTopK.Type

export const TensorProbeKernelUs = Schema.Struct({
  embedUs: Schema.Number,
  attnUs: Schema.Number,
  moeRouterUs: Schema.Number,
  moeFfnUs: Schema.Number,
  lmHeadUs: Schema.Number,
  dsparkUs: Schema.Number
})
export type TensorProbeKernelUs = typeof TensorProbeKernelUs.Type

export const TensorProbeSample = Schema.Struct({
  stepPos: Schema.Number,
  tokenId: Schema.Number,
  tokenPiece: Schema.String,
  loopCount: Schema.Number,
  slotCount: Schema.Number,
  activeSlot: Schema.Number,
  slotDeltaNorms: Schema.Array(Schema.Number),
  moeSample: Schema.NullOr(TensorProbeMoeSample),
  dsparkStep: Schema.NullOr(TensorProbeDsparkStep),
  logitsTopK: Schema.NullOr(TensorProbeLogitsTopK),
  kernelUs: TensorProbeKernelUs
})
export type TensorProbeSample = typeof TensorProbeSample.Type

export const InferenceHardwareTelemetry = Schema.Struct({
  archetype: InferenceHardwareArchetype,
  deviceName: Schema.String,
  backend: Schema.String,
  weightsMb: Schema.Number,
  kvCacheMb: Schema.Number,
  scratchMb: Schema.Number,
  totalMb: Schema.Number,
  headroomMb: Schema.Number
})
export type InferenceHardwareTelemetry = typeof InferenceHardwareTelemetry.Type

export const InferenceRuntimeTelemetry = Schema.Struct({
  promptTokens: Schema.Number,
  cachedTokens: Schema.Number,
  cacheHitRate: Schema.Number,
  completionTokens: Schema.Number,
  reasoningTokens: Schema.Number,
  ctxLimit: Schema.Number,
  instantTokPerSec: Schema.Number,
  turnAvgTokPerSec: Schema.Number,
  lastItlMs: Schema.Number,
  prefillMs: Schema.Number,
  dsparkEnabled: Schema.Boolean,
  dsparkActive: Schema.Boolean,
  costUsd: Schema.Number,
  activeChannel: InferenceActiveChannel,
  lastTokenPreview: Schema.String
})
export type InferenceRuntimeTelemetry = typeof InferenceRuntimeTelemetry.Type

export const InferenceActiveToolTelemetry = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  state: InferenceToolState,
  elapsedMs: Schema.Number
})
export type InferenceActiveToolTelemetry = typeof InferenceActiveToolTelemetry.Type

export const InferenceSubagentTelemetry = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  status: InferenceSubagentStatus,
  toolCount: Schema.Number
})
export type InferenceSubagentTelemetry = typeof InferenceSubagentTelemetry.Type

export const InferenceHybridOffloadTelemetry = Schema.Struct({
  localOffloadCount: Schema.Number,
  cloudFallbackCount: Schema.Number,
  lastRoute: InferenceHybridRoute
})
export type InferenceHybridOffloadTelemetry = typeof InferenceHybridOffloadTelemetry.Type

export const InferenceStageLatencyTelemetry = Schema.Struct({
  gpuStepMs: Schema.Number,
  sseParseMs: Schema.Number,
  sdkDispatchMs: Schema.Number,
  ipcHopMs: Schema.Number
})
export type InferenceStageLatencyTelemetry = typeof InferenceStageLatencyTelemetry.Type

export const InferencePipelineTelemetry = Schema.Struct({
  harnessObsMaskTriggered: Schema.Boolean,
  harnessCtxFraction: Schema.Number,
  activeTools: Schema.Array(InferenceActiveToolTelemetry),
  subagents: Schema.Array(InferenceSubagentTelemetry),
  hybridOffload: InferenceHybridOffloadTelemetry,
  stageLatencyMs: InferenceStageLatencyTelemetry
})
export type InferencePipelineTelemetry = typeof InferencePipelineTelemetry.Type

export const InferenceTelemetryFrame = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  seq: Schema.Number,
  tsMs: Schema.Number,
  conversationId: Schema.NullOr(Schema.String),
  providerId: Schema.String,
  modelId: Schema.String,
  provenance: TelemetryProvenance,
  phase: InferencePhase,
  hardware: InferenceHardwareTelemetry,
  runtime: InferenceRuntimeTelemetry,
  pipeline: InferencePipelineTelemetry,
  tensorProbe: Schema.NullOr(TensorProbeSample)
})
export type InferenceTelemetryFrame = typeof InferenceTelemetryFrame.Type

export const decodeInferenceTelemetryFrameSync = Schema.decodeUnknownSync(InferenceTelemetryFrame)
export const decodeInferenceTelemetryFrameOption = Schema.decodeUnknownOption(InferenceTelemetryFrame)
export const decodeInferenceTelemetryFrameEffect = Schema.decodeUnknownEffect(InferenceTelemetryFrame)
export const encodeInferenceTelemetryFrameSync = Schema.encodeSync(InferenceTelemetryFrame)
export const encodeInferenceTelemetryFrameEffect = Schema.encodeEffect(InferenceTelemetryFrame)

export const decodeTensorProbeSampleSync = Schema.decodeUnknownSync(TensorProbeSample)
export const decodeTensorProbeSampleOption = Schema.decodeUnknownOption(TensorProbeSample)
export const encodeTensorProbeSampleSync = Schema.encodeSync(TensorProbeSample)

export const INFERENCE_VIEWER_MODES = ["manual", "auto_on_stream", "off"] as const
export const InferenceViewerMode = Schema.Literals([...INFERENCE_VIEWER_MODES])
export type InferenceViewerMode = typeof InferenceViewerMode.Type

export const INFERENCE_VIEWER_ACCENTS = ["mono", "cyan"] as const
export const InferenceViewerAccent = Schema.Literals([...INFERENCE_VIEWER_ACCENTS])
export type InferenceViewerAccent = typeof InferenceViewerAccent.Type

export const INFERENCE_VIEWER_TIERS = [1, 2, 3, 4, 5] as const
export const InferenceViewerTier = Schema.Literals([...INFERENCE_VIEWER_TIERS])
export type InferenceViewerTier = typeof InferenceViewerTier.Type

export const InferenceViewerPrefs = Schema.Struct({
  mode: InferenceViewerMode,
  widthPx: Schema.Number,
  accentMode: InferenceViewerAccent,
  defaultTier: InferenceViewerTier
})
export type InferenceViewerPrefs = typeof InferenceViewerPrefs.Type

export const INFERENCE_VIEWER_MIN_WIDTH_PX = 340
export const INFERENCE_VIEWER_DEFAULT_WIDTH_PX = 460
export const INFERENCE_VIEWER_MAX_WIDTH_RATIO = 0.6
export const INFERENCE_VIEWER_FALLBACK_MAX_WIDTH_PX = 900

export const DEFAULT_INFERENCE_VIEWER_PREFS: InferenceViewerPrefs = {
  mode: "manual",
  widthPx: INFERENCE_VIEWER_DEFAULT_WIDTH_PX,
  accentMode: "cyan",
  defaultTier: 1
}

/**
 * Clamps right-pane width to `[340px, 60% of window width]` (falling back to `900px`
 * when no positive viewport width is provided, e.g. headless/SSR).
 */
export const clampInferenceViewerWidthPx = (
  widthPx: number,
  viewportWidthPx?: number
): number => {
  const maxPx =
    typeof viewportWidthPx === "number" && Number.isFinite(viewportWidthPx) && viewportWidthPx > 0
      ? Math.max(INFERENCE_VIEWER_MIN_WIDTH_PX, Math.round(viewportWidthPx * INFERENCE_VIEWER_MAX_WIDTH_RATIO))
      : INFERENCE_VIEWER_FALLBACK_MAX_WIDTH_PX
  if (!Number.isFinite(widthPx)) {
    return Math.min(maxPx, INFERENCE_VIEWER_DEFAULT_WIDTH_PX)
  }
  return Math.max(INFERENCE_VIEWER_MIN_WIDTH_PX, Math.min(maxPx, Math.round(widthPx)))
}

export const normalizeInferenceViewerTier = (
  raw: unknown,
  fallback: InferenceViewerTier = 1
): InferenceViewerTier => {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback
  const clamped = Math.max(1, Math.min(5, Math.round(raw)))
  return clamped as InferenceViewerTier
}

export const parseInferenceViewerPrefs = (
  raw: unknown,
  fallback: InferenceViewerPrefs = DEFAULT_INFERENCE_VIEWER_PREFS
): InferenceViewerPrefs | null => {
  if (typeof raw !== "object" || raw === null) return null
  const rec = raw as Record<string, unknown>
  const rawMode = rec["mode"] ?? rec["inferenceViewerMode"]
  const rawWidth = rec["widthPx"] ?? rec["inferenceViewerWidthPx"]
  const rawAccent = rec["accentMode"] ?? rec["inferenceViewerAccent"]
  const rawTier = rec["defaultTier"] ?? rec["inferenceViewerDefaultTier"]
  const hasAny =
    rawMode !== undefined ||
    rawWidth !== undefined ||
    rawAccent !== undefined ||
    rawTier !== undefined
  if (!hasAny) return null

  const mode: InferenceViewerMode =
    rawMode === "manual" || rawMode === "auto_on_stream" || rawMode === "off"
      ? rawMode
      : fallback.mode
  const widthPx =
    typeof rawWidth === "number" && Number.isFinite(rawWidth)
      ? Math.max(
          INFERENCE_VIEWER_MIN_WIDTH_PX,
          Math.min(INFERENCE_VIEWER_FALLBACK_MAX_WIDTH_PX, Math.round(rawWidth))
        )
      : fallback.widthPx
  const accentMode: InferenceViewerAccent =
    rawAccent === "mono" || rawAccent === "cyan" ? rawAccent : fallback.accentMode
  const defaultTier = normalizeInferenceViewerTier(rawTier, fallback.defaultTier)

  return { mode, widthPx, accentMode, defaultTier }
}

/**
 * Formats a generated token preview cleanly for single-line HUD display,
 * strictly bounded to `maxChars` characters (default `16`).
 */
export const truncateTokenPreview = (
  raw: string,
  maxChars: number = MAX_TOKEN_PREVIEW_CHARS
): string => {
  if (!raw || maxChars <= 0) return ""
  const escaped = raw
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t")
  return escaped.length <= maxChars ? escaped : escaped.slice(0, maxChars)
}

export interface CreateIdleInferenceTelemetryFrameOptions {
  readonly seq?: number | undefined
  readonly tsMs?: number | undefined
  readonly conversationId?: string | null | undefined
  readonly providerId?: string | undefined
  readonly modelId?: string | undefined
  readonly provenance?: TelemetryProvenance | undefined
  readonly phase?: InferencePhase | undefined
  readonly hardware?: Partial<InferenceHardwareTelemetry> | undefined
  readonly runtime?: Partial<InferenceRuntimeTelemetry> | undefined
  readonly pipeline?: Partial<
    Omit<InferencePipelineTelemetry, "hybridOffload" | "stageLatencyMs"> & {
      readonly hybridOffload?: Partial<InferenceHybridOffloadTelemetry> | undefined
      readonly stageLatencyMs?: Partial<InferenceStageLatencyTelemetry> | undefined
    }
  > | undefined
  readonly tensorProbe?: TensorProbeSample | null | undefined
}

/**
 * Creates a schema-valid idle `InferenceTelemetryFrame` (version 1) with honest defaults.
 * Never fabricates `tensorProbe` data; sets `provenance` to `"live_tensor_probe"` only if
 * a real `tensorProbe` sample was explicitly provided (or caller explicitly set `provenance`).
 */
export const createIdleInferenceTelemetryFrame = (
  options: CreateIdleInferenceTelemetryFrameOptions = {}
): InferenceTelemetryFrame => {
  const providerId = options.providerId ?? "openagents"
  const modelId = options.modelId ?? "google/gemini-4-neon"
  const isLocal = providerId === "psionic"
  const tensorProbe = options.tensorProbe ?? null
  const provenance: TelemetryProvenance =
    options.provenance ?? (tensorProbe !== null ? "live_tensor_probe" : "live_runtime_telemetry")

  return {
    schemaVersion: INFERENCE_TELEMETRY_SCHEMA_VERSION,
    seq: options.seq ?? 0,
    tsMs: options.tsMs ?? Date.now(),
    conversationId: options.conversationId ?? null,
    providerId,
    modelId,
    provenance,
    phase: options.phase ?? "idle",
    hardware: {
      archetype: options.hardware?.archetype ?? (isLocal ? "unified" : "cloud"),
      deviceName: options.hardware?.deviceName ?? (isLocal ? "Local GPU" : "OpenAgents Cloud"),
      backend: options.hardware?.backend ?? (isLocal ? "psionic-metal" : "cloud"),
      weightsMb: options.hardware?.weightsMb ?? 0,
      kvCacheMb: options.hardware?.kvCacheMb ?? 0,
      scratchMb: options.hardware?.scratchMb ?? 0,
      totalMb: options.hardware?.totalMb ?? 0,
      headroomMb: options.hardware?.headroomMb ?? 0
    },
    runtime: {
      promptTokens: options.runtime?.promptTokens ?? 0,
      cachedTokens: options.runtime?.cachedTokens ?? 0,
      cacheHitRate: options.runtime?.cacheHitRate ?? 0,
      completionTokens: options.runtime?.completionTokens ?? 0,
      reasoningTokens: options.runtime?.reasoningTokens ?? 0,
      ctxLimit: options.runtime?.ctxLimit ?? (isLocal ? 32_768 : 1_000_000),
      instantTokPerSec: options.runtime?.instantTokPerSec ?? 0,
      turnAvgTokPerSec: options.runtime?.turnAvgTokPerSec ?? 0,
      lastItlMs: options.runtime?.lastItlMs ?? 0,
      prefillMs: options.runtime?.prefillMs ?? 0,
      dsparkEnabled: options.runtime?.dsparkEnabled ?? false,
      dsparkActive: options.runtime?.dsparkActive ?? false,
      costUsd: isLocal ? 0 : (options.runtime?.costUsd ?? 0),
      activeChannel: options.runtime?.activeChannel ?? "none",
      lastTokenPreview: truncateTokenPreview(options.runtime?.lastTokenPreview ?? "")
    },
    pipeline: {
      harnessObsMaskTriggered: options.pipeline?.harnessObsMaskTriggered ?? false,
      harnessCtxFraction: options.pipeline?.harnessCtxFraction ?? 0,
      activeTools: options.pipeline?.activeTools ?? [],
      subagents: options.pipeline?.subagents ?? [],
      hybridOffload: {
        localOffloadCount: options.pipeline?.hybridOffload?.localOffloadCount ?? 0,
        cloudFallbackCount: options.pipeline?.hybridOffload?.cloudFallbackCount ?? 0,
        lastRoute: options.pipeline?.hybridOffload?.lastRoute ?? "none"
      },
      stageLatencyMs: {
        gpuStepMs: options.pipeline?.stageLatencyMs?.gpuStepMs ?? 0,
        sseParseMs: options.pipeline?.stageLatencyMs?.sseParseMs ?? 0,
        sdkDispatchMs: options.pipeline?.stageLatencyMs?.sdkDispatchMs ?? 0,
        ipcHopMs: options.pipeline?.stageLatencyMs?.ipcHopMs ?? 0
      }
    },
    tensorProbe
  }
}
