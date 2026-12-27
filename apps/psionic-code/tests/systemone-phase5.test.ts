import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import { buildAtifDocument } from "../src/chat/atif.ts"
import { DEFAULT_DECISION_GATE_SETTINGS, DecisionAuditStore } from "../src/chat/decisionGate.ts"
import { ChatTurnEvent } from "../src/chat/provider.ts"
import { makeToolCallId } from "../src/contracts/ids.ts"
import { main as runCliMain, parseCliArgs } from "../src/cli.ts"
import { clearActiveCliSettingsContext } from "../src/runtime/settingsCascade.ts"
import {
  harvestGotchaCandidate,
  runBackgroundDiffRiskReview,
  runBackgroundRsiAutopsy,
  shouldHarvestGotchaCandidate
} from "../src/systemone/background.ts"
import { ContainerSelftestTelemetryTracker } from "../src/systemone/containerTactics.ts"
import { buildDefaultPolicyManifest } from "../src/systemone/manifest.ts"
import { attachConcurrentTurnMonitor } from "../src/systemone/monitor.ts"
import {
  buildSignedNipOptRecord,
  exportCalibrationLoraRows,
  loadSpansFromAtifPath,
  replayPolicyOverAtifTraces,
  verifyNipOptRecord
} from "../src/systemone/replayOptimizer.ts"

const tempDirs: Array<string> = []
const servers: Array<http.Server> = []

function startMockDecision(
  handler: (questions: Record<string, { readonly type: string }>) => Record<string, unknown>
): Promise<string> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      if (req.url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ ok: true, status: "ok", backend: "metal" }))
        return
      }
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(c))
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          readonly questions: Record<string, { readonly type: string }>
        }
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(
          JSON.stringify({
            model: "nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16",
            answers: handler(body.questions),
            layout: "state_sees_no_questions",
            latency_ms: 15
          })
        )
      })
    })
    servers.push(srv)
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      resolve(`http://127.0.0.1:${port}`)
    })
  })
}

afterEach(async () => {
  clearActiveCliSettingsContext()
  while (servers.length > 0) {
    const s = servers.pop()
    if (s) await new Promise<void>((r) => s.close(() => r()))
  }
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()
    if (d) fs.rmSync(d, { recursive: true, force: true })
  }
})

