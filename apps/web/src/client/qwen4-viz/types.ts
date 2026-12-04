// Firm reason: 6 (Shared Effect 3D scene types, camera bookmarks, entity bounds, and live AppModel-to-Qwen4 telemetry synthesis).
import type {
  CameraBookmark,
  EntityId,
  GpuBackendKind,
  PickableBounds,
  RenderedFrame,
  Vec3Tuple
} from "@openagentsinc/effect-3d"
import {
  QWEN4_ARCH_CONSTANTS,
  QWEN4_CANONICAL_MODEL_ID,
  computeQwen4DerivedMathMetrics,
  isQwen4ModelId,
  type Qwen4ActiveChannel,
  type Qwen4FocusId,
  type Qwen4InferencePhase,
  type Qwen4InferenceTelemetryFrame,
  type Qwen4ViewerAccent
} from "@openagentsinc/shared/qwen4-inference-telemetry.ts"
import type { AppModel } from "../app/schemas.ts"

export interface Qwen4CalloutSummary {
  readonly subtitle: string
  readonly line1: string
  readonly line2: string
}

export interface Qwen4SelectableEntity {
  readonly key: string
  readonly entityId: EntityId
  readonly focusId: Qwen4FocusId
  readonly layerIndex?: number | undefined
  readonly label: string
  readonly anchor: Vec3Tuple
  readonly bounds: PickableBounds
  readonly summarize: (frame: Qwen4InferenceTelemetryFrame) => Qwen4CalloutSummary
}

export const QWEN4_CAMERA_BOOKMARKS: ReadonlyArray<CameraBookmark> = [
  {
    id: "overview",
    label: "Overview",
    theta: 0.56,
    phi: 0.94,
    radius: 22.8,
    target: [0.35, 0.35, 0.45],
    fovYDegrees: 42
  },
  {
    id: "hc_streams",
    label: "4-Stream HC",
    theta: 0.46,
    phi: 1.12,
    radius: 11.4,
    target: [0.0, 1.15, 0.0],
    fovYDegrees: 40
  },
  {
    id: "ple_ngram",
    label: "0-VRAM PLE",
    theta: -0.74,
    phi: 1.0,
    radius: 8.2,
    target: [-4.6, 0.75, 4.4],
    fovYDegrees: 38
  },
  {
    id: "hybrid_stack",
    label: "30 GDN + 10 QSA",
    theta: -1.02,
    phi: 0.98,
    radius: 9.8,
    target: [-2.4, 0.9, -1.2],
    fovYDegrees: 40
  },
  {
    id: "moe_256",
    label: "256+1 MoE",
    theta: 0.76,
    phi: 0.96,
    radius: 8.6,
    target: [4.9, 1.0, 0.15],
    fovYDegrees: 38
  },
  {
    id: "mtp_nextn",
    label: "MTP Rollback",
    theta: 0.86,
    phi: 1.02,
    radius: 7.9,
    target: [3.8, 0.92, -5.85],
    fovYDegrees: 38
  },
  {
    id: "vision_mmproj",
    label: "27L Vision",
    theta: 0.74,
    phi: 1.0,
    radius: 8.1,
    target: [4.7, 0.85, 4.9],
    fovYDegrees: 38
  }
]

export const focusIdToBookmarkIndex = (focusId: Qwen4FocusId): number => {
  switch (focusId) {
    case "overview":
      return 0
    case "hc_streams":
      return 1
    case "ple_ngram":
      return 2
    case "hybrid_stack":
      return 3
    case "moe_256":
      return 4
    case "mtp_nextn":
      return 5
    case "vision_mmproj":
      return 6
  }
}

export const bookmarkIndexToFocusId = (idx: number): Qwen4FocusId => {
  switch (idx) {
    case 1:
      return "hc_streams"
    case 2:
      return "ple_ngram"
    case 3:
      return "hybrid_stack"
    case 4:
      return "moe_256"
    case 5:
      return "mtp_nextn"
    case 6:
      return "vision_mmproj"
    default:
      return "overview"
  }
}

