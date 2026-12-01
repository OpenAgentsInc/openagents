// Firm reason: 6 (Electron desktop main-process live inference telemetry hub coalescing Psionic, OpenCode SDK, and /metrics streams to <=30 Hz IPC).
import { Option } from "effect"
import {
  PSIONIC_PROVIDER_ID,
  parseModelRef,
  type EngineActiveToolTelemetry,
  type EnginePipelineTelemetrySnapshot,
  type EngineSubagentTelemetrySummary,
  type OpenAgentsEngineEvent,
  type PsionicStreamTick,
  type PsionicTurnTelemetry
} from "../../../../../web/src/opencode/index.ts"
import type { OffloadDecision } from "../../../../../web/src/shared/hybrid-offload.ts"
import {
  createIdleInferenceTelemetryFrame,
  decodeTensorProbeSampleOption,
  truncateTokenPreview,
  type InferenceActiveChannel,
  type InferenceActiveToolTelemetry,
  type InferenceHardwareArchetype,
  type InferenceHardwareTelemetry,
  type InferenceHybridRoute,
  type InferencePhase,
  type InferenceSubagentTelemetry,
  type InferenceTelemetryFrame,
  type TensorProbeSample
} from "../../../../../web/src/shared/inference-telemetry.ts"
import type { LocalModelSnapshot } from "../../shared/ipc.ts"

export interface PsionicPrometheusItlBucket {
  readonly le: number
  readonly count: number
}

export interface PsionicPrometheusMetrics {
  readonly promptTokensTotal: number
  readonly generationTokensTotal: number
  readonly prefixCacheHitsTotal: number
  readonly prefixCacheQueriesTotal: number
  readonly requestSuccessTotal: number
  readonly specDraftTokensTotal: number
  readonly numRequestsRunning: number
  readonly numRequestsWaiting: number
  readonly itlCount: number
  readonly itlSumSeconds: number
  readonly itlAvgMs: number
  readonly itlP50Ms: number | null
  readonly itlBuckets: ReadonlyArray<PsionicPrometheusItlBucket>
  readonly engine: string | null
  readonly maxModelLen: number | null
}

const PROM_LINE_RE =
  /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{([^}]*)\})?\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|NaN|\+Inf|-Inf)$/

function parsePrometheusLabels(rawLabels: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!rawLabels) return out
  const labelRe = /([a-zA-Z_][a-zA-Z0-9_]*)="((?:\\.|[^"\\])*)"/g
  let m: RegExpExecArray | null
  while ((m = labelRe.exec(rawLabels)) !== null) {
    out[m[1]!] = m[2]!.replace(/\\"/g, "\"").replace(/\\\\/g, "\\")
  }
  return out
}

function estimateHistogramQuantileMs(
  buckets: ReadonlyArray<PsionicPrometheusItlBucket>,
  totalCount: number,
  quantile: number
): number | null {
  if (totalCount <= 0 || buckets.length === 0) return null
  const target = totalCount * quantile
  let prevBound = 0
  let prevCount = 0
  for (const bucket of buckets) {
    if (bucket.count >= target) {
      const spanCount = Math.max(1, bucket.count - prevCount)
      const frac = Math.max(0, Math.min(1, (target - prevCount) / spanCount))
      const sec = prevBound + frac * (bucket.le - prevBound)
      return Math.round(sec * 1000 * 100) / 100
    }
    prevBound = bucket.le
    prevCount = bucket.count
  }
  const last = buckets[buckets.length - 1]
  return last ? Math.round(last.le * 1000 * 100) / 100 : null
}

/**
 * Parses Prometheus text exposition output from `psionic-inkling-serve`'s `GET /metrics`
 * endpoint (`psionic/platform/inkling-serve.c`), supporting both the canonical `vllm:*`
 * metric names emitted today and `psionic_*` aliases.
 */
export function parsePsionicPrometheusMetrics(raw: string): PsionicPrometheusMetrics {
  let promptTokensTotal = 0
  let generationTokensTotal = 0
  let prefixCacheHitsTotal = 0
  let prefixCacheQueriesTotal = 0
  let requestSuccessTotal = 0
  let specDraftTokensTotal = 0
  let numRequestsRunning = 0
  let numRequestsWaiting = 0
  let itlCount = 0
  let itlSumSeconds = 0
  let engine: string | null = null
  let maxModelLen: number | null = null
  const finiteBuckets = new Map<number, number>()

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.length === 0 || line.startsWith("#")) continue
    const match = PROM_LINE_RE.exec(line)
    if (!match) continue
    const name = match[1]!
    const labelsStr = match[2]
    const num = Number(match[3]!)
    if (!Number.isFinite(num)) continue

    switch (name) {
      case "vllm:prompt_tokens_total":
      case "psionic_prompt_tokens_total":
        promptTokensTotal += num
        break
      case "vllm:generation_tokens_total":
      case "psionic_generation_tokens_total":
        generationTokensTotal += num
        break
      case "vllm:prefix_cache_hits_total":
      case "psionic_prefix_cache_hits_total":
        prefixCacheHitsTotal += num
        break
      case "vllm:prefix_cache_queries_total":
      case "psionic_prefix_cache_queries_total":
        prefixCacheQueriesTotal += num
        break
      case "vllm:request_success_total":
      case "psionic_request_success_total":
        requestSuccessTotal += num
        break
      case "vllm:spec_decode_num_draft_tokens_total":
      case "psionic_spec_draft_tokens_total":
      case "psionic_spec_decode_num_draft_tokens_total":
        specDraftTokensTotal += num
        break
      case "vllm:num_requests_running":
      case "psionic_num_requests_running":
        numRequestsRunning = Math.max(0, Math.round(num))
        break
      case "vllm:num_requests_waiting":
      case "psionic_num_requests_waiting":
        numRequestsWaiting = Math.max(0, Math.round(num))
        break
      case "vllm:inter_token_latency_seconds_count":
      case "psionic_inter_token_latency_seconds_count":
        itlCount += num
        break
      case "vllm:inter_token_latency_seconds_sum":
      case "psionic_inter_token_latency_seconds_sum":
        itlSumSeconds += num
        break
      case "vllm:inter_token_latency_seconds_bucket":
      case "psionic_inter_token_latency_seconds_bucket": {
        const labels = parsePrometheusLabels(labelsStr)
        const leRaw = labels["le"]
        if (leRaw && leRaw !== "+Inf") {
          const le = Number(leRaw)
          if (Number.isFinite(le) && le >= 0) {
            finiteBuckets.set(le, (finiteBuckets.get(le) ?? 0) + num)
          }
        }
        break
      }
      case "vllm:cache_config_info":
      case "psionic_cache_config_info": {
        const labels = parsePrometheusLabels(labelsStr)
        if (labels["engine"]) engine = labels["engine"]
        if (labels["max_model_len"]) {
          const parsedCtx = Number.parseInt(labels["max_model_len"], 10)
          if (Number.isFinite(parsedCtx) && parsedCtx > 0) {
            maxModelLen = parsedCtx
          }
        }
        break
      }
      default:
        break
    }
  }

  const itlBuckets: Array<PsionicPrometheusItlBucket> = [...finiteBuckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([le, count]) => ({ le, count }))

  const itlAvgMs =
    itlCount > 0 ? Math.round((itlSumSeconds / itlCount) * 1000 * 100) / 100 : 0
  const itlP50Ms = estimateHistogramQuantileMs(itlBuckets, itlCount, 0.5)

  return {
    promptTokensTotal,
    generationTokensTotal,
    prefixCacheHitsTotal,
    prefixCacheQueriesTotal,
    requestSuccessTotal,
    specDraftTokensTotal,
    numRequestsRunning,
    numRequestsWaiting,
    itlCount,
    itlSumSeconds,
    itlAvgMs,
    itlP50Ms,
    itlBuckets,
    engine,
    maxModelLen
  }
}

