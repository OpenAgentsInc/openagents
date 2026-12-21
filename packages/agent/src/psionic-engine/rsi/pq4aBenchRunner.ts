export * from "./pq4aBenchCore.ts"
import fs from "node:fs"
import os from "node:os"
import { DEFAULT_PQ4A_BENCH_LOCK_PATH, roundTo, type BenchSanityFlag } from "./pq4aBenchCore.ts"
// ---------------------------------------------------------------------------
// 5. Deterministic SplitMix64 Cold Cache-Busted Prefill & 3-Needle Passkeys
// ---------------------------------------------------------------------------

const SPLITMIX64_MASK = 0xffff_ffff_ffff_ffffn
const FILLER_VOCAB: ReadonlyArray<string> = [
  "scheduler",
  "pipeline",
  "bandwidth",
  "latency",
  "register",
  "coalesced",
  "tensor",
  "dispatch",
  "prefetch",
  "barrier",
  "allocator",
  "occupancy",
  "cacheline",
  "subroutine",
  "invariant",
  "monotonic",
  "reduction",
  "quantized",
  "attention",
  "speculative",
  "verifier",
  "drafter",
  "vocabulary",
  "checkpoint",
  "snapshot",
  "partition",
  "throughput",
  "roofline",
  "arithmetic",
  "intensity",
  "tile",
  "warp",
  "simdgroup",
  "threadgroup",
  "matrix",
  "accumulator",
  "transpose",
  "contiguous",
  "alignment",
  "descriptor",
  "command",
  "encoder",
  " residency",
  "footprint",
  "pagefault",
  "admission",
  "headroom",
  "calibration",
  "bootstrap",
  "quantile",
  "median",
  "interleaved",
  "harmonic",
  "sequence",
  "tokenizer",
  "boundary",
  "streaming",
  "backpressure",
  "telemetry",
  "histogram",
  "merkle",
  "signature",
  "manifest",
  "isolated"
].map((w) => w.trim())

export function splitMix64Next(state: bigint): readonly [bigint, bigint] {
  const next = (state + 0x9e37_79b9_7f4a_7c15n) & SPLITMIX64_MASK
  let z = next
  z = ((z ^ (z >> 30n)) * 0xbf58_476d_1ce4_e5b9n) & SPLITMIX64_MASK
  z = ((z ^ (z >> 27n)) * 0x94d0_49bb_1331_11ebn) & SPLITMIX64_MASK
  z = (z ^ (z >> 31n)) & SPLITMIX64_MASK
  return [next, z]
}

export function generateDeterministicPasskeys(seed: bigint): readonly [string, string, string] {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
  let st = seed & SPLITMIX64_MASK
  const makeCode = (): string => {
    let out = ""
    for (let i = 0; i < 8; i += 1) {
      const [next, val] = splitMix64Next(st)
      st = next
      const idx = Number(val % BigInt(alphabet.length))
      out += alphabet[idx]!
    }
    return out
  }
  return [makeCode(), makeCode(), makeCode()]
}

export interface ColdPrefillPromptSpec {
  readonly prompt: string
  readonly headerTag: string
  readonly passkeys?: readonly [string, string, string] | undefined
}

/**
 * Generates a deterministic SplitMix64 cache-busted filler document with a unique
 * `[doc <seed>-<nonceNs>]` prefix so G1/G2/L3 prefix caches always miss (`cached_tokens == 0`).
 */
