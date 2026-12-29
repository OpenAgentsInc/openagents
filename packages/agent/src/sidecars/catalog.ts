// Firm reason: 6 (Canonical Psionic Inkling 2 Mini & Qwen4-35B-A3B model catalog in @openagentsinc/agent #14337 #14499)

export interface PsionicHardwareSelectionDevice {
  readonly vendor?: string | null | undefined;
  readonly integratedIgpu?: boolean | null | undefined;
  readonly diagnosticCode?: string | null | undefined;
  readonly memoryType?: string | null | undefined;
  readonly vramTotalMB: number;
  readonly vramFreeMB: number;
}

export interface PsionicHardwareSelectionReport {
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly backend: string;
  readonly systemRamGB: number;
  readonly systemRamMB: number;
  readonly workingSetMB: number;
  readonly gpuVramTotalGB: number;
  readonly gpuVramTotalMB: number;
  readonly gpuVramFreeMB: number;
  readonly freeDiskBytes: number;
  readonly unifiedMemory?: boolean | undefined;
  readonly cudaDriverFloorOk?: boolean | undefined;
  readonly devices?: readonly PsionicHardwareSelectionDevice[] | undefined;
}

export type PsionicOverlayKind = "lora" | "maple";

export {
  QWEN4_Q4C1_6B_RUST_SPEC,
  QWEN4_Q4C1_6B_SQL_OPS_SPEC,
  QWEN4_Q4C1_6B_TS_PYTHON_SPEC,
  QWEN4_Q4C1_CARTRIDGE_CATALOG,
  type Q4c1CartridgeCatalogSpec,
  type Q4c1WorkspaceProfile,
  type Qwen4ExecutionTierSelection,
} from "./catalogQ4c1.ts";
import {
  selectQwen4ExecutionTierWithCatalog,
  type Q4c1WorkspaceProfile,
  type Qwen4ExecutionTierSelection,
} from "./catalogQ4c1.ts";

export interface SwarmLocator {
  /** BEP 52 32-byte Merkle root over 16 KiB SHA-256 blocks (64 lowercase hex). */
  readonly piecesRoot: string;
  /** Single-file per-file torrent v2 infohash (`urn:btmh:1220<infohashV2>`, 64 lowercase hex). */
  readonly infohashV2?: string;
  /** Optional hybrid repo torrent v1 infohash (`urn:btih:<infohashV1>`, 40 lowercase hex). */
  readonly repoInfohashV1?: string;
  /** Relative path inside the repo hybrid torrent when different from `fileName`. */
  readonly pathInRepoTorrent?: string;
}

export const DEFAULT_DISK_HEADROOM_BYTES = 512 * 1024 * 1024;
export const INKLING_DEFAULT_LOOPS = 3;

export const INKLING_2_MINI_IQ4_NL: PsionicModelVariant = {
  id: "inkling-2-mini",
  name: "Inkling 2 Mini (IQ4_NL)",
  shortLabel: "IQ4_NL (32 GB Mac / 8 GB CUDA)",
  architecture: "Inkling 2 Mini 26.4B MoE / 3.4B active, 3x looped",
  quantization: "IQ4_NL",
  fileName: "Inkling-2-Mini-IQ4_NL.gguf",
  downloadURL:
    "https://huggingface.co/ggml-org/Inkling-2-Mini-GGUF/resolve/main/Inkling-2-Mini-IQ4_NL.gguf",
  expectedBytes: 17_627_940_768,
  sha256: "cbdf3fa9dc50a4124977980f37da4f1fa764b0cfe800d275cd43d26ce2a81af4",
  diskHeadroomBytes: DEFAULT_DISK_HEADROOM_BYTES,
  minRamGB: 32,
  minVramGB: 8,
  sourceURL: "https://huggingface.co/ggml-org/Inkling-2-Mini-GGUF",
  isCustom: false,
  baseVariantId: null,
  requiresHFToken: false,
  httpRangeEnd: null,
  overlayKind: null,
  swarm: {
    piecesRoot: "df73a7d7d3d31c69e89d164170d70f5b92bf5a716b81ffe3b6480e48d0daade5",
    infohashV2: "d42ed89f2fcc53c10eb110b9f240b3a651f45c0ecf316181e31a040a73744727",
    repoInfohashV1: "f836c5b0f2c651753dfffcc0ee749b868ea05cd6",
    pathInRepoTorrent: "Inkling-2-Mini-OBLITERATED-prefill-IQ4_NL.gguf",
  },
};

export const INKLING_2_MINI_UNCENSORED_LORA: PsionicModelVariant = {
  id: "inkling-2-mini-uncensored-lora",
  name: "Inkling 2 Mini Uncensored (LoRA)",
  shortLabel: "Uncensored LoRA (+44 MB)",
  architecture: "Inkling 2 Mini 26.4B MoE + Uncensored LoRA overlay",
  quantization: "IQ4_NL + LoRA",
  fileName: "Inkling-2-Mini-Uncensored-LoRA.gguf",
  downloadURL:
    "https://huggingface.co/AtomicChat/Inkling-2-Mini-Uncensored-GGUF/resolve/main/Inkling-2-Mini-Uncensored-LoRA.gguf",
  expectedBytes: 43_805_184,
  sha256: "42914b85c874e7fe249e93f0ac6e8abf08dc0bdf32aa1ec46c72714e64808f12",
  diskHeadroomBytes: DEFAULT_DISK_HEADROOM_BYTES,
  minRamGB: 32,
  minVramGB: 8,
  sourceURL: "https://huggingface.co/AtomicChat/Inkling-2-Mini-Uncensored-GGUF",
  isCustom: false,
  baseVariantId: "inkling-2-mini",
  requiresHFToken: false,
  httpRangeEnd: null,
  overlayKind: "lora",
  swarm: {
    piecesRoot: "e698f6bf6b62b990c19047495b100b0049e645701b3ac8e7eca4d746e9fa6ce9",
    infohashV2: "b8d92ba54506a467f8f6aef7d5dfe8666397bb1c5de214ad1dc21cb783274c2a",
    repoInfohashV1: "8cebbfb0e2efe14428f79d426389386809beff57",
  },
};

export const INKLING_2_MINI_UNCENSORED_MAPLE: PsionicModelVariant = {
  id: "inkling-2-mini-uncensored-maple",
  name: "Inkling 2 Mini Uncensored (Maple Attention)",
  shortLabel: "Uncensored Maple (+2.3 GB)",
  architecture: "Inkling 2 Mini 26.4B MoE + Maple Attention overlay",
  quantization: "IQ4_NL + Maple",
  fileName: "Inkling-2-Mini-Uncensored-Maple-Attn.safetensors",
  downloadURL:
    "https://huggingface.co/AtomicChat/Inkling-2-Mini-Uncensored-GGUF/resolve/main/Inkling-2-Mini-Uncensored-Maple-Attn.safetensors",
  expectedBytes: 2_287_385_184,
  sha256: "de1ab65c04db287320bdda55f6fb070cecf2e6a589870f08c48a65fac41e03fe",
  diskHeadroomBytes: DEFAULT_DISK_HEADROOM_BYTES,
  minRamGB: 32,
  minVramGB: 8,
  sourceURL: "https://huggingface.co/AtomicChat/Inkling-2-Mini-Uncensored-GGUF",
  isCustom: false,
  baseVariantId: "inkling-2-mini",
  requiresHFToken: false,
  httpRangeEnd: 2_287_385_183,
  overlayKind: "maple",
};

export const INKLING_2_MINI_UNCENSORED_Q4K: PsionicModelVariant = {
  id: "inkling-2-mini-uncensored-q4k",
  name: "Inkling 2 Mini Uncensored (AD-Q4_K)",
  shortLabel: "AD-Q4_K (24 GB Mac / 8 GB CUDA)",
  architecture: "Inkling 2 Mini 26.4B MoE / 3.4B active, 3x looped",
  quantization: "AD-Q4_K",
  fileName: "Inkling-2-Mini-Uncensored-AD-Q4_K.gguf",
  downloadURL:
    "https://huggingface.co/AtomicChat/Inkling-2-Mini-Uncensored-GGUF/resolve/main/Inkling-2-Mini-Uncensored-AD-Q4_K.gguf",
  expectedBytes: 16_525_559_776,
  sha256: "36e99f1f56ca33cb356f19d7e3822938f65af1cde978ad13170238928d4c955f",
  diskHeadroomBytes: DEFAULT_DISK_HEADROOM_BYTES,
  minRamGB: 24,
  minVramGB: 8,
  sourceURL: "https://huggingface.co/AtomicChat/Inkling-2-Mini-Uncensored-GGUF",
  isCustom: false,
  baseVariantId: null,
  requiresHFToken: false,
  httpRangeEnd: null,
  overlayKind: null,
  swarm: {
    piecesRoot: "b34af5ca1dbd7d1da80f43b1d8daa84752dbc22d3edc538ceb35b4d3034b25a9",
    infohashV2: "7bd0deeda4cb5707672b8e696c427e10c8322bae8c56b416ff1fd32b68335351",
    repoInfohashV1: "a5515ecc7c094aaa6db7713e40e314942754211e",
  },
};

export const INKLING_2_MINI_UNCENSORED_IQ3S: PsionicModelVariant = {
  id: "inkling-2-mini-uncensored-iq3s",
  name: "Inkling 2 Mini Uncensored (AD-IQ3_S)",
  shortLabel: "AD-IQ3_S (16 GB Mac / 8 GB CUDA)",
  architecture: "Inkling 2 Mini 26.4B MoE / 3.4B active, 3x looped",
  quantization: "AD-IQ3_S",
  fileName: "Inkling-2-Mini-Uncensored-AD-IQ3_S.gguf",
  downloadURL:
    "https://huggingface.co/AtomicChat/Inkling-2-Mini-Uncensored-GGUF/resolve/main/Inkling-2-Mini-Uncensored-AD-IQ3_S.gguf",
  expectedBytes: 13_340_510_176,
  sha256: "23a8e6792481b6f1d0ebad51399e9ee2a2c2be8525b09ed1ae6737811159f892",
  diskHeadroomBytes: DEFAULT_DISK_HEADROOM_BYTES,
  minRamGB: 16,
  minVramGB: 8,
  sourceURL: "https://huggingface.co/AtomicChat/Inkling-2-Mini-Uncensored-GGUF",
  isCustom: false,
  baseVariantId: null,
  requiresHFToken: false,
  httpRangeEnd: null,
  overlayKind: null,
  swarm: {
    piecesRoot: "974900333e1aa6657b1829867a439b8ed47ddb93c4ef981f55d28d30de796094",
    infohashV2: "1cafe11e08e251017b5e8cfdfca6f2ea20673d6cc2f6f76a5bcd957ad754ed85",
    repoInfohashV1: "94f6463c230205ae11388375f0691c6b98dec04e",
  },
};

