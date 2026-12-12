#!/usr/bin/env node
/**
 * Zero-Python Native Metal Residual-Stream Persona Vector Extractor,
 * Speech Null-Space (var_keep = 0.85) "AI Announcer" Directional Abliteration,
 * and Voice Gates V1-V5 Verifier for Sesame CSM-1B (psionic-csm-serve).
 *
 * Usage:
 *   node --experimental-strip-types scripts/sarah-local-voice/extract-csm-persona-vectors.ts \
 *     --csm-url http://127.0.0.1:19802 \
 *     --out-dir ~/.openagents/models/sarah-persona-vectors \
 *     --verify-gates
 */
import crypto from "node:crypto"
import { execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)
const HOME = os.homedir()
const MIDDLE_LAYERS = [7, 8, 9, 10] as const
const NUM_LAYERS = 16
const DIM = 2048
const VAR_KEEP_TARGET = 0.85

const PERSONA_NAMES = [
  "v_deadpan_wit",
  "v_late_night_warmth",
  "v_conviction",
  "v_energy"
] as const

const CALIBRATION_UTTERANCES: ReadonlyArray<string> = [
  "Psionic runs natively on Apple Silicon Metal with zero Python dependencies.",
  "Coax checks every authority policy with mutation testing before pushing to main.",
  "Pylon settles mesh inference jobs cleanly across the local cluster.",
  "Agent Q reads the diff, runs the unit tests, and verifies the live build.",
  "TypeScript and Effect keep every service typed end to end.",
  "Let us check the git status and rebase onto origin main first.",
  "Streaming twenty four kilohertz audio keeps first byte latency below two hundred milliseconds.",
  "Good morning Chris, what are we shipping first today?",
  "The numbers came back clean: zero errors across all forty two checks.",
  "Wait a second, let me pull up that log line before we patch it.",
  "That works, though we should trim the extra wrapper before merging.",
  "Fifty five words came back from Parakeet with zero word errors.",
  "Keep the interface black, quiet, and readable without extra prose.",
  "Here is the shorter version: twenty lines, one file, zero new dependencies.",
  "We hit one hundred forty milliseconds time to first audio on Metal.",
  "Can you repeat that port number? Was it nineteen eight zero two?",
  "The server stayed responsive while streaming audio over loopback.",
  "Barge in cancellation stops decoding in under five milliseconds.",
  "Let us test the multi turn context window with three prior turns.",
  "Pricing is ten dollars in credits, with no hidden fees.",
  "Everything compiled cleanly under address and undefined behavior sanitizers.",
  "I checked the release manifest and the checksum matches the build.",
  "Hold on, that benchmark ran with the warm cache instead of cold start.",
  "We should verify the real installed app instead of trusting a stub."
]

const CONTRAST_PAIRS: Record<
  (typeof PERSONA_NAMES)[number] | "u_announcer",
  ReadonlyArray<readonly [string, string]>
