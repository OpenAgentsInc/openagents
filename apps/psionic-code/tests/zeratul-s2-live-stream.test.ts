import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { type SubagentSessionLike } from "@openagentsinc/agent/psionic-engine/subagent/index.ts"
import { savePersistedDayToDayState } from "@openagentsinc/agent/psionic-engine/zeratul/daytodayProfile.ts"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import type { OpenAgentsStoredAuth } from "../src/auth/openagentsAuth.ts"
import { ChatSession } from "../src/chat/session.ts"
import { makeToolCallId, makeTurnId } from "../src/contracts/ids.ts"
import { isCloudFeatureEnabled } from "../src/features.ts"
import {
  ChatTurnEvent,
  createDefaultWorkspaceTools,
  createSubagentTool,
  type ChatEndpoint,
  type ChatMessage
} from "../src/index.ts"
import {
  hasAlreadyStreamedDirectS2Answer,
  maybeRunZeratulProactiveEscalationEffect
} from "../src/systemone/zeratulEscalation.ts"

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeNeonSseResponse(chunks: ReadonlyArray<Record<string, unknown>>): Response {
  const lines = [
    ...chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`),
    "data: [DONE]\n\n"
  ].join("")
  return new Response(lines, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Zeratul S2 live streaming & no duplicate direct-answer dump", () => {
  it("streams ReasoningDelta, inner ToolCallStart/Progress/Result, and token-by-token Delta BEFORE outer agent ToolCallResult and zeratul:escalate_done", async () => {
    const cwd = makeTempDir("psionic-s2-live-unit-")
    const emitted: Array<ChatTurnEvent> = []
    const cloudEnabled = isCloudFeatureEnabled()
    const specialistModel = cloudEnabled ? "google/gemini-4-neon" : "local/pq4a"
    const s2Endpoint: ChatEndpoint = cloudEnabled
      ? {
          provider: "openagents",
          protocol: "openai",
          baseUrl: "https://openagents.com/api/v1",
          model: specialistModel
        }
      : {
          provider: "psionic-qwen4",
          protocol: "openai",
          baseUrl: "http://127.0.0.1:9999/v1",
          model: specialistModel
        }

    const finalAnswer =
      "Architecture audit complete: `sessionTurnDriver.ts` delegates S2 escalations to `zeratulEscalation.ts`, which now streams every event live."

    const s2ChildSession: SubagentSessionLike = {
      streamTurn: () =>
        Stream.fromIterable([
          ChatTurnEvent.cases.ReasoningDelta.make({ text: "Round 1: locating source files..." }),
          // Pre-tool chatter in round 1 — must NOT pollute streamedDirectAnswerText!
          ChatTurnEvent.cases.Delta.make({ text: "Checking src/app.ts first." }),
          ChatTurnEvent.cases.ToolCallStart.make({
            id: makeToolCallId("s2_read_1"),
            name: "read",
            summary: "src/app.ts"
          }),
          ChatTurnEvent.cases.ToolCallProgress.make({
            id: makeToolCallId("s2_read_1"),
            name: "read",
            detail: "reading 80 lines"
          }),
          ChatTurnEvent.cases.ToolCallResult.make({
            id: makeToolCallId("s2_read_1"),
            name: "read",
            summary: "src/app.ts",
            preview: "80 lines",
            ok: true,
            durationMs: 18
          }),
          ChatTurnEvent.cases.ReasoningDelta.make({ text: "Round 2: drafting final audit..." }),
          ChatTurnEvent.cases.Delta.make({ text: "Architecture audit complete: " }),
          ChatTurnEvent.cases.Delta.make({
            text: "`sessionTurnDriver.ts` delegates S2 escalations to `zeratulEscalation.ts`, which now streams every event live."
          }),
          ChatTurnEvent.cases.Done.make({
            text: finalAnswer,
            reasoning: "",
            usage: { inputTokens: 160, outputTokens: 45 }
          })
        ])
    }

    const delegationHost: any = {
      store: {
        getEffective: () => ({
          policy: {
            defaults: {
              escalateHarness: {
                harness: "psionic-cloud",
                model: specialistModel,
                effort: "high"
              }
            },
            guardrails: {
              allowPaidCredits: true,
              allowExternalHarness: false,
              maxSessionSpendUsd: 5
            }
          }
        })
      },
      getSessionSpentUsd: () => 0.02,
      recordSubagentSpendUsd: () => {},
      lookupExternalSessionId: () => undefined,
      rememberExternalSessionId: () => {},
      dispatchSubagent: () =>
        Effect.succeed({
          ok: true as const,
          session: s2ChildSession,
          harness: "psionic-cloud",
          model: specialistModel,
          effort: "high" as const,
          billingSource: "openagents-credits"
        })
    }

    const agentTool = createSubagentTool({
      getEndpoint: () => s2Endpoint,
      getCatalog: () => [],
      getCloudAuth: () =>
        cloudEnabled
          ? ({
              origin: "https://openagents.com",
              accessToken: "oa_test_s2_live",
              email: "test@openagents.com"
            } as any)
          : undefined,
      getMode: () => (cloudEnabled ? "cloud" : "local"),
      getBaseTools: () => [],
      getCwd: () => cwd,
      getDepth: () => 0,
      delegationHost,
      createChildSession: () => s2ChildSession
    })

    const preparedRound: any = {
      prep: { routeDecision: { action: "escalate" }, statusSummary: "s2", s1LatencyMs: 1, fallback: false },
      selectedTools: [],
      chatMessages: [],
      recommendedEffort: "high"
    }

    const nextRound = await Effect.runPromise(
      maybeRunZeratulProactiveEscalationEffect({
        host: {
          depth: 0,
          homeDir: cwd,
          getDelegationHost: () => delegationHost,
          contentReplacementState: { markSeenToolCallId: () => {} }
        } as any,
        controller: {
          getSystem2Escalations: () => 0,
          evaluateProactiveSystem2EscalationEffect: () =>
            Effect.succeed({
              trigger: "proactive_daytoday_neon",
              reason: "Read-only architecture audit",
              scrubbedBrief: "Audit src/app.ts",
              recommendedTier: "neon",
              recommendedEffort: "high",
              latencyMs: 3
            }),
          recordAbortedSystem2SpendUsd: () => {},
          recordSystem2EscalationOutcomeEffect: () => Effect.void
        } as any,
        zeratulHooks: { prepareRoundEffect: () => Effect.succeed(preparedRound) } as any,
        zeratulRound: preparedRound,
        round: 0,
        turnNumber: 1,
        turnId: makeTurnId("turn_s2_live_1"),
        wireTools: [],
        toolMap: new Map([["agent", agentTool]]),
        deferredCandidatePool: [],
        toolContext: { cwd, sessionId: "sess_s2_live" as any, agentId: "main" as any } as any,
        turnMessages: [{ role: "user", content: "Audit src/app.ts" }] as Array<ChatMessage>,
        newHistoryEntries: [],
        usedToolCallIds: new Set<string>(),
        turnStartedAtMs: Date.now(),
        emitChat: (ev) => {
          emitted.push(ev)
        }
      })
    )

    expect(nextRound).toBeDefined()
    expect(nextRound?.streamedDirectAnswerText).toBe(finalAnswer)
    expect(hasAlreadyStreamedDirectS2Answer(nextRound?.streamedDirectAnswerText, finalAnswer)).toBe(true)
    expect(hasAlreadyStreamedDirectS2Answer(undefined, finalAnswer)).toBe(false)

    const outerStartIdx = emitted.findIndex((e) => e._tag === "ToolCallStart" && e.name === "agent")
    const outerResultIdx = emitted.findIndex((e) => e._tag === "ToolCallResult" && e.name === "agent")
    const escalateDoneIdx = emitted.findIndex(
      (e) => e._tag === "SystemOneNotice" && e.component === "zeratul:escalate_done"
    )
    expect(outerStartIdx).toBeGreaterThanOrEqual(0)
    expect(outerResultIdx).toBeGreaterThan(outerStartIdx)
    expect(escalateDoneIdx).toBeGreaterThan(outerResultIdx)

    const between = emitted.slice(outerStartIdx + 1, outerResultIdx)
    const reasoningEvents = between.filter((e) => e._tag === "ReasoningDelta")
    const innerReadStart = between.find((e) => e._tag === "ToolCallStart" && e.name === "read")
    const innerReadProgress = between.find((e) => e._tag === "ToolCallProgress" && e.name === "read")
    const innerReadResult = between.find((e) => e._tag === "ToolCallResult" && e.name === "read")
    const deltaEvents = between.filter((e) => e._tag === "Delta")

    expect(reasoningEvents.length).toBe(2)
    expect(innerReadStart).toBeDefined()
    expect(innerReadProgress).toBeDefined()
    expect(innerReadResult).toBeDefined()
    if (innerReadStart?._tag === "ToolCallStart" && innerReadResult?._tag === "ToolCallResult") {
      expect(String(innerReadStart.id)).toContain("_s2_s2_read_1")
      expect(String(innerReadResult.id)).toBe(String(innerReadStart.id))
    }
    expect(deltaEvents.map((e) => (e._tag === "Delta" ? e.text : ""))).toEqual([
      "Checking src/app.ts first.",
      "Architecture audit complete: ",
      "`sessionTurnDriver.ts` delegates S2 escalations to `zeratulEscalation.ts`, which now streams every event live."
    ])
  })

  it.skipIf(!isCloudFeatureEnabled())(
    "sessionTurnDriver streams S2 Neon live without duplicating final Delta, and still falls back when S2 does not stream Delta",
    async () => {
      const cwd = makeTempDir("psionic-s2-driver-cwd-")
      const homeDir = makeTempDir("psionic-s2-driver-home-")
      fs.writeFileSync(path.join(cwd, "README.md"), "# Zeratul S2 Live Stream Verification\n", "utf8")
      savePersistedDayToDayState({ profile: "max-speed", budgetUsd: 25 }, { homeDir })

      const auth: OpenAgentsStoredAuth = {
        origin: "https://openagents.com",
        accountId: "acct_s2_live",
        email: "test@openagents.com",
        label: "Test",
        accessToken: "oa_at_s2_live_test",
        authKind: "api-key"
      }
      const parentEndpoint: ChatEndpoint = {
        provider: "psionic-qwen4",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a",
        executionStrategy: "zeratul-crafted"
      }

      const runCase = async (mode: "streaming" | "non_streaming") => {
        const session = new ChatSession(
          parentEndpoint,
          undefined,
          [],
          "auto",
          auth,
          createDefaultWorkspaceTools(),
          cwd,
          undefined,
          {
            homeDir,
            permissionMode: "bypassPermissions",
            bare: true,
            loadSettingsPermissions: false,
            loadSettingsHooks: false,
            enableMemory: false,
            watchSkills: false,
            headless: true,
            toolSurfaceMode: "all"
          }
        )
        const delegationHost = session.getDelegationHost()!
        delegationHost.store.update(
          "session",
          {
            defaults: {
              escalateHarness: {
                harness: "psionic-cloud",
                model: "google/gemini-4-neon",
                effort: "high"
              }
            },
            guardrails: {
              allowPaidCredits: true,
              allowExternalHarness: false,
              maxSessionSpendUsd: 10
            }
          },
          { updatedBy: "user" }
        )

        const fullAnswer =
          "Comprehensive architecture audit of README.md completed cleanly with zero modifications and verified live streaming behavior."

        if (mode === "non_streaming") {
          const origDispatch = delegationHost.dispatchSubagent.bind(delegationHost)
          ;(delegationHost as any).dispatchSubagent = (req: any) =>
            origDispatch(req).pipe(
              Effect.map((res: any) =>
                res.ok
                  ? {
                      ...res,
                      session: {
                        streamTurn: () =>
                          Stream.fromIterable([
                            ChatTurnEvent.cases.Done.make({
                              text: fullAnswer,
                              reasoning: "",
                              usage: { inputTokens: 80, outputTokens: 25 }
                            })
                          ])
                      } satisfies SubagentSessionLike
                    }
                  : res
              )
            )
        }

        let neonRound = 0
        const mockFetch: typeof fetch = async (input) => {
          const url = String(input)
          if (url.endsWith("/api/auth/me")) {
            return new Response(
              JSON.stringify({ authenticated: true, usd_credits_micros: 25_000_000 }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          if (url.includes("127.0.0.1:8094") || url.includes("127.0.0.1:8095")) {
            return new Response("offline", { status: 503 })
          }
          if (url.includes("openagents.com/api/v1")) {
            neonRound += 1
            if (neonRound === 1) {
              return makeNeonSseResponse([
                {
                  choices: [
                    {
                      index: 0,
                      delta: {
                        reasoning_content: "Inspecting README.md before summarizing."
                      },
                      finish_reason: null
                    }
                  ]
                },
                {
                  choices: [
                    {
                      index: 0,
                      delta: {
                        tool_calls: [
                          {
                            index: 0,
                            id: "call_neon_read_1",
                            type: "function",
                            function: {
                              name: "read",
                              arguments: JSON.stringify({ filePath: "README.md" })
                            }
                          }
                        ]
                      },
                      finish_reason: null
                    }
                  ]
                },
                {
                  choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
                  usage: { prompt_tokens: 120, completion_tokens: 24, total_tokens: 144 }
                }
              ])
            }
            return makeNeonSseResponse([
              {
                choices: [
                  {
                    index: 0,
                    delta: {
                      reasoning_content: "README.md verified; writing final audit."
                    },
                    finish_reason: null
                  }
                ]
              },
              {
                choices: [
                  {
                    index: 0,
                    delta: {
                      content: "Comprehensive architecture audit of README.md completed cleanly "
                    },
                    finish_reason: null
                  }
                ]
              },
              {
                choices: [
                  {
                    index: 0,
                    delta: {
                      content: "with zero modifications and verified live streaming behavior."
                    },
                    finish_reason: null
                  }
                ]
              },
              {
                choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
                usage: { prompt_tokens: 180, completion_tokens: 30, total_tokens: 210 }
              }
            ])
          }
          throw new Error(`Unexpected fetch URL in S2 direct-answer test: ${url}`)
        }

        const events: Array<ChatTurnEvent> = []
        await Effect.runPromise(
          session
            .streamTurn(
              "Perform a read-only architecture audit of apps/psionic-code/src/systemone/zeratulEscalation.ts and apps/psionic-code/src/chat/turn/sessionTurnDriver.ts and explain the live streaming flow in detail. Do not modify any files.",
              { fetchImpl: mockFetch }
            )
            .pipe(
              Stream.runForEach((ev) =>
                Effect.sync(() => {
                  events.push(ev)
                })
              )
            )
        )
        return { events, fullAnswer }
      }

      // Case A: S2 streams ReasoningDelta + inner read tool + token-by-token Delta -> NO duplicate Delta after escalate_done!
      const streamed = await runCase("streaming")
      const aStart = streamed.events.findIndex((e) => e._tag === "ToolCallStart" && e.name === "agent")
      const aResult = streamed.events.findIndex((e) => e._tag === "ToolCallResult" && e.name === "agent")
      const aEscDone = streamed.events.findIndex(
        (e) => e._tag === "SystemOneNotice" && e.component === "zeratul:escalate_done"
      )
      expect(aStart).toBeGreaterThanOrEqual(0)
      expect(aResult).toBeGreaterThan(aStart)
      expect(aEscDone).toBeGreaterThan(aResult)

      const betweenA = streamed.events.slice(aStart + 1, aResult)
      expect(betweenA.some((e) => e._tag === "ReasoningDelta")).toBe(true)
      expect(betweenA.some((e) => e._tag === "ToolCallStart" && e.name === "read")).toBe(true)
      expect(betweenA.some((e) => e._tag === "ToolCallResult" && e.name === "read")).toBe(true)
      expect(betweenA.filter((e) => e._tag === "Delta").length).toBe(2)

      const deltasAfterEscDoneA = streamed.events.slice(aEscDone + 1).filter((e) => e._tag === "Delta")
      expect(deltasAfterEscDoneA).toHaveLength(0)

      const allDeltaTextA = streamed.events
        .filter((e): e is Extract<ChatTurnEvent, { readonly _tag: "Delta" }> => e._tag === "Delta")
        .map((e) => e.text)
        .join("")
      expect(allDeltaTextA).toBe(streamed.fullAnswer)

      const doneA = streamed.events.find((e) => e._tag === "Done")
      expect(doneA?._tag === "Done" ? doneA.text : "").toBe(streamed.fullAnswer)

      // Case B: Non-streaming S2 harness emits only Done -> fallback still emits Delta once after escalate_done!
      const nonStreamed = await runCase("non_streaming")
      const bEscDone = nonStreamed.events.findIndex(
        (e) => e._tag === "SystemOneNotice" && e.component === "zeratul:escalate_done"
      )
      expect(bEscDone).toBeGreaterThanOrEqual(0)
      const deltasAfterEscDoneB = nonStreamed.events
        .slice(bEscDone + 1)
        .filter((e): e is Extract<ChatTurnEvent, { readonly _tag: "Delta" }> => e._tag === "Delta")
      expect(deltasAfterEscDoneB).toHaveLength(1)
      expect(deltasAfterEscDoneB[0]?.text).toBe(nonStreamed.fullAnswer)
    }
  )
})
