// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14359)
/**
 * Architecture-exact local inference memory estimator and live hardware-fit evaluator (`#14359`).
 *
 * Computes device VRAM / Metal working-set GiB and host RAM GiB across dense transformers,
 * sliding-window hybrids (`inkling2_loop`), and Qwen4's hybrid 30x Gated DeltaNet + 10x QSA +
 * CPU-mmap Per-Layer Embedding (`qwen4exp`) architecture.
 */

import type { GgufInspection } from "./ggufInspector.ts";
import type { PsionicBackend } from "./hardware.ts";

export const BYTES_PER_MIB = 1024 * 1024;
export const BYTES_PER_GIB = 1024 ** 3;

export type KvCacheDtype = "bf16" | "f16" | "q8_0" | "q4_0" | "iq4_nl";

/**
 * Exact storage bytes per KV cache element for each supported quantization format:
 * - `bf16` / `f16`: `2.0` bytes/element
 * - `q8_0`: `34 / 32` (`1.0625`) bytes/element (32 int8 values + 2-byte fp16 block scale)
 * - `q4_0` / `iq4_nl`: `18 / 32` (`0.5625`) bytes/element (16 nibble-pair bytes + 2-byte fp16 scale)
 */
export function kvCacheBytesPerElem(dtype: KvCacheDtype): number {
  switch (dtype) {
    case "bf16":
    case "f16":
      return 2.0;
    case "q8_0":
      return 34 / 32;
    case "q4_0":
    case "iq4_nl":
      return 18 / 32;
  }
}

export interface InferenceMemoryInput {
  readonly architecture?: string | null | undefined;
  /** Total GGUF weights size on disk (`sizeBytes` or `expectedBytes`). */
  readonly sizeBytes?: number | undefined;
  readonly expectedBytes?: number | undefined;
  /** GPU-resident weight bytes when CPU-mmap PLE (`pleMmapBytes`) is separated from GPU working set. */
  readonly gpuResidentBytes?: number | undefined;
  /** CPU-mmap Per-Layer Embedding (PLE) bytes excluded from GPU residency. */
  readonly pleMmapBytes?: number | undefined;
  /** Optional active LoRA adapter bytes resident on device. */
  readonly loraBytes?: number | undefined;
  /** Optional active Multi-Token Prediction (`MTP`) draft companion bytes. */
  readonly mtpBytes?: number | undefined;
  /** Optional active multimodal vision projector (`mmproj`) companion bytes. */
  readonly mmprojBytes?: number | undefined;
  /** True when BF16/F16 `mmproj` weights expand 2x to F32 on GPU (matches `q4_mem_default_qwen4_35b_spec`). */
  readonly mmprojDequantF32?: boolean | undefined;
  readonly blockCount?: number | null | undefined;
  readonly attentionLayerCount?: number | null | undefined;
  readonly recurrentLayerCount?: number | null | undefined;
  readonly headCountKv?: number | ReadonlyArray<number> | null | undefined;
  readonly keyLength?: number | null | undefined;
  readonly valueLength?: number | null | undefined;
  readonly slidingWindow?: number | null | undefined;
  readonly slidingWindowLayerCount?: number | null | undefined;
  /** Per-sequence recurrent state bytes (`recurrentStateBytes` or `ssmStateBytesPerSeq`). */
  readonly recurrentStateBytes?: number | undefined;
  readonly ssmStateBytesPerSeq?: number | undefined;
  readonly qsaCompressRatios?: ReadonlyArray<number> | null | undefined;
  readonly indexerHeadCount?: number | null | undefined;
  readonly indexerKeyLength?: number | null | undefined;
  readonly pleEnabled?: boolean | undefined;
}

export interface InferenceMemoryOptions {
  readonly ctxTokens?: number | undefined;
  readonly kvCacheDtype?: KvCacheDtype | undefined;
  readonly kCacheDtype?: KvCacheDtype | undefined;
  readonly vCacheDtype?: KvCacheDtype | undefined;
  readonly parallel?: number | undefined;
  /** Host prefix/turn checkpoint count (`C_ckpt`); defaults to `2` when recurrent/SWA state exists, else `0`. */
  readonly hostCheckpoints?: number | undefined;
}

export interface InferenceMemoryEstimate {
  readonly architecture: string;
  readonly ctxTokens: number;
  readonly parallel: number;
  readonly kCacheDtype: KvCacheDtype;
  readonly vCacheDtype: KvCacheDtype;
  readonly slidingWindowCells: number;
  readonly gpuResidentWeightsBytes: number;
  readonly companionBytes: number;
  readonly fullAttentionKvBytes: number;
  readonly qsaIndexerBytes: number;
  readonly slidingWindowKvBytes: number;
  readonly recurrentStateBytes: number;
  readonly computeWorkspaceBytes: number;
  readonly totalDeviceBytes: number;
  readonly pleMmapBytes: number;
  readonly hostCheckpointBytes: number;
  readonly totalHostBytes: number;
  readonly gpuResidentWeightsGiB: number;
  readonly companionGiB: number;
  readonly mtpGiB: number;
  readonly mmprojGiB: number;
  readonly fullAttentionKvGiB: number;
  readonly qsaIndexerGiB: number;
  readonly slidingWindowKvGiB: number;
  readonly attentionKvGiB: number;
  readonly recurrentStateGiB: number;
  readonly computeWorkspaceGiB: number;
  readonly totalDeviceGiB: number;
  readonly pleMmapGiB: number;
  readonly hostCheckpointGiB: number;
  readonly totalHostGiB: number;
}

