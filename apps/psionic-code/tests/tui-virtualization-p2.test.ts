import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import { BUILTIN_COMMAND_HANDLERS, CommandRegistry } from "../src/chat/commandRegistry.ts"
import { readStoredPreferences, saveStoredPreferences } from "../src/chat/preferences.ts"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import {
  SubagentRegistry,
  type SubagentRecord,
  type SubagentTranscriptEntry
} from "../src/chat/subagent.ts"
import { parseCliArgs } from "../src/cli.ts"
import { BUILTIN_COMMANDS } from "../src/contracts/command.ts"
import { BUILTIN_SLASH_COMMANDS } from "../src/tui/autocomplete.ts"
import {
  SubagentViewController,
  computeSubagentEntryKey,
  type SubagentNodeFactory
} from "../src/tui/subagentView.ts"
import {
  StderrInterceptor,
  annotateOsc8Hyperlinks,
  buildOsc52CopySequence,
  formatOsc8Link,
  isOsc8Enabled,
  resolveTuiScreenMode,
  sanitizeOsc8Url,
  shouldEnableMouseCapture
} from "../src/tui/terminalProtocol.ts"
import {
  AdaptiveFlushScheduler,
  VirtualizedTranscriptWindow,
  formatEarlierItemsIndicator,
  formatLaterItemsIndicator
} from "../src/tui/transcriptWindow.ts"

interface MockRenderNode {
  readonly id: string
  readonly kind: string
  text: string
  destroyed: boolean
  destroy: () => void
}

function makeMockNode(id: string, kind: string, text: string): MockRenderNode {
  const node: MockRenderNode = {
    id,
    kind,
    text,
    destroyed: false,
    destroy: () => {
      node.destroyed = true
    }
  }
  return node
}

const mockEndpoint: ChatEndpoint = {
  provider: "openai",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "test-model"
}

