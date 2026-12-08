import { Advanced } from "../Advanced.ts"
import { Button } from "../Button.ts"
import { Icon } from "../Icon.ts"
import { InspectorCard } from "../InspectorCard.ts"
import { control, defineStories } from "../library/story.ts"
import { Row, RowList } from "../Row.ts"
import { Select } from "../Select.ts"
import { SPLINE_GRAPH_INITIAL_STATE } from "../SplineGraph.ts"
import { Switch } from "../Switch.ts"
import { WordSwitcher } from "../WordSwitcher.ts"
import { PirateFaceSearchSheet } from "./PirateFaceSheets.ts"
import { SwarmRewardsView } from "./SwarmRewardsView.ts"
import {
  SwarmEmpty,
  SwarmPieceMapGrid,
  SwarmSourceBreakdownBar,
  SwarmThroughputSparkline,
  SwarmTopologyGraph,
  SwarmTransferList,
  type SwarmTopologyPeer,
  type SwarmTransferItem,
  swarmTransferRing
} from "./SwarmTelemetryPrimitives.ts"

const rowActions = [
  { value: "pause", label: "Pause" },
  { value: "reannounce", label: "Ask peers" },
  { value: "revealInFinder", label: "Open folder" },
  { value: "detach", label: "Stop seeding", separatorBefore: true }
] as const

const sampleTransfers = (selectedId: string): ReadonlyArray<SwarmTransferItem> => [
  {
    id: "inkling-2-mini",
    kind: "transfer",
    name: "inkling-2-mini",
    state: "seeding",
    value: "17.63 GB",
    actions: rowActions,
    selected: selectedId === "inkling-2-mini"
  },
  {
    id: "parakeet-tdt",
    kind: "transfer",
    name: "parakeet-tdt-0.6b-v3",
    state: "seeding",
    value: "2.51 GB",
    actions: rowActions,
    selected: selectedId === "parakeet-tdt"
  },
  {
    id: "qwen4-35b-a3b",
    kind: "transfer",
    name: "qwen4-35b-a3b",
    state: "seeding",
    value: "36.01 GB",
    actions: rowActions,
    selected: selectedId === "qwen4-35b-a3b"
  }
]

const samplePeers: ReadonlyArray<SwarmTopologyPeer> = [
  { id: "peer-1", label: "OpenAgents Swarm", active: true, lan: true },
  { id: "peer-2", label: "OpenAgents Swarm", active: true, lan: false },
  { id: "peer-3", label: "qBittorrent", active: false, lan: false },
  { id: "peer-4", label: "Transmission", active: false, lan: true },
  { id: "peer-5", label: "PirateFace Seed", active: true, lan: false }
]

const formatBytes = (bytes: number): string => `${(bytes / 1e9).toFixed(1)} GB`

