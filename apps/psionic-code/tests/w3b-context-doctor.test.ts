import { describe, expect, it, vi } from "vitest"
import { calculateContextBreakdown } from "../src/chat/contextBreakdown.ts"
import type { DoctorReport } from "../src/modes/doctorCli.ts"
import {
  buildContextGridRowStyledText,
  createContextModalDescriptor,
  formatContextModalSummary,
  getContextGridRows,
  resolveContextCategoryColor
} from "../src/tui/contextModal.ts"
import {
  createDoctorModalDescriptor,
  cycleDoctorFilter,
  filterDoctorChecks,
  getDoctorStatusColor,
  getDoctorStatusGlyph
} from "../src/tui/doctorModal.ts"
import { createModalStackController, type ModalKeyInput } from "../src/tui/modalPrimitives.ts"
import {
  DARK_DALTONIZED_PSIONIC_THEME,
  DARKLIT_PSIONIC_THEME,
  LIGHT_PSIONIC_THEME
} from "../src/tui/theme.ts"

function k(
  name: string,
  opts: { sequence?: string; ctrl?: boolean; meta?: boolean; shift?: boolean } = {}
): ModalKeyInput {
  return {
    name,
    sequence: opts.sequence ?? (name.length === 1 ? name : ""),
    ctrl: opts.ctrl ?? false,
    meta: opts.meta ?? false,
    shift: opts.shift ?? false
  }
}

function makeDoctorReport(overrides: Partial<DoctorReport> = {}): DoctorReport {
  const checks = overrides.checks ?? [
    {
      id: "psionic-binaries",
      title: "Local Psionic Binaries & Models",
      category: "runtime",
      status: "pass",
      summary: "3/3 binaries, 2 local model pack(s)",
      detail: "Binaries: psionic-qwen4-serve",
      durationMs: 12
    },
    {
      id: "decision-8b",
      title: "Decision-8B Local Daemon",
      category: "runtime",
      status: "warn",
      summary: "Not running at http://127.0.0.1:8094",
      detail: "System One uses deterministic fallback.",
      fix: "Start psionic-decision-serve on 127.0.0.1:8094.",
      durationMs: 45
    },
    {
      id: "ripgrep",
      title: "ripgrep (rg)",
      category: "tools",
      status: "fail",
      summary: "ripgrep (`rg`) not found in PATH",
      detail: "Required for fast grep and glob.",
      fix: "Install ripgrep.",
      durationMs: 8
    },
    {
      id: "mcp",
      title: "MCP Config & Servers",
      category: "extensibility",
      status: "warn",
      summary: "1 connected, 1 disconnected",
      detail: "Disconnected: docs",
      fix: "Run '/mcp connect docs'.",
      durationMs: 5
    },
    {
      id: "git",
      title: "Git",
      category: "tools",
      status: "pass",
      summary: "git version 2.47 · branch main",
      durationMs: 9
    }
  ]

  let pass = 0
  let warn = 0
  let fail = 0
  for (const c of checks) {
    if (c.status === "pass") pass += 1
    else if (c.status === "warn") warn += 1
    else fail += 1
  }

  return {
    ok: fail === 0,
    version: "0.2.0",
    cwd: "/tmp/workspace",
    generatedAt: "2026-12-16T00:00:00.000Z",
    durationMs: 79,
    counts: { pass, warn, fail, total: checks.length },
    checks,
    ...overrides
  }
}

