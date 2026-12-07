import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  ConnectorTree,
  type ConnectorTreeNode,
  type ConnectorTreeState,
  connectorTreeKey,
  connectorTreePath,
  connectorTreePress,
  connectorTreeRows,
  defineConnectorTree,
  isConnectorTreeKey,
  limitConnectorTree
} from "../src/ConnectorTree.ts"
import { visibleText } from "../src/library/story.ts"
import { cssRule, darklitCss } from "./darklit-helpers.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

const nodes = defineConnectorTree([
  {
    id: "threads",
    label: "Threads",
    children: [{ id: "t1", label: "Fix login" }, { id: "t2", label: "Ship docs", disabled: true }, { id: "t3", label: "Rename" }]
  },
  {
    id: "projects",
    label: "Projects",
    children: [
      { id: "p1", label: "OpenAgents", children: [{ id: "p1a", label: "Issues" }, { id: "p1b", label: "Files" }] },
      { id: "p2", label: "Website" }
    ]
  },
  { id: "agents", label: "Agents" },
  { id: "settings", label: "Settings", children: [{ id: "s1", label: "Credits" }] }
])

const ids = (state: ConnectorTreeState) => connectorTreeRows(nodes, state.openPath).map((row) => row.id)
const press = (state: ConnectorTreeState, ...keys: ReadonlyArray<string>) =>
  keys.reduce((current, key) => connectorTreeKey(nodes, current, key).state, state)