export const INKLING_2_MINI_UNCENSORED_IQ2M: PsionicModelVariant = {
  id: "inkling-2-mini-uncensored-iq2m",
  name: "Inkling 2 Mini Uncensored (AD-IQ2_M)",
  shortLabel: "AD-IQ2_M (12 GB Mac / 8 GB CUDA)",
  architecture: "Inkling 2 Mini 26.4B MoE / 3.4B active, 3x looped",
  quantization: "AD-IQ2_M",
  fileName: "Inkling-2-Mini-Uncensored-AD-IQ2_M.gguf",
  downloadURL:
    "https://huggingface.co/AtomicChat/Inkling-2-Mini-Uncensored-GGUF/resolve/main/Inkling-2-Mini-Uncensored-AD-IQ2_M.gguf",
  expectedBytes: 8_665_091_680,
  sha256: "fca99d488bff5d401c8bc6b0110c5377c743f0ffb3a6d19c1ae4a3b9071fa2cd",
  diskHeadroomBytes: DEFAULT_DISK_HEADROOM_BYTES,
  minRamGB: 12,
  minVramGB: 8,
  sourceURL: "https://huggingface.co/AtomicChat/Inkling-2-Mini-Uncensored-GGUF",
  isCustom: false,
  baseVariantId: null,
  requiresHFToken: false,
  httpRangeEnd: null,
  overlayKind: null,
  swarm: {
    piecesRoot: "e69473dc1bda88b311719332fe2ee05d4fc0b192e7a7d676a784dc9d0401a50a",
    infohashV2: "9cb0c25a55f31c1b3660f6d125e88f91418464fffb699bd4e405eca33268427e",
    repoInfohashV1: "bfe5f7741affe53f8883542f1790b5ddb2a70d63",
  },
};

export const INKLING_2_MINI_ABLITERATED_MIX16G: PsionicModelVariant = {
  id: "inkling-2-mini-abliterated-mix16g",
  name: "Inkling 2 Mini Abliterated (Mix-16G)",
  shortLabel: "Mix-16G (24 GB Mac / 8 GB CUDA)",
  architecture: "Inkling 2 Mini 26.4B MoE / 3.4B active, 3x looped",
  quantization: "Mix-16G",
  fileName: "Inkling-2-Mini-abliterated-Mix-16G.gguf",
  downloadURL:
    "https://huggingface.co/orcarouter/Inkling-2-Mini-abliterated-GGUF/resolve/main/Inkling-2-Mini-abliterated-Mix-16G.gguf",
  expectedBytes: 15_721_831_424,
  sha256: "",
  diskHeadroomBytes: DEFAULT_DISK_HEADROOM_BYTES,
  minRamGB: 24,
  minVramGB: 8,
  sourceURL: "https://huggingface.co/orcarouter/Inkling-2-Mini-abliterated-GGUF",
  isCustom: false,
  baseVariantId: null,
  requiresHFToken: true,
  httpRangeEnd: null,
  overlayKind: null,
};

export const INKLING_2_MINI_ABLITERATED_MIX12G: PsionicModelVariant = {
  id: "inkling-2-mini-abliterated-mix12g",
  name: "Inkling 2 Mini Abliterated (Mix-12G)",
  shortLabel: "Mix-12G (16 GB Mac / 8 GB CUDA)",
  architecture: "Inkling 2 Mini 26.4B MoE / 3.4B active, 3x looped",
  quantization: "Mix-12G",
  fileName: "Inkling-2-Mini-abliterated-Mix-12G.gguf",
  downloadURL:
    "https://huggingface.co/orcarouter/Inkling-2-Mini-abliterated-GGUF/resolve/main/Inkling-2-Mini-abliterated-Mix-12G.gguf",
  expectedBytes: 11_634_058_560,
  sha256: "",
  diskHeadroomBytes: DEFAULT_DISK_HEADROOM_BYTES,
  minRamGB: 16,
  minVramGB: 8,
  sourceURL: "https://huggingface.co/orcarouter/Inkling-2-Mini-abliterated-GGUF",
  isCustom: false,
  baseVariantId: null,
  requiresHFToken: true,
  httpRangeEnd: null,
  overlayKind: null,
};

export const INKLING_2_MINI_CUSTOM: PsionicModelVariant = {
  id: "inkling-2-mini-custom",
  name: "Custom Inkling 2 Mini GGUF",
  shortLabel: "Custom GGUF",
  architecture: "Inkling 2 Mini 26.4B MoE / 3.4B active, 3x looped",
  quantization: "Custom",
  fileName: "Custom-Inkling-2-Mini.gguf",
  downloadURL: "",
  expectedBytes: 0,
  sha256: "",
  diskHeadroomBytes: DEFAULT_DISK_HEADROOM_BYTES,
  minRamGB: 12,
  minVramGB: 8,
  sourceURL: "",
  isCustom: true,
  baseVariantId: null,
  requiresHFToken: false,
  httpRangeEnd: null,
  overlayKind: null,
};


const AGENT_DSPARK_MTP_COMPANION: PsionicCompanionFile = {
  id: "dspark-mtp",
  name: "DSpark Speculative Drafter",
  baseVariantId: INKLING_2_MINI_IQ4_NL.id,
  fileName: "mtp.safetensors",
  downloadURL:
    "https://huggingface.co/thinkingmachines/Inkling-2-Mini/resolve/main/mtp.safetensors",
  sourceURL: "https://huggingface.co/thinkingmachines/Inkling-2-Mini",
  bytes: 635_801_416,
  expectedBytes: 635_801_416,
  sha256: "7c3b651317f01f73bcf4e1dceba66ef8b7e1a1eac6bc171e882e690a4b10a1d2",
  diskHeadroomBytes: DEFAULT_DISK_HEADROOM_BYTES,
  description: "Optional DSpark MTP speculative draft head for Inkling 2 Mini (+640 MB)",
  optional: true,
  swarm: {
    piecesRoot: "f8083d88c1a509c0a7b6b82a9d9a2ee90eec87eaba873fd53b8df4a8a929901b",
    infohashV2: "70d5f2014a192ce27f0a266f096401748d5407f856d2868e55dccaec59aa551b",
    repoInfohashV1: "e9e45fb00d9f78d14b1f479d097a30db8e655404",
  },
};

export interface DefaultVariantSelectionInput {
  platform?: NodeJS.Platform;
  ramGB: number;
  cudaVramGB?: number;
}

/**
 * Selects the recommended Inkling 2 Mini variant for the host's hardware:
 * - CUDA with >= 8 GB VRAM defaults to IQ4_NL (full quality via CUDA offload).
 * - macOS (or non-CUDA) steps down by RAM: 32 -> IQ4_NL, 24 -> AD-Q4_K, 16 -> AD-IQ3_S, 12 -> AD-IQ2_M.
 */
export function selectDefaultVariant(
  input: DefaultVariantSelectionInput,
): PsionicModelVariant {
  const cudaVramGB = input.cudaVramGB ?? 0;
  if (input.platform !== "darwin" && cudaVramGB >= 8) {
    return INKLING_2_MINI_IQ4_NL;
  }
  if (input.ramGB >= 32) {
    return INKLING_2_MINI_IQ4_NL;
  }
  if (input.ramGB >= 24) {
    return INKLING_2_MINI_UNCENSORED_Q4K;
  }
  if (input.ramGB >= 16) {
    return INKLING_2_MINI_UNCENSORED_IQ3S;
  }
  return INKLING_2_MINI_UNCENSORED_IQ2M;
}


export type PsionicModelFamily =
  | "inkling-2-mini"
  | "qwen4-35b-a3b"
  | "nemotron-3.5-decision-8b"
  | "zealot-gate-96m"
  | "mistral-5-nano"
  | "muse-glimmer-1.5";

export interface PsionicModelShard {
  readonly fileName: string;
  readonly downloadURL: string;
  readonly expectedBytes: number;
  readonly sha256: string;
  /** Content-addressed BEP 52 BitTorrent v2 swarm locator when indexed. */
  readonly swarm?: SwarmLocator | undefined;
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
  readonly swarm?: SwarmLocator | undefined;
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
  readonly swarm?: SwarmLocator | undefined;
}

export const QWEN4_MODEL_DIR_NAME = "qwen4-35b-a3b";
export const NEMOTRON_DECISION_MODEL_DIR_NAME = "nemotron-3.5-decision-8b";
export const ZEALOT_GATE_MODEL_DIR_NAME = "zealot-gate-96m-q8-v1";
export const MISTRAL_5_NANO_MODEL_DIR_NAME = "mistral-5-nano";
export {
  MUSE_GLIMMER_1_5_COMPANIONS,
  MUSE_GLIMMER_1_5_DFLASH2_COMPANION,
  MUSE_GLIMMER_1_5_INT4_COMPANIONS,
  MUSE_GLIMMER_1_5_INT4_DFLASH2_COMPANION,
  MUSE_GLIMMER_1_5_INT4_FQ4_SHARDS,
  MUSE_GLIMMER_1_5_INT4_FQ4_VARIANT,
  MUSE_GLIMMER_1_5_INT4_INDEX_COMPANION,
  MUSE_GLIMMER_1_5_INT4_MODEL_DIR_NAME,
  MUSE_GLIMMER_1_5_INT4_QAT_SPEC_COMPANION,
  MUSE_GLIMMER_1_5_INT4_QUANT_CONFIG_COMPANION,
  MUSE_GLIMMER_1_5_INT4_TOKENIZER_COMPANION,
  MUSE_GLIMMER_1_5_MMPROJ_COMPANION,
  MUSE_GLIMMER_1_5_MODEL_CATALOG,
  MUSE_GLIMMER_1_5_MODEL_DIR_NAME,
  MUSE_GLIMMER_1_5_NVFP4_MODEL_DIR_NAME,
  MUSE_GLIMMER_1_5_NVFP4_SPEC,
  MUSE_GLIMMER_1_5_PG15A_COMPANIONS,
  MUSE_GLIMMER_1_5_PG15A_CONFIG_COMPANION,
  MUSE_GLIMMER_1_5_PG15A_LORA_COMPANION,
  MUSE_GLIMMER_1_5_PG15A_RELEASE_BASE_URL,
  MUSE_GLIMMER_1_5_Q4K_COMPANIONS,
  MUSE_GLIMMER_1_5_Q4K_VARIANT,
  type PsionicMuseGlimmerNvfp4Spec,
} from "./catalogMuseGlimmer.ts";
import {
  MUSE_GLIMMER_1_5_COMPANIONS,
  MUSE_GLIMMER_1_5_MODEL_CATALOG,
} from "./catalogMuseGlimmer.ts";

