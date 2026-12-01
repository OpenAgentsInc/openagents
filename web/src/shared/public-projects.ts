import { Schema } from "effect"
import {
  ProjectDependency,
  ProjectIssueQuery,
  PublicLink,
  PublicProjectMilestone
} from "./teams-projects.ts"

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
  trackedPaths: Schema.Array(Schema.String),
  issueQuery: Schema.optional(ProjectIssueQuery),
  dependencies: Schema.Array(ProjectDependency),
  milestones: Schema.Array(PublicProjectMilestone),
  milestonesCompleted: Schema.Number,
  milestonesTotal: Schema.Number,
  pinned: Schema.Boolean,
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number
})
export type PublicProjectSummary = typeof PublicProjectSummary.Type

export const PublicProjectIssue = Schema.Struct({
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

export const PublicProjectTelemetryStat = Schema.Struct({
  label: Schema.String,
  value: Schema.String,
  detail: Schema.String,
  tone: Schema.Literals(["accent", "success", "warning", "neutral"])
})
export type PublicProjectTelemetryStat = typeof PublicProjectTelemetryStat.Type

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
  graph: PublicProjectGraphPayload,
  githubLiveSynced: Schema.Boolean,
  syncedAtMs: Schema.Number
})
export type PublicProjectDetailPayload = typeof PublicProjectDetailPayload.Type

export const CANONICAL_OPENAGENTS_TEAM_ID = "0950489d-cd03-40bc-8c28-f57b169bfcd3"
export const CANONICAL_ERGO_PROJECT_SLUG = "psionic-ergo"

export const CANONICAL_PUBLIC_TEAM_OPENAGENTS: PublicTeamProfile = {
  id: CANONICAL_OPENAGENTS_TEAM_ID,
  slug: "openagents",
  name: "OpenAgents",
  description:
    "Open-source autonomous coding agents, Coax GPU/ML compiler, and Psionic native frontier inference — built in public.",
  publicDescription:
    "Follow OpenAgents engineering in real time: native 1.1T MoE inference in Psionic, the Coax compiler, Pylon distributed serving, and the OpenAgents Desktop & Web workspace.",
  ownerDisplayName: "Christopher David",
  publicLinks: [
    { label: "GitHub", url: "https://github.com/OpenAgentsInc/openagents" },
    { label: "Docs", url: "https://openagents.com/docs" },
    { label: "Spec", url: "https://github.com/OpenAgentsInc/openagents/blob/main/docs/projects/2026-12-01-public-projects-and-psionic-ergo-spec.md" }
  ],
  publicProjectCount: 4,
  visibility: "public",
  createdAtMs: Date.parse("2026-11-28T00:00:00Z"),
  updatedAtMs: Date.parse("2026-12-01T21:00:00Z")
}

