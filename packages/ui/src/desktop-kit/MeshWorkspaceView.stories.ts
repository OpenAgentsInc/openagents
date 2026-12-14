import { control, defineStories } from "../library/story.ts"
import { SPLINE_GRAPH_INITIAL_STATE } from "../SplineGraph.ts"
import {
  MeshWorkspaceView,
  type MeshActivityTick,
  type MeshApiKeyItem,
  type MeshEarnClassItem,
  type MeshFleetDeviceItem,
  type MeshForgeJobItem,
  type MeshLedgerEntry,
  type MeshNetworkNodeMeta,
  type MeshOverviewModelItem,
  type MeshSwarmModelItem,
  type MeshWorkspaceCoreTab
} from "./MeshWorkspaceView.ts"

const SAMPLE_MODELS = [
  { value: "Qwen4 32B", label: "Qwen4 32B" },
  { value: "DeepSeek V4", label: "DeepSeek V4" },
  { value: "Inkling 2", label: "Inkling 2" }
] as const

const SAMPLE_OVERVIEW_MODELS: ReadonlyArray<MeshOverviewModelItem> = [
  { id: "qwen4-32b", name: "Qwen4 32B", detail: "Tier 2" },
  { id: "deepseek-v41", name: "DeepSeek V4", detail: "Tier 4" },
  { id: "inkling-2", name: "Inkling 2", detail: "Auto" }
]

const SAMPLE_CLASSES: ReadonlyArray<MeshEarnClassItem> = [
  {
    id: "pirate",
    label: "Pirate",
    level: 4,
    metric: "23 seeded",
    hint: "Seeds open weights.",
    enabled: true
  },
  {
    id: "pylon",
    label: "Pylon",
    level: 3,
    metric: "Tier 2",
    hint: "Serves idle inference.",
    enabled: true
  },
  {
    id: "wizard",
    label: "Wizard",
    level: 2,
    metric: "3 LoRAs",
    hint: "Runs LoRA fine-tuning.",
    enabled: true
  },
  {
    id: "rogue",
    label: "Rogue",
    level: 1,
    metric: "Sandboxed",
    hint: "Audits code.",
    enabled: false
  },
  {
    id: "builder",
    label: "Builder",
    level: 2,
    metric: "6 proofs",
    hint: "Verifies builds.",
    enabled: true
  }
]

const SAMPLE_ACTIVITY: ReadonlyArray<MeshActivityTick> = [
  {
    id: "act-1",
    title: "Inference",
    summary: "+$0.04",
    age: "2m",
    state: "done",
    receipt: "blind_usage: ok"
  },
  {
    id: "act-2",
    title: "Seeding",
    summary: "+40 XP",
    age: "6m",
    state: "done",
    receipt: "verified"
  }
]

const SAMPLE_SWARM: ReadonlyArray<MeshSwarmModelItem> = [
  { id: "qwen4-32b", name: "Qwen4 32B", size: "19.4 GB", seeders: 64, seeding: true },
  { id: "inkling-2", name: "Inkling 2", size: "4.8 GB", seeders: 89, seeding: false }
]

const SAMPLE_FLEET_DEVICES: ReadonlyArray<MeshFleetDeviceItem> = [
  { id: "rig-1", name: "Linux RTX", detail: "98% cached" },
  { id: "rig-2", name: "Studio M5", detail: "LAN" }
]

const SAMPLE_NODES = [
  { id: "local", label: "Mac", ring: "current" as const, kind: "person" as const },
  { id: "pylon-nyc", label: "Pylon NYC", ring: "ok" as const, kind: "agent" as const, group: "pylons" },
  { id: "lan-rig", label: "Linux RTX", ring: "ok" as const, kind: "thing" as const, group: "fleet" }
]

const SAMPLE_EDGES = [
  { from: "local", to: "pylon-nyc" },
  { from: "local", to: "lan-rig" }
]

const SAMPLE_NODE_META: Readonly<Record<string, MeshNetworkNodeMeta>> = {
  "pylon-nyc": {
    id: "pylon-nyc",
    name: "Pylon NYC",
    bullets: ["Tier 4", "62 tok/s"],
    summary: "Confidential GPU.",
    actionLabel: "Route",
    details: [
      { label: "Attestation", value: "tee-gpu" },
      { label: "Model", value: "Qwen4 32B" }
    ]
  }
}

