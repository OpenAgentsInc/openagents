// Firm reason: 6 (Electron desktop main-process Psionic Inkling 2 Mini & Qwen4-35B-A3B model catalog in Node.js #14337)

import {
  DEFAULT_DISK_HEADROOM_BYTES,
  DSPARK_MTP_COMPANION as AGENT_DSPARK_MTP_COMPANION,
  INKLING_2_MINI_ABLITERATED_MIX12G,
  INKLING_2_MINI_ABLITERATED_MIX16G,
  INKLING_2_MINI_CUSTOM,
  INKLING_2_MINI_IQ4_NL,
  INKLING_2_MINI_UNCENSORED_IQ2M,
  INKLING_2_MINI_UNCENSORED_IQ3S,
  INKLING_2_MINI_UNCENSORED_LORA,
  INKLING_2_MINI_UNCENSORED_MAPLE,
  INKLING_2_MINI_UNCENSORED_Q4K,
  INKLING_DEFAULT_LOOPS,
  selectDefaultVariant,
  type DefaultVariantSelectionInput,
  type PsionicOverlayKind,
  type SwarmLocator,
} from "@openagentsinc/agent/sidecars/catalog.ts";
import type { PsionicHardwareReport } from "@openagentsinc/agent/sidecars/hardware.ts";

export {
  DEFAULT_DISK_HEADROOM_BYTES,
  INKLING_2_MINI_ABLITERATED_MIX12G,
  INKLING_2_MINI_ABLITERATED_MIX16G,
  INKLING_2_MINI_CUSTOM,
  INKLING_2_MINI_IQ4_NL,
  INKLING_2_MINI_UNCENSORED_IQ2M,
  INKLING_2_MINI_UNCENSORED_IQ3S,
  INKLING_2_MINI_UNCENSORED_LORA,
  INKLING_2_MINI_UNCENSORED_MAPLE,
  INKLING_2_MINI_UNCENSORED_Q4K,
  INKLING_DEFAULT_LOOPS,
  selectDefaultVariant,
  type DefaultVariantSelectionInput,
  type PsionicOverlayKind,
  type SwarmLocator,
};

export type PsionicModelFamily = "inkling-2-mini" | "qwen4-35b-a3b";

export interface PsionicModelShard {
  readonly fileName: string;
  readonly downloadURL: string;
  readonly expectedBytes: number;
  readonly sha256: string;
  /** Content-addressed BEP 52 BitTorrent v2 swarm locator when indexed. */
  readonly swarm?: SwarmLocator;
}

export interface PsionicModelVariant {
  readonly id: string;
  readonly name: string;
  readonly shortLabel: string;
  readonly architecture: string;
  readonly quantization: string;
  readonly fileName: string;
  readonly downloadURL: string;
  readonly expectedBytes: number;
  /** Lowercase hex SHA-256 digest, or empty string when unpinned (verified via GGUF v3 structure). */
  readonly sha256: string;
  readonly diskHeadroomBytes: number;
  /** Minimum macOS unified memory (GB) for Metal execution. */
  readonly minRamGB: number;
  /** Minimum NVIDIA CUDA VRAM (GB) for CUDA execution. */
  readonly minVramGB: number;
  readonly sourceURL: string;
  readonly isCustom: boolean;
  /** Base variant ID required on disk before this overlay can run (null for standalone models). */
  readonly baseVariantId: string | null;
  readonly requiresHFToken: boolean;
  /** Inclusive byte range end when downloading a prefix slice from Hugging Face. */
  readonly httpRangeEnd: number | null;
  readonly overlayKind: PsionicOverlayKind | null;
  /** Model family (`"inkling-2-mini"` default when omitted, or `"qwen4-35b-a3b"`). */
  readonly modelFamily?: PsionicModelFamily;
  /** Shared install subdirectory under `~/.openagents/models/` (e.g. `"qwen4-35b-a3b"`). */
  readonly installDirName?: string;
  /** GPU-resident working set bytes when Per-Layer Embeddings (PLE) stay CPU mmap'd. */
  readonly gpuResidentBytes?: number;
  /** CPU mmap'd Per-Layer Embedding (PLE) bytes excluded from GPU VRAM pressure. */
  readonly pleMmapBytes?: number;
  /** Whether Psionic performs/uses a disk-cached Q4 trunk repack (`repack-<sha256>.bin`) on load (`#14357`). */
  readonly repackPreset?: boolean;
  /** Active per-token weight traffic bytes (`B_step`) after Q4 trunk repacking (`#14357`). */
  readonly activeStepBytes?: number;
  /** Honest memory & KV-cache context tier summary surfaced in Desktop settings/diagnostics (`#14357`). */
  readonly kvCacheTierSummary?: string;
  /** Multi-shard split GGUF artifacts downloaded and SHA-256 verified atomically. */
  readonly shards?: readonly PsionicModelShard[];
  /** Content-addressed BEP 52 BitTorrent v2 swarm locator when indexed. */
  readonly swarm?: SwarmLocator;
}

