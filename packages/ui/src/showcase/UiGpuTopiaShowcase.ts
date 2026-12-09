import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { UiThemeMode } from "../contracts/index.ts"
import { ExecutionRail, type RailStep } from "../ExecutionRail.ts"
import {
  Alert,
  Button,
  CodeBlock,
  InlinePair,
  Input,
  RingGlyph,
  Row,
  RowList,
  SegmentedControl,
  Select,
  Slider,
  Switch,
  Textarea
} from "../primitives/index.ts"
import {
  SplineGraph,
  SplineGraphInspector,
  SplineGraphState,
  SPLINE_GRAPH_INITIAL_STATE,
  type SplineGraphEdge,
  type SplineGraphNode
} from "../SplineGraph.ts"
import { SettingsSection } from "../workbench/SettingsSection.ts"

const MeshTab = Schema.Literals(["earn", "mesh", "playground", "forge", "api", "credits"])
type MeshTab = typeof MeshTab.Type

const MeshSubView = Schema.Literals(["graph", "swarm", "fleets"])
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
  status: Schema.Literals(["running", "done", "failed"]),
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

const LedgerEntry = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  detail: Schema.String,
  amount: Schema.String,
  age: Schema.String
})
type LedgerEntry = typeof LedgerEntry.Type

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

const NODE_META: Readonly<
  Record<
    string,
    {
      readonly name: string
      readonly bullets: readonly [string, string, string]
      readonly summary: string
      readonly actionLabel: string
      readonly details: ReadonlyArray<{ readonly label: string; readonly value: string }>
    }
  >
