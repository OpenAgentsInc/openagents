import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  compilePsionicEngineLayer,
  ProviderRoundStreamEvent,
  TurnLoopService,
  ZeratulTurnController,
  ZeratulWorkingMemory
} from "@openagentsinc/agent/psionic-engine/index.ts"
import {
  ChatSession,
  ChatTurnEvent,
  createDefaultWorkspaceTools,
  createSessionTranscript,
  createSubagentTool,
  parseSessionFile,
  type ChatEndpoint,
  type RoundUsageTranscriptEntry,
  type SubagentSidechainMeta
} from "../src/index.ts"

const mockCloudLikeEndpoint: ChatEndpoint = {
  provider: "openagents",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:19999/v1",
  model: "google/gemini-4-neon"
}

function makeSseResponse(chunks: ReadonlyArray<string>): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of chunks) {
        controller.enqueue(encoder.encode(`data: ${line}\n\n`))
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"))
      controller.close()
    }
  })
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

async function loadChatForensicsTools(): Promise<
  ReadonlyMap<string, (args: Record<string, unknown>) => Promise<Record<string, unknown>>>
> {
  const modPath = path.resolve(
    import.meta.dirname,
    "../plugins/first-party/oa-chat-forensics/mods/index.js"
  )
  const imported = (await import(pathToFileURL(modPath).href)) as {
    readonly default: (api: {
      readonly tools: Record<string, unknown>
      readonly registerTool: (def: {
        readonly name: string
        readonly execute: (args: Record<string, unknown>) => Promise<Record<string, unknown>>
      }) => void
    }) => void
  }
  const registered = new Map<
    string,
    (args: Record<string, unknown>) => Promise<Record<string, unknown>>
  >()
  imported.default({
    tools: {},
    registerTool(def) {
      registered.set(def.name, def.execute)
    }
  })
  return registered
}

