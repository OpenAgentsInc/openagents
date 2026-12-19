import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import { RsiTargetKind } from "@openagentsinc/shared/rsi-service.ts"
import {
  ChatSession,
  PSIONIC_INFERENCE_SKILL_REL_PATH,
  RSI_INFERENCE_PLATEAU_STRIKES,
  RsiLoopStore,
  buildActiveRsiSystemContext,
  buildRsiContinuationPrompt,
  createRsiTools,
  createSessionTranscript,
  discoverSkillsWithReport,
  inferRsiTargetKind,
  listSkillSupportingResources,
  loadRsiSessionLoop,
  materializeRsiInferenceTheoryGate,
  parseRsiCommand,
  parseRsiTargetKind,
  runRsiPsionicInferenceShift,
  type ChatEndpoint
} from "../src/index.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, "../../..")

const tempDirs: Array<string> = []
const openServers: Array<http.Server> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (openServers.length > 0) {
    const srv = openServers.pop()
    if (srv) {
      await new Promise<void>((resolve) => srv.close(() => resolve()))
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

interface EphemeralPsionicServerOptions {
  readonly completionTokens: number
  readonly preFirstTokenDelayMs: number
  readonly interChunkDelayMs: number
  readonly prefillDelayMs: number
  readonly lastObservedC1TokPerSec: number
}

async function startEphemeralPsionicServer(
  opts: EphemeralPsionicServerOptions
): Promise<{ readonly baseUrl: string; readonly port: number }> {
  const codeReply = [
    "export function debounce<T extends (...args: unknown[]) => void>(fn: T, ms: number) {",
    "  let timer: ReturnType<typeof setTimeout> | undefined;",
    "  return (...args: Parameters<T>) => {",
    "    if (timer !== undefined) clearTimeout(timer);",
    "    timer = setTimeout(() => { timer = undefined; fn(...args); }, ms);",
    "  };",
    "}"
  ].join("\n")

  const server = http.createServer(async (req, res) => {
    const url = req.url ?? "/"
    const chunks: Array<Buffer> = []
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    const rawBody = Buffer.concat(chunks).toString("utf8")

    if (req.method === "GET" && url.startsWith("/health")) {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ status: "ok", in_flight: 0 }))
      return
    }

    if (req.method === "GET" && url.startsWith("/server_info")) {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          model_id: "Qwen4-35B-A3B-Q4_K_M",
          backend: "psionic-ephemeral-mock",
          kernel_cache_hit: true,
          gpu_resident_bytes: 21_474_836_480,
          host_anon_bytes: 536_870_912,
          peak_footprint_bytes: 22_011_707_392,
          capacities: { max_ctx: 65536 },
          roofline: {
            source: "probed",
            gemm_source: "ephemeral_f16_8k",
            bandwidth_gbs: 530.0,
            peak_tflops_4k: 62.5,
            sustained_tflops_8k: 41.2,
            c1_step_bytes: 2_800_000_000,
            verify_bytes: 2_650_000_000,
            draft_bytes: 150_000_000,
            ceiling_c1_tok_s: 220.0,
            ceiling_cN_tok_s: 510.0,
            ceiling_prefill_4k_tok_s: 2400,
            ceiling_prefill_32k_tok_s: 1950,
            max_full_ctx_slots: 2,
            last_c1_tok_s: opts.lastObservedC1TokPerSec,
            pct_of_c1_ceiling: Math.round((opts.lastObservedC1TokPerSec / 220.0) * 1000) / 10
          }
        })
      )
      return
    }

    if (
      req.method === "POST" &&
      (url.startsWith("/v1/prefix-prewarm") ||
        url.startsWith("/v1/workspace-context") ||
        url.startsWith("/v1/abort"))
    ) {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ ok: true, aborted: 0, in_flight: 0 }))
      return
    }

    if (req.method === "POST" && url.startsWith("/v1/completions")) {
      await new Promise((r) => setTimeout(r, opts.prefillDelayMs))
      const parsed = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {}
      const promptText = String(parsed["prompt"] ?? "")
      const approxPromptTokens = Math.max(16, promptText.trim().split(/\s+/).length)
      const passkeys = Array.from(
        promptText.matchAll(/\[PASSKEY_[A-Z]+=([A-Z0-9]+)\]/g),
        (m) => m[1]!
      )
      const completionText = passkeys.length > 0 ? passkeys.join(", ") : ""
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          id: "cmpl-ephemeral",
          object: "text_completion",
          choices: [{ index: 0, text: completionText, finish_reason: "stop" }],
          usage: {
            prompt_tokens: approxPromptTokens,
            completion_tokens: completionText.length > 0 ? 12 : 0,
            total_tokens: approxPromptTokens + (completionText.length > 0 ? 12 : 0)
          }
        })
      )
      return
    }

    if (req.method === "POST" && url.startsWith("/v1/chat/completions")) {
      const parsed = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {}
      const passkeys = Array.from(
        rawBody.matchAll(/\[PASSKEY_[A-Z]+=([A-Z0-9]+)\]/g),
        (m) => m[1]!
      )
      const fullContent =
        passkeys.length > 0 ? `${passkeys.join(", ")}\n${codeReply}` : codeReply

      if (parsed["stream"] === false) {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            id: "chatcmpl-warmup",
            object: "chat.completion",
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: "READY" },
                finish_reason: "stop"
              }
            ],
            usage: {
              prompt_tokens: 24,
              completion_tokens: 4,
              total_tokens: 28,
              prompt_tokens_details: { cached_tokens: 16 }
            }
          })
        )
        return
      }

      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive"
      })
      const mid = Math.floor(fullContent.length / 2)
      const firstHalf = fullContent.slice(0, mid)
      const secondHalf = fullContent.slice(mid)

      await new Promise((r) => setTimeout(r, opts.preFirstTokenDelayMs))
      res.write(
        `data: ${JSON.stringify({
          id: "chatcmpl-stream",
          choices: [{ index: 0, delta: { role: "assistant", content: firstHalf }, finish_reason: null }]
        })}\n\n`
      )
      await new Promise((r) => setTimeout(r, opts.interChunkDelayMs))
      res.write(
        `data: ${JSON.stringify({
          id: "chatcmpl-stream",
          choices: [{ index: 0, delta: { content: secondHalf }, finish_reason: "stop" }],
          usage: {
            prompt_tokens: 128,
            completion_tokens: opts.completionTokens,
            total_tokens: 128 + opts.completionTokens,
            prompt_tokens_details: { cached_tokens: 96 }
          }
        })}\n\n`
      )
      res.write("data: [DONE]\n\n")
      res.end()
      return
    }

    res.writeHead(404, { "content-type": "application/json" })
    res.end(JSON.stringify({ error: "not_found" }))
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve())
  })
  openServers.push(server)
  const port = (server.address() as AddressInfo).port
  return {
    port,
    baseUrl: `http://127.0.0.1:${port}/v1`
  }
}

