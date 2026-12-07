import { describe, expect, it } from "vitest"
import {
  buildTrimmedShellSnapshot,
  makeShellChangeLog,
  mergeShellTreeState,
  planShellCatchup,
  RR_SHELL_MAX_CHANGES,
  RR_SHELL_TRIMMED_SETTLED_MAX,
  shouldEmitSubagentShellEvent,
  type ShellSnapshotRow
} from "../src/shell-change-log.ts"
import {
  compactThreadSnapshotBodies,
  countInlineBase64MediaBytes,
  hydrateSnapshotItemOnDemand,
  stripStoredToolOutputMedia
} from "../src/snapshot-compaction.ts"
import {
  decodeTimelineGapCursor,
  emptyDetachedTimeline,
  makeTimelineGapItem,
  mergeDetachedTimelinePage,
  planGapLoadWindow
} from "../src/timeline-gaps.ts"
import type { ChatMessage, SessionSnapshot } from "../src/wire.ts"

const SAMPLE_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==".repeat(
    4
  )
const SAMPLE_PDF_B64 = "JVBERi0xLjQKJeLjz9MKMyAwIG9iago8PC9UeXBlL1BhZ2U+PgplbmRvYmoK".repeat(4)

describe("Wave T3-N3 shared wire primitives (#14418)", () => {
  describe("ShellChangeLog & subagent tree-state churn isolation (#48467)", () => {
    it("enforces tree-state priority lattice and suppresses internal subagent token/stdout churn", () => {
      expect(mergeShellTreeState("done", "idle")).toBe("idle")
      expect(mergeShellTreeState("idle", "working")).toBe("working")
      expect(mergeShellTreeState("working", "failed")).toBe("failed")
      expect(mergeShellTreeState("failed", "needs_input")).toBe("needs_input")

      expect(
        shouldEmitSubagentShellEvent({
          isSubagentTranscriptDelta: false,
          prevTreeState: "working",
          nextTreeState: "working"
        })
      ).toBe(true)
      expect(
        shouldEmitSubagentShellEvent({
          isSubagentTranscriptDelta: true,
          prevTreeState: "working",
          nextTreeState: "working"
        })
      ).toBe(false)
      expect(
        shouldEmitSubagentShellEvent({
          isSubagentTranscriptDelta: true,
          prevTreeState: "working",
          nextTreeState: "needs_input"
        })
      ).toBe(true)

      const log = makeShellChangeLog()
      log.record([
        {
          threadId: "thr-parent",
          sequence: 1,
          treeState: "working",
          acknowledgesCommand: true,
          isSubagentCreated: true
        }
      ])

      // Stream 200 subagent token/stdout deltas without treeState transitions -> 0 dirty ring churn!
      const churn = Array.from({ length: 200 }, (_, i) => ({
        threadId: "thr-sub-1",
        sequence: 2 + i,
        prevTreeState: "working" as const,
        treeState: "working" as const,
        isSubagentTranscriptDelta: true
      }))
      log.record(churn)

      expect(log.stats().suppressedSubagentDeltas).toBe(200)
      expect(log.stats().headSequence).toBe(201)
      expect(log.stats().coveredAfterSequence).toBe(0)

      // Client at cursor 1 missed 200 internal subagent deltas -> incremental catch-up has 0 dirty rows!
      const after1 = log.changesAfter(1)
      expect(after1).toEqual({
        throughSequence: 201,
        changes: []
      })

      // Subagent transitions working -> needs_input at seq 202 -> emitted!
      log.record([
        {
          threadId: "thr-parent",
          sequence: 202,
          prevTreeState: "working",
          treeState: "needs_input",
          isSubagentTranscriptDelta: true
        }
      ])

      const afterTransition = log.changesAfter(1)
      expect(afterTransition?.throughSequence).toBe(202)
      expect(afterTransition?.changes).toHaveLength(1)
      const row = afterTransition?.changes[0]
      expect(row?.aggregateKind).toBe("thread")
      if (row?.aggregateKind === "thread") {
        expect(row.threadId).toBe("thr-parent")
        expect(row.treeState).toBe("needs_input")
        // Preserves prior acknowledgedSequence & subagentCreatedSequence across deduped updates!
        expect(row.acknowledgedSequence).toBe(1)
        expect(row.subagentCreatedSequence).toBe(1)
        expect(row.subagentSequence).toBe(202)
      }
    })

    it("tracks 50-aggregate LRU bounds, sequence gaps, and deterministic trimmed-snapshot fallback", () => {
      expect(RR_SHELL_MAX_CHANGES).toBe(50)
      expect(RR_SHELL_TRIMMED_SETTLED_MAX).toBe(25)
      expect(
        planShellCatchup({
          cursorSeq: 0,
          coveredAfterSeq: 0,
          headSeq: 50,
          changedCount: 50
        })
      ).toBe("incremental")
      expect(
        planShellCatchup({
          cursorSeq: 0,
          coveredAfterSeq: 0,
          headSeq: 51,
          changedCount: 51
        })
      ).toBe("snapshot")
      expect(
        planShellCatchup({
          cursorSeq: -1,
          coveredAfterSeq: -5,
          headSeq: 10,
          changedCount: 1
        })
      ).toBe("snapshot")

      const log = makeShellChangeLog(50)
      // Record 50 distinct threads at sequences 1..50
      log.record(
        Array.from({ length: 50 }, (_, i) => ({
          threadId: `thr-${i + 1}`,
          sequence: i + 1,
          treeState: "idle" as const
        }))
      )
      expect(log.changesAfter(0)?.changes).toHaveLength(50)

      // 51st distinct thread evicts thr-1 (seq 1), moving coveredAfterSequence to 1
      log.record([{ threadId: "thr-51", sequence: 51, treeState: "working" }])
      expect(log.changesAfter(0)).toBeUndefined()
      expect(log.changesAfter(1)?.changes).toHaveLength(50)

      // Sequence gap (51 -> 60) advances coveredAfterSequence to 59
      log.record([{ aggregateKind: "project", aggregateId: "proj-1", type: "project.updated", sequence: 60 }])
      expect(log.changesAfter(58)).toBeUndefined()
      expect(log.changesAfter(59)?.changes).toHaveLength(1)

      // Deterministic trimmed snapshot keeps ALL open/attention rows + 25 newest settled rows
      const allRows: Array<ShellSnapshotRow> = [
        { threadId: "open-needs-input", title: "Approval", updatedAtMs: 500, treeState: "needs_input" },
        { threadId: "open-working", title: "Running", updatedAtMs: 400, treeState: "working" },
        { threadId: "open-unread", title: "Unread done", updatedAtMs: 300, treeState: "done", unread: true, settledAtMs: 300 },
        { threadId: "open-pinned", title: "Pinned", updatedAtMs: 200, treeState: "done", pinned: true, settledAtMs: 200 },
        { threadId: "archived-1", title: "Archived", updatedAtMs: 999999, treeState: "working", archived: true },
        ...Array.from({ length: 40 }, (_, i) => ({
          threadId: `settled-${String(i + 1).padStart(2, "0")}`,
          title: `Settled ${i + 1}`,
          updatedAtMs: 1_000 + i * 10,
          treeState: "done" as const,
          settledAtMs: 1_000 + i * 10
        }))
      ]

      const trimmed = buildTrimmedShellSnapshot(allRows, { throughSequence: 60 })
      expect(trimmed.openRowCount).toBe(4)
      expect(trimmed.settledRowCount).toBe(25)
      expect(trimmed.olderSettledOmittedCount).toBe(15)
      expect(trimmed.rows).toHaveLength(29)
      expect(trimmed.rows.some((r) => r.threadId === "archived-1")).toBe(false)
      expect(trimmed.rows.some((r) => r.threadId === "settled-40")).toBe(true)
      expect(trimmed.rows.some((r) => r.threadId === "settled-15")).toBe(false)

      const fallback = log.syncFromCursor(5, allRows)
      expect(fallback.mode).toBe("snapshot")
      if (fallback.mode === "snapshot") {
        expect(fallback.snapshot.rows).toHaveLength(29)
      }
    })
  })

  describe("stripStoredToolOutputMedia & compactThreadSnapshotBodies (#49136, #48506, #48522)", () => {
    it("strips inline data-URI and raw base64 image/PDF bytes when viewedImagePath, filePath, or file_* exists", () => {
      const withViewedImage = {
        id: "tool-img-1",
        type: "dynamic_tool",
        viewedImagePath: "/workspace/artifacts/shot-01.png",
        output: {
          content: [
            {
              type: "image",
              mimeType: "image/png",
              data: SAMPLE_PNG_B64
            },
            {
              type: "text",
              text: `Captured screenshot data:image/png;base64,${SAMPLE_PNG_B64}`
            }
          ]
        }
      }
      const strippedImg = stripStoredToolOutputMedia(withViewedImage)
      expect(countInlineBase64MediaBytes(strippedImg)).toBe(0)
      expect(JSON.stringify(strippedImg)).not.toContain("iVBORw0KGgo")
      expect(strippedImg.viewedImagePath).toBe("/workspace/artifacts/shot-01.png")

      const withFileIdPdf = {
        kind: "tool_result" as const,
        toolName: "read_pdf",
        toolArgs: JSON.stringify({ fileId: "file_9876543210abcdef" }),
        text: JSON.stringify({
          mimeType: "application/pdf",
          fileId: "file_9876543210abcdef",
          base64: SAMPLE_PDF_B64
        })
      }
      const strippedPdf = stripStoredToolOutputMedia(withFileIdPdf)
      expect(countInlineBase64MediaBytes(strippedPdf)).toBe(0)
      expect(strippedPdf.text).not.toContain("JVBERi0")

      // Without any file reference, returns exact same reference untouched
      const unreferenced = {
        id: "tool-inline-only",
        output: {
          type: "image",
          mimeType: "image/png",
          data: SAMPLE_PNG_B64
        }
      }
      expect(stripStoredToolOutputMedia(unreferenced)).toBe(unreferenced)
    })

    it("preview-compacts settled turns older than keepRecentTurns=3 behind WorkedForAnchor and hydrates items on demand", () => {
      const messages: Array<ChatMessage> = []
      for (let t = 1; t <= 6; t += 1) {
        messages.push({
          id: `msg-u-${t}`,
          role: "user",
          turn: t,
          thinking: "",
          text: `User prompt for turn ${t}`,
          tools: [],
          ending: null,
          streaming: false
        })
        messages.push({
          id: `msg-a-${t}`,
          role: "assistant",
          turn: t,
          thinking: `Detailed multi-step chain of thought for turn ${t}. `.repeat(15),
          text: `Final concise answer for turn ${t}.`,
          durationMs: 14_200,
          tools: [
            {
              id: `tool-${t}-1`,
              kind: "command",
              command: `Edit src/module-${t}.ts`,
              path: `src/module-${t}.ts`,
              found: true,
              exit: 0,
              timedOut: false,
              output: `diff --git a/src/module-${t}.ts b/src/module-${t}.ts\n--- a/src/module-${t}.ts\n+++ b/src/module-${t}.ts\n@@ -1,3 +1,4 @@\n+export const v${t} = ${t}\n` + "stdout line\n".repeat(120)
            },
            {
              id: `tool-${t}-2`,
              kind: "view",
              command: "",
              path: `/tmp/preview-${t}.png`,
              found: true,
              exit: null,
              timedOut: false,
              output: `data:image/png;base64,${SAMPLE_PNG_B64}`
            }
          ],
          activity: [
            {
              id: `act-thought-${t}`,
              kind: "thought",
              text: `Internal reasoning burst ${t}. `.repeat(20),
              durationMs: 4_000
            },
            {
              id: `act-sub-${t}`,
              kind: "subagent",
              subagentId: `sub-${t}`,
              description: "Audit module",
              toolCount: 8,
              output: `Subagent full transcript dump ${t}: ` + "step output ".repeat(150),
              durationMs: 10_200
            }
          ],
          ending: "finished",
          streaming: false
        })
      }

      const fullSnapshot: SessionSnapshot = {
        sessionId: "sess-compact-test",
        seq: 60,
        status: "ready",
        activeTurn: 6,
        title: "Compaction test",
        cwd: "/workspace",
        model: "qwen4",
        messages,
        pendingPermit: null,
        todos: [],
        stats: null,
        lastError: null,
        workerPid: null
      }

      const compacted = compactThreadSnapshotBodies(fullSnapshot, { keepRecentTurns: 3 })
      expect(compacted.compaction.totalTurns).toBe(6)
      expect(compacted.compaction.compactedTurnCount).toBe(3)
      expect(compacted.workedForAnchors).toHaveLength(3)
      expect(countInlineBase64MediaBytes(compacted)).toBe(0)

      // Turn 1 is compacted behind WorkedForAnchor
      const turn1Assistant = compacted.messages.find((m) => m.id === "msg-a-1")!
      expect(turn1Assistant.thinking).toBe("")
      expect(turn1Assistant.text).toBe("Final concise answer for turn 1.")
      expect(turn1Assistant.tools[0]?.output).toBe("")
      expect(turn1Assistant.workedFor?.label).toBe("Worked for 14s")
      expect(turn1Assistant.workedFor?.editedFiles).toContain("src/module-1.ts")
      expect(turn1Assistant.workedFor?.reasoningPreview.length).toBeGreaterThan(10)
      expect(turn1Assistant.workedFor?.omittedBodyIds).toEqual([
        "msg-a-1:thinking",
        "tool-1-1",
        "tool-1-2",
        "act-thought-1",
        "act-sub-1"
      ])

      // Turn 6 (recent tail) keeps its full command diff + thinking, with base64 media still stripped!
      const turn6Assistant = compacted.messages.find((m) => m.id === "msg-a-6")!
      expect(turn6Assistant.workedFor).toBeUndefined()
      expect(turn6Assistant.thinking).toContain("Detailed multi-step chain of thought for turn 6")
      expect(turn6Assistant.tools[0]?.output).toContain("diff --git a/src/module-6.ts")
      expect(turn6Assistant.tools[1]?.output).not.toContain("iVBORw0KGgo")

      // Hydrate single tool item `tool-1-1` on demand without re-inflating turns 2 or 3!
      const hydratedTool1 = hydrateSnapshotItemOnDemand(compacted, fullSnapshot, {
        itemId: "tool-1-1"
      })
      const hydratedMsg1 = hydratedTool1.messages.find((m) => m.id === "msg-a-1")!
      expect(hydratedMsg1.tools[0]?.output).toContain("diff --git a/src/module-1.ts")
      expect(hydratedMsg1.thinking).toBe("")
      expect(hydratedMsg1.workedFor?.omittedBodyIds).not.toContain("tool-1-1")
      expect(hydratedTool1.messages.find((m) => m.id === "msg-a-2")?.tools[0]?.output).toBe("")

      // Hydrate entire turn 2 on demand
      const hydratedTurn2 = hydrateSnapshotItemOnDemand(hydratedTool1, fullSnapshot, { turn: 2 })
      const msg2 = hydratedTurn2.messages.find((m) => m.id === "msg-a-2")!
      expect(msg2.workedFor).toBeUndefined()
      expect(msg2.thinking).toContain("Detailed multi-step chain of thought for turn 2")
      expect(countInlineBase64MediaBytes(hydratedTurn2)).toBe(0)
    })
  })

  describe("Ordinal gap-aware detached timeline merge (#48561, #49827)", () => {
    it("opens around unreadCursorOrdinal without loading [0..aroundOrdinal), inserts timeline_gap markers, and merges earlier pages without duplicates", () => {
      const initialSlice = Array.from({ length: 6 }, (_, i) => ({
        id: `turn-${80 + i}`,
        ordinal: 80 + i,
        payload: { text: `Turn ${80 + i}` }
      }))

      // Jump directly to unreadCursorOrdinal=82 in a 120-turn thread (ordinals 0..119)
      const r1 = mergeDetachedTimelinePage(emptyDetachedTimeline({ threadId: "thr-1" }), initialSlice, {
        unreadCursorOrdinal: 82,
        headOrdinal: 119
      })
      expect(r1.ok).toBe(true)
      if (!r1.ok) return

      // Expect leading gap [0..79] (omittedCount=80) and trailing gap [86..119] (omittedCount=34)
      expect(r1.state.gaps).toHaveLength(2)
      expect(r1.state.gaps[0]).toMatchObject({
        kind: "timeline_gap",
        startOrdinal: 0,
        endOrdinal: 79,
        omittedCount: 80
      })
      expect(r1.state.gaps[1]).toMatchObject({
        kind: "timeline_gap",
        startOrdinal: 86,
        endOrdinal: 119,
        omittedCount: 34
      })
      expect(decodeTimelineGapCursor(r1.state.gaps[0]!.cursor)).toEqual({
        startOrdinal: 0,
        endOrdinal: 79
      })

      // Plan a 25-turn backward page from leading gap [0..79] -> [55..79]
      const win = planGapLoadWindow(r1.state.gaps[0]!, 25)
      expect(win).toEqual({ fromOrdinal: 55, toOrdinal: 79, count: 25 })

      // Merge [55..82] (intentionally overlapping 80..82 to verify zero duplicate items!)
      const earlierPage = Array.from({ length: 28 }, (_, i) => ({
        id: `turn-${55 + i}`,
        ordinal: 55 + i,
        payload: { text: `Fetched ${55 + i}` }
      }))
      const r2 = mergeDetachedTimelinePage(r1.state, earlierPage)
      expect(r2.ok).toBe(true)
      if (!r2.ok) return

      expect(r2.state.items).toHaveLength(31) // 55..85 inclusive, zero duplicates!
      expect(r2.state.gaps[0]).toMatchObject({
        kind: "timeline_gap",
        startOrdinal: 0,
        endOrdinal: 54,
        omittedCount: 55
      })
      // Existing live item turn-80 was preserved rather than overwritten by stale history page
      expect(r2.state.items.find((x) => x.ordinal === 80)?.payload).toEqual({ text: "Turn 80" })
    })

    it("refuses to detach across an unanchored fork boundary while allowing anchored forks", () => {
      const page = [
        { id: "turn-40", ordinal: 40 },
        { id: "turn-41", ordinal: 41 }
      ]

      const refused = mergeDetachedTimelinePage(null, page, {
        threadId: "thr-fork-child",
        aroundOrdinal: 40,
        forkBoundary: {
          forkedFromConversationId: "thr-parent",
          forkAnchorOrdinal: null
        }
      })
      expect(refused.ok).toBe(false)
      if (!refused.ok) {
        expect(refused.reason).toBe("unanchored_fork_boundary")
      }

      const foreignRefused = mergeDetachedTimelinePage(
        null,
        [{ id: "turn-40", ordinal: 40, sourceThreadId: "thr-unexpected-foreign" }],
        {
          threadId: "thr-local",
          aroundOrdinal: 40
        }
      )
      expect(foreignRefused.ok).toBe(false)

      const anchoredAllowed = mergeDetachedTimelinePage(null, page, {
        threadId: "thr-fork-child",
        aroundOrdinal: 40,
        forkBoundary: {
          forkedFromConversationId: "thr-parent",
          forkAnchorOrdinal: 20
        }
      })
      expect(anchoredAllowed.ok).toBe(true)
      expect(makeTimelineGapItem(0, 39).omittedCount).toBe(40)
    })
  })
})