export interface PsionicCompanionFile {
  readonly id: string;
  readonly name: string;
  readonly baseVariantId: string;
  readonly fileName: string;
  readonly downloadURL: string;
  readonly sourceURL: string;
  readonly bytes: number;
  readonly expectedBytes: number;
  /** Lowercase hex SHA-256 digest of the pinned companion artifact. */
  readonly sha256: string;
  readonly diskHeadroomBytes: number;
  readonly description: string;
  readonly optional: true;
  readonly modelFamily?: PsionicModelFamily;
  readonly installDirName?: string;
  /** Content-addressed BEP 52 BitTorrent v2 swarm locator when indexed. */
  readonly swarm?: SwarmLocator;
}

export const QWEN4_MODEL_DIR_NAME = "qwen4-35b-a3b";

export const QWEN4_35B_A3B_Q4KM: PsionicModelVariant = {
  id: "qwen4-35b-a3b-q4km",
  name: "Qwen4 35B-A3B (Q4_K_M)",
  shortLabel: "Q4_K_M · 256K kv_q8 (36 GB+ Mac / 24 GB CUDA)",
  architecture: "Qwen4 35B-A3B MoE + QSA + PLE (qwen4exp)",
  quantization: "Q4_K_M",
  fileName: "Qwen4-35B-A3B-Q4_K_M.gguf",
  downloadURL:
    "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/Qwen4-35B-A3B-Q4_K_M.gguf",
  expectedBytes: 36_007_915_136,
  sha256: "064e8f1ca0dd253ca8e6ee0120824aec43c005163654e69f7f770bf640197dea",
  diskHeadroomBytes: DEFAULT_DISK_HEADROOM_BYTES,
  minRamGB: 36,
  minVramGB: 24,
  sourceURL: "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF",
  isCustom: false,
  baseVariantId: null,
  requiresHFToken: false,
  httpRangeEnd: null,
  overlayKind: null,
  modelFamily: "qwen4-35b-a3b",
  installDirName: QWEN4_MODEL_DIR_NAME,
  gpuResidentBytes: 24_764_705_216,
  pleMmapBytes: 14_080_315_392,
  activeStepBytes: 2_410_000_000,
  kvCacheTierSummary:
    "256K kv_q8 default (~3.17 GiB KV · ~22.4 GiB on 24 GB CUDA / ~21.1 GiB wired on 36 GB+ Mac; up to 1M on 64 GB+ Mac / 48 GB+ CUDA)",
  swarm: {
    piecesRoot: "4689736b18cb45291bb85217a07074e5de390fe24843d8990f63da865063505f",
    infohashV2: "d30bc8b84bbc05d88bded31c856bb75260608c24f26e2ef253946a7f351ffa6c",
    repoInfohashV1: "89077c4a7360fefe0f96db2bf1b523f439237e6c",
  },
};