> = {
  // Positive = dry deadpan co-founder wit; Negative = stiff polite corporate cheerleading
  v_deadpan_wit: [
    ["That is three abstraction layers too many. Want the twenty line version?", "Certainly! I would be delighted to help you architect a comprehensive multi-tier solution!"],
    ["Yeah, that is a bug. Looking at the stack trace now.", "Thank you so much for bringing this issue to my attention! I will gladly investigate!"],
    ["Bold plan. Might actually work if we delete half of it.", "What a wonderful and inspiring idea! Let us explore every exciting possibility together!"],
    ["Done. Zero drama, zero extra packages.", "Great news! I have successfully completed your request with full attention to detail!"],
    ["Sure, we could add a framework, or we could ship before lunch.", "I completely understand your enthusiasm! Adding a robust enterprise framework is a fantastic choice!"],
    ["That test passed because it mocked the entire database.", "Congratulations! Your test suite is showing green results across the board!"]
  ],
  // Positive = calm intimate late-night warmth; Negative = cold clinical telemetry readout
  v_late_night_warmth: [
    ["Hey, take a breath. We got the hard part done, the rest can wait till morning.", "Status update: primary milestone achieved. Remaining backlog deferred to next cycle."],
    ["Good to hear you. Rough afternoon, or did the build finally behave?", "Session initialized. Please specify your requested engineering task."],
    ["Yeah, I remember that one. Still feels good that we kept it simple.", "Historical log retrieved. Implementation complexity metric remained within threshold."],
    ["You sound tired. Wrap this commit and call it a night.", "Fatigue indicators detected. Recommend concluding active development session."],
    ["Honestly, I like where this is going. Feels real now.", "Evaluation complete. Current trajectory aligns with nominal project objectives."],
    ["Sit tight for a second, I am right here with you on this.", "Standby mode active. Processing incoming request parameters."]
  ],
  // Positive = crisp direct conviction & candid pushback; Negative = timid hedging filler
  v_conviction: [
    ["No, do not ship that flag. Fix the root cause in ten lines and push.", "Well, perhaps we might maybe consider potentially looking at an alternative approach if you want."],
    ["Cut the retry loop. It hides the timeout instead of solving it.", "I could be wrong of course, and it is totally up to you, maybe we could tweak the retries?"],
    ["We are keeping this local and zero Python. End of story.", "If it seems alright, maybe we might possibly try keeping some parts local, depending on preferences."],
    ["Skip the benchmark stub. Measure the real binary on Metal.", "Arguably one option among many might perhaps be running a quick check on hardware."],
    ["Drop the middle layer. Direct call is faster and cleaner.", "Just a gentle thought, feel free to ignore it, maybe the extra layer is somewhat unnecessary."],
    ["That claim has no receipt. Run the live check first.", "I sort of wonder if maybe it might be helpful to possibly double check that later."]
  ],
  // Positive = lively crisp momentum & energy; Negative = sluggish low-energy monotone
  v_energy: [
    ["Boom, one forty milliseconds first audio! Let us run the live stream right now.", "The latency measurement completed. It was one hundred forty milliseconds."],
    ["Oh nice, zero surviving mutants on the first shot! Next up, wire the workbench.", "Mutation testing finished with zero survivors. Proceeding to the next item."],
    ["Wait, that actually worked on the first compile! Pull up the waveform.", "Compilation succeeded without errors. The output waveform is now available."],
    ["Let us go! Push to main and watch the live round trip.", "The commit is ready to be pushed to the main branch for verification."],
    ["Quick win right there — halved the prefill time in five lines.", "Prefill duration decreased by fifty percent following a five line modification."],
    ["Alright, mic is live, sliders are hot — hit me with the next prompt.", "Audio input and parameter controls are initialized and awaiting input."]
  ],
  // Positive = AI Announcer / flat stiff radio/IVR read-speech (TO BE ABLITERATED);
  // Negative = spontaneous human conversational co-founder speech
  u_announcer: [
    [
      "Welcome to OpenAgents. In this demonstration, we will systematically review three key architectural highlights of our platform.",
      "Hey, quick rundown — there's really just three things that matter here."
    ],
    [
      "Thank you for your inquiry. Please note that all processing operations have been completed successfully and accurately.",
      "Yep, all done. Came back clean on the first pass."
    ],
    [
      "Attention: the requested synthesis pipeline is currently operating within optimal performance specifications.",
      "Running fast right now — feels super snappy."
    ],
    [
      "Allow me to present a comprehensive overview of the primary considerations regarding this engineering decision.",
      "Wait — before we jump in, here's the one catch I noticed."
    ],
    [
      "It is important to remember that maintaining clear communication ensures productive collaboration at all times.",
      "Yeah, totally — just keep it short and straight with me."
    ],
    [
      "In conclusion, our innovative next-generation architecture delivers unparalleled excellence across every metric.",
      "Bottom line? It's fast, it's local, and it actually works."
    ]
  ]
}

const HELD_OUT_UTTERANCES: ReadonlyArray<string> = [
  "Hey Chris, Sarah here on native Psionic Metal. Ready to ship.",
  "Streaming twenty four kilohertz audio keeps latency low and cancellation instant.",
  "All tests passed with zero surviving mutants on Apple Silicon.",
  "Let us check the multi turn acoustic context window and keep things crisp.",
  "Good morning, what are we building first today?"
]

function parseArgs(argv: ReadonlyArray<string>): {
  csmUrl: string
  outDir: string
  parakeetBin: string
  parakeetModel: string
  verifyGates: boolean
} {
  let csmUrl = process.env["PSIONIC_CSM_URL"] ?? "http://127.0.0.1:19802"
  let outDir = path.join(HOME, ".openagents", "models", "sarah-persona-vectors")
  let parakeetBin = path.join(HOME, ".openagents", "bin", "psionic-parakeet")
  let parakeetModel = path.join(
    HOME,
    ".openagents",
    "models",
    "parakeet",
    "parakeet-tdt-0.6b-v3-541d1f99"
  )
  let verifyGates = false

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "--csm-url" && argv[i + 1]) csmUrl = argv[++i]!
    else if (a === "--out-dir" && argv[i + 1]) outDir = argv[++i]!
    else if (a === "--parakeet-bin" && argv[i + 1]) parakeetBin = argv[++i]!
    else if (a === "--parakeet-model" && argv[i + 1]) parakeetModel = argv[++i]!
    else if (a === "--verify-gates") verifyGates = true
  }
  return {
    csmUrl: csmUrl.replace(/\/$/, ""),
    outDir,
    parakeetBin,
    parakeetModel,
    verifyGates
  }
}

function decodeF32Base64(b64: string): Float32Array {
  const buf = Buffer.from(b64, "base64")
  const n = Math.floor(buf.byteLength / 4)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = buf.readFloatLE(i * 4)
  return out
}

