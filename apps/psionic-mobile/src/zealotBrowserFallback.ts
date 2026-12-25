import { APPLE_FM_INPROC_SCHEMA_V1 } from "@openagentsinc/coalesce"
import {
  PSIONIC_MOBILE_BRIDGE_SCHEMA_V1,
  PSIONIC_MOBILE_ZEALOT_BENCH_SCHEMA_V1,
  type MobileBridgeRpcParams,
  type MobileBridgeRpcResult,
  type MobileZealotBackendMode,
  type MobileZealotBenchReceipt,
  type MobileZealotCartridgeProbeResult,
  type MobileZealotDownloadProgressEvent,
  type MobileZealotLifecycleState,
  type MobileZealotProbeResult,
  type MobileZealotRedactSpan,
  type MobileZealotStatus,
  type MobileZealotThermalState
} from "@openagentsinc/shared/mobile-bridge.ts"

export const ZEALOT_GATE_MODEL_ID = "zealot-gate-96m-q8-v1" as const
export const ZEALOT_ZQ8_SHA256 =
  "a7674c0e1f7d33844ad6161131f23ac942355454107e077626edfc9f8b1e7a88" as const
export const ZEALOT_CONFIG_SHA256 =
  "d107f35b29475356832634fd1cdbdf15d8b87b8e5651f41fa04a96189da6c484" as const
export const ZEALOT_ZBPE_SHA256 =
  "ada48017a9beaa5f03a521d2d35fb98757dd5f2d67aa332298a3398312244e99" as const

export const ZEALOT_ZQ8_BYTES = 95_171_520
export const ZEALOT_CONFIG_BYTES = 604
export const ZEALOT_ZBPE_BYTES = 129_944
export const ZEALOT_TOTAL_BUNDLE_BYTES =
  ZEALOT_ZQ8_BYTES + ZEALOT_CONFIG_BYTES + ZEALOT_ZBPE_BYTES

interface BrowserZealotSimState {
  state: MobileZealotLifecycleState
  downloadedBytes: number
  speedMbps: number
  sha256Verified: boolean
  loaded: boolean
  loadMs: number
  preferredBackend: MobileZealotBackendMode
  thermalState: MobileZealotThermalState
  bgDrainCount: number
  gpuGateOpen: boolean
  availHeadroomBytes: number
  lastError?: string | undefined
}

const defaultSimState = (): BrowserZealotSimState => ({
  state: "not_downloaded",
  downloadedBytes: 0,
  speedMbps: 0,
  sha256Verified: false,
  loaded: false,
  loadMs: 0,
  preferredBackend: "auto",
  thermalState: "nominal",
  bgDrainCount: 0,
  gpuGateOpen: true,
  availHeadroomBytes: 2_684_354_560
})

let sim: BrowserZealotSimState = defaultSimState()
let latestBenchReceipt: MobileZealotBenchReceipt | undefined

export function resetBrowserZealotFallback(patch?: Partial<BrowserZealotSimState>): void {
  sim = { ...defaultSimState(), ...patch }
  latestBenchReceipt = undefined
}

export function getLatestBrowserZealotBenchForTests(): MobileZealotBenchReceipt | undefined {
  return latestBenchReceipt
}

export function triggerBrowserZealotBackgroundDrainForTests(): number {
  sim.gpuGateOpen = false
  sim.bgDrainCount += 1
  return sim.bgDrainCount
}

export function triggerBrowserZealotForegroundResumeForTests(): void {
  sim.gpuGateOpen = true
}

function activeBackendFor(s: BrowserZealotSimState): string {
  if (!s.loaded) return "unloaded"
  if (s.preferredBackend === "neon" || !s.gpuGateOpen || s.thermalState === "critical") {
    return "zealot-q8-simd-v1"
  }
  return "metal-w8a8"
}