export type MemoryFitVerdict =
  | "fits"
  | "vram_contention_temporary"
  | "insufficient_capacity";

export interface MemoryFitHardwareInput {
  readonly backend: PsionicBackend;
  readonly vramTotalMB: number;
  readonly vramFreeMB: number;
  readonly workingSetMB: number;
  readonly systemRamMB: number;
  readonly unifiedMemory: boolean;
  readonly osFreeHeadroomMB?: number | undefined;
  readonly osFreeHeadroomGiB?: number | undefined;
  readonly cudaDriverFloorOk?: boolean | undefined;
  readonly platform?: string | undefined;
  readonly arch?: string | undefined;
  readonly deviceName?: string | undefined;
  readonly smMajor?: number | undefined;
  readonly smMinor?: number | undefined;
  readonly integratedGpu?: boolean | undefined;
}

export interface MemoryFitEvaluation {
  readonly fits: boolean;
  readonly verdict: MemoryFitVerdict;
  readonly usableDeviceGiB: number;
  readonly capacityCeilingGiB: number;
  readonly displayMarginGiB: number;
  readonly headroomGiB: number;
  readonly hostFits: boolean;
  readonly unifiedMemory: boolean;
  readonly recommendCpuLayerOffload: boolean;
  readonly reason: string;
}

/**
 * Detects whether a `MemoryFitHardwareInput` shares a single unified physical memory pool
 * between CPU and GPU (Apple Silicon Metal, NVIDIA `GB10` / DGX Spark `sm_121`, `GB200`/`GH200`,
 * or integrated CUDA SoCs). Unified memory systems must never double-count `systemRamMB + vramTotalMB`
 * or recommend CPU layer offload to "save" shared RAM.
 */
export function isUnifiedMemoryHardware(hw: MemoryFitHardwareInput): boolean {
  if (hw.backend === "metal" || hw.unifiedMemory) {
    return true;
  }
  if (hw.backend !== "cuda") {
    return false;
  }
  if (hw.smMajor === 12 && hw.smMinor === 1) {
    return true;
  }
  if (/\b(?:gb10|dgx\s*spark|gb200|gh200|grace\s*(?:blackwell|hopper))\b/i.test(hw.deviceName ?? "")) {
    return true;
  }
  if (hw.integratedGpu === true && (hw.smMajor ?? 0) >= 8) {
    return true;
  }
  return false;
}

// Qwen4-35B-A3B (`qwen4exp`) canonical defaults when called from catalog metadata without full GGUF KV inspection:
// 30 GDN layers x ((4096 * 128) + (8192 * 4)) * 4 bytes FP32 = 66,846,720 bytes (~63.75 MiB) per sequence.
const QWEN4_DEFAULT_GDN_STATE_BYTES_PER_SEQ = 30 * (4096 * 128 + 8192 * 4) * 4;
const QWEN4_DEFAULT_QSA_LAYERS = 10;
const QWEN4_DEFAULT_KV_HEADS = 2;
const QWEN4_DEFAULT_HEAD_DIM = 256;
const QWEN4_DEFAULT_COMPRESS_RATIO = 4;
const QWEN4_DEFAULT_INDEXER_DIM = 128;

function normalizeArchitectureId(raw: string | null | undefined): string {
  const s = (raw ?? "").trim().toLowerCase();
  if (!s) return "unknown";
  if (s === "qwen4exp" || s.includes("qwen4exp") || s.includes("qwen4 35b")) {
    return "qwen4exp";
  }
  if (s === "inkling2_loop" || s.includes("inkling2_loop") || s.includes("inkling 2 mini")) {
    return "inkling2_loop";
  }
  return s;
}

/**
 * Builds an `InferenceMemoryInput` directly from a `GgufInspection` + optional catalog byte splits.
 */
