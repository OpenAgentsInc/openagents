// Firm reason: 6 (Electron desktop main-process Psionic Inkling 2 Mini model catalog in Node.js)

export type PsionicOverlayKind = "lora" | "maple";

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
  /** Content-addressed BEP 52 BitTorrent v2 swarm locator when indexed. */
  readonly swarm?: SwarmLocator;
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

export const PSIONIC_MODEL_CATALOG: readonly PsionicModelVariant[] = [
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

/** Optional DSpark multi-token prediction draft head stored beside the base checkpoint. */
export const DSPARK_MTP_COMPANION: PsionicCompanionFile = {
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

export function getVariantById(
  id: string,
  catalog: readonly PsionicModelVariant[] = PSIONIC_MODEL_CATALOG,
): PsionicModelVariant | undefined {
  return catalog.find((entry) => entry.id === id);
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
