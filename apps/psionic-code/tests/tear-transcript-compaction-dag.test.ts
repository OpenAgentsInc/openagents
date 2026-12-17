import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { describe, expect } from "vitest"
import { gen, property, type Gen } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import {
  buildPostCompactionRestoration,
  buildPostCompactionRestorationMessages,
  compactConversationHistory,
  compactForOverflowRecovery,
  compactMidTurnMessages,
  repairToolPairInvariants
} from "../src/chat/compaction.ts"
import type { ChatEndpoint, ChatMessage, ChatToolCall } from "../src/chat/provider.ts"
import {
  createSessionTranscript,
  loadSessionTranscript,
  parseSessionFile
} from "../src/chat/transcript.ts"

const CALL_ID_POOL = ["call_a", "call_b", "call_c", "call_d", ""] as const
const TOOL_NAME_POOL = ["read", "edit", "write", "bash", "grep"] as const

const MOCK_ENDPOINT: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

/**
 * Verifies the strict API `tool_use` ↔ `tool_result` pairing invariant:
 * 1. No `assistant` message has an empty `toolCalls: []` array.
 * 2. Every `role: "tool"` message is part of a contiguous block immediately following
 *    an `assistant` message with non-empty `toolCalls`.
 * 3. Within each `assistant(toolCalls)` group, `toolCalls` IDs are non-empty, unique,
 *    and form an exact 1-to-1 bijection with the immediately following `tool` messages.
 */
function assertStrictToolPairInvariants(messages: ReadonlyArray<ChatMessage>): void {
  let i = 0
  while (i < messages.length) {
    const msg = messages[i]!
    if (msg.role === "assistant") {
      if (msg.toolCalls !== undefined) {
        expect(msg.toolCalls.length).toBeGreaterThan(0)
        const expectedIds = msg.toolCalls.map((tc) => tc.id)
        for (const id of expectedIds) {
          expect(id.trim().length).toBeGreaterThan(0)
        }
        expect(new Set(expectedIds).size).toBe(expectedIds.length)

        const actualToolIds: Array<string> = []
        let j = i + 1
        while (j < messages.length && messages[j]!.role === "tool") {
          const tid = messages[j]!.toolCallId
          expect(typeof tid).toBe("string")
          expect(tid!.trim().length).toBeGreaterThan(0)
          actualToolIds.push(tid!)
          j += 1
        }
        expect(actualToolIds.length).toBe(expectedIds.length)
        expect(new Set(actualToolIds)).toEqual(new Set(expectedIds))
        i = j
        continue
      }
      i += 1
      continue
    }

    expect(msg.role).not.toBe("tool")
    i += 1
  }
}

const chatToolCallGen: Gen<ChatToolCall> = gen
  .record({
    id: gen.constantFrom(...CALL_ID_POOL),
    name: gen.constantFrom(...TOOL_NAME_POOL),
    argVal: gen.string({ minLength: 0, maxLength: 24, charset: "ascii_printable" })
  })
  .map(({ id, name, argVal }) => ({
    id,
    name,
    arguments: JSON.stringify({ target: argVal })
  }))

const arbitraryMessageGen: Gen<ChatMessage> = gen.oneOf([
  gen
    .record({
      text: gen.string({ minLength: 0, maxLength: 40, charset: "unicode" }),
      immune: gen.bool()
    })
    .map(({ text, immune }): ChatMessage => ({
      role: "user",
      content: immune ? `<invoked_skills>\n${text}\n</invoked_skills>` : text
    })),
  gen
    .record({
      text: gen.string({ minLength: 0, maxLength: 40, charset: "unicode" }),
      hasReasoning: gen.bool(),
      callsMode: gen.constantFrom("undefined" as const, "empty" as const, "populated" as const),
      calls: gen.array(chatToolCallGen, { minLength: 1, maxLength: 4 })
    })
    .map(({ text, hasReasoning, callsMode, calls }): ChatMessage => ({
      role: "assistant",
      content: text,
      ...(hasReasoning ? { reasoningContent: "step-by-step trace" } : {}),
      ...(callsMode === "empty"
        ? { toolCalls: [] }
        : callsMode === "populated"
          ? { toolCalls: calls }
          : {})
    })),
  gen
    .record({
      callId: gen.option(gen.constantFrom(...CALL_ID_POOL), { nil: undefined }),
      toolName: gen.constantFrom(...TOOL_NAME_POOL),
      output: gen.string({ minLength: 0, maxLength: 50, charset: "unicode" })
    })
    .map(({ callId, toolName, output }): ChatMessage => ({
      role: "tool",
      content: output,
      ...(callId !== undefined ? { toolCallId: callId } : {}),
      toolName
    }))
])

