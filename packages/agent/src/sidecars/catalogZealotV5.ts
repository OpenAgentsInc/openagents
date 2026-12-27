import type { PsionicDecisionModelSpec } from "./catalog.ts";

const ZEALOT_BPE_32K_SHA256 =
  "ada48017a9beaa5f03a521d2d35fb98757dd5f2d67aa332298a3398312244e99";

export const ZEALOT_LARGE_350M_V5_SPEC: PsionicDecisionModelSpec = {
  id: "zealot-large-350m-v5",
  name: "Psionic Zealot-Large 350M v5 (ZQ8L0001 FeQ8 MatFormer 1408/2816)",
  modelId: "OpenAgents/zealot-large-q8-v1",
  revision: "v5-2048ctx-feq8",
  precision: "FeQ8",
  architecture:
    "Psionic FastEncoder 350M 24-layer D=1024 H=16 KV=4 MatFormer {1408, 2816} FeQ8 (2048ctx, 27-row System One heads, maxTensorRelL2Err=0.018308)",
  license: "Apache-2.0",
  totalBytes: 305_862_419,
  minRamGB: 1,
  minVramGB: 0,
  defaultPort: 8094,
  shards: [
    {
      name: "zealot-large-350m-gate-q8-v5.zq8",
      bytes: 305_810_604,
      sha256: "c157380180bf8056fd4ea211eb49e3165a6cf8edbf78daeb715cc330be244900",
    },
    {
      name: "zealot-large-350m-gate-q8-v5.manifest.json",
      bytes: 51_815,
      sha256: "15c86bc7de5752d8c18bfa11417097c230b69c3e8db4fc18d642c378ba4ce026",
    },
  ],
  tokenizerSha256: ZEALOT_BPE_32K_SHA256,
  sourceURL:
    "gs://openagentsgemini-psionic-ergo-us/zealot-v1/zealot-large-350m-v5-2048ctx/feq8/",
};

/**
 * QUARANTINED / EXPERIMENTAL — Do NOT promote as default on `:8095/v1/dragoon/compact`.
 * Live E2E verification (`#15072`) observed false `STATUS: PASS (exit=0)` on failing vitest logs,
 * `hallucinatedDropped > 0`, and identifier corruption on `rg` outputs. Keep `v5.1-Clean` active.
 */
export const DRAGOON_COMPACT_300M_V6_2048CTX_SPEC: PsionicDecisionModelSpec = {
  id: "dragoon-compact-300m-v6-2048ctx-experimental",
  name: "Psionic Dragoon-Compact 300M v6-2048ctx [QUARANTINED / EXPERIMENTAL]",
  modelId: "OpenAgents/dragoon-compact-300m-v6-2048ctx",
  revision: "v6-2048ctx-q8-dq8-quarantined",
  precision: "DQ8V0001",
  architecture:
    "QUARANTINED experimental Dragoon 300M 2048ctx MatFormer {1408, 2816} Q8_0 (do not promote over v5.1-Clean until anti-hallucination & status-polarity gates pass live)",
  license: "Apache-2.0",
  totalBytes: 305_302_668,
  minRamGB: 1,
  minVramGB: 0,
  defaultPort: 8095,
  shards: [
    {
      name: "oa.dragoon.compact-300m.v6-2048ctx.q8.dq8",
      bytes: 305_302_668,
      sha256: "0fef5fe17621a010949393f617918ea2530d006c11f47e1ee0e78a92b64f85a4",
    },
  ],
  tokenizerSha256: ZEALOT_BPE_32K_SHA256,
  sourceURL:
    "gs://openagentsgemini-psionic-ergo-us/zealot-v1/dragoon-compact-300m-v6-2048ctx/",
};

export const DRAGOON_APPLY_300M_V4_2048CTX_SPEC: PsionicDecisionModelSpec = {
  id: "dragoon-apply-300m-v4-2048ctx",
  name: "Psionic Dragoon-Apply 300M v4-2048ctx (DQ8V0001 MatFormer 1408/2816)",
  modelId: "OpenAgents/dragoon-apply-300m-v4-2048ctx",
  revision: "v4-2048ctx-q8-dq8",
  precision: "DQ8V0001",
  architecture:
    "Psionic Dragoon 300M 2048ctx MatFormer {1408, 2816} Q8_0 (2,153 real surgical edits, valTokAcc=0.8652 full / 0.8644 half)",
  license: "Apache-2.0",
  totalBytes: 305_293_508,
  minRamGB: 1,
  minVramGB: 0,
  defaultPort: 8095,
  shards: [
    {
      name: "oa.dragoon.apply-300m.v4-2048ctx.q8.dq8",
      bytes: 305_293_508,
      sha256: "b86445973258badcfa88fccf8d7374ec4867a257b1d6926efd021321739f43fc",
    },
  ],
  tokenizerSha256: ZEALOT_BPE_32K_SHA256,
  sourceURL:
    "gs://openagentsgemini-psionic-ergo-us/zealot-v1/dragoon-apply-300m-v4-2048ctx/",
};

