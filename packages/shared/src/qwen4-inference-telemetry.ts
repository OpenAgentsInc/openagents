// Firm reason: 6 (Shared Effect v4 schema, architectural math descriptors, and strict Qwen4-only gating for the Qwen4-35B-A3B 3D Inference Visualizer).
import { Option, Schema } from "effect"

export const QWEN4_TELEMETRY_SCHEMA_VERSION = 1 as const
export const QWEN4_CANONICAL_MODEL_ID = "psionic/qwen4-35b-a3b" as const

/**
 * Canonical Qwen4-35B-A3B architectural invariants (`psionic/qwen4-35b-a3b`).
 */
export const QWEN4_ARCH_CONSTANTS = {
  modelId: QWEN4_CANONICAL_MODEL_ID,
  displayName: "Qwen4-35B-A3B",
  totalParamsB: 35,
  activeParamsB: 3.0,
  activeWeightsGbPerToken: 1.85,
  vocabSize: 248_320,
  // 1) 4-Stream Wide Residual Hyper-Connections (HC = 4)
  hcStreams: 4,
  streamDim: 2048,
  trunkDim: 8192,
  hcLowRank: 256,
  // 2) Layer-1 (blk.1) Zero-VRAM Disk-Mapped 20B PLE N-Gram Table
  pleLayerIndex: 1,
  pleRows: 10_000_000,
  pleHeads: 16,
  pleHeadDim: 128,
  pleRowDim: 2048,
  pleMmapGb: 13.4,
  pleGpuVramMb: 0,
  pleBytesPerTokenKb: 8,
  pleConvKernel: 4,
  pleConvDilation: 3,
  pleConvHistory: 9,
  // 3) 40-Layer 10 x (3 x Gated DeltaNet -> 1 x Qwen Sparse Attention) Hybrid Stack
  trunkLayers: 40,
  hybridRepeats: 10,
  gdnPerRepeat: 3,
  qsaPerRepeat: 1,
  gdnLayerCount: 30,
  qsaLayerCount: 10,
  // 3A) Gated DeltaNet (GDN)
  gdnQkHeads: 16,
  gdnVHeads: 32,
  gdnHeadDim: 128,
  gdnHeadTilingRule: "hk = hv % 16",
  gdnConvKernel: 4,
  gdnTotalStateMb: 60,
  // 3B) Qwen Sparse Attention (QSA)
  qsaQHeads: 16,
  qsaKvHeads: 2,
  qsaHeadDim: 256,
  mropeRotaryDim: 64,
  mropeSections: [11, 11, 10] as const,
  mropeTheta: 10_000_000,
  indexerQHeads: 4,
  indexerKvHeads: 1,
  indexerDim: 128,
  kPoolBlockTokens: 4,
  topKvBlocks: 512,
  tokenBudget: 2048,
  maxNativeContext: 1_048_576,
  // 4) 256-Expert Routed + Shared SwiGLU MoE
  routedExperts: 256,
  expertGridRows: 16,
  expertGridCols: 16,
  activeRoutedExperts: 8,
  sharedExperts: 1,
  moeFfnDim: 512,
  // 5) blk.40.nextn Multi-Token Prediction (MTP) + 5-Subsystem Rollback
  mtpLayerName: "blk.40.nextn",
  mtpInputDim: 8192,
  defaultDraftK: 2,
  maxDraftK: 4,
  rollbackSubsystemCount: 5,
  rollbackSubsystems: [
    "QSA KV Cache",
    "QSA k_pool Indexer",
    "30x GDN S_t State",
    "GDN/PLE Conv1d Hist",
    "PLE N-Gram Cursor"
  ] as const,
  // 6) Native 27-Layer mmproj Vision Encoder + 3D (t, h, w) M-RoPE
  visionLayers: 27,
  visionPatchSize: 16,
  visionSpatialMerge: 2,
  visionEmbedDim: 1152,
  visionMergedDim: 2048,
  imagePadTokenId: 248_056
} as const

