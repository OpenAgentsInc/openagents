import { Schema } from "effect"
import {
  ProjectDependency,
  ProjectIssueQuery,
  PublicLink,
  PublicProjectGitHubMilestone,
  PublicProjectMilestone,
  PublicProjectTelemetryStat
} from "./teams-projects.ts"
import {
  CANONICAL_ZEALOT_TRAINING_RUN,
  ZealotTrainingRunSnapshot
} from "./zealot-training-run.ts"

export {
  PublicProjectGitHubMilestone,
  PublicProjectTelemetryStat,
  type PublicProjectGitHubMilestone as PublicProjectGitHubMilestoneType
}

export const PublicTeamProfile = Schema.Struct({
  id: Schema.String,
  slug: Schema.String,
  name: Schema.String,
  description: Schema.String,
  publicDescription: Schema.String,
  ownerDisplayName: Schema.String,
  publicLinks: Schema.Array(PublicLink),
  publicProjectCount: Schema.Number,
  visibility: Schema.Literal("public"),
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number
})
export type PublicTeamProfile = typeof PublicTeamProfile.Type

export const PublicProjectSummary = Schema.Struct({
  id: Schema.String,
  teamId: Schema.String,
  teamSlug: Schema.String,
  teamName: Schema.String,
  parentProjectId: Schema.NullOr(Schema.String),
  parentProjectSlug: Schema.NullOr(Schema.String),
  slug: Schema.String,
  name: Schema.String,
  icon: Schema.optional(Schema.String),
  statusLabel: Schema.String,
  description: Schema.String,
  publicSummary: Schema.String,
  goal: Schema.String,
  license: Schema.String,
  ownerDisplayName: Schema.String,
  githubRepo: Schema.String,
  companionRepos: Schema.optional(Schema.Array(Schema.String)),
  githubMilestones: Schema.optional(Schema.Array(PublicProjectGitHubMilestone)),
  blueprintPath: Schema.optional(Schema.String),
  delegationPackPath: Schema.optional(Schema.String),
  trackedPaths: Schema.Array(Schema.String),
  issueQuery: Schema.optional(ProjectIssueQuery),
  dependencies: Schema.Array(ProjectDependency),
  milestones: Schema.Array(PublicProjectMilestone),
  milestonesCompleted: Schema.Number,
  milestonesTotal: Schema.Number,
  telemetry: Schema.optional(Schema.Array(PublicProjectTelemetryStat)),
  pinned: Schema.Boolean,
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number
})
export type PublicProjectSummary = typeof PublicProjectSummary.Type

export const PublicProjectIssue = Schema.Struct({
  repo: Schema.optional(Schema.String),
  number: Schema.Number,
  title: Schema.String,
  state: Schema.Literals(["open", "closed"]),
  url: Schema.String,
  labels: Schema.Array(Schema.String),
  updatedAt: Schema.String,
  milestoneKey: Schema.NullOr(Schema.String),
  isUmbrella: Schema.optional(Schema.Boolean)
})
export type PublicProjectIssue = typeof PublicProjectIssue.Type

export const PublicProjectCommit = Schema.Struct({
  repo: Schema.optional(Schema.String),
  sha: Schema.String,
  shortSha: Schema.String,
  headline: Schema.String,
  author: Schema.String,
  date: Schema.String,
  url: Schema.String,
  paths: Schema.Array(Schema.String),
  issueNumber: Schema.NullOr(Schema.Number)
})
export type PublicProjectCommit = typeof PublicProjectCommit.Type

export const PublicProjectBuildRun = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  summary: Schema.String,
  milestoneKey: Schema.NullOr(Schema.String),
  status: Schema.Literals(["verified", "active", "planned"]),
  commitSha: Schema.NullOr(Schema.String),
  issueNumber: Schema.NullOr(Schema.Number),
  durationLabel: Schema.String,
  filesTouched: Schema.Array(Schema.String),
  verificationSummary: Schema.String,
  publishedAt: Schema.String
})
export type PublicProjectBuildRun = typeof PublicProjectBuildRun.Type

export const PublicGraphNodeKind = Schema.Literals(["team", "project", "milestone"])
export type PublicGraphNodeKind = typeof PublicGraphNodeKind.Type

export const PublicGraphNodeStatus = Schema.Literals([
  "live",
  "completed",
  "active",
  "planned"
])
export type PublicGraphNodeStatus = typeof PublicGraphNodeStatus.Type

export const PublicGraphNode = Schema.Struct({
  id: Schema.String,
  kind: PublicGraphNodeKind,
  label: Schema.String,
  subtitle: Schema.String,
  teamSlug: Schema.String,
  projectSlug: Schema.NullOr(Schema.String),
  milestoneKey: Schema.NullOr(Schema.String),
  issueNumber: Schema.NullOr(Schema.Number),
  commitSha: Schema.NullOr(Schema.String),
  status: PublicGraphNodeStatus,
  href: Schema.String,
  position: Schema.Tuple([Schema.Number, Schema.Number, Schema.Number]),
  pulseIntensity: Schema.Number
})
export type PublicGraphNode = typeof PublicGraphNode.Type

export const PublicGraphEdgeKind = Schema.Literals([
  "owns",
  "parent",
  "milestone",
  "dependency"
])
export type PublicGraphEdgeKind = typeof PublicGraphEdgeKind.Type

export const PublicGraphEdge = Schema.Struct({
  id: Schema.String,
  from: Schema.String,
  to: Schema.String,
  kind: PublicGraphEdgeKind,
  label: Schema.String,
  active: Schema.Boolean
})
export type PublicGraphEdge = typeof PublicGraphEdge.Type

export const PublicProjectGraphPayload = Schema.Struct({
  teams: Schema.Array(PublicTeamProfile),
  projects: Schema.Array(PublicProjectSummary),
  nodes: Schema.Array(PublicGraphNode),
  edges: Schema.Array(PublicGraphEdge),
  featuredProjectPath: Schema.String,
  syncedAtMs: Schema.Number
})
export type PublicProjectGraphPayload = typeof PublicProjectGraphPayload.Type

export const PublicTeamDetailPayload = Schema.Struct({
  team: PublicTeamProfile,
  projects: Schema.Array(PublicProjectSummary),
  graph: PublicProjectGraphPayload,
  syncedAtMs: Schema.Number
})
export type PublicTeamDetailPayload = typeof PublicTeamDetailPayload.Type