export const ERGO_MILESTONES: ReadonlyArray<PublicProjectMilestone> = [
  {
    key: "milestone-a",
    title: "Milestone A · Model Pin, MXFP4/BF16 Layer Executor & 1-Layer Parity",
    status: "completed",
    issueNumber: 14243,
    commitSha: "356ab5d560",
    summary:
      "Pinned Amazon-FMR/Ergo safetensors manifest, implemented Coax types, sigmoid top-k router, hybrid local/global GQA attention with QK-Norm & ErgoResidualGate, MXFP4 MoE FFN, and verified 1-layer numerical parity against the HuggingFace reference.",
    deliverables: [
      "psionic/docs/targets/ergo.md — full 1.1T architecture & tensor layout specification",
      "psionic/lib/ergo/{types,router,attention,ffn,layer,tokenizer,device-kernels}.coax",
      "psionic/tests/ergo_parity.py — deterministic BF16 + MXFP4 parity oracle"
    ]
  },
  {
    key: "milestone-b",
    title: "Milestone B · Live Multi-Instance Pipeline-Stage Transport",
    status: "completed",
    issueNumber: 14242,
    commitSha: "c4671e3a54",
    summary:
      "Built stage-scoped pipeline-parallel transport over Unix domain sockets and TCP (16 KB BF16 / 32 KB F32 per token hop) so 65 safetensors shards stream across multiple hosts cleanly.",
    deliverables: [
      "psionic/lib/ergo/stage-wire.coax & stage-run.coax — wire framing & stage runner",
      "psionic/platform/stage-host.c — low-overhead socket transport host",
      "psionic/tests/ergo_stage_parity.py — multi-stage numerical equivalence check"
    ],
    blockedBy: ["milestone-a"]
  },
  {
    key: "milestone-c",
    title: "Milestone C · Full 64-Layer 1.1T Live GCP Bring-Up",
    status: "completed",
    issueNumber: 14244,
    commitSha: "35d14b0342",
    summary:
      "Ran all 64 layers (626 GB MXFP4 + BF16) end-to-end on GCP n2-highmem-128 (psionic-ergo-1t) at 0.51 tok/s native CPU, verifying coherent generation across the full 1.1T parameter graph.",
    deliverables: [
      "psionic/platform/ergo-infer.c — 64-layer native runner with mmap shard loader",
      "psionic/tools/ergo_chat.py — interactive prompt & generation harness",
      "Verified coherent 64-layer 1.1T live tokens on GCP"
    ],
    blockedBy: ["milestone-b"]
  },
  {
    key: "milestone-d",
    title: "Milestone D · 16-GPU Native CUDA Inference Engine",
    status: "completed",
    issueNumber: 14247,
    commitSha: "c275b28d0f",
    summary:
      "Shipped the 733-line native 16-GPU CUDA inference engine (`psionic/platform/ergo-cuda.cu`) with fused BF16 + MXFP4 E2M1/UE8M0 GEMV kernels, on-GPU hybrid local/global GQA + QK-Norm, and multi-GPU NVLink P2P layer sharding.",
    deliverables: [
      "psionic/platform/ergo-cuda.cu — 16-GPU native CUDA inference engine (733 LOC)",
      "Fused BF16 & MXFP4 E2M1/UE8M0 32-element block GEMV kernels for 256 routed experts",
      "On-GPU ErgoRMSNorm (eps=1e-12), ErgoResidualGate, QK-Norm, f64 RoPE / global NoPE",
      "Multi-GPU NVLink P2P layer sharding (16 KB/hop) for interactive 1.1T serving"
    ],
    blockedBy: ["milestone-c"],
    needsProject: "pylon"
  },
  {
    key: "follow-up",
    title: "Follow-up · Sub-4-Bit GGUF IQ2/IQ3 & Ergo-dspark Speculative Decoding",
    status: "active",
    issueNumber: 14245,
    summary:
      "Enable single-machine 512 GB Mac inference via dynamic IQ2/IQ3 quantization and pair Amazon-FMR/Ergo-dspark 3B draft decoding for 2–3x decode speedup.",
    deliverables: [
      "Dynamic GGUF IQ2/IQ3 dequantization path targeting < 450 GB resident footprint",
      "Ergo-dspark 3B draft-model speculative verification loop in Psionic",
      "Throughput & acceptance-rate benchmark suite on Apple Silicon & CUDA"
    ],
    blockedBy: ["milestone-a"]
  }
]

export const ERGO_DEFAULT_ISSUES: ReadonlyArray<PublicProjectIssue> = [
  {
    number: 14246,
    title: "Psionic: Add Amazon Ergo (1.1T MoE, 55B active) inference & distributed pipeline support",
    state: "open",
    url: "https://github.com/OpenAgentsInc/openagents/issues/14246",
    labels: ["psionic", "ergo", "epic"],
    updatedAt: "2026-12-01T20:45:00Z",
    milestoneKey: null,
    isUmbrella: true
  },
  {
    number: 14247,
    title: "Psionic / Ergo Milestone D: Native CUDA GPU inference (GCP A100 / Blackwell) for high-throughput 1.1T serving",
    state: "closed",
    url: "https://github.com/OpenAgentsInc/openagents/issues/14247",
    labels: ["psionic", "ergo", "cuda", "shipped"],
    updatedAt: "2026-12-01T21:40:19Z",
    milestoneKey: "milestone-d"
  },
  {
    number: 14245,
    title: "Psionic / Ergo Follow-up: Sub-4-bit quantization (GGUF IQ2/IQ3 dynamic) & Ergo-dspark speculative decoding",
    state: "open",
    url: "https://github.com/OpenAgentsInc/openagents/issues/14245",
    labels: ["psionic", "ergo", "quantization"],
    updatedAt: "2026-12-01T20:40:00Z",
    milestoneKey: "follow-up"
  },
  {
    number: 14244,
    title: "Psionic / Ergo Milestone C: Full 1.1T live deployment on GCP 8-GPU VM & Pylon integration",
    state: "closed",
    url: "https://github.com/OpenAgentsInc/openagents/issues/14244",
    labels: ["psionic", "ergo", "shipped"],
    updatedAt: "2026-12-01T20:42:00Z",
    milestoneKey: "milestone-c"
  },
  {
    number: 14242,
    title: "Psionic / Ergo Milestone B: Live multi-instance pipeline-stage transport (PP over TCP/Unix socket)",
    state: "closed",
    url: "https://github.com/OpenAgentsInc/openagents/issues/14242",
    labels: ["psionic", "ergo", "shipped"],
    updatedAt: "2026-12-01T20:18:00Z",
    milestoneKey: "milestone-b"
  },
  {
    number: 14243,
    title: "Psionic / Ergo Milestone A: Model pin, config, MXFP4/BF16 layer executor & 1-layer parity",
    state: "closed",
    url: "https://github.com/OpenAgentsInc/openagents/issues/14243",
    labels: ["psionic", "ergo", "shipped"],
    updatedAt: "2026-12-01T20:04:00Z",
    milestoneKey: "milestone-a"
  }
]