describe("Wave 3B — ContextModal (/context 10x10 colored token-budget grid)", () => {
  it("computes 10x10 grid rows directly from calculateContextBreakdown() and maps colors per theme", () => {
    const { controller } = createContextModalDescriptor({
      input: {
        contextWindowTokens: 100_000,
        model: "local/pq4a",
        systemPrompt: 4_000,
        toolDefinitions: [
          { name: "bash", tokens: 1_500 },
          { name: "read", tokens: 800 }
        ],
        mcpTools: [
          { name: "docs_search", serverName: "docs", tokens: 12_000 }
        ],
        memoryInstructions: [
          { path: "AGENTS.md", scope: "workspace", tokens: 3_000 }
        ],
        skills: [{ name: "verify", tokens: 1_200 }],
        messages: [
          { role: "user", content: "Inspect the token budget breakdown." },
          { role: "assistant", content: "Checking context usage across all buckets now." }
        ],
        reasoningTokens: 2_500
      }
    })

    const state = controller.getState()
    expect(state.report.grid.length).toBe(100)
    expect(state.report.gridCols).toBe(10)
    expect(state.report.warnings.some((w) => w.includes("MCP tool definitions"))).toBe(true)

    const rows = getContextGridRows(state.report)
    expect(rows.length).toBe(10)
    expect(rows.every((row) => row.length === 10)).toBe(true)

    // Styled row builds chunks for all 10 cells + 9 spaces = 19 chunks
    const styledRow = buildContextGridRowStyledText(
      rows[0]!,
      DARKLIT_PSIONIC_THEME,
      "system_prompt"
    )
    expect(styledRow.chunks.length).toBe(19)

    // Semantic color mapping across themes
    expect(resolveContextCategoryColor("accent", DARKLIT_PSIONIC_THEME)).toBe(
      DARKLIT_PSIONIC_THEME.text.accent
    )
    expect(resolveContextCategoryColor("mcp", LIGHT_PSIONIC_THEME)).toBe(
      LIGHT_PSIONIC_THEME.syntax.fn
    )
    expect(resolveContextCategoryColor("warning", DARK_DALTONIZED_PSIONIC_THEME)).toBe(
      DARK_DALTONIZED_PSIONIC_THEME.feedback.warning
    )

    const summary = formatContextModalSummary(state.report)
    expect(summary).toContain("local/pq4a")
    expect(summary).toContain("until autocompact")
  })

  it("supports category navigation, itemized expansion, all-items view, refresh, and /compact or /mcp actions", () => {
    const stack = createModalStackController()
    const refreshedReport = calculateContextBreakdown({
      contextWindowTokens: 64_000,
      model: "local/pq4a",
      systemPrompt: 8_000,
      toolDefinitions: [{ name: "grep", tokens: 2_000 }]
    })
    const closedResults: Array<string> = []

    const { controller, descriptor } = createContextModalDescriptor({
      input: {
        contextWindowTokens: 64_000,
        model: "local/pq4a",
        systemPrompt: 2_000,
        toolDefinitions: [
          { name: "bash", tokens: 1_200 },
          { name: "read", tokens: 900 },
          { name: "edit", tokens: 700 },
          { name: "grep", tokens: 600 }
        ]
      },
      maxVisibleItems: 2,
      onRefresh: () => refreshedReport,
      onClose: (res) => closedResults.push(res.action)
    })

    stack.push(descriptor)
    expect(controller.getSelectedCategory()?.id).toBe("system_prompt")

    // Move down to tool_definitions and expand items
    stack.dispatchKey(k("down"))
    expect(controller.getSelectedCategory()?.id).toBe("tool_definitions")
    stack.dispatchKey(k("return"))
    expect(controller.getState().expandedCategoryId).toBe("tool_definitions")

    // Page down / up through itemized list
    stack.dispatchKey(k("pagedown"))
    expect(controller.getState().itemScrollOffset).toBe(2)
    stack.dispatchKey(k("pageup"))
    expect(controller.getState().itemScrollOffset).toBe(0)

    // Toggle all-items mode
    stack.dispatchKey(k("a", { sequence: "a" }))
    expect(controller.getState().showAllItems).toBe(true)
    expect(controller.getState().expandedCategoryId).toBeUndefined()

    // Refresh updates report
    stack.dispatchKey(k("r", { sequence: "r" }))
    expect(controller.getState().report.usedTokens).toBe(refreshedReport.usedTokens)

    // Pressing `c` closes modal with action "compact"
    const outcome = stack.dispatchKey(k("c", { sequence: "c" }))
    expect(outcome.handled).toBe(true)
    expect(outcome.handled && outcome.close).toBe(true)
    expect(closedResults).toEqual(["compact"])
    expect(stack.isOpen()).toBe(false)
  })

  it("closes with action 'open-mcp' on `m` and 'close' on Escape", () => {
    const { descriptor: d1 } = createContextModalDescriptor({
      input: { contextWindowTokens: 32_000 }
    })
    const stack = createModalStackController()
    stack.push(d1)
    const r1 = stack.dispatchKey(k("m", { sequence: "m" }))
    expect(r1).toMatchObject({ handled: true, close: true, result: { action: "open-mcp" } })

    const { descriptor: d2 } = createContextModalDescriptor({
      input: { contextWindowTokens: 32_000 }
    })
    stack.push(d2)
    const r2 = stack.dispatchKey(k("escape"))
    expect(r2).toMatchObject({ handled: true, close: true, result: { action: "close" } })
  })
})