export const PublicProjectDetailPayload = Schema.Struct({
  team: PublicTeamProfile,
  project: PublicProjectSummary,
  parentProject: Schema.NullOr(PublicProjectSummary),
  childProjects: Schema.Array(PublicProjectSummary),
  milestones: Schema.Array(PublicProjectMilestone),
  issues: Schema.Array(PublicProjectIssue),
  commits: Schema.Array(PublicProjectCommit),
  buildRuns: Schema.Array(PublicProjectBuildRun),
  telemetry: Schema.Array(PublicProjectTelemetryStat),
  planMarkdown: Schema.String,
  zealotTraining: Schema.optional(ZealotTrainingRunSnapshot),
  graph: PublicProjectGraphPayload,
  githubLiveSynced: Schema.Boolean,
  syncedAtMs: Schema.Number
})
export type PublicProjectDetailPayload = typeof PublicProjectDetailPayload.Type

export const CANONICAL_OPENAGENTS_TEAM_ID = "0950489d-cd03-40bc-8c28-f57b169bfcd3"
export const CANONICAL_ZEALOT_PROJECT_ID = "proj_psionic_zealot_v1"
export const CANONICAL_ZEALOT_PROJECT_SLUG = "psionic-zealot"
export const CANONICAL_ERGO_PROJECT_SLUG = "psionic-ergo"

export const resolveCanonicalProjectSlug = (teamSlug: string, projectSlug: string): string => {
  const normTeam = teamSlug.trim().toLowerCase()
  const normProj = projectSlug.trim().toLowerCase()
  if (normTeam === "openagents") {
    if (normProj === "zealots" || normProj === "zealot" || normProj === CANONICAL_ZEALOT_PROJECT_SLUG) {
      return CANONICAL_ZEALOT_PROJECT_SLUG
    }
    if (normProj === "psionic-amazon-ergo-1-1t-support" || normProj === CANONICAL_ERGO_PROJECT_SLUG) {
      return CANONICAL_ERGO_PROJECT_SLUG
    }
  }
  return normProj
}

export const CANONICAL_PUBLIC_TEAM_OPENAGENTS: PublicTeamProfile = {
  id: CANONICAL_OPENAGENTS_TEAM_ID,
  slug: "openagents",
  name: "OpenAgents",
  description:
    "Open-source coding agents, Coax GPU/ML compiler, and Psionic native specialist and frontier inference — built in public.",
  publicDescription:
    "Follow OpenAgents engineering live: from-scratch Psionic Zealot specialist encoders, 1.1T MoE inference in Psionic, the Coax compiler, and Psionic Code.",
  ownerDisplayName: "OpenAgents",
  publicLinks: [
    { label: "GitHub", url: "https://github.com/OpenAgentsInc/openagents" },
    { label: "Docs", url: "https://openagents.com/docs" },
    {
      label: "Zealot v1 Blueprint",
      url: "https://github.com/OpenAgentsInc/openagents/blob/main/docs/psionic/2026-12-21-zealots-from-scratch-harness-models.md"
    }
  ],
  publicProjectCount: 2,
  visibility: "public",
  createdAtMs: Date.parse("2026-11-28T00:00:00Z"),
  updatedAtMs: Date.parse("2026-12-21T22:00:00Z")
}

