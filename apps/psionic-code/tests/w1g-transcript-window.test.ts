import { execFileSync } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import {
  VirtualizedTranscriptWindow,
  formatEarlierItemsIndicator,
  formatLaterItemsIndicator
} from "../src/tui/transcriptWindow.ts"

const PKG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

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

const OPENTUI_TEST_HELPERS = `
function assert(cond, msg) {
  if (!cond) throw new Error("Assertion failed: " + msg)
}
function collectRenderables(node, out = []) {
  out.push(node)
  for (const child of node.getChildren()) {
    collectRenderables(child, out)
  }
  return out
}
function collectTextContent(node) {
  const parts = []
  for (const item of collectRenderables(node)) {
    if (item instanceof TextRenderable) {
      const c = item.content
      if (typeof c === "string") {
        parts.push(c)
      } else if (c && typeof c === "object" && "chunks" in c) {
        parts.push(c.chunks.map((ch) => ch.text ?? "").join(""))
      }
    }
  }
  return parts.join("\\n")
}
function findById(root, id) {
  return collectRenderables(root).find((n) => n.id === id)
}
function findByPrefix(root, prefix) {
  return collectRenderables(root).find((n) => typeof n.id === "string" && n.id.startsWith(prefix))
}
function clickHeader(cardRoot) {
  const headerRow = cardRoot.getChildren()[0]
  assert(headerRow && typeof headerRow.processMouseEvent === "function", "Expected headerRow on " + cardRoot.id)
  headerRow.processMouseEvent({
    type: "down",
    button: 0,
    x: 0,
    y: 0,
    target: headerRow,
    modifiers: { shift: false, alt: false, ctrl: false },
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault() { this.defaultPrevented = true },
    stopPropagation() { this.propagationStopped = true }
  })
}
function dotNodeOf(cardRoot) {
  const headerRow = cardRoot.getChildren()[0]
  const first = headerRow?.getChildren()[0]
  assert(first instanceof TextRenderable, "Expected dot TextRenderable on " + cardRoot.id)
  return first
}
`

describe("GB-08 (#14864) — O(1) In-Place Blink Mutation & Reduced-Motion Safety (Bun/OpenTUI)", () => {
  it("mutates only active running tool & burst dots across 12 blink ticks with zero destroyRecursively() rebuilds and respects prefersReducedMotion", () => {
    const script = `
      import { BoxRenderable, TextRenderable, parseColor } from "@opentui/core"
      import { createTestRenderer } from "@opentui/core/testing"
      import { PSIONIC_DARK_THEME } from "./src/tui/theme.ts"
      import { BlinkingIndicatorController, makeDeterministicGroupId } from "./src/tui/toolRenderers.ts"
      import { ChatAppToolStreamManager } from "./src/tui/transcriptController.ts"
      ${OPENTUI_TEST_HELPERS}

      const setup = await createTestRenderer({ width: 100, height: 30, backgroundColor: PSIONIC_DARK_THEME.surface.ground, exitOnCtrlC: false })
      await setup.renderer.setupTerminal()
      try {
        const turnContent = new BoxRenderable(setup.renderer, { width: "100%", flexDirection: "column" })
        setup.renderer.root.add(turnContent)

        let blinkOn = true
        const getContext = () => ({
          theme: PSIONIC_DARK_THEME,
          verbose: false,
          blinkOn,
          prefersReducedMotion: false,
          maxWidth: 96,
          cwd: "/repo",
          enableLinks: true
        })

        const mgr = new ChatAppToolStreamManager(undefined, undefined, new Set(), {
          turnId: "turn-blink-1",
          getContext
        })

        // 1. Running exploratory burst
        mgr.startTool(
          { id: "r1", name: "read", summary: "src/a.ts", rawArgs: JSON.stringify({ filePath: "src/a.ts" }) },
          { renderer: setup.renderer, turnContent, getContext, onGroupChange: () => {} }
        )
        mgr.startTool(
          { id: "r2", name: "grep", summary: "foo", rawArgs: JSON.stringify({ pattern: "foo" }) },
          { renderer: setup.renderer, turnContent, getContext, onGroupChange: () => {} }
        )
        // 2. Running standalone bash
        mgr.startTool(
          { id: "b-run", name: "bash", summary: "sleep 1", rawArgs: JSON.stringify({ command: "sleep 1" }) },
          { renderer: setup.renderer, turnContent, getContext, onGroupChange: () => {} }
        )
        // 3. Settled standalone bash (must NOT blink)
        mgr.startTool(
          { id: "b-done", name: "bash", summary: "echo ok", rawArgs: JSON.stringify({ command: "echo ok" }) },
          { renderer: setup.renderer, turnContent, getContext, onGroupChange: () => {} }
        )
        mgr.finishTool(
          { id: "b-done", name: "bash", summary: "echo ok", preview: "ok", stdout: "ok\\n", exitCode: 0, ok: true, durationMs: 5 },
          { renderer: setup.renderer, turnContent, getContext }
        )

        const burstId = makeDeterministicGroupId("burst", "r1", "turn-blink-1")
        const burstBox = findById(turnContent, "psionic-burst-" + burstId)
        const runningBox = findById(turnContent, "psionic-tool-b-run")
        const settledBox = findById(turnContent, "psionic-tool-b-done")
        assert(burstBox && runningBox && settledBox, "Expected mounted burst, running, and settled boxes")

        const burstDot = dotNodeOf(burstBox)
        const runningDot = dotNodeOf(runningBox)
        const settledDot = dotNodeOf(settledBox)

        let scheduledCb
        let timerCalls = 0
        const blinkController = new BlinkingIndicatorController({
          intervalMs: 500,
          prefersReducedMotion: false,
          setTimer: (fn) => {
            timerCalls += 1
            scheduledCb = fn
            return timerCalls
          },
          clearTimer: () => { scheduledCb = undefined }
        })

        let destroyCalls = 0
        const origDestroy = BoxRenderable.prototype.destroyRecursively
        BoxRenderable.prototype.destroyRecursively = function (...args) {
          destroyCalls += 1
          return origDestroy.apply(this, args)
        }

        const counts = []
        const unsub = blinkController.subscribe((nextBlinkOn) => {
          blinkOn = nextBlinkOn
          counts.push(mgr.updateBlinkingIndicators(PSIONIC_DARK_THEME, nextBlinkOn, false))
        })

        try {
          blinkController.start()
          assert(timerCalls === 1, "Expected 1 initial blink timer")
          for (let tick = 0; tick < 12; tick += 1) {
            assert(typeof scheduledCb === "function", "Expected scheduled tick callback at tick " + tick)
            const cb = scheduledCb
            scheduledCb = undefined
            cb()
            const expectedColor = tick % 2 === 0 ? PSIONIC_DARK_THEME.text.muted : PSIONIC_DARK_THEME.text.accent
            assert(String(runningDot.fg) === String(parseColor(expectedColor)), "Running dot mismatch at tick " + tick + ": " + String(runningDot.fg))
            assert(String(burstDot.fg) === String(parseColor(expectedColor)), "Burst dot mismatch at tick " + tick + ": " + String(burstDot.fg))
            assert(String(settledDot.fg) === String(parseColor(PSIONIC_DARK_THEME.feedback.success)), "Settled dot must stay success")
          }
          assert(destroyCalls === 0, "Expected 0 destroyRecursively() calls during 12 blink ticks, got " + destroyCalls)
          assert(counts.length === 12 && counts.every((c) => c === 2), "Expected 2 active indicators updated per tick: " + JSON.stringify(counts))
          assert(findById(turnContent, "psionic-tool-b-run") === runningBox, "Running box node must not be replaced")
          assert(findById(turnContent, "psionic-burst-" + burstId) === burstBox, "Burst box node must not be replaced")
        } finally {
          BoxRenderable.prototype.destroyRecursively = origDestroy
          unsub()
          blinkController.dispose()
          mgr.dispose()
        }

        // Reduced motion check: zero timers started & solid accent color held
        let rmTimers = 0
        const rmBlink = new BlinkingIndicatorController({
          intervalMs: 500,
          prefersReducedMotion: true,
          setTimer: () => { rmTimers += 1; return rmTimers },
          clearTimer: () => {}
        })
        rmBlink.start()
        assert(rmTimers === 0, "Expected 0 timers under prefersReducedMotion")
        assert(rmBlink.isBlinkOn() === true, "Expected solid blinkOn=true under prefersReducedMotion")
        rmBlink.dispose()

        console.log("GB08_BLINK_O1_OK")
      } finally {
        setup.renderer.destroy()
        await setup.renderer.closed
      }
    `
    const out = execFileSync("bun", ["-e", script], {
      cwd: PKG_DIR,
      encoding: "utf8",
      timeout: 30_000
    })
    expect(out).toContain("GB08_BLINK_O1_OK")
  })
})

