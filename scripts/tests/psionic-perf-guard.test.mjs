import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import {
  DESKTOP_METRIC_SPECS,
  MOBILE_METRIC_SPECS,
  TUI_METRIC_SPECS,
  computeAllowedCeiling,
  computeRatchetUpdate,
  evaluateDesktopSamples,
  evaluateMobileSamples,
  evaluateTuiMetrics,
  formatPerfReport,
  hasStagedMobileModelWeights,
  median,
  resolveExplicitMobileRequirement,
  roundMs
} from "../psionic-perf-guard.mjs"

function makePassingDesktopSample(overrides = {}) {
  return {
    schema: "psionic.perf-receipt.v1",
    surface: "desktop",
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
    permissionMode: "bypassPermissions",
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

function makePassingTuiSample(overrides = {}) {
  return {
    schema: "psionic.perf-receipt.v1",
    surface: "tui",
    ok: true,
    platform: "darwin-arm64",
    runtime: "bun",
    screenMode: "alternate-screen",
    permissionMode: "bypassPermissions",
    initialScreen: "chat",
    initialRevealAnim: 1.0,
    initialComposerFocused: true,
    composerReadyOnFirstFrame: true,
    loadingIndicatorsVisible: 0,
    firstKeystrokeVerified: true,
    interactivePromptReadyMs: 340.0,
    firstKeystrokeEchoMs: 18.5,
    ttffMs: 340.0,
    ttftMs: 358.5,
    phasesMs: {
      bunAndModuleLoadMs: 82.0,
      "parse-args": 0.09,
      "prepare-session": 68.0,
      "import-tui": 165.0,
      "tui-renderer-init": 5.2,
      "tui-shell-mounted": 8.5,
      "tui-first-frame": 1.3,
      "tui-first-keystroke-echo": 18.5
    },
    ...overrides
  }
}

function makePassingMobileSample(overrides = {}) {
  return {
    schema: "psionic.perf-receipt.v1",
    surface: "mobile",
    ok: true,
    platform: "ios-metal-simulator",
    metalDeviceName: "Apple M5 Max",
    metallibLoaded: true,
    binaryBytes: 4_800_000,
    viewportWidthPt: 402,
    viewportHeightPt: 874,
    dpr: 3,
    initialScreen: "chat",
    uiMode: "zeratul",
    permissionMode: "bypassPermissions",
    webViewMounted: false,
    initialRevealAnim: 1.0,
    initialComposerFocused: true,
    composerReadyOnFirstFrame: true,
    loadingIndicatorsVisible: 0,
    firstKeystrokeVerified: true,
    typingBurstVerified: true,
    ttffMs: 320.0,
    ttftMs: 325.0,
    controllerToFirstFrameMs: 42.0,
    keystrokeToPixelP50Ms: 1.2,
    keystrokeToPixelP95Ms: 2.1,
    keystrokeToPixelMaxMs: 2.9,
    frameCpuP50Ms: 0.45,
    frameCpuP95Ms: 0.75,
    frameGpuP50Ms: 0.55,
    frameGpuP95Ms: 0.9,
    atlasGlyphsAfterFirstFrame: 120,
    phasesMs: {
      dyldAndPreMainMs: 140.0,
      uiKitAndSceneBootstrapMs: 138.0,
      zeratulControllerInitMs: 18.0,
      windowAttachAndLayoutMs: 16.0,
      firstFrameCpuMs: 2.4,
      firstFrameGpuMs: 5.6,
      firstKeystrokeCpuMs: 0.9,
      firstKeystrokeGpuMs: 1.1
    },
    ...overrides
  }
}

test("median handles odd and even arrays cleanly", () => {
  assert.equal(median([30, 10, 20]), 20)
  assert.equal(median([40, 10, 30, 20]), 25)
  assert.equal(median([]), 0)
})

test("evaluateDesktopSamples passes canonical psionic.perf-receipt.v1 and legacy desktop-perf-receipt/1", () => {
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
  const legacySample = makePassingDesktopSample({ schema: "desktop-perf-receipt/1" })
  delete legacySample.permissionMode
  const res = evaluateDesktopSamples(
    [
      makePassingDesktopSample(),
      legacySample,
      makePassingDesktopSample()
    ],
    baseline
  )
  assert.equal(res.ok, true)
  assert.equal(res.failures.length, 0)
  const text = formatPerfReport("desktop", res)
  assert.match(text, /PASS/)
  assert.match(text, /Time-To-First-Type/)
})

test("evaluateDesktopSamples fails immediately on onboarding loader gate or fade-in regression", () => {
  const bad = makePassingDesktopSample({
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

test("evaluateDesktopSamples fails on runtime shader fallback or synchronous Fenix/backdrop regressions", () => {
  const base = makePassingDesktopSample()
  const regressed = makePassingDesktopSample({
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

test("computeRatchetUpdate is strictly monotonic downward across Desktop, TUI, and Mobile specs", () => {
  const existing = {
    ttftMs: { baselineMs: 110.0 },
    engineTotalInitMs: { baselineMs: 2.6 },
    keystrokeToPixelP95Ms: { baselineMs: 1.3 }
  }
  const measured = {
    ttftMs: 95.0,
    engineTotalInitMs: 3.1,
    keystrokeToPixelP95Ms: 1.05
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

  const tuiRatchet = computeRatchetUpdate(
    { interactivePromptReadyMs: { baselineMs: 360.0 } },
    { interactivePromptReadyMs: 335.0, firstKeystrokeEchoMs: 18.4, cliVersionMedianMs: 80.0, cliHelpMedianMs: 84.0 },
    TUI_METRIC_SPECS
  )
  assert.equal(tuiRatchet.metrics.interactivePromptReadyMs.baselineMs, 335.0)
  assert.equal(tuiRatchet.metrics.firstKeystrokeEchoMs.baselineMs, 18.4)

  const mobRatchet = computeRatchetUpdate(
    { ttftMs: { baselineMs: 350.0 } },
    { ttftMs: 380.0, ttffMs: 310.0 },
    MOBILE_METRIC_SPECS
  )
  assert.equal(mobRatchet.metrics.ttftMs.baselineMs, 350.0)
  assert.equal(mobRatchet.metrics.ttffMs.baselineMs, 310.0)
})

test("evaluateTuiMetrics enforces PTY zero-spinner invariants, bypassPermissions, and latency ceilings", () => {
  const pass = evaluateTuiMetrics(
    {
      cliVersionMedianMs: 42,
      cliHelpMedianMs: 46,
      interactivePromptReadyMs: 340,
      firstKeystrokeEchoMs: 18.5
    },
    {
      cliVersionMedianMs: { baselineMs: 45 },
      cliHelpMedianMs: { baselineMs: 48 },
      interactivePromptReadyMs: { baselineMs: 355 },
      firstKeystrokeEchoMs: { baselineMs: 20 }
    },
    [makePassingTuiSample(), makePassingTuiSample()]
  )
  assert.equal(pass.ok, true)
  assert.equal(pass.phasesMedianMs["import-tui"], 165)

  const spinnerFail = evaluateTuiMetrics(
    {
      cliVersionMedianMs: 42,
      cliHelpMedianMs: 46,
      interactivePromptReadyMs: 340,
      firstKeystrokeEchoMs: 95
    },
    {
      firstKeystrokeEchoMs: { baselineMs: 20 }
    },
    [makePassingTuiSample({ loadingIndicatorsVisible: 1, permissionMode: "ask" })]
  )
  assert.equal(spinnerFail.ok, false)
  assert.ok(spinnerFail.failures.some((f) => f.includes("loadingIndicatorsVisible")))
  assert.ok(spinnerFail.failures.some((f) => f.includes("bypassPermissions")))
  assert.ok(spinnerFail.failures.some((f) => f.includes("firstKeystrokeEchoMs")))
})

test("evaluateMobileSamples enforces zero-WebView Zeratul boot, zero splash, and 120Hz typing ceilings", () => {
  const pass = evaluateMobileSamples([makePassingMobileSample(), makePassingMobileSample()], {
    ttftMs: { baselineMs: 340 },
    ttffMs: { baselineMs: 330 },
    controllerToFirstFrameMs: { baselineMs: 45 },
    keystrokeToPixelP50Ms: { baselineMs: 1.3 },
    keystrokeToPixelP95Ms: { baselineMs: 2.3 },
    frameCpuP95Ms: { baselineMs: 0.8 },
    frameGpuP95Ms: { baselineMs: 1.0 }
  })
  assert.equal(pass.ok, true)
  assert.match(formatPerfReport("mobile", pass), /PASS/)

  const webViewRegression = evaluateMobileSamples(
    [
      makePassingMobileSample({
        webViewMounted: true,
        loadingIndicatorsVisible: 1,
        keystrokeToPixelP95Ms: 12.4
      })
    ],
    {}
  )
  assert.equal(webViewRegression.ok, false)
  assert.ok(webViewRegression.failures.some((f) => f.includes("webViewMounted=true")))
  assert.ok(webViewRegression.failures.some((f) => f.includes("loadingIndicatorsVisible")))
  assert.ok(webViewRegression.failures.some((f) => f.includes("keystrokeToPixelP95Ms")))
})

test("rejects missing, empty, null, or non-bypassPermissions permissionMode across Desktop, TUI, and Mobile", () => {
  for (const badPerm of ["", null, undefined, "ask", "default", "plan"]) {
    const desk = evaluateDesktopSamples([makePassingDesktopSample({ permissionMode: badPerm })], {})
    assert.equal(desk.ok, false, `desktop should reject permissionMode=${JSON.stringify(badPerm)}`)
    assert.ok(desk.failures.some((f) => f.includes("permissionMode")))

    const tui = evaluateTuiMetrics(
      { cliVersionMedianMs: 42, cliHelpMedianMs: 46, interactivePromptReadyMs: 340, firstKeystrokeEchoMs: 18.5 },
      {},
      [makePassingTuiSample({ permissionMode: badPerm })]
    )
    assert.equal(tui.ok, false, `tui should reject permissionMode=${JSON.stringify(badPerm)}`)
    assert.ok(tui.failures.some((f) => f.includes("permissionMode")))

    const mob = evaluateMobileSamples([makePassingMobileSample({ permissionMode: badPerm })], {})
    assert.equal(mob.ok, false, `mobile should reject permissionMode=${JSON.stringify(badPerm)}`)
    assert.ok(mob.failures.some((f) => f.includes("permissionMode")))
  }
})

test("rejects NaN, null, undefined, and multi-sample non-finite metrics without coercing null to 0", () => {
  assert.ok(Number.isNaN(roundMs(null)))
  assert.ok(Number.isNaN(roundMs(undefined)))
  assert.ok(Number.isNaN(roundMs("")))
  assert.ok(Number.isNaN(roundMs(Number.NaN)))
  assert.ok(Number.isNaN(median([Number.NaN, 104, 105, 106, 107])))
  assert.ok(Number.isNaN(median([null, null, 2.4, 2.5, 2.6])))

  // JSON.stringify(NaN) -> null on <=0.2ms ceiling phase metric (`onboardingBackdropMs`)
  const baseDesk = makePassingDesktopSample()
  const nullBackdrop = makePassingDesktopSample({
    phasesMs: { ...baseDesk.phasesMs, onboardingBackdropMs: null }
  })
  const deskNullRes = evaluateDesktopSamples([nullBackdrop], {})
  assert.equal(deskNullRes.ok, false)
  assert.ok(Number.isNaN(deskNullRes.measured.onboardingBackdropMs))

  // 5-sample array containing a single NaN sample must fail
  const deskFiveWithNan = evaluateDesktopSamples(
    [
      makePassingDesktopSample({ ttffMs: Number.NaN }),
      makePassingDesktopSample({ ttffMs: 104 }),
      makePassingDesktopSample({ ttffMs: 105 }),
      makePassingDesktopSample({ ttffMs: 106 }),
      makePassingDesktopSample({ ttffMs: 107 })
    ],
    {}
  )
  assert.equal(deskFiveWithNan.ok, false)
  assert.ok(deskFiveWithNan.failures.some((f) => f.includes("ttffMs")))

  // 5-sample mobile array containing two null samples must fail
  const mobFiveWithNull = evaluateMobileSamples(
    [
      makePassingMobileSample({ frameGpuP95Ms: null }),
      makePassingMobileSample({ frameGpuP95Ms: null }),
      makePassingMobileSample({ frameGpuP95Ms: 2.4 }),
      makePassingMobileSample({ frameGpuP95Ms: 2.5 }),
      makePassingMobileSample({ frameGpuP95Ms: 2.6 })
    ],
    {}
  )
  assert.equal(mobFiveWithNull.ok, false)
  assert.ok(mobFiveWithNull.failures.some((f) => f.includes("frameGpuP95Ms")))

  // TUI null metric without baseline must NOT be filtered out
  const tuiNullWithoutBaseline = evaluateTuiMetrics(
    {
      cliVersionMedianMs: 79.0,
      cliHelpMedianMs: 82.0,
      interactivePromptReadyMs: null
    },
    {},
    []
  )
  assert.equal(tuiNullWithoutBaseline.ok, false)
  assert.ok(tuiNullWithoutBaseline.rows.some((r) => r.key === "interactivePromptReadyMs" && r.passed === false))
})

test("resolveExplicitMobileRequirement honors PSIONIC_PERF_REQUIRE_MOBILE=0 and hasStagedMobileModelWeights checks both Zealot and Dragoon", () => {
  assert.equal(resolveExplicitMobileRequirement("mobile", { PSIONIC_PERF_REQUIRE_MOBILE: "0" }), false)
  assert.equal(resolveExplicitMobileRequirement("all", { PSIONIC_PERF_REQUIRE_MOBILE: "0" }), false)
  assert.equal(resolveExplicitMobileRequirement("mobile", {}), true)
  assert.equal(resolveExplicitMobileRequirement("all", { PSIONIC_PERF_REQUIRE_MOBILE: "1" }), true)
  assert.equal(resolveExplicitMobileRequirement("all", {}), false)

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "psi-perf-weights-"))
  try {
    const zealotDir = path.join(tmpRoot, ".openagents", "models", "zealot-gate-96m-q8-v1")
    const dragoonDir = path.join(tmpRoot, ".openagents", "models", "dragoon-compact-300m-q8-v3")
    assert.equal(hasStagedMobileModelWeights({}, tmpRoot), false)
    fs.mkdirSync(zealotDir, { recursive: true })
    assert.equal(hasStagedMobileModelWeights({}, tmpRoot), false, "Zealot alone is insufficient without Dragoon")
    fs.mkdirSync(dragoonDir, { recursive: true })
    assert.equal(hasStagedMobileModelWeights({}, tmpRoot), true)
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})