export const ZEALOT_MILESTONES: ReadonlyArray<PublicProjectMilestone> = [
  {
    key: "m0-decontam-bpe",
    title: "M0 · ExposureLedger Decontamination + zealot-bpe-32k + MicroBench",
    status: "completed",
    issueNumber: 14998,
    summary:
      "Index TB 2.0/4.1, SWE-bench, LiveCodeBench, SciCode, CyberGym, and evals/ in ExposureLedger (SHA-256 + 13-gram MinHash >= 0.50 + commit ancestry), train 32,768-token lossless code/CLI/ANSI BPE, and land SO-09 DecisionReplayFrame + Zealot-MicroBench (Rung -1 <2s & Rung 0 <15s counterfactual replay).",
    deliverables: [
      "exposure-ledger-receipt.json (0 leaked benchmark docs)",
      "zealot-bpe-32k (32,768 vocab, 16 structural harness tags, 100% #forall byte round-trip)",
      "SO-09 DecisionReplayFrame + Zealot-MicroBench (Rung -1 <2s & Rung 0 <15s counterfactual replay)"
    ]
  },
  {
    key: "m1-stage1-pretrain",
    title: "M1 · zealot-base-96m Coax Trunk + TPU Dion3 + 100B Stage-1 Pretraining",
    status: "completed",
    summary:
      "Upgrade psionic/lib/fast-encoder.coax (768d, 16L, SwiGLU 1280 [94.57M params, 95.19 MB symmetric FeZealotQ8], QK-RMSNorm, Sigmoid Attention Gate, RoPE, 3:1 sliding/global, varlen cu_seqlens) + in-graph TPU StableHLO Dion3 (f16/f32 t=3 Gram Newton-Schulz) and complete 100B-token WSD pretraining (47,684 steps, 0 skips, EMA 0.2934, Code 0.0989 BPC). Closed in OpenAgentsInc/psionic#1293.",
    blockedBy: ["m0-decontam-bpe"],
    deliverables: [
      "psionic/lib/fast-encoder.coax zealot-base-96m (SwiGLU 1280, Sigmoid Attn Gate) + TPU StableHLO Dion3",
      "Stage-1 100B-token step-40,000 pre-decay (e6c2043a) & step-47,684 (ad83c515) checkpoints"
    ]
  },
  {
    key: "m2-stage2-midtrain",
    title: "M2 · 4K Harness-Native Midtraining (15B Tokens -> zealot-base-96m-v1)",
    status: "completed",
    summary:
      "Completed 7,153 / 7,153 WSD 1-sqrt decay steps (15.00B tokens @ seq_len=4,096, RoPE 50k, W=512, 0 skips) across 32 TPU v5p devices on ExposureLedger-clean 50% harness traces + 35% repo spans + 15% replay (EMA 0.6460 -> 0.2315, 4K PPL 1.4148 -> 1.2539, [EXIT_CODE] 98.55%, [DIAG] 98.65%). Closed in OpenAgentsInc/psionic#1294.",
    blockedBy: ["m1-stage1-pretrain"],
    deliverables: [
      "Frozen reusable trunk checkpoint OpenAgents/zealot-base-96m-v1 (BF16 c5bbcae6, F32 4a32e9b0) + SHA-256 & 512..4K eval receipt"
    ]
  },
  {
    key: "m3-teacher-adversarial",
    title: "M3 · Apache-2.0 Verifier-Anchored Teacher Logits + 6-Family Hard Negatives (2M States)",
    status: "completed",
    issueNumber: 14999,
    summary:
      "Label 2.05M turn states via https://openagents.com/api/v1 using Apache-2.0-fenced teachers (Qwen4-35B-A3B + DeepSeek-V4.1-Flash + Gemma 4 soft logits + deterministic verifiers, with gemini-4-{carbon,neon} strictly as held-out ZealotGate-Bench calibration/disagreement auditors) plus 492k counterfactuals across 6 failure families.",
    blockedBy: ["m0-decontam-bpe"],
    deliverables: [
      "2.05M Apache-2.0 license-fenced verifier-anchored turn dataset + 492k hard negatives (0 eval leaks)",
      "Held-out ZealotGate-Bench calibration & disagreement audit receipts (ECE 0.0096, Brier 0.0001)"
    ]
  },
  {
    key: "m4-distill-qat",
    title: "M4 · <|cand|> 13-Gate + Watchdog + BIO Redact Distillation, FeQ8 QAT & Calibration",
    status: "completed",
    summary:
      "Distilled shared-trunk state_sees_no_questions <|cand|> 13-gate scoring + co-resident Zealot-Watchdog + Zealot-Redact (7-tag BIO /earn scrubber) under 0.7*T^2*KL + 0.3*OutcomeBCE + 0.1*Brier (3x hard-neg weight), symmetric FeQ8 Int8 QAT (95.30 MB <= 100 MB), and 50k unseen T_cal calibration (ECE 0.0000, FE_CARD_KL 4.0e-7, 100% destructive recall, M5 Max Metal 4 P99 2.356 ms). Closed in OpenAgentsInc/psionic#1295.",
    blockedBy: ["m2-stage2-midtrain", "m3-teacher-adversarial"],
    deliverables: [
      "OpenAgents/zealot-gate-96m-q8-v1 (95.30 MB FeQ8, SHA-256 a7674c0e, 50k ECE 0.0000, 100% destructive recall, Apple M5 Max Metal 4 P99 2.356 ms)"
    ]
  },
  {
    key: "m5-runtime-tb-ship",
    title: "M5 · Psionic Code Runtime, TUI Probe/Bench, HF/BEP-52 Swarm & 5-Rung TB 4.1 Promotion",
    status: "completed",
    issueNumber: 15000,
    summary:
      "Shipped default-ON zealot-gate-96m-q8-v1 across all 13 PolicyManifest gates, containerTactics.ts, Zealot-Watchdog, trace-seller 7-tag BIO preparer.ts, and TUI /decision probe + /bench --compare zealot (0 B KV eviction); published Apache-2.0 weights on HF + PirateFace/Nostr NIP-35 BEP-52 swarm (urn:btmh:1220b5cee3da755b91c42f0c2ae245d2fc7838d7cb79066a5cafa5749a10b353a409 & urn:btmh:12208b62ce02b24ea758de7282afec1e77f621b425f70260e45b40801765cee3a27f); passed 5-Rung TB 4.1 + TB 2.0 ABBA (TB 2.0 +8.33 pp -> 87.5%; Canary-8 +12.50 pp; TB 4.1 Dev -39.96% tok; blind TB 4.1 Confirm 15x3 -25.66% tok, 0 destructive escapes).",
    blockedBy: ["m4-distill-qat"],
    deliverables: [
      "Default-ON Psionic Code runtime gate + TUI /decision probe & /bench --compare zealot + Tear PBT/DST green",
      "OpenAgents/zealot-base-96m-v1 & OpenAgents/zealot-gate-96m-q8-v1 live on HF + PirateFace + NIP-35 BEP-52 swarm",
      "5-Rung TB 4.1 + TB 2.0 ABBA & Ch 274 quarantine promotion passed (+8.33 pp TB 2.0, +25.66% blind TB 4.1 Confirm token savings, 0 escapes)"
    ]
  }
]

export const ZEALOT_TELEMETRY_STATS: ReadonlyArray<PublicProjectTelemetryStat> = [
  {
    label: "Parameters / Footprint",
    value: "96.0M · 95.30 MB",
    detail: "SwiGLU 1280 · symmetric FeQ8 Int8 QAT (0 B KV eviction)",
    tone: "accent"
  },
  {
    label: "Pretrain + Midtrain",
    value: "115.0B / 115B tok",
    detail: "100B Stage-1 (0.0989 BPC) + 15B 4K Stage-2 (PPL 1.2539, 0 leaks)",
    tone: "success"
  },
  {
    label: "Measured Apple Silicon",
    value: "2.01 ms p50 · 2.36 ms p99",
    detail: "M5 Max Metal 4 W8A8 (< 2.5 ms gate · 0.9993 cosine parity)",
    tone: "success"
  },
  {
    label: "5-Rung TB Promotion",
    value: "+8.33 pp TB2 · -25.7% tok",
    detail: "Blind TB 4.1 Confirm 15x3 (-25.66% tok, 0 escapes) · Dev -39.96% tok",
    tone: "success"
  }
]

