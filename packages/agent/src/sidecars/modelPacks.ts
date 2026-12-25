/**
 * Declarative Local Model Pack manifest for Psionic Code & OpenAgents Desktop.
 *
 * PQ4A (`pq4a`) is the default recommended pack for capable Apple Silicon (`>= 24 GB`)
 * and NVIDIA CUDA (`>= 16 GB VRAM`) hosts, pairing hardware-matched Qwen4-35B-A3B base
 * weights with the PQ4A v24_L11_24 surgical LoRA and DFlash2 B=8 speculative drafter.
 * Additional local models (e.g. `inkling-2-mini`, future checkpoints) register here cleanly.
 */
import {
  DSPARK_MTP_COMPANION,
  INKLING_MODEL_CATALOG,
  MISTRAL_5_NANO_INDEX_COMPANION,
  MISTRAL_5_NANO_MXFP4_VARIANT,
  MISTRAL_5_NANO_PARAMS_COMPANION,
  MISTRAL_5_NANO_TOKENIZER_COMPANION,
  MUSE_GLIMMER_1_5_DFLASH2_COMPANION,
  MUSE_GLIMMER_1_5_INT4_COMPANIONS,
  MUSE_GLIMMER_1_5_INT4_FQ4_VARIANT,
  MUSE_GLIMMER_1_5_MMPROJ_COMPANION,
  MUSE_GLIMMER_1_5_PG15A_CONFIG_COMPANION,
  MUSE_GLIMMER_1_5_PG15A_LORA_COMPANION,
  MUSE_GLIMMER_1_5_Q4K_VARIANT,
  NEMOTRON_3_5_DECISION_8B_BF16_VARIANT,
  NEMOTRON_DECISION_CONFIG_COMPANION,
  NEMOTRON_DECISION_MODEL_CATALOG,
  NEMOTRON_DECISION_TOKENIZER_COMPANION,
  PSIONIC_COMPANION_CATALOG,
  QWEN4_35B_A3B_IQ2XS,
  QWEN4_35B_A3B_Q4KM,
  QWEN4_35B_A3B_Q8_0,
  QWEN4_DFLASH2_COMPANION,
  QWEN4_DFLASH2_CONFIG_COMPANION,
  QWEN4_MMPROJ_BF16_COMPANION,
  QWEN4_MODEL_CATALOG,
  QWEN4_MTP_Q4KM_COMPANION,
  QWEN4_PQ4A_LORA_COMPANION,
  ZEALOT_BPE_32K_COMPANION,
  ZEALOT_CARTRIDGES_V2_COMPANIONS,
  ZEALOT_GATE_96M_Q8_V1_VARIANT,
  ZEALOT_GATE_MODEL_CATALOG,
  getCompanionById,
  selectRecommendedLocalVariant,
  type PsionicCompanionFile,
  type PsionicHardwareSelectionReport,
  type PsionicModelVariant,
} from "./catalog.ts";

export interface LocalModelPack {
  readonly id: string;
  readonly displayName: string;
  readonly shortName: string;
  readonly tagline: string;
  readonly defaultRecommended: boolean;
  readonly engineBinary:
    | "psionic-qwen4-serve"
    | "psionic-nemochonk-serve"
    | "psionic-glimmer-serve"
    | "psionic-inkling-serve"
    | "psionic-decision-serve"
    | "psionic-zealot-gate-serve";
  readonly cloudEquivalentModelId: string;
  readonly requiredCompanionIds: readonly string[];
  readonly defaultCompanionIds: readonly string[];
  readonly optionalCompanionIds: readonly string[];
  readonly selectBaseVariant: (
    hw: PsionicHardwareSelectionReport,
    opts?: { readonly preferHighQuality?: boolean | undefined },
  ) => PsionicModelVariant | null;
}

export interface PlannedLocalModelPack {
  readonly pack: LocalModelPack;
  readonly baseVariant: PsionicModelVariant;
  readonly companions: readonly PsionicCompanionFile[];
  readonly totalBytes: number;
  readonly requiredDiskBytes: number;
}

export type FirstRunLocalRecommendation =
  | {
      readonly tier: "pq4a-ready";
      readonly primary: PlannedLocalModelPack;
      readonly decisionPack?: PlannedLocalModelPack | undefined;
      readonly alternatives: readonly PlannedLocalModelPack[];
      readonly summary: string;
    }
  | {
      readonly tier: "compact-only";
      readonly primary: PlannedLocalModelPack;
      readonly decisionPack?: PlannedLocalModelPack | undefined;
      readonly alternatives: readonly PlannedLocalModelPack[];
      readonly reasonPq4aSkipped: string;
      readonly summary: string;
    }
  | {
      readonly tier: "cloud-only";
      readonly reason: string;
      readonly summary: string;
    };

