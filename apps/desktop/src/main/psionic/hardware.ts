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

export interface PsionicHardwarePolicy {
  verdict: PsionicHardwareVerdict;
  supported: boolean;
  recommendedCtx: PsionicRecommendedCtx;
  reason: string;
  /** Effective GPU working-set bytes evaluated (`gpuResidentBytes ?? expectedBytes`). */
  gpuWorkingSetBytes?: number;
  /** CPU mmap'd Per-Layer Embedding bytes excluded from GPU VRAM working set. */
  pleMmapBytes?: number;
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

/**
 * Recommends Qwen4-35B-A3B context length using QSA compressed KV cache tiers:
 * - Apple Silicon Metal: 96 GB+ -> 262144, 64 GB+ -> 131072, 48 GB+ -> 65536, 24–36 GB -> 32768.
 * - NVIDIA CUDA: 80 GB+ VRAM -> 262144, 48 GB+ VRAM -> 131072, 32 GB+ VRAM -> 65536, 16–24 GB VRAM -> 32768.
 */
export function recommendQwen4ContextTokens(
  backend: PsionicBackend,
  systemRamGB: number,
  gpuVramTotalGB: number,
  probedCtx?: number,
): Qwen4RecommendedCtx {
  if (
    probedCtx === 262144 ||
    probedCtx === 131072 ||
    probedCtx === 65536 ||
    probedCtx === 32768
  ) {
    if (backend === "metal" && systemRamGB < 48 && probedCtx > 32768) {
      return 32768;
    }
    if (backend === "cuda" && gpuVramTotalGB < 32 && probedCtx > 32768) {
      return 32768;
    }
    if (probedCtx > 32768) {
      return probedCtx;
    }
  }

  if (backend === "cuda") {
    if (gpuVramTotalGB >= 80) return 262144;
    if (gpuVramTotalGB >= 48) return 131072;
    if (gpuVramTotalGB >= 32) return 65536;
    return 32768;
  }

  if (systemRamGB >= 96) return 262144;
  if (systemRamGB >= 64) return 131072;
  if (systemRamGB >= 48) return 65536;
  return 32768;
}

/**
 * Returns the maximum manual Qwen4-35B-A3B context length permitted by hardware policy:
 * - 64+ GB Apple Silicon unified memory or 48+ GB CUDA VRAM -> up to 1,048,576 (1M).
 * - 36+ GB Apple Silicon unified memory or 24+ GB CUDA VRAM -> up to 262,144 (256K).
 * - 24+ GB Apple Silicon unified memory or 16+ GB CUDA VRAM -> up to 131,072 (128K).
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
    if (gpuVramTotalGB >= 24) return 262_144;
    if (gpuVramTotalGB >= 16) return 131_072;
    return 65_536;
  }
  if (systemRamGB >= 64) return 1_048_576;
  if (systemRamGB >= 36) return 262_144;
  if (systemRamGB >= 24) return 131_072;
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

    const pleSummary =
      variant?.gpuResidentBytes && variant.pleMmapBytes
        ? `, ${(variant.gpuResidentBytes / GIB).toFixed(1)} GiB GPU + ${(variant.pleMmapBytes / GIB).toFixed(1)} GiB PLE mmap`
        : "";

    return {
      verdict: "LM_HW_OK",
      supported: true,
      recommendedCtx,
      reason: `Apple Silicon Metal ready (${report.systemRamGB} GB unified memory${pleSummary}).`,
      ...pleMeta,
    };
  }

  if (report.backend === "cuda") {
    const gpuResidentGiB =
      variant?.gpuResidentBytes !== undefined && variant.gpuResidentBytes > 0
        ? variant.gpuResidentBytes / GIB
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

    const pleSummary =
      variant?.gpuResidentBytes && variant.pleMmapBytes
        ? `, ${(variant.gpuResidentBytes / GIB).toFixed(1)} GiB VRAM + ${(variant.pleMmapBytes / GIB).toFixed(1)} GiB host PLE mmap`
        : "";

    return {
      verdict: "LM_HW_OK",
      supported: true,
      recommendedCtx,
      reason: `NVIDIA CUDA ready (${report.deviceName || "GPU"}, ${report.gpuVramTotalGB} GB VRAM${pleSummary}).`,
      ...pleMeta,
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
