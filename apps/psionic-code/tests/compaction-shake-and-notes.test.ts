import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  compactConversationWithDecision,
  compactForOverflowRecovery,
  estimateHistoryTokens,
  estimateTurnPromptTokensConservative,
  planProgressiveShakeCompaction,
  repairToolPairInvariants
} from "../src/chat/compaction.ts"
import {
  compactHistoryWithDecision,
  runTurnCompaction
} from "../src/chat/compactionCoordinator.ts"
import {
  CONTEXT_NOTES_OPEN_TAG,
  ContextNotesStore,
  MAX_CONTEXT_NOTES_BYTES,
  capContextNotesUtf8
} from "../src/chat/contextNotes.ts"
import { DEFAULT_DECISION_GATE_SETTINGS } from "../src/chat/decisionGate.ts"
import { ChatTurnEvent, type ChatEndpoint, type ChatMessage } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { createSessionTranscript, parseSessionFile } from "../src/chat/transcript.ts"
import { isCloudFeatureEnabled } from "../src/features.ts"
import type { WorkspaceTool } from "../src/tools/workspaceTools.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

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

function assertStrictToolPairing(messages: ReadonlyArray<ChatMessage>): void {
  let i = 0
  while (i < messages.length) {
    const m = messages[i]!
    if (m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0) {
      const expectedIds = m.toolCalls.map((tc) => tc.id)
      const actualIds: Array<string> = []
      let j = i + 1
      while (j < messages.length && messages[j]!.role === "tool") {
        actualIds.push(messages[j]!.toolCallId ?? "")
        j += 1
      }
      expect(actualIds).toEqual(expectedIds)
      i = j
      continue
    }
    expect(m.role).not.toBe("tool")
    i += 1
  }
}

