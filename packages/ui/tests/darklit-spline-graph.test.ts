import { describe, expect, it } from "vitest"
import { InspectorCard } from "../src/InspectorCard.ts"
import {
  computeSplineGraphLayout,
  isSplineGraphKey,
  SPLINE_GRAPH_INITIAL_STATE,
  SplineGraph,
  type SplineGraphLayout,
  type SplineGraphState,
  splineGraphKey,
  splineGraphLabelWidth,
  splineGraphList,
  splineGraphNodeName,
  splineGraphPress
} from "../src/SplineGraph.ts"
import { splineGraphFixtures } from "../src/SplineGraph.fixtures.ts"
import { cssRule, darklitCss, renderView, visibleText } from "./darklit-helpers.ts"

const sizes = [3, 8, 20, 60] as const
const layoutOf = (size: 3 | 8 | 20 | 60, layout: "radial" | "tree" = "radial", running = false) => {
  const fixture = splineGraphFixtures[size]
  return computeSplineGraphLayout({ ...fixture, layout, running })
}

interface Box {
  readonly id: string
  readonly left: number
  readonly right: number
  readonly top: number
  readonly bottom: number
}

/** The estimated box of every label that is drawn at rest. */
const labelBoxes = (layout: SplineGraphLayout): Array<Box> =>
  layout.nodes.filter((placed) => placed.labelShown).map((placed) => {
    const width = splineGraphLabelWidth(placed.node.label)
    const half = placed.depth === 0 ? 20 : 12
    switch (placed.labelSide) {
      case "right":
        return { id: placed.node.id, left: placed.x + half + 2, right: placed.x + half + 2 + width, top: placed.y - 8, bottom: placed.y + 8 }
      case "left":
        return { id: placed.node.id, left: placed.x - half - 2 - width, right: placed.x - half - 2, top: placed.y - 8, bottom: placed.y + 8 }
      case "above":
        return { id: placed.node.id, left: placed.x - width / 2, right: placed.x + width / 2, top: placed.y - half - 18, bottom: placed.y - half - 2 }
      case "below":
        return { id: placed.node.id, left: placed.x - width / 2, right: placed.x + width / 2, top: placed.y + half + 2, bottom: placed.y + half + 18 }
    }
  })

const overlaps = (boxes: ReadonlyArray<Box>): Array<string> => {
  const out: Array<string> = []
  for (let a = 0; a < boxes.length; a++) {
    for (let b = a + 1; b < boxes.length; b++) {
      const one = boxes[a] as Box
      const two = boxes[b] as Box
      if (one.left < two.right && two.left < one.right && one.top < two.bottom && two.top < one.bottom) {
        out.push(`${one.id}/${two.id}`)
      }
    }
  }
  return out
}

