#!/usr/bin/env node
/**
 * Psionic Code Instant-Boot & Responsiveness Performance Guard (#15119).
 *
 * Measures real cold-process launch across all 3 Psionic Code surfaces (Desktop, OpenTUI, Mobile):
 *   - Desktop (`apps/psionic-desktop`): macOS Metal & Linux OpenGL headless `--perf-bench`
 *   - OpenTUI (`apps/psionic-code`): cold `--version` / `--help` + real OS PTY `interactivePromptReadyMs`
 *     & `firstKeystrokeEchoMs`
 *   - Mobile (`apps/mobile`): Nitro UI iOS/Android app (legacy Pure-GPU mobile perf-bench retired)
 *
 * Enforces:
 *   1. Zero-loader / zero-splash / instant-typing truth invariants (`psionic.perf-receipt.v1`, 0 tolerance)
 *   2. Hard absolute SLA ceilings
 *   3. Monotonic ratchet baseline regression limits (`docs/audits/psionic-perf-baseline.json`)
 *
 * Usage:
 *   node scripts/psionic-perf-guard.mjs [--check] [--surface desktop|tui|mobile|all] [--samples 5] [--build] [--json]
 *   node scripts/psionic-perf-guard.mjs --ratchet [--surface desktop|tui|mobile|all] [--samples 5]
 */
import { execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { performance } from "node:perf_hooks"
import { fileURLToPath, pathToFileURL } from "node:url"

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = path.resolve(SCRIPT_DIR, "..")
export const DEFAULT_BASELINE_PATH = path.join(REPO_ROOT, "docs", "audits", "psionic-perf-baseline.json")
export const DESKTOP_APP_DIR = path.join(REPO_ROOT, "apps", "psionic-desktop")
export const DESKTOP_MACOS_BINARY = path.join(
  DESKTOP_APP_DIR,
  "build",
  "PsionicCodeDesktop.app",
  "Contents",
  "MacOS",
  "PsionicCodeDesktop"
)
export const DESKTOP_LINUX_BINARY = path.join(DESKTOP_APP_DIR, "build", "linux", "PsionicCodeDesktop")
export const MOBILE_IOS_DIR = path.join(REPO_ROOT, "apps", "mobile", "ios")
export const MOBILE_SIM_APP = path.join(
  MOBILE_IOS_DIR,
  "build",
  "Build",
  "Products",
  "Debug-iphonesimulator",
  "OpenAgents.app"
)
export const MOBILE_BUNDLE_ID = "com.openagents.app"

export const VALID_RECEIPT_SCHEMAS = new Set(["psionic.perf-receipt.v1", "desktop-perf-receipt/1"])

export const DESKTOP_METRIC_SPECS = Object.freeze([
  {
    key: "ttftMs",
    label: "Time-To-First-Type (TTFT)",
    extract: (r) => r.ttftMs,
    absoluteCeilingMs: 200.0,
    tolerancePct: 0.25,
    jitterBufferMs: 12.0,
    description: "Cold posix_spawn -> window + GPU ready + composer focused + real keystroke rendered on GPU"
  },
  {
    key: "ttffMs",
    label: "Time-To-First-Frame (TTFF)",
    extract: (r) => r.ttffMs,
    absoluteCeilingMs: 185.0,
    tolerancePct: 0.25,
    jitterBufferMs: 12.0,
    description: "Cold posix_spawn -> first opaque interactive .minimalChat GPU frame completed"
  },
  {
    key: "engineTotalInitMs",
    label: "Engine Total Init",
    extract: (r) => r.phasesMs.engineTotalInitMs,
    absoluteCeilingMs: 10.0,
    tolerancePct: 0.35,
    jitterBufferMs: 1.5,
    description: "PureGpuDesktopEngine.init (GPU device, shaders, glyph atlas, Coax C11)"
  },
  {
    key: "fenixSandboxInitMs",
    label: "Fenix Init (Main Thread)",
    extract: (r) => r.phasesMs.fenixSandboxInitMs,
    absoluteCeilingMs: 2.0,
    allowZero: true,
    tolerancePct: 0.5,
    jitterBufferMs: 0.6,
    description: "Must stay deferred off main thread (0 synchronous Zstd/JSON pack mount)"
  },
  {
    key: "onboardingBackdropMs",
    label: "Onboarding Backdrop Init",
    extract: (r) => r.phasesMs.onboardingBackdropMs,
    absoluteCeilingMs: 0.1,
    tolerancePct: 0.0,
    jitterBufferMs: 0.05,
    description: "Must stay strictly lazy (0.00ms on default instant-chat boot)"
  },
  {
    key: "glyphAtlasInitMs",
    label: "Glyph Atlas Init",
    extract: (r) => r.phasesMs.glyphAtlasInitMs,
    absoluteCeilingMs: 3.0,
    tolerancePct: 0.4,
    jitterBufferMs: 0.6,
    description: "Cached 2x TTF descriptor load + 1024x1024 R8 glyph atlas setup"
  },
  {
    key: "keystrokeToPixelP50Ms",
    label: "Keystroke-to-Pixel P50",
    extract: (r) => r.keystrokeToPixelP50Ms,
    absoluteCeilingMs: 4.0,
    tolerancePct: 0.35,
    jitterBufferMs: 0.6,
    description: "Median latency from real AirlockFieldEditor keystroke to completed 2560x1680 GPU frame"
  },
  {
    key: "keystrokeToPixelP95Ms",
    label: "Keystroke-to-Pixel P95",
    extract: (r) => r.keystrokeToPixelP95Ms,
    absoluteCeilingMs: 8.33,
    tolerancePct: 0.35,
    jitterBufferMs: 1.0,
    description: "95th-percentile typing burst latency (must stay inside single 120Hz 8.33ms frame)"
  },
  {
    key: "frameCpuP95Ms",
    label: "Steady Frame CPU P95",
    extract: (r) => r.frameCpuP95Ms,
    absoluteCeilingMs: 3.0,
    tolerancePct: 0.45,
    jitterBufferMs: 0.6,
    description: "95th-percentile CPU encode time across 60 steady-state Retina frames"
  },
  {
    key: "frameGpuP95Ms",
    label: "Steady Frame GPU P95",
    extract: (r) => r.frameGpuP95Ms,
    absoluteCeilingMs: 3.0,
    tolerancePct: 0.45,
    jitterBufferMs: 0.6,
    description: "95th-percentile GPU completion time across 60 steady-state Retina frames"
  }
])

export const TUI_METRIC_SPECS = Object.freeze([
  {
    key: "cliVersionMedianMs",
    label: "TUI CLI --version Cold Start",
    extract: (r) => r.cliVersionMedianMs,
    absoluteCeilingMs: 150.0,
    tolerancePct: 0.3,
    jitterBufferMs: 15.0,
    description: "Cold spawn of bun apps/psionic-code/src/cli.ts --version"
  },
  {
    key: "cliHelpMedianMs",
    label: "TUI CLI --help Cold Start",
    extract: (r) => r.cliHelpMedianMs,
    absoluteCeilingMs: 150.0,
    tolerancePct: 0.3,
    jitterBufferMs: 15.0,
    description: "Cold spawn of bun apps/psionic-code/src/cli.ts --help"
  },
  {
    key: "interactivePromptReadyMs",
    label: "TUI Interactive Prompt Ready",
    extract: (r) => r.interactivePromptReadyMs,
    absoluteCeilingMs: 650.0,
    tolerancePct: 0.3,
    jitterBufferMs: 45.0,
    description: "Cold PTY spawn -> OpenTUI Frame 1 rendered & composer focused with 0 spinners"
  },
  {
    key: "firstKeystrokeEchoMs",
    label: "TUI First-Keystroke PTY Echo",
    extract: (r) => r.firstKeystrokeEchoMs,
    absoluteCeilingMs: 65.0,
    tolerancePct: 0.35,
    jitterBufferMs: 10.0,
    description: "First PTY keystroke written -> echoed glyph rendered in OpenTUI composer"
  }
])

export const MOBILE_METRIC_SPECS = Object.freeze([
  {
    key: "ttftMs",
    label: "Mobile Time-To-First-Type",
    extract: (r) => r.ttftMs,
    absoluteCeilingMs: 1200.0,
    tolerancePct: 0.3,
    jitterBufferMs: 80.0,
    description: "Cold launch -> PureGpuZeratulViewController Frame 1 + composer focused + keystroke on Metal"
  },
  {
    key: "ttffMs",
    label: "Mobile Time-To-First-Frame",
    extract: (r) => r.ttffMs,
    absoluteCeilingMs: 1150.0,
    tolerancePct: 0.3,
    jitterBufferMs: 80.0,
    description: "Cold launch -> first opaque Pure-GPU Zeratul Metal frame (0 splash, 0 WKWebView)"
  },
  {
    key: "controllerToFirstFrameMs",
    label: "Zeratul Init -> First Frame",
    extract: (r) => r.controllerToFirstFrameMs,
    absoluteCeilingMs: 350.0,
    tolerancePct: 0.35,
    jitterBufferMs: 25.0,
    description: "PsionicRootContainerViewController.viewDidLoad -> completed Frame 1 on Metal"
  },
  {
    key: "keystrokeToPixelP50Ms",
    label: "Mobile Keystroke-to-Pixel P50",
    extract: (r) => r.keystrokeToPixelP50Ms,
    absoluteCeilingMs: 6.0,
    tolerancePct: 0.35,
    jitterBufferMs: 1.0,
    description: "Median latency from composer airlock keystroke to completed Metal frame"
  },
  {
    key: "keystrokeToPixelP95Ms",
    label: "Mobile Keystroke-to-Pixel P95",
    extract: (r) => r.keystrokeToPixelP95Ms,
    absoluteCeilingMs: 8.33,
    tolerancePct: 0.35,
    jitterBufferMs: 1.2,
    description: "95th-percentile typing burst latency (inside single 120Hz ProMotion 8.33ms frame)"
  },
  {
    key: "frameCpuP95Ms",
    label: "Mobile Steady Frame CPU P95",
    extract: (r) => r.frameCpuP95Ms,
    absoluteCeilingMs: 6.5,
    tolerancePct: 0.45,
    jitterBufferMs: 1.0,
    description: "95th-percentile CPU + CAMetalLayer drawable encode time across 60 steady-state Zeratul frames"
  },
  {
    key: "frameGpuP95Ms",
    label: "Mobile Steady Frame GPU P95",
    extract: (r) => r.frameGpuP95Ms,
    absoluteCeilingMs: 4.0,
    tolerancePct: 0.45,
    jitterBufferMs: 0.8,
    description: "95th-percentile Metal GPU completion time across 60 steady-state frames"
  }
])

export function roundMs(v) {
  if (typeof v !== "number" || !Number.isFinite(v)) return Number.NaN
  return Math.round(v * 1000) / 1000
}

export function median(values) {
  if (!Array.isArray(values) || values.length === 0) return 0
  for (const v of values) {
    if (typeof v !== "number" || !Number.isFinite(v)) {
      return Number.NaN
    }
  }
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function validateSampleSpecValues(tag, sample, specs, failures) {
  for (const spec of specs) {
    const raw = spec.extract(sample)
    if (typeof raw !== "number" || !Number.isFinite(raw)) {
      failures.push(`${tag}: metric '${spec.key}' must be a finite number, got ${JSON.stringify(raw)}`)
    }
  }
}

export function computeAllowedCeiling(baselineMs, spec) {
  if (typeof baselineMs !== "number" || !Number.isFinite(baselineMs)) {
    return spec.absoluteCeilingMs
  }
  const ratchetCeiling = baselineMs * (1 + spec.tolerancePct) + spec.jitterBufferMs
  return roundMs(Math.min(spec.absoluteCeilingMs, ratchetCeiling))
}

function evaluateMetricRows(surfacePrefix, specs, extractSource, baselineMetrics, minSavedMs, failures, improvements) {
  const measured = {}
  const rows = []
  for (const spec of specs) {
    const rawVal = extractSource(spec)
    const isFiniteRaw = typeof rawVal === "number" && Number.isFinite(rawVal)
    const med = isFiniteRaw ? roundMs(rawVal) : Number.NaN
    measured[spec.key] = med
    const baseEntry = baselineMetrics?.[spec.key]
    const baselineMs = typeof baseEntry === "number" ? baseEntry : baseEntry?.baselineMs
    const ceilingMs = computeAllowedCeiling(baselineMs, spec)
    const minValid = spec.allowZero || spec.absoluteCeilingMs <= 0.2 ? 0 : 0.0001
    const passed = isFiniteRaw && Number.isFinite(med) && med >= minValid && med <= ceilingMs && med <= spec.absoluteCeilingMs

    if (!passed) {
      const labelKey = surfacePrefix ? `${surfacePrefix}.${spec.key}` : spec.key
      if (!isFiniteRaw || !Number.isFinite(med)) {
        failures.push(
          `REGRESSION ${labelKey}: invalid non-finite metric ${JSON.stringify(rawVal)} (guard ceiling ${ceilingMs}ms, hard SLA ${spec.absoluteCeilingMs}ms)`
        )
      } else {
        const deltaStr =
          typeof baselineMs === "number"
            ? ` (+${roundMs(med - baselineMs)}ms vs baseline ${baselineMs}ms)`
            : ""
        failures.push(
          `REGRESSION ${labelKey}: measured ${med}ms > guard ceiling ${ceilingMs}ms (hard SLA ${spec.absoluteCeilingMs}ms)${deltaStr}`
        )
      }
    } else if (
      typeof baselineMs === "number" &&
      baselineMs > 0 &&
      med < baselineMs * 0.9 &&
      baselineMs - med >= minSavedMs
    ) {
      improvements.push({
        key: spec.key,
        baselineMs,
        measuredMs: med,
        savedMs: roundMs(baselineMs - med)
      })
    }

    rows.push({
      key: spec.key,
      label: spec.label,
      measuredMs: med,
      baselineMs: typeof baselineMs === "number" ? baselineMs : null,
      ceilingMs,
      absoluteCeilingMs: spec.absoluteCeilingMs,
      passed
    })
  }
  return { measured, rows }
}

function aggregatePhaseMedians(samples) {
  if (!Array.isArray(samples) || samples.length === 0) return {}
  const phaseKeys = new Set()
  for (const s of samples) {
    for (const k of Object.keys(s.phasesMs || {})) phaseKeys.add(k)
  }
  const phasesMedianMs = {}
  for (const k of phaseKeys) {
    const vals = samples.map((s) => s.phasesMs?.[k]).filter((v) => typeof v === "number" && Number.isFinite(v))
    if (vals.length === samples.length) {
      phasesMedianMs[k] = roundMs(median(vals))
    }
  }
  return phasesMedianMs
}

export function evaluateDesktopSamples(samples, baselineMetrics = {}) {
  const failures = []
  const improvements = []

  if (!Array.isArray(samples) || samples.length === 0) {
    return {
      ok: false,
      measured: {},
      rows: [],
      phasesMedianMs: {},
      failures: ["No desktop perf-bench samples were collected."],
      improvements: []
    }
  }

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]
    const tag = `sample[${i}]`
    if (!s || typeof s !== "object") {
      failures.push(`${tag}: sample must be a non-null object`)
      continue
    }
    if (!VALID_RECEIPT_SCHEMAS.has(s.schema)) {
      failures.push(`${tag}: unexpected schema '${s.schema}'`)
    }
    if (s.schema === "psionic.perf-receipt.v1" && s.surface !== "desktop") {
      failures.push(`${tag}: expected surface='desktop', got '${s.surface}'`)
    }
    if (s.schema === "psionic.perf-receipt.v1" || s.permissionMode !== undefined) {
      if (s.permissionMode !== "bypassPermissions") {
        failures.push(
          `${tag}: default permissionMode must be 'bypassPermissions', got ${JSON.stringify(s.permissionMode)}`
        )
      }
    }
    if (!s.ok) {
      failures.push(`${tag}: perf-bench receipt reported ok=false`)
    }
    if (s.initialScreen !== "chat") {
      failures.push(
        `${tag}: default launch screen must be 'chat', got '${s.initialScreen}' (onboarding loader gate regression)`
      )
    }
    if (typeof s.initialRevealAnim !== "number" || s.initialRevealAnim < 0.99) {
      failures.push(`${tag}: initialRevealAnim must be 1.0 (zero fade-in delay), got ${s.initialRevealAnim}`)
    }
    if (!s.initialComposerFocused) {
      failures.push(`${tag}: composer must be focused immediately on Frame 1 (initialComposerFocused=false)`)
    }
    if (!s.composerReadyOnFirstFrame) {
      failures.push(`${tag}: composerReadyOnFirstFrame=false`)
    }
    if (s.loadingIndicatorsVisible !== 0) {
      failures.push(`${tag}: loadingIndicatorsVisible must be 0, got ${s.loadingIndicatorsVisible}`)
    }
    if (!s.firstKeystrokeVerified) {
      failures.push(`${tag}: firstKeystrokeVerified=false (first keystroke did not update composer & caret on Frame 1)`)
    }
    if (!s.typingBurstVerified) {
      failures.push(`${tag}: typingBurstVerified=false (30-char typing burst caret/text verification failed)`)
    }
    if (!s.metallibLoaded) {
      failures.push(`${tag}: metallibLoaded=false (fell back to runtime shader compilation!)`)
    }
    if (!s.loadedPsionicSans || !s.loadedPsionicMono) {
      failures.push(`${tag}: bundled Psionic Sans/Mono variable fonts failed to load`)
    }
    if (typeof s.ttftMs !== "number" || !Number.isFinite(s.ttftMs) || s.ttftMs <= 0) {
      failures.push(`${tag}: invalid ttftMs=${s.ttftMs}`)
    }
    validateSampleSpecValues(tag, s, DESKTOP_METRIC_SPECS, failures)
  }

  const { measured, rows } = evaluateMetricRows(
    "",
    DESKTOP_METRIC_SPECS,
    (spec) => median(samples.map((s) => spec.extract(s))),
    baselineMetrics,
    0.25,
    failures,
    improvements
  )

  return {
    ok: failures.length === 0,
    measured,
    rows,
    phasesMedianMs: aggregatePhaseMedians(samples),
    meta: {
      platform: samples[0].platform,
      metalDeviceName: samples[0].metalDeviceName,
      binaryBytes: samples[0].binaryBytes,
      metallibLoaded: samples[0].metallibLoaded,
      atlasGlyphsAfterFirstFrame: Math.round(median(samples.map((s) => s.atlasGlyphsAfterFirstFrame))),
      nonBlackPixelRatio: roundMs(median(samples.map((s) => s.nonBlackPixelRatio))),
      samples: samples.length
    },
    failures,
    improvements
  }
}