/**
 * Strict predicate matching ONLY Qwen4-35B-A3B model identifiers.
 * Returns `false` for Inkling, Ergo, Claude, GPT, Gemini, SubQ, Fireworks, and Antigravity.
 */
export const isQwen4ModelId = (rawModelId: string | null | undefined): boolean => {
  const clean = (rawModelId ?? "").trim().toLowerCase()
  if (clean.length === 0) return false
  let stripped = clean.startsWith("psionic/") ? clean.slice("psionic/".length) : clean
  if (stripped.startsWith("qwen/")) {
    stripped = stripped.slice("qwen/".length)
  }
  return (
    stripped === "qwen4-35b-a3b" ||
    stripped === "qwen4-35b" ||
    stripped === "qwen4" ||
    clean === "oa:qwen4" ||
    stripped.startsWith("qwen4-35b-") ||
    stripped.startsWith("qwen4-35b_")
  )
}

export interface Qwen4VizGatingInput {
  readonly selectedModel: string | null | undefined
  readonly sessionModelExplicitlyChanged?: boolean | undefined
  readonly activeStreamingModel?: string | null | undefined
  readonly latestAssistantTurnModel?: string | null | undefined
}

/**
 * Strict Qwen4-only gating contract:
 * Activates ONLY when:
 *  1) the selected model is Qwen4 (`psionic/qwen4-35b-a3b`), OR
 *  2) an in-flight streaming turn is explicitly running Qwen4, OR
 *  3) viewing a Qwen4 local turn/session when the user has not explicitly switched
 *     `selectedModel` away to a non-Qwen4 model (Inkling, Ergo, Claude, GPT, Gemini, etc.).
 */
export const isQwen4InferenceVizEligible = (input: Qwen4VizGatingInput): boolean => {
  if (isQwen4ModelId(input.selectedModel)) {
    return true
  }
  if (isQwen4ModelId(input.activeStreamingModel)) {
    return true
  }
  if (!input.sessionModelExplicitlyChanged && isQwen4ModelId(input.latestAssistantTurnModel)) {
    return true
  }
  return false
}

export const isQwen4QsaLayer = (layerIndex: number): boolean =>
  Number.isInteger(layerIndex) && layerIndex >= 0 && layerIndex < 40 && (layerIndex + 1) % 4 === 0

export type Qwen4LayerArchetype = "gdn" | "gdn_ple" | "qsa" | "mtp_nextn"

export interface Qwen4LayerDescriptor {
  readonly index: number
  readonly blockName: string
  readonly repeatIndex: number
  readonly repeatOffset: number
  readonly archetype: Qwen4LayerArchetype
  readonly title: string
  readonly equation: string
  readonly memoryNote: string
}

