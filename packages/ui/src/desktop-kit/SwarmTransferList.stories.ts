import { InspectorCard } from "../InspectorCard.ts"
import { control, defineStories } from "../library/story.ts"
import { SPLINE_GRAPH_INITIAL_STATE } from "../SplineGraph.ts"
import {
  SwarmEmpty,
  SwarmPieceMapGrid,
  SwarmSourceBreakdownBar,
  SwarmThroughputSparkline,
  SwarmTopologyGraph,
  type SwarmTopologyPeer,
  SwarmTransferList,
  type SwarmTransferItem,
  swarmTransferRing
} from "./SwarmTelemetryPrimitives.ts"

// Fixtures: three transfers and a two-shard group, as the desktop swarm client shows them.
const actions = [
  { value: "pause", label: "Pause" },
  { value: "reannounce", label: "Ask peers" },
  { value: "revealInFinder", label: "Open folder" },
  { value: "detach", label: "Stop seeding", separatorBefore: true }
] as const

const transfers = (selected: string): ReadonlyArray<SwarmTransferItem> => [
  { id: "inkling", kind: "transfer", name: "Inkling-2-Mini.gguf", state: "seeding", value: "17.6 GB", actions, selected: selected === "inkling" },
  { id: "qwen3", kind: "transfer", name: "Qwen3-8B-Q4_K_M.gguf", state: "downloading", value: "50%", actions, selected: selected === "qwen3" },
  { id: "llama", kind: "transfer", name: "Llama-4-Scout.gguf", state: "paused", value: "12%", actions, selected: selected === "llama" },
  { id: "qwen4", kind: "group", name: "Qwen4-35B-A3B", state: "downloading", value: "75%", open: true },
  { id: "qwen4-1", kind: "transfer", name: "Qwen4-00001-of-00002.gguf", state: "seeding", value: "5.0 GB", nested: true, actions, selected: selected === "qwen4-1" },
  { id: "qwen4-2", kind: "transfer", name: "Qwen4-00002-of-00002.gguf", state: "error", value: "Failed", nested: true, actions, selected: selected === "qwen4-2" }
]

const peers = (count: number): ReadonlyArray<SwarmTopologyPeer> =>
  Array.from({ length: count }, (_, index) => ({
    id: `peer-${index}`,
    label: ["OpenAgents", "qBittorrent", "Transmission", "Deluge", "rTorrent"][index % 5]!,
    active: index % 3 === 0,
    lan: index % 2 === 0
  }))

const formatBytes = (bytes: number): string => `${(bytes / 1e9).toFixed(1)} GB`

export default defineStories({
  group: "Patterns",
  title: "SwarmTransferList",
  covers: [
    "SwarmEmpty",
    "SwarmTopologyGraph",
    "SwarmPieceMapGrid",
    "SwarmSourceBreakdownBar",
    "SwarmThroughputSparkline"
  ],
  spec: "COMPONENT-LIBRARY.md#43-row",
  status: "draft",
  tokens: ["--oa-void", "--oa-hairline-subtle", "--oa-ink-primary", "--oa-ink-muted", "--oa-surface-2"],
  args: {
    selected: control.select(["none", "inkling", "qwen3", "llama"], "none")
  },
  render: (h, args, ctx) =>
    SwarmTransferList(h, {
      items: transfers(args.selected),
      onSelect: (id) => ctx.set("selected", (id === args.selected ? "none" : id) as typeof args.selected),
      onToggle: (id) => ctx.action("Toggled", id),
      onPick: (id, action) => ctx.action("Picked", `${id}:${action}`),
      testId: "swarm-list"
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.testId("swarm-row-qwen3")).toExist()
    },
    Selected: {
      args: { selected: "qwen3" },
      render: (h, args, ctx) =>
        h.div.style({ display: "flex", flexWrap: "wrap", gap: "24px", alignItems: "flex-start" }).children(
          h.div.style({ flex: "1 1 320px", minWidth: "0" }).children(
            SwarmTransferList(h, {
              items: transfers(args.selected),
              onSelect: (id) => ctx.set("selected", (id === args.selected ? "none" : id) as typeof args.selected),
              onToggle: (id) => ctx.action("Toggled", id),
              onPick: (id, action) => ctx.action("Picked", `${id}:${action}`)
            })
          ),
          args.selected === "none"
            ? null
            : InspectorCard(h, {
              name: "Qwen3-8B-Q4_K_M.gguf",
              ring: swarmTransferRing("downloading"),
              bullets: ["5.0 GB", "50% verified", "42.0 MB/s down", "1 peer"],
              summary: "Downloading from 1 peer.",
              action: { label: "Pause", onPress: ctx.action("Pressed", "pause") },
              testId: "swarm-inspector"
            })
        ),
      play: ({ play, Locator }) => play.expect(Locator.testId("swarm-inspector")).toExist(),
      // Six rows and a card of at most 25 words.
      budget: { words: 38 }
    },
    Empty: {
      render: (h, _args, ctx) =>
        SwarmEmpty(h, { words: "No transfers", action: { label: "Add", onPress: ctx.action("Add") } })
    },
    Graph: {
      render: (h, _args, ctx) =>
        SwarmTopologyGraph(h, {
          peers: peers(6),
          state: { ...SPLINE_GRAPH_INITIAL_STATE, selectedId: "peer-1" },
          onState: (state) => ctx.action("Graph", state.selectedId ?? "none"),
          compact: ctx.viewport === 390,
          inspector: InspectorCard(h, {
            name: "qBittorrent",
            ring: { state: "idle", label: "Connected" },
            bullets: ["Internet", "42.0 MB/s down", "0 B/s up", "2.0 GB moved"],
            summary: "Sharing a transfer with you now.",
            action: { label: "Show transfer", onPress: ctx.action("Show") }
          }),
          testId: "swarm-graph"
        }),
      play: ({ play, Locator }) => play.expect(Locator.testId("swarm-graph-node-you")).toExist(),
      budget: { words: 30 }
    },
    Busy: {
      render: (h, _args, ctx) =>
        SwarmTopologyGraph(h, {
          peers: peers(12),
          state: SPLINE_GRAPH_INITIAL_STATE,
          onState: (state) => ctx.action("Graph", state.selectedId ?? "none"),
          compact: ctx.viewport === 390
        }),
      budget: { words: 14 }
    },
    Details: {
      render: (h) =>
        h.div.style({ display: "flex", flexDirection: "column", gap: "16px", maxWidth: "260px" }).children(
          SwarmPieceMapGrid(h, {
            pieceCount: 64,
            bitfieldHex: "ffffffff00000000",
            activePieces: [
              { index: 32, source: "swarm", receivedBlocks: 8, totalBlocks: 16 },
              { index: 33, source: "hf", receivedBlocks: 0, totalBlocks: 1 }
            ]
          }),
          SwarmSourceBreakdownBar(h, {
            swarmBytes: 2_000_000_000,
            lanBytes: 500_000_000,
            hfBytes: 500_000_000,
            formatBytes
          }),
          SwarmThroughputSparkline(h, {
            samples: [
              { downBps: 0, upBps: 0 },
              { downBps: 20e6, upBps: 2e6 },
              { downBps: 42e6, upBps: 8e6 },
              { downBps: 30e6, upBps: 6e6 }
            ]
          })
        ),
      budget: { words: 16 }
    }
  },
  // Six rows of a name and one value of at most 2 words.
  budget: { words: 14 }
})
