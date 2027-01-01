import fs from "node:fs"
import path from "node:path"
import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import { DecisionSettingsArtifactV1 } from "@openagentsinc/shared/reanchor.ts"
import {
  ZEALOT_ACTION_V1_CALIBRATION,
  ZEALOT_ACTION_V1_CARTRIDGE_SPEC,
  ZEALOT_ACTION_V1_GCS_URL
} from "../../../sidecars/catalogZealotV5.ts"
import { buildZealotGateSpawnArgs, type ZeratulZealotDiskInspection } from "../../../sidecars/zeratulZealotStack.ts"
import type { ToolWireDefinition } from "../../../tools/workspaceTools.ts"
import {
  ZEALOT_ACTION_ANSWER_SLOT,
  ZEALOT_ACTION_V1_REANCHOR_THRESHOLDS,
  evaluateConformalActionGate,
  getDefaultZealotActionThresholds,
  loadZealotActionThresholds,
  runConformalActionGateForRoundEffect
} from "../actionGate.ts"
import {
  ZERATUL_BARE_SYSTEM_DIRECTIVE,
  ZERATUL_LOCAL_SYSTEM_DIRECTIVE,
  compileZeratulRoundContext
} from "../contextCompiler.ts"
import { ZeratulWorkingMemory } from "../workingMemory.ts"
import * as Effect from "effect/Effect"

const SAMPLE_TOOLS: ReadonlyArray<ToolWireDefinition> = [
  { name: "repo_map", description: "Show repository file tree", parameters: { type: "object", properties: {} } },
  { name: "repo_log", description: "Inspect recent git commit history", parameters: { type: "object", properties: {} } },
  { name: "read", description: "Read exact lines from a file", parameters: { type: "object", properties: { path: { type: "string" } } } },
  { name: "edit", description: "Apply a surgical edit", parameters: { type: "object", properties: { path: { type: "string" } } } }
]

