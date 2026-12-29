import type { PsionicDecisionModelSpec } from "./catalog.ts";

export const DRAGOON_TASSADAR_300M_V4_SPEC: PsionicDecisionModelSpec = {
  id: "dragoon-tassadar-300m-v4",
  name: "Psionic Dragoon-Tassadar 300M v4 (DQ8V0001 MatFormer 1408/2816)",
  modelId: "OpenAgents/dragoon-tassadar-300m-v4",
  revision: "v4-q8-dq8",
  precision: "DQ8V0001",
  architecture:
    "Psionic Dragoon 300M MatFormer {1408, 2816} Q8_0 (220 MB CPU-only at half_1408, 100/100 bit-exact unseen Tassadar-Hard-100 v2, 398/400 combined)",
  license: "Apache-2.0",
  totalBytes: 305_292_824,
  minRamGB: 1,
  minVramGB: 0,
  defaultPort: 8095,
  shards: [
    {
      name: "oa.dragoon.tassadar-300m.v4.q8.dq8",
      bytes: 305_292_824,
      sha256: "438e39a1e090168b9fff0ba878f43b3cc3065f427cd9ab8df60496976ca3f1e9",
    },
  ],
  tokenizerSha256: "ada48017a9beaa5f03a521d2d35fb98757dd5f2d67aa332298a3398312244e99",
  sourceURL: "gs://openagentsgemini-psionic-ergo-us/zealot-v1/dragoon-tassadar-300m-v4/",
};

export const DRAGOON_COMPACT_300M_V4_SPEC: PsionicDecisionModelSpec = {
  id: "dragoon-compact-300m-v4",
  name: "Psionic Dragoon-Compact 300M v4 (DQ8V0001 MatFormer 1408/2816)",
  modelId: "OpenAgents/dragoon-compact-300m-v4",
  revision: "v4-q8-dq8",
  precision: "DQ8V0001",
  architecture:
    "Psionic Dragoon 300M MatFormer {1408, 2816} Q8_0 (3,023 real dev logs, anti-hallucination verbatim error compaction)",
  license: "Apache-2.0",
  totalBytes: 305_292_820,
  minRamGB: 1,
  minVramGB: 0,
  defaultPort: 8095,
  shards: [
    {
      name: "oa.dragoon.compact-300m.v4.q8.dq8",
      bytes: 305_292_820,
      sha256: "9b6a93d9e6e47074939ece40d6a85bdfc02b67f29be892b2615e4ef71ae81caf",
    },
  ],
  tokenizerSha256: "ada48017a9beaa5f03a521d2d35fb98757dd5f2d67aa332298a3398312244e99",
  sourceURL: "gs://openagentsgemini-psionic-ergo-us/zealot-v1/dragoon-compact-300m-v4/",
};

export const DRAGOON_TASSADAR_300M_V5_FENIX_SPEC: PsionicDecisionModelSpec = {
  id: "dragoon-tassadar-300m-v5-fenix",
  name: "Psionic Dragoon-Tassadar 300M v5-Fenix (DQ8V0001 MatFormer 1408/2816)",
  modelId: "OpenAgents/dragoon-tassadar-300m-v5-fenix",
  revision: "v5-fenix-q8-dq8",
  precision: "DQ8V0001",
  architecture:
    "Psionic Dragoon 300M MatFormer {1408, 2816} Q8_0 (438/440=99.55% live, 100/100 Tassadar-Hard-100 v2 on both widths, 119/120 unseen Fenix /bind across all 6 primitives)",
  license: "Apache-2.0",
  totalBytes: 305_292_804,
  minRamGB: 1,
  minVramGB: 0,
  defaultPort: 8095,
  shards: [
    {
      name: "oa.dragoon.tassadar-300m.v5-fenix.q8.dq8",
      bytes: 305_292_804,
      sha256: "ecf8d65c9b28370034193933023965318a9dfdfd3c1eb695505001583be687cd",
    },
  ],
  tokenizerSha256: "ada48017a9beaa5f03a521d2d35fb98757dd5f2d67aa332298a3398312244e99",
  sourceURL: "gs://openagentsgemini-psionic-ergo-us/zealot-v1/dragoon-tassadar-300m-v5-fenix/",
};