describe("Issue #14763 P1 — Virtualized Transcript Window & Adaptive Flush Scheduler", () => {
  it("handles a 250-turn (500-item) transcript stress test with strict mounted node cap, eviction, and scroll-up remounting in <500ms", () => {
    const startedAt = performance.now()
    const maxMountedItems = 80
    const children: Array<MockRenderNode> = []
    const createdNodes: Array<MockRenderNode> = []
    let maxObservedItemChildren = 0

    const countItemChildren = (): number =>
      children.filter((c) => c.kind !== "spacer-top" && c.kind !== "spacer-bottom").length

    const window = new VirtualizedTranscriptWindow<MockRenderNode>({
      maxMountedItems,
      pageLoadStep: 20,
      overscan: 6,
      container: {
        add: (node, index) => {
          if (index !== undefined && index >= 0 && index <= children.length) {
            children.splice(index, 0, node)
          } else {
            children.push(node)
          }
          const itemCount = countItemChildren()
          if (itemCount > maxObservedItemChildren) {
            maxObservedItemChildren = itemCount
          }
          expect(itemCount).toBeLessThanOrEqual(maxMountedItems)
        },
        remove: (node) => {
          const idx = children.indexOf(node)
          if (idx >= 0) children.splice(idx, 1)
        },
        insertBefore: (node, anchor) => {
          const idx = children.indexOf(anchor)
          if (idx >= 0) {
            children.splice(idx, 0, node)
          } else {
            children.unshift(node)
          }
          const itemCount = countItemChildren()
          if (itemCount > maxObservedItemChildren) {
            maxObservedItemChildren = itemCount
          }
          expect(itemCount).toBeLessThanOrEqual(maxMountedItems)
        }
      },
      spacer: {
        createSpacer: (hiddenCount, direction) =>
          makeMockNode(
            `spacer-${direction}`,
            direction === "top" ? "spacer-top" : "spacer-bottom",
            direction === "top"
              ? formatEarlierItemsIndicator(hiddenCount)
              : formatLaterItemsIndicator(hiddenCount)
          ),
        updateSpacer: (node, hiddenCount, direction) => {
          node.text =
            direction === "top"
              ? formatEarlierItemsIndicator(hiddenCount)
              : formatLaterItemsIndicator(hiddenCount)
        }
      }
    })

    // Push 250 turns = 500 logical items (prompt + turn reply/tool block per turn).
    for (let turn = 1; turn <= 250; turn += 1) {
      const promptId = `prompt-${turn}`
      window.push({
        id: promptId,
        kind: "prompt",
        estimatedLines: 2,
        createNode: () => {
          const n = makeMockNode(promptId, "prompt", `User prompt #${turn}`)
          createdNodes.push(n)
          return n
        }
      })

      const turnId = `turn-${turn}`
      const kind = turn % 5 === 0 ? "tool" : turn % 3 === 0 ? "thinking" : "turn"
      window.push({
        id: turnId,
        kind,
        estimatedLines: 4,
        createNode: () => {
          const n = makeMockNode(turnId, kind, `Assistant output #${turn}`)
          createdNodes.push(n)
          return n
        }
      })
    }

    const tailStats = window.getStats()
    expect(tailStats.totalItems).toBe(500)
    expect(tailStats.mountedCount).toBe(maxMountedItems)
    expect(tailStats.peakMountedCount).toBe(maxMountedItems)
    expect(maxObservedItemChildren).toBe(maxMountedItems)
    expect(tailStats.hiddenAbove).toBe(420)
    expect(tailStats.hiddenBelow).toBe(0)
    expect(tailStats.evictedCount).toBe(420)
    expect(tailStats.hasTopSpacer).toBe(true)
    expect(tailStats.hasBottomSpacer).toBe(false)

    // Verify top spacer indicator and exact chronological tail items.
    expect(children[0]?.kind).toBe("spacer-top")
    expect(children[0]?.text).toBe("↑ 420 earlier items (scroll up to load)")
    const tailMountedIds = window.getMountedIds()
    expect(tailMountedIds[0]).toBe("prompt-211")
    expect(tailMountedIds[tailMountedIds.length - 1]).toBe("turn-250")

    // Verify evicted early nodes were actually destroyed.
    const destroyedCount = createdNodes.filter((n) => n.destroyed).length
    expect(destroyedCount).toBe(420)

    // Simulate scrolling up near top -> dynamically remount earlier items!
    const upRes = window.onScrollPosition({
      scrollTop: 2,
      scrollHeight: 300,
      viewportHeight: 30
    })
    expect(upRes.loadedEarlier).toBe(20)
    expect(window.getMountedCount()).toBe(maxMountedItems)
    expect(window.getHiddenAboveCount()).toBe(400)
    expect(window.getHiddenBelowCount()).toBe(20)
    expect(children[0]?.text).toBe("↑ 400 earlier items (scroll up to load)")
    expect(children[children.length - 1]?.kind).toBe("spacer-bottom")
    expect(children[children.length - 1]?.text).toBe("↓ 20 newer items (scroll down to load)")
    expect(window.getMountedIds()[0]).toBe("prompt-201")
    expect(window.getMountedIds()[window.getMountedIds().length - 1]).toBe("turn-240")

    // Scroll all the way back to the very first item (turn #1).
    let safety = 0
    while (window.getHiddenAboveCount() > 0 && safety < 50) {
      window.loadEarlier(20)
      expect(window.getMountedCount()).toBeLessThanOrEqual(maxMountedItems)
      safety += 1
    }
    expect(window.getHiddenAboveCount()).toBe(0)
    expect(window.getStats().hasTopSpacer).toBe(false)
    expect(window.getMountedIds()[0]).toBe("prompt-1")
    expect(children[0]?.id).toBe("prompt-1")

    // Jump back to tail cleanly.
    window.jumpToBottom()
    expect(window.isFollowingTail()).toBe(true)
    expect(window.getMountedCount()).toBe(maxMountedItems)
    expect(window.getHiddenBelowCount()).toBe(0)
    expect(window.getStats().hasBottomSpacer).toBe(false)
    expect(window.getMountedIds()[window.getMountedIds().length - 1]).toBe("turn-250")

    const elapsedMs = performance.now() - startedAt
    expect(elapsedMs).toBeLessThan(500)

    window.clear()
    expect(window.getTotalCount()).toBe(0)
    expect(children).toHaveLength(0)
  })

  it("adapts stream flush coalescing intervals across normal, burst, heavy-burst, and blurred states", () => {
    let fakeNow = 1_000
    let nextTimerId = 1
    const timers = new Map<number, { readonly fn: () => void; readonly delayMs: number }>()
    let flushes = 0

    const scheduler = new AdaptiveFlushScheduler({
      onFlush: () => {
        flushes += 1
      },
      baseIntervalMs: 32,
      burstIntervalMs: 80,
      heavyBurstIntervalMs: 120,
      blurredIntervalMs: 120,
      now: () => fakeNow,
      setTimer: (fn, ms) => {
        const id = nextTimerId++
        timers.set(id, { fn, delayMs: ms })
        return id
      },
      clearTimer: (handle) => {
        timers.delete(handle as number)
      }
    })

    // Normal focused streaming starts at 32ms.
    expect(scheduler.getEffectiveIntervalMs()).toBe(32)
    scheduler.notifyChunk(16, true)
    expect(flushes).toBe(1)

    // Subsequent rapid chunks within 32ms coalesce into one scheduled flush.
    fakeNow += 10
    scheduler.notifyChunk(20)
    fakeNow += 10
    scheduler.notifyChunk(20)
    expect(flushes).toBe(1)
    expect(timers.size).toBe(1)
    const firstScheduled = [...timers.values()][0]!
    expect(firstScheduled.delayMs).toBe(22)

    // Fire timer.
    fakeNow += 22
    timers.clear()
    firstScheduled.fn()
    expect(flushes).toBe(2)

    // Heavy burst (> 1,200 chars -> 80ms; > 4,000 chars -> 120ms).
    fakeNow += 5
    scheduler.notifyChunk(1_500)
    expect(scheduler.getEffectiveIntervalMs()).toBe(80)

    fakeNow += 5
    scheduler.notifyChunk(3_000)
    expect(scheduler.getEffectiveIntervalMs()).toBe(120)

    // Blurred terminal window immediately enforces 120ms even after burst window expires.
    fakeNow += 1_000
    expect(scheduler.getEffectiveIntervalMs()).toBe(32)
    scheduler.setTerminalFocused(false)
    expect(scheduler.getEffectiveIntervalMs()).toBe(120)

    scheduler.setTerminalFocused(true)
    expect(scheduler.getEffectiveIntervalMs()).toBe(32)
    scheduler.dispose()
  })
})