describe("GB-01 / GB-02 / GB-06 — Per-Group Toggle, 3-State Cycling, Ctrl+O Preservation, Keyboard Focus & Static Pipeline (Bun/OpenTUI)", () => {
  it("isolates per-group clicks, cycles 3 states, preserves overrides across Ctrl+O & remountVisible(), and mounts coalesced-edit + settled-run", () => {
    const script = `
      import { BoxRenderable, TextRenderable, parseColor } from "@opentui/core"
      import { createTestRenderer } from "@opentui/core/testing"
      import { createTuiShellLayout } from "./src/tui/chromeHelpers.ts"
      import { DEFAULT_COMPOSER_PLACEHOLDER } from "./src/tui/composerController.ts"
      import { PSIONIC_DARK_THEME } from "./src/tui/theme.ts"
      import { makeDeterministicGroupId } from "./src/tui/toolRenderers.ts"
      import { createTranscriptController } from "./src/tui/transcriptController.ts"
      ${OPENTUI_TEST_HELPERS}

      const setup = await createTestRenderer({ width: 110, height: 36, backgroundColor: PSIONIC_DARK_THEME.surface.ground, exitOnCtrlC: false })
      await setup.renderer.setupTerminal()
      try {
        const layout = createTuiShellLayout(setup.renderer, PSIONIC_DARK_THEME, "local", DEFAULT_COMPOSER_PLACEHOLDER)
        let collapsedReadGroups = true
        const transcript = createTranscriptController({
          renderer: setup.renderer,
          scrollBox: layout.scrollBox,
          stickyPromptBar: layout.stickyPromptBar,
          stickyPromptText: layout.stickyPromptText,
          jumpToBottomBar: layout.jumpToBottomBar,
          jumpToBottomText: layout.jumpToBottomText,
          initialVerbose: false,
          initialShowThinking: true,
          isClosing: () => false,
          getTheme: () => PSIONIC_DARK_THEME,
          getSession: () => undefined,
          getReducedMotion: () => true,
          getCollapsedReadGroups: () => collapsedReadGroups,
          getShowTokenSpeed: () => false,
          emitToScrollbackIfSplitFooter: () => {},
          buildWelcomeNode: () => new BoxRenderable(setup.renderer, { width: "100%", height: 1 }),
          onWelcomeUnmounted: () => {},
          pushToast: () => "toast-1",
          updateSpinnerVerb: () => {},
          onResetSubagentView: () => {},
          onChromeUpdated: () => {}
        })

        try {
          const live = transcript.beginLiveTurn(1, "Inspect workspace")
          const hooks = {
            renderer: setup.renderer,
            turnContent: live.turnContent,
            getContext: transcript.buildToolRenderContext,
            onGroupChange: () => setup.renderer.requestRender()
          }

          // Burst 1: 2 reads
          live.liveToolManager.startTool({ id: "b1-r1", name: "read", summary: "src/a.ts", rawArgs: JSON.stringify({ filePath: "src/a.ts" }) }, hooks)
          live.liveToolManager.finishTool({ id: "b1-r1", name: "read", summary: "src/a.ts", preview: "2 lines", fullOutput: "export const a = 1\\nexport const b = 2\\n", ok: true, durationMs: 3 }, hooks)
          live.liveToolManager.startTool({ id: "b1-r2", name: "read", summary: "src/b.ts", rawArgs: JSON.stringify({ filePath: "src/b.ts" }) }, hooks)
          live.liveToolManager.finishTool({ id: "b1-r2", name: "read", summary: "src/b.ts", preview: "2 lines", fullOutput: "export const c = 3\\nexport const d = 4\\n", ok: true, durationMs: 4 }, hooks)

          // Separating failed bash tool (stays single & breaks settled-run)
          live.liveToolManager.startTool({ id: "sep-bash", name: "bash", summary: "npm test", rawArgs: JSON.stringify({ command: "npm test" }) }, hooks)
          live.liveToolManager.finishTool({
            id: "sep-bash", name: "bash", summary: "npm test", preview: "failed",
            stdout: Array.from({ length: 12 }, (_, i) => "stdout line " + (i + 1)).join("\\n"),
            exitCode: 1, ok: false, durationMs: 50
          }, hooks)

          // Burst 2: read + grep
          live.liveToolManager.startTool({ id: "b2-r1", name: "read", summary: "src/c.ts", rawArgs: JSON.stringify({ filePath: "src/c.ts" }) }, hooks)
          live.liveToolManager.finishTool({ id: "b2-r1", name: "read", summary: "src/c.ts", preview: "1 line", fullOutput: "export const e = 5\\n", ok: true, durationMs: 2 }, hooks)
          live.liveToolManager.startTool({ id: "b2-g1", name: "grep", summary: "export", rawArgs: JSON.stringify({ pattern: "export" }) }, hooks)
          live.liveToolManager.finishTool({ id: "b2-g1", name: "grep", summary: "export", preview: "1 match", fullOutput: "src/c.ts:1:export const e = 5\\n", ok: true, durationMs: 2 }, hooks)

          const burst1Id = makeDeterministicGroupId("burst", "b1-r1", live.turnItemId)
          const burst2Id = makeDeterministicGroupId("burst", "b2-r1", live.turnItemId)

          // Click burst 1 while live: collapsed -> preview; burst 2 stays collapsed!
          clickHeader(findById(layout.scrollBox, "psionic-burst-" + burst1Id))
          assert(transcript.sessionStore.getGroupExpansionMode(burst1Id) === "preview", "burst1 should enter preview")
          assert(transcript.sessionStore.getGroupExpansionMode(burst2Id) === undefined, "burst2 must remain collapsed")
          assert(collectTextContent(findById(layout.scrollBox, "psionic-burst-" + burst1Id)).includes("Read (2)"), "burst1 preview must show Read (2)")
          assert(!collectTextContent(findById(layout.scrollBox, "psionic-burst-" + burst2Id)).includes("Read (1)"), "burst2 must stay collapsed")

          // Finalize + remountVisible -> deterministic group ID preserves burst1 = preview!
          live.finalizeTurnItem({
            turnId: live.turnItemId,
            reasoning: "",
            tools: live.liveToolManager.getCompletedInputs(),
            reply: "Done inspecting."
          })
          live.dispose()
          transcript.remountVisible()

          const remountedB1 = findById(layout.scrollBox, "psionic-burst-" + burst1Id)
          const remountedB2 = findById(layout.scrollBox, "psionic-burst-" + burst2Id)
          assert(remountedB1 && remountedB2, "Remounted bursts must exist with deterministic IDs")
          assert(collectTextContent(remountedB1).includes("Read (2)"), "burst1 preview must survive remountVisible()")
          assert(!collectTextContent(remountedB2).includes("Read (1)"), "burst2 must remain collapsed after remountVisible()")

          // Cycle burst1: preview -> expanded -> collapsed
          clickHeader(remountedB1)
          assert(transcript.sessionStore.getGroupExpansionMode(burst1Id) === "expanded", "burst1 should enter expanded")
          const expB1 = findById(layout.scrollBox, "psionic-burst-" + burst1Id)
          assert(findById(expB1, "psionic-tool-b1-r1") && findById(expB1, "psionic-tool-b1-r2"), "Expanded burst1 must mount child tool cards")
          assert(transcript.sessionStore.getGroupExpansionMode(burst2Id) === undefined, "Sibling burst2 must remain untouched")

          clickHeader(expB1)
          assert(transcript.sessionStore.getGroupExpansionMode(burst1Id) === undefined, "3rd click returns burst1 to collapsed")

          // Set burst1=preview & sep-bash=expanded, then toggle Ctrl+O ON and OFF
          clickHeader(findById(layout.scrollBox, "psionic-burst-" + burst1Id))
          clickHeader(findById(layout.scrollBox, "psionic-tool-sep-bash"))
          clickHeader(findById(layout.scrollBox, "psionic-tool-sep-bash"))
          assert(transcript.sessionStore.getGroupExpansionMode(burst1Id) === "preview", "burst1=preview before Ctrl+O")
          assert(transcript.sessionStore.getToolExpansionMode("sep-bash") === "expanded", "sep-bash=expanded before Ctrl+O")

          assert(transcript.toggleVerboseTranscript() === true, "Ctrl+O ON")
          assert(transcript.sessionStore.getGroupExpansionMode(burst1Id) === "preview", "Overrides preserved when verbose=true")
          assert(transcript.sessionStore.getToolExpansionMode("sep-bash") === "expanded", "Tool override preserved when verbose=true")

          assert(transcript.toggleVerboseTranscript() === false, "Ctrl+O OFF")
          assert(transcript.sessionStore.getGroupExpansionMode(burst1Id) === "preview", "burst1 override restored after Ctrl+O OFF")
          assert(transcript.sessionStore.getToolExpansionMode("sep-bash") === "expanded", "sep-bash override restored after Ctrl+O OFF")
          assert(collectTextContent(findById(layout.scrollBox, "psionic-burst-" + burst1Id)).includes("Read (2)"), "burst1 rendered in preview after Ctrl+O OFF")
          assert(collectTextContent(findById(layout.scrollBox, "psionic-tool-sep-bash")).includes("stdout line 12"), "sep-bash rendered in expanded after Ctrl+O OFF")

          // Static pipeline: coalesced-edit (GB-06) + settled-run (GB-01)
          const mixedTools = [
            { id: "ed-1", name: "edit", summary: "src/app.ts", rawArgs: JSON.stringify({ filePath: "src/app.ts", oldString: "const x = 1", newString: "const x = 2" }), state: "success", outcome: "ok", preview: "Edited" },
            { id: "ed-2", name: "edit", summary: "src/app.ts", rawArgs: JSON.stringify({ filePath: "src/app.ts", oldString: "const y = 3", newString: "const y = 4" }), state: "success", outcome: "ok", preview: "Edited" },
            { id: "sr-1", name: "read", summary: "src/a.ts", rawArgs: JSON.stringify({ filePath: "src/a.ts" }), state: "success", outcome: "ok", preview: "10 lines" },
            { id: "sr-2", name: "grep", summary: "foo", rawArgs: JSON.stringify({ pattern: "foo" }), state: "success", outcome: "ok", preview: "2 matches" },
            { id: "sr-3", name: "bash", summary: "echo ok", rawArgs: JSON.stringify({ command: "echo ok" }), state: "success", outcome: "ok", exitCode: 0, stdout: "ok\\n", preview: "ok" },
            { id: "sr-4", name: "read", summary: "src/b.ts", rawArgs: JSON.stringify({ filePath: "src/b.ts" }), state: "success", outcome: "ok", preview: "8 lines" }
          ]

          const staticBox = transcript.buildStaticTurnBox({ turnId: "static-t2", reasoning: "", tools: mixedTools, reply: "Updated app.ts." })
          const staticText = collectTextContent(staticBox)
          assert(staticText.includes("[2 edits]"), "Expected coalesced-edit badge [2 edits]")
          assert(staticText.includes("Ran 4 tools"), "Expected settled-run summary Ran 4 tools")

          const settledRunId = makeDeterministicGroupId("settled-run", "sr-1", "static-t2")
          const settledBox = findById(staticBox, "psionic-settled-run-" + settledRunId)
          assert(settledBox, "Expected mounted settled-run box")
          clickHeader(settledBox)
          assert(transcript.sessionStore.getGroupExpansionMode(settledRunId) === "preview", "Settled run should cycle to preview")
          assert(collectTextContent(findById(staticBox, "psionic-settled-run-" + settledRunId)).includes("Bash"), "Settled run preview should list Bash")

          // Coalesced edit MUST run even when collapsedReadGroups is false!
          collapsedReadGroups = false
          const noCollapseBox = transcript.buildStaticTurnBox({ turnId: "static-t3", reasoning: "", tools: mixedTools, reply: "" })
          assert(collectTextContent(noCollapseBox).includes("[2 edits]"), "Coalesced edit must run independent of collapsedReadGroups")
          assert(!findByPrefix(noCollapseBox, "psionic-settled-run-"), "Settled run must not collapse when collapsedReadGroups=false")

          staticBox.destroyRecursively()
          noCollapseBox.destroyRecursively()
          console.log("GB01_GB02_GB06_STATIC_OK")
        } finally {
          transcript.dispose()
        }
      } finally {
        setup.renderer.destroy()
        await setup.renderer.closed
      }
    `
    const out = execFileSync("bun", ["-e", script], {
      cwd: PKG_DIR,
      encoding: "utf8",
      timeout: 30_000
    })
    expect(out).toContain("GB01_GB02_GB06_STATIC_OK")
  })

  it("navigates and toggles keyboard transcript block focus without stranding focus on empty transcripts and keeps modal precedence (F2)", () => {
    const script = `
      import { BoxRenderable, TextRenderable, parseColor } from "@opentui/core"
      import { createTestRenderer } from "@opentui/core/testing"
      import { McpManager } from "./src/mcp/client.ts"
      import { ApprovalQueueController } from "./src/tui/approvalPanel.ts"
      import { createTuiShellLayout } from "./src/tui/chromeHelpers.ts"
      import { createComposerController, DEFAULT_COMPOSER_PLACEHOLDER } from "./src/tui/composerController.ts"
      import { TranscriptSearchController } from "./src/tui/interactivePickers.ts"
      import { createChatAppModalCoordinator, createWave3ModalDispatcher } from "./src/tui/modalDispatcher.ts"
      import { PromptQueue } from "./src/tui/promptQueue.ts"
      import { PSIONIC_DARK_THEME } from "./src/tui/theme.ts"
      import { makeDeterministicGroupId } from "./src/tui/toolRenderers.ts"
      import { createTranscriptController } from "./src/tui/transcriptController.ts"
      ${OPENTUI_TEST_HELPERS}

      const setup = await createTestRenderer({ width: 100, height: 30, backgroundColor: PSIONIC_DARK_THEME.surface.ground, exitOnCtrlC: false, kittyKeyboard: true })
      await setup.renderer.setupTerminal()
      try {
        const layout = createTuiShellLayout(setup.renderer, PSIONIC_DARK_THEME, "local", DEFAULT_COMPOSER_PLACEHOLDER)
        const transcript = createTranscriptController({
          renderer: setup.renderer,
          scrollBox: layout.scrollBox,
          stickyPromptBar: layout.stickyPromptBar,
          stickyPromptText: layout.stickyPromptText,
          jumpToBottomBar: layout.jumpToBottomBar,
          jumpToBottomText: layout.jumpToBottomText,
          initialVerbose: false,
          initialShowThinking: true,
          isClosing: () => false,
          getTheme: () => PSIONIC_DARK_THEME,
          getSession: () => undefined,
          getReducedMotion: () => true,
          getCollapsedReadGroups: () => true,
          getShowTokenSpeed: () => false,
          emitToScrollbackIfSplitFooter: () => {},
          buildWelcomeNode: () => new BoxRenderable(setup.renderer, { width: "100%", height: 1 }),
          onWelcomeUnmounted: () => {},
          pushToast: () => "toast-1",
          updateSpinnerVerb: () => {},
          onResetSubagentView: () => {},
          onChromeUpdated: () => {}
        })

        const modalCoordinator = createChatAppModalCoordinator({ onChange: () => {} })
        const mcpManager = new McpManager({ cwd: process.cwd(), trustedWorkspace: true })
        const approvalQueue = new ApprovalQueueController({ cwd: process.cwd(), passthroughComposerOnTypingGuard: true, persistRulesInternally: false, onChange: () => {} })
        const transcriptSearch = new TranscriptSearchController()
        const promptQueue = new PromptQueue()
        let wave3Modals

        const composer = createComposerController({
          renderer: setup.renderer,
          inputBox: layout.inputBox,
          promptGlyph: layout.promptGlyph,
          input: layout.input,
          autocompleteBox: layout.autocompleteBox,
          scrollBox: layout.scrollBox,
          subagentScrollBox: layout.subagentScrollBox,
          footerRightText: layout.footerRightText,
          promptQueue,
          mcpManager,
          modalCoordinator,
          transcriptSearch,
          getWave3Modals: () => wave3Modals,
          getApprovalQueue: () => approvalQueue,
          getSession: () => undefined,
          getTheme: () => PSIONIC_DARK_THEME,
          isClosing: () => false,
          isTurnActive: () => false,
          getActiveAbort: () => undefined,
          getTBenchAutocompleteTasks: () => [],
          getResumePickerState: () => undefined,
          getActivePickerState: () => undefined,
          getViewingSubagentId: () => undefined,
          getPanelSelectedIndex: () => undefined,
          setPanelSelectedIndex: () => {},
          getVisibleSubagents: () => [],
          getFooterRightText: () => "",
          setViewedSubagent: () => {},
          refreshAgentPanel: () => {},
          refreshPromptQueueBar: () => {},
          refreshInteractiveOverlay: () => {},
          closeInteractiveOverlay: () => {},
          syncActiveViewport: () => {},
          updateChrome: () => {},
          stopSpinner: () => {},
          pushToast: () => "t",
          openModelPicker: () => {},
          openThemePicker: () => {},
          openConfigPicker: () => {},
          openMcpPicker: () => {},
          openTranscriptSearch: () => {},
          openRewindModal: () => {},
          toggleVerboseTranscript: transcript.toggleVerboseTranscript,
          getFocusedTranscriptBlockId: transcript.getFocusedBlockId,
          focusNextTranscriptBlock: transcript.focusNextToolBlock,
          focusPrevTranscriptBlock: transcript.focusPrevToolBlock,
          toggleFocusedTranscriptBlock: transcript.toggleFocusedToolBlock,
          clearFocusedTranscriptBlock: transcript.clearFocusedToolBlock,
          checkTranscriptScrollVirtualization: transcript.checkTranscriptScrollVirtualization,
          jumpTranscriptToBottom: transcript.jumpTranscriptToBottom,
          clearLastAutoCopiedSelection: () => {},
          dispatchResumePickerKey: () => {},
          dispatchActivePickerKey: () => {},
          runSuspendedExternalEditor: async (txt) => ({ ok: true, changed: false, text: txt, editor: "noop" }),
          suspendToShell: async () => {},
          finishAndExit: async () => {},
          executeBashEscapePrompt: async () => {},
          runPrompt: async () => {},
          warmWorkspaceIndex: false,
          watchKeybindings: false
        })

        wave3Modals = createWave3ModalDispatcher({
          modalCoordinator,
          getSession: () => undefined,
          getMcpManager: () => mcpManager,
          getKeymapDispatcher: () => composer.keymapDispatcher,
          getCwd: () => process.cwd(),
          getHomeDir: () => process.env.HOME ?? "/tmp",
          getThemeName: () => "dark",
          getScreenMode: () => "fullscreen",
          getEffort: () => "medium",
          getReducedMotion: () => true,
          onOpenRewindModal: () => {},
          onRedraw: () => {}
        })

        try {
          layout.input.focus()
          await setup.renderOnce()

          // Empty transcript: Alt+] must NOT blur composer!
          assert(transcript.focusNextToolBlock() === undefined, "Empty transcript returns undefined")
          setup.mockInput.pressKey("]", { meta: true })
          assert(transcript.getFocusedBlockId() === undefined, "No focused block on empty transcript")
          assert(setup.renderer.currentFocusedEditor === layout.input, "Composer must stay focused on empty transcript")
          assert(composer.keymapDispatcher.mode.current() === "composer", "Mode must stay composer")

          // Mount a turn with 1 burst + 1 bash
          const live = transcript.beginLiveTurn(1, "Focus test")
          const hooks = {
            renderer: setup.renderer,
            turnContent: live.turnContent,
            getContext: transcript.buildToolRenderContext,
            onGroupChange: () => setup.renderer.requestRender()
          }
          live.liveToolManager.startTool({ id: "fb-r1", name: "read", summary: "src/a.ts", rawArgs: JSON.stringify({ filePath: "src/a.ts" }) }, hooks)
          live.liveToolManager.finishTool({ id: "fb-r1", name: "read", summary: "src/a.ts", preview: "1 line", fullOutput: "const a = 1\\n", ok: true, durationMs: 2 }, hooks)
          live.liveToolManager.startTool({ id: "fb-r2", name: "read", summary: "src/b.ts", rawArgs: JSON.stringify({ filePath: "src/b.ts" }) }, hooks)
          live.liveToolManager.finishTool({ id: "fb-r2", name: "read", summary: "src/b.ts", preview: "1 line", fullOutput: "const b = 2\\n", ok: true, durationMs: 2 }, hooks)
          live.liveToolManager.startTool({ id: "fb-bash", name: "bash", summary: "ls", rawArgs: JSON.stringify({ command: "ls" }) }, hooks)
          live.liveToolManager.finishTool({ id: "fb-bash", name: "bash", summary: "ls", preview: "a.ts", stdout: "a.ts\\nb.ts\\nc.ts\\nd.ts\\ne.ts\\n", exitCode: 0, ok: true, durationMs: 3 }, hooks)

          const burstId = makeDeterministicGroupId("burst", "fb-r1", live.turnItemId)

          // Alt+] focuses burst, blurs composer, switches mode -> "transcript"
          setup.mockInput.pressKey("]", { meta: true })
          assert(transcript.getFocusedBlockId() === burstId, "Alt+] should focus first block (burst)")
          assert(composer.keymapDispatcher.mode.current() === "transcript", "Mode should be transcript")
          assert(setup.renderer.currentFocusedEditor === null, "Composer should be blurred while focused on transcript block")

          const focusedBurst = findById(layout.scrollBox, "psionic-burst-" + burstId)
          assert(Array.isArray(focusedBurst.border) && focusedBurst.border.includes("left"), "Focused burst must have left-rail accent border")

          // Enter cycles focused block -> preview
          setup.mockInput.pressEnter()
          assert(transcript.sessionStore.getGroupExpansionMode(burstId) === "preview", "Enter should toggle burst -> preview")

          // ] moves focus -> fb-bash
          setup.mockInput.pressKey("]")
          assert(transcript.getFocusedBlockId() === "fb-bash", "] should move focus to fb-bash")
          const prevBurst = findById(layout.scrollBox, "psionic-burst-" + burstId)
          const focusedBash = findById(layout.scrollBox, "psionic-tool-fb-bash")
          assert(prevBurst.border === false, "Unfocused burst must lose left-rail border")
          assert(Array.isArray(focusedBash.border) && focusedBash.border.includes("left"), "Focused bash must gain left-rail border")

          // Space cycles fb-bash -> preview
          setup.mockInput.pressKey(" ")
          assert(transcript.sessionStore.getToolExpansionMode("fb-bash") === "preview", "Space should toggle fb-bash -> preview")

          // [ moves focus back -> burst
          setup.mockInput.pressKey("[")
          assert(transcript.getFocusedBlockId() === burstId, "[ should move focus back to burst")

          // F2 priority: modal MUST outrank "transcript"!
          wave3Modals.openModal("shortcuts")
          assert(composer.keymapDispatcher.mode.current() === "modal", "Modal must outrank transcript mode")
          modalCoordinator.clear()
          assert(composer.keymapDispatcher.mode.current() === "transcript", "Mode returns to transcript when modal closes")

          // Esc exits transcript focus and re-focuses composer
          setup.mockInput.pressEscape()
          assert(transcript.getFocusedBlockId() === undefined, "Esc clears focusedBlockId")
          assert(composer.keymapDispatcher.mode.current() === "composer", "Esc returns to composer mode")
          assert(setup.renderer.currentFocusedEditor === layout.input, "Esc restores composer focus")

          live.dispose()
          console.log("GB02_KEYBOARD_FOCUS_OK")
        } finally {
          composer.dispose()
          transcript.dispose()
          approvalQueue.denyAllPending("test cleanup")
          mcpManager.disconnectAll()
        }
      } finally {
        setup.renderer.destroy()
        await setup.renderer.closed
      }
    `
    const out = execFileSync("bun", ["-e", script], {
      cwd: PKG_DIR,
      encoding: "utf8",
      timeout: 30_000
    })
    expect(out).toContain("GB02_KEYBOARD_FOCUS_OK")
  })

  it("clears stale focusedBlockId on Ctrl+O group dissolution and virtualization eviction while preserving valid focus across remountVisible() (Gate 2 regression)", () => {
    const script = `
      import { BoxRenderable, TextRenderable } from "@opentui/core"
      import { createTestRenderer } from "@opentui/core/testing"
      import { McpManager } from "./src/mcp/client.ts"
      import { ApprovalQueueController } from "./src/tui/approvalPanel.ts"
      import { createTuiShellLayout } from "./src/tui/chromeHelpers.ts"
      import { createComposerController, DEFAULT_COMPOSER_PLACEHOLDER } from "./src/tui/composerController.ts"
      import { TranscriptSearchController } from "./src/tui/interactivePickers.ts"
      import { createChatAppModalCoordinator, createWave3ModalDispatcher } from "./src/tui/modalDispatcher.ts"
      import { PromptQueue } from "./src/tui/promptQueue.ts"
      import { PSIONIC_DARK_THEME } from "./src/tui/theme.ts"
      import { makeDeterministicGroupId } from "./src/tui/toolRenderers.ts"
      import { createTranscriptController } from "./src/tui/transcriptController.ts"
      ${OPENTUI_TEST_HELPERS}

      const setup = await createTestRenderer({ width: 100, height: 30, backgroundColor: PSIONIC_DARK_THEME.surface.ground, exitOnCtrlC: false, kittyKeyboard: true })
      await setup.renderer.setupTerminal()
      try {
        const layout = createTuiShellLayout(setup.renderer, PSIONIC_DARK_THEME, "local", DEFAULT_COMPOSER_PLACEHOLDER)
        const transcript = createTranscriptController({
          renderer: setup.renderer,
          scrollBox: layout.scrollBox,
          stickyPromptBar: layout.stickyPromptBar,
          stickyPromptText: layout.stickyPromptText,
          jumpToBottomBar: layout.jumpToBottomBar,
          jumpToBottomText: layout.jumpToBottomText,
          maxMountedTranscriptItems: 2,
          initialVerbose: false,
          initialShowThinking: true,
          isClosing: () => false,
          getTheme: () => PSIONIC_DARK_THEME,
          getSession: () => undefined,
          getReducedMotion: () => true,
          getCollapsedReadGroups: () => true,
          getShowTokenSpeed: () => false,
          emitToScrollbackIfSplitFooter: () => {},
          buildWelcomeNode: () => new BoxRenderable(setup.renderer, { width: "100%", height: 1 }),
          onWelcomeUnmounted: () => {},
          pushToast: () => "toast-1",
          updateSpinnerVerb: () => {},
          onResetSubagentView: () => {},
          onChromeUpdated: () => {}
        })

        const modalCoordinator = createChatAppModalCoordinator({ onChange: () => {} })
        const mcpManager = new McpManager({ cwd: process.cwd(), trustedWorkspace: true })
        const approvalQueue = new ApprovalQueueController({ cwd: process.cwd(), passthroughComposerOnTypingGuard: true, persistRulesInternally: false, onChange: () => {} })
        const transcriptSearch = new TranscriptSearchController()
        const promptQueue = new PromptQueue()
        let wave3Modals

        const composer = createComposerController({
          renderer: setup.renderer,
          inputBox: layout.inputBox,
          promptGlyph: layout.promptGlyph,
          input: layout.input,
          autocompleteBox: layout.autocompleteBox,
          scrollBox: layout.scrollBox,
          subagentScrollBox: layout.subagentScrollBox,
          footerRightText: layout.footerRightText,
          promptQueue,
          mcpManager,
          modalCoordinator,
          transcriptSearch,
          getWave3Modals: () => wave3Modals,
          getApprovalQueue: () => approvalQueue,
          getSession: () => undefined,
          getTheme: () => PSIONIC_DARK_THEME,
          isClosing: () => false,
          isTurnActive: () => false,
          getActiveAbort: () => undefined,
          getTBenchAutocompleteTasks: () => [],
          getResumePickerState: () => undefined,
          getActivePickerState: () => undefined,
          getViewingSubagentId: () => undefined,
          getPanelSelectedIndex: () => undefined,
          setPanelSelectedIndex: () => {},
          getVisibleSubagents: () => [],
          getFooterRightText: () => "",
          setViewedSubagent: () => {},
          refreshAgentPanel: () => {},
          refreshPromptQueueBar: () => {},
          refreshInteractiveOverlay: () => {},
          closeInteractiveOverlay: () => {},
          syncActiveViewport: () => {},
          updateChrome: () => {},
          stopSpinner: () => {},
          pushToast: () => "t",
          openModelPicker: () => {},
          openThemePicker: () => {},
          openConfigPicker: () => {},
          openMcpPicker: () => {},
          openTranscriptSearch: () => {},
          openRewindModal: () => {},
          toggleVerboseTranscript: transcript.toggleVerboseTranscript,
          getFocusedTranscriptBlockId: transcript.getFocusedBlockId,
          focusNextTranscriptBlock: transcript.focusNextToolBlock,
          focusPrevTranscriptBlock: transcript.focusPrevToolBlock,
          toggleFocusedTranscriptBlock: transcript.toggleFocusedToolBlock,
          clearFocusedTranscriptBlock: transcript.clearFocusedToolBlock,
          checkTranscriptScrollVirtualization: transcript.checkTranscriptScrollVirtualization,
          jumpTranscriptToBottom: transcript.jumpTranscriptToBottom,
          clearLastAutoCopiedSelection: () => {},
          dispatchResumePickerKey: () => {},
          dispatchActivePickerKey: () => {},
          runSuspendedExternalEditor: async (txt) => ({ ok: true, changed: false, text: txt, editor: "noop" }),
          suspendToShell: async () => {},
          finishAndExit: async () => {},
          executeBashEscapePrompt: async () => {},
          runPrompt: async () => {},
          warmWorkspaceIndex: false,
          watchKeybindings: false
        })

        wave3Modals = createWave3ModalDispatcher({
          modalCoordinator,
          getSession: () => undefined,
          getMcpManager: () => mcpManager,
          getKeymapDispatcher: () => composer.keymapDispatcher,
          getCwd: () => process.cwd(),
          getHomeDir: () => process.env.HOME ?? "/tmp",
          getThemeName: () => "dark",
          getScreenMode: () => "fullscreen",
          getEffort: () => "medium",
          getReducedMotion: () => true,
          onOpenRewindModal: () => {},
          onRedraw: () => {}
        })

        try {
          layout.input.focus()
          await setup.renderOnce()

          // Regression 1: Focusing a burst group, then pressing Ctrl+O dissolves the group -> focusedBlockId MUST clear (zero ghost transcript mode!)
          const t1 = transcript.beginLiveTurn(1, "Burst turn")
          const hooks1 = {
            renderer: setup.renderer,
            turnContent: t1.turnContent,
            getContext: transcript.buildToolRenderContext,
            onGroupChange: () => setup.renderer.requestRender()
          }
          t1.liveToolManager.startTool({ id: "g-r1", name: "read", summary: "src/a.ts", rawArgs: JSON.stringify({ filePath: "src/a.ts" }) }, hooks1)
          t1.liveToolManager.finishTool({ id: "g-r1", name: "read", summary: "src/a.ts", preview: "1 line", fullOutput: "const a = 1\\n", ok: true, durationMs: 2 }, hooks1)
          t1.liveToolManager.startTool({ id: "g-r2", name: "read", summary: "src/b.ts", rawArgs: JSON.stringify({ filePath: "src/b.ts" }) }, hooks1)
          t1.liveToolManager.finishTool({ id: "g-r2", name: "read", summary: "src/b.ts", preview: "1 line", fullOutput: "const b = 2\\n", ok: true, durationMs: 2 }, hooks1)
          const burstId = makeDeterministicGroupId("burst", "g-r1", t1.turnItemId)
          t1.finalizeTurnItem({ turnId: t1.turnItemId, reasoning: "", tools: t1.liveToolManager.getCompletedInputs(), reply: "Done 1." })
          t1.dispose()

          // Focus the burst via Alt+]
          setup.mockInput.pressKey("]", { meta: true })
          assert(transcript.getFocusedBlockId() === burstId, "Expected burstId focused before Ctrl+O")
          assert(composer.keymapDispatcher.mode.current() === "transcript", "Expected transcript mode before Ctrl+O")

          // Verify valid focus SURVIVES remountVisible() while block remains mounted!
          transcript.remountVisible()
          assert(transcript.getFocusedBlockId() === burstId, "Valid focus must survive remountVisible() when block stays mounted")
          const remountedBurst = findById(layout.scrollBox, "psionic-burst-" + burstId)
          assert(remountedBurst && Array.isArray(remountedBurst.border) && remountedBurst.border.includes("left"), "Remounted focused burst must keep left-rail accent")

          // Ctrl+O switches to verbose -> dissolves burst into individual cards -> MUST clear stale focusedBlockId & restore composer mode/focus!
          setup.mockInput.pressKey("o", { ctrl: true })
          assert(transcript.isVerbose() === true, "Expected verbose ON after Ctrl+O")
          assert(transcript.getFocusedBlockId() === undefined, "Stale dissolved burst focusedBlockId must be cleared after Ctrl+O")
          assert(composer.keymapDispatcher.mode.current() === "composer", "Mode must exit ghost transcript mode back to composer")
          assert(setup.renderer.currentFocusedEditor === layout.input, "Composer input must regain focus when Ctrl+O clears dissolved block focus")

          // Return to compact mode for Regression 2
          setup.mockInput.pressKey("o", { ctrl: true })
          assert(transcript.isVerbose() === false, "Expected verbose OFF")

          // Regression 2: Focus a block in Turn 1, then push turns past maxMountedTranscriptItems=2 & remountVisible() -> evicted block focus MUST clear!
          assert(transcript.focusNextToolBlock() === burstId, "Re-focus burstId in Turn 1")
          assert(transcript.getFocusedBlockId() === burstId, "burstId focused before eviction")

          for (let n = 2; n <= 4; n += 1) {
            const tn = transcript.beginLiveTurn(n, "Turn " + n)
            const hooksN = {
              renderer: setup.renderer,
              turnContent: tn.turnContent,
              getContext: transcript.buildToolRenderContext,
              onGroupChange: () => setup.renderer.requestRender()
            }
            tn.liveToolManager.finishTool(
              { id: "ev-bash-" + n, name: "bash", summary: "echo " + n, rawArgs: JSON.stringify({ command: "echo " + n }), stdout: "ok\\n", exitCode: 0, preview: "ok", ok: true, durationMs: 2 },
              hooksN
            )
            tn.finalizeTurnItem({ turnId: tn.turnItemId, reasoning: "", tools: tn.liveToolManager.getCompletedInputs(), reply: "Done " + n })
            tn.dispose()
          }
          transcript.remountVisible()

          assert(transcript.getFocusedBlockId() === undefined, "Evicted Turn 1 focusedBlockId must be cleared")
          assert(composer.keymapDispatcher.mode.current() === "composer", "Mode must return to composer after eviction")

          // Focusing a currently mounted block in Turn 4 and calling remountVisible() preserves focus!
          const mountedId = transcript.focusNextToolBlock()
          assert(mountedId !== undefined && mountedId.startsWith("ev-bash-"), "Expected mounted turn block focused, got " + String(mountedId))
          transcript.remountVisible()
          assert(transcript.getFocusedBlockId() === mountedId, "Mounted block focus must be preserved across remountVisible()")

          console.log("GATE2_STALE_FOCUS_REGRESSION_OK")
        } finally {
          composer.dispose()
          transcript.dispose()
          approvalQueue.denyAllPending("test cleanup")
          mcpManager.disconnectAll()
        }
      } finally {
        setup.renderer.destroy()
        await setup.renderer.closed
      }
    `
    const out = execFileSync("bun", ["-e", script], {
      cwd: PKG_DIR,
      encoding: "utf8",
      timeout: 30_000
    })
    expect(out).toContain("GATE2_STALE_FOCUS_REGRESSION_OK")
  })
})
