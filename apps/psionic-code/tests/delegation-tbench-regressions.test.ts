import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  ZeratulWorkingMemory,
  compileZeratulRoundContext,
  selectToolsForZeratulPhase
} from "@openagentsinc/agent/psionic-engine/zeratul/index.ts"
import { cloudCapabilities } from "#capabilities/cloud"
import type { OpenAgentsStoredAuth } from "../src/auth/openagentsAuth.ts"
import { createPsionicCloudHarnessAdapter } from "../src/chat/harnesses/psionicCloudHarness.ts"
import {
  invalidatePsionicPrewarmKey,
  isPsionicPrefixWarmed,
  prewarmPsionicQwen4Prefix,
  streamChatTurn,
  type ChatEndpoint,
  type ChatTurnEvent
} from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { createDefaultWorkspaceTools, toWireToolDefinitions } from "../src/tools/workspaceTools.ts"

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe("Terminal-Bench delegation & Gemini streaming regressions", () => {
  it("disambiguates parallel OpenAI-compat SSE tool calls that reuse index 0 with distinct ids", async () => {
    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "qwen4-35b-a3b"
    }

    const sseBody = [
      `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_gemini_1",
                  type: "function",
                  function: { name: "read", arguments: "{\"filePath\":\"/app/a.sql\"}" }
                }
              ]
            }
          }
        ]
      })}`,
      "",
      `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_gemini_2",
                  type: "function",
                  function: { name: "bash", arguments: "{\"command\":\"ls -la\"}" }
                }
              ]
            }
          }
        ]
      })}`,
      "",
      `data: ${JSON.stringify({ choices: [{ finish_reason: "tool_calls", delta: {} }] })}`,
      "",
      "data: [DONE]",
      ""
    ].join("\n")

    const mockFetch: typeof fetch = async () =>
      new Response(sseBody, {
        status: 200,
        headers: { "content-type": "text/event-stream" }
      })

    const events: Array<ChatTurnEvent> = []
    await Effect.runPromise(
      streamChatTurn(endpoint, [{ role: "user", content: "Inspect workspace" }], {
        fetchImpl: mockFetch
      }).pipe(
        Stream.runForEach((ev) =>
          Effect.sync(() => {
            events.push(ev)
          })
        )
      )
    )

    const done = events.find((e) => e._tag === "Done")
    expect(done?._tag).toBe("Done")
    if (done?._tag === "Done") {
      const calls = done.toolCalls ?? []
      expect(calls).toHaveLength(2)
      expect(calls[0]?.id).toBe("call_gemini_1")
      expect(calls[0]?.name).toBe("read")
      expect(JSON.parse(calls[0]?.arguments ?? "")).toEqual({ filePath: "/app/a.sql" })
      expect(calls[1]?.id).toBe("call_gemini_2")
      expect(calls[1]?.name).toBe("bash")
      expect(JSON.parse(calls[1]?.arguments ?? "")).toEqual({ command: "ls -la" })
    }
  })

  it("uses dynamic getFetchImpl() in PsionicCloudHarness.probeAvailability()", async () => {
    if (!cloudCapabilities.cloudEnabled) return
    const auth: OpenAgentsStoredAuth = {
      origin: "https://openagents.com",
      accountId: "acct_dynamic_fetch",
      email: "bench@openagents.com",
      label: "Bench",
      accessToken: "oa_at_dynamic_fetch",
      authKind: "api-key"
    }
    let probedUrl = ""
    const dynamicFetch: typeof fetch = async (url) => {
      probedUrl = String(url)
      return new Response(
        JSON.stringify({ authenticated: true, usd_credits_micros: 7_500_000 }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    const adapter = createPsionicCloudHarnessAdapter({
      getCloudAuth: () => auth,
      getMode: () => "auto",
      getParentReasoningEffort: () => "low",
      getDefaultSubagentEffort: () => undefined,
      getActiveDispatchRequest: () => undefined,
      getFetchImpl: () => dynamicFetch
    })

    const availability = await Effect.runPromise(adapter.probeAvailability())
    expect(probedUrl).toBe("https://openagents.com/api/auth/me")
    expect(availability.ready).toBe(true)
    expect(availability.creditsRemainingUsd).toBeCloseTo(7.5, 4)
  })

  it("propagates containerBinding and container system-prompt block to spawned child subagents", async () => {
    const tmpDir = makeTempDir("psi-container-subagent-")
    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "qwen4-35b-a3b"
    }
    const parent = new ChatSession(
      endpoint,
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      tmpDir,
      undefined,
      {
        homeDir: tmpDir,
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

    parent.bindContainer({
      containerName: "oa-tb-test-container",
      dockerBin: "/usr/local/bin/docker",
      dockerHost: null,
      containerWorkdir: "/app",
      hostMirrorDir: tmpDir,
      launcherDir: tmpDir,
      taskSlug: "db-wal-recovery"
    })

    let childSystemPrompt = ""
    let callIdx = 0
    const mockFetch: typeof fetch = async (_url, init) => {
      callIdx += 1
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
      }
      if (callIdx === 1) {
        // Parent turn 1: delegate to a subagent
        const sse = [
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_sub_1",
                      type: "function",
                      function: {
                        name: "agent",
                        arguments: JSON.stringify({
                          description: "Inspect container",
                          prompt: "Say READY",
                          subagent_type: "general"
                        })
                      }
                    }
                  ]
                }
              }
            ]
          })}`,
          "",
          `data: ${JSON.stringify({ choices: [{ finish_reason: "tool_calls", delta: {} }] })}`,
          "",
          "data: [DONE]",
          ""
        ].join("\n")
        return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })
      }
      if (callIdx === 2) {
        // Child subagent turn 1: capture its resolved system prompt
        const sysMsg = (body.messages ?? []).find((m) => m.role === "system")
        childSystemPrompt = typeof sysMsg?.content === "string" ? sysMsg.content : ""
        const sse = [
          `data: ${JSON.stringify({ choices: [{ delta: { content: "READY" } }] })}`,
          "",
          `data: ${JSON.stringify({ choices: [{ finish_reason: "stop", delta: {} }] })}`,
          "",
          "data: [DONE]",
          ""
        ].join("\n")
        return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })
      }
      // Parent turn 2: finish
      const sse = [
        `data: ${JSON.stringify({ choices: [{ delta: { content: "DONE" } }] })}`,
        "",
        `data: ${JSON.stringify({ choices: [{ finish_reason: "stop", delta: {} }] })}`,
        "",
        "data: [DONE]",
        ""
      ].join("\n")
      return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })
    }

    await Effect.runPromise(
      parent
        .streamTurn("Delegate to a subagent", { fetchImpl: mockFetch })
        .pipe(Stream.runDrain)
    )

    const childRecords = parent.getSubagentRegistry().listAll()
    expect(childRecords).toHaveLength(1)
    const childSession = childRecords[0]?.session as ChatSession
    expect(childSession.getContainerBinding()?.containerName).toBe("oa-tb-test-container")
    expect(childSystemPrompt).toContain("[Active Terminal-Bench Container]")
    expect(childSystemPrompt).toContain("oa-tb-test-container")
    expect(childSystemPrompt).toContain("db-wal-recovery")

    parent.unbindContainer()
    parent.close()
  })

  propTest(
    "@anomaly/tear property: PsionicCloudHarness preserves exact Google GA list USD across completed rounds when outer timeout aborts a multi-round Neon subagent mid-turn",
    property(
      gen.int({ min: 1, max: 5 }),
      gen.int({ min: 2_000, max: 40_000 }),
      gen.int({ min: 0, max: 80 }),
      gen.int({ min: 100, max: 4_000 }),
      async (completedRounds, inputPerRound, cachedPct, outputPerRound) => {
        if (!cloudCapabilities.cloudEnabled) return
        const cachedPerRound = Math.floor((inputPerRound * cachedPct) / 100)
        const auth: OpenAgentsStoredAuth = {
          origin: "https://openagents.com",
          accountId: "acct_abort_pbt",
          email: "bench@openagents.com",
          label: "Bench",
          accessToken: "oa_at_abort_pbt",
          authKind: "api-key"
        }

        let liveInput = 0
        let liveCached = 0
        let liveOutput = 0
        const abortCtrl = new AbortController()

        const mockChildSession = {
          getExportStats: () => ({
            turns: 0,
            totalInputTokens: liveInput,
            totalOutputTokens: liveOutput
          }),
          getCachedInputTokens: () => liveCached,
          streamTurn: (_prompt: string, opts?: { readonly signal?: AbortSignal | undefined }) =>
            Stream.unwrap(
              Effect.sync(() => {
                const events: Array<ChatTurnEvent> = []
                for (let r = 0; r < completedRounds; r += 1) {
                  liveInput += inputPerRound
                  liveCached += cachedPerRound
                  liveOutput += outputPerRound
                  events.push({
                    _tag: "ToolCallStart",
                    id: `call_r${r}` as never,
                    turnId: "turn_child" as never,
                    name: "bash",
                    summary: `round ${r}`,
                    rawArgs: "{\"command\":\"true\"}"
                  })
                  events.push({
                    _tag: "ToolCallResult",
                    id: `call_r${r}` as never,
                    turnId: "turn_child" as never,
                    name: "bash",
                    summary: `round ${r}`,
                    preview: "ok",
                    ok: true,
                    durationMs: 5
                  })
                }
                const completedStream = Stream.fromIterable(events)
                const abortedRound = Stream.fromEffect(
                  Effect.sync(() => {
                    abortCtrl.abort()
                    if (opts?.signal?.aborted) {
                      throw new Error("The operation was aborted")
                    }
                    throw new Error("The operation was aborted")
                  }).pipe(Effect.catchCause(() => Effect.fail({ message: "The operation was aborted" })))
                )
                return Stream.concat(completedStream, abortedRound)
              })
            )
        }

        const adapter = createPsionicCloudHarnessAdapter({
          getCloudAuth: () => auth,
          getMode: () => "auto",
          getParentReasoningEffort: () => "low",
          getDefaultSubagentEffort: () => "low",
          getActiveDispatchRequest: () =>
            ({
              requestedEffort: "low",
              createCloudChildSession: () => mockChildSession
            }) as never
        })

        const created = await Effect.runPromise(
          adapter.createSession({
            subagentId: "sub_pbt_abort" as never,
            description: "Abort spend PBT",
            prompt: "Solve hard layout task",
            target: { harness: "psionic-cloud", model: "google/gemini-4-neon", effort: "low" },
            subagentType: "general",
            cwd: "/tmp",
            permissionMode: "bypassPermissions",
            maxTurns: 20
          })
        )

        await Effect.runPromise(
          created.session
            .streamTurn("Solve hard layout task", { signal: abortCtrl.signal })
            .pipe(
              Stream.runDrain,
              Effect.catch(() => Effect.void)
            )
        )

        const expectedInput = completedRounds * inputPerRound
        const expectedCached = completedRounds * cachedPerRound
        const expectedUncached = expectedInput - expectedCached
        const expectedOutput = completedRounds * outputPerRound
        // Google GA On-Demand list rates for google/gemini-4-neon: $3.00 / $0.15 / $15.00 per 1M
        const expectedUsd =
          (expectedUncached / 1_000_000) * 3.0 +
          (expectedCached / 1_000_000) * 0.15 +
          (expectedOutput / 1_000_000) * 15.0

        const totals = created.session.getCloudUsageTotals?.()
        expect(totals).toBeDefined()
        expect(totals?.inputTokens).toBe(expectedInput)
        expect(totals?.cachedInputTokens).toBe(expectedCached)
        expect(totals?.outputTokens).toBe(expectedOutput)
        expect(totals?.listCostUsd).toBeGreaterThan(0)
        expect(totals?.listCostUsd ?? 0).toBeCloseTo(expectedUsd, 8)
        expect(created.getEstimatedUsd?.() ?? 0).toBeCloseTo(expectedUsd, 8)
      }
    )
  )

  it("flushes real multi-round ChatSession Neon subagent spend on outer AbortSignal timeout so subagent cost is never $0", async () => {
    if (!cloudCapabilities.cloudEnabled) return
    const tmpDir = makeTempDir("psi-aborted-neon-subagent-")
    const auth: OpenAgentsStoredAuth = {
      origin: "https://openagents.com",
      accountId: "acct_real_abort",
      email: "bench@openagents.com",
      label: "Bench",
      accessToken: "oa_at_real_abort",
      authKind: "api-key"
    }
    const parentEndpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "local/pq4a"
    }
    const parent = new ChatSession(
      parentEndpoint,
      undefined,
      [],
      "auto",
      auth,
      createDefaultWorkspaceTools(),
      tmpDir,
      undefined,
      {
        homeDir: tmpDir,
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
    const delegationHost = parent.getDelegationHost()!
    delegationHost.store.update(
      "session",
      {
        guardrails: { allowPaidCredits: true, allowExternalHarness: true, maxSessionSpendUsd: 5 }
      },
      { updatedBy: "user" }
    )

    const outerAbort = new AbortController()
    let neonModelCalls = 0
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.endsWith("/api/auth/me")) {
        return new Response(
          JSON.stringify({ authenticated: true, usd_credits_micros: 25_000_000 }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url.includes("127.0.0.1:8093")) {
        const sse = [
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_escalate_1",
                      type: "function",
                      function: {
                        name: "agent",
                        arguments: JSON.stringify({
                          description: "Neon specialist",
                          prompt: "Run echo check then inspect",
                          subagent_type: "general",
                          harness: "psionic-cloud",
                          model: "google/gemini-4-neon"
                        })
                      }
                    }
                  ]
                }
              }
            ]
          })}`,
          "",
          `data: ${JSON.stringify({ choices: [{ finish_reason: "tool_calls", delta: {} }] })}`,
          "",
          "data: [DONE]",
          ""
        ].join("\n")
        return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })
      }
      neonModelCalls += 1
      if (neonModelCalls === 1) {
        // Round 1 of Neon subagent completes cleanly with 50k input (20k cached) + 2k output tokens
        const sse = [
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_neon_r1",
                      type: "function",
                      function: {
                        name: "bash",
                        arguments: JSON.stringify({ command: "echo round1_ok" })
                      }
                    }
                  ]
                }
              }
            ]
          })}`,
          "",
          `data: ${JSON.stringify({
            choices: [{ finish_reason: "tool_calls", delta: {} }],
            usage: {
              prompt_tokens: 50_000,
              completion_tokens: 2_000,
              prompt_tokens_details: { cached_tokens: 20_000 }
            }
          })}`,
          "",
          "data: [DONE]",
          ""
        ].join("\n")
        return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })
      }
      // Round 2 of Neon subagent hits outer 420s trial timeout!
      outerAbort.abort()
      if (init?.signal?.aborted) {
        throw new DOMException("The operation was aborted.", "AbortError")
      }
      throw new DOMException("The operation was aborted.", "AbortError")
    }

    await Effect.runPromise(
      parent
        .streamTurn("Solve layout task", { fetchImpl: mockFetch, signal: outerAbort.signal })
        .pipe(
          Stream.runDrain,
          Effect.catch(() => Effect.void)
        )
    )
    await parent.disposeTasks()

    // Expected GA list USD for Round 1: 30k * $3/1M ($0.09) + 20k * $0.15/1M ($0.003) + 2k * $15/1M ($0.03) = $0.123
    const expectedRound1Usd = 0.09 + 0.003 + 0.03
    const subs = parent.getSubagentRegistry().listAll()
    expect(subs).toHaveLength(1)
    const cloudTotals = subs[0]?.session?.getCloudUsageTotals?.()
    expect(cloudTotals?.inputTokens).toBe(50_000)
    expect(cloudTotals?.cachedInputTokens).toBe(20_000)
    expect(cloudTotals?.outputTokens).toBe(2_000)
    expect(cloudTotals?.listCostUsd ?? 0).toBeCloseTo(expectedRound1Usd, 6)
    expect(subs[0]?.estimatedUsd ?? 0).toBeCloseTo(expectedRound1Usd, 6)
    expect(delegationHost.getSessionSpentUsd()).toBeCloseTo(expectedRound1Usd, 6)
    parent.close()
  })

  it("keeps Zeratul wire tools & stableTaskUserPrefix invariant across rounds and supports Tier-2 userPrefixMessage prewarm + invalidation", async () => {
    const baseWireTools = toWireToolDefinitions(createDefaultWorkspaceTools())
    const wireTools = [
      ...baseWireTools,
      {
        name: "todo_write",
        description: "Track todos",
        parameters: { type: "object" as const, properties: {}, required: [] }
      },
      {
        name: "agent",
        description: "Delegate subtask",
        parameters: { type: "object" as const, properties: {}, required: [] }
      }
    ]
    const fastTools = selectToolsForZeratulPhase(wireTools, { route: "FAST_LOCAL" })
    const deepTools = selectToolsForZeratulPhase(wireTools, { route: "DEEP_FRONTIER" })
    expect(deepTools.map((t) => t.name)).toEqual(fastTools.map((t) => t.name))

    const structuredPrompt = [
      "[Terminal-Bench Practice Environment]",
      "Task Instruction:",
      "Implement /app/solver.py and pass all checks.",
      "",
      "[Step-0 Container Snapshot]",
      "```",
      "OS: Linux\nWorkdir: /app\nFiles:\n" + "line\n".repeat(120),
      "```"
    ].join("\n")
    const wm = new ZeratulWorkingMemory(structuredPrompt)
    const r0 = compileZeratulRoundContext({ memory: wm, route: "THINK_LOCAL", roundIndex: 0, cwd: "/app" })
    const r4 = compileZeratulRoundContext({ memory: wm, route: "DEEP_FRONTIER", roundIndex: 4, cwd: "/app" })
    expect(r0.messages).toHaveLength(2)
    expect(r4.messages).toHaveLength(2)
    expect(r0.stableTaskUserPrefix.length).toBeGreaterThan(40)
    expect(r4.stableTaskUserPrefix).toBe(r0.stableTaskUserPrefix)

    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:18993/v1",
      model: "psionic/zeratul",
      executionStrategy: "zeratul-crafted"
    }
    const bodies: Array<Record<string, unknown>> = []
    const mockFetch: typeof fetch = async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>)
      return new Response(JSON.stringify({ status: "ok" }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }
    const strictOpts = {
      reasoningEffort: "medium" as const,
      userPrefixMessage: r0.stableTaskUserPrefix
    }
    await prewarmPsionicQwen4Prefix(endpoint, r0.systemPrompt, fastTools, mockFetch, 0, strictOpts)
    expect(bodies).toHaveLength(1)
    expect(bodies[0]?.model).toBe("local/pq4a")
    expect(bodies[0]?.system_only).toBe(false)
    expect((bodies[0]?.messages as Array<{ role: string }>).map((m) => m.role)).toEqual([
      "system",
      "user"
    ])
    expect(
      isPsionicPrefixWarmed(endpoint.baseUrl, endpoint.model, r0.systemPrompt, fastTools, strictOpts)
    ).toBe(true)

    invalidatePsionicPrewarmKey(
      endpoint.baseUrl,
      endpoint.model,
      r0.systemPrompt,
      fastTools,
      strictOpts
    )
    expect(
      isPsionicPrefixWarmed(endpoint.baseUrl, endpoint.model, r0.systemPrompt, fastTools, strictOpts)
    ).toBe(false)
  })
})