export interface TensorProbeMemoryBudget {
  readonly deviceRamMb?: number | undefined
  readonly osReserveMb?: number | undefined
  readonly weightsMb: number
  readonly kvCacheMb: number
  readonly scratchMb: number
  readonly totalMb: number
  readonly allocatedMb?: number | undefined
  readonly headroomMb: number
  readonly maxContextLen?: number | undefined
  readonly fullSlots?: number | undefined
  readonly swaSlots?: number | undefined
  readonly engine?: string | undefined
  readonly modelId?: string | undefined
}

export interface TensorProbePrefillUpdate {
  readonly reqSeq?: number | undefined
  readonly chunkStart?: number | undefined
  readonly chunkLen?: number | undefined
  readonly prefillBatch?: number | undefined
  readonly cachedTokens: number
  readonly elapsedUs?: number | undefined
  readonly prefillMs: number
}

export interface TensorProbeSampleMeta {
  readonly activeChannel?: InferenceActiveChannel | undefined
  readonly totalKernelUs?: number | undefined
  readonly reqSeq?: number | undefined
  readonly seq?: number | undefined
  readonly tsMs?: number | undefined
}

export interface TensorProbeSourceHandle {
  readonly stop: () => void
}

export type TensorProbeSourceFactory = (opts: {
  readonly baseUrl: string
  readonly onSample: (sample: TensorProbeSample, meta?: TensorProbeSampleMeta) => void
  readonly onMemoryBudget?: ((budget: TensorProbeMemoryBudget) => void) | undefined
  readonly onPrefill?: ((prefill: TensorProbePrefillUpdate) => void) | undefined
  readonly onError?: ((err: unknown) => void) | undefined
}) => TensorProbeSourceHandle | Promise<TensorProbeSourceHandle>

export interface InferenceTelemetrySubscription {
  readonly subscribed: boolean
  readonly wantTensorProbe: boolean
}

export interface InferenceTelemetryHubOptions {
  readonly emitFrame: (frame: InferenceTelemetryFrame) => void
  readonly getLocalModelSnapshot?: (() => LocalModelSnapshot | null) | undefined
  readonly getSelectedModel?: (() => string) | undefined
  readonly getConversationId?: (() => string | null) | undefined
  readonly getPipelineTelemetry?: (() => EnginePipelineTelemetrySnapshot | null) | undefined
  readonly fetchFn?: typeof fetch | undefined
  /** Minimum interval between pushed IPC frames in ms (default: 34 ms -> strictly <= 30 Hz). */
  readonly minPushIntervalMs?: number | undefined
  /** Polling interval for `GET /metrics` while subscribed in ms (default: 500 ms -> 2 Hz). */
  readonly metricsPollIntervalMs?: number | undefined
  /** Timeout for each `/metrics` HTTP poll in ms (default: 400 ms). */
  readonly metricsPollTimeoutMs?: number | undefined
  /** Bounded ring buffer capacity for replay/diagnostics (default: 600 frames). */
  readonly ringCapacity?: number | undefined
  /** Optional clock in ms (defaults to `Date.now`). */
  readonly nowMs?: (() => number) | undefined
  /** Optional Phase 3 tensor probe sideband source factory. */
  readonly tensorProbeSourceFactory?: TensorProbeSourceFactory | undefined
}

const DEFAULT_MIN_PUSH_INTERVAL_MS = 34 // <= 30 Hz (29.4 Hz max)
const DEFAULT_METRICS_POLL_INTERVAL_MS = 500 // 2 Hz
const DEFAULT_METRICS_POLL_TIMEOUT_MS = 400
const DEFAULT_RING_CAPACITY = 600
const CLOUD_SLIDING_WINDOW_MS = 500

function resolveLoopbackBaseUrl(raw: string | null | undefined): string | null {
  if (!raw) return null
  const trimmed = raw.trim().replace(/\/+$/, "")
  if (trimmed.length === 0) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== "http:") return null
    const host = parsed.hostname.toLowerCase()
    if (host !== "127.0.0.1" && host !== "localhost") return null
    return `${parsed.protocol}//${parsed.host}`
  } catch {
    return null
  }
}

function estimateLocalHardwareTelemetry(snap: LocalModelSnapshot | null): InferenceHardwareTelemetry {
  if (!snap) {
    return {
      archetype: "unified",
      deviceName: "Local GPU",
      backend: "psionic-metal",
      weightsMb: 0,
      kvCacheMb: 0,
      scratchMb: 0,
      totalMb: 0,
      headroomMb: 0
    }
  }

  const hw = snap.hardware
  const archetype: InferenceHardwareArchetype =
    hw.backend === "metal" || hw.unifiedMemory
      ? "unified"
      : hw.backend === "cuda"
        ? "gpu"
        : "cpu"
  const backend =
    snap.server.engine ||
    (hw.backend === "metal"
      ? "psionic-metal"
      : hw.backend === "cuda"
        ? "psionic-cuda"
        : "none")
  const deviceName =
    hw.deviceName ||
    (hw.backend === "metal"
      ? "Apple Silicon"
      : hw.backend === "cuda"
        ? "NVIDIA CUDA GPU"
        : "Host CPU")

  const totalMb =
    hw.backend === "cuda" && hw.gpuVramTotalGB > 0
      ? Math.round(hw.gpuVramTotalGB * 1024)
      : Math.round(hw.systemRamGB * 1024)

  const activeVariant =
    snap.variants.find((v) => v.id === snap.activeVariantId) ?? snap.variants[0] ?? null
  const serverRunning = snap.server.state === "ready" || snap.server.state === "starting"

  let weightBytes = 0
  if (activeVariant && (serverRunning || activeVariant.installed)) {
    weightBytes += activeVariant.expectedBytes
    if (activeVariant.baseVariantId) {
      const base = snap.variants.find((v) => v.id === activeVariant.baseVariantId)
      if (base) weightBytes += base.expectedBytes
    }
  }
  if (snap.dspark.active || (serverRunning && snap.dspark.enabled && snap.dspark.installed)) {
    weightBytes += snap.dspark.expectedBytes
  }
  const weightsMb = Math.round(weightBytes / (1024 * 1024))

  const ctx = Math.max(0, snap.server.ctx ?? snap.effectiveContextTokens)
  // Inkling 2 Mini 5:1 SWA-1024 / Global GQA KV cache footprint estimate when server is live.
  const kvCacheMb = serverRunning && ctx > 0 ? Math.max(64, Math.round(ctx * 0.032)) : 0
  const scratchMb = serverRunning ? 256 : 0
  const headroomMb = Math.max(0, totalMb - weightsMb - kvCacheMb - scratchMb)

  return {
    archetype,
    deviceName,
    backend,
    weightsMb,
    kvCacheMb,
    scratchMb,
    totalMb,
    headroomMb
  }
}