export const DRAGOON_REPAIR_300M_V3_2048CTX_SPEC: PsionicDecisionModelSpec = {
  id: "dragoon-repair-300m-v3-2048ctx",
  name: "Psionic Dragoon-Repair 300M v3-2048ctx (DQ8V0001 MatFormer 1408/2816)",
  modelId: "OpenAgents/dragoon-repair-300m-v3-2048ctx",
  revision: "v3-2048ctx-q8-dq8",
  precision: "DQ8V0001",
  architecture:
    "Psionic Dragoon 300M 2048ctx MatFormer {1408, 2816} Q8_0 (1,683 train / 188 val real-exec repair rows, valTokAcc=0.8918 full / 0.8910 half)",
  license: "Apache-2.0",
  totalBytes: 305_293_396,
  minRamGB: 1,
  minVramGB: 0,
  defaultPort: 8095,
  shards: [
    {
      name: "oa.dragoon.repair-300m.v3-2048ctx.q8.dq8",
      bytes: 305_293_396,
      sha256: "3c8c7ba1258736b9d059a3390302d3663b1ffd2bf29fa29c8fd98856e67140f0",
    },
  ],
  tokenizerSha256: ZEALOT_BPE_32K_SHA256,
  sourceURL:
    "gs://openagentsgemini-psionic-ergo-us/zealot-v1/dragoon-repair-300m-v3-2048ctx/",
};

export const DRAGOON_THINK_300M_V3_2048CTX_SPEC: PsionicDecisionModelSpec = {
  id: "dragoon-think-300m-v3-2048ctx",
  name: "Psionic Dragoon-Think 300M v3-2048ctx (DQ8V0001 MatFormer 1408/2816)",
  modelId: "OpenAgents/dragoon-think-300m-v3-2048ctx",
  revision: "v3-2048ctx-q8-dq8",
  precision: "DQ8V0001",
  architecture:
    "Psionic Dragoon 300M 2048ctx MatFormer {1408, 2816} Q8_0 (5,051 repo + 1,567 code plan rows, valPpl=6.89 repo / 4.22 code, valTokAcc=0.7116 / 0.7698)",
  license: "Apache-2.0",
  totalBytes: 305_294_776,
  minRamGB: 1,
  minVramGB: 0,
  defaultPort: 8095,
  shards: [
    {
      name: "oa.dragoon.think-300m.v3-2048ctx.q8.dq8",
      bytes: 305_294_776,
      sha256: "d883bacf2b3b58888a69db291702edad022fdbea59399365c1cef94e4c1efe30",
    },
  ],
  tokenizerSha256: ZEALOT_BPE_32K_SHA256,
  sourceURL:
    "gs://openagentsgemini-psionic-ergo-us/zealot-v1/dragoon-think-300m-v3-2048ctx/",
};

export const DRAGOON_TASSADAR_300M_V51_PERFECT_SPEC: PsionicDecisionModelSpec = {
  id: "dragoon-tassadar-300m-v5.1-perfect",
  name: "Psionic Dragoon-Tassadar 300M v5.1-Perfect (DQ8V0001 MatFormer 1408/2816)",
  modelId: "OpenAgents/dragoon-tassadar-300m-v5.1-perfect",
  revision: "v5.1-perfect-q8-dq8",
  precision: "DQ8V0001",
  architecture:
    "Psionic Dragoon 300M MatFormer {1408, 2816} Q8_0 (7,500 train / 300 val, valPpl=1.00 / valTokAcc=1.00 on both widths)",
  license: "Apache-2.0",
  totalBytes: 305_292_872,
  minRamGB: 1,
  minVramGB: 0,
  defaultPort: 8095,
  shards: [
    {
      name: "oa.dragoon.tassadar-300m.v5.1-perfect.q8.dq8",
      bytes: 305_292_872,
      sha256: "443a8ad9d65b0311e9872e790c57dff17c9548465fb2399467dfca528aac9a36",
    },
  ],
  tokenizerSha256: ZEALOT_BPE_32K_SHA256,
  sourceURL:
    "gs://openagentsgemini-psionic-ergo-us/zealot-v1/dragoon-tassadar-300m-v5.1-perfect/",
};

export const ZEALOT_V5_AND_DRAGOON_2048CTX_SPECS: readonly PsionicDecisionModelSpec[] = [
  ZEALOT_LARGE_350M_V5_SPEC,
  DRAGOON_COMPACT_300M_V6_2048CTX_SPEC,
  DRAGOON_APPLY_300M_V4_2048CTX_SPEC,
  DRAGOON_REPAIR_300M_V3_2048CTX_SPEC,
  DRAGOON_THINK_300M_V3_2048CTX_SPEC,
  DRAGOON_TASSADAR_300M_V51_PERFECT_SPEC,
];