export const ERGO_DEFAULT_COMMITS: ReadonlyArray<PublicProjectCommit> = [
  {
    sha: "c275b28d0f8d1cf08e7124f98e5fd95757deb484",
    shortSha: "c275b28d0f",
    headline: "feat(psionic): add 16-GPU CUDA inference engine for Amazon Ergo 1.1T (#14247)",
    author: "Christopher David",
    date: "2026-12-01T21:40:19Z",
    url: "https://github.com/OpenAgentsInc/openagents/commit/c275b28d0f8d1cf08e7124f98e5fd95757deb484",
    paths: ["psionic/platform/ergo-cuda.cu"],
    issueNumber: 14247
  },
  {
    sha: "35d14b0342c5edeb05427614f4ad9e7c1ce393e7",
    shortSha: "35d14b0342",
    headline: "feat(psionic): add 64-layer Amazon Ergo 1.1T native inference runner & live GCP verification (#14244)",
    author: "Christopher David",
    date: "2026-12-01T20:41:19Z",
    url: "https://github.com/OpenAgentsInc/openagents/commit/35d14b0342c5edeb05427614f4ad9e7c1ce393e7",
    paths: ["psionic/platform/ergo-infer.c", "psionic/tools/ergo_chat.py", "psionic/docs/targets/ergo.md"],
    issueNumber: 14244
  },
  {
    sha: "4bc63d8d30bb1ace538bc02e01301b222125401f",
    shortSha: "4bc63d8d30",
    headline: "docs(projects): add public teams, follow-along projects, and Psionic Ergo 1.1T spec",
    author: "Christopher David",
    date: "2026-12-01T20:27:34Z",
    url: "https://github.com/OpenAgentsInc/openagents/commit/4bc63d8d30bb1ace538bc02e01301b222125401f",
    paths: ["docs/projects/2026-12-01-public-projects-and-psionic-ergo-spec.md"],
    issueNumber: 14246
  },
  {
    sha: "c4671e3a54207da12ad472f66ce8d213afdbb4a3",
    shortSha: "c4671e3a54",
    headline: "feat(psionic): add live multi-instance pipeline-stage transport for Amazon Ergo (#14242)",
    author: "Christopher David",
    date: "2026-12-01T20:17:36Z",
    url: "https://github.com/OpenAgentsInc/openagents/commit/c4671e3a54207da12ad472f66ce8d213afdbb4a3",
    paths: [
      "psionic/lib/ergo/stage-run.coax",
      "psionic/lib/ergo/stage-wire.coax",
      "psionic/platform/stage-host.c",
      "psionic/tests/ergo_stage_parity.py"
    ],
    issueNumber: 14242
  },
  {
    sha: "356ab5d560bbea71dc55f5421e9cb4b3531866b0",
    shortSha: "356ab5d560",
    headline: "feat(psionic): add Amazon Ergo target spec, Coax layer/MoE/MXFP4 kernels, and parity oracle (#14243)",
    author: "Christopher David",
    date: "2026-12-01T20:03:16Z",
    url: "https://github.com/OpenAgentsInc/openagents/commit/356ab5d560bbea71dc55f5421e9cb4b3531866b0",
    paths: [
      "psionic/docs/targets/ergo.md",
      "psionic/lib/ergo/types.coax",
      "psionic/lib/ergo/router.coax",
      "psionic/lib/ergo/attention.coax",
      "psionic/lib/ergo/ffn.coax",
      "psionic/lib/ergo/layer.coax",
      "psionic/lib/ergo/tokenizer.coax",
      "psionic/lib/ergo/device-kernels.coax",
      "psionic/tests/ergo_parity.py"
    ],
    issueNumber: 14243
  }
]

