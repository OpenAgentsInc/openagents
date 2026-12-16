import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { FileStateCache, computeFileContentHash } from "@openagentsinc/agent/tools/fileStateCache.ts"
import { repairToolPairInvariants } from "../src/chat/compaction.ts"
import {
  DEFAULT_MICROCOMPACT_IDLE_TTL_MS,
  MICROCOMPACT_OPEN_TAG,
  MicroCompactState,
  buildCacheEditingMicroCompactPlan,
  decideMicroCompactMode,
  isMicroCompactedMessage,
  microCompactMessages
} from "../src/chat/microCompact.ts"
import {
  TurnAttachmentTracker,
  collectTurnStartAttachments,
  createTurnAttachmentState,
  detectExternallyModifiedFiles,
  formatTurnAttachmentsBlock
} from "../src/chat/attachments.ts"
import type { ChatMessage } from "../src/chat/provider.ts"

const tempDirs: Array<string> = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1a-att-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

function buildToolRound(
  index: number,
  toolName: string,
  args: Record<string, unknown>,
  output: string
): ReadonlyArray<ChatMessage> {
  const id = `call_${index}`
  return [
    {
      role: "assistant",
      content: `Calling ${toolName} #${index}`,
      toolCalls: [{ id, name: toolName, arguments: JSON.stringify(args) }]
    },
    {
      role: "tool",
      toolCallId: id,
      toolName,
      content: output
    }
  ]
}

