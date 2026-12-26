/**
 * Canonical `16 GB` tier `Q4C1` ragged-width sparse MoE specialist catalog (`~2.37 GB` per 12.5% 6B cartridge)
 * and execution-tier selector (`full_35b_pq4a` vs `q4c1_6b_specialist` vs `cloud_only`, `#15091`).
 */
import type {
  PsionicHardwareSelectionReport,
  PsionicModelVariant,
} from "./catalog.ts";

export type Q4c1WorkspaceProfile = "rust" | "ts_python" | "sql_ops" | "general_coding";

export interface Q4c1CartridgeCatalogSpec {
  readonly id: string;
  readonly name: string;
  readonly profile: Q4c1WorkspaceProfile;
  readonly parentVariantId: string;
  readonly expectedShardBytes: number;
  readonly maxPadRatio: number;
  readonly minRamGB: number;
  readonly minVramGB: number;
  readonly gpuResidentBytes: number;
  readonly pleMmapBytes: number;
  readonly defaultEmptyShelfMaxPrefillMean: number;
  readonly defaultEmptyShelfMaxPrefillP95: number;
  readonly defaultEmptyShelfMaxEarlyThinkMean: number;
  readonly defaultEmptyShelfMaxLayer: number;
}

const QWEN4_Q4C1_PARENT_VARIANT_ID = "qwen4-35b-a3b-iq2xs";

export const QWEN4_Q4C1_6B_RUST_SPEC: Q4c1CartridgeCatalogSpec = {
  id: "qwen4-6b-rust-v1",
  name: "Qwen4 6B Rust & Systems Specialist (Q4C1 12.5%)",
  profile: "rust",
  parentVariantId: QWEN4_Q4C1_PARENT_VARIANT_ID,
  expectedShardBytes: 2_371_174_464,
  maxPadRatio: 1.08,
  minRamGB: 16,
  minVramGB: 8,
  gpuResidentBytes: 6_442_450_944,
  pleMmapBytes: 11_520_258_048,
  defaultEmptyShelfMaxPrefillMean: 0.28,
  defaultEmptyShelfMaxPrefillP95: 0.55,
  defaultEmptyShelfMaxEarlyThinkMean: 0.30,
  defaultEmptyShelfMaxLayer: 0.85,
};

export const QWEN4_Q4C1_6B_TS_PYTHON_SPEC: Q4c1CartridgeCatalogSpec = {
  id: "qwen4-6b-ts-python-v1",
  name: "Qwen4 6B TypeScript & Python Specialist (Q4C1 12.5%)",
  profile: "ts_python",
  parentVariantId: QWEN4_Q4C1_PARENT_VARIANT_ID,
  expectedShardBytes: 2_371_174_464,
  maxPadRatio: 1.08,
  minRamGB: 16,
  minVramGB: 8,
  gpuResidentBytes: 6_442_450_944,
  pleMmapBytes: 11_520_258_048,
  defaultEmptyShelfMaxPrefillMean: 0.28,
  defaultEmptyShelfMaxPrefillP95: 0.55,
  defaultEmptyShelfMaxEarlyThinkMean: 0.30,
  defaultEmptyShelfMaxLayer: 0.85,
};

export const QWEN4_Q4C1_6B_SQL_OPS_SPEC: Q4c1CartridgeCatalogSpec = {
  id: "qwen4-6b-sql-ops-v1",
  name: "Qwen4 6B SQL & Infra Ops Specialist (Q4C1 12.5%)",
  profile: "sql_ops",
  parentVariantId: QWEN4_Q4C1_PARENT_VARIANT_ID,
  expectedShardBytes: 2_371_174_464,
  maxPadRatio: 1.08,
  minRamGB: 16,
  minVramGB: 8,
  gpuResidentBytes: 6_442_450_944,
  pleMmapBytes: 11_520_258_048,
  defaultEmptyShelfMaxPrefillMean: 0.28,
  defaultEmptyShelfMaxPrefillP95: 0.55,
  defaultEmptyShelfMaxEarlyThinkMean: 0.30,
  defaultEmptyShelfMaxLayer: 0.85,
};

export const QWEN4_Q4C1_CARTRIDGE_CATALOG: readonly Q4c1CartridgeCatalogSpec[] = [
  QWEN4_Q4C1_6B_TS_PYTHON_SPEC,
  QWEN4_Q4C1_6B_RUST_SPEC,
  QWEN4_Q4C1_6B_SQL_OPS_SPEC,
];

export interface Qwen4ExecutionTierSelection {
  readonly tier: "full_35b_pq4a" | "q4c1_6b_specialist" | "cloud_only";
  readonly baseVariant: PsionicModelVariant | null;
  readonly cartridgeSpec: Q4c1CartridgeCatalogSpec | null;
  readonly emptyShelfEscalationEnabled: boolean;
}

export function selectQwen4ExecutionTierWithCatalog(
  hwReport: PsionicHardwareSelectionReport,
  qwen4Catalog: readonly PsionicModelVariant[],
  parentVariant: PsionicModelVariant,
  selectFullVariant: (
    hw: PsionicHardwareSelectionReport,
    catalog: readonly PsionicModelVariant[],
    opts?: { readonly ignoreDiskSpace?: boolean | undefined },
  ) => PsionicModelVariant | null,
  options: {
    readonly workspaceProfile?: Q4c1WorkspaceProfile | undefined;
    readonly cartridgesAvailable?: boolean | undefined;
    readonly ignoreDiskSpace?: boolean | undefined;
  } = {},
): Qwen4ExecutionTierSelection {
  const isFull35bHost =
    hwReport.platform === "darwin"
      ? hwReport.systemRamGB >= 32
      : hwReport.gpuVramTotalGB >= 16;

  if (isFull35bHost) {
    const fullVariant = selectFullVariant(hwReport, qwen4Catalog, {
      ...(options.ignoreDiskSpace !== undefined
        ? { ignoreDiskSpace: options.ignoreDiskSpace }
        : {}),
    });
    if (fullVariant) {
      return {
        tier: "full_35b_pq4a",
        baseVariant: fullVariant,
        cartridgeSpec: null,
        emptyShelfEscalationEnabled: false,
      };
    }
  }

  const canFitQ4c1 =
    hwReport.platform === "darwin"
      ? hwReport.systemRamGB >= 16
      : hwReport.gpuVramTotalGB >= 8 && (hwReport.systemRamGB === 0 || hwReport.systemRamGB >= 16);

  if (canFitQ4c1 && options.cartridgesAvailable !== false) {
    const profile = options.workspaceProfile ?? "ts_python";
    const cartridgeSpec =
      QWEN4_Q4C1_CARTRIDGE_CATALOG.find((c) => c.profile === profile) ??
      QWEN4_Q4C1_6B_TS_PYTHON_SPEC;
    return {
      tier: "q4c1_6b_specialist",
      baseVariant: parentVariant,
      cartridgeSpec,
      emptyShelfEscalationEnabled: true,
    };
  }

  return {
    tier: "cloud_only",
    baseVariant: null,
    cartridgeSpec: null,
    emptyShelfEscalationEnabled: false,
  };
}