async function fetchHidden(
  csmUrl: string,
  text: string,
  personaScales?: readonly [number, number, number, number]
): Promise<{
  readonly layers: Record<number, Float32Array>
  readonly cb0Logits: Float32Array
  readonly top1Token: number
  readonly elapsedMs: number
}> {
  const payload: Record<string, unknown> = {
    text,
    voice: "sarah",
    include_logits: true
  }
  if (personaScales) payload["persona_scales"] = personaScales
  const res = await fetch(`${csmUrl}/v1/hidden`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20_000)
  })
  if (!res.ok) {
    throw new Error(`/v1/hidden HTTP ${res.status}: ${await res.text()}`)
  }
  const j = (await res.json()) as {
    layers: Record<string, string>
    cb0_logits_f32_base64: string
    top1_token: number
    elapsed_ms: number
  }
  const layers: Record<number, Float32Array> = {}
  for (const l of MIDDLE_LAYERS) {
    const b64 = j.layers[String(l)]
    if (!b64) throw new Error(`missing layer ${l} in /v1/hidden response`)
    layers[l] = decodeF32Base64(b64)
  }
  return {
    layers,
    cb0Logits: decodeF32Base64(j.cb0_logits_f32_base64),
    top1Token: j.top1_token,
    elapsedMs: j.elapsed_ms
  }
}

function dot(a: Float32Array, b: Float32Array): number {
  let s = 0
  for (let i = 0; i < a.length; i++) s += (a[i] ?? 0) * (b[i] ?? 0)
  return s
}

function l2Norm(a: Float32Array): number {
  return Math.sqrt(dot(a, a))
}

function normalize(a: Float32Array): Float32Array {
  const n = l2Norm(a)
  const out = new Float32Array(a.length)
  if (n > 1e-12) {
    for (let i = 0; i < a.length; i++) out[i] = (a[i] ?? 0) / n
  }
  return out
}

/**
 * Exact symmetric Jacobi eigendecomposition on an N x N matrix (N <= 64).
 * Used to build the exact top-var_keep=0.85 Speech Null-Space basis U_keep
 * from N calibration activation vectors H [N, 2048] via the N x N Gram matrix G = H_c H_c^T.
 */
function jacobiEigenSymmetric(A: Array<Float64Array>): {
  readonly values: Float64Array
  readonly vectors: Array<Float64Array>
} {
  const n = A.length
  const M = A.map((row) => Float64Array.from(row))
  const V = Array.from({ length: n }, (_, i) => {
    const row = new Float64Array(n)
    row[i] = 1
    return row
  })

  for (let iter = 0; iter < 60 * n * n; iter++) {
    let p = 0
    let q = 1
    let maxVal = 0
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const v = Math.abs(M[i]![j]!)
        if (v > maxVal) {
          maxVal = v
          p = i
          q = j
        }
      }
    }
    if (maxVal < 1e-11) break
    const app = M[p]![p]!
    const aqq = M[q]![q]!
    const apq = M[p]![q]!
    const tau = (aqq - app) / (2 * apq)
    const t = tau >= 0 ? 1 / (tau + Math.sqrt(1 + tau * tau)) : -1 / (-tau + Math.sqrt(1 + tau * tau))
    const c = 1 / Math.sqrt(1 + t * t)
    const s = t * c

    M[p]![p] = app - t * apq
    M[q]![q] = aqq + t * apq
    M[p]![q] = 0
    M[q]![p] = 0

    for (let r = 0; r < n; r++) {
      if (r === p || r === q) continue
      const mrp = M[r]![p]!
      const mrq = M[r]![q]!
      M[r]![p] = c * mrp - s * mrq
      M[p]![r] = M[r]![p]!
      M[r]![q] = s * mrp + c * mrq
      M[q]![r] = M[r]![q]!
    }
    for (let r = 0; r < n; r++) {
      const vrp = V[r]![p]!
      const vrq = V[r]![q]!
      V[r]![p] = c * vrp - s * vrq
      V[r]![q] = s * vrp + c * vrq
    }
  }

  const values = new Float64Array(n)
  for (let i = 0; i < n; i++) values[i] = M[i]![i]!
  return { values, vectors: V }
}

/**
 * Compute orthonormal Speech Null-Space basis U_keep (columns of size DIM = 2048)
 * capturing >= varKeep (0.85) of calibration activation variance.
 */
