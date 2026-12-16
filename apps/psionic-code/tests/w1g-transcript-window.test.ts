import { describe, expect, it } from "vitest"
import {
  VirtualizedTranscriptWindow,
  formatEarlierItemsIndicator,
  formatLaterItemsIndicator
} from "../src/tui/transcriptWindow.ts"

interface FakeNode {
  readonly id: string
  readonly kind: string
  readonly version: number
  readonly height: number
  readonly verbose: boolean
  destroyed: boolean
  destroy: () => void
}

function makeFakeNode(
  id: string,
  kind: string,
  version: number,
  height: number,
  verbose: boolean
): FakeNode {
  const node: FakeNode = {
    id,
    kind,
    version,
    height,
    verbose,
    destroyed: false,
    destroy: () => {
      node.destroyed = true
    }
  }
  return node
}

describe("Wave 1G — VirtualizedTranscriptWindow remountVisible() & loadEarlier() scrollTop preservation", () => {
  it("remountVisible() rebuilds mounted nodes in-place for Ctrl+O verbose toggle without losing scrollTop or order", () => {
    const maxMountedItems = 10
    const children: Array<FakeNode> = []
    const unmounted: Array<string> = []
    let verbose = false
    let scrollTop = 42
    let versionCounter = 0

    const countItems = (): number =>
      children.filter((c) => c.kind !== "spacer-top" && c.kind !== "spacer-bottom").length

    const window = new VirtualizedTranscriptWindow<FakeNode>({
      maxMountedItems,
      pageLoadStep: 4,
      container: {
        add: (node, index) => {
          if (index !== undefined && index >= 0 && index <= children.length) {
            children.splice(index, 0, node)
          } else {
            children.push(node)
          }
          expect(countItems()).toBeLessThanOrEqual(maxMountedItems)
        },
        remove: (node) => {
          const idx = children.indexOf(node)
          if (idx >= 0) children.splice(idx, 1)
        },
        insertBefore: (node, anchor) => {
          const idx = children.indexOf(anchor)
          if (idx >= 0) children.splice(idx, 0, node)
          else children.unshift(node)
          expect(countItems()).toBeLessThanOrEqual(maxMountedItems)
        }
      },
      spacer: {
        createSpacer: (_count, dir) =>
          makeFakeNode(`spacer-${dir}`, `spacer-${dir}`, 0, 1, false),
        updateSpacer: () => {}
      },
      scrollViewport: {
        getScrollTop: () => scrollTop,
        setScrollTop: (next) => {
          scrollTop = next
        },
        measureNodeHeight: (node) => node.height
      }
    })

    // Push 15 items (items 6..15 mounted, top spacer present); pin the newest live turn
    for (let i = 1; i <= 15; i += 1) {
      const id = `item-${i}`
      const kind = i % 2 === 0 ? "tool" : "turn"
      window.push({
        id,
        kind,
        pinned: i === 15,
        estimatedLines: 3,
        onUnmount: (n) => {
          unmounted.push(`${n.id}@v${n.version}`)
        },
        createNode: () => {
          versionCounter += 1
          return makeFakeNode(id, kind, versionCounter, verbose ? 10 : 3, verbose)
        }
      })
    }

    const beforeIds = children.map((c) => c.id)
    expect(beforeIds[0]).toBe("spacer-top")
    expect(beforeIds.slice(1)).toEqual([
      "item-6",
      "item-7",
      "item-8",
      "item-9",
      "item-10",
      "item-11",
      "item-12",
      "item-13",
      "item-14",
      "item-15"
    ])
    const prevNodes = children.slice(1, -1)

    // Toggle Ctrl+O verbose ON and remount visible items (pinned item-15 skipped by default)
    verbose = true
    const result = window.remountVisible()
    expect(result.remounted).toBe(9)
    expect(result.skippedPinned).toBe(1)
    expect(result.preservedScrollTop).toBe(42)
    expect(scrollTop).toBe(42)

    // Exact child order preserved, old nodes destroyed & unmounted, new nodes built with verbose=true
    expect(children.map((c) => c.id)).toEqual(beforeIds)
    for (const old of prevNodes) {
      expect(old.destroyed).toBe(true)
    }
    expect(unmounted.length).toBe(5 + 9) // 5 initial evictions + 9 remounts
    const mountedTools = children.filter((c) => c.kind === "tool")
    expect(mountedTools.every((n) => n.verbose === true && n.height === 10)).toBe(true)
    // Pinned item-15 stayed untouched
    expect(window.getMountedNode("item-15")?.verbose).toBe(false)

    // Filtered remount with includePinned: true updates only "turn" items including item-15
    verbose = false
    const turnOnly = window.remountVisible({
      includePinned: true,
      filter: (entry) => entry.kind === "turn"
    })
    expect(turnOnly.remounted).toBe(5)
    expect(window.getMountedNode("item-15")?.verbose).toBe(false)
    expect(window.getMountedNode("item-14")?.verbose).toBe(true) // tool untouched by filter
  })

  it("loadEarlier() preserves scrollTop accurately across variable-height prepends, bottom evictions, and top-spacer removal", () => {
    const maxMountedItems = 6
    const children: Array<FakeNode> = []
    let scrollTop = 2

    // Simulate a real scroll container where each item has a distinct rendered height
    const heightForIndex = (i: number): number => 2 + (i % 5) * 2 // 4,6,8,10,2,4...

    const window = new VirtualizedTranscriptWindow<FakeNode>({
      maxMountedItems,
      pageLoadStep: 4,
      spacerHeight: 1,
      container: {
        add: (node, index) => {
          if (index !== undefined && index >= 0 && index <= children.length) {
            children.splice(index, 0, node)
          } else {
            children.push(node)
          }
        },
        remove: (node) => {
          const idx = children.indexOf(node)
          if (idx >= 0) children.splice(idx, 1)
        },
        insertBefore: (node, anchor) => {
          const idx = children.indexOf(anchor)
          if (idx >= 0) children.splice(idx, 0, node)
          else children.unshift(node)
        }
      },
      spacer: {
        createSpacer: (count, dir) =>
          makeFakeNode(
            dir === "top" ? formatEarlierItemsIndicator(count) : formatLaterItemsIndicator(count),
            `spacer-${dir}`,
            0,
            1,
            false
          ),
        updateSpacer: () => {}
      },
      scrollViewport: {
        getScrollTop: () => scrollTop,
        setScrollTop: (next) => {
          scrollTop = next
        },
        measureNodeHeight: (node) => node.height
      }
    })

    // Push 14 items -> mounted window is items 9..14 (indices 8..13), topSpacer present
    for (let i = 1; i <= 14; i += 1) {
      const h = heightForIndex(i)
      window.push({
        id: `m-${i}`,
        kind: "turn",
        estimatedLines: h,
        createNode: () => makeFakeNode(`m-${i}`, "turn", 1, h, false)
      })
    }

    // Helper: compute vertical offset of a given mounted item id in the scroll container
    const offsetOf = (id: string): number => {
      let y = 0
      for (const child of children) {
        if (child.id === id) return y
        y += child.height
      }
      return -1
    }

    // User scrolled near top (scrollTop = 2), viewing anchor `m-9`
    const anchorBeforeRel = offsetOf("m-9") - scrollTop
    expect(anchorBeforeRel).toBe(1 - 2) // top spacer height 1, scrollTop 2

    // Step 1: Load 4 earlier items (`m-5..m-8`), simultaneously evicting 4 from bottom (`m-11..m-14`).
    // Top spacer remains because `m-1..m-4` are still hidden above.
    const expectedPrepended1 =
      heightForIndex(5) + heightForIndex(6) + heightForIndex(7) + heightForIndex(8)
    const res1 = window.loadEarlierWithScrollAdjustment(4)
    expect(res1.loaded).toBe(4)
    expect(res1.prependedLines).toBe(expectedPrepended1)
    expect(res1.scrollTopDelta).toBe(expectedPrepended1)
    expect(scrollTop).toBe(2 + expectedPrepended1)
    // Visual viewport position of anchor `m-9` is IDENTICAL (zero viewport jump!)
    expect(offsetOf("m-9") - scrollTop).toBe(anchorBeforeRel)

    // Step 2: Scroll near top again and load the remaining 4 items (`m-1..m-4`).
    // Now topSpacer is REMOVED (1 line shorter), so scrollTopDelta = prependedLines - 1!
    scrollTop = 3
    const anchor2BeforeRel = offsetOf("m-5") - scrollTop
    const expectedPrepended2 =
      heightForIndex(1) + heightForIndex(2) + heightForIndex(3) + heightForIndex(4)
    const scrollRes = window.onScrollPosition({
      scrollTop,
      scrollHeight: 200,
      viewportHeight: 30,
      thresholdLines: 5
    })
    expect(scrollRes.loadedEarlier).toBe(4)
    expect(scrollRes.scrollTopDelta).toBe(expectedPrepended2 - 1)
    expect(scrollTop).toBe(3 + expectedPrepended2 - 1)
    expect(window.getStats().hasTopSpacer).toBe(false)
    // Visual viewport position of anchor `m-5` is IDENTICAL even across top-spacer removal!
    expect(offsetOf("m-5") - scrollTop).toBe(anchor2BeforeRel)
  })

  it("supports recordMeasuredHeight() and invalidateMeasuredHeights() for resize reflow", () => {
    const children: Array<FakeNode> = []
    let scrollTop = 0

    const window = new VirtualizedTranscriptWindow<FakeNode>({
      maxMountedItems: 2,
      pageLoadStep: 1,
      container: {
        add: (node, index) => {
          if (index !== undefined) children.splice(index, 0, node)
          else children.push(node)
        },
        remove: (node) => {
          const idx = children.indexOf(node)
          if (idx >= 0) children.splice(idx, 1)
        }
      },
      scrollViewport: {
        getScrollTop: () => scrollTop,
        setScrollTop: (next) => {
          scrollTop = next
        }
      }
    })

    for (let i = 1; i <= 3; i += 1) {
      window.push({
        id: `n-${i}`,
        kind: "turn",
        estimatedLines: 3,
        createNode: () => ({
          id: `n-${i}`,
          kind: "turn",
          version: 1,
          height: 0, // zero intrinsic height -> falls back to measuredLines / estimatedLines
          verbose: false,
          destroyed: false,
          destroy: () => {}
        })
      })
    }

    expect(window.recordMeasuredHeight("n-1", 12)).toBe(true)
    const r1 = window.loadEarlierWithScrollAdjustment(1)
    expect(r1.prependedLines).toBe(12)
    expect(scrollTop).toBe(12)

    window.invalidateMeasuredHeights()
    expect(window.recordMeasuredHeight("nonexistent", 5)).toBe(false)
  })
})
