#!/usr/bin/env bun
/**
 * Reproducible PQ4A Tokens-Per-Second Benchmark for Psionic Code `/rsi` Mode.
 *
 * Exercises real `ChatSession` turns against the live local PQ4A Metal server
 * (`http://127.0.0.1:8093/v1`) across 8 realistic coding tasks (cold Turn-1,
 * multi-turn prefix-cache reuse, tool-calling + synthesis, TypeScript codegen,
 * debugging, refactoring, and schema authoring).
 *
 * Scoring (`100 bps = 1.00 effective tok/s`, capped at 10000 bps):
 * - Measures BOTH server-reported `decodeTokPerSec` and end-to-end
 *   `effectiveTokPerSec = outputTokens / (elapsedMs / 1000)` (which reflects
 *   true user-experienced tokens/sec including prefill/TTFT, prefix cache hits,
 *   tool serialization overhead, and decode throughput).
 * - Requires every task to produce a valid, non-empty, domain-relevant answer
 *   (`ok: true`); any failed or truncated task scores 0 bps so no optimization
 *   can Goodhart by sacrificing correctness.
 */
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import {
  ChatSession,
  ChatTurnEvent,
  type ChatEndpoint,
  type ChatTurnMetrics,
  type ChatUsage
} from "../src/index.ts"

const BASE_URL = process.env["PQ4A_BENCH_URL"] ?? "http://127.0.0.1:8093/v1"
const CWD = process.env["PQ4A_BENCH_CWD"] ?? process.cwd()

const endpoint: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: BASE_URL,
  model: "local/pq4a"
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
    mustContainAny: ["0.1.0", "psionic-code"]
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
  readonly scoreBps: number
}

async function runCase(session: ChatSession, c: BenchCase): Promise<CaseResult> {
  const startedAt = performance.now()
  let replyText = ""
  let usage: ChatUsage | undefined
  let metrics: ChatTurnMetrics | undefined
  let decodeSum = 0
  let decodeCount = 0

  await Effect.runPromise(
    session.streamTurn(c.prompt).pipe(
      Stream.runForEach((event) =>
        Effect.sync(() => {
          if (ChatTurnEvent.guards.Done(event)) {
            replyText = event.text
            usage = event.usage
            metrics = event.metrics
            if (event.metrics && event.metrics.tokensPerSecond > 0) {
              decodeSum += event.metrics.tokensPerSecond
              decodeCount += 1
            }
          }
        })
      )
    )
  )

  const elapsedMs = Math.max(1, performance.now() - startedAt)
  const outputTokens = usage?.outputTokens ?? metrics?.outputTokens ?? 0
  const promptTokens = usage?.inputTokens ?? 0
  const cachedTokens = usage?.cachedInputTokens ?? 0
  const cacheHitPct =
    promptTokens > 0 ? Math.round((cachedTokens / promptTokens) * 1000) / 10 : 0
  const decodeTokPerSec =
    decodeCount > 0 ? Math.round((decodeSum / decodeCount) * 10) / 10 : (metrics?.tokensPerSecond ?? 0)
  const effectiveTokPerSec =
    outputTokens > 0 ? Math.round((outputTokens / (elapsedMs / 1000)) * 10) / 10 : 0
  const ttftMs = Math.round(metrics?.ttftMs ?? elapsedMs)
  const avgAccept = metrics?.avgAccept ?? 0

  const lower = replyText.toLowerCase()
  const ok =
    replyText.trim().length >= 20 &&
    outputTokens > 0 &&
    c.mustContainAny.some((needle) => lower.includes(needle.toLowerCase()))

  const scoreBps = ok ? Math.min(10_000, Math.round(effectiveTokPerSec * 100)) : 0
  return {
    id: c.id,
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
    scoreBps
  }
}

async function main(): Promise<void> {
  // Quick health check
  const propsRes = await fetch(`${BASE_URL.replace(/\/v1\/?$/, "")}/props`, {
    signal: AbortSignal.timeout(3_000)
  })
  if (!propsRes.ok) {
    console.error(`PQ4A server at ${BASE_URL} returned HTTP ${propsRes.status}`)
    process.exit(1)
  }

  let session: ChatSession | undefined
  const results: Array<CaseResult> = []

  for (const c of CASES) {
    if (c.kind === "fresh" || !session) {
      session = new ChatSession(
        endpoint,
        undefined,
        [],
        "local",
        undefined,
        undefined,
        CWD,
        undefined,
        { persistGoal: false }
      )
      session.prewarmPrefix()
      // Give async prewarm a realistic 250ms head start (simulating user typing first prompt)
      await new Promise((r) => setTimeout(r, 250))
    }
    const res = await runCase(session, c)
    results.push(res)
  }

  const passed = results.filter((r) => r.ok).length
  const mean = (arr: ReadonlyArray<number>): number =>
    arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : 0

  const meanDecodeTps = Math.round(mean(results.map((r) => r.decodeTokPerSec)) * 100) / 100
  const meanEffectiveTps = Math.round(mean(results.map((r) => r.effectiveTokPerSec)) * 100) / 100
  const meanTtftMs = Math.round(mean(results.map((r) => r.ttftMs)))
  const meanCacheHitPct = Math.round(mean(results.map((r) => r.cacheHitPct)) * 10) / 10
  const meanAvgAccept = Math.round(mean(results.map((r) => r.avgAccept)) * 100) / 100
  const totalOutTok = results.reduce((a, r) => a + r.outputTokens, 0)
  const totalElapsedMs = results.reduce((a, r) => a + r.elapsedMs, 0)
  const aggregateEffectiveTps =
    totalElapsedMs > 0 ? Math.round((totalOutTok / (totalElapsedMs / 1000)) * 100) / 100 : 0
  const scoreBps = Math.round(mean(results.map((r) => r.scoreBps)))
  const taskScoresBps = results.map((r) => r.scoreBps)

  const summary = {
    passed,
    total: results.length,
    score_bps: scoreBps,
    task_scores_bps: taskScoresBps,
    mean_decode_tok_s: meanDecodeTps,
    mean_effective_tok_s: meanEffectiveTps,
    aggregate_effective_tok_s: aggregateEffectiveTps,
    mean_ttft_ms: meanTtftMs,
    mean_cache_hit_pct: meanCacheHitPct,
    mean_avg_accept: meanAvgAccept,
    total_output_tokens: totalOutTok,
    total_elapsed_ms: totalElapsedMs,
    cases: results
  }

  console.log(JSON.stringify(summary, null, 2))
  if (passed < results.length) {
    process.exitCode = 1
  }
}

void main()
