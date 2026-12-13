import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { UiThemeMode } from "../contracts/index.ts"
import {
  formatMeshUsd,
  meshPrivacyTierLabel,
  MeshWorkspaceView,
  type MeshFleetDeviceItem,
  type MeshNetworkNodeMeta,
  type MeshPlaygroundModelOption,
  type MeshWorkspaceCoreTab
} from "../desktop-kit/MeshWorkspaceView.ts"
import {
  SplineGraphState,
  SPLINE_GRAPH_INITIAL_STATE,
  type SplineGraphEdge,
  type SplineGraphNode
} from "../SplineGraph.ts"

const ShowcaseTabInput = Schema.Literals([
  "earn",
  "network",
  "mesh",
  "playground",
  "forge",
  "api",
  "credits"
])
type ShowcaseTabInput = typeof ShowcaseTabInput.Type

const ShowcaseTab = Schema.Literals([
  "earn",
  "network",
  "playground",
  "forge",
  "api",
  "credits"
])
type ShowcaseTab = typeof ShowcaseTab.Type

const normalizeTab = (tab: ShowcaseTabInput | undefined): ShowcaseTab =>
  tab === undefined ? "earn" : tab === "mesh" ? "network" : tab

const MeshSubView = Schema.Literals(["graph", "dataflow", "swarm", "fleets"])
type MeshSubView = typeof MeshSubView.Type

const ForgeFilter = Schema.Literals(["all", "running", "done", "failed"])
type ForgeFilter = typeof ForgeFilter.Type

const PrivacyTier = Schema.Literals([
  "auto",
  "private",
  "hardened-os",
  "bare-metal",
  "tee"
])
type PrivacyTier = typeof PrivacyTier.Type

const EarnClassState = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  level: Schema.Number,
  metric: Schema.String,
  hint: Schema.String,
  enabled: Schema.Boolean
})
type EarnClassState = typeof EarnClassState.Type

const SwarmModelItem = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  size: Schema.String,
  seeders: Schema.Number,
  seeding: Schema.Boolean
})
type SwarmModelItem = typeof SwarmModelItem.Type

const ForgeJobItem = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  baseModel: Schema.String,
  mode: Schema.Literals(["Surgical LoRA", "JSONL Fine-Tune"]),
  status: Schema.Literals(["queued", "running", "done", "failed"]),
  tokens: Schema.String,
  epochs: Schema.Number,
  created: Schema.String,
  manifest: Schema.String
})
type ForgeJobItem = typeof ForgeJobItem.Type

const ActivityTick = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  summary: Schema.String,
  age: Schema.String,
  state: Schema.Literals(["done", "running", "waiting"]),
  receipt: Schema.String
})
type ActivityTick = typeof ActivityTick.Type

const ApiKeyState = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  prefix: Schema.String,
  minTier: PrivacyTier,
  lastUsedLabel: Schema.optional(Schema.String)
})
type ApiKeyState = typeof ApiKeyState.Type

const LedgerEntry = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  detail: Schema.String,
  amount: Schema.String,
  age: Schema.String
})
type LedgerEntry = typeof LedgerEntry.Type

const PLAYGROUND_MODELS: ReadonlyArray<MeshPlaygroundModelOption> = [
  { value: "Qwen4 32B Q4", label: "Qwen4 32B Q4" },
  { value: "DeepSeek V4.1 Flash", label: "DeepSeek V4.1 Flash" },
  { value: "Mistral Large 4", label: "Mistral Large 4" },
  { value: "Inkling 2 Loop", label: "Inkling 2 Loop" }
]

const INITIAL_CLASSES: ReadonlyArray<EarnClassState> = [
  {
    id: "pirate",
    label: "Pirate",
    level: 4,
    metric: "23 models seeded",
    hint: "Seeds verified open weights to nearby peers.",
    enabled: true
  },
  {
    id: "pylon",
    label: "Pylon",
    level: 3,
    metric: "Tier 2 (1.5×)",
    hint: "Serves private inference when your machine is idle.",
    enabled: true
  },
  {
    id: "wizard",
    label: "Wizard",
    level: 2,
    metric: "3 LoRAs forged",
    hint: "Runs scheduled fine-tuning and behavioral surgery.",
    enabled: true
  },
  {
    id: "rogue",
    label: "Rogue",
    level: 1,
    metric: "Sandboxed",
    hint: "Audits prompts and code inside an isolated VM.",
    enabled: false
  },
  {
    id: "builder",
    label: "Builder",
    level: 2,
    metric: "6 rebuild proofs",
    hint: "Verifies deterministic builds for mesh releases.",
    enabled: true
  }
]