describe("Wave 3B — DoctorModal (/doctor pass/warn/fail screen)", () => {
  it("filters by all/warn/fail, expands check details, copies report, and scrolls cleanly", () => {
    const report = makeDoctorReport()
    expect(filterDoctorChecks(report.checks, "all").length).toBe(5)
    expect(filterDoctorChecks(report.checks, "warn").length).toBe(2)
    expect(filterDoctorChecks(report.checks, "fail").length).toBe(1)
    expect(cycleDoctorFilter("all")).toBe("warn")
    expect(cycleDoctorFilter("warn")).toBe("fail")
    expect(cycleDoctorFilter("fail")).toBe("all")
    expect(cycleDoctorFilter("all", -1)).toBe("fail")
    expect(getDoctorStatusGlyph("pass")).toBe("✓")
    expect(getDoctorStatusGlyph("warn")).toBe("!")
    expect(getDoctorStatusGlyph("fail")).toBe("✕")
    expect(getDoctorStatusColor("fail", DARKLIT_PSIONIC_THEME)).toBe(
      DARKLIT_PSIONIC_THEME.feedback.error
    )

    let copiedText = ""
    const stack = createModalStackController()
    const { controller, descriptor } = createDoctorModalDescriptor({
      initialReport: report,
      maxVisibleChecks: 3,
      copyText: (text) => {
        copiedText = text
        return true
      }
    })
    stack.push(descriptor)

    // Scroll down past viewport of 3
    stack.dispatchKey(k("down"))
    stack.dispatchKey(k("down"))
    stack.dispatchKey(k("down"))
    expect(controller.getState().selectedIndex).toBe(3)
    expect(controller.getState().scrollOffset).toBe(1)

    // Expand selected check (`mcp`)
    stack.dispatchKey(k("return"))
    expect(controller.isExpanded("mcp")).toBe(true)
    stack.dispatchKey(k("space", { sequence: " " }))
    expect(controller.isExpanded("mcp")).toBe(false)

    // Expand all / collapse all via `e`
    stack.dispatchKey(k("e", { sequence: "e" }))
    expect(controller.getState().expandedIds.length).toBe(5)
    stack.dispatchKey(k("e", { sequence: "e" }))
    expect(controller.getState().expandedIds.length).toBe(0)

    // Filter to warn via `2`, then fail via `f`, then back to all via `1`
    stack.dispatchKey(k("2", { sequence: "2" }))
    expect(controller.getState().filter).toBe("warn")
    expect(controller.getState().visibleChecks.map((c) => c.id)).toEqual(["decision-8b", "mcp"])

    stack.dispatchKey(k("f", { sequence: "f" }))
    expect(controller.getState().filter).toBe("fail")
    expect(controller.getState().visibleChecks.map((c) => c.id)).toEqual(["ripgrep"])

    stack.dispatchKey(k("1", { sequence: "1" }))
    expect(controller.getState().filter).toBe("all")

    // Copy report via `c`
    stack.dispatchKey(k("c", { sequence: "c" }))
    expect(copiedText).toContain("Local Health Diagnostics (/doctor)")
    expect(copiedText).toContain("ripgrep (rg)")
  })

  it("re-runs diagnostics on `r`, deduplicates overlapping runs, and updates counts", async () => {
    const initial = makeDoctorReport()
    const improved = makeDoctorReport({
      checks: initial.checks.map((c) =>
        c.id === "ripgrep"
          ? { ...c, status: "pass", summary: "ripgrep 14.1.0", fix: undefined }
          : c
      )
    })

    let resolveRun: ((r: DoctorReport) => void) | undefined
    const runChecks = vi.fn(
      () =>
        new Promise<DoctorReport>((resolve) => {
          resolveRun = resolve
        })
    )

    const { controller } = createDoctorModalDescriptor({
      initialReport: initial,
      runChecks
    })

    // Trigger twice while in flight -> deduplicated into a single run
    const p1 = controller.rerun()
    const p2 = controller.rerun()
    expect(controller.getState().isRunning).toBe(true)
    expect(runChecks).toHaveBeenCalledTimes(1)

    resolveRun!(improved)
    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1.counts.fail).toBe(0)
    expect(r2.counts.fail).toBe(0)
    expect(controller.getState().isRunning).toBe(false)
    expect(controller.getState().runCount).toBe(1)
    expect(controller.getState().report.ok).toBe(true)

    const closeRes = controller.handleKey(k("escape"))
    expect(closeRes).toMatchObject({
      handled: true,
      close: true,
      result: { action: "close", rerunCount: 1 }
    })
  })
})
