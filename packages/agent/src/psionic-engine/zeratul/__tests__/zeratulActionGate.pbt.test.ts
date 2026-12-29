/**
 * Tear Property-Based & Integration Tests for Zeratul Conformal 3-Zone Action Gate
 * and `WireToolChoice` (`tool_choice: named` + `"required"`) wire serialization (`#15165`).
 */
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import type { DecisionEndpoint } from "../../../providers/systemOneDecision.ts"
import type {
  ToolWireDefinition,
  WorkspaceToolJsonProperty
} from "../../../tools/workspaceTools.ts"
import {
  buildProviderRequestSpec,
  type ChatEndpoint,
  type WireToolChoice
} from "../../providers/index.ts"
import {
  serializeLocalOpenAiToolChoice,
  serializeLocalOpenAiWireTools,
  serializeLocalResponsesPayload
} from "../../providers/localPsionicWireHelpers.ts"
import { buildResponsesRequestBody } from "../../responses/responsesCodec.ts"
import {
  DEFAULT_ACTION_GATE_MARGIN_DELTA,
  DEFAULT_ACTION_GATE_TAU_HIGH,
  ZEALOT_ACTION_ANSWER_SLOT,
  ZEALOT_ACTION_CARTRIDGE_ID,
  clearActionGateCartridgeCacheForTests,
  collectVerifiedWorkspacePathsFromMemory,
  evaluateConformalActionGate,
  formatActionGateCandidates,
  groundToolSchemaWithVerifiedPaths,
  scoreActionsWithZealotCartridgeEffect,
  type ZeratulActionCandidateScore
} from "../actionGate.ts"
import { selectToolsForZeratulPhase } from "../contextCompiler.ts"
import { ZeratulTurnController } from "../controller.ts"
import { ZeratulWorkingMemory } from "../workingMemory.ts"

const makeTool = (
  name: string,
  description: string,
  properties: Readonly<Record<string, WorkspaceToolJsonProperty>> = {
    input: { type: "string" }
  },
  required: ReadonlyArray<string> = []
): ToolWireDefinition => ({
  name,
  description,
  parameters: {
    type: "object",
    properties,
    ...(required.length > 0 ? { required: [...required] } : {}),
    additionalProperties: false
  }
})

const SAMPLE_TOOLS: ReadonlyArray<ToolWireDefinition> = [
  makeTool(
    "read",
    "Read a file from the workspace.\nExtra second line.",
    {
      filePath: { type: "string" },
      offset: { type: "integer" },
      limit: { type: "integer" }
    },
    ["filePath"]
  ),
  makeTool(
    "edit",
    "Edit a workspace file with exact replacement.",
    {
      filePath: { type: "string" },
      oldString: { type: "string" },
      newString: { type: "string" }
    },
    ["filePath", "oldString", "newString"]
  ),
  makeTool(
    "grep",
    "Search text across workspace files.",
    { pattern: { type: "string" }, path: { type: "string" } },
    ["pattern"]
  ),
  makeTool(
    "glob",
    "Find files by glob pattern.",
    { pattern: { type: "string" } },
    ["pattern"]
  ),
  makeTool(
    "bash",
    "Run a shell command in the workspace.",
    { command: { type: "string" } },
    ["command"]
  ),
  makeTool(
    "write",
    "Write a full file to the workspace.",
    { filePath: { type: "string" }, content: { type: "string" } },
    ["filePath", "content"]
  ),
  makeTool(
    "daytoday_status",
    "Check Day-to-Day Zeratul profile status.",
    {},
    []
  ),
  makeTool(
    "fleet_tpu_probe",
    "Probe TPU fleet status.",
    { zone: { type: "string" } },
    []
  ),
  makeTool(
    "web_fetch",
    "Fetch a remote webpage.",
    { url: { type: "string" } },
    ["url"]
  ),
  makeTool(
    "ask_user_question",
    "Ask the user a clarifying question.",
    { question: { type: "string" } },
    ["question"]
  )
]