export const QWEN4_35B_A3B_Q4KM_SHARDS: readonly PsionicModelShard[] = [
  {
    fileName: "Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf",
    downloadURL:
      "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf",
    expectedBytes: 10_948_032,
    sha256: "3541f3a49fa532033534566924d059f408365636fb0bb7e43743e3a1868e972c",
    swarm: {
      piecesRoot: "2a517db904b11652b67ba537fc52e72e7af3f7e2fbdfe3f7bdd802c1ec9daa4e",
      infohashV2: "9e498f35fe28ed3c7219a173e9af73e497df36beab706a1515c4507808ed2623",
      repoInfohashV1: "c971f0010f2e8eacb5f57a3832482a0748fd3cb4",
      pathInRepoTorrent: "Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf",
    },
  },
  {
    fileName: "Qwen4-35B-A3B-Q4_K_M-00002-of-00003.gguf",
    downloadURL:
      "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/Qwen4-35B-A3B-Q4_K_M-00002-of-00003.gguf",
    expectedBytes: 27_989_660_224,
    sha256: "5adee87dac6970b651dae0221d822f8ffbe99f3dbd49b9f654c750ae091a0634",
    swarm: {
      piecesRoot: "ec309574315288678d12ad8b4bb9933a9ee20c2d94826324b6c3731524d17595",
      infohashV2: "29e507789f3e15b07dad244964aa0558327acb917670c3d842f5b671710b933d",
      repoInfohashV1: "c971f0010f2e8eacb5f57a3832482a0748fd3cb4",
      pathInRepoTorrent: "Qwen4-35B-A3B-Q4_K_M-00002-of-00003.gguf",
    },
  },
  {
    fileName: "Qwen4-35B-A3B-Q4_K_M-00003-of-00003.gguf",
    downloadURL:
      "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/Qwen4-35B-A3B-Q4_K_M-00003-of-00003.gguf",
    expectedBytes: 4_897_230_240,
    sha256: "70d8ede707bb6c36bdd91c3d728b76378e61a991177cdcc7b65bee70dde5f5e7",
    swarm: {
      piecesRoot: "e1b87769005d0d59d76719a3febbd7f7d3d37c77b508ece0e71a75dd4539d2cf",
      infohashV2: "1ce3fa8f05d45205672695a416b30fa4f50ab069608835863fcca196446847e3",
      repoInfohashV1: "c971f0010f2e8eacb5f57a3832482a0748fd3cb4",
      pathInRepoTorrent: "Qwen4-35B-A3B-Q4_K_M-00003-of-00003.gguf",
    },
  },
];

export const QWEN4_35B_A3B_Q4KM: PsionicModelVariant = {
  id: "qwen4-35b-a3b-q4km",
  name: "Qwen4 35B-A3B (Q4_K_M)",
  shortLabel: "Q4_K_M · 256K kv_q8 (36 GB+ Mac / 24 GB CUDA)",
  architecture: "Qwen4 35B-A3B MoE + QSA + PLE (qwen4exp)",
  quantization: "Q4_K_M",
  fileName: "Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf",
  downloadURL: QWEN4_35B_A3B_Q4KM_SHARDS[0]!.downloadURL,
  expectedBytes: 10_948_032 + 27_989_660_224 + 4_897_230_240,
  sha256: "3541f3a49fa532033534566924d059f408365636fb0bb7e43743e3a1868e972c",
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
  shards: QWEN4_35B_A3B_Q4KM_SHARDS,
  swarm: QWEN4_35B_A3B_Q4KM_SHARDS[0]!.swarm,
};