describe("Wave 1A — Prefix-Preserving Microcompact (R2-20 / S6-38)", () => {
  it("ages out old verbose tool outputs while preserving system prompt, Turn-1 user, immune blocks, and recent tools", () => {
    const messages: Array<ChatMessage> = [
      { role: "system", content: "Immutable system prompt" },
      { role: "user", content: "Refactor the provider module." },
      ...buildToolRound(1, "read", { filePath: "src/old-1.ts" }, "line\n".repeat(600)),
      ...buildToolRound(
        2,
        "bash",
        { command: "pnpm test" },
        "PASS\n" + "log line\n".repeat(500) + '<persisted-output path="/tmp/oa-out-7.log"></persisted-output>'
      ),
      // Non-compactable control tool must remain verbatim
      ...buildToolRound(3, "todowrite", { todos: "[]" }, "T".repeat(2_000)),
      // Compaction-immune tool content must remain verbatim
      ...buildToolRound(
        4,
        "read",
        { filePath: "SKILL.md" },
        "<invoked_skills>\n" + "K".repeat(2_000) + "\n</invoked_skills>"
      ),
      // 3 recent rounds to keep verbatim
      ...buildToolRound(5, "read", { filePath: "src/recent-1.ts" }, "R1\n".repeat(500)),
      ...buildToolRound(6, "grep", { pattern: "streamChatTurn" }, "R2\n".repeat(500)),
      ...buildToolRound(7, "read", { filePath: "src/recent-3.ts" }, "R3\n".repeat(500))
    ]

    const res = microCompactMessages(messages, {
      mode: "force",
      keepRecentToolResults: 3,
      keepRecentRounds: 2,
      minCharsToCompact: 1_000
    })

    expect(res.changed).toBe(true)
    expect(res.mutatedPrefix).toBe(true)
    expect(res.newlyCompactedIds).toEqual(["call_1", "call_2"])
    expect(res.afterTokens).toBeLessThan(res.beforeTokens)
    expect(res.savedTokens).toBeGreaterThan(500)

    // System prompt and Turn-1 user untouched
    expect(res.messages[0]).toEqual(messages[0])
    expect(res.messages[1]).toEqual(messages[1])

    // Old tool outputs replaced with deterministic high-signal stubs preserving target + spill log
    const tool1 = res.messages.find((m) => m.toolCallId === "call_1")!
    expect(isMicroCompactedMessage(tool1)).toBe(true)
    expect(tool1.content).toContain("src/old-1.ts")
    expect(tool1.content).toContain(MICROCOMPACT_OPEN_TAG)

    const tool2 = res.messages.find((m) => m.toolCallId === "call_2")!
    expect(isMicroCompactedMessage(tool2)).toBe(true)
    expect(tool2.content).toContain("pnpm test")
    expect(tool2.content).toContain("/tmp/oa-out-7.log")

    // Excluded control tool & immune block untouched
    const tool3 = res.messages.find((m) => m.toolCallId === "call_3")!
    expect(isMicroCompactedMessage(tool3)).toBe(false)
    expect(tool3.content).toBe("T".repeat(2_000))

    const tool4 = res.messages.find((m) => m.toolCallId === "call_4")!
    expect(isMicroCompactedMessage(tool4)).toBe(false)

    // Recent tools untouched
    expect(isMicroCompactedMessage(res.messages.find((m) => m.toolCallId === "call_5")!)).toBe(false)
    expect(isMicroCompactedMessage(res.messages.find((m) => m.toolCallId === "call_6")!)).toBe(false)
    expect(isMicroCompactedMessage(res.messages.find((m) => m.toolCallId === "call_7")!)).toBe(false)

    // Tool-pair invariants preserved 100%
    expect(repairToolPairInvariants(res.messages.slice(1))).toEqual(res.messages.slice(1))
  })

  it("maintains byte-identical KV cache prefix stability across hot turns via MicroCompactState sticky stubs", () => {
    const state = new MicroCompactState()
    const baseHistory: Array<ChatMessage> = [
      { role: "system", content: "System" },
      { role: "user", content: "Start" },
      ...buildToolRound(1, "read", { filePath: "a.ts" }, "A".repeat(4_000)),
      ...buildToolRound(2, "read", { filePath: "b.ts" }, "B".repeat(4_000)),
      ...buildToolRound(3, "read", { filePath: "c.ts" }, "C".repeat(4_000))
    ]

    // Turn 1: idle TTL exceeded -> compacts call_1 and records sticky stub
    const dec1 = decideMicroCompactMode({
      currentTokens: 5_000,
      contextWindowTokens: 65_536,
      lastTurnCompletedAtMs: 1_000,
      nowMs: 1_000 + DEFAULT_MICROCOMPACT_IDLE_TTL_MS + 10
    })
    expect(dec1.mode).toBe("idle_ttl")

    const pass1 = state.apply(baseHistory, {
      mode: dec1.mode,
      keepRecentToolResults: 2,
      keepRecentRounds: 1,
      nowMs: 1_000 + DEFAULT_MICROCOMPACT_IDLE_TTL_MS + 10
    })
    expect(pass1.newlyCompactedIds).toEqual(["call_1"])
    expect(pass1.mutatedPrefix).toBe(true)
    const stub1AfterPass1 = pass1.messages.find((m) => m.toolCallId === "call_1")!.content

    // Turn 2 (hot cache, 5s later): append new round; sticky_only MUST replay call_1 byte-identically
    // and MUST NOT mutate call_2 (keeping prefix 100% KV-cache hot!)
    state.markTurnCompleted(500_000)
    const dec2 = decideMicroCompactMode({
      currentTokens: 8_000,
      contextWindowTokens: 65_536,
      lastTurnCompletedAtMs: state.lastTurnCompletedAtMs,
      nowMs: 505_000
    })
    expect(dec2.mode).toBe("sticky_only")

    const turn2RawHistory: Array<ChatMessage> = [
      ...baseHistory,
      ...buildToolRound(4, "read", { filePath: "d.ts" }, "D".repeat(4_000))
    ]
    const pass2 = state.apply(turn2RawHistory, {
      mode: dec2.mode,
      keepRecentToolResults: 2,
      keepRecentRounds: 1
    })
    expect(pass2.mutatedPrefix).toBe(false)
    expect(pass2.newlyCompactedIds).toEqual([])
    expect(pass2.replayedStickyIds).toEqual(["call_1"])
    expect(pass2.messages.find((m) => m.toolCallId === "call_1")!.content).toBe(stub1AfterPass1)
    expect(pass2.messages.find((m) => m.toolCallId === "call_2")!.content).toBe("B".repeat(4_000))

    // Turn 3 (context pressure >= 55%): pressure mode triggers and compacts call_2
    const dec3 = decideMicroCompactMode({
      currentTokens: 40_000,
      contextWindowTokens: 65_536,
      lastTurnCompletedAtMs: state.lastTurnCompletedAtMs,
      nowMs: 510_000
    })
    expect(dec3.mode).toBe("pressure")
    const pass3 = state.apply(turn2RawHistory, {
      mode: dec3.mode,
      keepRecentToolResults: 2,
      keepRecentRounds: 1,
      minSavedTokens: 500
    })
    expect(pass3.mutatedPrefix).toBe(true)
    expect(pass3.newlyCompactedIds).toEqual(["call_2"])
    expect(pass3.replayedStickyIds).toEqual(["call_1"])
    expect(state.size).toBe(2)
  })

  it("computes Layer-2 declarative cache-editing microcompact plan", () => {
    const history: Array<ChatMessage> = [
      { role: "user", content: "Analyze repo" },
      ...buildToolRound(1, "read", { filePath: "big1.ts" }, "X".repeat(12_000)),
      ...buildToolRound(2, "read", { filePath: "big2.ts" }, "Y".repeat(12_000)),
      ...buildToolRound(3, "read", { filePath: "recent.ts" }, "Z".repeat(4_000))
    ]

    const plan = buildCacheEditingMicroCompactPlan(history, {
      keepRecentToolUses: 1,
      clearAtLeastTokens: 4_000,
      triggerInputTokens: 20_000
    })
    expect(plan.shouldApply).toBe(true)
    expect(plan.eligibleToolCallIds).toEqual(["call_1", "call_2"])
    expect(plan.keptRecentToolCallIds).toEqual(["call_3"])
    expect(plan.estimatedSavedTokens).toBeGreaterThanOrEqual(4_000)
    expect(plan.anthropicContextManagement?.edits[0]?.type).toBe("clear_tool_uses_20250919")

    const highThresholdPlan = buildCacheEditingMicroCompactPlan(history, {
      keepRecentToolUses: 1,
      clearAtLeastTokens: 100_000
    })
    expect(highThresholdPlan.shouldApply).toBe(false)
    expect(highThresholdPlan.anthropicContextManagement).toBeUndefined()
  })
})