export const ERGO_PUBLIC_BUILD_RUNS: ReadonlyArray<PublicProjectBuildRun> = [
  {
    id: "run-ergo-milestone-d",
    title: "16-GPU Native CUDA Inference Engine for Amazon Ergo 1.1T",
    summary:
      "Authored `psionic/platform/ergo-cuda.cu` (733 lines) implementing fused BF16 + MXFP4 E2M1/UE8M0 GEMV kernels, on-GPU hybrid GQA + QK-Norm + ErgoResidualGate, and 16-GPU NVLink P2P layer sharding.",
    milestoneKey: "milestone-d",
    status: "verified",
    commitSha: "c275b28d0f",
    issueNumber: 14247,
    durationLabel: "28m · 16 GPUs",
    filesTouched: ["psionic/platform/ergo-cuda.cu"],
    verificationSummary: "16-GPU CUDA engine landed in c275b28d0f closing Milestone D (#14247).",
    publishedAt: "2026-12-01T21:40:19Z"
  },
  {
    id: "run-ergo-milestone-c",
    title: "64-Layer 1.1T Native Bring-Up & Live GCP Verification",
    summary:
      "Implemented the streaming 65-shard safetensors mmap runner in `psionic/platform/ergo-infer.c`, deployed all 626 GB of MXFP4/BF16 weights to `psionic-ergo-1t` (`n2-highmem-128`), and verified coherent multi-token generation at 0.51 tok/s CPU.",
    milestoneKey: "milestone-c",
    status: "verified",
    commitSha: "35d14b0342",
    issueNumber: 14244,
    durationLabel: "24m · 64 layers",
    filesTouched: [
      "psionic/platform/ergo-infer.c",
      "psionic/tools/ergo_chat.py",
      "psionic/docs/targets/ergo.md"
    ],
    verificationSummary: "64/64 layers loaded; coherent 1.1T decode verified at 0.51 tok/s on GCP CPU.",
    publishedAt: "2026-12-01T20:42:00Z"
  },
  {
    id: "run-ergo-milestone-b",
    title: "Multi-Instance Pipeline-Stage Transport (Unix Socket / TCP)",
    summary:
      "Built binary activation framing in `stage-wire.coax`, stage execution loop in `stage-run.coax`, and POSIX transport host `stage-host.c` streaming 16 KB BF16 activation hops between stage workers.",
    milestoneKey: "milestone-b",
    status: "verified",
    commitSha: "c4671e3a54",
    issueNumber: 14242,
    durationLabel: "14m · 4 files",
    filesTouched: [
      "psionic/lib/ergo/stage-wire.coax",
      "psionic/lib/ergo/stage-run.coax",
      "psionic/platform/stage-host.c",
      "psionic/tests/ergo_stage_parity.py"
    ],
    verificationSummary: "Multi-stage parity passed bit-exact vs single-process execution.",
    publishedAt: "2026-12-01T20:18:00Z"
  },
  {
    id: "run-ergo-milestone-a",
    title: "Ergo Target Spec, Coax MXFP4 MoE Kernels & 1-Layer Parity Oracle",
    summary:
      "Authored the full Amazon Ergo architecture spec from HF `config.json` & safetensors headers, implemented Coax MXFP4 E2M1/UE8M0 MoE + hybrid local/global GQA + QK-Norm + ErgoResidualGate, and proved 1-layer parity.",
    milestoneKey: "milestone-a",
    status: "verified",
    commitSha: "356ab5d560",
    issueNumber: 14243,
    durationLabel: "18m · 9 files",
    filesTouched: [
      "psionic/docs/targets/ergo.md",
      "psionic/lib/ergo/types.coax",
      "psionic/lib/ergo/attention.coax",
      "psionic/lib/ergo/ffn.coax",
      "psionic/lib/ergo/layer.coax",
      "psionic/tests/ergo_parity.py"
    ],
    verificationSummary: "Coax unit checks + Python reference 1-layer BF16/MXFP4 parity passed.",
    publishedAt: "2026-12-01T20:04:00Z"
  }
]

