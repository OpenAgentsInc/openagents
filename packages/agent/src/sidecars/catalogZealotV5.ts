import type { PsionicDecisionModelSpec, ZealotPinnedCartridgeSpec } from "./catalog.ts";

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

/**
 * QUARANTINED / EXPERIMENTAL — Do NOT auto-mount ahead of `v5.1-Clean` on `:8095/v1/dragoon/compact`.
 * Live E2E verification (`#15072`) achieved `0/8` status-polarity errors and `0/8` fabricated paths,
 * but `p50LatencyMs = 153.14ms` (`> 80ms`) and `zealotVerifyRetention = 0.375` (`< 0.95` gate).
 */
export const DRAGOON_COMPACT_300M_V62_2048CTX_SPEC: PsionicDecisionModelSpec = {
  id: "dragoon-compact-300m-v6.2-2048ctx-experimental",
  name: "Psionic Dragoon-Compact 300M v6.2-2048ctx [QUARANTINED / EXPERIMENTAL]",
  modelId: "OpenAgents/dragoon-compact-300m-v6.2-2048ctx",
  revision: "v6.2-2048ctx-q8-dq8-quarantined",
  precision: "DQ8V0001",
  architecture:
    "QUARANTINED experimental Dragoon 300M 2048ctx MatFormer {1408, 2816} Q8_0 (0/8 status-polarity errors & 0/8 fabricated paths, but p50=153.14ms > 80ms and Zealot-Verify retention=0.375 < 0.95; keep v5.1-Clean active)",
  license: "Apache-2.0",
  totalBytes: 305_300_048,
  minRamGB: 1,
  minVramGB: 0,
  defaultPort: 8095,
  shards: [
    {
      name: "oa.dragoon.compact-300m.v6.2-2048ctx.q8.dq8",
      bytes: 305_300_048,
      sha256: "86590e12e8c13db4d9be03fd7fa520997e85638c1d1b8478ed68cc462e241157",
    },
  ],
  tokenizerSha256: ZEALOT_BPE_32K_SHA256,
  sourceURL:
    "gs://openagentsgemini-psionic-ergo-us/zealot-v1/dragoon-compact-300m-v6.2-2048ctx/",
};

export const DRAGOON_APPLY_300M_V43_2048CTX_SPEC: PsionicDecisionModelSpec = {
  id: "dragoon-apply-300m-v4.3-2048ctx",
  name: "Psionic Dragoon-Apply 300M v4.3-2048ctx (DQ8V0001 MatFormer 1408/2816)",
  modelId: "OpenAgents/dragoon-apply-300m-v4.3-2048ctx",
  revision: "v4.3-2048ctx-q8-dq8",
  precision: "DQ8V0001",
  architecture:
    "Psionic Dragoon 300M 2048ctx MatFormer {1408, 2816} Q8_0 (15,790 surgical edit samples, valTokAcc=0.9687 full / 0.9687 half, valPpl=1.266)",
  license: "Apache-2.0",
  totalBytes: 305_292_896,
  minRamGB: 1,
  minVramGB: 0,
  defaultPort: 8095,
  shards: [
    {
      name: "oa.dragoon.apply-300m.v4.3-2048ctx.q8.dq8",
      bytes: 305_292_896,
      sha256: "f917f1400712b2d9e64cd6273150a58aafe58534e744d50e1e9910b6adb7c54b",
    },
  ],
  tokenizerSha256: ZEALOT_BPE_32K_SHA256,
  sourceURL:
    "gs://openagentsgemini-psionic-ergo-us/zealot-v1/dragoon-apply-300m-v4.3-2048ctx/",
};

export const DRAGOON_EVAL_300M_V2_2048CTX_SPEC: PsionicDecisionModelSpec = {
  id: "dragoon-eval-300m-v2-2048ctx",
  name: "Psionic Dragoon-Eval 300M v2-2048ctx (DQ8V0001 MatFormer 1408/2816)",
  modelId: "OpenAgents/dragoon-eval-300m-v2-2048ctx",
  revision: "v2-2048ctx-q8-dq8",
  precision: "DQ8V0001",
  architecture:
    "Psionic Dragoon 300M 2048ctx MatFormer {1408, 2816} Q8_0 (ATIF-v2.0 + R16 regression test synthesis specialist, non-blocking background /v1/dragoon/eval)",
  license: "Apache-2.0",
  totalBytes: 305_293_532,
  minRamGB: 1,
  minVramGB: 0,
  defaultPort: 8095,
  shards: [
    {
      name: "oa.dragoon.eval-300m.v2-2048ctx.q8.dq8",
      bytes: 305_293_532,
      sha256: "ea7d468737891324c635af5bbd4ba04963d161c92232e3735d79041cdf283856",
    },
  ],
  tokenizerSha256: ZEALOT_BPE_32K_SHA256,
  sourceURL:
    "gs://openagentsgemini-psionic-ergo-us/zealot-v1/dragoon-eval-300m-v2-2048ctx/",
};

