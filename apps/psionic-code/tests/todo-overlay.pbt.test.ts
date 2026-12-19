/**
 * Tear Property-Based Tests (`@anomaly/tear/pbt/vitest`) for `#14856`:
 * - Top-right `TodoOverlayModel` clamping, occlusion, and priority windowing invariants
 * - `SplitFooterTodoStripModel` + `computeSplitFooterDesiredHeight` height invariants
 * - `SessionTranscript` `todo_snapshot` round-trip & `clear` tombstone invariants
 * - ACP `sessionUpdate: "plan"` schema conversion invariants
 */
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { describe, expect } from "vitest"
import {
  createSessionTranscript,
  forkSessionTranscript,
  parseSessionFile
} from "../src/chat/transcript.ts"
import { makeTaskId } from "../src/contracts/ids.ts"
import type { TodoItem, TodoItemPriority, TodoItemStatus } from "../src/tools/extraTools.ts"
import { computeSplitFooterDesiredHeight } from "../src/tui/layout.ts"
import {
  TODO_OVERLAY_MAX_WIDTH,
  TODO_OVERLAY_MIN_COLS,
  TODO_OVERLAY_MIN_ROWS,
  TODO_OVERLAY_MIN_WIDTH,
  computeSplitFooterTodoStripModel,
  computeTodoCounts,
  computeTodoOverlayModel,
  parseTodoWriteArgsToAcpPlanEntries,
  selectWindowedTodoItems,
  type TodoOverlayMode
} from "../src/tui/todoOverlay.ts"

const statusGen = gen.constantFrom<TodoItemStatus>(
  "pending",
  "in_progress",
  "completed",
  "cancelled"
)

const priorityGen = gen.constantFrom<TodoItemPriority | undefined>(
  "high",
  "medium",
  "low",
  undefined
)

const modeGen = gen.constantFrom<TodoOverlayMode>("auto", "compact", "hidden")
const boolGen = gen.constantFrom(true, false)

const todoListGen = gen
  .array(
    gen.record({
      content: gen.string({ minLength: 1, maxLength: 60 }),
      status: statusGen,
      priority: priorityGen
    }),
    { minLength: 0, maxLength: 18 }
  )
  .map((raw): ReadonlyArray<TodoItem> =>
    raw.map((entry, idx) => ({
      id: makeTaskId(`t-${idx + 1}`),
      content: entry.content.trim().length > 0 ? entry.content : `Task ${idx + 1}`,
      status: entry.status,
      ...(entry.priority !== undefined ? { priority: entry.priority } : {})
    }))
  )