const CLOUD_HARDWARE_TELEMETRY: InferenceHardwareTelemetry = {
  archetype: "cloud",
  deviceName: "OpenAgents Cloud",
  backend: "cloud",
  weightsMb: 0,
  kvCacheMb: 0,
  scratchMb: 0,
  totalMb: 0,
  headroomMb: 0
}

/**
 * Main-process inference telemetry coordinator for OpenAgents Desktop's 3D Inference HUD.
 *
 * Guarantees:
 * - Zero overhead when unsubscribed: 0 IPC frames, 0 `/metrics` polls, 0 active timers.
 * - Coalesced <= 30 Hz IPC frame pushes when subscribed.
 * - 2 Hz loopback `/metrics` polling when subscribed and local Psionic server is ready.
 * - Clean Phase 3 tensor-probe hook (`attachTensorProbeSource` / `ingestTensorProbe`) that
 *   flips `provenance` to `"live_tensor_probe"` only on real probe samples and never fabricates.
 * - Bounded ring buffer (default 600 frames) for replay/diagnostics.
 */
export class InferenceTelemetryHub {
  private readonly emitFrameFn: (frame: InferenceTelemetryFrame) => void
  private readonly getLocalModelSnapshot: (() => LocalModelSnapshot | null) | undefined
  private readonly getSelectedModel: (() => string) | undefined
  private readonly getConversationId: (() => string | null) | undefined
  private readonly getPipelineTelemetry: (() => EnginePipelineTelemetrySnapshot | null) | undefined
  private readonly fetchFn: typeof fetch
  private readonly minPushIntervalMs: number
  private readonly metricsPollIntervalMs: number
  private readonly metricsPollTimeoutMs: number
  private readonly ringCapacity: number
  private readonly nowMs: () => number

  private subscribed = false
  private wantTensorProbe = false
  private disposed = false

  private seq = 0
  private lastEmittedAtMs = -1
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private metricsTimer: ReturnType<typeof setInterval> | null = null
  private metricsPollInFlight = false
  private metricsAbort: AbortController | null = null

  private tensorProbeFactory: TensorProbeSourceFactory | null = null
  private activeTensorProbeHandle: TensorProbeSourceHandle | null = null
  private activeTensorProbeBaseUrl: string | null = null
  private tensorProbeConnectGen = 0

  private readonly ring: Array<InferenceTelemetryFrame> = []
  private latestMetrics: PsionicPrometheusMetrics | null = null
  private prevMetricsPoll: PsionicPrometheusMetrics | null = null

  // Coalesced live telemetry state (cheap scalar updates even while unsubscribed).
  private selectedModel = "google/gemini-4-neon"
  private conversationId: string | null = null
  private localSnapshot: LocalModelSnapshot | null = null
  private phase: InferencePhase = "idle"
  private activeChannel: InferenceActiveChannel = "none"

  private promptTokens = 0
  private cachedTokens = 0
  private cacheHitRate = 0
  private completionTokens = 0
  private reasoningTokens = 0
  private instantTokPerSec = 0
  private turnAvgTokPerSec = 0
  private lastItlMs = 0
  private prefillMs = 0
  private costUsd = 0
  private lastTokenPreview = ""
  private dsparkActiveOverride: boolean | null = null
  private lastPsionicTickAtMs = 0

  private harnessObsMaskTriggered = false
  private harnessCtxFraction = 0
  private activeTools: ReadonlyArray<InferenceActiveToolTelemetry> = []
  private subagents: ReadonlyArray<InferenceSubagentTelemetry> = []

  private localOffloadCount = 0
  private cloudFallbackCount = 0
  private lastOffloadRoute: InferenceHybridRoute = "none"

  private gpuStepMs = 0
  private sseParseMs = 0
  private sdkDispatchMs = 0
  private ipcHopMs = 0

  private latestTensorProbe: TensorProbeSample | null = null
  private liveMemoryBudget: TensorProbeMemoryBudget | null = null
  private lastPrefillReqSeq: number | null = null
  private lastPrefillChunkStart = -1
  private readonly cloudTokenWindow: Array<{ readonly tsMs: number; readonly tokens: number }> = []
  private lastCloudDeltaAtMs: number | null = null

  constructor(options: InferenceTelemetryHubOptions) {
    this.emitFrameFn = options.emitFrame
    this.getLocalModelSnapshot = options.getLocalModelSnapshot
    this.getSelectedModel = options.getSelectedModel
    this.getConversationId = options.getConversationId
    this.getPipelineTelemetry = options.getPipelineTelemetry
    this.fetchFn = options.fetchFn ?? fetch
    this.minPushIntervalMs = Math.max(1, Math.round(options.minPushIntervalMs ?? DEFAULT_MIN_PUSH_INTERVAL_MS))
    this.metricsPollIntervalMs = Math.max(
      50,
      Math.round(options.metricsPollIntervalMs ?? DEFAULT_METRICS_POLL_INTERVAL_MS)
    )
    this.metricsPollTimeoutMs = Math.max(
      50,
      Math.round(options.metricsPollTimeoutMs ?? DEFAULT_METRICS_POLL_TIMEOUT_MS)
    )
    this.ringCapacity = Math.max(1, Math.round(options.ringCapacity ?? DEFAULT_RING_CAPACITY))
    this.nowMs = options.nowMs ?? (() => Date.now())
    this.tensorProbeFactory = options.tensorProbeSourceFactory ?? null
  }

  isSubscribed(): boolean {
    return this.subscribed
  }

  getSubscriptionState(): InferenceTelemetrySubscription {
    return {
      subscribed: this.subscribed,
      wantTensorProbe: this.wantTensorProbe
    }
  }

  hasActiveTimers(): boolean {
    return this.flushTimer !== null || this.metricsTimer !== null
  }

  hasActiveTensorProbe(): boolean {
    return this.activeTensorProbeHandle !== null
  }

  getLiveMemoryBudget(): TensorProbeMemoryBudget | null {
    return this.liveMemoryBudget
  }

  getMetricsSnapshot(): PsionicPrometheusMetrics | null {
    return this.latestMetrics
  }

  getRecentFrames(): ReadonlyArray<InferenceTelemetryFrame> {
    return [...this.ring]
  }

  getReplaySnapshot(): ReadonlyArray<InferenceTelemetryFrame> {
    return this.getRecentFrames()
  }

  getLatestFrame(): InferenceTelemetryFrame | null {
    return this.ring.length > 0 ? this.ring[this.ring.length - 1]! : null
  }

