import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { describe, expect, it } from "vitest"
import {
  RsiLoopStore,
  computeConcurrentAggregateTokPerSec,
  computeMedian,
  computeSingleStreamDecodeTokPerSec,
  detectDegenerateOutputLoop,
  evaluateBenchEnvGuard,
  evaluateInterleavedPromotion,
  generateSplitMix64ColdPrefillPrompt,
  isInferenceOptimizationLoop,
  materializeRsiInferenceTheoryGate,
  parseLinuxPowerSupplyEntries,
  parseMacPmsetBattOutput,
  parseServerRooflineInfo,
  runColdPrefillSweep,
  withPq4aBenchLock,
  type BenchEnvSnapshot
} from "../src/index.ts"

describe("SYB-02 (#14880) — Noise-controlled PQ4A benchmark math, guards & /rsi THEORY.md gate", () => {
  // -------------------------------------------------------------------------
  // (a) 8-gram LOOP shingle detector & unbalanced <think> tag guard
  // -------------------------------------------------------------------------
  describe("(a) 8-gram LOOP shingle detector & <think> balance", () => {
    it("passes realistic idiomatic TypeScript & Vitest code while catching 8-gram repetition loops and unbalanced <think>", () => {
      const idiomaticTsCode = `
export function debounce<T extends (...args: Array<unknown>) => void>(
  fn: T,
  waitMs: number,
  signal?: AbortSignal
): (...args: Parameters<T>) => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const clear = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }
  signal?.addEventListener("abort", clear, { once: true })
  return (...args: Parameters<T>) => {
    if (signal?.aborted) return
    clear()
    timer = setTimeout(() => {
      timer = undefined
      if (!signal?.aborted) fn(...args)
    }, waitMs)
  }
}

describe("debounce", () => {
  it("delays invocation until waitMs elapses without new calls", () => {
    vi.useFakeTimers()
    const spy = vi.fn()
    const wrapped = debounce(spy, 50)
    wrapped("alpha")
    wrapped("beta")
    expect(spy).not.toHaveBeenCalled()
    vi.advanceTimersByTime(50)
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy).toHaveBeenCalledWith("beta")
  })
})
`
      const cleanRes = detectDegenerateOutputLoop(idiomaticTsCode)
      expect(cleanRes.wordCount).toBeGreaterThan(50)
      expect(cleanRes.loop).toBe(false)
      expect(cleanRes.eightGramLoop).toBe(false)
      expect(cleanRes.unbalancedThink).toBe(false)
      expect(cleanRes.flags).toEqual([])

      // Goodhart trap from #14880: emits keyword "setTimeout" then collapses into 8-gram loop
      const loopedOutput = [
        "const t = setTimeout(fn, ms);",
        ...Array.from(
          { length: 14 },
          () => "step one check queue state and retry timer now"
        )
      ].join(" ")
      const loopRes = detectDegenerateOutputLoop(loopedOutput)
      expect(loopRes.wordCount).toBeGreaterThan(50)
      expect(loopRes.eightGramLoop).toBe(true)
      expect(loopRes.loop).toBe(true)
      expect(loopRes.repeatRatio).toBeGreaterThan(0.5)
      expect(loopRes.flags).toContain("LOOP")

      // Unbalanced <think> tags flag LOOP even on short outputs
      const unbalanced = detectDegenerateOutputLoop("<think>still reasoning without closing tag\nsetTimeout(fn, 10)")
      expect(unbalanced.unbalancedThink).toBe(true)
      expect(unbalanced.loop).toBe(true)
      expect(unbalanced.flags).toContain("LOOP")
      expect(unbalanced.flags).toContain("UNBALANCED_THINK")
    })

    propTest(
      "property: periodic K-word phrase repeated >= 8 times (>50 words) always triggers LOOP while distinct indexed code lines pass",
      property(
        gen.int({ min: 8, max: 14 }),
        gen.int({ min: 8, max: 16 }),
        (phraseLen, repeats, cx) => {
          cx.collect(phraseLen <= 10 ? "short-phrase" : "medium-phrase")
          const phrase = Array.from({ length: phraseLen }, (_, i) => `tok${i}`).join(" ")
          const looped = Array.from({ length: repeats }, () => phrase).join(" ")
          const loopCheck = detectDegenerateOutputLoop(looped)
          expect(loopCheck.wordCount).toBeGreaterThan(50)
          expect(loopCheck.loop).toBe(true)
          expect(loopCheck.flags).toContain("LOOP")

          // Distinct statements with unique identifiers never exceed 50% repeated 8-grams
          const distinct = Array.from(
            { length: phraseLen * repeats },
            (_, idx) => `const value_${idx} = computeItem(${idx});`
          ).join(" ")
          const distinctCheck = detectDegenerateOutputLoop(distinct)
          expect(distinctCheck.wordCount).toBeGreaterThan(50)
          expect(distinctCheck.eightGramLoop).toBe(false)
          expect(distinctCheck.loop).toBe(false)
        }
      )
    )
  })

  // -------------------------------------------------------------------------
  // (b) Authoritative (outputTokens - 1) / (t_last - t_first) & cN wall-clock math
  // -------------------------------------------------------------------------
  describe("(b) Authoritative single-stream & concurrent cN token/wall-clock math", () => {
    propTest(
      "property: single-stream decode equals (outputTokens - 1) / ((tLast - tFirst) / 1000) and scales linearly with token count - 1",
      property(
        gen.int({ min: 2, max: 4096 }),
        gen.int({ min: 10, max: 5000 }),
        gen.int({ min: 50, max: 30_000 }),
        (outputTokens, tFirstMs, spanMs, cx) => {
          cx.collect(outputTokens < 32 ? "short-gen" : "long-gen")
          const tLastMs = tFirstMs + spanMs
          const got = computeSingleStreamDecodeTokPerSec({
            outputTokens,
            tFirstTokenMs: tFirstMs,
            tLastTokenMs: tLastMs
          })
          const expected = (outputTokens - 1) / (spanMs / 1000)
          expect(got).toBeCloseTo(expected, 9)

          // Boundary: < 2 tokens or zero/negative duration yields 0
          expect(
            computeSingleStreamDecodeTokPerSec({
              outputTokens: 1,
              tFirstTokenMs: tFirstMs,
              tLastTokenMs: tLastMs
            })
          ).toBe(0)
          expect(
            computeSingleStreamDecodeTokPerSec({
              outputTokens,
              tFirstTokenMs: tLastMs,
              tLastTokenMs: tFirstMs
            })
          ).toBe(0)
        }
      )
    )

    propTest(
      "property: concurrent cN aggregate throughput equals sum(outputTokens) / ((max(tEnd) - min(tStart)) / 1000)",
      property(
        gen.array(
          gen.record({
            outputTokens: gen.int({ min: 1, max: 512 }),
            startOffsetMs: gen.int({ min: 0, max: 500 }),
            durationMs: gen.int({ min: 25, max: 5000 })
          }),
          { minLength: 1, maxLength: 8 }
        ),
        (rawStreams, cx) => {
          cx.collect(`c${rawStreams.length}`)
          const streams = rawStreams.map((s) => ({
            outputTokens: s.outputTokens,
            tStartMs: 1000 + s.startOffsetMs,
            tEndMs: 1000 + s.startOffsetMs + s.durationMs
          }))
          const totalTok = streams.reduce((acc, s) => acc + s.outputTokens, 0)
          const minStart = Math.min(...streams.map((s) => s.tStartMs))
          const maxEnd = Math.max(...streams.map((s) => s.tEndMs))
          const expected = totalTok / ((maxEnd - minStart) / 1000)
          const got = computeConcurrentAggregateTokPerSec(streams)
          expect(got).toBeCloseTo(expected, 9)
        }
      )
    )
  })

  // -------------------------------------------------------------------------
  // (c) Interleaved ctl -> cand -> ctl promotion gate & P50 medians
  // -------------------------------------------------------------------------
  describe("(c) Interleaved ctl -> cand -> ctl promotion gate", () => {
    it("rejects monotonic thermal drift (50 -> 52 -> 54), insufficient reps (<6), and >3% secondary regressions", () => {
      // Monotonic upward drift: 50 -> 52 -> 54 must be rejected (cand 52 <= ctl_post 54)
      const driftUp = evaluateInterleavedPromotion({
        ctlPre: { repCount: 6, failedCount: 0, primaryMedian: 50, ttftMedianMs: 120, e2eMedianMs: 1800 },
        cand: { repCount: 6, failedCount: 0, primaryMedian: 52, ttftMedianMs: 120, e2eMedianMs: 1800 },
        ctlPost: { repCount: 6, failedCount: 0, primaryMedian: 54, ttftMedianMs: 120, e2eMedianMs: 1800 }
      })
      expect(driftUp.promoted).toBe(false)
      expect(driftUp.verdict).toBe("below_controls")

      // Monotonic downward drift: 54 -> 52 -> 50 must ALSO be rejected (cand 52 <= ctl_pre 54)
      const driftDown = evaluateInterleavedPromotion({
        ctlPre: { repCount: 6, failedCount: 0, primaryMedian: 54, ttftMedianMs: 120, e2eMedianMs: 1800 },
        cand: { repCount: 6, failedCount: 0, primaryMedian: 52, ttftMedianMs: 120, e2eMedianMs: 1800 },
        ctlPost: { repCount: 6, failedCount: 0, primaryMedian: 50, ttftMedianMs: 120, e2eMedianMs: 1800 }
      })
      expect(driftDown.promoted).toBe(false)
      expect(driftDown.verdict).toBe("below_controls")

      // > 3.0% secondary regression on TTFT (lower is better: 100ms -> 104ms = +4% > 3%)
      const ttftRegress = evaluateInterleavedPromotion({
        ctlPre: { repCount: 6, failedCount: 0, primaryMedian: 60, ttftMedianMs: 100 },
        cand: { repCount: 6, failedCount: 0, primaryMedian: 66, ttftMedianMs: 104 },
        ctlPost: { repCount: 6, failedCount: 0, primaryMedian: 61, ttftMedianMs: 100 }
      })
      expect(ttftRegress.promoted).toBe(false)
      expect(ttftRegress.verdict).toBe("secondary_regression")
      expect(ttftRegress.regressedMetric).toBe("ttft_p50_ms")

      // > 3.0% secondary regression on cold_prefill_4k_tok_s (higher is better: 1000 -> 965 = -3.5% > 3%)
      const prefillRegress = evaluateInterleavedPromotion({
        ctlPre: { repCount: 6, failedCount: 0, primaryMedian: 60 },
        cand: { repCount: 6, failedCount: 0, primaryMedian: 65 },
        ctlPost: { repCount: 6, failedCount: 0, primaryMedian: 61 },
        secondaryMetrics: [
          {
            name: "cold_prefill_4k_tok_s",
            ctlPreMedian: 1000,
            candMedian: 965,
            ctlPostMedian: 1010,
            higherIsBetter: true
          }
        ]
      })
      expect(prefillRegress.promoted).toBe(false)
      expect(prefillRegress.verdict).toBe("secondary_regression")
      expect(prefillRegress.regressedMetric).toBe("cold_prefill_4k_tok_s")

      // Genuine improvement beating both controls with <= 3.0% secondary delta -> promote!
      const genuineWin = evaluateInterleavedPromotion({
        ctlPre: { repCount: 6, failedCount: 0, primaryMedian: 60, ttftMedianMs: 100, e2eMedianMs: 2000 },
        cand: { repCount: 6, failedCount: 0, primaryMedian: 64.5, ttftMedianMs: 102, e2eMedianMs: 1950 },
        ctlPost: { repCount: 6, failedCount: 0, primaryMedian: 61, ttftMedianMs: 100, e2eMedianMs: 2000 }
      })
      expect(genuineWin.promoted).toBe(true)
      expect(genuineWin.verdict).toBe("promote")
    })

    propTest(
      "property: evaluateInterleavedPromotion promotes iff cand strictly beats max(ctlPre, ctlPost), reps >= 6, failed == 0, and secondary regressions <= 3%",
      property(
        gen.int({ min: 4, max: 10 }),
        gen.int({ min: 100, max: 1000 }),
        gen.int({ min: 100, max: 1000 }),
        gen.int({ min: 100, max: 1000 }),
        gen.int({ min: 900, max: 1050 }),
        (reps, preInt, candInt, postInt, secCandPermille, cx) => {
          const secCand = secCandPermille
          const decision = evaluateInterleavedPromotion({
            ctlPre: { repCount: reps, failedCount: 0, primaryMedian: preInt, aggregateTotalTokPerSec: 1000 },
            cand: { repCount: reps, failedCount: 0, primaryMedian: candInt, aggregateTotalTokPerSec: secCand },
            ctlPost: { repCount: reps, failedCount: 0, primaryMedian: postInt, aggregateTotalTokPerSec: 1000 }
          })
          cx.collect(decision.verdict)

          const shouldPromote =
            reps >= 6 &&
            candInt > Math.max(preInt, postInt) &&
            secCand >= 970
          expect(decision.promoted).toBe(shouldPromote)
        }
      )
    )

    propTest(
      "property: computeMedian is invariant under input permutation and bounded by [min, max]",
      property(
        gen.array(gen.int({ min: -500, max: 5000 }), { minLength: 1, maxLength: 15 }),
        (arr, cx) => {
          cx.collect(arr.length % 2 === 0 ? "even" : "odd")
          const m1 = computeMedian(arr)
          const reversed = arr.slice().reverse()
          const m2 = computeMedian(reversed)
          expect(m1).toBe(m2)
          expect(m1).toBeGreaterThanOrEqual(Math.min(...arr))
          expect(m1).toBeLessThanOrEqual(Math.max(...arr))
        }
      )
    )
  })

  // -------------------------------------------------------------------------
  // (d) ON_BATTERY / ENV_DRIFT / THERMAL_THROTTLE guards & serialization lock
  // -------------------------------------------------------------------------
  describe("(d) Non-invasive power/thermal guards & SplitMix64 cold prefill", () => {
    it("parses macOS pmset & Linux sysfs power state and voids ON_BATTERY / ENV_DRIFT / THERMAL_THROTTLE runs", () => {
      expect(parseMacPmsetBattOutput("Now drawing from 'Battery Power'\n -InternalBattery-0 82%")).toEqual({
        powerSource: "battery",
        onBattery: true
      })
      expect(parseMacPmsetBattOutput("Now drawing from 'AC Power'\n -InternalBattery-0 100%; charged")).toEqual({
        powerSource: "ac",
        onBattery: false
      })
      expect(
        parseLinuxPowerSupplyEntries([
          { type: "Battery" },
          { type: "Mains", online: "0" }
        ])
      ).toEqual({ powerSource: "battery", onBattery: true })
      expect(
        parseLinuxPowerSupplyEntries([
          { type: "Battery" },
          { type: "Mains", online: "1" }
        ])
      ).toEqual({ powerSource: "ac", onBattery: false })

      const acNominal: BenchEnvSnapshot = {
        platform: "darwin",
        powerSource: "ac",
        onBattery: false,
        thermalLevel: 0,
        observedAtMs: 1000
      }
      const batterySnap: BenchEnvSnapshot = {
        platform: "darwin",
        powerSource: "battery",
        onBattery: true,
        thermalLevel: 0,
        observedAtMs: 5000
      }
      const thermalDegraded: BenchEnvSnapshot = {
        platform: "darwin",
        powerSource: "ac",
        onBattery: false,
        thermalLevel: 2,
        observedAtMs: 5000
      }

      // Unplugged mid-run -> ON_BATTERY + ENV_DRIFT -> voided!
      const unpluggedEval = evaluateBenchEnvGuard(acNominal, batterySnap)
      expect(unpluggedEval.voided).toBe(true)
      expect(unpluggedEval.ok).toBe(false)
      expect(unpluggedEval.flags).toContain("ON_BATTERY")
      expect(unpluggedEval.flags).toContain("ENV_DRIFT")

      // Thermal escalation mid-run -> THERMAL_THROTTLE + ENV_DRIFT -> voided!
      const thermalEval = evaluateBenchEnvGuard(acNominal, thermalDegraded)
      expect(thermalEval.voided).toBe(true)
      expect(thermalEval.flags).toContain("THERMAL_THROTTLE")
      expect(thermalEval.flags).toContain("ENV_DRIFT")

      // Interleaved gate refuses voided waves even when cand tok/s looks higher
      const voidedPromo = evaluateInterleavedPromotion({
        ctlPre: { repCount: 6, failedCount: 0, primaryMedian: 60 },
        cand: { repCount: 6, failedCount: 0, primaryMedian: 75, envFlags: unpluggedEval.flags, voided: unpluggedEval.voided },
        ctlPost: { repCount: 6, failedCount: 0, primaryMedian: 52, envFlags: ["ON_BATTERY"], voided: true }
      })
      expect(voidedPromo.promoted).toBe(false)
      expect(voidedPromo.verdict).toBe("voided_env")
    })

    propTest(
      "property: evaluateBenchEnvGuard voids any run where start or end is onBattery, throttled (>=2), or power/thermal drifts",
      property(
        gen.constantFrom<"ac" | "battery">("ac", "battery"),
        gen.constantFrom<"ac" | "battery">("ac", "battery"),
        gen.int({ min: 0, max: 3 }),
        gen.int({ min: 0, max: 3 }),
        (startPower, endPower, startTherm, endTherm, cx) => {
          const start: BenchEnvSnapshot = {
            platform: "darwin",
            powerSource: startPower,
            onBattery: startPower === "battery",
            thermalLevel: startTherm,
            observedAtMs: 100
          }
          const end: BenchEnvSnapshot = {
            platform: "darwin",
            powerSource: endPower,
            onBattery: endPower === "battery",
            thermalLevel: endTherm,
            observedAtMs: 200
          }
          const res = evaluateBenchEnvGuard(start, end)
          cx.collect(res.voided ? "voided" : "clean")

          const expectedVoid =
            startPower === "battery" ||
            endPower === "battery" ||
            startTherm >= 2 ||
            endTherm >= 2 ||
            startPower !== endPower ||
            (endTherm > startTherm && endTherm >= 1)
          expect(res.voided).toBe(expectedVoid)
          expect(res.ok).toBe(!expectedVoid)
        }
      )
    )

    it("generates cache-busted SplitMix64 cold prefill prompts with 3 exact passkeys and serializes lock execution", async () => {
      const p1 = generateSplitMix64ColdPrefillPrompt({
        seed: 0x1234n,
        nonceNs: 1001n,
        wordCount: 300,
        includeThreeNeedles: true
      })
      const p2 = generateSplitMix64ColdPrefillPrompt({
        seed: 0x1234n,
        nonceNs: 1002n,
        wordCount: 300,
        includeThreeNeedles: true
      })
      expect(p1.headerTag).not.toBe(p2.headerTag)
      expect(p1.prompt.startsWith("[doc ")).toBe(true)
      expect(p1.passkeys).toHaveLength(3)
      for (const pk of p1.passkeys!) {
        expect(p1.prompt).toContain(pk)
      }

      // Mock `/v1/completions` verifying cache_prompt: false and 3/3 needle passkey scoring
      const seenBodies: Array<Record<string, unknown>> = []
      const mockFetch: typeof fetch = async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
        seenBodies.push(body)
        const promptText = String(body["prompt"] ?? "")
        const approxTokens = promptText.split(/\s+/).length
        const extracted = Array.from(
          promptText.matchAll(/\[PASSKEY_[A-Z]+=([A-Z0-9]+)\]/g),
          (m) => m[1]!
        )
        const reply = extracted.length > 0 ? extracted.join(", ") : ""
        return new Response(
          JSON.stringify({
            usage: { prompt_tokens: approxTokens, completion_tokens: reply ? 12 : 0 },
            choices: [{ text: reply }]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }

      const sweep = await runColdPrefillSweep({
        baseUrl: "http://127.0.0.1:8093/v1",
        seed: 0x1234n,
        maxServerCtx: 163_840,
        sizes: [4096, 32768],
        longTokens: 131_072,
        fetchImpl: mockFetch
      })
      expect(seenBodies.length).toBe(4) // calibration + 4K + 32K + 131K
      expect(seenBodies.every((b) => b["cache_prompt"] === false)).toBe(true)
      expect(sweep.coldPrefill4kTokPerSec).toBeGreaterThan(0)
      expect(sweep.coldPrefill32kTokPerSec).toBeGreaterThan(0)
      expect(sweep.coldPrefillLongTokPerSec).toBeGreaterThan(0)
      expect(sweep.longPasskeyHits).toBe(3)
      expect(sweep.longPasskeyOk).toBe(true)

      // Verify atomic serialization lock prevents overlapping critical sections
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "syb02-lock-"))
      const lockPath = path.join(tmpDir, "bench.lock")
      try {
        let active = 0
        let maxConcurrent = 0
        await Promise.all([
          withPq4aBenchLock(
            async () => {
              active += 1
              maxConcurrent = Math.max(maxConcurrent, active)
              await new Promise((r) => setTimeout(r, 40))
              active -= 1
            },
            { lockPath, timeoutMs: 5_000 }
          ),
          withPq4aBenchLock(
            async () => {
              active += 1
              maxConcurrent = Math.max(maxConcurrent, active)
              await new Promise((r) => setTimeout(r, 40))
              active -= 1
            },
            { lockPath, timeoutMs: 5_000 }
          )
        ])
        expect(maxConcurrent).toBe(1)
        expect(fs.existsSync(lockPath)).toBe(false)
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })
  })

  // -------------------------------------------------------------------------
  // Upfront /rsi THEORY.md Roofline Gate (SYB-01 + SYB-02)
  // -------------------------------------------------------------------------
  describe("Upfront /rsi THEORY.md Roofline Gate", () => {
    it("queries /server_info roofline, writes THEORY.md before Shift 1, reports % of ceiling, and flags >100% physics stretch goals", async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "syb02-theory-"))
      try {
        const mockServerInfo = {
          model_id: "Qwen4-35B-A3B-Q4_K_M",
          backend: "psionic-metal",
          capacities: { max_ctx: 65536 },
          roofline: {
            source: "cached",
            gemm_source: "m5_matmul2d_f16",
            bandwidth_gbs: 530.48,
            peak_tflops_4k: 62.65,
            sustained_tflops_8k: 40.64,
            c1_step_bytes: 2_799_501_248,
            verify_bytes: 2_650_000_000,
            draft_bytes: 149_501_248,
            ceiling_c1_tok_s: 218.01,
            ceiling_cN_tok_s: 512.4,
            ceiling_prefill_4k_tok_s: 2450,
            ceiling_prefill_32k_tok_s: 1980,
            max_full_ctx_slots: 2,
            last_c1_tok_s: 83.92,
            pct_of_c1_ceiling: 38.5
          }
        }
        const parsedRf = parseServerRooflineInfo(mockServerInfo)
        expect(parsedRf?.ceilingC1TokPerSec).toBeCloseTo(218.01, 2)

        const mockFetch: typeof fetch = async () =>
          new Response(JSON.stringify(mockServerInfo), {
            status: 200,
            headers: { "content-type": "application/json" }
          })

        const store = new RsiLoopStore({
          sessionId: "rsi-syb02-theory",
          homeDir: tmpDir,
          persist: true
        })
        const loop = store.createLoop({
          objective: "Optimize PQ4A Metal decode throughput from 84 tok/s to 260 tok/s",
          benchmarkCmd: "bun apps/psionic-code/scripts/bench-pq4a-tps.ts --interleave"
        })
        expect(isInferenceOptimizationLoop(loop)).toBe(true)

        const workCwd = path.join(tmpDir, "work")
        const gated = await materializeRsiInferenceTheoryGate({
          store,
          loop,
          cwd: workCwd,
          baseUrl: "http://127.0.0.1:8093/v1",
          fetchImpl: mockFetch
        })

        expect(fs.existsSync(gated.theoryPath)).toBe(true)
        const theoryMd = fs.readFileSync(gated.theoryPath, "utf8")
        expect(theoryMd).toContain("530.48 GB/s")
        expect(theoryMd).toContain("218.01 tok/s")
        expect(theoryMd).toContain("38.5%` of `c1` ceiling")
        expect(gated.report.exceedsPhysicsCeiling).toBe(true)
        expect(gated.report.warning).toContain("PHYSICS_CEILING_EXCEEDED")
        expect(gated.prompt).toContain("IMMEDIATE PHYSICS WARNING")
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })
  })
})