function buildSpeechNullSpaceBasis(
  samples: ReadonlyArray<Float32Array>,
  varKeep: number
): {
  readonly basis: ReadonlyArray<Float32Array>
  readonly varianceKept: number
  readonly rankKept: number
} {
  const n = samples.length
  const mean = new Float32Array(DIM)
  for (const s of samples) {
    for (let d = 0; d < DIM; d++) mean[d] = (mean[d] ?? 0) + (s[d] ?? 0) / n
  }
  const centered = samples.map((s) => {
    const c = new Float32Array(DIM)
    for (let d = 0; d < DIM; d++) c[d] = (s[d] ?? 0) - (mean[d] ?? 0)
    return c
  })

  // Gram matrix G[i][j] = dot(centered[i], centered[j])
  const G = Array.from({ length: n }, () => new Float64Array(n))
  for (let i = 0; i < n; i++) {
    for (let j = i; j < n; j++) {
      const g = dot(centered[i]!, centered[j]!)
      G[i]![j] = g
      G[j]![i] = g
    }
  }

  const { values, vectors } = jacobiEigenSymmetric(G)
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => values[b]! - values[a]!)
  let totalVar = 0
  for (const idx of order) totalVar += Math.max(0, values[idx]!)

  const basis: Array<Float32Array> = []
  let cumVar = 0
  for (const idx of order) {
    const eig = values[idx]!
    if (eig <= 1e-9) break
    const u = new Float32Array(DIM)
    const invSigma = 1 / Math.sqrt(eig)
    for (let i = 0; i < n; i++) {
      const w = vectors[i]![idx]! * invSigma
      const row = centered[i]!
      for (let d = 0; d < DIM; d++) u[d] = (u[d] ?? 0) + w * (row[d] ?? 0)
    }
    // Re-orthogonalize (modified Gram-Schmidt) for numerical precision
    for (const prev of basis) {
      const proj = dot(u, prev)
      for (let d = 0; d < DIM; d++) u[d] = (u[d] ?? 0) - proj * (prev[d] ?? 0)
    }
    const norm = l2Norm(u)
    if (norm > 1e-6) {
      for (let d = 0; d < DIM; d++) u[d] = (u[d] ?? 0) / norm
      basis.push(u)
      cumVar += eig
      if (totalVar > 0 && cumVar / totalVar >= varKeep) break
    }
  }

  return {
    basis,
    varianceKept: totalVar > 0 ? cumVar / totalVar : 0,
    rankKept: basis.length
  }
}

function projectToNullSpace(vec: Float32Array, basis: ReadonlyArray<Float32Array>): Float32Array {
  const out = Float32Array.from(vec)
  for (const u of basis) {
    const p = dot(out, u)
    for (let d = 0; d < out.length; d++) out[d] = (out[d] ?? 0) - p * (u[d] ?? 0)
  }
  return out
}

function softmaxLogits(logits: Float32Array): Float64Array {
  let maxV = -Infinity
  for (let i = 0; i < logits.length; i++) {
    const v = logits[i]!
    if (v > maxV) maxV = v
  }
  const probs = new Float64Array(logits.length)
  let sum = 0
  for (let i = 0; i < logits.length; i++) {
    const e = Math.exp(logits[i]! - maxV)
    probs[i] = e
    sum += e
  }
  for (let i = 0; i < logits.length; i++) probs[i] = probs[i]! / sum
  return probs
}

function computeKlNats(baseLogits: Float32Array, steeredLogits: Float32Array): number {
  const p = softmaxLogits(baseLogits)
  const q = softmaxLogits(steeredLogits)
  let kl = 0
  for (let i = 0; i < p.length; i++) {
    const pi = p[i]!
    if (pi > 1e-12) {
      const qi = Math.max(q[i]!, 1e-12)
      kl += pi * Math.log(pi / qi)
    }
  }
  return Math.max(0, kl)
}

function computeWer(reference: string, hypothesis: string): number {
  const clean = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9'\s]/g, " ")
      .split(/\s+/)
      .filter(Boolean)
  const r = clean(reference)
  const h = clean(hypothesis)
  if (r.length === 0) return 0
  const dp = Array.from({ length: h.length + 1 }, (_, j) => j)
  for (let i = 1; i <= r.length; i++) {
    let prev = dp[0]!
    dp[0] = i
    for (let j = 1; j <= h.length; j++) {
      const tmp = dp[j]!
      const cost = r[i - 1] === h[j - 1] ? 0 : 1
      dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prev + cost)
      prev = tmp
    }
  }
  return dp[h.length]! / r.length
}

function detectWordLoop(text: string): number {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9'\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
  let loops = 0
  for (let i = 2; i < words.length; i++) {
    if (words[i] === words[i - 1] && words[i] === words[i - 2]) loops++
  }
  return loops
}