export function evaluateTuiMetrics(measuredInput, baselineMetrics = {}, ptySamples = []) {
  const failures = []
  const improvements = []

  for (let i = 0; i < ptySamples.length; i++) {
    const s = ptySamples[i]
    const tag = `tui.sample[${i}]`
    if (!s || typeof s !== "object") {
      failures.push(`${tag}: sample must be a non-null object`)
      continue
    }
    if (s.schema !== "psionic.perf-receipt.v1" || s.surface !== "tui") {
      failures.push(`${tag}: expected schema='psionic.perf-receipt.v1' surface='tui', got '${s.schema}'/'${s.surface}'`)
    }
    if (!s.ok) {
      failures.push(`${tag}: TUI perf-bench receipt reported ok=false`)
    }
    if (s.permissionMode !== "bypassPermissions") {
      failures.push(
        `${tag}: default permissionMode must be 'bypassPermissions', got ${JSON.stringify(s.permissionMode)}`
      )
    }
    if (s.initialScreen !== "chat") {
      failures.push(`${tag}: initialScreen must be 'chat', got '${s.initialScreen}'`)
    }
    if (!s.initialComposerFocused || !s.composerReadyOnFirstFrame) {
      failures.push(`${tag}: TUI composer must be focused and ready on Frame 1`)
    }
    if (s.loadingIndicatorsVisible !== 0) {
      failures.push(`${tag}: TUI loadingIndicatorsVisible must be 0 on cold boot, got ${s.loadingIndicatorsVisible}`)
    }
    if (!s.firstKeystrokeVerified) {
      failures.push(`${tag}: TUI firstKeystrokeVerified=false`)
    }
    validateSampleSpecValues(tag, s, TUI_METRIC_SPECS.slice(2), failures)
  }

  const hasMeasuredProp = (key) =>
    measuredInput !== null &&
    typeof measuredInput === "object" &&
    Object.prototype.hasOwnProperty.call(measuredInput, key)
  const specsToCheck = TUI_METRIC_SPECS.filter(
    (spec) =>
      spec.key === "cliVersionMedianMs" ||
      spec.key === "cliHelpMedianMs" ||
      ptySamples.length > 0 ||
      hasMeasuredProp(spec.key) ||
      baselineMetrics?.[spec.key] !== undefined
  )
  const { measured, rows } = evaluateMetricRows(
    "tui",
    specsToCheck,
    (spec) => spec.extract(measuredInput ?? {}),
    baselineMetrics,
    2.0,
    failures,
    improvements
  )

  return {
    ok: failures.length === 0,
    measured,
    rows,
    phasesMedianMs: aggregatePhaseMedians(ptySamples),
    ...(ptySamples.length > 0
      ? {
          meta: {
            platform: ptySamples[0].platform,
            runtime: ptySamples[0].runtime,
            screenMode: ptySamples[0].screenMode,
            samples: ptySamples.length
          }
        }
      : {}),
    failures,
    improvements
  }
}