const FIRST_RUN_DISK_HEADROOM_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB safety margin for repack/prefix cache

export const PQ4A_MODEL_PACK: LocalModelPack = {
  id: "pq4a",
  displayName: "PQ4A 1224 — Psionic Qwen 4 Abliterated",
  shortName: "PQ4A",
  tagline: "Flagship local coding model (v37_L11_24 / v35_L11_24) + DFlash2 3-4x drafter ($0.00)",
  defaultRecommended: true,
  engineBinary: "psionic-qwen4-serve",
  cloudEquivalentModelId: "openagents/pq4a",
  requiredCompanionIds: [QWEN4_PQ4A_LORA_COMPANION.id],
  defaultCompanionIds: [
    QWEN4_DFLASH2_COMPANION.id,
    QWEN4_DFLASH2_CONFIG_COMPANION.id,
  ],
  optionalCompanionIds: [
    QWEN4_MMPROJ_BF16_COMPANION.id,
    QWEN4_MTP_Q4KM_COMPANION.id,
  ],
  selectBaseVariant: (hw, opts) => {
    // Prefer Q4_K_M as the fast balanced default on 36GB+ Mac / 24GB+ CUDA unless Q8_0 is explicitly requested.
    const preferredOrder = opts?.preferHighQuality
      ? [QWEN4_35B_A3B_Q8_0, QWEN4_35B_A3B_Q4KM, QWEN4_35B_A3B_IQ2XS]
      : [QWEN4_35B_A3B_Q4KM, QWEN4_35B_A3B_IQ2XS, QWEN4_35B_A3B_Q8_0];
    for (const candidate of preferredOrder) {
      const picked = selectRecommendedLocalVariant(hw, [candidate]);
      if (picked) return picked;
    }
    return selectRecommendedLocalVariant(hw, QWEN4_MODEL_CATALOG);
  },
};

export const INKLING_2_MINI_MODEL_PACK: LocalModelPack = {
  id: "inkling-2-mini",
  displayName: "Inkling 2 Mini",
  shortName: "Inkling 2 Mini",
  tagline: "Compact local coding model for 12-23 GB RAM / 8-15 GB VRAM",
  defaultRecommended: false,
  engineBinary: "psionic-inkling-serve",
  cloudEquivalentModelId: "openagents/inkling-2-mini-64k",
  requiredCompanionIds: [],
  defaultCompanionIds: [DSPARK_MTP_COMPANION.id],
  optionalCompanionIds: [],
  selectBaseVariant: (hw) => selectRecommendedLocalVariant(hw, INKLING_MODEL_CATALOG),
};

export const NEMOTRON_DECISION_8B_MODEL_PACK: LocalModelPack = {
  id: "nemotron-decision-8b",
  displayName: "NVIDIA Nemotron 3.5 Decision 8B (SystemOne)",
  shortName: "Decision 8B",
  tagline: "Local SystemOne tool-safety, escalation & audit control plane ($0.00)",
  defaultRecommended: true,
  engineBinary: "psionic-decision-serve",
  cloudEquivalentModelId: "openagents/nemotron-3.5-decision-8b",
  requiredCompanionIds: [
    NEMOTRON_DECISION_CONFIG_COMPANION.id,
    NEMOTRON_DECISION_TOKENIZER_COMPANION.id,
  ],
  defaultCompanionIds: [],
  optionalCompanionIds: [],
  selectBaseVariant: (hw) => {
    // Decision-8B runs on Apple Silicon Metal (>= 32 GB RAM) or Linux/Windows CPU/CUDA (>= 32 GB RAM or >= 24 GB VRAM).
    const diskOk =
      hw.freeDiskBytes <= 0 ||
      hw.freeDiskBytes >=
        NEMOTRON_3_5_DECISION_8B_BF16_VARIANT.expectedBytes + FIRST_RUN_DISK_HEADROOM_BYTES;
    if (!diskOk) return null;
    if (hw.platform === "darwin" && hw.arch === "arm64") {
      return hw.systemRamGB >= NEMOTRON_3_5_DECISION_8B_BF16_VARIANT.minRamGB
        ? NEMOTRON_3_5_DECISION_8B_BF16_VARIANT
        : null;
    }
    if (hw.platform === "linux") {
      return hw.systemRamGB >= NEMOTRON_3_5_DECISION_8B_BF16_VARIANT.minRamGB ||
        hw.gpuVramTotalGB >= NEMOTRON_3_5_DECISION_8B_BF16_VARIANT.minVramGB
        ? NEMOTRON_3_5_DECISION_8B_BF16_VARIANT
        : null;
    }
    return selectRecommendedLocalVariant(hw, NEMOTRON_DECISION_MODEL_CATALOG);
  },
};

