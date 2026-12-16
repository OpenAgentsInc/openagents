import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  buildInlineDiffFromPersistedDiff,
  createSessionTranscript,
  extractPersistedToolDiffMetadata,
  openExistingSessionTranscript,
  parseSessionFile,
  resolveSessionsDir,
  type ChatEndpoint,
  type PersistedToolDiffMetadata
} from "../src/index.ts"

const localEndpoint: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

describe("Wave 1C — Transcript diff metadata & compaction boundary replay (R2-03)", () => {
  it("persists compact edit/write diff metadata and restores full inline diffs across /resume", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1c-diff-home-"))
    const tmpCwd = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1c-diff-cwd-"))
    try {
      const writer = createSessionTranscript({
        cwd: tmpCwd,
        endpoint: localEndpoint,
        homeDir: tmpHome
      })
      expect(writer).toBeDefined()

      const oldLines = Array.from({ length: 16 }, (_, i) => `export const n${i + 1} = ${i + 1}`)
      const newLines = [...oldLines]
      newLines[1] = "export const n2 = 22"
      newLines[14] = "export const n15 = 155"

      writer!.recordUserPrompt(1, "Update constants and create helper")
      writer!.recordToolCall({
        turn: 1,
        round: 1,
        id: "call_edit_1",
        name: "edit",
        arguments: JSON.stringify({
          filePath: "src/constants.ts",
          oldString: oldLines.join("\n"),
          newString: newLines.join("\n")
        }),
        summary: "src/constants.ts",
        deduped: false,
        ok: true,
        preview: "Updated src/constants.ts",
        durationMs: 12,
        content: "Edited src/constants.ts"
      })
      writer!.recordToolCall({
        turn: 1,
        round: 1,
        id: "call_write_1",
        name: "write",
        arguments: JSON.stringify({
          filePath: "src/helper.ts",
          content: "export function add(a: number, b: number) {\n  return a + b\n}"
        }),
        summary: "src/helper.ts",
        deduped: false,
        ok: true,
        preview: "Wrote 3 lines",
        durationMs: 8,
        content: "Wrote src/helper.ts"
      })
      writer!.recordToolCall({
        turn: 1,
        round: 1,
        id: "call_read_1",
        name: "read",
        arguments: JSON.stringify({ filePath: "README.md" }),
        summary: "README.md",
        deduped: false,
        ok: true,
        preview: "# Docs",
        durationMs: 4,
        content: "# Docs"
      })
      writer!.recordAssistantTurn({
        turn: 1,
        text: "Updated constants and wrote helper.",
        reasoning: "Applied edits.",
        rounds: 1,
        forcedSynthesis: false
      })

      // Verify raw JSONL contains compact diff metadata for edit & write, not read
      const rawRecords = fs
        .readFileSync(writer!.filePath, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>)
      const editRecord = rawRecords.find((r) => r["id"] === "call_edit_1")
      const writeRecord = rawRecords.find((r) => r["id"] === "call_write_1")
      const readRecord = rawRecords.find((r) => r["id"] === "call_read_1")
      expect(editRecord?.["diff"]).toBeDefined()
      expect(writeRecord?.["diff"]).toBeDefined()
      expect(readRecord?.["diff"]).toBeUndefined()

      // Round-trip parseSessionFile restores diff metadata on RestoredToolCall
      const loaded = parseSessionFile(writer!.filePath)
      expect(loaded).toBeDefined()
      const turn1 = loaded!.restoredTurns[0]!
      expect(turn1.tools).toHaveLength(3)

      const restoredEdit = turn1.tools[0]!
      expect(restoredEdit.diff).toBeDefined()
      expect(restoredEdit.diff!.filePath).toBe("src/constants.ts")
      expect(restoredEdit.diff!.toolName).toBe("edit")
      expect(restoredEdit.diff!.addedLines).toBe(2)
      expect(restoredEdit.diff!.removedLines).toBe(2)
      expect(restoredEdit.diff!.summary).toBe("Added 2 lines, removed 2 lines")
      expect(restoredEdit.diff!.hunks).toHaveLength(2)

      // Hydrating persisted diff restores `...` separator & word-level highlights
      const replayed = buildInlineDiffFromPersistedDiff(restoredEdit.diff!)
      expect(replayed.lines.some((l) => l.isHunkSeparator && l.text === "...")).toBe(true)
      expect(replayed.lines.some((l) => l.wordSegments?.some((s) => s.changed && s.text === "22"))).toBe(
        true
      )

      const restoredWrite = turn1.tools[1]!
      expect(restoredWrite.diff).toMatchObject({
        filePath: "src/helper.ts",
        toolName: "write",
        addedLines: 3,
        removedLines: 0,
        summary: "Added 3 lines"
      })

      const restoredRead = turn1.tools[2]!
      expect(restoredRead.diff).toBeUndefined()
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
      fs.rmSync(tmpCwd, { recursive: true, force: true })
    }
  })

  it("persists explicit diff overrides and bounds oversized edit diffs cleanly", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1c-explicit-home-"))
    const tmpCwd = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1c-explicit-cwd-"))
    try {
      const explicitDiff: PersistedToolDiffMetadata = {
        filePath: "src/custom.ts",
        toolName: "edit",
        addedLines: 1,
        removedLines: 1,
        summary: "Added 1 line, removed 1 line",
        startLine: 42,
        hunks: [
          {
            oldStart: 42,
            oldCount: 1,
            newStart: 42,
            newCount: 1,
            header: "@@ -42,1 +42,1 @@",
            lines: [
              { kind: "del", content: "const x = 1", oldLineNumber: 42 },
              { kind: "add", content: "const x = 2", newLineNumber: 42 }
            ]
          }
        ]
      }

      const writer = createSessionTranscript({
        cwd: tmpCwd,
        endpoint: localEndpoint,
        homeDir: tmpHome
      })
      writer!.recordUserPrompt(1, "Apply explicit diff")
      writer!.recordToolCall({
        turn: 1,
        round: 1,
        id: "call_explicit",
        name: "edit",
        arguments: "{}",
        summary: "src/custom.ts",
        deduped: false,
        ok: true,
        preview: "ok",
        durationMs: 3,
        diff: explicitDiff
      })
      writer!.recordAssistantTurn({
        turn: 1,
        text: "Done.",
        reasoning: "",
        rounds: 1,
        forcedSynthesis: false
      })

      const loaded = parseSessionFile(writer!.filePath)
      expect(loaded!.restoredTurns[0]?.tools[0]?.diff).toEqual(explicitDiff)

      // Oversized file write is bounded compactly with `truncated: true`
      const hugeContent = Array.from({ length: 300 }, (_, i) => `export const row_${i} = "${"x".repeat(60)}"`).join("\n")
      const bounded = extractPersistedToolDiffMetadata(
        "write",
        JSON.stringify({ filePath: "src/huge.ts", content: hugeContent })
      )
      expect(bounded).toBeDefined()
      expect(bounded!.addedLines).toBe(300)
      expect(bounded!.truncated).toBe(true)
      const persistedLineCount = bounded!.hunks.reduce((sum, h) => sum + h.lines.length, 0)
      expect(persistedLineCount).toBeLessThanOrEqual(60)
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
      fs.rmSync(tmpCwd, { recursive: true, force: true })
    }
  })

  it("persists and restores compaction boundary markers across turns, /resume continuation, and /rewind", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1c-compact-home-"))
    const tmpCwd = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1c-compact-cwd-"))
    try {
      const writer = createSessionTranscript({
        cwd: tmpCwd,
        endpoint: localEndpoint,
        homeDir: tmpHome
      })
      expect(writer).toBeDefined()

      // Turn 1
      writer!.recordUserPrompt(1, "Investigate parser")
      writer!.recordAssistantTurn({
        turn: 1,
        text: "Checked parser.",
        reasoning: "",
        rounds: 1,
        forcedSynthesis: false
      })

      // Auto-compaction right after turn 1 (afterTurn auto-inferred as 1!)
      writer!.recordCompaction!({
        beforeMessages: 24,
        afterMessages: 4,
        beforeTokens: 32_000,
        afterTokens: 4_800,
        summary: "Compacted turn 1 investigation state.",
        trigger: "auto"
      })

      // Turn 2
      writer!.recordUserPrompt(2, "Implement fix")
      writer!.recordAssistantTurn({
        turn: 2,
        text: "Fix implemented.",
        reasoning: "",
        rounds: 1,
        forcedSynthesis: false
      })

      // Continue via openExistingSessionTranscript and record a manual compaction after turn 2
      const resumedWriter = openExistingSessionTranscript(writer!.filePath, writer!.sessionId)
      resumedWriter.recordCompaction!({
        beforeMessages: 10,
        afterMessages: 3,
        beforeTokens: 14_000,
        afterTokens: 2_500,
        summary: "Manual compact after turn 2.",
        trigger: "manual"
      })
      resumedWriter.recordUserPrompt(3, "Run tests")
      resumedWriter.recordAssistantTurn({
        turn: 3,
        text: "All tests pass.",
        reasoning: "",
        rounds: 1,
        forcedSynthesis: false
      })

      const loaded = parseSessionFile(writer!.filePath)
      expect(loaded).toBeDefined()
      expect(loaded!.restoredTurns).toHaveLength(3)
      expect(loaded!.compactionBoundaries).toHaveLength(2)

      // Turn 1 has the auto compaction marker after it
      expect(loaded!.restoredTurns[0]?.compactionAfter).toHaveLength(1)
      expect(loaded!.restoredTurns[0]?.compactionAfter?.[0]).toMatchObject({
        afterTurn: 1,
        beforeMessages: 24,
        afterMessages: 4,
        beforeTokens: 32_000,
        afterTokens: 4_800,
        summary: "Compacted turn 1 investigation state.",
        trigger: "auto"
      })

      // Turn 2 has the manual compaction marker after it (inferred across openExistingSessionTranscript!)
      expect(loaded!.restoredTurns[1]?.compactionAfter).toHaveLength(1)
      expect(loaded!.restoredTurns[1]?.compactionAfter?.[0]).toMatchObject({
        afterTurn: 2,
        beforeTokens: 14_000,
        afterTokens: 2_500,
        trigger: "manual"
      })
      expect(loaded!.restoredTurns[2]?.compactionAfter).toBeUndefined()

      // Conversation rewind back to turn 1 prunes compaction boundaries after turn 1, keeping turn 1's!
      resumedWriter.recordRewind!({
        targetTurn: 1,
        targetUuid: null,
        mode: "both",
        rewoundTurns: 2,
        restoredFiles: 1,
        removedFiles: 0
      })

      const afterRewind = parseSessionFile(writer!.filePath)
      expect(afterRewind!.restoredTurns).toHaveLength(1)
      expect(afterRewind!.compactionBoundaries).toHaveLength(1)
      expect(afterRewind!.compactionBoundaries?.[0]?.afterTurn).toBe(1)
      expect(afterRewind!.restoredTurns[0]?.compactionAfter).toHaveLength(1)
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
      fs.rmSync(tmpCwd, { recursive: true, force: true })
    }
  })

  it("maintains full backward compatibility with legacy JSONL files lacking diff, afterTurn, and trigger fields", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1c-legacy-home-"))
    const tmpCwd = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1c-legacy-cwd-"))
    try {
      const sessionsDir = resolveSessionsDir(tmpHome)
      fs.mkdirSync(sessionsDir, { recursive: true, mode: 0o700 })
      const legacyPath = path.join(sessionsDir, "2026-11-15_12-00-00-legacyw1c.jsonl")

      const lines = [
        JSON.stringify({
          type: "session_start",
          ts: "2026-11-15T12:00:00.000Z",
          sessionId: "2026-11-15_12-00-00-legacyw1c",
          cwd: tmpCwd,
          provider: "psionic-pq4a",
          model: "local/pq4a",
          baseUrl: "http://127.0.0.1:8093/v1"
        }),
        // Pre-turn-1 legacy compaction without afterTurn or trigger
        JSON.stringify({
          type: "compaction",
          ts: "2026-11-15T12:00:01.000Z",
          beforeMessages: 8,
          afterMessages: 2,
          beforeTokens: 9_000,
          afterTokens: 1_200,
          summary: "Seeded compacted state."
        }),
        JSON.stringify({
          type: "user_prompt",
          ts: "2026-11-15T12:00:02.000Z",
          turn: 1,
          prompt: "Edit config and read readme"
        }),
        // Older tool_call WITHOUT `diff` field, WITH `arguments` -> auto-backfills diff!
        JSON.stringify({
          type: "tool_call",
          ts: "2026-11-15T12:00:03.000Z",
          turn: 1,
          round: 1,
          id: "old_edit_call",
          name: "edit",
          arguments: JSON.stringify({
            filePath: "src/app.ts",
            oldString: "const debug = false",
            newString: "const debug = true"
          }),
          summary: "src/app.ts",
          deduped: false,
          ok: true,
          preview: "Edited",
          durationMs: 7
        }),
        // Very old tool_call WITHOUT `diff` AND WITHOUT `arguments` -> gracefully undefined diff
        JSON.stringify({
          type: "tool_call",
          ts: "2026-11-15T12:00:04.000Z",
          turn: 1,
          round: 1,
          id: "very_old_edit_call",
          name: "edit",
          summary: "src/other.ts",
          deduped: false,
          ok: true,
          preview: "Edited",
          durationMs: 5
        }),
        JSON.stringify({
          type: "assistant_turn",
          ts: "2026-11-15T12:00:05.000Z",
          turn: 1,
          text: "Edited app.ts.",
          reasoning: "",
          rounds: 1,
          forcedSynthesis: false
        }),
        // Legacy compaction after turn 1 WITHOUT afterTurn or trigger
        JSON.stringify({
          type: "compaction",
          ts: "2026-11-15T12:00:06.000Z",
          beforeMessages: 12,
          afterMessages: 2,
          beforeTokens: 18_000,
          afterTokens: 2_100,
          summary: "Legacy post-turn-1 compact."
        }),
        JSON.stringify({
          type: "user_prompt",
          ts: "2026-11-15T12:00:07.000Z",
          turn: 2,
          prompt: "Continue"
        }),
        JSON.stringify({
          type: "assistant_turn",
          ts: "2026-11-15T12:00:08.000Z",
          turn: 2,
          text: "Continuing.",
          reasoning: "",
          rounds: 1,
          forcedSynthesis: false
        })
      ]
      fs.writeFileSync(legacyPath, `${lines.join("\n")}\n`, "utf8")

      const loaded = parseSessionFile(legacyPath)
      expect(loaded).toBeDefined()
      expect(loaded!.restoredTurns).toHaveLength(2)

      // Pre-turn-1 compaction attached as compactionBefore on Turn 1
      expect(loaded!.restoredTurns[0]?.compactionBefore).toHaveLength(1)
      expect(loaded!.restoredTurns[0]?.compactionBefore?.[0]).toMatchObject({
        afterTurn: 0,
        summary: "Seeded compacted state."
      })

      // Post-turn-1 legacy compaction inferred afterTurn = 1 and attached as compactionAfter on Turn 1
      expect(loaded!.restoredTurns[0]?.compactionAfter).toHaveLength(1)
      expect(loaded!.restoredTurns[0]?.compactionAfter?.[0]).toMatchObject({
        afterTurn: 1,
        beforeTokens: 18_000,
        afterTokens: 2_100,
        summary: "Legacy post-turn-1 compact."
      })
      expect(loaded!.restoredTurns[0]?.compactionAfter?.[0]?.trigger).toBeUndefined()

      // Backfilled diff from legacy `arguments` works seamlessly
      const backfilledEdit = loaded!.restoredTurns[0]?.tools[0]
      expect(backfilledEdit?.diff).toMatchObject({
        filePath: "src/app.ts",
        toolName: "edit",
        addedLines: 1,
        removedLines: 1,
        summary: "Added 1 line, removed 1 line"
      })

      // Very old tool_call without arguments parses cleanly with undefined diff
      const veryOldEdit = loaded!.restoredTurns[0]?.tools[1]
      expect(veryOldEdit?.id).toBe("very_old_edit_call")
      expect(veryOldEdit?.diff).toBeUndefined()
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
      fs.rmSync(tmpCwd, { recursive: true, force: true })
    }
  })
})
