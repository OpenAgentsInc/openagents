#!/usr/bin/env node
/**
 * Psionic Code Instant-Boot & Responsiveness Performance Guard (#15119).
 *
 * Measures real cold-process launch (including OS posix_spawn + dyld via
 * `PSIONIC_BENCH_SPAWN_NS` == macOS `CLOCK_MONOTONIC_RAW`), Time-To-First-Frame (TTFF),
 * Time-To-First-Type (TTFT), keystroke-to-pixel latency, and steady-state 120Hz frame
 * times, enforcing:
 *   1. Zero-loader / instant-typing truth invariants (0 tolerance)
 *   2. Hard absolute SLA ceilings
 *   3. Monotonic ratchet baseline regression limits (`docs/audits/psionic-perf-baseline.json`)
 *
 * Usage:
 *   node scripts/psionic-perf-guard.mjs [--check] [--surface desktop|tui|all] [--samples 5] [--build] [--json]
 *   node scripts/psionic-perf-guard.mjs --ratchet [--surface desktop|tui|all] [--samples 5]
 */
import { execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs"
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

export const DESKTOP_METRIC_SPECS = Object.freeze([
  {
    key: "ttftMs",
    label: "Time-To-First-Type (TTFT)",
    extract: (r) => r.ttftMs,
    absoluteCeilingMs: 200.0,
    tolerancePct: 0.25,
    jitterBufferMs: 12.0,
    description: "Cold posix_spawn -> window + Metal ready + composer focused + real keystroke rendered on GPU"
  },
  {
    key: "ttffMs",
    label: "Time-To-First-Frame (TTFF)",
    extract: (r) => r.ttffMs,
    absoluteCeilingMs: 185.0,
    tolerancePct: 0.25,
    jitterBufferMs: 12.0,
    description: "Cold posix_spawn -> first opaque interactive .minimalChat Metal frame completed on GPU"
  },
  {
    key: "engineTotalInitMs",
    label: "Engine Total Init",
    extract: (r) => r.phasesMs.engineTotalInitMs,
    absoluteCeilingMs: 10.0,
    tolerancePct: 0.35,
    jitterBufferMs: 1.5,
    description: "PureGpuDesktopEngine.init (Metal device, metallib PSOs, CoreText atlas, Coax C11)"
  },
  {
    key: "fenixSandboxInitMs",
    label: "Fenix Init (Main Thread)",
    extract: (r) => r.phasesMs.fenixSandboxInitMs,
    absoluteCeilingMs: 2.0,
    tolerancePct: 0.50,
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
    tolerancePct: 0.40,
    jitterBufferMs: 0.6,
    description: "Cached 2x TTF descriptor load + 1024x1024 R8 Metal atlas setup"
  },
  {
    key: "keystrokeToPixelP50Ms",
    label: "Keystroke-to-Pixel P50",
    extract: (r) => r.keystrokeToPixelP50Ms,
    absoluteCeilingMs: 4.0,
    tolerancePct: 0.35,
    jitterBufferMs: 0.6,
    description: "Median latency from real AirlockFieldEditor keystroke to completed 2560x1680 Metal frame"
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
    description: "95th-percentile Metal GPU completion time across 60 steady-state Retina frames"
  }
])

export const TUI_METRIC_SPECS = Object.freeze([
  {
    key: "cliVersionMedianMs",
    label: "TUI CLI --version Cold Start",
    extract: (r) => r.cliVersionMedianMs,
    absoluteCeilingMs: 150.0,
    tolerancePct: 0.30,
    jitterBufferMs: 15.0,
    description: "Cold spawn of bun apps/psionic-code/src/cli.ts --version"
  },
  {
    key: "cliHelpMedianMs",
    label: "TUI CLI --help Cold Start",
    extract: (r) => r.cliHelpMedianMs,
    absoluteCeilingMs: 150.0,
    tolerancePct: 0.30,
    jitterBufferMs: 15.0,
    description: "Cold spawn of bun apps/psionic-code/src/cli.ts --help"
  }
])

export function roundMs(v) {
  return Math.round(v * 1000) / 1000
}

export function median(values) {
  if (!Array.isArray(values) || values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

export function computeAllowedCeiling(baselineMs, spec) {
  if (typeof baselineMs !== "number" || !Number.isFinite(baselineMs)) {
    return spec.absoluteCeilingMs
  }
  const ratchetCeiling = baselineMs * (1 + spec.tolerancePct) + spec.jitterBufferMs
  return roundMs(Math.min(spec.absoluteCeilingMs, ratchetCeiling))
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

  // 1. Zero-loader & instant-typing truth invariants (0 tolerance across every sample)
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]
    const tag = `sample[${i}]`
    if (s.schema !== "desktop-perf-receipt/1") {
      failures.push(`${tag}: unexpected schema '${s.schema}'`)
    }
    if (!s.ok) {
      failures.push(`${tag}: perf-bench receipt reported ok=false`)
    }
    if (s.initialScreen !== "chat") {
      failures.push(`${tag}: default launch screen must be 'chat', got '${s.initialScreen}' (onboarding loader gate regression)`)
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
      failures.push(`${tag}: metallibLoaded=false (fell back to runtime Metal shader compilation!)`)
    }
    if (!s.loadedPsionicSans || !s.loadedPsionicMono) {
      failures.push(`${tag}: bundled Psionic Sans/Mono variable fonts failed to load`)
    }
    if (typeof s.ttftMs !== "number" || s.ttftMs <= 0) {
      failures.push(`${tag}: invalid ttftMs=${s.ttftMs}`)
    }
  }

  // 2. Compute medians across all cold spawns
  const measured = {}
  const rows = []
  for (const spec of DESKTOP_METRIC_SPECS) {
    const vals = samples.map((s) => spec.extract(s))
    const med = roundMs(median(vals))
    measured[spec.key] = med

    const baseEntry = baselineMetrics?.[spec.key]
    const baselineMs = typeof baseEntry === "number" ? baseEntry : baseEntry?.baselineMs
    const ceilingMs = computeAllowedCeiling(baselineMs, spec)
    const passed = med <= ceilingMs && med <= spec.absoluteCeilingMs

    if (!passed) {
      const deltaStr =
        typeof baselineMs === "number"
          ? ` (+${roundMs(med - baselineMs)}ms vs baseline ${baselineMs}ms)`
          : ""
      failures.push(
        `REGRESSION ${spec.key}: measured ${med}ms > guard ceiling ${ceilingMs}ms (hard SLA ${spec.absoluteCeilingMs}ms)${deltaStr}`
      )
    } else if (typeof baselineMs === "number" && baselineMs > 0 && med < baselineMs * 0.90 && baselineMs - med >= 0.25) {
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

  // 3. Aggregate phase breakdown medians
  const phaseKeys = Object.keys(samples[0].phasesMs || {})
  const phasesMedianMs = {}
  for (const k of phaseKeys) {
    phasesMedianMs[k] = roundMs(median(samples.map((s) => s.phasesMs?.[k] ?? 0)))
  }

  return {
    ok: failures.length === 0,
    measured,
    rows,
    phasesMedianMs,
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

export function evaluateTuiMetrics(measured, baselineMetrics = {}) {
  const failures = []
  const improvements = []
  const rows = []

  for (const spec of TUI_METRIC_SPECS) {
    const med = roundMs(spec.extract(measured))
    const baseEntry = baselineMetrics?.[spec.key]
    const baselineMs = typeof baseEntry === "number" ? baseEntry : baseEntry?.baselineMs
    const ceilingMs = computeAllowedCeiling(baselineMs, spec)
    const passed = med > 0 && med <= ceilingMs && med <= spec.absoluteCeilingMs
    if (!passed) {
      failures.push(
        `REGRESSION tui.${spec.key}: measured ${med}ms > guard ceiling ${ceilingMs}ms (hard SLA ${spec.absoluteCeilingMs}ms)`
      )
    } else if (typeof baselineMs === "number" && med < baselineMs * 0.90 && baselineMs - med >= 2.0) {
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

  return { ok: failures.length === 0, measured, rows, failures, improvements }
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
  if (process.platform !== "darwin") {
    return { ready: false, reason: `Desktop macOS Metal perf-bench requires darwin (current: ${process.platform})` }
  }
  let needsBuild = forceBuild || !fs.existsSync(DESKTOP_MACOS_BINARY)
  if (!needsBuild) {
    const binMtime = fs.statSync(DESKTOP_MACOS_BINARY).mtimeMs
    const srcMtime = Math.max(
      newestMtimeMs(path.join(DESKTOP_APP_DIR, "macos", "Sources")),
      newestMtimeMs(path.join(DESKTOP_APP_DIR, "macos", "Shaders")),
      newestMtimeMs(path.join(DESKTOP_APP_DIR, "build.sh"))
    )
    if (srcMtime > binMtime) {
      needsBuild = true
    }
  }
  if (needsBuild) {
    execFileSync("bash", ["./build.sh"], {
      cwd: DESKTOP_APP_DIR,
      stdio: "pipe",
      timeout: 150_000
    })
  }
  return { ready: fs.existsSync(DESKTOP_MACOS_BINARY), reason: "" }
}

function collectDesktopSamples(sampleCount) {
  // 1 warmup exec so macOS codesign / page-cache first-load after a fresh build doesn't skew cold-spawn median
  {
    const spawnNs = process.hrtime.bigint().toString()
    execFileSync(DESKTOP_MACOS_BINARY, ["--perf-bench"], {
      encoding: "utf8",
      env: { ...process.env, PSIONIC_BENCH_SPAWN_NS: spawnNs },
      timeout: 30_000
    })
  }

  const samples = []
  for (let i = 0; i < sampleCount; i++) {
    const spawnNs = process.hrtime.bigint().toString()
    const stdout = execFileSync(DESKTOP_MACOS_BINARY, ["--perf-bench"], {
      encoding: "utf8",
      env: { ...process.env, PSIONIC_BENCH_SPAWN_NS: spawnNs },
      timeout: 30_000
    })
    samples.push(JSON.parse(stdout))
  }
  return samples
}

function collectTuiColdStart(sampleCount) {
  const cliPath = path.join(REPO_ROOT, "apps", "psionic-code", "src", "cli.ts")
  const runFlag = (flag) => {
    // 1 warmup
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

  return {
    cliVersionMedianMs: runFlag("--version"),
    cliHelpMedianMs: runFlag("--help")
  }
}

export function formatPerfReport(surfaceName, evalResult) {
  const lines = []
  const status = evalResult.ok ? "PASS" : "FAIL"
  lines.push(`\n=== Psionic Code Performance Guard [${surfaceName.toUpperCase()}] : ${status} ===`)
  if (evalResult.meta) {
    const m = evalResult.meta
    const binMb = (m.binaryBytes / (1024 * 1024)).toFixed(2)
    lines.push(
      `Device: ${m.metalDeviceName} | Platform: ${m.platform} | Binary: ${binMb} MiB | metallib: ${m.metallibLoaded ? "precompiled" : "FALLBACK"} | Samples: ${m.samples} cold spawns`
    )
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
        mobile: { status: "planned-phase-3", metrics: {} }
      }
    }
  }
  return JSON.parse(fs.readFileSync(baselinePath, "utf8"))
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  const baseline = loadBaseline(opts.baselinePath)
  const report = {
    schema: "psionic-perf-guard-report/1",
    mode: opts.mode,
    surface: opts.surface,
    ok: true,
    results: {}
  }

  const runDesktop = opts.surface === "desktop" || opts.surface === "all"
  const runTui = opts.surface === "tui" || opts.surface === "all"

  if (runDesktop) {
    const prep = ensureDesktopBinaryReady(opts.build)
    if (!prep.ready) {
      if (process.platform !== "darwin") {
        console.log(`psionic-perf-guard: skipping macOS Metal desktop bench (${prep.reason})`)
      } else {
        console.error(`psionic-perf-guard: ERROR: ${prep.reason}`)
        process.exit(1)
      }
    } else {
      const samples = collectDesktopSamples(opts.samples)
      const evalRes = evaluateDesktopSamples(samples, baseline.surfaces?.desktop?.metrics ?? {})
      report.results.desktop = evalRes
      if (!evalRes.ok) report.ok = false
      if (!opts.json) {
        console.log(formatPerfReport("desktop", evalRes))
      }
      if (opts.mode === "ratchet") {
        if (!evalRes.ok) {
          console.error("\nRefusing to ratchet baseline because perf guard check failed.")
          process.exit(1)
        }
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
        baseline.updatedAt = new Date().toISOString()
        fs.mkdirSync(path.dirname(opts.baselinePath), { recursive: true })
        fs.writeFileSync(opts.baselinePath, `${JSON.stringify(baseline, null, 2)}\n`, "utf8")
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

  if (runTui) {
    const tuiMeasured = collectTuiColdStart(opts.samples)
    const evalRes = evaluateTuiMetrics(tuiMeasured, baseline.surfaces?.tui?.metrics ?? {})
    report.results.tui = evalRes
    if (!evalRes.ok) report.ok = false
    if (!opts.json) {
      console.log(formatPerfReport("tui", evalRes))
    }
    if (opts.mode === "ratchet" && evalRes.ok) {
      const { metrics, tightened } = computeRatchetUpdate(
        baseline.surfaces?.tui?.metrics ?? {},
        evalRes.measured,
        TUI_METRIC_SPECS
      )
      baseline.surfaces = baseline.surfaces ?? {}
      baseline.surfaces.tui = {
        ...(baseline.surfaces.tui ?? {}),
        runtime: "bun",
        metrics
      }
      baseline.updatedAt = new Date().toISOString()
      fs.mkdirSync(path.dirname(opts.baselinePath), { recursive: true })
      fs.writeFileSync(opts.baselinePath, `${JSON.stringify(baseline, null, 2)}\n`, "utf8")
      if (!opts.json) {
        console.log(
          tightened.length > 0
            ? `\nRatcheted TUI baseline downward (${tightened.length} metrics tightened) -> ${opts.baselinePath}`
            : `\nTUI baseline unchanged.`
        )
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