export const MISTRAL_5_NANO_MODEL_PACK: LocalModelPack = {
  id: "mistral-5-nano",
  displayName: "Mistral 5 Nano — NemoChonk 95B-A7B",
  shortName: "Mistral 5 Nano",
  tagline: "95B total / 7B active MXFP4 Shortcut MoE on Apple Metal 4 & NVIDIA CUDA ($0.00)",
  defaultRecommended: false,
  engineBinary: "psionic-nemochonk-serve",
  cloudEquivalentModelId: "local/mistral-5-nano",
  requiredCompanionIds: [
    MISTRAL_5_NANO_PARAMS_COMPANION.id,
    MISTRAL_5_NANO_INDEX_COMPANION.id,
    MISTRAL_5_NANO_TOKENIZER_COMPANION.id,
  ],
  defaultCompanionIds: [],
  optionalCompanionIds: [],
  selectBaseVariant: (hw) => {
    const diskOk =
      hw.freeDiskBytes <= 0 ||
      hw.freeDiskBytes >=
        MISTRAL_5_NANO_MXFP4_VARIANT.expectedBytes + FIRST_RUN_DISK_HEADROOM_BYTES;
    if (!diskOk) return null;
    if (hw.platform === "darwin" && hw.arch === "arm64") {
      return hw.systemRamGB >= MISTRAL_5_NANO_MXFP4_VARIANT.minRamGB
        ? MISTRAL_5_NANO_MXFP4_VARIANT
        : null;
    }
    if (hw.platform === "linux" && hw.arch === "x64") {
      return hw.systemRamGB >= MISTRAL_5_NANO_MXFP4_VARIANT.minRamGB &&
        hw.gpuVramTotalGB >= MISTRAL_5_NANO_MXFP4_VARIANT.minVramGB
        ? MISTRAL_5_NANO_MXFP4_VARIANT
        : null;
    }
    return null;
  },
};

export const MUSE_GLIMMER_1_5_MODEL_PACK: LocalModelPack = {
  id: "muse-glimmer-1.5",
  displayName: "Muse Glimmer 1.5 — 30B + PG15A + DFlash2",
  shortName: "Muse Glimmer 1.5",
  tagline:
    "Meta 30B Dense Hybrid SWA/Global QAD INT4 + PG15A surgical LoRA + DFlash2 B=16 drafter ($0.00)",
  defaultRecommended: false,
  engineBinary: "psionic-glimmer-serve",
  cloudEquivalentModelId: "openagents/muse-glimmer-1.5",
  requiredCompanionIds: [MUSE_GLIMMER_1_5_DFLASH2_COMPANION.id],
  defaultCompanionIds: [
    MUSE_GLIMMER_1_5_PG15A_LORA_COMPANION.id,
    MUSE_GLIMMER_1_5_PG15A_CONFIG_COMPANION.id,
  ],
  optionalCompanionIds: [
    MUSE_GLIMMER_1_5_MMPROJ_COMPANION.id,
    ...MUSE_GLIMMER_1_5_INT4_COMPANIONS.map((c) => c.id),
  ],
  selectBaseVariant: (hw, opts) => {
    const base = opts?.preferHighQuality
      ? MUSE_GLIMMER_1_5_INT4_FQ4_VARIANT
      : MUSE_GLIMMER_1_5_Q4K_VARIANT;
    const totalBytes = base.expectedBytes + MUSE_GLIMMER_1_5_DFLASH2_COMPANION.expectedBytes;
    const diskOk =
      hw.freeDiskBytes <= 0 ||
      hw.freeDiskBytes >= totalBytes + FIRST_RUN_DISK_HEADROOM_BYTES;
    if (!diskOk) return null;
    if (hw.platform === "darwin" && hw.arch === "arm64") {
      return hw.systemRamGB >= base.minRamGB ? base : null;
    }
    if (hw.platform === "linux") {
      return hw.gpuVramTotalGB >= base.minVramGB ? base : null;
    }
    return null;
  },
};

