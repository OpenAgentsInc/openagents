// Firm reason: 6 (Electron desktop main-process Psionic hardware probe v2, VRAM contention, and PLE/unified-CUDA admission policy in Node.js #14337 #14358)

import {
  checkNvidiaDriverFloor,
  getFreeDiskBytes,
  isVramContended,
  normalizeGpuDevices,
  parseHwProbeJson,
  parseNvidiaDriverMajor,
  parseNvidiaSmiCsv,
  probeHardware,
  probeLinuxSysfsGpus,
  psionicExeName,
  psionicQwen4ExeName,
  recommendContextTokens,
  resolvePsionicBinary,
  resolvePsionicKernelsPath,
  resolvePsionicProbeBinary,
  selectPrimaryGpuDevice,
  type ExecFileFn,
  type ParsedNvidiaSmiResult,
  type ProbeHardwareOptions,
  type PsionicBackend,
  type PsionicBinaryResolveOptions,
  type PsionicDiagnosticCode,
  type PsionicGpuDevice,
  type PsionicGpuMemoryType,
  type PsionicGpuVendor,
  type PsionicHardwareReport,
  type PsionicHardwareReportV2,
  type PsionicHardwareVerdict as AgentPsionicHardwareVerdict,
  type PsionicHwProbeDeviceRaw,
  type PsionicHwProbeRaw,
  type PsionicRawGpuDeviceInput,
} from "./hardware.ts";
import { resolveVariantModelFamily, type PsionicModelVariant } from "./catalog.ts";
import type { ModelQualificationReceipt } from "./modelProfileStore.ts";

export {
  checkNvidiaDriverFloor,
  getFreeDiskBytes,
  isVramContended,
  normalizeGpuDevices,
  parseHwProbeJson,
  parseNvidiaDriverMajor,
  parseNvidiaSmiCsv,
  probeHardware,
  probeLinuxSysfsGpus,
  psionicExeName,
  psionicQwen4ExeName,
  recommendContextTokens,
  resolvePsionicBinary,
  resolvePsionicKernelsPath,
  resolvePsionicProbeBinary,
  selectPrimaryGpuDevice,
  type ExecFileFn,
  type ParsedNvidiaSmiResult,
  type ProbeHardwareOptions,
  type PsionicBackend,
  type PsionicBinaryResolveOptions,
  type PsionicDiagnosticCode,
  type PsionicGpuDevice,
  type PsionicGpuMemoryType,
  type PsionicGpuVendor,
  type PsionicHardwareReport,
  type PsionicHardwareReportV2,
  type PsionicHwProbeDeviceRaw,
  type PsionicHwProbeRaw,
  type PsionicRawGpuDeviceInput,
};

export type PsionicHardwareVerdict =
  | AgentPsionicHardwareVerdict
  | "LM_HW_VRAM_CONTENTION"
  | "LM_HW_DRIVER_TOO_OLD"
  | "LM_HW_UNSUPPORTED_GPU_VENDOR";

export type Qwen4RecommendedCtx = 32768 | 65536 | 131072 | 262144;
export type PsionicRecommendedCtx = 8192 | 16384 | 32768 | 65536 | 131072 | 262144;
export type Qwen4KvCacheMode = "kv_q8" | "kv_q4";

export interface Qwen4ContextSizingOptions {
  readonly unifiedMemory?: boolean;
  readonly workingSetMB?: number;
  readonly qualificationReceipt?: ModelQualificationReceipt | null | undefined;
  readonly requireFullContextQualification?: boolean | undefined;
}

export interface HardwareQualificationAdmissionOptions {
  readonly qualificationReceipt?: ModelQualificationReceipt | null | undefined;
  /** When true, requires a passing P7 receipt covering >= 64K / 128K+ before admitting > 32K context. */
  readonly requireFullContextQualification?: boolean | undefined;
  /** Requested concurrent serving slots (`--max-slots`). When > 1, gates multi-slot admission on P8 soak receipt & footprint cap. */
  readonly requestedMaxSlots?: number | undefined;
  /** When true, requires an explicit passing P8 soak receipt before admitting `maxSlots > 1` even if only a P1..P6 receipt exists. */
  readonly requireMultiSlotSoakQualification?: boolean | undefined;
}

export interface QualificationTierAdmissionResult {
  readonly admittedCtx: PsionicRecommendedCtx;
  readonly admittedMaxSlots: number;
  readonly longContextAdmitted: boolean;
  readonly multiSlotAdmitted: boolean;
  readonly qualificationGateReason: string | null;
}