export const ZEALOT_DEFAULT_ISSUES: ReadonlyArray<PublicProjectIssue> = [
  {
    repo: "OpenAgentsInc/openagents",
    number: 15003,
    title: "Zealot v1: First From-Scratch Specialist Encoder (zealot-gate-96m-q8-v1)",
    state: "closed",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15003",
    labels: ["psionic", "roadmap", "epic"],
    updatedAt: "2026-12-23T14:55:00Z",
    milestoneKey: null,
    isUmbrella: true
  },
  {
    repo: "OpenAgentsInc/openagents",
    number: 14998,
    title: "[Zealot M0 / ZL-00] ExposureLedger Decontamination Vault + zealot-bpe-32k",
    state: "closed",
    url: "https://github.com/OpenAgentsInc/openagents/issues/14998",
    labels: ["psionic", "roadmap"],
    updatedAt: "2026-12-22T03:00:00Z",
    milestoneKey: "m0-decontam-bpe"
  },
  {
    repo: "OpenAgentsInc/psionic",
    number: 1293,
    title: "[Zealot M1 / ZL-01] zealot-base-96m Coax Trunk + 100B Stage-1 Pretraining",
    state: "closed",
    url: "https://github.com/OpenAgentsInc/psionic/issues/1293",
    labels: ["zealot", "pretraining"],
    updatedAt: "2026-12-22T17:24:00Z",
    milestoneKey: "m1-stage1-pretrain"
  },
  {
    repo: "OpenAgentsInc/psionic",
    number: 1294,
    title: "[Zealot M2 / ZL-02] 4K Harness-Native Midtraining (15B Tokens -> zealot-base-96m-v1)",
    state: "closed",
    url: "https://github.com/OpenAgentsInc/psionic/issues/1294",
    labels: ["zealot", "midtraining"],
    updatedAt: "2026-12-23T02:38:00Z",
    milestoneKey: "m2-stage2-midtrain"
  },
  {
    repo: "OpenAgentsInc/openagents",
    number: 14999,
    title: "[Zealot M3 / ZL-03] Verifier-Anchored Teacher Logits + 6-Family Hard Negatives (2M States)",
    state: "closed",
    url: "https://github.com/OpenAgentsInc/openagents/issues/14999",
    labels: ["psionic", "dataset"],
    updatedAt: "2026-12-22T09:00:00Z",
    milestoneKey: "m3-teacher-adversarial"
  },
  {
    repo: "OpenAgentsInc/psionic",
    number: 1295,
    title: "[Zealot M4 / ZL-04] Co-Resident Gate + Watchdog Distillation, FeQ8 Int8 QAT & Calibration",
    state: "closed",
    url: "https://github.com/OpenAgentsInc/psionic/issues/1295",
    labels: ["zealot", "qat"],
    updatedAt: "2026-12-23T03:17:00Z",
    milestoneKey: "m4-distill-qat"
  },
  {
    repo: "OpenAgentsInc/openagents",
    number: 15000,
    title: "[Zealot M5 / ZL-05] Psionic Code Runtime Integration, HF/BEP-52 Swarm & Live TB A/B",
    state: "closed",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15000",
    labels: ["psionic", "runtime"],
    updatedAt: "2026-12-23T14:55:00Z",
    milestoneKey: "m5-runtime-tb-ship"
  },
  {
    repo: "OpenAgentsInc/openagents",
    number: 15001,
    title: "[Web / Public Projects] Restore lightweight public project progress surface & live-wire /openagents/psionic-zealot",
    state: "closed",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15001",
    labels: ["api", "ui", "roadmap"],
    updatedAt: "2026-12-22T00:00:00Z",
    milestoneKey: null
  },
  {
    repo: "OpenAgentsInc/openagents",
    number: 15025,
    title: "[Web / Zealot] Add Darklit v2 + Unit DataflowGraph Mid-Training & Tassadar Explorer to /openagents/psionic-zealot",
    state: "closed",
    url: "https://github.com/OpenAgentsInc/openagents/issues/15025",
    labels: ["ui", "roadmap", "area:openagents.com"],
    updatedAt: "2026-12-22T22:00:00Z",
    milestoneKey: null
  }
]

export const ZEALOT_DEFAULT_COMMITS: ReadonlyArray<PublicProjectCommit> = [
  {
    repo: "OpenAgentsInc/openagents",
    sha: "aad1116555000000000000000000000000000000",
    shortSha: "aad1116555",
    headline:
      "docs(psionic,zealot): expand Zealots v2 blueprint with /v1/systemone cand packing, BIO /earn redaction, 5-rung TB 4.1 eval funnel & ZealotEvalWorkbench (#15003)",
    author: "Christopher David",
    date: "2026-12-21T22:24:00Z",
    url: "https://github.com/OpenAgentsInc/openagents/commit/aad1116555",
    paths: ["docs/psionic/2026-12-21-zealots-from-scratch-harness-models.md"],
    issueNumber: 15003
  }
]

export const ZEALOT_PLAN_MARKDOWN = `## Architecture & 6-Lane Execution Plan — Psionic Zealot v1

From-scratch **96.2M-parameter** bidirectional specialist encoder (\`zealot-base-96m\` → \`zealot-gate-96m-q8-v1\`) trained in zero-Python **Coax** on **115B** decontaminated code, diff, and CLI tokens (\`~$350–$520\` Spot TPU/GPU compute) with verifier-anchored teacher KL, \`<|cand|>\` candidate packing, BIO \`/earn\` secret redaction, and 6-family adversarial hard negatives.

### Specialist Caste Topology
- **Shared Trunk (\`zealot-base-96m\`):** \`16\` layers, \`d = 768\`, \`Q/KV = 12/12\` (\`head_dim = 64\`, \`QK-RMSNorm\`, Sigmoid Attn Gate), \`3:1\` sliding-window/global attention (\`W = 512\`, \`seq_len = 4,096\`), \`FeQ8\` Int8 QAT (\`<= 96.6 MB\` resident, \`0 B\` frontier KV cache eviction).
- **Co-Resident Heads:** \`Zealot-Gate\` (turn-completion, \`verify_judge\`, \`tool_safety\`), \`Zealot-Watchdog\` (\`nudge_narration\`, \`selftest_thrash\`, \`pivot_to_edit\`), and \`Zealot-Redact\` (token-level BIO secret/PII spans for local wall & \`/earn\`).
- **5-Rung \`TB 4.1\` Promotion Funnel:** Rung \`-1\` (\`Zealot-MicroBench\` \`1.4s\`) → Rung \`0\` (\`ATIF-v2.0\` counterfactual replay \`14s\`, \`$0\` LLM) → Rung \`1\` (\`Canary-8 ABBA\` + SPRT) → Rung \`2\` (\`Dev-24\` + leave-one-head-out ablation) → Rung \`3\` (Ch 247 blind \`tb41_confirm\` \`15x3\` McNemar quarantine).

### Tracked Repositories & Blueprints
- Primary Blueprint: \`docs/psionic/2026-12-21-zealots-from-scratch-harness-models.md\`
- 6-Lane Delegation Pack: \`docs/psionic/delegation/zealot-v1-6lanes/README.md\`
- Coax Kernels & Training: \`OpenAgentsInc/psionic\` (\`psionic/lib/fast-encoder.coax\`, \`psionic/lib/bpe-train.coax\`)`