describe("SplineGraph layout (#14433, DESIGN-SYSTEM §5.4)", () => {
  it("is deterministic: the same input gives the same layout", () => {
    for (const size of sizes) {
      for (const kind of ["radial", "tree"] as const) {
        expect(layoutOf(size, kind)).toEqual(layoutOf(size, kind))
      }
    }
    // The order of edges does not move a node.
    const fixture = splineGraphFixtures[20]
    const reversed = computeSplineGraphLayout({ ...fixture, edges: [...fixture.edges].reverse() })
    expect(reversed.nodes).toEqual(layoutOf(20).nodes)
  })

  it("puts the root at the centre and every node inside the canvas", () => {
    for (const size of sizes) {
      const layout = layoutOf(size)
      const root = layout.nodes.find((placed) => placed.depth === 0)
      expect(root?.node.id).toBe(splineGraphFixtures[size].rootId)
      expect(root?.x).toBe(layout.width / 2)
      expect(root?.y).toBe(layout.height / 2)
      expect(layout.nodes).toHaveLength(size)
      for (const placed of layout.nodes) {
        expect(placed.x).toBeGreaterThan(0)
        expect(placed.x).toBeLessThan(layout.width)
        expect(placed.y).toBeGreaterThan(0)
        expect(placed.y).toBeLessThan(layout.height)
      }
    }
  })

  it("balances a radial layout about the centre", () => {
    for (const size of sizes) {
      const layout = layoutOf(size)
      const ring = layout.nodes.filter((placed) => placed.depth === 1)
      const meanX = ring.reduce((sum, placed) => sum + placed.x - layout.centre.x, 0) / ring.length
      expect(Math.abs(meanX), `${size} nodes`).toBeLessThan((layout.rings[0] ?? 0) * 0.2)
    }
  })

  it("keeps nodes apart and labels from overlapping", () => {
    for (const size of sizes) {
      for (const kind of ["radial", "tree"] as const) {
        const layout = layoutOf(size, kind)
        expect(overlaps(labelBoxes(layout)), `${size} ${kind}`).toEqual([])
        for (let a = 0; a < layout.nodes.length; a++) {
          for (let b = a + 1; b < layout.nodes.length; b++) {
            const one = layout.nodes[a]!
            const two = layout.nodes[b]!
            expect(Math.hypot(one.x - two.x, one.y - two.y), `${one.node.id}/${two.node.id}`).toBeGreaterThanOrEqual(17)
          }
        }
      }
    }
  })

  it("fits a small graph on a phone when compact", () => {
    for (const size of [3, 8] as const) {
      const layout = computeSplineGraphLayout({ ...splineGraphFixtures[size], compact: true })
      expect(layout.width, `${size} nodes`).toBeLessThanOrEqual(390)
      expect(overlaps(labelBoxes(layout))).toEqual([])
    }
  })

  it("draws one cubic Bezier per edge", () => {
    const layout = layoutOf(20)
    expect(layout.edges).toHaveLength(19)
    for (const edge of layout.edges) expect(edge.d).toMatch(/^M [\d.]+ [\d.]+ C [-\d.]+ [-\d.]+, [-\d.]+ [-\d.]+, [\d.]+ [\d.]+$/)
    expect(layout.rings).toHaveLength(2)
  })

  it("hides labels above 7 nodes while work runs, and always for quiet nodes", () => {
    expect(layoutOf(3, "radial", true).nodes.every((placed) => placed.labelShown)).toBe(true)
    expect(layoutOf(8, "radial", true).nodes.some((placed) => placed.labelShown)).toBe(false)
    expect(layoutOf(8).nodes.every((placed) => placed.labelShown)).toBe(true)
    const teams = layoutOf(20)
    expect(teams.nodes.filter((placed) => placed.node.kind === "person").some((placed) => placed.labelShown)).toBe(false)
    expect(teams.nodes.find((placed) => placed.node.id === "design")?.labelShown).toBe(true)
  })

  it("hangs a node no edge reaches from the root, and ignores duplicates", () => {
    const layout = computeSplineGraphLayout({
      nodes: [{ id: "a", label: "A" }, { id: "b", label: "B" }, { id: "b", label: "Again" }, { id: "c", label: "C" }],
      edges: [{ from: "a", to: "b" }, { from: "a", to: "missing" }]
    })
    expect(layout.nodes.map((placed) => [placed.node.id, placed.parentId])).toEqual([["a", null], ["b", "a"], ["c", "a"]])
    expect(computeSplineGraphLayout({ nodes: [], edges: [] }).rootId).toBeNull()
  })

  it("lays a tree out in columns by depth", () => {
    const layout = layoutOf(20, "tree")
    const columns = new Set(layout.nodes.map((placed) => `${placed.depth}:${placed.x}`))
    expect(columns.size).toBe(3)
    const design = layout.nodes.find((placed) => placed.node.id === "design")!
    const members = layout.nodes.filter((placed) => placed.parentId === "design")
    expect(design.y).toBe((members[0]!.y + members[members.length - 1]!.y) / 2)
  })
})

