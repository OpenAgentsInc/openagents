import { describe, expect, it } from "vitest"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import {
  createToolBatchState,
  formatBatchElapsed,
  groupToolCallsIntoBatches,
  isCollapsibleExplorationTool,
  isToolBatchExpanded,
  toggleToolBatchExpanded,
  type ToolBatchItem,
  type ToolCallStatus
} from "../src/toolBatching.ts"

const EXPLORATION_TOOLS = ["Read", "Grep", "Glob", "LS", "WebSearch", "ReadUrl"] as const
const NON_EXPLORATION_TOOLS = ["Edit", "Write", "Bash", "Delete", "ApplyPatch", "Preview"] as const
const ALL_STATUSES: ReadonlyArray<ToolCallStatus> = ["ok", "running", "error", "pending", "approval"]

const genToolItem = gen
  .record({
    toolName: gen.constantFrom(...EXPLORATION_TOOLS, ...NON_EXPLORATION_TOOLS),
    status: gen.constantFrom(...ALL_STATUSES),
    durationMs: gen.int({ min: 0, max: 5_000 }),
    hasDiff: gen.bool(),
    hasPreview: gen.bool(),
    needsApproval: gen.bool(),
    mutating: gen.bool()
  })

const genToolSequence = gen
  .array(genToolItem, { minLength: 0, maxLength: 24 })
  .map((rows): ReadonlyArray<ToolBatchItem> =>
    rows.map((raw, idx) => ({
      id: `t_${idx}`,
      toolName: raw.toolName,
      status: raw.status,
      durationMs: raw.durationMs,
      ...(raw.hasDiff ? { fileDiff: { file: "a.ts", additions: 1, deletions: 0 } } : {}),
      ...(raw.hasPreview ? { hasPreview: true } : {}),
      ...(raw.needsApproval ? { needsApproval: true } : {}),
      ...(raw.mutating ? { mutating: true } : {})
    }))
  )

describe("toolBatching Tear PBT invariants (#15061)", () => {
  propTest(
    "preserves exact order, identity, and count with zero drops or duplicates",
    property(genToolSequence, (items) => {
      const entries = groupToolCallsIntoBatches(items)
      const flattened = entries.flatMap((entry) =>
        entry.kind === "batch" ? entry.items : [entry.item]
      )
      expect(flattened.map((i) => i.id)).toEqual(items.map((i) => i.id))
    })
  )

  propTest(
    "batches contain >= 2 consecutive collapsible exploration calls only",
    property(genToolSequence, (items) => {
      const entries = groupToolCallsIntoBatches(items)
      for (const entry of entries) {
        if (entry.kind === "batch") {
          expect(entry.items.length).toBeGreaterThanOrEqual(2)
          expect(entry.count).toBe(entry.items.length)
          for (const item of entry.items) {
            expect(isCollapsibleExplorationTool(item)).toBe(true)
            expect(item.fileDiff).toBeUndefined()
            expect(item.hasPreview).not.toBe(true)
            expect(item.needsApproval).not.toBe(true)
            expect(item.mutating).not.toBe(true)
            expect(["ok", "running"]).toContain(item.status)
          }
          const expectedElapsed = entry.items.reduce((s, i) => s + (i.durationMs ?? 0), 0)
          expect(entry.elapsedMs).toBe(expectedElapsed)
          const expectedStatus = entry.items.some((i) => i.status === "running") ? "running" : "ok"
          expect(entry.status).toBe(expectedStatus)
        }
      }
    })
  )

  propTest(
    "never leaves two adjacent collapsible single entries unmerged",
    property(genToolSequence, (items) => {
      const entries = groupToolCallsIntoBatches(items)
      for (let i = 0; i < entries.length - 1; i += 1) {
        const curr = entries[i]!
        const next = entries[i + 1]!
        const currCollapsible = curr.kind === "single" && isCollapsibleExplorationTool(curr.item)
        const nextCollapsible = next.kind === "single" && isCollapsibleExplorationTool(next.item)
        expect(currCollapsible && nextCollapsible).toBe(false)
      }
    })
  )

  it("formats elapsed times and toggles batch expand state cleanly", () => {
    expect(formatBatchElapsed(0)).toBe("0ms")
    expect(formatBatchElapsed(420)).toBe("420ms")
    expect(formatBatchElapsed(1240)).toBe("1.2s")
    expect(formatBatchElapsed(65_000)).toBe("1m 5s")

    let state = createToolBatchState()
    expect(isToolBatchExpanded(state, "batch:t_0")).toBe(false)
    state = toggleToolBatchExpanded(state, "batch:t_0")
    expect(isToolBatchExpanded(state, "batch:t_0")).toBe(true)
    expect(isToolBatchExpanded(state, "batch:t_9")).toBe(false)
    state = toggleToolBatchExpanded(state, "batch:t_0")
    expect(isToolBatchExpanded(state, "batch:t_0")).toBe(false)
  })

  it("builds readable Darklit summary labels for homogeneous and mixed runs", () => {
    const entries = groupToolCallsIntoBatches([
      { id: "r1", toolName: "Read", status: "ok", durationMs: 400 },
      { id: "r2", toolName: "Read", status: "ok", durationMs: 800 },
      { id: "e1", toolName: "Edit", status: "ok", durationMs: 200 },
      { id: "g1", toolName: "Grep", status: "ok", durationMs: 100 },
      { id: "l1", toolName: "LS", status: "running", durationMs: 50 }
    ])
    expect(entries).toHaveLength(3)
    expect(entries[0]).toMatchObject({
      kind: "batch",
      count: 2,
      elapsedMs: 1200,
      status: "ok",
      summaryPrimary: "2 reads",
      summaryMuted: "1.2s"
    })
    expect(entries[1]).toMatchObject({ kind: "single" })
    expect(entries[2]).toMatchObject({
      kind: "batch",
      count: 2,
      status: "running",
      summaryPrimary: "2 calls",
      summaryMuted: "Running"
    })
  })

  it("never collapses edits, errors, previews, approvals, or mutating commands", () => {
    const nonCollapsible: ReadonlyArray<ToolBatchItem> = [
      { id: "a", toolName: "Read", status: "error" },
      { id: "b", toolName: "Read", status: "ok", fileDiff: { file: "x.ts" } },
      { id: "c", toolName: "Read", status: "ok", hasPreview: true },
      { id: "d", toolName: "Read", status: "ok", needsApproval: true },
      { id: "e", toolName: "Read", status: "ok", mutating: true },
      { id: "f", toolName: "Edit", status: "ok" },
      { id: "g", toolName: "Bash", status: "ok" }
    ]
    const entries = groupToolCallsIntoBatches(nonCollapsible)
    expect(entries.every((entry) => entry.kind === "single")).toBe(true)
  })
})