describe("SYB-09 (#14882) — psionic-inference-hillclimb skill & /rsi psionic_inference profile", () => {
  it("discovers .agents/skills/psionic-inference-hillclimb/SKILL.md cleanly and verifies required SYB-09 gates", () => {
    const skillFile = path.join(REPO_ROOT, PSIONIC_INFERENCE_SKILL_REL_PATH)
    expect(fs.existsSync(skillFile)).toBe(true)

    const report = discoverSkillsWithReport(REPO_ROOT, {
      homeDir: makeTempDir("syb09-empty-home-"),
      includeBundled: false
    })
    const skill = report.skills.find((s) => s.name === "psionic-inference-hillclimb")
    expect(skill).toBeDefined()
    expect(
      report.warnings.filter((w) => JSON.stringify(w).includes("psionic-inference-hillclimb"))
    ).toEqual([])

    const manifest = listSkillSupportingResources(skill!)
    expect(manifest.entries).toContain("references/kernel-and-roofline-gates.md")

    const md = fs.readFileSync(skillFile, "utf8")
    // 1. Physics & inventory gate
    expect(md).toContain("THEORY.md")
    expect(md).toContain("--probe-roofline")
    expect(md).toContain("8192^3")
    expect(md).toContain("PHYSICS_CEILING_EXCEEDED")
    // 2. 6-tier cheapest-first Psionic lever ladder
    expect(md).toContain("SYB-07")
    expect(md).toContain("--cache-ram")
    expect(md).toContain("Single-ICB")
    expect(md).toContain("DraftVocabHead")
    expect(md).toContain("98.5%")
    expect(md).toContain("dl_choose")
    expect(md).toContain("/v1/workspace-context")
    expect(md).toContain("cached_tokens > 0")
    expect(md).toContain("fast-int8")
    expect(md).toContain("QzCard")
    expect(md).toContain("kernels*.coax")
    // 3. Experiment & 4-level lossless kernel gates
    expect(md).toContain("ctl -> cand -> ctl")
    expect(md).toContain("PLAN.md")
    expect(md).toContain("3-Strike Plateau")
    expect(md).toContain("1..8, 16, 32, 64")
    expect(md).toContain("coax mutate")
    // 4. Hardware isolation (#14680, #14688, SYB-06)
    expect(md).toContain("10-prod-lock.conf")
    expect(md).toContain("psionic-rtx6000-pylon")
    expect(md).toContain("scripts/deploy-psionic-conf.sh")
    expect(md).toContain("/tmp/psionic-metal-heavy.lock")
    expect(md).toContain("80 GiB")
    expect(md).toContain("POST /v1/abort")
  })

  it("supports targetKind: 'psionic_inference' across @openagentsinc/shared and /rsi command parsing", () => {
    expect(Option.isSome(Schema.decodeUnknownOption(RsiTargetKind)("psionic_inference"))).toBe(true)

    expect(parseRsiTargetKind("psionic_inference")).toBe("psionic_inference")
    expect(parseRsiTargetKind("psionic-inference")).toBe("psionic_inference")
    expect(parseRsiTargetKind("inference")).toBe("psionic_inference")

    expect(
      inferRsiTargetKind({
        objective: "Lift PQ4A c1 decode from 84 tok/s to 130 tok/s on Metal 4"
      })
    ).toBe("psionic_inference")
    expect(
      inferRsiTargetKind({
        objective: "Cut JSON parser latency by 20%",
        benchmarkCmd: "pnpm test"
      })
    ).toBe("codebase")

    expect(
      parseRsiCommand(
        '--target psionic_inference --bench "bun apps/psionic-code/scripts/bench-pq4a-tps.ts --interleave" Lift serve speed'
      )
    ).toEqual({
      kind: "start-loop",
      objective: "Lift serve speed",
      targetKind: "psionic_inference",
      benchmarkCmd: "bun apps/psionic-code/scripts/bench-pq4a-tps.ts --interleave",
      direction: "maximize",
      cloud: false
    })
  })

  it("scaffolds THEORY.md + PLAN.md + ledger.jsonl, gates ctl -> cand -> ctl promotions, persists negative results across compactions, and triggers 3-strike plateau STATUS transition", async () => {
    const tmpHome = makeTempDir("syb09-home-")
    const workDir = makeTempDir("syb09-work-")

    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "local/pq4a"
    }
    const transcript = createSessionTranscript({
      cwd: workDir,
      endpoint,
      homeDir: tmpHome,
      sessionId: "syb09-compaction-plateau"
    })
    const session = new ChatSession(
      endpoint,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      workDir,
      transcript,
      { homeDir: tmpHome, persistGoal: true }
    )
    const store = session.getRsiStore()
    const created = store.createLoop({
      objective: "Optimize PQ4A Metal decode throughput from 84 tok/s to 140 tok/s",
      benchmarkCmd: "bun apps/psionic-code/scripts/bench-pq4a-tps.ts --interleave ctl,cand,ctl"
    })
    expect(created.targetKind).toBe("psionic_inference")

    const gated = await materializeRsiInferenceTheoryGate({
      store,
      loop: created,
      cwd: workDir,
      rooflineOverride: {
        modelId: "Qwen4-35B-A3B-Q4_K_M",
        backend: "psionic-metal",
        maxCtx: 65536,
        kernelCacheHit: true,
        source: "cached",
        gemmSource: "m5_matmul2d_f16",
        bandwidthGbs: 530.48,
        peakTflops4k: 62.65,
        sustainedTflops8k: 40.64,
        c1StepBytes: 2_799_501_248,
        verifyBytes: 2_650_000_000,
        draftBytes: 149_501_248,
        ceilingC1TokPerSec: 218.01,
        ceilingCnTokPerSec: 512.4,
        ceilingPrefill4kTokPerSec: 2450,
        ceilingPrefill32kTokPerSec: 1980,
        maxFullCtxSlots: 2,
        lastObservedC1TokPerSec: 84.0,
        pctOfC1Ceiling: 38.5
      }
    })

    expect(fs.existsSync(gated.theoryPath)).toBe(true)
    expect(fs.existsSync(gated.planPath)).toBe(true)
    expect(fs.existsSync(gated.ledgerPath)).toBe(true)

    // Append a custom profiler note under <!-- custom-notes --> to verify PLAN.md sync preserves it
    fs.appendFileSync(gated.planPath, "\n- Custom profiler counter: Single-ICB 0 fallbacks\n", "utf8")

    // Seed baseline
    store.recordExperiment({
      hypothesis: "Initial unmodified PQ4A Metal baseline",
      candidateScoreBps: 8400,
      isBaseline: true
    })

    // Strike 1: Monotonic thermal drift (84 -> 85.5 -> 87 tok/s) -> rejected by ctl -> cand -> ctl!
    const strike1 = store.recordExperiment({
      hypothesis: "Fuse tiny RMSNorm + residual epilogue under active Single-ICB capture",
      lever: "L-C_repo_code_harness",
      candidateScoreBps: 8550,
      interleaved: {
        ctlPre: { repCount: 6, failedCount: 0, primaryMedian: 84.0, ttftMedianMs: 110 },
        cand: { repCount: 6, failedCount: 0, primaryMedian: 85.5, ttftMedianMs: 110 },
        ctlPost: { repCount: 6, failedCount: 0, primaryMedian: 87.0, ttftMedianMs: 110 }
      }
    })
    expect(strike1.receipt.verdict).toBe("rolled_back")
    expect(strike1.receipt.interleavedVerdict).toBe("below_controls")
    expect(strike1.loop.plateauStreak).toBe(1)
    expect(strike1.loop.plateauTriggered).toBe(false)

    // Strike 2: >3.0% secondary TTFT regression despite faster decode -> rejected!
    const strike2 = store.recordExperiment({
      hypothesis: "Software-pipeline 4-stage expert prefetch across M=16 verify rows",
      lever: "L-C_repo_code_harness",
      candidateScoreBps: 9100,
      interleaved: {
        ctlPre: { repCount: 6, failedCount: 0, primaryMedian: 85.0, ttftMedianMs: 100 },
        cand: { repCount: 6, failedCount: 0, primaryMedian: 91.0, ttftMedianMs: 106 },
        ctlPost: { repCount: 6, failedCount: 0, primaryMedian: 85.2, ttftMedianMs: 100 }
      }
    })
    expect(strike2.receipt.verdict).toBe("rolled_back")
    expect(strike2.receipt.interleavedVerdict).toBe("secondary_regression")
    expect(strike2.receipt.regressedMetric).toBe("ttft_p50_ms")
    expect(strike2.loop.plateauStreak).toBe(2)
    expect(strike2.loop.plateauTriggered).toBe(false)

    // Strike 3: Within-noise trial via rsi_record_experiment tool -> triggers 3-strike plateau STATUS!
    const tools = createRsiTools({
      store,
      getCloudAuth: () => undefined,
      getCwd: () => workDir
    })
    const recordTool = tools.find((t) => t.name === "rsi_record_experiment")!
    const strike3Out = await Effect.runPromise(
      recordTool.executeRaw(
        JSON.stringify({
          hypothesis: "Retune simdgroup threadgroup padding from 64 to 128 bytes",
          candidate_score_bps: 8510,
          ctl_pre_median_tok_s: 85.4,
          cand_median_tok_s: 85.1,
          ctl_post_median_tok_s: 85.3,
          interleaved_reps: 6
        }),
        { cwd: workDir, sessionId: "syb09-compaction-plateau", agentId: "main" }
      )
    )
    expect(strike3Out.ok).toBe(true)
    const strike3Json = JSON.parse(strike3Out.content) as {
      readonly verdict: string
      readonly plateauStreak: number
      readonly plateauTriggered: boolean
      readonly escalateLeverHint?: string
    }
    expect(strike3Json.verdict).toBe("rolled_back")
    expect(strike3Json.plateauStreak).toBe(RSI_INFERENCE_PLATEAU_STRIKES)
    expect(strike3Json.plateauTriggered).toBe(true)
    expect(strike3Json.escalateLeverHint).toContain("3-strike plateau reached")

    // Verify PLAN.md transitioned to plateau_bottleneck_review, logged all 3 negative results, & kept custom notes
    const planAtPlateau = fs.readFileSync(gated.planPath, "utf8")
    expect(planAtPlateau).toContain("**Phase:** `plateau_bottleneck_review`")
    expect(planAtPlateau).toContain("### Mandatory 3-Strike Plateau Bottleneck Breakdown (`SYB-09`)")
    expect(planAtPlateau).toContain("Fuse tiny RMSNorm + residual epilogue")
    expect(planAtPlateau).toContain("Software-pipeline 4-stage expert prefetch")
    expect(planAtPlateau).toContain("Retune simdgroup threadgroup padding")
    expect(planAtPlateau).toContain("84.00 / 85.50 / 87.00")
    expect(planAtPlateau).toContain("Custom profiler counter: Single-ICB 0 fallbacks")

    // Verify Negative-Result Ledger survives real ChatSession context compaction AND outbound post-compaction LLM turns!
    const makeMockSse = (text: string): Response =>
      new Response(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: text }, finish_reason: "stop" }],
          usage: { prompt_tokens: 120, completion_tokens: 24 }
        })}\n\ndata: [DONE]\n\n`,
        { status: 200, headers: { "content-type": "text/event-stream" } }
      )

    const seenRequestBodies: Array<string> = []
    const trackingFetch: typeof fetch = async (_input, init) => {
      const bodyStr = String(init?.body ?? "")
      seenRequestBodies.push(bodyStr)
      return makeMockSse("Recorded shift autopsy.")
    }

    // Populate multi-turn history prior to compaction
    for (const msg of [
      "Shift 1: fuse tiny RMSNorm + residual epilogue under Single-ICB.",
      "Shift 2: 4-stage software prefetch on expert weights.",
      "Shift 3: threadgroup padding 128B."
    ]) {
      await Effect.runPromise(
        Stream.runDrain(session.streamTurn(msg, { fetchImpl: trackingFetch }))
      )
    }

    const compactionRes = await Effect.runPromise(
      session.compactHistoryWithDecision("Summarize shifts concisely", {
        fetchImpl: async () =>
          makeMockSse("Compacted summary: 3 shifts executed on PQ4A Metal.")
      })
    )
    expect(compactionRes.beforeMessages).toBeGreaterThanOrEqual(6)
    expect(compactionRes.afterMessages).toBeLessThan(compactionRes.beforeMessages)

    // Run a post-compaction turn and inspect the actual outbound wire payload!
    seenRequestBodies.length = 0
    await Effect.runPromise(
      Stream.runDrain(
        session.streamTurn("Prepare post-plateau bottleneck breakdown.", {
          fetchImpl: trackingFetch
        })
      )
    )
    expect(seenRequestBodies.length).toBeGreaterThanOrEqual(1)
    const postCompactionWireBody = seenRequestBodies[0]!
    expect(postCompactionWireBody).toContain("<rsi_negative_results>")
    expect(postCompactionWireBody).toContain("Fuse tiny RMSNorm + residual epilogue")
    expect(postCompactionWireBody).toContain("Software-pipeline 4-stage expert prefetch")
    expect(postCompactionWireBody).toContain("Retune simdgroup threadgroup padding")
    expect(postCompactionWireBody).toContain("PLATEAU STATUS GATE (3-Strike Rule)")

    const postCompactionLoop = session.getRsiStore().getLoop()!
    expect(postCompactionLoop.negativeResults).toHaveLength(3)
    expect(postCompactionLoop.plateauTriggered).toBe(true)
    expect(buildActiveRsiSystemContext(postCompactionLoop)).toContain("<rsi_negative_results>")
    expect(buildRsiContinuationPrompt(postCompactionLoop)).toContain("PLATEAU STATUS GATE:")

    const diskReloaded = loadRsiSessionLoop(session.getSessionId(), tmpHome)!
    expect(diskReloaded.negativeResults).toHaveLength(3)
    expect(diskReloaded.plateauTriggered).toBe(true)

    // Shift 4: Genuine Challenger win beating both controls -> promotes & resets plateau!
    const winRes = store.recordExperiment({
      hypothesis: "Move target argmax sampling from CPU 248K scan onto Metal GPU kernel (SYB-03)",
      lever: "L-C_repo_code_harness",
      candidateScoreBps: 9420,
      interleaved: {
        ctlPre: { repCount: 6, failedCount: 0, primaryMedian: 85.1, ttftMedianMs: 100 },
        cand: { repCount: 6, failedCount: 0, primaryMedian: 94.2, ttftMedianMs: 101 },
        ctlPost: { repCount: 6, failedCount: 0, primaryMedian: 85.4, ttftMedianMs: 100 }
      }
    })
    expect(winRes.receipt.verdict).toBe("promoted")
    expect(winRes.loop.championScoreBps).toBe(9420)
    expect(winRes.loop.plateauStreak).toBe(0)
    expect(winRes.loop.plateauTriggered).toBe(false)
    // Negative-result ledger remains preserved even after a subsequent promotion!
    expect(winRes.loop.negativeResults).toHaveLength(3)
    const planAfterWin = fs.readFileSync(gated.planPath, "utf8")
    expect(planAfterWin).toContain("**Phase:** `active_hillclimb`")
    expect(planAfterWin).toContain("Fuse tiny RMSNorm + residual epilogue")
  })

  it(
    "executes an end-to-end 1-shift /rsi psionic_inference smoke test against ephemeral 127.0.0.1:0 servers producing valid THEORY.md, PLAN.md, and ledger.jsonl",
    async () => {
      const tmpHome = makeTempDir("syb09-e2e-home-")
      const workDir = makeTempDir("syb09-e2e-work-")
      const lockPath = path.join(workDir, "isolated-bench.lock")

      // Spin up ephemeral control & faster challenger servers on 127.0.0.1:0 (never touching :8093)
      const ctlSrv = await startEphemeralPsionicServer({
        completionTokens: 48,
        preFirstTokenDelayMs: 35,
        interChunkDelayMs: 30,
        prefillDelayMs: 25,
        lastObservedC1TokPerSec: 84.5
      })
      const candFastSrv = await startEphemeralPsionicServer({
        completionTokens: 96,
        preFirstTokenDelayMs: 20,
        interChunkDelayMs: 12,
        prefillDelayMs: 12,
        lastObservedC1TokPerSec: 112.0
      })

      const store = new RsiLoopStore({
        sessionId: "syb09-e2e-shift",
        homeDir: tmpHome,
        persist: true
      })
      store.createLoop({
        objective: "Hill-climb local psionic-qwen4-serve c1 decode throughput from 85 tok/s to 120 tok/s",
        targetKind: "psionic_inference"
      })

      const shiftRes = await runRsiPsionicInferenceShift({
        store,
        cwd: workDir,
        hypothesis: "Enable DraftVocabHead 98.6% ATIF coverage with full-vocab GPU target verify (SYB-03)",
        ctlUrl: ctlSrv.baseUrl,
        candUrl: candFastSrv.baseUrl,
        lever: "L-C_repo_code_harness",
        reps: 6,
        cases: ["t1_cold_ts_codegen"],
        prefillSizes: [4096],
        longPrefillTokens: 2048,
        lockPath,
        allowBattery: true,
        timeoutMs: 45_000
      })

      expect(shiftRes.interleavedDecision.promoted).toBe(true)
      expect(shiftRes.receipt.verdict).toBe("promoted")
      expect(shiftRes.loop.promotionsCount).toBe(1)
      expect(shiftRes.loop.shiftCount).toBe(1)
      expect(fs.existsSync(lockPath)).toBe(false)

      // Verify THEORY.md, PLAN.md, and ledger.jsonl artifacts on disk
      expect(fs.existsSync(shiftRes.theoryPath)).toBe(true)
      expect(fs.existsSync(shiftRes.planPath)).toBe(true)
      expect(fs.existsSync(shiftRes.ledgerPath)).toBe(true)

      const theoryText = fs.readFileSync(shiftRes.theoryPath, "utf8")
      expect(theoryText).toContain("530.00 GB/s")
      expect(theoryText).toContain("41.20 TFLOP/s")
      expect(theoryText).toContain("220.00 tok/s")

      const planText = fs.readFileSync(shiftRes.planPath, "utf8")
      expect(planText).toContain("# PLAN.md — Psionic Inference Hill-Climb Plan")
      expect(planText).toContain("## STATUS")
      expect(planText).toContain("## Negative-Result Ledger")

      const ledgerLines = fs
        .readFileSync(shiftRes.ledgerPath, "utf8")
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
      expect(ledgerLines.length).toBeGreaterThanOrEqual(6) // theory_gate + 3 waves + interleave_verdict + baseline + shift
      const parsedRows = ledgerLines.map((line) => JSON.parse(line) as Record<string, unknown>)
      const modes = parsedRows.map((r) => String(r["mode"]))
      expect(modes).toContain("theory_gate")
      expect(modes).toContain("interleave_wave")
      expect(modes).toContain("interleave_verdict")
      expect(modes).toContain("rsi_shift_receipt")

      const shiftReceiptRows = parsedRows.filter((r) => r["mode"] === "rsi_shift_receipt")
      const promoShiftRow = shiftReceiptRows.find((r) => r["verdict"] === "promoted")
      expect(promoShiftRow).toBeDefined()
      expect(promoShiftRow?.["interleaved_verdict"]).toBe("promote")

      // Shift 2 against a slower candidate verifies real E2E rollback + PLAN.md negative-result append
      const candSlowSrv = await startEphemeralPsionicServer({
        completionTokens: 40,
        preFirstTokenDelayMs: 45,
        interChunkDelayMs: 40,
        prefillDelayMs: 30,
        lastObservedC1TokPerSec: 72.0
      })
      const shift2Res = await runRsiPsionicInferenceShift({
        store,
        cwd: workDir,
        hypothesis: "Unroll MoE router top-k loop 8x causing register spills",
        ctlUrl: candFastSrv.baseUrl,
        candUrl: candSlowSrv.baseUrl,
        lever: "L-C_repo_code_harness",
        reps: 6,
        cases: ["t1_cold_ts_codegen"],
        prefillSizes: [4096],
        lockPath,
        allowBattery: true,
        timeoutMs: 45_000
      })
      expect(shift2Res.interleavedDecision.promoted).toBe(false)
      expect(shift2Res.receipt.verdict).toBe("rolled_back")
      const updatedPlanText = fs.readFileSync(shift2Res.planPath, "utf8")
      expect(updatedPlanText).toContain("Unroll MoE router top-k loop 8x causing register spills")
    },
    60_000
  )
})