  /**
   * Registers (or clears) a Phase 3 tensor probe sideband source factory
   * (e.g., loopback `GET /v1/telemetry/stream` subscriber).
   */
  attachTensorProbeSource(factory: TensorProbeSourceFactory | null): void {
    this.tensorProbeFactory = factory
    if (this.disposed) return
    if (!factory) {
      this.detachTensorProbeSource()
      this.latestTensorProbe = null
      this.liveMemoryBudget = null
      this.scheduleEmit()
      return
    }
    this.reconcileTensorProbeSource()
  }

  /**
   * Ingests a real `InkMemoryBudget` snapshot from `/v1/telemetry/stream`'s initial `header` frame
   * so `frame.hardware.{weightsMb,kvCacheMb,scratchMb,totalMb,headroomMb}` reflects exact GPU allocations.
   */
  ingestMemoryBudget(budget: TensorProbeMemoryBudget): boolean {
    if (this.disposed) return false
    const weightsMb =
      typeof budget.weightsMb === "number" && Number.isFinite(budget.weightsMb) && budget.weightsMb >= 0
        ? Math.round(budget.weightsMb)
        : 0
    const kvCacheMb =
      typeof budget.kvCacheMb === "number" && Number.isFinite(budget.kvCacheMb) && budget.kvCacheMb >= 0
        ? Math.round(budget.kvCacheMb)
        : 0
    const scratchMb =
      typeof budget.scratchMb === "number" && Number.isFinite(budget.scratchMb) && budget.scratchMb >= 0
        ? Math.round(budget.scratchMb)
        : 0
    const totalMb =
      typeof budget.totalMb === "number" && Number.isFinite(budget.totalMb) && budget.totalMb >= 0
        ? Math.round(budget.totalMb)
        : 0
    const headroomMb =
      typeof budget.headroomMb === "number" && Number.isFinite(budget.headroomMb) && budget.headroomMb >= 0
        ? Math.round(budget.headroomMb)
        : 0
    if (weightsMb === 0 && kvCacheMb === 0 && scratchMb === 0 && totalMb === 0 && headroomMb === 0) {
      return false
    }
    const maxContextLen =
      typeof budget.maxContextLen === "number" &&
      Number.isFinite(budget.maxContextLen) &&
      budget.maxContextLen > 0
        ? Math.round(budget.maxContextLen)
        : undefined
    const engine =
      typeof budget.engine === "string" && budget.engine.trim().length > 0
        ? budget.engine.trim()
        : undefined
    const modelId =
      typeof budget.modelId === "string" && budget.modelId.trim().length > 0
        ? budget.modelId.trim()
        : undefined
    this.liveMemoryBudget = {
      ...budget,
      weightsMb,
      kvCacheMb,
      scratchMb,
      totalMb,
      headroomMb,
      ...(maxContextLen !== undefined ? { maxContextLen } : {}),
      ...(engine !== undefined ? { engine } : {}),
      ...(modelId !== undefined ? { modelId } : {})
    }
    this.scheduleEmit()
    return true
  }

  /**
   * Ingests a real prefill chunk event from `/v1/telemetry/stream` (`kind: "prefill"`),
   * updating `prefillMs`, `cachedTokens`, and prompt/cache-hit telemetry.
   */
  ingestPrefillTelemetry(prefill: TensorProbePrefillUpdate): boolean {
    if (this.disposed) return false
    const prefillMs =
      typeof prefill.prefillMs === "number" && Number.isFinite(prefill.prefillMs) && prefill.prefillMs >= 0
        ? Math.round(prefill.prefillMs * 100) / 100
        : null
    const cachedTokens =
      typeof prefill.cachedTokens === "number" &&
      Number.isFinite(prefill.cachedTokens) &&
      prefill.cachedTokens >= 0
        ? Math.round(prefill.cachedTokens)
        : null
    if (prefillMs === null || cachedTokens === null) return false

    const reqSeq =
      typeof prefill.reqSeq === "number" && Number.isFinite(prefill.reqSeq) && prefill.reqSeq > 0
        ? Math.trunc(prefill.reqSeq)
        : null
    const chunkStart =
      typeof prefill.chunkStart === "number" &&
      Number.isFinite(prefill.chunkStart) &&
      prefill.chunkStart >= 0
        ? Math.trunc(prefill.chunkStart)
        : -1
    const chunkLen =
      typeof prefill.chunkLen === "number" &&
      Number.isFinite(prefill.chunkLen) &&
      prefill.chunkLen >= 0
        ? Math.trunc(prefill.chunkLen)
        : 0

    const isSameRequestNextChunk =
      reqSeq !== null &&
      this.lastPrefillReqSeq === reqSeq &&
      chunkStart > this.lastPrefillChunkStart

    if (isSameRequestNextChunk) {
      this.prefillMs = Math.round((this.prefillMs + prefillMs) * 100) / 100
    } else {
      this.prefillMs = prefillMs
    }
    this.lastPrefillReqSeq = reqSeq
    this.lastPrefillChunkStart = chunkStart

    this.cachedTokens = cachedTokens
    if (chunkStart >= 0) {
      const seenPrompt = Math.max(chunkStart + chunkLen, cachedTokens)
      if (seenPrompt > 0) {
        this.promptTokens = isSameRequestNextChunk
          ? Math.max(this.promptTokens, seenPrompt)
          : seenPrompt
        this.cacheHitRate =
          Math.round(Math.max(0, Math.min(1, this.cachedTokens / this.promptTokens)) * 10_000) /
          10_000
      }
    } else if (this.promptTokens > 0) {
      this.cacheHitRate =
        Math.round(Math.max(0, Math.min(1, this.cachedTokens / this.promptTokens)) * 10_000) /
        10_000
    }

    if ((this.phase === "idle" || this.phase === "booting") && chunkLen > 0) {
      this.phase = "prefill"
    }
    this.scheduleEmit()
    return true
  }

  /**
   * Ingests a real `TensorProbeSample` from Phase 3's `/v1/telemetry/stream` sideband.
   * Validates via Effect Schema before flipping `provenance` to `"live_tensor_probe"`.
   */
  ingestTensorProbe(
    rawSample: TensorProbeSample | unknown,
    meta?: TensorProbeSampleMeta
  ): boolean {
    if (this.disposed) return false
    const decoded = decodeTensorProbeSampleOption(rawSample)
    if (Option.isNone(decoded)) return false
    const sample = decoded.value
    this.latestTensorProbe = sample
    const totalKernelUs =
      sample.kernelUs.embedUs +
      sample.kernelUs.attnUs +
      sample.kernelUs.moeRouterUs +
      sample.kernelUs.moeFfnUs +
      sample.kernelUs.lmHeadUs +
      sample.kernelUs.dsparkUs
    if (totalKernelUs > 0) {
      this.gpuStepMs = Math.round((totalKernelUs / 1000) * 100) / 100
    } else if (
      meta?.totalKernelUs !== undefined &&
      Number.isFinite(meta.totalKernelUs) &&
      meta.totalKernelUs > 0
    ) {
      this.gpuStepMs = Math.round((meta.totalKernelUs / 1000) * 100) / 100
    }
    if (sample.tokenPiece.length > 0) {
      this.lastTokenPreview = truncateTokenPreview(sample.tokenPiece)
    }
    if (
      meta?.activeChannel &&
      meta.activeChannel !== "none" &&
      (this.activeChannel === "none" || this.nowMs() - this.lastPsionicTickAtMs > 250)
    ) {
      this.activeChannel = meta.activeChannel
    }
    if (sample.dsparkStep !== null && this.dsparkActiveOverride === null) {
      this.dsparkActiveOverride = true
    }
    this.scheduleEmit()
    return true
  }