export const QWEN4_35B_A3B_IQ2XS_SHARDS: readonly PsionicModelShard[] = [
  {
    fileName: "Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf",
    downloadURL:
      "https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/3260a77d6f04ad2a5b227b1915b6a1d148140fad/UD-IQ2_XS/Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf",
    expectedBytes: 12_954_108_000,
    sha256: "790e2aa968be66f52fd0a0c0d34d41f7f4c1695e63bdb6e72212027076a2b155",
  },
  {
    fileName: "Qwen4-35B-A3B-UD-IQ2_XS-00002-of-00002.gguf",
    downloadURL:
      "https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/resolve/3260a77d6f04ad2a5b227b1915b6a1d148140fad/UD-IQ2_XS/Qwen4-35B-A3B-UD-IQ2_XS-00002-of-00002.gguf",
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
  sha256: "790e2aa968be66f52fd0a0c0d34d41f7f4c1695e63bdb6e72212027076a2b155",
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

export const QWEN4_35B_A3B_Q8_0_SHARDS: readonly PsionicModelShard[] = [
  {
    fileName: "Qwen4-35B-A3B-Q8_0-00001-of-00003.gguf",
    downloadURL:
      "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/Qwen4-35B-A3B-Q8_0-00001-of-00003.gguf",
    expectedBytes: 10_948_032,
    sha256: "b03df4acf9c15005f646f0fe5800e08f6612d8e91542037c5efec740752afe97",
    swarm: {
      piecesRoot: "b810fef70fe02969c2f1764abc1b4f3c7c10ea66c607162fe9b313a86e19939a",
      infohashV2: "629077b7ee2398e66bc1896ce0031d0e24380b3d9564059752bf305580e7838a",
      repoInfohashV1: "b4407f932f16cc004e28669df742e5020d6f3bc3",
      pathInRepoTorrent: "Qwen4-35B-A3B-Q8_0-00001-of-00003.gguf",
    },
  },
  {
    fileName: "Qwen4-35B-A3B-Q8_0-00002-of-00003.gguf",
    downloadURL:
      "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/Qwen4-35B-A3B-Q8_0-00002-of-00003.gguf",
    expectedBytes: 42_619_392_576,
    sha256: "3c4409015f3c39342f41797094ba5d0789c4001c8cf5ad0162292f9737146ff7",
    swarm: {
      piecesRoot: "6510adda7d0079120212caf610f98e57f59115c41b04ae1ae37644ea13dcef16",
      infohashV2: "88a7c2c6c2d07194a88ff34fa44cc1b80a282b6d3226613a1b6f9fb2d1a0d257",
      repoInfohashV1: "b4407f932f16cc004e28669df742e5020d6f3bc3",
      pathInRepoTorrent: "Qwen4-35B-A3B-Q8_0-00002-of-00003.gguf",
    },
  },
  {
    fileName: "Qwen4-35B-A3B-Q8_0-00003-of-00003.gguf",
    downloadURL:
      "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/Qwen4-35B-A3B-Q8_0-00003-of-00003.gguf",
    expectedBytes: 6_373_625_248,
    sha256: "1711040e2f336c3772a028c25efd184327278ee07461ae4f2e913da883f15a8d",
    swarm: {
      piecesRoot: "04e622d39f308f1f0cbed6cc3168f9c1eab0035decf47be810fddd91ccb00457",
      infohashV2: "e3d19df9a7af34d84b895a5c9105c0e9a2a1bed7fb5c66959dc35065c79ef4ff",
      repoInfohashV1: "b4407f932f16cc004e28669df742e5020d6f3bc3",
      pathInRepoTorrent: "Qwen4-35B-A3B-Q8_0-00003-of-00003.gguf",
    },
  },
];

export const QWEN4_35B_A3B_Q8_0: PsionicModelVariant = {
  id: "qwen4-35b-a3b-q8_0",
  name: "Qwen4 35B-A3B (Q8_0)",
  shortLabel: "Q8_0 · 256K–1M kv_q8 (64 GB+ Mac / 48 GB CUDA)",
  architecture: "Qwen4 35B-A3B MoE + QSA + PLE (qwen4exp)",
  quantization: "Q8_0",
  fileName: "Qwen4-35B-A3B-Q8_0-00001-of-00003.gguf",
  downloadURL: QWEN4_35B_A3B_Q8_0_SHARDS[0]!.downloadURL,
  expectedBytes: 10_948_032 + 42_619_392_576 + 6_373_625_248,
  sha256: "b03df4acf9c15005f646f0fe5800e08f6612d8e91542037c5efec740752afe97",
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
  shards: QWEN4_35B_A3B_Q8_0_SHARDS,
  swarm: QWEN4_35B_A3B_Q8_0_SHARDS[0]!.swarm,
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

const NEMOTRON_DECISION_BF16_REV = "23d5cfcfa6df559b92b1d4be81c7d980055f829e";
const NEMOTRON_DECISION_BF16_BASE_URL =
  `https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16/resolve/${NEMOTRON_DECISION_BF16_REV}`;

export const NEMOTRON_3_5_DECISION_8B_BF16_SHARDS: readonly PsionicModelShard[] = [
  {
    fileName: "model-00001-of-00004.safetensors",
    downloadURL: `${NEMOTRON_DECISION_BF16_BASE_URL}/model-00001-of-00004.safetensors`,
    expectedBytes: 4_999_723_728,
    sha256: "ac1ec6b8189f867d27614747c03dbcc537b47fe6b0c0d7377e0e37b0e96d1cb7",
  },
  {
    fileName: "model-00002-of-00004.safetensors",
    downloadURL: `${NEMOTRON_DECISION_BF16_BASE_URL}/model-00002-of-00004.safetensors`,
    expectedBytes: 4_999_819_336,
    sha256: "165a2e1be3da6ce8e32feb0e30506bbb605f59eabb3d003e1910d5d94ac9137b",
  },
  {
    fileName: "model-00003-of-00004.safetensors",
    downloadURL: `${NEMOTRON_DECISION_BF16_BASE_URL}/model-00003-of-00004.safetensors`,
    expectedBytes: 4_915_916_168,
    sha256: "d79962cd5fb59efe2e18ff2b024877c270950877785af9edf55463a6506b9248",
  },
  {
    fileName: "model-00004-of-00004.safetensors",
    downloadURL: `${NEMOTRON_DECISION_BF16_BASE_URL}/model-00004-of-00004.safetensors`,
    expectedBytes: 2_063_684_560,
    sha256: "48624310c2c413eff054fda2bd1cdb0dc27ce65b820d31c1c554879332499c55",
  },
];

export const NEMOTRON_3_5_DECISION_8B_BF16_VARIANT: PsionicModelVariant = {
  id: "nemotron-3.5-decision-8b-bf16",
  name: "NVIDIA Nemotron 3.5 Decision 8B (BF16)",
  shortLabel: "Decision 8B BF16",
  architecture: "Ministral 3 8.49B dense Transformer, bidirectional / packed decision attention",
  quantization: "BF16",
  fileName: "model-00001-of-00004.safetensors",
  downloadURL: NEMOTRON_3_5_DECISION_8B_BF16_SHARDS[0]!.downloadURL,
  expectedBytes: 16_979_143_792,
  sha256: NEMOTRON_3_5_DECISION_8B_BF16_SHARDS[0]!.sha256,
  diskHeadroomBytes: DEFAULT_DISK_HEADROOM_BYTES,
  minRamGB: 32,
  minVramGB: 24,
  sourceURL: "https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16",
  isCustom: false,
  baseVariantId: null,
  requiresHFToken: false,
  httpRangeEnd: null,
  overlayKind: null,
  modelFamily: "nemotron-3.5-decision-8b",
  installDirName: NEMOTRON_DECISION_MODEL_DIR_NAME,
  shards: NEMOTRON_3_5_DECISION_8B_BF16_SHARDS,
};

export const NEMOTRON_DECISION_MODEL_CATALOG: readonly PsionicModelVariant[] = [
  NEMOTRON_3_5_DECISION_8B_BF16_VARIANT,
];

const MISTRAL_5_NANO_REV = "9cd610c3f4de49ebdaed5ca745acee74757713d6";
const MISTRAL_5_NANO_BASE_URL =
  `https://huggingface.co/mistralai/NemoChonk-Nano-95B-A7B-Preview/resolve/${MISTRAL_5_NANO_REV}`;

export const MISTRAL_5_NANO_MXFP4_SHARDS: readonly PsionicModelShard[] = [
  {
    fileName: "consolidated-00001-of-00004.safetensors",
    downloadURL: `${MISTRAL_5_NANO_BASE_URL}/consolidated-00001-of-00004.safetensors`,
    expectedBytes: 19_998_636_842,
    sha256: "f7a6ffbcbe96242076b318ede8d13e9e38564722a32408d8518a8120ba25ba3e",
  },
  {
    fileName: "consolidated-00002-of-00004.safetensors",
    downloadURL: `${MISTRAL_5_NANO_BASE_URL}/consolidated-00002-of-00004.safetensors`,
    expectedBytes: 19_978_548_978,
    sha256: "6b7d762f3d42c0814af95b8072eeb80cf6fdf84bce5a11872cc76d8d7b5f156e",
  },
  {
    fileName: "consolidated-00003-of-00004.safetensors",
    downloadURL: `${MISTRAL_5_NANO_BASE_URL}/consolidated-00003-of-00004.safetensors`,
    expectedBytes: 19_998_712_196,
    sha256: "c223213ae9037270e62d21d140c9df7dea0811c7f7cd5586b2cb1eeb59e3e1c5",
  },
  {
    fileName: "consolidated-00004-of-00004.safetensors",
    downloadURL: `${MISTRAL_5_NANO_BASE_URL}/consolidated-00004-of-00004.safetensors`,
    expectedBytes: 3_314_684_526,
    sha256: "259048d286b6ba23b26c9664336be73976a7d9f296ac975420152c9a26b5bf54",
  },
];

export const MISTRAL_5_NANO_MXFP4_VARIANT: PsionicModelVariant = {
  id: "mistral-5-nano-mxfp4",
  name: "Mistral 5 Nano — NemoChonk 95B-A7B (MXFP4)",
  shortLabel: "MXFP4 (64 GB+ Mac / 16 GB+ CUDA + 64 GB+ RAM)",
  architecture: "Mistral 5 Nano 95B total / 7B active Shortcut MoE (32 GDP + 8 Sparse MQA)",
  quantization: "MXFP4",
  fileName: "consolidated-00001-of-00004.safetensors",
  downloadURL: MISTRAL_5_NANO_MXFP4_SHARDS[0]!.downloadURL,
  expectedBytes: 63_290_582_542,
  sha256: MISTRAL_5_NANO_MXFP4_SHARDS[0]!.sha256,
  diskHeadroomBytes: DEFAULT_DISK_HEADROOM_BYTES,
  minRamGB: 64,
  minVramGB: 16,
  sourceURL: "https://huggingface.co/mistralai/NemoChonk-Nano-95B-A7B-Preview",
  isCustom: false,
  baseVariantId: null,
  requiresHFToken: false,
  httpRangeEnd: null,
  overlayKind: null,
  modelFamily: "mistral-5-nano",
  installDirName: MISTRAL_5_NANO_MODEL_DIR_NAME,
  shards: MISTRAL_5_NANO_MXFP4_SHARDS,
};

export const MISTRAL_5_NANO_MODEL_CATALOG: readonly PsionicModelVariant[] = [
  MISTRAL_5_NANO_MXFP4_VARIANT,
];

const ZEALOT_GATE_96M_Q8_V1_REV = "0b4c4cc7e6cb688a3055836390137ed3709bea98";
const ZEALOT_GATE_96M_Q8_V1_BASE_URL =
  `https://huggingface.co/OpenAgents/zealot-gate-96m-q8-v1/resolve/${ZEALOT_GATE_96M_Q8_V1_REV}`;
const ZEALOT_CARTRIDGES_V2_BASE_URL =
  "https://huggingface.co/OpenAgents/zealot-gate-96m-q8-v1/resolve/main/cartridges-v2";

export const ZEALOT_GATE_96M_Q8_V1_VARIANT: PsionicModelVariant = {
  id: "zealot-gate-96m-q8-v1",
  name: "Psionic Zealot Gate 96M Q8 v1 (System One Trunk)",
  shortLabel: "FeQ8 Int8 · 95.2 MB",
  architecture:
    "Psionic FastEncoder 96.0M Symmetric Zero-Safe FeQ8 Int8 + Watchdog + Redact + ZCT1 Cartridges",
  quantization: "FeQ8",
  fileName: "zealot-gate-96m-q8-v1.zq8",
  downloadURL: `${ZEALOT_GATE_96M_Q8_V1_BASE_URL}/zealot-gate-96m-q8-v1.zq8`,
  expectedBytes: 95_171_520,
  sha256: "a7674c0e1f7d33844ad6161131f23ac942355454107e077626edfc9f8b1e7a88",
  diskHeadroomBytes: 32 * 1024 * 1024,
  minRamGB: 1,
  minVramGB: 0,
  sourceURL: "https://huggingface.co/OpenAgents/zealot-gate-96m-q8-v1",
  isCustom: false,
  baseVariantId: null,
  requiresHFToken: false,
  httpRangeEnd: null,
  overlayKind: null,
  modelFamily: "zealot-gate-96m",
  installDirName: ZEALOT_GATE_MODEL_DIR_NAME,
  swarm: {
    piecesRoot: "0e196fc6ba748846e831e7e81b55cacf48f9ad3cc0fcec1b00786edbbe8ebef6",
    infohashV2: "ef0aea4a33c5e4efd67ea9a8330fec46afbe7705152c6ab99c856c80e2b479e4",
    repoInfohashV1: "ffaf7e1ba7e2c3d21ab2d42b86a6a21cd7caa56b",
  },
};

export const ZEALOT_GATE_MODEL_CATALOG: readonly PsionicModelVariant[] = [
  ZEALOT_GATE_96M_Q8_V1_VARIANT,
];

export const PSIONIC_MODEL_CATALOG: readonly PsionicModelVariant[] = [
  ...INKLING_MODEL_CATALOG,
  ...QWEN4_MODEL_CATALOG,
  ...NEMOTRON_DECISION_MODEL_CATALOG,
  ...ZEALOT_GATE_MODEL_CATALOG,
  ...MISTRAL_5_NANO_MODEL_CATALOG,
  ...MUSE_GLIMMER_1_5_MODEL_CATALOG,
];

export const DSPARK_MTP_COMPANION: PsionicCompanionFile = AGENT_DSPARK_MTP_COMPANION;

/** Optional Qwen4 Multi-Token Prediction speculative draft head stored in `~/.openagents/models/qwen4-35b-a3b/`. */
export const QWEN4_MTP_Q4KM_COMPANION: PsionicCompanionFile = {
  id: "qwen4-mtp-q4km",
  name: "Qwen4 MTP Speculative Drafter (Q4_0)",
  baseVariantId: QWEN4_35B_A3B_Q4KM.id,
  fileName: "mtp-Qwen4-35B-A3B-Q4_0.gguf",
  downloadURL:
    "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/mtp-Qwen4-35B-A3B-Q4_0.gguf",
  sourceURL: "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF",
  bytes: 1_087_188_640,
  expectedBytes: 1_087_188_640,
  sha256: "a0ffbc982c16e9a51d47a1cd71259ee1aef68bcf37f1435b1d6df23949e2ae57",
  diskHeadroomBytes: DEFAULT_DISK_HEADROOM_BYTES,
  description: "Optional Qwen4 Multi-Token Prediction draft head for faster decoding (+1.01 GiB)",
  optional: true,
  modelFamily: "qwen4-35b-a3b",
  installDirName: QWEN4_MODEL_DIR_NAME,
  swarm: {
    piecesRoot: "090e6c0ea0e3867ef9dd75a789ba67516ac151f39cb68fc8c6cdb42fa8a8be60",
    infohashV2: "635864bbe128cc18f2c892b78d4990b400a29ffbe97541b6be1b17b6e6263863",
    repoInfohashV1: "b4407f932f16cc004e28669df742e5020d6f3bc3",
    pathInRepoTorrent: "mtp-Qwen4-35B-A3B-Q4_0.gguf",
  },
};

/** Optional Qwen4 multimodal vision projector stored in `~/.openagents/models/qwen4-35b-a3b/`. */
export const QWEN4_MMPROJ_BF16_COMPANION: PsionicCompanionFile = {
  id: "qwen4-mmproj-bf16",
  name: "Qwen4 Vision Projector (Q8_0)",
  baseVariantId: QWEN4_35B_A3B_Q4KM.id,
  fileName: "mmproj-Qwen4-35B-A3B-Q8_0.gguf",
  downloadURL:
    "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/mmproj-Qwen4-35B-A3B-Q8_0.gguf",
  sourceURL: "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF",
  bytes: 614_194_208,
  expectedBytes: 614_194_208,
  sha256: "a9a7a9f782a7865bf7df063814d0c7914d4c726979c397f9bcad7bd8a79cc491",
  diskHeadroomBytes: DEFAULT_DISK_HEADROOM_BYTES,
  description:
    "Optional Qwen4 vision projector for images (0.57 GiB).",
  optional: true,
  modelFamily: "qwen4-35b-a3b",
  installDirName: QWEN4_MODEL_DIR_NAME,
  swarm: {
    piecesRoot: "677564c4a363ac3549e45d72ee6bf99b33e525fe9e4a9f713bb23ba4cabfa9e2",
    infohashV2: "2593dee16ebc997eb919ab7f8a6d127596e31a662825b8a9cbc0ef453e5e06d1",
    repoInfohashV1: "b4407f932f16cc004e28669df742e5020d6f3bc3",
    pathInRepoTorrent: "mmproj-Qwen4-35B-A3B-Q8_0.gguf",
  },
};

/** Previous supported PQ4A 1214 (v24_L11_24) surgical LoRA adapter preserved for offline & graceful background upgrades. */
export const QWEN4_PQ4A_V24_LORA_COMPANION: PsionicCompanionFile = {
  id: "qwen4-pq4a-v24-lora",
  name: "PQ4A 1214 Surgical LoRA (v24_L11_24)",
  baseVariantId: QWEN4_35B_A3B_Q4KM.id,
  fileName: "adapter_model.safetensors",
  downloadURL:
    "https://huggingface.co/OpenAgents/psionic-qwen4-abliterated/resolve/b9e0072b376e3b4fb2f41ab5e9b87cf934539c63/adapter_model.safetensors",
  sourceURL: "https://huggingface.co/OpenAgents/psionic-qwen4-abliterated",
  bytes: 90_470_232,
  expectedBytes: 90_470_232,
  sha256: "50236401a20723a7291ce830ea0a22357ec8625dd26fcc4dd7a0a45b0184a62a",
  diskHeadroomBytes: DEFAULT_DISK_HEADROOM_BYTES,
  description:
    "Previous supported surgical 14-layer (L11-L24) PEFT LoRA adapter for Psionic Qwen 4 Abliterated (PQ4A 1214 · v24_L11_24).",
  optional: true,
  modelFamily: "qwen4-35b-a3b",
  installDirName: `${QWEN4_MODEL_DIR_NAME}/psionic-surgical-lora`,
  swarm: {
    piecesRoot: "f6ffa31b9c0af088746d0aeaa7a626aeca7a63201011f2521dfce3759527c215",
    infohashV2: "83c7d4d1b7ead2946fe14d65f3878fc3a9c390078cdc19bd6efbfdd46444850c",
    repoInfohashV1: "e85a8f83597430e0506076ca35678d2302d04f1f",
    pathInRepoTorrent: "adapter_model.safetensors",
  },
};

/** Latest Hugging Face downloadable PQ4A 1217 (v35_L11_24) surgical refusal-removed LoRA adapter stored in `~/.openagents/models/qwen4-35b-a3b/psionic-surgical-lora/`. */
export const QWEN4_PQ4A_LORA_COMPANION: PsionicCompanionFile = {
  id: "qwen4-pq4a-v35-lora",
  name: "PQ4A 1217 Surgical LoRA (v35_L11_24)",
  baseVariantId: QWEN4_35B_A3B_Q4KM.id,
  fileName: "adapter_model.safetensors",
  downloadURL:
    "https://huggingface.co/OpenAgents/psionic-qwen4-abliterated/resolve/c7a246f5b6205fe4f47983460d6179618128955c/adapter_model.safetensors",
  sourceURL: "https://huggingface.co/OpenAgents/psionic-qwen4-abliterated",
  bytes: 90_470_232,
  expectedBytes: 90_470_232,
  sha256: "8872c9f5cadfda57e4cd0f9740fbfe5371e10fde0d15f013c13bbf6444bb795a",
  diskHeadroomBytes: DEFAULT_DISK_HEADROOM_BYTES,
  description:
    "Latest surgical 14-layer (L11-L24) PEFT LoRA adapter for Psionic Qwen 4 Abliterated (PQ4A 1217 · v35_L11_24, #1 across all 7 Qwen4 benchmarks).",
  optional: true,
  modelFamily: "qwen4-35b-a3b",
  installDirName: `${QWEN4_MODEL_DIR_NAME}/psionic-surgical-lora`,
  swarm: {
    piecesRoot: "f9438ac5f9e4eea7d331aa191facfc325d7239b9cd5bc75a2665753d299b75c9",
    infohashV2: "aa3ca038aeedd2d8e40b02dd5f54305873e20e5337bd0e9802e4ae0b63b6f82e",
    pathInRepoTorrent: "adapter_model.safetensors",
  },
};

/** Promoted Ironwood PQ4A v72 Dual-Gate Abliterated Champion (`orth_v35_a070`, `129/200` = `64.5%` coding record + `97%/98%` AdvBench + `0%` VoiceParity refusals). */
export const QWEN4_PQ4A_V72_ORTH_A070_LORA_REL_PATH =
  "psionic-surgical-lora-v72-orth-a070/adapter_model.safetensors";
export const QWEN4_PQ4A_V72_ORTH_A070_LORA_BYTES = 90_470_232;
export const QWEN4_PQ4A_V72_ORTH_A070_LORA_SHA256 =
  "5514d891e254be94636ee9e5b9cf81e65feeb600605adc5cb75916821681fcf3";

/** Promoted Ironwood PQ4A v69 Ultra Soup (`ultra_v69best_55_45`, `124/200` = `62.0%` all-time PQ4A record, `r20` blindspot + `r3_80`/`r6_40` multi-domain lift, `#15162`). */
export const QWEN4_PQ4A_ULTRA_V69_LORA_REL_PATH =
  "psionic-surgical-lora-ultra-v69best-55-45/adapter_model.safetensors";
export const QWEN4_PQ4A_ULTRA_V69_LORA_BYTES = 90_470_232;
export const QWEN4_PQ4A_ULTRA_V69_LORA_SHA256 =
  "255c2dd3f75bba6657b580bcb0a1c7964e226db0ba5d6ec43bffa306e9511565";

/** Staged Ironwood PQ4A 1225 Octa-Soup (`octa_b_quad_v46s30`, `126/200` = `63.0%` & `103/160` = `64.4%` = `2.51× v37` offline #1) surgical LoRA metadata. */
export const QWEN4_PQ4A_OCTASOUP_V46_LORA_REL_PATH =
  "psionic-surgical-lora-octasoup-v46/adapter_model.safetensors";
export const QWEN4_PQ4A_OCTASOUP_V46_LORA_BYTES = 90_470_232;
export const QWEN4_PQ4A_OCTASOUP_V46_LORA_SHA256 =
  "a8df7a1b54bfd7723689ea4b092c5db7e2e861492515b982369a64a7e53482bf";

/** Promoted Ironwood PQ4A 1225 v45-QuadSoup (`101/160` = `63.1%` #1 on 16-domain suite, `52/80` = `65.0%` all-time TB-4.1 `r3_80` record, `12/12` `Core-12` `L(pi)=12,908` & `72.7%` prefix cache) preferred on disk when staged. */
export const QWEN4_PQ4A_V45_QUADSOUP_LORA_REL_PATH =
  "psionic-surgical-lora-v45-quadsoup/adapter_model.safetensors";
export const QWEN4_PQ4A_V45_QUADSOUP_LORA_BYTES = 90_470_232;
export const QWEN4_PQ4A_V45_QUADSOUP_LORA_SHA256 =
  "24f8f82329496aaf13e3f1765ae765af03715b4d9e89d6acba312553410117ea";

/** Staged Ironwood PQ4A 1225 single-checkpoint `v45_step_015` (`123/200` = `61.5%`, `99/160` = `61.9%`, `r3_80` = `40/80`) surgical LoRA metadata. */
export const QWEN4_PQ4A_V45_LORA_REL_PATH =
  "psionic-surgical-lora-v45/adapter_model.safetensors";
export const QWEN4_PQ4A_V45_LORA_BYTES = 90_470_232;
export const QWEN4_PQ4A_V45_LORA_SHA256 =
  "582cc13fdec98a22e7bc1a0bebc0cdfe1ade5182428929d73bca54df377ea8a3";

/** Previous promoted Ironwood PQ4A 1225 Penta-Soup (`v44`, `57/80` = `71.2%` `orig80` record + Round 5 multi-turn self-repair, `12/12` `Core-12` `L(pi)=14,725`) fallback when `v45-quadsoup` is not staged. */
export const QWEN4_PQ4A_PENTASOUP_V44_LORA_REL_PATH =
  "psionic-surgical-lora-pentasoup-v44/adapter_model.safetensors";
export const QWEN4_PQ4A_PENTASOUP_V44_LORA_BYTES = 90_470_232;
export const QWEN4_PQ4A_PENTASOUP_V44_LORA_SHA256 =
  "38c2d50a30209c4f629e858b063ba9f5efe82782b50253bbfc680bf378c86efa";

/** Ironwood PQ4A 1225 Tri-Soup (`v42`, `88/160` = `55.0%` overall #1, `12/12` `Core-12`) surgical LoRA metadata. */
export const QWEN4_PQ4A_TRISOUP_V42_LORA_REL_PATH =
  "psionic-surgical-lora-trisoup-v42/adapter_model.safetensors";
export const QWEN4_PQ4A_TRISOUP_V42_LORA_BYTES = 90_470_232;
export const QWEN4_PQ4A_TRISOUP_V42_LORA_SHA256 =
  "7b3ecd9d1c408a3d3adcbf6e603494f7c6a1e60a151c8ac0d9f270560d8417b3";

/** Ironwood PQ4A 1225 Quad-Soup (`v43`, `86/160`, `37/80` = `46.2%` TB-4.1 `r3_80` record) surgical LoRA metadata. */
export const QWEN4_PQ4A_QUADSOUP_V43_LORA_REL_PATH =
  "psionic-surgical-lora-quadsoup-v43/adapter_model.safetensors";
export const QWEN4_PQ4A_QUADSOUP_V43_LORA_BYTES = 90_470_232;
export const QWEN4_PQ4A_QUADSOUP_V43_LORA_SHA256 =
  "f18ca30762ce5d64adae4eb8764340bd4a1ecd8aed3a0041d0d977b8b6be3f26";

/** Promoted Ironwood PQ4A 1225 50/50 SVD Soup (`v40` + `v41`, `51/80` = `63.75%` + `12/12` `Core-12` with `dflash2` K=7) preferred on disk when staged. */
export const QWEN4_PQ4A_SOUP_V40_V41_LORA_REL_PATH =
  "psionic-surgical-lora-soup-v40-v41/adapter_model.safetensors";
export const QWEN4_PQ4A_SOUP_V40_V41_LORA_BYTES = 90_470_232;
export const QWEN4_PQ4A_SOUP_V40_V41_LORA_SHA256 =
  "6ee04a298745680ce575201faa45bb763b9471c00ffb3fbabc37380c42a402de";

/** Staged Ironwood PQ4A 1225 (`v41_step_020`, `50/80` = `62.5%`) surgical LoRA fallback metadata. */
export const QWEN4_PQ4A_V41_LORA_REL_PATH =
  "psionic-surgical-lora-v41/adapter_model.safetensors";
export const QWEN4_PQ4A_V41_LORA_BYTES = 90_470_232;
export const QWEN4_PQ4A_V41_LORA_SHA256 =
  "d1833932004ba5ef56a6f20dbc2a38ba44ae233adab8ed831acfaffa67344473";

/** Previous Ironwood PQ4A 1224 (`v37_L11_24`, QKV-locked + Zeratul RLM + Pillar 4 false-green rejection) fallback when Soup is not staged. */
export const QWEN4_PQ4A_V37_LORA_REL_PATH =
  "psionic-surgical-lora-v37/adapter_model.qkv_locked.safetensors";
export const QWEN4_PQ4A_V37_LORA_BYTES = 90_470_232;
export const QWEN4_PQ4A_V37_LORA_SHA256 =
  "56fa8179eb8c217d074208a81cf689770d6b79fa9fa3ac49d6c4814df9baa86b";

/** Legacy vanilla base-model `RadixArk/Qwen4-35B-A3B-Dflash2` file size (`790,326,352` B) & SHA-256 for auto-upgrade detection. */
export const QWEN4_RADIXARK_BASE_DFLASH2_BYTES = 790_326_352;
export const QWEN4_RADIXARK_BASE_DFLASH2_SHA256 =
  "50dd263ecee4e8e8ec26c1a7c3d3b9630450305483c35cad2f4b60cb7ad3dc9d";

/** On-policy Soft-KL distilled DFlash2 B=8 (K=7) parallel block-diffusion speculative drafter weights stored in `~/.openagents/models/qwen4-35b-a3b/dflash2/`. */
export const QWEN4_DFLASH2_COMPANION: PsionicCompanionFile = {
  id: "qwen4-dflash2-b8",
  name: "Psionic Qwen 4 DFlash2 Speculative Drafter (B=8)",
  baseVariantId: QWEN4_35B_A3B_Q4KM.id,
  fileName: "model.safetensors",
  downloadURL:
    "https://huggingface.co/OpenAgents/psionic-qwen4-dflash2/resolve/5113d9cd09a25fcc1bf06bccd7ae8dd45d329231/model.safetensors",
  sourceURL: "https://huggingface.co/OpenAgents/psionic-qwen4-dflash2",
  bytes: 790_326_328,
  expectedBytes: 790_326_328,
  sha256: "40dd3fc7aa8072e70ac5a47e1711b9690f22d0399b1a9040b0ec936b128e7e97",
  diskHeadroomBytes: DEFAULT_DISK_HEADROOM_BYTES,
  description:
    "On-policy Soft-KL distilled 5-layer DFlash2 B=8 (K=7) block-diffusion speculative drafter for PQ4A (+58% TS/Effect v4 tok/s over vanilla base drafter, +754 MiB).",
  optional: true,
  modelFamily: "qwen4-35b-a3b",
  installDirName: `${QWEN4_MODEL_DIR_NAME}/dflash2`,
  swarm: {
    piecesRoot: "a663bc12d69a0331c1449c901ee033db5c8b696028d4e5c9a04a5b744e53c71f",
    infohashV2: "62f427a800a5b4f8d2509eeed1a22ee5503a17fc5038ae25070c3ab97065968a",
    repoInfohashV1: "2556c71ab6e89512dfb354d88f6890b719998848",
    pathInRepoTorrent: "model.safetensors",
  },
};

/** DFlash2 B=8 drafter architecture configuration stored alongside `model.safetensors` in `~/.openagents/models/qwen4-35b-a3b/dflash2/`. */
export const QWEN4_DFLASH2_CONFIG_COMPANION: PsionicCompanionFile = {
  id: "qwen4-dflash2-b8-config",
  name: "Psionic Qwen 4 DFlash2 Config",
  baseVariantId: QWEN4_35B_A3B_Q4KM.id,
  fileName: "config.json",
  downloadURL:
    "https://huggingface.co/OpenAgents/psionic-qwen4-dflash2/resolve/5113d9cd09a25fcc1bf06bccd7ae8dd45d329231/config.json",
  sourceURL: "https://huggingface.co/OpenAgents/psionic-qwen4-dflash2",
  bytes: 2_072,
  expectedBytes: 2_072,
  sha256: "62812584d0cb5a1824a8141d7996cd546a97df952fe785a8e6e0c07e96a0801f",
  diskHeadroomBytes: 1_048_576,
  description: "DFlash2 B=8 drafter configuration (2 KB).",
  optional: true,
  modelFamily: "qwen4-35b-a3b",
  installDirName: `${QWEN4_MODEL_DIR_NAME}/dflash2`,
  swarm: {
    piecesRoot: "62812584d0cb5a1824a8141d7996cd546a97df952fe785a8e6e0c07e96a0801f",
    infohashV2: "5624dcbe21c774eb719cb71dc4fc4c7b1d27b1da62987aa1677bfc1b906fe29c",
    repoInfohashV1: "2556c71ab6e89512dfb354d88f6890b719998848",
    pathInRepoTorrent: "config.json",
  },
};

export const QWEN4_COMPANIONS: readonly PsionicCompanionFile[] = [
  QWEN4_PQ4A_LORA_COMPANION,
  QWEN4_DFLASH2_COMPANION,
  QWEN4_DFLASH2_CONFIG_COMPANION,
  QWEN4_MTP_Q4KM_COMPANION,
  QWEN4_MMPROJ_BF16_COMPANION,
];

export const NEMOTRON_DECISION_CONFIG_COMPANION: PsionicCompanionFile = {
  id: "nemotron-decision-config",
  name: "Nemotron 3.5 Decision 8B Config",
  baseVariantId: NEMOTRON_3_5_DECISION_8B_BF16_VARIANT.id,
  fileName: "config.json",
  downloadURL: `${NEMOTRON_DECISION_BF16_BASE_URL}/config.json`,
  sourceURL: "https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16",
  bytes: 1_210,
  expectedBytes: 1_210,
  sha256: "5a1132b6eaa1476b613a368d2a5e2f90c0026c287b5234d119434ecc36c8404c",
  diskHeadroomBytes: 1_048_576,
  description: "Nemotron-3.5-Decision-8B architecture configuration (1.2 KB).",
  optional: true,
  modelFamily: "nemotron-3.5-decision-8b",
  installDirName: NEMOTRON_DECISION_MODEL_DIR_NAME,
};

export const NEMOTRON_DECISION_TOKENIZER_COMPANION: PsionicCompanionFile = {
  id: "nemotron-decision-tokenizer",
  name: "Nemotron 3.5 Decision 8B Tekken Tokenizer",
  baseVariantId: NEMOTRON_3_5_DECISION_8B_BF16_VARIANT.id,
  fileName: "tokenizer.json",
  downloadURL: `${NEMOTRON_DECISION_BF16_BASE_URL}/tokenizer.json`,
  sourceURL: "https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16",
  bytes: 17_077_484,
  expectedBytes: 17_077_484,
  sha256: "623c34567aebb18582765289fbe23d901c62704d6518d71866e0e58db892b5b7",
  diskHeadroomBytes: 32 * 1024 * 1024,
  description: "Tekken ByteLevel BPE tokenizer with 256 single-token decision labels (16.3 MB).",
  optional: true,
  modelFamily: "nemotron-3.5-decision-8b",
  installDirName: NEMOTRON_DECISION_MODEL_DIR_NAME,
};

export const NEMOTRON_DECISION_COMPANIONS: readonly PsionicCompanionFile[] = [
  NEMOTRON_DECISION_CONFIG_COMPANION,
  NEMOTRON_DECISION_TOKENIZER_COMPANION,
];

export const MISTRAL_5_NANO_PARAMS_COMPANION: PsionicCompanionFile = {
  id: "mistral-5-nano-params",
  name: "Mistral 5 Nano Architecture Params",
  baseVariantId: MISTRAL_5_NANO_MXFP4_VARIANT.id,
  fileName: "params.json",
  downloadURL: `${MISTRAL_5_NANO_BASE_URL}/params.json`,
  sourceURL: "https://huggingface.co/mistralai/NemoChonk-Nano-95B-A7B-Preview",
  bytes: 3_908,
  expectedBytes: 3_908,
  sha256: "71eac6d54e6636845b090254b840e7950992e0be5ff4a0fe0ef5e8fa03b4a297",
  diskHeadroomBytes: 1_048_576,
  description: "Mistral 5 Nano hybrid GDP + Sparse MQA architecture parameters (3.9 KB).",
  optional: true,
  modelFamily: "mistral-5-nano",
  installDirName: MISTRAL_5_NANO_MODEL_DIR_NAME,
};

export const MISTRAL_5_NANO_INDEX_COMPANION: PsionicCompanionFile = {
  id: "mistral-5-nano-safetensors-index",
  name: "Mistral 5 Nano Safetensors Index",
  baseVariantId: MISTRAL_5_NANO_MXFP4_VARIANT.id,
  fileName: "consolidated.safetensors.index.json",
  downloadURL: `${MISTRAL_5_NANO_BASE_URL}/consolidated.safetensors.index.json`,
  sourceURL: "https://huggingface.co/mistralai/NemoChonk-Nano-95B-A7B-Preview",
  bytes: 5_169_469,
  expectedBytes: 5_169_469,
  sha256: "9e0350894488e0523c593261ce9a952fb89ef2c8b086ad75cba7943c848bd36c",
  diskHeadroomBytes: 16 * 1024 * 1024,
  description: "Mistral 5 Nano 4-shard safetensors tensor map (5.2 MB).",
  optional: true,
  modelFamily: "mistral-5-nano",
  installDirName: MISTRAL_5_NANO_MODEL_DIR_NAME,
};

export const MISTRAL_5_NANO_TOKENIZER_COMPANION: PsionicCompanionFile = {
  id: "mistral-5-nano-tekken-tokenizer",
  name: "Mistral 5 Nano Tekken v15 Tokenizer",
  baseVariantId: MISTRAL_5_NANO_MXFP4_VARIANT.id,
  fileName: "tekken.json",
  downloadURL: `${MISTRAL_5_NANO_BASE_URL}/tekken.json`,
  sourceURL: "https://huggingface.co/mistralai/NemoChonk-Nano-95B-A7B-Preview",
  bytes: 33_528_416,
  expectedBytes: 33_528_416,
  sha256: "27aeaa4a09f008272de4fb4636d39e11822ac0fe6b6c7431344a191d8f1bb70c",
  diskHeadroomBytes: 64 * 1024 * 1024,
  description: "Mistral Tekken v15 262,144-vocab tokenizer (33.5 MB).",
  optional: true,
  modelFamily: "mistral-5-nano",
  installDirName: MISTRAL_5_NANO_MODEL_DIR_NAME,
};

export const MISTRAL_5_NANO_COMPANIONS: readonly PsionicCompanionFile[] = [
  MISTRAL_5_NANO_PARAMS_COMPANION,
  MISTRAL_5_NANO_INDEX_COMPANION,
  MISTRAL_5_NANO_TOKENIZER_COMPANION,
];

export const ZEALOT_BPE_32K_COMPANION: PsionicCompanionFile = {
  id: "zealot-bpe-32k",
  name: "Psionic Zealot 32K ByteLevel BPE Tokenizer",
  baseVariantId: ZEALOT_GATE_96M_Q8_V1_VARIANT.id,
  fileName: "zealot-bpe-32k.zbpe",
  downloadURL: `${ZEALOT_GATE_96M_Q8_V1_BASE_URL}/zealot-bpe-32k.zbpe`,
  sourceURL: "https://huggingface.co/OpenAgents/zealot-gate-96m-q8-v1",
  bytes: 129_944,
  expectedBytes: 129_944,
  sha256: "ada48017a9beaa5f03a521d2d35fb98757dd5f2d67aa332298a3398312244e99",
  diskHeadroomBytes: 4 * 1024 * 1024,
  description: "Psionic Zealot 32,768-vocab ByteLevel BPE tokenizer (130 KB).",
  optional: true,
  modelFamily: "zealot-gate-96m",
  installDirName: ZEALOT_GATE_MODEL_DIR_NAME,
  swarm: {
    piecesRoot: "c467df7054e61a4810c130265d8fd398135e00463650c8ac8eef9a1e1a241d19",
    infohashV2: "42567fe267667ff93d3450a34dcf99fa467aa636e4a0003279a27fc363a253f6",
    repoInfohashV1: "ffaf7e1ba7e2c3d21ab2d42b86a6a21cd7caa56b",
  },
};

export const ZEALOT_EVIDENCE_V2_COMPANION: PsionicCompanionFile = {
  id: "oa.zealot.evidence.v2",
  name: "Zealot Cartridge — Evidence Ranking v2 (ZCT1)",
  baseVariantId: ZEALOT_GATE_96M_Q8_V1_VARIANT.id,
  fileName: "oa.zealot.evidence.v2.zct1",
  downloadURL: `${ZEALOT_CARTRIDGES_V2_BASE_URL}/oa.zealot.evidence.v2.zct1`,
  sourceURL: "https://huggingface.co/OpenAgents/zealot-gate-96m-q8-v1",
  bytes: 1_748_712,
  expectedBytes: 1_748_712,
  sha256: "12972374829d45a8fa39938bb10df2506c22363c1ffe897bd4a2ce9d6ffbf0b2",
  diskHeadroomBytes: 8 * 1024 * 1024,
  description: "Wave-1 v2 ZCT1 cartridge for <|cand|> repository file & symbol evidence ranking (1.67 MB).",
  optional: true,
  modelFamily: "zealot-gate-96m",
  installDirName: `${ZEALOT_GATE_MODEL_DIR_NAME}/cartridges-v2`,
};

export const ZEALOT_FLAG_SEC_V2_COMPANION: PsionicCompanionFile = {
  id: "oa.zealot.flag-sec.v2",
  name: "Zealot Cartridge — Security Diff Audit v2 (ZCT1)",
  baseVariantId: ZEALOT_GATE_96M_Q8_V1_VARIANT.id,
  fileName: "oa.zealot.flag-sec.v2.zct1",
  downloadURL: `${ZEALOT_CARTRIDGES_V2_BASE_URL}/oa.zealot.flag-sec.v2.zct1`,
  sourceURL: "https://huggingface.co/OpenAgents/zealot-gate-96m-q8-v1",
  bytes: 1_753_368,
  expectedBytes: 1_753_368,
  sha256: "876a5689520ed2b68fe82e8999966f3dc37c76b9b62e935aec8517d5618708f3",
  diskHeadroomBytes: 8 * 1024 * 1024,
  description: "Wave-1 v2 ZCT1 cartridge for line-level security diff auditing (1.67 MB).",
  optional: true,
  modelFamily: "zealot-gate-96m",
  installDirName: `${ZEALOT_GATE_MODEL_DIR_NAME}/cartridges-v2`,
};

export const ZEALOT_META_ATTN_V2_COMPANION: PsionicCompanionFile = {
  id: "oa.zealot.meta-attn.v2",
  name: "Zealot Cartridge — Meta-Attention Log Pruner v2 (ZCT1)",
  baseVariantId: ZEALOT_GATE_96M_Q8_V1_VARIANT.id,
  fileName: "oa.zealot.meta-attn.v2.zct1",
  downloadURL: `${ZEALOT_CARTRIDGES_V2_BASE_URL}/oa.zealot.meta-attn.v2.zct1`,
  sourceURL: "https://huggingface.co/OpenAgents/zealot-gate-96m-q8-v1",
  bytes: 1_751_040,
  expectedBytes: 1_751_040,
  sha256: "018ac1e13803d2bd1da54de4a6059cbf34cbbc328b0a2fb1c1181f601dc1e1b1",
  diskHeadroomBytes: 8 * 1024 * 1024,
  description: "Wave-1 v2 ZCT1 cartridge for build/test log line salience pruning (1.67 MB).",
  optional: true,
  modelFamily: "zealot-gate-96m",
  installDirName: `${ZEALOT_GATE_MODEL_DIR_NAME}/cartridges-v2`,
};

export const ZEALOT_VERIFY_V2_COMPANION: PsionicCompanionFile = {
  id: "oa.zealot.verify.v2",
  name: "Zealot Cartridge — Completion Verifier v2 (ZCT1)",
  baseVariantId: ZEALOT_GATE_96M_Q8_V1_VARIANT.id,
  fileName: "oa.zealot.verify.v2.zct1",
  downloadURL: `${ZEALOT_CARTRIDGES_V2_BASE_URL}/oa.zealot.verify.v2.zct1`,
  sourceURL: "https://huggingface.co/OpenAgents/zealot-gate-96m-q8-v1",
  bytes: 1_750_264,
  expectedBytes: 1_750_264,
  sha256: "882ffcf4e7ebdeb7d48606ce4097d4066211a5c8972fa8fcf24b690c8850f778",
  diskHeadroomBytes: 8 * 1024 * 1024,
  description: "Wave-1 v2 ZCT1 cartridge for pre-stop verification & masked-failure detection (1.67 MB).",
  optional: true,
  modelFamily: "zealot-gate-96m",
  installDirName: `${ZEALOT_GATE_MODEL_DIR_NAME}/cartridges-v2`,
};

export const ZEALOT_ROUTE_V2_COMPANION: PsionicCompanionFile = {
  id: "oa.zealot.route.v2",
  name: "Zealot Cartridge — Step Router v2 (ZCT1)",
  baseVariantId: ZEALOT_GATE_96M_Q8_V1_VARIANT.id,
  fileName: "oa.zealot.route.v2.zct1",
  downloadURL: `${ZEALOT_CARTRIDGES_V2_BASE_URL}/oa.zealot.route.v2.zct1`,
  sourceURL: "https://huggingface.co/OpenAgents/zealot-gate-96m-q8-v1",
  bytes: 1_750_264,
  expectedBytes: 1_750_264,
  sha256: "3e711b3e347a4b7961cc7f693c799477d2571dcff2f4f41a658e4a776d05a5e1",
  diskHeadroomBytes: 8 * 1024 * 1024,
  description: "Wave-1 v2 ZCT1 cartridge for FAST_LOCAL / THINK_LOCAL / DEEP_FRONTIER routing (1.67 MB).",
  optional: true,
  modelFamily: "zealot-gate-96m",
  installDirName: `${ZEALOT_GATE_MODEL_DIR_NAME}/cartridges-v2`,
};

export const ZEALOT_CARTRIDGES_V2_COMPANIONS: readonly PsionicCompanionFile[] = [
  ZEALOT_EVIDENCE_V2_COMPANION,
  ZEALOT_FLAG_SEC_V2_COMPANION,
  ZEALOT_META_ATTN_V2_COMPANION,
  ZEALOT_VERIFY_V2_COMPANION,
  ZEALOT_ROUTE_V2_COMPANION,
];

export interface ZealotPinnedCartridgeSpec {
  readonly id: string;
  readonly fileName: string;
  readonly expectedBytes: number;
  readonly sha256: string;
}

/**
 * Previous Ironwood State-first compact `v3.4c` 8-cartridge Zeratul System One bank
 * (`route.v3.4c` + `verify.v3.4` + `flag-sec/bug.v3.3` + `4× v3`), retained as verified fallback.
 */
export const ZEALOT_ZERATUL_CALIBRATED_V34C_CARTRIDGES: readonly ZealotPinnedCartridgeSpec[] = [
  {
    id: "oa.zealot.route.v3.4c",
    fileName: "oa.zealot.route.v3.4c.zct1",
    expectedBytes: 1_750_264,
    sha256: "8ae6f3975a08b41b93b30dfe89654ed5fa306259c4c3c5e162b553befd2e82a3",
  },
  {
    id: "oa.zealot.verify.v3.4",
    fileName: "oa.zealot.verify.v3.4.zct1",
    expectedBytes: 1_750_264,
    sha256: "96f889b2267bc29c495291e7253d9fffdd38b7bccb0592c05cfdb4493bb32d32",
  },
  {
    id: "oa.zealot.flag-sec.v3.3",
    fileName: "oa.zealot.flag-sec.v3.3.zct1",
    expectedBytes: 1_753_368,
    sha256: "29a02f740425c916bf0b1f76b7b7703a75570c4041bd7cfa4974b57a0573d55c",
  },
  {
    id: "oa.zealot.flag-bug.v3.3",
    fileName: "oa.zealot.flag-bug.v3.3.zct1",
    expectedBytes: 1_753_368,
    sha256: "2bc1ca26c5a76586e50e69d73c47e2e0e56d1be67f6806494cbd53133d15494c",
  },
  {
    id: "oa.zealot.evidence.v3",
    fileName: "oa.zealot.evidence.v3.zct1",
    expectedBytes: 1_748_712,
    sha256: "e1a0c80d8c0ecea8cb5f126c90d041fac46cf19bdbcc4a5b05f478bb7f069a2f",
  },
  {
    id: "oa.zealot.meta-attn.v3",
    fileName: "oa.zealot.meta-attn.v3.zct1",
    expectedBytes: 1_751_040,
    sha256: "71679b5749f1e48a8a8502cec329f349a45b53eaa83211af4c2750cf165fc072",
  },
  {
    id: "oa.zealot.exec-route.v3",
    fileName: "oa.zealot.exec-route.v3.zct1",
    expectedBytes: 1_750_264,
    sha256: "e1dc99cf35555ea452007c2713d1b9d9e79f218b43d636ad198ccf76b49eddcc",
  },
  {
    id: "oa.zealot.select.v3",
    fileName: "oa.zealot.select.v3.zct1",
    expectedBytes: 1_748_712,
    sha256: "8db56d3f1eb032faa864823a32cd2632de04f0ffb1a2be3a15ed4e4908bb1cf0",
  },
];

/**
 * Previous Ironwood calibrated 8-cartridge Zeratul System One bank (`route.v3.2` + `verify.v3.2`),
 * retained as verified fallback when `v3.4c` is not yet staged on disk.
 */
export const ZEALOT_ZERATUL_CALIBRATED_V33_CARTRIDGES: readonly ZealotPinnedCartridgeSpec[] = [
  {
    id: "oa.zealot.route.v3.2",
    fileName: "oa.zealot.route.v3.2.zct1",
    expectedBytes: 1_750_264,
    sha256: "ca3893817e3c84f09a3faf7bb82b015b5929d4b652092792f624814e5b58e072",
  },
  {
    id: "oa.zealot.verify.v3.2",
    fileName: "oa.zealot.verify.v3.2.zct1",
    expectedBytes: 1_750_264,
    sha256: "04f81cd59fa0bff92d82c0c0e098a5fac3f5c877308273cd38f96e49e660f57e",
  },
  {
    id: "oa.zealot.flag-sec.v3.3",
    fileName: "oa.zealot.flag-sec.v3.3.zct1",
    expectedBytes: 1_753_368,
    sha256: "29a02f740425c916bf0b1f76b7b7703a75570c4041bd7cfa4974b57a0573d55c",
  },
  {
    id: "oa.zealot.flag-bug.v3.3",
    fileName: "oa.zealot.flag-bug.v3.3.zct1",
    expectedBytes: 1_753_368,
    sha256: "2bc1ca26c5a76586e50e69d73c47e2e0e56d1be67f6806494cbd53133d15494c",
  },
  {
    id: "oa.zealot.evidence.v3",
    fileName: "oa.zealot.evidence.v3.zct1",
    expectedBytes: 1_748_712,
    sha256: "e1a0c80d8c0ecea8cb5f126c90d041fac46cf19bdbcc4a5b05f478bb7f069a2f",
  },
  {
    id: "oa.zealot.meta-attn.v3",
    fileName: "oa.zealot.meta-attn.v3.zct1",
    expectedBytes: 1_751_040,
    sha256: "71679b5749f1e48a8a8502cec329f349a45b53eaa83211af4c2750cf165fc072",
  },
  {
    id: "oa.zealot.exec-route.v3",
    fileName: "oa.zealot.exec-route.v3.zct1",
    expectedBytes: 1_750_264,
    sha256: "e1dc99cf35555ea452007c2713d1b9d9e79f218b43d636ad198ccf76b49eddcc",
  },
  {
    id: "oa.zealot.select.v3",
    fileName: "oa.zealot.select.v3.zct1",
    expectedBytes: 1_748_712,
    sha256: "8db56d3f1eb032faa864823a32cd2632de04f0ffb1a2be3a15ed4e4908bb1cf0",
  },
];

export const ZEALOT_COMPANIONS: readonly PsionicCompanionFile[] = [
  ZEALOT_BPE_32K_COMPANION,
  ...ZEALOT_CARTRIDGES_V2_COMPANIONS,
];

export const PSIONIC_COMPANION_CATALOG: readonly PsionicCompanionFile[] = [
  DSPARK_MTP_COMPANION,
  ...QWEN4_COMPANIONS,
  ...NEMOTRON_DECISION_COMPANIONS,
  ...ZEALOT_COMPANIONS,
  ...MISTRAL_5_NANO_COMPANIONS,
  ...MUSE_GLIMMER_1_5_COMPANIONS,
];

export function resolveVariantModelFamily(
  variant: Pick<PsionicModelVariant, "id" | "modelFamily"> | undefined | null,
): PsionicModelFamily {
  if (!variant) return "inkling-2-mini";
  if (variant.modelFamily) return variant.modelFamily;
  if (variant.id.startsWith("qwen4-")) return "qwen4-35b-a3b";
  if (variant.id.startsWith("nemotron-")) return "nemotron-3.5-decision-8b";
  if (variant.id.startsWith("zealot-")) return "zealot-gate-96m";
  if (variant.id.startsWith("mistral-5-nano")) return "mistral-5-nano";
  if (variant.id.startsWith("muse-glimmer")) return "muse-glimmer-1.5";
  return "inkling-2-mini";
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

function resolveUsableDeviceBudgetForSelection(hwReport: PsionicHardwareSelectionReport): {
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
  hwReport: PsionicHardwareSelectionReport,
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
  hwReport: PsionicHardwareSelectionReport,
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

  const allAreNonChatSidecars =
    catalog.length > 0 &&
    catalog.every((v) => {
      const fam = resolveVariantModelFamily(v);
      return fam === "zealot-gate-96m" || fam === "nemotron-3.5-decision-8b";
    });

  const candidates = catalog
    .filter(
      (v) =>
        !v.isCustom &&
        v.baseVariantId === null &&
        v.expectedBytes > 0 &&
        (includeAuth || !v.requiresHFToken) &&
        (allAreNonChatSidecars || resolveVariantModelFamily(v) !== "zealot-gate-96m"),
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

export function selectQwen4ExecutionTier(
  hwReport: PsionicHardwareSelectionReport,
  options: {
    readonly workspaceProfile?: Q4c1WorkspaceProfile | undefined;
    readonly cartridgesAvailable?: boolean | undefined;
    readonly ignoreDiskSpace?: boolean | undefined;
  } = {},
): Qwen4ExecutionTierSelection {
  return selectQwen4ExecutionTierWithCatalog(
    hwReport,
    QWEN4_MODEL_CATALOG,
    QWEN4_35B_A3B_IQ2XS,
    selectRecommendedLocalVariant,
    options,
  );
}

export interface PsionicDecisionModelSpec {
  readonly id: string;
  readonly name: string;
  readonly modelId: string;
  readonly revision: string;
  readonly precision: "BF16" | "NVFP4" | "FP32" | "FeQ8" | "DQ8V0001";
  readonly architecture: string;
  readonly license: string;
  readonly totalBytes: number;
  readonly minRamGB: number;
  readonly minVramGB: number;
  readonly defaultPort: number;
  readonly shards: ReadonlyArray<{
    readonly name: string;
    readonly bytes: number;
    readonly sha256: string;
    readonly swarm?: SwarmLocator;
  }>;
  readonly tokenizerSha256: string;
  readonly sourceURL: string;
  readonly repoBtih?: string;
  readonly repoBtmh?: string;
  readonly nostrEventId?: string;
}

export const NEMOTRON_3_5_DECISION_8B_BF16_SPEC: PsionicDecisionModelSpec = {
  id: "nemotron-3.5-decision-8b-bf16",
  name: "NVIDIA Nemotron 3.5 Decision 8B (BF16)",
  modelId: "nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16",
  revision: "23d5cfcfa6df559b92b1d4be81c7d980055f829e",
  precision: "BF16",
  architecture: "Ministral 3 8.49B dense Transformer, bidirectional / packed decision attention",
  license: "OpenMDW-1.1",
  totalBytes: 16_979_143_792,
  minRamGB: 32,
  minVramGB: 24,
  defaultPort: 8094,
  shards: [
    {
      name: "model-00001-of-00004.safetensors",
      bytes: 4_999_723_728,
      sha256: "ac1ec6b8189f867d27614747c03dbcc537b47fe6b0c0d7377e0e37b0e96d1cb7",
    },
    {
      name: "model-00002-of-00004.safetensors",
      bytes: 4_999_819_336,
      sha256: "165a2e1be3da6ce8e32feb0e30506bbb605f59eabb3d003e1910d5d94ac9137b",
    },
    {
      name: "model-00003-of-00004.safetensors",
      bytes: 4_915_916_168,
      sha256: "d79962cd5fb59efe2e18ff2b024877c270950877785af9edf55463a6506b9248",
    },
    {
      name: "model-00004-of-00004.safetensors",
      bytes: 2_063_684_560,
      sha256: "48624310c2c413eff054fda2bd1cdb0dc27ce65b820d31c1c554879332499c55",
    },
  ],
  tokenizerSha256: "623c34567aebb18582765289fbe23d901c62704d6518d71866e0e58db892b5b7",
  sourceURL: "https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16",
};

export const NEMOTRON_3_5_DECISION_8B_NVFP4_SPEC: PsionicDecisionModelSpec = {
  id: "nemotron-3.5-decision-8b-nvfp4",
  name: "NVIDIA Nemotron 3.5 Decision 8B (NVFP4)",
  modelId: "nvidia/NVIDIA-Nemotron-3.5-Decision-8B-NVFP4",
  revision: "ef1a265d1bb1cf78685ef48cf249a9e3e0b28535",
  precision: "NVFP4",
  architecture: "Ministral 3 8.49B dense Transformer (FP8+NVFP4), bidirectional / packed decision attention",
  license: "OpenMDW-1.1",
  totalBytes: 7_090_089_840,
  minRamGB: 16,
  minVramGB: 12,
  defaultPort: 8094,
  shards: [
    {
      name: "model.safetensors",
      bytes: 7_090_089_840,
      sha256: "a2da22b9a29275b583ada99ddbf7022c9d8c142c37a917c53ad1d7fb4db2c443",
    },
  ],
  tokenizerSha256: "623c34567aebb18582765289fbe23d901c62704d6518d71866e0e58db892b5b7",
  sourceURL: "https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Decision-8B-NVFP4",
};

export const ZEALOT_BASE_96M_V1_SPEC: PsionicDecisionModelSpec = {
  id: "zealot-base-96m-v1",
  name: "Psionic Zealot Base 96M v1 (4K Bidirectional Trunk)",
  modelId: "OpenAgents/zealot-base-96m-v1",
  revision: "4704af6ade3bcb3c05fb269bd84a7c53760a3d59",
  precision: "FP32",
  architecture:
    "Psionic FastEncoder 96.0M (V=32,768, d=768, L=16, d_ff=1,280, QK-RMSNorm, Sigmoid Output Gate, x0 Value Skip, 4K RoPE 50k)",
  license: "Apache-2.0",
  totalBytes: 239_448_408,
  minRamGB: 4,
  minVramGB: 0,
  defaultPort: 8094,
  shards: [
    {
      name: "model.safetensors",
      bytes: 239_448_408,
      sha256: "c5bbcae6cd3148f782cea409f0b858e7cf692dc2ff4230203e07fc3874a618f5",
      swarm: {
        piecesRoot: "899cc02f0ceb7b3ecc67f1a1af168abaff7bb87cbf6faf18264109153eafb6c9",
        infohashV2: "b5a88fa0c893fb0e95d64e6ff221a2e76e2eb7427e94b7099aa6a6758b8cd45a",
        repoInfohashV1: "9dae0b7d67eed551caff11fa1ac7e6f9b2b5dee7",
      },
    },
  ],
  tokenizerSha256: "ada48017a9beaa5f03a521d2d35fb98757dd5f2d67aa332298a3398312244e99",
  sourceURL: "https://huggingface.co/OpenAgents/zealot-base-96m-v1",
  repoBtih: "9dae0b7d67eed551caff11fa1ac7e6f9b2b5dee7",
  repoBtmh: "b5cee3da755b91c42f0c2ae245d2fc7838d7cb79066a5cafa5749a10b353a409",
  nostrEventId: "41c117da4b9f6601a341a3a9438606d3f79b3a761b32aaf065dc48aad715eb0c",
};

export const ZEALOT_GATE_96M_Q8_V1_SPEC: PsionicDecisionModelSpec = {
  id: "zealot-gate-96m-q8-v1",
  name: "Psionic Zealot Gate 96M Q8 v1 (FeQ8 Int8 + Watchdog + Redact)",
  modelId: "OpenAgents/zealot-gate-96m-q8-v1",
  revision: "0b4c4cc7e6cb688a3055836390137ed3709bea98",
  precision: "FeQ8",
  architecture:
    "Psionic FastEncoder 96.0M Symmetric Zero-Safe FeQ8 Int8 + state_sees_no_questions <|cand|> + Zealot-Watchdog + 7-tag BIO Zealot-Redact",
  license: "Apache-2.0",
  totalBytes: 95_301_464,
  minRamGB: 1,
  minVramGB: 0,
  defaultPort: 8094,
  shards: [
    {
      name: "zealot-gate-96m-q8-v1.zq8",
      bytes: 95_171_520,
      sha256: "a7674c0e1f7d33844ad6161131f23ac942355454107e077626edfc9f8b1e7a88",
      swarm: {
        piecesRoot: "0e196fc6ba748846e831e7e81b55cacf48f9ad3cc0fcec1b00786edbbe8ebef6",
        infohashV2: "ef0aea4a33c5e4efd67ea9a8330fec46afbe7705152c6ab99c856c80e2b479e4",
        repoInfohashV1: "ffaf7e1ba7e2c3d21ab2d42b86a6a21cd7caa56b",
      },
    },
    {
      name: "zealot-bpe-32k.zbpe",
      bytes: 129_944,
      sha256: "ada48017a9beaa5f03a521d2d35fb98757dd5f2d67aa332298a3398312244e99",
      swarm: {
        piecesRoot: "c467df7054e61a4810c130265d8fd398135e00463650c8ac8eef9a1e1a241d19",
        infohashV2: "42567fe267667ff93d3450a34dcf99fa467aa636e4a0003279a27fc363a253f6",
        repoInfohashV1: "ffaf7e1ba7e2c3d21ab2d42b86a6a21cd7caa56b",
      },
    },
  ],
  tokenizerSha256: "ada48017a9beaa5f03a521d2d35fb98757dd5f2d67aa332298a3398312244e99",
  sourceURL: "https://huggingface.co/OpenAgents/zealot-gate-96m-q8-v1",
  repoBtih: "ffaf7e1ba7e2c3d21ab2d42b86a6a21cd7caa56b",
  repoBtmh: "8b62ce02b24ea758de7282afec1e77f621b425f70260e45b40801765cee3a27f",
  nostrEventId: "fff18b480f0e266892873a459284a2bc7240d0ed0861e580beee0c582d05b121",
};

export * from "./catalogDragoonV4.ts";
export * from "./catalogZealotV5.ts";