describe("Conformal 3-Zone S1 Action Gate (#15165)", () => {
  propTest(
    "Zone 1 PBT: whenever p(ANSWER) >= tauHigh (and Zone 1 allowed), returns tools=[] and toolChoice='none'",
    property(
      gen.int({ min: 85, max: 100 }),
      gen.int({ min: 0, max: 100 }),
      gen.int({ min: 0, max: 100 }),
      gen.constantFrom<"FAST_LOCAL" | "THINK_LOCAL" | "DEEP_FRONTIER">(
        "FAST_LOCAL",
        "THINK_LOCAL",
        "DEEP_FRONTIER"
      ),
      (ansPct, t1Pct, t2Pct, route) => {
        const scores: ReadonlyArray<ZeratulActionCandidateScore> = [
          { action: ZEALOT_ACTION_ANSWER_SLOT, score: ansPct / 100 },
          { action: "read", score: t1Pct / 100 },
          { action: "grep", score: t2Pct / 100 },
          { action: "bash", score: 0.1 }
        ]
        const decision = evaluateConformalActionGate({
          availableTools: SAMPLE_TOOLS,
          route,
          scores,
          thresholds: {
            tauHigh: DEFAULT_ACTION_GATE_TAU_HIGH,
            marginDelta: DEFAULT_ACTION_GATE_MARGIN_DELTA
          }
        })
        expect(decision.zone).toBe("zone1_answer")
        expect(decision.tools).toEqual([])
        expect(decision.toolChoice).toBe("none")
        expect(decision.lockedToolName).toBeUndefined()
      }
    )
  )

  propTest(
    "Zone 2 PBT: whenever p(ANSWER) < tauHigh, p(t*) >= tauHigh, and p(t*) - p(t2) >= marginDelta, locks single tool t* with named toolChoice",
    property(
      gen.int({ min: 0, max: SAMPLE_TOOLS.length - 1 }),
      gen.int({ min: 0, max: 84 }),
      gen.int({ min: 85, max: 100 }),
      gen.int({ min: 25, max: 70 }),
      (winnerIdx, ansPct, topPct, marginPct) => {
        const winner = SAMPLE_TOOLS[winnerIdx]!
        const topScore = topPct / 100
        const runnerUpScore = Math.max(0, Number(((topPct - marginPct) / 100).toFixed(4)))
        const scores: Array<ZeratulActionCandidateScore> = [
          { action: ZEALOT_ACTION_ANSWER_SLOT, score: ansPct / 100 }
        ]
        SAMPLE_TOOLS.forEach((tool, idx) => {
          scores.push({
            action: tool.name,
            score: idx === winnerIdx ? topScore : Math.min(runnerUpScore, 0.59)
          })
        })

        const decision = evaluateConformalActionGate({
          availableTools: SAMPLE_TOOLS,
          route: "FAST_LOCAL",
          scores
        })

        expect(decision.zone).toBe("zone2_locked_tool")
        expect(decision.lockedToolName).toBe(winner.name)
        expect(decision.tools).toHaveLength(1)
        expect(decision.tools[0]!.name).toBe(winner.name)
        expect(decision.tools[0]!.strict).toBe(true)
        expect(decision.toolChoice).toEqual({
          type: "function",
          function: { name: winner.name }
        })
      }
    )
  )

  propTest(
    "Zone 3 PBT: conformal abstention (ambiguous scores or narrow margin) prunes tools strictly to 2..4 legal strict tools with toolChoice='auto'",
    property(
      gen.int({ min: 0, max: 84 }),
      gen.int({ min: 30, max: 84 }),
      gen.int({ min: 0, max: 20 }),
      gen.int({ min: 2, max: 4 }),
      (ansPct, topPct, gapPct, maxTools) => {
        const topScore = topPct / 100
        const secondScore = Math.max(0, (topPct - gapPct) / 100)
        const thirdScore = Math.max(0, (topPct - gapPct - 5) / 100)
        const fourthScore = Math.max(0, (topPct - gapPct - 10) / 100)
        const scores: ReadonlyArray<ZeratulActionCandidateScore> = [
          { action: ZEALOT_ACTION_ANSWER_SLOT, score: ansPct / 100 },
          { action: "read", score: topScore },
          { action: "grep", score: secondScore },
          { action: "glob", score: thirdScore },
          { action: "edit", score: fourthScore },
          { action: "bash", score: 0.05 },
          { action: "write", score: 0.02 },
          { action: "web_fetch", score: 0.01 }
        ]

        const decision = evaluateConformalActionGate({
          availableTools: SAMPLE_TOOLS,
          route: "THINK_LOCAL",
          scores,
          thresholds: { zone3MinTools: 2, zone3MaxTools: maxTools }
        })

        expect(decision.zone).toBe("zone3_pruned_menu")
        expect(decision.toolChoice).toBe("auto")
        expect(decision.tools.length).toBeGreaterThanOrEqual(2)
        expect(decision.tools.length).toBeLessThanOrEqual(maxTools)
        const legalNames = new Set(SAMPLE_TOOLS.map((t) => t.name))
        for (const t of decision.tools) {
          expect(legalNames.has(t.name)).toBe(true)
          expect(t.strict).toBe(true)
        }
        expect(decision.tools[0]!.name).toBe("read")
      }
    )
  )

  propTest(
    "Zone 2 narrow-margin PBT: p(t*) >= tauHigh with margin < marginDelta abstains into Zone 3",
    property(
      gen.int({ min: 85, max: 98 }),
      gen.int({ min: 1, max: 20 }),
      (topPct, gapPct) => {
        const scores: ReadonlyArray<ZeratulActionCandidateScore> = [
          { action: ZEALOT_ACTION_ANSWER_SLOT, score: 0.1 },
          { action: "read", score: topPct / 100 },
          { action: "grep", score: (topPct - gapPct) / 100 },
          { action: "glob", score: 0.2 },
          { action: "bash", score: 0.05 }
        ]
        const decision = evaluateConformalActionGate({
          availableTools: SAMPLE_TOOLS,
          route: "FAST_LOCAL",
          scores
        })
        expect(decision.zone).toBe("zone3_pruned_menu")
        expect(decision.toolChoice).toBe("auto")
        expect(decision.tools.length).toBeGreaterThanOrEqual(2)
        expect(decision.tools.length).toBeLessThanOrEqual(4)
        expect(decision.tools.map((t) => t.name).slice(0, 2)).toEqual(["read", "grep"])
      }
    )
  )

  it("grounds locked read/edit schemas with verified WorkingMemory paths without mutating original tool definitions", () => {
    const memory = new ZeratulWorkingMemory()
    memory.updateGoalFromTurnPrompt("Inspect `AGENTS.md` and edit `packages/agent/src/index.ts`.")
    memory.recordEvidenceScores([
      {
        path: "./packages/agent/src/psionic-engine/zeratul/actionGate.ts",
        score: 0.94,
        reason: "evaluateConformalActionGate"
      },
      { path: "/tmp/scratch_ignore.ts", score: 0.88, reason: "temp" }
    ])
    memory.recall("INVARIANTS.md", 1, 20, "line 1\nline 2\n")

    const verifiedPaths = collectVerifiedWorkspacePathsFromMemory(memory)
    expect(verifiedPaths).toContain("AGENTS.md")
    expect(verifiedPaths).toContain("packages/agent/src/index.ts")
    expect(verifiedPaths).toContain("packages/agent/src/psionic-engine/zeratul/actionGate.ts")
    expect(verifiedPaths).toContain("INVARIANTS.md")
    expect(verifiedPaths).not.toContain("/tmp/scratch_ignore.ts")

    const readTool = SAMPLE_TOOLS[0]!
    expect(readTool.parameters.properties["filePath"]?.enum).toBeUndefined()

    const decision = evaluateConformalActionGate({
      availableTools: SAMPLE_TOOLS,
      route: "FAST_LOCAL",
      scores: [
        { action: ZEALOT_ACTION_ANSWER_SLOT, score: 0.05 },
        { action: "read", score: 0.95 },
        { action: "grep", score: 0.12 }
      ],
      allowPathEnumGrounding: true,
      candidateFilePaths: verifiedPaths
    })

    expect(decision.zone).toBe("zone2_locked_tool")
    expect(decision.pathEnumGrounded).toBe(true)
    expect(decision.groundedPaths).toEqual(verifiedPaths)
    expect(decision.tools[0]!.parameters.properties["filePath"]?.enum).toEqual(verifiedPaths)
    // Original tool object was NOT mutated
    expect(readTool.parameters.properties["filePath"]?.enum).toBeUndefined()

    // Non-path tools (e.g. bash) are not altered by path-enum grounding
    const bashResult = groundToolSchemaWithVerifiedPaths(SAMPLE_TOOLS[4]!, verifiedPaths)
    expect(bashResult.grounded).toBe(false)
  })

  propTest(
    "Path-enum grounding PBT: deduplicates, strips leading './', never mutates input schema, and grounds only read/edit tools",
    property(
      gen.constantFrom("read", "edit", "bash", "grep"),
      gen.array(
        gen.constantFrom(
          "AGENTS.md",
          "./AGENTS.md",
          "INVARIANTS.md",
          "packages/agent/src/index.ts",
          "./packages/agent/src/index.ts",
          "apps/psionic-code/src/cli.ts"
        ),
        { minLength: 1, maxLength: 6 }
      ),
      (toolName, rawPaths) => {
        const baseTool = SAMPLE_TOOLS.find((t) => t.name === toolName)!
        const beforeSnapshot = JSON.stringify(baseTool.parameters)
        const res = groundToolSchemaWithVerifiedPaths(baseTool, rawPaths)
        expect(JSON.stringify(baseTool.parameters)).toBe(beforeSnapshot)

        const expectedUnique = Array.from(
          new Set(rawPaths.map((p) => (p.startsWith("./") ? p.slice(2) : p)))
        )
        if (toolName === "read" || toolName === "edit") {
          expect(res.grounded).toBe(true)
          expect(res.groundedPaths).toEqual(expectedUnique)
          expect(res.tool.parameters.properties["filePath"]?.enum).toEqual(expectedUnique)
          expect(res.tool.strict).toBe(true)
        } else {
          expect(res.grounded).toBe(false)
        }
      }
    )
  )

  it("falls back cleanly to selectToolsForZeratulPhase when oa.zealot.action.v1 is unmounted on :8094", async () => {
    clearActionGateCartridgeCacheForTests()
    const endpoint: DecisionEndpoint = {
      baseUrl: "http://127.0.0.1:8094",
      model: "zealot-gate-96m-q8-v1",
      source: "local"
    }
    let postCount = 0
    const unmountedFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith("/v1/cartridges")) {
        return new Response(
          JSON.stringify({
            ok: true,
            cartridges: [
              { id: "oa.zealot.route.v3.4c" },
              { id: "oa.zealot.evidence.v3.7" }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (init?.method === "POST") postCount += 1
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 })
    }

    const scored = await Effect.runPromise(
      scoreActionsWithZealotCartridgeEffect({
        endpoint,
        stateQuery: "Goal: check repo",
        availableTools: SAMPLE_TOOLS,
        fetchImpl: unmountedFetch
      })
    )
    expect(scored).toBeUndefined()
    expect(postCount).toBe(0)

    const decision = evaluateConformalActionGate({
      availableTools: SAMPLE_TOOLS,
      route: "FAST_LOCAL",
      scores: scored?.scores
    })
    expect(decision.zone).toBe("fallback_phase")
    expect(decision.source).toBe("fallback")
    expect(decision.toolChoice).toBe("auto")
    expect(decision.tools.map((t) => t.name)).toEqual(
      selectToolsForZeratulPhase(SAMPLE_TOOLS, { route: "FAST_LOCAL" }).map((t) => t.name)
    )
  })

  it("integrates live mock oa.zealot.action.v1 scoring into ZeratulTurnController and emits actionZone/lockedTool/actionLatencyMs in zeratul.trace.v1", async () => {
    clearActionGateCartridgeCacheForTests()
    const endpoint: DecisionEndpoint = {
      baseUrl: "http://127.0.0.1:18094",
      model: "zealot-gate-96m-q8-v1",
      source: "local"
    }

    const { actions } = formatActionGateCandidates(SAMPLE_TOOLS)
    const readSlotIdx = actions.indexOf("read")
    expect(actions[0]).toBe("ANSWER")
    expect(readSlotIdx).toBe(1)

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith("/v1/cartridges")) {
        return new Response(
          JSON.stringify({
            ok: true,
            cartridges: [{ id: ZEALOT_ACTION_CARTRIDGE_ID }]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url.endsWith("/health")) {
        return new Response(
          JSON.stringify({ ok: true, cartridges: [ZEALOT_ACTION_CARTRIDGE_ID] }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url.endsWith("/v1/zealot/cartridge") && init?.method === "POST") {
        const body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>
        if (String(body["cartridge"] ?? "").includes("action")) {
          return new Response(
            JSON.stringify({
              ok: true,
              cartridge: ZEALOT_ACTION_CARTRIDGE_ID,
              latency_ms: 1.42,
              scores: [
                { index: 0, score: 0.04, logit: -3.1 },
                { index: readSlotIdx, score: 0.94, logit: 2.75 },
                { index: 2, score: 0.11, logit: -2.09 }
              ],
              ranked_indices: [readSlotIdx, 2, 0]
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
      }
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 })
    }

    const memory = new ZeratulWorkingMemory()
    memory.recall("AGENTS.md", 1, 10, "# AGENTS\n")
    const controller = new ZeratulTurnController({
      sessionId: "ses_action_gate_test",
      turnId: "turn_1",
      turnNumber: 1,
      prompt: "Read `AGENTS.md`.",
      memory,
      explicitZealotEndpoint: endpoint,
      autoBootZealot: false,
      fetchImpl: mockFetch,
      executorInfo: { modelId: "local/pq4a", backend: "metal" }
    })

    const prep = await Effect.runPromise(
      controller.prepareRoundEffect({
        roundIndex: 0,
        availableTools: SAMPLE_TOOLS
      })
    )

    expect(prep.actionGate?.zone).toBe("zone2_locked_tool")
    expect(prep.actionGate?.lockedToolName).toBe("read")
    expect(prep.actionGate?.pathEnumGrounded).toBe(true)
    expect(prep.selectedTools).toHaveLength(1)
    expect(prep.selectedTools[0]!.name).toBe("read")
    expect(prep.toolChoice).toEqual({
      type: "function",
      function: { name: "read" }
    })

    const frame = controller.finalizeTurn({ roundsExecuted: 1 })
    expect(frame.schema).toBe("zeratul.trace.v1")
    expect(frame.actionZone).toBe("zone2_locked_tool")
    expect(frame.lockedTool).toBe("read")
    expect(frame.actionLatencyMs).toBeCloseTo(1.42, 2)
    expect(frame.zealotLatenciesMs.actionMs).toBeCloseTo(1.42, 2)
  })

  it("serializes named and required WireToolChoice across Chat Completions, Responses API, and LocalPsionic helpers", () => {
    const localEndpoint: ChatEndpoint = {
      provider: "psionic-local",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "local/pq4a",
      strictTools: true
    }
    const namedChoice: WireToolChoice = {
      type: "function",
      function: { name: "read" }
    }

    // 1. OpenAI Chat Completions wire spec (`providerRequestBuilder.ts`)
    const chatSpec = buildProviderRequestSpec(
      localEndpoint,
      [{ role: "user", content: "Read AGENTS.md" }],
      [SAMPLE_TOOLS[0]!],
      namedChoice,
      "low",
      undefined,
      true,
      undefined,
      undefined,
      undefined,
      { strictTools: true }
    )
    const chatBody = JSON.parse(chatSpec.body) as Record<string, unknown>
    expect(chatBody["tool_choice"]).toEqual(namedChoice)
    expect(chatBody["parallel_tool_calls"]).toBe(false)
    expect(chatSpec.usedStrictTools).toBe(true)

    // 2. OpenAI Responses API wire spec (`responsesCodec.ts`) converts nested Chat named choice to flat Responses choice
    const respPayload = buildResponsesRequestBody({
      model: "local/pq4a",
      messages: [{ role: "user", content: "Read AGENTS.md" }],
      tools: [SAMPLE_TOOLS[0]!],
      toolChoice: namedChoice,
      strictTools: true
    })
    expect(respPayload.tool_choice).toEqual({ type: "function", name: "read" })
    expect(respPayload.parallel_tool_calls).toBe(false)

    // 3. `localPsionicWireHelpers.ts` Chat + Responses helpers
    const localWireTools = serializeLocalOpenAiWireTools([SAMPLE_TOOLS[0]!], true)
    expect(serializeLocalOpenAiToolChoice(namedChoice, localWireTools)).toEqual(namedChoice)
    expect(serializeLocalOpenAiToolChoice("required", localWireTools)).toBe("required")
    // Defensive downgrade to "auto" if named tool is not present in wireTools
    expect(
      serializeLocalOpenAiToolChoice(
        { type: "function", function: { name: "nonexistent" } },
        localWireTools
      )
    ).toBe("auto")

    const localRespBody = serializeLocalResponsesPayload(
      {
        sessionId: "s1",
        turnId: "t1",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a",
        messages: [],
        tools: [SAMPLE_TOOLS[0]!],
        toolChoice: namedChoice,
        strictTools: true
      },
      [{ role: "user", content: "Read AGENTS.md", provenance: "UserAuthored" }],
      { strictTools: true }
    )
    expect(localRespBody["tool_choice"]).toEqual({ type: "function", name: "read" })
    expect(localRespBody["parallel_tool_calls"]).toBe(false)

    // 4. Dual-Mode Boundary: raw frontier cloud mode (direct Neon) keeps tool_choice omitted when undefined
    const cloudNeonEndpoint: ChatEndpoint = {
      provider: "openagents",
      protocol: "openai",
      baseUrl: "https://openagents.com/api/v1",
      model: "google/gemini-4-neon",
      apiKey: "oa_test"
    }
    const cloudSpec = buildProviderRequestSpec(
      cloudNeonEndpoint,
      [
        { role: "system", content: "Stable prefix" },
        { role: "user", content: "Hello" }
      ],
      SAMPLE_TOOLS,
      undefined,
      "medium",
      undefined,
      true
    )
    const cloudBody = JSON.parse(cloudSpec.body) as Record<string, unknown>
    expect(cloudBody["tool_choice"]).toBeUndefined()
    expect((cloudBody["tools"] as ReadonlyArray<unknown>).length).toBe(SAMPLE_TOOLS.length)
  })
})