export function generateSplitMix64ColdPrefillPrompt(options: {
  readonly seed: bigint
  readonly nonceNs: bigint | number | string
  readonly wordCount: number
  readonly includeThreeNeedles?: boolean | undefined
}): ColdPrefillPromptSpec {
  const seedHex = (options.seed & SPLITMIX64_MASK).toString(16).padStart(16, "0")
  const headerTag = `[doc ${seedHex}-${String(options.nonceNs)}]`
  const count = Math.max(32, Math.trunc(options.wordCount))
  const passkeys = options.includeThreeNeedles
    ? generateDeterministicPasskeys(options.seed ^ 0x5041_5353_4b45_5933n)
    : undefined

  const pos1 = Math.max(8, Math.floor(count * 0.15))
  const pos2 = Math.max(pos1 + 8, Math.floor(count * 0.5))
  const pos3 = Math.max(pos2 + 8, Math.floor(count * 0.85))

  let st =
    (options.seed ^ BigInt(String(options.nonceNs).replace(/[^0-9]/g, "") || "1")) & SPLITMIX64_MASK
  const chunks: Array<string> = [headerTag]
  const vocabLen = BigInt(FILLER_VOCAB.length)

  for (let i = 0; i < count; i += 1) {
    if (passkeys) {
      if (i === pos1) chunks.push(`[PASSKEY_ALPHA=${passkeys[0]}]`)
      else if (i === pos2) chunks.push(`[PASSKEY_BETA=${passkeys[1]}]`)
      else if (i === pos3) chunks.push(`[PASSKEY_GAMMA=${passkeys[2]}]`)
    }
    const [next, rnd] = splitMix64Next(st)
    st = next
    const w = FILLER_VOCAB[Number(rnd % vocabLen)]!
    const numSuffix = Number((rnd >> 16n) & 0xffn)
    if (i % 16 === 15) {
      chunks.push(`${w}-${numSuffix}.\n`)
    } else if (i % 8 === 7) {
      chunks.push(`${w}_${numSuffix},`)
    } else {
      chunks.push(w)
    }
  }

  if (passkeys) {
    chunks.push(
      "\nReturn ONLY the exact values of PASSKEY_ALPHA, PASSKEY_BETA, and PASSKEY_GAMMA separated by commas (no explanation):"
    )
  }

  return {
    prompt: chunks.join(" "),
    headerTag,
    ...(passkeys ? { passkeys } : {})
  }
}

export interface ColdPrefillProbeResult {
  readonly targetTokens: number
  readonly actualPromptTokens: number
  readonly elapsedMs: number
  readonly tokPerSec: number
  readonly clampedToMaxCtx: boolean
  readonly passkeys?: readonly [string, string, string] | undefined
  readonly passkeyHits?: number | undefined
  readonly passkeyOk?: boolean | undefined
}