const SAMPLE_FORGE_JOBS: ReadonlyArray<MeshForgeJobItem> = [
  {
    id: "ft_01k9a",
    name: "qwen4-repo-coder-v3",
    baseModel: "Qwen4 32B",
    mode: "Surgical LoRA",
    status: "running",
    tokens: "1.4M",
    epochs: 3,
    created: "12m",
    manifest: "qwen4-repo-coder-v3.psig"
  },
  {
    id: "ft_01k8f",
    name: "support-triage-jsonl",
    baseModel: "Inkling 2",
    mode: "JSONL Fine-Tune",
    status: "done",
    tokens: "820K",
    epochs: 4,
    created: "2h",
    manifest: "support-triage-jsonl.psig"
  }
]

const SAMPLE_API_KEYS: ReadonlyArray<MeshApiKeyItem> = [
  {
    id: "key-1",
    label: "Default",
    prefix: "oa_live_8f4c2b",
    minTier: "hardened-os",
    lastUsedLabel: "2m"
  }
]

const SAMPLE_LEDGER: ReadonlyArray<MeshLedgerEntry> = [
  { id: "led-1", label: "Payout", detail: "Pylon", amount: "+$1.40", age: "Today" },
  { id: "led-2", label: "Inference", detail: "Qwen4", amount: "-$0.18", age: "Today" }
]