type TranscriptAction =
  | {
      readonly kind: "complete_turn"
      readonly prompt: string
      readonly toolCount: number
      readonly reply: string
    }
  | {
      readonly kind: "aborted_partial_tool_round"
      readonly prompt: string
      readonly declaredCalls: number
      readonly completedCalls: number
      readonly emitError: boolean
    }
  | {
      readonly kind: "compaction"
      readonly summary: string
      readonly trigger: "manual" | "auto" | "reactive"
    }
  | {
      readonly kind: "rename"
      readonly name: string | undefined
    }
  | {
      readonly kind: "rewind"
      readonly mode: "both" | "code-only" | "conversation-only"
      readonly targetFraction: number
    }

const transcriptActionGen: Gen<TranscriptAction> = gen.oneOf([
  gen
    .record({
      prompt: gen.string({ minLength: 1, maxLength: 32, charset: "ascii_printable" }),
      toolCount: gen.int({ min: 0, max: 3 }),
      reply: gen.string({ minLength: 1, maxLength: 40, charset: "unicode" })
    })
    .map((r) => ({ kind: "complete_turn" as const, ...r })),
  gen
    .record({
      prompt: gen.string({ minLength: 1, maxLength: 28, charset: "ascii_printable" }),
      declaredCalls: gen.int({ min: 1, max: 3 }),
      completedCalls: gen.int({ min: 0, max: 2 }),
      emitError: gen.bool()
    })
    .map((r) => ({ kind: "aborted_partial_tool_round" as const, ...r })),
  gen
    .record({
      summary: gen.string({ minLength: 4, maxLength: 48, charset: "ascii_printable" }),
      trigger: gen.constantFrom("manual" as const, "auto" as const, "reactive" as const)
    })
    .map((r) => ({ kind: "compaction" as const, ...r })),
  gen
    .option(gen.string({ minLength: 1, maxLength: 24, charset: "alphanumeric" }), {
      nil: undefined
    })
    .map((name) => ({ kind: "rename" as const, name })),
  gen
    .record({
      mode: gen.constantFrom("both" as const, "code-only" as const, "conversation-only" as const),
      targetFraction: gen.int({ min: 0, max: 100 })
    })
    .map((r) => ({ kind: "rewind" as const, ...r }))
])