export const describeQwen4Layer = (layerIndex: number): Qwen4LayerDescriptor => {
  if (layerIndex >= 40) {
    return {
      index: 40,
      blockName: "blk.40.nextn",
      repeatIndex: 10,
      repeatOffset: 0,
      archetype: "mtp_nextn",
      title: "blk.40.nextn · Multi-Token Prediction (MTP) Speculative Head",
      equation: "h_nextn [8192] -> blk.40.nextn -> draft t_{n+1..n+K} + parallel (K+1) trunk verify",
      memoryNote: "5-subsystem lossless rollback: QSA KV, k_pool, 30x GDN S_t, conv1d hist, PLE cursor"
    }
  }
  const clamped = Math.max(0, Math.min(39, Math.trunc(layerIndex)))
  const repeatIndex = Math.floor(clamped / 4)
  const repeatOffset = clamped % 4
  if (clamped === 1) {
    return {
      index: 1,
      blockName: "blk.1",
      repeatIndex,
      repeatOffset,
      archetype: "gdn_ple",
      title: "blk.1 · Zero-VRAM 20B PLE N-Gram Injection + Gated DeltaNet",
      equation:
        "w = sigmoid(sign(s)*sqrt(|s|)), e_ple = dilated_conv1d(k=4,d=3,hist=9)(w * mmap_ngram[8KB/tok])",
      memoryNote: "13.4 GB host mmap (10M x 16 x 128) -> 0 MB GPU VRAM + 2.0 MB GDN S_t state"
    }
  }
  if (isQwen4QsaLayer(clamped)) {
    return {
      index: clamped,
      blockName: `blk.${clamped}`,
      repeatIndex,
      repeatOffset,
      archetype: "qsa",
      title: `blk.${clamped} · Qwen Sparse Attention (QSA #${repeatIndex + 1}/10) + 256-MoE`,
      equation:
        "score(b) = sum_{h=0..3} ReLU(<q_idx^h, k_pool[b]>)/sqrt(128) -> Top-512 blocks (2,048 tok)",
      memoryNote: "16Q/2KV GQA (d=256), 3D M-RoPE [11,11,10] (theta=1e7), O(budget) over 1M ctx"
    }
  }
  return {
    index: clamped,
    blockName: `blk.${clamped}`,
    repeatIndex,
    repeatOffset,
    archetype: "gdn",
    title: `blk.${clamped} · Gated DeltaNet (Repeat ${repeatIndex + 1}, Step ${repeatOffset + 1}/3) + 256-MoE`,
    equation:
      "S_t = exp(A * softplus(alpha_t + dt_bias)) * S_{t-1} + beta_t * (v_t - S_{t-1} k_t) k_t^T",
    memoryNote: "16 QK / 32 V tiled heads (hk = hv % 16, d=128), O(1) 2.0 MB recurrent matrix"
  }
}

export const QWEN4_FOCUS_IDS = [
  "overview",
  "hc_streams",
  "ple_ngram",
  "hybrid_stack",
  "moe_256",
  "mtp_nextn",
  "vision_mmproj"
] as const

export const Qwen4FocusId = Schema.Literals([...QWEN4_FOCUS_IDS])
export type Qwen4FocusId = typeof Qwen4FocusId.Type

export interface Qwen4SubsystemMathSpec {
  readonly id: Qwen4FocusId
  readonly badge: string
  readonly shortTitle: string
  readonly fullTitle: string
  readonly headlineShape: string
  readonly equationPrimary: string
  readonly equationSecondary: string
  readonly whyUnique: string
}