describe("Issue #15154 — Per-round subagent KV-cache forensics, S2 batching contracts, and oa-chat-forensics", () => {
  it("records per-round KV-cache usage in subagents/agent-*.jsonl and aggregate cache stats in agent-*.meta.json", async () => {
    const homeDir = makeTempDir("psionic-15154-home-")
    const workDir = makeTempDir("psionic-15154-work-")
    fs.writeFileSync(path.join(workDir, "alpha.ts"), "export const alpha = 42\n", "utf8")
    fs.writeFileSync(path.join(workDir, "beta.ts"), "export const beta = 99\n", "utf8")

    const parentTranscript = createSessionTranscript({
      cwd: workDir,
      endpoint: mockCloudLikeEndpoint,
      homeDir,
      sessionId: "parent-15154"
    })
    expect(parentTranscript).toBeDefined()
    parentTranscript!.recordUserPrompt(1, "Audit alpha.ts and beta.ts")
    parentTranscript!.flushSync()

    let roundCalls = 0
    const fetchImpl: typeof fetch = async () => {
      roundCalls += 1
      if (roundCalls === 1) {
        // Round 1: 2 parallel tool calls (batched)
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_r1_a",
                      type: "function",
                      function: {
                        name: "read",
                        arguments: JSON.stringify({ filePath: path.join(workDir, "alpha.ts") })
                      }
                    },
                    {
                      index: 1,
                      id: "call_r1_b",
                      type: "function",
                      function: {
                        name: "grep",
                        arguments: JSON.stringify({ pattern: "beta", path: workDir })
                      }
                    }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ],
            usage: {
              prompt_tokens: 40_000,
              completion_tokens: 300,
              prompt_tokens_details: { cached_tokens: 10_000 }
            }
          })
        ])
      }
      if (roundCalls === 2) {
        // Round 2: 1 sequential single-tool call
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_r2_a",
                      type: "function",
                      function: {
                        name: "read",
                        arguments: JSON.stringify({ filePath: path.join(workDir, "beta.ts") })
                      }
                    }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ],
            usage: {
              prompt_tokens: 44_000,
              completion_tokens: 250,
              prompt_tokens_details: { cached_tokens: 38_000 }
            }
          })
        ])
      }
      // Round 3: final synthesis
      return makeSseResponse([
        JSON.stringify({
          choices: [
            {
              delta: { content: "Verified alpha=42 and beta=99 across alpha.ts and beta.ts." },
              finish_reason: "stop"
            }
          ],
          usage: {
            prompt_tokens: 46_000,
            completion_tokens: 200,
            prompt_tokens_details: { cached_tokens: 42_000 }
          }
        })
      ])
    }

    const childSessions: Array<ChatSession> = []
    let capturedSidechainPath: string | undefined
    const subTool = createSubagentTool({
      getEndpoint: () => mockCloudLikeEndpoint,
      getCatalog: () => [],
      getMode: () => "auto",
      getBaseTools: () => createDefaultWorkspaceTools(),
      getCwd: () => workDir,
      getHomeDir: () => homeDir,
      getDepth: () => 0,
      getParentTranscript: () => parentTranscript,
      onSubagentStop: (info) =>
        Effect.sync(() => {
          capturedSidechainPath = info.sidechainPath
        }),
      createChildSession: (input) => {
        const child = new ChatSession(
          input.endpoint,
          input.systemPrompt,
          input.catalog,
          input.mode,
          undefined,
          input.tools,
          input.cwd,
          input.transcript,
          {
            homeDir,
            reasoningEffort: input.reasoningEffort,
            permissionMode: input.permissionMode,
            maxToolRounds: input.maxToolRounds,
            depth: input.depth
          }
        )
        childSessions.push(child)
        return child
      }
    })

    try {
      const out = await Effect.runPromise(
        subTool.executeWithHooks(
          JSON.stringify({
            description: "Inspect alpha and beta",
            prompt: "Inspect alpha.ts and beta.ts and summarize values.",
            subagent_type: "explore"
          }),
          { cwd: workDir, sessionId: "parent-15154", agentId: "root" },
          { fetchImpl }
        )
      )

      expect(out.ok).toBe(true)
      expect(out.content).toContain('input_tokens="130000"')
      expect(out.content).toContain('cached_tokens="90000"')
      expect(out.content).toContain('cache_hit_pct="69.2"')
      expect(capturedSidechainPath).toBeDefined()

      const jsonlRaw = fs.readFileSync(capturedSidechainPath!, "utf8")
      const lines = jsonlRaw
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as Record<string, unknown>)
      const roundUsageLines = lines.filter((r) => r["type"] === "round_usage")
      expect(roundUsageLines).toHaveLength(3)
      expect(roundUsageLines[0]).toMatchObject({
        type: "round_usage",
        turn: 1,
        round: 1,
        inputTokens: 40_000,
        cachedInputTokens: 10_000,
        outputTokens: 300,
        cacheHitPct: 25
      })
      expect(roundUsageLines[1]).toMatchObject({
        type: "round_usage",
        turn: 1,
        round: 2,
        inputTokens: 44_000,
        cachedInputTokens: 38_000,
        outputTokens: 250,
        cacheHitPct: 86.4
      })
      expect(roundUsageLines[2]).toMatchObject({
        type: "round_usage",
        turn: 1,
        round: 3,
        inputTokens: 46_000,
        cachedInputTokens: 42_000,
        outputTokens: 200,
        cacheHitPct: 91.3
      })

      const metaPath = capturedSidechainPath!.replace(/\.jsonl$/, ".meta.json")
      const meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as SubagentSidechainMeta
      expect(meta.inputTokens).toBe(130_000)
      expect(meta.cachedInputTokens).toBe(90_000)
      expect(meta.outputTokens).toBe(750)
      expect(meta.cacheHitPct).toBe(69.2)
      expect(meta.midTurnCompacts).toBe(0)

      // parseSessionFile must stay backward-compatible and never double-count round_usage tokens
      const parsed = parseSessionFile(capturedSidechainPath!)
      expect(parsed).toBeDefined()
      expect(parsed!.totalInputTokens).toBe(130_000)
      expect(parsed!.totalOutputTokens).toBe(750)

      // Feed the REAL generated sidechain JSONL directly into oa-chat-forensics
      const forensicsTools = await loadChatForensicsTools()
      const scan = forensicsTools.get("forensics_scan_transcript")!
      const report = await scan({
        sessionId: "subagent-live-15154",
        inlineJsonl: jsonlRaw
      })
      expect(report["ok"]).toBe(true)
      expect(report["totalInputTokens"]).toBe(130_000)
      expect(report["totalCachedInputTokens"]).toBe(90_000)
      expect(report["cacheHitRate"]).toBe(0.6923)
      expect(report["cacheHitPct"]).toBe(69.2)
      expect(report["midTurnCompacts"]).toBe(0)
      expect(report["toolRoundCount"]).toBe(2)
      expect(report["parallelBatchedToolRounds"]).toBe(1)
      expect(report["sequentialSingleToolRounds"]).toBe(1)
      expect(report["sequentialSingleToolRoundRatio"]).toBe(0.5)
      expect(report["meanToolsPerRound"]).toBe(1.5)
      expect(report["stagnationFlags"]).toEqual([])
    } finally {
      for (const c of childSessions) c.disposeLsp()
    }
  })

  it("persists midTurnCompacts and fallback round_usage in sidechain meta & jsonl when a subagent compacts mid-turn", async () => {
    const homeDir = makeTempDir("psionic-15154-midturn-home-")
    const workDir = makeTempDir("psionic-15154-midturn-work-")
    const parentTranscript = createSessionTranscript({
      cwd: workDir,
      endpoint: mockCloudLikeEndpoint,
      homeDir,
      sessionId: "parent-midturn-15154"
    })
    parentTranscript!.recordUserPrompt(1, "Run long audit")
    parentTranscript!.flushSync()

    let sidechainPath: string | undefined
    const subTool = createSubagentTool({
      getEndpoint: () => mockCloudLikeEndpoint,
      getCatalog: () => [],
      getMode: () => "auto",
      getBaseTools: () => createDefaultWorkspaceTools(),
      getCwd: () => workDir,
      getHomeDir: () => homeDir,
      getDepth: () => 0,
      getParentTranscript: () => parentTranscript,
      onSubagentStop: (info) =>
        Effect.sync(() => {
          sidechainPath = info.sidechainPath
        }),
      createChildSession: (input) => ({
        getMidTurnCompacts: () => 2,
        streamTurn: () =>
          Stream.fromIterable([
            ChatTurnEvent.cases.SystemOneNotice.make({
              component: "mid_turn_compact",
              summary: "Compacted mid-turn context: 83K -> 36K tok (5 stale tool outputs archived)",
              latencyMs: 0,
              fallback: false
            }),
            ChatTurnEvent.cases.Done.make({
              text: "Audit complete after mid-turn compaction.",
              reasoning: "",
              usage: {
                inputTokens: 90_000,
                outputTokens: 600,
                cachedInputTokens: 18_000
              }
            })
          ]).pipe(
            Stream.tap((ev) =>
              Effect.sync(() => {
                if (ev._tag === "SystemOneNotice" && ev.component === "mid_turn_compact") {
                  input.transcript?.recordCompaction?.({
                    beforeMessages: 16,
                    afterMessages: 6,
                    beforeTokens: 83_000,
                    afterTokens: 36_000,
                    summary: ev.summary,
                    trigger: "auto",
                    afterTurn: 1
                  })
                }
              })
            )
          )
      })
    })

    const out = await Effect.runPromise(
      subTool.executeWithHooks(
        JSON.stringify({
          description: "Mid-turn compact test",
          prompt: "Audit long session",
          subagent_type: "explore"
        }),
        { cwd: workDir, sessionId: "parent-midturn-15154", agentId: "root" }
      )
    )
    expect(out.ok).toBe(true)
    expect(sidechainPath).toBeDefined()

    const metaPath = sidechainPath!.replace(/\.jsonl$/, ".meta.json")
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as SubagentSidechainMeta
    expect(meta.inputTokens).toBe(90_000)
    expect(meta.cachedInputTokens).toBe(18_000)
    expect(meta.outputTokens).toBe(600)
    expect(meta.cacheHitPct).toBe(20)
    expect(meta.midTurnCompacts).toBe(2)

    const jsonlLines = fs
      .readFileSync(sidechainPath!, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>)
    expect(jsonlLines.some((r) => r["type"] === "round_usage" && r["cacheHitPct"] === 20)).toBe(true)
  })

  it("writes per-round KV-cache usage directly from TurnLoopService into transcript & onRoundUsage", async () => {
    const homeDir = makeTempDir("psionic-15154-turnloop-home-")
    const workDir = makeTempDir("psionic-15154-turnloop-work-")
    const transcript = createSessionTranscript({
      cwd: workDir,
      endpoint: mockCloudLikeEndpoint,
      homeDir,
      sessionId: "turnloop-15154"
    })
    const observedRounds: Array<RoundUsageTranscriptEntry> = []

    const fullLayer = compilePsionicEngineLayer({
      sessionId: "turnloop-15154",
      homeDir,
      initialPermissionMode: "bypassPermissions",
      inferenceProvider: {
        streamRound: () =>
          Stream.fromIterable([
            ProviderRoundStreamEvent.cases.Delta.make({ text: "done" }),
            ProviderRoundStreamEvent.cases.Done.make({
              text: "done",
              toolCalls: [],
              usage: {
                inputTokens: 50_000,
                outputTokens: 250,
                cachedInputTokens: 40_000
              }
            })
          ]),
        streamRaw: () => Stream.empty,
        prewarmPrefix: () => Effect.void,
        abortPrewarm: () => Effect.void
      }
    })

    const res = await Effect.runPromise(
      Effect.gen(function* () {
        const loop = yield* TurnLoopService
        return yield* loop.runTurn({
          sessionId: "turnloop-15154",
          turnNumber: 1,
          userPrompt: "Quick check",
          cwd: workDir,
          baseUrl: mockCloudLikeEndpoint.baseUrl,
          model: mockCloudLikeEndpoint.model,
          provider: mockCloudLikeEndpoint.provider,
          history: [],
          onHistoryCommitted: () => {},
          tools: [],
          transcript,
          onRoundUsage: (entry) => {
            observedRounds.push(entry)
          }
        })
      }).pipe(Effect.provide(fullLayer))
    )

    expect(res.text).toBe("done")
    expect(observedRounds).toHaveLength(1)
    expect(observedRounds[0]).toMatchObject({
      turn: 1,
      round: 1,
      inputTokens: 50_000,
      cachedInputTokens: 40_000,
      outputTokens: 250,
      cacheHitPct: 80
    })

    transcript!.flushSync()
    const lines = fs
      .readFileSync(transcript!.filePath, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>)
    const roundRec = lines.find((r) => r["type"] === "round_usage")
    expect(roundRec).toMatchObject({
      type: "round_usage",
      turn: 1,
      round: 1,
      inputTokens: 50_000,
      cachedInputTokens: 40_000,
      outputTokens: 250,
      cacheHitPct: 80
    })
  })

  it("oa-chat-forensics detects low cacheHitRate, midTurnCompacts, sequential single-tool rounds across Psionic, ATIF-E, and Antigravity traces and matches manifest SHA-256", async () => {
    const pluginDir = path.resolve(
      import.meta.dirname,
      "../plugins/first-party/oa-chat-forensics"
    )
    const manifest = JSON.parse(
      fs.readFileSync(path.join(pluginDir, "openagents-plugin.json"), "utf8")
    ) as { readonly capabilities: { readonly mods: ReadonlyArray<{ readonly sha256: string }> } }
    const modBytes = fs.readFileSync(path.join(pluginDir, "mods/index.js"))
    const actualSha = createHash("sha256").update(modBytes).digest("hex")
    expect(manifest.capabilities.mods[0]?.sha256).toBe(actualSha)

    const tools = await loadChatForensicsTools()
    const scan = tools.get("forensics_scan_transcript")!

    // 1. Subagent trace with 6 sequential single-tool rounds + 2 mid-turn compactions + poor KV-cache hit rate
    const thrashEvents = [
      { type: "round_usage", turn: 1, round: 1, inputTokens: 80_000, cachedInputTokens: 20_000, outputTokens: 200, cacheHitPct: 25 },
      { type: "tool_call", turn: 1, round: 1, name: "read", durationMs: 30, command: "read f1.ts" },
      { type: "compaction", summary: "Compacted mid-turn context: 83K -> 35K tok (4 stale tool outputs archived)", trigger: "auto" },
      { type: "round_usage", turn: 1, round: 2, inputTokens: 40_000, cachedInputTokens: 4_000, outputTokens: 200, cacheHitPct: 10 },
      { type: "tool_call", turn: 1, round: 2, name: "read", durationMs: 30, command: "read f2.ts" },
      { type: "tool_call", turn: 1, round: 3, name: "grep", durationMs: 25, command: "grep sym3" },
      { type: "tool_call", turn: 1, round: 4, name: "bash", durationMs: 50, command: "git status" },
      { type: "system_one_notice", component: "mid_turn_compact", summary: "Compacted mid-turn context: 85K -> 40K tok" },
      { type: "tool_call", turn: 1, round: 5, name: "read", durationMs: 20, command: "read f5.ts" },
      { type: "tool_call", turn: 1, round: 6, name: "read", durationMs: 20, command: "read f6.ts" }
    ]
    const thrashRes = await scan({ sessionId: "thrash-subagent", events: thrashEvents })
    expect(thrashRes["cacheHitRate"]).toBe(0.2)
    expect(thrashRes["cacheHitPct"]).toBe(20)
    expect(thrashRes["midTurnCompacts"]).toBe(2)
    expect(thrashRes["toolRoundCount"]).toBe(6)
    expect(thrashRes["sequentialSingleToolRounds"]).toBe(6)
    expect(thrashRes["sequentialSingleToolRoundRatio"]).toBe(1)
    expect(thrashRes["stagnationFlags"]).toEqual(
      expect.arrayContaining([
        "mid_turn_compaction_thrash",
        "low_cache_hit_rate",
        "sequential_single_tool_rounds"
      ])
    )
    expect(String(thrashRes["compactS1Packet"])).toContain("CacheHitRate: 20%")
    expect(String(thrashRes["compactS1Packet"])).toContain("MidTurnCompacts: 2")
    expect(String(thrashRes["compactS1Packet"])).toContain("SingleToolRounds: 6/6 (1)")

    // 2. Antigravity transcript.jsonl trace (usageMetadata + multi-call assistant batches)
    const agyRes = await scan({
      sessionId: "agy-trace-sample",
      events: [
        {
          role: "assistant",
          usageMetadata: {
            promptTokenCount: 60_000,
            cachedContentTokenCount: 54_000,
            candidatesTokenCount: 400
          },
          tool_calls: [
            { name: "read_file", args: { Path: "a.ts" } },
            { name: "read_file", args: { Path: "b.ts" } },
            { name: "run_command", args: { CommandLine: "git status && pnpm check" } }
          ]
        },
        {
          role: "assistant",
          usageMetadata: {
            promptTokenCount: 65_000,
            cachedContentTokenCount: 58_500,
            candidatesTokenCount: 300
          },
          tool_calls: [{ name: "edit_file", args: { Path: "a.ts" } }]
        }
      ]
    })
    expect(agyRes["cacheHitRate"]).toBe(0.9)
    expect(agyRes["midTurnCompacts"]).toBe(0)
    expect(agyRes["toolRoundCount"]).toBe(2)
    expect(agyRes["parallelBatchedToolRounds"]).toBe(1)
    expect(agyRes["sequentialSingleToolRounds"]).toBe(1)
    expect(agyRes["sequentialSingleToolRoundRatio"]).toBe(0.5)
    expect(agyRes["meanToolsPerRound"]).toBe(2)

    // 3. ATIF-E trace format
    const atifRes = await scan({
      sessionId: "atif-e-sample",
      events: [
        {
          type: "event",
          event: {
            action: { name: "read", arguments: { path: "x.ts" }, extensions: { "psionic-code": { duration_ms: 15 } } }
          }
        },
        {
          type: "event",
          event: {
            action: { name: "grep", arguments: { pattern: "foo" }, extensions: { "psionic-code": { duration_ms: 25 } } }
          }
        },
        {
          type: "event",
          event: {
            step: {
              source: "agent",
              metrics: { input_tokens: 100_000, output_tokens: 500, cache_read_tokens: 80_000 }
            }
          }
        },
        {
          type: "event",
          event: {
            step: {
              source: "system",
              compaction: { summary: "Compacted mid-turn context: 100K -> 45K tok" }
            }
          }
        }
      ]
    })
    expect(atifRes["cacheHitRate"]).toBe(0.8)
    expect(atifRes["midTurnCompacts"]).toBe(1)
    expect(atifRes["toolRoundCount"]).toBe(1)
    expect(atifRes["parallelBatchedToolRounds"]).toBe(1)
    expect(atifRes["sequentialSingleToolRoundRatio"]).toBe(0)

    // 4. Verify all contracts.json assertions pass against the live mod
    const contracts = JSON.parse(
      fs.readFileSync(path.join(pluginDir, "tests/contracts.json"), "utf8")
    ) as {
      readonly assertions: ReadonlyArray<{
        readonly id: string
        readonly toolName: string
        readonly args: Record<string, unknown>
        readonly expectedSubset?: Record<string, unknown>
        readonly expectError?: boolean
      }>
    }
    for (const assertion of contracts.assertions) {
      const fn = tools.get(assertion.toolName)
      expect(fn, `missing tool ${assertion.toolName}`).toBeDefined()
      if (assertion.expectError) {
        await expect(fn!(assertion.args)).rejects.toThrow()
      } else {
        const res = await fn!(assertion.args)
        expect(res, assertion.id).toMatchObject(assertion.expectedSubset ?? {})
      }
    }
  })

  it("includes explicit parallel tool-call batching contract in both mutation and read-only S2 escalation briefs", async () => {
    const mutationWm = new ZeratulWorkingMemory(
      "Edit packages/agent/src/psionic-engine/zeratul/controller.ts and apps/psionic-code/src/chat/subagent.ts to fix cache forensics and verify tests."
    )
    const mutationCtrl = new ZeratulTurnController({
      sessionId: "s-15154-mut",
      turnId: "t-1",
      turnNumber: 1,
      prompt: mutationWm.getGoalSpec().objective,
      memory: mutationWm
    })
    mutationWm.noteRoundCompleted([
      { name: "read", ok: true, summary: "read controller.ts", readOnly: true }
    ])
    const mutDecision = await Effect.runPromise(
      mutationCtrl.evaluateProactiveSystem2EscalationEffect({
        roundIndex: 1,
        routeDecision: {
          route: "DEEP_FRONTIER",
          confidence: 0.9,
          recommendedEffort: "high",
          thrashRisk: 0.3,
          latencyMs: 1,
          source: "layer1"
        },
        maxEscalationsPerTurn: 2,
        dayToDayHybridMode: true
      })
    )
    expect(mutDecision?.scrubbedBrief).toContain("PARALLEL TOOL BATCHING")
    expect(mutDecision?.scrubbedBrief).toContain("read")
    expect(mutDecision?.scrubbedBrief).toContain("grep")
    expect(mutDecision?.scrubbedBrief).toContain("bash")
    expect(mutDecision?.scrubbedBrief).toContain("&&")

    const roWm = new ZeratulWorkingMemory(
      "READ-ONLY forensic audit of packages/agent/src/psionic-engine/zeratul/controller.ts and apps/psionic-code/src/chat/subagent.ts — do NOT modify files."
    )
    const roCtrl = new ZeratulTurnController({
      sessionId: "s-15154-ro",
      turnId: "t-2",
      turnNumber: 1,
      prompt: roWm.getGoalSpec().objective,
      memory: roWm
    })
    roWm.noteRoundCompleted([
      { name: "grep", ok: true, summary: "grepped controller.ts", readOnly: true }
    ])
    const roDecision = await Effect.runPromise(
      roCtrl.evaluateProactiveSystem2EscalationEffect({
        roundIndex: 1,
        routeDecision: {
          route: "THINK_LOCAL",
          confidence: 0.75,
          recommendedEffort: "low",
          thrashRisk: 0.2,
          latencyMs: 1,
          source: "layer1"
        },
        maxEscalationsPerTurn: 2,
        dayToDayHybridMode: true
      })
    )
    expect(roDecision?.scrubbedBrief).toContain("Read-only analysis")
    expect(roDecision?.scrubbedBrief).toContain("PARALLEL TOOL BATCHING")
    expect(roDecision?.scrubbedBrief).toContain("&&")
  })
})