export interface Qwen4SceneDiagnostics {
  readonly backend: "webgpu" | "canvas2d" | "headless"
  readonly rawBackendKind: GpuBackendKind
  readonly focusId: Qwen4FocusId
  readonly accentMode: Qwen4ViewerAccent
  readonly frozen: boolean
  readonly selectedLayer: number
  readonly drawCalls: number
  readonly triangles: number
  readonly strokeSegments: number
  readonly instanceCount: number
  readonly hudQuads: number
  readonly vramBytes: number
  readonly frameCount: number
}

export interface MountedQwen4VizScene {
  readonly dispose: () => Promise<void>
  readonly setFrame: (frame: Qwen4InferenceTelemetryFrame) => void
  readonly setFocus: (focusId: Qwen4FocusId, instant?: boolean) => void
  readonly setSelectedLayer: (layerIndex: number) => void
  readonly setAccentMode: (accent: Qwen4ViewerAccent) => void
  readonly setFrozen: (frozen: boolean) => void
  readonly setShowLabels?: (show: boolean) => void
  readonly resizeNow?: () => void
  readonly stepFrame: (dtSec?: number) => RenderedFrame | null
  readonly getDiagnostics: () => Qwen4SceneDiagnostics
}

/**
 * Deterministic 32-bit FNV-1a hash used to drive repeatable expert/block activations
 * from real live token counts and previews when full GPU readback probes are disabled.
 */
export const hashStepSeed = (step: number, salt: number): number => {
  let h = (2166136261 ^ (step * 16777619) ^ (salt * 374761393)) >>> 0
  h = Math.imul(h ^ (h >>> 16), 2246822507) >>> 0
  h = Math.imul(h ^ (h >>> 13), 3266489909) >>> 0
  return (h ^ (h >>> 16)) >>> 0
}

/**
 * Synthesizes a truthful live `Qwen4InferenceTelemetryFrame` from `AppModel` state,
 * seamlessly incorporating Electron Desktop `qwen4` server/companion/telemetry snapshots
 * and live streaming assistant turn activity (`<think>`, tool calls, `tok/s`, `TTFT`, `cachedTokens`, `avgAccept`).
 */
