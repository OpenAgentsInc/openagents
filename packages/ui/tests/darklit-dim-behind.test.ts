import { describe, expect, it } from "vitest"
import { DimBehind } from "../src/DimBehind.ts"
import { DIM_BEHIND_ATTRIBUTE, dimBehind, type DimBehindNode } from "../src/dom/index.ts"
import { ControlledPopover } from "../src/Popover.ts"
import { MoreMenu } from "../src/Menu.ts"
import { cssRule, darklitCss, renderView } from "./darklit-helpers.ts"

interface FakeNode extends DimBehindNode {
  readonly name: string
  readonly attributes: Map<string, string>
  parentElement: FakeNode | null
  readonly children: Array<FakeNode>
}

const node = (name: string, options: { tag?: string; className?: string } = {}, children: Array<FakeNode> = []): FakeNode => {
  const classes = (options.className ?? "").split(" ")
  const self: FakeNode = {
    name,
    tagName: options.tag ?? "DIV",
    parentElement: null,
    children,
    attributes: new Map(),
    classList: { contains: (value) => classes.includes(value) },
    setAttribute: (key, value) => void self.attributes.set(key, value),
    removeAttribute: (key) => void self.attributes.delete(key)
  }
  for (const child of children) child.parentElement = self
  return self
}

const dimmedNames = (nodes: ReadonlyArray<FakeNode>): Array<string> =>
  nodes.filter((item) => item.attributes.has(DIM_BEHIND_ATTRIBUTE)).map((item) => item.name)

/** html > body > [app > [sidebar > [row, wrapper], main], portal, script] */
const page = () => {
  const wrapper = node("wrapper")
  const row = node("row")
  const sidebar = node("sidebar", {}, [row, wrapper])
  const main = node("main")
  const app = node("app", {}, [sidebar, main])
  const portal = node("portal", { className: "oa-dialog-portal" })
  const script = node("script", { tag: "SCRIPT" })
  const body = node("body", { tag: "BODY" }, [app, portal, script])
  const head = node("head", { tag: "HEAD" })
  node("html", { tag: "HTML" }, [head, body])
  return { wrapper, row, sidebar, main, app, portal, script, body, head, all: [wrapper, row, sidebar, main, app, portal, script, body, head] }
}

describe("Dim, don't cover: menus and popovers dim what is behind them (#14429)", () => {
  it("dims everything off the path from the anchor to the body, and nothing on it", () => {
    const tree = page()
    const release = dimBehind(tree.wrapper)
    expect(dimmedNames(tree.all)).toEqual(["row", "main"])
    release()
    expect(dimmedNames(tree.all)).toEqual([])
  })

  it("keeps portals, positioners and non-visual tags lit, and stops at the body", () => {
    const tree = page()
    dimBehind(tree.wrapper)
    expect(tree.portal.attributes.has(DIM_BEHIND_ATTRIBUTE)).toBe(false)
    expect(tree.script.attributes.has(DIM_BEHIND_ATTRIBUTE)).toBe(false)
    expect(tree.head.attributes.has(DIM_BEHIND_ATTRIBUTE)).toBe(false)
  })

  it("keeps a node dim until every open surface that dimmed it has closed", () => {
    const tree = page()
    const first = dimBehind(tree.wrapper)
    const second = dimBehind(tree.row)
    expect(dimmedNames(tree.all)).toEqual(["wrapper", "row", "main"])
    first()
    first()
    expect(dimmedNames(tree.all)).toEqual(["wrapper", "main"])
    second()
    expect(dimmedNames(tree.all)).toEqual([])
  })

  it("renders its marker only while open, and never a scrim", async () => {
    const closed = await renderView((h) => DimBehind(h, false))
    expect(closed).not.toContain("dim-behind")
    const open = await renderView((h) => DimBehind(h, true))
    expect(open).toMatch(/<span[^>]*hidden[^>]*data-slot="dim-behind"/)
    const menu = await renderView((h) =>
      MoreMenu(h, { key: "m", label: "More", items: [{ value: "a", label: "Rename" }], onPick: () => undefined })
    )
    const popover = await renderView((h) =>
      ControlledPopover(h, { open: false, triggerLabel: "Open", onOpenChange: () => undefined, children: "Body" })
    )
    for (const html of [menu, popover]) {
      expect(html).not.toContain("dim-behind")
      expect(html).not.toMatch(/backdrop|scrim/)
    }
  })

  it("lowers opacity to --oa-dim-menu with no colour or blur, and honours reduced motion", () => {
    const css = darklitCss()
    const start = css.indexOf("  [data-oa-dim-behind] {\n    opacity")
    expect(start).toBeGreaterThan(0)
    const rule = cssRule(css.slice(start), "[data-oa-dim-behind]")
    expect(rule).toContain("opacity: var(--oa-dim-menu, 0.575)")
    expect(rule).toContain("transition: opacity var(--oa-dur-base, 220ms)")
    expect(rule).not.toMatch(/background|backdrop-filter|filter|box-shadow/)
    const reduced = css.slice(start, css.indexOf("ViewDock", start))
    expect(reduced).toMatch(/prefers-reduced-motion: reduce[\s\S]*\[data-oa-dim-behind\],\s*\.oa-dimmed \{\s*transition: none;/)
  })
})