describe("Issue #14856 — Todo Overlay & Persistence Tear Property Invariants", () => {
  propTest(
    "selectWindowedTodoItems preserves original checklist order, prioritizes in_progress -> pending -> completed, and accounts for 100% of items",
    property(todoListGen, gen.int({ min: 1, max: 12 }), (items, maxVisible) => {
      const res = selectWindowedTodoItems(items, maxVisible)
      expect(res.visibleItems.length).toBe(Math.min(items.length, maxVisible))
      expect(res.visibleItems.length + res.hiddenDoneCount + res.hiddenOpenCount).toBe(items.length)

      const indices = res.visibleItems.map((it) => items.findIndex((cand) => cand.id === it.id))
      for (let i = 1; i < indices.length; i += 1) {
        expect(indices[i]!).toBeGreaterThan(indices[i - 1]!)
      }

      const hasVisibleSettled = res.visibleItems.some(
        (it) => it.status === "completed" || it.status === "cancelled"
      )
      if (hasVisibleSettled) {
        expect(res.hiddenOpenCount).toBe(0)
      }

      const totalInProgress = items.filter((it) => it.status === "in_progress").length
      const visibleInProgress = res.visibleItems.filter((it) => it.status === "in_progress").length
      expect(visibleInProgress).toBe(Math.min(totalInProgress, maxVisible))
    })
  )

  propTest(
    "computeTodoOverlayModel strictly enforces occlusion, minimum viewport bounds, width clamping, and all-completed pill collapse",
    property(
      todoListGen,
      gen.int({ min: 30, max: 220 }),
      gen.int({ min: 8, max: 70 }),
      modeGen,
      boolGen,
      boolGen,
      (items, cols, rows, displayMode, occluded, completedDismissed) => {
        const model = computeTodoOverlayModel({
          items,
          cols,
          rows,
          displayMode,
          occluded,
          completedDismissed
        })
        const counts = computeTodoCounts(items)

        if (
          items.length === 0 ||
          displayMode === "hidden" ||
          occluded ||
          cols < TODO_OVERLAY_MIN_COLS ||
          rows < TODO_OVERLAY_MIN_ROWS ||
          (counts.open === 0 && completedDismissed)
        ) {
          expect(model.visible).toBe(false)
          expect(model.width).toBe(0)
          expect(model.height).toBe(0)
          return
        }

        expect(model.visible).toBe(true)
        expect(model.width).toBeLessThanOrEqual(TODO_OVERLAY_MAX_WIDTH)
        expect(model.height).toBeGreaterThanOrEqual(3)
        expect(model.height).toBeLessThanOrEqual(rows - 2)

        if (counts.open === 0) {
          expect(model.presentation).toBe("completed-pill")
          expect(model.height).toBe(3)
        } else if (displayMode === "compact") {
          expect(model.presentation).toBe("compact-pill")
          expect(model.width).toBeGreaterThanOrEqual(TODO_OVERLAY_MIN_WIDTH)
          expect(model.height).toBe(3)
        } else {
          expect(model.presentation).toBe("expanded")
          expect(model.width).toBeGreaterThanOrEqual(TODO_OVERLAY_MIN_WIDTH)
        }
      }
    )
  )

  propTest(
    "computeSplitFooterTodoStripModel stays height-budgeted (<= 4 rows) and preserves StickyFooterController zero-scrollBox invariant",
    property(
      todoListGen,
      gen.int({ min: 40, max: 180 }),
      gen.int({ min: 12, max: 60 }),
      modeGen,
      boolGen,
      (items, terminalWidth, terminalHeight, displayMode, occluded) => {
        const strip = computeSplitFooterTodoStripModel({
          items,
          terminalWidth,
          terminalHeight,
          displayMode,
          occluded
        })
        if (items.length === 0 || displayMode === "hidden" || occluded) {
          expect(strip.visible).toBe(false)
          expect(strip.rows).toBe(0)
        } else {
          expect(strip.visible).toBe(true)
          expect(strip.rows).toBeGreaterThanOrEqual(1)
          expect(strip.rows).toBeLessThanOrEqual(4)
        }

        const geo = computeSplitFooterDesiredHeight({
          terminalHeight,
          terminalWidth,
          composerLines: 1,
          todoStripRows: strip.rows
        })
        expect(geo.mountScrollBoxInFooter).toBe(false)
        expect(geo.footerHeight).toBeLessThanOrEqual(Math.max(4, terminalHeight - 2))
      }
    )
  )

  propTest(
    "JSONL recordTodoSnapshot + forkSessionTranscript round-trips exact latest TodoStore state including empty clear tombstones",
    property(gen.array(todoListGen, { minLength: 1, maxLength: 4 }), (snapshots) => {
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "psi-todo-pbt-"))
      try {
        const writer = createSessionTranscript({
          cwd: tmpRoot,
          sessionsDir: tmpRoot,
          endpoint: {
            provider: "mock",
            protocol: "openai",
            baseUrl: "http://127.0.0.1:8093/v1",
            model: "local/pq4a"
          }
        })
        expect(writer).toBeDefined()
        writer!.recordUserPrompt(1, "Track checklist")
        for (const snap of snapshots) {
          writer!.recordTodoSnapshot?.(snap)
        }
        writer!.flushSync()

        const parsed = parseSessionFile(writer!.filePath)
        expect(parsed).toBeDefined()
        const expectedLatest = snapshots[snapshots.length - 1]!
        expect(parsed!.todos ?? []).toEqual(expectedLatest)

        const forked = forkSessionTranscript({
          parentSessionId: parsed!.summary.sessionId,
          cwd: tmpRoot,
          sessionsDir: tmpRoot,
          history: parsed!.history,
          endpoint: {
            provider: "mock",
            protocol: "openai",
            baseUrl: "http://127.0.0.1:8093/v1",
            model: "local/pq4a"
          },
          todos: parsed!.todos
        })
        expect(forked).toBeDefined()
        const parsedFork = parseSessionFile(forked!.filePath)
        expect(parsedFork?.todos ?? []).toEqual(expectedLatest)
      } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
      }
    })
  )

  propTest(
    "parseTodoWriteArgsToAcpPlanEntries maps every TodoItem into valid ACP plan entries",
    property(todoListGen, (items) => {
      const raw = JSON.stringify({ todos: items })
      const entries = parseTodoWriteArgsToAcpPlanEntries(raw)
      expect(entries).toBeDefined()
      expect(entries!.length).toBe(items.length)
      entries!.forEach((entry, idx) => {
        const src = items[idx]!
        expect(entry.content).toBe(src.content)
        expect(entry.priority).toBe(src.priority ?? "medium")
        expect(entry.status).toBe(src.status === "cancelled" ? "completed" : src.status)
        expect(entry._meta?.["id"]).toBe(src.id)
      })
    })
  )
})