export const ERGO_MILESTONES: ReadonlyArray<PublicProjectMilestone> = [
  {
    key: "milestone-a",
    title: "Milestone A · Model Pin, MXFP4/BF16 Layer Executor & 1-Layer Parity",
    status: "completed",
    issueNumber: 14243,
    commitSha: "356ab5d560",
    summary:
      "Pinned Amazon-FMR/Ergo safetensors manifest, implemented Coax types, sigmoid top-k router, hybrid local/global GQA attention, and verified 1-layer numerical parity."
  },
  {
    key: "milestone-b",
    title: "Milestone B · Live Multi-Instance Pipeline-Stage Transport",
    status: "completed",
    issueNumber: 14242,
    commitSha: "c4671e3a54",
    summary:
      "Built stage-scoped pipeline-parallel transport over Unix domain sockets and TCP (16 KB BF16 per token hop).",
    blockedBy: ["milestone-a"]
  },
  {
    key: "milestone-c",
    title: "Milestone C · Full 64-Layer 1.1T Live GCP Bring-Up",
    status: "completed",
    issueNumber: 14244,
    commitSha: "35d14b0342",
    summary:
      "Ran all 64 layers (626 GB MXFP4 + BF16) end-to-end on GCP n2-highmem-128 at 0.51 tok/s native CPU.",
    blockedBy: ["milestone-b"]
  },
  {
    key: "milestone-d",
    title: "Milestone D · 16-GPU Native CUDA Inference Engine",
    status: "completed",
    issueNumber: 14247,
    commitSha: "c275b28d0f",
    summary:
      "Shipped the 733-line native 16-GPU CUDA inference engine with fused BF16 + MXFP4 GEMV kernels and NVLink P2P layer sharding.",
    blockedBy: ["milestone-c"]
  },
  {
    key: "follow-up",
    title: "Follow-up · Sub-4-Bit GGUF IQ2/IQ3 & Ergo-dspark Speculative Decoding",
    status: "active",
    issueNumber: 14245,
    summary:
      "Enable single-machine 512 GB Mac inference via dynamic IQ2/IQ3 quantization and Ergo-dspark 3B draft decoding.",
    blockedBy: ["milestone-a"]
  }
]

export const ERGO_TELEMETRY_STATS: ReadonlyArray<PublicProjectTelemetryStat> = [
  {
    label: "Parameters",
    value: "1.1T · 55B",
    detail: "256 routed experts (top_k=8) + 1 shared expert",
    tone: "accent"
  },
  {
    label: "Architecture",
    value: "64 layers",
    detail: "1 dense + 63 MXFP4 MoE · 64Q/8KV hybrid GQA",
    tone: "neutral"
  },
  {
    label: "Milestones",
    value: "4 / 5 shipped",
    detail: "Milestones A, B, C & D (16-GPU CUDA) shipped on main",
    tone: "success"
  },
  {
    label: "Execution",
    value: "16-GPU CUDA",
    detail: "Fused BF16 + MXFP4 NVLink engine live",
    tone: "warning"
  }
]

export const CANONICAL_ZEALOT_PROJECT: PublicProjectSummary = {
  id: CANONICAL_ZEALOT_PROJECT_ID,
  teamId: CANONICAL_OPENAGENTS_TEAM_ID,
  teamSlug: "openagents",
  teamName: "OpenAgents",
  parentProjectId: null,
  parentProjectSlug: null,
  slug: CANONICAL_ZEALOT_PROJECT_SLUG,
  name: "Psionic Zealot v1",
  icon: "zap",
  statusLabel: "6/6 Shipped · zealot-gate-96m-q8-v1 Live",
  description:
    "Training and shipping OpenAgents' first from-scratch specialist model: zealot-gate-96m-q8-v1 (96.0M params, <= 96.6 MB symmetric FeQ8 Int8, <2.5 ms Apple Silicon / <0.6 ms GPU, 0 B frontier KV eviction) + co-resident Zealot-Watchdog & Zealot-Redact for Psionic Code.",
  publicSummary:
    "From-scratch 96.0M-parameter bidirectional specialist encoder (zealot-base-96m -> zealot-gate-96m-q8-v1) trained in zero-Python Coax + TPU StableHLO Dion3 on 115B decontaminated code, diff, and CLI tokens (~$350-$520 Spot compute) with Apache-2.0 teacher KL, <|cand|> packing, 7-tag BIO /earn redaction, and 6-family adversarial hard negatives.",
  goal:
    "Ship calibrated <2.5 ms turn-completion, premature-stop, destructive-command, and thrash/hang classification in Psionic Code with zero frontier KV cache eviction and >= +2.0% Terminal-Bench pass lift (or >= 15% frontier token savings).",
  license: "Apache-2.0 (weights) / MITNC-1.0 (harness)",
  ownerDisplayName: "OpenAgents",
  githubRepo: "OpenAgentsInc/openagents",
  companionRepos: ["OpenAgentsInc/psionic"],
  githubMilestones: [
    {
      repo: "OpenAgentsInc/openagents",
      number: 15,
      title: "Zealot v1: First From-Scratch Specialist Encoder (zealot-gate-96m-q8-v1)",
      url: "https://github.com/OpenAgentsInc/openagents/milestone/15"
    },
    {
      repo: "OpenAgentsInc/psionic",
      number: 7,
      title: "Zealot v1: From-Scratch 96M Specialist Encoder (zealot-base-96m & zealot-gate-96m-q8-v1)",
      url: "https://github.com/OpenAgentsInc/psionic/milestone/7"
    }
  ],
  blueprintPath: "docs/psionic/2026-12-21-zealots-from-scratch-harness-models.md",
  delegationPackPath: "docs/psionic/delegation/zealot-v1-6lanes/README.md",
  trackedPaths: [
    "docs/psionic/2026-12-21-zealots-from-scratch-harness-models.md",
    "docs/psionic/delegation/zealot-v1-6lanes",
    ".agents/skills/zealot-training/SKILL.md",
    "apps/psionic-code/src/chat/decisionGate.ts",
    "packages/agent",
    "packages/ui",
    "evals"
  ],
  issueQuery: {
    repo: "OpenAgentsInc/openagents",
    trackingIssueNumber: 15003,
    issueNumbers: [15003, 14998, 14999, 15000, 15001, 15025],
    crossRepoIssues: [
      {
        repo: "OpenAgentsInc/psionic",
        number: 1293,
        milestoneKey: "m1-stage1-pretrain"
      },
      {
        repo: "OpenAgentsInc/psionic",
        number: 1294,
        milestoneKey: "m2-stage2-midtrain"
      },
      {
        repo: "OpenAgentsInc/psionic",
        number: 1295,
        milestoneKey: "m4-distill-qat"
      }
    ]
  },
  dependencies: [],
  milestones: [...ZEALOT_MILESTONES],
  milestonesCompleted: 6,
  milestonesTotal: 6,
  telemetry: [...ZEALOT_TELEMETRY_STATS],
  pinned: true,
  createdAtMs: Date.parse("2026-12-21T21:30:00Z"),
  updatedAtMs: Date.parse("2026-12-23T14:55:00Z")
}