describe("Issue #14763 P2 — Incremental Subagent View Updates", () => {
  it("performs 0 full-tree rebuilds across 55 streaming ticks and rebuilds cleanly only when switching subagent ID or shrinking", () => {
    const mountedChildren: Array<MockRenderNode> = []
    let headerCreates = 0
    let headerUpdates = 0

    const factory: SubagentNodeFactory<MockRenderNode> = {
      createHeader: (record) => {
        headerCreates += 1
        const node = makeMockNode(
          `header-${record.id}`,
          "header",
          `${record.subagentType}:${record.status}:${record.tokenCount}`
        )
        return {
          node,
          update: (next) => {
            headerUpdates += 1
            node.text = `${next.subagentType}:${next.status}:${next.tokenCount}`
          },
          dispose: () => node.destroy()
        }
      },
      createEntry: (entry, index) => {
        const key = computeSubagentEntryKey(entry, index)
        const serialize = (e: SubagentTranscriptEntry): string => {
          if (e.kind === "tool") return `${e.name}:${e.status}:${e.preview}:${e.durationMs ?? ""}`
          if (e.kind === "reply") return `${e.text}|streaming=${e.streaming}`
          if (e.kind === "thinking") return `${e.text}|final=${e.finalized}`
          return e.text
        }
        let lastSerialized = serialize(entry)
        const node = makeMockNode(`entry-${key}`, entry.kind, lastSerialized)
        return {
          kind: entry.kind,
          key,
          node,
          patch: (next) => {
            const nextSerialized = serialize(next)
            if (nextSerialized === lastSerialized) return false
            lastSerialized = nextSerialized
            node.text = nextSerialized
            return true
          },
          dispose: () => node.destroy()
        }
      }
    }

    const controller = new SubagentViewController<MockRenderNode>({
      add: (node) => mountedChildren.push(node),
      remove: (node) => {
        const idx = mountedChildren.indexOf(node)
        if (idx >= 0) mountedChildren.splice(idx, 1)
      },
      getChildren: () => mountedChildren
    })

    const registry = new SubagentRegistry()
    const alpha = registry.createRecord({
      id: "agent_alpha",
      subagentType: "explore",
      description: "Inspect TUI architecture",
      prompt: "Inspect TUI files",
      model: "test-model",
      startTime: 1_000,
      status: "running",
      progressSummary: "Starting",
      session: { streamTurn: () => Stream.empty }
    })

    // Tick 1: initial mount with prompt entry.
    alpha.entries.push({ kind: "prompt", text: "Inspect TUI files" })
    controller.sync(alpha, factory, { now: 1_050, contextKey: "dark" })
    expect(controller.getMetrics().fullRebuilds).toBe(0)
    expect(controller.getMetrics().nodesCreated).toBe(1)

    // Ticks 2..11: streaming thinking entry (appended once, then patched in-place).
    const thinkingEntry: Extract<SubagentTranscriptEntry, { readonly kind: "thinking" }> = {
      kind: "thinking",
      text: "Step 0",
      startedAt: 1_100,
      finalized: false
    }
    alpha.entries.push(thinkingEntry)
    for (let i = 1; i <= 10; i += 1) {
      thinkingEntry.text += ` token-${i}`
      if (i === 10) {
        thinkingEntry.finalized = true
        thinkingEntry.elapsedMs = 450
      }
      alpha.tokenCount += 12
      controller.sync(alpha, factory, { now: 1_100 + i * 30, contextKey: "dark" })
    }

    // Ticks 12..15: tool call entry starts running, streams progress, completes ok.
    const toolEntry: Extract<SubagentTranscriptEntry, { readonly kind: "tool" }> = {
      kind: "tool",
      id: "call_read_1",
      name: "read",
      summary: "chatApp.ts",
      status: "running",
      preview: "Reading…"
    }
    alpha.entries.push(toolEntry)
    alpha.toolCount = 1
    controller.sync(alpha, factory, { now: 1_500, contextKey: "dark" })
    toolEntry.preview = "Read 400 lines"
    controller.sync(alpha, factory, { now: 1_540, contextKey: "dark" })
    toolEntry.status = "ok"
    toolEntry.durationMs = 82
    controller.sync(alpha, factory, { now: 1_582, contextKey: "dark" })

    // Ticks 16..55: 40 streaming reply ticks patched strictly in-place.
    const replyEntry: Extract<SubagentTranscriptEntry, { readonly kind: "reply" }> = {
      kind: "reply",
      text: "Summary:",
      streaming: true
    }
    alpha.entries.push(replyEntry)
    for (let tick = 1; tick <= 40; tick += 1) {
      replyEntry.text += ` word${tick}`
      if (tick === 40) {
        replyEntry.streaming = false
        alpha.status = "completed"
        alpha.endTime = 3_000
      }
      alpha.tokenCount += 4
      controller.sync(alpha, factory, { now: 1_600 + tick * 32, contextKey: "dark" })
    }

    const afterAlpha = controller.getMetrics()
    expect(afterAlpha.fullRebuilds).toBe(0)
    expect(afterAlpha.incrementalTicks).toBe(53)
    expect(afterAlpha.nodesCreated).toBe(4) // 1 prompt + 1 thinking + 1 tool + 1 reply
    expect(afterAlpha.nodesDestroyed).toBe(0)
    expect(afterAlpha.inPlacePatches).toBeGreaterThanOrEqual(45)
    expect(afterAlpha.mountedEntries).toBe(4)
    expect(headerCreates).toBe(1)
    expect(headerUpdates).toBe(53)
    expect(mountedChildren).toHaveLength(5) // 1 header + 4 entries
    expect(mountedChildren[4]?.text).toContain("word40|streaming=false")

    // Capture old nodes to verify teardown upon switching subagent ID.
    const alphaNodes = [...mountedChildren]

    const beta: SubagentRecord = registry.createRecord({
      id: "agent_beta",
      subagentType: "verify",
      description: "Verify build",
      prompt: "Run checks",
      model: "test-model",
      startTime: 4_000,
      status: "running",
      progressSummary: "Running",
      session: { streamTurn: () => Stream.empty }
    })
    beta.entries.push({ kind: "prompt", text: "Run checks" })
    beta.entries.push({ kind: "reply", text: "All checks green.", streaming: false })

    controller.sync(beta, factory, { now: 4_100, contextKey: "dark" })
    const afterSwitch = controller.getMetrics()
    expect(afterSwitch.fullRebuilds).toBe(1)
    expect(afterSwitch.activeSubagentId).toBe("agent_beta")
    expect(afterSwitch.mountedEntries).toBe(2)
    expect(afterSwitch.nodesDestroyed).toBe(4)
    expect(headerCreates).toBe(2)
    expect(alphaNodes.every((n) => n.destroyed)).toBe(true)

    // Shrinking entries triggers a clean rebuild.
    beta.entries.pop()
    controller.sync(beta, factory, { now: 4_200, contextKey: "dark" })
    expect(controller.getMetrics().fullRebuilds).toBe(2)
    expect(controller.getMetrics().mountedEntries).toBe(1)
  })
})

