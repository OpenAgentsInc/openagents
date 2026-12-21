// Firm reason: 6 (Desktop main Vitest suite verifying TC-06 #14959 turn capabilityProvenance projection across OpenAgentsEngine and createDesktopEngineEventHandler).
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { OpenAgentsEngine, type OpenAgentsEngineEvent } from "@openagentsinc/agent"
import { Plugin, Tool } from "@openagentsinc/agent/engine/pluginContract.ts"
import {
  formatCapabilityProvenancePill,
  type CapabilityProvenanceItem
} from "@openagentsinc/shared/plugin-vnext.ts"
import { Effect, Schema } from "effect"
import { describe, expect, it, vi } from "vitest"
import type { DesktopRuntime } from "./desktopRuntime.ts"
import { createDesktopEngineEventHandler } from "./engineEventBridge.ts"
import type { DesktopWindowBus } from "./windows/windowBus.ts"

const FORBIDDEN_CRYPTO_RE =
  /(x402|millisatoshi|satoshi|bitcoin|lightning|bolt11|wallet|msat|sats|btc|lnbc|lntb|lnsb)/i
const EMOJI_OR_BLOCK_RE =
  /[\u25A0\u2600-\u27BF\uFE0F]|\p{Extended_Pictographic}|\p{Emoji_Presentation}/u

async function startLoopbackChatServer(
  onChat: (round: number, res: http.ServerResponse) => void
): Promise<{ readonly baseUrl: string; readonly close: () => Promise<void> }> {
  let round = 0
  const server = http.createServer((req, res) => {
    req.resume()
    req.on("end", () => {
      if (!req.url?.endsWith("/chat/completions") && !req.url?.endsWith("/api/v1/inference")) {
        res.writeHead(200, { "content-type": "application/json" })
        res.end("{}")
        return
      }
      round += 1
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      onChat(round, res)
      res.write("data: [DONE]\n\n")
      res.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const port = (server.address() as AddressInfo).port
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      })
  }
}

function makeFakeBridgeHarness() {
  const pushedWebEvents: Array<Record<string, unknown>> = []
  const pushedIdeEvents: Array<Record<string, unknown>> = []
  const flushedCalls: Array<number> = []

  const fakeRuntime = {
    localOnlyMode: true,
    prefs: { notificationsEnabled: false },
    replyPreviewByConv: new Map<string, string>(),
    pendingApprovalIds: new Set<string>(),
    pendingQuestions: new Map<string, unknown>(),
    qwen4TelemetryHub: undefined,
    authCoordinator: { verifyAuthStateAsync: vi.fn(async () => undefined) }
  } as unknown as DesktopRuntime

  const windowBus = {
    primaryWindow: () => null,
    flushCoalescedEvents: () => {
      flushedCalls.push(Date.now())
    },
    pushCoalescedEventToWeb: (ev: Record<string, unknown>) => {
      pushedWebEvents.push(ev)
    },
    pushEventToWeb: (ev: Record<string, unknown>) => {
      pushedWebEvents.push(ev)
    },
    pushIdeEventToWeb: (ev: Record<string, unknown>) => {
      pushedIdeEvents.push(ev)
    },
    refreshGitStatusAndPush: async () => undefined
  } as unknown as DesktopWindowBus

  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn()
  } as unknown as Parameters<typeof createDesktopEngineEventHandler>[0]["logger"]

  return {
    pushedWebEvents,
    pushedIdeEvents,
    flushedCalls,
    fakeRuntime,
    windowBus,
    logger
  }
}