export interface PsionicHardwarePolicy {
  verdict: PsionicHardwareVerdict;
  supported: boolean;
  temporarilyBlocked?: boolean;
  recommendedCtx: PsionicRecommendedCtx;
  reason: string;
  usableDeviceBytes?: number;
  displayMarginBytes?: number;
  diagnosticCode?: PsionicDiagnosticCode;
  /** Effective GPU working-set bytes evaluated (`gpuResidentBytes ?? expectedBytes`). */
  gpuWorkingSetBytes?: number;
  /** CPU mmap'd Per-Layer Embedding bytes excluded from GPU VRAM working set. */
  pleMmapBytes?: number;
  /** Selected Qwen4 QSA KV cache quantization mode (`"kv_q8"` default, `"kv_q4"` auto on `<= 16 GB` CUDA). */
  kvCacheMode?: Qwen4KvCacheMode;
  /** Estimated steady GPU working-set bytes including KV cache + 30 MiB BF16 GDN state (0 MiB PLE VRAM, 0 MiB steady mmproj). */
  estimatedTotalGpuBytes?: number;
  /** True when CPU and GPU share a single unified physical memory pool (Apple Silicon Metal or NVIDIA GB10/GB200). */
  unifiedMemoryPool?: boolean;
  /** Always false on unified memory so callers never offload layers to CPU to "save" shared RAM. */
  recommendCpuLayerOffload?: boolean;
  /** Admitted concurrent serving slots after SYB-05 P8 soak & UMA footprint cap evaluation. */
  admittedMaxSlots?: number;
  /** Whether >= 64K / 128K+ long-context tier passed SYB-05 P7 admission. */
  longContextAdmitted?: boolean;
  /** Whether `requestedMaxSlots > 1` passed SYB-05 P8 concurrent full-KV soak admission. */
  multiSlotAdmitted?: boolean;
  /** Diagnostic summary when P7/P8 qualification clamped context or slot admission. */
  qualificationGateReason?: string | null;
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
    weightsBytes =
      input.backend === "cuda" ? Math.round(13.31 * GIB) : Math.max(0, rawResident - 512 * MIB);
  } else if (rawResident <= 26 * GIB) {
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

function resolveEffectiveCudaCapacityGB(
  systemRamGB: number,
  gpuVramTotalGB: number,
  opts?: Qwen4ContextSizingOptions,
): number {
  if (opts?.unifiedMemory) {
    if (opts.workingSetMB && opts.workingSetMB > 0) {
      return Math.round(opts.workingSetMB / 1024);
    }
    return Math.round(systemRamGB * 0.75);
  }
  return gpuVramTotalGB;
}

function resolveEffectiveMetalCapacityGB(
  systemRamGB: number,
  opts?: Qwen4ContextSizingOptions,
): number {
  if (opts?.workingSetMB && opts.workingSetMB > 0) {
    const impliedRamGB = Math.round(opts.workingSetMB / 0.75 / 1024);
    return Math.min(systemRamGB, impliedRamGB);
  }
  return systemRamGB;
}

const CONTEXT_TIERS_DESC: ReadonlyArray<PsionicRecommendedCtx> = [
  262144,
  131072,
  65536,
  32768,
  16384,
  8192,
];

function clampCtxToTestedCeiling(
  candidateCtx: PsionicRecommendedCtx,
  testedCtxTokens: number | undefined,
): PsionicRecommendedCtx {
  if (testedCtxTokens === undefined || !Number.isFinite(testedCtxTokens) || testedCtxTokens <= 0) {
    return candidateCtx;
  }
  // P7 tests at 50% and 85% of max_ctx; accept either max_ctx or the 85% needle prompt token count
  for (const tier of CONTEXT_TIERS_DESC) {
    if (tier > candidateCtx) continue;
    if (tier <= 32_768 || testedCtxTokens >= Math.floor(tier * 0.84)) {
      return tier;
    }
  }
  return 32_768;
}

/**
 * Evaluates SYB-05 (`psionic#1285`) `P7` (`long_context_needle`) and `P8` (`concurrent_full_kv_soak`)
 * qualification receipts for `>= 64K` / `128K+` context-tier and multi-slot (`maxSlots > 1`) admission:
 * - Quick startup `--qualify-json` receipts carrying only `P1..P6` preserve backward-compatible
 *   hardware tiers unless `requireFullContextQualification` or `requireMultiSlotSoakQualification` is set.
 * - Whenever `P7` is present (or `requireFullContextQualification` is true), `>= 64K` / `128K+` tiers
 *   require `P7 === "pass"` and clamp to `tested_ctx_tokens` (falling back to `32K` on `P7` failure).
 * - Whenever `P8` is present (or `requestedMaxSlots > 1` with `requireMultiSlotSoakQualification`),
 *   multi-slot (`maxSlots > 1`) admission requires `P8 === "pass"` and `peak_footprint_bytes <= admitted_cap_bytes`.
 */
export function evaluateQualificationTierAdmission(input: {
  readonly candidateCtx: PsionicRecommendedCtx;
  readonly usableDeviceBytes?: number | undefined;
  readonly options?: HardwareQualificationAdmissionOptions | undefined;
}): QualificationTierAdmissionResult {
  const opts = input.options;
  const receipt = opts?.qualificationReceipt ?? null;
  const requestedSlots = Math.max(1, Math.floor(opts?.requestedMaxSlots ?? 1));
  const p7 = receipt?.probes.find((p) => p.id === "P7");
  const p8 = receipt?.probes.find((p) => p.id === "P8");

  let admittedCtx = input.candidateCtx;
  let longContextAdmitted = admittedCtx >= 65_536;
  const reasons: string[] = [];

  if (p7 !== undefined || opts?.requireFullContextQualification === true) {
    if (!p7 || p7.status !== "pass") {
      if (admittedCtx > 32_768) {
        admittedCtx = 32_768;
      }
      longContextAdmitted = false;
      reasons.push(
        p7?.status === "fail"
          ? `Clamped context to 32K because P7 long_context_needle failed (${p7.failureCode ?? p7.detail}).`
          : "Clamped context to 32K until P7 long_context_needle (--qualify-full-ctx) passes.",
      );
    } else {
      const clamped = clampCtxToTestedCeiling(admittedCtx, receipt?.metrics.testedCtxTokens);
      if (clamped < admittedCtx) {
        reasons.push(
          `Clamped context from ${Math.round(admittedCtx / 1024)}K to ${Math.round(clamped / 1024)}K to match P7 tested_ctx_tokens (${receipt?.metrics.testedCtxTokens}).`,
        );
        admittedCtx = clamped;
      }
      longContextAdmitted = admittedCtx >= 65_536;
    }
  }

  let admittedMaxSlots = requestedSlots;
  let multiSlotAdmitted = requestedSlots > 1;

  const caps = [input.usableDeviceBytes, receipt?.metrics.admittedCapBytes].filter(
    (v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0,
  );
  const effectiveCapBytes = caps.length > 0 ? Math.min(...caps) : 0;
  const peakFootprintBytes = receipt?.metrics.peakFootprintBytes;
  const footprintExceeded =
    typeof peakFootprintBytes === "number" &&
    effectiveCapBytes > 0 &&
    peakFootprintBytes > effectiveCapBytes;

  if (p8 !== undefined || (requestedSlots > 1 && opts?.requireMultiSlotSoakQualification === true)) {
    if (!p8 || p8.status !== "pass" || footprintExceeded) {
      admittedMaxSlots = 1;
      multiSlotAdmitted = false;
      if (footprintExceeded) {
        reasons.push(
          `Clamped maxSlots to 1 because P8 peak_footprint_bytes (${peakFootprintBytes}) exceeded admitted cap (${effectiveCapBytes}).`,
        );
      } else if (p8?.status === "fail") {
        reasons.push(
          `Clamped maxSlots to 1 because P8 concurrent_full_kv_soak failed (${p8.failureCode ?? p8.detail}).`,
        );
      } else if (requestedSlots > 1) {
        reasons.push(
          `Clamped maxSlots from ${requestedSlots} to 1 until P8 concurrent_full_kv_soak (--qualify-soak-slots ${requestedSlots}) passes.`,
        );
      }
    } else {
      const verifiedSoakSlots = Math.max(1, Math.floor(receipt?.metrics.soakSlots ?? 1));
      if (requestedSlots > verifiedSoakSlots) {
        admittedMaxSlots = verifiedSoakSlots;
        multiSlotAdmitted = false;
        reasons.push(
          `Clamped maxSlots from ${requestedSlots} to P8 verified soak_slots (${verifiedSoakSlots}).`,
        );
      } else {
        admittedMaxSlots = requestedSlots;
        multiSlotAdmitted = requestedSlots > 1 || verifiedSoakSlots > 1;
      }
    }
  }

  return {
    admittedCtx,
    admittedMaxSlots,
    longContextAdmitted,
    multiSlotAdmitted,
    qualificationGateReason: reasons.length > 0 ? reasons.join(" ") : null,
  };
}

/**
 * Recommends Qwen4-35B-A3B context length using `kv_q8` (`26 MB/1K`), auto `16 GB` Walsh-Hadamard `q4_0` KV (`14 MB/1K`), and unified-CUDA capacity (`#14357`, `#14358`):
 * - Apple Silicon Metal: 36 GB+ -> 262144 (`256K` at `~21.1 GiB` wired), 32 GB+ -> 131072, 24 GB+ -> 65536.
 * - NVIDIA CUDA (discrete VRAM or unified workingSetMB / 0.75 * systemRamMB on GB10/GB200): 16 GB+ -> 262144.
 */
export function recommendQwen4ContextTokens(
  backend: PsionicBackend,
  systemRamGB: number,
  gpuVramTotalGB: number,
  probedCtx?: number,
  opts?: Qwen4ContextSizingOptions,
): Qwen4RecommendedCtx {
  const effectiveCudaGB = resolveEffectiveCudaCapacityGB(systemRamGB, gpuVramTotalGB, opts);
  const effectiveMetalGB = resolveEffectiveMetalCapacityGB(systemRamGB, opts);

  let tierCtx: Qwen4RecommendedCtx;
  if (backend === "cuda") {
    tierCtx = effectiveCudaGB >= 16 ? 262144 : 32768;
  } else if (effectiveMetalGB >= 36) {
    tierCtx = 262144;
  } else if (effectiveMetalGB >= 32) {
    tierCtx = 131072;
  } else if (effectiveMetalGB >= 24) {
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
    const ceiling = maxAllowedQwen4ContextTokens(backend, systemRamGB, gpuVramTotalGB, true, opts);
    if (probedCtx <= ceiling) {
      tierCtx = probedCtx;
    }
  }

  if (opts?.qualificationReceipt !== undefined || opts?.requireFullContextQualification === true) {
    const gated = evaluateQualificationTierAdmission({
      candidateCtx: tierCtx,
      options: {
        qualificationReceipt: opts?.qualificationReceipt,
        requireFullContextQualification: opts?.requireFullContextQualification,
      },
    });
    return Math.max(32768, gated.admittedCtx) as Qwen4RecommendedCtx;
  }

  return tierCtx;
}

/**
 * Returns the maximum manual Qwen4-35B-A3B context length permitted by hardware policy (`#14357`, `#14358`):
 * - 64+ GB Apple Silicon unified memory or 48+ GB CUDA VRAM/working-set -> up to 1,048,576 (1M).
 * - 24+ GB Apple Silicon unified memory or 16+ GB CUDA VRAM/working-set -> up to 262,144 (256K).
 */
export function maxAllowedQwen4ContextTokens(
  backend: PsionicBackend,
  systemRamGB: number,
  gpuVramTotalGB: number,
  supported = true,
  opts?: Qwen4ContextSizingOptions,
): number {
  if (!supported || backend === "none") {
    return 32768;
  }
  if (backend === "cuda") {
    const effectiveCudaGB = resolveEffectiveCudaCapacityGB(systemRamGB, gpuVramTotalGB, opts);
    if (effectiveCudaGB >= 48) return 1_048_576;
    if (effectiveCudaGB >= 16) return 262_144;
    return 65_536;
  }
  const effectiveMetalGB = resolveEffectiveMetalCapacityGB(systemRamGB, opts);
  if (effectiveMetalGB >= 64) return 1_048_576;
  if (effectiveMetalGB >= 24) return 262_144;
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
 * Detects NVIDIA unified-memory SoC / Superchip architectures (`GB10` / DGX Spark `sm_121`,
 * `GB200` / `GH200` Grace Blackwell/Hopper, and integrated `CU_DEVICE_ATTRIBUTE_INTEGRATED`
 * CUDA GPUs with SM >= 8.0) where CPU and GPU share a single LPDDR5x/HBM unified memory pool.
 */
export function isNvidiaUnifiedMemoryDevice(input: {
  readonly vendor?: string | undefined;
  readonly name?: string | undefined;
  readonly smMajor?: number | undefined;
  readonly smMinor?: number | undefined;
  readonly memoryType?: string | undefined;
  readonly integratedIgpu?: boolean | undefined;
}): boolean {
  if (input.vendor !== undefined && input.vendor !== "nvidia") {
    return false;
  }
  if (input.memoryType === "unified") {
    return true;
  }
  if (input.smMajor === 12 && input.smMinor === 1) {
    return true;
  }
  const name = input.name ?? "";
  if (/\b(?:gb10|dgx\s*spark|gb200|gh200|grace\s*(?:blackwell|hopper))\b/i.test(name)) {
    return true;
  }
  if (input.integratedIgpu === true && (input.smMajor ?? 0) >= 8) {
    return true;
  }
  return false;
}

function selectEligibleDevices(
  devices: ReadonlyArray<PsionicGpuDevice> | undefined,
): ReadonlyArray<PsionicGpuDevice> {
  return (devices ?? []).filter(
    (d) => !d.integratedIgpu || (d.vendor === "nvidia" && isNvidiaUnifiedMemoryDevice(d)),
  );
}

function isUnifiedCudaReport(
  report: PsionicHardwareReport,
  primaryCudaDevice: PsionicGpuDevice | null,
): boolean {
  if (report.backend !== "cuda") return false;
  if (
    report.unifiedMemory ||
    (primaryCudaDevice !== null && isNvidiaUnifiedMemoryDevice(primaryCudaDevice)) ||
    isNvidiaUnifiedMemoryDevice({
      vendor: "nvidia",
      name: report.deviceName,
      smMajor: report.smMajor,
      smMinor: report.smMinor,
    })
  ) {
    return true;
  }
  return (
    report.arch === "arm64" &&
    report.gpuVramTotalMB <= 0 &&
    report.gpuVramTotalGB <= 0 &&
    (report.systemRamMB > 0 || report.systemRamGB > 0)
  );
}

/**
 * Computes usable GPU device bytes and display/OS margin bytes (#14358):
 * - Discrete CUDA: `Math.min(vramFreeBytes, vramTotalBytes - Math.max(256 * MIB, Math.round(vramTotalBytes * 0.03)))`
 * - Unified CUDA (`GB10`/`GB200`): `workingSetMB` (or `0.75 * systemRamMB`)
 * - Apple Silicon Metal: `workingSetMB` (`recommendedMaxWorkingSetSize`, or `0.75 * systemRamMB`)
 */
export function computeUsableDeviceBytes(report: PsionicHardwareReport): {
  readonly usableDeviceBytes: number;
  readonly displayMarginBytes: number;
  readonly vramTotalBytes: number;
  readonly vramFreeBytes: number;
  readonly uncontendedCapBytes: number;
  readonly isUnifiedCuda: boolean;
} {
  const eligibleDevices = selectEligibleDevices(report.devices);
  const primaryCudaDevice = eligibleDevices.find((d) => d.vendor === "nvidia") ?? null;

  if (report.platform === "darwin") {
    if (report.arch !== "arm64") {
      return {
        usableDeviceBytes: 0,
        displayMarginBytes: 0,
        vramTotalBytes: 0,
        vramFreeBytes: 0,
        uncontendedCapBytes: 0,
        isUnifiedCuda: false,
      };
    }
    const sysRamMBConsistent =
      report.systemRamMB > 0 && Math.round(report.systemRamMB / 1024) === report.systemRamGB;
    const sysRamMB = sysRamMBConsistent ? report.systemRamMB : report.systemRamGB * 1024;
    const totalBytes = Math.max(0, sysRamMB * MIB);
    const wsMB =
      sysRamMBConsistent && report.workingSetMB > 0
        ? report.workingSetMB
        : Math.round(sysRamMB * 0.75);
    const usableDeviceBytes = Math.max(0, wsMB * MIB);
    const displayMarginBytes = Math.max(0, totalBytes - usableDeviceBytes);
    return {
      usableDeviceBytes,
      displayMarginBytes,
      vramTotalBytes: totalBytes,
      vramFreeBytes: usableDeviceBytes,
      uncontendedCapBytes: usableDeviceBytes,
      isUnifiedCuda: false,
    };
  }

  if (report.backend === "cuda") {
    const unified = isUnifiedCudaReport(report, primaryCudaDevice);
    if (unified) {
      const sysRamMB =
        report.systemRamMB > 0
          ? report.systemRamMB
          : report.systemRamGB > 0
            ? report.systemRamGB * 1024
            : Math.max(0, report.gpuVramTotalMB);
      const wsMB =
        report.workingSetMB > 0 ? report.workingSetMB : Math.round(sysRamMB * 0.75);
      const totalBytes = Math.max(0, sysRamMB * MIB);
      const uncontendedCapBytes = Math.max(0, wsMB * MIB);
      const reportedFreeBytes =
        report.gpuVramFreeMB > 0
          ? Math.min(totalBytes, report.gpuVramFreeMB * MIB)
          : primaryCudaDevice !== null && primaryCudaDevice.vramFreeMB > 0
            ? Math.min(totalBytes, primaryCudaDevice.vramFreeMB * MIB)
            : uncontendedCapBytes;
      const usableDeviceBytes = Math.max(0, Math.min(uncontendedCapBytes, reportedFreeBytes));
      const displayMarginBytes = Math.max(0, totalBytes - uncontendedCapBytes);
      return {
        usableDeviceBytes,
        displayMarginBytes,
        vramTotalBytes: totalBytes,
        vramFreeBytes: usableDeviceBytes,
        uncontendedCapBytes,
        isUnifiedCuda: true,
      };
    }

    const mbMatchesGb =
      report.gpuVramTotalMB > 0 &&
      Math.round(report.gpuVramTotalMB / 1024) === report.gpuVramTotalGB;
    const vramTotalBytes = mbMatchesGb
      ? report.gpuVramTotalMB * MIB
      : Math.max(0, report.gpuVramTotalGB * GIB);
    const displayMarginBytes =
      vramTotalBytes > 0 ? Math.max(256 * MIB, Math.round(vramTotalBytes * 0.03)) : 0;
    const uncontendedCapBytes = Math.max(0, vramTotalBytes - displayMarginBytes);

    let vramFreeBytes: number;
    if (mbMatchesGb && report.gpuVramFreeMB > 0) {
      vramFreeBytes = Math.min(vramTotalBytes, report.gpuVramFreeMB * MIB);
    } else if (
      mbMatchesGb &&
      primaryCudaDevice !== null &&
      primaryCudaDevice.vramTotalMB > 0
    ) {
      vramFreeBytes = Math.min(vramTotalBytes, Math.max(0, primaryCudaDevice.vramFreeMB) * MIB);
    } else {
      vramFreeBytes = uncontendedCapBytes;
    }

    const usableDeviceBytes = Math.max(0, Math.min(vramFreeBytes, uncontendedCapBytes));
    return {
      usableDeviceBytes,
      displayMarginBytes,
      vramTotalBytes,
      vramFreeBytes,
      uncontendedCapBytes,
      isUnifiedCuda: false,
    };
  }

  return {
    usableDeviceBytes: 0,
    displayMarginBytes: 0,
    vramTotalBytes: 0,
    vramFreeBytes: 0,
    uncontendedCapBytes: 0,
    isUnifiedCuda: false,
  };
}

function applyQualificationAdmissionToPolicy(
  policy: PsionicHardwarePolicy,
  admissionOpts?: HardwareQualificationAdmissionOptions,
): PsionicHardwarePolicy {
  if (!admissionOpts || !policy.supported) {
    return policy;
  }
  const gated = evaluateQualificationTierAdmission({
    candidateCtx: policy.recommendedCtx,
    usableDeviceBytes: policy.usableDeviceBytes,
    options: admissionOpts,
  });
  const reasonSuffix = gated.qualificationGateReason ? ` ${gated.qualificationGateReason}` : "";
  return {
    ...policy,
    recommendedCtx: gated.admittedCtx,
    reason: `${policy.reason}${reasonSuffix}`,
    admittedMaxSlots: gated.admittedMaxSlots,
    longContextAdmitted: gated.longContextAdmitted,
    multiSlotAdmitted: gated.multiSlotAdmitted,
    qualificationGateReason: gated.qualificationGateReason,
  };
}

/**
 * Evaluates local model hardware admission with PLE-aware GPU working-set,
 * unified-CUDA (`GB10`/`GB200`), driver-floor, unsupported-vendor, live VRAM contention,
 * and optional SYB-05 (`P7`/`P8`) context-tier & multi-slot qualification gating (`#14337`, `#14358`, `#14881`).
 */
export function evaluateHardwarePolicy(
  report: PsionicHardwareReport,
  variant?: HardwarePolicyVariantInput,
  admissionOpts?: HardwareQualificationAdmissionOptions,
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

  const budget = computeUsableDeviceBytes(report);
  const nonIgpuDevices = selectEligibleDevices(report.devices);
  const primaryCudaDevice = nonIgpuDevices.find((d) => d.vendor === "nvidia") ?? null;

  if (report.platform === "darwin") {
    if (report.arch !== "arm64") {
      return {
        verdict: "LM_HW_INTEL_MAC",
        supported: false,
        temporarilyBlocked: false,
        recommendedCtx: 8192,
        reason: `${label} requires Apple Silicon (M-series) with Metal; Intel Macs are not supported.`,
        usableDeviceBytes: 0,
        displayMarginBytes: 0,
        diagnosticCode: null,
        ...pleMeta,
      };
    }

    const sysRamConsistent =
      report.systemRamMB > 0 && Math.round(report.systemRamMB / 1024) === report.systemRamGB;
    const effectiveWorkingSetMB =
      sysRamConsistent && report.workingSetMB > 0
        ? report.workingSetMB
        : Math.round(report.systemRamGB * 1024 * 0.75);

    if (report.systemRamGB < minMacRamGB) {
      return {
        verdict: "LM_HW_LOW_RAM_MAC",
        supported: false,
        temporarilyBlocked: false,
        recommendedCtx: 8192,
        reason: `${label} requires at least ${minMacRamGB} GB unified memory (detected ${report.systemRamGB} GB).`,
        usableDeviceBytes: budget.usableDeviceBytes,
        displayMarginBytes: budget.displayMarginBytes,
        diagnosticCode: null,
        ...pleMeta,
      };
    }

    // PLE-aware Metal working-set check: compare `gpuResidentBytes` (not full GGUF disk size, since PLE stays host-paged) against `workingSetMB`.
    if (
      variant?.gpuResidentBytes !== undefined &&
      variant.gpuResidentBytes > 0 &&
      sysRamConsistent &&
      report.workingSetMB > 0
    ) {
      const gpuResidentMB = Math.ceil(variant.gpuResidentBytes / MIB);
      if (gpuResidentMB > report.workingSetMB) {
        const resGiB = (variant.gpuResidentBytes / GIB).toFixed(1);
        const wsGiB = (report.workingSetMB / 1024).toFixed(1);
        return {
          verdict: "LM_HW_LOW_RAM_MAC",
          supported: false,
          temporarilyBlocked: false,
          recommendedCtx: 8192,
          reason: `${label} requires ${resGiB} GiB Metal GPU working set (detected ${wsGiB} GiB Metal working set on ${report.systemRamGB} GB Mac).`,
          usableDeviceBytes: budget.usableDeviceBytes,
          displayMarginBytes: budget.displayMarginBytes,
          diagnosticCode: null,
          ...pleMeta,
        };
      }
    }

    const metalCtxOpts: Qwen4ContextSizingOptions = {
      unifiedMemory: true,
      workingSetMB: effectiveWorkingSetMB,
    };
    const recommendedCtx: PsionicRecommendedCtx = isQwen4
      ? recommendQwen4ContextTokens("metal", report.systemRamGB, 0, report.recommendedCtx, metalCtxOpts)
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

    return applyQualificationAdmissionToPolicy(
      {
        verdict: "LM_HW_OK",
        supported: true,
        temporarilyBlocked: false,
        recommendedCtx,
        reason: `Apple Silicon Metal ready (${report.systemRamGB} GB unified memory${pleSummary}).`,
        usableDeviceBytes: budget.usableDeviceBytes,
        displayMarginBytes: budget.displayMarginBytes,
        diagnosticCode: null,
        unifiedMemoryPool: true,
        recommendCpuLayerOffload: false,
        ...pleMeta,
        ...(qwen4Est
          ? {
              kvCacheMode: qwen4Est.kvMode,
              estimatedTotalGpuBytes: qwen4Est.totalGpuBytes,
            }
          : {}),
      },
      admissionOpts,
    );
  }

  // Check NVIDIA driver floor before capacity/contention (applies even if backend fell back due to old driver).
  const effectiveSmMajor = report.smMajor > 0 ? report.smMajor : primaryCudaDevice?.smMajor ?? 0;
  const driverFloor = checkNvidiaDriverFloor({
    driverVersion: report.driverVersion,
    smMajor: effectiveSmMajor,
    platform: report.platform,
  });
  const cudaDriverFloorOk =
    report.cudaDriverFloorOk === false
      ? false
      : primaryCudaDevice?.diagnosticCode === "driver_too_old" ||
          primaryCudaDevice?.diagnosticCode === "windows_driver_update_required"
        ? false
        : driverFloor.ok;

  if (
    !cudaDriverFloorOk &&
    (report.backend === "cuda" || primaryCudaDevice !== null || report.driverVersion)
  ) {
    const diag: PsionicDiagnosticCode =
      primaryCudaDevice?.diagnosticCode ??
      (report.platform === "win32" ? "windows_driver_update_required" : "driver_too_old");
    const gpuName = report.deviceName || primaryCudaDevice?.name || "NVIDIA GPU";
    const detectedDriver = report.driverVersion ?? "unknown";
    const minDriver = effectiveSmMajor >= 12 ? 570 : 535;
    return {
      verdict: "LM_HW_DRIVER_TOO_OLD",
      supported: false,
      temporarilyBlocked: false,
      recommendedCtx: 8192,
      reason: `${gpuName} has NVIDIA driver ${detectedDriver}, but ${label} requires driver ${minDriver}+${minDriver >= 570 ? " for Blackwell (SM 12.0+)" : ""}. Update your NVIDIA driver and re-probe hardware.`,
      usableDeviceBytes: budget.usableDeviceBytes,
      displayMarginBytes: budget.displayMarginBytes,
      diagnosticCode: diag,
      ...pleMeta,
    };
  }

  if (report.backend === "cuda") {
    const gpuName = report.deviceName || primaryCudaDevice?.name || "GPU";
    const effectiveSteadyResidentBytes =
      isQwen4 && variant?.gpuResidentBytes !== undefined && variant.gpuResidentBytes > 16 * GIB
        ? Math.max(0, variant.gpuResidentBytes - QWEN4_ELIMINATED_STEADY_VRAM_BYTES)
        : variant?.gpuResidentBytes;

    if (budget.isUnifiedCuda) {
      const sysRamMB =
        report.systemRamMB > 0
          ? report.systemRamMB
          : report.systemRamGB > 0
            ? report.systemRamGB * 1024
            : Math.max(0, report.gpuVramTotalMB);
      const effectiveSystemRamGB =
        report.systemRamGB > 0 ? report.systemRamGB : Math.round(sysRamMB / 1024);
      const effectiveWorkingSetMB =
        report.workingSetMB > 0 ? report.workingSetMB : Math.round(sysRamMB * 0.75);
      const effectiveUnifiedGB = Math.round(effectiveWorkingSetMB / 1024);
      const gpuResidentGiB =
        effectiveSteadyResidentBytes !== undefined && effectiveSteadyResidentBytes > 0
          ? effectiveSteadyResidentBytes / GIB
          : 0;

      if (
        effectiveUnifiedGB < minCudaVramGB ||
        (effectiveSteadyResidentBytes !== undefined &&
          effectiveSteadyResidentBytes > 0 &&
          effectiveSteadyResidentBytes > budget.uncontendedCapBytes)
      ) {
        const neededLabel =
          gpuResidentGiB > minCudaVramGB
            ? `${Math.ceil(gpuResidentGiB)} GB`
            : `${minCudaVramGB} GB`;
        return {
          verdict: "LM_HW_LOW_VRAM_CUDA",
          supported: false,
          temporarilyBlocked: false,
          recommendedCtx: 8192,
          reason: `${label} requires at least ${neededLabel} unified CUDA working set (detected ${effectiveUnifiedGB} GB working set on ${effectiveSystemRamGB} GB ${gpuName}).`,
          usableDeviceBytes: budget.usableDeviceBytes,
          displayMarginBytes: budget.displayMarginBytes,
          diagnosticCode: null,
          unifiedMemoryPool: true,
          recommendCpuLayerOffload: false,
          ...pleMeta,
        };
      }

      const unifiedCtxOpts: Qwen4ContextSizingOptions = {
        unifiedMemory: true,
        workingSetMB: effectiveWorkingSetMB,
      };
      const recommendedCtx: PsionicRecommendedCtx = isQwen4
        ? recommendQwen4ContextTokens(
            "cuda",
            effectiveSystemRamGB,
            effectiveUnifiedGB,
            report.recommendedCtx,
            unifiedCtxOpts,
          )
        : recommendContextTokens(
            "cuda",
            effectiveSystemRamGB,
            effectiveUnifiedGB,
            report.recommendedCtx,
          );

      const qwen4Est = isQwen4
        ? estimateQwen4SteadyGpuBytes({
            variant,
            backend: "cuda",
            gpuVramTotalGB: effectiveUnifiedGB,
            ctxTokens: recommendedCtx,
          })
        : null;

      if (
        effectiveSteadyResidentBytes !== undefined &&
        effectiveSteadyResidentBytes > 0 &&
        budget.usableDeviceBytes < effectiveSteadyResidentBytes
      ) {
        const freeNowGB = (budget.usableDeviceBytes / GIB).toFixed(1);
        const deficitBytes = Math.max(1, effectiveSteadyResidentBytes - budget.usableDeviceBytes);
        const freeNeededGB = Math.max(0.1, Math.ceil((deficitBytes / GIB) * 10) / 10).toFixed(1);
        return {
          verdict: "LM_HW_VRAM_CONTENTION",
          supported: true,
          temporarilyBlocked: true,
          recommendedCtx,
          reason: `${gpuName} unified memory currently has only ${freeNowGB} GB free of ${effectiveUnifiedGB} GB working set. Close other memory-heavy apps to free at least ${freeNeededGB} GB before starting ${label}.`,
          usableDeviceBytes: budget.usableDeviceBytes,
          displayMarginBytes: budget.displayMarginBytes,
          diagnosticCode: null,
          unifiedMemoryPool: true,
          recommendCpuLayerOffload: false,
          ...pleMeta,
          ...(qwen4Est
            ? {
                kvCacheMode: qwen4Est.kvMode,
                estimatedTotalGpuBytes: qwen4Est.totalGpuBytes,
              }
            : {}),
        };
      }

      const pleSummary =
        variant?.gpuResidentBytes && variant.pleMmapBytes
          ? `, ${(variant.gpuResidentBytes / GIB).toFixed(1)} GiB GPU + ${(variant.pleMmapBytes / GIB).toFixed(1)} GiB PLE mmap`
          : "";

      return applyQualificationAdmissionToPolicy(
        {
          verdict: "LM_HW_OK",
          supported: true,
          temporarilyBlocked: false,
          recommendedCtx,
          reason: `NVIDIA CUDA unified memory ready (${gpuName}, ${effectiveSystemRamGB} GB unified memory, ${effectiveUnifiedGB} GB working set${pleSummary}).`,
          usableDeviceBytes: budget.usableDeviceBytes,
          displayMarginBytes: budget.displayMarginBytes,
          diagnosticCode: null,
          unifiedMemoryPool: true,
          recommendCpuLayerOffload: false,
          ...pleMeta,
          ...(qwen4Est
            ? {
                kvCacheMode: qwen4Est.kvMode,
                estimatedTotalGpuBytes: qwen4Est.totalGpuBytes,
              }
            : {}),
        },
        admissionOpts,
      );
    }

    // Discrete NVIDIA CUDA capacity check (total uncontended card capacity first)
    const gpuResidentBytes =
      effectiveSteadyResidentBytes !== undefined && effectiveSteadyResidentBytes > 0
        ? effectiveSteadyResidentBytes
        : 0;
    const gpuResidentGiB = gpuResidentBytes > 0 ? gpuResidentBytes / GIB : 0;

    if (
      report.gpuVramTotalGB < minCudaVramGB ||
      (gpuResidentBytes > 0 && gpuResidentBytes > budget.uncontendedCapBytes)
    ) {
      const neededLabel =
        gpuResidentGiB > minCudaVramGB
          ? `${Math.ceil(gpuResidentGiB)} GB`
          : `${minCudaVramGB} GB`;
      return {
        verdict: "LM_HW_LOW_VRAM_CUDA",
        supported: false,
        temporarilyBlocked: false,
        recommendedCtx: 8192,
        reason: `${label} requires at least ${neededLabel} NVIDIA CUDA VRAM for GPU-resident weights (detected ${report.gpuVramTotalGB} GB).`,
        usableDeviceBytes: budget.usableDeviceBytes,
        displayMarginBytes: budget.displayMarginBytes,
        diagnosticCode: null,
        ...pleMeta,
      };
    }

    // Host CPU RAM check for mmap'd PLE tables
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
          temporarilyBlocked: false,
          recommendedCtx: 8192,
          reason: `${label} requires at least ${minHostRamForPleGB} GB host RAM to mmap ${(variant.pleMmapBytes / GIB).toFixed(1)} GiB PLE tables alongside CUDA (detected ${report.systemRamGB} GB).`,
          usableDeviceBytes: budget.usableDeviceBytes,
          displayMarginBytes: budget.displayMarginBytes,
          diagnosticCode: null,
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

    // Live VRAM contention check: card total minus display margin fits, cudaDriverFloorOk holds,
    // yet vramFreeBytes is currently below required resident footprint due to external apps.
    const requiredFreeBytes =
      gpuResidentBytes > 0 ? gpuResidentBytes : Math.max(1, minCudaVramGB - 1) * GIB;
    if (budget.usableDeviceBytes < requiredFreeBytes) {
      const usedBytes = Math.max(0, budget.vramTotalBytes - budget.vramFreeBytes);
      const usedGB = (usedBytes / GIB).toFixed(1);
      const totalGB = Math.max(1, Math.round(budget.vramTotalBytes / GIB));
      const deficitBytes = Math.max(1, requiredFreeBytes - budget.vramFreeBytes);
      const freeNeededGB = Math.max(0.1, Math.ceil((deficitBytes / GIB) * 10) / 10).toFixed(1);
      const freeNowGB = (budget.vramFreeBytes / GIB).toFixed(1);
      return {
        verdict: "LM_HW_VRAM_CONTENTION",
        supported: true,
        temporarilyBlocked: true,
        recommendedCtx,
        reason: `${gpuName} has ${usedGB} GB of ${totalGB} GB VRAM in use by other apps (${freeNowGB} GB free). Close other GPU apps to free at least ${freeNeededGB} GB VRAM before starting ${label}.`,
        usableDeviceBytes: budget.usableDeviceBytes,
        displayMarginBytes: budget.displayMarginBytes,
        diagnosticCode: null,
        ...pleMeta,
        ...(qwen4Est
          ? {
              kvCacheMode: qwen4Est.kvMode,
              estimatedTotalGpuBytes: qwen4Est.totalGpuBytes,
            }
          : {}),
      };
    }

    const pleSummary =
      variant?.gpuResidentBytes && variant.pleMmapBytes
        ? isQwen4 && qwen4Est
          ? `, ~${qwen4Est.totalGpuGiB.toFixed(1)} GiB VRAM @ ${Math.round(recommendedCtx / 1024)}K ${qwen4Est.kvMode === "kv_q4" ? "Hadamard q4_0 KV" : "kv_q8"} + ${(variant.pleMmapBytes / GIB).toFixed(1)} GiB host PLE mmap`
          : `, ${(variant.gpuResidentBytes / GIB).toFixed(1)} GiB VRAM + ${(variant.pleMmapBytes / GIB).toFixed(1)} GiB host PLE mmap`
        : "";

    return applyQualificationAdmissionToPolicy(
      {
        verdict: "LM_HW_OK",
        supported: true,
        temporarilyBlocked: false,
        recommendedCtx,
        reason: `NVIDIA CUDA ready (${gpuName}, ${report.gpuVramTotalGB} GB VRAM${pleSummary}).`,
        usableDeviceBytes: budget.usableDeviceBytes,
        displayMarginBytes: budget.displayMarginBytes,
        diagnosticCode: null,
        ...pleMeta,
        ...(qwen4Est
          ? {
              kvCacheMode: qwen4Est.kvMode,
              estimatedTotalGpuBytes: qwen4Est.totalGpuBytes,
            }
          : {}),
      },
      admissionOpts,
    );
  }

  // Check if an unsupported vendor GPU (AMD unified APU, discrete AMD RDNA, Intel Arc) was detected
  const hasAnyNvidiaOrApple = nonIgpuDevices.some(
    (d) => d.vendor === "nvidia" || d.vendor === "apple",
  );
  const unsupportedDevice = !hasAnyNvidiaOrApple
    ? (nonIgpuDevices.find((d) => d.vendor === "amd" || d.vendor === "intel") ?? null)
    : null;

  if (unsupportedDevice) {
    const diag: PsionicDiagnosticCode =
      unsupportedDevice.diagnosticCode ??
      (unsupportedDevice.vendor === "amd"
        ? unsupportedDevice.memoryType === "unified"
          ? "amd_unified_apu_detected"
          : "amd_discrete_detected"
        : "intel_arc_detected");
    const memLabel =
      unsupportedDevice.vramTotalMB > 0
        ? ` (${Math.max(1, Math.round(unsupportedDevice.vramTotalMB / 1024))} GB ${unsupportedDevice.memoryType === "unified" ? "unified memory" : "VRAM"})`
        : "";
    const vendorDetail =
      diag === "amd_unified_apu_detected"
        ? "AMD unified APU inference is not yet supported by the local Psionic engine"
        : diag === "intel_arc_detected"
          ? "Intel Arc GPU inference is not yet supported by the local Psionic engine"
          : "Discrete AMD GPU inference is not yet supported by the local Psionic engine";
    return {
      verdict: "LM_HW_UNSUPPORTED_GPU_VENDOR",
      supported: false,
      temporarilyBlocked: false,
      recommendedCtx: 8192,
      reason: `Detected ${unsupportedDevice.name}${memLabel}. ${vendorDetail}; ${label} requires Apple Silicon Metal or NVIDIA CUDA.`,
      usableDeviceBytes: 0,
      displayMarginBytes: 0,
      diagnosticCode: diag,
      ...pleMeta,
    };
  }

  return {
    verdict: "LM_HW_NO_GPU",
    supported: false,
    temporarilyBlocked: false,
    recommendedCtx: 8192,
    reason:
      report.probeError ??
      `${label} requires an Apple Silicon Mac (Metal) or an NVIDIA CUDA GPU with at least ${minCudaVramGB} GB VRAM.`,
    usableDeviceBytes: 0,
    displayMarginBytes: 0,
    diagnosticCode: null,
    ...pleMeta,
  };
}