export function evaluateMobileSamples(samples, baselineMetrics = {}) {
  const failures = []
  const improvements = []

  if (!Array.isArray(samples) || samples.length === 0) {
    return {
      ok: false,
      measured: {},
      rows: [],
      phasesMedianMs: {},
      failures: ["No mobile perf-bench samples were collected."],
      improvements: []
    }
  }

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]
    const tag = `mobile.sample[${i}]`
    if (!s || typeof s !== "object") {
      failures.push(`${tag}: sample must be a non-null object`)
      continue
    }
    if (s.schema !== "psionic.perf-receipt.v1" || s.surface !== "mobile") {
      failures.push(
        `${tag}: expected schema='psionic.perf-receipt.v1' surface='mobile', got '${s.schema}'/'${s.surface}'`
      )
    }
    if (!s.ok) {
      failures.push(`${tag}: mobile perf-bench receipt reported ok=false`)
    }
    if (s.initialScreen !== "chat" || s.uiMode !== "zeratul") {
      failures.push(
        `${tag}: mobile launch must boot directly into Zeratul chat, got screen='${s.initialScreen}' uiMode='${s.uiMode}'`
      )
    }
    if (s.permissionMode !== "bypassPermissions") {
      failures.push(
        `${tag}: default permissionMode must be 'bypassPermissions', got ${JSON.stringify(s.permissionMode)}`
      )
    }
    if (s.webViewMounted) {
      failures.push(`${tag}: webViewMounted=true (Pure-GPU Zeratul must mount 0 WKWebView/WebView instances!)`)
    }
    if (typeof s.initialRevealAnim !== "number" || s.initialRevealAnim < 0.99) {
      failures.push(`${tag}: initialRevealAnim must be 1.0 (zero splash/fade delay), got ${s.initialRevealAnim}`)
    }
    if (!s.initialComposerFocused || !s.composerReadyOnFirstFrame) {
      failures.push(`${tag}: composerReadyOnFirstFrame=false`)
    }
    if (s.loadingIndicatorsVisible !== 0) {
      failures.push(`${tag}: loadingIndicatorsVisible must be 0, got ${s.loadingIndicatorsVisible}`)
    }
    if (!s.metallibLoaded) {
      failures.push(`${tag}: metallibLoaded=false`)
    }
    if (!s.firstKeystrokeVerified || !s.typingBurstVerified) {
      failures.push(
        `${tag}: keystroke verification failed (first=${s.firstKeystrokeVerified}, burst=${s.typingBurstVerified})`
      )
    }
    if (typeof s.ttftMs !== "number" || !Number.isFinite(s.ttftMs) || s.ttftMs <= 0) {
      failures.push(`${tag}: invalid ttftMs=${s.ttftMs}`)
    }
    validateSampleSpecValues(tag, s, MOBILE_METRIC_SPECS, failures)
  }

  const { measured, rows } = evaluateMetricRows(
    "mobile",
    MOBILE_METRIC_SPECS,
    (spec) => median(samples.map((s) => spec.extract(s))),
    baselineMetrics,
    0.5,
    failures,
    improvements
  )

  return {
    ok: failures.length === 0,
    measured,
    rows,
    phasesMedianMs: aggregatePhaseMedians(samples),
    meta: {
      platform: samples[0].platform,
      metalDeviceName: samples[0].metalDeviceName,
      binaryBytes: samples[0].binaryBytes ?? 0,
      metallibLoaded: samples[0].metallibLoaded,
      atlasGlyphsAfterFirstFrame: Math.round(median(samples.map((s) => s.atlasGlyphsAfterFirstFrame ?? 0))),
      samples: samples.length
    },
    failures,
    improvements
  }
}

/**
 * Monotonic ratchet updater: ONLY tightens baseline values downward (faster), NEVER raises them.
 */
export function computeRatchetUpdate(existingMetrics = {}, measured = {}, specs = DESKTOP_METRIC_SPECS) {
  const next = {}
  const tightened = []

  for (const spec of specs) {
    const m = measured[spec.key]
    const prevRaw = existingMetrics?.[spec.key]
    const prevBaseline = typeof prevRaw === "number" ? prevRaw : prevRaw?.baselineMs

    let newBaseline
    if (typeof prevBaseline === "number" && Number.isFinite(prevBaseline)) {
      if (typeof m === "number" && Number.isFinite(m) && m < prevBaseline) {
        newBaseline = roundMs(m)
        tightened.push({ key: spec.key, fromMs: prevBaseline, toMs: newBaseline })
      } else {
        newBaseline = roundMs(prevBaseline)
      }
    } else if (typeof m === "number" && Number.isFinite(m)) {
      newBaseline = roundMs(m)
      tightened.push({ key: spec.key, fromMs: null, toMs: newBaseline })
    } else {
      continue
    }

    next[spec.key] = {
      baselineMs: newBaseline,
      maxAllowedMs: computeAllowedCeiling(newBaseline, spec),
      absoluteCeilingMs: spec.absoluteCeilingMs
    }
  }

  return { metrics: next, tightened }
}

function newestMtimeMs(dirOrFile) {
  if (!fs.existsSync(dirOrFile)) return 0
  const st = fs.statSync(dirOrFile)
  if (!st.isDirectory()) return st.mtimeMs
  let maxMtime = st.mtimeMs
  for (const entry of fs.readdirSync(dirOrFile, { withFileTypes: true })) {
    if (entry.name === "build" || entry.name === "Generated" || entry.name === "node_modules") continue
    const m = newestMtimeMs(path.join(dirOrFile, entry.name))
    if (m > maxMtime) maxMtime = m
  }
  return maxMtime
}