describe("Wave 1A — Turn-Start Attachments (R2-20 / S6-39)", () => {
  it("detects externally modified and deleted files with diff previews and deduplicates unchanged signatures", () => {
    const dir = makeTempDir()
    const fileA = path.join(dir, "app.ts")
    const fileB = path.join(dir, "temp.ts")
    const initialA = "export const version = 1\nexport const ready = false\n"
    const initialB = "export const ephemeral = true\n"
    fs.writeFileSync(fileA, initialA, "utf8")
    fs.writeFileSync(fileB, initialB, "utf8")

    const cache = new FileStateCache()
    const statA = fs.statSync(fileA)
    const statB = fs.statSync(fileB)
    cache.recordRead({
      path: fileA,
      mtimeMs: statA.mtimeMs,
      size: statA.size,
      offset: undefined,
      limit: undefined,
      isPartialView: false,
      contentHash: computeFileContentHash(initialA),
      byteLength: statA.size,
      readAtMs: 2_000
    })
    cache.recordRead({
      path: fileB,
      mtimeMs: statB.mtimeMs,
      size: statB.size,
      offset: undefined,
      limit: undefined,
      isPartialView: false,
      contentHash: computeFileContentHash(initialB),
      byteLength: statB.size,
      readAtMs: 1_000
    })

    const state = createTurnAttachmentState()
    // 1. No drift yet -> 0 changes
    expect(detectExternallyModifiedFiles(cache, { cwd: dir, state })).toHaveLength(0)

    // 2. Touch-only mtime bump without content change -> ignored (0 false positives)
    const future = new Date(Date.now() + 5_000)
    fs.utimesSync(fileA, future, future)
    expect(detectExternallyModifiedFiles(cache, { cwd: dir, state })).toHaveLength(0)

    // 3. External edit on fileA + delete fileB
    const updatedA = "export const version = 2\nexport const ready = true\n"
    fs.writeFileSync(fileA, updatedA, "utf8")
    const future2 = new Date(Date.now() + 10_000)
    fs.utimesSync(fileA, future2, future2)
    fs.unlinkSync(fileB)

    const prevMap = new Map([[fs.realpathSync(fileA), initialA]])
    const turn1 = collectTurnStartAttachments(
      { cwd: dir, fileStateCache: cache, previousFileContents: prevMap },
      state
    )
    expect(turn1.modifiedFiles).toHaveLength(2)
    expect(turn1.attachments.map((a) => a.kind)).toEqual([
      "external_file_modified",
      "external_file_deleted"
    ])
    expect(turn1.formattedBlock).toContain('<system-reminder type="external_file_modified">')
    expect(turn1.formattedBlock).toContain("- export const version = 1")
    expect(turn1.formattedBlock).toContain("+ export const version = 2")
    expect(turn1.formattedBlock).toContain('<system-reminder type="external_file_deleted">')
    expect(turn1.formattedBlock).toContain("temp.ts")

    // 4. Subsequent turn with same disk state -> deduplicated (0 duplicate reminders)
    const turn2 = collectTurnStartAttachments(
      { cwd: dir, fileStateCache: cache, previousFileContents: prevMap },
      state
    )
    expect(turn2.modifiedFiles).toHaveLength(0)
    expect(turn2.formattedBlock).toBe("")
  })

  it("emits throttled todo idle nag, plan-mode reminders, midnight date rollover, and MCP deltas", () => {
    const tracker = new TurnAttachmentTracker()
    const activeTodos = [
      { id: "1", content: "Implement microcompact", status: "in_progress" as const },
      { id: "2", content: "Write tests", status: "pending" as const }
    ]

    // Turn 1: seeds date + MCP snapshot + todo baseline; enters plan mode -> emits plan_mode only
    const t1 = tracker.collect({
      todos: activeTodos,
      todoIdleThresholdTurns: 3,
      planMode: { active: true, planPath: "/tmp/plan.md" },
      planReminderIntervalTurns: 3,
      mcpServers: [{ name: "git", status: "connected", toolNames: ["git_status"] }],
      now: new Date("2026-12-16T23:55:00Z"),
      useUtcDate: true
    })
    expect(t1.attachments.map((a) => a.kind)).toEqual(["plan_mode"])
    expect(t1.formattedBlock).toContain("/tmp/plan.md")

    // Turn 2: no date change, no MCP delta, idle count = 1 (< 3), plan reminder throttled
    const t2 = tracker.collect({
      todos: activeTodos,
      todoIdleThresholdTurns: 3,
      planMode: { active: true, planPath: "/tmp/plan.md" },
      planReminderIntervalTurns: 3,
      mcpServers: [{ name: "git", status: "connected", toolNames: ["git_status"] }],
      now: new Date("2026-12-16T23:58:00Z"),
      useUtcDate: true
    })
    expect(t2.attachments).toHaveLength(0)

    // Turn 3: midnight rollover + new MCP server + added tool; idle count = 2 (< 3)
    const t3 = tracker.collect({
      todos: activeTodos,
      todoIdleThresholdTurns: 3,
      planMode: { active: true, planPath: "/tmp/plan.md" },
      planReminderIntervalTurns: 3,
      mcpServers: [
        { name: "git", status: "connected", toolNames: ["git_status", "git_diff"] },
        { name: "linear", status: "connected", toolNames: ["linear_issue"], instructions: "Track issues." }
      ],
      now: new Date("2026-12-17T00:02:00Z"),
      useUtcDate: true
    })
    expect(t3.attachments.map((a) => a.kind)).toEqual(["mcp_delta", "date_changed"])
    expect(t3.formattedBlock).toContain("2026-12-16 to 2026-12-17")
    expect(t3.formattedBlock).toContain("linear")
    expect(t3.formattedBlock).toContain("git_diff")

    // Turn 4: idle count hits 3 -> emits todo_idle AND plan_mode interval hits 3 -> emits plan_mode!
    const t4 = tracker.collect({
      todos: activeTodos,
      todoIdleThresholdTurns: 3,
      planMode: { active: true, planPath: "/tmp/plan.md" },
      planReminderIntervalTurns: 3,
      mcpServers: [
        { name: "git", status: "connected", toolNames: ["git_status", "git_diff"] },
        { name: "linear", status: "connected", toolNames: ["linear_issue"] }
      ],
      now: new Date("2026-12-17T00:05:00Z"),
      useUtcDate: true
    })
    expect(t4.attachments.map((a) => a.kind)).toEqual(["plan_mode", "todo_idle"])
    expect(t4.formattedBlock).toContain("Implement microcompact")

    // Turn 5: counter reset after nag; linear server disconnected -> only mcp_delta fires
    const t5 = tracker.collect({
      todos: activeTodos,
      todoIdleThresholdTurns: 3,
      planMode: { active: false },
      planReminderIntervalTurns: 3,
      mcpServers: [{ name: "git", status: "connected", toolNames: ["git_status", "git_diff"] }],
      now: new Date("2026-12-17T00:06:00Z"),
      useUtcDate: true
    })
    expect(t5.attachments.map((a) => a.kind)).toEqual(["mcp_delta"])
    expect(t5.formattedBlock).toContain("linear")
    expect(t5.formattedBlock).toContain("disconnected/removed")

    expect(formatTurnAttachmentsBlock([])).toBe("")
  })
})
