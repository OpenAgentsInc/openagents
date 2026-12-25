/**
 * Compact Offline `0.6B`–`4B` `PQ4A` / `IQ4_NL` Edge Decoder Inspector & Admission Helper
 * (`#15081`). Keeps `ple_mmap_bytes` strictly CPU-lazy-`mmap`ed (`0` wired GPU bytes) and
 * Darklit v2 copy strictly `<= 35` words.
 */

export const EDGE_DECODER_MIN_RESERVE_BYTES = 268_435_456 as const // 256 MiB
export const EDGE_DECODER_MIN_JETSAM_FLOOR_BYTES = 805_306_368 as const // 768 MiB
export const EDGE_DECODER_MAX_BG_DRAIN_MS = 150 as const

export type EdgeQuantFormat = "PQ4A" | "IQ4_NL" | "Q8_0"

export interface EdgeDecoderPackSpec {
  readonly modelId: string
  readonly quantFormat: EdgeQuantFormat
  readonly trunkGpuBytes: number
  readonly pleMmapBytes: number
  readonly kvBytesPerToken: number
  readonly requestedCtxTokens: number
}

export interface EdgeDecoderAdmissionPreview {
  readonly admitted: boolean
  readonly dirtyGpuBytes: number
  readonly wiredGpuPleBytes: 0
  readonly cpuLazyPleMmapBytes: number
  readonly safeBudgetBytes: number
  readonly maxSafeCtxTokens: number
}

export interface EdgeDecoderInspectorRow {
  readonly label: string
  readonly value: string
}

export function previewEdgeDecoderAdmission(options: {
  readonly spec: EdgeDecoderPackSpec
  readonly availableJetsamBytes: number
  readonly workingSetBytes: number
  readonly thermalState?: 0 | 1 | 2 | 3 | undefined
  readonly sha256Verified?: boolean | undefined
  readonly manifestSigVerified?: boolean | undefined
}): EdgeDecoderAdmissionPreview {
  const rejected: EdgeDecoderAdmissionPreview = {
    admitted: false,
    dirtyGpuBytes: 0,
    wiredGpuPleBytes: 0,
    cpuLazyPleMmapBytes: 0,
    safeBudgetBytes: 0,
    maxSafeCtxTokens: 0
  }
  if (options.sha256Verified === false || options.manifestSigVerified === false) {
    return rejected
  }
  if ((options.thermalState ?? 0) >= 2) {
    return rejected
  }
  if (
    !Number.isSafeInteger(options.availableJetsamBytes) ||
    !Number.isSafeInteger(options.workingSetBytes) ||
    options.availableJetsamBytes < EDGE_DECODER_MIN_JETSAM_FLOOR_BYTES ||
    options.workingSetBytes < EDGE_DECODER_MIN_JETSAM_FLOOR_BYTES
  ) {
    return rejected
  }
  const { spec } = options
  const packBytes = spec.trunkGpuBytes + spec.pleMmapBytes
  if (
    !Number.isSafeInteger(spec.trunkGpuBytes) ||
    !Number.isSafeInteger(spec.pleMmapBytes) ||
    !Number.isSafeInteger(spec.kvBytesPerToken) ||
    !Number.isSafeInteger(spec.requestedCtxTokens) ||
    packBytes < 1_048_576 ||
    packBytes > 4_294_967_296 ||
    spec.trunkGpuBytes <= 0 ||
    spec.pleMmapBytes < 0 ||
    spec.kvBytesPerToken <= 0 ||
    spec.requestedCtxTokens < 64
  ) {
    return rejected
  }
  const jetsam45 = Math.floor((options.availableJetsamBytes * 45) / 100)
  const cap = Math.min(options.workingSetBytes, jetsam45)
  const safeBudget = cap - EDGE_DECODER_MIN_RESERVE_BYTES
  if (safeBudget <= 0) {
    return rejected
  }
  // Crucial invariant (#15081): pleMmapBytes stays CPU-lazy-mmap'd (0 wired GPU bytes).
  const dirtyGpu = spec.trunkGpuBytes + spec.kvBytesPerToken * spec.requestedCtxTokens
  if (dirtyGpu > safeBudget) {
    return rejected
  }
  const maxCtx = Math.min(
    32_768,
    Math.floor((safeBudget - spec.trunkGpuBytes) / spec.kvBytesPerToken)
  )
  return {
    admitted: true,
    dirtyGpuBytes: dirtyGpu,
    wiredGpuPleBytes: 0,
    cpuLazyPleMmapBytes: spec.pleMmapBytes,
    safeBudgetBytes: safeBudget,
    maxSafeCtxTokens: maxCtx
  }
}

function formatMiB(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MiB`
}

/**
 * Builds Darklit v2 inspector rows (`<= 35` words total, `0` ALL-CAPS labels, `0` rest prose).
 */
export function buildEdgeDecoderInspectorRows(options: {
  readonly modelId: string
  readonly quantFormat: EdgeQuantFormat
  readonly preview: EdgeDecoderAdmissionPreview
  readonly offlineReady: boolean
}): ReadonlyArray<EdgeDecoderInspectorRow> {
  return [
    { label: "Model", value: `${options.modelId} (${options.quantFormat})` },
    { label: "Status", value: options.offlineReady ? "Ready offline" : "Wi-Fi download" },
    { label: "Wired GPU", value: `${formatMiB(options.preview.dirtyGpuBytes)} / ${formatMiB(options.preview.safeBudgetBytes)}` },
    { label: "Lazy PLE", value: `${formatMiB(options.preview.cpuLazyPleMmapBytes)} mmap` },
    { label: "Context", value: `${options.preview.maxSafeCtxTokens} tok` }
  ]
}