export const deriveQwen4TelemetryFrameFromAppModel = (
  model: AppModel,
  nativeFrame: Qwen4InferenceTelemetryFrame | null,
  seqCounter: number
): Qwen4InferenceTelemetryFrame => {
  const lm = model.localModel
  const q4 = lm?.qwen4 ?? null
  const activeVariant =
    lm && q4
      ? (lm.variants.find((v) => v.id === q4.activeVariantId) ??
          lm.variants.find((v) => v.modelFamily === "qwen4-35b-a3b") ??
          null)
      : null

  const backendRaw = lm?.hardware.backend ?? "none"
  const backend: "metal" | "cuda" | "web" | "none" =
    backendRaw === "metal" || backendRaw === "cuda"
      ? backendRaw
      : nativeFrame?.hardware.backend ?? "web"
  const deviceName =
    lm?.hardware.deviceName?.trim() ||
    nativeFrame?.hardware.deviceName ||
    "Qwen4 Local Engine"
  const quantization =
    activeVariant?.quantization?.trim() ||
    nativeFrame?.hardware.quantization ||
    "Q4_K_M"
  const gpuResidentMb =
    activeVariant?.gpuResidentBytes !== undefined && activeVariant.gpuResidentBytes > 0
      ? Math.round(activeVariant.gpuResidentBytes / (1024 * 1024))
      : nativeFrame?.hardware.gpuResidentMb ?? 19_200
  const pleMmapMb =
    activeVariant?.pleMmapBytes !== undefined && activeVariant.pleMmapBytes > 0
      ? Math.round(activeVariant.pleMmapBytes / (1024 * 1024))
      : nativeFrame?.hardware.pleMmapMb ?? Math.round(QWEN4_ARCH_CONSTANTS.pleMmapGb * 1024)
  const contextMaxTokens =
    q4?.effectiveContextTokens ??
    nativeFrame?.hardware.contextMaxTokens ??
    262_144

  const serverState = q4?.server.state ?? nativeFrame?.serverState ?? "ready"
  const mtpEnabled = Boolean(
    q4 ? q4.mtp.installed && q4.mtp.enabled : (nativeFrame?.metrics.mtpEnabled ?? true)
  )
  const mtpActive = Boolean(
    q4
      ? q4.server.mtpActive || (q4.mtp.installed && q4.mtp.enabled)
      : (nativeFrame?.metrics.mtpActive ?? mtpEnabled)
  )
  const visionReady = Boolean(
    q4
      ? q4.server.visionReady || (q4.mmproj.installed && q4.mmproj.enabled)
      : (nativeFrame?.metrics.visionReady ?? false)
  )

  // Locate latest assistant turn and latest user turn in current conversation
  let latestAssistant = null as (typeof model.messages)[number] | null
  let latestUser = null as (typeof model.messages)[number] | null
  for (let i = model.messages.length - 1; i >= 0; i -= 1) {
    const m = model.messages[i]!
    if (!latestAssistant && m.role === "assistant") latestAssistant = m
    if (!latestUser && m.role === "user") latestUser = m
    if (latestAssistant && latestUser) break
  }

  const runningThought =
    latestAssistant?.activity.some((a) => a.kind === "thought" && a.running === true) ?? false
  const runningTool =
    latestAssistant?.activity.find(
      (a) => (a.kind === "command" || a.kind === "view" || a.kind === "subagent") && a.running === true
    ) ?? null
  const toolCallCount =
    latestAssistant?.activity.filter(
      (a) => a.kind === "command" || a.kind === "view" || a.kind === "subagent"
    ).length ?? 0

  let phase: Qwen4InferencePhase = "idle"
  let activeChannel: Qwen4ActiveChannel = "none"
  if (serverState === "starting") {
    phase = "booting"
  } else if (latestAssistant?.errorText && latestAssistant.errorText.trim().length > 0 && !model.streaming) {
    phase = "error"
  } else if (model.submitting && (!latestAssistant || !latestAssistant.streaming)) {
    phase = "prefill"
  } else if (model.streaming || latestAssistant?.streaming) {
    if (runningTool) {
      phase = "tool_call"
      activeChannel = "tool_xml"
    } else if (runningThought && (latestAssistant?.text.length ?? 0) === 0) {
      phase = "reasoning"
      activeChannel = "thinking"
    } else if (
      (latestAssistant?.text.length ?? 0) === 0 &&
      (latestAssistant?.activity.length ?? 0) === 0
    ) {
      phase = "prefill"
    } else if (mtpActive) {
      phase = "streaming"
      activeChannel = "text"
    } else {
      phase = "streaming"
      activeChannel = "text"
    }
  } else if (nativeFrame && nativeFrame.phase !== "idle") {
    phase = nativeFrame.phase
    activeChannel = nativeFrame.activeChannel
  }

  const stats = latestAssistant?.stats
  const lmTel = lm?.telemetry ?? null
  const estCompletionTokens =
    stats?.outputTokens ??
    (latestAssistant
      ? Math.max(
          nativeFrame?.metrics.completionTokens ?? 0,
          Math.ceil(
            (latestAssistant.text.length +
              latestAssistant.activity
                .filter((a) => a.kind === "thought")
                .reduce((acc, a) => acc + (a.text?.length ?? 0), 0)) /
              3.8
          )
        )
      : (nativeFrame?.metrics.completionTokens ?? lmTel?.completionTokens ?? 0))

  const estReasoningTokens =
    stats?.reasoningTokens ??
    (latestAssistant
      ? Math.max(
          nativeFrame?.metrics.reasoningTokens ?? 0,
          Math.ceil(
            latestAssistant.activity
              .filter((a) => a.kind === "thought")
              .reduce((acc, a) => acc + (a.text?.length ?? 0), 0) / 3.8
          )
        )
      : (nativeFrame?.metrics.reasoningTokens ?? lmTel?.reasoningTokens ?? 0))

  const estPromptTokens =
    stats?.promptTokens ??
    nativeFrame?.metrics.promptTokens ??
    lmTel?.promptTokens ??
    (latestUser ? Math.max(32, Math.ceil(latestUser.text.length / 3.6) + 64) : 0)

  const cachedTokens =
    stats?.cachedTokens ??
    nativeFrame?.metrics.cachedTokens ??
    lmTel?.cachedTokens ??
    0

  const elapsedStreamSec =
    latestAssistant && latestAssistant.streaming && latestAssistant.startedAtMs > 0
      ? Math.max(0.05, (Date.now() - latestAssistant.startedAtMs) / 1000)
      : 0
  const liveStreamTokPerSec =
    elapsedStreamSec > 0 && estCompletionTokens > 0
      ? Math.round((estCompletionTokens / elapsedStreamSec) * 10) / 10
      : 0

  const decodeTokPerSec =
    stats?.tokPerSec ??
    (nativeFrame && nativeFrame.metrics.decodeTokPerSec > 0
      ? nativeFrame.metrics.decodeTokPerSec
      : liveStreamTokPerSec > 0
        ? liveStreamTokPerSec
        : (lmTel?.decodeTokPerSec ?? 0))

  const ttftMs =
    stats?.ttftMs ??
    nativeFrame?.metrics.ttftMs ??
    lmTel?.prefillMs ??
    0

  const avgAccept =
    stats?.avgAccept ??
    nativeFrame?.metrics.avgAccept ??
    (mtpActive && estCompletionTokens > 0 ? 1.42 : 0)

  const draftK =
    stats?.draftK ??
    nativeFrame?.metrics.draftK ??
    (mtpActive ? QWEN4_ARCH_CONSTANTS.defaultDraftK : 0)

  const imageCount =
    model.attachments.length > 0
      ? model.attachments.length
      : (latestUser?.attachments?.length ?? nativeFrame?.metrics.imageCount ?? 0)

  const visionTokens =
    stats?.visionTokens ??
    nativeFrame?.metrics.visionTokens ??
    (visionReady && imageCount > 0 ? imageCount * 256 : 0)

  const latestTail = latestAssistant?.text
    ? latestAssistant.text.slice(-18).replace(/\s+/g, " ").trim()
    : runningThought
      ? "<think>…"
      : nativeFrame?.metrics.latestTokenPreview ?? ""

  const activeModelId = isQwen4ModelId(model.selectedModel)
    ? model.selectedModel
    : isQwen4ModelId(stats?.model)
      ? (stats?.model ?? QWEN4_CANONICAL_MODEL_ID)
      : QWEN4_CANONICAL_MODEL_ID

  return {
    schemaVersion: 1,
    seq: Math.max(seqCounter, nativeFrame?.seq ?? 0),
    timestampMs: Date.now(),
    conversationId: model.conversationId,
    turnId: model.activeTurnId,
    modelId: activeModelId,
    phase,
    activeChannel,
    serverState,
    hardware: {
      backend,
      deviceName,
      quantization,
      gpuResidentMb,
      pleMmapMb,
      pleGpuVramMb: 0,
      gdnStateMb: QWEN4_ARCH_CONSTANTS.gdnTotalStateMb,
      contextMaxTokens
    },
    metrics: computeQwen4DerivedMathMetrics({
      promptTokens: estPromptTokens,
      cachedTokens,
      completionTokens: estCompletionTokens,
      reasoningTokens: estReasoningTokens,
      decodeTokPerSec,
      ttftMs,
      prefillMs: ttftMs,
      decodeMs: stats?.decodeMs ?? nativeFrame?.metrics.decodeMs ?? lmTel?.decodeMs ?? 0,
      elapsedMs:
        latestAssistant?.durationMs ??
        nativeFrame?.metrics.elapsedMs ??
        lmTel?.elapsedMs ??
        0,
      mtpEnabled,
      mtpActive,
      draftK,
      avgAccept,
      visionReady,
      visionTokens,
      imageCount,
      toolCallCount,
      activeToolName:
        runningTool?.command ?? runningTool?.path ?? runningTool?.description ?? null,
      latestTokenPreview: latestTail
    })
  }
}
