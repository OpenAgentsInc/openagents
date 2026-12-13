import { Effect } from "effect"
import { HtmlServer } from "effect/ui/html"
import { describe, expect, it } from "vitest"
import {
  MeshWorkspaceView,
  type MeshWorkspaceCoreTab,
  type MeshWorkspaceViewOptions
} from "../src/desktop-kit/MeshWorkspaceView.ts"
import { UiGpuTopiaShowcase } from "../src/showcase/UiGpuTopiaShowcase.ts"
import { SPLINE_GRAPH_INITIAL_STATE } from "../src/SplineGraph.ts"
import { renderView, visibleText, type NoMessage } from "./darklit-helpers.ts"

const NOOP: NoMessage = { _tag: "Noop" }

const FORBIDDEN_V1_CRYPTO_RE = /\b(sats?|bitcoin|btc|lightning|wallet)\b/i

const makeBaseOptions = (
  overrides: Partial<MeshWorkspaceViewOptions<NoMessage>> = {}
): MeshWorkspaceViewOptions<NoMessage> => ({
  authenticated: true,
  tab: "earn",
  onTabChange: () => NOOP,
  onlineNodes: 148,
  balanceCents: 2450,
  earning: true,
  overview: {
    onlineNodes: 148,
    seededModels: 23,
    supportedModels: [
      { id: "qwen4-32b", name: "Qwen4 32B Q4", detail: "Tier 2 Hardened OS" },
      { id: "inkling-2", name: "Inkling 2 Loop", detail: "Auto mesh" }
    ]
  },
  loginHref: "/login?next=/mesh",
  earn: {
    earning: true,
    todayCents: 420,
    tierLabel: "Tier 2 · 1.5×",
    claimableCents: 500,
    overallLevel: 6,
    totalXp: 1840,
    seedingModelsCount: 4,
    onlineNodes: 148,
    classes: [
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
      }
    ],
    activity: [
      {
        id: "act-1",
        title: "Private inference",
        summary: "+$0.04, Tier 2",
        age: "2m",
        state: "done",
        receipt: "blind_usage: ok"
      }
    ],
    expandedActivityId: null,
    onToggleEarning: NOOP,
    onClaimRewards: NOOP,
    onToggleClass: () => NOOP,
    onToggleActivity: () => NOOP
  },
  network: {
    subView: "graph",
    onSubViewChange: () => NOOP,
    summaryPrimary: "8 peers",
    summaryMuted: "4 pooled modes",
    nodes: [
      { id: "local", label: "This Mac", ring: "current", kind: "person" },
      { id: "pylon-nyc", label: "Pylon NYC", ring: "ok", kind: "agent", group: "pylons" }
    ],
    edges: [{ from: "local", to: "pylon-nyc" }],
    rootId: "local",
    running: true,
    graphState: { ...SPLINE_GRAPH_INITIAL_STATE, selectedId: "pylon-nyc" },
    graphDetailsOpen: false,
    nodeMeta: {
      "pylon-nyc": {
        id: "pylon-nyc",
        name: "Pylon NYC",
        bullets: ["Tier 4 · 3.0×", "62 tok/s median", "Whole-request pool"],
        summary: "Verified confidential GPU node.",
        actionLabel: "Route here",
        details: [{ label: "Model", value: "Qwen4 32B Q4" }]
      }
    },
    onGraphStateChange: () => NOOP,
    onGraphDetailsOpenChange: () => NOOP,
    onNodeAction: () => NOOP,
    swarm: [
      { id: "qwen4-32b", name: "Qwen4 32B Q4", size: "19.4 GB", seeders: 64, seeding: true }
    ],
    swarmCanSeed: true,
    onToggleSwarmSeed: () => NOOP,
    fleetTitle: "Air-gapped LAN",
    fleetStatusMuted: "2 tensors changed",
    fleetSynced: false,
    onSyncFleet: NOOP,
    fleetDevices: [
      { id: "rig-1", name: "Linux RTX LAN", detail: "nightly-v14.psig, 98.4% skipped" }
    ],
    onPairDevice: NOOP
  },
  playground: {
    models: [
      { value: "Qwen4 32B Q4", label: "Qwen4 32B Q4" },
      { value: "Inkling 2 Loop", label: "Inkling 2 Loop" }
    ],
    model: "Qwen4 32B Q4",
    tier: "hardened-os",
    temperature: 0.7,
    maxTokens: 1024,
    prompt: "Summarize owner-first scheduling.",
    output: "Owner-first scheduling reserves local KV cache for your Desktop session.",
    telemetrySummary: "54 tok/s, $0.02",
    codeOpen: false,
    onModelChange: () => NOOP,
    onTierChange: () => NOOP,
    onTemperatureChange: () => NOOP,
    onMaxTokensChange: () => NOOP,
    onPromptChange: () => NOOP,
    onRun: NOOP,
    onToggleCode: NOOP
  },
  forge: {
    filter: "all",
    jobs: [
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
      }
    ],
    selectedJobId: "ft_01k9a",
    newJobOpen: false,
    newJobName: "nightly-support-lora",
    newJobMode: "Surgical LoRA",
    onFilterChange: () => NOOP,
    onSelectJob: () => NOOP,
    onToggleNewJob: NOOP,
    onNewJobNameChange: () => NOOP,
    onNewJobModeChange: () => NOOP,
    onCreateJob: NOOP,
    onTestJob: () => NOOP
  },
  api: {
    baseUrl: "https://openagents.com/api/v1",
    keys: [
      {
        id: "key-1",
        label: "Default key",
        prefix: "oa_live_8f4c2b",
        minTier: "hardened-os",
        lastUsedLabel: "2m ago"
      }
    ],
    newlyMintedKey: null,
    defaultMinTier: "hardened-os",
    sdkModelId: "Qwen4 32B Q4",
    onCreateKey: NOOP,
    onRotateKey: () => NOOP,
    onRevokeKey: () => NOOP,
    onDefaultMinTierChange: () => NOOP,
    onDismissNewlyMintedKey: NOOP
  },
  credits: {
    balanceCents: 2450,
    paymentMethod: { label: "Visa •••• 4242", detail: "Default card" },
    ledger: [
      { id: "led-1", label: "Earn payout", detail: "Pylon verified turns", amount: "+$1.40", age: "Today" }
    ],
    onAddCredits: () => NOOP
  },
  ...overrides
})

