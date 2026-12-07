import { Effect } from "effect"
import { GlyphTile } from "./GlyphTile.ts"
import { control, defineStories } from "./library/story.ts"
import { SplineGraph, SplineGraphInspector, splineGraphInspectorRing, type SplineGraphState } from "./SplineGraph.ts"
import { splineGraphFixtures } from "./SplineGraph.fixtures.ts"
import { WordSwitcher } from "./WordSwitcher.ts"

/**
 * `SplineGraph` keeps no state. The caller holds a `SplineGraphState`
 * (`selectedId`, `focusedId`, `view`) and applies what `onState` returns.
 * Here the state is one text arg, `view|selectedId|focusedId`.
 *
 * API in short:
 * - `nodes`: `{ id, label, ring?, kind?, group?, quiet?, stateLabel? }`
 * - `edges`: `{ from, to }`
 * - `rootId`, `layout` (`radial` or `tree`), `running`, `compact` (phone)
 * - `state`, `onState`
 * - slots: `inspector` (drawn on selection only), `rail` (a `WordSwitcher` or
 *   `ConnectorTree`), `corner` (glyph tiles such as `+`)
 * - `SplineGraphInspector`: the inspector to pass in. An `InspectorCard` (name,
 *   ring, at most 4 facts, one state button), a `···` menu for every other
 *   action and a closed `Details` block for IDs, paths and other internals.
 * - `computeSplineGraphLayout`, `splineGraphKey`, `splineGraphList`: the pure
 *   layout, keyboard and list functions, for tests and custom surfaces.
 */
const read = (text: string): SplineGraphState => {
  const [view, selectedId, focusedId] = text.split("|")
  return {
    view: view === "list" ? "list" : "graph",
    selectedId: selectedId ? selectedId : null,
    focusedId: focusedId ? focusedId : null
  }
}
const write = (state: SplineGraphState): string =>
  `${state.view}|${state.selectedId ?? ""}|${state.focusedId ?? ""}`

export default defineStories({
  group: "Patterns",
  title: "SplineGraph",
  covers: ["SplineGraphInspector"],
  spec: "COMPONENT-LIBRARY.md#427-splinegraph",
  status: "stable",
  tokens: [
    "--oa-void",
    "--oa-surface-0",
    "--oa-hairline",
    "--oa-hairline-strong",
    "--oa-ink-primary",
    "--oa-ink-body",
    "--oa-ink-muted",
    "--oa-ink-faint",
    "--oa-grid-dot",
    "--oa-grid-pitch",
    "--oa-ease",
    "--oa-dur-base"
  ],
  args: {
    nodes: control.select([3, 8, 20, 60], 8),
    layout: control.select(["radial", "tree"], "radial"),
    running: control.boolean(false),
    rail: control.boolean(false),
    state: control.text("graph||")
  },
  render: (h, args, ctx) => {
    const fixture = splineGraphFixtures[args.nodes]
    const state = read(args.state)
    const selected = fixture.nodes.find((node) => node.id === state.selectedId)
    const running = selected?.ring === "ok" || selected?.ring === "working"
    return h.div
      .style({ width: "100%", height: args.nodes === 60 ? "640px" : "520px" })
      .children(
        SplineGraph(h, {
          label: fixture.label,
          nodes: fixture.nodes,
          edges: fixture.edges,
          rootId: fixture.rootId,
          layout: args.layout,
          running: args.running,
          compact: ctx.viewport === 390,
          state,
          onState: (next) => ctx.set("state", write(next)),
          rail: args.rail
            ? WordSwitcher(h, {
              key: `${ctx.key}-modes`,
              label: "Show",
              words: [
                { value: "all", word: "All" },
                { value: "machines", word: "Machines" },
                { value: "sandboxes", word: "Sandboxes" }
              ],
              value: "all",
              onSelect: (value) => ctx.action("Mode", value)
            })
            : undefined,
          corner: GlyphTile(h, {
            icon: "plus",
            label: "Add",
            size: "dock",
            onPress: ctx.action("Add"),
            testId: "graph-add"
          }),
          inspector: selected !== undefined
            ? SplineGraphInspector(h, {
              key: `${ctx.key}-inspector`,
              card: {
                name: selected.label,
                ring: splineGraphInspectorRing(selected),
                bullets: selected.kind === "person" ? ["Member"] : ["2 projects", "Used today"],
                action: selected.kind === "person"
                  ? undefined
                  : { label: running ? "Stop" : "Start", onPress: ctx.action(running ? "Stop" : "Start", selected.id) }
              },
              menu: [{ value: "remove", label: "Remove", danger: true, onPick: ctx.action("Remove", selected.id) }],
              details: [{ label: "Address", value: `${selected.id}.local` }],
              detailsOpen: false,
              onDetailsOpen: (open) => ctx.action("Details", String(open)),
              testId: "graph-inspect"
            })
            : undefined,
          testId: "graph"
        })
      )
  },
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("graph-canvas")).toHaveAttribute("role", "application")
          yield* play.expect(Locator.testId("graph-node-studio")).toHaveAttribute("aria-label", "Studio, Running")
          yield* play.expect(Locator.testId("graph-inspector")).toBeAbsent()
        })
    },
    Three: { args: { nodes: 3 }, budget: { words: 4 } },
    Twenty: { args: { nodes: 20 }, budget: { words: 25 } },
    Sixty: {
      args: { nodes: 60 },
      budget: { words: 110 },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.click(Locator.testId("graph-view"))
          yield* play.expect(Locator.testId("graph-list")).toExist()
          yield* play.expect(Locator.testId("graph-canvas")).toBeAbsent()
        })
    },
    Selected: {
      args: { state: "graph|studio|studio" },
      budget: { words: 22 },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("graph-inspector")).toExist()
          yield* play.click(Locator.testId("graph-node-studio"))
          yield* play.expect(Locator.testId("graph-inspector")).toBeAbsent()
        })
    },
    Keyboard: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.focus(Locator.testId("graph-canvas"))
          yield* play.keydown(Locator.testId("graph-canvas"), "ArrowDown")
          yield* play.keydown(Locator.testId("graph-canvas"), "ArrowUp")
          yield* play.expect(Locator.testId("graph-canvas")).toHaveAttribute(
            "aria-activedescendant",
            "graph-node-studio"
          )
          yield* play.keydown(Locator.testId("graph-canvas"), "Enter")
          yield* play.expect(Locator.testId("graph-inspector")).toExist()
          yield* play.keydown(Locator.testId("graph-canvas"), "Escape")
          yield* play.expect(Locator.testId("graph-inspector")).toBeAbsent()
        })
    },
    Running: { args: { running: true } },
    RunningTwenty: { args: { nodes: 20, running: true }, budget: { words: 20 } },
    Rail: { args: { rail: true }, budget: { words: 14 } },
    List: { args: { nodes: 60, state: "list||" }, budget: { words: 110 } },
    Tree: { args: { layout: "tree", nodes: 20 }, budget: { words: 25 } },
    Matrix: { matrix: { layout: "*", nodes: [3, 8] } }
  },
  budget: { words: 11 }
})