const INITIAL_SWARM: ReadonlyArray<SwarmModelItem> = [
  { id: "qwen4-32b", name: "Qwen4 32B Q4", size: "19.4 GB", seeders: 64, seeding: true },
  { id: "deepseek-v41", name: "DeepSeek V4.1 Flash", size: "42.1 GB", seeders: 41, seeding: true },
  { id: "mistral-l4", name: "Mistral Large 4", size: "68.0 GB", seeders: 27, seeding: true },
  { id: "inkling-2", name: "Inkling 2 Loop", size: "4.8 GB", seeders: 89, seeding: true },
  { id: "surgery-coder", name: "Surgical LoRA Coder", size: "64 MB", seeders: 52, seeding: false }
]

const FLEET_DEVICES: ReadonlyArray<MeshFleetDeviceItem> = [
  {
    id: "fleet-rig-1",
    name: "Linux RTX LAN",
    detail: "nightly-v14.psig, 98.4% skipped",
    state: "semantic",
    tone: "ok"
  },
  {
    id: "fleet-rig-2",
    name: "Studio M5 Max",
    detail: "Direct UDP, WAN off",
    state: "semantic",
    tone: "ok"
  },
  {
    id: "fleet-manifest",
    name: "Signed manifest",
    detail: "364 tensors verified",
    state: "semantic",
    tone: "info"
  }
]

const INITIAL_FORGE_JOBS: ReadonlyArray<ForgeJobItem> = [
  {
    id: "ft_01k9a",
    name: "qwen4-repo-coder-v3",
    baseModel: "Qwen4 32B Q4",
    mode: "Surgical LoRA",
    status: "running",
    tokens: "1.4M",
    epochs: 3,
    created: "12m ago",
    manifest: "qwen4-repo-coder-v3.psig"
  },
  {
    id: "ft_01k8f",
    name: "support-triage-jsonl",
    baseModel: "Inkling 2 Loop",
    mode: "JSONL Fine-Tune",
    status: "done",
    tokens: "820K",
    epochs: 4,
    created: "2h ago",
    manifest: "support-triage-jsonl.psig"
  },
  {
    id: "ft_01k7c",
    name: "sql-guard-adapter",
    baseModel: "DeepSeek V4.1 Flash",
    mode: "Surgical LoRA",
    status: "done",
    tokens: "640K",
    epochs: 2,
    created: "Yesterday",
    manifest: "sql-guard-adapter.psig"
  },
  {
    id: "ft_01k6b",
    name: "legacy-ctx-probe",
    baseModel: "Mistral Large 4",
    mode: "JSONL Fine-Tune",
    status: "failed",
    tokens: "110K",
    epochs: 1,
    created: "2d ago",
    manifest: "none"
  }
]

const INITIAL_ACTIVITY: ReadonlyArray<ActivityTick> = [
  {
    id: "act-1",
    title: "Private inference",
    summary: "+$0.04, Tier 2",
    age: "2m",
    state: "done",
    receipt: "blind_usage: ok · audit: pass · local KV untouched"
  },
  {
    id: "act-2",
    title: "Seeding check",
    summary: "+40 XP, Qwen4 32B",
    age: "6m",
    state: "done",
    receipt: "challenge: verified · 16 KiB Merkle proof valid"
  },
  {
    id: "act-3",
    title: "Split stage",
    summary: "+$0.09, Stage 1/2",
    age: "11m",
    state: "done",
    receipt: "pool: dense_split · 2 stages · receipt settled"
  },
  {
    id: "act-4",
    title: "LoRA verify",
    summary: "+25 XP, Surgical LoRA",
    age: "19m",
    state: "done",
    receipt: "manifest: signed · parity gate 6 of 6 passed"
  }
]

const INITIAL_API_KEYS: ReadonlyArray<ApiKeyState> = [
  {
    id: "key-default",
    label: "Default key",
    prefix: "oa_live_8f4c2b",
    minTier: "hardened-os",
    lastUsedLabel: "2m ago"
  }
]