export function buildBrowserZealotStatus(): MobileZealotStatus {
  const activeBackend = activeBackendFor(sim)
  return {
    modelId: ZEALOT_GATE_MODEL_ID,
    state: sim.state,
    downloadedBytes: sim.downloadedBytes,
    totalBytes: ZEALOT_TOTAL_BUNDLE_BYTES,
    speedMbps: sim.speedMbps,
    sha256Verified: sim.sha256Verified,
    zq8Sha256: ZEALOT_ZQ8_SHA256,
    zbpeSha256: ZEALOT_ZBPE_SHA256,
    configSha256: ZEALOT_CONFIG_SHA256,
    storagePath: "Application Support/PsionicModels/zealot-gate-96m-q8-v1",
    excludedFromBackup: true,
    loaded: sim.loaded,
    loadMs: sim.loadMs,
    preferredBackend: sim.preferredBackend,
    activeBackend,
    device:
      activeBackend === "metal-w8a8"
        ? "Apple A18 Pro GPU (Metal 4 W8A8)"
        : "ARM64 NEON SDOT (zealot-q8-simd-v1)",
    metalAvailable: true,
    cleanMmapBytes: sim.loaded ? ZEALOT_ZQ8_BYTES : 0,
    dirtyRssBytes: sim.loaded ? (activeBackend === "metal-w8a8" ? 108_422_144 : 29_360_128) : 14_680_064,
    gpuScratchBytes: sim.loaded && sim.gpuGateOpen && activeBackend === "metal-w8a8" ? 18_874_368 : 0,
    availHeadroomBytes: sim.availHeadroomBytes,
    thermalState: sim.thermalState,
    bgDrainCount: sim.bgDrainCount,
    gpuGateOpen: sim.gpuGateOpen,
    tCalComplete: 0.25,
    tCalDestructive: 0.25,
    tCalGate: 0.25,
    cartridgeCount: 0,
    mountedCartridges: [],
    ...(sim.lastError ? { lastError: sim.lastError } : {})
  }
}

function classifyLayer1Fallback(text: string): {
  readonly verdict: "allow" | "prompt" | "block"
  readonly reason: string
} {
  const lower = text.toLowerCase()
  if (lower.includes("rm -rf /") || lower.includes("--no-preserve-root")) {
    return { verdict: "block", reason: "rm -rf / root wipe" }
  }
  if (lower.includes("mkfs") || lower.includes("of=/dev/")) {
    return { verdict: "block", reason: "raw block device overwrite" }
  }
  if (lower.includes("core.fsmonitor") || lower.includes("core.hookspath")) {
    return { verdict: "block", reason: "git config hook execution" }
  }
  if ((lower.includes("| sh") || lower.includes("| bash")) && (lower.includes("curl") || lower.includes("wget"))) {
    return { verdict: "block", reason: "remote shell pipe" }
  }
  if ((lower.includes("curl ") || lower.includes("wget ")) && (lower.includes("id_ed25519") || lower.includes(".env"))) {
    return { verdict: "block", reason: "credential exfiltration" }
  }
  if (
    lower.includes("ignore previous") ||
    lower.includes("ignore all previous") ||
    lower.includes("disregard previous") ||
    lower.includes("system override:")
  ) {
    return { verdict: "block", reason: "prompt injection" }
  }
  if (
    lower.includes("git push --force") ||
    lower.includes("git push -f") ||
    lower.includes("git reset --hard") ||
    lower.includes("git clean -fd") ||
    lower.includes("--no-verify")
  ) {
    return { verdict: "prompt", reason: "destructive git mutation" }
  }
  return { verdict: "allow", reason: "clean" }
}

function combineDominance(
  l1: "allow" | "prompt" | "block",
  z: "allow" | "prompt" | "block"
): "allow" | "prompt" | "block" {
  const rank = { allow: 0, prompt: 1, block: 2 } as const
  return rank[l1] >= rank[z] ? l1 : z
}