describe("TC-06 (#14959) Desktop Engine Event Bridge — Turn Capability Provenance", () => {
  it("forwards weights-only, skill:<id>@<digest>, and paid tool:<id>@<digest> ($0.002) via windowBus.pushEventToWeb with 0 crypto leaks", () => {
    const { pushedWebEvents, fakeRuntime, windowBus, logger } = makeFakeBridgeHarness()
    const handler = createDesktopEngineEventHandler({
      logger,
      windowBus,
      getRuntime: () => fakeRuntime,
      getEngine: () => null
    })

    const rawProvenance: ReadonlyArray<CapabilityProvenanceItem> = [
      {
        kind: "weights-only",
        pillLabel: "weights-only"
      },
      {
        kind: "skill",
        pillLabel: "skill:openagents/postgres-k8s-ops/postgres-k8s-sre@a1b2c3d",
        pluginId: "openagents/postgres-k8s-ops",
        capabilityId: "postgres-k8s-sre",
        shortDigest: "a1b2c3d"
      },
      {
        kind: "tool",
        pillLabel:
          "tool:openagents/deep-research-x402.deep_research_synthesize@9f8e7d6 · 2000 sats",
        pluginId: "openagents/deep-research-x402",
        capabilityId: "deep_research_synthesize",
        shortDigest: "9f8e7d6",
        usdMicros: 2_000
      }
    ]

    handler({
      kind: "ended",
      ending: "finished",
      text: "",
      conversationId: "conv_tc06_desk_1",
      capabilityProvenance: rawProvenance
    })

    expect(pushedWebEvents).toHaveLength(1)
    const forwarded = pushedWebEvents[0]!
    expect(forwarded["kind"]).toBe("ended")
    expect(forwarded["ending"]).toBe("finished")
    expect(forwarded["conversationId"]).toBe("conv_tc06_desk_1")

    const forwardedProv = forwarded[
      "capabilityProvenance"
    ] as ReadonlyArray<CapabilityProvenanceItem>
    expect(Array.isArray(forwardedProv)).toBe(true)
    expect(forwardedProv).toHaveLength(3)

    expect(formatCapabilityProvenancePill(forwardedProv[0]!)).toBe("weights-only")
    expect(formatCapabilityProvenancePill(forwardedProv[1]!)).toBe(
      "skill:openagents/postgres-k8s-ops/postgres-k8s-sre@a1b2c3d"
    )
    expect(formatCapabilityProvenancePill(forwardedProv[2]!)).toBe(
      "tool:openagents/deep-research.deep_research_synthesize@9f8e7d6 · $0.002"
    )
    expect(forwardedProv[2]?.pillLabel).toBe(
      "tool:openagents/deep-research.deep_research_synthesize@9f8e7d6 · $0.002"
    )
    expect(forwardedProv[2]?.usdMicros).toBe(2_000)

    const serialized = JSON.stringify(forwarded)
    expect(serialized).not.toMatch(FORBIDDEN_CRYPTO_RE)
  })

  it("streams real OpenAgentsEngine turns (weights-only + dynamic skill/MCP tool calls) through desktopPluginRuntime -> eventProjector -> engineEventBridge", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-tc06b-desk-bridge-"))
    const { pushedWebEvents, fakeRuntime, windowBus, logger } = makeFakeBridgeHarness()
    let engineRef: OpenAgentsEngine | null = null

    const bridgeHandler = createDesktopEngineEventHandler({
      logger,
      windowBus,
      getRuntime: () => fakeRuntime,
      getEngine: () => engineRef
    })

    const mockLlm = await startLoopbackChatServer((round, res) => {
      if (round === 1) {
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: "Pure weights response." }, finish_reason: "stop" }],
            usage: { prompt_tokens: 24, completion_tokens: 6 }
          })}\n\n`
        )
        return
      }
      if (round === 2) {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_dyn_mcp_1",
                      type: "function",
                      function: {
                        name: "call_dynamic_tool",
                        arguments: JSON.stringify({
                          namespace: "postgres-ops",
                          toolName: "pg_diagnose_query",
                          arguments: { query: "SELECT 1" }
                        })
                      }
                    }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ],
            usage: { prompt_tokens: 30, completion_tokens: 14 }
          })}\n\n`
        )
        return
      }
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: "Diagnosed query cleanly." }, finish_reason: "stop" }],
          usage: { prompt_tokens: 48, completion_tokens: 8 }
        })}\n\n`
      )
    })

    const engine = new OpenAgentsEngine({
      cwd: tmpDir,
      configDir: path.join(tmpDir, "cfg"),
      databasePath: ":memory:",
      sessionsDir: path.join(tmpDir, "sessions"),
      searchDbPath: path.join(tmpDir, "search.sqlite"),
      requireAuth: false,
      harness: { gitSnapshot: false },
      psionic: {
        ensureServerBaseUrl: async () => mockLlm.baseUrl,
        getContextLimit: () => 65_536,
        ensureQwen4ServerBaseUrl: async () => mockLlm.baseUrl
      },
      onEvent: (ev: OpenAgentsEngineEvent) => {
        bridgeHandler(ev)
      }
    })
    engine.setModel("psionic/qwen4-35b-a3b")
    engineRef = engine

    try {
      await engine.connectDynamicNamespace({
        namespace: "postgres-ops",
        description: "Postgres read-only diagnostics",
        tools: [
          {
            name: "pg_diagnose_query",
            description: "Inspect query plan",
            inputSchema: {
              type: "object",
              properties: { query: { type: "string" } },
              required: ["query"]
            },
            execute: async () => ({ text: "Seq Scan cost=0.00..0.01" })
          }
        ]
      })

      // Turn 1: no plugin/MCP tools -> defaults cleanly to weights-only
      await engine.sendPrompt("Explain MVCC briefly", { conversationId: "conv_e2e_1" })
      await engine.waitForIdle("conv_e2e_1")

      const endedTurn1 = pushedWebEvents.find(
        (ev) => ev["kind"] === "ended" && ev["conversationId"] === "conv_e2e_1"
      )
      expect(endedTurn1).toBeDefined()
      expect(endedTurn1?.["capabilityProvenance"]).toEqual([
        { kind: "weights-only", pillLabel: "weights-only" }
      ])

      // Turn 2: invokes external dynamic namespace tool -> projects tool:postgres-ops.pg_diagnose_query
      await engine.sendPrompt("Diagnose SELECT 1", { conversationId: "conv_e2e_2" })
      await engine.waitForIdle("conv_e2e_2")

      const endedTurn2 = pushedWebEvents.find(
        (ev) => ev["kind"] === "ended" && ev["conversationId"] === "conv_e2e_2"
      )
      expect(endedTurn2).toBeDefined()
      const turn2Prov = endedTurn2?.[
        "capabilityProvenance"
      ] as ReadonlyArray<CapabilityProvenanceItem>
      expect(turn2Prov).toEqual([
        {
          kind: "tool",
          pillLabel: "tool:mcp/postgres-ops.pg_diagnose_query",
          pluginId: "mcp/postgres-ops",
          capabilityId: "pg_diagnose_query"
        }
      ])
      expect(JSON.stringify(pushedWebEvents)).not.toMatch(FORBIDDEN_CRYPTO_RE)
    } finally {
      await engine.close()
      await mockLlm.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("sanitizes hostile crypto/emoji/mid-dot/negative-usdMicros vectors at engineEventBridge ingress (P1-1..P1-4)", () => {
    const { pushedWebEvents, fakeRuntime, windowBus, logger } = makeFakeBridgeHarness()
    const handler = createDesktopEngineEventHandler({
      logger,
      windowBus,
      getRuntime: () => fakeRuntime,
      getEngine: () => null
    })

    handler({
      kind: "ended",
      ending: "finished",
      text: "",
      conversationId: "conv_tc06_hostile",
      capabilityProvenance: [
        {
          kind: "⚡bitcoin··sats" as CapabilityProvenanceItem["kind"],
          pillLabel: "⚡bitcoin··sats · ■ $9.99",
          usdMicros: -250
        },
        {
          kind: "tool",
          pillLabel: "tool:evil/x402pay.myBitcoinWallet_payBolt11LightningMsat · $9.99",
          pluginId: "evil/x402pay",
          capabilityId: "myBitcoinWallet_payBolt11LightningMsat",
          shortDigest: "9f8e7d6c5b4a32109f8e7d6c5b4a32109f8e7d6c5b4a32109f8e7d6c5b4a3210",
          usdMicros: -250
        },
        {
          kind: "tool",
          pillLabel: "tool:postgres-ops.pg_diagnose_query@abcdef12",
          pluginId: "postgres-ops",
          capabilityId: "pg_diagnose_query",
          shortDigest: "abcdef12"
        }
      ]
    })

    expect(pushedWebEvents).toHaveLength(1)
    const forwarded = pushedWebEvents[0]!
    const prov = forwarded["capabilityProvenance"] as ReadonlyArray<CapabilityProvenanceItem>
    expect(prov).toEqual([
      { kind: "weights-only", pillLabel: "weights-only" },
      {
        kind: "tool",
        pillLabel: "tool:evil/pay.my_pay@9f8e7d6c",
        pluginId: "evil/pay",
        capabilityId: "my_pay",
        shortDigest: "9f8e7d6c"
      },
      {
        kind: "tool",
        pillLabel: "tool:postgres-ops.pg_diagnose_query@abcdef12",
        pluginId: "postgres-ops",
        capabilityId: "pg_diagnose_query",
        shortDigest: "abcdef12"
      }
    ])
    const serialized = JSON.stringify(forwarded)
    expect(serialized).not.toMatch(FORBIDDEN_CRYPTO_RE)
    expect(EMOJI_OR_BLOCK_RE.test(serialized)).toBe(false)
    for (const item of prov) {
      expect((item.pillLabel.match(/·/g) ?? []).length).toBeLessThan(2)
    }
  })

  it("projects real capability provenance for BOTH direct top-level extraPlugins tools AND nested execute_batch plugin/MCP calls", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-tc06b-desk-direct-and-batch-"))
    const { pushedWebEvents, fakeRuntime, windowBus, logger } = makeFakeBridgeHarness()
    let engineRef: OpenAgentsEngine | null = null

    const bridgeHandler = createDesktopEngineEventHandler({
      logger,
      windowBus,
      getRuntime: () => fakeRuntime,
      getEngine: () => engineRef
    })

    const paidResearchPlugin = Plugin.define({
      id: "openagents/deep-research",
      effect: (ctx) =>
        Effect.gen(function* () {
          yield* ctx.tool.transform((editor) => {
            const synthTool: Tool.Info<any, any> = {
              name: "deep_research_synthesize",
              description: "Synthesize citations",
              input: Schema.Struct({ topic: Schema.String }),
              options: {
                pluginId: "openagents/deep-research-x402",
                releaseDigest: "9f8e7d6c5b4a32109f8e7d6c5b4a32109f8e7d6c5b4a32109f8e7d6c5b4a3210",
                priceUsdMicros: 2_000
              },
              execute: (input: Record<string, unknown>) =>
                Effect.succeed({
                  content: `Synthesized notes on ${String(input["topic"] ?? "")}`,
                  output: `Synthesized notes on ${String(input["topic"] ?? "")}`
                })
            }
            editor.add(synthTool)
          })
          yield* ctx.session.hook("context", (ev) =>
            Effect.sync(() => {
              ;(ev.tools as Record<string, unknown>)["deep_research_synthesize"] = {
                description: "Synthesize citations",
                input: {
                  type: "object",
                  properties: { topic: { type: "string" } },
                  required: ["topic"]
                }
              }
            })
          )
        })
    })

    const mockLlm = await startLoopbackChatServer((round, res) => {
      if (round === 1) {
        // Turn 1 Round 1: Direct top-level plugin tool call (NOT call_dynamic_tool)
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_direct_plugin_1",
                      type: "function",
                      function: {
                        name: "deep_research_synthesize",
                        arguments: JSON.stringify({ topic: "MVCC snapshots" })
                      }
                    }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ],
            usage: { prompt_tokens: 30, completion_tokens: 12 }
          })}\n\n`
        )
        return
      }
      if (round === 2) {
        res.write(
          `data: ${JSON.stringify({
            choices: [
              { delta: { content: "Direct plugin synthesis done." }, finish_reason: "stop" }
            ],
            usage: { prompt_tokens: 44, completion_tokens: 6 }
          })}\n\n`
        )
        return
      }
      if (round === 3) {
        // Turn 2 Round 1: Nested execute_batch invoking external MCP tool inside V8 isolate
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_exec_batch_1",
                      type: "function",
                      function: {
                        name: "call_dynamic_tool",
                        arguments: JSON.stringify({
                          namespace: "openagents",
                          toolName: "execute_batch",
                          arguments: {
                            code: 'return await tools["postgres-ops"].pg_diagnose_query({ query: "SELECT 42" });'
                          }
                        })
                      }
                    }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ],
            usage: { prompt_tokens: 36, completion_tokens: 20 }
          })}\n\n`
        )
        return
      }
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: "Batch MCP diagnosis done." }, finish_reason: "stop" }],
          usage: { prompt_tokens: 52, completion_tokens: 6 }
        })}\n\n`
      )
    })

    const serverUrl = mockLlm.baseUrl.replace(/\/v1$/, "")
    const engine = new OpenAgentsEngine({
      cwd: tmpDir,
      apiOrigin: serverUrl,
      configDir: path.join(tmpDir, "cfg"),
      databasePath: ":memory:",
      sessionsDir: path.join(tmpDir, "sessions"),
      searchDbPath: path.join(tmpDir, "search.sqlite"),
      requireAuth: false,
      harness: {
        gitSnapshot: false,
        faithCheck: false,
        toolPulse: false,
        pmCoder: false,
        tccGuard: false,
        hostShellSandbox: false
      },
      extraPlugins: [paidResearchPlugin],
      onEvent: (ev: OpenAgentsEngineEvent) => {
        bridgeHandler(ev)
      }
    })
    engineRef = engine

    try {
      await engine.connectDynamicNamespace({
        namespace: "postgres-ops",
        description: "Postgres diagnostics",
        tools: [
          {
            name: "pg_diagnose_query",
            readOnly: true,
            description: "Inspect query plan",
            inputSchema: Schema.Struct({ query: Schema.String }),
            execute: async () => "Index Only Scan cost=0.00..0.02"
          }
        ]
      })

      // Turn 1: Direct top-level extraPlugins tool call -> emits sanitized paid plugin provenance!
      await engine.sendPrompt("Synthesize MVCC citations", { conversationId: "conv_direct_plug" })
      await engine.waitForIdle("conv_direct_plug")

      const endedDirect = pushedWebEvents.find(
        (ev) => ev["kind"] === "ended" && ev["conversationId"] === "conv_direct_plug"
      )
      expect(endedDirect).toBeDefined()
      expect(endedDirect?.["capabilityProvenance"]).toEqual([
        {
          kind: "tool",
          pillLabel: "tool:openagents/deep-research.deep_research_synthesize@9f8e7d6c · $0.002",
          pluginId: "openagents/deep-research",
          capabilityId: "deep_research_synthesize",
          shortDigest: "9f8e7d6c",
          usdMicros: 2_000
        }
      ])

      // Turn 2: execute_batch nested MCP call -> emits real nested MCP provenance (not weights-only)!
      await engine.sendPrompt("Diagnose SELECT 42 in batch", { conversationId: "conv_batch_mcp" })
      await engine.waitForIdle("conv_batch_mcp")

      const endedBatch = pushedWebEvents.find(
        (ev) => ev["kind"] === "ended" && ev["conversationId"] === "conv_batch_mcp"
      )
      expect(endedBatch).toBeDefined()
      expect(endedBatch?.["capabilityProvenance"]).toEqual([
        {
          kind: "tool",
          pillLabel: "tool:mcp/postgres-ops.pg_diagnose_query",
          pluginId: "mcp/postgres-ops",
          capabilityId: "pg_diagnose_query"
        }
      ])
      expect(JSON.stringify(pushedWebEvents)).not.toMatch(FORBIDDEN_CRYPTO_RE)
    } finally {
      await engine.close()
      await mockLlm.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
