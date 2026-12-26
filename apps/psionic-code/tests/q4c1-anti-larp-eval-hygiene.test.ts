import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { describe, expect, it } from "vitest"
import {
  auditDonorEvalSixGramDisjointness,
  auditStrictEvalCompletionGate,
  QWEN4_STRICT_THINK_CLOSE_TOKEN_ID
} from "@openagentsinc/agent/psionic-engine/rsi/pq4aBenchCore.ts"
import {
  extractPsionicCompletionTelemetry,
  QWEN4_THINK_CLOSE_TOKEN_ID,
  verifyStrictQwen4EvalCompletion
} from "../src/chat/localPsionic/qwen4WireNormalizer.ts"
import { evaluateQ4c1EmptyShelfTelemetry } from "../src/chat/localPsionic/probesAndHealthGenerate.ts"
import {
  auditPostNullspaceBiasCalibration,
  evaluateZeroSgdProbe0p5Feasibility
} from "../src/systemone/replayOptimizer.ts"
import {
  auditPromptAndResponseSixGramDisjointness,
  buildStackQuarantineInputFromPin,
  checkCh247Blindness,
  runStackStageAAdmission
} from "../src/systemone/stackQuarantineGate.ts"

describe("Q4C1 Anti-LARP Eval Hygiene & Zero-SGD Probe Feasibility (#15091)", () => {
  it("authenticates strict eos + token-ID 248069 </think> and rejects text-only .split('</think>') spoofing", () => {
    const validPayload = {
      stop_reason: "eos",
      choices: [
        {
          finish_reason: "stop",
          message: {
            role: "assistant",
            reasoning_content: "Check edge cases.",
            content: "def add(a: int, b: int) -> int:\n    return a + b"
          }
        }
      ],
      psionic_telemetry: {
        active_cartridge_id: "oa.qwen4.6b-coding-alg.v1",
        token_id_closed_think: true,
        think_close_token_id: QWEN4_THINK_CLOSE_TOKEN_ID,
        think_tokens: 12,
        answer_tokens: 14,
        dropped_route_mass: {
          prefill_mean: 0.012,
          prefill_p95: 0.031,
          early_think_mean: 0.015,
          max_layer: 0.044,
          prefill_tokens: 28,
          early_think_tokens: 12
        }
      }
    }

    const okRes = verifyStrictQwen4EvalCompletion(validPayload, { maxDroppedRouteMass: 0.25 })
    expect(okRes.passed).toBe(true)
    expect(okRes.tokenIdClosedThink).toBe(true)
    expect(okRes.telemetry?.activeCartridgeId).toBe("oa.qwen4.6b-coding-alg.v1")
    expect(okRes.telemetry?.droppedRouteMass?.prefillMean).toBeCloseTo(0.012, 6)

    // Spoofed literal "</think>" inside unclosed / max_tokens or unauthenticated text must be rejected (CALE-14)
    const spoofedTextPayload = {
      stop_reason: "eos",
      choices: [
        {
          finish_reason: "stop",
          message: {
            role: "assistant",
            content: "Reasoning mentions literal </think> string in prose without token 248069"
          }
        }
      ],
      psionic_telemetry: {
        token_id_closed_think: false,
        think_close_token_id: QWEN4_THINK_CLOSE_TOKEN_ID
      }
    }
    const spoofRes = verifyStrictQwen4EvalCompletion(spoofedTextPayload)
    expect(spoofRes.passed).toBe(false)
    expect(spoofRes.rejectionReason).toBe("unauthenticated_text_think_split_rejected")

    // Truncated at max_tokens or aborted on repeat_loop / empty_shelf must fail strict grading
    expect(
      verifyStrictQwen4EvalCompletion({ ...validPayload, stop_reason: "max_tokens" })
        .rejectionReason
    ).toBe("max_tokens_truncated")
    expect(
      verifyStrictQwen4EvalCompletion({ ...validPayload, stop_reason: "repeat_loop" })
        .rejectionReason
    ).toBe("repeat_loop_abort")
    expect(
      verifyStrictQwen4EvalCompletion({ ...validPayload, stop_reason: "empty_shelf" })
        .rejectionReason
    ).toBe("empty_shelf_abort")

    // Explicit completion_token_ids array also authenticates token 248069
    const tokenArrRes = verifyStrictQwen4EvalCompletion({
      stop_reason: "eos",
      completion_token_ids: [248068, 101, 202, QWEN4_STRICT_THINK_CLOSE_TOKEN_ID, 555, 777],
      choices: [{ finish_reason: "stop", message: { role: "assistant", content: "42" } }]
    })
    expect(tokenArrRes.passed).toBe(true)
    expect(extractPsionicCompletionTelemetry(validPayload)?.thinkTokens).toBe(12)
  })

  it("scans BOTH donor prompts AND teacher response bodies for 6-word n-gram leaks + Ch. 247 tb2_vault10_holdout blindness", () => {
    const heldOut = [
      {
        id: "eval-rust-borrow-01",
        prompt: "Implement a lock free ring buffer with atomic acquire release indices in Rust.",
        referenceSolution:
          "pub struct RingBuffer<T> { head: AtomicUsize, tail: AtomicUsize, mask: usize, buffer: Box<[UnsafeCell<MaybeUninit<T>>]> }"
      }
    ]

    // Clean donor prompt, BUT teacherResponse leaks a 6-word span from held-out referenceSolution (CALE-13)!
    const leakyTeacherDonors = [
      {
        id: "donor-clean-prompt-leaky-body",
        prompt: "Show an idiomatic Rust concurrency primitive example.",
        teacherResponse:
          "Use head AtomicUsize tail AtomicUsize mask usize buffer Box UnsafeCell for zero-lock queues."
      }
    ]

    const rsiAudit = auditDonorEvalSixGramDisjointness(leakyTeacherDonors, heldOut)
    expect(rsiAudit.passed).toBe(false)
    expect(rsiAudit.promptOverlapCount).toBe(0)
    expect(rsiAudit.responseOverlapCount).toBeGreaterThan(0)
    expect(rsiAudit.flags).toContain("NGRAM_OVERLAP_LEAK")

    const sqAudit = auditPromptAndResponseSixGramDisjointness(leakyTeacherDonors, heldOut)
    expect(sqAudit.passed).toBe(false)
    expect(sqAudit.responseOverlaps).toBeGreaterThan(0)

    // Stage A of StackQuarantineGate rejects teacher-response 6-gram overlap AND tb2_vault10_holdout splits!
    const baseInput = buildStackQuarantineInputFromPin()
    const stageALeaky = runStackStageAAdmission({
      ...baseInput,
      donorTraces: leakyTeacherDonors,
      heldOutEvalSuite: heldOut
    })
    expect(stageALeaky.passed).toBe(false)
    expect(
      stageALeaky.rejectionReasons.some((r) => r.startsWith("teacher_response_eval_6gram_overlap:"))
    ).toBe(true)

    expect(checkCh247Blindness("datasets/tb2_vault10_holdout/case_04.jsonl").clean).toBe(false)
    expect(checkCh247Blindness("datasets/tb41_confirm/case_01.jsonl").clean).toBe(false)
    expect(checkCh247Blindness("datasets/tb41_vault/case_02.jsonl").clean).toBe(false)

    // Strict RSI completion helper mirrors token-ID 248069 + eos rule
    const strictFail = auditStrictEvalCompletionGate({
      stopReason: "eos",
      tokenIdClosedThink: false,
      answerText: "42",
      requireThinking: true
    })
    expect(strictFail.passed).toBe(false)
    expect(strictFail.flags).toContain("UNAUTHENTICATED_THINK_CLOSE")
  })

  it("separates 6s probe_0p5 separable tasks (>= 0.90 AUROC) from multi-hop tasks (< 0.65 AUROC) and catches post-Null(U) bias drift", () => {
    // 1. Separable System-1 task (e.g., destructive shell guard) with large uncalibrated +9.5 donor bias
    const separableExamples = Array.from({ length: 20 }, (_, i) => {
      const pos = i >= 10
      return {
        id: `shell-${i}`,
        labelPositive: pos,
        logitDiff: 9.5 + (pos ? 2.4 + (i % 3) * 0.2 : -2.3 - (i % 3) * 0.2)
      }
    })
    const sepReport = evaluateZeroSgdProbe0p5Feasibility({
      taskName: "flag_destructive_shell",
      examples: separableExamples,
      elapsedMs: 5_420
    })
    expect(sepReport.verdict).toBe("separable_zealot_zct1")
    expect(sepReport.recommendedTarget).toBe("zealot-96m-zct1")
    expect(sepReport.auroc).toBeGreaterThanOrEqual(0.99)
    expect(sepReport.rawAccuracy).toBe(0.5) // uncalibrated +9.5 bias predicts all positive!
    expect(sepReport.calibratedAccuracy).toBe(1.0) // donorBias centering recovers 100% accuracy!
    expect(sepReport.withinSixSecGate).toBe(true)

    // 2. Non-separable multi-hop bug localization task (jev_bug-style, AUROC < 0.65) -> routes to PQ4A, never ZCT1
    const multiHopExamples = Array.from({ length: 20 }, (_, i) => ({
      id: `jev-bug-${i}`,
      labelPositive: i % 2 === 1,
      logitDiff: ((i * 7) % 5) * 0.1 - 0.2
    }))
    const nonSepReport = evaluateZeroSgdProbe0p5Feasibility({
      taskName: "jev_multihop_bug",
      examples: multiHopExamples,
      elapsedMs: 5_810
    })
    expect(nonSepReport.auroc).toBeLessThan(0.65)
    expect(nonSepReport.verdict).toBe("non_separable_escalate_pq4a")
    expect(nonSepReport.recommendedTarget).toBe("pq4a-35b")

    // 3. Post-Null(U_benign) Wave-1 Zealot-Verify threshold drift (-3.4 logit shift -> p ~ 0.03)
    const driftedLogits = Array.from({ length: 24 }, (_, i) =>
      i >= 12 ? -1.1 + (i % 3) * 0.15 : -5.6 - (i % 3) * 0.15
    )
    const balancedLabels = Array.from({ length: 24 }, (_, i) => i >= 12)
    const biasAudit = auditPostNullspaceBiasCalibration({
      cartridgeId: "oa.zealot.verify.v3.4",
      postProjectionLogits: driftedLogits,
      balancedLabels
    })
    expect(biasAudit.balanced).toBe(true)
    expect(biasAudit.driftDetected).toBe(true)
    expect(biasAudit.recalibrationRequired).toBe(true)
    expect(biasAudit.rawAccuracy).toBe(0.5)
    expect(biasAudit.centeredAccuracy).toBe(1.0)
    expect(biasAudit.brierImprovement).toBeGreaterThan(0.15)
  })

  propTest(
    "probe_0p5 AUROC & calibrated accuracy are invariant to arbitrary constant additive logit shifts",
    property(
      gen.array(gen.int({ min: -80, max: 80 }).map((n) => n / 10), {
        minLength: 10,
        maxLength: 20
      }),
      gen.array(gen.int({ min: -80, max: 80 }).map((n) => n / 10), {
        minLength: 10,
        maxLength: 20
      }),
      gen.int({ min: -250, max: 250 }).map((n) => n / 10),
      (posLogits, negLogits, shift) => {
        const baseExamples = [
          ...posLogits.map((v, i) => ({ id: `p${i}`, logitDiff: v, labelPositive: true })),
          ...negLogits.map((v, i) => ({ id: `n${i}`, logitDiff: v, labelPositive: false }))
        ]
        const shiftedExamples = baseExamples.map((ex) => ({
          ...ex,
          logitDiff: ex.logitDiff + shift
        }))
        const r0 = evaluateZeroSgdProbe0p5Feasibility({
          taskName: "pbt_shift_invariance",
          examples: baseExamples,
          elapsedMs: 1_000
        })
        const r1 = evaluateZeroSgdProbe0p5Feasibility({
          taskName: "pbt_shift_invariance",
          examples: shiftedExamples,
          elapsedMs: 1_000
        })
        expect(Math.abs(r0.auroc - r1.auroc)).toBeLessThanOrEqual(1e-6)
        expect(Math.abs(r0.calibratedAccuracy - r1.calibratedAccuracy)).toBeLessThanOrEqual(1e-6)
        expect(Math.abs(r0.brierScore - r1.brierScore)).toBeLessThanOrEqual(1e-5)
      }
    )
  )
})