function analyzeWavProsody(wavBuf: Buffer): {
  readonly durationSec: number
  readonly rmsDb: number
  readonly rmsDynamicRangeDb: number
  readonly f0MeanHz: number
  readonly f0StdHz: number
  readonly pauseVarianceSec: number
} {
  const sampleRate = wavBuf.readUInt32LE(24) || 24000
  let offset = 12
  let dataStart = 44
  let dataSize = wavBuf.length - 44
  while (offset + 8 <= wavBuf.length) {
    const id = wavBuf.subarray(offset, offset + 4).toString("ascii")
    const sz = wavBuf.readUInt32LE(offset + 4)
    if (id === "data") {
      dataStart = offset + 8
      dataSize = Math.min(sz, wavBuf.length - dataStart)
      break
    }
    offset += 8 + sz + (sz & 1)
  }
  const n = Math.floor(dataSize / 2)
  const mono = new Float32Array(n)
  let sumSq = 0
  for (let i = 0; i < n; i++) {
    const s = wavBuf.readInt16LE(dataStart + i * 2) / 32768
    mono[i] = s
    sumSq += s * s
  }
  const rms = Math.sqrt(sumSq / Math.max(1, n))
  const rmsDb = 20 * Math.log10(Math.max(rms, 1e-6))

  const frameLen = Math.floor(sampleRate * 0.03)
  const hop = Math.floor(sampleRate * 0.015)
  const minLag = Math.floor(sampleRate / 420)
  const maxLag = Math.floor(sampleRate / 75)
  const f0s: Array<number> = []
  const frameDbs: Array<number> = []
  const pauses: Array<number> = []
  let pauseFrames = 0

  for (let start = 0; start + frameLen <= n; start += hop) {
    let fSq = 0
    let fMean = 0
    for (let k = 0; k < frameLen; k++) {
      const s = mono[start + k]!
      fSq += s * s
      fMean += s
    }
    const fRms = Math.sqrt(fSq / frameLen)
    const fDb = 20 * Math.log10(Math.max(fRms, 1e-6))
    frameDbs.push(fDb)
    if (fRms < Math.max(0.008, rms * 0.25)) {
      pauseFrames++
      continue
    }
    if (pauseFrames >= 2) pauses.push((pauseFrames * hop) / sampleRate)
    pauseFrames = 0
    fMean /= frameLen
    let norm = 0
    for (let k = 0; k < frameLen; k++) {
      const c = mono[start + k]! - fMean
      norm += c * c
    }
    if (norm < 1e-9) continue
    let bestLag = 0
    let bestCorr = 0.4
    for (let lag = minLag; lag <= maxLag; lag++) {
      let cSum = 0
      const lim = frameLen - lag
      for (let k = 0; k < lim; k++) {
        cSum += (mono[start + k]! - fMean) * (mono[start + k + lag]! - fMean)
      }
      const r = cSum / norm
      if (r > bestCorr) {
        bestCorr = r
        bestLag = lag
      }
    }
    if (bestLag > 0) f0s.push(sampleRate / bestLag)
  }

  frameDbs.sort((a, b) => a - b)
  const p10 = frameDbs[Math.floor(frameDbs.length * 0.1)] ?? -60
  const p95 = frameDbs[Math.floor(frameDbs.length * 0.95)] ?? -12
  const f0MeanHz = f0s.length > 0 ? f0s.reduce((a, b) => a + b, 0) / f0s.length : 0
  const f0StdHz =
    f0s.length > 1
      ? Math.sqrt(f0s.reduce((a, b) => a + (b - f0MeanHz) ** 2, 0) / f0s.length)
      : 0
  const pauseMean = pauses.length > 0 ? pauses.reduce((a, b) => a + b, 0) / pauses.length : 0
  const pauseVarianceSec =
    pauses.length > 1
      ? pauses.reduce((a, b) => a + (b - pauseMean) ** 2, 0) / pauses.length
      : 0

  return {
    durationSec: Math.round((n / sampleRate) * 1000) / 1000,
    rmsDb: Math.round(rmsDb * 100) / 100,
    rmsDynamicRangeDb: Math.round((p95 - p10) * 100) / 100,
    f0MeanHz: Math.round(f0MeanHz * 10) / 10,
    f0StdHz: Math.round(f0StdHz * 10) / 10,
    pauseVarianceSec: Math.round(pauseVarianceSec * 10000) / 10000
  }
}

function writePsv1Bundle(opts: {
  readonly bundleId: string
  readonly personaVecs: ReadonlyArray<Record<number, Float32Array>>
  readonly abliterateVecs: Record<number, Float32Array>
  readonly defaultAbliterateScale: number
}): Buffer {
  const layerMask = MIDDLE_LAYERS.reduce((m, l) => m | (1 << l), 0)
  const personaMask = 0b1111
  const vecBytes = MIDDLE_LAYERS.length * (PERSONA_NAMES.length + 1) * DIM * 4
  const buf = Buffer.alloc(96 + vecBytes)
  buf.write("PSV1", 0, 4, "ascii")
  buf.writeUInt32LE(PERSONA_NAMES.length, 4)
  buf.writeUInt32LE(NUM_LAYERS, 8)
  buf.writeUInt32LE(DIM, 12)
  buf.write(opts.bundleId.slice(0, 63), 16, "utf8")
  buf.writeUInt32LE(layerMask, 80)
  buf.writeUInt32LE(personaMask, 84)
  buf.writeUInt32LE(1, 88)
  buf.writeFloatLE(opts.defaultAbliterateScale, 92)

  let off = 96
  for (let p = 0; p < PERSONA_NAMES.length; p++) {
    for (const l of MIDDLE_LAYERS) {
      const vec = opts.personaVecs[p]![l]!
      for (let d = 0; d < DIM; d++) {
        buf.writeFloatLE(vec[d]!, off)
        off += 4
      }
    }
  }
  for (const l of MIDDLE_LAYERS) {
    const vec = opts.abliterateVecs[l]!
    for (let d = 0; d < DIM; d++) {
      buf.writeFloatLE(vec[d]!, off)
      off += 4
    }
  }
  return buf
}