describe("SplineGraph keyboard (#14433)", () => {
  const layout = layoutOf(20)
  const start: SplineGraphState = SPLINE_GRAPH_INITIAL_STATE
  const press = (state: SplineGraphState, ...keys: ReadonlyArray<string>) =>
    keys.reduce((current, key) => splineGraphKey(layout, current, key), state)

  it("knows its keys", () => {
    for (const key of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Enter", " ", "Escape", "Home"]) {
      expect(isSplineGraphKey(key)).toBe(true)
    }
    expect(isSplineGraphKey("Tab")).toBe(false)
    expect(isSplineGraphKey("a")).toBe(false)
  })

  it("starts at the centre and moves along edges", () => {
    expect(press(start, "ArrowRight").focusedId).toBe("personal")
    const team = press(start, "ArrowRight", "ArrowRight").focusedId
    expect(layout.edges.some((edge) => edge.from === "personal" && edge.to === team)).toBe(true)
    const teamNode = layout.nodes.find((placed) => placed.node.id === team)!
    expect(teamNode.x).toBeGreaterThan(layout.centre.x)
    // Out to a member, and back along the same edge.
    const member = press(start, "ArrowRight", "ArrowRight", "ArrowRight").focusedId
    expect(layout.edges.some((edge) => edge.from === team && edge.to === member)).toBe(true)
    expect(press(start, "ArrowRight", "ArrowRight", "ArrowRight", "ArrowLeft").focusedId).toBe(team)
    expect(press(start, "ArrowRight", "ArrowRight", "ArrowLeft").focusedId).toBe("personal")
    expect(press(start, "ArrowRight", "ArrowLeft").focusedId).not.toBe("personal")
  })

  it("moves between siblings when no edge leads that way", () => {
    const member = press(start, "ArrowRight", "ArrowRight", "ArrowRight")
    const sibling = splineGraphKey(layout, member, "ArrowDown").focusedId
    expect(sibling).not.toBe(member.focusedId)
    const parentOf = (id: string | null) => layout.nodes.find((placed) => placed.node.id === id)?.parentId
    expect(parentOf(sibling)).toBe(parentOf(member.focusedId))
  })

  it("selects with Enter and Space, clears with Escape, returns with Home", () => {
    const focused = press(start, "ArrowRight", "ArrowRight")
    const selected = splineGraphKey(layout, focused, "Enter")
    expect(selected.selectedId).toBe(focused.focusedId)
    expect(splineGraphKey(layout, selected, " ").selectedId).toBeNull()
    expect(splineGraphKey(layout, selected, "Escape")).toEqual({ ...selected, selectedId: null })
    expect(splineGraphKey(layout, focused, "Escape")).toBe(focused)
    expect(splineGraphKey(layout, selected, "Home").focusedId).toBe("personal")
    expect(splineGraphKey(layout, start, "Enter").focusedId).toBe("personal")
  })

  it("toggles selection on press", () => {
    const once = splineGraphPress(start, "design")
    expect(once).toEqual({ view: "graph", selectedId: "design", focusedId: "design" })
    expect(splineGraphPress(once, "design").selectedId).toBeNull()
    expect(splineGraphPress(once, "growth").selectedId).toBe("growth")
  })
})

