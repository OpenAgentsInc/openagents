import {
  type CameraBookmark,
  type EntityId,
  type PickableBounds,
  type ReplayMode,
  ReplayController,
  TelemetryRingBuffer,
  type Vec3Tuple
} from "../../../packages/effect-3d/index.ts"
import {
  type InferencePhase,
  type InferenceTelemetryFrame,
  type InferenceViewerTier
} from "../../shared/inference-telemetry.ts"

export const INFERENCE_HUD_RING_CAPACITY = 600
export const TRACE_SAMPLE_COUNT = 64

export type ProvenanceKind =
  | "probe"
  | "runtime"
  | "schematic"
  | "cloud_advisory"
  | "idle"

export interface ResolvedInferenceProvenance {
  readonly kind: ProvenanceKind
  readonly label: string
  readonly advisory: string | null
}

export interface TierSpec {
  readonly id: InferenceViewerTier
  readonly shortLabel: string
  readonly title: string
  readonly subtitle: string
  readonly bookmarkId: string
}

export type SelectableEntityKind =
  | "hardware"
  | "psionic"
  | "dspark"
  | "kv"
  | "opencode"
  | "renderer"
  | "cloud"
  | "loop_core"
  | "attention"
  | "tensor_matrix"
  | "expert_field"
  | "dspark_track"
  | "logits"
  | "pipeline_stage"
  | "latency"
  | "coordinator"
  | "subagent"

export interface EntitySummary {
  readonly subtitle: string
  readonly line1: string
  readonly line2: string
}

export interface SelectableEntityDescriptor {
  readonly key: string
  readonly entityId: EntityId
  readonly aliasEntityIds?: ReadonlyArray<EntityId> | undefined
  readonly tier: InferenceViewerTier
  readonly kind: SelectableEntityKind
  readonly label: string
  readonly subagentId?: string | undefined
  readonly anchor: Vec3Tuple
  readonly focusRadius: number
  readonly bounds: PickableBounds
  readonly summarize: (frame: InferenceTelemetryFrame | null) => EntitySummary
}

export const PHASE_LABELS: Record<InferencePhase, string> = {
  idle: "IDLE",
  booting: "BOOTING",
  prefill: "PREFILL",
  reasoning: "THINKING",
  tool_call: "TOOL CALL",
  tool_exec: "TOOL EXEC",
  streaming: "STREAMING",
  verifying: "VERIFYING",
  aborted: "ABORTED",
  error: "ERROR"
}

export const TIER_SPECS: ReadonlyArray<TierSpec> = [
  {
    id: 1,
    shortLabel: "1 GRID",
    title: "MACRO GRID TOPOLOGY",
    subtitle: "Hardware Pylon · Psionic Core · OpenCode Hub · Renderer",
    bookmarkId: "tier-1-overview"
  },
  {
    id: 2,
    shortLabel: "2 LOOP",
    title: "LOOPED MOE TOWER",
    subtitle: "6 Prelude · 12×3 Recurrent Core · 6 Postlude · 5:1 SWA/Full KV",
    bookmarkId: "tier-2-loop-core"
  },
  {
    id: 3,
    shortLabel: "3 TENSOR",
    title: "SILICON MICROSCOPE",
    subtitle: "MMA Tiles · 128-Expert MoE · DSpark Verify · Logits Telescope",
    bookmarkId: "tier-3-tensor-math"
  },
  {
    id: 4,
    shortLabel: "4 PIPE",
    title: "SDK → IPC PIPELINE",
    subtitle: "SSE FSM · Provider · Harness 65% Gate · Engine · Electron IPC",
    bookmarkId: "tier-4-sdk-pipeline"
  },
  {
    id: 5,
    shortLabel: "5 SWARM",
    title: "CONSTELLATION",
    subtitle: "Coordinator · Subagent Satellites · Hybrid Local/Cloud Route",
    bookmarkId: "tier-5-constellation"
  }
]

/**
 * Five continuous zoom-tier camera bookmarks spanning one unified 3D Grid world:
 * - Tier 1: Macro pipeline topology centered at `(0, 0, 0)` (x = -12..+12, cloud spire at z = -14)
 * - Tier 2: Looped MoE Tower directly behind Station 2 at `(-4, 0, -24)`
 * - Tier 3: Silicon & Kernel Microscope west zone at `(-26, 0, -24)`
 * - Tier 4: OpenCode SDK → IPC Schematic east zone at `(+22, 0, -24)`
 * - Tier 5: Multi-Model & Subagent Constellation north horizon at `(0, 0, -44)`
 */