const INITIAL_LEDGER: ReadonlyArray<LedgerEntry> = [
  { id: "led-1", label: "Earn payout", detail: "Pylon verified turns", amount: "+$1.40", age: "Today" },
  { id: "led-2", label: "Mesh inference", detail: "Qwen4 32B · Confidential", amount: "-$0.18", age: "Today" },
  { id: "led-3", label: "Seeding quest", detail: "Pirate weekly credit", amount: "+$5.00", age: "Yesterday" },
  { id: "led-4", label: "Card top-up", detail: "Visa •••• 4242", amount: "+$20.00", age: "Dec 6" }
]

const MESH_NODES: ReadonlyArray<SplineGraphNode> = [
  { id: "local", label: "This Mac", ring: "current", kind: "person" },
  { id: "pylon-nyc", label: "Pylon NYC", ring: "ok", kind: "agent", group: "pylons" },
  { id: "pylon-sfo", label: "Pylon SFO", ring: "working", kind: "agent", group: "pylons" },
  { id: "stage-a", label: "Split Stage 1", ring: "info", kind: "agent", group: "pool" },
  { id: "stage-b", label: "Split Stage 2", ring: "info", kind: "agent", group: "pool" },
  { id: "seed-1", label: "Swarm Peer A", ring: "ok", kind: "thing", group: "swarm" },
  { id: "seed-2", label: "Swarm Peer B", ring: "ok", kind: "thing", group: "swarm" },
  { id: "lan-rig", label: "Linux RTX LAN", ring: "ok", kind: "thing", group: "fleet" }
]

const MESH_EDGES: ReadonlyArray<SplineGraphEdge> = [
  { from: "local", to: "pylon-nyc" },
  { from: "local", to: "pylon-sfo" },
  { from: "local", to: "stage-a" },
  { from: "stage-a", to: "stage-b" },
  { from: "local", to: "seed-1" },
  { from: "local", to: "seed-2" },
  { from: "local", to: "lan-rig" }
]

const NODE_META: Readonly<Record<string, MeshNetworkNodeMeta>> = {
  local: {
    id: "local",
    name: "This Mac",
    ringState: "person",
    bullets: ["Owner-first active", "Tier 2 · 1.5×", "23 models seeded"],
    summary: "Serves idle compute while reserving local chat cache.",
    actionLabel: "Check device",
    details: [
      { label: "Mode", value: "both_me_first" },
      { label: "Local KV reserve", value: "60%" },
      { label: "Attestation", value: "hardened-os" }
    ]
  },
  "pylon-nyc": {
    id: "pylon-nyc",
    name: "Pylon NYC",
    bullets: ["Tier 4 · 3.0×", "62 tok/s median", "Whole-request pool"],
    summary: "Verified confidential GPU node.",
    actionLabel: "Route here",
    details: [
      { label: "Attestation", value: "tee-gpu" },
      { label: "Model", value: "Qwen4 32B Q4" },
      { label: "Audit", value: "IR7 pass" }
    ]
  },
  "pylon-sfo": {
    id: "pylon-sfo",
    name: "Pylon SFO",
    bullets: ["Tier 3 · 2.25×", "Active turn", "Replicated failover"],
    summary: "Measured bare-metal appliance serving verified turns.",
    actionLabel: "Route here",
    details: [
      { label: "Attestation", value: "measured-bare-metal" },
      { label: "Latency", value: "38 ms" }
    ]
  },
  "stage-a": {
    id: "stage-a",
    name: "Split Stage 1",
    bullets: ["Dense split 1/2", "Layers 0 to 31", "Tier 2 verified"],
    summary: "First pipeline stage for 70B pooled inference.",
    actionLabel: "Inspect pool",
    details: [
      { label: "Product", value: "dense_split" },
      { label: "Peer", value: "Stage 2 linked" }
    ]
  },
  "stage-b": {
    id: "stage-b",
    name: "Split Stage 2",
    bullets: ["Dense split 2/2", "Layers 32 to 63", "Tier 2 verified"],
    summary: "Final stage returning encrypted token stream.",
    actionLabel: "Inspect pool",
    details: [
      { label: "Product", value: "dense_split" },
      { label: "Settlement", value: "Exact split" }
    ]
  },
  "seed-1": {
    id: "seed-1",
    name: "Swarm Peer A",
    bullets: ["Verified seeder", "48 MB/s upload", "64 peers online"],
    summary: "Distributes open weights over shared P2P mesh.",
    actionLabel: "Prefer peer",
    details: [
      { label: "Protocol", value: "BEP 52 Merkle" },
      { label: "Chunk check", value: "16 KiB" }
    ]
  },
  "seed-2": {
    id: "seed-2",
    name: "Swarm Peer B",
    bullets: ["Verified seeder", "31 MB/s upload", "Surgical LoRA host"],
    summary: "Seeds signed adapter overlays alongside base weights.",
    actionLabel: "Prefer peer",
    details: [
      { label: "Protocol", value: "BEP 52 Merkle" },
      { label: "Manifest", value: "Signed .psig" }
    ]
  },
  "lan-rig": {
    id: "lan-rig",
    name: "Linux RTX LAN",
    bullets: ["Air-gapped LAN", "2 tensors changed", "98.4% skipped"],
    summary: "Internal GPU node synced via signed tensor deltas.",
    actionLabel: "Sync delta",
    details: [
      { label: "Transport", value: "Direct UDP LAN" },
      { label: "Manifest", value: "nightly-v14.psig" },
      { label: "WAN egress", value: "Disabled" }
    ]
  }
}