describe("SplineGraph view (#14433, COMPONENT-LIBRARY §4.27)", () => {
  const render = (size: 3 | 8 | 20 | 60, state: SplineGraphState, extra?: { running?: boolean; inspector?: boolean }) =>
    renderView((h) =>
      SplineGraph(h, {
        ...splineGraphFixtures[size],
        state,
        running: extra?.running,
        onState: () => ({ _tag: "Noop" as const }),
        inspector: extra?.inspector === false ? undefined : InspectorCard(h, { name: "Studio", bullets: ["2 projects"] }),
        testId: "g"
      })
    )

  it("names every node with its state", async () => {
    expect(splineGraphNodeName({ id: "a", label: "Studio", ring: "ok" })).toBe("Studio, Running")
    expect(splineGraphNodeName({ id: "a", label: "Ada", kind: "person" })).toBe("Ada, Person")
    expect(splineGraphNodeName({ id: "a", label: "Tower", ring: "alert", stateLabel: "Stopped" })).toBe("Tower, Stopped")
    const html = await render(8, SPLINE_GRAPH_INITIAL_STATE)
    expect(html).toContain("aria-label=\"Tower, Failed\"")
    expect(html).toContain("aria-label=\"Mini, Working\"")
    expect(html.match(/role="button"/g)).toHaveLength(8)
    expect(html).toContain("aria-roledescription=\"graph\"")
  })

  it("exposes the same data as a visually hidden list", async () => {
    const layout = layoutOf(20)
    const items = splineGraphList(layout)
    expect(items).toHaveLength(20)
    expect(items[0]).toMatchObject({ name: "Personal, Current", level: 1 })
    expect(items[0]?.connections).toEqual(["Platform", "Design", "Research", "Growth"])
    expect(items.find((item) => item.id === "design-susan")).toMatchObject({ level: 3, connections: ["Design"] })
    const html = await render(20, SPLINE_GRAPH_INITIAL_STATE)
    const outline = html.slice(html.indexOf("data-testid=\"g-outline\""))
    expect(html).toMatch(/<ul[^>]*class="oa-sr-only"[^>]*aria-label="Teams list"/)
    expect(outline.match(/<li/g)).toHaveLength(20)
    expect(outline).toContain("Susan, Person. Connects to Design.")
  })

  it("shows the inspector on selection only", async () => {
    expect(await render(8, SPLINE_GRAPH_INITIAL_STATE)).not.toContain("oa-spline-graph-inspector")
    const selected = await render(8, { view: "graph", selectedId: "studio", focusedId: "studio" })
    expect(selected).toContain("oa-spline-graph-inspector")
    expect(selected).toContain("oa-inspector-card")
    expect(selected).toMatch(/data-near="false"/)
    // A selection that is no longer in the graph shows nothing.
    expect(await render(8, { view: "graph", selectedId: "gone", focusedId: null })).not.toContain("oa-spline-graph-inspector")
  })

  it("offers a list with a filter above 12 nodes, and renders it", async () => {
    expect(await render(8, SPLINE_GRAPH_INITIAL_STATE)).not.toContain("data-testid=\"g-view\"")
    const graph = await render(20, SPLINE_GRAPH_INITIAL_STATE)
    expect(graph).toContain("data-testid=\"g-view\"")
    expect(graph).toContain("aria-label=\"List\"")
    const list = await render(60, { ...SPLINE_GRAPH_INITIAL_STATE, view: "list" })
    expect(list).toContain("data-testid=\"g-list\"")
    expect(list).toContain("data-testid=\"g-filter\"")
    expect(list).not.toContain("oa-spline-graph-canvas")
    expect(list).toContain("aria-label=\"Graph\"")
    const none = await render(60, { ...SPLINE_GRAPH_INITIAL_STATE, view: "list", query: "no such node" })
    expect(none).toContain("No matches")
    expect(none).not.toContain("data-testid=\"g-list\"")
  })

  it("keeps labels on demand while work runs above 7 nodes", async () => {
    const running = await render(8, SPLINE_GRAPH_INITIAL_STATE, { running: true })
    expect(running).not.toContain("data-label=\"shown\"")
    const still = await render(8, SPLINE_GRAPH_INITIAL_STATE)
    expect(still).not.toContain("data-label=\"demand\"")
    expect(visibleText(still)).toContain("Studio")
  })
})

describe("SplineGraph styles (#14433)", () => {
  const css = darklitCss()
  it("draws 1px splines on the void, with no shadow and no colour for selection", () => {
    expect(css).toMatch(/\.oa-spline-graph \{\s*position: relative;[^}]*background: var\(--_void\)/)
    expect(css.slice(css.indexOf("SplineGraph (docs"))).not.toMatch(/shadow|blur|perspective|rotate3d/)
    expect(cssRule(css, ".oa-spline-graph-edge {")).toContain("stroke-width: 1px")
    expect(cssRule(css, ".oa-spline-graph-edge[data-near=\"true\"]")).toContain("var(--_ink-muted)")
    expect(cssRule(css, ".oa-spline-graph-node[data-near=\"false\"] {")).toContain("var(--_ink-faint)")
    expect(cssRule(css, ".oa-spline-graph-node[data-selected=\"true\"],")).toContain("var(--_ink-primary)")
  })
  it("shows the dot grid only while the canvas pans", () => {
    expect(cssRule(css, ".oa-spline-graph-grid {")).toContain("display: none")
    expect(css).toMatch(/@container scroll-state\(\(scrollable: x\) or \(scrollable: y\)\) \{\s*\.oa-spline-graph-grid \{\s*display: block/)
    expect(cssRule(css, ".oa-spline-graph[data-pans=\"false\"]")).toContain("display: none")
    expect(css.slice(css.indexOf("SplineGraph (docs"))).not.toMatch(/gradient/)
  })
})
