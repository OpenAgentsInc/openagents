import { describe, expect, it } from "vitest"
import { PSIONIC_DARK_THEME } from "../src/tui/theme.ts"
import {
  ACTIVE_INDICATOR_BLINK_MS,
  BashTailBuffer,
  BlinkingIndicatorController,
  CollapsedReadSearchGroup,
  MCP_LARGE_RESPONSE_TOKEN_THRESHOLD,
  READ_SEARCH_TARGET_DEBOUNCE_MS,
  createDefaultToolRendererRegistry,
  defaultToolRendererRegistry,
  formatTruncationHint,
  isReadSearchBurstTool,
  partitionToolCallsWithBursts,
  renderToolCall,
  type ToolRenderContext,
  type ToolRenderInput
} from "../src/tui/toolRenderers.ts"

interface FakeTimer {
  readonly id: number
  readonly runAt: number
  readonly fn: () => void
  cleared: boolean
}

function createFakeClock(startMs: number = 0) {
  let nowMs = startMs
  let nextId = 1
  const timers: Array<FakeTimer> = []

  const setTimer = (fn: () => void, ms: number): number => {
    const id = nextId
    nextId += 1
    timers.push({ id, runAt: nowMs + ms, fn, cleared: false })
    return id
  }

  const clearTimer = (handle: unknown): void => {
    const target = timers.find((t) => t.id === handle)
    if (target) target.cleared = true
  }

  const advance = (ms: number): void => {
    const end = nowMs + ms
    while (true) {
      const next = timers
        .filter((t) => !t.cleared && t.runAt <= end)
        .sort((a, b) => a.runAt - b.runAt || a.id - b.id)[0]
      if (!next) break
      nowMs = next.runAt
      next.cleared = true
      next.fn()
    }
    nowMs = end
  }

  const activeCount = (): number => timers.filter((t) => !t.cleared).length

  return {
    now: () => nowMs,
    setTimer,
    clearTimer,
    advance,
    activeCount
  }
}

const baseCtx = (overrides: Partial<ToolRenderContext> = {}): ToolRenderContext => ({
  theme: PSIONIC_DARK_THEME,
  verbose: false,
  blinkOn: true,
  cwd: "/workspace/app",
  enableLinks: true,
  ...overrides
})