export const UiGpuTopiaShowcaseProps = Schema.Struct({
  theme: Schema.optional(UiThemeMode),
  initialTab: Schema.optional(ShowcaseTabInput)
})
export type UiGpuTopiaShowcaseProps = typeof UiGpuTopiaShowcaseProps.Type

const UiGpuTopiaShowcaseModel = Schema.Struct({
  leftOpen: Schema.Boolean,
  nextSeq: Schema.Number,
  tab: ShowcaseTab,
  meshSubView: MeshSubView,
  earning: Schema.Boolean,
  balanceCents: Schema.Number,
  todayCents: Schema.Number,
  claimableCents: Schema.Number,
  overallLevel: Schema.Number,
  totalXp: Schema.Number,
  classes: Schema.Array(EarnClassState),
  expandedActivityId: Schema.NullOr(Schema.String),
  activity: Schema.Array(ActivityTick),
  graphState: SplineGraphState,
  graphDetailsOpen: Schema.Boolean,
  swarm: Schema.Array(SwarmModelItem),
  airgappedSynced: Schema.Boolean,
  // Playground
  pgModel: Schema.String,
  pgTier: PrivacyTier,
  pgTemp: Schema.Number,
  pgMaxTokens: Schema.Number,
  pgPrompt: Schema.String,
  pgOutput: Schema.String,
  pgRuns: Schema.Number,
  pgCodeOpen: Schema.Boolean,
  // Forge
  forgeFilter: ForgeFilter,
  forgeJobs: Schema.Array(ForgeJobItem),
  selectedJobId: Schema.String,
  newJobOpen: Schema.Boolean,
  newJobName: Schema.String,
  newJobMode: Schema.Literals(["Surgical LoRA", "JSONL Fine-Tune"]),
  // API Keys
  apiKeys: Schema.Array(ApiKeyState),
  newlyMintedSecret: Schema.NullOr(Schema.String),
  apiMinTier: PrivacyTier,
  // Credits
  ledger: Schema.Array(LedgerEntry),
  // Feedback toast
  notice: Schema.NullOr(Schema.String)
})