export const QWEN4_35B_A3B_IQ2XS_SHARDS: readonly PsionicModelShard[] = [
  {
    fileName: "Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf",
    downloadURL:
      "https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/main/UD-IQ2_XS/Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf",
    expectedBytes: 12_954_108_000,
    sha256: "cce1a248ac223b741c02c8acb73d50686ce45b9fd2f6ee803a97900217272569",
    swarm: {
      piecesRoot: "4ed7fffbcfad2109049cc95793d623f4616a538e3900d0d7421fc8d84ab7f3ac",
      infohashV2: "a70bc8803d3c66faea0e7fded0aa36fb9efcfa61523eeecc06fb1ff6c026560a",
      repoInfohashV1: "235f158a6f230d3447e7b7563e952997c712fccb",
      pathInRepoTorrent: "UD-IQ2_XS/Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf",
    },
  },
  {
    fileName: "Qwen4-35B-A3B-UD-IQ2_XS-00002-of-00002.gguf",
    downloadURL:
      "https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/main/UD-IQ2_XS/Qwen4-35B-A3B-UD-IQ2_XS-00002-of-00002.gguf",
    expectedBytes: 11_520_258_240,
    sha256: "419b93856e79a6f2338160d98d3b6b75042c57786af92c3010405b7b808dc4b4",
    swarm: {
      piecesRoot: "515358ea0b975c8e47799fd57e2ecf37415af42e80f3ce9062d6686d06b38636",
      infohashV2: "ced5a8635efbe5bcd2ba252d532de685e0f531e767475975054aee7b3bccf0a2",
      repoInfohashV1: "235f158a6f230d3447e7b7563e952997c712fccb",
      pathInRepoTorrent: "UD-IQ2_XS/Qwen4-35B-A3B-UD-IQ2_XS-00002-of-00002.gguf",
    },
  },
];

export const QWEN4_35B_A3B_IQ2XS: PsionicModelVariant = {
  id: "qwen4-35b-a3b-iq2xs",
  name: "Qwen4 35B-A3B (16 GB Fast Trunk-Repack · UD-IQ2_XS, 2 Shards)",
  shortLabel: "16 GB Fast Preset · UD-IQ2_XS + Q4 Trunk Repack (256K ctx, 24 GB Mac / 16 GB CUDA)",
  architecture: "Qwen4 35B-A3B MoE + QSA + PLE (qwen4exp)",
  quantization: "UD-IQ2_XS",
  fileName: "Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf",
  downloadURL: QWEN4_35B_A3B_IQ2XS_SHARDS[0]!.downloadURL,
  expectedBytes: 12_954_108_000 + 11_520_258_240,
  sha256: "cce1a248ac223b741c02c8acb73d50686ce45b9fd2f6ee803a97900217272569",
  diskHeadroomBytes: DEFAULT_DISK_HEADROOM_BYTES,
  minRamGB: 24,
  minVramGB: 16,
  sourceURL: "https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF",
  isCustom: false,
  baseVariantId: null,
  requiresHFToken: false,
  httpRangeEnd: null,
  overlayKind: null,
  modelFamily: "qwen4-35b-a3b",
  installDirName: QWEN4_MODEL_DIR_NAME,
  gpuResidentBytes: 12_943_101_440,
  pleMmapBytes: 11_520_258_048,
  repackPreset: true,
  activeStepBytes: 1_580_000_000,
  kvCacheTierSummary:
    "256K auto Hadamard q4_0 KV (~1.76 GiB KV · ~15.1 GiB VRAM on 16 GB CUDA) & kv_q8 on 24 GB+ Mac; disk-caches Q4 trunk repack",
  shards: QWEN4_35B_A3B_IQ2XS_SHARDS,
  swarm: QWEN4_35B_A3B_IQ2XS_SHARDS[0]!.swarm,
};

export const QWEN4_35B_A3B_Q8_0: PsionicModelVariant = {
  id: "qwen4-35b-a3b-q8_0",
  name: "Qwen4 35B-A3B (Q8_0)",
  shortLabel: "Q8_0 · 256K–1M kv_q8 (64 GB+ Mac / 48 GB CUDA)",
  architecture: "Qwen4 35B-A3B MoE + QSA + PLE (qwen4exp)",
  quantization: "Q8_0",
  fileName: "Qwen4-35B-A3B-Q8_0.gguf",
  downloadURL:
    "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/Qwen4-35B-A3B-Q8_0.gguf",
  expectedBytes: 59_402_710_432,
  sha256: "346e63634df663c8356105ced2f1df51d477f6327b7e5591fb293fca817d23b0",
  diskHeadroomBytes: DEFAULT_DISK_HEADROOM_BYTES,
  minRamGB: 64,
  minVramGB: 48,
  sourceURL: "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF",
  isCustom: false,
  baseVariantId: null,
  requiresHFToken: false,
  httpRangeEnd: null,
  overlayKind: null,
  modelFamily: "qwen4-35b-a3b",
  installDirName: QWEN4_MODEL_DIR_NAME,
  gpuResidentBytes: 41_104_179_200,
  pleMmapBytes: 18_298_531_232,
  kvCacheTierSummary: "256K–1M kv_q8 (64 GB+ Mac / 48 GB+ CUDA)",
  swarm: {
    piecesRoot: "5c1de0b2c4a16b99f494a74ac6c447ad42cf44483183b1d56de1a46e12fe79f1",
    infohashV2: "610136b0a1fd152d96436a8f40ad4ebf997cdc09b8a7ebdcfd9dc89eb5b630b5",
    repoInfohashV1: "89077c4a7360fefe0f96db2bf1b523f439237e6c",
  },
};