  setSubscribed(input: {
    readonly subscribed: boolean
    readonly wantTensorProbe?: boolean | undefined
  }): InferenceTelemetrySubscription {
    if (this.disposed) {
      return { subscribed: false, wantTensorProbe: false }
    }

    const nextSubscribed = input.subscribed === true
    const nextWantProbe = nextSubscribed && input.wantTensorProbe === true

    if (!nextSubscribed) {
      this.subscribed = false
      this.wantTensorProbe = false
      this.stopAllTimersAndProbes()
      this.latestTensorProbe = null
      this.liveMemoryBudget = null
      return this.getSubscriptionState()
    }

    const wasSubscribed = this.subscribed
    this.subscribed = true
    this.wantTensorProbe = nextWantProbe

    if (!nextWantProbe) {
      this.detachTensorProbeSource()
      this.latestTensorProbe = null
    }

    // Hydrate latest external snapshots before emitting the immediate subscribe frame.
    this.hydrateFromGetters()
    this.reconcileMetricsPolling()
    this.reconcileTensorProbeSource()

    if (!wasSubscribed) {
      this.emitImmediate()
    } else {
      this.scheduleEmit()
    }

    return this.getSubscriptionState()
  }

  setSelectedModel(modelId: string): void {
    const clean = modelId.trim()
    if (!clean || clean === this.selectedModel) return
    this.selectedModel = clean
    const ref = parseModelRef(clean)
    if (ref.providerID !== PSIONIC_PROVIDER_ID) {
      this.latestTensorProbe = null
    }
    this.reconcileTensorProbeSource()
    this.scheduleEmit()
  }

  setConversationId(conversationId: string | null): void {
    const clean = conversationId && conversationId.trim().length > 0 ? conversationId.trim() : null
    if (clean === this.conversationId) return
    this.conversationId = clean
    this.scheduleEmit()
  }

  ingestLocalModelSnapshot(snapshot: LocalModelSnapshot): void {
    this.localSnapshot = snapshot
    if (snapshot.telemetry) {
      this.promptTokens = Math.max(this.promptTokens, snapshot.telemetry.promptTokens)
      this.cachedTokens = snapshot.telemetry.cachedTokens
      this.cacheHitRate = snapshot.telemetry.cacheHitRate
      this.completionTokens = Math.max(this.completionTokens, snapshot.telemetry.completionTokens)
      this.reasoningTokens = Math.max(this.reasoningTokens, snapshot.telemetry.reasoningTokens)
      this.prefillMs = snapshot.telemetry.prefillMs
      this.turnAvgTokPerSec = snapshot.telemetry.decodeTokPerSec
      this.dsparkActiveOverride = snapshot.telemetry.dsparkActive
    }
    const ref = parseModelRef(this.selectedModel)
    if (ref.providerID === PSIONIC_PROVIDER_ID) {
      if (snapshot.server.state === "starting" && this.phase === "idle") {
        this.phase = "booting"
      } else if (snapshot.server.state === "ready" && this.phase === "booting") {
        this.phase = "idle"
      } else if (snapshot.server.state === "failed" && this.phase === "booting") {
        this.phase = "error"
      }
    }
    if (snapshot.server.state !== "ready") {
      this.latestTensorProbe = null
      this.liveMemoryBudget = null
    }
    if (this.subscribed) {
      this.reconcileMetricsPolling()
      this.reconcileTensorProbeSource()
      this.scheduleEmit()
    }
  }

  ingestStreamTick(tick: PsionicStreamTick): void {
    const now = this.nowMs()
    this.lastPsionicTickAtMs = now
    this.phase = tick.phase
    this.activeChannel = tick.activeChannel
    this.instantTokPerSec = tick.instantTokPerSec
    this.lastItlMs = tick.lastItlMs
    this.completionTokens = tick.completionTokensSoFar
    this.reasoningTokens = tick.reasoningTokensSoFar
    if (tick.prefillMs > 0) {
      this.prefillMs = tick.prefillMs
    }
    this.lastTokenPreview = truncateTokenPreview(tick.lastTokenPreview)
    this.dsparkActiveOverride = tick.dsparkActive
    this.costUsd = 0
    if (tick.lastItlMs > 0 && this.latestTensorProbe === null) {
      this.gpuStepMs = tick.lastItlMs
    }
    this.sseParseMs = Math.max(0, Math.min(500, now - tick.atMs))
    if (tick.phase === "idle") {
      this.latestTensorProbe = null
    }
    this.scheduleEmit()
  }

  ingestTurnTelemetry(telemetry: PsionicTurnTelemetry): void {
    this.promptTokens = telemetry.promptTokens
    this.cachedTokens = telemetry.cachedTokens
    this.cacheHitRate = telemetry.cacheHitRate
    this.completionTokens = telemetry.completionTokens
    this.reasoningTokens = telemetry.reasoningTokens
    this.prefillMs = telemetry.prefillMs
    this.turnAvgTokPerSec = telemetry.decodeTokPerSec
    this.dsparkActiveOverride = telemetry.dsparkActive
    this.costUsd = 0
    this.scheduleEmit()
  }

  ingestPipelineTelemetry(snapshot: EnginePipelineTelemetrySnapshot): void {
    if (snapshot.conversationId !== null) {
      this.conversationId = snapshot.conversationId
    }
    this.harnessObsMaskTriggered = snapshot.harnessObsMaskTriggered
    this.harnessCtxFraction = Math.max(0, Math.min(1, snapshot.harnessCtxFraction))
    this.activeTools = snapshot.activeTools.map((t: EngineActiveToolTelemetry) => ({
      id: t.id,
      name: t.name,
      state: t.state,
      elapsedMs: Math.max(0, Math.round(t.elapsedMs))
    }))
    this.subagents = snapshot.subagents.map((s: EngineSubagentTelemetrySummary) => ({
      id: s.id,
      label: s.label,
      status: s.status,
      toolCount: Math.max(0, Math.round(s.toolCount))
    }))
    this.sdkDispatchMs = Math.max(0, Math.min(500, this.nowMs() - snapshot.atMs))
    this.scheduleEmit()
  }