async function runCompletionsPrefillCall(
  serverOrigin: string,
  prompt: string,
  maxTokens: number,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<{
  readonly ok: boolean
  readonly promptTokens: number
  readonly text: string
  readonly elapsedMs: number
  readonly error?: string | undefined
}> {
  const t0 = performance.now()
  const res = await fetchImpl(`${serverOrigin}/v1/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "local/pq4a",
      prompt,
      max_tokens: maxTokens,
      max_new_tokens: maxTokens,
      temperature: 0,
      cache_prompt: false,
      stream: false
    }),
    signal: AbortSignal.timeout(timeoutMs)
  })
  const elapsedMs = Math.max(1, performance.now() - t0)
  if (!res.ok) {
    const errBody = await res.text().catch(() => "")
    return {
      ok: false,
      promptTokens: 0,
      text: "",
      elapsedMs,
      error: `HTTP ${res.status}: ${errBody.slice(0, 180)}`
    }
  }
  const json = (await res.json()) as {
    readonly usage?: { readonly prompt_tokens?: number }
    readonly choices?: ReadonlyArray<{ readonly text?: string }>
  }
  const promptTokens = json.usage?.prompt_tokens ?? 0
  const text = json.choices?.[0]?.text ?? ""
  return { ok: true, promptTokens, text, elapsedMs }
}

/**
 * Calibrates exact BPE token density against `/v1/completions` (`max_tokens: 0, cache_prompt: false`)
 * using the server's real Qwen4 tokenizer, then runs cold cache-busted prefill probes (`4K`, `32K`,
 * and optional `--long` 3-needle retrieval).
 */
export async function runColdPrefillSweep(options: {
  readonly baseUrl: string
  readonly seed: bigint
  readonly maxServerCtx?: number | undefined
  readonly sizes?: ReadonlyArray<number> | undefined
  readonly longTokens?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Promise<{
  readonly coldPrefill4kTokPerSec: number
  readonly coldPrefill32kTokPerSec: number
  readonly coldPrefillLongTokPerSec?: number | undefined
  readonly longPasskeyHits?: number | undefined
  readonly longPasskeyOk?: boolean | undefined
  readonly probes: ReadonlyArray<ColdPrefillProbeResult>
}> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const serverOrigin = options.baseUrl.replace(/\/v1\/?$/, "").replace(/\/+$/, "")
  const maxCtx = options.maxServerCtx && options.maxServerCtx > 256 ? options.maxServerCtx : 65_536
  const requestedSizes = options.sizes ?? [4096, 32768]

  // Calibrate real tokenizer tokens-per-word on a 256-word SplitMix64 sample (`cache_prompt: false`).
  const calSpec = generateSplitMix64ColdPrefillPrompt({
    seed: options.seed,
    nonceNs: `${Date.now()}${process.hrtime.bigint() % 1_000_000n}`,
    wordCount: 256
  })
  const calRes = await runCompletionsPrefillCall(serverOrigin, calSpec.prompt, 0, 30_000, fetchImpl)
  const tokensPerWord = calRes.ok && calRes.promptTokens > 64 ? calRes.promptTokens / 256 : 1.45

  const probes: Array<ColdPrefillProbeResult> = []
  let cold4k = 0
  let cold32k = 0
  let coldLong: number | undefined
  let longHits: number | undefined
  let longOk: boolean | undefined

  for (const rawTarget of requestedSizes) {
    const safeCap = Math.max(128, maxCtx - 128)
    const effectiveTarget = Math.min(rawTarget, safeCap)
    const clamped = effectiveTarget < rawTarget
    const wordCount = Math.max(64, Math.round((effectiveTarget - 10) / tokensPerWord))
    const spec = generateSplitMix64ColdPrefillPrompt({
      seed: options.seed ^ BigInt(rawTarget),
      nonceNs: process.hrtime.bigint(),
      wordCount
    })
    const run = await runCompletionsPrefillCall(serverOrigin, spec.prompt, 0, 180_000, fetchImpl)
    const tokPerSec =
      run.ok && run.promptTokens > 0 ? roundTo(run.promptTokens / (run.elapsedMs / 1000), 2) : 0
    probes.push({
      targetTokens: rawTarget,
      actualPromptTokens: run.promptTokens,
      elapsedMs: Math.round(run.elapsedMs),
      tokPerSec,
      clampedToMaxCtx: clamped
    })
    if (rawTarget === 4096) cold4k = tokPerSec
    if (rawTarget === 32768) cold32k = tokPerSec
  }

  if (options.longTokens !== undefined && options.longTokens > 0) {
    const safeCap = Math.max(256, maxCtx - 160)
    const effectiveLong = Math.min(options.longTokens, safeCap)
    const clamped = effectiveLong < options.longTokens
    const wordCount = Math.max(96, Math.round((effectiveLong - 48) / tokensPerWord))
    const spec = generateSplitMix64ColdPrefillPrompt({
      seed: options.seed ^ 0x4c4f_4e47_4354_5821n,
      nonceNs: process.hrtime.bigint(),
      wordCount,
      includeThreeNeedles: true
    })
    const run = await runCompletionsPrefillCall(serverOrigin, spec.prompt, 48, 300_000, fetchImpl)
    const tokPerSec =
      run.ok && run.promptTokens > 0 ? roundTo(run.promptTokens / (run.elapsedMs / 1000), 2) : 0
    const passkeys = spec.passkeys!
    let hits = 0
    const upperOut = run.text.toUpperCase()
    for (const pk of passkeys) {
      if (upperOut.includes(pk.toUpperCase())) hits += 1
    }
    coldLong = tokPerSec
    longHits = hits
    longOk = run.ok && hits === 3
    probes.push({
      targetTokens: options.longTokens,
      actualPromptTokens: run.promptTokens,
      elapsedMs: Math.round(run.elapsedMs),
      tokPerSec,
      clampedToMaxCtx: clamped,
      passkeys,
      passkeyHits: hits,
      passkeyOk: longOk
    })
  }

  return {
    coldPrefill4kTokPerSec: cold4k,
    coldPrefill32kTokPerSec: cold32k,
    ...(coldLong !== undefined ? { coldPrefillLongTokPerSec: coldLong } : {}),
    ...(longHits !== undefined ? { longPasskeyHits: longHits } : {}),
    ...(longOk !== undefined ? { longPasskeyOk: longOk } : {}),
    probes
  }
}

// ---------------------------------------------------------------------------
// 6. Benchmark Queue Serialization Lock (`/tmp/psionic-pq4a-bench.lock`)
// ---------------------------------------------------------------------------

function isPidAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    return code === "EPERM"
  }
}

/**
 * Serializes GPU benchmark processes via an atomic PID-stamped lockfile so two
 * concurrent `/rsi` or manual `bench-pq4a-tps.ts` invocations never contend on the GPU.
 */
export async function withPq4aBenchLock<T>(
  fn: () => Promise<T>,
  options: {
    readonly lockPath?: string | undefined
    readonly timeoutMs?: number | undefined
  } = {}
): Promise<T> {
  const lockPath = options.lockPath ?? DEFAULT_PQ4A_BENCH_LOCK_PATH
  const timeoutMs = options.timeoutMs ?? 120_000
  const deadline = Date.now() + timeoutMs
  const payload = JSON.stringify({
    pid: process.pid,
    host: os.hostname(),
    acquiredAt: new Date().toISOString()
  })

  let acquired = false
  while (!acquired) {
    try {
      const fd = fs.openSync(
        lockPath,
        fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY,
        0o600
      )
      fs.writeSync(fd, `${payload}\n`)
      fs.closeSync(fd)
      acquired = true
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code !== "EEXIST") throw err
      // Reclaim stale lock if owning PID is no longer alive.
      try {
        const raw = fs.readFileSync(lockPath, "utf8")
        const parsed = JSON.parse(raw) as { readonly pid?: number }
        if (typeof parsed.pid === "number" && !isPidAlive(parsed.pid)) {
          fs.unlinkSync(lockPath)
          continue
        }
      } catch {
        // Ignore transient parse race while owner writes lockfile
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out after ${timeoutMs}ms waiting for benchmark lock ${lockPath}`)
      }
      await new Promise((r) => setTimeout(r, 200))
    }
  }

  try {
    return await fn()
  } finally {
    try {
      fs.unlinkSync(lockPath)
    } catch {
      // Ignore cleanup race
    }
  }
}