function ensureDesktopBinaryReady(forceBuild) {
  if (!fs.existsSync(DESKTOP_APP_DIR)) {
    return {
      ready: false,
      retired: true,
      binaryPath: "",
      clockEnv: "",
      reason: "apps/psionic-desktop retired (consumed via OpenAgents Desktop apps/desktop)"
    }
  }
  if (process.platform === "linux") {
    let needsBuild = forceBuild || !fs.existsSync(DESKTOP_LINUX_BINARY)
    if (!needsBuild) {
      const binMtime = fs.statSync(DESKTOP_LINUX_BINARY).mtimeMs
      const srcMtime = Math.max(
        newestMtimeMs(path.join(DESKTOP_APP_DIR, "linux")),
        newestMtimeMs(path.join(DESKTOP_APP_DIR, "build.sh"))
      )
      if (srcMtime > binMtime) needsBuild = true
    }
    if (needsBuild) {
      execFileSync("bash", ["./build.sh"], {
        cwd: DESKTOP_APP_DIR,
        stdio: "pipe",
        timeout: 150_000
      })
    }
    return {
      ready: fs.existsSync(DESKTOP_LINUX_BINARY),
      binaryPath: DESKTOP_LINUX_BINARY,
      clockEnv: "monotonic",
      reason: ""
    }
  }

  if (process.platform !== "darwin") {
    return {
      ready: false,
      binaryPath: "",
      clockEnv: "",
      reason: `Desktop Pure-GPU perf-bench requires darwin or linux (current: ${process.platform})`
    }
  }

  let needsBuild = forceBuild || !fs.existsSync(DESKTOP_MACOS_BINARY)
  if (!needsBuild) {
    const binMtime = fs.statSync(DESKTOP_MACOS_BINARY).mtimeMs
    const srcMtime = Math.max(
      newestMtimeMs(path.join(DESKTOP_APP_DIR, "macos", "Sources")),
      newestMtimeMs(path.join(DESKTOP_APP_DIR, "macos", "Shaders")),
      newestMtimeMs(path.join(DESKTOP_APP_DIR, "build.sh"))
    )
    if (srcMtime > binMtime) needsBuild = true
  }
  if (needsBuild) {
    execFileSync("bash", ["./build.sh"], {
      cwd: DESKTOP_APP_DIR,
      stdio: "pipe",
      timeout: 150_000
    })
  }
  return {
    ready: fs.existsSync(DESKTOP_MACOS_BINARY),
    binaryPath: DESKTOP_MACOS_BINARY,
    clockEnv: "monotonic_raw",
    reason: ""
  }
}

function collectDesktopSamples(sampleCount, binaryPath, clockEnv) {
  const runOnce = () => {
    const spawnNs = process.hrtime.bigint().toString()
    const env = {
      ...process.env,
      PSIONIC_BENCH_SPAWN_NS: spawnNs,
      ...(clockEnv === "monotonic" ? { PSIONIC_BENCH_CLOCK: "monotonic" } : {})
    }
    const stdout = execFileSync(binaryPath, ["--perf-bench"], {
      encoding: "utf8",
      env,
      timeout: 30_000
    })
    return JSON.parse(stdout)
  }

  // Warmup exec + brief AGX settle so OS codesign / page-cache first-load and GPU reclamation
  // after a preceding build or offscreen self-test settle before cold-spawn measurement.
  runOnce()
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 350)
  runOnce()

  const samples = []
  for (let i = 0; i < sampleCount; i++) {
    samples.push(runOnce())
  }
  return samples
}

const PTY_TUI_BENCH_PY = `
import fcntl, json, os, pty, select, struct, subprocess, sys, tempfile, termios, time

repo_root = sys.argv[1]
cli_path = sys.argv[2]

with tempfile.TemporaryDirectory(prefix="psi-tui-perf-") as tmp:
    out_json = os.path.join(tmp, "receipt.json")
    ready_file = os.path.join(tmp, "ready.txt")
    key_epoch_file = os.path.join(tmp, "key_epoch.txt")
    master_fd, slave_fd = pty.openpty()
    fcntl.ioctl(slave_fd, termios.TIOCSWINSZ, struct.pack("HHHH", 36, 120, 0, 0))
    env = dict(os.environ)
    env["PSIONIC_PERF_BENCH"] = "1"
    env["PSIONIC_PERF_BENCH_EXTERNAL_KEYS"] = "1"
    env["PSIONIC_PERF_BENCH_READY_FILE"] = ready_file
    env["PSIONIC_PERF_BENCH_KEY_EPOCH_FILE"] = key_epoch_file
    env["PSIONIC_PERF_BENCH_OUT"] = out_json
    env["PSIONIC_NO_SESSION_PERSISTENCE"] = "1"
    env["TERM"] = "xterm-256color"
    t_spawn = time.clock_gettime_ns(time.CLOCK_MONOTONIC_RAW)
    env["PSIONIC_BENCH_SPAWN_NS"] = str(t_spawn)
    env["PSIONIC_BENCH_SPAWN_EPOCH_MS"] = f"{time.time() * 1000.0:.6f}"
    proc = subprocess.Popen(
        ["bun", cli_path, "--bare", "--perf-bench", "--perf-bench-out", out_json],
        cwd=repo_root,
        stdin=slave_fd,
        stdout=slave_fd,
        stderr=slave_fd,
        env=env,
        close_fds=True,
        start_new_session=True,
    )
    os.close(slave_fd)
    key_sent = False
    t_ready = 0
    t_key = 0
    t_echo = 0
    post_key_bytes = bytearray()
    deadline = time.monotonic() + 15.0
    try:
        while time.monotonic() < deadline:
            r, _, _ = select.select([master_fd], [], [], 0.001)
            if r:
                try:
                    chunk = os.read(master_fd, 65536)
                    if not chunk:
                        break
                    if b"\\x1b[c" in chunk or b"\\x1b[>c" in chunk:
                        os.write(master_fd, b"\\x1b[?62;22c")
                    if key_sent:
                        post_key_bytes.extend(chunk)
                        if t_echo == 0 and b"p" in post_key_bytes:
                            t_echo = time.clock_gettime_ns(time.CLOCK_MONOTONIC_RAW)
                except OSError:
                    break
            if not key_sent and os.path.exists(ready_file):
                t_ready = time.clock_gettime_ns(time.CLOCK_MONOTONIC_RAW)
                with open(key_epoch_file, "w") as kf:
                    kf.write(f"{time.time() * 1000.0:.6f}")
                t_key = time.clock_gettime_ns(time.CLOCK_MONOTONIC_RAW)
                os.write(master_fd, b"p")
                key_sent = True
            if proc.poll() is not None:
                # Drain any remaining PTY master output written just before exit
                while True:
                    dr, _, _ = select.select([master_fd], [], [], 0.0)
                    if not dr:
                        break
                    try:
                        tail = os.read(master_fd, 65536)
                        if not tail:
                            break
                        if key_sent:
                            post_key_bytes.extend(tail)
                            if t_echo == 0 and b"p" in post_key_bytes:
                                t_echo = time.clock_gettime_ns(time.CLOCK_MONOTONIC_RAW)
                    except OSError:
                        break
                break
        try:
            proc.wait(timeout=3.0)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=2.0)
    finally:
        if proc.poll() is None:
            proc.kill()
        try:
            os.close(master_fd)
        except OSError:
            pass
    if proc.returncode != 0 or not os.path.exists(out_json):
        sys.stderr.write(f"TUI PTY bench failed rc={proc.returncode}\\n")
        sys.exit(1)
    if t_echo == 0:
        sys.stderr.write("TUI PTY bench failed: keystroke 'p' was never echoed on PTY master_fd\\n")
        sys.exit(1)
    with open(out_json, "r", encoding="utf-8") as f:
        rec = json.load(f)
    if t_echo > t_key > 0:
        rec["ptyRoundtripEchoMs"] = round((t_echo - t_key) / 1e6, 3)
    if t_ready > t_spawn > 0:
        rec["ptySpawnToReadyMs"] = round((t_ready - t_spawn) / 1e6, 3)
    sys.stdout.write(json.dumps(rec))
`

