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
import type { ToolWireDefinition } from "../../../tools/workspaceTools.ts"
import {
  ZEALOT_ACTION_ANSWER_SLOT,
  ZEALOT_ACTION_V1_REANCHOR_THRESHOLDS,
  evaluateConformalActionGate,
  loadZealotActionThresholds
} from "../actionGate.ts"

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
})