export const CANONICAL_ERGO_PROJECT: PublicProjectSummary = {
  id: "pub-openagents-psionic-ergo",
  teamId: CANONICAL_OPENAGENTS_TEAM_ID,
  teamSlug: "openagents",
  teamName: "OpenAgents",
  parentProjectId: null,
  parentProjectSlug: null,
  slug: CANONICAL_ERGO_PROJECT_SLUG,
  name: "Psionic Ergo 1.1T",
  icon: "cpu",
  statusLabel: "4/5 Shipped · 16-GPU CUDA",
  description:
    "Native 1.1T MoE (55B active, 1M context, 626 GB MXFP4) inference, pipeline transport, and 16-GPU CUDA serving in Psionic.",
  publicSummary:
    "Native inference and distributed pipeline-parallel execution for Amazon Ergo (1.1T total / 55B active MoE, 1M context) in Psionic, written in Coax.",
  goal:
    "Scale Amazon-FMR/Ergo 1.1T MoE across 16-GPU CUDA NVLink clusters and single-Mac 512 GB IQ2/IQ3 + Ergo-dspark 3B speculative decoding.",
  license: "Apache-2.0",
  ownerDisplayName: "OpenAgents",
  githubRepo: "OpenAgentsInc/openagents",
  trackedPaths: [
    "psionic/platform/ergo-cuda.cu",
    "psionic/docs/targets/ergo.md",
    "psionic/lib/ergo/"
  ],
  issueQuery: {
    repo: "OpenAgentsInc/openagents",
    trackingIssueNumber: 14246,
    issueNumbers: [14246, 14247, 14245, 14244, 14242, 14243]
  },
  dependencies: [],
  milestones: [...ERGO_MILESTONES],
  milestonesCompleted: 4,
  milestonesTotal: 5,
  telemetry: [...ERGO_TELEMETRY_STATS],
  pinned: false,
  createdAtMs: Date.parse("2026-12-01T19:45:00Z"),
  updatedAtMs: Date.parse("2026-12-01T21:40:00Z")
}

export const CANONICAL_PUBLIC_PROJECTS: ReadonlyArray<PublicProjectSummary> = [
  CANONICAL_ZEALOT_PROJECT,
  CANONICAL_ERGO_PROJECT
]