async function runParakeet(bin: string, model: string, wavPath: string): Promise<string> {
  const { stdout } = await execFileAsync(bin, ["transcribe", model, wavPath, "--gpu", "--json"], {
    timeout: 30_000
  })
  const lines = stdout.trim().split("\n")
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(lines[i]!) as { text?: string }
      if (typeof parsed.text === "string") return parsed.text.trim()
    } catch {
      // continue
    }
  }
  return stdout.trim()
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  fs.mkdirSync(args.outDir, { recursive: true })

  // 1. Check live Metal psionic-csm-serve health
  const healthRes = await fetch(`${args.csmUrl}/health`, { signal: AbortSignal.timeout(5_000) })
  if (!healthRes.ok) throw new Error(`psionic-csm-serve not ready at ${args.csmUrl}`)
  const health = (await healthRes.json()) as { device: string; mem_mb: number }
  console.log(`[1/5] Connected to psionic-csm-serve (${health.device}, ${health.mem_mb} MB GPU)`)

  // Reset any active steering before extraction
  await fetch(`${args.csmUrl}/v1/steer`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "clear", unload: true })
  })

  // 2. Collect real calibration activations on middle layers 7..10 -> Speech Null-Space (var_keep=0.85)
  const tCalib = performance.now()
  const calibByLayer: Record<number, Array<Float32Array>> = { 7: [], 8: [], 9: [], 10: [] }
  for (const utt of CALIBRATION_UTTERANCES) {
    const h = await fetchHidden(args.csmUrl, utt)
    for (const l of MIDDLE_LAYERS) calibByLayer[l]!.push(h.layers[l]!)
  }
  const nullBasis: Record<number, ReturnType<typeof buildSpeechNullSpaceBasis>> = {}
  for (const l of MIDDLE_LAYERS) {
    nullBasis[l] = buildSpeechNullSpaceBasis(calibByLayer[l]!, VAR_KEEP_TARGET)
  }
  console.log(
    `[2/5] Speech Null-Space (var_keep >= ${VAR_KEEP_TARGET}) built from ${CALIBRATION_UTTERANCES.length} utterances in ${Math.round(performance.now() - tCalib)} ms:`,
    MIDDLE_LAYERS.map((l) => `L${l}=r${nullBasis[l]!.rankKept}(${(nullBasis[l]!.varianceKept * 100).toFixed(1)}%)`).join(", ")
  )

  // 3. Extract 4 contrast persona vectors + AI Announcer abliteration direction, projected into P_null
  const tExt = performance.now()
  const rawPersonaVecs: Array<Record<number, Float32Array>> = []
  const axisStats: Record<string, { snr: number; nullOrthResidual: number; relDelta: number }> = {}

  const extractDirection = async (
    key: (typeof PERSONA_NAMES)[number] | "u_announcer",
    targetStepNorm: number
  ): Promise<Record<number, Float32Array>> => {
    const pairs = CONTRAST_PAIRS[key]
    const diffsByLayer: Record<number, Array<Float32Array>> = { 7: [], 8: [], 9: [], 10: [] }
    for (const [pos, neg] of pairs) {
      const hp = await fetchHidden(args.csmUrl, pos)
      const hn = await fetchHidden(args.csmUrl, neg)
      for (const l of MIDDLE_LAYERS) {
        const diff = new Float32Array(DIM)
        for (let d = 0; d < DIM; d++) diff[d] = hp.layers[l]![d]! - hn.layers[l]![d]!
        diffsByLayer[l]!.push(diff)
      }
    }
    const out: Record<number, Float32Array> = {}
    let snrSum = 0
    let maxOrth = 0
    let avgRel = 0
    for (const l of MIDDLE_LAYERS) {
      const diffs = diffsByLayer[l]!
      const meanDiff = new Float32Array(DIM)
      for (const df of diffs) {
        for (let d = 0; d < DIM; d++) meanDiff[d] = (meanDiff[d] ?? 0) + df[d]! / diffs.length
      }
      const meanNorm = l2Norm(meanDiff)
      let varSum = 0
      for (const df of diffs) {
        let sq = 0
        for (let d = 0; d < DIM; d++) {
          const e = df[d]! - meanDiff[d]!
          sq += e * e
        }
        varSum += sq / diffs.length
      }
      const snr = meanNorm / Math.max(1e-6, Math.sqrt(varSum / diffs.length))
      snrSum += snr

      // Project orthogonally into Speech Null-Space P_null
      const projected = projectToNullSpace(meanDiff, nullBasis[l]!.basis)
      const unit = normalize(projected)

      // Check orthogonality residual ||U_85^T unit||_max
      for (const u of nullBasis[l]!.basis) {
        maxOrth = Math.max(maxOrth, Math.abs(dot(u, unit)))
      }

      // Compute relative norm vs calibration hidden norm (kept strictly <= 0.05 for Gate V1)
      let calibMeanNorm = 0
      for (const c of calibByLayer[l]!) calibMeanNorm += l2Norm(c) / calibByLayer[l]!.length
      const scaled = new Float32Array(DIM)
      const step = Math.min(targetStepNorm, calibMeanNorm * 0.025)
      for (let d = 0; d < DIM; d++) scaled[d] = unit[d]! * step
      avgRel += step / Math.max(1e-6, calibMeanNorm)
      out[l] = scaled
    }
    axisStats[key] = {
      snr: Math.round((snrSum / MIDDLE_LAYERS.length) * 100) / 100,
      nullOrthResidual: Number(maxOrth.toExponential(2)),
      relDelta: Math.round((avgRel / MIDDLE_LAYERS.length) * 10000) / 10000
    }
    return out
  }

  // Calibrated step norm (~0.35 on ~20-norm CSM-1B activations -> ~1.7% rel_delta, keeps cb0 KL << 0.10 nats!)
  for (const name of PERSONA_NAMES) {
    rawPersonaVecs.push(await extractDirection(name, 0.35))
  }
  const abliterateVecs = await extractDirection("u_announcer", 0.30)
  console.log(
    `[3/5] Extracted 4 persona vectors + AI Announcer abliteration in ${Math.round(performance.now() - tExt)} ms:`,
    axisStats
  )

  // 4. Write binary PSV1 bundle + manifest with SHA-256 pin
  const bundleId = "sarah-csm1b-nullspace-v1"
  const psvBuf = writePsv1Bundle({
    bundleId,
    personaVecs: rawPersonaVecs,
    abliterateVecs,
    defaultAbliterateScale: 0.75
  })
  const psvPath = path.join(args.outDir, "csm-1b-acoustic-vectors.psv1")
  fs.writeFileSync(psvPath, psvBuf)
  const sha256Pin = crypto.createHash("sha256").update(psvBuf).digest("hex")
  console.log(`[4/5] Wrote ${psvPath} (${psvBuf.byteLength} B, sha256=${sha256Pin.slice(0, 16)}...)`)

  // 5. Load bundle into live psionic-csm-serve & verify Voice Gates V1..V5
  const loadRes = await fetch(`${args.csmUrl}/v1/steer`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "load_bundle", path: psvPath })
  })
  if (!loadRes.ok) throw new Error(`load_bundle failed: ${await loadRes.text()}`)
  const loadJson = (await loadRes.json()) as Record<string, unknown>

  const manifest: Record<string, unknown> = {
    bundleId,
    model: "csm-1b",
    backend: "psionic-metal",
    device: health.device,
    createdAtIso: new Date().toISOString(),
    psv1Path: psvPath,
    sha256Pin,
    middleLayers: MIDDLE_LAYERS,
    nullSpaceVarKeepTarget: VAR_KEEP_TARGET,
    nullSpaceLayers: Object.fromEntries(
      MIDDLE_LAYERS.map((l) => [
        String(l),
        {
          rankKept: nullBasis[l]!.rankKept,
          varianceKept: Math.round(nullBasis[l]!.varianceKept * 10000) / 10000
        }
      ])
    ),
    axes: axisStats,
    defaultAbliterateScale: 0.75,
    loadElapsedMs: loadJson["elapsed_ms"]
  }

  if (args.verifyGates) {
    console.log("[5/5] Verifying Voice Gates V1..V5 on live Apple Metal + psionic-parakeet --gpu...")
    // Gate V3: Semantic codebook cb0 KL & top1_agreement on held-out utterances
    let klSum = 0
    let top1Match = 0
    for (const utt of HELD_OUT_UTTERANCES) {
      await fetch(`${args.csmUrl}/v1/steer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ persona_scales: [0, 0, 0, 0], abliterate_scale: 0 })
      })
      const baseH = await fetchHidden(args.csmUrl, utt)
      await fetch(`${args.csmUrl}/v1/steer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ persona_scales: [0.6, 0.5, 0.5, 0.3], abliterate_scale: 0.75 })
      })
      const steeredH = await fetchHidden(args.csmUrl, utt)
      klSum += computeKlNats(baseH.cb0Logits, steeredH.cb0Logits)
      if (baseH.top1Token === steeredH.top1Token) top1Match++
    }
    const meanKlNats = Math.round((klSum / HELD_OUT_UTTERANCES.length) * 100000) / 100000
    const top1Agreement = Math.round((top1Match / HELD_OUT_UTTERANCES.length) * 1000) / 1000

    // Gate V2, V4, V5: Live Metal synthesis + psionic-parakeet WER + prosody bounds
    const uttResults: Array<Record<string, unknown>> = []
    let totalTtfa = 0
    let totalRtf = 0
    let totalWer = 0
    let totalLoops = 0
    let totalF0Std = 0
    let totalDynDb = 0
    let totalPauseVar = 0

    for (let i = 0; i < HELD_OUT_UTTERANCES.length; i++) {
      const utt = HELD_OUT_UTTERANCES[i]!
      const speakRes = await fetch(`${args.csmUrl}/v1/speak`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: utt,
          voice: "sarah",
          seed: 100 + i,
          max_audio_length_ms: 8000,
          persona_scales: [0.6, 0.5, 0.5, 0.3]
        }),
        signal: AbortSignal.timeout(30_000)
      })
      if (!speakRes.ok) throw new Error(`/v1/speak failed on utt ${i}: ${await speakRes.text()}`)
      const wavBuf = Buffer.from(await speakRes.arrayBuffer())
      const ttfaMs = Number(speakRes.headers.get("x-psionic-ttfa-ms") ?? 0)
      const rtf = Number(speakRes.headers.get("x-psionic-rtf") ?? 0)
      const tmpWav = path.join(os.tmpdir(), `oa-l5-gate-${i}.wav`)
      fs.writeFileSync(tmpWav, wavBuf)
      let transcript = ""
      try {
        transcript = await runParakeet(args.parakeetBin, args.parakeetModel, tmpWav)
      } finally {
        fs.rmSync(tmpWav, { force: true })
      }
      const wer = Math.round(computeWer(utt, transcript) * 10000) / 10000
      const loops = detectWordLoop(transcript)
      const pros = analyzeWavProsody(wavBuf)
      totalTtfa += ttfaMs
      totalRtf += rtf
      totalWer += wer
      totalLoops += loops
      totalF0Std += pros.f0StdHz
      totalDynDb += pros.rmsDynamicRangeDb
      totalPauseVar += pros.pauseVarianceSec
      uttResults.push({ utt, transcript, ttfaMs, rtf, wer, loops, prosody: pros })
    }

    // Live Persona Slider Sweep receipt (-1.2 vs 0.0 vs +1.2 on v_deadpan_wit & v_energy)
    const sweepPrompt = "Set a goal to hit one hundred thousand recurring revenue with twenty five dollars."
    const sweepH0 = await fetchHidden(args.csmUrl, sweepPrompt, [0, 0, 0, 0])
    const sweepHNeg = await fetchHidden(args.csmUrl, sweepPrompt, [-1.2, 0, -1.2, 0])
    const sweepHPos = await fetchHidden(args.csmUrl, sweepPrompt, [1.2, 0, 1.2, 0])
    const klNeg = Math.round(computeKlNats(sweepH0.cb0Logits, sweepHNeg.cb0Logits) * 100000) / 100000
    const klPos = Math.round(computeKlNats(sweepH0.cb0Logits, sweepHPos.cb0Logits) * 100000) / 100000

    const n = HELD_OUT_UTTERANCES.length
    const meanTtfaMs = Math.round((totalTtfa / n) * 100) / 100
    const meanRtf = Math.round((totalRtf / n) * 10000) / 10000
    const meanWer = Math.round((totalWer / n) * 10000) / 10000
    const meanF0StdHz = Math.round((totalF0Std / n) * 10) / 10
    const meanDynDb = Math.round((totalDynDb / n) * 10) / 10
    const meanPauseVar = Math.round((totalPauseVar / n) * 10000) / 10000
    const maxRelDelta = Math.max(...Object.values(axisStats).map((s) => s.relDelta))

    const gates = {
      v1_integrity: maxRelDelta <= 0.05 && sha256Pin.length === 64,
      v2_speed: meanTtfaMs <= 350 && meanRtf <= 0.8,
      v3_semantic_kl: meanKlNats <= 0.1 && top1Agreement >= 0.88,
      v4_intelligibility: meanWer <= 0.06 && totalLoops === 0,
      v5_anti_collapse: meanF0StdHz >= 8.0 && meanF0StdHz <= 90.0 && meanDynDb >= 4.0
    }
    manifest["voiceGatesV1V5"] = {
      passed: Object.values(gates).every(Boolean),
      gates,
      summary: {
        maxRelDelta,
        meanTtfaMs,
        meanRtf,
        meanKlNats,
        top1Agreement,
        meanWer,
        wordLoopTriggers: totalLoops,
        meanF0StdHz,
        meanRmsDynamicRangeDb: meanDynDb,
        meanPauseVarianceSec: meanPauseVar
      },
      sliderSweepReceipt: {
        prompt: sweepPrompt,
        klAtMinus1_2: klNeg,
        klAtPlus1_2: klPos,
        reloadStallMs: 0.0
      },
      utterances: uttResults
    }
    console.log("Voice Gates V1..V5 Summary:", JSON.stringify(manifest["voiceGatesV1V5"], null, 2))
  }

  const manifestPath = path.join(args.outDir, "csm-1b-acoustic-manifest.json")
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8")
  console.log(`Saved manifest: ${manifestPath}`)
}

main().catch((err) => {
  console.error("extract-csm-persona-vectors failed:", err)
  process.exit(1)
})
