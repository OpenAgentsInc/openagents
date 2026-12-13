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
  { value: "Qwen4 32B Q4", label: "Qwen4 32B Q4" },
  { value: "DeepSeek V4.1 Flash", label: "DeepSeek V4.1 Flash" },
  { value: "Inkling 2 Loop", label: "Inkling 2 Loop" }
] as const

const SAMPLE_OVERVIEW_MODELS: ReadonlyArray<MeshOverviewModelItem> = [
  { id: "qwen4-32b", name: "Qwen4 32B Q4", detail: "Tier 2 Hardened OS" },
  { id: "deepseek-v41", name: "DeepSeek V4.1 Flash", detail: "Tier 4 Confidential GPU" },
  { id: "inkling-2", name: "Inkling 2 Loop", detail: "Auto mesh" }
]

const SAMPLE_CLASSES: ReadonlyArray<MeshEarnClassItem> = [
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

const SAMPLE_ACTIVITY: ReadonlyArray<MeshActivityTick> = [
  {
    id: "act-1",
    title: "Private inference",
    summary: "+$0.04, Tier 2",
    age: "2m",
    state: "done",
    receipt: "blind_usage: ok · audit: pass"
  },
  {
    id: "act-2",
    title: "Seeding check",
    summary: "+40 XP, Qwen4 32B",
    age: "6m",
    state: "done",
    receipt: "challenge: verified · 16 KiB proof valid"
  }
]

const SAMPLE_SWARM: ReadonlyArray<MeshSwarmModelItem> = [
  { id: "qwen4-32b", name: "Qwen4 32B Q4", size: "19.4 GB", seeders: 64, seeding: true },
  { id: "inkling-2", name: "Inkling 2 Loop", size: "4.8 GB", seeders: 89, seeding: false }
]

const SAMPLE_FLEET_DEVICES: ReadonlyArray<MeshFleetDeviceItem> = [
  { id: "rig-1", name: "Linux RTX LAN", detail: "nightly-v14.psig, 98.4% skipped" },
  { id: "rig-2", name: "Studio M5 Max", detail: "Direct UDP, WAN off" }
]

const SAMPLE_NODES = [
  { id: "local", label: "This Mac", ring: "current" as const, kind: "person" as const },
  { id: "pylon-nyc", label: "Pylon NYC", ring: "ok" as const, kind: "agent" as const, group: "pylons" },
  { id: "lan-rig", label: "Linux RTX LAN", ring: "ok" as const, kind: "thing" as const, group: "fleet" }
]

const SAMPLE_EDGES = [
  { from: "local", to: "pylon-nyc" },
  { from: "local", to: "lan-rig" }
]

const SAMPLE_NODE_META: Readonly<Record<string, MeshNetworkNodeMeta>> = {
  "pylon-nyc": {
    id: "pylon-nyc",
    name: "Pylon NYC",
    bullets: ["Tier 4 · 3.0×", "62 tok/s median", "Whole-request pool"],
    summary: "Verified confidential GPU node.",
    actionLabel: "Route here",
    details: [
      { label: "Attestation", value: "tee-gpu" },
      { label: "Model", value: "Qwen4 32B Q4" }
    ]
  }
}

const SAMPLE_FORGE_JOBS: ReadonlyArray<MeshForgeJobItem> = [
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
  }
]

const SAMPLE_API_KEYS: ReadonlyArray<MeshApiKeyItem> = [
  {
    id: "key-1",
    label: "Default key",
    prefix: "oa_live_8f4c2b",
    minTier: "hardened-os",
    lastUsedLabel: "2m ago"
  }
]

const SAMPLE_LEDGER: ReadonlyArray<MeshLedgerEntry> = [
  { id: "led-1", label: "Earn payout", detail: "Pylon verified turns", amount: "+$1.40", age: "Today" },
  { id: "led-2", label: "Mesh inference", detail: "Qwen4 32B · Confidential", amount: "-$0.18", age: "Today" }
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
        summaryMuted: args.empty ? "Pair Desktop" : "4 pooled modes",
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
        fleetTitle: "Air-gapped LAN",
        fleetStatusMuted: "2 tensors changed",
        fleetSynced: false,
        onSyncFleet: ctx.action("Sync delta"),
        fleetDevices: args.empty ? [] : SAMPLE_FLEET_DEVICES,
        onPairDevice: ctx.action("Pair device")
      },
      playground: {
        models: SAMPLE_MODELS,
        model: "Qwen4 32B Q4",
        tier: "hardened-os",
        temperature: 0.7,
        maxTokens: 1024,
        prompt: args.empty ? "" : "Summarize owner-first scheduling on the mesh.",
        output: args.empty
          ? ""
          : "Owner-first scheduling reserves 60% of local KV cache for your Desktop session.",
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
        sdkModelId: "Qwen4 32B Q4",
        onCreateKey: ctx.action("Create API key"),
        onRotateKey: (id) => ctx.action(`Rotate ${id}`),
        onRevokeKey: (id) => ctx.action(`Revoke ${id}`),
        onDefaultMinTierChange: (tier) => ctx.action(`Min tier ${tier}`),
        onDismissNewlyMintedKey: ctx.set("showNewSecret", false)
      },
      credits: {
        balanceCents: args.empty ? 0 : 2450,
        paymentMethod: args.empty ? null : { label: "Visa •••• 4242", detail: "Default card" },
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