export const TIER_BOOKMARKS: ReadonlyArray<CameraBookmark> = [
  {
    id: "tier-1-overview",
    label: "1 GRID",
    theta: 0.44,
    phi: 1.04,
    radius: 26.5,
    target: [0.0, 1.15, -1.8],
    fovYDegrees: 46
  },
  {
    id: "tier-2-loop-core",
    label: "2 LOOP",
    theta: 0.42,
    phi: 1.12,
    radius: 12.2,
    target: [-3.3, 2.75, -23.4],
    fovYDegrees: 45
  },
  {
    id: "tier-3-tensor-math",
    label: "3 TENSOR",
    theta: 0.34,
    phi: 0.96,
    radius: 13.6,
    target: [-26.0, 0.95, -24.5],
    fovYDegrees: 45
  },
  {
    id: "tier-4-sdk-pipeline",
    label: "4 PIPE",
    theta: 0.12,
    phi: 1.0,
    radius: 15.8,
    target: [22.4, 0.95, -22.8],
    fovYDegrees: 46
  },
  {
    id: "tier-5-constellation",
    label: "5 SWARM",
    theta: 0.24,
    phi: 1.02,
    radius: 15.6,
    target: [0.0, 1.15, -44.0],
    fovYDegrees: 45
  }
]

export const CLOUD_TENSOR_PROBE_ADVISORY =
  "Local Psionic GPU required for live tensor probe"

/**
 * Pure truthfulness classifier enforcing the zero-UI-that-lies provenance contract.
 */
export const resolveInferenceProvenance = (
  frame: InferenceTelemetryFrame | null,
  tier: InferenceViewerTier
): ResolvedInferenceProvenance => {
  if (frame === null) {
    return {
      kind: "idle",
      label: "AWAITING TELEMETRY",
      advisory: null
    }
  }
  if (frame.tensorProbe !== null && frame.provenance === "live_tensor_probe") {
    return {
      kind: "probe",
      label: "LIVE TENSOR PROBE",
      advisory: null
    }
  }
  if ((tier === 2 || tier === 3) && frame.providerId !== "psionic") {
    return {
      kind: "cloud_advisory",
      label: "SCHEMATIC · CLOUD SESSION",
      advisory: CLOUD_TENSOR_PROBE_ADVISORY
    }
  }
  if (tier === 2 || tier === 3) {
    return {
      kind: "schematic",
      label: "SCHEMATIC · TELEMETRY-DRIVEN",
      advisory: null
    }
  }
  if (frame.provenance === "architectural_schematic") {
    return {
      kind: "schematic",
      label: "SCHEMATIC · TELEMETRY-DRIVEN",
      advisory: null
    }
  }
  return {
    kind: "runtime",
    label: "LIVE RUNTIME TELEMETRY",
    advisory: null
  }
}

/**
 * Formats inference cost strictly in USD credits (v1.0 UI contract — never Bitcoin/Lightning/sats).
 */
export const formatUsdCost = (frame: InferenceTelemetryFrame | null): string => {
  if (!frame) return "—"
  if (frame.providerId === "psionic") return "$0.00 LOCAL"
  const cost = Number.isFinite(frame.runtime.costUsd) ? Math.max(0, frame.runtime.costUsd) : 0
  if (cost <= 0) return "$0.00"
  if (cost < 0.01) return `$${cost.toFixed(4)}`
  return `$${cost.toFixed(2)}`
}