export const QWEN4_SUBSYSTEM_SPECS: Readonly<Record<Qwen4FocusId, Qwen4SubsystemMathSpec>> = {
  overview: {
    id: "overview",
    badge: "0 · FULL",
    shortTitle: "Overview",
    fullTitle: "Qwen4-35B-A3B · 6-Subsystem Hybrid Sparse MoE Architecture",
    headlineShape: "35B Total · 3.0B Active (~1.85 GB/tok) · 40 Layers + blk.40.nextn · $0.00 Local",
    equationPrimary:
      "4x2048 HC Trunk -> blk.1 PLE (0 MB VRAM) -> 10x(3 GDN + 1 QSA) + (256r+1s) MoE -> untied 248,320 lm_head",
    equationSecondary:
      "O(1) 60 MB GDN state + Top-512 QSA KV budget (2,048 / 1,048,576 tok) + MTP speculative verify",
    whyUnique:
      "Unifies 4-stream wide hyper-connections, zero-VRAM host-mmap 20B lexical memory, linear+sparse hybrid attention, 256-expert MoE, MTP rollback, and 3D M-RoPE vision."
  },
  hc_streams: {
    id: "hc_streams",
    badge: "1 · HC×4",
    shortTitle: "4-Stream HC",
    fullTitle: "4-Stream Wide Residual Hyper-Connections (HC = 4, 8,192-dim Trunk)",
    headlineShape: "4 Parallel 2048-dim Streams · Low-Rank SiLU 8192 -> 256 -> 8192 · Untied 248,320 BPE Head",
    equationPrimary:
      "hc_mix: x_in = (1/4) * sum_{s=0..3} RMSNorm(h_s) * sigmoid(g_s)   [lowrank=256 SiLU bottleneck]",
    equationSecondary:
      "hc_combine: h_s' = h_s + 2 * sigmoid(alpha_s) * y   ->   hc_head -> lm_head [2048 -> 248,320]",
    whyUnique:
      "Quadruples residual trunk capacity (8,192-dim) without 4x compute cost by collapsing into 2,048-dim before each GDN/QSA/MoE operator and re-injecting via learned 2*sigmoid(alpha_s) gates."
  },
  ple_ngram: {
    id: "ple_ngram",
    badge: "2 · PLE",
    shortTitle: "0-VRAM PLE",
    fullTitle: "Layer-1 (blk.1) Zero-VRAM Disk-Mapped 20B PLE N-Gram Table",
    headlineShape: "13.4 GB Host mmap · 10,000,000 × (16 × 128) · 8 KB/tok Gather · 0 MB GPU VRAM",
    equationPrimary:
      "w = sigmoid(sign(s) * sqrt(|s|)),   s = <RMSNorm(q_ple), RMSNorm(k_ple)> / sqrt(128)",
    equationSecondary:
      "h_s <- h_s + HC_ple(dilated_conv1d(k=4, d=3, hist=9)(w * mmap_table[bigram, trigram]))",
    whyUnique:
      "Streams 20B parameters of rare-entity & lexical bigram/trigram knowledge directly from OS page cache at 8 KB/token into blk.1 before attention with literally 0 MB GPU VRAM footprint."
  },
  hybrid_stack: {
    id: "hybrid_stack",
    badge: "3 · 30+10",
    shortTitle: "GDN + QSA",
    fullTitle: "40-Layer 10 × (3 × Gated DeltaNet → 1 × Qwen Sparse Attention) Stack",
    headlineShape: "30 GDN (60 MB O(1) State, hk=hv%16) + 10 QSA (Top-512 Blocks = 2,048 / 1M Ctx)",
    equationPrimary:
      "GDN (x30): S_t = exp(A*softplus(alpha_t + dt_bias))*S_{t-1} + beta_t*(v_t - S_{t-1}k_t)k_t^T",
    equationSecondary:
      "QSA (x10): sum_{h=0..3} ReLU(<q_idx^h, k_pool_4[b]>)/sqrt(128) -> Top-512 KV + 3D M-RoPE [11,11,10]",
    whyUnique:
      "75% of layers run in O(1) constant 60 MB recurrent DeltaNet state while 10 QSA anchor layers index 1,048,576 tokens in O(budget) via a 4Q/1KV MQA k-pool selector."
  },
  moe_256: {
    id: "moe_256",
    badge: "4 · 256E",
    shortTitle: "256+1 MoE",
    fullTitle: "256-Expert Routed + 1 Shared SwiGLU MoE (35B Total / 3B Active)",
    headlineShape: "256 Routed Experts (Top-8 Softmax) + 1 Sigmoid-Gated Shared Expert · n_ff = 512",
    equationPrimary:
      "y_moe = sum_{i in Top8(Softmax(W_r x))} w_i SwiGLU_i(x) + sigmoid(w_sh^T x) * SwiGLU_shared(x)",
    equationSecondary:
      "Active bandwidth: (8 + 1) / 256 FFN experts -> ~1.85 GB weights read per decoded token",
    whyUnique:
      "Fine-grained 16x16 expert specialization paired with an always-active sigmoid-gated shared expert keeps decode memory-bandwidth-bound at 3B speed with 35B knowledge capacity."
  },
  mtp_nextn: {
    id: "mtp_nextn",
    badge: "5 · MTP",
    shortTitle: "MTP Rollback",
    fullTitle: "blk.40.nextn Multi-Token Prediction Speculative Turbo + 5-State Rollback",
    headlineShape: "h_nextn [8192] -> Draft K=1..4 Ahead · Parallel (K+1) Verify · Lossless 5-State Rollback",
    equationPrimary:
      "Draft t_{n+1..n+K} = blk.40.nextn(h_nextn, embed(t_n));  Verify [t_n, t_{n+1..n+K}] in 1 trunk pass",
    equationSecondary:
      "Rollback on reject j: rewind {QSA KV, k_pool, 30x GDN S_t, GDN/PLE conv1d, PLE cursor} -> pos + j",
    whyUnique:
      "Unlike dense KV-only speculative decoding, Qwen4 checkpoints and rewinds recurrent GDN S_t matrices, dilated conv histories, and k_pool blocks losslessly on partial draft rejection."
  },
  vision_mmproj: {
    id: "vision_mmproj",
    badge: "6 · VISION",
    shortTitle: "27L Vision",
    fullTitle: "Native 27-Layer mmproj Vision Encoder + 3D (t, h, w) M-RoPE",
    headlineShape: "16×16 Patches · 2×2 Spatial Merger (1152 -> 2048) · <|image_pad|> (id = 248056)",
    equationPrimary:
      "ViT_27(Patch16(I)) [N x 1152] -> Merger_{2x2} [(N/4) x 2048] -> inject at <|image_pad|> (248056)",
    equationSecondary:
      "3D M-RoPE [11, 11, 10] (rotary_dim=64, theta=1e7) encodes temporal t, row h, col w coordinates",
    whyUnique:
      "Fuses 2x2 patch neighborhoods into 2048-dim visual tokens aligned directly with Qwen4's 3D M-RoPE rotary planes for native spatial grounding at $0.00 local cost."
  }
}