// ---------------------------------------------------------------------------
// 7. `/server_info` Roofline Ceilings, Zero-Sudo UMA Residency & `/rsi` `THEORY.md` Gate (`SYB-01`, `SYB-02`, `SYB-06`)
// ---------------------------------------------------------------------------

export interface ServerResidencySnapshot {
  readonly gpuResidentBytes?: number | undefined
  readonly hostAnonBytes?: number | undefined
  readonly peakFootprintBytes?: number | undefined
  readonly inFlightRequests?: number | undefined
  readonly draining?: boolean | undefined
  readonly kernelCacheHit?: boolean | undefined
  readonly compileMs?: number | undefined
}

export interface ResidencyCapWatchdogVerdict {
  readonly ok: boolean
  readonly exceeded: boolean
  readonly effectiveFootprintBytes: number
  readonly admittedCapBytes: number
  readonly headroomBytes: number
  readonly flags: ReadonlyArray<BenchSanityFlag>
}

export function parseServerResidencyInfo(payload: unknown): ServerResidencySnapshot | undefined {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined
  const rec = payload as Record<string, unknown>
  const optNonNeg = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined

  const gpuResidentBytes = optNonNeg(rec["gpu_resident_bytes"] ?? rec["gpuResidentBytes"])
  const hostAnonBytes = optNonNeg(rec["host_anon_bytes"] ?? rec["hostAnonBytes"])
  const peakFootprintBytes = optNonNeg(rec["peak_footprint_bytes"] ?? rec["peakFootprintBytes"])
  const rawInFlight = rec["in_flight_requests"] ?? rec["inFlightRequests"] ?? rec["in_flight"]
  const inFlightRequests =
    typeof rawInFlight === "number" && Number.isFinite(rawInFlight) && rawInFlight >= 0
      ? Math.trunc(rawInFlight)
      : undefined
  const draining = typeof rec["draining"] === "boolean" ? rec["draining"] : undefined
  const kernelCacheHit =
    typeof rec["kernel_cache_hit"] === "boolean"
      ? rec["kernel_cache_hit"]
      : typeof rec["kernelCacheHit"] === "boolean"
        ? rec["kernelCacheHit"]
        : undefined
  const compileMs = optNonNeg(rec["compile_ms"] ?? rec["compileMs"])

  if (
    gpuResidentBytes === undefined &&
    hostAnonBytes === undefined &&
    peakFootprintBytes === undefined &&
    inFlightRequests === undefined &&
    draining === undefined &&
    kernelCacheHit === undefined &&
    compileMs === undefined
  ) {
    return undefined
  }

  return {
    ...(gpuResidentBytes !== undefined ? { gpuResidentBytes } : {}),
    ...(hostAnonBytes !== undefined ? { hostAnonBytes } : {}),
    ...(peakFootprintBytes !== undefined ? { peakFootprintBytes } : {}),
    ...(inFlightRequests !== undefined ? { inFlightRequests } : {}),
    ...(draining !== undefined ? { draining } : {}),
    ...(kernelCacheHit !== undefined ? { kernelCacheHit } : {}),
    ...(compileMs !== undefined ? { compileMs } : {})
  }
}