/**
 * QUARANTINED / EXPERIMENTAL — Do NOT mount on production `:8095/v1/dragoon/compact`.
 * Live E2E verification (`#15100`) showed memorized AGY narrative headers bleeding into raw tool-log
 * compaction due to shared prompt framing; keep `DRAGOON_COMPACT_300M_V4_SPEC` active until
 * `v5.1-Clean` (separated `COMPACT |` vs `FACT_EXTRACT |` prefixes) lands.
 */
export const DRAGOON_COMPACT_300M_V5_FACTS_SPEC: PsionicDecisionModelSpec = {
  id: "dragoon-compact-300m-v5-facts-experimental",
  name: "Psionic Dragoon-Compact 300M v5-Facts [QUARANTINED / EXPERIMENTAL]",
  modelId: "OpenAgents/dragoon-compact-300m-v5-facts",
  revision: "v5-facts-q8-dq8-quarantined",
  precision: "DQ8V0001",
  architecture:
    "QUARANTINED experimental Dragoon 300M MatFormer {1408, 2816} Q8_0 (do not serve on :8095/v1/dragoon/compact; superseded by v5.1-Clean with separated task prefixes)",
  license: "Apache-2.0",
  totalBytes: 305_294_820,
  minRamGB: 1,
  minVramGB: 0,
  defaultPort: 8095,
  shards: [
    {
      name: "oa.dragoon.compact-300m.v5-facts.q8.dq8",
      bytes: 305_294_820,
      sha256: "c9c4b838384cd3cc6a70396a353da0ffa400a4135849df6e59041cd7c181b7c7",
    },
  ],
  tokenizerSha256: "ada48017a9beaa5f03a521d2d35fb98757dd5f2d67aa332298a3398312244e99",
  sourceURL: "gs://openagentsgemini-psionic-ergo-us/zealot-v1/dragoon-compact-300m-v5-facts/",
};

export const DRAGOON_COMPACT_300M_V51_CLEAN_SPEC: PsionicDecisionModelSpec = {
  id: "dragoon-compact-300m-v5.1-clean",
  name: "Psionic Dragoon-Compact 300M v5.1-Clean (DQ8V0001 MatFormer 1408/2816)",
  modelId: "OpenAgents/dragoon-compact-300m-v5.1-clean",
  revision: "v5.1-clean-q8-dq8",
  precision: "DQ8V0001",
  architecture:
    "Psionic Dragoon 300M MatFormer {1408, 2816} Q8_0 (2,732 v4 + 7,503 extractive repo rows, half_1408 valPpl 2.275/1.845, valTokAcc 89.4%/90.5%, live smoke 0 bold narrative & 0 hallucinated filenames)",
  license: "Apache-2.0",
  totalBytes: 305_303_048,
  minRamGB: 1,
  minVramGB: 0,
  defaultPort: 8095,
  shards: [
    {
      name: "oa.dragoon.compact-300m.v5.1-clean.q8.dq8",
      bytes: 305_303_048,
      sha256: "527c7b37ca9a4d614f3fe0bd600b69584ed5fe1f005dd05174935bdf0d5a3a5a",
    },
  ],
  tokenizerSha256: "ada48017a9beaa5f03a521d2d35fb98757dd5f2d67aa332298a3398312244e99",
  sourceURL: "gs://openagentsgemini-psionic-ergo-us/zealot-v1/dragoon-compact-300m-v5.1-clean/",
};

