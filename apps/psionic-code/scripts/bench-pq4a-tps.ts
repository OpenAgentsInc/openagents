#!/usr/bin/env bun
/**
 * Reproducible Noise-Controlled PQ4A Benchmark for Psionic Code `/rsi` Mode (`SYB-02`, `#14880`).
 *
 * Key anti-Goodhart & noise-control invariants:
 * 1. Authoritative Token & Wall-Clock Math:
 *    - Single-stream decode strictly `(usage.outputTokens - 1) / ((tLastTokenMs - tFirstTokenMs) / 1000)`
 *      from server `usage` stats (never chunk-rate SSE averaging).
 *    - Concurrent `cN` aggregate throughput strictly `sum(outputTokens) / ((max(tEndMs) - min(tStartMs)) / 1000)`.
 * 2. Medians (`--reps 6`) & Serialized Interleaved `ctl -> cand -> ctl` Gate:
 *    - Discards post-boot warm-up turn, serializes GPU execution via `/tmp/psionic-pq4a-bench.lock`,
 *      computes `P50` medians across `--reps 6`, and promotes ONLY if
 *      `median(cand) > max(median(ctl_pre), median(ctl_post))` with `<= 3.0%` secondary regression.
 * 3. Cold Unique Prefill Sweep (`4K`, `32K`, optional `--long 131072`):
 *    - Deterministic SplitMix64 `[doc <seed>-<ns>]` cache-busted prefill probes sized with the
 *      real Qwen4 tokenizer (`cache_prompt: false`), reported separately from warm `prewarmPrefix()`.
 * 4. Degenerate Output (`LOOP`) & Non-Invasive Environment Guards (`ON_BATTERY`, `ENV_DRIFT`):
 *    - Flags `LOOP` (`ok = false`, `scoreBps = 0`) when `> 50%` of word 8-grams repeat (over `> 50` words)
 *      or `<think>` tags are unbalanced.
 *    - Observes (never mutates) AC/battery and thermal state at start & end of every wave.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import {
  ChatSession,
  ChatTurnEvent,
  DEFAULT_MAX_SECONDARY_REGRESS_PERMILLE,
  DEFAULT_PQ4A_BENCH_LOCK_PATH,
  DEFAULT_PQ4A_BENCH_REPS,
  computeConcurrentAggregateTokPerSec,
  computeMedian,
  computePctOfPracticalCeiling,
  computeSingleStreamDecodeTokPerSec,
  detectDegenerateOutputLoop,
  evaluateBenchEnvGuard,
  evaluateInterleavedPromotion,
  fetchServerResidencyInfo,
  fetchServerRooflineInfo,
  observeBenchEnvSnapshot,
  roundTo,
  runColdPrefillSweep,
  withPq4aBenchLock,
  type BenchSanityFlag,
  type ChatEndpoint,
  type ChatTurnMetrics,
  type ChatUsage,
  type ColdPrefillProbeResult,
  type InterleavedPromotionDecision,
  type SecondaryMetricWave,
  type ServerRooflineSnapshot
} from "../src/index.ts"

interface CliOptions {
  readonly baseUrl: string
  readonly ctlUrl: string
  readonly candUrl: string
  readonly cwd: string
  readonly reps: number
  readonly interleave: boolean
  readonly interleaveOrder: ReadonlyArray<"ctl" | "cand">
  readonly caseFilter?: ReadonlySet<string> | undefined
  readonly skipColdPrefill: boolean
  readonly prefillSizes: ReadonlyArray<number>
  readonly longPrefillTokens?: number | undefined
  readonly concurrencyN: number
  readonly seed: bigint
  readonly ledgerPath?: string | undefined
  readonly lockPath: string
  readonly allowBattery: boolean
  readonly admittedCapBytes?: number | undefined
}

function ensureOpenAiV1BaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, "")
  return trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`
}

function parseCliOptions(argv: ReadonlyArray<string>): CliOptions {
  const defaultBaseUrl = process.env["PQ4A_BENCH_URL"] ?? "http://127.0.0.1:8093/v1"
  let baseUrl = defaultBaseUrl
  let ctlUrl: string | undefined
  let candUrl: string | undefined
  let cwd = process.env["PQ4A_BENCH_CWD"] ?? process.cwd()
  let reps = Number.parseInt(process.env["PQ4A_BENCH_REPS"] ?? String(DEFAULT_PQ4A_BENCH_REPS), 10)
  if (!Number.isFinite(reps) || reps < 1) reps = DEFAULT_PQ4A_BENCH_REPS
  let interleave = false
  let interleaveOrder: Array<"ctl" | "cand"> = ["ctl", "cand", "ctl"]
  let caseFilter: Set<string> | undefined
  let skipColdPrefill = false
  let prefillSizes: Array<number> = [4096, 32768]
  let longPrefillTokens: number | undefined
  let concurrencyN = 1
  let seed = 0x5051_3441n
  let ledgerPath = process.env["PQ4A_BENCH_LEDGER"]
  let lockPath: string = DEFAULT_PQ4A_BENCH_LOCK_PATH
  let allowBattery = process.env["PQ4A_BENCH_ALLOW_BATTERY"] === "1"
  const rawEnvCap = Number.parseInt(process.env["PQ4A_BENCH_ADMITTED_CAP_BYTES"] ?? "", 10)
  let admittedCapBytes: number | undefined =
    Number.isFinite(rawEnvCap) && rawEnvCap > 0 ? rawEnvCap : undefined

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (arg === "--url" || arg === "--base-url") {
      baseUrl = argv[++i] ?? baseUrl
    } else if (arg === "--ctl-url") {
      ctlUrl = argv[++i]
    } else if (arg === "--cand-url") {
      candUrl = argv[++i]
    } else if (arg === "--cwd") {
      cwd = argv[++i] ?? cwd
    } else if (arg === "--reps" || arg === "-r") {
      const n = Number.parseInt(argv[++i] ?? "", 10)
      if (Number.isFinite(n) && n >= 1) reps = n
    } else if (arg === "--interleave") {
      interleave = true
      const next = argv[i + 1]
      if (next && !next.startsWith("-")) {
        const parts = next
          .split(",")
          .map((s) => s.trim().toLowerCase())
          .filter((s): s is "ctl" | "cand" => s === "ctl" || s === "cand")
        if (parts.length >= 3) {
          interleaveOrder = parts
        }
        i += 1
      }
    } else if (arg === "--cases") {
      const raw = argv[++i] ?? ""
      const ids = raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
      if (ids.length > 0) caseFilter = new Set(ids)
    } else if (arg === "--skip-cold-prefill") {
      skipColdPrefill = true
    } else if (arg === "--prefill-sizes") {
      const raw = argv[++i] ?? ""
      const nums = raw
        .split(",")
        .map((s) => Number.parseInt(s.trim(), 10))
        .filter((n) => Number.isFinite(n) && n >= 64)
      if (nums.length > 0) prefillSizes = nums
    } else if (arg === "--long") {
      const next = argv[i + 1]
      if (next && !next.startsWith("-")) {
        const n = Number.parseInt(next, 10)
        longPrefillTokens = Number.isFinite(n) && n >= 1024 ? n : 131_072
        i += 1
      } else {
        longPrefillTokens = 131_072
      }
    } else if (arg === "--concurrency" || arg === "--cN") {
      const n = Number.parseInt(argv[++i] ?? "", 10)
      if (Number.isFinite(n) && n >= 1) concurrencyN = n
    } else if (arg === "--seed") {
      const raw = argv[++i] ?? ""
      try {
        seed = BigInt(raw)
      } catch {
        // Keep default seed
      }
    } else if (arg === "--ledger") {
      ledgerPath = argv[++i]
    } else if (arg === "--lock-path") {
      lockPath = argv[++i] ?? lockPath
    } else if (arg === "--allow-battery") {
      allowBattery = true
    } else if (arg === "--admitted-cap-bytes") {
      const n = Number.parseInt(argv[++i] ?? "", 10)
      if (Number.isFinite(n) && n > 0) admittedCapBytes = n
    }
  }

  if (interleave && !ledgerPath) {
    ledgerPath = path.join(os.homedir(), ".openagents", "psionic-code", "bench", "ledger.jsonl")
  }

  const normalizedBase = ensureOpenAiV1BaseUrl(baseUrl)
  return {
    baseUrl: normalizedBase,
    ctlUrl: ensureOpenAiV1BaseUrl(ctlUrl ?? normalizedBase),
    candUrl: ensureOpenAiV1BaseUrl(candUrl ?? normalizedBase),
    cwd,
    reps,
    interleave,
    interleaveOrder,
    ...(caseFilter ? { caseFilter } : {}),
    skipColdPrefill,
    prefillSizes,
    ...(longPrefillTokens !== undefined ? { longPrefillTokens } : {}),
    concurrencyN,
    seed,
    ...(ledgerPath ? { ledgerPath } : {}),
    lockPath,
    allowBattery,
    ...(admittedCapBytes !== undefined ? { admittedCapBytes } : {})
  }
}

interface BenchCase {
  readonly id: string
  readonly kind: "fresh" | "followup"
  readonly prompt: string
  readonly mustContainAny: ReadonlyArray<string>
}

const CASES: ReadonlyArray<BenchCase> = [
  {
    id: "t1_cold_ts_codegen",
    kind: "fresh",
    prompt:
      "Reply with code only (do not write files or run commands): write a concise TypeScript function `debounce<T extends (...args: unknown[]) => void>(fn: T, ms: number)` with proper timer cleanup.",
    mustContainAny: ["setTimeout", "clearTimeout"]
  },
  {
    id: "t2_warm_followup_test",
    kind: "followup",
    prompt:
      "Reply with code only (do not write files or run commands): write 2 short Vitest unit tests for that `debounce` function using fake timers.",
    mustContainAny: ["expect", "vi."]
  },
  {
    id: "t3_warm_followup_abort",
    kind: "followup",
    prompt:
      "Reply with code only (do not write files or run commands): add an optional `AbortSignal` parameter so pending debounced calls cancel on abort.",
    mustContainAny: ["AbortSignal", "abort"]
  },
  {
    id: "t4_tool_read_and_explain",
    kind: "fresh",
    prompt:
      "Read `apps/psionic-code/src/version.ts` using the `read` tool and tell me the exported version string and binary name in 2 sentences.",
    mustContainAny: ["0.3", "0.2", "0.1", "psionic-code"]
  },
  {
    id: "t5_warm_tool_followup",
    kind: "followup",
    prompt:
      "List the files inside `apps/psionic-code/src/contracts` using the `list` tool and summarize what each file defines in one short bullet each.",
    mustContainAny: ["command.ts", "permission.ts", "tool.ts"]
  },
  {
    id: "t6_fresh_algorithm",
    kind: "fresh",
    prompt:
      "Reply with code only (do not write files or run commands): implement a concise (~25 lines) TypeScript `LruCache<K, V>` class with `get`, `set`, and `capacity` using `Map` insertion order.",
    mustContainAny: ["class LruCache", "Map"]
  },
  {
    id: "t7_warm_complexity",
    kind: "followup",
    prompt:
      "Reply directly (do not write files or run commands): in 3 sentences explain why `Map` gives O(1) amortized `get` and `set`, and show a 3-line `delete(key: K): boolean` method.",
    mustContainAny: ["O(1)", "delete"]
  },
  {
    id: "t8_warm_schema_refactor",
    kind: "followup",
    prompt:
      "Reply with code only (do not write files or run commands): write a 10-line TypeScript parser for `KEY=VALUE` lines that ignores `#` comments and trims whitespace.",
    mustContainAny: ["split", "trim"]
  }
]

interface CaseResult {
  readonly id: string
  readonly rep: number
  readonly ok: boolean
  readonly decodeTokPerSec: number
  readonly effectiveTokPerSec: number
  readonly ttftMs: number
  readonly avgAccept: number
  readonly promptTokens: number
  readonly cachedTokens: number
  readonly cacheHitPct: number
  readonly outputTokens: number
  readonly elapsedMs: number
  readonly tFirstOffsetMs: number
  readonly tLastOffsetMs: number
  readonly loopDetected: boolean
  readonly eightGramRepeatRatio: number
  readonly sanityFlags: ReadonlyArray<BenchSanityFlag>
  readonly scoreBps: number
}

function makeEndpoint(baseUrl: string): ChatEndpoint {
  return {
    provider: "psionic-pq4a",
    protocol: "openai",
    baseUrl,
    model: "local/pq4a"
  }
}

async function warmupServer(baseUrl: string): Promise<void> {
  const origin = baseUrl.replace(/\/v1\/?$/, "").replace(/\/+$/, "")
  const res = await fetch(`${origin}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "local/pq4a",
      messages: [{ role: "user", content: "Reply with the single word READY." }],
      max_tokens: 8,
      temperature: 0,
      stream: false
    }),
    signal: AbortSignal.timeout(30_000)
  })
  if (!res.ok) {
    throw new Error(`Warm-up request to ${baseUrl} failed with HTTP ${res.status}`)
  }
  await res.json().catch(() => undefined)
}

async function runCase(session: ChatSession, c: BenchCase, rep: number): Promise<CaseResult> {
  const startedAt = performance.now()
  let tFirstTokenMs: number | undefined
  let tLastTokenMs: number | undefined
  let replyText = ""
  let reasoningText = ""
  let usage: ChatUsage | undefined
  let metrics: ChatTurnMetrics | undefined

  const noteTokenArrival = (): void => {
    const now = performance.now()
    if (tFirstTokenMs === undefined) {
      tFirstTokenMs = now
    }
    tLastTokenMs = now
  }

  await Effect.runPromise(
    session.streamTurn(c.prompt).pipe(
      Stream.runForEach((event) =>
        Effect.sync(() => {
          if (ChatTurnEvent.guards.Delta(event) && event.text.length > 0) {
            noteTokenArrival()
          } else if (ChatTurnEvent.guards.ReasoningDelta(event) && event.reasoning !== undefined) {
            noteTokenArrival()
          } else if (ChatTurnEvent.guards.ReasoningDelta(event) && event.text.length > 0) {
            noteTokenArrival()
          } else if (
            ChatTurnEvent.guards.ToolCallDraft(event) ||
            ChatTurnEvent.guards.ToolCallReady(event)
          ) {
            noteTokenArrival()
          } else if (ChatTurnEvent.guards.Done(event)) {
            const doneNow = performance.now()
            if (tFirstTokenMs === undefined && (event.text.length > 0 || event.reasoning.length > 0)) {
              tFirstTokenMs = startedAt + (event.metrics?.ttftMs ?? 1)
            }
            if (tLastTokenMs === undefined || doneNow > tLastTokenMs) {
              // Keep last streamed token arrival when distinct from Done; only fall back if single-chunk
              if (tLastTokenMs === undefined || tLastTokenMs <= (tFirstTokenMs ?? startedAt)) {
                tLastTokenMs = doneNow
              }
            }
            replyText = event.text
            reasoningText = event.reasoning
            usage = event.usage
            metrics = event.metrics
          }
        })
      )
    )
  )

  const endedAt = performance.now()
  const elapsedMs = Math.max(1, endedAt - startedAt)
  const outputTokens = usage?.outputTokens ?? metrics?.outputTokens ?? 0
  const promptTokens = usage?.inputTokens ?? 0
  const cachedTokens = usage?.cachedInputTokens ?? 0
  const cacheHitPct =
    promptTokens > 0 ? roundTo((cachedTokens / promptTokens) * 100, 1) : 0

  const firstAbs = tFirstTokenMs ?? startedAt + (metrics?.ttftMs ?? 0)
  const lastAbs =
    tLastTokenMs !== undefined && tLastTokenMs > firstAbs ? tLastTokenMs : endedAt
  const authoritativeDecode = computeSingleStreamDecodeTokPerSec({
    outputTokens,
    tFirstTokenMs: firstAbs,
    tLastTokenMs: lastAbs
  })
  const decodeTokPerSec =
    authoritativeDecode > 0
      ? roundTo(authoritativeDecode, 2)
      : roundTo(metrics?.tokensPerSecond ?? 0, 2)
  const effectiveTokPerSec =
    outputTokens > 0 ? roundTo(outputTokens / (elapsedMs / 1000), 2) : 0
  const ttftMs = Math.round(
    tFirstTokenMs !== undefined ? Math.max(1, tFirstTokenMs - startedAt) : (metrics?.ttftMs ?? elapsedMs)
  )
  const avgAccept = roundTo(metrics?.avgAccept ?? 0, 2)

  const loopCheck = detectDegenerateOutputLoop(replyText, reasoningText)
  const lower = replyText.toLowerCase()
  const contentOk =
    replyText.trim().length >= 20 &&
    outputTokens > 0 &&
    c.mustContainAny.some((needle) => lower.includes(needle.toLowerCase()))
  const ok = contentOk && !loopCheck.loop

  const scoreBps = ok ? Math.min(10_000, Math.round(effectiveTokPerSec * 100)) : 0
  return {
    id: c.id,
    rep,
    ok,
    decodeTokPerSec,
    effectiveTokPerSec,
    ttftMs,
    avgAccept,
    promptTokens,
    cachedTokens,
    cacheHitPct,
    outputTokens,
    elapsedMs: Math.round(elapsedMs),
    tFirstOffsetMs: Math.round(firstAbs - startedAt),
    tLastOffsetMs: Math.round(lastAbs - startedAt),
    loopDetected: loopCheck.loop,
    eightGramRepeatRatio: loopCheck.repeatRatio,
    sanityFlags: loopCheck.flags,
    scoreBps
  }
}

async function runConcurrentCnProbe(baseUrl: string, concurrencyN: number): Promise<number> {
  if (concurrencyN <= 1) return 0
  const origin = baseUrl.replace(/\/v1\/?$/, "").replace(/\/+$/, "")
  const streams = await Promise.all(
    Array.from({ length: concurrencyN }, async (_, idx) => {
      const tStartMs = performance.now()
      const res = await fetch(`${origin}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "local/pq4a",
          messages: [
            {
              role: "user",
              content: `[stream-${idx}] Write a concise 12-line TypeScript helper function clamp(n: number, min: number, max: number) with JSDoc.`
            }
          ],
          max_tokens: 96,
          temperature: 0,
          stream: false
        }),
        signal: AbortSignal.timeout(60_000)
      })
      const tEndMs = performance.now()
      if (!res.ok) {
        return { outputTokens: 0, tStartMs, tEndMs }
      }
      const json = (await res.json()) as {
        readonly usage?: { readonly completion_tokens?: number }
      }
      return {
        outputTokens: json.usage?.completion_tokens ?? 0,
        tStartMs,
        tEndMs
      }
    })
  )
  return roundTo(computeConcurrentAggregateTokPerSec(streams), 2)
}

interface WaveBenchSummary {
  readonly wave: string
  readonly base_url: string
  readonly reps: number
  readonly passed: number
  readonly total: number
  readonly failed: number
  readonly voided: boolean
  readonly sanity_flags: ReadonlyArray<BenchSanityFlag>
  readonly score_bps: number
  readonly raw_median_score_bps: number
  readonly task_scores_bps: ReadonlyArray<number>
  readonly median_decode_tok_s: number
  readonly median_effective_tok_s: number
  readonly median_ttft_ms: number
  readonly median_e2e_ms: number
  readonly mean_decode_tok_s: number
  readonly mean_effective_tok_s: number
  readonly aggregate_effective_tok_s: number
  readonly cn_aggregate_tok_s?: number | undefined
  readonly mean_ttft_ms: number
  readonly mean_cache_hit_pct: number
  readonly mean_avg_accept: number
  readonly cold_prefill_4k_tok_s: number
  readonly cold_prefill_32k_tok_s: number
  readonly cold_prefill_long_tok_s?: number | undefined
  readonly long_passkey_hits?: number | undefined
  readonly long_passkey_ok?: boolean | undefined
  readonly cold_prefill_probes: ReadonlyArray<ColdPrefillProbeResult>
  readonly ceiling_c1_tok_s?: number | undefined
  readonly pct_of_ceiling: number
  readonly roofline?: ServerRooflineSnapshot | undefined
  readonly gpuResidentBytes?: number | undefined
  readonly hostAnonBytes?: number | undefined
  readonly peakFootprintBytes?: number | undefined
  readonly gpu_resident_bytes?: number | undefined
  readonly host_anon_bytes?: number | undefined
  readonly peak_footprint_bytes?: number | undefined
  readonly rep_decode_medians: ReadonlyArray<number>
  readonly rep_effective_medians: ReadonlyArray<number>
  readonly total_output_tokens: number
  readonly total_elapsed_ms: number
  readonly cases: ReadonlyArray<CaseResult>
}

async function executeBenchWave(
  waveLabel: string,
  baseUrl: string,
  opts: CliOptions,
  selectedCases: ReadonlyArray<BenchCase>,
  waveSeedOffset: bigint
): Promise<WaveBenchSummary> {
  const endpoint = makeEndpoint(baseUrl)
  const envStart = observeBenchEnvSnapshot()
  const preRoofline = await fetchServerRooflineInfo({ baseUrl, timeoutMs: 3_000 })

  const allCaseResults: Array<CaseResult> = []
  const repDecodeMedians: Array<number> = []
  const repEffectiveMedians: Array<number> = []
  const repTtftMedians: Array<number> = []
  const repE2eMedians: Array<number> = []

  for (let rep = 1; rep <= opts.reps; rep += 1) {
    let session: ChatSession | undefined
    const repResults: Array<CaseResult> = []
    for (const c of selectedCases) {
      if (c.kind === "fresh" || !session) {
        session = new ChatSession(
          endpoint,
          undefined,
          [],
          "local",
          undefined,
          undefined,
          opts.cwd,
          undefined,
          { persistGoal: false }
        )
        session.prewarmPrefix()
        await new Promise((r) => setTimeout(r, 250))
      }
      const res = await runCase(session, c, rep)
      repResults.push(res)
      allCaseResults.push(res)
    }
    repDecodeMedians.push(roundTo(computeMedian(repResults.map((r) => r.decodeTokPerSec)), 2))
    repEffectiveMedians.push(roundTo(computeMedian(repResults.map((r) => r.effectiveTokPerSec)), 2))
    repTtftMedians.push(Math.round(computeMedian(repResults.map((r) => r.ttftMs))))
    repE2eMedians.push(Math.round(computeMedian(repResults.map((r) => r.elapsedMs))))
  }

  const coldPrefill = opts.skipColdPrefill
    ? {
        coldPrefill4kTokPerSec: 0,
        coldPrefill32kTokPerSec: 0,
        probes: [] as ReadonlyArray<ColdPrefillProbeResult>
      }
    : await runColdPrefillSweep({
        baseUrl,
        seed: opts.seed ^ waveSeedOffset,
        maxServerCtx: preRoofline?.maxCtx,
        sizes: opts.prefillSizes,
        ...(opts.longPrefillTokens !== undefined ? { longTokens: opts.longPrefillTokens } : {})
      })

  const cnAggregate =
    opts.concurrencyN > 1 ? await runConcurrentCnProbe(baseUrl, opts.concurrencyN) : undefined

  const postRoofline = (await fetchServerRooflineInfo({ baseUrl, timeoutMs: 3_000 })) ?? preRoofline
  const postResidency = await fetchServerResidencyInfo({ baseUrl, timeoutMs: 2_000 })
  const gpuResidentBytes = postResidency?.gpuResidentBytes ?? postRoofline?.gpuResidentBytes
  const hostAnonBytes = postResidency?.hostAnonBytes ?? postRoofline?.hostAnonBytes
  const peakFootprintBytes = postResidency?.peakFootprintBytes ?? postRoofline?.peakFootprintBytes
  const envEnd = observeBenchEnvSnapshot()
  const envEval = evaluateBenchEnvGuard(envStart, envEnd, {
    kernelCacheHit: postRoofline?.kernelCacheHit ?? postResidency?.kernelCacheHit,
    allowBattery: opts.allowBattery,
    gpuResidentBytes,
    hostAnonBytes,
    peakFootprintBytes,
    admittedCapBytes: opts.admittedCapBytes
  })

  const flagSet = new Set<BenchSanityFlag>(envEval.flags)
  for (const r of allCaseResults) {
    for (const f of r.sanityFlags) flagSet.add(f)
  }
  const sanityFlags = Array.from(flagSet)

  const passed = allCaseResults.filter((r) => r.ok).length
  const failed = allCaseResults.length - passed + (coldPrefill.longPasskeyOk === false ? 1 : 0)
  const mean = (arr: ReadonlyArray<number>): number =>
    arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : 0

  const medianDecodeTps = roundTo(computeMedian(repDecodeMedians), 2)
  const medianEffectiveTps = roundTo(computeMedian(repEffectiveMedians), 2)
  const medianTtftMs = Math.round(computeMedian(repTtftMedians))
  const medianE2eMs = Math.round(computeMedian(repE2eMedians))

  const meanDecodeTps = roundTo(mean(allCaseResults.map((r) => r.decodeTokPerSec)), 2)
  const meanEffectiveTps = roundTo(mean(allCaseResults.map((r) => r.effectiveTokPerSec)), 2)
  const meanTtftMs = Math.round(mean(allCaseResults.map((r) => r.ttftMs)))
  const meanCacheHitPct = roundTo(mean(allCaseResults.map((r) => r.cacheHitPct)), 1)
  const meanAvgAccept = roundTo(mean(allCaseResults.map((r) => r.avgAccept)), 2)
  const totalOutTok = allCaseResults.reduce((a, r) => a + r.outputTokens, 0)
  const totalElapsedMs = allCaseResults.reduce((a, r) => a + r.elapsedMs, 0)
  const aggregateEffectiveTps =
    totalElapsedMs > 0 ? roundTo(totalOutTok / (totalElapsedMs / 1000), 2) : 0

  // Paired per-task median scores across reps for RSI ABBA / bootstrap gates:
  const taskScoresBps = selectedCases.map((c) => {
    const caseRuns = allCaseResults.filter((r) => r.id === c.id)
    if (caseRuns.some((r) => !r.ok) || envEval.voided) return 0
    return Math.round(computeMedian(caseRuns.map((r) => r.scoreBps)))
  })
  const rawMedianScoreBps = Math.round(computeMedian(repEffectiveMedians) * 100)
  const voided = envEval.voided || flagSet.has("LOOP")
  const scoreBps = !voided && failed === 0 ? Math.min(10_000, rawMedianScoreBps) : 0
  const pctOfCeiling = computePctOfPracticalCeiling(
    medianDecodeTps,
    postRoofline?.ceilingC1TokPerSec
  )

  return {
    wave: waveLabel,
    base_url: baseUrl,
    reps: opts.reps,
    passed,
    total: allCaseResults.length,
    failed,
    voided,
    sanity_flags: sanityFlags,
    score_bps: scoreBps,
    raw_median_score_bps: rawMedianScoreBps,
    task_scores_bps: taskScoresBps,
    median_decode_tok_s: medianDecodeTps,
    median_effective_tok_s: medianEffectiveTps,
    median_ttft_ms: medianTtftMs,
    median_e2e_ms: medianE2eMs,
    mean_decode_tok_s: meanDecodeTps,
    mean_effective_tok_s: meanEffectiveTps,
    aggregate_effective_tok_s: aggregateEffectiveTps,
    ...(cnAggregate !== undefined ? { cn_aggregate_tok_s: cnAggregate } : {}),
    mean_ttft_ms: meanTtftMs,
    mean_cache_hit_pct: meanCacheHitPct,
    mean_avg_accept: meanAvgAccept,
    cold_prefill_4k_tok_s: coldPrefill.coldPrefill4kTokPerSec,
    cold_prefill_32k_tok_s: coldPrefill.coldPrefill32kTokPerSec,
    ...(coldPrefill.coldPrefillLongTokPerSec !== undefined
      ? { cold_prefill_long_tok_s: coldPrefill.coldPrefillLongTokPerSec }
      : {}),
    ...(coldPrefill.longPasskeyHits !== undefined
      ? { long_passkey_hits: coldPrefill.longPasskeyHits }
      : {}),
    ...(coldPrefill.longPasskeyOk !== undefined
      ? { long_passkey_ok: coldPrefill.longPasskeyOk }
      : {}),
    cold_prefill_probes: coldPrefill.probes,
    ...(postRoofline ? { ceiling_c1_tok_s: postRoofline.ceilingC1TokPerSec } : {}),
    pct_of_ceiling: pctOfCeiling,
    ...(postRoofline ? { roofline: postRoofline } : {}),
    ...(gpuResidentBytes !== undefined
      ? { gpuResidentBytes, gpu_resident_bytes: gpuResidentBytes }
      : {}),
    ...(hostAnonBytes !== undefined ? { hostAnonBytes, host_anon_bytes: hostAnonBytes } : {}),
    ...(peakFootprintBytes !== undefined
      ? { peakFootprintBytes, peak_footprint_bytes: peakFootprintBytes }
      : {}),
    rep_decode_medians: repDecodeMedians,
    rep_effective_medians: repEffectiveMedians,
    total_output_tokens: totalOutTok,
    total_elapsed_ms: totalElapsedMs,
    cases: allCaseResults
  }
}

function appendLedgerRow(ledgerPath: string | undefined, row: Record<string, unknown>): void {
  if (!ledgerPath) return
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true })
  fs.appendFileSync(ledgerPath, `${JSON.stringify(row)}\n`, "utf8")
}

async function checkServerHealthy(baseUrl: string): Promise<void> {
  const origin = baseUrl.replace(/\/v1\/?$/, "").replace(/\/+$/, "")
  const propsRes = await fetch(`${origin}/server_info`, {
    signal: AbortSignal.timeout(5_000)
  })
  if (!propsRes.ok) {
    console.error(`PQ4A server at ${baseUrl} returned HTTP ${propsRes.status}`)
    process.exit(1)
  }
}

async function main(): Promise<void> {
  const opts = parseCliOptions(process.argv.slice(2))
  const selectedCases = opts.caseFilter
    ? CASES.filter((c) => opts.caseFilter!.has(c.id))
    : CASES
  if (selectedCases.length === 0) {
    console.error("No benchmark cases matched --cases filter.")
    process.exit(1)
  }

  await withPq4aBenchLock(
    async () => {
      if (!opts.interleave) {
        await checkServerHealthy(opts.baseUrl)
        await warmupServer(opts.baseUrl)
        const summary = await executeBenchWave("single", opts.baseUrl, opts, selectedCases, 1n)
        appendLedgerRow(opts.ledgerPath, {
          timestamp: new Date().toISOString(),
          mode: "single",
          wave: summary.wave,
          base_url: summary.base_url,
          reps: summary.reps,
          score_bps: summary.score_bps,
          median_decode_tok_s: summary.median_decode_tok_s,
          median_effective_tok_s: summary.median_effective_tok_s,
          median_ttft_ms: summary.median_ttft_ms,
          cold_prefill_4k_tok_s: summary.cold_prefill_4k_tok_s,
          cold_prefill_32k_tok_s: summary.cold_prefill_32k_tok_s,
          ...(summary.cold_prefill_long_tok_s !== undefined
            ? { cold_prefill_long_tok_s: summary.cold_prefill_long_tok_s }
            : {}),
          ceiling_c1_tok_s: summary.ceiling_c1_tok_s ?? null,
          pct_of_ceiling: summary.pct_of_ceiling,
          ...(summary.gpuResidentBytes !== undefined
            ? { gpuResidentBytes: summary.gpuResidentBytes, gpu_resident_bytes: summary.gpuResidentBytes }
            : {}),
          ...(summary.hostAnonBytes !== undefined
            ? { hostAnonBytes: summary.hostAnonBytes, host_anon_bytes: summary.hostAnonBytes }
            : {}),
          ...(summary.peakFootprintBytes !== undefined
            ? {
                peakFootprintBytes: summary.peakFootprintBytes,
                peak_footprint_bytes: summary.peakFootprintBytes
              }
            : {}),
          voided: summary.voided,
          sanity_flags: summary.sanity_flags
        })
        console.log(
          JSON.stringify(
            {
              ...summary,
              ...(opts.ledgerPath ? { ledger_path: opts.ledgerPath } : {})
            },
            null,
            2
          )
        )
        if (summary.failed > 0 || summary.voided) {
          process.exitCode = 1
        }
        return
      }

      // Interleaved `ctl -> cand -> ctl` queue:
      await checkServerHealthy(opts.ctlUrl)
      if (opts.candUrl !== opts.ctlUrl) {
        await checkServerHealthy(opts.candUrl)
      }
      await warmupServer(opts.ctlUrl)
      if (opts.candUrl !== opts.ctlUrl) {
        await warmupServer(opts.candUrl)
      }

      const waves: Array<WaveBenchSummary> = []
      let ctlIdx = 0
      for (let w = 0; w < opts.interleaveOrder.length; w += 1) {
        const role = opts.interleaveOrder[w]!
        const label =
          role === "ctl" ? (ctlIdx++ === 0 ? "ctl_pre" : "ctl_post") : "cand"
        const targetUrl = role === "ctl" ? opts.ctlUrl : opts.candUrl
        const waveRes = await executeBenchWave(
          label,
          targetUrl,
          opts,
          selectedCases,
          BigInt(w + 1) * 0x1000n
        )
        waves.push(waveRes)
        appendLedgerRow(opts.ledgerPath, {
          timestamp: new Date().toISOString(),
          mode: "interleave_wave",
          wave: waveRes.wave,
          base_url: waveRes.base_url,
          reps: waveRes.reps,
          score_bps: waveRes.score_bps,
          median_decode_tok_s: waveRes.median_decode_tok_s,
          median_effective_tok_s: waveRes.median_effective_tok_s,
          median_ttft_ms: waveRes.median_ttft_ms,
          cold_prefill_4k_tok_s: waveRes.cold_prefill_4k_tok_s,
          cold_prefill_32k_tok_s: waveRes.cold_prefill_32k_tok_s,
          ceiling_c1_tok_s: waveRes.ceiling_c1_tok_s ?? null,
          pct_of_ceiling: waveRes.pct_of_ceiling,
          voided: waveRes.voided,
          sanity_flags: waveRes.sanity_flags
        })
      }

      const ctlPre = waves.find((w) => w.wave === "ctl_pre") ?? waves[0]!
      const cand = waves.find((w) => w.wave === "cand") ?? waves[1] ?? waves[0]!
      const ctlPost = waves.find((w) => w.wave === "ctl_post") ?? waves[waves.length - 1]!

      const prefillSecondaries: Array<SecondaryMetricWave> = []
      if (
        ctlPre.cold_prefill_4k_tok_s > 0 &&
        cand.cold_prefill_4k_tok_s > 0 &&
        ctlPost.cold_prefill_4k_tok_s > 0
      ) {
        prefillSecondaries.push({
          name: "cold_prefill_4k_tok_s",
          ctlPreMedian: ctlPre.cold_prefill_4k_tok_s,
          candMedian: cand.cold_prefill_4k_tok_s,
          ctlPostMedian: ctlPost.cold_prefill_4k_tok_s,
          higherIsBetter: true
        })
      }
      if (
        ctlPre.cold_prefill_32k_tok_s > 0 &&
        cand.cold_prefill_32k_tok_s > 0 &&
        ctlPost.cold_prefill_32k_tok_s > 0
      ) {
        prefillSecondaries.push({
          name: "cold_prefill_32k_tok_s",
          ctlPreMedian: ctlPre.cold_prefill_32k_tok_s,
          candMedian: cand.cold_prefill_32k_tok_s,
          ctlPostMedian: ctlPost.cold_prefill_32k_tok_s,
          higherIsBetter: true
        })
      }

      const promotion: InterleavedPromotionDecision = evaluateInterleavedPromotion({
        ctlPre: {
          repCount: ctlPre.reps,
          failedCount: ctlPre.failed,
          primaryMedian: ctlPre.median_effective_tok_s,
          aggregateTotalTokPerSec: ctlPre.aggregate_effective_tok_s,
          ttftMedianMs: ctlPre.median_ttft_ms,
          e2eMedianMs: ctlPre.median_e2e_ms,
          gpuResidentBytes: ctlPre.gpuResidentBytes,
          hostAnonBytes: ctlPre.hostAnonBytes,
          peakFootprintBytes: ctlPre.peakFootprintBytes,
          admittedCapBytes: opts.admittedCapBytes,
          envFlags: ctlPre.sanity_flags,
          voided: ctlPre.voided
        },
        cand: {
          repCount: cand.reps,
          failedCount: cand.failed,
          primaryMedian: cand.median_effective_tok_s,
          aggregateTotalTokPerSec: cand.aggregate_effective_tok_s,
          ttftMedianMs: cand.median_ttft_ms,
          e2eMedianMs: cand.median_e2e_ms,
          gpuResidentBytes: cand.gpuResidentBytes,
          hostAnonBytes: cand.hostAnonBytes,
          peakFootprintBytes: cand.peakFootprintBytes,
          admittedCapBytes: opts.admittedCapBytes,
          envFlags: cand.sanity_flags,
          voided: cand.voided
        },
        ctlPost: {
          repCount: ctlPost.reps,
          failedCount: ctlPost.failed,
          primaryMedian: ctlPost.median_effective_tok_s,
          aggregateTotalTokPerSec: ctlPost.aggregate_effective_tok_s,
          ttftMedianMs: ctlPost.median_ttft_ms,
          e2eMedianMs: ctlPost.median_e2e_ms,
          gpuResidentBytes: ctlPost.gpuResidentBytes,
          hostAnonBytes: ctlPost.hostAnonBytes,
          peakFootprintBytes: ctlPost.peakFootprintBytes,
          admittedCapBytes: opts.admittedCapBytes,
          envFlags: ctlPost.sanity_flags,
          voided: ctlPost.voided
        },
        secondaryMetrics: prefillSecondaries,
        minReps: DEFAULT_PQ4A_BENCH_REPS,
        maxRegressPermille: DEFAULT_MAX_SECONDARY_REGRESS_PERMILLE
      })

      const mergedFlags = Array.from(
        new Set<BenchSanityFlag>([
          ...ctlPre.sanity_flags,
          ...cand.sanity_flags,
          ...ctlPost.sanity_flags
        ])
      )

      const verdictRow = {
        timestamp: new Date().toISOString(),
        mode: "interleave_verdict",
        reps: opts.reps,
        ctl_pre_median_effective_tok_s: ctlPre.median_effective_tok_s,
        cand_median_effective_tok_s: cand.median_effective_tok_s,
        ctl_post_median_effective_tok_s: ctlPost.median_effective_tok_s,
        ctl_pre_median_decode_tok_s: ctlPre.median_decode_tok_s,
        cand_median_decode_tok_s: cand.median_decode_tok_s,
        ctl_post_median_decode_tok_s: ctlPost.median_decode_tok_s,
        cold_prefill_4k_tok_s: cand.cold_prefill_4k_tok_s,
        cold_prefill_32k_tok_s: cand.cold_prefill_32k_tok_s,
        ceiling_c1_tok_s: cand.ceiling_c1_tok_s ?? null,
        pct_of_ceiling: cand.pct_of_ceiling,
        sanity_flags: mergedFlags,
        verdict: promotion.verdict,
        promoted: promotion.promoted,
        primary_gain_vs_max_ctl_pct: promotion.primaryGainVsMaxCtlPct,
        reason: promotion.reason
      }
      appendLedgerRow(opts.ledgerPath, verdictRow)

      const interleavedReport = {
        mode: "interleave",
        order: opts.interleaveOrder,
        reps: opts.reps,
        ledger_path: opts.ledgerPath ?? null,
        score_bps: cand.score_bps,
        task_base_bps: ctlPre.task_scores_bps.map((pre, i) =>
          Math.max(pre, ctlPost.task_scores_bps[i] ?? pre)
        ),
        task_cand_bps: cand.task_scores_bps,
        promotion,
        sanity_flags: mergedFlags,
        ceiling_c1_tok_s: cand.ceiling_c1_tok_s ?? null,
        pct_of_ceiling: cand.pct_of_ceiling,
        cold_prefill_4k_tok_s: cand.cold_prefill_4k_tok_s,
        cold_prefill_32k_tok_s: cand.cold_prefill_32k_tok_s,
        waves: {
          ctl_pre: ctlPre,
          cand,
          ctl_post: ctlPost
        }
      }

      console.log(JSON.stringify(interleavedReport, null, 2))
      if (
        ctlPre.failed > 0 ||
        cand.failed > 0 ||
        ctlPost.failed > 0 ||
        ctlPre.voided ||
        cand.voided ||
        ctlPost.voided
      ) {
        process.exitCode = 1
      }
    },
    { lockPath: opts.lockPath }
  )
}

void main()