export async function fetchServerResidencyInfo(
  options: {
    readonly baseUrl?: string | undefined
    readonly timeoutMs?: number | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Promise<ServerResidencySnapshot | undefined> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const rawBase = options.baseUrl ?? process.env["PQ4A_BENCH_URL"] ?? "http://127.0.0.1:8093/v1"
  const serverOrigin = rawBase.replace(/\/v1\/?$/, "").replace(/\/+$/, "")
  const timeoutMs = options.timeoutMs ?? 2_000
  for (const suffix of ["/server_info", "/health"] as const) {
    try {
      const res = await fetchImpl(`${serverOrigin}${suffix}`, {
        signal: AbortSignal.timeout(timeoutMs)
      })
      if (!res.ok) continue
      const json = (await res.json()) as unknown
      const parsed = parseServerResidencyInfo(json)
      if (parsed) return parsed
    } catch {
      // try fallback
    }
  }
  return undefined
}

export function evaluateResidencyCapWatchdog(input: {
  readonly residency: ServerResidencySnapshot | undefined
  readonly admittedCapBytes: number
}): ResidencyCapWatchdogVerdict {
  const cap =
    Number.isFinite(input.admittedCapBytes) && input.admittedCapBytes > 0
      ? Math.floor(input.admittedCapBytes)
      : 0
  const r = input.residency
  const combinedLive = (r?.gpuResidentBytes ?? 0) + (r?.hostAnonBytes ?? 0)
  const effectiveFootprintBytes = Math.max(r?.peakFootprintBytes ?? 0, combinedLive)
  const exceeded = cap > 0 && effectiveFootprintBytes > cap
  return {
    ok: !exceeded,
    exceeded,
    effectiveFootprintBytes,
    admittedCapBytes: cap,
    headroomBytes: cap > 0 ? cap - effectiveFootprintBytes : 0,
    flags: exceeded ? ["FOOTPRINT_EXCEEDED"] : []
  }
}

export interface ServerRooflineSnapshot {
  readonly modelId?: string | undefined
  readonly backend?: string | undefined
  readonly maxCtx?: number | undefined
  readonly kernelCacheHit?: boolean | undefined
  readonly compileMs?: number | undefined
  readonly gpuResidentBytes?: number | undefined
  readonly hostAnonBytes?: number | undefined
  readonly peakFootprintBytes?: number | undefined
  readonly inFlightRequests?: number | undefined
  readonly draining?: boolean | undefined
  readonly source: string
  readonly gemmSource: string
  readonly bandwidthGbs: number
  readonly peakTflops4k: number
  readonly sustainedTflops8k: number
  readonly c1StepBytes: number
  readonly verifyBytes: number
  readonly draftBytes: number
  readonly ceilingC1TokPerSec: number
  readonly ceilingCnTokPerSec: number
  readonly ceilingPrefill4kTokPerSec: number
  readonly ceilingPrefill32kTokPerSec: number
  readonly maxFullCtxSlots: number
  readonly lastObservedC1TokPerSec: number
  readonly pctOfC1Ceiling: number
}

export function parseServerRooflineInfo(payload: unknown): ServerRooflineSnapshot | undefined {
  if (!payload || typeof payload !== "object") return undefined
  const root = payload as Record<string, unknown>
  const rf = root["roofline"]
  if (!rf || typeof rf !== "object") return undefined
  const r = rf as Record<string, unknown>
  const num = (v: unknown, fallback: number = 0): number =>
    typeof v === "number" && Number.isFinite(v) ? v : fallback

  const ceilingC1 = num(r["ceiling_c1_tok_s"])
  if (ceilingC1 <= 0) return undefined

  const capObj =
    root["capacities"] && typeof root["capacities"] === "object"
      ? (root["capacities"] as Record<string, unknown>)
      : undefined
  const dgsObj =
    root["default_generation_settings"] && typeof root["default_generation_settings"] === "object"
      ? (root["default_generation_settings"] as Record<string, unknown>)
      : undefined
  const maxCtx = num(capObj?.["max_ctx"], num(dgsObj?.["max_ctx"], num(dgsObj?.["n_ctx"], 0)))
  const residency = parseServerResidencyInfo(root)
  const kernelCacheHit =
    residency?.kernelCacheHit ??
    (typeof root["kernel_cache_hit"] === "boolean" ? root["kernel_cache_hit"] : undefined)

  return {
    ...(typeof root["model_id"] === "string" ? { modelId: root["model_id"] } : {}),
    ...(typeof root["backend"] === "string" ? { backend: root["backend"] } : {}),
    ...(maxCtx > 0 ? { maxCtx } : {}),
    ...(kernelCacheHit !== undefined ? { kernelCacheHit } : {}),
    ...(residency?.compileMs !== undefined ? { compileMs: residency.compileMs } : {}),
    ...(residency?.gpuResidentBytes !== undefined
      ? { gpuResidentBytes: residency.gpuResidentBytes }
      : {}),
    ...(residency?.hostAnonBytes !== undefined ? { hostAnonBytes: residency.hostAnonBytes } : {}),
    ...(residency?.peakFootprintBytes !== undefined
      ? { peakFootprintBytes: residency.peakFootprintBytes }
      : {}),
    ...(residency?.inFlightRequests !== undefined
      ? { inFlightRequests: residency.inFlightRequests }
      : {}),
    ...(residency?.draining !== undefined ? { draining: residency.draining } : {}),
    source: typeof r["source"] === "string" ? r["source"] : "unknown",
    gemmSource: typeof r["gemm_source"] === "string" ? r["gemm_source"] : "unknown",
    bandwidthGbs: num(r["bandwidth_gbs"]),
    peakTflops4k: num(r["peak_tflops_4k"]),
    sustainedTflops8k: num(r["sustained_tflops_8k"], num(r["sustained_tflops"])),
    c1StepBytes: num(r["c1_step_bytes"], num(r["step_bytes"])),
    verifyBytes: num(r["verify_bytes"]),
    draftBytes: num(r["draft_bytes"]),
    ceilingC1TokPerSec: ceilingC1,
    ceilingCnTokPerSec: num(r["ceiling_cN_tok_s"]),
    ceilingPrefill4kTokPerSec: num(r["ceiling_prefill_4k_tok_s"]),
    ceilingPrefill32kTokPerSec: num(r["ceiling_prefill_32k_tok_s"]),
    maxFullCtxSlots: num(r["max_full_ctx_slots"], 1),
    lastObservedC1TokPerSec: num(r["last_c1_tok_s"]),
    pctOfC1Ceiling: num(r["pct_of_c1_ceiling"], num(r["pct_of_ceiling"]))
  }
}

export async function fetchServerRooflineInfo(
  options: {
    readonly baseUrl?: string | undefined
    readonly timeoutMs?: number | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Promise<ServerRooflineSnapshot | undefined> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const rawBase = options.baseUrl ?? process.env["PQ4A_BENCH_URL"] ?? "http://127.0.0.1:8093/v1"
  const serverOrigin = rawBase.replace(/\/v1\/?$/, "").replace(/\/+$/, "")
  const timeoutMs = options.timeoutMs ?? 2_500
  try {
    const res = await fetchImpl(`${serverOrigin}/server_info`, {
      signal: AbortSignal.timeout(timeoutMs)
    })
    if (!res.ok) return undefined
    const json = (await res.json()) as unknown
    return parseServerRooflineInfo(json)
  } catch {
    return undefined
  }
}

export function computePctOfPracticalCeiling(
  observedTokPerSec: number,
  ceilingTokPerSec: number | undefined
): number {
  if (
    ceilingTokPerSec === undefined ||
    !Number.isFinite(ceilingTokPerSec) ||
    ceilingTokPerSec <= 0 ||
    !Number.isFinite(observedTokPerSec) ||
    observedTokPerSec <= 0
  ) {
    return 0
  }
  return roundTo((observedTokPerSec / ceilingTokPerSec) * 100, 1)
}

/**
 * Extracts explicit throughput stretch goals (e.g. "reach 260 tok/s", "target 300 tps")
 * from an `/rsi` objective string so targets exceeding `100%` of physics are flagged upfront.
 */
export function extractStretchTargetTokPerSec(objective: string):
  | {
      readonly targetTokPerSec: number
      readonly metricKind: "prefill" | "decode"
    }
  | undefined {
  const lower = objective.toLowerCase()
  const metricKind: "prefill" | "decode" = lower.includes("prefill") ? "prefill" : "decode"
  // Match "from X to Y tok/s" or "-> Y tok/s" first, otherwise highest stated "<num> tok/s | tps | tokens/s".
  const arrowMatch =
    /(?:to|->|→|target|reach|exceed|hit)\s*(\d+(?:\.\d+)?)\s*(?:tok\/s|tokens\/s|toks\/s|tps)\b/i.exec(
      objective
    )
  if (arrowMatch?.[1]) {
    const val = Number.parseFloat(arrowMatch[1])
    if (Number.isFinite(val) && val > 0) {
      return { targetTokPerSec: val, metricKind }
    }
  }
  const allMatches = Array.from(
    objective.matchAll(/(\d+(?:\.\d+)?)\s*(?:tok\/s|tokens\/s|toks\/s|tps)\b/gi)
  )
  let best = 0
  for (const m of allMatches) {
    const val = Number.parseFloat(m[1] ?? "")
    if (Number.isFinite(val) && val > best) best = val
  }
  return best > 0 ? { targetTokPerSec: best, metricKind } : undefined
}

export interface InferenceTheoryGateReport {
  readonly markdown: string
  readonly pctOfPracticalCeiling: number
  readonly relevantCeilingTokPerSec?: number | undefined
  readonly stretchTargetTokPerSec?: number | undefined
  readonly stretchPctOfCeiling?: number | undefined
  readonly exceedsPhysicsCeiling: boolean
  readonly warning?: string | undefined
}

export function buildInferenceTheoryReport(input: {
  readonly loopId: string
  readonly objective: string
  readonly benchmarkCmd?: string | undefined
  readonly roofline?: ServerRooflineSnapshot | undefined
  readonly observedDecodeTokPerSec?: number | undefined
}): InferenceTheoryGateReport {
  const rf = input.roofline
  const stretch = extractStretchTargetTokPerSec(input.objective)
  const observedDecode =
    input.observedDecodeTokPerSec !== undefined && input.observedDecodeTokPerSec > 0
      ? input.observedDecodeTokPerSec
      : (rf?.lastObservedC1TokPerSec ?? 0)

  const relevantCeiling = rf
    ? stretch?.metricKind === "prefill"
      ? rf.ceilingPrefill4kTokPerSec
      : rf.ceilingC1TokPerSec
    : undefined

  const pctOfPracticalCeiling = computePctOfPracticalCeiling(observedDecode, rf?.ceilingC1TokPerSec)
  const stretchPct =
    stretch && relevantCeiling && relevantCeiling > 0
      ? roundTo((stretch.targetTokPerSec / relevantCeiling) * 100, 1)
      : undefined
  const exceedsPhysicsCeiling = stretchPct !== undefined && stretchPct > 100

  const warning = exceedsPhysicsCeiling
    ? `PHYSICS_CEILING_EXCEEDED: Objective requests ${stretch!.targetTokPerSec} tok/s (${stretch!.metricKind}), which is ${stretchPct}% (> 100%) of the measured hardware roofline ceiling (${relevantCeiling} tok/s). Revise target or change quant/drafter/hardware tier.`
    : undefined

  const lines: Array<string> = [
    `# THEORY.md — Roofline & Practical Ceiling Analysis (\`${input.loopId}\`)`,
    "",
    `- **Objective:** ${input.objective}`,
    ...(input.benchmarkCmd ? [`- **Benchmark Command:** \`${input.benchmarkCmd}\``] : []),
    ""
  ]

  if (warning) {
    lines.push(`> [!WARNING]`)
    lines.push(`> **${warning}**`)
    lines.push("")
  }

  if (rf) {
    lines.push("## Measured Hardware & Checkpoint Roofline (`GET /server_info`)")
    lines.push("")
    lines.push(
      `- **Model / Backend:** \`${rf.modelId ?? "local/pq4a"}\` on \`${rf.backend ?? "psionic"}\` (probe source: \`${rf.source}\`, GEMM: \`${rf.gemmSource}\`)`
    )
    lines.push(`- **Measured Copy Bandwidth:** \`${rf.bandwidthGbs.toFixed(2)} GB/s\``)
    lines.push(
      `- **Measured FP16 GEMM Throughput:** \`${rf.peakTflops4k.toFixed(2)} TFLOP/s\` peak (\`4096^3\`), \`${rf.sustainedTflops8k.toFixed(2)} TFLOP/s\` sustained (\`8192^3\`)`
    )
    lines.push(
      `- **Single-Stream Step Bytes (\`c1\`):** \`${(rf.c1StepBytes / 1e6).toFixed(1)} MB\` (verify: \`${(rf.verifyBytes / 1e6).toFixed(1)} MB\`, draft: \`${(rf.draftBytes / 1e6).toFixed(1)} MB\`)`
    )
    lines.push(
      `- **Practical \`c1\` Decode Ceiling:** \`${rf.ceilingC1TokPerSec.toFixed(2)} tok/s\``
    )
    lines.push(
      `- **Practical \`cN\` Aggregate Ceiling:** \`${rf.ceilingCnTokPerSec.toFixed(2)} tok/s\``
    )
    lines.push(
      `- **Practical Cold Prefill Ceilings:** \`4K\`: \`${rf.ceilingPrefill4kTokPerSec} tok/s\` · \`32K\`: \`${rf.ceilingPrefill32kTokPerSec} tok/s\``
    )
    lines.push(`- **Max Full-Context Hybrid Slots:** \`${rf.maxFullCtxSlots}\``)
    if (
      rf.gpuResidentBytes !== undefined ||
      rf.hostAnonBytes !== undefined ||
      rf.peakFootprintBytes !== undefined
    ) {
      const gib = 1024 ** 3
      const resParts: Array<string> = []
      if (rf.gpuResidentBytes !== undefined) {
        resParts.push(`gpu \`${(rf.gpuResidentBytes / gib).toFixed(2)} GiB\``)
      }
      if (rf.hostAnonBytes !== undefined) {
        resParts.push(`host anon \`${(rf.hostAnonBytes / gib).toFixed(2)} GiB\``)
      }
      if (rf.peakFootprintBytes !== undefined) {
        resParts.push(`peak \`${(rf.peakFootprintBytes / gib).toFixed(2)} GiB\``)
      }
      lines.push(`- **Self-Reported UMA Residency:** ${resParts.join(" · ")}`)
    }
    lines.push(
      `- **Current Observed vs Practical Ceiling:** \`${observedDecode.toFixed(2)} tok/s\` (**\`${pctOfPracticalCeiling.toFixed(1)}%\` of \`c1\` ceiling**)`
    )
    if (stretch && stretchPct !== undefined) {
      lines.push(
        `- **Requested Stretch Target:** \`${stretch.targetTokPerSec} tok/s\` (${stretch.metricKind}) = **\`${stretchPct.toFixed(1)}%\` of ceiling**${exceedsPhysicsCeiling ? " (**IMPOSSIBLE WITHOUT CHANGING WEIGHT BYTES / DRAFTER ACCEPTANCE**)" : ""}`
      )
    }
  } else {
    lines.push("## Roofline Status")
    lines.push("")
    lines.push(
      "- Live `/server_info` roofline telemetry was not reachable before Shift 1. Run `psionic-qwen4-serve --probe-roofline --json` or boot `psionic-qwen4-serve` on `127.0.0.1:8093` and refresh `THEORY.md` before promoting any Challenger."
    )
  }

  lines.push("")
  lines.push("## Measurement & Promotion Discipline (`SYB-01` / `SYB-02`)")
  lines.push("")
  lines.push(
    "1. Never trust `N = 1` means: require `--reps 6` `P50` medians and serialized interleaved `ctl -> cand -> ctl` (`cand > max(ctl_pre, ctl_post)` and `<= 3.0%` secondary regression)."
  )
  lines.push(
    "2. Compute decode strictly from server `usage` stats `(outputTokens - 1) / (t_last - t_first)`, report cold SplitMix64 `4K/32K` prefill separately from warm `prewarmPrefix()`, and reject `LOOP`, `ON_BATTERY`, or `ENV_DRIFT` runs."
  )
  lines.push("")

  return {
    markdown: `${lines.join("\n")}\n`,
    pctOfPracticalCeiling,
    ...(relevantCeiling !== undefined ? { relevantCeilingTokPerSec: relevantCeiling } : {}),
    ...(stretch ? { stretchTargetTokPerSec: stretch.targetTokPerSec } : {}),
    ...(stretchPct !== undefined ? { stretchPctOfCeiling: stretchPct } : {}),
    exceedsPhysicsCeiling,
    ...(warning ? { warning } : {})
  }
}