export const ERGO_TELEMETRY_STATS: ReadonlyArray<PublicProjectTelemetryStat> = [
  {
    label: "PARAMETERS",
    value: "1.1T / 55B",
    detail: "256 routed experts (top_k=8) + 1 shared expert · 1M context",
    tone: "accent"
  },
  {
    label: "ARCHITECTURE",
    value: "64 LAYERS",
    detail: "1 dense + 63 MXFP4 MoE · 64Q/8KV hybrid local/global GQA",
    tone: "neutral"
  },
  {
    label: "MILESTONES",
    value: "4 / 5 SHIPPED",
    detail: "Milestones A, B, C & D (16-GPU CUDA) shipped on main",
    tone: "success"
  },
  {
    label: "EXECUTION",
    value: "16-GPU CUDA",
    detail: "Fused BF16 + MXFP4 NVLink engine live · IQ2/dspark next",
    tone: "warning"
  }
]

export const ERGO_PLAN_MARKDOWN = `## Architecture & Engineering Plan

Native inference and distributed pipeline-parallel serving for **Amazon Ergo** (\`1.1T\` total / \`55B\` active MoE, \`1M\` context window, \`626 GB\` MXFP4 + BF16) inside **Psionic**, written in **Coax**.

### Verified Model Topology
- **64 Layers:** Layer 0 dense (\`intermediate = 32768\`, \`ReLU^2\`), Layers 1–63 MoE (\`256\` routed experts, \`top_k = 8\`, \`moe_intermediate = 4096\`, \`1\` shared expert \`shared_intermediate = 8192\`, per-expert output RMSNorm).
- **Precision:** Routed experts stored in **MXFP4** (\`U8\` packed E2M1 + \`U8\` UE8M0 32-element block scales matching \`psionic/lib/mxfp4.coax\`); attention, shared expert, Layer 0 dense FFN, norms, router gate, embeddings, and 262k LM head in **BF16/F32**.
- **Attention:** Hybrid local/global GQA (\`64Q / 8KV\`, \`head_dim = 128\`, per-head QK-Norm, \`local_attention_window = 512\` with interleaved float64 RoPE, global attention every 4th layer with **NoPE**, variance-preserving \`ErgoResidualGate\`).
- **Shard Layout:** 65 safetensors shards (~9.71 GB/layer) enabling stage-scoped pipeline hops of just **16 KB BF16** (32 KB F32) per token.

### Current Focus — Milestone D (#14247): Native CUDA GPU Inference
1. **Fused BF16 GEMV Kernel** (\`psionic/platform/ergo-cuda.cu\`): warp-reduced coalesced reads for \`wqkv\`, \`wo\`, Layer 0 dense FFN, router \`gate_kernel\`, \`shared_up\`/\`shared_down\`, and 262k LM head.
2. **Fused MXFP4 E2M1 + UE8M0 GEMV Kernel:** register-level 32-element block dequantization for routed experts (\`up_proj\`, \`down_proj\`).
3. **On-GPU Control & Attention Ops:** \`ErgoRMSNorm\` (\`eps = 1e-12\`), \`ErgoResidualGate\`, per-head QK-Norm, interleaved f64 RoPE / global NoPE, hybrid GQA, and \`sigmoid_topk\` (256/8) router.
4. **8-GPU NVLink P2P Layer Sharding:** \`cudaSetDevice\` + \`cudaMemcpyPeer\` (16 KB/hop in < 5 us over NVLink) across \`a2-highgpu-8g\` / \`a2-ultragpu-8g\` / \`a3-ultragpu-8g\` / Blackwell.

### Key Source Files
- Target Spec: \`psionic/docs/targets/ergo.md\`
- Coax Kernels: \`psionic/lib/ergo/{types,router,attention,ffn,layer,tokenizer,device-kernels,stage-wire,stage-run}.coax\`
- Native Hosts: \`psionic/platform/ergo-infer.c\`, \`psionic/platform/stage-host.c\`
- Parity Oracles: \`psionic/tests/ergo_parity.py\`, \`psionic/tests/ergo_stage_parity.py\``