export const QWEN4_INFERENCE_PHASES = [
  "idle",
  "booting",
  "prefill",
  "reasoning",
  "tool_call",
  "streaming",
  "verifying",
  "error"
] as const

export const Qwen4InferencePhase = Schema.Literals([...QWEN4_INFERENCE_PHASES])
export type Qwen4InferencePhase = typeof Qwen4InferencePhase.Type

export const QWEN4_ACTIVE_CHANNELS = ["none", "thinking", "text", "tool_xml"] as const

export const Qwen4ActiveChannel = Schema.Literals([...QWEN4_ACTIVE_CHANNELS])
export type Qwen4ActiveChannel = typeof Qwen4ActiveChannel.Type

export const QWEN4_VIEWER_ACCENTS = ["cyan", "monochrome"] as const
export const Qwen4ViewerAccent = Schema.Literals([...QWEN4_VIEWER_ACCENTS])
export type Qwen4ViewerAccent = typeof Qwen4ViewerAccent.Type

export const Qwen4ViewerPrefs = Schema.Struct({
  accentMode: Qwen4ViewerAccent,
  defaultFocus: Qwen4FocusId,
  widthPx: Schema.Number
})
export type Qwen4ViewerPrefs = typeof Qwen4ViewerPrefs.Type

export const DEFAULT_QWEN4_VIEWER_PREFS: Qwen4ViewerPrefs = {
  accentMode: "cyan",
  defaultFocus: "overview",
  widthPx: 540
}

export const Qwen4HardwareTelemetry = Schema.Struct({
  backend: Schema.Literals(["metal", "cuda", "web", "none"]),
  deviceName: Schema.String,
  quantization: Schema.String,
  gpuResidentMb: Schema.Number,
  pleMmapMb: Schema.Number,
  pleGpuVramMb: Schema.Literal(0),
  gdnStateMb: Schema.Number,
  contextMaxTokens: Schema.Number
})
export type Qwen4HardwareTelemetry = typeof Qwen4HardwareTelemetry.Type