export const QWEN4_35B_A3B_CUSTOM: PsionicModelVariant = {
  id: "qwen4-35b-a3b-custom",
  name: "Custom Qwen4 35B-A3B GGUF",
  shortLabel: "Custom Qwen4 GGUF",
  architecture: "Qwen4 35B-A3B MoE + QSA + PLE (qwen4exp)",
  quantization: "Custom",
  fileName: "Custom-Qwen4-35B-A3B.gguf",
  downloadURL: "",
  expectedBytes: 0,
  sha256: "",
  diskHeadroomBytes: DEFAULT_DISK_HEADROOM_BYTES,
  minRamGB: 24,
  minVramGB: 16,
  sourceURL: "",
  isCustom: true,
  baseVariantId: null,
  requiresHFToken: false,
  httpRangeEnd: null,
  overlayKind: null,
  modelFamily: "qwen4-35b-a3b",
  installDirName: QWEN4_MODEL_DIR_NAME,
};

export const INKLING_MODEL_CATALOG: readonly PsionicModelVariant[] = [
  INKLING_2_MINI_IQ4_NL,
  INKLING_2_MINI_UNCENSORED_LORA,
  INKLING_2_MINI_UNCENSORED_MAPLE,
  INKLING_2_MINI_UNCENSORED_Q4K,
  INKLING_2_MINI_UNCENSORED_IQ3S,
  INKLING_2_MINI_UNCENSORED_IQ2M,
  INKLING_2_MINI_ABLITERATED_MIX16G,
  INKLING_2_MINI_ABLITERATED_MIX12G,
  INKLING_2_MINI_CUSTOM,
];

export const QWEN4_MODEL_CATALOG: readonly PsionicModelVariant[] = [
  QWEN4_35B_A3B_Q4KM,
  QWEN4_35B_A3B_IQ2XS,
  QWEN4_35B_A3B_Q8_0,
  QWEN4_35B_A3B_CUSTOM,
];

export const PSIONIC_MODEL_CATALOG: readonly PsionicModelVariant[] = [
  ...INKLING_MODEL_CATALOG,
  ...QWEN4_MODEL_CATALOG,
];

export const DSPARK_MTP_COMPANION: PsionicCompanionFile = AGENT_DSPARK_MTP_COMPANION;

/** Optional Qwen4 Multi-Token Prediction speculative draft head stored in `~/.openagents/models/qwen4-35b-a3b/`. */
export const QWEN4_MTP_Q4KM_COMPANION: PsionicCompanionFile = {
  id: "qwen4-mtp-q4km",
  name: "Qwen4 MTP Speculative Drafter (Q4_K_M)",
  baseVariantId: QWEN4_35B_A3B_Q4KM.id,
  fileName: "mtp-Qwen4-35B-A3B-Q4_K_M.gguf",
  downloadURL:
    "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/mtp-Qwen4-35B-A3B-Q4_K_M.gguf",
  sourceURL: "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF",
  bytes: 1_288_913_120,
  expectedBytes: 1_288_913_120,
  sha256: "f77f351497d0f9143b8164a20170468715b77265370f75b5bc06e08c78e54330",
  diskHeadroomBytes: DEFAULT_DISK_HEADROOM_BYTES,
  description: "Optional Qwen4 Multi-Token Prediction draft head for faster decoding (+1.20 GiB)",
  optional: true,
  modelFamily: "qwen4-35b-a3b",
  installDirName: QWEN4_MODEL_DIR_NAME,
  swarm: {
    piecesRoot: "4d06425f0391074edcda95813bc2acbfecf78e1f8c82241cda0ee5b9a7b51a64",
    infohashV2: "a47f5e8f6137ac17df9a5563a60acf0561debee22b714989bc269fb03b13e7c0",
    repoInfohashV1: "89077c4a7360fefe0f96db2bf1b523f439237e6c",
  },
};