  ingestEngineEvent(event: OpenAgentsEngineEvent): void {
    const now = this.nowMs()
    const maybeConv = "conversationId" in event ? event.conversationId : undefined
    if (typeof maybeConv === "string" && maybeConv.trim().length > 0) {
      this.conversationId = maybeConv.trim()
    }

    const isLocal = this.resolveProviderAndModel().providerId === PSIONIC_PROVIDER_ID
    const hasFreshPsionicTick = isLocal && now - this.lastPsionicTickAtMs < 250

    switch (event.kind) {
      case "turn_started": {
        this.phase = "prefill"
        this.activeChannel = "none"
        this.instantTokPerSec = 0
        this.lastTokenPreview = ""
        this.latestTensorProbe = null
        this.cloudTokenWindow.length = 0
        this.lastCloudDeltaAtMs = null
        break
      }

      case "thought": {
        this.phase = "reasoning"
        this.activeChannel = "thinking"
        if (!hasFreshPsionicTick) {
          this.lastTokenPreview = truncateTokenPreview(event.text)
          this.recordEngineTextDelta(event.text, true, now)
        }
        break
      }

      case "ask": {
        this.phase = "tool_exec"
        this.activeChannel = "tool_text"
        break
      }

      case "command":
      case "view": {
        const stillRunningTool = this.activeTools.some((t) => t.state === "running")
        this.phase = stillRunningTool ? "tool_exec" : "prefill"
        this.activeChannel = stillRunningTool ? "tool_text" : "none"
        break
      }

      case "reply": {
        this.phase = "streaming"
        this.activeChannel = "text"
        if (!hasFreshPsionicTick) {
          this.lastTokenPreview = truncateTokenPreview(event.text)
          this.recordEngineTextDelta(event.text, false, now)
        }
        break
      }

      case "usage": {
        if (event.model.trim().length > 0) {
          this.selectedModel = event.model.trim()
        }
        const usageIsLocal = parseModelRef(this.selectedModel).providerID === PSIONIC_PROVIDER_ID
        this.promptTokens = Math.max(0, Math.round(event.inputTokens))
        this.cachedTokens = Math.max(0, Math.round(event.cacheReadTokens))
        if (this.promptTokens > 0) {
          this.cacheHitRate =
            Math.round(Math.max(0, Math.min(1, this.cachedTokens / this.promptTokens)) * 10_000) /
            10_000
        }
        this.completionTokens = Math.max(0, Math.round(event.outputTokens))
        this.reasoningTokens = Math.max(0, Math.round(event.reasoningTokens))
        this.costUsd = usageIsLocal ? 0 : Math.max(0, event.costUsd)
        break
      }

      case "subagent_spawned": {
        const mappedStatus = event.status === "stopped" ? "failed" : event.status
        this.upsertSubagentSummary({
          id: event.id,
          label: event.description || event.agent || event.id,
          status: mappedStatus,
          toolCount: 0
        })
        break
      }

      case "subagent_update": {
        const sub = event.subagent
        this.upsertSubagentSummary({
          id: sub.id,
          label: sub.title || sub.description || sub.agent || sub.id,
          status: sub.status === "stopped" ? "failed" : sub.status,
          toolCount: sub.toolCount
        })
        break
      }

      case "subagents_sync": {
        this.subagents = event.subagents.map((sub) => ({
          id: sub.id,
          label: sub.title || sub.description || sub.agent || sub.id,
          status: sub.status === "stopped" ? "failed" : sub.status,
          toolCount: sub.toolCount
        }))
        break
      }

      case "ended": {
        this.phase =
          event.ending === "interrupted"
            ? "aborted"
            : event.ending === "error" || event.ending === "auth_required"
              ? "error"
              : "idle"
        this.activeChannel = "none"
        this.instantTokPerSec = 0
        this.latestTensorProbe = null
        this.cloudTokenWindow.length = 0
        this.lastCloudDeltaAtMs = null
        break
      }

      default:
        return
    }

    this.scheduleEmit()
  }

  recordOffloadDecision(decision: OffloadDecision): void {
    if (decision.routedTo === "local_open_weight" || decision.routedTo === "pylon_gpu") {
      this.localOffloadCount += 1
      this.lastOffloadRoute = "local"
    } else {
      if (decision.fallbackUsed) {
        this.cloudFallbackCount += 1
      }
      this.lastOffloadRoute = "cloud"
    }
    this.scheduleEmit()
  }

  recordOffloadCounts(input: {
    readonly localOffloadCount: number
    readonly cloudFallbackCount: number
    readonly lastRoute: InferenceHybridRoute
  }): void {
    this.localOffloadCount = Math.max(0, Math.round(input.localOffloadCount))
    this.cloudFallbackCount = Math.max(0, Math.round(input.cloudFallbackCount))
    this.lastOffloadRoute = input.lastRoute
    this.scheduleEmit()
  }

  /**
   * Builds the current `InferenceTelemetryFrame` snapshot without emitting it over IPC.
   */
  buildCurrentFrame(overrideSeq?: number): InferenceTelemetryFrame {
    const now = this.nowMs()
    const { providerId, modelId } = this.resolveProviderAndModel()
    const isLocal = providerId === PSIONIC_PROVIDER_ID
    const snap = this.localSnapshot

    const estimatedHw = isLocal ? estimateLocalHardwareTelemetry(snap) : CLOUD_HARDWARE_TELEMETRY
    const hardware: InferenceHardwareTelemetry =
      isLocal && this.liveMemoryBudget !== null
        ? {
            ...estimatedHw,
            ...(this.liveMemoryBudget.engine ? { backend: this.liveMemoryBudget.engine } : {}),
            weightsMb: this.liveMemoryBudget.weightsMb,
            kvCacheMb: this.liveMemoryBudget.kvCacheMb,
            scratchMb: this.liveMemoryBudget.scratchMb,
            totalMb:
              this.liveMemoryBudget.totalMb > 0
                ? this.liveMemoryBudget.totalMb
                : estimatedHw.totalMb,
            headroomMb: this.liveMemoryBudget.headroomMb
          }
        : estimatedHw

    const ctxLimit = isLocal
      ? Math.max(
          1024,
          snap?.server.ctx ??
            snap?.effectiveContextTokens ??
            this.latestMetrics?.maxModelLen ??
            this.liveMemoryBudget?.maxContextLen ??
            32_768
        )
      : 1_000_000

    const dsparkEnabled = isLocal ? (snap?.dspark.enabled ?? false) : false
    const dsparkActive = isLocal
      ? (this.dsparkActiveOverride ?? snap?.dspark.active ?? snap?.server.dsparkActive ?? false)
      : false

    const tensorProbe = isLocal && this.wantTensorProbe ? this.latestTensorProbe : null
    const provenance =
      tensorProbe !== null ? "live_tensor_probe" : "live_runtime_telemetry"

    return createIdleInferenceTelemetryFrame({
      seq: overrideSeq ?? this.seq,
      tsMs: now,
      conversationId: this.conversationId,
      providerId,
      modelId,
      provenance,
      phase: this.phase,
      hardware,
      runtime: {
        promptTokens: this.promptTokens,
        cachedTokens: this.cachedTokens,
        cacheHitRate: this.cacheHitRate,
        completionTokens: this.completionTokens,
        reasoningTokens: this.reasoningTokens,
        ctxLimit,
        instantTokPerSec: this.instantTokPerSec,
        turnAvgTokPerSec: this.turnAvgTokPerSec,
        lastItlMs: this.lastItlMs,
        prefillMs: this.prefillMs,
        dsparkEnabled,
        dsparkActive,
        costUsd: isLocal ? 0 : this.costUsd,
        activeChannel: this.activeChannel,
        lastTokenPreview: this.lastTokenPreview
      },
      pipeline: {
        harnessObsMaskTriggered: this.harnessObsMaskTriggered,
        harnessCtxFraction: this.harnessCtxFraction,
        activeTools: this.activeTools,
        subagents: this.subagents,
        hybridOffload: {
          localOffloadCount: this.localOffloadCount,
          cloudFallbackCount: this.cloudFallbackCount,
          lastRoute: this.lastOffloadRoute
        },
        stageLatencyMs: {
          gpuStepMs: this.gpuStepMs,
          sseParseMs: this.sseParseMs,
          sdkDispatchMs: this.sdkDispatchMs,
          ipcHopMs: this.ipcHopMs
        }
      },
      tensorProbe
    })
  }