function collectTuiColdStart(sampleCount) {
  const cliPath = path.join(REPO_ROOT, "apps", "psionic-code", "src", "cli.ts")
  const runFlag = (flag) => {
    const warm = spawnSync("bun", [cliPath, flag], { cwd: REPO_ROOT, stdio: "pipe", timeout: 15_000 })
    if (warm.status !== 0) {
      throw new Error(`bun ${cliPath} ${flag} failed with status ${warm.status}: ${warm.stderr?.toString() ?? ""}`)
    }
    const timings = []
    for (let i = 0; i < sampleCount; i++) {
      const t0 = performance.now()
      const res = spawnSync("bun", [cliPath, flag], { cwd: REPO_ROOT, stdio: "pipe", timeout: 15_000 })
      const dt = performance.now() - t0
      if (res.status !== 0) {
        throw new Error(`bun ${cliPath} ${flag} exited ${res.status}`)
      }
      timings.push(dt)
    }
    return roundMs(median(timings))
  }

  const runPtyOnce = () => {
    const stdout = execFileSync("python3", ["-c", PTY_TUI_BENCH_PY, REPO_ROOT, cliPath], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      timeout: 25_000
    })
    return JSON.parse(stdout)
  }

  // 1 warmup PTY launch so bun bytecode / dylib page cache settles
  runPtyOnce()
  const ptySamples = []
  for (let i = 0; i < sampleCount; i++) {
    ptySamples.push(runPtyOnce())
  }

  const cliVersionMedianMs = runFlag("--version")
  const cliHelpMedianMs = runFlag("--help")
  const interactivePromptReadyMs = roundMs(median(ptySamples.map((s) => s.interactivePromptReadyMs)))
  const firstKeystrokeEchoMs = roundMs(median(ptySamples.map((s) => s.firstKeystrokeEchoMs)))

  return {
    measured: {
      cliVersionMedianMs,
      cliHelpMedianMs,
      interactivePromptReadyMs,
      firstKeystrokeEchoMs
    },
    ptySamples
  }
}

function discoverBootedIosSimulatorUdid(allowHeadlessBoot) {
  if (process.platform !== "darwin") {
    return { udid: "", deviceName: "", reason: `iOS Simulator requires darwin (current: ${process.platform})` }
  }
  const envUdid = process.env.PSIONIC_IOS_SIM_UDID?.trim()
  try {
    const raw = execFileSync("xcrun", ["simctl", "list", "devices", "-j"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 15_000
    })
    const parsed = JSON.parse(raw)
    const devicesByRuntime = parsed.devices ?? {}
    const booted = []
    const availableIphones = []
    for (const [runtime, list] of Object.entries(devicesByRuntime)) {
      if (!runtime.toLowerCase().includes("ios") || !Array.isArray(list)) continue
      for (const dev of list) {
        if (!dev || dev.isAvailable === false) continue
        if (dev.state === "Booted") {
          booted.push(dev)
        } else if (typeof dev.name === "string" && (dev.name.includes("iPhone") || dev.name.includes("OpenAgents"))) {
          availableIphones.push(dev)
        }
      }
    }
    if (envUdid) {
      const match = booted.find((d) => d.udid === envUdid)
      if (match) return { udid: match.udid, deviceName: match.name, reason: "" }
    }
    if (booted.length > 0) {
      // Prefer secondary dev simulator if multiple are booted to avoid colliding with interactive work
      const preferred = booted.find((d) => d.name === "OpenAgents Dev 2") ?? booted[0]
      return { udid: preferred.udid, deviceName: preferred.name, reason: "" }
    }
    if (allowHeadlessBoot && availableIphones.length > 0) {
      const target = availableIphones[0]
      execFileSync("xcrun", ["simctl", "boot", target.udid], { stdio: "pipe", timeout: 45_000 })
      execFileSync("xcrun", ["simctl", "bootstatus", target.udid, "-b"], { stdio: "pipe", timeout: 60_000 })
      return { udid: target.udid, deviceName: target.name, reason: "" }
    }
    return { udid: "", deviceName: "", reason: "No booted iOS Simulator found." }
  } catch (err) {
    return {
      udid: "",
      deviceName: "",
      reason: `xcrun simctl unavailable: ${err instanceof Error ? err.message : String(err)}`
    }
  }
}

export function resolveExplicitMobileRequirement(surface, env = process.env) {
  if (env?.PSIONIC_PERF_REQUIRE_MOBILE === "0") return false
  return surface === "mobile" || env?.PSIONIC_PERF_REQUIRE_MOBILE === "1"
}

export function hasStagedMobileModelWeights(env = process.env, homedir = os.homedir()) {
  const zealotDir =
    env?.PSIONIC_ZEALOT_MODEL_DIR?.trim() || path.join(homedir, ".openagents", "models", "zealot-gate-96m-q8-v1")
  const dragoonDir =
    env?.PSIONIC_DRAGOON_MODEL_DIR?.trim() || path.join(homedir, ".openagents", "models", "dragoon-compact-300m-q8-v3")
  return fs.existsSync(zealotDir) && fs.existsSync(dragoonDir)
}

function ensureMobileSimAppReady(forceBuild, explicitMobileSurface) {
  const perfBenchSource = path.join(MOBILE_IOS_DIR, "Sources", "PureGpuMobilePerfBench.swift")
  if (!fs.existsSync(perfBenchSource)) {
    return {
      ready: false,
      retired: true,
      udid: "",
      deviceName: "",
      reason: "Legacy Pure-GPU mobile perf-bench retired (consolidated onto apps/mobile Nitro UI)"
    }
  }
  const sim = discoverBootedIosSimulatorUdid(explicitMobileSurface)
  if (!sim.udid) {
    return { ready: false, udid: "", deviceName: "", reason: sim.reason }
  }
  const binaryInsideApp = path.join(MOBILE_SIM_APP, "PsionicMobile")
  let needsBuild = forceBuild || !fs.existsSync(binaryInsideApp)
  if (!needsBuild) {
    const binMtime = fs.statSync(binaryInsideApp).mtimeMs
    const srcMtime = Math.max(
      newestMtimeMs(path.join(MOBILE_IOS_DIR, "Sources", "PsionicMobileApp.swift")),
      newestMtimeMs(path.join(MOBILE_IOS_DIR, "Sources", "PureGpuMobilePerfBench.swift"))
    )
    if (srcMtime > binMtime) needsBuild = true
  }
  if (needsBuild) {
    if (!explicitMobileSurface && !hasStagedMobileModelWeights()) {
      return {
        ready: false,
        udid: sim.udid,
        deviceName: sim.deviceName,
        reason: "Local mobile model weights (Zealot + Dragoon) not staged for full iOS Simulator build"
      }
    }
    execFileSync("bash", ["./build.sh"], {
      cwd: MOBILE_IOS_DIR,
      stdio: "pipe",
      timeout: 300_000
    })
  }
  if (!fs.existsSync(binaryInsideApp)) {
    return { ready: false, udid: sim.udid, deviceName: sim.deviceName, reason: `Missing ${MOBILE_SIM_APP}` }
  }
  execFileSync("xcrun", ["simctl", "install", sim.udid, MOBILE_SIM_APP], {
    stdio: "pipe",
    timeout: 60_000
  })
  return { ready: true, udid: sim.udid, deviceName: sim.deviceName, reason: "" }
}

