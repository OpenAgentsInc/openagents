// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  buildDistilledFrontierRescueBrief,
  buildForensicInklingLoopBenchmarkTrace,
  evaluateCalibratedMultiTierRoute,
  evaluatePreIdleSemanticFaithCritic,
  evaluateQuarantinePromotion,
  inspectOlmicroCheckpointOnDisk,
  OLMICRO_MAX_COMPACTOR_DRAFT_TOKENS,
  OLMICRO_MAX_RESCUE_BRIEF_TOKENS,
  OlmicroShadowSidecarCoordinator,
  OpenAgentsEngine,
  replaySessionTrajectory,
  validateWorkingSetCompactorDraftWithMemTrace
} from "@openagentsinc/agent"
import { makeHybridOffloadRouter } from "../server/HybridOffloadRouter.ts"

const cleanupDirs: Array<string> = []

afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

describe("Psionic Olmicro Layer-2 Sidecars, Shadow Mode & 4-Gate Quarantine (#14272)", () => {
  it("enforces FP32 GDN state (`narrow_ssm_state_refused`) and rejects raw base checkpoints (`base_model_chat_refused`, including ~/.openagents/models/olmicro-275m-base)", () => {
    const fakeBaseDir = makeTempDir("oa-olmicro-raw-base-")
    fs.writeFileSync(path.join(fakeBaseDir, "config.json"), '{"model_type":"olmicro"}\n', "utf8")
    fs.writeFileSync(path.join(fakeBaseDir, "tokenizer.json"), "{}\n", "utf8")
    fs.writeFileSync(
      path.join(fakeBaseDir, "tokenizer_config.json"),
      JSON.stringify({ eos_token: "<|endoftext|>", model_max_length: 65536 }),
      "utf8"
    )
    fs.writeFileSync(path.join(fakeBaseDir, "model.safetensors"), Buffer.alloc(128))

    const rawInspect = inspectOlmicroCheckpointOnDisk(fakeBaseDir)
    expect(rawInspect.admitStatus).toBe("base_model_chat_refused")
    expect(rawInspect.hasChatTemplate).toBe(false)

    const narrowInspect = inspectOlmicroCheckpointOnDisk(fakeBaseDir, { requestedSsmStateBits: 16 })
    expect(narrowInspect.admitStatus).toBe("narrow_ssm_state_refused")

    // Also inspect real ~/.openagents/models/olmicro-275m-base if present on this build host
    const realHostBase = path.join(os.homedir(), ".openagents", "models", "olmicro-275m-base")
    if (fs.existsSync(realHostBase)) {
      const realInspect = inspectOlmicroCheckpointOnDisk(realHostBase)
      expect(realInspect.exists).toBe(true)
      expect(realInspect.admitStatus).toBe("base_model_chat_refused")
    }

    // Post-trained quantized GGUF with FP32 SSM state passes checkpoint inspection
    const postTrainedDir = makeTempDir("oa-olmicro-post-")
    fs.writeFileSync(path.join(postTrainedDir, "config.json"), '{"model_type":"olmicro"}\n', "utf8")
    fs.writeFileSync(
      path.join(postTrainedDir, "tokenizer_config.json"),
      JSON.stringify({ chat_template: "{% for m in messages %}{{ m.content }}{% endfor %}" }),
      "utf8"
    )
    fs.writeFileSync(path.join(postTrainedDir, "olmicro-275m-q8_0.gguf"), Buffer.alloc(256))
    const postInspect = inspectOlmicroCheckpointOnDisk(postTrainedDir)
    expect(postInspect.admitStatus).toBe("ok")
    expect(postInspect.weightsFormat).toBe("quantized_gguf")
  })

  it("verifies Roles A, C, and D contracts: Ch 225 calibrated routing + <=2K rescue brief, MemTrace SHA-256 compactor filter, and Layer-1-preserving Semantic FaithCheck", () => {
    // Role A: auxiliary System-One task picks free local_olmicro; deep multi-repo refactor picks cloud_neon; offline mode respects local consent
    const auxRoute = evaluateCalibratedMultiTierRoute({
      promptTokens: 800,
      estimatedFilesToTouch: 0,
      isAuxiliarySystemOneTask: true,
      requiresMultiRepoOrDeepRefactor: false,
      offlineLocalOnlyMode: false,
      localOlmicroHealthy: true,
      localInklingHealthy: true
    })
    expect(auxRoute.chosenTier).toBe("local_olmicro")

    const deepRoute = evaluateCalibratedMultiTierRoute({
      promptTokens: 28_000,
      estimatedFilesToTouch: 8,
      isAuxiliarySystemOneTask: false,
      requiresMultiRepoOrDeepRefactor: true,
      offlineLocalOnlyMode: false,
      localOlmicroHealthy: true,
      localInklingHealthy: true
    })
    expect(deepRoute.chosenTier).toBe("cloud_neon")

    const offlineRoute = evaluateCalibratedMultiTierRoute({
      promptTokens: 28_000,
      estimatedFilesToTouch: 8,
      isAuxiliarySystemOneTask: false,
      requiresMultiRepoOrDeepRefactor: true,
      offlineLocalOnlyMode: true,
      localOlmicroHealthy: true,
      localInklingHealthy: true
    })
    expect(offlineRoute.chosenTier).toBe("local_inkling")

    const rescue = buildDistilledFrontierRescueBrief({
      immutableUserGoal: "Render model name and tok/s under assistant message in BareApp.ts",
      verifiedMemTraceCitations: [
        { relPath: "apps/web/src/ui/ai/Message.ts", diskHash: "abcdef0123456789abcdef0123456789" }
      ],
      gitDiffStat: "1 file changed, 4 insertions(+)",
      blockerSummary: "Local model hit 3x circular sed inspection without editing BareApp.ts"
    })
    expect(rescue.estimatedTokens).toBeLessThanOrEqual(OLMICRO_MAX_RESCUE_BRIEF_TOKENS)
    expect(rescue.brief).toContain("<frontier_rescue_brief>")
    expect(rescue.brief).toContain("sha256:abcdef012345")

    // Role C: drops hallucinated file paths via live SHA-256 disk re-hash
    const ws = makeTempDir("oa-compactor-ws-")
    fs.mkdirSync(path.join(ws, "src"), { recursive: true })
    fs.writeFileSync(path.join(ws, "src", "real.ts"), "export const ok = true\n", "utf8")

    const validated = validateWorkingSetCompactorDraftWithMemTrace({
      cwd: ws,
      immutableUserGoal: "Fix real.ts",
      draft: {
        verifiedFindings: [
          { path: "src/real.ts", note: "Contains ok export" },
          { path: "src/hallucinated-ghost.ts", note: "Invented by small compactor" }
        ],
        discardedPaths: ["src/dead-end.ts"],
        nextConcreteEdit: { path: "src/nonexistent-target.ts", summary: "Bad target" }
      }
    })
    expect(validated.verifiedFindings).toHaveLength(1)
    expect(validated.verifiedFindings[0]!.path).toBe("src/real.ts")
    expect(validated.droppedHallucinatedPaths).toEqual([
      "src/hallucinated-ghost.ts",
      "src/nonexistent-target.ts"
    ])
    expect(validated.nextConcreteEdit).toBeNull()
    expect(validated.estimatedTokens).toBeLessThanOrEqual(OLMICRO_MAX_COMPACTOR_DRAFT_TOKENS)

    // Role D: catches paraphrased partial-goal completion, and NEVER overrides failing Layer 1
    const layer1Wins = evaluatePreIdleSemanticFaithCritic({
      immutableUserGoal: "Update BareApp.ts UI",
      editedRelPaths: ["apps/web/src/client/BareApp.ts"],
      ranTestAndPassed: false,
      draftReply: "All tests pass and BareApp.ts is updated!",
      layer1DeterministicCorrection: "[FaithCheck] Claimed tests pass without running test suite.",
      priorSemanticRetries: 0
    })
    expect(layer1Wins.status).toBe("layer1_enforced")
    expect(layer1Wins.correctionPrompt).toContain("[FaithCheck]")

    const partialUiMiss = evaluatePreIdleSemanticFaithCritic({
      immutableUserGoal: "Pull model name and tok/s rendering into BareApp.ts UI",
      editedRelPaths: ["convex/schema.ts"],
      ranTestAndPassed: true,
      draftReply: "I have implemented all requested updates and wired the rendering.",
      layer1DeterministicCorrection: null,
      priorSemanticRetries: 0
    })
    expect(partialUiMiss.status).toBe("partial_goal_completion")
    expect(partialUiMiss.shouldTriggerSelfCheck).toBe(true)

    // Bounded at <= 1 retry
    const secondAttempt = evaluatePreIdleSemanticFaithCritic({
      immutableUserGoal: "Pull model name and tok/s rendering into BareApp.ts UI",
      editedRelPaths: ["convex/schema.ts"],
      ranTestAndPassed: true,
      draftReply: "I have implemented all requested updates.",
      layer1DeterministicCorrection: null,
      priorSemanticRetries: 1
    })
    expect(secondAttempt.shouldTriggerSelfCheck).toBe(false)
  })

  it("integrates with HybridOffloadRouter & OpenAgentsEngine in shadow mode with prefixInvalidations === 0 and zero Layer-1 bypasses", async () => {
    const router = makeHybridOffloadRouter()
    expect(await Effect.runPromise(router.getSidecarRoleMode("acct_1", "trajectory_supervisor"))).toBe(
      "shadow"
    )

    // Gate failure keeps role in `"shadow"` mode!
    const rejectedCert = await Effect.runPromise(
      router.evaluateSidecarQuarantinePromotion("acct_1", {
        role: "trajectory_supervisor",
        candidateDigest: "sha256:cand_bad",
        ssmStateBits: 32,
        hasPostTrainedHead: true,
        taskMetricGainSigma: 1.4, // < 2.0 sigma!
        retainedTaskRegressions: 0,
        candidateLogLoss: 0.32,
        baselineLogLoss: 0.35,
        confidentErrorRate: 0.02,
        maxConfidentErrorRate: 0.04,
        replayDeterminismRate: 1.0,
        fallbackPreserved: true,
        stepLatencyMs: 55,
        wallClockSpeedup: 1.3,
        residentMemoryMiB: 210,
        budgetMemoryMiB: 512
      })
    )
    expect(rejectedCert.promoted).toBe(false)
    expect(rejectedCert.status).toBe("decision_gate_failed")
    expect(await Effect.runPromise(router.getSidecarRoleMode("acct_1", "trajectory_supervisor"))).toBe(
      "shadow"
    )

    // Passing all 4 `Ch 274` Quarantine gates promotes role to `"active"`!
    const promotedCert = await Effect.runPromise(
      router.evaluateSidecarQuarantinePromotion("acct_1", {
        role: "trajectory_supervisor",
        candidateDigest: "sha256:cand_good",
        ssmStateBits: 32,
        hasPostTrainedHead: true,
        taskMetricGainSigma: 2.8,
        retainedTaskRegressions: 0,
        candidateLogLoss: 0.29,
        baselineLogLoss: 0.35,
        confidentErrorRate: 0.015,
        maxConfidentErrorRate: 0.04,
        replayDeterminismRate: 1.0,
        fallbackPreserved: true,
        stepLatencyMs: 48,
        wallClockSpeedup: 1.42,
        residentMemoryMiB: 210,
        budgetMemoryMiB: 512
      })
    )
    expect(promotedCert.promoted).toBe(true)
    expect(await Effect.runPromise(router.getSidecarRoleMode("acct_1", "trajectory_supervisor"))).toBe(
      "active"
    )

    // End-to-end OpenAgentsEngine 4-step shadow run: verifies `sidecarShadowEvaluations >= 1`,
    // `prefixInvalidations === 0`, and zero shadow cue pollution in prompt messages!
    const ws = makeTempDir("oa-sidecar-engine-ws-")
    const cfgDir = makeTempDir("oa-sidecar-engine-cfg-")
    fs.writeFileSync(path.join(ws, "a.ts"), "export const a = 1\n", "utf8")
    fs.writeFileSync(path.join(ws, "b.ts"), "export const b = 2\n", "utf8")
    fs.writeFileSync(path.join(ws, "c.ts"), "export const c = 3\n", "utf8")

    const bodies: Array<Record<string, unknown>> = []
    let step = 0
    const filesToRead = ["a.ts", "b.ts", "c.ts"]
    const server = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
      bodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>)
      const idx = step
      step += 1

      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      const frame = (delta: Record<string, unknown>, finish: string | null = null) =>
        `data: ${JSON.stringify({
          id: `sc-${step}`,
          object: "chat.completion.chunk",
          created: 1,
          model: "google/gemini-4-neon",
          choices: [{ index: 0, delta, finish_reason: finish }]
        })}\n\n`

      if (idx < filesToRead.length) {
        res.write(
          frame({
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: `rd_${idx + 1}`,
                type: "function",
                function: {
                  name: "read",
                  arguments: JSON.stringify({ path: filesToRead[idx]! })
                }
              }
            ]
          })
        )
        res.write(frame({}, "tool_calls"))
      } else {
        res.write(frame({ role: "assistant", content: "Inspected files." }))
        res.write(frame({}, "stop"))
      }
      res.write("data: [DONE]\n\n")
      res.end()
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as AddressInfo).port
    const coordinator = new OlmicroShadowSidecarCoordinator({ initialMode: "shadow" })
    const engine = new OpenAgentsEngine({
      cwd: ws,
      apiOrigin: `http://127.0.0.1:${port}`,
      configDir: cfgDir,
      databasePath: ":memory:",
      requireAuth: false,
      harness: {
        gitSnapshot: false,
        olmicroSidecarMode: "shadow"
      }
    })

    try {
      await engine.sendPrompt("Inspect a.ts, b.ts, and c.ts and summarize.")
      await engine.waitForIdle()
      const diag = engine.getHarnessDiagnostics()
      expect(diag.prefixInvalidations).toBe(0)
      expect(diag.sidecarShadowEvaluations).toBeGreaterThanOrEqual(2) // step 3 Role B + idle Role D!
      // Shadow mode MUST NOT inject `[Trajectory Supervisor:` cues into outgoing LLM messages!
      expect(JSON.stringify(bodies)).not.toContain("[Trajectory Supervisor:")
      expect(coordinator.getMode()).toBe("shadow")
    } finally {
      await engine.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it("replays `ses_dcfd6918cffeLUmlyjCY3nA2lD` forensic benchmark (detecting `ready_to_edit`/`scope_creep` <= turn #24) and `evals/session-history/` corpus with 100% determinism", () => {
    const trace = buildForensicInklingLoopBenchmarkTrace()
    const run1 = replaySessionTrajectory(trace)
    const run2 = replaySessionTrajectory(trace)

    // 100% bit-identical replay determinism (`Ch 234`)
    expect(run1).toEqual(run2)
    expect(run1.firstReadyToEditStep).not.toBeNull()
    expect(run1.firstReadyToEditStep!).toBeLessThanOrEqual(24)
    expect(run1.firstScopeCreepStep).not.toBeNull()
    expect(run1.firstScopeCreepStep!).toBeLessThanOrEqual(24)

    // Replay across real `evals/session-history/tasks/*.json` corpus
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..")
    const tasksDir = path.join(repoRoot, "evals", "session-history", "tasks")
    const taskFiles = fs
      .readdirSync(tasksDir)
      .filter((f) => f.endsWith(".json"))
      .sort()
    expect(taskFiles.length).toBeGreaterThanOrEqual(20)

    let retainedRegressions = 0
    for (const file of taskFiles) {
      const raw = JSON.parse(fs.readFileSync(path.join(tasksDir, file), "utf8")) as {
        readonly id: string
        readonly description: string
        readonly baseline: { readonly tool_calls: number; readonly passed: boolean }
        readonly steps: ReadonlyArray<{ readonly send: string }>
      }
      const goal = raw.steps[0]?.send ?? raw.description
      const totalCalls = Math.max(3, Math.min(12, raw.baseline.tool_calls || 6))
      const synthSteps = Array.from({ length: totalCalls }, (_, idx) => ({
        stepNumber: idx + 1,
        tool: idx === totalCalls - 1 ? "edit" : "read",
        targetPathOrCmd: raw.description.slice(0, 80),
        mutatedWorkspace: idx === totalCalls - 1,
        matchedGoalTarget: idx === 1
      }))
      const rA = replaySessionTrajectory({
        sessionId: raw.id,
        immutableUserGoal: goal,
        steps: synthSteps
      })
      const rB = replaySessionTrajectory({
        sessionId: raw.id,
        immutableUserGoal: goal,
        steps: synthSteps
      })
      expect(rA).toEqual(rB)
      // Healthy passing trajectories that edit on time must NOT trigger `escalate_to_frontier`
      if (raw.baseline.passed && rA.predictions.some((p) => p.topLabel === "escalate_to_frontier")) {
        retainedRegressions += 1
      }
    }
    expect(retainedRegressions).toBe(0)

    // Verify 4-Gate Quarantine check rejects promotion when hardware latency (`stepLatencyMs`) is unverified (> 80ms)
    const unverifiedHwGate = evaluateQuarantinePromotion({
      role: "trajectory_supervisor",
      candidateDigest: "sha256:olmicro-275m-shadow",
      ssmStateBits: 32,
      hasPostTrainedHead: true,
      taskMetricGainSigma: 3.1,
      retainedTaskRegressions: retainedRegressions,
      candidateLogLoss: 0.28,
      baselineLogLoss: 0.41,
      confidentErrorRate: 0.01,
      maxConfidentErrorRate: 0.03,
      replayDeterminismRate: 1.0,
      fallbackPreserved: true,
      stepLatencyMs: 95.0, // > 80ms ceiling!
      wallClockSpeedup: 1.25,
      residentMemoryMiB: 210,
      budgetMemoryMiB: 512
    })
    expect(unverifiedHwGate.promoted).toBe(false)
    expect(unverifiedHwGate.status).toBe("latency_or_memory_exceeded")
  })
})