/** Optional Qwen4 BF16 multimodal vision projector stored in `~/.openagents/models/qwen4-35b-a3b/`. */
export const QWEN4_MMPROJ_BF16_COMPANION: PsionicCompanionFile = {
  id: "qwen4-mmproj-bf16",
  name: "Qwen4 Vision Projector (BF16)",
  baseVariantId: QWEN4_35B_A3B_Q4KM.id,
  fileName: "mmproj-Qwen4-35B-A3B-BF16.gguf",
  downloadURL:
    "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/mmproj-Qwen4-35B-A3B-BF16.gguf",
  sourceURL: "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF",
  bytes: 902_822_368,
  expectedBytes: 902_822_368,
  sha256: "1beaf1fe78ba5a6adfbcf3dd58e40997562f015bb1c126253d55fd11f4d186ab",
  diskHeadroomBytes: DEFAULT_DISK_HEADROOM_BYTES,
  description:
    "Optional Qwen4 BF16 multimodal vision projector for image attachments (0.84 GiB on-demand, 0 MiB steady VRAM)",
  optional: true,
  modelFamily: "qwen4-35b-a3b",
  installDirName: QWEN4_MODEL_DIR_NAME,
  swarm: {
    piecesRoot: "8cbcb29f06a16393ef8faa1053915510dc9af3b0c601e3c8893da28684322d45",
    infohashV2: "22a90b7e0be2ddae22ec942c591fb09fc2296a442c76d302201cc5f35bb1da69",
    repoInfohashV1: "89077c4a7360fefe0f96db2bf1b523f439237e6c",
  },
};

export const QWEN4_COMPANIONS: readonly PsionicCompanionFile[] = [
  QWEN4_MTP_Q4KM_COMPANION,
  QWEN4_MMPROJ_BF16_COMPANION,
];

export const PSIONIC_COMPANION_CATALOG: readonly PsionicCompanionFile[] = [
  DSPARK_MTP_COMPANION,
  ...QWEN4_COMPANIONS,
];

export function resolveVariantModelFamily(
  variant: Pick<PsionicModelVariant, "id" | "modelFamily"> | undefined | null,
): PsionicModelFamily {
  if (!variant) return "inkling-2-mini";
  if (variant.modelFamily) return variant.modelFamily;
  return variant.id.startsWith("qwen4-") ? "qwen4-35b-a3b" : "inkling-2-mini";
}

export function getVariantById(
  id: string,
  catalog: readonly PsionicModelVariant[] = PSIONIC_MODEL_CATALOG,
): PsionicModelVariant | undefined {
  return catalog.find((entry) => entry.id === id);
}

export function getCompanionById(
  id: string,
  companions: readonly PsionicCompanionFile[] = PSIONIC_COMPANION_CATALOG,
): PsionicCompanionFile | undefined {
  return companions.find((entry) => entry.id === id);
}

export function isOverlayVariant(variant: PsionicModelVariant): boolean {
  return variant.baseVariantId !== null;
}

export function getBaseVariant(
  variant: PsionicModelVariant,
  catalog: readonly PsionicModelVariant[] = PSIONIC_MODEL_CATALOG,
): PsionicModelVariant {
  if (!variant.baseVariantId) {
    return variant;
  }
  const base = getVariantById(variant.baseVariantId, catalog);
  if (!base) {
    throw new Error(
      `Overlay variant "${variant.id}" references unknown base variant "${variant.baseVariantId}"`,
    );
  }
  return base;
}

/**
 * Selects the recommended Qwen4-35B-A3B variant for the host's hardware using PLE-aware thresholds:
 * - CUDA: >= 48 GB VRAM -> Q8_0, >= 24 GB VRAM -> Q4_K_M (23.06 GiB GPU-resident), >= 16 GB VRAM -> UD-IQ2_XS (12.05 GiB GPU-resident).
 * - macOS Metal: >= 64 GB RAM -> Q4_K_M (or Q8_0 on >= 96 GB), >= 36 GB RAM -> Q4_K_M, >= 24 GB RAM -> UD-IQ2_XS.
 */