describe("Wave 1G — Per-Tool Renderer Registry (R2-09 / R2-29)", () => {
  it("renders Read tool with clickable path, range, line counts, image/PDF badges, Reading Plan, unchanged dedup, and clean errors", () => {
    const readPlan = renderToolCall(
      {
        id: "t-read-1",
        name: "read",
        state: "success",
        durationMs: 42,
        args: { filePath: "src/tui/chatApp.ts", offset: 10, limit: 25 },
        readInfo: { linesRead: 25 },
        fullOutput: "const a = 1\nconst b = 2\n"
      },
      baseCtx()
    )
    expect(readPlan.displayName).toBe("Read")
    expect(readPlan.argSummary).toBe("src/tui/chatApp.ts:10-34")
    expect(readPlan.headerLinkUrl).toBe("file:///workspace/app/src/tui/chatApp.ts")
    expect(readPlan.lines[0]?.text).toContain("Read 25 lines")
    expect(readPlan.lines[0]?.text).toContain("42ms")
    expect(readPlan.lines.length).toBe(1)

    // Verbose Ctrl+O expands syntax-tinted numbered source lines
    const readVerbose = renderToolCall(
      {
        id: "t-read-1",
        name: "read",
        state: "success",
        args: { filePath: "src/tui/chatApp.ts", offset: 10 },
        readInfo: { linesRead: 2 },
        fullOutput: "const a = 1\nreturn a\n"
      },
      baseCtx({ verbose: true })
    )
    expect(readVerbose.lines.length).toBe(3)
    expect(readVerbose.lines[1]?.text).toContain("10 │ const a = 1")

    // Image & PDF badges + unchanged dedup
    const imgRead = renderToolCall(
      {
        id: "t-read-img",
        name: "read",
        state: "success",
        args: { filePath: "diagram.png" },
        readInfo: { mediaKind: "image", widthPx: 1280, heightPx: 720, byteSize: 42_000 }
      },
      baseCtx()
    )
    expect(imgRead.lines[0]?.text).toContain("1280×720")
    expect(imgRead.lines[0]?.text).toContain("KB")

    const pdfRead = renderToolCall(
      {
        id: "t-read-pdf",
        name: "read_pdf",
        state: "success",
        args: { filePath: "spec.pdf", pages: "1-4" },
        readInfo: { mediaKind: "pdf", pageCount: 4, byteSize: 204_800 }
      },
      baseCtx()
    )
    expect(pdfRead.lines[0]?.text).toContain("4 pages")

    const unchangedRead = renderToolCall(
      {
        id: "t-read-dup",
        name: "read",
        state: "success",
        args: { filePath: "src/index.ts" },
        readInfo: { unchanged: true }
      },
      baseCtx()
    )
    expect(unchangedRead.lines[0]?.text).toContain("Unchanged since last read")

    const missingRead = renderToolCall(
      {
        id: "t-read-err",
        name: "read",
        state: "error",
        outcome: "error",
        args: { filePath: "missing.ts" },
        stderr: "ENOENT: no such file or directory, open 'missing.ts'"
      },
      baseCtx()
    )
    expect(missingRead.lines[0]?.text).toBe("File not found")
    expect(missingRead.badge?.tone).toBe("error")
  })

  it("renders Edit tool with real Myers diff integration, rejected-edit preview, and feedback", () => {
    const rawArgs = JSON.stringify({
      filePath: "src/app.ts",
      oldString: "const port = 3000\nconst host = 'localhost'\n",
      newString: "const port = 8093\nconst host = '127.0.0.1'\n"
    })
    const editPlan = renderToolCall(
      {
        id: "t-edit-1",
        name: "edit",
        state: "success",
        durationMs: 18,
        rawArgs
      },
      baseCtx()
    )
    expect(editPlan.displayName).toBe("Edit")
    expect(editPlan.inlineDiff).toBeDefined()
    expect(editPlan.inlineDiff?.addedLines).toBe(2)
    expect(editPlan.inlineDiff?.removedLines).toBe(2)
    expect(editPlan.diffRenderPlan?.rows.length).toBeGreaterThan(0)
    expect(editPlan.diffRenderPlan?.rows.every((r) => r.gutterSelectable === false)).toBe(true)
    expect(editPlan.lines[0]?.text).toContain("Added 2 lines, removed 2 lines")

    // Rejected edit still shows diff preview + warning badge + user feedback
    const rejectedPlan = renderToolCall(
      {
        id: "t-edit-rej",
        name: "edit",
        state: "warning",
        outcome: "rejected",
        rawArgs,
        feedback: "Keep port 3000 for dev"
      },
      baseCtx()
    )
    expect(rejectedPlan.badge?.label).toBe("Rejected")
    expect(rejectedPlan.badge?.tone).toBe("warning")
    expect(rejectedPlan.inlineDiff).toBeDefined()
    expect(rejectedPlan.lines.some((l) => l.text.includes("Keep port 3000 for dev"))).toBe(true)

    // Persisted diff metadata replay (for virtualized remounts & /resume)
    const replayedPlan = renderToolCall(
      {
        id: "t-edit-replay",
        name: "edit",
        state: "success",
        persistedDiff: {
          filePath: "src/app.ts",
          toolName: "edit",
          addedLines: 1,
          removedLines: 1,
          summary: "Added 1 line, removed 1 line",
          hunks: [
            {
              oldStart: 1,
              oldCount: 1,
              newStart: 1,
              newCount: 1,
              header: "@@ -1,1 +1,1 @@",
              lines: [
                { kind: "del", content: "const port = 3000", oldLineNumber: 1 },
                { kind: "add", content: "const port = 8093", newLineNumber: 1 }
              ]
            }
          ]
        }
      },
      baseCtx()
    )
    expect(replayedPlan.inlineDiff?.addedLines).toBe(1)
    expect(replayedPlan.inlineDiff?.removedLines).toBe(1)
    expect(replayedPlan.diffRenderPlan?.rows.some((r) => r.hasWordHighlight === true)).toBe(true)
  })

  it("renders Write tool with 10-line syntax-tinted preview on new files and Myers diff on overwrites", () => {
    const twentyLines = Array.from({ length: 20 }, (_, i) => `export const v${i + 1} = ${i + 1}`).join(
      "\n"
    )
    const collapsed = renderToolCall(
      {
        id: "t-write-new",
        name: "write",
        state: "success",
        args: { filePath: "src/constants.ts", content: twentyLines }
      },
      baseCtx({ verbose: false })
    )
    expect(collapsed.displayName).toBe("Write")
    expect(collapsed.lines[0]?.text).toContain("Wrote 20 lines to src/constants.ts")
    // 1 header + 10 preview lines + 1 truncation hint = 12
    expect(collapsed.lines.length).toBe(12)
    expect(collapsed.lines[11]?.text).toBe(formatTruncationHint(10))
    expect(collapsed.truncatedLineCount).toBe(10)

    // Ctrl+O verbose shows all 20 lines without truncation
    const expanded = renderToolCall(
      {
        id: "t-write-new",
        name: "write",
        state: "success",
        args: { filePath: "src/constants.ts", content: twentyLines }
      },
      baseCtx({ verbose: true })
    )
    expect(expanded.lines.length).toBe(21)
    expect(expanded.truncatedLineCount).toBe(0)

    // Overwrite uses Myers diff
    const overwrite = renderToolCall(
      {
        id: "t-write-ow",
        name: "write",
        state: "success",
        rawArgs: JSON.stringify({
          filePath: "src/constants.ts",
          oldString: "export const v1 = 1\nexport const v2 = 2",
          content: "export const v1 = 100\nexport const v2 = 2"
        })
      },
      baseCtx()
    )
    expect(overwrite.inlineDiff).toBeDefined()
    expect(overwrite.inlineDiff?.addedLines).toBe(1)
    expect(overwrite.inlineDiff?.removedLines).toBe(1)
  })

  it("renders Bash 5-line rolling live tail while streaming and 3-line stdout + red stderr truncation when collapsed", () => {
    const tail = new BashTailBuffer()
    for (let i = 1; i <= 8; i += 1) {
      tail.appendStdout(`stdout line ${i}\n`)
    }
    tail.appendStderr("stderr warn 1\n")
    const live = tail.getLiveTail()
    expect(live.visible.length).toBe(5)
    expect(live.hiddenLines).toBe(4)
    expect(live.visible[4]).toEqual({ stream: "stderr", text: "stderr warn 1" })

    const runningPlan = renderToolCall(
      {
        id: "t-bash-run",
        name: "bash",
        state: "running",
        args: { command: "pnpm test" },
        liveTail: live.visible,
        totalLines: live.totalLines,
        totalBytes: tail.getStats().totalBytes,
        elapsedMs: 4_200
      },
      baseCtx()
    )
    expect(runningPlan.displayName).toBe("Bash")
    expect(runningPlan.lines[0]?.text).toBe("+4 lines")
    expect(runningPlan.lines.some((l) => l.text === "stderr warn 1" && l.isStderr && l.tone === "error")).toBe(true)
    const statusLine = runningPlan.lines[runningPlan.lines.length - 1]
    expect(statusLine?.text).toContain("4.2s")
    expect(statusLine?.text).toContain("(ctrl+b to run in background)")

    // Settled collapsed: 3 lines stdout + 3 lines red stderr + truncation hint + non-zero exit badge
    const stdout10 = Array.from({ length: 10 }, (_, i) => `out-${i + 1}`).join("\n")
    const stderr5 = Array.from({ length: 5 }, (_, i) => `err-${i + 1}`).join("\n")
    const settledCollapsed = renderToolCall(
      {
        id: "t-bash-done",
        name: "bash",
        state: "error",
        outcome: "error",
        exitCode: 2,
        args: { command: "pnpm test" },
        stdout: stdout10,
        stderr: stderr5,
        durationMs: 12_400
      },
      baseCtx({ verbose: false })
    )
    expect(settledCollapsed.badge).toEqual({ label: "Exit 2", tone: "error" })
    const outRows = settledCollapsed.lines.filter((l) => l.text.startsWith("out-"))
    const errRows = settledCollapsed.lines.filter((l) => l.text.startsWith("err-"))
    expect(outRows.length).toBe(3)
    expect(errRows.length).toBe(3)
    expect(errRows.every((l) => l.isStderr && l.tone === "error")).toBe(true)
    // 7 hidden stdout + 2 hidden stderr = 9 hidden lines
    expect(settledCollapsed.truncatedLineCount).toBe(9)
    expect(
      settledCollapsed.lines.some((l) => l.text === "… +9 lines (ctrl+o to expand)" && l.isTruncationHint)
    ).toBe(true)

    // Settled verbose (Ctrl+O): expands all 10 stdout + 5 red stderr lines
    const settledVerbose = renderToolCall(
      {
        id: "t-bash-done",
        name: "bash",
        state: "error",
        outcome: "error",
        exitCode: 2,
        args: { command: "pnpm test" },
        stdout: stdout10,
        stderr: stderr5,
        durationMs: 12_400
      },
      baseCtx({ verbose: true })
    )
    expect(settledVerbose.lines.filter((l) => l.text.startsWith("out-")).length).toBe(10)
    expect(settledVerbose.lines.filter((l) => l.text.startsWith("err-")).length).toBe(5)
    expect(settledVerbose.truncatedLineCount).toBe(0)
  })

  it("truncates long single-line Bash output (e.g. minified JSON) after 3 visual lines with '...' and supports click-to-expand", () => {
    const longJson = JSON.stringify(
      Array.from({ length: 8 }, (_, i) => ({
        number: 14820 + i,
        title: `Issue title number ${i} with plenty of descriptive text to wrap across many rows`,
        labels: ["enhancement", "engine", "priority:P0"]
      }))
    )

    const collapsed = renderToolCall(
      {
        id: "t-bash-long-json",
        name: "bash",
        state: "success",
        outcome: "ok",
        exitCode: 0,
        args: { command: "gh issue list --json number,title,labels" },
        stdout: longJson,
        durationMs: 420
      },
      baseCtx({ verbose: false, maxWidth: 80 })
    )

    const contentLines = collapsed.lines.filter((l) => !l.isTruncationHint)
    expect(contentLines.length).toBe(3)
    expect(contentLines[2]?.text.endsWith("...")).toBe(true)
    expect(collapsed.truncatedLineCount).toBeGreaterThan(0)
    expect(collapsed.lines.some((l) => l.isTruncationHint)).toBe(true)

    const expanded = renderToolCall(
      {
        id: "t-bash-long-json",
        name: "bash",
        state: "success",
        outcome: "ok",
        exitCode: 0,
        args: { command: "gh issue list --json number,title,labels" },
        stdout: longJson,
        durationMs: 420
      },
      baseCtx({ verbose: true, maxWidth: 80 })
    )
    expect(expanded.truncatedLineCount).toBe(0)
    expect(expanded.lines[0]?.text).toBe(longJson)
  })

  it("renders Glob, Grep, Agent inline ├─/└─ tree, WebFetch, WebSearch, MCP (progress/KV/>10k warning), LSP, Plan, AskUserQuestion, and silent tools", () => {
    // Glob & Grep
    const globPlan = renderToolCall(
      {
        id: "t-glob",
        name: "glob",
        state: "success",
        args: { pattern: "src/**/*.ts" },
        fullOutput: "src/a.ts\nsrc/b.ts\nsrc/c.ts\n"
      },
      baseCtx()
    )
    expect(globPlan.lines[0]?.text).toContain("Found 3 files")
    expect(globPlan.lines[0]?.text).toContain("(ctrl+o to expand)")

    const grepPlan = renderToolCall(
      {
        id: "t-grep",
        name: "grep",
        state: "success",
        args: { pattern: "ToastQueue", path: "src/tui" },
        fullOutput: "src/tui/toastQueue.ts:10:ToastQueue\nsrc/tui/chatApp.ts:50:ToastQueue\nsrc/tui/chatApp.ts:90:ToastQueue\n"
      },
      baseCtx({ verbose: true })
    )
    expect(grepPlan.lines[0]?.text).toContain("Found 3 matches across 2 files")
    expect(grepPlan.lines.length).toBe(4)

    // Inline Agent ├─ / └─ tree
    const agentPlan = renderToolCall(
      {
        id: "t-agent",
        name: "agent",
        state: "running",
        elapsedMs: 65_000,
        agentTree: {
          agentType: "explore",
          label: "Audit TUI renderers",
          model: "PQ4A",
          effort: "high",
          toolUses: 7,
          tokens: 4_400,
          prompt: "Inspect src/tui/",
          response: "Found 3 renderers",
          recentTools: [
            { name: "read", summary: "src/tui/diff.ts", state: "success", durationMs: 12 },
            { name: "grep", summary: "StyledText", state: "running" }
          ]
        }
      },
      baseCtx()
    )
    expect(agentPlan.displayName).toBe("Agent")
    expect(agentPlan.badge?.label).toBe("explore · PQ4A")
    expect(agentPlan.lines[0]?.text).toContain("7 tool uses")
    expect(agentPlan.lines[0]?.text).toContain("4.4k tokens")
    expect(agentPlan.lines[0]?.text).toContain("1m 5s")
    expect(agentPlan.lines[1]?.gutter).toBe("  ├─ ")
    expect(agentPlan.lines[2]?.gutter).toBe("  └─ ")

    // WebFetch
    const fetchPlan = renderToolCall(
      {
        id: "t-fetch",
        name: "webfetch",
        state: "success",
        args: { url: "https://example.com/docs" },
        webFetchInfo: { statusCode: 200, statusText: "OK", byteSize: 12_288, cached: true },
        fullOutput: "line1\nline2\nline3\nline4\nline5\n"
      },
      baseCtx()
    )
    expect(fetchPlan.headerLinkUrl).toBe("https://example.com/docs")
    expect(fetchPlan.lines[0]?.text).toContain("Received 12.0 KB (200 OK) · cached")
    expect(fetchPlan.truncatedLineCount).toBe(2)

    // WebSearch
    const searchPlan = renderToolCall(
      {
        id: "t-search",
        name: "websearch",
        state: "success",
        durationMs: 1_800,
        args: { query: "opentui styled text" },
        webSearchInfo: {
          searchCount: 2,
          results: [
            { title: "OpenTUI Docs", url: "https://example.com/1", snippet: "StyledText guide" },
            { title: "GitHub", url: "https://example.com/2" },
            { title: "API", url: "https://example.com/3" },
            { title: "Changelog", url: "https://example.com/4" }
          ]
        }
      },
      baseCtx()
    )
    expect(searchPlan.lines[0]?.text).toContain("Did 2 searches in 1.8s")
    expect(searchPlan.truncatedLineCount).toBe(1)

    // MCP progress bar while running
    const mcpRunning = renderToolCall(
      {
        id: "t-mcp-run",
        name: "mcp__github__search_issues",
        state: "running",
        args: { repo: "openagents", query: "psionic" },
        mcpInfo: { progressPercent: 50, progressMessage: "Fetching page 2" }
      },
      baseCtx()
    )
    expect(mcpRunning.displayName).toBe("MCP · github / search_issues")
    expect(mcpRunning.argSummary).toContain("repo: openagents")
    expect(mcpRunning.lines[0]?.text).toContain("50%")
    expect(mcpRunning.lines[0]?.text).toContain("█")

    // MCP KV unwrapping + >10k-token warning
    const bigBody = JSON.stringify({
      status: "ok",
      url: "https://example.com/issue/42",
      payload: "x".repeat(MCP_LARGE_RESPONSE_TOKEN_THRESHOLD * 4 + 2_000)
    })
    const mcpDone = renderToolCall(
      {
        id: "t-mcp-done",
        name: "mcp__github__get_issue",
        state: "success",
        args: { id: 42 },
        fullOutput: bigBody
      },
      baseCtx()
    )
    expect(mcpDone.lines[0]?.tone).toBe("warning")
    expect(mcpDone.lines[0]?.text).toContain("Large MCP response")
    expect(mcpDone.lines.some((l) => l.linkUrl === "https://example.com/issue/42")).toBe(true)

    // LSP
    const lspPlan = renderToolCall(
      {
        id: "t-lsp",
        name: "lsp",
        state: "success",
        lspInfo: {
          operation: "goToDefinition",
          symbol: "ToastQueueController",
          filePath: "src/tui/toastQueue.ts",
          line: 120,
          character: 14,
          locations: ["src/tui/toastQueue.ts:120:14", "src/tui/chatApp.ts:44:9"]
        }
      },
      baseCtx()
    )
    expect(lspPlan.displayName).toBe("LSP")
    expect(lspPlan.argSummary).toContain("Definition · ToastQueueController")
    expect(lspPlan.lines[0]?.text).toContain("Found 2 definitions across 2 files")

    // AskUserQuestion (Q → A + declined)
    const askPlan = renderToolCall(
      {
        id: "t-ask",
        name: "ask_user_question",
        state: "success",
        questionInfo: {
          answers: [
            { question: "Database?", answer: "SQLite" },
            { question: "Auth?", answer: "None" }
          ]
        }
      },
      baseCtx()
    )
    expect(askPlan.lines[0]?.text).toBe("Database? → SQLite")
    expect(askPlan.lines[1]?.text).toBe("Auth? → None")

    const askDeclined = renderToolCall(
      {
        id: "t-ask-dec",
        name: "ask_user_question",
        state: "warning",
        outcome: "rejected",
        questionInfo: { declined: true, declineReason: "Chat about this" }
      },
      baseCtx()
    )
    expect(askDeclined.badge?.tone).toBe("warning")
    expect(askDeclined.lines[0]?.text).toBe("Chat about this")

    // Silent tools at rest (`todowrite`, `get_dynamic_tools`) expand on Ctrl+O
    for (const silentName of ["todowrite", "get_dynamic_tools"]) {
      const restPlan = renderToolCall(
        {
          id: `t-${silentName}`,
          name: silentName,
          state: "success",
          preview: "updated"
        },
        baseCtx({ verbose: false })
      )
      expect(restPlan.silent).toBe(true)
      expect(restPlan.estimatedLines).toBe(0)

      const verbosePlan = renderToolCall(
        {
          id: `t-${silentName}`,
          name: silentName,
          state: "success",
          preview: "updated"
        },
        baseCtx({ verbose: true })
      )
      expect(verbosePlan.silent).toBe(false)
      expect(verbosePlan.lines.length).toBeGreaterThan(0)
    }

    // Registry metadata check
    const freshRegistry = createDefaultToolRendererRegistry()
    expect(freshRegistry.has("read")).toBe(true)
    expect(freshRegistry.has("mcp__any__tool")).toBe(true)
    expect(defaultToolRendererRegistry.listRegisteredNames().length).toBeGreaterThanOrEqual(15)
  })

  it("drives blinking active ⏺ indicator at 500ms, respects prefersReducedMotion, and emits semantic warning/error/muted badges", () => {
    const clock = createFakeClock()
    const blinker = new BlinkingIndicatorController({
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer
    })
    const phases: Array<boolean> = []
    blinker.subscribe((on) => phases.push(on))

    blinker.start()
    expect(blinker.isBlinkOn()).toBe(true)
    expect(blinker.getDotColor("running", PSIONIC_DARK_THEME)).toBe(
      PSIONIC_DARK_THEME.text.accent
    )

    clock.advance(ACTIVE_INDICATOR_BLINK_MS)
    expect(blinker.isBlinkOn()).toBe(false)
    expect(blinker.getDotColor("running", PSIONIC_DARK_THEME)).toBe(
      PSIONIC_DARK_THEME.text.muted
    )

    clock.advance(ACTIVE_INDICATOR_BLINK_MS)
    expect(blinker.isBlinkOn()).toBe(true)
    expect(phases).toEqual([false, true])

    // Reduced motion holds solid accent and cancels timer
    blinker.setPrefersReducedMotion(true)
    expect(blinker.isBlinkOn()).toBe(true)
    expect(clock.activeCount()).toBe(0)

    blinker.dispose()
    expect(clock.activeCount()).toBe(0)

    // Semantic outcome badges
    const states: ReadonlyArray<{
      readonly input: ToolRenderInput
      readonly expectedTone: string
      readonly expectedLabel: string
    }> = [
      {
        input: { id: "s1", name: "bash", state: "warning", outcome: "interrupted" },
        expectedTone: "warning",
        expectedLabel: "Interrupted"
      },
      {
        input: { id: "s2", name: "bash", state: "warning", outcome: "permission-denied" },
        expectedTone: "warning",
        expectedLabel: "Permission denied"
      },
      {
        input: { id: "s3", name: "bash", state: "hook-blocked", outcome: "hook-blocked" },
        expectedTone: "muted",
        expectedLabel: "Blocked by hook"
      },
      {
        input: { id: "s4", name: "bash", state: "success", outcome: "backgrounded", backgroundTaskId: "bg-1" },
        expectedTone: "info",
        expectedLabel: "Backgrounded · bg-1"
      }
    ]
    for (const tc of states) {
      const plan = renderToolCall(tc.input, baseCtx())
      expect(plan.badge?.tone).toBe(tc.expectedTone)
      expect(plan.badge?.label).toBe(tc.expectedLabel)
    }
  })

  it("groups consecutive read/search bursts in CollapsedReadSearchGroup with 700ms debounced target and Ctrl+O expand", () => {
    expect(isReadSearchBurstTool("read")).toBe(true)
    expect(isReadSearchBurstTool("glob")).toBe(true)
    expect(isReadSearchBurstTool("grep")).toBe(true)
    expect(isReadSearchBurstTool("lsp")).toBe(true)
    expect(isReadSearchBurstTool("get_dynamic_tools")).toBe(true)
    expect(isReadSearchBurstTool("edit")).toBe(false)
    expect(isReadSearchBurstTool("bash")).toBe(false)

    const clock = createFakeClock()
    let changes = 0
    const group = new CollapsedReadSearchGroup({
      id: "burst-1",
      debounceMs: READ_SEARCH_TARGET_DEBOUNCE_MS,
      onChange: () => {
        changes += 1
      },
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer
    })

    expect(group.addCall({ id: "bad", name: "bash", state: "running" })).toBe(false)

    // Rapid burst within < 700ms must debounce active target without flickering
    group.addCall({
      id: "r1",
      name: "read",
      state: "running",
      args: { filePath: "src/a.ts" }
    })
    clock.advance(200)
    expect(group.getDebouncedTarget()).toBeUndefined()

    group.addCall({
      id: "r2",
      name: "read",
      state: "running",
      args: { filePath: "src/b.ts" }
    })
    clock.advance(300)
    expect(group.getDebouncedTarget()).toBeUndefined()

    group.addCall({
      id: "g1",
      name: "grep",
      state: "running",
      args: { pattern: "VirtualizedTranscriptWindow" }
    })
    group.addCall({
      id: "l1",
      name: "lsp",
      state: "running",
      lspInfo: { operation: "hover", filePath: "src/tui/transcriptWindow.ts" }
    })

    // Still < 700ms since last switch
    clock.advance(699)
    expect(group.getDebouncedTarget()).toBeUndefined()

    // Hits exact 700ms debounce boundary -> updates active target
    clock.advance(1)
    expect(group.getDebouncedTarget()).toBe("src/tui/transcriptWindow.ts")

    const runningPlan = group.buildRenderPlan(baseCtx({ verbose: false }))
    expect(runningPlan.expanded).toBe(false)
    expect(runningPlan.isActive).toBe(true)
    expect(runningPlan.summaryText).toBe(
      "Reading 2 files, searching 1 pattern, inspecting 1 symbol…"
    )
    expect(runningPlan.activeTarget).toBe("src/tui/transcriptWindow.ts")

    // Complete all calls -> settled muted summary + clears debounced target & timers
    group.completeCall("r1", { preview: "10 lines", fullOutput: "a\n" })
    group.completeCall("r2", { preview: "20 lines", fullOutput: "b\n" })
    group.completeCall("g1", { fullOutput: "src/tui/transcriptWindow.ts:1:match\n" })
    group.completeCall("l1", { lspInfo: { operation: "hover", locations: ["src/tui/transcriptWindow.ts:1:1"] } })

    expect(group.isActive()).toBe(false)
    expect(group.getDebouncedTarget()).toBeUndefined()
    expect(clock.activeCount()).toBe(0)

    const settledCollapsed = group.buildRenderPlan(baseCtx({ verbose: false }))
    expect(settledCollapsed.summaryText).toBe(
      "Read 2 files, searched 1 pattern, inspected 1 symbol (ctrl+o to expand)"
    )
    expect(settledCollapsed.expandedPlans.length).toBe(0)

    // Ctrl+O verbose mode expands every member into its full ToolRenderPlan
    const settledExpanded = group.buildRenderPlan(baseCtx({ verbose: true }))
    expect(settledExpanded.expanded).toBe(true)
    expect(settledExpanded.expandedPlans.length).toBe(4)
    expect(settledExpanded.expandedPlans.map((p) => p.displayName)).toEqual([
      "Read",
      "Read",
      "Grep",
      "LSP"
    ])
    expect(changes).toBeGreaterThan(0)

    group.dispose()
    expect(clock.activeCount()).toBe(0)

    // Partition helper groups consecutive bursts >= 2 while preserving standalone tools
    const segments = partitionToolCallsWithBursts([
      { id: "1", name: "read", state: "success" },
      { id: "2", name: "grep", state: "success" },
      { id: "3", name: "edit", state: "success" },
      { id: "4", name: "glob", state: "success" }
    ])
    expect(segments.map((s) => s.kind)).toEqual(["read-search-burst", "single", "single"])
  })

  it("truncates huge single-line MCP responses instead of dumping raw blobs into the terminal", () => {
    const plan = renderToolCall(
      {
        id: "mcp-huge-single-line",
        name: "mcp__github__list_pulls",
        args: { repo: "openagents" },
        state: "success",
        fullOutput: "x".repeat(48_000)
      },
      baseCtx({ verbose: false })
    )
    expect(plan.lines.some((l) => l.text.includes("Large MCP response"))).toBe(true)
    const bodyLines = plan.lines.filter((l) => !l.text.includes("Large MCP response"))
    expect(bodyLines.length).toBeGreaterThan(0)
    for (const line of bodyLines) {
      expect(line.text.length).toBeLessThanOrEqual(180)
    }
  })
})
