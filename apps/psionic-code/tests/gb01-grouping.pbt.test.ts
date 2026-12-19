import { execFileSync } from "node:child_process"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { gen, property, type Gen } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { PSIONIC_DARK_THEME } from "../src/tui/theme.ts"
import {
  CollapsedReadSearchGroup,
  READ_SEARCH_TARGET_DEBOUNCE_MS,
  getReadSearchBurstCategory,
  isCollapsibleSettledTool,
  isReadSearchBurstTool,
  makeDeterministicGroupId,
  partitionSettledToolRuns,
  partitionToolCallsWithBursts,
  type SettledToolSegment,
  type ToolOutcomeStatus,
  type ToolRenderContext,
  type ToolRenderInput,
  type ToolVisualState
} from "../src/tui/toolRenderers.ts"

const baseCtx = (overrides: Partial<ToolRenderContext> = {}): ToolRenderContext => ({
  theme: PSIONIC_DARK_THEME,
  verbose: false,
  blinkOn: true,
  cwd: "/workspace/app",
  enableLinks: true,
  ...overrides
})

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

  return { now: () => nowMs, setTimer, clearTimer, advance }
}

const ALL_TOOL_NAMES = [
  "read",
  "read_file",
  "glob",
  "grep",
  "list",
  "lsp",
  "websearch",
  "web_search",
  "webfetch",
  "web_fetch",
  "bash",
  "mcp__github__get_issue",
  "skill",
  "edit",
  "edit_file",
  "write",
  "write_file",
  "notebook_edit",
  "notebookedit",
  "ask_user_question",
  "agent",
  "subagent",
  "todowrite",
  "todo_write",
  "todoread",
  "todo_read",
  "get_dynamic_tools",
  "tool_search"
] as const

const ALL_STATES: ReadonlyArray<ToolVisualState> = [
  "queued",
  "awaiting-approval",
  "running",
  "success",
  "warning",
  "error",
  "hook-blocked"
]

const ALL_OUTCOMES: ReadonlyArray<ToolOutcomeStatus | undefined> = [
  undefined,
  "ok",
  "error",
  "interrupted",
  "rejected",
  "permission-denied",
  "hook-blocked",
  "backgrounded"
]

const ALL_EXIT_CODES: ReadonlyArray<number | undefined> = [undefined, 0, 1, 2, 127]

const UNSAFE_MUTATING_NAMES = new Set([
  "edit",
  "edit_file",
  "write",
  "write_file",
  "notebook_edit",
  "notebookedit"
])

const UNSAFE_INTERACTIVE_OR_SILENT_NAMES = new Set([
  "ask_user_question",
  "agent",
  "subagent",
  "todowrite",
  "todo_write",
  "todoread",
  "todo_read",
  "get_dynamic_tools",
  "tool_search"
])

function isHardUnsafeForSettledRun(call: ToolRenderInput): boolean {
  if (call.state === "running" || call.state === "queued" || call.state === "awaiting-approval") {
    return true
  }
  if (call.state === "error" || call.state === "warning" || call.state === "hook-blocked") {
    return true
  }
  if (call.exitCode !== undefined && call.exitCode !== 0) {
    return true
  }
  if (call.outcome !== undefined && call.outcome !== "ok") {
    return true
  }
  const lower = call.name.trim().toLowerCase()
  if (UNSAFE_MUTATING_NAMES.has(lower) || call.persistedDiff !== undefined) {
    return true
  }
  if (
    UNSAFE_INTERACTIVE_OR_SILENT_NAMES.has(lower) ||
    call.agentTree !== undefined ||
    call.questionInfo !== undefined
  ) {
    return true
  }
  return false
}

const toolCallGen: Gen<ToolRenderInput> = gen.record({
  id: gen.int({ min: 1, max: 99999 }).map((n) => `call-${n}`),
  name: gen.constantFrom(...ALL_TOOL_NAMES),
  state: gen.constantFrom(...ALL_STATES),
  outcome: gen.constantFrom(...ALL_OUTCOMES),
  exitCode: gen.constantFrom(...ALL_EXIT_CODES),
  hasPersistedDiff: gen.bool(),
  hasAgentTree: gen.bool(),
  hasQuestionInfo: gen.bool()
}).map((raw) => ({
  id: raw.id,
  name: raw.name,
  state: raw.state,
  ...(raw.outcome !== undefined ? { outcome: raw.outcome } : {}),
  ...(raw.exitCode !== undefined ? { exitCode: raw.exitCode } : {}),
  ...(raw.hasPersistedDiff
    ? {
        persistedDiff: {
          filePath: "src/example.ts",
          toolName: "edit",
          addedLines: 1,
          removedLines: 1,
          summary: "Added 1 line, removed 1 line",
          hunks: []
        }
      }
    : {}),
  ...(raw.hasAgentTree ? { agentTree: { toolUses: 2 } } : {}),
  ...(raw.hasQuestionInfo ? { questionInfo: { answers: [{ question: "Q?", answer: "A" }] } } : {})
}))