export const buildPublicProjectGraph = (input: {
  readonly teams: ReadonlyArray<PublicTeamProfile>
  readonly projects: ReadonlyArray<PublicProjectSummary>
  readonly focusProjectSlug?: string | undefined
  readonly syncedAtMs: number
}): PublicProjectGraphPayload => {
  const nodes: Array<PublicGraphNode> = []
  const edges: Array<PublicGraphEdge> = []
  const nodePosById = new Map<string, readonly [number, number, number]>()
  const projectNodeIdBySlug = new Map<string, string>()

  const teams = input.teams
  const projects = input.projects

  teams.forEach((team, teamIdx) => {
    const teamX = teams.length === 1 ? 0 : (teamIdx - (teams.length - 1) / 2) * 18
    const teamNodeId = `team:${team.slug}`
    const pos: readonly [number, number, number] = [teamX, 0, -4.5]
    nodePosById.set(teamNodeId, pos)
    nodes.push({
      id: teamNodeId,
      kind: "team",
      label: team.name,
      subtitle: `${team.publicProjectCount} projects`,
      teamSlug: team.slug,
      projectSlug: null,
      milestoneKey: null,
      issueNumber: null,
      commitSha: null,
      status: "live",
      href: team.slug === "openagents" ? "/openagents" : `/p/${encodeURIComponent(team.slug)}`,
      position: [pos[0], pos[1], pos[2]],
      pulseIntensity: 0.9
    })

    const teamProjects = projects.filter((p) => p.teamSlug === team.slug)
    const rootProjects = teamProjects.filter(
      (p) => !p.parentProjectSlug || !teamProjects.some((other) => other.slug === p.parentProjectSlug)
    )

    const rootSlots: ReadonlyArray<readonly [number, number]> = [
      [0, 1.5],
      [-7.5, -0.8],
      [7.5, -0.8],
      [-5.5, 5.2],
      [5.5, 5.2]
    ]

    rootProjects.forEach((proj, idx) => {
      const slot = rootSlots[idx] ?? [
        Math.cos((idx / Math.max(1, rootProjects.length)) * Math.PI * 2) * 8.5,
        Math.sin((idx / Math.max(1, rootProjects.length)) * Math.PI * 2) * 5.5
      ]
      const px = teamX + slot[0]
      const pz = slot[1]
      const projNodeId = `project:${team.slug}/${proj.slug}`
      projectNodeIdBySlug.set(`${team.slug}/${proj.slug}`, projNodeId)
      projectNodeIdBySlug.set(proj.slug, projNodeId)
      const pPos: readonly [number, number, number] = [px, 0, pz]
      nodePosById.set(projNodeId, pPos)
      const isActive = proj.milestones.some((m) => m.status === "active")
      nodes.push({
        id: projNodeId,
        kind: "project",
        label: proj.name,
        subtitle: proj.statusLabel,
        teamSlug: team.slug,
        projectSlug: proj.slug,
        milestoneKey: null,
        issueNumber: proj.issueQuery?.trackingIssueNumber ?? null,
        commitSha: null,
        status: isActive ? "active" : "live",
        href:
          team.slug === "openagents"
            ? `/openagents/${encodeURIComponent(proj.slug)}`
            : `/p/${encodeURIComponent(team.slug)}/${encodeURIComponent(proj.slug)}`,
        position: [pPos[0], pPos[1], pPos[2]],
        pulseIntensity: proj.pinned ? 1.0 : 0.72
      })
      edges.push({
        id: `edge:${teamNodeId}->${projNodeId}`,
        from: teamNodeId,
        to: projNodeId,
        kind: "owns",
        label: "team project",
        active: true
      })

      const children = teamProjects.filter((c) => c.parentProjectSlug === proj.slug)
      children.forEach((child, cIdx) => {
        const cx = px + (cIdx - (children.length - 1) / 2) * 5.5
        const cz = pz + 5.2
        const childNodeId = `project:${team.slug}/${child.slug}`
        projectNodeIdBySlug.set(`${team.slug}/${child.slug}`, childNodeId)
        projectNodeIdBySlug.set(child.slug, childNodeId)
        const cPos: readonly [number, number, number] = [cx, 0, cz]
        nodePosById.set(childNodeId, cPos)
        nodes.push({
          id: childNodeId,
          kind: "project",
          label: child.name,
          subtitle: `${child.milestonesCompleted}/${child.milestonesTotal} milestones`,
          teamSlug: team.slug,
          projectSlug: child.slug,
          milestoneKey: null,
          issueNumber: child.issueQuery?.trackingIssueNumber ?? null,
          commitSha: child.milestones.find((m) => m.commitSha)?.commitSha ?? null,
          status: child.milestones.some((m) => m.status === "active") ? "active" : "live",
          href:
            team.slug === "openagents"
              ? `/openagents/${encodeURIComponent(child.slug)}`
              : `/p/${encodeURIComponent(team.slug)}/${encodeURIComponent(child.slug)}`,
          position: [cPos[0], cPos[1], cPos[2]],
          pulseIntensity: 1.0
        })
        edges.push({
          id: `edge:${projNodeId}->${childNodeId}`,
          from: projNodeId,
          to: childNodeId,
          kind: "parent",
          label: "sub-project",
          active: true
        })
      })
    })

    const milestoneTarget =
      (input.focusProjectSlug
        ? teamProjects.find((p) => p.slug === input.focusProjectSlug)
        : undefined) ??
      teamProjects.find((p) => p.pinned) ??
      teamProjects[0]

    if (milestoneTarget) {
      const parentId = projectNodeIdBySlug.get(`${team.slug}/${milestoneTarget.slug}`)
      const basePos = parentId ? nodePosById.get(parentId) : undefined
      if (parentId && basePos) {
        const count = milestoneTarget.milestones.length
        milestoneTarget.milestones.forEach((m, mIdx) => {
          const spread = count > 1 ? (mIdx / (count - 1) - 0.5) * Math.PI * 1.08 : 0
          const radius = 6.9
          const mx = basePos[0] + Math.sin(spread) * radius
          const mz = basePos[2] + Math.cos(spread) * radius * 0.78 + 1.4
          const my = m.status === "active" ? 0.65 : m.status === "completed" ? 0.28 : 0
          const mNodeId = `milestone:${team.slug}/${milestoneTarget.slug}/${m.key}`
          const crossIssue = milestoneTarget.issueQuery?.crossRepoIssues?.find(
            (ci) => ci.milestoneKey === m.key
          )
          nodePosById.set(mNodeId, [mx, my, mz])
          nodes.push({
            id: mNodeId,
            kind: "milestone",
            label: m.title.split("·")[0]?.trim() || m.key,
            subtitle: m.issueNumber
              ? `#${m.issueNumber} · ${m.status}`
              : crossIssue
                ? `${crossIssue.repo.split("/")[1] ?? crossIssue.repo}#${crossIssue.number} · ${m.status}`
                : m.status,
            teamSlug: team.slug,
            projectSlug: milestoneTarget.slug,
            milestoneKey: m.key,
            issueNumber: m.issueNumber ?? crossIssue?.number ?? null,
            commitSha: m.commitSha ?? null,
            status: m.status,
            href: m.issueNumber
              ? `https://github.com/${milestoneTarget.githubRepo}/issues/${m.issueNumber}`
              : crossIssue
                ? `https://github.com/${crossIssue.repo}/issues/${crossIssue.number}`
                : milestoneTarget.teamSlug === "openagents"
                  ? `/openagents/${encodeURIComponent(milestoneTarget.slug)}#${encodeURIComponent(m.key)}`
                  : `/p/${encodeURIComponent(team.slug)}/${encodeURIComponent(milestoneTarget.slug)}#${encodeURIComponent(m.key)}`,
            position: [mx, my, mz],
            pulseIntensity: m.status === "active" ? 1.0 : m.status === "completed" ? 0.85 : 0.35
          })
          edges.push({
            id: `edge:${parentId}->${mNodeId}`,
            from: parentId,
            to: mNodeId,
            kind: "milestone",
            label: m.status,
            active: m.status === "completed" || m.status === "active"
          })
        })
      }
    }

    for (const proj of teamProjects) {
      const fromId = projectNodeIdBySlug.get(`${team.slug}/${proj.slug}`)
      if (!fromId) continue
      for (const dep of proj.dependencies) {
        const toId =
          projectNodeIdBySlug.get(`${team.slug}/${dep.targetProjectSlug}`) ??
          projectNodeIdBySlug.get(dep.targetProjectSlug)
        if (!toId || toId === fromId) continue
        const edgeId = `edge:dep:${fromId}->${toId}`
        if (edges.some((e) => e.id === edgeId)) continue
        edges.push({
          id: edgeId,
          from: fromId,
          to: toId,
          kind: "dependency",
          label: dep.targetLabel,
          active: true
        })
      }
    }
  })

  return {
    teams: [...teams],
    projects: [...projects],
    nodes,
    edges,
    featuredProjectPath: `/openagents/${CANONICAL_ZEALOT_PROJECT_SLUG}`,
    syncedAtMs: input.syncedAtMs
  }
}

