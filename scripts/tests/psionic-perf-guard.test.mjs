import assert from "node:assert/strict"
import test from "node:test"
import {
  DESKTOP_METRIC_SPECS,
  computeAllowedCeiling,
  computeRatchetUpdate,
  evaluateDesktopSamples,
  evaluateTuiMetrics,
  formatPerfReport,
  median
} from "../psionic-perf-guard.mjs"

function makePassingSample(overrides = {}) {
  return {
    schema: "desktop-perf-receipt/1",
    ok: true,
    platform: "macos-metal",
    metalDeviceName: "Apple M5 Max",
    metallibLoaded: true,
    binaryBytes: 3_020_000,
    viewportWidthPt: 1280,
    viewportHeightPt: 840,
    dpr: 2,
    initialScreen: "chat",
    initialMode: "live",
    initialRevealAnim: 1.0,
    initialComposerFocused: true,
    composerReadyOnFirstFrame: true,
    loadingIndicatorsVisible: 0,
    firstKeystrokeVerified: true,
    typingBurstVerified: true,
    ttffMs: 98.0,
    ttftMs: 108.0,
    engineToFirstFrameMs: 32.0,
    keystrokeToPixelP50Ms: 0.85,
    keystrokeToPixelP95Ms: 1.25,
    keystrokeToPixelMaxMs: 1.6,
    frameCpuP50Ms: 0.18,
    frameCpuP95Ms: 0.24,
    frameGpuP50Ms: 0.45,
    frameGpuP95Ms: 0.65,
    nonBlackPixelRatio: 0.84,
    atlasGlyphsAfterFirstFrame: 140,
    loadedPsionicSans: true,
    loadedPsionicMono: true,
    phasesMs: {
      dyldAndPreMainMs: 4.5,
      appKitBootstrapMs: 60.0,
      fenixSandboxInitMs: 0.32,
      metalDeviceAndQueueMs: 0.5,
      shaderLibraryAndPipelinesMs: 0.9,
      glyphAtlasInitMs: 0.72,
      onboardingBackdropMs: 0.0,
      seedInitialStreamMs: 0.0,
      jarvisBootstrapMs: 0.05,
      engineTotalInitMs: 2.5,
      configureLaunchMs: 0.1,
      viewAndAirlockInitMs: 20.0,
      firstFrameCpuMs: 3.1,
      firstFrameGpuMs: 6.5,
      firstKeystrokeCpuMs: 0.8,
      firstKeystrokeGpuMs: 1.0
    },
    ...overrides
  }
}

test("median handles odd and even arrays cleanly", () => {
  assert.equal(median([30, 10, 20]), 20)
  assert.equal(median([40, 10, 30, 20]), 25)
  assert.equal(median([]), 0)
})

test("evaluateDesktopSamples passes instant-boot zero-loader samples within baseline", () => {
  const baseline = {
    ttftMs: { baselineMs: 110 },
    ttffMs: { baselineMs: 100 },
    engineTotalInitMs: { baselineMs: 2.6 },
    fenixSandboxInitMs: { baselineMs: 0.35 },
    onboardingBackdropMs: { baselineMs: 0.0 },
    glyphAtlasInitMs: { baselineMs: 0.75 },
    keystrokeToPixelP50Ms: { baselineMs: 0.85 },
    keystrokeToPixelP95Ms: { baselineMs: 1.3 },
    frameCpuP95Ms: { baselineMs: 0.25 },
    frameGpuP95Ms: { baselineMs: 0.7 }
  }
  const res = evaluateDesktopSamples([makePassingSample(), makePassingSample(), makePassingSample()], baseline)
  assert.equal(res.ok, true)
  assert.equal(res.failures.length, 0)
  const text = formatPerfReport("desktop", res)
  assert.match(text, /PASS/)
  assert.match(text, /Time-To-First-Type/)
})

