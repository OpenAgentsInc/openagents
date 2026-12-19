import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import { pruneEvictedInspectionDedupeState } from "../src/chat/compactionCoordinator.ts"
import { MICROCOMPACT_OPEN_TAG } from "../src/chat/microCompact.ts"
import type { ChatEndpoint, ChatMessage, ChatTurnEvent } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { canonicalizeToolArgs } from "../src/chat/sessionTypes.ts"
import { evaluateDuplicateRoundGuard } from "../src/chat/turnLoop.ts"
import { createDefaultWorkspaceTools } from "../src/tools/workspaceTools.ts"

function createMockSseResponse(lines: ReadonlyArray<string>): Response {
  const payload = `${lines.join("\n\n")}\n\n`
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(payload))
      controller.close()
    }
  })
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

describe("Issue #14892 — Mid-turn compaction dedupe pruning & consecutive allDeduped loop guard", () => {
  const toolNameGen = gen.constantFrom("glob", "grep", "list", "read", "read_image", "lsp")
  const roundEntryGen = gen.record({
    toolName: toolNameGen,
    targetIndex: gen.int({ min: 0, max: 5 }),
    keptInWindow: gen.bool(),
    microcompacted: gen.bool()
  })

  propTest(
    "pruneEvictedInspectionDedupeState keeps dedupe keys iff at least one un-stubbed tool output remains in nextMessages",
    property(gen.array(roundEntryGen, { minLength: 1, maxLength: 12 }), (entries, cx) => {
      const executedCalls = new Set<string>()
      const exhaustiveUnfilteredGreps = new Map<string, string>()
      const repeatedToolCalls = new Map<
        string,
        { readonly count: number; readonly lastOutputHash: string; readonly lastOutputPreview: string }
      >()
      const nextMessages: Array<ChatMessage> = [{ role: "user", content: "Inspect workspace" }]
      const expectedRetainedKeys = new Set<string>()
      const expectedRetainedGreps = new Set<string>()

      entries.forEach((entry, idx) => {
        const callId = `call_${idx}`
        const rawArgs =
          entry.toolName === "grep"
            ? JSON.stringify({ pattern: `sym_${entry.targetIndex}` })
            : entry.toolName === "glob"
              ? JSON.stringify({ path: "src", pattern: `**/*.part${entry.targetIndex}.ts` })
              : JSON.stringify({ path: `src/file_${entry.targetIndex}.ts` })
        const key = `${entry.toolName}:${canonicalizeToolArgs(entry.toolName, rawArgs)}`
        executedCalls.add(key)
        repeatedToolCalls.set(key, {
          count: 3,
          lastOutputHash: `h_${entry.targetIndex}`,
          lastOutputPreview: "preview"
        })
        if (entry.toolName === "grep") {
          exhaustiveUnfilteredGreps.set(`sym_${entry.targetIndex}`, "2 matches")
        }

        if (entry.keptInWindow) {
          nextMessages.push({
            role: "assistant",
            content: "",
            toolCalls: [{ id: callId, name: entry.toolName, arguments: rawArgs }]
          })
          nextMessages.push({
            role: "tool",
            toolCallId: callId,
            toolName: entry.toolName,
            content: entry.microcompacted
              ? `${MICROCOMPACT_OPEN_TAG} tool="${entry.toolName}">[stub]</microcompacted_output>`
              : `real output ${idx}`
          })
          if (!entry.microcompacted) {
            expectedRetainedKeys.add(key)
            if (entry.toolName === "grep") {
              expectedRetainedGreps.add(`sym_${entry.targetIndex}`)
            }
          }
        }
      })

      repeatedToolCalls.set("bash:{\"command\":\"git status\"}", {
        count: 2,
        lastOutputHash: "h_bash",
        lastOutputPreview: "clean"
      })
      cx.collect(expectedRetainedKeys.size === 0 ? "all-evicted" : "mixed-retained-and-evicted")
      pruneEvictedInspectionDedupeState(nextMessages, {
        executedCalls,
        exhaustiveUnfilteredGreps,
        repeatedToolCalls
      })

      expect([...executedCalls].sort()).toEqual([...expectedRetainedKeys].sort())
      expect([...exhaustiveUnfilteredGreps.keys()].sort()).toEqual(
        [...expectedRetainedGreps].sort()
      )
      // Repeated bash loop tracking is preserved across mid-turn compaction (#14773)
      expect(repeatedToolCalls.get("bash:{\"command\":\"git status\"}")?.count).toBe(2)
      for (const [key, rec] of repeatedToolCalls.entries()) {
        if (key.startsWith("bash:")) continue
        if (expectedRetainedKeys.has(key)) {
          expect(rec.count).toBe(3)
        } else {
          expect(rec.count).toBe(1)
        }
      }
    })
  )

  const roundOutcomesGen = gen.array(
    gen.constantFrom(
      "executed" as const,
      "dup_skipped" as const,
      "mixed_dup_and_real" as const,
      "hard_loop_blocked" as const
    ),
    { minLength: 1, maxLength: 12 }
  )

  propTest(
    "evaluateDuplicateRoundGuard never aborts on a single dup_skipped round and resets after any real execution",
    property(roundOutcomesGen, (rounds, cx) => {
      let consecutive = 0
      for (const kind of rounds) {
        const results =
          kind === "executed"
            ? [{ deduped: false, preview: "ok" }]
            : kind === "dup_skipped"
              ? [{ deduped: true, preview: "duplicate skipped" }]
              : kind === "mixed_dup_and_real"
                ? [
                    { deduped: true, preview: "duplicate skipped" },
                    { deduped: false, preview: "ok" }
                  ]
                : [{ deduped: true, preview: "duplicate loop blocked" }]
        const prev = consecutive
        const out = evaluateDuplicateRoundGuard({
          prevConsecutiveAllDedupedRounds: prev,
          results
        })
        if (kind === "executed" || kind === "mixed_dup_and_real") {
          expect(out.allDeduped).toBe(false)
          expect(out.nextConsecutiveAllDedupedRounds).toBe(0)
          expect(out.shouldForceNotice).toBe(false)
        } else if (kind === "dup_skipped") {
          expect(out.allDeduped).toBe(true)
          expect(out.nextConsecutiveAllDedupedRounds).toBe(prev + 1)
          expect(out.shouldForceNotice).toBe(prev + 1 >= 2)
        } else {
          expect(out.allDeduped).toBe(true)
          expect(out.shouldForceNotice).toBe(true)
        }
        consecutive = out.nextConsecutiveAllDedupedRounds
      }
      cx.collect(consecutive >= 2 ? "triggered-loop-notice" : "stayed-under-threshold")
    })
  )

  it("re-runs evicted glob/grep/list calls cleanly after mid-turn compaction without aborting the turn", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-14892-repro-"))
    try {
      fs.mkdirSync(path.join(tmpDir, "src"), { recursive: true })
      fs.writeFileSync(path.join(tmpDir, "src", "alpha.ts"), "export const alpha = 1\n", "utf8")
      for (let i = 0; i < 6; i += 1) {
        fs.writeFileSync(
          path.join(tmpDir, "src", `filler_${i}.ts`),
          `export const pad${i} = "${"x".repeat(900)}"\n`,
          "utf8"
        )
      }

      const endpoint: ChatEndpoint = {
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a"
      }

      let step = 0
      const requestBodies: Array<string> = []
      const mockFetch: typeof fetch = async (input, init) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        if (url.endsWith("/v1/workspace-context")) {
          return new Response(JSON.stringify({ status: "ok" }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        step += 1
        const bodyStr = typeof init?.body === "string" ? init.body : "{}"
        requestBodies.push(bodyStr)

        if (step === 1) {
          // Round 1: initial glob (will later be evicted by mid-turn compaction)
          return createMockSseResponse([
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "c_glob_1",
                        type: "function",
                        function: {
                          name: "glob",
                          arguments: JSON.stringify({ path: "src", pattern: "**/*.ts" })
                        }
                      }
                    ]
                  },
                  finish_reason: "tool_calls"
                }
              ],
              usage: { prompt_tokens: 1_500, completion_tokens: 25 }
            })}`,
            "data: [DONE]"
          ])
        }

        if (step >= 2 && step <= 6) {
          // Rounds 2..6: read filler files and push reported prompt_tokens past softBudgetTokens (8_000)
          const idx = step - 2
          return createMockSseResponse([
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: `c_read_${idx}`,
                        type: "function",
                        function: {
                          name: "read",
                          arguments: JSON.stringify({ filePath: `src/filler_${idx}.ts` })
                        }
                      }
                    ]
                  },
                  finish_reason: "tool_calls"
                }
              ],
              usage: { prompt_tokens: step === 6 ? 12_000 : 2_000 + idx * 900, completion_tokens: 25 }
            })}`,
            "data: [DONE]"
          ])
        }

        if (step === 7) {
          // Right after mid-turn compaction evicted step 1's glob (keepRecentRounds = 2 keeps steps 5-6),
          // the model re-issues the exact same glob as a single tool call!
          return createMockSseResponse([
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "c_glob_reissue",
                        type: "function",
                        function: {
                          name: "glob",
                          arguments: JSON.stringify({ path: "src", pattern: "**/*.ts" })
                        }
                      }
                    ]
                  },
                  finish_reason: "tool_calls"
                }
              ],
              usage: { prompt_tokens: 3_200, completion_tokens: 25 }
            })}`,
            "data: [DONE]"
          ])
        }

        if (step === 8) {
          // Verify the turn was NOT forced into notice mode: model reads src/alpha.ts then edits it!
          return createMockSseResponse([
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "c_read_alpha",
                        type: "function",
                        function: {
                          name: "read",
                          arguments: JSON.stringify({ filePath: "src/alpha.ts" })
                        }
                      }
                    ]
                  },
                  finish_reason: "tool_calls"
                }
              ],
              usage: { prompt_tokens: 3_500, completion_tokens: 20 }
            })}`,
            "data: [DONE]"
          ])
        }

        if (step === 9) {
          return createMockSseResponse([
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "c_edit_alpha",
                        type: "function",
                        function: {
                          name: "edit",
                          arguments: JSON.stringify({
                            filePath: "src/alpha.ts",
                            oldString: "export const alpha = 1",
                            newString: "export const alpha = 2"
                          })
                        }
                      }
                    ]
                  },
                  finish_reason: "tool_calls"
                }
              ],
              usage: { prompt_tokens: 3_600, completion_tokens: 30 }
            })}`,
            "data: [DONE]"
          ])
        }

        return createMockSseResponse([
          `data: ${JSON.stringify({
            choices: [{ delta: { content: "Updated alpha to 2." }, finish_reason: "stop" }],
            usage: { prompt_tokens: 3_600, completion_tokens: 10 }
          })}`,
          "data: [DONE]"
        ])
      }

      const session = new ChatSession(
        endpoint,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        tmpDir,
        undefined,
        {
          contextWindowTokens: 10_000,
          midTurnCompaction: {
            enabled: true,
            softBudgetTokens: 8_000,
            highWaterRatio: 0.7,
            keepRecentRounds: 2,
            cooldownRounds: 2
          }
        }
      )

      const events = Array.from(
        await Effect.runPromise(
          Stream.runCollect(
            session.streamTurn("Update alpha in src/alpha.ts to 2", { fetchImpl: mockFetch })
          )
        )
      ) as Array<ChatTurnEvent>

      expect(
        events.some((e) => e._tag === "SystemOneNotice" && e.component === "mid_turn_compact")
      ).toBe(true)

      const globResults = events.filter(
        (e): e is Extract<ChatTurnEvent, { readonly _tag: "ToolCallResult" }> =>
          e._tag === "ToolCallResult" && e.name === "glob"
      )
      expect(globResults).toHaveLength(2)
      // Re-issued glob after eviction MUST execute cleanly (ok: true, not duplicate skipped)!
      expect(globResults[1]?.ok).toBe(true)
      expect(globResults[1]?.preview).not.toBe("duplicate skipped")

      // No premature "Duplicate tool call loop detected." notice anywhere in the turn
      for (const req of requestBodies) {
        expect(req).not.toContain("Duplicate tool call loop detected.")
      }

      expect(fs.readFileSync(path.join(tmpDir, "src", "alpha.ts"), "utf8")).toContain(
        "export const alpha = 2"
      )
      const done = events.find((e) => e._tag === "Done")
      expect(done?._tag === "Done" && done.text).toBe("Updated alpha to 2.")
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("allows the model to pivot to an edit after a single in-window duplicate skipped round", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-14892-pivot-"))
    try {
      fs.writeFileSync(path.join(tmpDir, "note.txt"), "before\n", "utf8")
      const endpoint: ChatEndpoint = {
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a"
      }

      let step = 0
      const mockFetch: typeof fetch = async (input) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        if (url.endsWith("/v1/workspace-context")) {
          return new Response(JSON.stringify({ status: "ok" }), { status: 200 })
        }
        step += 1
        if (step === 1 || step === 2) {
          // Step 1 runs list; Step 2 repeats list once (1st allDeduped round)
          return createMockSseResponse([
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c_list","type":"function","function":{"name":"list","arguments":"{}"}}]}}]}',
            'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
            "data: [DONE]"
          ])
        }
        if (step === 3) {
          // Model sees "Duplicate tool call skipped" and pivots to read + edit!
          return createMockSseResponse([
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c_read_note","type":"function","function":{"name":"read","arguments":"{\\"filePath\\":\\"note.txt\\"}"}}]}}]}',
            'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
            "data: [DONE]"
          ])
        }
        if (step === 4) {
          return createMockSseResponse([
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c_edit","type":"function","function":{"name":"edit","arguments":"{\\"filePath\\":\\"note.txt\\",\\"oldString\\":\\"before\\",\\"newString\\":\\"after\\"}"}}]}}]}',
            'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
            "data: [DONE]"
          ])
        }
        return createMockSseResponse([
          'data: {"choices":[{"delta":{"content":"Pivoted and updated note.txt."}}]}',
          'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
          "data: [DONE]"
        ])
      }

      const session = new ChatSession(
        endpoint,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        tmpDir
      )
      const events = Array.from(
        await Effect.runPromise(
          Stream.runCollect(session.streamTurn("Update note.txt to after", { fetchImpl: mockFetch }))
        )
      ) as Array<ChatTurnEvent>

      expect(step).toBe(5)
      expect(fs.readFileSync(path.join(tmpDir, "note.txt"), "utf8")).toBe("after\n")
      const done = events.find((e) => e._tag === "Done")
      expect(done?._tag === "Done" && done.text).toBe("Pivoted and updated note.txt.")
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