describe("OMP-02 (#14885): Multi-Stage Deterministic Shake Compaction, Pinned ContextNotes & Model-Switch Pre-Trim", () => {
  it("compacts a 90K-token multi-turn transcript (Turn 1 Q&A + Turn 4 action prompt) to <= 45% budget in ONE pass with Turn 4 prompt & ContextNotes pinned before live rounds", () => {
    const budgetTokens = 128_000
    const targetTokens = Math.floor(0.45 * budgetTokens) // 57,600

    const turn1Question = "Explain how Psionic Code's PlanModal renders markdown steps."
    const turn4ActionPrompt = "ok build #14885 now, push to origin/main, and close the issue"
    const notesStore = new ContextNotesStore()
    notesStore.setNotes("Never edit main checkout; work in ../oa-omp-epic and run verify:purity.")
    notesStore.observeWorktree("/Users/dev/work/oa-omp-epic", "feat/omp-02")
    notesStore.observeUserPrompt(turn4ActionPrompt)
    notesStore.observeVerifiedCommand("pnpm --dir apps/psionic-code check", true)
    const notesBlock = notesStore.formatBlock()!
    expect(notesBlock).toContain(CONTEXT_NOTES_OPEN_TAG)

    const messages: Array<ChatMessage> = [
      { role: "system", content: `IMMUTABLE_SYSTEM_PROMPT\n${"rule_line ".repeat(400)}` },
      // Turn 1 Q&A (~12K tokens)
      { role: "user", content: turn1Question },
      {
        role: "assistant",
        content: "",
        reasoningContent: "thinking about PlanModal ".repeat(400),
        toolCalls: [{ id: "t1_read", name: "read", arguments: '{"filePath":"src/tui/planModal.ts"}' }]
      },
      {
        role: "tool",
        toolCallId: "t1_read",
        toolName: "read",
        content: `src/tui/planModal.ts (lines 1-400 of 400)\n${"export const planLine = 1;\n".repeat(1_400)}`
      },
      { role: "assistant", content: `PlanModal renders steps cleanly.\n${"explanation ".repeat(300)}` },
      // Turn 2 & Turn 3 exploratory chatter (~18K tokens)
      { role: "user", content: "What about compactionCoordinator.ts?" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "t2_read", name: "read", arguments: '{"filePath":"src/chat/compactionCoordinator.ts"}' }]
      },
      {
        role: "tool",
        toolCallId: "t2_read",
        toolName: "read",
        content: `src/chat/compactionCoordinator.ts (lines 1-600 of 1120)\n${"const coordinatorLine = true;\n".repeat(1_800)}`
      },
      { role: "assistant", content: "compactionCoordinator coordinates auto, reactive, and mid-turn compaction." },
      { role: "user", content: "Check transcript.ts too." },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "t3_read", name: "read", arguments: '{"filePath":"src/chat/transcript.ts"}' }]
      },
      {
        role: "tool",
        toolCallId: "t3_read",
        toolName: "read",
        content: `src/chat/transcript.ts (lines 1-500 of 4500)\n${"const transcriptLine = 42;\n".repeat(1_500)}`
      },
      { role: "assistant", content: "Checked transcript.ts." },
      // Active Turn 4 action prompt + 10 bulky tool rounds (~65K tokens -> total > 90K tokens!)
      { role: "user", content: turn4ActionPrompt }
    ]

    // Notice each of the 10 rounds in Turn 4 has ~22,500 chars (~6,400 tokens), so keeping 6 rounds
    // un-shaken would leave ~40K+ tokens, and if each had ~36,000 chars (~10,300 tokens), 6 rounds alone = 62K > 57.6K!
    // Use ~36,000 chars per round so fixed keepRecentRounds=6 would blow past 45% budget without progressive shake!
    for (let r = 1; r <= 9; r += 1) {
      messages.push(
        {
          role: "assistant",
          content: r === 3 ? "Editing compaction.ts to wire progressive shake." : "",
          reasoningContent: `round_${r}_reasoning `.repeat(250),
          toolCalls: [
            r === 3
              ? {
                  id: `t4_call_${r}`,
                  name: "edit",
                  arguments: '{"filePath":"src/chat/compaction.ts","oldString":"a","newString":"b"}'
                }
              : r === 5
                ? {
                    id: `t4_call_${r}`,
                    name: "bash",
                    arguments: '{"command":"pnpm --dir apps/psionic-code test:local"}'
                  }
                : {
                    id: `t4_call_${r}`,
                    name: "read",
                    arguments: `{"filePath":"src/chat/module_${r}.ts"}`
                  }
          ]
        },
        {
          role: "tool",
          toolCallId: `t4_call_${r}`,
          toolName: r === 3 ? "edit" : r === 5 ? "bash" : "read",
          content:
            r === 3
              ? "Updated src/chat/compaction.ts (1 replacement). Saved log to /tmp/oa-out-3.log"
              : r === 5
                ? `[exit 1 in 4.2s]\nFAIL tests/chat.test.ts > expected 45% budget\n${"stack_frame_line_for_test_run\n".repeat(1_150)}`
                : `src/chat/module_${r}.ts (lines 1-800 of 1600)\n${`export const mod_${r}_symbol = "payload_value";\n`.repeat(820)}`
        }
      )
    }

    const totalBeforeTokens = estimateTurnPromptTokensConservative(messages)
    expect(totalBeforeTokens).toBeGreaterThanOrEqual(90_000)

    const result = planProgressiveShakeCompaction(messages, {
      budgetTokens,
      targetTokens,
      keepRecentRounds: 6,
      protectActiveUserPrompt: true,
      activeUserPrompt: turn4ActionPrompt,
      contextNotesBlock: notesBlock,
      activeWorktree: "/Users/dev/work/oa-omp-epic"
    })

    expect(result.compacted).toBe(true)
    expect(result.afterTokens).toBeLessThanOrEqual(targetTokens)
    expect(result.savedTokens).toBeGreaterThanOrEqual(Math.floor(result.beforeTokens * 0.45))
    assertStrictToolPairing(result.compactedMessages)

    // Turn 4's verbatim prompt is pinned at index 0 (never Turn 1's obsolete PlanModal question!)
    expect(result.compactedMessages[0]?.role).toBe("user")
    expect(result.compactedMessages[0]?.content).toBe(turn4ActionPrompt)
    expect(result.compactedMessages[0]?.content).not.toContain(turn1Question)

    // Action ledger sits at index 1 with archived Turn 1..3 asks, edited files, commands, open errors, worktree, and spill path
    expect(result.compactedMessages[1]?.role).toBe("assistant")
    expect(result.compactedMessages[1]?.content).toContain("<mid_turn_compacted_ledger>")
    expect(result.compactedMessages[1]?.content).toContain("Active worktree: /Users/dev/work/oa-omp-epic")
    expect(result.compactedMessages[1]?.content).toContain(turn1Question)
    expect(result.compactedMessages[1]?.content).toContain("src/chat/compaction.ts (1 edit)")
    expect(result.compactedMessages[1]?.content).toContain("/tmp/oa-out-3.log")

    // Immediately before the live recent tool rounds (index 2), `<context_notes>` is pinned intact!
    const firstLiveToolAssistantIdx = result.compactedMessages.findIndex(
      (m) => m.role === "assistant" && (m.toolCalls?.length ?? 0) > 0
    )
    expect(firstLiveToolAssistantIdx).toBeGreaterThanOrEqual(3)
    const preLiveUserMsg = result.compactedMessages[firstLiveToolAssistantIdx - 1]
    expect(preLiveUserMsg?.role).toBe("user")
    expect(preLiveUserMsg?.content).toContain(CONTEXT_NOTES_OPEN_TAG)
    expect(preLiveUserMsg?.content).toContain("Never edit main checkout")
    expect(preLiveUserMsg?.content).toContain("/Users/dev/work/oa-omp-epic")
    expect(preLiveUserMsg?.content).toContain("#14885")
  })

  it("eliminates < 15% no-op Meta-attention compaction passes (20.8K -> 20.3K regression) by falling through to deterministic shake", async () => {
    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "local/pq4a"
    }

    // Build a ~21K-token history where every tool result mentions focus keywords ("psionic" + "compaction")
    // so heuristic meta-attention previously scored every group 2.6 (`keep_verbatim`) and saved < 3%!
    const focus = "psionic compaction budget"
    const history: Array<ChatMessage> = [
      { role: "user", content: "Inspect psionic compaction budget handling across modules" }
    ]
    for (let i = 1; i <= 8; i += 1) {
      history.push(
        {
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: `noop_call_${i}`,
              name: "read",
              arguments: `{"filePath":"src/chat/compaction_${i}.ts"}`
            }
          ]
        },
        {
          role: "tool",
          toolCallId: `noop_call_${i}`,
          toolName: "read",
          content: `// psionic compaction budget module ${i}\n${`export const psionicCompactionLine_${i} = true;\n`.repeat(220)}`
        }
      )
    }
    history.push(
      { role: "user", content: "Now fix psionic compaction budget thrashing" },
      { role: "assistant", content: "Ready to apply deterministic shake." }
    )

    const beforeTokens = estimateHistoryTokens(history)
    expect(beforeTokens).toBeGreaterThan(18_000)

    const compacted = await Effect.runPromise(
      compactConversationWithDecision(endpoint, undefined, history, {
        focus,
        keepRecentCount: 2,
        decisionSettings: { ...DEFAULT_DECISION_GATE_SETTINGS, enabled: false }
      })
    )

    const savedRatio = (compacted.beforeTokens - compacted.afterTokens) / compacted.beforeTokens
    expect(savedRatio).toBeGreaterThanOrEqual(0.25)
    expect(compacted.summary).toContain("Deterministic shake compaction")
    assertStrictToolPairing(compacted.compactedMessages)
  })

  it("proactively runs shake pre-trim when switching mid-session from google/gemini-4-neon to local/pq4a and completes the next turn cleanly without HTTP 400 or duplicate-tool thrashing", async () => {
    const tmp = makeTempDir("omp02-model-switch-")
    const neonEndpoint: ChatEndpoint = {
      provider: "openagents",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:9991/v1",
      model: "google/gemini-4-neon",
      contextLimit: 200_000
    }
    const pq4aMaxCtx = 16_384
    const pq4aEndpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "local/pq4a",
      contextLimit: pq4aMaxCtx
    }

    const bashTool: WorkspaceTool = {
      name: "bash",
      description: "Run shell command",
      origin: "builtin",
      parameters: {
        type: "object",
        properties: { command: { type: "string", description: "cmd" } },
        required: ["command"]
      },
      readOnly: false,
      concurrencySafe: false,
      destructive: false,
      isEnabled: () => true,
      isReadOnly: () => false,
      isConcurrencySafe: () => false,
      isDestructive: () => false,
      summarizeArgs: (raw) => raw.slice(0, 48),
      executeRaw: (raw) => {
        const parsed = JSON.parse(raw) as { command: string }
        return Effect.succeed({
          ok: true,
          preview: "exit 0",
          content: `[exit 0 in 12ms]\nOn branch main — clean working tree (${parsed.command})`
        })
      }
    }

    // Seed ~48K conservative tokens accumulated while on `google/gemini-4-neon` (including prior `ls` and `git status`)
    const initialHistory: Array<ChatMessage> = [
      { role: "user", content: "Survey the repository layout and git status before switching to local PQ4A." },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          { id: "neon_ls", name: "bash", arguments: '{"command":"ls -la"}' },
          { id: "neon_gs", name: "bash", arguments: '{"command":"git status --short"}' }
        ]
      },
      {
        role: "tool",
        toolCallId: "neon_ls",
        toolName: "bash",
        content: `[exit 0 in 8ms]\ntotal 32\ndrwxr-xr-x apps packages scripts\n${"file_entry_in_workspace_listing.ts\n".repeat(1_200)}`
      },
      {
        role: "tool",
        toolCallId: "neon_gs",
        toolName: "bash",
        content: `[exit 0 in 9ms]\nM apps/psionic-code/src/chat/compaction.ts\n${"verbose_diff_stat_line_output\n".repeat(1_200)}`
      }
    ]
    for (let i = 1; i <= 5; i += 1) {
      initialHistory.push(
        {
          role: "assistant",
          content: "",
          reasoningContent: `deep_neon_reasoning_${i} `.repeat(300),
          toolCalls: [{ id: `neon_read_${i}`, name: "bash", arguments: `{"command":"cat module_${i}.ts"}` }]
        },
        {
          role: "tool",
          toolCallId: `neon_read_${i}`,
          toolName: "bash",
          content: `[exit 0 in 5ms]\n${`export function heavyModuleFn_${i}() { return ${i}; }\n`.repeat(350)}`
        }
      )
    }
    initialHistory.push({
      role: "assistant",
      content: "Completed repository survey on Neon."
    })

    const seededTokens = estimateTurnPromptTokensConservative(initialHistory)
    expect(seededTokens).toBeGreaterThan(Math.floor(0.7 * pq4aMaxCtx))
    expect(seededTokens).toBeGreaterThan(40_000)

    const session = new ChatSession(
      neonEndpoint,
      "CONCISE_LOCAL_SYSTEM_PROMPT",
      [
        ...(isCloudFeatureEnabled()
          ? [
              {
                id: "google/gemini-4-neon",
                label: "Gemini 4 Neon",
                provider: "openagents",
                protocol: "openai" as const,
                baseUrl: neonEndpoint.baseUrl,
                status: "cloud" as const,
                contextLimit: 200_000
              }
            ]
          : []),
        {
          id: "local/pq4a",
          label: "PQ4A",
          provider: "psionic-pq4a",
          protocol: "openai",
          baseUrl: pq4aEndpoint.baseUrl,
          status: "live",
          contextLimit: pq4aMaxCtx
        }
      ],
      "local",
      undefined,
      [bashTool],
      tmp,
      undefined,
      {
        homeDir: tmp,
        enableSubagents: false,
        enableMemory: false,
        initialHistory,
        decisionSettings: { enabled: false },
        speculativeCompaction: { enabled: false }
      }
    )

    session.setContextNotes("Pinned task: finish #14885 verification on PQ4A without re-running ls.")

    // Switch via `/model local/pq4a`!
    const switchOut = session.handleInput("/model local/pq4a")
    expect(switchOut.kind).toBe("output")
    if (switchOut.kind === "output") {
      expect(switchOut.text).toContain("Switched to local/pq4a")
      expect(switchOut.text).toMatch(/Recalibrated context for local\/pq4a: .+ → .+ tok/)
    }

    const recal = session.getLastModelSwitchRecalibration()
    expect(recal?.recalibrated).toBe(true)
    expect(recal!.afterTokens).toBeLessThanOrEqual(Math.floor(0.45 * pq4aMaxCtx))

    // Next turn against strict `max_ctx` server that returns HTTP 400 if prompt > pq4aMaxCtx!
    let pq4aRequests = 0
    const turnEvents = Array.from(
      await Effect.runPromise(
        Stream.runCollect(
          session.streamTurn("Run final git rev-parse check and summarize.", {
            fetchImpl: async (input, init) => {
              const reqUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
              if (!reqUrl.endsWith("/chat/completions")) {
                return new Response("{}", { status: 200 })
              }
              pq4aRequests += 1
              const body = JSON.parse(String(init?.body ?? "{}")) as {
                readonly messages: ReadonlyArray<{ readonly role: string; readonly content?: string | null }>
              }
              const promptTok = estimateTurnPromptTokensConservative(
                body.messages.map((m) => ({
                  role: m.role as ChatMessage["role"],
                  content: typeof m.content === "string" ? m.content : ""
                }))
              )
              if (promptTok > pq4aMaxCtx) {
                return new Response(
                  JSON.stringify({ error: { message: `HTTP 400: prompt exceeds max_ctx (${promptTok} > ${pq4aMaxCtx})` } }),
                  { status: 400, headers: { "content-type": "application/json" } }
                )
              }
              const joinedPayload = body.messages.map((m) => m.content ?? "").join("\n")
              // Executed-command ledger & ContextNotes are both visible to PQ4A!
              expect(joinedPayload).toContain("ls -la")
              expect(joinedPayload).toContain("git status --short")
              expect(joinedPayload).toContain("finish #14885 verification on PQ4A")

              if (pq4aRequests === 1) {
                return createMockSseResponse([
                  `data: ${JSON.stringify({
                    choices: [
                      {
                        delta: {
                          tool_calls: [
                            {
                              index: 0,
                              id: "pq4a_c1",
                              type: "function",
                              function: { name: "bash", arguments: '{"command":"git rev-parse --short HEAD"}' }
                            }
                          ]
                        },
                        finish_reason: "tool_calls"
                      }
                    ],
                    usage: { prompt_tokens: promptTok, completion_tokens: 24 }
                  })}`,
                  "data: [DONE]"
                ])
              }
              return createMockSseResponse([
                `data: ${JSON.stringify({
                  choices: [{ delta: { content: "Verified cleanly on PQ4A." }, finish_reason: "stop" }],
                  usage: { prompt_tokens: promptTok, completion_tokens: 12 }
                })}`,
                "data: [DONE]"
              ])
            }
          })
        )
      )
    )

    expect(pq4aRequests).toBe(2)
    const done = turnEvents.find(ChatTurnEvent.guards.Done)
    expect(done?.text).toBe("Verified cleanly on PQ4A.")
  })

  it("preserves ContextNotes across /notes, /compact, mid-turn auto-compaction, reactive overflow recovery, and JSONL --resume", async () => {
    const tmp = makeTempDir("omp02-notes-survival-")
    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "local/pq4a"
    }

    const transcript = createSessionTranscript({
      cwd: tmp,
      endpoint,
      homeDir: tmp,
      sessionId: "notes-resume-test"
    })!

    const session = new ChatSession(
      endpoint,
      "SYSTEM_NOTES_TEST",
      [],
      "local",
      undefined,
      [],
      tmp,
      transcript,
      {
        homeDir: tmp,
        enableSubagents: false,
        enableMemory: false,
        decisionSettings: { enabled: false },
        speculativeCompaction: { enabled: false }
      }
    )

    // 1. Set & append via `/notes` slash command + verify UTF-8 byte cap helper
    const setRes = session.handleInput("/notes set Worktree: /Users/dev/work/oa-omp-epic")
    expect(setRes.kind === "output" && setRes.text).toContain("Updated pinned context notes")
    const addRes = session.handleInput("/notes add Must keep verify:purity at 0 violations")
    expect(addRes.kind === "output" && addRes.text).toContain("Appended to pinned context notes")
    const showRes = session.handleInput("/notes show")
    expect(showRes.kind === "output" && showRes.text).toContain("Must keep verify:purity at 0 violations")

    const hugeEmoji = "🚀🔥✨".repeat(3_000)
    const cappedUtf8 = capContextNotesUtf8(hugeEmoji, MAX_CONTEXT_NOTES_BYTES)
    expect(Buffer.byteLength(cappedUtf8, "utf8")).toBeLessThanOrEqual(MAX_CONTEXT_NOTES_BYTES)
    expect(cappedUtf8.includes("\uFFFD")).toBe(false)

    // Seed multi-turn history and run `/compact` (`compactHistoryWithDecision`)
    await Effect.runPromise(
      Stream.runCollect(
        session.streamTurn("Implement #14885 context notes persistence", {
          fetchImpl: async (input) => {
            const reqUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
            if (!reqUrl.endsWith("/chat/completions")) return new Response("{}", { status: 200 })
            return createMockSseResponse([
              `data: ${JSON.stringify({
                choices: [{ delta: { content: "Implemented initial persistence." }, finish_reason: "stop" }],
                usage: { prompt_tokens: 400, completion_tokens: 20 }
              })}`,
              "data: [DONE]"
            ])
          }
        })
      )
    )

    // 2. Manual `/compact` preserves `<context_notes>`
    await Effect.runPromise(
      compactHistoryWithDecision((session as unknown as { getCompactionHostState: () => import("../src/chat/compactionCoordinator.ts").CompactionHostState }).getCompactionHostState(), "preserve state", {
        fetchImpl: async () =>
          createMockSseResponse([
            `data: ${JSON.stringify({
              choices: [{ delta: { content: "Summary: initial persistence implemented." }, finish_reason: "stop" }]
            })}`,
            "data: [DONE]"
          ])
      })
    )
    const afterManualHistory = session.getHistory().map((m) => m.content).join("\n")
    expect(afterManualHistory).toContain(CONTEXT_NOTES_OPEN_TAG)
    expect(afterManualHistory).toContain("Must keep verify:purity at 0 violations")

    // 3. Reactive overflow recovery (`attempt = 1, 2, 3`) preserves `<context_notes>` + executed-command ledger
    const overflowInput: Array<ChatMessage> = [
      ...session.getHistory(),
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "ov_bash_1", name: "bash", arguments: '{"command":"git status --short"}' }]
      },
      {
        role: "tool",
        toolCallId: "ov_bash_1",
        toolName: "bash",
        content: `[exit 0 in 10ms]\nM src/chat/contextNotes.ts\n${"line\n".repeat(400)}`
      },
      { role: "user", content: "Continue after overflow" }
    ]
    for (const attempt of [1, 2, 3]) {
      const rec = compactForOverflowRecovery(overflowInput, {
        systemContent: "SYSTEM_NOTES_TEST",
        userPrompt: "Continue after overflow",
        attempt
      })
      const joined = rec.compactedMessages.map((m) => m.content).join("\n")
      expect(joined).toContain(CONTEXT_NOTES_OPEN_TAG)
      expect(joined).toContain("Must keep verify:purity at 0 violations")
      expect(joined).toContain("git status --short")
    }

    // Also verify `runTurnCompaction("reactive_compact")` via coordinator
    const compHost = (session as unknown as {
      getCompactionHostState: () => import("../src/chat/compactionCoordinator.ts").CompactionHostState
    }).getCompactionHostState()
    const turnMsgs: Array<ChatMessage> = [{ role: "system", content: "SYSTEM_NOTES_TEST" }, ...overflowInput]
    const reactiveStep = await Effect.runPromise(
      runTurnCompaction(
        compHost,
        {
          turnId: "turn_ov" as import("../src/contracts/ids.ts").TurnId,
          userPrompt: "Continue after overflow",
          activeTurnEndpoint: endpoint,
          activeDecisionEndpoint: undefined,
          turnMessages: turnMsgs,
          newHistoryEntries: [],
          executedCalls: new Set(),
          zeroMatchQueries: new Map(),
          exhaustiveUnfilteredGreps: new Map(),
          resetUsageCounters: () => {},
          fetchImpl: undefined,
          signal: undefined
        },
        "reactive_compact",
        true,
        2
      )
    )
    expect(reactiveStep.compacted).toBe(true)
    expect(turnMsgs.map((m) => m.content).join("\n")).toContain("Must keep verify:purity at 0 violations")

    // 4. Flush JSONL transcript, parse with `parseSessionFile`, and restore into a fresh `ChatSession` (`--resume`)
    transcript.flushSync()
    const loaded = parseSessionFile(transcript.filePath)
    expect(loaded).toBeDefined()
    expect(loaded?.contextNotes?.version).toBe(1)
    expect(loaded?.contextNotes?.text).toContain("Must keep verify:purity at 0 violations")

    const resumedSession = new ChatSession(
      endpoint,
      "SYSTEM_NOTES_TEST",
      [],
      "local",
      undefined,
      [],
      tmp,
      undefined,
      {
        homeDir: tmp,
        enableSubagents: false,
        enableMemory: false
      }
    )
    resumedSession.restoreLoadedSession(loaded!)
    expect(resumedSession.getContextNotes()).toContain("Must keep verify:purity at 0 violations")
    expect(resumedSession.getHistory().map((m) => m.content).join("\n")).toContain(CONTEXT_NOTES_OPEN_TAG)
  })

  propTest(
    "PBT: planProgressiveShakeCompaction preserves strict tool-pair invariants, active prompt, and monotonic token reduction across random multi-turn shapes",
    property(
      gen.array(
        gen.record({
          kind: gen.constantFrom("user", "assistant", "read_round", "bash_round", "edit_round"),
          repeatLines: gen.int({ min: 5, max: 140 }),
          hasReasoning: gen.bool()
        }),
        { minLength: 4, maxLength: 18 }
      ),
      gen.int({ min: 1, max: 5 }),
      gen.bool(),
      (steps, keepRecentRounds, withNotes) => {
        const activePrompt = "ACTIVE_PBT_OBJECTIVE_DO_NOT_DROP"
        const notesBlock = withNotes
          ? '<context_notes version="1" updated_at="2026-12-19T00:00:00Z">\n- Pinned PBT note\n</context_notes>'
          : undefined
        const msgs: Array<ChatMessage> = [{ role: "system", content: "PBT_SYSTEM" }]
        let callSeq = 0
        for (const [idx, s] of steps.entries()) {
          if (s.kind === "user") {
            msgs.push({ role: "user", content: `Prior user message ${idx}` })
          } else if (s.kind === "assistant") {
            msgs.push({
              role: "assistant",
              content: `Assistant prose ${idx}`,
              ...(s.hasReasoning ? { reasoningContent: "thought ".repeat(40) } : {})
            })
          } else {
            callSeq += 1
            const toolName =
              s.kind === "read_round" ? "read" : s.kind === "bash_round" ? "bash" : "edit"
            const args =
              toolName === "bash"
                ? `{"command":"echo round_${callSeq}"}`
                : `{"filePath":"src/f_${callSeq}.ts"}`
            msgs.push(
              {
                role: "assistant",
                content: "",
                ...(s.hasReasoning ? { reasoningContent: "reasoning ".repeat(60) } : {}),
                toolCalls: [{ id: `pbt_tc_${callSeq}`, name: toolName, arguments: args }]
              },
              {
                role: "tool",
                toolCallId: `pbt_tc_${callSeq}`,
                toolName,
                content:
                  toolName === "bash"
                    ? `[exit 0 in 5ms]\n${`out_${callSeq}_line\n`.repeat(s.repeatLines)}`
                    : `src/f_${callSeq}.ts (lines 1-${s.repeatLines} of 500)\n${`code_line_${callSeq}\n`.repeat(s.repeatLines)}`
              }
            )
          }
        }
        msgs.push({ role: "user", content: activePrompt })
        callSeq += 1
        msgs.push(
          {
            role: "assistant",
            content: "",
            toolCalls: [{ id: `pbt_tc_${callSeq}`, name: "read", arguments: '{"filePath":"src/live.ts"}' }]
          },
          {
            role: "tool",
            toolCallId: `pbt_tc_${callSeq}`,
            toolName: "read",
            content: `src/live.ts (lines 1-20 of 20)\n${"live_tail_line\n".repeat(20)}`
          }
        )

        const before = estimateTurnPromptTokensConservative(msgs)
        const target = Math.max(256, Math.floor(before * 0.45))
        const res = planProgressiveShakeCompaction(msgs, {
          targetTokens: target,
          keepRecentRounds,
          protectActiveUserPrompt: true,
          activeUserPrompt: activePrompt,
          contextNotesBlock: notesBlock
        })

        const repairedCheck = repairToolPairInvariants(res.compactedMessages)
        expect(res.compactedMessages).toEqual(repairedCheck)
        assertStrictToolPairing(res.compactedMessages)
        expect(res.afterTokens).toBeLessThanOrEqual(res.beforeTokens)

        const allContent = res.compactedMessages.map((m) => m.content).join("\n")
        expect(allContent).toContain(activePrompt)
        if (res.compacted && notesBlock) {
          expect(allContent).toContain("<context_notes")
          expect(allContent).toContain("Pinned PBT note")
        }
      }
    )
  )
})