describe("ConnectorTree logic (#14429, DESIGN-SYSTEM §5.7)", () => {
  it("shows the roots, and the children along the one open path", () => {
    expect(ids({ focusedId: null, openPath: [] })).toEqual(["threads", "projects", "agents", "settings"])
    expect(ids({ focusedId: null, openPath: ["projects", "p1"] })).toEqual([
      "threads",
      "projects",
      "p1",
      "p1a",
      "p1b",
      "p2",
      "agents",
      "settings"
    ])
    const rows = connectorTreeRows(nodes, ["projects", "p1"])
    expect(rows.find((row) => row.id === "p1a")).toMatchObject({ level: 3, parentId: "p1", position: 1, setSize: 2 })
    expect(connectorTreePath(nodes, "p1b")).toEqual(["projects", "p1", "p1b"])
    expect(connectorTreePath(nodes, "nope")).toEqual([])
  })

  it("moves with up, down, Home and End, and skips disabled rows", () => {
    const start: ConnectorTreeState = { focusedId: null, openPath: ["threads"] }
    expect(press(start, "ArrowDown").focusedId).toBe("threads")
    expect(press(start, "ArrowDown", "ArrowDown").focusedId).toBe("t1")
    expect(press(start, "ArrowDown", "ArrowDown", "ArrowDown").focusedId).toBe("t3")
    expect(press(start, "ArrowDown", "ArrowDown", "ArrowDown", "ArrowUp").focusedId).toBe("t1")
    expect(press(start, "End").focusedId).toBe("settings")
    expect(press(start, "End", "ArrowDown").focusedId).toBe("settings")
    expect(press(start, "End", "Home").focusedId).toBe("threads")
    expect(press(start, "Home", "ArrowUp").focusedId).toBe("threads")
  })

  it("opens with right, enters with right again, closes with left, and returns to the parent", () => {
    const start: ConnectorTreeState = { focusedId: "projects", openPath: [] }
    const opened = press(start, "ArrowRight")
    expect(opened).toEqual({ focusedId: "projects", openPath: ["projects"] })
    const inside = press(opened, "ArrowRight")
    expect(inside.focusedId).toBe("p1")
    const deeper = press(inside, "ArrowRight", "ArrowRight")
    expect(deeper).toEqual({ focusedId: "p1a", openPath: ["projects", "p1"] })
    expect(press(deeper, "ArrowRight")).toEqual(deeper)
    const back = press(deeper, "ArrowLeft")
    expect(back.focusedId).toBe("p1")
    const closed = press(back, "ArrowLeft")
    expect(closed).toEqual({ focusedId: "p1", openPath: ["projects"] })
    expect(press(closed, "ArrowLeft", "ArrowLeft")).toEqual({ focusedId: "projects", openPath: [] })
  })

  it("keeps one branch open at a time", () => {
    const first = connectorTreePress(nodes, { focusedId: null, openPath: [] }, "threads").state
    expect(first.openPath).toEqual(["threads"])
    const second = connectorTreePress(nodes, first, "settings").state
    expect(second.openPath).toEqual(["settings"])
    expect(ids(second)).not.toContain("t1")
    const nested = connectorTreePress(nodes, { focusedId: null, openPath: ["projects"] }, "p1").state
    expect(nested.openPath).toEqual(["projects", "p1"])
    expect(connectorTreePress(nodes, nested, "p1").state.openPath).toEqual(["projects"])
  })

  it("selects a leaf with Enter or Space, and never a disabled row", () => {
    const state: ConnectorTreeState = { focusedId: "agents", openPath: [] }
    expect(connectorTreeKey(nodes, state, "Enter").selected).toBe("agents")
    expect(connectorTreeKey(nodes, state, " ").selected).toBe("agents")
    expect(connectorTreeKey(nodes, { focusedId: "threads", openPath: [] }, "Enter")).toEqual({
      state: { focusedId: "threads", openPath: ["threads"] }
    })
    expect(connectorTreePress(nodes, { focusedId: null, openPath: ["threads"] }, "t2").selected).toBeUndefined()
    expect(isConnectorTreeKey("Tab")).toBe(false)
    expect(isConnectorTreeKey("ArrowLeft")).toBe(true)
  })

  it("enforces 5 roots, 6 children and 3 levels, with a warning for each", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const leaf = (id: string): ConnectorTreeNode => ({ id, label: id })
    const wide: ReadonlyArray<ConnectorTreeNode> = [
      { id: "r1", label: "Root one", children: Array.from({ length: 8 }, (_, i) => leaf(`c${i}`)) },
      {
        id: "r2",
        label: "A label of five words",
        children: [{ id: "l2", label: "Two", children: [{ id: "l3", label: "Three", children: [leaf("l4")] }] }]
      },
      leaf("r3"),
      leaf("r4"),
      leaf("r5"),
      leaf("r6"),
      leaf("r7")
    ]
    const limited = limitConnectorTree(wide)
    expect(limited).toHaveLength(5)
    expect(limited[0]?.children).toHaveLength(6)
    expect(limited[1]?.children?.[0]?.children?.[0]).toEqual({ id: "l3", label: "Three" })
    const messages = warn.mock.calls.map((call) => String(call[0]))
    expect(messages.some((m) => m.includes("has 7 roots, the limit is 5"))).toBe(true)
    expect(messages.some((m) => m.includes("has 8 children, the limit is 6"))).toBe(true)
    expect(messages.some((m) => m.includes("the limit is 3 levels"))).toBe(true)
    expect(messages.some((m) => m.includes("label has 5 words, the budget is 2"))).toBe(true)
    // A name the person gave is not held to the budget.
    warn.mockClear()
    limitConnectorTree([{ id: "t", label: "Fix the login redirect on Safari", named: true }])
    expect(warn).not.toHaveBeenCalled()
    // The authoring type refuses the same things at compile time.
    // @ts-expect-error six roots
    defineConnectorTree([leaf("a"), leaf("b"), leaf("c"), leaf("d"), leaf("e"), leaf("f")])
  })
})