describe("Issue #14763 P3 — Dual Screen Modes (/tui fullscreen & /tui classic|split-footer)", () => {
  it("resolves CLI flags, env vars, preferences, and auto-fallbacks (tmux -CC, TERM=dumb, narrow panes)", () => {
    // CLI argument parsing
    expect(parseCliArgs(["--fullscreen"])).toMatchObject({
      mode: "tui",
      tuiScreenMode: "fullscreen"
    })
    expect(parseCliArgs(["--classic"])).toMatchObject({
      mode: "tui",
      tuiScreenMode: "classic"
    })
    expect(parseCliArgs(["--split-footer"])).toMatchObject({
      mode: "tui",
      tuiScreenMode: "classic"
    })

    // Default normal terminal -> fullscreen / alternate-screen
    expect(resolveTuiScreenMode({ env: { TERM: "xterm-256color" }, columns: 120 })).toEqual({
      preference: "fullscreen",
      screenMode: "alternate-screen",
      source: "default"
    })

    // Env PSIONIC_TUI_MODE
    expect(
      resolveTuiScreenMode({ env: { TERM: "xterm-256color", PSIONIC_TUI_MODE: "split-footer" }, columns: 120 })
    ).toEqual({
      preference: "classic",
      screenMode: "split-footer",
      source: "env"
    })

    // Auto-fallback: iTerm2 + TMUX control mode (tmux -CC)
    const itermTmux = resolveTuiScreenMode({
      preferenceMode: "fullscreen",
      env: { TERM_PROGRAM: "iTerm.app", TMUX: "/tmp/tmux-501/default,1234,0" },
      columns: 120
    })
    expect(itermTmux.screenMode).toBe("split-footer")
    expect(itermTmux.source).toBe("auto-fallback")
    expect(itermTmux.fallbackReason).toContain("tmux -CC")

    // Auto-fallback: TERM=dumb
    const dumb = resolveTuiScreenMode({ env: { TERM: "dumb" }, columns: 120 })
    expect(dumb.screenMode).toBe("split-footer")
    expect(dumb.source).toBe("auto-fallback")

    // Auto-fallback: narrow pane (< 60 cols)
    const narrow = resolveTuiScreenMode({ env: { TERM: "xterm-256color" }, columns: 48 })
    expect(narrow.screenMode).toBe("split-footer")
    expect(narrow.source).toBe("auto-fallback")
    expect(narrow.fallbackReason).toContain("48 cols")

    // Explicit CLI --fullscreen overrides auto-fallback
    const cliOverride = resolveTuiScreenMode({
      cliMode: "fullscreen",
      env: { TERM_PROGRAM: "iTerm.app", TMUX: "/tmp/tmux-501/default,1234,0" },
      columns: 48
    })
    expect(cliOverride).toEqual({
      preference: "fullscreen",
      screenMode: "alternate-screen",
      source: "cli"
    })
  })

  it("persists tuiScreenMode in user preferences and enforces 1:1 /tui BUILTIN_COMMANDS parity", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-tui-mode-"))
    try {
      saveStoredPreferences({ tuiScreenMode: "classic" }, tmpHome)
      expect(readStoredPreferences(tmpHome)?.tuiScreenMode).toBe("classic")

      const resolvedFromPref = resolveTuiScreenMode({
        preferenceMode: readStoredPreferences(tmpHome)?.tuiScreenMode,
        env: { TERM: "xterm-256color" },
        columns: 120
      })
      expect(resolvedFromPref).toEqual({
        preference: "classic",
        screenMode: "split-footer",
        source: "preference"
      })

      saveStoredPreferences({ tuiScreenMode: "fullscreen" }, tmpHome)
      expect(readStoredPreferences(tmpHome)?.tuiScreenMode).toBe("fullscreen")
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }

    // Strict 1:1 parity across BUILTIN_COMMANDS, BUILTIN_COMMAND_HANDLERS, autocomplete, and /help
    expect(BUILTIN_COMMANDS.some((c) => c.name === "tui")).toBe(true)
    expect(Object.keys(BUILTIN_COMMAND_HANDLERS)).toContain("tui")
    expect(BUILTIN_SLASH_COMMANDS.some((c) => c.name === "tui")).toBe(true)
    const registry = new CommandRegistry()
    expect(registry.formatHelp()).toContain("/tui")

    const session = new ChatSession(mockEndpoint, undefined, [], "local", undefined, [], process.cwd(), undefined, {
      loadSettingsPermissions: false
    })
    expect(session.handleInput("/tui")).toEqual({ kind: "tui-mode" })
    expect(session.handleInput("/tui fullscreen")).toEqual({ kind: "tui-mode", mode: "fullscreen" })
    expect(session.handleInput("/tui classic")).toEqual({ kind: "tui-mode", mode: "classic" })
    expect(session.handleInput("/tui split-footer")).toEqual({ kind: "tui-mode", mode: "classic" })
    const invalid = session.handleInput("/tui bogus")
    expect(invalid.kind).toBe("output")
    if (invalid.kind === "output") {
      expect(invalid.text).toContain("Usage: /tui")
    }
  })
})