  dispose(): void {
    this.disposed = true
    this.subscribed = false
    this.wantTensorProbe = false
    this.stopAllTimersAndProbes()
    this.latestTensorProbe = null
    this.liveMemoryBudget = null
  }

  private resolveProviderAndModel(): { readonly providerId: string; readonly modelId: string } {
    const raw = this.selectedModel.trim() || "google/gemini-4-neon"
    const ref = parseModelRef(raw)
    if (ref.providerID === PSIONIC_PROVIDER_ID) {
      return {
        providerId: PSIONIC_PROVIDER_ID,
        modelId: this.localSnapshot?.server.modelId || this.localSnapshot?.activeVariantId || ref.id
      }
    }
    return {
      providerId: String(ref.providerID),
      modelId: raw
    }
  }

  private hydrateFromGetters(): void {
    const model = this.getSelectedModel?.()
    if (typeof model === "string" && model.trim().length > 0) {
      this.selectedModel = model.trim()
    }
    const conv = this.getConversationId?.()
    if (conv !== undefined) {
      this.conversationId = conv && conv.trim().length > 0 ? conv.trim() : null
    }
    const snap = this.getLocalModelSnapshot?.()
    if (snap) {
      this.localSnapshot = snap
      if (snap.telemetry && this.turnAvgTokPerSec === 0) {
        this.promptTokens = Math.max(this.promptTokens, snap.telemetry.promptTokens)
        this.cachedTokens = snap.telemetry.cachedTokens
        this.cacheHitRate = snap.telemetry.cacheHitRate
        this.completionTokens = Math.max(this.completionTokens, snap.telemetry.completionTokens)
        this.reasoningTokens = Math.max(this.reasoningTokens, snap.telemetry.reasoningTokens)
        this.prefillMs = snap.telemetry.prefillMs
        this.turnAvgTokPerSec = snap.telemetry.decodeTokPerSec
      }
    }
    const pipe = this.getPipelineTelemetry?.()
    if (pipe) {
      this.harnessObsMaskTriggered = pipe.harnessObsMaskTriggered
      this.harnessCtxFraction = Math.max(0, Math.min(1, pipe.harnessCtxFraction))
      this.activeTools = pipe.activeTools
      this.subagents = pipe.subagents
    }
  }

  private upsertSubagentSummary(entry: InferenceSubagentTelemetry): void {
    const idx = this.subagents.findIndex((s) => s.id === entry.id)
    if (idx >= 0) {
      const next = [...this.subagents]
      next[idx] = entry
      this.subagents = next
    } else {
      this.subagents = [...this.subagents, entry]
    }
  }

  private recordEngineTextDelta(text: string, isReasoning: boolean, now: number): void {
    const estTokens = Math.max(1, Math.round(text.length / 4))
    if (this.lastCloudDeltaAtMs !== null) {
      this.lastItlMs = Math.max(0, Math.round((now - this.lastCloudDeltaAtMs) * 100) / 100)
    }
    this.lastCloudDeltaAtMs = now
    this.completionTokens += estTokens
    if (isReasoning) this.reasoningTokens += estTokens
    this.cloudTokenWindow.push({ tsMs: now, tokens: estTokens })
    while (
      this.cloudTokenWindow.length > 0 &&
      now - this.cloudTokenWindow[0]!.tsMs > CLOUD_SLIDING_WINDOW_MS
    ) {
      this.cloudTokenWindow.shift()
    }
    if (this.cloudTokenWindow.length >= 2) {
      const spanMs = now - this.cloudTokenWindow[0]!.tsMs
      if (spanMs > 0) {
        let sum = 0
        for (let i = 1; i < this.cloudTokenWindow.length; i++) {
          sum += this.cloudTokenWindow[i]!.tokens
        }
        this.instantTokPerSec = Math.round((sum / (spanMs / 1000)) * 10) / 10
      }
    }
  }

