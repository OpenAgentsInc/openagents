// Firm reason: 6 (Electron desktop main-process Psionic hardware probe and PLE-aware admission policy in Node.js #14337)

import {
  getFreeDiskBytes,
  parseHwProbeJson,
  probeHardware,
  psionicExeName,
  recommendContextTokens,
  resolvePsionicBinary,
  resolvePsionicKernelsPath,
  type ExecFileFn,
  type ProbeHardwareOptions,
  type PsionicBackend,
  type PsionicBinaryResolveOptions,
  type PsionicHardwareReport,
  type PsionicHardwareVerdict,
  type PsionicHwProbeRaw,
} from "@openagentsinc/agent/sidecars/hardware.ts";
import { resolveVariantModelFamily, type PsionicModelVariant } from "./catalog.ts";

export {
  getFreeDiskBytes,
  parseHwProbeJson,
  probeHardware,
  psionicExeName,
  recommendContextTokens,
  resolvePsionicBinary,
  resolvePsionicKernelsPath,
  type ExecFileFn,
  type ProbeHardwareOptions,
  type PsionicBackend,
  type PsionicBinaryResolveOptions,
  type PsionicHardwareReport,
  type PsionicHardwareVerdict,
  type PsionicHwProbeRaw,
};

export type Qwen4RecommendedCtx = 32768 | 65536 | 131072 | 262144;
export type PsionicRecommendedCtx = 8192 | 16384 | 32768 | 65536 | 131072 | 262144;
export type Qwen4KvCacheMode = "kv_q8" | "kv_q4";

export interface PsionicHardwarePolicy {
  verdict: PsionicHardwareVerdict;
  supported: boolean;
  recommendedCtx: PsionicRecommendedCtx;
  reason: string;
  /** Effective GPU working-set bytes evaluated (`gpuResidentBytes ?? expectedBytes`). */
  gpuWorkingSetBytes?: number;
  /** CPU mmap'd Per-Layer Embedding bytes excluded from GPU VRAM working set. */
  pleMmapBytes?: number;
  /** Selected Qwen4 QSA KV cache quantization mode (`"kv_q8"` default, `"kv_q4"` auto on `<= 16 GB` CUDA). */
  kvCacheMode?: Qwen4KvCacheMode;
  /** Estimated steady GPU working-set bytes including KV cache + 30 MiB BF16 GDN state (0 MiB PLE VRAM, 0 MiB steady mmproj). */
  estimatedTotalGpuBytes?: number;
}

export type HardwarePolicyVariantInput = Pick<
  PsionicModelVariant,
  "name" | "minRamGB" | "minVramGB"
> &
  Partial<
    Pick<
      PsionicModelVariant,
      "id" | "modelFamily" | "expectedBytes" | "gpuResidentBytes" | "pleMmapBytes"
    >
  >;

const GIB = 1024 ** 3;
const MIB = 1024 * 1024;

/** Per-Layer Embeddings stay host-mmap'd (`0 MiB` GPU VRAM pressure, `#14357`). */
export const QWEN4_PLE_VRAM_BYTES = 0;
/** `mmproj` vision weights load on demand (`0 MiB` steady VRAM vs legacy `861 MiB`, `#14357`). */
export const QWEN4_MMPROJ_STEADY_VRAM_BYTES = 0;
/** Persistent Gated DeltaNet recurrent state in `BF16` across 30 layers (`30 MiB`, `#14357`). */
export const QWEN4_GDN_STATE_BYTES = 30 * MIB;
/** Eliminated legacy steady GPU buffers (`861 MiB` `d_mmproj_blob` + `568 MiB` `d_ring_gdn_state` + `30 MiB` FP32->BF16 GDN delta). */
export const QWEN4_ELIMINATED_STEADY_VRAM_BYTES = (861 + 568 + 30) * MIB;
/** Group-32 `int8` + `f16` scale QSA KV cache rate (`26 MB / 1K` tokens; `~3.17 GiB` effective at `256K` with QSA block pooling). */
export const QWEN4_KV_Q8_BYTES_PER_1K = 26 * 1000 * 1000;
/** Walsh-Hadamard `q4_0` QSA KV cache rate (`14 MB / 1K` tokens; `~1.76 GiB` effective at `256K` on `<= 16 GB` CUDA). */
export const QWEN4_KV_Q4_BYTES_PER_1K = 14 * 1000 * 1000;
export const QWEN4_KV_Q8_256K_BYTES = Math.round(3.17 * GIB);
export const QWEN4_KV_Q4_256K_BYTES = Math.round(1.76 * GIB);