describe("SO-07 Concurrent Monitor, Shared-Evidence Background Workers, Offline Replay & NIP-OPT", () => {
  it("monitors live ChatTurnEvent streams for secret egress and tool loops without dropping events", async () => {
    const store = new DecisionAuditStore()
    const source = Stream.fromIterable([
      ChatTurnEvent.cases.ToolCallResult.make({
        id: makeToolCallId("t1"),
        name: "bash",
        summary: "run build",
        preview: "error 1",
        ok: false,
        durationMs: 12
      }),
      ChatTurnEvent.cases.ToolCallResult.make({
        id: makeToolCallId("t2"),
        name: "bash",
        summary: "run build",
        preview: "error 2",
        ok: false,
        durationMs: 14
      }),
      ChatTurnEvent.cases.ToolCallResult.make({
        id: makeToolCallId("t3"),
        name: "bash",
        summary: "run build",
        preview: "error 3",
        ok: false,
        durationMs: 15
      }),
      ChatTurnEvent.cases.Delta.make({
        text: "Leaked key: sk-proj-ABCDEF1234567890abcdefghij123456"
      }),
      ChatTurnEvent.cases.Done.make({ text: "done", reasoning: "" })
    ])

    const monitored = await Effect.runPromise(
      Stream.runCollect(
        attachConcurrentTurnMonitor(source, {
          userPrompt: "Fix the build",
          store
        })
      )
    )
    const arr = [...monitored]
    const notices = arr.filter((e) => ChatTurnEvent.guards.SystemOneNotice(e))
    expect(notices.some((n) => n.summary.includes("Repeated tool failures"))).toBe(true)
    expect(notices.some((n) => n.summary.includes("secret/PII"))).toBe(true)
    expect(arr.some((e) => ChatTurnEvent.guards.Done(e))).toBe(true)
    expect(store.getReceipts().some((r) => r.kind === "monitor_signal")).toBe(true)
  })

  it("runs shared-evidence diff risk review, gotcha harvesting, and RSI autopsy", async () => {
    const url = await startMockDecision((qs) => {
      if ("regression_risk" in qs) {
        return {
          regression_risk: {
            type: "score",
            score: 2.4,
            confidence: 0.88,
            legend: { "0": "low", "1": "med", "2": "high", "3": "crit" },
            probabilities: { "0": 0.05, "1": 0.1, "2": 0.25, "3": 0.6 }
          },
          security_risk: { type: "noul", noul: 0.78, confidence: 0.78, probabilities: { false: 0.22, true: 0.78 } },
          needs_tests: { type: "noul", noul: 0.85, confidence: 0.85, probabilities: { false: 0.15, true: 0.85 } }
        }
      }
      return {
        failure_mode: {
          type: "choice",
          choice: "F6_premature_finish",
          confidence: 0.91,
          probabilities: { F6_premature_finish: 0.91 }
        }
      }
    })
    const ep = { baseUrl: url, model: "nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16", source: "explicit" as const }
    const enabledSettings = { ...DEFAULT_DECISION_GATE_SETTINGS, enabled: true }
    const store = new DecisionAuditStore()

    const review = await Effect.runPromise(
      runBackgroundDiffRiskReview(
        ep,
        {
          changedFiles: ["src/authToken.ts"],
          diffText: "- if (!token.startsWith('oa_')) throw new Error()\n+ return token"
        },
        enabledSettings,
        store
      )
    )
    expect(review.fallback).toBe(false)
    expect(review.flagged).toBe(true)
    expect(review.regressionRiskScore).toBeCloseTo(2.4, 2)

    const gotcha = harvestGotchaCandidate({
      failureSummary: "rg waited 1500ms on piped stdin without explicit '.' path",
      fixSummary: "always pass '.' as final path arg to rg under execFile",
      targetFiles: ["apps/psionic-code/src/systemone/turnBriefing.ts"]
    })
    expect(gotcha.markdownEntry).toContain("turnBriefing.ts")
    expect(
      shouldHarvestGotchaCandidate({
        failureSummary: "rg waited 1500ms on piped stdin without explicit '.' path",
        fixSummary: "always pass '.' as final path arg to rg under execFile"
      })
    ).toBe(true)

    // #15104: reject transient git push / heredoc dump noise & avoid leaking synthetic /app on local bash writes
    expect(
      shouldHarvestGotchaCandidate({
        failureSummary:
          "bash(cd ~/work/openagents && mkdir -p docs/audits && cat > docs/audits/convex.md <<'EOF'): exit 1",
        fixSummary: "Audit complete and pushed to main."
      })
    ).toBe(false)
    expect(
      shouldHarvestGotchaCandidate({
        failureSummary: "git push origin main failed: non-fast-forward updates were rejected",
        fixSummary: "Rebased and pushed."
      })
    ).toBe(false)

    const tracker = new ContainerSelftestTelemetryTracker()
    tracker.recordRound([
      {
        toolName: "bash",
        rawArgs: JSON.stringify({ command: "cat > docs/audits/convex.md <<'EOF'\nhi\nEOF" }),
        ok: true,
        mutated: true,
        summary: "exit 0",
        content: "exit 0"
      }
    ])
    expect(tracker.snapshot().filesEdited).toEqual(["docs/audits/convex.md"])
    expect(tracker.snapshot().filesEdited).not.toContain("/app")

    const autopsy = await Effect.runPromise(
      runBackgroundRsiAutopsy(
        ep,
        {
          objective: "Improve parser throughput",
          benchmarkOutput: "FAIL: missed regression test on empty input"
        },
        enabledSettings,
        store
      )
    )
    expect(autopsy.failureMode).toBe("F6_premature_finish")
  })

  it("runs $0-executor offline ATIF-v2.0 replay, exports calibration LoRA rows & verified NIP-OPT via CLI", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-replay-"))
    tempDirs.push(dir)

    const baseline = buildDefaultPolicyManifest({ name: "baseline-v1" })
    const store = new DecisionAuditStore(128, baseline)
    store.record({
      id: "dec_r1",
      kind: "turn_briefing",
      model: "nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16",
      layout: "state_sees_no_questions",
      latencyMs: 30,
      fallback: false,
      verdict: "files=1",
      probabilities: { "src/a.ts": 0.6 },
      timestamp: new Date().toISOString()
    })
    store.record({
      id: "dec_r2",
      kind: "turn_briefing",
      model: "nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16",
      layout: "state_sees_no_questions",
      latencyMs: 28,
      fallback: false,
      verdict: "files=1",
      probabilities: { "src/b.ts": 0.92 },
      timestamp: new Date().toISOString()
    })

    const spans = store.getSpans()
    const atif = buildAtifDocument({
      sessionId: "sess_replay_1",
      cwd: dir,
      model: "local/pq4a",
      provider: "psionic-pq4a",
      executionMode: "local",
      history: [
        { role: "user", content: "Inspect src/b.ts" },
        { role: "assistant", content: "Done." }
      ],
      decisionReceipts: store.getReceipts(),
      policyManifest: baseline,
      componentSpans: spans,
      // Label span 0 as false positive (0.60 should NOT have been selected) and span 1 as true positive (0.92)
      replayLabels: {
        [spans[0]!.spanId]: false,
        [spans[1]!.spanId]: true
      }
    })
    const traceFile = path.join(dir, "session1.atif.jsonl")
    fs.writeFileSync(traceFile, atif.canonical_jsonl, "utf8")

    // Candidate raises turn_briefing threshold from 0.55 -> 0.75 (eliminates false positive -> lowers Brier!)
    const candidatePath = path.join(dir, "candidate-policy.json")
    fs.writeFileSync(
      candidatePath,
      JSON.stringify({
        name: "candidate-thr-075",
        components: [{ kind: "turn_briefing", threshold: 0.75 }]
      }),
      "utf8"
    )
    const loraOut = path.join(dir, "calibration-lora.jsonl")
    const nipOptOut = path.join(dir, "nip-opt.json")

    const parsed = parseCliArgs([
      "replay-policy",
      "--traces",
      dir,
      "--policy",
      candidatePath,
      "--export-lora",
      loraOut,
      "--export-nip-opt",
      nipOptOut,
      "--json"
    ])
    expect(parsed.mode).toBe("replay-policy")

    const candidateManifest = buildDefaultPolicyManifest({
      name: "candidate-thr-075",
      components: [{ kind: "turn_briefing", threshold: 0.75 }]
    })
    const report = replayPolicyOverAtifTraces(dir, candidateManifest, baseline)
    expect(report.executorCostUsd).toBe(0)
    expect(report.spansReplayed).toBe(2)
    expect(report.verdictFlips).toBe(1)
    expect(report.candidateBrier).toBeLessThan(report.baselineBrier)
    expect(report.accepted).toBe(true)

    const nip = buildSignedNipOptRecord(report, "test-signing-key")
    expect(verifyNipOptRecord(nip, "test-signing-key")).toBe(true)
    expect(verifyNipOptRecord({ ...nip, candidateBrier: 0.99 }, "test-signing-key")).toBe(false)

    const loraRows = exportCalibrationLoraRows(loadSpansFromAtifPath(dir).items)
    expect(loraRows).toHaveLength(2)
    expect(loraRows[0]?.label).toBe("false")
    expect(loraRows[1]?.label).toBe("true")

    // Exercise the actual CLI entrypoint end-to-end with isolated configDir
    const isolatedConfigDir = path.join(dir, "cli-config")
    fs.mkdirSync(isolatedConfigDir, { recursive: true })
    const prevConfigDir = process.env["PSIONIC_CONFIG_DIR"]
    process.env["PSIONIC_CONFIG_DIR"] = isolatedConfigDir
    let exitCode: number
    try {
      exitCode = await runCliMain([
        "replay-policy",
        "--traces",
        dir,
        "--policy",
        candidatePath,
        "--export-lora",
        loraOut,
        "--export-nip-opt",
        nipOptOut
      ])
    } finally {
      if (prevConfigDir === undefined) delete process.env["PSIONIC_CONFIG_DIR"]
      else process.env["PSIONIC_CONFIG_DIR"] = prevConfigDir
      clearActiveCliSettingsContext()
    }
    expect(exitCode).toBe(0)
    expect(fs.existsSync(loraOut)).toBe(true)
    expect(fs.existsSync(nipOptOut)).toBe(true)
    const writtenNip = JSON.parse(fs.readFileSync(nipOptOut, "utf8")) as ReturnType<
      typeof buildSignedNipOptRecord
    >
    expect(verifyNipOptRecord(writtenNip)).toBe(true)
  })
})