describe("ConnectorTree (#14429, COMPONENT-LIBRARY §4.20)", () => {
  const selected: Array<string> = []
  const Harness = Html.component({
    name: "ConnectorTreeHarness",
    props: Schema.Struct({ currentId: Schema.optional(Schema.String), density: Schema.optional(Schema.String) }),
    model: Schema.Struct({}),
    message: UiSchema.TaggedEnum({ Selected: { id: Schema.String } }),
    restore: false
  }).make({
    init: () => ({}),
    update: {
      Selected: ($, { id }) => {
        selected.push(id)
        return $.model
      }
    },
    view: (h) =>
      ConnectorTree(h, {
        props: {
          label: "Navigation",
          nodes,
          currentId: h.props.currentId,
          density: h.props.density as "tree" | "rail" | "tiles" | undefined,
          testId: "nav"
        },
        onEmit: { Selected: ({ id }) => ({ _tag: "Selected" as const, id }) }
      })
  })

  it("renders a named tree of closed roots", async () => {
    const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Harness, {}))
    expect(html).toContain('role="tree"')
    expect(html).toContain('aria-label="Navigation"')
    expect(html).toContain('tabindex="0"')
    expect(html.match(/role="treeitem"/g)).toHaveLength(4)
    expect(html.match(/aria-expanded="false"/g)).toHaveLength(3)
    expect(html).toContain('aria-level="1"')
    expect(html).toContain('aria-setsize="4"')
    expect(html).not.toContain('role="group"')
    expect(visibleText(html)).toBe("Threads Projects Agents Settings")
  })

  it("opens down to the current place and marks it", async () => {
    const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Harness, { currentId: "p1b" }))
    expect(html.match(/aria-expanded="true"/g)).toHaveLength(2)
    expect(html).toMatch(/id="nav-item-p1b"[^>]*aria-level="3"[^>]*aria-current="page"/)
    expect(html.match(/role="group"/g)).toHaveLength(2)
  })

  it("works from the keyboard through aria-activedescendant, and emits the selection", async () => {
    selected.length = 0
    await Effect.runPromise(
      Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Harness, {})
        const tree = Locator.testId("nav")
        yield* play.focus(tree)
        yield* play.expect(tree).toHaveAttribute("aria-activedescendant", "nav-item-threads")
        yield* play.keydown(tree, "ArrowRight")
        yield* play.expect(Locator.testId("nav-item-threads")).toHaveAttribute("aria-expanded", "true")
        yield* play.keydown(tree, "ArrowRight")
        yield* play.expect(tree).toHaveAttribute("aria-activedescendant", "nav-item-t1")
        yield* play.expect(Locator.testId("nav-item-t1")).toHaveAttribute("data-focused", "true")
        yield* play.keydown(tree, "Enter")
        expect(selected).toEqual(["t1"])
        yield* play.keydown(tree, "ArrowLeft")
        yield* play.keydown(tree, "ArrowLeft")
        yield* play.expect(Locator.testId("nav-item-threads")).toHaveAttribute("aria-expanded", "false")
        yield* play.expect(Locator.testId("nav-item-t1")).toBeAbsent()
        yield* play.keydown(tree, "Tab")
        yield* play.expectIgnored()
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("opens one branch at a time on press", async () => {
    await Effect.runPromise(
      Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Harness, {})
        yield* play.click(Locator.testId("nav-row-threads"))
        yield* play.expect(Locator.testId("nav-item-t1")).toExist()
        yield* play.click(Locator.testId("nav-row-settings"))
        yield* play.expect(Locator.testId("nav-item-s1")).toExist()
        yield* play.expect(Locator.testId("nav-item-t1")).toBeAbsent()
        yield* play.expect(Locator.attr("aria-expanded", "true")).toHaveCount(1)
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("renders the rail and tile densities from the same list", async () => {
    const rail = await Effect.runPromise(HtmlServer.renderToHtml(Harness, { density: "rail" }))
    expect(rail.html).toContain('data-density="rail"')
    expect(rail.html).toContain('aria-orientation="horizontal"')
    expect(rail.html.match(/data-static="true"/g)).toHaveLength(4)
    expect(rail.html).not.toContain("aria-expanded")
    expect(visibleText(rail.html)).toBe("Threads Projects Agents Settings")
    const tiles = await Effect.runPromise(HtmlServer.renderToHtml(Harness, { density: "tiles" }))
    expect(visibleText(tiles.html)).toBe("")
    expect(tiles.html.match(/aria-label="(Threads|Projects|Agents|Settings)"/g)).toHaveLength(4)
  })

  it("uses a 22px row, a 20px indent and a 1px connector with an 8px elbow, and no row fill", () => {
    const css = darklitCss()
    const root = cssRule(css, ".oa-tree {")
    expect(root).toContain("--_tree-row: var(--oa-tree-row, 22px)")
    expect(root).toContain("--_tree-indent: var(--oa-tree-indent, 20px)")
    expect(root).toContain("--_tree-elbow: var(--oa-tree-elbow, 8px)")
    const elbow = cssRule(css, ".oa-tree-group > .oa-tree-item::before")
    expect(elbow).toContain("border-left: 1px solid var(--_tree-line)")
    expect(elbow).toContain("border-bottom-left-radius: var(--_tree-elbow)")
    const focus = cssRule(css, '.oa-tree-item[aria-current="page"] > .oa-tree-row,')
    expect(focus).toContain("color: var(--_ink-primary)")
    expect(focus).not.toMatch(/^\s*background/m)
    expect(cssRule(css, ".oa-tree-group {")).toContain("oa-tree-slide var(--_dur-base) var(--_ease)")
    expect(cssRule(css, ".oa-dimmed {")).toContain("opacity: var(--oa-dim, 0.15)")
  })
})