// Biased generator that creates realistic long settled runs interspersed with unsafe tools
const realisticSequenceGen: Gen<ReadonlyArray<ToolRenderInput>> = gen
  .array(
    gen.oneOf(
      toolCallGen,
      gen.oneOf(
        gen.constant("read"),
        gen.constant("grep"),
        gen.constant("glob"),
        gen.constant("list"),
        gen.constant("lsp"),
        gen.constant("webfetch"),
        gen.constant("websearch"),
        gen.constant("bash"),
        gen.constant("mcp__github__get_issue")
      ).map((name, idx = 0): ToolRenderInput => ({
        id: `safe-${name}-${idx}`,
        name,
        state: "success",
        outcome: "ok",
        exitCode: 0
      }))
    ),
    { minLength: 0, maxLength: 28 }
  )
  .map((items) => items.map((item, idx) => ({ ...item, id: `${item.id}-${idx}` })))

function flattenSegments(segments: ReadonlyArray<SettledToolSegment>): Array<ToolRenderInput> {
  const out: Array<ToolRenderInput> = []
  for (const seg of segments) {
    if (seg.kind === "single") out.push(seg.call)
    else out.push(...seg.calls)
  }
  return out
}

describe("GB-01 (#14857) — Generalized Exploratory Bursts, VerbGroup Preview & Settled-Run Auto-Collapsing", () => {
  it("classifies WebSearch and WebFetch into 'web' category and coalesces them seamlessly with read/search/list/lsp", () => {
    expect(getReadSearchBurstCategory("websearch")).toBe("web")
    expect(getReadSearchBurstCategory("web_search")).toBe("web")
    expect(getReadSearchBurstCategory("webfetch")).toBe("web")
    expect(getReadSearchBurstCategory("web_fetch")).toBe("web")
    expect(isReadSearchBurstTool("websearch")).toBe(true)
    expect(isReadSearchBurstTool("webfetch")).toBe(true)

    const segments = partitionToolCallsWithBursts([
      { id: "c1", name: "read", state: "success", args: { filePath: "src/a.ts" } },
      { id: "c2", name: "webfetch", state: "success", args: { url: "https://example.com/a" } },
      { id: "c3", name: "websearch", state: "success", args: { query: "opentui" } },
      { id: "c4", name: "grep", state: "success", args: { pattern: "BoxRenderable" } }
    ])
    expect(segments).toHaveLength(1)
    expect(segments[0]?.kind).toBe("read-search-burst")
    if (segments[0]?.kind === "read-search-burst") {
      expect(segments[0].calls.map((c) => c.id)).toEqual(["c1", "c2", "c3", "c4"])
    }
  })

  it("distinguishes WebFetch vs WebSearch in summary text, preserves 700ms debounced target for web calls, and keeps non-web summary byte-for-byte identical", () => {
    const clock = createFakeClock()
    const group = new CollapsedReadSearchGroup({
      id: "web-burst",
      debounceMs: READ_SEARCH_TARGET_DEBOUNCE_MS,
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer
    })

    group.addCall({ id: "r1", name: "read", state: "running", args: { filePath: "src/a.ts" } })
    group.addCall({ id: "r2", name: "read", state: "running", args: { filePath: "src/b.ts" } })
    group.addCall({
      id: "wf1",
      name: "webfetch",
      state: "running",
      webFetchInfo: { url: "https://docs.example.com/guide" }
    })
    clock.advance(699)
    expect(group.getDebouncedTarget()).toBeUndefined()
    clock.advance(1)
    expect(group.getDebouncedTarget()).toBe("https://docs.example.com/guide")

    group.addCall({
      id: "ws1",
      name: "web_search",
      state: "running",
      webSearchInfo: { query: "effect v4 service" }
    })
    clock.advance(700)
    expect(group.getDebouncedTarget()).toBe("effect v4 service")

    const activePlan = group.buildRenderPlan(baseCtx())
    expect(activePlan.counts).toEqual({
      reads: 2,
      searches: 0,
      lists: 0,
      lspOps: 0,
      webOps: 2,
      total: 4
    })
    expect(activePlan.summaryText).toBe("Reading 2 files, fetching 1 page, searching web (1)…")

    group.completeCall("r1", { preview: "ok" })
    group.completeCall("r2", { preview: "ok" })
    group.completeCall("wf1", { webFetchInfo: { url: "https://docs.example.com/guide", statusCode: 200 } })
    group.completeCall("ws1", { webSearchInfo: { query: "effect v4 service", resultCount: 3 } })

    const settledPlan = group.buildRenderPlan(baseCtx())
    expect(settledPlan.summaryText).toBe(
      "Read 2 files, fetched 1 page, searched web (1) (ctrl+o to expand)"
    )

    // Verify byte-for-byte identical output when webOps === 0
    const nonWeb = new CollapsedReadSearchGroup({ id: "classic-burst" })
    nonWeb.addCall({ id: "1", name: "read", state: "success", args: { filePath: "a.ts" } })
    nonWeb.addCall({ id: "2", name: "read", state: "success", args: { filePath: "b.ts" } })
    nonWeb.addCall({ id: "3", name: "grep", state: "success", args: { pattern: "foo" } })
    nonWeb.addCall({ id: "4", name: "lsp", state: "success", lspInfo: { filePath: "a.ts" } })
    expect(nonWeb.buildRenderPlan(baseCtx()).summaryText).toBe(
      "Read 2 files, searched 1 pattern, inspected 1 symbol (ctrl+o to expand)"
    )
    group.dispose()
    nonWeb.dispose()
  })

  it("populates VerbGroup preview sections with OSC-8 file:// & https:// links and renders selectable: false gutters in OpenTUI", () => {
    const group = new CollapsedReadSearchGroup({ id: "verb-preview" })
    group.addCall({ id: "r1", name: "read", state: "success", args: { filePath: "src/tui/theme.ts" } })
    group.addCall({ id: "r2", name: "read", state: "success", args: { filePath: "src/tui/diff.ts" } })
    group.addCall({ id: "g1", name: "grep", state: "success", args: { pattern: "panelBg", path: "src/tui" } })
    group.addCall({ id: "ls1", name: "list", state: "success", args: { path: "src/tui/renderers" } })
    group.addCall({
      id: "lsp1",
      name: "lsp",
      state: "success",
      lspInfo: { operation: "hover", symbol: "PsionicThemeTokens", filePath: "src/tui/theme.ts" }
    })
    group.addCall({
      id: "wf1",
      name: "webfetch",
      state: "success",
      args: { url: "https://openagents.com/docs" }
    })
    group.addCall({
      id: "ws1",
      name: "websearch",
      state: "success",
      args: { query: "opentui" },
      webSearchInfo: {
        query: "opentui",
        results: [{ title: "OpenTUI", url: "https://opentui.dev" }]
      }
    })

    const previewPlan = group.buildRenderPlan(baseCtx({ expansionMode: "preview" }))
    expect(previewPlan.expansionMode).toBe("preview")
    expect(previewPlan.expanded).toBe(false)
    expect(previewPlan.verbGroups.map((s) => s.heading)).toEqual([
      "Read (2)",
      "Search (1)",
      "List (1)",
      "LSP (1)",
      "Web (2)"
    ])
    expect(previewPlan.verbGroups[0]?.items[0]?.linkUrl).toBe("file:///workspace/app/src/tui/theme.ts")
    expect(previewPlan.verbGroups[0]?.items[1]?.linkUrl).toBe("file:///workspace/app/src/tui/diff.ts")
    expect(previewPlan.verbGroups[1]?.items[0]?.linkUrl).toBe("file:///workspace/app/src/tui")
    expect(previewPlan.verbGroups[2]?.items[0]?.linkUrl).toBe("file:///workspace/app/src/tui/renderers")
    expect(previewPlan.verbGroups[3]?.items[0]?.linkUrl).toBe("file:///workspace/app/src/tui/theme.ts")
    expect(previewPlan.verbGroups[4]?.items[0]?.linkUrl).toBe("https://openagents.com/docs")
    expect(previewPlan.verbGroups[4]?.items[1]?.linkUrl).toBe("https://opentui.dev")

    // Verify rendered OpenTUI VerbGroup gutters have selectable: false & intact link chunks
    const pkgDir = path.resolve(import.meta.dirname, "..")
    const smokeScript = `
      import { TextRenderable, isStyledText } from "@opentui/core"
      import { createTestRenderer } from "@opentui/core/testing"
      import { PSIONIC_DARK_THEME } from "./src/tui/theme.ts"
      import {
        CollapsedReadSearchGroup,
        createCollapsedReadSearchGroupRenderable
      } from "./src/tui/toolRenderers.ts"

      const setup = await createTestRenderer({ width: 96, height: 24 })
      try {
        const g = new CollapsedReadSearchGroup({ id: "vg-dom" })
        g.addCall({ id: "r1", name: "read", state: "success", args: { filePath: "src/a.ts" } })
        g.addCall({ id: "wf1", name: "webfetch", state: "success", args: { url: "https://openagents.com/docs" } })
        let toggleClicks = 0
        const box = createCollapsedReadSearchGroupRenderable(
          setup.renderer,
          g,
          { theme: PSIONIC_DARK_THEME, verbose: false, cwd: "/workspace/app", enableLinks: true },
          { expansionMode: "preview", onToggleExpand: () => { toggleClicks += 1 } }
        )
        const dispatchDown = (node) => {
          node.processMouseEvent({
            type: "down",
            button: 0,
            x: 0,
            y: 0,
            target: node,
            stopPropagation() {},
            preventDefault() {},
            defaultPrevented: false,
            propagationStopped: false
          })
        }
        const rows = box.getChildren()
        // Row 0: header, Row 1: Read (1), Row 2: item r1, Row 3: Web (1), Row 4: item wf1
        if (rows.length !== 5) throw new Error("expected 5 rows, got " + rows.length)
        for (const itemRow of [rows[2], rows[4]]) {
          dispatchDown(itemRow)
          if (toggleClicks !== 0) throw new Error("item row must not hijack mouseDown")
          const [gutter, label] = itemRow.getChildren().filter((c) => c instanceof TextRenderable)
          if (gutter.selectable !== false) throw new Error("VerbGroup item gutter must be selectable: false")
          if (label.selectable !== true) throw new Error("VerbGroup item label must be selectable: true")
          if (!isStyledText(label.content) || !label.content.chunks[0]?.link?.url) {
            throw new Error("expected OSC-8 link chunk on VerbGroup item")
          }
        }
        dispatchDown(rows[0])
        if (toggleClicks !== 1) throw new Error("header row must toggle expand on click")
        console.log(JSON.stringify({ ok: true }))
      } finally {
        setup.renderer.destroy()
      }
    `
    const out = execFileSync("bun", ["-e", smokeScript], {
      cwd: pkgDir,
      encoding: "utf8",
      timeout: 15_000
    }).trim()
    expect((JSON.parse(out.split("\n").pop() ?? "{}") as { ok?: boolean }).ok).toBe(true)
    group.dispose()
  })

  it("produces deterministic group IDs and partitions mixed settled runs >= 4 vs shorter runs vs pure exploratory bursts", () => {
    expect(makeDeterministicGroupId("burst", "t1", "turn-3")).toBe("burst:turn-3:t1")
    expect(makeDeterministicGroupId("settled-run", "t1", "turn-3")).toBe("settled-run:turn-3:t1")
    expect(makeDeterministicGroupId("coalesced-edit", "t1")).toBe("coalesced-edit:t1")

    // Mixed safe run of 6 -> single settled-run
    const mixed6: ReadonlyArray<ToolRenderInput> = [
      { id: "t1", name: "read", state: "success" },
      { id: "t2", name: "read", state: "success" },
      { id: "t3", name: "read", state: "success" },
      { id: "t4", name: "grep", state: "success" },
      { id: "t5", name: "glob", state: "success" },
      { id: "t6", name: "bash", state: "success", exitCode: 0 }
    ]
    const segs6 = partitionSettledToolRuns(mixed6, { turnId: "turn-1" })
    expect(segs6).toHaveLength(1)
    expect(segs6[0]?.kind).toBe("settled-run")
    if (segs6[0]?.kind === "settled-run") {
      expect(segs6[0].groupId).toBe("settled-run:turn-1:t1")
      expect(segs6[0].counts).toEqual({
        reads: 3,
        searches: 2,
        lists: 0,
        lspOps: 0,
        webOps: 0,
        bashOps: 1,
        otherOps: 0,
        total: 6
      })
      expect(segs6[0].summaryText).toBe("Ran 6 tools · 3 reads, 2 searches, 1 bash (click or ctrl+o)")
    }

    // Mixed safe run of 3 (< minRunSize=4) -> falls back to partitionToolCallsWithBursts
    const mixed3: ReadonlyArray<ToolRenderInput> = [
      { id: "m1", name: "read", state: "success" },
      { id: "m2", name: "grep", state: "success" },
      { id: "m3", name: "bash", state: "success", exitCode: 0 }
    ]
    const segs3 = partitionSettledToolRuns(mixed3, { turnId: "turn-2" })
    expect(segs3.map((s) => s.kind)).toEqual(["read-search-burst", "single"])

    // Pure exploratory run of 5 -> stays "read-search-burst" (NOT "settled-run")
    const pure5: ReadonlyArray<ToolRenderInput> = [
      { id: "p1", name: "read", state: "success" },
      { id: "p2", name: "grep", state: "success" },
      { id: "p3", name: "webfetch", state: "success" },
      { id: "p4", name: "websearch", state: "success" },
      { id: "p5", name: "lsp", state: "success" }
    ]
    const segsPure = partitionSettledToolRuns(pure5, { turnId: "turn-3" })
    expect(segsPure).toHaveLength(1)
    expect(segsPure[0]?.kind).toBe("read-search-burst")
  })

  it("enforces all 4 hard safety invariants + silent-tool exclusion in isCollapsibleSettledTool", () => {
    // Live calls
    expect(isCollapsibleSettledTool({ id: "1", name: "read", state: "running" })).toBe(false)
    expect(isCollapsibleSettledTool({ id: "2", name: "bash", state: "queued" })).toBe(false)
    expect(isCollapsibleSettledTool({ id: "3", name: "bash", state: "awaiting-approval" })).toBe(false)

    // Errors, warnings, hook-blocked, non-zero exitCode, non-ok outcomes (even if outcome is "ok")
    expect(isCollapsibleSettledTool({ id: "4", name: "bash", state: "error" })).toBe(false)
    expect(isCollapsibleSettledTool({ id: "4b", name: "read", state: "error", outcome: "ok" })).toBe(false)
    expect(isCollapsibleSettledTool({ id: "5", name: "bash", state: "warning" })).toBe(false)
    expect(isCollapsibleSettledTool({ id: "5b", name: "read", state: "warning", outcome: "ok" })).toBe(false)
    expect(isCollapsibleSettledTool({ id: "6", name: "bash", state: "hook-blocked" })).toBe(false)
    expect(isCollapsibleSettledTool({ id: "6b", name: "read", state: "hook-blocked", outcome: "ok" })).toBe(false)
    expect(isCollapsibleSettledTool({ id: "7", name: "bash", state: "success", exitCode: 1 })).toBe(false)
    expect(isCollapsibleSettledTool({ id: "8", name: "bash", state: "success", outcome: "interrupted" })).toBe(false)
    expect(isCollapsibleSettledTool({ id: "9", name: "bash", state: "success", outcome: "rejected" })).toBe(false)
    expect(isCollapsibleSettledTool({ id: "10", name: "bash", state: "success", outcome: "permission-denied" })).toBe(false)
    expect(isCollapsibleSettledTool({ id: "11", name: "bash", state: "success", outcome: "error" })).toBe(false)
    expect(isCollapsibleSettledTool({ id: "12", name: "bash", state: "success", outcome: "hook-blocked" })).toBe(false)

    // File-mutating tools & persistedDiff
    expect(isCollapsibleSettledTool({ id: "13", name: "edit", state: "success" })).toBe(false)
    expect(isCollapsibleSettledTool({ id: "14", name: "edit_file", state: "success" })).toBe(false)
    expect(isCollapsibleSettledTool({ id: "15", name: "write", state: "success" })).toBe(false)
    expect(isCollapsibleSettledTool({ id: "16", name: "write_file", state: "success" })).toBe(false)
    expect(isCollapsibleSettledTool({ id: "17", name: "notebook_edit", state: "success" })).toBe(false)
    expect(isCollapsibleSettledTool({ id: "18", name: "notebookedit", state: "success" })).toBe(false)
    expect(
      isCollapsibleSettledTool({
        id: "19",
        name: "custom_tool",
        state: "success",
        persistedDiff: {
          filePath: "a.ts",
          toolName: "edit",
          addedLines: 1,
          removedLines: 0,
          summary: "Added 1 line",
          hunks: []
        }
      })
    ).toBe(false)

    // Interactive, subagent, and silent-at-rest tools
    expect(isCollapsibleSettledTool({ id: "20", name: "ask_user_question", state: "success" })).toBe(false)
    expect(isCollapsibleSettledTool({ id: "21", name: "agent", state: "success" })).toBe(false)
    expect(isCollapsibleSettledTool({ id: "22", name: "subagent", state: "success" })).toBe(false)
    expect(
      isCollapsibleSettledTool({ id: "23", name: "custom", state: "success", agentTree: { toolUses: 1 } })
    ).toBe(false)
    expect(
      isCollapsibleSettledTool({
        id: "24",
        name: "custom",
        state: "success",
        questionInfo: { answers: [] }
      })
    ).toBe(false)
    expect(isCollapsibleSettledTool({ id: "25", name: "todowrite", state: "success" })).toBe(false)
    expect(isCollapsibleSettledTool({ id: "26", name: "todoread", state: "success" })).toBe(false)
    expect(isCollapsibleSettledTool({ id: "27", name: "get_dynamic_tools", state: "success" })).toBe(false)
    expect(isCollapsibleSettledTool({ id: "28", name: "tool_search", state: "success" })).toBe(false)

    // Safe settled calls
    expect(isCollapsibleSettledTool({ id: "29", name: "read", state: "success" })).toBe(true)
    expect(isCollapsibleSettledTool({ id: "30", name: "bash", state: "success", exitCode: 0, outcome: "ok" })).toBe(true)
    expect(isCollapsibleSettledTool({ id: "31", name: "webfetch", state: "success" })).toBe(true)
    expect(isCollapsibleSettledTool({ id: "32", name: "mcp__github__get_issue", state: "success" })).toBe(true)
  })

  propTest(
    "PBT: partitionSettledToolRuns NEVER swallows live, errored, warned, hook-blocked, non-zero exit, file-mutating, interactive, subagent, or silent-at-rest tools into a collapsed settled-run or burst",
    { maxRuns: 250 },
    property(realisticSequenceGen, (calls) => {
      const segments = partitionSettledToolRuns(calls, { minRunSize: 4, minBurstSize: 2, turnId: "pbt-turn" })

      // 1. Order & conservation: zero dropped, duplicated, or reordered calls
      const flattened = flattenSegments(segments)
      expect(flattened).toHaveLength(calls.length)
      for (let i = 0; i < calls.length; i += 1) {
        expect(flattened[i]).toBe(calls[i])
      }

      // 2. Hard safety invariants on every collapsed group
      for (const seg of segments) {
        if (seg.kind === "settled-run") {
          expect(seg.calls.length).toBeGreaterThanOrEqual(4)
          expect(seg.counts.total).toBe(seg.calls.length)
          expect(seg.calls.some((c) => !isReadSearchBurstTool(c.name))).toBe(true)
          expect(seg.groupId).toBe(makeDeterministicGroupId("settled-run", seg.calls[0]!.id, "pbt-turn"))
          for (const member of seg.calls) {
            expect(isHardUnsafeForSettledRun(member)).toBe(false)
            expect(isCollapsibleSettledTool(member)).toBe(true)
          }
        } else if (seg.kind === "read-search-burst") {
          expect(seg.calls.length).toBeGreaterThanOrEqual(2)
          expect(seg.groupId).toBe(makeDeterministicGroupId("burst", seg.calls[0]!.id, "pbt-turn"))
          for (const member of seg.calls) {
            expect(isReadSearchBurstTool(member.name)).toBe(true)
            expect(isHardUnsafeForSettledRun(member)).toBe(false)
            expect(isCollapsibleSettledTool(member)).toBe(true)
          }
        }
      }

      // 3. Every hard-unsafe call MUST remain an uncollapsed "single" segment
      const singleSet = new Set(segments.filter((s) => s.kind === "single").map((s) => s.call))
      for (const call of calls) {
        if (isHardUnsafeForSettledRun(call)) {
          expect(singleSet.has(call)).toBe(true)
        }
      }
    })
  )
})