function parseMobileConsoleReceipt(rawText) {
  const beginMarker = "PSIONIC_PERF_RECEIPT_BEGIN"
  const endMarker = "PSIONIC_PERF_RECEIPT_END"
  const start = rawText.indexOf(beginMarker)
  const end = rawText.indexOf(endMarker)
  if (start !== -1 && end > start) {
    const slice = rawText.slice(start + beginMarker.length, end).trim()
    return JSON.parse(slice)
  }
  return null
}

function collectMobileSamples(sampleCount, udid) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "openagents-mobile-perf-"))
  try {
    const runOnce = (idx) => {
      // Ensure app is completely terminated so every sample is a true cold process spawn
      spawnSync("xcrun", ["simctl", "terminate", udid, MOBILE_BUNDLE_ID], {
        stdio: "pipe",
        timeout: 10_000
      })
      const outJson = path.join(tmpDir, `receipt-${idx}.json`)
      try {
        fs.unlinkSync(outJson)
      } catch {
        /* ignore */
      }
      const spawnNs = process.hrtime.bigint().toString()
      const res = spawnSync(
        "xcrun",
        [
          "simctl",
          "launch",
          "--console-pty",
          udid,
          MOBILE_BUNDLE_ID,
          "--perf-bench",
          "--out-json",
          outJson
        ],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            SIMCTL_CHILD_PSIONIC_BENCH_SPAWN_NS: spawnNs,
            SIMCTL_CHILD_PSIONIC_MOBILE_PERF_BENCH: "1",
            SIMCTL_CHILD_PSIONIC_MOBILE_PERF_OUT: outJson
          },
          timeout: 30_000
        }
      )
      if (fs.existsSync(outJson)) {
        return JSON.parse(fs.readFileSync(outJson, "utf8"))
      }
      const combined = `${res.stdout ?? ""}\n${res.stderr ?? ""}`
      const parsed = parseMobileConsoleReceipt(combined)
      if (parsed) return parsed
      throw new Error(
        `Mobile --perf-bench did not emit receipt (status=${res.status}): ${combined.slice(0, 400)}`
      )
    }

    // 1 warmup launch so CoreSimulator dyld & Metal shader cache settle after install
    runOnce("warmup")

    const samples = []
    for (let i = 0; i < sampleCount; i++) {
      samples.push(runOnce(i))
    }
    return samples
  } finally {
    spawnSync("xcrun", ["simctl", "terminate", udid, MOBILE_BUNDLE_ID], {
      stdio: "pipe",
      timeout: 5_000
    })
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 550)
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

export function formatPerfReport(surfaceName, evalResult) {
  const lines = []
  const status = evalResult.ok ? "PASS" : "FAIL"
  lines.push(`\n=== Psionic Code Performance Guard [${surfaceName.toUpperCase()}] : ${status} ===`)
  if (evalResult.meta) {
    const m = evalResult.meta
    if (m.metalDeviceName) {
      const binMb = m.binaryBytes ? `${(m.binaryBytes / (1024 * 1024)).toFixed(2)} MiB` : "bundle"
      lines.push(
        `Device: ${m.metalDeviceName} | Platform: ${m.platform} | Binary: ${binMb} | Shaders: ${m.metallibLoaded ? "precompiled" : "FALLBACK"} | Samples: ${m.samples} cold spawns`
      )
    } else if (m.runtime) {
      lines.push(
        `Runtime: ${m.runtime} | Platform: ${m.platform} | Screen: ${m.screenMode} | Samples: ${m.samples} cold PTY spawns`
      )
    }
  }
  lines.push("")
  lines.push(
    `${"Metric".padEnd(32)} ${"Measured".padStart(10)} ${"Baseline".padStart(10)} ${"Ceiling".padStart(10)} ${"Hard SLA".padStart(10)}  Status`
  )
  lines.push("-".repeat(86))
  for (const row of evalResult.rows) {
    const mStr = `${row.measuredMs.toFixed(2)}ms`.padStart(10)
    const bStr = (row.baselineMs !== null ? `${row.baselineMs.toFixed(2)}ms` : "—").padStart(10)
    const cStr = `${row.ceilingMs.toFixed(2)}ms`.padStart(10)
    const hStr = `${row.absoluteCeilingMs.toFixed(2)}ms`.padStart(10)
    const st = row.passed ? "OK" : "REGRESSED"
    lines.push(`${row.label.padEnd(32)} ${mStr} ${bStr} ${cStr} ${hStr}  ${st}`)
  }

  if (evalResult.phasesMedianMs && Object.keys(evalResult.phasesMedianMs).length > 0) {
    lines.push("")
    lines.push("Phase Breakdown (median ms):")
    for (const [k, v] of Object.entries(evalResult.phasesMedianMs)) {
      lines.push(`  ${k.padEnd(30)} ${Number(v).toFixed(3).padStart(8)} ms`)
    }
  }

  if (evalResult.improvements?.length > 0) {
    lines.push("")
    lines.push("Faster than baseline (ratchet opportunities — run `pnpm perf:psionic:ratchet`):")
    for (const imp of evalResult.improvements) {
      lines.push(`  - ${imp.key}: ${imp.baselineMs}ms -> ${imp.measuredMs}ms (-${imp.savedMs}ms)`)
    }
  }

  if (evalResult.failures?.length > 0) {
    lines.push("")
    lines.push("Failures:")
    for (const f of evalResult.failures) {
      lines.push(`  x ${f}`)
    }
  }
  return lines.join("\n")
}

function parseArgs(argv) {
  const opts = {
    mode: "check",
    surface: "desktop",
    samples: 5,
    build: false,
    json: false,
    baselinePath: DEFAULT_BASELINE_PATH
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "--check") opts.mode = "check"
    else if (a === "--ratchet") opts.mode = "ratchet"
    else if (a === "--build") opts.build = true
    else if (a === "--json") opts.json = true
    else if (a === "--surface" && i + 1 < argv.length) opts.surface = argv[++i]
    else if (a.startsWith("--surface=")) opts.surface = a.slice("--surface=".length)
    else if (a === "--samples" && i + 1 < argv.length) opts.samples = Math.max(1, Number(argv[++i]) || 5)
    else if (a.startsWith("--samples=")) opts.samples = Math.max(1, Number(a.slice("--samples=".length)) || 5)
    else if (a === "--baseline" && i + 1 < argv.length) opts.baselinePath = path.resolve(argv[++i])
    else if (a.startsWith("--baseline=")) opts.baselinePath = path.resolve(a.slice("--baseline=".length))
  }
  return opts
}