const UiGpuTopiaShowcaseMessage = UiSchema.TaggedEnum({
  ToggleLeft: {},
  SetTab: { tab: ShowcaseTab },
  SetMeshSubView: { sub: MeshSubView },
  ToggleEarning: {},
  ClaimRewards: {},
  ToggleClass: { id: Schema.String, checked: Schema.Boolean },
  ToggleActivity: { id: Schema.String },
  SetGraphState: { state: SplineGraphState },
  SetGraphDetailsOpen: { open: Schema.Boolean },
  TriggerNodeAction: { id: Schema.String },
  ToggleSwarmSeed: { id: Schema.String },
  RunAirgapDelta: {},
  SetPgModel: { value: Schema.String },
  SetPgTier: { value: PrivacyTier },
  SetPgTemp: { value: Schema.Number },
  SetPgMaxTokens: { value: Schema.Number },
  SetPgPrompt: { value: Schema.String },
  RunPlayground: {},
  TogglePgCode: {},
  SetForgeFilter: { filter: ForgeFilter },
  SelectForgeJob: { id: Schema.String },
  ToggleNewJob: {},
  SetNewJobName: { value: Schema.String },
  SetNewJobMode: { mode: Schema.Literals(["Surgical LoRA", "JSONL Fine-Tune"]) },
  CreateForgeJob: {},
  CreateApiKey: {},
  RotateApiKey: { id: Schema.String },
  RevokeApiKey: { id: Schema.String },
  DismissNewSecret: {},
  SetApiMinTier: { value: PrivacyTier },
  AddCredits: { cents: Schema.Number },
  DismissNotice: {}
})

/**
 * Interactive fixture wrapper around stateless `MeshWorkspaceView` for `/ui/gputopia`
 * and `/library/screens/model-mesh-reboot`, guaranteeing zero visual drift with `/mesh`.
 */