describe("Tear PBT — Transcript JSONL DAG, Tool-Pair Repair & Post-Compaction Restoration (#14781)", () => {
  propTest(
    "repairToolPairInvariants & compaction pipelines enforce strict 1:1 toolCall/toolResult bijection and idempotence",
    property(
      gen.array(arbitraryMessageGen, { minLength: 0, maxLength: 18 }),
      gen.int({ min: 1, max: 4 }),
      async (rawHistory, overflowAttempt, cx) => {
        const repaired = repairToolPairInvariants(rawHistory)
        assertStrictToolPairInvariants(repaired)

        // Idempotence: repairing an already-repaired history is an exact no-op
        const repairedTwice = repairToolPairInvariants(repaired)
        expect(repairedTwice).toEqual(repaired)

        // Overflow recovery across attempts 1..4 preserves strict pairing
        const overflow = compactForOverflowRecovery(rawHistory, {
          systemContent: `Core system\n<workspace_instructions>${"rule ".repeat(120)}</workspace_instructions>`,
          userPrompt: "Continue verification",
          attempt: overflowAttempt
        })
        assertStrictToolPairInvariants(overflow.compactedMessages)

        // Mid-turn compaction preserves strict pairing on both system-prefixed and raw arrays
        const midTurnMissingSys = compactMidTurnMessages(rawHistory, {
          keepRecentRounds: 1
        })
        assertStrictToolPairInvariants(midTurnMissingSys.compactedMessages)

        const midTurnWithSys = compactMidTurnMessages(
          [{ role: "system", content: "Core system" }, ...rawHistory],
          { keepRecentRounds: 1 }
        )
        assertStrictToolPairInvariants(midTurnWithSys.compactedMessages)

        // Offline fallback full compaction preserves strict pairing
        const offlineCompacted = await Effect.runPromise(
          compactConversationHistory(MOCK_ENDPOINT, repaired, {
            focus: "keep invariants",
            fetchImpl: async () => Promise.reject(new Error("offline"))
          })
        )
        assertStrictToolPairInvariants(offlineCompacted.compactedMessages)
        cx.collect(repaired.some((m) => m.role === "tool") ? "with-paired-tools" : "no-tools")
      }
    ).example([
      [
        { role: "tool", toolCallId: "call_a", toolName: "read", content: "orphan-head" },
        {
          role: "assistant",
          content: "calling duplicate and dangling",
          toolCalls: [
            { id: "call_a", name: "read", arguments: "{}" },
            { id: "call_a", name: "read", arguments: "{}" },
            { id: "call_b", name: "bash", arguments: "{}" }
          ]
        },
        { role: "tool", toolCallId: "call_a", toolName: "read", content: "res-1" },
        { role: "tool", toolCallId: "call_a", toolName: "read", content: "res-dup" },
        { role: "assistant", content: "empty calls array", toolCalls: [] }
      ],
      2
    ])
  )

  propTest(
    "JSONL transcript append + reload + compaction + restoration preserves DAG parent continuity, session rename, and balanced history",
    property(
      gen.array(transcriptActionGen, { minLength: 1, maxLength: 12 }),
      gen.record({
        mode: gen.constantFrom("manual" as const, "auto" as const, "reactive" as const),
        overflowAttempt: gen.int({ min: 1, max: 3 }),
        activeTodoCount: gen.int({ min: 0, max: 3 }),
        hasPlan: gen.bool(),
        skillCount: gen.int({ min: 0, max: 2 }),
        fileCount: gen.int({ min: 0, max: 4 })
      }),
      (actions, restoreSpec) => {
        const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psi-tear-dag-"))
        const cwd = path.join(tmpHome, "workspace")
        fs.mkdirSync(cwd, { recursive: true })
        const writer = createSessionTranscript({
          cwd,
          endpoint: MOCK_ENDPOINT,
          homeDir: tmpHome,
          sessionId: "tear-dag-session"
        })!

        try {
          let turn = 0
          let expectedName: string | undefined
          const turnUuids = new Map<number, string>()

          // Materialize with at least one initial prompt if first action wouldn't materialize
          writer.recordUserPrompt(1, "Initial task seed")
          turn = 1
          const seedUuid = writer.getLastUuid?.() ?? null
          if (seedUuid) turnUuids.set(1, seedUuid)

          for (const act of actions) {
            if (act.kind === "complete_turn") {
              turn += 1
              writer.recordUserPrompt(turn, act.prompt)
              const calls: Array<ChatToolCall> = []
              for (let c = 0; c < act.toolCount; c += 1) {
                const callId = `tc_${turn}_${c + 1}`
                calls.push({
                  id: callId,
                  name: "edit",
                  arguments: JSON.stringify({
                    filePath: `src/f_${c}.ts`,
                    oldString: "const a = 1",
                    newString: "const a = 2"
                  })
                })
              }
              if (calls.length > 0) {
                writer.recordAssistantTurn({
                  turn,
                  text: "",
                  reasoning: "planning tool step",
                  rounds: 1,
                  forcedSynthesis: false,
                  toolCalls: calls
                })
                for (let c = 0; c < calls.length; c += 1) {
                  writer.recordToolCall({
                    turn,
                    round: 1,
                    id: calls[c]!.id,
                    name: calls[c]!.name,
                    arguments: calls[c]!.arguments,
                    summary: `src/f_${c}.ts`,
                    deduped: false,
                    ok: true,
                    preview: "edited",
                    durationMs: 4,
                    content: "ok"
                  })
                }
              }
              writer.recordAssistantTurn({
                turn,
                text: act.reply,
                reasoning: "",
                rounds: calls.length > 0 ? 2 : 1,
                forcedSynthesis: false,
                usage: { inputTokens: 20, outputTokens: 10 }
              })
              const u = writer.getLastUuid?.() ?? null
              if (u) turnUuids.set(turn, u)
            } else if (act.kind === "aborted_partial_tool_round") {
              turn += 1
              writer.recordUserPrompt(turn, act.prompt)
              const declared: Array<ChatToolCall> = Array.from(
                { length: act.declaredCalls },
                (_, idx) => ({
                  id: `abort_${turn}_${idx + 1}`,
                  name: "bash",
                  arguments: '{"command":"echo test"}'
                })
              )
              writer.recordAssistantTurn({
                turn,
                text: "starting tools before abort",
                reasoning: "",
                rounds: 1,
                forcedSynthesis: false,
                toolCalls: declared
              })
              const completed = Math.min(act.declaredCalls - 1, act.completedCalls)
              for (let c = 0; c < completed; c += 1) {
                writer.recordToolCall({
                  turn,
                  round: 1,
                  id: declared[c]!.id,
                  name: "bash",
                  arguments: declared[c]!.arguments,
                  summary: "echo test",
                  deduped: false,
                  ok: true,
                  preview: "test",
                  durationMs: 2,
                  content: "test"
                })
              }
              if (act.emitError) {
                writer.recordError(turn, "Interrupted mid-tool round")
              }
              const u = writer.getLastUuid?.() ?? null
              if (u) turnUuids.set(turn, u)
            } else if (act.kind === "compaction") {
              writer.recordCompaction?.({
                beforeMessages: 8,
                afterMessages: 2,
                beforeTokens: 1_200,
                afterTokens: 240,
                summary: act.summary,
                trigger: act.trigger,
                afterTurn: turn
              })
            } else if (act.kind === "rename") {
              writer.recordSessionRename?.(act.name)
              const trimmed = act.name?.trim()
              expectedName = trimmed && trimmed.length > 0 ? trimmed.slice(0, 120) : undefined
            } else if (act.kind === "rewind") {
              const targetTurn = Math.floor((turn * act.targetFraction) / 100)
              const targetUuid = turnUuids.get(targetTurn) ?? null
              writer.recordRewind?.({
                targetTurn,
                targetUuid,
                mode: act.mode,
                rewoundTurns: Math.max(0, turn - targetTurn),
                restoredFiles: 0,
                removedFiles: 0
              })
              if (act.mode !== "code-only") {
                for (const k of [...turnUuids.keys()]) {
                  if (k > targetTurn) turnUuids.delete(k)
                }
                turn = targetTurn
              }
            }
          }

          // Synchronously drain pending async chunks so zero timers remain active
          writer.flushSync()

          // Verify raw JSONL DAG parent continuity across all persisted records
          const rawLines = fs
            .readFileSync(writer.filePath, "utf8")
            .split("\n")
            .filter((l) => l.trim().length > 0)
            .map((l) => JSON.parse(l) as {
              readonly type: string
              readonly uuid: string
              readonly parentUuid: string | null
            })

          expect(rawLines.length).toBeGreaterThanOrEqual(2)
          expect(rawLines[0]?.type).toBe("session_start")
          expect(rawLines[0]?.parentUuid).toBeNull()

          const seenUuids = new Set<string>([rawLines[0]!.uuid])
          for (let idx = 1; idx < rawLines.length; idx += 1) {
            const rec = rawLines[idx]!
            expect(typeof rec.uuid).toBe("string")
            expect(rec.uuid.length).toBeGreaterThan(0)
            expect(seenUuids.has(rec.uuid)).toBe(false)
            expect(rec.parentUuid).not.toBeNull()
            expect(seenUuids.has(rec.parentUuid!)).toBe(true)
            if (rec.type !== "rewind") {
              expect(rec.parentUuid).toBe(rawLines[idx - 1]!.uuid)
            }
            seenUuids.add(rec.uuid)
          }

          // Reload via both parseSessionFile and loadSessionTranscript
          const parsed = parseSessionFile(writer.filePath)
          const loaded = loadSessionTranscript("tear-dag-session", {
            cwd,
            homeDir: tmpHome
          })
          expect(parsed).toBeDefined()
          expect(loaded).toBeDefined()
          expect(loaded!.lastUuid).toBe(rawLines[rawLines.length - 1]!.uuid)
          expect(loaded!.sessionName).toBe(expectedName)
          expect(loaded!.summary.sessionName).toBe(expectedName)
          assertStrictToolPairInvariants(loaded!.history)

          // Verify post-compaction state restoration blocks & budget invariants
          const restoration = buildPostCompactionRestoration({
            mode: restoreSpec.mode,
            overflowAttempt: restoreSpec.overflowAttempt,
            existingMessages: loaded!.history,
            todos: Array.from({ length: restoreSpec.activeTodoCount }, (_, i) => ({
              id: `todo_${i + 1}`,
              content: `Verify step ${i + 1}`,
              status: i === 0 ? ("in_progress" as const) : ("pending" as const)
            })),
            plan: restoreSpec.hasPlan
              ? { path: ".psionic/plan.md", content: "# Plan\n1. Check invariants", active: true }
              : undefined,
            invokedSkills: Array.from({ length: restoreSpec.skillCount }, (_, i) => ({
              name: `skill_${i + 1}`,
              skillPath: `.agents/skills/skill_${i + 1}/SKILL.md`,
              source: "workspace",
              content: `Follow skill_${i + 1} rules.`
            })),
            mcpInstructions: [{ serverName: "linear", instructions: "Use Linear issue IDs." }],
            recentFiles: Array.from({ length: restoreSpec.fileCount }, (_, i) => ({
              path: `src/mod_${i + 1}.ts`,
              content: `export const mod${i + 1} = ${i + 1}\n`,
              readAtMs: 1_000 + i * 10,
              lastOp: "read" as const
            })),
            maxFiles: 3,
            maxTotalChars: 8_000,
            maxTotalTokens: 2_000
          })

          const directMsgs = buildPostCompactionRestorationMessages({
            mode: restoreSpec.mode,
            overflowAttempt: restoreSpec.overflowAttempt,
            existingMessages: loaded!.history,
            todos: Array.from({ length: restoreSpec.activeTodoCount }, (_, i) => ({
              id: `todo_${i + 1}`,
              content: `Verify step ${i + 1}`,
              status: i === 0 ? ("in_progress" as const) : ("pending" as const)
            })),
            plan: restoreSpec.hasPlan
              ? { path: ".psionic/plan.md", content: "# Plan\n1. Check invariants", active: true }
              : undefined,
            invokedSkills: Array.from({ length: restoreSpec.skillCount }, (_, i) => ({
              name: `skill_${i + 1}`,
              skillPath: `.agents/skills/skill_${i + 1}/SKILL.md`,
              source: "workspace",
              content: `Follow skill_${i + 1} rules.`
            })),
            mcpInstructions: [{ serverName: "linear", instructions: "Use Linear issue IDs." }],
            recentFiles: Array.from({ length: restoreSpec.fileCount }, (_, i) => ({
              path: `src/mod_${i + 1}.ts`,
              content: `export const mod${i + 1} = ${i + 1}\n`,
              readAtMs: 1_000 + i * 10,
              lastOp: "read" as const
            })),
            maxFiles: 3,
            maxTotalChars: 8_000,
            maxTotalTokens: 2_000
          })

          expect(directMsgs).toEqual(restoration.messages)
          expect(restoration.totalChars).toBeLessThanOrEqual(8_000)
          if (restoreSpec.mode === "reactive" && restoreSpec.overflowAttempt >= 2) {
            expect(restoration.restoredFiles).toEqual([])
          } else {
            expect(restoration.restoredFiles.length).toBeLessThanOrEqual(
              Math.min(3, restoreSpec.fileCount)
            )
          }
          if (restoreSpec.activeTodoCount > 0) {
            expect(restoration.messages.some((m) => m.content.includes("<restored_todos"))).toBe(
              true
            )
          }
          if (restoreSpec.hasPlan) {
            expect(restoration.restoredPlan).toBe(true)
            expect(restoration.messages.some((m) => m.content.includes("<restored_plan"))).toBe(
              true
            )
          }

          const combinedPostCompaction = [...loaded!.history, ...restoration.messages]
          assertStrictToolPairInvariants(combinedPostCompaction)
        } finally {
          writer.flushSync()
          fs.rmSync(tmpHome, { recursive: true, force: true })
        }
      }
    )
  )
})