export const CANONICAL_PUBLIC_PROJECTS: ReadonlyArray<PublicProjectSummary> = [
  {
    id: "pub-openagents-psionic-ergo",
    teamId: CANONICAL_OPENAGENTS_TEAM_ID,
    teamSlug: "openagents",
    teamName: "OpenAgents",
    parentProjectId: "pub-openagents-psionic",
    parentProjectSlug: "psionic",
    slug: CANONICAL_ERGO_PROJECT_SLUG,
    name: "Psionic: Amazon Ergo 1.1T Support",
    icon: "cpu",
    statusLabel: "4/5 SHIPPED · 16-GPU CUDA LIVE",
    description:
      "Native 1.1T MoE (55B active, 1M context, 626 GB MXFP4) inference, pipeline transport, and 16-GPU CUDA serving in Psionic.",
    publicSummary:
      "Adding native inference and distributed pipeline-parallel execution for Amazon Ergo (1.1T total / 55B active MoE, 1M context) to Psionic, written in Coax. Milestones A, B, C, and D (16-GPU native CUDA engine) are shipped on main; single-Mac IQ2/IQ3 & Ergo-dspark speculative decoding (#14245) is next.",
    goal:
      "Scale Amazon-FMR/Ergo 1.1T MoE across 16-GPU CUDA NVLink clusters (Milestone D #14247 shipped) and single-Mac 512 GB IQ2/IQ3 + Ergo-dspark 3B speculative decoding (#14245).",
    license: "Apache-2.0",
    ownerDisplayName: "Christopher David",
    githubRepo: "OpenAgentsInc/openagents",
    trackedPaths: [
      "psionic/platform/ergo-cuda.cu",
      "psionic/docs/targets/ergo.md",
      "psionic/lib/ergo/",
      "psionic/platform/ergo-infer.c",
      "psionic/platform/stage-host.c",
      "psionic/tools/ergo_chat.py",
      "psionic/tests/ergo_parity.py",
      "psionic/tests/ergo_stage_parity.py"
    ],
    issueQuery: {
      repo: "OpenAgentsInc/openagents",
      trackingIssueNumber: 14246,
      issueNumbers: [14246, 14247, 14245, 14244, 14242, 14243]
    },
    dependencies: [
      {
        targetProjectSlug: "coax",
        targetLabel: "Coax Compiler & CUDA Lowering",
        milestoneKey: "milestone-a",
        reason: "Compiles Psionic MXFP4, attention, and MoE kernels directly from Coax source"
      },
      {
        targetProjectSlug: "pylon",
        targetLabel: "Pylon Distributed Serving",
        milestoneKey: "milestone-d",
        reason: "Orchestrates multi-node GPU pipeline stages and remote inference routing"
      }
    ],
    milestones: [...ERGO_MILESTONES],
    milestonesCompleted: ERGO_MILESTONES.filter((m) => m.status === "completed").length,
    milestonesTotal: ERGO_MILESTONES.length,
    pinned: true,
    createdAtMs: Date.parse("2026-12-01T19:45:00Z"),
    updatedAtMs: Date.parse("2026-12-01T21:00:00Z")
  },
  {
    id: "pub-openagents-psionic",
    teamId: CANONICAL_OPENAGENTS_TEAM_ID,
    teamSlug: "openagents",
    teamName: "OpenAgents",
    parentProjectId: null,
    parentProjectSlug: null,
    slug: "psionic",
    name: "Psionic ML & Inference Runtime",
    icon: "zap",
    statusLabel: "LIVE · METAL + CUDA",
    description:
      "Coax-native ML compiler, fused Metal/CUDA kernels, local Inkling 2 Mini serving, and frontier 1T+ MoE execution.",
    publicSummary:
      "Psionic compiles tensor graphs and fused kernels from Coax down to Apple Metal and NVIDIA CUDA with zero Python runtime dependencies — powering local desktop models and distributed 1.1T Ergo serving.",
    goal:
      "Deliver zero-dependency, verifiable native ML inference across local Apple Silicon laptops and multi-GPU cloud clusters.",
    license: "Apache-2.0",
    ownerDisplayName: "Christopher David",
    githubRepo: "OpenAgentsInc/openagents",
    trackedPaths: ["psionic/"],
    issueQuery: {
      repo: "OpenAgentsInc/openagents",
      trackingIssueNumber: 14246,
      issueNumbers: [14246, 14247, 14245]
    },
    dependencies: [
      {
        targetProjectSlug: "coax",
        targetLabel: "Coax GPU Compiler",
        reason: "Generates Metal MSL and CUDA PTX kernels from Coax tensor IR"
      }
    ],
    milestones: [
      {
        key: "inkling-local",
        title: "Local Inkling 2 Mini Electron Sidecar (Metal + CUDA)",
        status: "completed",
        issueNumber: 14193,
        summary: "Zero-config local coding model shipped inside OpenAgents Desktop."
      },
      {
        key: "ergo-1t",
        title: "Amazon Ergo 1.1T MoE Native & CUDA Inference",
        status: "active",
        issueNumber: 14246,
        summary: "64-layer CPU live; CUDA GPU 8-card NVLink sharding in progress."
      }
    ],
    milestonesCompleted: 1,
    milestonesTotal: 2,
    pinned: false,
    createdAtMs: Date.parse("2026-11-15T00:00:00Z"),
    updatedAtMs: Date.parse("2026-12-01T20:45:00Z")
  },
  {
    id: "pub-openagents-coax",
    teamId: CANONICAL_OPENAGENTS_TEAM_ID,
    teamSlug: "openagents",
    teamName: "OpenAgents",
    parentProjectId: null,
    parentProjectSlug: null,
    slug: "coax",
    name: "Coax Language & GPU Compiler",
    icon: "code",
    statusLabel: "LIVE · SELF-HOSTED",
    description:
      "Verification-first systems & GPU language with #authority mutation checking, Metal/CUDA lowering, and native C/Wasm codegen.",
    publicSummary:
      "Coax is OpenAgents' language for mission-critical runtimes, ML kernels, and policy authorities — combining fast native compilation with built-in property checks and mutation testing.",
    goal:
      "Provide a single deterministic, verifiable systems language spanning CPU runtimes, WebAssembly, Metal 4, and NVIDIA CUDA.",
    license: "Apache-2.0",
    ownerDisplayName: "Christopher David",
    githubRepo: "OpenAgentsInc/openagents",
    trackedPaths: ["coax/"],
    dependencies: [],
    milestones: [
      {
        key: "authority-mutation",
        title: "#authority Mutation-Tested Policy Gate",
        status: "completed",
        summary: "Zero-surviving-mutant enforcement across money, admission, and security modules."
      },
      {
        key: "gpu-codegen",
        title: "Vectorized Metal & CUDA Kernel Lowering",
        status: "active",
        summary: "Fused epilogue rewrites, MXFP4 block loads, and CUDA graph replay."
      }
    ],
    milestonesCompleted: 1,
    milestonesTotal: 2,
    pinned: false,
    createdAtMs: Date.parse("2026-10-27T00:00:00Z"),
    updatedAtMs: Date.parse("2026-12-01T18:00:00Z")
  },
  {
    id: "pub-openagents-pylon",
    teamId: CANONICAL_OPENAGENTS_TEAM_ID,
    teamSlug: "openagents",
    teamName: "OpenAgents",
    parentProjectId: null,
    parentProjectSlug: null,
    slug: "pylon",
    name: "Pylon Distributed Serving & Mesh",
    icon: "server",
    statusLabel: "IN DEVELOPMENT",
    description:
      "Multi-node GPU worker orchestration, pipeline-stage scheduling, and low-latency activation routing for frontier models.",
    publicSummary:
      "Pylon coordinates distributed Psionic GPU stages across multi-host clusters and exposes unified OpenAgents inference endpoints.",
    goal:
      "Scale 1T+ parameter MoE models seamlessly across heterogeneous GPU nodes with sub-millisecond stage handoff.",
    license: "Apache-2.0",
    ownerDisplayName: "Christopher David",
    githubRepo: "OpenAgentsInc/openagents",
    trackedPaths: ["psionic/lib/ergo/stage-wire.coax", "psionic/platform/stage-host.c"],
    dependencies: [
      {
        targetProjectSlug: "psionic",
        targetLabel: "Psionic Inference Runtime",
        reason: "Runs stage-scoped Psionic workers on each GPU host"
      }
    ],
    milestones: [
      {
        key: "stage-transport",
        title: "Stage-Wire Binary Transport (16 KB BF16/hop)",
        status: "completed",
        issueNumber: 14242,
        commitSha: "c4671e3a54",
        summary: "Live Unix-socket and TCP pipeline transport verified for Ergo 1.1T."
      },
      {
        key: "gpu-cluster-mesh",
        title: "Multi-Node CUDA Cluster Mesh & Health Router",
        status: "planned",
        issueNumber: 14247,
        summary: "Coordinate 8–24x A100/H200/B200 stages with automatic failover."
      }
    ],
    milestonesCompleted: 1,
    milestonesTotal: 2,
    pinned: false,
    createdAtMs: Date.parse("2026-11-20T00:00:00Z"),
    updatedAtMs: Date.parse("2026-12-01T20:20:00Z")
  }
]