export const Qwen4LiveMathMetrics = Schema.Struct({
  decodeTokPerSec: Schema.Number,
  ttftMs: Schema.Number,
  prefillMs: Schema.Number,
  decodeMs: Schema.Number,
  elapsedMs: Schema.Number,
  promptTokens: Schema.Number,
  cachedTokens: Schema.Number,
  cacheHitRate: Schema.Number,
  completionTokens: Schema.Number,
  reasoningTokens: Schema.Number,
  qsaActiveBlocks: Schema.Number,
  qsaBudgetTokens: Schema.Number,
  qsaSparsityPct: Schema.Number,
  pleLookups: Schema.Number,
  pleStreamedKb: Schema.Number,
  activeRoutedExperts: Schema.Number,
  sharedExperts: Schema.Number,
  activeWeightsGb: Schema.Number,
  mtpEnabled: Schema.Boolean,
  mtpActive: Schema.Boolean,
  draftK: Schema.Number,
  avgAccept: Schema.Number,
  speculativeSpeedup: Schema.Number,
  visionReady: Schema.Boolean,
  visionTokens: Schema.Number,
  imageCount: Schema.Number,
  toolCallCount: Schema.Number,
  activeToolName: Schema.NullOr(Schema.String),
  latestTokenPreview: Schema.String,
  costUsd: Schema.Literal(0)
})
export type Qwen4LiveMathMetrics = typeof Qwen4LiveMathMetrics.Type

export const Qwen4InferenceTelemetryFrame = Schema.Struct({
  schemaVersion: Schema.Literal(QWEN4_TELEMETRY_SCHEMA_VERSION),
  seq: Schema.Number,
  timestampMs: Schema.Number,
  conversationId: Schema.String,
  turnId: Schema.String,
  modelId: Schema.String,
  phase: Qwen4InferencePhase,
  activeChannel: Qwen4ActiveChannel,
  serverState: Schema.Literals(["idle", "starting", "ready", "failed"]),
  hardware: Qwen4HardwareTelemetry,
  metrics: Qwen4LiveMathMetrics,
  inferenceLocation: Schema.optional(
    Schema.Literals([
      "local",
      "remote_tailnet",
      "remote_relay",
      "cloud_e2ee_tunnel",
      "cloud_https_pinned"
    ])
  ),
  inferenceHostId: Schema.optional(Schema.String),
  inferenceHostLabel: Schema.optional(Schema.String),
  inferenceBackend: Schema.optional(Schema.Literals(["metal", "cuda"])),
  inferenceGpuName: Schema.optional(Schema.String),
  inferenceZdr: Schema.optional(Schema.Boolean),
  inferenceAttestationKind: Schema.optional(
    Schema.Literals(["none", "tdx", "sev_snp", "nvidia_cc"])
  ),
  networkRttMs: Schema.optional(Schema.Number),
  remoteQueuePosition: Schema.optional(Schema.Number),
  executionHostLabel: Schema.optional(Schema.String)
})
export type Qwen4InferenceTelemetryFrame = typeof Qwen4InferenceTelemetryFrame.Type

export const decodeQwen4TelemetryFrameOption = Schema.decodeUnknownOption(
  Qwen4InferenceTelemetryFrame
)

export interface ComputeQwen4DerivedMetricsInput {
  readonly promptTokens: number
  readonly cachedTokens: number
  readonly completionTokens: number
  readonly reasoningTokens: number
  readonly decodeTokPerSec: number
  readonly ttftMs: number
  readonly prefillMs?: number | undefined
  readonly decodeMs?: number | undefined
  readonly elapsedMs?: number | undefined
  readonly mtpEnabled: boolean
  readonly mtpActive: boolean
  readonly draftK?: number | undefined
  readonly avgAccept?: number | undefined
  readonly visionReady: boolean
  readonly visionTokens?: number | undefined
  readonly imageCount?: number | undefined
  readonly toolCallCount?: number | undefined
  readonly activeToolName?: string | null | undefined
  readonly latestTokenPreview?: string | undefined
}

/**
 * Pure mathematical projection from live token/server counters into Qwen4's 6 subsystem metrics.
 */
