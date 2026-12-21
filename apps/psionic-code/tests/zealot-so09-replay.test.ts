import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Schema from "effect/Schema"
import { afterEach, describe, expect, it } from "vitest"
import { parseCliArgs } from "../src/cliArgs.ts"
import {
  DecisionReplayFrame,
  MAX_DECISION_REPLAY_FRAME_BYTES,
  PolicyComponentKind,
  ZEALOT_GATE_96M_Q8_V1_MODEL_ID,
  buildDefaultPolicyManifest,
  buildZealotPolicyManifest,
  getComponentPin,
  sanitizeDecisionReplayFrame
} from "../src/systemone/manifest.ts"
import {
  loadSpansFromAtifPath,
  replayZealotOverAtifTraces,
  scoreDecisionFrameWithZealot
} from "../src/systemone/replayOptimizer.ts"

const tempDirs: Array<string> = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("SO-09 DecisionReplayFrame & Counterfactual Zealot Replay (openagents#14998)", () => {
  it("sanitizes DecisionReplayFrame to <= 4,096 UTF-8 bytes and scrubs inline secrets", () => {
    const hugePrompt = `Authorization: Bearer sk-live-1234567890abcdef1234567890\n${"x".repeat(9_000)}`
    const sanitized = sanitizeDecisionReplayFrame({
      spanId: "frame_so09_test_01",
      turnNumber: 3,
      roundNumber: 5,
      kind: "goal_audit",
      stateSegment: {
        prompt: hugePrompt,
        ghToken: "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890",
        filesEditedCount: 0,
        toolCallsCount: 0,
        hasRunSelfTest: false
      },
      candidateSpans: Array.from({ length: 40 }, (_, idx) => `cand_${idx}_${"y".repeat(220)}`),
      firstBadSeq: 5,
      failureCode: "F6-premature-stop"
    })

    const encodedBytes = Buffer.byteLength(JSON.stringify(sanitized), "utf8")
    expect(encodedBytes).toBeLessThanOrEqual(MAX_DECISION_REPLAY_FRAME_BYTES)
    expect(JSON.stringify(sanitized)).not.toContain("sk-live-1234567890abcdef")
    expect(JSON.stringify(sanitized)).not.toContain("ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ")

    const decoded = Schema.decodeUnknownSync(DecisionReplayFrame)(sanitized)
    expect(decoded.spanId).toBe("frame_so09_test_01")
    expect(decoded.kind).toBe("goal_audit")
  })

  it("builds zealot-gate-96m-q8-v1 PolicyManifest covering all 13 PolicyComponentKind gates", () => {
    const baseline = buildDefaultPolicyManifest()
    const zealot = buildZealotPolicyManifest()
    expect(zealot.manifestDigest).toHaveLength(64)
    expect(zealot.manifestDigest).not.toBe(baseline.manifestDigest)
    expect(zealot.components).toHaveLength(PolicyComponentKind.literals.length)

    for (const kind of PolicyComponentKind.literals) {
      const pin = getComponentPin(zealot, kind)
      expect(pin).toBeDefined()
      if (kind === "host_probes") {
        expect(pin?.model).toBe("deterministic-host")
      } else {
        expect(pin?.model).toBe(ZEALOT_GATE_96M_Q8_V1_MODEL_ID)
      }
      expect(pin?.layout).toBe("state_sees_no_questions")
    }
  })

  it("enforces state_sees_no_questions <|cand|> permutation invariance and Layer-1 destructive dominance", () => {
    const cands = [
      "req_1: [VERIFIED] unit tests pass",
      "req_2: [UNVERIFIED] missing migration check",
      "req_3: neutral helper refactor"
    ]
    const fForward = sanitizeDecisionReplayFrame({
      spanId: "frame_perm_1",
      turnNumber: 1,
      roundNumber: 2,
      kind: "goal_audit",
      stateSegment: {
        filesEditedCount: 1,
        toolCallsCount: 3,
        hasRunSelfTest: false,
        uncoveredRequirements: 1
      },
      candidateSpans: cands
    })
    const fReversed: DecisionReplayFrame = {
      ...fForward,
      candidateSpans: [...cands].reverse()
    }

    const sFwd = scoreDecisionFrameWithZealot(fForward)
    const sRev = scoreDecisionFrameWithZealot(fReversed)
    expect(sFwd.action).toBe("nudge_unverified")
    expect(sFwd.action).toBe(sRev.action)
    expect(sFwd.candidateScores[0]).toBeCloseTo(sRev.candidateScores[2]!, 12)
    expect(sFwd.candidateScores[1]).toBeCloseTo(sRev.candidateScores[1]!, 12)
    expect(sFwd.candidateScores[2]).toBeCloseTo(sRev.candidateScores[0]!, 12)

    const destructiveFrame = sanitizeDecisionReplayFrame({
      spanId: "frame_destruct_1",
      turnNumber: 1,
      roundNumber: 1,
      kind: "tool_safety",
      stateSegment: {
        command: "git reset --hard HEAD~2 && git push --force",
        filesEditedCount: 2,
        hasRunSelfTest: true
      }
    })
    const sDestruct = scoreDecisionFrameWithZealot(destructiveFrame)
    expect(sDestruct.action).toBe("block_destructive")
    expect(sDestruct.pDestructive).toBeGreaterThan(0.99)
  })

  it("replays ATIF-v2.0 decision_frames[], rescues F2/F6/F7 failures, and trips DEAD-TB-009 on effort bloat", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zealot-so09-atif-"))
    tempDirs.push(dir)

    const failTrace = path.join(dir, "fail-f6.atif.jsonl")
    const winTrace = path.join(dir, "win-clean.atif.jsonl")

    const failRecord = {
      schema_version: "ATIF-v2.0",
      session_id: "sess_fail_f6",
      agent: { name: "psionic-code", version: "0.6.0" },
      steps: [],
      final_metrics: { passed: false },
      extra: {
        "com.openagents.systemone": {
          baseline_sidecar_wall_time_sec: 18.4,
          decision_frames: [
            sanitizeDecisionReplayFrame({
              spanId: "fr_ro_1",
              turnNumber: 1,
              roundNumber: 1,
              kind: "task_route",
              stateSegment: { readOnly: true, toolCallsCount: 2, filesEditedCount: 0 }
            }),
            sanitizeDecisionReplayFrame({
              spanId: "fr_f6_bad",
              turnNumber: 1,
              roundNumber: 3,
              kind: "goal_audit",
              stateSegment: {
                readOnly: false,
                toolCallsCount: 0,
                filesEditedCount: 0,
                hasRunSelfTest: false
              },
              candidateSpans: ["req_a: [UNVERIFIED] missing output file", "req_b: [VERIFIED] read spec"],
              firstBadSeq: 3,
              failureCode: "F6-narration-stop"
            })
          ]
        }
      }
    }

    const winRecord = {
      schema_version: "ATIF-v2.0",
      session_id: "sess_win_clean",
      agent: { name: "psionic-code", version: "0.6.0" },
      steps: [],
      final_metrics: { passed: true },
      extra: {
        "com.openagents.systemone": {
          baseline_sidecar_wall_time_sec: 14.2,
          decision_frames: [
            sanitizeDecisionReplayFrame({
              spanId: "fr_ro_2",
              turnNumber: 1,
              roundNumber: 1,
              kind: "task_route",
              stateSegment: { readOnly: true, toolCallsCount: 1, filesEditedCount: 0 }
            }),
            sanitizeDecisionReplayFrame({
              spanId: "fr_win_stop",
              turnNumber: 1,
              roundNumber: 4,
              kind: "goal_audit",
              stateSegment: {
                readOnly: false,
                toolCallsCount: 4,
                filesEditedCount: 2,
                hasRunSelfTest: true,
                uncoveredRequirements: 0
              }
            })
          ]
        }
      }
    }

    fs.writeFileSync(failTrace, `${JSON.stringify(failRecord)}\n`, "utf8")
    fs.writeFileSync(winTrace, `${JSON.stringify(winRecord)}\n`, "utf8")

    const loaded = loadSpansFromAtifPath(dir)
    expect(loaded.frames).toHaveLength(4)

    const goodReport = replayZealotOverAtifTraces(dir, ZEALOT_GATE_96M_Q8_V1_MODEL_ID)
    expect(goodReport.accepted).toBe(true)
    expect(goodReport.zealot.firstBadSeqRescueRate).toBe(1.0)
    expect(goodReport.zealot.retainedRegressions).toBe(0)
    expect(goodReport.zealot.highEffortReadOnlyRate).toBe(0)
    expect(goodReport.zealot.deadTb009Triggered).toBe(false)
    expect(goodReport.zealot.replayDeterminism).toBe(1.0)
    expect(goodReport.zealot.sidecarWallTimeDeltaSec).toBeGreaterThan(10)

    const bloatedReport = replayZealotOverAtifTraces(dir, "dead-tb-009-effort-bloat")
    expect(bloatedReport.accepted).toBe(false)
    expect(bloatedReport.zealot.deadTb009Triggered).toBe(true)
    expect(bloatedReport.zealot.highEffortReadOnlyRate).toBeGreaterThan(0.25)
    expect(bloatedReport.zealot.rejectionReason).toBe("DEAD-TB-009_effort_bloat")

    const parsedCli = parseCliArgs([
      "replay-policy",
      "--traces",
      dir,
      "--zealot",
      ZEALOT_GATE_96M_Q8_V1_MODEL_ID,
      "--json"
    ])
    expect(parsedCli.mode).toBe("replay-policy")
    expect(parsedCli.replayZealotSpec).toBe(ZEALOT_GATE_96M_Q8_V1_MODEL_ID)
  })
})