function loadBaseline(baselinePath) {
  if (!fs.existsSync(baselinePath)) {
    return {
      schema: "psionic-perf-baseline/1",
      issue: "#15119",
      updatedAt: new Date().toISOString(),
      surfaces: {
        desktop: { metrics: {} },
        tui: { metrics: {} },
        mobile: { metrics: {} }
      }
    }
  }
  return JSON.parse(fs.readFileSync(baselinePath, "utf8"))
}

function saveBaselineFile(baselinePath, baseline) {
  baseline.updatedAt = new Date().toISOString()
  fs.mkdirSync(path.dirname(baselinePath), { recursive: true })
  fs.writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`, "utf8")
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  const baseline = loadBaseline(opts.baselinePath)
  const report = {
    schema: "psionic-perf-guard-report/1",
    receiptSchema: "psionic.perf-receipt.v1",
    mode: opts.mode,
    surface: opts.surface,
    ok: true,
    results: {}
  }

  const requestedSurfaces = new Set(
    opts.surface === "all"
      ? ["desktop", "tui", "mobile"]
      : opts.surface
          .split(",")
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean)
  )

  const runDesktop = requestedSurfaces.has("desktop")
  const runTui = requestedSurfaces.has("tui")
  const runMobile = requestedSurfaces.has("mobile")

  if (runDesktop) {
    const prep = ensureDesktopBinaryReady(opts.build)
    if (!prep.ready) {
      if (prep.retired || (process.platform !== "darwin" && process.platform !== "linux")) {
        if (!opts.json) console.log(`psionic-perf-guard: skipping desktop bench (${prep.reason})`)
      } else {
        console.error(`psionic-perf-guard: ERROR: ${prep.reason}`)
        process.exit(1)
      }
    } else {
      const samples = collectDesktopSamples(opts.samples, prep.binaryPath, prep.clockEnv)
      // Only enforce macOS Metal baseline ceilings against macOS Metal runs (Linux has its own GPU/driver profile)
      const desktopBaseline =
        samples[0]?.platform === "macos-metal" ? (baseline.surfaces?.desktop?.metrics ?? {}) : {}
      const evalRes = evaluateDesktopSamples(samples, desktopBaseline)
      report.results.desktop = evalRes
      if (!evalRes.ok) report.ok = false
      if (!opts.json) {
        console.log(formatPerfReport("desktop", evalRes))
      }
      if (opts.mode === "ratchet") {
        if (!evalRes.ok) {
          console.error("\nRefusing to ratchet desktop baseline because perf guard check failed.")
          process.exit(1)
        }
        if (samples[0]?.platform === "macos-metal") {
          const { metrics, tightened } = computeRatchetUpdate(
            baseline.surfaces?.desktop?.metrics ?? {},
            evalRes.measured,
            DESKTOP_METRIC_SPECS
          )
          baseline.surfaces = baseline.surfaces ?? {}
          baseline.surfaces.desktop = {
            ...(baseline.surfaces.desktop ?? {}),
            platform: evalRes.meta.platform,
            referenceDevice: evalRes.meta.metalDeviceName,
            binaryBytes: evalRes.meta.binaryBytes,
            metrics
          }
          saveBaselineFile(opts.baselinePath, baseline)
          if (!opts.json) {
            console.log(
              tightened.length > 0
                ? `\nRatcheted desktop baseline downward (${tightened.length} metrics tightened) -> ${opts.baselinePath}`
                : `\nDesktop baseline unchanged (already at or below current measurements).`
            )
          }
        }
      }
    }
  }

  if (runTui) {
    const { measured: tuiMeasured, ptySamples } = collectTuiColdStart(opts.samples)
    const evalRes = evaluateTuiMetrics(tuiMeasured, baseline.surfaces?.tui?.metrics ?? {}, ptySamples)
    report.results.tui = evalRes
    if (!evalRes.ok) report.ok = false
    if (!opts.json) {
      console.log(formatPerfReport("tui", evalRes))
    }
    if (opts.mode === "ratchet") {
      if (!evalRes.ok) {
        console.error("\nRefusing to ratchet TUI baseline because perf guard check failed.")
        process.exit(1)
      }
      const { metrics, tightened } = computeRatchetUpdate(
        baseline.surfaces?.tui?.metrics ?? {},
        evalRes.measured,
        TUI_METRIC_SPECS
      )
      baseline.surfaces = baseline.surfaces ?? {}
      baseline.surfaces.tui = {
        ...(baseline.surfaces.tui ?? {}),
        runtime: "bun",
        screenMode: evalRes.meta?.screenMode ?? "alternate-screen",
        metrics
      }
      saveBaselineFile(opts.baselinePath, baseline)
      if (!opts.json) {
        console.log(
          tightened.length > 0
            ? `\nRatcheted TUI baseline downward (${tightened.length} metrics tightened) -> ${opts.baselinePath}`
            : `\nTUI baseline unchanged.`
        )
      }
    }
  }

  if (runMobile) {
    const explicitMobile = resolveExplicitMobileRequirement(opts.surface, process.env)
    const prep = ensureMobileSimAppReady(opts.build, explicitMobile)
    if (!prep.ready) {
      if (prep.retired || !explicitMobile) {
        if (!opts.json) {
          console.log(`psionic-perf-guard: skipping iOS Simulator mobile bench (${prep.reason})`)
        }
      } else {
        console.error(`psionic-perf-guard: ERROR: ${prep.reason}`)
        process.exit(1)
      }
    } else {
      const samples = collectMobileSamples(opts.samples, prep.udid)
      const evalRes = evaluateMobileSamples(samples, baseline.surfaces?.mobile?.metrics ?? {})
      report.results.mobile = evalRes
      if (!evalRes.ok) report.ok = false
      if (!opts.json) {
        console.log(formatPerfReport("mobile", evalRes))
      }
      if (opts.mode === "ratchet") {
        if (!evalRes.ok) {
          console.error("\nRefusing to ratchet mobile baseline because perf guard check failed.")
          process.exit(1)
        }
        const nextMobile = {
          ...(baseline.surfaces?.mobile ?? {}),
          platform: evalRes.meta.platform,
          referenceDevice: `${prep.deviceName} (${evalRes.meta.metalDeviceName})`,
          metrics: {}
        }
        delete nextMobile.status
        const { metrics, tightened } = computeRatchetUpdate(
          baseline.surfaces?.mobile?.metrics ?? {},
          evalRes.measured,
          MOBILE_METRIC_SPECS
        )
        nextMobile.metrics = metrics
        baseline.surfaces = baseline.surfaces ?? {}
        baseline.surfaces.mobile = nextMobile
        saveBaselineFile(opts.baselinePath, baseline)
        if (!opts.json) {
          console.log(
            tightened.length > 0
              ? `\nRatcheted mobile baseline downward (${tightened.length} metrics tightened) -> ${opts.baselinePath}`
              : `\nMobile baseline unchanged.`
          )
        }
      }
    }
  }

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2))
  }

  if (!report.ok) {
    process.exit(1)
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