export const computeQwen4DerivedMathMetrics = (
  input: ComputeQwen4DerivedMetricsInput
): Qwen4LiveMathMetrics => {
  const promptTokens = Math.max(0, Math.round(input.promptTokens))
  const cachedTokens = Math.min(promptTokens, Math.max(0, Math.round(input.cachedTokens)))
  const completionTokens = Math.max(0, Math.round(input.completionTokens))
  const reasoningTokens = Math.min(
    completionTokens,
    Math.max(0, Math.round(input.reasoningTokens))
  )
  const totalTokens = promptTokens + completionTokens
  const cacheHitRate =
    promptTokens > 0
      ? Math.round(Math.min(1, cachedTokens / promptTokens) * 10_000) / 10_000
      : 0

  // QSA MQA k-pool pools 4 tokens/block and selects up to Top-512 KV blocks (2,048 token budget)
  const totalBlocks = Math.ceil(totalTokens / QWEN4_ARCH_CONSTANTS.kPoolBlockTokens)
  const qsaActiveBlocks = Math.min(QWEN4_ARCH_CONSTANTS.topKvBlocks, totalBlocks)
  const qsaBudgetTokens = Math.min(QWEN4_ARCH_CONSTANTS.tokenBudget, totalTokens)
  const qsaSparsityPct =
    totalTokens > QWEN4_ARCH_CONSTANTS.tokenBudget
      ? Math.round((1 - qsaBudgetTokens / totalTokens) * 10_000) / 100
      : 0

  // Layer-1 PLE gathers bigram + trigram rows = 8 KB/tok from host mmap with 0 MB GPU VRAM
  const pleLookups = totalTokens
  const pleStreamedKb = totalTokens * QWEN4_ARCH_CONSTANTS.pleBytesPerTokenKb

  const rawDraftK = input.draftK ?? (input.mtpActive ? QWEN4_ARCH_CONSTANTS.defaultDraftK : 0)
  const draftK = input.mtpActive
    ? Math.max(1, Math.min(QWEN4_ARCH_CONSTANTS.maxDraftK, Math.round(rawDraftK)))
    : 0
  const avgAccept =
    input.mtpActive && typeof input.avgAccept === "number" && Number.isFinite(input.avgAccept)
      ? Math.max(0, Math.min(draftK, Math.round(input.avgAccept * 1000) / 1000))
      : 0
  const speculativeSpeedup = input.mtpActive
    ? Math.round((1 + avgAccept) * 100) / 100
    : 1

  const imageCount = Math.max(0, Math.round(input.imageCount ?? 0))
  const visionTokens = Math.max(
    0,
    Math.round(input.visionTokens ?? (input.visionReady && imageCount > 0 ? imageCount * 256 : 0))
  )

  const ttftMs = Math.max(0, Math.round(input.ttftMs))
  const prefillMs = Math.max(0, Math.round(input.prefillMs ?? ttftMs))
  const decodeMs = Math.max(0, Math.round(input.decodeMs ?? 0))
  const elapsedMs = Math.max(0, Math.round(input.elapsedMs ?? prefillMs + decodeMs))
  const decodeTokPerSec =
    typeof input.decodeTokPerSec === "number" && Number.isFinite(input.decodeTokPerSec)
      ? Math.max(0, Math.round(input.decodeTokPerSec * 10) / 10)
      : 0

  return {
    decodeTokPerSec,
    ttftMs,
    prefillMs,
    decodeMs,
    elapsedMs,
    promptTokens,
    cachedTokens,
    cacheHitRate,
    completionTokens,
    reasoningTokens,
    qsaActiveBlocks,
    qsaBudgetTokens,
    qsaSparsityPct,
    pleLookups,
    pleStreamedKb,
    activeRoutedExperts: QWEN4_ARCH_CONSTANTS.activeRoutedExperts,
    sharedExperts: QWEN4_ARCH_CONSTANTS.sharedExperts,
    activeWeightsGb: QWEN4_ARCH_CONSTANTS.activeWeightsGbPerToken,
    mtpEnabled: input.mtpEnabled,
    mtpActive: input.mtpActive,
    draftK,
    avgAccept,
    speculativeSpeedup,
    visionReady: input.visionReady,
    visionTokens,
    imageCount,
    toolCallCount: Math.max(0, Math.round(input.toolCallCount ?? 0)),
    activeToolName: input.activeToolName ?? null,
    latestTokenPreview: (input.latestTokenPreview ?? "").slice(0, 24),
    costUsd: 0
  }
}