test("evaluateDesktopSamples fails immediately on onboarding loader gate or fade-in regression", () => {
  const bad = makePassingSample({
    initialScreen: "onboarding",
    initialRevealAnim: 0.0,
    initialComposerFocused: false,
    composerReadyOnFirstFrame: false,
    loadingIndicatorsVisible: 2,
    ttftMs: -1,
    ok: false
  })
  const res = evaluateDesktopSamples([bad], {})
  assert.equal(res.ok, false)
  assert.ok(res.failures.some((f) => f.includes("onboarding")))
  assert.ok(res.failures.some((f) => f.includes("loadingIndicatorsVisible")))
  assert.ok(res.failures.some((f) => f.includes("initialComposerFocused")))
})

test("evaluateDesktopSamples fails on runtime Metal shader fallback or synchronous Fenix/backdrop regressions", () => {
  const base = makePassingSample()
  const regressed = makePassingSample({
    metallibLoaded: false,
    keystrokeToPixelP95Ms: 9.5,
    phasesMs: {
      ...base.phasesMs,
      fenixSandboxInitMs: 15.4,
      onboardingBackdropMs: 10.2,
      engineTotalInitMs: 28.5
    }
  })
  const res = evaluateDesktopSamples([regressed], {
    fenixSandboxInitMs: { baselineMs: 0.35 },
    onboardingBackdropMs: { baselineMs: 0.0 },
    engineTotalInitMs: { baselineMs: 2.5 },
    keystrokeToPixelP95Ms: { baselineMs: 1.3 }
  })
  assert.equal(res.ok, false)
  assert.ok(res.failures.some((f) => f.includes("metallibLoaded=false")))
  assert.ok(res.failures.some((f) => f.includes("REGRESSION fenixSandboxInitMs")))
  assert.ok(res.failures.some((f) => f.includes("REGRESSION onboardingBackdropMs")))
  assert.ok(res.failures.some((f) => f.includes("REGRESSION keystrokeToPixelP95Ms")))
})

test("computeRatchetUpdate is strictly monotonic downward (gets faster, never slower)", () => {
  const existing = {
    ttftMs: { baselineMs: 110.0 },
    engineTotalInitMs: { baselineMs: 2.6 },
    keystrokeToPixelP95Ms: { baselineMs: 1.3 }
  }
  const measured = {
    ttftMs: 95.0, // faster -> should tighten!
    engineTotalInitMs: 3.1, // slower -> MUST NOT raise baseline!
    keystrokeToPixelP95Ms: 1.05 // faster -> should tighten!
  }
  const { metrics, tightened } = computeRatchetUpdate(existing, measured, DESKTOP_METRIC_SPECS)
  assert.equal(metrics.ttftMs.baselineMs, 95.0)
  assert.equal(metrics.engineTotalInitMs.baselineMs, 2.6)
  assert.equal(metrics.keystrokeToPixelP95Ms.baselineMs, 1.05)
  assert.deepEqual(
    tightened.map((t) => t.key),
    ["ttftMs", "keystrokeToPixelP95Ms"]
  )
  const ttftSpec = DESKTOP_METRIC_SPECS.find((s) => s.key === "ttftMs")
  assert.equal(metrics.ttftMs.maxAllowedMs, computeAllowedCeiling(95.0, ttftSpec))
})

test("evaluateTuiMetrics enforces cold-start ceilings", () => {
  const pass = evaluateTuiMetrics({ cliVersionMedianMs: 42, cliHelpMedianMs: 46 }, {
    cliVersionMedianMs: { baselineMs: 45 },
    cliHelpMedianMs: { baselineMs: 48 }
  })
  assert.equal(pass.ok, true)

  const fail = evaluateTuiMetrics({ cliVersionMedianMs: 190, cliHelpMedianMs: 46 }, {
    cliVersionMedianMs: { baselineMs: 45 },
    cliHelpMedianMs: { baselineMs: 48 }
  })
  assert.equal(fail.ok, false)
  assert.ok(fail.failures.some((f) => f.includes("cliVersionMedianMs")))
})