describe("Issue #14763 P4 — Terminal Protocol Polish (OSC 8, StderrInterceptor, Mouse, OSC 52)", () => {
  it("generates safe OSC 8 hyperlinks, rejects ESC/BEL/scheme injection, and honors PSIONIC_DISABLE_OSC8 / NO_COLOR", () => {
    const cleanEnv = { TERM: "xterm-256color" }
    expect(isOsc8Enabled(cleanEnv)).toBe(true)
    expect(isOsc8Enabled({ PSIONIC_DISABLE_OSC8: "1" })).toBe(false)
    expect(isOsc8Enabled({ NO_COLOR: "1" })).toBe(false)

    const link = formatOsc8Link("https://openagents.com/docs", "Docs", { env: cleanEnv })
    expect(link).toBe("\x1b]8;;https://openagents.com/docs\x1b\\Docs\x1b]8;;\x1b\\")

    // ESC and BEL injection MUST be rejected outright.
    expect(sanitizeOsc8Url("https://evil.example/\x1b]52;c;AAAA\x07")).toBeUndefined()
    expect(sanitizeOsc8Url("https://evil.example/\x07injected")).toBeUndefined()
    expect(sanitizeOsc8Url("javascript:alert(1)")).toBeUndefined()

    const refusedEsc = formatOsc8Link("https://evil.example/\x1b[31m", "Click", { env: cleanEnv })
    expect(refusedEsc).toBe("Click")
    expect(refusedEsc).not.toContain("\x1b")

    const refusedBel = formatOsc8Link("https://evil.example/\x07", "Click", { env: cleanEnv })
    expect(refusedBel).toBe("Click")
    expect(refusedBel).not.toContain("\x07")

    // Disabled env returns plain label.
    expect(
      formatOsc8Link("https://openagents.com", "OpenAgents", { env: { PSIONIC_DISABLE_OSC8: "1" } })
    ).toBe("OpenAgents")
    expect(
      formatOsc8Link("https://openagents.com", "OpenAgents", { env: { NO_COLOR: "1" } })
    ).toBe("OpenAgents")

    // Annotate Markdown links, bare URLs, and workspace file:// links while preserving code fences.
    const sample = [
      "Read [the guide](https://openagents.com/guide) or visit https://openagents.com/status.",
      "Inspect src/tui/chatApp.ts:42 for details.",
      "```ts",
      "// https://should-not-be-linkified.example inside code fence",
      "```"
    ].join("\n")
    const annotated = annotateOsc8Hyperlinks(sample, "/workspace/app", { env: cleanEnv })
    expect(annotated).toContain("\x1b]8;;https://openagents.com/guide\x1b\\the guide\x1b]8;;\x1b\\")
    expect(annotated).toContain("\x1b]8;;https://openagents.com/status\x1b\\https://openagents.com/status\x1b]8;;\x1b\\.")
    expect(annotated).toContain("\x1b]8;;file:///workspace/app/src/tui/chatApp.ts\x1b\\src/tui/chatApp.ts:42\x1b]8;;\x1b\\")
    expect(annotated).toContain("// https://should-not-be-linkified.example inside code fence")
    expect(annotated).not.toContain("\x1b]8;;https://should-not-be-linkified.example")

    // Malicious ESC injection in Markdown link never emits OSC 8.
    const badMd = annotateOsc8Hyperlinks("[bait](https://evil.example/\x1b]8;;)", "/workspace", {
      env: cleanEnv
    })
    expect(badMd).not.toContain("\x1b")

    // Disabled via NO_COLOR leaves text unchanged.
    expect(annotateOsc8Hyperlinks(sample, "/workspace/app", { env: { NO_COLOR: "1" } })).toBe(
      sample
    )
  })

  it("intercepts stray stderr writes into a bounded diagnostic buffer and restores process.stderr.write cleanly", () => {
    // 1. Deterministic mock stream test (ring buffer, callbacks, Buffer chunks, ANSI stripping)
    const underlyingWrites: Array<string> = []
    const originalMockWrite = (chunk: string | Uint8Array): boolean => {
      underlyingWrites.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
      return true
    }
    const mockStream = {
      write: originalMockWrite as unknown as NodeJS.WriteStream["write"]
    }

    const capturedLines: Array<string> = []
    const interceptor = new StderrInterceptor({
      stream: mockStream,
      maxEntries: 3,
      onLine: (line) => capturedLines.push(line)
    })

    interceptor.install()
    expect(interceptor.isActive()).toBe(true)
    expect(mockStream.write).not.toBe(originalMockWrite)

    let cbCalled = false
    mockStream.write("\x1b[31mwarn 1\x1b[0m\n", () => {
      cbCalled = true
    })
    expect(cbCalled).toBe(true)
    mockStream.write(Buffer.from("warn 2\nwarn 3\nwarn 4\n", "utf8"))
    mockStream.write("partial trailing")

    // Zero bytes leaked through to the underlying stream while active!
    expect(underlyingWrites).toEqual([])
    expect(capturedLines).toEqual(["warn 1", "warn 2", "warn 3", "warn 4"])
    expect(interceptor.getDroppedCount()).toBe(1)
    expect(interceptor.getLines()).toEqual(["warn 2", "warn 3", "warn 4"])

    interceptor.dispose()
    expect(interceptor.isActive()).toBe(false)
    expect(mockStream.write).toBe(originalMockWrite)
    // Partial trailing line flushed on dispose, bounded to maxEntries=3
    expect(interceptor.getLines()).toEqual(["warn 3", "warn 4", "partial trailing"])

    // Post-dispose writes pass straight through to underlying stream again.
    mockStream.write("restored output\n")
    expect(underlyingWrites).toEqual(["restored output\n"])

    // 2. Real process.stderr restore verification
    const originalRealWrite = process.stderr.write
    const realInterceptor = new StderrInterceptor()
    try {
      realInterceptor.install()
      expect(process.stderr.write).not.toBe(originalRealWrite)
      process.stderr.write("stray library stderr\n")
      expect(realInterceptor.getLines()).toEqual(["stray library stderr"])
    } finally {
      realInterceptor.dispose()
    }
    expect(process.stderr.write).toBe(originalRealWrite)
  })

  it("supports PSIONIC_DISABLE_MOUSE=1 and builds direct + tmux-passthrough OSC 52 sequences with byte caps", () => {
    expect(shouldEnableMouseCapture({})).toBe(true)
    expect(shouldEnableMouseCapture({ PSIONIC_DISABLE_MOUSE: "1" })).toBe(false)
    expect(shouldEnableMouseCapture({ PSIONIC_DISABLE_MOUSE: "true" })).toBe(false)
    expect(shouldEnableMouseCapture({ TERM: "dumb" })).toBe(false)

    // Direct OSC 52 (no TMUX)
    const direct = buildOsc52CopySequence("hello psionic", { env: {} })
    const expectedB64 = Buffer.from("hello psionic", "utf8").toString("base64")
    expect(direct).toBe(`\x1b]52;c;${expectedB64}\x1b\\`)

    // tmux DCS passthrough (TMUX env set)
    const inTmux = buildOsc52CopySequence("hello psionic", {
      env: { TMUX: "/tmp/tmux-501/default,999,0" }
    })
    expect(inTmux).toBe(`\x1bPtmux;\x1b\x1b]52;c;${expectedB64}\x1b\x1b\\\x1b\\`)

    // UTF-8 safe byte cap truncation (multi-byte emoji never split into invalid UTF-8)
    const capped = buildOsc52CopySequence("ΨΨΨΨΨ", { env: {}, maxBytes: 5 })
    const match = /^\x1b\]52;c;([A-Za-z0-9+/=]+)\x1b\\$/.exec(capped)
    expect(match).not.toBeNull()
    const decoded = Buffer.from(match![1]!, "base64").toString("utf8")
    // Each `Ψ` is 2 UTF-8 bytes -> maxBytes 5 keeps exactly 2 complete `Ψ` chars (4 bytes).
    expect(decoded).toBe("ΨΨ")
    expect(Buffer.byteLength(decoded, "utf8")).toBeLessThanOrEqual(5)
  })
})