export default defineStories({
  group: "Patterns",
  title: "MeshWorkspaceView",
  covers: ["MeshWorkspaceView"],
  spec: "docs/gputopia/03-mesh-web-mvp-spec.md",
  status: "stable",
  layout: "fill",
  tokens: [
    "--oa-void",
    "--oa-surface-0",
    "--oa-surface-1",
    "--oa-hairline",
    "--oa-hairline-subtle",
    "--oa-ink-primary",
    "--oa-ink-body",
    "--oa-ink-muted",
    "--oa-sem-ok"
  ],
  args: {
    authenticated: control.boolean(true),
    tab: control.select<MeshWorkspaceCoreTab>(
      ["earn", "network", "playground", "forge", "api", "credits"],
      "earn"
    ),
    networkSubView: control.select(["graph", "dataflow", "swarm", "fleets"], "graph"),
    empty: control.boolean(false),
    showNewSecret: control.boolean(false)
  },
  render: (h, args, ctx) =>
    MeshWorkspaceView(h, {
      authenticated: args.authenticated,
      tab: args.tab,
      onTabChange: (tab) =>
        tab === "wallet" ? ctx.action("tab:wallet") : ctx.set("tab", tab),
      overview: {
        onlineNodes: 148,
        seededModels: 23,
        supportedModels: args.empty ? [] : SAMPLE_OVERVIEW_MODELS
      },
      loginHref: "/login?next=/mesh",
      onlineNodes: args.empty ? 0 : 148,
      balanceCents: args.empty ? 0 : 2450,
      earning: !args.empty,
      earn: {
        earning: !args.empty,
        todayCents: args.empty ? 0 : 420,
        tierLabel: args.empty ? "Tier 1 · 1.0×" : "Tier 2 · 1.5×",
        claimableCents: args.empty ? 0 : 500,
        overallLevel: args.empty ? 1 : 6,
        totalXp: args.empty ? 0 : 1840,
        seedingModelsCount: args.empty ? 0 : 4,
        onlineNodes: args.empty ? 0 : 148,
        classes: SAMPLE_CLASSES,
        activity: args.empty ? [] : SAMPLE_ACTIVITY,
        expandedActivityId: null,
        onToggleEarning: ctx.action("Toggle earning"),
        onClaimRewards: ctx.action("Claim rewards"),
        onToggleClass: (id, checked) => ctx.action(`Toggle ${id}:${checked}`),
        onToggleActivity: (id) => ctx.action(`Toggle activity ${id}`)
      },
      network: {
        subView: args.networkSubView,
        onSubViewChange: (sub) => ctx.set("networkSubView", sub),
        summaryPrimary: args.empty ? "0 paired" : "8 peers",
        summaryMuted: args.empty ? "Pair" : "4 modes",
        nodes: args.empty ? [] : SAMPLE_NODES,
        edges: args.empty ? [] : SAMPLE_EDGES,
        rootId: "local",
        running: !args.empty,
        graphState: {
          ...SPLINE_GRAPH_INITIAL_STATE,
          selectedId: args.empty ? null : "pylon-nyc"
        },
        graphDetailsOpen: false,
        nodeMeta: args.empty ? {} : SAMPLE_NODE_META,
        onGraphStateChange: () => ctx.action("Update graph state"),
        onGraphDetailsOpenChange: () => ctx.action("Toggle graph details"),
        onNodeAction: (id) => ctx.action(`Node action ${id}`),
        swarm: args.empty ? [] : SAMPLE_SWARM,
        swarmCanSeed: true,
        onToggleSwarmSeed: (id) => ctx.action(`Toggle seed ${id}`),
        fleetTitle: "LAN",
        fleetStatusMuted: "2 deltas",
        fleetSynced: false,
        onSyncFleet: ctx.action("Sync delta"),
        fleetDevices: args.empty ? [] : SAMPLE_FLEET_DEVICES,
        onPairDevice: ctx.action("Pair device")
      },
      playground: {
        models: SAMPLE_MODELS,
        model: "Qwen4 32B",
        tier: "hardened-os",
        temperature: 0.7,
        maxTokens: 1024,
        prompt: args.empty ? "" : "Summarize scheduling.",
        output: args.empty
          ? ""
          : "Reserves 60% KV cache locally.",
        telemetrySummary: "54 tok/s, $0.02",
        codeOpen: false,
        onModelChange: (value) => ctx.action(`Model ${value}`),
        onTierChange: (value) => ctx.action(`Tier ${value}`),
        onTemperatureChange: (value) => ctx.action(`Temp ${value}`),
        onMaxTokensChange: (value) => ctx.action(`MaxTokens ${value}`),
        onPromptChange: (value) => ctx.action(`Prompt ${value.length}`),
        onRun: ctx.action("Run playground"),
        onToggleCode: ctx.action("Toggle code")
      },
      forge: {
        filter: "all",
        jobs: args.empty ? [] : SAMPLE_FORGE_JOBS,
        selectedJobId: args.empty ? null : "ft_01k9a",
        newJobOpen: false,
        newJobName: "nightly-support-lora",
        newJobMode: "Surgical LoRA",
        onFilterChange: (filter) => ctx.action(`Filter ${filter}`),
        onSelectJob: (id) => ctx.action(`Select job ${id}`),
        onToggleNewJob: ctx.action("Toggle new job"),
        onNewJobNameChange: (value) => ctx.action(`Name ${value}`),
        onNewJobModeChange: (mode) => ctx.action(`Mode ${mode}`),
        onCreateJob: ctx.action("Queue job"),
        onTestJob: (id) => ctx.action(`Test job ${id}`)
      },
      api: {
        baseUrl: "https://openagents.com/api/v1",
        keys: args.empty ? [] : SAMPLE_API_KEYS,
        newlyMintedKey: args.showNewSecret
          ? { secret: "oa_live_8f4c2b91e7a03d65f19c4b82e0d7a319" }
          : null,
        defaultMinTier: "hardened-os",
        sdkModelId: "Qwen4 32B",
        onCreateKey: ctx.action("Create API key"),
        onRotateKey: (id) => ctx.action(`Rotate ${id}`),
        onRevokeKey: (id) => ctx.action(`Revoke ${id}`),
        onDefaultMinTierChange: (tier) => ctx.action(`Min tier ${tier}`),
        onDismissNewlyMintedKey: ctx.set("showNewSecret", false)
      },
      credits: {
        balanceCents: args.empty ? 0 : 2450,
        paymentMethod: args.empty ? null : { label: "Visa •••• 4242", detail: "Default" },
        ledger: args.empty ? [] : SAMPLE_LEDGER,
        onAddCredits: (cents) => ctx.action(`Add ${cents}`)
      }
    }),
  stories: {
    Earn: {
      args: { tab: "earn" },
      play: ({ play, Locator }) => play.expect(Locator.testId("mesh-tab-earn")).toExist()
    },
    Network: {
      args: { tab: "network", networkSubView: "graph" },
      play: ({ play, Locator }) => play.expect(Locator.testId("mesh-tab-network")).toExist()
    },
    NetworkDataflow: {
      args: { tab: "network", networkSubView: "dataflow" },
      play: ({ play, Locator }) => play.expect(Locator.testId("mesh-network-dataflow-svg")).toExist()
    },
    Playground: {
      args: { tab: "playground" },
      play: ({ play, Locator }) => play.expect(Locator.testId("mesh-tab-playground")).toExist()
    },
    Forge: {
      args: { tab: "forge" },
      play: ({ play, Locator }) => play.expect(Locator.testId("mesh-tab-forge")).toExist()
    },
    Api: {
      args: { tab: "api", showNewSecret: true },
      play: ({ play, Locator }) => play.expect(Locator.testId("mesh-api-new-secret")).toExist()
    },
    Credits: {
      args: { tab: "credits" },
      play: ({ play, Locator }) => play.expect(Locator.testId("mesh-tab-credits")).toExist()
    },
    Unauthenticated: {
      args: { authenticated: false },
      play: ({ play, Locator }) => play.expect(Locator.testId("mesh-login-cta")).toExist()
    },
    EmptyStates: {
      args: { tab: "network", networkSubView: "fleets", empty: true },
      play: ({ play, Locator }) => play.expect(Locator.testId("mesh-fleets-pair-cta")).toExist()
    }
  }
})