/**
 * Selects Qwen4 QSA KV cache mode (`#14357`):
 * - `"kv_q4"` (Walsh-Hadamard `q4_0`, `14 MB/1K`) activates automatically on `<= 16 GB` CUDA GPUs when `ctxTokens > 65536`.
 * - `"kv_q8"` (`26 MB/1K`) is the default across `>= 24 GB` CUDA and all Apple Silicon Metal tiers.
 */
export function resolveQwen4KvCacheMode(
  backend: PsionicBackend,
  gpuVramTotalGB: number,
  ctxTokens: number,
): Qwen4KvCacheMode {
  if (backend === "cuda" && gpuVramTotalGB > 0 && gpuVramTotalGB <= 16 && ctxTokens > 65_536) {
    return "kv_q4";
  }
  return "kv_q8";
}

export function estimateQwen4KvCacheBytes(
  ctxTokens: number,
  kvMode: Qwen4KvCacheMode = "kv_q8",
): number {
  const clampedCtx = Math.max(4_096, Math.min(1_048_576, Math.round(ctxTokens)));
  const base256k = kvMode === "kv_q4" ? QWEN4_KV_Q4_256K_BYTES : QWEN4_KV_Q8_256K_BYTES;
  return Math.round((clampedCtx / 262_144) * base256k);
}

export interface Qwen4SteadyGpuEstimate {
  readonly weightsBytes: number;
  readonly gdnStateBytes: number;
  readonly pleVramBytes: 0;
  readonly mmprojSteadyVramBytes: 0;
  readonly kvMode: Qwen4KvCacheMode;
  readonly kvBytes: number;
  readonly totalGpuBytes: number;
  readonly totalGpuGiB: number;
}

/**
 * Computes Qwen4-35B-A3B steady GPU VRAM / Metal wired working-set bytes (`#14357`):
 * - `0 MiB` PLE VRAM (host-mmap), `0 MiB` steady `mmproj` (`861 MiB` eliminated), `30 MiB` `BF16` GDN state (`568 MiB` ring eliminated).
 * - `24 GB` CUDA (`Q4_K_M` / `UD-IQ4_XS` @ `256K` `kv_q8`) -> `~22.4 GiB`.
 * - `36 GB` macOS (`Q4_K_M` / `UD-IQ4_XS` @ `256K` `kv_q8`) -> `~21.1 GiB` wired.
 * - `16 GB` CUDA (`UD-IQ2_XS` / fast-repacked `16G` @ `256K` `kv_q4`) -> `~15.1 GiB`.
 */
export function estimateQwen4SteadyGpuBytes(input: {
  readonly variant?: HardwarePolicyVariantInput | undefined;
  readonly backend: PsionicBackend;
  readonly gpuVramTotalGB: number;
  readonly ctxTokens: number;
}): Qwen4SteadyGpuEstimate {
  const kvMode = resolveQwen4KvCacheMode(input.backend, input.gpuVramTotalGB, input.ctxTokens);
  const kvBytes = estimateQwen4KvCacheBytes(input.ctxTokens, kvMode);
  const rawResident =
    input.variant?.gpuResidentBytes ??
    input.variant?.expectedBytes ??
    Math.round(23.06 * GIB);

  let weightsBytes: number;
  if (rawResident <= 14 * GIB) {
    // 16 GB fast-repacked / UD-IQ2_XS tier (~12.05 GiB weights + ~1.26 GiB MTP/workspace runtime = ~13.31 GiB before KV+GDN -> ~15.1 GiB @ 256K kv_q4)
    weightsBytes =
      input.backend === "cuda" ? Math.round(13.31 * GIB) : Math.max(0, rawResident - 512 * MIB);
  } else if (rawResident <= 26 * GIB) {
    // Q4_K_M / UD-IQ4_XS tier after eliminating 861 MiB steady mmproj & 568 MiB ring_gdn_state:
    // ~19.20 GiB on CUDA (+ 3.17 GiB kv_q8 + 0.03 GiB GDN = ~22.4 GiB) and ~17.90 GiB wired on Metal (+ 3.17 GiB kv_q8 + 0.03 GiB GDN = ~21.1 GiB)
    weightsBytes =
      input.backend === "metal"
        ? Math.round(17.9 * GIB)
        : Math.round(19.2 * GIB);
  } else {
    weightsBytes = Math.max(0, rawResident - QWEN4_ELIMINATED_STEADY_VRAM_BYTES);
  }

  const totalGpuBytes =
    weightsBytes +
    QWEN4_GDN_STATE_BYTES +
    QWEN4_PLE_VRAM_BYTES +
    QWEN4_MMPROJ_STEADY_VRAM_BYTES +
    kvBytes;

  return {
    weightsBytes,
    gdnStateBytes: QWEN4_GDN_STATE_BYTES,
    pleVramBytes: QWEN4_PLE_VRAM_BYTES,
    mmprojSteadyVramBytes: QWEN4_MMPROJ_STEADY_VRAM_BYTES,
    kvMode,
    kvBytes,
    totalGpuBytes,
    totalGpuGiB: Math.round((totalGpuBytes / GIB) * 10) / 10,
  };
}