export const DRAGOON_APPLY_300M_V3_REPO_SPEC: PsionicDecisionModelSpec = {
  id: "dragoon-apply-300m-v3-repo",
  name: "Psionic Dragoon-Apply 300M v3-Repo (DQ8V0001 MatFormer 1408/2816)",
  modelId: "OpenAgents/dragoon-apply-300m-v3-repo",
  revision: "v3-repo-q8-dq8",
  precision: "DQ8V0001",
  architecture:
    "Psionic Dragoon 300M MatFormer {1408, 2816} Q8_0 (2,153 real TS/Swift/Coax/C11 surgical_edit diffs, half_1408 valTokAcc=87.94% / valPpl=2.951)",
  license: "Apache-2.0",
  totalBytes: 305_293_444,
  minRamGB: 1,
  minVramGB: 0,
  defaultPort: 8095,
  shards: [
    {
      name: "oa.dragoon.apply-300m.v3-repo.q8.dq8",
      bytes: 305_293_444,
      sha256: "f949b923d381c2a4a46635c9b5f2ff855a69776056e99fc8d5f1631d5637de19",
    },
  ],
  tokenizerSha256: "ada48017a9beaa5f03a521d2d35fb98757dd5f2d67aa332298a3398312244e99",
  sourceURL: "gs://openagentsgemini-psionic-ergo-us/zealot-v1/dragoon-apply-300m-v3-repo/",
};

export const ZEALOT_PRM_350M_V41_TRUE2048_SPEC: PsionicDecisionModelSpec = {
  id: "zealot-prm-350m-v41-true2048",
  name: "Psionic Zealot-PRM 350M v4.1-True2048-LUPI (FeQ8)",
  modelId: "OpenAgents/zealot-prm-350m-v41-true2048",
  revision: "v4.1-true2048-q8",
  precision: "FeQ8",
  architecture:
    "Psionic Zealot-Large 350M Process Reward Model (SEQ_LEN=2048, AUC=0.8233, Bo8=98/160)",
  license: "Apache-2.0",
  totalBytes: 306_843_716,
  minRamGB: 1,
  minVramGB: 0,
  defaultPort: 8094,
  shards: [
    {
      name: "zealot-prm-350m-v41-true2048-q8.zq8",
      bytes: 306_843_716,
      sha256: "8645e3250792da14aaafbbed018f89cbb3dc29ccbccb748058a21e77d34303cc",
    },
  ],
  tokenizerSha256: "ada48017a9beaa5f03a521d2d35fb98757dd5f2d67aa332298a3398312244e99",
  sourceURL: "gs://openagentsgemini-psionic-ergo-us/zealot-v1/zealot-prm-v41-true2048/",
};

export const ZEALOT_PRM_350M_V42_TRUE2048_SPEC: PsionicDecisionModelSpec = {
  id: "zealot-prm-350m-v42-true2048",
  name: "Psionic Zealot-PRM 350M v4.2-True2048-LUPI (FeQ8)",
  modelId: "OpenAgents/zealot-prm-350m-v42-true2048",
  revision: "v4.2-true2048-q8",
  precision: "FeQ8",
  architecture:
    "Psionic Zealot-Large 350M Process Reward Model (25,384 real executions R1..R11 + live LUPI dropout, SEQ_LEN=2048, unseen 588-problem AUC=0.8941, Ensemble Bo8=102/160)",
  license: "Apache-2.0",
  totalBytes: 306_843_716,
  minRamGB: 1,
  minVramGB: 0,
  defaultPort: 8094,
  shards: [
    {
      name: "zealot-prm-350m-v42-true2048-q8.zq8",
      bytes: 306_843_716,
      sha256: "1da5ccb13938f7bcc2762a55b5e470290deeb1580689386e683f33ce90360393",
    },
  ],
  tokenizerSha256: "ada48017a9beaa5f03a521d2d35fb98757dd5f2d67aa332298a3398312244e99",
  sourceURL: "gs://openagentsgemini-psionic-ergo-us/zealot-v1/zealot-prm-v42-true2048/",
};

export const DRAGOON_COMPACT_300M_V64_SERVEALIGNED_2048CTX_SPEC: PsionicDecisionModelSpec = {
  id: "dragoon-compact-300m-v6.4-servealigned-2048ctx",
  name: "Psionic Dragoon-Compact 300M v6.4-ServeAligned-2048ctx (DQ8V0001 MatFormer 1408/2816)",
  modelId: "OpenAgents/dragoon-compact-300m-v6.4-servealigned-2048ctx",
  revision: "v6.4-servealigned-2048ctx-q8-dq8",
  precision: "DQ8V0001",
  architecture:
    "Psionic Dragoon 300M 2048ctx MatFormer {1408, 2816} Q8_0 (serve-aligned compaction, 725 tok/s Metal 4 W8A8 MPP)",
  license: "Apache-2.0",
  totalBytes: 305_299_700,
  minRamGB: 1,
  minVramGB: 0,
  defaultPort: 8095,
  shards: [
    {
      name: "oa.dragoon.compact-300m.v6.4-servealigned-2048ctx.q8.dq8",
      bytes: 305_299_700,
      sha256: "2926d056f10566347ad9b4a80c20b4f7536bc33f7ba7b59536cc75c7385713f6",
    },
  ],
  tokenizerSha256: "ada48017a9beaa5f03a521d2d35fb98757dd5f2d67aa332298a3398312244e99",
  sourceURL:
    "gs://openagentsgemini-psionic-ergo-us/zealot-v1/dragoon-compact-300m-v6.4-servealigned-2048ctx/",
};