describe("oa.zealot.action.v1 catalog pin & $0 ReAnchor calibration (#15166)", () => {
  it("pins exact 1,748,712-byte SHA-256 and GCS URI in catalogZealotV5", () => {
    expect(ZEALOT_ACTION_V1_CARTRIDGE_SPEC.id).toBe("oa.zealot.action.v1")
    expect(ZEALOT_ACTION_V1_CARTRIDGE_SPEC.fileName).toBe("oa.zealot.action.v1.zct1")
    expect(ZEALOT_ACTION_V1_CARTRIDGE_SPEC.expectedBytes).toBe(1_748_712)
    expect(ZEALOT_ACTION_V1_CARTRIDGE_SPEC.sha256).toBe(
      "f7dda6d6d58ccb5365ab08339804393f6f98e0b8e51190b62bb054fc069d5419"
    )
    expect(ZEALOT_ACTION_V1_GCS_URL).toContain("/zealot-v1/zealot-action-v1/oa.zealot.action.v1.zct1")
    expect(ZEALOT_ACTION_V1_CALIBRATION.maxPeerCos).toBeLessThan(0.02)
  })

  it("loads and validates DecisionSettingsArtifactV1 from disk matching builtin ReAnchor pins", () => {
    const artifactPath = path.resolve(
      import.meta.dirname,
      "../../../../../../evals/zealot-gate/receipts/action-v1-reanchor-settings.json"
    )
    expect(fs.existsSync(artifactPath)).toBe(true)
    const raw = JSON.parse(fs.readFileSync(artifactPath, "utf8"))
    const decoded = Schema.decodeUnknownSync(DecisionSettingsArtifactV1)(raw)
    expect(decoded.modelIdentity).toBe(`oa.zealot.action.v1@${ZEALOT_ACTION_V1_CARTRIDGE_SPEC.sha256}`)
    expect(decoded.artifactDigest).toBe(ZEALOT_ACTION_V1_CALIBRATION.artifactDigest)

    const loaded = loadZealotActionThresholds({ artifactPath })
    expect(loaded.source).toBe("artifact")
    expect(loaded.tauAnswer).toBeCloseTo(ZEALOT_ACTION_V1_REANCHOR_THRESHOLDS.tauAnswer, 6)
    expect(loaded.tauHigh).toBeCloseTo(ZEALOT_ACTION_V1_REANCHOR_THRESHOLDS.tauHigh, 6)
    expect(loaded.marginDelta).toBeCloseTo(ZEALOT_ACTION_V1_REANCHOR_THRESHOLDS.marginDelta, 6)
    expect(loaded.qAlpha).toBeCloseTo(ZEALOT_ACTION_V1_REANCHOR_THRESHOLDS.qAlpha, 6)
  })

  it("steers Zone 1 (ANSWER), Zone 2 (locked tool), and Zone 3 (pruned shortlist) with ReAnchor thresholds", () => {
    const th = loadZealotActionThresholds()

    const z1 = evaluateConformalActionGate({
      availableTools: SAMPLE_TOOLS,
      route: "FAST_LOCAL",
      thresholds: th,
      scores: [
        { action: ZEALOT_ACTION_ANSWER_SLOT, score: 0.9148, logit: 3.56 },
        { action: "repo_map", score: 0.05 },
        { action: "repo_log", score: 0.1 },
        { action: "read", score: 0.22 }
      ]
    })
    expect(z1.zone).toBe("zone1_answer")
    expect(z1.toolChoice).toBe("none")
    expect(z1.tools).toEqual([])

    const z2 = evaluateConformalActionGate({
      availableTools: SAMPLE_TOOLS,
      route: "FAST_LOCAL",
      thresholds: th,
      scores: [
        { action: ZEALOT_ACTION_ANSWER_SLOT, score: 0.027 },
        { action: "repo_map", score: 0.174 },
        { action: "repo_log", score: 0.8804, logit: 2.99 },
        { action: "read", score: 0.11 }
      ]
    })
    expect(z2.zone).toBe("zone2_locked_tool")
    expect(z2.lockedToolName).toBe("repo_log")
    expect(z2.tools.map((t) => t.name)).toEqual(["repo_log"])

    const z3 = evaluateConformalActionGate({
      availableTools: SAMPLE_TOOLS,
      route: "THINK_LOCAL",
      thresholds: th,
      scores: [
        { action: ZEALOT_ACTION_ANSWER_SLOT, score: 0.2 },
        { action: "repo_map", score: 0.55 },
        { action: "repo_log", score: 0.42 },
        { action: "read", score: 0.12 }
      ]
    })
    expect(z3.zone).toBe("zone3_pruned_menu")
    expect(z3.toolChoice).toBe("auto")
    expect(z3.tools.map((t) => t.name)).toContain("repo_map")
  })

  it("wires ReAnchor calibrated thresholds by default in runConformalActionGateForRoundEffect", async () => {
    const defaults = getDefaultZealotActionThresholds()
    expect(defaults.tauAnswer).toBeCloseTo(ZEALOT_ACTION_V1_REANCHOR_THRESHOLDS.tauAnswer, 6)
    expect(defaults.tauHigh).toBeCloseTo(ZEALOT_ACTION_V1_REANCHOR_THRESHOLDS.tauHigh, 6)
    expect(defaults.marginDelta).toBeCloseTo(ZEALOT_ACTION_V1_REANCHOR_THRESHOLDS.marginDelta, 6)

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith("/v1/cartridges") || url.endsWith("/health")) {
        return new Response(JSON.stringify({ ok: true, cartridges: ["oa.zealot.action.v1"] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      // p(ANSWER) = 0.78 >= tauAnswer (0.748888), < old uncalibrated 0.85 -> must fire Zone 1!
      return new Response(
        JSON.stringify({
          ok: true,
          cartridge: "oa.zealot.action.v1",
          latency_ms: 2.1,
          scores: [
            { index: 0, score: 0.78, logit: 1.9 },
            { index: 1, score: 0.08, logit: -2.4 },
            { index: 2, score: 0.05, logit: -2.9 }
          ],
          ranked_indices: [0, 1, 2]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    const memory = new ZeratulWorkingMemory()
    memory.updateGoalFromTurnPrompt("Summarize verified finding.")
    const decision = await Effect.runPromise(
      runConformalActionGateForRoundEffect({
        endpoint: { baseUrl: "http://127.0.0.1:18894", source: "local", model: "zealot-gate-96m-q8-v1" },
        memory,
        availableTools: SAMPLE_TOOLS,
        route: "FAST_LOCAL",
        roundIndex: 1,
        workingMemorySummary: "Read complete.",
        consecutiveReadOnlyRounds: 1,
        hasFailedVerification: false,
        allowPathEnumGrounding: true,
        fetchImpl: mockFetch
      })
    )
    expect(decision.zone).toBe("zone1_answer")
    expect(decision.toolChoice).toBe("none")
    expect(decision.tools).toEqual([])
  })

  it("includes verified oa.zealot.action.v1 in buildZealotGateSpawnArgs", () => {
    const fakeDisk: ZeratulZealotDiskInspection = {
      modelsRootDir: "/tmp/models",
      modelDir: "/tmp/models/zealot-gate-96m-q8-v1",
      binaryPath: "/tmp/bin/psionic-zealot-gate-serve",
      trunkPath: "/tmp/models/zealot-gate-96m-q8-v1/zealot-gate-96m-q8-v1.zq8",
      trunkSha256: "deadbeef",
      tokenizerPath: "/tmp/models/zealot-gate-96m-q8-v1/zealot-bpe-32k.zbpe",
      tokenizerSha256: "deadbeef",
      cartridgesDir: "/tmp/models/zealot-gate-96m-q8-v1/cartridges-v3.8-active9",
      cartridges: [
        {
          id: "oa.zealot.route.v3.4c",
          fileName: "oa.zealot.route.v3.4c.zct1",
          path: "/tmp/models/zealot-gate-96m-q8-v1/cartridges-v3.8-active9/oa.zealot.route.v3.4c.zct1",
          bytes: 1_750_264,
          sha256: "aaa",
          verified: true
        }
      ],
      routeAgyCartridge: {
        id: "oa.zealot.route-agy.v2",
        fileName: "oa.zealot.route-agy.v2.zct1",
        path: "/tmp/models/zealot-gate-96m-q8-v1/cartridges-v3.8-active9/oa.zealot.route-agy.v2.zct1",
        bytes: 1_751_040,
        sha256: "bbb",
        verified: true
      },
      actionCartridge: {
        id: "oa.zealot.action.v1",
        fileName: "oa.zealot.action.v1.zct1",
        path: "/tmp/models/zealot-gate-96m-q8-v1/cartridges-action/oa.zealot.action.v1.zct1",
        bytes: 1_748_712,
        sha256: ZEALOT_ACTION_V1_CARTRIDGE_SPEC.sha256,
        verified: true
      },
      missingItems: [],
      allArtifactsReady: true,
      trunkReady: true
    }

    const { spawnArgs } = buildZealotGateSpawnArgs({ disk: fakeDisk, port: 8094 })
    expect(spawnArgs).toContain(
      "/tmp/models/zealot-gate-96m-q8-v1/cartridges-action/oa.zealot.action.v1.zct1"
    )
    expect(spawnArgs).toContain(
      "/tmp/models/zealot-gate-96m-q8-v1/cartridges-v3.8-active9/oa.zealot.route-agy.v2.zct1"
    )
  })

  it("prevents OOD companion plugin tools from crowding out core workspace tools in Zone-3 abstention", () => {
    const toolsWithPlugins: ReadonlyArray<ToolWireDefinition> = [
      { name: "forensics_scan_transcript", description: "Scan transcripts", parameters: { type: "object", properties: {} } },
      { name: "issue_verify_closure_gate", description: "Verify issue closure", parameters: { type: "object", properties: {} } },
      { name: "fleet_tpu_probe", description: "Probe TPU fleet", parameters: { type: "object", properties: {} } },
      { name: "read", description: "Read a file", parameters: { type: "object", properties: { path: { type: "string" } } } },
      { name: "grep", description: "Search files", parameters: { type: "object", properties: { pattern: { type: "string" } } } },
      { name: "edit", description: "Edit a file", parameters: { type: "object", properties: { path: { type: "string" } } } },
      { name: "bash", description: "Run shell", parameters: { type: "object", properties: { command: { type: "string" } } } }
    ]
    const decision = evaluateConformalActionGate({
      availableTools: toolsWithPlugins,
      route: "FAST_LOCAL",
      thresholds: ZEALOT_ACTION_V1_REANCHOR_THRESHOLDS,
      scores: [
        { action: ZEALOT_ACTION_ANSWER_SLOT, score: 0.1 },
        { action: "forensics_scan_transcript", score: 0.44 },
        { action: "issue_verify_closure_gate", score: 0.43 },
        { action: "fleet_tpu_probe", score: 0.42 },
        { action: "read", score: 0.35 },
        { action: "grep", score: 0.31 },
        { action: "edit", score: 0.28 },
        { action: "bash", score: 0.25 }
      ]
    })
    expect(decision.zone).toBe("zone3_pruned_menu")
    const names = decision.tools.map((t) => t.name)
    expect(names).toEqual(["read", "grep", "edit", "bash"])
  })

  it("never Zone-2 locks schema-blind meta-proxy tools like call_dynamic_tool (prevents forced blind calls on check-ins)", () => {
    const toolsWithDynamic: ReadonlyArray<ToolWireDefinition> = [
      ...SAMPLE_TOOLS,
      {
        name: "call_dynamic_tool",
        description: "Invoke a deferred dynamic tool",
        parameters: { type: "object", properties: { name: { type: "string" } } }
      },
      {
        name: "ask_user_question",
        description: "Ask the user a structured question",
        parameters: { type: "object", properties: { questions: { type: "array" } } }
      }
    ]
    const decision = evaluateConformalActionGate({
      availableTools: toolsWithDynamic,
      route: "FAST_LOCAL",
      thresholds: ZEALOT_ACTION_V1_REANCHOR_THRESHOLDS,
      scores: [
        { action: ZEALOT_ACTION_ANSWER_SLOT, score: 0.2 },
        { action: "call_dynamic_tool", score: 0.95, logit: 4.1 },
        { action: "read", score: 0.1 }
      ]
    })
    expect(decision.zone).toBe("zone3_pruned_menu")
    expect(decision.lockedToolName).toBeUndefined()
    expect(decision.toolChoice).toBe("auto")
  })

  it("blocks Zone-1 zero-tool ANSWER on Round 0 when user explicitly requests bash/git command execution", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith("/v1/cartridges") || url.endsWith("/health")) {
        return new Response(JSON.stringify({ ok: true, cartridges: ["oa.zealot.action.v1"] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      return new Response(
        JSON.stringify({
          ok: true,
          cartridge: "oa.zealot.action.v1",
          latency_ms: 2.0,
          scores: [
            { index: 0, score: 0.94, logit: 3.8 },
            { index: 1, score: 0.41, logit: -0.3 },
            { index: 2, score: 0.12, logit: -2.0 }
          ],
          ranked_indices: [0, 1, 2]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    const memory = new ZeratulWorkingMemory()
    memory.updateGoalFromTurnPrompt("Run `git rev-parse --short HEAD` via bash and return ONLY the commit hash.")
    const toolsWithBash: ReadonlyArray<ToolWireDefinition> = [
      { name: "bash", description: "Run shell command", parameters: { type: "object", properties: { command: { type: "string" } } } },
      ...SAMPLE_TOOLS
    ]
    const decision = await Effect.runPromise(
      runConformalActionGateForRoundEffect({
        endpoint: { baseUrl: "http://127.0.0.1:18894", source: "local", model: "zealot-gate-96m-q8-v1" },
        memory,
        availableTools: toolsWithBash,
        route: "FAST_LOCAL",
        roundIndex: 0,
        workingMemorySummary: "none",
        consecutiveReadOnlyRounds: 0,
        hasFailedVerification: false,
        allowPathEnumGrounding: true,
        fetchImpl: mockFetch
      })
    )
    expect(decision.zone).not.toBe("zone1_answer")
    expect(decision.tools.map((t) => t.name)).toContain("bash")
  })

  it("does not inject Bare mode directive during zone1_answer when session has tools enabled", () => {
    const memory = new ZeratulWorkingMemory()
    memory.updateGoalFromTurnPrompt("r u there")

    const zone1Compiled = compileZeratulRoundContext({
      memory,
      route: "FAST_LOCAL",
      roundIndex: 0,
      selectedToolNames: [],
      availableToolCount: 8
    })
    expect(zone1Compiled.systemPrompt).toContain(ZERATUL_LOCAL_SYSTEM_DIRECTIVE)
    expect(zone1Compiled.systemPrompt).not.toContain("Bare mode has no tools")

    const trueBareCompiled = compileZeratulRoundContext({
      memory,
      route: "FAST_LOCAL",
      roundIndex: 0,
      selectedToolNames: [],
      availableToolCount: 0
    })
    expect(trueBareCompiled.systemPrompt).toContain(ZERATUL_BARE_SYSTEM_DIRECTIVE)
  })

  it("preserves bash in Zone-3 menu on explicit shell prompts even when edit/write/read/grep score higher", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith("/v1/cartridges") || url.endsWith("/health")) {
        return new Response(JSON.stringify({ ok: true, cartridges: ["oa.zealot.action.v1"] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      return new Response(
        JSON.stringify({
          ok: true,
          cartridge: "oa.zealot.action.v1",
          latency_ms: 2.0,
          scores: [
            { index: 0, score: 0.05 },
            { index: 1, score: 0.48 }, // edit
            { index: 2, score: 0.46 }, // write
            { index: 3, score: 0.44 }, // read
            { index: 4, score: 0.42 }, // grep
            { index: 5, score: 0.02 }  // bash (scored lowest by gate!)
          ],
          ranked_indices: [1, 2, 3, 4, 0, 5]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    const memory = new ZeratulWorkingMemory()
    memory.updateGoalFromTurnPrompt("Run `git rev-parse --short HEAD` via bash and return ONLY the commit hash.")
    const tools: ReadonlyArray<ToolWireDefinition> = [
      { name: "edit", description: "Edit file", parameters: { type: "object", properties: {} } },
      { name: "write", description: "Write file", parameters: { type: "object", properties: {} } },
      { name: "read", description: "Read file", parameters: { type: "object", properties: {} } },
      { name: "grep", description: "Search files", parameters: { type: "object", properties: {} } },
      { name: "bash", description: "Run shell command", parameters: { type: "object", properties: { command: { type: "string" } } } }
    ]
    const decision = await Effect.runPromise(
      runConformalActionGateForRoundEffect({
        endpoint: { baseUrl: "http://127.0.0.1:18894", source: "local", model: "zealot-gate-96m-q8-v1" },
        memory,
        availableTools: tools,
        route: "FAST_LOCAL",
        roundIndex: 0,
        workingMemorySummary: "none",
        consecutiveReadOnlyRounds: 0,
        hasFailedVerification: false,
        allowPathEnumGrounding: true,
        fetchImpl: mockFetch
      })
    )
    expect(decision.zone).toBe("zone3_pruned_menu")
    expect(decision.tools.map((t) => t.name)).toContain("bash")
    expect(decision.tools.length).toBeLessThanOrEqual(4)
  })
})
