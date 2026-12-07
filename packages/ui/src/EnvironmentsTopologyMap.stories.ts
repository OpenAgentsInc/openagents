import { Effect } from "effect"
import {
  EnvironmentsTopologyMap,
  type TopologyItem,
  type TopologyMapMode,
  type TopologyMapState
} from "./EnvironmentsTopologyMap.ts"
import { GlyphTile } from "./GlyphTile.ts"
import { control, defineStories, type StoryMessage } from "./library/story.ts"

/** The state is one text arg: `mode|details|view|selectedId|focusedId`. */
const read = (text: string): TopologyMapState => {
  const [mode, details, view, selectedId, focusedId] = text.split("|")
  return {
    mode: (mode === "machines" || mode === "sandboxes" ? mode : "all") satisfies TopologyMapMode,
    detailsOpen: details === "open",
    graph: {
      view: view === "list" ? "list" : "graph",
      selectedId: selectedId ? selectedId : null,
      focusedId: focusedId ? focusedId : null
    }
  }
}
const write = (state: TopologyMapState): string =>
  [
    state.mode,
    state.detailsOpen ? "open" : "closed",
    state.graph.view,
    state.graph.selectedId ?? "",
    state.graph.focusedId ?? ""
  ].join("|")

export default defineStories({
  group: "Screens",
  title: "EnvironmentsTopologyMap",
  spec: "DESIGN-SYSTEM.md#54-spatial-graph--inspector-openagents-deckpdf-slide-4",
  status: "stable",
  tokens: ["--oa-void", "--oa-ink-primary", "--oa-ink-faint", "--oa-sem-ok", "--oa-sem-alert"],
  args: {
    machines: control.select([0, 1, 3], 3),
    state: control.text("all|closed|graph||")
  },
  render: (h, args, ctx) => {
    const act = (name: string, id: string) => ctx.action(name, id)
    const machines: ReadonlyArray<TopologyItem<StoryMessage>> = [
      {
        id: "host:studio",
        kind: "machine",
        label: "Studio",
        status: "running",
        stateLabel: "Online",
        facts: ["3 repositories", "1 task running"],
        action: { label: "Use", onPress: act("Use", "studio") },
        menu: [{ value: "revoke", label: "Remove", danger: true, onPick: act("Remove", "studio") }],
        details: [{ label: "Address", value: "studio.local" }, { label: "System", value: "macOS, Apple silicon" }]
      },
      {
        id: "host:mini",
        kind: "machine",
        label: "Mini",
        status: "starting",
        stateLabel: "Starting",
        facts: ["1 repository"],
        menu: [{ value: "revoke", label: "Remove", danger: true, onPick: act("Remove", "mini") }]
      },
      {
        id: "host:tower",
        kind: "machine",
        label: "Tower",
        status: "failed",
        stateLabel: "Failed",
        menu: [{ value: "revoke", label: "Remove", danger: true, onPick: act("Remove", "tower") }]
      }
    ]
    const items: ReadonlyArray<TopologyItem<StoryMessage>> = [
      ...machines.slice(0, args.machines),
      {
        id: "env:default",
        kind: "sandbox",
        label: "Empty workspace",
        status: "current",
        stateLabel: "In use",
        facts: ["No repositories"],
        action: { label: "In use", done: true, disabled: true }
      },
      {
        id: "env:website",
        kind: "sandbox",
        label: "Website",
        status: "stopped",
        stateLabel: "Ready",
        facts: ["2 repositories", "Personal"],
        action: { label: "Use", onPress: act("Use", "website") },
        menu: [
          { value: "edit", label: "Edit", onPick: act("Edit", "website") },
          { value: "delete", label: "Delete", danger: true, onPick: act("Delete", "website") }
        ],
        details: [{ label: "Repositories", value: "openagents/website, openagents/docs" }]
      },
      {
        id: "github",
        kind: "account",
        label: "GitHub",
        status: "running",
        stateLabel: "Connected",
        facts: ["@atlantispleb"],
        action: { label: "Connected", done: true, disabled: true },
        menu: [{ value: "disconnect", label: "Disconnect", onPick: act("Disconnect", "github") }]
      }
    ]
    return h.div.style({ width: "100%", height: "520px" }).children(
      EnvironmentsTopologyMap(h, {
        key: ctx.key,
        items,
        state: read(args.state),
        onState: (next) => ctx.set("state", write(next)),
        compact: ctx.viewport === 390,
        corner: GlyphTile(h, { icon: "plus", label: "Add", size: "dock", onPress: ctx.action("Add") }),
        testId: "map"
      })
    )
  },
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("map-node-host:studio")).toHaveAttribute("aria-label", "Studio, Online")
          yield* play.expect(Locator.testId("map-node-you")).toHaveAttribute("aria-label", "You, This device")
          yield* play.expect(Locator.testId("map-inspector")).toBeAbsent()
          yield* play.click(Locator.testId("map-node-env:website"))
          yield* play.expect(Locator.testId("map-inspector")).toExist()
        })
    },
    Selected: { args: { state: "all|closed|graph|host:studio|host:studio" }, budget: { words: 24 } },
    Details: { args: { state: "all|open|graph|host:studio|host:studio" }, budget: { words: 32 } },
    Machines: {
      args: { state: "machines|closed|graph||" },
      play: ({ play, Locator }) => play.expect(Locator.testId("map-node-env:website")).toBeAbsent()
    },
    NoMachines: {
      args: { machines: 0 },
      play: ({ play, Locator }) => play.expect(Locator.testId("map-mode")).toBeAbsent()
    },
    Matrix: { matrix: { machines: "*" } }
  },
  budget: { words: 14 }
})