export const UiGpuTopiaShowcase = Html.component({
  name: "UiGpuTopiaShowcase",
  props: UiGpuTopiaShowcaseProps,
  model: UiGpuTopiaShowcaseModel,
  message: UiGpuTopiaShowcaseMessage
}).make({
  init: ({ props }) => ({
    leftOpen: true,
    nextSeq: 1,
    tab: normalizeTab(props.initialTab),
    meshSubView: "graph" as const,
    earning: true,
    balanceCents: 2450,
    todayCents: 420,
    claimableCents: 500,
    overallLevel: 6,
    totalXp: 1840,
    classes: [...INITIAL_CLASSES],
    expandedActivityId: null,
    activity: [...INITIAL_ACTIVITY],
    graphState: { ...SPLINE_GRAPH_INITIAL_STATE, selectedId: "pylon-nyc" },
    graphDetailsOpen: false,
    swarm: [...INITIAL_SWARM],
    airgappedSynced: false,
    pgModel: "Qwen4 32B Q4",
    pgTier: "hardened-os" as const,
    pgTemp: 0.7,
    pgMaxTokens: 1024,
    pgPrompt: "Summarize how owner-first scheduling protects local chat latency on a shared model mesh.",
    pgOutput:
      "Owner-first scheduling reserves 60% of local KV cache for your Desktop session and prioritizes local turns ahead of trusted and mesh traffic. Even under full remote saturation, local TTFT stays under 50 ms.",
    pgRuns: 1,
    pgCodeOpen: false,
    forgeFilter: "all" as const,
    forgeJobs: [...INITIAL_FORGE_JOBS],
    selectedJobId: "ft_01k9a",
    newJobOpen: false,
    newJobName: "nightly-support-lora",
    newJobMode: "Surgical LoRA" as const,
    apiKeys: [...INITIAL_API_KEYS],
    newlyMintedSecret: null,
    apiMinTier: "hardened-os" as const,
    ledger: [...INITIAL_LEDGER],
    notice: null
  }),
  update: {
    ToggleLeft: ($) => $.evolve({ leftOpen: !$.model.leftOpen }),
    SetTab: ($, { tab }) => $.evolve({ tab, notice: null }),
    SetMeshSubView: ($, { sub }) => $.evolve({ meshSubView: sub, notice: null }),
    ToggleEarning: ($) => {
      const next = !$.model.earning
      return $.evolve({
        earning: next,
        notice: next ? "Earning active in owner-first mode." : "Earning paused."
      })
    },
    ClaimRewards: ($) => {
      if ($.model.claimableCents <= 0) return $.model
      const claimed = $.model.claimableCents
      const seq = $.model.nextSeq
      return $.evolve({
        nextSeq: seq + 1,
        balanceCents: $.model.balanceCents + claimed,
        claimableCents: 0,
        ledger: [
          {
            id: `led-claim-${seq}`,
            label: "Reward claim",
            detail: "Verified XP credit grant",
            amount: `+${formatMeshUsd(claimed)}`,
            age: "Now"
          },
          ...$.model.ledger
        ],
        notice: `Added ${formatMeshUsd(claimed)} to your credits.`
      })
    },
    ToggleClass: ($, { id, checked }) =>
      $.evolve({
        classes: $.model.classes.map((item) =>
          item.id === id ? { ...item, enabled: checked } : item
        )
      }),
    ToggleActivity: ($, { id }) =>
      $.evolve({
        expandedActivityId: $.model.expandedActivityId === id ? null : id
      }),
    SetGraphState: ($, { state }) => $.evolve({ graphState: state, graphDetailsOpen: false }),
    SetGraphDetailsOpen: ($, { open }) => $.evolve({ graphDetailsOpen: open }),
    TriggerNodeAction: ($, { id }) => {
      const meta = NODE_META[id]
      return $.evolve({
        notice: meta?.actionLabel ? `${meta.actionLabel} queued for ${meta.name}.` : "Action queued."
      })
    },
    ToggleSwarmSeed: ($, { id }) =>
      $.evolve({
        swarm: $.model.swarm.map((item) =>
          item.id === id
            ? {
              ...item,
              seeding: !item.seeding,
              seeders: item.seeding ? Math.max(1, item.seeders - 1) : item.seeders + 1
            }
            : item
        )
      }),
    RunAirgapDelta: ($) =>
      $.evolve({
        airgappedSynced: true,
        notice: "Synced 2 changed tensors across LAN peers."
      }),
    SetPgModel: ($, { value }) => $.evolve({ pgModel: value }),
    SetPgTier: ($, { value }) => $.evolve({ pgTier: value }),
    SetPgTemp: ($, { value }) => $.evolve({ pgTemp: value }),
    SetPgMaxTokens: ($, { value }) => $.evolve({ pgMaxTokens: value }),
    SetPgPrompt: ($, { value }) => $.evolve({ pgPrompt: value }),
    RunPlayground: ($) => {
      const nextRuns = $.model.pgRuns + 1
      const nextBalance = Math.max(0, $.model.balanceCents - 2)
      return $.evolve({
        pgRuns: nextRuns,
        balanceCents: nextBalance,
        pgOutput:
          `[${$.model.pgModel} · ${meshPrivacyTierLabel($.model.pgTier)}] ` +
          `Verified blind turn #${nextRuns} completed in 1.1s (54 tok/s). ` +
          `Prompt sealed end-to-end, KV slot zeroed on completion, and signed usage receipt matched client count.`,
        ledger: [
          {
            id: `led-pg-${nextRuns}`,
            label: "Playground turn",
            detail: $.model.pgModel,
            amount: "-$0.02",
            age: "Now"
          },
          ...$.model.ledger
        ],
        notice: "Verified turn completed."
      })
    },
    TogglePgCode: ($) => $.evolve({ pgCodeOpen: !$.model.pgCodeOpen }),
    SetForgeFilter: ($, { filter }) => $.evolve({ forgeFilter: filter }),
    SelectForgeJob: ($, { id }) => $.evolve({ selectedJobId: id }),
    ToggleNewJob: ($) => $.evolve({ newJobOpen: !$.model.newJobOpen }),
    SetNewJobName: ($, { value }) => $.evolve({ newJobName: value }),
    SetNewJobMode: ($, { mode }) => $.evolve({ newJobMode: mode }),
    CreateForgeJob: ($) => {
      const clean = $.model.newJobName.trim() || "custom-mesh-adapter"
      const seq = $.model.nextSeq
      const id = `ft_${seq.toString(36).padStart(5, "0")}`
      const job: ForgeJobItem = {
        id,
        name: clean,
        baseModel: $.model.pgModel,
        mode: $.model.newJobMode,
        status: "running",
        tokens: "0",
        epochs: 3,
        created: "Just now",
        manifest: `${clean}.psig`
      }
      return $.evolve({
        nextSeq: seq + 1,
        forgeJobs: [job, ...$.model.forgeJobs],
        selectedJobId: id,
        newJobOpen: false,
        forgeFilter: "all" as const,
        notice: `Queued ${clean} on the mesh.`
      })
    },
    CreateApiKey: ($) => {
      const seq = $.model.nextSeq
      const suffix = seq.toString(16).padStart(8, "0")
      const secret = `oa_live_${suffix}c2b91e7a03d65f19c4b82e0d7`
      const nextKey: ApiKeyState = {
        id: `key-${seq.toString(36)}`,
        label: `Mesh key ${$.model.apiKeys.length + 1}`,
        prefix: secret.slice(0, 14),
        minTier: $.model.apiMinTier,
        lastUsedLabel: "Just now"
      }
      return $.evolve({
        nextSeq: seq + 1,
        apiKeys: [nextKey, ...$.model.apiKeys],
        newlyMintedSecret: secret,
        notice: "Created secret key."
      })
    },
    RotateApiKey: ($, { id }) => {
      const seq = $.model.nextSeq
      const suffix = seq.toString(16).padStart(8, "0")
      const secret = `oa_live_${suffix}c2b91e7a03d65f19c4b82e0d7`
      return $.evolve({
        nextSeq: seq + 1,
        apiKeys: $.model.apiKeys.map((k) =>
          k.id === id ? { ...k, prefix: secret.slice(0, 14), lastUsedLabel: "Just now" } : k
        ),
        newlyMintedSecret: secret,
        notice: "Rotated secret key. Previous key revoked."
      })
    },
    RevokeApiKey: ($, { id }) =>
      $.evolve({
        apiKeys: $.model.apiKeys.filter((k) => k.id !== id),
        notice: "Revoked secret key."
      }),
    DismissNewSecret: ($) => $.evolve({ newlyMintedSecret: null }),
    SetApiMinTier: ($, { value }) =>
      $.evolve({ apiMinTier: value, notice: "Updated minimum privacy tier." }),
    AddCredits: ($, { cents }) => {
      const seq = $.model.nextSeq
      return $.evolve({
        nextSeq: seq + 1,
        balanceCents: $.model.balanceCents + cents,
        ledger: [
          {
            id: `led-topup-${seq}`,
            label: "Card top-up",
            detail: "Visa •••• 4242",
            amount: `+${formatMeshUsd(cents)}`,
            age: "Now"
          },
          ...$.model.ledger
        ],
        notice: `Added ${formatMeshUsd(cents)} to credits.`
      })
    },
    DismissNotice: ($) => $.evolve({ notice: null })
  },
  view: (h, model) => {
    const seedingCount = model.swarm.filter((m) => m.seeding).length

    return MeshWorkspaceView(h, {
      testId: "ui-gputopia-showcase",
      authenticated: true,
      leftOpen: model.leftOpen,
      onToggleLeft: UiGpuTopiaShowcaseMessage.ToggleLeft(),
      tab: model.tab,
      onTabChange: (tab) =>
        UiGpuTopiaShowcaseMessage.SetTab({
          tab: (tab === "wallet" ? "credits" : tab) as MeshWorkspaceCoreTab
        }),
      onlineNodes: 148,
      balanceCents: model.balanceCents,
      earning: model.earning,
      notice: model.notice,
      onDismissNotice: UiGpuTopiaShowcaseMessage.DismissNotice(),
      earn: {
        earning: model.earning,
        todayCents: model.todayCents,
        tierLabel: "Tier 2 · 1.5×",
        claimableCents: model.claimableCents,
        overallLevel: model.overallLevel,
        totalXp: model.totalXp,
        seedingModelsCount: seedingCount,
        onlineNodes: 148,
        classes: model.classes,
        activity: model.activity,
        expandedActivityId: model.expandedActivityId,
        onToggleEarning: UiGpuTopiaShowcaseMessage.ToggleEarning(),
        onClaimRewards: UiGpuTopiaShowcaseMessage.ClaimRewards(),
        onToggleClass: (id, checked) => UiGpuTopiaShowcaseMessage.ToggleClass({ id, checked }),
        onToggleActivity: (id) => UiGpuTopiaShowcaseMessage.ToggleActivity({ id })
      },
      network: {
        subView: model.meshSubView,
        onSubViewChange: (sub) => UiGpuTopiaShowcaseMessage.SetMeshSubView({ sub }),
        summaryPrimary: "8 peers",
        summaryMuted: "4 pooled modes",
        nodes: MESH_NODES,
        edges: MESH_EDGES,
        rootId: "local",
        running: model.earning,
        graphState: model.graphState,
        graphDetailsOpen: model.graphDetailsOpen,
        nodeMeta: NODE_META,
        onGraphStateChange: (state) => UiGpuTopiaShowcaseMessage.SetGraphState({ state }),
        onGraphDetailsOpenChange: (open) => UiGpuTopiaShowcaseMessage.SetGraphDetailsOpen({ open }),
        onNodeAction: (id) => UiGpuTopiaShowcaseMessage.TriggerNodeAction({ id }),
        swarm: model.swarm,
        swarmCanSeed: true,
        onToggleSwarmSeed: (id) => UiGpuTopiaShowcaseMessage.ToggleSwarmSeed({ id }),
        fleetTitle: "Air-gapped LAN",
        fleetStatusMuted: model.airgappedSynced ? "Up to date" : "2 tensors changed",
        fleetSynced: model.airgappedSynced,
        onSyncFleet: UiGpuTopiaShowcaseMessage.RunAirgapDelta(),
        fleetDevices: FLEET_DEVICES
      },
      playground: {
        models: PLAYGROUND_MODELS,
        model: model.pgModel,
        tier: model.pgTier,
        temperature: model.pgTemp,
        maxTokens: model.pgMaxTokens,
        prompt: model.pgPrompt,
        output: model.pgOutput,
        telemetrySummary: "54 tok/s, $0.02",
        codeOpen: model.pgCodeOpen,
        onModelChange: (value) => UiGpuTopiaShowcaseMessage.SetPgModel({ value }),
        onTierChange: (value) => UiGpuTopiaShowcaseMessage.SetPgTier({ value }),
        onTemperatureChange: (value) => UiGpuTopiaShowcaseMessage.SetPgTemp({ value }),
        onMaxTokensChange: (value) => UiGpuTopiaShowcaseMessage.SetPgMaxTokens({ value }),
        onPromptChange: (value) => UiGpuTopiaShowcaseMessage.SetPgPrompt({ value }),
        onRun: UiGpuTopiaShowcaseMessage.RunPlayground(),
        onToggleCode: UiGpuTopiaShowcaseMessage.TogglePgCode()
      },
      forge: {
        filter: model.forgeFilter,
        jobs: model.forgeJobs,
        selectedJobId: model.selectedJobId,
        newJobOpen: model.newJobOpen,
        newJobName: model.newJobName,
        newJobMode: model.newJobMode,
        onFilterChange: (filter) => UiGpuTopiaShowcaseMessage.SetForgeFilter({ filter }),
        onSelectJob: (id) => UiGpuTopiaShowcaseMessage.SelectForgeJob({ id }),
        onToggleNewJob: UiGpuTopiaShowcaseMessage.ToggleNewJob(),
        onNewJobNameChange: (value) => UiGpuTopiaShowcaseMessage.SetNewJobName({ value }),
        onNewJobModeChange: (mode) => UiGpuTopiaShowcaseMessage.SetNewJobMode({ mode }),
        onCreateJob: UiGpuTopiaShowcaseMessage.CreateForgeJob(),
        onTestJob: () => UiGpuTopiaShowcaseMessage.SetTab({ tab: "playground" })
      },
      api: {
        baseUrl: "https://openagents.com/api/v1",
        keys: model.apiKeys,
        newlyMintedKey: model.newlyMintedSecret !== null
          ? { secret: model.newlyMintedSecret }
          : null,
        defaultMinTier: model.apiMinTier,
        sdkModelId: model.pgModel,
        onCreateKey: UiGpuTopiaShowcaseMessage.CreateApiKey(),
        onRotateKey: (id) => UiGpuTopiaShowcaseMessage.RotateApiKey({ id }),
        onRevokeKey: (id) => UiGpuTopiaShowcaseMessage.RevokeApiKey({ id }),
        onDefaultMinTierChange: (value) => UiGpuTopiaShowcaseMessage.SetApiMinTier({ value }),
        onDismissNewlyMintedKey: UiGpuTopiaShowcaseMessage.DismissNewSecret()
      },
      credits: {
        balanceCents: model.balanceCents,
        paymentMethod: {
          label: "Visa •••• 4242",
          detail: "Default card"
        },
        ledger: model.ledger,
        onAddCredits: (cents) => UiGpuTopiaShowcaseMessage.AddCredits({ cents })
      }
    })
  }
})