export function memoryInputFromInspection(
  inspection: GgufInspection,
  overrides?: {
    readonly sizeBytes?: number | undefined;
    readonly gpuResidentBytes?: number | undefined;
    readonly pleMmapBytes?: number | undefined;
    readonly loraBytes?: number | undefined;
    readonly mtpBytes?: number | undefined;
    readonly mmprojBytes?: number | undefined;
    readonly mmprojDequantF32?: boolean | undefined;
  },
): InferenceMemoryInput {
  return {
    architecture: inspection.architecture,
    sizeBytes: overrides?.sizeBytes ?? inspection.totalFileBytes ?? 0,
    gpuResidentBytes: overrides?.gpuResidentBytes ?? inspection.gpuResidentBytes ?? undefined,
    pleMmapBytes: overrides?.pleMmapBytes ?? inspection.pleMmapBytes ?? undefined,
    loraBytes: overrides?.loraBytes,
    mtpBytes: overrides?.mtpBytes,
    mmprojBytes: overrides?.mmprojBytes,
    mmprojDequantF32:
      overrides?.mmprojDequantF32 ??
      (normalizeArchitectureId(inspection.architecture) === "qwen4exp"),
    blockCount: inspection.blockCount,
    attentionLayerCount: inspection.attentionLayerCount,
    recurrentLayerCount: inspection.recurrentLayerCount,
    headCountKv: inspection.headCountKv,
    keyLength: inspection.keyLength,
    valueLength: inspection.valueLength,
    slidingWindow: inspection.slidingWindow,
    slidingWindowLayerCount: inspection.slidingWindowLayerCount,
    ssmStateBytesPerSeq: inspection.ssmStateBytesPerSeq,
    qsaCompressRatios: inspection.qsaCompressRatios,
    indexerHeadCount: inspection.indexerHeadCount,
    indexerKeyLength: inspection.indexerKeyLength,
    pleEnabled: inspection.pleEnabled,
  };
}

/**
 * Pure architecture-exact inference memory calculator (`#14359`).
 */