describe("MeshWorkspaceView stateless Darklit contract (#14626)", () => {
  const coreTabs: ReadonlyArray<MeshWorkspaceCoreTab> = [
    "earn",
    "network",
    "playground",
    "forge",
    "api",
    "credits"
  ]

  it.each(coreTabs)(
    "renders %s tab with Darklit void, <= 1 solid CTA, and zero Bitcoin/sats/Lightning/Wallet strings by default",
    async (tab) => {
      const html = await renderView((h) => MeshWorkspaceView(h, makeBaseOptions({ tab })))
      expect(html).toContain("var(--oa-void)")
      expect(html).toContain(`data-testid="mesh-tab-${tab}"`)

      // Max 1 inverted primary CTA button per tab:
      const solidButtons = html.match(/data-variant="solid"/g) ?? []
      expect(solidButtons.length).toBeLessThanOrEqual(1)

      // Strict v1.0 USD-only default invariant (zero crypto/wallet leakage when walletSlot omitted):
      expect(html).not.toMatch(FORBIDDEN_V1_CRYPTO_RE)
      expect(visibleText(html)).not.toMatch(FORBIDDEN_V1_CRYPTO_RE)
    }
  )

  it("renders Network subviews (graph, swarm, fleets) cleanly with zero crypto strings", async () => {
    const base = makeBaseOptions({ tab: "network" })
    for (const subView of ["graph", "dataflow", "swarm", "fleets"] as const) {
      const html = await renderView((h) =>
        MeshWorkspaceView(h, {
          ...base,
          network: { ...base.network!, subView }
        })
      )
      expect(html).toContain("data-testid=\"mesh-tab-network\"")
      const solidButtons = html.match(/data-variant="solid"/g) ?? []
      expect(solidButtons.length).toBeLessThanOrEqual(1)
      expect(html).not.toMatch(FORBIDDEN_V1_CRYPTO_RE)
    }
  })

  it("renders unauthenticated overview with public stats and Log in CTA (never Sign in)", async () => {
    const html = await renderView((h) =>
      MeshWorkspaceView(
        h,
        makeBaseOptions({
          authenticated: false,
          balanceCents: 2450
        })
      )
    )

    expect(html).toContain("data-testid=\"mesh-unauthenticated-overview\"")
    expect(html).toContain("data-testid=\"mesh-login-cta\"")
    expect(visibleText(html)).toContain("Log in")
    expect(visibleText(html)).not.toMatch(/\bSign in\b/i)
    // Must not leak authenticated balance or tab switcher:
    expect(html).not.toContain("mesh-header-balance")
    expect(html).not.toContain("$24.50")
    expect(html).not.toMatch(FORBIDDEN_V1_CRYPTO_RE)
    const solidButtons = html.match(/data-variant="solid"/g) ?? []
    expect(solidButtons).toHaveLength(1)
  })

  it("renders honest empty states across Network, Fleets, Forge, API, Earn activity, and Credits", async () => {
    const base = makeBaseOptions()

    // 0 paired workstations in Network Graph -> Pair device CTA
    const emptyGraphHtml = await renderView((h) =>
      MeshWorkspaceView(h, {
        ...base,
        tab: "network",
        network: { ...base.network!, subView: "graph", nodes: [], edges: [], nodeMeta: {} }
      })
    )
    expect(emptyGraphHtml).toContain("data-testid=\"mesh-network-graph-empty\"")
    expect(emptyGraphHtml).toContain("data-testid=\"mesh-pair-device-cta\"")
    expect(visibleText(emptyGraphHtml)).toContain("Pair device")

    // 0 paired workstations in Network Fleets -> Pair device CTA
    const emptyFleetsHtml = await renderView((h) =>
      MeshWorkspaceView(h, {
        ...base,
        tab: "network",
        network: { ...base.network!, subView: "fleets", fleetDevices: [] }
      })
    )
    expect(emptyFleetsHtml).toContain("data-testid=\"mesh-network-fleets-empty\"")
    expect(emptyFleetsHtml).toContain("data-testid=\"mesh-fleets-pair-cta\"")

    // 0 Forge jobs
    const emptyForgeHtml = await renderView((h) =>
      MeshWorkspaceView(h, {
        ...base,
        tab: "forge",
        forge: { ...base.forge!, jobs: [], selectedJobId: null }
      })
    )
    expect(emptyForgeHtml).toContain("data-testid=\"mesh-forge-empty\"")
    expect(visibleText(emptyForgeHtml)).toContain("No forge jobs")

    // 0 API keys
    const emptyApiHtml = await renderView((h) =>
      MeshWorkspaceView(h, {
        ...base,
        tab: "api",
        api: { ...base.api!, keys: [] }
      })
    )
    expect(emptyApiHtml).toContain("data-testid=\"mesh-api-keys-empty\"")
    expect(visibleText(emptyApiHtml)).toContain("Create key")

    // 0 activity ticks in Earn
    const emptyActivityHtml = await renderView((h) =>
      MeshWorkspaceView(h, {
        ...base,
        tab: "earn",
        earn: { ...base.earn!, activity: [] }
      })
    )
    expect(emptyActivityHtml).toContain("data-testid=\"mesh-earn-activity-empty\"")
    expect(visibleText(emptyActivityHtml)).toContain("No activity yet")

    // 0 ledger entries in Credits (no fake card)
    const emptyCreditsHtml = await renderView((h) =>
      MeshWorkspaceView(h, {
        ...base,
        tab: "credits",
        credits: { balanceCents: 0, paymentMethod: null, ledger: [], onAddCredits: () => NOOP }
      })
    )
    expect(emptyCreditsHtml).toContain("data-testid=\"mesh-credits-history-empty\"")
    expect(emptyCreditsHtml).not.toContain("Visa")
  })

  it("renders one-time newly minted oa_live_... secret banner in API tab with copy and dismiss", async () => {
    const base = makeBaseOptions({ tab: "api" })
    const secret = "oa_live_9d3a1f02b8e47c61a5f092837465abcd"
    const html = await renderView((h) =>
      MeshWorkspaceView(h, {
        ...base,
        api: {
          ...base.api!,
          newlyMintedKey: { secret }
        }
      })
    )

    expect(html).toContain("data-testid=\"mesh-api-new-secret\"")
    expect(html).toContain("data-testid=\"mesh-api-copy-secret\"")
    expect(html).toContain("data-testid=\"mesh-api-dismiss-secret\"")
    expect(html).toContain(secret)
    expect(visibleText(html)).toContain("Shown once")
  })

  it("renders busy/loading states on Run, Claim, Queue, Create/Rotate, and Add $25", async () => {
    const base = makeBaseOptions()
    const expectBusyButton = (html: string, testId: string) => {
      const match = html.match(new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`))
      expect(match, `expected button with data-testid="${testId}"`).not.toBeNull()
      const tag = match![0]
      expect(tag).toContain("data-loading")
      expect(tag).toContain("aria-busy=\"true\"")
      expect(tag).toContain("disabled")
    }

    const pgLoading = await renderView((h) =>
      MeshWorkspaceView(h, {
        ...base,
        tab: "playground",
        playground: { ...base.playground!, running: true, output: "" }
      })
    )
    expectBusyButton(pgLoading, "mesh-playground-run")
    expect(pgLoading).toContain("data-testid=\"mesh-playground-skeleton\"")

    const earnClaimLoading = await renderView((h) =>
      MeshWorkspaceView(h, {
        ...base,
        tab: "earn",
        earn: { ...base.earn!, claiming: true }
      })
    )
    expectBusyButton(earnClaimLoading, "mesh-earn-claim")

    const forgeQueueLoading = await renderView((h) =>
      MeshWorkspaceView(h, {
        ...base,
        tab: "forge",
        forge: { ...base.forge!, newJobOpen: true, creating: true }
      })
    )
    expectBusyButton(forgeQueueLoading, "mesh-forge-queue")
    // When newJobOpen is true, Cancel is ghost and Queue is the sole solid button:
    expect(forgeQueueLoading.match(/data-variant="solid"/g) ?? []).toHaveLength(1)

    const apiCreateLoading = await renderView((h) =>
      MeshWorkspaceView(h, {
        ...base,
        tab: "api",
        api: { ...base.api!, creatingKey: true, rotatingKeyId: "key-1" }
      })
    )
    expectBusyButton(apiCreateLoading, "mesh-api-create-key")
    expectBusyButton(apiCreateLoading, "mesh-api-rotate-key-1")

    const creditsLoading = await renderView((h) =>
      MeshWorkspaceView(h, {
        ...base,
        tab: "credits",
        credits: { ...base.credits!, addingCents: 2500 }
      })
    )
    expectBusyButton(creditsLoading, "mesh-credits-add-25")
  })

  it("mounts optional 7th walletSlot ONLY when explicitly provided and falls back cleanly otherwise", async () => {
    const withoutSlot = await renderView((h) =>
      MeshWorkspaceView(h, makeBaseOptions({ tab: "wallet" }))
    )
    expect(withoutSlot).toContain("data-testid=\"mesh-tab-credits\"")
    expect(withoutSlot).not.toMatch(FORBIDDEN_V1_CRYPTO_RE)

    const withSlot = await renderView((h) =>
      MeshWorkspaceView(
        h,
        makeBaseOptions({
          tab: "wallet",
          walletSlot: h.div.attrs({ "data-testid": "custom-wallet-slot" }).children("Custom slot")
        })
      )
    )
    expect(withSlot).toContain("data-testid=\"custom-wallet-slot\"")
    expect(visibleText(withSlot)).toContain("Wallet")
  })

  it("keeps UiGpuTopiaShowcase rendering through MeshWorkspaceView with zero drift", async () => {
    const rendered = await Effect.runPromise(
      HtmlServer.renderToHtml(UiGpuTopiaShowcase, { theme: "dark" })
    )
    expect(rendered.html).toContain("data-testid=\"ui-gputopia-showcase\"")
    expect(rendered.html).toContain("data-testid=\"mesh-tab-earn\"")
    expect(rendered.html).toContain("Model Mesh")
    expect(rendered.html).not.toMatch(FORBIDDEN_V1_CRYPTO_RE)
  })
})