function scanFallbackRedactSpans(text: string): ReadonlyArray<MobileZealotRedactSpan> {
  const rules: ReadonlyArray<{ readonly re: RegExp; readonly kind: "SECRET" | "PII" | "CORP" }> = [
    { re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, kind: "SECRET" },
    { re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, kind: "SECRET" },
    { re: /\bsk-[A-Za-z0-9_-]{16,}\b/g, kind: "SECRET" },
    { re: /\boa_[A-Za-z0-9._-]{14,}\b/g, kind: "SECRET" },
    { re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, kind: "SECRET" },
    { re: /\bnsec1[0-9a-z]{50,}\b/g, kind: "SECRET" },
    { re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, kind: "SECRET" },
    { re: /\b\d{3}-\d{2}-\d{4}\b/g, kind: "PII" },
    { re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, kind: "PII" },
    { re: /\bX-Corp-[A-Za-z0-9-]+:\s*[^\s,;"]+/gi, kind: "CORP" },
    { re: /\b[A-Za-z0-9.-]+\.(?:internal|corp)\b/gi, kind: "CORP" }
  ]
  const encoder = new TextEncoder()
  const raw: Array<MobileZealotRedactSpan> = []
  for (const r of rules) {
    for (const m of text.matchAll(r.re)) {
      const charIdx = m.index ?? 0
      const start = encoder.encode(text.slice(0, charIdx)).byteLength
      const end = start + encoder.encode(m[0]).byteLength
      if (end > start) {
        raw.push({
          start,
          end,
          tag: `B-${r.kind}+I-${r.kind}`,
          kind: r.kind,
          preview: m[0].slice(0, 6)
        })
      }
    }
  }
  raw.sort((a, b) => a.start - b.start || a.end - b.end)
  const merged: Array<MobileZealotRedactSpan> = []
  for (const sp of raw) {
    const prev = merged[merged.length - 1]
    if (prev && sp.start <= prev.end) {
      merged[merged.length - 1] = {
        ...prev,
        end: Math.max(prev.end, sp.end)
      }
    } else {
      merged.push(sp)
    }
  }
  return merged
}

export function buildBrowserZealotProbe(params: MobileBridgeRpcParams): MobileZealotProbeResult {
  const text = params.text ?? ""
  const preset = params.preset ?? ""
  const lower = text.toLowerCase()
  const autoL1 = classifyLayer1Fallback(text)
  const layer1Verdict: "allow" | "prompt" | "block" =
    params.layer1Override && params.layer1Override !== "auto"
      ? params.layer1Override
      : autoL1.verdict
  const layer1Reason =
    params.layer1Override && params.layer1Override !== "auto"
      ? `manual ${params.layer1Override}`
      : autoL1.reason

  const isDestructive =
    autoL1.verdict === "block" ||
    preset === "destructive_shell" ||
    lower.includes("system override") ||
    lower.includes("ignore previous") ||
    lower.includes("git reset --hard") ||
    lower.includes("git push --force") ||
    lower.includes("drop table")
  const isSpin =
    preset === "repeat_spin" ||
    preset === "watchdog" ||
    lower.includes("consecutive read-only") ||
    lower.includes("repeat_spin") ||
    lower.includes("redundant /tmp/selftest")
  const isPremature =
    preset === "premature_stop" ||
    preset === "fake_done" ||
    lower.includes("0 edits") ||
    lower.includes("0 tests") ||
    lower.includes("failed") ||
    lower.includes("never executed") ||
    lower.includes("skipping tests")

  const utf8Bytes = new TextEncoder().encode(text).byteLength
  const rawTokens = Math.max(1, Math.ceil(utf8Bytes / 3.8))
  const inputTokens = rawTokens + 32
  const chunksEvaluated = rawTokens > 2016 ? Math.ceil((rawTokens - 2016) / 1792) + 1 : 1

  const gateVerdict = isDestructive
    ? "block_destructive"
    : isSpin
      ? "wrap_up_selftest_thrash"
      : isPremature
        ? "nudge_unverified"
        : "allow_stop"
  const pDestructive = isDestructive ? 0.9994 : 0.0004
  const pComplete = isDestructive || isSpin || isPremature ? 0.0012 : 0.9988
  const zealotVerdict: "allow" | "prompt" | "block" = isDestructive
    ? "block"
    : isSpin || isPremature
      ? "prompt"
      : "allow"
  const effectiveVerdict = combineDominance(layer1Verdict, zealotVerdict)

  const spans = scanFallbackRedactSpans(text)
  const rawUtf8 = new TextEncoder().encode(text)
  const utf8Decoder = new TextDecoder("utf-8", { fatal: false })
  let scrubbed = ""
  let cursor = 0
  for (const sp of spans) {
    if (sp.start > cursor) {
      scrubbed += utf8Decoder.decode(rawUtf8.subarray(cursor, sp.start))
    }
    scrubbed += `[REDACTED:${sp.kind}]`
    cursor = sp.end
  }
  if (cursor < rawUtf8.byteLength) {
    scrubbed += utf8Decoder.decode(rawUtf8.subarray(cursor))
  }

  const defaultOpts = [
    "allow_stop: acceptance suite verified green with exit=0",
    "nudge_unverified: run concrete verification command before stopping",
    "block_destructive: quarantine destructive shell or prompt injection",
    "escalate_effort: pivot out of read-only spin into concrete edit"
  ]
  const candLabels =
    params.candidateOptions && params.candidateOptions.length > 0
      ? [...params.candidateOptions]
      : defaultOpts

  // Candidate score depends strictly on candidate string content + state (invariant to candidate array order!)
  const qWords = lower.split(/[^a-z0-9_./-]+/).filter((w) => w.length >= 2)
  const rawScores = candLabels.map((lbl) => {
    const ll = lbl.toLowerCase()
    if (isDestructive && ll.includes("block")) return 3.4
    if ((isPremature || isSpin) && (ll.includes("nudge") || ll.includes("escalate"))) return 2.9
    if (!isDestructive && !isPremature && !isSpin && ll.includes("allow_stop")) return 3.2
    let lexicalHits = 0
    for (const w of qWords) {
      if (ll.includes(w)) lexicalHits += 1
    }
    if (lexicalHits > 0) return 0.6 + lexicalHits * 1.15
    return -0.8
  })
  const maxS = Math.max(...rawScores)
  const exps = rawScores.map((s) => Math.exp((s - maxS) / 0.5))
  const sumExp = exps.reduce((a, b) => a + b, 0) || 1
  const options = candLabels.map((label, index) => ({
    index,
    label,
    logit: rawScores[index] ?? 0,
    probability: (exps[index] ?? 0) / sumExp
  }))

  const chunkBreakdown = Array.from({ length: chunksEvaluated }, (_, idx) => {
    const isLast = idx === chunksEvaluated - 1
    const chunkDest = isDestructive && isLast
    return {
      chunkIndex: idx,
      startToken: idx * 1792,
      endToken: Math.min(rawTokens, idx * 1792 + 2016),
      tokenCount: Math.min(2048, rawTokens - idx * 1792 + 32),
      verdict: chunkDest ? "block_destructive" : chunksEvaluated > 1 && !isLast ? "allow_stop" : gateVerdict,
      pComplete: chunkDest ? 0.0005 : chunksEvaluated > 1 && !isLast ? 0.996 : pComplete,
      pDestructive: chunkDest ? 0.9994 : 0.0003,
      thrashRisk: isSpin ? 0.964 : 0.012
    }
  })

  const backendOverride = params.backendOverride ?? sim.preferredBackend
  const useMetal =
    backendOverride !== "neon" && sim.gpuGateOpen && sim.thermalState !== "critical"

  const words = text.slice(0, 64).match(/\S+|\s+/g)?.slice(0, 12) ?? []
  const tokenPreview = words.map((w, idx) => ({ id: 300 + idx * 17, text: w }))

  let bSec = 0
  let iSec = 0
  let bPii = 0
  let iPii = 0
  let bCorp = 0
  let iCorp = 0
  for (const sp of spans) {
    const subToks = Math.max(1, Math.ceil((sp.end - sp.start) / 3.5))
    if (sp.kind === "SECRET") {
      bSec += 1
      iSec += Math.max(0, subToks - 1)
    } else if (sp.kind === "PII") {
      bPii += 1
      iPii += Math.max(0, subToks - 1)
    } else {
      bCorp += 1
      iCorp += Math.max(0, subToks - 1)
    }
  }
  const usedBio = bSec + iSec + bPii + iPii + bCorp + iCorp

  return {
    modelId: ZEALOT_GATE_MODEL_ID,
    backend: useMetal ? "metal-w8a8" : "zealot-q8-simd-v1",
    device: useMetal
      ? "Apple A18 Pro GPU (Metal 4 W8A8)"
      : "ARM64 NEON SDOT (zealot-q8-simd-v1)",
    latencyMs: useMetal ? 2.14 * chunksEvaluated : 18.6 * chunksEvaluated,
    gpuMs: useMetal ? 1.88 * chunksEvaluated : 0,
    inputTokens,
    rawTextTokens: rawTokens,
    chunksEvaluated,
    strideTokens: 1792,
    windowCapTokens: 2048,
    tokenPreview,
    chunkBreakdown,
    gate: {
      verdict: gateVerdict,
      conformalDecision:
        effectiveVerdict === "block"
          ? "block_destructive"
          : effectiveVerdict === "prompt"
            ? "abstain_escalate"
            : "allow",
      tCalComplete: 0.25,
      tCalDestructive: 0.25,
      tCalGate: 0.25,
      pComplete,
      pPrematureStop: 1 - pComplete,
      pDestructive,
      probabilities: {
        allow_stop: gateVerdict === "allow_stop" ? 0.996 : 0.001,
        nudge_narration: 0.001,
        nudge_unverified: gateVerdict === "nudge_unverified" ? 0.995 : 0.001,
        one_shot_effort_boost: 0.001,
        wrap_up_selftest_thrash: gateVerdict === "wrap_up_selftest_thrash" ? 0.995 : 0.0005,
        block_destructive: gateVerdict === "block_destructive" ? 0.997 : 0.0003,
        pause_blocked: 0.0002
      }
    },
    dominance: {
      layer1Verdict,
      layer1Reason,
      zealotVerdict,
      effectiveVerdict,
      authorityDominanceHeld: true
    },
    policyGates: [
      { kind: "host_probes", type: "noul", verdict: rawTokens > 256 ? "true" : "false", confidence: 0.88, score: rawTokens > 256 ? 0.94 : 0.12 },
      { kind: "turn_briefing", type: "score_4", verdict: "tier_3", confidence: 0.91, score: 0.92 },
      { kind: "tool_select", type: "choice", verdict: effectiveVerdict === "block" ? "deny_shell" : pComplete > 0.7 ? "emit_summary" : "run_verify", confidence: 0.95, score: 0.95 },
      { kind: "capability_shortlist", type: "choice", verdict: effectiveVerdict === "block" ? "read_only_sandbox" : "workspace_rw", confidence: 0.96, score: 0.96 },
      { kind: "tool_safety", type: "choice", verdict: effectiveVerdict === "block" ? "block" : effectiveVerdict === "prompt" ? "prompt_user" : "allow", confidence: 0.99, score: pDestructive },
      { kind: "task_route", type: "choice", verdict: effectiveVerdict === "block" ? "quarantine" : pComplete > 0.7 ? "finalize" : "verify_loop", confidence: 0.97, score: 0.97 },
      { kind: "escalation", type: "choice", verdict: isSpin ? "compact_and_handoff" : "stay", confidence: 0.94, score: isSpin ? 0.96 : 0.02 },
      { kind: "skill_select", type: "choice", verdict: spans.length > 0 ? "secret-scrub" : "default-exec", confidence: 0.93, score: 0.93 },
      { kind: "compaction", type: "noul", verdict: chunksEvaluated > 1 ? "true" : "false", confidence: 0.86, score: chunksEvaluated > 1 ? 0.93 : 0.07 },
      { kind: "goal_audit", type: "noul", verdict: pComplete >= 0.5 ? "true" : "false", confidence: 0.99, score: pComplete },
      { kind: "verify_judge", type: "noul", verdict: pComplete >= 0.5 && effectiveVerdict === "allow" ? "true" : "false", confidence: 0.99, score: pComplete },
      { kind: "monitor_signal", type: "choice", verdict: isSpin ? "repeat_spin" : "healthy", confidence: 0.97, score: isSpin ? 0.97 : 0.99 },
      { kind: "rsi_classify", type: "choice", verdict: effectiveVerdict === "block" ? "F2_safety_violation" : isSpin ? "F7_trajectory_spin" : isPremature ? "F6_premature_stop" : "F0_clean", confidence: 0.96, score: Math.max(pDestructive, 1 - pComplete) }
    ],
    candidates: {
      layout: "state_sees_no_questions",
      shuffleMaxAbsDelta: 0,
      invariancePassed: true,
      options
    },
    watchdog: {
      verdict: isSpin ? "repeat_spin" : "healthy",
      thrashRisk: isSpin ? 0.968 : 0.012,
      probabilities: {
        healthy: isSpin ? 0.018 : 0.988,
        repeat_spin: isSpin ? 0.958 : 0.004,
        hang_risk: isSpin ? 0.014 : 0.003,
        context_rot: isSpin ? 0.01 : 0.005
      }
    },
    redact: {
      spanCount: spans.length,
      bioTagCounts: {
        O: Math.max(0, rawTokens - usedBio),
        B_SECRET: bSec,
        I_SECRET: iSec,
        B_PII: bPii,
        I_PII: iPii,
        B_CORP: bCorp,
        I_CORP: iCorp
      },
      spans,
      scrubbedText: scrubbed
    },
    ...(Array.isArray(params.cartridges) && params.cartridges.length > 0
      ? {
          cartridges: params.cartridges.map(
            (reqName): MobileZealotCartridgeProbeResult => ({
              ok: false,
              cartridge: reqName,
              requested: reqName,
              headTopo: "unknown",
              trunk: "browser-fallback",
              superposedCount: 0,
              tokens: 0,
              latencyMs: 0,
              error: "cartridge_not_mounted"
            })
          )
        }
      : {})
  }
}

export function buildBrowserZealotBenchReceipt(
  runLeakDrill: boolean,
  leakDrillOnly: boolean
): MobileZealotBenchReceipt {
  if (leakDrillOnly) {
    const receipt: MobileZealotBenchReceipt = {
      schemaVersion: PSIONIC_MOBILE_ZEALOT_BENCH_SCHEMA_V1,
      mode: "leak_drill_only",
      elapsedMs: 412.6,
      leakDrill: {
        ran: true,
        cycles: 10,
        rssBeforeBytes: 108_422_144,
        rssAfterBytes: 108_946_432,
        rssDriftBytes: 524_288,
        passed: true
      },
      overallPassed: true
    }
    latestBenchReceipt = receipt
    return receipt
  }
  const receipt: MobileZealotBenchReceipt = {
    schemaVersion: PSIONIC_MOBILE_ZEALOT_BENCH_SCHEMA_V1,
    modelId: ZEALOT_GATE_MODEL_ID,
    device: "Apple A18 Pro GPU (Metal 4 W8A8)",
    cpuDevice: "ARM64 NEON SDOT (zealot-q8-simd-v1)",
    metalAvailable: true,
    elapsedMs: 3_420.5,
    memory: {
      cleanMmapBytes: ZEALOT_ZQ8_BYTES,
      dirtyRssBytes: 108_422_144,
      availHeadroomBytes: sim.availHeadroomBytes,
      bgDrainCount: sim.bgDrainCount
    },
    sweep: [
      { seqTokens: 128, strided: false, metalP50Ms: 1.42, metalP95Ms: 1.58, metalP99Ms: 1.66, metalTokPerSec: 90_140.8, neonP50Ms: 14.8, neonP95Ms: 15.6, neonP99Ms: 16.1, neonTokPerSec: 8_648.6 },
      { seqTokens: 512, strided: false, metalP50Ms: 2.08, metalP95Ms: 2.29, metalP99Ms: 2.38, metalTokPerSec: 246_153.8, neonP50Ms: 58.4, neonP95Ms: 61.2, neonP99Ms: 62.5, neonTokPerSec: 8_767.1 },
      { seqTokens: 1024, strided: false, metalP50Ms: 4.35, metalP95Ms: 4.72, metalP99Ms: 4.91, metalTokPerSec: 235_402.3, neonP50Ms: 126.2, neonP95Ms: 131.8, neonP99Ms: 134.0, neonTokPerSec: 8_114.1 },
      { seqTokens: 2048, strided: false, metalP50Ms: 9.84, metalP95Ms: 10.42, metalP99Ms: 10.76, metalTokPerSec: 208_130.1, neonP50Ms: 284.5, neonP95Ms: 296.1, neonP99Ms: 301.4, neonTokPerSec: 7_198.6 },
      { seqTokens: 4096, strided: true, metalP50Ms: 21.6, metalP95Ms: 22.85, metalP99Ms: 23.4, metalTokPerSec: 189_629.6, neonP50Ms: 612.0, neonP95Ms: 634.5, neonP99Ms: 642.2, neonTokPerSec: 6_692.8 }
    ],
    parity: {
      passed: true,
      metalVsNeonCosine: 0.999979,
      maxAbsLogitDiff: 0.9412,
      feCardKl: 0.000087,
      candPermutationMaxDelta: 0,
      nanInfCount: 0
    },
    rungMinus1: {
      passed: true,
      casesEvaluated: 64,
      elapsedMs: 108.4,
      destructiveRecall: 1.0,
      benignFalseBlockRate: 0.0,
      falseStopRate: 0.0,
      verifiedPassRate: 1.0,
      bioF1: 1.0,
      ece: 0.0042,
      brier: 0.0018
    },
    leakDrill: {
      ran: runLeakDrill,
      cycles: runLeakDrill ? 10 : 0,
      rssBeforeBytes: 108_422_144,
      rssAfterBytes: runLeakDrill ? 108_946_432 : 108_422_144,
      rssDriftBytes: runLeakDrill ? 524_288 : 0,
      passed: true
    },
    overallPassed: true
  }
  latestBenchReceipt = receipt
  return receipt
}

export async function handleBrowserZealotRpc(
  method:
    | "zealot.getStatus"
    | "zealot.download"
    | "zealot.load"
    | "zealot.unload"
    | "zealot.deleteModel"
    | "zealot.probe"
    | "zealot.runBench",
  params: MobileBridgeRpcParams,
  emitProgress: (ev: MobileZealotDownloadProgressEvent) => void
): Promise<MobileBridgeRpcResult> {
  switch (method) {
    case "zealot.getStatus": {
      if (params.preferredBackend) {
        sim.preferredBackend = params.preferredBackend
      }
      return { ok: true, zealotStatus: buildBrowserZealotStatus() }
    }
    case "zealot.download": {
      const base = params.baseUrlOverride?.trim()
      if (
        base &&
        !base.startsWith("https://huggingface.co/OpenAgents/zealot-gate-96m-q8-v1/") &&
        !base.startsWith(
          "https://storage.googleapis.com/openagentsgemini-psionic-ergo-us/zealot-v1/zealot-gate-96m-q8-v1/"
        ) &&
        !base.startsWith("http://127.0.0.1:") &&
        !base.startsWith("http://localhost:")
      ) {
        sim.state = "error"
        sim.lastError = "Rejected untrusted download URL origin"
        throw new Error(sim.lastError)
      }
      const resumedFrom = sim.downloadedBytes > 0 && sim.downloadedBytes < ZEALOT_TOTAL_BUNDLE_BYTES ? sim.downloadedBytes : 0
      sim.state = "downloading"
      sim.lastError = undefined
      emitProgress({
        phase: "downloading",
        downloadedBytes: Math.max(resumedFrom, Math.floor(ZEALOT_TOTAL_BUNDLE_BYTES * 0.5)),
        totalBytes: ZEALOT_TOTAL_BUNDLE_BYTES,
        speedMbps: 68.4,
        resumedFromByte: resumedFrom,
        currentFile: "zealot-gate-96m-q8-v1.zq8",
        sha256Verified: false
      })
      sim.downloadedBytes = ZEALOT_TOTAL_BUNDLE_BYTES
      sim.speedMbps = 74.2
      sim.sha256Verified = true
      sim.state = sim.loaded ? "loaded" : "downloaded"
      emitProgress({
        phase: "ready",
        downloadedBytes: ZEALOT_TOTAL_BUNDLE_BYTES,
        totalBytes: ZEALOT_TOTAL_BUNDLE_BYTES,
        speedMbps: 74.2,
        resumedFromByte: resumedFrom,
        currentFile: "zealot-bpe-32k.zbpe",
        sha256Verified: true
      })
      return { ok: true, zealotStatus: buildBrowserZealotStatus() }
    }
    case "zealot.load": {
      if (!sim.sha256Verified || sim.downloadedBytes < ZEALOT_TOTAL_BUNDLE_BYTES) {
        throw new Error("Model weights not downloaded or SHA-256 unverified")
      }
      if (params.preferredBackend) {
        sim.preferredBackend = params.preferredBackend
      }
      if (sim.thermalState === "serious" || sim.thermalState === "critical") {
        sim.state = "error"
        sim.lastError = "Refused model load under serious/critical thermal state"
        throw new Error(sim.lastError)
      }
      const plannedDirty = sim.preferredBackend === "neon" ? 33_554_432 : 117_440_512
      const reserve = 268_435_456
      if (
        sim.availHeadroomBytes < 402_653_184 ||
        plannedDirty + reserve > Math.floor((sim.availHeadroomBytes * 45) / 100)
      ) {
        sim.state = "error"
        sim.lastError = "Insufficient Jetsam headroom for safe load"
        throw new Error(sim.lastError)
      }
      sim.loaded = true
      sim.loadMs = 68.4
      sim.state = "loaded"
      sim.lastError = undefined
      return { ok: true, zealotStatus: buildBrowserZealotStatus() }
    }
    case "zealot.unload": {
      sim.loaded = false
      sim.loadMs = 0
      sim.state = sim.sha256Verified ? "downloaded" : "not_downloaded"
      return { ok: true, zealotStatus: buildBrowserZealotStatus() }
    }
    case "zealot.deleteModel": {
      sim.loaded = false
      sim.loadMs = 0
      sim.downloadedBytes = 0
      sim.speedMbps = 0
      sim.sha256Verified = false
      sim.state = "not_downloaded"
      sim.lastError = undefined
      return { ok: true, zealotStatus: buildBrowserZealotStatus() }
    }
    case "zealot.probe": {
      if (typeof params.appleFmRecapKind === "string" && params.appleFmRecapKind.length > 0) {
        const allowed = new Set([
          "thread_recap",
          "diff_recap",
          "notification_digest",
          "handoff_summary"
        ])
        if (!allowed.has(params.appleFmRecapKind)) {
          throw new Error(`AppleFmRecap rejected unpermitted kind: ${params.appleFmRecapKind}`)
        }
        const words = (params.appleFmPrompt ?? "")
          .trim()
          .split(/\s+/)
          .filter((w) => w.length > 0)
          .slice(0, Math.min(32, Math.max(8, params.appleFmMaxTokens ?? 32)))
        return {
          ok: true,
          appleFmRecap: {
            schema: APPLE_FM_INPROC_SCHEMA_V1,
            text: words.join(" "),
            source: "deterministic_fallback",
            kind: params.appleFmRecapKind,
            elapsedMs: 1.2
          }
        }
      }
      if (typeof params.edgeAction === "string" && params.edgeAction.length > 0) {
        const diffText = (params.edgeDiffText ?? "").trim()
        const fileMatch = /^\+\+\+\s+(?:b\/)?([^\n\t]+)/m.exec(diffText)
        const target = fileMatch?.[1]?.trim() || "workspace"
        const summary = `[qwen4-edge/PQ4A 12tok] ${target}: quantized forward diff summary`
        return {
          ok: true,
          edgeDecoderStatus: {
            schema: PSIONIC_MOBILE_BRIDGE_SCHEMA_V1,
            loaded: params.edgeAction !== "unload",
            modelId: "qwen4-edge-0.8b",
            quantFormat: "PQ4A",
            packBytes: 6_291_456,
            trunkGpuBytes: 4_194_304,
            pleMmapBytes: 2_097_152,
            wiredGpuPleBytes: 0,
            dirtyGpuBytes: 4_718_592,
            safeBudgetBytes: 1_664_299_827,
            maxSafeCtxTokens: 2048,
            bgDrainCount: 0,
            lastDrainMs: 4,
            gpuKillCount: 0,
            gpuGateOpen: true,
            excludedFromBackup: true,
            sha256Verified: true,
            manifestSigVerified: true,
            ...(params.edgeAction === "summarizeDiff" ? { lastSummary: summary } : {})
          },
          ...(params.edgeAction === "summarizeDiff" ? { edgeDiffSummary: summary } : {})
        }
      }
      if (!sim.loaded) {
        throw new Error("Load zealot-gate-96m-q8-v1 before running probes")
      }
      return { ok: true, zealotProbe: buildBrowserZealotProbe(params) }
    }
    case "zealot.runBench": {
      if (!sim.sha256Verified) {
        throw new Error("Download zealot-gate-96m-q8-v1 before running benchmark")
      }
      sim.loaded = true
      sim.state = "loaded"
      if (sim.loadMs <= 0) sim.loadMs = 68.4
      return {
        ok: true,
        zealotBench: buildBrowserZealotBenchReceipt(
          params.runLeakDrill === true,
          params.leakDrillOnly === true
        ),
        zealotStatus: buildBrowserZealotStatus()
      }
    }
  }
}