export const formatTokensCompact = (value: number): string => {
  if (!Number.isFinite(value) || value <= 0) return "0"
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`
  return String(Math.round(value))
}

export const formatModelHeadline = (frame: InferenceTelemetryFrame | null): string => {
  if (!frame) return "AWAITING INFERENCE STREAM"
  const rawModel = frame.modelId.trim()
  const modelName = rawModel.includes("/") ? rawModel.split("/").slice(1).join("/") : rawModel
  const backend = frame.hardware.backend.trim() || frame.providerId.trim() || "runtime"
  return `${modelName || "MODEL"} · ${backend}`.toUpperCase()
}

export type ReplayPhaseMarkerKind =
  | "prefill"
  | "reasoning"
  | "tool_call"
  | "streaming"
  | "dspark_reject"

export interface ReplayPhaseMarker {
  readonly index: number
  readonly seq: number
  readonly tsMs: number
  readonly kind: ReplayPhaseMarkerKind
  readonly normalizedPos: number
}

const TRACKED_PHASE_MARKERS: ReadonlySet<InferencePhase> = new Set([
  "prefill",
  "reasoning",
  "tool_call",
  "streaming"
])

export const isDsparkRejectionFrame = (frame: InferenceTelemetryFrame): boolean => {
  const step = frame.tensorProbe?.dsparkStep
  return step !== null && step !== undefined && step.draftedIds.length > 0 && step.acceptedCount < step.draftedIds.length
}

/**
 * Extracts chronological phase-entry and DSpark draft-rejection timeline markers across
 * the buffered replay window (`0..frames.length - 1`).
 */
export const extractReplayPhaseMarkers = (
  frames: ReadonlyArray<InferenceTelemetryFrame>
): ReadonlyArray<ReplayPhaseMarker> => {
  const len = frames.length
  if (len === 0) return []
  const denom = Math.max(1, len - 1)
  const markers: Array<ReplayPhaseMarker> = []
  let prevPhase: InferencePhase | null = null

  for (let i = 0; i < len; i++) {
    const frame = frames[i]!
    const normalizedPos = len === 1 ? 1 : i / denom
    if (TRACKED_PHASE_MARKERS.has(frame.phase) && frame.phase !== prevPhase) {
      markers.push({
        index: i,
        seq: frame.seq,
        tsMs: frame.tsMs,
        kind: frame.phase as ReplayPhaseMarkerKind,
        normalizedPos
      })
    }
    if (isDsparkRejectionFrame(frame)) {
      markers.push({
        index: i,
        seq: frame.seq,
        tsMs: frame.tsMs,
        kind: "dspark_reject",
        normalizedPos
      })
    }
    prevPhase = frame.phase
  }
  return markers
}

/**
 * Finds the next or previous timeline index matching `kind` relative to `currentIndex`,
 * wrapping cleanly around the 600-frame replay ring when no marker exists further in `direction`.
 * Returns `-1` when no matching marker exists anywhere in `frames`.
 */
export const findNextPhaseMarker = (
  frames: ReadonlyArray<InferenceTelemetryFrame>,
  currentIndex: number,
  kind: ReplayPhaseMarkerKind,
  direction: "next" | "prev" = "next"
): number => {
  const matching = extractReplayPhaseMarkers(frames).filter((m) => m.kind === kind)
  if (matching.length === 0) return -1

  if (direction === "prev") {
    for (let i = matching.length - 1; i >= 0; i--) {
      if (matching[i]!.index < currentIndex) {
        return matching[i]!.index
      }
    }
    return matching[matching.length - 1]!.index
  }

  for (let i = 0; i < matching.length; i++) {
    if (matching[i]!.index > currentIndex) {
      return matching[i]!.index
    }
  }
  return matching[0]!.index
}

export const formatReplayOffsetSeconds = (
  current: InferenceTelemetryFrame | null,
  latest: InferenceTelemetryFrame | null
): number => {
  if (!current || !latest) return 0
  const deltaMs = latest.tsMs - current.tsMs
  return Number.isFinite(deltaMs) && deltaMs > 0 ? deltaMs / 1000 : 0
}

export const formatReplayStatusLabel = (
  current: InferenceTelemetryFrame | null,
  latest: InferenceTelemetryFrame | null,
  isFrozen: boolean
): string => {
  if (!isFrozen) {
    return current ? `LIVE · #${current.seq}` : "LIVE"
  }
  const offsetSec = formatReplayOffsetSeconds(current, latest)
  const seq = current?.seq ?? 0
  return `FROZEN -${offsetSec.toFixed(1)}s · #${seq}`
}

export const formatGpuFrozenLabel = (
  current: InferenceTelemetryFrame | null,
  latest: InferenceTelemetryFrame | null,
  isFrozen: boolean
): string => {
  if (!isFrozen) return "LIVE"
  const offsetSec = formatReplayOffsetSeconds(current, latest)
  const seq = current?.seq ?? 0
  return `FROZEN -${offsetSec.toFixed(1)}s · SEQ ${seq}`
}

