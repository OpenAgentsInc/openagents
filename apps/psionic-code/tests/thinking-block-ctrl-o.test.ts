import { execFileSync } from "node:child_process"
import * as path from "node:path"
import { describe, expect, it } from "vitest"

const PKG_DIR = path.resolve(import.meta.dirname, "..")

describe("Ctrl+O thinking block toggle & remount lifecycle", () => {
  it("never throws 'Native scene Yoga node is freed' when ThinkingBlock animations/timers outlive destroyRecursively() or Ctrl+O toggles twice (Bun/OpenTUI)", () => {
    const script = `
      import { BoxRenderable, type Renderable } from "@opentui/core"
      import { createTestRenderer } from "@opentui/core/testing"
      import {
        createPsionicThinkingSyntaxStyle,
        PSIONIC_DARK_THEME
      } from "./src/tui/theme.ts"
      import {
        createPsionicThinkingBlock,
        type ThinkingBlockHandle
      } from "./src/tui/thinkingBlock.ts"
      import { VirtualizedTranscriptWindow } from "./src/tui/transcriptWindow.ts"

      const uncaught: Array<unknown> = []
      const onUncaught = (err: unknown) => uncaught.push(err)
      process.on("uncaughtException", onUncaught)
      process.on("unhandledRejection", onUncaught)

      const setup = await createTestRenderer({ width: 100, height: 30 })
      try {
        const { renderer } = setup
        const theme = PSIONIC_DARK_THEME
        const thinkingStyle = createPsionicThinkingSyntaxStyle(renderer.nativeScene, theme)

        // 1. Direct ThinkingBlock timer/animation safety after parent destroyRecursively()
        const orphanTurn = new BoxRenderable(renderer, {
          id: "orphan-turn",
          width: "100%",
          flexDirection: "column"
        })
        renderer.root.add(orphanTurn)
        const orphanBlock = createPsionicThinkingBlock(renderer, thinkingStyle, theme, {
          idPrefix: "orphan-think",
          content: "Line 1\\nLine 2\\nLine 3\\nLine 4\\nLine 5\\nLine 6",
          streaming: true,
          initialOpen: true,
          animationFrameMs: 8,
          autoCollapseDelayMs: 12,
          liveTimerIntervalMs: 10
        })
        orphanTurn.add(orphanBlock.box)
        await setup.renderOnce()

        // Start collapse animation AND finalize holdTimer, then destroy native Yoga tree mid-flight
        orphanBlock.setOpen(false, true)
        orphanTurn.destroyRecursively()

        // Calling mutators on an already-freed block must be a clean no-op
        orphanBlock.setOpen(true, true)
        orphanBlock.setOpen(false, true)
        orphanBlock.setContent("stale update after destroy")
        orphanBlock.setReasoningTokens(99)
        orphanBlock.finalize(1200, "stale final")
        orphanBlock.setFocused(true)

        // 2. Full VirtualizedTranscriptWindow + Ctrl+O double/multi-toggle flow mirroring chatApp.ts
        const scrollHost = new BoxRenderable(renderer, {
          id: "scroll-host",
          width: "100%",
          height: "100%",
          flexDirection: "column"
        })
        renderer.root.add(scrollHost)

        const thinkingBlocks: Array<ThinkingBlockHandle> = []
        const nodeThinkingBlocks = new WeakMap<Renderable, Array<ThinkingBlockHandle>>()
        const registerThinkingBlock = (ownerNode: Renderable, block: ThinkingBlockHandle): void => {
          thinkingBlocks.push(block)
          const list = nodeThinkingBlocks.get(ownerNode) ?? []
          list.push(block)
          nodeThinkingBlocks.set(ownerNode, list)
        }
        const disposeNodeThinkingBlocks = (ownerNode: Renderable): void => {
          const owned = nodeThinkingBlocks.get(ownerNode)
          if (!owned) return
          nodeThinkingBlocks.delete(ownerNode)
          const ownedSet = new Set(owned)
          for (const b of owned) b.dispose()
          for (let i = thinkingBlocks.length - 1; i >= 0; i -= 1) {
            const candidate = thinkingBlocks[i]
            if (!candidate || ownedSet.has(candidate) || candidate.box.isDestroyed) {
              thinkingBlocks.splice(i, 1)
            }
          }
        }

        const window = new VirtualizedTranscriptWindow<Renderable>({
          maxMountedItems: 20,
          container: {
            add: (node) => scrollHost.add(node),
            remove: (node) => scrollHost.remove(node),
            insertBefore: (node, anchor) => scrollHost.insertBefore(node, anchor),
            destroyNode: (node) => {
              disposeNodeThinkingBlocks(node)
              node.destroyRecursively()
            }
          }
        })

        let verboseTranscript = false

        const makeStaticTurn = (id: string, reasoning: string) => () => {
          const turnBox = new BoxRenderable(renderer, {
            id,
            width: "100%",
            flexDirection: "column"
          })
          const block = createPsionicThinkingBlock(renderer, thinkingStyle, theme, {
            idPrefix: id + "-think",
            content: reasoning,
            streaming: false,
            finalized: true,
            initialOpen: verboseTranscript,
            animationFrameMs: 8
          })
          registerThinkingBlock(turnBox, block)
          turnBox.add(block.box)
          return turnBox
        }

        window.push({
          id: "turn-1",
          estimatedLines: 6,
          createNode: makeStaticTurn("turn-1", "Step A: inspect chatApp\\nStep B: trace remount\\nStep C: verify Yoga nodes")
        })
        window.push({
          id: "turn-2",
          estimatedLines: 6,
          createNode: makeStaticTurn("turn-2", "Second turn reasoning\\nLine 2\\nLine 3\\nLine 4")
        })

        // Also mount a pinned live turn (not recreated by includePinned: false)
        const liveTurnBox = new BoxRenderable(renderer, {
          id: "turn-live",
          width: "100%",
          flexDirection: "column"
        })
        const liveBlock = createPsionicThinkingBlock(renderer, thinkingStyle, theme, {
          idPrefix: "turn-live-think",
          content: "Live reasoning line 1\\nLive reasoning line 2\\nLive reasoning line 3",
          streaming: true,
          initialOpen: true,
          animationFrameMs: 8,
          liveTimerIntervalMs: 12
        })
        registerThinkingBlock(liveTurnBox, liveBlock)
        liveTurnBox.add(liveBlock.box)
        window.push({
          id: "turn-live",
          estimatedLines: 6,
          pinned: true,
          createNode: () => liveTurnBox
        })

        await setup.renderOnce()
        if (thinkingBlocks.length !== 3) {
          throw new Error("Expected 3 active thinking blocks initially, got " + thinkingBlocks.length)
        }

        const triggerCtrlO = async () => {
          verboseTranscript = !verboseTranscript
          window.remountVisible({ preserveScroll: true, includePinned: false })
          for (let i = thinkingBlocks.length - 1; i >= 0; i -= 1) {
            if (thinkingBlocks[i]!.box.isDestroyed) {
              thinkingBlocks[i]!.dispose()
              thinkingBlocks.splice(i, 1)
            }
          }
          for (const block of thinkingBlocks) {
            if (block.isOpen() !== verboseTranscript) {
              block.setOpen(verboseTranscript, true)
            }
          }
          await setup.renderOnce()
        }

        // Toggle Ctrl+O 5 times rapidly (expand -> collapse mid-animation -> expand -> collapse -> expand)
        await triggerCtrlO() // 1: ON (expand)
        const expandedFrame = setup.captureCharFrame()
        if (!expandedFrame.includes("Step A: inspect chatApp")) {
          throw new Error("Expected expanded thinking content after 1st Ctrl+O")
        }

        await new Promise((r) => setTimeout(r, 10))
        await triggerCtrlO() // 2: OFF (collapse — previously threw Native scene Yoga node is freed!)
        await new Promise((r) => setTimeout(r, 10))
        await triggerCtrlO() // 3: ON
        await triggerCtrlO() // 4: OFF
        await triggerCtrlO() // 5: ON

        // Wait long enough for every animation step, live timer, and auto-collapse timer to run
        await new Promise((r) => setTimeout(r, 120))
        await setup.renderOnce()

        if (thinkingBlocks.length !== 3) {
          throw new Error("Expected exactly 3 live thinking blocks (no leaks), got " + thinkingBlocks.length)
        }
        if (uncaught.length > 0) {
          throw new Error("Uncaught errors during Ctrl+O toggles: " + String(uncaught[0]))
        }

        // Clean teardown must also leave zero active timers firing after destroy
        for (const b of thinkingBlocks) b.dispose()
      } finally {
        setup.renderer.destroy()
        await new Promise((r) => setTimeout(r, 40))
        process.off("uncaughtException", onUncaught)
        process.off("unhandledRejection", onUncaught)
      }

      if (uncaught.length > 0) {
        throw new Error("Uncaught error after renderer destroy: " + String(uncaught[0]))
      }
      console.log("CTRL_O_REGRESSION_OK")
    `

    const out = execFileSync("bun", ["-e", script], {
      cwd: PKG_DIR,
      encoding: "utf8",
      timeout: 30_000
    })
    expect(out).toContain("CTRL_O_REGRESSION_OK")
  })

  it("evicts discarded round thinking blocks cleanly on retry so thinking is never jumbled across rounds (Bun/OpenTUI)", () => {
    const script = `
      import { BoxRenderable } from "@opentui/core"
      import { createTestRenderer } from "@opentui/core/testing"
      import { createTuiShellLayout } from "./src/tui/chromeHelpers.ts"
      import { PSIONIC_DARK_THEME } from "./src/tui/theme.ts"
      import { createTranscriptController } from "./src/tui/transcriptController.ts"

      const setup = await createTestRenderer({ width: 100, height: 30 })
      try {
        const { renderer } = setup
        const layout = createTuiShellLayout(renderer, PSIONIC_DARK_THEME, "local", "Ask anything…")
        renderer.root.add(layout.shell)

        const transcript = createTranscriptController({
          renderer,
          scrollBox: layout.scrollBox,
          stickyPromptBar: layout.stickyPromptBar,
          stickyPromptText: layout.stickyPromptText,
          jumpToBottomBar: layout.jumpToBottomBar,
          jumpToBottomText: layout.jumpToBottomText,
          initialShowThinking: true,
          isClosing: () => false,
          getTheme: () => PSIONIC_DARK_THEME,
          getSession: () => undefined,
          getReducedMotion: () => true,
          getCollapsedReadGroups: () => true,
          getShowTokenSpeed: () => false,
          emitToScrollbackIfSplitFooter: () => {},
          buildWelcomeNode: () => new BoxRenderable(renderer, { width: "100%", height: 1 }),
          onWelcomeUnmounted: () => {},
          pushToast: () => "t1",
          updateSpinnerVerb: () => {},
          onResetSubagentView: () => {},
          onChromeUpdated: () => {}
        })

        const liveTurn = transcript.beginLiveTurn(1, "create github issue")

        // Round 0 (failed empty/reasoning-only round) streams stale thinking (contracted by default)
        const initialBlock = liveTurn.ensureThinkingBlock()
        liveTurn.recordThinkingDelta("STALE_JUNK_THINKING_SHOULD_GO_AHEAD")
        liveTurn.setLiveState({ accumulatedReasoning: "STALE_JUNK_THINKING_SHOULD_GO_AHEAD", reasoningDirty: true })
        liveTurn.flushStreamBuffers()
        await setup.renderOnce()
        if (initialBlock.isOpen() || setup.captureCharFrame().includes("STALE_JUNK_THINKING_SHOULD_GO_AHEAD")) {
          throw new Error("Expected initial round thinking to remain contracted until explicitly expanded")
        }
        initialBlock.setOpen(true, false)
        await setup.renderOnce()
        if (!setup.captureCharFrame().includes("STALE_JUNK_THINKING_SHOULD_GO_AHEAD")) {
          throw new Error("Expected initial round thinking to render when expanded before discard")
        }

        // round_discard evicts the failed thinking block and clears accumulators
        liveTurn.discardCurrentRoundBlocks()

        // Retry round streams clean thinking (contracted by default) and final answer
        const retriedBlock = liveTurn.ensureThinkingBlock()
        liveTurn.recordThinkingDelta("CLEAN_RETRIED_THINKING")
        liveTurn.setLiveState({ accumulatedReasoning: "CLEAN_RETRIED_THINKING", reasoningDirty: true })
        liveTurn.flushStreamBuffers()
        const md = liveTurn.ensureReplyBlock()
        md.content = "Created issue #14817."
        md.streaming = false
        liveTurn.recordProseDelta("Created issue #14817.")
        await setup.renderOnce()
        if (retriedBlock.isOpen() || setup.captureCharFrame().includes("CLEAN_RETRIED_THINKING")) {
          throw new Error("Expected retried round thinking to remain contracted until explicitly expanded")
        }
        retriedBlock.setOpen(true, false)
        await setup.renderOnce()

        const frame = setup.captureCharFrame()
        if (frame.includes("STALE_JUNK_THINKING_SHOULD_GO_AHEAD")) {
          throw new Error("Discarded round thinking leaked into retried frame!")
        }
        if (!frame.includes("CLEAN_RETRIED_THINKING") || !frame.includes("Created issue #14817.")) {
          throw new Error("Expected clean retried thinking and reply in frame")
        }
        const parts = liveTurn.getTurnParts().filter((p) => p.kind === "thinking")
        if (parts.length !== 1 || parts[0]!.content !== "CLEAN_RETRIED_THINKING") {
          throw new Error("Unexpected sessionStore thinking parts: " + JSON.stringify(parts))
        }
        liveTurn.dispose()
      } finally {
        setup.renderer.destroy()
      }
      console.log("DISCARD_ROUND_OK")
    `

    const out = execFileSync("bun", ["-e", script], {
      cwd: PKG_DIR,
      encoding: "utf8",
      timeout: 30_000
    })
    expect(out).toContain("DISCARD_ROUND_OK")
  })
})