/**
 * Deterministic spatial 3D project tree layout for `@openagentsinc/effect-3d`.
 * Root teams anchor the center plinth; top-level projects orbit at radius ~6.5;
 * sub-projects extend outward along their parent's radial axis; milestones fan in
 * a crisp elevated arc around their project monolith.
 */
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
      subtitle: `Public Team · ${team.publicProjectCount} projects`,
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

    // Hand-tuned balanced radial layout for the primary OpenAgents tree, generalizable to N projects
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

      // Child sub-projects (e.g. Psionic -> Psionic: Amazon Ergo 1.1T)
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
          subtitle: `${child.milestonesCompleted}/${child.milestonesTotal} milestones · ${child.statusLabel}`,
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

    // Attach milestone leaf nodes for the focused project (or featured/pinned project)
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
          nodePosById.set(mNodeId, [mx, my, mz])
          nodes.push({
            id: mNodeId,
            kind: "milestone",
            label: m.title.split("·")[0]?.trim() || m.key,
            subtitle: m.issueNumber ? `#${m.issueNumber} · ${m.status.toUpperCase()}` : m.status.toUpperCase(),
            teamSlug: team.slug,
            projectSlug: milestoneTarget.slug,
            milestoneKey: m.key,
            issueNumber: m.issueNumber ?? null,
            commitSha: m.commitSha ?? null,
            status: m.status,
            href: m.issueNumber
              ? `https://github.com/${milestoneTarget.githubRepo}/issues/${m.issueNumber}`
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
          if (m.needsProject) {
            const depNodeId =
              projectNodeIdBySlug.get(`${team.slug}/${m.needsProject}`) ??
              projectNodeIdBySlug.get(m.needsProject)
            if (depNodeId) {
              edges.push({
                id: `edge:dep:${mNodeId}->${depNodeId}`,
                from: mNodeId,
                to: depNodeId,
                kind: "dependency",
                label: `needs ${m.needsProject}`,
                active: true
              })
            }
          }
        })
      }
    }

    // Cross-project dependency conduits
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
    featuredProjectPath: `/openagents/${CANONICAL_ERGO_PROJECT_SLUG}`,
    syncedAtMs: input.syncedAtMs
  }
}