/**
 * Recommends Qwen4-35B-A3B context length using `kv_q8` (`26 MB/1K`) and auto `16 GB` Walsh-Hadamard `q4_0` KV (`14 MB/1K`) (`#14357`):
 * - Apple Silicon Metal: 36 GB+ -> 262144 (`256K` at `~21.1 GiB` wired), 32 GB+ -> 131072, 24 GB+ -> 65536.
 * - NVIDIA CUDA: 24 GB+ VRAM -> 262144 (`256K` `kv_q8` at `~22.4 GiB`), 16 GB+ VRAM -> 262144 (`256K` Hadamard `q4_0` KV at `~15.1 GiB`).
 */
export function recommendQwen4ContextTokens(
  backend: PsionicBackend,
  systemRamGB: number,
  gpuVramTotalGB: number,
  probedCtx?: number,
): Qwen4RecommendedCtx {
  let tierCtx: Qwen4RecommendedCtx;
  if (backend === "cuda") {
    if (gpuVramTotalGB >= 16) {
      tierCtx = 262144;
    } else {
      tierCtx = 32768;
    }
  } else if (systemRamGB >= 36) {
    tierCtx = 262144;
  } else if (systemRamGB >= 32) {
    tierCtx = 131072;
  } else if (systemRamGB >= 24) {
    tierCtx = 65536;
  } else {
    tierCtx = 32768;
  }

  if (
    (probedCtx === 262144 ||
      probedCtx === 131072 ||
      probedCtx === 65536 ||
      probedCtx === 32768) &&
    probedCtx > tierCtx
  ) {
    const ceiling = maxAllowedQwen4ContextTokens(backend, systemRamGB, gpuVramTotalGB, true);
    if (probedCtx <= ceiling) {
      return probedCtx;
    }
  }

  return tierCtx;
}

/**
 * Returns the maximum manual Qwen4-35B-A3B context length permitted by hardware policy (`#14357`):
 * - 64+ GB Apple Silicon unified memory or 48+ GB CUDA VRAM -> up to 1,048,576 (1M).
 * - 24+ GB Apple Silicon unified memory or 16+ GB CUDA VRAM -> up to 262,144 (256K).
 */
export function maxAllowedQwen4ContextTokens(
  backend: PsionicBackend,
  systemRamGB: number,
  gpuVramTotalGB: number,
  supported = true,
): number {
  if (!supported || backend === "none") {
    return 32768;
  }
  if (backend === "cuda") {
    if (gpuVramTotalGB >= 48) return 1_048_576;
    if (gpuVramTotalGB >= 16) return 262_144;
    return 65_536;
  }
  if (systemRamGB >= 64) return 1_048_576;
  if (systemRamGB >= 24) return 262_144;
  return 65_536;
}

/**
 * Formats Qwen4's GPU-resident MoE/QSA working set vs disk-mapped PLE table split
 * (e.g. `"~23 GB GPU + 13 GB disk-mapped n-gram table"` for Q4_K_M).
 */
export function formatQwen4PleMemorySplit(input: {
  readonly gpuResidentBytes?: number | undefined;
  readonly pleMmapBytes?: number | undefined;
}): string | null {
  if (
    typeof input.gpuResidentBytes !== "number" ||
    input.gpuResidentBytes <= 0 ||
    typeof input.pleMmapBytes !== "number" ||
    input.pleMmapBytes <= 0
  ) {
    return null;
  }
  const gpuGB = Math.max(1, Math.round(input.gpuResidentBytes / GIB));
  const pleGB = Math.max(1, Math.round(input.pleMmapBytes / GIB));
  return `~${gpuGB} GB GPU + ${pleGB} GB disk-mapped n-gram table`;
}