export function estimateInferenceMemory(
  input: InferenceMemoryInput,
  opts?: InferenceMemoryOptions,
): InferenceMemoryEstimate {
  const arch = normalizeArchitectureId(input.architecture);
  const isQwen4Exp = arch === "qwen4exp";
  const isInklingLoop = arch === "inkling2_loop";

  const ctxTokens = Math.max(1, Math.floor(opts?.ctxTokens ?? 32_768));
  const parallel = Math.max(1, Math.floor(opts?.parallel ?? 1));
  const defaultDtype: KvCacheDtype = opts?.kvCacheDtype ?? "bf16";
  const kCacheDtype: KvCacheDtype = opts?.kCacheDtype ?? defaultDtype;
  const vCacheDtype: KvCacheDtype = opts?.vCacheDtype ?? defaultDtype;
  const kBytes = kvCacheBytesPerElem(kCacheDtype);
  const vBytes = kvCacheBytesPerElem(vCacheDtype);

  // 1) Weights & Companions on GPU vs CPU-mmap PLE
  const diskSizeBytes = Math.max(0, input.sizeBytes ?? input.expectedBytes ?? 0);
  const pleMmapBytes = Math.max(0, input.pleMmapBytes ?? 0);
  const baseGpuWeightsBytes =
    pleMmapBytes > 0 && typeof input.gpuResidentBytes === "number" && input.gpuResidentBytes > 0
      ? input.gpuResidentBytes
      : typeof input.gpuResidentBytes === "number" && input.gpuResidentBytes > 0
        ? input.gpuResidentBytes
        : diskSizeBytes;
  const loraBytes = Math.max(0, input.loraBytes ?? 0);
  const gpuResidentWeightsBytes = baseGpuWeightsBytes + loraBytes;

  const mtpBytes = Math.max(0, input.mtpBytes ?? 0);
  const rawMmprojBytes = Math.max(0, input.mmprojBytes ?? 0);
  const mmprojBytes = input.mmprojDequantF32 ? rawMmprojBytes * 2 : rawMmprojBytes;
  const companionBytes = mtpBytes + mmprojBytes;

  // 2) Resolve attention layers, KV heads, head dims, and sliding-window layers
  const kDim =
    input.keyLength && input.keyLength > 0
      ? input.keyLength
      : isQwen4Exp
        ? QWEN4_DEFAULT_HEAD_DIM
        : 128;
  const vDim =
    input.valueLength && input.valueLength > 0
      ? input.valueLength
      : kDim;
  const perHeadTokenBytes = kDim * kBytes + vDim * vBytes;

  const slidingWindow =
    input.slidingWindow !== undefined && input.slidingWindow !== null
      ? Math.max(0, input.slidingWindow)
      : isInklingLoop
        ? 1024
        : 0;

  // Sliding-window KV cells: min(ctxTokens, ceil((slidingWindow * parallel + 512) / 256) * 256)
  const slidingWindowCells =
    slidingWindow > 0
      ? Math.min(ctxTokens, Math.ceil((slidingWindow * parallel + 512) / 256) * 256)
      : 0;

  let totalAttnLayers: number;
  if (typeof input.attentionLayerCount === "number" && input.attentionLayerCount >= 0) {
    totalAttnLayers = input.attentionLayerCount;
  } else if (Array.isArray(input.headCountKv)) {
    totalAttnLayers = input.headCountKv.filter((h) => h > 0).length;
  } else if (isQwen4Exp) {
    if (input.qsaCompressRatios && input.qsaCompressRatios.length > 0) {
      totalAttnLayers = input.qsaCompressRatios.filter((r) => r > 0).length;
    } else {
      totalAttnLayers = QWEN4_DEFAULT_QSA_LAYERS;
    }
  } else if (isInklingLoop) {
    totalAttnLayers = input.blockCount ?? 24;
  } else {
    totalAttnLayers = Math.max(0, input.blockCount ?? 32);
  }

  let swaLayerCount = 0;
  if (slidingWindow > 0) {
    if (
      typeof input.slidingWindowLayerCount === "number" &&
      input.slidingWindowLayerCount >= 0
    ) {
      swaLayerCount = Math.min(totalAttnLayers, input.slidingWindowLayerCount);
    } else if (isInklingLoop) {
      swaLayerCount = Math.min(totalAttnLayers, 20);
    } else {
      swaLayerCount = totalAttnLayers;
    }
  }
  const fullKvLayerCount = Math.max(0, totalAttnLayers - swaLayerCount);

  let avgKvHeads: number;
  if (typeof input.headCountKv === "number" && input.headCountKv > 0) {
    avgKvHeads = input.headCountKv;
  } else if (Array.isArray(input.headCountKv)) {
    const positive = input.headCountKv.filter((h) => h > 0);
    avgKvHeads =
      positive.length > 0
        ? positive.reduce((acc, v) => acc + v, 0) / positive.length
        : 0;
  } else if (isQwen4Exp) {
    avgKvHeads = QWEN4_DEFAULT_KV_HEADS;
  } else {
    avgKvHeads = 8;
  }

  const fullAttentionKvBytes = Math.round(
    fullKvLayerCount * avgKvHeads * perHeadTokenBytes * ctxTokens * parallel,
  );
  const slidingWindowKvBytes = Math.round(
    swaLayerCount * avgKvHeads * perHeadTokenBytes * slidingWindowCells,
  );

  // 3) Qwen4 QSA lightning indexer `k_pool` overhead (`qwen4exp`)
  let qsaIndexerBytes = 0;
  if (isQwen4Exp && fullKvLayerCount > 0) {
    const nonZeroRatios = (input.qsaCompressRatios ?? []).filter((r) => r > 0);
    const compressRatio =
      nonZeroRatios.length > 0
        ? nonZeroRatios.reduce((a, b) => a + b, 0) / nonZeroRatios.length
        : QWEN4_DEFAULT_COMPRESS_RATIO;
    const indexerKeyDim =
      input.indexerKeyLength && input.indexerKeyLength > 0
        ? input.indexerKeyLength
        : QWEN4_DEFAULT_INDEXER_DIM;
    const pooledBlocks = Math.ceil((ctxTokens * parallel) / Math.max(1, compressRatio));
    // MQA `k_pool` stores 1 FP16 pooled key (`indexerKeyDim * 2` bytes) per `compressRatio`-token block per QSA layer.
    qsaIndexerBytes = Math.round(fullKvLayerCount * pooledBlocks * indexerKeyDim * 2);
  }

  // 4) Gated DeltaNet / SSM Recurrent State (`recurrentStateBytes * parallel`)
  const perSeqRecurrentBytes =
    typeof input.recurrentStateBytes === "number" && input.recurrentStateBytes >= 0
      ? input.recurrentStateBytes
      : typeof input.ssmStateBytesPerSeq === "number" && input.ssmStateBytesPerSeq >= 0
        ? input.ssmStateBytesPerSeq
        : isQwen4Exp
          ? QWEN4_DEFAULT_GDN_STATE_BYTES_PER_SEQ
          : 0;
  const recurrentStateBytes = Math.round(perSeqRecurrentBytes * parallel);

  // 5) Compute workspace overhead: `0.35 GiB + 0.015 * weightsGiB`
  const gpuResidentWeightsGiB = gpuResidentWeightsBytes / BYTES_PER_GIB;
  const computeWorkspaceGiB = 0.35 + 0.015 * gpuResidentWeightsGiB;
  const computeWorkspaceBytes = Math.round(computeWorkspaceGiB * BYTES_PER_GIB);

  const totalDeviceBytes =
    gpuResidentWeightsBytes +
    companionBytes +
    fullAttentionKvBytes +
    qsaIndexerBytes +
    slidingWindowKvBytes +
    recurrentStateBytes +
    computeWorkspaceBytes;

  // 6) Host RAM: CPU-mmap PLE + recurrent/SWA snapshot checkpoints (`Snapshot A` + `Snapshot B`)
  const hasSnapshotState = recurrentStateBytes > 0 || slidingWindowKvBytes > 0;
  const checkpointSlots = Math.max(
    0,
    Math.floor(opts?.hostCheckpoints ?? (hasSnapshotState ? 2 : 0)),
  );
  const hostCheckpointBytes = checkpointSlots * (recurrentStateBytes + slidingWindowKvBytes);
  const totalHostBytes = pleMmapBytes + hostCheckpointBytes;

  const companionGiB = companionBytes / BYTES_PER_GIB;
  const fullAttentionKvGiB = fullAttentionKvBytes / BYTES_PER_GIB;
  const qsaIndexerGiB = qsaIndexerBytes / BYTES_PER_GIB;
  const slidingWindowKvGiB = slidingWindowKvBytes / BYTES_PER_GIB;
  const attentionKvGiB =
    (fullAttentionKvBytes + qsaIndexerBytes + slidingWindowKvBytes) / BYTES_PER_GIB;
  const recurrentStateGiB = recurrentStateBytes / BYTES_PER_GIB;
  const totalDeviceGiB = totalDeviceBytes / BYTES_PER_GIB;
  const pleMmapGiB = pleMmapBytes / BYTES_PER_GIB;
  const hostCheckpointGiB = hostCheckpointBytes / BYTES_PER_GIB;
  const totalHostGiB = totalHostBytes / BYTES_PER_GIB;

  return {
    architecture: arch,
    ctxTokens,
    parallel,
    kCacheDtype,
    vCacheDtype,
    slidingWindowCells,
    gpuResidentWeightsBytes,
    companionBytes,
    fullAttentionKvBytes,
    qsaIndexerBytes,
    slidingWindowKvBytes,
    recurrentStateBytes,
    computeWorkspaceBytes,
    totalDeviceBytes,
    pleMmapBytes,
    hostCheckpointBytes,
    totalHostBytes,
    gpuResidentWeightsGiB,
    companionGiB,
    mtpGiB: mtpBytes / BYTES_PER_GIB,
    mmprojGiB: mmprojBytes / BYTES_PER_GIB,
    fullAttentionKvGiB,
    qsaIndexerGiB,
    slidingWindowKvGiB,
    attentionKvGiB,
    recurrentStateGiB,
    computeWorkspaceGiB,
    totalDeviceGiB,
    pleMmapGiB,
    hostCheckpointGiB,
    totalHostGiB,
  };
}