export interface InferenceHudStore {
  readonly ring: TelemetryRingBuffer<InferenceTelemetryFrame>
  readonly replay: ReplayController<InferenceTelemetryFrame>
  readonly tokHistory: Float32Array
  readonly itlHistory: Float32Array
  readonly push: (frame: InferenceTelemetryFrame) => void
  readonly currentFrame: () => InferenceTelemetryFrame | null
  readonly latestFrame: () => InferenceTelemetryFrame | null
  readonly mode: () => ReplayMode
  readonly isFrozen: () => boolean
  readonly freeze: () => void
  readonly resume: () => void
  readonly toggleFreeze: () => ReplayMode
  readonly seekIndex: (index: number) => number
  readonly stepDelta: (delta: number) => number
  readonly scrubNormalized: (t: number) => number
  readonly returnToLive: () => void
  readonly frameCount: () => number
  readonly currentIndex: () => number
  readonly normalizedPosition: () => number
  readonly framesSnapshot: () => ReadonlyArray<InferenceTelemetryFrame>
  readonly phaseMarkers: () => ReadonlyArray<ReplayPhaseMarker>
  readonly jumpToPhase: (kind: ReplayPhaseMarkerKind, direction?: "next" | "prev") => number
  readonly frozenOffsetSeconds: () => number
  /**
   * Populates zero-alloc trailing `TRACE_SAMPLE_COUNT` sparkline arrays ending at
   * `replay.currentIndex()` so freeze/scrub deterministically rewinds the oscilloscope.
   * Returns number of real samples written (`0..TRACE_SAMPLE_COUNT`).
   */
  readonly fillTraceBuffers: (
    outTok?: Float32Array,
    outItl?: Float32Array
  ) => number
  readonly clear: () => void
}

export const createInferenceHudStore = (
  capacity = INFERENCE_HUD_RING_CAPACITY
): InferenceHudStore => {
  const ring = new TelemetryRingBuffer<InferenceTelemetryFrame>(capacity)
  const replay = new ReplayController<InferenceTelemetryFrame>({
    buffer: ring,
    recordWhileFrozen: true
  })
  const tokHistory = new Float32Array(TRACE_SAMPLE_COUNT)
  const itlHistory = new Float32Array(TRACE_SAMPLE_COUNT)

  const fillTraceBuffers = (
    outTok: Float32Array = tokHistory,
    outItl: Float32Array = itlHistory
  ): number => {
    const len = replay.frameCount()
    const cap = Math.min(outTok.length, outItl.length)
    if (len === 0 || cap === 0) {
      outTok.fill(0)
      outItl.fill(0)
      return 0
    }
    const curIdx = replay.currentIndex()
    const endIdx = curIdx >= 0 ? curIdx : len - 1
    const available = Math.min(cap, endIdx + 1)
    const pad = cap - available
    for (let i = 0; i < pad; i++) {
      outTok[i] = 0
      outItl[i] = 0
    }
    for (let i = 0; i < available; i++) {
      const sample = ring.get(endIdx - available + 1 + i)
      outTok[pad + i] = sample ? Math.max(0, sample.runtime.instantTokPerSec) : 0
      outItl[pad + i] = sample ? Math.max(0, sample.runtime.lastItlMs) : 0
    }
    return available
  }

  return {
    ring,
    replay,
    tokHistory,
    itlHistory,
    push: (frame) => {
      replay.push(frame)
    },
    currentFrame: () => replay.currentFrame(),
    latestFrame: () => ring.latest() ?? null,
    mode: () => replay.mode(),
    isFrozen: () => replay.isFrozen(),
    freeze: () => replay.freeze(),
    resume: () => replay.resume(),
    toggleFreeze: () => replay.toggleFreeze(),
    seekIndex: (index) => replay.seekIndex(index),
    stepDelta: (delta) => replay.stepDelta(delta),
    scrubNormalized: (t) => replay.seekNormalized(t),
    returnToLive: () => replay.resume(),
    frameCount: () => replay.frameCount(),
    currentIndex: () => replay.currentIndex(),
    normalizedPosition: () => replay.normalizedPosition(),
    framesSnapshot: () => ring.toArray(),
    phaseMarkers: () => extractReplayPhaseMarkers(ring.toArray()),
    jumpToPhase: (kind, direction = "prev") => {
      const frames = ring.toArray()
      const idx = findNextPhaseMarker(frames, replay.currentIndex(), kind, direction)
      if (idx < 0) return -1
      return replay.seekIndex(idx)
    },
    frozenOffsetSeconds: () =>
      formatReplayOffsetSeconds(replay.currentFrame(), ring.latest() ?? null),
    fillTraceBuffers,
    clear: () => {
      replay.clear()
      tokHistory.fill(0)
      itlHistory.fill(0)
    }
  }
}