/**
 * Evaluates local model hardware admission with PLE-aware GPU working-set accounting (`#14337`):
 * - For Qwen4-35B-A3B (`qwen4exp`), GPU residency is evaluated against `gpuResidentBytes`
 *   (e.g. 23.06 GiB for Q4_K_M, 12.05 GiB for UD-IQ2_XS) rather than total disk `expectedBytes`
 *   because Per-Layer Embeddings (`pleMmapBytes`) stay CPU mmap'd in host RAM.
 * - For Inkling 2 Mini (or when `variant` is omitted), preserves exact `8192 | 16384 | 32768`
 *   context recommendations and `local-model.coax` §5 verdicts.
 */
export function evaluateHardwarePolicy(
  report: PsionicHardwareReport,
  variant?: HardwarePolicyVariantInput,
): PsionicHardwarePolicy {
  const family = resolveVariantModelFamily(
    variant && (variant.id || variant.modelFamily)
      ? { id: variant.id ?? "", ...(variant.modelFamily ? { modelFamily: variant.modelFamily } : {}) }
      : null,
  );
  const isQwen4 = family === "qwen4-35b-a3b";
  const minMacRamGB = variant?.minRamGB ?? (isQwen4 ? 24 : 12);
  const minCudaVramGB = variant?.minVramGB ?? (isQwen4 ? 16 : 8);
  const label = variant?.name ?? (isQwen4 ? "Qwen4 35B-A3B" : "Inkling 2 Mini");

  const gpuWorkingSetBytes = variant?.gpuResidentBytes ?? variant?.expectedBytes;
  const pleMmapBytes = variant?.pleMmapBytes;
  const pleMeta = {
    ...(gpuWorkingSetBytes !== undefined ? { gpuWorkingSetBytes } : {}),
    ...(pleMmapBytes !== undefined ? { pleMmapBytes } : {}),
  };

  if (report.platform === "darwin") {
    if (report.arch !== "arm64") {
      return {
        verdict: "LM_HW_INTEL_MAC",
        supported: false,
        recommendedCtx: 8192,
        reason: `${label} requires Apple Silicon (M-series) with Metal; Intel Macs are not supported.`,
        ...pleMeta,
      };
    }
    if (report.systemRamGB < minMacRamGB) {
      return {
        verdict: "LM_HW_LOW_RAM_MAC",
        supported: false,
        recommendedCtx: 8192,
        reason: `${label} requires at least ${minMacRamGB} GB unified memory (detected ${report.systemRamGB} GB).`,
        ...pleMeta,
      };
    }

    // PLE-aware Metal working-set check: compare `gpuResidentBytes` (not full GGUF disk size) against `workingSetMB`.
    if (
      variant?.gpuResidentBytes !== undefined &&
      variant.gpuResidentBytes > 0 &&
      report.workingSetMB > 0
    ) {
      const gpuResidentMB = Math.ceil(variant.gpuResidentBytes / MIB);
      if (gpuResidentMB > report.workingSetMB) {
        const resGiB = (variant.gpuResidentBytes / GIB).toFixed(1);
        const wsGiB = (report.workingSetMB / 1024).toFixed(1);
        return {
          verdict: "LM_HW_LOW_RAM_MAC",
          supported: false,
          recommendedCtx: 8192,
          reason: `${label} requires ${resGiB} GiB Metal GPU working set (detected ${wsGiB} GiB Metal working set on ${report.systemRamGB} GB Mac).`,
          ...pleMeta,
        };
      }
    }

    const recommendedCtx: PsionicRecommendedCtx = isQwen4
      ? recommendQwen4ContextTokens("metal", report.systemRamGB, 0, report.recommendedCtx)
      : recommendContextTokens("metal", report.systemRamGB, 0, report.recommendedCtx);

    const qwen4Est = isQwen4
      ? estimateQwen4SteadyGpuBytes({
          variant,
          backend: "metal",
          gpuVramTotalGB: 0,
          ctxTokens: recommendedCtx,
        })
      : null;

    const pleSummary =
      variant?.gpuResidentBytes && variant.pleMmapBytes
        ? isQwen4 && qwen4Est
          ? `, ~${qwen4Est.totalGpuGiB.toFixed(1)} GiB wired @ ${Math.round(recommendedCtx / 1024)}K ${qwen4Est.kvMode} + ${(variant.pleMmapBytes / GIB).toFixed(1)} GiB PLE mmap (0 MiB PLE VRAM)`
          : `, ${(variant.gpuResidentBytes / GIB).toFixed(1)} GiB GPU + ${(variant.pleMmapBytes / GIB).toFixed(1)} GiB PLE mmap`
        : "";

    return {
      verdict: "LM_HW_OK",
      supported: true,
      recommendedCtx,
      reason: `Apple Silicon Metal ready (${report.systemRamGB} GB unified memory${pleSummary}).`,
      ...pleMeta,
      ...(qwen4Est
        ? {
            kvCacheMode: qwen4Est.kvMode,
            estimatedTotalGpuBytes: qwen4Est.totalGpuBytes,
          }
        : {}),
    };
  }

  if (report.backend === "cuda") {
    const effectiveSteadyResidentBytes =
      isQwen4 && variant?.gpuResidentBytes !== undefined && variant.gpuResidentBytes > 16 * GIB
        ? Math.max(0, variant.gpuResidentBytes - QWEN4_ELIMINATED_STEADY_VRAM_BYTES)
        : variant?.gpuResidentBytes;
    const gpuResidentGiB =
      effectiveSteadyResidentBytes !== undefined && effectiveSteadyResidentBytes > 0
        ? effectiveSteadyResidentBytes / GIB
        : 0;

    if (
      report.gpuVramTotalGB < minCudaVramGB ||
      (gpuResidentGiB > 0 && gpuResidentGiB > report.gpuVramTotalGB)
    ) {
      const neededLabel =
        gpuResidentGiB > minCudaVramGB
          ? `${Math.ceil(gpuResidentGiB)} GB`
          : `${minCudaVramGB} GB`;
      return {
        verdict: "LM_HW_LOW_VRAM_CUDA",
        supported: false,
        recommendedCtx: 8192,
        reason: `${label} requires at least ${neededLabel} NVIDIA CUDA VRAM for GPU-resident weights (detected ${report.gpuVramTotalGB} GB).`,
        ...pleMeta,
      };
    }

    // When PLE is mmap'd on host CPU RAM, verify host system RAM can hold PLE + OS overhead when reported.
    if (
      variant?.pleMmapBytes !== undefined &&
      variant.pleMmapBytes > 0 &&
      report.systemRamGB > 0
    ) {
      const minHostRamForPleGB = Math.ceil(variant.pleMmapBytes / GIB) + 4;
      if (report.systemRamGB < minHostRamForPleGB) {
        return {
          verdict: "LM_HW_LOW_VRAM_CUDA",
          supported: false,
          recommendedCtx: 8192,
          reason: `${label} requires at least ${minHostRamForPleGB} GB host RAM to mmap ${(variant.pleMmapBytes / GIB).toFixed(1)} GiB PLE tables alongside CUDA (detected ${report.systemRamGB} GB).`,
          ...pleMeta,
        };
      }
    }

    const recommendedCtx: PsionicRecommendedCtx = isQwen4
      ? recommendQwen4ContextTokens(
          "cuda",
          report.systemRamGB,
          report.gpuVramTotalGB,
          report.recommendedCtx,
        )
      : recommendContextTokens(
          "cuda",
          report.systemRamGB,
          report.gpuVramTotalGB,
          report.recommendedCtx,
        );

    const qwen4Est = isQwen4
      ? estimateQwen4SteadyGpuBytes({
          variant,
          backend: "cuda",
          gpuVramTotalGB: report.gpuVramTotalGB,
          ctxTokens: recommendedCtx,
        })
      : null;

    const pleSummary =
      variant?.gpuResidentBytes && variant.pleMmapBytes
        ? isQwen4 && qwen4Est
          ? `, ~${qwen4Est.totalGpuGiB.toFixed(1)} GiB VRAM @ ${Math.round(recommendedCtx / 1024)}K ${qwen4Est.kvMode === "kv_q4" ? "Hadamard q4_0 KV" : "kv_q8"} + ${(variant.pleMmapBytes / GIB).toFixed(1)} GiB host PLE mmap`
          : `, ${(variant.gpuResidentBytes / GIB).toFixed(1)} GiB VRAM + ${(variant.pleMmapBytes / GIB).toFixed(1)} GiB host PLE mmap`
        : "";

    return {
      verdict: "LM_HW_OK",
      supported: true,
      recommendedCtx,
      reason: `NVIDIA CUDA ready (${report.deviceName || "GPU"}, ${report.gpuVramTotalGB} GB VRAM${pleSummary}).`,
      ...pleMeta,
      ...(qwen4Est
        ? {
            kvCacheMode: qwen4Est.kvMode,
            estimatedTotalGpuBytes: qwen4Est.totalGpuBytes,
          }
        : {}),
    };
  }

  return {
    verdict: "LM_HW_NO_GPU",
    supported: false,
    recommendedCtx: 8192,
    reason:
      report.probeError ??
      `${label} requires an Apple Silicon Mac (Metal) or an NVIDIA CUDA GPU with at least ${minCudaVramGB} GB VRAM.`,
    ...pleMeta,
  };
}