/**
 * Evaluates whether `estimate` fits on `hw`, distinguishing permanent hardware capacity
 * shortfalls (`"insufficient_capacity"`) from temporary external VRAM contention
 * (`"vram_contention_temporary"`).
 */
export function evaluateMemoryFit(
  estimate: InferenceMemoryEstimate,
  hw: MemoryFitHardwareInput,
): MemoryFitEvaluation {
  if (hw.backend === "none") {
    return {
      fits: false,
      verdict: "insufficient_capacity",
      usableDeviceGiB: 0,
      capacityCeilingGiB: 0,
      displayMarginGiB: 0,
      headroomGiB: -estimate.totalDeviceGiB,
      hostFits: false,
      unifiedMemory: false,
      recommendCpuLayerOffload: false,
      reason: "No supported Metal or CUDA GPU backend detected.",
    };
  }

  const effectiveUnified = isUnifiedMemoryHardware(hw);
  const systemRamGiB =
    hw.systemRamMB > 0
      ? hw.systemRamMB / 1024
      : effectiveUnified && hw.vramTotalMB > 0
        ? hw.vramTotalMB / 1024
        : 0;
  // Host checkpoint buffers are anonymous RAM allocations; PLE uses demand-paged file mmap.
  const hostFits =
    systemRamGiB <= 0 || estimate.hostCheckpointGiB <= systemRamGiB * 0.85;

  if (hw.backend === "cuda" && !effectiveUnified) {
    const vramTotalGiB = Math.max(0, hw.vramTotalMB / 1024);
    const displayMarginGiB = vramTotalGiB > 0 ? Math.max(0.25, 0.03 * vramTotalGiB) : 0;
    const capacityCeilingGiB = Math.max(0, vramTotalGiB - displayMarginGiB);
    const vramFreeGiB = hw.vramFreeMB > 0 ? hw.vramFreeMB / 1024 : capacityCeilingGiB;
    const usableDeviceGiB = Math.max(0, Math.min(vramFreeGiB, capacityCeilingGiB));
    const headroomGiB = usableDeviceGiB - estimate.totalDeviceGiB;

    if (estimate.totalDeviceGiB > capacityCeilingGiB || !hostFits) {
      return {
        fits: false,
        verdict: "insufficient_capacity",
        usableDeviceGiB,
        capacityCeilingGiB,
        displayMarginGiB,
        headroomGiB,
        hostFits,
        unifiedMemory: false,
        recommendCpuLayerOffload: false,
        reason: !hostFits
          ? `Host checkpoint state (${estimate.hostCheckpointGiB.toFixed(2)} GiB) exceeds available host RAM (${systemRamGiB.toFixed(1)} GiB).`
          : `Requires ${estimate.totalDeviceGiB.toFixed(2)} GiB GPU memory, exceeding ${capacityCeilingGiB.toFixed(2)} GiB usable capacity (${vramTotalGiB.toFixed(1)} GiB VRAM minus ${displayMarginGiB.toFixed(2)} GiB display reserve).`,
      };
    }

    if (estimate.totalDeviceGiB > usableDeviceGiB) {
      return {
        fits: false,
        verdict: "vram_contention_temporary",
        usableDeviceGiB,
        capacityCeilingGiB,
        displayMarginGiB,
        headroomGiB,
        hostFits,
        unifiedMemory: false,
        recommendCpuLayerOffload: false,
        reason: `Requires ${estimate.totalDeviceGiB.toFixed(2)} GiB GPU memory; hardware supports ${capacityCeilingGiB.toFixed(2)} GiB, but other processes leave only ${usableDeviceGiB.toFixed(2)} GiB free right now.`,
      };
    }

    return {
      fits: true,
      verdict: "fits",
      usableDeviceGiB,
      capacityCeilingGiB,
      displayMarginGiB,
      headroomGiB,
      hostFits: true,
      unifiedMemory: false,
      recommendCpuLayerOffload: false,
      reason: `Fits in CUDA VRAM (${estimate.totalDeviceGiB.toFixed(2)} GiB / ${usableDeviceGiB.toFixed(2)} GiB usable, +${headroomGiB.toFixed(2)} GiB headroom).`,
    };
  }

  // Unified memory path: Apple Silicon Metal or unified-memory CUDA SoCs (`GB10`, `GB200`, Tegra).
  // On GB10 (`cuMemGetInfo`), `vramTotalMB` often mirrors total physical `systemRamMB`; reserve
  // 25% OS/host working-set margin (`0.75 * systemRamGiB`) just like Apple Silicon instead of
  // treating 100% of shared LPDDR5x as dedicated VRAM or double-counting `systemRamMB + vramTotalMB`.
  const vramMirrorsSystemRam =
    hw.systemRamMB > 0 && hw.vramTotalMB >= hw.systemRamMB * 0.9;
  const hasExplicitSubPoolVram =
    hw.workingSetMB <= 0 && hw.vramTotalMB > 0 && !vramMirrorsSystemRam;
  const workingSetGiB =
    hw.workingSetMB > 0
      ? hw.workingSetMB / 1024
      : hasExplicitSubPoolVram
        ? hw.vramTotalMB / 1024
        : systemRamGiB * 0.75;
  const displayMarginGiB =
    hw.workingSetMB > 0
      ? 0
      : vramMirrorsSystemRam
        ? Math.max(0, systemRamGiB - workingSetGiB)
        : hw.backend === "cuda" && workingSetGiB > 0 && hasExplicitSubPoolVram
          ? Math.max(0.25, 0.03 * workingSetGiB)
          : 0;
  const capacityCeilingGiB = hasExplicitSubPoolVram
    ? Math.max(0, workingSetGiB - displayMarginGiB)
    : Math.max(0, workingSetGiB);
  const explicitOsFreeGiB =
    typeof hw.osFreeHeadroomGiB === "number" && Number.isFinite(hw.osFreeHeadroomGiB) && hw.osFreeHeadroomGiB >= 0
      ? hw.osFreeHeadroomGiB
      : typeof hw.osFreeHeadroomMB === "number" && Number.isFinite(hw.osFreeHeadroomMB) && hw.osFreeHeadroomMB >= 0
        ? hw.osFreeHeadroomMB / 1024
        : undefined;
  const freeUnifiedGiB =
    explicitOsFreeGiB !== undefined
      ? explicitOsFreeGiB
      : hw.backend === "cuda" && hw.vramFreeMB > 0
        ? hw.vramFreeMB / 1024
        : capacityCeilingGiB;
  const usableDeviceGiB = Math.max(0, Math.min(capacityCeilingGiB, freeUnifiedGiB));
  const headroomGiB = usableDeviceGiB - estimate.totalDeviceGiB;

  const unifiedSystemFits =
    systemRamGiB <= 0 ||
    estimate.totalDeviceGiB + estimate.hostCheckpointGiB <= systemRamGiB * 0.92;

  if (estimate.totalDeviceGiB > capacityCeilingGiB || !hostFits || !unifiedSystemFits) {
    return {
      fits: false,
      verdict: "insufficient_capacity",
      usableDeviceGiB,
      capacityCeilingGiB,
      displayMarginGiB,
      headroomGiB,
      hostFits: hostFits && unifiedSystemFits,
      unifiedMemory: true,
      recommendCpuLayerOffload: false,
      reason: `Requires ${estimate.totalDeviceGiB.toFixed(2)} GiB unified GPU working set, exceeding ${capacityCeilingGiB.toFixed(2)} GiB ceiling.`,
    };
  }

  if (estimate.totalDeviceGiB > usableDeviceGiB) {
    return {
      fits: false,
      verdict: "vram_contention_temporary",
      usableDeviceGiB,
      capacityCeilingGiB,
      displayMarginGiB,
      headroomGiB,
      hostFits: true,
      unifiedMemory: true,
      recommendCpuLayerOffload: false,
      reason: `Requires ${estimate.totalDeviceGiB.toFixed(2)} GiB unified memory; ${usableDeviceGiB.toFixed(2)} GiB currently free (${capacityCeilingGiB.toFixed(2)} GiB ceiling).`,
    };
  }

  return {
    fits: true,
    verdict: "fits",
    usableDeviceGiB,
    capacityCeilingGiB,
    displayMarginGiB,
    headroomGiB,
    hostFits: true,
    unifiedMemory: true,
    recommendCpuLayerOffload: false,
    reason: `Fits in unified GPU working set (${estimate.totalDeviceGiB.toFixed(2)} GiB / ${usableDeviceGiB.toFixed(2)} GiB usable, +${headroomGiB.toFixed(2)} GiB headroom).`,
  };
}