  private scheduleEmit(): void {
    if (!this.subscribed || this.disposed) return
    const now = this.nowMs()
    const elapsed = this.lastEmittedAtMs < 0 ? this.minPushIntervalMs : now - this.lastEmittedAtMs
    if (elapsed >= this.minPushIntervalMs) {
      if (this.flushTimer !== null) {
        clearTimeout(this.flushTimer)
        this.flushTimer = null
      }
      this.emitImmediate()
      return
    }
    if (this.flushTimer === null) {
      const delayMs = Math.max(1, this.minPushIntervalMs - elapsed)
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null
        if (!this.subscribed || this.disposed) return
        this.emitImmediate()
      }, delayMs)
      this.flushTimer.unref?.()
    }
  }

  private emitImmediate(): void {
    if (!this.subscribed || this.disposed) return
    this.seq += 1
    const frame = this.buildCurrentFrame(this.seq)
    this.lastEmittedAtMs = frame.tsMs
    this.ring.push(frame)
    if (this.ring.length > this.ringCapacity) {
      this.ring.splice(0, this.ring.length - this.ringCapacity)
    }
    try {
      this.emitFrameFn(frame)
    } catch {
      // Telemetry IPC emission errors must never break desktop runtime.
    }
  }

  private activePsionicBaseUrl(): string | null {
    const snap = this.localSnapshot ?? this.getLocalModelSnapshot?.() ?? null
    if (!snap || snap.server.state !== "ready") return null
    return resolveLoopbackBaseUrl(snap.server.baseUrl)
  }

  private reconcileMetricsPolling(): void {
    if (!this.subscribed || this.disposed) {
      this.stopMetricsPolling()
      return
    }
    const baseUrl = this.activePsionicBaseUrl()
    if (!baseUrl) {
      this.stopMetricsPolling()
      return
    }
    if (this.metricsTimer === null) {
      void this.pollMetricsOnce()
      this.metricsTimer = setInterval(() => {
        void this.pollMetricsOnce()
      }, this.metricsPollIntervalMs)
      this.metricsTimer.unref?.()
    }
  }

  private stopMetricsPolling(): void {
    if (this.metricsTimer !== null) {
      clearInterval(this.metricsTimer)
      this.metricsTimer = null
    }
    if (this.metricsAbort !== null) {
      this.metricsAbort.abort()
      this.metricsAbort = null
    }
    this.metricsPollInFlight = false
  }

  /**
   * Executes one bounded loopback `GET /metrics` poll and folds Prometheus counters/ITL
   * into the hub's runtime telemetry. Exposed for deterministic tests; only invoked
   * automatically when `subscribed === true`.
   */
  async pollMetricsOnce(): Promise<PsionicPrometheusMetrics | null> {
    if (!this.subscribed || this.disposed || this.metricsPollInFlight) return null
    const baseUrl = this.activePsionicBaseUrl()
    if (!baseUrl) return null

    this.metricsPollInFlight = true
    const controller = new AbortController()
    this.metricsAbort = controller
    const timeout = setTimeout(() => controller.abort(), this.metricsPollTimeoutMs)
    timeout.unref?.()

    try {
      const res = await this.fetchFn(`${baseUrl}/metrics`, {
        method: "GET",
        signal: controller.signal
      })
      if (!res.ok) return null
      const text = await res.text()
      if (!this.subscribed || this.disposed) return null
      const parsed = parsePsionicPrometheusMetrics(text)
      this.applyParsedMetrics(parsed)
      return parsed
    } catch {
      return null
    } finally {
      clearTimeout(timeout)
      if (this.metricsAbort === controller) {
        this.metricsAbort = null
      }
      this.metricsPollInFlight = false
    }
  }

  private applyParsedMetrics(parsed: PsionicPrometheusMetrics): void {
    const prev = this.prevMetricsPoll
    this.prevMetricsPoll = parsed
    this.latestMetrics = parsed

    if (parsed.prefixCacheQueriesTotal > 0 && this.promptTokens === 0) {
      this.promptTokens = Math.round(parsed.prefixCacheQueriesTotal)
      this.cachedTokens = Math.round(
        Math.min(parsed.prefixCacheHitsTotal, parsed.prefixCacheQueriesTotal)
      )
      this.cacheHitRate =
        Math.round(
          Math.max(
            0,
            Math.min(1, parsed.prefixCacheHitsTotal / parsed.prefixCacheQueriesTotal)
          ) * 10_000
        ) / 10_000
    } else if (
      prev !== null &&
      parsed.prefixCacheQueriesTotal > prev.prefixCacheQueriesTotal &&
      this.nowMs() - this.lastPsionicTickAtMs > 500
    ) {
      const dq = parsed.prefixCacheQueriesTotal - prev.prefixCacheQueriesTotal
      const dh = Math.max(0, parsed.prefixCacheHitsTotal - prev.prefixCacheHitsTotal)
      if (dq > 0) {
        this.cacheHitRate = Math.round(Math.max(0, Math.min(1, dh / dq)) * 10_000) / 10_000
      }
    }

    if (prev !== null && parsed.itlCount > prev.itlCount) {
      const dc = parsed.itlCount - prev.itlCount
      const ds = Math.max(0, parsed.itlSumSeconds - prev.itlSumSeconds)
      const deltaItlMs = Math.round((ds / dc) * 1000 * 100) / 100
      if (deltaItlMs > 0) {
        if (this.nowMs() - this.lastPsionicTickAtMs > 250) {
          this.lastItlMs = deltaItlMs
        }
        if (this.latestTensorProbe === null) {
          this.gpuStepMs = deltaItlMs
        }
      }
    } else if (parsed.itlAvgMs > 0 && this.lastItlMs === 0) {
      this.lastItlMs = parsed.itlAvgMs
      if (this.latestTensorProbe === null) {
        this.gpuStepMs = parsed.itlAvgMs
      }
    }

    if (parsed.specDraftTokensTotal > 0 && this.dsparkActiveOverride === null) {
      this.dsparkActiveOverride = true
    }

    this.scheduleEmit()
  }

  private reconcileTensorProbeSource(): void {
    if (!this.subscribed || !this.wantTensorProbe || this.disposed || !this.tensorProbeFactory) {
      this.detachTensorProbeSource()
      return
    }
    const baseUrl = this.activePsionicBaseUrl()
    if (!baseUrl) {
      this.detachTensorProbeSource()
      return
    }
    if (this.activeTensorProbeBaseUrl === baseUrl && this.activeTensorProbeHandle !== null) {
      return
    }
    this.detachTensorProbeSource()
    const gen = ++this.tensorProbeConnectGen
    this.activeTensorProbeBaseUrl = baseUrl
    const factory = this.tensorProbeFactory
    try {
      const maybeHandle = factory({
        baseUrl,
        onSample: (sample, meta) => {
          if (gen !== this.tensorProbeConnectGen || !this.subscribed || !this.wantTensorProbe) return
          this.ingestTensorProbe(sample, meta)
        },
        onMemoryBudget: (budget) => {
          if (gen !== this.tensorProbeConnectGen || !this.subscribed || !this.wantTensorProbe) return
          this.ingestMemoryBudget(budget)
        },
        onPrefill: (prefill) => {
          if (gen !== this.tensorProbeConnectGen || !this.subscribed || !this.wantTensorProbe) return
          this.ingestPrefillTelemetry(prefill)
        },
        onError: () => {
          if (gen !== this.tensorProbeConnectGen) return
          this.latestTensorProbe = null
          this.scheduleEmit()
        }
      })
      if (
        maybeHandle &&
        typeof (maybeHandle as Promise<TensorProbeSourceHandle>).then === "function"
      ) {
        void (maybeHandle as Promise<TensorProbeSourceHandle>)
          .then((handle) => {
            if (
              gen !== this.tensorProbeConnectGen ||
              !this.subscribed ||
              !this.wantTensorProbe ||
              this.disposed
            ) {
              try {
                handle.stop()
              } catch {
                // ignore
              }
              return
            }
            this.activeTensorProbeHandle = handle
          })
          .catch(() => {
            if (gen === this.tensorProbeConnectGen) {
              this.activeTensorProbeBaseUrl = null
            }
          })
      } else {
        this.activeTensorProbeHandle = maybeHandle as TensorProbeSourceHandle
      }
    } catch {
      if (gen === this.tensorProbeConnectGen) {
        this.activeTensorProbeBaseUrl = null
      }
    }
  }

  private detachTensorProbeSource(): void {
    const hadSource =
      this.activeTensorProbeHandle !== null || this.activeTensorProbeBaseUrl !== null
    this.tensorProbeConnectGen += 1
    const handle = this.activeTensorProbeHandle
    this.activeTensorProbeHandle = null
    this.activeTensorProbeBaseUrl = null
    if (hadSource) {
      this.liveMemoryBudget = null
    }
    if (handle) {
      try {
        handle.stop()
      } catch {
        // ignore stop errors
      }
    }
  }

  private stopAllTimersAndProbes(): void {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    this.stopMetricsPolling()
    this.detachTensorProbeSource()
  }
}

export function createInferenceTelemetryHub(
  options: InferenceTelemetryHubOptions
): InferenceTelemetryHub {
  return new InferenceTelemetryHub(options)
}