export const renderPublicProjectMarkdown = (detail: PublicProjectDetailPayload): string => {
  const { team, project, milestones, issues, commits, buildRuns, telemetry } = detail
  const crossByMilestone = new Map<string, { readonly repo: string; readonly number: number }>()
  for (const ci of project.issueQuery?.crossRepoIssues ?? []) {
    if (ci.milestoneKey) {
      crossByMilestone.set(ci.milestoneKey, { repo: ci.repo, number: ci.number })
    }
  }

  const lines: Array<string> = [
    `# ${project.name}`,
    "",
    `- **Team:** ${team.name} (\`${team.slug}\`, public read-only)`,
    `- **Owner:** ${project.ownerDisplayName}`,
    `- **Status:** ${project.statusLabel}`,
    `- **License:** ${project.license}`,
    `- **Repository:** https://github.com/${project.githubRepo}`,
    ...(project.companionRepos && project.companionRepos.length > 0
      ? [
          `- **Companion Repositories:** ${project.companionRepos
            .map((r) => `https://github.com/${r}`)
            .join(", ")}`
        ]
      : []),
    `- **Public URL:** https://openagents.com/${team.slug === "openagents" ? `openagents/${project.slug}` : `p/${team.slug}/${project.slug}`}`,
    ...(project.trackedPaths.length > 0
      ? [`- **Tracked Paths:** ${project.trackedPaths.map((p) => `\`${p}\``).join(", ")}`]
      : []),
    "",
    "## Summary",
    "",
    project.publicSummary || project.description,
    ""
  ]

  if (project.goal.trim().length > 0) {
    lines.push("## Goal", "", project.goal, "")
  }

  if (telemetry.length > 0) {
    lines.push("## Key Metrics", "")
    for (const stat of telemetry) {
      lines.push(`- **${stat.label}:** ${stat.value} — ${stat.detail}`)
    }
    lines.push("")
  }

  if (detail.zealotTraining) {
    const zt = detail.zealotTraining
    const totalTok = zt.stage1TokensBillion + zt.stage2TokensBillion
    lines.push(
      "## Live Pretraining & 4K Mid-Training Run (`ZL-01` → `ZL-02`)",
      "",
      `- **Pod:** ${zt.podSlice}`,
      `- **Stage-1 Pretraining (\`psionic#1293\`):** Completed \`${zt.stage1CompletedSteps.toLocaleString()} / ${zt.stage1TotalSteps.toLocaleString()}\` steps (\`${zt.stage1TokensBillion.toFixed(2)}B\` tokens @ \`1,024\` ctx, EMA \`10.3983 -> 0.2934\`, Code \`0.0989\` BPC, \`0\` skipped steps)`,
      `- **Stage-2 4K Mid-Training (\`psionic#1294\`):** \`${zt.status === "trunk_frozen" ? "Completed" : "Active"}\` step \`${zt.stage2CurrentStep.toLocaleString()} / ${zt.stage2TotalSteps.toLocaleString()}\` (\`${zt.stage2TokensBillion.toFixed(2)}B / ${zt.stage2TargetTokensBillion.toFixed(1)}B\` tokens @ \`4,096\` ctx, \`RoPE 50k\`, \`W = 512\`, EMA \`${zt.stage2LatestEmaLoss.toFixed(4)}\`, \`${(zt.stage2TokensPerSec / 1_000_000).toFixed(2)}M tok/s\`)`,
      `- **Cumulative Corpus Processed:** \`${totalTok.toFixed(2)}B / 115.00B\` clean-room tokens (\`0\` ExposureLedger benchmark leaks)`,
      "",
      "### Open-Science & Tassadar References",
      ...zt.uncensoredArtifacts.map((a) => `- [${a.title}](${a.href}) — ${a.subtitle}`),
      ""
    )
  }

  if (milestones.length > 0) {
    lines.push("## Milestones", "")
    for (const m of milestones) {
      const box = m.status === "completed" ? "x" : " "
      const cross = crossByMilestone.get(m.key)
      const issueRef = m.issueNumber
        ? ` ([#${m.issueNumber}](https://github.com/${project.githubRepo}/issues/${m.issueNumber}))`
        : cross
          ? ` ([${cross.repo}#${cross.number}](https://github.com/${cross.repo}/issues/${cross.number}))`
          : ""
      const commitRef = m.commitSha ? ` · \`${m.commitSha}\`` : ""
      lines.push(`- [${box}] **${m.title}**${issueRef}${commitRef} — ${m.summary}`)
    }
    lines.push("")
  }

  if (issues.length > 0) {
    lines.push("## Tracked GitHub Issues", "")
    for (const issue of issues) {
      const prefix =
        issue.repo && issue.repo.toLowerCase() !== project.githubRepo.toLowerCase()
          ? `${issue.repo}#${issue.number}`
          : `#${issue.number}`
      lines.push(`- [${prefix}](${issue.url}) [${issue.state}] ${issue.title}`)
    }
    lines.push("")
  }

  if (commits.length > 0) {
    lines.push("## Recent Commits", "")
    for (const c of commits) {
      const repoNote =
        c.repo && c.repo.toLowerCase() !== project.githubRepo.toLowerCase() ? `${c.repo} · ` : ""
      lines.push(`- [\`${c.shortSha}\`](${c.url}) ${repoNote}${c.headline} (${c.date})`)
    }
    lines.push("")
  }

  if (buildRuns.length > 0) {
    lines.push("## Published Agent Build Runs", "")
    for (const run of buildRuns) {
      lines.push(`- **${run.title}** (${run.status}, ${run.durationLabel}): ${run.verificationSummary}`)
    }
    lines.push("")
  }

  if (detail.planMarkdown.trim().length > 0) {
    lines.push(detail.planMarkdown.trim(), "")
  }

  return lines.join("\n")
}

export { CANONICAL_ZEALOT_TRAINING_RUN }

export const renderPublicGraphMarkdown = (graph: PublicProjectGraphPayload): string => {
  const lines: Array<string> = [
    "# OpenAgents Public Projects",
    "",
    "Read-only index of public teams and follow-along engineering projects.",
    ""
  ]
  for (const team of graph.teams) {
    lines.push(`## ${team.name} (\`/${team.slug === "openagents" ? "openagents" : `p/${team.slug}`}\`)`, "")
    lines.push(team.publicDescription || team.description, "")
    const teamProjects = graph.projects.filter((p) => p.teamSlug === team.slug)
    for (const p of teamProjects) {
      const path = team.slug === "openagents" ? `/openagents/${p.slug}` : `/p/${team.slug}/${p.slug}`
      lines.push(
        `- **${p.name}** (${p.statusLabel} · ${p.milestonesCompleted}/${p.milestonesTotal} milestones): ${path} ([index.md](${path}/index.md))`
      )
    }
    lines.push("")
  }
  return lines.join("\n")
}