/** Full-screen Darklit Swarm & PirateFace experience: List, Graph, Rewards, Inspector, and Catalog. */
export default defineStories({
  group: "Screens",
  title: "Swarm",
  spec: "DESIGN-BIBLE.md#part-5-screens",
  status: "stable",
  layout: "fill",
  tokens: [
    "--oa-void",
    "--oa-surface-1",
    "--oa-hairline",
    "--oa-hairline-subtle",
    "--oa-ink-primary",
    "--oa-ink-muted",
    "--oa-sem-ok",
    "--oa-sem-warn"
  ],
  args: {
    mode: control.select(["list", "graph", "rewards", "catalog", "empty"], "list"),
    advancedOpen: control.boolean(true),
    inspectorOpen: control.boolean(false)
  },
  render: (h, args, ctx) => {
    const activeTab =
      args.mode === "graph" ? "graph" : args.mode === "rewards" ? "rewards" : "list"

    return h.div
      .class("oa-swarm-lib-frame")
      .attrs({ "data-testid": "library-screen-swarm" })
      .children(
        h.header.class("oa-swarm-lib-head").children(
          h.div.class("oa-swarm-lib-lead").children(
            WordSwitcher(h, {
              key: "lib-swarm-switcher",
              label: "Swarm view",
              words: [
                { value: "list", word: "List" },
                { value: "graph", word: "Graph" },
                { value: "rewards", word: "Rewards" }
              ],
              value: activeTab,
              onSelect: (view) => ctx.set("mode", view as typeof args.mode),
              testId: "lib-swarm-view"
            }),
            h.span.class("oa-swarm-lib-rate").children("↓ 0 MB/s  ↑ 14.8 MB/s")
          ),
          args.mode === "list"
            ? Button(h, {
                size: "xs",
                variant: "solid",
                color: "primary",
                onClick: ctx.set("mode", "catalog"),
                children: [Icon(h, { name: "plus", size: 14 }), h.span("Add")]
              })
            : null
        ),
        args.mode === "empty"
          ? SwarmEmpty(h, {
              words: "No transfers",
              action: { label: "Add", onPress: ctx.set("mode", "catalog") },
              testId: "lib-swarm-empty"
            })
          : args.mode === "catalog"
            ? PirateFaceSearchSheet(h, {
                query: "qwen",
                results: [
                  {
                    repoId: "Qwen/Qwen4-35B-A3B-GGUF",
                    sizeLabel: "36.0 GB",
                    seeders: 19,
                    expanded: true,
                    files: [
                      { path: "Qwen4-35B-A3B-Q4_K_M.gguf", sizeLabel: "21.4 GB" },
                      { path: "Qwen4-35B-A3B-IQ4_NL.gguf", sizeLabel: "19.8 GB" }
                    ]
                  },
                  {
                    repoId: "OpenAgents/Inkling-2-Mini-GGUF",
                    sizeLabel: "17.6 GB",
                    seeders: 11
                  },
                  {
                    repoId: "nvidia/parakeet-tdt-0.6b-v3-onnx",
                    sizeLabel: "2.5 GB",
                    seeders: 7
                  }
                ],
                onDownloadRepo: (repoId) => ctx.action("Download", repoId),
                onClose: ctx.set("mode", "list")
              })
            : args.mode === "rewards"
              ? SwarmRewardsView(h, {
                  epoch: "2026-W50",
                  level: 1,
                  totalXp: 180,
                  nextLevelThresholdXp: 282,
                  progressRatio: 0.44,
                  balanceFormatted: "$5.00",
                  claimableFormatted: null,
                  monthlyEarnedFormatted: "$5.00",
                  monthlyCapFormatted: "$25.00",
                  linkedKeyPrefix: "62fb3991b705",
                  verifiedAwardsCount: 1,
                  notice: "Granted $5.00 in Pro credits for 30 days.",
                  quests: [
                    {
                      questId: "deepseek",
                      title: "DeepSeek-V3.1 Q4_K_M",
                      btmh: "11".repeat(32),
                      awardXp: 180,
                      passCount: 2,
                      minPasses: 2,
                      awarded: true
                    },
                    {
                      questId: "qwen4",
                      title: "Qwen4-35B-A3B Q4_K_M",
                      btmh: "22".repeat(32),
                      awardXp: 180,
                      passCount: 0,
                      minPasses: 2,
                      awarded: false
                    },
                    {
                      questId: "inkling",
                      title: "Inkling-2-Mini IQ4_NL",
                      btmh: "33".repeat(32),
                      awardXp: 120,
                      passCount: 0,
                      minPasses: 2,
                      awarded: false
                    }
                  ],
                  grants: [
                    {
                      grantId: "g1",
                      title: "First Verified Seed",
                      amountFormatted: "$2.00",
                      expiryLabel: "30 days",
                      revoked: false
                    },
                    {
                      grantId: "g2",
                      title: "Weekly stipend",
                      amountFormatted: "$3.00",
                      expiryLabel: "30 days",
                      revoked: false
                    }
                  ],
                  onVerifyQuest: (btmh) => ctx.action("Verify", btmh),
                  onRefresh: ctx.action("Refresh")
                })
              : args.mode === "graph"
                ? SwarmTopologyGraph(h, {
                    peers: samplePeers,
                    state: { ...SPLINE_GRAPH_INITIAL_STATE, selectedId: "peer-1" },
                    onState: (state) => ctx.action("Graph", state.selectedId ?? "none"),
                    compact: ctx.viewport === 390,
                    inspector: InspectorCard(h, {
                      name: "OpenAgents Swarm",
                      ring: { state: "semantic", tone: "ok", label: "Local network" },
                      bullets: ["Local network", "0 B/s down", "8.4 MB/s up", "28.4 GB moved"],
                      summary: "Sharing Qwen4-35B-A3B with you now.",
                      action: { label: "Show transfer", onPress: ctx.set("mode", "list") }
                    }),
                    testId: "lib-swarm-graph"
                  })
                : h.div.style({ display: "flex", gap: "24px", alignItems: "flex-start" }).children(
                    h.div
                      .style({
                        flex: "1 1 0%",
                        minWidth: "0",
                        display: "flex",
                        flexDirection: "column",
                        gap: "16px"
                      })
                      .children(
                        SwarmTransferList(h, {
                          items: sampleTransfers(args.inspectorOpen ? "qwen4-35b-a3b" : ""),
                          onSelect: () => ctx.set("inspectorOpen", !args.inspectorOpen),
                          onToggle: (id) => ctx.action("Toggle", id),
                          onPick: (id, action) => ctx.action("Pick", `${id}:${action}`),
                          testId: "lib-swarm-list"
                        }),
                        Advanced(h, {
                          key: "lib-swarm-advanced",
                          open: args.advancedOpen,
                          onOpenChange: (open) => ctx.set("advancedOpen", open),
                          testId: "lib-swarm-advanced",
                          children: h.div.class("oa-swarm-lib-grid").children(
                            RowList(h, {
                              label: "Swarm settings",
                              children: [
                                Row(h, {
                                  key: "seed",
                                  size: "settings",
                                  label: "Seed",
                                  control: Switch(h, {
                                    checked: true,
                                    ariaLabel: "Seed",
                                    onCheckedChange: (checked) => ctx.action("Seed", String(checked))
                                  })
                                }),
                                Row(h, {
                                  key: "upload",
                                  size: "settings",
                                  label: "Upload limit",
                                  control: Select(h, {
                                    key: "lib-upload-limit",
                                    props: {
                                      value: "10",
                                      items: [
                                        { value: "10", label: "10 MB/s" },
                                        { value: "50", label: "50 MB/s" },
                                        { value: "0", label: "No limit" }
                                      ],
                                      size: "xs",
                                      variant: "ghost",
                                      ariaLabel: "Upload limit"
                                    }
                                  })
                                }),
                                Row(h, {
                                  key: "throughput",
                                  size: "settings",
                                  label: "Throughput",
                                  control: SwarmThroughputSparkline(h, {
                                    width: 120,
                                    height: 24,
                                    samples: [
                                      { downBps: 0, upBps: 3e6 },
                                      { downBps: 0, upBps: 9e6 },
                                      { downBps: 0, upBps: 14.8e6 }
                                    ]
                                  })
                                })
                              ]
                            }),
                            RowList(h, {
                              label: "Swarm network",
                              children: [
                                Row(h, {
                                  key: "uploaded",
                                  size: "settings",
                                  pair: { primary: "Uploaded", muted: "42.95 GB" }
                                }),
                                Row(h, {
                                  key: "port",
                                  size: "settings",
                                  ring: { state: "semantic", tone: "ok" },
                                  pair: { primary: "Port", muted: "TCP :6881" }
                                }),
                                Row(h, {
                                  key: "lsd",
                                  size: "settings",
                                  ring: { state: "semantic", tone: "ok" },
                                  pair: { primary: "Local network", muted: "LSD (3)" }
                                }),
                                Row(h, {
                                  key: "dht",
                                  size: "settings",
                                  ring: { state: "semantic", tone: "ok" },
                                  pair: { primary: "Peer table", muted: "DHT (148)" }
                                }),
                                Row(h, {
                                  key: "trackers",
                                  size: "settings",
                                  ring: { state: "semantic", tone: "ok" },
                                  pair: { primary: "Trackers", muted: "Trackers (2/2)" }
                                })
                              ]
                            })
                          )
                        })
                      ),
                    args.inspectorOpen
                      ? h.div
                          .style({
                            flex: "0 0 260px",
                            display: "flex",
                            flexDirection: "column",
                            gap: "12px"
                          })
                          .children(
                            InspectorCard(h, {
                              name: "qwen4-35b-a3b",
                              ring: swarmTransferRing("seeding"),
                              bullets: ["36.01 GB", "100% verified", "11.2 MB/s up", "5 peers"],
                              summary: "Seeding to 5 peers on PirateFace.",
                              action: { label: "Pause", onPress: ctx.action("Pause") },
                              testId: "lib-swarm-inspector"
                            }),
                            SwarmPieceMapGrid(h, {
                              pieceCount: 64,
                              bitfieldHex: "ffffffffffffffff",
                              activePieces: []
                            }),
                            SwarmSourceBreakdownBar(h, {
                              swarmBytes: 31_000_000_000,
                              lanBytes: 5_007_915_136,
                              hfBytes: 0,
                              formatBytes
                            })
                          )
                      : null
                  )
      )
  },
  stories: {
    List: {
      args: { mode: "list", advancedOpen: true, inspectorOpen: false },
      play: ({ play, Locator }) => play.expect(Locator.testId("lib-swarm-list")).toExist()
    },
    Inspector: {
      args: { mode: "list", advancedOpen: false, inspectorOpen: true },
      play: ({ play, Locator }) => play.expect(Locator.testId("lib-swarm-inspector")).toExist()
    },
    Graph: {
      args: { mode: "graph" },
      play: ({ play, Locator }) => play.expect(Locator.testId("lib-swarm-graph")).toExist()
    },
    Rewards: {
      args: { mode: "rewards" },
      play: ({ play, Locator }) => play.expect(Locator.testId("swarm-xp-rewards-section")).toExist()
    },
    PirateFace: {
      args: { mode: "catalog" },
      play: ({ play, Locator }) => play.expect(Locator.testId("pf-search-sheet")).toExist()
    },
    Empty: {
      args: { mode: "empty" },
      play: ({ play, Locator }) => play.expect(Locator.testId("lib-swarm-empty")).toExist()
    }
  }
})