export type LocalHardwareTierVerdict = "pq4a-ready" | "compact-only" | "cloud-only";

export interface HardwareTierPricingResult {
  readonly hardwareTier: LocalHardwareTierVerdict;
  readonly systemRamGiB: number;
  readonly osFreeHeadroomGiB: number;
  readonly usableDeviceGiB: number;
  readonly capacityCeilingGiB: number;
  readonly recommendedCtx: number;
  readonly deviceSummary: string;
}

function formatCtxShortLabel(ctxTokens: number): string {
  if (ctxTokens >= 131_072) return "128K";
  if (ctxTokens >= 65_536) return "64K";
  if (ctxTokens >= 32_768) return "32K";
  if (ctxTokens >= 16_384) return "16K";
  return "8K";
}

/**
 * Evaluates live hardware & UMA OS reclaimable free-memory headroom (`#15121`) into a
 * deterministic `hardwareTier: "pq4a-ready" | "compact-only" | "cloud-only"` and plain-English
 * `deviceSummary` (e.g. `"64 GB Apple Silicon (51.2 GB OS free) — fits PQ4A + DFlash2 at 128K context"`).
 */
export function evaluateHardwareTierAndSummary(
  hw: MemoryFitHardwareInput,
): HardwareTierPricingResult {
  const effectiveUnified = isUnifiedMemoryHardware(hw);
  const systemRamGiB =
    hw.systemRamMB > 0
      ? Number((hw.systemRamMB / 1024).toFixed(2))
      : effectiveUnified && hw.vramTotalMB > 0
        ? Number((hw.vramTotalMB / 1024).toFixed(2))
        : 0;

  const probeEst = estimateInferenceMemory(
    { architecture: "qwen4exp", gpuResidentBytes: 12.1 * BYTES_PER_GIB },
    { ctxTokens: 32_768 },
  );
  const baseEval = evaluateMemoryFit(probeEst, hw);

  const rawOsFreeGiB =
    typeof hw.osFreeHeadroomGiB === "number" && Number.isFinite(hw.osFreeHeadroomGiB) && hw.osFreeHeadroomGiB >= 0
      ? hw.osFreeHeadroomGiB
      : typeof hw.osFreeHeadroomMB === "number" && Number.isFinite(hw.osFreeHeadroomMB) && hw.osFreeHeadroomMB >= 0
        ? hw.osFreeHeadroomMB / 1024
        : hw.backend === "cuda" && hw.vramFreeMB > 0
          ? hw.vramFreeMB / 1024
          : baseEval.usableDeviceGiB;
  const osFreeHeadroomGiB = Number(Math.max(0, rawOsFreeGiB).toFixed(2));
  const usableDeviceGiB = Number(baseEval.usableDeviceGiB.toFixed(2));
  const capacityCeilingGiB = Number(baseEval.capacityCeilingGiB.toFixed(2));
  const cleanDevice = (hw.deviceName ?? "").trim();
  const umaDeviceLabel =
    cleanDevice.length > 0 ? cleanDevice : hw.backend === "metal" ? "Apple Silicon" : "Unified GPU";
  const cudaDeviceLabel = cleanDevice.length > 0 ? cleanDevice : "NVIDIA GPU";

  if (hw.backend === "none" || hw.cudaDriverFloorOk === false) {
    const summary =
      hw.platform === "darwin" && hw.arch && hw.arch !== "arm64"
        ? "Intel Mac (no Apple Silicon Metal) — use Cloud mode"
        : hw.cudaDriverFloorOk === false
          ? `${cudaDeviceLabel} — NVIDIA driver update required; use Cloud mode`
          : "No supported Metal or CUDA GPU detected — use Cloud mode";
    return {
      hardwareTier: "cloud-only",
      systemRamGiB,
      osFreeHeadroomGiB: 0,
      usableDeviceGiB: 0,
      capacityCeilingGiB: 0,
      recommendedCtx: 8_192,
      deviceSummary: summary,
    };
  }

  // Probe PQ4A Q4_K_M + DFlash2, then PQ4A UD-IQ2_XS + DFlash2, then PQ4A UD-IQ2_XS across context tiers.
  const pq4aCandidates: ReadonlyArray<{
    readonly label: string;
    readonly gpuBytes: number;
    readonly companionBytes: number;
    readonly pleBytes: number;
  }> = [
    {
      label: "PQ4A + DFlash2",
      gpuBytes: Math.round(22.9 * BYTES_PER_GIB),
      companionBytes: Math.round(0.95 * BYTES_PER_GIB),
      pleBytes: Math.round(4.2 * BYTES_PER_GIB),
    },
    {
      label: "PQ4A + DFlash2",
      gpuBytes: Math.round(12.1 * BYTES_PER_GIB),
      companionBytes: Math.round(0.95 * BYTES_PER_GIB),
      pleBytes: Math.round(2.4 * BYTES_PER_GIB),
    },
    {
      label: "PQ4A",
      gpuBytes: Math.round(12.1 * BYTES_PER_GIB),
      companionBytes: Math.round(0.09 * BYTES_PER_GIB),
      pleBytes: Math.round(2.4 * BYTES_PER_GIB),
    },
  ];
  const ctxTiers = [131_072, 65_536, 32_768] as const;

  const meetsPq4aFloor = effectiveUnified ? systemRamGiB >= 22 : capacityCeilingGiB >= 14.0;
  if (meetsPq4aFloor) {
    for (const cand of pq4aCandidates) {
      for (const ctxTokens of ctxTiers) {
        const est = estimateInferenceMemory(
          {
            architecture: "qwen4exp",
            sizeBytes: cand.gpuBytes + cand.pleBytes,
            gpuResidentBytes: cand.gpuBytes,
            pleMmapBytes: cand.pleBytes,
            mtpBytes: cand.companionBytes,
          },
          { ctxTokens },
        );
        const fit = evaluateMemoryFit(est, hw);
        if (fit.fits) {
          const ctxLabel = formatCtxShortLabel(ctxTokens);
          const ramWhole = Math.max(1, Math.round(systemRamGiB));
          const summary = effectiveUnified
            ? `${ramWhole} GB ${umaDeviceLabel} (${osFreeHeadroomGiB.toFixed(1)} GB OS free) — fits ${cand.label} at ${ctxLabel} context`
            : `${cudaDeviceLabel} (${usableDeviceGiB.toFixed(1)} GB VRAM free) — fits ${cand.label} at ${ctxLabel} context`;
          return {
            hardwareTier: "pq4a-ready",
            systemRamGiB,
            osFreeHeadroomGiB,
            usableDeviceGiB,
            capacityCeilingGiB,
            recommendedCtx: ctxTokens,
            deviceSummary: summary,
          };
        }
      }
    }
  }

  // Probe Compact tier (Inkling 2 Mini ~5.8 GiB)
  const compactEst = estimateInferenceMemory(
    {
      architecture: "inkling2_loop",
      sizeBytes: Math.round(5.8 * BYTES_PER_GIB),
    },
    { ctxTokens: 32_768 },
  );
  const compactFit = evaluateMemoryFit(compactEst, hw);
  const meetsCompactFloor = effectiveUnified ? systemRamGiB >= 11.5 : capacityCeilingGiB >= 7.0;
  if (meetsCompactFloor && compactFit.fits) {
    const ramWhole = Math.max(1, Math.round(systemRamGiB));
    const summary = effectiveUnified
      ? `${ramWhole} GB ${umaDeviceLabel} (${osFreeHeadroomGiB.toFixed(1)} GB OS free) — fits compact local pack at 32K context`
      : `${cudaDeviceLabel} (${usableDeviceGiB.toFixed(1)} GB VRAM free) — fits compact local pack at 32K context`;
    return {
      hardwareTier: "compact-only",
      systemRamGiB,
      osFreeHeadroomGiB,
      usableDeviceGiB,
      capacityCeilingGiB,
      recommendedCtx: 32_768,
      deviceSummary: summary,
    };
  }

  const ramWhole = Math.max(1, Math.round(systemRamGiB));
  const cloudSummary = effectiveUnified
    ? `${ramWhole} GB ${umaDeviceLabel} (${osFreeHeadroomGiB.toFixed(1)} GB OS free) — insufficient free memory for local pack; use Cloud mode`
    : `${cudaDeviceLabel} (${usableDeviceGiB.toFixed(1)} GB VRAM free) — insufficient free VRAM for local pack; use Cloud mode`;
  return {
    hardwareTier: "cloud-only",
    systemRamGiB,
    osFreeHeadroomGiB,
    usableDeviceGiB,
    capacityCeilingGiB,
    recommendedCtx: 8_192,
    deviceSummary: cloudSummary,
  };
}