export function selectDefaultQwen4Variant(
  input: DefaultVariantSelectionInput,
): PsionicModelVariant {
  const cudaVramGB = input.cudaVramGB ?? 0;
  if (input.platform !== "darwin" && cudaVramGB > 0) {
    if (cudaVramGB >= 48 && input.ramGB >= 64) {
      return QWEN4_35B_A3B_Q8_0;
    }
    if (cudaVramGB >= 24 && input.ramGB >= 36) {
      return QWEN4_35B_A3B_Q4KM;
    }
    return QWEN4_35B_A3B_IQ2XS;
  }
  if (input.ramGB >= 96) {
    return QWEN4_35B_A3B_Q8_0;
  }
  if (input.ramGB >= 36) {
    return QWEN4_35B_A3B_Q4KM;
  }
  return QWEN4_35B_A3B_IQ2XS;
}

export interface SelectRecommendedLocalVariantOptions {
  /** Minimum context length required for full-tier Qwen4 selection (defaults to `65_536` / `64K`). */
  readonly contextFloorTokens?: number | undefined;
  /** Optional explicit usable GPU memory override in bytes. */
  readonly usableDeviceBytes?: number | undefined;
  /** Optional explicit free disk space override in bytes. */
  readonly freeDiskBytes?: number | undefined;
  /** Include variants that require a Hugging Face token (defaults to `false`). */
  readonly includeAuthRequired?: boolean | undefined;
  /** Skip free-disk capacity gating (defaults to `false`). */
  readonly ignoreDiskSpace?: boolean | undefined;
  /** Optional extra KV-cache byte estimator when `contextFloorTokens > 65_536`. */
  readonly estimateExtraContextBytes?:
    | ((variant: PsionicModelVariant, contextFloorTokens: number) => number)
    | undefined;
}

const CATALOG_GIB = 1024 ** 3;
const CATALOG_MIB = 1024 * 1024;
const DEFAULT_QWEN4_CONTEXT_FLOOR_TOKENS = 65_536;
const QWEN4_QSA_KV_BYTES_PER_TOKEN = 24 * 1024;

function variantCapabilityRank(variant: PsionicModelVariant): number {
  switch (variant.id) {
    case QWEN4_35B_A3B_Q8_0.id:
      return 100;
    case QWEN4_35B_A3B_Q4KM.id:
      return 90;
    case QWEN4_35B_A3B_IQ2XS.id:
      return 80;
    case INKLING_2_MINI_IQ4_NL.id:
      return 60;
    case INKLING_2_MINI_UNCENSORED_Q4K.id:
      return 55;
    case INKLING_2_MINI_UNCENSORED_IQ3S.id:
      return 50;
    case INKLING_2_MINI_UNCENSORED_IQ2M.id:
      return 45;
    default:
      return resolveVariantModelFamily(variant) === "qwen4-35b-a3b" ? 75 : 40;
  }
}