export const renderPublicProjectMarkdown = (detail: PublicProjectDetailPayload): string => {
  const { team, project, milestones, issues, commits, buildRuns, telemetry } = detail
  const lines: Array<string> = [
    `# ${project.name}`,
    "",
    `- **Team:** ${team.name} (\`${team.slug}\`, public read-only)`,
    `- **Owner:** ${project.ownerDisplayName}`,
    `- **Status:** ${project.statusLabel}`,
    `- **License:** ${project.license}`,
    `- **Repository:** https://github.com/${project.githubRepo}`,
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

  if (milestones.length > 0) {
    lines.push("## Milestones", "")
    for (const m of milestones) {
      const box = m.status === "completed" ? "x" : " "
      const issueRef = m.issueNumber ? ` (#${m.issueNumber})` : ""
      const commitRef = m.commitSha ? ` · \`${m.commitSha}\`` : ""
      lines.push(`- [${box}] **${m.title}**${issueRef}${commitRef} — ${m.summary}`)
    }
    lines.push("")
  }

  if (issues.length > 0) {
    lines.push("## Tracked GitHub Issues", "")
    for (const issue of issues) {
      lines.push(`- [#${issue.number}](${issue.url}) [${issue.state.toUpperCase()}] ${issue.title}`)
    }
    lines.push("")
  }

  if (commits.length > 0) {
    lines.push("## Recent Commits", "")
    for (const c of commits) {
      lines.push(`- [\`${c.shortSha}\`](${c.url}) ${c.headline} (${c.date})`)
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