export const makeIdleQwen4TelemetryFrame = (overrides?: {
  readonly seq?: number | undefined
  readonly timestampMs?: number | undefined
  readonly backend?: "metal" | "cuda" | "web" | "none" | undefined
  readonly deviceName?: string | undefined
  readonly quantization?: string | undefined
  readonly gpuResidentMb?: number | undefined
  readonly pleMmapMb?: number | undefined
  readonly contextMaxTokens?: number | undefined
  readonly mtpEnabled?: boolean | undefined
  readonly mtpActive?: boolean | undefined
  readonly visionReady?: boolean | undefined
  readonly serverState?: "idle" | "starting" | "ready" | "failed" | undefined
}): Qwen4InferenceTelemetryFrame => ({
  schemaVersion: QWEN4_TELEMETRY_SCHEMA_VERSION,
  seq: overrides?.seq ?? 0,
  timestampMs: overrides?.timestampMs ?? Date.now(),
  conversationId: "",
  turnId: "",
  modelId: QWEN4_CANONICAL_MODEL_ID,
  phase: overrides?.serverState === "starting" ? "booting" : "idle",
  activeChannel: "none",
  serverState: overrides?.serverState ?? "idle",
  hardware: {
    backend: overrides?.backend ?? "metal",
    deviceName: overrides?.deviceName ?? "Local GPU",
    quantization: overrides?.quantization ?? "Q4_K_M",
    gpuResidentMb: overrides?.gpuResidentMb ?? 19_200,
    pleMmapMb: overrides?.pleMmapMb ?? 13_722,
    pleGpuVramMb: 0,
    gdnStateMb: QWEN4_ARCH_CONSTANTS.gdnTotalStateMb,
    contextMaxTokens: overrides?.contextMaxTokens ?? 262_144
  },
  metrics: computeQwen4DerivedMathMetrics({
    promptTokens: 0,
    cachedTokens: 0,
    completionTokens: 0,
    reasoningTokens: 0,
    decodeTokPerSec: 0,
    ttftMs: 0,
    mtpEnabled: overrides?.mtpEnabled ?? false,
    mtpActive: overrides?.mtpActive ?? false,
    visionReady: overrides?.visionReady ?? false
  })
})

export const parseQwen4ViewerPrefs = (
  raw: unknown,
  fallback: Qwen4ViewerPrefs = DEFAULT_QWEN4_VIEWER_PREFS
): Qwen4ViewerPrefs => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return fallback
  const r = raw as Record<string, unknown>
  const accentMode: Qwen4ViewerAccent =
    r["accentMode"] === "monochrome" ? "monochrome" : r["accentMode"] === "cyan" ? "cyan" : fallback.accentMode
  const rawFocus = r["defaultFocus"]
  const defaultFocus: Qwen4FocusId =
    typeof rawFocus === "string" && (QWEN4_FOCUS_IDS as ReadonlyArray<string>).includes(rawFocus)
      ? (rawFocus as Qwen4FocusId)
      : fallback.defaultFocus
  const rawWidth = r["widthPx"]
  const widthPx =
    typeof rawWidth === "number" && Number.isFinite(rawWidth)
      ? Math.max(380, Math.min(920, Math.round(rawWidth)))
      : fallback.widthPx
  return { accentMode, defaultFocus, widthPx }
}

export const decodeJsonQwen4TelemetryFrameOption = (
  raw: unknown
): Option.Option<Qwen4InferenceTelemetryFrame> => decodeQwen4TelemetryFrameOption(raw)