export const ZEALOT_SYSTEM_ONE_PACK: LocalModelPack = {
  id: "zealot-system-one",
  displayName: "Zealot System One — 96M FeQ8 + 5× ZCT1 Cartridges",
  shortName: "Zealot System One",
  tagline:
    "Sub-2ms local System One encoder + Evidence, Flag-Sec, MetaAttn, Verify & Route ZCT1 cartridges (~104 MB)",
  defaultRecommended: true,
  engineBinary: "psionic-zealot-gate-serve",
  cloudEquivalentModelId: "openagents/zealot-gate-96m-q8-v1",
  requiredCompanionIds: [
    ZEALOT_BPE_32K_COMPANION.id,
    ...ZEALOT_CARTRIDGES_V2_COMPANIONS.map((c) => c.id),
  ],
  defaultCompanionIds: [],
  optionalCompanionIds: [],
  selectBaseVariant: (hw) => {
    const totalExpected =
      ZEALOT_GATE_96M_Q8_V1_VARIANT.expectedBytes +
      ZEALOT_BPE_32K_COMPANION.expectedBytes +
      ZEALOT_CARTRIDGES_V2_COMPANIONS.reduce((sum, c) => sum + c.expectedBytes, 0);
    const diskOk =
      hw.freeDiskBytes <= 0 ||
      hw.freeDiskBytes >= totalExpected + 256 * 1024 * 1024;
    if (!diskOk) return null;
    if (hw.systemRamGB > 0 && hw.systemRamGB < ZEALOT_GATE_96M_Q8_V1_VARIANT.minRamGB) {
      return null;
    }
    return selectRecommendedLocalVariant(hw, ZEALOT_GATE_MODEL_CATALOG, {
      ignoreDiskSpace: true,
    }) ?? ZEALOT_GATE_96M_Q8_V1_VARIANT;
  },
};

export const LOCAL_MODEL_PACKS: readonly LocalModelPack[] = [
  PQ4A_MODEL_PACK,
  ZEALOT_SYSTEM_ONE_PACK,
  MISTRAL_5_NANO_MODEL_PACK,
  MUSE_GLIMMER_1_5_MODEL_PACK,
  NEMOTRON_DECISION_8B_MODEL_PACK,
  INKLING_2_MINI_MODEL_PACK,
];

export function getLocalModelPack(id: string): LocalModelPack | undefined {
  const lower = id.trim().toLowerCase();
  if (lower === "local/pq4a" || lower === "qwen4" || lower === "pq4a") {
    return PQ4A_MODEL_PACK;
  }
  if (
    lower === "local/mistral-5-nano" ||
    lower === "mistral-5-nano" ||
    lower === "mistral5-nano" ||
    lower === "nemochonk" ||
    lower === "nemochonk-nano"
  ) {
    return MISTRAL_5_NANO_MODEL_PACK;
  }
  if (
    lower === "local/muse-glimmer-1.5" ||
    lower === "openagents/muse-glimmer-1.5" ||
    lower === "openagents/muse-glimmer-1.5-confidential" ||
    lower === "muse-glimmer-1.5" ||
    lower === "muse-glimmer" ||
    lower === "glimmer-1.5" ||
    lower === "glimmer" ||
    lower === "local/glimmer"
  ) {
    return MUSE_GLIMMER_1_5_MODEL_PACK;
  }
  if (
    lower === "zealot" ||
    lower === "zealot-system-one" ||
    lower === "zealot-gate-96m-q8-v1" ||
    lower === "local/zealot-gate-96m-q8-v1" ||
    lower === "psionic/zeratul-system-one"
  ) {
    return ZEALOT_SYSTEM_ONE_PACK;
  }
  if (
    lower === "local/nemotron-3.5-decision-8b" ||
    lower === "nemotron-3.5-decision-8b" ||
    lower === "nemotron-decision-8b" ||
    lower === "decision-8b" ||
    lower === "decision" ||
    lower === "nemotron"
  ) {
    return NEMOTRON_DECISION_8B_MODEL_PACK;
  }
  if (
    lower === "local/psionic-inkling-2-mini" ||
    lower === "inkling" ||
    lower === "inkling-2-mini"
  ) {
    return INKLING_2_MINI_MODEL_PACK;
  }
  return LOCAL_MODEL_PACKS.find((p) => p.id === lower);
}