describe("Q4C1 Phase 3b: Empty-Shelf Escalation, 16 GB Tier Selection & <1s Hot-Swap", () => {
  it("selects 16 GB Q4C1 tier on <32 GB unified memory with 0 impact on >=32 GB full 35B PQ4A", async () => {
    const { selectQwen4ExecutionTier } = await import("@openagentsinc/agent/sidecars/catalog.ts")

    const mac16 = selectQwen4ExecutionTier(
      {
        platform: "darwin",
        arch: "arm64",
        backend: "metal",
        systemRamGB: 16,
        systemRamMB: 16_384,
        workingSetMB: 12_288,
        gpuVramTotalGB: 16,
        gpuVramTotalMB: 16_384,
        gpuVramFreeMB: 12_288,
        freeDiskBytes: 80 * 1024 * 1024 * 1024,
        unifiedMemory: true
      },
      { workspaceProfile: "rust", ignoreDiskSpace: true }
    )
    expect(mac16.tier).toBe("q4c1_6b_specialist")
    expect(mac16.cartridgeSpec?.profile).toBe("rust")
    expect(mac16.emptyShelfEscalationEnabled).toBe(true)

    const mac64 = selectQwen4ExecutionTier(
      {
        platform: "darwin",
        arch: "arm64",
        backend: "metal",
        systemRamGB: 64,
        systemRamMB: 65_536,
        workingSetMB: 49_152,
        gpuVramTotalGB: 64,
        gpuVramTotalMB: 65_536,
        gpuVramFreeMB: 49_152,
        freeDiskBytes: 120 * 1024 * 1024 * 1024,
        unifiedMemory: true
      },
      { workspaceProfile: "rust", ignoreDiskSpace: true }
    )
    expect(mac64.tier).toBe("full_35b_pq4a")
    expect(mac64.cartridgeSpec).toBeNull()
    expect(mac64.emptyShelfEscalationEnabled).toBe(false)
  })

  it("mounts workspace-keyed Q4C1 cartridges via POST /v1/qwen4/cartridge/mount and blocks direct vendor fallback URLs", async () => {
    const fs = await import("node:fs")
    const os = await import("node:os")
    const path = await import("node:path")
    const { discoverInstalledQ4c1Cartridges } = await import(
      "@openagentsinc/agent/sidecars/qwen4LocalPaths.ts"
    )
    const { ensureWorkspaceQ4c1CartridgeMounted } = await import(
      "../src/chat/localPsionic/probesAndHealthGenerate.ts"
    )
    const {
      ZeratulTurnController,
      ZeratulWorkingMemory
    } = await import("@openagentsinc/agent/psionic-engine/zeratul/index.ts")
    const {
      isApprovedQ4c1EscalationTargetUrl,
      recordQ4c1CompletionAndEvaluateEscalation
    } = await import("../src/systemone/zeratulEscalation.ts")

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-q4c1-test-"))
    try {
      const wsRust = path.join(tmpRoot, "ws-rust")
      fs.mkdirSync(wsRust, { recursive: true })
      fs.writeFileSync(path.join(wsRust, "Cargo.toml"), "[package]\nname = 'demo'\n")

      const cartDir = path.join(tmpRoot, "cartridges", "qwen4-6b-rust-v1")
      fs.mkdirSync(cartDir, { recursive: true })
      fs.writeFileSync(path.join(cartDir, "cartridge.q4c1"), Buffer.alloc(64, 0x42))
      fs.writeFileSync(
        path.join(cartDir, "cartridge_manifest.json"),
        JSON.stringify({
          schema: "openagents.psionic.q4c1-cartridge.v1",
          cartridge_id: "qwen4-6b-rust-v1",
          profile: "6b_specialist",
          ple_enabled: true,
          dn_out_compressed: false,
          density_gu: 1.0,
          density_dn: 1.0,
          shard_file: "cartridge.q4c1",
          pad_ratio: 1.046875,
          has_shared_down_delta: true
        })
      )
      fs.writeFileSync(path.join(cartDir, "SHA256SUMS"), "00  cartridge.q4c1\n")

      const installed = discoverInstalledQ4c1Cartridges(path.join(tmpRoot, "cartridges"))
      expect(installed).toHaveLength(1)
      expect(installed[0]?.profile).toBe("rust")

      const mountedCalls: Array<{ url: string; body: string }> = []
      const fakeFetch: typeof fetch = async (input, init) => {
        mountedCalls.push({ url: String(input), body: String(init?.body ?? "") })
        return new Response(
          JSON.stringify({
            ok: true,
            cartridge_id: "qwen4-6b-rust-v1",
            profile: "6b_specialist",
            elapsed_ms: 284.5,
            has_shared_down_delta: true,
            pad_ratio: 1.046875
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      }

      const receipt = await ensureWorkspaceQ4c1CartridgeMounted({
        baseUrlOrPort: "http://127.0.0.1:18093",
        cwd: wsRust,
        installedCartridges: installed,
        fetchImpl: fakeFetch,
        enforceLocalOnly: true
      })
      expect(receipt?.ok).toBe(true)
      expect(receipt?.cartridgeId).toBe("qwen4-6b-rust-v1")
      expect(receipt?.elapsedMs).toBeLessThan(1_000)
      expect(mountedCalls).toHaveLength(1)
      expect(mountedCalls[0]?.url).toBe("http://127.0.0.1:18093/v1/qwen4/cartridge/mount")

      // Direct vendor Google/Vertex URLs are strictly rejected
      expect(
        isApprovedQ4c1EscalationTargetUrl("https://generativelanguage.googleapis.com/v1beta").allowed
      ).toBe(false)
      expect(isApprovedQ4c1EscalationTargetUrl("http://127.0.0.1:8093/v1").allowed).toBe(true)

      const ctrl = new ZeratulTurnController({
        sessionId: "s-q4c1",
        turnId: "t-q4c1",
        turnNumber: 1,
        prompt: "Solve Byzantine Plotinian emanationism",
        memory: new ZeratulWorkingMemory(),
        autoBootZealot: false
      })
      expect(() =>
        recordQ4c1CompletionAndEvaluateEscalation({
          controller: ctrl,
          activeCartridgeId: "qwen4-6b-rust-v1",
          fallbackTargetUrl: "https://generativelanguage.googleapis.com/v1beta",
          completionPayload: {
            stop_reason: "empty_shelf",
            usage: { completion_tokens: 12 },
            psionic_telemetry: {
              dropped_route_mass: {
                active: true,
                prefill_mean: 0.62,
                prefill_p95: 0.88,
                early_think_mean: 0.71,
                max_layer: 0.94
              }
            }
          }
        })
      ).toThrow(/forbidden/i)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  propTest(
    "evaluateQ4c1EmptyShelfTelemetry is strictly monotonic in dropped_route_mass and never triggers on full 35B",
    property(
      gen.int({ min: 0, max: 1000 }),
      gen.int({ min: 0, max: 1000 }),
      gen.int({ min: 0, max: 500 }),
      (baseM, p95ExtraM, deltaM) => {
        const m0 = baseM / 1000
        const p0 = Math.min(1, (baseM + p95ExtraM) / 1000)
        const m1 = Math.min(1, (baseM + deltaM) / 1000)
        const p1 = Math.min(1, p0 + deltaM / 1000)

        const full35b = evaluateQ4c1EmptyShelfTelemetry(
          {
            stop_reason: "eos",
            psionic_telemetry: {
              dropped_route_mass: {
                active: false,
                prefill_mean: 0,
                prefill_p95: 0,
                early_think_mean: 0,
                max_layer: 0
              }
            }
          },
          { activeCartridgeId: undefined }
        )
        expect(full35b.shouldEscalate).toBe(false)

        const lo = evaluateQ4c1EmptyShelfTelemetry(
          {
            stop_reason: "max_tokens",
            psionic_telemetry: {
              dropped_route_mass: {
                active: true,
                prefill_mean: m0,
                prefill_p95: p0,
                early_think_mean: m0,
                max_layer: p0
              }
            }
          },
          { activeCartridgeId: "qwen4-6b-ts-python-v1" }
        )
        const hi = evaluateQ4c1EmptyShelfTelemetry(
          {
            stop_reason: "max_tokens",
            psionic_telemetry: {
              dropped_route_mass: {
                active: true,
                prefill_mean: m1,
                prefill_p95: p1,
                early_think_mean: m1,
                max_layer: p1
              }
            }
          },
          { activeCartridgeId: "qwen4-6b-ts-python-v1" }
        )
        if (lo.shouldEscalate) {
          expect(hi.shouldEscalate).toBe(true)
        }
      }
    )
  )
})