function resolveUsableDeviceBudgetForSelection(hwReport: PsionicHardwareReport): {
  readonly supportedBackend: boolean;
  readonly usableDeviceBytes: number;
  readonly effectiveCudaGB: number;
  readonly isUnifiedCuda: boolean;
} {
  if (hwReport.platform === "darwin") {
    if (hwReport.arch !== "arm64") {
      return {
        supportedBackend: false,
        usableDeviceBytes: 0,
        effectiveCudaGB: 0,
        isUnifiedCuda: false,
      };
    }
    const sysConsistent =
      hwReport.systemRamMB > 0 &&
      Math.round(hwReport.systemRamMB / 1024) === hwReport.systemRamGB;
    const sysRamMB = sysConsistent ? hwReport.systemRamMB : hwReport.systemRamGB * 1024;
    const wsMB =
      sysConsistent && hwReport.workingSetMB > 0
        ? hwReport.workingSetMB
        : Math.round(sysRamMB * 0.75);
    return {
      supportedBackend: true,
      usableDeviceBytes: Math.max(0, wsMB * CATALOG_MIB),
      effectiveCudaGB: 0,
      isUnifiedCuda: false,
    };
  }

  if (hwReport.backend !== "cuda" || hwReport.cudaDriverFloorOk === false) {
    return {
      supportedBackend: false,
      usableDeviceBytes: 0,
      effectiveCudaGB: 0,
      isUnifiedCuda: false,
    };
  }

  const nonIgpu = (hwReport.devices ?? []).filter((d) => !d.integratedIgpu);
  const primaryCuda = nonIgpu.find((d) => d.vendor === "nvidia") ?? null;
  if (
    primaryCuda?.diagnosticCode === "driver_too_old" ||
    primaryCuda?.diagnosticCode === "windows_driver_update_required"
  ) {
    return {
      supportedBackend: false,
      usableDeviceBytes: 0,
      effectiveCudaGB: 0,
      isUnifiedCuda: false,
    };
  }

  const isUnifiedCuda =
    hwReport.unifiedMemory === true ||
    primaryCuda?.memoryType === "unified" ||
    (hwReport.arch === "arm64" &&
      hwReport.gpuVramTotalMB <= 0 &&
      hwReport.gpuVramTotalGB <= 0 &&
      (hwReport.systemRamMB > 0 || hwReport.systemRamGB > 0));

  if (isUnifiedCuda) {
    const sysRamMB =
      hwReport.systemRamMB > 0 ? hwReport.systemRamMB : Math.max(0, hwReport.systemRamGB * 1024);
    const wsMB =
      hwReport.workingSetMB > 0 ? hwReport.workingSetMB : Math.round(sysRamMB * 0.75);
    return {
      supportedBackend: true,
      usableDeviceBytes: Math.max(0, wsMB * CATALOG_MIB),
      effectiveCudaGB: Math.round(wsMB / 1024),
      isUnifiedCuda: true,
    };
  }

  const mbMatchesGb =
    hwReport.gpuVramTotalMB > 0 &&
    Math.round(hwReport.gpuVramTotalMB / 1024) === hwReport.gpuVramTotalGB;
  const vramTotalBytes = mbMatchesGb
    ? hwReport.gpuVramTotalMB * CATALOG_MIB
    : Math.max(0, hwReport.gpuVramTotalGB * CATALOG_GIB);
  const displayMargin =
    vramTotalBytes > 0 ? Math.max(256 * CATALOG_MIB, Math.round(vramTotalBytes * 0.03)) : 0;
  const uncontendedCap = Math.max(0, vramTotalBytes - displayMargin);
  const vramFreeBytes =
    mbMatchesGb && hwReport.gpuVramFreeMB > 0
      ? Math.min(vramTotalBytes, hwReport.gpuVramFreeMB * CATALOG_MIB)
      : mbMatchesGb && primaryCuda && primaryCuda.vramTotalMB > 0
        ? Math.min(vramTotalBytes, Math.max(0, primaryCuda.vramFreeMB) * CATALOG_MIB)
        : uncontendedCap;

  return {
    supportedBackend: true,
    usableDeviceBytes: Math.max(0, Math.min(vramFreeBytes, uncontendedCap)),
    effectiveCudaGB: hwReport.gpuVramTotalGB,
    isUnifiedCuda: false,
  };
}

function maxQwen4CtxForSelection(
  hwReport: PsionicHardwareReport,
  effectiveCudaGB: number,
): number {
  if (hwReport.platform === "darwin") {
    if (hwReport.systemRamGB >= 64) return 1_048_576;
    if (hwReport.systemRamGB >= 36) return 262_144;
    if (hwReport.systemRamGB >= 24) return 131_072;
    return 65_536;
  }
  if (effectiveCudaGB >= 48) return 1_048_576;
  if (effectiveCudaGB >= 24) return 262_144;
  if (effectiveCudaGB >= 16) return 131_072;
  return 65_536;
}

/**
 * Deterministically picks the highest-capability standalone local variant fitting
 * `usableDeviceBytes` and `freeDiskBytes - diskHeadroomBytes` at a `65,536` (`64K`) context floor (#14360):
 * - `Q8_0` on `64G+` Mac / `48G+` CUDA
 * - `Q4_K_M` on `36G+` Mac / `24G+` CUDA
 * - `UD-IQ2_XS` on `24G+` Mac / `16G+` CUDA
 * - `Inkling 2 Mini` compact tier on `12–20G` Mac / `8–12G` CUDA
 * Returns `null` when the host GPU/RAM or free disk space cannot fit any catalog variant.
 */