/**
 * Plan the lightweight ~104 MB Zealot System One + 5× ZCT1 cartridge pack alongside a primary
 * local coding model (`PQ4A` / `Zeratul`).
 */
export function planZealotSystemOnePack(
  hw: PsionicHardwareSelectionReport,
  alongsideBytes = 0,
): PlannedLocalModelPack | undefined {
  const base = ZEALOT_SYSTEM_ONE_PACK.selectBaseVariant(hw);
  if (!base) return undefined;
  const companions = resolvePackCompanions(ZEALOT_SYSTEM_ONE_PACK);
  const companionBytes = companions.reduce((sum, c) => sum + c.expectedBytes, 0);
  const totalBytes = base.expectedBytes + companionBytes;
  const requiredDiskBytes = totalBytes + 256 * 1024 * 1024;
  if (hw.freeDiskBytes > 0 && hw.freeDiskBytes < alongsideBytes + requiredDiskBytes) {
    return undefined;
  }
  return {
    pack: ZEALOT_SYSTEM_ONE_PACK,
    baseVariant: base,
    companions,
    totalBytes,
    requiredDiskBytes,
  };
}

/**
 * Plan the optional local Nemotron-3.5-Decision-8B SystemOne companion pack when the host
 * has enough memory AND enough remaining free disk space alongside `alongsideBytes`.
 */
export function planDecisionModelPack(
  hw: PsionicHardwareSelectionReport,
  alongsideBytes = 0,
): PlannedLocalModelPack | undefined {
  const base = NEMOTRON_DECISION_8B_MODEL_PACK.selectBaseVariant(hw);
  if (!base) return undefined;
  const planned = buildPlannedPack(NEMOTRON_DECISION_8B_MODEL_PACK, base);
  if (hw.freeDiskBytes > 0 && hw.freeDiskBytes < alongsideBytes + planned.requiredDiskBytes) {
    return undefined;
  }
  return planned;
}

export function resolvePackCompanions(
  pack: LocalModelPack,
  opts: { readonly includeDefaultCompanions?: boolean | undefined } = {},
): readonly PsionicCompanionFile[] {
  const includeDefaults = opts.includeDefaultCompanions ?? true;
  const ids = [
    ...pack.requiredCompanionIds,
    ...(includeDefaults ? pack.defaultCompanionIds : []),
  ];
  const seen = new Set<string>();
  const resolved: PsionicCompanionFile[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const entry = getCompanionById(id, PSIONIC_COMPANION_CATALOG);
    if (entry) resolved.push(entry);
  }
  return resolved;
}

export function buildPlannedPack(
  pack: LocalModelPack,
  baseVariant: PsionicModelVariant,
  opts: { readonly includeDefaultCompanions?: boolean | undefined } = {},
): PlannedLocalModelPack {
  const companions = resolvePackCompanions(pack, opts);
  const companionBytes = companions.reduce((sum, c) => sum + c.expectedBytes, 0);
  const totalBytes = baseVariant.expectedBytes + companionBytes;
  return {
    pack,
    baseVariant,
    companions,
    totalBytes,
    requiredDiskBytes: totalBytes + FIRST_RUN_DISK_HEADROOM_BYTES,
  };
}

export function formatGiB(bytes: number): string {
  if (bytes >= 1024 ** 3) {
    return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  }
  return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
}

/**
 * Computes the honest first-run local model recommendation for this host's hardware & disk:
 * - `pq4a-ready`: recommends PQ4A locally first (Q4_K_M or UD-IQ2_XS + LoRA + DFlash2)
 * - `compact-only`: recommends Inkling 2 Mini locally or OpenAgents Cloud PQ4A
 * - `cloud-only`: explains exact hardware/disk constraint and routes cleanly to OpenAgents Cloud
 */