export const ZEALOT_V5_AND_DRAGOON_2048CTX_SPECS: readonly PsionicDecisionModelSpec[] = [
  ZEALOT_LARGE_350M_V5_SPEC,
  DRAGOON_COMPACT_300M_V6_2048CTX_SPEC,
  DRAGOON_COMPACT_300M_V62_2048CTX_SPEC,
  DRAGOON_APPLY_300M_V4_2048CTX_SPEC,
  DRAGOON_APPLY_300M_V43_2048CTX_SPEC,
  DRAGOON_EVAL_300M_V2_2048CTX_SPEC,
  DRAGOON_REPAIR_300M_V3_2048CTX_SPEC,
  DRAGOON_THINK_300M_V3_2048CTX_SPEC,
  DRAGOON_TASSADAR_300M_V51_PERFECT_SPEC,
];

/**
 * Promoted Ironwood `v3.5` active-8 Zeratul System One cartridge bank
 * (`route.v3.4c` + `verify.v3.4` + `flag-sec.v3.4` + `flag-bug.v3.3` + `evidence.v3.1` + `3× v3`),
 * ordered strictly by 8-slot mount priority (`MAX_CARTRIDGES = 8` in `psionic-zealot-gate-serve`).
 */
export const ZEALOT_ZERATUL_ACTIVE_V35_CARTRIDGES: readonly ZealotPinnedCartridgeSpec[] = [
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
    id: "oa.zealot.flag-sec.v3.4",
    fileName: "oa.zealot.flag-sec.v3.4.zct1",
    expectedBytes: 1_753_368,
    sha256: "af7223aa7ee3cdbf89d7e0994c3f1c1543fe97e40e9542bfd66380182d78cdcb",
  },
  {
    id: "oa.zealot.flag-bug.v3.3",
    fileName: "oa.zealot.flag-bug.v3.3.zct1",
    expectedBytes: 1_753_368,
    sha256: "2bc1ca26c5a76586e50e69d73c47e2e0e56d1be67f6806494cbd53133d15494c",
  },
  {
    id: "oa.zealot.evidence.v3.1",
    fileName: "oa.zealot.evidence.v3.1.zct1",
    expectedBytes: 1_748_712,
    sha256: "c1d521a2e98022f7ca16be5c3fcd7dbc661906e92b3add1e371731a02fea886e",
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
 * Day-to-Day Antigravity-Replacement 4-way S1/S2 Router Cartridge (`oa.zealot.route-agy.v2.zct1`).
 * Trained on the 359-chat (`2,666`-turn) `agy-daytoday-v2` corpus (`S1_LOCAL_FAST`,
 * `S1_SURVEY_THEN_S2_NEON`, `S2_CARBON_DEEP`, `S2_MULTI_WORKTREE_EPIC`) using orthogonal
 * `Null(U_benign)` projection (`r=16`, `L04..L14`).
 */
export const ZEALOT_ROUTE_AGY_V2_GCS_URL =
  "gs://openagentsgemini-psionic-ergo-us/zealot-v1/agy-daytoday-v2/models/oa.zealot.route-agy.v2.zct1" as const;

export const ZEALOT_ROUTE_AGY_V2_CARTRIDGE_SPEC: ZealotPinnedCartridgeSpec = {
  id: "oa.zealot.route-agy.v2",
  fileName: "oa.zealot.route-agy.v2.zct1",
  expectedBytes: 1_751_040,
  sha256: "c72d86f6e366f8d10a1ee46327773fad1cf4e2f1334cd328f83634902cbca55e",
};

export const ZEALOT_ROUTE_AGY_CARTRIDGE_CATALOG: readonly ZealotPinnedCartridgeSpec[] = [
  ZEALOT_ROUTE_AGY_V2_CARTRIDGE_SPEC,
];

/**
 * System One Conformal Action-Selection Cartridge (`oa.zealot.action.v1.zct1`, `cand_binary`, `#15166`).
 * Trained on Ironwood Chip #1 Wave 97 over 10,678 clean-room task-disjoint decision points
 * (`1,131` tasks, `0` task-ID overlap, `0` Ch. 247 confirm/vault leaks) covering Desktop + Mobile
 * `OARP1` tool sets (`ANSWER` + active tools) with `L04..L14` Q/O LoRA (`r=16`, Q-row zeroed
 * `768..1023` for Desktop/Mobile bit-parity) in `Null(U_benign U U_peers)` (`max|cos| = 0.001317 < 0.02`,
 * `benignVResid = 3.00e-08`), plus `$0` `ReAnchor` 5-fold group-CV conformal thresholds.
 */
export const ZEALOT_ACTION_V1_GCS_URL =
  "gs://openagentsgemini-psionic-ergo-us/zealot-v1/zealot-action-v1/oa.zealot.action.v1.zct1" as const;

export const ZEALOT_ACTION_V1_CARTRIDGE_SPEC: ZealotPinnedCartridgeSpec = {
  id: "oa.zealot.action.v1",
  fileName: "oa.zealot.action.v1.zct1",
  expectedBytes: 1_748_712,
  sha256: "f7dda6d6d58ccb5365ab08339804393f6f98e0b8e51190b62bb054fc069d5419",
};

export const ZEALOT_ACTION_V1_CALIBRATION = {
  tauAnswer: 0.748888,
  deltaAnswer: 0.0,
  tauHigh: 0.5,
  delta: 0.5,
  tCal: 1.5,
  qAlpha: 0.869897,
  maxPeerCos: 0.001317,
  artifactDigest: "222a8e8a813e2d181c663e03045f1ddc1bc80dfb49e6f953fd3cb3ea60e3981c",
} as const;