export const DRAGOON_APPLY_300M_V47_CLEANSHORT_2048CTX_SPEC: PsionicDecisionModelSpec = {
  id: "dragoon-apply-300m-v4.7-cleanshort-2048ctx",
  name: "Psionic Dragoon-Apply 300M v4.7-CleanShort-2048ctx (DQ8V0001 MatFormer 1408/2816)",
  modelId: "OpenAgents/dragoon-apply-300m-v4.7-cleanshort-2048ctx",
  revision: "v4.7-cleanshort-2048ctx-q8-dq8",
  precision: "DQ8V0001",
  architecture:
    "Psionic Dragoon 300M 2048ctx MatFormer {1408, 2816} Q8_0 (clean-short surgical diff apply, 727 tok/s Metal 4 W8A8 MPP)",
  license: "Apache-2.0",
  totalBytes: 305_292_940,
  minRamGB: 1,
  minVramGB: 0,
  defaultPort: 8095,
  shards: [
    {
      name: "oa.dragoon.apply-300m.v4.7-cleanshort-2048ctx.q8.dq8",
      bytes: 305_292_940,
      sha256: "71d05225f75226aad987064f431cb92e5338bf7eb2e8f05399dd5a46d12e1c92",
    },
  ],
  tokenizerSha256: "ada48017a9beaa5f03a521d2d35fb98757dd5f2d67aa332298a3398312244e99",
  sourceURL:
    "gs://openagentsgemini-psionic-ergo-us/zealot-v1/dragoon-apply-300m-v4.7-cleanshort-2048ctx/",
};

export const DRAGOON_TASSADAR_300M_V68_FULL40_SPEC: PsionicDecisionModelSpec = {
  id: "dragoon-tassadar-300m-v6.8-full40",
  name: "Psionic Dragoon-Tassadar 300M v6.8-Full40 (DQ8V0001 MatFormer 1408/2816)",
  modelId: "OpenAgents/dragoon-tassadar-300m-v6.8-full40",
  revision: "v6.8-full40-q8-dq8",
  precision: "DQ8V0001",
  architecture:
    "Psionic Dragoon 300M MatFormer {1408, 2816} Q8_0 (1,639/1,640 = 99.94% combined & 820/820 = 100.0% half_1408 across 40 unseen C11-VM domains, 746 tok/s Metal 4 W8A8 MPP)",
  license: "Apache-2.0",
  totalBytes: 305_292_880,
  minRamGB: 1,
  minVramGB: 0,
  defaultPort: 8095,
  shards: [
    {
      name: "oa.dragoon.tassadar-300m.v6.8-full40.q8.dq8",
      bytes: 305_292_880,
      sha256: "48f31875e1017f2a3c3ab906c9496aed5e2fbc910ecb9aabd1648bcce39355fe",
    },
  ],
  tokenizerSha256: "ada48017a9beaa5f03a521d2d35fb98757dd5f2d67aa332298a3398312244e99",
  sourceURL:
    "gs://openagentsgemini-psionic-ergo-us/zealot-v1/dragoon-tassadar-300m-v6.8-full40/",
};

export {
  DRAGOON_APPLY_300M_V43_2048CTX_SPEC,
  DRAGOON_COMPACT_300M_V62_2048CTX_SPEC,
  DRAGOON_EVAL_300M_V2_2048CTX_SPEC,
} from "./catalogZealotV5.ts";