export function planFirstRunLocalPack(
  hw: PsionicHardwareSelectionReport,
): FirstRunLocalRecommendation {
  const pq4aBase = PQ4A_MODEL_PACK.selectBaseVariant(hw);
  const inklingBase = INKLING_2_MINI_MODEL_PACK.selectBaseVariant(hw);

  if (pq4aBase) {
    const withDflash = buildPlannedPack(PQ4A_MODEL_PACK, pq4aBase, {
      includeDefaultCompanions: true,
    });
    const withoutDflash = buildPlannedPack(PQ4A_MODEL_PACK, pq4aBase, {
      includeDefaultCompanions: false,
    });
    const fitsWithDflash =
      hw.freeDiskBytes <= 0 || hw.freeDiskBytes >= withDflash.requiredDiskBytes;
    const primary = fitsWithDflash ? withDflash : withoutDflash;

    const alternatives: PlannedLocalModelPack[] = [];
    if (pq4aBase.id !== QWEN4_35B_A3B_IQ2XS.id) {
      const smaller = selectRecommendedLocalVariant(hw, [QWEN4_35B_A3B_IQ2XS]);
      if (smaller) {
        alternatives.push(buildPlannedPack(PQ4A_MODEL_PACK, smaller));
      }
    }
    if (pq4aBase.id !== QWEN4_35B_A3B_Q8_0.id) {
      const larger = selectRecommendedLocalVariant(hw, [QWEN4_35B_A3B_Q8_0]);
      if (larger) {
        alternatives.push(buildPlannedPack(PQ4A_MODEL_PACK, larger));
      }
    }
    if (inklingBase) {
      alternatives.push(buildPlannedPack(INKLING_2_MINI_MODEL_PACK, inklingBase));
    }
    const decisionPack =
      planZealotSystemOnePack(hw, primary.totalBytes) ??
      planDecisionModelPack(hw, primary.totalBytes);
    return {
      tier: "pq4a-ready",
      primary,
      ...(decisionPack ? { decisionPack } : {}),
      alternatives,
      summary: `${primary.baseVariant.quantization} (${formatGiB(primary.totalBytes)})`,
    };
  }

  if (inklingBase) {
    const primary = buildPlannedPack(INKLING_2_MINI_MODEL_PACK, inklingBase);
    const decisionPack = planDecisionModelPack(hw, primary.totalBytes);
    const reasonPq4aSkipped = describePq4aConstraint(hw);
    return {
      tier: "compact-only",
      primary,
      ...(decisionPack ? { decisionPack } : {}),
      alternatives: [],
      reasonPq4aSkipped,
      summary: `${inklingBase.quantization} (${formatGiB(primary.totalBytes)})`,
    };
  }

  const reason = describeCloudOnlyReason(hw);
  return {
    tier: "cloud-only",
    reason,
    summary: reason,
  };
}

function describePq4aConstraint(hw: PsionicHardwareSelectionReport): string {
  if (hw.platform === "darwin" && hw.arch === "arm64") {
    if (hw.systemRamGB < 24) {
      return `PQ4A needs >= 24 GB unified memory (detected ${hw.systemRamGB} GB).`;
    }
    if (hw.freeDiskBytes > 0 && hw.freeDiskBytes < QWEN4_35B_A3B_IQ2XS.expectedBytes) {
      return `PQ4A needs >= 25 GB free disk (detected ${formatGiB(hw.freeDiskBytes)} free).`;
    }
  }
  if (hw.backend === "cuda") {
    if (hw.gpuVramTotalGB < 16) {
      return `PQ4A needs >= 16 GB NVIDIA VRAM (detected ${hw.gpuVramTotalGB} GB).`;
    }
    if (hw.freeDiskBytes > 0 && hw.freeDiskBytes < QWEN4_35B_A3B_IQ2XS.expectedBytes) {
      return `PQ4A needs >= 25 GB free disk (detected ${formatGiB(hw.freeDiskBytes)} free).`;
    }
  }
  return "Host memory or free disk space is below PQ4A's local minimum.";
}

function describeCloudOnlyReason(hw: PsionicHardwareSelectionReport): string {
  if (hw.platform === "darwin" && hw.arch !== "arm64") {
    return "Local Psionic Metal requires Apple Silicon (arm64); Intel Macs use OpenAgents Cloud.";
  }
  if (hw.platform !== "darwin" && hw.backend !== "cuda") {
    return "No supported NVIDIA CUDA GPU detected for local Psionic inference.";
  }
  if (hw.cudaDriverFloorOk === false) {
    return "NVIDIA CUDA driver is below the Psionic minimum version; update driver or use Cloud.";
  }
  if (hw.freeDiskBytes > 0 && hw.freeDiskBytes < 10 * 1024 ** 3) {
    return `Insufficient free disk space for local models (${formatGiB(hw.freeDiskBytes)} free).`;
  }
  return `Detected ${hw.systemRamGB} GB RAM / ${hw.gpuVramTotalGB} GB VRAM is below the 12 GB Mac / 8 GB CUDA local floor.`;
}