export function selectRecommendedLocalVariant(
  hwReport: PsionicHardwareReport,
  catalog: readonly PsionicModelVariant[] = PSIONIC_MODEL_CATALOG,
  opts: SelectRecommendedLocalVariantOptions = {},
): PsionicModelVariant | null {
  const budget = resolveUsableDeviceBudgetForSelection(hwReport);
  if (!budget.supportedBackend) {
    return null;
  }

  const usableDeviceBytes = opts.usableDeviceBytes ?? budget.usableDeviceBytes;
  if (usableDeviceBytes <= 0) {
    return null;
  }

  const freeDiskBytes = opts.freeDiskBytes ?? hwReport.freeDiskBytes;
  const contextFloor = opts.contextFloorTokens ?? DEFAULT_QWEN4_CONTEXT_FLOOR_TOKENS;
  const includeAuth = opts.includeAuthRequired === true;

  const candidates = catalog
    .filter(
      (v) =>
        !v.isCustom &&
        v.baseVariantId === null &&
        v.expectedBytes > 0 &&
        (includeAuth || !v.requiresHFToken),
    )
    .sort((a, b) => {
      const rankDiff = variantCapabilityRank(b) - variantCapabilityRank(a);
      if (rankDiff !== 0) return rankDiff;
      const aFootprint = a.gpuResidentBytes ?? a.expectedBytes;
      const bFootprint = b.gpuResidentBytes ?? b.expectedBytes;
      return bFootprint - aFootprint;
    });

  const maxQwenCtx = maxQwen4CtxForSelection(hwReport, budget.effectiveCudaGB);

  for (const variant of candidates) {
    if (!opts.ignoreDiskSpace) {
      const availableForWeights = freeDiskBytes - variant.diskHeadroomBytes;
      if (availableForWeights < variant.expectedBytes) {
        continue;
      }
    }

    const family = resolveVariantModelFamily(variant);
    if (family === "qwen4-35b-a3b") {
      if (contextFloor > maxQwenCtx) {
        continue;
      }
      if (hwReport.platform === "darwin") {
        if (hwReport.systemRamGB < variant.minRamGB) {
          continue;
        }
      } else {
        if (budget.effectiveCudaGB < variant.minVramGB) {
          continue;
        }
        if (
          !budget.isUnifiedCuda &&
          variant.pleMmapBytes !== undefined &&
          variant.pleMmapBytes > 0 &&
          hwReport.systemRamGB > 0
        ) {
          const minHostRamForPleGB = Math.ceil(variant.pleMmapBytes / CATALOG_GIB) + 4;
          if (hwReport.systemRamGB < minHostRamForPleGB) {
            continue;
          }
        }
      }

      const baseResidentBytes =
        variant.gpuResidentBytes && variant.gpuResidentBytes > 0
          ? variant.gpuResidentBytes
          : variant.expectedBytes;
      const extraKvBytes =
        contextFloor > DEFAULT_QWEN4_CONTEXT_FLOOR_TOKENS
          ? (opts.estimateExtraContextBytes?.(variant, contextFloor) ??
            Math.ceil(
              (contextFloor - DEFAULT_QWEN4_CONTEXT_FLOOR_TOKENS) * QWEN4_QSA_KV_BYTES_PER_TOKEN,
            ))
          : 0;
      if (baseResidentBytes + extraKvBytes > usableDeviceBytes) {
        continue;
      }
      return variant;
    }

    // Compact tier (Inkling 2 Mini): max context is 65,536
    if (opts.contextFloorTokens !== undefined && opts.contextFloorTokens > 65_536) {
      continue;
    }

    if (hwReport.platform === "darwin") {
      if (hwReport.systemRamGB < variant.minRamGB) {
        continue;
      }
      const requiredMetalBytes = Math.min(
        variant.expectedBytes,
        Math.max(1, variant.minRamGB - 4) * CATALOG_GIB,
      );
      if (requiredMetalBytes > usableDeviceBytes) {
        continue;
      }
      return variant;
    }

    if (budget.effectiveCudaGB < variant.minVramGB) {
      continue;
    }
    const requiredCudaBytes = Math.max(1, variant.minVramGB - 1) * CATALOG_GIB;
    if (requiredCudaBytes > usableDeviceBytes) {
      continue;
    }
    return variant;
  }

  return null;
}
