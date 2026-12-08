import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  AGENT_Q_MODEL_OPTION_ID,
  OpenAgentsEngine,
  Qwen4XmlToolDfa,
  appendExperimentLedgerEntry,
  buildThinkingCapCarryForwardCue,
  checkWriteChunkCeiling,
  compileQwen4XmlToolsGbnf,
  normalizeAgentQQwen4RequestBody,
  resolveThinkingBudgetForAttempt,
  shouldUseAgentQQwen4Backend,
  verifyBitExactReplay,
  wrapResponseWithThinkingCap,
  type QReplayTrajectoryFixture,
  type QThinkingCapHitReceipt
} from "../src/index.ts"

describe("Phase Q1 — Qwen4 Engine Controls, Thinking Cap, XML DFA & Deterministic Replay", () => {
  it("steps thinking-cap budgets (512 -> 256 -> 128) and truncates runaway SSE reasoning streams", async () => {
    const step0 = resolveThinkingBudgetForAttempt(0)
    const step1 = resolveThinkingBudgetForAttempt(1)
    const step2 = resolveThinkingBudgetForAttempt(2)
    expect(step0.maxThinkingTokens).toBe(512)
    expect(step1.maxThinkingTokens).toBe(256)
    expect(step2.maxThinkingTokens).toBe(0)
    expect(step2.reasoningEffort).toBe("off")

    const encoder = new TextEncoder()
    let hitReceipt: QThinkingCapHitReceipt | null = null
    const sseBody = new ReadableStream<Uint8Array>({
      start(ctrl) {
        for (let i = 0; i < 12; i += 1) {
          const chunk = {
            id: "chatcmpl-spiral-1",
            object: "chat.completion.chunk",
            created: 1796515200,
            model: "qwen4-35b-a3b",
            choices: [
              {
                index: 0,
                delta: {
                  reasoning_content: "Wait let me reconsider every single offset again and again. "
                },
                finish_reason: null
              }
            ]
          }
          ctrl.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`))
        }
        ctrl.close()
      }
    })

    const rawRes = new Response(sseBody, {
      status: 200,
      headers: { "content-type": "text/event-stream; charset=utf-8" }
    })
    const wrapped = wrapResponseWithThinkingCap(rawRes, {
      maxThinkingTokens: 48,
      attemptIndex: 0,
      sessionId: "ses_q1_cap",
      onBudgetHit: (r) => {
        hitReceipt = r
      }
    })

    const text = await wrapped.text()
    expect(hitReceipt).not.toBeNull()
    expect(hitReceipt!.estimatedReasoningTokens).toBeGreaterThanOrEqual(48)
    expect(text).toContain("Agent Q thinking budget reached")
    expect(text).toContain("data: [DONE]")

    const cue = buildThinkingCapCarryForwardCue(hitReceipt!.truncatedDraft, 256)
    expect(cue).toContain("<thinking_cap_carry_forward>")
    expect(cue).toContain("capped at 256 tokens")
  })

  it("compiles GBNF grammar and validates Qwen4 XML tool calls + chunked write ceilings via DFA", () => {
    const tools = [
      {
        type: "function",
        function: {
          name: "edit",
          parameters: {
            type: "object",
            required: ["filePath", "oldString", "newString"],
            properties: {
              filePath: { type: "string" },
              oldString: { type: "string" },
              newString: { type: "string" },
              replaceAll: { type: "boolean" }
            }
          }
        }
      },
      {
        type: "function",
        function: {
          name: "write",
          parameters: {
            type: "object",
            required: ["filePath", "content"],
            properties: {
              filePath: { type: "string" },
              content: { type: "string" }
            }
          }
        }
      }
    ]

    const gbnf = compileQwen4XmlToolsGbnf(tools, {
      classEModules: ["oa-exec-diff-verify", "oa-exec-json-schema"]
    })
    expect(gbnf).toContain(`"<function=edit>\\n"`)
    expect(gbnf).toContain(`exec-call ::= "<exec_call module="`)
    expect(gbnf).toContain(`"oa-exec-diff-verify"`)

    const dfa = new Qwen4XmlToolDfa(tools)
    const validStream = [
      "Updating handler:",
      "<tool_call>",
      "<function=edit>",
      "<parameter=filePath>",
      "src/handler.py",
      "</parameter>",
      "<parameter=oldString>",
      "return x",
      "</parameter>",
      "<parameter=newString>",
      "return min(x, 5000)",
      "</parameter>",
      "<parameter=replaceAll>",
      "false",
      "</parameter>",
      "</function>",
      "</tool_call>"
    ].join("\n")

    const parsed = dfa.parseStreamContent(validStream)
    expect(parsed.accepts).toBe(true)
    expect(parsed.syntaxErrorCount).toBe(0)
    expect(parsed.calls).toHaveLength(1)
    expect(parsed.calls[0]?.name).toBe("edit")
    expect(parsed.calls[0]?.arguments).toEqual({
      filePath: "src/handler.py",
      oldString: "return x",
      newString: "return min(x, 5000)",
      replaceAll: false
    })

    const badStream = [
      "<tool_call>",
      "<function=hallucinated_tool>",
      "<parameter=foo>",
      "bar",
      "</parameter>",
      "</function>",
      "</tool_call>"
    ].join("\n")
    const badParsed = dfa.parseStreamContent(badStream)
    expect(badParsed.accepts).toBe(false)
    expect(badParsed.calls[0]?.violations).toContain("unknown_tool:hallucinated_tool")

    const hugeWrite = Array.from({ length: 260 }, (_, i) => `line ${i}`).join("\n")
    const chunkCheck = checkWriteChunkCeiling("write", { filePath: "big.md", content: hugeWrite })
    expect(chunkCheck.ok).toBe(false)
    expect(chunkCheck.lineCount).toBe(260)
  })

  it("normalizes Agent Q Qwen4 payloads for 100% Snapshot B cache immutability", () => {
    expect(shouldUseAgentQQwen4Backend({})).toBe(false)
    expect(shouldUseAgentQQwen4Backend({ mode: "scaffold" })).toBe(false)
    expect(
      shouldUseAgentQQwen4Backend({ ensureQwen4ServerBaseUrl: async () => "http://127.0.0.1:8093/v1" })
    ).toBe(true)

    const norm = normalizeAgentQQwen4RequestBody(
      { model: "agent-q", messages: [{ role: "user", content: "hi" }], stream: true },
      { reasoningEffort: "low" }
    )
    expect(norm["model"]).toBe("qwen4-35b-a3b")
    expect(norm["temperature"]).toBe(0)
    expect(norm["repeat_penalty"]).toBe(1)
    expect(norm["cache_prompt"]).toBe(true)
    expect(norm["preserve_thinking"]).toBe(true)
    expect(norm["reasoning_effort"]).toBe("low")
  })

  it("replays multi-step Agent Q tool trajectories bit-identically in <45s and logs experiment ledger", async () => {
    const fixture: QReplayTrajectoryFixture = {
      schema: "ATIF-v1.8",
      trajectoryId: "q1-replay-read-verify",
      prompt: "Read greeting.txt and reply with its exact uppercase text.",
      steps: [
        {
          reasoningContent: "Read greeting.txt first.",
          toolCalls: [{ id: "call_r1", name: "read", arguments: { filePath: "greeting.txt" } }],
          finishReason: "tool_calls"
        },
        {
          reasoningContent: "File says hello q.",
          content: "HELLO Q",
          finishReason: "stop"
        }
      ]
    }

    const report = await verifyBitExactReplay(fixture, async (baseUrl) => {
      const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-q1-replay-"))
      fs.writeFileSync(path.join(workDir, "greeting.txt"), "hello q\n", "utf8")
      const collected: Array<{ readonly kind: string; readonly text?: string }> = []
      const engine = new OpenAgentsEngine({
        cwd: workDir,
        configDir: path.join(workDir, ".cfg"),
        databasePath: ":memory:",
        requireAuth: true,
        agentQ: {
          mode: "psionic-qwen4",
          ensureQwen4ServerBaseUrl: async () => baseUrl,
          enablePrefixPrewarm: true
        },
        onEvent: (ev) => {
          if (ev.kind === "reply") {
            collected.push({ kind: "reply", text: ev.text })
          } else if (ev.kind === "view") {
            collected.push({ kind: "view", text: path.basename(ev.path) })
          } else if (ev.kind === "ended") {
            collected.push({ kind: "ended", text: ev.ending })
          }
        }
      })
      try {
        await engine.start()
        await engine.sendPrompt(fixture.prompt, { model: AGENT_Q_MODEL_OPTION_ID })
        await engine.waitForIdle()
      } finally {
        await engine.close()
        fs.rmSync(workDir, { recursive: true, force: true })
      }
      return collected
    })

    expect(report.bitIdentical).toBe(true)
    expect(report.digestRun1).toBe(report.digestRun2)
    expect(report.withinSubMinuteGate).toBe(true)
    expect(report.wallMs).toBeLessThan(15_000)

    const tmpLedger = path.join(os.tmpdir(), `oa-q1-ledger-${Date.now()}.jsonl`)
    appendExperimentLedgerEntry(tmpLedger, {
      timestamp: new Date().toISOString(),
      phase: "Q1",
      hypothesis: "Bit-exact sub-minute ATIF-v1.8 replay harness",
      changedSurface: "packages/agent/src/q/replay/replayFixture.ts",
      passAt1: 1,
      turns: 2,
      tAgentSec: Math.round((report.wallMs / 1000) * 100) / 100,
      tSetupSec: 0,
      costUsd: 0,
      innerLoopDelta: "bitIdentical=true",
      holdoutVerdict: "promoted",
      committedOrRolledBack: "committed"
    })
    const lines = fs.readFileSync(tmpLedger, "utf8").trim().split("\n")
    expect(lines).toHaveLength(1)
    fs.rmSync(tmpLedger, { force: true })
  }, 25_000)

  it("seamlessly continues in-stream with reasoning_effort=off when thinking budget is reached (#14486)", async () => {
    const encoder = new TextEncoder()
    let hitReceipt: QThinkingCapHitReceipt | null = null
    let cleanFinishCalled = false
    let continuationCueReceived = ""

    const runawayThinkingSse = new ReadableStream<Uint8Array>({
      start(ctrl) {
        for (let i = 0; i < 10; i += 1) {
          ctrl.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({
                id: "chatcmpl-runaway-1",
                object: "chat.completion.chunk",
                created: 1796702143,
                model: "qwen4-35b-a3b",
                choices: [
                  {
                    index: 0,
                    delta: {
                      ...(i === 0 ? { role: "assistant" } : {}),
                      reasoning_content:
                        "Key findings: 1. Header drawing is in windowChrome.ts and app-shell.css (#000000 surface). "
                    },
                    finish_reason: null
                  }
                ]
              })}\n\n`
            )
          )
        }
        ctrl.close()
      }
    })

    const rawRes = new Response(runawayThinkingSse, {
      status: 200,
      headers: { "content-type": "text/event-stream; charset=utf-8" }
    })

    const wrapped = wrapResponseWithThinkingCap(rawRes, {
      maxThinkingTokens: 48,
      attemptIndex: 0,
      sessionId: "ses_14486_cont",
      onBudgetHit: (r) => {
        hitReceipt = r
      },
      onCleanFinish: () => {
        cleanFinishCalled = true
      },
      continueAfterCap: async (receipt) => {
        continuationCueReceived = buildThinkingCapCarryForwardCue(receipt.truncatedDraft, 0)
        const contSse = new ReadableStream<Uint8Array>({
          start(ctrl) {
            // Initial role-only frame (should be stripped so downstream sees 1 clean stream)
            ctrl.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  id: "chatcmpl-cont-2",
                  object: "chat.completion.chunk",
                  created: 1796702144,
                  model: "qwen4-35b-a3b",
                  choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }]
                })}\n\n`
              )
            )
            ctrl.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  id: "chatcmpl-cont-2",
                  object: "chat.completion.chunk",
                  created: 1796702144,
                  model: "qwen4-35b-a3b",
                  choices: [
                    {
                      index: 0,
                      delta: {
                        content:
                          "The Linux desktop header is configured in `windowChrome.ts` and styled in `app-shell.css`."
                      },
                      finish_reason: null
                    }
                  ]
                })}\n\n`
              )
            )
            ctrl.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  id: "chatcmpl-cont-2",
                  object: "chat.completion.chunk",
                  created: 1796702144,
                  model: "qwen4-35b-a3b",
                  choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
                  usage: {
                    prompt_tokens: 1200,
                    completion_tokens: 18,
                    total_tokens: 1218,
                    completion_tokens_details: { reasoning_tokens: 0 }
                  }
                })}\n\n`
              )
            )
            ctrl.enqueue(encoder.encode("data: [DONE]\n\n"))
            ctrl.close()
          }
        })
        return new Response(contSse, {
          status: 200,
          headers: { "content-type": "text/event-stream; charset=utf-8" }
        })
      }
    })

    const fullSse = await wrapped.text()
    expect(hitReceipt).not.toBeNull()
    expect(cleanFinishCalled).toBe(false)
    expect(continuationCueReceived).toContain("reasoning_effort=off")
    expect(continuationCueReceived).toContain("windowChrome.ts")
    // Zero placeholder pollution in visible content!
    expect(fullSse).not.toContain("Agent Q thinking budget reached")
    // Real continuation answer streamed cleanly in the same turn!
    expect(fullSse).toContain(
      "The Linux desktop header is configured in `windowChrome.ts` and styled in `app-shell.css`."
    )
    expect(fullSse).toContain('"finish_reason":"stop"')
    expect(fullSse).toContain("data: [DONE]")

    // Verify usage merged capped reasoning tokens + continuation completion tokens
    const usageChunks = fullSse
      .split("\n\n")
      .map((ev) => ev.trim())
      .filter((ev) => ev.startsWith("data:") && ev !== "data: [DONE]")
      .map((ev) => JSON.parse(ev.slice(5).trim()) as Record<string, unknown>)
      .filter((obj) => obj["usage"] !== undefined)
    expect(usageChunks).toHaveLength(1)
    const usage = usageChunks[0]!["usage"] as Record<string, unknown>
    const details = usage["completion_tokens_details"] as Record<string, unknown>
    expect(details["reasoning_tokens"]).toBe(hitReceipt!.estimatedReasoningTokens)
    expect(usage["completion_tokens"]).toBe(18 + hitReceipt!.estimatedReasoningTokens)
  })
})