> = {
  local: {
    name: "This Mac",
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

const formatUsd = (cents: number): string => `$${(cents / 100).toFixed(2)}`

const privacyTierLabel = (tier: PrivacyTier): string => {
  switch (tier) {
    case "auto":
      return "Auto mesh"
    case "private":
      return "Private fleet"
    case "hardened-os":
      return "Tier 2 Hardened OS"
    case "bare-metal":
      return "Tier 3 Bare metal"
    case "tee":
      return "Tier 4 Confidential GPU"
  }
}

export const UiGpuTopiaShowcaseProps = Schema.Struct({
  theme: Schema.optional(UiThemeMode),
  initialTab: Schema.optional(MeshTab)
})
export type UiGpuTopiaShowcaseProps = typeof UiGpuTopiaShowcaseProps.Type

const UiGpuTopiaShowcaseModel = Schema.Struct({
  tab: MeshTab,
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
  apiKey: Schema.String,
  apiKeyRevealed: Schema.Boolean,
  apiMinTier: PrivacyTier,
  // Credits
  ledger: Schema.Array(LedgerEntry),
  // Feedback toast
  notice: Schema.NullOr(Schema.String)
})

const UiGpuTopiaShowcaseMessage = UiSchema.TaggedEnum({
  SetTab: { tab: MeshTab },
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
  ToggleRevealKey: {},
  RotateApiKey: {},
  SetApiMinTier: { value: PrivacyTier },
  AddCredits: { cents: Schema.Number },
  DismissNotice: {}
})

export const UiGpuTopiaShowcase = Html.component({
  name: "UiGpuTopiaShowcase",
  props: UiGpuTopiaShowcaseProps,
  model: UiGpuTopiaShowcaseModel,
  message: UiGpuTopiaShowcaseMessage
}).make({
  init: ({ props }) => ({
    tab: props.initialTab ?? "earn",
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
    apiKey: "oa_live_8f4c2b91e7a03d65f19c4b82e0d7a319",
    apiKeyRevealed: false,
    apiMinTier: "hardened-os" as const,
    ledger: [...INITIAL_LEDGER],
    notice: null
  }),
  update: {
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
      return $.evolve({
        balanceCents: $.model.balanceCents + claimed,
        claimableCents: 0,
        ledger: [
          {
            id: `led-claim-${Date.now()}`,
            label: "Reward claim",
            detail: "Verified XP credit grant",
            amount: `+${formatUsd(claimed)}`,
            age: "Now"
          },
          ...$.model.ledger
        ],
        notice: `Added ${formatUsd(claimed)} to your credits.`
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
        notice: meta ? `${meta.actionLabel} queued for ${meta.name}.` : "Action queued."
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
          `[${$.model.pgModel} · ${privacyTierLabel($.model.pgTier)}] ` +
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
      const id = `ft_${Date.now().toString(36).slice(-5)}`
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
        forgeJobs: [job, ...$.model.forgeJobs],
        selectedJobId: id,
        newJobOpen: false,
        forgeFilter: "all" as const,
        notice: `Queued ${clean} on the mesh.`
      })
    },
    ToggleRevealKey: ($) => $.evolve({ apiKeyRevealed: !$.model.apiKeyRevealed }),
    RotateApiKey: ($) => {
      const suffix = Math.random().toString(16).slice(2, 10)
      return $.evolve({
        apiKey: `oa_live_${suffix}c2b91e7a03d65f19c4b82e0d7`,
        apiKeyRevealed: true,
        notice: "Rotated secret key. Previous key revoked."
      })
    },
    SetApiMinTier: ($, { value }) =>
      $.evolve({ apiMinTier: value, notice: "Updated minimum privacy tier." }),
    AddCredits: ($, { cents }) =>
      $.evolve({
        balanceCents: $.model.balanceCents + cents,
        ledger: [
          {
            id: `led-topup-${Date.now()}`,
            label: "Card top-up",
            detail: "Visa •••• 4242",
            amount: `+${formatUsd(cents)}`,
            age: "Now"
          },
          ...$.model.ledger
        ],
        notice: `Added ${formatUsd(cents)} to credits.`
      }),
    DismissNotice: ($) => $.evolve({ notice: null })
  },
  view: (h, model) => {
    const activeClasses = model.classes.filter((c) => c.enabled).length
    const seedingCount = model.swarm.filter((m) => m.seeding).length

    const renderEarnView = () => {
      const items: ReadonlyArray<RailStep<typeof UiGpuTopiaShowcaseMessage.Type>> = model.activity.map(
        (tick) => ({
          id: tick.id,
          title: tick.title,
          state: tick.state,
          summary: `${tick.summary} · ${tick.age}`,
          expanded: model.expandedActivityId === tick.id,
          details: h.div
            .style({
              fontFamily: "var(--font-mono, ui-monospace, monospace)",
              fontSize: "12px",
              color: "var(--oa-ink-muted, #78787e)",
              padding: "6px 0"
            })
            .children(tick.receipt)
        })
      )

      return h.div
        .style({
          maxWidth: "640px",
          width: "100%",
          margin: "0 auto",
          padding: "32px 24px 64px",
          display: "flex",
          flexDirection: "column",
          gap: "28px"
        })
        .children(
          // Hero control strip (compact, zero prose)
          h.div
            .style({
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "16px",
              paddingBottom: "20px",
              borderBottom: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))"
            })
            .children(
              h.div
                .style({ display: "flex", alignItems: "center", gap: "12px", minWidth: "0" })
                .children(
                  RingGlyph(h, {
                    state: model.earning ? "working" : "idle",
                    size: 14,
                    label: model.earning ? "Earning" : "Paused"
                  }),
                  InlinePair(h, {
                    primary: model.earning ? "Earning" : "Paused",
                    muted: `Owner-first, ${activeClasses} classes`,
                    separator: "·",
                    size: "body"
                  })
                ),
              h.div.style({ display: "flex", alignItems: "center", gap: "8px" }).children(
                model.claimableCents > 0
                  ? Button(h, {
                    size: "sm",
                    variant: "outline",
                    color: "secondary",
                    onClick: UiGpuTopiaShowcaseMessage.ClaimRewards(),
                    children: `Claim ${formatUsd(model.claimableCents)}`
                  })
                  : null,
                Button(h, {
                  size: "sm",
                  variant: "solid",
                  color: "primary",
                  onClick: UiGpuTopiaShowcaseMessage.ToggleEarning(),
                  children: model.earning ? "Pause" : "Start earning"
                })
              )
            ),
          // Compact 3-tile metrics strip (each tile <= 200px, label & value close together)
          h.div
            .style({
              display: "grid",
              gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
              gap: "12px"
            })
            .children(
              ...[
                { label: "Today", value: formatUsd(model.todayCents), sub: "Tier 2 · 1.5×" },
                { label: "Level", value: `Lv ${model.overallLevel}`, sub: `${model.totalXp} XP` },
                { label: "Swarm", value: `${seedingCount} models`, sub: "148 online" }
              ].map((tile) =>
                h.div
                  .key(tile.label)
                  .style({
                    background: "var(--oa-surface-1, #0e0e11)",
                    border: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))",
                    borderRadius: "12px",
                    padding: "14px 16px",
                    display: "flex",
                    flexDirection: "column",
                    gap: "4px"
                  })
                  .children(
                    h.span
                      .style({
                        fontSize: "12px",
                        color: "var(--oa-ink-muted, #78787e)"
                      })
                      .children(tile.label),
                    h.span
                      .style({
                        fontSize: "20px",
                        fontWeight: "500",
                        fontVariantNumeric: "tabular-nums",
                        color: "var(--oa-ink-primary, #f5f5f7)"
                      })
                      .children(tile.value),
                    h.span
                      .style({
                        fontSize: "12px",
                        color: "var(--oa-ink-muted, #78787e)"
                      })
                      .children(tile.sub)
                  )
              )
            ),
          // 5-Class toggles inside 640px measure
          SettingsSection(h, {
            title: "Workloads",
            rows: model.classes.map((item) =>
              Row(h, {
                key: item.id,
                size: "settings",
                ring: {
                  state: item.enabled && model.earning ? "semantic" : "idle",
                  tone: "ok",
                  size: 10,
                  decorative: true
                },
                pair: {
                  primary: item.label,
                  muted: `Lv ${item.level}, ${item.metric}`,
                  separator: "·"
                },
                hint: { id: `hint-${item.id}`, sentence: item.hint },
                control: Switch(h, {
                  checked: item.enabled,
                  ariaLabel: item.label,
                  onCheckedChange: (checked) =>
                    UiGpuTopiaShowcaseMessage.ToggleClass({ id: item.id, checked })
                })
              })
            )
          }),
          // Live activity rail (reboot of GPUtopia activity-feed)
          SettingsSection(h, {
            title: "Activity",
            rows: [],
            after: [
              ExecutionRail(h, {
                items,
                label: "Recent payouts",
                onToggle: (id) => UiGpuTopiaShowcaseMessage.ToggleActivity({ id })
              })
            ]
          })
        )
    }

    const renderMeshView = () => {
      const selectedId = model.graphState.selectedId
      const selectedMeta = selectedId ? NODE_META[selectedId] : undefined

      return h.div
        .style({
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column"
        })
        .children(
          h.div
            .style({
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "14px 24px",
              borderBottom: "1px solid var(--oa-hairline-subtle, rgba(255,255,255,0.05))"
            })
            .children(
              SegmentedControl(h, {
                key: "mesh-subview",
                value: model.meshSubView,
                size: "sm",
                ariaLabel: "Mesh view",
                options: [
                  { value: "graph", label: "Graph" },
                  { value: "swarm", label: "Swarm" },
                  { value: "fleets", label: "Fleets" }
                ],
                onChange: (value) =>
                  UiGpuTopiaShowcaseMessage.SetMeshSubView({ sub: value as MeshSubView })
              }),
              InlinePair(h, {
                primary: "8 peers",
                muted: "4 pooled modes",
                separator: "·"
              })
            ),
          model.meshSubView === "graph"
            ? h.div
              .style({
                flex: "1",
                minHeight: "520px",
                padding: "16px 24px",
                display: "flex"
              })
              .children(
                SplineGraph(h, {
                  label: "Model Mesh",
                  nodes: MESH_NODES,
                  edges: MESH_EDGES,
                  rootId: "local",
                  layout: "radial",
                  running: model.earning,
                  state: model.graphState,
                  onState: (state) => UiGpuTopiaShowcaseMessage.SetGraphState({ state }),
                  inspector: selectedId && selectedMeta
                    ? SplineGraphInspector(h, {
                      key: `inspect-${selectedId}`,
                      card: {
                        name: selectedMeta.name,
                        ring: {
                          state: selectedId === "local" ? "person" : "semantic",
                          tone: "ok",
                          size: 12
                        },
                        bullets: selectedMeta.bullets,
                        summary: selectedMeta.summary,
                        action: {
                          label: selectedMeta.actionLabel,
                          onPress: UiGpuTopiaShowcaseMessage.TriggerNodeAction({ id: selectedId })
                        }
                      },
                      details: selectedMeta.details,
                      detailsOpen: model.graphDetailsOpen,
                      onDetailsOpen: (open) =>
                        UiGpuTopiaShowcaseMessage.SetGraphDetailsOpen({ open })
                    })
                    : undefined
                })
              )
            : model.meshSubView === "swarm"
              ? h.div
                .style({
                  maxWidth: "640px",
                  width: "100%",
                  margin: "0 auto",
                  padding: "28px 24px"
                })
                .children(
                  SettingsSection(h, {
                    title: "Pinned models",
                    rows: model.swarm.map((item) =>
                      Row(h, {
                        key: item.id,
                        size: "settings",
                        ring: {
                          state: item.seeding ? "semantic" : "idle",
                          tone: "ok",
                          size: 10,
                          decorative: true
                        },
                        pair: {
                          primary: item.name,
                          muted: `${item.size}, ${item.seeders} seeders`,
                          separator: "·"
                        },
                        control: Button(h, {
                          size: "xs",
                          variant: "ghost",
                          color: "secondary",
                          onClick: UiGpuTopiaShowcaseMessage.ToggleSwarmSeed({ id: item.id }),
                          children: item.seeding ? "Seeding" : "Seed"
                        })
                      })
                    )
                  })
                )
              : h.div
                .style({
                  maxWidth: "640px",
                  width: "100%",
                  margin: "0 auto",
                  padding: "28px 24px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "24px"
                })
                .children(
                  h.div
                    .style({
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingBottom: "16px",
                      borderBottom: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))"
                    })
                    .children(
                      InlinePair(h, {
                        primary: "Air-gapped LAN",
                        muted: model.airgappedSynced ? "Up to date" : "2 tensors changed",
                        separator: "·",
                        size: "body"
                      }),
                      Button(h, {
                        size: "sm",
                        variant: "solid",
                        color: "primary",
                        onClick: UiGpuTopiaShowcaseMessage.RunAirgapDelta(),
                        children: model.airgappedSynced ? "Verified" : "Sync delta"
                      })
                    ),
                  SettingsSection(h, {
                    title: "Private fleet",
                    rows: [
                      Row(h, {
                        key: "fleet-rig-1",
                        size: "settings",
                        ring: { state: "semantic", tone: "ok", size: 10, decorative: true },
                        pair: {
                          primary: "Linux RTX LAN",
                          muted: "nightly-v14.psig, 98.4% skipped",
                          separator: "·"
                        }
                      }),
                      Row(h, {
                        key: "fleet-rig-2",
                        size: "settings",
                        ring: { state: "semantic", tone: "ok", size: 10, decorative: true },
                        pair: {
                          primary: "Studio M5 Max",
                          muted: "Direct UDP, WAN off",
                          separator: "·"
                        }
                      }),
                      Row(h, {
                        key: "fleet-manifest",
                        size: "settings",
                        ring: { state: "semantic", tone: "info", size: 10, decorative: true },
                        pair: {
                          primary: "Signed manifest",
                          muted: "364 tensors verified",
                          separator: "·"
                        }
                      })
                    ]
                  })
                )
        )
    }

    const renderPlaygroundView = () => {
      const curlSnippet =
        `curl https://openagents.com/api/v1/chat/completions \\\n` +
        `  -H "Authorization: Bearer $OPENAGENTS_API_KEY" \\\n` +
        `  -H "Content-Type: application/json" \\\n` +
        `  -d '{\n` +
        `    "model": "${model.pgModel}@tier:${model.pgTier}",\n` +
        `    "temperature": ${model.pgTemp},\n` +
        `    "max_tokens": ${model.pgMaxTokens},\n` +
        `    "messages": [{"role": "user", "content": "${model.pgPrompt.slice(0, 64)}"}]\n` +
        `  }'`

      return h.div
        .style({
          maxWidth: "1080px",
          width: "100%",
          margin: "0 auto",
          padding: "24px",
          display: "grid",
          gridTemplateColumns: "minmax(0, 1fr) 280px",
          gap: "24px",
          alignItems: "start"
        })
        .children(
          // Left: Prompt + Output canvas
          h.div.style({ display: "flex", flexDirection: "column", gap: "16px" }).children(
            h.div
              .style({
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between"
              })
              .children(
                InlinePair(h, {
                  primary: model.pgModel,
                  muted: privacyTierLabel(model.pgTier),
                  separator: "·",
                  size: "body"
                }),
                h.div.style({ display: "flex", gap: "8px" }).children(
                  Button(h, {
                    size: "sm",
                    variant: "ghost",
                    color: "secondary",
                    onClick: UiGpuTopiaShowcaseMessage.TogglePgCode(),
                    children: model.pgCodeOpen ? "Hide code" : "Code"
                  }),
                  Button(h, {
                    size: "sm",
                    variant: "solid",
                    color: "primary",
                    onClick: UiGpuTopiaShowcaseMessage.RunPlayground(),
                    children: "Run"
                  })
                )
              ),
            Textarea(h, {
              value: model.pgPrompt,
              rows: 5,
              placeholder: "Enter prompt...",
              onInput: (value) => UiGpuTopiaShowcaseMessage.SetPgPrompt({ value })
            }),
            h.div
              .style({
                background: "var(--oa-surface-1, #0e0e11)",
                border: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))",
                borderRadius: "12px",
                padding: "16px",
                display: "flex",
                flexDirection: "column",
                gap: "12px"
              })
              .children(
                h.div
                  .style({
                    display: "flex",
                    alignItems: "center",
                    gap: "8px"
                  })
                  .children(
                    RingGlyph(h, { state: "semantic", tone: "ok", size: 10, decorative: true }),
                    InlinePair(h, {
                      primary: "Verified response",
                      muted: "54 tok/s, $0.02",
                      separator: "·"
                    })
                  ),
                h.p
                  .style({
                    margin: "0",
                    fontSize: "14px",
                    lineHeight: "22px",
                    color: "var(--oa-ink-body, #a1a1a6)"
                  })
                  .children(model.pgOutput)
              ),
            model.pgCodeOpen
              ? CodeBlock(h, {
                language: "bash",
                code: curlSnippet,
                keyPrefix: "pg-curl"
              })
              : null
          ),
          // Right: Compact parameter rail (280px)
          h.div
            .style({
              background: "var(--oa-surface-0, #09090b)",
              border: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))",
              borderRadius: "12px",
              padding: "16px",
              display: "flex",
              flexDirection: "column",
              gap: "16px"
            })
            .children(
              h.div.style({ display: "flex", flexDirection: "column", gap: "6px" }).children(
                h.span
                  .style({ fontSize: "12px", color: "var(--oa-ink-muted, #78787e)" })
                  .children("Model"),
                Select(h, {
                  key: "pg-model",
                  props: {
                    value: model.pgModel,
                    size: "sm",
                    block: true,
                    ariaLabel: "Model",
                    items: [
                      { value: "Qwen4 32B Q4", label: "Qwen4 32B Q4" },
                      { value: "DeepSeek V4.1 Flash", label: "DeepSeek V4.1 Flash" },
                      { value: "Mistral Large 4", label: "Mistral Large 4" },
                      { value: "Inkling 2 Loop", label: "Inkling 2 Loop" }
                    ]
                  },
                  onEmit: {
                    Picked: ({ value }) => UiGpuTopiaShowcaseMessage.SetPgModel({ value })
                  }
                })
              ),
              h.div.style({ display: "flex", flexDirection: "column", gap: "6px" }).children(
                h.span
                  .style({ fontSize: "12px", color: "var(--oa-ink-muted, #78787e)" })
                  .children("Privacy tier"),
                Select(h, {
                  key: "pg-tier",
                  props: {
                    value: model.pgTier,
                    size: "sm",
                    block: true,
                    ariaLabel: "Privacy tier",
                    items: [
                      { value: "auto", label: "Auto mesh" },
                      { value: "private", label: "Private fleet" },
                      { value: "hardened-os", label: "Tier 2 · Hardened OS" },
                      { value: "bare-metal", label: "Tier 3 · Bare metal" },
                      { value: "tee", label: "Tier 4 · Confidential GPU" }
                    ]
                  },
                  onEmit: {
                    Picked: ({ value }) =>
                      UiGpuTopiaShowcaseMessage.SetPgTier({ value: value as PrivacyTier })
                  }
                })
              ),
              Slider(h, {
                key: "pg-temp",
                label: "Temperature",
                value: model.pgTemp,
                min: 0,
                max: 1.5,
                step: 0.1,
                onChange: (value) => UiGpuTopiaShowcaseMessage.SetPgTemp({ value })
              }),
              Slider(h, {
                key: "pg-max-tokens",
                label: "Max tokens",
                value: model.pgMaxTokens,
                min: 128,
                max: 4096,
                step: 128,
                onChange: (value) => UiGpuTopiaShowcaseMessage.SetPgMaxTokens({ value })
              })
            )
        )
    }

    const renderForgeView = () => {
      const filtered = model.forgeFilter === "all"
        ? model.forgeJobs
        : model.forgeJobs.filter((j) => j.status === model.forgeFilter)
      const selected = filtered.find((j) => j.id === model.selectedJobId) ?? filtered[0]

      return h.div
        .style({
          maxWidth: "980px",
          width: "100%",
          margin: "0 auto",
          padding: "24px",
          display: "flex",
          flexDirection: "column",
          gap: "20px"
        })
        .children(
          h.div
            .style({
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "12px"
            })
            .children(
              SegmentedControl(h, {
                key: "forge-filter",
                value: model.forgeFilter,
                size: "sm",
                ariaLabel: "Job status filter",
                options: [
                  { value: "all", label: "All" },
                  { value: "running", label: "Running" },
                  { value: "done", label: "Done" },
                  { value: "failed", label: "Failed" }
                ],
                onChange: (value) =>
                  UiGpuTopiaShowcaseMessage.SetForgeFilter({ filter: value as ForgeFilter })
              }),
              Button(h, {
                size: "sm",
                variant: "solid",
                color: "primary",
                onClick: UiGpuTopiaShowcaseMessage.ToggleNewJob(),
                children: model.newJobOpen ? "Cancel" : "New job"
              })
            ),
          model.newJobOpen
            ? h.div
              .style({
                background: "var(--oa-surface-1, #0e0e11)",
                border: "1px solid var(--oa-hairline-strong, rgba(255,255,255,0.16))",
                borderRadius: "12px",
                padding: "16px",
                display: "flex",
                alignItems: "center",
                gap: "12px",
                flexWrap: "wrap"
              })
              .children(
                h.div.style({ flex: "1", minWidth: "200px" }).children(
                  Input(h, {
                    value: model.newJobName,
                    placeholder: "Adapter name",
                    onInput: (value) => UiGpuTopiaShowcaseMessage.SetNewJobName({ value })
                  })
                ),
                SegmentedControl(h, {
                  key: "new-job-mode",
                  value: model.newJobMode,
                  size: "sm",
                  ariaLabel: "Training mode",
                  options: [
                    { value: "Surgical LoRA", label: "Surgical LoRA" },
                    { value: "JSONL Fine-Tune", label: "JSONL Fine-Tune" }
                  ],
                  onChange: (value) =>
                    UiGpuTopiaShowcaseMessage.SetNewJobMode({
                      mode: value as "Surgical LoRA" | "JSONL Fine-Tune"
                    })
                }),
                Button(h, {
                  size: "sm",
                  variant: "outline",
                  color: "primary",
                  onClick: UiGpuTopiaShowcaseMessage.CreateForgeJob(),
                  children: "Queue"
                })
              )
            : null,
          h.div
            .style({
              display: "grid",
              gridTemplateColumns: "340px minmax(0, 1fr)",
              gap: "24px",
              alignItems: "start"
            })
            .children(
              RowList(h, {
                label: "Forge jobs",
                dividers: true,
                children: filtered.map((job) =>
                  Row(h, {
                    key: job.id,
                    size: "settings",
                    selected: selected?.id === job.id,
                    ring: {
                      state: job.status === "running"
                        ? "working"
                        : job.status === "done"
                          ? "semantic"
                          : "semantic",
                      tone: job.status === "failed" ? "alert" : "ok",
                      size: 10,
                      decorative: true
                    },
                    pair: {
                      primary: job.name,
                      muted: `${job.mode}, ${job.created}`,
                      separator: "·"
                    },
                    onSelect: UiGpuTopiaShowcaseMessage.SelectForgeJob({ id: job.id })
                  })
                )
              }),
              selected
                ? h.div
                  .style({
                    background: "var(--oa-surface-1, #0e0e11)",
                    border: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))",
                    borderRadius: "12px",
                    padding: "20px",
                    display: "flex",
                    flexDirection: "column",
                    gap: "16px"
                  })
                  .children(
                    h.div
                      .style({
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between"
                      })
                      .children(
                        InlinePair(h, {
                          primary: selected.name,
                          muted: selected.baseModel,
                          separator: "·",
                          size: "body"
                        }),
                        Button(h, {
                          size: "xs",
                          variant: "ghost",
                          color: "secondary",
                          onClick: UiGpuTopiaShowcaseMessage.SetTab({ tab: "playground" }),
                          children: "Test"
                        })
                      ),
                    h.div
                      .style({
                        display: "grid",
                        gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
                        gap: "12px",
                        paddingTop: "12px",
                        borderTop: "1px solid var(--oa-hairline-subtle, rgba(255,255,255,0.05))"
                      })
                      .children(
                        ...[
                          ["Mode", selected.mode],
                          ["Tokens", selected.tokens],
                          ["Epochs", String(selected.epochs)],
                          ["Manifest", selected.manifest]
                        ].map(([k, v]) =>
                          h.div
                            .key(k)
                            .style({ display: "flex", flexDirection: "column", gap: "2px" })
                            .children(
                              h.span
                                .style({ fontSize: "12px", color: "var(--oa-ink-muted, #78787e)" })
                                .children(k),
                              h.span
                                .style({
                                  fontSize: "13px",
                                  color: "var(--oa-ink-primary, #f5f5f7)",
                                  fontVariantNumeric: "tabular-nums"
                                })
                                .children(v)
                            )
                        )
                      ),
                    ExecutionRail(h, {
                      label: "Job stages",
                      items: [
                        { id: "st-1", title: "Dataset check", state: "done", summary: "Validated JSONL" },
                        {
                          id: "st-2",
                          title: "Adapter train",
                          state: selected.status === "running"
                            ? "running"
                            : selected.status === "failed"
                              ? "failed"
                              : "done",
                          summary: `${selected.epochs} epochs`
                        },
                        {
                          id: "st-3",
                          title: "Sign manifest",
                          state: selected.status === "done" ? "done" : "pending",
                          summary: selected.manifest
                        }
                      ]
                    })
                  )
                : null
            )
        )
    }

    const renderApiView = () =>
      h.div
        .style({
          maxWidth: "640px",
          width: "100%",
          margin: "0 auto",
          padding: "32px 24px 64px",
          display: "flex",
          flexDirection: "column",
          gap: "24px"
        })
        .children(
          h.div
            .style({
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              paddingBottom: "16px",
              borderBottom: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))"
            })
            .children(
              InlinePair(h, {
                primary: "API Gateway",
                muted: "OpenAI-compatible",
                separator: "·",
                size: "body"
              }),
              Button(h, {
                size: "sm",
                variant: "solid",
                color: "primary",
                onClick: UiGpuTopiaShowcaseMessage.RotateApiKey(),
                children: "Rotate key"
              })
            ),
          SettingsSection(h, {
            title: "Credentials",
            rows: [
              Row(h, {
                key: "api-base",
                size: "settings",
                pair: {
                  primary: "Base URL",
                  muted: "https://openagents.com/api/v1",
                  separator: "·"
                }
              }),
              Row(h, {
                key: "api-secret",
                size: "settings",
                pair: {
                  primary: "Secret key",
                  muted: model.apiKeyRevealed
                    ? model.apiKey.slice(0, 22) + "…"
                    : "oa_live_••••••••",
                  separator: "·"
                },
                control: Button(h, {
                  size: "xs",
                  variant: "ghost",
                  color: "secondary",
                  onClick: UiGpuTopiaShowcaseMessage.ToggleRevealKey(),
                  children: model.apiKeyRevealed ? "Hide" : "Reveal"
                })
              }),
              Row(h, {
                key: "api-tier",
                size: "settings",
                pair: {
                  primary: "Minimum tier",
                  muted: privacyTierLabel(model.apiMinTier),
                  separator: "·"
                },
                control: Select(h, {
                  key: "api-tier-select",
                  props: {
                    value: model.apiMinTier,
                    size: "xs",
                    ariaLabel: "Minimum tier",
                    items: [
                      { value: "auto", label: "Auto" },
                      { value: "private", label: "Private" },
                      { value: "hardened-os", label: "Tier 2" },
                      { value: "bare-metal", label: "Tier 3" },
                      { value: "tee", label: "Tier 4" }
                    ]
                  },
                  onEmit: {
                    Picked: ({ value }) =>
                      UiGpuTopiaShowcaseMessage.SetApiMinTier({ value: value as PrivacyTier })
                  }
                })
              })
            ]
          }),
          CodeBlock(h, {
            language: "typescript",
            keyPrefix: "api-sdk",
            code:
              `import OpenAI from "openai"\n\n` +
              `const client = new OpenAI({\n` +
              `  apiKey: process.env.OPENAGENTS_API_KEY,\n` +
              `  baseURL: "https://openagents.com/api/v1"\n` +
              `})\n\n` +
              `const res = await client.chat.completions.create({\n` +
              `  model: "${model.pgModel}@tier:${model.apiMinTier}",\n` +
              `  messages: [{ role: "user", content: "Hello mesh" }]\n` +
              `})`
          })
        )

    const renderCreditsView = () =>
      h.div
        .style({
          maxWidth: "640px",
          width: "100%",
          margin: "0 auto",
          padding: "32px 24px 64px",
          display: "flex",
          flexDirection: "column",
          gap: "24px"
        })
        .children(
          h.div
            .style({
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              paddingBottom: "16px",
              borderBottom: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))"
            })
            .children(
              h.div.style({ display: "flex", flexDirection: "column", gap: "2px" }).children(
                h.span
                  .style({ fontSize: "12px", color: "var(--oa-ink-muted, #78787e)" })
                  .children("Credits"),
                h.span
                  .style({
                    fontSize: "24px",
                    fontWeight: "500",
                    fontVariantNumeric: "tabular-nums",
                    color: "var(--oa-ink-primary, #f5f5f7)"
                  })
                  .children(formatUsd(model.balanceCents))
              ),
              h.div.style({ display: "flex", gap: "8px" }).children(
                Button(h, {
                  size: "sm",
                  variant: "ghost",
                  color: "secondary",
                  onClick: UiGpuTopiaShowcaseMessage.AddCredits({ cents: 1000 }),
                  children: "+$10"
                }),
                Button(h, {
                  size: "sm",
                  variant: "solid",
                  color: "primary",
                  onClick: UiGpuTopiaShowcaseMessage.AddCredits({ cents: 2500 }),
                  children: "Add $25"
                })
              )
            ),
          SettingsSection(h, {
            title: "Payment method",
            rows: [
              Row(h, {
                key: "card-primary",
                size: "settings",
                pair: {
                  primary: "Visa •••• 4242",
                  muted: "Default card",
                  separator: "·"
                }
              })
            ]
          }),
          SettingsSection(h, {
            title: "History",
            rows: model.ledger.slice(0, 8).map((entry) =>
              Row(h, {
                key: entry.id,
                size: "settings",
                pair: {
                  primary: entry.label,
                  muted: `${entry.amount}, ${entry.age}`,
                  separator: "·"
                },
                hint: { id: `hint-${entry.id}`, sentence: entry.detail }
              })
            )
          })
        )

    return h.div
      .attrs({ "data-testid": "ui-gputopia-showcase" })
      .style({
        display: "flex",
        flexDirection: "column",
        height: "100%",
        width: "100%",
        background: "var(--oa-void, #000000)",
        color: "var(--oa-ink-primary, #f5f5f7)",
        fontFamily: "var(--font-sans, 'Inter Variable', Inter, sans-serif)"
      })
      .children(
        // Single clean Darklit top header
        h.header
          .style({
            height: "56px",
            flexShrink: "0",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "16px",
            padding: "0 20px",
            background: "var(--oa-surface-0, #09090b)",
            borderBottom: "1px solid var(--oa-hairline, rgba(255,255,255,0.08))"
          })
          .children(
            h.div.style({ display: "flex", alignItems: "center", gap: "16px" }).children(
              h.div.style({ display: "flex", alignItems: "center", gap: "8px" }).children(
                RingGlyph(h, { state: "mark", size: 14, label: "OpenAgents" }),
                h.span
                  .style({
                    fontSize: "14px",
                    fontWeight: "500",
                    color: "var(--oa-ink-primary, #f5f5f7)"
                  })
                  .children("Model Mesh")
              ),
              SegmentedControl(h, {
                key: "gputopia-main-nav",
                value: model.tab,
                size: "sm",
                ariaLabel: "Model Mesh navigation",
                options: [
                  { value: "earn", label: "Earn" },
                  { value: "mesh", label: "Mesh" },
                  { value: "playground", label: "Playground" },
                  { value: "forge", label: "Forge" },
                  { value: "api", label: "API" },
                  { value: "credits", label: "Credits" }
                ],
                onChange: (value) =>
                  UiGpuTopiaShowcaseMessage.SetTab({ tab: value as MeshTab })
              })
            ),
            h.div.style({ display: "flex", alignItems: "center", gap: "16px" }).children(
              h.div.style({ display: "flex", alignItems: "center", gap: "6px" }).children(
                RingGlyph(h, { state: "semantic", tone: "ok", size: 10, decorative: true }),
                InlinePair(h, { primary: "148", muted: "online" })
              ),
              Button(h, {
                size: "xs",
                variant: "ghost",
                color: "secondary",
                onClick: UiGpuTopiaShowcaseMessage.SetTab({ tab: "credits" }),
                children: formatUsd(model.balanceCents)
              }),
              RingGlyph(h, {
                state: model.earning ? "working" : "idle",
                size: 12,
                label: model.earning ? "Earning active" : "Earning paused"
              })
            )
          ),
        model.notice !== null
          ? h.div
            .style({
              maxWidth: "640px",
              width: "100%",
              margin: "12px auto 0",
              padding: "0 24px"
            })
            .children(
              Alert(h, {
                color: "success",
                title: model.notice,
                actions: Button(h, {
                  size: "xs",
                  variant: "ghost",
                  color: "secondary",
                  onClick: UiGpuTopiaShowcaseMessage.DismissNotice(),
                  children: "Dismiss"
                })
              })
            )
          : null,
        h.main
          .style({
            flex: "1",
            minHeight: "0",
            overflowY: "auto"
          })
          .children(
            model.tab === "earn"
              ? renderEarnView()
              : model.tab === "mesh"
                ? renderMeshView()
                : model.tab === "playground"
                  ? renderPlaygroundView()
                  : model.tab === "forge"
                    ? renderForgeView()
                    : model.tab === "api"
                      ? renderApiView()
                      : renderCreditsView()
          )
      )
  }
})
